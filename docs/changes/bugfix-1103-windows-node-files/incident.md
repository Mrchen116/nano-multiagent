# bugfix-1103 Windows Node 文件和恢复测试

## 原始报告与范围
用户要求“注意不要削弱CI的保障”。依据 windows-stability-handoff-plan.md 第一步、#882 六片取证和执行线程分工，仅处理 Node 安装、迁移、启动、绑定、附件、服务路径、Solo 模型、目录恢复与 desktop-local-admin 非 CLI 部分。#889 负责 CLI 替身与其自启适配，#890 负责 lifecycle/device-pairing。不改 IM、生产宿主、发布包和常驻 CI。

## 现象与复现
对比 Windows 2025 [首轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 和 [第二轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408)，本范围 17 项重复失败、目录恢复新增 1 项。第二轮 job 157835756668 安装七项、迁移一项，157835757967 启动、绑定、恢复各一项，157835756854 附件一项和 Solo 两项，157835756796 PATH 一项，157835756058 管理两项。按对应九个 test.ts 文件在构建 Node 和两个 Windows host 后运行 Vitest。

## 影响与根因
测试在进入真实业务断言前就可能失败。硬编码 /bin/bash 和 POSIX PATH 无法启动 Windows 安装样本，JSON 字符串会转义反斜杠，Darwin 路径样本含 Windows 盘符。stat 的 0666 不能说明 NTFS DACL 是否私有。绑定、删除共享 PowerShell 持锁进程，15 秒超时日志不能区分启动、锁重试或回收。管理员用例将普通进程冒充带原生控制管道的任务，stop 两次约 5 秒超时，回滚子进程日志缺失。不同根因分项取证，目前无法据此认定生产数据损坏。

## 修复方向
让现有保护能在原生平台观测，隔离试验进程与网络，保留失败路径。测试基础设施修正无新增用户功能。

### Requirement: 安装与文件保护可在两类系统验证
#### Scenario: 重装和拒绝坏包
- **WHEN** 在隔离目录重装、注入解包中断或错误清单、下载和校验错误
- **THEN** 合法版本可恢复，坏包不得覆盖旧版本或进入 setup，固定驱动只安装一次。
#### Scenario: 配置、凭据与下载
- **WHEN** 启动、迁移、导入模型或读写受限附件
- **THEN** 身份、精确路径和权限可核实，非法来源、越权和超限操作仍被拒绝。

### Requirement: 恢复过程可验证
#### Scenario: 占用与回滚
- **WHEN** 绑定响应丢失、删除遇锁或管理设置重启失败
- **THEN** 旧 owner 的历史保留、重试不重复提交、预约冲突阻止删除，代理回滚不会泄露凭据，工作区逃逸及直接打开脚本仍失败。
