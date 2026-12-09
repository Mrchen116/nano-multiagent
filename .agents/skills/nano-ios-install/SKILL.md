---
name: nano-ios-install
description: 交付 Crewden（原 Nano IM）iPhone 真机包，通过 AltStore 无线安装、更新、恢复过期应用或排查续签失败。
---

# Crewden iOS 交付与无线安装

## 准备 IPA

1. 核实用户指定的 ref。用户说“最新”且未指定发布分支时，核对仓库当前开发基线的远端分支 HEAD，记录实际构建 commit。若已有该 commit 的可用 IPA，直接复用。
2. 按 [iOS 构建说明](../../../src/IM/ios/README.md#设备产物) 在有完整 Xcode 和 iOS SDK 的 Mac 上隔离构建 Release 真机包。Mac mini 可以只负责交付和侧载，Xcode 不必装在 Mini 上。
3. 用 `unzip -tq` 检查 IPA，读 `Payload/NanoIM.app/Info.plist` 核对 `CFBundleDisplayName`、版本、build 和 `NanoIMBuildRevision`。向用户报主屏幕显示名；文件名可以沿用 NanoIM。用代码版本区分文件，例如 `NanoIM-0.2.0-8323e629cfbc.ipa`。iOS 版本号和 build number 可能相同。若包里有 `._*` 或 `__MACOSX`，用 `ditto --norsrc` 从同一 archive 重新打包。
4. 用户要从 Mini 放到 iCloud 时，确认目标主机和 iCloud Drive 路径。把文件放到 Mini 的 iCloud Drive，比较来源和目标 SHA-256，确认上传状态或在另一台设备读回同一文件。用户只要 IPA 时，到交付即结束。

## 无线安装或更新

- iPhone 已与 Mac 配对且能发现 AltServer 时，在 **AltStore Classic → My Apps → ＋** 选新版 IPA。**Refresh All** 续签现有包。升级用新版 IPA。
- iPhone 已出现 `AltStore.OperationError 1200`，且 Mini 的 AltServer 菜单仍能列出目标 iPhone 时，优先走 **Mini → iPhone**。在 Mini 菜单栏按住 **⌥ Option** 点 AltServer 图标，选 **Sideload .ipa… → 目标 iPhone**，打开已核对的 IPA。普通 **Install AltStore…** 会安装 AltStore 自身。远程工具若无法把 Option 传到 Mini，只请用户打开 **Sideload .ipa…** 文件选择器，然后接手。
- 文件选好后，AltServer 桌面流程会要求 Apple ID。请用户在该窗口用原 AltStore 的同一 Apple ID 输入密码，按需完成验证码。AltServer 不保存密码，每次重新发起桌面安装都可能再弹窗。新出现的设备信任由用户处理。若提示撤销证书，先确认影响再继续。
- Mini 菜单也找不到目标 iPhone 时，先核实两端网络、Finder 的 Wi-Fi 同步和配对状态。用户要求无线时，先查已有无线条件。进程在运行、同网段或另一台 Mac 能解析 Bonjour 广播，都只能证明各自的检查结果。

## 遇到「不可用」或安装没反应

- **两个 App 都打不开**：先保留原 App 和数据，查 AltStore 错误记录及签名到期日。免费签名通常有效 7 天；历史续签报错支持过期推断，确切日期要看 provisioning profile。AltStore 自身打不开时，从 Mini 用原 Apple ID 覆盖安装 AltStore。若 iPhone 随后明确提示「不受信任的开发者」，让用户在「设置 → 通用 → VPN 与设备管理」核对自己的开发者身份并确认信任，再验证启动。
- **Apple ID 登录返回 HTTP 503**：记录 AltServer 版本，对照[官方更新记录](https://altstore.io/altserver/sparkle-macos.xml)。实测 1.8.4 报错后，升级到专门修复此问题的 1.8.5，随后登录成功。以当前适用版本和这次登录结果为准。
- **输入密码后没反馈**：先看 Mini 的 AltServer 通知和正在下载的文件。可用 `lsof -p "$(pgrep -x AltServer)" | grep CFNetworkDownload` 比较两次文件大小；仍在增长就等。下载完成后继续查安装通知、目标手机上的版本和启动结果。一次实测中，重复登录启动了两份下载，成功通知比登录晚了几分钟。出现 `NSURLErrorDomain -1005` 时，再按失败 URL 验证 Mini 能否完整下载。
- **手机报 1200**：先看是哪端发起的操作。Mini 菜单列出手机、Mini 无线推送成功、iPhone 镜像连通，都不能证明手机上的 AltStore 能发现 Mini。用另一台 Mac 的 `dns-sd -B _altserver._tcp local.` 检查广播；在手机 AltStore 里读取 App IDs，可在重试安装前先检查发现和认证。若有第二台 Mac，可临时运行同版本 AltServer 做对照。读取恢复后，用各台 Mac 的安装日志确认谁实际处理请求，再关闭临时服务，用日常 Mini 单独复测。仅凭启动第二台后恢复，无法确定此前发现失败的原因。读取认证日志只提取结果或错误码，避免保存含账号和认证令牌的整行。

## 验收

- **安装或升级**：从 iPhone 实际启动 Crewden，在「我的 → 提醒与安装 → 代码版本」核对目标 commit；也可通过已配对设备的应用元数据核对显示名、版本、build 和 `NanoIMBuildRevision`，再用 `xcrun devicectl device process launch --device <设备> <已安装的 bundle ID>` 验证启动。Mini 通知中的 *Installation Succeeded* 要核对应用名，装好 AltStore 后还要单独验 Crewden。
- **长期无线使用**：检查日常 Mini 的 AltServer 登录自启和手机 AltStore 的 Background Refresh。关闭实验用的第二台 AltServer，从手机发起无线续签，核对 Mini 同一时间的完成日志及真机 profile 的到期时间。若用同版本 IPA 重新签名覆盖，也要如实注明。记录新到期时间和时区；iOS 后台自动续签要等后续无人操作时出现新的刷新记录才能确认。

[AltServer 直接侧载](https://faq.altstore.io/release-notes/altserver#direct-ipa-sideloading) · [AltStore 故障排查](https://faq.altstore.io/altstore-classic/troubleshooting-guide)
