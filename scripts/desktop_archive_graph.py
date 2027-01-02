"""Construct the installed pnpm dependency graph used by Desktop archives."""

import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess

# Drop these edges only from the CLI's alternate profiles. Another importer still retains them.
ALTERNATE_CLI_PACKAGES = {
    "@deepseek-ai/dsh-acp-app",
    "@deepseek-ai/dsh-client-ui-agent-preset",
    "@deepseek-ai/dsh-client-ui-connectors",
    "@deepseek-ai/dsh-client-ui-cordis",
    "@deepseek-ai/dsh-client-ui-exec-host",
    "@deepseek-ai/dsh-cordis-client-runner",
    "@deepseek-ai/dsh-cua-mcp",
    "@deepseek-ai/dsh-experimental-auto-review",
    "@deepseek-ai/dsh-experimental-badge-skill-bundle",
    "@deepseek-ai/dsh-experimental-cot-translation-bundle",
    "@deepseek-ai/dsh-experimental-forge-bundle",
    "@deepseek-ai/dsh-experimental-inspector-profile",
    "@deepseek-ai/dsh-experimental-liveshare",
    "@deepseek-ai/dsh-experimental-plugin-market-bundle",
    "@deepseek-ai/dsh-experimental-session-search",
    "@deepseek-ai/dsh-experimental-session-titles-bundle",
    "@deepseek-ai/dsh-experimental-terminal-bundle",
    "@deepseek-ai/dsh-experimental-tool-worktree",
    "@deepseek-ai/dsh-experimental-voice-input-bundle",
    "@deepseek-ai/dsh-headless",
    "@deepseek-ai/dsh-latest-reminder",
    "@deepseek-ai/dsh-office-frame-forwarding-bundle",
    "@deepseek-ai/dsh-progress-updates",
    "@deepseek-ai/dsh-read-aloud-bundle",
    "@deepseek-ai/dsh-sdk-app",
    "@deepseek-ai/dsh-sdk-minimal",
    "@deepseek-ai/dsh-sdk-preset",
    "@deepseek-ai/dsh-session-auto-resume",
    "@deepseek-ai/dsh-session-persistence-sqlite",
    "@deepseek-ai/dsh-skill-office",
    "@deepseek-ai/dsh-timeline",
    "@deepseek-ai/dsh-web-app",
}

WINDOWS_X64_FOREIGN_PARTS = {
    "linux-x64",
    "linux-arm64",
    "darwin-x64",
    "darwin-arm64",
    "win32-arm64",
    "win10-arm64",
}


def encoded(value: object) -> bytes:
    return (
        json.dumps(value, sort_keys=True, ensure_ascii=False, indent=2) + "\n"
    ).encode("utf-8")


def digest_file(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def tracked_release_assets(root: Path, *, include_im_assets: bool = True):
    assets = [
        "packages/dsh-integration/assets",
        "packages/dsh-integration/cordis.patch.yml",
        "packages/personal-assistant/assets",
    ]
    if include_im_assets:
        assets.insert(0, "apps/im-server/assets")
    paths = (
        subprocess.check_output(["git", "ls-files", "-z", "--", *assets], cwd=root)
        .decode("utf-8")
        .split("\0")
    )
    return {path: root / path for path in paths if path}


def file_metadata(path: Path):
    return {"size": path.stat().st_size, "sha256": digest_file(path)}


def write_split_manifest(
    path: Path,
    descriptor: Path,
    platform: str,
    base: str,
    release,
    installer=None,
):
    """Write the common public pointer for a published split archive descriptor."""
    manifest = {
        **release,
        "package": descriptor.name,
        "platform": platform,
        "node_major": 24,
        "pnpm_version": "11.7.0",
        **file_metadata(descriptor),
        "download_url": base + descriptor.name,
        **({"installer": installer} if installer is not None else {}),
    }
    path.write_bytes(encoded(manifest))
    return manifest


def _version_sort_key(version: str) -> tuple[tuple[int, int | str], ...]:
    tokens: list[tuple[int, int | str]] = []
    for part in re.split(r"([0-9]+)", version):
        if not part:
            continue
        if part.isdigit():
            tokens.append((1, int(part)))
        else:
            tokens.append((0, part))
    return tuple(tokens)


def windows_extended_path(path: Path | str, *, is_windows: bool | None = None) -> str:
    """Return a Windows `\\\\?\\` extended-length path on NT so paths >260 chars stay accessible."""
    raw = os.fspath(path)
    if is_windows is None:
        is_windows = os.name == "nt"
    if not is_windows or raw.startswith("\\\\?\\"):
        return raw
    normalized = os.path.abspath(raw) if os.name == "nt" else raw.replace("/", "\\")
    if normalized.startswith("\\\\"):
        return "\\\\?\\UNC\\" + normalized[2:]
    return "\\\\?\\" + normalized


def _raise_walk_error(error: OSError) -> None:
    raise error


def collect_files(source: Path, prefix: str, foreign_parts: set[str]):
    symbols = (
        ".pdb",
        ".d.ts",
        ".d.cts",
        ".d.mts",
        ".js.map",
        ".mjs.map",
        ".cjs.map",
        ".ts.map",
        ".mts.map",
        ".cts.map",
        ".css.map",
    )
    walk_root = Path(windows_extended_path(source))
    for directory, dirs, entries in os.walk(walk_root, onerror=_raise_walk_error):
        dirs[:] = [d for d in dirs if d != ".bin"]
        for name in entries:
            path = Path(directory) / name
            relative = path.relative_to(walk_root)
            if any(part in foreign_parts for part in relative.parts):
                continue
            # Use os.stat directly so unreadable or >MAX_PATH entries fail loudly instead of silently returning False.
            mode = os.stat(path).st_mode
            if stat.S_ISREG(mode) and not name.lower().endswith(symbols):
                yield f"{prefix}/{relative.as_posix()}", path


def dependencies(directory: Path):
    for entry in sorted(directory.iterdir()):
        if entry.name.startswith("."):
            continue
        if entry.name.startswith("@"):
            yield from (
                (f"{entry.name}/{child.name}", child)
                for child in sorted(entry.iterdir())
            )
        else:
            yield entry.name, entry


def store_path(package: Path, store: Path) -> str:
    """Return the short installed path for this resolved peer instance."""
    key = package.relative_to(store).as_posix()
    return "p/" + hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]


def build_graph(
    root: Path,
    store: Path,
    foreign_parts: set[str],
    *,
    roots: list[Path] | None = None,
):
    """Collect app files, runtime files and package labels for the Node workspace."""
    app, runtime, local_links, external_links, groups = {}, {}, {}, {}, {}
    visited = set()
    store_candidates: dict[str, list[tuple[str, str]]] = {}
    dsh_web_prefixes: list[str] = []
    pending = (
        list(roots)
        if roots is not None
        else [root / "apps/node", root / "apps/im-server"]
    )
    while pending:
        package = pending.pop().resolve()
        if package in visited:
            continue
        visited.add(package)
        info = json.loads((package / "package.json").read_text(encoding="utf-8"))
        if package.is_relative_to(store):
            prefix = store_path(package, store)
            pkg_name = str(info["name"])
            pkg_ver = str(info["version"])
            groups[prefix] = f"{pkg_name}@{pkg_ver}"
            store_candidates.setdefault(pkg_name, []).append((pkg_ver, prefix))
            if pkg_name == "@deepseek-ai/dsh-web":
                dsh_web_prefixes.append(prefix)
            runtime.update(collect_files(package, prefix, foreign_parts))
            # Each virtual-store snapshot holds this instance's resolved peers and optional packages.
            modules = store / package.relative_to(store).parts[0] / "node_modules"
            for name, link in dependencies(modules):
                target = link.resolve()
                if pkg_name == "@deepseek-ai/dsh" and name in ALTERNATE_CLI_PACKAGES:
                    continue
                if target == package:
                    continue
                external_links[f"{prefix}/node_modules/{name}"] = store_path(
                    target, store
                )
                pending.append(target)
        else:
            prefix = package.relative_to(root).as_posix()
            app[f"{prefix}/package.json"] = package / "package.json"
            lib_dir = package / "lib"
            if lib_dir.is_dir():
                app.update(collect_files(lib_dir, f"{prefix}/lib", foreign_parts))
            for name in info.get("dependencies", {}):
                target = (package / "node_modules" / name).resolve(strict=True)
                local_links[f"{prefix}/node_modules/{name}"] = (
                    "runtime/" + store_path(target, store)
                    if target.is_relative_to(store)
                    else target.relative_to(root).as_posix()
                )
                pending.append(target)
    for name, link in dependencies(store / "node_modules"):
        target = link.resolve()
        if target in visited and target.is_relative_to(store):
            external_links["p/node_modules/" + name] = store_path(target, store)
    # Multi-version lockfile packages may hoist a non-visited variant at `.pnpm/node_modules/<name>`.
    # Provide a deterministic fallback link in `p/node_modules/<name>` for every visited package.
    for pkg_name, candidates in sorted(store_candidates.items()):
        hoist_key = "p/node_modules/" + pkg_name
        if hoist_key not in external_links:
            _, best_prefix = max(
                candidates, key=lambda item: (_version_sort_key(item[0]), item[1])
            )
            external_links[hoist_key] = best_prefix
    zod_target = external_links.get("p/node_modules/zod")
    if zod_target:
        for dsh_web_prefix in dsh_web_prefixes:
            external_links.setdefault(f"{dsh_web_prefix}/node_modules/zod", zod_target)
    runtime["dependencies.json"] = encoded(external_links)
    app["workspaces.json"] = encoded(local_links)
    return app, runtime, groups
