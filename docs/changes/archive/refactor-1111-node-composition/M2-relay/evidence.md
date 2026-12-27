# M2 连接与入站

- 在已构建的 M1 上拆分注册、重试与入站。真实 Relay 仍由进程入口启动，连接回调读取当前入站服务。轨迹、WorkSync 和 progress 共享本次注册，分别遵守自己的路由与生存期。
- 新增 relay-session.test.ts 通过可控传输回调停住第一轮注册，让新注册完成后再释放旧轮。另观测 WorkSync 首次读取账本、进度、撤权与更新中的权限答复。原实现 4/4。临时去掉 registration 身份比较并在普通断线清空 workAvailable，2 项如期失败。前者多报一次 connected，后者非 LAN 没有读取账本。还原后跑完整 M2 组合。
- Runbook 第二组加新增文件及两项真实入口测试，单 worker 14 文件 94 项通过。含实际 IM 与 Node、按目标并发恢复、HTTP 403 分类与待删排序、轨迹与 LAN、Channels 断线诊断。回调测试独立于真实线路验证，不模拟 Windows 退出证明。原件在 /private/tmp/refactor-1111-evidence 的 m2-pre-test.log、m2-red.log、m2-test.log 和 m2.json。
- m2.json 与 base.json 的 Node 非包导出调用集合完全一致（含重复计数共 323 项），库存检查通过。
