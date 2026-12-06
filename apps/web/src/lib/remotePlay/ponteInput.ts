import {
  PONTE_DEFAULT_PORT,
  type PonteInputClientMessage,
  type PonteInputServerMessage,
  type PonteInputTarget,
  type PonteMonitorInfo,
  type PonteWindowInfo,
} from '@protocol';
import { probePonte } from '../ponte.ts';

/*
 * Conexão da página de quem compartilha com a Ponte, só para o Remote Play:
 * ws://127.0.0.1:47613/input. É um cliente separado do áudio (a captura de som
 * continua no caminho "/"), então ligar o Remote Play nunca derruba o som.
 *
 * Antes de abrir o WebSocket, pergunta GET /status: uma Ponte antiga (0.1) não
 * conhece "/input" e trataria a conexão como a do áudio, derrubando a captura.
 *
 * Reconecta sozinha (1 s, 2 s, até 5 s) enquanto o Remote Play estiver em uso.
 */

/** taken = outra aba/página assumiu o Remote Play da Ponte (não reconecta sozinho para não brigar). */
export type PonteInputStatus = 'off' | 'connecting' | 'ready' | 'missing' | 'outdated' | 'taken';

export interface PonteInputHello {
  version: string;
  gamepad: boolean;
  gamepadError?: string;
  hotkey: string | null;
}

export interface PonteTargets {
  windows: PonteWindowInfo[];
  monitors: PonteMonitorInfo[];
}

export class PonteInput {
  private ws: WebSocket | null = null;
  private wanted = false;
  private retry = 0;
  private retryTimer = 0;
  private targetsWaiters: ((t: PonteTargets) => void)[] = [];

  status: PonteInputStatus = 'off';
  hello: PonteInputHello | null = null;

  onStatus: (s: PonteInputStatus) => void = () => {};
  onMessage: (m: PonteInputServerMessage) => void = () => {};

  constructor(private readonly port = PONTE_DEFAULT_PORT) {}

  /** Começa (ou continua) a tentar falar com a Ponte. */
  want() {
    if (this.wanted && this.status !== 'taken') return;
    this.wanted = true;
    this.retry = 0;
    void this.connect();
  }

  /** Para de tentar e fecha (a Ponte solta tudo e desliga os controles ao desconectar). */
  release() {
    this.wanted = false;
    window.clearTimeout(this.retryTimer);
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.setStatus('off');
  }

  /** Tenta de novo agora (botão "Tentar de novo"). */
  retryNow() {
    window.clearTimeout(this.retryTimer);
    this.retry = 0;
    this.wanted = true;
    if (this.status !== 'ready' && this.status !== 'connecting') void this.connect();
  }

  get ready() {
    return this.status === 'ready' && this.ws?.readyState === WebSocket.OPEN;
  }

  send(m: PonteInputClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  arm(target: PonteInputTarget, padType: 'xbox' | 'ds4') {
    return this.send({ t: 'arm', target, padType });
  }

  disarm() {
    return this.send({ t: 'disarm' });
  }

  /** Janelas e monitores do PC (para escolher onde os comandos valem). */
  targets(): Promise<PonteTargets> {
    if (!this.send({ t: 'targets' })) return Promise.resolve({ windows: [], monitors: [] });
    return new Promise((resolve) => {
      this.targetsWaiters.push(resolve);
      window.setTimeout(() => {
        const i = this.targetsWaiters.indexOf(resolve);
        if (i >= 0) {
          this.targetsWaiters.splice(i, 1);
          resolve({ windows: [], monitors: [] });
        }
      }, 3000);
    });
  }

  private setStatus(s: PonteInputStatus) {
    if (s === this.status) return;
    this.status = s;
    this.onStatus(s);
  }

  private schedule() {
    if (!this.wanted) return;
    window.clearTimeout(this.retryTimer);
    const ms = Math.min(5000, 1000 * 2 ** this.retry++);
    this.retryTimer = window.setTimeout(() => void this.connect(), ms);
  }

  private async connect() {
    if (!this.wanted || this.ws) return;
    this.setStatus('connecting');
    const st = await probePonte(this.port);
    if (!this.wanted || this.ws) return;
    if (!st) {
      this.setStatus('missing');
      this.schedule();
      return;
    }
    if (!st.input) {
      // Ponte 0.1: abrir /input derrubaria a captura de som
      this.setStatus('outdated');
      this.schedule();
      return;
    }
    let ws: WebSocket;
    try {
      ws = new WebSocket(`ws://127.0.0.1:${this.port}/input`);
    } catch {
      this.setStatus('missing');
      this.schedule();
      return;
    }
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello' } satisfies PonteInputClientMessage));
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      let m: PonteInputServerMessage;
      try {
        m = JSON.parse(ev.data) as PonteInputServerMessage;
      } catch {
        return;
      }
      if (m.t === 'hello') {
        this.hello = { version: m.version, gamepad: m.gamepad, gamepadError: m.gamepadError, hotkey: m.hotkey ?? null };
        this.retry = 0;
        this.setStatus('ready');
      } else if (m.t === 'disarmed' && m.reason === 'replaced') {
        this.wanted = false;
        this.ws = null;
        ws.onclose = null;
        this.setStatus('taken');
      } else if (m.t === 'targets') {
        const t = { windows: m.windows, monitors: m.monitors };
        for (const w of this.targetsWaiters.splice(0)) w(t);
      }
      this.onMessage(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.setStatus(this.wanted ? 'connecting' : 'off');
      this.schedule();
    };
  }
}
