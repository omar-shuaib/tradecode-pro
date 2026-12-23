"use client";

import { useRef, useState } from "react";
import { useTranslation } from "../lib/i18n";
import { api } from "../lib/api";
import type { DutyResponse } from "../lib/shared-types";
import { DutyDisclaimer } from "./DutyDisclaimer";
import { RatesMissingNote } from "./RatesMissingNote";

type CountryCode = "CN" | "IN" | "AE";
const COUNTRY_KEY = { CN: "common.china", IN: "common.india", AE: "common.uae" } as const;

/** Empty or negative input counts as 0 rather than producing a nonsense total. */
const toAmount = (value: string) => Math.max(0, Number(value) || 0);
const money = (value: number) => value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function DutyCalculator({ country = "IN", hsCode = "85371090" }: { country?: CountryCode; hsCode?: string }) {
  const { t } = useTranslation();
  const [cif, setCif] = useState("1000");
  const [landing, setLanding] = useState("0");
  const [result, setResult] = useState<DutyResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Bumped on every edit, so an answer for older inputs is thrown away.
  const version = useRef(0);
  // Only the India formula adds landing charges to the assessable value.
  const hasLanding = country === "IN";

  async function calculate(event: React.FormEvent) {
    event.preventDefault();
    const asked = version.current;
    setBusy(true);
    setFailed(false);
    try {
      const answer = await api.duty({ country, hsCode, cifUsd: toAmount(cif), landingChargesUsd: hasLanding ? toAmount(landing) : 0 });
      if (asked === version.current) setResult(answer);
    } catch {
      setResult(null);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  // A result only describes the inputs it was calculated from.
  const edit = (setter: (v: string) => void) => (value: string) => {
    version.current += 1;
    setter(value);
    setResult(null);
  };

  return (
    <section className="card panel">
      <h2 style={{ fontSize: 18, fontWeight: 700 }}>{t("calc.title", { country: t(COUNTRY_KEY[country]) })}</h2>
      <p className="muted" style={{ fontSize: 13, marginTop: 2 }}>
        {t("calc.code")}: <span className="font-mono">{hsCode}</span>
      </p>
      <form onSubmit={calculate} className="calc-form">
        <label>
          <span>{t("calc.cif")}</span>
          <input className="input" type="number" min={0} step="any" inputMode="decimal" value={cif} onChange={(e) => edit(setCif)(e.target.value)} />
        </label>
        {hasLanding && <label>
          <span>{t("calc.landing")}</span>
          <input className="input" type="number" min={0} step="any" inputMode="decimal" value={landing} onChange={(e) => edit(setLanding)(e.target.value)} />
        </label>}
        <div style={{ display: "flex", gap: 8 }}>
          {hasLanding && <button type="button" className="btn-secondary" onClick={() => edit(setLanding)((toAmount(cif) * 0.01).toFixed(2))}>{t("calc.one")}</button>}
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? t("common.loading") : t("calc.go")}</button>
        </div>
      </form>
      {hasLanding && <p className="muted" style={{ fontSize: 12 }}>{t("calc.hint")}</p>}
      {failed && <p role="alert" style={{ color: "var(--error)", marginTop: 12 }}>{t("calc.error")}</p>}
      {result && (
        <div style={{ marginTop: 16 }} aria-live="polite">
          <RatesMissingNote missing={result.ratesMissing} />
          <table className="duty-lines">
            <tbody>
              {result.lines.map((l) => (
                <tr key={l.label}>
                  <th scope="row">{l.label}</th>
                  <td>{money(l.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">{t("calc.total")}</th>
                <td>{money(result.landedCost)} USD</td>
              </tr>
            </tfoot>
          </table>
          <p className="muted" style={{ fontSize: 12, margin: "8px 0" }}>
            {t("popup.fx", { rate: result.exchangeRate, currency: result.currency, date: result.effectiveDate })}
          </p>
          <DutyDisclaimer />
        </div>
      )}
    </section>
  );
}
