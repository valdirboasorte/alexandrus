/**
 * Remote Play — quem assiste controla o PC de quem compartilha (teclado, mouse
 * e controle), pela mesma conexão WebRTC do vídeo.
 *
 *   espectador ──DataChannel──► página de quem compartilha ──WebSocket──► Ponte ──SendInput / ViGEm──► Windows
 *
 * Dois canais por espectador, criados por quem compartilha junto com a oferta:
 * - RP_CHANNEL ('rp'): confiável e em ordem. Teclas, botões, rolagem, estado.
 * - RP_FAST_CHANNEL ('rp-fast'): sem retransmissão e fora de ordem. Movimento
 *   do mouse e estado completo dos controles (perder um pacote não importa: o
 *   próximo traz o estado atual).
 *
 * Mesmas regras de index.ts: só sintaxe apagável (o servidor roda .ts direto).
 */

export const RP_CHANNEL = 'rp';
export const RP_FAST_CHANNEL = 'rp-fast';

/** Maior mensagem aceita num canal de Remote Play (bytes). */
export const RP_MAX_MESSAGE = 512;
/** Controles virtuais ao mesmo tempo no PC de quem compartilha (limite do XInput). */
export const RP_MAX_PADS = 4;
/** Controles por espectador. */
export const RP_MAX_PADS_PER_VIEWER = 2;
/** Sem notícia de um controle por esse tempo: ele volta ao repouso. */
export const RP_PAD_STALE_MS = 1000;
/** Quem mandou comando nesse intervalo aparece como "jogando agora". */
export const RP_ACTIVE_MS = 3000;

/* ------------------------------------------------------------------ */
/* Espectador → quem compartilha                                        */
/* ------------------------------------------------------------------ */

/**
 * Botões do controle no formato do XInput (XUSB_GAMEPAD_*). O espectador já
 * converte o mapeamento "standard" da Gamepad API para isto.
 */
export const XB = {
  up: 0x0001,
  down: 0x0002,
  left: 0x0004,
  right: 0x0008,
  start: 0x0010,
  back: 0x0020,
  ls: 0x0040,
  rs: 0x0080,
  lb: 0x0100,
  rb: 0x0200,
  guide: 0x0400,
  a: 0x1000,
  b: 0x2000,
  x: 0x4000,
  y: 0x8000,
} as const;

export interface RpPadState {
  /** Índice do controle no PC do espectador (0..RP_MAX_PADS_PER_VIEWER-1). */
  i: number;
  /** Botões XB somados. */
  b: number;
  /** Gatilhos 0..255. */
  lt: number;
  rt: number;
  /** Analógicos -32768..32767, Y positivo = para cima (como no XInput). */
  lx: number;
  ly: number;
  rx: number;
  ry: number;
}

export type RpUp =
  /** Tecla física (KeyboardEvent.code). d: 1 apertou, 0 soltou. */
  | { t: 'k'; c: string; d: 0 | 1 }
  /** Botão do mouse (MouseEvent.button: 0 esq, 1 meio, 2 dir, 3 voltar, 4 avançar). */
  | { t: 'mb'; b: number; d: 0 | 1 }
  /** Mouse absoluto, 0..1 dentro da imagem transmitida (canal rápido). */
  | { t: 'ma'; x: number; y: number }
  /** Mouse relativo em pixels, com o ponteiro travado (canal rápido). */
  | { t: 'mr'; x: number; y: number }
  /** Rolagem em unidades do Windows (120 = um "clique" da roda). */
  | { t: 'mw'; x: number; y: number }
  /** Estado completo de um controle (canal rápido, repetido a cada 100 ms). */
  | ({ t: 'gp' } & RpPadState)
  /** O controle i foi desconectado no PC do espectador. */
  | { t: 'gpx'; i: number }
  /** Solta tudo o que eu estava segurando (perdi o foco, saí da tela). */
  | { t: 'rel' }
  /** Dispositivos do espectador, para o painel de quem compartilha. */
  | { t: 'dev'; kb: boolean; mouse: boolean; pads: string[] }
  /** Medidor de atraso: quem compartilha responde na hora com RpPong. */
  | { t: 'ping'; n: number };

/* ------------------------------------------------------------------ */
/* Quem compartilha → espectador                                        */
/* ------------------------------------------------------------------ */

export interface RpState {
  t: 'rp';
  /** Remote Play ligado nesta transmissão. */
  on: boolean;
  /** Você pode mandar comandos agora. */
  allowed: boolean;
  /** Por que não (quando on mas não allowed). */
  why?: 'not-chosen' | 'blocked' | 'no-ponte' | 'locked';
  kb: boolean;
  mouse: boolean;
  pad: boolean;
  /** Tipo do controle virtual: 'xbox' (Xbox 360) ou 'ds4' (DualShock 4). */
  padType: 'xbox' | 'ds4';
  /** Nomes de quem mandou comando nos últimos RP_ACTIVE_MS. */
  active: string[];
}

/** Resposta a um ping. ponte = ida e volta da página até a Ponte (ms), se medida. */
export interface RpPong {
  t: 'pong';
  n: number;
  ponte: number | null;
}

/* ------------------------------------------------------------------ */
/* Validação (quem compartilha nunca confia no que chega)               */
/* ------------------------------------------------------------------ */

const clampInt = (v: unknown, lo: number, hi: number): number | null => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.max(lo, Math.min(hi, Math.round(v)));
};
const unit = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);
const bit = (v: unknown): 0 | 1 | null => (v === 0 || v === 1 ? v : null);

/**
 * Lê uma mensagem crua de um canal de Remote Play. Qualquer coisa fora do
 * formato (tipo errado, campo a mais que não cabe, número absurdo, tecla
 * desconhecida) devolve null e é descartada.
 */
export function parseRpUp(raw: unknown): RpUp | null {
  if (typeof raw !== 'string' || raw.length > RP_MAX_MESSAGE) return null;
  let m: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    m = v as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (m.t) {
    case 'k': {
      const d = bit(m.d);
      if (typeof m.c !== 'string' || d === null || !(m.c in KEY_SCANCODES)) return null;
      return { t: 'k', c: m.c, d };
    }
    case 'mb': {
      const b = clampInt(m.b, -1, 99);
      const d = bit(m.d);
      if (b === null || b < 0 || b > 4 || m.b !== b || d === null) return null;
      return { t: 'mb', b, d };
    }
    case 'ma': {
      const x = unit(m.x);
      const y = unit(m.y);
      return x === null || y === null ? null : { t: 'ma', x, y };
    }
    case 'mr': {
      const x = clampInt(m.x, -2000, 2000);
      const y = clampInt(m.y, -2000, 2000);
      return x === null || y === null ? null : { t: 'mr', x, y };
    }
    case 'mw': {
      const x = clampInt(m.x, -1200, 1200);
      const y = clampInt(m.y, -1200, 1200);
      return x === null || y === null || (x === 0 && y === 0) ? null : { t: 'mw', x, y };
    }
    case 'gp': {
      const i = clampInt(m.i, 0, RP_MAX_PADS_PER_VIEWER - 1);
      const b = clampInt(m.b, 0, 0xffff);
      const lt = clampInt(m.lt, 0, 255);
      const rt = clampInt(m.rt, 0, 255);
      const lx = clampInt(m.lx, -32768, 32767);
      const ly = clampInt(m.ly, -32768, 32767);
      const rx = clampInt(m.rx, -32768, 32767);
      const ry = clampInt(m.ry, -32768, 32767);
      if (i === null || m.i !== i || b === null || lt === null || rt === null || lx === null || ly === null || rx === null || ry === null) return null;
      return { t: 'gp', i, b: b & ~0x0800, lt, rt, lx, ly, rx, ry };
    }
    case 'gpx': {
      const i = clampInt(m.i, 0, RP_MAX_PADS_PER_VIEWER - 1);
      return i === null || m.i !== i ? null : { t: 'gpx', i };
    }
    case 'rel':
      return { t: 'rel' };
    case 'ping': {
      const n = clampInt(m.n, 0, 1e9);
      return n === null || m.n !== n ? null : { t: 'ping', n };
    }
    case 'dev': {
      if (typeof m.kb !== 'boolean' || typeof m.mouse !== 'boolean' || !Array.isArray(m.pads)) return null;
      const pads = m.pads
        .filter((p): p is string => typeof p === 'string')
        .slice(0, 4)
        .map((p) => p.replace(/[\u0000-\u001f]/g, '').slice(0, 60));
      return { t: 'dev', kb: m.kb, mouse: m.mouse, pads };
    }
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ */
/* Teclas: KeyboardEvent.code → scancode (conjunto 1) do Windows         */
/* ------------------------------------------------------------------ */

/**
 * [scancode, estendida]. A tecla vai pela POSIÇÃO física: no PC de quem
 * compartilha ela vira o caractere do layout dele (ABNT2, US…), como se o
 * teclado estivesse ligado ali. Jogos leem scancode (WASD é posição).
 * Teclas fora desta tabela não passam. As teclas Windows (Meta) ficam de fora
 * de propósito: abririam o menu Iniciar do anfitrião.
 */
export const KEY_SCANCODES: Record<string, readonly [number, 0 | 1]> = {
  Escape: [0x01, 0],
  Digit1: [0x02, 0], Digit2: [0x03, 0], Digit3: [0x04, 0], Digit4: [0x05, 0], Digit5: [0x06, 0],
  Digit6: [0x07, 0], Digit7: [0x08, 0], Digit8: [0x09, 0], Digit9: [0x0a, 0], Digit0: [0x0b, 0],
  Minus: [0x0c, 0], Equal: [0x0d, 0], Backspace: [0x0e, 0], Tab: [0x0f, 0],
  KeyQ: [0x10, 0], KeyW: [0x11, 0], KeyE: [0x12, 0], KeyR: [0x13, 0], KeyT: [0x14, 0],
  KeyY: [0x15, 0], KeyU: [0x16, 0], KeyI: [0x17, 0], KeyO: [0x18, 0], KeyP: [0x19, 0],
  BracketLeft: [0x1a, 0], BracketRight: [0x1b, 0], Enter: [0x1c, 0], ControlLeft: [0x1d, 0],
  KeyA: [0x1e, 0], KeyS: [0x1f, 0], KeyD: [0x20, 0], KeyF: [0x21, 0], KeyG: [0x22, 0],
  KeyH: [0x23, 0], KeyJ: [0x24, 0], KeyK: [0x25, 0], KeyL: [0x26, 0],
  Semicolon: [0x27, 0], Quote: [0x28, 0], Backquote: [0x29, 0], ShiftLeft: [0x2a, 0], Backslash: [0x2b, 0],
  KeyZ: [0x2c, 0], KeyX: [0x2d, 0], KeyC: [0x2e, 0], KeyV: [0x2f, 0], KeyB: [0x30, 0],
  KeyN: [0x31, 0], KeyM: [0x32, 0], Comma: [0x33, 0], Period: [0x34, 0], Slash: [0x35, 0],
  ShiftRight: [0x36, 0], NumpadMultiply: [0x37, 0], AltLeft: [0x38, 0], Space: [0x39, 0], CapsLock: [0x3a, 0],
  F1: [0x3b, 0], F2: [0x3c, 0], F3: [0x3d, 0], F4: [0x3e, 0], F5: [0x3f, 0],
  F6: [0x40, 0], F7: [0x41, 0], F8: [0x42, 0], F9: [0x43, 0], F10: [0x44, 0],
  NumLock: [0x45, 1], ScrollLock: [0x46, 0],
  Numpad7: [0x47, 0], Numpad8: [0x48, 0], Numpad9: [0x49, 0], NumpadSubtract: [0x4a, 0],
  Numpad4: [0x4b, 0], Numpad5: [0x4c, 0], Numpad6: [0x4d, 0], NumpadAdd: [0x4e, 0],
  Numpad1: [0x4f, 0], Numpad2: [0x50, 0], Numpad3: [0x51, 0], Numpad0: [0x52, 0], NumpadDecimal: [0x53, 0],
  IntlBackslash: [0x56, 0], F11: [0x57, 0], F12: [0x58, 0],
  IntlRo: [0x73, 0], NumpadComma: [0x7e, 0],
  NumpadEnter: [0x1c, 1], ControlRight: [0x1d, 1], NumpadDivide: [0x35, 1], AltRight: [0x38, 1],
  Home: [0x47, 1], ArrowUp: [0x48, 1], PageUp: [0x49, 1], ArrowLeft: [0x4b, 1], ArrowRight: [0x4d, 1],
  End: [0x4f, 1], ArrowDown: [0x50, 1], PageDown: [0x51, 1], Insert: [0x52, 1], Delete: [0x53, 1],
  ContextMenu: [0x5d, 1],
};

/** Gamepad API, mapeamento "standard": índice do botão → bit XB. Os gatilhos (6, 7) são analógicos. */
export const STANDARD_BUTTONS: readonly (number | null)[] = [
  XB.a, XB.b, XB.x, XB.y, XB.lb, XB.rb, null, null, XB.back, XB.start, XB.ls, XB.rs, XB.up, XB.down, XB.left, XB.right, XB.guide,
];

/* ------------------------------------------------------------------ */
/* Página de quem compartilha → Ponte (ws://127.0.0.1:47613/input)       */
/* ------------------------------------------------------------------ */

export type PonteInputTarget = { kind: 'window'; hwnd: number } | { kind: 'monitor'; index: number };

export interface PonteWindowInfo {
  hwnd: number;
  title: string;
  process: string;
  pid: number;
  /** Retângulo visível na tela (pixels físicos). */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PonteMonitorInfo {
  index: number;
  name: string;
  primary: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type PonteInputClientMessage =
  | { t: 'hello' }
  | { t: 'targets' }
  /** Liga a injeção para um alvo. Sem 'arm', a Ponte descarta todo comando. */
  | { t: 'arm'; target: PonteInputTarget; padType: 'xbox' | 'ds4' }
  /** Desliga, solta todas as teclas e botões e desconecta os controles virtuais. */
  | { t: 'disarm' }
  /** u = número curto do espectador (quem compartilha atribui). */
  | { t: 'k'; u: number; sc: number; e: 0 | 1; d: 0 | 1 }
  | { t: 'mb'; u: number; b: number; d: 0 | 1 }
  | { t: 'ma'; u: number; x: number; y: number }
  | { t: 'mr'; u: number; x: number; y: number }
  | { t: 'mw'; u: number; x: number; y: number }
  | ({ t: 'gp'; u: number } & RpPadState)
  | { t: 'gpx'; u: number; i: number }
  /** Solta tudo daquele espectador e desconecta os controles dele. */
  | { t: 'rel'; u: number }
  | { t: 'ping' };

export type PonteInputServerMessage =
  | { t: 'hello'; app: 'alexandrus-ponte'; version: string; input: true; gamepad: boolean; gamepadError?: string; hotkey: string | null }
  | { t: 'targets'; windows: PonteWindowInfo[]; monitors: PonteMonitorInfo[] }
  | { t: 'armed'; target: PonteInputTarget; title: string }
  | { t: 'disarmed'; reason: 'requested' | 'hotkey' | 'target-closed' | 'replaced' }
  /** Controles virtuais ligados agora (u, i, tipo). */
  | { t: 'pads'; items: { u: number; i: number; type: 'xbox' | 'ds4' }[] }
  /** Comandos chegando mas a janela alvo não está em primeiro plano (no máximo 1 aviso/2 s). */
  | { t: 'background' }
  | { t: 'pong' }
  | { t: 'error'; code: string; message: string };

/** Atalho no PC de quem compartilha que corta todos os comandos remotos na hora. */
export const RP_PANIC_HOTKEY = 'Ctrl+Shift+F11';
