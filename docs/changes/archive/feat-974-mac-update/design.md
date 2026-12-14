# Mac 客户端更新
复用 updater.rs 已有受信发行源、已校验缓存、installer_ready 与 open-installer 命令（托盘共用）。Mac shell 协议 5→6，同步打包、契约与测试，避免旧宿主热载承诺新动作的 UI。仅改现有按钮和说明，无新布局。
## M1
原生命令在阻塞线程复核 SHA，限制当前可写 Crewden.app，hdiutil 只读挂载至私有目录，ditto 复制至同级临时目录并卸载。检查应用身份、目标版本、可执行文件及签名完整性，保留系统隔离属性，不提权。准备期间串行化，同源同目标复核后交由独立进程等待正常退出（沿用 shutdown_tx 保存历史），再以 macOS renamex_np SWAP 原子交换并用 open 重开。启动命令失败交换回退，旧应用重开。open 接受后不承诺检测未来崩溃。
以安装包摘要标记失败，准备失败或重启回退后同包展示手动安装，点击复用原校验打开。校验错误照旧走失败重试。成功清理暂存。托盘、胶囊、紧凑入口、电脑卡共用相同语义。
| ID |依赖|并行组|范围|退出标准|
|---|---|---|---|---|
|M1|无|单组|apps/desktop、前端更新组件、协议与打包测试|[reviewer] 完整更新自动重开或失败转手动，热更新保留 [worker] Rust、前端、打包测试及隔离 DMG 实测|
## 本次审查安排
|编组|能力|问题与证据|
|---|---|---|
|交付|change-code-review、product-journey-review|审查 diff、协议及真实 Mac 隔离应用替换、重开与失败恢复记录|
## Runbook
构建临时 Crewden.app 与真实 DMG，用隔离目录和本机测试进程触发正式更新实现，核对退出顺序、新版启动标志、旧版保留与回退。前端组件测试覆盖中英文按钮和手动指引。记录 macOS 更新操作（无旧版对照），不改生产应用或数据。

手动模式沿用 installer_ready + error_code=installer_launch_failed（failed 阶段仍为原重试），从当前 installer.sha256 对应的本地失败标记恢复，换包不继承。所有 Web 入口按同一组合显示手动动作，托盘失败导向电脑页。测试同包重启和不同包。
真实旅程使用隔离打包 Crewden.app（--isolated-root 跨重启保留）和本机受信发布源，录制 Mac 客户端原窗口点击升级至目标版本重开，核对登录、工作区、设置，对照自动替换失败手动入口及指引。测试进程仅补充恢复边界。

## Windows 扩围（同一 M1）
Windows shell 6→7，保留现有 PowerShell 同用户重开助手和 Inno PrepareToInstall 停机检查。仅客户端内启动增加 /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NORESTARTAPPLICATIONS，Setup 返回 0 才重开，官网向导不变。双平台共用「立即更新并重启」。Windows 用原生 helper 测试核对静默参数、取消/失败及成功，复用 Windows candidate 上 installer-lifecycle.ps1 的真实 Inno 安装保态检查；本机 Mac 无 Windows 时单列未验，不能用本机结果声称 Windows 真机通过。

Windows 实机 Runbook：独立 Windows 用户安装旧候选（含本次实现），受信隔离 IM 提供更高宿主协议的真实 Inno 包，在已登录窗口记录版本、设置与工作区标记。录制桌面窗口从用户点击「立即更新并重启」至无需确认自动退出、安装和新版界面恢复，核验上述状态及系统未重启；另以占用更新任务触发拒绝，核查未启动新版。原 lifecycle 脚本仅为补充。无可用 Windows 现场则保留该项为未验、unit active，不宣称完成平台验收。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| Web | shared | 前端更新组件仅在桌面宿主环境呈现。用更新入口组件测试核对按钮、安装状态与回退提示。 |
| Desktop (macOS) | native-sync | 宿主协议升至 6。用隔离客户端及真实 DMG 验证原位替换、自动重开、权限不足时手动安装，用 Rust 测试核对错版、签名和回退。 |
| Desktop (Windows) | native-sync | 宿主协议升至 7。用 Windows 原生测试核对静默参数与退出码，候选包测试核对覆盖安装。真实界面操作仍待 Windows 实机验证。 |
| iOS | platform-exempt | 移动端没有桌面宿主或桌面安装包入口，本次不改变移动端消费的 IM 接口、事件或升级方式。 |
| Node (macOS / Windows / Linux) | shared | 复用 product-contracts 桌面发行协议常量，Node 更新器测试覆盖两种桌面协议。Linux 独立 Node 更新方式不变。 |
