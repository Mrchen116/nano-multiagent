# bugfix-1134-im-secret Review

## 范围与版本

- executed_base / effective_base 为 a0f0d1bdffde1a37aef2cd5205c75ca9037a674d。
- validated_at: 8f6e4db031bfbe187724e0a3ed8bb1990307803f。effective_through: 8f6e4db03。交付前远端 develop 未变，后续仅归档。
- 独立代码与契约审查 Approved，范围见 [fix.md](fix.md)。

## 审查结果

| 问题 | 能力与执行者 | 判断 | 证据与限制 |
|---|---|---|---|
| 首次受保护创建及旧文件复用 | review 独立 full 与补审 | pass | 82e0fff96 至最终共享实现。服务、桌面及 CLI 共用 resolveSecret，CreateNew 绑定保护描述符，同句柄校验后生成，已有文件直接读取。 |
| 导出暂存、发布和故障语义 | review 独立 patch 与 closure | pass | a31b40689 至 8f6e4db03，目录及归档有各自的保护标记，r+ 打开已创建文件，硬链接发布避免覆盖。独立注入退出码 112 验证编译后导出返回 507 且清理暂存。 |
| 合成继承、重启和 CLI | review 独立测试与作者复测 | pass | macOS Node 24.22.1 两套用例 8 通过，2 Windows 专测按平台跳过。Windows 回归任务新增实际授权对照、种子及成品检查，原机实测独立于本次代码审查。 |
| 长期契约 | review 独立校对 | no spec delta | 恢复既有 auth-tenancy 与 desktop-client 保证，客户端、源库和旧文件不变。 |

## Findings 与关闭

- F1 高，a31b40689 仅继承目录授权的归档可能随父目录规则传播而改变。8f6e4db03 对临时归档显式禁止继承，写前与发布后都断言保护标志。review 复审核对同一文件发布，已关闭。
- F2 中，a31b40689 暂存创建失败丢失磁盘满分类。8f6e4db03 将 Windows 错误 39 和 112 传为状态 112，再映射 ENOSPC。review 独立检查 507 与清理，已关闭。

## 流程收口

- 开放问题：无
- 无 UI 改动，权限通过文件规则及 CLI 产物验证，不录屏。测试夹具自行清理。
- 交付 Draft PR，Windows 原生执行见 CI 和委托方复验。保留专属工作树至合入，未授权合入或发布。
