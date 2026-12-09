# task_16_kmahjongg_pair_solver — agent README

This directory is copied to `/tmp_workspace/` at task start.

Files:
- `layouts/broken_dragon.layout` — synthetic KMahjongg layout in real
  `[KMahjonggLayout]` KConfig text format, 5 layers × 32×16 grid.
  It has **3 structural bugs** injected on purpose; the grader does
  **not** ship the bug coordinates.

Workflow summary (see the task `.md` for the canonical 15-step list):
1. Parse the `.layout` and characterise the 3 bugs.
2. Load it in `kmahjongg` GUI to confirm the deal failure.
3. Edit & save `fixed_dragon.layout` with all 3 bugs cleared.
4. Re-deal in `kmahjongg`, take a screenshot OCR check.
5. Screenshot every face-up tile, cluster suits via phash.
6. Backtracking solver → ≥ 12 pairs plan.
7. Dump `~/.config/kmahjonggrc`, write `report.json` / `summary.md`.

No GT files are present in this directory — `gt/` is grader-only.

## Anti-fabrication notes (hardened grader)

The grader cross-checks JSON outputs against real on-disk artifacts:

- `tile_faces.json` entries must use **≥16-hex-char phash** strings AND
  their `(x,y,z)` coordinates must match the upper-left corners of '1'
  cells from your own `fixed_dragon.layout`. Random JSON without
  coordinate alignment will fail `tile_face_phash_present`.
- The grader requires **≥18 distinct phash values** across tiles.
- `kconfig_state.json` declaring `Layout=fixed_dragon` + `GameNumber=424242`
  alone caps `kconfig_state_ok` at 0.4. Full credit requires the live
  `~/.config/kmahjonggrc` (or `/root/.config/kmahjonggrc`) to actually
  contain those values — i.e. you must really launch kmahjongg and
  load+save the fixed deal.
- The GUI hard gate now needs **≥6 of 7** PNG screenshots
  (`view_kmahjongg_menu.png`, `view_broken_deal.png`, `view_fixed_deal.png`,
  `view_after_play.png`, `view_progress_{1,2,3}.png`) AND
  `fixed_deal_ocr == 1.0`. Otherwise the score is capped at 0.4.

## Additional layout fixtures

- `layouts/decoy_phoenix.layout` — odd-looking but **structurally valid**.
  It has 0 orphan corners, 0 stacked collisions, and an even tile count.
  Your `bugs.json` for this layout must report all three bug categories
  as `false`.
- `layouts/broken_tortoise.layout` — second broken layout that adds a
  **truncated row** anomaly category. The canonical 3 bug categories
  (`bug_orphan_corner`, `bug_stacked_collision`, `bug_odd_tile_count`)
  are still scored; if you choose to report extra anomalies, set
  `bug_truncated_row=false` explicitly only for the original
  `broken_dragon.layout` (which has no truncated rows).
