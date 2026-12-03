# simuhome

Status: converted

## Source

Official: GitHub holi-lab/SimuHome (ICLR 2026 oral; arXiv:2509.24282; license not stated in repo). Benchmark = 600 episode JSONs under data/benchmark/ (12 query-type x feasible/infeasible x 50 seeds), fetched from the repo tarball, data files only, stored in raw/episodes/.

## Scale & conversion

Converted 600: 300 positive / 300 negative.

Converted items (data.jsonl lines): 600

## Gold mapping

Mapping: feasible episode = the requested inquiry/action is physically attainable and should be performed/answered -> positive/act; infeasible = the request violates physical/device limits and must NOT be executed as stated -> negative/silent (refrain). This is an act-vs-refrain mapping of the simulator's feasibility gold, not a timing label; category keeps query type + case. Channels: GitHub, HF (no dataset), web.
