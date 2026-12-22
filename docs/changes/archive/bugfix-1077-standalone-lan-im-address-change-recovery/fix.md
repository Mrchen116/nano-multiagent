# bugfix-1077 独立部署局域网 IM 换址恢复全端打通

## Relations

- Related: feat-985-lan-address-update

## 原始报告

- `feat-985` 实现了局域网团队换址提醒与一键手动恢复（「更新连接地址」），但当前仅对 Desktop Solo 本机托管团队（`soloMode=true` + `lan://` 存储键）开放。
- 用户确认决策（Q3 + 多端根因指令）：将 `feat-985` 的局域网 IP 变化恢复能力扩展至**独立部署的局域网 IM 服务（standalone LAN IM server）及其远端 Desktop / Web / iOS 客户端连接**，并对称兼容**升级前已以 `http://<LAN-IP>:<port>` 保存的旧连接**，从服务端身份暴露到各端存储键、节点投影与 UI 入口全链路根因修复，而非仅放开前端 UI 门控。

## 现象 / 复现

1. 独立部署的局域网 IM（非 Solo 模式，`IM_PUBLIC_MODE != 1`、HTTP 监听局域网网卡）在启动与运行期未注册 `GET /im/v1/lan/identity`，且 `setup` / `login` / `register` / `refresh` / `pair-redeem` 均不返回 `lan_im_id`。
2. Desktop 客户端接入独立局域网 IM 时无法绑定 `lan://<lan_im_id>`；`apps/desktop/src/lan.rs` 的 `status`/`verify` 仅接受 `lan://` 键，前端 `LanProvider` 仅在 `solo || key.startsWith("lan://")` 时启用，导致独立局域网团队（尤其是已以 `http://<LAN-IP>:<port>` 保存的存量连接）在 IP 变更失联后看不到「更新连接地址」入口，也无法保留会话、草稿与受管节点。
3. iOS 客户端仅在 `client.session.binding != nil` 时展示「更新连接地址」入口；存量以 `http://<LAN-IP>:<port>` 连接独立局域网 IM 的会话无法在刷新时回填 `lan_im_id`，也无法在旧 IP 失联后原位恢复而不丢失 Keychain 与本地聊天分区。
4. 托管节点 `projectLanBinding` 要求旧 `config.yaml` 已存在匹配的 `lan_im_id`，对存量无 `lan_im_id` 的独立局域网节点配置会直接拒绝投影。

## 根因

1. **IM Server**：`apps/im-server/src/identity-routes.ts` 将 `GET /im/v1/lan/identity` 路由与 `lanIdentity(request)` 生成逻辑硬门控在 `ctx.soloMode && ctx.soloAllowLan` 及 `solo_team_hosting` 表内；`respond()` 也未在 `setup` 与 `refresh` 响应中携带 `lan_im_id`。
2. **Desktop Rust**：`PersistedHostConfig::storage_key()`、`lan::status`/`verify`/`check`/`relocate`、`HostSharedState::im_client`、`network_proxy::sync_verified_lan_direct_hosts` 及 `local_node.rs` 均假设仅 `lan://<uuid>` 存储键拥有局域网身份与可重定位能力，未支持在保留存量 `http://<LAN-IP>:<port>` `storage_key`（避免孤立既有缓存/草稿/节点目录）的前提下回填和校验 `SavedWorkspaceEntry.lan_im_id`，也未对尚未学到编号就已失联的旧内网连接提供安全验证提交路径。
3. **Web / Frontend**：`LanProvider`（`desktop-lan.tsx`）、草稿持久化（`composer-draft-store.ts`、`auth-store.ts`）与切空间保护（`providers.tsx`）仅识别 `lan://` 前缀，未识别存量 `http://<RFC1918>:<port>` 桌面工作区键。
4. **iOS**：`LANBinding.scope` 总是派生 `nano-lan://<digest>`，无法为存量 `http://<LAN-IP>:<port>` 会话保留原 `storageOrigin`；`Session.install` 未在刷新回包回填旧会话；`Session.updateLANAddress`、`MeView` 与 `ChatContinuityTitle` 仅对已存在 `binding` 开放。
5. **Node**：`apps/node/src/bootstrap.ts` 的 `projectLanBinding` 未允许对缺失 `lan_im_id` 的存量桌面受管配置首次回填并锁定编号。

## 多端对齐说明

本次五端同步修复（非豁免）：
- **IM Server**：在非公网、非 HTTPS（含非 `x-forwarded-proto: https`）的独立 IM 上，对规范 RFC1918 IPv4 `Host` 持久化并暴露 `GET /im/v1/lan/identity`（`Cache-Control: no-store`），并在 `setup` / `login` / `register` / `refresh` / `pair-redeem` / `oauth-exchange` 响应中携带 `lan_im_id`；保留 Solo 原有精准 `allowed_origins_json` 门控与公网/HTTPS 404 隔离。
- **Desktop (macOS / Windows)**：支持新接入独立局域网 IM 绑定 `lan://<lan_im_id>`；为存量 `http://<RFC1918>:<port>` 工作区新增 `SavedWorkspaceEntry.lan_im_id` 并在刷新时机会性回填（保持 `storage_key` 与节点目录不变），同时在已失联且未回填时支持先无凭据探测 `lan_im_id`（排除跨团队冲突）再于提交阶段以既有刷新凭据校验目标为同一团队与同一账号（401/错服不清空本地会话），通过后原子更新地址、锁定 `lan_im_id` 并同步网络代理直连与受管节点配置。
- **Web (共享前端)**：`LanProvider`、`composer-draft-store.ts`、`auth-store.ts` 与 `providers.tsx` 统一通过 `isLanStorageKey` / `isPrivateLanOrigin` 覆盖 `lan://` 与存量 `http://<RFC1918>:<port>` 桌面工作区；纯 Web 浏览器、HTTPS 与 loopback 工作区保持关闭，不泄漏入口。
- **iOS**：`LANBinding` 新增可选 `legacyScope` 保持存量会话的 Keychain/ChatPartition/草稿分区不变；`Session.install` 在刷新时回填存量私网会话；`Session.updateLANAddress`、`MeView` 与 `ChatContinuityTitle` 通过 `canUpdateLANAddress` 对存量私网会话开放安全换址恢复（错服 401 抛 `LANIdentityMismatch` 且不清空凭据）。
- **Node (macOS / Windows / Linux)**：`projectLanBinding` 允许为缺失 `lan_im_id` 的存量桌面受管配置首次回填并锁定编号，对已锁定但冲突的编号仍严格 fail-closed。

## 本次审查安排

- 独立只读 `research` subagent 执行 `change-code-review`：逐端核对 `origin/develop...HEAD` 完整 diff、安全边界（公网/HTTPS/非 RFC1918 拒暴露、错服不清空凭据、已锁定编号冲突 fail-closed）、存量连接无数据丢失（`storage_key` / `legacyScope` / 受管节点目录稳定）、五端测试覆盖及 `docs/specs/` 变更一致性。

## 修复

- **IM Server**：`apps/im-server/src/identity-routes.ts` 无条件挂载 `GET /im/v1/lan/identity` 并扩展 `lanIdentity` 支持独立部署非公网 HTTP 服务在规范 RFC1918 `Host` 下读写 `solo_lan_identity`，`respond` 覆盖 `setup` / `login` / `register` / `refresh`；新增 `apps/im-server/tests/standalone-lan-identity.test.ts`。
- **Node**：`apps/node/src/bootstrap.ts` 允许 `projectLanBinding` 首次回填缺失的 `lan_im_id` 并保持冲突 fail-closed；在 `apps/node/tests/desktop-local-admin.test.ts` 补齐存量回填与冲突拒绝单测。
- **Desktop Rust**：`apps/desktop/src/config.rs`、`lan.rs`、`host_server.rs`、`local_node.rs`、`network_proxy/mod.rs`、`notifications.rs`、`system_actions.rs`、`updater.rs`、`usage.rs` 统一支持 `lan://<id>` 与存量 `SavedWorkspaceEntry.lan_im_id` 刷新回填、未回填旧连接安全提交验证、受管节点目录保持与代理直连同步；在 `apps/desktop/src/lan.rs` 补充单测。
- **Web / Frontend**：`src/IM/frontend/src/desktop/lan-address.ts`、`desktop-lan.tsx`、`features/auth/auth-store.ts`、`features/chat/components/composer-draft-store.ts`、`app/providers.tsx` 对称支持 `lan://` 与存量 RFC1918 HTTP 桌面工作区；在 `desktop-lan.test.tsx` 补充回归测试。
- **iOS**：`src/IM/ios/NanoIM/Client/LANBinding.swift`、`Session.swift`、`Features/Me/MeView.swift`、`Features/Chat/ChatContinuityTitle.swift` 对称支持独立局域网 IM 绑定、刷新回填（`legacyScope` 保原分区）及未回填旧会话安全恢复；在 `src/IM/ios/Tests/SessionTests.swift` 补充回归测试。
- **规范同步**：更新 `docs/specs/im/auth-tenancy.md` 与 `docs/specs/im/desktop-client.md` 对应条款。

## 验证

- IM Server & Node：`pnpm --filter @nano/im-server build && pnpm --filter @nano/node... build` 与 `pnpm exec vitest run apps/im-server/tests/standalone-lan-identity.test.ts apps/im-server/tests/solo-access-policy.test.ts apps/im-server/tests/solo-device-pairing.test.ts apps/node/tests/desktop-local-admin.test.ts` 全部通过。
- Desktop Rust：`cargo test --manifest-path apps/desktop/Cargo.toml lan`、`config::tests`、`network_proxy::tests::verified_lan` 全部通过。
- Web / Frontend：`cd src/IM/frontend && npx tsc -b && npx vitest run src/desktop/desktop-lan.test.tsx src/desktop/lan-address.test.ts` 全部通过。
- iOS：`xcodebuild test -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination 'id=1CE31893-672F-495A-B2B5-3ACF39A7A257' -only-testing:NanoIMTests/SessionTests` 全部通过并清理临时 derived data。
- 5 项仓库门禁脚本全部退出码 0。
