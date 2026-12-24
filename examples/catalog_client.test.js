'use strict';
// Offline tests: node --test examples/catalog_client.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const c = require('./catalog_client.js');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'catalog.sample.json');
const SCRIPT = path.join(__dirname, 'catalog_client.js');
const sample = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const DAY = 86_400_000;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shipley-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const tmpFile = (content) => {
  const file = path.join(tmp, `f${n++}.json`);
  if (content !== undefined) fs.writeFileSync(file, content);
  return file;
};
const respond = (body, status = 200) => async () => new Response(body, { status });
const offline = async () => { throw new TypeError('fetch failed'); };
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

test('loads a local file without touching the network', async () => {
  assert.deepEqual(await c.loadCatalog({ path: FIXTURE, fetchImpl: offline }), sample);
});

test('fresh cache is used, expired cache is refreshed', async () => {
  const cachePath = tmpFile('{"itemListElement":[],"from":"cache"}');
  assert.equal((await c.loadCatalog({ cachePath, fetchImpl: offline })).from, 'cache');
  const old = new Date(Date.now() - 2 * 3600_000);
  fs.utimesSync(cachePath, old, old);
  const data = await c.loadCatalog({ cachePath, fetchImpl: respond(JSON.stringify(sample)) });
  assert.equal(data.numberOfItems, 12);
  assert.equal(JSON.parse(fs.readFileSync(cachePath)).numberOfItems, 12);
});

test('useCache false skips a fresh cache, and sends the right request', async () => {
  const cachePath = tmpFile('{"itemListElement":[],"from":"cache"}');
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify(sample));
  };
  const data = await c.loadCatalog({ cachePath, useCache: false, fetchImpl });
  assert.equal(data.from, undefined);
  assert.equal(seen.url, c.CATALOG_URL);
  assert.equal(seen.init.headers['User-Agent'], c.USER_AGENT);
  assert.ok(seen.init.signal instanceof AbortSignal);
});

test('corrupt cache falls back to the network', async () => {
  const data = await c.loadCatalog({
    cachePath: tmpFile('{trunc'), fetchImpl: respond(JSON.stringify(sample)),
  });
  assert.equal(data.numberOfItems, 12);
});

test('HTTP, JSON, network and shape errors reject and are not cached', async () => {
  for (const [fetchImpl, pattern] of [
    [respond('nope', 503), /HTTP 503/],
    [respond('<html>'), /JSON/],
    [offline, /fetch failed/],
    [respond('{}'), /not a catalog/],
  ]) {
    const cachePath = tmpFile();
    await assert.rejects(c.loadCatalog({ cachePath, fetchImpl }), pattern);
    assert.equal(fs.existsSync(cachePath), false);
  }
});

test('cache write failure is not fatal', async () => {
  const cachePath = path.join(tmp, 'no', 'such', 'dir', 'x.json');
  const data = await c.loadCatalog({
    cachePath, useCache: false, fetchImpl: respond(JSON.stringify(sample)),
  });
  assert.equal(data.numberOfItems, 12);
});

test('product extraction tolerates junk', () => {
  assert.equal(c.extractProducts(sample).length, 12);
  assert.deepEqual(c.extractProducts({ itemListElement: [null, {}, { item: null }] }), []);
  for (const bad of [null, {}, { itemListElement: 'x' }, { itemListElement: [] }]) {
    assert.deepEqual(c.extractProducts(bad), []);
  }
});

test('snapshot age', () => {
  const now = Date.parse('2026-12-24T00:00:00Z');
  const at = (s) => c.getSnapshotAge({ x_shipley_provenance: { generated_at_utc: s } }, now);
  assert.equal(at(new Date(now - DAY).toISOString()), 1);
  assert.equal(at(new Date(now - 15 * DAY).toISOString()), 15);
  assert.equal(at('2026-12-23T05:30:00+05:30'), 1);
  for (const bad of [undefined, '', 'yesterday', '2026-12-01T00:00:00', 5]) {
    assert.equal(at(bad), null);
  }
});

test('price formatting', () => {
  assert.equal(c.formatPrice({ offers: { price: 72 } }), '$72.00');
  assert.equal(
    c.formatPrice({ offers: { price: 60.3 }, x_shipley_catch_weight: true }),
    'about $60.30 (by weight)');
  for (const item of [{}, { offers: {} }, { offers: { price: null } }]) {
    assert.equal(c.formatPrice(item), 'price on request');
  }
});

test('variant template and sparse products render safely, with no stock claims', () => {
  const lines = [];
  c.displayProducts(
    [{ sku: 'V1', name: 'Roast', url: 'https://example.test/v1' }, {}],
    (l) => lines.push(l));
  const out = lines.join('\n');
  assert.match(out, /choose options on product page: https:\/\/example\.test\/v1/);
  assert.match(out, /Uncategorised/);
  assert.doesNotMatch(out, /in stock/i);
});

test('CLI: default listing', () => {
  const r = run('--file', FIXTURE);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /12 product\(s\), 10 sold by weight/);
});

test('CLI: SKU lookup is case-insensitive; missing SKU exits 1', () => {
  const hit = run('--file', FIXTURE, '--sku', 'ss1231');
  assert.equal(hit.status, 0);
  assert.match(hit.stdout, /"sku": "SS1231"/);
  assert.match(hit.stderr, /estimate/);
  assert.equal(run('--file', FIXTURE, '--sku', 'NOPE').status, 1);
});

test('CLI: category filter is exact', () => {
  assert.equal(run('--file', FIXTURE, '--category=Dry-Aged Steaks').status, 0);
  const miss = run('--file', FIXTURE, '--category', 'dry-aged steaks');
  assert.equal(miss.status, 1);
  assert.match(miss.stdout, /Known categories:\n {2}Dry-Aged Steaks/);
});

test('CLI: usage errors exit 2, load errors exit 1 without a stack trace', () => {
  assert.equal(run('--sku').status, 2);
  assert.equal(run('--bogus').status, 2);
  const r = run('--file', tmpFile('{bad'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Could not load the catalog/);
  assert.doesNotMatch(r.stderr, /\n\s+at /);
});

test('CLI: --no-cache reaches the loader', async () => {
  const cachePath = tmpFile('{"itemListElement":[]}');
  const lines = [];
  const code = await c.main(['--no-cache'], {
    cachePath, fetchImpl: respond(JSON.stringify(sample)), log: (l) => lines.push(l),
  });
  assert.equal(code, 0);
  assert.match(lines.join('\n'), /12 product\(s\)/);
});