# bugfix-1159 Mini 外盘构建路径解析失败

## Relations

- Related: perf-1157

## 原始报告

“你帮我搞到能在外部硬盘真正接管CI为止。”

## 现象 / 复现

在 7a24312f5 对应的 Mini 环境，#948 的 Actions 51643648890 第 2 次运行已领取 iOS 任务。下载后安装报 pnpm: command not found，回退云端。保持版本不变，将 pnpm 放进 node 工具树后，在 worker.sb 中调用 pnpm -v，Node 24.22.1 对 /Users 执行 lstat 报 EPERM。再单独解析 /Volumes/NanoCI/ios，对 /Volumes 报同样错误。

## 根因

1609aedf1 为 perf-1157 引入外盘槽位隔离。真实 pnpm 链接原来指向工具树外，Node 还需逐级读取工具与外盘父路径的元数据。旧用例将工具、工作目录置于临时 HOME 内，工具替身不执行 Node 路径解析。必须保留槽位独占写入、控制文件隔离、生产保护与原测试范围。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 工具和外盘路径能否解析且父目录内容和旁路文件仍不可读 | 代码和契约审查 | Darwin 沙箱正反例、Mini 实际工具链 |

**关键旅程录屏** 无界面的 CI 基础设施，用命令退出状态和任务日志验证。

## 修复

75690449e 为工具根及固定父路径添加 literal 元数据读取，仅允许逐级解析。部署时把原有 pnpm 11.7.0 完整复制到 node/lib/node_modules/pnpm，比较一致后切换 node/bin/pnpm 相对链接。原工具包保留。未更改测试步骤或云端兜底。

## 验证

旧沙箱在新增 Darwin 测试中 stat /Users 报 EPERM。修复后 tests/contract/test_mini*.py 共 162 项通过。Mini 真实工具链在该沙箱下返回 pnpm 11.7.0、npm 11.19.1 和外盘槽位的真实路径。列举 /Users、/Volumes、NanoCI 根和控制根、读取 controller.py 均被拒绝。以上验证仅覆盖路径问题，完整 iOS 流水线另行观察。

## 外盘实测补充

#948 第三次执行完成安装和 Swift 包解析。Xcode 在创建 DerivedData/info.plist 前需要用同卷 TemporaryItems 原子替换文件。系统日志显示 NanoCI 根下 .TemporaryItems/folders.502/TemporaryItems 的创建请求被沙箱拒绝。16bdf00b3 由执行账户的实际 UID 构造临时目录，保持跨账户隔离。新建临时文件在旧规则下报 EPERM，修复后同账户文件移入工作槽通过，跨账户写入仍失败。162 项 Mini 测试通过。

## 样本路径增量

#952 首次运行在输入同步阶段拒绝了 capabilities.json。旧规则只接受 src/IM/shared，能力样本位于产品契约测试目录。3bd7886ee 单列这一个固定链接及其常规文件目标，将两者计入输入指纹。目标改为其他文件或经由符号链接跳转均拒绝。旧版新增用例失败，新版 Mini 契约 163 项通过。
