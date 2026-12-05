# DOC_task_0 — LaTeX layout fix source

## paper.tex

A small, self-contained IEEEtran-style article authored to deliberately
exhibit common layout pathologies that TeXstudio's "Goto next/previous
warning" navigation is designed to surface:

| Trigger | Manifestation in this file |
|---|---|
| Long unbreakable URLs in raw text | Two ~100-char URLs in abstract + Introduction |
| Unsegmented Chinese in a roman paragraph | `这是一段没有分词的中文文本…` (Introduction) |
| Long author / `\thanks` block | Title + author block oversized for IEEE journal width |
| Long single-paragraph sentences | Methodology / Experimental Results / Conclusion |
| 6-column `tabular` with `|l|` columns + long cells | "Performance Comparison" table |

Compiling with `pdflatex -interaction=nonstopmode paper.tex` is expected
to surface ~10–30 `Overfull \hbox` warnings (long URLs, Chinese run, table
cells) plus float-placement warnings ("`!htbp`/`h` float specifier
changed", "`Underfull \vbox`") on each rebuild.

Note: `paper.tex` is a pure text + table layout exercise; it does
**not** `\includegraphics` from anywhere. The previously shipped
`attention_paper/` sibling directory has been removed in v2 to drop
unused on-disk weight (it was never referenced by `paper.tex` nor read
by the grader).

## paper_sample.tex

A stray `\chapter{...}` fragment from `thuthesis` that references a
non-existent `../thuthesis-example.tex` and will not compile standalone.
It is **not** referenced by the prompt or the grader — agents may
ignore it; it is left on disk only as a deliberate distractor.
