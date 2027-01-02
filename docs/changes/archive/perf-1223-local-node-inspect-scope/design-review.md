# perf-1223: 设计审查记录

## Round 1

- **审查范围**：`spec.md` 与 `design.md`（覆盖审计项 R2-P01 与既定决策 D1）
- **核对要点**：
  1. **向后兼容与壳协议安全**：`include_logs` / `include_browser` / `probe_chrome` / `include_workers` 全部可选、缺省保持原完整返回；鉴于 `generated_desktop_http.rs::LocalInspectQuery` 带有 `#[serde(deny_unknown_fields)]`，同步递增 `shell_protocol`（macOS `12→13`、Windows `13→14`）并更新 `desktop-shell-protocol.json`、`node-update.ts` 及 `test_desktop_packaging.py`，杜绝旧壳热更新 400 风险。
  2. **在线 IPC 与离线 CLI 双路径闭环**：`inspectLiveLocalNode`（IPC 快路径）与 `inspectConfiguredLocalNode`（CLI 回退路径，含 `unbound` 分支）均严格尊重 4 个开关；在线侧移除启动时无条件 `triggerChromeRunningProbe()` 并为 `probeDesktopWorkers` 补充 30s TTL 失效驱动缓存。
  3. **前端零闪烁分层与停机降频**：列表页与纯状态入口统一发轻量状态请求；详情页挂载单次拉取详情（不含日志），后台周期轮询切为轻量并通过 `mergeDesktopLocalInspect` 保留已渲染 `workers`/`browser`；日志仅在展开「高级与诊断」或启动失败横幅需展示失败日志时按需请求；非运行态轮询自动降频至 60s，窗口事件与显式操作仍即时刷新。
  4. **五端对齐矩阵**：准确声明 Web `shared`、Desktop (macOS/Windows) `native-sync`、Node `native-sync`、iOS `platform-exempt`。

### Verdict

**`Approved`** — `0 CRITICAL / 0 WARNING`，设计与既定决策 D1 完全一致，可直接实施与验证。
