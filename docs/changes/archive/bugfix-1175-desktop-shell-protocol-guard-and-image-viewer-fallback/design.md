# bugfix-1175: 根治桌面端 HotBundle 壳协议错配并修复热更新后聊天图片打不开 — 技术方案

> 对齐: [incident.md](incident.md) v1

## Changelog

- 2026-12-26 (M1): 独立交付审查修复——同步 `packages/product-contracts/src/node-update.ts` `DESKTOP_SHELL_PROTOCOL` 并纳入 `compareDesktopShellProtocol` 强制校验（`Node` 侧升级为 `native-sync`）；扩展 `Bodies` AST 指纹追踪 re-export 与 `typeof <schema>` Zod 声明；将所有 `409` 冲突纳入非降级隔离；将旧壳不可用缓存改为按 boot context scope 隔离避免局部 mock 失败。

## 现状分析

### 涉及范围

- **桌面壳协议与契约层**：
  - `packages/product-contracts/src/desktop-shell-protocol.json`（新增）：macOS / Windows `shell_protocol` 版本、可选兼容能力声明与桌面壳契约指纹基线的单一事实源（TS 脚本通过 `fs.readFileSync` + `JSON.parse` 读取，不要求开启 `resolveJsonModule`）。
  - `packages/product-contracts/src/desktop-local-wire.ts`：`desktopBootPayload` 增加可选字段 `shellProtocol` 与 `capabilities`（`{ imageViewer?: boolean }`）。
  - `scripts/generate-desktop-http.ts` & `scripts/render-desktop-local.ts`：从 `desktop-shell-protocol.json` 生成 `CURRENT_DESKTOP_SHELL_PROTOCOL` 到 `apps/desktop/src/generated_desktop_local.rs`，并在 `--check` / 默认生成模式下校验壳契约指纹（仅在显式 `--ack-shell-protocol` 时刷新 `contract_fingerprint`）。
  - `scripts/contract-inventory/desktop-shell-protocol.ts`（新增）& `scripts/contract-inventory/index.ts`：计算桌面壳对外契约的确定性 SHA-256 指纹，并校验 `desktop-shell-protocol.json`、`apps/desktop/src/generated_desktop_local.rs`、`scripts/build-desktop-archives.py` 的单源一致性与 `optional_capabilities` 合法性不变量。
- **Desktop Rust 宿主与打包脚本**：
  - `apps/desktop/src/updater.rs`：`CURRENT_DESKTOP_SHELL_PROTOCOL` 改为直接复用 `generated_desktop_local::CURRENT_DESKTOP_SHELL_PROTOCOL`。
  - `apps/desktop/src/host_server/boot_context.rs`：在 `window.__CREWDEN_DESKTOP__` 注入 `shellProtocol` 与 `capabilities: { imageViewer: true }`。
  - `apps/desktop/src/generated_desktop_local.rs`（自动生成）。
  - `scripts/build-desktop-archives.py`：`PLATFORM_CONFIG[*]["shell_protocol"]` 改为直接读取 `packages/product-contracts/src/desktop-shell-protocol.json`。
- **桌面前端看图降级与上下文**：
  - `src/IM/frontend/src/desktop/desktop-context.ts`：透传 `shellProtocol` / `capabilities`，提供 `getDesktopShellProtocol()` 与 `getDesktopCapability()`。
  - `src/IM/frontend/src/features/chat/image-viewer/chat-image-stream-context.tsx`：移除 `.catch(() => {})` 静默吞错；结合三态宿主能力与 HTTP 错误分类（`404`/`405` 缓存窗口级不支持并降级页内 Lightbox；`401`/`403`/`409 desktop_session_changed` 不降级；其他非鉴权运行期异常当次降级不永久缓存），并让 `ChatImageInvalidationBridge` 在已知不支持时跳过无效的 `invalidate` 请求。
- **测试**：
  - `apps/desktop/tests/http-contracts.test.ts`（新增契约指纹漂移拦截——含修改 `interface Bodies` 请求字段、响应字段、`optional_capabilities` 不变量与单源一致性测试）；
  - `tests/unit/test_desktop_packaging.py`（核对新版本号 `7/8` 及与 `desktop-shell-protocol.json` / `generated_desktop_local.rs` 一致性）；
  - `apps/desktop/src/host_server/tests/`（核对 `boot_context` 下发 `shellProtocol` 和 `capabilities.imageViewer`）；
  - `src/IM/frontend/src/features/chat/image-viewer/chat-image-viewer.test.tsx`（覆盖新壳直开原生窗、0.4.6 旧壳 `405`/`404` 自动降级页内 Lightbox 且后续不重发、0.4.9 过渡壳直开原生窗、显式 `imageViewer: false` 直走 Lightbox、以及 `401`/`403`/`409 desktop_session_changed` 不降级隔离测试）。

### 既有约束

- 遵循 `AGENTS.md` 架构边界：所有 Desktop ↔ UI 共享契约定义在 `packages/product-contracts/`，Rust 侧校验/路由/常量由 `scripts/generate-desktop-http.ts` 生成，禁止手改 `generated_desktop_*.rs`。
- `pnpm run check:client-contracts` 与 `pnpm run inventory:contracts` 均为 CI 必需检查；`tests/unit/test_desktop_packaging.py` 由 `repo_contracts` CI job 执行；前端测试不在 `pnpm-workspace.yaml` 中，必须通过 `npm --prefix src/IM/frontend run test` 执行。
- 实测核实：`apps/desktop/src/generated_desktop_http.rs` 与 `0.4.6` 基线均使用 Axum `0.7` `.fallback(get(handle_static_or_spa))`，对未注册的 `POST /desktop/v1/image-viewer/open` 返回 **`405 Method Not Allowed`**（空响应体），而非仅 `404`。
- 实测核实：`packages/product-contracts/src/desktop-http.ts` 中请求体定义在编译期 `interface Bodies`，`attachmentPreview.response`（`previewBytes`）使用 `z.custom<Response>`（在 `zod@4.6.6` 调用 `z.toJSONSchema` 会抛错），`desktopQueries` 为普通 `{ required, optional }` 对象。
- 仅在 `packages/product-contracts/src/desktop-local-wire.ts` 扩展可选字段，保持对旧版宿主完全向后兼容；保持 `updater_protocol = 1` 与 `data_epoch = 1` 不变，仅升级 `shell_protocol`（macOS `6 → 7`，Windows `7 → 8`）。

### 可复用能力

- **`scripts/generate-desktop-http.ts` + `scripts/render-desktop-local.ts`**：已负责生成 `apps/desktop/src/generated_desktop_http.rs` 与 `generated_desktop_local.rs`，直接扩展发射 `CURRENT_DESKTOP_SHELL_PROTOCOL` 与指纹检查即可。
- **`scripts/contract-inventory/index.ts` 与已引入的 `typescript` Compiler API**：已作为统一契约盘点入口并在 CI 与单测中执行，可直接复用 `typescript` 解析 `desktop-http.ts` 中的 `interface Bodies` 及其引用类型，并挂入 `compareDesktopShellProtocol()` 检查。
- **`ChatImageViewerCanvas`（`variant="lightbox"`）**：已在桌面 Web 完整实现原图加载、同会话连续切图、缩放平移、键盘导航、Esc 关闭与会话失权自动关闭；桌面降级模式直接复用它并省略 `onPopOut` 即可。
- **`DesktopApiError`（`src/IM/frontend/src/desktop/desktop-api.ts`）**：`hostFetchJson` / `authedDesktopJson` / `systemActionEpoch` 均统一抛出带 `status` 与 `code` 字段的 `DesktopApiError`，前端可直接按 HTTP 状态码和错误码精确分流。

### 相关历史

- `feat-1154-chat-image-window`（`556734163`）：新增 `/desktop/v1/image-viewer/open|state|invalidate` 与原生独立看图窗，因未升级 `shell_protocol` 且前端 `.catch(() => {})` 吞错引发本次 P1 故障。
- `feat-821-desktop-seamless-updates`：确立 `shell_protocol` 决定 `HotBundle` vs `Installer` 升级路径的机制。
- `bugfix-1174-lan-relocate-hold-and-release-trust`：后续将调整 Desktop 宿主换址与更新错误契约，本 unit 建成的 CI 门禁将直接保护其不发生协议漏提。

## 架构总览

```mermaid
flowchart LR
    SSOT["desktop-shell-protocol.json\n(platforms + optional_capabilities + contract_fingerprint)"]
    Contracts["packages/product-contracts\n(desktop-http + Bodies AST + desktopQueries\n+ desktopHistorySocket + desktopBootPayload + window-bridge)"]
    Gen["scripts/generate-desktop-http.ts\n(--check / --ack-shell-protocol)"]
    Inv["scripts/contract-inventory\n(desktop-shell-protocol.ts)"]
    Rust["apps/desktop/src/\ngenerated_desktop_local.rs\nupdater.rs & boot_context.rs"]
    Py["scripts/build-desktop-archives.py\n& test_desktop_packaging.py"]
    UI["Frontend desktop-context.ts &\nchat-image-stream-context.tsx"]

    SSOT --> Gen
    Contracts --> Gen
    Contracts --> Inv
    SSOT --> Inv
    Gen --> Rust
    SSOT --> Py
    Rust -->|"boot_context: shellProtocol + capabilities"| UI
    UI -->|"supported -> native window\n405/404 or unsupported -> in-page Lightbox\n401/403/409 -> no fallback"| UI
```

改动前：`shell_protocol` 手写在 Rust、Python 打包脚本与测试三处，和真实接口契约完全脱钩；前端不感知宿主能力，盲调新路由并静默吞掉 `405`/`404`。  
改动后：`desktop-shell-protocol.json` 成为唯一协议与指纹基线来源，Rust 代码生成与 Python 打包直接消费它；任何跨宿主↔前端契约变更（包括 `interface Bodies` 请求体字段）都会使确定性指纹变化并阻断 CI，必须显式确认并更新基线；同时宿主在 `boot_context` 上报协议号与能力，前端区分路由缺失（`405`/`404`）、会话/鉴权错误（`401`/`403`/`409`）与运行期失败，安全降级到页内 Lightbox。

## 关键决策

### 1. **以 `packages/product-contracts/src/desktop-shell-protocol.json` 作为 `shell_protocol` 与契约指纹基线的单一事实源**
- **理由**：JSON 可被 TypeScript（经 `fs.readFileSync` + `JSON.parse`，兼容未开 `resolveJsonModule` 的 tsconfig）、Python（`build-desktop-archives.py` 与 pytest）和 Rust 代码生成直接共享，彻底消除三处硬编码漂移。
- **拒绝备选**：在 Rust 源码中正则解析常量给 Python 读（脆弱且双向耦合）；或在打包脚本中按 git diff 推断协议号（不可复现）。

### 2. **默认运行代码生成不静默刷新 `contract_fingerprint`，必须通过 `--ack-shell-protocol` 显式确认协议变更**
- **理由**：防止开发者修改 `desktop-http.ts` 后顺手跑一次生成脚本就把指纹静默覆写。仅当传入 `--ack-shell-protocol` 时才更新 `desktop-shell-protocol.json` 中的 `contract_fingerprint`，默认生成与 `--check` 均严格比对并输出明确指引；同时 `inventory:contracts` 独立校验指纹与不变量。
- **拒绝备选**：仅依赖 PR 模板人工勾选（历史已证明会遗漏）。

### 3. **覆盖真实跨宿主↔UI 边界计算确定性契约指纹（包含 AST 提取的 `Bodies` 请求体与安全处理 `z.custom`）**
- **理由**：
  - **请求体覆盖**：`desktopHttp` 运行时条目不含请求体 schema，所有请求体结构定义在 `packages/product-contracts/src/desktop-http.ts` 的 `interface Bodies` 及其关联类型。使用已安装的 `typescript` Compiler API 解析 `desktop-http.ts` 及其内部导入的 `packages/product-contracts/src/*.ts`，提取 `Bodies` 每个属性的展开规范化类型文本（去除注释与空白差异，展开同一文件及本包类型别名），使任何增删改请求体字段都会确定性改变指纹。
  - **运行时响应与元数据覆盖**：对 `desktopHttp` 逐项序列化 `{ method, path, body, responseType, raw }`；对存在 `response` 的条目，若 `responseType === 'bytes'`（即 `z.custom<Response>`）则序列化为固定标记 `{ "$custom": "bytes-response" }`，其余使用 `z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' })`（若仍出现自定义 schema 则转为稳定标记而非崩溃）。
  - **真实宿主↔UI 边界对齐**：纳入 `desktopQueries`（规范化 `{ required, optional }` 排序数组）、`desktopHistorySocketRequest`、`desktopHistorySocketReply`、`desktopBootPayload`、`desktopWindowEvents`、`desktopShellReady`、`desktopNavigation`；**不纳入**仅在前端与 `/trajectory` iframe 间通信的 `viewerHostMessage` / `viewerFrameMessage`，避免纯 UI 内部改动误报。
  - **`optional_capabilities` 校验不变量**：`compareDesktopShellProtocol()` 除比对指纹外，还强制校验：
    1. `platforms['desktop-darwin-arm64'].shell_protocol` 与 `platforms['desktop-win32-x64'].shell_protocol` 均为正整数，且与 `apps/desktop/src/generated_desktop_local.rs`、`scripts/build-desktop-archives.py` 读取结果完全一致；
    2. 每个 `optional_capabilities.<name>` 必须有非空 `operations`（且每一项都存在于 `desktopHttp`）、非空 `fallback` 说明，以及两个平台的正整数 `min_shell_protocol`（且 `min_shell_protocol[p] <= platforms[p].shell_protocol`）。

### 4. **采用三态能力判定 + 精确 HTTP 状态分流，兼容 0.4.6 旧壳（405）、0.4.9 过渡壳与 0.4.10+ 新壳，并严守会话隔离**
- **理由**：
  - **显式不支持（`capabilities.imageViewer === false`）或本窗口已缓存不支持**：直接打开页内 Lightbox，不发网络请求；`ChatImageInvalidationBridge` 同步跳过 `invalidateDesktopImageViewer`。
  - **显式支持（`capabilities.imageViewer === true`）或旧壳未下发能力字段（`undefined`）**：发起 `openDesktopImageViewer(...)`：
    - 成功（0.4.10+ 新壳或带 `feat-1154` 路由的 0.4.9 过渡壳）→ 打开原生独立看图窗，对 0.4.9 零回退。
    - 失败且 `error instanceof DesktopApiError`：
      - **`status === 401 || status === 403 || (status === 409 && error.code === 'desktop_session_changed')`**：属于鉴权失效或切服/登出竞态，**绝不降级打开 Lightbox**，保持会话隔离。
      - **`status === 404 || status === 405`**（0.4.6 旧壳 Axum `.fallback(get(...))` 实际返回 `405`）：若宿主未显式声明 `capabilities.imageViewer === true`，则写入窗口级「`imageViewer` 不支持」缓存（并绑定 `subscribeDesktopBootContext` 在上下文切换/测试重置时自动清空，另导出测试重置辅助函数），随后立即打开页内 Lightbox；后续点击直走页内 Lightbox，不再发无效 405/404 请求，同时 `ChatImageInvalidationBridge` 也跳过无效 `invalidate`。
      - **其他非鉴权错误**（如 `500`/`503`/网络或原生窗口创建异常）：当次降级打开页内 Lightbox 保证图片可看，但不永久标记宿主不支持。
- **拒绝备选**：仅判断 `404`（在真实 0.4.6 Axum 宿主上永远不命中）；或不区分 `401`/`403`/`409` 无条件降级（破坏撤权与切服隔离）。

### 5. **Desktop 降级页内 Lightbox 复用 `ChatImageViewerCanvas` 且不展示 Web 专属“新标签页弹出”按钮**
- **理由**：桌面 Web Lightbox 的 `onPopOut` 调用 `window.open('/image-viewer?...')`，在 Desktop WebView 中不是预期行为；降级模式下传 `onPopOut={desktop ? undefined : handlePopOut}`，完整保留原图加载、同会话连续切图、缩放平移、键盘快捷键、Esc 返回焦点与会话失权即时关闭。
- **无需新建原型**：复用 `feat-1154` 已评审验收的 `ChatImageViewerCanvas` Lightbox 画面，无新视觉设计决定。

## 接口与数据流

### 1. `packages/product-contracts/src/desktop-shell-protocol.json`

```json
{
  "platforms": {
    "desktop-darwin-arm64": { "shell_protocol": 7 },
    "desktop-win32-x64": { "shell_protocol": 8 }
  },
  "optional_capabilities": {
    "imageViewer": {
      "operations": ["imageViewerOpen", "imageViewerState", "imageViewerInvalidate"],
      "min_shell_protocol": {
        "desktop-darwin-arm64": 7,
        "desktop-win32-x64": 8
      },
      "fallback": "in-page ChatImageViewerCanvas lightbox when host lacks capability or returns 404/405/runtime error"
    }
  },
  "contract_fingerprint": "<64-char lowercase sha256>"
}
```

### 2. `desktopBootPayload` 扩展（`packages/product-contracts/src/desktop-local-wire.ts`）

- 新增可选字段：
  - `shellProtocol: z.number().int().min(1).optional()`
  - `capabilities: z.object({ imageViewer: z.boolean().optional() }).optional()`
- `apps/desktop/src/host_server/boot_context.rs` 注入：
  - `"shellProtocol": crate::updater::CURRENT_DESKTOP_SHELL_PROTOCOL`
  - `"capabilities": { "imageViewer": true }`

### 3. 看图请求与降级时序

```mermaid
sequenceDiagram
    participant U as User
    participant UI as ChatImageStreamProvider
    participant Host as Desktop Host (Axum)

    U->>UI: 点击聊天/话题受保护图片
    alt capabilities.imageViewer === false 或当前上下文已缓存不支持
        UI->>UI: 直接打开页内 ChatImageViewerCanvas (variant="lightbox", 无 popout)
    else capabilities.imageViewer === true 或 undefined
        UI->>Host: POST /desktop/v1/image-viewer/open
        alt 200 OK (新壳或 0.4.9 过渡壳)
            Host-->>UI: { ok: true, viewer_id }（弹出原生独立看图窗）
        else 401 / 403 / 409 desktop_session_changed
            Host-->>UI: Auth / Session Error
            UI->>UI: 不降级打开 Lightbox（严守会话隔离）
        else 405 / 404 (0.4.6 旧壳无路由)
            Host-->>UI: 405 Method Not Allowed / 404
            UI->>UI: 非显式支持时标记本上下文不支持，跳过后续 open/invalidate
            UI->>UI: 立即打开页内 ChatImageViewerCanvas (variant="lightbox", 无 popout)
        else 其他非鉴权异常 (5xx / 窗口创建失败)
            Host-->>UI: Runtime Error
            UI->>UI: 当次降级打开页内 Lightbox（不永久缓存不支持）
        end
    end
```

## 五端对齐矩阵

| 平台名称 | 处置方式 | 验证投影 |
|---|---|---|
| `Web` | `shared` | 普通桌面 Web（`>= 1024px`）与移动端继续使用原有页内 Lightbox（保留 `popout`）与原预览逻辑，通过 `chat-image-viewer.test.tsx` 与浏览器隔离实测回归验证无回退 |
| `Desktop (macOS)` | `native-sync` | `shell_protocol` 提升至 `7`（由单源生成至 Rust 与打包脚本），`boot_context` 下发 `shellProtocol: 7` 与 `capabilities.imageViewer: true`，前端具备旧壳 405/404 与运行期降级能力；通过 Rust 单测、打包单测、前端组件测试、契约盘点与隔离真实宿主+Chromium 旅程实测验证 |
| `Desktop (Windows)` | `native-sync` | `shell_protocol` 提升至 `8`（同单源生成至 Rust 与打包脚本），`boot_context` 下发 `shellProtocol: 8` 与 `capabilities.imageViewer: true`，前端共享降级逻辑；通过条件编译常量校验、打包单测与契约测试验证（Windows 真机安装器运行边界由 CI Windows 构检覆盖） |
| `iOS` | `platform-exempt` | iOS 为独立 SwiftUI 应用，无 Desktop HotBundle 与 `shell_protocol` 机制，也不消费 `desktop-http.ts` / `desktopBootPayload` |
| `Node (macOS / Windows / Linux)` | `native-sync` | `packages/product-contracts/src/node-update.ts` 的 `DESKTOP_SHELL_PROTOCOL` 同步提升至 `7/8` 并纳入 `compareDesktopShellProtocol` 校验，保证 `apps/node/src/update-worker.ts` 托管桌面节点热更新同代校验一致，通过 `apps/node/tests/node-updater.test.ts` 验证 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Desktop 契约、实现与真实降级旅程 | 1) `shell_protocol` 是否真正收口单一事实源，且 CI 指纹门禁能否同时拦住修改 `Bodies` 请求体字段、响应字段或新增路由却未同步处理协议的场景；2) `boot_context` 协议与能力下发是否向后兼容旧壳，且 `classify_target_release` 对 macOS `6→7` / Windows `7→8` 正确判为 `Installer`；3) 真实跨组件旅程中，当回环宿主模拟 0.4.6 旧壳对 `POST /desktop/v1/image-viewer/open` 返回真实 `405` 且无 `capabilities` 时，点击聊天图片是否立即打开页内 Lightbox（无 Web `popout` 按钮、可看高清原图、连续切图、缩放、Esc 关图不丢焦点、二次点击不再发 405 请求），且新壳 `boot_context` 正确携带 `shellProtocol` 与 `capabilities.imageViewer: true` 并正常请求原生看图窗接口；4) 最终 delta-spec 是否与实现一致 | `change-code-review`（含 `corrected-delta`）+ `product-journey-review`（交付审查同组共享冻结提交与隔离运行现场） | 审阅冻结提交 diff；核验并复跑 `pnpm run check:client-contracts`、`pnpm run inventory:contracts`、`pnpm run typecheck`、`npm --prefix src/IM/frontend run test`、`pnpm exec vitest run apps/desktop/tests/http-contracts.test.ts`、`cargo test --manifest-path apps/desktop/Cargo.toml`（含 `updater::`、`boot_context`、`image_viewer`）与 `.venv/bin/python -m pytest tests/unit/test_desktop_packaging.py`；并在隔离 IM + 真实前端构建产物 + 本地回环代理（模拟旧壳 405 与新壳 200 双场景）的真实 Chromium 浏览器现场中操作点击图片、核实网络请求与画面截图及录屏原件 |

**关键旅程录屏**: 需要录制。录制场景：在隔离现场（`1440×900` 桌面视口，真实构建前端 + 模拟 0.4.6 旧壳无 `capabilities` 且对 `POST /desktop/v1/image-viewer/open` 返回 `405` 的回环宿主）中，展示「旧壳热更新后点击聊天图片 → 立即降级打开页内看图灯箱（无 Web `popout` 按钮）→ 切图、缩放 → 按 `Esc` 关闭回到聊天并再次点击不再触发 405」完整修复后旅程（录屏保存至本会话证据目录并在最终回复中交付 owner，不提交入仓库）。

## 契约层增量 (delta-spec)

- Desktop 客户端更新与独立看图窗：[specs/im/desktop-client.md](specs/im/desktop-client.md)（锚定 `docs/specs/im/desktop-client.md` 中既有 `Requirement: Desktop 客户端保持系统登录自启、菜单栏或系统托盘常驻与受管更新` 与 `Requirement: Desktop 支持主聊天与话题图片的独立原生看图窗口及会话隔离生命周期`，保留全部既有适用 Scenario）。
- 其他包（`im-server`、`node`、`personal-assistant`、`channels`）：`no spec delta`（均不改变现有消费者保证）。

## Milestone 规划

| ID | 依赖 | 并行组 | 文件范围 | `[reviewer]` 退出标准 | `[worker]` 退出标准 |
|---|---|---|---|---|---|
| `M1-shell-protocol-guard-and-image-fallback` | 无 | A | `packages/product-contracts/src/desktop-shell-protocol.json`, `packages/product-contracts/src/desktop-local-wire.ts`, `scripts/generate-desktop-http.ts`, `scripts/render-desktop-local.ts`, `scripts/contract-inventory/desktop-shell-protocol.ts`, `scripts/contract-inventory/index.ts`, `scripts/build-desktop-archives.py`, `apps/desktop/src/generated_desktop_local.rs`, `apps/desktop/src/updater.rs`, `apps/desktop/src/host_server/boot_context.rs`, `src/IM/frontend/src/desktop/desktop-context.ts`, `src/IM/frontend/src/features/chat/image-viewer/chat-image-stream-context.tsx`, 及对应测试文件 | 1) 旧壳（macOS `6` / Windows `7`）检查到新版清单（macOS `7` / Windows `8`）时进入 `Installer` 而非 `HotBundle`；2) 真实浏览器隔离现场中，面对模拟 0.4.6 旧壳（无 `capabilities` 且对 `POST /desktop/v1/image-viewer/open` 返回 `405`）点击聊天图片，立即打开无 `popout` 按钮的页内看图灯箱，支持原图、切图、缩放与 `Esc` 关闭，且再次点击不再发 `405`；3) 在新版宿主（`boot_context` 含 `shellProtocol` 与 `capabilities.imageViewer: true`）中点击图片正常请求原生看图窗接口；4) `401`/`403`/`409 desktop_session_changed` 绝不降级打开灯箱；5) 模拟修改 `Bodies` 请求字段、响应字段或新增宿主路由而不更新协议/兼容声明时，自动化门禁稳定红灯报错 | 1) `pnpm run check:client-contracts`、`pnpm run inventory:contracts`、`pnpm run typecheck` 全绿；2) `npm --prefix src/IM/frontend run test -- src/features/chat/image-viewer/chat-image-viewer.test.tsx`（含 0.4.6 `405`/`404` 降级、0.4.9 过渡壳、新壳、显式关闭能力及 `401`/`403`/`409` 隔离用例）与全量 `npm --prefix src/IM/frontend run test` 全绿；3) `pnpm exec vitest run apps/desktop/tests/http-contracts.test.ts`（含修改 `Bodies`、响应字段与 `optional_capabilities` 负例拦截）全绿；4) `cargo test --manifest-path apps/desktop/Cargo.toml`（覆盖 `updater::`、`boot_context`、`image_viewer`）与 `.venv/bin/python -m pytest tests/unit/test_desktop_packaging.py` 全绿；5) 真实隔离前端+回环宿主 Chromium 旅程验证与关键旅程录屏完成并留存原始证据 |

## 风险与回退

- **风险 1**：升级 `shell_protocol`（macOS `6→7`、Windows `7→8`）会使存量旧壳在下一次更新时下载全量安装包（`.dmg` / `.exe`）。
  - **缓解**：这正是修复 0.4.6 旧壳缺少 `feat-1154` 原生二进制所必需的动作；后续纯 UI/Node 更新在不触碰宿主契约时仍正常走 HotBundle。
- **风险 2**：AST 提取 `Bodies` 类型或 Zod JSON Schema 序列化在依赖升级时可能产生格式漂移。
  - **缓解**：指纹计算过滤注释/空白并对对象键递归稳定排序；`z.custom` 使用固定占位标记不抛错；指纹失配时打印结构化差异项便于定位。
- **回退方案**：如发布后发现问题可直接回退本 PR；`desktopBootPayload` 新增字段均为 optional，无持久化迁移负担。

## 一次性部署迁移

无。

## Runbook for Reviewer

### 1. 静态契约、单测与 Rust / 打包校验

在 worktree 根目录（`/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-1175-desktop-shell-protocol-guard-and-image-viewer-fallback`）执行：

```bash
pnpm run check:client-contracts
pnpm run inventory:contracts
pnpm run typecheck
pnpm exec vitest run apps/desktop/tests/http-contracts.test.ts
npm --prefix src/IM/frontend run test -- src/features/chat/image-viewer/chat-image-viewer.test.tsx
cargo test --manifest-path apps/desktop/Cargo.toml updater::
cargo test --manifest-path apps/desktop/Cargo.toml boot_context
cargo test --manifest-path apps/desktop/Cargo.toml image_viewer
/Users/czj/Repos/nano-multiagent/.venv/bin/python -m pytest tests/unit/test_desktop_packaging.py
```

### 2. 隔离真实前端 + 回环宿主跨组件旅程现场

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离前端 + 模拟旧壳(405)/新壳(200) 回环宿主 | `kill <journey_pid>`（或清理 `scratch/bugfix-1175-journey/` 临时进程） | 先构建真实前端 `npm --prefix src/IM/frontend run build`，再启动本 unit 的隔离回环验证宿主服务 `node <artifact_dir>/scratch/bugfix-1175-journey/server.mjs --dist src/IM/frontend/dist --mode old-shell-405|new-shell`（端口动态分配，挂载真实 `dist/`、注入目标 `window.__CREWDEN_DESKTOP__`、提供真实受保护 PNG 图片与会话数据；`old-shell-405` 模式复刻真实 0.4.6 Axum 对 `POST /desktop/v1/image-viewer/open` 返回 `405` 且省略 `capabilities`） | `curl -fsS http://127.0.0.1:<port>/health` 返回 `200`，且在真实 Chromium（Playwright）以 `1440×900` 打开聊天页点击图片完成验证与录屏；审查完成前保持隔离目录与原始截图/录屏/网络日志可读 |
