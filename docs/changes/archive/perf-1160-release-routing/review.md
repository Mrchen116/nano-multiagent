# perf-1160 独立验收

## 范围与版本

- executed_base 为 63c005daa1087f34da255e65903a1cad3f7eb48f。
- validated_at: 5c37cfc008093a9d6de199e60fd903a1744e44dc
- 独立审查 review1159，Approved。证据见 [M1](M1-cloud/evidence.md)。

## 审查结果

| 能力 | 判断 | 核查结果 |
|---|---|---|
| change-code-review | pass | Node 与平台同依赖 source，按候选 ID 和两个摘要交付，平台、签名、公证、发布及匿名验证条件保留。 |
| product-journey-review | pass | 使用传输后的真实包安装并运行，校验清单和归档，核对退出与损坏拒绝。未实际发布。 |
| 产品契约 | no spec delta | 不改变安装协议、平台范围、发布清单和客户端行为。 |

## 流程收口

- 开放问题：无
- 无用户界面改动，无录屏。GitHub 发布时间需要实际发行后统计。独立验收覆盖发行改动，发布仍须指定提交全量测试通过。

## 集成复核

- effective_base 为 cafe292d5234fa2fc212f021b1ef48085f7af355，effective_through 为 573bf0dfdb59523ef769e29a795c9e16680d2e35。review1159 独立复核 PyYAML 与上游 #920、perf-1162 设计，Approved。上游无发行工作流、打包规则或校验器变化，产品代码进入新包，按合并结果重建并实际安装验证。
- 本机全量测试原始失败见 M1 记录。没有将失败认定为成功，也未触发正式发行。归档只迁移提交材料及关联引用。
