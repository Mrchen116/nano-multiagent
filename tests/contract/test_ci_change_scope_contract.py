"""Contracts for CI path-based scope filtering, cross-package dependencies, and ci.yml wiring."""

from __future__ import annotations

import json
from pathlib import Path
import re
import subprocess
import sys

import pytest
import yaml


REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts/ci_change_scope.py"
ALL_TRUE = {
    "repo_contracts": True,
    "backend_tests": True,
    "eval_tests": True,
    "frontend": True,
    "desktop": True,
    "ios_test": True,
    "ios_archive": True,
    "ios_journey": True,
}
ALL_FALSE = {key: False for key in ALL_TRUE}

RUNTIME_IMPORT_RE = re.compile(
    r"""(?:import\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?|export\s+(?!type\b)(?:\*|\{[^}]*\})\s+from\s+|import\s*\(\s*)['"](?P<spec>\.[^'"]+)['"]"""
)


def _run_scope(
    changed_files: list[str] | None = None,
    *,
    event_name: str = "pull_request",
    repo_root: Path | None = None,
    base_ref: str = "",
    github_output: Path | None = None,
) -> dict[str, bool]:
    cmd = [sys.executable, str(SCRIPT_PATH), "--event-name", event_name]
    if repo_root is not None:
        cmd.extend(["--repo-root", str(repo_root)])
    if base_ref:
        cmd.extend(["--base-ref", base_ref])
    if github_output is not None:
        cmd.extend(["--github-output", str(github_output)])
    if changed_files is not None:
        cmd.append("--changed-files")
        cmd.extend(changed_files)
    proc = subprocess.run(cmd, capture_output=True, text=True, check=True)
    payload = json.loads(proc.stdout)
    return {key: payload[key] for key in ALL_TRUE}


_RELATIVE_MODULE_CACHE: dict[tuple[Path, str], Path | None] = {}
_DIRECT_IMPORTS_CACHE: dict[Path, tuple[Path, ...]] = {}


def _resolve_relative_module(source_file: Path, spec: str) -> Path | None:
    cache_key = (source_file.parent, spec)
    if cache_key in _RELATIVE_MODULE_CACHE:
        return _RELATIVE_MODULE_CACHE[cache_key]
    raw = (source_file.parent / spec).resolve()
    candidates = [raw]
    if raw.suffix in {".js", ".mjs"}:
        candidates.extend(
            [raw.with_suffix(".ts"), raw.with_suffix(".tsx"), raw.with_suffix(".mjs")]
        )
    else:
        candidates.extend(
            [
                raw.with_suffix(".ts"),
                raw.with_suffix(".tsx"),
                raw.with_suffix(".js"),
                raw.with_suffix(".mjs"),
                raw.with_suffix(".json"),
                raw / "index.ts",
                raw / "index.tsx",
                raw / "index.js",
            ]
        )
    found = next((cand for cand in candidates if cand.is_file()), None)
    _RELATIVE_MODULE_CACHE[cache_key] = found
    return found


def _direct_runtime_imports(current: Path) -> tuple[Path, ...]:
    cached = _DIRECT_IMPORTS_CACHE.get(current)
    if cached is not None:
        return cached
    if current.suffix not in {".ts", ".tsx", ".js", ".mjs"} or not current.is_file():
        _DIRECT_IMPORTS_CACHE[current] = ()
        return ()
    text = current.read_text(encoding="utf-8", errors="ignore")
    targets: list[Path] = []
    for match in RUNTIME_IMPORT_RE.finditer(text):
        target = _resolve_relative_module(current, match.group("spec"))
        if target is not None:
            targets.append(target)
    result = tuple(targets)
    _DIRECT_IMPORTS_CACHE[current] = result
    return result


def _collect_runtime_closure(entry: Path) -> set[Path]:
    visited: set[Path] = set()
    stack = [entry.resolve()]
    while stack:
        current = stack.pop()
        if current in visited:
            continue
        visited.add(current)
        for target in _direct_runtime_imports(current):
            if target not in visited:
                stack.append(target)
    visited.discard(entry.resolve())
    return visited


@pytest.mark.parametrize("event_name", ["push", "merge_group", "workflow_dispatch"])
def test_non_pr_events_always_run_full_ci(event_name: str) -> None:
    assert _run_scope([], event_name=event_name) == ALL_TRUE


@pytest.mark.parametrize(
    "path",
    [
        "docs/development/change-workflow.md",
        "docs/changes/ids/1252.md",
        "AGENTS.md",
        "evals/README.md",
        "evals/RUN_REPORT_TEMPLATE.md",
        "evals/prospective/runs/2026-12-08-8b1ed3e-d2.md",
        "packages/dsh-integration/README.md",
        "apps/im-server/README.md",
        "src/IM/frontend/README.md",
        "src/IM/ios/README.md",
        ".github/pull_request_template.md",
        "pyproject.toml",
        "tests/unit/test_sample.py",
        "tests/integration/test_sample.py",
        "tests/contract/test_change_skill_archive_contract.py",
        "scripts/docs-check",
        "scripts/e2e-up.sh",
        "scripts/e2e_daily.py",
        "scripts/fixtures/sample.py",
        "scripts/fixtures/README.md",
        "scripts/verify_pa_proactivity_24h.py",
        "evals/prospective/scorer.py",
        "evals/prospective/data/prospective_week_v1.json",
        "evals/triggerbench/run.py",
        "evals/agent_coordination/validate.py",
        "evals/pa_disclosure_review/judge.py",
        "evals/spec_design_alignment/validate_dataset.py",
    ],
)
def test_docs_and_pure_python_paths_skip_heavy_jobs(path: str) -> None:
    assert _run_scope([path]) == ALL_FALSE


@pytest.mark.parametrize(
    "path",
    [
        ".github/workflows/ci.yml",
        "scripts/ci_change_scope.py",
        "scripts/ci_pr_diff.py",
        "package.json",
        "pnpm-lock.yaml",
        "src/IM/shared/vectors.json",
        "scripts/generate-client-contracts.ts",
        "unknown-top-level/file.txt",
        "e2e.sh",
        "unknown/e2e_probe.py",
    ],
)
def test_shared_infrastructure_and_unclassified_paths_trigger_full_ci(
    path: str,
) -> None:
    assert _run_scope([path]) == ALL_TRUE


@pytest.mark.parametrize(
    ("path", "expected_true"),
    [
        ("scripts/docs_check.py", {"repo_contracts"}),
        ("scripts/e2e.py", {"repo_contracts"}),
        ("scripts/check_platform_parity.py", {"repo_contracts"}),
        ("tests/contract/test_runtime_dependency_contract.py", {"repo_contracts"}),
        ("tests/contract/test_client_contract_parity.py", {"repo_contracts"}),
        ("tests/unit/test_desktop_packaging.py", {"repo_contracts"}),
        (
            "scripts/migrate_model_delivery_receipts.py",
            {"repo_contracts", "backend_tests"},
        ),
        ("config/e2e/gateway.yaml", {"backend_tests"}),
        ("evals/memory/cli.ts", {"repo_contracts", "eval_tests"}),
        ("evals/prospective/service.ts", {"repo_contracts", "eval_tests"}),
        ("evals/ui/server.ts", {"repo_contracts", "eval_tests"}),
        ("evals/memory/judge-prompts.json", {"repo_contracts", "eval_tests"}),
        ("evals/memory/examples/synthetic.json", {"repo_contracts", "eval_tests"}),
        ("evals/memory/tsconfig.json", {"repo_contracts", "eval_tests"}),
        ("evals/intelligent-ui/dataset.json", {"repo_contracts", "eval_tests"}),
        (
            "evals/intelligent-ui/assets/ad-regional-funnel.csv",
            {"repo_contracts", "eval_tests"},
        ),
        (
            "evals/agent_coordination/cases/gc01/ios-roadmap-report.md",
            {"repo_contracts", "eval_tests"},
        ),
        (
            "evals/spec_design_alignment/cases/c1/public/brief.md",
            {"repo_contracts", "eval_tests"},
        ),
        ("evals/a/e2e.py", {"repo_contracts", "eval_tests"}),
        ("evals/memory/nano-product.ts", {"repo_contracts", "backend_tests"}),
        ("evals/owner-chat-product.ts", {"repo_contracts", "backend_tests"}),
        ("evals/memory/dataset.ts", {"repo_contracts", "backend_tests"}),
        ("evals/eval_common.py", {"repo_contracts", "backend_tests"}),
        ("evals/pa-eval-rig.ts", {"repo_contracts", "backend_tests"}),
        ("evals/halo/run.py", {"repo_contracts", "backend_tests"}),
        ("evals/halo/mcp_server.py", {"repo_contracts", "backend_tests"}),
        ("evals/dolphinbench/run.py", {"repo_contracts", "backend_tests"}),
        ("evals/dolphinbench/service.ts", {"repo_contracts", "backend_tests"}),
        ("apps/node/src/cli.ts", {"repo_contracts", "backend_tests", "desktop"}),
        (
            "apps/desktop/src/host_server.rs",
            {"repo_contracts", "backend_tests", "desktop"},
        ),
        (
            "apps/im-server/src/server.ts",
            {"repo_contracts", "backend_tests", "frontend", "desktop", "ios_test"},
        ),
        (
            "packages/personal-assistant/assets/skills/nano-memory/SKILL.md",
            {"repo_contracts", "backend_tests", "desktop"},
        ),
        (
            "packages/dsh-integration/assets/dreaming-provenance.md",
            {"repo_contracts", "backend_tests", "desktop"},
        ),
        (
            "packages/personal-assistant/assets/skills/nano-interactive-ui/SKILL.md",
            {"repo_contracts", "backend_tests", "desktop", "frontend"},
        ),
        (
            "tests/integration/windows-worker-launch.test.mjs",
            {"repo_contracts", "desktop"},
        ),
        (
            "src/IM/frontend/src/features/chat/components/message-pane.tsx",
            {"repo_contracts", "frontend"},
        ),
        (
            "src/IM/frontend/src/features/auth/auth-store.ts",
            {"repo_contracts", "backend_tests", "frontend", "desktop", "ios_test"},
        ),
        (
            "src/IM/frontend/src/desktop/desktop-context.ts",
            {"repo_contracts", "backend_tests", "frontend", "desktop", "ios_test"},
        ),
        (
            "src/IM/frontend/src/features/chat/chat-local-db.ts",
            {"repo_contracts", "backend_tests", "frontend", "desktop", "ios_test"},
        ),
        (
            "src/IM/frontend/src/i18n/zh.json",
            {"repo_contracts", "backend_tests", "frontend", "desktop", "ios_test"},
        ),
        (
            "src/IM/frontend/src/features/chat/interactive/renderer-library.ts",
            {"repo_contracts", "frontend", "ios_test"},
        ),
        (
            "src/IM/ios/NanoIM/Features/Chat/ChatView.swift",
            {"repo_contracts", "ios_test", "ios_archive"},
        ),
        (
            "src/IM/ios/Config/Release.plist",
            {"repo_contracts", "ios_test", "ios_archive"},
        ),
        (
            "src/IM/ios/Config/Debug.plist",
            {"repo_contracts", "ios_test", "ios_archive"},
        ),
        (
            "src/IM/ios/NanoIM.xcodeproj/project.pbxproj",
            {"repo_contracts", "ios_test", "ios_archive"},
        ),
        (
            "src/IM/ios/scripts/build.sh",
            {"repo_contracts", "frontend", "ios_test", "ios_archive", "ios_journey"},
        ),
        (
            "src/IM/ios/Runtime/interactive-runtime.ts",
            {"repo_contracts", "backend_tests", "ios_test", "ios_archive"},
        ),
    ],
)
def test_per_surface_and_cross_package_triggers(
    path: str, expected_true: set[str]
) -> None:
    expected = {key: key in expected_true for key in ALL_TRUE}
    assert _run_scope([path]) == expected


def test_real_cross_directory_runtime_imports_stay_covered_by_scope_script() -> None:
    checks = [
        (
            [
                "apps/im-server/tests/settings-http-contract.test.ts",
                "apps/im-server/tests/identity-http-contract.test.ts",
                "apps/im-server/tests/control-http-contract.test.ts",
                "apps/im-server/tests/e2e/trajectory.test.ts",
            ],
            "backend_tests",
            "src/IM/frontend/",
        ),
        (
            ["apps/desktop/tests/local-wire-fixture.mjs"],
            "desktop",
            "src/IM/frontend/",
        ),
        (
            ["src/IM/frontend/src/ios-interactive/main.tsx"],
            "ios_test",
            "src/IM/frontend/",
        ),
    ]
    for entries, required_scope, target_prefix in checks:
        for rel_entry in entries:
            entry_path = REPO_ROOT / rel_entry
            assert entry_path.is_file(), f"Missing entry {rel_entry}"
            for dep in _collect_runtime_closure(entry_path):
                rel_dep = dep.relative_to(REPO_ROOT).as_posix()
                if not rel_dep.startswith(target_prefix):
                    continue
                result = _run_scope([rel_dep])
                assert result[required_scope], (
                    f"{rel_entry} runtime-imports {rel_dep}, but scope script did not enable {required_scope}"
                )


def test_packages_and_apps_tests_referencing_evals_always_trigger_backend_tests() -> (
    None
):
    """Any evals/ file transitively imported or invoked by packages/ or apps/ tests must enable backend_tests."""
    eval_join_re = re.compile(
        r"""join\([^)]*['"]evals['"]\s*,\s*['"](?P<suite>[A-Za-z0-9_-]+)['"](?:\s*,\s*['"](?P<file>[^'"]+)['"])?"""
    )
    eval_literal_re = re.compile(r"""['"]evals/(?P<rest>[A-Za-z0-9_./-]+)['"]""")
    test_roots = [
        *sorted((REPO_ROOT / "packages").glob("*/tests/**/*")),
        *sorted((REPO_ROOT / "apps").glob("*/tests/**/*")),
    ]
    checked: set[str] = set()
    for test_file in test_roots:
        if not test_file.is_file() or test_file.suffix not in {
            ".ts",
            ".tsx",
            ".js",
            ".mjs",
        }:
            continue
        for dep in _collect_runtime_closure(test_file):
            rel_dep = dep.relative_to(REPO_ROOT).as_posix()
            if rel_dep.startswith("evals/"):
                checked.add(rel_dep)
                res = _run_scope([rel_dep])
                assert res["backend_tests"], (
                    f"{test_file.relative_to(REPO_ROOT)} transitively imports {rel_dep}, "
                    "but ci_change_scope did not enable backend_tests"
                )
        text = test_file.read_text(encoding="utf-8", errors="ignore")
        for match in eval_join_re.finditer(text):
            suite = match.group("suite")
            filename = match.group("file") or "run.py"
            rel_ref = f"evals/{suite}/{filename}"
            checked.add(rel_ref)
            res = _run_scope([rel_ref])
            assert res["backend_tests"], (
                f"{test_file.relative_to(REPO_ROOT)} references {rel_ref} via join(), "
                "but ci_change_scope did not enable backend_tests"
            )
        for match in eval_literal_re.finditer(text):
            rest = match.group("rest").rstrip("/")
            if not rest:
                continue
            rel_ref = f"evals/{rest}"
            if (REPO_ROOT / rel_ref).is_dir():
                rel_ref = f"{rel_ref}/run.py"
            checked.add(rel_ref)
            res = _run_scope([rel_ref])
            assert res["backend_tests"], (
                f"{test_file.relative_to(REPO_ROOT)} references {rel_ref}, "
                "but ci_change_scope did not enable backend_tests"
            )
    assert "evals/memory/nano-product.ts" in checked
    assert "evals/owner-chat-product.ts" in checked
    assert "evals/memory/dataset.ts" in checked
    assert "evals/halo/mcp_server.py" in checked


def test_git_z_diff_handles_chinese_docs_renames_and_github_output(
    tmp_path: Path,
) -> None:
    def _git(*args: str) -> None:
        subprocess.run(
            ["git", *args], cwd=tmp_path, check=True, capture_output=True, text=True
        )

    _git("init", "-b", "develop")
    _git("config", "user.name", "Test")
    _git("config", "user.email", "test@example.com")
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs/中文文档.md").write_text("base\n", encoding="utf-8")
    (tmp_path / "packages/product-contracts/src").mkdir(parents=True)
    (tmp_path / "packages/product-contracts/src/a.ts").write_text("export const a=1;\n")
    _git("add", ".")
    _git("commit", "-m", "base")
    _git("checkout", "-b", "unit/feat-999")
    (tmp_path / "docs/中文文档.md").write_text("updated\n", encoding="utf-8")
    _git("add", ".")
    _git("commit", "-m", "docs")

    gh_out = tmp_path / "gh_output.txt"
    docs_res = _run_scope(
        None, repo_root=tmp_path, base_ref="develop", github_output=gh_out
    )
    assert docs_res == ALL_FALSE
    assert "repo_contracts=false" in gh_out.read_text(encoding="utf-8")

    _git("mv", "packages/product-contracts/src/a.ts", "docs/moved.md")
    _git("commit", "-m", "rename contract out")
    rename_res = _run_scope(None, repo_root=tmp_path, base_ref="develop")
    assert rename_res == ALL_TRUE


def test_ci_workflow_wiring_concurrency_tooling_shards_and_caches() -> None:
    workflow = yaml.load(
        (REPO_ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8"),
        Loader=yaml.BaseLoader,
    )
    assert workflow["concurrency"]["cancel-in-progress"] == (
        "${{ github.event_name == 'pull_request' }}"
    )
    jobs = workflow["jobs"]
    lookup = next(
        step for step in jobs["changes"]["steps"] if step.get("id") == "green"
    )
    assert (
        lookup["if"]
        == "github.event_name == 'push' && github.ref == 'refs/heads/develop'"
    )
    assert "branch=develop&event=push&status=success" in lookup["run"]
    assert (
        next(step for step in jobs["changes"]["steps"] if step.get("id") == "scope")[
            "env"
        ]["DEVELOP_BASE"]
        == "${{ steps.green.outputs.base }}"
    )
    assert set(jobs["changes"]["outputs"]) == set(ALL_TRUE) | {
        "package_mac",
        "package_win",
        "package_node",
        "windows_smoke",
        "mac15",
        "mac_reused",
        "smoke",
        "shards",
        "tooling",
        "mac26",
        "mini_candidate",
        "mini_safe",
    }

    tooling = jobs["tooling"]
    assert "needs" not in tooling
    assert tooling["steps"][0]["with"]["fetch-depth"] == "0"
    tooling_pytest = next(s for s in tooling["steps"] if "pytest" in s.get("run", ""))
    assert "NANO_TEST_BASE_REF" in tooling_pytest["env"]
    checks_pytest = next(
        s for s in jobs["backend-checks"]["steps"] if "pytest" in s.get("run", "")
    )
    for excluded in (
        "tests/contract/test_runtime_dependency_contract.py",
        "tests/contract/test_trajectory_fork_materialization.py",
        "tests/contract/test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete",
        "tests/unit/test_desktop_packaging.py::test_build_graph_closes_multi_version_hoists_and_dsh_web_zod_edge",
    ):
        assert excluded in tooling_pytest["run"] and excluded in checks_pytest["run"]

    assert jobs["backend-checks"]["if"] == (
        "needs.changes.outputs.repo_contracts == 'true'"
    )
    eval_step = next(
        s
        for s in jobs["backend-checks"]["steps"]
        if "vitest run evals/" in s.get("run", "")
    )
    assert eval_step["if"] == (
        "needs.changes.outputs.eval_tests == 'true' "
        "&& needs.changes.outputs.backend_tests != 'true'"
    )
    assert jobs["backend-tests"]["if"] == (
        "needs.changes.outputs.backend_tests == 'true'"
    )
    from scripts import ci_develop
    import json

    backend = jobs["backend-tests"]
    assert backend["name"] == (
        "TypeScript backend tests (${{ matrix.shard }}/6)"
        "${{ matrix.partner && format(' + ({0}/6)', matrix.partner) || '' }}"
    )
    expr = backend["strategy"]["matrix"]["include"]
    assert expr.startswith("${{ fromJSON(needs.changes.outputs.shards || '")
    assert json.loads(expr.split("'")[1]) == ci_develop.shard_matrix(range(1, 7))
    hosted = jobs["ios-test"]["if"]
    assert "needs.changes.outputs.ios_test == 'true'" in hosted
    assert "needs.ios-mini.result == 'skipped'" in hosted
    assert "needs.ios-mini.outputs.route == 'hosted'" in hosted
    mini = jobs["ios-mini"]
    assert mini["permissions"] == {"statuses": "read", "actions": "read"}
    assert mini["runs-on"] == "ubuntu-latest"
    assert "github.event.pull_request.user.id == 45305047" in mini["if"]
    assert "github.event.pull_request.head.repo.id == 1157761512" in mini["if"]
    assert "actions/checkout" not in str(mini)
    journey_step = next(
        step
        for step in jobs["ios-test"]["steps"]
        if "ci-test.sh journey" in step.get("run", "")
    )
    assert journey_step["if"] == "needs.changes.outputs.ios_journey == 'true'"
    assert "needs.changes.outputs.ios_archive == 'true'" in jobs["ios-archive"]["if"]
    assert jobs["desktop-contracts"]["if"] == "needs.changes.outputs.desktop == 'true'"
    assert jobs["frontend"]["if"] == "needs.changes.outputs.frontend == 'true'"

    # Playwright Chromium cache in frontend
    fe_cache_steps = [
        s
        for s in jobs["frontend"]["steps"]
        if s.get("uses", "").startswith("actions/cache")
    ]
    assert any(s["with"]["path"] == "~/.cache/ms-playwright" for s in fe_cache_steps)
    fe_install_deps = next(
        s
        for s in jobs["frontend"]["steps"]
        if "playwright install-deps chromium" in s.get("run", "")
    )
    assert "cache-hit == 'true'" in fe_install_deps["if"]

    # SwiftPM SourcePackages cache in ios-test and ios-archive
    for ios_job in ("ios-test", "ios-archive"):
        spm_cache = next(
            s
            for s in jobs[ios_job]["steps"]
            if s.get("uses", "").startswith("actions/cache")
            and s["with"]["path"] == "/tmp/nano-ios-build/SourcePackages"
        )
        assert "xcode-26.4.1" in spm_cache["with"]["key"]
        assert "Package.resolved" in spm_cache["with"]["key"]

    for candidate in ("desktop-candidate", "windows-candidate"):
        assert jobs[candidate]["needs"] == "changes"
        assert "github.event_name == 'pull_request'" in jobs[candidate]["if"]
        wf = yaml.load(
            (REPO_ROOT / jobs[candidate]["uses"]).read_text(), Loader=yaml.BaseLoader
        )
        assert set(wf["on"]) == {"workflow_dispatch", "workflow_call"}
    steps = jobs["desktop-contracts"]["steps"]
    lifecycle = next(
        step["run"]
        for step in steps
        if "desktop-windows-host.test.mjs" in step.get("run", "")
    )
    # The step body is PowerShell, even though the outer condition uses Actions syntax.
    for package in ("package_node", "package_win"):
        assert (
            "if ('${{ needs.changes.outputs." + package + " }}' -ne 'true')"
            in lifecycle
        )
    native = str(steps)
    for check in (
        "platform-conformance",
        "CREWDEN_TEST_UNC_PARENT",
        "windows-worker-launch",
        "desktop-windows-host.test.mjs",
        "tests/windows-host.test.mjs",
        "windows-directory-recovery",
        "test_dreaming_protocol_migration",
    ):
        assert check in native

    for job_name in (
        "backend-checks",
        "backend-tests",
        "frontend",
        "desktop-contracts",
        "ios-test",
        "ios-archive",
    ):
        steps = jobs[job_name]["steps"]
        pnpm_idx = next(
            i
            for i, s in enumerate(steps)
            if s.get("uses", "").startswith("pnpm/action-setup")
        )
        node_idx = next(
            i
            for i, s in enumerate(steps)
            if s.get("uses", "").startswith("actions/setup-node")
        )
        assert pnpm_idx < node_idx, (
            f"{job_name}: pnpm/action-setup must precede setup-node"
        )
        assert steps[node_idx]["with"]["cache"] == "pnpm"

    for job_name in (
        "backend-tests",
        "frontend",
        "desktop-contracts",
        "ios-test",
        "ios-archive",
    ):
        job = jobs[job_name]
        assert "runner." not in str(job.get("env", {}))
        cache_step = next(
            s for s in job["steps"] if s.get("uses", "").startswith("actions/cache")
        )
        assert cache_step["with"]["path"] == "${{ runner.temp }}/npm-cache"
        npm_ci_step = next(
            s
            for s in job["steps"]
            if "npm " in s.get("run", "") and " ci" in s.get("run", "")
        )
        assert npm_ci_step["env"]["npm_config_cache"] == "${{ runner.temp }}/npm-cache"


@pytest.mark.parametrize(
    "path",
    [
        "src/IM/frontend/src/features/people/people-directory-page.tsx",
        "src/IM/frontend/src/features/chat/contacts-api.ts",
        "src/IM/ios/NanoIM/Features/People/PeopleAPI.swift",
        "src/IM/frontend/src/features/personal-agent/assistant-model.tsx",
        "src/IM/frontend/src/features/settings/agents/im-agent-config-api.ts",
        "src/IM/frontend/src/features/settings/im-settings-api.ts",
        "src/IM/ios/NanoIM/Client/IMClient.swift",
        "src/IM/ios/NanoIM/Features/Agents/AgentCreateView.swift",
        "src/IM/ios/NanoIM/Features/Me/UsageConsentSection.swift",
        "apps/im-server/src/personal-agent-creation.ts",
        "packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md",
        "packages/dsh-integration/src/personal-security.ts",
    ],
)
def test_journey_changes_run_both_clients_and_archive_native_inputs(path: str) -> None:
    result = _run_scope([path])
    assert result["ios_journey"] and result["ios_test"] and result["frontend"]
    assert result["ios_archive"] == path.startswith("src/IM/ios/NanoIM/")
    if "AgentCreate" in path or path.startswith("packages/"):
        assert result["backend_tests"]


@pytest.mark.parametrize(
    "path",
    ["packages/product-contracts/src/chat.ts", "scripts/contract-inventory/index.ts"],
)
def test_shared_source_keeps_every_test_and_release_build(path):
    assert _run_scope([path]) == ALL_TRUE


def test_daily_develop_full_check_is_independent():
    import plistlib

    workflow = yaml.load(
        (REPO_ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8"),
        Loader=yaml.BaseLoader,
    )
    assert "workflow_dispatch" in workflow["on"]
    assert "github.event_name" in workflow["concurrency"]["group"]
    assert "needs" not in workflow["jobs"]["changes"]
    assert workflow["jobs"]["ios-archive"]["runs-on"] == "macos-26"
    agent = plistlib.loads(
        (REPO_ROOT / "scripts/mini_ios/io.nano.daily-ci.plist").read_bytes()
    )
    assert agent["StartCalendarInterval"] == {"Hour": 3, "Minute": 17}
    assert agent["ProgramArguments"] == [
        "/opt/homebrew/bin/gh",
        "workflow",
        "run",
        "ci.yml",
        "--repo",
        "Mrchen116/nano-multiagent",
        "--ref",
        "develop",
    ]


@pytest.mark.parametrize(
    "paths",
    [
        ["future-platform/runtime.bin"],
        ["packages/product-contracts/src/chat.ts", "future-platform/runtime.bin"],
        ["future-platform/runtime.bin", "src/IM/ios/NanoIM/Client/Chat.swift"],
    ],
)
def test_unknown_pr_paths_also_build_all_candidates(paths, tmp_path):
    output = tmp_path / "outputs"
    assert _run_scope(paths, github_output=output) == ALL_TRUE
    for key in ("mac", "win", "node"):
        assert f"package_{key}=true" in output.read_text().splitlines()


def test_release_source_and_test_only_paths():
    assert _run_scope(["src/IM/ios/NanoIM/Resources/Assets.xcassets/Contents.json"])[
        "ios_archive"
    ]
    assert _run_scope(["src/IM/ios/NanoIM/Resources/Help.md"])["ios_archive"]
    test_only = _run_scope(["src/IM/ios/Tests/Unit.swift"])
    assert test_only["ios_test"] and not test_only["ios_archive"]


def test_macos_wire_prepares_tauri_inputs_and_keeps_native_checks() -> None:
    workflow = yaml.load(
        (REPO_ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8"),
        Loader=yaml.BaseLoader,
    )
    jobs = workflow["jobs"]
    assert jobs["desktop-contracts"]["strategy"]["matrix"]["os"] == ["windows-2025"]
    for version in ("15", "26"):
        job = jobs[f"mac-{version}"]
        assert job["runs-on"] == f"macos-{version}"
        assert job["name"] == f"Desktop wire contracts (macos-{version})"
        assert f"needs.changes.outputs.mac{version} == 'true'" in job["if"]
        step = job["steps"][-1]
        assert (
            step["run"]
            == "bash .github/scripts/mac-wire.sh ${{ github.job == 'mac-15' || needs.changes.outputs.package_mac != 'true' }}"
        )
        assert "if" not in step and "continue-on-error" not in step
        assert step["env"]["npm_config_cache"] == "${{ runner.temp }}/npm-cache"
    script = (REPO_ROOT / ".github/scripts/mac-wire.sh").read_text()
    assert script.index("mkdir -p apps/desktop/capabilities") < script.index(
        "cargo test"
    )
    assert "CREWDEN_NODE_BIN=" in script and "node -p 'process.execPath'" in script


def test_change_unit_id_registry_files_do_not_expand_build_scope() -> None:
    """Registry files and the standalone registry workflow stay tooling-only in ci.yml."""
    for path in (
        "docs/changes/ids/1264.md",
        ".github/workflows/change-unit-id-registry.yml",
    ):
        proc = subprocess.run(
            [
                sys.executable,
                str(SCRIPT_PATH),
                "--event-name",
                "pull_request",
                "--changed-files",
                path,
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        payload = json.loads(proc.stdout)
        assert {key: payload[key] for key in ALL_TRUE} == ALL_FALSE
        assert not payload["package_mac"]
        assert not payload["package_win"]
        assert not payload["package_node"]
        assert not payload["windows_smoke"]
