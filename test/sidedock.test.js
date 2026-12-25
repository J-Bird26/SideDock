const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Config, clampWidth } = require('../src/config');
const { installedPath, appArgs, pickNewWindow } = require('../src/browsers');
const { iconLinks, siteIcon, pngToIco } = require('../src/icons');
const { readWidget, cleanFields, findPlace, describe } = require('../src/widgets');
const { PRESETS, cleanTheme, deriveTheme, contrast } = require('../src/theme');
const { candidates, lookup, builtInIcon, PACKS, FolderPacks } = require('../src/iconpacks');
const catalog = require('../src/catalog.json');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sidedock-'));
const old = () => ({
  version: 3,
  settings: { webBrowser: 'zen', width: 230 },
  zenWindows: { a: 5 },
  groups: [{ id: 'g', name: 'G', apps: [
    { id: 'a', type: 'web', name: 'A', url: 'https://a.example/', openIn: 'zen' },
    { id: 'b', type: 'web', name: 'B', url: 'https://b.example/', isolated: true, openIn: 'sidedock' },
  ] }],
});

test('a 1.2.0 setup moves from Zen to Vivaldi', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'apps.json'), JSON.stringify(old()));
  const c = new Config(dir);
  c.load();
  assert.equal(c.settings.webBrowser, 'vivaldi');
  assert.equal(c.findApp('a').app.openIn, 'default');
  assert.equal(c.findApp('b').app.openIn, 'sidedock');
  assert.equal(c.data.zenWindows, undefined);
  assert.equal(JSON.parse(fs.readFileSync(c.file)).version, 4);
});

test('importing a 1.2.0 export moves to Vivaldi, and a SideDock choice survives', () => {
  const c = new Config(tmp());
  c.load();
  c.importData(old());
  assert.equal(c.settings.webBrowser, 'vivaldi');
  assert.equal(c.findApp('a').app.openIn, 'default');
  c.importData({ ...old(), settings: { webBrowser: 'sidedock' } });
  assert.equal(c.settings.webBrowser, 'sidedock');
});

test('exports keep icons and leave out window numbers', () => {
  const c = new Config(tmp());
  c.load();
  c.data.browserWindows = { x: 1 };
  c.groups[0].apps[0].customIcon = 'data:image/png;base64,AA==';
  const out = c.exportData();
  assert.equal(out.browserWindows, undefined);
  assert.equal(out.groups[0].apps[0].customIcon, 'data:image/png;base64,AA==');
});

test('width snaps to icons only and stays in range', () => {
  assert.equal(clampWidth(1), 60);
  assert.equal(clampWidth(129), 60);
  assert.equal(clampWidth(130), 130);
  assert.equal(clampWidth(9999), 480);
  assert.equal(clampWidth('junk'), 230);
});

test('finds a browser installed for one user', () => {
  const want = 'C:\\L\\Vivaldi\\Application\\vivaldi.exe';
  assert.equal(installedPath('vivaldi', { LOCALAPPDATA: 'C:\\L', ProgramFiles: 'C:\\P' }, (p) => p === want), want);
  assert.equal(installedPath('vivaldi', { LOCALAPPDATA: 'C:\\L' }, () => false), '');
});

test('app windows use app mode, with a profile only when asked', () => {
  assert.deepEqual(appArgs('https://a/', ''), ['--app=https://a/']);
  assert.deepEqual(appArgs('https://a/', 'SideDock-g'), ['--profile-directory=SideDock-g', '--app=https://a/']);
});

test('matches the new app window, not a tabbed window or one already claimed', () => {
  const w = (hwnd, title, exe = 'vivaldi.exe') => ({ hwnd, title, exe });
  const windows = [w(1, 'Old'), w(2, 'News - Vivaldi'), w(3, 'Taken'), w(4, 'Other', 'chrome.exe'), w(5, 'Inbox (3) - Gmail')];
  const pick = (list, patient) => pickNewWindow('vivaldi', list, new Set([1]), new Set([3]), patient);
  assert.equal(pick(windows, true).hwnd, 5);
  assert.equal(pick(windows.slice(0, 4), true), null);
  assert.equal(pick(windows.slice(0, 4), false).hwnd, 2);
});

test('reads icon links, biggest first', () => {
  const html = `<link rel="stylesheet" href="x.css"><link rel="shortcut icon" href=/small.ico>
    <link href='big.png?a=1&amp;b=2' rel="icon" sizes="192x192"><link rel="mask-icon" href="mask.svg">`;
  assert.deepEqual(iconLinks(html, 'https://a.example/x/'), ['https://a.example/x/big.png?a=1&b=2', 'https://a.example/small.ico', 'https://a.example/favicon.ico']);
});

test('a site that redirects to a sign-in host does not lend that host\'s icon', async () => {
  const asked = [];
  const icon = await siteIcon('https://mail.example/', async (u) => {
    asked.push(u);
    if (u === 'https://mail.example/') return { ok: true, url: 'https://login.example/', headers: new Headers(), text: async () => '<link rel=icon href=/login.png>' };
    return { ok: u.endsWith('favicon.ico'), headers: new Headers({ 'content-type': 'image/x-icon' }), arrayBuffer: async () => new Uint8Array([1, 2]).buffer };
  });
  assert.equal(icon, 'data:image/x-icon;base64,AQI=');
  assert.ok(!asked.some((u) => u.includes('login.png')));
});

test('writes a valid .ico header', () => {
  const ico = pngToIco(Buffer.from([9, 9, 9]), 256);
  assert.deepEqual([ico.readUInt16LE(2), ico.readUInt16LE(4), ico[6], ico.readUInt32LE(14), ico.readUInt32LE(18), ico.length], [1, 1, 0, 3, 22, 25]);
});

test('every catalog entry is usable', () => {
  assert.equal(new Set(catalog.map((c) => c.name)).size, catalog.length);
  for (const c of catalog) assert.ok(c.name && c.category && new URL(c.url).protocol === 'https:');
});

test('widgets are saved, moved, exported and imported', () => {
  const c = new Config(tmp());
  c.load();
  const note = c.addWidget('note');
  const todo = c.addWidget('todo');
  c.updateWidget(note.id, { text: 'hi', type: 'clock', id: 'x' });
  c.updateWidget(todo.id, { items: [{ text: 'a', done: 1 }, { text: '' }, null] });
  c.moveWidget(todo.id, -1);
  const d = new Config(tmp());
  d.load();
  d.importData(c.exportData());
  assert.deepEqual(d.data.widgets, [{ id: todo.id, type: 'todo', items: [{ text: 'a', done: true }] }, { id: note.id, type: 'note', text: 'hi' }]);
  d.importData(old()); // from before widgets
  assert.equal(d.data.widgets.length, 2);
});

test('unknown widgets and fields are dropped', () => {
  assert.equal(readWidget({ id: '1', type: 'constructor' }), null);
  assert.deepEqual(cleanFields('timer', { minutes: 0, endsAt: 'x', text: 'no' }), { minutes: 25, endsAt: 0 });
});

test('a state after the comma picks the right town', async () => {
  const results = [{ name: 'Austin', admin1: 'Minnesota', latitude: 1, longitude: 2 }, { name: 'Austin', admin1: 'Texas', latitude: 3, longitude: 4 }];
  const get = async () => ({ ok: true, json: async () => ({ results }) });
  assert.deepEqual(await findPlace('Austin, TX', get), { place: 'Austin, Texas', lat: 3, lon: 4 });
  assert.equal((await findPlace('Austin', get)).lat, 1);
  assert.equal(await findPlace('Austin, France', get), null);
});

test('weather codes read correctly', () => {
  assert.deepEqual([0, 2, 45, 63, 75, 81, 86, 95].map((c) => describe(c, true)[1]), ['Clear', 'Partly cloudy', 'Fog', 'Rain', 'Snow', 'Rain', 'Snow', 'Thunderstorms']);
});

test('text is readable on any background', () => {
  const steps = ['00', '33', '66', '80', '99', 'cc', 'ff'];
  const themes = [...PRESETS.map((p) => cleanTheme(p)), ...steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => cleanTheme({ bg: `#${r}${g}${b}`, accent: `#${b}${r}${g}` }))))];
  for (const t of themes) {
    const { vars: v } = deriveTheme(t);
    for (const ground of ['--bg', '--hover', '--active', '--tint', '--tint-2']) assert.ok(contrast(v['--text'], v[ground]) >= 4.5, `${t.bg} ${t.accent} ${ground}`);
    assert.ok(contrast(v['--muted'], v['--bg']) >= 4.5, `${t.bg} muted`);
    assert.ok(contrast(v['--accent'], v['--bg']) >= 3, `${t.bg} accent ${t.accent}`);
    assert.ok(contrast(v['--on-accent'], v['--accent']) >= 4.5);
  }
});

test('damaged themes fall back safely', () => {
  assert.deepEqual(cleanTheme({ bg: 'red', size: 99, dim: '', edge: 'x', font: 'A"};{' }), { ...cleanTheme(), size: 18, font: 'A' });
});

test('icon packs recognize apps by address, program and name', () => {
  assert.equal(candidates({ type: 'web', name: 'B Outlook', url: 'https://outlook.office.com/mail/' })[0], 'microsoftoutlook');
  assert.equal(lookup('simple-icons', { type: 'desktop', name: 'Books', exe: 'qbw.exe' }).slug, 'quickbooks');
  assert.equal(lookup('arcticons', { type: 'web', name: 'My shifts', url: 'https://app.joinhomebase.com/' }).slug, 'homebase');
  assert.equal(lookup('simple-icons', { type: 'desktop', name: 'E2 Shop System', exe: 'e2ssado.exe' }), null);
  for (const p of PACKS.slice(1)) for (const name of ['Gmail', 'E2 <Shop> & Co', '🙂']) {
    const icon = builtInIcon(p.id, { type: 'desktop', name, exe: '' }, '#ffffff');
    assert.ok(icon.startsWith('data:image/svg+xml,') && !decodeURIComponent(icon).includes('currentColor'));
  }
});

test('a folder of pictures becomes an icon pack', () => {
  const from = path.join(tmp(), 'Neon');
  fs.mkdirSync(from);
  for (const f of ['Google Drive.png', 'readme.txt']) fs.writeFileSync(path.join(from, f), 'x');
  const packs = new FolderPacks(path.join(tmp(), 'packs'));
  const id = packs.add(from);
  assert.deepEqual(packs.list(), [{ id: 'folder:Neon', name: 'Neon' }]);
  assert.equal(path.basename(packs.file(id, { type: 'web', name: 'Files', url: 'https://drive.google.com/' })), 'Google Drive.png');
  assert.equal(packs.file(id, { type: 'web', name: 'Other', url: 'https://other.example/' }), '');
});
