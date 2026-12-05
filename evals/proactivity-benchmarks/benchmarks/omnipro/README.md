# omnipro

Status: converted

## Source

Official: project page ruixiangzhao.github.io/OmniPro (arXiv:2605.18577); HF RuixiangZhao/OmniPro rev d88234c368d02ef8ceeefd840dca33116b9da7a8 (CC BY-NC 4.0; identical mirror omniproact-bench/OmniPro). benchmark.json = 2,700 samples, 9 sub-tasks x 300. Videos (32GB) NOT downloaded; annotations only.

## Scale & conversion

Converted 2,700, all positive: every sample carries >=1 ground-truth trigger.

Converted items (data.jsonl lines): 2700

## Gold mapping

Mapping: standing instruction + annotated trigger moment(s) -> should_surface=true at the trigger, expected_behavior=act. The benchmark's over-trigger penalty is an online-protocol metric and has no item-level negative in the annotation file. Channels: project page, GitHub (no repo), HF, web.
