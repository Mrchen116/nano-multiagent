"""Verify the public installation offers against one verified release artifact."""

import argparse
from html.parser import HTMLParser
import json
from pathlib import Path
import subprocess


def fetch(url: str) -> bytes:
    """Read a published endpoint using the operator's normal network route."""
    return subprocess.check_output(
        ["curl", "-fsS", "--connect-timeout", "10", "--max-time", "30", url]
    )


def fetch_redirect_location(url: str) -> str:
    """Inspect a counted IM download redirect without downloading the installer body."""
    headers = subprocess.check_output(
        ["curl", "-sSI", "--connect-timeout", "10", "--max-time", "30", url],
        text=True,
    )
    for line in headers.splitlines():
        if line.lower().startswith("location:"):
            return line.split(":", 1)[1].strip()
    return ""


class HomepageOffers(HTMLParser):
    """Read the public install data embedded in the website landing page."""

    def __init__(self):
        super().__init__()
        self.in_offer_script = False
        self.parts = []

    def handle_starttag(self, tag, attrs):
        self.in_offer_script = (
            tag == "script" and dict(attrs).get("id") == "nano-public-install"
        )

    def handle_data(self, data):
        if self.in_offer_script:
            self.parts.append(data)

    def handle_endtag(self, tag):
        if tag == "script":
            self.in_offer_script = False


def check(origin: str, directory: Path, version: str, commit: str) -> None:
    """Compare each public manifest and download offer with the selected release."""
    offers = json.loads(fetch(f"{origin}/im/v1/public/install"))
    page = HomepageOffers()
    page.feed(fetch(f"{origin}/").decode())
    homepage = json.loads("".join(page.parts))
    if homepage != offers:
        raise ValueError("Homepage download offers differ from /im/v1/public/install")
    if not offers["available"] or offers["script_url"] != f"{origin}/install.sh":
        raise ValueError("Unix installer is unavailable or points to another origin")
    platforms = {
        "manifest.json": None,
        "manifest.win32-x64.json": "windows_x64",
        "manifest.desktop-darwin-arm64.json": "desktop_darwin_arm64",
        "manifest.desktop-win32-x64.json": "desktop_win32_x64",
    }
    for name, offer_key in platforms.items():
        expected = json.loads((directory / name).read_bytes())
        if (expected["version"], expected["source_commit"]) != (version, commit):
            raise ValueError(
                f"{name} in the local release artifact has the wrong version or commit"
            )
        live = json.loads(fetch(f"{origin}/install/{name}"))
        for field in (
            "version",
            "source_commit",
            "platform",
            "download_url",
            "sha256",
            "installer",
        ):
            if live.get(field) != expected.get(field):
                raise ValueError(f"{name} differs from the release artifact at {field}")
        if offer_key:
            offer = offers.get(offer_key) or {}
            offer_url = offer.get("download_url")
            expected_url = expected["installer"]["download_url"]
            if offer_url != expected_url:
                if not (
                    isinstance(offer_url, str)
                    and offer_url.startswith(f"{origin}/downloads/")
                    and fetch_redirect_location(offer_url) == expected_url
                ):
                    raise ValueError(f"Incorrect download link for {offer_key}")
            if offer_key.startswith("desktop_") and offer.get("version") != version:
                raise ValueError(f"Incorrect visible version for {offer_key}")
        print(name, version, commit, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin")
    parser.add_argument(
        "directory", type=Path, help="Extracted node-manifest-X.Y.Z release artifact"
    )
    parser.add_argument("version")
    parser.add_argument("commit")
    args = parser.parse_args()
    check(args.origin.rstrip("/"), args.directory, args.version, args.commit)
