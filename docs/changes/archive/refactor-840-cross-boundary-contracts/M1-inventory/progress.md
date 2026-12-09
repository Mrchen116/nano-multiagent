# M1 首批实现与实测

受审设计见 [design.md](../design.md)。本批代码为 `156d0a3c6`，集成基线为 `5ec563bde`。观察与对端均来自同一个 checkout。

## 已能拦截的偏差

在 [IM 路由声明](../../../../../packages/product-contracts/src/im-http-routes.ts) 登记当前 147 个路径模板，含方法、WebSocket 升级和有条件发布的入口。用真实 Fastify 工厂的初始化事件采集 onRoute，在 ready 后检查挂载结果，按配置与声明双向比较。标准后端 Vitest 会运行此检查；`pnpm inventory:contracts` 也会在缺失或表外注册时非零退出。当前该声明负责路由身份；请求字段、编码、响应分支和业务权限仍由后续迁移完成。

| 启动配置 | 实际挂载的方法与路径组合 |
|---|---:|
| 常规 | 245 |
| 提供下载目录 | 249 |
| 配置发布源 | 247 |
| 下载与发布均启用 | 251 |

计数含显式或自动注册的 HEAD 和四条 WebSocket 的 GET。在隔离的产品源码副本中用同一条路由测试依次验证：

1. 原始代码通过。仅增加新操作，报告表外的新路由。将它加入同一份权威声明并重新构建共享包后通过。
2. 分别更改原有 `GET /healthz` 和这个刚加的操作的实际注册路径，两次都报告了预期但未挂载的入口，以及实际存在但未声明的入口。
3. 还原后通过。另对 `POST /im/v1/company/join` 做了独立改名验证，检查报告具体 profile、方法和路径。实验副本及 SQLite 临时目录均已回收。

## 已取得的全树发现线索

`pnpm inventory:contracts --json` 输出真实 IM 注册、当前 25 条 Node RPC 和 34 条运行时 RPC 声明，以及有关联文件、行号、方向、操作和符号的源码线索。该次考虑 830 个生产/工具源码候选，在 192 个文件中产生 1,038 条观察，其中 391 条含无法静态确定的表达式。42 个可直接构造的具体 IM 方法与路径在实际路由器中都能匹配。原生/桌面与 TS 端均已出现的同一项调用可能占多条观察。

这些数字衡量盘点进度。即使 URL 匹配，参数分支、请求媒体类型、用户权限与实际回包仍需按业务操作核对。源码发现对现有调用形式有识别边界，动态 URL、CLI、间接 SDK、运行时注册和公开包导出还需要逐域补全；目前不能计算全仓契约覆盖率。M1 保持进行中。

## 验证命令

使用 Node 24.22.1、pnpm 11.7.0 和仓库依赖。新 checkout 先执行 `pnpm install --frozen-lockfile` 和 `pnpm --filter @nano/product-contracts build`。

- `pnpm inventory:contracts`：4 种配置对账通过，未声明与漏挂载数均为 0。
- `pnpm exec tsc -p scripts/contract-inventory` 和 `pnpm --filter @nano/product-contracts typecheck`：通过。
- `pnpm exec vitest run apps/im-server/tests/contract-inventory-{routes,typescript,native}.test.ts apps/im-server/tests/tenancy.test.ts`：15 项通过。

## 交付时复核

初次盘点之后已将实际挂载对账、领域操作、TS 传输、公开包导出、Desktop 路由与本机协议、窗口桥及外部适配器接入默认门禁。合入 feat-845 后，四种 IM 配置分别发现 247、251、249、253 个方法与路径；应用级操作 169 个全部找到对应声明。Node RPC 27 项、runtime RPC 36 项沿用已有请求/结果定义。已识别的公开对端与脚本操作 68 项。上述数字按各自边界计数，不能相加当作字段覆盖率。各里程碑的实际往返、输入状态与故障注入证据见同一 unit。
