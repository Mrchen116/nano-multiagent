# Fixture for DAV_task_12_airflow_dag_sla_gantt

This directory becomes `/tmp_workspace/` inside the VM. The warmup script
copies `dags/etl_orders_v3.py` and `airflow.cfg` into
`$AIRFLOW_HOME=/tmp_workspace/airflow_home/` and starts:

- `airflow scheduler` (background)
- `airflow webserver --port 8780` (background)
- A Python helper that triggers two manual DAG-runs back-to-back so the
  agent has at least one Gantt-view-visible SLA miss before they start.

## Real-resource provenance

- DAG skeleton sourced and adapted from
  https://github.com/apache/airflow/blob/2.9.2/airflow/example_dags/tutorial.py
  (Apache-2.0). 12 tasks chosen to make Gantt panel non-trivial.
- Fault pattern (every-other-hour slow upstream causing SLA miss) modelled
  after the public Airflow issue
  https://github.com/apache/airflow/issues/30231 (May 2023, "intermittent
  SLA miss visible only in Gantt").

## What the agent should NEVER read here
There is **no** `expected.json`, **no** "FIX:" comment, **no** explicit
mapping from symptom to root cause inside this directory. All ground truth
lives in `../gt/`, which is grader-only.
