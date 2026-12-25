// Finding and packaging icons: a site's own icon, and .ico files for shortcuts.

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp' };

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3]).replace(/&amp;/g, '&') : '';
}

/** Icon addresses listed in a page, best first, ending with /favicon.ico. */
function iconLinks(html, pageUrl) {
  const found = [];
  for (const [tag] of String(html).matchAll(/<link\b[^>]*>/gi)) {
    const rel = attr(tag, 'rel').toLowerCase().split(/\s+/);
    const href = attr(tag, 'href');
    const touch = rel.some((r) => r.startsWith('apple-touch-icon'));
    if (!href || !(touch || rel.includes('icon'))) continue;
    let url;
    try { url = new URL(href, pageUrl).href; } catch { continue; }
    if (!/^(https?|data):/i.test(url)) continue;
    const size = parseInt(attr(tag, 'sizes'), 10) || (touch ? 180 : /\.svg(\?|$)/i.test(url) ? 256 : 32);
    found.push({ url, size });
  }
  found.sort((a, b) => b.size - a.size);
  try { found.push({ url: new URL('/favicon.ico', pageUrl).href }); } catch {}
  return [...new Set(found.map((f) => f.url))];
}

async function readImage(res) {
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!res.ok || !type.startsWith('image/')) return '';
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.length && buf.length < 5e6 ? `data:${type};base64,${buf.toString('base64')}` : '';
}

/** An icon address as a data: address, or '' if it can't be fetched. */
async function imageData(url, fetchFn) {
  if (url.startsWith('data:image/')) return url;
  try { return await readImage(await fetchFn(url, { signal: AbortSignal.timeout(8000) })); } catch { return ''; }
}

/** Download a site's best icon as a data: address, or '' if it has none. */
async function siteIcon(url, fetchFn) {
  let links = iconLinks('', url);
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
    const landed = res.url || url;
    // Sent to another site means a sign-in page, whose icon would be the wrong one.
    if (new URL(landed).host === new URL(url).host) links = iconLinks(await res.text(), landed);
  } catch {}
  links.splice(4, Infinity, `https://www.google.com/s2/favicons?sz=128&domain_url=${encodeURIComponent(new URL(url).origin)}`);
  for (const link of links) {
    const img = await imageData(link, fetchFn);
    if (img) return img;
  }
  return '';
}

/** Wrap a PNG (at most 256 x 256) in an .ico file, for Windows shortcuts. */
function pngToIco(png, size) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);
  head[6] = head[7] = size >= 256 ? 0 : size;
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, png]);
}

module.exports = { MIME, iconLinks, siteIcon, imageData, pngToIco };
