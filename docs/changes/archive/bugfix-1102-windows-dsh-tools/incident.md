# bugfix-1102 Windows DSH 工具与审批回归

## Relations

关联 chore-1090 的 Windows 定向扫雷与 bugfix-1098 的评测控制通道。

## 原始报告

> 注意不要削弱CI的保障

交接范围为 DSH 工具目录、权限与审批的 13 个测试文件。用户要求独立分析，不改既有 CI，不跑完整六片，不调外网业务。

## 现象与复现

对照 Actions [首轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 和 [次轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408) 的 Windows 后端日志，按文件和测试名匹配，23 条重复失败，次轮另有一条子会话重启超时。以次轮这 24 条为回归基线，验收运行所在文件全部用例。

## 影响范围

Windows 回归信号不可靠，可能遮蔽真实越权或工具缺失。尚无生产数据损坏证据。排除 CLI、Dreaming、评测通道实现与其他线程的文件。

## 根因分析（RCA）

- 157835756668 的 worker 实际持有 pwsh，目录额外含 DSH 自带 diagnose-windows-sandbox-acl。固定 bash 和无平台 Skill 的断言在 Windows 错判。
- 157835756854 的临时目录写死 /tmp，157835756796 的 CC 路径写死斜杠。短目录 RUNNER~1 与真实目录 runneradmin、JSON 转义和 CRLF 也会导致同一文本被误判。路径差异可能进入权限或指令去重链路，须以真实读写和审批记录判断。
- 157835757967 的 RPC 中断、插件诊断丢失、普通写入缺失和多进程重启超时需分别取证。原 CI 以 Linux 为主，不能排除真实生产问题。

## 修复方向

### Requirement: 按宿主精确验证能力和隔离

#### Scenario: S1 工具与 Skill
- WHEN 在 Windows 和 POSIX 运行 Global、PA、子会话与空选择
- THEN 只出现该平台允许的 shell 和 Skill，真实 shell 返回标记，工具禁用和子会话范围继续生效。

#### Scenario: S2 审批
- WHEN 原生工具访问普通、受保护、越界或符号链接目标，或重启后继续同一子会话
- THEN 文件结果与逐次审计符合 CC/Codex 和下游约束，项目授权证据不重复。

#### Scenario: S3 上下文与扩展
- WHEN 变更配置、换窗、重启、安装损坏和修复后的插件或进入评测沙箱
- THEN 最终请求中可见能力、正文、路径、隔离与诊断保持既有契约，沙箱始终不暴露外部凭据与动态 MCP。
