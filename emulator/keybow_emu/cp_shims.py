"""Faithful CircuitPython hardware peripherals and isolated module shims for Keybow 2040.

Provides virtual RP2040 GPIO (SW0..SW15 = GP21..GP6 active-low Pull.UP, USER_SW = GP23,
SDA = GP4, SCL = GP5), virtual I2C bus wired to IS31FL3731Chip @ 0x74, virtual USB-CDC
(in-memory or real POSIX PTY), virtual USB-HID report capture, virtual CIRCUITPY storage,
and isolated sys.modules injection for:
- board, busio, digitalio, keypad, usb_cdc, usb_hid, storage, micropython, supervisor
- adafruit_bus_device.i2c_device
- adafruit_is31fl3731 & adafruit_is31fl3731.keybow2040
- adafruit_hid.keyboard & adafruit_hid.keycode
- pmk & pmk.platform.keybow2040
"""

from __future__ import annotations

import errno
import fcntl
import inspect
import math
import os
import pty
import random
import select
import struct
import sys
import termios
import threading
import time as _real_time
import tty
import types
from collections import deque
from dataclasses import dataclass
from typing import Any, Callable, Iterable

from .clock import VirtualClock
from .is31fl3731_ic import (
    CONFIG_BANK,
    DEFAULT_I2C_ADDRESS,
    IS31FL3731Chip,
    KEYBOW2040_LOOKUP,
)


class EmulatorStop(BaseException):
    """Internal control-flow exception raised to cleanly unwind a stopped firmware thread."""


@dataclass(frozen=True)
class Pin:
    """Immutable RP2040 GPIO pin descriptor (matches CircuitPython microcontroller.Pin)."""

    name: str
    gpio: int

    def __repr__(self) -> str:
        return f"board.{self.name}"


# Verified Pimoroni Keybow 2040 RP2040 GPIO assignments (SW0..SW15 = GP21..GP6)
BOARD_PINS: dict[str, Pin] = {
    **{f"SW{i}": Pin(f"SW{i}", 21 - i) for i in range(16)},
    "USER_SW": Pin("USER_SW", 23),
    "SDA": Pin("SDA", 4),
    "SCL": Pin("SCL", 5),
    "GP4": Pin("GP4", 4),
    "GP5": Pin("GP5", 5),
    "GP23": Pin("GP23", 23),
    **{f"GP{21 - i}": Pin(f"SW{i}", 21 - i) for i in range(16)},
}
GPIO_TO_SW_INDEX: dict[int, int] = {21 - i: i for i in range(16)}


class RP2040GPIO:
    """Virtual RP2040 GPIO bank for Keybow 2040 switches (SW0..SW15, USER_SW)."""

    def __init__(self, clock: VirtualClock, seed: int = 0) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._rng = random.Random(seed)
        # Physical switch depression state: True = pressed (pulls active-low pin to GND)
        self._pressed: list[bool] = [False] * 16
        self._user_sw_pressed: bool = False
        # Last raw transition time for each switch (used by keypad debouncer)
        self._last_change_s: list[float] = [0.0] * 16
        # Optional simulated contact-bounce schedule per key: list of (time_s, raw_pressed)
        self._bounce_schedule: list[deque[tuple[float, bool]]] = [deque() for _ in range(16)]
        # Pin ownership tracking (matches CircuitPython ValueError("... in use"))
        self._claimed: dict[int, str] = {}

    def claim(self, pin: Pin, owner: str) -> None:
        with self._lock:
            existing = self._claimed.get(pin.gpio)
            if existing is not None:
                raise ValueError(f"GP{pin.gpio} ({pin.name}) already in use by {existing}")
            self._claimed[pin.gpio] = owner

    def release(self, pin: Pin) -> None:
        with self._lock:
            self._claimed.pop(pin.gpio, None)

    def release_all(self) -> None:
        with self._lock:
            self._claimed.clear()

    def set_key(
        self,
        hw_index: int,
        pressed: bool,
        *,
        bounce_chatter_ms: float = 0.0,
        bounce_glitches: int = 0,
    ) -> None:
        """Set physical switch state for SW<hw_index> (0..15)."""
        if not 0 <= hw_index <= 15:
            raise ValueError(f"hw_index must be in 0..15, got {hw_index}")
        now = self._clock.monotonic()
        state = bool(pressed)
        with self._lock:
            self._pressed[hw_index] = state
            self._last_change_s[hw_index] = now
            self._bounce_schedule[hw_index].clear()
            if bounce_chatter_ms > 0 and bounce_glitches > 0:
                span_s = bounce_chatter_ms / 1000.0
                steps = max(1, int(bounce_glitches))
                for idx in range(steps):
                    t_glitch = now + (span_s * (idx + 0.5) / (steps + 1))
                    # Alternate opposite and target state during chatter window
                    glitch_state = (not state) if (idx % 2 == 0) else state
                    self._bounce_schedule[hw_index].append((t_glitch, glitch_state))
                self._bounce_schedule[hw_index].append((now + span_s, state))

    def set_user_sw(self, pressed: bool) -> None:
        with self._lock:
            self._user_sw_pressed = bool(pressed)

    def get_pressed_set(self) -> set[int]:
        with self._lock:
            return {i for i, p in enumerate(self._pressed) if p}

    def get_key_raw_pressed(self, hw_index: int, now_s: float | None = None) -> tuple[bool, float]:
        """Return (effective_pressed, last_transition_time_s) applying any active bounce chatter."""
        t = self._clock.monotonic() if now_s is None else now_s
        with self._lock:
            sched = self._bounce_schedule[hw_index]
            if not sched:
                return self._pressed[hw_index], self._last_change_s[hw_index]
            # Evaluate the latest bounce transition at or before t
            eff_state = self._pressed[hw_index]
            eff_time = self._last_change_s[hw_index]
            while sched and sched[0][0] <= t:
                eff_time, eff_state = sched.popleft()
                self._last_change_s[hw_index] = eff_time
            return eff_state, eff_time

    def read_pin_level(self, pin: Pin, pull_up: bool = True) -> bool:
        """Read logical electrical level of an input pin (active-low switches)."""
        sw_idx = GPIO_TO_SW_INDEX.get(pin.gpio)
        if sw_idx is not None:
            pressed, _ = self.get_key_raw_pressed(sw_idx)
            # Active-low: pressed pulls to GND (False), released floats HIGH via pull-up (True)
            return (not pressed) if pull_up else False
        if pin.gpio == 23:
            with self._lock:
                pressed = self._user_sw_pressed
            return (not pressed) if pull_up else False
        return bool(pull_up)


class VirtualI2CBus:
    """Virtual CircuitPython busio.I2C bus connecting RP2040 to IS31FL3731Chip @ 0x74."""

    def __init__(
        self,
        chip: IS31FL3731Chip,
        *,
        on_activity: Callable[[], None] | None = None,
    ) -> None:
        self._devices: dict[int, IS31FL3731Chip] = {chip.address: chip}
        self._bus_lock = threading.Lock()
        self._locked = False
        self._on_activity = on_activity

    def register_device(self, address: int, device: Any) -> None:
        self._devices[address] = device

    def try_lock(self) -> bool:
        if self._bus_lock.acquire(blocking=False):
            self._locked = True
            return True
        return False

    def unlock(self) -> None:
        if self._locked:
            self._locked = False
            self._bus_lock.release()

    def scan(self) -> list[int]:
        if not self._locked:
            raise RuntimeError("I2C bus must be locked before scan()")
        return sorted(self._devices.keys())

    def _get_device(self, address: int) -> Any:
        dev = self._devices.get(address)
        if dev is None:
            raise OSError(errno.ENODEV, f"No I2C device at address 0x{address:02x}")
        return dev

    def writeto(
        self,
        address: int,
        buffer: bytes | bytearray | memoryview,
        *,
        start: int = 0,
        end: int | None = None,
    ) -> None:
        if not self._locked:
            raise RuntimeError("I2C bus must be locked before writeto()")
        dev = self._get_device(address)
        view = memoryview(buffer)[start:end]
        dev.write(view)
        if self._on_activity is not None:
            self._on_activity()

    def readfrom_into(
        self,
        address: int,
        buffer: bytearray | memoryview,
        *,
        start: int = 0,
        end: int | None = None,
    ) -> None:
        if not self._locked:
            raise RuntimeError("I2C bus must be locked before readfrom_into()")
        dev = self._get_device(address)
        view = memoryview(buffer)[start:end]
        dev.readinto(view)
        if self._on_activity is not None:
            self._on_activity()

    def writeto_then_readfrom(
        self,
        address: int,
        out_buffer: bytes | bytearray | memoryview,
        in_buffer: bytearray | memoryview,
        *,
        out_start: int = 0,
        out_end: int | None = None,
        in_start: int = 0,
        in_end: int | None = None,
    ) -> None:
        if not self._locked:
            raise RuntimeError("I2C bus must be locked before writeto_then_readfrom()")
        dev = self._get_device(address)
        out_view = memoryview(out_buffer)[out_start:out_end]
        in_view = memoryview(in_buffer)[in_start:in_end]
        dev.write_then_readinto(out_view, in_view)
        if self._on_activity is not None:
            self._on_activity()

    def deinit(self) -> None:
        if self._locked:
            self.unlock()


class VirtualSerialPort:
    """CircuitPython usb_cdc.Serial implementation backed by memory buffers or a real POSIX PTY."""

    def __init__(
        self,
        name: str,
        *,
        pty_enabled: bool = False,
        on_activity: Callable[[], None] | None = None,
    ) -> None:
        self.name = name
        self._lock = threading.Lock()
        self._rx_buf = bytearray()
        self._tx_buf = bytearray()
        self._tx_history = bytearray()
        self._connected = True
        self.timeout: float | None = 0.0
        self.write_timeout: float | None = 0.0
        self._on_activity = on_activity

        self._pty_master_fd: int | None = None
        self._pty_slave_fd: int | None = None
        self.pty_slave_path: str | None = None

        if pty_enabled:
            self._open_pty()

    def _open_pty(self) -> None:
        master_fd, slave_fd = pty.openpty()
        # Put slave PTY in raw mode so NDJSON bytes pass without echo or CR/LF translation
        tty.setraw(slave_fd)
        attrs = termios.tcgetattr(slave_fd)
        attrs[3] &= ~(termios.ECHO | termios.ICANON | termios.ISIG | termios.IEXTEN)
        attrs[1] &= ~termios.OPOST
        termios.tcsetattr(slave_fd, termios.TCSANOW, attrs)
        os.set_blocking(master_fd, False)
        self._pty_master_fd = master_fd
        self._pty_slave_fd = slave_fd
        self.pty_slave_path = os.ttyname(slave_fd)

    def _drain_pty_into_rx(self) -> None:
        fd = self._pty_master_fd
        if fd is None:
            return
        while True:
            try:
                ready, _, _ = select.select([fd], [], [], 0)
            except (OSError, ValueError):
                break
            if not ready:
                break
            try:
                chunk = os.read(fd, 4096)
            except BlockingIOError:
                break
            except OSError:
                break
            if not chunk:
                break
            self._rx_buf.extend(chunk)

    @property
    def connected(self) -> bool:
        with self._lock:
            return self._connected

    @connected.setter
    def connected(self, value: bool) -> None:
        with self._lock:
            self._connected = bool(value)

    @property
    def in_waiting(self) -> int:
        with self._lock:
            self._drain_pty_into_rx()
            if self._pty_master_fd is not None and not self._rx_buf:
                try:
                    buf = struct.pack("i", 0)
                    res = fcntl.ioctl(self._pty_master_fd, termios.FIONREAD, buf)
                    return struct.unpack("i", res)[0]
                except OSError:
                    pass
            return len(self._rx_buf)

    @property
    def out_waiting(self) -> int:
        return 0

    def read(self, size: int = 1) -> bytes:
        with self._lock:
            self._drain_pty_into_rx()
            if size is None or size < 0:
                data = bytes(self._rx_buf)
                self._rx_buf.clear()
            else:
                n = min(int(size), len(self._rx_buf))
                data = bytes(self._rx_buf[:n])
                del self._rx_buf[:n]
        if data and self._on_activity is not None:
            self._on_activity()
        return data

    def readline(self, size: int = -1) -> bytes:
        with self._lock:
            self._drain_pty_into_rx()
            nl = self._rx_buf.find(b"\n")
            if nl == -1:
                if size >= 0:
                    n = min(size, len(self._rx_buf))
                    data = bytes(self._rx_buf[:n])
                    del self._rx_buf[:n]
                else:
                    data = bytes(self._rx_buf)
                    self._rx_buf.clear()
            else:
                end = nl + 1 if size < 0 else min(nl + 1, size)
                data = bytes(self._rx_buf[:end])
                del self._rx_buf[:end]
        if data and self._on_activity is not None:
            self._on_activity()
        return data

    def write(self, data: bytes | bytearray | memoryview) -> int:
        raw = bytes(data)
        if not raw:
            return 0
        with self._lock:
            self._tx_buf.extend(raw)
            self._tx_history.extend(raw)
            fd = self._pty_master_fd
            if fd is not None:
                written = 0
                while written < len(raw):
                    try:
                        n = os.write(fd, raw[written:])
                        if n <= 0:
                            break
                        written += n
                    except BlockingIOError:
                        # Retry briefly so bursty NDJSON lines don't silently drop
                        try:
                            _, wready, _ = select.select([], [fd], [], 0.05)
                        except (OSError, ValueError):
                            break
                        if not wready:
                            break
                    except OSError:
                        break
        if self._on_activity is not None:
            self._on_activity()
        return len(raw)

    def flush(self) -> None:
        return None

    def reset_input_buffer(self) -> None:
        with self._lock:
            self._drain_pty_into_rx()
            self._rx_buf.clear()

    def reset_output_buffer(self) -> None:
        with self._lock:
            self._tx_buf.clear()

    # Host-side helpers for deterministic in-memory testing
    def host_inject_rx(self, data: bytes) -> None:
        with self._lock:
            self._rx_buf.extend(data)

    def host_pop_tx(self) -> bytes:
        with self._lock:
            out = bytes(self._tx_buf)
            self._tx_buf.clear()
            return out

    def host_peek_tx_history(self) -> bytes:
        with self._lock:
            return bytes(self._tx_history)

    def close(self) -> None:
        with self._lock:
            for attr in ("_pty_master_fd", "_pty_slave_fd"):
                fd = getattr(self, attr)
                if fd is not None:
                    try:
                        os.close(fd)
                    except OSError:
                        pass
                    setattr(self, attr, None)
            self.pty_slave_path = None


class VirtualUSBCDC:
    """Virtual CircuitPython usb_cdc subsystem (console + data serial endpoints)."""

    def __init__(
        self,
        *,
        pty_enabled: bool = False,
        on_activity: Callable[[], None] | None = None,
    ) -> None:
        self._pty_enabled = bool(pty_enabled)
        self._on_activity = on_activity
        self.console_enabled: bool = True
        self.data_enabled: bool = True
        self.enable_called: bool = False
        self.console: VirtualSerialPort | None = VirtualSerialPort("console", pty_enabled=False)
        self.data: VirtualSerialPort | None = VirtualSerialPort(
            "data",
            pty_enabled=self._pty_enabled,
            on_activity=on_activity,
        )

    def enable(self, *, console: bool = True, data: bool = False) -> None:
        """CircuitPython boot.py usb_cdc.enable(console=..., data=...)."""
        self.enable_called = True
        self.console_enabled = bool(console)
        self.data_enabled = bool(data)

        if self.console_enabled and self.console is None:
            self.console = VirtualSerialPort("console", pty_enabled=False)
        elif not self.console_enabled and self.console is not None:
            self.console.close()
            self.console = None

        if self.data_enabled and self.data is None:
            self.data = VirtualSerialPort(
                "data",
                pty_enabled=self._pty_enabled,
                on_activity=self._on_activity,
            )
        elif not self.data_enabled and self.data is not None:
            self.data.close()
            self.data = None

    def disable(self) -> None:
        self.enable(console=False, data=False)

    @property
    def pty_slave_path(self) -> str | None:
        if self.data is not None:
            return self.data.pty_slave_path
        return None

    def close(self) -> None:
        if self.console is not None:
            self.console.close()
        if self.data is not None:
            self.data.close()


class VirtualHIDDevice:
    """Minimal CircuitPython usb_hid.Device stand-in."""

    def __init__(self, usage_page: int = 0x01, usage: int = 0x06, report_id: int = 1) -> None:
        self.usage_page = usage_page
        self.usage = usage
        self.report_id = report_id
        self.last_received_report: bytes | None = None
        self.reports: list[bytes] = []

    def send_report(self, report: bytes | bytearray | memoryview, report_id: int | None = None) -> None:
        self.reports.append(bytes(report))


class VirtualUSBHID:
    """Virtual CircuitPython usb_hid subsystem capturing all keyboard HID events."""

    def __init__(self, clock: VirtualClock) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self.keyboard_device = VirtualHIDDevice(usage_page=0x01, usage=0x06)
        self.enabled: bool = True
        self.devices: tuple[VirtualHIDDevice, ...] = (self.keyboard_device,)
        self._events: list[dict[str, Any]] = []

    def enable(self, devices: Iterable[VirtualHIDDevice] | None = None) -> None:
        self.enabled = True
        if devices is not None:
            self.devices = tuple(devices)
        elif not self.devices:
            self.devices = (self.keyboard_device,)

    def disable(self) -> None:
        self.enabled = False
        self.devices = ()

    def record_event(self, action: str, keycodes: list[int], names: list[str]) -> None:
        with self._lock:
            self._events.append(
                {
                    "t_ms": round(self._clock.monotonic() * 1000.0, 3),
                    "action": action,
                    "keycodes": list(keycodes),
                    "names": list(names),
                }
            )

    def get_events(self) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(ev) for ev in self._events]

    def clear_events(self) -> None:
        with self._lock:
            self._events.clear()


class VirtualStorage:
    """Virtual CircuitPython storage subsystem tracking CIRCUITPY drive mount state."""

    def __init__(self) -> None:
        self.usb_drive_enabled: bool = True
        self.remounted_readonly: bool = True

    def disable_usb_drive(self) -> None:
        self.usb_drive_enabled = False

    def enable_usb_drive(self) -> None:
        self.usb_drive_enabled = True

    def remount(self, mount_path: str, readonly: bool = True, **kwargs: Any) -> None:
        self.remounted_readonly = bool(readonly)


# ---------------------------------------------------------------------------
# Thread-local runtime routing & sys.modules sandbox
# ---------------------------------------------------------------------------

_THREAD_STATE = threading.local()
_SANDBOX_LOCK = threading.Lock()
_SANDBOX_REFCOUNT = 0
_SAVED_MODULES: dict[str, Any] = {}
_SHIM_MODULE_CACHE: dict[str, types.ModuleType] | None = None


def set_current_machine(machine: Any | None) -> None:
    _THREAD_STATE.machine = machine


def get_current_machine() -> Any:
    m = getattr(_THREAD_STATE, "machine", None)
    if m is None:
        raise RuntimeError("No active Keybow2040Machine bound to this thread")
    return m


def _maybe_current_machine() -> Any | None:
    return getattr(_THREAD_STATE, "machine", None)


class _VirtualTimeModule(types.ModuleType):
    """Drop-in wrapper around stdlib `time` that routes ONLY emulator threads to VirtualClock."""

    def __init__(self) -> None:
        super().__init__("time")

    def monotonic(self) -> float:
        m = _maybe_current_machine()
        if m is not None:
            return m.clock.monotonic(trigger_poll=True)
        return _real_time.monotonic()

    def monotonic_ns(self) -> int:
        m = _maybe_current_machine()
        if m is not None:
            return m.clock.monotonic_ns(trigger_poll=True)
        return _real_time.monotonic_ns()

    def sleep(self, secs: float) -> None:
        m = _maybe_current_machine()
        if m is not None:
            m.clock.sleep(secs)
            return
        _real_time.sleep(secs)

    def __getattr__(self, name: str) -> Any:
        return getattr(_real_time, name)


class _DynamicBoardModule(types.ModuleType):
    def __init__(self) -> None:
        super().__init__("board")
        for pin_name, pin_obj in BOARD_PINS.items():
            setattr(self, pin_name, pin_obj)

    def I2C(self) -> VirtualI2CBus:
        return get_current_machine().i2c_bus


class _DynamicUsbCdcModule(types.ModuleType):
    def __init__(self) -> None:
        super().__init__("usb_cdc")

    @property
    def console(self) -> VirtualSerialPort | None:
        return get_current_machine().usb_cdc.console

    @property
    def data(self) -> VirtualSerialPort | None:
        return get_current_machine().usb_cdc.data

    def enable(self, *, console: bool = True, data: bool = False) -> None:
        get_current_machine().usb_cdc.enable(console=console, data=data)

    def disable(self) -> None:
        get_current_machine().usb_cdc.disable()


class _DynamicUsbHidModule(types.ModuleType):
    def __init__(self) -> None:
        super().__init__("usb_hid")

    @property
    def devices(self) -> tuple[VirtualHIDDevice, ...]:
        return get_current_machine().usb_hid.devices

    def enable(self, devices: Iterable[VirtualHIDDevice] | None = None) -> None:
        get_current_machine().usb_hid.enable(devices)

    def disable(self) -> None:
        get_current_machine().usb_hid.disable()


class _DynamicStorageModule(types.ModuleType):
    def __init__(self) -> None:
        super().__init__("storage")

    def disable_usb_drive(self) -> None:
        get_current_machine().storage.disable_usb_drive()

    def enable_usb_drive(self) -> None:
        get_current_machine().storage.enable_usb_drive()

    def remount(self, mount_path: str, readonly: bool = True, **kwargs: Any) -> None:
        get_current_machine().storage.remount(mount_path, readonly=readonly, **kwargs)


class _SupervisorRuntime:
    @property
    def serial_connected(self) -> bool:
        m = get_current_machine()
        return bool(m.usb_cdc.console and m.usb_cdc.console.connected)

    @property
    def usb_connected(self) -> bool:
        return True


class _DynamicSupervisorModule(types.ModuleType):
    def __init__(self) -> None:
        super().__init__("supervisor")
        self.runtime = _SupervisorRuntime()

    def ticks_ms(self) -> int:
        return get_current_machine().clock.ticks_ms(trigger_poll=True)


# ---------------------------------------------------------------------------
# CircuitPython digitalio, keypad, busio, adafruit_bus_device, adafruit_is31fl3731,
# adafruit_hid, and pmk implementations
# ---------------------------------------------------------------------------

class _Direction:
    INPUT = 0
    OUTPUT = 1


class _Pull:
    UP = 0
    DOWN = 1


class _DigitalInOut:
    def __init__(self, pin: Pin) -> None:
        if not isinstance(pin, Pin):
            raise TypeError(f"Expected board Pin, got {pin!r}")
        self._machine = get_current_machine()
        self._pin = pin
        self._deinited = False
        self._direction = _Direction.INPUT
        self._pull: int | None = None
        self._output_val = False
        self._machine.gpio.claim(pin, "digitalio.DigitalInOut")

    def _check_alive(self) -> None:
        if self._deinited:
            raise ValueError(f"DigitalInOut on {self._pin} has been deinitialized")

    @property
    def direction(self) -> int:
        self._check_alive()
        return self._direction

    @direction.setter
    def direction(self, val: int) -> None:
        self._check_alive()
        self._direction = val

    @property
    def pull(self) -> int | None:
        self._check_alive()
        return self._pull

    @pull.setter
    def pull(self, val: int | None) -> None:
        self._check_alive()
        self._pull = val

    @property
    def value(self) -> bool:
        self._check_alive()
        if self._direction == _Direction.OUTPUT:
            return self._output_val
        pull_up = self._pull != _Pull.DOWN
        return self._machine.gpio.read_pin_level(self._pin, pull_up=pull_up)

    @value.setter
    def value(self, val: bool) -> None:
        self._check_alive()
        if self._direction != _Direction.OUTPUT:
            raise AttributeError("Cannot set value when direction is INPUT")
        self._output_val = bool(val)

    def switch_to_input(self, pull: int | None = None) -> None:
        self._check_alive()
        self._direction = _Direction.INPUT
        self._pull = pull

    def switch_to_output(self, value: bool = False) -> None:
        self._check_alive()
        self._direction = _Direction.OUTPUT
        self._output_val = bool(value)

    def deinit(self) -> None:
        if not self._deinited:
            self._machine.gpio.release(self._pin)
            self._deinited = True

    def __enter__(self) -> _DigitalInOut:
        return self

    def __exit__(self, *args: Any) -> None:
        self.deinit()


@dataclass
class _KeypadEvent:
    key_number: int = 0
    pressed: bool = False
    timestamp: int = 0

    @property
    def released(self) -> bool:
        return not self.pressed


class _KeypadEventQueue:
    def __init__(self, keys: _KeypadKeys, max_events: int = 64) -> None:
        self._keys = keys
        self._max_events = max(1, int(max_events))
        self._queue: deque[_KeypadEvent] = deque()
        self.overflowed: bool = False

    def _enqueue(self, ev: _KeypadEvent) -> None:
        if len(self._queue) >= self._max_events:
            self.overflowed = True
            return
        self._queue.append(ev)

    def get(self) -> _KeypadEvent | None:
        self._keys._scan()
        if not self._queue:
            return None
        ev = self._queue.popleft()
        self._keys._machine.notify_io_activity()
        return ev

    def get_into(self, event: _KeypadEvent) -> bool:
        ev = self.get()
        if ev is None:
            return False
        event.key_number = ev.key_number
        event.pressed = ev.pressed
        event.timestamp = ev.timestamp
        return True

    def clear(self) -> None:
        self._queue.clear()
        self.overflowed = False

    def __len__(self) -> int:
        self._keys._scan()
        return len(self._queue)


class _KeypadKeys:
    """CircuitPython keypad.Keys with accurate hardware debounce window."""

    def __init__(
        self,
        pins: Iterable[Pin],
        *,
        value_when_pressed: bool = False,
        pull: bool = True,
        interval: float = 0.02,
        max_events: int = 64,
    ) -> None:
        self._machine = get_current_machine()
        self._pins: tuple[Pin, ...] = tuple(pins)
        self._value_when_pressed = bool(value_when_pressed)
        self._pull = bool(pull)
        self._interval = max(0.0, float(interval))
        self._deinited = False

        for pin in self._pins:
            self._machine.gpio.claim(pin, "keypad.Keys")

        self.events = _KeypadEventQueue(self, max_events=max_events)
        self._stable_pressed: list[bool] = [False] * len(self._pins)
        self._candidate_pressed: list[bool] = [False] * len(self._pins)
        self._candidate_since_s: list[float] = [self._machine.clock.monotonic()] * len(self._pins)

        # Capture initial hardware state without generating synthetic boot events
        now = self._machine.clock.monotonic()
        for i, pin in enumerate(self._pins):
            lvl = self._machine.gpio.read_pin_level(pin, pull_up=self._pull)
            pressed = (lvl == self._value_when_pressed)
            self._stable_pressed[i] = pressed
            self._candidate_pressed[i] = pressed
            self._candidate_since_s[i] = now

    @property
    def key_count(self) -> int:
        return len(self._pins)

    def _scan(self) -> None:
        if self._deinited:
            return
        now = self._machine.clock.monotonic()
        ts_ms = self._machine.clock.ticks_ms()
        for idx, pin in enumerate(self._pins):
            sw_idx = GPIO_TO_SW_INDEX.get(pin.gpio)
            if sw_idx is not None:
                raw_pressed, raw_changed_s = self._machine.gpio.get_key_raw_pressed(sw_idx, now)
                lvl = (not raw_pressed) if self._pull else False
                cur_pressed = (lvl == self._value_when_pressed)
            else:
                lvl = self._machine.gpio.read_pin_level(pin, pull_up=self._pull)
                cur_pressed = (lvl == self._value_when_pressed)
                raw_changed_s = now

            if cur_pressed != self._candidate_pressed[idx]:
                self._candidate_pressed[idx] = cur_pressed
                self._candidate_since_s[idx] = max(raw_changed_s, self._candidate_since_s[idx])

            if self._candidate_pressed[idx] != self._stable_pressed[idx]:
                elapsed = now - self._candidate_since_s[idx]
                if elapsed >= self._interval:
                    self._stable_pressed[idx] = self._candidate_pressed[idx]
                    self.events._enqueue(
                        _KeypadEvent(
                            key_number=idx,
                            pressed=self._stable_pressed[idx],
                            timestamp=ts_ms,
                        )
                    )

    def reset(self) -> None:
        self.events.clear()
        now = self._machine.clock.monotonic()
        for i in range(len(self._pins)):
            self._stable_pressed[i] = False
            self._candidate_pressed[i] = False
            self._candidate_since_s[i] = now

    def deinit(self) -> None:
        if not self._deinited:
            for pin in self._pins:
                self._machine.gpio.release(pin)
            self._deinited = True


class _I2CDevice:
    """Authentic adafruit_bus_device.i2c_device.I2CDevice implementation."""

    def __init__(
        self,
        i2c: VirtualI2CBus,
        device_address: int,
        probe: bool = True,
    ) -> None:
        self.i2c = i2c
        self.device_address = device_address
        if probe:
            self.__probe_for_device()

    def __probe_for_device(self) -> None:
        while not self.i2c.try_lock():
            pass
        try:
            self.i2c.writeto(self.device_address, b"")
        except OSError as exc:
            raise ValueError(f"No I2C device at address: 0x{self.device_address:x}") from exc
        finally:
            self.i2c.unlock()

    def write(
        self,
        buf: bytes | bytearray | memoryview,
        *,
        start: int = 0,
        end: int | None = None,
    ) -> None:
        self.i2c.writeto(self.device_address, buf, start=start, end=end)

    def readinto(
        self,
        buf: bytearray | memoryview,
        *,
        start: int = 0,
        end: int | None = None,
    ) -> None:
        self.i2c.readfrom_into(self.device_address, buf, start=start, end=end)

    def write_then_readinto(
        self,
        out_buffer: bytes | bytearray | memoryview,
        in_buffer: bytearray | memoryview,
        *,
        out_start: int = 0,
        out_end: int | None = None,
        in_start: int = 0,
        in_end: int | None = None,
    ) -> None:
        self.i2c.writeto_then_readfrom(
            self.device_address,
            out_buffer,
            in_buffer,
            out_start=out_start,
            out_end=out_end,
            in_start=in_start,
            in_end=in_end,
        )

    def __enter__(self) -> _I2CDevice:
        while not self.i2c.try_lock():
            pass
        return self

    def __exit__(self, *args: Any) -> bool:
        self.i2c.unlock()
        return False


class _IS31FL3731Driver:
    """Pure-Python adafruit_is31fl3731.IS31FL3731 driving I2CDevice byte-for-byte."""

    _MODE_REGISTER = 0x00
    _FRAME_REGISTER = 0x01
    _AUTOPLAY1_REGISTER = 0x02
    _AUTOPLAY2_REGISTER = 0x03
    _BLINK_REGISTER = 0x05
    _AUDIOSYNC_REGISTER = 0x06
    _BREATH1_REGISTER = 0x08
    _BREATH2_REGISTER = 0x09
    _SHUTDOWN_REGISTER = 0x0A
    _GAIN_REGISTER = 0x0B
    _ADC_REGISTER = 0x0C

    _CONFIG_BANK = CONFIG_BANK
    _BANK_ADDRESS = 0xFD
    _PICTURE_MODE = 0x00
    _AUTOPLAY_MODE = 0x08
    _AUDIOPLAY_MODE = 0x18

    _ENABLE_OFFSET = 0x00
    _BLINK_OFFSET = 0x12
    _COLOR_OFFSET = 0x24

    width: int = 16
    height: int = 9

    def __init__(
        self,
        i2c: VirtualI2CBus,
        frames: Iterable[int] | None = None,
        address: int = DEFAULT_I2C_ADDRESS,
    ) -> None:
        self.i2c_device = _I2CDevice(i2c, address)
        self._frame: int = 0
        self._init(frames=frames)

    def _i2c_read_reg(self, reg: int, result: bytearray) -> bytearray:
        with self.i2c_device as i2c:
            i2c.write_then_readinto(bytes([reg]), result)
            return result

    def _i2c_write_reg(self, reg: int, data: bytes | bytearray) -> None:
        self._i2c_write_block(bytes([reg]) + bytes(data))

    def _i2c_write_block(self, data: bytes | bytearray) -> None:
        with self.i2c_device as i2c:
            i2c.write(data)

    def _bank(self, bank: int | None = None) -> int | None:
        if bank is None:
            result = bytearray(1)
            return self._i2c_read_reg(self._BANK_ADDRESS, result)[0]
        self._i2c_write_reg(self._BANK_ADDRESS, bytearray([bank]))
        return None

    def _register(
        self,
        bank: int,
        register: int,
        value: int | None = None,
    ) -> int | None:
        self._bank(bank)
        if value is None:
            result = bytearray(1)
            return self._i2c_read_reg(register, result)[0]
        self._i2c_write_reg(register, bytearray([value]))
        return None

    def _mode(self, mode: int | None = None) -> int | None:
        return self._register(self._CONFIG_BANK, self._MODE_REGISTER, mode)

    def _init(self, frames: Iterable[int] | None) -> None:
        self.sleep(True)
        # Clear Function Bank registers 0x00..0x0C (Picture mode, Frame 0, Shutdown=0)
        self._bank(self._CONFIG_BANK)
        self._i2c_write_block(bytes([0] * 14))
        enable_data = bytes([self._ENABLE_OFFSET] + [0xFF] * 18)
        fill_data = bytearray(25)
        for frame in (frames if frames is not None else range(8)):
            self._bank(frame)
            self._i2c_write_block(enable_data)
            for row in range(6):
                fill_data[0] = self._COLOR_OFFSET + row * 24
                self._i2c_write_block(fill_data)
        self._frame = 0
        self.sleep(False)

    def reset(self) -> None:
        self.sleep(True)
        get_current_machine().clock.sleep(0.01)
        self.sleep(False)

    def sleep(self, value: bool) -> int | None:
        return self._register(self._CONFIG_BANK, self._SHUTDOWN_REGISTER, int(not value))

    def frame(self, frame: int | None = None, show: bool = True) -> int | None:
        if frame is None:
            return self._frame
        if not 0 <= frame <= 7:
            raise ValueError("Frame out of range")
        self._frame = frame
        if show:
            self._register(self._CONFIG_BANK, self._FRAME_REGISTER, frame)
        return None

    def fill(self, color: int | None = None, blink: bool | None = None, frame: int | None = None) -> None:
        if frame is None:
            frame = self._frame
        self._bank(frame)
        if color is not None:
            if not 0 <= color <= 255:
                raise ValueError("Color out of range")
            data = bytearray([0] + [color] * 24)
            for row in range(6):
                data[0] = self._COLOR_OFFSET + row * 24
                self._i2c_write_block(data)
        if blink is not None:
            val = 0xFF if blink else 0x00
            self._i2c_write_block(bytes([self._BLINK_OFFSET] + [val] * 18))

    @staticmethod
    def pixel_addr(x: int, y: int) -> int:
        return x + y * 16

    def pixel(
        self,
        x: int,
        y: int,
        color: int | None = None,
        blink: bool | None = None,
        frame: int | None = None,
    ) -> int | None:
        if not (0 <= x < self.width and 0 <= y < self.height):
            return None
        pixel_idx = self.pixel_addr(x, y)
        if color is None and blink is None:
            return self._register(self._frame, self._COLOR_OFFSET + pixel_idx)
        target_frame = self._frame if frame is None else frame
        if color is not None:
            if not 0 <= color <= 255:
                raise ValueError("Brightness or Color out of range (0-255)")
            self._register(target_frame, self._COLOR_OFFSET + pixel_idx, int(color))
        if blink is not None:
            addr, bit = divmod(pixel_idx, 8)
            bits = self._register(target_frame, self._BLINK_OFFSET + addr) or 0
            if blink:
                bits |= 1 << bit
            else:
                bits &= ~(1 << bit)
            self._register(target_frame, self._BLINK_OFFSET + addr, bits)
        return None


class _Keybow2040IS31Driver(_IS31FL3731Driver):
    """Authentic adafruit_is31fl3731.keybow2040.Keybow2040 driver."""

    width = 16
    height = 3

    def pixelrgb(
        self,
        x: int,
        y: int,
        r: int,
        g: int,
        b: int,
        blink: bool | None = None,
        frame: int | None = None,
    ) -> None:
        table_x = (4 * (3 - x)) + y
        super().pixel(table_x, 0, r, blink=blink, frame=frame)
        super().pixel(table_x, 1, g, blink=blink, frame=frame)
        super().pixel(table_x, 2, b, blink=blink, frame=frame)

    @staticmethod
    def pixel_addr(x: int, y: int) -> int:
        return KEYBOW2040_LOOKUP[x][y]


# Standard USB HID Keyboard Usage Table keycodes (matching adafruit_hid.keycode.Keycode)
class _Keycode:
    A = 0x04
    B = 0x05
    C = 0x06
    D = 0x07
    E = 0x08
    F = 0x09
    G = 0x0A
    H = 0x0B
    I = 0x0C
    J = 0x0D
    K = 0x0E
    L = 0x0F
    M = 0x10
    N = 0x11
    O = 0x12
    P = 0x13
    Q = 0x14
    R = 0x15
    S = 0x16
    T = 0x17
    U = 0x18
    V = 0x19
    W = 0x1A
    X = 0x1B
    Y = 0x1C
    Z = 0x1D
    ONE = 0x1E
    TWO = 0x1F
    THREE = 0x20
    FOUR = 0x21
    FIVE = 0x22
    SIX = 0x23
    SEVEN = 0x24
    EIGHT = 0x25
    NINE = 0x26
    ZERO = 0x27
    ENTER = 0x28
    RETURN = 0x28
    ESCAPE = 0x29
    BACKSPACE = 0x2A
    TAB = 0x2B
    SPACE = 0x2C
    SPACEBAR = 0x2C
    MINUS = 0x2D
    EQUALS = 0x2E
    LEFT_BRACKET = 0x2F
    RIGHT_BRACKET = 0x30
    BACKSLASH = 0x31
    POUND = 0x32
    SEMICOLON = 0x33
    QUOTE = 0x34
    GRAVE_ACCENT = 0x35
    COMMA = 0x36
    PERIOD = 0x37
    FORWARD_SLASH = 0x38
    CAPS_LOCK = 0x39
    F1 = 0x3A
    F2 = 0x3B
    F3 = 0x3C
    F4 = 0x3D
    F5 = 0x3E
    F6 = 0x3F
    F7 = 0x40
    F8 = 0x41
    F9 = 0x42
    F10 = 0x43
    F11 = 0x44
    F12 = 0x45
    PRINT_SCREEN = 0x46
    SCROLL_LOCK = 0x47
    PAUSE = 0x48
    INSERT = 0x49
    HOME = 0x4A
    PAGE_UP = 0x4B
    DELETE = 0x4C
    END = 0x4D
    PAGE_DOWN = 0x4E
    RIGHT_ARROW = 0x4F
    LEFT_ARROW = 0x50
    DOWN_ARROW = 0x51
    UP_ARROW = 0x52
    LEFT_CONTROL = 0xE0
    CONTROL = 0xE0
    LEFT_SHIFT = 0xE1
    SHIFT = 0xE1
    LEFT_ALT = 0xE2
    ALT = 0xE2
    OPTION = 0xE2
    LEFT_GUI = 0xE3
    GUI = 0xE3
    WINDOWS = 0xE3
    COMMAND = 0xE3
    RIGHT_CONTROL = 0xE4
    RIGHT_SHIFT = 0xE5
    RIGHT_ALT = 0xE6
    RIGHT_GUI = 0xE7


_KEYCODE_NAMES: dict[int, str] = {}
for _attr_name, _attr_val in list(_Keycode.__dict__.items()):
    if not _attr_name.startswith("_") and isinstance(_attr_val, int):
        _KEYCODE_NAMES.setdefault(_attr_val, _attr_name)


def _names_for_keycodes(keycodes: Iterable[int]) -> list[str]:
    return [_KEYCODE_NAMES.get(int(k), f"0x{int(k):02X}") for k in keycodes]


class _HIDKeyboard:
    """Virtual adafruit_hid.keyboard.Keyboard capturing emitted reports."""

    def __init__(self, devices: Iterable[VirtualHIDDevice]) -> None:
        self._machine = get_current_machine()
        self._device: VirtualHIDDevice | None = None
        for dev in devices:
            if getattr(dev, "usage_page", None) == 0x01 and getattr(dev, "usage", None) == 0x06:
                self._device = dev
                break
        if self._device is None:
            raise ValueError("Could not find matching HID keyboard device.")
        self._held: list[int] = []

    def press(self, *keycodes: int) -> None:
        codes = [int(k) for k in keycodes]
        for k in codes:
            if k not in self._held:
                self._held.append(k)
        self._machine.usb_hid.record_event("press", codes, _names_for_keycodes(codes))
        self._device.send_report(bytes(self._held[:8]))

    def release(self, *keycodes: int) -> None:
        codes = [int(k) for k in keycodes]
        for k in codes:
            if k in self._held:
                self._held.remove(k)
        self._machine.usb_hid.record_event("release", codes, _names_for_keycodes(codes))
        self._device.send_report(bytes(self._held[:8]))

    def release_all(self) -> None:
        released = list(self._held)
        self._held.clear()
        self._machine.usb_hid.record_event("release_all", released, _names_for_keycodes(released))
        self._device.send_report(b"\x00" * 8)

    def send(self, *keycodes: int) -> None:
        codes = [int(k) for k in keycodes]
        self._machine.usb_hid.record_event("send", codes, _names_for_keycodes(codes))
        self._device.send_report(bytes(codes[:8]))
        self._device.send_report(b"\x00" * 8)


# ---------------------------------------------------------------------------
# MIT-compatible PMK (Pimoroni Mechanical Keypad) implementation driving
# genuine digitalio switches and adafruit_is31fl3731.keybow2040 I2C LEDs
# ---------------------------------------------------------------------------

def _pmk_hsv_to_rgb(h: float, s: float, v: float) -> tuple[int, int, int]:
    """Convert HSV (0..1) to RGB tuple (0..255), matching pmk.hsv_to_rgb."""
    h = h % 1.0
    if s == 0.0:
        c = int(v * 255)
        return (c, c, c)
    i = int(h * 6.0)
    f = (h * 6.0) - i
    p = int(255 * v * (1.0 - s))
    q = int(255 * v * (1.0 - s * f))
    t = int(255 * v * (1.0 - s * (1.0 - f)))
    v_int = int(255 * v)
    i %= 6
    if i == 0:
        return (v_int, t, p)
    if i == 1:
        return (q, v_int, p)
    if i == 2:
        return (p, v_int, t)
    if i == 3:
        return (p, q, v_int)
    if i == 4:
        return (t, p, v_int)
    return (v_int, p, q)


class _PMKGPIOSwitches:
    def __init__(self, pins: Iterable[Pin]) -> None:
        self._switches: list[_DigitalInOut] = []
        for pin in pins:
            sw = _DigitalInOut(pin)
            sw.direction = _Direction.INPUT
            sw.pull = _Pull.UP
            self._switches.append(sw)

    def num_switches(self) -> int:
        return len(self._switches)

    def switch_state(self, idx: int) -> bool:
        return not self._switches[idx].value


class _PMKKeybow2040Display:
    def __init__(self, i2c: VirtualI2CBus) -> None:
        self._pixels = _Keybow2040IS31Driver(i2c)

    def set_pixel(self, idx: int, r: int, g: int, b: int) -> None:
        self._pixels.pixelrgb(idx % 4, idx // 4, int(r), int(g), int(b))


class _PMKPlatformBase:
    def set_pixel(self, idx: int, r: int, g: int, b: int) -> None:
        self._display.set_pixel(idx, r, g, b)

    def num_keys(self) -> int:
        return self._switches.num_switches()

    def switch_state(self, idx: int) -> bool:
        return self._switches.switch_state(idx)

    def i2c(self) -> VirtualI2CBus:
        return self._i2c


class _PMKPlatformKeybow2040(_PMKPlatformBase):
    def __init__(self) -> None:
        pins = [BOARD_PINS[f"SW{i}"] for i in range(16)]
        self._i2c = get_current_machine().i2c_bus
        self._switches = _PMKGPIOSwitches(pins)
        self._display = _PMKKeybow2040Display(self._i2c)


def _invoke_pmk_callback(fn: Callable[..., Any], key: _PMKKey) -> None:
    try:
        params = len(inspect.signature(fn).parameters)
    except (TypeError, ValueError):
        params = 1
    if params >= 2:
        fn(key, key.pressed)
    else:
        fn(key)


class _PMKKey:
    def __init__(self, number: int, hardware: _PMKPlatformBase) -> None:
        self.number = number
        self.hardware = hardware
        self.x = number % 4
        self.y = number // 4
        self.state = False
        self.last_state = False
        self.pressed = False
        self.held = False
        self.hold_time = 0.75
        self.debounce = 0.015
        self.time_of_last_press = 0.0
        self.time_since_last_press = 0.0
        self._last_raw_state = False
        self._last_raw_change = 0.0
        self._rgb: list[int] = [0, 0, 0]
        self.lit = False
        self.led_off_on_release = False
        self.press_function: Callable[..., Any] | None = None
        self.release_function: Callable[..., Any] | None = None
        self.hold_function: Callable[..., Any] | None = None
        self._hold_fired = False

    @property
    def rgb(self) -> list[int]:
        return self._rgb

    @rgb.setter
    def rgb(self, color: Iterable[int]) -> None:
        r, g, b = (int(c) for c in color)
        self.set_led(r, g, b)

    def set_led(self, r: int, g: int, b: int) -> None:
        r = max(0, min(255, int(r)))
        g = max(0, min(255, int(g)))
        b = max(0, min(255, int(b)))
        self._rgb = [r, g, b]
        self.lit = any(self._rgb)
        self.hardware.set_pixel(self.number, r, g, b)

    def led_on(self) -> None:
        self.lit = True
        self.hardware.set_pixel(self.number, *self._rgb)

    def led_off(self) -> None:
        self.lit = False
        self.hardware.set_pixel(self.number, 0, 0, 0)

    def toggle_led(self) -> None:
        if self.lit:
            self.led_off()
        else:
            self.led_on()

    def update(self) -> None:
        now = get_current_machine().clock.monotonic()
        raw = bool(self.hardware.switch_state(self.number))
        if raw != self._last_raw_state:
            self._last_raw_state = raw
            self._last_raw_change = now

        if raw != self.state and (now - self._last_raw_change) >= self.debounce:
            self.last_state = self.state
            self.state = raw
            self.pressed = raw
            if raw:
                self.time_of_last_press = now
                self.held = False
                self._hold_fired = False
                if self.press_function is not None:
                    _invoke_pmk_callback(self.press_function, self)
            else:
                self.held = False
                self._hold_fired = False
                if self.led_off_on_release:
                    self.led_off()
                if self.release_function is not None:
                    _invoke_pmk_callback(self.release_function, self)
        else:
            self.last_state = self.state

        if self.state:
            self.time_since_last_press = now - self.time_of_last_press
            if self.time_since_last_press >= self.hold_time and not self._hold_fired:
                self.held = True
                self._hold_fired = True
                if self.hold_function is not None:
                    _invoke_pmk_callback(self.hold_function, self)


class _PMK:
    def __init__(self, hardware: _PMKPlatformBase) -> None:
        self.hardware = hardware
        self.keys: list[_PMKKey] = [_PMKKey(i, hardware) for i in range(hardware.num_keys())]
        self.time_of_last_press = get_current_machine().clock.monotonic()
        self.time_since_last_press = 0.0
        self.led_sleep_enabled = False
        self.led_sleep_time = 60.0
        self.sleeping = False
        self.was_asleep = False
        self.last_led_states: list[list[int]] | None = None
        self.rotation = 0

    def update(self) -> None:
        now = get_current_machine().clock.monotonic(trigger_poll=True)
        for key in self.keys:
            key.update()

        if self.any_pressed():
            self.time_of_last_press = now
            self.sleeping = False

        self.time_since_last_press = now - self.time_of_last_press

        if self.led_sleep_enabled and not self.sleeping:
            if self.time_since_last_press > self.led_sleep_time:
                self.sleeping = True
                self.last_led_states = [k.rgb[:] if k.lit else [0, 0, 0] for k in self.keys]
                self.set_all(0, 0, 0)
                self.was_asleep = True

        if not self.sleeping and self.was_asleep and self.last_led_states is not None:
            for idx, key in enumerate(self.keys):
                key.set_led(*self.last_led_states[idx])
            self.was_asleep = False

    def set_led(self, number: int, r: int, g: int, b: int) -> None:
        self.keys[number].set_led(r, g, b)

    def set_all(self, r: int, g: int, b: int) -> None:
        if not self.sleeping:
            for key in self.keys:
                key.set_led(r, g, b)
        else:
            for key in self.keys:
                key.led_off()

    def get_states(self) -> list[bool]:
        return [key.state for key in self.keys]

    def get_pressed(self) -> list[int]:
        return [key.number for key in self.keys if key.state]

    def any_pressed(self) -> bool:
        return any(key.state for key in self.keys)

    def none_pressed(self) -> bool:
        return not self.any_pressed()

    def on_press(self, key: _PMKKey, handler: Callable[..., Any] | None = None) -> Any:
        def _attach(fn: Callable[..., Any]) -> Callable[..., Any]:
            key.press_function = fn
            return fn
        return _attach(handler) if handler is not None else _attach

    def on_release(self, key: _PMKKey, handler: Callable[..., Any] | None = None) -> Any:
        def _attach(fn: Callable[..., Any]) -> Callable[..., Any]:
            key.release_function = fn
            return fn
        return _attach(handler) if handler is not None else _attach

    def on_hold(self, key: _PMKKey, handler: Callable[..., Any] | None = None) -> Any:
        def _attach(fn: Callable[..., Any]) -> Callable[..., Any]:
            key.hold_function = fn
            return fn
        return _attach(handler) if handler is not None else _attach


def _build_shim_modules() -> dict[str, types.ModuleType]:
    mods: dict[str, types.ModuleType] = {}

    mods["time"] = _VirtualTimeModule()
    mods["board"] = _DynamicBoardModule()

    busio_mod = types.ModuleType("busio")
    busio_mod.I2C = lambda scl, sda, frequency=400000: get_current_machine().i2c_bus
    mods["busio"] = busio_mod

    digitalio_mod = types.ModuleType("digitalio")
    digitalio_mod.DigitalInOut = _DigitalInOut
    digitalio_mod.Direction = _Direction
    digitalio_mod.Pull = _Pull
    mods["digitalio"] = digitalio_mod

    keypad_mod = types.ModuleType("keypad")
    keypad_mod.Keys = _KeypadKeys
    keypad_mod.Event = _KeypadEvent
    keypad_mod.EventQueue = _KeypadEventQueue
    mods["keypad"] = keypad_mod

    mods["usb_cdc"] = _DynamicUsbCdcModule()
    mods["usb_hid"] = _DynamicUsbHidModule()
    mods["storage"] = _DynamicStorageModule()
    mods["supervisor"] = _DynamicSupervisorModule()

    micropython_mod = types.ModuleType("micropython")
    micropython_mod.const = lambda x: x
    mods["micropython"] = micropython_mod

    abd_pkg = types.ModuleType("adafruit_bus_device")
    abd_pkg.__path__ = []
    abd_i2c = types.ModuleType("adafruit_bus_device.i2c_device")
    abd_i2c.I2CDevice = _I2CDevice
    abd_pkg.i2c_device = abd_i2c
    mods["adafruit_bus_device"] = abd_pkg
    mods["adafruit_bus_device.i2c_device"] = abd_i2c

    is31_pkg = types.ModuleType("adafruit_is31fl3731")
    is31_pkg.__path__ = []
    is31_pkg.IS31FL3731 = _IS31FL3731Driver
    is31_kb = types.ModuleType("adafruit_is31fl3731.keybow2040")
    is31_kb.Keybow2040 = _Keybow2040IS31Driver
    is31_pkg.keybow2040 = is31_kb
    mods["adafruit_is31fl3731"] = is31_pkg
    mods["adafruit_is31fl3731.keybow2040"] = is31_kb

    hid_pkg = types.ModuleType("adafruit_hid")
    hid_pkg.__path__ = []
    hid_kbd = types.ModuleType("adafruit_hid.keyboard")
    hid_kbd.Keyboard = _HIDKeyboard
    hid_kc = types.ModuleType("adafruit_hid.keycode")
    hid_kc.Keycode = _Keycode
    hid_pkg.keyboard = hid_kbd
    hid_pkg.keycode = hid_kc
    mods["adafruit_hid"] = hid_pkg
    mods["adafruit_hid.keyboard"] = hid_kbd
    mods["adafruit_hid.keycode"] = hid_kc

    pmk_pkg = types.ModuleType("pmk")
    pmk_pkg.__path__ = []
    pmk_pkg.PMK = _PMK
    pmk_pkg.Key = _PMKKey
    pmk_pkg.hsv_to_rgb = _pmk_hsv_to_rgb
    pmk_pkg.number_to_xy = lambda n: (n % 4, n // 4)
    pmk_pkg.xy_to_number = lambda x, y: (y * 4) + x

    pmk_plat = types.ModuleType("pmk.platform")
    pmk_plat.__path__ = []
    pmk_plat.PMK = _PMKPlatformBase

    pmk_disp = types.ModuleType("pmk.platform.display")
    pmk_disp.__path__ = []
    pmk_disp_kb = types.ModuleType("pmk.platform.display.keybow2040")
    pmk_disp_kb.Keybow2040 = _PMKKeybow2040Display
    pmk_disp.keybow2040 = pmk_disp_kb

    pmk_sw = types.ModuleType("pmk.platform.switches")
    pmk_sw.__path__ = []
    pmk_sw_gpio = types.ModuleType("pmk.platform.switches.gpio")
    pmk_sw_gpio.GPIO = _PMKGPIOSwitches
    pmk_sw.gpio = pmk_sw_gpio

    pmk_plat_kb = types.ModuleType("pmk.platform.keybow2040")
    pmk_plat_kb.Keybow2040 = _PMKPlatformKeybow2040

    pmk_plat.display = pmk_disp
    pmk_plat.switches = pmk_sw
    pmk_plat.keybow2040 = pmk_plat_kb
    pmk_pkg.platform = pmk_plat

    mods["pmk"] = pmk_pkg
    mods["pmk.platform"] = pmk_plat
    mods["pmk.platform.display"] = pmk_disp
    mods["pmk.platform.display.keybow2040"] = pmk_disp_kb
    mods["pmk.platform.switches"] = pmk_sw
    mods["pmk.platform.switches.gpio"] = pmk_sw_gpio
    mods["pmk.platform.keybow2040"] = pmk_plat_kb

    return mods


def acquire_cp_shims() -> None:
    """Install CircuitPython shims into sys.modules using refcounting."""
    global _SANDBOX_REFCOUNT, _SHIM_MODULE_CACHE
    with _SANDBOX_LOCK:
        if _SANDBOX_REFCOUNT == 0:
            if _SHIM_MODULE_CACHE is None:
                _SHIM_MODULE_CACHE = _build_shim_modules()
            _SAVED_MODULES.clear()
            for name, mod in _SHIM_MODULE_CACHE.items():
                if name in sys.modules:
                    _SAVED_MODULES[name] = sys.modules[name]
                sys.modules[name] = mod
        _SANDBOX_REFCOUNT += 1


def release_cp_shims() -> None:
    """Restore sys.modules cleanly once the last active emulator context exits."""
    global _SANDBOX_REFCOUNT
    with _SANDBOX_LOCK:
        if _SANDBOX_REFCOUNT <= 0:
            return
        _SANDBOX_REFCOUNT -= 1
        if _SANDBOX_REFCOUNT == 0 and _SHIM_MODULE_CACHE is not None:
            for name in _SHIM_MODULE_CACHE:
                if name in _SAVED_MODULES:
                    sys.modules[name] = _SAVED_MODULES[name]
                else:
                    sys.modules.pop(name, None)
            _SAVED_MODULES.clear()
