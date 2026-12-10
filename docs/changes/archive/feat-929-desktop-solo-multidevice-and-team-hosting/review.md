# feat-929-desktop-solo-multidevice-and-team-hosting: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[specs/im/desktop-client.md](specs/im/desktop-client.md)、[specs/im/auth-tenancy.md](specs/im/auth-tenancy.md)、[specs/im/ios-client.md](specs/im/ios-client.md)、[specs/im/spec.md](specs/im/spec.md)
- 实际 `executed_base` / `validated_at`：`b1478cf8fff127ea1c16cc8649b1498fca0df53c` / `7ac4a4b3427f5d957057ad3b020cbdb708e5cb5d`（首轮 Gate 4 冻结受审提交 `aa2aac02c8fbf51fbf2d1ecec0d70943ebd932fe`，修复 G1/G2 检出项后复审 `7ac4a4b3427f5d957057ad3b020cbdb708e5cb5d`）
- 最终 `effective_base` / `effective_through` 与保留依据：`b1478cf8fff127ea1c16cc8649b1498fca0df53c` / `7ac4a4b3427f5d957057ad3b020cbdb708e5cb5d`（独立审查者 `ab759d50` 与 `14b455d8` 在同一最终实现提交 `7ac4a4b3427f5d957057ad3b020cbdb708e5cb5d` 完成 Round 2 增量复验与全维度关闭，零存活 findings）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1-Q1：受控局域网与精确 `https://<Self.DNSName>` 动态跨源策略、特权接口防伪造头越权、`tailscale serve` 冲突保护与 `shell_protocol` 递增 | `change-code-review` · 独立审查子代理 `ab759d50`（full + closure） | `pass` | `apps/im-server/src/{server.ts:113-142,377-390, identity-routes.ts:248-340, identity.ts:750-820}`、`apps/desktop/src/{local_im.rs:584-840, host_server.rs:1511-1618}`、`scripts/build-desktop-archives.py:48-65`（macOS `4` / Windows `5`）；`apps/im-server/tests/solo-access-policy.test.ts` 与 `cargo test --manifest-path apps/desktop/Cargo.toml`（55 passed, 0 warnings）通过。 |
| G1-Q2：10 分钟一次性 `client`/`node` 配对码单事务消费、第二节点加密绑定与设备吊销（含主节点防误删与 `--recover-device` 防越权恢复） | `change-code-review` · 独立审查子代理 `ab759d50`（full + closure） | `pass` | `apps/im-server/src/identity.ts:825-1035,2164-2179`、`apps/node/src/{device-pairing.ts, device-binding.ts, cli.ts}`、`apps/im-server/assets/install.sh`、`scripts/desktop_archive_graph.py:62`；`apps/im-server/tests/solo-device-pairing.test.ts`、`apps/node/tests/device-pairing.test.ts` 与 `tests/unit/test_desktop_packaging.py` 通过。 |
| G1-Q3：原地开启小团队邀请托管（受邀同事直达 `active`、未开启前全渠道含 PA `agent_creation` 默认 `owner_only`、单助手公开无损合并与 `confirm_scope_widen`）及五端契约/依赖红线/`corrected-delta` | `change-code-review` · 独立审查子代理 `ab759d50`（full + closure + corrected-delta） | `pass` | `apps/im-server/src/{identity.ts:950-1085, control-routes.ts, personal-agent.ts}`、`src/IM/frontend/src/features/settings/remote-access/remote-access-page.tsx`、`src/IM/ios/NanoIM/*`；`pnpm check:client-contracts`、`pnpm check:ios-runtime`、`pnpm inventory:contracts`、`xcodebuild build-for-testing`（`TEST BUILD SUCCEEDED`）、`pytest tests/contract/`（170 passed）通过；`corrected-delta` 全部 4 份文件 `aligned`。 |
| G1-Q4：随包内置 `nanoassistant-docs`（`getting-started.md` 与 `web-im-and-agents.md`）同步及真实 PA 会话模型可见性审查 | `agent-context-review` · 独立审查子代理 `ab759d50`（真实 DSH 轨迹核验） | `pass` | 检阅真实打包种子活栈 PA 完整运行轨迹（`session.v4.jsonl.zstd` 全部 142 条事件），确认 PA 首步主动调用 `skill` 加载 `nanoassistant-docs`，逐级读取 `SKILL.md` → `getting-started.md` → `web-im-and-agents.md` 并准确区分「开启团队邀请（独立同事账号、私有助手不可见）」与「添加手机/其他节点（本人同一空间配对）」，零过期心智或臆造命令。 |
| G2-Q1（FE-1 & FE-2）：聊天 `+` 菜单 / 个人菜单 / 账号页 / 节点页零黑话入口、`/settings/remote-access` 三步卡片层级、独立纵向滚动容器与桌面 `1440×900` / 手机 `390×844` 跨视口呈现 | `frontend-experience-review` · 独立审查子代理 `14b455d8`（真实打包种子隔离活栈 + 逐张审图） | `pass` | 在真实打包种子（`shell_protocol: 4`）隔离宿主实测桌面 `1440×900` 与移动 `390×844` 鼠标滚轮交互：`.remote-access-scroll` 独立滚动使底部设备列表与团队邀请卡片完整可达，左侧导航栏 `.im-shell-rail` 与移动底栏严格固定无断层，窄屏地址胶囊双行完整展示无横向溢出。 |
| G2-Q2（J1–J4）：网络开关与防越权、手机扫码免密直入与重放中文提示、打包种子 `/install.sh` + 第二节点 `pair` 与主节点保护吊销、原地团队邀请与同事隐私隔离 | `product-journey-review` · 独立审查子代理 `14b455d8`（真实打包种子隔离活栈 E2E） | `pass` | 实测 `GET /install.sh` 返回 `200 OK` 并通过 `bash -n`，第二节点 `pair` 上线及外部节点/手机会话即时吊销（主节点 `409` 受保护），已消费配对码重放展示中文可操作提示，受邀同事免审批直入 `/chat` 与公开后的 `代码审查官` 真实对话且看不见房主私人会话与私有助手；留存 4 段关键旅程录屏与 9 张截图于 `~/.cache/nano-evidence/journeys/feat-929-desktop-solo-multidevice-and-team-hosting/`。 |

## Findings 与关闭

- **`G1-F1`**（`apps/im-server/src/identity.ts:2164-2179`，`WARNING` / `CONFIRMED`）：未鉴权 `POST /im/v1/device-binding/recover-device` 未校验 `nodes.revoked_at IS NULL` 及既有登记公钥，对已吊销外部节点调用可能篡改绑定状态。**Resolution**：在事务最前端强制核验节点未吊销且 `node_credential_keys` 存在匹配的 `key_id` + `public_key`，否则返回 `409 binding runtime revoked`，并在 `solo-device-pairing.test.ts` 补齐回归测试。**关闭依据**：独立审查者 `ab759d50` 在 `7ac4a4b34` 复跑单测并审阅事务代码确认 `closed`。
- **`G1-F2`**（`apps/desktop/src/host_server.rs:1559-1596`，`WARNING` / `CONFIRMED`）：`PUT /desktop/v1/solo/network` 切换局域网监听时若原端口被占触发端口避让，`Solo Node` 未立即按新端口重启重连。**Resolution**：检测到 `new_port != old_p` 且用户未主动停止节点时，在 `node_lifecycle` 锁保护下立即调用 `local-admin lifecycle restart`。**关闭依据**：独立审查者 `ab759d50` 在 `7ac4a4b34` 核验调用链与 `cargo test` 确认 `closed`。
- **`G1-F3` / `G2-W1`**（`src/IM/frontend/src/features/auth/pair-redeem-page.tsx:84-126`、`src/IM/ios/NanoIM/Client/CommonModels.swift:111-115`，`WARNING` / `CONFIRMED`）：手机 Web `/pair` 与原生 iOS 未将 `pairing_code_consumed` (`409`) / `pairing_code_expired` (`410`) 等错误码映射为本地化中文提示。**Resolution**：在 Web `/pair` 与 iOS `CommonModels.swift` 完整映射全部配对错误码为中英双语可操作提示并补齐单测。**关闭依据**：`ab759d50` 与 `14b455d8` 在 `7ac4a4b34` 分别通过单测与 `390×844` 实栈重放画面确认 `closed`。
- **`G2-B1`**（`src/IM/frontend/src/features/settings/remote-access/remote-access-page.tsx` & `.css`，`CRITICAL` / `CONFIRMED`）：`/settings/remote-access` 在 `.im-shell-main`（`overflow: hidden`）内缺少独立纵向滚动容器，展开添加节点或窄屏查看时底部卡片被裁切。**Resolution**：包裹 `.remote-access-scroll`（`height: 100%; overflow-y: auto`）并将窄屏地址胶囊改为弹性换行布局（同步关闭 `G2-W2`）。**关闭依据**：独立审查者 `14b455d8` 在 `7ac4a4b34` 执行桌面 `1440×900` 与移动 `390×844` 真实鼠标滚轮复验并审图确认 `closed`。
- **`G2-B2`**（`scripts/desktop_archive_graph.py:62`、`apps/im-server/src/install.ts:208-263`，`CRITICAL` / `CONFIRMED`）：桌面打包种子未收录 `apps/im-server/assets/install.sh`，导致真实打包种子下 `GET /install.sh` 返回 `500`。**Resolution**：将 `apps/im-server/assets` 纳入 `tracked_release_assets`（补齐 `test_desktop_packaging.py` 断言）并统一 `install.ts` 各安装清单路由的回退解析。**关闭依据**：独立审查者 `14b455d8` 在新构建的真实打包种子隔离活栈上实测 `GET /install.sh` 与 `GET /install/manifest.json` 均返回 `200 OK` 并通过 `bash -n` 确认 `closed`。

## 流程收口

- 重要目标和关键设计覆盖：`design.md` D1–D6、五端对齐矩阵（含 `shell_protocol` 递增 macOS `4` / Windows `5`、Web / Desktop / iOS / Node / IM Server / 内置手册全链路同步）及 `M1` 全部退出标准均已落实并通过独立 Gate 4 G1 + G2 验收。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对（适用时）：`aligned`；`specs/im/{spec,desktop-client,auth-tenancy,ios-client}.md` 已完整归并至 `docs/specs/im/{spec,desktop-client,auth-tenancy,ios-client}.md`（`Auth and Tenancy` `24 → 25`，`iOS Client` `33 → 34`，`Desktop Client` `10 → 11`）。
- 版本变化后保留 / 补验的判断与依据：`aa2aac02c..7ac4a4b34` 为针对 Round 1 G1/G2 检出项的收敛修复，两位独立审查者均在最终提交 `7ac4a4b3427f5d957057ad3b020cbdb708e5cb5d` 上完成增量复测与关闭验证。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：全部临时隔离目录（`/tmp/feat-929-iso`、`/tmp/feat-929-seeds`、`/tmp/feat-929-node2`、`/tmp/feat-929-raw-videos`、`/tmp/feat-929-tailscale-mock`）与受管子进程均已优雅停止并清理，`pgrep` 核实 `0` 残留进程，宿主机生产目录与主仓工作树全程零触碰；持久关键旅程录屏与截图证据保留于 `~/.cache/nano-evidence/journeys/feat-929-desktop-solo-multidevice-and-team-hosting/`；开发 worktree `.worktrees/feat-929-desktop-solo-multidevice-and-team-hosting` 在对应 PR 合入前按规则保留。
- 交付范围与剩余事项：将本单元归档至 `docs/changes/archive/feat-929-desktop-solo-multidevice-and-team-hosting/`，推送分支 `unit/feat-929-desktop-solo-multidevice-and-team-hosting` 并创建面向 `unit/feat-921-desktop-local-solo-workspace` 的叠栈 PR，盯完远端 CI 全绿。
