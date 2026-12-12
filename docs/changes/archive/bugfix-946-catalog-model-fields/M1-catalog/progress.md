# M1 进度

原 Web 候选 689a98c4a 未通过独立代码审查，记录于 incident.md。后续修正基于 Full 设计与 R2。

## 实施与证据

- 初版 689a98c4a 在单目录的手填用例修复了旧默认值串用。独立审查发现临时目录前缀覆盖用户输入、同 ID 主动点选不恢复默认值、iOS 原生未同步。两个 Web 反例在该候选实际失败，Swift 编码和原生界面复现第三项。
- 65ff435f0 区分输入和选定，持续输入从行的初始状态计算，修改其他字段或主动选择替换行。b0eeba85b 让原生手填只判定一次旧目录归属，菜单重选沿用整行恢复和原 editorID。合同只约束编辑器，未修改 setup、节点保存、权限或真实厂商。
- 4e381ea1c 集成 87b23db1b。Web 的 tsc -b、vite build 和 vitest run --maxWorkers=1 models-page.test onboarding-page.test agent-directory-presence.test 通过（51 例）。先前高负载时不同用例有加载或 5 秒超时，没有调高超时。内存删除目录转换的 display_name 或手填转换的 max_tokens，均得到 TS2741。模拟器 ModelServiceContractsTests 8 例通过。
- 受控目录、真实 IM 转发和 Chromium 实测：初始模型切换到 text-mini 仅传 id。两项目录经过 text-mini 到 text-mini-private 后保留 Team model、64000、4096、text。iPhone 17 Pro 模拟器 iOS 26.4 操作实际输入框、目录重选和提交。旧版附带四项 Vision Pro 元数据，修后只传新 ID。没有操作真实厂商和生产配置。
- 横向扫描复跑（同一 TypeScript AST 规则）检查 773 个文件，539 个可获取上下文的组装点。目录四处已收敛，剩余 16 处与 incident 的其余各行一一对应，未新增同名缺字段候选。没有将该启发式转为全仓拦截，因其误报合法裁剪，也无法证明动态字段完整性。
