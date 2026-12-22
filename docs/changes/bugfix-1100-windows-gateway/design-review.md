# Windows Gateway 版本布局设计审查

## Round 1

### Metadata

- reviewer: gateway_design（独立 Gate 2）
- target: unit/bugfix-1100-windows-gateway@6b9fcffca，基线 origin/develop@4dad9a8f8，incident.md 和 design.md
- review_mode: full
- mode_reason: 首轮覆盖全部需求、架构、验证与 M1
- started_at: 2026-12-23T01:34:43+09:00
- completed_at: 2026-12-23T01:35:47+09:00
- duration: 64s

### Verdict

Approved

0 CRITICAL / 0 WARNING。此轮结论仅覆盖设计。Windows 运行与实施后的独立验收留在 M1。

### Coverage 与证据

- **失败归属**。核对运行 51091637783 的原始日志，157762927021.txt 行 961–978、1008–1031 的单实例、快速失败、代理脱敏、异配置恢复，以及 157762927167.txt 行 949–951 的配对后台启动，均出现相同的发布身份异常。前者行 988 的锁竞争和后者行 955 的安装脚本失败分别处理，定向运行范围与五个失败相符。
- **组装与职责**。apps/node/src/cli.ts 的后台命令经 lifecycle.ts:1043–1052 调用 windows-platform.ts:39–51 选出的宿主。packaging/windows-host/GatewayHost.cs:90–115、201–219、258–313 通过当前用户的计划任务运行 serve，独立检查版本名与 .ready 后才创建进程。关闭登录触发仍可按需启动。packaging/desktop/windows/DesktopGatewayHost.cs:545–584 另有源码入口。选用标准宿主和每例独立目录，复用 windows-host.test.mjs 的目录形态并使用真实 CLI，保留生产职责。不能移植该宿主测试中的模拟子进程充当 DSH。release.ts:63–85 另核对清单及元数据，结合 claimGateway 发布的身份及实际进程路径能区分源码误启动。
- **合法启动与停止**。lifecycle.test.ts 的环境、重复启动、强杀后 ready 转换、新运行时 PID、stop 后退出以及错误 birth 保护都有对应证据。main.ts:84–87 与 packages/dsh-integration/src/client.ts:131–167 支持将配置标记传给实际子进程并核对 PID。异配置场景保留只读分类、持锁清理、拒绝接管和原状态留存。device-pairing.test.ts:143–283 分别核对默认前台配置与指定后台配置在本地 IM 的在线节点。bootstrap.ts:32 将 owner 及自启选择写入配置，适用于计划任务。按本例宿主路径回收注册与正常停止断言分开，清理不会替代退出证据。
- **错误可辨认**。通过独立宿主 serve 分别触发非法激活 SHA 和合法 SHA 下的错误 .ready，能区分选版失败与启动失败。隔离副本在前台模块注入故障，保持 cli.ts 的真实调度和 lifecycle.ts 的日志提取、脱敏与退出判断。原快速失败小于 8 秒及指定缺失模块、代理认证与凭据脱敏断言仍适用。合法布局若继续失败，设计已要求保留反例并重新分析产品路径。
- **契约与验收**。docs/specs/gateway/service-lifecycle.md 行 124–163 的独立后台、停止与身份规则继续成立。仅调整测试，其他能提供同等真实进程证据的夹具也符合要求。无 spec delta、生成接口、内置 Skill、用户交互、交付包或迁移变化。五端矩阵的 Node 跨平台对照及其余端豁免合理，无需原型、录屏或额外专项。M1 单组覆盖两个 Requirement，独立代码审查结合真实 windows-2025 定向日志、macOS 对照和 PR 门禁足以判断本范围，不能据此推断安装器或完整 Windows 六片通过。临时工作流只用于本分支，交付时移除。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

R1-R1 在 Windows 证据中分别记录错误 SHA 和错误 .ready 对应的宿主报错，便于排除共同的路径错误导致两例同时非零退出。

### Author Resolutions

R1-R1 accepted。分别断言两个错误的原文并在证据中记录，确保共同的宿主执行失败不能误判。设计无变化。
