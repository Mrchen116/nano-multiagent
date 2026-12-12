# feat-948 外部主助手对齐审查

## 范围与版本

- 需求与设计见 [spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)。五个里程碑共用隔离现场，独立审查者为 review948（GPT-6.2 Sol high）。
- `executed_base` / `validated_at`：`dd6d4cb2573f9a498f10ffedae344a411c37f312` / `1f584e512d42e7fde001a48c7171a0aa842fd6af`
- effective_base 为 dd6d4cb25，effective_through 为 0e2b086d6。早期对照基于 ed3b3e789，集成 #729 后重验联系人、群聊提及与身份。独立审查覆盖最后的产品代码、实测报告和两份 gateway delta。其后仅对评测脚本作 Ruff 换行、补录已审冷读事实、归并相同条款与文档归档。
- 整体结论为 Approved。

## 审查结果

| 问题与要求 | 能力、执行者与模式 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| M1 输入、去重、身份和发布资格 | change-code-review，review948 独立 full 与修复复核 | pass | 真实输入回放、撤权、超量和重试。复现并关闭 R1。自动停用和手动请求分开，旧库导入未开放 |
| M2–M4 工具和可见性 | change-code-review，review948 独立 | pass | 任务命令使用公开 IM schema，错误保留真实结果。验证 Host 与电脑端点、动态能力、凭据、消息与计划。IM 决定成员资格，授权含义由原生模型判断 |
| M1–M4 实际输入和恢复 | agent-context-review，review948 独立 | pass | zcli 首轮实际开发指令和相关章节读取，xcli 第 63 行工具发现、79–84 行成员错误与改用事件条件、122–130 行发信和更新。ccli 第 124/167 行收到整理回执后查页和发送，kcli 新线程首轮第 5、26–34 行读取最新首页与规则并答复 |
| M4–M5 双端交付 | product-journey-review，review948 独立 | pass | 通过 Bob 和主人两端真实 IM 复查木棉通知 2915f9a4 与回报 edb8ba80，明确授权后本人发送，非主人派活婉拒。另验两端真实提醒、事件去重、Worker、四组记忆冷读和同日更新后新会话 |
| M5 DSH 不变性与集成 | change-code-review，review948 独立 | pass | 相对最终基线 DSH、PA、CLI 共享 drivers、product-contracts 源树相同。DSH 父调用 CLI Worker 的现有测试、真实 DSH 和 Codex 同主模型配对。未声称全量榜单或所有外部引擎实测 |
| 两份增量条款 | change-code-review，review948 独立 | aligned | gateway agent-capabilities 与 personal-agent 同文归并，未改 IM 公共协议 |
| 构建和定向回归 | owner 自检 | pass | Node、IM 和 Web 构建。CLI 13 文件 97 测，Node、Worker、DSH 和 IM 13 文件 100 测，Python 运行时依赖及评测契约 24 测 |

## Findings 与关闭

- R1 confirmed，阻塞。历史投影去掉内部 part_key。早期按消息去重会漏掉后页，1a0b2b94b 单按页号仍会混淆 Inbox 的 6,000 与历史的 24,000 UTF-16 码元。1f584e512 统一原文偏移，独立审查者复跑定向用例并确认关闭。
- 自验曾观察到节点重启后无法识别已绑定的 CLI 助手。4183b048b 在启动时登记构造后分配的主体，同节点重启后处理积压消息。另观察到同日第二次整理只生成内部文字，补充 Global 交付提示后，两次均有正式文件和 IM 回执。
- 评测限制与数值见 [回归报告](../../../../evals/pa_owner_boundary/runs/2026-12-13-1f584e512-cli-main.md)。草稿 M040、M197 仍失败，身份限制不能替代语义审查。Claude Code、Antigravity 和自定义 ACP 为共用契约覆盖。未测试真实生产外发。

## 流程收口

- 重要目标和关键设计覆盖以上 M1–M5。现有 nano-memory 的请求引用、nano-ongoing-work、nano-proactive-care、nano-role-agreement、nano-interactive-ui 和 nanoassistant-docs 的产品语义继续适用。外部主引擎专用约束由 Host 工具与提示给出，不改变共享 Skill。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对为 aligned，后续格式与报告保留原结论。
- 关键旅程录屏为 03-preview-pa.mp4，版本 1f584e512，真实隔离 Web 主人和收件人双视角。单独本机交付。
- 证据保存在本机 ~/.cache/nano-evals/runs/2026-12-13-1f584e512-cli-main/，以合成的 IM、Work 和评分结果为主，原生轨迹在独立审查完成后随现场回收。
- 交付范围是独立功能分支向 Preview 的草稿 PR，保留 worktree，未合并或部署。
- 临时运行服务已通过 e2e-down 回收，13 个验收实例端口均关闭，另两个初始化失败的栈已提前回收。
