# feat-1173-intranet-headless-node-install: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/feat-1173-intranet-headless-node-install/{spec.md,design.md,design-review.md}` 与 delta-specs（`specs/im/agents-nodes.md`、`specs/gateway/service-lifecycle.md`）
- 实际 `executed_base` / `validated_at`：`363c904e1328dfb541adfedf9190f0e21f4f340b` / `1eb7446219e035ae8551cf2ea143fdf82ce8fcf4`（Round 1 受审于 `40ded8d14118a71a85946f6a18f448c29f04b48c`，修复后 Round 2 复验于 `1eb7446219e035ae8551cf2ea143fdf82ce8fcf4`）
- 最终 `effective_base` / `effective_through` 与保留依据：`65e5b1b59e8bb58bfb7bf8bb06d03a630db8ab4f` / `980fd6f2a2ec836c3bae2128a6c6033dfc27aab0`（合并最新 `origin/develop` 仅引入 `bugfix-1172` 的 `work-records`/`inbox`/`knowledge`/`node-work-store` 变更，与本 unit 文件与业务语义零交集；提交 `980fd6f2a` 按用户直接反馈精简了 Web/iOS 面向终端用户的不可用提示文案并移除首页冗余技术横幅，同步更新对应单测、规格并重录核验 3 条 Web 旅程视频，未改变任何后端准入/安全/打包/热更新逻辑，故 Round 2 全部独立结论有效保留）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 统一私网 HTTP 准入、四平台按需离线 Headless 构建/发布/热更新与契约安全防线、delta-spec 校对 | `change-code-review` · 独立审查者 Group A（`7fde8aa8-3f35-4dfe-8aed-4e92678a444f`）· Round 1 full + Round 2 closure+delta | `pass` | `git diff 363c904e1..1eb744621` 全量审阅；实跑 `pnpm run check:client-contracts`、`pnpm run inventory:contracts`（360 IM pairs, 246 ops, 0 errors）、`pnpm run typecheck`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py --base-ref origin/develop`、`pytest`（36 passed）、后端 `vitest`（73 passed, 8 files）、前端 `vitest`（71 passed, 4 files）全部通过；核对 `specs/{im/agents-nodes.md,gateway/service-lifecycle.md}` 为 `aligned`。限制：本机仅安装 CommandLineTools（无完整 Xcode），iOS 侧经代码逐行审阅、`swiftc -parse` 与 `NativeHTTPValidation.js` 契约检查核验。 |
| 随包知识 `nanoassistant-docs`（`SKILL.md` 路由与 `references/getting-started.md`）内网自部署、私有源发布/`--unpublish` 与 Windows 选型一致性 | `agent-context-review` · 独立审查者 Group A（`7fde8aa8-3f35-4dfe-8aed-4e92678a444f`）· Round 1 full + Round 2 closure+delta | `pass` | 逐行核对 `SKILL.md:24` 路由表与 `references/getting-started.md:79` 正文，对照代码与 `docs/operations/local-stack.md` 验证全部环境变量与脚本标识一致；仅依赖 `SKILL.md` -> `getting-started.md` 完成三场景（仅发 Linux x64 离线后台节点、单独撤回 macOS、内网 Windows 选型）独立核对无歧义。边界：本次未修改工具 schema、状态字段或系统 Prompt 决策逻辑，仅更新按需产品说明书静态 reference。 |
| 独立自部署私网 HTTP 关闭/公网明文拒绝/私网官方源/单平台私有离线源裸机无 Node/Python 安装绑定、零外网热更新与坏包拒绝、`--unpublish` | `product-journey-review` · 独立审查者 Group B（`f9b100d2-bfc4-4f41-89f1-e509a15c6ff7`）· Round 1 full + Round 2 delta | `pass` | 实测活着的隔离 IM（`http://jdemacbook-air-3.local:18773`）与独立临时隔离端口 `18779` 全部准入态、未发布架构 `bare-bin` 零外网实跑拒绝退出（`exit 1`）；复核基于 `1eb744621` 刷新的全链路原始 E2E 产物（`~/.cache/nano-evidence/feat-1173-intranet-headless-node-install/{e2e.log,build-v9.9.{1,2}.json,publish-v9.9.{1,2}.log,offline-install.stdout.log,node-v9.9.{1,2}.json,node-v9.9.3-bad-rejected.json,unpublish.log}`）：`headless-darwin-arm64` 零外网安装、浏览器绑定、v9.9.2 热更新 runtime 复用（`runtimes=1`）、v9.9.3 篡改包拒绝保活、`--unpublish` 全部通过。边界：Apple Silicon macOS 宿主机真实跑完 `headless-darwin-arm64` 闭环；非本机架构（`linux-x64`/`linux-arm64`/`darwin-x64`）、CuaDriver 跳过分支与启动崩溃回滚由对应单元与集成测试覆盖。 |
| Web 首页下载区、首次引导 `/onboarding`、电脑管理页 `/settings/nodes`（含连接电脑抽屉、离线提示、Windows 切回 Desktop、桌面 `1440×900` 与手机 `390×844` 中英文体验） | `frontend-experience-review` · 独立审查者 Group B（`f9b100d2-bfc4-4f41-89f1-e509a15c6ff7`）· Round 1 full + Round 2 closure+delta | `pass` | 使用 Playwright 亲自访问 `http://jdemacbook-air-3.local:18773` 与独立 `18779`（`IM_ALLOW_PRIVATE_HTTP=0`）在桌面 `1440×900` 与手机 `390×844`（中/英）实测全部页面、抽屉与切换交互，验证零横向溢出（`scrollWidth === clientWidth === 390`）、计算字号层级正确（`.node-instructions > h3` `23px` vs `.desktop-action-box h3` `15px`）、状态文案无自相矛盾；人工查验全部刷新后截图与关键旅程录屏拼图。边界：iOS 侧按平台验证深度规范经契约/编译核验，未在 iOS 模拟器/真机做 UI 实测。 |

## Findings 与关闭

Round 1 共识别 7 项 `WARNING` 与 4 项 `SUGGESTION`（`0 CRITICAL`），已于提交 `1eb7446219e035ae8551cf2ea143fdf82ce8fcf4` 全部修复并经独立审查者 Round 2 复验关闭，当前无存活 findings：

- **`CR-1` (`WARNING`, `confirmed`, `closed`)**：`apps/node/src/cli.ts:120-138` 跨形态 Unix 后台节点接管分支缺少 `else` 导致误输出旧安装升级提示并重复调用 `stop`。已提取互斥纯函数 `resolveManagedSetupAction`（`apps/node/src/release.ts:70-85`）并在 `cli.ts:111-140` 改为互斥分支，补单测（`apps/node/tests/headless-updater.test.ts:193-204`），Group A Round 2 验证关闭。
- **`CR-2` (`WARNING`, `confirmed`, `closed`)**：`apps/im-server/src/install.ts:216-222,265-270` 在无 `IM_RELEASE_BASE_URL` 且仅存在官方 GitHub `manifest.headless-*.json` 时误标 `releaseMode: 'private'`。已改为按 `privateSource` 或实际加载清单含 `release_base_url` 判定（`install.ts:180-217,257-276`），补单测（`apps/im-server/tests/onboarding.test.ts:444-476`），Group A Round 2 验证关闭。
- **`CR-3` (`WARNING`, `confirmed`, `closed`)**：同 OS 仅发布部分架构时，恢复抽屉对缺失架构误报“尚未托管轻量后台节点”。`describeUnixUnavailableReason` 增加 `exactPlatform?: string` 参数并由 `NodeConnectGuide` 透传 `nodePlatform`（`install-availability.ts:64-81`、`node-connect-guide.tsx:60`），补单测（`nodes-page.test.tsx:155-226`），Group A Round 2 验证关闭。
- **`CR-4` (`SUGGESTION`, `confirmed`, `closed`)**：`apps/node/src/release.ts:45-56` 在 `.release-manifest.json` 标识为 `headless-*` 时跳过 `CREWDEN_DESKTOP_HOME/desktop-defaults.json`，补单测（`headless-updater.test.ts:166-191`），Group A Round 2 验证关闭。
- **`CR-5` (`SUGGESTION`, `confirmed`, `closed`)**：`apps/im-server/assets/install.sh` 的 `EXIT` trap 同步清理未移走的 `RUNTIME_STAGE` / `VERSION_STAGE`，并将 Stage 2 私有校验收紧为 `m.release_base_url !== base`，Group A Round 2 验证关闭。
- **`AC-1` (`WARNING`, `confirmed`, `closed`)** & **`AC-2` (`SUGGESTION`, `confirmed`, `closed`)**：`packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md:79` 补齐 `IM_NODE_RELEASE_DIR`、`scripts/build-headless-archives.py --platform headless-*`、`scripts/publish-private-release.py`（含同版本追加合并与 `--unpublish <platform>`）及内网/私有源 Windows 推荐 Crewden Desktop 说明，`SKILL.md:24` 同步补充路由关键词，Group A Round 2 三场景核对关闭。
- **`FE-1` (`WARNING`, `confirmed`, `closed`)**：`/onboarding` 无命令行视图下底部不再误提示“重跑上方命令即可恢复”，改由 `DesktopDualInstallPicker` `onSelectionChange` 与当前激活视图联动（Unix 命令视图提示重跑命令、Desktop 下载视图提示打开桌面端、无可用入口视图隐藏），Group B Round 2 Playwright 实测关闭。
- **`FE-2` (`WARNING`, `confirmed`, `closed`)**：`private_http_disabled` / `public_http_rejected` 下 Desktop 不可用标题改为「当前服务未开放安装入口」，首页卡片禁用按钮改为「未开放下载」；私有源部分发布时未发布平台显示「当前服务未提供」，Group B Round 2 Playwright 实测关闭。
- **`FE-3` (`WARNING`, `confirmed`, `closed`)**：`nodes-page.css:75` 收窄为 `.node-instructions>h3`，抽屉内 `.desktop-action-box h3` 恢复 `15px` 正常层级，Group B Round 2 计算样式与截图实测关闭。
- **`FE-4` (`SUGGESTION`, `confirmed`, `closed`)**：内网/私有源下「仅装轻量后台节点」副文案收敛为“适用于当前已发布的 macOS / Linux 后台节点”，`.computer-windows-install` 样式统一为圆角卡片容器，Group B Round 2 实测关闭。

## 流程收口

- 重要目标和关键设计覆盖：四项用户已对齐目标（正交准入解耦、四平台自包含离线 Headless 构建/发布/热更新闭环、按平台任意子集可选与单平台下线、Web/iOS/随包知识清晰原因与 Windows 引导）与 `design.md` 全部关键安全边界均已实现并验证覆盖。
- 开放问题: 无
- 最终 delta 校对（适用时）：`aligned`（Group A Round 1 逐条核对通过，Round 2 复核未受增量改动影响；已归并至 `docs/specs/im/agents-nodes.md` 与 `docs/specs/gateway/service-lifecycle.md`）。
- 版本变化后保留 / 补验的判断与依据：Round 1（`40ded8d14`）-> Round 2（`1eb744621`）全部受影响后端/前端/脚本/知识增量与完整离线 E2E/关键旅程录屏均已重跑补验；归档提交仅含 canonical spec 归并、本 `review.md` 与 unit 目录移动，无代码变更，全部结论有效保留。
- 关键旅程录屏（适用时）：已基于最终受审提交 `1eb744621` 录制并经作者自看及独立审查者查验，保存在本机 `~/.cache/nano-evidence/journeys/feat-1173-intranet-headless-node-install/`（未提交至仓库）：`01-private-http-disabled-desktop.mp4`（1440×900，私网 HTTP 未开开关首页与轻量节点原因提示）、`02-intranet-partial-platforms-desktop.mp4`（1440×900，私有源仅发布 Windows Desktop + Linux x64 下的首页、`/onboarding` macOS/Linux/Windows 切回、`/settings/nodes` 连接抽屉）、`03-intranet-partial-platforms-mobile.mp4`（390×844，移动端同旅程折叠展开与零横向溢出）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：所有隔离 IM（端口 `18773` / `18779`）与隔离 Headless Node 进程均已停止，临时测试运行目录已清理，`~/Library/LaunchAgents/` 无本轮新增项；独立开发 worktree `.worktrees/feat-1173-intranet-headless-node-install` 按规则在 PR 合入前保留（owner：主 Agent，触发条件：PR 合入后按合入后清理规则清理）。
- 交付范围与剩余事项：分支 `unit/feat-1173-intranet-headless-node-install` 已基于最新 `origin/develop` 完成实施、独立双组审查与归档；待用户确认后推送远端并创建目标为 `develop` 的 PR（不自动 merge，不向 GitHub Releases 发布正式包）。
