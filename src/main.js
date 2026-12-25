// SideDock main process.
// One docked sidebar on the screen edge. Each web app gets its own window, icon and
// taskbar button, opened in a browser's app mode or by SideDock. Desktop programs are brought
// forward and maximized into the space beside the sidebar.

const {
  app, BrowserWindow, WebContentsView, ipcMain, shell, Menu, Tray, nativeImage,
  screen, dialog, session, nativeTheme, clipboard, net, Notification,
} = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const win32 = require('./win32');
const { Config, MIN_WIDTH, COMPACT_BELOW, clampWidth } = require('./config');
const { BROWSERS, installedPath, appArgs, pickNewWindow } = require('./browsers');
const { WIDGETS, systemStats, findPlace, weather } = require('./widgets');
const { PRESETS, EDGES, DEFAULT_THEME, cleanTheme, deriveTheme } = require('./theme');
const { PACKS, builtInIcon, FolderPacks } = require('./iconpacks');
const CATALOG = require('./catalog.json');
const { MIME, siteIcon, imageData, pngToIco } = require('./icons');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

app.setAppUserModelId('SideDock');

// Present as plain Chrome so Google, WhatsApp, etc. treat the panel like a normal browser.
app.userAgentFallback = app.userAgentFallback
  .replace(/\sElectron\/\S+/, '')
  .replace(/\s(sidedock|SideDock)\/\S+/, '');

const ASSETS = path.join(__dirname, '..', 'assets');
const ICON_PNG = path.join(ASSETS, 'icon.png');
const ICON_ICO = path.join(ASSETS, 'icon.ico');
const TOOLBAR_H = 40;
const APPBAR_MSG = 0x8000 + 0x51; // WM_APP + 0x51

const config = new Config(app.getPath('userData'));

// Small log file next to SideDock.exe (or in the data folder when not packaged), for troubleshooting.
const LOG_FILE = app.isPackaged
  ? path.join(path.dirname(process.execPath), 'sidedock.log')
  : path.join(app.getPath('userData'), 'sidedock.log');
function log(...args) {
  const line = `[${new Date().toISOString()}] ` + args.map((a) => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ') + '\n';
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.old');
    fs.appendFileSync(LOG_FILE, line);
  } catch {}
}
process.on('uncaughtException', (e) => log('uncaught', e));

let sidebar = null;
const hosts = new Map(); // web app id -> { win, id }, the window SideDock shows it in
let tray = null;
let editorWin = null;
let quitting = false;
let docked = false;
let redockTimer = null;
let lastDockLog = '';
let grantedRect = null; // physical rect Windows gave the sidebar
const clearAttempts = new Map(); // hwnd -> [timestamps], so we never fight a window that keeps moving back

const views = new Map();     // appId -> WebContentsView
const badges = {};           // appId -> unread count
const liveIcons = {};        // appId -> favicon url
const exeIcons = new Map();  // exe path -> data url
let currentWebId = null;     // last web app shown
let activeId = null;         // highlighted item: app id or 'win:<hwnd>'
let lastDesktop = { appId: null, hwnd: 0 };
let windowsNow = [];         // latest window list
let openWindows = [];        // windows not belonging to pinned apps
let runningCounts = {};
const pendingFocus = new Map(); // appId -> launch time
const pendingPlace = new Map(); // appId -> launch time, for programs launched into a layout pane
let nextPane = 0;
let lastStateJson = '';

// ---------------------------------------------------------------- appearance

const BACKGROUND = path.join(app.getPath('userData'), 'background.jpg');
const folderPacks = new FolderPacks(path.join(app.getPath('userData'), 'iconpacks'));
const packIcons = new Map(); // what an icon depends on -> data: address

function theme() { return config.settings.theme; }

// What pages need to draw the theme. The picture is only for the sidebar.
function themeFor(wc) {
  const t = theme();
  let image = '';
  if (t.image && sidebar && !sidebar.isDestroyed() && wc === sidebar.webContents) {
    try { image = `data:image/jpeg;base64,${fs.readFileSync(BACKGROUND).toString('base64')}`; } catch {}
  }
  return { ...t, ...deriveTheme(t), image };
}

function applyTheme(old) {
  const t = theme();
  nativeTheme.themeSource = deriveTheme(t).dark ? 'dark' : 'light';
  packIcons.clear();
  // Windows fixes whether a window can be see-through when it is made.
  if (old && sidebar && (old.edge === 'straight') !== (t.edge === 'straight')) { undock(); sidebar.destroy(); createSidebar(); }
  for (const win of [sidebar, editorWin, ...liveHosts().map((h) => h.win)]) {
    if (!win || win.isDestroyed()) continue;
    if (win !== sidebar || t.edge === 'straight') win.setBackgroundColor(t.bg);
    win.webContents.send('theme', themeFor(win.webContents));
  }
  pushState(true);
}

function setTheme(fields) {
  const old = theme();
  config.settings.theme = cleanTheme({ ...old, ...fields });
  config.save();
  applyTheme(old);
}

function themedIcon(a, pack = theme().icons) {
  if (pack === 'original') return '';
  const color = deriveTheme(theme()).vars['--text'];
  const k = JSON.stringify([pack, a.type, a.name, a.url, a.exe, color]);
  if (packIcons.has(k)) return packIcons.get(k);
  let icon = '';
  try {
    if (PACKS.some((p) => p.id === pack)) icon = builtInIcon(pack, a, color);
    else {
      const file = folderPacks.file(pack, a);
      if (file) {
        const img = nativeImage.createFromPath(file);
        icon = img.isEmpty()
          ? `data:${MIME[path.extname(file).slice(1).toLowerCase()]};base64,${fs.readFileSync(file).toString('base64')}`
          : img.resize({ height: 64, quality: 'best' }).toDataURL();
      }
    }
  } catch (e) { log('icon pack', pack, a.name, e); }
  packIcons.set(k, icon);
  return icon;
}

// ---------------------------------------------------------------- helpers

function display() { return screen.getPrimaryDisplay(); }

function physicalRect(dipRect) {
  if (process.platform === 'win32' && screen.dipToScreenRect) return screen.dipToScreenRect(null, dipRect);
  return dipRect;
}

function exeName(a) {
  if (a.exe) return a.exe.toLowerCase();
  if (a.path && !a.path.startsWith('shell:')) return path.win32.basename(a.path).toLowerCase();
  return '';
}

function windowsFor(a) {
  const exe = exeName(a);
  if (!exe) return [];
  const t = (a.titleMatch || '').toLowerCase();
  const taken = Object.values(BROWSERS).some((b) => b.exe === exe) ? takenHwnds() : null;
  return windowsNow.filter((w) => {
    if (w.exe !== exe) return false;
    if (taken && taken.has(w.hwnd)) return false;
    if (exe === 'explorer.exe' && w.cls !== 'CabinetWClass') return false;
    if (t && !w.title.toLowerCase().includes(t)) return false;
    return true;
  });
}

// ---------------------------------------------------------------- web apps opened in a browser

// Where a browser is installed (from its own sidebar entry, an open window, or the usual folders).
const browserPaths = new Map(); // key -> { at, value }
function browserPath(key) {
  const hit = browserPaths.get(key);
  if (hit && Date.now() - hit.at < 10000) return hit.value;
  const { exe } = BROWSERS[key];
  const pinned = config.allApps().map(({ app: a }) => a).find((a) => a.type === 'desktop' && exeName(a) === exe && a.path && fs.existsSync(a.path));
  const running = windowsNow.find((w) => w.exe === exe && w.exePath);
  const value = (pinned && pinned.path) || (running && running.exePath) || installedPath(key);
  browserPaths.set(key, { at: Date.now(), value });
  return value;
}

// The browser this web app opens in, or '' when it opens inside SideDock.
function browserFor(a) {
  if (!a || a.type !== 'web' || !win32.available) return '';
  const key = a.openIn && a.openIn !== 'default' ? a.openIn : config.settings.webBrowser;
  return BROWSERS[key] && browserPath(key) ? key : '';
}

// Which browser profile an app signs in with: '' is the browser's normal one.
function profileFor(a, group) {
  if (a.isolated) return `SideDock-${a.id}`;
  return group.ownProfile ? `SideDock-${group.id}` : '';
}

function browserBindings() { return config.data.browserWindows || (config.data.browserWindows = {}); }

function takenHwnds() { return new Set(Object.values(browserBindings()).map(Number)); }

// The browser window that belongs to a web app, if it's open.
function browserWindowFor(a) {
  const b = browserBindings();
  const h = Number(b[a.id] || 0);
  if (!h) return null;
  const key = browserFor(a);
  const w = key && windowsNow.find((x) => x.hwnd === h && x.exe === BROWSERS[key].exe);
  if (w) return w;
  delete b[a.id];
  config.save();
  return null;
}

// Browser windows open one at a time, so each new window is matched to the app that asked for it.
let opening = null;      // { id, key, t, before: Set<hwnd> }
const openQueue = [];    // app ids waiting their turn

function launchInBrowser(a) {
  if ((opening && opening.id === a.id) || openQueue.includes(a.id)) return;
  openQueue.push(a.id);
  openNext();
}

function openNext() {
  while (!opening && openQueue.length) {
    const hit = config.findApp(openQueue.shift());
    const key = hit && browserFor(hit.app);
    if (!key) continue;
    const exe = browserPath(key);
    const before = new Set(win32.listWindows(process.pid).filter((w) => w.exe === BROWSERS[key].exe).map((w) => w.hwnd));
    try {
      const child = spawn(exe, appArgs(hit.app.url, profileFor(hit.app, hit.group)), { detached: true, stdio: 'ignore', cwd: path.dirname(exe) });
      child.on('error', (e) => log('browser launch error', hit.app.name, e));
      child.unref();
      opening = { id: hit.app.id, key, t: Date.now(), before };
      setTimeout(poll, 400);
    } catch (e) {
      dialog.showErrorBox('SideDock', `Couldn't open ${hit.app.name} in ${BROWSERS[key].name}.\n\n${e.message}`);
    }
  }
}

// Bind a newly opened browser window to the web app that asked for it.
function settleBrowser() {
  if (!opening) return;
  const { id, key, t, before } = opening;
  const waited = Date.now() - t;
  const w = pickNewWindow(key, windowsNow, before, takenHwnds(), waited < 6000);
  if (!w && waited < 20000) return;
  opening = null;
  const hit = config.findApp(id);
  if (w && hit) {
    browserBindings()[id] = w.hwnd;
    config.save();
    const i = paneOf(id);
    if (i >= 0) {
      placeHwnd(w.hwnd, paneRects(layout().mode, freeArea().free)[i]);
      try { win32.focusWindow(w.hwnd, false); } catch {}
    } else {
      focusHwnd(w.hwnd, config.settings.maximizeDesktop);
    }
    activeId = id;
  } else if (!w) log('no browser window appeared', key, id);
  openNext();
}

function activateInBrowser(a) {
  const w = browserWindowFor(a);
  if (w) focusHwnd(w.hwnd, config.settings.maximizeDesktop);
  else launchInBrowser(a);
  activeId = a.id;
  pushState();
}

function partitionFor(a, group) {
  return a.isolated ? `persist:app-${a.id}` : `persist:group-${group.id}`;
}

function parseArgs(s) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(s || ''))) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}

// Squirrel-installed apps (Claude, Beeper, Discord...) run from a versioned
// app-x.y.z folder that disappears on update; launch the stable stub instead.
function stableLaunchPath(exePath) {
  const dir = path.win32.dirname(exePath);
  if (/^app-\d/i.test(path.win32.basename(dir))) {
    const stub = path.win32.join(path.win32.dirname(dir), path.win32.basename(exePath));
    if (fs.existsSync(stub)) return stub;
  }
  return exePath;
}

function friendlyName(w) {
  const base = path.win32.basename(w.exePath || w.exe || 'Program').replace(/\.exe$/i, '');
  const parts = w.title.split(/\s[-–—|]\s/).map((s) => s.trim()).filter(Boolean);
  // Prefer the part of the title that names the program ("Beeper | Work" -> "Beeper").
  const named = parts.find((p) => p.toLowerCase().includes(base.toLowerCase()));
  if (named && named.length <= 30) return named;
  const last = parts[parts.length - 1] || '';
  if (last.split(/\s+/).length <= 3 && last.length <= 24) return last;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

function webIconUrl(a) {
  if (a.customIcon) return a.customIcon;
  if (liveIcons[a.id]) return liveIcons[a.id];
  if (a.icon) return a.icon;
  try { return `https://www.google.com/s2/favicons?sz=128&domain_url=${encodeURIComponent(new URL(a.url).origin)}`; } catch { return ''; }
}

function iconForExe(exePath) {
  if (!exePath) return '';
  if (exeIcons.has(exePath)) return exeIcons.get(exePath);
  exeIcons.set(exePath, '');
  app.getFileIcon(exePath, { size: 'normal' })
    .then((img) => { exeIcons.set(exePath, img.toDataURL()); pushState(true); })
    .catch(() => {});
  return '';
}

function iconFor(a, pack) {
  if (a.customIcon) return a.customIcon;
  const themed = themedIcon(a, pack);
  if (themed) return themed;
  if (a.type === 'web') return webIconUrl(a);
  return iconForExe((windowsFor(a)[0] || {}).exePath || (a.path && !a.path.startsWith('shell:') ? a.path : ''));
}

// ---------------------------------------------------------------- state to sidebar

function buildState() {
  const groups = config.groups.map((g) => ({
    id: g.id,
    name: g.name,
    collapsed: !!g.collapsed,
    apps: g.apps.map((a) => {
      return {
        id: a.id,
        type: a.type,
        name: a.name,
        icon: iconFor(a),
        badge: badges[a.id] || 0,
        pane: paneOf(a.id) + 1,
        running: a.type === 'web' ? (browserFor(a) ? (runningCounts[a.id] || 0) : views.has(a.id)) : (runningCounts[a.id] || 0),
      };
    }),
  }));
  return {
    groups,
    settings: { edge: config.settings.edge, showOpenWindows: config.settings.showOpenWindows },
    active: activeId,
    openWindows: config.settings.showOpenWindows
      ? openWindows.map((w) => ({ hwnd: w.hwnd, title: w.title, name: friendlyName(w), icon: iconForExe(w.exePath), minimized: w.minimized, pane: paneOf(`win:${w.hwnd}`) + 1 }))
      : [],
    layout: { mode: layout().mode, panes: LAYOUTS[layout().mode].panes },
    layouts: Object.entries(LAYOUTS).map(([id, l]) => ({ id, name: l.name })),
    widgets: config.data.widgets,
    arrangements: config.data.arrangements.map((a) => ({ id: a.id, name: a.name, mode: a.mode })),
    platformOk: win32.available,
  };
}

function pushState(force) {
  if (!sidebar || sidebar.isDestroyed()) return;
  const state = buildState();
  const json = JSON.stringify(state);
  if (!force && json === lastStateJson) return;
  lastStateJson = json;
  sidebar.webContents.send('state', state);
  updateTrayBadge();
}

// ---------------------------------------------------------------- sidebar + docking

function createSidebar() {
  const d = display();
  const shaped = theme().edge !== 'straight';
  sidebar = new BrowserWindow({
    x: d.workArea.x,
    y: d.workArea.y,
    width: config.settings.width,
    height: d.workArea.height,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    transparent: shaped,
    backgroundColor: shaped ? '#00000000' : theme().bg,
    title: 'SideDock',
    icon: ICON_PNG,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  sidebar.loadFile(path.join(__dirname, 'ui', 'sidebar.html'));
  sidebar.once('ready-to-show', () => { sidebar.showInactive(); dock(); pushState(true); });
  sidebar.on('close', (e) => { if (!quitting) e.preventDefault(); });

  if (process.platform === 'win32') {
    sidebar.hookWindowMessage(APPBAR_MSG, (wParam) => {
      const code = Number(wParam.length >= 8 ? wParam.readBigUInt64LE(0) : wParam.readUInt32LE(0));
      if (code === 1 /* ABN_POSCHANGED */) { clearTimeout(redockTimer); redockTimer = setTimeout(dock, 250); }
    });
    sidebar.on('focus', () => { if (docked) win32.appBarNotify(hwndOf(sidebar), 'activate'); });
  }
}

function hwndOf(win) {
  const buf = win.getNativeWindowHandle();
  return buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
}

function dock() {
  if (!sidebar || sidebar.isDestroyed()) return;
  clearTimeout(redockTimer);
  if (Date.now() - resizedAt < 1000) { redockTimer = setTimeout(dock, 1000); return; } // the edge is being dragged
  const d = display();
  const s = config.settings;
  if (s.dock && win32.available) {
    const hwnd = hwndOf(sidebar);
    if (!docked) { win32.appBarRegister(hwnd, APPBAR_MSG); docked = true; }
    const mon = physicalRect(d.bounds);
    const widthPx = Math.round(s.width * d.scaleFactor);
    const got = win32.appBarSetPos(hwnd, s.edge, mon, widthPx);
    grantedRect = got;
    const info = JSON.stringify({ monitor: mon, widthPx, granted: got, scale: d.scaleFactor });
    if (info !== lastDockLog) { lastDockLog = info; log('docked', info); }
  } else {
    grantedRect = null;
    if (docked) { win32.appBarRemove(hwndOf(sidebar)); docked = false; }
    const wa = d.workArea;
    const x = s.edge === 'right' ? wa.x + wa.width - s.width : wa.x;
    sidebar.setBounds({ x, y: wa.y, width: s.width, height: wa.height });
  }
  // Re-fit web windows and any layout to the new free area.
  if (layout().mode !== 'single') setTimeout(() => arrange(null, { launch: false }), 100);
  else {
    for (const { win } of liveHosts()) if (win.isVisible() && win.isMaximized()) { win.unmaximize(); win.maximize(); }
  }
}

// Dragging the sidebar's inner edge: follow the pointer, then reserve the new strip on release.
let resizedAt = 0;

function previewWidth(w) {
  resizedAt = Date.now();
  const width = clampWidth(w);
  const b = sidebar.getBounds();
  if (b.width === width) return;
  sidebar.setBounds({ x: config.settings.edge === 'right' ? b.x + b.width - width : b.x, y: b.y, width, height: b.height });
}

function setWidth(w) {
  resizedAt = 0;
  const s = config.settings;
  s.width = clampWidth(w);
  if (s.width >= COMPACT_BELOW) s.wideWidth = s.width;
  config.save();
  dock();
  pushState(true);
}

function toggleCompact() {
  setWidth(config.settings.width < COMPACT_BELOW ? config.settings.wideWidth || 230 : MIN_WIDTH);
}

function undock() {
  if (docked && sidebar && !sidebar.isDestroyed()) win32.appBarRemove(hwndOf(sidebar));
  docked = false;
  lastDockLog = '';
}

// ---------------------------------------------------------------- web app windows

// The window for a web app that opens in SideDock: a small toolbar with the page below it.
function hostFor(a) {
  const existing = hosts.get(a.id);
  if (existing && !existing.win.isDestroyed()) return existing;
  const wa = display().workArea;
  const win = new BrowserWindow({
    x: wa.x,
    y: wa.y,
    width: wa.width,
    height: wa.height,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: theme().bg,
    title: a.name,
    icon: ICON_PNG,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.setMenu(null);
  win.on('page-title-updated', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'ui', 'toolbar.html'));
  const host = { win, id: a.id };
  const relayout = () => layoutHost(host);
  win.on('resize', relayout);
  win.on('maximize', relayout);
  win.on('unmaximize', relayout);
  win.on('close', (e) => {
    if (quitting || host.closing) return;
    // Keep the page loaded so notifications still arrive and it reopens instantly.
    e.preventDefault();
    win.hide();
    const L = layout();
    const i = paneOf(a.id);
    if (i >= 0) { L.slots[i] = null; config.save(); }
    if (activeId === a.id) activeId = null;
    pushState(true);
  });
  win.contentView.addChildView(views.get(a.id));
  hosts.set(a.id, host);
  identifyWindow(host, a);
  layoutHost(host);
  return host;
}

function liveHosts() { return [...hosts.values()].filter((h) => !h.win.isDestroyed()); }

function layoutHost(host) {
  const v = views.get(host.id);
  if (host.win.isDestroyed() || !v) return;
  const [w, h] = host.win.getContentSize();
  v.setBounds({ x: 0, y: TOOLBAR_H, width: w, height: Math.max(0, h - TOOLBAR_H) });
}

const icoFile = (id) => path.join(app.getPath('userData'), 'icons', `${id}.ico`);
const openCommandArgs = (id) => `${app.isPackaged ? '' : `"${app.getAppPath()}" `}--open=${id}`;

// Give the window its own taskbar button, and make "Pin to taskbar" reopen this app.
function identifyWindow({ win }, a) {
  win.setTitle(a.name);
  if (process.platform !== 'win32') return;
  win.setAppDetails({
    appId: `SideDock.App.${a.id}`,
    ...(fs.existsSync(icoFile(a.id)) ? { appIconPath: icoFile(a.id), appIconIndex: 0 } : {}),
    relaunchCommand: `"${process.execPath}" ${openCommandArgs(a.id)}`,
    relaunchDisplayName: a.name,
  });
}

function saveIco(id, png) {
  if (!/^data:image\/png;base64,/.test(png || '')) return false;
  fs.mkdirSync(path.dirname(icoFile(id)), { recursive: true });
  fs.writeFileSync(icoFile(id), pngToIco(Buffer.from(png.split(',')[1], 'base64'), 256));
  return true;
}

// Fetch the app's icon and have its toolbar page scale it; 'window-icon' brings back the PNG.
async function sendWindowIcon(host) {
  const hit = config.findApp(host.id);
  if (!hit) return;
  const src = webIconUrl(hit.app);
  if (!src || host.iconSrc === src) return;
  host.iconSrc = src;
  const data = (await imageData(src, fetchUrl)) || builtInIcon('letters', hit.app);
  if (!host.win.isDestroyed()) host.win.webContents.send('window-icon', data);
}

const fetchUrl = (url, opts) => net.fetch(url, opts);

const configuredSessions = new Set();
function prepareSession(partition) {
  const ses = session.fromPartition(partition);
  if (configuredSessions.has(partition)) return ses;
  configuredSessions.add(partition);
  ses.setUserAgent(app.userAgentFallback);
  ses.setPermissionRequestHandler((_wc, permission, cb) => {
    const allowed = ['notifications', 'media', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen',
      'display-capture', 'mediaKeySystem', 'geolocation', 'idle-detection', 'window-management'];
    cb(allowed.includes(permission));
  });
  return ses;
}

function sameSite(a, b) {
  try {
    const base = (h) => h.split('.').slice(-2).join('.');
    return base(new URL(a).hostname) === base(new URL(b).hostname);
  } catch { return false; }
}

function ensureView(a, group) {
  if (views.has(a.id)) return views.get(a.id);
  const partition = partitionFor(a, group);
  prepareSession(partition);
  const view = new WebContentsView({
    webPreferences: { partition, contextIsolation: true, sandbox: true, spellcheck: true },
  });
  view.setBackgroundColor('#ffffff');
  views.set(a.id, view);

  const wc = view.webContents;
  wc.on('page-title-updated', (_e, title) => {
    const m = title.match(/\((\d+)\+?\)/) || title.match(/^(\d+)\s/);
    badges[a.id] = m ? parseInt(m[1], 10) : 0;
    pushState();
    sendToolbar(a.id);
  });
  wc.on('page-favicon-updated', (_e, favs) => {
    const f = (favs || []).find((u) => /^(https?:|data:)/.test(u));
    if (f && liveIcons[a.id] !== f) { liveIcons[a.id] = f; pushState(); const h = hosts.get(a.id); if (h && h.ready) sendWindowIcon(h); }
  });
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 /* aborted */) return;
    const safe = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const html = `<!doctype html><meta charset="utf-8"><body style="font:14px Segoe UI,system-ui;background:#1c1d21;color:#e6e7ea;display:grid;place-items:center;height:100vh;margin:0">
      <div style="text-align:center;max-width:420px"><h2 style="font-weight:600">${safe(a.name)} didn't load</h2>
      <p style="color:#8b8f99">${safe(desc)} — check your internet connection.</p>
      <p><a href="${safe(url || a.url)}" style="color:#7aa2ff">Try again</a></p></div>`;
    wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {});
  });
  wc.on('did-navigate', () => sendToolbar(a.id));
  wc.on('did-navigate-in-page', () => sendToolbar(a.id));
  wc.on('did-start-loading', () => sendToolbar(a.id, true));
  wc.on('did-stop-loading', () => sendToolbar(a.id, false));

  wc.setWindowOpenHandler(({ url, disposition }) => {
    if (!/^https?:/i.test(url)) { shell.openExternal(url).catch(() => {}); return { action: 'deny' }; }
    // Sign-in popups and same-site links stay inside SideDock with the same login.
    if (disposition === 'new-window' || sameSite(url, wc.getURL() || a.url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          backgroundColor: '#ffffff',
          icon: ICON_PNG,
          webPreferences: { partition, contextIsolation: true, sandbox: true, spellcheck: true },
        },
      };
    }
    shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  wc.on('did-create-window', (child) => { attachContextMenu(child.webContents); attachKeys(child.webContents); });

  attachContextMenu(wc);
  attachKeys(wc);
  wc.loadURL(a.url).catch(() => {});
  return view;
}

function attachKeys(wc) {
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    const k = input.key;
    if ((ctrl && k.toLowerCase() === 'r') || k === 'F5') { wc.reload(); e.preventDefault(); }
    else if (input.alt && k === 'ArrowLeft') { if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); e.preventDefault(); }
    else if (input.alt && k === 'ArrowRight') { if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); e.preventDefault(); }
    else if (ctrl && (k === '=' || k === '+')) { wc.setZoomLevel(wc.getZoomLevel() + 0.5); e.preventDefault(); }
    else if (ctrl && k === '-') { wc.setZoomLevel(wc.getZoomLevel() - 0.5); e.preventDefault(); }
    else if (ctrl && k === '0') { wc.setZoomLevel(0); e.preventDefault(); }
    else if (k === 'F12') { wc.toggleDevTools(); e.preventDefault(); }
  });
}

function attachContextMenu(wc) {
  wc.on('context-menu', (_e, p) => {
    const items = [];
    if (p.misspelledWord) {
      for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
      items.push({ label: 'Add to dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
      items.push({ type: 'separator' });
    }
    if (p.linkURL) {
      items.push({ label: 'Open link in browser', click: () => shell.openExternal(p.linkURL) });
      items.push({ label: 'Copy link', click: () => clipboard.writeText(p.linkURL) });
      items.push({ type: 'separator' });
    }
    if (p.mediaType === 'image' && p.srcURL) {
      items.push({ label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) });
      items.push({ label: 'Save image as…', click: () => wc.downloadURL(p.srcURL) });
      items.push({ type: 'separator' });
    }
    if (p.isEditable) {
      items.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'selectAll' });
    } else if (p.selectionText) {
      items.push({ role: 'copy' });
    }
    if (!p.isEditable) {
      if (items.length) items.push({ type: 'separator' });
      items.push({ label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() });
      items.push({ label: 'Reload', click: () => wc.reload() });
    }
    Menu.buildFromTemplate(items).popup();
  });
}

// Single layout: show a web app's window, filling the space beside the sidebar.
function showWebApp(id) {
  const hit = config.findApp(id);
  if (!hit) return;
  ensureView(hit.app, hit.group);
  const w = hostFor(hit.app).win;
  currentWebId = id;
  if (w.isMinimized()) w.restore();
  if (!w.isVisible()) w.show();
  if (!w.isMaximized()) w.maximize();
  w.focus();
  views.get(id).webContents.focus();
  activeId = id;
  pushState();
}

function sendToolbar(id, loading) {
  const host = hosts.get(id);
  const hit = config.findApp(id);
  const v = views.get(id);
  if (!host || host.win.isDestroyed() || !hit || !v) return;
  const wc = v.webContents;
  host.win.webContents.send('toolbar', {
    name: hit.app.name,
    group: hit.group.name,
    url: wc.getURL().startsWith('data:') ? hit.app.url : wc.getURL(),
    canBack: wc.navigationHistory.canGoBack(),
    canForward: wc.navigationHistory.canGoForward(),
    loading: typeof loading === 'boolean' ? loading : wc.isLoading(),
    icon: webIconUrl(hit.app),
  });
}

function closeWebApp(id) {
  const v = views.get(id);
  if (!v) return;
  const host = hosts.get(id);
  if (host && !host.win.isDestroyed()) { host.closing = true; host.win.contentView.removeChildView(v); host.win.close(); }
  hosts.delete(id);
  v.webContents.close();
  views.delete(id);
  delete badges[id];
  if (currentWebId === id) currentWebId = null;
  pushState();
}

// ---------------------------------------------------------------- layouts (side by side, three, quad)

const LAYOUTS = {
  single: { name: 'Single', panes: ['Full'] },
  two: { name: 'Two side by side', panes: ['Left', 'Right'] },
  three: { name: 'Three columns', panes: ['Left', 'Middle', 'Right'] },
  main2: { name: 'One big + two stacked', panes: ['Main', 'Top right', 'Bottom right'] },
  quad: { name: 'Quad (2 × 2)', panes: ['Top left', 'Top right', 'Bottom left', 'Bottom right'] },
};

function layout() { return config.data.layout; }
function paneCount() { return (LAYOUTS[layout().mode] || LAYOUTS.single).panes.length; }

function paneRects(mode, free) {
  const { x, y, width: w, height: h } = free;
  const col = (n) => {
    const out = [];
    for (let k = 0; k < n; k++) {
      const x0 = x + Math.round((w * k) / n);
      const x1 = x + Math.round((w * (k + 1)) / n);
      out.push({ x: x0, y, width: x1 - x0, height: h });
    }
    return out;
  };
  const hw = Math.round(w / 2);
  const hh = Math.round(h / 2);
  switch (mode) {
    case 'two': return col(2);
    case 'three': return col(3);
    case 'quad': return [
      { x, y, width: hw, height: hh },
      { x: x + hw, y, width: w - hw, height: hh },
      { x, y: y + hh, width: hw, height: h - hh },
      { x: x + hw, y: y + hh, width: w - hw, height: h - hh },
    ];
    case 'main2': return [
      { x, y, width: hw, height: h },
      { x: x + hw, y, width: w - hw, height: hh },
      { x: x + hw, y: y + hh, width: w - hw, height: h - hh },
    ];
    default: return [free];
  }
}

function paneOf(id) {
  if (!id) return -1;
  const L = layout();
  if (L.mode === 'single') return -1;
  const n = paneCount();
  for (let i = 0; i < n; i++) if (L.slots[i] === id) return i;
  return -1;
}

function paneStillValid(val) {
  if (!val) return false;
  if (val.startsWith('win:')) return windowsNow.some((w) => w.hwnd === Number(val.slice(4)));
  return !!config.findApp(val);
}

// Choose a pane for something clicked in the sidebar: an empty pane first,
// otherwise the pane you were just working in.
function assignPane(id, pane) {
  const L = layout();
  const n = paneCount();
  let i = typeof pane === 'number' ? pane : paneOf(id);
  if (i < 0) {
    for (let k = 0; k < n; k++) if (!paneStillValid(L.slots[k])) { i = k; break; }
  }
  if (i < 0) { const a = paneOf(activeId); i = a >= 0 ? a : nextPane % n; }
  const existing = paneOf(id);
  if (existing >= 0 && existing !== i) L.slots[existing] = L.slots[i] || null; // swap
  L.slots[i] = id;
  nextPane = i + 1;
  config.save();
  return i;
}

function placeHwnd(hwnd, rect) {
  try { win32.placeWindow(hwnd, rect); } catch (e) { log('place failed', hwnd, e); }
}

function placePane(i, rect, launch = true) {
  const L = layout();
  const id = L.slots[i];
  if (!id) return 0;
  if (id.startsWith('win:')) {
    const h = Number(id.slice(4));
    if (!windowsNow.some((w) => w.hwnd === h)) { L.slots[i] = null; return 0; }
    placeHwnd(h, rect);
    return h;
  }
  const hit = config.findApp(id);
  if (!hit) { L.slots[i] = null; return 0; }
  if (browserFor(hit.app)) {
    const bw = browserWindowFor(hit.app);
    if (!bw) { if (launch) launchInBrowser(hit.app); return 0; }
    placeHwnd(bw.hwnd, rect);
    return bw.hwnd;
  }
  if (hit.app.type === 'web') {
    ensureView(hit.app, hit.group);
    const w = hostFor(hit.app).win;
    if (w.isMinimized()) w.restore();
    if (w.isMaximized()) w.unmaximize();
    if (!w.isVisible()) w.showInactive();
    if (win32.available) placeHwnd(hwndOf(w), rect);
    else w.setBounds(rect);
    return hwndOf(w);
  }
  const wins = windowsFor(hit.app);
  if (!wins.length) { if (launch) launchDesktop(hit.app, { pane: i }); return 0; }
  const w = (lastDesktop.appId === id && wins.find((x) => x.hwnd === lastDesktop.hwnd)) || wins[0];
  placeHwnd(w.hwnd, rect);
  return w.hwnd;
}

// Put every pane's window in place and bring the whole layout forward, focusing `focusId`.
function arrange(focusId, opts = {}) {
  const L = layout();
  if (L.mode === 'single') return;
  const n = paneCount();
  const rects = paneRects(L.mode, freeArea().free);
  let focusHwnd = 0;
  for (let i = 0; i < n; i++) {
    const h = placePane(i, rects[i], opts.launch !== false);
    if (h && L.slots[i] === focusId) focusHwnd = h;
  }
  if (focusHwnd) {
    try { win32.focusWindow(focusHwnd, false); } catch {}
    const host = hosts.get(focusId);
    if (host && !host.win.isDestroyed()) { host.win.focus(); views.get(focusId).webContents.focus(); }
  }
  if (focusId) activeId = focusId;
  config.save();
  pushState(true);
}

function setLayoutMode(mode) {
  if (!LAYOUTS[mode]) return;
  const L = layout();
  const prev = L.mode;
  L.mode = mode;
  if (mode === 'single') {
    config.save();
    if (activeId) activate(activeId);
    pushState(true);
    return;
  }
  // Coming from single: start the layout with whatever was in front.
  if (prev === 'single' && !L.slots.slice(0, paneCount()).some(paneStillValid) && activeId) L.slots[0] = activeId;
  arrange(activeId && paneOf(activeId) >= 0 ? activeId : null);
}

function saveArrangement(name) {
  const L = layout();
  const arr = {
    id: require('crypto').randomUUID().slice(0, 8),
    name: name || LAYOUTS[L.mode].name,
    mode: L.mode,
    slots: L.slots.slice(0, paneCount()).map((v) => (v && !v.startsWith('win:') ? v : null)),
  };
  config.data.arrangements.push(arr);
  config.save();
  pushState(true);
  return arr;
}

function openArrangement(id) {
  const arr = config.data.arrangements.find((a) => a.id === id);
  if (!arr) return;
  const L = layout();
  L.mode = arr.mode;
  L.slots = arr.slots.slice();
  arrange(arr.slots.find(Boolean) || null);
}

// ---------------------------------------------------------------- desktop programs

function launchDesktop(a, opts = {}) {
  const p = a.path || '';
  try {
    if (p.startsWith('shell:')) {
      spawn('explorer.exe', [p], { detached: true, stdio: 'ignore' }).unref();
    } else if (p && fs.existsSync(p)) {
      const child = spawn(p, parseArgs(a.args), { detached: true, stdio: 'ignore', cwd: path.dirname(p) });
      child.on('error', (e) => log('launch error', a.name, e));
      child.unref();
    } else {
      dialog.showMessageBox({
        type: 'info',
        title: 'SideDock',
        message: `SideDock doesn't know where ${a.name} is installed yet.`,
        detail: 'Open it once from the Start menu and SideDock will remember it. Or right-click it in the sidebar, choose Edit, and browse to the program.',
      });
      return;
    }
    if (typeof opts.pane === 'number') pendingPlace.set(a.id, Date.now());
    else pendingFocus.set(a.id, Date.now());
  } catch (e) {
    dialog.showErrorBox('SideDock', `Couldn't start ${a.name}.\n\n${e.message}`);
  }
}

function activateDesktop(a) {
  const wins = windowsFor(a);
  if (!wins.length) { launchDesktop(a); activeId = a.id; pushState(); return; }
  let w = wins[0];
  // Clicking the same program again cycles through its windows.
  if (lastDesktop.appId === a.id && wins.length > 1) {
    const i = wins.findIndex((x) => x.hwnd === lastDesktop.hwnd);
    w = wins[(i + 1) % wins.length];
  }
  focusHwnd(w.hwnd, a.maximize !== false && config.settings.maximizeDesktop);
  lastDesktop = { appId: a.id, hwnd: w.hwnd };
  activeId = a.id;
  pushState();
}

function focusHwnd(hwnd, maximize) {
  const wa = physicalRect(display().workArea);
  try { win32.focusWindow(hwnd, maximize, wa); } catch (e) { log('focus failed', hwnd, e); }
}

function activate(id, opts = {}) {
  const hit = config.findApp(id);
  if (!hit) return;
  if (layout().mode !== 'single' && !opts.full) {
    assignPane(id, opts.pane);
    arrange(id);
    return;
  }
  if (browserFor(hit.app)) activateInBrowser(hit.app);
  else if (hit.app.type === 'web') showWebApp(id);
  else activateDesktop(hit.app);
}

// The screen area beside the sidebar, in physical pixels.
function freeArea() {
  const d = display();
  const mon = physicalRect(d.bounds);
  const wa = physicalRect(d.workArea);
  const bar = grantedRect || (sidebar && !sidebar.isDestroyed() ? physicalRect(sidebar.getBounds()) : null);
  const free = { ...wa };
  if (bar) {
    if (config.settings.edge === 'right') {
      const right = Math.min(free.x + free.width, bar.x);
      free.width = right - free.x;
    } else {
      const left = Math.max(free.x, bar.x + bar.width);
      free.width = free.x + free.width - left;
      free.x = left;
    }
  }
  return { free, mon };
}

function keepWindowsClear() {
  if (!config.settings.keepClear || !win32.available) return;
  if (win32.mouseButtonDown()) return; // don't fight a window being dragged
  const { free, mon } = freeArea();
  const now = Date.now();
  for (const w of windowsNow) {
    if (w.minimized) continue;
    const tries = (clearAttempts.get(w.hwnd) || []).filter((t) => now - t < 30000);
    if (tries.length >= 3) continue; // this window keeps moving back; leave it be
    try {
      if (win32.keepClear(w.hwnd, free, mon, config.settings.edge)) {
        log('moved beside sidebar', w.exe, w.title.slice(0, 40));
        tries.push(now);
        clearAttempts.set(w.hwnd, tries);
        if (tries.length === 3) log('gave up keeping clear', w.exe, w.title.slice(0, 40));
      }
    } catch (e) { log('keep clear failed', w.exe, e); }
  }
  // SideDock's own web panel too, if it has been un-maximized and dragged under the sidebar.
  for (const host of liveHosts()) {
    if (!host.win.isVisible() || host.win.isMinimized()) continue;
    try { win32.keepClear(hwndOf(host.win), free, mon, config.settings.edge); } catch {}
  }
  if (clearAttempts.size > 200) for (const [h, t] of clearAttempts) if (!t.length || now - t[t.length - 1] > 30000) clearAttempts.delete(h);
}

function poll() {
  if (!win32.available) return;
  try {
    windowsNow = win32.listWindows(process.pid);
  } catch (e) {
    log('window scan failed', e);
    return;
  }
  if (!poll.logged) { poll.logged = true; log('first window scan', windowsNow.map((w) => `${w.exe} | ${w.cls} | ${w.title.slice(0, 40)}`)); }
  const claimed = new Set();
  runningCounts = {};
  let changedConfig = false;
  for (const { app: a } of config.allApps()) {
    if (a.type !== 'desktop') continue;
    const wins = windowsFor(a);
    runningCounts[a.id] = wins.length;
    wins.forEach((w) => claimed.add(w.hwnd));
    if (wins.length) {
      // Learn (or refresh) where the program lives so it can be launched later.
      const learned = stableLaunchPath(wins[0].exePath);
      if (learned && (!a.path || (!a.path.startsWith('shell:') && !fs.existsSync(a.path)))) { a.path = learned; changedConfig = true; }
      const placing = pendingPlace.get(a.id);
      if (placing) {
        pendingPlace.delete(a.id);
        const i = paneOf(a.id);
        if (i >= 0 && Date.now() - placing < 30000) {
          const rect = paneRects(layout().mode, freeArea().free)[i];
          placeHwnd(wins[0].hwnd, rect);
          try { win32.focusWindow(wins[0].hwnd, false); } catch {}
        }
      }
      const started = pendingFocus.get(a.id);
      if (started) {
        pendingFocus.delete(a.id);
        if (Date.now() - started < 30000) {
          focusHwnd(wins[0].hwnd, a.maximize !== false && config.settings.maximizeDesktop);
          lastDesktop = { appId: a.id, hwnd: wins[0].hwnd };
        }
      }
    } else {
      if (pendingFocus.has(a.id) && Date.now() - pendingFocus.get(a.id) > 30000) pendingFocus.delete(a.id);
      if (pendingPlace.has(a.id) && Date.now() - pendingPlace.get(a.id) > 30000) pendingPlace.delete(a.id);
    }
  }
  if (changedConfig) config.save();
  settleBrowser();
  for (const { app: a } of config.allApps()) {
    if (!browserFor(a)) continue;
    const bw = browserWindowFor(a);
    runningCounts[a.id] = bw ? 1 : 0;
    if (bw) {
      claimed.add(bw.hwnd);
      const m = bw.title.match(/\((\d+)\+?\)/);
      badges[a.id] = m ? parseInt(m[1], 10) : 0;
    } else badges[a.id] = 0;
  }
  openWindows = windowsNow.filter((w) => !claimed.has(w.hwnd));
  keepWindowsClear();

  // Highlight whatever is in front, like a taskbar would.
  const fg = win32.foregroundWindow();
  const sidebarH = sidebar && !sidebar.isDestroyed() ? hwndOf(sidebar) : 0;
  const fgHost = liveHosts().find((h) => hwndOf(h.win) === fg);
  if (fg && fg !== sidebarH) {
    if (fgHost) activeId = fgHost.id;
    else {
      const webOwner = Object.entries(browserBindings()).find(([, h]) => Number(h) === fg);
      const owner = webOwner ? { app: { id: webOwner[0] } } : config.allApps().find(({ app: a }) => a.type === 'desktop' && windowsFor(a).some((w) => w.hwnd === fg));
      if (owner) { activeId = owner.app.id; lastDesktop = { appId: owner.app.id, hwnd: fg }; }
      else if (openWindows.some((w) => w.hwnd === fg)) activeId = `win:${fg}`;
      else activeId = null;
    }
  }
  pushState();
}

// ---------------------------------------------------------------- menus

function groupSubmenu(onPick) {
  return [
    ...config.groups.map((g) => ({ label: g.name, click: () => onPick(g.id) })),
    { type: 'separator' },
    { label: 'New group…', click: () => openEditor({ mode: 'group', then: 'pick' }, onPick) },
  ];
}

function paneMenuItems(id, open = (opts) => activate(id, opts)) {
  const L = layout();
  if (L.mode === 'single') {
    return [{
      label: 'Show side by side with…',
      submenu: Object.entries(LAYOUTS).filter(([k]) => k !== 'single').map(([k, l]) => ({
        label: l.name,
        click: () => {
          // Keep what was on screen in the first pane and put this one beside it.
          const prev = activeId;
          L.mode = k;
          if (prev && prev !== id && paneStillValid(prev)) { L.slots = [prev]; open({ pane: 1 }); }
          else { L.slots = []; open({ pane: 0 }); }
        },
      })),
    }];
  }
  const panes = LAYOUTS[L.mode].panes;
  const items = [{
    label: 'Put in pane',
    submenu: panes.map((name, i) => ({ label: `${i + 1}  ${name}`, type: 'radio', checked: L.slots[i] === id, click: () => open({ pane: i }) })),
  }];
  if (paneOf(id) >= 0) items.push({ label: 'Take out of layout', click: () => { L.slots[paneOf(id)] = null; config.save(); pushState(true); } });
  items.push({ label: 'Open full size (Shift+click)', click: () => open({ full: true }) });
  return items;
}

function appMenu(id) {
  const hit = config.findApp(id);
  if (!hit) return;
  const a = hit.app;
  const items = [];
  if (a.type === 'web') {
    items.push({ label: 'Open', click: () => activate(id) });
    items.push({ label: 'Reload', enabled: views.has(id) && !browserFor(a), click: () => views.get(id).webContents.reload() });
    items.push({ label: 'Open in browser', click: () => shell.openExternal((views.get(id) && views.get(id).webContents.getURL()) || a.url) });
    items.push({ label: 'Close (free memory)', enabled: views.has(id), click: () => closeWebApp(id) });
  } else {
    const wins = windowsFor(a);
    if (wins.length > 1) {
      items.push({ label: 'Windows', submenu: wins.map((w) => ({ label: w.title.slice(0, 80), click: () => { focusHwnd(w.hwnd, a.maximize !== false && config.settings.maximizeDesktop); lastDesktop = { appId: id, hwnd: w.hwnd }; } })) });
    }
    items.push({ label: wins.length ? 'Open new window' : 'Open', click: () => launchDesktop(a) });
    if (wins.length) items.push({ label: 'Minimize', click: () => wins.forEach((w) => win32.minimizeWindow(w.hwnd)) });
  }
  items.push({ type: 'separator' });
  items.push(...paneMenuItems(id));
  items.push({ type: 'separator' });
  items.push({ label: 'Edit…', click: () => openEditor({ mode: 'edit', appId: id }) });
  items.push({ label: 'Change icon…', click: () => openEditor({ mode: 'edit', appId: id, focus: 'icon' }) });
  items.push({ label: 'Move to group', submenu: groupSubmenu((gid) => { config.moveApp(id, gid); pushState(true); }) });
  items.push({ label: 'Move up', enabled: hit.index > 0, click: () => { config.moveApp(id, hit.group.id, hit.index - 1); pushState(true); } });
  items.push({ label: 'Move down', enabled: hit.index < hit.group.apps.length - 1, click: () => { config.moveApp(id, hit.group.id, hit.index + 2); pushState(true); } });
  if (a.type === 'web') {
    items.push({ type: 'separator' });
    const setOpenIn = (v) => { a.openIn = v; if (browserFor(a)) closeWebApp(id); config.save(); pushState(true); };
    items.push({
      label: 'Open in',
      submenu: [
        { label: `Default (${(BROWSERS[config.settings.webBrowser] || { name: 'SideDock' }).name})`, type: 'radio', checked: !a.openIn || a.openIn === 'default', click: () => setOpenIn('default') },
        { label: 'SideDock', type: 'radio', checked: a.openIn === 'sidedock', click: () => setOpenIn('sidedock') },
        ...Object.entries(BROWSERS).map(([k, b]) => ({ label: b.name, type: 'radio', enabled: !!browserPath(k), checked: a.openIn === k, click: () => setOpenIn(k) })),
      ],
    });
    const shares = browserFor(a) && !hit.group.ownProfile ? `shared with ${BROWSERS[browserFor(a)].name}` : `shared with "${hit.group.name}"`;
    items.push({ label: `Sign-in: ${a.isolated ? 'its own' : shares}`, enabled: false });
    if (browserFor(a) && browserWindowFor(a)) items.push({ label: 'Forget its window (open a new one next time)', click: () => { delete browserBindings()[id]; config.save(); pushState(true); } });
  }
  items.push({ type: 'separator' });
  items.push({
    label: 'Remove from sidebar',
    click: async () => {
      const r = await dialog.showMessageBox(sidebar, { type: 'question', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1, message: `Remove ${a.name} from the sidebar?` });
      if (r.response === 0) { removeAppShortcuts(a); closeWebApp(id); config.removeApp(id); pushState(true); }
    },
  });
  Menu.buildFromTemplate(items).popup({ window: sidebar });
}

function groupMenu(gid) {
  const g = config.findGroup(gid);
  if (!g) return;
  const i = config.groups.indexOf(g);
  Menu.buildFromTemplate([
    { label: 'Add app here…', click: () => openEditor({ mode: 'add', groupId: gid }) },
    { label: 'Rename group…', click: () => openEditor({ mode: 'group', groupId: gid }) },
    { label: 'New group…', click: () => openEditor({ mode: 'group' }) },
    { type: 'separator' },
    { label: 'Move group up', enabled: i > 0, click: () => { config.moveGroup(gid, -1); pushState(true); } },
    { label: 'Move group down', enabled: i < config.groups.length - 1, click: () => { config.moveGroup(gid, 1); pushState(true); } },
    { type: 'separator' },
    {
      label: 'Keep this group\'s browser sign-ins separate',
      type: 'checkbox',
      checked: !!g.ownProfile,
      click: () => {
        g.ownProfile = !g.ownProfile;
        for (const a of g.apps) if (!a.isolated) delete browserBindings()[a.id]; // open windows still have the old sign-in
        config.save();
        pushState(true);
      },
    },
    {
      label: 'Sign out of this group…',
      click: async () => {
        const r = await dialog.showMessageBox(sidebar, { type: 'warning', buttons: ['Sign out', 'Cancel'], defaultId: 1, cancelId: 1, message: `Sign out of every app in "${g.name}"?`, detail: 'This clears saved logins for this group\'s apps that open in SideDock. Apps that open in a browser stay signed in there.' });
        if (r.response !== 0) return;
        for (const a of g.apps) if (a.type === 'web' && !a.isolated) closeWebApp(a.id);
        await session.fromPartition(`persist:group-${g.id}`).clearStorageData();
        pushState(true);
      },
    },
    { label: 'Delete group', enabled: g.apps.length === 0, click: () => { config.removeGroup(gid); pushState(true); } },
  ]).popup({ window: sidebar });
}

function windowMenu(hwnd) {
  const w = windowsNow.find((x) => x.hwnd === hwnd);
  if (!w) return;
  const browser = Object.values(BROWSERS).find((b) => b.exe === w.exe);
  Menu.buildFromTemplate([
    { label: 'Switch to', click: () => focusOpenWindow(hwnd) },
    ...paneMenuItems(`win:${hwnd}`, (opts) => focusOpenWindow(hwnd, opts)),
    { type: 'separator' },
    ...(browser ? [{ label: 'Pin this site as an app…', click: () => openEditor({ mode: 'add', name: w.title.replace(browser.tabTitle, '').slice(0, 60) }) }] : []),
    {
      label: browser ? `Pin ${browser.name} to sidebar` : 'Pin to sidebar',
      submenu: groupSubmenu((gid) => {
        config.addApp(gid, {
          type: 'desktop',
          name: friendlyName(w),
          exe: w.exe,
          path: stableLaunchPath(w.exePath),
          args: '',
          titleMatch: '',
        });
        poll();
        pushState(true);
      }),
    },
    { label: 'Minimize', click: () => win32.minimizeWindow(hwnd) },
    { label: 'Close window', click: () => win32.closeWindow(hwnd) },
  ]).popup({ window: sidebar });
}

function widgetItems() {
  return Object.entries(WIDGETS).map(([type, k]) => ({ label: k.name, click: () => { config.addWidget(type); pushState(true); } }));
}

function widgetMenu(id) {
  const w = config.findWidget(id);
  if (!w) return;
  const i = config.data.widgets.indexOf(w);
  const set = (fields) => { config.updateWidget(id, fields); pushState(true); };
  const items = [];
  if (w.type === 'clock') items.push({ label: '24-hour clock', type: 'checkbox', checked: w.hour24, click: () => set({ hour24: !w.hour24 }) });
  if (w.type === 'weather') {
    items.push({ label: 'Change town…', enabled: w.lat !== null, click: () => set({ place: '', lat: null, lon: null }) });
    for (const [unit, label] of [['fahrenheit', 'Fahrenheit'], ['celsius', 'Celsius']]) items.push({ label, type: 'radio', checked: w.unit === unit, click: () => set({ unit }) });
  }
  if (w.type === 'todo') items.push({ label: 'Clear finished', enabled: w.items.some((x) => x.done), click: () => set({ items: w.items.filter((x) => !x.done) }) });
  if (items.length) items.push({ type: 'separator' });
  items.push(
    { label: 'Move up', enabled: i > 0, click: () => { config.moveWidget(id, -1); pushState(true); } },
    { label: 'Move down', enabled: i < config.data.widgets.length - 1, click: () => { config.moveWidget(id, 1); pushState(true); } },
    { label: 'Add widget', submenu: widgetItems() },
    { type: 'separator' },
    {
      label: 'Remove widget',
      click: async () => {
        if (w.text || (w.items && w.items.length)) {
          const r = await dialog.showMessageBox(sidebar, { type: 'question', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1, message: `Remove this ${WIDGETS[w.type].name.toLowerCase()} and what's in it?` });
          if (r.response !== 0) return;
        }
        config.removeWidget(id);
        pushState(true);
      },
    },
  );
  Menu.buildFromTemplate(items).popup({ window: sidebar });
}

function mainMenu() {
  Menu.buildFromTemplate([
    { label: 'Add app…', click: () => openEditor({ mode: 'add' }) },
    { label: 'Add widget', submenu: widgetItems() },
    { label: 'New group…', click: () => openEditor({ mode: 'group' }) },
    { label: 'Appearance…', click: () => openEditor({ mode: 'appearance' }) },
    { label: 'Settings…', click: () => openEditor({ mode: 'settings' }) },
    { type: 'separator' },
    { label: 'Layout', submenu: Object.entries(LAYOUTS).map(([k, l]) => ({ label: l.name, type: 'radio', checked: layout().mode === k, click: () => setLayoutMode(k) })) },
    { label: 'Save this arrangement…', enabled: layout().mode !== 'single', click: () => openEditor({ mode: 'arrangement' }) },
    { type: 'separator' },
    { label: 'Show last web app', enabled: !!currentWebId, click: () => currentWebId && activate(currentWebId) },
    { label: 'Icons only', type: 'checkbox', checked: config.settings.width < COMPACT_BELOW, click: toggleCompact },
    { label: 'Re-dock sidebar', click: () => { undock(); dock(); } },
    { type: 'separator' },
    { label: 'Export my setup…', click: exportSetup },
    { label: 'Import a setup…', click: importSetup },
    { type: 'separator' },
    { label: `About SideDock ${app.getVersion()}`, click: showAbout },
    { label: 'Quit SideDock', click: () => { quitting = true; app.quit(); } },
  ]).popup({ window: sidebar });
}

async function exportSetup() {
  const r = await dialog.showSaveDialog(sidebar, {
    title: 'Export SideDock setup',
    defaultPath: path.join(app.getPath('documents'), 'SideDock setup.json'),
    filters: [{ name: 'SideDock setup', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePath) return;
  try {
    fs.writeFileSync(r.filePath, JSON.stringify(config.exportData(), null, 2));
    dialog.showMessageBox(sidebar, { type: 'info', message: 'Setup exported.', detail: `Saved to ${r.filePath}.\n\nOn your other computer, open SideDock and choose ⋯ → Import a setup. Sign-ins aren't included, so you'll sign in to each group once there.` });
  } catch (e) { dialog.showErrorBox('SideDock', `Couldn't save the file.\n\n${e.message}`); }
}

async function importSetup() {
  const r = await dialog.showOpenDialog(sidebar, {
    title: 'Import a SideDock setup',
    properties: ['openFile'],
    filters: [{ name: 'SideDock setup', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePaths[0]) return;
  let data;
  try { data = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8')); } catch (e) { dialog.showErrorBox('SideDock', `Couldn't read that file.\n\n${e.message}`); return; }
  const ok = await dialog.showMessageBox(sidebar, {
    type: 'question', buttons: ['Replace my setup', 'Cancel'], defaultId: 1, cancelId: 1,
    message: 'Replace this computer\'s SideDock apps, groups and arrangements with the imported ones?',
    detail: 'Your current setup on this computer will be replaced. Sign-ins are kept for groups that exist in both.',
  });
  if (ok.response !== 0) return;
  try {
    for (const id of [...views.keys()]) closeWebApp(id);
    config.importData(data);
    applyTheme();
    applyLoginItem();
    undock(); dock();
    for (const { app: a, group } of config.allApps()) if (a.type === 'web' && a.preload && !browserFor(a)) ensureView(a, group);
    pushState(true);
  } catch (e) { dialog.showErrorBox('SideDock', e.message); }
}

function showAbout() {
  dialog.showMessageBox(sidebar, {
    type: 'info',
    title: 'SideDock',
    message: `SideDock ${app.getVersion()}`,
    detail: `One sidebar for web apps and Windows programs.\n\nProgram: ${process.execPath}\nSettings: ${config.file}`,
  });
}

// ---------------------------------------------------------------- editor / settings dialog

let editorRequest = null;
let editorCallback = null;

function openEditor(req, cb) {
  editorRequest = req;
  editorCallback = cb || null;
  if (editorWin && !editorWin.isDestroyed()) editorWin.close();
  const heights = { add: 620, edit: 680, group: 220, arrangement: 220, settings: 500, appearance: 740 };
  editorWin = new BrowserWindow({
    width: 460,
    height: heights[req.mode] || 520,
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    alwaysOnTop: true,
    backgroundColor: theme().bg,
    title: 'SideDock',
    icon: ICON_PNG,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  editorWin.setMenu(null);
  editorWin.loadFile(path.join(__dirname, 'ui', 'editor.html'));
  editorWin.once('ready-to-show', () => editorWin.show());
}

ipcMain.handle('editor-init', () => {
  const req = editorRequest || { mode: 'add' };
  const out = {
    mode: req.mode,
    groups: config.groups.map((g) => ({ id: g.id, name: g.name })),
    settings: config.settings,
    browsers: Object.entries(BROWSERS).map(([key, b]) => ({ key, name: b.name, found: !!browserPath(key) })),
    focus: req.focus || '',
    catalog: req.mode === 'add' ? CATALOG : [],
    shortcuts: req.mode === 'add' ? ['startmenu'] : [],
  };
  if (req.mode === 'edit') {
    const hit = config.findApp(req.appId);
    if (hit) { out.app = { ...hit.app }; out.autoIcon = iconFor({ ...hit.app, customIcon: '' }); out.groupId = hit.group.id; out.shortcuts = appShortcuts(hit.app); }
  } else if (req.mode === 'add') {
    out.groupId = req.groupId || (config.groups[0] && config.groups[0].id);
    out.app = { type: 'web', name: String(req.name || ''), url: /^https?:\/\//i.test(req.url) ? req.url : 'https://', preload: false, isolated: false };
  } else if (req.mode === 'arrangement') {
    const arr = req.arrangementId && config.data.arrangements.find((a) => a.id === req.arrangementId);
    const names = layout().slots.slice(0, paneCount()).map((v) => {
      if (!v || v.startsWith('win:')) return null;
      const hit = config.findApp(v);
      return hit ? hit.app.name : null;
    }).filter(Boolean);
    out.arrangement = { name: arr ? arr.name : names.join(' + ') || LAYOUTS[layout().mode].name, rename: !!arr };
  } else if (req.mode === 'group' && req.groupId) {
    const g = config.findGroup(req.groupId);
    out.group = g ? { id: g.id, name: g.name } : null;
  }
  return out;
});

function cleanApp(d) {
  const a = { type: d.type === 'desktop' ? 'desktop' : 'web', name: String(d.name || '').trim() || 'Untitled' };
  a.customIcon = /^data:image\/png;base64,/.test(d.customIcon) && d.customIcon.length < 400000 ? d.customIcon : '';
  if (a.type === 'web') {
    let url = String(d.url || '').trim();
    if (url && !/^[a-z]+:\/\//i.test(url)) url = 'https://' + url;
    a.url = url;
    a.preload = !!d.preload;
    a.isolated = !!d.isolated;
    a.openIn = d.openIn === 'sidedock' || BROWSERS[d.openIn] ? d.openIn : 'default';
  } else {
    a.path = String(d.path || '').trim();
    a.exe = (String(d.exe || '').trim() || (a.path && !a.path.startsWith('shell:') ? path.win32.basename(a.path) : '')).toLowerCase();
    a.args = String(d.args || '');
    a.titleMatch = String(d.titleMatch || '').trim();
    a.maximize = d.maximize !== false;
  }
  return a;
}

ipcMain.handle('editor-save', (_e, payload) => {
  const req = editorRequest || {};
  if (payload.kind === 'settings') {
    const s = config.settings;
    const prev = { ...s };
    s.dock = !!payload.settings.dock;
    s.edge = payload.settings.edge === 'right' ? 'right' : 'left';
    s.width = clampWidth(payload.settings.width);
    if (s.width >= COMPACT_BELOW) s.wideWidth = s.width;
    s.startAtLogin = !!payload.settings.startAtLogin;
    s.showOpenWindows = !!payload.settings.showOpenWindows;
    s.maximizeDesktop = !!payload.settings.maximizeDesktop;
    s.keepClear = !!payload.settings.keepClear;
    const prevBrowser = s.webBrowser;
    s.webBrowser = BROWSERS[payload.settings.webBrowser] ? payload.settings.webBrowser : 'sidedock';
    if (prevBrowser !== s.webBrowser) for (const id of [...views.keys()]) { const h = config.findApp(id); if (h && browserFor(h.app)) closeWebApp(id); }
    config.save();
    applyLoginItem();
    if (prev.dock !== s.dock || prev.edge !== s.edge || prev.width !== s.width) { undock(); dock(); }
  } else if (payload.kind === 'arrangement') {
    const arr = req.arrangementId && config.data.arrangements.find((a) => a.id === req.arrangementId);
    if (arr) { arr.name = payload.name.trim() || arr.name; config.save(); }
    else saveArrangement(payload.name.trim());
  } else if (payload.kind === 'group') {
    if (req.groupId) { const g = config.findGroup(req.groupId); if (g) { g.name = payload.name.trim() || g.name; config.save(); } }
    else {
      const g = config.addGroup(payload.name.trim());
      if (editorCallback) editorCallback(g.id);
    }
  } else if (payload.kind === 'app') {
    let groupId = payload.groupId;
    if (payload.newGroupName) groupId = config.addGroup(payload.newGroupName.trim()).id;
    const a = cleanApp(payload.app);
    let saved;
    if (req.mode === 'edit' && req.appId) {
      const before = config.findApp(req.appId);
      if (before) removeAppShortcuts(before.app); // recreated below under the current name
      if (before && before.app.type === 'web' && (before.app.url !== a.url || !!before.app.isolated !== a.isolated)) { delete browserBindings()[req.appId]; delete liveIcons[req.appId]; }
      const sessionChanged = before && before.app.type === 'web' &&
        (before.app.url !== a.url || !!before.app.isolated !== a.isolated || before.group.id !== groupId);
      const updated = config.updateApp(req.appId, a, groupId);
      if (sessionChanged || browserFor(updated)) closeWebApp(req.appId);
      const host = hosts.get(req.appId);
      if (host) { identifyWindow(host, updated); sendToolbar(req.appId); sendWindowIcon(host); }
      saved = updated;
    } else {
      const created = config.addApp(groupId, a);
      if (created.type === 'web' && created.preload && !browserFor(created)) { const hit = config.findApp(created.id); ensureView(hit.app, hit.group); }
      saved = created;
    }
    if (saved && payload.shortcuts.length) {
      saveIco(saved.id, payload.iconPng);
      for (const where of payload.shortcuts) createAppShortcut(saved, where);
    }
  }
  config.saveNow();
  pushState(true);
  if (editorWin && !editorWin.isDestroyed()) editorWin.close();
  return true;
});

ipcMain.handle('editor-delete', async () => {
  const req = editorRequest || {};
  if (req.mode === 'edit' && req.appId) { const hit = config.findApp(req.appId); if (hit) removeAppShortcuts(hit.app); closeWebApp(req.appId); config.removeApp(req.appId); pushState(true); }
  if (editorWin && !editorWin.isDestroyed()) editorWin.close();
  return true;
});

ipcMain.handle('editor-cancel', () => { if (editorWin && !editorWin.isDestroyed()) editorWin.close(); });

ipcMain.handle('editor-size', (_e, h) => {
  if (editorWin && !editorWin.isDestroyed()) editorWin.setContentSize(460, Math.max(160, Math.min(860, display().workArea.height - 60, Math.ceil(h))));
  editorWin.center();
});

ipcMain.handle('browse-exe', async () => {
  const r = await dialog.showOpenDialog(editorWin, {
    title: 'Choose a program',
    properties: ['openFile'],
    filters: [{ name: 'Programs and shortcuts', extensions: ['exe', 'lnk', 'bat', 'cmd'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  let p = r.filePaths[0];
  if (p.toLowerCase().endsWith('.lnk') && process.platform === 'win32') {
    try { const link = shell.readShortcutLink(p); if (link.target) return { path: link.target, args: link.args || '' }; } catch {}
  }
  return { path: p, args: '' };
});

// Choose an icon: a picture, or the icon of a program. The editor scales it down.
ipcMain.handle('pick-icon', async () => {
  const r = await dialog.showOpenDialog(editorWin, {
    title: 'Choose an icon',
    properties: ['openFile'],
    filters: [{ name: 'Pictures and programs', extensions: [...Object.keys(MIME), 'exe', 'lnk'] }],
  });
  if (r.canceled || !r.filePaths[0]) return '';
  let p = r.filePaths[0];
  let ext = path.extname(p).slice(1).toLowerCase();
  if (ext === 'lnk' && process.platform === 'win32') {
    // A shortcut's own icon may be a separate .ico file.
    try {
      const link = shell.readShortcutLink(p);
      p = [link.icon, link.target].find((f) => f && fs.existsSync(f)) || p;
      ext = path.extname(p).slice(1).toLowerCase();
    } catch {}
  }
  try {
    if (!MIME[ext]) return (await app.getFileIcon(p, { size: 'large' })).toDataURL();
    if (fs.statSync(p).size > 10e6) throw new Error('That picture is over 10 MB. Choose a smaller one.');
    return `data:${MIME[ext]};base64,${fs.readFileSync(p).toString('base64')}`;
  } catch (e) { dialog.showErrorBox('SideDock', `Couldn't use that icon.\n\n${e.message}`); return ''; }
});

// ---- appearance

ipcMain.handle('get-theme', (e) => themeFor(e.sender));
ipcMain.handle('set-theme', (_e, fields) => setTheme(fields));
ipcMain.handle('get-appearance', () => {
  // Show each pack on the user's own apps.
  const sample = config.allApps().map(({ app: a }) => a).filter((a) => !a.customIcon).slice(0, 5);
  const packs = [...PACKS, ...folderPacks.list()].map((p) => ({ ...p, icons: sample.map((a) => iconFor(a, p.id)).filter(Boolean) }));
  return { theme: theme(), presets: PRESETS, edges: EDGES, defaults: DEFAULT_THEME, packs };
});

async function pickPicture() {
  const r = await dialog.showOpenDialog(editorWin, { title: 'Choose a background picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] }] });
  if (r.canceled || !r.filePaths[0]) return '';
  const p = r.filePaths[0];
  if (fs.statSync(p).size > 40e6) { dialog.showErrorBox('SideDock', 'That picture is over 40 MB. Choose a smaller one.'); return ''; }
  return `data:${MIME[path.extname(p).slice(1).toLowerCase()] || 'image/jpeg'};base64,${fs.readFileSync(p).toString('base64')}`;
}
ipcMain.handle('pick-picture', pickPicture);
ipcMain.handle('set-background', (_e, jpeg) => {
  if (!/^data:image\/jpeg;base64,/.test(jpeg || '')) return false;
  fs.writeFileSync(BACKGROUND, Buffer.from(jpeg.split(',')[1], 'base64'));
  setTheme({ image: Date.now() });
  return true;
});

ipcMain.handle('add-icon-pack', async () => {
  const r = await dialog.showOpenDialog(editorWin, { title: 'Choose a folder of icons named after your apps, such as Gmail.png', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return '';
  try {
    const id = folderPacks.add(r.filePaths[0]);
    if (id) setTheme({ icons: id });
    else dialog.showErrorBox('SideDock', 'That folder has no pictures in it. Unzip the icon pack first, then choose the folder that holds the pictures.');
    return id;
  } catch (e) { dialog.showErrorBox('SideDock', `Couldn't add that folder.\n\n${e.message}`); return ''; }
});

// Every font family on this PC. Chromium only lists them in answer to a click, hence the `true`.
ipcMain.handle('fonts', (e) => e.sender.executeJavaScript('queryLocalFonts().then((f) => [...new Set(f.map((x) => x.family))].sort((a, b) => a.localeCompare(b)))', true)
  .catch((err) => { log('font list', err); return []; }));

ipcMain.handle('site-icon', (_e, url) => {
  const u = /^[a-z]+:\/\//i.test(url) ? url : `https://${url}`;
  if (!/^https?:/i.test(u) || !URL.canParse(u)) return '';
  return siteIcon(u, fetchUrl);
});

ipcMain.handle('running-programs', () => {
  // Offer currently open programs as a quick pick in the editor.
  const seen = new Set();
  const out = [];
  for (const w of windowsNow) {
    if (!w.exePath || seen.has(w.exePath)) continue;
    seen.add(w.exePath);
    out.push({ name: friendlyName(w), exe: w.exe, path: stableLaunchPath(w.exePath) });
  }
  return out;
});

ipcMain.handle('create-shortcut', (_e, where) => createShortcut(where));
ipcMain.handle('resize-sidebar', (_e, phase, width) => {
  if (phase === 'toggle') toggleCompact();
  else if (phase === 'end') setWidth(width);
  else previewWidth(width);
});

// ---------------------------------------------------------------- sidebar + toolbar IPC

function focusOpenWindow(hwnd, opts = {}) {
  const id = `win:${hwnd}`;
  if (layout().mode !== 'single' && !opts.full) { assignPane(id, opts.pane); arrange(id); return; }
  focusHwnd(hwnd, config.settings.maximizeDesktop);
  activeId = id;
  pushState();
}

function arrangementMenu(id) {
  const arr = config.data.arrangements.find((a) => a.id === id);
  if (!arr) return;
  Menu.buildFromTemplate([
    { label: 'Open', click: () => openArrangement(id) },
    { label: 'Rename…', click: () => openEditor({ mode: 'arrangement', arrangementId: id }) },
    {
      label: 'Replace with what\'s on screen now',
      enabled: layout().mode !== 'single',
      click: () => {
        arr.mode = layout().mode;
        arr.slots = layout().slots.slice(0, paneCount()).map((v) => (v && !v.startsWith('win:') ? v : null));
        config.save(); pushState(true);
      },
    },
    { type: 'separator' },
    { label: 'Delete', click: () => { config.data.arrangements = config.data.arrangements.filter((a) => a.id !== id); config.save(); pushState(true); } },
  ]).popup({ window: sidebar });
}

ipcMain.handle('activate', (_e, id, opts) => activate(id, opts || {}));
ipcMain.handle('focus-window', (_e, hwnd, opts) => focusOpenWindow(hwnd, opts || {}));
ipcMain.handle('set-layout', (_e, mode) => setLayoutMode(mode));
ipcMain.handle('open-arrangement', (_e, id) => openArrangement(id));
ipcMain.handle('context-arrangement', (_e, id) => arrangementMenu(id));
ipcMain.handle('context-app', (_e, id) => appMenu(id));
ipcMain.handle('context-group', (_e, gid) => groupMenu(gid));
ipcMain.handle('context-window', (_e, hwnd) => windowMenu(hwnd));
ipcMain.handle('main-menu', () => mainMenu());
ipcMain.handle('add-widget-menu', () => Menu.buildFromTemplate(widgetItems()).popup({ window: sidebar }));
ipcMain.handle('context-widget', (_e, id) => widgetMenu(id));
ipcMain.handle('update-widget', (_e, id, fields) => { config.updateWidget(id, fields); pushState(); });
ipcMain.handle('system-stats', () => systemStats());
ipcMain.handle('find-place', (_e, query) => findPlace(query, fetchUrl));
ipcMain.handle('weather', (_e, id) => { const w = config.findWidget(id); return w && w.lat !== null ? weather(w, fetchUrl) : null; });
ipcMain.handle('timer-done', (_e, id) => {
  const w = config.findWidget(id);
  if (!w) return;
  config.updateWidget(id, { endsAt: 0 });
  pushState();
  shell.beep();
  new Notification({ title: 'Time\'s up', body: `Your ${w.minutes}-minute timer finished.`, icon: ICON_PNG }).show();
});
ipcMain.handle('toggle-group', (_e, gid) => { const g = config.findGroup(gid); if (g) { g.collapsed = !g.collapsed; config.save(); pushState(true); } });
ipcMain.handle('move-app', (_e, id, gid, index) => { config.moveApp(id, gid, index); pushState(true); });
ipcMain.handle('open-editor', (_e, req) => openEditor(req || { mode: 'add' }));
ipcMain.handle('get-state', () => buildState());

function hostForSender(sender) {
  return liveHosts().find((h) => h.win.webContents === sender) || null;
}

ipcMain.handle('nav', (e, action) => {
  const host = hostForSender(e.sender);
  const id = host && host.id;
  const v = id && views.get(id);
  if (!v) return;
  const wc = v.webContents;
  const hit = config.findApp(id);
  if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  else if (action === 'reload') wc.reload();
  else if (action === 'stop') wc.stop();
  else if (action === 'home' && hit) wc.loadURL(hit.app.url);
  else if (action === 'external') shell.openExternal(wc.getURL() || (hit && hit.app.url));
  else if (action === 'copy') clipboard.writeText(wc.getURL());
});
ipcMain.handle('toolbar-ready', (e) => {
  const host = hostForSender(e.sender);
  if (!host) return;
  host.ready = true;
  sendToolbar(host.id);
  sendWindowIcon(host);
});
ipcMain.handle('window-icon', (e, png) => {
  const host = hostForSender(e.sender);
  const hit = host && config.findApp(host.id);
  if (!hit || !saveIco(host.id, png)) return;
  host.win.setIcon(nativeImage.createFromDataURL(png));
  identifyWindow(host, hit.app);
});

// ---------------------------------------------------------------- tray, login item, shortcuts

function trayImage() {
  const img = nativeImage.createFromPath(ICON_PNG);
  return img.isEmpty() ? img : img.resize({ width: 16, height: 16 });
}

function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip('SideDock');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show last web app', click: () => currentWebId ? activate(currentWebId) : null },
    { label: 'Settings…', click: () => openEditor({ mode: 'settings' }) },
    { label: 'Re-dock sidebar', click: () => { undock(); dock(); } },
    { type: 'separator' },
    { label: 'Quit SideDock', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', () => { if (sidebar) sidebar.showInactive(); });
}

function updateTrayBadge() {
  if (!tray) return;
  const total = Object.values(badges).reduce((n, c) => n + (c || 0), 0);
  tray.setToolTip(total ? `SideDock — ${total} unread` : 'SideDock');
}

function applyLoginItem() {
  if (process.platform !== 'win32') return;
  app.setLoginItemSettings({ openAtLogin: !!config.settings.startAtLogin, path: process.execPath });
}

function shortcutDir(where) {
  return where === 'desktop'
    ? app.getPath('desktop')
    : path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
}

const shortcutFile = (name) => `${name.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim() || 'App'}.lnk`;

function ownsShortcut(file, id) {
  try { return shell.readShortcutLink(file).args.includes(`--open=${id}`); } catch { return false; }
}

// Put a pinned app in the Start menu or on the desktop. Opening it goes through
// SideDock, so it brings the app's existing window forward instead of making another.
function createAppShortcut(a, where) {
  if (process.platform !== 'win32') return false;
  try {
    const file = path.join(shortcutDir(where), shortcutFile(a.name));
    if (fs.existsSync(file) && !ownsShortcut(file, a.id)) return false; // never replace a shortcut SideDock didn't make
    return shell.writeShortcutLink(file, 'create', {
      target: process.execPath,
      args: openCommandArgs(a.id),
      icon: fs.existsSync(icoFile(a.id)) ? icoFile(a.id) : fs.existsSync(ICON_ICO) ? ICON_ICO : process.execPath,
      iconIndex: 0,
      description: a.name,
      appUserModelId: `SideDock.App.${a.id}`,
    });
  } catch (e) { log('app shortcut failed', a.name, e); return false; }
}

function appShortcuts(a) {
  if (process.platform !== 'win32') return [];
  return ['startmenu', 'desktop'].filter((where) => ownsShortcut(path.join(shortcutDir(where), shortcutFile(a.name)), a.id));
}

function removeAppShortcuts(a) {
  for (const where of appShortcuts(a)) try { fs.unlinkSync(path.join(shortcutDir(where), shortcutFile(a.name))); } catch {}
}

function createShortcut(where) {
  if (process.platform !== 'win32') return false;
  try {
    return shell.writeShortcutLink(path.join(shortcutDir(where), 'SideDock.lnk'), 'create', {
      target: process.execPath,
      icon: fs.existsSync(ICON_ICO) ? ICON_ICO : process.execPath,
      iconIndex: 0,
      description: 'SideDock — one sidebar for web apps and programs',
      appUserModelId: 'SideDock',
    });
  } catch { return false; }
}

// ---------------------------------------------------------------- lifecycle

// The app id in "SideDock.exe --open=<id>", which is what app shortcuts run.
function requestedApp(argv) {
  const arg = argv.find((x) => x.startsWith('--open='));
  return arg ? arg.slice('--open='.length) : '';
}

app.on('second-instance', (_e, argv) => {
  if (sidebar && !sidebar.isDestroyed()) sidebar.showInactive();
  const id = requestedApp(argv);
  if (id) { activate(id); return; }
  if (currentWebId) activate(currentWebId);
});

app.whenReady().then(() => {
  config.load();
  log('start', { version: app.getVersion(), electron: process.versions.electron, win32: win32.available, firstRun: config.firstRun });
  if (win32.loadError) log('win32 load error', win32.loadError);
  if (process.argv.includes('--remove-shortcuts')) { // run by the uninstaller
    for (const { app: a } of config.allApps()) removeAppShortcuts(a);
    app.exit(0);
    return;
  }
  applyLoginItem();
  // Windows only shows notifications from an app whose Start menu shortcut carries its id.
  if (process.platform === 'win32' && app.isPackaged && fs.existsSync(path.join(shortcutDir('startmenu'), 'SideDock.lnk'))) createShortcut('startmenu');
  createSidebar();
  applyTheme();
  createTray();

  // Load chat and mail apps in the background so their notifications arrive.
  for (const { app: a, group } of config.allApps()) if (a.type === 'web' && a.preload && !browserFor(a)) ensureView(a, group);

  screen.on('display-metrics-changed', () => setTimeout(dock, 200));
  screen.on('display-added', () => setTimeout(dock, 500));
  screen.on('display-removed', () => setTimeout(dock, 500));

  setInterval(poll, 1000);
  setTimeout(() => { poll(); const id = requestedApp(process.argv); if (id) activate(id); }, 300);
});

app.on('before-quit', () => { quitting = true; undock(); config.saveNow(); });
app.on('window-all-closed', () => { if (quitting) app.quit(); });
process.on('exit', () => { try { undock(); } catch {} });
