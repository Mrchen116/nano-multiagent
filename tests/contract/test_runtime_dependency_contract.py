"""Product ownership and public DSH dependency boundaries after kernel retirement."""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
from functools import cache
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
FORK = ROOT / "packages/trajectory-ui"
FORK_DELTAS = {
    "TrajectoryTable.tsx",
    "TrajectoryTimeline.tsx",
    "TrajectoryTimeline.module.css",
    "TrajectoryView.tsx",
    "trajectory-snapshot-builder.ts",
    "trajectory-request-header-definition.ts",
}


@cache
def materialize_fork() -> None:
    """Scan the same Nano-owned implementation that is compiled into the viewer."""
    subprocess.run(["node", "materialize-fork.mjs"], cwd=FORK, check=True)
    assert {p.stem for p in (FORK / "patches").glob("*.patch")} == FORK_DELTAS
    assert {p.name for p in (FORK / "src/client/generated").iterdir()} == FORK_DELTAS


def fork_owns(source: str) -> bool:
    return (FORK / source).is_file() or (
        Path(source).parent == Path("src/client") and Path(source).name in FORK_DELTAS
    )


IMPORT = re.compile(r"(?:\bfrom\s*|\bimport\s*\(?\s*)['\"]([^'\"]+)['\"]")
# Web, Desktop, Node, and native iOS share static JSON assets and parity test vectors.
SHARED_IM_STATIC_DATA_DIR = ROOT / "src/IM/shared"
ALLOWED = {
    "packages/product-contracts": set(),
    "packages/channels": {
        "@nano/product-contracts/node-secrets",
        "@nano/product-contracts/serialization",
        "@nano/product-contracts/node-secret-crypto",
        "@nano/product-contracts/im-device-http",
        "@nano/product-contracts",
        "@nano/product-contracts/node-rpc",
        "@nano/product-contracts/im-chat-http",
    },
    "packages/personal-assistant": {
        "@nano/product-contracts/capabilities",
        "@nano/product-contracts/event-sources",
        "@nano/product-contracts/im-control-http",
        "@nano/product-contracts/im-http-wire",
        "@nano/product-contracts/im-media-http",
        "@nano/product-contracts/im-settings-http",
        "@nano/product-contracts/node-rpc",
        "@nano/product-contracts/runtime-rpc",
        "@nano/product-contracts",
        "@nano/product-contracts/serialization",
        "@nano/channels",
        "@nano/product-contracts/im-chat-http",
        "@nano/product-contracts/pa-representation",
        "@nano/product-contracts/work-payload-bounds",
    },
    "packages/cli-runtime": {
        "@nano/product-contracts",
        "@nano/product-contracts/approval",
        "@nano/product-contracts/capabilities",
        "@nano/product-contracts/configuration",
        "@nano/product-contracts/credential-requests",
        "@nano/product-contracts/event-sources",
        "@nano/product-contracts/im-task-http",
        "@nano/product-contracts/knowledge",
        "@nano/product-contracts/runtime-rpc",
        "@nano/product-contracts/serialization",
        "@nano/product-contracts/task-graphs",
        "@nano/product-contracts/worker-runtimes",
        "@nano/product-contracts/agent-health",
        "@nano/product-contracts/pa-representation",
    },
    "packages/dsh-integration": {
        "@nano/product-contracts/runtime-rpc",
        "@nano/product-contracts/serialization",
        "@nano/product-contracts",
        "@nano/product-contracts/capabilities",
        "@nano/product-contracts/builtin-model-catalog",
        "@nano/product-contracts/pa-representation",
        "@nano/cli-runtime",
    },
    "packages/dsh-trajectory-viewer": {
        "@nano/product-contracts/window-bridge",
        "@nano/product-contracts",
        "@nano/product-contracts/trajectory-wire",
        "@nano/trajectory-ui/client",
    },
    "packages/trajectory-ui": {"@nano/product-contracts"},
    "src/IM/frontend": {
        "@nano/product-contracts/event-sources",
        "@nano/product-contracts/node-secrets",
        "@nano/product-contracts/serialization",
        "@nano/product-contracts/im-usage-http",
        "@nano/product-contracts/im-http-error",
        "@nano/product-contracts/credential-requests",
        "@nano/product-contracts/permission-presentation",
        "@nano/product-contracts/im-event-source-http",
        "@nano/product-contracts/configuration",
        "@nano/product-contracts/task-graphs",
        "@nano/product-contracts/window-bridge",
        "@nano/product-contracts/im-trajectory-http",
        "@nano/product-contracts/im-bootstrap",
        "@nano/product-contracts/im-chat-http",
        "@nano/product-contracts/im-control-http",
        "@nano/product-contracts/im-device-http",
        "@nano/product-contracts/im-http-routes",
        "@nano/product-contracts/im-http-wire",
        "@nano/product-contracts/im-identity-http",
        "@nano/product-contracts/im-media-http",
        "@nano/product-contracts/im-onboarding-http",
        "@nano/product-contracts/im-personal-http",
        "@nano/product-contracts/im-service-http",
        "@nano/product-contracts/im-settings-http",
        "@nano/product-contracts/im-task-http",
        "@nano/product-contracts/im-trajectory-http",
        "@nano/product-contracts/im-work-http",
        "@nano/product-contracts/desktop-http",
        "@nano/product-contracts/desktop-local-wire",
        "@nano/product-contracts",
        "@nano/product-contracts/client-parity",
        "@nano/product-contracts/task-graphs",
        "@nano/product-contracts/desktop-local",
        "@nano/product-contracts/interactive-functions",
        "@nano/product-contracts/capabilities",
        "@nano/product-contracts/agent-health",
        "@nano/product-contracts/agent-lifecycle",
        "@nano/product-contracts/agent-deletion",
        "@nano/product-contracts/worker-runtimes",
        "@nano/product-contracts/node-update",
        "@nano/product-contracts/default-emojis",
        "@nano/product-contracts/trajectory-wire",
        "@nano/product-contracts/workspace-path",
    },
    "apps/desktop": {
        "@nano/product-contracts",
        "@nano/product-contracts/client-parity",
        "@nano/product-contracts/desktop-local",
        "@nano/product-contracts/worker-runtimes",
    },
    "apps/im-server": {
        "@nano/product-contracts/node-secrets",
        "@nano/product-contracts/node-secret-crypto",
        "@nano/product-contracts/im-http-wire",
        "@nano/product-contracts/im-usage-http",
        "@nano/product-contracts/event-sources",
        "@nano/product-contracts/im-http-error",
        "@nano/product-contracts/credential-requests",
        "@nano/product-contracts/permission-presentation",
        "@nano/product-contracts/im-event-source-http",
        "@nano/product-contracts/im-http-routes",
        "@nano/product-contracts/window-bridge",
        "@nano/product-contracts/im-trajectory-http",
        "@nano/product-contracts/im-bootstrap",
        "@nano/product-contracts/im-chat-http",
        "@nano/product-contracts/im-control-http",
        "@nano/product-contracts/im-device-http",
        "@nano/product-contracts/im-identity-http",
        "@nano/product-contracts/im-media-http",
        "@nano/product-contracts/im-onboarding-http",
        "@nano/product-contracts/im-personal-http",
        "@nano/product-contracts/im-service-http",
        "@nano/product-contracts/im-settings-http",
        "@nano/product-contracts/im-task-http",
        "@nano/product-contracts/im-trajectory-http",
        "@nano/product-contracts/im-work-http",
        "@nano/product-contracts/client-parity",
        "@nano/product-contracts/desktop-local",
        "@nano/product-contracts/node-rpc",
        "@nano/product-contracts/interactive-functions",
        "@nano/product-contracts/serialization",
        "@nano/product-contracts",
        "@nano/product-contracts/capabilities",
        "@nano/product-contracts/work-payload-bounds",
        "@nano/product-contracts/workspace-path",
    },
    "apps/node": {
        "@nano/product-contracts/event-sources",
        "@nano/product-contracts/node-secrets",
        "@nano/product-contracts/serialization",
        "@nano/product-contracts/im-chat-http",
        "@nano/product-contracts/window-bridge",
        "@nano/product-contracts/im-identity-http",
        "@nano/product-contracts/im-trajectory-http",
        "@nano/product-contracts/im-device-http",
        "@nano/product-contracts/im-http-wire",
        "@nano/product-contracts/im-media-http",
        "@nano/product-contracts/im-settings-http",
        "@nano/product-contracts/im-trajectory-http",
        "@nano/product-contracts/im-work-http",
        "@nano/product-contracts/desktop-http",
        "@nano/product-contracts/desktop-local-wire",
        "@nano/channels/channel-credentials",
        "@nano/personal-assistant/builtin-skills",
        "@nano/product-contracts/approval",
        "@nano/product-contracts/configuration",
        "@nano/product-contracts/knowledge",
        "@nano/product-contracts/node-update",
        "@nano/product-contracts/worker-runtimes",
        "@nano/product-contracts/builtin-model-catalog",
        "@nano/product-contracts/desktop-local",
        "@nano/product-contracts/node-rpc",
        "@nano/product-contracts/runtime-rpc",
        "@nano/product-contracts",
        "@nano/product-contracts/capabilities",
        "@nano/product-contracts/workspace-path",
        "@nano/personal-assistant",
        "@nano/channels",
        "@nano/cli-runtime",
        "@nano/dsh-integration/client",
    },
}


@pytest.mark.parametrize("package", ALLOWED)
def test_product_owns_no_runtime_internals(package: str) -> None:
    """Only integration and isolated trajectory UI packages import public DSH exports."""
    if ROOT / package == FORK:
        materialize_fork()
    for path in (ROOT / package / "src").rglob("*"):
        if path.suffix not in {".ts", ".tsx", ".js", ".jsx"}:
            continue
        for specifier in IMPORT.findall(path.read_text()):
            if specifier.startswith("@nano/"):
                assert specifier in ALLOWED[package], (path, specifier)
            if specifier.startswith("@deepseek-ai/"):
                if package == "packages/dsh-trajectory-viewer":
                    assert specifier.startswith(
                        "@deepseek-ai/dsh-client-"
                    ) or specifier in {
                        "@deepseek-ai/cordis",
                        "@deepseek-ai/dsh-api-session-controller/remote",
                        "@deepseek-ai/dsh-commands/remote",
                        "@deepseek-ai/dsh-subagent/remote",
                    }, (path, specifier)
                assert package in {
                    "packages/dsh-integration",
                    "packages/dsh-trajectory-viewer",
                    "packages/trajectory-ui",
                }, (path, specifier)
            assert not any(
                part in specifier
                for part in ("src/agent", "src/coding_cli", "src/personal_assistant")
            ), (path, specifier)
            if specifier.startswith("."):
                resolved = (path.parent / specifier).resolve()
                if (
                    package == "src/IM/frontend"
                    and resolved.parent == SHARED_IM_STATIC_DATA_DIR
                    and resolved.suffix == ".json"
                ):
                    continue
                assert resolved.is_relative_to(ROOT / package), (path, specifier)


@pytest.mark.parametrize(
    "package", ["dsh-integration", "dsh-trajectory-viewer", "trajectory-ui"]
)
def test_integration_imports_only_declared_public_dsh_exports(package: str) -> None:
    """Upgrading DSH must explicitly preserve every imported public export."""
    consumer = ROOT / "packages" / package
    if consumer == FORK:
        materialize_fork()
    dependencies = json.loads((consumer / "package.json").read_text())["dependencies"]
    fork = (
        json.loads((consumer / "upstream.json").read_text())
        if package == "trajectory-ui"
        else None
    )
    for path in (consumer / "src").rglob("*"):
        if path.suffix not in {".ts", ".tsx", ".js", ".jsx"}:
            continue
        for specifier in IMPORT.findall(path.read_text()):
            if not specifier.startswith("@deepseek-ai/"):
                continue
            parts = specifier.split("/")
            provider = "/".join(parts[:2])
            assert provider in dependencies, (path, provider)
            installed = consumer / "node_modules" / provider / "package.json"
            assert installed.is_file(), (
                f"Run pnpm install before architecture checks: {provider}"
            )
            exports = json.loads(installed.read_text()).get("exports", {})
            export = "." if len(parts) == 2 else "./" + "/".join(parts[2:])
            if fork and provider == fork["package"] and export.startswith("./src/"):
                source = export.removeprefix("./")
                assert exports.get("./src/*") == "./src/*", (path, specifier)
                assert source in fork["sourceSha256"], (path, specifier)
                assert not fork_owns(source), (path, "shadows fork source")
            else:
                assert export in exports, (path, specifier, exports)


def test_trajectory_fork_uses_unmodified_closed_upstream_sources() -> None:
    """An upstream relative import must never bypass a local Nano implementation."""
    materialize_fork()
    fork = FORK
    manifest = json.loads((fork / "upstream.json").read_text())
    installed = (fork / "node_modules" / manifest["package"]).resolve()
    for source, expected in manifest["sourceSha256"].items():
        if (fork / source).is_file():
            continue
        published = installed / source
        assert hashlib.sha256(published.read_bytes()).hexdigest() == expected, source
        if fork_owns(source):
            continue
        for specifier in IMPORT.findall(published.read_text()):
            if specifier.startswith("."):
                target = (published.parent / specifier).resolve().relative_to(installed)
                assert target.as_posix() in manifest["sourceSha256"], (source, target)
                assert not fork_owns(target.as_posix()), (source, target)


def test_retired_kernel_and_cli_have_no_shipped_entrypoints() -> None:
    """Historical data and docs cannot silently restore a second execution kernel."""
    for package in ("agent", "coding_cli", "personal_assistant"):
        assert not list((ROOT / "src" / package).rglob("*.py"))
    assert not list((ROOT / "src/IM").glob("*.py"))
    workspace = (ROOT / "pnpm-workspace.yaml").read_text()
    assert "patchedDependencies" not in workspace
    assert not (ROOT / ".pnpmfile.cjs").exists()


def test_node_agent_health_uses_single_outbox_ssot() -> None:
    """Node-side Agent health must flow solely through InboxStore's persisted outbox and GlobalAgent drain.

    Prevents re-introducing split-brain in-memory degraded Sets (e.g. cliDegradedAgents) or
    fire-and-forget direct `agent.health.report` RPC calls that drop updates when offline.
    """
    direct_health_rpc = re.compile(r"""['"]agent\.health\.report['"]""")
    for path in (ROOT / "apps/node/src").rglob("*.ts"):
        text = path.read_text()
        assert "cliDegradedAgents" not in text, (
            f"{path.relative_to(ROOT)} must read InboxStore.readAgentHealth / isCliPausedDegraded instead of a separate cliDegradedAgents Set"
        )
        assert not direct_health_rpc.search(text), (
            f"{path.relative_to(ROOT)} must write health through InboxStore.saveHealthReport + GlobalAgent.scheduleReceipts instead of calling agent.health.report directly"
        )
    pa_root = ROOT / "packages/personal-assistant/src"
    for path in pa_root.rglob("*.ts"):
        if path.name == "global-agent.ts":
            continue
        assert not direct_health_rpc.search(path.read_text()), (
            f"{path.relative_to(ROOT)} must not bypass GlobalAgent.drainReceiptQueue for agent.health.report"
        )
