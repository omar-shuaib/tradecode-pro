import { test } from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/db.js";
import { calculate } from "../src/services/duty.js";

// Every database entry point used by duty.ts is replaced, so no DB is needed.
type Row = Record<string, unknown> | null;
const rows: { IN: Row; CN: Row; AE: Row } = { IN: null, CN: null, AE: null };
const stub = (target: object, key: string, value: unknown) => Object.defineProperty(target, key, { value, configurable: true });

stub(db, "$queryRaw", async () => []);
stub(db, "exchangeRate", { findMany: async () => [{ toCurrency: "INR", rate: 85, effectiveDate: new Date("2026-01-02") }] });
stub(db, "indiaHsCode", { findUnique: async () => rows.IN });
stub(db, "chinaHsCode", { findUnique: async () => rows.CN });
stub(db, "uaeHsCode", { findUnique: async () => rows.AE });

// A code absent from any local fixture file, so results match on a clean checkout.
const CODE = "00000000";
const money = (n: number) => n.toFixed(2);
const line = (result: Awaited<ReturnType<typeof calculate>>, label: string) =>
  money(result.lines.find((l) => l.label === label)!.amount);

test("India: BCD 15, IGST 18 on CIF 1000", async () => {
  rows.IN = { bcdRate: 15, igstRate: 18, swsRate: 10 };
  const r = await calculate("IN", CODE, 1000);
  assert.equal(line(r, "BCD"), "150.00");
  assert.equal(line(r, "SWS"), "15.00");
  assert.equal(line(r, "IGST"), "209.70");
  assert.equal(money(r.totalDuty), "374.70");
  assert.equal(money(r.landedCost), "1374.70");
  assert.deepEqual(r.ratesMissing, []);
  assert.equal(r.currency, "INR");
  assert.equal(r.exchangeRate, 85);
  assert.equal(r.effectiveDate, "2026-01-02");
});

test("China: MFN 8, VAT 13 on 1000", async () => {
  rows.CN = { mfnDutyRate: 8, vatRate: 13 };
  const r = await calculate("CN", CODE, 1000);
  assert.equal(money(r.totalDuty), "220.40");
  assert.equal(money(r.landedCost), "1220.40");
  assert.deepEqual(r.ratesMissing, []);
});

test("missing rates are reported in ratesMissing", async () => {
  rows.IN = null;
  rows.CN = null;
  assert.deepEqual((await calculate("IN", CODE, 1000)).ratesMissing, ["BCD", "IGST"]);
  assert.deepEqual((await calculate("CN", CODE, 1000)).ratesMissing, ["MFN", "VAT"]);
  rows.IN = { bcdRate: 15, igstRate: null };
  assert.deepEqual((await calculate("IN", CODE, 1000)).ratesMissing, ["IGST"]);
});

test("UAE: VAT is charged on CIF plus customs duty", async () => {
  rows.AE = { customsDutyRate: 5, vatRate: 5 };
  const r = await calculate("AE", CODE, 1000);
  assert.equal(money(r.totalDuty), "102.50");
  assert.equal(money(r.landedCost), "1102.50");
  assert.equal(r.currency, "AED");
});

test("UAE: an unknown code falls back to 5% duty and 5% VAT", async () => {
  rows.AE = null;
  const r = await calculate("AE", CODE, 1000);
  assert.equal(money(r.totalDuty), "102.50");
  assert.deepEqual(r.ratesMissing, []);
});
