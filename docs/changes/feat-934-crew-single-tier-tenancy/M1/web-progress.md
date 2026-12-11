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

## 真实 Web 自检（M1 过渡流程）

- 主 Agent 提供的 daily 隔离实例 `http://127.0.0.1:52829`；测试视口 1280×900 与 390×844，使用独立 Playwright sessions `feat934-web-admin`、`feat934-web-applicant`、`feat934-web-pending`。没有修改 PA、工具或运行配置。
- 实际页面快照与截图位于 `output/playwright/feat934-m1-web/`；CLI 原始 snapshots 在 `.playwright-cli/page-2026-12-11T14-22*` 至 `14-28*`。页面是集中起栈时的 M1 bundle；后续主 Agent 修改的文案须以重建后的页面补验，不能把当前源文件变化当作这些画面已更新。
- `team-settings-wide.png`：1280 上团队设置、邀请和成员列表按同一容器顺序排布，名称输入与保存关联清楚，Owner 角色可见。
- `team-settings-narrow.png`：390 上设置按竖向布局呈现，名称、保存、公开申请折叠区与邀请链接未溢出。设置名保存到 `Design Review Crew` 后真实 `/auth/config` 读取一致；允许公开申请变为 true 后注册不再要求邀请码。
- 关闭公开申请且不带邀请的真实注册请求返回 403 `invite_required`（`closed-registration-response.json`）。M1 的注册页仍是带必填邀请码的过渡表单，点击空邀请提交会原位显示 `Enter an invite code to register.`；不是 M2 的完整 `/join` 页。
- UI 生成邀请，访客从真实 `/register?invite=...` 注册虚构账号 `m1invite_dec11`：201、`membership_status=active`、`team_role=member`、团队名正确；进入首次设置后可继续到 `/chat`（`invited-chat-narrow.png`）。无需二次申请或审批。
- 开放申请后从 `/register` 注册 `m1pending_dec11`：201、`membership_status=pending`、`team_role=null`、无 `team` 数据；进入等待页。直接访问 `/chat` 被导回 `/membership`，没有聊天/成员数据（`pending-wide.png`、`pending-narrow.png`）。
- 管理员刷新成员页，390 宽下可同时辨认申请人的名称、用户名、Pending approval 状态及 Approve 按钮（`pending-member-narrow.png`）；批准返回 200 active/member。申请人手动 Refresh status 后进入首次设置。M1 不包含 M2 自动轮询与聊天内审批，因此未宣称这些功能通过。
- 普通 member 直接访问 `/settings/company` 返回 `/chat`，没有展示管理操作。

### 自检问题与恢复

- 一处已向主 Agent 报告的旧模型文案：实测注册副标题仍显示 `A space of your own. Then an assistant to work with you.`，首次设置入口显示 `Explore my space first`。后续源码已找不到这些字串，须重建后复查；本 worker 未修改冻结源码。
- 初始设置是 `Test User's Crew` / `public_application_enabled=false`，已通过 UI 还原，`restored-auth-config.json` 与 `initial-auth-config.json` 一致。测试生成的邀请在结束前撤销；两个虚构成员保留在隔离库供后续 reviewer 复查，随 daily 实例由主 Agent 回收。
- 这是实施者自检，不是独立体验批准。已观察范围没有布局或操作阻塞；未观察 Desktop 原生宿主与 iOS，未声称全端通过。

- 自建三个 Playwright session 已逐一 close 并收到 closed 回执；共享 daily 服务保持运行交还主 Agent。`observed-results.json` 保存去除令牌的返回状态摘要，初始/恢复 auth-config 已机械比较相等。
