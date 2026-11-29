import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { FLY, flyPos, type FlyView, type ThrowItem, type ThrowView } from '@protocol';
import { getArsenal, costOf, refundLocal, setArsenal, spendLocal, syncFromRetry, useArsenal } from './arsenal.ts';
import { usePg, usePgEvent } from './hooks.ts';
import { reducedMotion } from './loop.ts';
import { getPrefs, usePrefs } from './prefs.ts';
import { playUi, unlockAudio, type UiSound } from './sfx.ts';
import type { PlaygroundStore } from './store.ts';
import { DRIP_COLOR, seeded, SPLAT_LIFE, SPLAT_SIZE, ThrowIcon } from './throwArt.tsx';
import { splatImage } from './splatImage.tsx';
import './screenfx.css';

/*
 * A camada por cima da tela de quem transmite. Tudo é desenhado aqui, no
 * Alexandrus de cada pessoa: nada vai para o computador nem para o jogo de
 * quem transmite.
 *
 * Coordenadas: o servidor e a rede falam em 0–1000 sobre a IMAGEM (sem as
 * faixas pretas do object-fit: contain). Esta camada mede onde a imagem está
 * dentro do elemento de vídeo e posiciona tudo numa caixa do mesmo tamanho,
 * então o tomate cai no mesmo ponto do jogo em qualquer tela.
 */

interface Hit extends ThrowView {
  phase: 'fly' | 'hit';
  /** A marca já desenhada como imagem (vazio no confete). */
  img: string;
  /** De onde o objeto sai (px, relativo ao alvo). */
  dx: number;
  dy: number;
  wiped?: number;
}

interface Box {
  l: number;
  t: number;
  w: number;
  h: number;
}

const MAX_HITS = 24;
/** Duração do sumiço no fim da vida de cada marca. */
const FADE_MS = 1100;
/** Mais que isso voando ao mesmo tempo: os novos já chegam estourados (sem voo). */
const MAX_FLYING = 6;
const IMPACT: Record<ThrowItem, UiSound> = {
  tomate: 'splat',
  ovo: 'egg',
  torta: 'pie',
  balao: 'splash',
  gosma: 'splat',
  confete: 'pop-confetti',
  buque: 'whoosh-soft',
  coracao: 'blip',
  carimbo: 'stamp',
  pedra: 'crack',
};

/** De que lado cada pessoa "arremessa" (sempre o mesmo para a mesma pessoa). */
function launchSide(pid: string): number {
  const r = seeded(pid);
  return 0.12 + r() * 0.76;
}

let soundTimes: number[] = [];
/** Muitos arremessos juntos: no máximo 6 impactos com som por segundo. */
function impactSound(kind: UiSound, pitch: number, leak: boolean) {
  const p = getPrefs();
  if (p.muted || leak) return;
  const now = performance.now();
  soundTimes = soundTimes.filter((t) => now - t < 1000);
  if (soundTimes.length >= 6) return;
  soundTimes.push(now);
  playUi(kind, p.volume * 0.7, pitch);
}

interface Props {
  store: PlaygroundStore;
  /** De quem é esta tela (peerId de quem transmite). */
  screen: string;
  /** O som da minha transmissão pega o navegador: efeitos mudos aqui. */
  leak: boolean;
  /** É a MINHA tela (prévia de quem transmite): versão leve, para não roubar
   *  máquina do codificador do vídeo. */
  own?: boolean;
}

export const ScreenFx = memo(function ScreenFx({ store, screen, leak, own = false }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [hits, setHits] = useState<Hit[]>([]);
  const [fly, setFly] = useState<FlyView | null>(() => {
    const f = store.getState().snap?.fly ?? null;
    return f && f.s === screen ? f : null;
  });
  const [notes, setNotes] = useState<{ id: number; x: number; y: number; text: string; kind: 'swat' | 'gone' | 'wipe' }[]>([]);
  const [wiper, setWiper] = useState<{ id: number; by: string } | null>(null);
  const arsenal = useArsenal();
  const prefs = usePrefs();
  const enabled = usePg(store, (s) => !!s.snap && s.snap.settings.enabled && s.snap.settings.throws);
  const pid = usePg(store, (s) => s.snap?.you.pid ?? null);
  const boxRef = useRef<Box | null>(null);
  const flyingRef = useRef(0);
  boxRef.current = box;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const flyEl = useRef<HTMLDivElement>(null);
  const flyBody = useRef<HTMLSpanElement>(null);
  const noteSeq = useRef(0);

  /* ---------------- onde a imagem está ---------------- */
  useLayoutEffect(() => {
    const el = root.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const measure = () => {
      const v = host.querySelector<HTMLVideoElement>('video');
      videoRef.current = v;
      if (!v) return setBox(null);
      const vr = v.getBoundingClientRect();
      const hr = el.getBoundingClientRect();
      const vw = v.videoWidth || 16;
      const vh = v.videoHeight || 9;
      const k = Math.min(vr.width / vw, vr.height / vh);
      const w = vw * k;
      const h = vh * k;
      setBox({ l: vr.left - hr.left + (vr.width - w) / 2, t: vr.top - hr.top + (vr.height - h) / 2, w, h });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    // o vídeo troca de resolução (fonte nova, ajuste automático): mede de novo
    const v = host.querySelector('video');
    v?.addEventListener('loadedmetadata', measure);
    v?.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      v?.removeEventListener('loadedmetadata', measure);
      v?.removeEventListener('resize', measure);
    };
  }, [screen]);

  const note = useCallback((x: number, y: number, text: string, kind: 'swat' | 'gone' | 'wipe') => {
    const id = ++noteSeq.current;
    setNotes((n) => [...n.slice(-3), { id, x, y, text, kind }]);
    window.setTimeout(() => setNotes((n) => n.filter((v) => v.id !== id)), 2400);
  }, []);

  /* ---------------- eventos ---------------- */
  usePgEvent(store, 'throw', (e) => {
    const t = e.t;
    if (t.s !== screen) return;
    const b = boxRef.current;
    const late = own || store.serverNow() - t.at > 1500 || document.hidden || reducedMotion() || getPrefs().light || flyingRef.current >= MAX_FLYING;
    const sx = launchSide(t.from) * (b?.w ?? 1000);
    const hx = ((b?.w ?? 1000) * t.x) / 1000;
    const hy = ((b?.h ?? 1000) * t.y) / 1000;
    const img = t.item === 'confete' ? '' : splatImage(t.id, t.item, t.st);
    const hit: Hit = { ...t, img, phase: late ? 'hit' : 'fly', dx: sx - hx, dy: (b?.h ?? 600) * 1.12 - hy };
    if (!late) flyingRef.current++;
    setHits((h) => {
      const next = [...h, hit];
      return next.length > MAX_HITS ? next.slice(next.length - MAX_HITS) : next;
    });
    if (late) impactSound(IMPACT[t.item], 0.9 + Math.random() * 0.25, leak);
  });

  usePgEvent(store, 'wipe', (e) => {
    if (e.s !== screen) return;
    const id = ++noteSeq.current;
    setWiper({ id, by: e.from === pid ? 'Você' : e.by });
    setHits((h) => h.map((x) => ({ ...x, wiped: id })));
    impactSound('squeegee', 1, leak);
    window.setTimeout(() => {
      setHits((h) => h.filter((x) => x.wiped !== id));
      setWiper((w) => (w?.id === id ? null : w));
    }, 1400);
  });

  usePgEvent(store, 'fly', (e) => {
    if (e.fly.s !== screen) return;
    setFly(e.fly);
    impactSound('buzz', 1, leak);
  });

  usePgEvent(store, 'swat', (e) => {
    if (e.s !== screen) return;
    setFly((f) => (f?.id === e.id ? null : f));
    note(e.x, e.y, `${e.from === pid ? 'Você' : e.by} pegou a mosca!`, 'swat');
    impactSound('swat', 1, leak);
  });

  usePgEvent(store, 'err', (e) => {
    if (e.act !== 'throw') return;
    const item = getArsenal().item;
    const cost = item ? costOf(item) : 1;
    if (e.code === 'cooldown' && e.retry) syncFromRetry(cost, e.retry);
    else refundLocal(cost);
  });

  /* ---------------- a mosca voando ---------------- */
  useEffect(() => {
    if (!fly) return;
    let raf = 0;
    let lastX = 0;
    const tick = () => {
      const now = store.serverNow();
      const b = boxRef.current;
      const el = flyEl.current;
      if (now > fly.until) {
        const p = flyPos(fly.seed, fly.until);
        note(p.x, p.y, 'A mosca fugiu!', 'gone');
        setFly((f) => (f?.id === fly.id ? null : f));
        return;
      }
      if (b && el && !document.hidden) {
        const p = flyPos(fly.seed, now);
        const x = (b.w * p.x) / 1000;
        const y = (b.h * p.y) / 1000;
        const face = x >= lastX ? 1 : -1;
        lastX = x;
        // só o corpo vira; o nome embaixo continua legível
        el.style.transform = `translate(${x}px, ${y}px)`;
        if (flyBody.current) flyBody.current.style.transform = `scaleX(${face})`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fly, store, note]);

  /* ---------------- mirar e jogar ---------------- */
  const toImage = (clientX: number, clientY: number) => {
    const el = root.current;
    const b = boxRef.current;
    if (!el || !b) return null;
    const r = el.getBoundingClientRect();
    const x = Math.round(((clientX - r.left - b.l) / b.w) * 1000);
    const y = Math.round(((clientY - r.top - b.t) / b.h) * 1000);
    if (x < 0 || y < 0 || x > 1000 || y > 1000) return null;
    return { x, y };
  };

  const onAim = (e: React.PointerEvent<HTMLDivElement>) => {
    const item = getArsenal().item;
    if (!item) return;
    e.preventDefault();
    const pt = toImage(e.clientX, e.clientY);
    if (!pt) return;
    unlockAudio();
    const cost = costOf(item);
    if (!spendLocal(cost)) {
      note(pt.x, pt.y, 'Sem munição, recarregando…', 'gone');
      return;
    }
    const ok = store.send({ k: 'throw', item, s: screen, x: pt.x, y: pt.y, ...(item === 'carimbo' ? { st: getArsenal().stamp } : {}) });
    if (!ok) refundLocal(cost);
    else if (!getPrefs().muted && !leak) playUi('throw', getPrefs().volume * 0.5, 0.9 + Math.random() * 0.3);
  };

  const onSwat = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!fly) return;
    e.stopPropagation();
    e.preventDefault();
    const pt = toImage(e.clientX, e.clientY);
    if (!pt) return;
    unlockAudio();
    store.send({ k: 'swat', id: fly.id, x: pt.x, y: pt.y });
  };

  /* projétil chegou: vira marca */
  const land = useCallback(
    (id: string, item: ThrowItem) => {
      flyingRef.current = Math.max(0, flyingRef.current - 1);
      setHits((h) => h.map((x) => (x.id === id ? { ...x, phase: 'hit' } : x)));
      impactSound(IMPACT[item], 0.9 + Math.random() * 0.25, leak);
      if (item === 'pedra') {
        // a tela dá uma tremidinha (só o vídeo, uma vez)
        videoRef.current?.animate(
          [{ transform: 'translate(0,0)' }, { transform: 'translate(-6px,3px)' }, { transform: 'translate(5px,-4px)' }, { transform: 'translate(-3px,2px)' }, { transform: 'translate(0,0)' }],
          { duration: 280, easing: 'ease-out' },
        );
      }
    },
    [leak],
  );

  const remove = useCallback((id: string) => setHits((h) => h.filter((x) => x.id !== id)), []);

  // a camada existe sempre (para medir a imagem desde o começo); o conteúdo, só com o recurso ligado
  const show = prefs.showFx && enabled;
  const armed = enabled && arsenal.item !== null;
  const boxStyle: CSSProperties | undefined = box ? { left: box.l, top: box.t, width: box.w, height: box.h } : undefined;

  return (
    <div ref={root} className="pg-screen" data-armed={armed || undefined}>
      {box && (
        <div className="pg-screen__box" style={boxStyle}>
          {show &&
            hits.map((h) => (
              <HitView key={h.id} hit={h} boxW={box.w} mine={h.from === pid} light={own || prefs.light} onLand={land} onDone={remove} />
            ))}
          {wiper && show && (
            <div key={wiper.id} className="pg-wiper" aria-hidden>
              <span className="pg-wiper__blade" />
              <span className="pg-wiper__tag">{wiper.by} passou o rodo</span>
            </div>
          )}
          {armed && (
            <div
              className="pg-aim"
              onPointerDown={onAim}
              role="button"
              aria-label="Toque na tela para arremessar"
              data-item={arsenal.item ?? undefined}
            />
          )}
          {fly && show && (
            <div ref={flyEl} className="pg-fly" onPointerDown={onSwat} role="button" aria-label="Mosca: toque para acertar">
              <span ref={flyBody} className="pg-fly__body">
                <span className="pg-fly__wing pg-fly__wing--a" />
                <span className="pg-fly__wing pg-fly__wing--b" />
                <svg viewBox="0 0 40 30" width="40" height="30" aria-hidden>
                  <ellipse cx="18" cy="17" rx="11" ry="8" fill="#1d2b3a" />
                  <ellipse cx="15" cy="13" rx="5" ry="2.4" fill="#fff" opacity="0.35" />
                  <circle cx="30" cy="15" r="6" fill="#26384a" />
                  <circle cx="32" cy="12" r="3.4" fill="#d0262a" />
                  <circle cx="33" cy="11" r="1.1" fill="#fff" />
                  <path d="M10 24l-3 5M16 25l-1 5M22 25l2 5" stroke="#1d2b3a" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </span>
              <span className="pg-fly__by">mosca de {fly.from === pid ? 'você' : fly.by}</span>
            </div>
          )}
          {notes.map((n) => (
            <span key={n.id} className={`pg-screen__note pg-screen__note--${n.kind}`} style={{ left: `${n.x / 10}%`, top: `${n.y / 10}%` }}>
              {n.kind === 'swat' && <SquashedFly />}
              <b>{n.text}</b>
            </span>
          ))}
        </div>
      )}
    </div>
  );
});

function SquashedFly() {
  return (
    <svg className="pg-screen__squash" viewBox="-30 -30 60 60" width="56" height="56" aria-hidden>
      <path d="M-18 -4c6-10 26-12 34 -2 6 8-2 18-16 18s-24-6-18-16Z" fill="#1d2b3a" opacity="0.85" />
      <path d="M-24 -14l10 6M20 -18l-8 8M-22 14l10-6M22 14l-10-6" stroke="#1d2b3a" strokeWidth="3" strokeLinecap="round" />
      <ellipse cx="-6" cy="-14" rx="10" ry="5" fill="rgba(200,235,255,0.6)" stroke="#fff" strokeWidth="1" />
      <ellipse cx="10" cy="-14" rx="10" ry="5" fill="rgba(200,235,255,0.6)" stroke="#fff" strokeWidth="1" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Um arremesso: voo, impacto, pingos, sumiço                           */
/* ------------------------------------------------------------------ */

const HitView = memo(function HitView({
  hit,
  boxW,
  mine,
  light,
  onLand,
  onDone,
}: {
  hit: Hit;
  boxW: number;
  mine: boolean;
  light: boolean;
  onLand: (id: string, item: ThrowItem) => void;
  onDone: (id: string) => void;
}) {
  const proj = useRef<HTMLSpanElement>(null);
  const art = useRef<HTMLSpanElement>(null);
  const [fading, setFading] = useState(false);

  // a marca fica parada (nenhuma animação rodando) e só some no fim da vida
  useEffect(() => {
    if (hit.phase !== 'hit') return;
    const t = window.setTimeout(() => setFading(true), Math.max(400, SPLAT_LIFE[hit.item] - FADE_MS));
    return () => window.clearTimeout(t);
  }, [hit.phase, hit.item]);
  const size = Math.max(36, SPLAT_SIZE[hit.item] * boxW);

  /*
   * Movimentos longos depois do impacto (torta escorregando, buquê caindo,
   * confete voando) vão pela Web Animations API com valores em px: assim o
   * navegador manda para a placa de vídeo. Em CSS eles precisavam de variáveis
   * e porcentagens, que rodam quadro a quadro na thread principal.
   */
  useEffect(() => {
    if (hit.phase !== 'hit' || light) return;
    const root = art.current;
    if (!root) return;
    const anims: Animation[] = [];
    if (hit.item === 'torta') {
      const svg = root.querySelector('.pg-splat__img');
      if (svg) anims.push(svg.animate([{ transform: 'translateY(0)' }, { transform: `translateY(${Math.round(size * 0.28)}px)` }], { duration: 2600, delay: 500, easing: 'cubic-bezier(0.5, 0, 0.9, 0.6)', fill: 'forwards' }));
    }
    if (hit.item === 'buque') {
      const b = root.querySelector<HTMLElement>('.pg-splat__bouquet');
      if (b)
        anims.push(
          b.animate(
            [
              { transform: 'none', opacity: 1 },
              { transform: `translateY(${Math.round(-size * 0.18)}px) rotate(-12deg)`, opacity: 1, offset: 0.14 },
              { transform: `translateY(${Math.round(size * 3)}px) rotate(50deg)`, opacity: 0 },
            ],
            { duration: 1500, easing: 'cubic-bezier(0.4, 0, 0.8, 0.6)', fill: 'forwards' },
          ),
        );
    }
    root.querySelectorAll<HTMLElement>('.pg-drip__in').forEach((el) => {
      const h = el.parentElement?.offsetHeight ?? 40;
      anims.push(
        el.animate([{ transform: `translateY(${-h}px)` }, { transform: 'translateY(0px)' }], {
          duration: 1800,
          delay: Number(el.dataset.delay) || 0,
          easing: 'cubic-bezier(0.25, 0.1, 0.4, 1)',
          fill: 'both',
        }),
      );
    });
    if (hit.item === 'confete') {
      const rnd = seeded(hit.id + 'c');
      root.querySelectorAll<HTMLElement>('.pg-confetto').forEach((el) => {
        const a = rnd() * Math.PI * 2;
        const d = size * (0.4 + rnd() * 0.9);
        const dx = Math.round(Math.cos(a) * d);
        const dy = Math.round(Math.sin(a) * d - size * 0.3);
        const fall = Math.round(size * (0.8 + rnd() * 1.2));
        const rot = Math.round((rnd() - 0.5) * 1080);
        anims.push(
          el.animate(
            [
              { transform: 'translate(0, 0) rotate(0deg) scale(0.4)', opacity: 1 },
              { transform: `translate(${dx}px, ${dy}px) rotate(${Math.round(rot * 0.4)}deg) scale(1)`, opacity: 1, offset: 0.35 },
              { transform: `translate(${dx}px, ${dy + fall}px) rotate(${rot}deg) scale(1)`, opacity: 0 },
            ],
            { duration: 1900, delay: rnd() * 80, easing: 'cubic-bezier(0.15, 0.7, 0.4, 1)', fill: 'both' },
          ),
        );
      });
    }
    return () => anims.forEach((x) => x.cancel());
  }, [hit.phase, hit.item, hit.id, size, light]);

  useEffect(() => {
    if (hit.phase !== 'fly') return;
    const el = proj.current;
    if (!el) return;
    const arc = Math.min(260, Math.abs(hit.dy) * 0.35);
    const spin = (seeded(hit.id)() - 0.5) * 900;
    const anim = el.animate(
      [
        { transform: `translate(${hit.dx}px, ${hit.dy}px) scale(2.8) rotate(0deg)`, opacity: 0.85 },
        { transform: `translate(${hit.dx * 0.42}px, ${hit.dy * 0.38 - arc}px) scale(1.7) rotate(${spin * 0.5}deg)`, opacity: 1, offset: 0.55 },
        { transform: `translate(0px, 0px) scale(0.9) rotate(${spin}deg)`, opacity: 1 },
      ],
      { duration: 480, easing: 'cubic-bezier(0.33, 0.08, 0.7, 1)', fill: 'forwards' },
    );
    anim.onfinish = () => onLand(hit.id, hit.item);
    return () => anim.cancel();
  }, [hit.phase, hit.id, hit.dx, hit.dy, hit.item, onLand]);

  const pos: CSSProperties = { left: `${hit.x / 10}%`, top: `${hit.y / 10}%` };
  if (hit.phase === 'fly') {
    return (
      <span className="pg-proj" style={pos} aria-hidden>
        <span ref={proj} className="pg-proj__obj">
          <ThrowIcon item={hit.item} size={Math.max(30, Math.min(64, boxW * 0.06))} />
        </span>
      </span>
    );
  }

  const rnd = seeded(hit.id + 'p');
  const dripColor = DRIP_COLOR[hit.item];
  const drips = dripColor && !light
    ? Array.from({ length: hit.item === 'gosma' ? 4 : 2 + Math.floor(rnd() * 2) }, (_, i) => ({
        i,
        x: 22 + rnd() * 56,
        len: 0.3 + rnd() * (hit.item === 'gosma' ? 0.6 : 0.45),
        w: 0.05 + rnd() * 0.05,
        delay: rnd() * 0.6,
      }))
    : [];
  const style: CSSProperties = {
    ...pos,
    width: size,
    height: size,
    ['--wd' as string]: `${Math.round(hit.y * 0.55)}ms`,
  };

  return (
    <span
      className={`pg-splat pg-splat--${hit.item}`}
      style={style}
      data-fading={fading || undefined}
      data-wiped={hit.wiped ? '' : undefined}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget && (e.animationName === 'pg-fade-out' || e.animationName === 'pg-wiped')) onDone(hit.id);
      }}
      aria-hidden
    >
      <span ref={art} className="pg-splat__in">
        {/* pingos atrás da mancha: saem por baixo da borda */}
        {drips.map((d) => (
          <span key={d.i} className="pg-drip" style={{ left: `${d.x}%`, width: Math.max(4, size * d.w), height: Math.round(size * d.len) }}>
            <span className="pg-drip__in" style={{ background: dripColor }} data-delay={Math.round((0.2 + d.delay) * 1000)} />
          </span>
        ))}
        {hit.item === 'confete' ? (
          <Confetti n={light ? 8 : 16} />
        ) : (
          <>
            <img className="pg-splat__img" src={hit.img} alt="" decoding="async" draggable={false} />
            {hit.item === 'buque' && (
              <span className="pg-splat__bouquet" hidden={light}>
                <ThrowIcon item="buque" size={size * 0.7} />
              </span>
            )}
          </>
        )}
      </span>
      <span className="pg-splat__by" data-mine={mine || undefined}>
        {mine ? 'você' : hit.by}
      </span>
    </span>
  );
});

function Confetti({ n }: { n: number }) {
  const colors = ['#ff3d2e', '#ffc53d', '#48b52c', '#18c6f2', '#9a72ff', '#ff6fae', '#ffffff'];
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className="pg-confetto" style={{ background: colors[i % colors.length] }} />
      ))}
    </>
  );
}

/** Para a bandeja: o lado "de quem joga" não importa; exporto a duração da mosca. */
export const FLY_SECONDS = Math.round(FLY.lifeMs / 1000);
export const disarm = () => setArsenal({ item: null });
