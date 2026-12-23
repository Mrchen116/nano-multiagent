# 桌面基准设计

## 调用与边界

沿用 desktop-client 的 Solo 就绪与身份规则。no spec delta，仅测试驱动变化，无产品、模型信息、安装或部署变化，无 UI 录屏。

从 windows-e2e-smoke 抽出 desktop 会话，共用 start/create/chat/history 和 probes 的本地模型、WS。保留 Windows 旧调用与故障演练，安装升级首条仍使用 pong。新增手动 Node CLI 仅接收独立解包的桌面可执行文件、完整包 SHA 和新 JSON 路径。平台差异限环境、随包 Node 布局。白名单环境、临时 HOME/配置/自启动、isolated-root、headless-host，无 dev 参数和外部模型。检查版本目录、随包 Node 和真实 Solo 就绪、bootstrap、刷新用户及在线节点。全新自动注册计入启动，另计模型配置至绑定和角色读取。正常 --stop 等退出再同根重启，复核用户及原五个 binding 字段和历史。

每段三轮顺序，真实 inbox 读随机输入后 send_message。单调时钟从 POST 前至匹配 WS 收帧、独立历史读回、message_sent 所属回合完成观察，各自记录，按 ID、内容和发送者验唯一。首条与连续样本分列。保留原有超时和 SQL。失败记录阶段和已得样本，非零退出，关闭连接、进程、桩并回收自建目录，不输出令牌或原始异常。JSON 记录 OS、硬件、时间、版本、二进制摘要、采样条件。仅同机同条件分组比较，非首窗，无 CI 门限或工作流调整。

## M1

|ID|依赖|并行组|范围|退出|
|---|---|---|---|---|
|M1|无|串行|tests/integration、相关合同与测试说明|[reviewer] 独立检查六轮身份、时序、失败、清理与旧调用。[worker] 合同、真实 Mac CI 解包候选 JSON、失败路径和命令。|

## 审查与 Runbook

独立 change-code-review 合并 product-journey-review 观察手动 CLI，使用本机 CI 51335556564 产物 0e1e2b987 的真实宿主与随包运行时、受控本机模型及真实工具。共享 /private/tmp/nano1137-art 下原始 JSON 与控制台，核对六轮和清理。Windows 由负责人另行实机复测，本次只核对参数布局和回归合同。无新增产品交付载体。

## Changelog

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无浏览器变更 |
| Desktop (macOS) | shared | 共享脚本，实包六轮 |
| Desktop (Windows) | shared | 同脚本，布局合同，实机由负责人安排 |
| iOS | platform-exempt | 无移动端变更 |
| Node (macOS / Windows / Linux) | platform-exempt | 仅观察随包节点，无独立 CLI 变化 |

## Windows 隔离修订

独立代码审查发现 apps/node/src/lifecycle.ts 的 Windows start 进入 DesktopGatewayHost.cs 的 RegisterTaskDefinition，stop 只停任务。即使 isolated-root，任务也会用交互账号环境运行。保持候选原样时，只允许在一次性 Windows Sandbox 内复测，禁止在日常 Windows 直接启动。以 OS 账号 WDAGUtilityAccount 作防误用检查，实际隔离依赖新建的干净沙盒，不能以用户名当安全边界。候选放沙盒本地临时目录，沙盒无个人配置或凭据，报告导出后销毁沙盒，连同其内部计划任务一并丢弃。清理字段只证明运行目录和宿主清理，报告另外注明沙盒回收要求。Mac 不变。

## M1 增量，托管 Windows

另加独立 workflow_dispatch，不接入旧工作流和发布。固定 windows-2022 和 runner.environment 为 github-hosted，CLI 仅额外接受 GitHub Actions 托管环境和本仓指定工作流标记。普通账号拒绝不变。输入只支持审查过的候选 SHA 清单，首项为负责人核准 51335556564 / 17665376568 / 0e1e2b987f486d64128a4706e418cb9b6a1e0653，锁 ZIP SHA256 b744dd5eb6f235df3fa234467687be1e4bc86d08ffd7bcd46d2fc62d5615ea9f。新增样本通过受审清单扩充，不接受输入 URL、脚本、令牌或任意分支。只读权限，下载步骤独享短期令牌，验证 ZIP、内部 manifest 和安装包后在空白 VM 静默安装，复制宿主与 seed 到临时目录，真实随包六轮。仅上传 JSON，VM 销毁清除安装及任务。独立审查核验来源与报告。

默认分支尚未注册新 workflow。按授权在专用临时验证分支仅替换触发器为该分支 push，使用同份步骤与锁定默认 SHA，记录 run 与验证提交，结束精确删除。保持 #929 原 CI 直到完成，避免推送取消。

## M1 R4 取代 R3 的固定快照入口

仅选择本仓正式稳定发行路径。手动工作流限本仓 main/develop，输入 X.Y.Z 和完整小写 SHA，用 Node 调用 gh 固定本仓 releases/tags/vX.Y.Z 及 git/ref/tags，核验正式非草稿、发布和上传主体为官方 Actions bot、tag commit 与 target 及预期一致。只按同一发行的数字资产 ID 获取 manifest.desktop-win32-x64.json 与 Crewden-Desktop-Setup-x64.exe，校验 GitHub 摘要、manifest 的版本、来源、平台、安装包摘要与大小。下载步骤独享短期只读令牌，后续无 token 安装运行。无用户 URL、分支或 PR 产物入口。共享 CLI 和旧候选测量保持不变。

增加正反例与实际官方版本下载校验，沿用 R3 真实托管宿主的六轮证据。核对新旧安装执行段及独立增量审查，手动注册留给默认分支。当前 v2.12.0 的正式清单、标签与发布结构符合该入口。后续同发布协议的稳定版本不改脚本。
