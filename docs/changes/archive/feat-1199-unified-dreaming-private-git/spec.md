# feat-1199: 双端轻量私有 Git、Dreaming 宿主统一提交与平台原生 Shell 适配

## 原始需求

> 当前 Dreaming 存在两个跨平台兼容性问题：一是依赖用户自行安装 Git，导致未安装 Git 的 Windows 和 macOS 用户无法正常完成记忆整理，建议随客户端内置私有 Git。二是 Dreaming 硬编码使用 Bash，未遵循 DSH 原生的跨平台适配机制，可能导致 Windows 命令执行失败，建议统一沿用 DSH 的平台选择逻辑，Windows 使用 PowerShell，macOS 使用 Bash。
>
> 建议 Windows 和 macOS 客户端统一内置私有 Git，无论用户是否已安装 Git，均由 Nano 独立管理和升级。私有 Git 仅用于记忆管理和 Dreaming，隔离用户全局配置，不修改系统 PATH 或 Nano 全局进程环境，不影响用户现有代码仓库及 Agent 日常编程任务。同时遵循 DSH 原生跨平台机制，Windows 使用 PowerShell，macOS 使用 Bash，确保无开发环境的用户也能正常使用 Dreaming。

## 澄清记录

- Q1: 统一由 Agent 自行在终端跑 Git 提交，还是统一由宿主系统（`MemoryDocuments`）完成 Git 提交（对齐外部 CLI Dreaming 与 DSH Dreaming）？
  A: 同意统一由宿主系统完成 Git 提交——模型在 DSH Dreaming 与外部 CLI Dreaming 中都只负责编辑 Markdown 记忆文件并给出简短总结/撤回理由，由宿主确定性校验结构与硬锚点、自动原子提交并刷新 `_index.md`。
- Q2: 如果自带 Git，是否按最轻量化方式打包？
  A: 确认采用极致精简的单用途本地原生私有 Git（Windows 仅携带官方 SHA-256 校验 `MinGit` 的 `git.exe` + 4 个最小运行 DLL，压缩增量 ~3.7 MiB；macOS 从官方 SHA-256 校验源码按最小本地参数编出单文件 arm64 `git`，仅链接 macOS 系统库，解压 ~3.3 MiB / 压缩 ~1.3 MiB），随现有 `runtime` 归档交付与签名，绝不修改系统 `PATH`。

## 用户场景

1. **零开发环境用户正常完成长期记忆初始化与 Dreaming 整理**：未安装 Git（或未安装 Xcode Command Line Tools）的 Windows 10/11 与 macOS 用户安装并启动 Crewden 后，个人助手与专家助手自动初始化正式记忆仓库，夜间或手动触发 Dreaming 后正常保存与版本记录记忆，不因缺少系统 `git` 或系统配置异常（如全局 GPG 签名、全局 hooks、`core.autocrlf`）而失败。
2. **不污染用户系统与日常编程环境**：客户端自带的私有 Git 仅由 Nano 记忆与快照宿主按绝对路径调用，不注入系统 `PATH`、不修改进程全局环境、不读取用户 `~/.gitconfig` 或系统 Git 配置，用户本机已安装 Git 及其代码仓库与 Agent 编程任务行为不受任何影响。
3. **DSH Dreaming 与外部 CLI Dreaming 行为一致且跨平台正确**：无论是内置 DSH 主 Agent 还是外部 CLI / ACP 主 Agent，Dreaming 整理阶段都不再要求模型自己拼 `git add` / `git commit` 命令；模型仅需专注维护 Markdown 记忆文档并在需要撤回历史锚点时说明理由，宿主在校验通过后统一原子提交并更新 `_index.md`，校验未通过则按轮次反馈修复或在超限后完整回滚。
4. **Windows 上 DSH Dreaming 使用原生 PowerShell 工具**：在 Windows 节点上运行 DSH Dreaming 时，维护会话沿用 DSH 原生平台选择注册 `pwsh` 工具（macOS/Linux 为 `bash`），工具定义、提示词和底层执行器一致，不再向模型暴露假 `bash` 工具名或 Bash 语法指令。

## 验收标准

### Requirement: Windows 与 macOS 客户端内置极致轻量私有 Git 并彻底隔离用户环境

#### Scenario: 无系统 Git 的 Windows / macOS 用户正常初始化与提交正式记忆
- **GIVEN** 目标机器的 `PATH` 中不存在 `git`（或系统 `git` 不可用），且客户端通过正式打包运行时启动
- **WHEN** 节点打开或新建助手的正式记忆库、克隆 Solo 记忆快照或执行 Dreaming 整理
- **THEN** 记忆系统自动使用随客户端 `runtime` 交付的轻量私有 Git 完成仓库初始化、版本提交、索引刷新与异常回滚
- **AND** 全程不修改系统 `PATH`、不修改宿主或子进程全局环境变量

#### Scenario: 用户全局 Git 配置不干扰记忆版本记录
- **GIVEN** 用户本机全局或系统 Git 配置启用了 `commit.gpgsign=true`、`core.hooksPath`、`core.autocrlf=true` 或无效用户身份
- **WHEN** 记忆系统执行初始化、提交、状态查询或回滚
- **THEN** 私有 Git 调用完全隔离用户与系统配置、禁用交互提示与外部钩子，版本提交按原始字节落盘并成功完成

#### Scenario: 双端安装包与更新包交付最小私有 Git 并通过落盘校验
- **WHEN** 构建并解包 macOS Desktop（arm64）、Windows Desktop（x64）或 Windows 独立安装包
- **THEN** 对应 `runtime` 归档包含经 SHA-256 校验的最小本地私有 Git（不含 curl/openssl/ssh/msys2/perl/gui/templates）
- **AND** macOS 私有 Git 为满足声明最低系统版本的单文件 arm64 Mach-O（仅链接系统库）并纳入签名链；Windows 仅包含 `git.exe` 与其最小运行时 DLL
- **AND** 打包与解包校验脚本在隔离 `PATH` 条件下验证私有 Git 可真实执行初始化与提交

### Requirement: 统一由宿主系统完成 DSH 与外部 CLI Dreaming 的原子 Git 提交

#### Scenario: DSH Dreaming 仅编辑 Markdown 即可由宿主完成校验与原子提交
- **GIVEN** 一个运行内置 DSH 主 Agent 的助手触发 Dreaming 整理
- **WHEN** Dreaming 模型只通过文件工具修改/新增/删除正式记忆库中的 Markdown 文档并正常结束回复（未执行任何 `git` 命令）
- **THEN** 宿主完成仓库合规检查、结构/容量/链接/硬锚点校验（支持从模型最终总结读取撤回理由），自动将本批变更原子提交至正式记忆库，并确定性刷新与提交 `_index.md`
- **AND** 提交后记忆库工作区干净，所有变更页的保存回执与 Git 版本回执一致

#### Scenario: DSH Dreaming 存在结构或不支持文件违规时触发修复并在 3 次后完整回滚
- **GIVEN** DSH Dreaming 本批写入了超限 `MEMORY.md`、缺失根入口、破坏硬锚点或留存非 Markdown 文件
- **WHEN** 宿主执行批末校验
- **THEN** 宿主不提交违规内容，向 Dreaming 返回具体违规路径与原因要求修复（不要求模型运行 `git`）；若模型在至多 3 次修复内修正则由宿主自动提交；若 3 次后仍违规，则回滚至本批起始提交、清理本批新增未跟踪路径且保留本批前已有未跟踪文件

### Requirement: DSH Dreaming 遵循 DSH 原生平台 Shell 选择

#### Scenario: Windows 注册 `pwsh`、macOS/Linux 注册 `bash` 且禁止后台化
- **WHEN** DSH Dreaming 整理会话在 Windows 或 macOS/Linux 上组装维护工具集
- **THEN** Windows 上注册 `@deepseek-ai/dsh-tool-pwsh`（工具名 `pwsh`），macOS/Linux 上注册 `@deepseek-ai/dsh-tool-bash`（工具名 `bash`），均关闭 `run_in_background` 与超时提升，工具定义与底层执行器一致
- **AND** 整理提示词不再硬编码要求模型使用 `bash` 或运行 `git` 命令

## 范围与非目标

- 在范围：
  - `@nano/cli-runtime` 私有 Git 解析与配置隔离模块、`MemoryDocuments` 统一原子批提交能力、`consolidationPrompt` 统一收敛（不再要求 DSH Dreaming 模型运行 `git` / 硬编码 `bash`）；
  - `apps/node` 记忆快照复制（`solo-bridge.ts`）复用同一私有 Git 解析与隔离配置；
  - `@nano/dsh-integration` Dreaming 整理阶段接入宿主统一提交、硬锚点撤回理由透传以及按平台选择 `@deepseek-ai/dsh-tool-pwsh` / `@deepseek-ai/dsh-tool-bash`；
  - macOS Desktop（arm64）、Windows Desktop（x64）与 Windows 独立安装包的轻量私有 Git 准备、裁剪、打包、`layout.mjs` 落盘验真与 CI 回归测试。
- 非目标：
  - 不为 Agent 前台日常编程任务提供或替换用户系统 Git，不修改系统 `PATH`；
  - 不打包远程传输能力（HTTP/HTTPS/SSH/LFS）或交互式 Git GUI/Perl/MSYS2 工具；
  - 不改变 Linux Headless 节点的运行依赖（开发态与未内置私有 Git 环境保留明确可控的回退/覆盖）。
