// Installs the built SideDock on Windows, uses it, and uninstalls it. Meant for a
// throwaway machine such as a CI runner: it replaces SideDock's settings.
//   node test/windows-smoke.js [vivaldi|chrome|edge|brave]
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { version } = require('../package.json');

if (!process.env.CI) throw new Error('This replaces your SideDock settings, so it only runs when CI is set.');
const browser = process.argv[2] || 'chrome';
const setup = path.join(__dirname, '..', 'dist', `SideDock-Setup-${version}.exe`);
const dir = path.join(process.env.LOCALAPPDATA, 'Programs', 'SideDock');
const exe = path.join(dir, 'SideDock.exe');
const data = path.join(process.env.APPDATA, 'SideDock');
const startMenu = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const config = () => JSON.parse(fs.readFileSync(path.join(data, 'apps.json'), 'utf8'));
const log = () => fs.readFileSync(path.join(dir, 'sidedock.log'), 'utf8');

async function until(what, fn, seconds = 30) {
  for (let i = 0; i < seconds * 2; i++) {
    try { const v = await fn(); if (v) { console.log('ok  ', what); return v; } } catch {}
    await sleep(500);
  }
  throw new Error(`Timed out: ${what}`);
}

// Run code in the sidebar page through the debugging port.
async function inSidebar(expression) {
  const pages = await (await fetch('http://127.0.0.1:9333/json')).json();
  const ws = new WebSocket(pages.find((p) => p.url.endsWith('sidebar.html')).webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const reply = new Promise((r, j) => {
    ws.onmessage = (m) => r(JSON.parse(m.data));
    ws.onclose = () => j(new Error('the sidebar page closed'));
  });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  const { result } = await reply;
  ws.close();
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}

async function main() {
  execFileSync(setup, ['/S']);
  assert.ok(fs.existsSync(exe) && fs.existsSync(path.join(startMenu, 'SideDock.lnk')));
  console.log('ok   installed');

  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'apps.json'), JSON.stringify({
    version: 4,
    settings: { webBrowser: browser, startAtLogin: false },
    widgets: ['clock', 'weather', 'note', 'todo', 'timer', 'system'].map((type) => ({ id: type === 'weather' ? 'wx' : type, type })),
    groups: [{ id: 'g', name: 'Test', apps: [
      { id: 'inbrowser', type: 'web', name: 'In browser', url: 'https://example.com/' },
      { id: 'inside', type: 'web', name: 'Inside', url: 'https://example.com/', openIn: 'sidedock' },
    ] }],
  }));
  spawn(exe, ['--remote-debugging-port=9333', '--open=inbrowser'], { detached: true, stdio: 'ignore' }).unref();

  await until('Windows layer loads', () => /"win32":true/.test(log()));
  const docked = await until('sidebar docks', () => log().match(/docked (\{.*\})/));
  assert.equal(JSON.parse(docked[1]).granted.width, JSON.parse(docked[1]).widthPx);
  const hwnd = await until(`web app opens in a ${browser} window`, () => (config().browserWindows || {}).inbrowser);

  await inSidebar("sd.invoke('activate', 'inbrowser')");
  await sleep(2500);
  assert.equal(config().browserWindows.inbrowser, hwnd);
  const listed = await inSidebar("sd.invoke('get-state').then((s) => s.groups[0].apps[0].running)");
  assert.equal(listed, 1);
  console.log('ok   clicking again reuses the window');

  await inSidebar("sd.invoke('resize-sidebar', 'end', 300)");
  await until('resizing reserves the new width', () => log().match(/docked \{.*\}/g).some((l) => l.includes('"widthPx":300')));

  await inSidebar("sd.invoke('activate', 'inside')");
  await until('web app opens in its own SideDock window with an icon', () => fs.existsSync(path.join(data, 'icons', 'inside.ico')));

  await inSidebar(`sd.invoke('open-editor', { mode: 'edit', appId: 'inside' }).then(() => sd.invoke('editor-save', {
    kind: 'app', groupId: 'g', iconPng: '', shortcuts: ['startmenu'],
    app: { type: 'web', name: 'Inside', url: 'https://example.com/', openIn: 'sidedock' } }))`);
  // Reported, not required: this depends on an outside service.
  console.log('info weather:', await inSidebar(`sd.invoke('find-place', 'Austin, TX').then((p) => sd.invoke('update-widget', 'wx', p)).then(() => sd.invoke('weather', 'wx')).then(JSON.stringify, String)`));
  console.log('info computer:', await inSidebar("sd.invoke('system-stats').then(JSON.stringify)"));

  const fonts = await inSidebar("sd.invoke('fonts').then((f) => f.length)");
  assert.ok(fonts > 20, `only ${fonts} fonts`);
  console.log('ok   lists', fonts, 'fonts');
  const docks = log().match(/start |docked /g).length;
  await inSidebar("sd.invoke('set-theme', { bg: '#06283d', bg2: '#0b4f5c', accent: '#5fd8e6', edge: 'squiggle', icons: 'tiles' })").catch(() => {}); // the sidebar window is replaced
  await until('a shaped edge replaces the sidebar', async () => (await inSidebar("document.body.classList.contains('shaped') && document.querySelectorAll('.item').length")) >= 2);
  await sleep(1500);
  assert.equal(await inSidebar('window.innerWidth'), 300);
  assert.ok(log().match(/start |docked /g).length > docks, 'the new sidebar did not dock');

  const link = path.join(startMenu, 'Inside.lnk');
  await until('app gets a Start menu entry', () => fs.existsSync(link));
  await inSidebar("sd.invoke('open-editor', { mode: 'appearance' })"); await sleep(3000);
  execFileSync('powershell', ['-Command', `Add-Type -A System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('shot.jpg',[Drawing.Imaging.ImageFormat]::Jpeg)`]);
  for (const l of fs.readFileSync('shot.jpg').toString('base64').match(/.{1,2000}/g)) console.log('SHOT ' + l);
  assert.ok(!/uncaught|failed/i.test(log()), log());

  execFileSync(path.join(dir, 'Uninstall SideDock.exe'), ['/S']);
  await until('uninstall removes the program and app shortcuts', () => !fs.existsSync(exe) && !fs.existsSync(link));
  assert.ok(fs.existsSync(path.join(data, 'apps.json')));
  console.log('ok   uninstall keeps settings');
}

process.exitCode = 1; // until every check has run
main().then(() => { process.exitCode = 0; }).catch((e) => { console.error(e); try { console.error(log()); } catch {} process.exit(1); });
