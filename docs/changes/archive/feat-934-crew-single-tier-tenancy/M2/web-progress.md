# M2 Web 首轮实施记录

## 范围和状态

基于 `c24842db7` 的当前 worktree，修改 Web 非 Desktop 目录；Desktop worker 负责 `desktop/team-invite.ts` 的安全解析和切服，本块直接复用。另按 root 派发同步 `tests/team-membership.browser.ts`。未修改自动生成文件、未提交或推送、未归并 canonical specs、未启动或停止 GUI/真实服务。

## 已实施

- `/register` 等待 auth config 和 invite-preview 后才呈现表单；有效邀请显示目标团队和邀请横幅、无邀请码输入；公开申请标题和提交动作明确需要批准；无邀请且关闭申请或邀请无效跳转 `/join` 对应状态。邮箱两步保留同一团队语义，邀请码继续传入注册/发码/OAuth。
- `/join` 展示仅限邀请/失效/公开申请；粘贴由共享 parser 校验，同源站内跳转，跨源先确认目标主机和不转移当前登录的提示；确认后 Web 顶层前往规范化邀请 URL，Desktop 交宿主切服。
- 等待页 5 秒和 focus 自动刷新；pending/rejected/suspended 状态卡无团队数据、无手动刷新。批准短暂确认后按首次设置/聊天分流；拒绝态同源邀请兑换恢复，不再注册或重新申请。
- 聊天搜索下方审批入口，非管理员/离线隐藏。宽屏锚定弹层，窄屏底部抽屉；逐行批准/拒绝和处理反馈、分页加载、成员管理链接、清空后关闭隐藏。消费 `?join_requests=1` 原生通知入口，收到实时申请事件刷新列表。
- 首用欢迎不再覆盖有公开申请、邀请或 pending 的单人 owner 聊天侧栏，防止审批入口被首用页面遮住。
- 官网各公共注册链接改为加入入口，主下载行动保留；菜单/Me 切换空间改为切换团队。

## 测试与证据

- 新增 `team-admission.test.tsx`：7 项通过，覆盖四态、无二次申请、公开申请开启时保留邀请、跨源确认取消、5 秒自动批准、focus 拒绝与邀请兑换。
- 新增 `join-requests-entry.test.tsx`：5 项通过，覆盖角色隐藏、批准/拒绝/清空、51 人分页、通知自动展开、窄屏抽屉关闭。
- 受影响既有 auth/home/membership/onboarding/事件测试 8 文件 75 项通过（`/tmp/feat934-m2-existing-tests.log`）。
- 最终产品源码 build 通过，`/tmp/feat934-m2-web-build-final.log`（Vite 9.87s）。随后仅新增 first-use 避让审批入口的测试并补 API 注释；产品行为未再改动，新增测试在全量回归中通过。
- 全量 Web 回归通过：192 文件、1728 项（160.89s），原始记录 `/tmp/feat934-m2-web-full.log`；包括 Desktop worker 同期新增测试。
- 最终新增测试的 TypeScript 检查通过（`/tmp/feat934-m2-web-typecheck.log`，exit 0），`git diff --check` 通过。
- `team-membership.browser.ts` 从旧 personal-space/join/manual-refresh 改为真实注册即申请、聊天内审批、自动进入、普通权限和停用吊销；本 worker 按任务边界未执行 GUI，root 将集中执行该脚本。

## 未验证边界

本块仅完成代码与组件回归。没有把 CSS/DOM 测试写成原型 1280/390 的真实视觉通过；原型对照、跨源/宿主实际导航、真实自动批准和录屏留给 root 集中的新版服务现场及独立审查。
