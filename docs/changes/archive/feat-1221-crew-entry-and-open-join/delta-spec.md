# feat-1221: Delta Spec

## 归并目标

1. `docs/specs/im/auth-tenancy.md`
2. `docs/specs/im/desktop-client.md`

---

## Delta 1: `docs/specs/im/auth-tenancy.md`

### MODIFIED Requirement: 实例能力发现驱动多端认证与找回入口（`GET /im/v1/auth/config`）

- 除 `team_name` 与 `public_application_enabled` 外，新增可选字段 `team_welcome_note`（团队自定义欢迎简介，或非 Solo 实例由环境变量 `IM_TEAM_WELCOME_NOTE` 预设）、`admission_mode`（`invite_only | approval_required | open_instant`）与 `open_join_capacity_reached`（仅当开启开放加入且有效真人成员数达到上限时为 `true`）；仍不向未登录访客返回任何成员列表或精确成员人数。

### MODIFIED Requirement: 团队通过邀请链接与可选公开申请接纳新成员（扩展支持中心化开放加入上限）

- 每个团队始终支持邀请链接（生成链接附带可选 `&team=<团队名>` 展示参数供跨服确认提示，目标页仍以服务端权威 `team_name` 为准）；团队设置保留 `public_application_enabled`（默认关闭）。
- 非受管本机（非 Solo）中心化服务额外支持由所有者/管理员在团队设置中开启「开放加入（免审批）」（`open_join_enabled`，默认关闭）及可选的「自动加入人数上限」（`open_join_max_members`，按 `active` 真人成员数在注册事务内原子统计；支持可选运维环境变量 `IM_OPEN_JOIN_MAX_MEMBERS` 作为最大上限天花板）：
  - 未达上限时，无邀请密码注册与首次第三方注册直接成为 `active` 成员（不经过审批）；
  - 达到上限时（含并发抢满最后一名额），新的无邀请注册优雅降级为 `pending` 待审批申请，不报错丢表单；
  - 有效邀请码注册与管理员手动批准均不受自动加入上限阻断；停用成员使有效成员数低于上限后自动恢复免审批加入；
  - 受管本机（Solo）团队不支持开启 `open_join_enabled`（服务端返回 `422` 拒绝）。
- 团队设置（`GET / PUT /im/v1/team/settings`）与实时事件 `team.settings_changed` 同步支持 `welcome_note`（最长 200 字符）、`open_join_enabled`、`open_join_max_members` 与只读 `open_join_max_members_ceiling`。

### MODIFIED Requirement: Web 注册与加入入口按团队加入方式呈现

- 登录页标题呈现团队名称，副标题优先呈现 `team_welcome_note`（留空时 Desktop 远端登录展示强调交流体验、电脑与私有助手归本人掌控及可随时切换空间的默认引导）。
- 当团队开启公开申请或开放加入时，登录页页脚提供「注册」直达 `/register`，访问 `/join`（非失效邀请态）亦直接重定向至 `/register`，消除二选一中转页；`/register` 表单内嵌默认折叠的选填邀请码/邀请链接输入，支持同服实时预检并动态切换提交按钮为「注册并立即加入」，以及跨服邀请链接的原地确认卡片（优先展示团队名并附主机地址，确认态隐藏旧团队提交按钮）。
- 当团队仅限邀请时，登录页页脚展示「使用邀请加入」，`/join` 默认展开邀请输入框。
- `/membership` 等待页同时支持 `pending` 与 `rejected` 账号输入同服有效邀请码/链接直接转正为 `active`，并对开放加入并发满员降级展示清晰提示。

---

## Delta 2: `docs/specs/im/desktop-client.md`

### ADDED Requirement: Desktop 未登录认证页空间切换与本机团队入口

- 当认证页已取得当前团队名称时，Desktop 内联空间条默认以「当前空间：<团队名> · 切换空间」呈现，不直接暴露裸 IP 与黄色内网 HTTP 警告；网络故障或未知团队名称的恢复页保持完整技术服务地址展示以便排障。
- 点击「切换空间」以独立居中模态弹窗打开，展示当前空间、「本机团队 · 私密独享」（明确说明不连接公共服务器、消息与数据留在自己电脑）与已保存空间列表，下方提供默认留空的「加入其他团队」输入框，同时兼容服务根地址与完整团队邀请链接（粘贴含 `%` 编码团队名的链接时在保留 URL 结构字符转义的前提下自动解码 Unicode 团队名展示，识别目标团队名并一键「前往加入」直达受邀注册页），低频「网络代理设置」收置于弹窗页脚。
- Desktop 登录页、非受邀注册页、仅限邀请加入页（`/join`）与待审批等待页底部提供轻量的本机团队直达入口；受邀注册页页脚不重复堆叠本机团队入口。
