"""Shared routing rules for GitHub and the independently installed Mini controller."""

CI_PATHS = (".github/", "scripts/ci_", "scripts/mini_ios/", "src/IM/ios/scripts/")


def protected(path: str) -> bool:
    """Keep executable CI paths hosted, including unknown GitHub tooling."""
    if path in (".github/labels.json", ".github/pull_request_template.md"):
        return False
    if path.startswith(".github/ISSUE_TEMPLATE/"):
        return not path.endswith((".md", ".yml", ".yaml"))
    if path.startswith(".github/PULL_REQUEST_TEMPLATE/"):
        return not path.endswith(".md")
    if path.startswith(".github/") and path.count("/") == 1 and path.endswith(".md"):
        return False
    return path.startswith(CI_PATHS)
