"""Check official candidate metadata independently from private release defaults."""

import json
import os
import sys
from pathlib import Path


def verify(directory: Path, receiver: str, token: str) -> None:
    """Require exactly the selected official statistics policy, or no defaults."""
    path = directory / "desktop-defaults.json"
    if not receiver and not token and not path.exists():
        return
    if not receiver.startswith("https://") or not token or not path.is_file():
        raise ValueError(
            "Missing or unexpected official Desktop statistics configuration"
        )
    if json.loads(path.read_text(encoding="utf-8")) != {
        "usage_receiver_url": receiver,
        "usage_write_token": token,
        "usage_channel": "official",
        "usage_allow_private_http": False,
    }:
        raise ValueError("Official Desktop defaults contain unexpected settings")


if __name__ == "__main__":
    for directory in sys.argv[1:]:
        verify(
            Path(directory),
            os.getenv("CREWDEN_USAGE_RECEIVER_URL", ""),
            os.getenv("CREWDEN_USAGE_WRITE_TOKEN", ""),
        )
