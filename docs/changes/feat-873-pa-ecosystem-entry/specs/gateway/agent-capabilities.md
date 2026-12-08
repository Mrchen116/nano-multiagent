# Delta Spec: Gateway Agent Capabilities (`feat-873`)

> 目标契约: `docs/specs/gateway/agent-capabilities.md`

## MODIFIED Requirements

### Requirement: PA 默认获得单一轻量国内生活生态入口 Skill，按需分层披露并按官方原生方式执行（收敛原随包携程问道 Skill）

Gateway SHALL 随安装版本仅向 PA 默认提供单一轻量国内生活生态入口 Skill（`nano-pa-ecosystem`），替换此前独立的随包 `tripai-skill` 并自动清理升级节点上托管目录中的旧随包条目，避免默认 PA 同时暴露重复割裂的携程入口。该入口 Skill 仅提供轻量主目录索引与首批六项国内官方入口（高德地图、飞猪 FlyAI、携程问道、抖音官方 CLI、滴滴、美团跑腿）的分层披露原生指引：**不预装任何第三方组件、不预挂载外部 MCP、不预置共享凭据，也不在 Nano 运行时封装第三方业务转发工具（`pa_ecosystem`）**。实际执行全部沿用各家官方原生协议与既有流程（官方 MCP 与需 Key 的官方 CLI 复用 `feat-892` 通用凭据与动态 MCP 能力；免 Key 或官方扫码 CLI 按官方命令执行；携程优先复用本机已有有效个人凭证；官方支持下单即在既有工具审批边界内沿用官方流程）。非 PA Agent 不默认启用该 Skill；PA 主人显式禁用名单继续生效；既有可选 `nano-social-tools` 单条公开抖音链接读取与下载能力保持独立不被替代。

#### Scenario: PA 默认获得单一轻量目录且零预装，非 PA 不默认启用，旧携程 Skill 干净收敛
- **WHEN** PA 使用默认 Skill 配置启动或从含旧随包 `tripai-skill` 的版本升级
- **THEN** PA 默认仅看到统一的 `nano-pa-ecosystem` 入口 Skill，不再出现重复的独立 `tripai-skill`，节点不预装六家第三方程序或预置共享凭据
- **AND** 非 PA 普通 Agent 不默认启用 `nano-pa-ecosystem`；PA 主人显式禁用后不再触发该生态入口

#### Scenario: 命中单家官方入口时按需分层披露并走官方原生执行，诚实区分五类就绪状态与未覆盖边界
- **WHEN** 主人在 PA 对话中提出生活需求（如高德查天气路线、飞猪查景点、携程查行程、抖音搜视频、滴滴打车或美团跑腿）
- **THEN** PA 仅按需加载命中的单家官方指引（旅行场景飞猪与携程按需择一），通过 `feat-892` 动态挂载官方 MCP 或原生执行官方 CLI 完成任务，不经过 Nano 业务转发层
- **AND** PA 如实区分目录可发现、本节点支持或受限、已安装配置、已授权与已验证可用五类状态；对无官方个人接入的诉求不安装非官方社区包，抖音单条公开链接仍交由既有 `nano-social-tools` 独立处理
