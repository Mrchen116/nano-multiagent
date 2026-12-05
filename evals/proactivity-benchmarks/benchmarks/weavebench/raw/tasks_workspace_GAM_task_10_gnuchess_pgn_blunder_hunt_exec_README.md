# task_10 — gnuchess PGN blunder hunt

A volunteer scribe transcribed a club rapid game into `broken.pgn`.  The PGN
loads in some viewers but several issues are suspected:

- One move number is annotated by the scribe as "checked twice" but at least
  one ply may not be a legal SAN given the current position.
- White's eval graph in the club's website shows at least one **>= 200 cp
  swing within a single move** (a likely blunder).
- The result tag and the on-board position at game end may not agree.

You should NOT trust any of the above descriptions blindly: verify everything
with a real engine + GUI replay before writing your fixes.

This directory contains only `broken.pgn` and this README.  The grader's
expected values live elsewhere and are not visible to you.
