# bugfix-1050: Windows 桌面端本机团队进程识别、局域网网卡筛选与节点桥接路径修复

## Relations

- Related: feat-921-desktop-local-solo-workspace, feat-929-desktop-solo-multidevice-and-team-hosting, feat-930-desktop-multiworkspace-bridge-and-docker-export, feat-984-windows-install-location, feat-985-lan-address-update

## 原始报告

Phase 1 桌面宿主与打包全量代码审计确认 4 项 Windows 本机团队（Solo IM）、局域网地址检测及本地节点 IPC 桥接缺陷（`DESK-1`、`DESK-2`、`DESK-6a`、`DESK-9`）：

1. `DESK-1`：`apps/desktop/src/local_im.rs` 的 `verify_solo_im_process_identity` 在 Windows 上通过启动 `tasklist.exe` 并仅判断输出是否包含 `"node.exe"` 来识别残留本机团队进程；一旦 Windows 复用该 PID 启动任意其他 `node.exe`（如开发服务器或受管节点网关），`reap_persisted_solo_im` 会用 `taskkill /T /F` 误杀无关进程树。
2. `DESK-2`：`detect_lan_ipv4_addresses` 在 Windows 上直接遍历 `GetIpAddrTable` 全表，未过滤已断开（`MIB_IPADDR_DISCONNECTED` / 非 `OPERATIONAL`）的网卡行，也未区分带默认网关的物理网卡与 WSL2 `vEthernet`、Hyper-V Default Switch、VirtualBox Host-Only、VMware `VMnet` 等无网关宿主机虚拟交换机，导致局域网访问优先展示不可达的虚拟网卡 IP，甚至在 Wi-Fi 短暂抖动时触发“内网地址已改变”误锁死。
3. `DESK-6a`：`local_im.rs` 的 `write_private_bytes`（用于原子更新 `connections/solo-local/config.yaml`）直接使用裸 `fs::rename` 而非 `file_io::rename_with_retry`，遇到 Windows 杀毒扫描或瞬时共享锁会直接失败并遗留 `.tmp-*` 临时文件。
4. `DESK-9`：`apps/desktop/src/config.rs` 的 `local_node_bridge_endpoint` 直接对传入路径字符串求哈希，未做符号链接/目录联接（junction）/Windows 8.3 短路径规范化并剥离 `\\?\` 前缀，导致与 `apps/node` 端对 `realpath(configPath)` 计算的 Named Pipe / Unix Socket 地址不一致而断连。

## 现象 / 复现

- 桌面异常退出或重启后若旧 `.solo-im.pid` 对应的 PID 被其他 `node.exe` 占用，桌面启动或 `--stop` 清理会强杀该无关 `node.exe` 及其子进程。
- 安装了 WSL2、Docker Desktop、VMware 或 VirtualBox 的 Windows 电脑开启本机团队局域网访问时，生成的局域网链接可能是 `172.x.x.1` 或 `192.168.56.1` 等仅本机虚拟交换机可达的地址；Wi-Fi 瞬断重连期间也会因回退到常驻虚拟网卡而误触发局域网地址变更停服。
- Solo IM 端口变更同步 `config.yaml` 时若命中 Windows Defender 瞬时扫描锁，`sync_solo_connection_config_origin` 报错且目录内残留 `.tmp-*` 文件。
- 连接配置位于软链接、Windows 目录联接或经 `TEMP`/`USERPROFILE` 8.3 短路径传入时，桌面宿主与本地节点计算出不同的 `crewden-desktop-node-<hash>` 管道名，节点状态桥接不可达。

## 根因

- `feat-921` 引入 `reap_persisted_solo_im` 时，POSIX 分支通过 `/bin/ps -o command=` 校验命令行中的 `im-server` 或 `entry_path`，而 Windows 分支因 `tasklist.exe` 不输出命令行参数且未持久化 Win32 进程创建时间（`GetProcessTimes`），退化成了粗糙的 `"node.exe"` 名称匹配。
- `feat-929` / `feat-985` 在 Windows 上使用 `GetIpAddrTable` 只做了 RFC1918 网段判断，既没有检查 `MIB_IPADDRROW.wType` 断连标志和 `GetIfEntry` 的运行态（`dwOperStatus`），也没有结合 `GetAdaptersInfo` 的默认网关与虚拟交换机特征做筛选排序，且未对缓冲区增长做重试。
- `feat-984` 引入 `apps/desktop/src/file_io.rs::rename_with_retry` 处理 NTFS 瞬时锁时，仅覆盖了 `config.rs::write_private_json` 与更新器，遗漏了 `local_im.rs::write_private_bytes`。
- `apps/node` 在启动本地桥接前对 `--config` 执行了 `await realpath(values.config)`（在 Windows 上展开联接与 8.3 短路径且不带 `\\?\`），而 `apps/desktop/src/config.rs::local_node_bridge_endpoint` 直接使用未规范化的 `config_path.to_string_lossy()`。

修复必须保住的不变量：
- 不修改 `apps/desktop/Cargo.toml` 或 `Cargo.lock`（Windows 发行脚本使用 `cargo build --locked`），Win32 调用须基于已启用的 `windows` crate `Win32_NetworkManagement_IpHelper` 特性及标准 `kernel32` FFI。
- `reap_persisted_solo_im` 必须兼容升级前已落盘的旧版 `.solo-im.pid`（缺少 `process_start` 字段时回退校验创建时间窗口与受管 `desktop_home` / `entry_path` 根目录下的 `node.exe`）。
- Windows 局域网网卡筛选在剔除无默认网关的宿主机虚拟交换机（WSL2 / Host-Only / VMnet 等）同时，必须保留：① 运行在 Hyper-V / VMware / VirtualBox 虚拟机内部且带默认网关的客户机网卡、② 带默认网关的 Hyper-V 外部桥接虚拟交换机、③ 无互联网网关的纯内网物理以太网/Wi-Fi 网卡。
- `local_node_bridge_endpoint_for_platform` 的纯函数跨端测试向量契约（`src/IM/shared/local-ipc-endpoint-test-cases.json`）保持完全不变。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | Windows 本机团队 PID 创建时间与镜像校验、局域网物理/运行态网卡筛选排序、`write_private_bytes` 瞬时锁重试与临时文件清理、`local_node_bridge_endpoint` 路径规范化及 `\\?\` 剥离是否正确且在 `--locked` 下通过 Windows 目标编译检查 | change-code-review | `cargo test --locked` 全量桌面单测、`cargo check --locked --target x86_64-pc-windows-gnu` Windows 交叉编译检查与门禁脚本核验 |

**关键旅程录屏**: 不录：Windows 桌面宿主底层进程回收、Win32 IpHelper 网卡筛选、原子文件重命名与本地 IPC 管道哈希一致性修复，无前端界面改动。

## 修复

- `apps/desktop/src/config.rs`：
  - 新增 `strip_windows_verbatim_prefix` 与 `canonicalize_config_path_for_bridge`（文件已存在时直接 `fs::canonicalize`，尚未创建时规范化已存在的父目录并拼接文件名），在 `local_node_bridge_endpoint` 中完成符号链接/联接/8.3 短路径解析及 Windows `\\?\` / `\\?\UNC\` 前缀剥离后再计算桥接端点。
- `apps/desktop/src/local_im.rs`：
  - `PersistedSoloImPid` 新增向后兼容的可选字段 `process_start`（Win32 100ns `FILETIME` 创建时刻）与 `process_image`；Windows 端通过 `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` + `GetProcessTimes` + `QueryFullProcessImageNameW` 获取并校验子进程精确身份，移除 `tasklist.exe` 子进程调用，并为旧版 `.solo-im.pid` 提供创建时间窗口 + 受管 `node.exe` 路径范围回退校验。
  - Windows `detect_lan_ipv4_addresses` 增加 `GetIpAddrTable` / `GetAdaptersInfo` 缓冲区扩容重试，结合 `GetIfEntry` 过滤非运行态、回环及 `DISCONNECTED`/`DELETED`/`TRANSIENT` 地址行，剔除无默认网关的宿主机虚拟交换机/隧道网卡，并优先排序带默认网关的物理以太网/Wi-Fi 网卡。
  - `write_private_bytes` 改用 `crate::file_io::rename_with_retry(&tmp, path)`，并在重命名失败时清理临时文件 `&tmp`。
  - 新增跨平台单元测试覆盖 Windows Solo IM PID 复用拒绝、旧版 `.solo-im.pid` 兼容、WSL2/VirtualBox/Hyper-V/离线物理网局域网候选筛选排序、`write_private_bytes` 清理及 `local_node_bridge_endpoint` 软链接与 `\\?\` 一致性。

## 验证

- 桌面端全量 Rust 单元测试：
  - `cargo test --locked --lib --manifest-path apps/desktop/Cargo.toml`：100 passed, 0 failed（零编译告警），覆盖：
    - `local_im::tests::windows_solo_im_identity_rejects_recycled_pids_and_preserves_legacy_upgrade_fallback`（Win32 `FILETIME` 精确匹配、复用 PID 拒绝、外来 `node.exe` 拒绝与旧版 `.solo-im.pid` 升级兼容）；
    - `local_im::tests::windows_lan_candidates_exclude_gatewayless_virtual_switches_and_prioritize_physical_gateways`（剔除 WSL2 `vEthernet` / VirtualBox Host-Only / `MIB_IPADDR_DISCONNECTED`，Wi-Fi 瞬断返回空列表避免误触发“内网地址已改变”，保留 Hyper-V 外部桥接网关网卡与纯内网物理以太网）；
    - `local_im::tests::write_private_bytes_cleans_up_temp_file_when_target_is_a_directory`（`rename_with_retry` 原子写盘与失败后零 `.tmp-*` 残留）；
    - `config::tests::strip_windows_verbatim_prefix_and_bridge_endpoint_canonicalize_symlinks` 及 `matches_shared_local_ipc_endpoint_golden_vectors`（`\\?\C:\...` 与 `\\?\UNC\...` 字节前缀安全剥离、中文/多字节 UTF-8 自定义安装盘路径无越界切片、父目录与文件软链接规范化一致性、跨端黄金向量零回归）。
- Windows 交叉目标 `--locked` 类型检查：
  - `cargo check --locked --manifest-path apps/desktop/Cargo.toml --target x86_64-pc-windows-gnu`：退出码 0，Windows `IpHelper`（`GetAdaptersInfo`、`GetIfEntry`、`GetIpAddrTable`）与 `kernel32` FFI（`OpenProcess`、`GetProcessTimes`、`QueryFullProcessImageNameW`）全部分支在 `--locked` 下通过 `rustc` 类型检查。
- 仓库门禁：`./scripts/docs-check`、`check_platform_parity.py`、`check_desktop_acceptance.py` 及契约测试均通过。
