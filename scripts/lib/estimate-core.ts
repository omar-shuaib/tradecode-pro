/** Pure logic for estimate-rates-gemini.ts: no file, network or DB access (all injected). */

export type Country = "CN" | "IN";
export type Item = { code: string; desc: string };
export type EstimateRecord = {
  code: string;
  duty: number | null;
  tax: number | null;
  confidence: string | null;
  model: string;
  timestamp: string;
  status: "accepted" | "rejected";
  reason?: string;
};

export const BATCH_SIZE = 40;
export const PRIORITY_CHAPTERS = ["84", "85", "29", "72", "39", "87", "90"];
export const DUTY_MAX: Record<Country, number> = { CN: 100, IN: 150 };
export const TAX_RATES: Record<Country, number[]> = {
  CN: [0, 9, 13],
  // IGST on goods after the 22 Sep 2025 reform (12% and 28% removed; the last 28% schedule,
  // tobacco, was omitted on 1 Feb 2026). Notification 9/2025-IT(Rate) as amended by 19/2025.
  IN: [0, 0.25, 1.5, 3, 5, 18, 40],
};

/** Seed rows -> codes that still need a rate, deduplicated, priority chapters first. */
export function pendingItems(country: Country, rows: Record<string, unknown>[], attempted: Set<string>): Item[] {
  const codeKey = country === "CN" ? "hs_code_8" : "hs_code";
  const rateKey = country === "CN" ? "mfn_duty_rate" : "bcd_rate";
  const byCode = new Map<string, Item>();
  const rated = new Set<string>();
  for (const row of rows) {
    const code = String(row[codeKey] ?? "");
    if (!code) continue;
    if (row[rateKey] != null) rated.add(code);
    byCode.set(code, { code, desc: shortDesc(String(row.description_en ?? "")) });
  }
  return orderItems([...byCode.values()].filter((i) => !rated.has(i.code) && !attempted.has(i.code)));
}

/** India descriptions are "heading:...:subline"; keep the start of the heading and the last two parts. */
export function shortDesc(desc: string): string {
  const flat = desc.replace(/\s+/g, " ").trim();
  if (flat.length <= 300) return flat;
  const parts = flat.split(":");
  if (parts.length < 3) return flat.slice(0, 300);
  return `${parts[0]!.slice(0, 100)}: ${parts.slice(-2).join(":").slice(-200)}`;
}

export function orderItems(items: Item[]): Item[] {
  const rank = (code: string) => {
    const i = PRIORITY_CHAPTERS.indexOf(code.slice(0, 2));
    return i === -1 ? PRIORITY_CHAPTERS.length : i;
  };
  return [...items].sort((a, b) => rank(a.code) - rank(b.code) || a.code.localeCompare(b.code));
}

export function toBatches<T>(items: T[], size = BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** JSONL -> records. A half-written or garbled line is ignored, so its code is asked again. */
export function parseJsonl(text: string): EstimateRecord[] {
  const out: EstimateRecord[] = [];
  for (const line of text.split("\n")) {
    try {
      const r = JSON.parse(line);
      if (r && typeof r.code === "string") out.push(r);
    } catch {
      /* skip */
    }
  }
  return out;
}

export function buildPrompt(country: Country, batch: Item[]): string {
  const what =
    country === "CN"
      ? `China tariff line: "duty" = MFN import duty rate in % (0 to 100), "tax" = import VAT rate in % (13 or 9; 0 only if exempt).`
      : `India tariff line: "duty" = Basic Customs Duty (BCD) rate in % (0 to 150), "tax" = IGST rate in % under GST 2.0 (in force since 22 September 2025). The only valid IGST rates are ${TAX_RATES.IN.join(", ")}. The 12% and 28% slabs no longer exist.`;
  return (
    `For each ${what}\n` +
    `Return ONLY a JSON array with exactly one object per code: [{"code":"...","duty":number|null,"tax":number|null,"confidence":"high"|"medium"|"low"}].\n` +
    `Copy each code exactly. If you do not know a rate, use null. Do not guess.\n` +
    batch.map((i) => `${i.code} | ${i.desc}`).join("\n")
  );
}

/** Model text -> array. Throws if it is not a JSON array, so the batch is retried on a later run. */
export function parseResponse(text: string): unknown[] {
  const parsed = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  if (!Array.isArray(parsed)) throw new Error("response is not a JSON array");
  return parsed;
}

/** Why an estimate is unusable, or null if it is acceptable. */
export function rejectReason(country: Country, duty: unknown, tax: unknown, confidence: unknown): string | null {
  if (duty === null || tax === null) return "model returned null";
  if (typeof duty !== "number" || !Number.isFinite(duty) || typeof tax !== "number" || !Number.isFinite(tax)) return "not a number";
  if (confidence !== "high" && confidence !== "medium") return "low or missing confidence";
  if (duty < 0 || duty > DUTY_MAX[country]) return "duty out of range";
  if (!TAX_RATES[country].includes(tax)) return "invalid tax rate";
  return null;
}

/** Exactly one record per requested code. Codes the model invented are dropped. */
export function validateBatch(country: Country, batch: Item[], parsed: unknown[], model: string, timestamp: string): EstimateRecord[] {
  const answers = new Map<string, any[]>();
  for (const e of parsed as any[]) {
    const code = String(e?.code);
    answers.set(code, [...(answers.get(code) ?? []), e]);
  }
  const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : null);
  return batch.map(({ code }) => {
    const found = answers.get(code) ?? [];
    const e = found.length === 1 ? found[0] : undefined;
    const reason = !found.length ? "not in response" : !e ? "duplicate in response" : rejectReason(country, e.duty, e.tax, e.confidence);
    return {
      code,
      duty: num(e?.duty),
      tax: num(e?.tax),
      confidence: typeof e?.confidence === "string" ? e.confidence : null,
      model,
      timestamp,
      status: reason ? "rejected" : "accepted",
      ...(reason ? { reason } : {}),
    };
  });
}

/** Accepted records, one per code (latest wins), re-validated in case the file was edited. */
export function acceptedForApply(country: Country, records: EstimateRecord[]): { code: string; duty: number; tax: number }[] {
  const latest = new Map(records.map((r) => [r.code, r]));
  return [...latest.values()]
    .filter((r) => r.status === "accepted" && !rejectReason(country, r.duty, r.tax, r.confidence))
    .map((r) => ({ code: r.code, duty: r.duty!, tax: r.tax! }));
}

export type ErrorKind = "auth" | "no-model" | "daily" | "minute" | "transient" | "other";

export function classifyError(err: unknown): ErrorKind {
  const e = err as { status?: number; message?: string };
  const msg = String(e?.message ?? err);
  if (e?.status === 429 || /\b429\b|RESOURCE_EXHAUSTED|quota/i.test(msg)) return /per ?day|daily|limit: 0\b/i.test(msg) ? "daily" : "minute";
  if (e?.status === 401 || e?.status === 403 || /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(msg)) return "auth";
  if (e?.status === 404 || /NOT_FOUND|is not found|no longer available/i.test(msg)) return "no-model";
  if ((e?.status ?? 0) >= 500 || /UNAVAILABLE|overloaded|fetch failed|ECONNRESET|ETIMEDOUT|aborted|timed? ?out/i.test(msg)) return "transient";
  return "other";
}

export function retryDelayMs(err: unknown, attempt: number): number {
  const m = /retry(?:Delay"?\s*:\s*"| in )([\d.]+)s/i.exec(String((err as Error)?.message ?? err));
  const hinted = m ? Math.ceil(Number(m[1]) * 1000) + 1000 : 0;
  return Math.max(hinted, Math.min(15_000 * 2 ** attempt, 120_000));
}

export type RunDeps = {
  generate: (model: string, prompt: string) => Promise<string>;
  /** Persist one finished batch. */
  append: (records: EstimateRecord[]) => void;
  sleep: (ms: number) => Promise<unknown>;
  log: (msg: string) => void;
};
export type RunResult = {
  attempted: number;
  accepted: number;
  failedBatches: number;
  stopped: null | "quota" | "auth" | "unavailable" | "errors";
};

const MINUTE_RETRIES = 3;
// A busy model can stall for minutes; move to the next one quickly.
const BUSY_RETRIES = 1;
const MAX_FAILURES = 3;
export const PACE_MS = 5000;

/** Runs batches until done. A model that is out of quota, missing or persistently busy is dropped for the run. */
export async function runEstimate(country: Country, items: Item[], models: string[], deps: RunDeps): Promise<RunResult> {
  const available = [...models];
  const result: RunResult = { attempted: 0, accepted: 0, failedBatches: 0, stopped: null };
  const batches = toBatches(items);
  let consecutive = 0;
  let quotaHit = false;

  for (const [i, batch] of batches.entries()) {
    let records: EstimateRecord[] | null = null;
    let retries = 0;
    while (!records) {
      const model = available[0];
      if (!model) {
        result.stopped = quotaHit ? "quota" : "unavailable";
        return result;
      }
      try {
        const text = await deps.generate(model, buildPrompt(country, batch));
        records = validateBatch(country, batch, parseResponse(text), model, new Date().toISOString());
      } catch (err) {
        const kind = classifyError(err);
        const short = String((err as Error)?.message ?? err).replace(/\s+/g, " ").slice(0, 200);
        if (kind === "auth") {
          deps.log(`Gemini rejected the API key: ${short}`);
          result.stopped = "auth";
          return result;
        }
        if (retries < (kind === "minute" ? MINUTE_RETRIES : kind === "transient" ? BUSY_RETRIES : 0)) {
          const wait = retryDelayMs(err, retries++);
          deps.log(`${model}: ${kind === "minute" ? "rate limit" : "temporary error"}, waiting ${Math.round(wait / 1000)}s (${short})`);
          await deps.sleep(wait);
          continue;
        }
        if (kind !== "other") {
          quotaHit ||= kind === "daily" || kind === "minute";
          deps.log(`${model}: dropped for this run (${kind}: ${short})`);
          available.shift();
          retries = 0;
          continue;
        }
        deps.log(`batch ${i + 1}/${batches.length} failed, will be retried on the next run: ${short}`);
        break;
      }
    }
    if (records) {
      deps.append(records);
      consecutive = 0;
      result.attempted += records.length;
      result.accepted += records.filter((r) => r.status === "accepted").length;
      deps.log(`batch ${i + 1}/${batches.length} [${records[0]!.model}]: ${result.accepted} accepted of ${result.attempted} attempted`);
    } else {
      result.failedBatches++;
      if (++consecutive >= MAX_FAILURES) {
        result.stopped = "errors";
        return result;
      }
    }
    if (i < batches.length - 1) await deps.sleep(PACE_MS);
  }
  return result;
}
