# 网关回归记录

## 版本与执行方式

- 工作基线 5db464017，设计阶段到此版本的变更没有触及 IM、对端或库存实现。同步 46df09d70 后的运行版本 e773a2605。随后整合 f37fc36b3 得到 71c9c125d，新增内容只涉及生产隧道运维与其验证，不改变本单任一入口。
- 本机使用 Node 24.22.1、pnpm 11.7.0、Python 3.12.9。独立 worktree，pnpm install --offline --frozen-lockfile 复用 968 个包，前端 npm ci 使用已有缓存。基线全仓 pnpm build，候选按改动重建 @nano/im-server，同树编译 Node。每批 Vitest 使用根目录 pnpm exec vitest run --maxWorkers=1。可复现文件分组与审查场景见 [设计 Runbook](../design.md)。
- 无数据库迁移、部署、配置改写或外部模型调用。单机实测覆盖本机 Node 和 IM 路径，受控提供方只用于生成可核对的回复。Windows 预算分支由受控时钟覆盖，原生平台结果单独看 PR 检查。

## 连续领域提交

| 提交 | 范围及验证 | 结果 |
|---|---|---|
| 6899d947e | 真实用户流、Origin、LRU、联系人、租户、在线与权限。新增 64 KiB 允许、超一字节关闭并释放的边界 | 首轮 4 项发现遗漏读取可见会话的导入，修复后同组 8 文件 44 项通过 |
| 54eb71a22 | 注册 ACK 与相邻心跳、替代连接、迟到、在飞数、字节、出站积压、生命周期、配置和 WorkSync，含发布样例及真实补传 | 12 文件 153 项通过 |
| 409944571 | 外部回执、中继、健康、聚合与重试。范围撤销时迟到 sent、read、sent 单调补记，已确认跳过时不补记，两种中继保持取消 | 新增两例在拆分前后均通过，拆分后同组 10 文件 32 项通过 |
| 0fd85e1c5 | 任务写入与暂停排序、授权、上下文撤回、PA 和真实任务命令 | 9 文件 67 项通过 |
| 3525e2258 | 实际分发与双路由库存、配置边界、聊天、权限卡、轨迹、Channels 和 PA 对端 | 14 文件 81 项通过 |

以上批次存在重叠，不相加作为唯一测试数。新增测试文件分别为 26、48、116 行，原有两个库存用例仅增强。核心文件 642 行，七个新增模块依次按名称为 190、538、120、361、189、373、175 行。

## 静态和协议核对

- pnpm typecheck、pnpm check:client-contracts、pnpm check:ios-runtime、pnpm inventory:contracts --json 均通过。比较基线和候选，真实挂载路由和 RPC 声明相同。按网关文件组、边界、角色、具体操作去重，两边均为 42 项。快照及到期命令在实际分发各保留一次，移入任务模块的二次判断不再被算成额外提供方。两个失败路径共用同一条消息调和发布，三类回执共用同一个事件发布。两个动态 WS 监听由内联回调改为逐连接的 message 方法。包导入次数随拆分改变，移除无引用的 sortedJsonAscii、interactiveResponse。
- 库存负例在内存中删掉真实 agent.config.boundary 选择分支，保留生命周期判定同名字面量，断言仍报 missing IM dispatcher。正例从完整生产树扫描。未改脚本、传输登记或 CI。
- 初次未设比较基线时，测试行数检查默认使用 origin/main，包含 develop 上的历史测试。按 PR 目标运行 GITHUB_BASE_REF=develop python -m pytest -q tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py，18 项通过。
- 真实 WS 向基线和候选发送单个左花括号，均返回解析器错误文本。向两者发送 payload 为数组的 heartbeat 均返回 invalid_message。前者与长期契约有既存偏差，不新设兼容规则，不固化引擎报错。

## 跨进程证据与边界

脚本 scripts/e2e-critical.sh 选择 gateway_im_resilience、create_agent_via_im、permission_approval、token_usage。首次前端冷构建触发 90 秒超时。用原 scripts/e2e_ui.py 预构建后同组 5 项中，真实 IM 重启恢复、聊天与 Work 用量 2 项通过。另 3 项失败，分别追到以下条件，原用例没有计作通过。

1. 两条审批路径在 tests/e2e/critical_paths/_im_client.py 的 connect_ws 无正文 POST 取票，得到 415。以 5db464017 导出的 IM 与候选做同一已登录请求对照，两者均拒绝无正文，发送 JSON 空对象均为 200。独立客户端复用同一真实 IM、Node、DSH 与审批 recording fixture，按现行契约取票，收到 permission.request 后分别批准与拒绝，均收到 permission.resolved 和 message.completed。批准产生预定内容的文件及 user_allow，拒绝无文件且为 user_deny，标记从公开历史读取。
2. 首次能力目录请求在本机高负载时 504。重跑通过目录与预览，创建请求返回 422。原客户端显式指定 single_thread，现行 singleThreadCreationEnabled 为 false，实测返回 single_thread_creation_disabled。改走支持的 Global 创建后，旧用例仍检查过时的工作区角色文件。按 agents-nodes 契约对照私有 Agent Home 的 ROLE.md 与公开角色读取，两者相同，重启后角色和列表可见性不变。
3. 重启连续性另用隔离配置中原有的单线程助手。创建预检也会访问 recording provider，第一次聊天的回复实际是 ACK-2，直接等待固定 ACK-1 曾超时。以用户输入关联原始请求序号后，实测重启前两次、重启后一次公开聊天回复。用终止时间之后的新心跳确认同节点重新注册。第三次原始请求保留前两次文本、回复、消息前缀和工具列表。此项验证已有会话延续，未声称新建单线程可用。

上述补验只修正仓外验证客户端的请求和观察点。原 Python 驱动在本单授权范围外，建议另单按当前 ticket、创建模式、私有角色和实际请求序号更新。所有超时、权限、协议检查与原断言保持原状。

## 独立连续旅程

独立审查提出上面的两段观察不能证明新建的同一助手在同一会话跨重启继续工作。针对这个缺口，独立审查者在 71c9c125d 的同版 IM、Node、DSH 上重做完整旅程。先按当前契约预览，从公开入口创建 Global 并校验私有角色、角色 API 和可见列表，随后在同一会话对话两轮。终止节点后用新心跳确认重新注册，核对同一助手和角色，再发第三轮。

首跑能力检查 504，节点日志指向原有 20 秒启动期限。资源协调后再跑，第一次录制模型只看 Inbox 摘要没有读取正文，60 秒内未见公开回复。第三次按实际模型请求执行 Inbox 读取，按输入标记和目标调用 send_message。三轮公开回复来自同一身份。最后一次实际模型请求规范化后共 17 条消息，保留此前完整 11 条前缀、前两轮回复、按序输入、角色和工具列表。原时限和产品代码不变，隔离现场已退出。该证据验证真实产品交付及上下文，不推断外部模型表现。

复核时可在锁定依赖和构建完成后沿用 tests/e2e/critical_paths 的 recording 栈，选中支持 Global 的模型夹具。每次读取带本轮标记的 Inbox，按来源会话发送含相同标记的回复。记录公开返回的消息 ID 和发送身份，以最近一次请求的完整前缀核对重启前后内容。仓外留存本轮驱动、脱敏摘要和原始运行日志，不把运行数据写入仓库。

## IM 全量与补验

在受审树执行 `pnpm exec vitest run --maxWorkers=1 --reporter=verbose apps/im-server/tests`。195 文件中 194 通过，1 个文件有失败。1,036 项中 1,029 通过，7 项失败均来自 e2e/relay-recovery.test.ts。5 项在 e2e/helpers.ts:108 的 10 秒子进程启动等待到期，2 项触及 15 秒用例时限。当时本机负载显著升高，按资源协调暂停调度再恢复。保留全部首次输出，不能用包含暂停的墙钟作性能样本。

同一受审树不改代码、超时、断言和 worker 数，单跑完整 relay-recovery.test.ts，9 项全部通过，耗时 14.47 秒。首轮的七项失败均有对应通过记录，不能把两批结果相加或声称单次全绿。全仓 pnpm test 由 PR 后端六个分片执行，避免本机高并发下再起一套全仓进程。原生和 Windows 以本 PR 适用检查为准。
