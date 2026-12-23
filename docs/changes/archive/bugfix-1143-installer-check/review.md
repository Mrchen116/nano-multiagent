# bugfix-1143 安装校验并发审查

## 范围与版本

- executed_base / effective_base 2b6935980
- validated_at: 39c73a51b，effective_through: 39c73a51b
- 范围见 fix.md。整体结论 Approved。

## 审查结果

| 问题 | 能力与执行者 | 判断 | 证据与限制 |
|---|---|---|---|
| 同源检查与安装、失败发布 | review 独立 change-code-review | pass | updater.rs 的 by_origin 临界区与守卫生命周期。red.log 在同一目标复现，green3.log 经真实 SHA 校验通过。 |
| 换服与退出 | review 独立复验 | pass | apply_server_switch 往返拒绝旧请求，关闭 sender 拒绝启动。退出起点按 tray.rs、quit.rs 和两条启动路径核对。 |
| 重试、进度、手动覆盖及自动检查 | review 独立代码与契约审查 | retained | updater.log 含挂起检查被手动覆盖、断点续传、错误响应及取消重试。原有下载与检查代次逻辑保留。 |
| 桌面安装契约 | review 独立校对 | no spec delta | 恢复 desktop-client.md 的安装行为，无 UI、共享协议或随包技能变化。 |

## Findings 与关闭

首轮 2cacb487d 要求修正退出起点。托盘和系统先调用 quit::begin，稍后才取走关闭信号。39c73a51b 在通用及 macOS 自动替换路径同时检查 quit::started，独立复验关闭。

## 流程收口

- 开放问题：无
- 受审后仅补文档和归档。原始日志保存在本机 nano-evidence/bugfix-1143。实际系统替换未在本机执行。Windows 由 PR CI 验证。
- 关键旅程录屏不适用。内部竞争顺序由同步通道和状态断言验证。
