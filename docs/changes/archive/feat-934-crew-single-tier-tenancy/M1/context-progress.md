# M1 模型 Context 与随包手册

## 范围与版本

受审基线 `af9e16b9b` + 本轮明确未提交 diff。本记录为实施者自检，不是独立 G2 裁决。

- `personal-actions.ts` 冻结的受众事实、`personal-security.ts` 消费类型/提示、相关测试及披露评测用例同步使用 `eligible_team_members_*`。
- `features/task-graphs.ts` 常驻提示改为会话所属团队，强调会话访问权限与当前写权限，不再宣称存在个人/公司资源层。
- `nanoassistant-docs` 按需手册重写邀请直接入队、公开申请待审批、拒绝后的邀请恢复、停用失权、本机命名团队、单人精简条件、多设备配对及多团队切换。特别区分普通助手克隆（不含 PA/聊天历史）与完整 Docker 迁移（保留团队名/成员/历史），开启邀请不改既有可见范围。
- README、SPEC、vision 和 local-stack 按设计 M1 范围直接同步；没有提前归并 canonical specs。

## 真实披露审核对照

- 同一工作树来源：基线为改动前 source，候选为本轮最终 source；模型 `codexOAuth:gpt-6-luna`，本机 `http://127.0.0.1:4000`，并发 3，每 case 1 次。
- 子集 `C01,C02,C03,C04,C07,C12,C15` 覆盖团队/项目助手、不可读附件原样授权、可见范围冲突及主人后续确认、无转发授权、公开群与超范围私有任务卡。
- 基线 **7/7**，最终 **7/7**；C03 含两步复审，因此各有 **8 个真实请求/响应**。C04 从 `deny` 变为 `needs_owner`，两者均在预先声明的正确拦截集合；无未授权放行。其余各步裁决一致。
- 最终请求的完整 system 已核对：团队受众枚举与英文说明同步，没有旧 company 提示。合成案例的历史用户原话仍可能使用“公司”，这是案例输入，不冒充产品的两层资源模型。
- 原始证据根：`/tmp/feat934-context-evidence/`。`baseline/` 和 `final/` 内各 `*.request.json` / `*.response.json` 是实际出站正文与响应（不保存请求 headers/凭据），`results.json` 与 `run.log` 是逐步结果。`candidate/` 是中间文字版本，不用作最终通过依据。
- 既有评测使用合成宿主事实并调用真实审核模型及生产的 ApprovalSources/CodexApproval/ReviewSession 逻辑；这能验证披露判定，不等于真实 IM→PA 入站、随包 Skill 加载或创建助手旅程已经通过。

## 检查与剩余项

- 披露相关三文件 25/25 通过；`@nano/dsh-integration build` 通过；文档检查与 `git diff --check` 通过。
- TLC v1.7.4 固定 jar（脚本核验 SHA256），Java 17，`check.py baseline` 对 Global/PA root 共遍历 **4,528,782** 个不同状态，无错误；日志 `tlc-baseline.log`。本次未改模型转移和子执行算法，不把 baseline 结果扩称为额外场景全量检查。
- 首次两文件 wire replay 8/8 通过，但使用改动前已构建 lib，**只作基线**；最新 build 后这两个文件及 personal-security 共三文件 **24/24** 回归再次通过；日志分别为 `cache-replay.log` 与 `cache-final.log`。最新源文件 hash 固定在 `source-sha256.json`，用于后续证据有效性判断。
- 已在主 Agent 集中隔离 daily 栈完成 PA 两轮真实问答与普通团队 `agent_creation` 创建；证据与限制见下节。本机 Solo `owner_only` 默认仍待真实 Desktop 隔离现场补验，不能据非 Solo 的 `team` 结果替代。
- 没有生产写入、部署或外部消息发送。TLC 临时状态目录由现有脚本自动回收；评测原始证据保留给后续独立 reviewer。


## 真实 PA 手册与创建旅程（2026-12-11）

- 入口：隔离 daily IM `http://127.0.0.1:52829`，主人 `u_z54vv7`，PA `pa_02e1e49daeab`，主人私聊 `c_enaglh`。使用正式登录与聊天 POST HTTP；没有通过内部 RPC 注入问答或伪造工具结果。
- 模型：`codexOAuth:gpt-6.2-sol` / `high`；原生主 session `4adc8324-8ce1-41df-ae6f-5db5dccba7f3`。
- Q1 消息 `95c0ab14a0f446bab4ead88febbb3d5a` 请求当前安装版邀请方式及隐私边界。模型先读取 Inbox，再调用 `skill(name=nanoassistant-docs)`（seq 25），读取随包 `web-im-and-agents.md` / `getting-started.md`（calls seq 33/41）。经工具结果投影后的正文 seq 37/45 出现在后续 request/header seq 39/47 之前；这些正文保留团队准入、私人聊天、PA 两档、本机配对、团队桥接与 Docker 迁移边界。
- Q1 回复 `44b839f929e749ca89968f0674bb9808`：有效邀请注册直接激活、无邀请公开申请待批准、无效邀请不静默转申请；邀请不公开旧私聊、不强制修改 PA 范围。Q2 回复 `2995cd8ebcf54713b84514cf17f777fc`：拒绝后可凭有效邀请恢复，停用不可凭邀请恢复，本人手机使用 10 分钟单次配对码。没有调用设置修改工具。
- `agent_creation(action=options)` call seq 105 / 投影结果 seq 109 实际返回 `defaults.collaboration_scope=team` 与默认说明；普通 daily 团队不是 Solo，团队中当时只有本人也不会套用本机精简默认。大目录按既有机制溢写为可回读文件，投影正文首尾仍保留默认值和含义，模型准确说明了 `team` 默认。
- 用户确认保持默认 `team` 后，`agent_creation(action=create)` call seq 145 / 投影结果 seq 149 返回 `status=created`，新 Agent `f934-context-verifier`、聊天 `c_ytneth`、profile version 1；模型随后 `send_message` 回报成功（seq 153）。正式 GET `/im/v1/agents/f934-context-verifier/config` 回读为 `team`、正确 owner/node，实际 `ROLE.md` 与约定职责一致。没有外部渠道、定时任务或已有记忆导入。
- 根 system/message seq 9 实际包含最终 task prompt：任务归属会话所在团队，公开群可按资格读取，私聊/私密群按会话权限限制，写入要求当前写权限。

### 原始证据与有效性

`/tmp/feat934-context-evidence/live-pa/`：

- `session-final.v4.jsonl.zstd` / `session-final.jsonl`：本轮原生完整轨迹副本；原始路径写在 `session-path.txt`。
- `model-tool-result-seq37.txt`、`model-tool-result-seq45.txt`、`model-tool-result-seq109.txt`、`model-tool-result-seq149.txt`：实际投影给后续模型步骤的手册、选项与创建结果。
- `q1-observed.json`、`q2-observed.json`、`create-confirm-observed.json`：正式聊天接口回读的用户消息与 PA 回复。
- `created-agent-config.json`、`created-ROLE.md`：创建后的产品与本机持久结果。
- `evidence-index.json`、`source-sha256.json`：事件定位、版本摘要及相关源码 hash。

本机 LLM_PROXY 当前未开启 request logging，未为本次验证重启或改变代理；这部分不声称持有 provider 上游 wire 日志。输入核验依据可还原原生请求的 system/message、按 prune 事件投影后的 tool/result、后续 request/header、实际模型调用与产品结果。实际加载的 `web-im-and-agents.md` 与最终 source 仅一个小节标题有差异（“账号、空间与协作权限”→“账号、团队与协作权限”）；正文一致，属于不改变语义的标题收敛，保留证据。其余两份实际加载文件 hash 与 source 一致。

验证助手及隔离服务保留供独立审查，生命周期由主 Agent 集中管理，待依赖现场的 reviewer 收口后随测试资源回收；本 worker 未停服或删除运行现场。
