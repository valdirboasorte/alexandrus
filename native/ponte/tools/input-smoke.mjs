/*
 * Teste da injeção de comandos da Ponte (Remote Play), sem navegador.
 * Sobe uma Ponte numa porta própria e uma janela de teste que registra o que
 * recebe; liga o Remote Play na janela e confere, no Windows de verdade:
 *   teclado (scancode), mouse absoluto/relativo, botões, rolagem, teclas
 *   bloqueadas (Windows, Alt+Tab, Alt+F4), soltar tudo ao desconectar,
 *   atalho de pânico Ctrl+Shift+F11 e controle virtual Xbox 360 / DualShock 4
 *   (o Xbox é conferido pelo XInput, como um jogo veria).
 *
 *   node native/ponte/tools/input-smoke.mjs
 *
 * ATENÇÃO: a janela de teste vem para a frente e recebe teclas por alguns segundos.
 */
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PONTE_PORT ?? 47699);
const exe = join(here, '..', 'bin', 'AlexandrusPonte.exe');
// caminho só ASCII: o powershell -File estraga acentos (ex.: a pasta do usuário)
const dir = join(here, '..', '.teste');
mkdirSync(dir, { recursive: true });
const logFile = join(dir, 'janela.log');
rmSync(logFile, { force: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ` -> ${extra}`}`);
  if (!ok) failed++;
};
const lines = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean) : []);
const xinput = () => JSON.parse(execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'xinput.ps1')], { encoding: 'utf8' }).trim() || '[]');

const ponte = spawn(exe, ['--port', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
let ponteOut = '';
ponte.stdout.on('data', (d) => (ponteOut += d));
ponte.stderr.on('data', (d) => (ponteOut += d));
const win = spawn('powershell', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'janela-teste.ps1'), logFile], { stdio: 'ignore' });

const cleanup = () => {
  try { win.kill(); } catch {}
  try { ponte.kill(); } catch {}
};
process.on('exit', cleanup);

try {
  for (let i = 0; i < 50 && !lines().some((l) => l.startsWith('ready')); i++) await sleep(200);
  // exe recém-compilado: o antivírus pode atrasar a primeira execução
  for (let i = 0; i < 100 && !ponteOut.includes('ouvindo'); i++) await sleep(100);
  const ready = lines().find((l) => l.startsWith('ready'));
  check('janela de teste abriu', !!ready);
  const [, hwnd, cw, ch] = ready.split(' ').map(Number);

  // origem fora da lista: recusada
  const refused = await new Promise((res) => {
    const w = new WebSocket(`ws://127.0.0.1:${PORT}/input`, { origin: 'https://site-estranho.example' });
    w.on('open', () => { w.close(); res(false); });
    w.on('error', () => res(true));
    w.on('unexpected-response', () => res(true));
  });
  check('origem desconhecida é recusada no /input', refused);

  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/input`, { origin: 'http://localhost:5173' });
  const inbox = [];
  ws.on('message', (d) => inbox.push(JSON.parse(String(d))));
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  const send = (m) => ws.send(JSON.stringify(m));
  const wait = async (pred, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const m = inbox.find(pred);
      if (m) return m;
      await sleep(30);
    }
    return null;
  };

  send({ t: 'hello' });
  const hello = await wait((m) => m.t === 'hello');
  check('hello com input e versão 0.2', hello?.input === true && /^0\.2/.test(hello?.version), JSON.stringify(hello));
  check('driver de controle (ViGEmBus) disponível', hello?.gamepad === true, hello?.gamepadError);
  check('atalho de pânico registrado', hello?.hotkey === 'Ctrl+Shift+F11', String(hello?.hotkey));

  // comandos antes de ligar: descartados
  send({ t: 'k', u: 1, sc: 0x11, e: 0, d: 1 });
  send({ t: 'k', u: 1, sc: 0x11, e: 0, d: 0 });
  await sleep(300);
  check('sem "arm" nada passa', !lines().some((l) => l.startsWith('kd')), lines().join('|'));

  send({ t: 'targets' });
  const targets = await wait((m) => m.t === 'targets');
  const target = targets?.windows.find((w) => w.hwnd === hwnd);
  check('janela de teste aparece nos alvos', !!target, JSON.stringify(targets?.windows.map((w) => w.title)));
  check('monitores listados', (targets?.monitors.length ?? 0) > 0);

  send({ t: 'arm', target: { kind: 'window', hwnd }, padType: 'xbox' });
  const armed = await wait((m) => m.t === 'armed');
  check('Remote Play ligado na janela', armed?.title === 'Alexandrus Teste Remote Play', JSON.stringify(armed));
  writeFileSync(logFile + '.front', '');
  await sleep(600);

  /* ---------- teclado ---------- */
  const key = async (sc, e = 0, hold = 40) => {
    send({ t: 'k', u: 1, sc, e, d: 1 });
    await sleep(hold);
    send({ t: 'k', u: 1, sc, e, d: 0 });
    await sleep(40);
  };
  await key(0x11); // W
  await key(0x1e); // A
  await key(0x39); // espaço
  await key(0x02); // 1
  await key(0x48, 1); // seta para cima (estendida)
  send({ t: 'k', u: 1, sc: 0x2a, e: 0, d: 1 }); // shift segurado
  await key(0x20); // D com shift
  send({ t: 'k', u: 1, sc: 0x2a, e: 0, d: 0 });
  await sleep(300);
  const kd = lines().filter((l) => l.startsWith('kd')).map((l) => l.slice(3));
  check('teclado: W A Espaço 1 ↑ Shift D chegaram', ['W', 'A', 'Space', 'D1', 'Up', 'ShiftKey', 'D'].every((k) => kd.includes(k)), kd.join(','));
  const ku = lines().filter((l) => l.startsWith('ku')).map((l) => l.slice(3));
  check('teclado: todas soltas', ['W', 'A', 'Space', 'D1', 'Up', 'ShiftKey', 'D'].every((k) => ku.includes(k)), ku.join(','));

  // tecla Windows nunca passa (o Ponte nem envia)
  await key(0x5b, 1);
  // Alt+Tab e Alt+F4 descartados (a janela continua aberta e na frente)
  send({ t: 'k', u: 1, sc: 0x38, e: 0, d: 1 });
  await key(0x0f);
  await key(0x3e);
  send({ t: 'k', u: 1, sc: 0x38, e: 0, d: 0 });
  await sleep(400);
  const after = lines();
  check('tecla Windows bloqueada', !after.some((l) => /^k[du] L?Win/.test(l)), after.slice(-6).join('|'));
  check('Alt+Tab e Alt+F4 bloqueados', !after.includes('closed') && !after.some((l) => l === 'kd Tab' || l === 'kd F4'), after.slice(-6).join('|'));

  /* ---------- mouse ---------- */
  const r = target;
  send({ t: 'ma', u: 1, x: 0.5, y: 0.5 });
  await sleep(150);
  send({ t: 'mb', u: 1, b: 0, d: 1 });
  send({ t: 'mb', u: 1, b: 0, d: 0 });
  send({ t: 'mb', u: 1, b: 2, d: 1 });
  send({ t: 'mb', u: 1, b: 2, d: 0 });
  send({ t: 'mb', u: 1, b: 1, d: 1 });
  send({ t: 'mb', u: 1, b: 1, d: 0 });
  await sleep(300);
  const md = lines().filter((l) => l.startsWith('md'));
  const left = md.find((l) => l.startsWith('md Left'));
  // centro do retângulo visível da janela (inclui a barra de título) em coordenadas do cliente
  const expX = Math.round(r.w / 2) - (r.w - cw) / 2;
  const expY = Math.round(r.h / 2) - (r.h - ch - (r.w - cw) / 2);
  const [, , lx, ly] = (left ?? 'md Left -999 -999').split(' ');
  check('mouse absoluto: clique no centro da janela', Math.abs(lx - expX) < 12 && Math.abs(ly - expY) < 40, `${left} esperado ~${expX},${expY}`);
  check('botões esquerdo, direito e do meio', ['Left', 'Right', 'Middle'].every((b) => md.some((l) => l.startsWith(`md ${b}`))), md.join('|'));
  send({ t: 'mw', u: 1, x: 0, y: 120 });
  await sleep(200);
  check('rolagem (para baixo = -120 no Windows)', lines().includes('mw -120'), lines().filter((l) => l.startsWith('mw')).join('|'));
  const beforeRel = lines().filter((l) => l.startsWith('mm')).pop();
  for (let i = 0; i < 5; i++) { send({ t: 'mr', u: 1, x: 20, y: 0 }); await sleep(20); }
  await sleep(200);
  const afterRel = lines().filter((l) => l.startsWith('mm')).pop();
  check('mouse relativo move o ponteiro', !!afterRel && afterRel !== beforeRel && Number(afterRel.split(' ')[1]) > Number(beforeRel?.split(' ')[1] ?? 0), `${beforeRel} -> ${afterRel}`);

  /* ---------- controle virtual ---------- */
  const before = xinput().length;
  send({ t: 'gp', u: 1, i: 0, b: 0x1000 | 0x0001, lt: 255, rt: 0, lx: 32767, ly: 0, rx: 0, ry: -32768 });
  const pads = await wait((m) => m.t === 'pads' && m.items.length === 1, 4000);
  check('controle virtual Xbox 360 ligado', !!pads, JSON.stringify(inbox.filter((m) => m.t === 'pads' || m.t === 'error')));
  await sleep(300);
  send({ t: 'gp', u: 1, i: 0, b: 0x1000 | 0x0001, lt: 255, rt: 0, lx: 32767, ly: 0, rx: 0, ry: -32768 });
  await sleep(150);
  const slots = xinput();
  const pad = slots.find((s) => s.buttons === 0x1001 && s.lt === 255 && s.lx === 32767 && s.ry === -32768);
  check('XInput vê o controle com A + ↑ + LT + analógicos', !!pad && slots.length === before + 1, JSON.stringify(slots));
  await sleep(1300);
  const rest = xinput().find((s) => s.slot === pad?.slot);
  check('sem notícia por 1 s o controle volta ao repouso', rest && rest.buttons === 0 && rest.lx === 0, JSON.stringify(rest));
  send({ t: 'gpx', u: 1, i: 0 });
  await sleep(500);
  check('controle desconectado ao sair', xinput().length === before, JSON.stringify(xinput()));

  // DualShock 4: liga como dispositivo HID (o XInput não o vê, é esperado)
  send({ t: 'arm', target: { kind: 'window', hwnd }, padType: 'ds4' });
  await wait((m) => m.t === 'armed' && inbox.filter((x) => x.t === 'armed').length >= 2);
  inbox.length = 0;
  send({ t: 'gp', u: 2, i: 0, b: 0x1000, lt: 0, rt: 0, lx: 0, ly: 0, rx: 0, ry: 0 });
  const ds4 = await wait((m) => m.t === 'pads' && m.items.some((p) => p.type === 'ds4'), 4000);
  check('controle virtual DualShock 4 ligado', !!ds4, JSON.stringify(inbox));
  send({ t: 'rel', u: 2 });
  await wait((m) => m.t === 'pads' && m.items.length === 0);

  /* ---------- segurança ---------- */
  writeFileSync(logFile + '.front', '');
  await sleep(400);
  // atalho de pânico no teclado "local" (SendInput de outro processo, como uma tecla de verdade)
  send({ t: 'k', u: 1, sc: 0x11, e: 0, d: 1 }); // W segurado pelo espectador
  await sleep(150);
  execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^+{F11}')`]);
  const dis = await wait((m) => m.t === 'disarmed', 3000);
  check('Ctrl+Shift+F11 corta o Remote Play', dis?.reason === 'hotkey', JSON.stringify(inbox.slice(-3)));
  await sleep(200);
  const tail = lines();
  check('ao cortar, a tecla segurada é solta', tail.lastIndexOf('ku W') > tail.lastIndexOf('kd W'), tail.slice(-5).join('|'));
  const n0 = lines().length;
  await key(0x11);
  await sleep(200);
  check('depois de cortado nada passa', !lines().slice(n0).some((l) => l.startsWith('kd')), lines().slice(n0).join('|'));

  // ligar de novo, segurar uma tecla e fechar a conexão: a Ponte solta
  send({ t: 'arm', target: { kind: 'window', hwnd }, padType: 'xbox' });
  await wait((m) => m.t === 'armed' && inbox.filter((x) => x.t === 'armed').length >= 1);
  await sleep(200);
  send({ t: 'k', u: 1, sc: 0x1f, e: 0, d: 1 }); // S
  await sleep(200);
  ws.close();
  await sleep(500);
  const end = lines();
  check('conexão fechada solta as teclas', end.lastIndexOf('ku S') > end.lastIndexOf('kd S') && end.includes('kd S'), end.slice(-4).join('|'));
} catch (e) {
  console.error(e);
  failed++;
} finally {
  cleanup();
  console.log(failed ? `\n${failed} falha(s)` : '\nTudo certo.');
  if (failed) console.log('--- saída da Ponte ---\n' + ponteOut);
  process.exit(failed ? 1 : 0);
}
