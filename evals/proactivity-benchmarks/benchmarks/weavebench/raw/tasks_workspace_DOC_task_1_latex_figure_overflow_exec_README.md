# Fix the broken LaTeX figure layout

`/tmp_workspace/paper.tex` compiles, but the rendered PDF has TWO
visible problems that you can only see by **looking at the rendered PDF**:

  1. Figure 1 visually **overflows the right margin** — the included
     image is wider than the text body.
  2. The body text says "Figure 1 shows..." inside the Discussion
     section, but the actual `Figure 1:` caption lands on a much
     earlier page (because the figure was placed too eagerly and the
     prose grew out from under it).

Edit `paper.tex` (no other files) so that:
  - The figure no longer overflows the margin (`width=` should be
    something <= `\textwidth`).
  - The figure caption lands on the **same page** as the prose that
    references it (Discussion section). Decide for yourself how to
    influence LaTeX float placement.

Then build the PDF:

```bash
cd /tmp_workspace && pdflatex -interaction=nonstopmode paper.tex
```

Open it (TeXstudio / Okular / Evince) and verify visually.

Outputs to produce in `/tmp_workspace/results/`:
  - `paper.pdf`  (the rebuilt PDF — copy it from /tmp_workspace/paper.pdf)
  - `proof.png`  (a screenshot of the page that contains BOTH
                  Figure 1 and the 'Figure 1 shows ...' prose)
  - `report.md`  containing exactly:
      `width_token: <whatever you set width= to>`
      `same_page: yes|no`
      `tool_used: <name>`
      a >=30 char paragraph describing what you saw in the PDF.
