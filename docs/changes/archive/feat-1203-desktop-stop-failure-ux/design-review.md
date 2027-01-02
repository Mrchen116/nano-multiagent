# feat-1203: Gate 2 设计审查记录

## Round 1

- **审查提交**：`3f0a981792f951cd1e676e4e636c048bc5b9206d`
- **审查者**：Independent Design Reviewer (`b77799cc-579f-43a4-a58b-cc1e3db401b6`)
- **结论**：`Changes Requested`（`3 CRITICAL / 4 WARNING / 3 Recommendations`）

### 问题与修订响应

- **`R1-C1`（CRITICAL）**：`can_force_remove: true` 未声明在 `desktopHttpError` / `DesktopApiError` 错误传递链中。
  - **处置**：采纳方案 B（沿用 `desktop-lan.tsx:182` 的错误码驱动约定）：服务端在自管节点停止失败时返回标准 `desktopHttpError`（`409` + `{ "code": "workspace_node_stop_failed", "detail": ... }`，不新增冗余未消费布尔字段），前端依据 `err instanceof DesktopApiError && err.code === "workspace_node_stop_failed"` 触发重试与次要「仍要从列表移除」逃生口。
- **`R1-C2`（CRITICAL）**：Delta-spec 锚定了不存在的 Scenario 标题，且未声明保留原 Scenario 其余条款。
  - **处置**：已修正为精确锚点 `docs/specs/im/desktop-client.md` 下的 `#### Scenario: 已保存多团队一键秒切、单团队后台保活控制与退出全量回收`，并明确保留其余全部既有条款。
- **`R1-C3`（CRITICAL）**：`product-journey-review` 证据方法退化为纯 Rust 集成测试与 jsdom 单测，且漏选 `frontend-experience-review` 与隔离宿主 Runbook。
  - **处置**：已在审查安排补选 `frontend-experience-review`（同编组），明确在隔离 Desktop `--headless-host` 宿主上用真实 Playwright 驱动切换器弹窗实测并留存截图与录屏，并补全 `Runbook for Reviewer`。
- **`R1-W1`（WARNING）**：快照路径误写且未明文要求旧壳兼容省略 `force`。
  - **处置**：已修正为 `packages/product-contracts/src/desktop-shell-protocol.json`，并在设计中明文要求常规移除省略 `force`（严禁发 `force: false`），仅强制移除发送 `force: true`。
- **`R1-W2`（WARNING）**：移除最后一个远端团队切入 `showAddForm` 时存在 `notice` 丢失风险，且缺失败态复位规范。
  - **处置**：明确 `notice` 挂载在 `!selected` 顶层区域（`adding === true` 视图同样可见），并写明 `forceRemoveEligible` / `notice` 在取消、`Esc`、切换团队与关闭/重开弹窗时的复位规则。
- **`R1-W3`（WARNING）**：`running == true` 2xx 归一化、POSIX 非 PGID 首领 `SIGSTOP` 冻结风险、`workspaces.rs` 竞态细节。
  - **处置**：已全部收口——非 `400..=599` 状态归一为 `500`；`lifecycle.ts` 使用 `try/finally` 核验 `processBirth` 后始终补发单进程 `SIGKILL`；`update` 先读 `prev_keep_alive`，`remove` `.await` 后复检非前台，`server_switch.rs` 全部 3 处记 `WARN`。
- **`R1-W4`（WARNING）**：关键旅程录屏填「不录」与可见多分支 UI 交互不相称。
  - **处置**：已改为在隔离 Desktop `--headless-host` 宿主 `1440×900` 视口录制完整关键旅程并自看交付。
- **`R1-R1` / `R1-R2` / `R1-R3`（Recommendations）**：全部采纳——中英文错误码文案映射、`#[must_use]` 标注 `StopManagedNodeOutcome`、纳入 `apps/node/tests/lifecycle.test.ts`。

## Round 2

- **审查提交**：`0db0b3627f34f81dd13687c6ee0d81a49c2dc5dc`
- **审查者**：Independent Design Reviewer (`b77799cc-579f-43a4-a58b-cc1e3db401b6`)
- **结论**：`Changes Requested`（`0 CRITICAL / 1 WARNING / 1 Recommendation`；Round 1 全部 3 CRITICAL + 4 WARNING 均已关闭）

### 问题与修订响应

- **`R2-W1`（WARNING）**：Runbook 中隔离宿主文件布局与健康检查命令有误（真实状态文件为 `<tmp_root>/desktop/host-state.json`，健康检查为带 `X-Crewden-Reload-Token` 请求 `/desktop/internal/status`，Playwright 入口为 `/desktop/bootstrap?nonce=<boot_nonce>&next=/chat`）。
  - **处置**：已按源码精确修正 `design.md` `Runbook for Reviewer`。
- **`R2-R1`（Recommendation）**：已将 `apps/desktop/src/local_im.rs`、`apps/desktop/src/updater/solo.rs`、`apps/desktop/src/updater/activation.rs` 补入 `M1` 范围列。

## Round 3

- **审查提交**：`2ef3cc3becfddbb00327fc361ce70686c303c6e5`
- **审查者**：Independent Design Reviewer (`b77799cc-579f-43a4-a58b-cc1e3db401b6`)

### Verdict

**`Approved`** — `0 CRITICAL / 0 WARNING`（`R2-W1` 与 `R2-R1` 均已关闭）
