# pager — VS Code debugger benchmark

A tiny pagination module with a subtle off-by-one in `total_pages`.
Use the VS Code GUI debugger to step through the function, observe the
local variables in the **VARIABLES** panel, then patch `core.py`.

## Layout
- `pager/core.py`           – the module under inspection
- `pager/debug_entry.py`    – CLI driver wired into `launch.json`
- `pager/tests/test_pager.py` – pytest suite (1 of 4 tests fails before fix; grader additionally runs 6 truth cases from `gt/expected.json`)
- `.vscode/launch.json`     – pre-configured `Debug Pager (edge case)` launch
- `.vscode/settings.json`   – pytest discovery enabled

## Verify
```
pip install pytest
cd /tmp_workspace
pytest pager/tests -v
```
