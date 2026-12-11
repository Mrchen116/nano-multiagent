# M1 独立审查

- executed_base: `d88e1b320`（用户指定 preview 集成基线）
- validated_at: G1 `b495f7c2a`；G2/G3 真实产物 `54b4f6acf`，后续 owner 停用保护单独判断影响。
- 整体状态：G1 Approved，G2 Approved，G3 Approved。M1 已收口，M2 开始实施；canonical 仍在 M2 验收后统一归并。

## G1 代码与契约

执行者 `/root/feat934_m1_code_review`，`change-code-review`。首轮 Changes Requested，最终 Approved，无存活 findings。

- D9 完整团队投影刷新：Web 现有合并刷新读取 auth/me，iOS 团队/成员/重连事件刷新 Session。独立复跑 Web 12 项与 iOS 15 项，关闭。
- D2 空白库不解析退役环境变量：只迁移已有非 Solo 用户的初值；迁移/准入 15 项通过，关闭。
- 所有者不可停用：后端拒绝（含另一管理员），Web/iOS 按 team_role 隐藏动作。`b495f7c2a` 独立复跑 company-access 13/13；iOS 一行条件静态核验，未重跑模拟器，最终 M2 原生包将覆盖。关闭。
- 历史客户端缓存升级体验不在已批准范围内，不新增兼容层；持久业务数据保留仍在迁移测试和副本证据范围。
- 原始证据：`/tmp/feat934-owner-ui-test.log`、`/tmp/feat934-migration-evidence/`、`/tmp/feat934-m1-privacy-d13.log`。

## G2 实际 Agent Context

执行者 `/root/feat934_m1_context_review`，`agent-context-review`。首轮 Changes Requested，最终 Approved；实测 `54b4f6acf`，核对后续 owner 保护不影响结论。

- G2-01 随包手册超前承诺 M2：已修为 M1 设置审批/手动刷新。reviewer 亲读 DSH 会话 `4adc8324-8ce1-41df-ae6f-5db5dccba7f3` 的实际 Skill/手册投影 seq 199/207/239/247 与后续请求；PA 两轮实际回复纠正聊天内审批和拒绝恢复的错误承诺。关闭。
- G2-02 Solo 创建默认值：字段说明改为以 defaults.collaboration_scope 为权威。真实 Desktop 单人成员、邀请/公开申请关闭、无 pending 条件下，Codex CLI rollout `01a2658e-7a16-7072-a960-5c8bb5baa913` 实际读到 owner_only，经主人确认创建 `f934_solo_validator`；回执、持久配置、ROLE.md 一致。关闭。
- 原始证据：`/tmp/feat934-context-evidence/live-pa-closure/`、`/tmp/feat934-context-evidence/solo-cli/`。前者为 DSH 原生会话，后者为 Codex CLI 原生轨迹；不宣称取得 provider wire logs。
- 披露评测与 TLC 沿用前轮亲读证据，相关语义未变。

## G3 真实载体旅程与体验

执行者 `/root/feat934_m1_journey_review`，`product-journey-review` + `frontend-experience-review`，pending。现场持续保活，不能提前宣称通过。

- Desktop `54b4f6acf` 实际 Crewden.app；Web 隔离 daily `http://127.0.0.1:52829`；iOS 专属模拟器 `DF35853D-07A6-4D38-A87B-29ED566DE68F`。
- Docker 真实 CI run [48802233678](https://github.com/Mrchen116/nano-multiagent/actions/runs/48802233678)，reviewer 已亲读原始容器日志；c567ce9c5 后变动不影响正常初始化与导出恢复，保留该部分证据。
- 原始现场证据：`/tmp/feat934-g3-evidence/`。最终裁决待返回后补充。

## G3-F1 修订与补验

- reviewer 在真实 `54b4f6acf` 包中跨团队导入模型配置，得到 `Unsupported CliMainRuntime method: model.setup.sync`，Changes Requested。此项是 M1 承诺保留的功能，accepted。
- 根因：Node 在线导入向所有 available runtime partitions 广播 DSH 专有 RPC，误包含 cli-main。与已有 RuntimePartitions 的模型配置边界对齐，apply/rollback 都只同步 DSH 分区，保留磁盘凭据与既有热更新。
- `ac303c3d8`：扩展真实 LocalNodeBridge 测试包含拒绝 DSH RPC 的 CLI 分区，修复前同错、修复后 3/3。G1 独立复跑模型/助手导入 5/5并确认修复；新真实包已交 G3 定向复验。
- 新包 `/private/tmp/feat934-desktop-m1-jy9a_ba6/package-closure/Crewden.app`，随包源码 ac303c3d8，签名 binary SHA256 `f0d75d8629d8d4a6c781c78e7ce1d2b565f3d5a6f79f96167ead50e549df40d9`。DMG SHA256 `10de76e7f461a41c6d654dde9445382e8d79c3f691767542fbb8da0f20719d50`。
- 部署提示词补充实际容器环境注入与先配置后启动顺序。G1 `f174a81be` closure Approved；两条文档 finding 已关闭。代码侧无新增 Context 语义，G2 结论 retained；不将真实包复验 pending 改为通过。

## 完整回归补充

- b495f7c2a 的 IM 730 项/Web 1700 项并发执行时出现资源争用超时。失败文件保持源码和超时阈值不变，改为 maxWorkers=2 分批复跑：IM 22 文件73/73；Web 473/473。与首次已通过部分合并，全体用例均取得通过结果，不宣称首次全量一次通过。
- 原始日志与 JSON：`/tmp/feat934-m1-final-im.*`、`/tmp/feat934-m1-im-bounded.*`、`/tmp/feat934-m1-final-web.*`、`/tmp/feat934-m1-web-bounded.*`。
- 新 Node 修复另有 `/tmp/feat934-cli-model-{red,green,build}.log`；Web重建 `/tmp/feat934-m1-closure-web-build.log`，打包 `/tmp/feat934-m1-closure-package.log`。

## G3 最终裁决

- `/root/feat934_m1_journey_review` 最终 **Approved（仅 M1 Scenario 子集）**。在真实 ac303c3d8 包上同入口导入 1 个模型服务/8 个模型成功，回读目标配置一致；实际节点使用新随包版本，G3-F1 closed。另亲看 owner 无停用按钮、普通成员仍可停用。
- 开箱、团队改名、邀请直入、公开申请/设置批准、隐私、停用、跨团队切换和助手克隆沿用未失效现场证据。Docker 实际 CI 原始日志独立核读。无存活阻塞项。
- 最终报告与版本/资源边界：`/Users/czj/.cache/nano-evidence/journeys/feat-934-m1-g3/README.md`；截图 `screenshots/closure-model-import-result.png`、`screenshots/closure-owner-protected.png`；录屏 `01-desktop-onboarding.mp4`、`02-desktop-invite.mp4`。视频已完整解码并查看。
- 非阻塞术语备注：头像菜单部分入口仍称“切换空间”，已纳入 M2 菜单收敛。
- 运行现场由 root 接管供 M2 复用，审查者关闭其浏览器会话，未停止共享 IM。M2 最终版本会补三条完整关键旅程录屏。
