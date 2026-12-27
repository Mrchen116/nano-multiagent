# 电脑更新等待原因的跨端验证

独立审查者 independent_review。executed_base 与 effective_base 为 3e1cb4c8dfdd8d59c9bf7d84db40650edb923313。

validated_at: 619f96636073461a575794aafb51e7cb4f6d4739

复审 Approved。归档仅补充证据。

| 问题 | 能力及执行者 | 判断 | 验证 |
|---|---|---|---|
| 等待与送达状态独立 | change-code-review，独立审查 | pass | 核过 IM 投影与持久事件、iOS 解码、同 ID 确认和历史刷新。主聊和话题共用消息视图，旧消息无字段仍可读。 |
| 是否提示正确且不重复 | frontend-experience-review，独立审查 | pass | 审查者对照 iPhone 17 Pro 模拟器的原生话题截图、浏览器四阶段界面和请求次数。等待、无需重发的恢复提示和清除均正确。 |
| 是否改变既有保证 | 独立契约校对 | no spec delta | 恢复 gateway-relay 的更新等待语义，无新协议。 |

首次复核要求补实际浏览器画面和完整 IM 契约结果。隔离 IM 和 Chromium 真发一条消息，控制等待投影，页面刷新和持久事件后仍是同一 ID、一个气泡、一次 POST。iOS 先到回显和 HTTP 确认在状态层输入，原生话题用受控快照。Web 118 项通过，iOS XCTest 492 项内 1 项须真机跳过、零失败，Swift Testing 114 项通过，外层 IM 验收通过。未执行真实升级、iPhone 真机、桌面宿主或纯离线净化话题缓存验收。

## 流程收口

- 开放问题：无
- 原始记录见本机 2026-12-24-critical 的 web2.log、browser.log、browser、ios-full.log、before 和 after。
