# Delta Spec: im — agents-nodes

> Target: `docs/specs/im/agents-nodes.md`
> Change Unit: `feat-883-computer-use-feature-and-skill`

## MODIFIED Requirements

### Requirement: 节点拥有者可通过网页引导完成日常 Chrome 配对且凭据不落中心服务

#### Scenario: 电脑详情与助手电脑操作特性的就地配对引导与能力边界说明
*(注：替换现行 `Scenario: 电脑详情与助手工具配置的就地配对引导与能力边界说明`。)*

- **WHEN** 节点拥有者在 Web IM 或 Desktop 客户端查看本机/在线电脑详情中的日常 Chrome 配对区、访问 `/settings/nodes?pair_browser=1` 深链（聊天中点击该链接在应用内路由跳转：仅有一台在线电脑时直接展开其配对抽屉，多台在线电脑时停留在电脑列表供明确选择而不猜测），或在新建/编辑助手时开启「电脑操作」运行特性（`computer_use` Feature；连接尚未升级的旧节点时按工具选择回退兼容）
- **THEN** 配对卡片在中英文下明确说明连接后助手可在后台标签页操作该 Chrome 浏览器（打开网页、点击、输入、读取页面与截图）并复用已登录网站会话，未连接或无需个人登录态时使用干净隔离浏览器（独立环境，不触碰个人浏览器数据）；拥有者触发引导连接时，节点在所选 Chrome Profile 自动打开官方扩展商店页并在检测到扩展安装后自动打开扩展 Token 管理页（已安装则直接打开 Token 管理页），拥有者手动粘贴 Token（支持粘贴 `PLAYWRIGHT_MCP_EXTENSION_TOKEN=…` 整行或裸值）即可免重启保存生效，并可随时断开连接
- **AND** 助手设置页中该配对引导卡片随「电脑操作」运行特性有效开启态（含存量老配置升级后保存前）就地呈现于特性网格下方全宽区域，不再归属于折叠的工具列表下方；节点「电脑」页原有配对区展示与交互保持不变

*(注：该 Requirement 下其余 Scenario——`瞬时直通不保存扩展凭据且跨租户隔离`——保持不变。)*

## ADDED Requirements

### Requirement: 助手设置页跨端提供「电脑操作」运行特性与专属 Skill 联动管理

#### Scenario: Web、Desktop 与 iOS 一致管理电脑操作特性及依赖保护
- **WHEN** 用户在 Web、Desktop 或 iOS 客户端新建普通助手（Global / SingleThread）或编辑未启用电脑操作的存量助手
- **THEN** Features 列表中展示默认关闭的「电脑操作」运行特性（`computer_use`）；关闭状态下专属 Skill `nano-computer-use` 不在可选 Skill 列表、离线配置摘要与聊天 SlashPicker 中作为已启用项展示，也不计入 iOS 的已禁用 Skill 计数
- **WHEN** 用户在具备电脑操作能力的节点上新建个人助手（PA）
- **THEN** 该 PA 默认开启「电脑操作」运行特性并联动启用 `computer_use` 工具与 `nano-computer-use` Skill（节点缺少必需工具或 Skill 时保持关闭不阻断创建），用户后续可在设置页随时关闭
- **WHEN** 用户开启「电脑操作」运行特性并保存
- **THEN** 自动联动启用 `computer_use` 工具与 `nano-computer-use` Skill，开启态下尝试在工具列表或 Skill 列表中单独关闭任一必需项时被阻断并明确提示依赖「电脑操作」特性；关闭特性后工具、Skill 与 Web/Desktop 就地配对引导卡同步撤回
- **WHEN** 用户打开升级前已通过工具白名单启用 `computer_use` 的存量助手设置页（且未在 Skill 禁用名单中显式禁用 `nano-computer-use`）
- **THEN** 「电脑操作」特性自动呈现为开启状态、`nano-computer-use` 呈现为已选中，且提示词预览与其他无关配置项编辑保存均不受阻塞
- **WHEN** 目标节点不具备电脑操作必需工具或专属 Skill
- **THEN** Web、Desktop 与 iOS 界面均明确标示该特性当前不可用并禁止新开启（若历史配置已误开则仍允许关闭），阻止保存无效的开启配置
