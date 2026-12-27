# bugfix-1175: Gate 2 Design Review

## Round 1

### Metadata

- **reviewer**: `change-design-reviewer` (independent subagent `c43eadae-bbf6-4b43-83a0-cf244e0840b3`)
- **target**: `docs/changes/bugfix-1175-desktop-shell-protocol-guard-and-image-viewer-fallback/design.md`（对齐 `incident.md` v1 与 `M1-shell-protocol-guard-and-image-fallback/.gitkeep`）
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮完整审查，需核对全部现状断言、架构与复用判断、接口与失败分支、用户约束、五端对齐、审查安排、delta-spec 及 milestone 退出标准。
- **started_at**: `2026-12-26T16:36:28+09:00`
- **completed_at**: `2026-12-26T16:40:54+09:00`
- **duration**: `4m 26s`

### Verdict

**Issues Found** — 3 CRITICAL, 3 WARNING

### Coverage 与证据

1. **现状断言与真实代码核对**：
   - `apps/desktop/src/updater.rs:50`（`CURRENT_DESKTOP_SHELL_PROTOCOL` 硬编码 Windows `7` / macOS `6`）、`apps/desktop/src/updater/release.rs:220-252`（`classify_target_release`）、`scripts/build-desktop-archives.py:55-82`（`PLATFORM_CONFIG[*]["shell_protocol"]`）与 `tests/unit/test_desktop_packaging.py:172-178` 现状核实无误。
   - `apps/desktop/src/host_server/boot_context.rs:3-43`、`apps/desktop/src/generated_desktop_local.rs:5`、`packages/product-contracts/src/desktop-local-wire.ts:227-242` 与 `scripts/render-desktop-local.ts:13-73` 核实：`desktopBootPayload` 新增 optional `shellProtocol` 与 `capabilities` 可被 `render-desktop-local.ts` 现有 `validator()` 正常生成 Rust 校验逻辑，且 `applyDesktopWorkspaceSwitchContext`（`src/IM/frontend/src/desktop/desktop-api.ts:255-272`）通过 `updateDesktopBootContext` 合并保留字段，向后兼容旧壳。
   - **发现现状偏差 1（见 `R1-C1`）**：核实 `packages/product-contracts/src/desktop-http.ts:24-38, 244-249, 286-380, 436-447, 483-565`，`desktopHttp` 运行时条目不含请求体 Zod schema（`Bodies` 为编译期 TS interface），`attachmentPreview.response`（`previewBytes`）为 `z.custom<Response>`（实测 Zod `4.6.6` 调用 `z.toJSONSchema` 抛出 `Custom types cannot be represented in JSON Schema`），且宿主↔UI 的 `desktopHistorySocketRequest` / `desktopHistorySocketReply` 未被列入指纹范围。
   - **发现现状偏差 2（见 `R1-C2`）**：核实 `apps/desktop/src/generated_desktop_http.rs:97` 及 0.4.6 基线（`git show 9088db43e:apps/desktop/src/generated_desktop_http.rs`）与 `axum-0.7` `MethodRouter` 源码（`method_routing.rs:748-751`），Router 使用 `.fallback(get(handle_static_or_spa))`，对未知 `POST /desktop/v1/image-viewer/open` 返回 **`405 Method Not Allowed`**，而非 `404`。
   - **发现命令/参数偏差（见 `R1-W3`）**：核实 `pnpm-workspace.yaml` 与 `src/IM/frontend/package.json`（包名 `im-frontend`，不在 pnpm workspace 中，CI 使用 `npm --prefix src/IM/frontend`），`design.md` 中 `pnpm --filter @nano/im-frontend ...` 不可执行；且 `--update-shell-fingerprint` 与 `--ack-shell-protocol` 命名不一致。
2. **用户约束与需求覆盖**：
   - `incident.md` 三项核心目标（提升 `shell_protocol` 阻断错配 HotBundle、旧壳看图降级页内 Lightbox、CI 契约指纹防复发）与三层根治方向在设计上均有对应落点，但因 `R1-C1`（请求体修改无法被指纹捕获）和 `R1-C2`（0.4.6 实际返回 405 且未区分鉴权/切服冲突）存在实质缺口，尚未闭合需求。
   - 原型边界核对：本次桌面降级直接复用 `feat-1154` 既有 `ChatImageViewerCanvas`（`variant="lightbox"`，省略 `onPopOut`），无新增视觉布局或交互设计决定，不生成 `prototype.html` 合理，不构成阻断。
   - 一次性部署迁移核对：无需 `deployment-prompt.md`（无存量持久化迁移，新字段均 optional）。
   - 五端对齐矩阵核对：5 行平台名称与处置方式精确符合 `scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 要求，与 M1 改动面匹配。
3. **架构、职责与复用判断**：
   - **单一事实源归属合理**：将 `desktop-shell-protocol.json` 放在 `packages/product-contracts/src/` 作为跨语言契约单源，由 `generate-desktop-http.ts`、`contract-inventory`、`build-desktop-archives.py` 和 pytest 共享，符合 `AGENTS.md` 包边界，彻底消除三处手写漂移。
   - **既有机制复用得当**：直接扩展 `scripts/generate-desktop-http.ts` / `render-desktop-local.ts` 生成 `CURRENT_DESKTOP_SHELL_PROTOCOL`，并接入 `scripts/contract-inventory/index.ts`（复用于 `check:client-contracts` 与 `inventory:contracts` CI job）；前端直接复用 `ChatImageViewerCanvas` 省略 `onPopOut`，通过 `desktop-context.ts` 暴露 `getDesktopShellProtocol()` / `getDesktopCapability()`，无冗余造轮子。
   - **协议面边界需纠偏**：`viewerHostMessage` / `viewerFrameMessage`（`packages/product-contracts/src/window-bridge.ts:10-16`）属于主前端与 `/trajectory` iframe 间的纯 UI bundle 内部通信，纳入壳协议指纹会在无宿主改动时误报；反之真正跨宿主↔UI 边界的 `desktopHttp` `Bodies` 请求结构与 `desktopHistorySocketRequest` / `desktopHistorySocketReply` 应纳入指纹。
4. **审查安排与关键旅程录屏核对**：
   - **CRITICAL 漏选（见 `R1-C3`）**：跨组件 Desktop 看图降级/原生窗与热更新交付载体漏选 `product-journey-review`，将证据降级为 jsdom mock 单测与静态检查。
   - **WARNING 录屏不称（见 `R1-W1`）**：修复「点击无反应」可见交互故障却安排「不录」，违背 `docs/development/journey-recording.md` 判据。
5. **契约层增量 (delta-spec) 核对**：
   - **WARNING 锚点错误与未落盘（见 `R1-W2`）**：`design.md` 错引 `Requirement: 桌面系统操作反馈真实结果` 且未在 `docs/changes/<unit>/specs/im/desktop-client.md` 落地精确镜像增量。
6. **Milestone 规划与骨架核对**：
   - 单 `M1-shell-protocol-guard-and-image-fallback` 拆分合理，`.gitkeep` 存在且无违规预填；但 `[worker]` 退出标准及 Runbook 命令存在包名错误与测试范围缺项（见 `R1-W3`）。

### 历史问题闭环

无（Round 1 首轮审查）。

### Issues

#### `R1-C1` [CRITICAL] 契约指纹方案依赖不存在的运行时请求体 schema，且在 `attachmentPreview` 的 `z.custom` 响应上会运行时崩溃

- **位置**：`design.md` `## 关键决策` #3、`## 现状分析 -> 涉及范围`、`## 接口与数据流` #1
- **证据**：
  1. `design.md` 关键决策 #3 声称使用 `z.toJSONSchema(..., { io: 'input' })` / `output` 序列化 `desktopHttp` 全部操作的「请求体 schema、响应体 schema」及 `desktopQueries` schema。
  2. 核实 `packages/product-contracts/src/desktop-http.ts:24-38, 286-380, 483-565`：`desktopHttp` 运行时对象只有 `{ method, path, body, response?, raw?, responseType?, timeout? }`，并不挂载请求体 Zod schema；所有请求体类型仅定义在 TypeScript `interface Bodies`（编译期擦除）。
  3. 核实 `packages/product-contracts/src/desktop-http.ts:244-249, 344-346`：`desktopHttp.attachmentPreview.response` 使用 `z.custom<Response>(...)`。在当前仓 `zod@4.6.6` 实测调用 `z.toJSONSchema(z.custom(() => true))` 会直接抛出 `Error: Custom types cannot be represented in JSON Schema`。
  4. `desktopQueries`（`desktop-http.ts:436-447`）为 `{ required, optional }` 普通对象而非 Zod schema；而宿主↔UI 真实 WebSocket 契约 `desktopHistorySocketRequest` / `desktopHistorySocketReply`（`desktop-http.ts:227-231`）未纳入指纹，反倒纳入了同属 UI bundle 内部通信的 `viewerHostMessage` / `viewerFrameMessage`。
  5. `design.md` 未说明 `compareDesktopShellProtocol()` 对 `optional_capabilities` 字段本身的校验规则（如 `operations` 必须存在于 `desktopHttp`、`min_shell_protocol[platform] <= platforms[platform].shell_protocol` 等）。
- **未修后果**：实现阶段直接按设计跑 `z.toJSONSchema` 会在 `attachmentPreview` 立即报错；且任何修改 `interface Bodies` 请求体字段的提交都将产生完全一致的 SHA-256 指纹，导致 `incident.md` 验收标准 #3（「修改既有请求/响应字段」被 CI 拦截）完全失效。
- **修订方向**：明确如何规范化提取 `Bodies` 请求体结构（如复用 `scripts/contract-inventory` 已引入的 TypeScript Compiler API 序列化 `Bodies` 与关联类型，或改为运行时 schema），显式跳过/以固定标记序列化 `responseType === 'bytes'` 的 `z.custom` 响应，调整指纹覆盖面为真实宿主↔UI 契约（纳入 `desktopHistorySocketRequest`/`Reply`，移除纯 UI 内部 `viewerHostMessage`/`viewerFrameMessage`），并写明 `optional_capabilities` 的校验不变量。

#### `R1-C2` [CRITICAL] 旧壳对缺失 `POST /desktop/v1/image-viewer/open` 实际返回 `405` 而非 `404`，且错误降级未隔离 `401`/`403`/`409` 会话失效场景

- **位置**：`design.md` `## 现状分析 -> 涉及范围`、`## 关键决策` #4、`## 接口与数据流` #3
- **证据**：
  1. 核实 `apps/desktop/src/generated_desktop_http.rs:97` 及 0.4.6 基线（`git show 9088db43e:apps/desktop/src/generated_desktop_http.rs`）：Axum `Router` 注册 `.fallback(get(handle_static_or_spa))`。
  2. 核实 `apps/desktop/Cargo.toml` 使用 `axum = "0.7"`，`axum::routing::MethodRouter` 对未匹配的 `POST` 方法固定返回 **`405 Method Not Allowed`**（空响应体），而非 `404 Not Found`。
  3. `design.md` 关键决策 #4 与时序图仅针对 `404` 写入会话级「不支持」标记（`若 404 且未声明能力则标记本会话不支持`）；同时对其他失败一律打开 Lightbox，未排除 `systemActionEpoch()`（`src/IM/frontend/src/desktop/desktop-api.ts:294-305`）在切服/登出时抛出的 `409 desktop_session_changed` 及宿主返回的 `401`/`403`。
  4. `ChatImageInvalidationBridge`（`src/IM/frontend/src/features/chat/image-viewer/chat-image-stream-context.tsx:85-87`）在已知旧壳不支持时若不检查能力状态，仍会持续发送 `POST /desktop/v1/image-viewer/invalidate`（触发 405/404）。
- **未修后果**：在真实 0.4.6 旧壳上，`status === 404` 判断永远不命中，导致能力不可用缓存失效（甚至若实现误以 404 门控降级则看图依旧彻底打不开）；且在登出/切服/撤权竞态下盲目降级打开 Lightbox 会破坏会话隔离边界。
- **修订方向**：将旧壳路由缺失判定统一为 **`404` 或 `405`**（命中且未显式声明 `capabilities.imageViewer === true` 时标记窗口生命周期内不支持，并让 `ChatImageInvalidationBridge` 同步跳过无效 `invalidate` 调用）；明确错误分流——`401`/`403`/`409`（`desktop_session_changed`）不降级打开 Lightbox，`404`/`405` 缓存不可用并降级 Lightbox，其他非鉴权运行期错误当次降级 Lightbox 但不永久缓存。

#### `R1-C3` [CRITICAL] 跨组件 Desktop 用户旅程与更新交付载体漏选 `product-journey-review`，验证方法降级为纯单测与 mock 桩

- **位置**：`design.md` `## 本次审查安排`、`## Runbook for Reviewer`、`## Milestone 规划`
- **证据**：
  1. 按 `change-design-reviewer` 强制门禁规则：凡方案涉及跨组件用户旅程或安装包等真实交付载体，漏选 `product-journey-review` 或将证据降级为纯静态读码、单测、受控桩的，必须作为 `CRITICAL` 打回。
  2. 本 unit 横跨 Rust 宿主（`boot_context.rs`、`generated_desktop_local.rs`、`updater.rs`）、前端 UI（`desktop-context.ts`、`ChatImageStreamProvider`、`ChatImageViewerCanvas`）与桌面打包清单（`build-desktop-archives.py`），直接修复 P1 线上「点图无反应」用户旅程与更新模式判定。
  3. 但 `design.md` 仅安排 `change-code-review`，`Runbook for Reviewer` 写「无常驻服务」，前端证据仅依赖 `chat-image-viewer.test.tsx`（在 jsdom 中全量 `vi.mock("../../../desktop/desktop-api")` 模拟 `openDesktopImageViewer`，从未跑过真实 Axum 宿主响应或真实浏览器渲染）。`R1-C2` 中真实 Axum 返回 `405` 而非 `404` 被忽略，正是缺失真实跨组件联调的直接后果。
- **未修后果**：交付前无法真实核验（a）桌面前端在真实回环宿主 405/缺能力下点击聊天/话题图片后页内 Lightbox 的真实渲染与交互（确认无 Web `popout` 按钮、可看原图/切图/缩放/Esc 关闭不丢焦点），（b）新壳 `boot_context` 注入与原生独立看图窗链路端到端可用。
- **修订方向**：在 `## 本次审查安排` 纳入 `product-journey-review`（可与代码/契约验证合并编组或单独列清共享现场），在 `## Runbook for Reviewer` 补全隔离 IM + 真实前端/隔离 Desktop 宿主的启停命令、健康检查与真实入口驱动方式（涵盖新壳原生窗链路与模拟旧壳无路由 405/缺能力降级 Lightbox 旅程；明确 Windows 安装器实测留给 CI Windows 构检的边界）。

#### `R1-W1` [WARNING] 关键旅程录屏计划与可见用户影响不相称

- **位置**：`design.md` `## 本次审查安排 -> 关键旅程录屏`
- **证据**：`design.md` 声明「不录」，理由为复用既有 `ChatImageViewerCanvas` 且无新布局设计；但 `docs/development/journey-recording.md:11` 明确将「**点击无反应**」列为需要「前后对照」录屏的典型场景。本 unit 修复的正是 P1「旧壳热更新后点击聊天图片无反应 → 降级打开页内看图灯箱（无 popout、切图、缩放、Esc 关闭）」。按 `change-design-reviewer` 规则，有可见旅程却写不录构成 WARNING。
- **未修后果**：交付物缺少直观可核查的旧壳降级点图恢复录屏证据。
- **修订方向**：将 `关键旅程录屏` 改为录制对应可见旅程（如在隔离现场录旧壳降级态点击图片 → 打开无 popout 页内 Lightbox → 切图/缩放 → Esc 关闭回原位，视口 1440×900，或按需录制前后对照）。

#### `R1-W2` [WARNING] `delta-spec` 锚点指向无关 Requirement 且未创建镜像增量文件

- **位置**：`design.md` `## 契约层增量 (delta-spec)`
- **证据**：
  1. `design.md` 写 `MODIFIED Requirement: 桌面系统操作反馈真实结果 / 独立看图窗相关条款（或在 docs/specs/im/desktop-client.md 补充...）`。
  2. 核实 `docs/specs/im/desktop-client.md`：`Requirement: 桌面系统操作反馈真实结果`（L344）仅管文件下载保存与邮件/剪贴板；真正对应的现行 Requirement 为 `Requirement: Desktop 客户端保持系统登录自启、菜单栏或系统托盘常驻与受管更新`（L75，Scenario `外层桌面客户端宿主升级无缝衔接为一键下载核验与安装引导`）和 `Requirement: Desktop 支持主聊天与话题图片的独立原生看图窗口及会话隔离生命周期`（L567）。
  3. 按 `docs/specs/CONTRIBUTING.md`，非空 delta-spec 应创建镜像文件 `docs/changes/bugfix-1175-desktop-shell-protocol-guard-and-image-viewer-fallback/specs/im/desktop-client.md` 并完整保留既有适用 Scenario，而不是仅在 `design.md` 用「或...」保留未定锚点。
- **未修后果**：归并和 `corrected-delta` 校对时容易锚错 Requirement 或意外覆盖 `feat-1154` / `feat-821` 既有 Scenario。
- **修订方向**：新增 `docs/changes/bugfix-1175-desktop-shell-protocol-guard-and-image-viewer-fallback/specs/im/desktop-client.md` 精准锚定上述两条既有 Requirement（保留原有 Scenario，补充壳协议升级触发安装包与旧壳/调用失败降级页内 Lightbox 的消费者保证；将纯内部实现文件名/SHA-256 细节留在 `design.md` 而非用户契约），并在 `design.md` 链接该文件。

#### `R1-W3` [WARNING] Runbook 与 Milestone 测试命令和本仓 workspace 配置不匹配，且新增 CLI 标志命名自相矛盾

- **位置**：`design.md` `## 架构总览`、`## 关键决策` #2、`## Milestone 规划`、`## Runbook for Reviewer`
- **证据**：
  1. `design.md` 使用 `pnpm --filter @nano/im-frontend test` 及 `pnpm --filter @nano/im-frontend exec vitest run ...`，但核实 `pnpm-workspace.yaml` 仅含 `apps/*` 与 `packages/*`（不含 `src/IM/frontend`），且 `src/IM/frontend/package.json:2` 包名为 `"im-frontend"` 而非 `"@nano/im-frontend"`；本仓 CI（`.github/workflows/ci.yml:590,602`）使用 `npm --prefix src/IM/frontend run test`。
  2. `Runbook for Reviewer` 的健康检查只执行 `cargo test --manifest-path apps/desktop/Cargo.toml updater::`，遗漏了 `M1` 要求覆盖的 `host_server::tests::boot_context`（及 `image_viewer`）。
  3. `架构总览` Mermaid 图写 `--update-shell-fingerprint`，`关键决策` #2 写 `--ack-shell-protocol`，同一参数在文档内存在两个不同名称。
- **未修后果**：下游 worker 或 reviewer 照搬 Runbook 命令会立即失败或漏跑 `boot_context` 测试，且实现 CLI 标志可能出现命名漂移。
- **修订方向**：将前端测试命令改为 `npm --prefix src/IM/frontend run test -- src/features/chat/image-viewer/chat-image-viewer.test.tsx`（及全量 `npm --prefix src/IM/frontend run test`），补齐 Rust `boot_context` 测试命令，并全篇统一生成脚本的指纹确认参数名。

### Recommendations

- **`R1-R1`**：`tsconfig.base.json`、`packages/product-contracts/tsconfig.json` 与 `scripts/contract-inventory/tsconfig.json` 均未开启 `resolveJsonModule: true`，且 `packages/product-contracts` 的 `tsc` 仅编译 `src/**/*.ts`。建议 TS 脚本（`generate-desktop-http.ts`、`contract-inventory/desktop-shell-protocol.ts`）通过 `fs.readFileSync` + `JSON.parse` 从仓库根路径读取 `packages/product-contracts/src/desktop-shell-protocol.json`，避免破坏 `pnpm typecheck` 与 `pnpm build`。
- **`R1-R2`**：若 `chat-image-stream-context.tsx` 使用模块级变量缓存「当前窗口宿主不支持原生看图窗」，建议联动 `subscribeDesktopBootContext` 或导出显式测试重置函数，防止 `chat-image-viewer.test.tsx` 多用例间状态串扰；另 `incident.md` 中一处 `window.__CREWDEN_DESKTOP_BOOT__` 实际常量为 `window.__CREWDEN_DESKTOP__`（`desktop-local-wire.ts:227`），可在后续顺手校正以免误导。

### Author Resolutions

- **`R1-C1` (`accepted`)**：已修订 `design.md` `## 现状分析`、`## 架构总览` 与 `## 关键决策` #3——改用已安装的 `typescript` Compiler API 提取 `packages/product-contracts/src/desktop-http.ts` 中 `interface Bodies` 及关联类型的规范化展开结构；对 `responseType === 'bytes'`（`z.custom<Response>`）采用固定占位标记避免 `z.toJSONSchema` 崩溃；将 `desktopQueries`、宿主↔UI 真实 WS 契约 `desktopHistorySocketRequest` / `desktopHistorySocketReply` 纳入指纹并移除纯 UI 内部 `viewerHostMessage` / `viewerFrameMessage`；补全 `optional_capabilities` 与跨文件单源一致性不变量。
- **`R1-C2` (`accepted`)**：已修订 `design.md` `## 现状分析`、`## 关键决策` #4 与 `## 接口与数据流` #3——将旧壳路由缺失判定改为 `404` 或 `405`（覆盖真实 0.4.6 Axum `.fallback(get(...))` 返回的 `405`），显式排除 `401`/`403`/`409 desktop_session_changed` 不降级打开 Lightbox，并使 `ChatImageInvalidationBridge` 在已知不支持时跳过无效 `invalidate` 请求。
- **`R1-C3` (`accepted`)**：已在 `design.md` `## 本次审查安排`、`## Milestone 规划` 与 `## Runbook for Reviewer` 纳入 `product-journey-review`，补齐真实构建前端 + 模拟 0.4.6 旧壳 `405` / 新壳 `200` 回环宿主 + Chromium 实测旅程方案与验证标准。
- **`R1-W1` (`accepted`)**：已修订 `design.md` `## 本次审查安排 -> 关键旅程录屏`，明确在 `1440×900` 真实浏览器隔离现场录制旧壳 `405` 降级打开无 `popout` 页内看图灯箱、切图/缩放与 `Esc` 关闭的完整旅程。
- **`R1-W2` (`accepted`)**：已创建镜像增量文件 `docs/changes/bugfix-1175-desktop-shell-protocol-guard-and-image-viewer-fallback/specs/im/desktop-client.md`，精准锚定既有 `Requirement: Desktop 客户端保持系统登录自启、菜单栏或系统托盘常驻与受管更新` 与 `Requirement: Desktop 支持主聊天与话题图片的独立原生看图窗口及会话隔离生命周期` 并保留全部既有 Scenario，同时在 `design.md` 链接该文件。
- **`R1-W3` (`accepted`)**：已统一将前端测试命令修正为 `npm --prefix src/IM/frontend run test ...`，在 Runbook 补齐 `boot_context` 与 `image_viewer` Rust 测试命令，并全篇统一生成脚本的指纹确认参数为 `--ack-shell-protocol`。
- **`R1-R1` (`accepted`)**：已在 `design.md` 明确 TS 脚本使用 `fs.readFileSync` + `JSON.parse` 读取 `desktop-shell-protocol.json`，不依赖 `resolveJsonModule`。
- **`R1-R2` (`accepted`)**：已在 `design.md` 明确模块级不支持缓存绑定 `subscribeDesktopBootContext` 并导出测试重置辅助函数，同时已修正 `incident.md` 中 `window.__CREWDEN_DESKTOP__` 常量名拼写。

## Round 2

### Metadata

- **reviewer**: `change-design-reviewer` (independent subagent `c43eadae-bbf6-4b43-83a0-cf244e0840b3`)
- **target**: `docs/changes/bugfix-1175-desktop-shell-protocol-guard-and-image-viewer-fallback/design.md`、`specs/im/desktop-client.md`、`incident.md`
- **review_mode**: `delta`
- **mode_reason**: 需求与单 Milestone 拆分未变，变更集中于有界设计修订（`Bodies` AST 提取与 `z.custom` 安全序列化、405/404 与 401/403/409 错误分流、新增 `product-journey-review` 与隔离旅程 Runbook、补齐 `specs/im/desktop-client.md` 增量及命令/参数修正），适用 `delta` 复审全部修订与波及面并沿用未变部分的 Round 1 证据。
- **started_at**: `2026-12-26T16:43:52+09:00`
- **completed_at**: `2026-12-26T16:45:06+09:00`
- **duration**: `1m 14s`

### Verdict

**Approved** — 0 CRITICAL, 0 WARNING

### Coverage 与证据

- **契约指纹方案与实测验证（波及面：`design.md` `## 现状分析`、`## 架构总览`、`## 关键决策` #1-#3）**：
  - 核实 `design.md` 已明确使用已安装的 `typescript` Compiler API 解析 `packages/product-contracts/src/desktop-http.ts` 及其内部导入以展开规范化 `interface Bodies` 请求体类型，覆盖 `incident.md` 请求体字段变更拦截目标；对 `responseType === 'bytes'` 的 `z.custom<Response>` 改用固定占位标记，并实测验证 `z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' })` 对 `desktopHttp`、`desktopBootPayload`、`desktopHistorySocketRequest`、`desktopHistorySocketReply` 与 `desktopNavigation` 全部 **76** 个运行时 schema 均零报错通过。
  - 核实指纹面已纳入 `desktopHistorySocketRequest` / `desktopHistorySocketReply` 且排除纯 UI 内部 `viewerHostMessage` / `viewerFrameMessage`，同时明确了 `optional_capabilities`（`operations` 存在性、`fallback` 非空、`min_shell_protocol <= platforms[*].shell_protocol`）及跨文件单源一致性不变量。
  - 核实 TS 脚本统一使用 `fs.readFileSync` + `JSON.parse` 读取 `desktop-shell-protocol.json`，不依赖未开启的 `resolveJsonModule`。
- **旧壳 HTTP 错误分流与会话隔离（波及面：`design.md` `## 关键决策` #4、`## 接口与数据流` #3）**：
  - 核实旧壳路由缺失判定已同步覆盖 **`404` 与 `405`**（匹配 0.4.6 Axum `.fallback(get(...))` 真实返回），命中且未显式声明支持时缓存窗口级不支持（联动 `subscribeDesktopBootContext` 自动清理并导出测试重置辅助函数）且让 `ChatImageInvalidationBridge` 跳过无效 `invalidate`；`401`/`403` 与 `409 desktop_session_changed` 明确禁止降级打开 Lightbox；其他非鉴权运行期异常当次降级但不永久缓存。
- **审查安排、Runbook 与录屏计划（波及面：`design.md` `## 本次审查安排`、`## Milestone 规划`、`## Runbook for Reviewer`）**：
  - 核实 `## 本次审查安排` 已纳入 `product-journey-review`（与 `change-code-review` 共享冻结提交与隔离运行现场，且会被 `scripts/check_change_unit_archived.py` 自动校验 `review.md` 覆盖），Runbook 补齐隔离真实前端构建 + 模拟 0.4.6 旧壳 `405` / 新壳 `200` 回环宿主 + Playwright Chromium `1440×900` 实测步骤与健康检查，并安排对应关键旅程录屏。
  - 核实前端测试命令已统一更正为 `npm --prefix src/IM/frontend run test ...`，Rust 测试覆盖 `updater::`、`boot_context`、`image_viewer`，且全篇 grep 零残留 `--update-shell-fingerprint` / `@nano/im-frontend`，生成脚本参数统一为 `--ack-shell-protocol`。
- **契约层增量（波及面：`specs/im/desktop-client.md` 与 `design.md` `## 契约层增量`）**：
  - 核实新增镜像文件 `docs/changes/bugfix-1175-desktop-shell-protocol-guard-and-image-viewer-fallback/specs/im/desktop-client.md` 已精准锚定 `docs/specs/im/desktop-client.md` 既有两条 Requirement（`Desktop 客户端保持系统登录自启、菜单栏或系统托盘常驻与受管更新` 与 `Desktop 支持主聊天与话题图片的独立原生看图窗口及会话隔离生命周期`），完整保留全部既有适用 Scenario，新增/修订条款以消费方可观察行为表述，不误判等价实现且不破坏既有条款前提。
- **未受影响部分沿用**：
  - `retained_from: Round 1`：单源架构归属与包边界合规性、五端对齐矩阵（本轮亦复跑 `docs_check.parse_platform_parity_matrix` 确认 5 行全过）、无新原型判断、无一次性部署迁移判断、单 `M1` 拆分合理性及 `M1/.gitkeep` 骨架均未发生实质变化，沿用 Round 1 核查证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | accepted — 改用 TS Compiler API 提取 `Bodies`、`z.custom` 固定占位、补齐 WS 协议并移除 UI 内部 iframe 协议、补全 `optional_capabilities` 校验不变量 | `design.md` `## 现状分析` / `## 关键决策` #3；实测 `z.toJSONSchema(..., { io: 'output', unrepresentable: 'any' })` 对全部 76 个目标 schema 通过 | `closed` |
| `R1-C2` | accepted — 覆盖 `405`/`404` 路由缺失判定、排除 `401`/`403`/`409 desktop_session_changed` 降级、`ChatImageInvalidationBridge` 跳过无效调用 | `design.md` `## 关键决策` #4 与 `## 接口与数据流` #3 时序图完整覆盖各状态分支与缓存重置 | `closed` |
| `R1-C3` | accepted — 纳入 `product-journey-review` 与隔离真实构建前端 + 回环宿主（旧壳 `405` / 新壳 `200`）+ Chromium 旅程 Runbook | `design.md` `## 本次审查安排`、`## Milestone 规划` 与 `## Runbook for Reviewer` §2 均已落实 | `closed` |
| `R1-W1` | accepted — 改为录制旧壳 `405` 降级看图灯箱关键旅程（`1440×900`） | `design.md` `## 本次审查安排 -> 关键旅程录屏` 已明确场景、视口与不入仓交付方式 | `closed` |
| `R1-W2` | accepted — 创建镜像 `specs/im/desktop-client.md` 精准锚定两条既有 Requirement 并保留全部既有 Scenario | 已逐条核对 `specs/im/desktop-client.md` 与 `docs/specs/im/desktop-client.md` 标题和既有 Scenario，且 `design.md` 已链接 | `closed` |
| `R1-W3` | accepted — 修正前端命令为 `npm --prefix src/IM/frontend run test ...`、补齐 Rust `boot_context`/`image_viewer` 测试、全篇统一 `--ack-shell-protocol` | `design.md` `## Milestone 规划` / `## Runbook for Reviewer`；grep 确认零残留旧包名与旧标志 | `closed` |
| `R1-R1` | accepted — TS 脚本改用 `fs.readFileSync` + `JSON.parse` 读取 JSON | `design.md` `## 现状分析` 与 `## 关键决策` #1 已明确 | `closed` |
| `R1-R2` | accepted — 不支持缓存绑定 `subscribeDesktopBootContext` + 导出测试重置辅助函数，修正 `incident.md` 常量名 | `design.md` `## 关键决策` #4 与 `git diff incident.md`（L70 已改为 `window.__CREWDEN_DESKTOP__`） | `closed` |

### Issues

无。

### Recommendations

- **`R2-R1`**：执行关键旅程录屏时，建议按 `docs/development/journey-recording.md` 约定将原件与说明保存到 `~/.cache/nano-evidence/journeys/bugfix-1175-desktop-shell-protocol-guard-and-image-viewer-fallback/`，确保 `e2e-down.sh` 与后续 worktree 清理后仍可追溯查看。
