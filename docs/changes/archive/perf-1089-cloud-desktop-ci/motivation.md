# perf-1089 减少 macOS Desktop CI 重复编译

## 原始诉求

> 那你就先派三个Thread去做这三件事吧，不用等那边PR全部合入。注意不要削弱CI的保障，你负责看护到最后。
> 源码获取有问题，这个我知道为啥。应该是因为我的Mac mini上面的Clash代理没有额度了。这个问题可以先不解决。

本单承接云端 CI 资源与精准选路。参考 windows-stability-handoff-plan.md §1C，核实当前实现后独立取舍。相关历史见 perf-983、perf-1023。

## 现状痛点和目标

[PR #864 的 macOS wire](https://github.com/Mrchen116/nano-multiagent/actions/runs/50972497075/job/157361217133) 用时 322 秒，三次 cargo test 都编译了 crewden-desktop。两次 ignored 调用编译 36.63 + 41.97 秒，测试 3.57 + 9.31 秒。[候选包](https://github.com/Mrchen116/nano-multiagent/actions/runs/50972497075/job/157361217166) 另用 480 秒，二者并行。目标是未改输入时 wire 的同一份源码只编译一轮，两次后续调用不再重编宿主。区分 runner 使用、等待和整体耗时。

## 用户侧验收标准（不变性）

### Requirement: 贡献者仍能看到原有独立检查和失败

#### Scenario: 同时命中候选与原生契约
- **WHEN** PR 同时涉及 macOS 安装包和桌面运行时
- **THEN** 仍看到独立的原生契约与真实候选包检查，认证、IPC 或安装包验证失败仍各自报红。

#### Scenario: 只命中一条路径
- **WHEN** 只有候选包、只有原生契约，或者主干累计变化需要原生验证
- **THEN** 原有平台检查继续执行，检查范围、名称和失败语义不变。

## 影响范围与回退

只优化 GitHub 托管 macOS 作业内的重复工作。不改产品、发行、其他平台、Mini 或网络设置。无法证明等价的检查保留。若输入变化未触发重建，回退本单工作流修改。
