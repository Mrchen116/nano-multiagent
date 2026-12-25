# feat-1152 Design Review Record

## Round 1 (2026-12-24)

- **Reviewer**: Independent `Gate 2 Design Reviewer` (`research` subagent)
- **Reviewed version**: `design.md` v1
- **Verdict**: `Changes Requested`

### Findings & Resolution in `design.md` v2

- **CRITICAL C1** (Agent Context & Security Leak: `inbox.ts`, `work.ts`, `tool-references.ts` passed raw `anchor` JSON including `css_selector`/`prefix`/`suffix`/`text_start`/`text_end` to the model):
  - **Resolved in v2**: Added `projectAttachmentAnnotationAnchorForAgent` / `projectAttachmentAnnotationForAgent` in `packages/product-contracts/src/chat.ts`, wired into `packages/personal-assistant/src/{inbox,tool-references}.ts` and `apps/im-server/src/work.ts` in Milestone `M1`, with dedicated projection tests.
- **CRITICAL C2** (HTML bridge injection appended at end of stream when no `<meta http-equiv="Content-Security-Policy">` exists + missing `<` → `\u003c` escaping in `window-bridge.ts`):
  - **Resolved in v2**: Added `apps/im-server/src/html-preview-bridge.ts` to `M1` to inject at the earliest safe head position (before meta CSP or before first `<script>` / after `<head>` / `<html>` / `<!doctype>`), and mandated `\u003c` escaping for all interpolated literals in `htmlPreviewBridgeScript()`.
- **CRITICAL C3** (`orphaned` vs scrolled offscreen, inner overflow scroller clipping, external-link hotspot click hijacking, SVG `className` crash & `CSS.escape` hijacking, `activateDocument()` replay race):
  - **Resolved in v2**: Specified exact `orphaned` vs `attached` + ancestor overflow `clipRect` + `inView` algorithm, disabled pointer events on `.chat-file-preview-html-hotspots` during element-pick mode, mandated `localName` + `classList` + pure-JS `cssEscape` fallback, and added state replay after `activateDocument()`.
- **CRITICAL C4** (Floating compose popover losing anchor on `<textarea>` focus clearing `window.getSelection()`, offscreen draft preservation / edge-pill outside-click exemption, iframe→host coordinate translation):
  - **Resolved in v2**: Added transient `__active-draft__` highlight/tracking across MD/PDF/HTML/Image, preserved state on offscreen with outside-click-exempt edge recovery pill, and explicitly defined iframe-local → host-viewport coordinate conversion.
- **CRITICAL C5** (`PdfArtifactView` 60Hz canvas/TextLayer thrashing, `ImageArtifactView` `"fit"`-to-100% 5× jump, WebKit cumulative `e.scale` & float readout, Image jump-to-pin geometry & `onLoad` deferral):
  - **Resolved in v2**: Specified CSS visual scaling + ~140ms / `gestureend` debounced PDF.js redraw, measured `"fit"` baseline `startZoom`, cumulative `startZoom * e.scale` with wheel suppression & `Math.round` display, exact `.artifact-image-stage` `scrollTo` formula + `onLoad` retry.
- **CRITICAL C6** (`scripts/contract-inventory/window-bridge.ts` rigid AST patterns + `M2`/`M3` file overlap in `G2`):
  - **Resolved in v2**: Mandated literal `postMessage({ ..., type: "<literal>" })` and `payload.type === "<literal>"` branches in `html-preview-bridge.ts`; restructured milestones into file-disjoint `M1` (`G1`) → parallel `M2` (MD/PDF/Image leaf modules) & `M3` (HTML sandbox bridge) (`G2`) → `M4` (shared UI integration & delta-specs) (`G3`).
- **WARNING W1–W5 & NOTES N1–N3**:
  - **Resolved in v2**: Capped `css_selector <= 600` + client UTF-8 byte budget guard; moved cross-field validation to outer `.superRefine()`; preserved boundary spaces on `prefix`/`suffix`; specified all `attachment-annotations.ts` helpers for `html-dom` and duplicate quotes; excluded `.katex-mathml` + `useLayoutEffect` unwrap cleanup; corrected Desktop workspace HTML scope; split dedicated `<= 400`-line test files; fixed exact delta-spec Requirement citations and `docs/specs/im/spec.md` summary update; added `annotation-text.ts` `label` fallback, PDF lazy-page jump handling, and UI copy/test cleanup.

## Round 2 (2026-12-24)

- **Reviewer**: Independent `Gate 2 Design Reviewer` (`research` subagent)
- **Reviewed version**: `design.md` v2
- **Verdict**: `Approved`
- **Notes carried into M1 implementation**:
  1. In `apps/im-server/src/html-preview-bridge.ts`, insert at the earliest safe head position preceding both `<meta http-equiv="Content-Security-Policy">` and the first `<script>`.
  2. Create `apps/im-server/tests/html-preview-bridge.test.ts` in M1 so the Reviewer Runbook command passes cleanly.
