/**
 * Loads China's official 2026 duty rates (and derived VAT) into hs_codes_china.
 *
 *   npx tsx scripts/load-cn-tariff.ts            dry run, database not contacted
 *   npx tsx scripts/load-cn-tariff.ts --apply    write
 *
 * Only fills rows with no rates, rows this script loaded before, and rows whose
 * rates already equal the official ones (to correct their source).
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { parse } from "csv-parse/sync";
import { Prisma, PrismaClient } from "@prisma/client";
import { SOURCE, toRate, type TariffRow } from "./lib/cn-tariff.js";

const BATCH = 500;

const raw = parse(readFileSync("data/official/cn-tariff-2026.csv", "utf8"), { columns: true }) as Record<string, string>[];
const rows = raw.map((r) => toRate({ ...r, nameZh: r.name_zh } as unknown as TariffRow));
if (rows.length !== 8972 || new Set(rows.map((r) => r.code)).size !== rows.length) throw new Error(`Expected 8972 unique codes, got ${rows.length}`);

const count = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).length;
console.log(`${rows.length} codes: duty ${count((r) => r.duty != null)}, VAT 13% ${count((r) => r.vat === 13)}, VAT 9% ${count((r) => r.vat === 9)}, VAT left blank ${count((r) => r.vat == null)}`);

async function apply() {
  const db = new PrismaClient();
  try {
    let updated = 0;
    // One transaction: either every row is loaded or none is.
    await db.$transaction(
      async (tx) => {
        for (let i = 0; i < rows.length; i += BATCH) {
          const values = Prisma.join(rows.slice(i, i + BATCH).map((r) => Prisma.sql`(${r.code}::text, ${r.duty}::numeric, ${r.vat}::numeric, ${r.source}::text)`));
          updated += await tx.$executeRaw`
            UPDATE hs_codes_china AS t
            SET mfn_duty_rate = v.duty, vat_rate = v.vat, data_source = v.source, last_updated = now()
            FROM (VALUES ${values}) AS v(code, duty, vat, source)
            WHERE t.hs_code_8 = v.code
              AND ((t.mfn_duty_rate IS NULL AND t.vat_rate IS NULL)
                OR t.data_source LIKE ${SOURCE + "%"}
                OR (t.mfn_duty_rate = v.duty AND t.vat_rate = v.vat))`;
        }
      },
      { timeout: 55_000, maxWait: 10_000 }
    );
    console.log(`Done. ${updated} database rows updated; ${rows.length - updated} official codes are not in the database or were left alone.`);
  } finally {
    await db.$disconnect();
  }
}

if (process.argv.includes("--apply")) {
  apply().catch((err) => {
    // Prisma puts the connection address in some messages; never print a login.
    console.error(String(err?.message ?? err).replace(/\/\/[^@\s]*@/g, "//***@"));
    process.exitCode = 1;
  });
} else console.log("Dry run: nothing written. Add --apply to write.");
