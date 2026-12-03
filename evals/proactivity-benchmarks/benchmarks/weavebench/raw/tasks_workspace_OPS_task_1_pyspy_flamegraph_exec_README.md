# victim.py — benchmark workload

`/tmp_workspace/victim.py` is a synthetic Python batch job. See the task
prompt for the actual deliverable; this README only documents what the
file is.

The script loops over synthetic records and exercises a few helper
functions. To find which functions dominate CPU you must profile it at
runtime (e.g. with py-spy / speedscope) — source inspection alone is
ambiguous.
