# refactor-1093: 桌面 HTTP 请求超时归属 — 技术方案

对齐 motivation.md。

## Changelog

## 现状分析

### 涉及范围

packages/product-contracts/src/desktop-http.ts 声明固定上游和宿主路由。scripts/generate-desktop-http.ts 同时生成普通 Endpoint、认证转发、带类型的 KeyedUpdate 和本地调用。apps/desktop/src 下 host_server.rs 持有 broker 客户端，lan.rs 按团队键切换直连，通知、更新、用量和本机 IM 也消费这些绑定。

### 既有约束

产品契约保持独立，宿主不接触 DSH 或节点内部。桌面契约 docs/specs/im/desktop-client.md 要求保留登录、代理、内网和附件行为。无模型信息、随包 Skill 或评测宿主变化。

### 可复用能力

复用 reqwest 的单请求总时限覆盖、network_proxy 的 broker 构建入口、native.ts 已掩码的 Rust 源码及 inventory:contracts 的失败退出。保留现有挂起上游回归和代理路由矩阵。

### 相关历史

#874 的 CONFIGURE_AGENT 是创建后补心跳，失败返回 heartbeat_synced=false。control-routes.ts 的 PATCH 经 ops.update，无创建前置的 readNodeCapabilitiesRaw。POST 则经 agent-creation.ts 的 createAgent 做探测与配置恢复。host_server.rs 的 im_proxy_request 已区分创建、检查、普通代理。

## 架构总览

固定请求由 TypeScript 声明超时类别，生成 Rust Endpoint.timeout 及穷尽时长映射，所有构造入口自动应用。宿主一组短 API 与长代理客户端同时重建并一次替换，LAN 使用独立同档直连缓存。动态代理继续按 method、path、query 判别。

## 关键决策

- 固定 HTTP upstream 第三参必填，认证转发在同一契约显式声明。用户 WebSocket 仅引用 path，标明 socket，不能给流加 HTTP 总时限。本地宿主路由保留调用端已有时限。
- 鉴权核实、成员、授权、刷新、票据、Solo 访问策略 8 秒，登出 3 秒，用量 4 秒，LAN 识别 5 秒，同步、轮询、Solo 引导 10 秒，登录类、清单、节点更新控制、克隆后可选补丁 15 秒。保留用量查身份 4 秒、LAN 换票 5 秒、健康探测 800ms 和 min(剩余,1200ms) 的更窄覆盖。健康默认 2 秒。
- 创建复用一份 210 + 3 × 60 + 20 秒预算，纯检查 210 + 20 秒。覆盖的是上游处理时间，连接仍限 5 秒。普通代理和传输 150 秒，API 默认 15 秒。更新下载器的总时限和逐次读取时限不变。
- inventory 限制 im_proxy_client 调用位置到透明转发与 system_actions::transfer，检查生产 Rust reqwest Client 构造，拒绝 new/default、无总时限且无读取时限的 builder，单独 connect_timeout 不算。利用现有注释、字符串和测试过滤，在实际调用位置报告文件和行。面向直接构造语法，不做完整 Rust 类型推导。

## 接口与数据流

克隆通过 im_api_client 和 CREATE_NODE_AGENT.with_id 发出 POST，保留认证、清理与成功后短 PATCH。生成的 request（含 JSON）、encoded、with_id 和 KeyedUpdate 共享应用时限的构造逻辑。透明代理和附件通过 im_proxy_client 进入原 im_proxy_request，保留代理绕行规则、重定向限制、流式读取、重试、取消和错误映射。重建失败保留上一组客户端。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 仅 Rust 出站等待，浏览器请求形状不变，核对生成差异 |
| Desktop (macOS) | native-sync | 共享宿主，Cargo 本地回环及预算测试 |
| Desktop (Windows) | native-sync | 同一 Rust 宿主，Windows 预算对照与远端 desktop 检查，单列实测范围 |
| iOS | platform-exempt | 未改 IM 协议和 Swift 消费，检查生成物 |
| Node (macOS / Windows / Linux) | platform-exempt | 未改 Node RPC 与执行时限，按现有预算核对 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| M1 | 生成是否穷尽，创建与补丁、短请求、LAN 和传输是否保持各自语义，护栏能否拒绝错误 | change-code-review + product-journey-review 实施后 | 冻结 diff、实际构造的请求、隔离回环慢响应和克隆测试、inventory 正反例与 CI 接线，受审桌面二进制和真实 IM、Node 的克隆入口、等待与结果，活栈及原始输出由 owner 交接 |

关键旅程录屏按 docs/development/journey-recording.md，在 macOS 的桌面宿主 Web 面用 Chromium 1440×900 录制「从其他团队导入」选择、等待及目标团队结果。用同一慢回执条件做基线与受审版本对照，记录实际耗时及重录原因。无原生窗口交互变更，不外推至 Windows 实机。

## 契约层增量 (delta-spec)

IM Desktop 为 no spec delta。沿用 desktop-client.md 的接入、服务选择与传输保证；内部等待上限和代码检查不改变消费者协议。

## 风险与回退

短客户端误入代理会截断传输，过宽覆盖会拖住退出。验证固定请求、正反代理路由及实际短请求失败时间，再按 motivation.md 整体回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

请求层用 Node、pnpm 和 Cargo，检查 pnpm check:client-contracts、pnpm inventory:contracts 及 cargo test --manifest-path apps/desktop/Cargo.toml --lib。测试使用临时目录、随机回环端口和真实 reqwest，进程退出回收。核对客户端构造、请求时限、慢回执与代理流、CI 选路。无外部账号。

旅程层按 docs/development/worktree-runtime.md 隔离。使用 Node 24.22.1 构建本树 IM、Node 及前端，Cargo 构建 crewden-desktop。用 apps/desktop/tests/file-journey.mjs 同类临时 IM、临时用户与独立节点，来源团队预置合成普通助手配置，不调用付费模型。启动同版二进制 --isolated-root "$ROOT" --headless-host --dev-repo-root "$PWD" --im-origin "$ORIGIN"，经 host-state.json 当前 PID 和 bootstrap 进入桌面页面。用隔离网络延迟创建回执超过 150 秒，核对实际等待、页面反馈、目标团队可见的助手及节点记录。交接构建 SHA、进程、隔离路径、录屏与运行日志，独立观察完成前保持现场。必需观察缺失记 inconclusive。停止用同一二进制 --isolated-root "$ROOT" --stop，停止本轮 IM 和临时节点，核实端口与进程退出。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | http | 无 | 单组 | desktop-http.ts、generator、inventory、桌面 Rust 与测试 | [reviewer] 真实桌面宿主导入旅程核对目标助手，导入等待覆盖合法创建回执、补丁有界、短调用与代理传输不退化。[worker] 漏参编译失败、越权长客户端与无界构造反例失败，生成同步、预算与回环测试、适用门禁通过。 |
