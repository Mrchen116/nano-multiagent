# bugfix-1024 iOS 单测并发切换语言导致误报

## Relations
关联 perf-1023、bugfix-1014。

## 原始报告
> 那就三个一起搞吧，前提是不要削弱CI的保障。你自主推进到合入，实测一下能不能压到2～3分钟。

## 现象 / 复现
临时 PR #812 第二轮 50461843704，621cff4d2 只修改测试注释，Mini 运行 457 项 XCTest 后 Swift Testing 的 106 项有一项失败。AgentWorkParityTests.swift 第 115 行预期 The assistant is idle，拿到助手当前空闲。不能依靠重试通过。

## 根因
原有 fba68c3d69 设置英文验证空闲和后台工作文案，081bb61505 为异常状态徽标设置中文，两个 Swift Testing suite 并行读写同一 UserDefaults.standard 的 nano.locale。CommonViews.L 每次读取当前值，defer 恢复不能隔离交错写入。日志 1606、1608 两个测试均已开始，1639 出错，1734、1735 才结束。保留原始中英文精确断言、清理、所有测试和产品实现。另一个写入者 AgentStatusParityTests 属于单独执行的 XCTest。

## 本次审查安排
| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 单测 | 同步执行区间能否交错，是否保留所有断言 | change-code-review | 两处函数 diff、原始失败与真实 Mini 同批用例 |

不涉及产品改动，无需录屏、规格变更或迁移。
