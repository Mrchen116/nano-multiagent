# bugfix-964-model-edit-verification As-built Design

本文事后形成。用户选择快速开发。基线 `82e605000`，实现 `4b4858356`。需求见 [incident.md](incident.md)。

## 实现范围与关键决定

- 入口沿用 Web 与桌面共用的 ModelServicesPanel 和 iOS ModelServicesView。编辑使用「保存修改」，提示改名、改模型和改连接的试答范围。客户端继续发送完整草稿，保留模型发现、选择和未提交内容。删除和订阅登录不进入增量试答。
- Node 的 ModelSetup 从当前服务取有效协议和有效旧凭据，比较规范化候选。新服务、地址、协议或实际密钥变化选中整个候选列表。否则按同服务上游 ID 匹配，比较上下文窗口、输出上限、输入模态和投影后的推理等级。没有目标则跳过 probe。服务资料仍完整提交，原生推理信息只更新测试过的模型。
- DSH integration 在每项试答开始前通过内部 model.setup.notice 报告当前 ID。节点只在首项开启总计时，超时仍能指明当前项。403 优先判为 access_denied，401 仍走鉴权诊断。Node 将诊断转换为安全错误，IM 复用既有 code、failed_model 和 http_status 投影。各端按语言显示模型 ID 和恢复建议，不展示上游正文。
- 不改配置格式、默认模型策略、引用约束、凭据来源、Agent 工具或随包技能。无迁移，不引入兼容分支。

## 失败路径和回滚

保存前仍校验字段、版本与引用。试答首错即停，原版本继续生效。取消、写入前再次检查和提交失败恢复沿用既有路径。Web 和 iOS 保留失败草稿供修改。撤回代码可恢复旧验证范围，不需要改写配置。

## 五端对齐矩阵

| 平台 | 处置 | 验证投影 |
|---|---|---|
| Web | shared | Chromium 模型设置页、局部验证、失败和名称保存 |
| Desktop (macOS) | shared | 同一 Web 编辑器与节点协议，桌面代理相关组件测试，未改宿主 |
| Desktop (Windows) | shared | 同一编辑器和诊断格式，未改原生 IPC |
| iOS | native-sync | SwiftUI 保存提示、结构化错误与草稿恢复，ModelServiceContractsTests |
| Node (macOS / Windows / Linux) | shared | 跨平台 ModelSetup、DSH 隔离验证、完整列表及凭据回归 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与所需证据 | 用户验收与缺口 |
|---|---|---|---|
| 独立全量审查 | 选择、错误、提交保护、所有消费者和 delta 是否一致，Web 操作能否看懂并纠错 | change-code-review 与 frontend-experience-review，完整差异、回环请求、浏览器实录和测试 | 用户审阅交付说明和验收证据链接后确认接受 964，未声明用户亲自操作设备 |

## 验证定位与契约

回归见 apps/node/tests/model-{setup,probe}.test.ts、packages/dsh-integration/tests/model-setup.test.ts、models-page.test.tsx 和 ModelServiceContractsTests.swift。验证器真实调用本机受控 HTTP，不使用外部模型。用户确认后已将 [节点规则](specs/gateway/agent-capabilities.md) 和 [客户端反馈](specs/im/agents-nodes.md) 归并到对应长期契约。
