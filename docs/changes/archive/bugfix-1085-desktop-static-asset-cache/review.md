# Review: bugfix-1085-desktop-static-asset-cache

- **Verdict**: Approved
- **Reviewed HEAD**: `69fcc64d6c9b00b2b954104dcaa898ea6b9a8349`
- **Reviewer**: Independent Code Reviewer (read-only `research` subagent)

## 审查结果

| 审查维度 | 判断 | 说明 |
|---|---|---|
| 总体结论 | `pass` | Round 1 无 `high`/`medium` 问题，Round 1 的 4 项可行动 `low` 建议均已关闭，Round 2 复审 `Approved` 无新增问题 |
| 需求与根因覆盖 | `aligned` | 有界内存字节缓存（32 MiB / 4 MiB / 4096 / LRU）、原始 `index.html` 模板缓存后动态注入、bundle 切换与失效清理、dev/source 元数据校验与 `no-store`、以及 Vite/esbuild 内容哈希不可变缓存策略全部对齐 |
| 并发与锁序安全 | `pass` | 全部调用路径严格遵循 `ui_bundle_cache` -> `static_asset_cache` 锁序，无死锁；缺失路由与非法路径不写负缓存，非法 UTF-8 `index.html` 命中即剔除 |
| 路径边界与尾斜杠语义 | `pass` | `sanitize_rel_path` 拦截路径穿越；快速命中增加 `!ends_with('/')` 与 `rel.extension().is_some()` 守卫，尾斜杠不绕过 `is_file()`，无扩展名 SPA 路由不污染 `misses` 计数，冷未命中复用 `read_and_cache_static_file` 消除双计 miss |
| `Cache-Control` 精度与防脏缓存 | `pass` | 已移除投机性 `>=8` 位分支，仅匹配精确 8 位 Vite/esbuild 哈希（兼容哈希内 `-` 且至少含 1 位大写或数字）；当前仓库前端 1,643/1,643 与 trajectory 顶层 294/294 哈希资源全匹配，入口 HTML、`artifact-sandbox.html`、`/trajectory/{index.html,boot.js,boot.css,manifest.json,plugins/*}`、无哈希资源及 `dev/source` 全保持 `no-store` |
| 升级兜底与既有测试保留 | `retained` | `apps/desktop/src/local_node.rs` 的 `reconcile_webview_ui_cache` 未修改；既有 `serves_no_store_on_frontend_static_assets_and_differentiates_seed_error_guidance` 与 `static_handler_caches_bundle_invalidates_on_pointer_change_and_stops_failed_splash_poll` 原样保留并通过 |
| 新增测试充分性 | `pass` | 4 项新增测试完整覆盖 LRU 字节/条目淘汰、覆盖写与超大跳过、精确哈希分级、内存零磁盘读取命中、动态 `contextEpoch`、尾斜杠与缺失 trajectory 路由、bundle 切换与多 origin 共享 `bundle_key` 失效、以及 dev/source 原地重建 |
| 最小改动与规范 | `aligned` | 生产改动仅限 `apps/desktop/src/host_server.rs`，无新增公开 API，注释写明锁序、哈希规则与 `public/assets/` 约束 |

## 审查轮次

1. **Round 1（工作区 diff，基于 `9088db43e`）— Approved（含 5 条 `low` 非阻塞建议）**：
   - `is_vite_content_hashed_filename` 移除投机性 `>=8` 位非连字符分支（`Branch 2`），保留精确 8 位 Vite/esbuild 规则并注明手写无哈希资源不得放入 `public/assets/`；
   - 快速命中路径补充 `!req_path.ends_with('/')` / `!sub.ends_with('/')` 与 `rel.extension().is_some()` 守卫；
   - `read_static_file_cached` 的非 dev 未命中分支直接复用 `read_and_cache_static_file` 消除重复代码；
   - 补齐测试：覆盖写与超大覆盖 `total_bytes` 校准、`max_entries` LRU 淘汰、`/assets/chunk-AbCd1234.js/` 尾斜杠不绕过 `is_file()`、`/trajectory/session-missing-route` 回落不缓存缺失键、以及多 origin 共享 `bundle_key` 保留与最终清理。
   - 记录已知非阻塞低风险说明：并发 `fs::read` 与 bundle 切换/失效同时发生时存在有界回填旧 `bundle_key` 的理论竞态（由于 `bundle_key` 参与键名，不会向新版本返回旧字节，内存仍受 LRU 上限约束）；`read_spa_index_utf8_cached` 后仍保留一次零拷贝防御性 `std::str::from_utf8` 检查。
2. **Round 2（复审更新后 diff，对应提交 `69fcc64d6`）— Approved**：
   - 确认上述 4 项可行动建议已完整关闭，无新增问题；`assets/Inter-SemiBold.woff2` / `vendor-20260401.js` / `icon-1024x768.png` 属精确 8 位字母数字大小写形态（与 Vite 8 位 base64url 哈希不可仅靠文件名区分），已替换为 9+/10+/12 位测试样本验证 `Branch 2` 已移除，并在代码注释明确 `public/assets/` 约束。

## 验证记录

- `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- static_ seed_preparation_splash serves_no_store`：9/9 通过（0.18s）。
- `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- host_server::tests::`：42/42 通过（24.29s）。
- `git diff --check`：通过。

## 流程收口

- 开放问题：无
- 归档状态：已归档至 `docs/changes/archive/bugfix-1085-desktop-static-asset-cache/`
