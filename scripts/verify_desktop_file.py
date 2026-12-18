#!/usr/bin/env python3
"""Compare a test file with the recipient's downloaded copy or a desktop save."""

import argparse
import hashlib
from pathlib import Path


def _digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main() -> None:
    """Print a receipt only when two distinct regular files have identical bytes."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("received", type=Path)
    args = parser.parse_args()
    source, received = args.source, args.received
    if not source.is_file() or not received.is_file() or received.is_symlink():
        parser.error("原件或接收文件缺失，或接收路径不是普通文件")
    if source.samefile(received):
        parser.error("请提供独立的接收文件，不能将原件与自身比较")
    digest = _digest(source)
    if digest != _digest(received):
        parser.error("接收文件内容与原件不一致")
    print(f"{source} -> {received}  bytes={received.stat().st_size}  sha256={digest}")


if __name__ == "__main__":
    main()
