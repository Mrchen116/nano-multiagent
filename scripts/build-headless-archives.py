#!/usr/bin/env python3
"""Build self-contained split runtime + app archives for a single Unix Headless Node platform.

Each platform (`headless-linux-x64`, `headless-linux-arm64`, `headless-darwin-arm64`,
`headless-darwin-x64`) is built independently so intranet operators only build and publish
the platform subset they actually run.
"""

from __future__ import annotations

import argparse
import json
import sys
from importlib import import_module
from pathlib import Path

if __package__ == "scripts":
    from . import desktop_archive_graph as graph
else:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        import desktop_archive_graph as graph
    finally:
        sys.path.pop(0)

desktop_builder = import_module("build-desktop-archives")

ROOT = Path(__file__).resolve().parents[1]
STORE = ROOT / "node_modules/.pnpm"
NODE_VERSION = desktop_builder.NODE_VERSION

ALL_PLATFORM_PARTS = {
    "linux-x64",
    "linux-arm64",
    "darwin-arm64",
    "darwin-x64",
    "win32-x64",
    "win32-arm64",
    "win10-x64",
    "win10-arm64",
}


def _platform_entry(os_name: str, arch: str) -> dict[str, object]:
    target_part = f"{os_name}-{arch}"
    platform = f"headless-{target_part}"
    return {
        "os": os_name,
        "arch": arch,
        "target_part": target_part,
        "node_archive": f"node-v{NODE_VERSION}-{os_name}-{arch}.tar.gz",
        "node_subdir": f"node-v{NODE_VERSION}-{os_name}-{arch}",
        "descriptor_name": f"{platform}.json",
        "manifest_name": f"manifest.{platform}.json",
        "runtime_archive": f"headless-runtime-{target_part}.tar.gz",
        "app_archive": f"headless-app-{target_part}.tar.gz",
        "foreign_parts": ALL_PLATFORM_PARTS - {target_part},
    }


HEADLESS_PLATFORM_CONFIG: dict[str, dict[str, object]] = {
    "headless-linux-x64": _platform_entry("linux", "x64"),
    "headless-linux-arm64": _platform_entry("linux", "arm64"),
    "headless-darwin-arm64": _platform_entry("darwin", "arm64"),
    "headless-darwin-x64": _platform_entry("darwin", "x64"),
}


def verify_target_native_packages(
    platform: str,
    runtime: dict[str, Path | bytes],
    groups: dict[str, str],
) -> None:
    """Ensure all required target-platform native packages exist in `runtime` with zero foreign leaks."""
    cfg = HEADLESS_PLATFORM_CONFIG[platform]
    os_name = str(cfg["os"])
    target_part = str(cfg["target_part"])
    foreign_parts = set(cfg["foreign_parts"])  # type: ignore[arg-type]

    package_names = {label.rsplit("@", 1)[0] for label in groups.values()}
    required_exact = [
        f"@deepseek-ai/node-addon-system-{target_part}",
        f"@img/sharp-{target_part}",
        f"@img/sharp-libvips-{target_part}",
        f"@koromix/koffi-{target_part}",
        f"@vscode/ripgrep-{target_part}",
    ]
    missing = [pkg for pkg in required_exact if pkg not in package_names]

    if os_name == "linux":
        builtin_candidates = (
            f"node-addon-require-builtin-{target_part}-gnu",
            f"node-addon-require-builtin-{target_part}-musl",
        )
        if not any(pkg in package_names for pkg in builtin_candidates):
            missing.append(f"node-addon-require-builtin-{target_part}-(gnu|musl)")
    else:
        pkg = f"node-addon-require-builtin-{target_part}"
        if pkg not in package_names:
            missing.append(pkg)

    if missing:
        raise RuntimeError(
            f"Target native packages missing for {platform} in {STORE}: {', '.join(missing)}. "
            "Install workspace dependencies on a matching OS/arch host (or container) before building."
        )

    pty_prefixes = [
        prefix
        for prefix, label in groups.items()
        if label.rsplit("@", 1)[0] == "node-pty"
    ]
    if not pty_prefixes:
        raise RuntimeError(f"Missing node-pty package in runtime graph for {platform}")
    has_pty_binary = any(
        any(
            key.startswith(prefix + "/")
            and (
                key.endswith(f"/prebuilds/{target_part}/pty.node")
                or key.endswith("/build/Release/pty.node")
            )
            for key in runtime
        )
        for prefix in pty_prefixes
    )
    if not has_pty_binary:
        raise RuntimeError(
            f"Missing node-pty native binary for {target_part} in runtime graph"
        )

    for rel in runtime:
        parts = set(Path(rel).parts)
        leaked = parts & foreign_parts
        if leaked:
            raise RuntimeError(
                f"Foreign platform artifact leaked into {platform} runtime: {rel} ({sorted(leaked)})"
            )


def build_headless_archives(
    platform: str,
    *,
    version: str,
    source_commit: str,
    base_url: str,
    versioned_release_base: bool,
    out_dir: Path,
    cache_dir: Path,
    release_notes: str = "",
    repo_root: Path = ROOT,
    store_dir: Path | None = None,
) -> dict[str, object]:
    """Assemble verified runtime/app archives, descriptor, and IM manifest for one Unix Headless platform."""
    if platform not in HEADLESS_PLATFORM_CONFIG:
        raise ValueError(
            f"Unsupported headless platform '{platform}'. Choose from: {', '.join(sorted(HEADLESS_PLATFORM_CONFIG))}"
        )
    cfg = HEADLESS_PLATFORM_CONFIG[platform]
    commit = desktop_builder.normalize_commit_sha(source_commit, repo_root)
    resolved_version = version.strip() or commit
    tag = f"node-{commit}" if resolved_version == commit else f"v{resolved_version}"

    custom_base_url: str | None = None
    allow_private_http_base = False
    if base_url.strip():
        normalized_base, base_kind = desktop_builder.normalize_release_base_url(
            base_url
        )
        custom_base_url = normalized_base
        allow_private_http_base = base_kind == "private_http"

    base = desktop_builder.desktop_asset_base(
        custom_base_url, tag, versioned_release_base
    )

    metadata: dict[str, object] = {
        "source_commit": commit,
        "updater_protocol": 1,
        "data_epoch": 1,
    }
    nano_release_meta: dict[str, object] = {"version": resolved_version, **metadata}
    if custom_base_url is not None:
        nano_release_meta["trusted_release_base_url"] = custom_base_url
        nano_release_meta["allow_private_http_release_base"] = allow_private_http_base

    node_root = desktop_builder.ensure_official_node_archive(
        str(cfg["node_archive"]), str(cfg["node_subdir"]), cache_dir
    )
    pnpm_root = desktop_builder.ensure_locked_pnpm(cache_dir)

    resolved_out = out_dir.resolve()
    resolved_out.mkdir(parents=True, exist_ok=True)
    foreign_parts = set(cfg["foreign_parts"])  # type: ignore[arg-type]

    active_store = (store_dir or (repo_root / "node_modules/.pnpm")).resolve()
    app, runtime, groups = graph.build_graph(
        repo_root.resolve(),
        active_store,
        foreign_parts,
        roots=[repo_root.resolve() / "apps/node"],
    )
    verify_target_native_packages(platform, runtime, groups)

    app.update(
        graph.tracked_release_assets(repo_root.resolve(), include_im_assets=False)
    )
    app["package.json"] = repo_root / "package.json"
    app[".nano-release.json"] = graph.encoded(nano_release_meta)

    if "apps/node/lib/cli.js" not in app:
        raise RuntimeError(
            "Build the Node workspace (`pnpm build`) before creating headless archives"
        )
    if any(k.startswith("apps/im-server/") for k in app):
        raise RuntimeError("Headless app archive must not include apps/im-server files")

    node_bin = node_root / "bin/node"
    if not node_bin.is_file():
        raise RuntimeError(f"Missing official Node binary at {node_bin}")
    runtime["bin/node"] = node_bin
    runtime["layout.mjs"] = repo_root / "packaging/desktop/layout.mjs"
    runtime.update(
        graph.collect_files(pnpm_root, "tooling/node_modules/pnpm", foreign_parts)
    )

    runtime_info = desktop_builder.write_tar_gz(
        resolved_out, str(cfg["runtime_archive"]), runtime
    )
    app_info = desktop_builder.write_tar_gz(resolved_out, str(cfg["app_archive"]), app)

    descriptor = {
        "version": resolved_version,
        **metadata,
        "runtime": {**runtime_info, "download_url": base + str(runtime_info["name"])},
        "app": {**app_info, "download_url": base + str(app_info["name"])},
    }
    descriptor_path = resolved_out / str(cfg["descriptor_name"])
    descriptor_path.write_bytes(graph.encoded(descriptor))

    release: dict[str, object] = {"version": resolved_version, **metadata}
    if custom_base_url is not None:
        release["release_base_url"] = base
    notes = release_notes.strip()
    if notes:
        if len(notes) > 2000:
            raise ValueError("--release-notes must be at most 2000 characters")
        release["release_notes"] = notes

    manifest_path = resolved_out / str(cfg["manifest_name"])
    manifest = graph.write_split_manifest(
        manifest_path, descriptor_path, platform, base, release, installer=None
    )

    return {
        "platform": platform,
        "version": resolved_version,
        "source_commit": commit,
        "node_version": NODE_VERSION,
        "runtime_bytes": runtime_info["size"],
        "runtime_sha256": runtime_info["sha256"],
        "app_bytes": app_info["size"],
        "app_sha256": app_info["sha256"],
        "descriptor_sha256": manifest["sha256"],
        "manifest_path": str(manifest_path),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--platform",
        required=True,
        choices=sorted(HEADLESS_PLATFORM_CONFIG.keys()),
        help="Single Unix Headless platform to build",
    )
    parser.add_argument(
        "--version",
        default="",
        help="Release version X.Y.Z (defaults to resolved 40-char commit SHA)",
    )
    parser.add_argument(
        "--source-commit",
        default="HEAD",
        help="Git revision or 40-char commit SHA (defaults to HEAD)",
    )
    parser.add_argument(
        "--base-url",
        default="",
        help="Trusted self-hosted release base URL prefix (e.g. http://192.168.1.10:8011/downloads/)",
    )
    parser.add_argument(
        "--versioned-release-base",
        action="store_true",
        help="Nest assets under <base-url><tag>/ while keeping trusted root stable",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=ROOT / "dist/headless-release",
        help="Output directory for candidate archives and manifest",
    )
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=ROOT / ".cache/node-dist",
        help="Download cache directory for verified official Node.js and pnpm tarballs",
    )
    parser.add_argument(
        "--release-notes",
        default="",
        help="Optional release notes included in the manifest",
    )
    args = parser.parse_args()
    summary = build_headless_archives(
        args.platform,
        version=args.version,
        source_commit=args.source_commit,
        base_url=args.base_url,
        versioned_release_base=args.versioned_release_base,
        out_dir=args.out_dir,
        cache_dir=args.cache_dir,
        release_notes=args.release_notes,
    )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
