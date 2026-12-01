"""Product ownership and public DSH dependency boundaries after kernel retirement."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
IMPORT = re.compile(r"(?:\bfrom\s*|\bimport\s*\(?\s*)['\"]([^'\"]+)['\"]")
# Web, Desktop, Node, and native iOS share static JSON assets and parity test vectors.
SHARED_IM_STATIC_DATA_DIR = ROOT / "src/IM/shared"
ALLOWED = {
    "packages/product-contracts": set(),
    "packages/channels": {
        "@nano/product-contracts/im-device-http",
        "@nano/product-contracts",
        "@nano/product-contracts/node-rpc",
        "@nano/product-contracts/im-chat-http",
    },
    "packages/personal-assistant": {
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
    },
    "packages/dsh-integration": {
        "@nano/product-contracts/runtime-rpc",
        "@nano/product-contracts/serialization",
        "@nano/product-contracts",
        "@nano/product-contracts/capabilities",
    },
    "packages/dsh-trajectory-viewer": {
        "@nano/product-contracts/window-bridge",
        "@nano/product-contracts",
        "@nano/product-contracts/trajectory-wire",
        "@nano/trajectory-ui/client",
    },
    "packages/trajectory-ui": {"@nano/product-contracts"},
    "src/IM/frontend": {
        "@nano/product-contracts/task-graphs",
        "@nano/product-contracts/window-bridge",
        "@nano/product-contracts/im-trajectory-http",
        "@nano/product-contracts/im-bootstrap",
        "@nano/product-contracts/im-chat-http",
        "@nano/product-contracts/im-control-http",
        "@nano/product-contracts/im-device-http",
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
        "@nano/product-contracts/desktop-local",
        "@nano/product-contracts/interactive-functions",
        "@nano/product-contracts/capabilities",
        "@nano/product-contracts/agent-lifecycle",
        "@nano/product-contracts/worker-runtimes",
        "@nano/product-contracts/node-update",
    },
    "apps/desktop": {
        "@nano/product-contracts",
        "@nano/product-contracts/client-parity",
        "@nano/product-contracts/desktop-local",
        "@nano/product-contracts/worker-runtimes",
    },
    "apps/im-server": {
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
    },
    "apps/node": {
        "@nano/product-contracts/im-chat-http",
        "@nano/product-contracts/window-bridge",
        "@nano/product-contracts/im-identity-http",
        "@nano/product-contracts/im-trajectory-http",
        "@nano/product-contracts/im-device-http",
        "@nano/product-contracts/im-http-wire",
        "@nano/product-contracts/im-media-http",
        "@nano/product-contracts/im-settings-http",
        "@nano/product-contracts/im-trajectory-http",
        "@nano/product-contracts/desktop-http",
        "@nano/product-contracts/desktop-local-wire",
        "@nano/channels/channel-credentials",
        "@nano/personal-assistant/builtin-skills",
        "@nano/product-contracts/approval",
        "@nano/product-contracts/configuration",
        "@nano/product-contracts/knowledge",
        "@nano/product-contracts/node-update",
        "@nano/product-contracts/worker-runtimes",
        "@nano/product-contracts/desktop-local",
        "@nano/product-contracts/node-rpc",
        "@nano/product-contracts/runtime-rpc",
        "@nano/product-contracts",
        "@nano/product-contracts/capabilities",
        "@nano/personal-assistant",
        "@nano/channels",
        "@nano/dsh-integration/client",
    },
}


@pytest.mark.parametrize("package", ALLOWED)
def test_product_owns_no_runtime_internals(package: str) -> None:
    """Only integration and isolated trajectory UI packages import public DSH exports."""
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
    integration = ROOT / "packages" / package
    dependencies = json.loads((integration / "package.json").read_text())[
        "dependencies"
    ]
    for path in (integration / "src").rglob("*"):
        if path.suffix not in {".ts", ".tsx", ".js", ".jsx"}:
            continue
        for specifier in IMPORT.findall(path.read_text()):
            if not specifier.startswith("@deepseek-ai/"):
                continue
            parts = specifier.split("/")
            package = "/".join(parts[:2])
            assert package in dependencies, (path, package)
            installed = integration / "node_modules" / package / "package.json"
            assert installed.is_file(), (
                f"Run pnpm install before architecture checks: {package}"
            )
            manifest = json.loads(installed.read_text())
            export = "." if len(parts) == 2 else "./" + "/".join(parts[2:])
            exports = manifest.get("exports", {})
            assert export in exports, (path, specifier, exports)


def test_retired_kernel_and_cli_have_no_shipped_entrypoints() -> None:
    """Historical data and docs cannot silently restore a second execution kernel."""
    for package in ("agent", "coding_cli", "personal_assistant"):
        assert not list((ROOT / "src" / package).rglob("*.py"))
    assert not list((ROOT / "src/IM").glob("*.py"))
    workspace = (ROOT / "pnpm-workspace.yaml").read_text()
    assert "patchedDependencies" not in workspace
    assert not (ROOT / ".pnpmfile.cjs").exists()
