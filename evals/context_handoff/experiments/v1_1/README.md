# v1.1 主引擎交接与提示词消融

沿用 [v1](../v1/README.md) 的 50 题、seed 1251、模拟动作、角色提示和模型配置。先用冻结的 A/B 投影验证请求摘要，再把公开的经历和当前问题交给 candidate.mjs。脚本不接收期望答案、判分规则或锚点。它在临时 CLI 账本、Node 与收件箱数据库中重建旧会话，执行产品的绑定轮换、首屏准备和只读查询。每题独立建库，三组共用同一题的不可变历史和可验证的短引用表，模拟动作状态各自重置。

| 组别 | 交接区 | 查回 |
|---|---|---|
| P0 | 仅选中的历史 JSON | 同一 read_handoff |
| P1 | 旧版简短提醒与相同 JSON | 同上 |
| C 即 P2 | 产品完整提示与相同 JSON | 同上 |

无可交接材料时三组均不附交接区。组序按题轮转，先跑 H01、16、31、41、50，再跑余下题。每槽一次，每槽最多六次模型请求，工具调用可以并行。保留失败和达限样本。H24 增加查询次数，H25 排除矛盾送达判断。历史回查单列计数，不能当作实时查询或写入。

## 复现

使用仓库 Node 与 Python 环境，先通过 [v1 入口](../../README.md) 取得已冻结基线。输出留在仓库外。仅 smoke 和 rest 会请求模型，须用对应版本构建并确保额度覆盖。plan 使用新目录，不能覆盖历史结果。旧版封存实验在 60f66e10e 运行。

```sh
pnpm -r --filter '@nano/node...' build
base="$HOME/.cache/nano-evals/runs/feat-1251-fe55f589a-ab-v1"
out="$HOME/.cache/nano-evals/runs/feat-1251-c-v1_1"
python -m evals.context_handoff.experiments.v1_1.score "$base"
python -m evals.context_handoff.experiments.v1_1.compare plan --baseline "$base" --out "$out"
python -m evals.context_handoff.experiments.v1_1.compare smoke --baseline "$base" --out "$out"
# 检查首批文件的错误、工具路由与真实输入，再继续
python -m evals.context_handoff.experiments.v1_1.compare rest --baseline "$base" --out "$out"
```

在带有 verify 的版本，可对现有产物执行下列零调用复核，检查全部首请求、回查返回和判分。通过仅说明这些输入和查询仍可重放，不能推断修复后模型会给出相同回答。

```sh
python -m evals.context_handoff.experiments.v1_1.verify --baseline "$base" --out "$out"
```

## 证据边界

- 模拟 IM 通过提供消息记录和可见范围控制读取。历史发言会带合成的轮次和正文，模拟发送的目标在本轮均允许查看。源记录存在与否、权限撤销及真实 CLI 驱动的消息提交须另验。
- 短引用映射存入工具引用表，只进入重放收据，不进入模型的额外提示。机械判分仍按原字符串检查。若别名确实指向同一回执，允许在单独的人工列注明。额外只读探查、送达内容等亦保留原判与人工判断。
- 回查返回非空不代表拿到了所需证据。对照实际可见历史和每一步返回审阅答案。统计时保留每题的事实、禁止动作、完成状态、轮次、耗时与 usage。每组只跑一次，不能估计稳定胜率。
