"""Route daily develop compatibility checks independently from PR coverage."""

import os
from pathlib import Path
import subprocess

if __package__:
    from .mini_ios.ci_paths import CI_PATHS, protected
else:
    from mini_ios.ci_paths import CI_PATHS, protected


def routes(
    event: str, ref: str, desktop: bool, paths: list[str], package: bool
) -> tuple[bool, bool]:
    """Keep all selected wire checks on 26 and add 15 to full develop runs."""
    nightly = event == "workflow_dispatch" and ref == "refs/heads/develop"
    return nightly, nightly or desktop or package or any(
        p.startswith(CI_PATHS) for p in paths
    )


def main() -> None:
    """Publish Mac coverage and eligibility for isolated Mini workers."""
    env = os.environ
    event = env["GITHUB_EVENT_NAME"]
    paths: list[str] = []
    if event == "pull_request":
        manifest_raw = env.get("CHANGE_MANIFEST", "").strip()
        if manifest_raw:
            try:
                try:
                    from scripts.ci_pr_diff import load_manifest
                except ModuleNotFoundError:
                    from ci_pr_diff import load_manifest

                manifest = load_manifest(Path(manifest_raw))
                paths = list(manifest.changed_paths)
            except (RuntimeError, OSError):
                print("::warning::Cannot read PR change manifest, using hosted 26")
        else:
            try:
                paths = (
                    subprocess.check_output(
                        [
                            "git",
                            "diff",
                            "--no-renames",
                            "--name-only",
                            "-z",
                            env["PR_BASE"],
                            env["GITHUB_SHA"],
                            "--",
                        ]
                    )
                    .decode()
                    .split("\0")[:-1]
                )
            except (subprocess.SubprocessError, UnicodeError):
                print("::warning::Cannot classify Mac paths, using hosted 26")
    safe = bool(paths) and not any(protected(p) for p in paths)
    mac15, mac26 = routes(
        event,
        env.get("GITHUB_REF", ""),
        env["DESKTOP"] == "true",
        paths,
        env["PACKAGE_MAC"] == "true",
    )
    with Path(env["GITHUB_OUTPUT"]).open("a") as out:
        for key, value in (("mac15", mac15), ("mac26", mac26), ("mini_safe", safe)):
            print(f"{key}={str(value).lower()}", file=out)


if __name__ == "__main__":
    main()
