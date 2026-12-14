# feat-974 双平台客户端更新审查

## 范围与版本
- executed_base / effective_base 为 origin/develop b1495be56。交付同步时无上游增量。
- validated_at / effective_through 为 b2625273a。R1 受审 1a1014abd，R2 检查其后修正及真实流程。
- 代码与 Mac 旅程复审 Approved。用户在得知 Windows 实机未验后要求「merge吧」，按该决定将这一项留到合入后验证。合入检查确认基线仍为 b1495be56，受审代码无变化。

## 审查结果
| 问题 | 能力、执行者与模式 | 判断 | 证据与限制 |
|---|---|---|---|
|需求及 delta|change-code-review，独立 review，full + closure|aligned|双平台更新入口、宿主协议和下载分流一致。Windows 仅应用内传静默安装参数，安装成功后在原用户会话启动。|
|校验与恢复|change-code-review，独立 review，R2|pass|R1-C1 经修复关闭，含错版、签名失败和启动拒绝回退测试。|
|Mac 真实升级|product-journey-review，独立 review，复验|pass|真实窗口与隔离源，测试版 2.9.1→2.9.2，登录和简中设置保留，配置逐字节相同，工作区标记保留，目标二进制一致，提示消失。未绑定节点。只读目录显示打开安装包，首轮确认跨启动恢复。|
|Windows 实机|product-journey-review，独立 review|inconclusive|未取得真实 Windows 客户端点击、同用户自动重开、保态、系统未重启及拒绝安装证据。User-Waived: 用户获知 Windows 实机未验后明确要求本次合入，保留原始未验裁决，不免除 CI。|

## Findings 与关闭
R1-C1（CRITICAL）原实现把应用核验失败归入可手动安装。b2625273a 改为先校验挂载源，通过后才允许环境失败降级，复制后再次校验。R2 独立复审 Approved，未发现其他存活代码问题。

## 流程收口
- 自检通过 cargo test --locked（73 通过，3 项按原测试配置忽略）、前端更新测试 17 项、前端构建和类型检查、Node 与契约 18 项、打包 9 项、git diff --check。
- Mac 两段窗口录屏交付 owner。验证期间两次直接调用测试二进制时出现空白窗口，经 macOS open 打开恢复；正式升级用 open，复验正常。未验证正式发行签名和用户实际安装路径。
- 已停止本轮测试客户端、IM、下载服务和辅助驱动，隔离副本移入废纸篓。未操作生产安装。
- User-Waived: 本次合入不等待 Windows 实机旅程。后续仍按 design.md 复核真实安装与重开。
