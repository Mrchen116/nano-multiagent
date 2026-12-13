# perf-965 CI 反馈时间

## Changelog

## 现状分析

#747 日志 LocalFirstLaunchUITests:21 明确无焦点。#748 第 62 秒点击 person-row，:50 等 Message 超时，无法确认导航或网络根因。PeopleView 会在搜索时异步替换列表，原先初始列表也可命中 Taylor。两个 scheme 的 Testables 分别仅常规和 UI。contract-server 按 scheme 开独立 IM 并核验请求。develop API 无 required contexts 或生效 rules。

## 架构总览

沿用一个 macos-26 job 和现有 scope job。保持本地 test/journey 入口。CI 双测时让 Journey scheme 也包含常规 target，一次 build-for-testing 后以各自 scheme 和显式目标 test-without-building，独立 contract-server。单测路径无需 UI。独立准备 IM 和 Web 依赖只一次。

## 关键决策

- UI 等前台、可点击和焦点信号，输入后等目标值或页面。等搜索实际过滤完成，再点唯一 ID，等待 Message 和 @taylor，保留所有后端断言。仅输出固定阶段和状态布尔诊断，失败时用模拟器专用合成数据截图并遮盖敏感区或仅保留脱敏诊断，不上传原始日志、xcresult 或账号。
- 仅白名单模拟器启动失败且测试尚未开始时允许一次同阶段补跑。保留原错误，重建模拟器和服务进程。编译、断言、超时、未知、第二次失败直接阻塞。禁止通用 retry。
- 去掉两个候选 workflow 的 PR paths。CI changes 从同一完整 git diff（含改名前后）额外算三包并集，PR 调用本地 reusable workflows，分别控制 Mac、Windows Desktop、Windows Node。保留原 job 逻辑，正式调用及手动默认全开，不改 node-release 固定镜像、模板、统计参数。检查名可能增加调用方前缀，未来保护应要求稳定的 scope/汇总检查。diff 不可得全开。保留原测试作用域，独立于打包选择。
- 盘点 build 脚本实际输入，平台私有目录及构建脚本只对应包，共享桌面宿主、Web 构建配置覆盖双桌面，Node 安装器和迁移覆盖相关包，共享依赖清单、发布入口、随包资产和无法判定的构建风险保守全开。普通业务源码不打包。验证删除、重命名、大 diff 和混合输入。

- 普通 Node/包等改动命中 desktop-contracts，未完整打包侧在对应原生 runner 保留 platform-conformance、Windows UNC、worker、更新/恢复/绑定/plugin 与 NTFS 迁移测试。原候选内的检查保留。用 Node 普通路径验证。

## 接口与数据流

ci_change_scope 输出布尔值给 needs.changes，PR 传空版本和非发布参数。显式非 PR 候选不依赖 diff。CI 内共享 DerivedData，不跨机器传制品。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 仅 CI，核对前端 job |
| Desktop (macOS) | platform-exempt | 无宿主变更，验证候选路由 |
| Desktop (Windows) | platform-exempt | 无宿主变更，验证候选路由 |
| iOS | platform-exempt | 仅测试，远端模拟器 |
| Node (macOS / Windows / Linux) | platform-exempt | 无运行时变更，核对测试和安装器 |

## 本次审查安排

| 编组 | 能力 | 阶段 | 问题与证据 |
|---|---|---|---|
| CI | change-code-review | 实施后 | 对照 diff、故障测试和历史 PR，核验断言、打包覆盖与发布不变 |
| CI | product-journey-review | Draft 实测后 | 独立复核同版真实 UI 到 IM 及三包冒烟 |

## 契约层增量 (delta-spec)

no spec delta。仅测试和 CI 调度，无产品、模型或部署行为改变。

## 风险与回退

发现遗漏扩大相关选择或回退本单。远端验证 Xcode scheme 与环境传递，不能从一次绿灯推断偶发归零。

## Runbook for Reviewer

运行 pytest 的 CI scope 与打包契约，复核 /tmp/perf965 两份原始日志，比较 PR Actions 及历史变更路径。先用 active Draft 触发本单三包和 iOS，归档门禁在正式归档前预期阻塞。独立读取同 SHA Actions 的 iOS 模拟器和 IM 请求核验、DMG 启动、Windows 桌面安装生命周期及 Node 迁移目录启动日志，再归档并跑最终 CI。无产品界面变动，无产品录屏。

## Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| M1-ci | 无 | A | workflows、scope、iOS 测试与脚本、相关测试 | [reviewer] 旅程断言仍阻塞，三包真实运行通过 [worker] 故障测试、回放及 Draft CI 实测 |
