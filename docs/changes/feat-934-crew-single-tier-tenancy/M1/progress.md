# M1 实施记录

## 状态与范围

- 设计基线：`d88e1b320`，Gate 2 Round 4 Approved。
- 分支：`codex/feat-934-crew-single-tier-tenancy`，基于用户指定 preview 集成分支。
- M1 进行中，当前仅实现 D2 启动数据迁移；不是 M1 可发布状态，不能部署到现有实例。对象权限、准入、五端与 Context 同步尚未完成；canonical specs 暂不归并。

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
