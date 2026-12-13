# M2 Desktop 实施记录

基线 `c24842db7`，本轮仅改 Desktop 与前端 `desktop/`；共享 `TEAM_MEMBERS` endpoint 由root加入并生成。未动 M1 模型导入修复、canonical 或保留的实际运行现场。

## 行为

- `team-invite.ts` 导出 `parseTeamInviteInput(raw,currentOrigin)` 与 `joinDesktopInvite(origin,code)`。前者只接受安全服务上的标准邀请URL或纯邀请码，拒绝userinfo、脚本协议、公网HTTP、异常路径、fragment、重复invite及额外query；返回canonical URL不带原站凭据。后者跨服务时经原有host切服/upsert与auth partition清理，同源保留当前solo工作区，再进入 `/register?invite=`。
- Desktop团队切换弹窗保留普通服务器地址加入，同时可粘贴邀请。跨源先显示目标主机，用户确认后才切换；返回修改保留输入。
- Rust resident notification daemon以owner/admin身份分页读pending成员，以用户ID（该用户只有一次申请）建立首次静默基线；WS连接后再次检查捕获连接间隙，随后响应 `team.join_requests_changed`。失焦且首次出现的申请才通知，聚焦时仅记已见；同一账号重连保留去重，换账号/团队重置并重新建立静默基线。
- 使用既有native投递及作用域通知链接，目标 `/chat?join_requests=1`；不增加Web通知链，不修改聊天未读数。

## 验证及边界

- `npm --prefix src/IM/frontend test -- src/desktop/team-invite.test.ts src/desktop/__tests__/desktop-multiworkspace-switcher.test.tsx src/desktop/desktop-solo-switch.test.tsx`：3文件20/20通过。
- `cargo test --manifest-path apps/desktop/Cargo.toml notifications:: --lib`：6/6通过（含新申请通知/分页权限2项与既有消息/未读/线程提醒）。
- `git diff --check` 通过。
- 未启动或操作GUI/live实例、未打包；真实窗口与原生系统通知仍需最终集成版本独立验收。未提交或push，由root集成。
