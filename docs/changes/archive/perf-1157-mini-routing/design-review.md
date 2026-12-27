# Design review

## Round 1

- reviewer 为独立审查者 /root/design_review，target 为 5bfd56ac5（基线 3b1dc2538）
- review_mode 为 full，mode_reason 为 Gate 2 首审，覆盖完整 unit
- started_at 2026-12-25T01:10:58+09:00，completed_at 2026-12-25T01:11:51+09:00，duration 53s

### Verdict

- Verdict **Issues Found**，1 CRITICAL / 1 WARNING

### Coverage 与证据

- 已读 motivation、design、deployment-prompt 和 M1～M4 空骨架。首文档区分 59 次首轮与 40 个已合入 PR 的补跑样本，七天验收和执行前回放分开。保留不排队的 Linux、Windows 和候选任务在云端，先观察 26 再启桌面，Archive 独占，符合 B 与无 VM 限定。未核验生产或重算真实指标。
- 核对 ci.yml 的 changes → scripts/ci_change_scope.py、ios-mini → ios-test、ios-archive、desktop-contracts，尤其 419–518 的平台条件和两组 ignored。desktop-candidate.yml 的 15 构建不能代替该契约。node-release.yml 的 source → desktop、可选 sign-macos → verify-macos、publish 有两种签发分支，M2 的固定 SHA 15 契约须在两者发布前成功。io.nano.daily-ci.plist 确认当地 03:17 派发 develop，docs/development/testing.md 第 76 行说明默认分支安装要求。每日双版本、漏跑回退与敏感 PR 增跑 15 覆盖约定的兼容性风险。
- 复用 controller.py 的 trusted / matches / current 与 GitHub 最终裁决合理。worker.py、worker.sb、run.sh 当前共用内盘工作根且禁止外卷，M1 独立账户和专用卷权限、M3 串行准入分工合理。M1～3 可分文件并行，M4 负责真实组合和回放，但两处共享协议决定须在并行实施前收口，见下文。
- 部署提示限定已合入版本、另行授权、备份及排空、外盘增量变更、已有状态检查、恢复与七天自然任务观察。隔离验收和生产只读核对分离，接线不足禁开双槽。无客户端、模型行为或安装包内容变化，既有候选及发布载体验收保留。开发与运维文档为正确归属，无产品 delta、原型或录屏需求。此次仅审设计，未执行部署或产品验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-C1 CRITICAL**　design「接口与数据流」3、4 及 M1/M3。生产预算由受信侧读取，双槽失去关键监测须全部撤出，但没有明确谁在受信控制器停止运行或阻塞时执行这一决定。现状 controller.py 的 execute 负责健康检查并写 stop，worker.py 的 monitor 只看请求内容、停止文件与本地资源。控制器消失而请求文件留存时，即使预算早已过期，两个构建仍可持续执行。GitHub 超时判红不能保护生产。请明确受信监测存活的判据、最长失联时限及独立执行撤出的责任方，约定恢复接单前核对残留进程。隔离验证双跑中冻结控制器且保留请求，确认按期撤出、未确认结果不转绿。可复用已有心跳设计。
- **R1-W1 WARNING**　design「接口与数据流」3、4 及 M2/M3。ci.yml 第 297–321 行现有 busy 会把等待放宽到 240 秒，controller.py 的 poll 在候补到期时直接清除 pending。沿用此组合，桌面默认 60 秒只限制本地候补，云端仍可能到 240 秒才开始排队。请约定候补正常到期如何及时结束 GitHub 等待、何时禁止迟到领取，以及 240 秒上限的适用情形。回放计入 GitHub 实际转云时间，验证 60 秒到期、延长后到期和已 claimed 三种结果。

### Recommendations

无额外建议。

### Author Resolutions
- R1-C1 accepted。现有 worker 只看 stop 无法识别冻结。设计末尾明确独立 Worker 租约、超时、撤出及残留验收。
- R1-W1 accepted。旧 busy 只有一种窗口。设计末尾明确带窗口的回执、过期转云及禁止迟领。

## Round 2

- reviewer 为独立审查者 /root/design_review，target 为 4582f3324
- review_mode 为 delta，mode_reason 为新增跨模块协议明确了 M1～M3 的通信、终止和重启条件，影响范围超过文字消歧，需求和里程碑不变
- started_at 2026-12-25T01:12:48+09:00，completed_at 2026-12-25T01:13:06+09:00，duration 18s

### Verdict

- Verdict **Approved**，0 CRITICAL / 0 WARNING

### Coverage 与证据

对照 5bfd56ac5..4582f3324，设计只新增第 50～52 行。M1/M3 以任务目录隔离 request 和 lease，控制器持有续租写权限，独立 Worker 判断失效。M2/M3 通过任务名、PR、merge SHA 和检查布尔值关联工作，回执 context 再区分 run、attempt 和任务，保留原 iOS context。三类 Worker 同步升级且排空后切换，与 deployment-prompt 的备份和回退顺序相容。M4 的隔离演练与回放增加冻结、残留与真实转云开销。retained_from: Round 1，首文档、平台范围、夜间与发布、产品 delta、审查能力和部署授权均未改动。

### 历史问题闭环

- **R1-C1**　Author Resolution accepted，**closed**。对应 worker.py 的 monitor 原本仅凭请求与 stop 判断撤销，新增协议规定受信监护每 5 秒按健康和适用预算续租，失效或超过 15 秒由 Worker 独立撤出，最后续租后 20 秒内发终止信号。保留请求也不能绕过冻结保护。未确认中断判失败，清除残留、撤销旧请求并获得新鲜 ready 后方可恢复。
- **R1-W1**　Author Resolution accepted，**closed**。对应 ci.yml 旧 busy 一律放宽至 240 秒，新桌面协议以 job started_at 固定 60～220 秒窗口，禁止后延和到期领取，到期主动通知转云。GitHub 独立计时，默认窗口含查询余量最多 80 秒，最长 240 秒。临界状态不明阻断，已领取必须等最终结果。回放包含轮询开销。

### Issues

无新增问题。以上为设计裁决，冻结演练及真实等待时间仍须在实施阶段验证。

### Recommendations

无。

### Author Resolutions
R2 无未决问题，接受复审结论。
