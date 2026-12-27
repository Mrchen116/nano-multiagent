# bugfix-1097 Windows 原生测试夹具导入与回收

## Relations

关联 chore-1090 的 Windows 后端基线 [51091637783](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783)，独立于 #884 的 Inspector 实现。

## 原始报告

用户要求“注意不要削弱CI的保障”。本线程接到的范围是“保留原始异常、真实模型 fallback 边界、工具只执行一次、轨迹、图像审批和进程树清理”。

## 现象与复现

在 windows-2025 上构建 DSH integration 后用 Vitest 执行 design 所列四文件。基线中模型 15 例、轨迹 7 例、图像 1 例、Inspector 3 例失败。首个模型和部分轨迹日志显示 ERR_UNSUPPORTED_ESM_URL_SCHEME，另有 session not found、请求文件缺失、未注册图像适配器、owner marker 等待超时。后几种症状需改后实跑归因。

## 影响范围

这些测试无法证明 Windows 下的运行时行为。没有由此推断真实用户的模型、轨迹或审批故障。

## 根因分析（RCA）

生成的插件与 owner 把磁盘文件名直接写成 ESM 模块名，Windows 盘符被当作 URL 协议。POSIX 常规 CI 无法暴露它。模型失败后又请求会话，二次错误可能替换原异常。owner 场景还假定 ps、负 PID 和全平台父进程监视，实际只有 POSIX 启用独立进程组监视，Windows 依靠树终止和租约恢复。

## 修复方向

集中处理生成源码的模块引用，按现行平台保证观察真实回收。若恢复不能终止树，报告生产问题并保留红灯。

### Requirement: 原生运行时用例能到达原断言

#### Scenario: 受控提供方与真实 DSH
- **WHEN** 在 Windows 加载生成模块并驱动真实会话
- **THEN** 备用模型的允许与禁止边界、单次工具执行、轨迹冷恢复和图片审批均被原断言验证，失败保留首个异常。

### Requirement: 所有者退出仍可恢复检查

#### Scenario: 可响应、阻塞以及回收中被强杀
- **WHEN** 独立 owner 在上述任一阶段被强杀
- **THEN** POSIX 无需重启即退出整组，Windows 至迟在租约恢复时退出整树，已完成终止的清理中断场景在重启前即无残留。租约可核对、恢复计数正确，后续检查成功且未误杀无关进程。
