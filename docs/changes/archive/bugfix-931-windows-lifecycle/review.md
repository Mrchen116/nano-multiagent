# Windows 生命周期修复审查

## 范围与版本

- executed_base: `d0b9a6eb8`
- validated_at: `a6349344e`。独立审查覆盖首次实现、四项修复，以及 Node 与 Rust 并发发布时的最终复验。
- `8d71ec6f6` 仅调整原生测试读取 ACL 的方式。Windows Server 2025 上的旧测试受 PowerShell 模块加载失败影响，改用 .NET 直接读取文件系统安全描述符。
- effective_through: `8d71ec6f6`，独立代码审查结论为 Approved。产品实现自 `4a07bd088` 起保持一致，随后两项提交仅提高对应断言的准确性。

## 审查结果

| 问题 | 能力与执行者 | 判断 | 证据 |
|---|---|---|---|
| 热更新与恢复 | 独立 change-code-review、作者原生回归 | pass | 暂存 node.exe 运行中可发布 junction，已就绪版本可复用，健康中断版本可补标，身份冲突拒绝，残缺版本重新解包。Windows 测试持锁期间写入原生发布独占文件，验证该文件在重试后保留。 |
| 删除与移交 | 独立 change-code-review、作者原生回归 | pass | 工作区、Home 短暂与持续占用，删除账本重入，移交中断保留旧 owner 数据，重试时复核工作区身份。 |
| 模型探测与事件插件 | 独立 change-code-review、作者原生回归 | pass | Windows 实际批处理启动的后代 PID 在成功或超时返回时已退出，反斜杠主目录下的插件正常发出事件。 |
| 离线迁移 | 独立 change-code-review、作者原生回归 | pass | 两个脚本在 NTFS 上共 14 项通过；用非 UTF-8 默认编码检验中文往返，迁移可中断重入。 |
| 配置、历史与安装包替换 | 独立 change-code-review、Windows Rust 测试 | pass | 持续独占时保留旧文件与暂存文件，释放后完成原子替换。原生候选完整构建步骤执行 cargo test。 |
| 新旧连接凭据 | 独立 change-code-review、原生双宿主回归 | pass | 在 Windows Server 2025 上编译并执行两套宿主，读取新建及旧连接启动后的目录和密钥 DACL，仅当前用户获准访问，自选的既有共享父目录安全描述符保持一致。 |
| 既有契约 | 独立 change-code-review | no spec delta | 修复本地发布、所有权与凭据的既有保证，继续使用现有产品协议。 |

Windows Server 2022 的 Node 更新、插件与目录恢复共 9 项，另验证 Codex、Claude 和自定义 ACP 子进程 PID 退出，Python 迁移 14 项均通过。[Windows installer candidate](https://github.com/Mrchen116/nano-multiagent/actions/runs/48688460591/job/149657355915)

Rust 在 Windows Server 2022 桌面安装包构建步骤执行。双宿主的 ACL 与 CLI 检查在 Windows Server 2025 运行。测试平台为 GitHub 托管服务器，Windows 10/11 用户桌面未逐版本手测。[Windows 桌面候选](https://github.com/Mrchen116/nano-multiagent/actions/runs/48688460708/job/149657356263) · [Windows 双宿主与 ACL](https://github.com/Mrchen116/nano-multiagent/actions/runs/48689316779/job/149660533280)

## Findings 与关闭

1. 依赖损坏的未就绪版本重复失败。按摘要串行判断就绪与恢复，校验拒绝的匹配版本原子移出并重新解包。独立复验同时覆盖原生发布先于再次移动，以及最后一次检查与移动间发布完成的时序。
2. 等待占用解除时工作区可被同名目录替换。改名每次尝试及回收前复核目录身份，独立复验中原工作区与替换目录均保留。
3. Windows 默认代码页会损坏含中文的迁移数据。直接以字节读取 YAML/JSON，复验确认中文配置保留。
4. 旧连接普通重启会跳过 setup。Gateway 读取已有托管配置后修复目录 DACL，随后才读取凭据。自选共享父目录沿用管理员或用户设置。

## 流程收口

- 开放问题：无。
- 测试在临时目录、子进程及 GitHub 托管 runner 内执行。后台文件系统与进程行为通过原始状态和进程断言验收。PR 保留待人工合并，届时回收专用 worktree。
