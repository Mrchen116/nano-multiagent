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
