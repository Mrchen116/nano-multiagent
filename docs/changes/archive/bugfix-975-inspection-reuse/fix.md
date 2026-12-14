# bugfix-975 Windows 检查租约遇 PID 复用后恢复

## Relations

- Related: refactor-682，gateway/agent-capabilities.md

## 原始报告

2026-12-14 现场附件 Pasted text.txt 第 3 项（Windows 11 + WSL IM）：“节点 capabilities 持续 503 Catalog inspection unavailable，所有 agent 回合报"Runtime input acceptance is unavailable"；inspection 在 recovery 阶段反复 catalog_cleanup_failed（实测 27 次）。”

## 现象 / 复现

在隔离检查目录放入 id/pid 租约，使其 PID 指向晚于租约启动的无关进程。重复请求与重启都无法通过 recovery。聊天报错另查因果。

## 根因

0812c67ef 引入的独立检查要求回收前确认 worker 退出，保护聊天与存活状态。recover 只区分 PID 不存在、标记匹配和身份不明，无法区分 PID 后来被分配给其他进程。失败后新请求仍读到同一租约。必须保留身份不明时的拒绝和正常孤儿清理。

## 本次审查安排

独立代码审查 M1-fix，核实存量租约的时间证据、进程与目录安全、重试和重启，用隔离子进程与模拟 Windows 查询复核。后台恢复无可视操作，不录屏。

## 修复

M1-fix（f74655c6b、f09c46982）。Windows 一次读取 Win32_Process 的命令行和创建时间，沿用 lifecycle.ts 的进程出生时间判据。检查进程先启动、后同步写 inspection.json，故即使只有 id/pid，普通文件的创建时间和最后写入时间也提供上界。只有非空命令行缺少对应标记且启动时间严格晚于两者时，跳过终止流程，仅回收旧目录。同时查询 ParentProcessId 指向租约 PID 的进程。PID 已复用时，子进程创建时间不明、等于或早于替代者均保留现场。父进程缺失而仍有直接子进程也保留。仅凭旧租约无法重建中间父进程已退出的深层后代。标记匹配且时间不冲突的孤儿继续走原终止和退出确认路径。查询失败、身份不明或证据冲突保留租约。无格式迁移，无契约变化。

## 验证

- 修前隔离测试在 restarted.initialize 抛 catalog_cleanup_failed。修后 Node 24.22.1 执行 tsc -p packages/dsh-integration 和 vitest run packages/dsh-integration/tests/configuration-inspector.test.ts，12 项通过。macOS 使用临时可执行文件模拟 PowerShell 的返回，实际启动无关子进程和 DSH，验证缺少时间、时间不晚、重新检查、重建实例后清理与真实目录返回；既有用例覆盖正常孤儿与原持有者退出后重试。未运行 Windows CIM、Windows 进程树终止或 WSL 端到端。
- apps/node/src/capability-requests.ts 透传 InspectionError.code。用临时 transport 向 apps/im-server/src/node-rpc.ts 的 node.capabilities.resolve 注入 catalog_cleanup_failed，得到 503 Catalog inspection unavailable。
- apps/node/src/main.ts 捕获 inspector.initialize 失败。DSH configuration.prepare 需 preview，已有配置的 session.submit 无此直接依赖。共享检查器在聊天前后均拒绝 catalog 时，真实 DSH 进程配本地模拟模型执行 session.ensure / submit / lookup，返回 accepted=true 且 terminal.kind=completed。
- develop 基线和报告版本 66b54ed09 的受控源码均未找到完整聊天错误文本。现场只报告清理后能力查询恢复，无同一输入的执行日志，无法确认聊天报错由租约引起。以上实验只覆盖已配置 DSH，不代表现场所有引擎、IM 投递或真实模型。
