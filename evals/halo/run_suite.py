"""Thin suite entrypoint wrapping ``evals/halo/run.py``."""

from __future__ import annotations

import sys
from pathlib import Path

THIS_DIR = Path(__file__).resolve().parent
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

from run import main as run_main  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    """Delegate directly to the HALO suite runner CLI."""
    return run_main(argv)


if __name__ == "__main__":
    raise SystemExit(main())
