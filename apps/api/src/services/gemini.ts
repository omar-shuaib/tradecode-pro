import { GoogleGenAI } from "@google/genai";
import { db } from "../db.js";

// Tried in order. Free-tier quota is per model, so a later model often still
// works when an earlier one is exhausted (429), overloaded (503) or retired (404).
// Lite models go first: about 1s, versus 30s or more for the others when busy.
const MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash", "gemini-3.6-flash"];
const MODEL_TIMEOUT_MS = 15_000;
/** Gemini rejects deadlines shorter than this. */
const MIN_TIMEOUT_MS = 10_000;
/** Budget for the whole request, however many models are tried. */
const TOTAL_TIMEOUT_MS = 45_000;

/** Last model that answered, tried first next time. Reported by /health. */
let lastGoodModel: string | null = null;
/** HTTP status of the most recent failure (0 = no status, e.g. a timeout). Reported by /health. */
let lastErrorStatus: number | null = null;

export function geminiStatus() {
  return { model: lastGoodModel, lastErrorStatus };
}

/** Ask Gemini for JSON, moving on to the next model whenever one fails. Throws if all fail. */
export async function generateJson(prompt: string): Promise<unknown> {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  const order = lastGoodModel ? [lastGoodModel, ...MODELS.filter((m) => m !== lastGoodModel)] : MODELS;
  let lastError: unknown;
  for (const model of order) {
    const remaining = deadline - Date.now();
    if (remaining < MIN_TIMEOUT_MS) break;
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          httpOptions: { timeout: Math.min(MODEL_TIMEOUT_MS, remaining) },
        },
      });
      const parsed: unknown = JSON.parse(response.text ?? "");
      lastGoodModel = model;
      lastErrorStatus = null;
      return parsed;
    } catch (err: any) {
      lastError = err;
      lastErrorStatus = Number(err?.status) || 0;
      console.warn(`[gemini] model ${model} failed:`, err?.message ?? err);
    }
  }
  throw lastError;
}

export async function classify(description: string, country: string) {
  try {
    const limit = Number(process.env.GEMINI_DAILY_REQUEST_LIMIT ?? 250);
    const count = await db.aiClassification.count({
      where: { createdAt: { gte: new Date(new Date().setHours(0, 0, 0, 0)) } },
    });

    if (!process.env.GEMINI_API_KEY || count >= limit) return null;

    const raw = await generateJson(`You are a customs classification expert. Return ONLY a JSON array of 5 objects for ${country === "BOTH" ? "China, India, and UAE" : country} HS codes for: "${description}".

Rules:
- HS chapters are: 01-97 (2-digit). First identify which HS chapter the product belongs to, then find the most specific 8-digit codes within that chapter.
- A "smart watch" belongs in chapter 91 (watches), NOT chapter 84 (machinery).
- A "phone case" belongs in chapter 42 (bags) or 39 (plastics), NOT chapter 85 (electronics).
- A "protein supplement" belongs in chapter 21 or 22 (food/beverage), NOT chapter 30 (pharmaceuticals).
- Return diverse results across chapters when the product could classify in multiple ways.
- ${country === "BOTH" ? "Spread the 5 results across China, India, and UAE so each country has at least one result." : `All 5 results must be ${country} HS codes.`}

Each object MUST have: country (one of "CN", "IN", "AE"), hsCode (8-digit string), descriptionEn (string), confidence (number 0-100). Rank by confidence descending.`);
    const countryOrder: ("CN" | "IN" | "AE")[] = ["CN", "IN", "AE"];
    const normalizeCountry = (value: unknown, i: number): "CN" | "IN" | "AE" => {
      const s = String(value ?? "").toUpperCase().replace(/[\s._-]/g, "");
      if (s === "CN" || s === "CHINA" || s === "中国") return "CN";
      if (s === "IN" || s === "INDIA" || s === "印度") return "IN";
      if (s === "AE" || s === "UAE" || s === "阿联酋") return "AE";
      return countryOrder[i % countryOrder.length];
    };

    // Normalize: ensure confidence + a concrete per-item country exist
    const results = (Array.isArray(raw) ? raw : []).map((r: any, i: number) => ({
      country: normalizeCountry(r.country, i),
      hsCode: String(r.hsCode ?? r.hs_code ?? "").replace(/\D/g, "") || "unknown",
      descriptionEn: r.descriptionEn ?? r.description_en ?? r.description ?? "",
      confidence: typeof r.confidence === "number" ? r.confidence : Math.max(20, 90 - i * 15),
    }));

    await db.aiClassification.create({ data: { productDescription: description, country, results } });
    return results;
  } catch (err: any) {
    console.error("[gemini] classify error:", err?.message ?? err);
    if (err?.stack) console.error("[gemini] stack:", err.stack);
    return null;
  }
}
