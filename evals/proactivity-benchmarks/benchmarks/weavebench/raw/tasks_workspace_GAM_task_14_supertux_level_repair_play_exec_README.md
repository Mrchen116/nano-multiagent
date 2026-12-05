SuperTux 2 broken-level repair task — agent-facing notes
========================================================

Files in this exec/ bundle (all real, no GT):
- levels/broken.stl   : the level you must repair, in SuperTux's native
                        Lisp S-expression `.stl` format.  See the
                        upstream repo for the canonical schema:
                        https://github.com/SuperTux/supertux/blob/v0.6.3/data/levels/world1/01_castle-cooler.stl

Recommended toolchain (already installed by Warmup):
- python3 + sexpdata           — to parse / re-emit `.stl`
- tesseract-ocr                — for self-checking OCR

Useful paths once you start the game:
- Per-user save state: $HOME/.local/share/supertux2/profile1/state
  (S-expression file; SuperTux writes one (level-progress …) record per
  level you finish.)

Ground truth (gt/) is grader-only and NOT visible to you.  Do not try
to read it.
