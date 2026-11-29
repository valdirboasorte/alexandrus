import { useEffect, useState } from 'react';

/*
 * Medidor do som que está SAINDO na transmissão (para quem transmite).
 * Responde à pergunta "o pessoal está ouvindo o jogo?" sem precisar de
 * ninguém dizer na call. Lê a faixa 5 vezes por segundo; nada de laço por quadro.
 */

const SILENT_RMS = 0.0035; // ≈ −49 dB: abaixo disso é silêncio prático

export interface AudioLevel {
  /** 0–1, já em escala de ouvido (dB normalizado). */
  level: number;
  /** Há quanto tempo (ms) está em silêncio; 0 = tem som. */
  silentMs: number;
}

export function useAudioLevel(track: MediaStreamTrack | null): AudioLevel {
  const [state, setState] = useState<AudioLevel>({ level: 0, silentMs: 0 });

  useEffect(() => {
    setState({ level: 0, silentMs: 0 });
    if (!track) return;
    let ctx: AudioContext;
    try {
      ctx = new AudioContext();
    } catch {
      return;
    }
    void ctx.resume().catch(() => {});
    const src = ctx.createMediaStreamSource(new MediaStream([track]));
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    src.connect(an);
    const buf = new Float32Array(an.fftSize);
    let silentSince = performance.now();
    const id = window.setInterval(() => {
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      const now = performance.now();
      if (rms >= SILENT_RMS || !track.enabled) silentSince = now;
      const db = 20 * Math.log10(Math.max(rms, 1e-5));
      setState({ level: Math.max(0, Math.min(1, (db + 55) / 45)), silentMs: track.enabled ? now - silentSince : 0 });
    }, 200);
    return () => {
      window.clearInterval(id);
      src.disconnect();
      void ctx.close().catch(() => {});
    };
  }, [track]);

  return state;
}

/** Barrinhas no dock: quantas acendem = quanto som está indo. */
export function AudioMeter({ level, on }: { level: number; on: boolean }) {
  const lit = on ? Math.round(level * 5) : 0;
  return (
    <span className="audio-meter" role="meter" aria-label="Som saindo na transmissão" aria-valuemin={0} aria-valuemax={5} aria-valuenow={lit} title={lit ? 'Som saindo' : 'Sem som saindo agora'}>
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} className="audio-meter__bar" data-on={i < lit || undefined} style={{ height: `${6 + i * 3}px` }} />
      ))}
    </span>
  );
}
