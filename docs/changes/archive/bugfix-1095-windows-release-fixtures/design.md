# Windows 发布与更新回归隔离

## Changelog

## 现状分析

基线 2e9325081。apps/node/tests 下 node-release、node-updater、update-process 三个测试用 PATH 伪装工具。scripts/publish-node-release.mjs 通过 execFileSync 调用 git、gh、curl 和 tar。apps/node/src/update-worker.ts 使用 promisify(execFile)，L29 优先系统 curl，L482 校验平台，Windows 通过 Crewden.exe prepare 准备版本，控制器按 PID 与进程出生时间核对。沿用 windows-host.test.mjs 的真实 GatewayHost、独立版本和配置目录。chore-1090 已提供失败证据。

## 架构总览

只增加测试夹具。发布脚本、安装函数和更新 worker 在独立 Node 子进程内运行，用先于入口加载的测试模块分派命令。保持真实发布入口、临时归档、校验、控制器与 worker，不全局更改 Vitest、系统 PATH、生产可信工具或签名策略。

## 关键决策

- 测试子进程按场景只允许指定命令。外部命令替身通过当前 Node 加脚本参数启动，匹配系统绝对路径，缺失或未知命令失败，不回落到系统。保留本机 tar、受控 Node 和进程身份查询。发布子进程只给所需环境，不转交 GitHub 凭据。沿用已有合法、失败和重发对照，补缺失替身反例。
- 使用实际平台。Unix 仍走 tgz 下载与解包。Windows 在临时目录准备带 win32-x64 身份的两个版本，模拟 bootstrap 准备入口并校验参数，保留 worker 对目标身份的复核。实际 GatewayHost serve、NodeUpdater、进程停止、切换及回滚在隔离配置下运行，不注册自启。模拟 IM 只监听随机回环端口。退出清理仅针对夹具拥有的进程和文件。
- 不改 CI 选路。独立分支短期 push workflow 用只读权限、无持久 checkout 凭据，仅定向运行三文件，完成后删除。基线红灯使用 incident 的六片日志。

## 接口与数据流

临时 checkout → 发布入口 → 本地 git/gh/curl 替身 → 实际摘要校验与清单。下载测试校验传给 curl 的完整协议限制和目标，复制合成包后由原安装函数验包。运行测试通过回环 IM、真实 handoff、进程身份及版本清单验证切换，目标启动故障必须经过 rolling_back。仅替换外部边界，不修改生产接口。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 不改浏览器 |
| Desktop (macOS) | platform-exempt | 无宿主交付变化，保留既有分包测试 |
| Desktop (Windows) | platform-exempt | 不改桌面安装器及宿主 |
| iOS | platform-exempt | 无移动协议变化 |
| Node (macOS / Windows / Linux) | shared | 同一测试入口，按平台验证进程及发行布局 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| A | 是否隔绝真实发布与下载且保持断言、失败退出和进程边界 | change-code-review 实施后 | 基线日志、工作区 diff、定向 Windows runner 和本机同入口测试，复核缺失替身与回滚 |

**关键旅程录屏**：无可见界面，仅修改测试，不引入新用户旅程、模型输入、随包 Skill 或真实交付物。

## 契约层增量 (delta-spec)

no spec delta。docs/specs/gateway/service-lifecycle.md 的校验、切换和失败恢复保证不变，不改生产、生成契约、评测或部署。

## 风险与回退

防止测试命令替身掩盖不安全参数，失败保留原始错误。按本 unit 回退测试即可，无迁移。

## Runbook for Reviewer

无常驻服务。验收前置为 Node 24、pnpm 11.7、构建工作区、tar，Windows 需编译标准 GatewayHost 到 apps/node/lib 并复制到 src。先核实隔离，再执行 pnpm exec vitest run apps/node/tests/node-release.test.ts apps/node/tests/node-updater.test.ts apps/node/tests/update-process.test.ts。无外部账号或正式安装器要求。独立核对平台分支、原始运行及退出状态，不执行旧版联网路径。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-release-fixtures | 命令隔离及平台进程验收 | 无 | G1 | apps/node/tests 三文件与专用测试辅助 | [reviewer] 三文件隔离运行，匿名校验、失败拒绝、真实进程切换及回滚均保留。[worker] 反例、本地与定向 Windows 原始证据、适用契约和归档检查通过，删除临时工作流。 |
