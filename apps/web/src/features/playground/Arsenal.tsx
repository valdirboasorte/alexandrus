import { useEffect, useRef, useState } from 'react';
import { AMMO, FLY, PG_COOLDOWN, STAMPS, THROWABLES, type ThrowItem } from '@protocol';
import { Glyph } from './art.tsx';
import { ammoNow, setArsenal, useArsenal } from './arsenal.ts';
import { useCooldown, usePg, usePgEvent } from './hooks.ts';
import { unlockAudio } from './sfx.ts';
import { ERR_TEXT, type PlaygroundStore } from './store.ts';
import { ThrowIcon } from './throwArt.tsx';
import './screenfx.css';

/*
 * O arsenal: escolhe o que jogar e clica na tela de quem transmite. Fica na
 * camada de efeitos do palco (fora do dock, que rola e cortaria a bandeja).
 */

/** Tomatinhos de munição, redesenhados enquanto enchem. */
function AmmoBar() {
  const [lvl, setLvl] = useState(ammoNow);
  useArsenal();
  useEffect(() => {
    const id = window.setInterval(() => setLvl(ammoNow()), 250);
    return () => window.clearInterval(id);
  }, []);
  return (
    <span className="pg-ammo" role="meter" aria-valuemin={0} aria-valuemax={AMMO.max} aria-valuenow={Math.floor(lvl)} aria-label="Munição">
      {Array.from({ length: AMMO.max }, (_, i) => (
        <span key={i} className="pg-ammo__pip" style={{ ['--fill' as string]: Math.max(0, Math.min(1, lvl - i)) }} />
      ))}
    </span>
  );
}

interface TrayProps {
  store: PlaygroundStore;
  /** Tela que o rodo e a mosquinha usam (a que está em foco). */
  screen: string | null;
  screenName: string;
  onClose: () => void;
}

export function ArsenalTray({ store, screen, screenName, onClose }: TrayProps) {
  const arsenal = useArsenal();
  const muted = usePg(store, (s) => s.snap?.you.muted ?? false);
  const flying = usePg(store, (s) => !!s.snap?.fly);
  const wipeLeft = useCooldown(store, 'wipe');
  const flyLeft = useCooldown(store, 'fly');
  const [msg, setMsg] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const timer = useRef(0);

  usePgEvent(store, 'err', (e) => {
    if (e.act !== 'wipe' && e.act !== 'fly') return;
    setMsg(e.code === 'busy' && e.act === 'fly' ? 'Já tem mosca na sala (ou acabou de ter). Espera um pouquinho.' : ERR_TEXT[e.code]);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMsg(null), 3500);
  });

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current && !ref.current.contains(t) && !(t instanceof Element && t.closest('[data-arsenal-toggle]'))) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(timer.current);
    };
  }, [onClose]);

  const pick = (item: ThrowItem) => {
    unlockAudio();
    setArsenal({ item: arsenal.item === item && item !== 'carimbo' ? null : item, open: item === 'carimbo' });
  };

  return (
    <div ref={ref} className="pg-arsenal glass glass--frost" role="dialog" aria-label="Arsenal: escolha o que jogar na tela">
      <div className="pg-arsenal__head">
        <strong>Jogar na tela de {screenName}</strong>
        <AmmoBar />
      </div>
      {muted ? (
        <p className="pg-arsenal__msg">O anfitrião silenciou você no Playground.</p>
      ) : (
        <>
          <div className="pg-arsenal__grid" role="group" aria-label="Itens">
            {THROWABLES.map((t) => (
              <button key={t.id} type="button" className="pg-arsenal__item" aria-pressed={arsenal.item === t.id} onClick={() => pick(t.id)} title={`${t.name} · gasta ${t.cost}`}>
                <ThrowIcon item={t.id} size={38} />
                <span>{t.name}</span>
                {t.cost > 1 && <small aria-label={`gasta ${t.cost}`}>×{t.cost}</small>}
              </button>
            ))}
          </div>
          {arsenal.item === 'carimbo' && (
            <div className="pg-arsenal__stamps" role="radiogroup" aria-label="Texto do carimbo">
              {STAMPS.map((s, i) => (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={arsenal.stamp === i}
                  className="pg-arsenal__stamp"
                  onClick={() => setArsenal({ stamp: i, open: false })}
                >
                  {s}
                </button>
              ))}
            </div>
          )}
          <div className="pg-arsenal__acts">
            <button
              type="button"
              className="pg-chip"
              disabled={!screen || wipeLeft > 0}
              onClick={() => screen && store.sendCooled({ k: 'wipe', s: screen }, PG_COOLDOWN.wipe)}
              title="Limpa a tela para todo mundo"
            >
              <Glyph name="eraser" size={18} />
              Passar o rodo{wipeLeft > 0 ? ` (${Math.ceil(wipeLeft / 1000)} s)` : ''}
            </button>
            <button
              type="button"
              className="pg-chip"
              disabled={!screen || flyLeft > 0 || flying}
              onClick={() => screen && store.sendCooled({ k: 'fly', s: screen }, PG_COOLDOWN.fly)}
              title={`Uma mosquinha voa na tela por ${Math.round(FLY.lifeMs / 1000)} s. Quem acertar primeiro leva.`}
            >
              <Glyph name="bolt" size={18} />
              {flying ? 'Mosca voando!' : flyLeft > 0 ? `Mosquinha (${Math.ceil(flyLeft / 1000)} s)` : 'Soltar mosquinha'}
            </button>
          </div>
          <p className="pg-arsenal__msg">{msg ?? 'Escolha e clique na tela. Todo mundo vê cair no mesmo lugar. Nada encosta no jogo de quem transmite.'}</p>
        </>
      )}
    </div>
  );
}

/** Aviso enquanto há algo na mão: o que está armado, munição, trocar, guardar. */
export function AimHint({ store }: { store: PlaygroundStore }) {
  const arsenal = useArsenal();
  const throwsOn = usePg(store, (s) => !!s.snap && s.snap.settings.enabled && s.snap.settings.throws && !s.snap.settings.calm);

  useEffect(() => {
    if (!arsenal.item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setArsenal({ item: null, open: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [arsenal.item]);

  // o anfitrião desligou: larga o que estava na mão
  useEffect(() => {
    if (!throwsOn && arsenal.item) setArsenal({ item: null, open: false });
  }, [throwsOn, arsenal.item]);

  if (!arsenal.item || arsenal.open) return null;
  const t = THROWABLES.find((x) => x.id === arsenal.item)!;
  return (
    <div className="pg-aimhint glass glass--deep" role="status">
      <ThrowIcon item={t.id} size={30} />
      <span className="pg-aimhint__text">
        <strong>
          {t.name}
          {t.id === 'carimbo' ? ` "${STAMPS[arsenal.stamp]}"` : ''} na mão
        </strong>
        <span>Clique na tela · Esc guarda</span>
      </span>
      <AmmoBar />
      <button type="button" className="pg-aimhint__btn" onClick={() => setArsenal({ open: true })} data-arsenal-toggle>
        Trocar
      </button>
      <button type="button" className="pg-aimhint__btn" aria-label="Guardar" onClick={() => setArsenal({ item: null })}>
        <Glyph name="x" size={16} />
      </button>
    </div>
  );
}
