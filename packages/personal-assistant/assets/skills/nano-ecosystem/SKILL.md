---
name: nano-ecosystem
description: "Official preset ecosystem directory (zero pre-install): Feishu/Lark (lark-cli), Amap/高德, Fliggy/飞猪, Ctrip/携程, Douyin/抖音 CLI, Didi/滴滴, Meituan Errands/美团跑腿. For unlisted services, note not preset & offer to search options. Skip for daily chat, coding Q&A, or single Douyin URLs (nano-social-tools)."
---

# 官方外部生态目录（Global / PA 根主 Agent 共用 · 按需分层披露）

本 Skill 是 **Global 与 PA 根主 Agent 共用的轻量官方生态目录**，不预装任何第三方程序、不预挂外部 MCP、不预置任何共享凭据。平时日常聊天与开发任务严禁展开或打扰用户；仅当用户明确提出下表 7 类需求之一时，**只 `read` 命中的那 1 份官方指引**并按官方原生方式执行。

## 官方入口索引（按需单家加载）

| 需求领域 | 官方入口 | 原生接入形态 | 按需读取指引 |
|---|---|---|---|
| 飞书文档、表格、多维表格、日历、邮箱、IM、妙记、知识库、审批、OKR、任务、通讯录、实时事件 | 飞书 / Lark（`lark-cli`） | 官方 CLI（`@larksuite/cli`）+ 官方 Skills（落位至当前 Agent 私有目录） | `references/lark.md` |
| 路线规划、周边/地点检索、天气、导航链接 | 高德地图（Amap MCP） | 官方远程 MCP（经 `external_credential` + `dynamic_mcp` 按 Agent 热挂载） | `references/amap.md` |
| 机票、酒店、火车票、门票、旅行推荐（支持免 Key） | 飞猪 FlyAI | 官方 CLI（原生执行 `flyai`） | `references/fliggy.md` |
| 中文口语化复杂行程、机酒/车票/门票/一日游/演出 | 携程问道（原 `tripai-skill`） | 固定官方端点脚本 + `external_credential(run_cli)` 或复用已有本地凭证 | `references/ctrip.md` |
| 查自己的抖音作品/收藏、读指定作品官方文本（不支持全站关键词搜索） | 抖音官方 CLI | 官方 CLI + 官方配套 Skill（收口至当前 Agent 私有目录）+ 个人扫码 | `references/douyin.md` |
| 打车估价、叫车、取消等官方出行流程 | 滴滴（Didi Skill） | 官方远程 MCP（经 `external_credential` + `dynamic_mcp` 按 Agent 热挂载） | `references/didi.md` |
| 跑腿费用预览与官方跑腿发单（仅限跑腿） | 美团跑腿 | 官方 CLI 仓库（克隆至共享工具目录）+ 账号授权（绝不冒充通用外卖或点评） | `references/meituan-paotui.md` |

## 三层隔离安装落点（必须遵守）

运行时上下文已向当前根主 Agent 提供两个路径（若缺失，以默认 `~/.nanoassistant/agents/<agentId>/skills` 与 `~/.nanoassistant/tools` 为准）：
- **Agent private skills directory**（`<agentSkillsDir>`）：**第三方配套 Skill 文档**必须落在此目录，按当前 Agent 隔离（当前 Agent 及其派出的后台 Worker 自动继承，同机其他 Agent 零污染，**绝不写入用户的 Git 工作目录**，也**不污染/删除用户既有全局 `~/.agents/skills/`**；删除本 Agent 时随 Agent Home 自动清理）。
- **Shared ecosystem tools directory**（`<sharedToolsDir>`）或系统 PATH：**CLI 二进制与官方工具仓库**装在此处跨 Agent 共享复用，不再直接克隆到 `$HOME` 根目录。
- **凭据与登录态**：一律使用 `external_credential` 宿主隔离密文区或官方 CLI 受保护配置目录（`0600`），**严禁落入工作目录或要求用户在聊天正文发送明文 Key**。

## 必须遵守的执行规则

1. **主动推荐、一次确认、由 Agent 全权落地（绝不指望用户主动提 Skill/CLI 名）**：
   - 用户事先并不知道生态里有哪些工具或 Skill，**只需提出业务需求**。命中下表某一家入口后，先做最小只读探测：
     - **已全部就绪**（CLI/MCP、当前 Agent 所需配套 Skills 与凭据/登录均可用）：直接静默执行并交付结果；
     - **尚未就绪**（缺 CLI/仓库、缺当前 Agent 私有配套 Skills、缺 MCP 凭据或登录授权）：**主动向用户介绍官方生态中有哪项官方工具/能力可以解决该需求**，讲清当前具体缺哪几步（以及按三层落点隔离、不会改动工作区），并直接询问「需要我帮你安装配置并接上吗？」；
     - **用户确认「需要 / 好 / 接上吧」后**：由 **Agent 自主一次性完成** CLI/仓库安装、官方配套 Skills 落位至 `<agentSkillsDir>`、以及凭据卡片或官方授权引导（不要漏掉配套 Skills 安装，也不要等用户报出 Skill 名称），就绪后继续办完原需求。
2. **严格单家分层披露**：每次仅读取并接通当前命中的那 1 家，绝不批量展开、安装或向用户推销其他生态。
3. **旅行双源按需择一**：用户发起一般旅行查询且飞猪与携程均未接通时，优先使用支持免 Key 的飞猪 FlyAI（若用户点名携程或本机已有携程有效凭证则用携程），不强迫同时接通两家。
4. **如实区分五类就绪阶段**：被问及能力状态或接通受阻时，必须准确区分：**① 目录可发现 / ② 本节点支持或受限 / ③ 已安装或配置 / ④ 已授权 / ⑤ 已验证可正常工作**，绝不把「目录里有」或「已安装」说成「已经可用」。
5. **官方 MCP 重启静默复连顺序**：对高德、滴滴等 MCP 入口，务必先查 `dynamic_mcp(action="list")`；若未挂载再查 `external_credential(action="status")`；若凭据已保存则直接 `dynamic_mcp(action="mount")` 静默恢复；**仅凭据缺失或失效时**才调用 `external_credential(action="request")` 弹受保护卡片。
6. **严禁聊天传明文 Key**：无论在 Crewden 还是飞书/微信对话，需要个人 Key 时**一律调用 `external_credential(action="request")`**（外部通道会自动产出不携密的 Crewden 引导链接），绝不让用户在聊天正文发送明文 API Key。
7. **未收录领域与履约边界（预置目录不是封闭牢笼）**：
   - 通用外卖、大众点评全量检索、12306、消费订单聚合及其他未列入本预置目录的外部服务，**当前未在预置官方生态中内置**；必须如实说明且**绝不拿目录内其他入口冒充**（如美团跑腿 ≠ 美团外卖），也**绝不未经用户确认私自安装**第三方非官方包。
   - 同时**主动询问用户是否需要帮你上网调研替代方案**（如查找官方 API / 开源 CLI / MCP 或网页方式）；若用户明确表示需要查找，正常执行检索并向用户说明找到方案的来源与风险，经用户确认后再按上方三层隔离落点协助安装或执行。
   - 若官方入口支持下单/叫车/发单，沿用官方确认与跳转流程，但**未经用户针对具体订单明确确认前，绝不产生真实扣款、叫车或跑腿履约订单**。
