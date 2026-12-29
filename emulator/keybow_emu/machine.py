"""Full virtual Pimoroni Keybow 2040 machine executing unchanged CircuitPython scripts."""

from __future__ import annotations

import math
import random
import threading
import time as _real_time
from pathlib import Path
from typing import Any

from .clock import VirtualClock
from .cp_shims import (
    EmulatorStop,
    RP2040GPIO,
    VirtualI2CBus,
    VirtualStorage,
    VirtualUSBCDC,
    VirtualUSBHID,
    acquire_cp_shims,
    release_cp_shims,
    set_current_machine,
)
from .is31fl3731_ic import (
    DEFAULT_I2C_ADDRESS,
    IS31FL3731Chip,
    ui_index_to_hw_index,
)


class Keybow2040Machine:
    """Virtual Pimoroni Keybow 2040 board (RP2040 GPIO + IS31FL3731 @ 0x74 + USB CDC/HID).

    Executes real, unchanged CircuitPython `boot.py` and `code.py` scripts in either:
    - `realtime=False`: deterministic virtual-time stepping via `step_ms(ms)` or
      `run_script_scenario(...)` for repeatable tests and AI agent previews.
    - `realtime=True`: background real-time execution suitable for `--pty` bridges
      and interactive `--tui` sessions.
    """

    def __init__(
        self,
        realtime: bool = False,
        debounce_s: float = 0.015,
        seed: int = 0,
        pty_enabled: bool = False,
        calibration: dict[str, Any] | None = None,
    ) -> None:
        self.realtime = bool(realtime)
        self.debounce_s = float(debounce_s)
        self.seed = int(seed)
        self.pty_enabled = bool(pty_enabled)
        self.calibration: dict[str, Any] = dict(calibration) if calibration else {}
        self._rng = random.Random(self.seed)

        self.clock = VirtualClock(realtime=self.realtime, start_s=0.0)
        self.is31 = IS31FL3731Chip(address=DEFAULT_I2C_ADDRESS)
        self.gpio = RP2040GPIO(self.clock, seed=self.seed)
        self.i2c_bus = VirtualI2CBus(self.is31, on_activity=self.notify_io_activity)
        self.usb_cdc = VirtualUSBCDC(
            pty_enabled=self.pty_enabled,
            on_activity=self.notify_io_activity,
        )
        self.usb_hid = VirtualUSBHID(self.clock)
        self.storage = VirtualStorage()

        self.boot_state: dict[str, Any] = {
            "boot_executed": False,
            "console_enabled": self.usb_cdc.console_enabled,
            "data_enabled": self.usb_cdc.data_enabled,
            "usb_drive_enabled": self.storage.usb_drive_enabled,
            "safe_mode_triggered": False,
        }

        # Cooperative scheduler state for deterministic/realtime script execution
        self._cond = threading.Condition()
        self._script_thread: threading.Thread | None = None
        self._script_running: bool = False
        self._script_error: BaseException | None = None
        self._stop_requested: bool = False
        self._shims_held_by_script: bool = False

        # Deterministic stepping state
        self._target_time_s: float = 0.0
        self._step_pending: bool = False
        self._parked: bool = False
        self._init_ready: bool = False
        self._io_activity_flag: bool = False
        self._polls_at_target: int = 0
        self._poll_quantum_s: float = 0.001  # 1 ms simulated loop step in headless tight loops

    @property
    def pty_slave_path(self) -> str | None:
        return self.usb_cdc.pty_slave_path

    def notify_io_activity(self) -> None:
        """Called by I2C/serial/keypad whenever meaningful hardware I/O occurred."""
        self._io_activity_flag = True

    def set_key(self, hw_index: int, pressed: bool) -> None:
        """Press or release physical switch SW<hw_index> (0..15)."""
        chatter_ms = float(self.calibration.get("bounce_chatter_ms", 0.0))
        glitches = int(self.calibration.get("bounce_glitches", 0))
        self.gpio.set_key(
            hw_index,
            pressed,
            bounce_chatter_ms=chatter_ms,
            bounce_glitches=glitches,
        )

    def set_user_sw(self, pressed: bool) -> None:
        self.gpio.set_user_sw(pressed)

    def get_leds_hw(self) -> list[tuple[int, int, int]]:
        """Decode all 16 RGB LEDs (HW index 0..15) directly from IS31FL3731 registers."""
        return self.is31.decode_keybow_leds()

    def get_leds_ui(self, rotation: int = 0) -> list[tuple[int, int, int]]:
        """Return 16 RGB LEDs ordered in UI row-major layout (0..15) for `rotation`."""
        hw_leds = self.get_leds_hw()
        return [hw_leds[ui_index_to_hw_index(ui_idx, rotation)] for ui_idx in range(16)]

    def get_hid_events(self) -> list[dict[str, Any]]:
        """Return all captured USB HID keyboard events."""
        return self.usb_hid.get_events()

    def send_serial_line(self, line: str) -> None:
        """Inject an NDJSON/text line from host to virtual usb_cdc.data (in-memory mode)."""
        if self.usb_cdc.data is None:
            raise RuntimeError("usb_cdc.data is disabled")
        if not line.endswith("\n"):
            line += "\n"
        self.usb_cdc.data.host_inject_rx(line.encode("utf-8"))

    def read_serial_tx(self) -> bytes:
        """Pop accumulated TX bytes written by firmware to usb_cdc.data."""
        if self.usb_cdc.data is None:
            return b""
        return self.usb_cdc.data.host_pop_tx()

    def read_serial_lines(self) -> list[str]:
        """Pop accumulated TX bytes and split into non-empty decoded lines."""
        raw = self.read_serial_tx()
        if not raw:
            return []
        return [ln for ln in raw.decode("utf-8", errors="replace").splitlines() if ln.strip()]

    def set_serial_connected(self, connected: bool) -> None:
        if self.usb_cdc.data is not None:
            self.usb_cdc.data.connected = bool(connected)

    def get_state_snapshot(self) -> dict[str, Any]:
        """Return full machine state snapshot for tests, traces, and diff tools."""
        return {
            "clock_ms": round(self.clock.monotonic() * 1000.0, 3),
            "boot_state": dict(self.boot_state),
            "usb_cdc_config": {
                "console_enabled": self.usb_cdc.console_enabled,
                "data_enabled": self.usb_cdc.data_enabled,
                "pty_slave_path": self.pty_slave_path,
            },
            "keys_pressed": sorted(self.gpio.get_pressed_set()),
            "leds_hw": [list(rgb) for rgb in self.get_leds_hw()],
            "is31_registers": self.is31.get_register_snapshot(),
            "i2c_tx_count": self.is31.tx_count,
            "hid_events_count": len(self.usb_hid.get_events()),
        }

    def load_and_run_boot(self, boot_py_path: str | Path) -> dict[str, Any]:
        """Execute an actual CircuitPython boot.py inside isolated virtual hardware."""
        path = Path(boot_py_path)
        source = path.read_text(encoding="utf-8")
        compiled = compile(source, str(path), "exec")

        acquire_cp_shims()
        set_current_machine(self)
        try:
            env: dict[str, Any] = {
                "__name__": "__main__",
                "__file__": str(path),
            }
            exec(compiled, env)
        finally:
            set_current_machine(None)
            release_cp_shims()

        safe_mode = bool(self.usb_cdc.enable_called and not self.usb_cdc.data_enabled)
        self.boot_state = {
            "boot_executed": True,
            "console_enabled": self.usb_cdc.console_enabled,
            "data_enabled": self.usb_cdc.data_enabled,
            "usb_drive_enabled": self.storage.usb_drive_enabled,
            "safe_mode_triggered": safe_mode,
        }
        return dict(self.boot_state)

    # -----------------------------------------------------------------------
    # Cooperative execution hooks for firmware thread
    # -----------------------------------------------------------------------

    def _on_script_sleep(self, dt_s: float) -> None:
        if self._stop_requested:
            raise EmulatorStop()

        if self.realtime:
            end = _real_time.monotonic() + dt_s
            while not self._stop_requested:
                rem = end - _real_time.monotonic()
                if rem <= 0:
                    break
                with self._cond:
                    self._cond.wait(timeout=min(rem, 0.01))
            if self._stop_requested:
                raise EmulatorStop()
            return

        # Deterministic mode: advance virtual clock up to wake_time, parking if beyond target_time_s
        wake_s = self.clock.monotonic() + dt_s
        with self._cond:
            self._init_ready = True
            self._cond.notify_all()
            while True:
                if self._stop_requested:
                    raise EmulatorStop()
                if wake_s <= self._target_time_s + 1e-12:
                    self.clock.set_virtual_time(wake_s)
                    self._polls_at_target = 0
                    return
                # Advance to current step target, then park until next step_ms()
                if self.clock.monotonic() < self._target_time_s:
                    self.clock.set_virtual_time(self._target_time_s)
                self._parked = True
                self._step_pending = False
                self._cond.notify_all()
                self._cond.wait()
                self._parked = False

    def _on_script_poll(self) -> None:
        if self._stop_requested:
            raise EmulatorStop()

        if self.realtime:
            if not self._init_ready:
                with self._cond:
                    self._init_ready = True
                    self._cond.notify_all()
            # Keep tight real-time polling loops responsive without burning 100% CPU
            if self._io_activity_flag:
                self._io_activity_flag = False
                return
            with self._cond:
                self._cond.wait(timeout=0.001)
            if self._stop_requested:
                raise EmulatorStop()
            return

        # Deterministic headless mode:
        with self._cond:
            if not self._init_ready:
                self._init_ready = True
                self._cond.notify_all()

            now = self.clock.monotonic()
            if now + 1e-12 < self._target_time_s:
                if self._io_activity_flag:
                    # Allow one extra pass at current timestamp when I/O burst just happened
                    self._io_activity_flag = False
                    return
                step = min(self._poll_quantum_s, self._target_time_s - now)
                self.clock.advance(step)
                self._polls_at_target = 0
                return

            # Already at target_time_s: allow a small settle window (2 polls) so
            # mid-iteration ticks_ms()/monotonic() calls complete before parking.
            if self._io_activity_flag:
                self._io_activity_flag = False
                self._polls_at_target = 0
                return

            self._polls_at_target += 1
            if self._polls_at_target < 3:
                return

            self._polls_at_target = 0
            self._parked = True
            self._step_pending = False
            self._cond.notify_all()
            while not self._step_pending and not self._stop_requested:
                self._cond.wait()
            self._parked = False
            if self._stop_requested:
                raise EmulatorStop()

    def start_script(self, code_py_path: str | Path) -> None:
        """Launch an unchanged CircuitPython script inside the virtual Keybow 2040."""
        if self._script_running:
            self.stop()

        path = Path(code_py_path)
        source = path.read_text(encoding="utf-8")
        compiled = compile(source, str(path), "exec")

        self._stop_requested = False
        self._script_error = None
        self._init_ready = False
        self._parked = False
        self._step_pending = False
        self._polls_at_target = 0
        self._io_activity_flag = False
        self._target_time_s = self.clock.monotonic()
        self.clock.reset_stop()
        self.clock.set_hooks(
            sleep_hook=self._on_script_sleep,
            poll_hook=self._on_script_poll,
        )

        acquire_cp_shims()
        self._shims_held_by_script = True
        self._script_running = True

        def _runner() -> None:
            set_current_machine(self)
            try:
                env: dict[str, Any] = {
                    "__name__": "__main__",
                    "__file__": str(path),
                }
                exec(compiled, env)
            except EmulatorStop:
                pass
            except BaseException as exc:  # noqa: BLE001
                self._script_error = exc
            finally:
                set_current_machine(None)
                with self._cond:
                    self._script_running = False
                    self._init_ready = True
                    self._parked = True
                    self._step_pending = False
                    self._cond.notify_all()

        self._script_thread = threading.Thread(
            target=_runner,
            name=f"keybow-emu-{path.name}",
            daemon=True,
        )
        self._script_thread.start()

        # Wait until firmware completes startup and reaches its first poll/sleep yield
        deadline = _real_time.monotonic() + 5.0
        with self._cond:
            while not self._init_ready and self._script_running:
                rem = deadline - _real_time.monotonic()
                if rem <= 0:
                    break
                self._cond.wait(timeout=rem)
            if not self.realtime:
                while not self._parked and self._script_running:
                    rem = deadline - _real_time.monotonic()
                    if rem <= 0:
                        break
                    self._cond.wait(timeout=rem)

        if self._script_error is not None:
            err = self._script_error
            self.stop()
            raise err

    def step_ms(self, ms: float) -> None:
        """Advance virtual time by `ms` milliseconds and run the firmware deterministically."""
        if ms < 0:
            raise ValueError(f"ms must be >= 0, got {ms}")
        if self._script_error is not None:
            raise self._script_error

        if self.realtime:
            _real_time.sleep(ms / 1000.0)
            if self._script_error is not None:
                raise self._script_error
            return

        if not self._script_running:
            self.clock.advance(ms / 1000.0)
            return

        # Apply optional calibration jitter in deterministic mode if configured
        jitter_ms = float(self.calibration.get("jitter_ms", 0.0))
        eff_ms = float(ms)
        if jitter_ms > 0.0 and eff_ms > 0.0:
            eff_ms = max(0.0, eff_ms + self._rng.uniform(-jitter_ms, jitter_ms))

        with self._cond:
            self._target_time_s = self.clock.monotonic() + (eff_ms / 1000.0)
            self._step_pending = True
            self._parked = False
            self._polls_at_target = 0
            self._cond.notify_all()

            deadline = _real_time.monotonic() + max(5.0, eff_ms / 20.0)
            while not self._parked and self._script_running:
                rem = deadline - _real_time.monotonic()
                if rem <= 0:
                    raise TimeoutError(
                        f"Firmware script did not yield during step_ms({ms}); "
                        "check for an unyielding CPU-only infinite loop."
                    )
                self._cond.wait(timeout=rem)

        if self._script_error is not None:
            raise self._script_error

    def stop(self) -> None:
        """Stop any running firmware script, close PTYs, and restore sys.modules cleanly."""
        with self._cond:
            self._stop_requested = True
            self._step_pending = True
            self._cond.notify_all()
        self.clock.signal_stop()

        thread = self._script_thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=2.0)
        self._script_thread = None
        self._script_running = False
        self.clock.set_hooks(sleep_hook=None, poll_hook=None)

        if self._shims_held_by_script:
            release_cp_shims()
            self._shims_held_by_script = False

        self.gpio.release_all()
        self.usb_cdc.close()

    def __enter__(self) -> Keybow2040Machine:
        return self

    def __exit__(self, *args: Any) -> None:
        self.stop()

    def run_script_scenario(
        self,
        code_py_path: str | Path,
        scenario: dict[str, Any],
        boot_py_path: str | Path | None = None,
    ) -> dict[str, Any]:
        """Run a deterministic headless scenario capturing timestamped hardware trace frames.

        Scenario JSON schema:
        {
          "name": "optional scenario name",
          "duration_ms": 500,
          "sample_interval_ms": 50,
          "rotation": 0,
          "boot_keys_held": [0],            # optional HW keys held during boot.py
          "events": [
            {"at_ms": 50, "type": "key", "k": 0, "pressed": true},
            {"at_ms": 120, "type": "key", "k": 0, "pressed": false},
            {"at_ms": 150, "type": "serial", "line": "{\"t\":\"ping\",\"id\":1}"},
            {"at_ms": 200, "type": "serial_connected", "connected": false}
          ]
        }
        """
        boot_result: dict[str, Any] | None = None
        boot_keys = [int(k) for k in scenario.get("boot_keys_held", [])]
        for k in boot_keys:
            self.set_key(k, True)

        if boot_py_path is not None:
            boot_result = self.load_and_run_boot(boot_py_path)

        for k in boot_keys:
            self.set_key(k, False)

        duration_ms = float(scenario.get("duration_ms", 500))
        sample_interval_ms = float(scenario.get("sample_interval_ms", 50))
        rotation = int(scenario.get("rotation", 0))
        events = sorted(
            scenario.get("events", []),
            key=lambda e: float(e.get("at_ms", 0.0)),
        )

        # Build sorted timeline of checkpoints (event timestamps + periodic sample timestamps)
        checkpoints: set[float] = {0.0, duration_ms}
        for ev in events:
            t_ev = float(ev.get("at_ms", 0.0))
            if 0.0 <= t_ev <= duration_ms:
                checkpoints.add(t_ev)
        if sample_interval_ms > 0:
            steps = int(math.floor(duration_ms / sample_interval_ms))
            for i in range(1, steps + 1):
                checkpoints.add(round(i * sample_interval_ms, 6))
        sorted_times = sorted(checkpoints)

        trace_frames: list[dict[str, Any]] = []
        serial_rx_lines: list[dict[str, Any]] = []
        ev_idx = 0

        self.start_script(code_py_path)
        try:
            current_ms = 0.0
            for target_ms in sorted_times:
                delta = target_ms - current_ms
                if delta > 0:
                    self.step_ms(delta)
                    current_ms = target_ms

                # Apply all scenario events scheduled at or before current_ms
                applied_any = False
                while ev_idx < len(events) and float(events[ev_idx].get("at_ms", 0.0)) <= current_ms + 1e-9:
                    ev = events[ev_idx]
                    ev_idx += 1
                    ev_type = ev.get("type")
                    if ev_type == "key":
                        k = int(ev["k"])
                        pressed = bool(ev.get("pressed", ev.get("down", True)))
                        self.set_key(k, pressed)
                        applied_any = True
                    elif ev_type == "serial":
                        line = str(ev.get("line", ""))
                        if self.usb_cdc.data is not None:
                            self.send_serial_line(line)
                            applied_any = True
                    elif ev_type == "serial_connected":
                        self.set_serial_connected(bool(ev.get("connected", True)))
                        applied_any = True

                if applied_any:
                    # Run a 0ms settle pass so immediate serial handlers run at this timestamp
                    self.step_ms(0.0)

                for tx_line in self.read_serial_lines():
                    serial_rx_lines.append({"t_ms": round(current_ms, 3), "line": tx_line})

                trace_frames.append(
                    {
                        "t_ms": round(current_ms, 3),
                        "keys_pressed": sorted(self.gpio.get_pressed_set()),
                        "leds_hw": [list(rgb) for rgb in self.get_leds_hw()],
                        "leds_ui": [list(rgb) for rgb in self.get_leds_ui(rotation=rotation)],
                        "i2c_tx_count": self.is31.tx_count,
                        "hid_events_count": len(self.usb_hid.get_events()),
                    }
                )

            final_snapshot = self.get_state_snapshot()
            hid_events = self.get_hid_events()
        finally:
            self.stop()

        return {
            "scenario": scenario.get("name", Path(code_py_path).name),
            "script": str(code_py_path),
            "boot_result": boot_result,
            "duration_ms": duration_ms,
            "rotation": rotation,
            "frames": trace_frames,
            "serial_tx_lines": serial_rx_lines,
            "hid_events": hid_events,
            "final_snapshot": final_snapshot,
        }
