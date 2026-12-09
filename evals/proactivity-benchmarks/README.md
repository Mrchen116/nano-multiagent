# Proactivity Benchmark Suite

An open catalog + unified format + bundled benchmark collection for
evaluating **proactive** agent behavior: whether an agent should surface,
act, ask, wait, or stay silent — and whether it does so at the right
moment. As of the 2026-12-03 edition, 71 of the 96 catalogued benchmarks
are bundled in converted unified form under `benchmarks/` (157,095
items), alongside this project's own seed set. The scoring convention
throughout is the one the source literature converges on: **false alarms
and misses are symmetric failures**, always reported side by side
(Precision / Recall / F1, False-Alarm rate, Miss rate), never collapsed
into accuracy alone.

## Provenance and scope

The catalog collects **every evaluation set, benchmark, corpus, simulator,
and measurement instrument named in two papers**, extracted by full-text
search of both papers on 2026-12-02:

- **P1** — Bei et al., *Prospective Memory for Proactive LLM Agents*
  (Pro-Memory), arXiv:2611.05731v1 — https://arxiv.org/abs/2611.05731
- **P2** — Yang et al., *Proactive AI for Superintelligent Agents*
  (survey) — https://empathyang.github.io/Proactive-AI-for-Superintelligent-Agents/

P1 *uses* two benchmarks for its experiments (PM-Bench, ProactiveBench)
and cites two more in its references (TriggerBench, ProAgentBench). P2 is
a survey whose evaluation chapter and 13 domain chapters name benchmarks
across coding, GUI agents, information access, embodied systems, security,
AutoResearch, smart homes/cities, medicine, law, education, entertainment,
and agriculture; all of them are catalogued, grouped below by the role
they play for proactivity evaluation. A small appendix lists names that
appear only in P2's reference titles and are not discussed in its body.

## Honesty rules for this catalog

- `scale`, `metrics`, `official_url`, and `license` in `catalog.json` are
  filled **only where verified** against the benchmark's own paper or
  official repository. Anything not verified is `null`/empty there, and
  the entry's `verification` field says so (`verified` /
  `partially_verified` / `unverified`). For survey-catalogued entries,
  the name, the survey's own task description, and the in-text citation
  are grounded in the survey text; their scale/link/license were not
  individually re-verified and are marked accordingly.
- **Inclusion policy (changed 2026-12-03).** The first edition of this
  suite (2026-12-02) bundled no third-party data at all — metadata,
  official links, and loader skeletons only. On the maintainer's
  instruction, the 2026-12-03 edition drops license as an inclusion
  gate: every benchmark whose data is publicly obtainable is now
  **bundled in converted unified form** under `benchmarks/<id>/`
  (157,095 items across 71 benchmarks), with raw source files included
  where size allows (≤50 MB per file, ≤100 MB per benchmark; larger
  sets ship a pinned `fetch.sh` instead). Provenance is still recorded
  per benchmark (official source, pinned version, license as stated
  upstream) in `catalog.json` and each benchmark's own README.
  Benchmarks that could not be obtained carry `inclusion` =
  `paper_only` / `download_failed` / `not_a_dataset` with the reason
  and the channels searched in their catalog `notes`. Bundling is a
  mirror for evaluation use; it does not relicense anything — each
  benchmark remains under its own upstream terms.

## Layout

```
catalog.json                  machine-readable catalog (same fields as the table below)
schema/
  unified-entry.schema.json   JSON Schema for the unified item format
  SCHEMA.md                   prose spec: fields, scoring contract, design limits
  example.jsonl               worked examples (from the seed set)
seed/                         this project's own items in unified format (53 L1 + 7 L2)
benchmarks/<id>/              converted third-party benchmarks: data.jsonl (or
                              data-0001.jsonl, data-0002.jsonl, ... when split),
                              README.md (source, pinned version, mapping rules),
                              raw/ source files where size allows, fetch.sh for
                              oversized sets; README-only folders for benchmarks
                              that could not be obtained (status in catalog.json)
scripts/
  convert_seed.py             source dataset -> seed/*.jsonl
  validate.py                 catalog + seed + benchmarks validation (schema, cross-checks)
  score.py                    predictions -> P/R/F1, FA rate, Miss rate, per-category
  loaders/                    working converters for PM-Bench / ProactiveBench /
                              TriggerBench + notes for the remaining benchmarks
results/                      recorded baseline scores for the seed set
```

## Unified format in one paragraph

One JSONL line = one decision situation: standing intentions (goal only,
no pre-bound action; optional cue), the observation stream that arrives,
and gold — `should_surface`, an `expected_behavior` from Pro-Memory's
judgment set (`act / observe / wait / silent / satisfied / invalidated`),
and a `positive`/`negative` label. Negatives are first-class: they are
what the false-alarm rate is measured on. Full spec: `schema/SCHEMA.md`.

## Running the scorer

```bash
# validate the suite
python3 scripts/validate.py

# score a predictions file ({"id": ..., "surfaced": true|false} per line)
python3 scripts/score.py --gold seed/nano_intentions_l1.jsonl \
    --predictions results/baseline_predictions_l1.jsonl
```

Recorded seed baseline (the intention engine's own previously recorded
run, re-scored with this scorer): L1 — P/R/F1 100%, FA 0%, Miss 0%
(deterministic spec conformance); L2 — 5 semantic false alarms + 2
semantic misses against human semantic gold (the documented semantic gap;
see `seed/README.md`). These numbers describe *this project's engine*,
not any third-party benchmark.

## Catalog

Roles: `used_for_evaluation` (P1 ran its experiments on it),
`discussed` (named and characterized in the paper's body),
`cited_in_references` (reference list only), `mentioned_as_paradigm`.

| Benchmark | Mentioned in | Source paper | Scale | Metrics | Official link | License | In this repo | Verification |
|---|---|---|---|---|---|---|---|---|
| PM-Bench | P1:used_for_evaluation | Liu & Gabriel, COLM 2026 | Simulated 7-day week, 80 decision steps, 81 scored tasks (event-based and time-based) | Set-F1, Hit Rate, False-Alarm Rate (normalized per environment step), Miss Rate | https://github.com/genglinliu/PMBench | — | converted + raw (83 items) | verified |
| ProactiveBench | P1:used_for_evaluation, P2:discussed | Lu et al., ICLR 2025 | 6,790 training events; test set 233 events across 12 scenarios (coding + writing in the Pro-Memory evaluation subset; the full benchmark also covers daily life) | F1, Accuracy, False-Alarm (= 1 - Precision), Miss Rate (= 1 - Recall) | https://github.com/thunlp/ProactiveAgent | Apache-2.0 (repository license; dataset terms not separately verified) | converted + raw (233 items) | verified |
| TriggerBench | P1:cited_in_references | Zhang et al., EMNLP 2026 | 1,265 PM tasks instantiated from 488 expert-curated scenario blueprints, 5 cognitive dimensions (State-Tracking, Temporal Grounding, Logical Adherence, Attention Recovery, Safe Coding) | PM Accuracy, False-Alarm Rate, Slot Match | https://github.com/KristenZHANG/TriggerBench-Official | MIT | converted + raw (1265 items) | verified |
| ProAgentBench | P1:cited_in_references, P2:discussed | Tang et al., 2026 (arXiv:2602.04482) | 28,000+ events from 500+ hours of real user sessions (privacy-compliant collection, per the paper abstract) | Timing: Accuracy, Precision, Recall, F1, Content: intention category accuracy, semantic similarity to the user's subsequent request | https://huggingface.co/datasets/qv9n2xk7m1z8pt4/ProAgentBench-preview | — | raw only | partially_verified |
| Virtual Week | P1:mentioned_as_paradigm | Cognitive-science prospective-memory paradigm; PM-Bench states it is inspired by Virtual Week | — | — | - | — | not a dataset | partially_verified |
| ProActBench | P2:discussed | Zhang et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/bosonai/proactbench | — | converted + raw (624 items) | unverified |
| RobotEQ | P2:discussed | Fang et al., 2026 / Che et al., 2026 (survey in-text citations) | — | — | https://huggingface.co/datasets/Tongji-Emotion/Robot-EQ | — | converted + raw (3996 items) | unverified |
| NIABench | P2:discussed | Zhang et al., 2026 (survey in-text citation) | — | — | https://github.com/Cognition2Action-Lab/NIABench | — | raw only | unverified |
| ProAct-75 | P2:discussed | Zhu et al., 2026 (survey in-text citation) | — | Trigger-detection accuracy, Steps saved | https://huggingface.co/datasets/Zhuxmmm/ProAct | — | download failed | unverified |
| EgoServe | P2:discussed | Gong et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/SitongGong/EgoServe | — | converted + raw (3921 items) | unverified |
| HOTD-Bench | P2:discussed | Song et al., 2025 (survey in-text citation) | — | — | https://arxiv.org/abs/2511.18929 | — | paper only | unverified |
| NormAct | P2:discussed | Zhao et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/Caleb196x/NormAct | — | download failed | unverified |
| OmniPro | P2:discussed | Zhao et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/RuixiangZhao/OmniPro | — | converted + raw (2700 items) | unverified |
| EgoPro-Bench | P2:discussed | Ran et al., 2026 (survey in-text citation) | — | — | https://arxiv.org/abs/2605.07299 | — | paper only | unverified |
| ProactiveVideoQA | P2:discussed | Wang et al., 2025 (survey in-text citation) | — | — | https://huggingface.co/datasets/wangyueqian/ProactiveVideoQA | — | converted + raw (1427 items) | unverified |
| ProactiveMobile | P2:discussed | Kong et al., 2026 (survey in-text citation) | — | Success Rate, False Trigger Rate | https://huggingface.co/datasets/xiaomi-research/ProactiveMobile | — | converted + raw (3658 items) | unverified |
| PIRA-Bench | P2:discussed | Chai et al., 2026 (survey in-text citation) | — | Intent Precision, Intent Recall, Intent F1, False positives during no-actionable-intent periods | https://huggingface.co/datasets/Yuxiang007/PIRA-Bench-data | — | fetch script only | unverified |
| Ask-Before-Plan | P2:discussed | Zhang et al., 2024 (survey in-text citation) | — | — | https://huggingface.co/datasets/magicgh/Ask-before-Plan | — | converted + raw (1000 items) | unverified |
| HiL-Bench | P2:discussed | Trinh et al., 2026 (survey in-text citation) | — | Ask F1 | https://huggingface.co/datasets/ScaleAI/hil-bench | — | converted + raw (200 items) | unverified |
| KnowU-Bench | P2:discussed | Chen et al., 2026 (survey in-text citation) | — | — | https://github.com/ZJU-REAL/KnowU-Bench | — | converted + raw (46 items) | unverified |
| ProCIS | P2:discussed | Samarinas & Zamani, 2024 (survey in-text citation) | — | — | https://github.com/algoprog/ProCIS | — | fetch script only | unverified |
| JIR-Arena | P2:discussed | — | — | — | https://huggingface.co/datasets/EmpathYang/JIR-Arena | — | converted (34 items) | unverified |
| UserBench | P2:discussed | Qian et al., 2025 (survey in-text citation) | — | Normalized choice score, Best Exist Rate, Correct Exist Rate, Preference Elicited | https://github.com/SalesforceAIResearch/UserBench | — | converted + raw (113 items) | unverified |
| IN3 | P2:discussed | Qian et al., 2024 (survey in-text citation) | — | Vagueness Judgment Accuracy, Missing Details Recover Rate, Summary Intention Coverage Rate | https://huggingface.co/datasets/hbx/IN3 | — | converted + raw (108 items) | unverified |
| LifeSim-Eval | P2:discussed | — | — | — | https://github.com/dfy37/lifesim | — | converted + raw (1200 items) | unverified |
| π-Bench (Pi-Bench) | P2:discussed | Zhang et al., 2026 (survey in-text citation) | — | Proactivity, Completeness | https://huggingface.co/datasets/zzzhr97/Pi-Bench | — | converted + raw (100 items) | unverified |
| PersonalHomeBench | P2:discussed | Bharadwaj et al., 2026 (survey in-text citation) | — | — | https://arxiv.org/abs/2604.16813 | — | paper only | unverified |
| SimuHome | P2:discussed | Seo et al., 2025 (survey in-text citation) | — | — | https://github.com/holi-lab/SimuHome | — | converted + raw (600 items) | unverified |
| SWE-bench | P2:discussed | Jimenez et al., 2024 (survey in-text citation) | — | — | https://huggingface.co/datasets/princeton-nlp/SWE-bench | — | converted (2294 items) | unverified |
| SWE-EVO | P2:discussed | Thai et al., 2025 / Chen et al., 2026 (survey in-text citations; exact mapping not verified) | — | — | https://huggingface.co/datasets/Fsoft-AIC/SWE-EVO | — | converted + raw (48 items) | unverified |
| SWE-CI | P2:discussed | Thai et al., 2025 / Chen et al., 2026 (survey in-text citations; exact mapping not verified) | — | — | https://huggingface.co/datasets/skylenage-ai/SWE-CI | — | converted + raw (226 items) | unverified |
| TEBench | P2:discussed | Shang et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/iSEngLab/TEBench | — | converted + raw (314 items) | unverified |
| FixedBench | P2:discussed | Gloaguen et al., 2026 (survey in-text citation) | — | — | https://arxiv.org/abs/2605.07769 | — | paper only | unverified |
| UnderSpecBench | P2:discussed | Ji et al., 2026; Fang et al., 2026 (survey in-text citations) | — | — | https://arxiv.org/abs/2607.02294 | — | paper only | unverified |
| ClarifyCodeBench | P2:discussed | Ji et al., 2026; Fang et al., 2026 (survey in-text citations) | — | — | https://github.com/fangz-cs/ClarifyCodeBench | — | converted + raw (419 items) | unverified |
| CooperBench | P2:discussed | Khatua et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/CooperBench/cooperbench-dataset | — | converted + raw (199 items) | unverified |
| ProCodeBench | P2:discussed | Li et al., 2026 (survey in-text citation) | — | — | https://github.com/THU-Agent/ProCodeBench | — | converted + raw (10 items) | unverified |
| SWE-Skills-Bench | P2:discussed | Han et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/GeniusHTX/SWE-Skills-Bench | — | converted + raw (49 items) | unverified |
| Cybench | P2:discussed | Zhang et al., 2025 (survey in-text citation) | — | — | https://github.com/andyzorigin/cybench | — | converted + raw (43 items) | unverified |
| CVE-Bench | P2:discussed | Zhu et al., 2025 (survey in-text citation) | — | — | https://github.com/uiuc-kang-lab/cve-bench | — | converted + raw (40 items) | unverified |
| Cyber Defense Benchmark | P2:discussed | Chona et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/simbian/cyber-defense-benchmark | — | converted + raw (3912 items) | unverified |
| OSWorld | P2:discussed | — | — | — | https://github.com/xlang-ai/OSWorld | — | converted + raw (417 items) | unverified |
| WebArena | P2:discussed | Zhou et al., 2024 (survey in-text citation) | — | — | https://github.com/web-arena-x/webarena | — | converted + raw (812 items) | unverified |
| VisualWebArena | P2:discussed | Koh et al., 2024 (survey in-text citation) | — | — | https://github.com/web-arena-x/visualwebarena | — | converted + raw (910 items) | unverified |
| Mind2Web | P2:discussed | Deng et al., 2023 (survey in-text citation) | — | — | https://huggingface.co/datasets/osunlp/Mind2Web | — | converted (1009 items) | unverified |
| AndroidWorld | P2:discussed | Rawles et al., 2024 (survey in-text citation) | — | — | https://github.com/google-research/android_world | — | converted + raw (116 items) | unverified |
| OdysseyBench | P2:discussed | Wang et al., 2025 (survey in-text citation) | — | — | https://github.com/microsoft/OdysseyBench | — | converted + raw (602 items) | unverified |
| OfficeBench | P2:discussed | Wang et al., 2024 (survey in-text citation) | — | — | https://github.com/zlwang-cs/OfficeBench | — | converted + raw (300 items) | unverified |
| OS-Marathon | P2:discussed | Wu et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/jinggogogo/os-marathon-VMs | — | fetch script only | unverified |
| WeaveBench | P2:discussed | Li et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/wanlilll/WeaveBench | — | converted + raw (164 items) | unverified |
| CUA-Universe | P2:discussed | Shi et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/tingtingg/CUA-Universe | — | fetch script only | unverified |
| MCPWorld | P2:discussed | Yan et al., 2025 (survey in-text citation) | — | — | https://huggingface.co/datasets/SAAgent/MCPWorld | — | converted + raw (171 items) | unverified |
| AgentGym | P2:discussed | Xi et al. (survey in-text citation; year not captured) | — | — | https://huggingface.co/datasets/AgentGym/AgentEval | — | raw only | unverified |
| LoCoMo | P2:discussed | Maharana et al., 2024 (survey in-text citation) | — | — | https://github.com/snap-research/locomo (data/locomo10.json) | — | converted + raw (1986 items) | unverified |
| LongMemEval | P2:discussed | Wu et al., 2025 (survey in-text citation) | — | — | https://huggingface.co/datasets/xiaowu0162/longmemeval (split: longmemeval_oracle) | — | converted + raw (500 items) | unverified |
| LongMemEval-V2 | P2:discussed | Wu et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/xiaowu0162/longmemeval-v2 (questions.jsonl) | — | converted + raw (451 items) | unverified |
| MemoryAgentBench | P2:discussed | Hu et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/ai-hyz/MemoryAgentBench | — | converted (146 items) | unverified |
| Mem-Gallery | P2:discussed | Bei et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/Ethan-Bei/Mem-Gallery (data/dialog/*.json) | — | converted + raw (1711 items) | unverified |
| Memora | P2:discussed | Uddin et al., 2026 (survey in-text citation) | — | Forgetting-Aware Memory Accuracy | https://github.com/geniesinc/Memora (data/<period>/<persona>/evaluation_questions_<persona>.json) | — | converted + raw (600 items) | unverified |
| PERMA | P2:discussed | — | — | — | https://huggingface.co/datasets/ustclsc/PERMA (test split) | — | converted (1094 items) | unverified |
| LongBench | P2:discussed | Bai et al., 2024 (survey in-text citation) | — | — | https://huggingface.co/datasets/zai-org/LongBench (data.zip) | — | fetch script only | unverified |
| RULER | P2:discussed | Hsieh et al., 2024 (survey in-text citation) | — | — | https://huggingface.co/datasets/simonjegou/ruler (config 4096, test split) | — | converted (6500 items) | unverified |
| MileBench | P2:discussed | Song et al., 2024 (survey in-text citation) | — | — | https://huggingface.co/datasets/FreedomIntelligence/MileBench (MileBench_part*.tar.gz) | — | fetch script only | unverified |
| MMNeedle | P2:discussed | Wang et al., 2025 (survey in-text citation) | — | — | https://huggingface.co/datasets/Wang-ML-Lab/MMNeedle (data/metadata_stitched.zip) | — | converted + raw (70000 items) | unverified |
| OP-Bench | P2:discussed | Hu et al., 2026 (survey in-text citation) | — | — | https://github.com/yulinlp/OP-Bench (data/locomo10_overpersonalized.json) | — | converted + raw (838 items) | unverified |
| VitaBench / VitaBench 2.0 | P2:discussed | VitaBench 2.0: Chen et al., 2026 (survey in-text citation); 1.0 citation not captured | — | Update accuracy, Obsolete-information reuse, Inappropriate personalization (as relevant measures named by the survey) | https://huggingface.co/datasets/meituan-longcat/VitaBench (tasks_en.json ×4 域) + https://huggingface.co/datasets/meituan-longcat/VitaBench-2.0 | — | converted + raw (456 items) | unverified |
| RealPref | P2:discussed | Guo et al., 2026 (survey in-text citation) | — | — | https://github.com/GG14127/RealPref (test_data/user/<id>/) | — | converted (1000 items) | unverified |
| PlanBench | P2:discussed | Valmeekam et al., 2023 (survey in-text citation) | — | Valid Plan Rate, Goal Achievement Rate, Violated preconditions / inapplicable actions | https://huggingface.co/datasets/tasksource/planbench | — | converted (11113 items) | unverified |
| Natural Plan | P2:discussed | Zheng et al., 2024 (survey in-text citation) | — | Solve Rate | https://github.com/google-deepmind/natural-plan (data/*.json) | — | converted (3600 items) | unverified |
| WorFBench | P2:discussed | Qiao et al., 2025 (survey in-text citation) | — | — | https://huggingface.co/datasets/zjunlp/WorFBench_test | — | converted (2146 items) | unverified |
| Agent Planning Benchmark | P2:discussed | — | — | Plan Correctness, Plan Grade | https://huggingface.co/datasets/Mikivis/AgentPlanningbBenchmark (data/<split>.jsonl)；代码仓 https://github.com/Mikivishy/AgentPlanningBenchmark | — | converted (4209 items) | unverified |
| Flex TravelPlanner (TravelPlanner family) | P2:discussed | Oh et al., 2025 (survey in-text citation) | — | — | https://github.com/juhyunohh/FlexTravelBench (implement/agents/evaluation/database/) | — | converted + raw (455 items) | unverified |
| AdaPlanBench | P2:discussed | Liu et al., 2026 (survey in-text citation) | — | Final Accuracy, Valid Plan Rate, Interaction turns, Repeated violations of previously disclosed constraints | https://huggingface.co/datasets/JiayuJeff/AdaPlanBench (adaplanbench_queries.json) | — | converted + raw (307 items) | unverified |
| TripTide | P2:discussed | — | — | — | 论文：Karmakar et al., ACL 2026 Findings (aclanthology 2026.findings-acl.2002)；论文脚注给出的代码仓 https://github.com/Priyanshu-Karmakar123/TripTide-Disruption-aware-Planning | — | paper only | unverified |
| AI Idea Bench | P2:discussed | Qiu et al., 2025 (survey in-text citation) | — | Novelty, Feasibility, Alignment with target-paper ideas | https://huggingface.co/datasets/yanshengqiu/AI_Idea_Bench_2025 (test split) | — | converted (3495 items) | unverified |
| HypoBench | P2:discussed | Liu et al., 2026 (survey in-text citation) | — | Practical utility, Generalizability, Discovery rate | https://github.com/ChicagoHAI/HypoBench-datasets | — | converted (202 items) | unverified |
| RQ-Bench | P2:discussed | Sinhahajari et al., 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/declare-lab/rq-bench (config: questions, test split) | — | converted (100 items) | unverified |
| RINoBench | P2:discussed | Schopf & Färber, 2026 (survey in-text citation) | — | — | https://huggingface.co/datasets/TimSchopf/RINoBench (test split) | — | converted (277 items) | unverified |
| LAB-Bench | P2:discussed | Laurent et al., 2024 (survey in-text citation) | — | — | https://github.com/Future-House/LAB-Bench (各子集 *-public.jsonl 与 *-openanswer.jsonl) | — | converted + raw (2027 items) | unverified |
| MedAgentBench | P2:discussed | Jiang et al., 2025 (survey in-text citation) | — | — | https://github.com/stanfordmlgroup/MedAgentBench (data/medagentbench/test_data_v2.json) | — | converted + raw (300 items) | unverified |
| LegalAgentBench | P2:discussed | Li et al., 2025 (survey in-text citation) | — | — | https://github.com/CSHaitao/LegalAgentBench (data/dataset.json) | — | converted + raw (300 items) | unverified |
| MASLegalBench | P2:discussed | Jing et al., 2025 (survey in-text citation) | — | — | https://github.com/HKUST-KnowComp/MASLegalBench (dataset/train/) | — | raw only | unverified |
| BEHAVIOR Challenge | P2:discussed | 2025 BEHAVIOR Challenge (survey discussion) | 50 long-horizon household tasks (2025 challenge, per the survey) | Full-task success rate | https://huggingface.co/datasets/behavior-1k/2025-challenge-task-instances (test split) | — | converted (50 items) | unverified |
| LongAct | P2:discussed | Larchenko et al., 2025 (survey in-text citation) | — | Full-task success rate | 论文：Zhu et al., "When Robots Do the Chores" (arXiv:2605.14504)；项目页经论文链接 | — | paper only | unverified |
| MultiWOZ | P2:discussed | Budzianowski et al., 2020 (survey in-text citation) | — | — | https://github.com/budzianowski/multiwoz (data/MultiWOZ_2.2/test/) | — | converted + raw (1000 items) | unverified |
| NASA-TLX | P2:discussed | Hart & Staveland, 1988 | — | Subjective workload score | Hart & Staveland, 1988 | — | not a dataset | unverified |
| SUS (System Usability Scale) | P2:discussed | — | — | — | Brooke, 1996 | — | not a dataset | unverified |
| UEQ (User Experience Questionnaire) | P2:discussed | — | — | — | Laugwitz et al., 2008 | — | not a dataset | unverified |
| Text2CAD-Bench | P2:cited_in_references | — | — | — | https://huggingface.co/datasets/AICAD/Text2CAD-Bench (release.csv) | — | converted + raw (151 items) | unverified |
| ST-WebAgentBench | P2:cited_in_references | — | — | — | https://github.com/segev-shlomov/ST-WebAgentBench | — | converted + raw (3057 items) | unverified |
| SafeAgentBench | P2:cited_in_references | — | — | — | https://github.com/shengyin1224/SafeAgentBench (dataset/safe_detailed_1009.jsonl, unsafe_detailed_1009.jsonl) | — | converted + raw (600 items) | unverified |
| TomBench | P2:cited_in_references | — | — | — | https://github.com/zhchen18/ToMBench (data/*.jsonl) | — | converted + raw (2860 items) | unverified |
| GAIA | P2:cited_in_references | — | — | — | https://huggingface.co/datasets/gaia-benchmark/GAIA | — | download failed | unverified |
| ProVoice-Bench | P2:cited_in_references | — | — | — | https://huggingface.co/datasets/overji/ProVoice-Bench | — | converted + raw (1182 items) | unverified |
| AgentWebBench | P2:cited_in_references | — | — | — | https://github.com/cxcscmu/AgentWebBench | — | converted + raw (1019 items) | unverified |

Plus this project's own **nano-proactivity-eval** (53 L1 + 7 L2 items,
bundled in `seed/`; source paper: this repository's feat-852 change unit;
license MIT; verification: verified).

## Citation and acknowledgements

If you use the catalog or the unified format, please cite the two source
papers and the individual benchmarks you use:

- Bei et al., *Prospective Memory for Proactive LLM Agents*, arXiv:2611.05731.
- Yang et al., *Proactive AI for Superintelligent Agents* (project page above).
- PM-Bench: Liu & Gabriel, COLM 2026, arXiv:2607.12385.
- ProactiveBench: Lu et al., *Proactive Agent*, ICLR 2025, arXiv:2410.12361.
- TriggerBench: Zhang et al., EMNLP 2026, arXiv:2606.23459.
- ProAgentBench: Tang et al., 2026, arXiv:2602.04482.

All benchmark names and descriptions belong to their respective authors;
this suite is a catalog and interchange format, not a claim on their data.

## License

Code, catalog metadata, schema, and the bundled seed dataset in this
directory are released under the MIT License (same as this repository).
Third-party benchmark data bundled under `benchmarks/` or linked from
the catalog remains under its own upstream licenses and terms (recorded
per benchmark in `catalog.json`); nothing here changes or relicenses
it.
