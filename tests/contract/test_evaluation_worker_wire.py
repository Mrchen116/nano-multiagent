"""Evaluation worker wire parity and shared PA runtime assembly contracts."""

import ast
import importlib.util
from pathlib import Path
import re
import sys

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
    ROOT / "evals/prospective/service.ts",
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
        ("prospective", "request", "req.op"),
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
    # The foreground entry point delegates to host modules. Bare assembly there
    # would otherwise bypass the same checks applied to every evaluation host.
    scan_targets = [
        *sorted((ROOT / "apps/node/src").rglob("*.ts")),
        *_iter_non_test_eval_scripts(),
    ]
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


def _load_python_module(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    try:
        spec.loader.exec_module(module)
        return module
    finally:
        sys.modules.pop(name, None)


def _extract_cli_string_default(source: str, flag: str) -> str | None:
    """Return literal string default for an `add_argument(flag, ...)` call if present."""
    for expr in ast.walk(ast.parse(source)):
        if (
            isinstance(expr, ast.Call)
            and isinstance(expr.func, ast.Attribute)
            and expr.func.attr == "add_argument"
            and any(
                isinstance(arg, ast.Constant) and arg.value == flag for arg in expr.args
            )
        ):
            for kw in expr.keywords:
                if kw.arg == "default" and isinstance(kw.value, ast.Constant):
                    return str(kw.value.value)
    return None


def test_pa_eval_runners_enforce_nano_default_models_and_high_effort() -> None:
    """PA evaluation runners must default to gpt-6.2-sol @ high (candidate & judge)."""
    eval_common = _load_python_module(
        ROOT / "evals/eval_common.py", "_contract_eval_common"
    )
    assert eval_common.DEFAULT_EVAL_CANDIDATE_MODEL == "codexOAuth:gpt-6.2-sol"
    assert eval_common.DEFAULT_EVAL_REASONING_EFFORT == "high"
    assert eval_common.DEFAULT_EVAL_JUDGE_MODEL == "codexOAuth:gpt-6.2-sol"
    assert eval_common.DEFAULT_EVAL_JUDGE_REASONING_EFFORT == "high"

    halo_run = _load_python_module(ROOT / "evals/halo/run.py", "_contract_halo_run")
    halo_args = halo_run.build_arg_parser().parse_args(["--output-dir", "/tmp/halo"])
    assert halo_args.model == "codexOAuth:gpt-6.2-sol"
    assert halo_args.reasoning_effort == "high"
    assert halo_args.judge_model == "codexOAuth:gpt-6.2-sol"

    tb_run = _load_python_module(
        ROOT / "evals/triggerbench/run.py", "_contract_triggerbench_run"
    )
    tb_args = tb_run._build_parser().parse_args(["--out", "/tmp/tb"])
    assert tb_args.model == "codexOAuth:gpt-6.2-sol"
    assert tb_args.reasoning_effort == "high"
    assert tb_args.judge_model == "codexOAuth:gpt-6.2-sol"
    assert tb_args.judge_reasoning_effort == "high"

    prosp_run = _load_python_module(
        ROOT / "evals/prospective/run.py", "_contract_prospective_run"
    )
    prosp_args = prosp_run.parse_args(["--output-dir", "/tmp/prosp"])
    assert prosp_args.model == "codexOAuth:gpt-6.2-sol"
    assert prosp_args.reasoning_effort == "high"

    for rel_path in ("evals/dolphinbench/run.py", "evals/dolphinbench/run_suite.py"):
        src = (ROOT / rel_path).read_text(encoding="utf-8")
        assert _extract_cli_string_default(src, "--model") == "codexOAuth:gpt-6.2-sol"
        assert _extract_cli_string_default(src, "--reasoning-effort") == "high"
        assert (
            _extract_cli_string_default(src, "--judge-model")
            == "codexOAuth:gpt-6.2-sol@high"
        )

    # Guard against any future Python eval runner silently reintroducing non-high effort.
    effort_violations: list[str] = []
    for path in sorted((ROOT / "evals").glob("*/run*.py")):
        src = path.read_text(encoding="utf-8")
        literal_default = _extract_cli_string_default(src, "--reasoning-effort")
        if literal_default is not None and literal_default != "high":
            effort_violations.append(
                f"{path.relative_to(ROOT)}: --reasoning-effort default={literal_default!r}"
            )
    assert not effort_violations, (
        "PA eval runners must default --reasoning-effort to 'high':\n  "
        + "\n  ".join(effort_violations)
    )
