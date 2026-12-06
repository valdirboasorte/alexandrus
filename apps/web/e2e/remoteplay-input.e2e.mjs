/*
 * Remote Play de verdade, ponta a ponta:
 *   espectador (Chrome) ──WebRTC DataChannel──► anfitrião (Chrome) ──WebSocket──► Ponte ──SendInput/ViGEm──► Windows
 *
 * Uma janela de teste (native/ponte/tools/janela-teste.ps1) faz o papel do jogo
 * e registra o que o Windows entrega a ela. O anfitrião transmite essa janela,
 * liga o Remote Play no painel e escolhe a janela como alvo. O espectador clica
 * no vídeo e joga. Confere, separadamente:
 *   - desligado por padrão (nada passa, nenhum chip para o espectador);
 *   - teclado (W, espaço, seta), clique no ponto certo, botão direito, rolagem;
 *   - controle: um gamepad simulado no navegador do espectador vira um Xbox 360
 *     virtual que o XInput do Windows enxerga com o botão apertado;
 *   - quem está jogando aparece para o anfitrião e para o espectador;
 *   - bloquear uma pessoa e "Cortar todos os comandos" param tudo na hora.
 *
 *   node apps/web/e2e/remoteplay-input.e2e.mjs
 *
 * Requer servidor (8790) e Vite (5173) rodando, a Ponte compilada
 * (native/ponte/build.ps1) e o driver ViGEmBus. A Ponte do teste usa a porta
 * 47698 (a página aprende pela chave de desenvolvimento 'alexandrus:ponte-port'),
 * então a Ponte de quem usa o PC não é tocada. A janela de teste vem para a frente.
 */
import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const tools = join(root, 'native', 'ponte', 'tools');
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const TITLE = 'Alexandrus Teste Remote Play';
const log = (...m) => console.log('[rp-input]', ...m);
let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ` -> ${extra}`}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dir = join(root, 'native', 'ponte', '.teste');
mkdirSync(dir, { recursive: true });
const logFile = join(dir, 'janela-e2e.log');
rmSync(logFile, { force: true });
const lines = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean) : []);
const front = () => writeFileSync(logFile + '.front', '');
const xinput = () => JSON.parse(execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(tools, 'xinput.ps1')], { encoding: 'utf8' }).trim() || '[]');
/** Eventos que vieram do Remote Play (o Alt "Menu" é da própria janela de teste ao vir para a frente). */
const remote = (l) => /^(kd|md)/.test(l) && !/^kd Menu/.test(l);
const waitLog = async (pred, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred(lines())) return true;
    await sleep(50);
  }
  return false;
};

// Ponte própria numa porta de teste: nunca toca na Ponte de quem está usando o PC
const TEST_PONTE_PORT = Number(process.env.PONTE_PORT ?? 47698);
const ponte = spawn(join(root, 'native', 'ponte', 'bin', 'AlexandrusPonte.exe'), ['--port', String(TEST_PONTE_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
let ponteOut = '';
ponte.stdout.on('data', (d) => (ponteOut += d));
ponte.stderr.on('data', (d) => (ponteOut += d));
const win = spawn('powershell', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', join(tools, 'janela-teste.ps1'), logFile, TITLE], { stdio: 'ignore' });
let browser;
const cleanup = () => {
  try { win.kill(); } catch {}
  try { ponte.kill(); } catch {}
};
process.on('exit', cleanup);

/** Gamepad falso controlado por window.__pad (a Gamepad API não tem como simular um controle). */
const FAKE_PAD = () => {
  window.__pad = { connected: false, buttons: Array(17).fill(0), axes: [0, 0, 0, 0] };
  navigator.getGamepads = () => {
    const p = window.__pad;
    if (!p.connected) return [null, null, null, null];
    return [
      {
        id: 'Controle de Teste (STANDARD GAMEPAD)',
        index: 0,
        connected: true,
        mapping: 'standard',
        timestamp: performance.now(),
        axes: p.axes.slice(),
        buttons: p.buttons.map((v) => ({ pressed: v > 0.5, touched: v > 0, value: v })),
      },
      null,
      null,
      null,
    ];
  };
};

try {
  for (let i = 0; i < 60 && !lines().some((l) => l.startsWith('ready')); i++) await sleep(200);
  for (let i = 0; i < 100 && !ponteOut.includes('ouvindo'); i++) await sleep(100);
  check('janela de teste e Ponte no ar', lines().some((l) => l.startsWith('ready')) && ponteOut.includes('ouvindo'), ponteOut);

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: false,
    args: [
      '--window-position=-2400,0',
      '--window-size=1300,860',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-audio-output',
      '--lang=en-US',
      `--auto-select-desktop-capture-source=${TITLE}`,
    ],
  });
  const pageOf = async (name, init) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx.addInitScript((p) => localStorage.setItem('alexandrus:ponte-port', String(p)), TEST_PONTE_PORT);
    // site publicado: o Chrome pede "acessar dispositivos na rede local" para falar com a Ponte;
    // aqui a permissão é dada como a pessoa faria clicando em Permitir
    await ctx.grantPermissions(['local-network-access'], { origin: new URL(BASE).origin }).catch((e) => log('sem grantPermissions local-network-access:', e.message.split(/\r?\n/)[0]));
    if (init) await ctx.addInitScript(init);
    await ctx.addInitScript((n) => {
      try {
        localStorage.setItem('alexandrus:name', n);
      } catch {}
    }, name);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => {
      failed++;
      log(`erro na página de ${name}:`, e.message);
    });
    return page;
  };

  /* ---------- anfitrião transmite a janela do "jogo" ---------- */
  const host = await pageOf('Ana');
  await host.goto(`${BASE}/criar`);
  await host.getByLabel('Nome da sala').fill('Remote Play de verdade');
  await host.getByLabel('Seu nome').fill('Ana');
  await host.getByRole('button', { name: 'Criar sala' }).click();
  await host.waitForURL(/\/sala\/[A-Z0-9]{6}$/);
  const roomUrl = host.url();
  await host.getByRole('radio', { name: /PS Remote Play/ }).click();
  await host.getByRole('button', { name: 'Iniciar compartilhamento' }).click();
  await host.waitForSelector('.stage', { timeout: 15000 }).catch(async (e) => {
    await host.screenshot({ path: join(here, 'saida', 'rp-falha-inicio.png') });
    log('notas:', (await host.locator('.note').allInnerTexts()).join(' | '));
    throw e;
  });

  /* ---------- espectador entra ---------- */
  const viewer = await pageOf('Bia', FAKE_PAD);
  await viewer.goto(roomUrl);
  await viewer.waitForFunction(() => {
    const v = document.querySelector('video.stage__video');
    return v && v.videoWidth > 0 && !v.paused;
  }, null, { timeout: 20000 });
  await viewer.waitForTimeout(800);
  check('Remote Play começa desligado: espectador não vê chip', (await viewer.locator('.rp-chip').count()) === 0);

  // desligado: clicar e digitar não chega ao "jogo"
  front();
  await sleep(500);
  const vbox = await viewer.locator('video.stage__video').boundingBox();
  const cx = vbox.x + vbox.width / 2;
  const cy = vbox.y + vbox.height / 2;
  await viewer.mouse.click(cx, cy);
  await viewer.keyboard.press('w');
  await sleep(500);
  check('desligado: nenhum comando chega à janela', !lines().some(remote), lines().slice(-5).join('|'));

  /* ---------- anfitrião liga ---------- */
  await host.mouse.move(400, 400);
  await host.getByRole('button', { name: 'Remote Play' }).click();
  const panel = host.getByRole('dialog', { name: 'Remote Play' });
  await panel.waitFor();
  await host.waitForFunction(() => document.querySelector('#rp-target option[value^="w:"]'), null, { timeout: 8000 }).catch(async (e) => {
    log('painel:', (await panel.innerText()).replace(/\s+/g, ' '));
    throw e;
  });
  const options = await host.locator('#rp-target option').allInnerTexts();
  const mine = options.find((o) => o.startsWith(TITLE));
  check('painel lista a janela do jogo (via Ponte)', !!mine, options.join(' | '));
  const preselected = await host.locator('#rp-target').evaluate((s) => s.selectedOptions[0]?.textContent ?? '');
  log('alvo pré-escolhido:', preselected);
  await host.locator('#rp-target').selectOption({ label: mine });
  check('interruptor desligado por padrão', (await panel.getByRole('switch', { name: 'Deixar quem assiste jogar' }).getAttribute('aria-checked')) === 'false');
  await panel.getByRole('switch', { name: 'Deixar quem assiste jogar' }).click();
  await host.waitForFunction(() => document.querySelector('.rp-chip .rp-chip__text span')?.textContent?.includes('ninguém jogando'), null, { timeout: 5000 }).catch(() => {});
  check('anfitrião vê o chip "Remote Play" ligado', await host.locator('.rp-chip').isVisible());

  await viewer.locator('.rp-chip').waitFor({ timeout: 5000 });
  check('espectador vê o chip "você pode jogar"', (await viewer.locator('.rp-chip').innerText()).includes('você pode jogar'));
  check('espectador vê a dica "Clique na tela para jogar"', await viewer.getByText('Clique na tela para jogar').isVisible());
  await host.screenshot({ path: join(here, 'saida', 'rp-painel.png') });
  await viewer.screenshot({ path: join(here, 'saida', 'rp-dica.png') });

  /* ---------- teclado ---------- */
  front();
  await sleep(500);
  const n0 = lines().length;
  await viewer.mouse.click(cx, cy); // engata (não vira clique)
  check('primeiro clique só engata: "Jogando no PC de Ana"', await viewer.getByText('Jogando no PC de Ana').isVisible());
  await sleep(200);
  check('o clique que engata não chega ao jogo', !lines().slice(n0).some((l) => l.startsWith('md')), lines().slice(n0).join('|'));
  const t0 = Date.now();
  await viewer.keyboard.press('w');
  const gotW = await waitLog((l) => l.slice(n0).includes('kd W'));
  log(`latência tecla → janela: ~${Date.now() - t0} ms (inclui o press do Playwright)`);
  log('anfitrião:', JSON.stringify(await host.evaluate(() => ({ c: window.__rpHost?.counters, v: window.__rpHost?.view() }))));
  await viewer.keyboard.press('Space');
  await viewer.keyboard.press('ArrowUp');
  await viewer.keyboard.down('Shift');
  await viewer.keyboard.press('d');
  await viewer.keyboard.up('Shift');
  await viewer.keyboard.press('Digit1');
  await waitLog((l) => l.slice(n0).includes('ku D1'));
  const kd = lines().slice(n0).filter((l) => l.startsWith('kd')).map((l) => l.slice(3));
  check('teclado: W, Espaço, ↑, Shift+D e 1 chegaram como teclas do Windows', gotW && ['W', 'Space', 'Up', 'ShiftKey', 'D', 'D1'].every((k) => kd.includes(k)), kd.join(','));
  const ku = lines().slice(n0).filter((l) => l.startsWith('ku')).map((l) => l.slice(3));
  check('teclado: todas soltas', ['W', 'Space', 'Up', 'ShiftKey', 'D', 'D1'].every((k) => ku.includes(k)), ku.join(','));

  /* ---------- mouse ---------- */
  const n1 = lines().length;
  await viewer.mouse.move(cx, cy);
  await viewer.mouse.click(cx, cy);
  await viewer.mouse.click(cx, cy, { button: 'right' });
  await viewer.mouse.click(cx, cy, { button: 'middle' });
  await viewer.mouse.wheel(0, 100);
  await waitLog((l) => l.slice(n1).some((x) => x.startsWith('mw')));
  const md = lines().slice(n1).filter((l) => l.startsWith('md'));
  const left = md.find((l) => l.startsWith('md Left'));
  const ready = lines().find((l) => l.startsWith('ready')).split(' ').map(Number);
  const [, , lx, ly] = (left ?? 'md Left -999 -999').split(' ').map(Number);
  // centro do vídeo = centro da janela capturada; em coordenadas do cliente fica no meio na horizontal
  check('clique esquerdo no centro da imagem cai no centro da janela', Math.abs(lx - ready[2] / 2) < 16 && ly > ready[3] * 0.3 && ly < ready[3] * 0.7, `${left} cliente ${ready[2]}x${ready[3]}`);
  check('botões direito e do meio', md.some((l) => l.startsWith('md Right')) && md.some((l) => l.startsWith('md Middle')), md.join('|'));
  check('rolagem do mouse', lines().slice(n1).includes('mw -120'), lines().slice(n1).filter((l) => l.startsWith('mw')).join('|'));
  const mm = lines().slice(n1).filter((l) => l.startsWith('mm'));
  check('movimento do mouse chega', mm.length > 0, String(mm.length));

  await host.waitForFunction(() => [...document.querySelectorAll('.rp-person')].some((li) => li.textContent.includes('Bia') && li.textContent.includes('jogando agora')), null, { timeout: 4000 }).catch(() => {});
  check('anfitrião vê "Bia · jogando agora"', await host.locator('.rp-person', { hasText: 'jogando agora' }).filter({ hasText: 'Bia' }).isVisible());
  check('chip do anfitrião: "Bia jogando"', (await host.locator('.rp-chip').innerText()).includes('Bia jogando'));
  await viewer.screenshot({ path: join(here, 'saida', 'rp-jogando.png') });

  /* ---------- controle ---------- */
  const before = xinput();
  await viewer.evaluate(() => {
    window.__pad.connected = true;
    window.dispatchEvent(new Event('gamepadconnected'));
    window.__pad.buttons[0] = 1; // A
    window.__pad.buttons[12] = 1; // cima
    window.__pad.buttons[7] = 1; // RT
    window.__pad.axes = [1, -1, 0, 0]; // esquerdo para a direita e para cima
  });
  let pad = null;
  for (let i = 0; i < 20 && !pad; i++) {
    await sleep(250);
    pad = xinput().find((s) => !before.some((b) => b.slot === s.slot) && s.buttons === 0x1001 && s.rt === 255 && s.lx === 32767 && s.ly === 32767);
  }
  check('controle do espectador vira Xbox 360 no XInput do anfitrião (A + ↑ + RT + analógico)', !!pad, JSON.stringify(xinput()));
  await viewer.evaluate(() => {
    window.__pad.buttons = Array(17).fill(0);
    window.__pad.axes = [0, 0, 0, 0];
  });
  await sleep(400);
  const rest = xinput().find((s) => s.slot === pad?.slot);
  check('soltou no navegador, soltou no Windows', !!rest && rest.buttons === 0 && rest.lx === 0, JSON.stringify(rest));
  await host.waitForFunction(() => document.querySelector('.rp-person')?.textContent.includes('1 controle'), null, { timeout: 3000 }).catch(() => {});
  check('anfitrião vê o controle conectado do espectador', (await host.locator('.rp-person', { hasText: 'Bia' }).innerText()).includes('1 controle'));
  await viewer.mouse.move(cx, 40);
  await viewer.locator('.rp-chip').click();
  check('espectador vê o próprio controle detectado', await viewer.getByText('Controle de Teste').isVisible());
  await viewer.screenshot({ path: join(here, 'saida', 'rp-painel-espectador.png') });
  await host.screenshot({ path: join(here, 'saida', 'rp-painel-jogando.png') });
  await viewer.keyboard.press('Escape'); // fecha o painel... (o Esc não pode vazar para o jogo se engatado)
  await viewer.locator('[role="dialog"][aria-label="Remote Play"] .aero-close').click().catch(() => {});

  /* ---------- bloquear ---------- */
  await panel.locator('.rp-person', { hasText: 'Bia' }).getByRole('button', { name: 'Bloquear' }).click();
  await viewer.waitForFunction(() => !document.querySelector('.rp-chip')?.textContent.includes('você pode jogar'), null, { timeout: 4000 }).catch(() => {});
  await sleep(300);
  check('controle virtual some ao bloquear', xinput().length === before.length, JSON.stringify(xinput()));
  front();
  await sleep(400);
  const n2 = lines().length;
  await viewer.mouse.click(cx, cy);
  await viewer.keyboard.press('w');
  await sleep(600);
  check('bloqueada: nada chega', !lines().slice(n2).some(remote), lines().slice(n2).join('|'));
  await panel.locator('.rp-person', { hasText: 'Bia' }).getByRole('button', { name: 'Liberar' }).click();
  await viewer.waitForFunction(() => document.querySelector('.rp-chip')?.textContent.includes('você pode jogar') || document.querySelector('.rp-chip')?.textContent.includes('jogando'), null, { timeout: 4000 });

  /* ---------- cortar tudo ---------- */
  front();
  await sleep(400);
  await viewer.mouse.click(cx, cy);
  await viewer.keyboard.down('a'); // segurando quando o anfitrião corta
  await waitLog((l) => l.includes('kd A'));
  await host.getByRole('button', { name: 'Cortar todos os comandos' }).first().click();
  const releasedA = await waitLog((l) => l.lastIndexOf('ku A') > l.lastIndexOf('kd A'));
  check('cortar solta a tecla que estava segurada', releasedA, lines().slice(-4).join('|'));
  await viewer.keyboard.up('a');
  await viewer.waitForFunction(() => !document.querySelector('.rp-chip'), null, { timeout: 4000 }).catch(() => {});
  check('cortado: chip some para o espectador', (await viewer.locator('.rp-chip').count()) === 0);
  check('cortado: interruptor do anfitrião desligado', (await panel.getByRole('switch', { name: 'Deixar quem assiste jogar' }).getAttribute('aria-checked')) === 'false');
  const n3 = lines().length;
  await viewer.mouse.click(cx, cy);
  await viewer.keyboard.press('w');
  await sleep(600);
  check('cortado: nada chega', !lines().slice(n3).some(remote), lines().slice(n3).join('|'));

  await host.screenshot({ path: join(here, 'saida', 'rp-anfitriao.png') });
  await viewer.screenshot({ path: join(here, 'saida', 'rp-espectador.png') });
} catch (e) {
  failed++;
  console.error('[rp-input] erro:', e);
} finally {
  await browser?.close().catch(() => {});
  cleanup();
  log(failed ? `${failed} falha(s)` : 'tudo certo');
  if (failed) console.log('--- Ponte ---\n' + ponteOut);
  process.exit(failed ? 1 : 0);
}
