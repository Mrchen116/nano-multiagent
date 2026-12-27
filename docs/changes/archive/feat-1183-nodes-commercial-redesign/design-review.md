# Design Review: feat-1183-nodes-commercial-redesign

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 `change-design-reviewer` (with `frontend-experience-review` design-mode perspective)
- **Target**: `docs/changes/feat-1183-nodes-commercial-redesign/` (`spec.md`, `design.md`, `specs/im/agents-nodes.md`, `specs/im/desktop-client.md`, `specs/im/auth-tenancy.md`, `prototype.html`)
- **review_mode**: `full`
- **mode_reason**: 首次 Gate 2 独立设计审查（Round 1），覆盖完整现状断言、架构与模块拆分、五端对齐矩阵、delta-spec 锚点与场景保留、原型实操体验、审查编组、录屏计划与 M1 退出标准。
- **started_at**: `2026-12-27T03:34:33+09:00`
- **completed_at**: `2026-12-27T03:40:00+09:00`
- **duration**: `~5m27s`

### Verdict

**Issues Found** — `3 CRITICAL` / `4 WARNING`

### Coverage 与证据

- **现状与真实产品入口核对**：已逐一核查 `src/IM/frontend/src/app/router.tsx`、`src/IM/frontend/src/features/settings/settings-center-nav.tsx`、`src/IM/frontend/src/features/settings/settings-page-shell.tsx`、`src/IM/frontend/src/features/settings/nodes/{nodes-page,node-details,node-update-panel,node-runtime-settings-section,browser-pairing-section,node-surface,node-display}.tsx`、`src/IM/frontend/src/desktop/{desktop-local-computer-card,desktop-node-onboarding-banner,desktop-api}.tsx/ts`、`src/IM/frontend/src/features/navigation/in-app-im-link.ts`、`src/IM/frontend/src/features/settings/models/models-page.tsx`、`src/IM/frontend/src/features/stale-while-error-settings.test.tsx`、`packages/product-contracts/src/desktop-http.ts` 及相关单测与随包产品手册（`packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md`）。
  - 确认的准确点：路由现状（`router.tsx` 缺 `:nodeId` 详情路由、保留 `:nodeId/agents/new`）、`settings-center-nav.tsx` 仅精确匹配路径集合、`desktop-local-computer-card.tsx` 确为 1,299 行且存在套娃嵌套、`models-page.tsx` 对站内相对 `returnTo`（以 `/` 开头且非 `//`）已支持安全回跳、`stale-while-error-settings.test.tsx` 直接渲染 `NodeDetails` 并依赖其命名导出与保活行为、`check_source_size.py` 800 行门禁（新文件 `<= 800`、存量超限文件不阻断但建议拆分）。
  - 发现的现状偏差：见 `R1-W1`、`R1-W4`。
- **架构判断与模块拆分**：
  - 将 456px 右侧 `NodeDrawer` 升级为设置中心内全宽 `/settings/nodes/:nodeId` 子页、并将本机节点与远端节点收敛至同一目录与同一详情骨架，职责边界与用户心智方向正确，能从根源消除列表内联大面板和嵌套边框问题，且零后端协议改动、回退成本低。
  - 拆解 1,299 行 `desktop-local-computer-card.tsx` 为数据 hook + 详情分区 + 轻量兼容包装器方向合理，复用既有 `BrowserPairingSection`、`CustomAcpWorkerModal`、`DesktopProxySummaryRow`、`DesktopNodeDiagnostics`、`NodeUpdatePanel` 等能力，避免重复造轮子；但「未绑定 / 接管 / 异账号」横幅的实际归属当前在 `DesktopNodeOnboardingBanner`（而非 `DesktopLocalComputerCard`），必须在设计中收口边界（见 `R1-W1`）。
- **五端对齐矩阵与 CI 门禁核对**：
  - 直接运行 `scripts/docs_check.py::parse_platform_parity_matrix` 核验 `design.md` `## 五端对齐矩阵`，复现确定性阻断错误：`iOS` 取值 `retained` 不在允许集合 `['native-sync', 'platform-exempt', 'shared']` 内（见 `R1-C1`）。
- **Delta-spec 核对**：逐条对照 canonical `docs/specs/im/{agents-nodes,desktop-client,auth-tenancy}.md`，发现 1 处目标 Requirement 标题无法锚定以及 3 份 delta 中均存在 `MODIFIED Requirements` 丢弃仍适用 Scenarios 或核心契约条款的问题（见 `R1-C2`、`R1-C3`）。
- **前端体验与原型独立实操（`frontend-experience-review` 设计模式）**：
  - 已查看作者截图 `~/.cache/nano-evidence/feat-1183-proto/*.png` 并使用 Playwright Chromium 独立打开并操作 `prototype.html`（覆盖 `1280×800`、`900×640`、`390×844` 三视口、标注开关切换布局位移检查 `dx=0, dy=0, dw=0, dh=0`、列表进详情与左侧栏高亮、改名空值校验/失败保草稿/成功同步列表、切换引擎触发免重启热生效保存条、展开高级与诊断添加环境变量切换平滑重启保存条、日志搜索输入、零模型 API 态、本机配置冲突态、未绑定/空态/错误态，独立复查截图保存在本评审会话 scratch 目录 `proto-review/01..13.png`）。
  - 整体视觉方向、信息密度、零套娃单层分割线节奏、三视口无横向溢出（`overflow1280List=false`, `overflow900List=false`, `overflow900Detail=false`, `overflow390List=false`, `overflow390Detail=false`）及全宽引擎排版较旧版显著提升；但实操复现了浮动保存条与 Toast 互相遮挡、标注标签被 `overflow: hidden` 截断、冲突态未禁用写操作、日志搜索每键失焦与作者走查截图过时等问题（见 `R1-W2`）。
- **审查编组、录屏计划与 M1 退出标准核对**：
  - 审查编组已覆盖 `change-code-review` 与 `frontend-experience-review` + `product-journey-review`，录屏计划与可见旅程相称；但 Group 2 与录屏 #2 要求的 Desktop 本机节点实测/录制方式与仅启动 Web/IM 隔离栈的 Runbook 存在衔接缺口（见 `R1-W3`）。

### 历史问题闭环

无（Round 1 首次审查）。

### Issues

#### `R1-C1` [CRITICAL] 《五端对齐矩阵》中 `iOS` 使用非法取值 `retained`，会导致 `docs-check` 与 `check_platform_parity.py` 确定性失败

- **位置**：`docs/changes/feat-1183-nodes-commercial-redesign/design.md` L51–L58（`## 五端对齐矩阵`）
- **证据**：
  - `scripts/docs_check.py` L103 定义 `PLATFORM_PARITY_DISPOSITIONS = frozenset({"shared", "native-sync", "platform-exempt"})`，并在 L972–L978 校验每一行的处置方式；`scripts/check_platform_parity.py` L184 直接复用该校验函数。
  - 直接对当前 `design.md` 调用 `parse_platform_parity_matrix` 输出：
    `[PLATFORM_MATRIX_DISPOSITION] docs/changes/feat-1183-nodes-commercial-redesign/design.md:56: platform 'iOS' disposition 'retained' must be one of ['native-sync', 'platform-exempt', 'shared']`。
  - 当前 `docs-check` 未报错仅因为 `docs/changes/feat-1183-nodes-commercial-redesign/` 尚未被 `git add` 追踪；一旦提交必定红灯。此外，本次实际修改 `src/IM/frontend/src/` 的 `Web` 行按 `change-workflow.md` / `check_platform_parity.py` 语义应声明为 `native-sync`（`Desktop (macOS)` 与 `Desktop (Windows)` 共享主窗口前端包保持 `shared`，`iOS` 改为 `platform-exempt` 并保留说明原因）。
- **未修后果**：提交设计或进入 M1 / PR CI 时，`docs-check` 与 `check_platform_parity.py` 确定性失败，阻断 M1 退出标准与合入。

#### `R1-C2` [CRITICAL] `specs/im/auth-tenancy.md` delta-spec 锚点标题不存在于 canonical spec，且丢弃了原 Requirement 下 4 个仍适用的 Scenario

- **位置**：`docs/changes/feat-1183-nodes-commercial-redesign/specs/im/auth-tenancy.md` L5–L7
- **证据**：
  - delta 声明修改 `### Requirement: 统一设置中心导航、精简头像菜单与团队管理集中归口`，但在 canonical `docs/specs/im/auth-tenancy.md` 中检索全部 `### Requirement:` 标题并不存在该标题。
  - 实际对应的 canonical Requirement 位于 `docs/specs/im/auth-tenancy.md` L614：`### Requirement: Web 账号设置分清个人资料、团队身份与关联管理`（其导语段即为 delta 引用的“Web 设置页通过统一设置中心提供……”），且其下包含 4 个仍适用的 Scenario：`修改资料、管理个人头像和查看资格`、`修改密码与纯第三方账号首次设置密码`、`绑定或更换邮箱以及管理第三方登录并防止锁死`、`邀请卡片在关闭注册时不提供指向无效策略页的死链`，在当前 `MODIFIED Requirements` 块中被全部省略。
- **未修后果**：归并 delta 到 canonical spec 时无法定位锚点，且按 MODIFIED 替换语义会误删 4 个仍生效的账号资料、登录安全与邀请场景契约。

#### `R1-C3` [CRITICAL] `specs/im/agents-nodes.md` 与 `specs/im/desktop-client.md` 的 `MODIFIED Requirements` 遗漏多个仍适用的既有 Scenarios 与核心契约条款

- **位置**：`docs/changes/feat-1183-nodes-commercial-redesign/specs/im/agents-nodes.md` L19–L30、`docs/changes/feat-1183-nodes-commercial-redesign/specs/im/desktop-client.md` L5–L16
- **证据**：
  - `specs/im/agents-nodes.md`：
    1. `### Requirement: 节点拥有者可通过网页引导完成日常 Chrome 配对且凭据不落中心服务` 遗漏 canonical `docs/specs/im/agents-nodes.md` L1386–L1389 的 `#### Scenario: 瞬时直通不保存扩展凭据且跨租户隔离`；
    2. `### Requirement: 节点拥有者可在 Web 节点详情在线管理后台执行引擎与工具审批模型并免重启生效` 遗漏 canonical L1423–L1441 的全部 3 个 Scenarios（`Web 节点详情抽屉与 iOS 节点设置在线调整开放引擎、刷新模型与管理全节点安全审核模型`、`Web 节点详情抽屉与首次引导在线新增、编辑与删除本地自定义 ACP 引擎`、`Desktop 本机节点卡片区分免重启热更新与需重启的底层环境修改并同步呈现安全审核模型状态`），且原 Scenarios 中仍引用旧 UI「节点详情抽屉」「Desktop 本机节点卡片」，须保留并在同次 delta 中同步更新入口表述为统一全宽「节点详情」子页。
  - `specs/im/desktop-client.md`：
    1. `### Requirement: Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理` 遗漏 canonical `docs/specs/im/desktop-client.md` L217–L224 的 2 个 Scenarios：`#### Scenario: 在「本机节点」引导配对与断开日常 Chrome` 与 `#### Scenario: 本机配置校验失败或重启未就绪时保留原可用状态`；
    2. 第二个 Scenario 删减了 canonical L211–L213 的关键契约条款（运行中 Gateway 实时执行引擎目录真相源与未加载 PATH 提示「需重启节点后生效」、本地自定义 ACP 独立探活路由 `POST /desktop/v1/local-node/acp-workers/probe`、40 秒桥接预算 / ≥48 秒超时及在线态 504/503 禁止静默回退只写盘），仅用一句“语义保持不变”代过。
- **未修后果**：归并 delta-spec 时会丢失 Chrome 凭据不落中心隔离、自定义 ACP 弹窗与 504/503 防静默降级、本机 Chrome 配对及配置校验失败回滚等关键契约。

#### `R1-W1` [WARNING] Desktop 本机未绑定/接管/异账号归属、既有本地 API/路由断言与若干详情/深链边界未与真实代码闭合

- **位置**：`docs/changes/feat-1183-nodes-commercial-redesign/design.md` L31–L40、L79–L80、L89–L108
- **证据**：
  1. **未绑定 / 接管 / 异账号横幅实际归属 `DesktopNodeOnboardingBanner`**：真实代码中 `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx` L450–L456 在 `ownership` 为 `"unbound"` / `"takeover_available"` / `"foreign_owner"`（实际枚举不是设计所写 `"foreign"`）时直接 `return null`；实际在 `/settings/nodes` 顶部承载这三态及绑定中/启动失败回执、两步转移确认（`DesktopTransferRequiredError`）的是 `nodes-page.tsx` L122 挂载的 `<DesktopNodeOnboardingBanner inline />`（`desktop-node-onboarding-banner.tsx`）。`design.md` 计划从 `desktop-local-computer-card.tsx` 拆出 `DesktopLocalNodeBanner` 而未明确与 `DesktopNodeOnboardingBanner` 的整合或替换边界。
  2. **本地 API 函数名与 HTTP 路径失真**：`design.md` L31/L97 写了不存在的 `updateDesktopLocalNodeConfig`、`setDesktopLocalAutostart`、`POST /desktop/v1/local-node/autostart`、`POST /desktop/v1/local-node/workers/refresh`、`PUT/DELETE /desktop/v1/local-node/acp-workers/:id`。真实代码（`desktop-api.ts` 与 `packages/product-contracts/src/desktop-http.ts` L473–L485）为：`saveDesktopLocalNodeConfig`、`controlDesktopLocalNode({ action: "autostart", enabled })`（走 `POST /desktop/v1/local-node/lifecycle`）、`refreshDesktopWorkers`（`POST /desktop/v1/local-node/refresh-workers`）、以及 `POST /desktop/v1/local-node/acp-workers/upsert` / `delete`。
  3. **三处交互与深链细节未收口**：
     - 现状 `nodes-page.tsx` L90–L92 除 `?pair_browser=1` 外还支持 `?pair_browser=<nodeId>` 定向指定节点，设计仅写了 `?pair_browser=1`，需明确保留定向参数兼容；
     - 现状 `settings-center-nav.tsx` L75 为 `<NavLink to="/settings/nodes" end ...>`，保留 `end` 会导致在 `/settings/nodes/:nodeId` 下 `isActive` 恒为 `false`，需明确移除 `end` 或显式计算激活态与 `aria-current="page"`；
     - `spec.md` 场景 2 要求详情页「此节点上的助手」支持点击直达对应助手设置页（`/settings/agents/:agentId`），而现状 `DesktopLocalComputerCard` 仅拼文本摘要、`NodeDetails` 仅为不可点 `<div>`，需明确本机节点（`inspect.agents` 与 `getOnboarding().agents`）和远端节点在列表获取、点击跳转路径及 `stale-while-error-settings.test.tsx` 刷新失败保活上的一致设计。
- **未修后果**：实施阶段容易出现 `/settings/nodes` 顶部重复渲染未绑定/异账号卡片、丢失 `takeover_available` 接管态、写错 API/mock 路径，或破坏 `?pair_browser=<nodeId>`、侧栏激活态与助手跳转一致性。

#### `R1-W2` [WARNING] 原型存在体验与交互缺陷（浮动保存条与 Toast 重叠、标注标签被裁切、冲突态未禁用写操作、日志搜索失焦）且走查截图未随修复刷新

- **位置**：`docs/changes/feat-1183-nodes-commercial-redesign/prototype.html`、`design.md` L135–L147、`~/.cache/nano-evidence/feat-1183-proto/06-remote-detail-900x640.png`
- **证据**（经 Playwright Chromium 独立操作复现）：
  1. **浮动保存条与 Toast 互相遮挡（体验设计缺陷）**：完成重命名触发 `.n-toast`（`bottom: 24px` 居中）后，紧接着修改引擎或环境变量显示 `.n-save-bar`（`position: sticky; bottom: 16px`），黑色 Toast 直接压在浮动保存条正中，遮挡“免重启热生效 / 需平滑重启生效”和“设置已保存”核心提示文案（违反《界面取舍案例 · 状态与布局》）；设计需明确真实产品中重命名成功反馈就地展示或与底部浮动保存条分层避让。
  2. **标注开启时橙色标签被截断并重叠**：`.n-card { overflow: hidden }` 截断了内层首行 `[data-change]` 的 `::after` 橙色标签，并与外层 `.n-card` 的 `[data-change]` 标签重叠（见 `01-list-1280-annotated.png`）。
  3. **配置冲突态未禁用不适用写操作且缺关键分支**：开启「模拟本机配置冲突」进入详情页后，虽然顶部出现红框冲突告警且「启动」禁用，但「重命名」「开机登录自启」「你的 Chrome」「执行引擎」复选框仍可操作，与 `spec.md` 场景 3（“节点处于离线、升级切换中或本机配置冲突时……禁用不适用写操作”）不一致；此外原型尚未覆盖「在途任务重启二次确认」保存条状态与 Desktop「异账号 `foreign_owner`」状态。
  4. **日志搜索框每键失焦 + 决策清单默认折叠**：`prototype.html` L1827 `oninput="state.logQuery=this.value;render()"` 在每次输入字符时重写整块 DOM，Playwright 实测键入 `"WARN"` 后仅录入 `"W"` 即失焦（`logInputStillFocused: false`）；`#proto-decisions` 默认隐藏，违反原型评审标准 #1（打开原型应先看到待判断决策清单）。
  5. **走查留证图未同步更新**：`design.md` L142 称已复查 `< 节点` 面包屑恢复单行，但 `~/.cache/nano-evidence/feat-1183-proto/06-remote-detail-900x640.png` 仍为竖排换行的旧图（独立 Playwright 实测当前 `prototype.html` 已修复为 `55×26` 单行，需重拍更新证据图）。
- **未修后果**：若直接按原型照搬反馈层样式，真实详情页会出现保存条与轻提示互相覆盖、冲突态误放开写操作；同时原型内日志筛选与决策说明无法支撑无障碍评审。

#### `R1-W3` [WARNING] Stage 4 审查与录屏计划中 Desktop 本机节点实测方式与隔离 Runbook 不匹配

- **位置**：`docs/changes/feat-1183-nodes-commercial-redesign/design.md` L149–L158（`## 本次审查安排`）、L174–L185（`## Runbook for Reviewer`）、L189（`## Milestones` M1）
- **证据**：Runbook 仅启动 `./scripts/e2e-up.sh --wt /tmp/nano-e2e-feat-1183 --profile daily`（IM Server + Gateway + 前端 Web 静态构建），不含 Desktop 宿主进程与 `/desktop/v1/*` 本地服务；而 Group 2 审查与录屏 #2（`02-desktop-local-node-detail-1280x800.mp4`）要求实测并录制“Desktop 本机节点置顶目录 → 详情页切换自启/代理/引擎热生效 vs 环境变量平滑重启保存条”。
- **未修后果**：若未在设计中明确 Stage 4 如何驱动 Desktop 本机态（例如：启动真实隔离 Desktop 宿主，或明确以 Playwright 路由拦截 + 桌面启动上下文注入验证纯前端渲染/交互/热生效与重启条切换，并将原生 Tauri 宿主桥接链路实测作为覆盖边界、由 `desktop-local-computer-card.test.tsx` / `desktop-workspace.test.tsx` 与 Desktop CI 补强），独立 `frontend-experience-review` / `product-journey-review` 将因 Runbook 现场无法驱动本机态而判 `Blocked (Inconclusive)`。

#### `R1-W4` [WARNING] 随包内置产品手册存在受影响旧入口指引，未在设计中纳入核对/同步范围

- **位置**：`docs/changes/feat-1183-nodes-commercial-redesign/design.md`（`## 现状分析` / `## Milestones`），对照 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md` L10
- **证据**：按 `docs/development/change-workflow.md`「随包内置 Skill 同步」核查，`getting-started.md` L10 仍写：“或在「设置 → 节点」的「本机节点」高级设置中打开弹窗修改”。本次重构取消了列表页的「本机节点」高级设置折叠大卡，网络代理已上移至本机节点详情页顶部「本机运行控制」区（与「通用与桌面 → 网络代理」一致）。设计中未说明是否同步更新该指引。
- **未修后果**：内置产品手册残留已下线的折叠路径文案，用户向 PA 询问网络代理入口时会得到与新版界面不符的步骤指引。

### Recommendations

- **`R1-R1`**：`src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.tsx` 当前已有 702 行，建议在 M1 升级为全宽扁平列表时顺手拆分出子模块（如引擎列表行或安全审核区块），避免新增 props/样式逻辑后逼近 `check_source_size.py` 800 行上限。
- **`R1-R2`**：在 `design.md` 中补一句说明 `in-app-im-link.ts` 对 `/settings/nodes/:nodeId` 裸链的友好文案格式（如新增 `chat.inAppLinks.nodeDetail` i18n key），减少实施时的临场命名分歧。


### Author Resolutions (Round 1)

- `R1-C1`: 已修订 `design.md`《五端对齐矩阵》：`Web` 改为 `native-sync`，`Desktop (macOS)` 与 `Desktop (Windows)` 保持 `shared`，`iOS` 改为 `platform-exempt`，`Node` 保持 `platform-exempt`；已通过 `scripts/docs_check.py::parse_platform_parity_matrix` 验证 `ISSUES: []`。
- `R1-C2`: 已修订 `specs/im/auth-tenancy.md`，将 Requirement 锚点改为 canonical 精确标题 `### Requirement: Web 账号设置分清个人资料、团队身份与关联管理`，并完整保留其下全部 4 个仍适用的 Scenarios。
- `R1-C3`: 已补全 `specs/im/agents-nodes.md`（保留 `瞬时直通不保存扩展凭据且跨租户隔离` 及引擎与安全审核 Requirement 下的全部 3 个 Scenarios 并同步更新为全宽节点详情入口表述）与 `specs/im/desktop-client.md`（保留 `在「本机节点」引导配对与断开日常 Chrome`、`本机配置校验失败或重启未就绪时保留原可用状态` 及实时引擎目录真相源、PATH 提示与自定义 ACP 40s/48s/504/503 防静默降级条款）。
- `R1-W1`: 已修订 `design.md`：明确未绑定/`takeover_available`/`foreign_owner` 继续由既有 `<DesktopNodeOnboardingBanner inline />` 承接不重复建横幅；全部对齐真实 `desktop-api.ts` 函数名与 HTTP 路径（`saveDesktopLocalNodeConfig`、`controlDesktopLocalNode({ action: "autostart" })`、`refreshDesktopWorkers`、`acp-workers/upsert|delete`）；补全 `?pair_browser=<nodeId>` 定向兼容、`settings-center-nav.tsx` 移除 `end` 并显式计算激活与 `aria-current="page"`、详情页可点击助手列表数据源与刷错保活语义；并采纳 `R1-R1`（`node-runtime-settings-section.tsx` 拆分瘦身）与 `R1-R2`（`chat.inAppLinks.nodeDetail`）。
- `R1-W2`: 已修订 `prototype.html` 与 `design.md`：将 Toast 移至右上角独立层彻底消除与底部浮动保存条的重叠，去掉 `.n-card` 的 `overflow: hidden` 并移除嵌套标注消除标签裁切重叠，冲突态禁用不适用写操作，日志搜索改为原地更新 `#log-viewer-pre` 保持输入框焦点（已实测输入 `"WARN"` 焦点保持 `true`），默认展开决策说明，补充「在途任务重启二次确认」与「Desktop 异账号 `foreign_owner` 两步转移确认」分支，并全量重拍刷新 `~/.cache/nano-evidence/feat-1183-proto/` 全部 10 张截图（含 `06-remote-detail-900x640.png`）。
- `R1-W3`: 已在 `design.md` 的审查编组、录屏计划、Runbook 与 M1 退出标准中明确 Stage 4 Desktop 本机前端态通过同一隔离服务承载的真实前端构建 + Playwright Desktop 上下文注入与 `/desktop/v1/*` 路由模拟完成真实界面实操与录屏（并在视频 README 明确注明），同时显式声明原生 Tauri Rust 宿主桥接零改动并由既有 Desktop 单测与 CI 保障。
- `R1-W4`: 已将 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md`（L10 网络代理路径同步）纳入 `design.md` 涉及范围、Group 1 审查范围与 M1 范围及退出标准。


---

## Round 2

### Metadata

- **Reviewer**: independent Gate 2 `change-design-reviewer` (with `frontend-experience-review` design-mode perspective，延续 Round 1 同一 reviewer)
- **Target**: `docs/changes/feat-1183-nodes-commercial-redesign/` (`design.md`, `specs/im/agents-nodes.md`, `specs/im/desktop-client.md`, `specs/im/auth-tenancy.md`, `prototype.html`)
- **review_mode**: `closure`
- **mode_reason**: 针对 Round 1 的全部 3 CRITICAL / 4 WARNING 及 2 条 Recommendations 修订进行逐项闭环验证与受波及面核查，无新增需求或架构方向变更；未受影响的需求覆盖与总体架构判断沿用 Round 1（`retained_from: Round 1`）。
- **started_at**: `2026-12-27T03:44:30+09:00`
- **completed_at**: `2026-12-27T03:45:40+09:00`
- **duration**: `~1m10s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING`

### Coverage 与证据

- **五端对齐矩阵与 CI 门禁复核**：直接运行 `scripts/docs_check.py::parse_platform_parity_matrix` 验证修订后的 `design.md`，输出 `MATRIX_PROBS: []`，各端处置为 `Web: native-sync`、`Desktop (macOS): shared`、`Desktop (Windows): shared`、`iOS: platform-exempt`、`Node (macOS / Windows / Linux): platform-exempt`。
- **Delta-spec 锚点与 Scenario 保留复核**：逐一核对三份 delta-spec 与 canonical `docs/specs/im/{agents-nodes,desktop-client,auth-tenancy}.md`，全部 5 个 `### Requirement:` 标题 100% 精确命中 canonical target（`missing_in_canon=[]`），且所有仍适用的 Scenarios 与核心约束条款均完整保留。
- **真实代码对齐与审查/录屏衔接复核**：核对修订后的 `design.md` 中 `DesktopNodeOnboardingBanner inline` 归属、`desktop-api.ts` / `desktop-http.ts` 精确函数与路由、`?pair_browser=<nodeId>` 定向兼容、`settings-center-nav.tsx` 移除 `end` 与 `aria-current="page"`、助手列表可点击直达与保活语义、`nanoassistant-docs/references/getting-started.md` 同步范围，以及 Stage 4 Desktop 前端态 Playwright 注入方式与原生 Rust 宿主桥接覆盖边界，均已清晰闭合。
- **原型与视觉体验独立复核（Playwright Chromium + 截图检查）**：
  - 独立运行 Playwright 实操修订后的 `prototype.html`（结果与截图保存在本评审会话 scratch 目录 `proto-review-r2/01..06.png`）并核验作者全量重拍的 `~/.cache/nano-evidence/feat-1183-proto/01..10.png`：
    - 决策说明默认可见（`decisionsVisibleByDefault: true`）；
    - `.n-card` 去掉 `overflow: hidden`（`cardOverflow: "visible"`）且无嵌套 `[data-change]`（`nestedDataChangeCount: 0`），标注开关切换零位移（`dx=0, dy=0, dw=0, dh=0`），橙色标签无裁切重叠；
    - Toast 移至右上角（`toastOverlapsSaveBar: false`），与底部浮动保存条完全分层互不遮挡；
    - 日志搜索输入 `"WARN"` 保持输入框焦点（`logInputStillFocused: true`, `logInputValue: "WARN"`）并准确过滤日志；
    - 本机配置冲突态全部不适用写操作均已禁用（`renameDisabled/autostartDisabled/chromeDisabled/allEnginesDisabled/startDisabled` 均为 `true`）；
    - 新增「在途任务重启二次确认」（`等待任务完成` / `确认立即保存并重启`）与「Desktop 异账号 `foreign_owner` 两步转移确认」交互闭环完整；
    - `1280×800`、`900×640`、`390×844` 均零横向溢出，`06-remote-detail-900x640.png` 已同步刷新为 `< 节点` 单行清晰面包屑（`55×26`）。
- **未受影响项**：`retained_from: Round 1`（`spec.md` 原始需求与场景覆盖、零后端协议改动约束、单 PR 纯前端可回退策略）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮独立核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 五端矩阵改为 `Web: native-sync`、`iOS: platform-exempt` | `parse_platform_parity_matrix` 返回 `MATRIX_PROBS: []` | `closed` |
| `R1-C2` | 修正 `specs/im/auth-tenancy.md` 锚点并保留全部 4 个 Scenarios | 标题精确匹配 canonical L614 `Web 账号设置分清个人资料、团队身份与关联管理`，4 个 Scenarios 完整保留 | `closed` |
| `R1-C3` | 补全 `specs/im/agents-nodes.md` 与 `specs/im/desktop-client.md` 遗漏 Scenarios 与核心条款 | `agents-nodes.md` 保留 `瞬时直通不保存扩展凭据且跨租户隔离` 与引擎/安全审核全部 3 个更新后 Scenarios；`desktop-client.md` 保留实时引擎真相源、PATH 提示、自定义 ACP 40s/48s/504/503 防静默降级、本机 Chrome 配对与校验失败回滚 2 个 Scenarios | `closed` |
| `R1-W1` | 明确复用 `DesktopNodeOnboardingBanner inline`，对齐真实 API/HTTP 路径，补齐 `?pair_browser=<nodeId>`、侧栏 `end` 移除与可点击助手列表 | 核对 `design.md` L13–L118 与 `desktop-api.ts`、`desktop-http.ts`、`nodes-page.tsx`、`settings-center-nav.tsx` 完全一致；同时采纳 `R1-R1` 与 `R1-R2` | `closed` |
| `R1-W2` | 修复 Toast 与保存条重叠、标注裁切、冲突禁写、日志搜索保焦点、默认展开决策、新增在途任务/异账号分支并重拍 10 张截图 | Playwright 独立实测全部通过（`toastOverlapsSaveBar: false`, `logInputStillFocused: true`, `conflictDisabledChecks` 全 `true`, `nestedDataChangeCount: 0`, `decisionsVisibleByDefault: true`）且已逐张核验重拍的 `01/06/09/10.png` | `closed` |
| `R1-W3` | 在审查编组、录屏计划、Runbook 与 M1 退出标准中明确 Desktop 前端态 Playwright 上下文注入验证方法与原生 Rust 宿主覆盖边界 | 核对 `design.md` `## 本次审查安排`、`## Runbook for Reviewer` 与 `## Milestones` M1，口径统一可执行 | `closed` |
| `R1-W4` | 将 `nanoassistant-docs/references/getting-started.md` L10 纳入范围、Group 1 审查与 M1 退出标准 | 核对 `design.md` L18–L19、L165、L203，已完整闭合 | `closed` |

### Issues

无。

### Recommendations

无新增建议（Round 1 的 `R1-R1` 与 `R1-R2` 均已被作者采纳并合入 `design.md`）。
