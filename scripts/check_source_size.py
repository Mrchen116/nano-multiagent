#!/usr/bin/env python3
"""Check production source sizes against the rollout tree and the event base."""

import argparse
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

# The six original entry points are all <= 800 here. Never roll this forward
# just because a later build failed or was cancelled.
ANCHOR = "2728d5b198c67d14c3297a2264411305ae0fd43f"
LIMIT = 800
SCRIPT = "scripts/check_source_size.py"
GENERATED = {
    # generate-client-contracts.ts
    "apps/desktop/src/generated_contracts.rs",
    "src/IM/ios/NanoIM/Client/GeneratedContracts.swift",
    # generate-desktop-http.ts
    "apps/desktop/src/generated_desktop_http.rs",
    "apps/desktop/src/generated_desktop_local.rs",
    "src/IM/ios/NanoIM/Features/Chat/GeneratedWKBridge.swift",
    # generate-interactive-ui.ts
    "packages/product-contracts/src/generated/legacy-card-schema.ts",
    "packages/product-contracts/src/intelligent-ui-catalog.ts",
    "src/IM/frontend/src/features/chat/interactive/types.ts",
}
NON_PRODUCT = {
    "vitest.config.ts",
    "apps/desktop/build.rs",
    "src/IM/frontend/vite.config.ts",
    "src/IM/frontend/vite.ios.config.ts",
    "apps/desktop/src/local_node/seed_tests.rs",
    "apps/desktop/src/local_wire_tests.rs",
    "apps/desktop/src/network_proxy/tests.rs",
    "apps/desktop/src/updater/installer_download/tests.rs",
    "apps/desktop/src/usage_tests.rs",
    "src/IM/ios/Runtime/fixtures/composition-examples.ts",
    "src/IM/ios/NanoIM/App/ThreadCacheUITestFixture.swift",
    "src/IM/frontend/src/desktop/desktop-updater-test-fixture.ts",
    "src/IM/frontend/src/features/chat/components/message-pane-test-fixture.tsx",
    "src/IM/frontend/src/features/settings/agents/agent-channels-test-fixture.tsx",
    "src/IM/frontend/src/features/tasks/task-graph-fixture.tsx",
    "src/IM/frontend/src/realtime/user-stream/tab-coordinator-test-helpers.ts",
}


def _production(path: str) -> bool:
    return (
        path.endswith((".ts", ".tsx", ".rs", ".swift"))
        and not path.endswith((".test.ts", ".test.tsx"))
        and path not in GENERATED
        and path not in NON_PRODUCT
        and not path.startswith(
            (
                "docs/",
                "scripts/",
                "tests/",
                "evals/",
                "src/IM/frontend/scripts/",
                "src/IM/frontend/tests/",
                "src/IM/frontend/src/test/",
                "src/IM/ios/Tests/",
                "src/IM/ios/UITests/",
                "src/IM/ios/scripts/",
                "apps/desktop/src/host_server/tests/",
            )
        )
        and not re.match(
            r"(apps|packages)/[^/]+/(tests|type-tests|scripts|probes)/", path
        )
    )


def _git(*args: str, data: bytes | None = None) -> bytes:
    return subprocess.check_output(["git", *args], input=data)


def _commit(ref: str) -> str:
    return (
        _git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}")
        .decode()
        .strip()
    )


def _event_refs() -> tuple[str, str, bool]:
    event = os.environ["GITHUB_EVENT_NAME"]
    payload = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes())
    head = _commit("HEAD")
    if head != os.environ["GITHUB_SHA"]:
        raise ValueError("检出提交与事件 SHA 不符")
    if event == "pull_request":
        target = payload["pull_request"]["base"]
        base = target["sha"]
        main = target["ref"] == "main"
        first = _commit("HEAD^1")
        if first != base:
            # GitHub may rebuild the test merge after the base branch advances.
            # Only trust the two parents of the immutable checkout, never a live ref.
            parents = _git("show", "-s", "--format=%P", head).decode().split()
            if (
                parents != [first, payload["pull_request"]["head"]["sha"]]
                or base
                not in _git("rev-list", "--first-parent", first).decode().splitlines()
            ):
                raise ValueError("PR 合并提交与事件来源或基线不符")
            print(f"PR 基线已前进 {base} -> {first}")
            base = first
    elif event == "merge_group":
        group = payload["merge_group"]
        base = group["base_sha"]
        main = group["base_ref"] == "refs/heads/main"
        if group["head_sha"] != head:
            raise ValueError("队列提交与检出版本不符")
    elif event == "push":
        main = payload["ref"] == "refs/heads/main"
        base = payload["before"]
        if payload["after"] != head:
            raise ValueError("推送提交与检出版本不符")
        if base == "0" * 40 and payload.get("created") is True:
            base = ANCHOR
    elif event == "workflow_dispatch":
        base = _commit("HEAD^1")
        main = payload["ref"] == "refs/heads/main"
    else:
        raise ValueError(f"未知事件 {event}")
    if not re.fullmatch("[0-9a-f]{40}", base) or base == head:
        raise ValueError("事件基线无效或与待验提交相同")
    return base, head, main


def _tree(ref: str) -> dict[str, bytes]:
    files = {}
    for entry in _git("ls-tree", "-rz", ref).split(b"\0"):
        if not entry:
            continue
        meta, name = entry.split(b"\t", 1)
        path = name.decode()
        if path == SCRIPT or _production(path):
            mode, _, oid = meta.split()
            if mode not in (b"100644", b"100755"):
                raise ValueError(f"需要普通文件 {path!r}")
            files[path] = oid
    return files


def _measure(path: str, source: bytes) -> tuple[int, int]:
    try:
        source.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError(f"源码不是 UTF-8 {path!r}") from exc
    # bytes.splitlines counts CR, LF and CRLF without splitting Unicode text.
    return len(source.splitlines()), hash(source)


def _has_repo_symlink(rel_path: Path) -> bool:
    current = Path(".")
    for part in rel_path.parts:
        current = current / part
        if current.is_symlink():
            return True
    return False


def _working_tree() -> dict[str, tuple[int, int]]:
    sizes = {}
    root_resolved = Path.cwd().resolve()
    for path in (
        _git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
        .decode()
        .split("\0")
    ):
        if not _production(path):
            continue
        file = Path(path)
        try:
            mode = file.lstat().st_mode
        except FileNotFoundError:
            continue
        expected = root_resolved / file
        if (
            not stat.S_ISREG(mode)
            or _has_repo_symlink(file)
            or os.path.normcase(str(file.resolve())) != os.path.normcase(str(expected))
        ):
            raise ValueError(f"需要普通文件 {path!r}")
        sizes[path] = _measure(path, file.read_bytes())
    return sizes


def _read_blobs(files: dict[str, bytes], cache: dict[bytes, tuple[int, int]]) -> None:
    pending = {oid: path for path, oid in files.items() if oid not in cache}
    if not pending:
        return
    stream = io.BytesIO(_git("cat-file", "--batch", data=b"\n".join(pending) + b"\n"))
    for oid, path in pending.items():
        actual, kind, size = stream.readline().split()
        if actual != oid or kind != b"blob":
            raise ValueError(f"源码对象不符 {path!r}")
        cache[oid] = _measure(path, stream.read(int(size)))
        if stream.read(1) != b"\n":
            raise ValueError(f"源码不完整 {path!r}")


def _check(base: str, head: str | None, main: bool, report_all: bool) -> int:
    print(f"生产源码检查 接入 {ANCHOR} 基线 {base} 待验 {head or '工作树'}")
    anchor = _tree(ANCHOR)
    previous = anchor if base == ANCHOR else _tree(base)
    cache = {}
    if head:
        current = _tree(head)
        if main and SCRIPT not in previous and SCRIPT in current:
            print("main 首次接入，使用接入树识别存量")
            previous = anchor
        current.pop(SCRIPT, None)
        _read_blobs(current, cache)
        sizes = {p: cache[oid] for p, oid in current.items()}
    else:
        sizes = _working_tree()
    large = sorted(p for p, (n, _) in sizes.items() if n > LIMIT)
    for tree in (anchor, previous):
        _read_blobs({p: tree[p] for p in large if p in tree}, cache)

    errors = 0
    for path in large:
        n = sizes[path][0]
        location = f"{json.dumps(path, ensure_ascii=False)[1:-1]}:{LIMIT + 1}"
        if all(
            path in tree and cache[tree[path]][0] > LIMIT for tree in (anchor, previous)
        ):
            old = cache[previous[path]]
            if report_all or old != sizes[path]:
                print(
                    f"存量 {location}（基线 {old[0]} 行，当前 {n} 行）。建议按职责拆分，明确接口并验证行为。本次不阻断。"
                )
        else:
            errors += 1
            print(
                f"超限 {location}（{n} 行，上限 {LIMIT}）。请拆出独立职责，明确接口，补回归验证。压行、删注释或挪到杂项文件不能替代重构。"
            )
    print(f"生产源码 {len(sizes)} 份，存量 {len(large) - errors} 份，阻断 {errors} 份")
    return int(bool(errors))


def main(argv: list[str] | None = None) -> int:
    """Check the event snapshot in Actions or the local checkout by default.

    Args:
        argv: Optional command-line arguments for local comparisons.

    Returns:
        Zero for success, one for violations, two for unavailable evidence.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--base", help="本地比较基线（默认 origin/develop 与 HEAD 的共同基线）"
    )
    parser.add_argument("--head", help="待验提交（默认本地工作树）")
    parser.add_argument("--report-all", action="store_true", help="列出全部超限存量")
    args = parser.parse_args(argv)
    try:
        if _git("rev-parse", "--show-prefix").strip():
            raise ValueError("请在仓库根目录运行")
        if os.getenv("GITHUB_ACTIONS") or os.getenv("GITHUB_EVENT_NAME"):
            base, head, is_main = _event_refs()
        else:
            head = _commit(args.head) if args.head else None
            base = (
                _commit(args.base)
                if args.base
                else _git("merge-base", "origin/develop", head or "HEAD")
                .decode()
                .strip()
            )
            is_main = False
        return _check(base, head, is_main, args.report_all)
    except (
        OSError,
        ValueError,
        KeyError,
        TypeError,
        subprocess.CalledProcessError,
    ) as exc:
        print(
            f"生产源码检查未完成，请获取完整 Git 历史并核对事件和文件：{exc}",
            file=sys.stderr,
        )
        return 2


if __name__ == "__main__":
    sys.exit(main())
