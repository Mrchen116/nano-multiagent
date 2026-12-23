# bugfix-1125 Windows 更新失败恢复

## 原始报告
> 热更新已发布未写 .ready 时中断，local_node.rs:1103/1228 同 SHA 残缺目录会让新 stage 被删除却继续写 active/seed-current 并报成功，导致启动失败循环。
> 已持锁时 state 未写只发一次 shutdown
> Setup 启动输出 started 就丢 Child，task_lock 随即释放且状态仍 installer_ready；失败 exit 4 永远丢失，旧宿主尚在可重复启动。

## 现象与复现、根因和范围
3823f183c 上交接的 Rust 分支实验（host-results.txt）显示预存目录时 publication=Ok ready=false node=false；延迟 350ms 写状态时 calls=1 ack=false，30 秒超时。updater.rs 先移动后验收，local_node.rs 把存在当作就绪；lib.rs 只轮询锁，未重读状态，HTTP 失败也算已发出。PowerShell 启动确认后仍等待 Setup，但宿主未消费最终退出码。三个路径都缺少中间状态回归。影响 Windows 安装和更新，未证实数据丢失。

## 修复方向和验收
### Requirement: 只启用完整版本
#### Scenario: 重装同一版本
- WHEN 热更新中断后安装同 SHA
- THEN 安全恢复受管残留或明确失败，失败不推进指针，保留旧数据和有效版本。
### Requirement: 平滑停止
#### Scenario: 启动中覆盖
- WHEN 已持锁但状态晚到
- THEN 在原时限内重试至确认，按锁释放收尾，不能强杀。
### Requirement: 安装失败可重试
#### Scenario: 安装器延迟失败
- WHEN 旧宿主仍在且 Setup 返回 4
- THEN 运行中防重复，失败可见且能重新校验后重试，不阻塞停止。

## 实机补证
> Win10 实机在 409d87fdd 原生 GUI 隔离根预建同 manifest SHA 空版本目录，38.37s 见 seed_ready=true、status ready=false、Solo startup error，退出后 .ready 与 node.exe 均缺失，不能进 Solo；正常新根可进。

委托方提供 ZIP SHA256 C757425FF73EC81DAA20797068D4FFD9C411E36B159F98A8178C5F2A5DE51472，待其复验。
