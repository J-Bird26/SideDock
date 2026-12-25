// Loads and saves SideDock's apps and settings (apps.json in the user data folder).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { cleanTheme } = require('./theme');
const { cleanFields, readWidget } = require('./widgets');

const newId = () => crypto.randomUUID().slice(0, 8);

const DEFAULT_SETTINGS = {
  dock: true,            // reserve a strip on the screen edge (AppBar)
  edge: 'left',
  width: 230,            // sidebar width in screen units (scaled for display DPI)
  startAtLogin: true,
  showOpenWindows: true, // list other open programs at the bottom of the sidebar
  maximizeDesktop: true, // maximize desktop programs into the space beside the sidebar
  keepClear: true,       // move/resize other windows so the sidebar always stays visible
  webBrowser: 'vivaldi', // a key from browsers.js, or 'sidedock'; falls back to SideDock if that browser isn't installed
};

const VERSION = 4;
const MIN_WIDTH = 60;       // icons only
const COMPACT_BELOW = 130;  // narrower than this, the sidebar snaps to icons only
const MAX_WIDTH = 480;

function clampWidth(w) {
  const n = Math.round(Number(w)) || DEFAULT_SETTINGS.width;
  return n < COMPACT_BELOW ? MIN_WIDTH : Math.min(MAX_WIDTH, n);
}

function web(name, url, extra = {}) {
  return { id: newId(), type: 'web', name, url, preload: false, isolated: false, ...extra };
}
function desktop(name, exe, launchPath, extra = {}) {
  return { id: newId(), type: 'desktop', name, exe, path: launchPath || '', args: '', titleMatch: '', ...extra };
}

// What a new user starts with. Web apps in a group share one sign-in session.
function seed() {
  return {
    version: VERSION,
    settings: { ...DEFAULT_SETTINGS, theme: cleanTheme() },
    layout: { mode: 'single', slots: [] },
    arrangements: [],
    widgets: [],
    groups: [
      {
        id: newId(), name: 'Web apps', collapsed: false, apps: [
          web('Gmail', 'https://mail.google.com/'),
          web('Google Calendar', 'https://calendar.google.com/'),
          web('Google Drive', 'https://drive.google.com/'),
        ],
      },
      {
        id: newId(), name: 'Desktop', collapsed: false, apps: [
          desktop('File Explorer', 'explorer.exe', 'C:\\Windows\\explorer.exe'),
        ],
      },
    ],
  };
}

/** Bring saved or exported data from an older SideDock up to date. Returns true if anything changed. */
function migrate(raw) {
  const from = raw.version || 1;
  if (from >= VERSION) return false;
  const apps = raw.groups.flatMap((g) => g.apps);
  // Version 2: SideDock starts with Windows by default.
  if (from < 2) raw.settings.startAtLogin = true;
  // Version 3: web apps open in a browser by default, so extensions work. Apps with their
  // own sign-in stay in SideDock, where that separate sign-in lives.
  if (from < 3) {
    raw.settings.webBrowser = 'vivaldi';
    for (const a of apps) if (a.type === 'web' && a.isolated && !a.openIn) a.openIn = 'sidedock';
  }
  // Version 4: Vivaldi app windows replace Zen windows.
  if (raw.settings.webBrowser === 'zen') raw.settings.webBrowser = 'vivaldi';
  for (const a of apps) if (a.openIn === 'zen') a.openIn = 'default';
  delete raw.zenWindows;
  raw.version = VERSION;
  return true;
}

class Config {
  constructor(dir) {
    this.file = path.join(dir, 'apps.json');
    this.data = null;
    this._saveTimer = null;
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      raw.settings = { ...DEFAULT_SETTINGS, ...(raw.settings || {}) };
      raw.groups = Array.isArray(raw.groups) ? raw.groups : [];
      for (const g of raw.groups) { g.apps = Array.isArray(g.apps) ? g.apps : []; }
      raw.layout = raw.layout && raw.layout.mode ? raw.layout : { mode: 'single', slots: [] };
      raw.layout.slots = Array.isArray(raw.layout.slots) ? raw.layout.slots : [];
      raw.arrangements = Array.isArray(raw.arrangements) ? raw.arrangements : [];
      raw.settings.theme = cleanTheme(raw.settings.theme);
      raw.widgets = (Array.isArray(raw.widgets) ? raw.widgets : []).map(readWidget).filter(Boolean);
      const migrated = migrate(raw);
      this.data = raw;
      this.firstRun = false;
      if (migrated) this.saveNow();
    } catch (e) {
      if (fs.existsSync(this.file)) {
        // Keep a copy of a damaged file rather than silently losing it.
        try { fs.copyFileSync(this.file, this.file + '.broken-' + Date.now()); } catch {}
      }
      this.data = seed();
      this.firstRun = true;
      this.saveNow();
    }
    return this.data;
  }

  save() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow(), 300);
  }

  saveNow() {
    clearTimeout(this._saveTimer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  /** Everything needed to set SideDock up the same way on another computer. */
  exportData() {
    // Which window belongs to which app only means something on this computer.
    const { browserWindows, ...data } = JSON.parse(JSON.stringify(this.data));
    return { sidedockExport: 1, exportedAt: new Date().toISOString(), ...data };
  }

  /** Replace apps, groups, arrangements and settings with an exported file's contents. */
  importData(obj) {
    if (!obj || !Array.isArray(obj.groups)) throw new Error('This file is not a SideDock setup export.');
    const groups = obj.groups.filter((g) => g && g.id && Array.isArray(g.apps)).map((g) => ({
      id: String(g.id), name: String(g.name || 'Group'), collapsed: !!g.collapsed, ownProfile: !!g.ownProfile,
      apps: g.apps.filter((a) => a && a.id && (a.type === 'web' || a.type === 'desktop')),
    }));
    const settings = { ...DEFAULT_SETTINGS, ...(obj.settings || {}) };
    migrate({ version: obj.version, groups, settings });
    // An export from before themes existed keeps this PC's look. Background pictures stay on their own PC.
    settings.theme = settings.theme ? { ...cleanTheme(settings.theme), image: 0 } : this.data.settings.theme;
    this.data.groups = groups;
    this.data.arrangements = Array.isArray(obj.arrangements) ? obj.arrangements : [];
    this.data.layout = obj.layout && obj.layout.mode ? obj.layout : { mode: 'single', slots: [] };
    this.data.settings = settings;
    // A setup from before widgets existed leaves the ones here alone.
    if (Array.isArray(obj.widgets)) this.data.widgets = obj.widgets.map(readWidget).filter(Boolean);
    delete this.data.browserWindows;
    this.saveNow();
  }

  get settings() { return this.data.settings; }
  get groups() { return this.data.groups; }

  allApps() { return this.groups.flatMap((g) => g.apps.map((a) => ({ app: a, group: g }))); }

  findApp(id) {
    for (const g of this.groups) {
      const i = g.apps.findIndex((a) => a.id === id);
      if (i >= 0) return { app: g.apps[i], group: g, index: i };
    }
    return null;
  }

  findGroup(id) { return this.groups.find((g) => g.id === id) || null; }

  addGroup(name) {
    const g = { id: newId(), name: name || 'New group', collapsed: false, apps: [] };
    this.groups.push(g);
    this.save();
    return g;
  }

  addApp(groupId, app) {
    const g = this.findGroup(groupId) || this.groups[0] || this.addGroup('Apps');
    const a = { ...app, id: newId() };
    g.apps.push(a);
    this.save();
    return a;
  }

  updateApp(id, fields, newGroupId) {
    const hit = this.findApp(id);
    if (!hit) return null;
    Object.assign(hit.app, fields);
    if (newGroupId && newGroupId !== hit.group.id) {
      const target = this.findGroup(newGroupId);
      if (target) { hit.group.apps.splice(hit.index, 1); target.apps.push(hit.app); }
    }
    this.save();
    return hit.app;
  }

  removeApp(id) {
    const hit = this.findApp(id);
    if (!hit) return;
    hit.group.apps.splice(hit.index, 1);
    this.save();
  }

  moveApp(id, groupId, index) {
    const hit = this.findApp(id);
    const target = this.findGroup(groupId);
    if (!hit || !target) return;
    hit.group.apps.splice(hit.index, 1);
    let i = typeof index === 'number' ? index : target.apps.length;
    if (target === hit.group && i > hit.index) i -= 1;
    target.apps.splice(Math.max(0, Math.min(i, target.apps.length)), 0, hit.app);
    this.save();
  }

  moveGroup(id, delta) {
    const i = this.groups.findIndex((g) => g.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= this.groups.length) return;
    const [g] = this.groups.splice(i, 1);
    this.groups.splice(j, 0, g);
    this.save();
  }

  findWidget(id) { return this.data.widgets.find((w) => w.id === id) || null; }

  addWidget(type) {
    const w = readWidget({ id: newId(), type });
    this.data.widgets.push(w);
    this.save();
    return w;
  }

  updateWidget(id, fields) {
    const w = this.findWidget(id);
    if (!w) return;
    Object.assign(w, cleanFields(w.type, fields));
    this.save();
  }

  moveWidget(id, delta) {
    const list = this.data.widgets;
    const i = list.findIndex((w) => w.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) return;
    list.splice(j, 0, list.splice(i, 1)[0]);
    this.save();
  }

  removeWidget(id) {
    this.data.widgets = this.data.widgets.filter((w) => w.id !== id);
    this.save();
  }

  removeGroup(id) {
    const i = this.groups.findIndex((g) => g.id === id);
    if (i >= 0 && this.groups[i].apps.length === 0) { this.groups.splice(i, 1); this.save(); }
  }
}

module.exports = { Config, DEFAULT_SETTINGS, MIN_WIDTH, COMPACT_BELOW, MAX_WIDTH, clampWidth, newId };
