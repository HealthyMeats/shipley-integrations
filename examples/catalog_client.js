#!/usr/bin/env node
'use strict';
/*
 * A dependency-free Shipley Farms catalog client for Node.js 18+.
 * The JavaScript equivalent of catalog_client.py: cache instead of re-fetching, respect the
 * freshness warning, and label catch weight prices honestly.
 *
 *   node examples/catalog_client.js                                   # fetch and summarise
 *   node examples/catalog_client.js --category "Ground Beef"
 *   node examples/catalog_client.js --sku SS1231
 *   node examples/catalog_client.js --file fixtures/catalog.sample.json   # offline
 *
 * MIT licensed, same as the rest of this repository.
 */
const fs = require('node:fs/promises');
const path = require('node:path');

const CATALOG_URL = 'https://shipleyfarmsbeef.com/files/catalog.json';
const USER_AGENT =
  'shipley-catalog-client/1.0 (+https://github.com/HealthyMeats/shipley-integrations)';
const CACHE_PATH = path.join(__dirname, '.catalog_cache.json'); // shared with the Python client
const CACHE_MAX_AGE_MS = 3600 * 1000;
const TIMEOUT_MS = 30 * 1000;
const STALE_AFTER_DAYS = 14;
const USAGE =
  'usage: catalog_client.js [-h] [--file PATH] [--category NAME] [--sku SKU] [--no-cache]';

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

/** Return the parsed catalog. Prefers a local file, then a fresh cache, then the network. */
async function loadCatalog({
  url = CATALOG_URL,
  path: file,
  useCache = true,
  cachePath = CACHE_PATH,
  fetchImpl = fetch,
} = {}) {
  if (file !== undefined) return readJson(file);

  if (useCache) {
    try {
      const { mtimeMs } = await fs.stat(cachePath);
      if (Date.now() - mtimeMs < CACHE_MAX_AGE_MS) return await readJson(cachePath);
    } catch (err) {
      // No cache yet is normal. A broken one is worth a mention, then we refetch.
      if (err.code !== 'ENOENT') console.error(`Ignoring unreadable cache: ${err.message}`);
    }
  }

  const res = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(TIMEOUT_MS), // covers the body download too
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  const data = await res.json();
  if (!Array.isArray(data?.itemListElement)) {
    throw new Error(`Response from ${url} is not a catalog (no itemListElement)`);
  }

  // As in the Python client, --no-cache skips reading the cache but still refreshes it.
  try {
    await fs.writeFile(cachePath, JSON.stringify(data));
  } catch {
    // An unwritable cache must not cost the caller the data they already have.
  }
  return data;
}

/** Flatten the schema.org ItemList into plain Product objects. */
function extractProducts(catalog) {
  const elements = catalog?.itemListElement;
  if (!Array.isArray(elements)) return [];
  return elements.map((e) => e?.item).filter((item) => item && typeof item === 'object');
}

/** Whole days since the feed was generated, or null if missing or unparseable. */
function getSnapshotAge(catalog, now = Date.now()) {
  const stamp = catalog?.x_shipley_provenance?.generated_at_utc;
  // Without an explicit zone, Date.parse would silently assume the machine's local time.
  if (typeof stamp !== 'string' || !/T.*(Z|[+-]\d\d:?\d\d)$/.test(stamp)) return null;
  const then = Date.parse(stamp);
  return Number.isNaN(then) ? null : Math.floor((now - then) / 86_400_000);
}

/** Catch weight prices are estimates and must never look firm. */
function formatPrice(item) {
  const price = item?.offers?.price;
  if (!Number.isFinite(price)) return 'price on request';
  const amount = `$${price.toFixed(2)}`;
  return item.x_shipley_catch_weight ? `about ${amount} (by weight)` : amount;
}

function findProductBySku(products, sku) {
  const wanted = sku.toUpperCase();
  return products.find((p) => String(p.sku ?? '').toUpperCase() === wanted);
}

function filterByCategory(products, category) {
  return products.filter((p) => p.category === category);
}

// Plain code-unit order, like Python's sorted(). localeCompare would order differently.
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function displayProducts(products, log = console.log) {
  const groups = new Map();
  for (const p of products) {
    const category = p.category || 'Uncategorised';
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(p);
  }

  for (const category of [...groups.keys()].sort(compare)) {
    log(category);
    const sorted = groups.get(category).sort((a, b) => compare(a.name || '', b.name || ''));
    for (const p of sorted) {
      // No offers at all means a variant template: link to it rather than imply a price.
      const label = p.offers
        ? formatPrice(p)
        : `choose options on product page: ${p.url ?? '(no link)'}`;
      const sku = String(p.sku ?? '?').padEnd(10);
      const name = String(p.name ?? '').slice(0, 44).padEnd(44);
      log(`  ${sku} ${name} ${label}`);
    }
    log('');
  }

  const catchWeight = products.filter((p) => p.x_shipley_catch_weight).length;
  log(`${products.length} product(s), ${catchWeight} sold by weight (prices shown are estimates).`);
}

function parseArguments(args) {
  const options = { useCache: true };
  const valued = { '--file': 'file', '--category': 'category', '--sku': 'sku' };
  for (let i = 0; i < args.length; i++) {
    const [, flag, inline] = /^([^=]*)(?:=(.*))?$/s.exec(args[i]);
    if (flag === '--no-cache' && inline === undefined) options.useCache = false;
    else if (args[i] === '-h' || args[i] === '--help') options.help = true;
    else if (Object.hasOwn(valued, flag)) {
      const value = inline ?? args[++i];
      if (value === undefined || (inline === undefined && value.startsWith('--'))) {
        throw new Error(`${flag} needs a value`);
      }
      options[valued[flag]] = value;
    } else throw new Error(`unrecognized argument: ${args[i]}`);
  }
  return options;
}

/** Run the CLI and return the exit status. `deps` exists so tests can inject I/O. */
async function main(argv = process.argv.slice(2), { log = console.log, ...loadDeps } = {}) {
  let args;
  try {
    args = parseArguments(argv);
  } catch (err) {
    console.error(`${USAGE}\nerror: ${err.message}`);
    return 2;
  }
  if (args.help) {
    log(USAGE);
    return 0;
  }

  let catalog;
  try {
    catalog = await loadCatalog({ ...loadDeps, path: args.file, useCache: args.useCache });
  } catch (err) {
    // fetch hides the useful part (DNS, refused, TLS) in err.cause.
    const cause = err.cause?.message ? ` (${err.cause.message})` : '';
    console.error(`Could not load the catalog: ${err.message}${cause}`);
    return 1;
  }

  let items = extractProducts(catalog);
  const age = getSnapshotAge(catalog);
  if (age === null) {
    log('WARNING: no usable provenance timestamp, so the age cannot be verified. ' +
      'Treat these prices as indicative only.\n');
  } else if (age > STALE_AFTER_DAYS) {
    log(`WARNING: this snapshot is ${age} days old. Check the product page before quoting ` +
      'a price to a customer.\n');
  } else {
    log(`Catalog generated ${age} day(s) ago, ${items.length} products.\n`);
  }

  if (args.sku !== undefined) {
    const hit = findProductBySku(items, args.sku);
    if (!hit) {
      log(`No product with SKU '${args.sku}'.`);
      return 1;
    }
    log(JSON.stringify(hit, null, 2));
    if (hit.x_shipley_catch_weight) {
      console.error('Note: catch weight item. The price is an estimate; ' +
        'the final charge is by actual packed weight.');
    }
    return 0;
  }

  if (args.category !== undefined) {
    const all = items;
    items = filterByCategory(all, args.category);
    if (items.length === 0) {
      const known = [...new Set(all.map((p) => p.category).filter(Boolean))].sort(compare);
      log(`No category '${args.category}'. Known categories:\n  ${known.join('\n  ')}`);
      return 1;
    }
  }

  displayProducts(items, log);
  return 0;
}

module.exports = {
  CATALOG_URL, USER_AGENT, loadCatalog, extractProducts, getSnapshotAge, formatPrice,
  findProductBySku, filterByCategory, displayProducts, parseArguments, main,
};

if (require.main === module) {
  main().then((code) => { process.exitCode = code; });
}