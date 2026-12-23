import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceptedForApply,
  buildPrompt,
  classifyError,
  orderItems,
  parseJsonl,
  parseResponse,
  pendingItems,
  rejectReason,
  retryDelayMs,
  runEstimate,
  toBatches,
  validateBatch,
  type EstimateRecord,
  type Item,
} from "./estimate-core";

const items = (n: number): Item[] => Array.from({ length: n }, (_, i) => ({ code: String(84000000 + i), desc: "x" }));
/** Answers every code in the prompt with a valid IN estimate. */
const answer = (prompt: string) =>
  JSON.stringify([...prompt.matchAll(/^(\d{8}) \|/gm)].map((m) => ({ code: m[1], duty: 10, tax: 18, confidence: "high" })));
const quota = (scope: "PerDay" | "PerMinute") =>
  Object.assign(new Error(`RESOURCE_EXHAUSTED quotaId GenerateRequests${scope}PerProjectPerModel "retryDelay":"7s"`), { status: 429 });

function harness(generate: (model: string, prompt: string) => Promise<string>) {
  const saved: EstimateRecord[] = [];
  const waits: number[] = [];
  return {
    saved,
    waits,
    deps: { generate, append: (r: EstimateRecord[]) => void saved.push(...r), sleep: async (ms: number) => void waits.push(ms), log: () => {} },
  };
}

test("priority chapters come first, in the given order", () => {
  const codes = ["01010000", "90010000", "29010000", "85010000", "84010000", "99010000"].map((code) => ({ code, desc: "" }));
  assert.deepEqual(orderItems(codes).map((i) => i.code.slice(0, 2)), ["84", "85", "29", "90", "01", "99"]);
});

test("pending skips rated, attempted and duplicate codes", () => {
  const rows = [
    { hs_code: "01010000", bcd_rate: null },
    { hs_code: "01010000", bcd_rate: null },
    { hs_code: "02020000", bcd_rate: 0 },
    { hs_code: "03030000", bcd_rate: null },
  ];
  assert.deepEqual(pendingItems("IN", rows, new Set(["03030000"])).map((i) => i.code), ["01010000"]);
  assert.equal(pendingItems("CN", [{ hs_code_8: "85371090", mfn_duty_rate: 8 }], new Set()).length, 0);
});

test("batching", () => {
  assert.deepEqual(toBatches(items(85)).map((b) => b.length), [40, 40, 5]);
});

test("parsing", () => {
  assert.deepEqual(parseResponse('```json\n[{"a":1}]\n```'), [{ a: 1 }]);
  assert.throws(() => parseResponse('{"a":1}'));
  assert.throws(() => parseResponse('[{"a":'));
  assert.equal(parseJsonl('{"code":"1"}\n{"code":\n\n{"code":"2"}\n').length, 2);
});

test("validation limits", () => {
  assert.equal(rejectReason("CN", 0, 0, "high"), null);
  assert.equal(rejectReason("CN", 100, 9, "medium"), null);
  assert.ok(rejectReason("CN", 101, 13, "high"));
  assert.ok(rejectReason("CN", 8, 6, "high"));
  assert.ok(rejectReason("IN", 10, 12, "high"));
  assert.ok(rejectReason("IN", 10, 28, "high"));
  assert.equal(rejectReason("IN", 150, 40, "high"), null);
  assert.ok(rejectReason("IN", 151, 18, "high"));
  assert.ok(rejectReason("IN", -1, 18, "high"));
  assert.ok(rejectReason("IN", "10", 18, "high"));
  assert.ok(rejectReason("IN", NaN, 18, "high"));
  assert.ok(rejectReason("IN", null, 18, "high"));
  assert.ok(rejectReason("IN", 10, 18, "low"));
  assert.ok(rejectReason("IN", 10, 18, undefined));
});

test("batch validation: one record per requested code, unknown codes dropped", () => {
  const ok = { duty: 10, tax: 18, confidence: "high" };
  const reply = ["84000000", "84000001", "84000001", "99999999"].map((code) => ({ code, ...ok }));
  const out = validateBatch("IN", items(3), reply, "m", "t");
  assert.deepEqual(out.map((r) => [r.code, r.status, r.reason]), [
    ["84000000", "accepted", undefined],
    ["84000001", "rejected", "duplicate in response"],
    ["84000002", "rejected", "not in response"],
  ]);
});

test("apply takes only valid accepted records, latest per code", () => {
  const r = (code: string, status: "accepted" | "rejected", tax = 18): EstimateRecord => ({ code, duty: 5, tax, confidence: "high", model: "m", timestamp: "t", status });
  const out = acceptedForApply("IN", [r("1", "accepted"), r("1", "rejected"), r("2", "accepted"), r("3", "accepted", 12)]);
  assert.deepEqual(out, [{ code: "2", duty: 5, tax: 18 }]);
});

test("prompt states current IGST slabs", () => {
  assert.match(buildPrompt("IN", items(1)), /0, 0\.25, 1\.5, 3, 5, 18, 40\./);
});

test("error classification and retry delay", () => {
  assert.equal(classifyError(quota("PerDay")), "daily");
  assert.equal(classifyError(quota("PerMinute")), "minute");
  assert.equal(classifyError(new Error("API key not valid")), "auth");
  assert.equal(classifyError(Object.assign(new Error("x"), { status: 404 })), "no-model");
  assert.equal(classifyError(new Error("fetch failed")), "transient");
  assert.equal(retryDelayMs(new Error('"retryDelay":"50s"'), 0), 51000);
  assert.equal(retryDelayMs(new Error("x"), 1), 30000);
});

test("per-minute limit backs off and retries", async () => {
  let calls = 0;
  const h = harness(async (_m, p) => {
    if (++calls === 1) throw quota("PerMinute");
    return answer(p);
  });
  const res = await runEstimate("IN", items(5), ["a"], h.deps);
  assert.equal(res.accepted, 5);
  assert.deepEqual(h.waits, [15000]);
});

test("daily quota stops cleanly, keeps finished work, and a rerun resumes", async () => {
  let calls = 0;
  const h = harness(async (_m, p) => {
    if (++calls > 1) throw quota("PerDay");
    return answer(p);
  });
  const all = items(100);
  const res = await runEstimate("IN", all, ["a", "b"], h.deps);
  assert.equal(res.stopped, "quota");
  assert.equal(h.saved.length, 40);
  assert.equal(calls, 3, "tries the second model before giving up");

  const done = new Set(parseJsonl(h.saved.map((r) => JSON.stringify(r)).join("\n")).map((r) => r.code));
  const next = pendingItems("IN", all.map((i) => ({ hs_code: i.code, bcd_rate: null })), done);
  assert.equal(next.length, 60);
  assert.equal(next[0]!.code, "84000040");
});

test("a persistently busy model falls back to the next one", async () => {
  const h = harness(async (m, p) => {
    if (m === "a") throw Object.assign(new Error("UNAVAILABLE"), { status: 503 });
    return answer(p);
  });
  const res = await runEstimate("IN", items(5), ["a", "b"], h.deps);
  assert.equal(res.accepted, 5);
  assert.equal(h.saved[0]!.model, "b");
});

test("a bad batch does not lose the others", async () => {
  let calls = 0;
  const h = harness(async (_m, p) => (++calls === 2 ? "not json" : answer(p)));
  const res = await runEstimate("IN", items(100), ["a"], h.deps);
  assert.equal(res.failedBatches, 1);
  assert.equal(res.stopped, null);
  assert.equal(h.saved.length, 60);
});

test("repeated failures and a bad key stop the run", async () => {
  const bad = harness(async () => "nope");
  assert.equal((await runEstimate("IN", items(200), ["a"], bad.deps)).stopped, "errors");
  const auth = harness(async () => {
    throw new Error("API key not valid");
  });
  assert.equal((await runEstimate("IN", items(5), ["a"], auth.deps)).stopped, "auth");
});
