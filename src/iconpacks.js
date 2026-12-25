// Icon packs: matching sets of app icons, built in or loaded from a folder of pictures.

const fs = require('fs');
const path = require('path');
const { MIME } = require('./icons');
const { contrast } = require('./theme');

const PACKS = [
  { id: 'original', name: 'Original' },
  { id: 'tiles', name: 'Color tiles' },
  { id: 'solid', name: 'Solid' },
  { id: 'lines', name: 'Lines' },
  { id: 'letters', name: 'Letters' },
];

// Sites and programs whose address or file name doesn't say what they are.
const KNOWN = {
  'mail.google.com': 'gmail', 'calendar.google.com': 'google-calendar', 'drive.google.com': 'google-drive', 'chat.google.com': 'google-chat',
  'meet.google.com': 'google-meet', 'keep.google.com': 'google-keep', 'photos.google.com': 'google-photos', 'maps.google.com': 'google-maps',
  'messages.google.com': 'google-messages', 'gemini.google.com': 'google-gemini', 'docs.google.com': 'google-docs', 'music.youtube.com': 'youtube-music',
  'outlook.office.com': 'microsoft-outlook', 'outlook.live.com': 'microsoft-outlook', 'teams.microsoft.com': 'microsoft-teams',
  'onedrive.live.com': 'microsoft-onedrive', 'copilot.microsoft.com': 'microsoft-copilot', 'qbo.intuit.com': 'quickbooks', 'mail.proton.me': 'proton-mail',
  'app.joinhomebase.com': 'homebase', 'web.telegram.org': 'telegram', 'chatgpt.com': 'openai', 'claude.ai': 'claude', 'app.zoom.us': 'zoom',
  'qbw.exe': 'quickbooks', 'explorer.exe': 'files', 'msedge.exe': 'microsoft-edge', 'chrome.exe': 'google-chrome', 'olk.exe': 'microsoft-outlook',
  'outlook.exe': 'microsoft-outlook', 'ms-teams.exe': 'microsoft-teams', 'winword.exe': 'microsoft-word', 'excel.exe': 'microsoft-excel',
};

const key = (s) => String(s).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');

/** What an app might be called in a pack, most certain first. */
function candidates(a) {
  const out = [];
  if (a.type === 'web') {
    let host = '';
    try { host = new URL(a.url).hostname.replace(/^www\./, ''); } catch {}
    if (/^docs\.google\.com$/.test(host)) out.push(a.url.includes('/spreadsheets') ? 'google-sheets' : a.url.includes('/presentation') ? 'google-slides' : 'google-docs');
    const site = host.split('.').slice(-2, -1)[0];
    out.push(KNOWN[host], a.name, /^(google|microsoft|office|live)$/.test(site) ? '' : site);
  } else {
    const exe = (a.exe || '').toLowerCase();
    out.push(KNOWN[exe], a.name, exe.replace(/\.exe$/, ''));
  }
  const first = String(a.name).split(/\s+/)[0];
  if (first.length >= 5 && !/^(google|microsoft)$/i.test(first)) out.push(first);
  return [...new Set(out.filter(Boolean).map(key).filter(Boolean))];
}

const sets = new Map();
function iconSet(name) {
  if (!sets.has(name)) {
    const { icons, aliases = {}, width } = require(`@iconify-json/${name}/icons.json`);
    const index = new Map();
    for (const k of Object.keys(icons)) index.set(key(k), k);
    for (const [k, v] of Object.entries(aliases)) if (icons[v.parent] && !index.has(key(k))) index.set(key(k), v.parent);
    sets.set(name, { icons, index, size: width });
  }
  return sets.get(name);
}

function lookup(name, a) {
  const set = iconSet(name);
  const hit = candidates(a).map((c) => set.index.get(c)).find(Boolean);
  return hit ? { slug: hit, body: set.icons[hit].body, size: set.size } : null;
}

const svg = (size, body) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="64" height="64">${body}</svg>`)}`;

function hue(name) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0) * 47) % 360;
  return h;
}

function initials(name) {
  const words = String(name).match(/[\p{L}\p{N}]+/gu) || ['?'];
  return (words.length > 1 ? [...words[0]][0] + [...words[1]][0] : [...words[0]].slice(0, 2).join('')).toUpperCase();
}

const LETTERS = 'text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-weight="600"';
const letterTile = (name) => svg(24, `<rect width="24" height="24" rx="5.5" fill="hsl(${hue(name)} 50% 38%)"/><text x="12" y="16" font-size="11" fill="#fff" ${LETTERS}>${initials(name)}</text>`);
const letterOutline = (name, color) => svg(24, `<rect x="1.5" y="1.5" width="21" height="21" rx="5" fill="none" stroke="${color}" stroke-width="1.5"/><text x="12" y="15.7" font-size="10" fill="${color}" ${LETTERS}>${initials(name)}</text>`);

let brandColors = null;

// Each pack borrows a missing app from the other before settling for letters.
const find = (a, ...names) => names.reduce((hit, n) => hit || lookup(n, a), null);
const draw = (i, color) => (i.size === 48 ? `<g stroke-width="2.4">${i.body.replace(/\sstroke-width="[^"]*"/g, '')}</g>` : i.body).replaceAll('currentColor', color);

/** An app's icon in a built-in pack, in the theme's text color where the pack is one color. */
function builtInIcon(pack, a, color) {
  if (pack === 'letters') return letterTile(a.name);
  if (pack !== 'tiles') {
    const i = pack === 'lines' ? find(a, 'arcticons', 'simple-icons') : find(a, 'simple-icons', 'arcticons');
    return i ? svg(i.size, draw(i, color)) : letterOutline(a.name, color);
  }
  const i = find(a, 'simple-icons', 'arcticons');
  if (!i) return letterTile(a.name);
  brandColors = brandColors || require('./brand-colors.json');
  const brand = i.size === 24 && brandColors[i.slug] ? `#${brandColors[i.slug]}` : '#4a5160';
  const ink = contrast('#ffffff', brand) >= 2 ? '#ffffff' : '#1c1d21';
  return svg(24, `<rect width="24" height="24" rx="5.5" fill="${brand}"/><g transform="translate(4.8 4.8) scale(${14.4 / i.size})">${draw(i, ink)}</g>`);
}

/** Icon packs the user added: folders of pictures named after apps. */
class FolderPacks {
  constructor(dir) { this.dir = dir; this.cache = new Map(); }

  list() {
    try { return fs.readdirSync(this.dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => ({ id: `folder:${d.name}`, name: d.name })); } catch { return []; }
  }

  /** Copy a folder's pictures in. Returns the new pack's id, or '' if there are none. */
  add(from) {
    const files = fs.readdirSync(from).filter((f) => MIME[path.extname(f).slice(1).toLowerCase()] && fs.statSync(path.join(from, f)).size < 1e6).slice(0, 5000);
    if (!files.length) return '';
    const name = path.basename(from).replace(/[<>:"/\\|?*]/g, ' ').trim() || 'My icons';
    const to = path.join(this.dir, name);
    fs.mkdirSync(to, { recursive: true });
    for (const f of files) fs.copyFileSync(path.join(from, f), path.join(to, f));
    this.cache.clear();
    return `folder:${name}`;
  }

  /** The picture's path for an app, or ''. */
  file(id, a) {
    const pack = this.list().find((p) => p.id === id);
    if (!pack) return '';
    if (!this.cache.has(id)) this.cache.set(id, new Map(fs.readdirSync(path.join(this.dir, pack.name)).map((f) => [key(path.parse(f).name), path.join(this.dir, pack.name, f)])));
    // The app's own name first, since people name these files after their apps.
    return [key(a.name), ...candidates(a)].map((c) => this.cache.get(id).get(c)).find(Boolean) || '';
  }
}

module.exports = { PACKS, candidates, lookup, builtInIcon, FolderPacks };
