# M1 实施记录

## 状态与范围

- 设计基线：`d88e1b320`，Gate 2 Round 4 Approved。
- 分支：`codex/feat-934-crew-single-tier-tenancy`，基于用户指定 preview 集成分支。
- M1 实施与独立 G1/G2/G3 均已 Approved；最终证据与版本见 [review.md](review.md)。以下按发生顺序保留实施记录，canonical specs 留到 M2 归并，不部署现有实例。

## 已实施

- 在现有 `openDatabase` 版本化事务中增加 `single-team-v1`：团队设置单例、首个真人所有者回填、成员状态收敛、四张资源表的空间归一、冲突单聊去重键清理。
- 不删除历史消息、会话、参与者或任务；私有助手可见范围不变。最近有消息的同对单聊保留去重键，其余保留历史但不参与去重。
- 公开申请初值区分空白/已有实例及本机模式；只迁移一次。真实服务入口把实际 `soloMode` 传入数据库，避免仅从进程环境判断程序化宿主。

## 测试策略与当前证据

- 新建 `apps/im-server/tests/single-team-migration.test.ts`：现有 tenancy 测试只覆盖旧 personal-spaces 迁移，新文件保护单层团队升级的数据保留、唯一约束、策略初值、幂等及失败回滚；从真实开库/重开持久化 seam 观察，不 mock 数据库。
- 保留 `tenancy.test.ts` 的旧库升级用例；其无凭据停用记录不应被误选为真人 owner。
- Node 24.22.1；首轮 7 个迁移用例先红后绿。独立审查补充真实旧键和认证配置边界后，最终迁移文件 11/11 通过，其他 6 个相关 tenancy/迁移文件 19/19 通过（共 30 项）；`pnpm --filter @nano/im-server build`、`git diff --check` 通过。
- 文档检查使用主仓 Python 3.12 venv（系统 Python 缺 PyYAML）：`/Users/czj/Repos/nano-multiagent/.venv/bin/python scripts/docs_check.py` 通过。
- 以上是数据库层证据，不代表产品隐私矩阵、真实 Desktop/Docker、模型或五端旅程已验收。

## 首实施块独立代码审查

- reviewer：`/root/feat934_migration_review`，`change-code-review`；受审基线 `d88e1b320` + 本块明确 diff（`db.ts`、`server.ts`、`auth-config.ts`、迁移测试）。不是完整 M1/单元交付审查。
- 首轮 `Changes Requested`，以下两项 P1 CONFIRMED 经修复后均 closed，closure 为 `Approved`：
  - 旧公司无前缀 pairKey 与 personal 前缀键没有合并。现统一所有历史键格式再按最近消息选择去重入口；独立复放确认仅较新会话持键，现行查询命中它且旧历史保留。
  - 注册初值没有使用真实解析结果。现复用 `parseRegistrationMode`，server 在开库前校验认证配置并传入有效模式；独立通过真实 `createServer` 验证空白 open/写 1、程序化 closed/写 0、Solo override/写 0、非法值不留迁移标记且纠正后重试写 1。
- reviewer 独立复跑迁移 11/11，复查 `git diff --check`；主 Agent 接受闭环。没有宣称完整隐私矩阵或真实载体已验收。

## 后续实施

1. D1/D3–D5/D9/D13：共享契约、服务端单层权限与准入、团队设置、节点交接历史只读归属；同步相关 fixture 和行为测试。
2. Docker 导出需用真实旧 Solo 副本检查：`openDatabase` 新增初始化单例会改变旧导出分支判定，后续按 D10 同步，不以运行中新建 fixture 替代。
3. M1 全端过渡认证/状态页、术语/团队名、Desktop 与 Docker 导出；D11 模型 Context 和随包手册同步。
4. 执行 M1 已批准的两轨退出标准和独立 G1/G2/G3 审查。完整完成后进入 M2 加入体验与最终契约归并。

当前未启动产品服务、未接触生产数据，专属 worktree 保留继续实施。

## M1 集成验证（待独立门禁）

- D1/D3–D5/D9/D13 后端单层准入/权限与共享合同、Web/原生客户端、Desktop/Docker、D11 Context 已集成。各首轮实施记录见同目录 web/ios/desktop/context progress。
- 广泛 IM 回归 727 项中 726 项通过；唯一失败在原 preview `d88e1b320` 同样复现：旧 chat-production-chain 断言把工具卡摘要当成完整输出。按现有 presentation.ts 契约改为同时断言摘要 `report.txt` 与 `detail.content` 原始 Unicode/引号结果，定向 2/2 通过；未改产品展示行为。最终全部用例均已有通过证据。
- product-contracts 78/78；`pnpm build`、`pnpm typecheck`、生成契约检查和文档完整性通过。M1准入 2项、交接历史4项和迁移11项均通过。
- 新 owner/成员测试统一经真实 setup/invite 构造；退役个人空间的测试重写为成员准入与对象隐私，保留原有消息/附件/任务/Work/轨迹和撤权风险覆盖。
- 隔离 daily 栈 `http://127.0.0.1:52829`。首次目录刷新超出请求窗口，但同请求随后完成；原现场重新运行 sync_default_tools 与 daily seed 成功。保留本轮 gateway.log/.im.log 与 .e2e-daily.json，不触碰生产。
- PA实际手册问答、agent_creation的team默认及真实创建已完成，原始证据 `/tmp/feat934-context-evidence/live-pa/`，等待G2亲读；本机Solo默认私有仍由真实Desktop验收承接。
- 真实安装包和Docker容器门禁待执行；iOS模拟器现场仍保留。M2尚未开始。

## M1 独立审查修订

- G1（`feat934_m1_code_review`）在 `c567ce9c5` 判 Changes Requested：D9 客户端未跟进其他会话的申请数量/成员数量；D2 新库仍解析已退役环境变量。两项均 accepted：Web现有合并刷新同时读完整auth/me，团队/成员/恢复事件触发；iOS团队/成员事件与流恢复刷新Session；迁移仅在已有非Solo真人时解析旧变量。新迁移/准入15项、Web共享投影12项及iOS共享投影/Session原生测试通过，待独立closure。
- G2（`feat934_m1_context_review`）在同版本判 Changes Requested：M1手册超前讲M2聊天审批/拒绝恢复；agent_creation字段说明固定team默认与Solo的owner_only矛盾。两项 accepted：手册限定M1设置审批和手动刷新并明确当前恢复入口边界；选项说明以defaults.collaboration_scope为当前默认权威，待新真实模型轨迹与Solo现场补验。
- G1曾检查的旧版离线profile缓存兼容已按设计明确的存量升级体验豁免移出存活问题，无持久业务数据损坏证据；未增加兼容层。
- Docker真实容器workflow [48802233678](https://github.com/Mrchen116/nano-multiagent/actions/runs/48802233678) 对c567ce9c5通过（validation_only，不发布）。含空白初始化、导出compose启动、非root权限、所有者/成员登录回看；后续修订影响面由reviewer判定证据有效性。

## M1 门禁闭环进展

- G1 最终 Approved：`b495f7c2a`；G2 最终 Approved：真实输入/行为 `54b4f6acf`，后续所有者保护已判定不影响。详细 findings 与独立证据见 [review.md](review.md)。
- 所有者后端禁止停用，两个客户端同步隐藏该动作；Web 13/13。隐私矩阵与 D13 四类交接定向 9/9，原始日志 `/tmp/feat934-m1-privacy-d13.log`。
- G3 持续亲操作真实 Desktop/Web/iOS 现场，Docker 原始 CI 已亲读。未停止现场或删除产物。完整 IM/Web 回归以 b495f7c2a 重新运行中，结果位于 `/tmp/feat934-m1-final-{im,web}.{json,log}`。
