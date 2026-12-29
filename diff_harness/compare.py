"""Compare baseline vs candidate Keybow 2040 differential traces with tolerances.

Produces:
  - ``diff_report.json``: machine-readable per-vector PASS/WARN/FAIL verdict & deltas
  - ``diff_report.md``: human-readable comparison report with explicit optical-honesty audit
  - ``calibration_patch.json``: suggested emulator timing/debounce tuning parameters
"""

from __future__ import annotations

import argparse
import datetime
import json
from pathlib import Path
from typing import Any, Optional

from diff_harness.schema import (
    CALIBRATION_SCHEMA_VERSION,
    DEFAULT_TOLERANCES_PATH,
    REPORT_FORMAT,
    REPORT_SCHEMA_VERSION,
    import_trace,
    load_tolerances,
)


def _worst_status(statuses: list[str]) -> str:
    if "FAIL" in statuses:
        return "FAIL"
    if "WARN" in statuses:
        return "WARN"
    return "PASS"


def _numeric_verdict(delta: float, limit: float, warn_ratio: float) -> str:
    if delta > limit:
        return "FAIL"
    if limit > 0 and delta >= limit * warn_ratio:
        return "WARN"
    return "PASS"


def _index_vectors(trace: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {v["id"]: v for v in trace.get("vectors", [])}


def _compare_handshake(
    base: Optional[dict[str, Any]],
    cand: Optional[dict[str, Any]],
    tol: dict[str, Any],
) -> dict[str, Any]:
    if base is None or cand is None:
        return {
            "id": "01_handshake_and_timing",
            "status": "FAIL",
            "checks": [{"name": "vector_present", "status": "FAIL", "detail": "Missing vector in trace"}],
            "metrics": {},
        }

    checks: list[dict[str, Any]] = []
    warn_ratio = float(tol.get("warnRatio", 0.75))

    b_hello = base.get("hello") or {}
    c_hello = cand.get("hello") or {}
    proto_exact = (
        b_hello.get("v") == c_hello.get("v")
        and b_hello.get("board") == c_hello.get("board")
        and b_hello.get("keys") == c_hello.get("keys")
        and base.get("missedPings", 0) == 0
        and cand.get("missedPings", 0) == 0
    )
    checks.append(
        {
            "name": "protocolParity",
            "status": "PASS" if proto_exact else "FAIL",
            "detail": (
                f"v={c_hello.get('v')}, board={c_hello.get('board')}, keys={c_hello.get('keys')}"
                if proto_exact
                else f"Baseline hello={b_hello} vs candidate hello={c_hello}; "
                f"missedPings={base.get('missedPings')}/{cand.get('missedPings')}"
            ),
        }
    )

    b_rtt = base.get("rttStats") or {}
    c_rtt = cand.get("rttStats") or {}
    metrics: dict[str, Any] = {}

    for metric_key, tol_key in (
        ("p50Ms", "rttP50DeltaMs"),
        ("p95Ms", "rttP95DeltaMs"),
        ("jitterMs", "jitterDeltaMs"),
    ):
        bv = b_rtt.get(metric_key)
        cv = c_rtt.get(metric_key)
        limit = float(tol[tol_key])
        if bv is None or cv is None:
            checks.append(
                {
                    "name": tol_key,
                    "status": "FAIL",
                    "detail": f"Missing {metric_key} sample (baseline={bv}, candidate={cv})",
                }
            )
            continue
        delta = round(abs(float(cv) - float(bv)), 3)
        signed_delta = round(float(cv) - float(bv), 3)
        verdict = _numeric_verdict(delta, limit, warn_ratio)
        metrics[metric_key] = {
            "baseline": bv,
            "candidate": cv,
            "deltaMs": signed_delta,
            "absDeltaMs": delta,
            "toleranceMs": limit,
            "status": verdict,
        }
        checks.append(
            {
                "name": tol_key,
                "status": verdict,
                "detail": f"baseline={bv}ms, candidate={cv}ms, |delta|={delta}ms (limit {limit}ms)",
            }
        )

    return {
        "id": "01_handshake_and_timing",
        "status": _worst_status([c["status"] for c in checks]),
        "checks": checks,
        "metrics": metrics,
    }


def _compare_led_readback(
    base: Optional[dict[str, Any]],
    cand: Optional[dict[str, Any]],
    tol: dict[str, Any],
) -> dict[str, Any]:
    if base is None or cand is None:
        return {
            "id": "02_led_protocol_and_readback",
            "status": "FAIL",
            "checks": [{"name": "vector_present", "status": "FAIL", "detail": "Missing vector in trace"}],
            "checkpoints": [],
        }

    b_cps = {cp["name"]: cp for cp in base.get("checkpoints", [])}
    c_cps = {cp["name"]: cp for cp in cand.get("checkpoints", [])}
    all_names = list(dict.fromkeys([*b_cps.keys(), *c_cps.keys()]))

    checks: list[dict[str, Any]] = []
    cp_rows: list[dict[str, Any]] = []

    for name in all_names:
        b_cp = b_cps.get(name)
        c_cp = c_cps.get(name)
        b_diag = (b_cp or {}).get("diag") or {}
        c_diag = (c_cp or {}).get("diag") or {}
        b_hash = b_diag.get("frameHash")
        c_hash = c_diag.get("frameHash")
        expected_hash = ((b_cp or c_cp) or {}).get("expected", {}).get("frameHash")

        hash_match = (
            b_hash is not None
            and c_hash is not None
            and b_hash == c_hash
            and (expected_hash is None or c_hash == expected_hash)
        )
        bright_match = b_diag.get("bright") == c_diag.get("bright")
        optical_honest = (
            b_diag.get("opticalVerified") is False and c_diag.get("opticalVerified") is False
        )

        cp_ok = hash_match and bright_match and optical_honest
        status = "PASS" if cp_ok else "FAIL"
        cp_rows.append(
            {
                "name": name,
                "baselineHash": b_hash,
                "candidateHash": c_hash,
                "expectedHash": expected_hash,
                "brightMatch": bright_match,
                "opticalClaimHonest": optical_honest,
                "status": status,
            }
        )
        checks.append(
            {
                "name": f"checkpoint:{name}",
                "status": status,
                "detail": (
                    f"frameHash={c_hash} (exact match, opticalVerified=false)"
                    if cp_ok
                    else f"baseline={b_hash}, candidate={c_hash}, expected={expected_hash}, "
                    f"brightMatch={bright_match}, opticalHonest={optical_honest}"
                ),
            }
        )

    return {
        "id": "02_led_protocol_and_readback",
        "status": _worst_status([c["status"] for c in checks]) if checks else "FAIL",
        "checks": checks,
        "checkpoints": cp_rows,
    }


def _compare_orientation_and_keys(
    base: Optional[dict[str, Any]],
    cand: Optional[dict[str, Any]],
    tol: dict[str, Any],
) -> dict[str, Any]:
    if base is None or cand is None:
        return {
            "id": "03_orientation_and_keys",
            "status": "FAIL",
            "checks": [{"name": "vector_present", "status": "FAIL", "detail": "Missing vector in trace"}],
        }

    if base.get("status") == "skipped_non_interactive" or cand.get("status") == "skipped_non_interactive":
        return {
            "id": "03_orientation_and_keys",
            "status": "WARN",
            "checks": [
                {
                    "name": "interactive_coverage",
                    "status": "WARN",
                    "detail": (
                        f"Key sweep skipped on one or both targets "
                        f"(baseline={base.get('status')}, candidate={cand.get('status')}). "
                        "Re-run physical board capture with --interactive."
                    ),
                }
            ],
        }

    checks: list[dict[str, Any]] = []
    b_corners = [
        (c.get("expectedHwIndex"), c.get("observedHwIndex"), c.get("detectedTopLeftRotation"))
        for c in base.get("cornerResults", [])
    ]
    c_corners = [
        (c.get("expectedHwIndex"), c.get("observedHwIndex"), c.get("detectedTopLeftRotation"))
        for c in cand.get("cornerResults", [])
    ]
    corners_exact = bool(b_corners) and b_corners == c_corners and all(
        c.get("edgeOrderOk") and c.get("rotationMatch") for c in cand.get("cornerResults", [])
    )
    checks.append(
        {
            "name": "cornerOrientationParity",
            "status": "PASS" if corners_exact else "FAIL",
            "detail": (
                "All 4 corner switches (SW3, SW0, SW12, SW15) matched rotation mapping exactly."
                if corners_exact
                else f"Corner mismatch: baseline={b_corners} vs candidate={c_corners}"
            ),
        }
    )

    b_sweep = [(s.get("expectedHwIndex"), s.get("observedHwIndex")) for s in base.get("sweepResults", [])]
    c_sweep = [(s.get("expectedHwIndex"), s.get("observedHwIndex")) for s in cand.get("sweepResults", [])]
    sweep_exact = (
        len(c_sweep) == 16
        and b_sweep == c_sweep
        and all(s.get("edgeOrderOk") for s in cand.get("sweepResults", []))
    )
    checks.append(
        {
            "name": "keyIndexParity",
            "status": "PASS" if sweep_exact else "FAIL",
            "detail": (
                "All 16 keys (SW0..SW15) matched press/release edge ordering and index parity."
                if sweep_exact
                else f"16-key sweep mismatch (baseline len={len(b_sweep)}, candidate len={len(c_sweep)})"
            ),
        }
    )

    cand_bounces = int(cand.get("totalBounceAnomalies", 0))
    base_bounces = int(base.get("totalBounceAnomalies", 0))
    bounce_status = "PASS" if (cand_bounces == 0 and base_bounces == 0) else "WARN"
    checks.append(
        {
            "name": "bounceAnomalies",
            "status": bounce_status,
            "detail": f"baseline={base_bounces}, candidate={cand_bounces} bounce anomalies detected",
        }
    )

    return {
        "id": "03_orientation_and_keys",
        "status": _worst_status([c["status"] for c in checks]),
        "checks": checks,
    }


def _compare_resilience_and_reconnect(
    base: Optional[dict[str, Any]],
    cand: Optional[dict[str, Any]],
    tol: dict[str, Any],
) -> dict[str, Any]:
    if base is None or cand is None:
        return {
            "id": "04_resilience_and_reconnect",
            "status": "FAIL",
            "checks": [{"name": "vector_present", "status": "FAIL", "detail": "Missing vector in trace"}],
        }

    warn_ratio = float(tol.get("warnRatio", 0.75))
    checks: list[dict[str, Any]] = []

    b_mal = (base.get("malformedRecovery") or {}).get("ok") is True
    c_mal = (cand.get("malformedRecovery") or {}).get("ok") is True
    checks.append(
        {
            "name": "malformedJsonRecovery",
            "status": "PASS" if (b_mal and c_mal) else "FAIL",
            "detail": f"baseline={b_mal}, candidate={c_mal}",
        }
    )

    b_burst = base.get("burst") or {}
    c_burst = cand.get("burst") or {}
    max_dropped = int(tol.get("maxDroppedFrames", 0))
    c_dropped = int(c_burst.get("droppedFrames", 1))
    hash_parity = (
        b_burst.get("actualFinalHash") is not None
        and b_burst.get("actualFinalHash") == c_burst.get("actualFinalHash")
    )
    burst_ok = c_dropped <= max_dropped and hash_parity
    checks.append(
        {
            "name": "burstBackpressureAndFinalHash",
            "status": "PASS" if burst_ok else "FAIL",
            "detail": (
                f"droppedFrames={c_dropped} (max {max_dropped}), "
                f"finalHash baseline={b_burst.get('actualFinalHash')} vs candidate={c_burst.get('actualFinalHash')}"
            ),
        }
    )

    c_rec = cand.get("reconnect") or {}
    rec_ok = c_rec.get("ok") is True
    rec_ms = float(c_rec.get("reconnectMs", 999999.0))
    rec_limit = float(tol.get("reconnectMaxMs", 4000.0))
    if not rec_ok:
        rec_status = "FAIL"
    else:
        rec_status = _numeric_verdict(rec_ms, rec_limit, warn_ratio)
    checks.append(
        {
            "name": "reconnectLatency",
            "status": rec_status,
            "detail": f"candidate reconnectMs={rec_ms}ms (limit {rec_limit}ms, ok={rec_ok})",
        }
    )

    return {
        "id": "04_resilience_and_reconnect",
        "status": _worst_status([c["status"] for c in checks]),
        "checks": checks,
    }


def build_calibration_patch(
    baseline: dict[str, Any],
    candidate: dict[str, Any],
) -> dict[str, Any]:
    """Derive suggested emulator calibration values from candidate hardware timing."""
    b_vecs = _index_vectors(baseline)
    c_vecs = _index_vectors(candidate)

    b_rtt = (b_vecs.get("01_handshake_and_timing") or {}).get("rttStats") or {}
    c_rtt = (c_vecs.get("01_handshake_and_timing") or {}).get("rttStats") or {}

    base_p50 = float(b_rtt.get("p50Ms") or 0.0)
    cand_p50 = float(c_rtt.get("p50Ms") or 0.0)
    base_jitter = float(b_rtt.get("jitterMs") or 0.0)
    cand_jitter = float(c_rtt.get("jitterMs") or 0.0)

    # Half-RTT approximates one-way serial transport latency; clamp to non-negative
    suggested_latency_ms = round(max(0.0, (cand_p50 - base_p50) * 0.5), 3)
    suggested_jitter_ms = round(max(0.0, cand_jitter - base_jitter), 3)

    # Default debounce matches firmware keypad.Keys(interval=0.015); bump slightly if bounce seen
    c_keys = c_vecs.get("03_orientation_and_keys") or {}
    bounces = int(c_keys.get("totalBounceAnomalies", 0))
    suggested_debounce_s = 0.020 if bounces > 0 else 0.015

    return {
        "schemaVersion": CALIBRATION_SCHEMA_VERSION,
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "latency_ms": suggested_latency_ms,
        "jitter_ms": suggested_jitter_ms,
        "debounce_s": suggested_debounce_s,
        "provenance": {
            "baselineTarget": baseline.get("target", {}).get("kind"),
            "candidateTarget": candidate.get("target", {}).get("kind"),
            "candidateSynthetic": bool(candidate.get("target", {}).get("syntheticFixture", False)),
            "baselineRttP50Ms": base_p50,
            "candidateRttP50Ms": cand_p50,
            "baselineJitterMs": base_jitter,
            "candidateJitterMs": cand_jitter,
            "candidateBounceAnomalies": bounces,
            "usage": "Pass via `--calibration calibration_patch.json` to `keybowctl emu run` or `keybowctl diff record --target emu`.",
        },
    }


def compare_traces(
    baseline: dict[str, Any],
    candidate: dict[str, Any],
    tolerances: Optional[dict[str, Any]] = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Compare two validated traces and return ``(report_dict, calibration_patch_dict)``."""
    tol = tolerances if tolerances is not None else load_tolerances()
    b_vecs = _index_vectors(baseline)
    c_vecs = _index_vectors(candidate)

    vector_reports = [
        _compare_handshake(
            b_vecs.get("01_handshake_and_timing"),
            c_vecs.get("01_handshake_and_timing"),
            tol,
        ),
        _compare_led_readback(
            b_vecs.get("02_led_protocol_and_readback"),
            c_vecs.get("02_led_protocol_and_readback"),
            tol,
        ),
        _compare_orientation_and_keys(
            b_vecs.get("03_orientation_and_keys"),
            c_vecs.get("03_orientation_and_keys"),
            tol,
        ),
        _compare_resilience_and_reconnect(
            b_vecs.get("04_resilience_and_reconnect"),
            c_vecs.get("04_resilience_and_reconnect"),
            tol,
        ),
    ]

    overall_status = _worst_status([v["status"] for v in vector_reports])
    calibration = build_calibration_patch(baseline, candidate)

    b_layers = baseline.get("verificationLayers", {})
    c_layers = candidate.get("verificationLayers", {})
    optical_audit = {
        "baseline": b_layers,
        "candidate": c_layers,
        "opticalParityVerified": (
            b_layers.get("observedOpticalBehavior", {}).get("opticalVerified") is True
            and c_layers.get("observedOpticalBehavior", {}).get("opticalVerified") is True
        ),
        "notice": (
            "PASS on protocol/diag checks verifies serial ACK and MCU RGB buffer parity ONLY. "
            "Physical LED optical behavior remains unmeasured unless explicitly recorded."
        ),
    }

    report = {
        "schemaVersion": REPORT_SCHEMA_VERSION,
        "reportFormat": REPORT_FORMAT,
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "overallStatus": overall_status,
        "baseline": {
            "recordedAt": baseline.get("recordedAt"),
            "target": baseline.get("target"),
        },
        "candidate": {
            "recordedAt": candidate.get("recordedAt"),
            "target": candidate.get("target"),
        },
        "tolerances": tol,
        "verificationLayersAudit": optical_audit,
        "vectors": vector_reports,
        "calibrationPatch": calibration,
    }
    return report, calibration


def render_markdown_report(report: dict[str, Any]) -> str:
    """Render a concise, optically-honest human Markdown diff report."""
    lines: list[str] = []
    overall = report["overallStatus"]
    lines.append(f"# Keybow 2040 Differential Comparison Report — **{overall}**")
    lines.append("")
    b_t = report["baseline"]["target"]
    c_t = report["candidate"]["target"]
    lines.append(f"- **Generated:** `{report['generatedAt']}`")
    lines.append(
        f"- **Baseline:** `{b_t.get('kind')}` (simulated=`{b_t.get('isSimulated')}`, recorded=`{report['baseline'].get('recordedAt')}`)"
    )
    lines.append(
        f"- **Candidate:** `{c_t.get('kind')}` (simulated=`{c_t.get('isSimulated')}`, recorded=`{report['candidate'].get('recordedAt')}`)"
    )
    if c_t.get("syntheticFixture"):
        lines.append(
            "- **Fixture Notice:** Candidate trace is a **synthetic CI fixture** — NOT captured from physical USB hardware."
        )
    lines.append("")

    audit = report["verificationLayersAudit"]
    lines.append("## Verification Layers & Optical Honesty Audit")
    lines.append("")
    lines.append(f"> {audit['notice']}")
    lines.append("")
    lines.append("| Verification Layer | Baseline | Candidate |")
    lines.append("| :--- | :--- | :--- |")
    for layer_key, label in (
        ("commandAck", "1. Serial Command ACK"),
        ("mcuStateReadback", "2. MCU State Readback (`diag`)"),
        ("emulatorRegisterDecode", "3. Emulator IS31FL3731 Register Decode"),
        ("observedOpticalBehavior", "4. Observed Optical Behavior"),
    ):
        b_st = audit["baseline"].get(layer_key, {}).get("status", "unknown")
        c_st = audit["candidate"].get(layer_key, {}).get("status", "unknown")
        if layer_key == "observedOpticalBehavior":
            b_v = audit["baseline"].get(layer_key, {}).get("opticalVerified", False)
            c_v = audit["candidate"].get(layer_key, {}).get("opticalVerified", False)
            b_cell = f"`{b_st}` (opticalVerified=`{b_v}`)"
            c_cell = f"`{c_st}` (opticalVerified=`{c_v}`)"
        else:
            b_cell = f"`{b_st}`"
            c_cell = f"`{c_st}`"
        lines.append(f"| {label} | {b_cell} | {c_cell} |")
    lines.append("")

    lines.append("## Vector Results")
    lines.append("")
    lines.append("| Vector | Status | Summary |")
    lines.append("| :--- | :---: | :--- |")
    for vec in report["vectors"]:
        summary = "; ".join(f"{c['name']}={c['status']}" for c in vec.get("checks", []))
        lines.append(f"| `{vec['id']}` | **{vec['status']}** | {summary} |")
    lines.append("")

    for vec in report["vectors"]:
        lines.append(f"### `{vec['id']}` ({vec['status']})")
        lines.append("")
        for chk in vec.get("checks", []):
            lines.append(f"- **{chk['name']}** (`{chk['status']}`): {chk['detail']}")
        lines.append("")

    cal = report["calibrationPatch"]
    lines.append("## Suggested Emulator Calibration Patch")
    lines.append("")
    lines.append("```json")
    lines.append(
        json.dumps(
            {
                "schemaVersion": cal["schemaVersion"],
                "latency_ms": cal["latency_ms"],
                "jitter_ms": cal["jitter_ms"],
                "debounce_s": cal["debounce_s"],
            },
            indent=2,
        )
    )
    lines.append("```")
    lines.append("")
    return "\n".join(lines)


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Compare baseline vs candidate Keybow 2040 differential traces."
    )
    parser.add_argument("baseline", type=Path, help="Baseline trace JSON (e.g. emu.trace.json)")
    parser.add_argument("candidate", type=Path, help="Candidate trace JSON (e.g. real.trace.json)")
    parser.add_argument(
        "--tolerances",
        type=Path,
        default=DEFAULT_TOLERANCES_PATH,
        help=f"Tolerances JSON file (default: {DEFAULT_TOLERANCES_PATH})",
    )
    parser.add_argument(
        "--out-json",
        type=Path,
        default=None,
        help="Optional path to write structured diff_report.json",
    )
    parser.add_argument(
        "--out-md",
        type=Path,
        default=None,
        help="Optional path to write human-readable diff_report.md",
    )
    parser.add_argument(
        "--out-calibration",
        type=Path,
        default=None,
        help="Optional path to write calibration_patch.json",
    )
    parser.add_argument(
        "--strict-warn",
        action="store_true",
        help="Return exit code 1 if overall status is WARN as well as FAIL",
    )
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    baseline = import_trace(args.baseline)
    candidate = import_trace(args.candidate)
    tolerances = load_tolerances(args.tolerances)

    report, calibration = compare_traces(baseline, candidate, tolerances)
    md_text = render_markdown_report(report)

    if args.out_json is not None:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    if args.out_md is not None:
        args.out_md.parent.mkdir(parents=True, exist_ok=True)
        args.out_md.write_text(md_text, encoding="utf-8")
    if args.out_calibration is not None:
        args.out_calibration.parent.mkdir(parents=True, exist_ok=True)
        args.out_calibration.write_text(json.dumps(calibration, indent=2) + "\n", encoding="utf-8")

    print(md_text)
    if report["overallStatus"] == "FAIL":
        return 1
    if args.strict_warn and report["overallStatus"] == "WARN":
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
