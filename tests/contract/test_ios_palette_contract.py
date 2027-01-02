"""Contract: iOS app palette keeps deep purple out of interactive roles (feat-1188).

Crewden's in-app palette is light lavender + butter with charcoal ink for regular
actions; deep brand purple is limited to brand marks. See the colour discipline in
docs/product/web-im-principles.md ("Crewden 的视觉风格"). These guards stop the
"满屏深紫" regression from returning through colour assets, raw `.purple`, the
brand token, or Toggles that inherit the near-white Dark-mode accent tint.
"""

from __future__ import annotations

import colorsys
import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / "src/IM/ios/NanoIM"
ASSETS = APP / "Assets.xcassets"
PRINCIPLES = "docs/product/web-im-principles.md"

# Interactive/role colour sets whose every appearance must avoid deep purple.
# `Brand.colorset` is intentionally absent: it is the brand-mark-only purple.
ROLE_COLORSETS = ("Accent", "SoftAccent", "Hero", "HeroForeground", "ToggleOn")
TOGGLE_MAX_SATURATION = 0.40
# Directories where raw `.purple` must not be used as UI colour.
PURPLE_FREE_DIRS = ("UI", "Features/Me", "Features/Agents", "App")
# Exempt (outside PURPLE_FREE_DIRS anyway, listed for reviewers): data-visualisation
# categorical colours, not brand or interaction colours.
#   Features/Chat/InteractiveCharts.swift  - chart series palette
#   Features/Chat/InteractiveNodeView.swift - code syntax keyword colour
BRAND_TOKEN_ALLOWED = {
    "UI/CommonViews.swift"
}  # definition only; brand marks use the CrewdenMark image
TOGGLE_TINT = ".tint(NanoTheme.toggleOn)"


# ---------------------------------------------------------------------------
# Colour parsing (self-contained; same thresholds as design decision 5)
# ---------------------------------------------------------------------------


def parse_hex(text: str) -> tuple[float, float, float, float]:
    """Parse #rgb, #rgba, #rrggbb or #rrggbbaa into 0..1 RGBA."""
    value = text.lstrip("#")
    if len(value) in (3, 4):
        value = "".join(ch * 2 for ch in value)
    if len(value) not in (6, 8):
        raise ValueError(text)
    parts = [int(value[i : i + 2], 16) / 255 for i in range(0, len(value), 2)]
    if len(parts) == 3:
        parts.append(1.0)
    return parts[0], parts[1], parts[2], parts[3]


def is_deep_purple(rgba: tuple[float, float, float, float]) -> bool:
    """Hue 245–300°, saturation ≥ 30 %, lightness ≤ 62 %, opacity ≥ 0.35."""
    r, g, b, a = rgba
    hue, lightness, saturation = colorsys.rgb_to_hls(r, g, b)
    return (
        245 <= hue * 360 <= 300
        and saturation >= 0.30
        and lightness <= 0.62
        and a >= 0.35
    )


def saturation(rgba: tuple[float, float, float, float]) -> float:
    return colorsys.rgb_to_hls(*rgba[:3])[2]


def _component(raw: str) -> float:
    raw = raw.strip()
    if raw.lower().startswith("0x"):
        return int(raw, 16) / 255
    number = float(raw)
    return number / 255 if number > 1 else number


def colorset_appearances(
    contents: dict,
) -> list[tuple[str, tuple[float, float, float, float]]]:
    """Return (appearance label, RGBA) for every colour entry of a colorset Contents.json."""
    result = []
    for entry in contents.get("colors", []):
        comps = entry["color"]["components"]
        rgba = tuple(
            _component(comps[key]) for key in ("red", "green", "blue", "alpha")
        )
        label = ",".join(a["value"] for a in entry.get("appearances", [])) or "any"
        result.append((label, rgba))
    return result


def svg_colors(svg: str) -> list[str]:
    return re.findall(r"#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b", svg)


# ---------------------------------------------------------------------------
# Swift scanning
# ---------------------------------------------------------------------------


def strip_swift_noise(source: str) -> str:
    """Blank comments and string literal bodies while keeping offsets stable."""
    out = list(source)
    i, n = 0, len(source)
    while i < n:
        if source.startswith("//", i):
            j = source.find("\n", i)
            j = n if j == -1 else j
            out[i:j] = " " * (j - i)
            i = j
        elif source.startswith("/*", i):
            j = source.find("*/", i + 2)
            j = n if j == -1 else j + 2
            out[i:j] = [c if c == "\n" else " " for c in source[i:j]]
            i = j
        elif source.startswith('"""', i):
            j = source.find('"""', i + 3)
            j = n if j == -1 else j + 3
            out[i + 3 : j - 3] = [
                c if c == "\n" else " " for c in source[i + 3 : j - 3]
            ]
            i = j
        elif source[i] == '"':
            j = i + 1
            while j < n and source[j] not in '"\n':
                j += 2 if source[j] == "\\" else 1
            out[i + 1 : j] = " " * (j - i - 1)
            i = j + 1
        else:
            i += 1
    return "".join(out)


def _match_close(text: str, start: int, open_ch: str, close_ch: str) -> int:
    """Index just past the bracket closing the one at `start`."""
    depth = 0
    for k in range(start, len(text)):
        if text[k] == open_ch:
            depth += 1
        elif text[k] == close_ch:
            depth -= 1
            if depth == 0:
                return k + 1
    return len(text)


def _modifier_chain(text: str, pos: int) -> str:
    """Collect the `.modifier(...)` chain that directly follows a call expression."""
    chain = []
    while True:
        m = re.compile(r"\s*\.").match(text, pos)
        if not m:
            return "".join(chain)
        name = re.compile(r"\s*\.\s*[A-Za-z_]\w*").match(text, pos)
        if not name:
            return "".join(chain)
        end = name.end()
        if end < len(text) and text[end] == "(":
            end = _match_close(text, end, "(", ")")
        trailing = re.compile(r"\s*\{").match(text, end)
        if trailing:
            end = _match_close(text, trailing.end() - 1, "{", "}")
        chain.append(re.sub(r"\s+", "", text[pos:end]))
        pos = end


def untinted_toggles(source: str) -> list[int]:
    """Line numbers of `Toggle(` calls whose own modifier chain lacks the toggleOn tint."""
    text = strip_swift_noise(source)
    bad = []
    for m in re.finditer(r"\bToggle\s*\(", text):
        end = _match_close(text, m.end() - 1, "(", ")")
        closure = re.compile(r"\s*\{").match(text, end)
        if closure:
            end = _match_close(text, closure.end() - 1, "{", "}")
        if TOGGLE_TINT not in _modifier_chain(text, end):
            bad.append(text.count("\n", 0, m.start()) + 1)
    return bad


def raw_purple_uses(source: str) -> list[int]:
    text = strip_swift_noise(source)
    return [
        text.count("\n", 0, m.start()) + 1
        for m in re.finditer(r"(?<![\w])(?:Color)?\.purple\b", text)
    ]


def swift_files(*dirs: str) -> list[Path]:
    roots = [APP / d for d in dirs] if dirs else [APP]
    return sorted(p for root in roots for p in root.rglob("*.swift"))


def rel(path: Path) -> str:
    return path.relative_to(APP).as_posix()


# ---------------------------------------------------------------------------
# Contract tests
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("name", ROLE_COLORSETS)
def test_role_colorsets_are_never_deep_purple(name: str) -> None:
    contents = json.loads(
        (ASSETS / f"{name}.colorset/Contents.json").read_text(encoding="utf-8")
    )
    appearances = colorset_appearances(contents)
    assert {label for label, _ in appearances} >= {"any", "dark"}, (
        f"{name} needs light and dark values"
    )
    for label, rgba in appearances:
        assert not is_deep_purple(rgba), (
            f"{name}.colorset ({label}) is deep purple; see {PRINCIPLES}"
        )


def test_toggle_on_is_low_saturation_in_every_appearance() -> None:
    contents = json.loads(
        (ASSETS / "ToggleOn.colorset/Contents.json").read_text(encoding="utf-8")
    )
    for label, rgba in colorset_appearances(contents):
        assert saturation(rgba) <= TOGGLE_MAX_SATURATION, (
            f"ToggleOn ({label}) saturation {saturation(rgba):.2f}"
        )


def test_selected_tab_icons_use_ink_not_deep_purple() -> None:
    svgs = sorted(ASSETS.glob("Tab*Selected.imageset/*.svg"))
    assert svgs, "selected tab icons missing"
    for svg in svgs:
        for color in svg_colors(svg.read_text(encoding="utf-8")):
            assert not is_deep_purple(parse_hex(color)), (
                f"{svg.name} uses deep purple {color}; see {PRINCIPLES}"
            )


def test_no_raw_purple_in_settings_agents_and_shared_ui() -> None:
    offenders = [
        f"{rel(p)}:{line}"
        for p in swift_files(*PURPLE_FREE_DIRS)
        for line in raw_purple_uses(p.read_text(encoding="utf-8"))
    ]
    assert not offenders, (
        f"use NanoTheme semantic colours instead of .purple ({PRINCIPLES}): {offenders}"
    )


def test_brand_token_is_only_defined_not_used_in_views() -> None:
    offenders = [
        rel(p)
        for p in swift_files()
        if "NanoTheme.brand" in strip_swift_noise(p.read_text(encoding="utf-8"))
    ]
    assert set(offenders) <= BRAND_TOKEN_ALLOWED, (
        f"NanoTheme.brand is for brand marks only: {offenders}"
    )


def test_every_toggle_uses_toggle_on_tint() -> None:
    offenders = [
        f"{rel(p)}:{line}"
        for p in swift_files()
        for line in untinted_toggles(p.read_text(encoding="utf-8"))
    ]
    assert not offenders, (
        "every Toggle must use CrewdenToggleRow or its own `.tint(NanoTheme.toggleOn)` so the white "
        f"thumb stays visible in Dark mode: {offenders}"
    )


# ---------------------------------------------------------------------------
# Embedded reverse cases: the guards must catch the old mistakes
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "color", ["#6b43d8", "#5D448C", "#5732bf", "#63d", "#6b43d8ff"]
)
def test_reverse_deep_purples_are_detected(color: str) -> None:
    assert is_deep_purple(parse_hex(color))


@pytest.mark.parametrize(
    "color",
    ["#6b43d81a", "#f1edfb", "#1f1d24", "#f2f0f5", "#9c93c4", "#ffd862", "#2b2734"],
)
def test_reverse_calm_colors_pass(color: str) -> None:
    assert not is_deep_purple(parse_hex(color))


def test_reverse_old_accent_colorset_is_rejected() -> None:
    old = {
        "colors": [
            {
                "idiom": "universal",
                "color": {
                    "color-space": "srgb",
                    "components": {
                        "red": "0.4196",
                        "green": "0.2627",
                        "blue": "0.8471",
                        "alpha": "1.0000",
                    },
                },
            },
            {
                "idiom": "universal",
                "appearances": [{"appearance": "luminosity", "value": "dark"}],
                "color": {
                    "color-space": "srgb",
                    "components": {
                        "red": "0x6B",
                        "green": "0x43",
                        "blue": "0xD8",
                        "alpha": "1",
                    },
                },
            },
        ]
    }
    assert all(is_deep_purple(rgba) for _, rgba in colorset_appearances(old))


def test_reverse_saturated_toggle_color_exceeds_limit() -> None:
    assert saturation(parse_hex("#bb9aff")) > TOGGLE_MAX_SATURATION


def test_reverse_raw_purple_is_detected_but_comments_and_strings_are_not() -> None:
    sample = 'let a = Color.purple\nlet b = x ? .purple : .blue\n// Color.purple\nlet s = "Color.purple"\nlet c = isPurple\n'
    assert raw_purple_uses(sample) == [1, 2]


def test_reverse_toggle_tint_is_judged_per_call() -> None:
    sample = """
VStack {
    Toggle(isOn: $a) { Label("A (x)", systemImage: "pin") }.padding(.vertical, 11)
    Toggle("B", isOn: $b)
        .tint(NanoTheme.toggleOn)
        .disabled(busy)
    Toggle(isOn: Binding(get: { f(1) }, set: { g($0) })) {
        Text("C")
    }
    .font(.caption).tint(NanoTheme.toggleOn)
    Toggle("D", isOn: $d).tint(NanoTheme.accent)
    let isFenceToggle = isFenceToggle(line)
}.tint(NanoTheme.toggleOn)
"""
    assert untinted_toggles(sample) == [3, 11]
