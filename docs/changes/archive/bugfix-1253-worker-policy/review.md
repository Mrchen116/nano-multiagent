# bugfix-1253-worker-policy 审查

## 范围与版本

- 独立审查 code_a，范围为 incident 四项与 design M1。executed_base、effective_base 同为 e5c7f5e80。
- 整体结论：Approved
- validated_at: 97faa341b
- effective_through: 97faa341b
- develop 未推进。20805ced2 复核续派和显式空目录，97faa341b 复核真实派工回执。后续仅归并文档、记录审查与归档。

## 审查结果

| 问题 | 能力与执行者 | 判断 | 证据与适用范围 |
|---|---|---|---|
| 配置、热撤销、续派与审批身份 | change-code-review，code_a 独立 | pass | 新派工取当前目录。受控驱动复测 A/low 到 B/high 关闭旧进程且保留会话。空目录拒绝新派工，已有 Worker 可续派。定向回归见 M1-fix/progress.md。 |
| 同白名单 CLI 与 DSH 真实模型 | agent-context-review，code_a 独立 | pass | 见下方 W1253RY 与 W1253DSH。核对模型输入、工具参数、拒绝后的下一轮、实际子进程和交付。 |
| 管理 Skill | agent-context-review，code_a 独立 | pass | P1253RX，PA 会话 01a2c299-a0bf-76a2-b0fe-39cebdc93a2c 第 25–50 行，真实主人请求触发 Skill，只读查询 worker-run，并解释不会自动授予后台执行资格。 |
| 首次编辑、保存重开、无兼容项 | frontend-experience-review、product-journey-review，code_a 独立 | pass | 1280×800 的 Web 创建页，首次覆盖 Codex 模型后首选保持，最后一项不可取消，恢复继承一致。另一助手保留内置首选，Codex 覆盖从 gpt-6.2-astra 改成 gpt-6.2-sol，保存 200，刷新仍一致。只开放内置的真实节点上，外部主选 Super 会阻止创建并提示，切回 Native 或内置主后恢复。 |
| 异名审批卡 | frontend-experience-review、product-journey-review，code_a 独立 | pass | 受控运行时通知经实际 WorkerApprovals、独立 IM 与 Web，三张卡分别显示 Codex · Check 1、Review Engine · Check 2、Main Engine。没有点击授权。 |
| 最终契约 | change-code-review，code_a 独立 | aligned | 三份 delta 与 current 对位，仅校正兼容范围、继承、首改和 Super 下限，保留既有保证。 |

## 模型对照

两台隔离节点仅允许 Codex 的 gpt-6.3-astra。两次均指定越界 gpt-6-luna，收到 worker_model_not_allowed 和唯一候选，然后省略引擎、模型、推理强度重试。启动回执与实际子会话均为 codex / gpt-6.3-astra。

- W1253RY 的 Codex 主会话 01a2c298-f42b-7df2-bc4e-0c29d4ac18ea 第 90–98、114–126 行。子会话 01a2c2a1-bb35-7713-b8b6-a5c900ff5a4f 第 9、13、17 行，计算结果 B2 47，回到原私聊。
- W1253DSH 的 DSH 会话 199721da-a0d3-41b5-a344-71b04855b43d。模板代理 4000 不可用，用仅在本轮存在的回环适配器把请求的 system、messages 及 tools 交给真实 Codex CLI gpt-6.2-sol，按模型返回转为流事件，未预置答案或工具调用。DSH 执行原生循环和派工。run4/calls.jsonl 第 4–9 行对应拒绝和重试，子任务 worker-8d06b398980e9a2389a7c6035355e774 返回 B3 47。DSH 序号 25–37 为拒绝与新派工，47–51 为私聊送达。子会话 01a2c2a9-dc1f-7372-b160-ccd03f482bef 第 9、13、17 行核实模型和结果。验证的是 DSH 执行路径，不覆盖原代理传输。

## Findings 与关闭

- 首次解析值被误记为调用者指定模型，确认并阻塞。20805ced2 经独立受控复测关闭。
- 明确空目录回落旧授权，受控输入可复现。20805ced2 区分缺省与空。旧自动放宽函数已删除，首选描述冲突已消除。
- 真实 W1253RX 暴露 CLI 缺少结构化拒绝与启动模型，97faa341b 经 W1253RY 实测关闭。CLI 目录查询和 read_worker 摘要原有差异未在本次 start 修复中扩展。

## 流程收口

- 开放问题：无
- 录屏包含保存重开、空候选恢复、异名审批三段。首段基于 cc4ddafbe，97faa341b 只改派工回执与测试及契约文字，不改变首段前端或保存处理。其余基于 97faa341b。
- Windows 无 Xcode，按设计将 Swift 编译与测试留给 macOS CI。独立测试节点、适配器、IM、浏览器和临时运行数据由主线统一回收。
