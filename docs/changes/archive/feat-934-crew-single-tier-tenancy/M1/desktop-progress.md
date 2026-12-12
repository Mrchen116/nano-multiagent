# M1 Desktop / Docker 实施记录

## 已改动

- Desktop 团队切换数据新增 `team_name`；名称来自会话内服务端 `team.name`，成功读取 `/auth/me` 后按服务/账号/epoch 更新持久缓存。离线使用缓存，未取得名称时显示本机团队或服务主机；旧本地标签不再作为展示权威。
- 移除本地改名输入和 config 更新能力，保留后台驻留/移除与多团队隔离；单人启动与 Node 资产导入文案统一为团队。
- 本机 IM 启动不再写 `IM_REGISTRATION_MODE`。
- Docker 导出副本以 `soloMode: true` 升级旧数据，仅改所有者用户名/密码，沿用团队初始化、名称、成员、公开申请和 Agent/PA 可见范围；临时会话/配对/网络托管状态仍清除。
- 导出及根 Compose 均移除退役注册变量；迁移说明不再误称 PA/对话不在导出包中。
- Docker CI 同步团队名、owner/member角色与邀请直接入队，真实导出恢复后分别登录所有者和成员并回看历史。新增 `workflow_dispatch.validation_only`（默认 true）：只构建加载当前分支镜像并执行原有容器冒烟，不登录或推送镜像；tag发布保持原路径。

## 验证

- `cargo test --manifest-path apps/desktop/Cargo.toml config::tests --lib`：3/3。
- `cargo test --manifest-path apps/desktop/Cargo.toml multiworkspace_manage_remove_non_resurrection_and_background_solo_hot_switch --lib`：1/1，服务端团队名与拒绝本地改名、后台驻留/移除隔离通过。
- `pnpm exec vitest run apps/node/tests/solo-bridge-agents.test.ts apps/node/tests/solo-bridge-models.test.ts`：5/5（先构建 Node 及 workspace 依赖）。
- `pnpm exec vitest run apps/im-server/tests/docker-migration-export.test.ts`：3/3，包括旧 Solo 副本迁移、source不改动、CLI导出/非root归档、媒体与真实服务登录回看。
- 工作流 YAML 与每个 `run` 块 `bash -n` 通过；`git diff --check` 通过。
- `cargo test --manifest-path apps/desktop/Cargo.toml host_server:: --lib`：21 passed、1 既有 ignored（CI 在同树 Node/Web 完整构建后显式执行的跨线测试）；团队名缓存、会话隔离、多团队和网络托管测试通过。缓存fixture的刷新令牌与mock不匹配曾触发正常会话吊销，最终固定refresh暂不可用以独立观察`/auth/me`更新，非产品失败。

## 集成验收边界

以上不是完整 M1 G3。真实受审 `Crewden.app` 主窗口、Docker容器及录屏在 root 集成后继续执行；本机未安装 docker，不能用源码测试替代容器。用 `gh workflow run docker-im.yml --ref <受审分支> -f validation_only=true` 获取真实容器证据；须确认该分支提交包含本次workflow，禁止用默认dispatch路径推送发布镜像代替验收。

本任务未修改或启动生产服务；测试临时库/归档已由测试回收，未提交，由root统一集成。
