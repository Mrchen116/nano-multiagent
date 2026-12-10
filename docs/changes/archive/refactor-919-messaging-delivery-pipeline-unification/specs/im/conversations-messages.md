# Delta Spec: im/conversations-messages

> Target: `docs/specs/im/conversations-messages.md`

## MODIFIED Requirements

### Requirement: IM 托管聊天附件按当前会话读取资格授权

普通新上传和 Agent 图片均是受保护聊天资源；URL 不授予读取资格。IM 自身托管的旧公开上传在部署时按文档一次性转换其原消息关联与引用，新版本只提供目标格式的资源服务。

#### Scenario: 普通图片与文件上传
- **GIVEN** 用户已参与一个聊天
- **WHEN** 用户上传普通图片或通用文件（如 `.csv`、`.zip`、`.yaml`、`.pdf`、`.svg`、`.html` 或未知扩展名文件）并发送消息
- **THEN** 具有[当前会话读取资格](../../../../specs/im/auth-tenancy.md#requirement-数据面按登录身份聊天成员与资源管理归属确定访问)的人可预览和下载。未登录或无读取资格者持同一 URL 不能读取；全局 Work 可见不改变来源附件资格。
- **AND** 通用文件单文件上限 25 MiB、光栅位图（PNG/JPEG/GIF/WebP）保持 10 MiB，空文件（0 字节）被拒绝；非位图扩展名缺失或未知时按扩展名表或 `application/octet-stream` 归一化存储，不按白名单拦截通用格式。
- **AND** 所有附件下载均返回 `X-Content-Type-Options: nosniff`；非光栅位图（含 `.svg`、`.html`）额外强制返回 `Content-Disposition: attachment`（含清理后的安全 ASCII 回退文件名与 RFC 5987 UTF-8 文件名）与 `Content-Security-Policy: default-src 'none'; sandbox`（不被全局响应头覆盖），且 Web 聊天消息、草稿预览、互动卡片与 Work 卡片均按光栅位图判定内联渲染；光栅位图返回 `Content-Disposition: inline` 以保留原始文件名与后缀。
- **AND** Gateway 可经幂等会话附件接口（`POST/GET /im/v1/conversations/:id/attachments`，要求 `file=1`、`Idempotency-Key`、写权限与生命周期校验，独立 `file:` 键命名空间）为 Agent 上传和恢复通用文件附件。

#### Scenario: 支持的图片编码与声明不一致
- **GIVEN** 上传请求声明为现有支持的光栅图片类型（PNG/JPEG/GIF/WebP），内容具有受支持的图片签名
- **WHEN** 实际图片编码与声明类型不一致
- **THEN** 按探测到的真实编码保存附件类型，并将文件名后缀校正为对应格式，正常预览和下载不要求用户手工改名或转码
- **AND** 声明为光栅图片或调用图片专用接口但内容与魔数不匹配时仍返回 415 拒绝，不放宽既有访问、大小、容量和限流边界

#### Scenario: 旧公开附件经部署转换后继续回看
- **GIVEN** 旧消息保存了本 IM 的公开上传 URL
- **WHEN** 部署 agent 按迁移文档转换历史引用并升级，有读取资格与无读取资格者分别打开同一历史附件
- **THEN** 有资格者从原聊天的新受保护引用读取同一字节，无资格者无法读取；旧关联文件不丢失，没有消息关联的历史文件不再公开。
- **AND** 单独保存的旧 `/im/uploads` URL 不再提供文件、别名或重定向服务。

#### Scenario: 引用与 fork 不产生访问旁路
- **GIVEN** 用户持有自己无权读取的聊天附件 URL
- **WHEN** 尝试将该 URL 关联到自己的会话
- **THEN** 不会因此取得附件访问权；有来源访问权的合法 fork 则保留独立附件关联，删除源聊天不破坏 fork 回看。

#### Scenario: Agent 与 PA 跨会话转发有权读取的原生 IM 附件且重试幂等
- **GIVEN** Global Agent 或 PA 有权读取源会话中的原生 IM 附件
- **WHEN** 其经显式发布向有权写入的目标会话（含 PA 发往主人专属私聊）提交该原生附件 URL，或以相同 `operationId` 与原始跨会话 URL 重试
- **THEN** 服务端校验源会话读权限后将其复制到目标会话并写入目标消息的结构化 `attachments`，正文中的原生引用同步校权复制，重试幂等返回同一消息回执而不误报 `409`；无权读取源会话时仍返回拒绝

### Requirement: Agent 协作私聊可发现、可只读回看

#### Scenario: 已有和新会话
- **WHEN** 双方 owner 查询列表、历史或接收实时更新
- **THEN** 同一协作只出现一次，已有历史无需重建，消息保留实际作者。

#### Scenario: 观察不影响通信
- **WHEN** owner 查看或离开协作私聊
- **THEN** 不新增成员、消息或运行，两个 Agent 原有通信继续。

#### Scenario: 开启个人空间的跨 owner 双 Agent 私聊可被双方主人观察
- **GIVEN** 两位已开启个人空间且具有公司空间资格的成员各自的协作 Agent 在 `company:default` 建立双 Agent 私聊
- **WHEN** 双方主人查询聊天列表、打开历史或接收实时事件
- **THEN** 双方主人均可只读观察该私聊，不因 Agent 默认 `space_id` 为个人空间而被隐藏
