# feat-1188 M2 Evidence — iOS Palette, Theme/FormKit, Settings & Agent Screens

## Build, Unit Tests & Guard Contract

- `NANO_IOS_SIMULATOR_ID=BF615F5F-E680-48BD-B1B1-59B51EAE3EE9 NANO_IOS_BUILD_ROOT=/tmp/nano-ios-feat-1188 ./src/IM/ios/scripts/build.sh build` & `test`: **PASS** (including updated contrast/theme assertions in `src/IM/ios/Tests/FrontendPolishRegressionTests.swift`)
- `python3 -m pytest tests/contract/test_ios_palette_contract.py`: **PASS** (`26 passed`, including embedded reverse assertions for deep-purple colorsets, `ToggleOn` saturation cap `<= 40%`, per-call `\bToggle(` tint checks, `Tab*Selected.svg` stroke checks, and `NanoTheme.brand` whitelist)
- Temporary reverse injection (`Color.purple` appended to `Features/Me/SettingsPoliciesView.swift`): **FAILED as expected**, then reverted cleanly.

## Simulator Light & Dark Visual Evidence

- Dedicated simulator: `nano-feat-1188` (`BF615F5F-E680-48BD-B1B1-59B51EAE3EE9`), connected to isolated `--profile daily` IM (`http://127.0.0.1:52476`).
- All 11 screens captured in both genuine Light and genuine Dark system appearances (`xcrun simctl ui <udid> appearance light|dark`) under `~/.cache/nano-evidence/feat-1188-m2/`:
  - `01-me-root-{light,dark}.png`
  - `02-nodes-{light,dark}.png`
  - `03-settings-root-{light,dark}.png`
  - `04-models-{light,dark}.png`
  - `05-agents-list-{light,dark}.png`
  - `06-agent-home-{light,dark}.png` (warm butter `发消息` hero button + soft lavender `管理` secondary button + neutral/lavender row icons)
  - `07-agent-settings-{light,dark}.png` & `08-agent-settings-enable-toggle-{light,dark}.png` (toggle ON state + form controls + row icons without deep purple)
  - `09-chat-info-toggles-off-{light,dark}.png` & `10-chat-info-pin-on-{light,dark}.png` (out-of-settings `ChatInfoView` pin/mute switches verified clearly distinguishable in both Light `#1f1d24` and Dark `#9c93c4` muted grey-lavender against white thumb)
  - `11-chat-list-tabbar-{light,dark}.png` (updated `Tab*Selected.svg` ink strokes with pastel fills)
- Hero placement note (per `design.md` decision 3): in addition to Agent home `发消息` (`AgentsView.swift`), `SettingsNodesView.swift` (`+ 连接新节点`) uses `NanoTheme.hero` / `heroForeground` as the single page-level forward entry mirroring Web `/settings/nodes` (`+ 连接节点`).
