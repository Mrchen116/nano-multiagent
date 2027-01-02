"""Web/Desktop palette discipline: no deep purple fills and no site-style decoration in-app.

Crewden 应用内用色纪律见 docs/product/web-im-principles.md「Crewden 的视觉风格」：
炭黑 action 承担常规主按钮与开启态控件，浅紫 tint 承担选中底、轻按钮与标签，
米黄 hero 只给每屏唯一的最重要入口，深品牌紫只出现在品牌标识清单。
本契约防止两类系统性回流：深紫/高饱和紫重新成为交互色，以及官网式硬投影/点阵外溢到应用内。
"""

from __future__ import annotations

import re
from functools import cache
from pathlib import Path

import pytest

try:
    from tests.contract.palette_color_parser import (
        TW_PURPLE_UTIL_RE,
        Color,
        deep_purples_in,
        dot_grids_in,
        find_colors,
        hard_shadows_in,
        is_deep_purple,
        strip_exempt_contexts,
    )
except ModuleNotFoundError:
    from palette_color_parser import (  # type: ignore[no-redef]
        TW_PURPLE_UTIL_RE,
        Color,
        deep_purples_in,
        dot_grids_in,
        find_colors,
        hard_shadows_in,
        is_deep_purple,
        strip_exempt_contexts,
    )

ROOT = Path(__file__).resolve().parents[2]
FRONTEND_SRC = ROOT / "src/IM/frontend/src"
STARTUP_PAGE = ROOT / "apps/desktop/src/host_server/startup_page.rs"
GLOBAL_CSS = FRONTEND_SRC / "styles/global.css"
PRINCIPLES_HINT = (
    "See docs/product/web-im-principles.md「Crewden 的视觉风格」: use --im-action / --im-tint* / "
    "--im-hero* tokens; deep brand purple is reserved for the brand-mark list."
)

# 官网保持更活泼的现状（spec 非目标），整体豁免。
PUBLIC_SITE_PREFIX = "features/home/"

# 品牌标识清单（design.md 决策 2）。这些位置允许引用 var(--im-brand)。
BRAND_MARK_FILES = {
    "app/shell/app-shell.css": "应用左栏 logo",
    "app/shell/nano-brand.tsx": "应用左栏 logo 组件",
    "features/chat/components/workspace-welcome.css": "工作区欢迎吉祥物",
    "features/settings/shared/brand-svg-paths.tsx": "Crewden 与第三方 AI 引擎/模型服务商官方矢量品牌标识字典",
}

# 深紫豁免清单：(相对路径, 该行必须包含的片段 或 None 表示整个文件, 理由)。
DEEP_PURPLE_EXEMPTIONS: tuple[tuple[str, str | None, str], ...] = (
    ("styles/global.css", "--im-brand:", "品牌色 token 定义本身，仅被品牌标识清单引用"),
    (
        "features/settings/agents/agent-cover.tsx",
        None,
        "Agent 插画属角色形象，spec 非目标",
    ),
    (
        "features/chat/interactive/open-intelligent-ui/components/theme.css",
        "--iui-purple",
        "Open Intelligent UI 图表数据分类色（含深色外观的 soft 底），不是品牌或交互色",
    ),
    (
        "features/chat/interactive/open-intelligent-ui/components/theme.css",
        "--iui-badge-purple:",
        "Open Intelligent UI 徽章分类色，与 --iui-purple 同属数据分类调色板",
    ),
    (
        "features/chat/interactive/open-intelligent-ui/components/theme.css",
        "--iui-chart-3:",
        "Open Intelligent UI 图表数据第 3 分类色，不是品牌或交互色",
    ),
    ("startup_page.rs", 'path fill="#6B43D8"', "Desktop 启动页 logo，属品牌标识清单"),
    (
        "features/settings/shared/brand-svg-paths.tsx",
        "#9046FF",
        "Kiro 官方矢量品牌标识色值（原样取自 T3 Code KiroIcon），属第三方品牌标识而非应用交互色",
    ),
)

# 硬投影/点阵豁免：(相对路径, 该块必须包含的片段, 理由)。
DECORATION_EXEMPTIONS: tuple[tuple[str, str, str], ...] = (
    (
        "features/tasks/task-graphs.css",
        ".tasks-graph-scroll",
        "任务图画布的低对比对齐网格（--im-border 色点），是编辑画布的功能性定位参考，不是官网装饰",
    ),
)

__all__ = [
    "Color",
    "deep_purples_in",
    "dot_grids_in",
    "find_colors",
    "hard_shadows_in",
    "is_deep_purple",
    "strip_exempt_contexts",
]


def _rel(path: Path) -> str:
    if path == STARTUP_PAGE:
        return "startup_page.rs"
    return path.relative_to(FRONTEND_SRC).as_posix()


@cache
def scanned_files() -> tuple[Path, ...]:
    files = [
        p
        for p in FRONTEND_SRC.rglob("*")
        if p.suffix in {".css", ".ts", ".tsx"} and p.is_file()
    ]
    return tuple(sorted(files)) + (STARTUP_PAGE,)


def _in_app(rel: str) -> bool:
    return not rel.startswith(PUBLIC_SITE_PREFIX)


def _line_exempt(rel: str, line: str) -> bool:
    for path, fragment, _reason in DEEP_PURPLE_EXEMPTIONS:
        if rel == path and (fragment is None or fragment in line):
            return True
    return False


def test_rule1_no_legacy_accent_token_names() -> None:
    offenders = []
    for path in FRONTEND_SRC.rglob("*"):
        if not path.is_file() or path.suffix not in {
            ".css",
            ".ts",
            ".tsx",
            ".html",
            ".md",
        }:
            continue
        for lineno, line in enumerate(
            path.read_text(encoding="utf-8").splitlines(), start=1
        ):
            if "im-accent" in line:
                offenders.append(f"{_rel(path)}:{lineno}: {line.strip()[:120]}")
    assert not offenders, (
        "Legacy --im-accent / *-im-accent names must not return; pick a semantic role token.\n"
        + PRINCIPLES_HINT
        + "\n"
        + "\n".join(offenders)
    )


def test_rule2_no_deep_purple_outside_exemptions() -> None:
    offenders = []
    for path in scanned_files():
        rel = _rel(path)
        if not _in_app(rel):
            continue
        text = path.read_text(encoding="utf-8")
        lines = text.splitlines()
        for lineno, token in deep_purples_in(text):
            if _line_exempt(rel, lines[lineno - 1]):
                continue
            offenders.append(f"{rel}:{lineno}: {token}")
        for lineno, line in enumerate(lines, start=1):
            if _line_exempt(rel, line):
                continue
            for m in TW_PURPLE_UTIL_RE.finditer(line):
                offenders.append(f"{rel}:{lineno}: tailwind utility `{m.group(0)}`")
    assert not offenders, (
        "Deep purple literal outside the brand-mark list.\n"
        + PRINCIPLES_HINT
        + ("\n" + "\n".join(offenders))
    )


def test_rule3_brand_token_only_in_brand_mark_files() -> None:
    offenders = []
    for path in scanned_files():
        rel = _rel(path)
        if not _in_app(rel) or rel in BRAND_MARK_FILES:
            continue
        for lineno, line in enumerate(
            path.read_text(encoding="utf-8").splitlines(), start=1
        ):
            if re.search(r"var\(\s*--im-brand\s*\)", line):
                offenders.append(f"{rel}:{lineno}")
    assert not offenders, "var(--im-brand) is reserved for the brand-mark list.\n" + (
        PRINCIPLES_HINT + "\n" + "\n".join(offenders)
    )


ROLE_TOKEN_RE = re.compile(r"^--im-(?:action|tint|hero|focus)[\w-]*$")
REQUIRED_ROLE_TOKENS = {
    "--im-action",
    "--im-action-hover",
    "--im-action-fg",
    "--im-hero",
    "--im-hero-hover",
    "--im-hero-fg",
    "--im-tint",
    "--im-tint-strong",
    "--im-tint-border",
    "--im-tint-fg",
    "--im-tint-surface",
    "--im-focus",
}


def _root_tokens() -> dict[str, str]:
    text = GLOBAL_CSS.read_text(encoding="utf-8")
    root = re.search(r":root\s*{([^}]*)}", text)
    assert root, "global.css must define :root tokens"
    return {
        m.group(1): m.group(2).strip()
        for m in re.finditer(r"(--[\w-]+)\s*:\s*([^;]+);", root.group(1))
    }


def _resolve(tokens: dict[str, str], value: str, depth: int = 0) -> str:
    match = re.fullmatch(r"var\(\s*(--[\w-]+)\s*\)", value)
    if match and depth < 8 and match.group(1) in tokens:
        return _resolve(tokens, tokens[match.group(1)], depth + 1)
    return value


def test_rule4_role_tokens_are_not_deep_purple() -> None:
    tokens = _root_tokens()
    missing = REQUIRED_ROLE_TOKENS - tokens.keys()
    assert not missing, f"global.css :root is missing role tokens: {sorted(missing)}"
    offenders = []
    for name, value in tokens.items():
        if not ROLE_TOKEN_RE.match(name):
            continue
        resolved = _resolve(tokens, value)
        colors = find_colors(resolved)
        assert colors, f"{name} must resolve to a literal color, got {value!r}"
        if any(is_deep_purple(color) for _, color in colors):
            offenders.append(f"{name}: {resolved}")
    assert not offenders, "Role tokens must not be deep purple.\n" + "\n".join(
        offenders
    )


def _decoration_exempt(rel: str, block: str) -> bool:
    return any(
        rel == path and fragment in block for path, fragment, _ in DECORATION_EXEMPTIONS
    )


def test_rule5_no_hard_offset_shadow_or_dot_grid_in_app() -> None:
    offenders = []
    for path in scanned_files():
        rel = _rel(path)
        if not _in_app(rel):
            continue
        text = path.read_text(encoding="utf-8")
        for layer in hard_shadows_in(text):
            offenders.append(f"{rel}: hard offset shadow `{layer}`")
        for block in re.split(r"}", text):
            if dot_grids_in(block + "}") and not _decoration_exempt(rel, block):
                offenders.append(
                    f"{rel}: dot grid near `{block.strip().splitlines()[0][:80]}`"
                )
    assert not offenders, (
        "Site-style decoration (hard offset shadow / dot grid) must stay on the public site.\n"
        + PRINCIPLES_HINT
        + "\n"
        + "\n".join(offenders)
    )


@pytest.mark.parametrize(
    "sample",
    [
        ".btn { background: #6b43d8; }",
        "stroke: #5D448C;",
        "color: rgb(107 67 216);",
        "color: rgba(107, 67, 216, 0.9);",
        "fill: hsl(256deg 65% 55%);",
        "color: oklch(0.5 0.2 290);",
        "border-color: #6b43d8cc;",
        "border: 1.5px solid #5b4df5;",
        ".btn:active { box-shadow: 0 1px 0 #4b2a9d; }",
    ],
)
def test_rule6_deep_purple_samples_are_caught(sample: str) -> None:
    assert deep_purples_in(sample), sample


def test_rule6_tailwind_purple_utility_is_caught() -> None:
    assert TW_PURPLE_UTIL_RE.search('className="bg-purple-600 text-white"')
    assert TW_PURPLE_UTIL_RE.search('className="bg-purple-50 text-purple-700"')


@pytest.mark.parametrize(
    "sample",
    [
        "background: #6b43d81a;",
        "--im-shadow: 0 8px 24px -12px rgb(48 32 73 / 0.12);",
        "background: #f1edfb;",
        "box-shadow: 0 0 0 3px rgba(107, 67, 216, 0.4);",
        "--im-overlay: rgb(36 28 60 / 0.6);",
    ],
)
def test_rule6_light_or_shadow_samples_pass(sample: str) -> None:
    assert not deep_purples_in(sample), sample


@pytest.mark.parametrize(
    "sample",
    [
        ".card { box-shadow: 4px 4px 0 #18171c; }",
        ".card { box-shadow: 0 3px 0 var(--im-text); }",
        ".card { box-shadow: 0 1px 2px rgba(0,0,0,.1), 6px 6px 0 #000; }",
        ".card { box-shadow: 4px 4px 0 #000; }",
    ],
)
def test_rule6_hard_shadow_samples_are_caught(sample: str) -> None:
    assert hard_shadows_in(sample), sample


@pytest.mark.parametrize(
    "sample",
    [
        ".nav { box-shadow: inset 3px 0 0 var(--im-action); }",
        ".hl { box-shadow: inset 0 1px 0 rgba(255,255,255,.6); }",
        ".sep { box-shadow: 0 2px 0 rgba(0,0,0,.08); }",
        ".soft { box-shadow: 0 8px 24px -12px rgb(48 32 73 / 0.12); }",
        ".ring { box-shadow: 0 0 0 3px rgb(185 169 238 / 0.25); }",
        ".mark { box-shadow: 0.22em 0 0 color-mix(in srgb, #3355aa 10%, transparent); }",
    ],
)
def test_rule6_soft_shadow_samples_pass(sample: str) -> None:
    assert not hard_shadows_in(sample), sample


def test_rule6_dot_grid_sample_is_caught() -> None:
    caught = ".bg { background-image: radial-gradient(#e4e2da 1px, transparent 1px); background-size: 16px 16px; }"
    shorthand = ".bg { background: radial-gradient(rgba(91, 77, 245, 0.08) 1px, transparent 1px) 0 0 / 16px 16px; }"
    glow = ".bg { background: radial-gradient(ellipse 48% 36% at 20% 0%, #fff, transparent 70%); }"
    assert dot_grids_in(caught)
    assert dot_grids_in(shorthand)
    assert not dot_grids_in(glow)
