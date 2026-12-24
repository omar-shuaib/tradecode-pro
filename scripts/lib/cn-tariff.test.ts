import assert from "node:assert/strict";
import { test } from "node:test";
import { SOURCE, toRate } from "./cn-tariff.js";
import { chinaVat, PARTIAL_9 } from "./cn-vat.js";

const row = (o: object) => ({ code: "85371090", mfn: "8", temporary: "", footnote: "", partial: "", nameZh: "其他", ...o });

test("the known code gets 8% duty and 13% VAT", () => {
  const r = toRate(row({}));
  assert.equal(r.duty, 8);
  assert.equal(r.vat, 13);
  assert.ok(r.source.startsWith(SOURCE) && !r.source.includes("gemini-estimate"));
});

test("a temporary rate wins over MFN, including 0%", () => {
  const r = toRate(row({ code: "44089091", mfn: "3", temporary: "0" }));
  assert.equal(r.duty, 0);
  assert.match(r.source, /normal MFN rate 3%/);
});

test("per-unit duties stay blank instead of becoming 0%", () => {
  assert.equal(toRate(row({ code: "02071422", mfn: "", footnote: "specific" })).duty, null);
  assert.equal(toRate(row({ code: "40011000", mfn: "20", footnote: "specific" })).duty, null);
  assert.match(toRate(row({ code: "40011000", mfn: "20", footnote: "specific" })).source, /whichever is lower/);
});

test("quota codes use the out-of-quota rate and say so", () => {
  const r = toRate(row({ code: "10011900", mfn: "65", footnote: "quota" }));
  assert.equal(r.duty, 65);
  assert.match(r.source, /quota/);
});

test("bad input is refused", () => {
  assert.throws(() => toRate(row({ mfn: "800" })));
  assert.throws(() => toRate(row({ mfn: "x" })));
  assert.throws(() => toRate(row({ code: "8537" })));
});

test("VAT: clear 9%, clear 13%, blank when mixed or uncertain", () => {
  for (const c of ["10019900", "07020000", "31021000", "27111200", "04012000"]) assert.equal(chinaVat(c), 9, c);
  for (const c of ["85371090", "72085110", "61091000", "87032341"]) assert.equal(chinaVat(c), 13, c);
  for (const c of ["31023000", "29313900", "49019900", "04015000", "03061700", "28369940", "41012011", "84451900", "88024010"]) assert.equal(chinaVat(c), null, c);
  for (const c of PARTIAL_9) assert.equal(chinaVat(c), null, c);
  assert.equal(chinaVat("84798999", "农用机械"), null);
});
