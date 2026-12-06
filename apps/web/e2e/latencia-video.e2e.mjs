/*
 * Atraso da IMAGEM (captura → codificação → rede → buffer → tela), sem tocar
 * no resto do PC: nada vem para a frente e nenhuma tecla é injetada.
 *
 * Uma aba-fonte desenha a hora atual (Date.now) em 32 blocos pretos/brancos e
 * o anfitrião transmite essa aba. O espectador lê os blocos de cada quadro na
 * hora em que ele vai para a tela (requestVideoFrameCallback) e compara com o
 * relógio: mesma máquina, mesmo relógio, diferença = atraso de ponta a ponta.
 * É o mesmo caminho do vídeo do Remote Play (o comando de volta é à parte).
 *
 *   node apps/web/e2e/latencia-video.e2e.mjs [--fps 30|60] [--seg 12] [--som]
 *
 *   node apps/web/e2e/latencia-video.e2e.mjs --comandos   (também o atraso dos comandos)
 *
 * Requer servidor (8790) e Vite (5173) (ou BASE_URL).
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const FPS = Number(arg('--fps', '60'));
const SEG = Number(arg('--seg', '12'));
const SOM = process.argv.includes('--som');
const log = (...m) => console.log('[latência-vídeo]', ...m);
// --comandos: liga o Remote Play (Ponte na porta padrão) e lê o medidor de atraso dos comandos.
// Nenhuma tecla é apertada e nada vem para a frente.
const CMD = process.argv.includes('--comandos');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
// Ponte própria numa porta de teste: nunca toca na Ponte de quem está usando o PC
const TEST_PONTE_PORT = Number(process.env.PONTE_PORT ?? 47698);
const ponte = CMD ? spawn(join(root, 'native', 'ponte', 'bin', 'AlexandrusPonte.exe'), ['--port', String(TEST_PONTE_PORT)], { stdio: 'ignore' }) : null;
process.on('exit', () => ponte?.kill());

const SRC_TITLE = 'Relogio Alexandrus';
// relógio em blocos: 32 bits de (Date.now() & 0xffffffff), 8x4 blocos de 80x80, mais um tom opcional
const sourceHtml = `<!doctype html><title>${SRC_TITLE}</title><body style="margin:0;background:#000">
<canvas id=c width=1280 height=720></canvas><script>
const x = c.getContext('2d');
${SOM ? "const ac = new AudioContext(); const o = ac.createOscillator(); o.frequency.value = 330; o.connect(ac.destination); o.start();" : ''}
(function f(){
  const t = Date.now() >>> 0;
  x.fillStyle = '#336'; x.fillRect(0, 0, 1280, 720);
  for (let i = 0; i < 32; i++) {
    x.fillStyle = (t >>> i) & 1 ? '#fff' : '#000';
    x.fillRect(80 + (i % 8) * 140, 120 + Math.floor(i / 8) * 140, 120, 120);
  }
  requestAnimationFrame(f);
})();
</script>`;

const SPY = () => {
  const Orig = window.RTCPeerConnection;
  window.__pcs = [];
  window.RTCPeerConnection = function (...a) {
    const pc = new Orig(...a);
    window.__pcs.push(pc);
    return pc;
  };
  window.RTCPeerConnection.prototype = Orig.prototype;
};

/** No espectador: lê os 32 blocos de cada quadro e guarda (hora na tela − hora desenhada). */
const READER = () => {
  window.__lag = [];
  window.__readClock = () => {
    const v = document.querySelector('video.stage__video');
    const c = document.createElement('canvas');
    c.width = 1280;
    c.height = 720;
    const x = c.getContext('2d', { willReadFrequently: true });
    const tick = (_now, meta) => {
      x.drawImage(v, 0, 0, 1280, 720);
      let t = 0;
      let ok = true;
      for (let i = 0; i < 32; i++) {
        const d = x.getImageData(80 + (i % 8) * 140 + 60, 120 + Math.floor(i / 8) * 140 + 60, 1, 1).data;
        const lum = (d[0] + d[1] + d[2]) / 3;
        if (lum > 80 && lum < 170) ok = false; // borrado: quadro no meio da troca
        if (lum >= 128) t |= 1 << i;
      }
      if (ok) {
        // expectedDisplayTime está no relógio de performance; converte para Date
        const shown = performance.timeOrigin + meta.expectedDisplayTime;
        const lag = ((Math.round(shown) >>> 0) - (t >>> 0)) >>> 0;
        if (lag < 3000) window.__lag.push(lag);
      }
      v.requestVideoFrameCallback(tick);
    };
    v.requestVideoFrameCallback(tick);
  };
};

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--window-position=-2400,0',
    '--window-size=1300,860',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-audio-output',
    '--lang=en-US',
    // com som: captura de ABA (traz o som da aba); sem som: janela, como o PS Remote Play
    SOM ? `--auto-select-tab-capture-source-by-title=${SRC_TITLE}` : `--auto-select-desktop-capture-source=${SRC_TITLE}`,
  ],
});
let code = 0;
try {
  const ctxOf = async (name, init) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx.addInitScript((p) => localStorage.setItem('alexandrus:ponte-port', String(p)), TEST_PONTE_PORT);
    await ctx.addInitScript(SPY);
    if (init) await ctx.addInitScript(init);
    await ctx.addInitScript((n) => localStorage.setItem('alexandrus:name', n), name);
    if (arg('--codec', '')) await ctx.addInitScript((c) => localStorage.setItem('alexandrus:codec', c), arg('--codec', ''));
    return ctx.newPage();
  };
  // a aba-fonte em janela própria (aba em segundo plano tem o rAF freado)
  const src = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await src.setContent(sourceHtml);

  const host = await ctxOf('Ana');
  await host.goto(`${BASE}/criar`);
  await host.getByLabel('Nome da sala').fill('Latência do vídeo');
  await host.getByLabel('Seu nome').fill('Ana');
  await host.getByRole('button', { name: 'Criar sala' }).click();
  await host.waitForURL(/\/sala\/[A-Z0-9]{6}$/);
  const roomUrl = host.url();
  // "PS Remote Play" = captura de janela com o perfil de jogo (a janela do Chrome com a aba-fonte)
  if (SOM) {
    await host.getByRole('radio', { name: /Aba do navegador/ }).click();
    await host.getByText('Qualidade da imagem').click();
    await host.getByRole('radio', { name: `${FPS} FPS` }).first().click().catch(() => log('sem seletor de FPS; usando o padrão'));
  } else {
    await host.getByRole('radio', { name: /PS Remote Play/ }).click();
    if (FPS === 60) await host.getByRole('radio', { name: 'Mais fluido' }).click();
  }
  await host.getByRole('button', { name: 'Iniciar compartilhamento' }).click();
  await host.waitForSelector('.stage', { timeout: 20000 });

  const viewer = await ctxOf('Bia', READER);
  await viewer.goto(roomUrl);
  await viewer.waitForFunction(() => document.querySelector('video.stage__video')?.videoWidth > 0, null, { timeout: 20000 });
  await viewer.waitForTimeout(3000); // aquece banda e buffer
  await viewer.evaluate(() => window.__readClock());
  await viewer.waitForTimeout(SEG * 1000);
  if (CMD) {
    await host.mouse.move(400, 400);
    await host.getByRole('button', { name: 'Remote Play' }).click();
    await host.waitForFunction(() => document.querySelector('#rp-target option[value^="m:"]'), null, { timeout: 10000 });
    const mon = await host.locator('#rp-target option[value^="m:"]').first().getAttribute('value');
    await host.locator('#rp-target').selectOption(mon);
    await host.getByRole('switch', { name: 'Deixar quem assiste jogar' }).click();
    await viewer.locator('.rp-chip').waitFor({ timeout: 8000 });
    await viewer.waitForTimeout(6000); // ~6 pings
    await viewer.mouse.move(640, 40);
    await viewer.locator('.rp-chip').click();
    const meter = await viewer.locator('.rp-latency').innerText().catch(() => '(sem medidor)');
    log('comandos (medidor do painel):', meter.replace(/\s+/g, ' '));
    await host.getByRole('button', { name: 'Cortar todos os comandos', exact: true }).click();
  }
  const lag = (await viewer.evaluate(() => window.__lag)).sort((a, b) => a - b);
  const stats = await viewer.evaluate(async () => {
    const pc = window.__pcs.find((p) => p.connectionState === 'connected');
    const out = {};
    const r = await pc.getStats();
    r.forEach((s) => {
      if (s.type === 'inbound-rtp' && s.kind === 'video') {
        out.bufferMs = Math.round((s.jitterBufferDelay / Math.max(1, s.jitterBufferEmittedCount)) * 1000);
        out.targetMs = s.jitterBufferTargetDelay ? Math.round((s.jitterBufferTargetDelay / Math.max(1, s.jitterBufferEmittedCount)) * 1000) : null;
        out.decodeMs = Math.round((s.totalDecodeTime / Math.max(1, s.framesDecoded)) * 1000);
        out.fps = s.framesPerSecond;
        out.size = `${s.frameWidth}x${s.frameHeight}`;
        out.codec = r.get(s.codecId)?.mimeType;
      }
      if (s.type === 'inbound-rtp' && s.kind === 'audio') out.audioBufferMs = Math.round((s.jitterBufferDelay / Math.max(1, s.jitterBufferEmittedCount)) * 1000);
    });
    return out;
  });
  const q = (p) => lag[Math.min(lag.length - 1, Math.floor(lag.length * p))];
  log(`${FPS} FPS${SOM ? ' + som' : ''} · ${lag.length} quadros lidos`);
  log(`imagem: mediana ${q(0.5)} ms · p10 ${q(0.1)} ms · p90 ${q(0.9)} ms · pior ${lag.at(-1)} ms`);
  log('WebRTC (espectador):', JSON.stringify(stats));
  if (lag.length < 20) code = 1;
} catch (e) {
  console.error('[latência-vídeo] erro:', e);
  code = 1;
} finally {
  await browser.close();
  process.exit(code);
}
