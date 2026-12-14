# bugfix-971 As-built Design（事后形成）

## 实现范围与最终结构

_recording.py 仅在附件用例指定 peer_role 时，为隔离配置已有的 e2e-peer 赋予测试角色和下载、读取工具。测试照常新建 Global 助手，转发文件并核验字节与随机口令。

跨聊天用例按隔离样本的八位短引用匹配收件箱，在提交记录中核对完整消息 ID。anthropic_sse_collaboration_recording.py 用 delegate_worker 的 send 动作向 start 返回的同一 worker_id 追加要求。子任务通过最终答复返回修订结果。测试检查动作序列、主会话与两个聊天的回复归属。

## 关键决策、失败路径与回滚

保留真实 IM 和节点。既有助手缺失、重复启动任务、漏读消息或回复错聊天都应失败。短引用匹配针对本用例无冲突的样本。回滚四个测试文件即可，无迁移、兼容逻辑或生产数据变更。

## 与初始意图的差异

无。审查和验证见 [review.md](review.md) 和 [fix.md](fix.md)。

## Canonical 文档影响

no spec delta。测试跟随既有接口，产品行为不变。
