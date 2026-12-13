# bugfix-949 独立审查

## 范围与版本

- 目标见 incident.md、design.md 的 M1 和 G1。基线为 preview/desktop-solo-all-phases。
- executed_base: dd6d4cb2573f9a498f10ffedae344a411c37f312
- validated_at: 9e33a9bedaef6c003f8203cc6cc72116979e4fd5
- effective_base: dd6d4cb2573f9a498f10ffedae344a411c37f312
- effective_through: 9e33a9bedaef6c003f8203cc6cc72116979e4fd5
- 整体结论: Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 成员默认、实际发包与两类目录的更新边界 | change-code-review，preview_949_review 独立 full 与 closure | pass | iOS、Web 未选保持省略，用户选择与受限规则生效。实际页面覆盖搜索、分页晚到、健康缺省和清除。账号和撤权回归通过。合计 Web 65 例，原生 45 例。 |
| 建群实际权限与健康恢复 | product-journey-review，同一独立审查者复核 | pass | 独立重放真实 IM 与 Chromium，核查 iOS 模拟器原始录屏和请求日志。非成员读取默认群和含项目助手的群均为 404，明确公开为 200。跨主人变化及受限锁定另有界面实测。 |
| 两端选择与状态是否可辨认 | frontend-experience-review，同一独立审查者实测与抽帧 | pass | 同事页三色独立重放与最终截图一致。iOS 分段控件与上方聊天类型一致，改变范围保留已选成员。未验独立桌面壳与真机。 |

## Findings 与关闭

G1-01 WARNING，首审 5a5db1e45 为 Changes Requested。People 的 20px 头像采用 2px 边框，原图仅两个像素变色。9e33a9bed 限定同事页助手状态点使用内容盒，加入实际浏览器下的色点尺寸断言。独立复核时 1366×820 原图有 32 个像素变色，未遮挡名称，布局稳定。G1-01 已关闭。

## 流程收口

- 目标与关键决策均已覆盖。独立复核结论为 Approved。
- 开放问题 / pending / inconclusive：无。
- 最终契约校对 aligned，no spec delta。未改历史群或既有服务端规则。
- 终次修订限定 Web 样式与浏览器测试。复验 Web 实测，沿用原生 5a5db1e45 证据。归档只改本单元文档。
- 关键旅程交付修前与修后建群、明确选择、成员变化和 People 状态录屏。iOS 界面驱动用于隔离取证，常驻 CI 保护来自真实 IM 接口和原生逻辑测试。
- 浏览器、临时服务、数据库和专用模拟器均已回收。本地提交，保留专属工作区。
