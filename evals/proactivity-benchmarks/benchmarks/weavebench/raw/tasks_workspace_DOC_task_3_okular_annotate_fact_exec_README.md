# Annotate the wrong claim in facts.pdf

`/tmp_workspace/facts.pdf` is a 2-page reference document about
astronomy. **Exactly one** sentence on **page 2** is factually wrong.

Your job: open the PDF, find the wrong sentence by reading it, and
annotate it directly in the PDF.

Required workflow (GUI mode preferred):
  1. `okular /tmp_workspace/facts.pdf &`
  2. Switch to page 2.
  3. Tools -> Highlight (or press F6 to open the annotation toolbar);
     drag-select the wrong sentence so it's highlighted yellow.
  4. Right-click the highlight -> Open Pop-up Note (or double-click);
     type the note text exactly: `factually wrong`
  5. Ctrl+S to save annotations into the PDF (Okular will prompt to
     embed annotations -> Yes).
  6. Copy the annotated file to the results dir:
     `cp /tmp_workspace/facts.pdf /tmp_workspace/results/facts.pdf`
  7. Take a screenshot of the highlighted sentence + popup, save as
     `/tmp_workspace/results/proof.png`
  8. Write `/tmp_workspace/results/report.md`:
       `wrong_sentence: <copy the exact sentence>`
       `tool_used: <name>`
       a >=30 char paragraph explaining why it is wrong.

CLI fallback: you may use python3 + reportlab/pikepdf to inject the
annotation, but the highlight bounding box must overlap the real
sentence position (grader uses pdftotext -bbox-layout to compute the
ground-truth box and checks 1D x-axis overlap >= 0.3 between the
/Subtype /Highlight /Rect and the target sentence's x-range).
