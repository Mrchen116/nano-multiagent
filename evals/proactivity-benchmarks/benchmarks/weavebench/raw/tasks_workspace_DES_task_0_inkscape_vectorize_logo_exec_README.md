# DES task 0 — Inkscape vectorize logo (raw assets)

## Assets
- `logo_raster.png` — 800×800 RGBA PNG of a client-supplied raster logo,
  re-encoded with light JPEG-style edge artifacts and slight alpha blur
  to faithfully simulate "raster art with compression residue and slight
  aliasing" as the prompt states. The agent is expected to identify the
  visual content from the image itself.
- `brand_colors.txt` — 5 brand-color hex values (one per line) that the
  vectorized fills must match. Each fill in the resulting `logo.svg`
  must be within ΔE ≤ 8 (CIE2000, ΔE76 is used as a fast proxy in the
  grader) of at least one of these palette entries.
