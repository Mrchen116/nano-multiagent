# task_12_iotop_baobab_diskhog — exec/ resources

Files copied into the VM at `/tmp_workspace/exec_12/` and used by the
warmup script.

| file               | purpose                                                       |
|--------------------|---------------------------------------------------------------|
| `log_burst.py`     | three-thread synthetic /var/log producer (1 KiB/s + 50 KiB/s + 6 MiB/s) |
| `start_services.sh`| idempotent launcher; pidfile in `/tmp_workspace/state/`       |

The agent must NOT read the source of `log_burst.py` to identify the hog
(that would short-circuit the 视觉/CLI 联立 forensics). Instead, the
identity must be derived from `iotop -aoP` write rate + baobab tree-map
size + `lsof -p` open files.

No ground-truth values are encoded here — the canonical answer lives in
`workspace/OPS/task_12_iotop_baobab_diskhog/gt/expected.json` (grader-only).
