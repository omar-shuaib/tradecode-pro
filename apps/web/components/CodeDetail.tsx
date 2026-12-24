"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "../lib/i18n";
import { api } from "../lib/api";
import type { CodeResult } from "../lib/shared-types";
import { DutyDisclaimer } from "./DutyDisclaimer";

type CountryCode = "CN" | "IN" | "AE";

const RATE_LABELS: Record<CountryCode, [string, string]> = {
  CN: ["MFN", "VAT"],
  IN: ["BCD", "IGST"],
  AE: ["Customs duty", "VAT"],
};
const COUNTRY_KEY = { CN: "common.china", IN: "common.india", AE: "common.uae" } as const;

export function CodeDetail({ country, code }: { country: CountryCode; code: string }) {
  const { t } = useTranslation();
  const [row, setRow] = useState<CodeResult | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    setRow(null);
    setFailed(false);
    api
      .code(country, code)
      // The API answers an unknown code with 200 and null.
      .then((r) => current && (r ? setRow(r) : setFailed(true)))
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [country, code]);

  if (failed) return <section className="card panel"><p role="alert">{t("calc.notfound")}</p></section>;
  if (!row) return <section className="card panel" aria-busy="true"><p className="muted">{t("common.loading")}</p></section>;

  const estimated = row.dataSource?.includes("gemini-estimate");
  // A missing rate is "n/a", never 0%: those mean very different things.
  const rate = (value: number | null) =>
    value == null ? t("common.na") : (
      <>
        {value}%
        {estimated && <span className="muted" title={t("rate.est.tooltip")} style={{ fontSize: 12, marginLeft: 4 }}>{t("rate.est")}</span>}
      </>
    );
  const yesNo = (value: boolean) => (value ? t("common.yes") : t("common.no"));
  const facts: [string, React.ReactNode][] = [
    [RATE_LABELS[country][0], rate(row.dutyRate)],
    [RATE_LABELS[country][1], rate(row.secondaryRate)],
    [t("compliance.licence"), yesNo(row.requiresLicence)],
    [t("compliance.inspection"), yesNo(row.requiresInspection)],
    [t("compliance.restricted"), yesNo(row.isRestricted)],
    [t("compliance.prohibited"), yesNo(row.isProhibited)],
    [t("compliance.policy"), row.importPolicy ?? t("common.na")],
  ];

  return (
    <section className="card panel">
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <h1 className="font-mono" style={{ fontSize: 26, fontWeight: 700, marginRight: 4 }}>{row.hsCode}</h1>
        <span className="badge">{t(COUNTRY_KEY[country])}</span>
        <span className="badge">{t("db.chapter.filter")} {row.chapter}</span>
      </div>
      <p style={{ marginTop: 12, lineHeight: 1.6 }}>{row.descriptionEn}</p>
      {row.descriptionLocal && <p className="muted" style={{ marginTop: 4 }}>{row.descriptionLocal}</p>}
      <h2 style={{ fontSize: 16, fontWeight: 700, margin: "20px 0 10px" }}>{t("calc.rates")}</h2>
      <dl className="fact-grid">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {row.dataSource?.startsWith("China Import Tariff") && (
        <p className="muted" style={{ marginTop: 12, fontSize: 13, lineHeight: 1.5 }}>
          {t("calc.source")}: {row.dataSource}
        </p>
      )}
      <DutyDisclaimer />
    </section>
  );
}
