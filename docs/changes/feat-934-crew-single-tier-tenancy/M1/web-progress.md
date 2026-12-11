# M1 Web 进度与证据

## 范围

基于 `af9e16b9b`，修改仅 `src/IM/frontend/**` 与本记录。主 Agent 同时拥有后端和共享契约，Desktop/iOS worker 拥有原生代码；未自行提交或操作生产。

Web 已完成 M1 代码接线：active/team_role、team 投影、团队设置与初始化、邀请保留、基础资格页、团队名称与术语、切换器去本地改名、团队名事件同步、本人群聊私密默认。

## 测试处置

- 共享 AuthUser/AuthConfig 新字段使现有 fixture 必须同步；保留原有会话、头像、离线、节点与设置行为保护。
- `company-access.test.tsx` 将“pending 仍能使用个人空间/另发 join”旧契约改为不得进入数据面且无二次申请；新增团队设置保存与投影回读。
- `desktop-solo.test.tsx` 覆盖单人公开申请、关闭后 pending 留存、邀请与普通单人精简的共享投影。
- `new-group-modal.test.tsx` 改为当前参与者归属与显式公开选择；不再传 `personal:` 空间。
- `auth-phase1-flows.test.tsx` 覆盖公开申请开放时仍携带有效邀请码；`initial-setup-page.test.tsx` 核对默认团队名提交。
- `use-membership-cache.test.tsx` 覆盖团队设置事件同步用户团队名与申请开关。
- `cli-main-runtime.test.tsx` 原先假定已就绪 CLI 必须停留模型步骤；核对基线已经会进入 PA 步骤，测试现先返回模型步骤再验证 CLI 选择，不改产品行为。

## 运行证据与边界

Node 24.22.1；本 worktree `npm --prefix src/IM/frontend ci --ignore-scripts --offline` 成功。

- 首轮完整 Web 套件：189 文件、1696 项，1690 通过、6 失败。日志 `/tmp/feat934-web-full.log`。
- 修复新增配置加载在 `offline_cached` 时不应发请求、资料入口，以及旧语义断言。定向复验中的离线缓存/冷启动记录均通过；日志 `/tmp/feat934-web-closure.log`（该轮其余两个失败后续闭环）。
- 最终相关复验：8 文件 58 项通过（`/tmp/feat934-web-closure2.log`）；最后变更的认证/账号/first-use 3 文件 20 项通过（`/tmp/feat934-web-finaltests.log`）。没有将此前未重跑的整套结果写成“全量全绿”。
- 最终完整前端 build 通过（exit 0；Vite built in 15.34s），日志 `/tmp/feat934-web-build-final.log`。
- `git diff --check -- src/IM/frontend` 通过。

上述证明构建和行为回归，不等于真实 UI 体验通过。未启动长期产品服务，真实宽窄屏/主窗口观察由集成现场承接。
