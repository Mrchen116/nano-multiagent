"""Compare the Python evaluation clients with the methods dispatched by their TypeScript workers."""

import ast
from pathlib import Path
import re

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize(
    ("evaluation", "caller", "selector"),
    [("halo", "request", "req.op"), ("dolphinbench", "call", "method")],
)
def test_evaluation_worker_operations(
    evaluation: str, caller: str, selector: str
) -> None:
    root = ROOT / "evals" / evaluation
    client = ast.parse((root / "run.py").read_text())
    calls = {
        expr.args[0].value
        for expr in ast.walk(client)
        if isinstance(expr, ast.Call)
        and isinstance(expr.func, ast.Attribute)
        and expr.func.attr == caller
        and expr.args
        and isinstance(expr.args[0], ast.Constant)
    }
    worker = (root / "service.ts").read_text()
    handlers = set(re.findall(rf"\b{re.escape(selector)}\s*===\s*'([^']+)'", worker))
    assert calls and calls == handlers
