"""Evaluation worker wire parity and shared PA runtime assembly contracts."""

import ast
from pathlib import Path
import re

import pytest

ROOT = Path(__file__).resolve().parents[2]
_PA_HOST_ENTRYPOINTS = (
    ROOT / "apps/node/src/main.ts",
    ROOT / "evals/pa-eval-rig.ts",
    ROOT / "evals/dolphinbench/service.ts",
    ROOT / "evals/owner-chat-product.ts",
)
_PA_SHARED_RIG_CONSUMERS = (
    ROOT / "evals/halo/service.ts",
    ROOT / "evals/triggerbench/service.ts",
)
_BARE_PA_CONSTRUCTOR_RE = re.compile(
    r"\bnew\s+(?:GlobalAgent|TaskContext|TaskExecution|ProactiveCoordinator)\s*\("
)
_JS_TS_SUFFIXES = frozenset({".ts", ".tsx", ".js", ".mjs"})
_COMMENT_OR_STRING_RE = re.compile(
    r"""
    (?P<string>
        "(?:\\.|[^"\\])*"
        | '(?:\\.|[^'\\])*'
        | `(?:\\.|[^`\\])*`
    )
    | (?P<block_comment>/\*[\s\S]*?\*/)
    | (?P<line_comment>//[^\n]*)
    """,
    re.VERBOSE,
)


def _strip_js_comments(source: str) -> str:
    """Strip JS/TS single-line and block comments while preserving string literals."""

    def _replace(match: re.Match[str]) -> str:
        if match.group("string") is not None:
            return match.group("string")
        return "\n" * match.group(0).count("\n")

    return _COMMENT_OR_STRING_RE.sub(_replace, source)


def _iter_non_test_eval_scripts() -> list[Path]:
    evals_root = ROOT / "evals"
    files: list[Path] = []
    for path in sorted(evals_root.rglob("*")):
        if not path.is_file() or path.suffix not in _JS_TS_SUFFIXES:
            continue
        rel_parts = path.relative_to(evals_root).parts
        if "tests" in rel_parts or "node_modules" in rel_parts or "dist" in rel_parts:
            continue
        if ".test." in path.name or ".spec." in path.name:
            continue
        files.append(path)
    return files


@pytest.mark.parametrize(
    ("evaluation", "caller", "selector"),
    [
        ("halo", "request", "req.op"),
        ("triggerbench", "request", "req.op"),
        ("dolphinbench", "call", "method"),
    ],
)
def test_evaluation_worker_operations(
    evaluation: str, caller: str, selector: str
) -> None:
    root = ROOT / "evals" / evaluation
    run_source = (root / "run.py").read_text(encoding="utf-8")
    sources = [run_source]
    if "eval_common" in run_source:
        sources.append((ROOT / "evals" / "eval_common.py").read_text(encoding="utf-8"))
    calls = {
        expr.args[0].value
        for src in sources
        for expr in ast.walk(ast.parse(src))
        if isinstance(expr, ast.Call)
        and isinstance(expr.func, ast.Attribute)
        and expr.func.attr == caller
        and expr.args
        and isinstance(expr.args[0], ast.Constant)
    }
    worker = (root / "service.ts").read_text(encoding="utf-8")
    handlers = set(re.findall(rf"\b{re.escape(selector)}\s*===\s*'([^']+)'", worker))
    assert calls and calls == handlers


def test_pa_hosts_use_shared_runtime_assembly() -> None:
    """Production Node and offline eval hosts must assemble PA through assemblePersonalAssistantRuntime."""
    scan_targets = [ROOT / "apps/node/src/main.ts", *_iter_non_test_eval_scripts()]
    bare_violations: list[str] = []
    for path in scan_targets:
        stripped = _strip_js_comments(path.read_text(encoding="utf-8"))
        for match in _BARE_PA_CONSTRUCTOR_RE.finditer(stripped):
            line = stripped.count("\n", 0, match.start()) + 1
            rel = path.relative_to(ROOT)
            bare_violations.append(f"{rel}:{line}: {match.group(0).strip()}")

    missing_shared: list[str] = []
    for path in _PA_HOST_ENTRYPOINTS:
        stripped = _strip_js_comments(path.read_text(encoding="utf-8"))
        if "assemblePersonalAssistantRuntime(" not in stripped:
            missing_shared.append(str(path.relative_to(ROOT)))

    missing_rig_delegation: list[str] = []
    for path in _PA_SHARED_RIG_CONSUMERS:
        stripped = _strip_js_comments(path.read_text(encoding="utf-8"))
        if "launchPaEvalRig(" not in stripped:
            missing_rig_delegation.append(str(path.relative_to(ROOT)))

    assert not bare_violations, (
        "PA hosts must use assemblePersonalAssistantRuntime instead of bare core constructors:\n  "
        + "\n  ".join(bare_violations)
    )
    assert not missing_shared, (
        "Expected PA host entrypoints to call assemblePersonalAssistantRuntime:\n  "
        + "\n  ".join(missing_shared)
    )
    assert not missing_rig_delegation, (
        "Expected shared-rig evaluation workers to delegate via launchPaEvalRig:\n  "
        + "\n  ".join(missing_rig_delegation)
    )
