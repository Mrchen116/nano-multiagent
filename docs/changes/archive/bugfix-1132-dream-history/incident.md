# bugfix-1132 运行时切换后 Dreaming 历史与轨迹

## 原始报告

“同一页面里，旧 CLI 明细可读且无死链，新 DSH 的原生轨迹正常打开”。

## 现象与复现

按交接探针，在 IM SQLite 同 Agent 上报 CLI 主及 Dreaming 后以 DSH 主替换，再反向测试。旧 Dreaming 从 combined 消失，CLI 子会话 prepare 和 authorize 均误返 200。单改 profile 时活跃主仍优先。

## 影响范围

Web 与 Desktop 的 Global/PA 工作历史展示与轨迹入口。未报告数据损坏。Windows 最终实机由调度方联验。

## 根因分析（RCA）

work-summaries 与 node-work-store 只选当前父级。knowledge 未记录执行引擎，trajectory 对缺标子会话默认 DSH，两处页面又共用主开关。单一运行时测试无法区分这些来源。

## 修复方向

遵守 docs/specs/im/agent-work.md 105–110、303，按历史执行逐条判定，仅扩展有权的切换链。

### Requirement: 切换历史可读

#### Scenario: 双向替换
- **WHEN** 有权限者在两处 Work 翻页
- **THEN** 当前主和同节点切换链 Dreaming 不重漏，旧普通主回合、其他节点及撤回记录不出现。

### Requirement: 原生轨迹遵循目标执行

#### Scenario: 混合记录
- **WHEN** 查看混合明细或请求 Web、Desktop 轨迹
- **THEN** DSH 可打开，CLI 双入口结构化 409，CLI 与未知隐藏按钮，原有角色与 Worker 权限不变。
