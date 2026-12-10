#!/usr/bin/env python3
"""Prepare web-ready Crewden homepage MP4 videos with faststart and BT.709 yuv420p.

Transcodes the brand hero film and deep product walkthrough into standard browser-safe
H.264/AAC MP4 files (`yuv420p`, `bt709`, `tv` range, `+faststart`) and validates the
resulting streams with `ffprobe` plus MP4 box order inspection (`moov` before `mdat`).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import struct
import subprocess
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_HERO_SRC = (
    REPO_ROOT / "output" / "crewden-hero-film" / "out" / "crewden-hero-en.mp4"
)
DEFAULT_HERO_ZH_SRC = (
    REPO_ROOT / "output" / "crewden-hero-film" / "out" / "crewden-hero-zh.mp4"
)
DEFAULT_WALKTHROUGH_SRC = (
    REPO_ROOT
    / "output"
    / "crewden-walkthrough-v5"
    / "out"
    / "crewden-walkthrough-zh.mp4"
)
DEFAULT_WALKTHROUGH_LEGACY_SRC = (
    REPO_ROOT
    / "output"
    / "crewden-walkthrough-v4"
    / "out"
    / "crewden-walkthrough-v4.mp4"
)
DEFAULT_WALKTHROUGH_EN_SRC = (
    REPO_ROOT
    / "output"
    / "crewden-walkthrough-v5"
    / "out"
    / "crewden-walkthrough-en.mp4"
)
HERO_FILENAME = "crewden-hero-en.mp4"
HERO_ZH_FILENAME = "crewden-hero-zh.mp4"
WALKTHROUGH_FILENAME = "crewden-walkthrough-zh.mp4"
WALKTHROUGH_EN_FILENAME = "crewden-walkthrough-en.mp4"


def inspect_mp4_atoms(path: Path) -> list[str]:
    """Read top-level ISO BMFF box types in file order.

    Args:
        path: Path to an MP4 file on disk.

    Returns:
        Ordered list of 4-character top-level box names (e.g., `["ftyp", "moov", "mdat"]`).
    """
    atoms: list[str] = []
    size = path.stat().st_size
    offset = 0
    with path.open("rb") as fh:
        while offset + 8 <= size:
            fh.seek(offset)
            header = fh.read(8)
            if len(header) < 8:
                break
            box_size, box_type_bytes = struct.unpack(">I4s", header)
            box_type = box_type_bytes.decode("latin-1")
            atoms.append(box_type)
            if box_size == 1:
                ext = fh.read(8)
                if len(ext) < 8:
                    break
                box_size = struct.unpack(">Q", ext)[0]
            elif box_size == 0:
                break
            if box_size < 8:
                break
            offset += box_size
    return atoms


def probe_video(path: Path) -> dict[str, Any]:
    """Run `ffprobe` and return parsed JSON stream/format metadata.

    Args:
        path: Path to the media file to probe.

    Returns:
        Parsed JSON dictionary containing `streams` and `format`.
    """
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(path),
    ]
    res = subprocess.run(cmd, check=True, capture_output=True, text=True)
    return json.loads(res.stdout)


def verify_web_mp4(path: Path) -> dict[str, Any]:
    """Validate that an output MP4 meets browser playback and faststart requirements.

    Args:
        path: Path to the transcoded MP4 file.

    Returns:
        Summary dictionary of verified stream properties.

    Raises:
        RuntimeError: If codec, pixel format, color space, range, or atom order fails checks.
    """
    if not path.is_file():
        raise RuntimeError(f"missing output file: {path}")
    atoms = inspect_mp4_atoms(path)
    if "moov" not in atoms or "mdat" not in atoms:
        raise RuntimeError(f"{path.name}: missing moov/mdat boxes ({atoms})")
    if atoms.index("moov") > atoms.index("mdat"):
        raise RuntimeError(
            f"{path.name}: moov box must precede mdat for faststart ({atoms})"
        )

    meta = probe_video(path)
    video = next(
        (s for s in meta.get("streams", []) if s.get("codec_type") == "video"), None
    )
    audio = next(
        (s for s in meta.get("streams", []) if s.get("codec_type") == "audio"), None
    )
    if not video:
        raise RuntimeError(f"{path.name}: no video stream found")
    if video.get("codec_name") != "h264":
        raise RuntimeError(f"{path.name}: expected h264, got {video.get('codec_name')}")
    if video.get("pix_fmt") != "yuv420p":
        raise RuntimeError(f"{path.name}: expected yuv420p, got {video.get('pix_fmt')}")
    if video.get("color_space") != "bt709":
        raise RuntimeError(
            f"{path.name}: expected bt709 color_space, got {video.get('color_space')}"
        )
    if video.get("color_range") != "tv":
        raise RuntimeError(
            f"{path.name}: expected tv color_range, got {video.get('color_range')}"
        )
    if audio and audio.get("codec_name") != "aac":
        raise RuntimeError(
            f"{path.name}: expected aac audio, got {audio.get('codec_name')}"
        )

    size_mb = path.stat().st_size / (1024 * 1024)
    return {
        "file": path.name,
        "size_mb": round(size_mb, 2),
        "width": video.get("width"),
        "height": video.get("height"),
        "duration_s": round(float(meta["format"]["duration"]), 2),
        "pix_fmt": video.get("pix_fmt"),
        "color_space": video.get("color_space"),
        "color_range": video.get("color_range"),
        "atoms": atoms,
    }


def transcode_web_mp4(src: Path, dst: Path, crf: int, preset: str) -> None:
    """Transcode a source MP4 into a browser-safe BT.709 faststart MP4 atomically.

    Args:
        src: Source MP4 file path.
        dst: Destination MP4 file path.
        crf: x264 constant rate factor (default 21).
        preset: x264 encoding speed preset (default `slow`).
    """
    if not src.is_file():
        raise FileNotFoundError(f"source video not found: {src}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dst.with_suffix(".tmp.mp4")
    if tmp_path.exists():
        tmp_path.unlink()

    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(src),
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-c:v",
        "libx264",
        "-preset",
        preset,
        "-crf",
        str(crf),
        "-profile:v",
        "high",
        "-level",
        "4.2",
        "-pix_fmt",
        "yuv420p",
        "-vf",
        "scale=in_range=auto:out_range=tv:out_color_matrix=bt709",
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-color_range",
        "tv",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-movflags",
        "+faststart",
        str(tmp_path),
    ]
    try:
        subprocess.run(cmd, check=True)
        os.chmod(tmp_path, 0o644)
        os.replace(tmp_path, dst)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink()
        raise


def resolve_targets(args: argparse.Namespace) -> list[tuple[Path, Path]]:
    """Resolve `(src, dst)` media pairs for required and optional localized variants.

    Args:
        args: Parsed CLI namespace from `main`.

    Returns:
        Ordered list of `(source_path, destination_path)` pairs to transcode and/or verify.
    """
    walkthrough_src: Path
    if args.walkthrough_src is not None:
        walkthrough_src = args.walkthrough_src
    elif (
        DEFAULT_WALKTHROUGH_SRC.is_file()
        or not DEFAULT_WALKTHROUGH_LEGACY_SRC.is_file()
    ):
        walkthrough_src = DEFAULT_WALKTHROUGH_SRC
    else:
        walkthrough_src = DEFAULT_WALKTHROUGH_LEGACY_SRC

    targets: list[tuple[Path, Path]] = [
        (args.hero_src, args.out_dir / HERO_FILENAME),
        (walkthrough_src, args.out_dir / WALKTHROUGH_FILENAME),
    ]

    hero_zh_dst = args.out_dir / HERO_ZH_FILENAME
    if args.hero_zh_src is not None:
        targets.append((args.hero_zh_src, hero_zh_dst))
    elif args.check_only and hero_zh_dst.is_file():
        targets.append((DEFAULT_HERO_ZH_SRC, hero_zh_dst))
    elif not args.check_only and DEFAULT_HERO_ZH_SRC.is_file():
        targets.append((DEFAULT_HERO_ZH_SRC, hero_zh_dst))

    walk_en_dst = args.out_dir / WALKTHROUGH_EN_FILENAME
    if args.walkthrough_en_src is not None:
        targets.append((args.walkthrough_en_src, walk_en_dst))
    elif args.check_only and walk_en_dst.is_file():
        targets.append((DEFAULT_WALKTHROUGH_EN_SRC, walk_en_dst))
    elif not args.check_only and DEFAULT_WALKTHROUGH_EN_SRC.is_file():
        targets.append((DEFAULT_WALKTHROUGH_EN_SRC, walk_en_dst))

    return targets


def main(argv: list[str] | None = None) -> int:
    """CLI entrypoint for transcoding and validating Crewden homepage MP4 assets."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hero-src", type=Path, default=DEFAULT_HERO_SRC)
    parser.add_argument(
        "--hero-zh-src",
        type=Path,
        default=None,
        help="Optional ZH brand trailer source MP4 (outputs crewden-hero-zh.mp4).",
    )
    parser.add_argument(
        "--walkthrough-src",
        type=Path,
        default=None,
        help="ZH walkthrough source MP4 (outputs crewden-walkthrough-zh.mp4).",
    )
    parser.add_argument(
        "--walkthrough-en-src",
        type=Path,
        default=None,
        help="Optional EN walkthrough source MP4 (outputs crewden-walkthrough-en.mp4).",
    )
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--crf", type=int, default=21)
    parser.add_argument("--preset", type=str, default="slow")
    parser.add_argument(
        "--check", action="store_true", help="Verify outputs after transcoding."
    )
    parser.add_argument(
        "--check-only", action="store_true", help="Only verify existing outputs."
    )
    args = parser.parse_args(argv)

    for binary in ("ffmpeg", "ffprobe"):
        if not shutil.which(binary):
            print(
                f"error: required binary not found in PATH: {binary}", file=sys.stderr
            )
            return 2

    targets = resolve_targets(args)

    if not args.check_only:
        for src, dst in targets:
            print(
                f"Transcoding {src} -> {dst} (preset={args.preset}, crf={args.crf}) ..."
            )
            transcode_web_mp4(src, dst, crf=args.crf, preset=args.preset)

    if args.check or args.check_only:
        results = [verify_web_mp4(dst) for _, dst in targets]
        print(json.dumps(results, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
