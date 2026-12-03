# TripTide (`triptide`)

- 来源（官方）: 论文：Karmakar et al., ACL 2026 Findings (aclanthology 2026.findings-acl.2002)；论文脚注给出的代码仓 https://github.com/Priyanshu-Karmakar123/TripTide-Disruption-aware-Planning
- 固定版本: 2026-12-03 核查
- 原始规模: 无可下载数据
- 转换条数: 0（未转换）
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

未转换：论文给出的 GitHub 仓经 API 核查返回 404（不存在/未公开），arXiv 版仅有 anonymous.4open.science 评审链接；HF 无同名数据集，GitHub 搜索其余同名仓均为无关学生项目。故标 paper_only。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: paper_only
- License（源仓标注）: unknown
