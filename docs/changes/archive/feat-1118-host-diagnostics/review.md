# feat-1118 桌面本机运行提示与恢复入口审查

## 范围与版本

- [需求 S1–S5](spec.md)、[设计](design.md)、[增量](specs/im/desktop-client.md)、[实施验证](M1-diagnostics/evidence.md)。
- 首轮 executed_base 4919df5ab1c8bfff4f0d5fbfba6c8c9569abc14b，validated_at 3a1b61cc01c6ed19d00688f6dc86e2a2edc2b164。原始基线 ccb5c8d88 到 #905 只影响原生 iOS 聊天及其归档。
- 组合 executed_base eaeff601a457164456e6f17545aeaef71d735584，复审 validated_at f1565aee7c59d831dc8b660e17ed233fb18ed1b0，闭环 validated_at e5672ef7cf237a8ef3f0a9bacc5744780b5399e5。
- executed_base: `eaeff601a457164456e6f17545aeaef71d735584`
- validated_at: `e5672ef7cf237a8ef3f0a9bacc5744780b5399e5`
- effective_base: `eaeff601a457164456e6f17545aeaef71d735584`
- effective_through: `e5672ef7cf237a8ef3f0a9bacc5744780b5399e5`
- 之后仅相同契约归并、证据与归档。
- 整体结论 Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| S1–S5、权限、最终契约 | change-code-review，独立 hd_code，full、patch、closure | pass | 宿主授权和 epoch、管理桥 owner/node/PID、旧版本和监督缺省、真实套接字及字段裁剪。R3 独立复跑 20/20，实查跨草稿交错、同草稿旧请求、取消与普通错误释放、匹配成功。镜像与实现一致。 |
| #908 组合 | change-code-review，独立 hd_code，集成 | pass | 冲突在 relay-session.ts 的导入和状态回调，保留先取消旧注册等待再观察连接状态。每次注册独立退避，1 至 30 秒、停止取消、旧注册不能开启 Work、当前注册连接恢复才清理。未修改上游调度类和运行时恢复。 |
| S1、S5 真人可操作路径 | product-journey-review，独立 hd_visual，full 与 patch | pass | 隔离 macOS WKWebView。经我的电脑页发现 Gateway 断连，复查后未误清；打开并关闭代理设置，不保存。R2 断连 29.282 秒后注册，第 38 秒已恢复。原件 r2-cn、r2-proxy.log、r2-journey.md。1008 连续拒绝首轮 after-policy 对照 before-policy，冷却说明拒绝且不可手动重连，恢复后消失，普通限流原提示仍在。 |
| S1–S5 可辨认、可操作和语言 | frontend-experience-review，独立 hd_visual，full 与 patch | pass | 原生宽 900、1280 观察中英文，800×840 Chromium 夹具观察隔离计数、同步等待、配置冲突、旧版 owner、epoch 更换、无目录项指引和离线。r2-fixture.log 及 r2-fixture-zh/en 图，实际点击目标为对应助手页和本机创建页。未提交真实配置或重放工作记录。 |

## Findings 与关闭

- R1 代码与界面均为 Changes Requested。旧版 owner 判定、工作区换代失效、旧监督冲突在重进页面时再次出现、撤销时目录缺席、不可调度仍称正在重试、创建预览没有对应入口与可辨认链接已在 943dc035d 修复并于 f1565aee7 独立确认。冲突复查只记录当前范围内已核实解除的旧提示，不改变宿主监督或对进程发送信号。新 inspect 冲突优先。
- R2 代码为 Changes Requested。两个草稿交错时迟到的真实超时仍被另一草稿覆盖，独立复跑含新反例 19/20。e5672ef7c 按在途草稿隔离，结算释放，只向界面暴露最近一条匿名创建预览原因。R3 闭环 Approved。无存活 findings。
- 初次隔离附加沙箱使系统进程出生检查不可用，保留该检查，桌面改用干净环境、独立 HOME、独立根和单独应用壳并核实回环连接，IM 与代理继续限制外联。R2 录制结束指令收到流已停止错误，保留非零脚本结果，原片已记录恢复后约半分钟，完整解码并核对时间戳和片后截图。
- 本地未实测 Windows WebView2、安装包、真实切换账号、真实助手编辑提交或真实异常工作记录。用例中的真实管理桥、回环 WorkSync、受控 Inspector 结果和组件夹具各自只证明其层级。无新增拖放、文件系统或剪贴板等原生验收表操作，Windows 命名管道由现有 CI 同名用例单独验证。

## 流程收口

- 重要目标和关键设计覆盖 S1–S5，未扩展离线能力、修改聊天核心、重试保证或现有 CI 工作流。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：aligned
- 版本变化后保留依据为 R3 仅调整 Node 在途创建预览与测试，不涉及 Relay、用户流、桌面或 IPC 协议。1008 未受 R2 修改影响。
- 关键旅程录屏为 f1565aee7 的 r2-cn 原片与操作标记版、3a1b61cc0 的 after-policy，连同前态对照及说明交给任务负责人。
- 交付范围为中文草稿 PR 和适用 CI。保留独立 worktree 至合入，不发布、不部署。
- 测试资源回收已核实 15 个相关 PID 退出、6 个监听端口释放，删除临时账号、凭据、运行状态和快照，cargo clean 回收本轮 1.3 GiB 独立 target。保留脱敏证据和供同批任务复用的基线宿主。
