# bugfix-1175: 修复 Desktop 宿主壳协议单一事实源门禁与旧壳看图降级 — 交付审查记录

## 范围与版本

- **Change Unit**：`bugfix-1175-desktop-shell-protocol-guard-and-image-viewer-fallback`
- **执行基线 (`executed_base`)**：`65e5b1b59`（`origin/develop`）
- **受审提交 (`validated_at`)**：`8162fce231d0d8c34ea1e41638de10c7fee8c3ec`
- **最终结论**：`Approved`

## 审查结果

| 审查编组 / 能力 | 范围与证据 | 判断 |
|---|---|---|
| `change-code-review`（含 Round 2 复审关闭） | 审阅 `65e5b1b59..8162fce23` 全量实现与修复补丁：确认 `packages/product-contracts/src/desktop-shell-protocol.json` 为 macOS `7` / Windows `8` 唯一事实源；`scripts/contract-inventory/desktop-shell-protocol.ts` 同步校验 Rust `generated_desktop_local.rs`、Python `build-desktop-archives.py`、Node `packages/product-contracts/src/node-update.ts`（`DESKTOP_SHELL_PROTOCOL`）及 `Bodies`（含 re-export 与 Zod `typeof <schema>`）与响应 schema 指纹；前端 `chat-image-stream-context.tsx` 实现按 `boot_context` 作用域缓存的 `404`/`405` 降级与 `401`/`403`/`409` 严格会话隔离；复跑全部契约/单测/Rust/打包测试全绿并独立验证 4 项 Zod/re-export 变异探针全拦截 | `pass` |
| `corrected-delta` | 校对 `specs/im/desktop-client.md` 与最终实现及 `docs/specs/im/desktop-client.md` 合并结果，确认两条既有 Requirement 锚点、全部保留 Scenario 及新增旧壳降级与 `shell_protocol` 约束完全一致 | `aligned` |
| `product-journey-review` | 在隔离真实构建前端（`src/IM/frontend/dist`）+ 回环宿主（复刻 0.4.6 旧壳省略 `capabilities` 且对 `POST /desktop/v1/image-viewer/open` 返回真实 `405` 与新版宿主返回 `200` 双模式）的 `1440×900` Chromium 现场核实：旧壳首次点击图片立即降级打开页内灯箱（无 Web `popout` 按钮）、切图 `2/2`、缩放 `125%`、`Esc` 关闭、二次点击直接开灯箱且零重复 `405` 请求；新壳正确下发 `shellProtocol: 7` 与 `capabilities.imageViewer: true` 并正常请求原生看图窗接口。关键旅程录屏原件位于本机证据目录 `/Users/czj/.cache/nano-evidence/journeys/bugfix-1175-desktop-shell-protocol-guard-and-image-viewer-fallback/01-old-shell-405-image-fallback-after.mp4`（9.80s，`1440×900`，h264） | `pass` |

## 历史问题闭环

| Finding | 严重度 | 状态 | 闭环核实 |
|---|---|---|---|
| Finding #1：`packages/product-contracts/src/node-update.ts` 中 `DESKTOP_SHELL_PROTOCOL` 滞留 `6/7` | Critical | `closed` | 在 `8162fce23` 同步为 `7/8` 并接入 `compareDesktopShellProtocol()` 门禁与负例测试，`apps/node/tests/node-updater.test.ts`（6/6）与 `desktop-update-publication.test.ts` 通过 |
| Finding #2：`extractDesktopHttpBodiesContract()` 未追踪 `export { ... } from ...` 与 `z.output<typeof ...>` 声明 | High | `closed` | 扩展 TypeScript AST 追踪 re-export、star-export 与 `typeof <schema>` 值声明并重算指纹，新增负例测试并通过 4 项独立变异探针 |
| Finding #3：Rust 宿主 `handle_image_viewer_open` 返回无 `code` 的 `409` 时未阻断降级 | High | `closed` | `classifyDesktopImageViewerError()` 阻断所有 `409`（含客户端 `desktop_session_changed` 与宿主旧 epoch 无 `code` `409`）降级并补回归测试 |

## 验证命令摘要（基线 `8162fce23`）

- `pnpm run check:client-contracts` — PASS
- `pnpm run inventory:contracts` — PASS（`desktopShellProtocolErrors: []`）
- `pnpm run typecheck` — PASS
- `pnpm exec vitest run apps/desktop/tests/http-contracts.test.ts apps/node/tests/node-updater.test.ts` — 12/12 PASS
- `pnpm exec vitest run apps/node/tests/desktop-update-publication.test.ts` — 4 passed, 1 skipped
- `npm --prefix src/IM/frontend run test -- src/features/chat/image-viewer/chat-image-viewer.test.tsx src/features/chat/artifacts/sidebar-agent-work.test.tsx` — 17/17 PASS
- `npm --prefix src/IM/frontend run build` — PASS
- `CARGO_TARGET_DIR=/Users/czj/Repos/nano-multiagent/apps/desktop/target cargo test --manifest-path apps/desktop/Cargo.toml --lib -- updater:: boot_context image_viewer` — 21 passed, 0 failed, 1 ignored
- `.venv/bin/python -m pytest tests/unit/test_desktop_packaging.py` — 14/14 PASS
- `PYTHON=.venv/bin/python ./scripts/docs-check` — PASS

## 流程收口

- **整体结论**：`Approved`
- **开放问题**：无
- **非阻塞局限**：浏览器端到端旅程使用回环宿主模拟器复现已发布 0.4.6 旧壳 `405` 响应（配合 Rust 侧 `updater::` / `boot_context` / `image_viewer` 真实单测）；Windows 真实安装包运行由 Windows CI 覆盖。
