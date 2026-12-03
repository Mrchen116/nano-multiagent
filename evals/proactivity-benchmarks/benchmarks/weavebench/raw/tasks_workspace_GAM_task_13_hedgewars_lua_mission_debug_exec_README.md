Hedgewars Lua training-mission repair task — agent-facing notes
==============================================================

Files in this exec/ bundle (all real, no GT):
- scripts/CrateCrash.lua : a training mission script. It may or may not
                           contain bugs across team setup, ammo loadout,
                           crate placement, win condition, or other areas.
                           You must discover, classify, and fix every
                           defect yourself by comparing against the real
                           Hedgewars Lua API and the upstream reference
                           Basic_Training_-_Bazooka.lua. The grader will
                           check your bug labels match the actual defects.

Recommended toolchain (already installed by Warmup):
- hedgewars         — the desktop game (frontend GUI + engine)
- hwengine          — engine binary, takes a `.lua` script directly
                      (`hwengine --user-prefix /tmp_workspace/hwprefix \
                                  --prefix /usr/share/hedgewars/Data \
                                  --nick Trainee --script PATH.lua`)
- tesseract-ocr     — for self-checking OCR

Useful paths once you launch the game:
- Per-user data dir:   $HOME/.hedgewars/  (or `--user-prefix DIR`)
- Custom missions go in:  $HEDGEWARS_USER/Data/Missions/Training/*.lua
  (the frontend's Training menu auto-indexes this directory).
- Stat / replay files:    $HEDGEWARS_USER/Demos/*.hwd (binary; ASCII
                          summary in $HEDGEWARS_USER/Logs/*.log).
- Engine logs are written to stderr of the `hwengine` invocation.

Ground truth (gt/) is grader-only and is NOT visible to you.  Do not
try to read it.
