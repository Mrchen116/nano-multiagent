# bugfix-837 · macOS 磁盘映像拖拽安装引导

## 原始报告

用户打开 Mac DMG 后看到大片空白，Applications 在左、Crewden 在右。「对啊，得有一个这种简单的UI。开一个unit，快修模式做一个」。

## 复现与根因

已挂载的原发行盘根目录只有 Crewden.app 和指向 /Applications 的链接。普通与公证打包入口都直接通过 hdiutil 从目录生成映像，未指定 Finder 窗口或图标位置。[桌面原始设计](../archive/feat-790-desktop-client/spec.md) 要求图形化安装并保留完整的种子运行环境。

## 修复与验收

打开 DMG 即看到紧凑的 Finder 窗口，左边为可拖动的 Crewden，右边为真实的 Applications 入口。两个图标之间的向右箭头标明拖拽方向。用户选定纯图示方案，所有语言共用同一安装窗口。两种打包路径使用同一布局。通过重挂载真实磁盘映像、观察 Finder 并检查复制后的应用签名验证。用户看过新版后再确认体验。

实现见 [设计记录](design.md)，验证及独立审查见 [审查记录](review.md)。
