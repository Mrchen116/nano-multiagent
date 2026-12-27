# bugfix-1085: 桌面端本地静态资源服务补充有界内存字节缓存与 Vite 哈希资源不可变缓存策略

## Relations

- Related: bugfix-1072-desktop-gc-logs-timeouts-and-host-hygiene

Platform-Parity-Exempt: 本单仅修改 Desktop 本地回环静态资源服务（`apps/desktop/src/host_server.rs`）的内存字节缓存与 `Cache-Control` 响应头，不涉及共享契约、IM 服务端、Web 前端或原生 iOS 客户端行为变更。

## 原始报告

按项目 AGENTS.md 的默认开发流程（`change-workflow`，基于 `origin/develop` 建独立 git worktree 与 Bugfix lite change unit，走完实现、测试、审查并提 PR 到 `develop`，PR 正文按 `.github/pull_request_template.md` 用中文撰写），为桌面端本地静态资源服务补充有界内存字节缓存与针对 Vite 内容哈希资源的合理缓存策略（问题 #9）。

### 已直接核实的根因（commit `9088db43e`）
- `apps/desktop/src/host_server.rs:7071-7241`：虽然已使用 `spawn_blocking` 与 `resolve_cached_ui_bundle`（路径解析缓存），但每次请求 `/assets/*`、`/trajectory/*`、`artifact-sandbox.html`、`index.html` 仍执行 `fs::read`（Windows Defender 实时扫描会放大延迟），且对全部静态资源（包括 `dist/assets/` 下全部带 Vite 内容哈希的 1,600+ 个文件）一律返回 `Cache-Control: no-store`。
- 必须守住的安全/升级约束：
  - 桌面端复用固定回环端口 `127.0.0.1:<port>`，升级/切换 bundle 时绝不能让无哈希文件（`index.html`、`artifact-sandbox.html`、`/trajectory/index.html` 及无哈希测试路径如 `/assets/account-entry.js`、`/assets/app.js`）被 WebView2 启发式脏缓存；
  - 既有单测 `host_server.rs:9175-9189` 与 `:13827-13858` 验证了无哈希资源及 bundle 替换后的新鲜度语义，不可削弱防脏缓存保障。

## 现象 / 复现

- Desktop 每次加载或刷新页面、打开 `/trajectory/*` 或 `artifact-sandbox.html` iframe 时，即使目标 bundle 未发生变化，本地静态资源处理器仍对每个 `/assets/*`、`/trajectory/*`、`artifact-sandbox.html`、`index.html` 重复调用 `fs::read`；在 Windows 上会被 Defender 实时扫描进一步放大延迟。
- 所有静态资源响应（包括 `src/IM/frontend/dist/assets/` 下全部 1,643 个带 Vite 8 位内容哈希的不可变 chunk 与字体，以及 `packages/dsh-trajectory-viewer/dist/` 顶层 294 个内容哈希产物）均返回 `Cache-Control: no-store`，导致冷启动、reload 与反复打开 iframe 时重复拉取不可变资源。

## 根因

1. `apps/desktop/src/host_server.rs` 中 `HostSharedState` 仅缓存了 `ActiveBundlePaths` 路径解析结果（`ui_bundle_cache`），`resolve_and_read_static_or_spa_blocking` 没有有界内存字节缓存，每次请求都重新从磁盘读取文件字节。
2. `handle_static_or_spa` 对 `TrajectoryFile`、`StaticAsset` 和 `SpaIndex` 无差别写入 `cache-control: no-store`，未区分非 dev 模式下带内容哈希的不可变静态产物与无哈希入口/HTML 资源。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 有界内存字节缓存（32 MiB 总上限、4 MiB 单文件上限、4096 条目上限、LRU 淘汰、原始 `index.html` 模板缓存后动态注入 boot script、bundle 切换与 `invalidate_cached_ui_bundle` 自动清理、dev/source 模式 mtime/len/inode 校验）与 `Cache-Control` 分级策略（无哈希入口与 HTML、dev 模式产物严格 `no-store`，打包态内容哈希产物返回 `public, max-age=31536000, immutable`，保留 `reconcile_webview_ui_cache` 兜底）是否正确、无死锁、无脏缓存回归 | change-code-review | `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- host_server::tests::`（42/42 通过，含新增 4 项单测与既有防脏缓存单测）、`git diff --check`、仓库文档与 unit 归档检查 |

**关键旅程录屏**: 不录：纯 Desktop 本地回环静态资源服务缓存与响应头修复，由 Rust 单元测试与集成测试完整覆盖。

## 修复

1. **有界内存字节缓存（`apps/desktop/src/host_server.rs`）**：
   - 新增 `StaticAssetByteCache`，按 `(StaticAssetBundleKey { ui_frontend, ui_trajectory, version, sha256 }, scope, canonical_rel_key)` 索引，缓存值使用 `axum::body::Bytes`（命中零拷贝、零 `fs::read`）；默认总上限 `32 MiB`、单文件上限 `4 MiB`、最大条目数 `4096`，按 LRU 淘汰，超过单文件上限的文件跳过缓存并清理同键旧值，缺失路由与非法路径不写入负缓存。
   - 保持严格锁序（`ui_bundle_cache` -> `static_asset_cache`）：在 `resolve_cached_ui_bundle` 切换 bundle 或 `invalidate_cached_ui_bundle` 失效时，若旧 `bundle_key` 不再被其他 origin 引用，立即清理其全部缓存字节；`index.html` 经 `read_spa_index_utf8_cached` 仅缓存原始 UTF-8 模板字节，每次请求仍动态执行 `inject_desktop_boot_script` 与 `remember_served_ui`。
   - 对 `dev/source` 模式（`bundle.version == "source" && bundle.sha256.is_none()`）按读取前后 `file_meta_signature`（mtime/len/inode）校验新鲜度，mtime 缺失或读期间变更时跳过缓存，确保开发热编立即可见。
   - 快速命中路径增加 `!ends_with('/')` 与 `rel.extension().is_some()` 守卫，保证尾斜杠路径与冷缓存一致（不绕过 `is_file()`），且无扩展名 SPA 路由不污染 `misses` 计数；冷未命中直接通过 `read_and_cache_static_file` 读取并入缓存，消除双倍锁与双计 miss。
2. **分级 `Cache-Control` 响应头策略（`apps/desktop/src/host_server.rs`）**：
   - `index.html`、`artifact-sandbox.html`、`/trajectory/index.html`、`/trajectory/{boot.js,boot.css,manifest.json,plugins/*}`、无哈希文件（含 `/assets/account-entry.js`、`/assets/app.js` 等）以及全部 `dev/source` 模式产物严格保持 `Cache-Control: no-store`。
   - 打包态（非 `dev/source`）下，仅对前端 `/assets/<name>-<8位base64url哈希>.<ext>` 与 `/trajectory/` 顶层 `<name>-<8位base64url哈希>.<ext>`（白名单扩展名、精确 8 位哈希且含至少 1 位 ASCII 大写或数字，兼容 Vite/esbuild 哈希内的 `-`）返回 `Cache-Control: public, max-age=31536000, immutable`；保留既有 `reconcile_webview_ui_cache` 升级清缓存兜底。
   - 完整保留 `apps/desktop/src/host_server.rs` 中既有 `serves_no_store_on_frontend_static_assets_and_differentiates_seed_error_guidance` 与 `static_handler_caches_bundle_invalidates_on_pointer_change_and_stops_failed_splash_poll` 单测。
3. **新增 Rust 单测覆盖**：
   - `static_asset_byte_cache_hits_evicts_lru_and_skips_oversized_entries`（LRU 字节淘汰、条目数上限淘汰、超大文件跳过、覆盖写与超大覆盖更新 `total_bytes`、按 bundle 精确清理）；
   - `static_vite_content_hashed_cache_control_distinguishes_hashed_and_entry_assets`（真实 Vite/esbuild 哈希样本、`dev/source` 强制 `no-store`、无哈希与非 8 位样本均保持 `no-store`）；
   - `static_handler_serves_from_byte_cache_sets_immutable_for_hashed_assets_and_invalidates_cleanly`（删除磁盘文件后二次请求仍从内存返回且 `misses == 1`、`hits` 递增；`index.html` 原始模板缓存后 `contextEpoch` 动态更新；`artifact-sandbox.html` 与安全响应头、`/trajectory/index.html` 与缺失路由不污染缓存、尾斜杠不绕过 `is_file()`；切换 `desktop-ui-active.json` 立即清旧并返新；多 origin 共享 `bundle_key` 保留与最终清理）；
   - `static_handler_dev_source_bundle_stays_no_store_and_refreshes_on_file_change`（dev/source 哈希资源仍 `no-store`，同版本命中缓存，原地重建立即返回新字节）。

## 验证

- `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- static_ seed_preparation_splash serves_no_store`：9/9 通过（0.18s）。
- `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- host_server::tests::`：42/42 通过（24.29s），既有 `serves_no_store_on_frontend_static_assets_and_differentiates_seed_error_guidance` 与 `static_handler_caches_bundle_invalidates_on_pointer_change_and_stops_failed_splash_poll` 均通过。
- `git diff --check`：无空白或格式问题。
- 独立只读代码审查（Round 1 & Round 2）：`Approved`，全部可行动 `low` 建议已修复关闭，无未关闭阻断项。
