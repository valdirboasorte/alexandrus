import { KEY_SCANCODES, RP_MAX_PADS_PER_VIEWER, STANDARD_BUTTONS, type RpPadState, type RpPong, type RpState, type RpUp } from '@protocol';

/*
 * Remote Play do lado de quem assiste: lê teclado, mouse e controles neste
 * navegador e manda para quem compartilha pelos canais de dados.
 *
 * - Teclado e mouse só vão "engatados": depois de clicar na tela transmitida.
 *   Clicar fora do vídeo (barra, painéis), trocar de aba ou de janela solta.
 *   Assim digitar em outro lugar nunca vira tecla no PC do amigo.
 * - Mouse livre: posição absoluta dentro da imagem (menus, estratégia,
 *   point-and-click). Mouse travado: Pointer Lock e movimento relativo (jogos
 *   de tiro/câmera); Esc destrava.
 * - Controle: funciona sem clicar, sempre que esta aba está em foco e o
 *   anfitrião permitiu. Estado completo a cada mudança e a cada 100 ms.
 */

export type MouseMode = 'free' | 'locked';

export interface RpViewerSnapshot {
  state: RpState | null;
  engaged: boolean;
  locked: boolean;
  pads: string[];
  /** Ida e volta dos comandos até a página de quem compartilha (ms, média móvel). */
  rttMs: number | null;
  /** Mais a ida e volta de lá até a Ponte (ms). */
  ponteMs: number | null;
}

interface Sender {
  sendRp(msg: RpUp, fast?: boolean): boolean;
  onPong: (p: RpPong) => void;
}

const PAD_HEARTBEAT_MS = 100;
/** Controles lidos a 250 Hz (o rAF só dá a taxa da tela; controles USB mandam 125–250 Hz). */
const PAD_POLL_MS = 4;
/** Analógico mexendo sem botão novo: no máximo um pacote a cada 8 ms por controle (125 Hz). */
const PAD_AXES_MIN_MS = 8;
/** Movimento bruto do mouse: junta no máximo 4 ms antes de mandar. */
const REL_FLUSH_MS = 4;

/** Gamepad API → formato XInput (Y para cima, gatilhos 0..255). */
export function padState(i: number, g: Gamepad): RpPadState {
  let b = 0;
  STANDARD_BUTTONS.forEach((bit, idx) => {
    if (bit !== null && g.buttons[idx]?.pressed) b |= bit;
  });
  const axis = (n: number, invert = false) => {
    const v = g.axes[n] ?? 0;
    return Math.max(-32768, Math.min(32767, Math.round((invert ? -v : v) * 32767)));
  };
  const trig = (n: number) => Math.round(Math.max(0, Math.min(1, g.buttons[n]?.value ?? 0)) * 255);
  return { i, b, lt: trig(6), rt: trig(7), lx: axis(0), ly: axis(1, true), rx: axis(2), ry: axis(3, true) };
}

/** Retângulo do conteúdo de um <video> com object-fit: contain (sem as faixas). */
export function videoContentRect(v: HTMLVideoElement): DOMRect {
  const r = v.getBoundingClientRect();
  const vw = v.videoWidth || r.width;
  const vh = v.videoHeight || r.height;
  const scale = Math.min(r.width / vw, r.height / vh);
  const w = vw * scale;
  const h = vh * scale;
  return new DOMRect(r.left + (r.width - w) / 2, r.top + (r.height - h) / 2, w, h);
}

export class RemotePlayViewer {
  private state: RpState | null = null;
  private engaged = false;
  private mode: MouseMode = 'free';
  private raf = 0;
  private pendingRel = { x: 0, y: 0 };
  private wheel = { x: 0, y: 0 };
  private pads = new Map<number, { key: string; b: number; at: number; id: string }>();
  private held = new Set<string>();
  private buttons = new Set<number>();
  private lastDev = '';
  private disposed = false;
  private sender: Sender | null = null;
  private video: HTMLVideoElement | null = null;
  private padTimer = 0;
  /** Já apareceu algum controle (antes disso a leitura a 250 Hz nem consulta a API). */
  private padsSeen = [...(navigator.getGamepads?.() ?? [])].some((g) => !!g);
  private lastRel = 0;
  private pingTimer = 0;
  private pingN = 0;
  private pingAt = new Map<number, number>();
  private rttMs: number | null = null;
  private ponteMs: number | null = null;

  onChange: (s: RpViewerSnapshot) => void = () => {};

  constructor(private readonly stage: HTMLElement) {
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('keyup', this.onKey, true);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('visibilitychange', this.onBlur);
    document.addEventListener('pointerlockchange', this.onLockChange);
    stage.addEventListener('mousedown', this.onMouseDown, true);
    window.addEventListener('mouseup', this.onMouseUp, true);
    stage.addEventListener('mousemove', this.onMouseMove, true);
    stage.addEventListener('wheel', this.onWheel, { capture: true, passive: false });
    stage.addEventListener('contextmenu', this.onContext, true);
    window.addEventListener('gamepadconnected', this.onPadsChanged);
    window.addEventListener('gamepaddisconnected', this.onPadsChanged);
    // depuração e testes em desenvolvimento
    if (import.meta.env.DEV) (window as unknown as { __rpViewer?: RemotePlayViewer }).__rpViewer = this;
  }

  /** Para quem vão os comandos (a tela em foco) e o vídeo onde clicar. */
  attach(sender: Sender | null, video: HTMLVideoElement | null) {
    if (sender !== this.sender) {
      this.disengage();
      this.releasePads();
      this.lastDev = '';
    }
    this.sender = sender;
    this.video = video;
    if (sender) sender.onPong = this.onPong;
    if (!sender) this.setState(null);
  }

  setState(s: RpState | null) {
    this.state = s;
    if (!this.allowed('kb') && !this.allowed('mouse')) this.disengage();
    if (!this.allowed('pad')) this.releasePads();
    this.sendDevices();
    // laço por quadro, leitura dos controles e medidor só rodam com permissão (nada de custo à toa)
    if (s?.allowed && !this.raf) this.raf = requestAnimationFrame(this.loop);
    if (s?.allowed && !this.padTimer) this.padTimer = window.setInterval(this.pollTick, PAD_POLL_MS);
    if (!s?.allowed && this.padTimer) {
      window.clearInterval(this.padTimer);
      this.padTimer = 0;
    }
    if (s?.on && !this.pingTimer) {
      this.pingTimer = window.setInterval(this.ping, 1000);
      this.ping();
    }
    if (!s?.on && this.pingTimer) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = 0;
      this.rttMs = this.ponteMs = null;
    }
    this.emit();
  }

  setMouseMode(m: MouseMode) {
    this.mode = m;
    if (m === 'free' && document.pointerLockElement) document.exitPointerLock();
    this.emit();
  }

  snapshot(): RpViewerSnapshot {
    return {
      state: this.state,
      engaged: this.engaged,
      locked: !!document.pointerLockElement,
      pads: this.padNames(),
      rttMs: this.rttMs === null ? null : Math.round(this.rttMs),
      ponteMs: this.ponteMs === null ? null : Math.round(this.ponteMs),
    };
  }

  private allowed(what: 'kb' | 'mouse' | 'pad') {
    const s = this.state;
    return !!s && s.on && s.allowed && s[what] && !!this.sender;
  }

  private emit() {
    if (!this.disposed) this.onChange(this.snapshot());
  }

  private send(m: RpUp, fast = false) {
    return this.sender?.sendRp(m, fast) ?? false;
  }

  /* ---------------- medidor de atraso ---------------- */

  private ping = () => {
    if (document.visibilityState !== 'visible') return;
    const n = ++this.pingN;
    this.pingAt.set(n, performance.now());
    if (this.pingAt.size > 10) this.pingAt.delete(this.pingAt.keys().next().value!);
    this.send({ t: 'ping', n });
  };

  private onPong = (p: RpPong) => {
    const at = this.pingAt.get(p.n);
    if (at === undefined) return;
    this.pingAt.delete(p.n);
    const ms = performance.now() - at;
    this.rttMs = this.rttMs === null ? ms : this.rttMs * 0.7 + ms * 0.3;
    this.ponteMs = p.ponte;
    this.emit();
  };

  /* ---------------- engatar / soltar ---------------- */

  private engage() {
    if (this.engaged) return;
    this.engaged = true;
    this.stage.focus({ preventScroll: true });
    // tela cheia: segura também Esc/Alt+Tab do navegador para o jogo (Keyboard Lock)
    const kb = (navigator as Navigator & { keyboard?: { lock?: (k?: string[]) => Promise<void> } }).keyboard;
    if (document.fullscreenElement && kb?.lock) void kb.lock().catch(() => {});
    this.emit();
  }

  disengage() {
    if (!this.engaged) return;
    this.engaged = false;
    for (const c of this.held) this.send({ t: 'k', c, d: 0 });
    for (const b of this.buttons) this.send({ t: 'mb', b, d: 0 });
    this.held.clear();
    this.buttons.clear();
    this.send({ t: 'rel' });
    const kb = (navigator as Navigator & { keyboard?: { unlock?: () => void } }).keyboard;
    kb?.unlock?.();
    if (document.pointerLockElement) document.exitPointerLock();
    this.emit();
  }

  private onBlur = () => {
    if (document.visibilityState === 'hidden' || !document.hasFocus()) {
      this.disengage();
      this.releasePads();
    }
  };

  private onLockChange = () => {
    // Esc com o mouse travado: o navegador destrava; soltamos tudo junto
    if (!document.pointerLockElement && this.mode === 'locked') this.disengage();
    this.emit();
  };

  /** O clique foi na imagem (e não na barra, nos painéis, nos botões)? */
  private onVideo(e: MouseEvent): { x: number; y: number } | null {
    const v = this.video;
    if (!v || !v.isConnected) return null;
    const t = e.target as Element | null;
    if (t && t.closest('.stage__chrome, .dock-panel, .drawer, button, input, a, [role="dialog"]')) return null;
    if (document.pointerLockElement) return { x: 0.5, y: 0.5 };
    const r = videoContentRect(v);
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x, y };
  }

  /* ---------------- teclado ---------------- */

  private onKey = (e: KeyboardEvent) => {
    if (!this.engaged || !this.allowed('kb')) return;
    if (!(e.code in KEY_SCANCODES)) return;
    e.preventDefault();
    e.stopPropagation();
    const down = e.type === 'keydown';
    if (down) this.held.add(e.code);
    else if (!this.held.delete(e.code)) return;
    // repetição do teclado também vai (no PC do anfitrião ninguém repete por nós)
    this.send({ t: 'k', c: e.code, d: down ? 1 : 0 });
  };

  /* ---------------- mouse ---------------- */

  private onMouseDown = (e: MouseEvent) => {
    const pos = this.onVideo(e);
    if (!pos) {
      // clicou fora da imagem (barra, painéis): solta
      if (this.engaged && !document.pointerLockElement) this.disengage();
      return;
    }
    if (!this.allowed('kb') && !this.allowed('mouse')) return;
    e.preventDefault();
    e.stopPropagation();
    if (!this.engaged) {
      // o primeiro clique só engata (não vira clique no jogo)
      this.engage();
      if (this.mode === 'locked' && this.allowed('mouse')) this.lockPointer();
      return;
    }
    if (this.mode === 'locked' && !document.pointerLockElement && this.allowed('mouse')) {
      this.lockPointer();
      return;
    }
    if (!this.allowed('mouse') || e.button < 0 || e.button > 4) return;
    if (this.mode === 'free') this.send({ t: 'ma', x: pos.x, y: pos.y }, true);
    this.buttons.add(e.button);
    this.send({ t: 'mb', b: e.button, d: 1 });
  };

  /**
   * Pointer Lock com movimento bruto (unadjustedMovement): sem a aceleração do
   * Windows de quem assiste e sem o atraso do cursor do sistema. Navegador sem
   * suporte: cai no Pointer Lock comum.
   */
  private lockPointer() {
    const el = this.stage as HTMLElement & { requestPointerLock(o?: { unadjustedMovement?: boolean }): Promise<void> | void };
    try {
      const r = el.requestPointerLock({ unadjustedMovement: true });
      if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => el.requestPointerLock());
    } catch {
      el.requestPointerLock();
    }
  }

  private onMouseUp = (e: MouseEvent) => {
    if (!this.buttons.has(e.button)) return;
    e.preventDefault();
    e.stopPropagation();
    this.buttons.delete(e.button);
    this.send({ t: 'mb', b: e.button, d: 0 });
  };

  private onMouseMove = (e: MouseEvent) => {
    if (!this.engaged || !this.allowed('mouse')) return;
    if (document.pointerLockElement) {
      this.pendingRel.x += e.movementX;
      this.pendingRel.y += e.movementY;
      // manda já (no máximo a cada 4 ms); o resto sai no próximo evento ou quadro
      if (performance.now() - this.lastRel >= REL_FLUSH_MS) this.flushRel();
      return;
    }
    if (this.mode !== 'free') return;
    const pos = this.onVideo(e);
    // sem esperar o próximo quadro: o navegador já entrega um evento por quadro de tela
    if (pos) this.send({ t: 'ma', x: pos.x, y: pos.y }, true);
  };

  private flushRel() {
    const x = Math.max(-2000, Math.min(2000, Math.round(this.pendingRel.x)));
    const y = Math.max(-2000, Math.min(2000, Math.round(this.pendingRel.y)));
    if (!x && !y) return;
    if (this.send({ t: 'mr', x, y }, true)) this.lastRel = performance.now();
    this.pendingRel = { x: this.pendingRel.x - x, y: this.pendingRel.y - y };
  }

  private onWheel = (e: WheelEvent) => {
    if (!this.engaged || !this.allowed('mouse') || !this.onVideo(e)) return;
    e.preventDefault();
    e.stopPropagation();
    // pixels → unidades do Windows (120 por "clique"; o Chrome dá ~100 px por clique)
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 120 : 1.2;
    this.wheel.x += e.deltaX * k;
    this.wheel.y += e.deltaY * k;
    this.flushWheel();
  };

  private flushWheel() {
    const wx = Math.trunc(this.wheel.x);
    const wy = Math.trunc(this.wheel.y);
    if (!wx && !wy) return;
    this.send({ t: 'mw', x: Math.max(-1200, Math.min(1200, wx)), y: Math.max(-1200, Math.min(1200, wy)) });
    this.wheel = { x: this.wheel.x - wx, y: this.wheel.y - wy };
  }

  private onContext = (e: MouseEvent) => {
    if (this.engaged && this.onVideo(e)) e.preventDefault();
  };

  /* ---------------- controles ---------------- */

  private onPadsChanged = () => {
    this.padsSeen = true;
    this.sendDevices();
    this.emit();
  };

  private padNames(): string[] {
    const list = navigator.getGamepads?.() ?? [];
    return [...list].filter((g): g is Gamepad => !!g && g.connected).slice(0, RP_MAX_PADS_PER_VIEWER).map((g) => g.id.replace(/\s*\(.*$/, '') || 'Controle');
  }

  private releasePads() {
    for (const [i] of this.pads) this.send({ t: 'gpx', i });
    this.pads.clear();
  }

  private sendDevices() {
    if (!this.sender) return;
    const dev = { kb: true, mouse: matchMedia('(pointer: fine)').matches, pads: this.padNames() };
    const key = JSON.stringify(dev);
    if (key === this.lastDev) return;
    if (this.send({ t: 'dev', ...dev })) this.lastDev = key;
  }

  private pollPads(now: number) {
    if (!this.allowed('pad') || !document.hasFocus() || document.visibilityState !== 'visible') return;
    const list = [...(navigator.getGamepads?.() ?? [])].filter((g): g is Gamepad => !!g && g.connected).slice(0, RP_MAX_PADS_PER_VIEWER);
    const seen = new Set<number>();
    list.forEach((g, i) => {
      seen.add(i);
      const st = padState(i, g);
      const key = `${st.b}|${st.lt}|${st.rt}|${st.lx}|${st.ly}|${st.rx}|${st.ry}`;
      const prev = this.pads.get(i);
      // controle parado e em repouso que nunca foi usado: não liga um controle virtual à toa
      if (!prev && st.b === 0 && st.lt < 8 && st.rt < 8 && Math.abs(st.lx) < 8000 && Math.abs(st.ly) < 8000 && Math.abs(st.rx) < 8000 && Math.abs(st.ry) < 8000) return;
      if (prev && prev.key === key && now - prev.at < PAD_HEARTBEAT_MS) return;
      // botão novo vai na hora; só analógico mexendo, no máximo a 125 Hz
      if (prev && prev.b === st.b && now - prev.at < PAD_AXES_MIN_MS) return;
      if (this.send({ t: 'gp', ...st }, true)) this.pads.set(i, { key, b: st.b, at: now, id: g.id });
    });
    for (const [i] of this.pads) {
      if (!seen.has(i)) {
        this.send({ t: 'gpx', i });
        this.pads.delete(i);
      }
    }
  }

  /* ---------------- laço por quadro ---------------- */

  private loop = () => {
    this.raf = 0;
    if (this.disposed || !this.state?.allowed) return;
    // sobras do movimento bruto que não saíram no último evento
    if (this.pendingRel.x || this.pendingRel.y) this.flushRel();
    this.raf = requestAnimationFrame(this.loop);
  };

  private pollTick = () => {
    if (this.disposed || !this.state?.allowed || !this.padsSeen) return;
    this.pollPads(performance.now());
  };

  dispose() {
    this.disengage();
    this.releasePads();
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.clearInterval(this.padTimer);
    window.clearInterval(this.pingTimer);
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('keyup', this.onKey, true);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('visibilitychange', this.onBlur);
    document.removeEventListener('pointerlockchange', this.onLockChange);
    this.stage.removeEventListener('mousedown', this.onMouseDown, true);
    window.removeEventListener('mouseup', this.onMouseUp, true);
    this.stage.removeEventListener('mousemove', this.onMouseMove, true);
    this.stage.removeEventListener('wheel', this.onWheel, { capture: true } as EventListenerOptions);
    this.stage.removeEventListener('contextmenu', this.onContext, true);
    window.removeEventListener('gamepadconnected', this.onPadsChanged);
    window.removeEventListener('gamepaddisconnected', this.onPadsChanged);
  }
}
