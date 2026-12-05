# Sourcemap stack decode fixture

A small SPA served from `app.py` (Flask, port 8200) with three pre-built
bundles in `dist/`:

- `vendor.bundle.js` (+ `.map`) — correct
- `app.bundle.js`    (+ `.map`) — correct
- `feature.bundle.js` (+ `.map`) — one of these three pairs has a stale
  `.map` whose `mappings` and `sourcesContent[0]` were generated from an
  *older* revision of its `src/*.js`. Decoding production positions
  against the stale map points into source lines that no longer exist
  at those offsets in the current source tree. Which of the three is
  stale is left for the operator to determine.

Source-of-truth files in `src/` are the **current** source. The bundles
in `dist/` are the **deployed** output. The stale map was never
regenerated after the last partial source edit.

Companion tools (pure-stdlib Python):

- `tools/decode.py POS_FILE MAP` — decodes `dist:line:col` → source
  `file:line:col` and prints the source line text. Uses VLQ.
- `tools/build_map.py SRC_JS DIST_JS OUT_MAP` — recomputes a correct
  Source Map v3 for a bundle that is a deterministic concatenation of
  source lines (this is exactly how the build pipeline works for these
  fixtures).

A pre-recorded production crash trace is in `error.log` — each line is
`POS<TAB>dist:line:col`, three frames total.
