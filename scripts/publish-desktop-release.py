#!/usr/bin/env python3
"""Activate a complete, verified Windows Desktop release on a private IM."""

from __future__ import annotations

import argparse
import errno
import hashlib
import json
import os
import re
import shutil
import time
from http.client import HTTPException
from importlib import import_module
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener

# The builder owns the canonical package names and the install-time URL policy.
builder = import_module("build-desktop-archives")
PLATFORM = "desktop-win32-x64"
FILES = builder.PLATFORM_CONFIG[PLATFORM]
MANIFEST = FILES["manifest_name"]


def read_object(path: Path) -> dict:
    try:
        # Older PowerShell exports may prefix the IM manifest with a UTF-8 BOM.
        # Descriptors are downloaded verbatim and must already parse in Desktop.
        encoding = "utf-8-sig" if path.name == MANIFEST else "utf-8"
        result = json.loads(path.read_text(encoding=encoding))
    except ValueError as exc:
        raise ValueError(f"{path.name}: invalid JSON: {exc}") from exc
    if not isinstance(result, dict):
        raise ValueError(f"{path.name}: expected a JSON object")
    return result


def release_coordinates(manifest: dict, root: str) -> tuple[str, str]:
    version, commit = manifest.get("version"), manifest.get("source_commit")
    if (
        not isinstance(version, str)
        or not isinstance(commit, str)
        or not re.fullmatch("[a-f0-9]{40}", commit)
    ):
        raise ValueError(f"{MANIFEST}: invalid version or source_commit")
    tag = f"node-{commit}" if version == commit else f"v{version}"
    base = builder.desktop_asset_base(root, tag, True)
    if manifest.get("release_base_url") != base:
        raise ValueError(
            f"{MANIFEST}: expected {base}; build with -BaseUrl and -VersionedReleaseBase"
        )
    if (
        manifest.get("platform") != PLATFORM
        or manifest.get("package") != FILES["descriptor_name"]
        or manifest.get("node_major") != 24
        or manifest.get("pnpm_version") != "11.7.0"
    ):
        raise ValueError(f"{MANIFEST}: incompatible Windows Desktop metadata")
    for key in ("shell_protocol", "updater_protocol", "data_epoch"):
        value = manifest.get(key)
        if type(value) is not int or value < 1:
            raise ValueError(f"{MANIFEST}: invalid {key}")
    notes = manifest.get("release_notes", "")
    if (
        not isinstance(notes, str)
        or len(notes.encode("utf-16-le")) > 4000
        or "macos_distribution" in manifest
    ):
        raise ValueError(f"{MANIFEST}: invalid Windows release metadata")
    return tag, base


def asset_records(manifest: dict, descriptor: dict, base: str) -> dict:
    for key in (
        "version",
        "source_commit",
        "shell_protocol",
        "updater_protocol",
        "data_epoch",
    ):
        if descriptor.get(key) != manifest[key] or type(descriptor[key]) is not type(
            manifest[key]
        ):
            raise ValueError(
                f"{FILES['descriptor_name']}: {key} differs from {MANIFEST}"
            )
    records = {
        FILES["descriptor_name"]: manifest,
        FILES["installer_name"]: manifest.get("installer"),
    }
    for kind in ("runtime", "app"):
        entry = descriptor.get(kind)
        name = FILES[f"{kind}_archive"]
        if not isinstance(entry, dict) or entry.get("name") != name:
            raise ValueError(f"{FILES['descriptor_name']}: expected {name}")
        records[name] = entry
    for name, entry in records.items():
        if not isinstance(entry, dict) or entry.get("download_url") != base + name:
            raise ValueError(f"{name}: expected download URL {base + name}")
        if type(entry.get("size")) is not int or entry["size"] < 1:
            raise ValueError(f"{name}: invalid size")
        if not isinstance(entry.get("sha256"), str) or not re.fullmatch(
            "[a-f0-9]{64}", entry["sha256"]
        ):
            raise ValueError(f"{name}: invalid SHA-256")
    return records


def replace_with_retry(
    src: Path,
    dest: Path,
    *,
    retries: int = 5,
    base_delay: float = 0.05,
    sleep_fn=time.sleep,
) -> None:
    """Atomically replace `dest` with `src`, retrying transient Windows file locks.

    On Windows, antivirus scanners or concurrent readers (such as the IM server)
    can briefly trigger `PermissionError` (WinError 5/32) on `Path.replace`.
    """
    for attempt in range(retries + 1):
        try:
            src.replace(dest)
            return
        except PermissionError:
            if attempt >= retries:
                raise
            sleep_fn(base_delay * (2**attempt))


def verify_bytes(stream, entry: dict, label: str) -> None:
    received = 0
    digest = hashlib.sha256()
    while chunk := stream.read(1024 * 1024):
        received += len(chunk)
        if received > entry["size"]:
            raise ValueError(f"{label}: exceeds expected {entry['size']} bytes")
        digest.update(chunk)
    if received != entry["size"]:
        raise ValueError(
            f"{label}: expected {entry['size']} bytes, received {received}"
        )
    if digest.hexdigest() != entry["sha256"]:
        raise ValueError(f"{label}: SHA-256 mismatch")


class DesktopRedirects(HTTPRedirectHandler):
    """Follow the same encrypted-only redirects allowed by Desktop."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urlsplit(newurl)
        if (
            req.type != "https"
            or target.scheme != "https"
            or target.username is not None
            or target.password is not None
        ):
            raise ValueError(
                f"redirect outside the allowed download policy: {req.full_url}"
            )
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def publish(
    source: Path,
    download_dir: Path,
    manifest_dir: Path,
    raw_root: str,
    im_url: str | None,
) -> None:
    """Verify, serve, and anonymously read back all assets before activating the IM manifest."""
    root, origin_kind = builder.normalize_release_base_url(raw_root)
    manifest = read_object(source / MANIFEST)
    tag, base = release_coordinates(manifest, root)
    defaults = read_object(source / "desktop-defaults.json")
    if defaults.get("trusted_release_base_url") != root or defaults.get(
        "allow_private_http_release_base"
    ) is not (origin_kind == "private_http"):
        raise ValueError(f"desktop-defaults.json: expected trusted release root {root}")

    asset_origin = urlsplit(root)
    im_origin, _ = builder.normalize_im_origin(
        im_url
        or defaults.get("default_im_origin")
        or f"{asset_origin.scheme}://{asset_origin.netloc}"
    )
    download_dir.mkdir(parents=True, exist_ok=True)
    destination = download_dir / tag
    with TemporaryDirectory(prefix=".publish-", dir=download_dir) as tmp:
        stage = Path(tmp) / tag
        stage.mkdir()
        for key in (
            "descriptor_name",
            "installer_name",
            "runtime_archive",
            "app_archive",
        ):
            name = FILES[key]
            shutil.copyfile(source / name, stage / name)
        records = asset_records(
            manifest, read_object(stage / FILES["descriptor_name"]), base
        )
        for name, entry in records.items():
            with (stage / name).open("rb") as stream:
                verify_bytes(stream, entry, f"candidate {name}")
        try:
            stage.rename(destination)
        except OSError as exc:
            # POSIX rename refuses to replace a nonempty version directory.
            if (
                exc.errno not in (errno.EEXIST, errno.ENOTEMPTY)
                or destination.is_symlink()
            ):
                raise
            for name, entry in records.items():
                file = destination / name
                if file.is_symlink():
                    raise ValueError(f"existing version {file} is a symlink")
                with file.open("rb") as stream:
                    verify_bytes(stream, entry, f"immutable version {file}")

    opener = build_opener(DesktopRedirects())
    for entry in records.values():
        url = entry["download_url"]
        try:
            with opener.open(url, timeout=60) as stream:
                if stream.status != 200:
                    raise ValueError(f"expected HTTP 200, received {stream.status}")
                verify_bytes(stream, entry, url)
        except (HTTPException, OSError, ValueError) as exc:
            raise ValueError(f"anonymous download failed for {url}: {exc}") from exc
        print(f"Verified {url}  {entry['size']} bytes  SHA-256 {entry['sha256']}")

    manifest_dir.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".activate-", dir=manifest_dir) as tmp:
        pointer = Path(tmp) / MANIFEST
        pointer.write_bytes(builder.encoded(manifest))
        # The IM service may run as a different user from the local publisher.
        Path(tmp).chmod(0o711)
        token = Path(tmp).name.removeprefix(".activate-")
        url = f"{im_origin}/install/candidates/{token}/{MANIFEST}"
        try:
            with opener.open(url, timeout=30) as response:
                preview = json.load(response)
            if any(preview.get(k) != v for k, v in manifest.items()):
                raise ValueError("IM returned different candidate metadata")
        except (AttributeError, ValueError, HTTPException, OSError) as exc:
            raise ValueError(
                f"IM at {im_origin} did not accept {MANIFEST}: {exc}. "
                "Check the running IM version, manifest directory, release base and private HTTP configuration."
            ) from exc
        replace_with_retry(pointer, manifest_dir / MANIFEST)
    print(f"Activated {manifest['version']}: {manifest_dir / MANIFEST}")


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
