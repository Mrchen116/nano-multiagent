# bugfix-1050: Windows 桌面端本机团队进程识别、局域网网卡筛选与节点桥接路径修复 — 独立审查记录

## 范围与版本

- 审查范围见 [fix.md](fix.md)，涵盖 `DESK-1`、`DESK-2`、`DESK-6a`、`DESK-9` 共 4 项修复与回归测试。
- executed_base: 04a90a67da432541866cde2e14cd3817442bce2d
- validated_at: 78ff5946b962f77d83e84a6824b33d155293cc9d
- effective_base: 04a90a67da432541866cde2e14cd3817442bce2d
- effective_through: 78ff5946b962f77d83e84a6824b33d155293cc9d
- 整体结论：Approved

## 审查结果

| 审查项 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| `DESK-1` Windows 本机团队（Solo IM）进程 `FILETIME` + 镜像路径身份校验与旧版 `.solo-im.pid` 升级兼容 | `change-code-review`，独立审查者 `pr-reviewer-core` | `pass` | 受审版本 `78ff5946b962f77d83e84a6824b33d155293cc9d`：`local_im.rs` 通过 `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` + `GetProcessTimes` + `QueryFullProcessImageNameW` 精确校验 `process_start` 100ns `FILETIME` 与受管 `node.exe` 路径（兼容中文自定义安装盘路径与旧版 `.solo-im.pid` `+/-5s` + 受管目录回退），消除 PID 复用误杀无关 `node.exe` 进程树隐患；单测通过 |
| `DESK-2` & `DESK-6a` Windows 局域网运行态/物理网关网卡筛选排序与 `write_private_bytes` 瞬时锁重试清理 | `change-code-review`，独立审查者 `pr-reviewer-core` | `pass` | `detect_lan_ipv4_addresses` 具备缓冲区扩容重试，结合 `GetAdaptersInfo`、`GetIpAddrTable` 与 `GetIfEntry` 剔除断连/回环及无默认网关宿主机虚拟交换机（WSL2/Host-Only/VMnet/VPN），在 Wi-Fi 瞬断时返回空列表避免“内网地址已改变”误锁死，同时保留 Hyper-V 外部桥接网关网卡与纯内网物理网卡；`write_private_bytes` 改用 `rename_with_retry` 并在失败时清理 `.tmp-*`；单测通过 |
| `DESK-9` `local_node_bridge_endpoint` 路径规范化、字节级安全 `\\?\` 剥离与跨端黄金向量兼容 | `change-code-review`，独立审查者 `pr-reviewer-core` | `pass` | `config.rs` `canonicalize_config_path_for_bridge` 解析文件或已存在父目录软链接/联接/8.3 短路径，`strip_windows_verbatim_prefix` 基于 `as_bytes().get(..8)` 安全剥离 `\\?\UNC\` 与 `\\?\<Drive>:`（含 R2 闭合的中文/多字节 UTF-8 路径无越界切片验证），跨端 IPC 黄金向量零回归 |
| 架构依赖边界与平台门禁核对（corrected-delta） | `change-code-review`，独立审查者 `pr-reviewer-core` | `no spec delta` | `Cargo.toml`/`Cargo.lock` 未改动，`cargo test --locked --lib`、`test_runtime_dependency_contract.py`（16 passed）、`docs_check.py`、`check_platform_parity.py` 与 `check_desktop_acceptance.py`（涉及操作：无）全部通过 |

## Findings 与关闭

- **R1-C1（CRITICAL，已关闭）**：首轮提交 `608a27596` 中 `strip_windows_verbatim_prefix` 直接切片 `&raw[..8]`，当 Windows 自定义安装盘路径顶层目录含多字节 UTF-8 字符（如 `\\?\D:\软件\...` 或 `D:\测试目录\...`）时字节索引 `8` 落在字符内部会触发运行时 panic。`78ff5946b` 改用 `raw.as_bytes().get(..8).is_some_and(|prefix| prefix.eq_ignore_ascii_case(br"\\?\UNC\"))` 先在字节切片上确认 ASCII 前缀再切片字符串，并补充多字节中文路径回归测试，经独立审查复验通过并关闭。

## 流程收口

- 重要目标和关键设计覆盖：4 项审计缺陷全部覆盖并由独立审查者两轮复验通过。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：no spec delta。
- 版本变化后保留 / 补验的判断与依据：`608a27596..78ff5946b` 仅修改 `strip_windows_verbatim_prefix` 字节前缀校验及对应单测，其余模块保留首轮验证结论，修改部分在 `78ff5946b` 独立补验通过；此后仅新增本审查记录并执行归档提交。
- 关键旅程录屏：不录（Windows 桌面宿主底层进程回收、Win32 IpHelper 网卡筛选、原子重命名与本地 IPC 管道哈希一致性修复，无前端界面改动）。
- 测试资源回收结果：临时共享 Rust 构建目录 `.worktrees/.cargo-target-desktop1` 已删除回收，未启动常驻进程；worktree 保持干净保留。
- 交付范围与剩余事项：推送分支并向 `develop` 提交 PR，未合入或部署。
