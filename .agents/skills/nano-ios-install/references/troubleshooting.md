# Crewden 无线安装排障

## 遇到「不可用」或安装没反应

- **两个 App 都打不开**：先保留原 App 和数据，查 AltStore 错误记录及签名到期日。免费签名通常有效 7 天；历史续签报错支持过期推断，确切日期要看 provisioning profile。AltStore 自身打不开时，从 Mini 用原 Apple ID 覆盖安装 AltStore。若 iPhone 随后明确提示「不受信任的开发者」，让用户在「设置 → 通用 → VPN 与设备管理」核对自己的开发者身份并确认信任，再验证启动。
- **Apple ID 登录返回 HTTP 503**：记录 AltServer 版本，对照[官方更新记录](https://altstore.io/altserver/sparkle-macos.xml)。实测 1.8.4 报错后，升级到专门修复此问题的 1.8.5，随后登录成功。以当前适用版本和这次登录结果为准。
- **输入密码后没反馈**：先看 Mini 的 AltServer 通知和正在下载的文件。可用 `lsof -p "$(pgrep -x AltServer)" | grep CFNetworkDownload` 比较两次文件大小；仍在增长就等。下载完成后继续查安装通知、目标手机上的版本和启动结果。一次实测中，重复登录启动了两份下载，成功通知比登录晚了几分钟。出现 `NSURLErrorDomain -1005` 时，再按失败 URL 验证 Mini 能否完整下载。
- **手机报 1200**：先看是哪端发起的操作。Mini 菜单列出手机、Mini 无线推送成功、iPhone 镜像连通，都不能证明手机上的 AltStore 能发现 Mini。用另一台 Mac 的 `dns-sd -B _altserver._tcp local.` 检查广播；在手机 AltStore 里读取 App IDs，可在重试安装前先检查发现和认证。若有第二台 Mac，可临时运行同版本 AltServer 做对照。读取恢复后，用各台 Mac 的安装日志确认谁实际处理请求，再关闭临时服务，用日常 Mini 单独复测。仅凭启动第二台后恢复，无法确定此前发现失败的原因。读取认证日志只提取结果或错误码，避免保存含账号和认证令牌的整行。
