# bugfix-932: ACP 慢启动与开箱失败恢复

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

**关键旅程录屏**：保留修前失败状态与修后同路径恢复画面；Windows 专有 CodeAgentCLI 实调不以本机 fixture 冒充。

## 修复

由 M1-fix 回填。

## 验证

由 M1-fix 回填。
