# bugfix-837 · 实现后记录

基线为 `676dd9806`。本记录基于快修完成后的打包代码和实际 Finder 验证整理。

普通构建由 `scripts/package-macos-desktop.py` 完成应用与种子归档，并签好 app；公证构建由 `packaging/desktop/macos/distribution.py sign` 完成原生签名与 app 装订。二者把准备好的应用交给同目录的 `build-dmg.py`。脚本通过 dmgbuild 将原生 app、真实 /Applications 链接、双分辨率背景及 Finder 图标位置写入压缩只读映像。背景只绘制向右的箭头。两侧图标和名称由 Finder 展示，拖动与复制也由 Finder 处理。

构建任务固定安装 requirements.txt 中的打包依赖，生成布局无需打开 Finder。普通构建在生成镜像后更新清单，公证构建继续签名、装订最终镜像再更新清单。子进程失败会中断打包。回退此次打包改动后重新构建，可恢复原磁盘布局。

验证包复用了用户本次下载的发行版 Crewden.app，以便只比较 DMG 窗口。独立审查范围为两条打包路径、CI 安装依赖、安装目标和真机窗口表现。证据见 [review.md](review.md)。体验增量见 [Desktop delta](specs/im/desktop-client.md)，已归并到 [Desktop current spec](../../../specs/im/desktop-client.md)。
