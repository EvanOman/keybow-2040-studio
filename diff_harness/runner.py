"""Deterministic differential test runner for Keybow 2040 emulator vs physical hardware.

Executes the exact same JSON test vector suite from ``diff_harness/vectors/``
against either:
  - ``--target emu``: local CircuitPython Keybow 2040 emulator on a POSIX PTY
  - ``--target serial --port <dev>``: physical Keybow 2040 over USB-CDC serial
    (macOS ``/dev/cu.usbmodem*`` or Linux ``/dev/ttyACM*``) using stdlib ``termios``.
"""

from __future__ import annotations

import argparse
import datetime
import errno
import json
import math
import os
import platform
import select
import statistics
import sys
import termios
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional, Protocol

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from bridge.keybow_bridge import (  # noqa: E402
    EmulatorSubprocessManager,
    _configure_raw_serial,
    discover_candidate_ports,
)
from diff_harness.schema import (  # noqa: E402
    DEFAULT_VECTORS_DIR,
    TRACE_FORMAT,
    TRACE_SCHEMA_VERSION,
    VALID_OPTICAL_STATUSES,
    export_trace,
    fnv1a_32_hex,
    hw_index_to_ui_index,
    make_verification_layers,
    rgb_list_to_scaled_bytes,
    rotation_for_top_left_hw_key,
    ui_index_to_hw_index,
)


def compute_latency_stats(samples_ms: list[float]) -> dict[str, Any]:
    """Compute summary latency and consecutive-sample jitter statistics (ms)."""
    if not samples_ms:
        return {
            "count": 0,
            "minMs": None,
            "meanMs": None,
            "p50Ms": None,
            "p95Ms": None,
            "maxMs": None,
            "jitterMs": None,
            "stdevMs": None,
        }
    ordered = sorted(samples_ms)
    n = len(ordered)
    p50 = ordered[int(0.50 * (n - 1))]
    p95_idx = min(n - 1, math.ceil(0.95 * n) - 1)
    p95 = ordered[max(0, p95_idx)]
    diffs = [abs(samples_ms[i] - samples_ms[i - 1]) for i in range(1, len(samples_ms))]
    jitter = statistics.fmean(diffs) if diffs else 0.0
    stdev = statistics.pstdev(samples_ms) if n > 1 else 0.0
    return {
        "count": n,
        "minMs": round(ordered[0], 3),
        "meanMs": round(statistics.fmean(samples_ms), 3),
        "p50Ms": round(p50, 3),
        "p95Ms": round(p95, 3),
        "maxMs": round(ordered[-1], 3),
        "jitterMs": round(jitter, 3),
        "stdevMs": round(stdev, 3),
    }


class SerialNDJSONClient:
    """Zero-dependency POSIX serial/PTY client speaking Keybow NDJSON v1."""

    def __init__(self, port_path: str, baud: int = 115200):
        self.port_path = port_path
        self.baud = baud
        self._fd: Optional[int] = None
        self._rx_buf = bytearray()
        self.corrupt_rx_lines: int = 0

    def open(self) -> None:
        if self._fd is not None:
            return
        fd = os.open(self.port_path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        try:
            _configure_raw_serial(fd, self.baud)
        except Exception:
            os.close(fd)
            raise
        self._fd = fd
        self._rx_buf.clear()

    def close(self) -> None:
        if self._fd is not None:
            try:
                os.close(self._fd)
            except OSError:
                pass
            self._fd = None
        self._rx_buf.clear()

    def reopen(self, pause_s: float = 0.12) -> None:
        self.close()
        if pause_s > 0:
            time.sleep(pause_s)
        self.open()

    def drain(self, duration_s: float = 0.04) -> None:
        if self._fd is None:
            return
        deadline = time.monotonic() + duration_s
        while time.monotonic() < deadline:
            rlist, _, _ = select.select([self._fd], [], [], 0.01)
            if not rlist:
                break
            try:
                chunk = os.read(self._fd, 4096)
                if not chunk:
                    break
            except OSError as exc:
                if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                    break
                break
        self._rx_buf.clear()

    def send_raw_line(self, line: str) -> None:
        if self._fd is None:
            raise RuntimeError("Serial port is not open")
        payload = (line.rstrip("\r\n") + "\n").encode("utf-8")
        view = memoryview(payload)
        written = 0
        while written < len(payload):
            try:
                n = os.write(self._fd, view[written:])
            except OSError as exc:
                if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                    select.select([], [self._fd], [], 0.1)
                    continue
                raise
            if n <= 0:
                raise OSError("Short write to serial port")
            written += n

    def send_json(self, obj: dict[str, Any]) -> None:
        self.send_raw_line(json.dumps(obj, separators=(",", ":")))

    def _pop_buffered_message(self) -> Optional[dict[str, Any]]:
        while b"\n" in self._rx_buf:
            nl = self._rx_buf.index(b"\n")
            raw = bytes(self._rx_buf[:nl]).strip()
            del self._rx_buf[: nl + 1]
            if not raw:
                continue
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self.corrupt_rx_lines += 1
                continue
            if isinstance(parsed, dict) and isinstance(parsed.get("t"), str):
                return parsed
            self.corrupt_rx_lines += 1
        return None

    def read_message(self, timeout_s: float = 1.5) -> Optional[tuple[dict[str, Any], float]]:
        msg = self._pop_buffered_message()
        if msg is not None:
            return msg, time.perf_counter()
        if self._fd is None:
            return None

        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            remaining = max(0.005, min(0.05, deadline - time.monotonic()))
            rlist, _, _ = select.select([self._fd], [], [], remaining)
            if not rlist:
                continue
            try:
                chunk = os.read(self._fd, 4096)
            except OSError as exc:
                if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                    continue
                return None
            if not chunk:
                return None
            recv_ts = time.perf_counter()
            self._rx_buf.extend(chunk)
            msg = self._pop_buffered_message()
            if msg is not None:
                return msg, recv_ts
        return None

    def wait_for(
        self,
        predicate: Callable[[dict[str, Any]], bool],
        timeout_s: float = 2.0,
    ) -> tuple[Optional[dict[str, Any]], list[dict[str, Any]], float]:
        deadline = time.monotonic() + timeout_s
        seen: list[dict[str, Any]] = []
        while time.monotonic() < deadline:
            remaining = max(0.01, deadline - time.monotonic())
            res = self.read_message(timeout_s=remaining)
            if res is None:
                break
            msg, recv_ts = res
            seen.append(msg)
            if predicate(msg):
                return msg, seen, recv_ts
        return None, seen, time.perf_counter()


class HarnessBackend(Protocol):
    """Abstract target backend for the differential harness."""

    target_kind: str
    is_simulated: bool
    label: str
    can_inject_keys: bool

    def start(self) -> str: ...
    def stop(self) -> None: ...
    def inject_key(self, hw_index: int, pressed: bool) -> None: ...
    def get_emulator_snapshot(self) -> Optional[dict[str, Any]]: ...
    def target_metadata(self) -> dict[str, Any]: ...


class SerialHardwareBackend:
    """Backend attaching to a physical Keybow 2040 USB-CDC serial port."""

    target_kind = "serial"
    is_simulated = False
    can_inject_keys = False

    def __init__(self, port: Optional[str] = None):
        self.requested_port = port
        self.resolved_port: Optional[str] = None
        self.label = port or "auto-detect"

    def start(self) -> str:
        candidates = discover_candidate_ports(self.requested_port)
        if not candidates:
            hint = (
                f"Serial port not found: {self.requested_port}"
                if self.requested_port
                else "No Keybow 2040 USB-CDC serial port detected (/dev/cu.usbmodem* or /dev/ttyACM*)"
            )
            raise RuntimeError(hint)

        # Probe candidates with hello if auto-detecting multiple ports
        for cand in candidates:
            client = SerialNDJSONClient(cand)
            try:
                client.open()
                client.drain(0.05)
                client.send_json({"t": "hello", "v": 1})
                hello, _, _ = client.wait_for(lambda m: m.get("t") == "hello", timeout_s=1.2)
                if hello is not None:
                    self.resolved_port = cand
                    self.label = cand
                    return cand
            except OSError:
                continue
            finally:
                client.close()

        # If explicit port was given, still return it so vector 01 records the failure clearly
        if self.requested_port and os.path.exists(self.requested_port):
            self.resolved_port = self.requested_port
            self.label = self.requested_port
            return self.requested_port
        raise RuntimeError(f"No Keybow 2040 responded to hello on candidate ports: {candidates}")

    def stop(self) -> None:
        return None

    def inject_key(self, hw_index: int, pressed: bool) -> None:
        raise NotImplementedError("Physical serial backend requires physical key presses")

    def get_emulator_snapshot(self) -> Optional[dict[str, Any]]:
        return None

    def target_metadata(self) -> dict[str, Any]:
        return {
            "kind": self.target_kind,
            "isSimulated": False,
            "port": self.resolved_port or self.requested_port,
            "platform": platform.platform(),
            "python": platform.python_version(),
        }


class InjectedPTYBackend:
    """Backend wrapping an already-running PTY endpoint (ideal for tests and custom harnesses)."""

    def __init__(
        self,
        port_path: str,
        *,
        target_kind: str = "emu",
        is_simulated: bool = True,
        label: str = "injected-pty",
        key_injector: Optional[Callable[[int, bool], None]] = None,
        register_snapshot_fn: Optional[Callable[[], Optional[dict[str, Any]]]] = None,
        extra_metadata: Optional[dict[str, Any]] = None,
    ):
        self.port_path = port_path
        self.target_kind = target_kind
        self.is_simulated = is_simulated
        self.label = label
        self._key_injector = key_injector
        self._register_snapshot_fn = register_snapshot_fn
        self._extra_metadata = dict(extra_metadata or {})
        self.can_inject_keys = key_injector is not None

    def start(self) -> str:
        return self.port_path

    def stop(self) -> None:
        return None

    def inject_key(self, hw_index: int, pressed: bool) -> None:
        if self._key_injector is None:
            raise NotImplementedError("No key_injector registered on InjectedPTYBackend")
        self._key_injector(hw_index, pressed)

    def get_emulator_snapshot(self) -> Optional[dict[str, Any]]:
        if self._register_snapshot_fn is None:
            return None
        return self._register_snapshot_fn()

    def target_metadata(self) -> dict[str, Any]:
        meta = {
            "kind": self.target_kind,
            "isSimulated": self.is_simulated,
            "port": self.port_path,
            "label": self.label,
            "platform": platform.platform(),
            "python": platform.python_version(),
        }
        meta.update(self._extra_metadata)
        return meta


class EmulatorInProcBackend:
    """Runs real firmware inside ``emulator.keybow_emu.machine.Keybow2040Machine`` over a PTY."""

    target_kind = "emu"
    is_simulated = True
    can_inject_keys = True

    def __init__(
        self,
        script_path: Path,
        boot_path: Optional[Path] = None,
        calibration: Optional[dict[str, Any]] = None,
    ):
        self.script_path = Path(script_path)
        self.boot_path = Path(boot_path) if boot_path is not None else None
        self.calibration = calibration
        self.label = f"keybow_emu(inproc):{self.script_path.name}"
        self._machine: Any = None
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._boot_result: Optional[dict[str, Any]] = None

    def start(self) -> str:
        from emulator.keybow_emu.machine import Keybow2040Machine  # type: ignore[import-not-found]

        self._machine = Keybow2040Machine(
            realtime=False,
            pty_enabled=True,
            calibration=self.calibration,
        )
        if self.boot_path is not None and self.boot_path.is_file():
            self._boot_result = self._machine.load_and_run_boot(self.boot_path)
        self._machine.start_script(self.script_path)

        pty_path = getattr(self._machine, "pty_slave_path", None)
        if not pty_path:
            self.stop()
            raise RuntimeError("Keybow2040Machine did not expose pty_slave_path")

        self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._step_loop, name="diff-emu-stepper", daemon=True
        )
        self._thread.start()
        return str(pty_path)

    def _step_loop(self) -> None:
        while not self._stop_event.is_set():
            with self._lock:
                if self._machine is not None:
                    try:
                        self._machine.step_ms(5.0)
                    except Exception:
                        break
            time.sleep(0.005)

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None
        with self._lock:
            if self._machine is not None:
                try:
                    self._machine.stop()
                except Exception:
                    pass
                self._machine = None

    def inject_key(self, hw_index: int, pressed: bool) -> None:
        with self._lock:
            if self._machine is None:
                raise RuntimeError("Emulator is not running")
            self._machine.set_key(hw_index, pressed)
            # Advance past debounce interval deterministically so keypad.Keys emits event
            self._machine.step_ms(20.0)

    def get_emulator_snapshot(self) -> Optional[dict[str, Any]]:
        with self._lock:
            if self._machine is None:
                return None
            snap = self._machine.get_state_snapshot()
            leds = self._machine.get_leds_hw()
            return {
                "ledsHw": [list(rgb) for rgb in leds],
                "decodedFrameHash": fnv1a_32_hex(rgb_list_to_scaled_bytes(leds, 100)),
                "is31Registers": snap.get("is31_registers"),
                "i2cTxCount": snap.get("i2c_tx_count"),
            }

    def target_metadata(self) -> dict[str, Any]:
        return {
            "kind": self.target_kind,
            "isSimulated": True,
            "mode": "inproc-keybow-emu",
            "script": str(self.script_path),
            "boot": str(self.boot_path) if self.boot_path else None,
            "bootState": self._boot_result,
            "calibrationApplied": bool(self.calibration),
            "platform": platform.platform(),
            "python": platform.python_version(),
        }


class EmulatorSubprocessBackend:
    """Spawns ``python3 -m emulator.keybow_emu run ... --pty`` and attaches to emitted PTY."""

    target_kind = "emu"
    is_simulated = True
    can_inject_keys = False

    def __init__(
        self,
        script_path: Path,
        boot_path: Optional[Path] = None,
        calibration_path: Optional[Path] = None,
        command: Optional[list[str]] = None,
    ):
        self.script_path = Path(script_path)
        self.boot_path = Path(boot_path) if boot_path is not None else None
        self.calibration_path = Path(calibration_path) if calibration_path is not None else None
        self.label = f"keybow_emu(subprocess):{self.script_path.name}"
        self._mgr = EmulatorSubprocessManager(
            script_path=self.script_path,
            boot_path=self.boot_path,
            calibration_path=self.calibration_path,
            command=command,
        )

    def start(self) -> str:
        return self._mgr.start()

    def stop(self) -> None:
        self._mgr.stop()

    def inject_key(self, hw_index: int, pressed: bool) -> None:
        raise NotImplementedError("Subprocess emulator backend does not support live key injection")

    def get_emulator_snapshot(self) -> Optional[dict[str, Any]]:
        return None

    def target_metadata(self) -> dict[str, Any]:
        return {
            "kind": self.target_kind,
            "isSimulated": True,
            "mode": "subprocess-keybow-emu",
            "port": self._mgr.pty_path,
            "script": str(self.script_path),
            "boot": str(self.boot_path) if self.boot_path else None,
            "calibrationPath": str(self.calibration_path) if self.calibration_path else None,
            "platform": platform.platform(),
            "python": platform.python_version(),
        }


def load_vectors(vectors_dir: Path = DEFAULT_VECTORS_DIR) -> list[dict[str, Any]]:
    """Load all ``*.json`` vector definitions in sorted filename order."""
    paths = sorted(vectors_dir.glob("*.json"))
    if not paths:
        raise FileNotFoundError(f"No vector JSON files found in {vectors_dir}")
    vectors: list[dict[str, Any]] = []
    for path in paths:
        obj = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(obj, dict) or not isinstance(obj.get("id"), str):
            raise ValueError(f"Invalid vector definition: {path}")
        obj["_sourceFile"] = path.name
        vectors.append(obj)
    return vectors


def _run_handshake_and_timing(
    client: SerialNDJSONClient,
    vec: dict[str, Any],
) -> dict[str, Any]:
    client.drain(0.05)
    t0 = time.perf_counter()
    client.send_json({"t": "hello", "v": 1})
    hello, _, t1 = client.wait_for(lambda m: m.get("t") == "hello", timeout_s=2.0)
    hello_rtt_ms = round((t1 - t0) * 1000.0, 3)

    expected = vec.get("expectedHello", {})
    hello_errors: list[str] = []
    if hello is None:
        hello_errors.append("Timed out waiting for hello reply")
    else:
        if hello.get("v") != expected.get("v", 1):
            hello_errors.append(f"Protocol version mismatch: got {hello.get('v')}")
        if hello.get("board") != expected.get("board", "keybow2040"):
            hello_errors.append(f"Board mismatch: got {hello.get('board')}")
        if hello.get("keys") != expected.get("keys", 16):
            hello_errors.append(f"Key count mismatch: got {hello.get('keys')}")
        caps = set(hello.get("caps") or [])
        for req_cap in expected.get("requiredCaps", []):
            if req_cap not in caps:
                hello_errors.append(f"Missing required capability: {req_cap}")

    ping_count = int(vec.get("pingCount", 20))
    start_id = int(vec.get("pingStartId", 100))
    interval_s = float(vec.get("pingIntervalMs", 10)) / 1000.0

    rtts_ms: list[float] = []
    device_ms_samples: list[int] = []
    missed_pings = 0
    for i in range(ping_count):
        pid = start_id + i
        send_ts = time.perf_counter()
        client.send_json({"t": "ping", "id": pid})
        pong, _, recv_ts = client.wait_for(
            lambda m, expected_id=pid: m.get("t") == "pong" and m.get("id") == expected_id,
            timeout_s=1.5,
        )
        if pong is None:
            missed_pings += 1
        else:
            rtts_ms.append((recv_ts - send_ts) * 1000.0)
            if isinstance(pong.get("ms"), int):
                device_ms_samples.append(pong["ms"])
        if interval_s > 0 and i + 1 < ping_count:
            time.sleep(interval_s)

    stats = compute_latency_stats(rtts_ms)
    passed = (not hello_errors) and missed_pings == 0 and len(rtts_ms) == ping_count
    return {
        "id": vec["id"],
        "kind": vec["kind"],
        "status": "pass" if passed else "fail",
        "hello": hello,
        "helloRttMs": hello_rtt_ms,
        "helloErrors": hello_errors,
        "pingCount": ping_count,
        "missedPings": missed_pings,
        "rttStats": stats,
        "rttSamplesMs": [round(x, 3) for x in rtts_ms],
        "deviceMsMonotonic": all(
            device_ms_samples[i] >= device_ms_samples[i - 1]
            for i in range(1, len(device_ms_samples))
        )
        if len(device_ms_samples) >= 2
        else True,
    }


def _run_led_protocol_and_readback(
    client: SerialNDJSONClient,
    vec: dict[str, Any],
    backend: HarnessBackend,
) -> dict[str, Any]:
    checkpoints_out: list[dict[str, Any]] = []
    all_passed = True
    diag_supported = False
    emu_decode_verified = False

    for cp in vec.get("checkpoints", []):
        cp_name = cp["name"]
        for cmd in cp.get("commands", []):
            client.send_json(cmd)
        # Allow MCU/emulator to process command batch before diagnostic query
        time.sleep(0.025)
        client.send_json({"t": "diag"})
        reply, _, _ = client.wait_for(
            lambda m: m.get("t") in ("diag", "err"),
            timeout_s=1.5,
        )

        expect = cp.get("expectDiag", {})
        cp_errors: list[str] = []
        diag_obj: Optional[dict[str, Any]] = None
        if reply is None:
            cp_errors.append("Timed out waiting for diag response")
        elif reply.get("t") == "err":
            cp_errors.append(f"Device returned error for diag: {reply.get('msg')}")
        else:
            diag_supported = True
            diag_obj = reply
            if diag_obj.get("opticalVerified") is not False:
                cp_errors.append("diag.opticalVerified must be explicitly false")
            if "frameHash" in expect and diag_obj.get("frameHash") != expect["frameHash"]:
                cp_errors.append(
                    f"frameHash mismatch: expected {expect['frameHash']}, got {diag_obj.get('frameHash')}"
                )
            if "bright" in expect and diag_obj.get("bright") != expect["bright"]:
                cp_errors.append(
                    f"bright mismatch: expected {expect['bright']}, got {diag_obj.get('bright')}"
                )
            if "idle" in expect and diag_obj.get("idle") != expect["idle"]:
                cp_errors.append(
                    f"idle mismatch: expected {expect['idle']}, got {diag_obj.get('idle')}"
                )

        emu_snap = backend.get_emulator_snapshot()
        emu_hash_match: Optional[bool] = None
        if emu_snap is not None and "frameHash" in expect:
            emu_hash_match = emu_snap.get("decodedFrameHash") == expect["frameHash"]
            if emu_hash_match:
                emu_decode_verified = True
            else:
                cp_errors.append(
                    "Emulator IS31FL3731 decoded frameHash mismatch: "
                    f"expected {expect['frameHash']}, got {emu_snap.get('decodedFrameHash')}"
                )

        if cp_errors:
            all_passed = False

        checkpoints_out.append(
            {
                "name": cp_name,
                "status": "pass" if not cp_errors else "fail",
                "expected": expect,
                "diag": diag_obj,
                "emulatorDecode": {
                    "decodedFrameHash": emu_snap.get("decodedFrameHash"),
                    "matchesExpected": emu_hash_match,
                    "is31Registers": emu_snap.get("is31Registers"),
                }
                if emu_snap is not None
                else None,
                "errors": cp_errors,
            }
        )

    return {
        "id": vec["id"],
        "kind": vec["kind"],
        "status": "pass" if all_passed else "fail",
        "diagSupported": diag_supported,
        "emulatorDecodeVerified": emu_decode_verified,
        "opticalNote": vec.get(
            "opticalNote",
            "diag verifies MCU buffer state only; observed optical output is tracked separately.",
        ),
        "checkpoints": checkpoints_out,
    }


def _verify_bijective_rotations() -> bool:
    for rot in (0, 90, 180, 270):
        seen_ui = set()
        for hw in range(16):
            ui = hw_index_to_ui_index(hw, rot)
            if ui_index_to_hw_index(ui, rot) != hw:
                return False
            seen_ui.add(ui)
        if len(seen_ui) != 16:
            return False
    return True


def _capture_single_key_cycle(
    client: SerialNDJSONClient,
    expected_hw: int,
    *,
    backend: HarnessBackend,
    interactive: bool,
    prompt_label: str,
    hold_ms: int,
    bounce_window_ms: int,
    timeout_s: float,
) -> dict[str, Any]:
    client.drain(0.02)
    events: list[dict[str, Any]] = []
    if backend.can_inject_keys:
        backend.inject_key(expected_hw, True)
        ev_down, _, ts_down = client.wait_for(
            lambda m: m.get("t") == "key" and m.get("down") == 1,
            timeout_s=1.5,
        )
        if ev_down is not None:
            events.append({**ev_down, "hostMs": round(ts_down * 1000.0, 3)})
        time.sleep(max(0.02, hold_ms / 1000.0))
        backend.inject_key(expected_hw, False)
        ev_up, _, ts_up = client.wait_for(
            lambda m: m.get("t") == "key" and m.get("down") == 0,
            timeout_s=1.5,
        )
        if ev_up is not None:
            events.append({**ev_up, "hostMs": round(ts_up * 1000.0, 3)})
    elif interactive:
        print(f"[Keybow Diff] Press and release {prompt_label}...", flush=True)
        deadline = time.monotonic() + timeout_s
        got_down = False
        got_up = False
        while time.monotonic() < deadline and not (got_down and got_up):
            res = client.read_message(timeout_s=min(0.5, max(0.05, deadline - time.monotonic())))
            if res is None:
                continue
            msg, recv_ts = res
            if msg.get("t") != "key":
                continue
            events.append({**msg, "hostMs": round(recv_ts * 1000.0, 3)})
            if msg.get("down") == 1:
                got_down = True
            elif msg.get("down") == 0 and got_down:
                got_up = True

    # Brief settle window to catch bounce anomalies
    settle_deadline = time.monotonic() + (bounce_window_ms / 1000.0) + 0.015
    while time.monotonic() < settle_deadline:
        res = client.read_message(timeout_s=0.01)
        if res is None:
            continue
        msg, recv_ts = res
        if msg.get("t") == "key":
            events.append({**msg, "hostMs": round(recv_ts * 1000.0, 3)})

    bounce_anomalies = 0
    for i in range(1, len(events)):
        prev_ev = events[i - 1]
        cur_ev = events[i]
        if cur_ev.get("k") == prev_ev.get("k"):
            dt = cur_ev["hostMs"] - prev_ev["hostMs"]
            if cur_ev.get("down") == prev_ev.get("down") or dt < bounce_window_ms:
                bounce_anomalies += 1

    observed_hw = events[0].get("k") if events else None
    edge_order_ok = (
        len(events) >= 2
        and events[0].get("down") == 1
        and events[1].get("down") == 0
        and events[0].get("k") == expected_hw
        and events[1].get("k") == expected_hw
    )
    return {
        "expectedHwIndex": expected_hw,
        "observedHwIndex": observed_hw,
        "edgeOrderOk": edge_order_ok,
        "bounceAnomalies": bounce_anomalies,
        "eventCount": len(events),
        "events": events,
    }


def _run_orientation_and_keys(
    client: SerialNDJSONClient,
    vec: dict[str, Any],
    backend: HarnessBackend,
    interactive: bool,
) -> dict[str, Any]:
    bijective_ok = _verify_bijective_rotations()

    if not backend.can_inject_keys and not interactive:
        return {
            "id": vec["id"],
            "kind": vec["kind"],
            "status": "skipped_non_interactive",
            "bijectiveRotationMathOk": bijective_ok,
            "note": (
                "Target cannot inject keys programmatically and --interactive was not passed. "
                "Re-run with --interactive to verify physical switches."
            ),
            "cornerResults": [],
            "sweepResults": [],
            "totalBounceAnomalies": 0,
        }

    hold_ms = int(vec.get("holdMs", 35))
    bounce_window_ms = int(vec.get("bounceWindowMs", 20))
    timeout_s = float(vec.get("interactiveTimeoutS", 20.0))

    corner_results: list[dict[str, Any]] = []
    for corner in vec.get("cornerChecks", []):
        hw_idx = int(corner["hwIndex"])
        expected_rot = int(corner["expectedTopLeftRotation"])
        cycle = _capture_single_key_cycle(
            client,
            hw_idx,
            backend=backend,
            interactive=interactive,
            prompt_label=corner.get("label", f"SW{hw_idx}"),
            hold_ms=hold_ms,
            bounce_window_ms=bounce_window_ms,
            timeout_s=timeout_s,
        )
        detected_rot = (
            rotation_for_top_left_hw_key(cycle["observedHwIndex"])
            if isinstance(cycle["observedHwIndex"], int)
            else None
        )
        cycle["expectedTopLeftRotation"] = expected_rot
        cycle["detectedTopLeftRotation"] = detected_rot
        cycle["rotationMatch"] = detected_rot == expected_rot
        corner_results.append(cycle)

    sweep_results: list[dict[str, Any]] = []
    for hw_idx in vec.get("sweepOrder", list(range(16))):
        k = int(hw_idx)
        ui0 = hw_index_to_ui_index(k, 0)
        cycle = _capture_single_key_cycle(
            client,
            k,
            backend=backend,
            interactive=interactive,
            prompt_label=f"SW{k} (UI row {ui0 // 4}, col {ui0 % 4} at 0 deg)",
            hold_ms=hold_ms,
            bounce_window_ms=bounce_window_ms,
            timeout_s=timeout_s,
        )
        cycle["uiIndexRot0"] = ui0
        sweep_results.append(cycle)

    total_bounces = sum(c["bounceAnomalies"] for c in corner_results) + sum(
        s["bounceAnomalies"] for s in sweep_results
    )
    corners_ok = all(c["edgeOrderOk"] and c["rotationMatch"] for c in corner_results)
    sweep_ok = all(s["edgeOrderOk"] for s in sweep_results)
    passed = bijective_ok and corners_ok and sweep_ok and total_bounces == 0
    return {
        "id": vec["id"],
        "kind": vec["kind"],
        "status": "pass" if passed else "fail",
        "bijectiveRotationMathOk": bijective_ok,
        "cornersOk": corners_ok,
        "sweepOk": sweep_ok,
        "totalBounceAnomalies": total_bounces,
        "cornerResults": corner_results,
        "sweepResults": sweep_results,
    }


def _run_resilience_and_reconnect(
    client: SerialNDJSONClient,
    vec: dict[str, Any],
) -> dict[str, Any]:
    # 1. Malformed JSON recovery
    client.drain(0.03)
    malformed = str(vec.get("malformedLine", "{{{CORRUPT_DIFF_HARNESS_FRAME"))
    client.send_raw_line(malformed)
    err_reply, _, _ = client.wait_for(lambda m: m.get("t") == "err", timeout_s=1.5)
    recovery_ping_id = int(vec.get("recoveryPingId", 9001))
    client.send_json({"t": "ping", "id": recovery_ping_id})
    pong_recovery, _, _ = client.wait_for(
        lambda m: m.get("t") == "pong" and m.get("id") == recovery_ping_id,
        timeout_s=1.5,
    )
    malformed_recovered = (err_reply is not None) and (pong_recovery is not None)

    # 2. 30-frame burst backpressure
    burst_count = int(vec.get("burstFrameCount", 30))
    client.send_json({"t": "bright", "v": 100})
    burst_start = time.perf_counter()
    last_leds: list[tuple[int, int, int]] = [(0, 0, 0)] * 16
    for i in range(burst_count):
        leds = [
            ((i * 7 + k * 13) % 256, (i * 11 + k * 17) % 256, (i * 19 + k * 5) % 256)
            for k in range(16)
        ]
        last_leds = leds
        hex_str = "".join(f"{r:02X}{g:02X}{b:02X}" for r, g, b in leds)
        client.send_json({"t": "frame", "hex": hex_str})
    burst_send_ms = round((time.perf_counter() - burst_start) * 1000.0, 3)

    expected_final_hash = vec.get("expectedBurstFinalHash") or fnv1a_32_hex(
        rgb_list_to_scaled_bytes(last_leds, 100)
    )
    time.sleep(0.05)
    client.send_json({"t": "diag"})
    burst_diag, _, _ = client.wait_for(lambda m: m.get("t") == "diag", timeout_s=2.0)
    burst_ping_id = int(vec.get("burstPingId", 9002))
    client.send_json({"t": "ping", "id": burst_ping_id})
    burst_pong, _, _ = client.wait_for(
        lambda m: m.get("t") == "pong" and m.get("id") == burst_ping_id,
        timeout_s=2.0,
    )
    actual_final_hash = burst_diag.get("frameHash") if isinstance(burst_diag, dict) else None
    dropped_frames = 0 if (actual_final_hash == expected_final_hash and burst_pong is not None) else 1

    # 3. Reconnect recovery latency
    pause_s = float(vec.get("reconnectPauseMs", 120)) / 1000.0
    reconnect_ping_id = int(vec.get("reconnectPingId", 9003))
    client.close()
    time.sleep(pause_s)
    reopen_start = time.perf_counter()
    reconnect_ok = False
    reconnect_error: Optional[str] = None
    try:
        client.open()
        client.drain(0.03)
        client.send_json({"t": "hello", "v": 1})
        hello_after, _, _ = client.wait_for(lambda m: m.get("t") == "hello", timeout_s=2.5)
        client.send_json({"t": "ping", "id": reconnect_ping_id})
        pong_after, _, _ = client.wait_for(
            lambda m: m.get("t") == "pong" and m.get("id") == reconnect_ping_id,
            timeout_s=2.5,
        )
        reconnect_ok = (hello_after is not None) and (pong_after is not None)
    except OSError as exc:
        reconnect_error = str(exc)
    reconnect_ms = round((time.perf_counter() - reopen_start) * 1000.0, 3)

    passed = malformed_recovered and dropped_frames == 0 and reconnect_ok
    return {
        "id": vec["id"],
        "kind": vec["kind"],
        "status": "pass" if passed else "fail",
        "malformedRecovery": {
            "receivedErr": err_reply is not None,
            "errMsg": err_reply.get("msg") if isinstance(err_reply, dict) else None,
            "pingRecovered": pong_recovery is not None,
            "ok": malformed_recovered,
        },
        "burst": {
            "framesSent": burst_count,
            "sendDurationMs": burst_send_ms,
            "expectedFinalHash": expected_final_hash,
            "actualFinalHash": actual_final_hash,
            "droppedFrames": dropped_frames,
            "pingAlive": burst_pong is not None,
        },
        "reconnect": {
            "pauseMs": round(pause_s * 1000.0, 1),
            "reconnectMs": reconnect_ms,
            "ok": reconnect_ok,
            "error": reconnect_error,
        },
    }


def run_suite(
    backend: HarnessBackend,
    *,
    vectors_dir: Path = DEFAULT_VECTORS_DIR,
    interactive: bool = False,
    optical_check: str = "unmeasured",
    optical_notes: Optional[str] = None,
    out_path: Optional[Path] = None,
) -> dict[str, Any]:
    """Run all canonical vectors against ``backend`` and return a validated trace dict."""
    if optical_check not in VALID_OPTICAL_STATUSES:
        raise ValueError(f"optical_check must be one of {VALID_OPTICAL_STATUSES}")

    vectors = load_vectors(vectors_dir)
    port_path = backend.start()
    client = SerialNDJSONClient(port_path)
    results: list[dict[str, Any]] = []
    try:
        client.open()
        for vec in vectors:
            kind = vec.get("kind")
            if kind == "handshake_and_timing":
                results.append(_run_handshake_and_timing(client, vec))
            elif kind == "led_protocol_and_readback":
                results.append(_run_led_protocol_and_readback(client, vec, backend))
            elif kind == "orientation_and_keys":
                results.append(_run_orientation_and_keys(client, vec, backend, interactive))
            elif kind == "resilience_and_reconnect":
                results.append(_run_resilience_and_reconnect(client, vec))
            else:
                results.append(
                    {
                        "id": vec["id"],
                        "kind": str(kind),
                        "status": "skipped_unknown_kind",
                    }
                )
    finally:
        client.close()
        backend.stop()

    vec_by_id = {v["id"]: v for v in results}
    led_vec = vec_by_id.get("02_led_protocol_and_readback", {})
    hs_vec = vec_by_id.get("01_handshake_and_timing", {})

    ack_ok = hs_vec.get("status") == "pass"
    diag_supported = bool(led_vec.get("diagSupported"))
    mcu_status = (
        "verified"
        if diag_supported and led_vec.get("status") == "pass"
        else ("unsupported" if not diag_supported else "failed")
    )
    emu_decode_status = (
        "verified"
        if led_vec.get("emulatorDecodeVerified")
        else ("unavailable" if not backend.is_simulated else "unavailable")
    )

    default_notes = (
        "Physical LED optical output was not measured during this run."
        if optical_check == "unmeasured"
        else f"Recorded explicit human visual optical check: {optical_check}."
    )
    layers = make_verification_layers(
        command_ack_status="verified" if ack_ok else "failed",
        command_ack_detail="Serial NDJSON hello/ping/led/frame/diag command replies observed.",
        mcu_readback_status=mcu_status,
        mcu_readback_detail=(
            "Firmware {'t':'diag'} reported internal 48-byte scaled RGB buffer FNV-1a hashes "
            "(opticalVerified=false)."
            if diag_supported
            else "Firmware did not respond to {'t':'diag'}."
        ),
        diag_supported=diag_supported,
        emulator_decode_status=emu_decode_status,
        emulator_decode_detail=(
            "Decoded IS31FL3731 I2C PWM/Enable registers at 0x74 matched expected RGB frames."
            if emu_decode_status == "verified"
            else "IS31FL3731 I2C register inspection is only available on in-process emulator runs."
        ),
        emulator_i2c_address="0x74" if emu_decode_status == "verified" else None,
        optical_status=optical_check,
        optical_method="none" if optical_check == "unmeasured" else "human_visual",
        optical_notes=optical_notes or default_notes,
    )

    trace: dict[str, Any] = {
        "schemaVersion": TRACE_SCHEMA_VERSION,
        "traceFormat": TRACE_FORMAT,
        "recordedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "target": backend.target_metadata(),
        "verificationLayers": layers,
        "vectors": results,
    }
    if out_path is not None:
        export_trace(trace, out_path)
    return trace


def build_backend_from_args(args: argparse.Namespace) -> HarnessBackend:
    if args.target == "serial":
        return SerialHardwareBackend(port=args.port)

    calibration_data: Optional[dict[str, Any]] = None
    if args.calibration is not None:
        calibration_data = json.loads(Path(args.calibration).read_text(encoding="utf-8"))

    if args.emu_mode in ("auto", "inproc"):
        try:
            import emulator.keybow_emu.machine  # noqa: F401  # type: ignore[import-not-found]

            return EmulatorInProcBackend(
                script_path=args.emu_script,
                boot_path=args.emu_boot,
                calibration=calibration_data,
            )
        except ImportError:
            if args.emu_mode == "inproc":
                raise RuntimeError(
                    "emulator.keybow_emu.machine is not available for --emu-mode inproc"
                )
    return EmulatorSubprocessBackend(
        script_path=args.emu_script,
        boot_path=args.emu_boot,
        calibration_path=args.calibration,
    )


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Record a Keybow 2040 differential test trace against emulator or physical serial board."
    )
    parser.add_argument(
        "--target",
        choices=("emu", "serial"),
        required=True,
        help="Target to test: 'emu' (CircuitPython emulator) or 'serial' (physical Keybow 2040)",
    )
    parser.add_argument(
        "--port",
        default=None,
        help="Explicit serial device path for --target serial (e.g. /dev/cu.usbmodem14203)",
    )
    parser.add_argument(
        "--vectors",
        type=Path,
        default=DEFAULT_VECTORS_DIR,
        help=f"Directory containing JSON vector fixtures (default: {DEFAULT_VECTORS_DIR})",
    )
    parser.add_argument(
        "--out",
        type=Path,
        required=True,
        help="Output path for the recorded versioned trace JSON",
    )
    parser.add_argument(
        "--interactive",
        action="store_true",
        help="Enable guided physical key prompts for vector 03 on --target serial",
    )
    parser.add_argument(
        "--optical-check",
        choices=VALID_OPTICAL_STATUSES,
        default="unmeasured",
        help="Explicit human optical observation status (default: unmeasured)",
    )
    parser.add_argument(
        "--optical-notes",
        default=None,
        help="Optional notes describing physical optical LED verification",
    )
    parser.add_argument(
        "--calibration",
        type=Path,
        default=None,
        help="Optional calibration JSON profile passed to --target emu",
    )
    parser.add_argument(
        "--emu-script",
        type=Path,
        default=REPO_ROOT / "firmware" / "keybow-studio-bridge" / "code.py",
        help="CircuitPython firmware script for --target emu",
    )
    parser.add_argument(
        "--emu-boot",
        type=Path,
        default=REPO_ROOT / "firmware" / "keybow-studio-bridge" / "boot.py",
        help="CircuitPython boot.py script for --target emu",
    )
    parser.add_argument(
        "--emu-mode",
        choices=("auto", "inproc", "subprocess"),
        default="auto",
        help="Emulator execution mode (default: auto)",
    )
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    backend = build_backend_from_args(args)
    trace = run_suite(
        backend,
        vectors_dir=args.vectors,
        interactive=args.interactive,
        optical_check=args.optical_check,
        optical_notes=args.optical_notes,
        out_path=args.out,
    )
    summary = ", ".join(f"{v['id']}={v['status']}" for v in trace["vectors"])
    print(f"Recorded trace -> {args.out}")
    print(f"  Target : {trace['target']['kind']} (simulated={trace['target']['isSimulated']})")
    print(f"  Optical: {trace['verificationLayers']['observedOpticalBehavior']['status']}")
    print(f"  Vectors: {summary}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
