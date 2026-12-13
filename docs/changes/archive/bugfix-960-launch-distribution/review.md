# bugfix-960 首发安装与分发审查

## 范围与版本

- executed_base / effective_base 为 origin/develop 82e605000。交付前重新 fetch 后目标未推进。
- validated_at: `82a445181`
- effective_through: `82a445181`。独立审查者 /root/validation 先审 539e1f6de，再审至 82a445181 的增量。归并、归档不改变受审实现。
- 整体结论 Approved。覆盖 incident 与 design 的 M1，限定全新安装与 Draft PR。未作生产发行裁决。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 05 同源发行与迁移 | change-code-review + product-journey-review，独立全审及增量 | pass | 官方仓库、双架构、版本、提交、两端 app 归档与固定引用均经检查。实包导出两处与新装模板渲染摘要一致，候选用测试摘要。初次 [Docker job](https://github.com/Mrchen116/nano-multiagent/actions/runs/49132191154/job/151137646409) 单独验证默认解析，再以本次构建的本地镜像验证新装、启动、迁移、原消息和统计。 |
| 06 官方地址和自建入口 | change-code-review + product-journey-review，独立实包复验 | pass | 准备页、首次引导、工作台、iOS 与运维一致。复核者亲自从左栏打开首次加入，确认官方地址已全选，自定义内网输入可直接替换，显示明文提示且未连接。邀请须确认，既有选择优先。 |
| 13 下载、启动与授权 | product-journey-review，独立运行原件复核 | pass | [Mac](https://github.com/Mrchen116/nano-multiagent/actions/runs/49132190878/job/151137645106) 测试 DMG 和 [Windows](https://github.com/Mrchen116/nano-multiagent/actions/runs/49132190878/job/151137644919) 安装、解包、DSH 就绪、私有覆盖、卸载通过。本机隔离官网未配置 iOS 时显示即将上线，测试 HTTPS 配置点亮入口。一个下载请求、零统计主体与授权后助手就绪记录分开核对。 |
| 免密验证到首聊 | change-code-review + product-journey-review，独立补验 | pass | 核对 82a445181 实包哈希、运行目录、实际 DSH 轨迹和数据库。开发回环代理空密钥，首次创建后不重启，01:30:37 发出、01:30:47 收到真实助手回复。01:30:33 和 01:30:55 统计接收端均不可达。审查者重新打开对话复核。 |
| 契约与集成 | change-code-review，独立 corrected-delta | aligned | specs/im 两份 MODIFIED 覆盖桌面与发行。gateway 已保证验证后立即可用。Node 的本地原生记录、手写启动配置与 Gemini 密钥边界独立。无随包 Skill、工具语义、审批、模型可读信息或更新协议改动。 |

## Findings 与关闭

- F1（Major，confirmed）。539e1f6de 已修准备页而常驻加入入口仍为空。82a445181 补共享对话框首选地址、选中替换和粘贴确认。初轮红测与实包复验见 first-team-red.log、review-first-team-final.png、join-invite.png，独立复核 closed。
- 首聊阻塞。5cea902b8 免密验证成功但新路由依赖子进程未继承的环境变量。539e1f6de 复用已写入的本地记录。小模型已实际推理，但把工具调用写成普通文本，未向 IM 发送回复。82a445181 用仓库开发回环模型复验，实际调用 inbox 和 send_message，IM 仅有一问一答。独立复核 closed。
- 无存活 findings。启动隔离目录过长时曾碰到 socket EINVAL，缩短本轮 TMPDIR 后全新启动。模型相关测试一次并行超时，原样串行 16 项通过。初次 PR 格式与发行测试夹具问题分别由 97ce9c063 和 e87878ee6 修正，后者在无真实上传的模拟发行中验证。
- 本地原件位于保留工作树的 .e2e-960/evidence，入口 README.md。包括 final-package.log、final-migration.yml、compose-release.yml、proxy-model.jsonl、proxy-offline.txt、review-chat-final.png 和官网状态截图。IM 52 项、Node 模型 16 项、发行模拟 17 项、镜像 2 项、打包 9 项、Rust 71 项（另有 3 项由平台 CI 单跑）及相关 Web 两轮 19、38 项通过，Web 两轮有重叠。

## 流程收口

- 重要目标和关键设计覆盖：M1 全部完成独立复核，平台 job 原件为 5cea902b8，最终补丁在同一 Draft PR 重跑。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：aligned，归并至 docs/specs/im/desktop-client.md 和 agents-nodes.md。
- 版本变化后保留 / 补验的判断与依据：F1 仅修改共享 Web 远端地址及测试。82a445181 重建 DMG，重走首次设置、首聊、导出与输入。其余发行规则和官网条件未变。
- 关键旅程录屏：82a445181 首次加入、模型连接、授权、创建与迁移导出。首聊另附实包截图和运行证据。
- 测试资源：交付 Agent 在独立审查后回收临时实例和隔离运行数据，保留本地证据及 PR 工作树。
- 交付范围与剩余事项：仅 Draft PR。未拉取或发布正式 GHCR 镜像，未执行正式 skopeo 发行检查、Apple Developer ID 签名公证、原生 Mac WebView 全程操作、Windows 干净真机与 iOS 真机发行，未修改生产或私有配置。
