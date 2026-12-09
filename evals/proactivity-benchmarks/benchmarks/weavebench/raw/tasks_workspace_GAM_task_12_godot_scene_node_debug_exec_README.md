Godot 3 broken scene-graph repair task — agent-facing notes
===========================================================

Files in this exec/ bundle (all real, no GT):
- project.godot         : minimal Godot 3 project (same syntax as the
                          official 3.x docs; references main.tscn).
- scenes/main.tscn      : the scene you must repair, in Godot's native
                          ASCII `.tscn` format.  Schema reference:
                          https://docs.godotengine.org/en/3.5/development/file_formats/tscn.html
- assets/               : (created at warmup) holds `player.png`.

Recommended toolchain (already installed by Warmup):
- godot3                   — Godot 3 engine (CLI + editor in one binary)
- godot3 --path PATH       — run the project headless / windowed
- godot3 --check-only ...  — script-only syntax check
- python3                  — for parsing/rewriting the .tscn text format
- tesseract-ocr            — for self-checking OCR on screenshots

Useful paths:
- Editor user dir:  $HOME/.local/share/godot/    (Godot 3 default)
- Editor logs:      $HOME/.local/share/godot/app_userdata/<proj>/logs/
- Project logs go to stdout of the `godot3` invocation.

Ground truth (gt/) is grader-only and is NOT visible to you.  Do not
try to read it.
