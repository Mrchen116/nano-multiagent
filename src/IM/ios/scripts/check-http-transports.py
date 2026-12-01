"""Keep native network primitives at the product adapters and out of Swift feature code."""

import re
import sys
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "NanoIM"
OWNERS = {
    "URLSession": {"Client/Transport.swift", "Client/UserStream.swift"},
    "URLRequest": {"Client/Session.swift", "Client/UserStream.swift"},
    "AsyncImage": {"UI/MediaViews.swift"},
    "data": {"Client/Session.swift", "Client/Transport.swift"},
    "session": {"Client/IMClient.swift"},
    "webSocketTask": {"Client/UserStream.swift"},
}
PRIMITIVES = re.compile(
    r"\b(URLSession|NSURLConnection|NWConnection)\b"
    r"|\b(URLRequest|AsyncImage)\s*\("
    r"|\b(session)\s*\.\s*request\s*\("
    r"|\.\s*(dataTask|uploadTask|downloadTask|webSocketTask|upload|download|bytes|data)\s*\(\s*(?:with|for|from|resumeData)\s*:"
)
COMMENTS_AND_STRINGS = re.compile(
    r'//[^\n]*|/\*[\s\S]*?\*/|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"'
)


def violations(source: Path) -> list[str]:
    findings = []
    for path in sorted(source.rglob("*.swift")):
        relative = path.relative_to(source).as_posix()
        text = path.read_text()
        code = COMMENTS_AND_STRINGS.sub(
            lambda match: re.sub(r"[^\n]", " ", match[0]), text
        )
        for match in PRIMITIVES.finditer(code):
            symbol = next(part for part in match.groups() if part)
            if relative not in OWNERS.get(symbol, set()):
                line = code.count("\n", 0, match.start()) + 1
                findings.append(
                    f"{relative}:{line}: {symbol} bypasses the iOS IM HTTP or WS transport"
                )
    return findings


if __name__ == "__main__":
    failures = violations(SOURCE)
    if failures:
        sys.exit("\n".join(failures))
