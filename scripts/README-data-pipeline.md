# Data Pipeline

## Scripts

### seed-batch.ts
Loads `data/fixtures/local-india-seed.json` and `local-china-seed.json`, deduplicates, and upserts into `hs_codes_india` / `hs_codes_china` tables. Uses raw SQL for batch performance.

```bash
npx tsx scripts/seed-batch.ts
```

### update-tariffs.ts
Updates tariff rates from fixture files for codes that already exist in the database.

```bash
npx tsx scripts/update-tariffs.ts
```

### estimate-rates-gemini.ts
Fills missing rates with Gemini estimates in two stages. Needs `GEMINI_API_KEY` in `.env` (not needed for `apply` or `--dry-run`).

```bash
npx tsx scripts/estimate-rates-gemini.ts check                     # compare 85371090 with its known rates
npx tsx scripts/estimate-rates-gemini.ts estimate CN --dry-run     # show what would be asked, no API calls
npx tsx scripts/estimate-rates-gemini.ts estimate CN [--limit=N]   # Stage 1: seed file -> data/estimates/cn.jsonl (no DB)
npx tsx scripts/estimate-rates-gemini.ts apply CN --dry-run        # show accepted estimates, DB not contacted
npx tsx scripts/estimate-rates-gemini.ts apply CN                  # Stage 2: jsonl -> database
```

Use `IN` for India.

- **estimate** reads `data/fixtures/local-*-seed.json`, skips codes that have a rate, does chapters 84, 85, 29, 72, 39, 87, 90 first, 40 codes per call. It uses the free-tier Gemini flash models in turn (each has its own daily quota) and records the model on every estimate; `--model=NAME` forces one. Every answer is logged as `accepted` or `rejected` with a reason. Rerun the same command to resume; logged codes are not asked again (delete their lines to retry them). When every model is out of quota it exits cleanly.
- **apply** needs `--accept-unreliable`: in testing on 2026-12-24 most models got the known code 85371090 wrong while claiming high confidence. It updates only rows where both the duty and tax rate are null, and tags them `gemini-estimate-v2` (shown as "est." in the UI). Safe to rerun.
- Accepted values: confidence high or medium; China duty 0-100, VAT 0, 9 or 13; India BCD 0-150, IGST 0, 0.25, 1.5, 3, 5, 18 or 40.
- Tests: `npx tsx --test scripts/lib/estimate-core.test.ts`

### load-cn-tariff.ts
Loads China's official 2026 duty rates, plus VAT derived in `scripts/lib/cn-vat.ts`. Dry run by default.

```bash
python -I scripts/extract-cn-tariff.py tariff2026.pdf data/official/cn-tariff-2026.csv
npx tsx scripts/load-cn-tariff.ts --apply
```

- Restart the API afterwards: it keeps the code tables in memory.
- `seed-batch.ts` overwrites rates, so run this again after any reseed.
- Temporary rates replace MFN; per-unit duties and unclear VAT stay blank.

### validate-fixtures.ts
Validates fixture JSON files against expected schema before seeding.

```bash
npx tsx scripts/validate-fixtures.ts
```

### generate-mappings.ts
Generates bilateral mappings between India and China HS codes.

```bash
npx tsx scripts/generate-mappings.ts
```

### Scrapers
- `scrape-india.ts` — Scrapes Indian customs data from ICEGATE
- `scrape-china-transcustoms.ts` — Scrapes Chinese customs data (transcustoms)
- `scrape-china.ts` — Alternative Chinese data scraper

## Data Flow

1. **Scrape** raw data from government sources
2. **Seed** into Supabase via `seed-batch.ts`
3. **Estimate** missing rates via `estimate-rates-gemini.ts` (`estimate`, then `apply`)
4. **Map** bilateral codes via `generate-mappings.ts`
5. **Serve** via API (`/api/v1/search`, `/api/v1/duty`)
6. **Display** in frontend with "est." label for AI-estimated rates

## Rate Data Sources

| Source | Tag | UI Label |
|--------|-----|----------|
| China official tariff 2026 | `China Import Tariff 2026...` (notes follow) | (none); shown as "Rate source" on the code page |
| Official customs fixture | `official` | (none) |
| AI estimated | `gemini-estimate-v2` (any `gemini-estimate*`) | est. |
| Not available | null | n/a |
