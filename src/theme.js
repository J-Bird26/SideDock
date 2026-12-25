// Colors, background, font and icon pack. A theme stores only the background and accent
// colors; everything else is worked out from them so text stays readable on any choice.

const DEFAULT_THEME = { bg: '#1c1d21', bg2: '', accent: '#7aa2ff', image: 0, dim: 60, font: '', size: 13, icons: 'original', edge: 'straight' };

const EDGES = ['straight', 'rounded', 'curved', 'wave', 'squiggle', 'scallop', 'zigzag', 'torn'];

const PRESETS = [
  { name: 'Graphite', bg: '#1c1d21', bg2: '', accent: '#7aa2ff' },
  { name: 'Paper', bg: '#f6f5f2', bg2: '', accent: '#2f6fde' },
  { name: 'Midnight', bg: '#0b1026', bg2: '#1d2450', accent: '#8ab4ff' },
  { name: 'Black', bg: '#000000', bg2: '', accent: '#4cc2ff' },
  { name: 'Forest', bg: '#12231b', bg2: '#1f3a2c', accent: '#7bd49a' },
  { name: 'Ocean', bg: '#06283d', bg2: '#0b4f5c', accent: '#5fd8e6' },
  { name: 'Plum', bg: '#25142f', bg2: '#46204b', accent: '#e39bff' },
  { name: 'Ember', bg: '#2a1512', bg2: '#4d2318', accent: '#ff9d6b' },
  { name: 'Rose', bg: '#fdeef1', bg2: '#f9dbe3', accent: '#c2376a' },
  { name: 'Mint', bg: '#eaf7f0', bg2: '#d3eee0', accent: '#1f7a54' },
  { name: 'Lavender', bg: '#f1edfb', bg2: '#ded5f6', accent: '#6b46c1' },
  { name: 'Sand', bg: '#f3e9d8', bg2: '#e8d6b8', accent: '#9a5b13' },
];

const isColor = (v) => /^#[0-9a-f]{6}$/i.test(v);
const range = (v, min, max, d) => (Number.isFinite(Number(v)) && v !== '' ? Math.max(min, Math.min(max, Math.round(Number(v)))) : d);

function cleanTheme(t) {
  const d = DEFAULT_THEME;
  const x = { ...d, ...(t && typeof t === 'object' ? t : {}) };
  return {
    bg: isColor(x.bg) ? x.bg.toLowerCase() : d.bg,
    bg2: isColor(x.bg2) ? x.bg2.toLowerCase() : '',
    accent: isColor(x.accent) ? x.accent.toLowerCase() : d.accent,
    image: Number(x.image) || 0,
    dim: range(x.dim, 20, 95, d.dim),
    font: String(x.font || '').replace(/["\\;{}<>\r\n]/g, '').slice(0, 100),
    size: range(x.size, 11, 18, d.size),
    icons: String(x.icons || d.icons).slice(0, 100),
    edge: EDGES.includes(x.edge) ? x.edge : d.edge,
  };
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** `amount` (0 to 1) of `a` mixed into `b`. */
const mix = (a, b, amount) => '#' + rgb(a).map((v, i) => Math.round(v * amount + rgb(b)[i] * (1 - amount)).toString(16).padStart(2, '0')).join('');

function luminance(hex) {
  const [r, g, b] = rgb(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const READABLE = 4.5; // WCAG AA for text

function deriveTheme(t) {
  const { bg, accent } = t;
  const grounds = [bg, ...(t.bg2 && !t.image ? [t.bg2, mix(bg, t.bg2, 0.5)] : [])];
  const worst = (color) => Math.min(...grounds.map((g) => contrast(color, g)));
  const dark = worst('#ffffff') >= worst('#000000');
  const soft = dark ? '#e6e7ea' : '#23252b';
  const text = worst(soft) >= 7 ? soft : dark ? '#ffffff' : '#000000';
  // The strongest mix of `color` into the background that `text` can still be read on.
  const tint = (color, amount) => {
    for (let a = amount; a > 0; a -= 0.02) if (contrast(text, mix(color, bg, a)) >= READABLE) return mix(color, bg, a);
    return bg;
  };
  let muted = text;
  for (let a = 0.5; a < 1; a += 0.05) { const m = mix(text, bg, a); if (worst(m) >= READABLE) { muted = m; break; } }
  let mark = accent; // the accent, strengthened until it shows up against the background
  for (let a = 0.9; worst(mark) < 3 && a >= 0; a -= 0.1) mark = mix(accent, text, a);
  return {
    dark,
    vars: {
      '--bg': bg,
      '--bg-2': mix(text, bg, 0.05),
      '--field': mix(text, bg, 0.05),
      '--hover': tint(text, 0.09),
      '--active': tint(text, 0.14),
      '--line': mix(text, bg, 0.13),
      '--track': mix(text, bg, 0.2),
      '--text': text,
      '--muted': muted,
      '--accent': mark,
      '--on-accent': contrast('#ffffff', mark) >= contrast('#000000', mark) ? '#ffffff' : '#000000',
      '--tint': tint(accent, 0.28),
      '--tint-2': tint(accent, 0.38),
      '--warn': dark ? '#ffb86b' : '#a34700',
      '--danger': dark ? '#ff8a8a' : '#b3261e',
      '--note': dark ? '#3a3420' : '#fff3b8',
      '--note-text': dark ? '#f3e6bd' : '#3d3413',
      '--run': dark ? '#46c07a' : '#1f8a4c',
    },
  };
}

module.exports = { DEFAULT_THEME, EDGES, PRESETS, cleanTheme, deriveTheme, contrast, mix };
