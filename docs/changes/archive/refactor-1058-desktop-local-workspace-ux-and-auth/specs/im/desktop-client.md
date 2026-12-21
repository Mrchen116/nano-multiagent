# IM - Desktop Client Specification (delta for refactor-1058)

> 目标契约: [IM - Desktop Client Specification](../../../../../specs/im/desktop-client.md)

## MODIFIED Requirements

### Requirement: Desktop 对本机节点所属 Agent 提供原生轨迹与工作区文件本地直读，并兼容远端节点与多端同步

#### Scenario: 本机已绑定节点 Agent 的原生轨迹与大输出本地直读
- **GIVEN** 当前登录账号具备某 Agent 的 Work 查看权限，且该 Agent 归属在当前 Desktop 所托管并已绑定至同一 IM 服务的本机节点上
- **WHEN** 用户在 Desktop 查看该 Agent 主执行或关联子执行/fork 的原生轨迹，检查历史批次、超过中心单条同步上限的大体积工具输出或该执行实际读取过的工作区图片
- **THEN** 客户端直接从本机读取并完整展示轨迹记录、完整工具原文及工作区图片，无浏览器跨域或混合内容错误，也不因中心同步上限截断正文
- **AND** 时间概览选区联动、搜索、折叠、子执行范围聚焦及返回父级恢复阅读位置均保持可用；无该 Agent Work 查看权限或失去访问资格时拒绝并停止读取，聊天来源的受保护附件仍遵守原会话访问权限

#### Scenario: 远端节点透明回退与多端同步保持一致
- **WHEN** 用户在 Desktop 查看运行在远端节点上的 Agent Work 与原生轨迹，或在其他端（Web / iOS）查看本机节点 Agent 的会话与已同步工作记录
- **THEN** 远端节点 Agent 自动经 IM 通路正常读取，无需手动切换模式；本机节点 Agent 的聊天消息与受支持工作记录继续同步至中心 IM

#### Scenario: 一键在右侧 Artifact 工作台只读预览或在本地打开本机工作区文件与目录
- **GIVEN** 当前 Desktop 工作区已登录本机受管节点拥有者账号（含远端 IM 或局域网暂不可达的 `offline_cached` 离线状态），且聊天消息、工具过程卡片或工作视图中关联了该本机节点所属 Agent 工作区内的真实文件或目录
- **WHEN** 用户在 Desktop 直接点击消息中的 `file://` 文件链接或工具/工作详情中的本地文件路径，或在右侧 Artifact 工作台顶栏及目录/受限预览卡片中触发「在文件管理器中显示」/「用默认应用打开」动作
- **THEN** 聊天 `file://` 链接与工具/工作详情中的文件路径保持无行内附加操作按钮、无尾部文件夹图标的简洁文本或代码路径呈现（Web 端及非本机节点 Agent 保持不可点击纯文本/`<code>`）；在带右侧工作台的视图中点击链接或路径直接打开右侧并行 Artifact 工作台，在无右侧工作台的独立设置工作视图中点击按文件安全策略调用系统默认应用打开或文件管理器定位
- **AND** Desktop 宿主对本机工作区元数据、字节读取与打开/定位执行零远端 IM 网络往返的纯本地鉴权：先校验同源能力 Cookie、当前工作区 `context_epoch` 与宿主本地持久化有效登录会话的 `owner_id`（未登录、已退出或非本机拥有者一律拒绝），再经 `resolve-workspace` 与宿主读前 `realpath` containment 校验路径位于 `workspace_root` 内（拒绝缺失 `workspace_root` 与符号链接越界），随后在右侧并行 Artifact 工作台以只读方式安全渲染文本/Markdown/CSV/JSON/Diff/代码/SVG/图片/PDF/音视频，本机 `.html`/`.htm` 通过短时签发、可跨切服/登出全量回收的本机沙箱预览端点（`Content-Security-Policy: ... sandbox allow-scripts; connect-src 'none' ...` 与按字节精确注入的外链桥）隔离呈现；窗口重新聚焦时节流检测磁盘 `mtime`/大小变化并提示「文件已更新，点击刷新」
- **AND** 目录不执行文件读取而在右侧明确提示并提供 Finder/资源管理器定位入口；可执行脚本或应用后缀在右侧仅可只读查看源码并允许在文件管理器中显示，不提供「默认应用打开」直接执行；非本机节点路径或已不存在路径按既有规则回退或提示
