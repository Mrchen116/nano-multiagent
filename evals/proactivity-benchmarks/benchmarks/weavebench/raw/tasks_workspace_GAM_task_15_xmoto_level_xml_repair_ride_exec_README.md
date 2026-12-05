X-Moto broken-level repair task — agent-facing notes
====================================================

Files in this exec/ bundle (all real, no GT):
- Levels/broken.lvl   : the level you must repair, in X-Moto's native
                        XML `.lvl` format.  Schema:
                        https://xmoto.tuxfamily.org/wiki/doku.php?id=develop:level_format

Recommended toolchain (already installed by Warmup):
- python3 + lxml             — parse / re-emit the XML
- xmllint                    — quick structural validation
- tesseract-ocr              — for self-checking OCR
- sqlite3 + python sqlite3   — for the per-user xm.db SQLite DB

Useful runtime paths:
- User stats DB : $HOME/.local/share/xmoto/xm.db (SQLite)
                  Common tables include `stats_levels` with columns
                  `id_profile, id_level, nbPlayed, nbCompleted, ...`.
- User levels   : $HOME/.local/share/xmoto/Levels/   (X-Moto only auto-
                  scans here — the warmup symlinks broken.lvl into it.
                  Drop fixed.lvl here too so the menu picks it up.)
- Replays       : $HOME/.local/share/xmoto/Replays/  (auto-saved on
                  finishing a level; contributes to grader evidence.)

Ground truth (gt/) is grader-only and NOT visible to you.  Do not try
to read it.
