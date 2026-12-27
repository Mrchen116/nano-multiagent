# refactor-1136 桌面更新职责分离 Review

## 范围与版本

- executed_base / effective_base 为 a9c3dffe02d5506c811586d23cefcb83a5324e25。
- validated_at: `65d606cc371e5811097a84b1f2aa2e7537d6b1d7`。独立全量审查至 08680281921fcf23ee0891eabec6388bab391a60，增量审查覆盖测试拆分。后续只记录验证。
- 整体结论 Approved。独立 change-code-review 由 code 执行，覆盖完整 diff 及末次平台导入调整。

## 审查结果

| 问题 | 执行者与模式 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| 安全准备、服务器隔离 | code 独立 full | pass | 根保留 by_origin、代次检查和完成写回。release 仍按两端协议判定，download 沿用 HTTPS 跳转限制，staging 保持校验与发布顺序。对照 65 个原顶层函数，除局部可见性外逐字一致。 |
| 应用、任务保护与取消 | code 独立 full | pass | apply 仍在活动任务下限制静默切换，solo 排空与 online 轮询保留原信号和退避。real_im_node_update_requests 核对 waiting、取消与错 ID，hung_updater_im_calls 核对超时。未实机升级运行中的节点。 |
| 安装中断与重试 | code 独立 full | pass | installer_download 原续传、取消与错误测试保留。installer 仍检查摘要、上下文与目标，沿用 local_node 和 mac_update。独立复跑 invalid_bundle_never_reaches_manual_install、rejected_launch_restores_and_reopens_original_bundle 均通过。未执行真实发行安装。 |
| 清理与启动恢复 | code 独立 full | pass | gc 的直接子路径判断、链接保留和锁调用不变，独立复跑 startup_gc 通过。activation 的启动备份、指针恢复及 Solo 双指针回滚测试保留。 |
| 契约与维护 | code 独立 full + delta | pass | 生产文件最大 734 行，原测试正文去除外层缩进及导入后 1411 行一致。HTTP 清单定位 download.rs，NODE_UPDATE 断言定位 online.rs。最终 no spec delta。 |

## Findings 与关闭

无存活 findings。独立审查建议将 macOS 专用导入限于对应平台，086802819 已调整三处，审查者复核引用和条件后维持 Approved。

## M1 验证记录

- 作者在 macOS 用独立 target 执行 cargo test --locked --manifest-path apps/desktop/Cargo.toml --lib updater::。基线 16 通过、1 忽略。迁移首次并行 15 通过、1 失败、1 忽略，startup_gc 的旧暂存目录仍在。未改断言及 GC 实现，单项连续 20 次通过，串行、并行复测各 16 通过、1 忽略。未确定首次触发原因。
- 879b04611 全套首次库测试 159 通过、2 失败、2 忽略。代理测试缺少工作区 pnpm 依赖路径，Solo LAN 返回中 lan_enabled 为 null。补全已有依赖链接并设置 RUST_TEST_THREADS=2 后全套 171 通过、3 忽略。Solo LAN 首次失败原因未确认。
- 同版本构建 product-contracts、IM 与相关 workspace 依赖后，完整 inventory:contracts 通过，54 条具体 IM 请求均有挂载。vitest run apps/im-server/tests/contract-inventory-native.test.ts 两项通过。最终平台导入变化不涉及传输和请求。

- 冻结版本 086802819 以相同双线程参数复跑 cargo test --locked --manifest-path apps/desktop/Cargo.toml，171 通过、0 失败、3 默认忽略。另跑隔离 IM 更新请求、注册登录刷新与退出各 1 通过。Node CLI/WebView 联调留给 CI。

## PR #926 增量审查

首轮 CI 51380582693 的源码行数检查阻断了 1456 行的 tests.rs。65d606cc3 保留 tests.rs 的清单、请求、下载与清理测试（479 行），将激活与回滚移到 tests/activation.rs（673 行），将检查代次、退避与超时移到 tests/polling.rs（309 行）。

独立审查者 code 增量裁决 Approved。13 个测试与 sample_manifest 属性、签名、正文和断言不变，另 4 个安装包下载测试未改。测试函数名不变，5 个测试的完整路径增加场景模块名。生产源码与 086802819 相同，保留全套结论。重新执行 updater:: 筛选 16 通过、1 默认忽略，另跑被忽略的隔离 IM 请求 1 通过。Python 3.12 执行 scripts/check_source_size.py --base origin/develop --head HEAD 扫描 1178 份，阻断 0。未调整门禁或豁免。

## 流程收口

- 需求四场景和设计 M1 已覆盖，开放问题为零。归档只变更文档路径及记录，保留独立审查结论。
- 桌面内部职责移动，未改变交互、安装载体或用户旅程，无录屏。Windows 原生执行以 PR CI 为准。
- 测试使用临时目录和进程，验证后由作者回收独立构建缓存。保留普通 worktree 至合入。交付止于 Draft PR 与检查，不合入或部署。
