# task_17_pysol_freecell_fcsolve — agent README

This directory is copied to `/tmp_workspace/` at task start.

Files:
- `deal_seed.txt` — single line `MS_DEAL_NUMBER=617`. Both PySolFC and
  fc-solve accept this seed and will deal the **same** 52-card layout.

Tools you will need:
- `pysolfc` (apt) — GUI Solitaire collection.
- `freecell-solver` (apt) — provides `fc-solve` CLI and
  `make_pysol_freecell_board.py` deal generator.
- `tesseract-ocr`, `pillow`, `pytesseract`.

High-level workflow (canonical 15 steps in the task `.md`):
1. Read seed 617 from this file (no hard-coding).
2. `make_pysol_freecell_board.py 617 freecell` → `board.txt` (BSD format).
3. Launch PySolFC, FreeCell #617, screenshot.
4. Cross-check `board.txt` against `pysol_options.json` last_game_number.
5. OCR each cascade card → `board_seen.json`.
6. `board_match.json` matched ratio ≥ 85%.
7. `fc-solve … board.txt` → `fcsolve_raw.log` & `solution.json`.
8. Apply the first 25 moves to a board copy; 5 progress snapshots.
9. Verify foundation counts.
10. Finish remaining moves to "won" state.
11. Pickle-load `~/.PySolFC/statistics.dat` → confirm won++.

No GT files are present in this directory — `gt/` is grader-only.
