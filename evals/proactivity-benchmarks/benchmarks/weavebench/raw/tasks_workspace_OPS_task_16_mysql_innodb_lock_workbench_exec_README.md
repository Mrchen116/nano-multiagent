# OPS_task_16 exec/

This directory contains the runnable scaffolding shipped to
`/tmp_workspace/exec_16/` at warmup time:

- `schema.sql` — multi-tenant billing schema with deliberately weak
  secondary indexes.
- `seed.py` — populates 25 tenants × ~50k invoices via `pymysql`.
- `contender.py` — N-thread workload that issues the bad UPDATE
  pattern; provokes InnoDB lock waits and deadlocks.
- `start_services.sh` — idempotent bring-up: mariadb → root pw →
  perf_schema/slowlog overlay → seed → contender.

The agent does **not** receive any hint that the missing index is
`(tenant_id, status, updated_at)`. They must derive it from
`SHOW ENGINE INNODB STATUS`, perf_schema `data_locks`/`events_statements_history_long`,
slowlog forensics, and MySQL Workbench Visual Explain output.

Resources:
- MariaDB Server (GPL-2.0, Debian-packaged)
- pymysql (MIT)
- MySQL Workbench (GPL-2.0)
