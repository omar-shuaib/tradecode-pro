"""Extract China's official import tariff PDF to data/official/cn-tariff-2026.csv.

  python -I scripts/extract-cn-tariff.py tariff2026.pdf out.csv     (needs PyMuPDF)

Source: MOF, State Council Tariff Commission Announcement 2025 No. 12
https://gss.mof.gov.cn/gzdt/zhengcefabu/202512/t20251231_3981044.htm
sha256 76af4db0b3af966ef4f95f4ffc6b4b2e34f1a95ef47f68e7299670a18b337d57

Each rate is matched to its code by position on the page (same line, inside the
MFN column), then the printed row numbers are used to prove no row was missed.
"""
import csv, re, sys
import pymupdf

CODE = re.compile(r"^(ex)?(\d{4}\.?\d{4})")
RATE = re.compile(r"(\d+(?:\.\d+)?)?([①-⑳])?(?:∆(\d+(?:\.\d+)?)?([①-⑳])?)?")

rows, partial = [], set()
for page in pymupdf.open(sys.argv[1]):
    words = page.get_text("words")
    for x0, y0, x1, y1, text, *_ in words:
        m = CODE.match(text)
        if not m or not 55 < x0 < 72:
            continue
        code, cy = m[2].replace(".", ""), (y0 + y1) / 2
        if m[1]:  # "ex": only some goods under the code have this rate
            partial.add(code)
            continue
        line = sorted((w[0], w[2], w[4]) for w in words if w[1] - 1 < cy < w[3] + 1 or abs((w[1] + w[3]) / 2 - cy) < 3)
        seq = "".join(t for a, b, t in line if a < 60 and b < 63)
        if not seq.isdigit():
            continue
        rate = "".join(t for a, b, t in line if a > 222 and b < 275)
        name = "".join(t for a, _, t in line if 99 < a < 224)
        rows.append((int(seq), code, rate, re.sub(r"^-+", "", name)))

assert [r[0] for r in rows] == list(range(1, len(rows) + 1)), "row numbers have gaps"
assert len({r[1] for r in rows}) == len(rows), "duplicate codes"

with open(sys.argv[2], "w", encoding="utf-8", newline="") as f:
    out = csv.writer(f, lineterminator="\n")
    out.writerow(["code", "mfn", "temporary", "footnote", "partial", "name_zh"])
    for _, code, rate, name in rows:
        m = RATE.fullmatch(rate)
        assert m and rate, (code, rate)
        mfn, note, temporary, _ = m.groups()
        # No number: the duty is per kg / tonne / m2. A number plus a note: a tariff-quota code.
        kind = "specific" if not mfn or ("∆" in rate and temporary is None) else "quota" if note else ""
        out.writerow([code, mfn or "", temporary or "", kind, "1" if code in partial else "", name])
print(len(rows), "rows,", len(partial), "codes with part rates")
