# M1-team 历史卡片修复进展

## 排查

- 在 6720d74c1 上核对，删除绑定会级联清空委托表，消息投影仅从该表读取卡片。历史事件还会回放删除前的卡片修订。

## 实施

- 同一删除事务中向 `pa_operation_history` 写入原私聊消息 ID、主人用户 ID 和只读卡片。未裁决和待本人接手标为失效，已领取且未返回结果标为未知，保留终态结果和原操作引用。移除按钮、确认文案、结果跳转与期限，增加修订号，更新重放事件，沿用会话清理版本通知客户端。
- 委托表保留级联删除，清除请求键、原始参数、授权快照和桌面领取凭据。历史卡随消息或主人账号删除，仅在主人消息视图恢复。新 PA 按既有来源权限读取旧聊天时没有历史卡。

## 验证

- `apps/im-server/tests/pa-deletion-and-recreate.test.ts` 的 `keeps owner-only read-only cards` 修前删除后历史接口返回零张卡。修后覆盖已完成、待批准、待接手和已领取四张卡，验证摘要、详情、重连事件、版本及委托清理。重建后，旧确认返回 404，新 PA 查询旧回执与重用旧私聊指令均遭拒。
- 用同一测试临时切换到 Fastify 本机随机端口和 fetch，实测删除 202、重建 201、主人历史及旧消息详情 200、旧决定 404。节点读取旧聊天 200 且无卡片。端口已关闭。使用独立内存库、测试用户和节点回报，模拟电脑端 RPC 与身份验证，未运行原生客户端或真实节点。
- Node 24.22.1 下 `tsc -p apps/im-server/tsconfig.contracts.json` 通过。`vitest run --maxWorkers=2 apps/im-server/tests/{pa-deletion-and-recreate,agent-deletion-ux-and-pa,pa-operations,pa-account-operations,pa-desktop-operations,personal-agent,messaging,read-history-reconcile}.test.ts` 通过 8 文件 75 项。
- 按派发安排仅在 worker 提交，交由主线程集成和清理。
