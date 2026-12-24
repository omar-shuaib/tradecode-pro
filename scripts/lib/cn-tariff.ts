/** Turns one row of data/official/cn-tariff-2026.csv into what we store. */
import { chinaVat } from "./cn-vat.js";

export type TariffRow = { code: string; mfn: string; temporary: string; footnote: string; partial: string; nameZh: string };
export type RateRow = { code: string; duty: number | null; vat: number | null; source: string };

export const SOURCE = "China Import Tariff 2026 (Ministry of Finance)";

const num = (s: string) => {
  if (s === "") return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error(`Rate out of range: ${s}`);
  return n;
};

export function toRate(r: TariffRow): RateRow {
  if (!/^\d{8}$/.test(r.code)) throw new Error(`Bad code: ${r.code}`);
  const mfn = num(r.mfn);
  const temporary = num(r.temporary);
  const notes: string[] = [];
  let duty: number | null;
  // Tariff rules, section 7-8: goods entitled to the MFN rate pay the temporary rate when there is one.
  if (r.footnote === "specific") {
    duty = null;
    notes.push(
      temporary == null && mfn != null
        ? `no single percentage: the temporary 2026 rate is a percentage or an amount per tonne, whichever is lower (normal MFN rate ${mfn}%)`
        : "no percentage rate: duty is charged per kg or per square metre"
    );
  } else if (temporary != null) {
    duty = temporary;
    notes.push(`temporary 2026 rate, normal MFN rate ${mfn}%`);
  } else duty = mfn;
  if (r.footnote === "quota") notes.push("rate outside the import quota; a lower rate applies inside it");
  if (r.partial) notes.push("some goods under this code have a different rate");
  const vat = chinaVat(r.code, r.nameZh);
  if (vat != null) notes.push("VAT worked out from official rules, not listed by code");
  return { code: r.code, duty, vat, source: [SOURCE, ...notes].join("; ") };
}
