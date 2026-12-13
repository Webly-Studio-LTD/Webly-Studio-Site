// The Sentinel product page should only claim what Sentinel actually does.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'sentinel', 'index.html'), 'utf8');
const headings = [...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1].trim());
const meta = (attr, name) => {
  const m = html.match(new RegExp(`<meta[^>]*${attr}="${name}"[^>]*content="([^"]*)"|<meta[^>]*content="([^"]*)"[^>]*${attr}="${name}"`));
  return m ? m[1] ?? m[2] : null;
};

test('Sentinel page lists the current six features', () => {
  assert.deepStrictEqual(headings, [
    'Opportunity Score audit',
    'AI-assistant visibility',
    'Technical health check',
    'Search Console, in plain English',
    'Fixes you approve',
    'Blog posts, written for you',
  ]);
});

// Sentinel uses Claude as a stand-in for AI assistants; it does not watch ChatGPT itself.
test('nowhere on the page claims to track ChatGPT', () => {
  assert.ok(!/ChatGPT/i.test(html), 'page mentions ChatGPT');
});

// Fixes go through an approval queue, so the page must not say they ship on their own.
test('nowhere on the page claims fixes are published automatically', () => {
  assert.ok(!/automatic/i.test(html), 'page says something happens automatically');
});

test('title, description and social tags are present and say approval', () => {
  const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1];
  assert.ok(title, 'missing <title>');
  for (const [attr, name] of [['name', 'description'], ['property', 'og:title'], ['property', 'og:description']]) {
    assert.ok(meta(attr, name), `missing ${name}`);
  }
  assert.match(meta('name', 'description'), /approve/);
  assert.match(meta('property', 'og:description'), /approve/);
});
