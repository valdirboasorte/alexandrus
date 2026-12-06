import {
  KEY_SCANCODES,
  parseRpUp,
  RP_ACTIVE_MS,
  type PonteInputServerMessage,
  type PonteInputTarget,
  type RpState,
  type RpUp,
} from '@protocol';
import type { Broadcaster, InputSink } from '../rtc/Broadcaster.ts';
import { PonteInput, type PonteInputStatus, type PonteTargets } from './ponteInput.ts';

/*
 * Remote Play do lado de quem compartilha. Recebe os comandos dos espectadores
 * pelos canais de dados do Broadcaster, confere tudo e repassa para a Ponte.
 *
 * Quem pode mandar comando (allowed):
 *   Remote Play ligado E Ponte pronta com o alvo armado E pessoa não bloqueada
 *   E (modo "todos" OU pessoa marcada) E o tipo de dispositivo liberado.
 * Comando de quem não pode é descartado aqui; a Ponte ainda confere de novo
 * (nada passa sem 'arm', teclas perigosas bloqueadas, janela em foco).
 *
 * Contra abuso: mensagem malformada é descartada (parseRpUp), cada pessoa tem
 * um balde de fichas por canal, e quem estoura o limite seguidas vezes é
 * bloqueado automaticamente até o anfitrião liberar.
 */

export type PadType = 'xbox' | 'ds4';

export interface RpConfig {
  on: boolean;
  who: 'all' | 'chosen';
  chosen: string[];
  blocked: string[];
  kb: boolean;
  mouse: boolean;
  pad: boolean;
  padType: PadType;
  target: PonteInputTarget | null;
}

export const DEFAULT_RP_CONFIG: RpConfig = {
  on: false,
  who: 'all',
  chosen: [],
  blocked: [],
  kb: true,
  mouse: true,
  pad: true,
  padType: 'xbox',
  target: null,
};

export interface RpViewer {
  id: string;
  name: string;
  /** Canal de comandos aberto (a pessoa está assistindo esta tela). */
  connected: boolean;
  allowed: boolean;
  why?: RpState['why'];
  /** Mandou comando nos últimos RP_ACTIVE_MS. */
  active: boolean;
  devices: { kb: boolean; mouse: boolean; pads: string[] } | null;
  /** Controles virtuais ligados agora para esta pessoa. */
  pads: number;
  autoBlocked: boolean;
}

export interface RpHostView {
  config: RpConfig;
  ponte: PonteInputStatus;
  gamepadDriver: boolean | null;
  gamepadError?: string;
  hotkey: string | null;
  armed: boolean;
  armedTitle: string | null;
  /** A janela alvo não está na frente (comandos sendo descartados). */
  background: boolean;
  viewers: RpViewer[];
  /** Último corte que não veio do painel (atalho, janela fechou). */
  cut: 'hotkey' | 'target-closed' | null;
}

interface Bucket {
  tokens: number;
  at: number;
}

interface ViewerRt {
  u: number;
  last: number;
  devices: RpViewer['devices'];
  fast: Bucket;
  slow: Bucket;
  strikes: number;
  autoBlocked: boolean;
  sent: string;
  /** Teclas e botões que esta pessoa está segurando (para soltar ao perder a permissão). */
  holding: boolean;
}

/**
 * Fichas por segundo / máximo acumulado. Cabe com folga: mouse a 240 Hz +
 * movimento bruto a 500 Hz + dois controles a 125 Hz.
 */
const FAST_RATE = 1200;
const FAST_BURST = 400;
const SLOW_RATE = 120;
const SLOW_BURST = 80;
/** Descartes por estouro, em 10 s, que bloqueiam a pessoa automaticamente. */
const STRIKE_LIMIT = 600;

export class RemotePlayHost implements InputSink {
  readonly ponte = new PonteInput();
  private config: RpConfig = { ...DEFAULT_RP_CONFIG };
  private rt = new Map<string, ViewerRt>();
  private nextU = 1;
  private armed = false;
  private armedTitle: string | null = null;
  private armedKey = '';
  private background = 0;
  private padsByU = new Map<number, number>();
  private cut: RpHostView['cut'] = null;
  private timer: number;
  private strikeTimer: number;
  private disposed = false;
  /** Ida e volta até a Ponte (ms), medida a cada 2 s. */
  private ponteRtt: number | null = null;
  private ponteSent = 0;
  private pingTimer: number;

  constructor(
    private readonly bc: Broadcaster,
    private readonly nameOf: (id: string) => string,
    private readonly onChange: () => void,
  ) {
    bc.setInputSink(this);
    this.ponte.onStatus = () => {
      if (!this.ponte.ready) {
        this.armed = false;
        this.armedKey = '';
      }
      this.sync();
    };
    this.ponte.onMessage = (m) => this.onPonte(m);
    // "jogando agora" expira sozinho; o estado de cada espectador é revisto a cada segundo
    this.timer = window.setInterval(() => this.broadcast(), 1000);
    // depuração e testes em desenvolvimento: window.__rpHost.view()
    if (import.meta.env.DEV) (window as unknown as { __rpHost?: RemotePlayHost }).__rpHost = this;
    this.pingTimer = window.setInterval(() => {
      if (!this.ponte.ready) {
        this.ponteRtt = null;
        return;
      }
      this.ponteSent = performance.now();
      this.ponte.send({ t: 'ping' });
    }, 2000);
    this.strikeTimer = window.setInterval(() => {
      for (const r of this.rt.values()) r.strikes = 0;
    }, 10_000);
  }

  /* ---------------- configuração (painel do anfitrião) ---------------- */

  getConfig(): RpConfig {
    return this.config;
  }

  setConfig(patch: Partial<RpConfig>) {
    const was = this.config;
    this.config = { ...was, ...patch };
    if (patch.on) this.cut = null;
    // ligar (ou abrir o painel) começa a falar com a Ponte
    if (this.config.on) this.ponte.want();
    // quem perdeu a permissão solta o que estava segurando
    for (const [id, r] of this.rt) if (r.holding && !this.allowedFor(id).allowed) this.releaseUser(id);
    if (!this.config.pad && was.pad) for (const [id] of this.rt) this.releaseUser(id);
    this.sync();
  }

  /** Abriu o painel: já procura a Ponte para listar as janelas. */
  prepare() {
    this.ponte.want();
  }

  /** Desbloqueia quem o limite de abuso bloqueou. */
  unblock(id: string) {
    const r = this.rt.get(id);
    if (r) {
      r.autoBlocked = false;
      r.strikes = 0;
    }
    this.setConfig({ blocked: this.config.blocked.filter((x) => x !== id) });
  }

  /** O botão vermelho: corta tudo agora, para todo mundo. */
  stopAll() {
    this.config = { ...this.config, on: false };
    this.ponte.disarm();
    this.armed = false;
    this.armedKey = '';
    for (const r of this.rt.values()) r.holding = false;
    this.sync();
  }

  targets(): Promise<PonteTargets> {
    return this.ponte.targets();
  }

  view(): RpHostView {
    const now = Date.now();
    const ids = new Set([...this.bc.controlPeers(), ...this.rt.keys()]);
    const viewers: RpViewer[] = [];
    for (const id of ids) {
      const r = this.rt.get(id);
      const a = this.allowedFor(id);
      viewers.push({
        id,
        name: this.nameOf(id),
        connected: this.bc.controlPeers().includes(id),
        allowed: a.allowed,
        why: a.why,
        active: !!r && now - r.last < RP_ACTIVE_MS,
        devices: r?.devices ?? null,
        pads: r ? (this.padsByU.get(r.u) ?? 0) : 0,
        autoBlocked: !!r?.autoBlocked,
      });
    }
    return {
      config: this.config,
      ponte: this.ponte.status,
      gamepadDriver: this.ponte.hello ? this.ponte.hello.gamepad : null,
      gamepadError: this.ponte.hello?.gamepadError,
      hotkey: this.ponte.hello?.hotkey ?? null,
      armed: this.armed,
      armedTitle: this.armedTitle,
      background: now - this.background < 2500,
      viewers,
      cut: this.cut,
    };
  }

  /* ---------------- permissões ---------------- */

  private allowedFor(id: string): { allowed: boolean; why?: RpState['why'] } {
    const c = this.config;
    if (!c.on) return { allowed: false };
    if (this.config.blocked.includes(id) || this.rt.get(id)?.autoBlocked) return { allowed: false, why: 'blocked' };
    if (c.who === 'chosen' && !c.chosen.includes(id)) return { allowed: false, why: 'not-chosen' };
    if (!this.ponte.ready) return { allowed: false, why: 'no-ponte' };
    if (!this.armed) return { allowed: false, why: 'locked' };
    return { allowed: true };
  }

  /** Arma/desarma a Ponte conforme a configuração e avisa todo mundo. */
  private sync() {
    if (this.disposed) return;
    const c = this.config;
    const key = c.on && c.target ? `${JSON.stringify(c.target)}|${c.padType}` : '';
    if (this.ponte.ready && key !== this.armedKey) {
      if (key) this.ponte.arm(c.target!, c.padType);
      else if (this.armedKey) this.ponte.disarm();
      this.armedKey = key;
      if (!key) {
        this.armed = false;
        this.armedTitle = null;
      }
    }
    this.broadcast(true);
    this.onChange();
  }

  private stateFor(id: string): RpState {
    const c = this.config;
    const a = this.allowedFor(id);
    const now = Date.now();
    const active = [...this.rt.entries()].filter(([, r]) => now - r.last < RP_ACTIVE_MS).map(([pid]) => this.nameOf(pid));
    return {
      t: 'rp',
      on: c.on,
      allowed: a.allowed,
      why: a.why,
      kb: c.kb,
      mouse: c.mouse,
      pad: c.pad && this.ponte.hello?.gamepad !== false,
      padType: c.padType,
      active,
    };
  }

  /** Manda o estado a quem tem o canal aberto (só se mudou, a não ser que force). */
  private broadcast(force = false) {
    let changed = false;
    const now = Date.now();
    for (const id of this.bc.controlPeers()) {
      const r = this.ensure(id);
      const text = JSON.stringify(this.stateFor(id));
      if (!force && text === r.sent) continue;
      if (this.bc.sendControl(id, text)) r.sent = text;
    }
    // "jogando agora" acabou de expirar para alguém: o painel precisa redesenhar
    for (const r of this.rt.values()) if (r.last && now - r.last >= RP_ACTIVE_MS && now - r.last < RP_ACTIVE_MS + 1000) changed = true;
    if (changed && !force) this.onChange();
  }

  private ensure(id: string): ViewerRt {
    let r = this.rt.get(id);
    if (!r) {
      const t = performance.now();
      r = {
        u: this.nextU++,
        last: 0,
        devices: null,
        fast: { tokens: FAST_BURST, at: t },
        slow: { tokens: SLOW_BURST, at: t },
        strikes: 0,
        autoBlocked: false,
        sent: '',
        holding: false,
      };
      this.rt.set(id, r);
    }
    return r;
  }

  private take(b: Bucket, rate: number, burst: number): boolean {
    const t = performance.now();
    b.tokens = Math.min(burst, b.tokens + ((t - b.at) / 1000) * rate);
    b.at = t;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  private releaseUser(id: string) {
    const r = this.rt.get(id);
    if (!r) return;
    r.holding = false;
    this.ponte.send({ t: 'rel', u: r.u });
  }

  /* ---------------- InputSink (canais de dados) ---------------- */

  open(peerId: string) {
    const r = this.ensure(peerId);
    r.sent = '';
    this.bc.sendControl(peerId, (r.sent = JSON.stringify(this.stateFor(peerId))));
    this.onChange();
  }

  closed(peerId: string) {
    const r = this.rt.get(peerId);
    if (!r) return;
    this.ponte.send({ t: 'rel', u: r.u });
    this.padsByU.delete(r.u);
    this.rt.delete(peerId);
    this.onChange();
  }

  /** Contadores para depuração (window.__rpHost.counters). */
  counters = { in: 0, parsed: 0, denied: 0, forwarded: 0 };

  message(peerId: string, data: unknown, fast: boolean) {
    this.counters.in++;
    const r = this.ensure(peerId);
    if (r.autoBlocked) return;
    if (!this.take(fast ? r.fast : r.slow, fast ? FAST_RATE : SLOW_RATE, fast ? FAST_BURST : SLOW_BURST)) {
      if (++r.strikes > STRIKE_LIMIT) {
        r.autoBlocked = true;
        this.releaseUser(peerId);
        this.sync();
      }
      return;
    }
    const m = parseRpUp(data);
    if (!m) return;
    this.counters.parsed++;
    // só movimento e controle podem chegar pelo canal rápido
    if (fast !== (m.t === 'ma' || m.t === 'mr' || m.t === 'gp')) return;
    if (m.t === 'dev') {
      r.devices = { kb: m.kb, mouse: m.mouse, pads: m.pads };
      this.onChange();
      return;
    }
    if (m.t === 'rel') {
      this.releaseUser(peerId);
      return;
    }
    if (m.t === 'ping') {
      // responde na hora, sem esperar nada (o espectador mede a ida e volta)
      this.bc.sendControl(peerId, JSON.stringify({ t: 'pong', n: m.n, ponte: this.ponteRtt }));
      return;
    }
    // soltar tecla/botão sempre passa (a Ponte só solta o que esta pessoa segurou)
    const isRelease = (m.t === 'k' || m.t === 'mb') && m.d === 0;
    if ((!isRelease && !this.allowedFor(peerId).allowed) || (!isRelease && !this.deviceAllowed(m))) {
      this.counters.denied++;
      return;
    }
    const sent = this.forward(r, m);
    if (sent) this.counters.forwarded++;
    if (sent && !isRelease) {
      const first = Date.now() - r.last >= RP_ACTIVE_MS;
      r.last = Date.now();
      if (first) this.broadcast(true);
      if (first) this.onChange();
    }
  }

  private deviceAllowed(m: RpUp): boolean {
    const c = this.config;
    if (m.t === 'k') return c.kb;
    if (m.t === 'ma' || m.t === 'mr' || m.t === 'mb' || m.t === 'mw') return c.mouse;
    if (m.t === 'gp' || m.t === 'gpx') return c.pad;
    return true;
  }

  private forward(r: ViewerRt, m: RpUp): boolean {
    const u = r.u;
    switch (m.t) {
      case 'k': {
        const sc = KEY_SCANCODES[m.c];
        if (!sc) return false;
        if (m.d) r.holding = true;
        return this.ponte.send({ t: 'k', u, sc: sc[0], e: sc[1], d: m.d });
      }
      case 'mb':
        if (m.d) r.holding = true;
        return this.ponte.send({ t: 'mb', u, b: m.b, d: m.d });
      case 'ma':
        return this.ponte.send({ t: 'ma', u, x: m.x, y: m.y });
      case 'mr':
        return this.ponte.send({ t: 'mr', u, x: m.x, y: m.y });
      case 'mw':
        return this.ponte.send({ t: 'mw', u, x: m.x, y: m.y });
      case 'gp':
        r.holding = true;
        return this.ponte.send({ t: 'gp', u, i: m.i, b: m.b, lt: m.lt, rt: m.rt, lx: m.lx, ly: m.ly, rx: m.rx, ry: m.ry });
      case 'gpx':
        return this.ponte.send({ t: 'gpx', u, i: m.i });
      default:
        return false;
    }
  }

  /* ---------------- Ponte ---------------- */

  private onPonte(m: PonteInputServerMessage) {
    switch (m.t) {
      case 'hello':
        // reconectou: arma de novo se estava ligado
        this.armedKey = '';
        this.sync();
        break;
      case 'armed':
        this.armed = true;
        this.armedTitle = m.title;
        this.sync();
        break;
      case 'disarmed':
        this.armed = false;
        this.armedKey = '';
        this.armedTitle = null;
        if (m.reason === 'hotkey' || m.reason === 'target-closed') {
          this.cut = m.reason;
          this.config = { ...this.config, on: false, target: m.reason === 'target-closed' ? null : this.config.target };
        }
        for (const r of this.rt.values()) r.holding = false;
        this.padsByU.clear();
        this.sync();
        break;
      case 'pads': {
        this.padsByU.clear();
        for (const p of m.items) this.padsByU.set(p.u, (this.padsByU.get(p.u) ?? 0) + 1);
        this.onChange();
        break;
      }
      case 'pong':
        if (this.ponteSent) {
          const ms = performance.now() - this.ponteSent;
          this.ponteRtt = this.ponteRtt === null ? ms : this.ponteRtt * 0.7 + ms * 0.3;
          this.ponteSent = 0;
        }
        break;
      case 'background':
        this.background = Date.now();
        this.onChange();
        break;
      case 'error':
        console.warn('[alexandrus] Ponte (Remote Play):', m.message);
        if (m.code === 'bad-target') {
          this.config = { ...this.config, on: false, target: null };
          this.armedKey = '';
          this.sync();
        }
        break;
    }
  }

  dispose() {
    this.disposed = true;
    window.clearInterval(this.timer);
    window.clearInterval(this.strikeTimer);
    window.clearInterval(this.pingTimer);
    this.bc.setInputSink(null);
    this.ponte.disarm();
    this.ponte.release();
  }
}
