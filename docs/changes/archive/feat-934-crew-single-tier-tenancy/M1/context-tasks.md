# M1 Context 实施任务

- [x] 对照 current specs 与 D11，统一披露受众枚举及其生产/评测/测试消费者。
- [x] 改根任务提示为会话归属的团队权限；保留私人会话和当前写权限边界。
- [x] 重写随包产品手册中的准入、本机托管、配对、桥接与完整迁移说明；直接同步设计指定的 README/SPEC/vision/local-stack。
- [x] 用同模型、同案例取得改动前后真实披露审核输入与结果。
- [x] 按 verify-context-cache-prefix 执行有界 root baseline 模型检查。
- [x] 最新构建的 DSH root/child provider wire 重放完成并归集。
- [x] 集中隔离活栈中让真实 PA 按需加载手册回答两轮问题，并观察普通团队 agent_creation 默认范围和实际创建轨迹。
- [x] 本机单人 `owner_only` 默认仍由真实 Desktop 隔离现场补验，不以非 Solo daily 团队替代。

## 测试策略

已有 `personal-security.test.ts`、`pa-disclosure-and-unreadable-attachments.test.ts`、`personal-images.test.ts` 保护同一披露事实与提示组装；仅更新退役枚举断言，不新建文本镜像测试。真实模型使用既有 `evals/pa_disclosure_review` 子集，缓存使用现有 runtime/provider replay。评测原始请求/响应为本机临时证据，不提交仓库。
