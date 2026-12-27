# bugfix-1107 审查记录

## 范围与版本

- executed_base 与 effective_base 为 develop 720d2fcb80c7558c064a6827b598bde8630ad2df。初审 57a9008cd。
- validated_at: 5d442e74954dda19d74e2cd16458406ff5d75143
- effective_through: 5d442e74954dda19d74e2cd16458406ff5d75143
- 整体结论 Approved。独立审查者 validation 核对了 incident、design、调用链和 [M1 原始证据入口](M1-state/evidence.md)。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 微信本地状态 | change-code-review，validation，full + closure | pass | 验证缺库探测、权限准备拒绝、旧状态及新建。Windows 51141150079 job 157936906302 核实当前所有者和仅当前 SID 的完整允许规则。独立重放旧 POSIX 文件，目录 0700、库及 WAL/SHM 全为 0600。|
| 停机、清除与数据库回收 | change-code-review，validation，full + closure | pass | stop 后再启第二轮，响应关闭计数、失效停止与删除检查保留。调度器 finally 停止，凭据测试先等待 Agent 停止，再关闭两库并立即删除。独立 macOS 与 Windows 定向均为三文件 14/14。 |
| 契约与集成 | change-code-review，validation，full + closure | no spec delta | 核对 apps/node/src/main.ts 的专用目录、托管创建、撤销探测及删除，ManagedChannels 启动失败和停机路径沿用。external-channels 已要求保护绑定缓存，无新协议或随包工具变化。|
| 生成契约、inventory、架构 | 执行者自检与 validation 核验 | pass | 06e27b1d4 构建与生成检查通过，54 条具体请求均挂载，相关契约 19/19。 |

## Findings 与关闭

初审结论为 Changes Requested。唯一发现 P2 为 POSIX 异常退出后旧 WAL、SHM 仍为 0644。接受并在 06e27b1d4 修复。新增回归先红，独立审查者在 5d442e749 用原脚本重放，实际回环 getupdates 期间三者从 0644 变为 0600。仅跳过不存在的辅助文件，原问题关闭。无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖见上表。最终契约校对无增量。
- 开放问题 / pending / inconclusive：无
- 交付时重新获取 develop，仍为 720d2fcb8。06e27b1d4 至复审版本只撤临时 workflow 并补证据，归档只移动文档与补本报告，packages 未改，复用对应原始验证。
- 关键旅程录屏不适用，无 UI、客户端操作或模型行为变化。
- 本地回环和临时数据库按用例回收。分支工作流已移除，按仓库约定保留 PR worktree 到合入。
- 范围为 macOS 与托管 Windows Server 2025 定向测试。未跑完整 Windows 六片、消费版 Windows、真实微信或生产。PR 常规 CI 另计，不在此认定。
