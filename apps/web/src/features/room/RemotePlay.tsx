import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { PonteInputTarget, RpState } from '@protocol';
import { AeroButton, AeroLink } from '../../components/ui/AeroButton.tsx';
import { Icon } from '../../components/ui/Icon.tsx';
import { AeroProgress, AeroToggle, Avatar, Note, Segmented } from '../../components/ui/controls.tsx';
import type { RemotePlayHost, RpHostView, RpViewer } from '../../lib/remotePlay/host.ts';
import type { PonteTargets } from '../../lib/remotePlay/ponteInput.ts';
import { RemotePlayViewer, type MouseMode, type RpViewerSnapshot } from '../../lib/remotePlay/viewer.ts';
import type { StreamReceiver } from '../../lib/rtc/StreamReceiver.ts';
import { isBrowserApp } from '../../lib/ponte.ts';
import type { LiveCapture } from './useRoomSession.ts';
import './remoteplay.css';

/*
 * Interface do Remote Play.
 * - Quem compartilha: painel com o interruptor (desligado por padrão), onde os
 *   comandos valem, quais dispositivos, quem pode, quem está jogando agora e o
 *   botão de cortar tudo. Um chip no topo mostra que está ligado e corta com um clique.
 * - Quem assiste: chip no topo, dica "clique na tela para jogar" e um painel
 *   pequeno com o modo do mouse e os controles detectados.
 * Não existe "pedir controle": se o anfitrião liberou, é só clicar e jogar.
 */

const targetKey = (t: PonteInputTarget | null) => (t ? (t.kind === 'window' ? `w:${t.hwnd}` : `m:${t.index}`) : '');

function parseTarget(key: string): PonteInputTarget | null {
  const [k, v] = key.split(':');
  if (k === 'w') return { kind: 'window', hwnd: Number(v) };
  if (k === 'm') return { kind: 'monitor', index: Number(v) };
  return null;
}

/** Palpite de alvo: o Remote Play da Sony, a janela do tamanho da captura, ou o monitor da captura. */
function guessTarget(t: PonteTargets, live: LiveCapture | null, size: { w?: number; h?: number }): PonteInputTarget | null {
  if (live?.choice === 'remoteplay') {
    const w = t.windows.find((x) => /remoteplay/i.test(x.process));
    if (w) return { kind: 'window', hwnd: w.hwnd };
  }
  const near = (a: number, b?: number) => !!b && Math.abs(a - b) <= 12;
  if (live?.surface === 'monitor') {
    const m = t.monitors.find((x) => near(x.w, size.w) && near(x.h, size.h)) ?? t.monitors.find((x) => x.primary);
    return m ? { kind: 'monitor', index: m.index } : null;
  }
  if (live?.surface === 'window') {
    const w = t.windows.find((x) => near(x.w, size.w) && near(x.h, size.h));
    if (w) return { kind: 'window', hwnd: w.hwnd };
  }
  return null;
}

function devicesText(v: RpViewer) {
  const parts: string[] = [];
  if (v.devices?.kb) parts.push('teclado');
  if (v.devices?.mouse) parts.push('mouse');
  const n = v.devices?.pads.length ?? 0;
  if (n) parts.push(n === 1 ? '1 controle' : `${n} controles`);
  return parts.join(' · ') || 'dispositivos ainda não informados';
}

function viewerStatus(v: RpViewer, on: boolean): { text: string; tone: 'ok' | 'idle' | 'off' | 'bad' } {
  if (v.autoBlocked) return { text: 'bloqueado: mandou comandos demais', tone: 'bad' };
  if (v.why === 'blocked') return { text: 'bloqueado por você', tone: 'bad' };
  if (!on) return { text: 'Remote Play desligado', tone: 'off' };
  if (v.active) return { text: v.pads ? `jogando agora · ${v.pads} controle${v.pads > 1 ? 's' : ''}` : 'jogando agora', tone: 'ok' };
  if (v.allowed) return { text: 'pode jogar', tone: 'idle' };
  if (v.why === 'not-chosen') return { text: 'só assiste', tone: 'off' };
  return { text: 'aguardando a Ponte', tone: 'off' };
}

/* ------------------------------------------------------------------ */
/* Quem compartilha                                                     */
/* ------------------------------------------------------------------ */

export function RemotePlayPanel({
  host,
  view,
  live,
  size,
  fps,
  onFps60,
}: {
  host: RemotePlayHost;
  view: RpHostView;
  live: LiveCapture | null;
  size: { w?: number; h?: number };
  /** FPS pedido da transmissão (30 = cada comando espera até 33 ms pelo próximo quadro). */
  fps: number;
  onFps60: () => void;
}) {
  const [targets, setTargets] = useState<PonteTargets | null>(null);
  const [loading, setLoading] = useState(false);
  const c = view.config;
  const ready = view.ponte === 'ready';

  useEffect(() => host.prepare(), [host]);

  const refresh = useCallback(async () => {
    setLoading(true);
    const t = await host.targets();
    setLoading(false);
    setTargets(t);
    if (!host.getConfig().target) {
      const g = guessTarget(t, live, size);
      if (g) host.setConfig({ target: g });
    }
  }, [host, live, size]);

  useEffect(() => {
    if (ready) void refresh();
    // só quando a Ponte fica pronta (não a cada mudança do palpite)
  }, [ready]);

  const targetWindow = c.target?.kind === 'window' ? targets?.windows.find((w) => c.target?.kind === 'window' && w.hwnd === c.target.hwnd) : undefined;
  const targetGone = c.target?.kind === 'window' && targets !== null && !targetWindow;
  const viewers = view.viewers.filter((v) => v.connected || v.active);

  return (
    <div className="rp-panel">
      <div className="rp-row rp-row--main">
        <span className="rp-row__text">
          <strong>Deixar quem assiste jogar</strong>
          <span>Teclado, mouse e controle de quem está vendo a sua tela chegam neste PC como se estivessem ligados aqui.</span>
        </span>
        <AeroToggle
          checked={c.on}
          onChange={(on) => host.setConfig({ on })}
          label="Deixar quem assiste jogar"
          disabled={!c.on && (!ready || !c.target || targetGone)}
        />
      </div>

      {view.cut === 'hotkey' && <Note tone="warn">Cortado pelo atalho {view.hotkey ?? 'Ctrl+Shift+F11'}. Ligue de novo quando quiser.</Note>}
      {view.cut === 'target-closed' && <Note tone="warn">A janela escolhida fechou e o Remote Play desligou sozinho.</Note>}

      {view.ponte === 'missing' && (
        <Note tone="warn">
          Precisa da <strong>Alexandrus Ponte</strong> aberta neste PC: é ela que aperta as teclas e liga o controle de verdade no Windows.{' '}
          <span className="rp-inline">
            <AeroLink to="/ponte" size="sm" variant="glass" icon="download">
              Baixar a Ponte
            </AeroLink>
            <AeroButton size="sm" variant="glass" icon="refresh" onClick={() => host.ponte.retryNow()}>
              Tentar de novo
            </AeroButton>
          </span>
        </Note>
      )}
      {view.ponte === 'outdated' && (
        <Note tone="warn">
          A sua Ponte é de antes do Remote Play. Baixe a versão nova, feche a antiga e abra a nova.{' '}
          <AeroLink to="/ponte" size="sm" variant="glass" icon="download">
            Baixar a Ponte nova
          </AeroLink>
        </Note>
      )}
      {view.ponte === 'taken' && (
        <Note tone="warn">
          Outra aba está usando o Remote Play da Ponte.{' '}
          <AeroButton size="sm" variant="glass" onClick={() => host.ponte.retryNow()}>
            Usar nesta aba
          </AeroButton>
        </Note>
      )}
      {view.ponte === 'connecting' && <AeroProgress label="Procurando a Ponte" />}

      {ready && (
        <>
          <div className="rp-field">
            <label htmlFor="rp-target">Onde os comandos valem</label>
            <div className="rp-field__line">
              <select
                id="rp-target"
                className="rp-select"
                value={targetGone ? '' : targetKey(c.target)}
                onChange={(e) => host.setConfig({ target: parseTarget(e.target.value), on: false })}
              >
                <option value="">Escolha a janela do jogo…</option>
                {targets && targets.windows.length > 0 && (
                  <optgroup label="Só nesta janela (recomendado)">
                    {targets.windows.map((w) => (
                      <option key={w.hwnd} value={`w:${w.hwnd}`}>
                        {w.title.length > 48 ? `${w.title.slice(0, 47)}…` : w.title} — {w.process || 'app'}
                      </option>
                    ))}
                  </optgroup>
                )}
                {targets && targets.monitors.length > 0 && (
                  <optgroup label="Tela inteira (qualquer janela)">
                    {targets.monitors.map((m) => (
                      <option key={m.index} value={`m:${m.index}`}>
                        Monitor {m.index + 1}
                        {m.primary ? ' (principal)' : ''} — {m.w}×{m.h}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <AeroButton size="sm" variant="glass" iconOnly icon="refresh" aria-label="Atualizar a lista de janelas" onClick={() => void refresh()} disabled={loading} />
            </div>
            <p className="rp-hint">
              {c.target?.kind === 'monitor'
                ? 'Tela inteira: os comandos valem em qualquer janela, inclusive fora do jogo. Use só com quem você confia.'
                : 'Os comandos só valem quando essa janela está na frente. Se você clicar em outra coisa, eles são ignorados.'}
            </p>
            {targetWindow && isBrowserApp(targetWindow.process) && (
              <Note tone="warn">Essa janela é de um navegador: quem joga pode clicar em outras abas, inclusive nesta.</Note>
            )}
          </div>

          {c.on && fps < 60 && (
        <Note tone="info">
          A transmissão está em {fps} FPS: cada comando espera até {Math.round(1000 / fps)} ms pelo próximo quadro.{' '}
          <AeroButton size="sm" variant="glass" onClick={onFps60}>
            Usar 60 FPS
          </AeroButton>
        </Note>
      )}

      {view.background && c.on && <Note tone="info">A janela do jogo não está na frente: os comandos estão sendo ignorados. Clique no jogo.</Note>}

          <div className="rp-field">
            <span className="rp-field__label">Dispositivos liberados</span>
            <div className="rp-devices">
              <DeviceToggle label="Teclado" checked={c.kb} onChange={(kb) => host.setConfig({ kb })} />
              <DeviceToggle label="Mouse" checked={c.mouse} onChange={(mouse) => host.setConfig({ mouse })} />
              <DeviceToggle label="Controle" checked={c.pad && view.gamepadDriver !== false} disabled={view.gamepadDriver === false} onChange={(pad) => host.setConfig({ pad })} />
            </div>
            {view.gamepadDriver === false ? (
              <p className="rp-hint">Controle indisponível: instale o driver gratuito ViGEmBus neste PC e abra a Ponte de novo.</p>
            ) : (
              c.pad && (
                <Segmented
                  label="Controle virtual"
                  value={c.padType}
                  onChange={(padType) => host.setConfig({ padType })}
                  options={[
                    { value: 'xbox', label: 'Xbox 360' },
                    { value: 'ds4', label: 'DualShock 4' },
                  ]}
                />
              )
            )}
            {c.pad && c.padType === 'xbox' && live?.choice === 'remoteplay' && (
              <p className="rp-hint">O PS Remote Play só aceita controle de PlayStation: escolha DualShock 4.</p>
            )}
          </div>

          <div className="rp-field">
            <span className="rp-field__label">Quem pode jogar</span>
            <Segmented
              label="Quem pode jogar"
              value={c.who}
              onChange={(who) => host.setConfig({ who })}
              options={[
                { value: 'all', label: 'Todos que assistem' },
                { value: 'chosen', label: 'Só quem eu marcar' },
              ]}
            />
          </div>
        </>
      )}

      <ul className="rp-people" aria-label="Quem está assistindo a sua tela">
        {viewers.length === 0 && <li className="rp-people__empty">Ninguém assistindo a sua tela agora.</li>}
        {viewers.map((v) => {
          const st = viewerStatus(v, c.on);
          const chosen = c.chosen.includes(v.id);
          const blocked = c.blocked.includes(v.id) || v.autoBlocked;
          return (
            <li key={v.id} className="rp-person" data-tone={st.tone}>
              <Avatar name={v.name} />
              <span className="rp-person__text">
                <strong>{v.name}</strong>
                <span>
                  {st.text} · {devicesText(v)}
                </span>
              </span>
              {c.who === 'chosen' && !blocked && (
                <AeroToggle
                  checked={chosen}
                  label={`Deixar ${v.name} jogar`}
                  onChange={(on) => host.setConfig({ chosen: on ? [...c.chosen, v.id] : c.chosen.filter((x) => x !== v.id) })}
                />
              )}
              <AeroButton
                size="sm"
                variant="glass"
                onClick={() => (blocked ? host.unblock(v.id) : host.setConfig({ blocked: [...c.blocked, v.id] }))}
              >
                {blocked ? 'Liberar' : 'Bloquear'}
              </AeroButton>
            </li>
          );
        })}
      </ul>

      <div className="rp-stop">
        <AeroButton variant="red" icon="stop" onClick={() => host.stopAll()} disabled={!c.on && !view.armed}>
          Cortar todos os comandos
        </AeroButton>
        <span>Atalho em qualquer lugar deste PC: {view.hotkey ?? 'Ctrl+Shift+F11'}</span>
      </div>
    </div>
  );
}

function DeviceToggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <span className="rp-device">
      <AeroToggle checked={checked} onChange={onChange} label={label} disabled={disabled} />
      <span>{label}</span>
    </span>
  );
}

/** Chip do topo de quem compartilha: ligado, quem está jogando, cortar. */
export function RemotePlayHostChip({ view, onOpen, onStop }: { view: RpHostView; onOpen: () => void; onStop: () => void }) {
  if (!view.config.on) return null;
  const playing = view.viewers.filter((v) => v.active).map((v) => v.name);
  return (
    <div className="stage-chip glass glass--deep rp-chip" data-active={playing.length > 0 || undefined}>
      <button type="button" className="stage-chip__btn" onClick={onOpen}>
        <Icon name="gamepad" />
        <span className="rp-chip__text">
          Remote Play
          <span>{!view.armed ? 'esperando a Ponte' : playing.length ? `${playing.join(', ')} jogando` : 'ninguém jogando'}</span>
        </span>
      </button>
      <button type="button" className="stage-chip__btn rp-chip__stop" onClick={onStop} title="Cortar todos os comandos" aria-label="Cortar todos os comandos remotos">
        <Icon name="x" />
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Quem assiste                                                         */
/* ------------------------------------------------------------------ */

const MODE_KEY = 'alexandrus:rp-mouse';

/** Liga o RemotePlayViewer ao palco e à tela em foco. */
export function useRemotePlayViewer(stageRef: RefObject<HTMLDivElement | null>, videoRef: RefObject<HTMLVideoElement | null>, rx: StreamReceiver | null, state: RpState | null) {
  const ctl = useRef<RemotePlayViewer | null>(null);
  const [snap, setSnap] = useState<RpViewerSnapshot>({ state: null, engaged: false, locked: false, pads: [], rttMs: null, ponteMs: null });
  const [mode, setModeState] = useState<MouseMode>(() => (localStorage.getItem(MODE_KEY) === 'locked' ? 'locked' : 'free'));

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const v = new RemotePlayViewer(stage);
    v.onChange = setSnap;
    ctl.current = v;
    return () => {
      v.dispose();
      ctl.current = null;
    };
  }, [stageRef]);

  useEffect(() => {
    ctl.current?.attach(rx, videoRef.current);
  }, [rx, videoRef, state]);

  useEffect(() => {
    ctl.current?.setState(state);
  }, [state]);

  useEffect(() => {
    ctl.current?.setMouseMode(mode);
  }, [mode]);

  const setMode = useCallback((m: MouseMode) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* sem armazenamento */
    }
  }, []);
  const release = useCallback(() => ctl.current?.disengage(), []);
  return { snap, mode, setMode, release };
}

function whyText(s: RpState) {
  if (s.why === 'blocked') return 'O anfitrião bloqueou os seus comandos.';
  if (s.why === 'not-chosen') return 'Só quem o anfitrião marcou pode jogar agora.';
  if (s.why === 'no-ponte' || s.why === 'locked') return 'O PC do anfitrião ainda não está pronto para receber comandos.';
  return 'Você não pode mandar comandos agora.';
}

/** Chip do topo de quem assiste. */
export function RemotePlayViewerChip({ state, hostName, onOpen }: { state: RpState; hostName: string; onOpen: () => void }) {
  const playing = state.active;
  return (
    <div className="stage-chip glass glass--deep rp-chip" data-active={playing.length > 0 || undefined}>
      <button type="button" className="stage-chip__btn" onClick={onOpen}>
        <Icon name="gamepad" />
        <span className="rp-chip__text">
          Remote Play
          <span>{playing.length ? `${playing.join(', ')} jogando` : state.allowed ? 'você pode jogar' : `${hostName} liberou o controle`}</span>
        </span>
      </button>
    </div>
  );
}

/** Dica no palco: "clique para jogar" / "jogando…". */
export function RemotePlayHint({ snap, hostName }: { snap: RpViewerSnapshot; hostName: string }) {
  const s = snap.state;
  if (!s || !s.allowed) return null;
  const pads = snap.pads.length && s.pad;
  if (snap.engaged) {
    return (
      <div className="rp-hint-pill rp-hint-pill--on" role="status">
        <Icon name="gamepad" />
        <span>
          Jogando no PC de {hostName}
          <small>{snap.locked ? 'Esc solta o mouse' : 'Clique fora da imagem para soltar o teclado e o mouse'}</small>
        </span>
      </div>
    );
  }
  if (!s.kb && !s.mouse) {
    return pads ? (
      <div className="rp-hint-pill" role="status">
        <Icon name="gamepad" />
        <span>Seu controle já está valendo no PC de {hostName}</span>
      </div>
    ) : null;
  }
  return (
    <div className="rp-hint-pill" role="status">
      <Icon name="gamepad" />
      <span>
        Clique na tela para jogar
        <small>{pads ? 'O controle já está valendo' : 'Teclado e mouse vão para o PC de ' + hostName}</small>
      </span>
    </div>
  );
}

/** Painel pequeno de quem assiste. */
export function RemotePlayViewerPanel({ state, snap, mode, onMode }: { state: RpState; snap: RpViewerSnapshot; mode: MouseMode; onMode: (m: MouseMode) => void }) {
  const allowedList = useMemo(() => [state.kb && 'teclado', state.mouse && 'mouse', state.pad && `controle (${state.padType === 'ds4' ? 'DualShock 4' : 'Xbox 360'})`].filter(Boolean).join(', '), [state]);
  return (
    <div className="rp-panel">
      {!state.allowed && <Note tone="info">{whyText(state)}</Note>}
      <p className="rp-hint">Liberado: {allowedList || 'nada'}.</p>
      {state.mouse && (
        <div className="rp-field">
          <span className="rp-field__label">Mouse</span>
          <Segmented
            label="Modo do mouse"
            value={mode}
            onChange={onMode}
            options={[
              { value: 'free', label: 'Livre (menus)' },
              { value: 'locked', label: 'Travado (câmera, tiro)' },
            ]}
          />
          <p className="rp-hint">{mode === 'locked' ? 'O ponteiro some e o movimento vai direto para a câmera do jogo. Esc solta.' : 'O ponteiro do anfitrião vai até onde você aponta na imagem.'}</p>
        </div>
      )}
      <div className="rp-field">
        <span className="rp-field__label">Seus controles</span>
        {snap.pads.length ? (
          <ul className="rp-pads">
            {snap.pads.map((p, i) => (
              <li key={i}>
                <Icon name="gamepad" /> {p}
              </li>
            ))}
          </ul>
        ) : (
          <p className="rp-hint">Nenhum controle detectado. Ligue o controle e aperte um botão com esta aba em foco.</p>
        )}
      </div>
      {snap.rttMs !== null && (
        <div className="rp-field">
          <span className="rp-field__label">Atraso dos comandos</span>
          <p className="rp-latency">
            <strong>{snap.rttMs + (snap.ponteMs ?? 0)} ms</strong> ida e volta até o PC
            {snap.rttMs + (snap.ponteMs ?? 0) > 120 && <span> · alto: rede lenta ou Wi-Fi fraco de um dos lados</span>}
          </p>
          <p className="rp-hint">A imagem leva mais um pouco para voltar (captura, vídeo e tela).</p>
        </div>
      )}
      {state.active.length > 0 && <p className="rp-hint">Jogando agora: {state.active.join(', ')}.</p>}
    </div>
  );
}
