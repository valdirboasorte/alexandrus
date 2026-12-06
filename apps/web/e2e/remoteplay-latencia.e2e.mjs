/*
 * Atraso do Remote Play como quem joga sente ("do dedo ao olho"):
 *   espectador aperta L → DataChannel → anfitrião → Ponte → SendInput → a janela
 *   do "jogo" acende → captura → codificação → rede → decodificação → aparece
 *   no vídeo do espectador.
 * O espectador marca a hora da tecla e a hora em que o quadro aceso vai para a
 * tela (requestVideoFrameCallback, expectedDisplayTime). Repete N vezes e
 * mostra mediana e pior caso, junto com o que as estatísticas do WebRTC dizem
 * (buffer, decodificação, ida e volta).
 *
 *   node apps/web/e2e/remoteplay-latencia.e2e.mjs [--fps 30|60] [--n 15]
 *
 * Mesmos requisitos do remoteplay-input.e2e.mjs (servidor, Vite, Ponte na
 * porta padrão, janela de teste em primeiro plano).
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const tools = join(root, 'native', 'ponte', 'tools');
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const TITLE = 'Alexandrus Teste Remote Play';
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const FPS = Number(arg('--fps', '60'));
const N = Number(arg('--n', '15'));
const log = (...m) => console.log('[latência]', ...m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dir = join(root, 'native', 'ponte', '.teste');
mkdirSync(dir, { recursive: true });
const logFile = join(dir, 'janela-lat.log');
rmSync(logFile, { force: true });
const lines = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean) : []);
const front = () => writeFileSync(logFile + '.front', '');

// Ponte própria numa porta de teste: nunca toca na Ponte de quem está usando o PC
const TEST_PONTE_PORT = Number(process.env.PONTE_PORT ?? 47698);
const ponte = spawn(join(root, 'native', 'ponte', 'bin', 'AlexandrusPonte.exe'), ['--port', String(TEST_PONTE_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
let ponteOut = '';
ponte.stdout.on('data', (d) => (ponteOut += d));
const win = spawn('powershell', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', join(tools, 'janela-teste.ps1'), logFile, TITLE], { stdio: 'ignore' });
let browser;
let code = 0;
const cleanup = () => {
  try { win.kill(); } catch {}
  try { ponte.kill(); } catch {}
};
process.on('exit', cleanup);

/** Lê o brilho do centro do vídeo a cada quadro e marca quando ele cruza o limiar. */
const PROBE = () => {
  const Orig = window.RTCPeerConnection;
  window.__pcs = [];
  window.RTCPeerConnection = function (...a) {
    const pc = new Orig(...a);
    window.__pcs.push(pc);
    return pc;
  };
  window.RTCPeerConnection.prototype = Orig.prototype;
  window.__lat = { marks: [], keyAt: 0, lit: null };
  addEventListener('keydown', (e) => {
    if (e.code === 'KeyL') window.__lat.keyAt = performance.now();
  }, true);
  window.__startProbe = () => {
    const v = document.querySelector('video.stage__video');
    const c = document.createElement('canvas');
    c.width = c.height = 8;
    const x = c.getContext('2d', { willReadFrequently: true });
    const tick = (now, meta) => {
      x.drawImage(v, v.videoWidth / 2 - 40, v.videoHeight / 2 - 40, 80, 80, 0, 0, 8, 8);
      const d = x.getImageData(0, 0, 8, 8).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      const lit = sum / (d.length / 4) / 3 > 170;
      const L = window.__lat;
      if (L.lit !== null && lit !== L.lit && L.keyAt) {
        L.marks.push(meta.expectedDisplayTime - L.keyAt);
        L.keyAt = 0;
      }
      L.lit = lit;
      v.requestVideoFrameCallback(tick);
    };
    v.requestVideoFrameCallback(tick);
  };
};

try {
  for (let i = 0; i < 60 && !lines().some((l) => l.startsWith('ready')); i++) await sleep(200);
  for (let i = 0; i < 100 && !ponteOut.includes('ouvindo'); i++) await sleep(100);
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: false,
    args: ['--window-position=-2400,0', '--window-size=1300,860', '--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--lang=en-US', `--auto-select-desktop-capture-source=${TITLE}`],
  });
  const pageOf = async (name, init) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx.addInitScript((p) => localStorage.setItem('alexandrus:ponte-port', String(p)), TEST_PONTE_PORT);
    await ctx.grantPermissions(['local-network-access'], { origin: new URL(BASE).origin }).catch(() => {});
    if (init) await ctx.addInitScript(init);
    await ctx.addInitScript((n) => localStorage.setItem('alexandrus:name', n), name);
    return ctx.newPage();
  };

  const host = await pageOf('Ana');
  await host.goto(`${BASE}/criar`);
  await host.getByLabel('Nome da sala').fill('Latência');
  await host.getByLabel('Seu nome').fill('Ana');
  await host.getByRole('button', { name: 'Criar sala' }).click();
  await host.waitForURL(/\/sala\/[A-Z0-9]{6}$/);
  const roomUrl = host.url();
  await host.getByRole('radio', { name: /PS Remote Play/ }).click();
  if (FPS === 60) await host.getByRole('radio', { name: 'Mais fluido' }).click();
  await host.getByRole('button', { name: 'Iniciar compartilhamento' }).click();
  await host.waitForSelector('.stage', { timeout: 20000 });

  const viewer = await pageOf('Bia', PROBE);
  await viewer.goto(roomUrl);
  await viewer.waitForFunction(() => document.querySelector('video.stage__video')?.videoWidth > 0, null, { timeout: 20000 });

  await host.mouse.move(400, 400);
  await host.getByRole('button', { name: 'Remote Play' }).click();
  await host.waitForFunction(() => document.querySelector('#rp-target option[value^="w:"]'), null, { timeout: 10000 });
  const mine = (await host.locator('#rp-target option').allInnerTexts()).find((o) => o.startsWith(TITLE));
  await host.locator('#rp-target').selectOption({ label: mine });
  await host.getByRole('switch', { name: 'Deixar quem assiste jogar' }).click();
  await viewer.locator('.rp-chip').waitFor({ timeout: 8000 });

  front();
  await sleep(800);
  const box = await viewer.locator('video.stage__video').boundingBox();
  await viewer.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // engata
  await viewer.evaluate(() => window.__startProbe());
  await sleep(1500); // deixa a conexão aquecer (banda e buffer)

  for (let i = 0; i < N; i++) {
    await viewer.keyboard.press('l');
    await sleep(450 + Math.random() * 200); // fora de fase com os quadros
  }
  await sleep(600);
  const marks = (await viewer.evaluate(() => window.__lat.marks)).filter((m) => m > 0 && m < 2000).sort((a, b) => a - b);
  const stats = await viewer.evaluate(async () => {
    const pc = window.__pcs?.find((p) => p.connectionState === 'connected');
    const out = {};
    if (!pc) return out;
    const r = await pc.getStats();
    r.forEach((s) => {
      if (s.type === 'inbound-rtp' && s.kind === 'video') {
        out.bufferMs = Math.round((s.jitterBufferDelay / Math.max(1, s.jitterBufferEmittedCount)) * 1000);
        out.decodeMs = Math.round((s.totalDecodeTime / Math.max(1, s.framesDecoded)) * 1000);
        out.processMs = s.totalProcessingDelay ? Math.round((s.totalProcessingDelay / Math.max(1, s.framesDecoded)) * 1000) : null;
        out.fps = s.framesPerSecond;
        out.size = `${s.frameWidth}x${s.frameHeight}`;
        out.codec = s.codecId;
      }
      if (s.type === 'inbound-rtp' && s.kind === 'audio') out.audioBufferMs = Math.round((s.jitterBufferDelay / Math.max(1, s.jitterBufferEmittedCount)) * 1000);
      if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') out.rttMs = Math.round((s.currentRoundTripTime ?? 0) * 1000);
    });
    return out;
  });
  const med = marks.length ? marks[Math.floor(marks.length / 2)] : NaN;
  log(`${FPS} FPS · ${marks.length}/${N} medições`);
  log(`do dedo ao olho: mediana ${Math.round(med)} ms · melhor ${Math.round(marks[0])} ms · pior ${Math.round(marks.at(-1))} ms`);
  log('WebRTC (espectador):', JSON.stringify(stats));
  if (marks.length < N / 2) {
    log('poucas medições: a janela de teste estava em primeiro plano?');
    code = 1;
  }
} catch (e) {
  console.error('[latência] erro:', e);
  code = 1;
} finally {
  await browser?.close().catch(() => {});
  cleanup();
  process.exit(code);
}
