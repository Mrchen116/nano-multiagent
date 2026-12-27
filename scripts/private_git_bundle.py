#!/usr/bin/env python3
"""Prepare ultra-minimal, SHA-256 verified local-only private Git payloads for Desktop & Windows runtimes.

- Windows x64: downloads & SHA-256 verifies official MinGit, computes the exact transitive PE
  DLL closure of `ucrt64/bin/git.exe` (5 files total: `git.exe` + 4 non-system DLLs, ~3.7 MiB
  gzipped), and forbids pulling curl/OpenSSL/MSYS2/bash/templates.
- macOS arm64: downloads & SHA-256 verifies official Git source tarball, compiles a standalone
  single-file arm64 binary with `NO_CURL=1 NO_EXPAT=1 NO_OPENSSL=1 NO_TCLTK=1 NO_GETTEXT=1
  NO_PERL=1 NO_PYTHON=1` targeting the declared `apps/desktop/tauri.conf.json`
  `minimumSystemVersion`, strips symbols, verifies `otool -L` (system libraries only),
  `xcrun vtool` (`arm64` deployment target), and runs an isolated empty-PATH plumbing smoke test.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import tarfile
import tempfile
import zipfile
from pathlib import Path
from typing import Callable

WINDOWS_MINGIT_VERSION = "2.56.1.2"
WINDOWS_MINGIT_TAG = "v2.56.1.windows.2"
WINDOWS_MINGIT_ARCHIVE = f"MinGit-{WINDOWS_MINGIT_VERSION}-64-bit.zip"
WINDOWS_MINGIT_URL = f"https://github.com/git-for-windows/git/releases/download/{WINDOWS_MINGIT_TAG}/{WINDOWS_MINGIT_ARCHIVE}"  # fmt: skip
WINDOWS_MINGIT_SHA256 = (
    "e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28"
)

MACOS_GIT_VERSION = "2.50.2"
MACOS_GIT_ARCHIVE = f"git-{MACOS_GIT_VERSION}.tar.xz"
MACOS_GIT_URL = (
    f"https://mirrors.edge.kernel.org/pub/software/scm/git/{MACOS_GIT_ARCHIVE}"
)
MACOS_GIT_SHA256 = "b9d6be0e286803466f998ced664566de3368534eca7eda6d5d9358e40f55c151"

FORBIDDEN_WINDOWS_DLL_PREFIXES = (
    "libcurl",
    "libssl",
    "libcrypto",
    "msys-",
    "libssh",
    "libexpat",
    "libnghttp",
    "libpsl",
)

ALLOWED_MACOS_DYLIB_PREFIXES = (
    "/System/Library/Frameworks/",
    "/usr/lib/",
)


def _sha256_file(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def _default_download(url: str, dest: Path) -> None:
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
            ],
            check=False,
        )
        if res.returncode == 0:
            part.replace(dest)
            return
        if res.returncode == 33:
            part.unlink(missing_ok=True)
        last_err = RuntimeError(
            f"curl exited with {res.returncode} on attempt {attempt + 1} for {url}"
        )
    raise last_err or RuntimeError(f"Failed to download {url}")


def parse_pe_import_dlls(data: bytes) -> list[str]:
    """Parse the PE32/PE32+ import directory table and return directly imported DLL names."""
    if len(data) < 0x40 or data[:2] != b"MZ":
        raise ValueError("Invalid PE header: missing MZ signature")
    pe_off = struct.unpack_from("<I", data, 0x3C)[0]
    if data[pe_off : pe_off + 4] != b"PE\x00\x00":
        raise ValueError("Invalid PE header: missing PE signature")
    nsec = struct.unpack_from("<H", data, pe_off + 6)[0]
    opt_size = struct.unpack_from("<H", data, pe_off + 20)[0]
    opt_off = pe_off + 24
    magic = struct.unpack_from("<H", data, opt_off)[0]
    dd_off = opt_off + (112 if magic == 0x20B else 96)
    imp_rva, _imp_size = struct.unpack_from("<II", data, dd_off + 8)
    if imp_rva == 0:
        return []
    sec_off = opt_off + opt_size
    sections: list[tuple[int, int, int]] = []
    for i in range(nsec):
        s = sec_off + i * 40
        vsize, va, rsize, roff = struct.unpack_from("<IIII", data, s + 8)
        sections.append((va, max(vsize, rsize), roff))

    def rva_to_off(rva: int) -> int:
        for va, sz, roff in sections:
            if va <= rva < va + sz:
                return roff + (rva - va)
        raise ValueError(f"PE import RVA {hex(rva)} outside section table")

    off = rva_to_off(imp_rva)
    dlls: list[str] = []
    while True:
        orig_first, _ts, _fwd, name_rva, first = struct.unpack_from("<IIIII", data, off)
        if orig_first == 0 and name_rva == 0 and first == 0:
            break
        name_off = rva_to_off(name_rva)
        end = data.index(b"\x00", name_off)
        dlls.append(data[name_off:end].decode("ascii"))
        off += 20
    return dlls


def extract_minimal_windows_git_from_zip(zip_path: Path, dest_dir: Path) -> list[str]:
    """Extract only `git.exe`, its minimal non-system DLL closure, and `LICENSE` from MinGit zip.

    Args:
      zip_path: Verified MinGit archive path.
      dest_dir: Output directory populated with flat `git.exe`, DLLs, `GIT-LICENSE`, and manifest.

    Returns:
      Sorted list of extracted relative filenames inside `dest_dir`.
    """
    with zipfile.ZipFile(zip_path, "r") as zf:
        git_candidates = [
            name
            for name in zf.namelist()
            if name.lower().endswith("/bin/git.exe")
            and name.lower().startswith(("ucrt64/", "mingw64/"))
        ]
        if not git_candidates:
            raise RuntimeError(f"Could not find real git.exe inside {zip_path}")
        real_git = max(git_candidates, key=lambda n: zf.getinfo(n).file_size)
        bin_prefix = real_git[: real_git.rfind("/") + 1]
        available = {
            name[len(bin_prefix) :].lower(): name
            for name in zf.namelist()
            if name.lower().startswith(bin_prefix.lower())
            and "/" not in name[len(bin_prefix) :]
        }

        queue = [real_git]
        seen: set[str] = set()
        selected: dict[str, bytes] = {}
        while queue:
            current = queue.pop(0)
            if current in seen:
                continue
            seen.add(current)
            raw = zf.read(current)
            basename = current.rsplit("/", 1)[-1]
            lower_base = basename.lower()
            if any(
                lower_base.startswith(prefix)
                for prefix in FORBIDDEN_WINDOWS_DLL_PREFIXES
            ):
                raise RuntimeError(
                    f"Unexpected network/MSYS2 dependency pulled into private Windows Git: {basename}"
                )
            selected[basename] = raw
            for dll in parse_pe_import_dlls(raw):
                dl = dll.lower()
                if dl in available and available[dl] not in seen:
                    queue.append(available[dl])

        license_candidates = [
            name
            for name in zf.namelist()
            if name.lower()
            in (
                "license.txt",
                "mingw64/share/licenses/git/copying",
                "ucrt64/share/licenses/git/copying",
            )
            or name.lower().endswith("/licenses/git/copying")
        ]
        license_bytes = (
            zf.read(license_candidates[0])
            if license_candidates
            else b"GNU General Public License v2.0 (Git for Windows MinGit)\n"
        )

    if dest_dir.exists():
        shutil.rmtree(dest_dir)
    dest_dir.mkdir(parents=True, exist_ok=True)
    for filename, raw in sorted(selected.items()):
        (dest_dir / filename).write_bytes(raw)
    (dest_dir / "GIT-LICENSE").write_bytes(license_bytes)
    manifest = {
        "platform": "win32-x64",
        "version": WINDOWS_MINGIT_VERSION,
        "binary": "git/git.exe",
        "files": sorted([*selected.keys(), "GIT-LICENSE"]),
    }
    (dest_dir / "private-git-manifest.json").write_text(
        json.dumps(manifest, sort_keys=True, indent=2) + "\n", encoding="utf-8"
    )
    return sorted([*selected.keys(), "GIT-LICENSE", "private-git-manifest.json"])


def _runtime_map_from_dir(git_dir: Path, required_rel: str) -> dict[str, Path]:
    if not (git_dir / required_rel).is_file():
        raise RuntimeError(
            f"Missing required private Git binary at {git_dir / required_rel}"
        )
    entries: dict[str, Path] = {}
    for path in sorted(git_dir.rglob("*")):
        if not path.is_file():
            continue
        if path.name.startswith(".verified"):
            continue
        rel = path.relative_to(git_dir).as_posix()
        entries[f"git/{rel}"] = path
    return entries


def ensure_windows_private_git(
    cache_dir: Path,
    *,
    explicit_dir: Path | None = None,
    downloader: Callable[[str, Path], None] | None = None,
) -> dict[str, Path]:
    """Download, SHA-256 verify, and trim Windows x64 private Git into runtime archive entries."""
    if explicit_dir is not None:
        return _runtime_map_from_dir(explicit_dir.resolve(), "git.exe")

    cache_dir.mkdir(parents=True, exist_ok=True)
    extracted_dir = cache_dir / f"private-git-win32-x64-{WINDOWS_MINGIT_VERSION}"
    marker = extracted_dir / ".verified-sha256"
    if (
        marker.is_file()
        and marker.read_text(encoding="utf-8").strip() == WINDOWS_MINGIT_SHA256
        and (extracted_dir / "git.exe").is_file()
    ):
        return _runtime_map_from_dir(extracted_dir, "git.exe")

    zip_path = cache_dir / WINDOWS_MINGIT_ARCHIVE
    if not zip_path.is_file() or _sha256_file(zip_path) != WINDOWS_MINGIT_SHA256:
        zip_path.unlink(missing_ok=True)
        (downloader or _default_download)(WINDOWS_MINGIT_URL, zip_path)
        actual = _sha256_file(zip_path)
        if actual != WINDOWS_MINGIT_SHA256:
            zip_path.unlink(missing_ok=True)
            raise RuntimeError(
                f"SHA-256 mismatch for {WINDOWS_MINGIT_ARCHIVE}: {actual} != {WINDOWS_MINGIT_SHA256}"
            )

    extract_minimal_windows_git_from_zip(zip_path, extracted_dir)
    marker.write_text(WINDOWS_MINGIT_SHA256 + "\n", encoding="utf-8")
    return _runtime_map_from_dir(extracted_dir, "git.exe")


def _verify_macos_git_binary(git_bin: Path, min_macos: str) -> None:
    """Verify standalone arm64 Mach-O links only system libraries, honors min_macos, and runs plumbing."""
    otool_out = subprocess.check_output(["otool", "-L", str(git_bin)], text=True)
    for line in otool_out.splitlines()[1:]:
        dep = line.strip().split(" ", 1)[0]
        if not dep:
            continue
        if not dep.startswith(ALLOWED_MACOS_DYLIB_PREFIXES):
            raise RuntimeError(
                f"Private macOS Git binary links non-system library: {dep}"
            )

    vtool_out = subprocess.check_output(
        ["xcrun", "vtool", "-arch", "arm64", "-show-build", str(git_bin)], text=True
    )
    match = re.search(
        r"platform MACOS\s+minos ([\d.]+)|cmd LC_VERSION_MIN_MACOSX\s+cmdsize \d+\s+version ([\d.]+)",
        vtool_out,
    )
    if not match:
        raise RuntimeError(
            f"Private macOS Git binary missing arm64 deployment target: {vtool_out}"
        )
    actual_ver = match[1] or match[2]

    def _ver_tuple(value: str) -> tuple[int, ...]:
        return tuple(map(int, (value.split(".") + ["0", "0"])[:3]))

    if _ver_tuple(actual_ver) > _ver_tuple(min_macos):
        raise RuntimeError(
            f"Private macOS Git minos {actual_ver} exceeds declared minimumSystemVersion {min_macos}"
        )

    with tempfile.TemporaryDirectory(prefix="nano-private-git-smoke-") as td:
        td_path = Path(td)
        repo = td_path / "repo"
        repo.mkdir()
        env = {
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_ATTR_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_TERMINAL_PROMPT": "0",
            "GIT_EXEC_PATH": str(git_bin.parent),
            "GIT_AUTHOR_NAME": "Nano Memory",
            "GIT_AUTHOR_EMAIL": "memory@localhost",
            "GIT_COMMITTER_NAME": "Nano Memory",
            "GIT_COMMITTER_EMAIL": "memory@localhost",
        }
        cfg = [
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.autocrlf=false",
        ]
        subprocess.run(
            [str(git_bin), *cfg, "init", "--quiet", "--template="],
            cwd=repo,
            env=env,
            check=True,
        )
        blob = (
            subprocess.check_output(
                [str(git_bin), *cfg, "hash-object", "-w", "--no-filters", "--stdin"],
                cwd=repo,
                env=env,
                input=b"# Memory\n",
            )
            .decode("utf-8")
            .strip()
        )
        subprocess.run(
            [
                str(git_bin),
                *cfg,
                "update-index",
                "--add",
                "--cacheinfo",
                "100644",
                blob,
                "MEMORY.md",
            ],
            cwd=repo,
            env=env,
            check=True,
        )
        tree = (
            subprocess.check_output(
                [str(git_bin), *cfg, "write-tree"], cwd=repo, env=env
            )
            .decode("utf-8")
            .strip()
        )
        commit = (
            subprocess.check_output(
                [str(git_bin), *cfg, "commit-tree", tree],
                cwd=repo,
                env=env,
                input=b"smoke\n",
            )
            .decode("utf-8")
            .strip()
        )
        subprocess.run(
            [str(git_bin), *cfg, "update-ref", "HEAD", commit],
            cwd=repo,
            env=env,
            check=True,
        )
        subprocess.run(
            [str(git_bin), *cfg, "status", "--porcelain=v1", "-z"],
            cwd=repo,
            env=env,
            check=True,
            stdout=subprocess.DEVNULL,
        )


def ensure_macos_private_git(
    cache_dir: Path,
    min_macos: str,
    *,
    explicit_dir: Path | None = None,
    downloader: Callable[[str, Path], None] | None = None,
) -> dict[str, Path]:
    """Download, SHA-256 verify, compile, strip, and verify single-file arm64 macOS private Git."""
    if explicit_dir is not None:
        return _runtime_map_from_dir(explicit_dir.resolve(), "bin/git")

    cache_dir.mkdir(parents=True, exist_ok=True)
    out_dir = (
        cache_dir / f"private-git-darwin-arm64-{MACOS_GIT_VERSION}-macos{min_macos}"
    )
    marker = out_dir / ".verified-sha256"
    expected_marker = f"{MACOS_GIT_SHA256}:{min_macos}"
    if (
        marker.is_file()
        and marker.read_text(encoding="utf-8").strip() == expected_marker
        and (out_dir / "bin/git").is_file()
    ):
        return _runtime_map_from_dir(out_dir, "bin/git")

    tar_path = cache_dir / MACOS_GIT_ARCHIVE
    if not tar_path.is_file() or _sha256_file(tar_path) != MACOS_GIT_SHA256:
        tar_path.unlink(missing_ok=True)
        (downloader or _default_download)(MACOS_GIT_URL, tar_path)
        actual = _sha256_file(tar_path)
        if actual != MACOS_GIT_SHA256:
            tar_path.unlink(missing_ok=True)
            raise RuntimeError(
                f"SHA-256 mismatch for {MACOS_GIT_ARCHIVE}: {actual} != {MACOS_GIT_SHA256}"
            )

    with tempfile.TemporaryDirectory(prefix="nano-git-build-") as td:
        td_path = Path(td)
        with tarfile.open(tar_path, "r:xz") as tf:
            tf.extractall(td_path, filter="data")
        src_dir = td_path / f"git-{MACOS_GIT_VERSION}"
        ncpu = str(os.cpu_count() or 4)
        subprocess.run(
            [
                "make",
                f"-j{ncpu}",
                "git",
                f"CFLAGS=-O2 -arch arm64 -mmacosx-version-min={min_macos}",
                f"LDFLAGS=-arch arm64 -mmacosx-version-min={min_macos}",
                "NO_CURL=1",
                "NO_EXPAT=1",
                "NO_OPENSSL=1",
                "NO_TCLTK=1",
                "NO_GETTEXT=1",
                "NO_PERL=1",
                "NO_PYTHON=1",
                "NO_SVN_TESTS=1",
                "NO_INSTALL_HARDLINKS=1",
            ],
            cwd=src_dir,
            check=True,
        )
        built_git = src_dir / "git"
        subprocess.run(["strip", "-x", str(built_git)], check=True)
        _verify_macos_git_binary(built_git, min_macos)

        if out_dir.exists():
            shutil.rmtree(out_dir)
        (out_dir / "bin").mkdir(parents=True, exist_ok=True)
        dest_bin = out_dir / "bin/git"
        shutil.copy2(built_git, dest_bin)
        os.chmod(dest_bin, 0o755)
        copying = src_dir / "COPYING"
        if copying.is_file():
            shutil.copy2(copying, out_dir / "GIT-LICENSE")
        else:
            (out_dir / "GIT-LICENSE").write_text(
                "GNU General Public License v2.0 (Git)\n", encoding="utf-8"
            )
        manifest = {
            "platform": "darwin-arm64",
            "version": MACOS_GIT_VERSION,
            "minimum_macos": min_macos,
            "binary": "git/bin/git",
            "files": ["bin/git", "GIT-LICENSE"],
        }
        (out_dir / "private-git-manifest.json").write_text(
            json.dumps(manifest, sort_keys=True, indent=2) + "\n", encoding="utf-8"
        )
        marker.write_text(expected_marker + "\n", encoding="utf-8")

    return _runtime_map_from_dir(out_dir, "bin/git")
