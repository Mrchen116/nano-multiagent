# bugfix-1226-sidebar-terminal-flow-and-ownership — 设计审查记录

## Round 1

- **审查对象**：`spec.md` 与 `design.md`（覆盖审计项 R2-P05 + R2-P06，采纳既定产品决策 D3）
- **核查要点**：
  1. D3 混合流控是否同时覆盖前端 `JSON.parse` 异常隔离、xterm write-callback 高/低水位背压、服务端 RAII 订阅者计数与断连/关闭唤醒、以及 `resync.skipped` 非静默截断提示；
  2. R2-P06 是否闭合 `resolve_terminal_cwd().await` 期间切服/登出/teardown 复活孤儿 PTY 的窗口、TOCTOU 并发双 spawn 竞态、`force_new: true` 原子重启，以及前端迟到 `reattached` 不误杀共享会话与迟到新建不泄漏会话的边界；
  3. `@nano/product-contracts` 中 `sidebarTerminalCreate` 可选请求/响应字段扩展是否遵循 Desktop Shell 协议版本与生成契约；
  4. 五端对齐矩阵是否准确覆盖全部 5 端且无遗漏。

### Verdict

**`Approved`** — 设计方案完整闭合 R2-P05 与 R2-P06 全部根因，背压唤醒与代次复验均无竞态与死锁风险，契约演进与五端矩阵清晰准确。
