# bugfix-1241-solo-pairing-and-docker-export-resilience

Platform-Parity-Exempt: 仅修复 Desktop Solo 远程访问、Docker 迁移导出弹窗与第二台电脑配对绑定恢复流程，不涉及 iOS 原生协议或共享聊天契约变更

## 问题现象与根因

本次 Bugfix lite 合并修复审计项 **R3-14**、**R3-15**、**R3-16**：

1. **R3-14（Docker 迁移包导出弹窗被轮询重置 & 允许并发重叠导出）**：
   - `src/IM/frontend/src/features/settings/remote-access/solo-docker-export-dialog.tsx` 的初始化 `useEffect` 依赖 `[open, prefilledUsername, prefilledPublicUrl, reset]`，导致 `remote-access-page.tsx` 每 15 秒轮询 `networkQuery` 更新 `prefilledPublicUrl` 时，直接清空正在输入的密码、访问地址，甚至重置 `exporting` / `result`，诱发重复提交。
   - `handleExport` 缺少请求代际号（`exportRunIdRef`）和弹窗开关守卫（`isOpenRef`），旧导出迟到完成时会覆盖新导出结果。
   - `apps/desktop/src/host_server/solo_export.rs` 缺少单飞锁，并发导出请求会同时拉起多个 `export-migration` 进程访问同一 SQLite 数据库。
   - `apps/im-server/src/docker-migration-export.ts` 仅在 `existsSync(archivePath)` 为真时追加随机后缀，同一秒内并发导出存在 TOCTOU 撞名覆盖或 `EEXIST` 风险。

2. **R3-15（第二台电脑配对重试重放一次性配对码触发 409 & `AccountAvatarDirectory` 重挂载陷阱）**：
   - `src/IM/frontend/src/features/auth/pair-redeem-page.tsx` 将 Phase 1（`redeemPairingCode` 消费一次性配对码并 `setSession`）与 Phase 2（`connectDesktopLocalNode` 绑定本机节点）耦合在同一个 `executeRedeem` 中；节点绑定失败后点击重试会再次请求 `POST /im/v1/auth/pair-redeem`，命中 `409 pairing_code_consumed`。
   - `src/IM/frontend/src/app/providers.tsx` 中 `<AvatarIdentities key={user?.id ?? ""}>` 包裹路由树；`setSession(session, true)` 变更 `user.id` 会立即卸载并重挂载 `PairRedeemPage`。由于页面未像 `oauth-complete-page.tsx` 一样先从 URL 剥离 `#code=` / `?code=`，且无跨挂载流状态，重挂载后 `autoTriggeredRef` 归零并立刻发起第二次 `pair-redeem` 触发 409。

3. **R3-16（远程访问配对二维码/链接在 Wi-Fi IP 变更或 10 分钟过期后仍可复制）**：
   - `src/IM/frontend/src/features/settings/remote-access/remote-access-page.tsx` 仅在 `networkMutation.onSuccess` 中清空 `activePairing`，15 秒 `networkQuery` 轮询检测到局域网 IP 变化时未令旧配对失效。
   - 页面从未读取服务端返回的 `activePairing.expires_at`（600 秒 TTL），仅静态展示「10 分钟有效」，过期或系统休眠唤醒后仍可展示二维码并复制失效链接。

## 根治方案

1. **R3-14**：
   - `solo-docker-export-dialog.tsx`：仅在 `open: false -> true` 边沿（`wasOpenRef`）快照并重置表单；通过 `usernameTouchedRef` / `publicUrlTouchedRef` 仅在字段未修改、为空且未处于导出/结果态时允许晚到的初始预填，绝不清空密码、`exporting`、`error` 或 `result`；增加 `exportRunIdRef` 与 `isOpenRef` 忽略过期或关闭后的导出回调。
   - `apps/desktop/src/host_server.rs` 与 `apps/desktop/src/host_server/solo_export.rs`：在 `HostSharedState` 增加 `solo_export_active: Arc<AtomicBool>`，在 `handle_solo_docker_export` 通过 RAII `SoloExportGuard` 实现单飞互斥（移入 `spawn_blocking` 内持有至子进程结束），并发请求直接返回 `409 Conflict`（`code: "solo_export_in_progress"`）。
   - `apps/im-server/src/docker-migration-export.ts`：归档文件名始终附带 4 字节 CSPRNG 十六进制后缀（并在碰撞时最多重试 8 次），消除同秒 TOCTOU 冲突。

2. **R3-15**：
   - `pair-redeem-page.tsx`：拆分 Phase 1（配对码兑换）与 Phase 2（本机节点绑定）；兑换前立即通过 `window.history.replaceState` 与 `navigate(..., { replace: true })` 剥离 URL 中的 `#code=` / `?code=`。
   - 引入按服务端 origin 隔离且监听 `useAuthStore` 登出/切号自动清理的模块级配对状态（`useSyncExternalStore`），并在 `setSession` 之前将状态推进至 `binding_node` / `done` 并写入 `userId`，确保 `<AccountAvatarDirectory key={user?.id}>` 重挂载及 `lan_im_id` 升级 `storageKey` 后无缝衔接 Phase 2，绝不重复提交 `pair-redeem`。
   - 节点绑定失败进入专用 `bind_failed` 恢复界面，明确告知账号已免密登录成功并展示失败原因，提供主按钮「重试连接本机节点」（仅调用 `connectDesktopLocalNode()`）与次按钮「先进入聊天」（跳转 `/chat`）。

3. **R3-16**：
   - `remote-access-page.tsx`：在 `activePairing` 存在期间启用 1 秒定时器与 `visibilitychange` 监听实时刷新 `nowSec`，动态展示 `MM:SS` 倒计时。
   - 计算 `isPairingOriginStale = activePairing.share_origin !== activeShareOrigin` 与 `isPairingExpired = nowSec >= activePairing.expires_at`；失效后隐藏二维码与所有复制按钮，展示区分「访问地址变更」与「10 分钟有效期已到」的失效提示，并提供一键「重新生成配对码」（复用原 `activePairing.kind`）。
   - 在全部配对复制入口（链接、配对码、CLI 命令、桌面链接）中同步校验 `Date.now() < activePairing.expires_at * 1000 && activePairing.share_origin === activeShareOrigin`，阻断休眠唤醒或倒计时边界时的过期复制。

## 变更文件

- `src/IM/frontend/src/features/settings/remote-access/solo-docker-export-dialog.tsx`
- `src/IM/frontend/src/features/settings/remote-access/__tests__/solo-docker-export-dialog.test.tsx`
- `apps/desktop/src/host_server.rs`
- `apps/desktop/src/host_server/solo_export.rs`
- `apps/desktop/src/host_server/tests/mod.rs`
- `apps/desktop/src/host_server/tests/solo_export.rs`
- `apps/im-server/src/docker-migration-export.ts`
- `apps/im-server/tests/docker-migration-export.test.ts`
- `src/IM/frontend/src/features/auth/pair-redeem-page.tsx`
- `src/IM/frontend/src/features/auth/__tests__/pair-redeem-page.test.tsx`
- `src/IM/frontend/src/features/settings/remote-access/remote-access-page.tsx`
- `src/IM/frontend/src/features/settings/remote-access/__tests__/remote-access-pairing-resilience.test.tsx`
