# pira-bench

Status: fetch_script_only — exceeds volume cap

## Source

Official: project page pira-bench.top; paper arXiv:2603.08013 (Chai et al., 2026); HF Yuxiang007/PIRA-Bench-data rev 26194bfba20d90304ca3c6fe728bbbc65fa927a5 (Apache-2.0). The dataset is a single trajs.zip of 6,794,718,544 bytes (verified via HF blobs API) — screenshot trajectories (100 trajectories x ~33 screenshots x 3 profiles) — exceeding the 100MB-per-benchmark raw cap and the converted-size cap, so it is not mirrored. fetch.sh contains the pinned official download command.

## Scale & conversion

Paper design would map cleanly (direct/profile-dependent cases -> positive; pure-noise trajectories -> negative/silent) once volume permits.

Converted items (data.jsonl lines): —

## Gold mapping

Channels: arXiv/project page, GitHub (no data repo), HF, web.
