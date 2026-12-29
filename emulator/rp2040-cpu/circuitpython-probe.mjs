/**
 * Empirical RP2040 CPU-level probe for upstream Adafruit CircuitPython
 * `pimoroni_keybow2040` UF2 images running on rp2040js.
 *
 * Strictly truthful instrumentation:
 * - Never fabricates USB CDC, REPL, or I2C activity.
 * - Captures exact instruction count, simulated time, PC progression,
 *   memory regions visited, peripheral read/write telemetry, rp2040js
 *   unimplemented-peripheral warnings, USB enumeration state, UART0 bytes,
 *   and IS31FL3731 (0x74) register state.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RP2040, USBCDC } from 'rp2040js';
import { IS31FL3731_DEFAULT_ADDR, IS31FL3731Peripheral } from './is31fl3731-i2c.mjs';
import {
  hwIndexToGpio,
  KEYBOW_GPIO_SCL,
  KEYBOW_GPIO_SDA,
  KEYBOW_GPIO_USER_SW,
} from './keybow-arm-selftest.mjs';
import {
  RP2040_FLASH_BASE,
  bootromBufferToUint32,
  installMinimalFlashBootStub,
  loadUF2IntoRP2040,
  parseBootromTs,
  parseUF2,
} from './uf2-loader.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CACHE_DIR = path.join(__dirname, '.uf2-cache');

export const DEFAULT_CIRCUITPYTHON_VERSION = '9.2.9';
export const DEFAULT_CIRCUITPYTHON_FILENAME = `adafruit-circuitpython-pimoroni_keybow2040-en_US-${DEFAULT_CIRCUITPYTHON_VERSION}.uf2`;
export const DEFAULT_CIRCUITPYTHON_URL = `https://downloads.circuitpython.org/bin/pimoroni_keybow2040/en_US/${DEFAULT_CIRCUITPYTHON_FILENAME}`;
export const DEFAULT_BOOTROM_TS_URL =
  'https://raw.githubusercontent.com/wokwi/rp2040js/main/demo/bootrom.ts';

/**
 * Download a file into the gitignored `.uf2-cache/` directory if not already present.
 */
export async function ensureCachedFile(url, destPath) {
  if (fs.existsSync(destPath)) {
    return destPath;
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${resp.status} ${resp.statusText}`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return destPath;
}

/**
 * Resolve or download the RP2040 B1 bootrom into a Uint32Array(4096).
 */
export async function resolveBootrom({ bootromPath = null, downloadIfMissing = false, cacheDir = DEFAULT_CACHE_DIR } = {}) {
  if (bootromPath) {
    const raw = fs.readFileSync(bootromPath);
    if (bootromPath.endsWith('.ts') || bootromPath.endsWith('.js')) {
      return { words: parseBootromTs(raw.toString('utf8')), source: `file:${path.basename(bootromPath)}` };
    }
    return { words: bootromBufferToUint32(raw), source: `file:${path.basename(bootromPath)}` };
  }

  const cachedBin = path.join(cacheDir, 'rp2040-bootrom-b1.bin');
  if (fs.existsSync(cachedBin)) {
    return { words: bootromBufferToUint32(fs.readFileSync(cachedBin)), source: 'cached:rp2040-bootrom-b1.bin' };
  }

  if (downloadIfMissing) {
    const resp = await fetch(DEFAULT_BOOTROM_TS_URL);
    if (!resp.ok) {
      throw new Error(`Failed to fetch RP2040 bootrom from ${DEFAULT_BOOTROM_TS_URL}: HTTP ${resp.status}`);
    }
    const tsText = await resp.text();
    const words = parseBootromTs(tsText);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cachedBin, Buffer.from(words.buffer, words.byteOffset, words.byteLength));
    return { words, source: 'downloaded:rp2040-bootrom-b1' };
  }

  return { words: null, source: 'synthetic-stub' };
}

/**
 * Attach non-invasive peripheral read/write telemetry counters to an RP2040 instance.
 */
function instrumentPeripherals(mcu) {
  const stats = new Map();

  function record(name, op, offset) {
    let entry = stats.get(name);
    if (!entry) {
      entry = { reads: 0, writes: 0, offsets: new Set() };
      stats.set(name, entry);
    }
    if (op === 'r') entry.reads++;
    else entry.writes++;
    if (entry.offsets.size < 64) {
      entry.offsets.add(offset);
    }
  }

  function wrapPeripheral(obj, name) {
    if (!obj) return;
    const origRead = obj.readUint32.bind(obj);
    obj.readUint32 = (offset) => {
      record(name, 'r', offset);
      return origRead(offset);
    };
    const origWrite = obj.writeUint32.bind(obj);
    obj.writeUint32 = (offset, value) => {
      record(name, 'w', offset);
      return origWrite(offset, value);
    };
    if (typeof obj.writeUint32Atomic === 'function') {
      const origAtomic = obj.writeUint32Atomic.bind(obj);
      obj.writeUint32Atomic = (offset, value, atomicType) => {
        record(name, 'w', offset);
        return origAtomic(offset, value, atomicType);
      };
    }
  }

  for (const peripheral of Object.values(mcu.peripherals)) {
    wrapPeripheral(peripheral, peripheral.name || 'UNKNOWN');
  }
  wrapPeripheral(mcu.sio, 'SIO');
  wrapPeripheral(mcu.ppb, 'PPB');

  return () => {
    const out = {};
    for (const [name, entry] of stats.entries()) {
      out[name] = {
        reads: entry.reads,
        writes: entry.writes,
        uniqueOffsetsCount: entry.offsets.size,
      };
    }
    return out;
  };
}

/**
 * Classify a 32-bit ARM address into an RP2040 memory region name.
 */
function classifyAddress(addr) {
  const u = addr >>> 0;
  if (u < 0x00004000) return 'bootrom';
  if (u >= 0x10000000 && u < 0x10000100) return 'flash_boot2';
  if (u >= 0x10000100 && u < 0x14000000) return 'flash_main';
  if (u >= 0x20000000 && u < 0x20042000) return 'sram';
  return 'other';
}

/**
 * Run an empirical bounded execution probe of an upstream CircuitPython UF2 image on rp2040js.
 */
export async function probeCircuitPythonUF2({
  uf2Path = null,
  uf2Url = DEFAULT_CIRCUITPYTHON_URL,
  bootromPath = null,
  downloadIfMissing = false,
  cacheDir = DEFAULT_CACHE_DIR,
  steps = 8_000_000,
  startMode = 'flash_boot2', // 'flash_boot2' (PC=0x10000000, matches rp2040js demo) or 'bootrom_reset'
  pressedKeys = [],
  replCommand = null,
} = {}) {
  let resolvedUf2Path = uf2Path;
  if (!resolvedUf2Path) {
    const fileName = path.basename(new URL(uf2Url).pathname) || DEFAULT_CIRCUITPYTHON_FILENAME;
    const cachedUf2 = path.join(cacheDir, fileName);
    if (fs.existsSync(cachedUf2)) {
      resolvedUf2Path = cachedUf2;
    } else if (downloadIfMissing) {
      resolvedUf2Path = await ensureCachedFile(uf2Url, cachedUf2);
    } else {
      throw new Error(
        `No UF2 path provided and cache miss at ${cachedUf2}. Pass --uf2 <path> or --download.`,
      );
    }
  }

  const uf2Buffer = fs.readFileSync(resolvedUf2Path);
  const parsedUf2 = parseUF2(uf2Buffer);
  const bootrom = await resolveBootrom({ bootromPath, downloadIfMissing, cacheDir });

  const mcu = new RP2040();
  const warningCounts = new Map();
  const errorCounts = new Map();
  const sampleWarnings = [];
  const sampleErrors = [];

  mcu.logger = {
    debug() {},
    info() {},
    warn(cat, msg) {
      const key = `[${cat}] ${msg}`;
      warningCounts.set(key, (warningCounts.get(key) || 0) + 1);
      if (sampleWarnings.length < 40 && !sampleWarnings.includes(key)) {
        sampleWarnings.push(key);
      }
    },
    error(cat, msg) {
      const key = `[${cat}] ${msg}`;
      errorCounts.set(key, (errorCounts.get(key) || 0) + 1);
      if (sampleErrors.length < 40 && !sampleErrors.includes(key)) {
        sampleErrors.push(key);
      }
    },
  };

  if (bootrom.words) {
    mcu.loadBootrom(bootrom.words);
  } else {
    installMinimalFlashBootStub(mcu, RP2040_FLASH_BASE + 0x100);
  }

  const uf2Meta = loadUF2IntoRP2040(mcu, parsedUf2);

  // Wire Keybow 2040 IS31FL3731 (0x74) on I2C0 + open-drain GPIO bit-bang probe on GP4/GP5
  // (CircuitPython RP2040 busio.I2C verifies pull-ups on GP4/GP5 and bit-bangs 0-byte probes!)
  const is31 = new IS31FL3731Peripheral(IS31FL3731_DEFAULT_ADDR);
  is31.attachToI2C(mcu.i2c[0]);
  is31.attachToGpioBitbang(mcu.gpio[KEYBOW_GPIO_SDA], mcu.gpio[KEYBOW_GPIO_SCL]);

  // Wire Keybow 2040 switches (GP21..GP6 active-low) and USER_SW (GP23)
  const pressedSet = new Set(pressedKeys);
  for (let k = 0; k < 16; k++) {
    mcu.gpio[hwIndexToGpio(k)].setInputValue(!pressedSet.has(k));
  }
  mcu.gpio[KEYBOW_GPIO_USER_SW].setInputValue(true);

  // Capture UART0 output
  const uartBytes = [];
  mcu.uart[0].onByte = (b) => uartBytes.push(b);

  // Wire USB CDC host emulator and observe enumeration telemetry
  const usbState = {
    usbEnabled: false,
    usbResetReceived: false,
    endpoint0Writes: 0,
    descriptorsSize: null,
    descriptorsReceivedBytes: 0,
    inEndpoint: -1,
    outEndpoint: -1,
    cdcConnected: false,
    serialBytesReceived: 0,
    replPromptSeen: false,
    replCommandSent: false,
  };
  const usbSerialBytes = [];
  let usbSerialText = '';

  const cdc = new USBCDC(mcu.usbCtrl);
  const origOnUsbEnabled = mcu.usbCtrl.onUSBEnabled;
  mcu.usbCtrl.onUSBEnabled = () => {
    usbState.usbEnabled = true;
    origOnUsbEnabled?.();
  };
  const origOnReset = mcu.usbCtrl.onResetReceived;
  mcu.usbCtrl.onResetReceived = () => {
    usbState.usbResetReceived = true;
    origOnReset?.();
  };
  const origOnEpWrite = mcu.usbCtrl.onEndpointWrite;
  mcu.usbCtrl.onEndpointWrite = (endpoint, buffer) => {
    if (endpoint === 0) usbState.endpoint0Writes++;
    origOnEpWrite?.(endpoint, buffer);
    usbState.descriptorsSize = cdc.descriptorsSize;
    usbState.descriptorsReceivedBytes = cdc.descriptors.length;
    usbState.inEndpoint = cdc.inEndpoint;
    usbState.outEndpoint = cdc.outEndpoint;
  };

  cdc.onDeviceConnected = () => {
    usbState.cdcConnected = true;
    // Send Ctrl-C (0x03) + Enter to wake CircuitPython REPL if booted
    cdc.sendSerialByte(0x03);
    cdc.sendSerialByte(0x0d);
  };

  cdc.onSerialData = (chunk) => {
    for (const b of chunk) {
      usbSerialBytes.push(b);
    }
    usbState.serialBytesReceived = usbSerialBytes.length;
    usbSerialText = Buffer.from(usbSerialBytes).toString('utf8');
    if (!usbState.replPromptSeen && usbSerialText.includes('>>>')) {
      usbState.replPromptSeen = true;
      if (replCommand && !usbState.replCommandSent) {
        usbState.replCommandSent = true;
        for (const ch of replCommand) {
          cdc.sendSerialByte(ch.charCodeAt(0));
        }
      }
    }
  };

  // Instrument peripheral registers AFTER setup
  const getPeripheralStats = instrumentPeripherals(mcu);

  // Track breakpoints
  const breakpointsHit = [];
  mcu.onBreak = (code) => {
    breakpointsHit.push({
      code,
      pc: `0x${(mcu.core.PC >>> 0).toString(16).padStart(8, '0')}`,
      step: instructionsExecuted,
    });
  };

  // Starting PC: matching rp2040js demo/micropython-run.ts (0x10000000 enters flash boot2 directly)
  if (startMode === 'flash_boot2') {
    mcu.core.PC = RP2040_FLASH_BASE;
  }

  const cycleNanos = 1e9 / 125_000_000;
  const regionsVisited = new Set();
  const pcSamples = new Map();
  let instructionsExecuted = 0;
  let waitStatesEntered = 0;
  let totalCycles = 0;
  let hardFaultDetected = false;
  let hardFaultPc = null;

  const t0 = Date.now();
  for (let i = 0; i < steps; i++) {
    const pc = mcu.core.PC >>> 0;
    if ((i & 0x3ff) === 0) {
      regionsVisited.add(classifyAddress(pc));
      pcSamples.set(pc, (pcSamples.get(pc) || 0) + 1);
    }
    if (mcu.core.IPSR === 3 && !hardFaultDetected) {
      hardFaultDetected = true;
      hardFaultPc = `0x${pc.toString(16).padStart(8, '0')}`;
    }

    if (mcu.core.waiting) {
      waitStatesEntered++;
      const next = mcu.clock.nanosToNextAlarm;
      if (next > 0) {
        mcu.clock.tick(next);
      } else {
        // No alarm scheduled while waiting (WFI/WFE with no pending wakeup)
        mcu.clock.tick(1000);
      }
      continue;
    }

    const cycles = mcu.core.executeInstruction();
    mcu.clock.tick(cycles * cycleNanos);
    instructionsExecuted++;
    totalCycles += cycles;
  }
  const wallMs = Date.now() - t0;

  // Summarize top hot PCs from sampling
  const topHotPcs = Array.from(pcSamples.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([pc, count]) => ({
      pc: `0x${pc.toString(16).padStart(8, '0')}`,
      region: classifyAddress(pc),
      samples: count,
    }));

  // Summarize top unimplemented peripheral warnings
  const topWarnings = Array.from(warningCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([message, count]) => ({ message, count }));

  const topErrors = Array.from(errorCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([message, count]) => ({ message, count }));

  const peripheralStats = getPeripheralStats();
  const uartOutput = Buffer.from(uartBytes).toString('utf8');
  const decodedLedsHw = is31.decodeKeybowLedsHw();
  const is31Snapshot = is31.getRegisterSnapshot();

  // Honest classification of how far CircuitPython progressed
  let bootOutcome = 'did_not_reach_flash_main';
  if (usbState.replPromptSeen) {
    bootOutcome = 'usb_cdc_repl_interactive';
  } else if (usbState.cdcConnected && usbState.serialBytesReceived > 0) {
    bootOutcome = 'usb_cdc_serial_output_observed';
  } else if (usbState.cdcConnected) {
    bootOutcome = 'usb_cdc_enumerated_no_serial_bytes';
  } else if (usbState.usbEnabled) {
    bootOutcome = 'usb_controller_enabled_enumeration_incomplete';
  } else if (regionsVisited.has('flash_main')) {
    bootOutcome = 'executing_flash_main_no_usb_yet';
  } else if (regionsVisited.has('flash_boot2')) {
    bootOutcome = 'stalled_in_flash_boot2';
  }

  return {
    uf2File: path.basename(resolvedUf2Path),
    uf2Bytes: uf2Buffer.byteLength,
    uf2Meta,
    bootromSource: bootrom.source,
    startMode,
    stepBudget: steps,
    instructionsExecuted,
    waitStatesEntered,
    totalCycles,
    simulatedMillis: Number((mcu.clock.micros / 1000).toFixed(3)),
    wallMillis: wallMs,
    bootOutcome,
    finalState: {
      pc: `0x${(mcu.core.PC >>> 0).toString(16).padStart(8, '0')}`,
      sp: `0x${(mcu.core.SP >>> 0).toString(16).padStart(8, '0')}`,
      lr: `0x${(mcu.core.LR >>> 0).toString(16).padStart(8, '0')}`,
      ipsr: mcu.core.IPSR,
      vtor: `0x${(mcu.core.VTOR >>> 0).toString(16).padStart(8, '0')}`,
      waiting: mcu.core.waiting,
      clkSysHz: mcu.clkSys,
      clkPeriHz: mcu.clkPeri,
      hardFaultDetected,
      hardFaultPc,
    },
    regionsVisited: Array.from(regionsVisited),
    topHotPcs,
    breakpointsHit: breakpointsHit.slice(0, 10),
    usbState,
    usbCdcOutputPreview: usbSerialText.slice(0, 2000),
    uartOutputPreview: uartOutput.slice(0, 1000),
    i2cTransactions: is31.transactions.length,
    i2cBitbangProbesCount: is31.bitbangProbes.length,
    i2cBitbangAckedAddresses: Array.from(
      new Set(is31.bitbangProbes.filter((p) => p.acked).map((p) => `0x${p.address.toString(16)}`)),
    ),
    is31Snapshot,
    decodedLedsHw,
    peripheralsTouched: peripheralStats,
    usbRegsTouched: peripheralStats.USB || { reads: 0, writes: 0, uniqueOffsetsCount: 0 },
    unimplementedWarningsTotal: Array.from(warningCounts.values()).reduce((a, b) => a + b, 0),
    topWarnings,
    errorsTotal: Array.from(errorCounts.values()).reduce((a, b) => a + b, 0),
    topErrors,
  };
}
