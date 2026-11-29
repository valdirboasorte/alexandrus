import { useId, type ReactNode } from 'react';
import { STAMPS, type ThrowItem } from '@protocol';
import { ReactionArt } from './art.tsx';

/*
 * Arte dos arremessos: o objeto voando (ícone brilhante) e a marca que ele
 * deixa na tela. A marca é gerada a partir do id do arremesso, então é a
 * mesma em todos os navegadores: o tomate da Bia estoura igualzinho para todo
 * mundo. Tudo SVG estático; só os elementos HTML em volta animam.
 */

/** Gerador determinístico a partir de um texto (o id do arremesso). */
export function seeded(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tamanho da marca, em fração da largura da imagem. */
export const SPLAT_SIZE: Record<ThrowItem, number> = {
  tomate: 0.12,
  ovo: 0.11,
  torta: 0.2,
  balao: 0.17,
  gosma: 0.13,
  confete: 0.14,
  buque: 0.12,
  coracao: 0.085,
  carimbo: 0.17,
  pedra: 0.22,
};

/** Quanto tempo a marca fica (ms), antes de sumir. */
export const SPLAT_LIFE: Record<ThrowItem, number> = {
  tomate: 7000,
  ovo: 7000,
  torta: 8000,
  balao: 3800,
  gosma: 8000,
  confete: 2200,
  buque: 4500,
  coracao: 6500,
  carimbo: 6000,
  pedra: 9000,
};

/* ------------------------------------------------------------------ */
/* Ícones (bandeja e projétil)                                          */
/* ------------------------------------------------------------------ */

export function ThrowIcon({ item, size = 40 }: { item: ThrowItem; size?: number }) {
  const id = useId().replace(/:/g, '');
  const shine = <ellipse cx="25" cy="20" rx="10" ry="5" fill="#fff" opacity="0.65" transform="rotate(-20 25 20)" />;
  let body: ReactNode;
  switch (item) {
    case 'tomate':
      body = (
        <>
          <defs>
            <radialGradient id={`t${id}`} cx="40%" cy="35%" r="70%">
              <stop offset="0" stopColor="#ff9a7a" />
              <stop offset="0.5" stopColor="#f2311d" />
              <stop offset="1" stopColor="#a80f05" />
            </radialGradient>
          </defs>
          <path d="M32 14c13 0 24 9 24 22S45 58 32 58 8 49 8 36s11-22 24-22Z" fill={`url(#t${id})`} stroke="#fff" strokeWidth="2" />
          <path d="M32 16c-3-5-9-6-13-5 4 2 6 4 7 7-5-1-9 1-11 4 5 0 9 0 12-1-1 3-1 6 1 8 1-3 3-5 4-6 1 1 3 3 4 6 2-2 2-5 1-8 3 1 7 1 12 1-2-3-6-5-11-4 1-3 3-5 7-7-4-1-10 0-13 5Z" fill="#48b52c" stroke="#fff" strokeWidth="1.2" />
          {shine}
        </>
      );
      break;
    case 'ovo':
      body = (
        <>
          <defs>
            <radialGradient id={`t${id}`} cx="40%" cy="30%" r="75%">
              <stop offset="0" stopColor="#ffffff" />
              <stop offset="0.7" stopColor="#f6ead6" />
              <stop offset="1" stopColor="#d8c4a2" />
            </radialGradient>
          </defs>
          <path d="M32 6c11 0 20 18 20 32 0 12-9 20-20 20s-20-8-20-20C12 24 21 6 32 6Z" fill={`url(#t${id})`} stroke="#fff" strokeWidth="2" />
          {shine}
        </>
      );
      break;
    case 'torta':
      body = (
        <>
          <ellipse cx="32" cy="42" rx="26" ry="10" fill="#c7843d" stroke="#fff" strokeWidth="2" />
          <path d="M8 38c0-10 11-16 24-16s24 6 24 16c-6 4-14 6-24 6S14 42 8 38Z" fill="#fff8e6" stroke="#fff" strokeWidth="1.5" />
          <path d="M12 36c5 2 10 2 14 0M30 38c4 2 9 2 14 0" stroke="#f0dcb0" strokeWidth="2" fill="none" />
          <circle cx="32" cy="22" r="6" fill="#e0182e" stroke="#fff" strokeWidth="1.5" />
          <path d="M32 16c1-5 4-8 8-9" stroke="#3a8f1c" strokeWidth="2" fill="none" />
          <ellipse cx="22" cy="28" rx="8" ry="3" fill="#fff" opacity="0.8" />
        </>
      );
      break;
    case 'balao':
      body = (
        <>
          <defs>
            <radialGradient id={`t${id}`} cx="38%" cy="32%" r="70%">
              <stop offset="0" stopColor="#d8f7ff" />
              <stop offset="0.55" stopColor="#3fc8f6" />
              <stop offset="1" stopColor="#0a78d0" />
            </radialGradient>
          </defs>
          <path d="M32 6c13 0 22 10 22 23 0 14-11 24-22 26-11-2-22-12-22-26C10 16 19 6 32 6Z" fill={`url(#t${id})`} stroke="#fff" strokeWidth="2" />
          <path d="M29 55l3 5 3-5" fill="#0a78d0" stroke="#fff" strokeWidth="1.2" />
          {shine}
        </>
      );
      break;
    case 'gosma':
      body = (
        <>
          <defs>
            <radialGradient id={`t${id}`} cx="40%" cy="35%" r="70%">
              <stop offset="0" stopColor="#efffb0" />
              <stop offset="0.55" stopColor="#8fe03a" />
              <stop offset="1" stopColor="#3c9a10" />
            </radialGradient>
          </defs>
          <path d="M32 10c12 0 22 8 22 20 0 6-3 9-3 14s3 8 0 11-7-2-10 0-5 5-9 5-6-3-9-5-7 3-10 0 0-6 0-11S10 36 10 30c0-12 10-20 22-20Z" fill={`url(#t${id})`} stroke="#fff" strokeWidth="2" />
          <circle cx="26" cy="30" r="3" fill="#1c5a06" />
          <circle cx="38" cy="30" r="3" fill="#1c5a06" />
          {shine}
        </>
      );
      break;
    case 'confete':
      body = (
        <>
          <path d="M14 56 26 18l20 20L14 56Z" fill="#ffc22e" stroke="#fff" strokeWidth="2" strokeLinejoin="round" />
          <path d="M18 44l6-8M22 52l10-8" stroke="#ff6fae" strokeWidth="3" />
          {[
            [40, 12, '#ff3d2e'],
            [50, 22, '#18c6f2'],
            [44, 28, '#a6e64c'],
            [54, 10, '#9a72ff'],
            [34, 8, '#ff6fae'],
          ].map(([x, y, c]) => (
            <rect key={`${x}${y}`} x={x as number} y={y as number} width="5" height="8" rx="1.5" fill={c as string} transform={`rotate(${(x as number) * 7} ${x} ${y})`} />
          ))}
        </>
      );
      break;
    case 'buque':
      body = (
        <>
          <path d="M24 34 32 60l8-26" fill="#48b52c" stroke="#fff" strokeWidth="1.5" />
          <path d="M24 46h16" stroke="#ff6fae" strokeWidth="4" />
          {[
            [22, 24, '#ff6fae'],
            [34, 18, '#ffd23c'],
            [44, 26, '#ff8b70'],
            [30, 30, '#c9a8ff'],
          ].map(([x, y, c]) => (
            <g key={`${x}${y}`}>
              {[0, 72, 144, 216, 288].map((r) => (
                <ellipse key={r} cx={x as number} cy={(y as number) - 5} rx="3.6" ry="5.4" fill={c as string} stroke="#fff" strokeWidth="0.8" transform={`rotate(${r} ${x} ${y})`} />
              ))}
              <circle cx={x as number} cy={y as number} r="2.6" fill="#fff6b0" />
            </g>
          ))}
        </>
      );
      break;
    case 'coracao':
      return <ReactionArt kind="heart" size={size} />;
    case 'carimbo':
      body = (
        <>
          <rect x="22" y="6" width="20" height="22" rx="8" fill="#9a5a2c" stroke="#fff" strokeWidth="2" />
          <rect x="12" y="28" width="40" height="10" rx="4" fill="#7a4520" stroke="#fff" strokeWidth="2" />
          <rect x="10" y="40" width="44" height="14" rx="4" fill="#e0182e" stroke="#fff" strokeWidth="2" />
          <text x="32" y="51" textAnchor="middle" fontSize="10" fontWeight="900" fill="#fff" fontFamily="Nunito Variable, Nunito, sans-serif">
            GG
          </text>
          <ellipse cx="28" cy="12" rx="5" ry="2.4" fill="#fff" opacity="0.5" />
        </>
      );
      break;
    case 'pedra':
      body = (
        <>
          <defs>
            <radialGradient id={`t${id}`} cx="40%" cy="35%" r="70%">
              <stop offset="0" stopColor="#eef3f7" />
              <stop offset="0.6" stopColor="#9fb0bf" />
              <stop offset="1" stopColor="#5e6e7d" />
            </radialGradient>
          </defs>
          <path d="M14 30c2-12 12-18 22-17 10 1 18 8 17 19-1 12-9 20-21 20-11 0-20-9-18-22Z" fill={`url(#t${id})`} stroke="#fff" strokeWidth="2" />
          <path d="M24 30l4 3M36 24l3-2M38 40l-3 3" stroke="#6d7d8c" strokeWidth="2" strokeLinecap="round" />
          {shine}
        </>
      );
      break;
  }
  return (
    <svg className="pg-throw-icon" width={size} height={size} viewBox="0 0 64 64" aria-hidden focusable="false">
      {body}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Manchas                                                              */
/* ------------------------------------------------------------------ */

/** Contorno de mancha: bolha irregular com "dedos" (curvas suaves pelos pontos médios). */
function blobPath(rnd: () => number, r: number, points = 14, jag = 0.38): string {
  const pts: [number, number][] = [];
  for (let i = 0; i < points; i++) {
    const a = (i / points) * Math.PI * 2 + (rnd() - 0.5) * 0.25;
    const spike = rnd() < 0.35 ? 1 + jag * (0.6 + rnd()) : 1 - jag * 0.35 * rnd();
    const rr = r * (0.82 + rnd() * 0.22) * spike;
    pts.push([Math.cos(a) * rr, Math.sin(a) * rr]);
  }
  const mid = (a: [number, number], b: [number, number]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const m0 = mid(pts[pts.length - 1], pts[0]);
  let d = `M${m0[0].toFixed(1)} ${m0[1].toFixed(1)}`;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const m = mid(p, pts[(i + 1) % pts.length]);
    d += `Q${p[0].toFixed(1)} ${p[1].toFixed(1)} ${m[0].toFixed(1)} ${m[1].toFixed(1)}`;
  }
  return d + 'Z';
}

function droplets(rnd: () => number, r: number, n: number) {
  return Array.from({ length: n }, () => {
    const a = rnd() * Math.PI * 2;
    const d = r * (1.15 + rnd() * 0.7);
    return { x: Math.cos(a) * d, y: Math.sin(a) * d, r: r * (0.04 + rnd() * 0.11) };
  });
}

interface SplatProps {
  id: string;
  item: ThrowItem;
  st?: number;
}

/**
 * A marca, num SVG de 200×200 centrado (o embrulho HTML define o tamanho).
 * Pingos que escorrem ficam de fora, como elementos HTML (ver ScreenFx).
 */
export function SplatArt({ id, item, st }: SplatProps) {
  const rnd = seeded(id);
  const gid = `s${id.replace(/[^A-Za-z0-9]/g, '')}`;
  const R = 62;
  let body: ReactNode = null;
  switch (item) {
    case 'tomate': {
      const drops = droplets(rnd, R, 9);
      body = (
        <>
          <defs>
            <radialGradient id={gid} cx="45%" cy="40%" r="60%">
              <stop offset="0" stopColor="#ff6a4d" />
              <stop offset="0.6" stopColor="#e4220f" />
              <stop offset="1" stopColor="#9c0d04" />
            </radialGradient>
          </defs>
          <path d={blobPath(rnd, R, 16, 0.45)} fill={`url(#${gid})`} />
          {drops.map((d, i) => (
            <circle key={i} cx={d.x} cy={d.y} r={d.r} fill="#d81f0d" />
          ))}
          <path d={blobPath(rnd, R * 0.5, 10, 0.3)} fill="#ff8a6a" opacity="0.7" />
          {Array.from({ length: 7 }, (_, i) => {
            const a = rnd() * Math.PI * 2;
            const d = R * 0.45 * rnd();
            return <ellipse key={i} cx={Math.cos(a) * d} cy={Math.sin(a) * d} rx="3.4" ry="2" fill="#ffe08a" transform={`rotate(${a * 57} ${Math.cos(a) * d} ${Math.sin(a) * d})`} />;
          })}
          <path d="M-30 -30c8-10 22-14 34-12" stroke="#fff" strokeWidth="7" strokeLinecap="round" opacity="0.5" fill="none" />
        </>
      );
      break;
    }
    case 'ovo': {
      body = (
        <>
          <defs>
            <radialGradient id={gid} cx="40%" cy="35%" r="60%">
              <stop offset="0" stopColor="#ffe36b" />
              <stop offset="0.7" stopColor="#ffab12" />
              <stop offset="1" stopColor="#e07800" />
            </radialGradient>
          </defs>
          {(() => {
            const white = blobPath(rnd, R, 14, 0.5);
            return <path d={white} fill="#fffdf4" fillOpacity="0.93" stroke="#efe4cc" strokeWidth="2" />;
          })()}
          <circle cx={(rnd() - 0.5) * 18} cy={(rnd() - 0.5) * 18} r={R * 0.38} fill={`url(#${gid})`} stroke="#fff" strokeWidth="2" />
          <ellipse cx="-8" cy="-12" rx="9" ry="5" fill="#fff" opacity="0.75" />
          {Array.from({ length: 5 }, (_, i) => {
            const a = rnd() * Math.PI * 2;
            const d = R * (0.9 + rnd() * 0.5);
            const x = Math.cos(a) * d;
            const y = Math.sin(a) * d;
            return <path key={i} d={`M${x} ${y}l9 -4 3 9 -10 2Z`} fill="#fbf3e2" stroke="#d6c3a0" strokeWidth="1" transform={`rotate(${rnd() * 360} ${x} ${y})`} />;
          })}
        </>
      );
      break;
    }
    case 'torta': {
      const drops = droplets(rnd, R, 7);
      body = (
        <>
          <defs>
            <radialGradient id={gid} cx="45%" cy="40%" r="60%">
              <stop offset="0" stopColor="#ffffff" />
              <stop offset="0.75" stopColor="#fff3d6" />
              <stop offset="1" stopColor="#efd9a6" />
            </radialGradient>
          </defs>
          <path d={blobPath(rnd, R * 1.05, 18, 0.32)} fill={`url(#${gid})`} />
          {drops.map((d, i) => (
            <circle key={i} cx={d.x} cy={d.y} r={d.r * 1.2} fill="#fff6e0" />
          ))}
          {Array.from({ length: 8 }, (_, i) => {
            const a = rnd() * Math.PI * 2;
            const d = R * (0.55 + rnd() * 0.5);
            const x = Math.cos(a) * d;
            const y = Math.sin(a) * d;
            return <path key={i} d={`M${x} ${y}l10 -3 4 8 -11 3Z`} fill="#c7843d" stroke="#9a5a22" strokeWidth="1" transform={`rotate(${rnd() * 360} ${x} ${y})`} />;
          })}
          <circle cx="6" cy="-6" r="10" fill="#e0182e" stroke="#fff" strokeWidth="2" />
          <ellipse cx="2" cy="-10" rx="4" ry="2.4" fill="#fff" opacity="0.8" />
          <path d="M8 -16c3 -10 8 -14 14 -15" stroke="#3a8f1c" strokeWidth="3" fill="none" strokeLinecap="round" />
        </>
      );
      break;
    }
    case 'balao': {
      const drops = droplets(rnd, R, 14);
      body = (
        <>
          <path d={blobPath(rnd, R, 20, 0.5)} fill="rgba(140,225,255,0.28)" stroke="rgba(255,255,255,0.85)" strokeWidth="3" />
          {drops.map((d, i) => (
            <g key={i}>
              <circle cx={d.x} cy={d.y} r={d.r * 1.3} fill="rgba(160,232,255,0.45)" stroke="rgba(255,255,255,0.9)" strokeWidth="1.5" />
              <circle cx={d.x - d.r * 0.4} cy={d.y - d.r * 0.4} r={d.r * 0.35} fill="#fff" />
            </g>
          ))}
          {Array.from({ length: 4 }, (_, i) => {
            const a = rnd() * Math.PI * 2;
            const x = Math.cos(a) * R * 0.8;
            const y = Math.sin(a) * R * 0.8;
            return <path key={i} d={`M${x} ${y}q6 -8 12 0q-6 6 -12 0Z`} fill="#18a9e8" transform={`rotate(${rnd() * 360} ${x} ${y})`} />;
          })}
          <path d="M-34 -20c10-16 30-22 46-18" stroke="#fff" strokeWidth="5" strokeLinecap="round" opacity="0.7" fill="none" />
        </>
      );
      break;
    }
    case 'gosma': {
      const drops = droplets(rnd, R, 8);
      body = (
        <>
          <defs>
            <radialGradient id={gid} cx="42%" cy="38%" r="62%">
              <stop offset="0" stopColor="#e8ff9a" />
              <stop offset="0.6" stopColor="#7ed321" />
              <stop offset="1" stopColor="#3c8a0a" />
            </radialGradient>
          </defs>
          <path d={blobPath(rnd, R, 15, 0.5)} fill={`url(#${gid})`} opacity="0.95" />
          {drops.map((d, i) => (
            <circle key={i} cx={d.x} cy={d.y} r={d.r * 1.1} fill="#7ed321" />
          ))}
          {Array.from({ length: 6 }, (_, i) => (
            <circle key={i} cx={(rnd() - 0.5) * R} cy={(rnd() - 0.5) * R} r={2 + rnd() * 5} fill="none" stroke="#efffc0" strokeWidth="1.6" opacity="0.8" />
          ))}
          <path d="M-28 -28c8-10 22-14 34-12" stroke="#fff" strokeWidth="6" strokeLinecap="round" opacity="0.6" fill="none" />
        </>
      );
      break;
    }
    case 'pedra': {
      // vidro trincado em teia: raios retos saindo do impacto, ligados por
      // segmentos retos em dois anéis (como para-brisa atingido), e o furo no meio
      const n = 8 + Math.floor(rnd() * 3);
      const rays = Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2 + (rnd() - 0.5) * 0.45;
        const len = R * (1.25 + rnd() * 0.75);
        // um leve desvio no meio: trinca de verdade não é reta perfeita
        const bend = (rnd() - 0.5) * 0.16;
        return { a, len, bend };
      });
      const at = (ray: (typeof rays)[number], f: number) => {
        const a = ray.a + (f > 0.5 ? ray.bend : 0);
        return [Math.cos(a) * ray.len * f, Math.sin(a) * ray.len * f] as const;
      };
      const rayPaths = rays.map((r) => {
        const m = at(r, 0.5);
        const e = at(r, 1);
        return `M0 0L${m[0].toFixed(1)} ${m[1].toFixed(1)}L${e[0].toFixed(1)} ${e[1].toFixed(1)}`;
      });
      const web: string[] = [];
      for (const f of [0.32, 0.62]) {
        for (let i = 0; i < n; i++) {
          if (rnd() < 0.25) continue; // nem todo pedaço da teia trinca
          const p = at(rays[i], f * (0.9 + rnd() * 0.2));
          const q = at(rays[(i + 1) % n], f * (0.9 + rnd() * 0.2));
          web.push(`M${p[0].toFixed(1)} ${p[1].toFixed(1)}L${q[0].toFixed(1)} ${q[1].toFixed(1)}`);
        }
      }
      const all = [...rayPaths, ...web].join('');
      body = (
        <>
          {/* lascas de vidro com brilho entre os raios do centro */}
          {rays.slice(0, 4).map((r, i) => {
            const p = at(r, 0.3);
            const q = at(rays[(i + 1) % n], 0.3);
            return <path key={i} d={`M0 0L${p[0]} ${p[1]}L${q[0]} ${q[1]}Z`} fill="#fff" opacity={0.1 + rnd() * 0.16} />;
          })}
          <path d={all} stroke="rgba(10,30,60,0.5)" strokeWidth="4.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          <path d={all} stroke="#ffffff" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          <circle r="11" fill="rgba(8,28,58,0.6)" stroke="#fff" strokeWidth="3" />
          <circle r="5" cx="-3" cy="-3" fill="#fff" opacity="0.55" />
        </>
      );
      break;
    }
    case 'carimbo': {
      const text = STAMPS[st ?? 0] ?? 'GG';
      body = (
        <g transform={`rotate(${(rnd() - 0.5) * 26})`}>
          <rect x="-86" y="-38" width="172" height="76" rx="16" fill="rgba(255,255,255,0.18)" stroke="#e0182e" strokeWidth="8" />
          <rect x="-74" y="-27" width="148" height="54" rx="9" fill="none" stroke="#e0182e" strokeWidth="2.5" opacity="0.8" />
          <text
            x="0"
            y={text.length > 5 ? 13 : 16}
            textAnchor="middle"
            fontFamily="Segoe UI Black, Arial Black, Segoe UI, Arial, sans-serif"
            fontWeight="900"
            fontSize={text.length > 5 ? 34 : 46}
            fill="#e0182e"
            letterSpacing="1"
          >
            {text}
          </text>
          {Array.from({ length: 10 }, (_, i) => (
            <circle key={i} cx={(rnd() - 0.5) * 160} cy={(rnd() - 0.5) * 70} r={1 + rnd() * 2.6} fill="#fff" opacity="0.7" />
          ))}
        </g>
      );
      break;
    }
    case 'buque': {
      body = (
        <>
          {Array.from({ length: 14 }, (_, i) => {
            const a = rnd() * Math.PI * 2;
            const d = R * (0.2 + rnd());
            const x = Math.cos(a) * d;
            const y = Math.sin(a) * d;
            const c = ['#ff6fae', '#ffb3cf', '#ffd23c', '#c9a8ff'][i % 4];
            return <ellipse key={i} cx={x} cy={y} rx="6" ry="9" fill={c} stroke="#fff" strokeWidth="1.2" transform={`rotate(${rnd() * 360} ${x} ${y})`} />;
          })}
        </>
      );
      break;
    }
    case 'coracao':
    case 'confete':
      body = null;
      break;
  }
  if (item === 'coracao') {
    body = (
      <g transform="translate(-100 -100)">
        <ReactionArt kind="heart" size={200} />
      </g>
    );
  }
  // margem de 30 em volta: pingos e trincas passam da borda e a imagem não pode cortá-los
  return (
    <svg className="pg-splat__svg" viewBox="-130 -130 260 260" aria-hidden focusable="false">
      {body}
    </svg>
  );
}

/** Cor dos pingos que escorrem de cada marca (null = não escorre). */
export const DRIP_COLOR: Partial<Record<ThrowItem, string>> = {
  tomate: '#d81f0d',
  ovo: '#ffb51e',
  torta: '#fff3d6',
  balao: 'rgba(150,228,255,0.75)',
  gosma: '#7ed321',
};
