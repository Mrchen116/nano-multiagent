# bugfix-837 · 审查

## 范围

基线 `676dd9806`，普通与公证打包入口、共享 DMG 构建、背景、工作流、运维说明和本 unit 的 Desktop delta。

## 本机验证

- macOS 26.5.2 arm64，使用原下载包内的 Crewden.app 通过新构建入口生成 DMG。用 Finder 打开，确认左侧 Crewden、右侧 Applications，中间箭头和下方中文说明完整可见。Finder 显示 2 个项目。
- Applications 目标读回为 /Applications。从只读盘用 ditto 复制 Crewden.app 到隔离目录，递归文件比较与原包一致，codesign --verify --deep --strict 通过。
- 本地 DMG 的 SHA-256 为 `395d59f879f09e87b79095f60d1d9fc09cb9592dca0a53bcf6c0e1a05daa57da`。真机截图与 DMG 交付在用户下载目录的 Crewden-bugfix-837 子目录。
- 打包与发行两个单测文件共 9 项通过。Developer ID 公证通道本轮未提交 Apple。
- 本轮只读测试盘已经卸载。用户原挂载的卷保留。

## 收口

独立审查者（change-code-review 与 frontend-experience-review）已核对 `676dd9806..27fc5be8f` 的完整变更、Finder 实拍和 DMG 摘要。普通与公证入口均在应用准备好后构建布局，再按各自流程生成清单。图标等高，箭头方向与目标明确，中文说明完整，Desktop delta 与实现一致。无存活 finding。

hdiutil 验证了映像校验和，受改 Python 文件的 Ruff 检查与格式检查通过。全仓 docs-check 报告一处基线已有的链接错误，位于 bugfix-836 的 service-lifecycle delta，第 24 行。系统 Applications 目录未写入。

用户确认新版外观后归并 Desktop delta、归档并进入 PR 交付。

## 双语文案候选

针对“安装”字样和英文用户的反馈，`9021d1fb9` 调整背景及图标纵向位置。本机重新打开 DMG，确认中英文各一行，Applications 链接、应用签名及映像校验通过。独立审查者复核 `09a96efde..9021d1fb9`、窗口截图和 delta，双语候选无阻塞项。此版采用固定双语背景，未按系统语言切换。产品方案待用户确认。

本地候选名为 Crewden-Desktop-arm64-bilingual.dmg，SHA-256 为 `05b46bce56feb6ee7acf50b3b1f43369c1d07e0ba904a572b971e17fc2d38edc`，截图为 Finder-bilingual.jpg。该候选的验证卷已卸载。

## 最终纯图示版本

用户选定同一 DMG 共用无文字拖拽图示。`f2ec52c57` 更新背景、窗口高度、图标位置和 unit 文档。通过 Finder 打开最终映像，左侧为 Crewden，中央箭头朝向右侧 Applications。两个名称完整可见，窗口只包含这两个可操作项目。独立审查者复核 `c0d33aad5..f2ec52c57` 与 Finder 实拍，视觉和 delta 均通过。

最终本地包在 Crewden-bugfix-837/graphical 下，SHA-256 为 `4b8e8e3bb851abd50d15af9f5f904d48596c512eb86b4f87605ac2835c165b5f`。hdiutil 校验通过，链接目标为 /Applications。隔离拷贝与原发行 app 递归比较一致，签名校验通过。验证卷与临时目录已回收。用户查看最终实拍后回复「可以，merge」。已将最终 delta 归并到 Desktop 规格并归档本 unit。
