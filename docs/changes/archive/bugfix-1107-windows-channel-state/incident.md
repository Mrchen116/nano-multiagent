# bugfix-1107 Windows 微信状态权限与数据库回收

## Relations

Windows Step 1B，基线 720d2fcb8。关联 #882 的扫雷，保留其工作流与其他分片归属。

## 原始报告

> 注意不要削弱CI的保障

派工边界为「保留 POSIX 0600、Windows 真实所有者受限 DACL、数据库回收和停机保障，不能忽略 EPERM 或删减权限断言」。

## 现象与复现

Windows 2025 在 [首轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783)、[第二轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408) 与 [组合](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561) 均红。按组合 run 的 pnpm test 运行下列三个文件，保留完整分母。

- 片 5 channels 的 wechat.test.ts 单轮询测试读到 438，期望 384。
- 片 6 cli-runtime 的 cli-main-contracts.test.ts 逻辑时钟 advanceTo，以及片 1 personal-assistant 的 credential-wakeup.test.ts 两项在 afterEach 删除临时目录遇到 EPERM。

## 影响范围与根因分析（RCA）

微信引用与游标应受保护。Node 在 Windows 报出的 0666 无法证明谁能读写。实际连接在 SQLite 打开后尝试 chmod 并吞错，托管连接可能继承私有权限，但显式配置和独立状态根没有此保证。没有已泄漏的证据。POSIX 下删除打开的文件能成功，掩盖了后面三项测试忘记停 HostScheduler、停止 Agent 与关闭 NodeStore/InboxStore 的问题，未发现这些用例需要改动产品停机协议。

## 修复方向与验收

### Requirement: 微信状态仅供当前用户使用
#### Scenario: 启动、重连和解绑
- **WHEN** 在新目录或带有旧状态的目录中启动微信通道
- **THEN** SQLite 及其 WAL、SHM 仅当前用户可读写，权限设置失败不得开始轮询，停旧再启新、失效停止与删除状态继续成立。

### Requirement: 定向回归完整退出
#### Scenario: 调度和凭据测试完成
- **WHEN** 逻辑时钟以及两种凭据唤醒测试结束
- **THEN** 原业务断言成立，停机和关闭存储后能立即删除临时目录，清理错误可见。
