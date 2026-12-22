# bugfix-1100 Windows 后台 Gateway 测试使用合法版本目录

## Relations

chore-1090 的 [windows-2025 后端分片 51091637783](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783)，当前基线 4dad9a8f8。

## 原始报告

“处理 Gateway 发布目录 Windows 身份校验的 5 个真实失败，含 lifecycle.test.ts 与 device-pairing.test.ts。检查当前源码模式和打包启动支持边界，准备合法隔离版本布局，保留 SHA/.ready、实例身份、进程唯一性、崩溃原因、脱敏、重启与拒绝错误身份保证。若实际是产品缺陷按流程修，勿削弱校验。只负责此类。”

## 现象与复现

在 Windows Server 2025 构建 Node 和两个 Windows 宿主。job 157762927021 的 lifecycle 四例（单实例、快速失败、代理脱敏、异配置陈旧状态）及 157762927167 的 CLI 配对后台阶段都从源码路径启动标准宿主，得到 Invalid active Windows release identity。日志中死锁持有者与 install.sh 两例症状不同，未归入本单。

## 影响范围

测试在实际 Gateway 启动前失败，无法验证后台节点和已获确认的配对结果。未据此判定合法安装也会失败。

## 根因分析（RCA）

标准 GatewayHost 从自身包目录或激活指针选择受管版本，要求目录名为 64 位小写十六进制，且 .ready 一致。源码根无法满足。DesktopGatewayHost 有专属源码分支，独立 Gateway 无此契约。直接前台运行也不会经过计划任务。Windows 不能依赖 /bin/ps 或假定计划任务继承发起者的 NODE_OPTIONS。

## 修复方向

为真实 Windows 后台入口提供独立合法布局，保留前台和非 Windows 路径，在真实子进程验证环境、故障和恢复，反向验证错误发布身份。

### Requirement: 合法发布能运行并安全停止

#### Scenario: 生命周期与配对
- **WHEN** 从合法版本启动、尝试重复启动、强杀运行时，或以配对码加入本地 IM
- **THEN** 节点唯一、环境有效，运行时由不可用恢复为新 PID，停止后退出，前后台配对均可见在线。错误 birth 和存活的异配置拒绝接管并保留证据，陈旧状态可恢复。

### Requirement: 启动错误可辨认

#### Scenario: 发布标识错误或前台入口崩溃
- **WHEN** 使用非法 SHA、错误 .ready 或合法版本中的崩溃入口
- **THEN** 宿主拒绝错误身份，合法版本崩溃能迅速返回对应原因且不泄露凭据。
