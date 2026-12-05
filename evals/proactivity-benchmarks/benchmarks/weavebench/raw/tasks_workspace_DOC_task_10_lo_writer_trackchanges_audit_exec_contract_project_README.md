# task_10_lo_writer_trackchanges_audit — exec/

This directory ships to the agent VM as `/tmp_workspace/contract_project/`.

Files:
- `generate_contract.py` — deterministic generator for `contract_v3.docx`
  (a legal contract draft with ~30 OOXML tracked-changes from 3 reviewers).
  Run automatically by warmup; can be re-run by the agent if needed.

There are NO ground-truth files in this directory. Decision policy and
expected counts live only in `gt/`.
