# chore-961 跨端场景检查审查

## 范围与版本

- 需求与方案见同目录 motivation.md、design.md。范围为维护者门禁、验证脚本、CI 和相关测试。
- executed_base 为 82e605000，首轮审查 fdf9ee368，修正后 validated_at 为 5f3313964。独立代码审查者为 review，首轮 full，复审 closure/delta。
- effective_base 为 82e605000，effective_through 为 5f3313964。交付前同步时 develop 未推进，复核 #737–743 新装、统计和引擎保证。收尾仅移动归档与补充证据。
- 整体结论为 Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 找人、共享契约和豁免 | change-code-review 独立审查及复验 | pass | 19713f034 一阶父差异命中 people/iOS，原脚本放行。d9c0358c3 命中 creation/iOS、settings/Web 和 settings/iOS。测试覆盖占位理由、隐藏表格、无关 Swift、生成物和有效保留。 |
| 按影响选择测试 | change-code-review 独立复测 16 项 | pass | 单改 PeopleAPI、contacts-api、im-agent-config-api 触发 Web、iOS 及对应缺失项。聊天列表和纯文档无新增旅程。回放 #741–743 不开启旅程，#740 涉及联系人契约，需核对未改端的理由。 |
| Web 与原生结果 | change-code-review 复核日志与 xcresult | pass | Chromium 在真实 IM 按姓名搜索并打开资料。iPhone 17 Pro 模拟器在隔离 IM 找人、填写 Atlas、提交、看到创建成功。IM 收到 codex、自动签名意图并持久化引擎。回执与仅 Codex 可用的节点目录受控。 |
| 保存及统计授权 | change-code-review 复核日志与实现 | pass | 账号签名 PATCH /me 首次注入 503，保留草稿且不显示成功，重试 200 后 IM 签名为 Atlas。开启及撤回同时核对本人和团队结果。助手 /config 由 Web 组件、Swift 草稿/冲突与服务端用例覆盖，未实测原生完整助手编辑。 |
| PA 工具、代建与帮助 | change-code-review 复核 DSH 请求与 IM 用例 | pass | 模拟模型端收到的工具、实际加载的管理 Skill、随包创建 Skill 与手册约束，结合 IM 代建可用引擎、自动签名、只读审批和切换测试。此处不验证真实模型理解或 CLI 执行。 |
| 现行契约 | change-code-review 独立校对 | no spec delta | 维持 ios-client、agents-nodes、personal-agent、usage-telemetry，未改变产品信息、协议或部署流程。 |

## Findings 与关闭

- R1-1 已关闭。首轮漏掉 Web 和原生发请求的文件。5f3313964 将两端请求入口纳入同一映射，增加单文件选路回归，复验时整单豁免仍会报告未覆盖端。
- R1-2 已关闭。首轮原生只填写草稿。5f3313964 补上实际点击创建、成功界面、服务端收到的参数和数据库断言。复跑识别系统保存密码浮层和合成节点的功能依赖，限定处理系统提示，明确节点无任务工具的默认选项。未改产品逻辑。

## 证据定位

工作树本机 .e2e-961/README.md 索引原始日志与 verified 下的六张截图及最终 xcresult，不提交运行数据。journey4.log 对应最终改动已写入、提交前启动的模拟器构建，内嵌 revision 仍是 fdf9ee368，启动后原样固化为 5f3313964。浏览器、PA、组件及单测在前一实施版本运行，后续只改选路、独立旅程分支和文档，没有改被测产品。Web 组件 119 项、IM 和 PA 27 项、XCTest 395 项中 1 项仅真机文件保护跳过、Swift Testing 72 项、独立 XCUITest 1 项，均无失败。Python 工具 335 项与依赖构建的 21 项通过，Ruff 和文档检查通过。

复现历史样本用当前分支执行 `python scripts/check_platform_parity.py --base-ref '19713f034^' --head-sha 19713f034 --head-ref codex/feat-951-people-profiles`。改用 `d9c0358c3^1`、`d9c0358c3` 和 `codex/bugfix-953-agent-creation-consistency` 可检查 #738。仅回放改动列表及当前归档矩阵，报告需要复核的端，不能推断当前已合入版本仍有相同缺陷。

## 流程收口

- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta
- 关键旅程录屏：仅改开发检查，未改产品 UI，不适用。
- 资源回收：临时 IM 和浏览器已退出，已核实独立模拟器删除，构建现场已移出工作树，保留本机证据和 PR 工作树。
- 交付范围：Draft PR 至 develop，远端结果以 PR 检查为准。未验真机、实际订阅或发行链路，不合入、不部署、不发布。
