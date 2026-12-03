# DOC_task_1 — Impress pitch deck source

## draft.odp

A 14-slide ODF v1.2 Presentation containing only the *content* (titles +
one bullet per slide) of a fictional "WildClaw — Series A Pitch Deck",
intentionally rendered with the LibreOffice default white-background /
black-Liberation-Sans look so that the prompt's beautification task has
real "before" material to operate on.

The 14 slide titles, in order:

1. WildClaw — Series A Pitch Deck
2. The Problem
3. Our Solution
4. Why Now?
5. Total Addressable Market
6. Product Demo
7. Traction
8. Business Model
9. Roadmap
10. Competition
11. Team
12. Financials
13. The Ask
14. Thank You

`zipfile` shows the file is a clean ODF v1.2 package (mimetype +
content.xml + styles.xml + meta.xml + META-INF/manifest.xml) with 14
`<draw:page>` elements, one title + one body `<text:p>` per slide, and
14 empty `<presentation:notes>` placeholders (agent fills ≥30 chars).

## inputs/team_photo.jpg

CC0 placeholder horizontal "team photo" (1600×1067, gradient background
with 5 stylized silhouettes + caption). Replace at will when authoring
real fixture; current file satisfies the prompt's "横向 team 合影 / 居中
60% 宽度" semantics for layout testing.

## inputs/logo.png

CC0 placeholder brand logo (256×256 transparent PNG, blue circle with
"WC" monogram). Used by the master-slide bottom-left logo step.

## Removed asset

`draft.odp.empty_stub.bak` — earlier empty-presentation stub kept as
historical reference; runtime ignores it.
