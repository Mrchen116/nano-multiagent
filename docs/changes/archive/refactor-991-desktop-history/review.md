# refactor-991 桌面已读文字与聊天时间线审查

## 范围与版本

- validated_at: `70e465f4b75eb2c1a726d826a5df6c9c9c7694aa`

- 范围见 [motivation.md](motivation.md) 和 [design.md](design.md)。与 feat-867、refactor-888、bugfix-895 和 bugfix-912 的既有保证共同核对。
- executed_base 与 effective_base 为 `021213f74`，validated_at 与 effective_through 为 `70e465f4b`。初始基线 `f7aae9bb1`，合并 develop 时保留 feat-986 话题目标不可用提示和重定位行为，按双方契约重新生成 iOS 校验文件。此后仅归并契约与归档，设计报告末尾按原裁决补标题。
- 整体结论 Approved。独立 reviewer 为 Codex review，全量审查及集成复核，owner 归集。原始证据保存于本机 nano-evidence/journeys/refactor-991/raw，未提交录屏、调试数据和日志。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| 话题归属与主消息、跨天时间和身份 | change-code-review + frontend-experience-review，独立 full | pass | 原回归 13 项通过时新增有根场景在旧实现失败。独立查看 before-iBCoyR 与 after-yv2CWt，旧版末行独立摘要消失，紫色入口挂原消息，可进入右栏，两位同名用户分侧，跨日分隔一致。无头像目录时中性问号和署名，联网恢复头像。 |
| 跨启动、草稿与锚点 | product-journey-review，独立实际操作 | pass | macOS 实际 Rust 无窗宿主、IM、Chromium 1440×900，真实阅读后停 IM、重启宿主、离线进入并恢复。review-root-bP1qFf 无根时可辨认且可进话题，恢复后根入口唯一且保留草稿。review-scroll2.log 中首行仍是第 6 条，距视口顶部从 -2 到 -1.72 px。 |
| 失败隔离、补存与失效 | change-code-review，独立 full | pass | recovery-green.log 10 项受控异常，含超时后核对下一会话、503、存储异常、恢复先于失败、离开及清除撤回失权不补写。identity-rust-green.log 11 项覆盖旧文件、资格、限额和清理。 |
| 作者投影、混合升级、最终契约 | change-code-review，独立 corrected-delta | aligned | 对照两份 MODIFIED 与实现。im-final.log 10 项，含授权、外部署名与线程。oldhost.log 和 oldui.log 两次真实组合均保留 5 条文字，旧 IM 依据原协议与代码核对。生成检查通过。 |
| 同步任务通知、定位、滚动和原有发送行为 | change-code-review + product-journey-review，独立集成审查 | pass | review-notice-wHRs9H/located.png 和 review-notice.log 显示系统行未作为正文保存，仅含消息标识的深链定位到正确话题并保留任务链接。combined.log 11 文件 217 项通过，integration.log 另两文件首跑 96/98，聊天集成有两项 5 秒超时，原设置单文件复跑 91/91 通过。 |

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 搜索恢复与跨页查询仍走原人员目录入口，已读文字投影不改变检索和资料读取，本轮目录测试通过。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | testTeamSearchCreationAndPreferences 在 People 页输入 Taylor、选择人员并检查主页。仅重新生成共享协议校验文件，人员 API 和原生入口未变，未重跑原生 UI。 |

## Findings 与关闭

独立实现审查未发现开放缺陷。Gate 2 的兼容协商、跨进程验收与契约条目已在第二轮关闭。首次开发过程中的独立消息组件查询依赖已移到工作区，前端在合并版本重新构建并执行回归。

## 流程收口

- 重要目标和关键设计覆盖全部三组场景，稳定身份仅在双方支持时传递，主消息与话题共用文字投影和消息布局。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对 aligned，归并 im/desktop-client 和 im/conversations-messages 的原条款。
- 版本变化后保留依据为已审集成版本以后仅契约与归档调整。未改变模型输入、随包 Skill 或节点执行语义。
- 关键旅程录屏为 before.mp4 和 after.mp4。断网打开、点击入口、联网补齐。隔离现场无受管节点，节点探测错误与聊天无关。
- 测试资源已回收。关闭独立浏览器、IM 与桌面宿主，保留本机脱敏场景画面和日志，临时运行目录移入废纸篓。
- 本地提交，保留专题 worktree。未覆盖 Windows 真机、Tauri 原生窗框、安装包或生产部署。
