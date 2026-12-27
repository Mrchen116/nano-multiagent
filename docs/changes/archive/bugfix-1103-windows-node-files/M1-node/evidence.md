# Windows Node 验证记录

## 样本与对照

基线 c8498c97b。历史 [51091637783](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 与 [51112347408](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408) 的 16 项交集与 1 项新增见 [incident](../incident.md)。路径集合固定为 apps/node/tests 下 installer、agent-home-migration、bootstrap、device-binding、file-transfer、service-path、solo-bridge-models、windows-directory-recovery、desktop-local-admin 的 .test.ts 文件。九文件复验不按失败标题过滤。

Windows 2025 使用 pnpm 11.7.0、Node 24.22.1、冻结锁文件、copy 安装，构建 @nano/node...，再执行 [#882 原生构建命令](https://github.com/Mrchen116/nano-multiagent/blob/5826d2ae5688063a9431d2b1a63aa11e305c584e/tests/integration/windows/build-helpers.ps1)，在 src 与 lib 放置两个宿主。分支临时工作流仅 push 触发。组合输入中 #889 固定 bb8ca5025，未提交其改动。

| 输入 | 原始结果 | 定位 |
|---|---|---|
| [487e9d93d + #889](https://github.com/Mrchen116/nano-multiagent/actions/runs/51120341573/job/157863978548) | 3 文件 13/14 | 附加毫秒日志。stop 在 5090、5093 ms 超时，缺少代理记录。持锁首次握手 2079 ms，第二次 153 ms，绑定 6012 ms，管理长场景 5855 ms。本次未复现三项超时。 |
| [1a4641676 + #889](https://github.com/Mrchen116/nano-multiagent/actions/runs/51121059909/job/157866495204) | 9 文件 35/42，另验发布持锁 1/1 | 组合树 fc700da8d。Git Bash 下打包命令使用带盘符路径，tar 退出 2，六项未进入脚本。补齐可用分区 state 时误写休眠分区，原有禁止启动断言拦截。23940eed7 恢复 dormant，6d9807a44 将打包改为临时目录内相对路径。 |

## 验证要点

- 安装以真实脚本和 tar 验收。Bash 先验证受控 curl、npm 的解析位置，Node 读取本地清单和包。校验三种故障各自的错误、旧文件和未调用 setup。受控 uname 仅提供 Linux 运行时样本和 Darwin 驱动分支，不能证明 Windows 原生安装包或 macOS 真驱动。
- 路径检查读取迁移后的模块字段，保留真实目录探测、去重、链接逃逸和可执行文件拒绝。POSIX 精确 0600，Windows 校验文件可读写及 ACL，受管连接只允许当前用户，本地临时目录额外容许 SYSTEM 和 Administrators。负对照授予 Everyone 读取或 chmod 0604，断言必须拒绝。未覆盖任意共享父目录。
- 代理设置仍经 updateLocalNodeConfig 和 manageGateway，仅替换假进程不具备的 Windows 任务启停接口，实测子进程继承和主动崩溃，父环境恢复、失败码及凭据脱敏。计划任务自身环境不在本用例可证范围。
- [同机对照](https://github.com/Mrchen116/nano-multiagent/actions/runs/51115615257/job/157847269827) 目录恢复 11207、2380 ms；本次两次管理长场景 5855、11160 ms。三项曾达 15 秒的集成场景仅 Windows 用 30 秒外层限时。持锁握手单独限制 15 秒，核对退出码。产品重试和超时、全局测试配置未变。真实占用、恢复次数、仅一次提交、旧数据保留及删除排他检查均需通过。未证明历史负载下的唯一超时原因或长期发生率。

## 本地验证

macOS、相同 Node 与 pnpm，离线共享 store，968 个包全部复用。pnpm exec vitest run --maxWorkers=1 --reporter=verbose 加上述九文件，6d9807a44 共 41 通过，既有 Windows 专属测试 1 项不适用。单独以 NodeNext 和 strict 对九文件做 tsc --noEmit，发现并修复可用分区缺失状态及误加的重复字段后通过。生成契约检查通过。inventory 首次仅构建 Node，缺 IM 和轨迹 UI 三个导出，补构建两个包后通过，54 项具体 IM 请求全部挂载。运行时依赖和测试命名、大小契约以 origin/develop 为基线 18/18。

## Windows 复验

[6d9807a44 定向原始日志](https://github.com/Mrchen116/nano-multiagent/actions/runs/51121781481/job/157869025768) 和[已撤下的执行命令](https://github.com/Mrchen116/nano-multiagent/blob/6d9807a44b413e30b146e6ee21792b650e483b5c/.github/workflows/w1103.yml)。

1. 本分支单独运行代理回滚 1/1，1863 ms。
2. 在该版本构建产物上，仅叠加 #889 的 tests/cli-fixture.ts 和 apps/node/tests/desktop-local-admin.test.ts 差异。组合树 64dd2e5c0b50bd1af7d52f4393199ff930a0206f。整组 9 文件 42/42，无跳过。按样本列表顺序分母为 7、2、3、2、3、7、6、1、11，覆盖原失败 17 项和权限负对照。绑定 6103 ms，目录恢复 2641 ms，管理长场景 6383 ms。后者依赖 #889 的 CLI 和自启夹具，单独合入本单不能覆盖这部分。
3. 共享持锁辅助的 desktop-update-publication 额外定向 1/1，通过。两次定向标题过滤没有计入整组分母。

未运行 Windows 六片、原生安装发布或生产验收。没有修改现有 CI。
