# bugfix-1174: 修复局域网换址空闲门控死锁与同源私有发布源信任迁移 — 技术方案

> 对齐: [incident.md](incident.md) v1

## Changelog

## 现状分析

### 涉及范围

- **Node 换址屏障与本地桥（子问题 A）**：
  - `apps/node/src/bootstrap.ts`：导出 `isPrivateLanHttpOrigin(origin)` 复用私有局域网 HTTP 判定。
  - `apps/node/src/runtime-partitions.ts`：`route('update.prepare', ...)` 支持可选 `allowUnavailablePartitions?: boolean`（默认 `false` 保持 `NodeUpdater` 既有语义）；当为 `true` 时仅向当前 `available` 分区发送 `update.prepare`，忽略 `dormant`/失联分区，且转发给子进程时仅透传 `{ operationId }`（不向 DSH / `CliMainRuntime` stdio 协议泄漏 Node 内部选项）；任一存活分区返回 `ready: false` 时照常回滚已准备分区。
  - `apps/node/src/change-gate.ts`：`prepareChange(operationId, options?)` 支持 `allowUnavailablePartitions?: boolean`；常规更新沿用 `!options.runtime.available || options.busy()`，局域网换址在 `!options.busy()` 时允许放行未启动或含降级分区的节点并立起 `holding` 屏障与暂停事件源。
  - `apps/node/src/relay-session.ts` & `apps/node/src/main.ts`：向 `createRelaySession` 注入 `updating()`；在 `recover()` 启动 `runtime.start()` 前若 `updating()` 为真，**不推进 `initialized = true` 或 `lifecycle.connected(true)`**，而是通过既有 `options.recoverAfterReady('relay-registration-boot', String(generation), current, () => recover())` 挂起待恢复回调——当换址/更新取消并调用 `resumeChange() -> recovery.resume()` 时自动唤醒 `recover()` 完成 `runtime.start()` 与注册初始化，彻底闭合取消恢复链路。
  - `apps/node/src/local-node-service.ts`：`holdLanMove` 放宽 `!lan` 拦截为 `Boolean(lan || isPrivateLanHttpOrigin(config.im_service.url))`，并调用 `prepareChange(operationId, { allowUnavailablePartitions: true })`。
  - `apps/node/src/local-bridge.ts`：`local.lan.hold` 明确返回 `foreign_owner`、`node_busy`、`node_updating` 三类失败码。
- **Desktop 换址宿主、同源私有发布源迁移与错误区分（子问题 A + B）**：
  - `packages/product-contracts/src/desktop-http.ts`：`lanCommit` 请求体新增可选 `force?: boolean`。
  - `packages/product-contracts/src/desktop-local.ts`：`updaterErrorCode` 新增 `'release_source_untrusted'`。
  - `apps/desktop/src/generated_desktop_http.rs`（经 `scripts/generate-desktop-http.ts` 自动重新生成）。
  - `apps/desktop/src/config/paths.rs`：新增 `trusted_release_overrides_path(&self)`（`<desktop_home>/trusted-release-overrides.json`）。
  - `apps/desktop/src/local_node/assets.rs`：`sync_seed_desktop_defaults` 在官方安装包覆盖清理 `desktop-defaults.json` 时同步清理 `trusted-release-overrides.json`，确保官方包不残留旧私有信任。
  - `apps/desktop/src/updater/release.rs`：
    - `load_trusted_release_config` 在基础安装已启用 `allow_private_http` 且已有基础 `trusted_bases` 时，合并读取 `<desktop_home>/trusted-release-overrides.json` 中与基础信任源链式匹配的迁移目标；
    - 新增 `migrate_same_origin_trusted_release_base(paths, active_version_root, old_origin, new_origin, lan_im_id)` 仅迁移与 `old_origin` 同源的私有发布源并保留原路径，按 `(from_base_url, to_base_url)` 去重追加保留历史跳链（确保连续换址 `IP1 → IP2 → IP3` 后尚未升级的 `v2` 节点仍可通过 `loadNodeRelease()` 校验）；
    - 新增 `parse_desktop_release_manifest_detailed(...) -> Result<VerifiedDesktopManifest, ManifestVerifyError>` 区分 `UntrustedReleaseSource` 与 `InvalidManifest`（保留 `parse_desktop_release_manifest` 兼容包装）。
  - `apps/desktop/src/updater.rs`：按 `ManifestVerifyError` 分别写入 `release_source_untrusted` 与 `manifest_verification_failed`；暴露工作区清理辅助，供 `lan.rs` 换址提交后取消旧 `old_origin` 在途检查、清除残留错误并通知前端刷新。
  - `apps/desktop/src/lan.rs`：
    - `Confirmation` 新增 `#[serde(default)] force: bool`；
    - `hold_idle` 返回 `Result<..., HoldError>` 严格映射失败码（见接口表）；
    - `force: true` 仍须先经 `Supervise` (`run(&old, None)`) 校验 `ownership == "managed_online"`（绝不强停 `foreign_owner` 或未知状态），通过后跳过 `hold_idle` 直接停旧节点完成换址；
    - `relocate` 提交成功后统一通过 `resolve_active_ui_bundle(&state.paths, &t.key, state.dev_repo_root.as_deref()).ok().map(|b| b.version_root)` 解析 `active_version_root`（同时覆盖绑定节点与纯聊天私有包用户），调用 `migrate_same_origin_trusted_release_base(...)` 并取消 `t.key` 旧在途更新检查、清除残留 `manifest_verification_failed` / `release_source_untrusted` 状态且触发 UI 更新通知。
  - `apps/node/src/release.ts`：`loadTrustedReleaseOptions` 同步读取 `<desktop_home>/trusted-release-overrides.json`（同样以基础配置已允许 `allowPrivateHttpReleaseBase` 且已有基础 `trusted_release_base_url` 为前提，并验证链式路径一致），使 Node 侧热更新与 Desktop 共享同一迁移后信任源。
- **前端换址兜底与更新文案**：
  - `src/IM/frontend/src/desktop/desktop-api.ts`：`desktopLan.commit(storage_key, ticket, force?)`。
  - `src/IM/frontend/src/desktop/desktop-lan.tsx`：按 `DesktopApiError.code`（`lan_move_node_busy` / `lan_move_node_unresponsive`）通过 `useText()` 渲染中英文阻塞提示与二次确认区及「强制停止并更新地址」按钮（对 `foreign_owner` / 其他错误不显示强停按钮；取消不改连接、不中断任务；修改地址或关闭面板清空确认态）。
  - `src/IM/frontend/src/desktop/desktop-update-presentation.tsx`：新增 `release_source_untrusted` 中英文文案，收敛 `manifest_verification_failed` 文案以明确区分“发布源未被本机信任”与“清单无效”。

### 既有约束

- 遵循 `AGENTS.md` 与 `runtime-partitions.test.ts` 既有契约：`NodeUpdater`（常规在线更新）调用 `prepareChange(operationId)` 时，任一分区离线仍必须返回 `false`（不破坏 `bugfix-1123` 与 `feat-596` 保证）。
- `apps/desktop/src/local_node/assets.rs` 中 `sync_seed_desktop_defaults` 每次启动都会用 `seed-archives/desktop-defaults.json` 覆盖 `<desktop_home>/desktop-defaults.json`，因此迁移状态不能写进 `desktop-defaults.json`。
- 安全底线：官方安装包（无 `allow_private_http_release_base` / 无基础私有发布源）或独立固定发布机（信任源 origin != 旧 `im_origin`）绝不因局域网换址把任意私网 HTTP 提升为受信发布源；`force: true` 绝不越权停止 `foreign_owner` 节点。
- 复用既有 `desktopHttpError` 信封（`{ code, detail }`），不新增自定义错误格式；前端测试须通过 `npm --prefix src/IM/frontend run test` 运行。

### 可复用能力

- **`desktopHttpError` + `DesktopApiError`**：`packages/product-contracts/src/im-http-error.ts` 与 `src/IM/frontend/src/desktop/desktop-api.ts` 已完整支持 `{ code, detail }` 透传到 `DesktopApiError.code`，可直接承载 `lan_move_node_busy` / `lan_move_node_unresponsive` / `lan_move_foreign_owner`。
- **`write_private_json` & `resolve_active_ui_bundle`**：`apps/desktop` 已有原子私密写入与活动 UI bundle 路径解析，直接复用。
- **`classify_im_origin` & `normalize_release_base_url`**：`apps/desktop/src/updater/release.rs` 已封装严格的私网/回环 URL 规范化与无凭据/无 query 校验，直接复用做同源比对与 origin 替换。
- **`crewden-desktop --headless-host --isolated-root <dir> --dev-repo-root <repo>`**：`apps/desktop/src/lib.rs:770-795` 已提供真实无头隔离桌面宿主，端到端旅程验证与录屏直接挂载该真实 Rust 宿主 + 真实构建前端 + 真实隔离 `apps/node`。

### 相关历史

- `feat-985-lan-address-update`：引入 `lan.rs` 换址、`hold_idle` 与 `desktop-lan.tsx` 成员换址面板。
- `bugfix-1123-release-live-partitions`：抽出 `createChangeGate` 并修复多分区中断后释放在线分区。
- `feat-799-desktop-hardening-private-deploy` / `feat-821-desktop-seamless-updates` / `feat-835-private-desktop-release`：确立 `desktop-defaults.json` + `.nano-release.json` 私有发布源白名单与 `loadTrustedReleaseOptions`。

## 架构总览

```mermaid
flowchart TB
    subgraph SubA["子问题 A：换址门控与强制停止兜底"]
        UI1["desktop-lan.tsx\n按 error.code 双语提示 + 二次确认强制停止"]
        LanRs["apps/desktop/src/lan.rs\nSupervise(managed_online) + hold_idle -> HoldError / force"]
        Bridge["apps/node/src/local-bridge.ts\nlocal.lan.hold -> node_busy / node_updating / foreign_owner"]
        Gate["apps/node/src/change-gate.ts\n& runtime-partitions.ts & relay-session.ts\nallowUnavailablePartitions=true + recoverAfterReady 挂起恢复"]
        UI1 -->|"verify + commit(force?)"| LanRs
        LanRs -->|"force=false"| Bridge
        Bridge --> Gate
        LanRs -->|"force=true (已验 managed_online)"| Stop["local-admin lifecycle stop -> apply -> start"]
    end

    subgraph SubB["子问题 B：同源私有发布源持久迁移"]
        LanApply["lan.rs apply() 成功提交\n(lan_im_id 已验 + 私网 origin)"]
        Overrides["<desktop_home>/trusted-release-overrides.json\n(保留跳链；不受 seed 启动覆盖；官方覆盖安装时清除)"]
        DesktopUpd["apps/desktop/src/updater/release.rs\nload_trusted_release_config &\nparse_desktop_release_manifest_detailed"]
        NodeRel["apps/node/src/release.ts\nloadTrustedReleaseOptions"]
        UI2["desktop-update-presentation.tsx\n区分 release_source_untrusted vs manifest_verification_failed"]
        LanApply -->|"仅当原 trusted origin == old_origin\n且 allow_private_http=true"| Overrides
        Overrides --> DesktopUpd
        Overrides --> NodeRel
        DesktopUpd --> UI2
    end
```

## 关键决策

### 1. **在 `createChangeGate` / `RuntimePartitions` 为局域网换址引入 `allowUnavailablePartitions: true`，并把 `relay-session.ts` 持锁期的启动挂接到 `recoverAfterReady` 形成恢复闭环**
- **理由**：
  - `NodeUpdater` 调用 `prepareChange(operationId)` 保持默认 `allowUnavailablePartitions = false`（任一分区离线仍返回 `false`，不破坏既有回归测试）。
  - 局域网换址调用 `prepareChange(operationId, { allowUnavailablePartitions: true })`：检查 `!options.busy()`，向存活分区转发纯 `{ operationId }`（不透传内部选项至子进程），跳过 `dormant`/失联分区，立起 `holding` 屏障并暂停事件源。
  - 在 `relay-session.ts` 的 `recover()` 中，若 `!initialized && options.updating()`，**立即通过 `options.recoverAfterReady('relay-registration-boot', String(generation), current, () => recover())` 挂起并返回**，绝不提前把 `initialized` 设为 `true` 或上报 `lifecycle.connected(true)`。一旦换址（如 `verify_legacy_session` 失败）或更新取消并触发 `resumeChange() -> recovery.resume()`，挂起的 `recover()` 会立即被唤醒完成 `runtime.start()` 与注册初始化，消除任何半启动或永久卡死窗口。
- **拒绝备选**：直接跳过 `prepareChange`（会误杀存活分区的本地长回合与事件源）；或在 `relay-session.ts` 简单跳过 `runtime.start()` 继续执行（导致 `initialized = true` 但全分区 dormant）。

### 2. **强制换址确认后由前端重新 `verify` 再提交 `commit(..., force: true)`，且宿主端 `force: true` 仍严格受 `Supervise` `managed_online` 归属守卫约束**
- **理由**：
  - 复用既有 20 秒一次性 `Ticket` 防重放设计，避免用户停留思考超 20 秒后点击确认报“连接已改变”。
  - `lan.rs` 的 `relocate` 在 `managed` 路径下始终先执行 `run(&old, None)`（`Supervise`）：只有 `ownership == "managed_online"` 才允许执行 `stop`；`foreign_owner` 或未知状态在 `force: true` 下也一律拒绝并返回非强停错误，绝不越权停他人节点。
  - 前端依据 `DesktopApiError.code` 使用 `useText()` 渲染中英文一致的提示文案（不直接硬拼接后端中文 `detail` 导致英文界面混杂）。

### 3. **使用独立 `<desktop_home>/trusted-release-overrides.json` 保留链式同源迁移记录，并在双端读取时强制基础安装信任锚点校验**
- **理由**：
  - 避开 `sync_seed_desktop_defaults` 启动覆写 `<desktop_home>/desktop-defaults.json` 与热更新切换 `version_root` 导致 `.nano-release.json` 失效的问题；当官方安装包覆盖安装（`!defaults_src.is_file()`）时，由 `sync_seed_desktop_defaults` 同步删除 `trusted-release-overrides.json`。
  - 写入端由 `lan.rs` 通过 `resolve_active_ui_bundle`（同时覆盖纯聊天未绑定节点与已绑定节点）读取当前有效基础信任，按 `(from_base_url, to_base_url)` 去重追加保留完整跳链（如 `IP1 -> IP2` 与 `IP2 -> IP3` 共存），确保连续两次换址后尚未升级的 `v2` 节点重启时 `loadNodeRelease()` 仍能校验其来自 `IP2` 的 `.release-manifest.json`。
  - 读取端（Desktop `updater/release.rs` 与 Node `apps/node/src/release.ts`）仅当安装自身的基础配置（`.nano-release.json` 或 `desktop-defaults.json`）已启用 `allow_private_http_release_base === true` 且具备基础 `trusted_release_base_url` 时，才按基础信任源做有向可达链式展开（要求同路径段、目标为合法私网/回环 HTTP），彻底阻断官方包、独立发布机或他人局域网团队的越权提权。

### 4. **`parse_desktop_release_manifest_detailed` 按“语法预解析 → 全字段与链接完整性校验 → 信任策略与白名单核验”三步分流错误**
- **理由**：
  1. **语法与基础安全预解析**：若存在非空 `release_base_url`，先校验其为字符串、合法 URL、无 userinfo/query/fragment，且 origin 属于 `https`、`loopback_http` 或 `private_http`（公网明文 HTTP 或语法非法直接返回 `Err(ManifestVerifyError::InvalidManifest)`），记录其归一化 `candidate` 及 `security` 分类（此时暂不因 `allow_private_http == false` 提前报 `InvalidManifest`）。
  2. **全字段与链接完整性校验**：校验 `version`、`sha256`、`source_commit`、`node_major`、`pnpm_version`、`updater_protocol`、`data_epoch`、`shell_protocol`、`size`、`release_notes`、`package`、`platform`、`macos_distribution`，并以步骤 1 得到的 `candidate`（或缺省官方 GitHub 前缀）校验 `download_url == base + expected_pkg` 以及 `installer.{download_url, sha256, size}` 全部合法——任一项失败均返回 `Err(ManifestVerifyError::InvalidManifest)`。
  3. **信任策略与白名单核验**：仅当存在 `release_base_url` 时，检查（a）若 `security == PrivateHttp` 则必须 `trusted.allow_private_http == true`，且（b）`candidate` 必须匹配 `trusted.trusted_bases` 中至少一个规范化前缀（精确匹配或 `<t><tag>/`）。仅此步不通过时返回 `Err(ManifestVerifyError::UntrustedReleaseSource)`。
- **收益**：官方包收到结构完好的私网私有清单准确报 `release_source_untrusted`；而来自未信任源但本身缺字段/URL 错拼的损坏清单准确报 `manifest_verification_failed`。

### 5. **换址面板二次确认复用既有 `lan-panel` 样式内联呈现，无需新建原型**
- **理由**：仅在 `desktop-lan.tsx` 既有错误提示位置下方增加内联二次确认区块与「强制停止并更新地址」按钮，沿用既有 `lan-panel` / `lan-actions` 视觉样式，无新页面布局设计决定。

## 接口与数据流

### 1. `local.lan.hold` → `lan.rs` `HoldError` → HTTP 错误与前端映射表

| Node `local.lan.hold` 结果 | `lan.rs` `HoldError` | HTTP 状态与 `{ code, detail }` | 前端 `desktop-lan.tsx` 表现 |
|---|---|---|---|
| `{ ok: true }` | `Ok(hold)` | 正常继续 `stop → apply → start`（`200`） | 一次完成换址 |
| `{ ok: false, code: "node_busy" \| "node_updating" }` | `HoldError::Busy` | `409` `{ code: "lan_move_node_busy", detail: "..." }` | 按 `code` 双语提示「本机设备正在运行任务或更新」，显示二次确认「强制停止并更新地址」按钮 |
| 连接失败 / 5s 超时 / EOF / 非法帧 | `HoldError::Unresponsive` | `409` `{ code: "lan_move_node_unresponsive", detail: "..." }` | 按 `code` 双语提示「本机设备暂时无响应，无法确认是否空闲」，显示二次确认「强制停止并更新地址」按钮 |
| `{ ok: false, code: "foreign_owner" }` | `HoldError::ForeignOwner` | `403` `{ code: "lan_move_foreign_owner", detail: "..." }` | 按 `code` 双语提示归属不符，**不展示**强制停止按钮 |

### 2. `POST /desktop/v1/lan/commit` 扩展

- 请求体（`packages/product-contracts/src/desktop-http.ts`）：`{ storage_key: string; ticket: string; force?: boolean }`（`force` 默认 `false`，完全向后兼容）。

### 3. `<desktop_home>/trusted-release-overrides.json` 格式

```json
{
  "entries": [
    {
      "from_base_url": "http://192.168.1.10:8000/downloads/",
      "to_base_url": "http://192.168.1.20:8000/downloads/",
      "lan_im_id": "0fe46f56-5215-4bd1-93a8-f24cbfd985d1",
      "updated_at": 1798270000
    }
  ]
}
```

### 4. `updaterErrorCode` 扩展（`packages/product-contracts/src/desktop-local.ts`）

- 新增枚举值：`'release_source_untrusted'`。
- 前端本地化文案（`desktop-update-presentation.tsx`）：
  - `release_source_untrusted`：中文「当前更新来源未被本机信任。若内网团队刚变更私有发布地址，请核对安装来源或重新覆盖安装对应私有安装包。」/ 英文对应文案。
  - `manifest_verification_failed`：中文「服务端发布的更新清单无效或损坏，请让 IM 管理员核对发布清单。」/ 英文对应文案。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 纯浏览器 Web 端无本机受管节点、`local.lan.hold` 与 Desktop 热更新信任源机制 |
| `Desktop (macOS)` | `native-sync` | Rust 宿主（`lan.rs`、`updater/release.rs`、`updater.rs`、`assets.rs`、`paths.rs`）+ 前端（`desktop-lan.tsx`、`desktop-update-presentation.tsx`）同步修改；通过 Rust 单测、前端组件测试与真实编译隔离 `crewden-desktop --headless-host` + 真实前端 + 真实隔离 `apps/node` 端到端旅程验证 |
| `Desktop (Windows)` | `native-sync` | 共享全部 Rust 宿主与前端逻辑（`paths.rs`、`lan.rs`、`updater/release.rs` 与 Node 侧 `release.ts` 路径跨平台兼容）；由 Rust/TS 跨平台单测与 CI Windows 构检覆盖 |
| `iOS` | `platform-exempt` | iOS 无本机受管节点，也不使用 Desktop 热更新发布源白名单（iOS 换址走 App 独立连接配置） |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 同步修复 `change-gate.ts`、`runtime-partitions.ts`、`local-node-service.ts`、`local-bridge.ts`、`relay-session.ts`、`main.ts`、`bootstrap.ts` 与 `release.ts`；通过 Vitest 单元测试与真实隔离 Node 联调旅程覆盖 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Desktop + Node 换址与更新信任闭环 | 1) Node 侧在未启动（全 dormant）、分区失联降级、升级前无 `lan_im_id` 三种空载场景下是否均能成功拿到 hold，同时保持 `NodeUpdater` 既有离线拒单、真忙拦截与取消后 `relay-session` 恢复闭环；2) 真实 Desktop Rust 宿主是否正确区分 `lan_move_node_busy` / `lan_move_node_unresponsive` / `lan_move_foreign_owner`，且 `force: true` 严格守住 `managed_online` 归属并完成停机换址；3) 同源私有发布源在换址（含连续两次换址 `IP1→IP2→IP3`）与重启后在 Desktop 与 Node 双侧均生效，官方包与独立发布机绝不被提权；4) `parse_desktop_release_manifest_detailed` 与前端是否准确区分 `release_source_untrusted` 与 `manifest_verification_failed`；5) 真实隔离 `crewden-desktop --headless-host` + 真实前端 + 真实隔离 `apps/node` 端到端旅程中，空载断网直通、遇忙/无响应二次确认强停、以及同源换址后更新校验恢复与双文案区分是否全部闭环；6) 最终 delta-spec 是否与实现一致 | `change-code-review`（含 `corrected-delta`）+ `product-journey-review`（交付审查同组共享冻结提交与真实隔离无头宿主运行现场） | 审阅冻结提交 diff；复跑 `pnpm run check:client-contracts`、`pnpm run inventory:contracts`、`pnpm run typecheck`、`pnpm --filter @nano/node test`、`CARGO_TARGET_DIR=/Users/czj/Repos/nano-multiagent/apps/desktop/target cargo test --manifest-path apps/desktop/Cargo.toml --lib -- lan:: updater:: local_node::`、`npm --prefix src/IM/frontend run test -- src/desktop/desktop-lan.test.tsx src/desktop/desktop-update-entry-points.test.tsx`；并在真实编译隔离 `crewden-desktop --headless-host --isolated-root <tmp> --dev-repo-root <worktree>` + 真实构建 `src/IM/frontend/dist` + 真实 `apps/node` 进程（配最小隔离 HTTP IM/清单端点）的真实 Chromium 现场完成全链路验证与录屏 |

**关键旅程录屏**: 需要录制。录制场景：在真实编译的隔离 `crewden-desktop --headless-host` + 真实构建前端 `src/IM/frontend/dist` + 真实隔离 `apps/node` 现场（`1440×900` 桌面视口，Chromium），录制：① 成员在「更新连接地址」遇到受管节点忙/无响应时清晰展示原因与「强制停止并更新地址」二次确认 → 取消保态 → 点击确认完成强制换址；② 同源私有发布源换址后检查更新恢复正常（以及未信任源与损坏清单区分提示）的真实端到端旅程（录屏保存至 `~/.cache/nano-evidence/journeys/bugfix-1174-lan-relocate-hold-and-release-trust/`，不提交入仓库）。

## 契约层增量 (delta-spec)

- Desktop 局域网换址与更新校验提示：[specs/im/desktop-client.md](specs/im/desktop-client.md)（锚定 `docs/specs/im/desktop-client.md` 中既有 `Requirement: Desktop 客户端保持系统登录自启、菜单栏或系统托盘常驻与受管更新` 与 `Requirement: Desktop 内网团队换址后由管理员通知、成员手动恢复`，保留全部既有适用 Scenario）。
- 其他包（`im-server`、`personal-assistant`、`channels`、`node`）：`no spec delta`（`node` 侧修改属于兑现既有局域网换址与私有发布源消费保证的内部修复）。

## Milestone 规划

| ID | 依赖 | 并行组 | 文件范围 | `[reviewer]` 退出标准 | `[worker]` 退出标准 |
|---|---|---|---|---|---|
| `M1-lan-relocate-hold-and-release-trust` | 无 | A | `apps/node/src/{bootstrap.ts,runtime-partitions.ts,change-gate.ts,relay-session.ts,local-node-service.ts,local-bridge.ts,main.ts,release.ts}`, `packages/product-contracts/src/{desktop-http.ts,desktop-local.ts}`, `apps/desktop/src/{generated_desktop_http.rs,lan.rs,config/paths.rs,local_node/assets.rs,updater/release.rs,updater.rs}`, `src/IM/frontend/src/desktop/{desktop-api.ts,desktop-lan.tsx,desktop-update-presentation.tsx}`, 及对应测试文件 | 1) Node 在旧地址不可达启动（全 dormant）、部分分区降级无任务、升级前无 `lan_im_id` 三种空载场景下 `local.lan.hold` 均成功；真忙/更新中返回 `node_busy`/`node_updating`；换址取消释放屏障后 `relay-session` 正常恢复启动；常规 `NodeUpdater` `prepareChange` 仍对离线分区返回 `false`；2) 真实 Desktop 宿主与前端明确区分 `lan_move_node_busy` / `lan_move_node_unresponsive`（双语展示）并提供二次确认「强制停止并更新地址」，取消不打断任务，确认后强停完成换址，`foreign_owner` 绝不被强停；3) 同源私有发布源换址（含连续两次换址 `IP1→IP2→IP3`）且重启后，Desktop（含未绑定节点纯聊天用户）与 Node 均信任新地址且保留历史跳校验，官方包与独立发布机绝不被提权；4) 未信任源报 `release_source_untrusted`、格式/URL 拼接损坏报 `manifest_verification_failed`，界面文案准确区分 | 1) `pnpm run check:client-contracts`、`pnpm run inventory:contracts`、`pnpm run typecheck` 全绿；2) `pnpm --filter @nano/node test`（含 dormant/degraded/legacy hold、`relay-session` 取消恢复闭环、不透传 `allowUnavailablePartitions` 及 `trusted-release-overrides.json` 链式读取/防提权单测）全绿；3) `CARGO_TARGET_DIR=/Users/czj/Repos/nano-multiagent/apps/desktop/target cargo test --manifest-path apps/desktop/Cargo.toml --lib -- lan:: updater:: local_node::`（含 `HoldError` 全分支、`force: true` 含 `foreign_owner` 守卫、同源迁移/连续换址/重启持久化/官方包清理与 `parse_desktop_release_manifest_detailed` 三步分流单测）全绿；4) `npm --prefix src/IM/frontend run test -- src/desktop/desktop-lan.test.tsx src/desktop/desktop-update-entry-points.test.tsx` 与全量 `npm --prefix src/IM/frontend run test` 全绿；5) 真实隔离 `crewden-desktop --headless-host` + 真实构建前端 + 真实隔离 `apps/node` Chromium 端到端旅程验证与录屏完成并留存原始证据 |

## 风险与回退

- **风险 1**：`trusted-release-overrides.json` 若被错误写入或在官方包覆盖安装后残留，可能放宽发布源信任。
  - **缓解**：写入端严格限定 `allow_private_http && old_origin_matched && lan_im_id_verified`；读取端（Desktop 与 Node）再次核验基础安装本身具备 `allow_private_http_release_base === true` 且基础信任源链式匹配；官方包覆盖安装时 `sync_seed_desktop_defaults` 同步清除该文件。
- **风险 2**：若 `bugfix-1175`（CI 壳协议指纹门禁）合入在先，本 PR 合并前须在 `change-merge` 同步时按新门禁确认 `desktop-http.ts` / `desktop-local.ts` 变更（`lanCommit` 的 `force?` 与 `updaterErrorCode` 的 `release_source_untrusted` 均向后兼容）。
  - **缓解**：本 PR 基于最新 `origin/develop` 独立交付，字段设计保持向后兼容，合并顺序清晰。
- **回退方案**：直接回退本 PR 提交即可；新增 `trusted-release-overrides.json` 被旧版代码自然忽略，无破坏性数据迁移。

## 一次性部署迁移

无。

## Runbook for Reviewer

### 1. 单元测试、Rust 测试与契约校验

在 worktree 根目录（`/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-1174-lan-relocate-hold-and-release-trust`）执行：

```bash
pnpm run check:client-contracts
pnpm run inventory:contracts
pnpm run typecheck
pnpm --filter @nano/node test
CARGO_TARGET_DIR=/Users/czj/Repos/nano-multiagent/apps/desktop/target cargo test --manifest-path apps/desktop/Cargo.toml --lib -- lan:: updater:: local_node::
npm --prefix src/IM/frontend run test -- src/desktop/desktop-lan.test.tsx src/desktop/desktop-update-entry-points.test.tsx
```

### 2. 真实编译隔离 Desktop 宿主 + 真实前端 + 真实隔离 Node 跨组件旅程现场

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 HTTP 测试 IM / 私有发布清单端 | `kill <im_stub_pid>` | `node <artifact_dir>/scratch/bugfix-1174-journey/im-origin-server.mjs`（动态绑定两个本地私网/回环端口模拟旧地址死机与新地址 `/im/v1/lan/identity` + `/install/manifest.desktop-darwin-arm64.json`） | `curl -fsS http://127.0.0.1:<new_port>/im/v1/lan/identity` 返回预期 `lan_im_id` |
| 真实隔离 `apps/node` 本地节点进程 | `kill <node_pid>`（或 `local-admin lifecycle stop`） | 使用隔离 `config.yaml` 启动真实 `node apps/node/lib/main.js --config <iso>/nano/.../config.yaml`（验证旧地址不可达空载直通 hold，及任务忙/阻塞桥触发真实 `lan_move_node_busy` / `lan_move_node_unresponsive`） | 节点写入 `.gateway-state.json` 且本地 Unix Socket bridge 响应 `local.ping` |
| 真实编译 `crewden-desktop --headless-host` | `kill <desktop_host_pid>`；回收时 `rm -rf <iso_root>`（须待全部独立审查者完成观察后再停服清理） | 先 `npm --prefix src/IM/frontend run build` 且 `CARGO_TARGET_DIR=/Users/czj/Repos/nano-multiagent/apps/desktop/target cargo build --manifest-path apps/desktop/Cargo.toml --bin crewden-desktop`，再启动 `crewden-desktop --headless-host --isolated-root <iso_root> --dev-repo-root <worktree>` | 读取 `<iso_root>/desktop/host-state.json` 中的回环端口，`curl -fsS http://127.0.0.1:<host_port>/desktop/v1/context` 返回 `200`；在真实 Chromium（`1440×900`）访问宿主回环入口验证换址直通、遇忙/无响应二次确认强停、同源私有发布源换址后更新检查恢复及 `release_source_untrusted` vs `manifest_verification_failed` 提示 |
