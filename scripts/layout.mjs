#!/usr/bin/env node
// Stamps the shared header and footer (partials/) into every public page, so the site
// chrome is defined once. Run by `npm run build`; `node scripts/layout.mjs --check` exits 1
// if any page is out of date instead of writing.
//
// Each page keeps a generated copy between markers:
//   <!-- site:header --> ... <!-- /site:header -->
//   <!-- site:footer --> ... <!-- /site:footer -->
// Edit partials/header.html or partials/footer.html, never the copies.
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Pages that are not part of the public site chrome: the portal demo (own app layout;
// the real portal's login screen IS stamped, between markers inside #portal-login),
// private client documents, an internal preview and a redirect stub.
export const EXCLUDED = new Set([
  'client-dashboard-demo.html',
  'quote.html',
  'sentinel-agreement.html',
  'maintenance-plan.html',
  'pricing.html',
]);
const SKIP_DIRS = new Set(['node_modules', '.git', '.vercel', 'partials', '_mock', 'db', 'docs', 'test', 'scripts', 'src', 'api', 'assets', 'js', 'css']);

export function publicPages(dir = ROOT) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!SKIP_DIRS.has(name) && !name.startsWith('.')) out.push(...publicPages(full));
    } else if (name.endsWith('.html')) {
      const rel = relative(ROOT, full).split(sep).join('/');
      if (!EXCLUDED.has(rel)) out.push(rel);
    }
  }
  return out.sort();
}

// Which header link is the current page.
export function currentNav(rel) {
  if (rel === 'index.html') return 'home';
  if (rel === 'portfolio.html') return 'portfolio';
  if (rel.startsWith('blog/')) return 'blog';
  if (rel === 'contact.html') return 'contact';
  if (rel === 'free-audit.html') return 'audit';
  return null;
}

const partial = (name) => readFileSync(join(ROOT, 'partials', name), 'utf8').trim();

export function renderHeader(rel) {
  const nav = currentNav(rel);
  let h = partial('header.html');
  if (nav) {
    h = h.replace(new RegExp(`<a (class="([^"]*)" )?href="([^"]+)" data-nav="${nav}">`, 'g'),
      (_, _c, cls, href) => `<a class="${cls ? cls + ' ' : ''}on" href="${href}" data-nav="${nav}" aria-current="page">`);
  }
  return h;
}
export const renderFooter = () => partial('footer.html');

const H = ['<!-- site:header -->', '<!-- /site:header -->'];
const F = ['<!-- site:footer -->', '<!-- /site:footer -->'];
const CSS = '<link rel="stylesheet" href="/css/site.css"/>';
const JS = '<script src="/js/site.js" defer></script>';

function between(html, [open, close], body) {
  const a = html.indexOf(open), b = html.indexOf(close);
  if (a < 0 || b < a) return null;
  return html.slice(0, a) + open + '\n' + body + '\n' + html.slice(b);
}

export function stamp(html, rel) {
  const header = renderHeader(rel), footer = renderFooter();
  let out = between(html, H, header);
  if (out === null) {
    const m = html.match(/<header\b[\s\S]*?<\/header>/);
    if (m) out = html.replace(m[0], () => `${H[0]}\n${header}\n${H[1]}`);
    else out = html.replace(/<body\b[^>]*>/, (b) => `${b}\n${H[0]}\n${header}\n${H[1]}`);
  }
  let next = between(out, F, footer);
  if (next === null) {
    const i = out.lastIndexOf('<footer');
    const j = out.indexOf('</footer>', i);
    next = i >= 0 && j > i
      ? out.slice(0, i) + `${F[0]}\n${footer}\n${F[1]}` + out.slice(j + '</footer>'.length)
      : out.replace(/<\/body>/, () => `${F[0]}\n${footer}\n${F[1]}\n</body>`);
  }
  out = next;
  // By address, not exact text: a page written by another tool (Sentinel's blog
  // posts) may spell the same tag as <link ...> without the closing slash.
  if (!out.includes('href="/css/site.css"')) out = out.replace(/<\/head>/, () => `${CSS}\n</head>`);
  if (!out.includes('src="/js/site.js"')) out = out.replace(/<\/body>/, () => `${JS}\n</body>`);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const rel of publicPages()) {
    const path = join(ROOT, rel);
    const html = readFileSync(path, 'utf8');
    const out = stamp(html, rel);
    if (out !== html) {
      stale++;
      if (check) console.log('out of date:', rel);
      else writeFileSync(path, out);
    }
  }
  console.log(`${check ? 'checked' : 'stamped'} ${publicPages().length} pages, ${stale} ${check ? 'out of date' : 'changed'}`);
  if (check && stale) process.exit(1);
}
