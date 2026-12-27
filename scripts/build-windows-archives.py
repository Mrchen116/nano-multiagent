"""Archive the installed Windows production graph, retaining peers and optional native packages."""

import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from collections import defaultdict
from pathlib import Path

# Direct execution and file-based imports both need the helper next to this script.
if __package__ == "scripts":
    from . import desktop_archive_graph as graph
    from . import private_git_bundle as private_git
else:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        import desktop_archive_graph as graph
        import private_git_bundle as private_git
    finally:
        sys.path.pop(0)

ALTERNATE_CLI_PACKAGES = graph.ALTERNATE_CLI_PACKAGES
encoded = graph.encoded
dependencies = graph.dependencies
_version_sort_key = graph._version_sort_key
digest = graph.digest_file

ROOT = Path(__file__).resolve().parents[1]
STORE = ROOT / "node_modules/.pnpm"
BUILD = ROOT / "dist/windows-build"
OUT = ROOT / "dist/windows-release"
INSTALLER = "Crewden-Setup-x64.exe"


def normalize_commit_sha(raw_commit="", repo_root=ROOT):
    target = (raw_commit or "").strip() or "HEAD"
    try:
        resolved = (
            subprocess.check_output(
                ["git", "rev-parse", "--verify", f"{target}^{{commit}}"],
                cwd=repo_root,
                text=True,
                stderr=subprocess.PIPE,
            )
            .strip()
            .lower()
        )
    except subprocess.CalledProcessError as exc:
        raise ValueError(
            f"Invalid source commit '{raw_commit}': {exc.stderr.strip()}"
        ) from exc
    if not re.fullmatch(r"[a-f0-9]{40}", resolved):
        raise ValueError(f"Resolved commit '{resolved}' is not a 40-char lowercase SHA")
    return resolved


def files(source, prefix):
    yield from graph.collect_files(source, prefix, graph.WINDOWS_X64_FOREIGN_PARTS)


def build_graph():
    return graph.build_graph(ROOT, STORE, graph.WINDOWS_X64_FOREIGN_PARTS)


def store_path(package: Path) -> str:
    return graph.store_path(package, STORE)


def archive(name, entries, groups=None):
    path = OUT / name
    sizes = defaultdict(int)
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as output:
        for relative, source in sorted(entries.items()):
            entry = zipfile.ZipInfo(relative, date_time=(2000, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            entry.compress_type = zipfile.ZIP_DEFLATED
            with output.open(entry, "w") as dest:
                if isinstance(source, bytes):
                    dest.write(source)
                else:
                    with source.open("rb") as reader:
                        shutil.copyfileobj(reader, dest, 1024 * 1024)
            prefix = "/".join(relative.split("/")[:2])
            sizes[(groups or {}).get(prefix, prefix)] += entry.compress_size
    print(
        name,
        "largest compressed contributors",
        sorted(sizes.items(), key=lambda row: -row[1])[:8],
    )
    return {"name": name, "size": path.stat().st_size, "sha256": digest(path)}


def attach_windows_helpers(app, build_dir=BUILD):
    """Verify and attach compiled Windows host and CLI job-runner helper executables."""
    gateway_host = build_dir / "GatewayHost.exe"
    if not gateway_host.is_file():
        raise RuntimeError(
            f"Missing compiled Windows gateway host at {gateway_host}; "
            "compile packaging/windows-host/GatewayHost.cs before building Windows archives"
        )
    job_runner = build_dir / "WindowsJobRunner.exe"
    if not job_runner.is_file():
        raise RuntimeError(
            f"Missing compiled Windows job runner at {job_runner}; "
            "compile packaging/windows-host/WindowsJobRunner.cs before building Windows archives"
        )
    app["apps/node/lib/GatewayHost.exe"] = gateway_host
    app["packages/cli-runtime/lib/WindowsJobRunner.exe"] = job_runner


def attach_windows_private_git(
    runtime: dict[str, object],
    cache_dir: Path | None = None,
    *,
    explicit_dir: Path | None = None,
) -> None:
    """Attach minimal local-only Windows private Git (`git/git.exe` + runtime DLLs) to runtime."""
    resolved_cache = cache_dir or (ROOT / ".cache/desktop-archives")
    runtime.update(
        private_git.ensure_windows_private_git(
            resolved_cache,
            explicit_dir=explicit_dir,
        )
    )


def main():
    commit = normalize_commit_sha(os.environ.get("SOURCE_COMMIT", ""), ROOT)
    version = os.environ.get("RELEASE_VERSION") or commit
    metadata = {"source_commit": commit, "updater_protocol": 1, "data_epoch": 1}
    release_meta = {**metadata, "bundled_private_git": True}
    OUT.mkdir(parents=True, exist_ok=True)
    app, runtime, groups = build_graph()
    app.update(graph.tracked_release_assets(ROOT))
    app.update(
        {
            "package.json": ROOT / "package.json",
            ".nano-release.json": encoded(release_meta),
            "connection-name.cjs": ROOT / "packaging/windows/connection-name.cjs",
            "Crewden.exe": BUILD / "Crewden.exe",
            "Crewden.exe.config": BUILD / "Crewden.exe.config",
            "apps/node/lib/GatewayHost.exe.config": BUILD / "GatewayHost.exe.config",
        }
    )
    attach_windows_helpers(app, BUILD)
    if "apps/node/lib/cli.js" not in app:
        raise ValueError("Build the Node workspace before creating archives")
    runtime["node.exe"] = Path(sys.argv[1])
    runtime["NODE-LICENSE"] = Path(sys.argv[2])
    runtime["layout.mjs"] = ROOT / "packaging/windows/layout.mjs"
    attach_windows_private_git(runtime)
    runtime.update(files(BUILD / "pnpm/package", "tooling/node_modules/pnpm"))
    if "tooling/node_modules/pnpm/bin/pnpm.cjs" not in runtime:
        raise ValueError("Expected the locked pnpm distribution")
    desc = {
        "version": version,
        **metadata,
        "launcher_protocol": 1,
        "runtime": archive("windows-runtime-x64.zip", runtime, groups),
        "app": archive("windows-app-x64.zip", app),
    }
    descriptor = OUT / "windows-x64.json"
    descriptor.write_bytes(encoded(desc))
    tag = f"node-{commit}" if version == commit else f"v{version}"
    base = f"https://github.com/Mrchen116/nano-multiagent/releases/download/{tag}/"
    installer = OUT / INSTALLER
    graph.write_split_manifest(
        OUT / "manifest.win32-x64.json",
        descriptor,
        "win32-x64",
        base,
        {"version": version, **metadata},
        {"download_url": base + INSTALLER, **graph.file_metadata(installer)},
    )
    print(
        json.dumps(
            {
                "installer_bytes": installer.stat().st_size,
                "first_install_asset_bytes": sum(
                    p.stat().st_size for p in OUT.iterdir() if p.is_file()
                ),
                "runtime_sha256": desc["runtime"]["sha256"],
            }
        )
    )


if __name__ == "__main__":
    main()
