# Design Review: `bugfix-1174-lan-relocate-hold-and-release-trust`

## Round 1

### Metadata

- **Reviewer**: independent `change-design-reviewer` subagent (`bf9c65a4-c0a1-4fef-b021-3969fc648764`)
- **Review Target**: `docs/changes/bugfix-1174-lan-relocate-hold-and-release-trust/{incident.md,design.md,specs/im/desktop-client.md,M1-lan-relocate-hold-and-release-trust/.gitkeep}`
- **review_mode**: `full`
- **mode_reason**: Round 1 initial Gate 2 independent design review; full inspection of problem alignment, codebase assembly points, design decisions, interfaces, delta-spec, review/runbook plan, and milestone scope.
- **started_at**: `2026-12-26T08:02:06Z`
- **completed_at**: `2026-12-26T08:08:17Z`
- **duration**: `6m11s`

### Verdict

**Issues Found** — `1 CRITICAL`, `3 WARNING` (`3 Recommendations`)

### Coverage 与证据

- **现状断言与真实产品组装核实**：
  - Node 侧：核实了 `apps/node/src/main.ts`（`createChangeGate`、`createRelaySession`、`createLocalNodeService`、`changeBusy()` 与 `!agents.length` 才在启动期调 `runtime.start()`）、`apps/node/src/change-gate.ts:16-41`、`apps/node/src/runtime-partitions.ts:72-76,467-478`、`apps/node/src/relay-session.ts:75,154-206`、`apps/node/src/runtime-hosts.ts:435-465`、`apps/node/src/runtime-recovery.ts:127-149,195`、`apps/node/src/local-node-service.ts:235-248`、`apps/node/src/local-bridge.ts:201-214`、`apps/node/src/bootstrap.ts:36-69`、`apps/node/src/local-admin.ts:956-1020`、`apps/node/src/local-admin-cli.ts:144-150`、`apps/node/src/release.ts:34-69`、`apps/node/src/update-worker.ts:171,237,477`。`incident.md` 对三条空载拦截路径及同源信任断链的现状定位全部与真实代码一致；`supervise` 仅读本地状态与 `processBirth`、不依赖 `LocalNodeBridge`，因此对无响应节点同样可判定 `ownership` 并执行 `stop`。
  - Desktop 与契约侧：核实了 `apps/desktop/src/lan.rs:598-784`、`apps/desktop/src/config/paths.rs:144-146`、`apps/desktop/src/local_node/assets.rs:51-65`、`apps/desktop/src/local_node/bundle.rs:84-101`、`apps/desktop/src/updater/release.rs:52-200`、`apps/desktop/src/updater.rs:527-550`、`apps/desktop/src/updater/activation.rs:221-240`、`apps/desktop/src/updater/download.rs:56-68`、`apps/desktop/src/host_server.rs:575-596`、`apps/desktop/src/lib.rs:770-795`、`packages/product-contracts/src/desktop-http.ts:461`、`packages/product-contracts/src/desktop-local.ts:70-75`、`packages/product-contracts/src/im-http-error.ts:36`、`scripts/generate-desktop-http.ts`、`src/IM/frontend/src/desktop/{desktop-api.ts,desktop-lan.tsx,desktop-update-presentation.tsx}`。确认 `checked_json_response` 按 `desktopHttpError`（`{ detail, code? }`）校验错误信封，且 `sync_seed_desktop_defaults` 确实在启动时覆写/删除 `<desktop_home>/desktop-defaults.json`。
- **用户约束与需求覆盖**：
  - Q1（方案 A：仅同源私有发布源随 `lan_im_id` 换址迁移，官方包不提权）与 Q2（方案 1：弹窗区分原因并提供需二次确认的「强制停止并更新地址」）已落入方案主体。
  - 原型边界核对：按 `prototype-and-runbook.md#原型的判断范围`，`desktop-lan.tsx` 复用既有 `lan-panel` 内联呈现错误说明与二次确认按钮、`desktop-update-presentation.tsx` 为局部错误文案替换，无新增页面或复杂布局取舍，不生成独立 `prototype.html` 合理。
  - 关键旅程录屏核对：方案存在明确可见交互变化，录屏计划为“需要录制”，与可见影响相称；但录屏与旅程运行的宿主现场存在严重降级（见 `R1-C1`）。
- **架构职责、依赖方向与复用判断**：
  - 依赖边界符合 `AGENTS.md` 红线：未触碰 PA / Channels / IM 业务包，未新增 DSH 私有 import。
  - 复用合理：复用 `bootstrap.ts` 的 `isPrivateLanHttpOrigin`、`im-http-error.ts` 的 `desktopHttpError`、`config/storage.rs` 的 `write_private_json` 与 `updater/release.rs` 的 `classify_im_origin` / `normalize_release_base_url`。
  - 信任存储选址合理：独立 `<desktop_home>/trusted-release-overrides.json` 避开 `sync_seed_desktop_defaults` 覆写与 `.nano-release.json` 版本切换丢失，且同时兼容 Desktop 与脱离环境变量继承的 Node/update-worker（`release.ts:44` 的 `resolve(root, '../..')`）；链式锚定设计既防止官方包/独立发布机/同事团队提权，也保证二次换址（`IP2 -> IP3`）后尚未升级的 `v2` 节点仍能通过 `loadNodeRelease()` 校验其来自 `IP2` 的 `.release-manifest.json`。
  - 但在 `relay-session.ts` 屏蔽启动后的恢复闭环（`R1-W1`）、`parse_desktop_release_manifest_detailed` 的校验顺序与私网 HTTP 拒绝分流（`R1-W2`）以及 `local.lan.hold` 失败码到宿主/前端映射（`R1-W3`）存在需收口的设计缺口。
- **Delta-spec 与 Milestone**：
  - `specs/im/desktop-client.md` 正确锚定 `docs/specs/im/desktop-client.md` 中两个既有 Requirement 并保留全部适用 Scenario；`M1-lan-relocate-hold-and-release-trust/.gitkeep` 已就位，五端对齐矩阵符合 `scripts/check_platform_parity.py` 校验口径；存在一处 delta 措辞过窄问题并入 `R1-W3`，及 M1 验收现场降级问题并入 `R1-C1`。
- **一次性部署迁移**：无。

### Issues

#### `R1-C1` (CRITICAL): 跨组件 Desktop + Node 旅程验收与 Runbook 降级为手写模拟桩 (`server.mjs`)，且漏覆盖子问题 B 的真实端到端验证

- **位置**: `design.md` — `## 本次审查安排`、`## Milestone 规划`（M1 `[worker]` 退出标准第 5 项）、`## Runbook for Reviewer` §2
- **证据**:
  - `design.md` 的 `Runbook for Reviewer` §2 写明用 `node <artifact_dir>/scratch/bugfix-1174-journey/server.mjs --dist src/IM/frontend/dist` 充当隔离宿主（硬编码首次无 `force` 返回 `409 lan_move_node_busy`，确认后接受 `force: true` 返回 `200`）。该脚本是纯前端受控桩，完全绕过了真实 `apps/desktop` Rust 宿主（`lan.rs`、`updater.rs`、`updater/release.rs`、`checked_json_response`）与真实 `apps/node`（`local-bridge.ts`、`change-gate.ts`、`local-node-service.ts`、`release.ts`）。
  - 仓库内 `apps/desktop` 已内置真实隔离无头宿主入口（`apps/desktop/src/config.rs:47,81`、`apps/desktop/src/lib.rs:770-795` 的 `--headless-host --isolated-root <dir> --dev-repo-root <repo>`），可直接挂载真实构建的 `src/IM/frontend/dist` 并运行真实 Rust 路由、错误信封校验、`LocalNodeBridge` IPC 与 `updater::check_for_updates`。
  - 同时，Runbook §2 的旅程未覆盖子问题 B（同源私有发布源换址迁移后的更新校验恢复，以及 `release_source_untrusted` vs `manifest_verification_failed` 在真实宿主 + 真实前端中的区分呈现），也未覆盖空载旧地址不可达直通与 `lan_move_node_unresponsive` 分支。
- **未修后果**: 违反 Gate 2 强制门禁（跨组件用户旅程的证据方法不得降级为受控桩）。下游 `product-journey-review` 与录屏只会验证前端与手写假脚本的交互，无法发现真实 Rust 宿主错误信封、真实 `LocalNodeBridge` 握手、真实 `apps/node` 换址屏障或真实 `updater` 快照到前端文案之间的集成缺陷。
- **修订要求**: 将 `## 本次审查安排`、M1 退出标准与 `## Runbook for Reviewer` §2 改为运行真实编译的隔离 `crewden-desktop --headless-host --isolated-root <dir> --dev-repo-root <repo>` + 真实构建 `src/IM/frontend/dist` + 真实隔离 `apps/node`（及最小隔离 HTTP IM/发布源测试端），端到端验证并录制：① 空载旧地址不可达直接换址成功；② 遇真实在跑任务/阻塞桥分别返回 `lan_move_node_busy` / `lan_move_node_unresponsive` → 取消保态 → 二次确认带 `force: true` 强停完成换址；③ 真实宿主更新检查区分 `release_source_untrusted` 与 `manifest_verification_failed` 及同源换址迁移后的更新校验通过；同时补全启停、健康检查与隔离目录回收命令。

#### `R1-W1` (WARNING): `relay-session.ts` 在 `updating()` 期间仅“跳过 `runtime.start()`”缺少屏障释放后的恢复闭环

- **位置**: `design.md` — `## 现状分析`（`apps/node/src/relay-session.ts`）、`## 关键决策` #1
- **证据**:
  - `apps/node/src/relay-session.ts:154-206` 中，`recover()` 串行执行 `await runtime.start()`、`startWorkWithPendingDeletions`、`initialized = true`、注册 `options.recoverAfterReady('relay-registration', ...)` 并上报 `lifecycle.connected(true)`。
  - `apps/node/src/change-gate.ts:26-41` 在 `resumeChange()` 清除 `holding` 后调用 `options.resumeRecovery()`（唤醒 `apps/node/src/runtime-recovery.ts:127-149,195` 中通过 `recoverAfterReady` 挂起的 `recovery.resume`）并仅在 `if (options.runtime.available)` 时执行 `options.recover()`。
  - 换址屏障获取后可因取消/校验失败被释放（如 `apps/desktop/src/lan.rs:669-699` 对无 `lan_im_id` 老工作区是先持有 `_idle_hold` 再执行 `verify_legacy_session`，失败后释放 socket 触发 `resumeChange()`；常规 `NodeUpdater` 亦可取消）。
- **未修后果**: 若 `relay-session.ts` 在 `updating()` 为真时仅跳过 `runtime.start()` 继续向下执行，节点会把 `initialized = true` 且报告 `connected(true)`，但所有分区维持 `dormant` 无法执行任务；若直接 `return` 而不把 `recover()` 挂接到 `resumeRecovery`，则屏障释放后 `runtime.available` 仍为 `false` 且无人再触发 `runtime.start()`，节点永久卡死直至下次 relay 重连。
- **修订要求**: 明确 `relay-session.ts` 在 `updating()` 持锁期间阻止 `runtime.start()` 且不推进 `initialized = true` / `lifecycle.connected(true)`，并将当前 `recover()` 延续挂接到既有 `resumeRecovery`（或复用 `recoverAfterReady` 的 `updating()` 挂起恢复机制），确保 `resumeChange()` 释放屏障后立即恢复启动与注册初始化。

#### `R1-W2` (WARNING): `parse_desktop_release_manifest_detailed` 的校验顺序与私网 HTTP 拒绝分流未闭合

- **位置**: `design.md` — `## 现状分析`（`apps/desktop/src/updater/release.rs`）、`## 关键决策` #4
- **证据**:
  - 现有 `apps/desktop/src/updater/release.rs:172-200` 在校验 `download_url` 和 `installer`（`download_url`、`sha256`、`size`）之前执行 `normalize_release_base_url(raw_base, trusted.allow_private_http)` 与白名单比对。
  - `design.md` 决策 #4 列举的前置字段缺少 `macos_distribution`、`release_notes`、`download_url` 与 `installer.*`，且未拆分 `normalize_release_base_url` 对“语法非法/含凭据/含 query/公网明文 HTTP（应判 `InvalidManifest`）”与“合法私网 HTTP 但当前安装 `allow_private_http == false`（应判 `UntrustedReleaseSource`）”两种失败原因。
- **未修后果**: 1) 官方安装包（`allow_private_http == false`）收到结构完全合法、指向私网 `http://192.168.x.x/...` 的发布清单时，若直接以 `allow_private_http = false` 调 `normalize_release_base_url` 返回 `None`，会误报为 `manifest_verification_failed` 而非 `release_source_untrusted`；2) 未信任源返回缺少 `installer` 或 `download_url` 与 `release_base_url` 不一致的损坏清单时，若先判信任源会误报为 `release_source_untrusted`，违背 `incident.md` 验收标准。
- **修订要求**: 在决策 #4 中明确三步判定：① 先做 `release_base_url` 的语法与基础安全预解析（允许 `https`/`loopback_http`/`private_http` 且无 userinfo/query/fragment；非字符串、格式非法或公网明文 HTTP 直接返回 `InvalidManifest`）；② 基于该归一化 `candidate`（或缺省 GitHub 前缀）完成全部字段（含 `macos_distribution`、`release_notes`、`download_url == base + expected_pkg` 及 `installer` 全部字段与 URL 拼接）校验，不通过返回 `InvalidManifest`；③ 最后核验 `allow_private_http` 许可与 `trusted.trusted_bases` 白名单（精确或 `<t><tag>/`），仅此步失败返回 `UntrustedReleaseSource`。

#### `R1-W3` (WARNING): `local.lan.hold` 失败码到 `lan.rs` / 前端的映射、`force: true` 归属守卫及 delta-spec 阻塞条件表述存在未闭合缝隙

- **位置**: `design.md`（`## 现状分析`、`## 接口与数据流` §1）、`specs/im/desktop-client.md`（`原团队成员手动换址`）
- **证据**:
  - `design.md` 在 `local-bridge.ts` 区分 `foreign_owner`、`node_busy`、`node_updating` 三类失败码，但 `lan.rs` 的 `HoldError` 仅列 `Busy | Unresponsive | ForeignOwner`，未明确 `node_updating` 归属何种 `HoldError` 与 HTTP 错误码，也未明确 `HoldError::ForeignOwner` 返回的 HTTP 状态码/错误码（必须不返回 `lan_move_node_busy` / `lan_move_node_unresponsive`，避免向非拥有者展示强制停止按钮）。
  - `design.md` 写“`force: true` 时跳过 `hold_idle` 直接停旧节点完成换址”，未显式约束 `force: true` 仍须先通过 `Supervise` (`run(&old, None)`) 确认 `ownership == "managed_online"` 并拒绝 `foreign_owner`/未知状态。
  - `incident.md` 提及向前端返回必要信息（如在跑任务数），但 `packages/product-contracts/src/im-http-error.ts:36` 与 `src/IM/frontend/src/desktop/desktop-api.ts:102` 的 `DesktopApiError` 仅透传 `code` 和 `detail`，且 `desktop-lan.tsx` 为中英双语（`useText()`），若直接展示 `lan.rs` 硬编码中文 `detail`，英文界面将出现中英混杂。
  - `specs/im/desktop-client.md` 写“**仅当**节点确实有在跑任务或暂时无响应无法确认空闲时”，但 `apps/node/src/main.ts:448-464` 的 `changeBusy()` 还包括模型配置/导入、Agent 配置操作、`node_updating` 等本地变更门控；按字面“仅当”会把这些合法门控拦截误判为回归。
- **未修后果**: 实现者易将 `node_updating` 落入 `Unresponsive` 误导用户，或放松 `force: true` 的 `ownership` 守卫；英文界面展示中文后端报错；且 delta-spec 过窄条款可能在验收时将合法的 `changeBusy`/`node_updating` 拦截判为不符合规格。
- **修订要求**: 1) 补齐 `local.lan.hold` 失败码 → `HoldError` → HTTP 状态与 `code` 映射表（`node_busy`/`node_updating` → `HoldError::Busy` → `409 lan_move_node_busy`；连接失败/超时/非预期回复 → `HoldError::Unresponsive` → `409 lan_move_node_unresponsive`；`foreign_owner` → `HoldError::ForeignOwner` → `403`/非强停错误且前端不展示强停按钮）；2) 明确 `force: true` 仍必经 `Supervise` 校验 `managed_online`、绝不强停 `foreign_owner`；3) 明确前端基于 `DesktopApiError.code` 使用 `useText()` 渲染中英文阻塞提示（或若需显示任务数则显式扩展错误信封契约）；4) 将 `specs/im/desktop-client.md` 调整为“当节点有在跑任务、正在执行更新或本地配置操作，或暂时无响应无法确认空闲时”。

### Recommendations

- **`R1-R1`**: `apps/node/src/runtime-partitions.ts` 在 `route('update.prepare', ...)` 读取 `allowUnavailablePartitions` 后，向子进程 `partition.runtime.request('update.prepare', { operationId })` 转发时仅传 `{ operationId }`，避免把 Node 内部路由选项透传到 DSH / `CliMainRuntime` stdio 协议层。
- **`R1-R2`**: `apps/desktop/src/lan.rs` 在 `relocate` 提交成功后解析 `active_version_root` 传给 `migrate_same_origin_trusted_release_base` 时，统一通过 `resolve_active_ui_bundle(&state.paths, &t.key, state.dev_repo_root.as_deref()).ok().map(|b| b.version_root)` 获取（而不局限于 `managed == true` 分支），确保纯聊天未绑定本机节点的私有包用户同样能迁移 `.nano-release.json` 来源的信任；并在 `trusted-release-overrides.json` 写入时保留迁移链（按 `(from_base_url, to_base_url)` 去重追加而非按 `lan_im_id` 覆盖旧跳），保证连续换址 `IP1 -> IP2 -> IP3` 后尚未升级的 `v2` 节点仍能通过 `loadNodeRelease()` 校验来自 `IP2` 的 `.release-manifest.json`。
- **`R1-R3`**: `apps/desktop/src/lan.rs` 在清除 `t.key` 残留的 `manifest_verification_failed` / `release_source_untrusted` 状态时，可顺带调用 `updater::cancel_origin_tasks(&state, &t.key)` 并 `notify_ui_updater_changed`，及时终止针对已失效 `old_origin` 的在途检查。

### Author Resolutions

- **`R1-C1` (`accepted`)**：已修订 `design.md` `## 本次审查安排`、`## Milestone 规划` 与 `## Runbook for Reviewer` §2——弃用模拟宿主桩 `server.mjs`，改为运行真实编译的隔离 `crewden-desktop --headless-host --isolated-root <iso_root> --dev-repo-root <worktree>` + 真实构建 `src/IM/frontend/dist` + 真实隔离 `apps/node` 进程（仅配最小外部 IM/清单测试端），完整覆盖子问题 A（空载直通 + 遇忙/无响应二次确认强停）与子问题 B（同源迁移后更新恢复 + `release_source_untrusted` vs `manifest_verification_failed` 双文案区分）的真实端到端旅程与录屏。
- **`R1-W1` (`accepted`)**：已修订 `design.md` `## 现状分析` 与 `## 关键决策` #1——明确 `relay-session.ts` 在 `updating()` 为真时不推进 `initialized = true` 或 `lifecycle.connected(true)`，而是将当前 `recover()` 延续挂接到既有 `options.recoverAfterReady('relay-registration-boot', ...)`，确保换址/更新取消并调用 `resumeChange() -> recovery.resume()` 后自动唤醒完成 `runtime.start()` 与注册初始化。
- **`R1-W2` (`accepted`)**：已修订 `design.md` `## 关键决策` #4——明确 `parse_desktop_release_manifest_detailed` 的三步校验顺序（① 语法与基础安全预解析；② 全字段含 `macos_distribution`、`release_notes`、`download_url` 与 `installer.*` 完整性校验，失败一律报 `InvalidManifest`；③ 最后核验 `allow_private_http` 许可与 `trusted.trusted_bases` 白名单，仅此步失败报 `UntrustedReleaseSource`）。
- **`R1-W3` (`accepted`)**：已在 `design.md` `## 接口与数据流` §1 补齐 `local.lan.hold` 失败码 → `HoldError` → HTTP 状态与 `code` 完整映射表（含 `node_updating -> HoldError::Busy -> 409 lan_move_node_busy`、`foreign_owner -> HoldError::ForeignOwner -> 403 lan_move_foreign_owner`）；在决策 #2 明确 `force: true` 仍须先通过 `Supervise` 校验 `ownership == "managed_online"` 绝不强停 `foreign_owner` 且前端按 `DesktopApiError.code` 使用 `useText()` 渲染中英文文案；同步修订 `specs/im/desktop-client.md` 放宽过窄的“仅当”表述以覆盖合法的更新/本地配置门控。
- **`R1-R1` (`accepted`)**：已在 `design.md` 明确 `RuntimePartitions` 向子进程转发 `update.prepare` 时仅传 `{ operationId }`，剥离内部 `allowUnavailablePartitions` 选项。
- **`R1-R2` (`accepted`)**：已在 `design.md` 明确 `lan.rs` 统一通过 `resolve_active_ui_bundle` 解析 `active_version_root`（覆盖未绑定节点的纯聊天私有包用户），且 `trusted-release-overrides.json` 按 `(from_base_url, to_base_url)` 去重追加保留历史跳链，确保连续多次换址后未升级的旧节点重启仍可通过 `loadNodeRelease()`。
- **`R1-R3` (`accepted`)**：已在 `design.md` 明确 `lan.rs` 换址提交成功后同步取消 `t.key` 在途更新检查、清理残留错误态并通知前端刷新。


## Round 2

### Metadata

- **Reviewer**: independent `change-design-reviewer` subagent (`bf9c65a4-c0a1-4fef-b021-3969fc648764`)
- **Review Target**: `docs/changes/bugfix-1174-lan-relocate-hold-and-release-trust/{design.md,specs/im/desktop-client.md,design-review.md}`
- **review_mode**: `delta`
- **mode_reason**: Same reviewer continuing after Round 1 `full` review; changes are bounded to closing `R1-C1`, `R1-W1`, `R1-W2`, `R1-W3` (plus `R1-R1`..`R1-R3`) across `design.md` and `specs/im/desktop-client.md` (with substantive runbook, `relay-session` recovery, manifest validation order, and error mapping updates). Unaffected items (problem alignment, core package boundaries, five-platform matrix, prototype exemption, and `trusted-release-overrides.json` chain-anchored storage) are retained from Round 1.
- **started_at**: `2026-12-26T08:12:36Z`
- **completed_at**: `2026-12-26T08:13:19Z`
- **duration**: `43s`

### Verdict

**Approved** — `0 CRITICAL`, `0 WARNING` (`1 Recommendation`)

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 弃用 `server.mjs` 模拟宿主桩，改为真实编译隔离 `crewden-desktop --headless-host` + 真实构建前端 + 真实隔离 `apps/node` 端到端旅程，并补齐子问题 B 覆盖 | 核对 `design.md` `## 本次审查安排`、`## Milestone 规划`（M1）与 `## Runbook for Reviewer` §2：已改为构建并启动真实 `crewden-desktop --headless-host --isolated-root <iso_root> --dev-repo-root <worktree>`、真实 `src/IM/frontend/dist` 与真实 `node apps/node/lib/main.js`（配最小外部 HTTP IM/清单测试端），覆盖子问题 A（空载断网直通、遇忙/无响应二次确认强停）与子问题 B（同源迁移后更新恢复、`release_source_untrusted` vs `manifest_verification_failed` 提示），并写明启停、健康检查与回收顺序 | `closed` |
| `R1-W1` | `relay-session.ts` 在 `updating()` 期间不推进 `initialized`/`connected`，通过 `recoverAfterReady('relay-registration-boot', ...)` 挂起待 `resumeChange() -> recovery.resume()` 唤醒 | 核对 `design.md` `## 现状分析` 与 `## 关键决策` #1，并对照 `apps/node/src/runtime-recovery.ts:127-149,195` 与 `apps/node/src/main.ts:86-99`：`recoverAfterReady` 在 `options.updating()` 为真时将回调挂起至 `recovery.resume`，`resumeChange()` 释放屏障调用 `recovery.resume()` 后经 `admitted(() => recover())` 重新进入 `recover()`（期间 `admissions > 0` 同步阻断并发 `prepareChange` 竞态，且 `admitted` 支持 `onReady` 嵌套调用），恢复链路闭合 | `closed` |
| `R1-W2` | 明确 `parse_desktop_release_manifest_detailed` 三步判定顺序（语法预解析 → 全字段与下载链接完整性校验 → 信任策略与白名单核验） | 核对 `design.md` `## 关键决策` #4：已完整涵盖 `macos_distribution`、`release_notes`、`download_url == base + expected_pkg` 与 `installer.{download_url, sha256, size}` 前置校验，并把 `PrivateHttp` 策略拒绝与语法/公网明文 HTTP 非法拆分为 `UntrustedReleaseSource` vs `InvalidManifest`；逐项校验官方包收合法私网清单、未信任源收损坏清单、合法无 `release_base_url` 官方清单均分流准确 | `closed` |
| `R1-W3` | 补齐 `local.lan.hold` → `HoldError` → HTTP/前端映射表；明确 `force: true` 仍经 `Supervise` 校验 `managed_online` 拒绝 `foreign_owner`；前端按 `code` 双语渲染；校准 `specs/im/desktop-client.md` | 核对 `design.md` `## 接口与数据流` §1、`## 关键决策` #2 及 `specs/im/desktop-client.md`：`node_busy`/`node_updating` → `HoldError::Busy` → `409 lan_move_node_busy`，连接失败/超时/非法帧 → `HoldError::Unresponsive` → `409 lan_move_node_unresponsive`，`foreign_owner` → `HoldError::ForeignOwner` → `403 lan_move_foreign_owner`（前端不展示强停按钮）；`force: true` 显式保留 `Supervise` 归属守卫；前端按 `DesktopApiError.code` 通过 `useText()` 输出双语文案；`specs/im/desktop-client.md` 已改为“当节点有在跑任务、正在执行更新或本地配置操作，或暂时无响应无法确认空闲时”，与 `changeBusy()` 及 `node_updating` 语义一致 | `closed` |

（另已核实 `R1-R1`、`R1-R2`、`R1-R3` 均已落入 `design.md` 对应章节，未引入新冲突。）

### Coverage 与证据（Delta 范围与未受影响项）

- **Delta 核验范围**：
  - `relay-session.ts` 挂起与 `runtime-recovery.ts:127-149` / `main.ts:86-99` 的 `admitted` 嵌套与并发互斥行为；
  - `parse_desktop_release_manifest_detailed` 三步判定对 5 类清单样本（官方包收私网清单、未信任源收损坏清单、公网明文 HTTP、未信任 HTTPS 源、默认 GitHub 清单）的闭合性；
  - `local.lan.hold` 失败码映射、`force: true` 的 `Supervise` 守卫、`specs/im/desktop-client.md` 修订后与 `changeBusy()`/`node_updating` 一致性；
  - `Runbook for Reviewer` §2 真实隔离 `--headless-host` + 真实前端 + 真实 `apps/node` 现场对子问题 A/B 与录屏的完整覆盖。
- **未受影响项**：`retained_from: Round 1` — 原始问题与用户澄清约束（Q1 方案 A / Q2 方案 1）、`AGENTS.md` 架构红线、五端对齐矩阵、`trusted-release-overrides.json` 独立持久化与官方覆盖清理、原型豁免判断、以及 `M1` 文件范围与并行结构均未改变，沿用 Round 1 核查证据。

### Issues

无。

### Recommendations

- **`R2-R1`**: 实现 `apps/node/src/relay-session.ts` 的 `options.recoverAfterReady('relay-registration-boot', ...)` 时，建议使用带递增计数的 generation 键（如 `` `${generation}:${++bootDefer}` ``）或避免同一 `generation` 在首次 `recover()` 遇到瞬时失败进入 `retry.schedule` 后若再次撞上第二次 `updating()` 时被 `runtime-recovery.ts:134` 的 `previous?.generation === generation` 去重静默跳过。
