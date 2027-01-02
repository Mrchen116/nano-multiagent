#!/usr/bin/env python3
"""Require native desktop evidence or explicit gaps for affected system actions."""

import argparse
from functools import cache
import os
from pathlib import Path
import re
import subprocess
import sys

from check_change_unit_archived import (
    HTML_COMMENT_RE,
    _extract_markdown_tables,
    _is_placeholder_reason,
    _is_test_path,
    _resolve_base_ref,
)
from check_platform_parity import _find_unit_dir

try:
    from scripts.ci_pr_diff import (
        ChangeManifest,
        build_change_manifest,
        format_manifest_summary,
        load_manifest,
    )
except ModuleNotFoundError:
    from ci_pr_diff import (
        ChangeManifest,
        build_change_manifest,
        format_manifest_summary,
        load_manifest,
    )

CLIENTS = ("macOS WKWebView", "Windows WebView2")
HEADER = "桌面操作 客户端 验收 受审提交 系统输入 最终观察 证据或原因".split()
SOURCES = (
    "apps/desktop/src/",
    "apps/desktop/tauri.conf.json",
    "src/IM/frontend/src/",
    "packages/product-contracts/src/desktop-http.ts",
)
# Keep these tied to actual system interactions. A generic chat page, tray.rs
# (also the main window builder), or a keydown alone is not a signal.
ACTION_PATTERNS = {
    "拖放": r"on(?:Drag|Drop)|drag_drop|drag_and_drop|dragDropEnabled|dataTransfer",
    "文件粘贴": r"onPaste|clipboardData|pasteComposer|CF_HDROP",
    "文件选择": r"""type\s*=\s*["']file["']|showOpenFilePicker|pick_files?\b|webkitdirectory|NSOpenPanel|IFileOpenDialog|FOS_PICKFOLDERS|pick_director""",
    "文件保存": r"\.download\s*=|showSaveFilePicker|attachment_?(?:save|cancel|action)|save_attachment|download_handler",
    "剪贴板": r"navigator\??\.clipboard|writeText\(|readText\(|copyToClipboard|NSPasteboard|OpenClipboard",
    "系统确认": r"window\.(?:confirm|prompt|alert)\(|\bconfirm\(|MessageBoxW|NSAlert",
    "外链与协议": r"mailto:|open_?(?:external|mail)|window\.open\(|on_navigation|on_new_window|deep_link|ShellExecuteW",
    "快捷键": r"metaKey|ctrlKey|global_?shortcut|accelerator\(",
    "右键": r"contextmenu|context_menu|MouseButton::Right",
    "视频播放": r"<video\b|HTMLVideoElement|video\??\.(?:play|pause)\(",
    "全屏": r"full_?screen",
    "通知": r"native_notification|native_toast|new Notification\(|Notification\.requestPermission",
    "托盘": r"tray_?icon|on_tray|system_?tray",
}
ACTION_FILES = {
    "attachment-dropzone.tsx": "拖放",
    "attachment-link.tsx": "文件保存",
    "desktop-download.tsx": "文件保存",
    "message-video.tsx": "视频播放",
    "notifications.rs": "通知",
}
NON_NATIVE = re.compile(
    r"Chromium|Playwright|mock|jsdom|\bWeb\b|网页端|浏览器端|仅(?:网页|浏览器)|内核(?:试验|实验)|"
    r"独立内核|\bWry\b|(?:构建|编译)(?:成功|通过)|(?:仅|只)(?:构建|编译)|"
    r"cargo build|build[ ._-](?:only|log)|单测|组件测试|未实测|未验证",
    re.I,
)


def _git(*args: str) -> str:
    return subprocess.check_output(["git", *args], text=True).strip()


def _affected(paths: list[str], revision: str) -> set[str]:
    actions = set()
    for path in paths:
        if not path.startswith(SOURCES) or _is_test_path(path) or "/test/" in path:
            continue
        file = Path(path)
        if not path.endswith(
            (".ts", ".tsx", ".js", ".jsx", ".rs", "tauri.conf.json")
        ) or file.name.startswith("generated_"):
            continue
        if file.name in ACTION_FILES:
            actions.add(ACTION_FILES[file.name])
        diff = _git("diff", "-U0", "--no-renames", revision, "--", path)
        lines = "\n".join(
            line[1:]
            for line in diff.splitlines()
            if line.startswith(("+", "-")) and not line.startswith(("+++", "---"))
        )
        actions.update(
            key
            for key, pattern in ACTION_PATTERNS.items()
            if re.search(pattern, lines, re.I)
        )
    return actions


@cache
def _current(sha: str, head: str) -> bool:
    return (
        bool(re.fullmatch("[0-9a-f]{7,40}", sha))
        and subprocess.run(
            ["git", "merge-base", "--is-ancestor", sha, head], capture_output=True
        ).returncode
        == 0
        and all(
            _is_test_path(path)
            for path in _git(
                "diff", "--name-only", sha, head, "--", *SOURCES
            ).splitlines()
        )
    )


def _validate(actions: set[str], review: str, head: str) -> list[str]:
    errors = []
    seen = set()
    for header, rows in _extract_markdown_tables(review):
        if header != HEADER:
            continue
        for action, client, verdict, sha, system_input, observation, evidence in rows:
            actions.add(action)
            key = action, client
            label = f"{action} / {client}"
            if key in seen or client not in CLIENTS:
                errors.append(f"{label} 重复或客户端有误")
            seen.add(key)
            if _is_placeholder_reason(evidence):
                errors.append(f"{label} 缺少证据位置或具体原因")
            elif verdict == "实测":
                if not _current(sha.strip("`"), head):
                    errors.append(f"{label} 需要本次桌面和前端源码对应的构建提交")
                if (
                    any(
                        _is_placeholder_reason(cell)
                        for cell in (system_input, observation)
                    )
                    or not re.search(r"[./\\#]", evidence)
                    or NON_NATIVE.search(f"{system_input} {observation} {evidence}")
                ):
                    errors.append(
                        f"{label} 需桌面产品的真实系统输入、最终观察和原生证据"
                    )
            elif verdict == "缺口":
                print(f"::warning::桌面验收缺口 {label}，详见验收表")
            elif verdict != "不涉及":
                errors.append(f"{label} 验收必须为实测、缺口或不涉及")
    for action in sorted(actions):
        if action not in ACTION_PATTERNS:
            errors.append(f"未知桌面操作 {action}")
        for client in CLIENTS:
            if (action, client) not in seen:
                errors.append(f"缺少 {action} / {client}")
    return errors


def main() -> int:
    """Check the PR diff and read the current unit's desktop acceptance table."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--base-ref", default=os.getenv("GITHUB_BASE_REF", "origin/develop")
    )
    parser.add_argument("--base-sha", default="")
    parser.add_argument("--head-sha", default="HEAD")
    parser.add_argument("--change-manifest", default="")
    args = parser.parse_args()

    manifest: ChangeManifest | None = None
    if args.change_manifest.strip():
        try:
            manifest = load_manifest(Path(args.change_manifest.strip()))
        except RuntimeError as exc:
            print(str(exc), file=sys.stderr)
            return 1
        revision = manifest.diff_range
        paths = list(manifest.changed_paths)
        head_sha = manifest.head_sha
    elif args.base_sha.strip():
        try:
            manifest = build_change_manifest(
                Path.cwd(),
                base_sha=args.base_sha,
                head_sha=args.head_sha,
                tested_sha="HEAD",
                base_ref=args.base_ref,
            )
        except RuntimeError as exc:
            print(str(exc), file=sys.stderr)
            return 1
        revision = manifest.diff_range
        paths = list(manifest.changed_paths)
        head_sha = manifest.head_sha
    else:
        base = _resolve_base_ref(Path.cwd(), args.base_ref)
        revision = f"{base}...{args.head_sha}"
        paths = [
            p
            for p in _git("diff", "--name-only", "-z", "--no-renames", revision).split(
                "\0"
            )
            if p
        ]
        head_sha = args.head_sha

    branch = os.getenv("GITHUB_HEAD_REF") or _git("branch", "--show-current")
    unit = _find_unit_dir(Path.cwd(), branch, paths)
    body = HTML_COMMENT_RE.sub("", os.getenv("GITHUB_PR_BODY", ""))
    review = body
    if unit:
        record = unit / "review.md"
        review = (
            HTML_COMMENT_RE.sub("", record.read_text(encoding="utf-8"))
            if record.exists()
            else ""
        )
    actions = _affected(paths, revision)
    for line in re.findall(
        r"^[ \t-]*桌面操作范围[：:](.+)$", body + "\n" + review, re.M
    ):
        actions.update(re.findall(r"[^\s、,，]+", line))
    errors = _validate(actions, review, head_sha)
    if errors:
        print(*errors, sep="\n", file=sys.stderr)
        print(
            "请按 docs/development/frontend-experience.md 的桌面原生验收表填写本单 review.md（无 unit 时填 PR 正文）",
            file=sys.stderr,
        )
        return 1
    suffix = f"（{format_manifest_summary(manifest)}）" if manifest is not None else ""
    print(f"桌面验收记录检查完成{suffix}，涉及操作", "、".join(sorted(actions)) or "无")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
