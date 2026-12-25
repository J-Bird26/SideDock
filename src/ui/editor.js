/* global sd, toPng, startAppearance, resetAppearance */
const $ = (id) => document.getElementById(id);
let init = null;
let type = 'web';
let customIcon = ''; // PNG data: address, or '' for the app's own icon

function show(id, on) { $(id).hidden = !on; fit(); }

let fitTimer = null;
function fit() {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(() => sd.invoke('editor-size', $('form').getBoundingClientRect().height + 4), 0);
}

function setType(t) {
  type = t;
  for (const b of $('typeSeg').querySelectorAll('button')) b.classList.toggle('on', b.dataset.type === t);
  show('webFields', t === 'web');
  show('deskFields', t === 'desktop');
  show('sessionHint', t === 'web');
  show('iconSite', t === 'web');
  show('catalogWrap', t === 'web' && init.mode === 'add');
  drawIcon();
  if (t === 'desktop') loadRunning();
}

async function loadRunning() {
  const sel = $('running');
  if (sel.dataset.loaded) return;
  sel.dataset.loaded = '1';
  const progs = await sd.invoke('running-programs');
  for (const p of progs) {
    const o = document.createElement('option');
    o.value = JSON.stringify(p);
    o.textContent = `${p.name} — ${p.exe}`;
    sel.appendChild(o);
  }
}

// ---- icon

function autoIcon() {
  if (init.mode === 'edit' && (type === 'desktop' || $('url').value === init.app.url)) return init.autoIcon;
  return type === 'web' && picked ? favicon(picked.url) : '';
}

function favicon(url) { return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(new URL(url).origin)}`; }

function drawIcon() {
  const letter = ($('name').value.trim() || '?').charAt(0).toUpperCase();
  const src = customIcon || autoIcon();
  $('iconBox').textContent = src ? '' : letter;
  if (!src) return;
  const img = new Image();
  img.alt = '';
  img.onerror = () => { $('iconBox').textContent = letter; };
  img.src = src;
  $('iconBox').appendChild(img);
}

function iconMessage(text) { $('iconMsg').textContent = text; show('iconMsg', !!text); }

async function useIcon(src, failed) {
  const png = src ? await toPng(src, 128) : '';
  iconMessage(png ? '' : failed);
  if (!png) return;
  customIcon = png;
  drawIcon();
}

// An emoji as is, or letters on a colored tile.
function textIcon(text) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const letters = /^[\p{L}\p{N}]+$/u.test(text);
  if (letters) {
    text = [...text].slice(0, 2).join('');
    let hue = 0;
    for (const ch of text) hue = (hue * 31 + ch.codePointAt(0) * 47) % 360;
    g.fillStyle = `hsl(${hue} 55% 42%)`;
    g.beginPath(); g.roundRect(0, 0, 128, 128, 28); g.fill();
    g.fillStyle = '#fff';
  } else text = [...new Intl.Segmenter().segment(text)][0].segment;
  g.font = letters ? `600 ${text.length > 1 ? 62 : 80}px "Segoe UI", system-ui, sans-serif` : '100px "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
  g.textAlign = 'center';
  const m = g.measureText(text);
  g.fillText(text, 64, 64 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
  return c.toDataURL('image/png');
}

$('iconFile').onclick = async () => {
  const src = await sd.invoke('pick-icon');
  if (src) { $('emoji').value = ''; useIcon(src, 'That file has no picture SideDock can use.'); }
};
$('iconSite').onclick = async () => {
  const url = $('url').value.trim();
  if (!url.replace(/^https?:\/\/$/, '')) { $('url').focus(); return; }
  $('emoji').value = '';
  iconMessage('Looking…');
  useIcon(await sd.invoke('site-icon', url), 'That site has no icon SideDock could download. Try a file or an emoji.');
};
$('emoji').oninput = () => {
  const text = $('emoji').value.trim();
  customIcon = text ? textIcon(text) : '';
  iconMessage('');
  drawIcon();
};
$('iconAuto').onclick = () => { customIcon = ''; $('emoji').value = ''; iconMessage(''); drawIcon(); };
$('name').oninput = drawIcon;

// The icon for shortcuts, which need a full-size PNG.
async function shortcutIcon() {
  let src = customIcon || autoIcon();
  if (type === 'web' && !src.startsWith('data:')) src = await sd.invoke('site-icon', $('url').value.trim());
  return src ? toPng(src, 256) : '';
}

// ---- catalog

let picked = null;
function renderCatalog() {
  const q = $('search').value.trim().toLowerCase();
  const box = $('catalog');
  box.textContent = '';
  for (const c of init.catalog.filter((x) => `${x.name} ${x.category}`.toLowerCase().includes(q))) {
    const b = document.createElement('button');
    b.type = 'button';
    b.title = c.url;
    b.classList.toggle('on', c === picked);
    const img = new Image();
    img.loading = 'lazy';
    img.alt = '';
    img.src = favicon(c.url);
    const name = document.createElement('span');
    name.textContent = c.name;
    b.append(img, name);
    b.onclick = () => {
      picked = c;
      $('name').value = c.name;
      $('url').value = c.url;
      for (const o of box.children) o.classList.toggle('on', o === b);
      drawIcon();
    };
    box.appendChild(b);
  }
  if (!box.children.length) {
    const p = document.createElement('p');
    p.textContent = 'Not in the catalog. Any website works: fill in its name and address below.';
    box.appendChild(p);
  }
}
$('search').oninput = renderCatalog;
$('search').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); const b = $('catalog').querySelector('button'); if (b) b.click(); } };
$('url').oninput = () => { if (picked && $('url').value !== picked.url) picked = null; drawIcon(); };

$('running').onchange = () => {
  if (!$('running').value) return;
  const p = JSON.parse($('running').value);
  $('path').value = p.path;
  $('exe').value = p.exe;
  if (!$('name').value.trim()) $('name').value = p.name;
};

$('path').oninput = () => { $('exe').value = ''; };

$('browse').onclick = async () => {
  const r = await sd.invoke('browse-exe');
  if (!r) return;
  $('path').value = r.path;
  $('exe').value = '';
  if (r.args) $('args').value = r.args;
  if (!$('name').value.trim()) {
    const base = r.path.split(/[\\/]/).pop().replace(/\.(exe|lnk|bat|cmd)$/i, '');
    $('name').value = base.charAt(0).toUpperCase() + base.slice(1);
  }
};

for (const b of $('typeSeg').querySelectorAll('button')) b.onclick = () => setType(b.dataset.type);

$('group').onchange = () => show('newGroupWrap', $('group').value === '__new');

$('cancel').onclick = () => (init.mode === 'appearance' ? resetAppearance() : sd.invoke('editor-cancel'));
$('del').onclick = () => sd.invoke('editor-delete');
$('shortStart').onclick = async () => { $('shortMsg').textContent = (await sd.invoke('create-shortcut', 'startmenu')) ? 'Added to the Start menu.' : 'Couldn\'t add the shortcut.'; };
$('shortDesk').onclick = async () => { $('shortMsg').textContent = (await sd.invoke('create-shortcut', 'desktop')) ? 'Added to your desktop.' : 'Couldn\'t add the shortcut.'; };

$('form').onsubmit = async (e) => {
  e.preventDefault();
  const mode = init.mode;
  if (mode === 'appearance') { sd.invoke('editor-cancel'); return; }
  if (mode === 'settings') {
    await sd.invoke('editor-save', {
      kind: 'settings',
      settings: {
        dock: $('s_dock').checked,
        edge: $('s_edge').value,
        width: $('s_width').value,
        maximizeDesktop: $('s_max').checked,
        keepClear: $('s_clear').checked,
        webBrowser: $('s_web').value,
        showOpenWindows: $('s_open').checked,
        startAtLogin: $('s_login').checked,
      },
    });
    return;
  }
  if (mode === 'group' || mode === 'arrangement') {
    const name = $('groupName').value.trim();
    if (!name) { $('groupName').focus(); return; }
    await sd.invoke('editor-save', { kind: mode, name });
    return;
  }
  const name = $('name').value.trim();
  if (!name) { $('name').focus(); return; }
  if (type === 'web' && !$('url').value.trim().replace(/^https?:\/\/$/, '')) { $('url').focus(); return; }
  if (type === 'desktop' && !$('path').value.trim()) { $('path').focus(); return; }
  const isNew = $('group').value === '__new';
  if (isNew && !$('newGroup').value.trim()) { $('newGroup').focus(); return; }
  const shortcuts = [$('inStart').checked && 'startmenu', $('onDesk').checked && 'desktop'].filter(Boolean);
  $('save').disabled = true;
  await sd.invoke('editor-save', {
    kind: 'app',
    shortcuts,
    iconPng: shortcuts.length ? await shortcutIcon() : '',
    groupId: isNew ? null : $('group').value,
    newGroupName: isNew ? $('newGroup').value.trim() : '',
    app: {
      type,
      name,
      customIcon,
      url: $('url').value,
      preload: $('preload').checked,
      isolated: $('isolated').checked,
      openIn: $('openIn').value,
      path: $('path').value,
      exe: $('exe').value,
      args: $('args').value,
      titleMatch: $('titleMatch').value,
      maximize: $('maximize').checked,
    },
  });
};

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') sd.invoke('editor-cancel'); });

(async () => {
  init = await sd.invoke('editor-init');
  const mode = init.mode;
  for (const b of init.browsers) {
    const label = b.found ? b.name : `${b.name} (not installed)`;
    $('openIn').add(new Option(label, b.key));
    $('s_web').add(new Option(label, b.key), $('s_web').options[$('s_web').length - 1]);
  }
  const appMode = mode === 'add' || mode === 'edit';
  show('appFields', mode === 'add');
  for (const n of document.querySelectorAll('[data-for="app"]')) n.hidden = !appMode;
  show('webFields', false); show('deskFields', false);
  show('groupPick', appMode);
  show('sessionHint', appMode);
  show('groupNameWrap', mode === 'group' || mode === 'arrangement');
  show('settingsFields', mode === 'settings');
  show('del', mode === 'edit');
  show('look', mode === 'appearance');

  if (mode === 'appearance') {
    $('title').textContent = 'Appearance';
    $('cancel').textContent = 'Reset';
    $('save').textContent = 'Done';
    startAppearance();
    return;
  }

  if (mode === 'settings') {
    $('title').textContent = 'Settings';
    const s = init.settings;
    $('s_dock').checked = !!s.dock;
    $('s_edge').value = s.edge || 'left';
    $('s_width').value = s.width;
    $('s_max').checked = !!s.maximizeDesktop;
    $('s_clear').checked = s.keepClear !== false;
    $('s_web').value = s.webBrowser;
    $('s_open').checked = !!s.showOpenWindows;
    $('s_login').checked = !!s.startAtLogin;
    return;
  }
  if (mode === 'arrangement') {
    $('title').textContent = init.arrangement.rename ? 'Rename arrangement' : 'Save this arrangement';
    $('groupNameLabel').textContent = 'Name';
    $('groupName').placeholder = 'e.g. Month-end close';
    $('groupName').value = init.arrangement.name;
    $('groupName').select();
    return;
  }
  if (mode === 'group') {
    $('title').textContent = init.group ? 'Rename group' : 'New group';
    $('groupName').value = init.group ? init.group.name : '';
    $('groupName').focus();
    return;
  }

  const sel = $('group');
  for (const g of init.groups) {
    const o = document.createElement('option');
    o.value = g.id; o.textContent = g.name;
    sel.appendChild(o);
  }
  const o = document.createElement('option');
  o.value = '__new'; o.textContent = 'New group…';
  sel.appendChild(o);
  sel.value = init.groupId || (init.groups[0] && init.groups[0].id) || '__new';
  show('newGroupWrap', sel.value === '__new');

  const a = init.app || {};
  $('title').textContent = mode === 'edit' ? `Edit ${a.name}` : 'Add an app';
  $('name').value = a.name || '';
  $('url').value = a.url || 'https://';
  $('preload').checked = !!a.preload;
  $('isolated').checked = !!a.isolated;
  $('openIn').value = a.openIn || 'default';
  $('path').value = a.path || '';
  $('exe').value = a.exe || '';
  $('args').value = a.args || '';
  $('titleMatch').value = a.titleMatch || '';
  $('maximize').checked = a.maximize !== false;
  customIcon = a.customIcon || '';
  $('inStart').checked = init.shortcuts.includes('startmenu');
  $('onDesk').checked = init.shortcuts.includes('desktop');
  setType(a.type === 'desktop' ? 'desktop' : 'web');
  if (mode === 'add') renderCatalog();
  $(init.focus === 'icon' ? 'iconFile' : mode === 'add' && !a.name ? 'search' : 'name').focus();
})();
