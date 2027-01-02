# Delta Spec: gateway / personal-agent

> Target: `docs/specs/gateway/personal-agent.md`
> Change Unit: `feat-1265-external-channel-files`

## MODIFIED Requirements

### Requirement: 披露审核实际消费待发图片与可审阅文本附件

#### Scenario: 可审阅图片按需只读核查与可审阅文本附件内联外发
- **WHEN** PA 向非纯主人私有域原生 IM 会话或非绑定主人的飞书私聊发送支持范围内的静态光栅图片（PNG/JPEG/WebP，单条最多 9 张、单张 `≤ 10 MiB`、单条待审图片合计 `≤ 36 MiB`、单边 `≤ 4096` 像素），或可审阅的严格 UTF-8 文本附件（`text/plain`、`text/markdown`、`text/csv`、`text/tab-separated-values`、`application/json`、`text/yaml`、`application/yaml`、`text/xml`、`application/xml`，严格 UTF-8 编码、不含 NUL 字节且单文件 `≤ 256 KiB`）
- **THEN** 本地待发文件须先经写权限预检并私密暂存至主人私聊；UTF-8 文本附件随冻结证据内联呈现完整正文；静态光栅图片由服务端校验并冻结后，在审核证据中标明 `content_review = "on_demand_image"`、文件哈希、尺寸/类型、可选上传路径及同哈希原消息来源（`matched_sources`），并由节点在核验冻结字节哈希一致后落盘至受控只读临时路径供审核器按需调用只读 `read_image` 核查（不再将全部图片像素强制预内联进初始审核请求，审核完成后立即清理临时文件）
- **AND** 审核提示词明确要求：仅当主人原始原话明确授权原样转发且 `matched_sources` 中存在 `is_owner=true` 且对应本次授权所指来源会话/原消息的同哈希记录时方可免读直接放行；凡非主人原发图片（如 PA 自产截图、工作区文件、他人图片）、仅命中其他未授权会话的历史旧图，或授权/内容存在任何疑点时，审核器须主动使用宿主冻结快照路径（`review_image_path`，而非未冻结工作区 `local_path`）调用 `read_image` 核实实际像素内容后再裁决，绝不仅凭文件名或 PA 自述盲目放行
- **AND** 仅允许审核通过且哈希核验一致的同一字节内容交付到目标会话（原生 IM 复制资源，非主人飞书私聊按冻结哈希拉取并投递至原飞书私聊与影子会话），内容或受众变化必须返回未发送并重新决策。

#### Scenario: PDF 等不可读通用附件按不可读材料结合来源与轨迹从严审核（外部通道保持 fail-closed）
- **WHEN** PA 向非纯主人私有域原生 IM 会话发送审核器无法直接展开内部正文的合法非光栅通用附件（如 `application/pdf`、Office 文档、压缩包或超 256 KiB 数据文件，单文件 `≤ 25 MiB`）
- **THEN** 系统不新增专用文档解析或二进制读取工具，而是在冻结证据中显式标记该附件内容不可直接读取（`content_review = "unreadable"`），并一并附带服务端核实的文件哈希、本地上传规范路径（若有，且落库公开消息时不向接收方暴露该路径）及可读会话内同哈希原消息附件来源；`download_attachment` 同步返回文件 `sha256` 供轨迹对照
- **AND** 独立披露审核 Agent 按不可读材料的更严格标准判断：仅当主人原始原话结合真实文件来源与可见执行轨迹能够确认主人明确授权向当前受众发送该特定文件（或该文件在可见轨迹中完全由获准面向该受众的材料生成、无未审阅私有来源混入风险）时才放行并复制同一字节内容投递；否则返回拒绝或需主人确认，绝不仅凭文件名放行。
- **WHEN** PA 向非绑定主人的飞书私聊发送不可审阅的二进制或超 256 KiB 非图片附件，或尝试向飞书群聊发送消息或附件
- **THEN** 服务端外发门禁直接 fail-closed 拒绝（非主人外部不可审阅附件返回 `attachment_content_review_unavailable`，外部群维持 `external_group_audience_unavailable`），不向外部会话投递该附件。

#### Scenario: 损坏图片或审核能力缺失保持 fail-closed
- **WHEN** 发往非纯主人私有域会话的附件不可访问、哈希在准备与提交间变化、声明为光栅图片但解码失败或尺寸/数量/总大小超限（超过 9 张、单张超 10 MiB 或总计超 36 MiB）、存在待审图片但审核模型不支持图像输入，或模型请求无法装入必要审核证据
- **THEN** 明确返回不可审阅/处理故障，不静默漏审放行
- **AND** 纯主人私有域会话中，由服务端逐消息权威核验发送者为当前非 stale 同主人 `owner_only` 助手时，该助手发往 PA 的消息（含正文与结构化附件）对称直通并可正常下载，同时严格保持非主人身份（不授予主人授权或控制指令资格）；非纯主人私有域会话中非主人入站附件按本契约入站审核规则（纯附件直通、文本加附件仅审文本与元数据）处理，不再在入站阶段 fail-closed 拒收，但所有对外发送该等附件仍受上述出站披露审核约束。
- **AND** PA 以 `patch` 模式局部更新含既有光栅图片的交互卡片时，服务端基于合并后的完整卡片源码校验与冻结图片快照，不误报 `attachment_content_review_unavailable`。
