#!/usr/bin/env python3
"""Determine affected CI jobs from Git changes with fail-safe full fallback."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import os
from pathlib import Path
import subprocess
import sys

try:
    from scripts.ci_pr_diff import (
        ChangeManifest,
        build_change_manifest,
        format_manifest_summary,
        load_manifest,
        resolve_base_ref as _resolve_base_ref,
    )
except ModuleNotFoundError:
    from ci_pr_diff import (
        ChangeManifest,
        build_change_manifest,
        format_manifest_summary,
        load_manifest,
        resolve_base_ref as _resolve_base_ref,
    )


SCOPE_KEYS = (
    "repo_contracts",
    "backend_tests",
    "eval_tests",
    "frontend",
    "desktop",
    "ios_test",
    "ios_archive",
    "ios_journey",
)

FULL_TRIGGER_FILES = frozenset(
    {
        ".github/workflows/ci.yml",
        "scripts/ci_change_scope.py",
        "scripts/ci_pr_diff.py",
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "tsconfig.base.json",
        "scripts/generate-client-contracts.ts",
        "scripts/generate-desktop-http.ts",
        "scripts/generate-interactive-ui.ts",
        "scripts/generate-ios-interactive.ts",
        "scripts/render-desktop-local.ts",
        "scripts/render-window-bridge.ts",
        "scripts/render-windows-host-contract.ts",
        "scripts/build-node-release.mjs",
    }
)
FULL_TRIGGER_PREFIXES = (
    "packages/product-contracts/",
    "src/IM/shared/",
    "scripts/contract-inventory/",
)

DOCS_AND_META_FILES = frozenset(
    {
        "LICENSE",
        "CONTRIBUTING.md",
        ".gitignore",
        ".gitattributes",
        ".github/pull_request_template.md",
        ".github/labels.json",
        ".github/workflows/change-unit-id-registry.yml",
        ".github/workflows/issue-triage.yml",
        ".github/workflows/desktop-candidate.yml",
        ".github/workflows/node-release.yml",
        ".github/workflows/windows-candidate.yml",
    }
)
DOCS_AND_META_PREFIXES = (
    "docs/",
    ".github/ISSUE_TEMPLATE/",
    ".agents/",
    ".claude/",
    ".codex/",
    ".vscode/",
)

PURE_PYTHON_FILES = frozenset(
    {
        "pyproject.toml",
        "tests/conftest.py",
        "tests/__init__.py",
        "scripts/docs-check",
        "scripts/fixtures/README.md",
    }
)
NODE_CONTRACT_TESTS = frozenset(
    {
        "tests/contract/test_runtime_dependency_contract.py",
        "tests/contract/test_trajectory_fork_materialization.py",
        "tests/contract/test_client_contract_parity.py",
        "tests/unit/test_desktop_packaging.py",
    }
)

# Markdown paths that are runtime assets or test fixtures rather than plain docs.
NON_DOC_MARKDOWN_PREFIXES = (
    "src/IM/ios/NanoIM/",
    "tests/",
    "evals/spec_design_alignment/base_repo/",
    "evals/spec_design_alignment/cases/",
    "evals/agent_coordination/cases/",
)

# `evals/` paths directly or transitively imported/invoked by `packages/` or `apps/` tests.
EVAL_BACKEND_FILES = frozenset(
    {
        "evals/memory/nano-product.ts",
        "evals/owner-chat-product.ts",
        "evals/memory/dataset.ts",
        "evals/eval_common.py",
        "evals/pa-eval-rig.ts",
    }
)
EVAL_BACKEND_PREFIXES = (
    "evals/halo/",
    "evals/dolphinbench/",
)

# Strict fail-safe allowlist of `evals/` files verified covered exclusively by `tooling` (pytest/ruff).
EVAL_TOOLING_ONLY_FILES = frozenset(
    {
        "evals/prospective/dataset.py",
        "evals/prospective/mcp_server.py",
        "evals/prospective/run.py",
        "evals/prospective/scorer.py",
        "evals/triggerbench/dataset.py",
        "evals/triggerbench/judge.py",
        "evals/triggerbench/run.py",
        "evals/spec_design_alignment/validate_dataset.py",
        "evals/spec_design_alignment/source-roots.json",
    }
)
EVAL_TOOLING_ONLY_PREFIXES = (
    "evals/prospective/data/",
    "evals/spec_design_alignment/schema/",
    "evals/spec_design_alignment/templates/",
    "evals/spec_design_alignment/receipts/",
    "evals/spec_design_alignment/diagnostics/",
)
EVAL_TOOLING_ONLY_TOP_PY_DIRS = (
    "evals/agent_coordination/",
    "evals/pa_disclosure_review/",
)

# Core frontend auth/cache/i18n modules transitively imported by backend HTTP
# contract tests, Desktop local-wire fixture, and iOS interactive WKWebView bundle.
FRONTEND_CORE_SHARED_PREFIXES = (
    "src/IM/frontend/src/features/auth/",
    "src/IM/frontend/src/i18n/",
)
FRONTEND_CORE_SHARED_FILES = frozenset(
    {
        "src/IM/frontend/src/desktop/desktop-context.ts",
        "src/IM/frontend/src/desktop/lan-address.ts",
        "src/IM/frontend/src/features/chat/chat-list-cache.ts",
        "src/IM/frontend/src/features/chat/chat-local-db.ts",
        "src/IM/frontend/package.json",
        "src/IM/frontend/package-lock.json",
    }
)

FRONTEND_SHARED_BACKEND_PREFIXES = (
    *FRONTEND_CORE_SHARED_PREFIXES,
    "src/IM/frontend/src/features/settings/",
)
FRONTEND_SHARED_BACKEND_FILES = FRONTEND_CORE_SHARED_FILES | {
    # The IM settings and control HTTP tests execute the Web credential clients.
    "src/IM/frontend/src/features/node-secrets.ts",
    "src/IM/frontend/src/features/chat/credential-handoff-crypto.ts",
    "src/IM/frontend/src/random-uuid.ts",
}

FRONTEND_DESKTOP_PREFIXES = (
    *FRONTEND_CORE_SHARED_PREFIXES,
    "src/IM/frontend/src/desktop/",
)
FRONTEND_DESKTOP_FILES = FRONTEND_CORE_SHARED_FILES

FRONTEND_IOS_PREFIXES = (
    *FRONTEND_CORE_SHARED_PREFIXES,
    "src/IM/frontend/src/ios-interactive/",
    "src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/",
)
FRONTEND_IOS_FILES = FRONTEND_CORE_SHARED_FILES | frozenset(
    {
        "src/IM/frontend/src/clipboard.ts",
        "src/IM/frontend/src/features/chat/interactive/renderer-library.ts",
        "src/IM/frontend/vite.ios.config.ts",
    }
)
FRONTEND_IOS_ARCHIVE_FILES = frozenset(
    {
        "src/IM/frontend/vite.ios.config.ts",
        "src/IM/frontend/package.json",
        "src/IM/frontend/package-lock.json",
    }
)

IOS_ARCHIVE_PREFIXES = (
    "src/IM/ios/NanoIM/",
    "src/IM/ios/NanoIM.xcodeproj/",
    "src/IM/ios/scripts/",
    "src/IM/ios/Config/",
    "src/IM/ios/Runtime/",
)
IOS_ARCHIVE_SUFFIXES = (".plist", ".xcconfig", ".entitlements")


# Keep impact routing and the parity gate on the same, narrow set of product entry points.
WEB = "src/IM/frontend/src/features/"
IOS = "src/IM/ios/NanoIM/Features/"
AGENTS = WEB + "settings/agents/"
CONTRACT = "packages/product-contracts/src/"
IM = "apps/im-server/src/"
SKILLS = "packages/personal-assistant/assets/"
UI_TEST = "src/IM/ios/UITests/LocalFirstLaunchUITests.swift"


@dataclass(frozen=True)
class Journey:
    """Production consumers, shared triggers and executable evidence for each client."""

    web: tuple[str, ...]
    ios: tuple[str, ...]
    shared: tuple[str, ...]
    web_test: str
    ios_test: str


JOURNEYS = {
    "people": Journey(
        (
            WEB + "people/people-directory-page.tsx",
            WEB + "chat/contacts-api.ts",
            AGENTS + "agent-directory.tsx",
            AGENTS + "agents-list-page.tsx",
            AGENTS + "agent-profile-page.tsx",
        ),
        (
            IOS + "People/PeopleView.swift",
            IOS + "People/PeopleAPI.swift",
            IOS + "People/PersonProfileView.swift",
            IOS + "Agents/AgentsView.swift",
        ),
        (CONTRACT + "im-contacts.ts", CONTRACT + "im-chat-http.ts", IM + "contacts.ts"),
        WEB + "people/people-directory-page.test.tsx",
        UI_TEST,
    ),
    "creation": Journey(
        (
            AGENTS + "agent-create-page.tsx",
            AGENTS + "im-agent-config-api.ts",
            WEB + "onboarding/onboarding-api.ts",
            WEB + "personal-agent/personal-agent-api.ts",
            AGENTS + "agent-model-field.tsx",
            WEB + "onboarding/onboarding-page.tsx",
            WEB + "personal-agent/personal-agent-dialog.tsx",
            WEB + "personal-agent/assistant-model.tsx",
        ),
        (
            IOS + "Agents/AgentCreateView.swift",
            IOS + "Agents/AgentModels.swift",
            IOS + "Agents/PersonalAssistantSetup.swift",
            IOS + "Agents/WorkerRuntimeCatalog.swift",
        ),
        (
            CONTRACT + "worker-runtimes.ts",
            CONTRACT + "im-control-catalog.ts",
            CONTRACT + "im-control-http.ts",
            CONTRACT + "agent-signature.ts",
            CONTRACT + "im-onboarding-http.ts",
            CONTRACT + "im-personal-http.ts",
            CONTRACT + "personal-agent.ts",
            IM + "agent-creation.ts",
            IM + "personal-agent-creation.ts",
            SKILLS + "personal-skills/nano-agent-creation/SKILL.md",
        ),
        AGENTS + "cli-main-runtime.test.tsx",
        "src/IM/ios/Tests/AssistantCreationRecoveryTests.swift",
    ),
    "usage": Journey(
        (WEB + "usage/usage-consent.tsx", WEB + "usage/usage-api.ts"),
        (
            IOS + "Me/UsageConsentSection.swift",
            "src/IM/ios/NanoIM/Client/UsageTelemetry.swift",
            "src/IM/ios/NanoIM/Client/IMClient.swift",
        ),
        (CONTRACT + "im-usage-http.ts", IM + "usage.ts", IM + "usage-team.ts"),
        WEB + "usage/usage.test.tsx",
        "src/IM/ios/Tests/UsageTelemetryTests.swift",
    ),
    "settings": Journey(
        (
            AGENTS + "agent-detail-page.tsx",
            AGENTS + "im-agent-config-api.ts",
            WEB + "personal-agent/personal-agent-settings.tsx",
        ),
        (IOS + "Agents/AgentConfigView.swift", IOS + "Agents/AgentModels.swift"),
        (
            CONTRACT + "im-control-http.ts",
            CONTRACT + "im-settings-http.ts",
            CONTRACT + "im-control-catalog.ts",
            IM + "personal-agent-management.ts",
            IM + "control-routes.ts",
            "packages/dsh-integration/src/personal-security.ts",
            SKILLS + "personal-skills/nano-agent-management/SKILL.md",
            SKILLS + "skills/nanoassistant-docs/references/web-im-and-agents.md",
        ),
        AGENTS + "agent-edit.test.tsx",
        "src/IM/ios/Tests/AgentContractsTests.swift",
    ),
    "account": Journey(
        (
            WEB + "settings/account/account-page.tsx",
            WEB + "settings/im-settings-api.ts",
        ),
        (IOS + "Me/MeView.swift", IOS + "Me/SettingsModels.swift"),
        (CONTRACT + "im-identity-http.ts", IM + "identity-routes.ts"),
        WEB + "settings/account/account-page.test.tsx",
        UI_TEST,
    ),
}


def affected_journeys(paths: set[str]) -> dict[str, Journey]:
    """Return scenarios touched by production paths, excluding generated artifacts."""
    return {
        key: journey
        for key, journey in JOURNEYS.items()
        if paths.intersection(journey.shared + journey.web + journey.ios)
    }


@dataclass(frozen=True)
class ScopeDecision:
    """Computed CI scope switches and human-readable reasons."""

    repo_contracts: bool
    backend_tests: bool
    eval_tests: bool
    frontend: bool
    desktop: bool
    ios_test: bool
    ios_archive: bool
    ios_journey: bool
    reasons: tuple[str, ...]
    unclassified: bool = False

    def as_dict(self) -> dict[str, bool]:
        """Return boolean switch mapping for all CI scopes."""
        return {
            "repo_contracts": self.repo_contracts,
            "backend_tests": self.backend_tests,
            "eval_tests": self.eval_tests,
            "frontend": self.frontend,
            "desktop": self.desktop,
            "ios_test": self.ios_test,
            "ios_archive": self.ios_archive,
            "ios_journey": self.ios_journey,
        }


def _all_true(reason: str, *, unclassified: bool = False) -> ScopeDecision:
    return ScopeDecision(
        **dict.fromkeys(SCOPE_KEYS, True), reasons=(reason,), unclassified=unclassified
    )


def _all_false(reason: str) -> ScopeDecision:
    return ScopeDecision(**dict.fromkeys(SCOPE_KEYS, False), reasons=(reason,))


def _is_frontend_tsconfig(path: str) -> bool:
    return (
        path.startswith("src/IM/frontend/tsconfig")
        and "/" not in path[len("src/IM/frontend/") :]
        and path.endswith(".json")
    )


def _is_pure_local_script(path: str) -> bool:
    """Match only the 6 script classes confirmed skipped by inventory:contracts and vitest."""
    if path in {"scripts/docs-check", "scripts/fixtures/README.md"}:
        return True
    if not path.startswith("scripts/"):
        return False
    name = Path(path).name
    if path.startswith("scripts/fixtures/") and path.endswith(".py"):
        return True
    if "/" not in path[len("scripts/") :]:
        if name.startswith(("e2e-", "e2e_")) and name.endswith((".sh", ".py")):
            return True
        if name in {
            "verify_pa_proactivity_24h.py",
            "verify_global_agent_proactivity_24h.py",
        }:
            return True
    return False


def _is_runtime_asset_path(path: str) -> bool:
    parts = Path(path).parts
    return len(parts) >= 3 and parts[0] in {"packages", "apps"} and parts[2] == "assets"


def _is_non_runtime_markdown(path: str) -> bool:
    if not path.endswith(".md"):
        return False
    if _is_runtime_asset_path(path):
        return False
    return not any(path.startswith(prefix) for prefix in NON_DOC_MARKDOWN_PREFIXES)


def _is_docs_or_meta(path: str) -> bool:
    if path in DOCS_AND_META_FILES:
        return True
    if _is_non_runtime_markdown(path):
        return True
    return any(path.startswith(prefix) for prefix in DOCS_AND_META_PREFIXES)


def _is_eval_tooling_only(path: str) -> bool:
    if path in EVAL_TOOLING_ONLY_FILES:
        return True
    if any(path.startswith(prefix) for prefix in EVAL_TOOLING_ONLY_PREFIXES):
        return True
    for prefix in EVAL_TOOLING_ONLY_TOP_PY_DIRS:
        if (
            path.startswith(prefix)
            and "/" not in path[len(prefix) :]
            and path.endswith(".py")
        ):
            return True
    return False


def _is_pure_python_tooling(path: str) -> bool:
    if path in PURE_PYTHON_FILES:
        return True
    if path in NODE_CONTRACT_TESTS:
        return False
    if path.startswith("tests/unit/") and path.endswith(".py"):
        return True
    if path.startswith("tests/integration/") and path.endswith(".py"):
        return True
    if path.startswith("tests/contract/") and path.endswith(".py"):
        return True
    return _is_pure_local_script(path)


# Only reviewed, component-local styles. The desktop shell, login layout,
# iOS renderer and build configuration must keep their normal routes.
DESKTOP_PANEL_STYLES = {
    "src/IM/frontend/src/desktop/desktop-lan.css",
    "src/IM/frontend/src/desktop/desktop-proxy-fields.css",
    "src/IM/frontend/src/desktop/desktop-network-proxy.css",
}
WEB_TEST_ROOT = "src/IM/frontend/src/"
BACKEND_TEST_ROOTS = (
    "apps/im-server/tests/",
    "packages/personal-assistant/tests/",
    "packages/channels/tests/",
)


def _focused_change(paths: set[str]) -> str:
    """Narrow only homogeneous changes. Both sides of a move must qualify."""
    files = {
        p for p in paths if not (p.startswith("docs/changes/") and p.endswith(".md"))
    }
    if not files or affected_journeys(files):
        return ""
    if all(p.startswith(BACKEND_TEST_ROOTS) and p.endswith(".test.ts") for p in files):
        return "backend-tests"
    if all(
        p in DESKTOP_PANEL_STYLES
        or p == WEB_TEST_ROOT + "test/css-scope-audit.ts"
        or (p.startswith(WEB_TEST_ROOT + "features/settings/") and p.endswith(".css"))
        or (
            p.startswith(WEB_TEST_ROOT)
            and p.endswith((".test.ts", ".test.tsx"))
            and not p.startswith(FRONTEND_IOS_PREFIXES)
        )
        for p in files
    ):
        return "desktop-panel" if files & DESKTOP_PANEL_STYLES else "web"
    return ""


def classify_changed_paths(
    changed_paths: list[str], *, event_name: str = "pull_request"
) -> ScopeDecision:
    """Compute CI job triggers from changed repository paths.

    Args:
        changed_paths: POSIX relative paths touched in the diff (including both
            source and destination paths for renames/copies).
        event_name: GitHub Actions event name (`pull_request`, `push`, `merge_group`).

    Returns:
        ScopeDecision with the boolean triggers and diagnostic reasons.
    """
    if event_name != "pull_request":
        return _all_true(f"non-PR event ({event_name}) -> full run")
    if not changed_paths:
        return _all_false("empty diff -> skip heavy jobs")

    flags = {key: False for key in SCOPE_KEYS}
    reasons: list[str] = []

    paths = {Path(raw.strip()).as_posix() for raw in changed_paths}
    focus = _focused_change(paths)
    if focus:
        flags.update(
            repo_contracts=True,
            backend_tests=focus == "backend-tests",
            frontend=focus != "backend-tests",
            desktop=focus == "desktop-panel",
        )
        return ScopeDecision(**flags, reasons=(f"focused change: {focus}",))
    affected = affected_journeys(paths)
    if affected or paths.intersection(
        {
            UI_TEST,
            "src/IM/ios/scripts/tests/contract-server.ts",
            "src/IM/ios/scripts/build.sh",
            "src/IM/ios/scripts/ci-test.sh",
            "src/IM/ios/NanoIM.xcodeproj/xcshareddata/xcschemes/NanoIMJourney.xcscheme",
            "src/IM/frontend/tests/team-membership.browser.ts",
        }
    ):
        flags.update(frontend=True, ios_test=True, ios_journey=True)
        reasons.append(f"client journeys: {', '.join(affected) or 'test harness'}")
    if {"creation", "settings"}.intersection(affected):
        flags["backend_tests"] = True

    for raw_path in changed_paths:
        path = raw_path.strip()
        while path.startswith("./"):
            path = path[2:]
        if not path:
            continue

        if path in FULL_TRIGGER_FILES or path.startswith(FULL_TRIGGER_PREFIXES):
            # Continue scanning for unclassified inputs that also need all PR packages.
            flags.update(dict.fromkeys(SCOPE_KEYS, True))
            reasons.append(f"shared/infrastructure change ({path}) -> full run")
            continue

        if _is_docs_or_meta(path):
            reasons.append(f"docs/meta ({path}) -> tooling only")
            continue

        if _is_pure_python_tooling(path):
            reasons.append(f"pure python tooling ({path}) -> tooling only")
            continue

        matched = False

        if path in NODE_CONTRACT_TESTS:
            flags["repo_contracts"] = True
            matched = True

        elif path == "tests/integration/windows-worker-launch.test.mjs":
            flags["repo_contracts"] = True
            flags["desktop"] = True
            matched = True

        elif path == "vitest.config.ts":
            flags["repo_contracts"] = True
            flags["backend_tests"] = True
            matched = True

        elif path.startswith("config/"):
            flags["backend_tests"] = True
            matched = True

        elif path.startswith("apps/im-server/"):
            flags["repo_contracts"] = True
            flags["backend_tests"] = True
            flags["frontend"] = True
            flags["desktop"] = True
            flags["ios_test"] = True
            matched = True

        elif path.startswith("apps/node/"):
            flags["repo_contracts"] = True
            flags["backend_tests"] = True
            flags["desktop"] = True
            matched = True

        elif path.startswith("apps/desktop/"):
            flags["repo_contracts"] = True
            flags["backend_tests"] = True
            flags["desktop"] = True
            matched = True

        elif path.startswith("packages/"):
            flags["repo_contracts"] = True
            flags["backend_tests"] = True
            flags["desktop"] = True
            if path.startswith(
                (
                    "packages/dsh-integration/assets/interactive-ui/",
                    "packages/personal-assistant/assets/skills/nano-interactive-ui/",
                )
            ):
                flags["frontend"] = True
            matched = True

        elif path.startswith("evals/"):
            if path in EVAL_BACKEND_FILES or any(
                path.startswith(prefix) for prefix in EVAL_BACKEND_PREFIXES
            ):
                flags["repo_contracts"] = True
                flags["backend_tests"] = True
                matched = True
            elif _is_eval_tooling_only(path):
                reasons.append(f"eval python/data tooling ({path}) -> tooling only")
                continue
            else:
                flags["repo_contracts"] = True
                flags["eval_tests"] = True
                matched = True

        elif path.startswith("packaging/windows-host/") or path.startswith(
            "packaging/desktop/windows/"
        ):
            flags["repo_contracts"] = True
            flags["backend_tests"] = True
            flags["desktop"] = True
            matched = True

        elif path.startswith("packaging/desktop/"):
            flags["repo_contracts"] = True
            flags["desktop"] = True
            matched = True

        elif path.startswith("src/IM/frontend/"):
            flags["repo_contracts"] = True
            flags["frontend"] = True
            if path in FRONTEND_SHARED_BACKEND_FILES or any(
                path.startswith(prefix) for prefix in FRONTEND_SHARED_BACKEND_PREFIXES
            ):
                flags["backend_tests"] = True
            if (
                path in FRONTEND_DESKTOP_FILES
                or _is_frontend_tsconfig(path)
                or any(path.startswith(prefix) for prefix in FRONTEND_DESKTOP_PREFIXES)
            ):
                flags["desktop"] = True
            if (
                path in FRONTEND_IOS_FILES
                or _is_frontend_tsconfig(path)
                or any(path.startswith(prefix) for prefix in FRONTEND_IOS_PREFIXES)
            ):
                flags["ios_test"] = True
            if path in FRONTEND_IOS_ARCHIVE_FILES:
                flags["ios_archive"] = True
            matched = True

        elif path.startswith("src/IM/ios/"):
            flags["repo_contracts"] = True
            flags["ios_test"] = True
            if path.startswith("src/IM/ios/Runtime/"):
                flags["backend_tests"] = True
            if any(path.startswith(prefix) for prefix in IOS_ARCHIVE_PREFIXES) or (
                path.endswith(IOS_ARCHIVE_SUFFIXES)
            ):
                flags["ios_archive"] = True
            matched = True

        elif path.startswith("scripts/"):
            flags["repo_contracts"] = True
            if path == "scripts/migrate_model_delivery_receipts.py" or path.endswith(
                (".ts", ".mjs", ".js")
            ):
                flags["backend_tests"] = True
            matched = True

        if not matched:
            return _all_true(
                f"unclassified path ({path}) -> fail-safe full run", unclassified=True
            )

        enabled = [k for k in SCOPE_KEYS if flags[k]]
        reasons.append(f"{path} -> {', '.join(enabled)}")

    return ScopeDecision(**flags, reasons=tuple(reasons))


def needs_windows_smoke(
    decision: ScopeDecision, package_paths: list[str] | None
) -> bool:
    """Select Windows integration checks for the same paths before and after merge."""
    # Keep Windows selection additive, including both sides of moves and uncertain diffs.
    return all(decision.as_dict().values()) or any(
        Path(path)
        .as_posix()
        .startswith(
            (
                "apps/desktop/",
                "apps/im-server/",
                "apps/node/",
                "packages/",
                "packaging/",
                "scripts/build-desktop",
                "scripts/build-windows",
                "tests/integration/windows",
                "tests/contract/test_windows_regression",
                ".github/workflows/windows-",
            )
        )
        for path in (package_paths or [])
    )


def develop_diff_base(repo_root: Path, base: str, head: str) -> str | None:
    """Accept only a previous first-parent baseline, regardless of commit count."""
    history = subprocess.check_output(
        ["git", "rev-list", "--first-parent", head], cwd=repo_root, text=True
    ).splitlines()
    if base in history[1:]:
        return base
    return None


def _git_touched_paths(
    repo_root: Path, base_ref: str, head_sha: str
) -> tuple[list[str], list[str]]:
    proc = subprocess.run(
        ["git", "diff", "--name-status", "-z", f"{base_ref}...{head_sha}"],
        cwd=repo_root,
        check=False,
        capture_output=True,
    )
    if proc.returncode != 0:
        stderr = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"git diff --name-status failed: {stderr}")

    tokens = [token.decode("utf-8") for token in proc.stdout.split(b"\x00")]
    if tokens and tokens[-1] == "":
        tokens.pop()
    paths: list[str] = []
    package_paths = []
    idx = 0
    while idx < len(tokens):
        status = tokens[idx]
        idx += 1
        count = 2 if status.startswith(("R", "C")) else 1
        touched = tokens[idx : idx + count]
        idx += count
        paths.extend(touched)
        # These files are copied verbatim from the tracked asset inventory.
        # Only in-place edits preserve package membership.
        if (
            status == "M"
            and touched[0].startswith(
                "packages/personal-assistant/assets/skills/nanoassistant-docs/references/"
            )
            and touched[0].endswith(".md")
        ):
            continue
        package_paths.extend(touched)
    return paths, package_paths


def candidate_packages(paths: list[str]) -> dict[str, bool]:
    """Select full PR packages independently of the wider compilation/test scopes."""
    focus = _focused_change(set(paths))
    if focus in ("web", "desktop-panel"):
        # The Windows installer exercises the real login viewport. Mac wire
        # tests still run platform conformance when the DMG is not selected.
        return {
            "package_mac": False,
            "package_win": focus == "desktop-panel",
            "package_node": False,
        }
    mac = win = node = False
    for path in paths:
        path = Path(path).as_posix()
        name = Path(path).name
        if (
            path.startswith(
                (
                    "packaging/desktop/macos/",
                    "scripts/package-macos-",
                    "scripts/build-macos-",
                )
            )
            or path == "apps/desktop/gen/schemas/macOS-schema.json"
        ):
            mac = True
        elif path.startswith(
            (
                "packaging/desktop/windows/",
                "scripts/build-desktop-windows",
                "apps/node/tests/desktop-windows-",
            )
        ):
            win = True
        elif path.startswith(
            (
                "packaging/windows-host/",
                "apps/node/src/windows-",
                "apps/node/tests/windows-host-wire.",
                "scripts/render-windows-",
                "scripts/contract-inventory/windows-host",
            )
        ):
            win = node = True
        elif path.startswith(
            ("packaging/windows/", "scripts/build-windows-")
        ) or path in {
            ".github/workflows/windows-candidate.yml",
            "apps/node/tests/windows-host.test.mjs",
            "tests/integration/windows-worker-launch.test.mjs",
            "scripts/migrate_role_memory.py",
            "scripts/migrate_dreaming_protocol.py",
            "tests/unit/test_role_memory_migration.py",
            "tests/unit/test_dreaming_protocol_migration.py",
        }:
            node = True
        elif (
            path.startswith(
                (
                    "apps/desktop/",
                    "packaging/desktop/",
                    "scripts/build-desktop-",
                    "scripts/publish-desktop-",
                    "src/IM/frontend/src/desktop/",
                    "packages/product-contracts/src/desktop-",
                    "packages/product-contracts/src/window-bridge",
                    "apps/node/src/local-admin",
                    "apps/node/src/local-bridge",
                    "packages/dsh-trajectory-viewer/",
                )
            )
            or path
            in {
                ".github/workflows/desktop-candidate.yml",
                "apps/im-server/src/desktop-downloads.ts",
                "scripts/release-im-image.mjs",
                "docker-compose.yml",
                "scripts/render-desktop-local.ts",
                "scripts/generate-desktop-http.ts",
                "scripts/render-window-bridge.ts",
                "tests/unit/test_desktop_packaging.py",
            }
            or (
                path.startswith("src/IM/frontend/")
                and (
                    name.startswith(("vite.", "tsconfig", "package"))
                    or name == "index.html"
                )
            )
        ):
            mac = win = True
        elif (
            path.startswith(
                (
                    "packaging/",
                    "patches/",
                    "scripts/build-",
                    "scripts/publish-",
                    "scripts/package-",
                    "scripts/release-",
                )
            )
            or path
            in {
                ".github/workflows/ci.yml",
                ".github/workflows/node-release.yml",
                "scripts/ci_change_scope.py",
                "scripts/ci_pr_diff.py",
                "scripts/desktop_archive_graph.py",
                "package.json",
                "pnpm-lock.yaml",
                "pnpm-workspace.yaml",
                "tsconfig.base.json",
                ".npmrc",
                ".pnpmfile.cjs",
                "apps/im-server/src/install.ts",
                "apps/im-server/src/official-release.ts",
                "apps/im-server/src/node-updates.ts",
                "packages/product-contracts/src/node-update.ts",
                "packages/product-contracts/src/im-node-update-http.ts",
                "packages/product-contracts/src/im-service-http.ts",
                "apps/node/src/lifecycle.ts",
                "apps/node/src/platform-io.ts",
                "packages/dsh-integration/cordis.patch.yml",
                "apps/node/src/cli.ts",
                "apps/node/src/bootstrap.ts",
                "apps/node/src/release.ts",
                "apps/node/src/node-updater.ts",
                "apps/node/src/update-worker.ts",
                "apps/node/src/service-path.ts",
            }
            or _is_runtime_asset_path(path)
            or (
                path.startswith(("apps/", "packages/"))
                and (
                    name == "package.json"
                    or name.startswith(("tsconfig", "vite.config", "build."))
                )
            )
        ):
            mac = win = node = True
    return {"package_mac": mac, "package_win": win, "package_node": node}


def _write_github_output(output_path: Path, outputs: dict[str, bool]) -> None:
    lines = [
        f"{key}={'true' if value else 'false'}\n" for key, value in outputs.items()
    ]
    with output_path.open("a", encoding="utf-8") as handle:
        handle.writelines(lines)


def _write_step_summary(
    summary_path: Path,
    decision: ScopeDecision,
    outputs: dict[str, bool],
    manifest: ChangeManifest | None = None,
) -> None:
    rows = [
        "### CI Change Scope\n\n",
    ]
    if manifest is not None:
        rows.append(f"- Revision scope: `{format_manifest_summary(manifest)}`\n\n")
    rows.append("| Scope | Run |\n|---|---|\n")
    for key, value in outputs.items():
        rows.append(f"| `{key}` | `{'true' if value else 'false'}` |\n")
    if decision.reasons:
        rows.append("\n- " + "\n- ".join(decision.reasons[:25]) + "\n")
    with summary_path.open("a", encoding="utf-8") as handle:
        handle.writelines(rows)


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo-root", type=Path, default=None)
    parser.add_argument(
        "--event-name", default=os.environ.get("GITHUB_EVENT_NAME", "pull_request")
    )
    parser.add_argument("--base-ref", default=os.environ.get("GITHUB_BASE_REF", ""))
    parser.add_argument("--base-sha", default="")
    parser.add_argument("--develop-base", default="")
    parser.add_argument("--head-sha", default="HEAD")
    parser.add_argument("--tested-sha", default="HEAD")
    parser.add_argument("--change-manifest", default="")
    parser.add_argument("--changed-files", nargs="*", default=None)
    parser.add_argument("--github-output", default=os.environ.get("GITHUB_OUTPUT", ""))
    parser.add_argument(
        "--step-summary", default=os.environ.get("GITHUB_STEP_SUMMARY", "")
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    """Compute CI scopes and write optional GitHub Actions outputs."""
    args = _parse_args(argv)
    repo_root = (args.repo_root or Path.cwd()).resolve()

    pr = args.event_name == "pull_request"
    base = None
    if args.event_name == "push" and args.develop_base:
        base = develop_diff_base(repo_root, args.develop_base, args.head_sha)
        print(
            f"develop baseline: {base or 'missing or invalid history'}",
            file=sys.stderr,
        )

    package_paths = None
    manifest: ChangeManifest | None = None
    if not pr and not base:
        decision = classify_changed_paths([], event_name=args.event_name)
    elif pr and args.changed_files is not None:
        package_paths = args.changed_files
        decision = classify_changed_paths(package_paths)
    else:
        try:
            if pr and args.change_manifest.strip():
                manifest = load_manifest(Path(args.change_manifest.strip()))
                paths = list(manifest.changed_paths)
                package_paths = list(manifest.package_paths)
            elif pr and args.base_sha.strip():
                manifest = build_change_manifest(
                    repo_root,
                    base_sha=args.base_sha,
                    head_sha=args.head_sha,
                    tested_sha=args.tested_sha,
                    event_name=args.event_name,
                    base_ref=args.base_ref,
                )
                paths = list(manifest.changed_paths)
                package_paths = list(manifest.package_paths)
            else:
                resolved_base = base or _resolve_base_ref(repo_root, args.base_ref)
                paths, package_paths = _git_touched_paths(
                    repo_root, resolved_base, args.head_sha
                )
            decision = classify_changed_paths(paths)
        except RuntimeError as exc:
            print(f"[fail-safe] {exc}", file=sys.stderr)
            decision = _all_true(f"git diff unavailable ({exc}) -> fail-safe full run")

    # Native contract steps cover checks that PR-only installers would run.
    packages = candidate_packages([])
    if pr:
        packages = (
            candidate_packages(package_paths)
            if package_paths is not None and not decision.unclassified
            else dict.fromkeys(packages, True)
        )
    windows_smoke = needs_windows_smoke(decision, package_paths)
    outputs = {**decision.as_dict(), **packages, "windows_smoke": windows_smoke}
    if args.github_output:
        _write_github_output(Path(args.github_output), outputs)
    if args.step_summary:
        _write_step_summary(
            Path(args.step_summary), decision, outputs, manifest=manifest
        )

    payload: dict[str, object] = {**outputs, "reasons": list(decision.reasons)}
    if manifest is not None:
        payload["revisions"] = {
            "base_sha": manifest.base_sha,
            "head_sha": manifest.head_sha,
            "merge_base": manifest.merge_base,
            "tested_sha": manifest.tested_sha,
        }
    print(json.dumps(payload, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
