# Windows 持续回归取证

## 版本与路径

- 独立分支 unit/chore-1090-windows-ci。初始 d1040208c，后续同步至 2e9325081（#874–879）。所有改动仅限 CI、测试及本单。既有 Ubuntu、原生、安装候选和归档条件不变。仅新增 windows_smoke 输出与两个调用；每日路径为已有 develop workflow_dispatch，历史调用示例 [50878625645](https://github.com/Mrchen116/nano-multiagent/actions/runs/50878625645)。合入后的首次每日运行尚未发生。
- 源码模式使用独立根与调试宿主。Windows 计划任务不继承启动 shell 的环境，宿主从版本目录解析桌面根和运行时。链接方案未能加载 IM 入口，改在 w/desktop/dev/src 直接检出并编译，使用同级 versions 目录，复制本次 setup-node 提供的 node.exe。没有安装或打包步骤。
- 夜间安装器以未发布候选为 N，取 GitHub latest 正式桌面安装包为 N-1，校验发布资产摘要。只允许一次性 hosted Windows。模型为本机随机端口，工具走实际收件箱和发信。夜间故障由临时 IM 的 Fastify 钩子定向注入，地址变化用受控旧地址与实际私网新地址。

## 后端六片

[首轮 0b5bcf8f8](https://github.com/Mrchen116/nano-multiagent/actions/runs/51088017815) 出现源码和编译后入口找不到 GatewayHost.exe。补齐两个原生 helper 到 src 和 lib 后，以下为 [ba55d3c04](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 对 2e9325081 产品树的独立 Windows 结果。两次之间上游测试集也有变化，不比较通过率。六片均进入 pnpm test，保留 Vitest 自身 skip 和失败退出，不作任何新增筛除。

| Windows shard 原始作业 | 通过 | 失败 | 跳过 |
|---|---:|---:|---:|
| [1/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783/job/157762927455) | 417 | 52 | 13 |
| [2/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783/job/157762927167) | 362 | 20 | 0 |
| [3/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783/job/157762927069) | 563 | 42 | 2 |
| [4/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783/job/157762927021) | 498 | 85 | 0 |
| [5/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783/job/157762927202) | 387 | 47 | 2 |
| [6/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783/job/157762927076) | 439 | 30 | 1 |
| 合计 | 2666 | 276 | 18 |

与前置修复的交集按套件复核。第 1、4 片的 IM node-rpc 和节点 agent-role 分别 15、3 项通过，第 6 片 model-setup-cold-status 3 项通过。第 4 片 lifecycle 的旧状态清理后出现 Invalid active Windows release identity，configuration-inspection-deadlines 14 项中 2 项失败。第 5 片 gateway-ws-origin 3 项中 1 项超时。另有外部 CLI 测试夹具、权限与路径问题。以上是观察，无逐项产品归因，不在本单改动产品或原测试。

## 桌面与隔离故障

- [旧基线](https://github.com/Mrchen116/nano-multiagent/actions/runs/51089418537/job/157755216266) 合法 LAN 连接 Close 1008，恶意 Origin 完成升级，Solo 90 秒超时。[合入上游后](https://github.com/Mrchen116/nano-multiagent/actions/runs/51090451396/job/157758789570) LAN 两项通过，Solo 仍超时。
- [提供计划任务可发现的 Node 后](https://github.com/Mrchen116/nano-multiagent/actions/runs/51092778645/job/157766906210) LAN 两项通过、Solo 与节点 6513 ms、verify 1309 ms，确认后查询状态 HTTP 503。诊断记录 node offline。后续修订采用上文源码目录结构，按模型面板的 1 秒节奏轮询，不跳过 503。
- macOS 按源码入口编译并运行 node tests/integration/windows-e2e-smoke.mjs，见第 1、2、3 轮收信、挂起后强杀、更替 PID、终态与历史检查。另取同一脚本的 WorkSync、断网和 LAN 段在隔离 macOS 临时栈确认真实 403、400、不同新日志中的健康事件、WS 重连、地址通知、从新 IP 收取第 10 轮和确认清除。独立延迟探针记录 IM 入口阻塞 40038 ms。只作为交叉检查，不代替 Windows 安装证据。
- 日志反例 node --test tests/integration/windows/logs.test.mjs。真实 rejected (400) 格式先失败后通过。预期注入仅限相同事件的有界重试和单次隔离，恢复后复查拒绝总数。上传脱敏日志摘录和事件定位，不上传数据根、会话或数据库。

## Windows 真实执行

- [源码实跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/51098729178/job/157787836238) 在 2e9325081 产品基线上通过。合法同源 stream.ready、异源 403，Solo 与节点 4678 ms，verify/save 2341/3674 ms，冷 Inspector 有配对日志。第一轮 WS 回复 3700 ms。第二轮已运行且模型请求挂起，强杀后 6075 ms 取得新 PID，5801 ms 等到回合终态，第三轮回复 632 ms，历史保留，扫描四份日志无异常。
- [旧包造数试跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783/job/157762927180) 在 PA 创建后遇到测试进程内存耗尽。v2.12.0 未实现 stream.ready，仅旧包造数阶段使用已认证的 ping/pong，仍须核到第一轮实际 WS 回复。日志扫描仅取宿主目录顶层和不跟随链接的节点数据，排除依赖树。[首次带数据覆盖](https://github.com/Mrchen116/nano-multiagent/actions/runs/51102199523/job/157800044027) 通过升级和节点恢复，进程身份校验在杀 IM 前拒绝执行。按 Rust 写入的 entry_path 与 Windows 路径分隔符规范化核对入口、版本和父进程。
- [安装升级实跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/51106536524/job/157815332214) 在 09f8ac05b 产品基线上通过。核验 v2.12.0 的 SHA-256 48a539995568ea17424fde8ed2f54a3e7c5e7e5cf9365a3f1d06d3caa6e6cbc1，升级前后由安装器注册 DataRoot 自动发现同一数据根，版本目录由 06be4acd 切换至 fef0a4af。IM 启动延迟 40001 ms 后可用。保留 PA、节点及第一轮历史，节点强杀后第三轮收到回复，IM 强杀后通过桌面重启恢复，DSH 子进程强杀后回合终止并收到第六轮回复。403 共 8 次请求（含三次退避及批次定位），畸形 400 一次，两次后均确认新健康事件写入 IM。连接真实断开后 622 ms 观察到新连接在线。受控旧 IP 切实际新 IP，确认通知与第十轮 LAN WS 回复，清除提示，扫描四份日志并卸载。

## 组合补验

在 #886 与 #887 合入的 develop@4dad9a8f8 上取本单 0d479cbe9。对 [#889](https://github.com/Mrchen116/nano-multiagent/pull/889) 仅在一次性 runner 中合成测试修订 7cbe7b617，不带其临时诊断工作流，不写入本分支。六个作业均先对比 git write-tree 与本地 git merge-tree 的 e1b026fa57e77e44a8d184430389411f8c352285，再执行与常规夜间相同的构建和完整分片命令。[组合运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408) 于 12 分 51 秒后失败。无新增跳测，无允许失败或重试。

| 原始作业 | 通过 | 失败 | 跳过 |
|---|---:|---:|---:|
| [1/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408/job/157835756854) | 442 | 27 | 13 |
| [2/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408/job/157835757967) | 361 | 21 | 0 |
| [3/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408/job/157835756058) | 583 | 24 | 1 |
| [4/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408/job/157835756796) | 557 | 27 | 0 |
| [5/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408/job/157835756668) | 402 | 38 | 2 |
| [6/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408/job/157835756603) | 454 | 11 | 1 |
| 合计 | 2799 | 148 | 17 |

按测试路径及完整标题去重，前后两次 FAIL 集合大小与各轮 Vitest 失败总数一致。128 项两轮均失败，148 项本轮未再列为失败，20 项本轮才列为失败，其中 6 项在更早的 0b5bcf8f8 已有同名失败。两轮总数 2960 和 2964，不将差集直接视为修复或引入回归。组合结果包括 node-release 18/18、update-process 5/5、node-updater 6/6、gateway-ws-origin 3/3 通过。lifecycle 仍有 5/11 失败，configuration-inspection-deadlines 有 4/14 失败。

#884 修改了 WS 关闭、WorkSync 状态分类和 Inspector 期限判定。403 scope_not_allowed 保持有界处理，400 invalid_event 仍隔离。同步后在 macOS 重建复验完整烟雾及定向注入和换址；[Windows 源码复验](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112957057/job/157837906389) 也通过。桌面作业与六片组合使用同一产品版本，不包含 #889 的测试改动。

[同树安装作业](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112957057/job/157837905639) 再次从真实 v2.12.0 升级到 29671ac0，40,001 ms 的慢启动、历史保留、三类强杀、403/400 单条隔离、健康事件、重连、新 LAN 地址实收回复、日志及卸载均通过。源码与安装作业的临时派发入口只把原作业输入替换为矩阵，不修改验收命令。两者均非正式发布。

## 20 个新增报告的同机对照

以含 #886 的 09f8ac05b 为安全基线，使用同一个临时 Windows runner、两个目录，分别编译后执行相同标题，组合侧再次核对 e1b026fa。过滤仅用于新增失败的独立诊断，六片报告不变。

- [首次对照](https://github.com/Mrchen116/nano-multiagent/actions/runs/51115615257/job/157847269827) 标题转义使选择器实际匹配 12 个。旧 12/12、新 11/12，模型连接重试报 No turn/end for incomplete。
- [补齐其余 8 项](https://github.com/Mrchen116/nano-multiagent/actions/runs/51116850215/job/157851728313) 两边均为 6/8，configuration-inspector 的阻塞插件检查均超过 15 秒，dreaming-timeout-watchdog-settlement 均在清理目录时报 EBUSY。
- 两组共 20 个不重复标题，17 个两侧均通过，2 个两侧同错，1 个仅组合失败。最后一项位于 packages/dsh-integration/tests/model-connection-retry.test.ts:212，嵌套回合断开恢复场景。本次未改动该测试或执行实现，没有足够证据将其归因于某个提交。定向未重现不等于全量修复，组合 148 个失败均保留。

## 接手后的同树对照与修复组合

均为独立取证分支的 GitHub hosted windows-2025 实跑，按原六片完整构建和测试，仅增加 verbose 逐项报告。非已合入修复不计入本单验收。前述首轮失败和 20 个新增报告对照保留。

| 运行和检出提交 | 通过 | 失败 | 跳过 | 未处理异常 | 墙钟 |
|---|---:|---:|---:|---:|---:|
| [默认片内并行 51132986561](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561) · 7923d9639 | 2969 | 32 | 17 | 0 | 14:51 |
| [每片单 worker 51137476209](https://github.com/Mrchen116/nano-multiagent/actions/runs/51137476209) · 7923d9639 | 2985 | 16 | 17 | 0 | 23:56 |
| [含更多专项修复 51150599867](https://github.com/Mrchen116/nano-multiagent/actions/runs/51150599867) · 9522186d0 | 2999 | 4 | 17 | 0 | 26:12 |

首两轮同树 4b8961112，逐项标题、重复次数、分片和跳过清单相同。32 个失败中 20 个转通过、12 个仍失败，另有 4 个新报。21 个测试外层超时有 18 个转通过、3 个仍超时；4 个新报也是外层超时。六片仍并行，最慢作业执行由 13:46 增至 23:52。受托管实例与执行顺序差异影响，只能判断竞争可能有贡献。单 worker 不消除真实失败。相对 [148 项基线](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408)，前两轮分别有 129、136 个明确通过，19、12 个同名仍失败。原 DolphinBench 控制管道未捕获异常不再出现。

第三轮基于 4616ce6ce，叠加 #882@5826d2ae5、#885@bdf65e64d、#889 本地 76b95282c 代码、#890@0e63f6e46、#893@1cfce1bf1、#895@d2e9e3234、#896@823d01d34、#898@3ed470adb。核对四处新增 describe 分组后原 3018 个测试均保留，新增桌面 HTTP 限制、CLI 清理错误两项。此前 12 个持续失败中 11 通过，另一项 configuration-inspection-prewarm 从路径比较失败转为 25 秒超时。此前间歇失败 24 项均通过，另有 3 项复现。以下失败未获本单最新基线通过证据。

- [第 4 片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51150599867/job/157969774136) 的 configuration-inspection-prewarm 用时 25135 ms，model-connection-retry 的 model、tool 两项分别触发 20000 ms 外层超时。不能据超时断定具体停顿点。
- [第 5 片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51150599867/job/157969774295) 的 evaluation-runtime 卡住 provider 准备实测 23836 ms，违反 18000 + 3000 ms 操作上限。未证明后续 usage 及进程退出。四项均在更早的 148 项中出现过，但失败方式有变，第三轮映射为 144 通过、4 失败。

## 接手后的源码及安装复核

冻结点 5826d2ae5，原实施基线 4dad9a8f8。同步 develop@a5a3a7d8e 后在 3e36f3a5c 修改 Windows 夜间后端命令和合同，未加入上述未合入专项分支。原 11 个 CI 作业逐项对照一致，新增项为 windows_smoke 输出和两个调用。#881 的 Mini 调度沿用最新实现。#885 桌面 HTTP 与 #883 节点 RPC 预算、#897 微信状态、#891 评测、#892 文件测试、#894 工具测试和 #888 检查器均在本次基线中。

- 改动前新合同在缺少 --maxWorkers=1 时失败。Windows 专用 11 项、选路与 Mini 合计 205 项通过。按 tooling job 命令执行 Python 507 通过、34 取消选择。Ruff、文档、日志红灯对照通过。未改已有 Ubuntu 命令、矩阵、45 分钟上限、测试断言及失败传播。
- [临时取证 51161971480](https://github.com/Mrchen116/nano-multiagent/actions/runs/51161971480) 入口 92317a05c。两个独立调用沿用原 suite 输入，临时复用文件只取正式 desktop 作业并固定 checkout 到 3e36f3a5c，未调后端矩阵。结果只覆盖此次检出的产品与探针。
- [源码 158009346976](https://github.com/Mrchen116/nano-multiagent/actions/runs/51161971480/job/158009346976) 验证 LAN 同源 stream.ready、异源升级前 403；Solo 和节点 5558 ms、冷 Inspector、PA 角色、首次 WS 回复。节点中断回合 7992 ms 收口，第 3 条消息获回复。诊断扫描四份日志，无匹配异常。
- [安装升级 158009346565](https://github.com/Mrchen116/nano-multiagent/actions/runs/51161971480/job/158009346565) 校验 latest 稳定包 v2.12.0，SHA256 48a539995568ea17424fde8ed2f54a3e7c5e7e5cf9365a3f1d06d3caa6e6cbc1。原址安装候选 5babc53f2fdf，DataRoot、PA、历史及第 3 条消息保留。注入延迟 40013 ms，节点、IM、DSH 子进程中断后继续收到回复，IM 依赖重启桌面。403 定向记录共 8 次请求，含缩批、3 条退避日志及隔离；400 invalid_event 为 1 次。两者均确认后续健康事件落库并在恢复后核对拒绝总数。断线后新 Relay 在线，换址后新 IP 收到第 10 条消息、确认清除通知。四份诊断日志无匹配异常，卸载结束。
- 两个 hosted 作业都是无头产品，模型为本地受控服务。未验收图形界面、外部模型、正式发布或合入后每日实际派发。最新整合的 Windows 完整六片须另行验证；不得用上述组合或桌面作业代替。

## WorkSync 普通 400 漏报与关闭

真实安装诊断仅出现 `Error: invalid_event`，缺少 HTTP 状态。独立审查发现原扫描器可能放过非注入的普通 400。实际 Fastify 请求在旧观察逻辑只产生一条注入记录，漏掉普通事件与游标的 400。03ed2cdef 在安装期复用 IM onSend 直接检查 WorkSync 路由状态，只有注入窗口内命中目标的 invalid_event 可排除。其余 400 留下状态与请求方法，退出检查必须失败且卸载仍执行。未扩大机器权限或捕获请求正文。新测试包括同码其他事件、游标和窗口后同 ID 重放，独立审查还验证了分片和早期 400。

[复验 51166684756](https://github.com/Mrchen116/nano-multiagent/actions/runs/51166684756) 的临时入口 a4bc2ff4c 沿用同样的桌面单独调用方式，两个作业检出 03ed2cdef，基线 a5a3a7d8e。临时分支删除，#882 不包含取证入口。

- [源码](https://github.com/Mrchen116/nano-multiagent/actions/runs/51166684756/job/158025673363) 两项日志与状态反例通过，LAN 同源与异源、Solo 和节点就绪 6155 ms、冷 Inspector、角色、首条回复、强杀后 12798 ms 收口及后续 WS 回复均通过。
- [N-1 安装](https://github.com/Mrchen116/nano-multiagent/actions/runs/51166684756/job/158025673971) 复核同一 v2.12.0 摘要，升级后版本 d9774867d746，慢启动注入 40000 ms。原身份和历史、节点中断和收口、重启桌面后 IM 恢复、DSH 中断恢复均通过。两类故障分别获 8 次 403 和 1 次 400 响应，后续健康事件均确认，断线后 935 ms 新 Relay 上线，换址后第 10 条消息收到回复。四份日志扫描无匹配异常，未触发非预期 400，正常卸载。

## 第四轮组合取证

[51170897105](https://github.com/Mrchen116/nano-multiagent/actions/runs/51170897105) 以 develop@a5a3a7d8e 叠加 #882 本地 03ed2cdef、#889@320b44182、#890@6120f5ad4、#893@1cfce1bf1、#895@8c1695859、#896@823d01d34、#898@8571f5fb5、#899@7b8aec459。各片固定检出 63f74793e，树 5154b96f4，校验与 Windows nightly 同参、另加 verbose 输出。完整六片一次运行耗时 23 分 12 秒。通过 3002、失败 4、跳过 17，未处理异常 0。

逐条核对第三轮 3020 项的路径、标题、重数、分片和跳过均保留，另有 3 项新增。上轮四项、原两轮重复的 12 项及更早 148 项均实际通过。#890 相对 tar 路径与 Git Bash 转发、#892 安装器、共享桌面管理测试通过。模型和工具停机恢复分别 10005、10127 ms，原 prepare 时限场景内部计时 18138.727 ms。保留本轮其他失败，不能据此归档。

- [片 5](https://github.com/Mrchen116/nano-multiagent/actions/runs/51170897105/job/158040146588) 的 evaluation-runtime 新增延迟 EOF 用例内部计时 23072.499 ms，违反 21000 ms 操作上界。另有 global-child-tools 轮询 child-reading 标记时未读到 yes，尚未进入撤销与保留能力断言。
- [片 6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51170897105/job/158040146394) 的 personal-contact-blocks 迁移重开和 custom-acp-main-runtime 各自触发 15 秒外层超时，实测 21178、28468 ms。前 3 轮均通过，同片相邻出现。IM 文件与第三轮相同，缺少可确认的分阶段归因。

此轮为未合入修复的组合观察。实际正式六片仍须等待相关修复与主线程协调后，在最新 develop 同步版本上执行。

## 第五轮组合与桌面复核

[51190505750](https://github.com/Mrchen116/nano-multiagent/actions/runs/51190505750) 使用 develop@ae1e0df01 和 #893@1cfce1bf1、#895@8c1695859、#899@776c29aa3、本分支 2e7f31eb6。联合提交 e9a202001 与八个作业实际检出的 f3bd4a010 树均为 cffd9708c4e4fb19a8dbced3f99a1a1dc8c6ceb9。之后 develop@174e2a58c 合入 #893，复核该步骤树与实际合入树相同。临时入口 d5f0b67d6 直接调用两个 suite，增加固定检出、后端树校验和 verbose。一次运行 27 分 54 秒，临时分支已清理。原生旅程采用本地受控模型和无头宿主。

- [源码](https://github.com/Mrchen116/nano-multiagent/actions/runs/51190505750/job/158108057815) 通过同源与异源、Solo 与节点 6185 ms 就绪、冷 Inspector、角色和首条回复。强杀后 10814 ms 收口，收到第 3 条回复。
- [安装](https://github.com/Mrchen116/nano-multiagent/actions/runs/51190505750/job/158108058340) 校验同一 v2.12.0 稳定包摘要，原址升级 efd38c44，慢启动注入 40006 ms，身份和历史保留。节点和 DSH 中断后分别 9246、8323 ms 收口，IM 经桌面重启恢复。403 与 400 分别 8 次、1 次，后续健康事件均确认。新 Relay 919 ms 在线，换址后收到第 10 条回复。各旅程扫描四份日志无匹配异常，正常卸载。
- 六片 3005 项通过、1 项失败、17 项跳过，未处理异常 0。与第四轮 3023 项的路径、标题、重数、跳过和分片一致。原 148 项、前两轮重复 12 项及仅一轮失败的 24 项均通过。[片 5](https://github.com/Mrchen116/nano-multiagent/actions/runs/51190505750/job/158108058357) 子任务读工具 11047 ms，延迟 EOF 下 18003 ms 发起取消，18020 ms 退出，prepare 内部 18030.562 ms，满足原 21000 ms 上限。[片 6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51190505750/job/158108058414) IM 迁移重开、ACP 各 593、1949 ms。上轮四项均通过。
- [片 1](https://github.com/Mrchen116/nano-multiagent/actions/runs/51190505750/job/158108058373) 的 apps/im-server/tests/messaging-model-invariants.test.ts 第 100 行消息去重、权限卡、广播和旧库升级用例 23898 ms，触发 15000 ms 外层超时，退出 1。前四轮分别 4597、6130、4727、7179 ms。IM 文件与第四轮相同，缺少阶段耗时，须分开观察真实消息操作、文件库初始化、重开与清理。维持阻塞，未重跑、未更改时限或断言。

## 第五轮第 1 片补验

- [单文件诊断](https://github.com/Mrchen116/nano-multiagent/actions/runs/51196618889/job/158128885068) 固定检出 f3bd4a010。原文件 4/4，原失败用例 4848 ms。随后在隔离 runner 上仅增加 33 行标记，无删除，完整文件 4/4，目标用例 5233 ms。保留 15 秒时限，正常 CI 不携带计时标记。
- 分段样本含 31 个计时点。建立真实消息环境、发布、权限卡和关闭合计 48.358 ms，含发布 5.970 ms、建卡 3.660 ms、拒绝 1.824 ms。旧文件库建表 4817.689 ms，占该样本 92.16%，填充 178.008 ms，重开迁移 128.828 ms，关闭和删除 46.637 ms。10 条断言依次通过，涵盖唯一行、去重键、唤醒、双广播、建卡后唯一、可见、拒绝后唯一、不重投、保留旧重复行和在途消息去重。首测没有阶段计时，不能反推原超时发生位置。
- [首次完整第 1 片补验](https://github.com/Mrchen116/nano-multiagent/actions/runs/51197473950/job/158131783902) 同树，树校验和构建、helper 均通过。GitHub 按 45 分钟上限取消，测试步骤缺失退出码，作业日志 404，整次和 attempt 日志包为空。无法确认执行到哪一项。独立审查维持阻塞。
- 主线程随后明确授权在同步版本上再运行一次。[同步后完整第 1 片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51208312989/job/158168321702) 使用临时取证入口 813f44d30，检出 0018490ee，树 6d02485bec5027e670aad19ccd2ae1348b03b289，镜像 20261213.340.1、四个 Action 版本与第五轮一致。原命令 `pnpm test --shard=1/6 --reporter=verbose --maxWorkers=1`，45 分钟上限，作业 1002 秒，测试步骤 849 秒。95 个文件通过、1 跳过。469 项通过、13 跳过，逐标题、重复次数与跳过清单一致。唯一结果变化为目标用例 4662 ms 通过。未报告未处理异常。
- 联合证据采用本次第 1 片与第五轮第 2–6 片（2537 通过、4 跳过），合计 3006 通过、17 跳过，跨两次运行。保留第五轮首测失败和首次补验取消。未将重试、过滤或入口写入正式工作流。
- 本地同步后 206 项 Windows、选路和 Mini 合同，2 项日志反例，以及 tooling 原命令的 508 项通过、34 项按原配置排除。Ruff、文档检查通过。原 11 项作业保持不变，本分支实际选路、文档、iOS、桌面、Mini、IM、Web、手工派发的 8 组对照仅新增 Windows 输出。
