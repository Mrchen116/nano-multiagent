# feat-1188 M1 Evidence — Web / Desktop Palette, Settings & Agent Pages, and Guidelines

## Build, Typecheck & Unit Tests

- `cd src/IM/frontend && npx tsc --noEmit`: **PASS** (exit 0)
- `npm --prefix src/IM/frontend test -- --run`: **PASS** (`280 passed` test files, `2499 passed` tests)
- `npm --prefix src/IM/frontend run build`: **PASS** (built cleanly)
- `cargo check --manifest-path apps/desktop/Cargo.toml` & `cargo build --manifest-path apps/desktop/Cargo.toml`: **PASS** (`apps/desktop/target/debug/crewden-desktop` built)
- `python3 -m pytest tests/contract/test_web_palette_contract.py`: **PASS** (`31 passed`, including embedded reverse assertions for `#6b43d8`, `#5D448C`, `#5b4df5` electric indigo-purple, `0 1px 0 #4b2a9d` press-lip `box-shadow`, Tailwind built-in `purple`/`violet` utilities, `rgb(107 67 216)`, `oklch(0.5 0.2 290)`, and hard offset shadows)
- Temporary reverse injection into `src/IM/frontend/src/features/settings/settings-center.css` (`background:#6b43d8; box-shadow:4px 4px 0 #000`): **FAILED as expected** on both deep-purple literal and hard-offset shadow checks, then reverted cleanly.
- `python3 scripts/check_source_size.py --base $(git merge-base origin/develop HEAD)`: **PASS** (`0` blocking files)
- `./scripts/docs-check`: **PASS**

## Visual Evidence & Prototype Alignment

- Isolated `--profile daily` runtime: `/tmp/nano-e2e-feat-1188` (`IM_URL=http://127.0.0.1:52476`, node `wt-nano-e2e-feat-1188-98550`).
- Web screenshots (`1280×800` and `900×640`): `~/.cache/nano-evidence/feat-1188-m1/` (covering `chat`, `tasks`, `agents-list`, `agent-detail`, `agent-settings`, `agent-abilities`, `agent-work`, `agent-create`, `nodes-list`, `node-detail`, `connect-modal`, `account`, `general`, `models`, `company`, `policies`, `usage`, Solo owner `remote-access-1280x800.png` / `remote-access-step3-1280x800.png` / `remote-access-900x640.png`, `pair-redeem-1280x800.png`, `onboarding`, and `public-home-1280x800.png`).
- Desktop local node UI screenshots (`window.__CREWDEN_DESKTOP__` + `/desktop/v1/*` local node fixtures):
  - `~/.cache/nano-evidence/feat-1188-m1/desktop-local-nodes-list-1280x800.png`
  - `~/.cache/nano-evidence/feat-1188-m1/desktop-local-node-detail-1280x800.png`
- Real macOS Desktop (`crewden-desktop` WKWebView) native window screenshots:
  - `~/.cache/nano-evidence/feat-1188-m1/macos-desktop-startup.png` (`startup_page.rs`: purple brand mark inside butter badge, charcoal brand text & primary button, zero deep-purple fill)
  - `~/.cache/nano-evidence/feat-1188-m1/macos-desktop-onboarding.png` (native macOS WKWebView Solo workspace welcome/onboarding rendering `--im-tint-surface`, `--im-butter`, and `--im-action`)
- Key journey MP4 recording (`1280×800`, Chinese locale, cursor overlay):
  - `~/.cache/nano-evidence/journeys/feat-1188-calm-commercial-palette/01-settings-and-agent-palette-1280x800.mp4`
  - `~/.cache/nano-evidence/journeys/feat-1188-calm-commercial-palette/01-settings-and-agent-palette-1280x800-contact.png`
  - `~/.cache/nano-evidence/journeys/feat-1188-calm-commercial-palette/README.md`
- Prototype comparison (`prototype.html` option C):
  - Left rail and settings secondary navigation render `--im-tint-surface` (`#faf8fe`) with `--im-tint-strong` (`#e6dff8`) active rows and dark ink labels.
  - Warm butter hero (`--im-hero` `#ffd862`) appears at most once per screen on the designated hero entry points (`发消息` on agent detail, `创建助手` on node detail, `连接节点` on nodes list).
  - Conventional primary actions, active toggles/checkboxes/radios, tab underlines, and underlined links use charcoal ink (`--im-action` `#1f1d24`).
  - Public homepage (`public-home-1280x800.png`) remains visually unchanged.
  - Windows WebView2 native startup screenshot is recorded as an explicit environment gap (no interactive Windows session on this macOS dev host; `startup_page.rs` HTML/CSS is 100% shared across platforms).
