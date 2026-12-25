// Widgets shown in the sidebar: what each kind stores, plus the data they need from outside the page.

const os = require('os');

const WIDGETS = {
  clock: { name: 'Clock', defaults: { hour24: false } },
  weather: { name: 'Weather', defaults: { place: '', lat: null, lon: null, unit: 'fahrenheit' } },
  note: { name: 'Sticky note', defaults: { text: '' } },
  todo: { name: 'To-do list', defaults: { items: [] } },
  timer: { name: 'Timer', defaults: { minutes: 25, endsAt: 0 } },
  system: { name: 'Computer (CPU, memory, battery)', defaults: {} },
};

const CLEAN = {
  hour24: Boolean,
  place: (v) => String(v).slice(0, 80),
  lat: (v) => (v === null ? null : Number(v) || 0),
  lon: (v) => (v === null ? null : Number(v) || 0),
  unit: (v) => (v === 'celsius' ? 'celsius' : 'fahrenheit'),
  text: (v) => String(v).slice(0, 20000),
  items: (v) => (Array.isArray(v) ? v : []).slice(0, 200).map((i) => ({ text: String((i && i.text) || '').slice(0, 300), done: !!(i && i.done) })).filter((i) => i.text),
  minutes: (v) => Math.max(1, Math.min(600, Math.round(Number(v)) || 25)),
  endsAt: (v) => Number(v) || 0,
};

/** Keep only the fields this kind of widget has, in a safe shape. */
function cleanFields(type, fields) {
  const out = {};
  for (const k of Object.keys(WIDGETS[type].defaults)) if (fields && k in fields) out[k] = CLEAN[k](fields[k]);
  return out;
}

/** A complete widget from saved or imported data, or null if it isn't one. */
function readWidget(w) {
  if (!w || !w.id || !Object.hasOwn(WIDGETS, w.type)) return null;
  return { id: String(w.id), type: w.type, ...structuredClone(WIDGETS[w.type].defaults), ...cleanFields(w.type, w) };
}

const cpuTimes = () => os.cpus().reduce((t, { times: c }) => {
  const total = c.user + c.nice + c.sys + c.idle + c.irq;
  return { idle: t.idle + c.idle, total: t.total + total };
}, { idle: 0, total: 0 });

let last = cpuTimes();
function systemStats() {
  const now = cpuTimes();
  const total = now.total - last.total;
  const cpu = total > 0 ? Math.round(100 * (1 - (now.idle - last.idle) / total)) : 0;
  last = now;
  return { cpu, memory: Math.round(100 * (1 - os.freemem() / os.totalmem())) };
}

async function getJson(url, fetchFn) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`weather service answered ${res.status}`);
  return res.json();
}

/** Look up a town or postal code. "Springfield, IL" uses the part after the comma to choose between matches. */
async function findPlace(query, fetchFn) {
  const [name, ...rest] = String(query).split(',').map((s) => s.trim());
  if (!name) return null;
  const { results = [] } = await getJson(`https://geocoding-api.open-meteo.com/v1/search?count=20&name=${encodeURIComponent(name)}`, fetchFn);
  const hint = rest.join(' ').toLowerCase();
  const states = { al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california', co: 'colorado', ct: 'connecticut', de: 'delaware', fl: 'florida', ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana', ia: 'iowa', ks: 'kansas', ky: 'kentucky', la: 'louisiana', me: 'maine', md: 'maryland', ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi', mo: 'missouri', mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'new hampshire', nj: 'new jersey', nm: 'new mexico', ny: 'new york', nc: 'north carolina', nd: 'north dakota', oh: 'ohio', ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania', ri: 'rhode island', sc: 'south carolina', sd: 'south dakota', tn: 'tennessee', tx: 'texas', ut: 'utah', vt: 'vermont', va: 'virginia', wa: 'washington', wv: 'west virginia', wi: 'wisconsin', wy: 'wyoming' };
  const want = states[hint] || hint;
  const hit = want ? results.find((r) => [r.admin1, r.country, r.country_code].some((x) => (x || '').toLowerCase() === want)) : results[0];
  return hit ? { place: [hit.name, hit.admin1 || hit.country].filter(Boolean).join(', '), lat: hit.latitude, lon: hit.longitude } : null;
}

// Weather codes used by Open-Meteo (WMO 4677), grouped.
function describe(code, day) {
  if (code === 0) return [day ? '☀️' : '🌙', 'Clear'];
  if (code <= 2) return [day ? '🌤️' : '☁️', 'Partly cloudy'];
  if (code === 3) return ['☁️', 'Cloudy'];
  if (code <= 48) return ['🌫️', 'Fog'];
  if (code <= 57) return ['🌦️', 'Drizzle'];
  if (code <= 67 || (code >= 80 && code <= 82)) return ['🌧️', 'Rain'];
  if (code <= 77 || code === 85 || code === 86) return ['🌨️', 'Snow'];
  return ['⛈️', 'Thunderstorms'];
}

async function weather({ lat, lon, unit }, fetchFn) {
  const d = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=1&timezone=auto&temperature_unit=${unit}`, fetchFn);
  const [icon, text] = describe(d.current.weather_code, !!d.current.is_day);
  return {
    icon, text,
    temp: Math.round(d.current.temperature_2m),
    high: Math.round(d.daily.temperature_2m_max[0]),
    low: Math.round(d.daily.temperature_2m_min[0]),
    rain: d.daily.precipitation_probability_max[0] ?? null,
  };
}

module.exports = { WIDGETS, cleanFields, readWidget, systemStats, findPlace, weather, describe };
