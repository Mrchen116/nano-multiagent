"""Shared CSS/SVG color and site-decoration parsing helpers for palette contract tests."""

from __future__ import annotations

import colorsys
import math
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Color:
    """Normalized sRGB + alpha color value with HSL projection."""

    r: float
    g: float
    b: float
    a: float = 1.0

    def hsl(self) -> tuple[float, float, float]:
        """Return ``(hue_degrees, saturation_0_to_1, lightness_0_to_1)``."""
        h, lightness, s = colorsys.rgb_to_hls(self.r, self.g, self.b)
        return h * 360.0, s, lightness


HEX_RE = re.compile(r"#([0-9a-fA-F]{3,8})(?![0-9a-zA-Z_-])")
FUNC_RE = re.compile(r"\b(rgba?|hsla?|oklch)\(([^()]*)\)", re.IGNORECASE)
LENGTH_RE = re.compile(r"^(-?\d*\.?\d+)(px|rem|em)?$")
BOX_SHADOW_VALUE_RE = re.compile(
    r"(?:box-shadow|boxShadow)\s*:\s*([^;{}]*)", re.IGNORECASE
)
TW_BOX_SHADOW_RE = re.compile(r"\bshadow-\[([^\]]*)\]")
SHADOW_DECL_RE = re.compile(
    r"(?:box-shadow|text-shadow|boxShadow|textShadow)\s*:[^;{}]*", re.IGNORECASE
)
DROP_SHADOW_RE = re.compile(r"drop-shadow\([^()]*(?:\([^()]*\)[^()]*)*\)")
TW_SHADOW_RE = re.compile(r"\b(?:drop-)?shadow-\[[^\]]*\]")
SHADOW_OVERLAY_VAR_RE = re.compile(
    r"--[\w-]*(?:shadow|overlay)[\w-]*\s*:[^;{}]*", re.IGNORECASE
)
TW_PURPLE_UTIL_RE = re.compile(
    r"\b(?:bg|text|border|ring|accent|from|to|via)-(?:purple|violet)-\d{2,3}(?:/\d{1,3})?\b"
)
DOT_GRID_RE = re.compile(
    r"radial-gradient\(\s*(?:circle\s*(?:at[^,]*)?,\s*)?[^,()]*(?:\([^()]*\))?[^,()]*?"
    r"\d*\.?\d+px\s*,\s*transparent[^)]*\)",
    re.IGNORECASE,
)


def _parse_hex(digits: str) -> Color | None:
    if len(digits) in (3, 4):
        digits = "".join(ch * 2 for ch in digits)
    if len(digits) not in (6, 8):
        return None
    values = [int(digits[i : i + 2], 16) / 255.0 for i in range(0, len(digits), 2)]
    return (
        Color(*values) if len(values) == 4 else Color(values[0], values[1], values[2])
    )


def _split_args(body: str) -> tuple[list[str], str | None] | None:
    if "var(" in body or "calc(" in body:
        return None
    alpha: str | None = None
    if "/" in body:
        body, alpha = body.split("/", 1)
        alpha = alpha.strip()
    parts = [p for p in re.split(r"[\s,]+", body.strip()) if p]
    if alpha is None and len(parts) == 4:
        alpha = parts.pop()
    return parts, alpha


def _num(token: str, scale: float = 1.0) -> float:
    if token.endswith("%"):
        return float(token[:-1]) / 100.0 * scale
    return float(token)


def _alpha(token: str | None) -> float:
    if token is None or token == "":
        return 1.0
    return _num(token) if not token.endswith("%") else float(token[:-1]) / 100.0


def _hue(token: str) -> float:
    token = token.lower()
    if token.endswith("deg"):
        return float(token[:-3])
    if token.endswith("turn"):
        return float(token[:-4]) * 360.0
    if token.endswith("rad"):
        return math.degrees(float(token[:-3]))
    return float(token)


def _oklch_to_rgb(
    lightness: float, chroma: float, hue: float
) -> tuple[float, float, float]:
    a = chroma * math.cos(math.radians(hue))
    b = chroma * math.sin(math.radians(hue))
    l_ = lightness + 0.3963377774 * a + 0.2158037573 * b
    m_ = lightness - 0.1055613458 * a - 0.0638541728 * b
    s_ = lightness - 0.0894841775 * a - 1.2914855480 * b
    lc, mc, sc = l_**3, m_**3, s_**3
    lin = (
        4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc,
        -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc,
        -0.0041960863 * lc - 0.7034186147 * mc + 1.7076147010 * sc,
    )

    def encode(v: float) -> float:
        v = min(max(v, 0.0), 1.0)
        return 12.92 * v if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055

    return encode(lin[0]), encode(lin[1]), encode(lin[2])


def _parse_func(name: str, body: str) -> Color | None:
    split = _split_args(body)
    if split is None:
        return None
    parts, alpha_token = split
    if len(parts) != 3:
        return None
    try:
        name = name.lower()
        alpha = _alpha(alpha_token)
        if name.startswith("rgb"):
            r, g, b = (_num(p, 255.0) / 255.0 for p in parts)
            return Color(r, g, b, alpha)
        if name.startswith("hsl"):
            h = _hue(parts[0]) % 360.0
            s = _num(parts[1]) if parts[1].endswith("%") else float(parts[1]) / 100.0
            lightness = (
                _num(parts[2]) if parts[2].endswith("%") else float(parts[2]) / 100.0
            )
            r, g, b = colorsys.hls_to_rgb(h / 360.0, lightness, s)
            return Color(r, g, b, alpha)
        lightness = _num(parts[0])
        chroma = _num(parts[1], 0.4)
        r, g, b = _oklch_to_rgb(lightness, chroma, _hue(parts[2]))
        return Color(r, g, b, alpha)
    except ValueError:
        return None


def find_colors(text: str) -> list[tuple[str, Color]]:
    """Return every parseable literal color in ``text`` with its source token."""
    found: list[tuple[str, Color]] = []
    for match in HEX_RE.finditer(text):
        color = _parse_hex(match.group(1))
        if color is not None:
            found.append((match.group(0), color))
    for match in FUNC_RE.finditer(text):
        color = _parse_func(match.group(1), match.group(2))
        if color is not None:
            found.append((match.group(0), color))
    return found


def is_deep_purple(color: Color) -> bool:
    """Deep or glaring high-saturation purple that reads as a solid/electric fill (design 决策 5)."""
    hue, sat, light = color.hsl()
    if not (244.9 <= hue <= 300.0 and color.a >= 0.35):
        return False
    return (sat >= 0.30 and light <= 0.62) or (sat >= 0.60 and light <= 0.70)


def _split_top_level(value: str, sep: str = ",") -> list[str]:
    parts, depth, cur = [], 0, []
    for ch in value:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == sep and depth == 0:
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    parts.append("".join(cur))
    return parts


def _to_px(token: str) -> float | None:
    match = LENGTH_RE.match(token)
    if not match:
        return None
    number = float(match.group(1))
    unit = match.group(2)
    if unit is None and number != 0:
        return None
    return number * 16.0 if unit in ("rem", "em") else number


def _is_zero_blur_offset_shadow_layer(layer: str) -> bool:
    s = layer.strip().strip("'\"`").replace("_", " ")
    if not s or "inset" in s.split():
        return False
    color_free = s
    for token, _ in find_colors(s):
        color_free = color_free.replace(token, " ")
    color_free = re.sub(r"var\([^()]*\)", " ", color_free)
    lengths = [px for px in (_to_px(t) for t in color_free.split()) if px is not None]
    if len(lengths) < 2:
        return False
    x, y = lengths[0], lengths[1]
    blur = lengths[2] if len(lengths) > 2 else 0.0
    return (abs(x) >= 1 or abs(y) >= 1) and blur == 0


def _strip_soft_shadow_decl(match: re.Match[str]) -> str:
    decl = match.group(0)
    if re.match(r"(?:box-shadow|boxShadow)\s*:", decl, re.IGNORECASE):
        _, _, val = decl.partition(":")
        kept = [
            layer
            for layer in _split_top_level(val)
            if _is_zero_blur_offset_shadow_layer(layer)
        ]
        if kept:
            return "box-shadow: " + ", ".join(kept)
    return re.sub(r"[^\n]", " ", decl)


def strip_exempt_contexts(text: str) -> str:
    """Blank out soft shadow/overlay values while keeping crisp zero-blur press-lips visible."""
    text = SHADOW_OVERLAY_VAR_RE.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), text)
    text = SHADOW_DECL_RE.sub(_strip_soft_shadow_decl, text)
    for pattern in (DROP_SHADOW_RE, TW_SHADOW_RE):
        text = pattern.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), text)
    return text


def deep_purples_in(text: str) -> list[tuple[int, str]]:
    """Return ``(line number, token)`` for each deep purple outside exempt contexts."""
    cleaned = strip_exempt_contexts(text)
    hits: list[tuple[int, str]] = []
    for lineno, line in enumerate(cleaned.splitlines(), start=1):
        for token, color in find_colors(line):
            if is_deep_purple(color):
                hits.append((lineno, token))
    return hits


def is_hard_offset_layer(layer: str) -> bool:
    """Non-inset layer with ≥2px offset, zero blur and opaque-ish color."""
    layer = layer.strip().strip("'\"`").replace("_", " ")
    if not layer or "inset" in layer.split():
        return False
    colors = find_colors(layer)
    alpha = colors[0][1].a if colors else 1.0
    mix = re.search(r"color-mix\(.*?(\d*\.?\d+)%\s*,\s*transparent", layer)
    if mix:
        alpha = min(alpha, float(mix.group(1)) / 100.0)
    color_free = layer
    for token, _ in colors:
        color_free = color_free.replace(token, " ")
    color_free = re.sub(r"var\([^()]*\)", " ", color_free)
    lengths = [px for px in (_to_px(t) for t in color_free.split()) if px is not None]
    if len(lengths) < 2:
        return False
    x, y = lengths[0], lengths[1]
    blur = lengths[2] if len(lengths) > 2 else 0.0
    return (abs(x) >= 2 or abs(y) >= 2) and blur == 0 and alpha >= 0.35


def hard_shadows_in(text: str) -> list[str]:
    """Return hard-offset shadow layers found in CSS or Tailwind shadow declarations."""
    values = [m.group(1) for m in BOX_SHADOW_VALUE_RE.finditer(text)]
    values += [m.group(1) for m in TW_BOX_SHADOW_RE.finditer(text)]
    return [
        layer.strip()
        for value in values
        for layer in _split_top_level(value)
        if is_hard_offset_layer(layer)
    ]


def dot_grids_in(text: str) -> list[str]:
    """Repeating small dots: a hard-stop radial-gradient tiled by background-size / shorthand."""
    hits = []
    for block in re.split(r"}", text):
        if DOT_GRID_RE.search(block) and (
            re.search(r"background-size\s*:", block)
            or re.search(r"\)\s*[^;,]*/\s*\d", block)
        ):
            hits.append(block.strip().splitlines()[0] if block.strip() else block)
    return hits
