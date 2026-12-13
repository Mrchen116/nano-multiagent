# 使用统计发行与回流闭环设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design，独立 Gate 2
- target: 4afc0d4f5e743d05f27956ae8b5070a6225efa85，基线 de5964070
- review_mode: full
- mode_reason: 首轮，覆盖 incident、design、IM delta 和 M1 骨架。
- started_at: 2026-12-13T18:50:38+09:00
- completed_at: 2026-12-13T18:52:15+09:00
- duration: 97s

### Verdict

Issues Found · 1 CRITICAL / 1 WARNING

### Coverage 与证据

- 对照首发审计 03、04、13 统计部分与派工，范围限于新发行、配置与回流。未引入旧包适配、iOS 页面、生产改动或一次性迁移。M1 单组覆盖交付和服务路径，未与助手配置或原生界面并行任务争用职责。
- 正式入口 `.github/workflows/node-release.yml` 的 source、desktop、publish 与 `desktop-candidate.yml` 的两个打包 job 证实缺少发行选择。Mac 的 `scripts/package-macos-desktop.py:140-190` 与 Windows 的 `scripts/build-desktop-windows.ps1:99-138` 汇入同一归档脚本。由归档脚本校验字段、发行端验证选定提交产物，符合职责。Windows 安装器 `CrewdenDesktop.iss:37-47` 分别清理并复制 seed 与 home，生命周期脚本 48、99–107 行目前一律拒绝 defaults。精确比较两份配置并保留独立 Node 来源检查能解决冲突。
- `apps/desktop/src/host_server.rs:590,673` 先同步 seed，再载入安装选择。`usage.rs:186-205,253-312` 按接收方核对授权并后台重试，`local_im.rs:1627-1635` 清理继承配置。`apps/im-server/src/usage.ts:63-105`、`usage-worker.ts:34-81` 与 `usage-team.ts:15-49` 已区分宿主、账号、所有者。复用现有授权与队列可行，聊天路径无需同步网络。实包、断开与恢复、授权变化、五类指标与管理员看板留给实施后产品旅程验证。
- `apps/im-server/src/main.ts:100-110` 的 public-server 固定本地 Tunnel 对端，`server.ts:279,328-342,507` 关闭全局代理信任并独立装配收发和下载。抽取 `identity-routes.ts:150-156` 的精确对端和单 IP 判断替换 `usage.ts:150` 的直连键符合信任边界。同一 NAT 共用来源额度的限制已明确。
- delta 锚定 `docs/specs/im/usage-telemetry.md`，只增加发行与来源保证，原授权、故障隔离和指标场景仍适用。改用其他配置注入方式或等效的来源处理实现也能满足该契约。无模型输入或新增界面设计决定，无需 Agent Context 审查或新原型。已按 product-journey-review 核对实际载体和恢复证据，见下列问题。本轮未做实施验收。

### 历史问题闭环

首轮无历史问题。

### Issues

- **R1-C1 · CRITICAL** — `design.md:49,69-71,77` 对没有本地 Docker 的情况仅安排导出 YAML 和环境映射验证，遗漏可用的真实容器旅程。`.github/workflows/docker-im.yml:115-125,171-205,336-365` 的 PR smoke 已会加载本次镜像、启动标准 Compose、导出并启动第二套 Compose。仅验证映射或沿用默认关闭的启动检查，无法发现变量已传入却未生效、导出后仍沿用来源授权等问题。请将两种 Compose 在本地或现有 CI 使用本次镜像和隔离测试值的可观察统计结果列为验收证据，例如通过真实同意状态和鉴权接收请求核实收发角色并核查导出隔离。明确如何复核原始记录和区分待 CI 项，不需发布镜像或外联。
- **R1-W1 · WARNING** — `design.md:51` 依据页面源码不变决定不录，但 `src/IM/frontend/src/features/usage/usage-consent.tsx:91-100,133-149` 表明启用发行配置会让安装者首次看到预选项、详情与可操作的设置开关。首发用户由无法选择变为可选择，单张看板截图无法展示本人选择与撤回。请安排一条启用配置候选的简短授权旅程，注明平台、视口及是否作前后对照。可复用同一验收现场，按派工保留实际变化页面同状态截图。

### Recommendations

- **R1-R1** — 对 IM 单独配置接收 URL 但未给写入令牌的情况，建议明确按设计第 28 行的成对校验关闭发送能力。`usage.ts:29-34,92` 当前仅凭接收地址就可能显示可用，`usage-worker.ts:56,79` 会携带空令牌请求。保留独立接收角色。

### Author Resolutions

- R1-C1 accepted。docker-im.yml 已具备两套 Compose 实跑环境，Runbook 和 M1 补入镜像授权与回环收发验证、导出隔离与 CI 原件复核。
- R1-W1 accepted。发行配置改变开关可用性，审查安排补充 Mac 候选授权和撤回录屏及同状态截图。
- R1-R1 accepted。IM 发送侧缺少令牌时禁用，独立接收侧仍可工作，见关键决策。

## Round 2

### Metadata

- reviewer: Codex /root/design，独立 Gate 2
- target: 1562374707de1c48a901967f23ef6d33c22c11f9
- review_mode: delta
- mode_reason: 缺令牌时的发送侧决定和真实容器验证方案有局部变化。M1 补充现有 Compose 范围的验证载体，单组边界、依赖、退出标准和共享接口不变。
- started_at: 2026-12-13T18:52:54+09:00
- completed_at: 2026-12-13T18:53:18+09:00
- duration: 24s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- retained_from: Round 1。核对 4afc0d4f5 至 156237470 的差异，仅涉及设计四处和审查记录。首发范围、授权与指标契约、代理信任、两端发行和来源校验维持原判断。
- 本轮复核真实容器的收发路径、导出隔离、录屏与发送缺参处理。以下为方案可执行性判定，容器、候选和看板实测仍须由实施与产品旅程审查给出结果。

### 历史问题闭环

- **R1-C1 · closed** — 作者接受并补充两套容器实测。`design.md:69,77` 要求标准和导出 Compose 使用同一受审镜像、隔离令牌和容器内回环，验证未授权、所有者授权到管理员汇总，检查导出内容并复核 Actions 日志。`.github/workflows/docker-im.yml:102-122,165-172,204-211,350-355,367-372` 已有不推镜像的入口、两套镜像选择和所有者身份。`usage.ts:111-113,125-153` 配合显式私网许可支持回环和扩展统计接口，`usage-worker.ts:47-59,93-96` 在团队授权后立即触发采样上报，足以通过轮询验证。
- **R1-W1 · closed** — 作者接受。`design.md:51` 明确 Mac 候选 Web 面、1440×900、说明与同意至撤回连续录屏，辅以同状态开关对照和看板截图，覆盖首次可见的授权交互。
- **R1-R1 · closed** — 作者采纳。`design.md:29` 明确发送地址缺写入令牌时不开放发送授权，独立接收令牌仍负责下载计数，与 `server.ts:328-342,507` 的收发配置分工一致。

### Issues

无。

### Recommendations

无新增建议。
