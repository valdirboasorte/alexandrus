/*
 * Arremessos na tela, de ponta a ponta, com o Chrome de verdade:
 *   Ana transmite uma aba; Bia (janela grande) e Caio (janela menor) assistem.
 * Confere: o tomate da Bia cai no MESMO ponto da imagem na tela do Caio (que
 * tem outro tamanho) e na prévia da Ana; todos os itens aparecem; a munição
 * acaba e recarrega; o rodo limpa para todos; a mosquinha voa na tela dos
 * outros e o tapa da Bia é conferido pelo servidor; o vídeo continua fluindo.
 *
 *   node apps/web/e2e/arremessos.e2e.mjs
 *
 * Requer o servidor (8790) e o Vite (5173) rodando (ou BASE_URL apontando para o site).
 */
import { chromium } from 'playwright-core';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const OUT = process.env.SHOTS ?? 'apps/web/e2e/saida';
const SOURCE_TITLE = 'Fonte de teste Alexandrus';
// fonte com uma grade de referência, para ver onde as coisas caem
const SOURCE_HTML = `<!doctype html><title>${SOURCE_TITLE}</title><body style="margin:0;background:#1a8ae6">
  <canvas id=c width=1280 height=720></canvas><script>
  const x=c.getContext('2d');let t=0;(function f(){t++;x.fillStyle='hsl('+(200+(t%40))+',70%,45%)';x.fillRect(0,0,1280,720);
  x.strokeStyle='rgba(255,255,255,.35)';for(let i=1;i<10;i++){x.beginPath();x.moveTo(i*128,0);x.lineTo(i*128,720);x.stroke();x.beginPath();x.moveTo(0,i*72);x.lineTo(1280,i*72);x.stroke();}
  x.fillStyle='#ffd23c';x.beginPath();x.arc(384,288,26,0,7);x.fill();x.fillStyle='#fff';x.font='bold 40px sans-serif';x.fillText('alvo 30% × 40%',420,300);
  requestAnimationFrame(f)})();
  </script>`;

const log = (...m) => console.log('[arremessos]', ...m);
let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ` -> ${extra}`}`);
  if (!ok) failed++;
};
const within = async (fn) => {
  try {
    await fn();
    return true;
  } catch {
    return false;
  }
};

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: ['--window-position=-2400,0', '--window-size=1300,860', '--autoplay-policy=no-user-gesture-required', '--disable-audio-output', `--auto-select-tab-capture-source-by-title=${SOURCE_TITLE}`],
});

const person = async (name, viewport) => {
  const ctx = await browser.newContext({ viewport, reducedMotion: 'no-preference' });
  await ctx.addInitScript((n) => {
    try {
      localStorage.setItem('alexandrus:name', n);
      localStorage.setItem('alexandrus:radio:off', '1');
    } catch {}
  }, name);
  // guarda as conexões WebRTC para ler as estatísticas
  await ctx.addInitScript(() => {
    const Orig = window.RTCPeerConnection;
    window.__pcs = [];
    window.RTCPeerConnection = function (...a) {
      const pc = new Orig(...a);
      window.__pcs.push(pc);
      return pc;
    };
    window.RTCPeerConnection.prototype = Orig.prototype;
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => {
    failed++;
    log(`erro na página de ${name}:`, e.message);
  });
  return page;
};
const wake = async (p) => {
  await p.mouse.move(200, 200);
  await p.mouse.move(230, 240, { steps: 3 });
};

/** Retângulo da IMAGEM dentro do vídeo em foco (sem as faixas). */
const imageRect = (p) =>
  p.evaluate(() => {
    const v = document.querySelector('video.stage__video');
    const r = v.getBoundingClientRect();
    const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    const w = v.videoWidth * k;
    const h = v.videoHeight * k;
    return { x: r.left + (r.width - w) / 2, y: r.top + (r.height - h) / 2, w, h };
  });

/** Centro da última marca de um tipo, em fração da imagem. */
const splatAt = (p, item) =>
  p.evaluate((item) => {
    const els = [...document.querySelectorAll(`.pg-splat--${item}`)];
    const el = els.at(-1);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const v = document.querySelector('video.stage__video');
    const r = v.getBoundingClientRect();
    const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    const w = v.videoWidth * k;
    const h = v.videoHeight * k;
    const x0 = r.left + (r.width - w) / 2;
    const y0 = r.top + (r.height - h) / 2;
    return { fx: (b.left + b.width / 2 - x0) / w, fy: (b.top + b.height / 2 - y0) / h };
  }, item);

const videoFps = (page, ms = 2500) =>
  page.evaluate(
    (ms) =>
      new Promise((res) => {
        const v = [...document.querySelectorAll('video')].find((x) => !x.paused && x.readyState >= 2);
        if (!v) return res(0);
        let n = 0;
        const tick = () => {
          n++;
          v.requestVideoFrameCallback(tick);
        };
        v.requestVideoFrameCallback(tick);
        setTimeout(() => res(Math.round((n / ms) * 1000)), ms);
      }),
    ms,
  );

const arm = async (p, name) => {
  await wake(p);
  const open = await p.locator('.pg-arsenal').count();
  if (!open) await p.getByRole('button', { name: /Arremessar/ }).click();
  await p.locator('.pg-arsenal__item', { hasText: name }).click();
};

try {
  /* ---------------- Ana transmite ---------------- */
  const ana = await person('Ana', { width: 1280, height: 800 });
  const src = await ana.context().newPage();
  await src.setContent(SOURCE_HTML);
  await ana.bringToFront();
  await ana.goto(`${BASE}/criar`);
  await ana.getByLabel('Nome da sala').fill('Guerra de tomates');
  await ana.getByLabel('Seu nome').fill('Ana');
  await ana.getByRole('button', { name: 'Criar sala' }).click();
  await ana.waitForURL(/\/sala\/[A-Z0-9]{6}$/);
  const roomUrl = ana.url();
  await ana.getByRole('radio', { name: /Aba do navegador/ }).click();
  await ana.getByRole('button', { name: 'Iniciar compartilhamento' }).click();
  await ana.waitForSelector('.stage', { timeout: 15000 });
  log('sala ao vivo:', roomUrl);

  const bia = await person('Bia', { width: 1280, height: 800 });
  // erros do Playground que o servidor manda para a Bia (ajuda a entender falhas)
  const biaErrs = [];
  bia.on('websocket', (ws) => ws.on('framereceived', (f) => { const d = String(f.payload); if (d.includes('"k":"err"')) biaErrs.push(d); }));
  const caio = await person('Caio', { width: 860, height: 640 });
  for (const p of [bia, caio]) {
    await p.goto(roomUrl);
    await p.waitForFunction(() => [...document.querySelectorAll('video')].some((v) => !v.paused && v.readyState >= 2 && v.videoWidth > 0), null, { timeout: 20000 });
  }
  await bia.waitForTimeout(1200);
  const fps0 = await videoFps(caio);

  /* ---------------- tomate no alvo ---------------- */
  await arm(bia, 'Tomate');
  check('aviso de mira aparece com o tomate na mão', await within(() => bia.locator('.pg-aimhint', { hasText: 'Tomate' }).waitFor({ timeout: 3000 })));
  const r = await imageRect(bia);
  await bia.mouse.click(r.x + r.w * 0.3, r.y + r.h * 0.4);
  check('tomate cai na tela do Caio', await within(() => caio.locator('.pg-splat--tomate').first().waitFor({ timeout: 4000 })));
  check('e na prévia de quem transmite', await within(() => ana.locator('.pg-splat--tomate').first().waitFor({ timeout: 4000 })));
  await caio.waitForTimeout(350);
  const at = await splatAt(caio, 'tomate');
  log('tomate na tela do Caio (fração da imagem):', JSON.stringify(at));
  check('mesmo ponto da imagem numa janela de outro tamanho', !!at && Math.abs(at.fx - 0.3) < 0.02 && Math.abs(at.fy - 0.4) < 0.025, JSON.stringify(at));
  await caio.screenshot({ path: `${OUT}/arremessos-tomate-caio.png` });

  /* ---------------- todos os itens (medindo o custo na página de quem transmite) ---------------- */
  const anaCdp = await ana.context().newCDPSession(ana);
  await anaCdp.send('Performance.enable');
  const taskMs = async () => (await anaCdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value * 1000;
  const t0 = Date.now();
  const anaBefore = await taskMs();
  const items = [
    ['Ovo', 'ovo', 0.62, 0.3],
    ['Torta na cara', 'torta', 0.5, 0.55],
    ["Balão d'água", 'balao', 0.18, 0.7],
    ['Gosma', 'gosma', 0.82, 0.62],
    ['Confete', 'confete', 0.7, 0.75],
    ['Buquê', 'buque', 0.4, 0.2],
    ['Coração', 'coracao', 0.88, 0.25],
  ];
  for (const [name, id, fx, fy] of items) {
    await arm(bia, name);
    await bia.mouse.click(r.x + r.w * fx, r.y + r.h * fy);
    // cada marca tem vida curta (o confete some em ~2 s): confere logo
    check(`${name} aparece para o Caio`, await within(() => caio.locator(`.pg-splat--${id}`).first().waitFor({ timeout: 2500 })));
  }
  await caio.waitForTimeout(300);
  const anaPerSec = ((await taskMs()) - anaBefore) / ((Date.now() - t0) / 1000);
  log(`página da Ana (quem transmite) durante a chuva: ${Math.round(anaPerSec)} ms de thread principal por segundo`);
  check('a prévia de quem transmite fica leve durante a chuva (< 120 ms/s)', anaPerSec < 120, Math.round(anaPerSec));
  await caio.screenshot({ path: `${OUT}/arremessos-varios-caio.png` });

  /* ---------------- munição acaba ---------------- */
  // pedrinha custa 3: em sequência, a munição acaba
  await bia.waitForTimeout(4300); // munição volta a pelo menos 3
  await arm(bia, 'Pedrinha');
  for (let i = 0; i < 6; i++) await bia.mouse.click(r.x + r.w * (0.52 + i * 0.02), r.y + r.h * 0.35);
  check('sem munição avisa quem jogou', await within(() => bia.locator('.pg-screen__note', { hasText: 'Sem munição' }).first().waitFor({ timeout: 3000 })));
  // a pedrinha ainda pode estar voando (480 ms): espera a marca
  check('pedrinha trinca o vidro na tela do Caio', await within(() => caio.locator('.pg-splat--pedra').first().waitFor({ timeout: 3000 })));
  await bia.waitForTimeout(4500);
  await arm(bia, 'Carimbo');
  await bia.locator('.pg-arsenal__stamp', { hasText: 'LENDA' }).click();
  await bia.mouse.click(r.x + r.w * 0.5, r.y + r.h * 0.85);
  check('carimbo "LENDA" carimba para todos', await within(() => caio.waitForFunction(() => [...document.querySelectorAll('.pg-splat--carimbo img')].some((i) => decodeURIComponent(i.src).includes('LENDA')), null, { timeout: 4000 })));
  await caio.waitForTimeout(300);
  await caio.screenshot({ path: `${OUT}/arremessos-pedra-carimbo-caio.png` });
  await bia.keyboard.press('Escape');
  check('Esc guarda o item', await within(() => bia.locator('.pg-aimhint').waitFor({ state: 'detached', timeout: 2000 })));

  /* ---------------- rodo ---------------- */
  // uma marca fresca para ter o que limpar (as antigas já podem ter sumido sozinhas)
  await arm(bia, 'Tomate');
  await bia.mouse.click(r.x + r.w * 0.45, r.y + r.h * 0.5);
  await within(() => bia.locator('.pg-splat--tomate').first().waitFor({ timeout: 3000 }));
  await bia.keyboard.press('Escape');
  const before = await bia.locator('.pg-splat').count();
  await wake(caio);
  await caio.getByRole('button', { name: /Arremessar/ }).click();
  await caio.getByRole('button', { name: /Passar o rodo/ }).click();
  check('rodo aparece para a Bia', await within(() => bia.locator('.pg-wiper', { hasText: 'Caio passou o rodo' }).waitFor({ timeout: 3000 })));
  await bia.waitForTimeout(1600);
  const after = await bia.locator('.pg-splat').count();
  check('rodo limpa as marcas para todos', before > 0 && after === 0, `${before} -> ${after}`);

  /* ---------------- mosquinha ---------------- */
  await wake(caio);
  if (!(await caio.locator('.pg-arsenal').count())) await caio.getByRole('button', { name: /Arremessar/ }).click();
  await caio.getByRole('button', { name: /Soltar mosquinha/ }).click();
  check('mosquinha voa na tela da Bia', await within(() => bia.locator('.pg-fly').waitFor({ timeout: 4000 })));
  await bia.waitForTimeout(900);
  await bia.screenshot({ path: `${OUT}/arremessos-mosca-bia.png` });
  let swatted = false;
  for (let i = 0; i < 25 && !swatted; i++) {
    const b = await bia.locator('.pg-fly svg').boundingBox();
    if (b) await bia.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    swatted = await within(() => caio.locator('.pg-screen__note--swat', { hasText: 'Bia pegou a mosca' }).waitFor({ timeout: 600 }));
  }
  check('tapa da Bia acerta a mosca (conferido pelo servidor) e o Caio vê', swatted);
  check('a mosca some para todos', await within(() => caio.locator('.pg-fly').waitFor({ state: 'detached', timeout: 2000 })));

  const rtc = async (p, kind) => p.evaluate(async (kind) => { const out = []; for (const pc of window.__pcs ?? []) { if (pc.connectionState !== 'connected') continue; (await pc.getStats()).forEach((x) => { if (x.type === kind && x.kind === 'video') out.push({ fps: x.framesPerSecond, w: x.frameWidth, limit: x.qualityLimitationReason, dur: x.qualityLimitationDurations }); }); } return out; }, kind);
  log('Ana envia:', JSON.stringify(await rtc(ana, 'outbound-rtp')));
  log('Caio recebe:', JSON.stringify(await rtc(caio, 'inbound-rtp')));
  const fps1 = await videoFps(caio);
  // Neste teste todos dividem a mesma máquina, então o fps depende da CPU livre (o codificador da
  // Ana fica limitado por CPU enquanto três telas desenham a guerra). O que vale conferir é que o
  // vídeo nunca para: quadros novos continuam chegando ao Caio.
  log(`vídeo no Caio: ${fps0} fps antes, ${fps1} fps depois da guerra (máquina compartilhada)`);
  const frames = () => caio.evaluate(() => document.querySelector('video.stage__video').getVideoPlaybackQuality().totalVideoFrames);
  const f1 = await frames();
  let more = false;
  for (let i = 0; i < 12 && !more; i++) {
    await caio.waitForTimeout(500);
    more = (await frames()) > f1;
  }
  check('o vídeo do Caio nunca para (quadros novos chegando em até 6 s)', more);
  if (biaErrs.length) log('erros recebidos pela Bia:', biaErrs.slice(0, 8).join(' | '));
} catch (e) {
  failed++;
  console.error('[arremessos] erro:', e);
} finally {
  await browser.close();
}
log(failed ? `${failed} falha(s)` : 'tudo certo');
process.exit(failed ? 1 : 0);
