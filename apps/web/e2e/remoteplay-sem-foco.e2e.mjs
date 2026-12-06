/*
 * Remote Play sem tocar no PC: dá para rodar com alguém usando o computador.
 * Nada vem para a frente, nenhuma tecla chega a programa nenhum e nenhum
 * controle virtual é ligado:
 *   - o alvo é a janela do Chrome de teste, que NÃO está em primeiro plano,
 *     então a Ponte descarta teclado e mouse (e avisa "background");
 *   - "Controle" fica desligado no painel, então o anfitrião recusa os pacotes
 *     do controle antes da Ponte.
 * Confere o caminho espectador → anfitrião pelos contadores do anfitrião
 * (window.__rpHost, só em desenvolvimento): movimento do mouse sai na hora (um
 * pacote por evento), teclas e cliques passam, o controle simulado é lido a
 * 125–250 Hz e limitado, nada estoura o limite de abuso, o medidor de atraso
 * responde e o aviso "janela não está na frente" aparece.
 *
 *   node apps/web/e2e/remoteplay-sem-foco.e2e.mjs
 *
 * Requer servidor (8790), Vite (5173) e a Ponte compilada (porta padrão 47613).
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const SRC = 'Fonte Sem Foco';
const log = (...m) => console.log('[sem-foco]', ...m);
let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ` -> ${extra}`}`);
  if (!ok) failed++;
};

// Ponte própria numa porta de teste: nunca toca na Ponte de quem está usando o PC
const TEST_PONTE_PORT = Number(process.env.PONTE_PORT ?? 47698);
const ponte = spawn(join(root, 'native', 'ponte', 'bin', 'AlexandrusPonte.exe'), ['--port', String(TEST_PONTE_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
let ponteOut = '';
ponte.stdout.on('data', (d) => (ponteOut += d));
ponte.stderr.on('data', (d) => (ponteOut += d));
ponte.on('exit', (c) => (ponteOut += `\n[Ponte saiu com código ${c}]`));
process.on('exit', () => ponte.kill());

const FAKE_PAD = () => {
  // espectador "teimoso": finge que o anfitrião liberou o controle (pad: true) para mandar
  // pacotes mesmo com Controle desligado — o anfitrião tem que recusar todos
  const desc = Object.getOwnPropertyDescriptor(RTCDataChannel.prototype, 'onmessage');
  Object.defineProperty(RTCDataChannel.prototype, 'onmessage', {
    configurable: true,
    get() {
      return desc.get.call(this);
    },
    set(fn) {
      desc.set.call(
        this,
        fn &&
          ((ev) => {
            try {
              const v = JSON.parse(ev.data);
              if (v.t === 'rp' && v.on && v.allowed) return fn({ data: JSON.stringify({ ...v, pad: true }) });
            } catch {}
            return fn(ev);
          }),
      );
    },
  });
  window.__pad = { connected: false, buttons: Array(17).fill(0), axes: [0, 0, 0, 0] };
  window.__polls = 0;
  window.__wiggles = 0;
  navigator.getGamepads = () =>
    ++window.__polls &&
    window.__pad.connected
      ? [{ id: 'Controle de Teste (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: performance.now(), axes: window.__pad.axes.slice(), buttons: window.__pad.buttons.map((v) => ({ pressed: v > 0.5, touched: v > 0, value: v })) }, null, null, null]
      : [null, null, null, null];
};

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: ['--window-position=-2400,0', '--window-size=1300,860', '--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--lang=en-US', `--auto-select-desktop-capture-source=${SRC}`],
});
try {
  const pageOf = async (name, init) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx.addInitScript((p) => localStorage.setItem('alexandrus:ponte-port', String(p)), TEST_PONTE_PORT);
    await ctx.grantPermissions(['local-network-access'], { origin: new URL(BASE).origin }).catch(() => {});
    if (init) await ctx.addInitScript(init);
    await ctx.addInitScript((n) => localStorage.setItem('alexandrus:name', n), name);
    const p = await ctx.newPage();
    p.on('pageerror', (e) => {
      failed++;
      log(`erro na página de ${name}:`, e.message);
    });
    return p;
  };
  const src = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await src.setContent(`<!doctype html><title>${SRC}</title><body style="margin:0;background:#246"><canvas id=c width=1280 height=720></canvas><script>const x=c.getContext('2d');let t=0;(function f(){t++;x.fillStyle='#246';x.fillRect(0,0,1280,720);x.fillStyle='#fff';x.font='64px sans-serif';x.fillText('sem foco '+t,60,360);requestAnimationFrame(f)})()</script>`);

  const host = await pageOf('Ana');
  await host.goto(`${BASE}/criar`);
  await host.getByLabel('Nome da sala').fill('Sem foco');
  await host.getByLabel('Seu nome').fill('Ana');
  await host.getByRole('button', { name: 'Criar sala' }).click();
  await host.waitForURL(/\/sala\/[A-Z0-9]{6}$/);
  const roomUrl = host.url();
  await host.getByRole('radio', { name: /PS Remote Play/ }).click();
  await host.getByRole('button', { name: 'Iniciar compartilhamento' }).click();
  await host.waitForSelector('.stage', { timeout: 20000 });

  const viewer = await pageOf('Bia', FAKE_PAD);
  await viewer.goto(roomUrl);
  await viewer.waitForFunction(() => document.querySelector('video.stage__video')?.videoWidth > 0, null, { timeout: 20000 });

  await host.mouse.move(400, 400);
  await host.getByRole('button', { name: 'Remote Play' }).click();
  const panel = host.getByRole('dialog', { name: 'Remote Play' });
  await host.waitForFunction(() => document.querySelector('#rp-target option[value^="w:"]'), null, { timeout: 10000 });
  const opt = (await host.locator('#rp-target option').allInnerTexts()).find((o) => o.startsWith(SRC));
  check('a janela de teste aparece como alvo', !!opt);
  await host.locator('#rp-target').selectOption({ label: opt });
  // controle desligado: o anfitrião recusa antes da Ponte (nenhum controle virtual é ligado)
  await panel.getByRole('switch', { name: 'Controle' }).click();
  check('controle desligado no painel', (await panel.getByRole('switch', { name: 'Controle' }).getAttribute('aria-checked')) === 'false');
  await panel.getByRole('switch', { name: 'Deixar quem assiste jogar' }).click();
  await viewer.locator('.rp-chip').waitFor({ timeout: 8000 });

  const counters = () => host.evaluate(() => ({ ...window.__rpHost.counters }));
  const box = await viewer.locator('video.stage__video').boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await viewer.mouse.click(cx, cy); // engata
  check('engatou', await viewer.getByText('Jogando no PC de Ana').isVisible());

  /* mouse: um pacote por evento, sem esperar quadro */
  const c0 = await counters();
  for (let i = 0; i < 60; i++) await viewer.mouse.move(cx - 200 + i * 6, cy + (i % 7) * 4);
  await viewer.waitForTimeout(300);
  const c1 = await counters();
  const moved = c1.forwarded - c0.forwarded;
  check('mouse: cada movimento vira um pacote (≥55 de 60)', moved >= 55 && moved <= 62, `${moved}`);

  /* teclado e clique */
  await viewer.keyboard.press('w');
  await viewer.mouse.click(cx, cy);
  await viewer.mouse.wheel(0, 100);
  await viewer.waitForTimeout(300);
  const c2 = await counters();
  check('tecla (2) + clique (2) + rolagem (1) passaram', c2.forwarded - c1.forwarded >= 5, JSON.stringify([c1, c2]));
  check('nada recusado até aqui', c2.denied === c0.denied, JSON.stringify(c2));

  /* controle: leitura rápida, limitada a ~125 Hz com analógico mexendo */
  await viewer.evaluate(() => {
    window.__pad.connected = true;
    window.dispatchEvent(new Event('gamepadconnected'));
    let k = 0;
    window.__padWiggle = setInterval(() => {
      k++;
      window.__wiggles++;
      window.__pad.axes = [Math.sin(k / 5), Math.cos(k / 5), 0, 0];
    }, 2);
    window.__pad.buttons[0] = 1;
  });
  await viewer.waitForTimeout(1000);
  await viewer.evaluate(() => {
    clearInterval(window.__padWiggle);
    window.__pad.buttons[0] = 0;
  });
  await viewer.waitForTimeout(300);
  const c3 = await counters();
  const pads = c3.denied - c2.denied;
  log(`pacotes do controle em ~1,3 s: ${pads}`, JSON.stringify(await viewer.evaluate(() => ({ polls: window.__polls, wiggles: window.__wiggles, focus: document.hasFocus(), vis: document.visibilityState, timer: window.__rpViewer?.padTimer, seen: window.__rpViewer?.padsSeen, st: window.__rpViewer?.state }))));
  check('controle lido rápido (>60 pacotes/s) e limitado (≤ ~140/s)', pads > 80 && pads <= 190, `${pads}`);
  check('anfitrião recusou todos os pacotes do controle (Controle desligado)', pads > 0 && c3.forwarded === c2.forwarded, JSON.stringify([c2, c3]));

  const view = await host.evaluate(() => window.__rpHost.view());
  check('ninguém bloqueado pelo limite de abuso', view.viewers.every((v) => !v.autoBlocked), JSON.stringify(view.viewers));
  check('Ponte avisou: janela alvo não está na frente (comandos descartados)', view.background === true || (await panel.getByText('não está na frente').isVisible()));

  /* medidor */
  await viewer.waitForTimeout(2500);
  await viewer.mouse.move(cx, 40);
  await viewer.locator('.rp-chip').click();
  const meter = await viewer.locator('.rp-latency').innerText().catch(() => '');
  log('medidor:', meter.replace(/\s+/g, ' '));
  check('medidor de atraso mostra um número', /\d+ ms/.test(meter), meter);

  await host.getByRole('button', { name: 'Cortar todos os comandos', exact: true }).click();
  await viewer.waitForFunction(() => !document.querySelector('.rp-chip'), null, { timeout: 4000 }).catch(() => {});
  check('cortar: o espectador perde o chip', (await viewer.locator('.rp-chip').count()) === 0);
} catch (e) {
  failed++;
  console.error('[sem-foco] erro:', e);
} finally {
  await browser.close();
  log(failed ? `${failed} falha(s)` : 'tudo certo');
  if (failed) console.log(`--- Ponte ---\n${ponteOut}`);
  process.exit(failed ? 1 : 0);
}
