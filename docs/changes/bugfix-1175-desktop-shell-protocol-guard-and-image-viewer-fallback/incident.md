# bugfix-1175: 根治桌面端 HotBundle 壳协议错配并修复热更新后聊天图片打不开

## Relations

- Related: `feat-1154-chat-image-window`, `feat-821-desktop-seamless-updates`, `bugfix-1174-lan-relocate-hold-and-release-trust`

## 原始报告

### 反馈 #9

> 9. [P1] HotBundle 后点图片打不开（feat-1154 新增 host 路由但未提升 shell_protocol）— REPRODUCED
>
> 现象：0.4.6 客户端自动 HotBundle 到 0.4.9 后，聊天里的图片点不开（独立看图窗不弹），其他功能正常。
>
> 定位（当前，基线 186277d2c）：
> - feat-1154（556734163，2026-12-25）新增桌面端独立看图窗，前端调用 host 路由 /desktop/v1/image-viewer/open|state|invalidate（apps/desktop/src/generated_desktop_http.rs:55-57）；该路由只在含 feat-1154 的 host 二进制中存在，0.4.6 的 host 没有（git merge-base --is-ancestor 556734163 9088db43e 为 false）。
> - 0.4.6 / 0.4.8 / 0.4.9 的 shell_protocol 实测均为 7，classify_target_release 因此判定可 HotBundle：只替换 UI bundle、不替换 host 二进制。
> - 前端点击图片走 src/IM/frontend/src/desktop/desktop-api.ts:356 的 imageViewerOpen → host 无该路由 → 404 → 看图窗不打开。
>
> 根因：新增 host 端能力（路由 / host-bridge）没有同步提升 shell_protocol，也没有能力协商；HotBundle 只换 UI 不换 host，造成 UI/host 能力错配。
>
> 建议：
> 1. 凡新增或变更 host 路由 / host-bridge，必须提升 shell_protocol，让 classify_target_release 拒绝 HotBundle、要求全量安装。
> 2. 或前端调用新 host 路由前做能力探测，缺失时降级为旧的页内看图。
> 3. HotBundle 决策应校验 host 二进制的版本/能力集，而不只看 shell_protocol。

### 用户发起说明

> 还有个关联问题。更新之后图片打不开了

## 澄清记录

- Q1（关于是否仅做点状修复以及立项方式）：用户追问修复是否足够本质，并确认是否单独开一个 P1 unit，按三层根治方案推进（`shell_protocol` 单一事实源 + CI 契约指纹门禁防漏提、宿主运行期声明协议/能力 + 前端优雅降级、以及立即提升 `shell_protocol` 并修复看图窗降级）。
  A: > 你修的够本质吗，我想彻底的修，不要以后再出现。shell_protocol是什么意思
  （Agent 解释 `shell_protocol` 含义并给出三层彻底防复发方案后）
  A: > 好

## 现象与复现

1. 用户在 macOS 或 Windows 安装了不含 `feat-1154` 宿主二进制的旧版 Crewden Desktop（例如 Windows `0.4.6`，`shell_protocol = 7`；或 macOS 同协议旧壳，`shell_protocol = 6`）。
2. IM 服务端发布包含 `feat-1154` 的新版本（例如 `0.4.9`），清单中的 `shell_protocol` 未提升。
3. 旧版客户端自动检查更新，判定 `target.shell_protocol == CURRENT_DESKTOP_SHELL_PROTOCOL`，执行 HotBundle 热更新：仅替换前端 UI 与 Node/IM 业务包，外层 Native 宿主二进制未更新。
4. 用户在聊天或话题消息列表中点击任意受保护聊天图片。
5. **实际结果**：点击毫无反应，既不弹出原生独立看图窗，也不打开页内看图灯箱，图片完全打不开。
6. **期望结果**：
   - 包含新原生宿主接口/能力且旧壳无法兼容的新版本，自动更新必须自动判定为需要安装新客户端安装包，而不是错误地执行 HotBundle；
   - 即便前端运行在不支持原生独立看图窗的旧壳环境下（或原生看图窗接口调用失败），点击聊天图片也必须无缝降级在页内看图灯箱中打开，绝不静默失效；
   - 后续任何新增或变更桌面宿主接口契约的代码提交，若未按规则升级 `shell_protocol` 或显式登记为向后兼容的可选能力，CI 必须自动拦截，杜绝再次发出错配的热更新包。

## 影响范围

- **受影响对象**：所有通过 HotBundle 自动热更新跨越 `feat-1154`（`556734163`）的 macOS 与 Windows Crewden Desktop 用户。属于 **P1 高频核心功能失效**（所有聊天图片点击均不可查看）。
- **结构性风险**：在缺少机械门禁的情况下，后续任何改动桌面宿主路由、请求/响应结构、启动上下文或窗口桥接协议的变更（包括后续的 `bugfix-1174` 及未来桌面原生能力）都可能再次漏提 `shell_protocol`，反复引发 HotBundle 壳/UI 错配。
- **数据风险**：无聊天数据损坏，但导致用户无法查看聊天原图。

## 根因分析（RCA）

> Agent 核查基线：`origin/develop`（`65e5b1b59`，已核实 `feat-1154` 提交 `556734163` 及当前桌面端打包与更新逻辑）。

1. **直接触发点：`feat-1154` 新增桌面宿主路由与原生窗口，却未提升 `shell_protocol`**
   - `feat-1154`（`556734163`）在 `packages/product-contracts/src/desktop-http.ts` 与 `apps/desktop/src/generated_desktop_http.rs` 新增了 `POST /desktop/v1/image-viewer/open`、`GET /desktop/v1/image-viewer/state`、`POST /desktop/v1/image-viewer/invalidate` 及原生独立看图窗 `apps/desktop/src/image_viewer_window.rs`。
   - 但 `apps/desktop/src/updater.rs` 的 `CURRENT_DESKTOP_SHELL_PROTOCOL` 与 `scripts/build-desktop-archives.py` 的 `PLATFORM_CONFIG[*]["shell_protocol"]` 仍停留在 macOS `6` / Windows `7`。
   - `apps/desktop/src/updater/release.rs` 的 `classify_target_release` 仅依据 `target.shell_protocol == CURRENT_DESKTOP_SHELL_PROTOCOL` 放行 `UpdaterMode::HotBundle`，导致旧壳拉下新 UI。
2. **直接放大器：前端盲调新宿主路由且静默吞掉 404**
   - `src/IM/frontend/src/features/chat/image-viewer/chat-image-stream-context.tsx` 在 Desktop 模式下无条件调用 `openDesktopImageViewer(...)`，直接用 `.catch(() => {})` 丢弃错误并同步返回 `true`，阻断了所有降级查看路径。
3. **结构性根因一：`shell_protocol` 多处手工写死且与桌面契约完全脱钩**
   - `shell_protocol` 当前分别手写在 `apps/desktop/src/updater.rs`、`scripts/build-desktop-archives.py` 与 `tests/unit/test_desktop_packaging.py` 三处，没有单一事实源。
   - 虽然仓库已有 `scripts/contract-inventory/` 校验 Rust 挂载路由与 `desktop-http.ts` 一致，但**没有任何机械门禁在桌面宿主对外契约（路由、请求/响应 schema、启动上下文或窗口桥接）发生变化时检查 `shell_protocol` 是否同步演进**。因此每次新增或修改桌面宿主接口都依赖人工记忆，极易遗漏。
4. **结构性根因二：宿主未向前端声明自身协议代次与可选能力**
   - `apps/desktop/src/host_server/boot_context.rs` 注入前端的 `window.__CREWDEN_DESKTOP_BOOT__` 仅含零散布尔位（如 `readHistory: true`），既不包含宿主当前 `shellProtocol` 版本号，也没有统一的可选能力声明，使前端无法在调用原生增强能力前判断当前壳是否支持。

## 修复方向

1. **第一层——建立桌面壳协议单一事实源与 CI 契约指纹门禁（防同类错误复发）**：
   - 将桌面端各平台的 `shell_protocol` 收口到单一事实源，Rust 宿主、打包脚本与测试统一以该来源为准，消除三处手写漂移。
   - 基于桌面宿主对外契约（HTTP 路由与请求/响应契约、启动上下文、窗口桥接协议等）生成确定性的契约指纹基线并纳入 CI 检查：一旦契约发生变化，CI 必须强制要求要么提升受影响平台的 `shell_protocol` 并更新基线，要么在契约中显式声明为向后兼容的可选增强能力（并满足对应降级要求），否则无法通过校验。
2. **第二层——宿主运行期上报协议版本与可选能力，消除前端盲调**：
   - 在宿主启动注入上下文中明确下发当前壳的 `shellProtocol`（及必要的宿主能力声明），前端在触发原生独立看图窗等增强能力前先检查宿主支持情况。
   - 规定前端调用桌面可选原生能力失败时禁止静默吞错阻断交互，必须有可预期的降级行为。
3. **第三层——立即止血线上问题**：
   - 同步提升桌面端 `shell_protocol`（macOS `6 → 7`、Windows `7 → 8`），确保未含 `feat-1154` 宿主二进制的旧客户端检查更新时正确走全量安装包升级（`Installer`），升级后获得完整的原生独立看图窗。
   - 修复聊天图片查看入口：在旧壳不支持独立看图窗能力或独立看图窗调用失败（含 404）时，无缝降级为页内看图灯箱（支持查看原图、连续切图与缩放关闭），确保无论客户端是否已完成全量换壳，聊天图片都不会打不开。

## 范围与非目标

- **包含范围**：
  - Desktop（macOS / Windows）`shell_protocol` 单一事实源、版本提升（macOS `6 → 7`，Windows `7 → 8`）与启动上下文协议/能力声明；
  - 桌面壳契约指纹基线与 CI 自动防回归门禁；
  - 桌面端前端聊天图片点击查看的能力判断与页内看图灯箱降级；
  - 打包脚本与跨端/契约回归测试。
- **非目标**：
  - 不改变 HotBundle 热更新与 Installer 全量安装器本身的双轨下载、校验和回滚架构；
  - 不修改独立看图窗自身的交互设计（`feat-1154` 既有体验保持不变）；
  - 不涉及局域网换址流程与私有发布源迁移（已由 `bugfix-1174` 独立承接）；
  - 不涉及 iOS 客户端与普通纯 Web 端（普通桌面 Web 既有页内看图灯箱行为保持不变）。

## 用户侧验收标准

### Requirement: 包含新原生宿主能力的版本不再向旧壳错误推送 HotBundle 热更新
当桌面端新版本引入旧壳不具备的原生宿主接口或能力时，旧版桌面客户端检查更新必须识别为需要下载安装新客户端安装包，不得仅替换前端业务包而留下不匹配的旧壳。

#### Scenario: 旧版桌面端检查到新版本时正确进入安装包升级路径
- **GIVEN** 用户当前运行的是不含独立看图窗宿主能力的旧版 macOS 或 Windows 桌面客户端
- **WHEN** 服务端发布包含本次修复的新版本且客户端检查更新
- **THEN** 客户端将其判定为需要安装新版本安装包（而非静默热更新业务包），并在完成安装包升级后可正常打开独立原生看图窗

### Requirement: 聊天图片在旧壳或原生看图窗不可用时自动降级为页内看图，绝不无响应
当桌面客户端当前宿主不支持原生独立看图窗，或打开原生看图窗请求失败时，用户点击聊天或话题中的图片必须自动在页内看图灯箱中正常打开，而不是点击毫无反应。

#### Scenario: 旧壳热更新环境下点击聊天图片自动在页内打开并支持浏览与关闭
- **GIVEN** 桌面端前端运行在尚不支持独立看图窗接口的旧版宿主中
- **WHEN** 用户在聊天消息列表或话题面板中点击任意受保护聊天图片
- **THEN** 页面不会静默无响应，而是立即在页内看图灯箱中打开该图片，支持查看清晰原图、在同会话图片间切换、缩放及按关闭/Esc 返回原消息位置

#### Scenario: 已升级新版宿主的桌面端点击聊天图片正常弹出原生独立看图窗
- **GIVEN** 用户已运行包含独立看图窗宿主能力的新版 macOS 或 Windows 桌面客户端
- **WHEN** 用户在聊天消息列表或话题面板中点击受保护聊天图片
- **THEN** 桌面端照常弹出并复用原生独立看图窗展示图片，保持原有连续切图与手势缩放体验

### Requirement: 桌面宿主接口契约变更未同步处理协议兼容性时在 CI 自动拦截
为了防止未来再出现“改了宿主接口却忘记升级壳协议”导致的热更新破损，任何新增或修改桌面宿主对外接口的变更，若既未提升壳协议版本、也未按规则显式声明向后兼容能力，必须在自动化检查阶段失败并给出明确指引。

#### Scenario: 模拟新增或修改桌面宿主接口但未升级壳协议时自动化门禁准确拦截
- **GIVEN** 开发者在桌面宿主接口契约中新增一条宿主路由或修改既有请求/响应字段，但未提升对应平台的壳协议版本，也未按向后兼容可选能力规则登记
- **WHEN** 运行仓库契约与文档/打包校验检查
- **THEN** 校验明确失败并指出受影响的桌面宿主契约变更，要求提升壳协议版本或按规则补齐兼容声明后方可通过
