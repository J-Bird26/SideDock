/* global sd */
const $ = (id) => document.getElementById(id);
let loading = false;

for (const id of ['back', 'forward', 'home', 'external']) $(id).onclick = () => sd.invoke('nav', id);
$('reload').onclick = () => sd.invoke('nav', loading ? 'stop' : 'reload');
$('url').onclick = () => { sd.invoke('nav', 'copy'); const u = $('url'); const t = u.textContent; u.textContent = 'Copied'; setTimeout(() => { u.textContent = t; }, 900); };

sd.on('toolbar', (t) => {
  $('empty').hidden = true;
  $('name').textContent = t.name;
  $('group').textContent = t.group ? `· ${t.group}` : '';
  $('url').textContent = t.url ? t.url.replace(/^https?:\/\//, '') : '';
  $('back').disabled = !t.canBack;
  $('forward').disabled = !t.canForward;
  loading = !!t.loading;
  $('reload').textContent = loading ? '✕' : '⟳';
  $('reload').title = loading ? 'Stop' : 'Reload (Ctrl+R)';
  if (t.icon) { $('icon').src = t.icon; $('icon').hidden = false; } else $('icon').hidden = true;
});

sd.on('window-icon', async (src) => { const png = await toPng(src, 256); if (png) sd.invoke('window-icon', png); });

sd.invoke('toolbar-ready');
