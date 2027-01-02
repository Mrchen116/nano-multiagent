# M1 实施与验证

- 25e8a88f8 冻结材料、自然对话、追问条件和判据。7ec305b49 与 af5a2664e 接入隔离 IM、原生请求配置、消息及实际文件。58e171e9e 补充缓存及用量核算。
- 3a17339ba、26cf6d027、28fd7fc49 调整公共指导。084440af9 和 1fe628af7 修复话题启动中收到改口或停止的问题。059f68ffa 区分等人和等内部结果，e07cb520a 保留用户所需阶段及角色。22a84cd5f 统一委派后的材料边界和默认保存位置，区分独立检查和人工审批。4d9d35c02 明确跨会话转达的回应归属，e9a8c0535 将范围规则接入 DSH 原生后台提示。
- 真实配对与复跑见评测目录 global_behavior。脚本测试使用项目虚拟环境的 pytest，覆盖 evals/global_behavior、test_runtime_dependency_contract 和 test_evaluation_worker_wire。运行时用 pnpm 分别构建 cli-runtime 与 dsh-integration 后执行 Vitest，使用单 worker、15 秒轮询。具体结果见上级审查记录。
