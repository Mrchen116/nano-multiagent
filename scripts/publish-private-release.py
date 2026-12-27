#!/usr/bin/env python3
"""Publish, verify, or unpublish any optional platform subset on a private IM.

Supports Desktop (`desktop-win32-x64`, `desktop-darwin-arm64`) and self-contained
Unix Headless (`headless-linux-x64`, `headless-linux-arm64`, `headless-darwin-arm64`,
`headless-darwin-x64`) releases independently so intranet deployments can ship only
the platforms they actually use and merge multiple platforms under the same tag.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import tarfile
import time
from http.client import HTTPException
from importlib import import_module
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener

desktop_builder = import_module("build-desktop-archives")
headless_builder = import_module("build-headless-archives")

DESKTOP_PLATFORMS = set(desktop_builder.PLATFORM_CONFIG.keys())
HEADLESS_PLATFORMS = set(headless_builder.HEADLESS_PLATFORM_CONFIG.keys())
ALL_PLATFORMS: dict[str, dict[str, object]] = {
    **desktop_builder.PLATFORM_CONFIG,
    **headless_builder.HEADLESS_PLATFORM_CONFIG,
}


def read_object(path: Path, *, allow_bom: bool = False) -> dict:
    try:
        encoding = "utf-8-sig" if allow_bom else "utf-8"
        result = json.loads(path.read_text(encoding=encoding))
    except ValueError as exc:
        raise ValueError(f"{path.name}: invalid JSON: {exc}") from exc
    if not isinstance(result, dict):
        raise ValueError(f"{path.name}: expected a JSON object")
    return result


def release_coordinates(platform: str, manifest: dict, root: str) -> tuple[str, str]:
    files = ALL_PLATFORMS[platform]
    manifest_name = str(files["manifest_name"])
    version, commit = manifest.get("version"), manifest.get("source_commit")
    if (
        not isinstance(version, str)
        or not isinstance(commit, str)
        or not re.fullmatch("[a-f0-9]{40}", commit)
    ):
        raise ValueError(f"{manifest_name}: invalid version or source_commit")
    tag = f"node-{commit}" if version == commit else f"v{version}"
    base = desktop_builder.desktop_asset_base(root, tag, True)
    if manifest.get("release_base_url") != base:
        raise ValueError(
            f"{manifest_name}: expected {base}; build with --base-url and --versioned-release-base"
        )
    if (
        manifest.get("platform") != platform
        or manifest.get("package") != files["descriptor_name"]
        or manifest.get("node_major") != 24
        or manifest.get("pnpm_version") != "11.7.0"
    ):
        raise ValueError(f"{manifest_name}: incompatible {platform} metadata")
    is_desktop = platform in DESKTOP_PLATFORMS
    required_ints = (
        ("shell_protocol", "updater_protocol", "data_epoch")
        if is_desktop
        else ("updater_protocol", "data_epoch")
    )
    for key in required_ints:
        value = manifest.get(key)
        if type(value) is not int or value < 1:
            raise ValueError(f"{manifest_name}: invalid {key}")
    if not is_desktop:
        if manifest.get("updater_protocol") != 1 or manifest.get("data_epoch") != 1:
            raise ValueError(
                f"{manifest_name}: headless requires updater_protocol=1 and data_epoch=1"
            )
        if "shell_protocol" in manifest or "installer" in manifest:
            raise ValueError(
                f"{manifest_name}: unexpected desktop fields on headless manifest"
            )
    notes = manifest.get("release_notes", "")
    if not isinstance(notes, str) or len(notes.encode("utf-16-le")) > 4000:
        raise ValueError(f"{manifest_name}: invalid release_notes")
    if platform != "desktop-darwin-arm64" and "macos_distribution" in manifest:
        raise ValueError(f"{manifest_name}: unexpected macos_distribution field")
    return tag, base


def asset_records(platform: str, manifest: dict, descriptor: dict, base: str) -> dict:
    files = ALL_PLATFORMS[platform]
    descriptor_name = str(files["descriptor_name"])
    manifest_name = str(files["manifest_name"])
    is_desktop = platform in DESKTOP_PLATFORMS
    keys = (
        ("version", "source_commit", "shell_protocol", "updater_protocol", "data_epoch")
        if is_desktop
        else ("version", "source_commit", "updater_protocol", "data_epoch")
    )
    for key in keys:
        if descriptor.get(key) != manifest[key] or type(descriptor[key]) is not type(
            manifest[key]
        ):
            raise ValueError(f"{descriptor_name}: {key} differs from {manifest_name}")
    records: dict[str, object] = {descriptor_name: manifest}
    if is_desktop:
        records[str(files["installer_name"])] = manifest.get("installer")
    for kind in ("runtime", "app"):
        entry = descriptor.get(kind)
        name = str(files[f"{kind}_archive"])
        if not isinstance(entry, dict) or entry.get("name") != name:
            raise ValueError(f"{descriptor_name}: expected {name}")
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


def verify_headless_app_trust_root(
    app_archive_path: Path, root: str, origin_kind: str, manifest: dict
) -> None:
    """Verify `.nano-release.json` inside `headless-app-*.tar.gz` matches the target private base."""
    try:
        with tarfile.open(app_archive_path, "r:gz") as tar:
            try:
                member = tar.getmember(".nano-release.json")
            except KeyError as exc:
                raise ValueError(
                    f"{app_archive_path.name}: missing .nano-release.json"
                ) from exc
            extracted = tar.extractfile(member)
            if extracted is None:
                raise ValueError(
                    f"{app_archive_path.name}: unreadable .nano-release.json"
                )
            meta = json.loads(extracted.read().decode("utf-8"))
    except (tarfile.TarError, OSError, ValueError) as exc:
        raise ValueError(
            f"{app_archive_path.name}: failed to validate .nano-release.json: {exc}"
        ) from exc
    if not isinstance(meta, dict):
        raise ValueError(
            f"{app_archive_path.name}: .nano-release.json must be an object"
        )
    if meta.get("trusted_release_base_url") != root or meta.get(
        "allow_private_http_release_base"
    ) is not (origin_kind == "private_http"):
        raise ValueError(
            f"{app_archive_path.name}: .nano-release.json expected trusted_release_base_url={root} "
            f"and allow_private_http_release_base={origin_kind == 'private_http'}"
        )
    if meta.get("source_commit") != manifest["source_commit"]:
        raise ValueError(
            f"{app_archive_path.name}: .nano-release.json source_commit differs from manifest"
        )


def replace_with_retry(
    src: Path,
    dest: Path,
    *,
    retries: int = 5,
    base_delay: float = 0.05,
    sleep_fn=time.sleep,
) -> None:
    """Atomically replace `dest` with `src`, retrying transient Windows file locks."""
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
    """Follow the same encrypted-only redirects allowed by Desktop and offline Headless."""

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


def publish_file_atomically(src: Path, dest: Path, entry: dict) -> None:
    """Install one immutable asset into `<download_dir>/<tag>/<name>`, verifying duplicates."""
    if dest.is_symlink():
        raise ValueError(f"existing version {dest} is a symlink")
    if dest.exists():
        with dest.open("rb") as stream:
            verify_bytes(stream, entry, f"immutable version {dest}")
        return
    with NamedTemporaryFile(
        prefix=f".{dest.name}.", dir=dest.parent, delete=False
    ) as tmp:
        tmp_path = Path(tmp.name)
    try:
        shutil.copyfile(src, tmp_path)
        tmp_path.chmod(0o644)
        with tmp_path.open("rb") as stream:
            verify_bytes(stream, entry, f"staged {dest.name}")
        try:
            os.link(tmp_path, dest)
        except FileExistsError:
            with dest.open("rb") as stream:
                verify_bytes(stream, entry, f"immutable version {dest}")
        except OSError:
            replace_with_retry(tmp_path, dest)
            tmp_path = None  # type: ignore[assignment]
    finally:
        if tmp_path is not None and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


def discover_platforms(source: Path) -> list[str]:
    """Auto-discover every supported platform manifest present in `source`."""
    found = [
        platform
        for platform, files in sorted(ALL_PLATFORMS.items())
        if (source / str(files["manifest_name"])).is_file()
    ]
    if not found:
        raise ValueError(
            f"No supported release manifests found in {source}. "
            f"Expected one or more of: {', '.join(str(f['manifest_name']) for f in ALL_PLATFORMS.values())}"
        )
    return found


def publish_platform(
    platform: str,
    source: Path,
    download_dir: Path,
    manifest_dir: Path,
    raw_root: str,
    im_url: str | None,
) -> Path:
    """Verify, serve, and anonymously read back all assets for one platform before activation."""
    if platform not in ALL_PLATFORMS:
        raise ValueError(f"Unsupported platform: {platform}")
    files = ALL_PLATFORMS[platform]
    manifest_name = str(files["manifest_name"])
    descriptor_name = str(files["descriptor_name"])
    is_desktop = platform in DESKTOP_PLATFORMS

    root, origin_kind = desktop_builder.normalize_release_base_url(raw_root)
    manifest = read_object(source / manifest_name, allow_bom=True)
    tag, base = release_coordinates(platform, manifest, root)

    preset_im_origin: str | None = None
    if is_desktop:
        defaults = read_object(source / "desktop-defaults.json")
        if defaults.get("trusted_release_base_url") != root or defaults.get(
            "allow_private_http_release_base"
        ) is not (origin_kind == "private_http"):
            raise ValueError(
                f"desktop-defaults.json: expected trusted release root {root}"
            )
        if isinstance(defaults.get("default_im_origin"), str):
            preset_im_origin = defaults["default_im_origin"]
    else:
        verify_headless_app_trust_root(
            source / str(files["app_archive"]), root, origin_kind, manifest
        )

    asset_origin = urlsplit(root)
    im_origin, _ = desktop_builder.normalize_im_origin(
        im_url or preset_im_origin or f"{asset_origin.scheme}://{asset_origin.netloc}"
    )

    records = asset_records(
        platform, manifest, read_object(source / descriptor_name), base
    )
    for name, entry in records.items():
        candidate = source / name
        if not candidate.is_file():
            raise ValueError(f"missing candidate file: {name}")
        with candidate.open("rb") as stream:
            verify_bytes(stream, entry, f"candidate {name}")

    download_dir.mkdir(parents=True, exist_ok=True)
    destination = download_dir / tag
    if destination.is_symlink():
        raise ValueError(f"existing version directory {destination} is a symlink")
    destination.mkdir(exist_ok=True)
    for name, entry in records.items():
        publish_file_atomically(source / name, destination / name, entry)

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
        pointer = Path(tmp) / manifest_name
        pointer.write_bytes(desktop_builder.encoded(manifest))
        Path(tmp).chmod(0o711)
        token = Path(tmp).name.removeprefix(".activate-")
        url = f"{im_origin}/install/candidates/{token}/{manifest_name}"
        try:
            with opener.open(url, timeout=30) as response:
                preview = json.load(response)
            if any(preview.get(k) != v for k, v in manifest.items()):
                raise ValueError("IM returned different candidate metadata")
        except (AttributeError, ValueError, HTTPException, OSError) as exc:
            raise ValueError(
                f"IM at {im_origin} did not accept {manifest_name}: {exc}. "
                "Check the running IM version, manifest directory, release base and private HTTP configuration."
            ) from exc
        target_manifest = manifest_dir / manifest_name
        replace_with_retry(pointer, target_manifest)
    print(f"Activated {platform} {manifest['version']}: {target_manifest}")
    return target_manifest


def unpublish_platform(platform: str, manifest_dir: Path) -> bool:
    """Withdraw a single platform's active manifest without touching any other platform."""
    if platform not in ALL_PLATFORMS:
        raise ValueError(f"Unsupported platform: {platform}")
    manifest_path = manifest_dir / str(ALL_PLATFORMS[platform]["manifest_name"])
    if not manifest_path.exists():
        print(f"Already unpublished {platform}: {manifest_path}")
        return False
    manifest_path.unlink()
    print(f"Unpublished {platform}: removed {manifest_path}")
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source",
        type=Path,
        help="Build output directory containing one or more platform manifests and archives",
    )
    parser.add_argument(
        "--platform",
        action="append",
        choices=sorted(ALL_PLATFORMS.keys()),
        help="Specific platform(s) to publish (defaults to auto-discovering manifests in --source)",
    )
    parser.add_argument(
        "--unpublish",
        action="append",
        choices=sorted(ALL_PLATFORMS.keys()),
        help="Withdraw active manifest for specific platform(s) without affecting other platforms",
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
            help=f"Defaults to {variable}",
        )
    parser.add_argument(
        "--im-url",
        default=os.getenv("IM_PUBLIC_URL"),
        help="Running IM origin (defaults to the package's IM or download origin)",
    )
    args = parser.parse_args()
    try:
        if args.unpublish:
            if not args.manifest_dir:
                raise ValueError(
                    "--manifest-dir (or IM_NODE_RELEASE_DIR) is required for --unpublish"
                )
            for platform in args.unpublish:
                unpublish_platform(platform, args.manifest_dir)
            if not args.source:
                return
        if not args.source:
            raise ValueError(
                "Provide --source to publish or --unpublish to withdraw a platform"
            )
        if not args.download_dir or not args.manifest_dir or not args.base_url:
            raise ValueError(
                "--download-dir, --manifest-dir, and --base-url (or IM_DOWNLOAD_DIR / IM_NODE_RELEASE_DIR / IM_RELEASE_BASE_URL) are required"
            )
        platforms = args.platform or discover_platforms(args.source)
        for platform in platforms:
            publish_platform(
                platform,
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
