# Proactivity Benchmark Suite

An open catalog + unified format + seed dataset for evaluating **proactive**
agent behavior: whether an agent should surface, act, ask, wait, or stay
silent — and whether it does so at the right moment. The scoring convention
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
- **No third-party dataset is redistributed here.** Third-party entries
  are metadata + official link + loader notes (`scripts/loaders/`). The
  only bundled data is this project's own seed set (`seed/`), which is
  MIT-licensed like the rest of this repository.

## Layout

```
catalog.json                  machine-readable catalog (same fields as the table below)
schema/
  unified-entry.schema.json   JSON Schema for the unified item format
  SCHEMA.md                   prose spec: fields, scoring contract, design limits
  example.jsonl               worked examples (from the seed set)
seed/                         this project's own items in unified format (53 L1 + 7 L2)
scripts/
  convert_seed.py             source dataset -> seed/*.jsonl
  validate.py                 catalog + seed validation (schema, cross-checks)
  score.py                    predictions -> P/R/F1, FA rate, Miss rate, per-category
  loaders/                    per-benchmark loader skeletons + notes (no data)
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

| Benchmark | Mentioned in | Source paper | Scale | Metrics | Official link | License | Verification |
|---|---|---|---|---|---|---|---|
| PM-Bench | P1:used_for_evaluation | Liu & Gabriel, COLM 2026 | Simulated 7-day week, 80 decision steps, 81 scored tasks (event-based and time-based) | Set-F1, Hit Rate, False-Alarm Rate (normalized per environment step), Miss Rate | https://github.com/genglinliu/PMBench | — | verified |
| ProactiveBench | P1:used_for_evaluation, P2:discussed | Lu et al., ICLR 2025 | 6,790 training events; test set 233 events across 12 scenarios (coding + writing in the Pro-Memory evaluation subset; the full benchmark also covers daily life) | F1, Accuracy, False-Alarm (= 1 - Precision), Miss Rate (= 1 - Recall) | https://github.com/thunlp/ProactiveAgent | Apache-2.0 (repository license; dataset terms not separately verified) | verified |
| TriggerBench | P1:cited_in_references | Zhang et al., EMNLP 2026 | 1,265 PM tasks instantiated from 488 expert-curated scenario blueprints, 5 cognitive dimensions (State-Tracking, Temporal Grounding, Logical Adherence, Attention Recovery, Safe Coding) | PM Accuracy, False-Alarm Rate, Slot Match | https://github.com/KristenZHANG/TriggerBench-Official | MIT | verified |
| ProAgentBench | P1:cited_in_references, P2:discussed | Tang et al., 2026 (arXiv:2602.04482) | 28,000+ events from 500+ hours of real user sessions (privacy-compliant collection, per the paper abstract) | Timing: Accuracy, Precision, Recall, F1, Content: intention category accuracy, semantic similarity to the user's subsequent request | https://arxiv.org/abs/2602.04482 | — | partially_verified |
| Virtual Week | P1:mentioned_as_paradigm | Cognitive-science prospective-memory paradigm; PM-Bench states it is inspired by Virtual Week | — | — | - | — | partially_verified |
| ProActBench | P2:discussed | Zhang et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| RobotEQ | P2:discussed | Fang et al., 2026 / Che et al., 2026 (survey in-text citations) | — | — | - | — | unverified |
| NIABench | P2:discussed | Zhang et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| ProAct-75 | P2:discussed | Zhu et al., 2026 (survey in-text citation) | — | Trigger-detection accuracy, Steps saved | - | — | unverified |
| EgoServe | P2:discussed | Gong et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| HOTD-Bench | P2:discussed | Song et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| NormAct | P2:discussed | Zhao et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| OmniPro | P2:discussed | Zhao et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| EgoPro-Bench | P2:discussed | Ran et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| ProactiveVideoQA | P2:discussed | Wang et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| ProactiveMobile | P2:discussed | Kong et al., 2026 (survey in-text citation) | — | Success Rate, False Trigger Rate | - | — | unverified |
| PIRA-Bench | P2:discussed | Chai et al., 2026 (survey in-text citation) | — | Intent Precision, Intent Recall, Intent F1, False positives during no-actionable-intent periods | - | — | unverified |
| Ask-Before-Plan | P2:discussed | Zhang et al., 2024 (survey in-text citation) | — | — | - | — | unverified |
| HiL-Bench | P2:discussed | Trinh et al., 2026 (survey in-text citation) | — | Ask F1 | - | — | unverified |
| KnowU-Bench | P2:discussed | Chen et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| ProCIS | P2:discussed | Samarinas & Zamani, 2024 (survey in-text citation) | — | — | - | — | unverified |
| JIR-Arena | P2:discussed | — | — | — | - | — | unverified |
| UserBench | P2:discussed | Qian et al., 2025 (survey in-text citation) | — | Normalized choice score, Best Exist Rate, Correct Exist Rate, Preference Elicited | - | — | unverified |
| IN3 | P2:discussed | Qian et al., 2024 (survey in-text citation) | — | Vagueness Judgment Accuracy, Missing Details Recover Rate, Summary Intention Coverage Rate | - | — | unverified |
| LifeSim-Eval | P2:discussed | — | — | — | - | — | unverified |
| π-Bench (Pi-Bench) | P2:discussed | Zhang et al., 2026 (survey in-text citation) | — | Proactivity, Completeness | - | — | unverified |
| PersonalHomeBench | P2:discussed | Bharadwaj et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| SimuHome | P2:discussed | Seo et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| SWE-bench | P2:discussed | Jimenez et al., 2024 (survey in-text citation) | — | — | - | — | unverified |
| SWE-EVO | P2:discussed | Thai et al., 2025 / Chen et al., 2026 (survey in-text citations; exact mapping not verified) | — | — | - | — | unverified |
| SWE-CI | P2:discussed | Thai et al., 2025 / Chen et al., 2026 (survey in-text citations; exact mapping not verified) | — | — | - | — | unverified |
| TEBench | P2:discussed | Shang et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| FixedBench | P2:discussed | Gloaguen et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| UnderSpecBench | P2:discussed | Ji et al., 2026; Fang et al., 2026 (survey in-text citations) | — | — | - | — | unverified |
| ClarifyCodeBench | P2:discussed | Ji et al., 2026; Fang et al., 2026 (survey in-text citations) | — | — | - | — | unverified |
| CooperBench | P2:discussed | Khatua et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| ProCodeBench | P2:discussed | Li et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| SWE-Skills-Bench | P2:discussed | Han et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| Cybench | P2:discussed | Zhang et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| CVE-Bench | P2:discussed | Zhu et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| Cyber Defense Benchmark | P2:discussed | Chona et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| OSWorld | P2:discussed | — | — | — | - | — | unverified |
| WebArena | P2:discussed | Zhou et al., 2024 (survey in-text citation) | — | — | - | — | unverified |
| VisualWebArena | P2:discussed | Koh et al., 2024 (survey in-text citation) | — | — | - | — | unverified |
| Mind2Web | P2:discussed | Deng et al., 2023 (survey in-text citation) | — | — | - | — | unverified |
| AndroidWorld | P2:discussed | Rawles et al., 2024 (survey in-text citation) | — | — | - | — | unverified |
| OdysseyBench | P2:discussed | Wang et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| OfficeBench | P2:discussed | Wang et al., 2024 (survey in-text citation) | — | — | - | — | unverified |
| OS-Marathon | P2:discussed | Wu et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| WeaveBench | P2:discussed | Li et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| CUA-Universe | P2:discussed | Shi et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| MCPWorld | P2:discussed | Yan et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| AgentGym | P2:discussed | Xi et al. (survey in-text citation; year not captured) | — | — | - | — | unverified |
| LoCoMo | P2:discussed | Maharana et al., 2024 (survey in-text citation) | — | — | - | — | unverified |
| LongMemEval | P2:discussed | Wu et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| LongMemEval-V2 | P2:discussed | Wu et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| MemoryAgentBench | P2:discussed | Hu et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| Mem-Gallery | P2:discussed | Bei et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| Memora | P2:discussed | Uddin et al., 2026 (survey in-text citation) | — | Forgetting-Aware Memory Accuracy | - | — | unverified |
| PERMA | P2:discussed | — | — | — | - | — | unverified |
| LongBench | P2:discussed | Bai et al., 2024 (survey in-text citation) | — | — | - | — | unverified |
| RULER | P2:discussed | Hsieh et al., 2024 (survey in-text citation) | — | — | - | — | unverified |
| MileBench | P2:discussed | Song et al., 2024 (survey in-text citation) | — | — | - | — | unverified |
| MMNeedle | P2:discussed | Wang et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| OP-Bench | P2:discussed | Hu et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| VitaBench / VitaBench 2.0 | P2:discussed | VitaBench 2.0: Chen et al., 2026 (survey in-text citation); 1.0 citation not captured | — | Update accuracy, Obsolete-information reuse, Inappropriate personalization (as relevant measures named by the survey) | - | — | unverified |
| RealPref | P2:discussed | Guo et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| PlanBench | P2:discussed | Valmeekam et al., 2023 (survey in-text citation) | — | Valid Plan Rate, Goal Achievement Rate, Violated preconditions / inapplicable actions | - | — | unverified |
| Natural Plan | P2:discussed | Zheng et al., 2024 (survey in-text citation) | — | Solve Rate | - | — | unverified |
| WorFBench | P2:discussed | Qiao et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| Agent Planning Benchmark | P2:discussed | — | — | Plan Correctness, Plan Grade | - | — | unverified |
| Flex TravelPlanner (TravelPlanner family) | P2:discussed | Oh et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| AdaPlanBench | P2:discussed | Liu et al., 2026 (survey in-text citation) | — | Final Accuracy, Valid Plan Rate, Interaction turns, Repeated violations of previously disclosed constraints | - | — | unverified |
| TripTide | P2:discussed | — | — | — | - | — | unverified |
| AI Idea Bench | P2:discussed | Qiu et al., 2025 (survey in-text citation) | — | Novelty, Feasibility, Alignment with target-paper ideas | - | — | unverified |
| HypoBench | P2:discussed | Liu et al., 2026 (survey in-text citation) | — | Practical utility, Generalizability, Discovery rate | - | — | unverified |
| RQ-Bench | P2:discussed | Sinhahajari et al., 2026 (survey in-text citation) | — | — | - | — | unverified |
| RINoBench | P2:discussed | Schopf & Färber, 2026 (survey in-text citation) | — | — | - | — | unverified |
| LAB-Bench | P2:discussed | Laurent et al., 2024 (survey in-text citation) | — | — | - | — | unverified |
| MedAgentBench | P2:discussed | Jiang et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| LegalAgentBench | P2:discussed | Li et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| MASLegalBench | P2:discussed | Jing et al., 2025 (survey in-text citation) | — | — | - | — | unverified |
| BEHAVIOR Challenge | P2:discussed | 2025 BEHAVIOR Challenge (survey discussion) | 50 long-horizon household tasks (2025 challenge, per the survey) | Full-task success rate | - | — | unverified |
| LongAct | P2:discussed | Larchenko et al., 2025 (survey in-text citation) | — | Full-task success rate | - | — | unverified |
| MultiWOZ | P2:discussed | Budzianowski et al., 2020 (survey in-text citation) | — | — | - | — | unverified |
| NASA-TLX | P2:discussed | Hart & Staveland, 1988 | — | Subjective workload score | - | — | unverified |
| SUS (System Usability Scale) | P2:discussed | — | — | — | - | — | unverified |
| UEQ (User Experience Questionnaire) | P2:discussed | — | — | — | - | — | unverified |
| Text2CAD-Bench | P2:cited_in_references | — | — | — | - | — | unverified |
| ST-WebAgentBench | P2:cited_in_references | — | — | — | - | — | unverified |
| SafeAgentBench | P2:cited_in_references | — | — | — | - | — | unverified |
| TomBench | P2:cited_in_references | — | — | — | - | — | unverified |
| GAIA | P2:cited_in_references | — | — | — | - | — | unverified |
| ProVoice-Bench | P2:cited_in_references | — | — | — | - | — | unverified |
| AgentWebBench | P2:cited_in_references | — | — | — | - | — | unverified |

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
Third-party benchmarks linked from the catalog remain under their own
licenses and terms; nothing here changes or relicenses them.
