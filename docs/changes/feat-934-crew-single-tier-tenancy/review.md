# feat-934: 独立审查与交付记录

## 范围与版本

- 范围：一个 IM 服务一个团队、准入/对象隐私、迁移、Web/Desktop/iOS 加入体验与随包手册；按 design 的 G1/G2/G3 编组。
- executed_base: `d88e1b320`；目标分支 `preview/desktop-solo-all-phases`，2026-12-12 已重新 fetch 确认未前移。
- M1 validated_at: G1 `f174a81be`，G2 `54b4f6acf`，G3最终真实包 `ac303c3d8`；实际版本差异与补验见 [M1 review](M1/review.md)。M1 已 Approved。
- M2 validated_at: G1 `edc7987b4`；G2 `3910ae2bd`，三份随包参考手册已实际投影并独立问答闭环；G3 仅通知显示/点击等待系统授权。
- 整体结论：**Blocked (Inconclusive)**。实施、代码与 Context 审查已完成；其余真实旅程均通过，独立通知身份的系统授权待用户处理，尚未归档。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| M1 单层权限、迁移、准入与跨团队功能 | change-code-review；feat934_m1_code_review；独立 full+closure | pass | f174a81be 无存活 findings，模型导入修复/部署顺序已复核；详见 M1 review |
| M1 默认范围与随包手册实际可见内容 | agent-context-review；feat934_m1_context_review；独立 full+closure | pass | DSH实际手册读取+回复；Solo Codex CLI真实创建owner_only；详见 M1 review |
| M1 指定真实旅程与全端体验 | product-journey-review + frontend-experience-review；feat934_m1_journey_review；独立 full+closure | pass | 真实 macOS 包、共享Web、iOS模拟器与Docker原始CI；ac303c3d8模型导入复验成功 |
| M2 加入体验代码、契约与最终delta | change-code-review；feat934_m1_code_review；独立 full+closure | pass | edc7987b4 无存活 findings；Web独立30/30，认证127/127，原生焦点补丁与tray3/notification6独立复核，15份delta aligned；归并后再核对落点 |
| M2 随包加入指引实际可见与理解 | agent-context-review；feat934_m1_context_review；独立 delta+closure | pass | 3910ae2bd真实DSH读取及产品回复，已登录iPhone导航缺项关闭；原始证据/tmp/feat934-context-evidence/m2/ |
| M2 加入/等待/审批/恢复与原型对照 | product-journey-review + frontend-experience-review；feat934_m1_journey_review；独立 full+closure | inconclusive | 其余场景与1280/390对照已亲操作通过，唯Desktop原生申请通知显示及点击等待用户处理独立preview的系统通知授权 |

## Findings 与关闭

M1 历史问题与完整关闭证据保存在 [M1 review](M1/review.md)，无存活项。M2 G1/G2 已关闭下列问题；G3 仍在观察真实产品。

- G1-M2-01：OAuth 授权期间邀请失效/需要邀请的返回码遗漏，已导向 /join 对应状态，先红后绿回归。
- G1-M2-02：显式空邀请码被误当公开申请，现区分参数缺省与空值，空/全空白进入失效邀请页。
- G1-M2-03：访客缓存的旧加入策略未刷新，现 Join/Register 挂载重验；Register 在可能触发旧策略跳转时等待本次读取，stale closed/setup 两用例均覆盖。G1 5fd125855 定向关闭。
- G1-M2-04：iOS 确认弹窗消失后异步读取空 pending，现捕获 presenting 的邀请值；模拟绑定清空的原生回归10/10，真实HTTP9/9。实际按钮由G3观察。
- G3-M2-01：/join 直接导航和刷新返回404，现纳入服务端SPA入口，直接/join及失效变体回归4/4。活共享实例已刷新，等待G3亲验关闭。
- G2-M2-01：真实PA未说出已登录iPhone可达入口，手册改为“我→设置（齿轮）→加入其他团队”，明确确认/匿名预检/切服及退出旧会话边界。reviewer亲读第12轮seq390/392、request394及回复a112bbe0990144088f8302cad40f8853，最终Approved；原件见m2/closure-index.json。
- 契约校正：保留company_membership_required wire名、明确待审批分页、本人内部群默认私密但非强制、单人本机PA默认私有；15份增量已由G1判aligned。
- G3-M2-01 已由真实浏览器复验关闭，/join可直接进入和刷新。
- G3-M2-02：真实窗口已失焦或最小化，但宿主仍沿用focused缓存导致通知被抑制。edc7987b4改为读取Tauri实际visible/minimized/focused；G1审读锁与线程边界并复跑9项，G3真包验证失焦false、最小化visible/focused均false，焦点问题关闭。
- G3-M2-03（环境授权待验）：正式Crewden与测试包同bundle并行时，usernoted记录已投递但legacy回调来源冲突。未动正式实例；复制测试包，仅改变独立bundle标识/显示名与adhoc签名，Resources5份逐hash一致、去签名MachO SHA256一致。独立Crewden Review934真实新申请已触发系统首次通知授权提示。按cua-driver SKILL规则7“User/system permission prompts belong to the user or trusted host.”未代点权限；root已向用户请求处理。不能将权限提示本身算作申请通知与点击验收通过。

## 回归与运行边界

- 完整运行时1531项首轮1480通过/49失败/2既有跳过；49项对照复跑当前7通过/42失败、干净preview基线5通过/44失败，当前42失败全部基线共有，当前独有0。独立G1已读原始JSON，不修改无关产品或弱化断言。详见 [基线对照](M2/regression-baseline.md)，不能宣称全仓CI全绿。
- Python工具318、Node架构/契约21、Web全量1728及后续认证127、Rust全部library项与显式HTTP/Node集成、iOS34及后续10+9、生成契约、build/typecheck、ruff、平台检查均有通过证据。Windows可执行/DACL专项在macOS按既有条件跳过2项，本轮未运行Windows实机，不把此项记为通过。
- 最终真实Docker CI [48820355920](https://github.com/Mrchen116/nano-multiagent/actions/runs/48820355920) 在edc7987b4成功；原始job150107206106记录ALL DOCKER RUNTIME SMOKE TESTS PASSED，空白初始化与导出迁移真实容器通过，仅validation_only，无镜像发布。
- G3完整报告 `/Users/czj/.cache/nano-evidence/journeys/feat-934-m2-g3/README.md`；单人仅owner开启公开申请、有pending后关闭申请仍可审批、跨源确认、Web/iOS分页、真实iOS邀请切服与自动进入均已亲看。

## 流程收口

- 重要目标和关键设计覆盖：M1 已完成；M2 实施与G1/G2已完成。
- 开放问题 / pending / inconclusive：仅M2 G3原生通知的系统授权后显示/点击观察。基线共有42项失败单列，不视为本unit已修或全仓CI通过。
- 最终 delta 校对：待 M2 验收后统一归并 15 份 delta，并由 G1 校对。
- 版本变化后保留 / 补验：按真实 diff 判定，见每项记录；不以提交号改变机械重跑全部。
- 关键旅程录屏：M2目录下 `01-desktop-invite.mp4`（120秒）、`02-public-application.mp4`（101秒，双视角明确独立时间线）、`03-reject-recover.mp4`（91秒），均正常速度、完整解码并已自看关键帧；M1原始视频保留。
- 测试资源：root保留daily IM52829、独立preview PID66310、专属模拟器DF35853D-07A6-4D38-A87B-29ED566DE68F、两浏览器通知验收会话，等待用户处理权限后继续最后观察并统一回收；不停止正式/Applications/Crewden.app PID50137或其它任务模拟器。未完成G3前保活现场。
- 交付范围：完成 unit 后提交到用户指定 preview 目标的 draft PR，等待必需CI；不自动合并，不部署生产。worktree在PR合入前保留。
