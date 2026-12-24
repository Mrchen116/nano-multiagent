# 让原生聊天保留电脑升级期间的等待原因

基线 3e1cb4c8d。IM 的 gateway-relay 契约要求显示等待、失败需恢复和解除等待。Swift ChatMessage 没有 update_wait，解码后 updating、recovery_required、null、缺省得到相同消息。Web 与桌面共享提示。#920 同改回执区域但未补此字段，本变更仅处理等待语义，不推导送达、已读或重发。

## M1-fix

共用消息样例在主聊和话题核对更新中、重连、失败恢复、解除等待和普通离线。验证 HTTP 与 WS 先后、重放与历史合并，消息 ID 不变，客户端不重复发信。使用同版 Web 与独立 iPhone 模拟器，保留各端实测范围。按用户要求不派线程，记录本人复核边界。
