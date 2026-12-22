# bugfix-1096 Windows 本地 CLI 测试替身无法执行

## 原始报告与范围

用户要求“注意不要削弱CI的保障”。Step 1B 交接要求“拒绝误用真实外部 CLI。保留真实进程 argv 和秘密保护、身份、恢复、停止、清理、审批断言。”仅修复 CLI 测试替身和直接依赖其运行的跨平台观测。排除发行、更新、模型回退、轨迹、codex-approval-native 和配置检查专项。无产品体验变更。

## 现象与复现

[windows-2025 六片基线](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 的 job 157762927021 中 main-engine-recovery 38 项失败 37 项，首次恢复读 wire 得 ENOENT。local-worker-drivers 的 7 个失败含 Worker codex not found on PATH。worker-models 探针返回 null。Node、DSH 插件、委派、CLI Dreaming 与社交命令测试也有同构入口。范围按入口核实，不把所有超时或清理错误归因于此。

## 根因分析与修复方向

POSIX 用 chmod 和 shebang 启动脚本。Windows 直接指定脚本不能创建目标进程，裸名按目录查 .exe/.cmd/.bat，扩展名缺失和冒号拼接 PATH 还可能让查找越过替身。原 Linux 测试无法暴露此差异。统一测试侧入口，保留生产驱动和完整协议。若真实进程已收到请求仍未履约，另行归因，不改变预期掩盖问题。

## Requirement 受控 CLI 执行与回归保障

### Scenario 直接命令与恢复

WHEN Node 或主运行时启动显式测试命令，THEN 真实子进程记录请求、参数与身份，正常续接已有会话，冲突拒绝续接，停止和失败后按各用例回收。

### Scenario 外部 Worker 与插件

WHEN 运行按名称发现的 Worker 和插件测试，THEN 仅受控进程响应，审批、秘密隔离、工具调用、取消与清理结果在 Windows 和 POSIX 上受检。
