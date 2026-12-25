/* global sd, renderWidgets, shapeEdge */
const list = document.getElementById('list');
const openSection = document.getElementById('openSection');
const openList = document.getElementById('openList');
const layoutBar = document.getElementById('layoutBar');
const arrangementsBox = document.getElementById('arrangements');
const PANES = { single: 1, two: 2, three: 3, quad: 4, main2: 3 };
let state = null;
let dragId = null;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function icon(src, name) {
  if (src) {
    const img = el('img', 'ico');
    img.src = src;
    img.alt = '';
    img.onerror = () => img.replaceWith(fallback(name));
    return img;
  }
  return fallback(name);
}

function fallback(name) {
  const f = el('span', 'ico fallback', (name || '?').trim().charAt(0).toUpperCase());
  return f;
}

function renderLayouts() {
  layoutBar.textContent = '';
  for (const l of state.layouts) {
    const b = el('button', `lay ${l.id}` + (state.layout.mode === l.id ? ' on' : ''));
    b.title = l.name + (l.id === 'single' ? ' — one app at a time' : ' — click apps to fill the panes');
    b.setAttribute('aria-label', l.name);
    for (let k = 0; k < PANES[l.id]; k++) b.appendChild(el('i'));
    b.onclick = () => sd.invoke('set-layout', l.id);
    layoutBar.appendChild(b);
  }
  const save = el('button', 'save-lay', '☆');
  save.title = 'Save this arrangement';
  save.disabled = state.layout.mode === 'single';
  save.onclick = () => sd.invoke('open-editor', { mode: 'arrangement' });
  layoutBar.appendChild(save);

  arrangementsBox.textContent = '';
  arrangementsBox.hidden = !state.arrangements.length;
  for (const a of state.arrangements) {
    const c = el('button', 'chip', a.name);
    c.title = `Open "${a.name}" — right-click to rename or delete`;
    c.onclick = () => sd.invoke('open-arrangement', a.id);
    c.oncontextmenu = (e) => { e.preventDefault(); sd.invoke('context-arrangement', a.id); };
    arrangementsBox.appendChild(c);
  }
}

function paneTag(n) {
  const t = el('span', 'pane', String(n));
  t.title = `In pane ${n} — ${state.layout.panes[n - 1] || ''}`;
  return t;
}

function render() {
  if (!state) return;
  const right = state.settings.edge === 'right';
  if (document.body.classList.contains('edge-right') !== right) { document.body.classList.toggle('edge-right', right); shapeEdge(); }
  renderLayouts();
  renderWidgets(state.widgets);
  const scroll = list.scrollTop;
  list.textContent = '';

  if (!state.platformOk) {
    list.appendChild(el('div', 'notice', 'Preview mode: desktop programs and docking only work on Windows.'));
  }

  for (const g of state.groups) {
    const box = el('section', 'group' + (g.collapsed ? ' collapsed' : ''));
    const head = el('div', 'group-head');
    head.appendChild(el('span', 'chev', '▾'));
    head.appendChild(el('span', 'gname', g.name));
    const unread = g.apps.reduce((n, a) => n + (a.badge || 0), 0);
    if (g.collapsed && unread) head.appendChild(el('span', 'badge', String(unread)));
    else head.appendChild(el('span', 'count', g.apps.length ? String(g.apps.length) : ''));
    head.onclick = () => sd.invoke('toggle-group', g.id);
    head.oncontextmenu = (e) => { e.preventDefault(); sd.invoke('context-group', g.id); };
    head.ondragover = (e) => { if (dragId) { e.preventDefault(); head.classList.add('drop'); } };
    head.ondragleave = () => head.classList.remove('drop');
    head.ondrop = (e) => { e.preventDefault(); head.classList.remove('drop'); if (dragId) sd.invoke('move-app', dragId, g.id, null); };
    box.appendChild(head);

    const apps = el('div', 'apps');
    g.apps.forEach((a, index) => {
      const row = el('div', 'item' + (state.active === a.id ? ' active' : ''));
      row.setAttribute('role', 'listitem');
      row.title = a.type === 'web' ? a.name : `${a.name} (desktop program)`;
      row.draggable = true;
      row.appendChild(icon(a.icon, a.name));
      row.appendChild(el('span', 'label', a.name));
      if (a.pane) row.appendChild(paneTag(a.pane));
      if (a.badge) row.appendChild(el('span', 'badge', a.badge > 99 ? '99+' : String(a.badge)));
      if (a.type === 'desktop' && a.running) {
        if (a.running > 1) row.appendChild(el('span', 'multi', String(a.running)));
        row.appendChild(el('span', 'dot'));
      } else if (a.type === 'web' && a.running && !a.badge) {
        row.appendChild(el('span', 'dot web'));
      }
      row.onclick = (e) => sd.invoke('activate', a.id, { full: e.shiftKey });
      row.oncontextmenu = (e) => { e.preventDefault(); sd.invoke('context-app', a.id); };
      row.ondragstart = (e) => { dragId = a.id; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; };
      row.ondragend = () => { dragId = null; row.classList.remove('dragging'); };
      row.ondragover = (e) => { if (dragId && dragId !== a.id) { e.preventDefault(); row.classList.add('drop-before'); } };
      row.ondragleave = () => row.classList.remove('drop-before');
      row.ondrop = (e) => { e.preventDefault(); row.classList.remove('drop-before'); if (dragId && dragId !== a.id) sd.invoke('move-app', dragId, g.id, index); };
      apps.appendChild(row);
    });
    box.appendChild(apps);
    list.appendChild(box);
  }
  list.scrollTop = scroll;

  const wins = state.openWindows || [];
  openSection.hidden = !state.settings.showOpenWindows || wins.length === 0;
  openList.textContent = '';
  for (const w of wins) {
    const row = el('div', 'item' + (state.active === `win:${w.hwnd}` ? ' active' : '') + (w.minimized ? ' min' : ''));
    row.title = w.title + '\nRight-click to pin it to the sidebar';
    row.appendChild(icon(w.icon, w.name));
    row.appendChild(el('span', 'label', w.title));
    if (w.pane) row.appendChild(paneTag(w.pane));
    row.onclick = (e) => sd.invoke('focus-window', w.hwnd, { full: e.shiftKey });
    row.oncontextmenu = (e) => { e.preventDefault(); sd.invoke('context-window', w.hwnd); };
    openList.appendChild(row);
  }
}

document.getElementById('addBtn').onclick = () => sd.invoke('open-editor', { mode: 'add' });
document.getElementById('widgetBtn').onclick = () => sd.invoke('add-widget-menu');
document.getElementById('menuBtn').onclick = () => sd.invoke('main-menu');
list.oncontextmenu = (e) => { if (e.target === list) { e.preventDefault(); sd.invoke('main-menu'); } };

// Drag the inner edge to resize the sidebar.
const resizer = document.getElementById('resizer');
let drag = null;
resizer.onpointerdown = (e) => {
  if (e.button !== 0) return;
  resizer.setPointerCapture(e.pointerId);
  drag = { x: e.screenX, width: window.innerWidth, to: null, frame: 0 };
  resizer.classList.add('dragging');
};
resizer.onpointermove = (e) => {
  if (!drag) return;
  const moved = e.screenX - drag.x;
  if (drag.to === null && Math.abs(moved) < 3) return;
  drag.to = drag.width + (state.settings.edge === 'right' ? -moved : moved);
  if (!drag.frame) drag.frame = requestAnimationFrame(() => { if (drag) { drag.frame = 0; sd.invoke('resize-sidebar', 'move', Math.max(1, drag.to)); } });
};
resizer.onlostpointercapture = () => {
  const to = drag && drag.to;
  drag = null;
  resizer.classList.remove('dragging');
  if (to !== null) sd.invoke('resize-sidebar', 'end', Math.max(1, to));
};
resizer.ondblclick = () => sd.invoke('resize-sidebar', 'toggle');

// Drop a link or a browser's address on the sidebar to add it as an app.
document.addEventListener('dragover', (e) => { if (!dragId) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  if (dragId) return;
  const url = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')).split(/\r?\n/).find((l) => /^https?:\/\//i.test(l));
  if (url) sd.invoke('open-editor', { mode: 'add', url, name: new URL(url).hostname.replace(/^www\./, '') });
});

sd.on('state', (s) => { state = s; render(); });
sd.invoke('get-state').then((s) => { if (!state) { state = s; render(); } });
