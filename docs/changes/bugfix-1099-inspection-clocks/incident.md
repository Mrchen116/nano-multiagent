# bugfix-1099 Windows 配置检查用例提前超时

## Relations

- Related: bugfix-1087、refactor-1094、chore-1090

## 原始报告

交接原文「核实配置阶段和前置启动时钟，保住 startup_stalled、startup_limit、取消、回收、实际时限和真实运行时，禁止通过提高产品超时/缩减断言/绕开真实进程变绿。」

## 澄清记录

仅处理 Inspector 两项初始化时限与相邻同因故障，避开 #887 的 configuration-inspector.test.ts。定向 Windows 取证只在本单分支运行，提交 PR 前移除临时工作流。不发布或部署。

## 现象与复现

[Windows 2025 后端第 4 片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783/job/157762927021) 中 configuration-inspection-deadlines.test.ts 原 14 项失败两项。慢初始化应等待 3200 ms 延迟后取得目录，实际 2657 ms 即超时。挂起初始化应以 initialize / startup_limit 退出，实际 2623 ms 在 startup / startup_stalled 退出。保留原运行日志第 817–831、3080–3118 行。

## 影响范围

这两项未能可靠验证 Windows 初始化路径，掩盖将静默期误用到初始化的回归风险。没有证据表明产品默认时限发生同样错误。相邻 Windows prewarm 的短路径与长路径字符串不等，Node resident-catalog-and-swr 用 mock 与虚拟时间，均未触发这里的启动时钟。

## 根因分析（RCA）

基线 78388b111。检查器在恢复、建目录和启动真实 DSH 前就开始计时。inspection-startup-progress.ts 对完成的真实模块加载按 5000 ms 节流，在 runtime.health 应答时结束采样。两个用例给的 2500 ms 静默预算短于首次常规报告周期，慢机即使持续加载也可能在 health 前被终止。挂起用例日志直接证实阶段，成功用例依据耗时与相同设置推断，原日志未列出其阶段。生产 POSIX 使用 7 秒静默和 20 秒启动上限，Windows 默认静默为 60 秒。

[#880 首轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51089151085/job/157754791580) 在 Ubuntu 运行 configuration-inspector-recovery.test.ts:158 时从 recover 抛 catalog_cleanup_failed，发生于 PID 复用租约识别，尚未进入此处的启动流程。没有证据定位其内部哪个身份判据失败。[#885](https://github.com/Mrchen116/nano-multiagent/actions/runs/51097873131/job/157785049645) 的同一文件四项通过，所见失败为统计队列与另一分片的中继恢复，未见相同清理错误。均不在本单改动范围。

## 修复方向

真实进度能先于测试的静默期到达。初始化后注入的阻塞持续超过该静默期，验证仍可成功、触及启动上限或被取消，保持真实回收和独立启动卡死断言。

## 用户侧验收标准

### Requirement: 真实配置检查在初始化期间保留有效的等待机会
#### Scenario: 较慢但可完成
- **WHEN** 启动加载结束，初始化静默超过加载静默期但仍在总启动预算内
- **THEN** 获取真实工具目录，临时工作者可回收。

### Requirement: 检查仍可终止
#### Scenario: 启动卡死、初始化挂起或取消
- **WHEN** 加载长期无进展、初始化超过原始启动总期限或用户取消检查
- **THEN** 检查分别按静默、总期限或取消退出，不留下临时检查目录。
