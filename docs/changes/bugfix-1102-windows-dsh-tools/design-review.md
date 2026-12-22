# Windows DSH 工具与审批设计审查

## Round 1

### Metadata

- reviewer: /root/design（独立 Gate 2）
- target: bugfix-1102-windows-dsh-tools，a09416887，基线 c8498c97b
- review_mode: full
- mode_reason: 首轮，核对 incident、design、生产装配与原失败记录。
- started_at: 2026-12-23T02:13:00+09:00
- completed_at: 2026-12-23T02:14:23+09:00
- duration: 83s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- **范围与现状**　对照 51091637783、51112347408 的 common.tsv、new.tsv，以 13 个完整文件名匹配 23 条重复、1 条新增。复查次轮各条原日志，包括 157835756603 第 5307 行固定 bash，157835756854 第 2333、2345、2358 行临时目录与重启，157835757967 第 1936、1961 行写入缺失与 RPC 关闭。日志证明症状，尚不足以认定全部为测试偏差。设计保留原始失败、对照与全文件复验。
- **S1**　实际入口 packages/dsh-integration/src/index.ts 的 ConfigurationScopes、session.capabilities 与 capabilities.ts 的角色过滤和固定工具共同决定可见集。锁定的 DSH 0.2.2-rc.5 在 dsh-settings 选择 win32 的 pwsh-sandbox，其他平台选择 bash-sandbox。dsh-sandbox-windows-acl 的 acl-skill.ts 将 diagnose-windows-sandbox-acl 注册为 bundled，provider 为 dsh-windows-acl。按平台断言唯一 shell、反向缺席、真实执行标记及内建来源，能检出错误宿主、空选择泄露和同名替换，保留 perf-1026 预算。
- **S2**　index.ts 装配 NanoApproval。policy/approval.ts 保留下游拒绝，policy/cc.ts 与 policy/file-approval.ts 区分绑定根、当前目录及 Codex 额外临时根。codex-file-approval.test.ts 原有实际写入、读取、别名编辑、链接、穿越、逐项审计与拒绝重采样均需保留。设计以磁盘和审核请求交叉核实，符合 gateway/tool-approval 的两套免审边界。短路径、重复项目指令与写入缺失仍按待判因处理。
- **S3**　157835756668 第 2453、2657、2861 行及 157835757967 第 2045 行涉及路径表示和正文换行。区分结构化正文与序列化文本能保留完整路径、归属、Skill 正文和否定断言。157835756854 第 2426 行的插件失败仍须保留原诊断和修复后行为。原有 model-policy 四组、agent-context-default 和子会话重启保留实际轮次与各阶段条件。evaluation/control.ts 已承载评测工具隔离，单独及与 1098 组合验证可区分通道故障和真实可见性，不接手通道实现。
- **架构、增量与审查**　当前方案只改测试。复用 RuntimeClient、原生工具和本地受控请求，保持 DSH 公开入口与现有跨包职责。gateway/agent-capabilities 和 gateway/tool-approval 无契约增量，等价的测试夹具实现不会被限制。五端仅 Node 受测，无界面、交付载体、部署迁移或新模型行为，无需原型、录屏或额外旅程审查。若进入生产工具语义或模型可见信息修改，应按设计先复审并启用 agent-context-review，当前裁决不覆盖这类改动。
- **M1**　单一实施范围无并行写冲突。本机窄测、分支 windows-2025 定向跑 13 文件、独立 change-code-review、反例与门禁可覆盖 S1–S3。保留分母、退出码及组合基线，临时工作流交付前移除。不得以跳过、弱断言、吞错、全局加时或外网业务替代。此轮未执行实现测试。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1　对 approval-workspace 和 approval 中的失败，保留原短目录输入与真实路径输入的对照。owned-sessions.ts 以 binding.cwd 创建会话，CC 又读取有效目录，policy/sources.ts 按指令版本去重。若只在长路径下恢复，记录两种路径各自的审批来源和指令内容差异，按生产入口实际可达性判定，避免把原失败直接归为断言错误。

### Author Resolutions

R1-R1 accepted。保留原始输入取证，对照规范根，检查原生授权范围；同一变更补充插件 file URL 匹配设计并复审。
