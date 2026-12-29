"""Machine-readable JSON report, Markdown summary, and visual Contact Sheet generator.

Produces three local artifacts per run:
1. ``optical_report.json`` (``keybow-optical-report/v1``)
2. ``optical_report.md`` (human + agent summary with coverage matrix & diagnoses)
3. ``contact_sheet.png`` (Pillow PNG showing Expected Emulator 4x4 | Observed Cropped
   Keybow ROI | Per-Key Diff & Verdict Badges, with automatic SVG fallback if Pillow
   is unavailable).

Privacy invariant: ONLY ROI-cropped Keybow frames are ever rendered into the contact
sheet; full room/face frames are never retained or saved.
"""

from __future__ import annotations

import html
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

from . import RGBTuple, clamp_byte
from .camera import HAS_PIL, RGBImage
from .coverage import format_coverage_table

REPORT_FORMAT = "keybow-optical-report/v1"
REPORT_SCHEMA_VERSION = 1

VERDICT_COLORS_RGB: dict[str, RGBTuple] = {
    "PASS": (34, 168, 92),
    "FAIL": (217, 56, 62),
    "WARN": (222, 152, 28),
    "UNKNOWN": (146, 86, 214),
    "SKIPPED": (108, 122, 137),
}

VERDICT_COLORS_HEX: dict[str, str] = {
    k: f"#{v[0]:02X}{v[1]:02X}{v[2]:02X}" for k, v in VERDICT_COLORS_RGB.items()
}


@dataclass
class ContactSheetTile:
    """Visual data for a single step in the contact sheet (ROI-cropped only!)."""

    vector_id: str
    description: str
    usb_verdict: str
    optical_verdict: str
    overall_verdict: str
    expected_ui_rgb: list[RGBTuple]
    key_verdicts_ui: list[str]
    key_deltas_ui: list[float]
    roi_image: RGBImage | None  # Strictly ROI-cropped Keybow frame, never full frame
    summary_note: str = ""


def write_json_report(report_data: dict[str, Any], out_dir: str | Path) -> Path:
    out_path = Path(out_dir) / "optical_report.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report_data, indent=2) + "\n", encoding="utf-8")
    return out_path


def render_markdown_report(report_data: dict[str, Any]) -> str:
    """Generate concise, evidence-rich Markdown summary for agents and developers."""
    summary = report_data["summary"]
    privacy = report_data["privacy"]
    cal = report_data.get("calibrationSummary") or {}

    lines = [
        "# Keybow 2040 Optical HIL Verification Report",
        "",
        f"- **Overall Verdict:** `{report_data['overallVerdict']}`",
        f"- **Suite:** `{report_data['suite']}`",
        f"- **Camera Source:** `{report_data['sourceKind']}` | **Device:** `{report_data['deviceKind']}`",
        f"- **Timestamp (UTC):** `{report_data['timestampUtc']}`",
        f"- **Privacy Mode:** ROI-cropped only (`saveFullFrame={privacy['saveFullFrame']}`, `roiCroppedFramesOnly={privacy['roiCroppedFramesOnly']}`)",
    ]
    if cal:
        lines.append(
            f"- **Camera Timing:** `{cal.get('effectiveFps', 0):.1f} FPS` "
            f"(p50={cal.get('intervalP50Ms', 0):.1f} ms, p95={cal.get('intervalP95Ms', 0):.1f} ms, "
            f"minSafeStep={cal.get('minSafeStepMs', 0)} ms, exposureLocked={cal.get('exposureLocked')})"
        )

    lines.extend(
        [
            "",
            "## Verdict Counts",
            "",
            "| PASS | FAIL | WARN | UNKNOWN | SKIPPED | Total Steps |",
            "| :---: | :---: | :---: | :---: | :---: | :---: |",
            f"| {summary['pass']} | {summary['fail']} | {summary['warn']} | {summary['unknown']} | {summary['skipped']} | {summary['totalSteps']} |",
            "",
        ]
    )

    diagnoses = report_data.get("aggregateDiagnoses") or []
    if diagnoses:
        lines.append("## Automated Root-Cause Diagnoses")
        lines.append("")
        for d in diagnoses:
            lines.append(f"- {d}")
        lines.append("")

    suggestions = report_data.get("calibrationPatchSuggestions") or []
    if suggestions:
        lines.append("## Calibration & Emulator Improvement Suggestions")
        lines.append("")
        for s in suggestions:
            lines.append(f"- `{s.get('kind')}`: `{json.dumps(s, sort_keys=True)}`")
        lines.append("")

    lines.extend(
        [
            "## Step-by-Step 3-Channel Results",
            "",
            "| Vector ID | Mode | USB Channel | Optical Channel | Overall | Mean ΔRGB | Notes |",
            "| :--- | :--- | :---: | :---: | :---: | :---: | :--- |",
        ]
    )
    for step in report_data["steps"]:
        opt = step.get("optical") or {}
        delta = opt.get("meanRgbDelta")
        delta_str = f"{delta:.1f}" if isinstance(delta, (int, float)) else "-"
        note = ""
        if step.get("diagnoses"):
            note = str(step["diagnoses"][0])[:95]
        elif opt.get("reason") and opt.get("reason") != "ok":
            note = str(opt["reason"])
        lines.append(
            f"| `{step['vectorId']}` | `{step['verificationMode']}` | "
            f"`{step['usbVerdict']}` | `{step['opticalVerdict']}` | "
            f"**{step['verdict']}** | {delta_str} | {note} |"
        )

    lines.extend(
        [
            "",
            "## Command Coverage Matrix & Manual Physical-Input Checklist",
            "",
            format_coverage_table(report_data["coverage"]),
            "",
        ]
    )
    return "\n".join(lines)


def write_markdown_report(report_data: dict[str, Any], out_dir: str | Path) -> Path:
    out_path = Path(out_dir) / "optical_report.md"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(render_markdown_report(report_data), encoding="utf-8")
    return out_path


def render_contact_sheet_svg(
    tiles: Sequence[ContactSheetTile],
    report_data: dict[str, Any],
    out_path: str | Path,
) -> Path:
    """Zero-dependency SVG fallback contact sheet when Pillow is unavailable."""
    cols = 2
    card_w = 460
    card_h = 152
    pad = 16
    header_h = 64
    rows = max(1, (len(tiles) + cols - 1) // cols)
    width = pad + cols * (card_w + pad)
    height = header_h + pad + rows * (card_h + pad)

    verdict = str(report_data.get("overallVerdict", "UNKNOWN"))
    v_hex = VERDICT_COLORS_HEX.get(verdict, "#6C7A89")

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        '<rect width="100%" height="100%" fill="#10151F"/>',
        f'<rect x="0" y="0" width="{width}" height="{header_h}" fill="#172030"/>',
        '<text x="18" y="28" fill="#F2F5FA" font-family="monospace" font-size="16" font-weight="bold">Keybow 2040 Optical HIL Contact Sheet (ROI-Cropped Only)</text>',
        f'<text x="18" y="48" fill="#9FB0C8" font-family="monospace" font-size="12">Source: {html.escape(str(report_data.get("sourceKind")))} | Suite: {html.escape(str(report_data.get("suite")))}</text>',
        f'<rect x="{width - 130}" y="14" width="112" height="34" rx="6" fill="{v_hex}"/>',
        f'<text x="{width - 74}" y="36" text-anchor="middle" fill="#FFFFFF" font-family="monospace" font-size="14" font-weight="bold">{html.escape(verdict)}</text>',
    ]

    for idx, tile in enumerate(tiles):
        r = idx // cols
        c = idx % cols
        x0 = pad + c * (card_w + pad)
        y0 = header_h + pad + r * (card_h + pad)
        tv_hex = VERDICT_COLORS_HEX.get(tile.overall_verdict, "#6C7A89")

        parts.append(f'<rect x="{x0}" y="{y0}" width="{card_w}" height="{card_h}" rx="8" fill="#1A2334" stroke="#2D3B55"/>')
        parts.append(
            f'<text x="{x0 + 10}" y="{y0 + 18}" fill="#E6EEF8" font-family="monospace" font-size="11" font-weight="bold">{html.escape(tile.vector_id)}</text>'
        )
        parts.append(f'<rect x="{x0 + card_w - 86}" y="{y0 + 5}" width="76" height="18" rx="4" fill="{tv_hex}"/>')
        parts.append(
            f'<text x="{x0 + card_w - 48}" y="{y0 + 18}" text-anchor="middle" fill="#FFFFFF" font-family="monospace" font-size="10" font-weight="bold">{html.escape(tile.overall_verdict)}</text>'
        )

        # Expected 4x4 grid (left) and Diff 4x4 grid (right)
        cell = 22
        for ui in range(16):
            rr, cc = ui // 4, ui % 4
            er, eg, eb = tile.expected_ui_rgb[ui] if ui < len(tile.expected_ui_rgb) else (0, 0, 0)
            parts.append(
                f'<rect x="{x0 + 14 + cc * (cell + 2)}" y="{y0 + 36 + rr * (cell + 2)}" width="{cell}" height="{cell}" rx="3" fill="rgb({er},{eg},{eb})" stroke="#33415C"/>'
            )
            kv = tile.key_verdicts_ui[ui] if ui < len(tile.key_verdicts_ui) else tile.overall_verdict
            kh = VERDICT_COLORS_HEX.get(kv, "#6C7A89")
            parts.append(
                f'<rect x="{x0 + 230 + cc * (cell + 2)}" y="{y0 + 36 + rr * (cell + 2)}" width="{cell}" height="{cell}" rx="3" fill="{kh}" stroke="#10151F"/>'
            )

        parts.append(
            f'<text x="{x0 + 340}" y="{y0 + 52}" fill="#B8C7DD" font-family="monospace" font-size="10">USB: {html.escape(tile.usb_verdict)}</text>'
        )
        parts.append(
            f'<text x="{x0 + 340}" y="{y0 + 68}" fill="#B8C7DD" font-family="monospace" font-size="10">OPT: {html.escape(tile.optical_verdict)}</text>'
        )
        if tile.summary_note:
            parts.append(
                f'<text x="{x0 + 14}" y="{y0 + card_h - 8}" fill="#9FB0C8" font-family="monospace" font-size="9">{html.escape(tile.summary_note[:68])}</text>'
            )

    parts.append("</svg>\n")
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(parts), encoding="utf-8")
    return out


def render_contact_sheet_png(
    tiles: Sequence[ContactSheetTile],
    report_data: dict[str, Any],
    out_dir: str | Path,
) -> Path:
    """Render visual side-by-side PNG contact sheet using Pillow (falls back to SVG if unavailable)."""
    out_base = Path(out_dir)
    out_base.mkdir(parents=True, exist_ok=True)

    if not HAS_PIL:
        return render_contact_sheet_svg(tiles, report_data, out_base / "contact_sheet.svg")

    from PIL import Image, ImageDraw  # type: ignore[import-not-found]

    cols = 2
    card_w = 500
    card_h = 180
    pad = 16
    header_h = 68
    rows = max(1, (len(tiles) + cols - 1) // cols)
    width = pad + cols * (card_w + pad)
    height = header_h + pad + rows * (card_h + pad)

    canvas = Image.new("RGB", (width, height), (16, 21, 31))
    draw = ImageDraw.Draw(canvas)

    # Header banner
    draw.rectangle((0, 0, width, header_h), fill=(24, 33, 49))
    draw.line((0, header_h, width, header_h), fill=(48, 64, 92), width=2)

    verdict = str(report_data.get("overallVerdict", "UNKNOWN"))
    v_col = VERDICT_COLORS_RGB.get(verdict, (108, 122, 137))
    cal = report_data.get("calibrationSummary") or {}
    fps_txt = f"{cal.get('effectiveFps', 0):.1f} FPS" if cal else "unmeasured FPS"
    src_txt = str(report_data.get("sourceKind", "unknown")).upper()

    draw.text((18, 14), "KEYBOW 2040 OPTICAL HIL CONTACT SHEET (ROI-CROPPED ONLY)", fill=(242, 246, 252))
    draw.text(
        (18, 38),
        f"SOURCE: {src_txt}   |   SUITE: {report_data.get('suite')}   |   TIMING: {fps_txt}",
        fill=(162, 180, 206),
    )
    draw.rounded_rectangle((width - 140, 16, width - 18, 52), radius=6, fill=v_col)
    draw.text((width - 108, 28), verdict, fill=(255, 255, 255))

    if not tiles:
        draw.text((24, header_h + 32), "No optical steps recorded in this run.", fill=(185, 198, 218))
    else:
        for idx, tile in enumerate(tiles):
            r = idx // cols
            c = idx % cols
            x0 = pad + c * (card_w + pad)
            y0 = header_h + pad + r * (card_h + pad)
            tv_col = VERDICT_COLORS_RGB.get(tile.overall_verdict, (108, 122, 137))

            draw.rounded_rectangle(
                (x0, y0, x0 + card_w, y0 + card_h),
                radius=8,
                fill=(26, 35, 52),
                outline=(48, 63, 90),
                width=1,
            )
            draw.text((x0 + 12, y0 + 9), tile.vector_id[:36], fill=(235, 242, 252))
            draw.rounded_rectangle((x0 + card_w - 86, y0 + 6, x0 + card_w - 10, y0 + 24), radius=4, fill=tv_col)
            draw.text((x0 + card_w - 76, y0 + 10), tile.overall_verdict[:8], fill=(255, 255, 255))

            panel_y = y0 + 42
            panel_sz = 96

            # Panel 1: Expected Emulator 4x4
            p1_x = x0 + 14
            draw.text((p1_x, y0 + 28), "Expected 4x4", fill=(154, 174, 202))
            draw.rectangle((p1_x - 1, panel_y - 1, p1_x + panel_sz + 1, panel_y + panel_sz + 1), outline=(58, 76, 108))
            cell = 22
            for ui in range(16):
                rr, cc = ui // 4, ui % 4
                cx = p1_x + 2 + cc * (cell + 2)
                cy = panel_y + 2 + rr * (cell + 2)
                rgb = tile.expected_ui_rgb[ui] if ui < len(tile.expected_ui_rgb) else (0, 0, 0)
                draw.rectangle((cx, cy, cx + cell - 1, cy + cell - 1), fill=rgb, outline=(44, 58, 82))

            # Panel 2: Observed Cropped Keybow ROI
            p2_x = x0 + 132
            draw.text((p2_x, y0 + 28), "Observed ROI", fill=(154, 174, 202))
            draw.rectangle((p2_x - 1, panel_y - 1, p2_x + panel_sz + 1, panel_y + panel_sz + 1), fill=(12, 16, 24), outline=(58, 76, 108))
            if tile.roi_image is not None:
                pil_roi = tile.roi_image.to_pil()
                resized = pil_roi.resize((panel_sz, panel_sz))  # type: ignore[attr-defined]
                canvas.paste(resized, (p2_x, panel_y))
            else:
                draw.text((p2_x + 12, panel_y + 42), "NO FRAME", fill=(160, 172, 190))

            # Panel 3: Per-Key Diff & Verdict Badges
            p3_x = x0 + 250
            draw.text((p3_x, y0 + 28), "Per-Key Diff", fill=(154, 174, 202))
            draw.rectangle((p3_x - 1, panel_y - 1, p3_x + panel_sz + 1, panel_y + panel_sz + 1), outline=(58, 76, 108))
            for ui in range(16):
                rr, cc = ui // 4, ui % 4
                cx = p3_x + 2 + cc * (cell + 2)
                cy = panel_y + 2 + rr * (cell + 2)
                kv = tile.key_verdicts_ui[ui] if ui < len(tile.key_verdicts_ui) else tile.overall_verdict
                kc = VERDICT_COLORS_RGB.get(kv, (108, 122, 137))
                draw.rectangle((cx, cy, cx + cell - 1, cy + cell - 1), fill=kc, outline=(18, 24, 36))

            # Side metrics box
            m_x = x0 + 362
            draw.text((m_x, panel_y + 4), f"USB: {tile.usb_verdict}", fill=(208, 222, 240))
            draw.text((m_x, panel_y + 22), f"OPT: {tile.optical_verdict}", fill=(208, 222, 240))
            if tile.key_deltas_ui:
                max_d = max(tile.key_deltas_ui)
                mean_d = sum(tile.key_deltas_ui) / len(tile.key_deltas_ui)
                draw.text((m_x, panel_y + 44), f"Mean dE: {mean_d:.1f}", fill=(162, 180, 206))
                draw.text((m_x, panel_y + 62), f"Max  dE: {max_d:.1f}", fill=(162, 180, 206))

            if tile.summary_note:
                note = tile.summary_note
                line1 = note[:74]
                line2 = note[74:146] + ("..." if len(note) > 146 else "")
                draw.text((x0 + 12, y0 + card_h - 30), line1, fill=(162, 180, 206))
                if line2:
                    draw.text((x0 + 12, y0 + card_h - 16), line2, fill=(140, 160, 190))

    out_png = out_base / "contact_sheet.png"
    canvas.save(out_png, format="PNG")
    return out_png


def write_all_reports(
    report_data: dict[str, Any],
    tiles: Sequence[ContactSheetTile],
    out_dir: str | Path,
) -> dict[str, Path]:
    """Write optical_report.json, optical_report.md, and contact_sheet.png/svg."""
    json_path = write_json_report(report_data, out_dir)
    md_path = write_markdown_report(report_data, out_dir)
    sheet_path = render_contact_sheet_png(tiles, report_data, out_dir)
    return {
        "json": json_path,
        "markdown": md_path,
        "contactSheet": sheet_path,
    }
