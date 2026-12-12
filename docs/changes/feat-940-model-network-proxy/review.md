# feat-940: 模型 API 代理配置审查

## 范围与版本

- 需求和设计见同目录 spec.md、design.md 及 specs/im/agents-nodes.md。范围限首次与日常模型 API 配置。
- 首轮 executed_base 为 origin/preview/desktop-solo-all-phases 的 3462754985958bdcbcef85ce6795fd1cd37c41e0。
- 首轮受审提交 `e0508fe9fac758cb2cfb08439d662d73eb6d5d2f`，随后修复焦点、归档并同步预览基线。
- 修订轮 executed_base: `a7445c067c00cb447e224e87b1d942fec8982fba`
- validated_at: `2d6556cce2278c232d92c9b7de0e3fe28304c79e`
- effective_base: `a7445c067c00cb447e224e87b1d942fec8982fba`
- effective_through: `2d6556cce2278c232d92c9b7de0e3fe28304c79e`

- 整体结论：Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 首次与日常 | frontend-experience-review，delivery_review 独立实页 | pass | 1344×900 和 840×680 对照，API Key 标签右侧的次操作不增加一行，支持首次、新增、编辑。基线错误在页脚下方，现自动进入视野。 |
| 错误分流 | change-code-review + product-journey-review，delivery_review 独立 | pass | 模型测试、发现均仅按 network_unreachable 给错误入口。真实不可达和发现失败、401 对照，IM 504 仍要求核对草稿。 |
| 目标电脑 | change-code-review + frontend-experience-review，delivery_review 独立 | pass | Web、受控远端只指路，读取失败可重试。本机按 owner、节点、托管状态及最新运行配置复核，受控切换目标时未写入。 |
| 取消、失败与活跃任务 | product-journey-review，delivery_review 独立 | pass | 受控任务需确认，重启回滚提示保留代理输入，取消不丢 API 草稿；焦点问题见 R1。 |
| 重连与重试 | product-journey-review，delivery_review 独立 | pass | 隔离 macOS 节点经 local-admin 重启，PID 从 93046 到 592。代理实际转发 /v1/chat/completions，主动重试后进入助手命名。日常编辑另见 /v1/models 与验证请求，密钥留空可用。 |
| 最终契约 | change-code-review，delivery_review 独立 | aligned | 新增场景与现有模型服务、本机高级设置的职责、凭据和冲突约束相容。 |
| 组件与联调 | 作者自检 | pass | 在已有 models-page、onboarding-page 测试覆盖表单风险，首次 4 项红测。最终与 desktop-client、desktop-workspace 合跑 66 项，2 workers、20s 单项上限。npm run build、Chromium + IM team-membership.browser.ts 通过。 |
| R1 焦点归还 | frontend-experience-review，delivery_review 独立复验 | pass | 46485dcfc 实页共五条路径准确返回，Tab 可进入相邻字段，保存成功后不再聚焦失效入口。 |
| 首次引导整体风格与新手理解 | frontend-experience-review，delivery_review 独立修订审查 | pass | 1344×900、840×680 实页。代理视图沿用引导右栏，地址可直接输入，例外项默认收起。首次普通状态只说明自动重连与保留填写内容。 |
| 首次代理保存与返回 | product-journey-review，delivery_review 独立修订审查 | pass | 重启前后 PID 52479、53811。回到表单主动验证，代理转发模型请求并进入命名。日常入口保留重启说明。 |
| 新手与日常提示边界 | change-code-review，delivery_review 独立修订审查 | aligned | 首次说明本机自动重连，日常说明重启影响。两处有任务运行时均需确认。 |
| R2 右栏留存 | frontend-experience-review，delivery_review 独立复验 | pass | 点击页面空白、左栏及右侧边距时保留代理输入，明确返回及 Esc 仍可退出。 |

## Findings 与关闭

R1（MEDIUM，已复现）。e0508fe9f 在 Radix 释放焦点锁前执行 focus，Esc 和取消后焦点落在 BODY，Tab 跳回品牌链接。作者接受，46485dcfc 将归还移至 onCloseAutoFocus，保存后清空触发器引用。新增两处焦点断言均先失败后通过。作者在 Web 首次、日常、获取模型错误和受控桌面编辑四个入口复验。

独立复验裁决 Approved。Web 首次、日常编辑、获取模型错误及受控桌面编辑、获取模型错误均回到触发按钮。受控保存成功后原错误按钮已移除，下一次 Tab 仍在表单内。R1 closed。

同步预览分支时，#716 已合入。以最新 IM 契约为底加入本条和索引，保留上游团队契约。同步前后相对各自基线的前端 patch-id 均为 5fa99a3892f4bb9cc8466cc96c8efb721feade6e，模型 API 主流程、代理与节点管理契约没有变化。此前画面展示旧版周边团队用语。原基线和第一次 PR 均有相同的 20 个 CI 失败用例。新基线带入修订后，作者加跑 cli-main-runtime 与原四组测试，5 个文件共 77 项通过。

用户指出 166361c42 使用了脱离引导的通用弹窗并直接展示管理术语。原体验审查对首次风格和易懂性的判断失效，以本次实页复审为准。0c4928601 移入原引导右栏并区分提示，修订左侧状态与未验证 API 冲突的情况。额外实测首次修改与日常编辑，保留未变化的权限、冲突和错误分流结论。

R2（MEDIUM，已复现）。0c4928601 在点击引导留白时会关闭代理视图，输入消失。作者接受，2d6556cce 仅在引导内阻止默认的外部关闭，补充组件测试和 Chromium 三处空白点击复验。delivery_review 在两种窗口独立复验五处点击、Esc、返回及日常弹窗，Approved，R2 closed。

## 流程收口

- 开放问题：无
- 测试资源回收结果：审查者已退场，e2e-down 后 IM、Vite、Gateway、上游与代理已停止，核对隔离监听端口已释放。

- 重要目标和关键设计覆盖：五个场景见上表。未改工具、模型输入及随包能力，内置手册描述仍适用。
- 最终 delta 校对：aligned，归入 IM agents-nodes 及包索引。
- 版本变化后保留 / 补验的判断与依据：2d6556cce 仅修正引导页外部点击与断言。保留 0c4928601 的保存旅程与整页截图，复验外部点击和主动返回。作者最终 5 组测试共 78 项通过，前端构建通过。
- 关键旅程录屏：0c4928601 的首次失败到代理重试，25.32 秒，另附日常与紧凑整页对照，保存在 ~/.cache/nano-evidence/journeys/feat-940/revision/。代理与重启记录摘取见 requests.txt。
- 交付范围与剩余事项：只提向 preview/desktop-solo-all-phases 的草稿 PR。受控 Windows 启动上下文与宿主 HTTP 转接，真实隔离 IM、macOS 节点与回环代理，受控模型响应。未实测 Windows 真机、原生宿主或企业内网。
