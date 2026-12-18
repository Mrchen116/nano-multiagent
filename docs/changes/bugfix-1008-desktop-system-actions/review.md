# bugfix-1008 桌面系统操作与原生验收

## 范围与版本

- executed_base: 9ec08526f
- validated_at: 0f757c29c
- effective_base: 9ec08526f
- effective_through: 0f757c29c
- 整体结论为 Approved，限[设计](design.md)约定的可用验收范围。按委托逐项报告缺口。两端均使用共享前端及受限宿主接口，未将 Windows 程序的编译或候选包测试计为交互验收。
- 独立审查者 review1008 首轮覆盖 61f94d669 至 18950884c，第二轮复核 18950884c 至 d477ba437 及实际客户端产物。上轮下载体验结论已撤销，其他项目按原版本保留证据。新基线合入 #794 的私聊等待状态，保留窗口聚焦时对思考中消息的刷新和本单的草稿、附件行为，索引冲突按双方条款合并。

## 前版审查结果（至 d477ba437）

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| 权限、文件完整性、复制和草稿竞争、原生证据检查 | change-code-review，review1008 独立 full 和 delta | pass | 抽查受限操作、下载来源、重名落盘、原生回执及身份隔离。原生检查能拒绝缺少记录的本单改动；粘贴通过显式申报纳入 |
| 草稿、下载、邮箱、文件粘贴、复制 | product-journey-review，review1008 独立核对原始产物 | pass | 限表中实测范围。独立读取同版 .app 签名、种子提交、两账号收件日志、隔离文件与数据库。接收方内容和原件相符，无额外发送。七个复制入口有系统剪贴板变化记录 |
| 确认后果、下载进度和恢复、邮箱可点击性 | frontend-experience-review，review1008 独立观察 | pass | 核对 Mac 原生连续录像和画面。确认框保留目标及后果，取消与主按钮可区分，保存路径明确，Finder 选中和文本编辑器打开同一文件。未外推到无交互环境的平台 |
| 共享会话与桌面条款 | change-code-review，review1008 独立校对 | aligned | conversations-messages 与 desktop-client 两份增量在复验中均与实际行为一致 |

## Findings 与关闭

首轮有两项 P2 且专项证据未齐，整体未放行。复验时按用户明确允许记录无法实测端的缺口处理。没有将缺口改报为已实测。

- R1-1，附件 Markdown 预览的邮箱沿用裸链接。d477ba437 接入与聊天相同的受限邮件操作。渲染测试由红转绿，独立观察预览链接及系统邮件应用前置。
- R1-2，允许上传的非便携文件名在保存时被拒。d477ba437 在提交给宿主前转换为安全名字，宿主仍拒绝越界路径。Q&A?.md 从预览和卡片分别保存为 Q&A_.md 和 Q&A_ (1).md，独立核对字节和隔离标记。CON.txt 与 .gitignore 有定向回归。
- 自测还发现两字邮箱被转发工具栏遮挡，18950884c 调整邮件气泡上方的工具栏，实测可唤起 Mail。文件验收首版脚本对 ArrayBuffer 计算摘要失败，38b1e9a5d 修正后从空环境复测成功。

## 下载体验修订

- 6b5d6bcda 的模态框阻塞其他操作，来源卸载还会取消下载。17900b4e1 的窗口提示在另一聊天显示，无法回到原消息再次打开。用户否决这两种设计。R7 以原卡片与跨重启记录为准。
- 新测试先复现了旧版的额外对话框、缺少重启恢复及重新下载取消后旧入口丢失。5c637127d 切换到宿主记录和附件内操作，00b408e5f 解决错误说明挤占文件名及重下取消时丢失旧入口。授权边界与处理过程见设计末节。
- Mac 下载延迟时先传 8 字节。返回 201 的聊天消息在剩余传输完成之前。重启退出旧进程后用同一测试目录启动，重开同一聊天恢复下载状态，直到主动预览才再次请求文件内容。切账号时同一附件显示下载入口，切回恢复本地文件。恢复记录失败与文件未写入分别提示。原始文件和版本见下表。
- 00b408e5f 的独立复审提出两处 P2。预览和视频缺少慢速比例，补两条红测并在 0f757c29c 共享进度、原生慢传输复核。账号清理的既有契约同步明确保留下载及分区记录，换号立即撤下旧入口。
- review1008 独立复核 00b408e5f 至 0f757c29c，change-code-review 与 corrected-delta 已通过，无新增发现。frontend-experience-review 与 product-journey-review 核对原生预览 8/61 字节显示 13%，视频播放中 32000/455935 字节显示 7%，原位完成及重启、账号切换、记录恢复和文件摘要均与设计一致。未知长度用组件回归，Windows 客户端未作交互通过裁决。

## 桌面原生验收

桌面操作范围：文件粘贴、文件保存、剪贴板、系统确认、外链与协议、右键、视频播放

以下证据相对本机 `~/.cache/nano-evidence/journeys/bugfix-1008-desktop-system-actions/`，用于本轮交付核查。受审应用来自同版宿主和前端种子，使用隔离测试目录。测试版本号不代表已发布。0f757c29c 的文件均在 controls-wqAAnC/ 子目录，其他证据保留原版号。

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 文件粘贴 | macOS WKWebView | 缺口 | d477ba437 | Finder 复制 PDF、DOCX，在主区与话题分别 Cmd+V 后发送，另粘贴文字、系统截图和只读区域 | 接收方各读到 1 份，10307 和 3505 字节，摘要一致。各输入框保留纯文本、各贴入一张截图。只读无输入框且文件与消息数不变 | final-paste.log、final-main.png、final-thread.png、final-screenshot.png、final-readonly.log。证据属于下载修订前的候选，本轮未在新包重复该项 |
| 文件粘贴 | Windows WebView2 | 缺口 | — | — | — | 没有交互式 Windows 资源管理器，Ctrl+V 到主区及话题、截图、纯文本和只读场景未实测 |
| 文件保存 | macOS WKWebView | 实测 | 0f757c29c | 卡片慢下载时发消息、切换聊天和输入草稿，关闭预览或保留预览至完成。退出后重启，换号后切回。另测原视频、同名文件、移走、取消、断流、目录和索引不可写 | 原位进度，输入不受阻，返回原卡片已下载。重启后点击在文本编辑器打开，Finder 定位同一文件。换号不显示旧记录。断流或落盘失败未留下文件。索引失败保留本次打开能力。重下取消后仍定位原副本。视频与同名副本摘要一致 | inline-chat.mp4、preview-progress.png、new.log、messages.txt、reopen.mp4、restarts.log、open.log、reveal.log、other-account.png、returned.png、moved.png、pending-after-preview.png、after-preview.png、stay-preview.png、preview-reveal.log、cancelled.png、interrupt.png、write.png、failure-files.log、index-failure.png、index-reveal.log、cancel-again.png、again-reveal.log、files.log |
| 文件保存 | Windows WebView2 | 缺口 | — | — | — | 无 Windows 交互桌面，三处保存结果、系统定位、打开及故障恢复未实测 |
| 右键 | macOS WKWebView | 实测 | 0f757c29c | 重启后右键已下载卡片，选择预览，另一次选择重新下载后取消 | 显示打开、预览、定位和重新下载，打开原文预览，取消重下后仍可定位到已保存文件 | menu.png、reopen.mp4、cancel-again.png、again-reveal.log |
| 右键 | Windows WebView2 | 缺口 | — | — | — | 无交互式 Windows 会话，未实测文件菜单 |
| 视频播放 | macOS WKWebView | 实测 | 0f757c29c | 从消息播放，进入放大播放，点击下载原视频，返回消息 | 播放中完成保存，播放器及消息内显示已下载和打开、定位操作，文件摘要一致 | playing.png、video-progress.png、video.png、inline-video.png、files.log |
| 视频播放 | Windows WebView2 | 缺口 | — | — | — | 无交互式 Windows 会话，未实测播放中下载原视频 |
| 剪贴板 | macOS WKWebView | 缺口 | 18950884c | Solo 隔离实例使用受控共享地址，点击地址、配对链接、配对码、CLI、桌面链接、邀请和导出命令复制 | 七次系统剪贴板计数递增，类型或长度及页面成功回执已核对 | clipboard.txt。未开放真实网络、未在原生窗口强制拒绝系统剪贴板。拒绝和缺失使用组件测试 |
| 剪贴板 | Windows WebView2 | 缺口 | — | — | — | Windows 实际七个入口和拒绝回退缺少交互式客户端 |
| 系统确认 | macOS WKWebView | 缺口 | d477ba437 | 以受控交互卡片采用草稿，已有文字和待发 DOCX，先取消再明确替换 | 取消保留原件，替换后只有建议文字，服务端消息数保持 9。另在 PA 欢迎页按 Esc 后确认一次，PA 消息数为 0 | final-confirm.mp4、final-draft-count.txt、final-pa.mp4。证据属于下载修订前的候选，本轮未在新包重复该项 |
| 系统确认 | Windows WebView2 | 缺口 | — | — | — | Windows 交互卡片与 PA 小任务确认和取消未实测 |
| 外链与协议 | macOS WKWebView | 缺口 | d477ba437 | 直接点击附件预览内邮箱链接，前版另点聊天中两字邮箱链接 | 工具栏已避开，系统 Mail 前置，未发送邮件 | final-mail.log、final-markdown.png、mail-hover.png、mail-verified.log。未读取邮件应用内的收件人字段，未在系统卸载默认处理器，唤起拒绝与复制回退使用定向测试 |
| 外链与协议 | Windows WebView2 | 缺口 | — | — | — | 未在 Windows 交互桌面观察默认邮件应用及失败回退 |

## 流程收口

- 开放问题：无
- 本次 Rust 常规 93 项和另跑的 3 项通过，Windows GNU 目标含测试的类型检查通过。前端 211 个文件 2093 项，首轮 Solo 设置页测试超时（2092 通过），原参数单独复跑该文件 3 项通过。原版验证覆盖前端 211 个文件 2074 项，新增四个回归修前失败、修后定向 34 项全部通过。桌面 Rust 92 项常规和 3 项单独执行的测试通过，Windows 目标仅做交叉检查。Python 367 项和另跑的 21 项契约检查、Ruff、类型和跨边界清单通过。上述套件存在覆盖重叠，不累加。
- 主窗口验收使用本地签名测试应用，版本号为测试占位。测试团队无真实模型，PA、交互卡片和只读会话以受控数据建立，下载故障经隔离的回环服务制造，Solo 共享地址使用本地测试提供器，未发布真实服务。模板有实时同步重试提示，另以收件与落盘校验结果。
- 交付附原生前后对照与最终版本关键录像。选择的操作、保留证据和未验证分支见上表。签名与打包路径已独立核查。
- 隔离客户端、IM、转发服务及临时文件均已回收，核实进程退出和端口释放。恢复剪贴板，未替换正式应用或操作生产数据。
