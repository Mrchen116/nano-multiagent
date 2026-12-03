# gateway - Global Agent Delta Specification

> Target: `docs/specs/gateway/global-agent.md`

## MODIFIED Requirements

### Requirement: Agent 可搜索并回查允许访问的聊天历史

主 Agent 能在当前可访问的 IM 已同步消息历史中，按零向量双语词法查询（SQLite FTS5 `porter unicode61` 配合中英双语预分词及精确子串兜底）、可选同义/跨语种补充表达（`alternates`，至多 6 条，经 RRF 融合）或多个线索（`keywords`）搜索，并组合聊天、发送人和时间范围；可按相关性（温和兼顾近因，团队真人与数字员工发言平权，仅 `system` 系统通知降权）或最新时间排序，未指定时间不默认排除旧历史。搜索默认返回围绕命中位置截取的轻量预览片段，完整正文与前后文继续通过 `read_messages` 获取；结果保留实际发送者、来源、时间和可继续读取的定位，权限与 Inbox 消费语义沿用现有规则。

#### Scenario: 多线索、双语词法、可选 alternates 融合与准确文本
- **WHEN** Agent 根据用户的中文双字词、英文词形/连字符变体、准确编号/邮箱/URL，或在 `query` 外附带可选 `alternates`（至多 6 条非空同义或跨语种表达）回溯历史
- **THEN** 单条查询表达按词元与精确子串兜底命中中英文及词形变体消息，多线索或 `alternates` 各自独立召回并经 RRF 融合排序；高区分度核心词命中排在仅命中高频常见词的长回复之前，默认相关性排序在不新增复杂时间参数的前提下温和兼顾较新消息，且较新弱匹配不会仅凭时间压过较早的明确匹配
- **AND** 默认相关性排序中，真人与其他数字员工及 Agent 自身的发言处于同一平权档位（长回复依靠相关性长度归一化自然抑噪），仅 `system` 系统提示类消息排在同等相关度的正常成员消息之后
- **AND** 卡片初始视图中的公开文字参与匹配。命中后返回完整卡片及其来源；传入不合法 `alternates`（非字符串数组、超 6 条、含空白串、与 `keywords` 同时提供、缺少 `query` 或用于非 `search` 动作）时拒绝并报参数错误

#### Scenario: 最近和筛选
- **WHEN** Agent 按聊天、发送人和时间组合条件搜索并选择最新优先，或仅按参与者/时间范围无查询词筛选
- **THEN** 返回符合全部条件的消息，较新结果在前（`system` 系统通知仍排在同等相关条件正常成员消息之后）；不指定时间时较旧匹配仍可查到；Dreaming 附带 `memory_after`/`memory_cutoff` 时仍在排序和分页前严格执行截止时间版本过滤

#### Scenario: 来源和前后文
- **WHEN** Agent 找到相关消息并按结果定位回查
- **THEN** 它能辨认真正的发送者和来源、通过 `read_messages(message_id / around_message_id)` 取得原消息完整正文及同一聊天的前后文，并保留个人助手的可读来源和主人可读性事实

#### Scenario: 分页与当前权限
- **WHEN** 结果需要继续读取（含带 `alternates` 的续页或升级前已发出的旧版分页游标），或结果来源的权限在续页前被撤销
- **THEN** Agent 可继续查看允许访问的快照结果（新分页快照完整保留 `alternates` 条件，既有旧版游标向后兼容）；不可再访问的内容不再返回，权限变化不使其他仍可访问结果被误认为已查完

#### Scenario: 完整与分段消息及搜索片段预览
- **WHEN** 搜索或回查返回完整消息、因结果预算按分片返回消息的一部分，或 `search_messages` 命中超过 `1,200` 字符的长消息
- **THEN** 完整内容无需重复的完整状态标记（模型可见输出继续省略冗余 `complete_message` 字段）；分页分片内容能通过分片标记辨认是否需要继续读取及前后缺失范围
- **AND** `search_messages` 命中超过 `1,200` 字符的长消息时，默认围绕命中位置截取不超过 `1,200` 字符的轻量预览片段（裁剪处加省略号并标记 `snippet_truncated: true`），使单页 `24,000` 字符预算能稳定呈现多条不同命中，且该预览不被指令留存层误判为完整人类指令或畸形分页分片；需要全文时通过 `read_messages(message_id=...)` 完整读取
- **AND** 同一页收到的同一消息正文和附件描述保持顺序，完整取得附件描述不等同已读取附件内容；纯 UI 消息作为一条完整消息返回卡片内容与来源，正文和附件可为空

#### Scenario: 结果为空或历史不可用
- **WHEN** 已同步 IM 范围内没有匹配，或查询/所需来源不可用
- **THEN** Agent 能区分空结果与未查全或查询失败；已同步范围不被表述为外部平台全部历史

### Requirement: Global 的话题按一等 target 独立收发，未关注的话题不进 Inbox

Global/PA 不按话题新建主 session，但 Agent 工具侧将话题作为一等 `target`（`<chat_id>:<8位短消息id>`），Inbox 按 `target` 拆行且不带正文 preview；原聊天发现、只读查/搜、话题关注与受保护附件下载分别由 `conversations`、`read_messages`、`search_messages`、`threads`、`download_attachment` 承担，所有需由 Agent 填写的原子编号长度不超过 8 位（其中原生附件在保留原 `url` 以兼容内联图片、PA 转发与前端展示的同时，附加 `<= 8` 字符 `attachment_id` 如 `a_xxxxxx`）。

#### Scenario: 未关注的群话题没有 Inbox 行
- **GIVEN** Global Agent 没有关注该群话题，消息也没有 @ 或引用它
- **WHEN** 话题里出现新回复
- **THEN** Inbox 不增加这条消息，十分钟背景里也没有它

#### Scenario: 话题在 Inbox 中按独立 target 呈现与消费
- **GIVEN** 同一群的主时间线和已关注话题各自有未读消息
- **WHEN** Global Agent 收到唤醒通知或调用 `inbox(check)`
- **THEN** 主时间线 `c_xxx` 与该话题 `c_xxx:yyyyyyyy` 各占一行，均不带消息正文 preview，可分别独立调用 `inbox(read, target=...)`
- **AND** `inbox(read)` 按三维预算分页（单页最多 20 条、文本 8000 字符、图片 4 张，始终至少返回第 1 条），避免高频纯文本群聊被迫逐页空翻
- **AND** 仅首次进入陌生话题（或压缩后首次回来）时附带一次根消息、有限条最近回复与显式截断标志；持续跟进时只交付新消息本身

#### Scenario: 显式 target 落点与话题级复核
- **WHEN** Global 接下一件需要确认和结果的请求，并以 `send_message(target="c_xxx:yyyyyyyy")` 发出确认和结果
- **THEN** 这些消息只出现在该话题；传入主时间线 `target="c_xxx"` 则发往主时间线，宿主不静默改写目标
- **AND** 向话题发送前的 `held_for_revalidation` 复核仅检查该话题自身是否存在未读高优消息，不被主时间线或兄弟话题的新消息误拦
- **AND** Global Agent 通过 `read_messages` 持久读到且已完整返回的纯文本、已核准、无风控提示的未读消息，同步核销对应 `inbox` 未读条目，不再触发重复 `held_for_revalidation`（含图片附件、多片拆段、私密交互背景或 PA 风控警示的消息仍须走 `inbox(read)`）

#### Scenario: 历史读取与搜索透出话题地址，Agent 可管理关注
- **WHEN** Agent 调用 `read_messages(target="c_xxx")` 读主时间线、调用 `read_messages(target="c_xxx:yyyyyyyy")` 读话题、或调用 `search_messages` 命中话题回复
- **THEN** 主时间线有回复的根消息带 `thread: { target, reply_count, latest_at }`；读话题返回根消息与回复；搜索命中话题直接返回话题 `target` 与围绕命中位置截取的轻量预览片段（超长消息标注 `snippet_truncated: true` 并可继续用 `read_messages(message_id=...)` 拉取完整正文）
- **AND** Agent 可通过 `threads(list/follow/unfollow)` 查看或管理关注；取消关注时话题内留一行人类可见提示，后续再被 @ 或引用自动恢复关注并附带提醒
