"""Enumerated Keybow 2040 command coverage matrix & manual physical-input checklist.

Explicitly separates automated optical + USB-CDC verification vectors from
manual physical-input checks (because a webcam cannot press mechanical switches
or trigger USB HID keyboard input).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Sequence


@dataclass(frozen=True)
class CoverageEntry:
    """Single row in the Keybow 2040 command & verification coverage matrix."""

    category_id: str
    command: str
    automation: str  # "automated_usb" | "automated_optical_usb" | "automated_guard" | "manual_only"
    description: str
    boundary_values: tuple[str, ...]
    suites: tuple[str, ...]
    note: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "categoryId": self.category_id,
            "command": self.command,
            "automation": self.automation,
            "description": self.description,
            "boundaryValues": list(self.boundary_values),
            "suites": list(self.suites),
            "note": self.note,
        }


COVERAGE_MATRIX: tuple[CoverageEntry, ...] = (
    CoverageEntry(
        category_id="cmd_hello",
        command='{"t":"hello","v":1}',
        automation="automated_usb",
        description="Protocol version handshake, board/fw/caps metadata, and initial key state mask.",
        boundary_values=("v=1", "keys=16", "board=keybow2040"),
        suites=("standard",),
    ),
    CoverageEntry(
        category_id="cmd_ping",
        command='{"t":"ping","id":N}',
        automation="automated_usb",
        description="Round-trip pong echo matching ping id and monotonic device ticks_ms.",
        boundary_values=("id=0", "id=42", "monotonic ms"),
        suites=("standard",),
    ),
    CoverageEntry(
        category_id="cmd_diag",
        command='{"t":"diag"}',
        automation="automated_usb",
        description="Non-destructive diagnostic register/state snapshot with frameHash and opticalVerified=false.",
        boundary_values=("opticalVerified=false", "bright=0..100", "frameHash=8-hex"),
        suites=("standard",),
        note="Proves firmware readback is tracked independently and never conflated with optical proof.",
    ),
    CoverageEntry(
        category_id="cmd_all",
        command='{"t":"all","r":R,"g":G,"b":B}',
        automation="automated_optical_usb",
        description="Uniform 16-key solid fills across black, primary R/G/B, white, and mid-grey.",
        boundary_values=("(0,0,0)", "(220,0,0)", "(0,220,0)", "(0,0,220)", "(220,220,220)", "(128,128,128)"),
        suites=("standard",),
    ),
    CoverageEntry(
        category_id="cmd_led_walk",
        command='{"t":"led","k":0..15,"r":R,"g":G,"b":B}',
        automation="automated_optical_usb",
        description="Full 16-key spatial walk across SW0..SW15 verifying every physical LED address & ROI.",
        boundary_values=("k=0..15", "single active key vs 15 dark keys"),
        suites=("standard",),
    ),
    CoverageEntry(
        category_id="cmd_frame",
        command='{"t":"frame","hex":"<96 hex>"}',
        automation="automated_optical_usb",
        description="96-hex batch upload with checkerboard spatial contrast and 16-key rainbow gradient.",
        boundary_values=("96 uppercase hex chars", "checkerboard", "rainbow gradient"),
        suites=("standard", "holdout"),
    ),
    CoverageEntry(
        category_id="cmd_bright",
        command='{"t":"bright","v":0..100}',
        automation="automated_optical_usb",
        description="Global brightness scaling monotonicity sweep across 0%, 25%, 50%, 75%, and 100%.",
        boundary_values=("v=0", "v=25", "v=50", "v=75", "v=100"),
        suites=("standard",),
    ),
    CoverageEntry(
        category_id="cmd_idle",
        command='{"t":"idle","mode":"off|rainbow|sparkle|breathe"}',
        automation="automated_optical_usb",
        description="Standalone idle show verification: zero luminance for off, temporal optical variance for animated modes.",
        boundary_values=("off", "rainbow", "sparkle", "breathe"),
        suites=("standard",),
    ),
    CoverageEntry(
        category_id="cmd_error_resilience",
        command="malformed / out-of-range inputs",
        automation="automated_usb",
        description="Malformed JSON, k=99, short frame hex, unknown command must emit err and keep board responsive.",
        boundary_values=("invalid json", "k=-1", "k=99", "hex len=10", "unknown cmd"),
        suites=("standard",),
    ),
    CoverageEntry(
        category_id="guard_sub_fps_aliasing",
        command="sub-FPS fast flicker / PWM probe",
        automation="automated_guard",
        description="Anti-false-pass timing guard verifying patterns faster than 4x frame interval are SKIPPED, never PASS.",
        boundary_values=("step_duration_ms < 4 * frame_interval_ms",),
        suites=("standard",),
    ),
    CoverageEntry(
        category_id="holdout_generalization",
        command="held-out multi-key color patterns",
        automation="automated_optical_usb",
        description="Secondary hues, pastels, and dimmed gradients never seen during calibration fitting.",
        boundary_values=("CMY diagonal", "pastel quadrants 75%", "teal/purple checker 35%", "secondary corners"),
        suites=("holdout",),
    ),
    # Separated Manual Physical-Input Checklist (camera cannot actuate mechanical switches!)
    CoverageEntry(
        category_id="manual_physical_switches",
        command="Physical SW0..SW15 press & release",
        automation="manual_only",
        description="Verify 15ms hardware debounce and exact key down/up NDJSON events for every mechanical switch.",
        boundary_values=("SW0..SW15 down=1", "SW0..SW15 down=0", "monotonic ms"),
        suites=("manual",),
        note="A webcam cannot physically press switches; run with human operator or future mechanical actuator.",
    ),
    CoverageEntry(
        category_id="manual_chord_state_mask",
        command="Simultaneous multi-key chord + state bitmask",
        automation="manual_only",
        description="Hold 2-4 physical keys simultaneously and verify state mask bit positions match SW0..SW15.",
        boundary_values=("bitmask 0x0000..0xFFFF",),
        suites=("manual",),
        note="Manual physical verification required.",
    ),
    CoverageEntry(
        category_id="manual_sw0_safe_mode_boot",
        command="Hold SW0 during USB-C plug-in / RESET",
        automation="manual_only",
        description="Confirm boot.py safe-mode bypass keeps CIRCUITPY + REPL console alive while disabling usb_cdc.data.",
        boundary_values=("CIRCUITPY mounted", "console=True", "data=False"),
        suites=("manual",),
        note="Requires physical SW0 hold during power-on reset.",
    ),
    CoverageEntry(
        category_id="manual_usb_hid_input",
        command="USB HID keyboard macro mode (non-bridge firmware)",
        automation="manual_only",
        description="Verify host OS receives expected HID keycodes when testing standalone CircuitPython HID scripts.",
        boundary_values=("HID keyboard reports",),
        suites=("manual",),
        note="Out of scope for optical webcam verification; requires physical actuation.",
    ),
)


def build_coverage_matrix() -> list[dict[str, Any]]:
    """Return full machine-readable coverage matrix."""
    return [entry.to_dict() for entry in COVERAGE_MATRIX]


def summarize_coverage(step_results: Sequence[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Summarize automated vs manual coverage, optionally enriched with live run verdicts."""
    by_cat: dict[str, list[str]] = {}
    if step_results:
        for res in step_results:
            cat = str(res.get("commandCategory", ""))
            verdict = str(res.get("verdict", "UNKNOWN"))
            by_cat.setdefault(cat, []).append(verdict)

    rows: list[dict[str, Any]] = []
    automated_total = 0
    automated_executed = 0
    automated_passed = 0
    manual_total = 0

    for entry in COVERAGE_MATRIX:
        row = entry.to_dict()
        verdicts = by_cat.get(entry.category_id, [])
        if entry.automation == "manual_only":
            manual_total += 1
            row["status"] = "MANUAL_CHECKLIST"
        else:
            automated_total += 1
            if not verdicts:
                row["status"] = "NOT_RUN"
            else:
                automated_executed += 1
                if "FAIL" in verdicts:
                    row["status"] = "FAIL"
                elif "UNKNOWN" in verdicts:
                    row["status"] = "UNKNOWN"
                elif all(v == "SKIPPED" for v in verdicts):
                    # Sub-FPS aliasing guard is expected to SKIP rather than false-PASS
                    row["status"] = "GUARD_SKIPPED" if entry.automation == "automated_guard" else "SKIPPED"
                elif "WARN" in verdicts:
                    row["status"] = "WARN"
                else:
                    row["status"] = "PASS"
                    automated_passed += 1
        row["stepVerdicts"] = verdicts
        rows.append(row)

    return {
        "automatedCategoriesTotal": automated_total,
        "automatedCategoriesExecuted": automated_executed,
        "automatedCategoriesPassed": automated_passed,
        "manualChecklistTotal": manual_total,
        "entries": rows,
    }


def format_coverage_table(summary: dict[str, Any] | None = None) -> str:
    """Format a clean ASCII/Markdown coverage table for CLI and Markdown reports."""
    data = summary if summary is not None else summarize_coverage(None)
    lines = [
        "| Category | Automation | Suites | Status | Description |",
        "| :--- | :--- | :--- | :--- | :--- |",
    ]
    for entry in data["entries"]:
        suites = ", ".join(entry["suites"])
        lines.append(
            f"| `{entry['categoryId']}` | `{entry['automation']}` | {suites} | "
            f"**{entry['status']}** | {entry['description']} |"
        )
    lines.append("")
    lines.append(
        f"Automated categories: {data['automatedCategoriesExecuted']}/{data['automatedCategoriesTotal']} executed "
        f"({data['automatedCategoriesPassed']} passed). "
        f"Manual physical-input checklist items: {data['manualChecklistTotal']} (separated; webcam cannot press switches)."
    )
    return "\n".join(lines)
