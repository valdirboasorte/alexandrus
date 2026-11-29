/*
 * Fonte "PS Remote Play", com o Chrome de verdade.
 *   Uma janela de teste chamada "PS Remote Play" faz o papel do app (no
 *   Windows o seletor do navegador mostra a janela pelo título).
 * Confere: o cartão aplica o perfil leve (720p · 30 FPS) e o mais fluido; o
 * teto TOTAL de envio se divide entre dois espectadores e volta quando um sai;
 * a rádio aparece nos menus e não aparece na sala.
 * (O Chrome não informa o título da janela capturada, então o site não tem como
 * conferir se a janela escolhida é mesmo o Remote Play.)
 * O som pela Ponte não é testado aqui (precisaria tocar som nos alto-falantes).
 *
 *   node apps/web/e2e/remoteplay.e2e.mjs
 *
 * Requer o servidor (8790) e o Vite (5173) rodando (ou BASE_URL).
 */
import { chromium } from 'playwright-core';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const log = (...m) => console.log('[remoteplay]', ...m);
let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ` -> ${extra}`}`);
  if (!ok) failed++;
};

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

const sourceHtml = (title) => `<!doctype html><title>${title}</title><body style="margin:0;background:#003791">
  <canvas id=c width=1280 height=720></canvas><script>
  const x=c.getContext('2d');let t=0;(function f(){t++;x.fillStyle='hsl('+(220+(t%30))+',80%,30%)';x.fillRect(0,0,1280,720);x.fillStyle='#fff';x.font='bold 64px sans-serif';x.fillText('${title} '+t,60,360);requestAnimationFrame(f)})();
  </script>`;

/** Abre um Chrome cuja janela-fonte tem o título dado e começa a transmitir como "PS Remote Play". */
async function run(windowTitle, viewers) {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: false,
    args: [
      '--window-position=-2400,0',
      '--window-size=1300,860',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-audio-output',
      '--lang=en-US',
      `--auto-select-desktop-capture-source=${windowTitle} - Google Chrome`,
    ],
  });
  const ctxOf = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference' });
    await ctx.addInitScript(SPY);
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
  // a "janela do Remote Play": contexto próprio = janela própria, em primeiro plano
  const src = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await src.setContent(sourceHtml(windowTitle));

  const host = await ctxOf('Ana');
  await host.goto(`${BASE}/criar`);
  check('rádio aparece nos menus', (await host.locator('.radio-launch, .radio').count()) > 0);
  await host.getByLabel('Nome da sala').fill('Remote Play');
  await host.getByLabel('Seu nome').fill('Ana');
  await host.getByRole('button', { name: 'Criar sala' }).click();
  await host.waitForURL(/\/sala\/[A-Z0-9]{6}$/);
  const roomUrl = host.url();
  await host.waitForTimeout(500);
  check('rádio some dentro da sala', (await host.locator('.radio-launch').count()) === 0 && !(await host.locator('section.radio').isVisible().catch(() => false)));

  await host.getByRole('radio', { name: /PS Remote Play/ }).click();
  const summary = await host.locator('.source-panel__summary-hint').innerText();
  check('cartão aplica o perfil leve (720p · 30 FPS)', /720p/.test(summary) && /30 FPS/.test(summary), summary);
  check('mostra o peso da transmissão', await host.getByRole('radiogroup', { name: 'Peso da transmissão' }).isVisible());
  check('esconde "O que vai passar" (é jogo)', !(await host.getByRole('radiogroup', { name: 'O que vai passar' }).isVisible().catch(() => false)));
  // perfil mais fluido: 6 Mbps por pessoa, 10 Mbps no total (o total é o que manda com 2 pessoas)
  await host.getByRole('radio', { name: 'Mais fluido' }).click();
  check('perfil mais fluido: 60 FPS', /60 FPS/.test(await host.locator('.source-panel__summary-hint').innerText()));
  // som: sem a Ponte neste teste, pelo navegador
  check('som começa em "Som do app (sem instalar)"', (await host.getByRole('radio', { name: 'Som do app (sem instalar)' }).getAttribute('aria-checked')) === 'true');
  check('explica o botão "Compartilhar também o áudio do app"', await host.locator('.note', { hasText: 'Compartilhar também o áudio do app' }).first().isVisible());
  // Ponte escolhida, mas fechada (nesta máquina ela não está aberta): não pode ir mudo
  await host.getByRole('radio', { name: 'Só o Remote Play (Ponte)' }).click();
  check('com a Ponte fechada, avisa que o som vem pelo navegador', await host.getByText('Enquanto a Ponte não estiver aberta, o som vem pelo navegador').isVisible());
  check('e não diz que vai sem som', (await host.locator('.note', { hasText: 'vai sem som' }).count()) === 0);
  await host.getByRole('button', { name: 'Iniciar compartilhamento' }).click();
  await host.waitForSelector('.stage', { timeout: 15000 });

  const pages = [];
  for (let i = 0; i < viewers; i++) {
    const v = await ctxOf(`V${i + 1}`);
    await v.goto(roomUrl);
    await v.waitForFunction(() => window.__pcs?.some((pc) => pc.connectionState === 'connected'), null, { timeout: 20000 });
    pages.push(v);
  }
  await host.waitForTimeout(2500);
  const out = { host, pages, browser };
  return out;
}

try {
  /* ---------------- janela certa, dois espectadores ---------------- */
  const a = await run('PS Remote Play', 2);
  const caps = await a.host.evaluate(() =>
    window.__pcs
      .filter((pc) => pc.connectionState === 'connected')
      .map((pc) => pc.getSenders().find((s) => s.track?.kind === 'video')?.getParameters().encodings?.[0]?.maxBitrate ?? null),
  );
  log('teto por espectador (bps):', JSON.stringify(caps));
  check('teto total de 10 Mbps dividido entre 2 espectadores (5 Mbps cada)', caps.length === 2 && caps.every((b) => b === 5_000_000), JSON.stringify(caps));
  const fps = await a.host.evaluate(() => window.__pcs.filter((pc) => pc.connectionState === 'connected').map((pc) => pc.getSenders().find((s) => s.track?.kind === 'video')?.getParameters().encodings?.[0]?.maxFramerate));
  check('envio limitado a 60 FPS', fps.every((f) => f === 60), JSON.stringify(fps));
  // a automação do Chrome não liga o "áudio do app" no seletor: o som não vem, e o Alexandrus
  // precisa dizer isso (prova de que pediu o som ao navegador em vez de transmitir mudo de propósito)
  check(
    'pediu o som ao navegador e avisa que não veio',
    await a.host
      .locator('.note', { hasText: 'o navegador não entregou o som' })
      .waitFor({ timeout: 4000 })
      .then(() => true, () => false),
  );
  const chip = await a.host.locator('.stage-chip__text').first().innerText();
  log('chip:', chip.replace(/\s+/g, ' '));
  await a.host.mouse.move(300, 300);
  // um espectador sai: o outro passa a poder usar o total
  await a.pages[1].close();
  await a.host.waitForTimeout(2500);
  const caps1 = await a.host.evaluate(() =>
    window.__pcs
      .filter((pc) => pc.connectionState === 'connected')
      .map((pc) => pc.getSenders().find((s) => s.track?.kind === 'video')?.getParameters().encodings?.[0]?.maxBitrate ?? null),
  );
  log('teto com 1 espectador:', JSON.stringify(caps1));
  check('com um espectador só, a parte dele sobe ao teto por pessoa (6 Mbps)', caps1.length === 1 && caps1[0] === 6_000_000, JSON.stringify(caps1));
  await a.host.screenshot({ path: 'apps/web/e2e/saida/remoteplay-anfitriao.png' });
  await a.browser.close();
} catch (e) {
  failed++;
  console.error('[remoteplay] erro:', e);
}
log(failed ? `${failed} falha(s)` : 'tudo certo');
process.exit(failed ? 1 : 0);
