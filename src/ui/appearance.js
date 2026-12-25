/* global sd, $, fit */
/* exported startAppearance, resetAppearance */
// The Appearance screen. Changes are saved and shown in the sidebar as they're made.

let look = null;  // { theme, presets, edges, defaults, packs }
let fonts = [];

async function change(fields) {
  Object.assign(look.theme, fields);
  showLook();
  await sd.invoke('set-theme', fields);
}

function choice(label, on, pick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.append(label);
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', on);
  b.onclick = pick;
  return b;
}

const EDGE_ART = {
  straight: 'M0 0H26V26H0Z',
  rounded: 'M0 0H16Q26 0 26 10V16Q26 26 16 26H0Z',
  curved: 'M0 0H15Q35 13 15 26H0Z',
  wave: 'M0 0H26C26 7 18 6 18 13S26 19 26 26H0Z',
  squiggle: 'M0 0H25Q18 2.2 25 4.4T25 8.8T25 13T25 17.4T25 21.8T25 26H0Z',
  scallop: 'M0 0H20A4 4.3 0 0 1 20 8.7A4 4.3 0 0 1 20 17.4A4 4.3 0 0 1 20 26H0Z',
  zigzag: 'M0 0H20L26 3.3L20 6.5L26 9.8L20 13L26 16.3L20 19.5L26 22.8L20 26H0Z',
  torn: 'M0 0H24L21 4L25 7L20 10L23 14L21 17L26 20L22 23L24 26H0Z',
};

function edgeArt(shape) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '-1 -1 34 28');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', EDGE_ART[shape]);
  svg.append(p);
  return svg;
}

function showLook() {
  const t = look.theme;
  $('presets').replaceChildren(...look.presets.map((p) => {
    const b = choice(p.name, !t.image && ['bg', 'bg2', 'accent'].every((k) => p[k] === t[k]), () => change({ bg: p.bg, bg2: p.bg2, accent: p.accent, image: 0 }));
    b.style.background = p.bg2 ? `linear-gradient(170deg, ${p.bg}, ${p.bg2})` : p.bg;
    b.style.color = p.accent;
    return b;
  }));
  $('t_bg').value = t.bg;
  $('t_fade').checked = !!t.bg2;
  $('t_bg2').value = t.bg2 || t.accent;
  $('t_bg2').disabled = !t.bg2;
  $('t_accent').value = t.accent;
  $('t_dim').value = t.dim;
  $('t_size').value = t.size;
  $('picRow').hidden = !t.image;
  $('edges').replaceChildren(...look.edges.map((e) => {
    const b = choice(edgeArt(e), t.edge === e, () => change({ edge: e }));
    b.append(e.charAt(0).toUpperCase() + e.slice(1));
    return b;
  }));
  $('packs').replaceChildren(...look.packs.map((p) => {
    const icons = document.createElement('span');
    icons.className = 'icons';
    for (const src of p.icons) { const i = new Image(); i.alt = ''; i.src = src; i.onerror = () => i.remove(); icons.append(i); }
    const b = choice(icons, t.icons === p.id, () => change({ icons: p.id }));
    b.append(p.name);
    return b;
  }), choice('＋ Add a folder…', false, async () => { if (await sd.invoke('add-icon-pack')) refreshLook(); }));
  for (const b of $('fontList').children) b.classList.toggle('on', b.dataset.font === t.font);
  fit();
}

function showFonts() {
  const q = $('fontSearch').value.trim().toLowerCase();
  $('fontList').replaceChildren(...['', ...fonts].filter((f) => (f || 'Windows default').toLowerCase().includes(q)).map((f) => {
    const name = document.createElement('span');
    name.textContent = f || 'Windows default';
    const b = choice(name, look.theme.font === f, () => change({ font: f }));
    b.dataset.font = f;
    b.title = f;
    if (f) b.style.fontFamily = `"${f.replace(/["\\]/g, '')}"`;
    return b;
  }));
}

// Slider and color drags send many values; keep only the latest.
let latest = null;
function live(fields) {
  const waiting = latest;
  latest = { ...latest, ...fields };
  if (!waiting) setTimeout(() => { const f = latest; latest = null; change(f); }, 60);
}

async function usePicture() {
  const src = await sd.invoke('pick-picture');
  if (!src) return;
  const img = new Image();
  img.src = src;
  try { await img.decode(); } catch { return; }
  const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const g = c.getContext('2d');
  g.fillStyle = look.theme.bg;
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  await sd.invoke('set-background', c.toDataURL('image/jpeg', 0.85));
  refreshLook();
}

async function refreshLook() { look = await sd.invoke('get-appearance'); showLook(); }

function resetAppearance() { return change({ ...look.defaults }); }

async function startAppearance() {
  $('t_bg').oninput = () => live({ bg: $('t_bg').value });
  $('t_bg2').oninput = () => live({ bg2: $('t_bg2').value });
  $('t_accent').oninput = () => live({ accent: $('t_accent').value });
  $('t_fade').onchange = () => change({ bg2: $('t_fade').checked ? $('t_bg2').value : '', image: 0 });
  $('t_dim').oninput = () => live({ dim: $('t_dim').value });
  $('t_size').oninput = () => live({ size: $('t_size').value });
  $('t_pic').onclick = usePicture;
  $('t_nopic').onclick = () => change({ image: 0 });
  $('fontSearch').oninput = showFonts;
  await refreshLook();
  fonts = await sd.invoke('fonts');
  showFonts();
  const on = $('fontList').querySelector('.on');
  if (on) $('fontList').scrollTop = on.offsetTop - $('fontList').offsetTop;
}
