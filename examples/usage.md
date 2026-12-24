# Using `catalog_client.js`

A dependency-free Node.js client for reading the Shipley Farms product catalog. It only reads:
it cannot order anything or check stock.

## Requirements

Node.js 18 or newer (`node -v`). No `npm install`.

Run the commands below from the repository root.

## Quick start

Try it offline first, using the sample catalog:

```bash
node examples/catalog_client.js --file fixtures/catalog.sample.json
```

Then against the published catalog:

```bash
node examples/catalog_client.js
```

The listing is grouped by category and sorted by product name:

```text
Dry-Aged Steaks
  SS163C     Dry-Aged Signature Chuck Eye Steak           about $35.60 (by weight)
  SS9334     SB Dry-Aged Flank Steak                      $39.80
```

(Trimmed excerpt from the sample catalog.)

## Options

| Option | What it does |
|---|---|
| `--file PATH` | Read a local catalog JSON file. No network, no cache |
| `--sku SKU` | Print one product as JSON. Letter case is ignored |
| `--category NAME` | List one category. The name must match exactly |
| `--no-cache` | Download a fresh copy instead of reading the cached one |
| `-h`, `--help` | Print the usage line |

```bash
node examples/catalog_client.js --sku ss1231
node examples/catalog_client.js --category "Dry-Aged Steaks"
node examples/catalog_client.js --file fixtures/catalog.sample.json --sku SS1231
```

Quote category names that contain spaces. If both `--sku` and `--category` are given,
`--sku` wins.

The age line or warning is printed to stdout before the results, so the output of `--sku`
is not pure JSON and should not be piped straight into a JSON parser.

## Reading the output

- `$39.80`: the listed price.
- `about $35.60 (by weight)`: an estimate. The final charge depends on the actual packed weight.
- `price on request`: the product has an offer but no price.
- `choose options on product page: URL`: the entry has no offer of its own, usually because
  you pick a size or style on the product page.

Nothing here tells you whether an item is in stock. A missing `availability` field means
unknown.

## Snapshot age

The catalog is a periodic snapshot. You get a warning if it is more than 14 days old, or if
its age cannot be determined. The sample file is old, so a warning there is expected.

## Caching

A download is saved to `examples/.catalog_cache.json` and reused for one hour. The Python
client uses the same file. `--no-cache` skips reading it, but still saves the new download.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | SKU or category not found, or the catalog could not be loaded |
| `2` | Bad arguments |

## Troubleshooting

| Message | What to check |
|---|---|
| `Could not load the catalog: ...` | Your connection, or the path given to `--file` |
| `No product with SKU ...` | The SKU itself. Run the full listing to see them |
| `No category ...` | Spelling and capitals. The known categories are printed below it |
| `fetch is not defined` | Your Node.js is older than 18 |

## Tests

```bash
node --test examples/catalog_client.test.js
```

The tests run offline.