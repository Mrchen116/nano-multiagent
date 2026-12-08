# bugfix-894: iOS 前端系统性缺陷修复与深浅模式体验打磨

## Relations

- Related: `feat-890`, `feat-868`, `feat-874`

## 原始报告

> 主仓拉下最新代码，可以看看我最近关于ios前端的pr。检查下现有的ios前端，我觉得可能还有很多明显的问题。
>
> 开始修吧，走快修模式，复现问题再修，再复测，这个循环

## 澄清记录

- Q1（关于非共识/产品取舍点确认）：逐条确认了 4 项存在产品取舍的改动——（1）深色模式浅紫主按钮采用深炭色文字 `NanoTheme.accentForeground`、（2）任务总览快捷记事条改为两行布局、（3）聊天发图压缩策略、（4）`doing` 态任务详情隐藏「领取任务」按钮。
  A：用户针对第 3 项询问了压缩模糊程度，并确认按「普通截图与 5MB 内长截图原样发、仅超大照片降采样」调整，其余各项确认无异议（原话：`好。其他没问题`）。

## 现象与复现

在基于 `origin/develop`（`dce33d19b`）审查 `src/IM/ios/NanoIM/` 全量界面与近期 PR（`#646`–`#666`）后，通过自动化回归单测与 iOS 26.4 模拟器双模式复现了以下系统性问题：

1. **深色模式大面积不可读对比度**：`Accent` 在 Dark Mode 下为浅紫 `#BB9AFF`，登录页/任务操作/活动面板主按钮硬编码白字导致对比度仅 `2.29:1`；`TaskStatusPalette`（9 态）与 `CrewdenIconTone`（5 态）在深色模式下低至 `1.10:1`–`2.29:1`。
2. **聊天 / 话题 / 媒体交互缺口与边界 bug**：
   - `ChatText.wire` 的 `@mention` 正则要求前导空白与尾随空白，导致中文紧跟 `@名` 或尾随标点失效，且前缀名会误匹配更长成员名。
   - `InteractiveEditableTable` 数字列 `>= 1000` 因本地化千分位逗号导致 `Double` 解析失败被标红无法提交。
   - `ThreadView` 缺失主聊天的照片/文件/粘贴附件、`@`/`/` 补全、消息复制 toast、只读加群入口与键盘交互收起。
   - 聊天多图点击只能看单张无法左右滑动；Markdown 标题与表格单元格丢失富文本与图片；代码块末尾多空行且复制无反馈。
3. **任务与助手管理状态竞态 / 交互阻塞**：
   - `TasksView` 3s 后台轮询直接覆盖第 2 页及以后已加载数据，操作失败提示被轮询清掉；390pt 窄屏下快捷记事条单行挤压输入框。
   - `TaskGraphView` 存在 `+ + 子任务` 重复图标、详情页「阶段子脉络」sheet 内套娃、`TaskEditorView` 自动选默认群导致未改就触发脏草稿、保存成功但读回失败误报错。
   - `AgentWorkView` 主执行 `idle` 但后台协作进行时顶部误报「空闲」；`AgentWorkerPolicyDetailView` / `AgentWorkerRuntimeModelsView` 缺失底部保存栏；通道添加完成未关闭整个 sheet；插件轮询期间闪烁禁灰开关。
4. **设置表单与头像上传阻塞**：
   - `SettingsPoliciesView` 与 `ModelServicesView` 使用 `TextField(value:format:)` + `.numberPad`（无回车提交键），输入数值无法实时写回草稿导致保存失效；`SettingsPoliciesView` 含 `draft!` 强解包。
   - `AvatarImageProcessor` 在降采样前就对原始文件强卡 `<= 5MB`，导致正常 iPhone 相机静态照片被拒；裁剪弹窗窄于 390pt 出现两侧异色条、不支持双指缩放、上传失败直接关窗丢失裁剪状态。
   - 多个二级页面仍残留原生 `Form`/`List` 与硬编码个人机器名 `"Mini"`；`SettingsBindingView` 用 `SecureField` 遮蔽 URL 并误触发密码自动填充。

## 影响范围

- 覆盖范围：`src/IM/ios/NanoIM/` 下 `App/`、`UI/` 及 `Features/{Auth,Chat,Tasks,Agents,Me}/` 全部原生客户端界面，不涉及服务端或 Node 协议变更。
- 严重度：包含阻断性功能缺陷（数字键盘改策略无法保存、5MB+ 照片无法设头像、数字表格 `>=1000` 无法提交、话题附件缺失）及大面积深色模式可读性故障。无数据损坏风险。

## 根因分析（RCA）

1. **设计令牌缺失暗色前景色与语义色对**：既有主题只定义了单一 `Accent` 资产色，组件层普遍硬编码 `.white` 与低饱和浅底深字组合，缺少统一的 `accentForeground` 及明暗自适应语义令牌。
2. **功能增量演进未同步次级入口与轮询边界**：`feat-868` / `feat-890` 等迭代主要聚焦主聊天与主配置页，`ThreadView`、`AgentWorkerPolicyView` 二级页及若干遗留 `Form` 未同步迁移；多处 3s/5s 后台轮询与用户变更共享同一 `error` / `busy` / 列表状态，导致轮询覆盖用户操作反馈或翻页结果。
3. **SwiftUI 控件特性陷阱**：`TextField(value:format:)` 仅在提交/失焦时回写绑定，与 `.numberPad` 组合在 iPhone 上天然缺少提交出口；头像校验顺序把最终产物上限误用于未降采样原图。

## 修复方向

在保持现有 IM 业务契约、权限边界和无障碍标识符的前提下，按「复现 → 修复 → 复测」分批补齐设计令牌对比度、聊天/话题/媒体一致性、任务与助手轮询/保存闭环、设置表单与头像处理修复，并补齐自动化单测与双模式模拟器 UI 回归。
