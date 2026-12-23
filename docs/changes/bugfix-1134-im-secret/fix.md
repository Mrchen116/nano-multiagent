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
