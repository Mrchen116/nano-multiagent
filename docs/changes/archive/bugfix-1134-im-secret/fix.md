# bugfix-1134 Windows IM 新建会话密钥保护

## Relations

- Related: feat-909-crewden-opensource-selfhost、bugfix-1101-windows-im（design-review.md 第 25 行）

## 原始报告

> Windows 10 工作目录、os.tmpdir、LocalAppData 12/12，新建 .im_jwt_secret 与普通文件继承完全相同的 ACL，均存在当前用户、SYSTEM、Administrators 之外的 Allow，违反既有 selfhost-bootstrap 与 private-file.ts 断言。

## 现象 / 复现

801d47a00 实机记录 windows-801d47a00-acl.md。无显式密钥时在上述三种目录启动文件数据库，与相邻普通文件对照。三组均有额外主体可读，与耗时无关。

## 根因

feat-909 设计要求首次排他私有创建，后续复用以保持登录。server.ts 的 resolveSecret 使用 wx 和 0600，Windows 上 mode 无法阻断目录 ACL 继承，原测试依赖宿主权限，未强制构造额外授权。仅修 IM 新文件，保留已有文件、目录、POSIX、显式与内存密钥、公网限制、损坏及读写错误语义。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 生成前私有且排他，已有文件无额外进程或变更，重启续期是否保留 | 独立代码与契约审查 | 实机报告、合成继承对照、selfhost-bootstrap、最终 diff |

关键旅程录屏不适用，文件权限通过 SID 与服务测试验证，无界面变化。

## 补充报告与设计（同一 M1-fix）

> docker-migration-export.ts 的 .staging-UUID 专用临时目录应在放入临时库、合成密钥之前即为私有；最终输出归档（临时写完再重命名）也必须私有。不动用户原始 IM 库、已有导出、任何父目录权限，不要放宽失败。

801d47a00 实测 windows-801d47a00-export.md，37,071 字节的成功归档与普通文件均有两个额外可读写主体。feat-930 及 desktop-client.md 的迁移约束要求保护本机种子和原库。导出同样仅靠 POSIX mode 与 chmod，未阻断 Windows 继承。

两个入口共享 IM 内部的 Windows PowerShell 私有创建与 ACL 校验。会话文件在排他创建时绑定当前 SID，核验后生成。Windows 导出以仅当前 SID 可访问、向子目录和文件继承的受保护 ACL 创建暂存目录，核验后才写入快照、密钥和媒体。压缩临时文件也放在该目录内、包内容之外。完成后在同卷用硬链接发布并随暂存目录移除临时名，保留同一文件 ACL，目标已存在则失败，避免替换已有导出。POSIX 维持原发布流程。无新客户端协议、无旧数据迁移。

同一独立审查增加导出临时树和发布的保护时序、已有数据保留与失败清理。以一次性额外继承目录、归档前检查与真实 stdin CLI 导出验证。

## 修复

82e0fff96、a31b40689 与 8f6e4db03 完成上述设计。空归档在暂存树内排他创建，文件自身也禁止继承，写入时只打开已准备好的文件。磁盘满保留 ENOSPC 映射。系统 PowerShell 仅在首次生成密钥或创建导出暂存树时调用一次，路径通过环境传递，密钥不通过命令行或输出传递。Windows 目标卷必须支持私有 ACL，导出还需支持硬链接，失败不回退到宽权限写入。

## 验证

- macOS Node 24.22.1 编译 IM 后运行 selfhost-bootstrap 和 docker-migration-export，8 通过、2 Windows 专项跳过。含真实 stdin CLI 打包、解包、启动、源库保留、故障清理和重启续期。
- Windows 工作流契约 11 通过。Windows 回归任务新增两入口合成目录测试及既有续期与 CLI 测试，保留原 ACL 断言。原 Windows 10 实机复验由委托方执行。
