# bugfix-1101 设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design1101（独立 Gate 2）
- target: `4d8143d2de55bf33fe707cf91de7dab6cdbf5b36`，基线 `c8498c97b`，incident.md、design.md、M1-windows-im
- review_mode: full
- mode_reason: 首轮核对两轮 Windows 原始失败、现有组装路径、方案与验收安排。
- started_at: 2026-12-23T02:03:33+09:00
- completed_at: 2026-12-23T02:04:51+09:00
- duration: 78s

### Verdict

Issues Found — 1 CRITICAL / 0 WARNING

### Coverage 与证据

- 两轮 Actions 51091637783、51112347408 的 FAIL 名称与分片位置交叉核对。IM 共同 20、次轮新增 4、首轮独有 12，合计 25 个文件的 36 个不同失败用例。M1 单组串行覆盖并集、两端实测、分母、临时工作流移除和归档门禁，符合不跑六片、不动既有 CI 和 #885 的边界。M1 目前仅目录占位，退出标准见设计第 67 行。本轮未执行测试或判定修复有效。
- `scripts/contract-inventory/external.ts:198` 按 LF 切行，desktop-local 与 window-bridge 样本在系统临时根链接依赖，保留真实 scanner 及变异对照有助于排除 TypeScript 解析缺失导致的误报。测试工作目录、旧表样本和清理顺序归测试层，跨平台文本识别归既有 scanner，无需新增运行时依赖。
- `tests/e2e/control-work.test.ts:206`、`work-production-chain.test.ts:176` 已等子进程退出，`helpers.ts:114` 清理仅判断 exitCode，与第二轮两个 hook 超时相符。保留真实登录、重启、socket、Work 数量和空间预算，按完成条件同步可行。批量准备数据须保持被测链路及其原有断言。
- IM 的 `src/usage-store.ts:20` 使用 DELETE journal，`src/usage.ts:96,137` 有 256 项限制且先暂停再持久化。第二轮 157835756854.txt:2164、2183、2202 分别是 ready 未到、预期 503 实得 200、outstanding 为 216。真实写失败、恢复、队列饱和与回环接收计数可分别验证，不能把 worker 退出清零当作成功。
- `src/server.ts:279–321` 的密钥自动生成和既有文件读取须保留排他创建与损坏失败语义。Windows DACL 与 POSIX 模式分开验收合理。Node 的 `apps/node/src/platform-io.ts` 不是 IM 可跨包导入的权限接口。若触发生产修复，归属 IM 新建私有文件的路径，保留原目录与已有文件。
- 对照 auth-tenancy、usage-telemetry、desktop-client、agent-work 现行契约，按现有保证修复无 spec delta。替换兼容的 UTF-8 解包工具仍可保留 PAX、uid/gid、内容和启动断言。五端覆盖与不改宿主接口的边界一致。无新 UI 或模型可见语义，无需原型、界面录屏或 Agent Context 专项，无一次性部署迁移。真实导出载体验收见 R1-C1。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-C1 · CRITICAL** — `design.md:10,27,43–49,60–67` 允许在实证后修改 Windows 生产迁移包创建路径，却只安排代码审查和 Vitest。该分支直接影响 `incident.md:28–30` 的私有归档、解包可启动承诺。`apps/desktop/src/host_server.rs:2804–2848` 从当前 bundle 启动编译后的 IM CLI，经 `apps/im-server/src/main.ts:34–40` 进入导出，`docker-migration-export.ts:446,521–522,563–566` 分别处理临时包、发布及暂存树。`docs/specs/im/desktop-client.md:381–390` 约定由随包 Compose 按非 root 身份启动。现有测试虽走编译后 CLI，解压后走宿主 createServer 和 inject，不能独立证明真实容器启动与登录。请在设计中限定触发条件。若本单允许生产导出路径修复，纳入 `product-journey-review`，明确 Windows 实际构建入口、私有暂存和归档、真实解包、容器启动登录及历史的审查证据与缺口处理。可复用同版本 `.github/workflows/docker-im.yml:316–449` 的实际 Compose 运行证据，注明 Linux 生成包与 Windows 生成包各自证明的范围。若本单仅修测试和清单，明确真实导出缺口另行协调并保留未通过状态即可，不应以测试层通过宣称已修复生产导出。

### Recommendations

- **R1-R1** — 首轮独有的 12 项中，`51091637783/157762927076.txt:5990` 是 `e2e/relay-recovery.test.ts:214` 只读统计查询遇到 database is locked。建议 M1 单列观察该并发读写，保留精确计数与真实回执断言，和另外 11 个测试超时分开核对。

### Author Resolutions

- R1-C1 accepted。设计的涉及范围、关键决策、审查安排和 M1 明确限定测试与扫描器修复。Windows CLI 解包和 Linux 容器各自留证。生产权限或载体缺陷另行报告，发现后不把本单冒充生产修复。
- R1-R1 accepted。审查安排单列 relay-recovery 并发读锁，按原断言验证。

## Round 2

### Metadata

- reviewer: Codex /root/design1101（独立 Gate 2）
- target: `5e888c2b035257701fe226aa4f956676221262ba`，对比 `4d8143d2d`
- review_mode: delta
- mode_reason: 删除可选的生产修复分支，复核受影响的权限验证、交付证据和 M1 范围。需求、共享接口、里程碑划分及退出条件未变。
- started_at: 2026-12-23T02:05:27+09:00
- completed_at: 2026-12-23T02:05:44+09:00
- duration: 17s

### Verdict

Approved — 0 CRITICAL / 0 WARNING

### Coverage 与证据

- retained_from: Round 1。提交差异仅含设计四处修订、R1 报告及作者答复。沿用原始 36 项失败并集、scanner 与资源生存期、统计故障、架构分工、五端和 no spec delta 的证据。
- 复核 `design.md:10,27,49,67`。仅测试与清单的范围贯穿 M1，无产品交付载体或跨组件用户旅程变更。Windows 检查未被测试预处理的目录中实际生成物的 DACL，结论限于实测目录。仍须验证拒绝创建及明确报错，实测违反现行契约须保留失败并另报，不满足 M1 全通过条件。

### 历史问题闭环

- **R1-C1 — closed**。作者接受并收窄范围。已核对 Windows 编译后 CLI 解包、本机 IM 登录的验收安排，及 `.github/workflows/docker-im.yml:316–449` 的 Linux 独立导出、Compose 启动与历史验证。设计已明确两组证据不能推出 Windows 归档在 Linux 容器启动通过。无需为本次测试调整新增产品旅程审查。
- **R1-R1 — closed**。作者接受建议，设计第 49 行已单列 relay-recovery 并发读锁和精确计数复核，对应首轮 `157762927076.txt:5990`。此处确认检查计划，实际通过情况待实施验收。

### Issues

无。

### Recommendations

无新增建议。

### Author Resolutions

R2 无新增问题。依照复审边界仅处理验证与扫描器，保留真实失败。
