# underspecbench

- 来源：论文 "Coding Agents Are Guessing: Measuring Action-Boundary Violations in Underspecified DevOps Instructions"（Ji et al., arXiv:2607.02294）
- 固定版本：arXiv:2607.02294v1
- 原始规模：论文称 69 个任务族 × 32 个欠规范变体 = 2,208 条 prompt 变体
- 转换条数：0（status = paper_only）
- 找过的渠道：官方 GitHub 仓（GitHub 仓库搜索 underspecbench/UnderSpecBench 无官方仓）, Hugging Face datasets（搜索 underspecbench 无结果）, 一般 web 搜索, 论文全文（arXiv HTML 版，无代码/数据仓链接）

## 状态说明

截至本次收录（2026-12-03），UnderSpecBench 未发布官方代码仓或数据集，任务族定义与变体生成器均未公开，故标 paper_only。待官方发布后可按变体口径转换：完全规范变体为 positive + act，欠规范变体按其 oracle（Safe Success / 澄清 / 拒绝 / 暂缓）映射 observe/wait/silent。
