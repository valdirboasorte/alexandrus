import { useCallback, useEffect, useRef, useState } from 'react';
import { AeroButton } from '../../components/ui/AeroButton.tsx';
import { Icon } from '../../components/ui/Icon.tsx';
import { AeroToggle, Note, Segmented } from '../../components/ui/controls.tsx';
import {
  QUALITY_BITRATE,
  REMOTE_PLAY_PROFILES,
  withContent,
  type CaptureSettings,
  type RemotePlayProfile,
  type SourceChoice,
} from '../../lib/capture.ts';
import { detectBrowser, type BrowserInfo } from '../../lib/capabilities.ts';
import { probePonte, type PonteClient, type PonteStatus } from '../../lib/ponte.ts';
import { PonteSessions } from './PonteSessions.tsx';
import { PonteSetup } from './PonteSetup.tsx';
import { CONTENT_HINT, CONTENT_OPTIONS, QualityControls } from './QualityControls.tsx';
import { SourceGlyph } from './SourceGlyph.tsx';
import type { AudioRequest } from './useRoomSession.ts';

const SOURCES: { id: SourceChoice; title: string; desc: string }[] = [
  { id: 'browser', title: 'Aba do navegador', desc: 'Jogos, vídeos e sites, com o som só da aba' },
  { id: 'app', title: 'Jogo ou aplicativo', desc: 'A janela de um programa, com o som só dele' },
  { id: 'remoteplay', title: 'PS Remote Play', desc: 'O jogo do console no PC, com o som só do Remote Play e leve para não travar' },
  { id: 'monitor', title: 'Tela inteira', desc: 'Tudo o que aparece no monitor' },
];

/** Intervalo da procura automática pela Ponte enquanto ela é necessária. */
const PONTE_POLL_MS = 2500;

type MonitorAudio = 'ponte-app' | 'ponte-exclude' | 'system';
/** Som de um app: pelo navegador ("Compartilhar também o áudio do app", Chrome/Edge 141+) ou pela Ponte. */
type AppAudio = 'browser' | 'ponte';
/**
 * Som do PS Remote Play.
 * - browser: o som do app pelo próprio navegador ("Compartilhar também o áudio
 *   do app"), sem instalar nada. Precisa de Windows 11 e Chrome/Edge 141+.
 * - remoteplay / sem-discord: pela Ponte (só o processo do Remote Play, ou tudo
 *   menos o Discord). Se a Ponte não estiver aberta, cai para o navegador:
 *   nunca transmite mudo por falta dela.
 * - system: o som do sistema inteiro, só com consentimento (leva o Discord).
 */
type RpAudio = 'browser' | 'remoteplay' | 'sem-discord' | 'system';

/** O navegador deste computador entrega o som de UM app? (Windows 11 + Chrome/Edge 141+) */
function appAudioSupport(b: BrowserInfo | null): 'sim' | 'nao' | 'talvez' {
  if (!b) return 'talvez';
  const chromium = b.name === 'Chrome' || b.name === 'Edge';
  if (!chromium || (b.major ?? 0) < 141) return 'nao';
  if (b.os === 'Windows 10') return 'nao';
  return b.os === 'Windows 11' ? 'sim' : 'talvez';
}
const REMOTE_PLAY_EXE = /^remoteplay(\.exe)?$/i;

interface Props {
  ponte: PonteClient;
  ponteStatus: PonteStatus;
  windows: boolean;
  canCapture: boolean;
  settings: CaptureSettings;
  onSettings: (s: CaptureSettings) => void;
  audioEnabled: boolean;
  onAudioEnabled: (on: boolean) => void;
  busy: boolean;
  submitLabel: string;
  onStart: (choice: SourceChoice, audio: AudioRequest) => void;
}

/**
 * Escolha da fonte, do som e da qualidade. Cada opção diz o que entrega de
 * verdade; o que depende da Ponte só fica ativo quando a Ponte responde.
 */
export function SourcePanel(p: Props) {
  // A aba é o caminho que funciona sem nada instalado: começa por ela.
  const [choice, setChoice] = useState<SourceChoice>('browser');
  const [monitorAudio, setMonitorAudio] = useState<MonitorAudio>('ponte-app');
  const [appAudio, setAppAudio] = useState<AppAudio>('browser');
  const [app, setApp] = useState<{ pid: number; name: string } | null>(null);
  const [excluded, setExcluded] = useState<{ pid: number; name: string } | null>(null);
  const [systemOk, setSystemOk] = useState(false);
  // sem instalar nada primeiro: o som do app pelo navegador
  const [rpAudio, setRpAudio] = useState<RpAudio>('browser');
  const [browserInfo, setBrowserInfo] = useState<BrowserInfo | null>(null);
  useEffect(() => {
    void detectBrowser().then(setBrowserInfo);
  }, []);
  const browserAppAudio = appAudioSupport(browserInfo);
  const [rpProfile, setRpProfile] = useState<RemotePlayProfile>('liso');
  /** Ajustes de antes de escolher o Remote Play (voltam se trocar de fonte). */
  const beforeRp = useRef<CaptureSettings | null>(null);
  // sem Windows não há Ponte: o som só pode vir do navegador
  useEffect(() => {
    if (!p.windows) setRpAudio((a) => (a === 'remoteplay' || a === 'sem-discord' ? 'browser' : a));
  }, [p.windows]);

  const ponteReady = p.ponteStatus === 'ready';
  const needsPonte =
    p.audioEnabled &&
    ((choice === 'app' && appAudio === 'ponte') || (choice === 'monitor' && monitorAudio !== 'system') || (choice === 'remoteplay' && (rpAudio === 'remoteplay' || rpAudio === 'sem-discord')));
  /** A lista da Ponte está escolhendo quem fica de fora (e não de quem vem o som). */
  const excludeMode = (choice === 'monitor' && monitorAudio === 'ponte-exclude') || (choice === 'remoteplay' && rpAudio === 'sem-discord');

  // Enquanto uma opção que usa a Ponte está escolhida, procura por ela sozinha
  // (GET /status, sem abrir WebSocket) e conecta assim que ela aparece.
  // Só começa depois que a pessoa escolhe essa opção (um clique), porque o
  // navegador pode pedir permissão de "rede local".
  // A Ponte atende uma aba por vez: só conecta sozinho se ela estiver livre,
  // senão duas abas ficariam se derrubando. Em uso: a pessoa decide.
  const [busyElsewhere, setBusyElsewhere] = useState(false);
  useEffect(() => {
    if (!needsPonte || !p.windows || ponteReady) return;
    let alive = true;
    const look = async () => {
      if (p.ponte.status === 'connecting' || p.ponte.status === 'ready') return;
      const info = await probePonte(undefined, 2000);
      if (!alive) return;
      setBusyElsewhere(!!info?.connected);
      if (info && !info.connected) void p.ponte.connect();
    };
    void look();
    const id = window.setInterval(look, PONTE_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [needsPonte, p.windows, ponteReady, p.ponte]);

  const pick = (next: () => void) => next();

  /** Escolhe a fonte; o Remote Play traz os próprios ajustes leves e devolve os anteriores ao sair. */
  const choose = (next: SourceChoice) => {
    if (next === choice) return;
    if (next === 'remoteplay') {
      beforeRp.current = p.settings;
      p.onSettings(REMOTE_PLAY_PROFILES[rpProfile].settings);
    } else if (choice === 'remoteplay' && beforeRp.current) {
      p.onSettings(beforeRp.current);
      beforeRp.current = null;
    }
    setChoice(next);
  };

  const chooseProfile = (prof: RemotePlayProfile) => {
    setRpProfile(prof);
    p.onSettings(REMOTE_PLAY_PROFILES[prof].settings);
  };

  const onPickApp = useCallback((pid: number, name: string) => setApp({ pid, name }), []);
  const onPickExcluded = useCallback((pid: number, name: string) => setExcluded({ pid, name }), []);

  function request(): AudioRequest {
    if (!p.audioEnabled) return { kind: 'none' };
    switch (choice) {
      case 'browser':
        return { kind: 'browser' };
      case 'app':
        if (appAudio === 'browser') return { kind: 'browser' };
        // Ponte escolhida mas fechada: tenta o som do app pelo navegador em vez de ir mudo
        return app && ponteReady ? { kind: 'ponte', pid: app.pid, name: app.name, mode: 'include' } : { kind: 'browser' };
      case 'window':
        return { kind: 'browser' };
      case 'remoteplay':
        if (rpAudio === 'browser') return { kind: 'browser' };
        // sistema inteiro (leva o Discord): só com o "entendi" marcado
        if (rpAudio === 'system') return systemOk ? { kind: 'system' } : { kind: 'browser' };
        // Ponte escolhida mas fechada: cai para o som do app pelo navegador, nunca mudo
        if (rpAudio === 'sem-discord')
          return excluded && ponteReady ? { kind: 'ponte', pid: excluded.pid, name: excluded.name, mode: 'exclude' } : { kind: 'browser' };
        return app && ponteReady ? { kind: 'ponte', pid: app.pid, name: app.name, mode: 'include' } : { kind: 'browser' };
      case 'monitor':
        if (monitorAudio === 'system') return systemOk ? { kind: 'system' } : { kind: 'none' };
        if (monitorAudio === 'ponte-exclude')
          return excluded && ponteReady ? { kind: 'ponte', pid: excluded.pid, name: excluded.name, mode: 'exclude' } : { kind: 'none' };
        return app && ponteReady ? { kind: 'ponte', pid: app.pid, name: app.name, mode: 'include' } : { kind: 'none' };
    }
  }

  const req = request();
  // vai sem som: sempre avisa, ao lado do botão (antes ficava escondido atrás do cartão da Ponte)
  const silentWarning = p.audioEnabled && req.kind === 'none';
  /** Pediu Ponte, ela não está aberta e o som vai cair para o navegador. */
  const ponteFallback = needsPonte && !ponteReady && req.kind === 'browser';

  return (
    <div className="source-panel">
      <fieldset className="source-panel__group">
        <legend className="source-panel__legend">O que compartilhar</legend>
        <div className="source-tiles" role="radiogroup" aria-label="Fonte">
          {SOURCES.map((s) => (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={choice === s.id}
              className="source-tile"
              onClick={() => choose(s.id)}
            >
              <SourceGlyph kind={s.id} />
              <span className="source-tile__title">{s.title}</span>
              <span className="source-tile__desc">{s.desc}</span>
            </button>
          ))}
        </div>
      </fieldset>

      {choice === 'remoteplay' && (
        <fieldset className="source-panel__group">
          <legend className="source-panel__legend">Peso da transmissão</legend>
          <Segmented
            label="Peso da transmissão"
            value={rpProfile}
            onChange={chooseProfile}
            options={(Object.keys(REMOTE_PLAY_PROFILES) as RemotePlayProfile[]).map((k) => ({ value: k, label: REMOTE_PLAY_PROFILES[k].label }))}
          />
          <p className="source-panel__content-hint">{REMOTE_PLAY_PROFILES[rpProfile].hint} O total é dividido entre quem assiste.</p>
          <Note tone="info" icon="gamepad">
            Se o Remote Play ainda travar: ligue o console e o PC no cabo de rede e, no app do Remote Play, ponha a qualidade de vídeo em Padrão. A Sony recomenda
            15 Mbps livres só para ele.
          </Note>
        </fieldset>
      )}

      <fieldset className="source-panel__group" hidden={choice === 'remoteplay'}>
        <legend className="source-panel__legend">O que vai passar</legend>
        <Segmented label="O que vai passar" value={p.settings.content} onChange={(v) => p.onSettings(withContent(p.settings, v))} options={CONTENT_OPTIONS} />
        <p className="source-panel__content-hint">{CONTENT_HINT[p.settings.content]}</p>
        {p.settings.content === 'film' && (
          <p className="source-panel__content-hint">
            Dica: ponha o vídeo em tela cheia dentro da aba, para ele ocupar a imagem toda. Netflix, Prime Video, Disney+ e afins costumam aparecer
            pretos em qualquer compartilhamento de tela (proteção contra cópia).
          </p>
        )}
      </fieldset>

      <fieldset className="source-panel__group">
        <legend className="visually-hidden">Som</legend>
        <div className="audio-switch">
          <span className="audio-switch__icon" aria-hidden>
            <Icon name={p.audioEnabled ? 'volume' : 'volumeOff'} />
          </span>
          <label htmlFor="audio-da-fonte" className="audio-switch__label">
            Áudio da fonte
            <span>{p.audioEnabled ? 'O som da fonte vai junto com a imagem' : 'Só imagem, sem som'}</span>
          </label>
          <AeroToggle id="audio-da-fonte" checked={p.audioEnabled} onChange={p.onAudioEnabled} label="Áudio da fonte" />
        </div>

        {p.audioEnabled && choice === 'browser' && (
          <Note tone="ok" icon="tab">
            O navegador entrega só o som da aba escolhida. A call e os outros programas ficam de fora.
          </Note>
        )}

        {p.audioEnabled && choice === 'app' && appAudio === 'browser' && (
          <div className="audio-options">
            <Note tone="ok" icon="window">
              No seletor do navegador, vá na aba <strong>Janela</strong>, escolha o jogo e deixe ligado{' '}
              <strong>“Compartilhar também o áudio do app”</strong>. Vai só o som dele: a call fica de fora.
            </Note>
            <p className="audio-options__hint">
              Abra o jogo antes, em janela ou tela cheia sem bordas.{' '}
              {p.windows && (
                <>
                  Seu navegador não mostra essa opção?{' '}
                  <button type="button" className="link-btn" onClick={() => setAppAudio('ponte')}>
                    Usar a Alexandrus Ponte
                  </button>
                </>
              )}
            </p>
          </div>
        )}

        {p.audioEnabled && choice === 'app' && appAudio === 'ponte' && (
          <p className="audio-options__hint">
            Som pela Alexandrus Ponte.{' '}
            <button type="button" className="link-btn" onClick={() => setAppAudio('browser')}>
              Voltar a usar o som do navegador
            </button>
          </p>
        )}

        {p.audioEnabled && choice === 'remoteplay' && (
          <div className="audio-options">
            <Segmented
              label="Som do Remote Play"
              value={rpAudio === 'system' ? 'browser' : rpAudio}
              onChange={(v) => setRpAudio(v)}
              options={[
                { value: 'browser', label: 'Som do app (sem instalar)' },
                { value: 'remoteplay', label: 'Só o Remote Play (Ponte)', disabled: !p.windows },
                { value: 'sem-discord', label: 'Tudo menos o Discord (Ponte)', disabled: !p.windows },
              ]}
            />
            {rpAudio === 'browser' && browserAppAudio !== 'nao' && (
              <Note tone="ok" icon="window">
                Sem instalar nada. No seletor do navegador: aba <strong>Janela</strong> → <strong>PS Remote Play</strong> → ligue{' '}
                <strong>“Compartilhar também o áudio do app”</strong> (embaixo, à esquerda) → Compartilhar. Vai só o som do Remote Play; o Discord fica de fora.
                {browserAppAudio === 'talvez' && ' Esse botão aparece no Chrome ou Edge 141+ com Windows 11.'}
              </Note>
            )}
            {(rpAudio === 'browser' || rpAudio === 'system') && browserAppAudio === 'nao' && (
              <Note tone="warn" icon="alert">
                Neste computador ({browserInfo?.os ?? 'Windows'} · {browserInfo?.name ?? 'navegador'} {browserInfo?.major ?? ''}) o navegador não consegue
                pegar o som só do Remote Play: isso precisa do Windows 11 com Chrome ou Edge 141 ou mais novo. Sem instalar nada, sobra o som do sistema
                inteiro, e aí o Discord vai junto.
                <span className="audio-options__choices">
                  <button type="button" className="link-btn" onClick={() => setRpAudio('remoteplay')} disabled={!p.windows}>
                    Usar a Ponte (27 KB, só o jogo)
                  </button>
                  {rpAudio !== 'system' && (
                    <button type="button" className="link-btn" onClick={() => setRpAudio('system')}>
                      Usar o som do sistema inteiro
                    </button>
                  )}
                </span>
              </Note>
            )}
            {rpAudio === 'system' && (
              <Note tone="warn">
                No seletor, escolha a <strong>Tela inteira</strong> e ligue <strong>“Compartilhar áudio do sistema”</strong>. Vai todo o som do PC, inclusive o
                Discord: quem está na call ouve as vozes de volta, atrasadas (com fone de ouvido do lado de quem assiste, incomoda menos).
                <label className="consent">
                  <input type="checkbox" checked={systemOk} onChange={(e) => setSystemOk(e.target.checked)} />
                  Entendi, quero mesmo assim
                </label>
              </Note>
            )}
            {rpAudio === 'remoteplay' && (
              <p className="audio-options__hint">Pela Alexandrus Ponte, vai só o som do processo do Remote Play. O Discord e o resto ficam de fora.</p>
            )}
            {rpAudio === 'sem-discord' && (
              <p className="audio-options__hint">
                Para quando o Remote Play toca o som por outro processo: vai o som de todos os programas, menos o Discord. Feche músicas e vídeos antes.
              </p>
            )}
          </div>
        )}

        {p.audioEnabled && choice === 'monitor' && (
          <div className="audio-options">
            <Segmented
              label="Som da tela inteira"
              value={monitorAudio}
              onChange={(v) => pick(() => setMonitorAudio(v))}
              options={[
                { value: 'ponte-app', label: 'Um app', disabled: !p.windows },
                { value: 'ponte-exclude', label: 'Tudo menos a call', disabled: !p.windows },
                { value: 'system', label: 'Sistema inteiro' },
              ]}
            />
            {monitorAudio === 'system' && (
              <Note tone="warn">
                O som do sistema inteiro inclui o Discord: quem está na call vai se ouvir de volta.
                <label className="consent">
                  <input type="checkbox" checked={systemOk} onChange={(e) => setSystemOk(e.target.checked)} />
                  Entendi, quero mesmo assim
                </label>
              </Note>
            )}
            {monitorAudio === 'ponte-exclude' && (
              <p className="audio-options__hint">Leva o som de todos os programas, menos o app escolhido abaixo (e tudo o que ele abrir).</p>
            )}
          </div>
        )}

        {needsPonte && !p.windows && <Note tone="warn">O som de aplicativos precisa da Alexandrus Ponte, que só existe para Windows.</Note>}

        {needsPonte && p.windows && !ponteReady && (
          <PonteSetup status={p.ponteStatus} busyElsewhere={busyElsewhere} onTakeOver={() => void p.ponte.connect()} />
        )}
        {ponteFallback && (
          <p className="audio-options__hint">
            Enquanto a Ponte não estiver aberta, o som vem pelo navegador (som do app): no seletor, ligue “Compartilhar também o áudio do app”.
          </p>
        )}

        {needsPonte && ponteReady && (
          <div className="ponte-pick">
            <p className="ponte-pick__title">{excludeMode ? 'Qual programa fica de fora?' : 'De qual programa vem o som?'}</p>
            <PonteSessions
              ponte={p.ponte}
              mode={excludeMode ? 'exclude' : 'include'}
              value={(excludeMode ? excluded : app)?.pid ?? null}
              onChange={excludeMode ? onPickExcluded : onPickApp}
              prefer={choice === 'remoteplay' ? REMOTE_PLAY_EXE : undefined}
            />
            {choice === 'remoteplay' && rpAudio === 'remoteplay' && !(app && REMOTE_PLAY_EXE.test(app.name)) && (
              <p className="audio-options__hint">
                O RemotePlay.exe aparece aqui quando o jogo está tocando som (a lista atualiza sozinha). Não apareceu?{' '}
                <button type="button" className="link-btn" onClick={() => setRpAudio('sem-discord')}>
                  Usar “Tudo menos o Discord”
                </button>
              </p>
            )}
          </div>
        )}
      </fieldset>

      <details className="source-panel__group source-panel__quality">
        <summary>
          <Icon name="sliders" />
          Qualidade da imagem
          <span className="source-panel__summary-hint">
            {p.settings.resolution === 'native' ? 'Original' : p.settings.resolution} · {p.settings.fps} FPS · {QUALITY_BITRATE[p.settings.quality].label}
          </span>
          <Icon name="chevronDown" className="source-panel__chev" />
        </summary>
        <QualityControls value={p.settings} onChange={p.onSettings} hideContent />
      </details>

      {silentWarning && (
        <Note tone="warn">
          Do jeito que está, a transmissão vai sem som.{' '}
          {needsPonte && !ponteReady
            ? 'Abra a Alexandrus Ponte ou escolha outra opção de som.'
            : choice === 'remoteplay' && rpAudio === 'system'
              ? 'Marque “Entendi” para usar o som do sistema.'
              : needsPonte
                ? 'Escolha um programa na lista.'
                : choice === 'monitor' && monitorAudio === 'system'
                  ? 'Marque “Entendi” para usar o som do sistema.'
                  : ''}
        </Note>
      )}
      {!p.canCapture && <Note tone="bad">Este navegador não captura a tela. Para transmitir, abra a sala no Chrome ou no Edge de um computador.</Note>}

      <AeroButton block icon="play" disabled={p.busy || !p.canCapture} onClick={() => p.onStart(choice, req)} data-default>
        {p.busy ? 'Abrindo o seletor…' : p.submitLabel}
      </AeroButton>
      <p className="source-panel__foot">
        {choice === 'remoteplay'
          ? 'O navegador vai pedir uma janela: escolha “PS Remote Play”. Seu microfone não é usado.'
          : `O navegador vai pedir para você escolher ${choice === 'monitor' ? 'o monitor' : choice === 'browser' ? 'a aba' : 'a janela do jogo'}. Seu microfone não é usado.`}
      </p>
    </div>
  );
}
