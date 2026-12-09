---
name: nano-pa-ecosystem
description: |
  Personal Assistant (PA) domestic life ecosystem directory (progressive disclosure, zero pre-installation).
  Use when the owner asks for Chinese domestic life / local service / travel / ride / errand tasks, including:
  (1) Amap / 高德地图 (routes, nearby POI search, weather, navigation links),
  (2) Fliggy FlyAI / 飞猪 or (3) Ctrip Wendao / 携程问道 (flights, hotels, trains, attractions, tickets, itineraries),
  (4) Douyin official CLI / 抖音官方 CLI（查自己作品、查自己收藏、读取指定作品官方文本；不支持全站关键词搜索）,
  (5) Didi / 滴滴打车 (ride estimate, hailing, trip status),
  (6) Meituan Errands / 美团跑腿 (errand fee preview and official errand delivery).
  Also consult this directory to honestly decline unsupported domestic life domains (generic food delivery / 外卖 / 美团外卖, full Dianping / 大众点评, unofficial 12306, express aggregation) instead of pretending they are connected.
  Do NOT trigger for ordinary daily chat, general programming/knowledge Q&A, single public Douyin video URLs (handled independently by nano-social-tools), or global web search.
---

# 国内生活生态目录（PA 专属 · 按需分层披露）

本 Skill 是 **PA 根会话专属的轻量目录**，不预装任何第三方程序、不预挂外部 MCP、不预置任何共享凭据。平时日常聊天严禁展开或打扰用户；仅当主人明确提出下表 6 类需求之一时，**只 `read` 命中的那 1 份官方指引**并按官方原生方式执行。

## 官方入口索引（按需单家加载）

| 需求领域 | 官方入口 | 原生接入形态 | 按需读取指引 |
|---|---|---|---|
| 路线规划、周边/地点检索、天气、导航链接 | 高德地图（Amap MCP） | 官方远程 MCP（经 `external_credential` + `dynamic_mcp` 热挂载） | `references/amap.md` |
| 机票、酒店、火车票、门票、旅行推荐（支持免 Key） | 飞猪 FlyAI | 官方 CLI（原生执行 `flyai`） | `references/fliggy.md` |
| 中文口语化复杂行程、机酒/车票/门票/一日游/演出 | 携程问道（原 `tripai-skill`） | 固定官方端点脚本 + `external_credential(run_cli)` 或复用已有本地凭证 | `references/ctrip.md` |
| 查自己的抖音作品/收藏、读指定作品官方文本（不支持全站关键词搜索） | 抖音官方 CLI | 官方 CLI + 个人扫码（单条公开链接仍交由独立 `nano-social-tools`） | `references/douyin.md` |
| 打车估价、叫车、取消等官方出行流程 | 滴滴（Didi Skill） | 官方远程 MCP（经 `external_credential` + `dynamic_mcp` 热挂载） | `references/didi.md` |
| 跑腿费用预览与官方跑腿发单（仅限跑腿） | 美团跑腿 | 官方 CLI + 账号授权（绝不冒充通用外卖或点评） | `references/meituan-paotui.md` |

## 必须遵守的执行规则

1. **严格单家分层披露**：每次仅读取并接通当前命中的那 1 家，绝不批量展开、安装或向主人推销另外 5 家。
2. **旅行双源按需择一**：主人发起一般旅行查询且飞猪与携程均未接通时，优先使用支持免 Key 的飞猪 FlyAI（若主人点名携程或本机已有携程有效凭证则用携程），不强迫同时接通两家。
3. **如实区分五类就绪阶段**：被问及能力状态或接通受阻时，必须准确区分：**① 目录可发现 / ② 本节点支持或受限 / ③ 已安装或配置 / ④ 已授权 / ⑤ 已验证可正常工作**，绝不把「目录里有」或「已安装」说成「已经可用」。
4. **官方 MCP 重启静默复连顺序**：对高德、滴滴等 MCP 入口，务必先查 `dynamic_mcp(action="list")`；若未挂载再查 `external_credential(action="status")`；若凭据已保存则直接 `dynamic_mcp(action="mount")` 静默恢复；**仅凭据缺失或失效时**才调用 `external_credential(action="request")` 弹受保护卡片。
5. **严禁聊天传明文 Key**：无论主人在 Crewden 还是飞书/微信对话，需要个人 Key 时**一律调用 `external_credential(action="request")`**（外部通道会自动产出不携密的 Crewden 引导链接），绝不让用户在聊天正文发送明文 API Key。
6. **未覆盖领域与履约边界**：
   - 通用外卖、大众点评全量检索、社区非官方 12306、快递/消费订单聚合及暂缓的全球资讯流均**未接入**；必须如实告知并禁止安装非官方社区包，有帮助时仅提供明确标注为「官方链接（未接入）」的参考。
   - 若官方入口支持下单/叫车/发单，沿用官方确认与跳转流程，但**未经主人针对具体订单明确确认前，绝不产生真实扣款、叫车或跑腿履约订单**。
