// Site consistency audit (plan 3): every public page uses the shared header, footer and theme,
// and has no dead links, street address or old wording. Pages come from scripts/layout.mjs.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));

let layout;
const load = async () => (layout ??= await import('../scripts/layout.mjs'));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const outsideChrome = (html) => html
  .replace(/<!-- site:header -->[\s\S]*?<!-- \/site:header -->/, '')
  .replace(/<!-- site:footer -->[\s\S]*?<!-- \/site:footer -->/, '');

// A site path resolves if a file serves it (cleanUrls), or vercel.json redirects/rewrites it.
function routeSource(src) {
  return new RegExp('^' + src.replace(/\(\.\*\)/g, '.*').replace(/:[a-z]+\*?/gi, '[^/]+') + '/?$');
}
const routed = [...(vercel.redirects || []), ...(vercel.rewrites || [])]
  .filter((r) => !r.has).map((r) => routeSource(r.source));
function resolves(p) {
  const clean = decodeURIComponent(p.split(/[?#]/)[0]);
  if (clean === '/' || clean === '') return true;
  if (clean.startsWith('/api/')) return true;
  const rel = clean.replace(/^\//, '');
  const candidates = [rel, rel + '.html', path.join(rel, 'index.html')];
  if (candidates.some((c) => c && fs.existsSync(path.join(ROOT, c)) && fs.statSync(path.join(ROOT, c)).isFile())) return true;
  return routed.some((rx) => rx.test(clean));
}

test('every public page is stamped with the current shared header and footer', async () => {
  const { publicPages, stamp } = await load();
  const stale = publicPages().filter((rel) => stamp(read(rel), rel) !== read(rel));
  assert.deepStrictEqual(stale, [], 'run `node scripts/layout.mjs` (npm run build) and commit the result');
});

test('every public page has exactly one shared header and footer, the theme and the script', async () => {
  const { publicPages } = await load();
  const bad = [];
  for (const rel of publicPages()) {
    const html = read(rel);
    const problems = [];
    if ((html.match(/class="wl-hdr"/g) || []).length !== 1) problems.push('header');
    if ((html.match(/class="wl-ftr"/g) || []).length !== 1) problems.push('footer');
    if (!html.includes('href="/css/site.css"')) problems.push('site.css');
    if (!html.includes('src="/js/site.js"')) problems.push('site.js');
    if (/<header\b|<footer\b/.test(outsideChrome(html))) problems.push('old header/footer left');
    if (/cdn\.tailwindcss\.com/.test(html)) problems.push('tailwind CDN');
    if (problems.length) bad.push(`${rel}: ${problems.join(', ')}`);
  }
  assert.deepStrictEqual(bad, []);
});

test('the header has exactly the four centre links, then Free SEO Audit and Login', async () => {
  const { renderHeader } = await load();
  const h = renderHeader('index.html');
  const nav = h.match(/<nav[\s\S]*?<\/nav>/)[0];
  const centre = [...nav.matchAll(/<a (?![^>]*wl-menu-only)[^>]*>([^<]+)<\/a>/g)].map((m) => m[1]);
  assert.deepStrictEqual(centre, ['Home', 'Portfolio', 'Blog', 'Contact Us']);
  assert.match(h, /class="wl-audit"[^>]*>Free SEO Audit</);
  assert.match(h, /class="wl-login" href="\/portal">Login</);
});

test('no link goes nowhere or to a missing page', async () => {
  const { publicPages } = await load();
  const bad = [];
  for (const rel of publicPages()) {
    // Links built inside page scripts (the portal's app screens) are code, not markup.
    const html = read(rel).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
    for (const m of html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)) {
      const href = m[1];
      if (href === '#' || href === '') { bad.push(`${rel}: empty link`); continue; }
      if (/^(https?:|mailto:|tel:|sms:|javascript:|data:)/i.test(href) || href.startsWith('//')) continue;
      if (href.startsWith('#')) {
        const id = href.slice(1);
        if (!new RegExp(`id="${id}"`).test(html)) bad.push(`${rel}: ${href} (no such id)`);
        continue;
      }
      const base = (html.match(/<base href="([^"]*)"/) || [])[1];
      const dir = base ? base.replace(/^\//, '').replace(/\/$/, '') : path.posix.dirname(rel);
      const abs = href.startsWith('/') ? href : '/' + path.posix.join(dir === '.' ? '' : dir, href);
      if (!resolves(abs)) bad.push(`${rel}: ${href}`);
    }
  }
  assert.deepStrictEqual(bad, []);
});

test('no street address outside the legal pages, and the agreed wording', async () => {
  const { publicPages } = await load();
  const bad = [];
  for (const rel of publicPages()) {
    const html = read(rel);
    if (!['privacy.html', 'terms.html'].includes(rel) && /Kentons|SL4 4JH|OX18|Burford|Cotswold|Gloucestershire/i.test(html)) bad.push(`${rel}: street address`);
    if (/>\s*Free Audit\s*</.test(html)) bad.push(`${rel}: "Free Audit"`);
    if (/Areas We Serve/i.test(html)) bad.push(`${rel}: Areas We Serve`);
  }
  assert.deepStrictEqual(bad, []);
});

test('every public page has a title and a meta description', async () => {
  const { publicPages } = await load();
  const bad = [];
  for (const rel of publicPages()) {
    const html = read(rel);
    const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1];
    const desc = (html.match(/<meta name="description" content="([^"]*)"/) || [])[1];
    if (!title || !title.trim()) bad.push(`${rel}: no title`);
    if (!desc || !desc.trim()) bad.push(`${rel}: no description`);
  }
  assert.deepStrictEqual(bad, []);
});
