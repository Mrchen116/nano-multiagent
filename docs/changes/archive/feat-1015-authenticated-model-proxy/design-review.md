# feat-1015: 支持配置需账号密码认证的 HTTP/HTTPS 模型代理 — Design Review

## Round 1

- **Reviewer**: independent Gate 2 `change-design-reviewer` (subagent `cefed419-76f9-42b5-8412-2eb8ad4a43fd`)
- **Target**: `docs/changes/feat-1015-authenticated-model-proxy/` (`spec.md`, `design.md`, `specs/im/agents-nodes.md`, `specs/im/desktop-client.md`, `M1-authenticated-proxy/.gitkeep`) @ commit `0e7faf16b`
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，完整核对现状断言、关键决策、代码生成管线、安全脱敏与回滚边界、delta-spec、五端对齐矩阵、审查安排与 milestone 退出标准。
- **started_at**: `2026-12-18T14:54:54+09:00`
- **completed_at**: `2026-12-18T15:03:47+09:00`
- **duration**: `8m53s`

### Verdict

**Changes Requested**（0 CRITICAL / 3 WARNING / 3 Recommendations）

整体方案架构边界清晰、契约拆分合理、现有能力复用恰当，且 delta-spec、五端对齐矩阵、审查安排、关键旅程录屏与 milestone 均符合 `change-workflow.md` 规范；但存在 **3 项可在实施前直接修清的具体设计缺口/矛盾**（脱敏正则缺陷与日志查询旁路、重启失败回滚与停用代理时的 `process.env` 残留、以及前端自动拆分与冲突凭据拦截规则矛盾），修订后即可复审放行。

---

### Coverage 与证据

1. **现状断言核对（全部核实吻合）**
   - `packages/product-contracts/src/desktop-local-wire.ts:13`、`packages/product-contracts/src/desktop-local.ts:117,142,176`、`packages/product-contracts/src/agent-health.ts:95`：行号与现状完全一致；当前 `inspect` 与 `config` 共用三字段 `proxy`，`extractDesktopProxySettings` 原样输出代理环境变量，`sanitizeFailureDetail` 未脱敏 URL userinfo。
   - `scripts/generate-desktop-http.ts` 与 `scripts/render-desktop-local.ts:13-77`：核实 `validator()` 使用 `z.toJSONSchema(wire, {io:'input'})`，对可选字段 `str.optional()` / `bool.optional()` 自动生成 `obj.get("<k>").is_none_or(|v| ...)`；`desktop-http.ts:111,189,200` 的 `localInspect` / `localConfig` 自动消费读侧 `proxyInspect`，`localAdminCommands.config.input` 消费写侧 `proxyInput`，无需改造生成器即可拆分 `proxyInspect` / `proxyInput` 并保持 `GeneratedWKBridge.swift` 零漂移。
   - `apps/desktop/src/host_server.rs:2607,3182` 与 `apps/desktop/src/local_node.rs:1398`：核实 `handle_local_config` 经 `stdin` 传参并通过 `admin_config_input` / `valid_local_config_reply` 校验。
   - `apps/node/src/local-admin.ts:252,830,916,1107,1137,1186,1226-1248` 与 `apps/node/src/lifecycle.ts:546-574,744-760,817-826`：核实行号与逻辑一致，同时发现回滚路径存在 `process.env` 未清理缺陷（见 `R1-W2`）。
   - `src/IM/frontend/src/features/settings/models/model-proxy-dialog.tsx:19-30,104-106,118-125,167,179`、`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx:35-74,384-397,795-848`、`src/IM/frontend/src/features/settings/models/models-page.test.tsx:492,530`：行号与断言完全吻合。
   - `packages/dsh-integration/src/model-setup.ts:20-103` 与 `apps/node/src/model-probe.ts:28-81`：核实模型验证/发现失败仅返回脱敏闭集 `diagnostic_code` 与标量元信息（无原始错误原文泄露）。
   - 实测 Node.js `http.setGlobalProxyFromEnv()` 与 `@deepseek-ai/dsh-http-proxy` (`undici` `ProxyAgent`)：`encodeURIComponent` 编码的 `http://user:P%40ss%3A123%23%2520%5C%20@127.0.0.1:<port>` 在两条通路均可 100% 无损还原为 `Basic` 鉴权头 `user:P@ss:123#%20\ `；但部分凭据形态（无密码或无账号）在 `undici` 中存在行为差异（见 `R1-R2`）。

2. **架构判断与职责边界**
   - 将 `proxyInspect` / `proxyInput` 拆分层放在 `packages/product-contracts/src/desktop-local-wire.ts`，将纯解析/合成/脱敏函数放在 `desktop-local.ts`，并由 `scripts/generate-desktop-http.ts` 单向驱动 Rust 校验器生成，符合 `AGENTS.md` / `SPEC.md` 边界且避免跨端漂移。
   - 前端抽取共享 `src/IM/frontend/src/desktop/desktop-proxy-fields.tsx` 同时服务 `ModelProxyDialog` 与 `DesktopLocalComputerCard`，避免了当前两处表单与校验分叉。
   - 核实不触碰 `onboarding-page.tsx`，也不命中 `scripts/ci_change_scope.py` 的 `JOURNEYS`。
   - 核实 `packages/personal-assistant/assets/` 下所有随包内置 Skill（`nanoassistant-docs/references/getting-started.md:10`、`nano-node-management/SKILL.md:51`），均仅为高层概括，无工具参数或模型可见状态变化，不触发 `agent-context-review`。

3. **Delta-spec、五端对齐矩阵、原型边界、审查安排与 Milestone 核对**
   - `specs/im/agents-nodes.md` 精确锚定 `docs/specs/im/agents-nodes.md:943`（`### Requirement: Web 与桌面端接入模型时可处理所选节点的网络代理`），保留全部原有 4 个 Scenario 并合理扩展，无过约束条款。
   - `specs/im/desktop-client.md` 精确锚定 `docs/specs/im/desktop-client.md:171`（`### Requirement: Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`），完整保留全部原有 Scenario（含 ACP 热更新、实时目录真相源、Chrome 配对与回滚）。
   - `./scripts/docs-check` 在本 worktree 实跑通过（264 maintained Markdown sources, 77 required routes）。
   - `## 五端对齐矩阵` 完整覆盖 5 端且与 `scripts/check_platform_parity.py` 双向门禁兼容（`Web: shared`、`Desktop (macOS/Windows): native-sync`、`iOS: platform-exempt`、`Node: native-sync`）。
   - 原型边界：本单是在两个既有表单容器内增补标准账号/密码输入、只写状态与拆分/作用域提示，无新页面构图或新导航流，不要求生成 `prototype.html`，且已安排 `1344×900` 与 `840×680` 实页走查与录屏。
   - `## 本次审查安排` 与 `**关键旅程录屏**` 覆盖 `change-code-review` + `frontend-experience-review` + `product-journey-review`，符合 `scripts/check_change_unit_archived.py` 结构化要求；`Runbook for Reviewer` 所列 `./scripts/e2e-up.sh --wt ... --vite --main-config ...` 经核对与 `scripts/e2e-up.sh` 参数一致。
   - `M1-authenticated-proxy/.gitkeep` 存在，`## Milestones` 含 `[reviewer]` 与 `[worker]` 退出标准；无一次性部署迁移。

---

### Issues

#### `R1-W1` [WARNING] `redactUrlCredentials` 正则定义存在捕获组缺失与两处真实漏脱敏，且 `readLogTail` 未限定“先脱敏再过滤”

- **位置**：`design.md` L133（`## 关键决策` → §5）、`apps/node/src/local-admin.ts:830-845`、`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx:73`
- **证据**：
  1. `design.md` L133 规定将 `https?://[^/\s@'"`<>]+:[^/\s@'"`<>]*@` 替换为 `$1[redacted]@`。该正则**缺少捕获组 `(...)`**，按此实现会直接把 `$1` 当字面量输出为 `$1[redacted]@`。
  2. 正则中 `[^/\s@'"`<>]+:` 使用了 `+`（要求冒号前至少 1 个字符），而 `design.md` L102、L175 明确支持无账号 token 代理 `http://:tok@origin`。该正则对 `http://:tok@proxy.corp:8080` **完全不匹配**，会导致 `:tok` 明文泄露在 `readLogTail`、`sanitizeFailureDetail`、`extractLogFailure` 与回滚错误中。
  3. 正则中密码段 `[^/\s@'"`<>]*@` 遇到第一个 `@` 即截断；若日志或原始报错中出现含未编码 `@` 的代理链接（如 `http://u:P@ss@proxy:8080`），仅替换 `P@`，剩余 `ss@proxy:8080` 仍明文暴露。
  4. `apps/node/src/local-admin.ts:839-844` 的 `readLogTail` 先用 `query` 过滤原始日志行再截尾。若实现时在过滤之后才调用 `redactUrlCredentials`，则通过 `GET /desktop/v1/local-node/inspect?log_query=<猜测密码片段>` 可形成旁路探测；同时 `desktop-local-computer-card.tsx:73` 的 `localizeConfigSaveError` 兜底分支会直接展示 `raw` 错误文案。
- **未修后果**：违背 `spec.md`「运行日志与失败诊断不泄露代理密码」与 `specs/im/desktop-client.md` 脱敏保证；实施者照设计稿落地即引入 `$1` 错字面量与 `:tok@` 明文密码泄露。
- **修订要求**：
  1. 在 `design.md` 决策 5 修正 `redactUrlCredentials` 规则，显式使用捕获组并允许空用户名与密码内 `@`（例如 `/(https?:\/\/[^\s/'"`<>@]*:)[^\s/'"`<>]*@/gi` → `$1[redacted]@`，覆盖 `u:p@`、`:tok@` 与 `u:P@ss@` 且止于 `/` 或空白/引号）。
  2. 明确 `readLogTail` 必须**先逐行脱敏、再执行 `query` 关键字过滤**；并明确 `local-admin.ts` 校验/回滚错误出口与前端 `localizeConfigSaveError` 兜底文案均做脱敏或仅返回固定本地化提示。

#### `R1-W2` [WARNING] 重启失败回滚与关闭代理路径未清理 `local-admin` 进程 `process.env` 中已写入的认证代理环境变量，导致回滚后的节点继承失败代理凭据

- **位置**：`design.md` L19-20、L213-216；现状代码 `apps/node/src/local-admin.ts:1226-1241`、`apps/node/src/lifecycle.ts:546-574, 817-826`
- **证据**：
  - `apps/node/src/local-admin.ts:1227-1238` 在重启前执行 `applyGatewayEnvironment(nextValue)`（直接修改当前 `local-admin` 进程的 `process.env`），随后调用 `manageGateway(config.path, nextValue, 'restart')`（`lifecycle.ts:822` 以 `env: process.env` 启动后台 Gateway）。
  - 当重启失败进入 `catch (restartError)` 回滚路径时，代码还原 `config.yaml` 后调用 `applyGatewayEnvironment(restored.value)` 再拉起 `manageGateway(restored.path, restored.value, 'start')`。
  - 但 `apps/node/src/lifecycle.ts:546-574` 的 `applyGatewayEnvironment` **只写入 `config.gateway.environment` 中存在的键，从不删除已不存在的键**（包括 9 个 `DESKTOP_PROXY_MANAGED_KEYS`）。
  - 当原本未配置代理（或无 `NO_PROXY`）的节点提交了一个不可达/错密码的认证代理并触发回滚时，`restored.value.gateway.environment` 中不含 `NODE_USE_ENV_PROXY` / `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`，因此 `local-admin` 的 `process.env` 仍残留刚写入的失败认证代理环境变量；随后 `manageGateway(..., 'start')` 会带着这份**已被回滚的坏认证代理与明文密码**重启原节点。同理，若 `local-admin` 进程继承了宿主环境中的代理变量而用户显式关闭代理（`enabled: false`），也存在残留风险。
- **未修后果**：配置不可达认证代理触发回滚时，原节点无法恢复到无代理可用状态（回滚自身失败或原节点/子 CLI 持续带着已拒绝的代理凭据运行），直接违反 `spec.md` 场景 4 与 `specs/im/desktop-client.md`「重启未就绪时保留/自动回退至原先可用的节点运行状态」。
- **修订要求**：
  - 在 `design.md` 明确 `updateLocalNodeConfig`（及 `applyGatewayEnvironment` 或重启前后的环境快照恢复逻辑）必须在写入新环境前对 `process.env` 做受控同步/恢复：
    1. 在桌面托管的 `updateLocalNodeConfig` 中，当目标 `gateway.environment` 未启用代理（或移除 `NO_PROXY`/用户变量）时，显式清理此前由 `nextValue` 或既有配置写入的 `DESKTOP_PROXY_MANAGED_KEYS`（及被移除的托管键），并在回滚时严格恢复至 `applyGatewayEnvironment(nextValue)` 之前的 `process.env` 快照后再应用 `restored.value`；
    2. 在 M1 退出标准与测试计划中补充一条 `apps/node/tests/desktop-local-admin.test.ts` 回归验证：无代理节点保存坏认证代理触发回滚后，恢复拉起的进程环境不再残留 `NODE_USE_ENV_PROXY`/`HTTP_PROXY` 等失败代理凭据。

#### `R1-W3` [WARNING] 前端“失焦/保存自动拆分”与 `spec.md`「独立凭据 + 地址内嵌冲突凭据阻止保存」存在行为矛盾，且后端冲突判定对空串/假值存在歧义

- **位置**：`design.md` L127（`决策 4`）、L176-177（`凭据解析与持久化真值表`）、L192 vs `spec.md` L49、L63
- **证据**：
  1. `spec.md` L63 明确要求：“在已填写独立账号密码的同时又在地址框保留冲突凭据”时，**两处入口均阻止保存并展示一致错误提示，保留用户当前表单输入**。
  2. 但 `design.md` L127 仅规定：“在 `onPaste` 时立即拦截含凭据的链接并拆分填入对应字段……在 `onBlur` 与点击保存时兜底调用同一拆分函数”。若用户先在独立输入框填写了 `代理账号 = alice` / `代理密码 = pass1`，又在地址栏输入 `http://bob:pass2@proxy.corp:8080` 并点击保存（点击保存会先触发地址栏 `onBlur`），无条件调用拆分函数会直接**覆盖**用户已填写的 `alice`/`pass1`，永远不会命中 `spec.md` L63 的冲突拦截，反而静默丢弃用户输入。
  3. 同时，用户已有已保存代理（`initial.username = olduser`, `has_password = true`）时，全选地址栏粘贴一条新完整代理链接 `http://newuser:newpass@newproxy:8080` 的覆盖行为也未与“手工填写冲突凭据”区分清楚。
  4. 后端真值表 `design.md` L176-177 写为“`username`/`password`/`clear_password` 均未提供” vs “提供了 `username`/`password`/`clear_password`”，未界定显式传入空串 `username: ""`、`password: ""` 或 `clear_password: false` 属于“未提供”还是“冲突”。
- **未修后果**：前端与 `spec.md` L63 验收场景直接冲突，实施时要么让冲突拦截测试失败、要么误伤“已有代理时直接粘贴新链接”或 `userEvent.type` 场景；前后端对 `username: ""` / `clear_password: false` 的判定也可能不一致。
- **修订要求**：
  1. 在 `design.md` 决策 4 明确前端拆分与冲突的精确边界：
     - 当独立凭据区无用户已填冲突值（独立账号与密码均为空且未标记清除，或 `onPaste` 替换未手工改动独立凭据的初始已保存表单）时，自动拆分并写入干净地址、账号与掩码密码；
     - 当用户已在独立账号/密码栏填写了非空凭据（且与地址栏内嵌凭据冲突）或已勾选清除密码时，`onBlur` 与提交保存不得静默覆盖，而应保持用户输入草稿并在保存时按 `invalid_proxy_credentials` 阻断提示。
  2. 在 `design.md` 接口 §2 明确后端 `mergeDesktopEnvironment` 冲突判定条件：`url` 含内嵌凭据且 `(Boolean(proxy.username) || Boolean(proxy.password) || Boolean(proxy.clear_password))`（即仅非空 `username`、非空 `password` 或 `clear_password === true` 视为提供了独立凭据字段），同时明确空 userinfo（`http://@host:8080`）的校验结果（拒绝为 `invalid_proxy_credentials` 或 `invalid_proxy_url`）。

---

### Recommendations

- **`R1-R1`**：`splitDesktopProxyUrl`（`design.md` L115）建议补充两条边界防护：
  1. 协议匹配正则使用大小写不敏感 `/^(https?):\/\/(.*)$/i` 并归一化为小写 `http:` / `https:`，避免粘贴 `HTTP://...` 报错；
  2. 防止含路径/查询/锚点且带 `@` 的地址（例如 `http://proxy.corp/foo@bar` 或 `http://proxy.corp?email=a@b.com`）被朴素 `lastIndexOf('@')` 误拆成指向无关主机 `http://bar` / `http://b.com` 的合法代理（至少拒绝第一个 `:` 之前的 `rawUser` 中出现 `/`、`?`、`#`）。
- **`R1-R2`**：建议在 `design.md` 注明实测确认的运行时边界：`http://user:pass@host` 在 Node `fetch`（`EnvHttpProxyAgent`）、DSH `undici` `ProxyAgent` 与 `node:https` 均正常发送 `Proxy-Authorization: Basic`；仅账号 `http://user@host` 在 DSH `ProxyAgent` / `node:https` 发送 `Basic base64("user:")` 但 Node 内置 `fetch` 不发；仅密码 `http://:tok@host` 仅在 `node:https` 与外部 CLI 生效（`undici` 不发认证头）。后端保留对既有 `:tok@origin` 的兼容是合理的，但文档与测试注明边界可避免排障误判。
- **`R1-R3`**：`packages/product-contracts/src/desktop-local.ts:132` 历史实现允许保存带尾斜杠的代理地址（如 `http://127.0.0.1:7890/`）；若升级后 `extractDesktopProxySettings` 归一化去掉尾斜杠，旧配置用户在首次只改执行引擎时可能因 `sameEnvironment` 差异触发一次非预期重启。可在 `design.md` 明确该一次性归一化预期，或在未改代理字段时保持原值兼容。

---

## Author Resolutions (Round 1)

针对 Round 1 提出的全部 3 项 WARNING 与 3 项 Recommendation，均已在 `design.md` 原地修订（保留 Round 1 审查正文与裁决不变）：

1. **`R1-W1`（脱敏正则、先脱敏再过滤与兜底错误脱敏）**：
   - 将 `design.md` 决策 5 的 `redactUrlCredentials` 修正为带捕获组的 `/(https?:\/\/[^\s/'"`<>:]*:)[^\s/'"`<>]*@/gi` → `$1[redacted]@`，同时覆盖标准 `u:p@`、无账号 token `:tok@`、含未编码 `@`/`:`/`#`/`?` 密码及含 `@` 用户名，且遇 `/` 或空白即止、不误伤普通 URL 路径或查询串中的 `@`。
   - 明确 `readLogTail` 必须**先逐行执行 URL 凭据与 `Basic`/`Bearer` 鉴权头脱敏，再执行 `query` 过滤**，消除 `log_query` 旁路探测；并明确 `local-admin.ts` 错误出口与前端 `localizeConfigSaveError` 兜底分支均不裸显未脱敏原文。
2. **`R1-W2`（重启失败回滚与停用代理的 `process.env` 残留清理）**：
   - 在 `design.md` 决策 5 与接口 §2 明确 `updateLocalNodeConfig` 在调用 `applyGatewayEnvironment(nextValue)` + `manageGateway(..., 'restart')` 前先保存 `process.env` 快照，并显式删除目标配置中已移除的 `DESKTOP_PROXY_MANAGED_KEYS` 与用户环境变量；失败回滚路径在还原 `config.yaml` 后严格恢复 `process.env` 快照并清理不在恢复配置中的托管代理键，再拉起原节点。
   - 在 `M1-authenticated-proxy` 退出标准与风险缓解中补充 `apps/node/tests/desktop-local-admin.test.ts` 的失败回滚与停用代理 `process.env` 清理回归测试要求。
3. **`R1-W3`（前端自动拆分与冲突凭据拦截边界 + 后端冲突判定 + 空 userinfo）**：
   - 在 `design.md` 决策 4 明确区分：`onPaste` 仅在独立凭据为空或未偏离初始已保存值时自动拆分替换，一旦用户已手工填写独立凭据或已勾选清除密码则绝不静默覆盖；`onBlur` 与保存仅在独立凭据区完全为空且未勾选清除时才兜底拆分，否则保留全部草稿并按 `invalid_proxy_credentials` 阻断提示。
   - 在 `design.md` 接口 §2 明确后端精确冲突判定 `hasSeparateCredentialIntent = Boolean(proxy.username?.trim()) || Boolean(proxy.password) || Boolean(proxy.clear_password)`（空串/`false`/`undefined` 不误判为冲突），并显式将空 userinfo（`http://@host:8080`、`http://:@host:8080`）拒绝为 422 `invalid_proxy_credentials`。
4. **`R1-R1`、`R1-R2`、`R1-R3`（三项建议全部吸收）**：
   - `R1-R1`：`splitDesktopProxyUrl` 使用大小写不敏感 `/^(https?):\/\/(.*)$/i` 并归一化协议，增加标准 `new URL` 无 userinfo 且含 path/query/hash 的前置拒绝守卫（拦截 `http://proxy.corp/foo@bar`、`http://proxy.corp:8080/foo@bar`、`http://proxy.corp?email=a@b.com`、`http://proxy.corp#a@b`）以及 `rawUser` 禁止 `/`、`?`、`#` 的校验。
   - `R1-R2`：在接口 §2 注 2 与风险 4 明确记录实测确认的 `undici` / `node:https` / CLI 对双侧凭据与单侧凭据（`user@` / `:tok@`）的运行时认证头边界。
   - `R1-R3`：在决策 2 与风险 4 注明存量带尾斜杠代理 URL 在升级后首次保存时一次性规范化为 canonical origin（触发一次平滑重启，后续无关编辑稳定命中免重启热更新）。


---

## Round 2

- **Reviewer**: independent Gate 2 `change-design-reviewer` (subagent `cefed419-76f9-42b5-8412-2eb8ad4a43fd`)
- **Target**: `docs/changes/feat-1015-authenticated-model-proxy/` (`design.md` diff `0e7faf16b..cd2d70411`) @ commit `cd2d70411be6784691200186a7cda6508b171b6e`
- **review_mode**: `closure`（含修改段落 `delta` 核验）
- **mode_reason**: 仅 `design.md` 针对 Round 1 提出的 3 项 WARNING 与 3 项 Recommendation 做了有界修订，需求、共享契约结构、delta-spec、五端对齐矩阵与审查安排未发生变化；核实全部历史问题闭环并验证新修订段落无新增缺陷。
- **started_at**: `2026-12-18T15:08:18+09:00`
- **completed_at**: `2026-12-18T15:09:05+09:00`
- **duration**: `47s`

### Verdict

**Approved**（0 CRITICAL / 0 WARNING / 0 Recommendations）

Round 1 全部 3 项阻断 WARNING 与 3 项 Recommendation 均已在 commit `cd2d70411` 的 `design.md` 中完整收口，经实测校验新脱敏正则与粘贴拆分守卫逻辑无回归，满足 Gate 2 放行标准。

---

### Coverage 与证据

- **变更范围**：`git diff 0e7faf16b..cd2d70411 --stat` 仅触及 `docs/changes/feat-1015-authenticated-model-proxy/design.md`（+42/-12 净增行）与 `design-review.md`（仅追加 `Author Resolutions`）。
- **未受影响项**：`retained_from: Round 1`（`spec.md`、`specs/im/agents-nodes.md`、`specs/im/desktop-client.md`、`M1-authenticated-proxy/.gitkeep`、五端对齐矩阵、审查安排、关键旅程录屏、Runbook 与契约代码生成管线验证均未变动，沿用 Round 1 全量核查证据）。
- **新增修订实测核验**：
  - 使用 Node.js 实测 `design.md` L140 的 `/(https?:\/\/[^\s/'"`<>:]*:)[^\s/'"`<>]*@/gi` → `$1[redacted]@`：验证 `http://user:pass@proxy.corp:8080`、`http://:tok@proxy.corp:8080`、`http://u:P@ss:1@proxy.corp:8080`、`http://user@corp.com:P@ss@proxy.corp:8080`、大写 `HTTP://USER:SECRET@PROXY:8080` 及同行多 URL 均正确脱敏，且 `http://proxy.corp:8080/api?email=a@b.com` 不误伤。
  - 使用 Node.js 实测 `design.md` L117-120 的 `splitDesktopProxyUrl` Step 2 前置守卫：验证 `http://proxy.corp/foo@bar`、`http://proxy.corp:8080/foo@bar`、`http://proxy.corp?email=a@b.com`、`http://proxy.corp#a@b` 均被正确拒绝为 `invalid_proxy_url`，而 `http://w00123:P@ss:123@proxyhk.huawei.com:8080`、`http://w00123:pass#123@proxyhk.huawei.com:8080`、`http://w00123:pass?123@proxyhk.huawei.com:8080`、`http://w00123:pass/123@proxyhk.huawei.com:8080` 均正常进入拆分。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-W1` | 修正 `redactUrlCredentials` 捕获组与正则；明确 `readLogTail` 先脱敏再过滤；明确错误出口与前端兜底脱敏 | `design.md` L140、L144-146、L291 + Node.js 正则实测（覆盖 `u:p@`、`:tok@`、`u:P@ss:1@`、`user@corp:P@ss@`）；`M1-authenticated-proxy` 已纳入 `readLogTail` 先脱敏再过滤回归测试 | `closed` |
| `R1-W2` | 在 `updateLocalNodeConfig` 引入 `previousEnv` 快照恢复与已移除 `DESKTOP_PROXY_MANAGED_KEYS`/用户键清理，并补 M1 回归测试 | `design.md` L147-150、L194、L268、L291 明确重启前清理与失败回滚严格恢复快照再应用 `restored.value`，覆盖无代理→坏代理回滚及停用代理两类残留场景 | `closed` |
| `R1-W3` | 细化前端 `onPaste` / `onBlur` / 保存的拆分与冲突拦截边界；明确后端 `hasSeparateCredentialIntent` 与空 userinfo 拒绝 | `design.md` L132-134（`onPaste` 仅在为空或未偏离初始已保存态时拆分，`onBlur`/保存仅在独立凭据全空且未勾选清除时兜底拆分，否则保留草稿阻断）、L191-193、L196、L209、L291 全部一致收口 | `closed` |
| `R1-R1` | 大小写不敏感协议匹配 + Step 2 `new URL` 防误拆守卫 + `rawUser` 禁 `/`/`?`/`#` | `design.md` L117-120 + Node.js 实测核验 | `closed` |
| `R1-R2` | 在接口注 2 与风险 4 记录 `undici` / `node:https` / CLI 单侧凭据认证头边界 | `design.md` L197、L269 | `closed` |
| `R1-R3` | 在决策 2 与风险 4 注明历史带尾斜杠代理 URL 升级后首次保存一次性规范化预期 | `design.md` L104、L269 | `closed` |

---

### Issues

无。

### Recommendations

无。
