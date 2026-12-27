#!/usr/bin/env python3
"""Activate a complete, verified Windows Desktop release on a private IM.

Backward-compatible wrapper over `scripts/publish-private-release.py` scoped to
`desktop-win32-x64`.
"""

from __future__ import annotations

import argparse
import os
from importlib import import_module
from pathlib import Path

private_publisher = import_module("publish-private-release")
builder = import_module("build-desktop-archives")

PLATFORM = "desktop-win32-x64"
FILES = builder.PLATFORM_CONFIG[PLATFORM]
MANIFEST = FILES["manifest_name"]

replace_with_retry = private_publisher.replace_with_retry
verify_bytes = private_publisher.verify_bytes
DesktopRedirects = private_publisher.DesktopRedirects


def read_object(path: Path) -> dict:
    return private_publisher.read_object(path, allow_bom=(path.name == MANIFEST))


def release_coordinates(manifest: dict, root: str) -> tuple[str, str]:
    return private_publisher.release_coordinates(PLATFORM, manifest, root)


def asset_records(manifest: dict, descriptor: dict, base: str) -> dict:
    return private_publisher.asset_records(PLATFORM, manifest, descriptor, base)


def publish(
    source: Path,
    download_dir: Path,
    manifest_dir: Path,
    raw_root: str,
    im_url: str | None,
) -> None:
    """Verify, serve, and anonymously read back all assets before activating the IM manifest."""
    private_publisher.publish_platform(
        PLATFORM, source, download_dir, manifest_dir, raw_root, im_url
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source", required=True, type=Path, help="Windows build output directory"
    )
    for flag, variable, kind in (
        ("--download-dir", "IM_DOWNLOAD_DIR", Path),
        ("--manifest-dir", "IM_NODE_RELEASE_DIR", Path),
        ("--base-url", "IM_RELEASE_BASE_URL", str),
    ):
        default = os.getenv(variable)
        parser.add_argument(
            flag,
            type=kind,
            default=default,
            required=not default,
            help=f"Defaults to {variable}",
        )
    parser.add_argument(
        "--im-url",
        default=os.getenv("IM_PUBLIC_URL"),
        help="Running IM origin (defaults to the package's IM or download origin)",
    )
    args = parser.parse_args()
    try:
        publish(
            args.source,
            args.download_dir,
            args.manifest_dir,
            args.base_url,
            args.im_url,
        )
    except (OSError, ValueError) as exc:
        parser.exit(1, f"Publication failed before activation: {exc}\n")


if __name__ == "__main__":
    main()
