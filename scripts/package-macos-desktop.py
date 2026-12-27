#!/usr/bin/env python3
"""Assemble Crewden.app (macOS arm64) with seeded Node 24.22.1 runtime/app archives and build Crewden-Desktop-arm64.dmg."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def sha256_file(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def build_info_plist(version: str) -> bytes:
    short_ver = version if re.match(r"^\d+\.\d+\.\d+$", version) else "0.1.0"
    payload = {
        "CFBundleDevelopmentRegion": "zh_CN",
        "CFBundleDisplayName": "Crewden",
        "CFBundleExecutable": "crewden-desktop",
        "CFBundleIconFile": "icon.icns",
        "CFBundleIdentifier": "work.crewden.desktop",
        "CFBundleInfoDictionaryVersion": "6.0",
        "CFBundleName": "Crewden",
        "CFBundlePackageType": "APPL",
        "CFBundleShortVersionString": short_ver,
        "CFBundleVersion": version[:32],
        "LSMinimumSystemVersion": json.loads(
            (ROOT / "apps/desktop/tauri.conf.json").read_text()
        )["bundle"]["macOS"]["minimumSystemVersion"],
        "NSHighResolutionCapable": True,
        "NSUserNotificationAlertStyle": "alert",
        "CFBundleURLTypes": [
            {
                "CFBundleURLName": "work.crewden.desktop.connect",
                "CFBundleTypeRole": "Viewer",
                "CFBundleURLSchemes": ["crewden-desktop"],
            }
        ],
    }
    return plistlib.dumps(payload)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--binary",
        type=Path,
        default=ROOT / "apps/desktop/target/release/crewden-desktop",
    )
    parser.add_argument("--out-dir", type=Path, default=ROOT / "dist/desktop-release")
    parser.add_argument(
        "--app-out", type=Path, default=ROOT / "dist/desktop/Crewden.app"
    )
    parser.add_argument("--version", default=os.environ.get("RELEASE_VERSION") or "")
    parser.add_argument("--source-commit", default="")
    parser.add_argument("--base-url", default="")
    parser.add_argument(
        "--default-im-origin",
        default=os.environ.get("CREWDEN_DEFAULT_IM_ORIGIN") or "",
    )
    parser.add_argument("--extra-app-note", default="")
    parser.add_argument(
        "--skip-dmg",
        action="store_true",
        help="Only buildarchives without repacking DMG (for v2 update test)",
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
    parser.add_argument("--cache-dir", type=Path, default=None)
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

    out_dir = args.out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    raw_commit = args.source_commit.strip() or "HEAD"
    try:
        commit = (
            subprocess.check_output(
                ["git", "rev-parse", "--verify", f"{raw_commit}^{{commit}}"],
                cwd=ROOT,
                text=True,
                stderr=subprocess.PIPE,
            )
            .strip()
            .lower()
        )
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(
            f"Invalid --source-commit '{args.source_commit}': {exc.stderr.strip()}"
        ) from exc
    if not re.fullmatch(r"[a-f0-9]{40}", commit):
        raise RuntimeError(
            f"Resolved commit '{commit}' is not a 40-character hexadecimal SHA"
        )

    with tempfile.TemporaryDirectory(prefix="crewden-mac-pkg-") as tmp_str:
        tmp = Path(tmp_str)
        placeholder_dmg = tmp / "placeholder.dmg"
        if args.skip_dmg and (out_dir / "Crewden-Desktop-arm64.dmg").is_file():
            shutil.copy2(out_dir / "Crewden-Desktop-arm64.dmg", placeholder_dmg)
        else:
            placeholder_dmg.write_bytes(b"placeholder")

        archive_cmd = [
            "python3",
            str(ROOT / "scripts/build-desktop-archives.py"),
            "--platform",
            "desktop-darwin-arm64",
            "--out-dir",
            str(out_dir),
            "--installer",
            str(placeholder_dmg),
            "--version",
            args.version,
            "--source-commit",
            commit,
        ]
        if args.base_url:
            archive_cmd.extend(["--base-url", args.base_url])
        if args.default_im_origin:
            archive_cmd.extend(["--default-im-origin", args.default_im_origin])
        if args.usage_receiver_url:
            archive_cmd.extend(
                [
                    "--usage-receiver-url",
                    args.usage_receiver_url,
                    "--usage-channel",
                    args.usage_channel,
                ]
            )
        if args.usage_allow_private_http:
            archive_cmd.append("--usage-allow-private-http")
        if args.extra_app_note:
            archive_cmd.extend(["--extra-app-note", args.extra_app_note])
        if args.cache_dir is not None:
            archive_cmd.extend(["--cache-dir", str(args.cache_dir)])
        if args.cua_driver_archive is not None:
            archive_cmd.extend(["--cua-driver-archive", str(args.cua_driver_archive)])
        if args.skip_cua_driver:
            archive_cmd.append("--skip-cua-driver")
        if args.private_git_dir is not None:
            archive_cmd.extend(["--private-git-dir", str(args.private_git_dir)])
        if args.skip_private_git:
            archive_cmd.append("--skip-private-git")
        archive_env = dict(os.environ)
        archive_env["CREWDEN_USAGE_WRITE_TOKEN"] = args.usage_write_token
        subprocess.run(archive_cmd, cwd=ROOT, check=True, env=archive_env)

        if args.skip_dmg:
            return

        binary = args.binary.resolve()
        if not binary.is_file():
            raise RuntimeError(
                f"Missing release binary at {binary}; build apps/desktop first"
            )

        app_bundle = args.app_out.resolve()
        if app_bundle.exists():
            shutil.rmtree(app_bundle)
        contents = app_bundle / "Contents"
        macos_dir = contents / "MacOS"
        resources_dir = contents / "Resources"
        seed_dir = resources_dir / "seed-archives"
        macos_dir.mkdir(parents=True, exist_ok=True)
        seed_dir.mkdir(parents=True, exist_ok=True)

        (contents / "Info.plist").write_bytes(build_info_plist(args.version))
        shutil.copy2(binary, macos_dir / "crewden-desktop")
        os.chmod(macos_dir / "crewden-desktop", 0o755)
        shutil.copy2(ROOT / "apps/desktop/icons/icon.icns", resources_dir / "icon.icns")

        for asset_name in (
            "manifest.desktop-darwin-arm64.json",
            "desktop-darwin-arm64.json",
            "desktop-runtime-darwin-arm64.tar.gz",
            "desktop-app-darwin-arm64.tar.gz",
        ):
            shutil.copy2(out_dir / asset_name, seed_dir / asset_name)
        if (out_dir / "desktop-defaults.json").is_file():
            shutil.copy2(
                out_dir / "desktop-defaults.json", seed_dir / "desktop-defaults.json"
            )
        for cua_asset in (
            "desktop-cua-driver-darwin-arm64.tar.gz",
            "desktop-cua-driver-darwin-arm64.json",
        ):
            if (out_dir / cua_asset).is_file():
                shutil.copy2(out_dir / cua_asset, seed_dir / cua_asset)

        subprocess.run(
            ["/usr/bin/codesign", "--force", "--deep", "--sign", "-", str(app_bundle)],
            check=True,
        )

        final_dmg = out_dir / "Crewden-Desktop-arm64.dmg"
        subprocess.run(
            [
                sys.executable,
                ROOT / "packaging/desktop/macos/build-dmg.py",
                app_bundle,
                final_dmg,
            ],
            check=True,
        )

        # Update manifest installer size & sha256 to match the final DMG (descriptor sha256 is unchanged).
        manifest_path = out_dir / "manifest.desktop-darwin-arm64.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["installer"]["size"] = final_dmg.stat().st_size
        manifest["installer"]["sha256"] = sha256_file(final_dmg)
        manifest_bytes = (
            json.dumps(manifest, sort_keys=True, ensure_ascii=False, indent=2) + "\n"
        ).encode("utf-8")
        manifest_path.write_bytes(manifest_bytes)
        print(
            json.dumps(
                {
                    "app_bundle": str(app_bundle),
                    "dmg_path": str(final_dmg),
                    "dmg_bytes": final_dmg.stat().st_size,
                    "dmg_sha256": manifest["installer"]["sha256"],
                    "descriptor_sha256": manifest["sha256"],
                },
                indent=2,
            )
        )


if __name__ == "__main__":
    main()
