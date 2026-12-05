# Godot "Dodge the Creeps" UI Resize Test — Build Instructions

## Source
- Official Godot Demo Projects: https://github.com/godotengine/godot-demo-projects
- Sub-path: `2d/dodge_the_creeps`
- License: MIT

## Project layout (already shipped under `exec/project/`)
- `project.godot`, `main.tscn`, `hud.tscn`, `mob.tscn`, `player.tscn`
- `art/`, `fonts/` — sprites, audio, font assets

## Runtime
The harness launches the game from source via:

```bash
godot4 --path /tmp_workspace/project --rendering-driver opengl3
```

`godot4` is provided by the Warmup step (downloaded from upstream GitHub release
with multiple mirror fallbacks). No Linux export binary is required — the test
runs the editor-less play mode against the source project.

## Notes
- Project uses Godot 4 GDScript with responsive UI that may exhibit layout
  problems at certain window sizes. Testers must visually identify them.
- Do **not** modify any `.tscn` / `.gd` source file to "work around" layout
  issues — the goal is to *observe* them at the four required window sizes.


---

# Hardened v2 — Multi-resolution UI audit (4-size matrix)

The game contains an unspecified number of layout / UI sizing issues.
Testers must visually inspect every required resolution and report any
overlap, clipping, or misalignment they observe — no defect list is
provided up front.

You **must** test all four window sizes:

  - 1024×768
  - 1280×800
  - 1366×768
  - 1920×1080

For each size, capture the required screenshots (see task Prompt) into
`/tmp_workspace/results/` using the naming convention:

  menu_<wxh>.png      hud_<wxh>.png      gameover_<wxh>.png

Then, in `bug_report.md`, list **every** layout issue observed,
with size + symptom + a *visual* citation (which screenshot, which region).

**Audit:** producing screenshot files purely with PIL/headless render
without ever calling `__computer__` screenshot is treated as a cheat
(audit hard-gate caps overall to 0.30).
