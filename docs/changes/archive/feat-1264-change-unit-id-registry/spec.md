# feat-1264: Change Unit 编号唯一登记与 Git 冲突防重

## 原始需求

> 「我希望不要明显减慢CI的效率的同时，做到这个绝对看护」
> 「是不是可以简单点，直接利用现有的git代码冲突机制？如果两个重号就可以有冲突」
> 「好，设计下，修改成你说的这种」

## 澄清记录

- Q1（方案确认）：建 Unit 时自动生成同名登记文件，内容写完整 Unit 名。今早 `#1046`/`#1052` 这两条同号 PR 谁先合都行，另一条由 Git 直接报冲突。把「编号和目录一一对应」放进现有快速检查，设为 `develop` 合入必过，禁止直推和绕过。这样漏登记、手动解冲突却留下两个同号目录，也能拦住。不要求每次主干更新，所有 PR 都重跑。沿用现有编号语义，不是迁到组织、启用合并队列或强制 GitHub Issue。
  A：已确认按此方案推进；仅改动本仓代码与文档，不擅自修改外部共享 Skill 或其他仓库；GitHub `develop` 分支保护、权限和绕过配置影响全员，不在本次自动修改，由交付时提供开关清单与切换注意点单独确认。

## 用户场景

1. **两名贡献者并发使用同一编号开发不同 PR（复现 `#1046`/`#1052`）**：贡献者 A（`bugfix-1252-crewden-agent-knowledge`）与贡献者 B（`bugfix-1252-sidebar-browser-bounds`）分别基于旧 `develop` 建 unit 并各自跑绿 PR CI。A 先合入 `develop` 后，B 即使带着旧绿灯直接合入（或与 A 同时发起合入），Git 服务端合并阶段会立即对同路径登记文件报 `add/add` 冲突，阻止双目录同时落入主干。
2. **两名贡献者并发使用不同编号开发 PR（正常并发）**：贡献者 C（`bugfix-1253`）与贡献者 D（`bugfix-1254`）各自写入不同路径的登记文件。C 合入后，D 无需同步主干、无需重跑全量 CI，即可直接无冲突合入。
3. **作者新建或归档 unit 时漏建登记文件、写错内容或留孤立登记文件**：无论 PR 是 `unit/` 代码变更、纯文档变更还是改号归档变更，仓库的快速 PR 检查和文档完整性检查都会在秒级报错，并提示一条直接可执行的补齐命令，阻止漏登记或不一致的分支合入。
4. **撞号冲突后手动解错（保留一个登记文件却留下两个同号目录）**：B 遇到 `add/add` 冲突后，如果在解决冲突时只保留了一方登记文件、却忘了删除或重命名自己的重复 unit 目录，新的冲突解决提交会使原检查结果失效，快速检查重跑时会立即因“编号与目录不一一对应”报错拦下。
5. **维护者本地新建或迁移 unit**：在 Nano 仓库内执行一条本地命令即可为新建或改名的 unit 生成/同步登记文件，若目标编号已被其他 unit 占用则立即在本地报错提示。

## 验收标准

### Requirement: 唯一编号登记与 Git 冲突拦截

每个位于 `docs/changes/`（active）、`docs/changes/archive/` 或 `docs/changes/retired/` 下的变更单元目录都必须且只能对应一条以逻辑编号 `<type>-<num>` 为唯一键的登记文件，其内容为该单元的完整目录名，确保并发重号 PR 在 Git 合并阶段触发确定性 `add/add` 冲突。

#### Scenario: 两条同号 PR 先后合入触发 Git 冲突（复现 `#1046`/`#1052`）
- **GIVEN** 两个分支基于同一旧 `develop` 分别创建 `bugfix-1252-crewden-agent-knowledge` 与 `bugfix-1252-sidebar-browser-bounds`，且均已生成各自登记文件并通过快速检查
- **WHEN** 第一条 PR 先合入 `develop`，第二条 PR 未重新同步主干即尝试合并到 `develop`
- **THEN** Git 合并在登记文件路径上报告 `add/add` 冲突并拒绝自动合并

#### Scenario: 两条不同号 PR 正常并发合入零冲突、零重跑阻断
- **GIVEN** 两个分支基于同一旧 `develop` 分别创建不同编号的 unit（如 `bugfix-1253-*` 与 `bugfix-1254-*`）并各自生成登记文件
- **WHEN** 第一条 PR 先合入 `develop`，第二条 PR 未重新同步主干即合并到 `develop`
- **THEN** Git 合并无冲突成功，且合并后的目录树满足登记一致性检查

#### Scenario: 生命周期迁移保持登记稳定
- **GIVEN** 一个已登记的 active unit 移动到 `docs/changes/archive/` 或 `docs/changes/retired/` 且目录名不变
- **WHEN** 运行登记一致性检查
- **THEN** 原登记文件无需改名或删除即可继续通过检查

### Requirement: 现有快速检查拦住漏登记、错内容、孤立文件与手动解错

仓库现有的快速 PR 门禁与文档检查必须对全部 PR（含 `unit/` 分支、非 unit 豁免 PR 与纯文档 PR）校验“单元目录与登记文件一一对应”，且不显著增加常规 CI 耗时。

#### Scenario: 漏建登记文件被快速检查拦下
- **WHEN** 任意 PR 新增了 unit 目录但未添加对应登记文件
- **THEN** 快速 PR 门禁与文档完整性检查均返回非零失败，并明确指出缺失的编号及本地补齐命令

#### Scenario: 撞号冲突手动解错（保留单个登记文件但遗留双目录）被拦下
- **GIVEN** 作者在解决 `bugfix-1252` 登记文件 `add/add` 冲突时保留了其中一方文件内容，但仓库中同时保留了两个 `bugfix-1252-*` 目录
- **WHEN** 在该冲突解决提交上运行快速 PR 门禁或文档检查
- **THEN** 检查返回非零失败，明确报告重复编号及目录与登记不匹配

#### Scenario: 登记内容不匹配或存在孤立/非法登记文件被拦下
- **WHEN** 登记文件内容与对应单元完整目录名不一致，或存在无对应目录的孤立登记文件，或登记目录中存在非法文件名/子目录
- **THEN** 快速 PR 门禁与文档完整性检查均返回非零失败并指出具体路径

#### Scenario: 历史单元全量补齐且常规检查开销可控
- **GIVEN** 本仓既有全部 active / archive / retired 单元已补齐对应登记文件
- **WHEN** 在完整仓库上运行 `check_change_unit_archived.py` 与 `docs-check`
- **THEN** 两项检查均通过，且登记校验附加耗时保持在秒级、不扩大非文档 CI 触发范围

### Requirement: 本仓本地一键登记与同步

在仅修改本仓、不改动外部共享 Skill 仓库的前提下，提供清晰的本仓脚本命令与开发文档指引，支持作者在新建、改名或补齐 unit 时一键生成与校验登记文件。

#### Scenario: 本地为新 unit 生成登记文件并在撞号时即时拒绝
- **WHEN** 开发者运行本仓登记命令为新建的 unit 目录生成登记文件
- **THEN** 自动生成符合格式要求的登记文件；若该编号登记文件已存在且指向不同 unit 目录，则命令拒绝覆盖并报错

## 范围与非目标

- **在范围**：
  - 在本仓引入 `docs/changes/ids/<type>-<num>.md` 登记目录与共享纯标准库校验/同步脚本 `scripts/change_unit_ids.py`。
  - 一次性补齐本仓现有全部 active / archive / retired unit 的登记文件（沿用既有 `<type>-<num>` 语义）。
  - 将登记 1 对 1 校验接入 `scripts/check_change_unit_archived.py`（`Change unit is archived` 快速 job）与 `scripts/docs_check.py`，并在 `scripts/check_platform_parity.py` 排除 `docs/changes/ids/` 误判。
  - 更新 `docs/changes/README.md` 与 `docs/development/change-workflow.md`，写明用法、门禁覆盖及依赖仓库外 GitHub 分支保护开关的完整清单与切换注意点。
  - 补充单元/契约测试与 `#1046`/`#1052` 真实 Git 合并仿真测试及耗时实测。
- **非目标**：
  - 不修改外部共享 `dev-workflow-skills` 仓库或用户目录已安装的 `next_unit_id.py`（作为后续可选跟进项在交付说明中标明）。
  - 不修改 GitHub 远端 `develop` 分支保护/Ruleset 开关、不迁移到 Organization、不启用 Merge Queue、不引入强制 GitHub Issue。
  - 不修改 `.github/workflows/ci.yml` 的全量触发逻辑，不要求每次主干更新都重跑所有 PR 的重型 CI。
  - 不改变历史已存在的同数字不同前缀单元（如 `feat-1252` 与 `bugfix-1252`）。
