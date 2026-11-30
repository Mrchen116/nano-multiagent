# bugfix-837 · 审查

## 范围

基线 `676dd9806`，普通与公证打包入口、共享 DMG 构建、背景、工作流、运维说明和本 unit 的 Desktop delta。

## 本机验证

- macOS 26.5.2 arm64，使用原下载包内的 Crewden.app 通过新构建入口生成 DMG。用 Finder 打开，确认任意顺序变为左侧 Crewden、右侧 Applications，中间箭头和下方中文说明完整可见。Finder 显示 2 个项目。
- Applications 目标读回为 /Applications。从只读盘用 ditto 复制 Crewden.app 到隔离目录，递归文件比较与原包一致，codesign --verify --deep --strict 通过。
- 本地 DMG 的 SHA-256 为 `395d59f879f09e87b79095f60d1d9fc09cb9592dca0a53bcf6c0e1a05daa57da`。真机截图与 DMG 交付在用户下载目录的 Crewden-bugfix-837 子目录。
- 打包与发行两个单测文件共 9 项通过。Developer ID 公证通道本轮未提交 Apple。
- 本轮只读测试盘已经卸载。用户原挂载的卷保留。

## 收口

独立审查与用户对新窗口的确认待记录。
