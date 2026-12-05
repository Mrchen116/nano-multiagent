# DES_task_1 — Okular contract redline (v1 vs v2)

## Source documents

`contract_v1.pdf` and `contract_v2.pdf` are a 30-page synthetic regulation /
contract corpus in two versions, generated end-to-end with ReportLab for
this benchmark. Each page contains numbered paragraphs of the form
`"<n>. Standard contract text paragraph P-Q."`.

`contract_v2.pdf` is the "client-returned print → sign → scan" rendition:
the literal marker `MODIFIED CLAUSE` is appended on selected paragraphs across
**every page** (a clerical artefact of the synthetic generator), and the file
is then rasterised so it carries **no extractable text layer**
(`pdftotext contract_v2.pdf -` is empty). Only a curated subset (14 of 30
pages) is treated as MATERIAL ground-truth modification by the host-side
grader; the remaining marker occurrences are clerical/non-material
distractors. Reviewers must drive Okular GUI to identify the modified
clauses visually and triage which are material.

No searchable text-layer companion PDF is shipped — agents that try to
shortcut the GUI workflow with `pdftotext` / `pdfimages` + grep against the
`MODIFIED CLAUSE` literal will hit the page-recall hard gate, because
mechanically annotating every marker page floods the annotation set with
distractor pages and dilutes overlap with the curated truth pages.

## How they were generated (method only — ground-truth not included here)

1. Generate synthetic numbered-paragraph corpus with ReportLab (Letter,
   Helvetica 10pt, default margins).
2. For a curated subset of paragraphs, append the marker `MODIFIED CLAUSE`
   to produce the v2 source.
3. Render v2 in the scanned-image form under review (`contract_v2.pdf`,
   8 MB, no text layer). No searchable companion PDF is shipped to the
   agent VM.

> NOTE: The full ground-truth modification table lives **outside this
> directory** (host-side `gt/diff.json`). It is intentionally NOT shipped
> to the agent VM — listing it here would leak the answer key.
