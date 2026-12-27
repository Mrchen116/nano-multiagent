# M2-offline 候选实物与交接

本轮为共同构建入口及 GitHub 原生 ID，正式 Mac 构建仍在 GitHub。未注册 runner，未更改发行权限、生产配置和网络，未签名公证或正式发布。

## 相同源码，两次独立构建

- 源码 70fc6100825d32d9b062681cf377f4cdb7d2a236。单次 [GitHub 非正式候选运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51711668610) 自 UTC 02:45:15 到 03:13:02，耗时 27 分 47 秒。此运行没有正式发布链路，不能计入发布中位数。
- [macOS 15](https://github.com/Mrchen116/nano-multiagent/actions/runs/51711668610/job/159857054104) 于 02:57:32 首次执行，等待 12 分 17 秒。完整构建、DMG 挂载及启动、包内 Node、独立 IM、退出及生命周期实测成功。工件 17821120601。升级覆盖见 Cargo 中的安装种子切换、旧版本回滚、安装器摘要与中断续传用例，不代表执行了正式跨版本发布。
- [Windows](https://github.com/Mrchen116/nano-multiagent/actions/runs/51711668610/job/159857054549) 完成打包、静默安装和启动，工件 17820423219。本次为 dispatch，PR 专属的私有覆盖安装及卸载按原条件跳过。
- Mini 外盘采用同 SHA 干净 Git 检出，隔离 HOME、缓存和临时目录，低优先级单槽，调用共用脚本的 unsigned-test 模式。系统为 macOS 26.5.2，Node 24.22.1、pnpm 11.7.0、Python 3.12.13、Rust 1.101.0。前次观察到 Python 路径不符而中止。之后遇到 iOS 真任务时演练主动撤出，另一次在生产健康复核前中止检出。13 次间隔 5 秒的连续空闲及双健康采样通过后从干净目录重新开始。平台一致性 7 项通过，Cargo 183 项通过、3 项 ignored。保留正式 mac-15 另跑 ignored 的安排。
- 首次打包时沙箱拒绝对新挂载的临时 DMG 写背景图片。仅对新建的临时卷修正本次演练范围后重跑打包，未改系统权限。生成 DMG 102502912 字节，SHA-256 为 a44c318e3b8f88643f2282522424b0bffc584b32c12ebc87e2dd0807e7679c22。最低系统、CRC、挂载、拷贝及弹出通过。原机启动未通过，Gateway 无法取得进程身份。独立复现实测 sandbox-exec 下 /bin/ps 返回 Operation not permitted，对应 apps/node/src/lifecycle.ts 的 processBirth。没有绕过或删除该校验。进程组和挂载已清理，生产双健康复核通过。
- Air 按五件原文件分别校验摘要，在临时 HOME 和独立目录禁用正式回落，使用同版本 distribution.py verify --mode unsigned-test 运行同一份 Mini DMG。拷贝、启动、独立 IM、包内 DSH runtime.health、退出和弹出均成功。该结论不替代 Mini 原机失败，也不代表 Mini 同一份包已在 macOS 15 运行。云端 15 使用独立构建。
- Mini 实物通过专门保护的演练命令调用共用构建脚本，未通过新增的手工演练包装脚本直接出包。该包装脚本的干净检出、脏工作区保留、隔离目录和失败清理由本地临时 Git fixture 测试。

## 实物升级

- 下载目录原文件的 SHA-256 与 v2.13.0 不一致，未用于验收。另取 [GitHub 正式 v2.13.0](https://github.com/Mrchen116/nano-multiagent/releases/tag/v2.13.0) 的 Crewden-Desktop-arm64.dmg，核对公开摘要 eb0d3c751035c38ce1565de0eabe4a7dfac373f549e96baf18fd3244d6d6b62f。
- Air 在同一临时 HOME、应用路径和 isolated-root 先从旧 DMG 拷贝安装并退出，再将该临时应用替换为 Mini 原包。复用仓库 smoke.sh，演练副本将测试目录保留到第二轮，逐次验证种子、独立 IM、Node、DSH 健康和退出。两轮均成功，磁盘映像已卸载，独立 IM 的进程和 PID 文件均清理，测试数据标记保留。
- seed-current.json 从版本 2.13.0、描述符 ea26c3dee967c2fc0ea5008b375632bc02cd910de49ffe35c0f0c0dca4d09aa8 更新到版本 70fc6100825d32d9b062681cf377f4cdb7d2a236、描述符 0ed6f462ead472087769626a98d0488b291a3683df63503486d26ab91522232a。本次为本地安装包替换，未发布新版本，未变更已安装应用。

## 集成和回退

- 目标 daaee734af3d4509488cae01ab06dd8bd749e2d3 引入 M1。组合提交 c9f8fe821297be4d4306ab60283e47a541619c23 的树为 454706ffde787cc6b1e7149eaefeda2901fc451d。两个工作流 actionlint 通过，两组交接测试 13 项通过。原受审树上相关 Python 测试 84 项通过，5 项交接与演练测试已包含在两个分母中。
- 未实际调用受保护签名、选择性重跑和最终发布。原生产者 ID 缺失时阻断下载，公证分支不回落到默认包。需恢复时补跑失效上游与其消费者。后续自动分流需要新的设计与授权，当前没有启用入口。
- 最终同步上游 49e8488e55a2611e12edab7db003c29062804e47 后，701cc00177d0cc25a5c8610b800735916b4ccbe8 保留相同的发布交接和共用脚本。上游 feat-1151 在打包器中新增 CuaDriver 配置与校验，调用未设置跳过开关，整个目录由原上传动作收集。补测两工作流 actionlint 和相关 Python 集合 96 项全部通过（含原有子集）。不将此前实物等同于含 CuaDriver 的最新安装包。
