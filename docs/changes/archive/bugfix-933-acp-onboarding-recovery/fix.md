# bugfix-933: ACP 慢启动与开箱失败恢复

## Relations

- Related: feat-927-acp-worker-runtimes、preview/desktop-solo-all-phases @ e1ec00169

## 原始报告

> ACP 探测 8s 超时误杀 CodeAgentCLI，开箱卡片死锁。
> 这是内网部署的人给的反馈。看问题二。这个用户体验非常不好，死锁了。你先看看问题在哪
> 好，在preview分支上fork出来分支改吧。

反馈环境为 Windows 11 节点 + WSL Ubuntu-24.04 IM；用户报告 CodeAgentCLI 启动约 5.6s、initialize 响应约 6.0s。本机尚未独立复测这些耗时。

## 现象 / 复现

在无 API、唯一自定义 ACP 引擎探测超时的开箱页，卡片只显示握手失败，整张卡禁用，不能查看详情或编辑；继续按钮禁用。顶部已有刷新检测，但仍使用同一短预算，无法解决持续慢启动。

本次仅修问题二，在 preview 派生分支实施；不涉及 cron 升级迁移、不部署、不合并。验收覆盖慢启动成功、真正超时的明确原因、失败卡片编辑和重试、恢复后可以继续；未就绪引擎不得假冒可用。

## 根因

`worker-models.ts` 将 ACP 进程启动、initialize、session/new 共用 8s；失败详情已保存在缓存并投影到 detail，但开箱页只渲染笼统状态。`onboarding-page.tsx` 的整卡 disabled 复用了执行选择禁用条件，遗漏配置恢复入口。相关开箱接入为 c8b3f6ab6a，整卡禁用逻辑继承 c7356e26e9。

原 feat-927 要求自定义引擎可编辑、免重启探测、明确区分启动超时/认证/协议错误，且没有模型列表仍可沿引擎默认运行。修复保留零 Token 探测、敏感值脱敏、节点唯一持久化、未就绪不放行及无模型默认运行。外层 IM 请求预算也必须容纳调整后的探测，避免节点成功但页面先超时。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 修复与恢复体验 | 慢启动是否获合理预算；失败能否诊断/编辑/重试并恢复继续；是否保留就绪保护和脱敏 | change-code-review + frontend-experience-review | Node 真实 ACP fixture、IM RPC 时限测试、前端交互回归及隔离浏览器实际页面 |

**关键旅程录屏**：修前由基线失败回归复现，修后提供真实恢复链路录屏；Windows 专有 CodeAgentCLI 实调不以本机 fixture 冒充。

## 修复

M1-fix 将 ACP 默认探测预算改为 30s（Codex/Claude 原预算不变），超时详情记录 initialize/session/new 等待阶段；IM 中等待 CLI 探测的刷新/保存请求使用 60s 外层预算。开箱卡片保留未就绪选择禁用，仅自定义 ACP 增加脱敏原因、编辑和重新检测入口，复用共享编辑弹窗并保留 env_keys 三态更新语义。

不新增协议字段、不改变引擎派工或模型上下文；iOS 不提供该开箱本地命令编辑入口。Web/两种 Desktop 复用同一前端，Node 三系统共用探测与 IM 请求预算逻辑。无需迁移或随包 Skill 更新。

## 验证

- 修前：真实 ACP fixture 延迟 8500ms 时 ready_for_main 为 false；前端失败原因及恢复入口断言失败；RPC 35s 回包无法关联（原 10s 已超时）。原始输出 /tmp/bugfix-932-red-node.log、/tmp/bugfix-932-red-ui.log。
- 修后：custom-acp-workers + node-rpc 14 tests；onboarding-page + custom-acp-main-runtime 39 tests 通过。追加 RPC 有效回包校验 9 tests 通过；其余 worker-models、worker-models-bridge、custom-acp-main-agent、cli-main-runtime 四文件 13 tests 通过。
- Node 工作区递归构建、前端 TypeScript + Vite 构建通过；更广回归结果在最终 review 记录。
- 隔离脚本 e2e-up 启动真实 IM + Node（零 API、无 Agent、隔离身份/数据）；本机内置 CLI 由测试 PATH 桩返回未登录，不改真实登录状态。ACP 使用仓库真实 stdio fixture，35000ms 延迟导致 30s 超时，再经浏览器编辑为 8500ms，真实保存/探测后就绪并进入命名页。
- Chromium 1280×900 原始截图/录屏位于 worktree output/playwright；同页面适用于 Web/Desktop 共享前端。未独立复测 Windows CodeAgentCLI 本体、原生 WebView 或真实模型回复；这次不改原生宿主，不把 fixture 作为上游本体实测。


## 基线同步与扩展验证

- 最终集成基线更新为 preview 5753a1ff1，无冲突；其增量为 CLI 执行 ledger/session.status/live tool summaries，不改本次探测、RPC预算或开箱页面。
- preview 已有 feat-932，发现后从当前 preview checkout 重新原子保留编号 bugfix-933；最初933之前的本机路径与证据仍使用 bugfix-932，保留原始定位。
- pnpm typecheck 通过；文档完整性检查通过。前端全量为182文件通过/7失败（1682通过/9失败）；e1ec00169基线对同7文件复跑，cli-main-runtime.test.tsx 的 onboarding-cli-panel 查找失败稳定复现，其余6文件当前重跑35 tests全部通过。该基线测试问题不在本次范围，不宣称前端全量通过。

## 独立审查修正

R1 实测发现：只改 IM 的等待计时仍不足。未带 deadline_at 的请求在 Channels 中仅保留10s关联ID，30s后节点回包被当新请求重写ID，IM拒绝为 unsupported_message_type，最后60s超时；HTTP route仍有20s预算，会将最终错误显示成保存超时。修正为探测类请求携带60s deadline_at（复用既有relay寿命机制）且HTTP route使用同一预算；NodeRpc实际发帧断言与HTTP route延迟35s回归保护该链路。

R1 还发现刷新失败后编辑成功仍残留旧红色错误。保存成功现在清理该错误；现有编辑恢复测试扩展为刷新传输失败→编辑成功→无过期错误→继续。

## 最终验证

独立审查在147fb8cb2确认两个发现关闭并返回Approved。实际12000ms慢请求保存成功（12105ms）；35000ms fixture在30042.8ms返回明确未就绪而非HTTP504；重试正常完成；网络失败后编辑恢复清理旧错误并保留草稿。最终相关后端59 tests、前端39 tests通过。详情和边界见 [review.md](review.md)。本任务隔离服务已回收，开发worktree保留。
