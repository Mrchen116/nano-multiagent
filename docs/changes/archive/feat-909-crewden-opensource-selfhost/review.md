# feat-909: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[specs/im/auth-tenancy.md](specs/im/auth-tenancy.md)、[specs/im/agents-nodes.md](specs/im/agents-nodes.md)
- 实际 `executed_base` / `validated_at`：`origin/develop` (`73212b4fd8739f0cfd622603d3337c92069b3c2e`) / `a1ba14bfcb47f168a7c596a92f6e9d17a55e86e8`（Round 1 首审 `479a62cd7`，Round 2 闭环复审 `a1ba14bfc`）
- 最终 `effective_base` / `effective_through` 与保留依据：`origin/develop` (`73212b4fd8739f0cfd622603d3337c92069b3c2e`) / `a1ba14bfcb47f168a7c596a92f6e9d17a55e86e8`；`origin/develop` 未前进，Round 2 仅修补 Round 1 缺陷项，未触及范围的 Round 1 独立审查与真实验证结论全部沿用
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码正确性、需求完整度、契约同步、安全边界、Docker 单镜像产物与测试质量 | `change-code-review`，独立子代理 G1（`19ff342a-805b-45f9-b017-e10bec066494`），Round 1 全量 + Round 2 `closure` | pass | Round 2 复审 `a1ba14bfc` 确认 F1/F2/F3/G2-2 全部闭环：`Dockerfile` `prod-deps` 在 pnpm 11.7.0 隔离复现下零 `@deepseek-ai/*` 且 `fastify`/`sharp`/`zod` 完整；`(cd apps/desktop && cargo test --lib)` 45 passed / 0 failed（含 `initial_setup_persists_session_and_strips_refresh_token_from_webview`）；`pnpm exec vitest run` 2 files / 9 tests 与前端 `initial-setup-page.test.tsx` 5 tests 全绿；`pnpm check:client-contracts`、`pnpm inventory:contracts`、`./scripts/docs-check`（261 docs / 75 routes）与 `pytest tests/contract/`（170 passed）全绿；`git diff --check` 无异常 |
| 最终 delta-spec 与实现及长青契约对齐校对 | `change-code-review`（`corrected-delta`），独立子代理 G1（`19ff342a-805b-45f9-b017-e10bec066494`），Round 1 + Round 2 确认 | aligned | `specs/im/auth-tenancy.md` 与 `specs/im/agents-nodes.md` 的 Requirement/Scenario 与 `apps/im-server`、`packages/product-contracts`、`apps/desktop`、`src/IM/frontend` 实现及测试逐条一致，锚点准确可归并 |
| 空白实例首访 `/setup` 闭环、并发 409、CLI/重启持久会话、429 冷却、回环双源登录与官方 Release 回退主旅程 | `product-journey-review`，独立子代理 G2（`889cdc26-701c-4018-8335-4872b3598831`），Round 1 全量 + Round 2 `closure` + PR CI 真实 Docker 容器冒烟 | pass | 针对隔离空白 live IM（`http://localhost:18109` 与 `http://127.0.0.1:18109`，预构建前端与轨迹产物）在真实 Chromium 中走通：空白 `/` 302 `/setup` → 注册首个管理员 (`201`) → `/onboarding` → 重启后 Cookie 恢复会话 → `127.0.0.1` 回环登录 (`200` → `/chat`) → 并发双提交 `409` → 真实 `429` 冷却恢复 → 实网拉取 `v2.6.1` 官方 Release 清单及离线降级；独立执行 `node apps/im-server/lib/main.js init-admin` 验证退出码 0。此外在 GitHub Actions `ubuntu-24.04` 真实 Docker daemon（`.github/workflows/docker-im.yml`）中通过 `docker compose up -d` 实跑容器冒烟：验证非 root `node`（uid 1000）、零 `@deepseek-ai/*`、`sharp` Linux 原生扩展、`0600` `.im_jwt_secret` 自动生成、空库 `302 /setup` → `201` 建管 → `409` 锁死 → 官方 `v2.6.1` 安装清单自动拉取 → `docker restart` 后 Cookie 续期与 `127.0.0.1` 登录 → 独立空卷 `docker exec ... init-admin` 全部通过 |
| `/setup` 桌面端与移动端中英文视觉、表单原位校验、429/409 反馈、首页下载区与 Crewden 品牌体验 | `frontend-experience-review`，独立子代理 G2（`889cdc26-701c-4018-8335-4872b3598831`），Round 1 全量 + Round 2 `closure` | pass | 真实 Chromium 桌面 `1440px` 与移动 `390x844` 中英文截图目检通过（`r2-01..04` 及 Round 1 `01..13`）：无横向溢出、无控制台错误或失败请求；真实 429 在中英文下均正确渲染本地化冷却提示（`Too many requests. Try again in 899 seconds.` / `请求过于频繁，请在 899 秒后重试。`），无裸 i18n key 泄漏，提交按钮正确禁用且保留用户输入 |

## Findings 与关闭

1. **F1（CRITICAL，已关闭）**：`Dockerfile` `prod-deps` 阶段因 pnpm 11 默认将根 `package.json` 中的 `@deepseek-ai/dsh` 依赖并入 workspace 安装，导致单镜像生产依赖层仍包含 `@deepseek-ai/*`。
   - **Resolution (`a1ba14bfc`)**：在 `Dockerfile` `prod-deps` 安装前使用内联 `node -e` 剥离根 `package.json` 的 `dependencies` 与 `pnpm-lock.yaml` 的根 importer `dependencies` 区块，并将构建期守卫加固为同时检查 `/app/node_modules/@deepseek-ai` 与 `/app/node_modules/.pnpm/@deepseek-ai+*`。
   - **独立关闭依据**：G1 在隔离临时工作区使用 pnpm 11.7.0 实跑该步骤及双守卫，确认零 `@deepseek-ai/*` 且 `fastify`/`sharp`/`zod` 完整；作者另实跑裁剪后目录启动 `apps/im-server/lib/main.js serve` 并验证 `/health` 返回 `{"status":"ok"}`。

2. **F2（CRITICAL，已关闭）**：`apps/desktop/src/host_server.rs` 中新增测试 `initial_setup_persists_session_and_strips_refresh_token_from_webview` 因 `spawn_fake_im` 的 `/im/v1/auth/refresh` 固定返回 `u-1` 而非 `/im/v1/auth/setup` 创建的 `u-admin`，触发 `409` 会话上下文不匹配。
   - **Resolution (`a1ba14bfc`)**：在 `spawn_fake_im` 中使用 `Arc<Mutex<Value>>` 追踪当前登录用户，使 `/im/v1/auth/setup` 切换活跃用户为 `u-admin` 且后续 `/im/v1/auth/refresh` 返回同一身份，并新增 `user.id == "u-admin"` 与 `is_company_admin == true` 断言。
   - **独立关闭依据**：G1 独立执行 `(cd apps/desktop && cargo test --lib)`（45 passed, 0 failed）与专项测试全绿；作者全量 `(cd apps/desktop && cargo test)` 50 passed, 0 failed。

3. **F3 / G2-1（Minor / Blocking UX，已关闭）**：`README.md:98` 与 `README.zh-CN.md:98` 的 `docker exec crewden-im init-admin ...` 绕过了镜像 `ENTRYPOINT`，在容器内会报 `init-admin: not found`。
   - **Resolution (`a1ba14bfc`)**：双语 README 统一改为 `docker exec crewden-im node /app/apps/im-server/lib/main.js init-admin --username root --password '<strong-password>' --display-name Root`。
   - **独立关闭依据**：G1 与 G2 均核对 `README.md:98`、`README.zh-CN.md:98` 与 `Dockerfile:79,103` 一致，G2 实跑该 `node .../main.js init-admin` 命令验证成功创建管理员。

4. **G2-2（Blocking UX，已关闭）**：`src/IM/frontend/src/features/auth/initial-setup-page.tsx:188` 在 HTTP 429 冷却横幅中引用了不存在的 i18n key `auth.common.retryIn`，会导致界面裸露 key 文本。
   - **Resolution (`a1ba14bfc`)**：改为复用已有双语 key `company.cooldown`，并补充后端 429 限流测试（`apps/im-server/tests/selfhost-bootstrap.test.ts`）与前端 429 本地化渲染测试（`src/IM/frontend/src/features/auth/initial-setup-page.test.tsx`），同时移除 `apps/im-server/src/context.ts` 中未使用的 `allowedBrowserOrigins` 属性。
   - **独立关闭依据**：G2 在真实 Chromium 对 `http://localhost:18109/im/v1/auth/setup` 触发真实 429 并目检中英文截图（`r2-03-setup-429-en.png`、`r2-04-setup-429-zh.png`），确认双语冷却文案完整且无裸 key；G1 核对源码与单元测试全部通过。

5. **F4（非阻塞记录）**：客户端先直接访问 `/about` 再纯前端点击返回 `/` 且此前未触发 `/im/v1/auth/config` 缓存时，因 `PublicHomePage` 保持零额外 fetch 不变量，首次冷缓存 SPA 返回不会重跳 `/setup`（正常 `GET /` 由服务端 302 `/setup`，Desktop 经 `/login` 跳 `/setup`）。该行为符合 `first-use-entry.test.tsx` 既有零请求约束，保留为已知边界。

## 流程收口

- 重要目标和关键设计覆盖：Crewden 开源品牌与 `CONTRIBUTING.md`、MIT 许可保留、单容器 Docker 自托管配置与 GHCR 多架构工作流、`IM_JWT_SECRET` 自动持久化、空白库一次性浏览器 `/setup` 管理员初始化（Web + Desktop 宿主代理 + 跨端契约代码生成）、未配置本地发布目录时的默认官方 GitHub Release 清单回退与离线降级、以及英文根 `README.md` + `README.zh-CN.md` 均已完整实现并获独立审查通过。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`aligned`（G1 独立确认；随本轮归档合并至 `docs/specs/im/auth-tenancy.md`、`docs/specs/im/agents-nodes.md` 与 `docs/specs/im/spec.md`）
- 版本变化后保留 / 补验的判断与依据：Round 2 提交 `a1ba14bfc` 仅修改 `Dockerfile`、`README.md`、`README.zh-CN.md`、`apps/desktop/src/host_server.rs`、`apps/im-server/src/context.ts`、`initial-setup-page.tsx` 及对应 2 个测试文件；G1 与 G2 对全部变更面及关联回归项完成独立补验，未变更面沿用 Round 1 独立验收结果。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已终止隔离 live IM 守护进程（端口 `18109` 经 `lsof` 核实无监听），已删除 `/tmp/crewden-feat909-g2-live` 与 `/tmp/crewden-prod-deps-check*` 临时目录；开发 worktree `.worktrees/feat-909-crewden-opensource-selfhost` 按仓库规则保留至 PR 合入后由合并或接手方清理。
- 交付范围与剩余事项：推送 `unit/feat-909-crewden-opensource-selfhost` 并提交面向 `develop` 的 PR，已完成 PR CI 真实 Docker 容器构建与运行冒烟测试及 `packaging/desktop/windows/installer-lifecycle.ps1` 官方回退隔离修复；不自动合并。
