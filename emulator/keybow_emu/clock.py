"""Dual-mode monotonic clock for deterministic headless and real-time emulation."""

from __future__ import annotations

import threading
import time
from typing import Callable

# CircuitPython supervisor.ticks_ms() wraps at 2^29
TICKS_PERIOD = 1 << 29
TICKS_MAX = TICKS_PERIOD - 1


class VirtualClock:
    """Monotonic clock supporting deterministic virtual time and wall-clock real time.

    - realtime=True: backed by time.monotonic() and interruptible time.sleep().
    - realtime=False: backed by an explicit virtual timestamp controlled via advance()
      and cooperative yield hooks so infinite firmware loops step deterministically.
    """

    def __init__(self, realtime: bool = False, start_s: float = 0.0) -> None:
        self.realtime = bool(realtime)
        self._lock = threading.Lock()
        self._base_wall = time.monotonic()
        self._virtual_s = float(start_s)
        self._sleep_hook: Callable[[float], None] | None = None
        self._poll_hook: Callable[[], None] | None = None
        self._stop_event = threading.Event()

    def set_hooks(
        self,
        *,
        sleep_hook: Callable[[float], None] | None = None,
        poll_hook: Callable[[], None] | None = None,
    ) -> None:
        """Install cooperative scheduler hooks used by Keybow2040Machine."""
        with self._lock:
            self._sleep_hook = sleep_hook
            self._poll_hook = poll_hook

    def signal_stop(self) -> None:
        """Wake any sleeping real-time wait immediately."""
        self._stop_event.set()

    def reset_stop(self) -> None:
        self._stop_event.clear()

    def monotonic(self, *, trigger_poll: bool = False) -> float:
        """Return monotonic seconds (virtual or real)."""
        if trigger_poll:
            hook = self._poll_hook
            if hook is not None:
                hook()
        if self.realtime:
            return (time.monotonic() - self._base_wall) + self._virtual_s
        with self._lock:
            return self._virtual_s

    def monotonic_ns(self, *, trigger_poll: bool = False) -> int:
        return int(self.monotonic(trigger_poll=trigger_poll) * 1_000_000_000)

    def ticks_ms(self, *, trigger_poll: bool = False) -> int:
        """Return CircuitPython-compatible 29-bit wrapping millisecond ticks."""
        return int(self.monotonic(trigger_poll=trigger_poll) * 1000.0) & TICKS_MAX

    def advance(self, dt_s: float) -> float:
        """Advance virtual time by dt_s seconds (non-negative)."""
        if dt_s < 0:
            raise ValueError(f"dt_s must be >= 0, got {dt_s}")
        with self._lock:
            self._virtual_s += float(dt_s)
            return self._virtual_s

    def set_virtual_time(self, t_s: float) -> float:
        with self._lock:
            self._virtual_s = max(self._virtual_s, float(t_s))
            return self._virtual_s

    def sleep(self, seconds: float) -> None:
        """Sleep for `seconds` using either real-time slices or virtual cooperative hook."""
        dt = max(0.0, float(seconds))
        hook = self._sleep_hook
        if hook is not None:
            hook(dt)
            return
        if self.realtime:
            end = time.monotonic() + dt
            while not self._stop_event.is_set():
                remaining = end - time.monotonic()
                if remaining <= 0:
                    break
                self._stop_event.wait(min(remaining, 0.01))
        else:
            self.advance(dt)
