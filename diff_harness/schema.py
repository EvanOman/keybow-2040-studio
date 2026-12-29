"""Versioned trace schema, optical-honesty validation, and Keybow 2040 helpers.

Every trace recorded by ``diff_harness`` strictly separates four verification
layers so serial command acknowledgment or MCU buffer readback is never
conflated with physically observed LED optical output:

1. ``commandAck``: serial NDJSON command accepted/replied to by firmware.
2. ``mcuStateReadback``: firmware ``{"t":"diag"}`` internal buffer hash,
   brightness, idle mode, and key bitmask (always ``opticalVerified: false``).
3. ``emulatorRegisterDecode``: decoded IS31FL3731 I2C PWM/Enable/Shutdown
   registers (available on the emulator target only).
4. ``observedOpticalBehavior``: explicitly ``"unmeasured"`` unless a human or
   camera optical verification check is recorded.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Optional, Sequence

TRACE_SCHEMA_VERSION = 1
TRACE_FORMAT = "keybow-diff-trace/v1"
REPORT_SCHEMA_VERSION = 1
REPORT_FORMAT = "keybow-diff-report/v1"
CALIBRATION_SCHEMA_VERSION = 1

DEFAULT_TOLERANCES_PATH = Path(__file__).resolve().parent / "tolerances.json"
DEFAULT_VECTORS_DIR = Path(__file__).resolve().parent / "vectors"

VALID_TARGET_KINDS = ("emu", "serial", "synthetic_fixture")
VALID_OPTICAL_STATUSES = ("unmeasured", "pass", "fail")
VALID_OPTICAL_METHODS = ("none", "human_visual", "camera_capture")
VALID_LAYER_STATUSES = ("verified", "partial", "failed", "unsupported", "unavailable", "not_applicable")
HEX8_RE = re.compile(r"^[0-9a-fA-F]{8}$")


class TraceValidationError(ValueError):
    """Raised when a Keybow differential trace fails schema or honesty checks."""

    def __init__(self, errors: Sequence[str]):
        self.errors = list(errors)
        super().__init__("Invalid Keybow differential trace: " + "; ".join(self.errors))


def fnv1a_32_hex(data: bytes | bytearray) -> str:
    """Compute the deterministic 8-char lowercase hex FNV-1a 32-bit digest.

    Matches ``fnv1a_32_hex`` in ``firmware/keybow-studio-bridge/code.py`` bit-for-bit.
    """
    h = 0x811C9DC5
    for b in data:
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


def rgb_list_to_scaled_bytes(
    leds_hw: Sequence[tuple[int, int, int]],
    brightness_pct: int = 100,
) -> bytearray:
    """Encode 16 HW-indexed RGB tuples into the firmware's 48-byte scaled buffer."""
    scale = max(0, min(100, int(brightness_pct)))
    buf = bytearray(48)
    for k in range(16):
        r, g, b = leds_hw[k] if k < len(leds_hw) else (0, 0, 0)
        buf[k * 3] = (max(0, min(255, int(r))) * scale) // 100
        buf[k * 3 + 1] = (max(0, min(255, int(g))) * scale) // 100
        buf[k * 3 + 2] = (max(0, min(255, int(b))) * scale) // 100
    return buf


def _rotate_coord(row: int, col: int, rotation: int) -> tuple[int, int]:
    rot = rotation % 360
    if rot == 0:
        return row, col
    if rot == 90:
        return col, 3 - row
    if rot == 180:
        return 3 - row, 3 - col
    if rot == 270:
        return 3 - col, row
    raise ValueError(f"Unsupported rotation degrees: {rotation}")


def hw_index_to_ui_index(hw_index: int, rotation: int = 0) -> int:
    """Map physical Keybow 2040 SW0..SW15 index to UI row-major index 0..15."""
    if not 0 <= hw_index <= 15:
        raise ValueError(f"hw_index out of range: {hw_index}")
    col0 = hw_index // 4
    row0 = 3 - (hw_index % 4)
    row, col = _rotate_coord(row0, col0, rotation)
    return row * 4 + col


def ui_index_to_hw_index(ui_index: int, rotation: int = 0) -> int:
    """Map UI row-major index 0..15 to physical Keybow 2040 SW0..SW15 index."""
    if not 0 <= ui_index <= 15:
        raise ValueError(f"ui_index out of range: {ui_index}")
    row = ui_index // 4
    col = ui_index % 4
    row0, col0 = _rotate_coord(row, col, (360 - (rotation % 360)) % 360)
    return col0 * 4 + (3 - row0)


def rotation_for_top_left_hw_key(hw_index: int) -> Optional[int]:
    """Return board rotation (0/90/180/270) when ``hw_index`` is at top-left."""
    return {3: 0, 0: 90, 12: 180, 15: 270}.get(hw_index)


def make_verification_layers(
    *,
    command_ack_status: str = "verified",
    command_ack_detail: str = "",
    mcu_readback_status: str = "verified",
    mcu_readback_detail: str = "",
    diag_supported: bool = True,
    emulator_decode_status: str = "unavailable",
    emulator_decode_detail: str = "",
    emulator_i2c_address: Optional[str] = None,
    optical_status: str = "unmeasured",
    optical_method: str = "none",
    optical_notes: str = "Physical LED optical output was not measured during this run.",
) -> dict[str, Any]:
    """Build a canonical ``verificationLayers`` object with strict optical honesty."""
    if optical_status not in VALID_OPTICAL_STATUSES:
        raise ValueError(f"Invalid optical_status: {optical_status}")
    if optical_status == "unmeasured":
        optical_verified = False
        effective_method = "none"
    else:
        optical_verified = optical_status == "pass"
        effective_method = optical_method if optical_method != "none" else "human_visual"

    return {
        "commandAck": {
            "status": command_ack_status,
            "detail": command_ack_detail,
        },
        "mcuStateReadback": {
            "status": mcu_readback_status,
            "detail": mcu_readback_detail,
            "diagSupported": bool(diag_supported),
            "claimsOpticalVerification": False,
        },
        "emulatorRegisterDecode": {
            "status": emulator_decode_status,
            "detail": emulator_decode_detail,
            "i2cAddress": emulator_i2c_address,
        },
        "observedOpticalBehavior": {
            "status": optical_status,
            "method": effective_method,
            "opticalVerified": optical_verified,
            "notes": optical_notes,
        },
    }


def validate_trace(trace: Any) -> list[str]:
    """Validate a differential trace object; return a list of error strings."""
    errors: list[str] = []
    if not isinstance(trace, dict):
        return ["Trace root must be a JSON object"]

    if trace.get("schemaVersion") != TRACE_SCHEMA_VERSION:
        errors.append(
            f"schemaVersion must be {TRACE_SCHEMA_VERSION}, got {trace.get('schemaVersion')!r}"
        )
    if trace.get("traceFormat") != TRACE_FORMAT:
        errors.append(
            f"traceFormat must be {TRACE_FORMAT!r}, got {trace.get('traceFormat')!r}"
        )
    if not isinstance(trace.get("recordedAt"), str) or not trace["recordedAt"]:
        errors.append("recordedAt must be a non-empty ISO-8601 string")

    target = trace.get("target")
    if not isinstance(target, dict):
        errors.append("target must be an object")
    else:
        kind = target.get("kind")
        if kind not in VALID_TARGET_KINDS:
            errors.append(f"target.kind must be one of {VALID_TARGET_KINDS}, got {kind!r}")
        if not isinstance(target.get("isSimulated"), bool):
            errors.append("target.isSimulated must be a boolean")
        if kind in ("emu", "synthetic_fixture") and target.get("isSimulated") is not True:
            errors.append(f"target.isSimulated must be true when target.kind == {kind!r}")

    layers = trace.get("verificationLayers")
    if not isinstance(layers, dict):
        errors.append("verificationLayers must be an object")
    else:
        for required_layer in (
            "commandAck",
            "mcuStateReadback",
            "emulatorRegisterDecode",
            "observedOpticalBehavior",
        ):
            if not isinstance(layers.get(required_layer), dict):
                errors.append(f"verificationLayers.{required_layer} must be an object")

        ack = layers.get("commandAck")
        if isinstance(ack, dict) and ack.get("status") not in VALID_LAYER_STATUSES:
            errors.append(f"Invalid commandAck.status: {ack.get('status')!r}")

        mcu = layers.get("mcuStateReadback")
        if isinstance(mcu, dict):
            if mcu.get("status") not in VALID_LAYER_STATUSES:
                errors.append(f"Invalid mcuStateReadback.status: {mcu.get('status')!r}")
            if mcu.get("claimsOpticalVerification") is True:
                errors.append(
                    "Optical honesty violation: mcuStateReadback must never claim optical verification"
                )

        emu_reg = layers.get("emulatorRegisterDecode")
        if isinstance(emu_reg, dict) and emu_reg.get("status") not in VALID_LAYER_STATUSES:
            errors.append(f"Invalid emulatorRegisterDecode.status: {emu_reg.get('status')!r}")

        opt = layers.get("observedOpticalBehavior")
        if isinstance(opt, dict):
            opt_status = opt.get("status")
            opt_verified = opt.get("opticalVerified")
            opt_method = opt.get("method")
            if opt_status not in VALID_OPTICAL_STATUSES:
                errors.append(
                    f"observedOpticalBehavior.status must be one of {VALID_OPTICAL_STATUSES}, "
                    f"got {opt_status!r}"
                )
            if not isinstance(opt_verified, bool):
                errors.append("observedOpticalBehavior.opticalVerified must be a boolean")
            if opt_method not in VALID_OPTICAL_METHODS:
                errors.append(
                    f"observedOpticalBehavior.method must be one of {VALID_OPTICAL_METHODS}, "
                    f"got {opt_method!r}"
                )
            if opt_status == "unmeasured" and opt_verified is True:
                errors.append(
                    "Optical honesty violation: opticalVerified cannot be true when status is 'unmeasured'"
                )
            if opt_status == "fail" and opt_verified is True:
                errors.append(
                    "Optical honesty violation: opticalVerified cannot be true when status is 'fail'"
                )
            if opt_status in ("pass", "fail") and opt_method == "none":
                errors.append(
                    "observedOpticalBehavior.method must specify human_visual or camera_capture when measured"
                )

    vectors = trace.get("vectors")
    if not isinstance(vectors, list) or not vectors:
        errors.append("vectors must be a non-empty list")
    else:
        seen_ids: set[str] = set()
        for idx, vec in enumerate(vectors):
            if not isinstance(vec, dict):
                errors.append(f"vectors[{idx}] must be an object")
                continue
            vid = vec.get("id")
            if not isinstance(vid, str) or not vid:
                errors.append(f"vectors[{idx}].id must be a non-empty string")
            elif vid in seen_ids:
                errors.append(f"Duplicate vector id: {vid!r}")
            else:
                seen_ids.add(vid)
            if not isinstance(vec.get("status"), str):
                errors.append(f"vectors[{idx}].status must be a string")
            # Enforce optical honesty on any recorded firmware diag replies
            checkpoints = vec.get("checkpoints")
            if isinstance(checkpoints, list):
                for c_idx, cp in enumerate(checkpoints):
                    if isinstance(cp, dict) and isinstance(cp.get("diag"), dict):
                        diag_obj = cp["diag"]
                        if diag_obj.get("opticalVerified") is True:
                            errors.append(
                                f"Optical honesty violation: vectors[{idx}].checkpoints[{c_idx}].diag "
                                "reported opticalVerified=true from MCU readback"
                            )
                        fhash = diag_obj.get("frameHash")
                        if fhash is not None and (
                            not isinstance(fhash, str) or not HEX8_RE.match(fhash)
                        ):
                            errors.append(
                                f"vectors[{idx}].checkpoints[{c_idx}].diag.frameHash must be 8 hex chars"
                            )

    return errors


def export_trace(trace: dict[str, Any], path: str | Path) -> Path:
    """Validate and write a versioned trace JSON file."""
    errors = validate_trace(trace)
    if errors:
        raise TraceValidationError(errors)
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(trace, indent=2, sort_keys=False) + "\n", encoding="utf-8")
    return out


def import_trace(path: str | Path) -> dict[str, Any]:
    """Read, parse, and strictly validate a versioned trace JSON file."""
    in_path = Path(path)
    try:
        raw = json.loads(in_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise TraceValidationError([f"Failed to read JSON trace {in_path}: {exc}"]) from exc
    errors = validate_trace(raw)
    if errors:
        raise TraceValidationError(errors)
    return raw


def load_tolerances(path: Optional[str | Path] = None) -> dict[str, Any]:
    """Load tolerance configuration JSON (defaults to ``diff_harness/tolerances.json``)."""
    tol_path = Path(path) if path is not None else DEFAULT_TOLERANCES_PATH
    data = json.loads(tol_path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"Tolerances file must be a JSON object: {tol_path}")
    return data
