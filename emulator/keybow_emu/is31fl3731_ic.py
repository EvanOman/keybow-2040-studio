"""Register-accurate IS31FL3731 I2C charlieplex LED driver emulation for Keybow 2040.

Implements the ISSI IS31FL3731 144-LED matrix controller at default I2C address 0x74:
- Command Register (0xFD) for selecting Picture Frame Banks 0x00..0x07 or Function Bank 0x0B.
- Per-frame 18-byte LED Control/Enable (0x00..0x11), 18-byte Blink Control (0x12..0x23),
  and 144-byte PWM (0x24..0xB3) register files.
- Function Bank (0x0B) registers: Mode (0x00), Picture Display Frame (0x01),
  AutoPlay 1/2 (0x02/0x03), Display Option (0x05), Audio Sync (0x06),
  Breath Control 1/2 (0x08/0x09), Shutdown (0x0A, power-on default 0x00 = shutdown),
  AGC Control (0x0B), Audio ADC Rate (0x0C).
- Verified Pimoroni Keybow 2040 charlieplex address mapping from
  adafruit_is31fl3731.keybow2040.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Any

DEFAULT_I2C_ADDRESS = 0x74

# Register & bank constants from the IS31FL3731 datasheet
COMMAND_REGISTER = 0xFD
CONFIG_BANK = 0x0B
NUM_FRAMES = 8

ENABLE_OFFSET = 0x00
ENABLE_LEN = 18
BLINK_OFFSET = 0x12
BLINK_LEN = 18
PWM_OFFSET = 0x24
PWM_LEN = 144
FRAME_REG_END = PWM_OFFSET + PWM_LEN  # 0xB4

MODE_REGISTER = 0x00
FRAME_REGISTER = 0x01
AUTOPLAY1_REGISTER = 0x02
AUTOPLAY2_REGISTER = 0x03
DISPLAY_OPTION_REGISTER = 0x05
AUDIOSYNC_REGISTER = 0x06
BREATH1_REGISTER = 0x08
BREATH2_REGISTER = 0x09
SHUTDOWN_REGISTER = 0x0A
GAIN_REGISTER = 0x0B
ADC_REGISTER = 0x0C
CONFIG_REG_LEN = 13

# Verified Keybow 2040 charlieplex lookup table (R, G, B PWM offsets in 0..143)
# Indexed by table_idx = (4 * (3 - x)) + y for pixelrgb(x, y, r, g, b),
# where firmware/PMK calls pixelrgb(hw_index % 4, hw_index // 4, r, g, b).
KEYBOW2040_LOOKUP: tuple[tuple[int, int, int], ...] = (
    (120, 88, 104),  # table_idx 0  -> SW3  (row 0, col 0 at rot=0)
    (136, 40, 72),   # table_idx 1  -> SW7  (row 0, col 1 at rot=0)
    (112, 80, 96),   # table_idx 2  -> SW11 (row 0, col 2 at rot=0)
    (128, 32, 64),   # table_idx 3  -> SW15 (row 0, col 3 at rot=0)
    (121, 89, 105),  # table_idx 4  -> SW2  (row 1, col 0 at rot=0)
    (137, 41, 73),   # table_idx 5  -> SW6  (row 1, col 1 at rot=0)
    (113, 81, 97),   # table_idx 6  -> SW10 (row 1, col 2 at rot=0)
    (129, 33, 65),   # table_idx 7  -> SW14 (row 1, col 3 at rot=0)
    (122, 90, 106),  # table_idx 8  -> SW1  (row 2, col 0 at rot=0)
    (138, 25, 74),   # table_idx 9  -> SW5  (row 2, col 1 at rot=0)
    (114, 82, 98),   # table_idx 10 -> SW9  (row 2, col 2 at rot=0)
    (130, 17, 66),   # table_idx 11 -> SW13 (row 2, col 3 at rot=0)
    (123, 91, 107),  # table_idx 12 -> SW0  (row 3, col 0 at rot=0)
    (139, 26, 75),   # table_idx 13 -> SW4  (row 3, col 1 at rot=0)
    (115, 83, 99),   # table_idx 14 -> SW8  (row 3, col 2 at rot=0)
    (131, 18, 67),   # table_idx 15 -> SW12 (row 3, col 3 at rot=0)
)


def hw_index_to_table_index(hw_index: int) -> int:
    """Convert Keybow 2040 hardware switch index (0..15) to KEYBOW2040_LOOKUP index."""
    if not 0 <= hw_index <= 15:
        raise ValueError(f"hw_index must be in 0..15, got {hw_index}")
    x = hw_index % 4
    y = hw_index // 4
    return (4 * (3 - x)) + y


def hw_index_to_charlieplex_rgb(hw_index: int) -> tuple[int, int, int]:
    """Return (r_addr, g_addr, b_addr) IS31FL3731 LED offsets (0..143) for SW<hw_index>."""
    return KEYBOW2040_LOOKUP[hw_index_to_table_index(hw_index)]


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
    raise ValueError(f"rotation must be 0, 90, 180, or 270, got {rotation}")


def hw_index_to_ui_index(hw_index: int, rotation: int = 0) -> int:
    """Map physical Keybow 2040 HW index (SW0..SW15) to UI row-major index (0..15)."""
    if not 0 <= hw_index <= 15:
        raise ValueError(f"hw_index must be in 0..15, got {hw_index}")
    col0 = hw_index // 4
    row0 = 3 - (hw_index % 4)
    row, col = _rotate_coord(row0, col0, rotation)
    return row * 4 + col


def ui_index_to_hw_index(ui_index: int, rotation: int = 0) -> int:
    """Map UI row-major index (0..15) back to physical Keybow 2040 HW index (SW0..SW15)."""
    if not 0 <= ui_index <= 15:
        raise ValueError(f"ui_index must be in 0..15, got {ui_index}")
    row = ui_index // 4
    col = ui_index % 4
    inv_rot = (360 - (rotation % 360)) % 360
    row0, col0 = _rotate_coord(row, col, inv_rot)
    return col0 * 4 + (3 - row0)


@dataclass(frozen=True)
class I2CTransaction:
    """Recorded low-level I2C transaction against the IS31FL3731 chip."""

    seq: int
    op: str  # "write" | "write_read" | "read"
    bank: int
    reg: int | None
    data: bytes
    read_data: bytes = b""


class _FrameBank:
    """Register memory for one of the 8 IS31FL3731 picture frames."""

    __slots__ = ("enable", "blink", "pwm")

    def __init__(self) -> None:
        self.enable = bytearray(ENABLE_LEN)  # 0x00..0x11 (all disabled at power-on)
        self.blink = bytearray(BLINK_LEN)    # 0x12..0x23
        self.pwm = bytearray(PWM_LEN)        # 0x24..0xB3

    def write_reg(self, reg: int, val: int) -> None:
        val &= 0xFF
        if ENABLE_OFFSET <= reg < ENABLE_OFFSET + ENABLE_LEN:
            self.enable[reg - ENABLE_OFFSET] = val
        elif BLINK_OFFSET <= reg < BLINK_OFFSET + BLINK_LEN:
            self.blink[reg - BLINK_OFFSET] = val
        elif PWM_OFFSET <= reg < FRAME_REG_END:
            self.pwm[reg - PWM_OFFSET] = val

    def read_reg(self, reg: int) -> int:
        if ENABLE_OFFSET <= reg < ENABLE_OFFSET + ENABLE_LEN:
            return self.enable[reg - ENABLE_OFFSET]
        if BLINK_OFFSET <= reg < BLINK_OFFSET + BLINK_LEN:
            return self.blink[reg - BLINK_OFFSET]
        if PWM_OFFSET <= reg < FRAME_REG_END:
            return self.pwm[reg - PWM_OFFSET]
        return 0x00

    def is_led_enabled(self, led_idx: int) -> bool:
        if not 0 <= led_idx < PWM_LEN:
            return False
        byte_idx, bit_idx = divmod(led_idx, 8)
        return bool((self.enable[byte_idx] >> bit_idx) & 0x01)


class IS31FL3731Chip:
    """Register-accurate ISSI IS31FL3731 I2C LED matrix controller at 0x74."""

    def __init__(
        self,
        address: int = DEFAULT_I2C_ADDRESS,
        tx_log_limit: int = 2048,
    ) -> None:
        self.address = address
        self._tx_log_limit = max(0, int(tx_log_limit))
        self.reset()

    def reset(self) -> None:
        """Reset chip to power-on default state (shutdown=0, all LEDs disabled & PWM=0)."""
        self.active_bank: int = 0x00
        self.frames: list[_FrameBank] = [_FrameBank() for _ in range(NUM_FRAMES)]
        # Function bank 0x0B registers 0x00..0x0C; Shutdown (0x0A) defaults to 0x00 (shutdown!)
        self.config_regs = bytearray(CONFIG_REG_LEN)
        self._last_reg: int = 0x00
        self.tx_count: int = 0
        self.tx_log: deque[I2CTransaction] = deque(maxlen=self._tx_log_limit or None)

    def _record_tx(
        self,
        op: str,
        bank: int,
        reg: int | None,
        data: bytes,
        read_data: bytes = b"",
    ) -> None:
        self.tx_count += 1
        if self._tx_log_limit > 0:
            self.tx_log.append(
                I2CTransaction(
                    seq=self.tx_count,
                    op=op,
                    bank=bank,
                    reg=reg,
                    data=bytes(data),
                    read_data=bytes(read_data),
                )
            )

    def _write_register_byte(self, reg: int, val: int) -> None:
        reg &= 0xFF
        val &= 0xFF
        if reg == COMMAND_REGISTER:
            self.active_bank = val
            return
        if self.active_bank == CONFIG_BANK:
            if 0 <= reg < CONFIG_REG_LEN:
                self.config_regs[reg] = val
            return
        if 0 <= self.active_bank < NUM_FRAMES:
            self.frames[self.active_bank].write_reg(reg, val)

    def _read_register_byte(self, reg: int) -> int:
        reg &= 0xFF
        if reg == COMMAND_REGISTER:
            return self.active_bank
        if self.active_bank == CONFIG_BANK:
            if 0 <= reg < CONFIG_REG_LEN:
                return self.config_regs[reg]
            return 0x00
        if 0 <= self.active_bank < NUM_FRAMES:
            return self.frames[self.active_bank].read_reg(reg)
        return 0x00

    def write(self, data: bytes | bytearray | memoryview) -> None:
        """Process an I2C write transaction: first byte is register address, rest auto-increment."""
        raw = bytes(data)
        bank_before = self.active_bank
        if not raw:
            self._record_tx("write", bank_before, None, b"")
            return

        start_reg = raw[0]
        self._last_reg = start_reg
        payload = raw[1:]

        if start_reg == COMMAND_REGISTER:
            if payload:
                self.active_bank = payload[0] & 0xFF
            self._record_tx("write", bank_before, start_reg, payload)
            return

        for offset, byte_val in enumerate(payload):
            self._write_register_byte((start_reg + offset) & 0xFF, byte_val)

        if payload:
            self._last_reg = (start_reg + len(payload)) & 0xFF

        self._record_tx("write", bank_before, start_reg, payload)

    def readinto(self, in_buf: bytearray | memoryview) -> None:
        """Read sequential registers starting from the last addressed register."""
        bank_before = self.active_bank
        start_reg = self._last_reg
        for i in range(len(in_buf)):
            in_buf[i] = self._read_register_byte((start_reg + i) & 0xFF)
        self._last_reg = (start_reg + len(in_buf)) & 0xFF
        self._record_tx("read", bank_before, start_reg, b"", bytes(in_buf))

    def write_then_readinto(
        self,
        out_buf: bytes | bytearray | memoryview,
        in_buf: bytearray | memoryview,
    ) -> None:
        """Process an I2C repeated-start write-then-read transaction."""
        out_raw = bytes(out_buf)
        bank_before = self.active_bank
        if not out_raw:
            self.readinto(in_buf)
            return

        start_reg = out_raw[0]
        if len(out_raw) > 1:
            if start_reg == COMMAND_REGISTER:
                self.active_bank = out_raw[1] & 0xFF
            else:
                for offset, byte_val in enumerate(out_raw[1:]):
                    self._write_register_byte((start_reg + offset) & 0xFF, byte_val)

        for i in range(len(in_buf)):
            in_buf[i] = self._read_register_byte((start_reg + i) & 0xFF)
        self._last_reg = (start_reg + len(in_buf)) & 0xFF
        self._record_tx("write_read", bank_before, start_reg, out_raw[1:], bytes(in_buf))

    @property
    def shutdown_register(self) -> int:
        """Raw value of Function Bank Shutdown register 0x0A (0 = shutdown, 1 = normal)."""
        return self.config_regs[SHUTDOWN_REGISTER] & 0x01

    @property
    def is_in_shutdown(self) -> bool:
        """True when chip is in software shutdown (register 0x0A == 0)."""
        return self.shutdown_register == 0

    @property
    def display_frame(self) -> int:
        """Active Picture Display Frame selected in Function Bank register 0x01 (0..7)."""
        return self.config_regs[FRAME_REGISTER] & 0x07

    @property
    def mode(self) -> int:
        """Configuration Mode register 0x00."""
        return self.config_regs[MODE_REGISTER]

    def decode_keybow_leds(self, frame: int | None = None) -> list[tuple[int, int, int]]:
        """Decode all 16 Keybow 2040 RGB LEDs (HW index 0..15) straight from chip registers.

        Hardware-accurate gating:
        - If Shutdown register 0x0A == 0, ALL LEDs are dark (0, 0, 0).
        - Uses Picture Display Frame (reg 0x01) unless an explicit frame 0..7 is requested.
        - Any channel whose LED Enable bit (0x00..0x11) is 0 outputs 0 regardless of PWM.
        """
        if self.is_in_shutdown:
            return [(0, 0, 0)] * 16

        target_frame = self.display_frame if frame is None else (frame & 0x07)
        bank = self.frames[target_frame]
        leds: list[tuple[int, int, int]] = []
        for hw_idx in range(16):
            r_addr, g_addr, b_addr = hw_index_to_charlieplex_rgb(hw_idx)
            r = bank.pwm[r_addr] if bank.is_led_enabled(r_addr) else 0
            g = bank.pwm[g_addr] if bank.is_led_enabled(g_addr) else 0
            b = bank.pwm[b_addr] if bank.is_led_enabled(b_addr) else 0
            leds.append((r, g, b))
        return leds

    def get_register_snapshot(self) -> dict[str, Any]:
        """Return an inspection snapshot of key IS31FL3731 registers and counts."""
        disp_idx = self.display_frame
        disp_bank = self.frames[disp_idx]
        enabled_count = sum(bin(byte).count("1") for byte in disp_bank.enable)
        nonzero_pwm_count = sum(1 for val in disp_bank.pwm if val > 0)
        blink_count = sum(bin(byte).count("1") for byte in disp_bank.blink)
        return {
            "address": self.address,
            "active_bank": self.active_bank,
            "display_frame": disp_idx,
            "shutdown": self.is_in_shutdown,
            "shutdown_reg": self.shutdown_register,
            "mode": self.mode,
            "autoplay1": self.config_regs[AUTOPLAY1_REGISTER],
            "autoplay2": self.config_regs[AUTOPLAY2_REGISTER],
            "display_option": self.config_regs[DISPLAY_OPTION_REGISTER],
            "audio_sync": self.config_regs[AUDIOSYNC_REGISTER],
            "breath1": self.config_regs[BREATH1_REGISTER],
            "breath2": self.config_regs[BREATH2_REGISTER],
            "enabled_led_count": enabled_count,
            "blink_led_count": blink_count,
            "nonzero_pwm_count": nonzero_pwm_count,
            "tx_count": self.tx_count,
            "frame_pwm_sums": [sum(f.pwm) for f in self.frames],
        }
