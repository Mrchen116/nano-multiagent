# bugfix-1095 Windows 后端发布与更新测试误用外部命令

## Relations

- Related: chore-1090 的 [Windows 六片运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783)

## 原始报告

用户要求“注意不要削弱CI的保障”。交接范围为“Windows 全量后端中发布、下载、更新命令替身失效的 12 个失败”，同时要求“生产系统可信 curl、匿名与校验、回滚和进程边界一律保留”。

## 现象与复现

Windows 2025、Node 24.22.1、pnpm 11.7.0，ba55d3c04 已编译两个宿主。第 4 片 job 157762927021 的 node-release 9 项遇到真实 Git 或缺少上传结果，update-process 2 项只得到 failed。第 6 片 job 157762927076 的 node-updater 1 项系统 curl.exe 收到 404。复用原日志，禁止未隔离重放旧下载和发布。

## 影响范围

CI 跑到了外部下载，无法保证只消费合成包。没有证据显示已对外发布或改动用户数据。仅修这三个测试，不涉及另外 264 项、生产更新器、发布配置、其他分支或线上服务。

## 根因分析（RCA）

无扩展名脚本、chmod 和冒号 PATH 依赖 POSIX。update-worker.ts 还优先使用 Windows 系统 curl，覆盖 PATH 不能拦截。进程测试把 Unix tgz 当作 Windows 目标，源码的平台检查先于下载，Windows 还需要安装布局、prepare、真实宿主及控制管道。需分别解决。

## 修复方向

在测试拥有的子进程中明确路由外部命令。用匹配宿主的平台包和真实进程完成切换与回滚。

### Requirement: 回归测试只使用本地合成发布材料

#### Scenario: 合法和失败发布
- **WHEN** 运行发布或下载测试
- **THEN** 保持固定 HTTPS 与匿名参数、源码和字节校验。仅合法包可在临时目录完成发布模拟，失败不覆盖清单。替身缺失或请求不符直接失败。

### Requirement: 能观测真实更新进程的成功及恢复

#### Scenario: 切换成功或目标启动失败
- **WHEN** 独立 worker 为运行中的测试节点切换版本
- **THEN** 旧进程退出，成功时新进程注册目标版本，启动失败时回滚并以新进程恢复旧版本。任何结果均清理隔离现场。
