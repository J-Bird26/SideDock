/* global sd, el */
/* exported renderWidgets */
// Each kind returns { box, update(widget) }. Widgets stay on the page between
// sidebar redraws, so typing in a note is never interrupted.

const save = (id, fields) => sd.invoke('update-widget', id, fields);
const pad = (n) => String(n).padStart(2, '0');

const KINDS = {
  clock() {
    const box = el('div', 'w-clock');
    const time = el('div', 'w-big');
    const date = el('div', 'w-sub wide-only');
    box.append(time, date);
    let w;
    const tick = () => {
      const now = new Date();
      time.textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !w.hour24 }).replace(/\s?([ap]m)$/i, (_m, half) => (window.innerWidth < 130 ? '' : ` ${half.toLowerCase()}`));
      date.textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    };
    return { box, tick, update(next) { w = next; tick(); } };
  },

  weather() {
    const box = el('div', 'w-weather');
    let w = {};
    let shown = '';
    let fetchedAt = 0;
    const ask = (message) => {
      box.textContent = '';
      const form = el('form', 'wide-only');
      const input = el('input');
      input.placeholder = 'Town, e.g. Austin, TX';
      input.setAttribute('aria-label', 'Town for the weather');
      form.append(input);
      if (message) form.append(el('div', 'w-sub', message));
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (!input.value.trim()) return;
        const r = await sd.invoke('find-place', input.value).catch(() => ({ error: true }));
        if (r && !r.error) save(w.id, r);
        else ask(r ? 'Couldn\'t reach the weather service.' : 'No match. Try the town name alone.');
      };
      box.append(el('div', 'w-icon compact-only', '🌡️'), form);
    };
    const load = async () => {
      const key = shown;
      fetchedAt = Date.now();
      const r = await sd.invoke('weather', w.id).catch(() => null);
      if (key !== shown) return;
      if (!r) { fetchedAt = Date.now() - 25 * 60000; if (!box.children.length) box.append(el('div', 'w-sub', 'Weather isn\'t available right now.')); return; }
      box.textContent = '';
      const row = el('div', 'w-row');
      row.append(el('span', 'w-icon', r.icon), el('span', 'w-big', `${r.temp}°`), el('span', 'w-sub wide-only', r.text));
      box.append(row, el('div', 'w-sub wide-only', `High ${r.high}° · Low ${r.low}°` + (r.rain === null ? '' : ` · Rain ${r.rain}%`)), el('div', 'w-sub wide-only', w.place));
      box.title = `${w.place}: ${r.temp}°, ${r.text}`;
    };
    return {
      box,
      tick() { if (w.lat !== null && Date.now() - fetchedAt > 30 * 60000) load(); },
      update(next) {
        const key = `${next.lat},${next.lon},${next.unit}`;
        w = next;
        if (key === shown) return;
        shown = key;
        box.textContent = '';
        if (w.lat === null) ask(); else load();
      },
    };
  },

  note() {
    const box = el('div', 'w-note');
    const area = el('textarea', 'wide-only');
    area.placeholder = 'Write a note…';
    area.setAttribute('aria-label', 'Sticky note');
    let w;
    let timer = 0;
    const flush = () => { clearTimeout(timer); if (area.value !== w.text) save(w.id, { text: area.value }); };
    const grow = () => { area.style.height = 'auto'; area.style.height = `${Math.min(220, Math.max(54, area.scrollHeight))}px`; };
    area.oninput = () => { grow(); clearTimeout(timer); timer = setTimeout(flush, 500); };
    area.onblur = flush;
    box.append(el('div', 'w-icon compact-only', '📝'), area);
    return { box, update(next) { w = next; if (document.activeElement !== area) { area.value = w.text; requestAnimationFrame(grow); } } };
  },

  todo() {
    const box = el('div', 'w-todo');
    const listBox = el('div', 'wide-only');
    const add = el('input', 'wide-only');
    add.placeholder = 'Add a to-do…';
    add.setAttribute('aria-label', 'Add a to-do');
    const mini = el('div', 'w-icon compact-only');
    box.append(mini, listBox, add);
    let w;
    const put = (items) => save(w.id, { items });
    add.onkeydown = (e) => {
      if (e.key !== 'Enter' || !add.value.trim()) return;
      put([...w.items, { text: add.value.trim(), done: false }]);
      add.value = '';
    };
    return {
      box,
      update(next) {
        w = next;
        mini.textContent = `☑ ${w.items.filter((i) => !i.done).length}`;
        listBox.textContent = '';
        w.items.forEach((item, n) => {
          const row = el('label', 'w-item' + (item.done ? ' done' : ''));
          const check = el('input');
          check.type = 'checkbox';
          check.checked = item.done;
          check.onchange = () => put(w.items.map((x, k) => (k === n ? { ...x, done: check.checked } : x)));
          const del = el('button', 'w-x', '✕');
          del.title = 'Delete';
          del.setAttribute('aria-label', `Delete ${item.text}`);
          del.onclick = (e) => { e.preventDefault(); put(w.items.filter((_x, k) => k !== n)); };
          row.append(check, el('span', '', item.text), del);
          listBox.append(row);
        });
      },
    };
  },

  timer() {
    const box = el('div', 'w-timer');
    const row = el('div', 'w-row');
    const left = el('span', 'w-big');
    const less = el('button', 'w-btn wide-only', '−');
    const more = el('button', 'w-btn wide-only', '＋');
    const go = el('button', 'w-btn');
    less.title = '5 minutes less';
    more.title = '5 minutes more';
    row.append(left, less, more, go);
    box.append(row);
    let w;
    const change = (by) => save(w.id, { minutes: by < 0 && w.minutes <= 5 ? w.minutes - 1 : by > 0 && w.minutes < 5 ? w.minutes + 1 : w.minutes + by });
    less.onclick = () => change(-5);
    more.onclick = () => change(5);
    go.onclick = () => { box.classList.remove('rang'); save(w.id, { endsAt: w.endsAt ? 0 : Date.now() + w.minutes * 60000 }); };
    const tick = () => {
      const s = w.endsAt ? Math.max(0, Math.ceil((w.endsAt - Date.now()) / 1000)) : w.minutes * 60;
      left.textContent = s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
      if (w.endsAt && s === 0) {
        w = { ...w, endsAt: 0 };
        box.classList.add('rang');
        sd.invoke('timer-done', w.id);
      }
    };
    return {
      box, tick,
      update(next) {
        w = next;
        go.textContent = w.endsAt ? '■' : '▶';
        go.title = w.endsAt ? 'Stop' : 'Start';
        less.disabled = more.disabled = !!w.endsAt;
        tick();
      },
    };
  },

  system() {
    const box = el('div', 'w-system');
    const bars = {};
    for (const [key, name] of [['cpu', 'CPU'], ['memory', 'Memory'], ['battery', 'Battery']]) {
      const row = el('div', 'w-meter');
      const fill = el('i');
      const track = el('span', 'w-track');
      const value = el('b');
      track.append(fill);
      row.append(el('span', 'w-sub', name), track, value);
      row.hidden = key === 'battery';
      bars[key] = { row, set(n) { row.hidden = false; fill.style.width = `${n}%`; value.textContent = `${n}%`; row.title = `${name} ${n}%`; } };
      box.append(row);
    }
    let battery = null;
    // Desktop PCs report a battery that is always full and charging, so skip that one.
    navigator.getBattery().then((b) => { if (!(b.charging && b.level === 1 && b.chargingTime === 0)) battery = b; }).catch(() => {});
    let n = 0;
    const tick = async () => {
      if (n++ % 3) return;
      const s = await sd.invoke('system-stats');
      bars.cpu.set(s.cpu);
      bars.memory.set(s.memory);
      if (battery) bars.battery.set(Math.round(battery.level * 100));
    };
    return { box, tick, update() {} };
  },
};

const live = new Map(); // widget id -> { frame, box, update, tick }
const shelf = document.getElementById('widgets');
// In icons-only mode, notes and lists are just a symbol: clicking one makes room for it.
shelf.onclick = (e) => { if (window.innerWidth < 130 && e.target.closest('.w-note, .w-todo, .w-weather form, .w-weather > .w-icon')) sd.invoke('resize-sidebar', 'toggle'); };

function renderWidgets(widgets) {
  shelf.hidden = !widgets.length;
  for (const [id, v] of live) if (!widgets.some((w) => w.id === id)) { v.frame.remove(); live.delete(id); }
  widgets.forEach((w, i) => {
    let v = live.get(w.id);
    if (!v) {
      v = KINDS[w.type]();
      v.frame = el('div', 'widget');
      v.frame.append(v.box);
      v.frame.oncontextmenu = (e) => { e.preventDefault(); sd.invoke('context-widget', w.id); };
      live.set(w.id, v);
    }
    // Moving an element drops its focus, so only do it when the order changed.
    if (shelf.children[i] !== v.frame) shelf.insertBefore(v.frame, shelf.children[i] || null);
    const json = JSON.stringify(w);
    if (json !== v.json) { v.json = json; v.update(w); }
  });
}

setInterval(() => { for (const v of live.values()) if (v.tick) v.tick(); }, 1000);
// Switching to or from icons only changes how the clock is written.
window.matchMedia('(max-width: 129px)').onchange = () => { for (const v of live.values()) if (v.box.className === 'w-clock') v.tick(); };
