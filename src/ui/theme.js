/* global sd */
/* exported currentTheme */
// Applies the theme to a SideDock page.
let currentTheme = null;
function applyTheme(t) {
  currentTheme = t;
  const s = document.documentElement.style;
  for (const [k, v] of Object.entries(t.vars)) s.setProperty(k, v);
  s.setProperty('--font', t.font ? `"${t.font}", "Segoe UI", system-ui, sans-serif` : '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif');
  s.setProperty('--size', `${t.size}px`);
  s.colorScheme = t.dark ? 'dark' : 'light';
  const veil = `color-mix(in srgb, ${t.bg} ${t.dim}%, transparent)`;
  s.setProperty('--backdrop', t.image ? `linear-gradient(${veil}, ${veil}), url("${t.image}")` : t.bg2 ? `linear-gradient(170deg, ${t.bg}, ${t.bg2})` : 'none');
  document.dispatchEvent(new Event('themed'));
}
sd.on('theme', applyTheme);
sd.invoke('get-theme').then(applyTheme);
