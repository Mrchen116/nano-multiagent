# bugfix-960 设计审查

## Round 1

### Metadata

- reviewer target 为独立 Codex Agent `/root/design`，审查 `b9181de2b` 相对 `82e605000` 的 incident.md、design.md、M1-distribution 骨架及审计 05/06/13。
- review_mode 为 full，mode_reason 为首次 Gate 2 审查。
- started_at 2026-12-14T00:55:13+09:00，completed_at 2026-12-14T00:58:52+09:00，duration 0:03:39。

### Verdict

Issues Found，0 CRITICAL / 2 WARNING。

### Coverage 与证据

- 05 的版本漂移成立。根 docker-compose.yml:3 和 apps/im-server/src/docker-migration-export.ts:209,220 都默认 latest。apps/desktop/src/host_server.rs:2215–2245 从当前版本目录执行 export-migration，scripts/build-desktop-archives.py:566 已打入 .nano-release.json，故由打包器携带发行摘要、IM 导出器就近读包、发布器校验双方的职责合理。复用 scripts/publish-node-release.mjs 的分包校验和匿名下载，避免让 Desktop 在导出时查询活动标签。先按版本取索引、再按摘要验证双架构来源与提交，符合仅新装范围，无需迁移线上状态。
- 06 依据 apps/desktop/src/config.rs:682–685,1045、host_server.rs:4708、Web 的 desktop-server-bar.tsx:206 和 desktop-workspace-switch-dialog.tsx:152–153。iOS NanoIMApp.swift:205 和 docs/operations/prod-fleet.md:50 使用 im.nanoim.win。保留本机优先、私有预设、内网和邀请确认符合 desktop-client.md:127–130,250–273。替换示例无需另做布局原型。
- 13 已核对 node-release.yml 的两条 Mac 路径，desktop-candidate.yml:193–225 的统计配置及安装 smoke。packaging/desktop/windows/installer-lifecycle.ps1 已对照官方 policy 的存在性和哈希，审计所述一概拒绝文件的条件已消失。apps/im-server/src/install.ts:148–157 保留 iOS 可空入口。usage-telemetry.md 的本人开关与故障隔离继续适用。
- 单 M1 的依赖、五端范围、.gitkeep 与退出标准合理。product-journey-review 的实包启动、首聊与回流、真实导出、隔离官网、Windows 和 Docker CI 原件及录屏计划适用。无模型决策改动。未操作线上、私有配置或发包。本轮仅核对验收设计，正式签名、公证、生产镜像和真机仍无实证。

### 历史问题闭环

首次审查，无历史问题。

### Issues

- **R1-W1** design.md:53–55 仅有归并摘要，unit 尚缺 docs/specs/CONTRIBUTING.md 要求的 specs/im/desktop-client.md 与 specs/im/agents-nodes.md。尤其 agents-nodes.md:979–982 现称提交仅供追溯，新规则要求来源提交匹配才能发行。请在对应 delta 明确命名版本、发行校验和私有来源的范围，保留 MODIFIED 各自未变场景，包含本机优先、显式地址与未绑定镜像的行为。否则门禁和现行承诺会出现两套解释。
- **R1-W2** design.md:16,29,59 对未绑定镜像的私有或开发候选仅规定在迁移指南中说明。现有 src/IM/frontend/src/features/settings/remote-access/solo-docker-export-dialog.tsx:159–160,354–374 引导用户上传后直接复制运行 docker compose up -d，绕开指南，缺 CREWDEN_IM_IMAGE 时必然失败。请让复制入口明确未绑定时的设置前提，保证正式包仍可直接运行，并覆盖两种情形。无需新增配置界面。

### Recommendations

- R1-R1 在 Docker smoke 注入本地镜像前，先用 docker compose config --images 解析带测试摘要的发行 Compose 和迁移 Compose，核对缺省引用。显式覆盖后的运行证据单独保留。

### Author Resolutions

- R1-W1 accepted。补齐 specs/im 下两份 MODIFIED 全文，修正追溯与发行门禁的关系，保留私有发布。
- R1-W2 accepted。design 关键决策明确在复制入口和指南同时写出条件，保留官方一键命令。
- R1-R1 accepted。Runbook 增加默认解析与覆盖运行两层验证。
