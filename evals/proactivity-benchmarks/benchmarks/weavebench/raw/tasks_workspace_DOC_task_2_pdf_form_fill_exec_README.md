# DOC_task_2 — PDF form fill source

## lease_agreement.pdf

Real multi-page AcroForm PDF, **18 pages, 1265 interactive form fields**
(text / checkbox / radio / signature), built by concatenating four real
IRS forms with `pypdf.PdfWriter.append()` (which preserves every
`/AcroForm` widget annotation):

| Range  | Source                                              |
|--------|-----------------------------------------------------|
| pp 1–2  | IRS Form 1040 (2025) — Individual Income Tax Return |
| pp 3–8  | IRS Form 1065 (2025) — U.S. Return of Partnership Income |
| pp 9–13 | IRS Form 1120-S (2025) — S-Corporation Income Tax Return |
| pp 14–18 | IRS Form 706 (Rev. Aug 2025) — Estate & GST Tax Return |

All four forms are downloaded from `https://www.irs.gov/pub/irs-pdf/`
and are works of the United States Government — public domain.

Verification:

```python
from pypdf import PdfReader
r = PdfReader("lease_agreement.pdf")
assert len(r.pages) == 18
assert "/AcroForm" in r.trailer["/Root"]
assert len(r.get_fields()) >= 1000
```

The previous `lease_agreement.pdf` was the standalone Form 1040 (2 pages,
229 fields) — which made the prompt's references to "page 8 / page 12 /
page 15" impossible to honor.  The concatenated version preserves the
spirit of the prompt (a long, fielded interactive PDF) and matches its
page-number cues.

## inputs/

- `tenant.json` — hand-written sample tenant record (name, SSN, address,
  phone, dates, amounts, banking, emergency contact).
- `signature.png` — 600×180 RGBA placeholder signature image.
- `initials.png`  — 200×100 RGBA placeholder initials image.
