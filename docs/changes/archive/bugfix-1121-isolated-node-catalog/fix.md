# bugfix-1121 隔离节点能力目录重复加载工作区插件

## Relations

- Related: bugfix-1076、refactor-1019

## 原始报告

用户要求“注意不要削弱CI的保障”。主线程交接“请只对明确隔离空 home 的 catalog 复用已有直接挂载机制和正确的 schedule 等待，保持现有 cwd 中的声明式扩展加载”。

## 现象 / 复现

在已有文件的工作区请求节点目录，使用 preview、无 agentHome、nodeCatalog=true。主线程记录 Win10 目录阶段 29506 / 30268 ms，接近 30 秒上限。主线程在 Mac 候选 fdeb3d335 上对照发现直接挂载将 catalog.built 从 586 ms 降至 31 ms，但缺少调度工具就绪等待会改变目录顺序。未据此推定实机超时原因。

## 根因

refactor-1019 要求隔离预览与完整挂载的目录一致。bugfix-1076 的 9208c419d 给提示词预览复用内置上下文，但排除了所有目录请求。已有工作区无法取得新建工作区证明，即使 index.ts 已单独创建一次性空 home，agent-config.ts 仍会为它初始化 WorkspaceOwner、解析包和监听。工作区仍可能包含扩展，不能按新建工作区处理。保留真实 home、预览、授权、清理和所有时限。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 隔离目录 | 是否仅省去空 home 的 owner，保证工具顺序、扩展与真实插件行为 | 独立代码审查与跨进程验证 | 真实 inspector 对照完整 JSON、路径断言和隔离回归 |

关键旅程不录屏。改动仅限内部挂载路径，使用跨进程请求和目录逐项对照，Windows UI 联验由主线程承担。

## 首次修复

c4b8ce3fc 在创建临时 home 的位置登记直接挂载方式，把是否构建目录随同登记。目录等待调度工具就绪后挂载内置上下文，提示词预览仍按原方式处理。工作区扩展声明继续由原加载流程解析。未修改工作区新建证明、缓存、插件授权、超时或取消逻辑。

## 首次验证

- Node 24.22.1，真实 ConfigurationInspector 子进程。运行 `pnpm exec vitest run packages/dsh-integration/tests/fresh-workspace-catalog.test.ts -t "isolated node"`。声明式扩展卸载时记录临时 home 的插件配置存在性，旧代码得到 [true]，修复后得到 [false]，真实 home 仍创建配置。两种挂载的完整目录 JSON 一致，额外连续三次通过。
- 临时在构建副本关闭调度等待，同一用例在完整 JSON 比较处失败，schedule 工具和 computer_use 顺序变化。恢复并重建后验证。断言不依赖耗时阈值。
- 生成客户端契约通过。首次只安装并构建局部依赖，架构与清单检查缺少轨迹包和其他包入口。补齐锁定依赖和构建后，运行时依赖契约 16 项通过，inventory:contracts 通过。
- 串行运行 fresh-workspace-catalog、resident-catalog-parity、resident-catalog-isolation、resident-prompt-preview、configuration-inspector、configuration-inspection-deadlines、configuration-inspection-prewarm、workspace-tools、bugfix-994-settings-save-isolation，9 文件 48 项通过。

## 组合验证追加根因

主线程在组合树 61ace4c1fa44c90dfc6564d5573342d3e7faf47d 再现了完整目录比较失败。声明扩展场景四对样本中，原候选两对、首次修复组合一对出现 schedule 四个工具与 computer_use 交换位置。前述移除等待的实验也可能命中相同竞态，不能证明等待本身能确定顺序。注册预设已触发挂载，之后才启用调度，两者竞速。必须在目录预设挂载前完成调度服务就绪，并保留提示词预览原有顺序与异常清理。

## 最终修复与验证

8f8b6bb09 只对隔离目录先启用调度，再注册预设。setEnabled 已等待调度服务挂载，移除原来过晚的注入等待。直接挂载选择只由临时 home 或原提示词检查决定，无需再传目录标记。真实运行 Agent 和提示词预览启动顺序不变。

- 保留完整 JSON 断言，增加 schedule_create/list/view/edit 后接 computer_use 的连续顺序断言。重放带声明扩展的四对真实 inspector 请求，4/4 完整相等。
- 在临时工作区声明不存在的扩展模块，确认 catalog_failed、临时 home 已清理。同一请求立即重试命中现有失败缓存。修正声明并调用 invalidate 后成功获取调度工具。
- 最终版本再次串行跑同组 9 文件，48 项通过。完整契约清单复测通过。
