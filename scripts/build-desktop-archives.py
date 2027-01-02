#!/usr/bin/env python3
"""Build split runtime + app (+ frontend/trajectory UI) archives for Crewden Desktop.

Always fetches and SHA-256 verifies the pinned official Node.js distribution binaries
from nodejs.org (never copying whatever `node` happens to be on the build host's PATH).
"""

from __future__ import annotations

import argparse
import ipaddress
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.parse
import zipfile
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
digest_file = graph.digest_file
collect_files = graph.collect_files

ROOT = Path(__file__).resolve().parents[1]
STORE = ROOT / "node_modules/.pnpm"
NODE_VERSION = (ROOT / "packaging/node-version").read_text(encoding="utf-8").strip()
NODE_DIST_BASE = f"https://nodejs.org/dist/v{NODE_VERSION}"
CUA_DRIVER_VERSION = "0.87.0"
CUA_DRIVER_DARWIN_ARM64_SHA256 = (
    "41ecbd3418a905c92624c11514ace06728181fbd5d5fde3b46d3e68d311a435a"
)
CUA_DRIVER_DARWIN_ARM64_ARCHIVE = "desktop-cua-driver-darwin-arm64.tar.gz"
CUA_DRIVER_DARWIN_ARM64_DESCRIPTOR = "desktop-cua-driver-darwin-arm64.json"
CUA_DRIVER_WIN32_X64_SHA256 = (
    "3318de3886c23a0724a31b163daf24260e8ccce78384299cb0e58ad6ea4bd03b"
)
CUA_DRIVER_WIN32_X64_ARCHIVE = "desktop-cua-driver-win32-x64.zip"
CUA_DRIVER_WIN32_X64_DESCRIPTOR = "desktop-cua-driver-win32-x64.json"

DESKTOP_SHELL_PROTOCOL_PATH = (
    ROOT / "packages/product-contracts/src/desktop-shell-protocol.json"
)


def _load_desktop_shell_protocols() -> dict[str, int]:
    """Load canonical Desktop shell_protocol versions from the shared contract SSOT."""
    raw = json.loads(DESKTOP_SHELL_PROTOCOL_PATH.read_text(encoding="utf-8"))
    platforms = raw.get("platforms")
    if not isinstance(platforms, dict):
        raise ValueError(f"Missing platforms table in {DESKTOP_SHELL_PROTOCOL_PATH}")
    resolved: dict[str, int] = {}
    for platform in ("desktop-darwin-arm64", "desktop-win32-x64"):
        entry = platforms.get(platform)
        version = entry.get("shell_protocol") if isinstance(entry, dict) else None
        if not isinstance(version, int) or isinstance(version, bool) or version < 1:
            raise ValueError(
                f"Invalid shell_protocol for {platform} in {DESKTOP_SHELL_PROTOCOL_PATH}"
            )
        resolved[platform] = version
    return resolved


_SHELL_PROTOCOLS = _load_desktop_shell_protocols()

PLATFORM_CONFIG = {
    "desktop-darwin-arm64": {
        "shell_protocol": _SHELL_PROTOCOLS["desktop-darwin-arm64"],
        "node_archive": f"node-v{NODE_VERSION}-darwin-arm64.tar.gz",
        "node_subdir": f"node-v{NODE_VERSION}-darwin-arm64",
        "installer_name": "Crewden-Desktop-arm64.dmg",
        "descriptor_name": "desktop-darwin-arm64.json",
        "manifest_name": "manifest.desktop-darwin-arm64.json",
        "runtime_archive": "desktop-runtime-darwin-arm64.tar.gz",
        "app_archive": "desktop-app-darwin-arm64.tar.gz",
        "foreign_parts": {
            "linux-x64",
            "linux-arm64",
            "darwin-x64",
            "win32-x64",
            "win32-arm64",
            "win10-x64",
            "win10-arm64",
        },
    },
    "desktop-win32-x64": {
        "shell_protocol": _SHELL_PROTOCOLS["desktop-win32-x64"],
        "node_archive": f"node-v{NODE_VERSION}-win-x64.zip",
        "node_subdir": f"node-v{NODE_VERSION}-win-x64",
        "installer_name": "Crewden-Desktop-Setup-x64.exe",
        "descriptor_name": "desktop-win32-x64.json",
        "manifest_name": "manifest.desktop-win32-x64.json",
        "runtime_archive": "desktop-runtime-win32-x64.tar.gz",
        "app_archive": "desktop-app-win32-x64.tar.gz",
        "foreign_parts": set(graph.WINDOWS_X64_FOREIGN_PARTS),
    },
}


def normalize_commit_sha(raw_commit: str, repo_root: Path = ROOT) -> str:
    """Resolve any git revision or short SHA to a canonical 40-char lowercase commit SHA.

    Args:
      raw_commit: User-supplied commit ref/SHA, or empty string for `HEAD`.
      repo_root: Git repository root used for `git rev-parse`.

    Returns:
      Verified 40-character lowercase hexadecimal commit SHA.
    """
    target = raw_commit.strip() or "HEAD"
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
            f"Invalid --source-commit '{raw_commit}': {exc.stderr.strip() or 'not a valid git commit'}"
        ) from exc
    if not re.fullmatch(r"[a-f0-9]{40}", resolved):
        raise ValueError(
            f"Resolved commit '{resolved}' is not a 40-character lowercase hex SHA"
        )
    return resolved


def classify_origin_security(raw_url: str) -> tuple[str, str | None]:
    """Classify an HTTP(S) URL origin using strict literal IP parsing and reserved-domain rules.

    Args:
      raw_url: Candidate URL or origin string.

    Returns:
      Tuple `(kind, normalized_origin)` where `kind` is one of `'https'`, `'loopback_http'`,
      `'private_http'`, `'rejected_public_http'`, or `'invalid'`.
    """
    trimmed = raw_url.strip()
    if not trimmed:
        return "invalid", None
    parsed = urllib.parse.urlsplit(trimmed)
    scheme = parsed.scheme.lower()
    if (
        scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.username
        or parsed.password
    ):
        return "invalid", None
    try:
        port = parsed.port
    except ValueError:
        return "invalid", None

    host = parsed.hostname.lower()
    bracketed_host = f"[{host}]" if ":" in host else host
    default_port = 443 if scheme == "https" else 80
    netloc = (
        bracketed_host
        if port is None or port == default_port
        else f"{bracketed_host}:{port}"
    )
    normalized_origin = f"{scheme}://{netloc}"

    if scheme == "https":
        return "https", normalized_origin

    if host == "crewden.work" or host.endswith(".crewden.work"):
        return "rejected_public_http", normalized_origin
    if host == "localhost":
        return "loopback_http", normalized_origin

    if re.fullmatch(r"\d{1,3}(?:\.\d{1,3}){3}", host):
        octets = host.split(".")
        if any(len(part) > 1 and part.startswith("0") for part in octets):
            return "rejected_public_http", normalized_origin
        nums = [int(part) for part in octets]
        if any(n < 0 or n > 255 for n in nums):
            return "rejected_public_http", normalized_origin
        if nums[0] == 127:
            return "loopback_http", normalized_origin
        if (
            nums[0] == 10
            or (nums[0] == 172 and 16 <= nums[1] <= 31)
            or (nums[0] == 192 and nums[1] == 168)
        ):
            return "private_http", normalized_origin
        return "rejected_public_http", normalized_origin

    if ":" in host:
        try:
            ipv6 = ipaddress.IPv6Address(host)
        except ValueError:
            return "invalid", None
        if ipv6.is_loopback:
            return "loopback_http", normalized_origin
        first_word = int(ipv6) >> 112
        if (first_word & 0xFE00) == 0xFC00 or (first_word & 0xFFC0) == 0xFE80:
            return "private_http", normalized_origin
        return "rejected_public_http", normalized_origin

    if (
        host.endswith(".local")
        and len(host) > len(".local")
        and not host.startswith(".")
    ):
        return "private_http", normalized_origin
    return "rejected_public_http", normalized_origin


def normalize_im_origin(raw_origin: str) -> tuple[str, str]:
    """Validate and normalize a preset Desktop IM origin (`scheme://host[:port]`).

    Args:
      raw_origin: Candidate IM origin string.

    Returns:
      Tuple `(normalized_origin, security_kind)`.
    """
    parsed = urllib.parse.urlsplit(raw_origin.strip())
    if parsed.query or parsed.fragment or parsed.path not in ("", "/"):
        raise ValueError(
            f"Invalid --default-im-origin '{raw_origin}': expected scheme://host[:port] without path or query"
        )
    kind, origin = classify_origin_security(raw_origin)
    if kind in ("invalid", "rejected_public_http") or not origin:
        raise ValueError(
            f"Disallowed --default-im-origin '{raw_origin}': official and public domains require https://"
        )
    return origin, kind


def normalize_release_base_url(raw_base: str) -> tuple[str, str]:
    """Validate and normalize a self-hosted release base URL prefix ending with `/`.

    Args:
      raw_base: Candidate release base URL prefix.

    Returns:
      Tuple `(normalized_base_with_slash, security_kind)`.
    """
    parsed = urllib.parse.urlsplit(raw_base.strip())
    if parsed.query or parsed.fragment or parsed.username or parsed.password:
        raise ValueError(
            f"Invalid --base-url '{raw_base}': query, fragment, and userinfo are not allowed"
        )
    kind, origin = classify_origin_security(raw_base)
    if kind in ("invalid", "rejected_public_http") or not origin:
        raise ValueError(
            f"Disallowed --base-url '{raw_base}': official and public domains require https://"
        )
    clean_path = parsed.path.rstrip("/")
    return f"{origin}{clean_path}/", kind


def usage_distribution_defaults(
    receiver: str, channel: str, allow_private_http: bool, token: str
) -> dict[str, object]:
    """Validate explicit distribution metadata without enabling user collection.

    Args:
      receiver: Full statistics ingestion URL, or empty to omit the capability.
      channel: Non-personal fixed distribution channel.
      allow_private_http: Explicit permission for a private or loopback receiver.
      token: Distribution-only bearer value, required when reporting is configured.
    """
    if not receiver and not token:
        return {}
    if not re.fullmatch(r"[!-~]{1,512}", token):
        raise ValueError("Invalid or missing statistics write token")
    parsed = urllib.parse.urlsplit(receiver.strip())
    kind, origin = classify_origin_security(receiver)
    if (
        not origin
        or kind in ("invalid", "rejected_public_http")
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or parsed.path != "/im/v1/usage/ingest"
        or len(receiver) > 2048
        or re.search(r"[\s\\?#]", receiver)
        or (kind != "https" and not allow_private_http)
    ):
        raise ValueError(
            "Invalid --usage-receiver-url: expected /im/v1/usage/ingest over HTTPS or explicitly allowed private HTTP"
        )
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,80}", channel):
        raise ValueError("Invalid --usage-channel: use a fixed channel identifier")
    return {
        "usage_receiver_url": origin + parsed.path,
        "usage_write_token": token,
        "usage_channel": channel,
        "usage_allow_private_http": kind != "https",
    }


def desktop_asset_base(trusted_root: str | None, tag: str, versioned: bool) -> str:
    """Select download URLs while keeping the installed trust root stable."""
    if versioned:
        if trusted_root is None:
            raise ValueError("--versioned-release-base requires --base-url")
        if not re.fullmatch(
            r"node-[a-f0-9]{40}|v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)",
            tag,
        ):
            raise ValueError(f"Invalid release version tag: {tag}")
        return f"{trusted_root}{tag}/"
    return (
        trusted_root
        or f"https://github.com/Mrchen116/nano-multiagent/releases/download/{tag}/"
    )


def download_url_to_file(url: str, dest: Path) -> None:
    """Download with curl range-resume loop (handles partial transfers cleanly across macOS/Linux/Windows)."""
    part = dest.with_name(dest.name + ".part")
    curl_bin = "curl.exe" if os.name == "nt" else "curl"
    last_err: Exception | None = None
    for attempt in range(8):
        res = subprocess.run(
            [
                curl_bin,
                "--http1.1",
                "--fail",
                "--location",
                "--silent",
                "--show-error",
                "-C",
                "-",
                url,
                "-o",
                str(part),
            ]
        )
        if res.returncode == 0:
            part.replace(dest)
            return
        if res.returncode == 33:
            # Server rejected range or file already complete/corrupt -> restart clean once
            part.unlink(missing_ok=True)
        last_err = RuntimeError(
            f"curl exited with {res.returncode} on attempt {attempt + 1} for {url}"
        )
    raise last_err or RuntimeError(f"Failed to download {url}")


def ensure_official_node_archive(
    archive_name: str, node_subdir: str, cache_dir: Path
) -> Path:
    """Download and SHA-256 verify the pinned official Node.js distribution for an explicit archive name."""
    extracted_root = cache_dir / node_subdir
    marker = extracted_root / ".verified-sha256"
    cache_dir.mkdir(parents=True, exist_ok=True)

    shasums_path = cache_dir / f"SHASUMS256-v{NODE_VERSION}.txt"
    if not shasums_path.is_file():
        download_url_to_file(f"{NODE_DIST_BASE}/SHASUMS256.txt", shasums_path)

    expected_sha = None
    for line in shasums_path.read_text(encoding="utf-8").splitlines():
        parts = line.strip().split()
        if len(parts) == 2 and parts[1].lstrip("*") == archive_name:
            expected_sha = parts[0]
            break
    if not expected_sha:
        raise RuntimeError(f"Could not find {archive_name} in official SHASUMS256.txt")

    if marker.is_file() and marker.read_text(encoding="utf-8").strip() == expected_sha:
        return extracted_root

    archive_path = cache_dir / archive_name
    if not archive_path.is_file() or digest_file(archive_path) != expected_sha:
        archive_path.unlink(missing_ok=True)
        download_url_to_file(f"{NODE_DIST_BASE}/{archive_name}", archive_path)
        actual_sha = digest_file(archive_path)
        if actual_sha != expected_sha:
            archive_path.unlink(missing_ok=True)
            raise RuntimeError(
                f"SHA-256 mismatch for {archive_name}: {actual_sha} != {expected_sha}"
            )

    if extracted_root.exists():
        shutil.rmtree(extracted_root)
    if archive_name.endswith(".tar.gz"):
        with tarfile.open(archive_path, "r:gz") as tar:
            tar.extractall(cache_dir)
    else:
        with zipfile.ZipFile(archive_path, "r") as zf:
            zf.extractall(cache_dir)
    marker.write_text(expected_sha + "\n", encoding="utf-8")
    return extracted_root


def ensure_official_node(platform: str, cache_dir: Path) -> Path:
    """Download and SHA-256 verify the pinned official Node.js distribution for the target platform."""
    cfg = PLATFORM_CONFIG[platform]
    return ensure_official_node_archive(
        str(cfg["node_archive"]), str(cfg["node_subdir"]), cache_dir
    )


def ensure_locked_pnpm(cache_dir: Path) -> Path:
    """Fetch the locked pnpm@11.7.0 package tarball for self-contained runtime tooling."""
    pnpm_root = cache_dir / "pnpm-11.7.0" / "package"
    if (pnpm_root / "bin/pnpm.cjs").is_file():
        return pnpm_root
    tgz = cache_dir / "pnpm-11.7.0.tgz"
    if not tgz.is_file():
        download_url_to_file("https://registry.npmjs.org/pnpm/-/pnpm-11.7.0.tgz", tgz)
    dest = cache_dir / "pnpm-11.7.0"
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(tgz, "r:gz") as tar:
        tar.extractall(dest)
    return pnpm_root


def ensure_official_cua_driver(
    cache_dir: Path,
    explicit_archive: Path | None = None,
    platform: str = "desktop-darwin-arm64",
) -> tuple[Path, str]:
    """Download and SHA-256 verify the official CuaDriver archive for macOS arm64 or Windows x64."""
    if explicit_archive is not None:
        resolved = explicit_archive.resolve()
        if not resolved.is_file() or resolved.stat().st_size <= 0:
            raise ValueError(
                f"--cua-driver-archive '{explicit_archive}' must exist and have non-zero size"
            )
        return resolved, digest_file(resolved)
    cache_dir.mkdir(parents=True, exist_ok=True)
    if platform == "desktop-win32-x64":
        archive_path = (
            cache_dir / f"cua-driver-rs-{CUA_DRIVER_VERSION}-windows-x86_64-cli.zip"
        )
        if (
            not archive_path.is_file()
            or digest_file(archive_path) != CUA_DRIVER_WIN32_X64_SHA256
        ):
            archive_path.unlink(missing_ok=True)
            download_url_to_file("https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.87.0/cua-driver-rs-0.87.0-windows-x86_64-cli.zip", archive_path)  # fmt: skip
            actual_sha = digest_file(archive_path)
            if actual_sha != CUA_DRIVER_WIN32_X64_SHA256:
                archive_path.unlink(missing_ok=True)
                raise RuntimeError(
                    f"SHA-256 mismatch for Windows CuaDriver archive: {actual_sha} != {CUA_DRIVER_WIN32_X64_SHA256}"
                )
        return archive_path, CUA_DRIVER_WIN32_X64_SHA256
    archive_path = cache_dir / f"cua-driver-rs-{CUA_DRIVER_VERSION}-darwin-arm64.tar.gz"
    if (
        not archive_path.is_file()
        or digest_file(archive_path) != CUA_DRIVER_DARWIN_ARM64_SHA256
    ):
        archive_path.unlink(missing_ok=True)
        download_url_to_file("https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.87.0/cua-driver-rs-0.87.0-darwin-arm64.tar.gz", archive_path)  # fmt: skip
        actual_sha = digest_file(archive_path)
        if actual_sha != CUA_DRIVER_DARWIN_ARM64_SHA256:
            archive_path.unlink(missing_ok=True)
            raise RuntimeError(
                f"SHA-256 mismatch for CuaDriver archive: {actual_sha} != {CUA_DRIVER_DARWIN_ARM64_SHA256}"
            )
    return archive_path, CUA_DRIVER_DARWIN_ARM64_SHA256


def store_path(package: Path) -> str:
    return graph.store_path(package, STORE)


def build_graph(foreign_parts: set[str]):
    return graph.build_graph(ROOT, STORE, foreign_parts)


def write_tar_gz(
    out_dir: Path, name: str, entries: dict[str, Path | bytes]
) -> dict[str, object]:
    out_path = out_dir / name
    with gzip_deterministic(out_path) as gz_stream:
        with tarfile.open(fileobj=gz_stream, mode="w") as tar:
            for relative, source in sorted(entries.items()):
                info = tarfile.TarInfo(name=relative)
                info.mtime = 946684800
                info.uid = 0
                info.gid = 0
                info.uname = ""
                info.gname = ""
                if isinstance(source, bytes):
                    info.size = len(source)
                    info.mode = 0o644
                    tar.addfile(info, io.BytesIO(source))
                else:
                    stat = source.stat()
                    is_exec = bool(stat.st_mode & 0o111) or relative.endswith(
                        (".exe", "bin/node", "bin/git", "spawn-helper")
                    )
                    info.size = stat.st_size
                    info.mode = 0o755 if is_exec else 0o644
                    with source.open("rb") as reader:
                        tar.addfile(info, reader)
    return {
        "name": name,
        "size": out_path.stat().st_size,
        "sha256": digest_file(out_path),
    }


class gzip_deterministic:
    """Context manager producing deterministic gzip output (mtime=0)."""

    def __init__(self, path: Path):
        self.path = path
        self.raw = None
        self.gz = None

    def __enter__(self):
        import gzip

        self.raw = self.path.open("wb")
        self.gz = gzip.GzipFile(
            filename="", mode="wb", fileobj=self.raw, compresslevel=6, mtime=0
        )
        return self.gz

    def __exit__(self, exc_type, exc, tb):
        if self.gz is not None:
            self.gz.close()
        if self.raw is not None:
            self.raw.close()


def attach_platform_runtime_and_host(
    platform: str,
    app: dict[str, object],
    runtime: dict[str, object],
    node_root: Path,
    root: Path = ROOT,
) -> None:
    """Populate platform-specific Node runtime binaries and required Windows gateway host executable."""
    if platform == "desktop-darwin-arm64":
        runtime["bin/node"] = node_root / "bin/node"
        runtime["NODE-LICENSE"] = node_root / "LICENSE"
        return

    runtime["node.exe"] = node_root / "node.exe"
    runtime["NODE-LICENSE"] = node_root / "LICENSE"
    desktop_host_exe = root / "dist/desktop-windows-build/DesktopGatewayHost.exe"
    if not desktop_host_exe.is_file():
        raise RuntimeError(
            f"Missing compiled Windows gateway host at {desktop_host_exe}; "
            "compile packaging/desktop/windows/DesktopGatewayHost.cs before building desktop-win32-x64 archives"
        )
    job_runner_exe = root / "dist/desktop-windows-build/WindowsJobRunner.exe"
    if not job_runner_exe.is_file():
        raise RuntimeError(
            f"Missing compiled Windows job runner at {job_runner_exe}; "
            "compile packaging/windows-host/WindowsJobRunner.cs before building desktop-win32-x64 archives"
        )
    app["apps/node/lib/DesktopGatewayHost.exe"] = desktop_host_exe
    app["packages/cli-runtime/lib/WindowsJobRunner.exe"] = job_runner_exe
    desktop_host_config = (
        root / "dist/desktop-windows-build/DesktopGatewayHost.exe.config"
    )
    if not desktop_host_config.is_file():
        desktop_host_config = (
            root / "packaging/desktop/windows/DesktopGatewayHost.exe.config"
        )
    if not desktop_host_config.is_file():
        desktop_host_config = (
            ROOT / "packaging/desktop/windows/DesktopGatewayHost.exe.config"
        )
    app["apps/node/lib/DesktopGatewayHost.exe.config"] = desktop_host_config


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", choices=sorted(PLATFORM_CONFIG), required=True)
    parser.add_argument("--out-dir", type=Path, default=ROOT / "dist/desktop-release")
    parser.add_argument(
        "--installer",
        type=Path,
        default=None,
        help="Built DMG or Setup.exe installer path (optional when building embedded seed archives)",
    )
    parser.add_argument("--version", default=os.environ.get("RELEASE_VERSION", ""))
    parser.add_argument("--source-commit", default="")
    parser.add_argument(
        "--base-url",
        default=os.environ.get("IM_RELEASE_BASE_URL", ""),
        help="Trusted self-hosted release base URL prefix",
    )
    parser.add_argument(
        "--versioned-release-base",
        action="store_true",
        help="Place private release URLs below a version tag under the trusted base",
    )
    parser.add_argument(
        "--default-im-origin",
        default=os.environ.get("CREWDEN_DEFAULT_IM_ORIGIN", ""),
        help="Optional preset default IM origin written to desktop-defaults.json",
    )
    parser.add_argument(
        "--cache-dir", type=Path, default=ROOT / ".cache/desktop-archives"
    )
    parser.add_argument(
        "--extra-app-note",
        default="",
        help="Optional marker file content in app archive for update tests",
    )
    parser.add_argument(
        "--usage-receiver-url", default=os.environ.get("CREWDEN_USAGE_RECEIVER_URL", "")
    )
    parser.add_argument(
        "--usage-channel", default=os.environ.get("CREWDEN_USAGE_CHANNEL", "official")
    )
    parser.add_argument("--usage-allow-private-http", action="store_true")
    parser.add_argument(
        "--usage-write-token", default=os.environ.get("CREWDEN_USAGE_WRITE_TOKEN", "")
    )
    parser.add_argument(
        "--cua-driver-archive",
        type=Path,
        default=None,
        help="Optional local CuaDriver darwin-arm64 tarball for offline builds or tests",
    )
    parser.add_argument(
        "--skip-cua-driver",
        action="store_true",
        help="Skip bundling CuaDriver seed archive (for offline test fixtures only)",
    )
    parser.add_argument(
        "--private-git-dir",
        type=Path,
        default=None,
        help="Optional local prepared private Git directory for offline builds or tests",
    )
    parser.add_argument(
        "--skip-private-git",
        action="store_true",
        help="Skip bundling private Git (for offline test fixtures only)",
    )
    args = parser.parse_args()
    usage_defaults = usage_distribution_defaults(
        args.usage_receiver_url,
        args.usage_channel,
        args.usage_allow_private_http,
        args.usage_write_token,
    )

    cfg = PLATFORM_CONFIG[args.platform]
    commit = normalize_commit_sha(args.source_commit, ROOT)
    version = args.version.strip() or commit
    tag = f"node-{commit}" if version == commit else f"v{version}"

    custom_base_url: str | None = None
    allow_private_http_base = False
    if args.base_url.strip():
        normalized_base, base_kind = normalize_release_base_url(args.base_url)
        custom_base_url = normalized_base
        allow_private_http_base = base_kind == "private_http"

    base = desktop_asset_base(custom_base_url, tag, args.versioned_release_base)

    preset_im_origin: str | None = None
    if args.default_im_origin.strip():
        preset_im_origin, _origin_kind = normalize_im_origin(args.default_im_origin)

    metadata: dict[str, object] = {
        "source_commit": commit,
        "updater_protocol": 1,
        "data_epoch": 1,
        "shell_protocol": cfg["shell_protocol"],
    }
    nano_release_meta: dict[str, object] = {
        "version": version,
        **metadata,
        **({} if args.skip_private_git else {"bundled_private_git": True}),
    }
    if image := os.environ.get("CREWDEN_RELEASE_IM_IMAGE"):
        if not re.fullmatch(
            r"ghcr\.io/mrchen116/crewden-im@sha256:[a-f0-9]{64}", image
        ):
            raise ValueError("Expected a pinned Crewden IM image")
        nano_release_meta["im_image"] = image
    if custom_base_url is not None:
        nano_release_meta["trusted_release_base_url"] = custom_base_url
        nano_release_meta["allow_private_http_release_base"] = allow_private_http_base

    frontend_dist = ROOT / "src/IM/frontend/dist"
    trajectory_dist = ROOT / "packages/dsh-trajectory-viewer/dist"
    if not (frontend_dist / "index.html").is_file():
        raise RuntimeError(
            f"Missing frontend dist at {frontend_dist}; build frontend first"
        )
    if not (trajectory_dist / "index.html").is_file():
        raise RuntimeError(
            f"Missing trajectory viewer dist at {trajectory_dist}; build trajectory viewer first"
        )

    node_root = ensure_official_node(args.platform, args.cache_dir)
    pnpm_root = ensure_locked_pnpm(args.cache_dir)

    out_dir = args.out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    foreign_parts = set(cfg["foreign_parts"])

    app, runtime, _groups = build_graph(foreign_parts)
    app.update(graph.tracked_release_assets(ROOT))

    app["package.json"] = ROOT / "package.json"
    app[".nano-release.json"] = encoded(nano_release_meta)
    app.update(collect_files(frontend_dist, "ui/frontend", set()))
    app.update(collect_files(trajectory_dist, "ui/trajectory", set()))
    if args.extra_app_note:
        app["ui/frontend/build-note.txt"] = args.extra_app_note.encode("utf-8")

    if (
        "apps/node/lib/cli.js" not in app
        or "apps/im-server/lib/main.js" not in app
        or "apps/im-server/lib/schema.sql" not in app
    ):
        raise RuntimeError(
            "Build the Node workspace (`pnpm build`) before creating desktop archives"
        )

    attach_platform_runtime_and_host(args.platform, app, runtime, node_root, ROOT)

    if not args.skip_private_git:
        if args.platform == "desktop-darwin-arm64":
            min_macos = json.loads(
                (ROOT / "apps/desktop/tauri.conf.json").read_text(encoding="utf-8")
            )["bundle"]["macOS"]["minimumSystemVersion"]
            runtime.update(
                private_git.ensure_macos_private_git(
                    args.cache_dir,
                    min_macos,
                    explicit_dir=args.private_git_dir,
                    downloader=download_url_to_file,
                )
            )
        else:
            runtime.update(
                private_git.ensure_windows_private_git(
                    args.cache_dir,
                    explicit_dir=args.private_git_dir,
                    downloader=download_url_to_file,
                )
            )

    runtime["layout.mjs"] = ROOT / "packaging/desktop/layout.mjs"
    runtime.update(collect_files(pnpm_root, "tooling/node_modules/pnpm", foreign_parts))

    runtime_info = write_tar_gz(out_dir, cfg["runtime_archive"], runtime)
    app_info = write_tar_gz(out_dir, cfg["app_archive"], app)

    installer_name = str(cfg["installer_name"])
    if args.installer is not None:
        if not args.installer.is_file() or args.installer.stat().st_size <= 0:
            raise ValueError(
                f"--installer '{args.installer}' must exist and have non-zero size"
            )
        installer_dest = out_dir / installer_name
        if args.installer.resolve() != installer_dest.resolve():
            shutil.copy2(args.installer, installer_dest)
        installer_fields = graph.file_metadata(installer_dest)
    else:
        installer_fields = {"size": 1, "sha256": "0" * 64}

    descriptor = {
        "version": version,
        **metadata,
        "runtime": {**runtime_info, "download_url": base + str(runtime_info["name"])},
        "app": {**app_info, "download_url": base + str(app_info["name"])},
    }
    descriptor_path = out_dir / cfg["descriptor_name"]
    descriptor_path.write_bytes(encoded(descriptor))

    release = {"version": version, **metadata}
    if custom_base_url is not None:
        release["release_base_url"] = base
    manifest_path = out_dir / cfg["manifest_name"]
    manifest = graph.write_split_manifest(
        manifest_path,
        descriptor_path,
        args.platform,
        base,
        release,
        {"download_url": base + installer_name, **installer_fields},
    )

    cua_driver_meta: dict[str, object] | None = None
    if args.platform == "desktop-darwin-arm64" and not args.skip_cua_driver:
        cua_src, cua_sha = ensure_official_cua_driver(
            args.cache_dir, args.cua_driver_archive, platform="desktop-darwin-arm64"
        )
        cua_dest = out_dir / CUA_DRIVER_DARWIN_ARM64_ARCHIVE
        if cua_src.resolve() != cua_dest.resolve():
            shutil.copy2(cua_src, cua_dest)
        cua_driver_meta = {
            "version": CUA_DRIVER_VERSION,
            "archive": CUA_DRIVER_DARWIN_ARM64_ARCHIVE,
            "sha256": cua_sha,
            "size": cua_dest.stat().st_size,
            "bundle_id": "com.trycua.driver",
            "app_name": "Cua Driver",
        }
        (out_dir / CUA_DRIVER_DARWIN_ARM64_DESCRIPTOR).write_bytes(
            encoded(cua_driver_meta)
        )
    elif args.platform == "desktop-win32-x64" and not args.skip_cua_driver:
        cua_src, cua_sha = ensure_official_cua_driver(
            args.cache_dir, args.cua_driver_archive, platform="desktop-win32-x64"
        )
        cua_dest = out_dir / CUA_DRIVER_WIN32_X64_ARCHIVE
        if cua_src.resolve() != cua_dest.resolve():
            shutil.copy2(cua_src, cua_dest)
        cua_driver_meta = {
            "version": CUA_DRIVER_VERSION,
            "archive": CUA_DRIVER_WIN32_X64_ARCHIVE,
            "sha256": cua_sha,
            "size": cua_dest.stat().st_size,
            "app_name": "Cua Driver",
        }
        (out_dir / CUA_DRIVER_WIN32_X64_DESCRIPTOR).write_bytes(
            encoded(cua_driver_meta)
        )

    defaults_path = out_dir / "desktop-defaults.json"
    if preset_im_origin is not None or custom_base_url is not None or usage_defaults:
        desktop_defaults: dict[str, object] = dict(usage_defaults)
        if preset_im_origin is not None:
            desktop_defaults["default_im_origin"] = preset_im_origin
        if custom_base_url is not None:
            desktop_defaults["trusted_release_base_url"] = custom_base_url
            desktop_defaults["allow_private_http_release_base"] = (
                allow_private_http_base
            )
        defaults_path.write_bytes(encoded(desktop_defaults))
    else:
        defaults_path.unlink(missing_ok=True)

    print(
        json.dumps(
            {
                "platform": args.platform,
                "version": version,
                "node_version": NODE_VERSION,
                "installer_bytes": installer_fields["size"],
                "runtime_bytes": runtime_info["size"],
                "runtime_sha256": runtime_info["sha256"],
                "app_bytes": app_info["size"],
                "app_sha256": app_info["sha256"],
                "descriptor_sha256": manifest["sha256"],
                "manifest_path": str(manifest_path),
                **(
                    {"cua_driver_sha256": cua_driver_meta["sha256"]}
                    if cua_driver_meta is not None
                    else {}
                ),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
