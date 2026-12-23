/**
 * Fill missing duty rates with AI estimates, in two resumable stages.
 *
 *   npx tsx scripts/estimate-rates-gemini.ts estimate CN|IN [--limit=N] [--dry-run]
 *   npx tsx scripts/estimate-rates-gemini.ts apply    CN|IN [--dry-run]
 *   npx tsx scripts/estimate-rates-gemini.ts check [--model=NAME]
 *
 * "estimate" reads the local seed files and appends to data/estimates/*.jsonl (no DB).
 * "apply" writes accepted estimates to rows that have neither rate, tagged
 * 'gemini-estimate-v2' so the UI shows "est.". Official rates are never overwritten.
 * Measured on 2026-12-24, estimates were wrong on the known code 85371090 for most
 * models while claiming high confidence, so apply also needs --accept-unreliable.
 * See scripts/README-data-pipeline.md. 
 */
import "dotenv/config";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GoogleGenAI } from "@google/genai";
import {
  acceptedForApply,
  parseJsonl,
  pendingItems,
  runEstimate,
  toBatches,
  type Country,
  type EstimateRecord,
  type RunDeps,
} from "./lib/estimate-core";

const TAG = "gemini-estimate-v2";
// Free-tier models, best first. Quotas are per model per day, so each one adds capacity.
const MODELS = ["gemini-3.7-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3-flash-preview", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
const DB_BATCH = 500;
const USAGE = "Usage: estimate-rates-gemini.ts estimate CN|IN [--limit=N] [--model=NAME] [--dry-run] | apply CN|IN [--dry-run | --accept-unreliable] | check [--model=NAME]";
const KNOWN: Record<Country, { duty: number; tax: number }> = { CN: { duty: 8, tax: 13 }, IN: { duty: 15, tax: 18 } };

const root = resolve(__dirname, "..");
const outFile = (c: Country) => resolve(root, `data/estimates/${c.toLowerCase()}.jsonl`);
const readOut = (c: Country) => (existsSync(outFile(c)) ? readFileSync(outFile(c), "utf8") : "");
const seedRows = (c: Country): Record<string, unknown>[] =>
  JSON.parse(readFileSync(resolve(root, `data/fixtures/local-${c === "CN" ? "china" : "india"}-seed.json`), "utf8"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function geminiGenerate(): RunDeps["generate"] {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("GEMINI_API_KEY is empty. Add your key to .env (GEMINI_API_KEY=...) and run again.");
  const ai = new GoogleGenAI({ apiKey });
  return async (model, prompt) => {
    const res = await ai.models.generateContent({
      model,
      contents: prompt,
      config: { responseMimeType: "application/json", temperature: 0.1, abortSignal: AbortSignal.timeout(180_000) },
    });
    return res.text ?? "";
  };
}

async function estimate(country: Country, limit: number, dryRun: boolean, models: string[]) {
  const attempted = new Set(parseJsonl(readOut(country)).map((r) => r.code));
  const pending = pendingItems(country, seedRows(country), attempted);
  const items = pending.slice(0, limit);
  console.log(`${country}: ${attempted.size} already attempted, ${pending.length} still to do, ${items.length} this run (${toBatches(items).length} API calls)`);
  if (dryRun) {
    for (const i of items.slice(0, 10)) console.log(`  ${i.code} | ${i.desc.slice(0, 90)}`);
    console.log("Dry run: no API calls, nothing written.");
    return;
  }
  if (!items.length) return;

  const generate = geminiGenerate();
  const file = outFile(country);
  mkdirSync(resolve(file, ".."), { recursive: true });
  // If a previous run died mid-write, start on a fresh line so the next record stays readable.
  const old = readOut(country);
  if (old && !old.endsWith("\n")) appendFileSync(file, "\n");
  const append = (records: EstimateRecord[]) => appendFileSync(file, records.map((r) => JSON.stringify(r) + "\n").join(""));

  const res = await runEstimate(country, items, models, { generate, append, sleep, log: console.log });
  console.log(`\n${res.attempted} attempted this run (${res.accepted} accepted), ${attempted.size + res.attempted} done in total, ${pending.length - res.attempted} left.`);
  if (res.stopped === "quota") console.log("Quota reached. Run the same command again later (daily limits reset the next day) to resume.");
  else if (res.stopped) {
    console.log(`Stopped (${res.stopped}). Progress is saved; run the same command to resume.`);
    process.exitCode = 1;
  } else if (res.failedBatches) console.log(`${res.failedBatches} batch(es) failed; run again to retry them.`);
}

async function apply(country: Country, dryRun: boolean) {
  const rows = acceptedForApply(country, parseJsonl(readOut(country)));
  console.log(`${country}: ${rows.length} accepted estimates in ${outFile(country)}`);
  if (dryRun) {
    for (const r of rows.slice(0, 10)) console.log(`  ${r.code}: duty ${r.duty}%, tax ${r.tax}%`);
    console.log("Dry run: database not contacted, nothing written.");
    return;
  }
  if (!rows.length) return;
  if (!process.argv.includes("--accept-unreliable")) {
    throw new Error("Not applied: these estimates tested as unreliable (see the header of this script). Add --accept-unreliable to write them anyway.");
  }

  const { Prisma, PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient();
  const table = Prisma.raw(country === "CN" ? "hs_codes_china" : "hs_codes_india");
  const codeCol = Prisma.raw(country === "CN" ? "hs_code_8" : "hs_code");
  const dutyCol = Prisma.raw(country === "CN" ? "mfn_duty_rate" : "bcd_rate");
  const taxCol = Prisma.raw(country === "CN" ? "vat_rate" : "igst_rate");
  let updated = 0;
  try {
    for (const batch of toBatches(rows, DB_BATCH)) {
      const values = Prisma.join(batch.map((r) => Prisma.sql`(${r.code}::text, ${r.duty}::numeric, ${r.tax}::numeric)`));
      updated += await db.$executeRaw`
        UPDATE ${table} AS t
        SET ${dutyCol} = v.duty, ${taxCol} = v.tax, data_source = ${TAG}, last_updated = now()
        FROM (VALUES ${values}) AS v(code, duty, tax)
        WHERE t.${codeCol} = v.code AND t.${dutyCol} IS NULL AND t.${taxCol} IS NULL`;
      console.log(`  ${updated} rows updated so far`);
    }
  } finally {
    await db.$disconnect();
  }
  console.log(`Done. ${updated} rows updated, ${rows.length - updated} left alone (already had a rate, or not in the database).`);
}

async function check(models: string[]) {
  const generate = geminiGenerate();
  for (const country of ["IN", "CN"] as const) {
    const all = seedRows(country).map((r) => ({ ...r, mfn_duty_rate: null, bcd_rate: null }));
    const item = pendingItems(country, all, new Set()).find((i) => i.code === "85371090");
    if (!item) throw new Error(`85371090 not found in the ${country} seed file`);
    const got: EstimateRecord[] = [];
    const res = await runEstimate(country, [item], models, { generate, append: (r) => got.push(...r), sleep, log: console.log });
    const e = got[0];
    const known = KNOWN[country];
    if (!e) {
      console.log(`${country} 85371090: no answer (${res.stopped ?? "request failed"})`);
      process.exitCode = 1;
      continue;
    }
    const match = e.duty === known.duty && e.tax === known.tax ? "MATCH" : "DIFFERS";
    console.log(
      `${country} 85371090: estimate duty ${e.duty}% tax ${e.tax}% [${e.confidence}, ${e.model}${e.reason ? `, rejected: ${e.reason}` : ""}] | known duty ${known.duty}% tax ${known.tax}% | ${match}`
    );
  }
}

async function main() {
  const args = process.argv.slice(2);
  const [command, countryArg] = args.filter((a) => !a.startsWith("--"));
  const unknown = args.find((a) => a.startsWith("--") && a !== "--dry-run" && a !== "--accept-unreliable" && !/^--(limit|model)=/.test(a));
  if (unknown) throw new Error(`Unknown option ${unknown}. ${USAGE}`);
  const model = args.find((a) => a.startsWith("--model="))?.slice("--model=".length);
  const models = model ? [model] : MODELS;
  if (command === "check") return check(models);

  const country = countryArg?.toUpperCase();
  if ((command !== "estimate" && command !== "apply") || (country !== "CN" && country !== "IN")) throw new Error(USAGE);
  const dryRun = args.includes("--dry-run");
  if (command === "apply") return apply(country, dryRun);

  const limitArg = args.find((a) => a.startsWith("--limit="));
  const limit = limitArg ? Number(limitArg.slice("--limit=".length)) : Infinity;
  if (limitArg && !(Number.isInteger(limit) && limit > 0)) throw new Error("--limit must be a positive whole number");
  return estimate(country, limit, dryRun, models);
}

main().catch((err) => {
  console.error(String(err?.message ?? err).replace(/postgres(ql)?:\/\/\S+/g, "<database url>"));
  process.exit(1);
});
