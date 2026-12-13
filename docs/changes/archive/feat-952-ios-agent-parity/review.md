# feat-952 原生 iOS 对齐审查

## 范围与版本

- validated_at: 143798028
- effective_through: 1de0309f1
- 合入检查已刷新 origin/preview/desktop-solo-all-phases，目标仍为 95b3b1d85。候选以 1de0309f1 为基础，仅补归档与现行规范。无目标增量。共享服务的 people、contacts、me 和助手配置契约不变，原审查覆盖目录、私聊、深链及管理权限。

- 需求与边界见 spec.md、design.md 及 specs/im/ios-client.md。仅原生客户端与测试。团队和个人使用继续遵循现有服务授权。
- executed_base 与 effective_base 为 preview 的 95b3b1d85，代码审查首版 fa9009605，修订 186ec6c38、eb60efddb。最后 143798028 将签名输入的同一编辑函数包在 Binding 闭包中，消除编译警告，未改变取值、动作和视图布局。
- 对照按相同隔离团队、账号、设备与系统采集，不与 Web 截图混用。旧版没有对应页面时列原入口。模拟器用实际 App、IM 与 Gateway，测试人物和消息为样例，未连接生产。

## 审查结果

| 问题 | 执行者与方式 | 判断 | 证据与边界 |
|---|---|---|---|
| 归属、公开助手、PA、签名、写入、导航和 delta | ios952review 独立 change-code-review，已复核关闭 | pass | AgentDirectoryTests、InAppIMLinkTests、AgentContractsTests、PeopleProfileTests，核对权属优先级、访客不加载管理配置、真人清空与缺省、助手自动和手写意图。两项 P2 关闭后通过，最后一次视觉改动亦经补验。 |
| ID 与离开保护 | 实施方原生 XCUITest | pass | CrewdenParityUITests.testCreateIDFollowsNameUntilEdited，模拟器输入 Atlas、修改 ID、滚回名字并修改、取消和放弃。NativeAgentIdentityTests 补充中文、空值、手填和路径。 |
| 截图与操作 | 实施方实测 | pass | 基线 95b3b1d85，新版同事列表与账号分别实拍，管理与对话见 eb60efddb 的 PeopleJourney、DraftJourney。16 页 Compare 和原图单独交付。 |
| 手机信息布局 | ios952journey 独立 frontend-experience-review | pass | 16 组截图、同事和访客入口实测 |
| 查找与草稿保护 | ios952journey 独立 product-journey-review | pass | ux4 至 ux9 与两段录屏 |

## Findings 与关闭

- P2 资料保存期间提交后继续输入会被旧响应覆盖，头像响应也可能移动签名基线。186ec6c38 保存期间禁止继续编辑，头像操作只合并版本。
- P2 只换运行电脑会漏掉离开确认。186ec6c38 比较初始与所选节点。
- 模拟器发现同事行无法打开。3f91ca779 使用滚动列表与原生导航链接，重新验证本人、同事、访客资料。私聊标题的整行点击和能力说明在 af5c3b573 更新。
- 测试输入 ID 后键盘影响上方名字的点击，改为模拟用户滑回顶部，最终用例通过。未降低 ID 与放弃确认断言。

## 流程收口

- 开放问题：无

- 独立 UI 和产品旅程审查 ios952journey，eb60efddb，Approved。审查者通过 iPhone 17 iOS 26.4 的真实 App 操作同事 → 陈禾 → 编辑资料、林晓 → 设计搭档 → 管理人林晓。确认访客无管理、离线状态仍可识别。查看了原始对照图、标题名片和草稿恢复录屏。ux4 至 ux9 为复核人实际截图。
- 整体审查 Approved，无开放 finding。最后一次闭包等价改写保留同一入参与同步执行，画面和流程判断不受影响。对照用 eb60efddb 的 16 组原图。未独立实测 Solo、撤权、AI 生成、真实持久化写入、真机和线上服务。未演示原生尚无的独立轨迹查看器，关联执行沿用原生已有详情。
- 用户已审图并授权合入预览分支，完成规范归并及归档。未安装真机或部署。
- 143798028 的原生 build-for-testing 和 scripts/build.sh unit-test 均成功。XCTest 379 项中 378 通过，真机文件保护跳过 1 项。Swift Testing 71 通过。额外 UI 用例在 eb60efddb 通过。HTTP transport、客户端契约生成校验、头像边界和 git diff --check 通过。
- 已回收隔离 daily IM、Gateway 与测试专用模拟器。对照、原始截图和旅程视频在 feat952 交付目录，不随代码提交。
