import { test } from "node:test";
import assert from "node:assert/strict";
import { expandQuery } from "../src/services/search/synonyms.js";

test("colloquial words become tariff words", () => {
  assert.equal(expandQuery("fridge"), "refrigerator");
  assert.equal(expandQuery("Lorry"), "motor vehicles transport goods");
});

test("HS codes, blank and unknown queries are unchanged", () => {
  for (const q of ["8537", "85371090", "8537.10.90", "8537 10 90", "Copper Pipes"]) {
    assert.equal(expandQuery(q), q);
  }
  assert.equal(expandQuery("   "), "");
});

test("filler words are dropped, unless nothing else is left", () => {
  assert.equal(expandQuery("parts for a fridge"), "parts refrigerator");
  assert.equal(expandQuery("for the"), "for the");
});

test("multi-word phrases are replaced as a unit", () => {
  assert.equal(expandQuery("mobile phone"), "telephone cellular");
  assert.equal(expandQuery("led  bulb"), "light-emitting diode lamp");
  assert.equal(expandQuery("used lithium battery for drone"), "lithium ion accumulator unmanned aircraft");
});

// SYNONYMS is a plain object, so inherited names must not count as entries.
test("Object.prototype names are treated as ordinary words", () => {
  assert.equal(expandQuery("constructor"), "constructor");
  assert.equal(expandQuery("__proto__"), "__proto__");
});
