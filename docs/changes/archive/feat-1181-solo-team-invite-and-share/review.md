# Review Report: `feat-1181-solo-team-invite-and-share`

## 元信息

- **Change Unit**: `feat-1181-solo-team-invite-and-share`
- **Branch**: `unit/feat-1181-solo-team-invite-and-share`
- **executed_base**: `1273607322269a89c85a276dd73aff6ee8ca4561`
- **pre_fix_head (Round 1)**: `60bc807231cdeda2365b3c5cec5b488299b2baf8`
- **validated_at (Round 2 Approved)**: `c70e6fec676398d6e897c88b563922c0adf1e990`
- **post_review_polish & real macOS E2E**: `06d84946ff7820f0e61bc4676b9e6905e84292d0`（同步 `origin/develop` `1c536de85` 后合并提交 `9ccaa877487ddddf8612eb665b8c10b1ffe45688`）
- **总体裁决**: **`Approved`**（**0 CRITICAL / 0 WARNING**）

---

## 审查结果汇总

| 审查编组 | 能力 | 执行者 | Round 1 | 判断 | 存活阻断项 |
|---|---|---|---|---|---|
| Group 1 · 代码与契约审查 | `change-code-review` | 独立审查子代理 `aceb1ef9-2879-43fc-9327-dd1cf4b5ed52` | `Changes Requested`（1 CRITICAL, 2 WARNING） | `pass` (`Approved`) | `0 CRITICAL / 0 WARNING` |
| Group 2 · 前端体验与端到端旅程审查 | `frontend-experience-review` + `product-journey-review` | 独立审查子代理 `7fed448b-4566-4989-835d-d873e351e481` | `Changes Requested`（1 CRITICAL, 0 WARNING） | `pass` (`Approved`) | `0 CRITICAL / 0 WARNING` |

---

## Group 1 · 代码与契约审查（`change-code-review`）

- **Round 1（`60bc807231cdeda2365b3c5cec5b488299b2baf8`）**：核验契约生成产物、`invite-preview` 隐私边界（仅读 `agent_signatures.signature`、校验 `company:default` / `active` owner / `team` / 非 PA / 未停用未删除）、`parseTeamInviteInput` 链接白名单、`RemoteAccessPage` 瘦身与「局域网」文案统一全部通过；发现 1 项 `CRITICAL` 与 2 项 `WARNING`。
- **Round 2（`c70e6fec676398d6e897c88b563922c0adf1e990`）**：全部 findings 关闭，三份 delta-spec（`specs/im/{desktop-client,auth-tenancy,agents-nodes}.md`）终裁均为 **`aligned`**。
- **验证命令与结果**：
  - `npx tsx scripts/generate-client-contracts.ts --check` → PASS
  - `python3 scripts/docs_check.py` → PASS
  - `python3 scripts/check_source_size.py --base 1273607322269a89c85a276dd73aff6ee8ca4561 --head c70e6fec676398d6e897c88b563922c0adf1e990` → PASS（阻断 0 份）
  - `pytest tests/contract/test_runtime_dependency_contract.py` → PASS（17 passed）
  - `pnpm exec vitest run apps/im-server/tests/invite-preview-agent.test.ts packages/product-contracts/` → PASS（24 files / 108 tests）
  - `src/IM/frontend`: `npx tsc --noEmit` & `npm run build` → PASS；受影响与新增回归前端单测（9 files / 63 tests + Round 1 关联回归 20 files / 214 tests）→ PASS

## Group 2 · 前端体验与端到端旅程审查（`frontend-experience-review` + `product-journey-review`）

- **实测现场**：隔离真实 Solo 模式 IM Server + 真实在线 Node Gateway + 本次构建 `src/IM/frontend/dist`（桌面网络 IPC 由隔离宿主桥注入，其余全部 `/im/v1/*` 直通真实后端 SQLite），在 Playwright Chromium `1280×800` 与 `960×680` 视口完整实操并逐张目视审查截图（Round 1 共 39 张 + Round 2 定向复验 8 张），全程 **0 `pageerror`、0 意外 `4xx/5xx`**。
- **Round 1**：端到端旅程全通过；前端体验发现 1 项共因 `CRITICAL`（数字员工配置页与开团后「同事」页的分享/邀请按钮误用裸 `im-btn` 缺少按钮轮廓）。
- **Round 2（`c70e6fec676398d6e897c88b563922c0adf1e990`）**：`/settings/agents/{daily-family,daily-zen,daily-growth}` 已统一为 `im-settings-action` 次级边框按钮、`/people` 已改为右对齐 `.im-people-header-actions` + 柔紫边框 `.im-people-invite-btn`、英文 `/settings/remote-access` 已修单复数，全部 8 项原型对齐契约 **PASS**，终裁 **`Approved`**。

---

## Findings 追踪与关闭记录

| ID | 来源 | 严重度 | 摘要与位置 | 处置与关闭依据（`c70e6fec676398d6e897c88b563922c0adf1e990`） | 状态 |
|---|---|---|---|---|---|
| G1-F1 | Group 1 | `CRITICAL` | `chat-workspace-page.tsx:115-148` 消费 `/chat?openAgent=` 在 React `<StrictMode>` 下被 `openAgentHandledRef` 永久短路 | 引入 `settled` 标志并在未完成导航的 cleanup 中复位 `openAgentHandledRef`，在 `register-shared-agent.test.tsx` 补齐 `<StrictMode>` 可见直达与不可见回退单测并通过 | `closed` |
| G1-F2 | Group 1 | `WARNING` | `solo-team-invite-dialog.tsx:66-75` 初始化 `useEffect` 依赖 `savedTeamName`，改队名持久化时重置 `channelOverride` / QR / 剪贴板 | 拆分打开/切换重置与未脏队名同步，补齐「Tailscale 已开 + 切局域网 + 改队名」单测与 Group 2 R2 实测通过 | `closed` |
| G1-F3 | Group 1 | `WARNING` | `use-solo-team-invite.ts:168-179` PA 过滤未隔离 `personalQuery.isPending` / `pending` 态，预勾选依赖 `.length` 在同长刷新会漏选 | `personalQuery.isPending` 返回空列表并按 `binding?.agent_id` 排除 PA，导出 `agentsReady` 配合 `preselectedKeyRef` 一次预选，补齐单测通过 | `closed` |
| G2-F1 | Group 2 | `CRITICAL` | `agent-behavior-fields.tsx:268,294` 与 `people-directory-page.tsx:164` 误用裸 `className="im-btn"` 导致按钮无边框无底色 | 配置页改为 `im-settings-action`，同事页改为右对齐 `.im-people-header-actions` + 柔紫边框 `.im-people-invite-btn`，Group 2 R2 8 张截图复验通过 | `closed` |
| G1-F4 | Group 1 | `INFO` | `specs/im/agents-nodes.md:24` 临时相对链接归并时需还原同目录路径 | 归并 `docs/specs/im/agents-nodes.md` 时已保持同目录 `personal-agent.md#requirement-双向主人消息可用于协助` 并通过 `docs_check.py` | `closed` |
| G2-I2 | Group 2 | `INFO` | `remote-access-page.tsx:193` 英文 1 名成员时显示 `1 members` | 已修正为单复数 `1 member` / `N members` | `closed` |

---

## 关键旅程录屏与真机端到端实测（交接给 Owner，不入库）

- **本地保存位置**：`/Users/czj/.cache/nano-evidence/journeys/feat-1181-solo-team-invite-and-share/`
  - `01-solo-invite-and-contextual-share.mp4`（57.4s，`1280×800`，慢速演示版）：Solo 克制入口 → 团队切换器 → 数字员工配置页「分享给同事」→ 统一弹窗三态只升不降 + 改队名 + 一键开启 + 真实二维码 + 重新生成链接 → 开团后「同事」Tab 接棒与瘦身后多设备页
  - `02-invitee-landing-and-direct-chat.mp4`（16.9s，`1280×800`，慢速演示版）：新同事打开真实分享链接 → 查看团队与公开助手签名预览卡 → 免审批注册 → 自动直达 1v1 私聊
  - `macos-desktop-e2e/`（`01`～`16` 真机截图 + `macos-desktop-e2e.md`）：使用 `06d84946ff7820f0e61bc4676b9e6905e84292d0` 实机运行隔离版 macOS `Crewden.app`（真实 Rust Desktop Host + 真实受管 Solo IM + 真实本机 Node），完成视觉打磨复验（Solo 私有分享条、团队态下拉旁柔紫「获取分享链接」按钮、受邀注册页单张合并公开助手预览卡）、真实局域网端口切换（`TCP *:18012`）、两次真机 `pbpaste` 系统剪贴板核对、独立无 mock 浏览器直连真实局域网 IP `http://192.168.1.51:18012/register?invite=K359-83NT&agent=code-reviewer` 注册 `Lin Xiaoyu` 并自动落位 `Code Reviewer` 1v1 私聊（`/chat/c_quimiu`），以及回到 `Crewden.app` 验证「同事」Tab 自动接棒（显示 `Lin Xiaoyu`）、左栏低干扰「邀请」图标退隐与「多设备与远程访问」瘦身页回显；完成后已完整回收隔离进程与临时目录。
  - `README.md`：完整时间戳章节与录制环境说明

---

## 目标分支同步集成检查（`change-merge`）

- **目标基线**：`origin/develop` `1c536de85`（相对旧基线 `127360732` 新增 `#971 bugfix-1184`、`#974 feat-1183`、`#975 bugfix-1186`）
- **合并提交**：`9ccaa877487ddddf8612eb665b8c10b1ffe45688`（0 文本冲突，自动合并 6 个文件：`docs/specs/im/{agents-nodes,auth-tenancy,desktop-client}.md`、`src/IM/frontend/src/i18n/{en,zh}.json`、`src/IM/frontend/src/features/navigation/in-app-im-link.test.ts`）
- **业务交集核对**：`bugfix-1184` 仅调整 PR CI diff 清单脚本，`feat-1183` 仅重构「设置 → 节点」目录与节点详情页，`bugfix-1186` 仅修复 Dreaming 运行态交接；均未改动 `feat-1181` 的 Solo 邀请弹窗、数字员工协作分享区、公开助手注册预览、同事页邀请入口、`RemoteAccessPage`、`apps/desktop/` 或剪贴板实现。合并后已确认三份 spec 双方契约完整保留、`en.json`/`zh.json` 语法有效，并重跑前端类型检查、生产构建及关联回归测试全部通过。

---

## 跨端旅程核对（`check_platform_parity.py`）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 本单仅在 Web/Desktop Solo 托管场景为「同事」页标题行新增呼出统一邀请弹窗的「邀请同事」入口，未修改通讯录接口契约或 iOS 同事目录行为，原生 iOS 既有测试与行为保持有效。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 本单仅在 Web/Desktop 数字员工配置页旁新增呼出 Solo 邀请弹窗的次级按钮，协作范围三态权限契约未变，且已同步生成 GeneratedContracts.swift，iOS 原生设置与契约测试保持有效。 |
| account/Web | retained | src/IM/frontend/src/features/settings/account/account-page.test.tsx | 本单未修改账号资料、密码或 OAuth 绑定设置页，仅在邀请注册页扩展可选公开助手摘要预览与直达对话，账号页既有测试保持有效。 |
| account/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 原生 iOS 无本机 Solo 托管宿主且未改账号与登录页面流程，既有 TeamInvite.swift 已兼容可选 agent 参数并已同步 GeneratedContracts.swift，iOS 账号流程保持有效。 |

---

## 桌面原生操作验收表（`check_desktop_acceptance.py`）

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 剪贴板 | macOS WKWebView | 实测 | `9ccaa877487ddddf8612eb665b8c10b1ffe45688` | 在隔离真机 macOS `Crewden.app` 中预置 `pbcopy` 哨兵串，先后点击「开启并复制邀请」与「复制邀请」按钮 | 两次操作均把含真实局域网地址的完整多行邀请文案写入系统 `NSPasteboard`，`pbpaste` 独立进程读回结果与弹窗内可见全文逐字一致，同时弹窗反馈「已复制邀请文案」并成功展开二维码 | `/Users/czj/.cache/nano-evidence/journeys/feat-1181-solo-team-invite-and-share/macos-desktop-e2e/macos-desktop-e2e.md`（真机 `Crewden.app` 于 `06d84946ff7820f0e61bc4676b9e6905e84292d0` 实测并留存 `10`/`11` 截图；`9ccaa877487ddddf8612eb665b8c10b1ffe45688` 仅无冲突同步 `origin/develop`，未改动本单源码或剪贴板链路）。 |
| 剪贴板 | Windows WebView2 | 缺口 | `9ccaa877487ddddf8612eb665b8c10b1ffe45688` | 无 Windows 宿主运行环境 | 前端邀请弹窗复用既有 `useClipboardWrite` 与 `ManualCopy` 兜底，已在 macOS 原生真机完成主路径验证 | 本单无 `apps/desktop/` Rust 宿主改动，当前 macOS 开发环境无 Windows WebView2 真机，留作后续 Windows 桌面真机抽检边界。 |
