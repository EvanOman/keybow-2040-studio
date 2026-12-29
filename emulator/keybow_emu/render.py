"""Visual renderers (PNG, SVG, 24-bit ANSI) for Pimoroni Keybow 2040 emulator state."""

from __future__ import annotations

import html
import struct
import zlib
from pathlib import Path
from typing import Sequence

from .is31fl3731_ic import ui_index_to_hw_index

try:
    from PIL import Image, ImageDraw, ImageFilter, ImageFont

    _HAS_PIL = True
except ImportError:
    _HAS_PIL = False


def _clamp_rgb(rgb: Sequence[int]) -> tuple[int, int, int]:
    r = max(0, min(255, int(rgb[0])))
    g = max(0, min(255, int(rgb[1])))
    b = max(0, min(255, int(rgb[2])))
    return (r, g, b)


def _mix(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return (
        int(c1[0] + (c2[0] - c1[0]) * t),
        int(c1[1] + (c2[1] - c1[1]) * t),
        int(c1[2] + (c2[2] - c1[2]) * t),
    )


def _luminance(rgb: tuple[int, int, int]) -> float:
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


def _usb_edge_for_rotation(rotation: int) -> str:
    rot = rotation % 360
    return {0: "top", 90: "right", 180: "bottom", 270: "left"}[rot]


def _load_font(size: int) -> object:
    if not _HAS_PIL:
        return None
    candidates = (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
    )
    for font_path in candidates:
        if Path(font_path).exists():
            try:
                return ImageFont.truetype(font_path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def _write_fallback_png(
    leds_hw: Sequence[Sequence[int]],
    pressed_hw: set[int],
    out_path: Path,
    rotation: int,
) -> Path:
    """Zero-dependency stdlib PNG fallback if Pillow is unavailable."""
    width, height = 420, 460
    pixels = bytearray(width * height * 3)

    def fill_rect(x0: int, y0: int, x1: int, y1: int, rgb: tuple[int, int, int]) -> None:
        r, g, b = rgb
        x0 = max(0, x0)
        y0 = max(0, y0)
        x1 = min(width, x1)
        y1 = min(height, y1)
        row_bytes = bytes((r, g, b)) * (x1 - x0)
        for y in range(y0, y1):
            start = (y * width + x0) * 3
            pixels[start : start + len(row_bytes)] = row_bytes

    fill_rect(0, 0, width, height, (14, 17, 23))
    fill_rect(26, 26, 394, 394, (28, 33, 44))

    # USB-C port indicator
    edge = _usb_edge_for_rotation(rotation)
    if edge == "top":
        fill_rect(175, 14, 245, 32, (165, 175, 190))
    elif edge == "bottom":
        fill_rect(175, 388, 245, 406, (165, 175, 190))
    elif edge == "right":
        fill_rect(388, 175, 406, 245, (165, 175, 190))
    else:
        fill_rect(14, 175, 32, 245, (165, 175, 190))

    cell = 74
    gap = 12
    origin = 44
    for ui_idx in range(16):
        row, col = divmod(ui_idx, 4)
        hw_idx = ui_index_to_hw_index(ui_idx, rotation)
        rgb = _clamp_rgb(leds_hw[hw_idx])
        lit = any(rgb)
        x0 = origin + col * (cell + gap)
        y0 = origin + row * (cell + gap)
        border = (255, 255, 255) if hw_idx in pressed_hw else (60, 68, 84)
        fill_rect(x0 - 2, y0 - 2, x0 + cell + 2, y0 + cell + 2, border)
        cap_rgb = _mix((42, 48, 60), rgb, 0.85) if lit else (36, 41, 52)
        fill_rect(x0, y0, x0 + cell, y0 + cell, cap_rgb)
        if lit:
            core = _mix(rgb, (255, 255, 255), 0.35)
            fill_rect(x0 + 18, y0 + 18, x0 + cell - 18, y0 + cell - 18, core)

    raw_rows = bytearray()
    stride = width * 3
    for y in range(height):
        raw_rows.append(0)
        raw_rows.extend(pixels[y * stride : (y + 1) * stride])

    def _chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    png_bytes = (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(bytes(raw_rows), level=6))
        + _chunk(b"IEND", b"")
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(png_bytes)
    return out_path


def render_png(
    leds_hw: Sequence[Sequence[int]],
    pressed_hw: set[int],
    out_path: str | Path,
    rotation: int = 0,
    title: str = "Keybow 2040 Emulator",
    subtitle: str = "",
) -> Path:
    """Render a crisp visual PNG of the Pimoroni Keybow 2040 with live RGB LED halos."""
    dest = Path(out_path)
    if len(leds_hw) != 16:
        raise ValueError(f"Expected 16 HW LEDs, got {len(leds_hw)}")

    if not _HAS_PIL:
        return _write_fallback_png(leds_hw, pressed_hw, dest, rotation)

    width, height = 640, 720
    bg_color = (13, 16, 23, 255)
    img = Image.new("RGBA", (width, height), bg_color)

    # Board enclosure geometry
    board_left, board_top = 64, 58
    board_size = 512
    board_right = board_left + board_size
    board_bottom = board_top + board_size

    draw = ImageDraw.Draw(img)

    # Subtle ambient board shadow
    shadow = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(shadow)
    sdraw.rounded_rectangle(
        [board_left - 4, board_top + 6, board_right + 4, board_bottom + 12],
        radius=30,
        fill=(0, 0, 0, 145),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(14))
    img = Image.alpha_composite(img, shadow)
    draw = ImageDraw.Draw(img)

    # USB-C metallic shroud positioned according to rotation
    edge = _usb_edge_for_rotation(rotation)
    if edge == "top":
        usb_box = [width // 2 - 44, board_top - 18, width // 2 + 44, board_top + 10]
    elif edge == "bottom":
        usb_box = [width // 2 - 44, board_bottom - 10, width // 2 + 44, board_bottom + 18]
    elif edge == "right":
        usb_box = [board_right - 10, board_top + board_size // 2 - 44, board_right + 18, board_top + board_size // 2 + 44]
    else:
        usb_box = [board_left - 18, board_top + board_size // 2 - 44, board_left + 10, board_top + board_size // 2 + 44]

    draw.rounded_rectangle(usb_box, radius=8, fill=(148, 160, 178, 255), outline=(210, 220, 235, 255), width=2)

    # Dark anodized PCB / acrylic frame
    draw.rounded_rectangle(
        [board_left, board_top, board_right, board_bottom],
        radius=28,
        fill=(26, 31, 42, 255),
        outline=(74, 84, 104, 255),
        width=3,
    )
    draw.rounded_rectangle(
        [board_left + 10, board_top + 10, board_right - 10, board_bottom - 10],
        radius=22,
        fill=(20, 24, 33, 255),
        outline=(42, 49, 64, 255),
        width=1,
    )

    # Four brass mounting standoffs/screws in the corners
    screw_offset = 24
    for sx, sy in (
        (board_left + screw_offset, board_top + screw_offset),
        (board_right - screw_offset, board_top + screw_offset),
        (board_left + screw_offset, board_bottom - screw_offset),
        (board_right - screw_offset, board_bottom - screw_offset),
    ):
        draw.ellipse([sx - 8, sy - 8, sx + 8, sy + 8], fill=(196, 158, 72, 255), outline=(120, 92, 36, 255), width=2)
        draw.ellipse([sx - 3, sy - 3, sx + 3, sy + 3], fill=(95, 73, 28, 255))

    # Glow halo layer for lit RGB keys
    glow_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glow_layer)

    grid_margin = 44
    gap = 16
    key_size = (board_size - 2 * grid_margin - 3 * gap) // 4  # 94px

    for ui_idx in range(16):
        row, col = divmod(ui_idx, 4)
        hw_idx = ui_index_to_hw_index(ui_idx, rotation)
        r, g, b = _clamp_rgb(leds_hw[hw_idx])
        if r or g or b:
            x0 = board_left + grid_margin + col * (key_size + gap)
            y0 = board_top + grid_margin + row * (key_size + gap)
            intensity = max(r, g, b) / 255.0
            alpha = int(75 + 145 * intensity)
            gdraw.rounded_rectangle(
                [x0 - 8, y0 - 8, x0 + key_size + 8, y0 + key_size + 8],
                radius=20,
                fill=(r, g, b, alpha),
            )

    glow_layer = glow_layer.filter(ImageFilter.GaussianBlur(13))
    img = Image.alpha_composite(img, glow_layer)
    draw = ImageDraw.Draw(img)

    font_sw = _load_font(12)
    font_down = _load_font(11)
    font_title = _load_font(20)
    font_sub = _load_font(13)

    lit_count = 0
    for ui_idx in range(16):
        row, col = divmod(ui_idx, 4)
        hw_idx = ui_index_to_hw_index(ui_idx, rotation)
        rgb = _clamp_rgb(leds_hw[hw_idx])
        is_lit = any(rgb)
        if is_lit:
            lit_count += 1
        is_pressed = hw_idx in pressed_hw

        x0 = board_left + grid_margin + col * (key_size + gap)
        y0 = board_top + grid_margin + row * (key_size + gap)
        x1 = x0 + key_size
        y1 = y0 + key_size

        # Switch socket recess
        draw.rounded_rectangle(
            [x0 - 2, y0 - 2, x1 + 2, y1 + 2],
            radius=15,
            fill=(12, 15, 22, 255),
            outline=(52, 60, 76, 255),
            width=1,
        )

        inset = 4 if is_pressed else 0
        kx0, ky0, kx1, ky1 = x0 + inset, y0 + inset, x1 - inset, y1 - inset

        if is_lit:
            cap_base = _mix((34, 39, 52), rgb, 0.78)
            cap_inner = _mix(rgb, (255, 255, 255), 0.30)
            cap_outline = (255, 255, 255, 255) if is_pressed else (*_mix(rgb, (255, 255, 255), 0.45), 255)
        else:
            cap_base = (38, 43, 56, 255)
            cap_inner = (48, 54, 68, 255)
            cap_outline = (255, 220, 120, 255) if is_pressed else (68, 76, 94, 255)

        draw.rounded_rectangle(
            [kx0, ky0, kx1, ky1],
            radius=13,
            fill=(*cap_base[:3], 255),
            outline=cap_outline,
            width=3 if is_pressed else 2,
        )

        # Translucent frosted top dish of DSA keycap
        dish_pad = 12
        draw.rounded_rectangle(
            [kx0 + dish_pad, ky0 + dish_pad, kx1 - dish_pad, ky1 - dish_pad],
            radius=9,
            fill=(*cap_inner[:3], 235),
        )

        # Center LED diffuser hot-spot when lit
        if is_lit:
            cx, cy = (kx0 + kx1) // 2, (ky0 + ky1) // 2
            hot = _mix(rgb, (255, 255, 255), 0.62)
            draw.ellipse([cx - 12, cy - 12, cx + 12, cy + 12], fill=(*hot, 220))

        # High-contrast SW<n> corner legend
        text_color = (18, 22, 30, 240) if (is_lit and _luminance(cap_inner[:3]) > 145) else (228, 234, 245, 220)
        draw.text((kx0 + 7, ky0 + 5), f"SW{hw_idx}", fill=text_color, font=font_sw)
        if is_pressed:
            draw.text((kx0 + 7, ky1 - 19), "PRESS", fill=(255, 255, 255, 255), font=font_down)

    # Bottom telemetry bar
    bar_top = board_bottom + 24
    draw.rounded_rectangle(
        [board_left, bar_top, board_right, height - 22],
        radius=16,
        fill=(22, 27, 37, 255),
        outline=(55, 65, 84, 255),
        width=2,
    )
    draw.text((board_left + 18, bar_top + 14), title, fill=(242, 246, 252, 255), font=font_title)

    pressed_str = ",".join(f"SW{k}" for k in sorted(pressed_hw)) if pressed_hw else "none"
    meta_line = f"{lit_count}/16 LEDs lit  |  rot {rotation % 360} deg  |  pressed: {pressed_str}"
    if subtitle:
        meta_line = f"{subtitle}  |  {meta_line}"
    draw.text((board_left + 18, bar_top + 48), meta_line, fill=(162, 174, 196, 255), font=font_sub)

    dest.parent.mkdir(parents=True, exist_ok=True)
    img.convert("RGB").save(dest, format="PNG")
    return dest


def render_svg(
    leds_hw: Sequence[Sequence[int]],
    pressed_hw: set[int],
    rotation: int = 0,
    title: str = "Keybow 2040 Emulator",
) -> str:
    """Render a zero-dependency crisp SVG visual of the Pimoroni Keybow 2040."""
    if len(leds_hw) != 16:
        raise ValueError(f"Expected 16 HW LEDs, got {len(leds_hw)}")

    width, height = 560, 640
    board_x, board_y, board_size = 48, 48, 464
    margin, gap = 38, 14
    key_size = (board_size - 2 * margin - 3 * gap) // 4  # 86px
    edge = _usb_edge_for_rotation(rotation)

    if edge == "top":
        usb_rect = (width // 2 - 40, board_y - 16, 80, 22)
    elif edge == "bottom":
        usb_rect = (width // 2 - 40, board_y + board_size - 6, 80, 22)
    elif edge == "right":
        usb_rect = (board_x + board_size - 6, board_y + board_size // 2 - 40, 22, 80)
    else:
        usb_rect = (board_x - 16, board_y + board_size // 2 - 40, 22, 80)

    defs: list[str] = [
        '<filter id="ledGlow" x="-40%" y="-40%" width="180%" height="180%">',
        '  <feGaussianBlur stdDeviation="8" result="blur"/>',
        '  <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>',
        "</filter>",
    ]
    key_elements: list[str] = []
    lit_count = 0

    for ui_idx in range(16):
        row, col = divmod(ui_idx, 4)
        hw_idx = ui_index_to_hw_index(ui_idx, rotation)
        r, g, b = _clamp_rgb(leds_hw[hw_idx])
        is_lit = (r or g or b) > 0
        if is_lit:
            lit_count += 1
        is_pressed = hw_idx in pressed_hw

        x = board_x + margin + col * (key_size + gap)
        y = board_y + margin + row * (key_size + gap)
        inset = 3 if is_pressed else 0
        kx, ky, ks = x + inset, y + inset, key_size - 2 * inset

        if is_lit:
            cap_rgb = _mix((34, 40, 52), (r, g, b), 0.78)
            inner_rgb = _mix((r, g, b), (255, 255, 255), 0.30)
            stroke = "#ffffff" if is_pressed else f"rgb({_mix((r, g, b), (255, 255, 255), 0.45)[0]},{_mix((r, g, b), (255, 255, 255), 0.45)[1]},{_mix((r, g, b), (255, 255, 255), 0.45)[2]})"
            key_elements.append(
                f'  <rect x="{x - 4}" y="{y - 4}" width="{key_size + 8}" height="{key_size + 8}" rx="16" '
                f'fill="rgb({r},{g},{b})" fill-opacity="0.45" filter="url(#ledGlow)"/>'
            )
        else:
            cap_rgb = (38, 44, 56)
            inner_rgb = (48, 55, 70)
            stroke = "#ffdc78" if is_pressed else "#444c5e"

        text_fill = "#12161e" if (is_lit and _luminance(inner_rgb) > 145) else "#e4eaf5"
        key_elements.append(
            f'  <rect x="{kx}" y="{ky}" width="{ks}" height="{ks}" rx="12" '
            f'fill="rgb({cap_rgb[0]},{cap_rgb[1]},{cap_rgb[2]})" stroke="{stroke}" stroke-width="{3 if is_pressed else 2}"/>'
        )
        key_elements.append(
            f'  <rect x="{kx + 10}" y="{ky + 10}" width="{ks - 20}" height="{ks - 20}" rx="8" '
            f'fill="rgb({inner_rgb[0]},{inner_rgb[1]},{inner_rgb[2]})"/>'
        )
        if is_lit:
            hot = _mix((r, g, b), (255, 255, 255), 0.6)
            key_elements.append(
                f'  <circle cx="{kx + ks // 2}" cy="{ky + ks // 2}" r="10" '
                f'fill="rgb({hot[0]},{hot[1]},{hot[2]})" fill-opacity="0.85"/>'
            )
        key_elements.append(
            f'  <text x="{kx + 8}" y="{ky + 18}" font-family="ui-monospace, SFMono-Regular, monospace" '
            f'font-size="11" font-weight="700" fill="{text_fill}">SW{hw_idx}</text>'
        )
        if is_pressed:
            key_elements.append(
                f'  <text x="{kx + 8}" y="{ky + ks - 8}" font-family="ui-sans-serif, sans-serif" '
                f'font-size="10" font-weight="700" fill="#ffffff">PRESS</text>'
            )

    screws = []
    for sx, sy in (
        (board_x + 22, board_y + 22),
        (board_x + board_size - 22, board_y + 22),
        (board_x + 22, board_y + board_size - 22),
        (board_x + board_size - 22, board_y + board_size - 22),
    ):
        screws.append(
            f'  <circle cx="{sx}" cy="{sy}" r="7" fill="#c49e48" stroke="#785c24" stroke-width="2"/>'
            f'<circle cx="{sx}" cy="{sy}" r="2.5" fill="#5f491c"/>'
        )

    pressed_str = ",".join(f"SW{k}" for k in sorted(pressed_hw)) if pressed_hw else "none"
    esc_title = html.escape(title)
    esc_meta = html.escape(f"{lit_count}/16 LEDs lit | rot {rotation % 360} deg | pressed: {pressed_str}")

    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">',
        "  <defs>",
        *[f"    {d}" for d in defs],
        "  </defs>",
        f'  <rect width="{width}" height="{height}" fill="#0d1017"/>',
        f'  <rect x="{usb_rect[0]}" y="{usb_rect[1]}" width="{usb_rect[2]}" height="{usb_rect[3]}" rx="6" fill="#94a0b2" stroke="#d2dceb" stroke-width="2"/>',
        f'  <rect x="{board_x}" y="{board_y}" width="{board_size}" height="{board_size}" rx="26" fill="#1a1f2a" stroke="#4a5468" stroke-width="3"/>',
        f'  <rect x="{board_x + 10}" y="{board_y + 10}" width="{board_size - 20}" height="{board_size - 20}" rx="20" fill="#141821" stroke="#2a3140" stroke-width="1"/>',
        *screws,
        *key_elements,
        f'  <rect x="{board_x}" y="{board_y + board_size + 22}" width="{board_size}" height="82" rx="14" fill="#161b25" stroke="#374154" stroke-width="2"/>',
        f'  <text x="{board_x + 18}" y="{board_y + board_size + 52}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="18" font-weight="700" fill="#f2f6fc">{esc_title}</text>',
        f'  <text x="{board_x + 18}" y="{board_y + board_size + 82}" font-family="ui-monospace, SFMono-Regular, monospace" font-size="12" fill="#a2aec4">{esc_meta}</text>',
        "</svg>",
    ]
    return "\n".join(lines) + "\n"


def render_ansi(
    leds_hw: Sequence[Sequence[int]],
    pressed_hw: set[int],
    rotation: int = 0,
) -> str:
    """Render a vibrant 24-bit ANSI truecolor 4x4 Keybow 2040 grid for terminal TUI."""
    if len(leds_hw) != 16:
        raise ValueError(f"Expected 16 HW LEDs, got {len(leds_hw)}")

    reset = "\x1b[0m"
    bold = "\x1b[1m"
    edge = _usb_edge_for_rotation(rotation)
    lines: list[str] = []

    usb_top = "          [=== USB-C ===]          " if edge == "top" else "                                   "
    lines.append(usb_top)
    lines.append("  +-------+-------+-------+-------+")

    for row in range(4):
        top_cells: list[str] = []
        mid_cells: list[str] = []
        for col in range(4):
            ui_idx = row * 4 + col
            hw_idx = ui_index_to_hw_index(ui_idx, rotation)
            r, g, b = _clamp_rgb(leds_hw[hw_idx])
            is_lit = (r or g or b) > 0
            bg = (r, g, b) if is_lit else (32, 36, 46)
            fg = (15, 18, 24) if (is_lit and _luminance(bg) > 135) else (235, 240, 248)
            bg_code = f"\x1b[48;2;{bg[0]};{bg[1]};{bg[2]}m"
            fg_code = f"\x1b[38;2;{fg[0]};{fg[1]};{fg[2]}m"
            label = f"[SW{hw_idx:>2}]" if hw_idx in pressed_hw else f" SW{hw_idx:>2} "
            marker = " PRESS " if hw_idx in pressed_hw else f"{r:02X}{g:02X}{b:02X} "
            top_cells.append(f"{bg_code}{fg_code}{bold}{label:^7}{reset}")
            mid_cells.append(f"{bg_code}{fg_code}{marker:^7}{reset}")

        left_ind = "U|" if (edge == "left" and row in (1, 2)) else " |"
        right_ind = "|U" if (edge == "right" and row in (1, 2)) else "| "
        lines.append(f"{left_ind}{'|'.join(top_cells)}{right_ind}")
        lines.append(f"{left_ind}{'|'.join(mid_cells)}{right_ind}")
        lines.append("  +-------+-------+-------+-------+")

    if edge == "bottom":
        lines.append("          [=== USB-C ===]          ")
    return "\n".join(lines)
