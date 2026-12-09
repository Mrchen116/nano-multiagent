# UEQ (User Experience Questionnaire) (`ueq`)

- 来源（官方）: Laugwitz et al., 2008
- 固定版本: —
- 原始规模: 量表本体为 26 题用户体验问卷
- 转换条数: 0（未转换）
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

not_a_dataset：UEQ 是用户体验问卷量表，不是包含评测条目的数据集，无可转换条目。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: not_a_dataset
- License（源仓标注）: public instrument
