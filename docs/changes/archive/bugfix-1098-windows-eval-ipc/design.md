# Windows 评测通道和客户端适配

## Changelog

## 现状分析

基线 09f8ac05b，相关读写与原运行无实质变化。packages/dsh-integration/src/evaluation/control.ts 已是多连接控制端，Memory 在 evaluation.ts 单独 connect，DolphinBench 与 HALO 在 evaluation/ 下使用公共连接。apps/node/src/logical-clock.ts 只在显式配置时启用，三个 verify 脚本通过 scripts/proactivity_evidence.py 的 ClockClient 读取配置路径。evals/eval_common.py 与 dolphinbench/run.py 各自启动 worker，保留 op/payload 与 method/params 两种协议。参考 apps/node/src/platform-io.ts 私有目录与本机管道惯例，沿用 DSH 公开入口和现有 RpcPeer。

## 架构总览

仅替换评测控制和 E2E 时钟的本机传输适配、Python Worker 进程启动和读取。无 HTTP/TCP 控制入口，无跨包私有导入。真实 DSH、PA、IM 评测装配、模型输入及评分规则不变。

## 关键决策

- POSIX 保留短临时目录中的 Unix socket。评测每次运行分配唯一端点，Windows 使用随机命名管道及独立随机接入凭据，连接在 RPC 之前完成校验。可导出的 cordis.patch.yml 只写地址，随机凭据由控制器保存在本次运行的内存里，通过 RuntimeClient 的单次子进程环境传给监听插件，插件消费即删除，缺失拒绝。父进程全局环境不存凭据，禁止凭据进入模型输入、日志、配置及白盒归档。等待监听成功并向启动方传播错误。管理未认证连接、已建立 peer、启动失败及关闭时的清理，不调整业务超时。
- 逻辑时钟保留开关、公开模式拒绝与单调队列。Unix 仍为 0600。Windows 在配置路径发布当前用户专用的发现目录，通过现有原生 private-directory 创建私有 ACL，存放本次随机管道地址和独立凭据。先在新建的随机私有目录写发现信息，再原子发布，预存目录拒绝启动。只回收本次成功发布的内容，不修复共享父目录权限。请求身份不符在时钟派发前拒绝。Python ClockClient 使用同一发现路径和有超时的本机管道读写，原脚本路径存在性判断仍成立。
- Python Worker 启动保留 argv 直传，Windows 通过 Node 加本仓 tsx 启动，不使用 shell 或拼接批处理命令，明确 UTF-8。共享底层启动、限时读取和进程清理，保留协议、调用锁、请求关联与 POSIX 进程组。先请求正常关闭，超时再针对本次 worker 树清理并等待退出。

## 接口与数据流

控制器分配地址 → 评测 profile 内插件监听 → 校验本次身份 → 现有 RPC → dispose 回收。Memory 保留先登记可取消运行实例的 deadline 语义。E2E 控制器由环境配置定位，Python 和 Node 走同一个 JSON 行协议。Worker 保留标准流，不向模型或工具暴露控制字段。评测入口文档同步平台前置。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 不涉及浏览器 |
| Desktop (macOS) | platform-exempt | 不改桌面宿主 |
| Desktop (Windows) | platform-exempt | 复用现有 Node 目录权限 helper，不改安装与桌面入口 |
| iOS | platform-exempt | 无移动端契约变化 |
| Node (macOS / Windows / Linux) | shared | 受限时钟和离线评测入口，按平台测试 IPC 和真实 Python 往返 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| A | 真实评测和 Worker 是否恢复、控制是否隔离、原协议与回收是否可靠 | change-code-review 实施后独立审查 | 逐名核对原始失败与 Windows runner 日志，本机定向真实 DSH + 离线模型 fixture、Python 服务往返、并发和拒绝反例，核对实际 exportSandboxArchive 导出目录及 profile、原始运行日志无本次凭据。以带哨兵的预存时钟目录验证失败和清理边界，核实无新增生产通道 |

**关键旅程录屏**：无界面或新增用户旅程，仅离线评测和受控测试入口。模型语义、工具、随包 Skill 和生产交付物不变。

## 契约层增量 (delta-spec)

no spec delta。docs/specs/gateway/heartbeat-cron.md 的逻辑时钟测试能力与任务语义保持。评测协议和代码专用传输说明归 evals。无生产迁移。

## 风险与回退

重点防范 Windows 名称可见导致的跨实例调用、掉线未回收和二次断流掩盖真实原因。保持原断言，不跳过、不全局延时。回退本单即可，不改变存量数据。

## Runbook for Reviewer

无常驻服务。需 Node 24.22.1、pnpm 11.7、Python 3.12 与项目依赖，包构建后 Windows 编译两个 GatewayHost helper，放在 apps/node/lib 和 src。用独立临时目录及合成模型，定向执行 incident 列举的十个测试文件与新增反例，核对原始证据和进程退出。不访问生产、真实模型或其他线程。只在本分支使用临时只读 push workflow 取证，完成删除，不触发 Windows 全量。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-eval-ipc | 恢复 Windows 评测基础设施 | 无 | G1 | evaluation 控制器与插件、Node logical-clock、Python clock 和 eval 客户端、相应测试和文档 | [reviewer] 三类入口真实往返、拒绝越权和清理，原 19 项逐名验证。[worker] 窄测、反例、Windows 原始日志、契约与适用门禁，移除临时工作流。 |
