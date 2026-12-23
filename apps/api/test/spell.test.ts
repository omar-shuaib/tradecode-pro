import { test } from "node:test";
import assert from "node:assert/strict";
import { correctWord, editDistance } from "../src/services/search/spell.js";

// Word -> frequency, standing in for the vocabulary loaded from the database.
const vocab = new Map([
  ["battery", 40],
  ["terry", 90],
  ["lithium", 20],
  ["pump", 50],
  ["motor", 60],
]);

test("misspellings are corrected", () => {
  assert.equal(correctWord("baterry", vocab), "battery");
  assert.equal(correctWord("litium", vocab), "lithium");
});

test("known words, plurals and short words are unchanged", () => {
  for (const word of ["battery", "lithium", "motors", "pmup", "motr", "zzzzzzz"]) {
    assert.equal(correctWord(word, vocab), word);
  }
});

test("edit distance counts an adjacent swap as one edit and is capped", () => {
  assert.equal(editDistance("moter", "motor", 2), 1);
  assert.equal(editDistance("mtoor", "motor", 2), 1);
  assert.equal(editDistance("abcdef", "uvwxyz", 2), 3);
});
