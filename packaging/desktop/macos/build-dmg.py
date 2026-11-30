#!/usr/bin/env python3
"""Build the Finder drag-install window around a prepared Crewden application."""

import sys
from pathlib import Path

from dmgbuild import build_dmg


if __name__ == "__main__":
    app, destination = sys.argv[1:]
    build_dmg(
        destination,
        "Crewden Desktop",
        settings={
            "format": "UDZO",
            "files": [(app, "Crewden.app")],
            "symlinks": {"Applications": "/Applications"},
            "window_rect": ((160, 160), (500, 270)),
            "icon_size": 80,
            "text_size": 14,
            "icon_locations": {"Crewden.app": (116, 94), "Applications": (384, 94)},
            "background": str(Path(__file__).with_name("install-background.tiff")),
        },
    )
