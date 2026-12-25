/* global currentTheme */
// Cuts the sidebar's inner edge into the chosen shape.

const EDGE = {
  // How far the edge is cut in at height y, from 0 (not at all) to 1 (by the full depth).
  curved: { depth: 16, cut: (y, h) => 1 - Math.sin((Math.PI * y) / h) },
  wave: { depth: 12, cut: (y) => (1 - Math.cos((2 * Math.PI * y) / 120)) / 2 },
  squiggle: { depth: 8, cut: (y) => (1 - Math.cos((2 * Math.PI * y) / 30)) / 2 },
  scallop: { depth: 9, cut: (y) => 1 - Math.sqrt(1 - ((y % 28) / 14 - 1) ** 2) },
  zigzag: { depth: 8, cut: (y) => Math.abs(((y / 11) % 2) - 1) },
  torn: { depth: 9, cut: (y) => { const n = (k) => { const v = Math.sin(k * 127.1) * 43758.5; return v - Math.floor(v); }; const k = Math.floor(y / 6); const f = y / 6 - k; return n(k) * (1 - f) + n(k + 1) * f; } },
};

/** The inner edge as [x, y] points for a sidebar w wide and h high, docked on the left. */
function edgePoints(shape, w, h) {
  const inset = [];
  if (shape === 'rounded') {
    const r = Math.min(26, w / 2);
    for (let a = 0; a <= 90; a += 3) { const t = (a * Math.PI) / 180; inset.push([w - r + r * Math.sin(t), r - r * Math.cos(t)]); }
    return [...inset, ...inset.map(([x, y]) => [x, h - y]).reverse()];
  }
  const { cut } = EDGE[shape];
  const depth = edgeDepth(shape, w);
  for (let y = 0; y <= h; y += 1) inset.push([w - depth * cut(y, h), y]);
  return inset;
}

function edgeDepth(shape, w) { return EDGE[shape] ? EDGE[shape].depth * (w < 130 ? 0.6 : 1) : 0; }

const outline = document.getElementById('outline');
function shapeEdge() {
  if (!currentTheme) return;
  const shape = currentTheme.edge;
  const b = document.body;
  const w = window.innerWidth;
  const h = window.innerHeight;
  const shaped = shape !== 'straight';
  b.classList.toggle('shaped', shaped);
  document.documentElement.classList.toggle('shaped', shaped);
  b.style.setProperty('--edge', `${edgeDepth(shape, w)}px`);
  if (!shaped) { b.style.clipPath = ''; outline.replaceChildren(); return; }
  const right = b.classList.contains('edge-right');
  const pts = edgePoints(shape, w, h).map(([x, y]) => `${(right ? w - x : x).toFixed(1)} ${y.toFixed(1)}`);
  const outer = right ? w : 0;
  b.style.clipPath = `path("M${outer} 0L${pts.join('L')}L${outer} ${h}Z")`;
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  line.setAttribute('d', `M${pts.join('L')}`);
  outline.replaceChildren(line);
}
window.addEventListener('resize', shapeEdge);
document.addEventListener('themed', shapeEdge);

shapeEdge(); // the theme may have arrived before this script loaded
