"""Select hosted Mac versions and verify the latest full develop dispatch."""

from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys

CI_PATHS = (".github/", "scripts/ci_", "scripts/mini_ios/", "src/IM/ios/scripts/")
# Only ordinary application sources may defer 15. Package inputs and native
# integration paths stay on both versions even when mixed with ordinary edits.
ORDINARY = (
    "apps/im-server/",
    "apps/node/",
    "packages/channels/",
    "packages/cli-runtime/",
    "packages/dsh-integration/",
    "packages/personal-assistant/",
    "packages/product-contracts/",
    "packages/trajectory-ui/",
    "packages/dsh-trajectory-viewer/",
    "src/IM/frontend/src/",
    "tests/",
)
NATIVE = re.compile(
    r"(?:^|[/_.-])(?:macos|darwin|posix|webview|ipc|native|desktop|platform|system|seed|"
    r"keychain|process|filesystem|updater|tauri|sandbox|launcher|clipboard|local-admin|"
    r"local-bridge|window-bridge|service-path|update-worker|node-updates?|install)(?:$|[/_.-])",
    re.I,
)


def _low_risk(path: str) -> bool:
    if path.startswith("docs/") or (
        Path(path).name == "README.md" and "/assets/" not in path
    ):
        return True
    return (
        path.startswith(ORDINARY)
        and path.endswith((".ts", ".tsx", ".css"))
        and not path.startswith(
            (
                "packages/cli-runtime/src/drivers/",
                "packages/cli-runtime/src/computer/",
                "packages/dsh-integration/src/policy/file-approval.",
                "apps/node/src/browser-pairing.",
                "packages/dsh-integration/src/computer/",
                "apps/node/src/cli.",
                "apps/node/src/bootstrap.",
                "apps/node/src/lifecycle.",
                "apps/node/src/release.",
                "apps/im-server/src/official-release.",
            )
        )
        and "/assets/" not in path
        and not NATIVE.search(path)
    )


def native_source(revisions, paths, cwd=None):
    """Check both Git trees, including removed platform branches and renamed files."""
    sources = [
        p for p in paths if p.endswith((".ts", ".tsx")) and not p.startswith("docs/")
    ]
    if not sources:
        return False
    # Unknown Git errors keep the 15 check. Avoid reading checkout symlinks.
    try:
        result = subprocess.run(
            [
                "git",
                "--literal-pathspecs",
                "grep",
                "-qiE",
                "darwin|macos|webview|sandbox-exec|/Applications/|/System/Library/|"
                "CoreFoundation|Cocoa|AppKit|CoreServices|launchctl|xcrun|[.]dylib|@tauri-apps|osascript",
                *revisions,
                "--",
                *sources,
            ],
            cwd=cwd,
        )
        return result.returncode != 1
    except OSError:
        return True


def routes(
    event: str, desktop: bool, enabled: bool, paths: list[str], package: bool
) -> tuple[bool, bool]:
    """Return required macOS 15 and 26 runs for a proven B policy or baseline."""
    if event == "workflow_dispatch":
        return desktop, desktop
    if event != "pull_request" or not enabled:
        return desktop, False
    relevant = desktop or package or any(p.startswith(CI_PATHS) for p in paths)
    return relevant and (not paths or not all(map(_low_risk, paths))), desktop


def _api(endpoint: str) -> dict:
    return json.loads(
        subprocess.check_output(
            ["gh", "api", f"repos/Mrchen116/nano-multiagent/actions/{endpoint}"],
            timeout=10,
        )
    )


def daily_green(now: datetime) -> bool:
    """Require fresh evidence, without searching backwards past a failed dispatch."""
    try:
        run = _api(
            "workflows/286794183/runs?branch=develop&event=workflow_dispatch&per_page=1"
        )["workflow_runs"][0]
        created = datetime.fromisoformat(run["created_at"].replace("Z", "+00:00"))
        if not (
            timedelta(0) <= now - created <= timedelta(days=1)
            and run["conclusion"] == "success"
            and run["workflow_id"] == 286794183
            and run["path"] == ".github/workflows/ci.yml"
            and run["event"] == "workflow_dispatch"
            and run["head_branch"] == "develop"
            and run["repository"]["id"] == run["head_repository"]["id"] == 1157761512
        ):
            return False
        jobs = _api(f"runs/{int(run['id'])}/jobs?filter=latest&per_page=100")["jobs"]
        return any(
            job["name"] == "Desktop wire contracts (macos-15)"
            and job["head_sha"] == run["head_sha"]
            and "macos-15" in job["labels"]
            and job["conclusion"] == "success"
            and any(
                step["name"] == "Run Mac wire contracts"
                and step["conclusion"] == "success"
                for step in job["steps"]
            )
            for job in jobs
        )
    except (
        OSError,
        subprocess.SubprocessError,
        KeyError,
        IndexError,
        TypeError,
        ValueError,
    ):
        return False


def main() -> None:
    """Publish boolean outputs for CI jobs."""
    env = os.environ
    if sys.argv[1:] == ["--proof"]:
        if daily_green(datetime.now(timezone.utc)):
            print("green=true")
        else:
            print(
                "::warning::No fresh macOS 15 evidence, retaining per-PR 15",
                file=sys.stderr,
            )
        return

    event = env["GITHUB_EVENT_NAME"]
    paths: list[str] = []
    scan_revisions: list[str] = []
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
                scan_revisions = list(
                    dict.fromkeys(
                        [manifest.merge_base, manifest.head_sha, manifest.tested_sha]
                    )
                )
            except (RuntimeError, OSError):
                print("::warning::Cannot read PR change manifest, keeping hosted 15")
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
                scan_revisions = [env["PR_BASE"], env["GITHUB_SHA"]]
            except (subprocess.SubprocessError, UnicodeError):
                print("::warning::Cannot classify Mac paths, keeping hosted 15")
    safe = bool(paths) and not any(p.startswith(CI_PATHS) for p in paths)
    # A trusted Mini PR runs the same 26 suite even when unrelated nightly jobs fail.
    mini = safe and env.get("MINI_DESKTOP") == "true"
    mac15, mac26 = routes(
        event,
        env["DESKTOP"] == "true",
        mini or env["GREEN"] == "true",
        paths,
        env["PACKAGE_MAC"] == "true",
    )
    if mac26 and not mac15 and native_source(scan_revisions, paths):
        mac15 = True
    with Path(env["GITHUB_OUTPUT"]).open("a") as out:
        for key, value in (("mac15", mac15), ("mac26", mac26), ("mini_safe", safe)):
            print(f"{key}={str(value).lower()}", file=out)


if __name__ == "__main__":
    main()
