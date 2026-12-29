#!/usr/bin/env node
/**
 * Unified CLI entrypoint for Keybow 2040 RP2040 CPU-Level Emulation Probe.
 *
 * Usage:
 *   node emulator/rp2040-cpu/run-probe.mjs [options]
 *
 * Options:
 *   --uf2 <path>          Path to an RP2040 CircuitPython .uf2 image to probe
 *   --download            Download & cache upstream CircuitPython Keybow 2040 UF2 + RP2040 bootrom
 *   --uf2-url <url>       Override UF2 download URL (with --download)
 *   --bootrom <path>      Path to RP2040 bootrom (.bin or rp2040js bootrom.ts)
 *   --steps <N>           Instruction budget for CircuitPython UF2 probe (default: 145000000)
 *   --report-json <path>  Write full JSON report to <path>
 *   --no-repl-test        Do not send I2C/IS31FL3731/SW0 verification snippet to REPL
 *   --json                Print JSON report only to stdout
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_CIRCUITPYTHON_URL,
  probeCircuitPythonUF2,
} from './circuitpython-probe.mjs';
import { runKeybowArmSelfTest } from './keybow-arm-selftest.mjs';

const DEFAULT_REPL_VERIFICATION_CMD =
  'import board,digitalio as d;i=board.I2C();i.try_lock();' +
  'print("SCAN",[hex(a)for a in i.scan()]);' +
  '[i.writeto(0x74,bytes(p))for p in([253,11],[10,1],[253,0],[0]+[255]*18,[159,255],[127,64],[143,128])];' +
  'i.unlock();s=d.DigitalInOut(board.SW0);s.pull=d.Pull.UP;print("SW0",s.value)\r\n';

function parseArgs(argv) {
  const opts = {
    uf2Path: null,
    uf2Url: DEFAULT_CIRCUITPYTHON_URL,
    bootromPath: null,
    download: false,
    steps: 145_000_000,
    reportJsonPath: null,
    replTest: true,
    jsonOnly: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--uf2' && argv[i + 1]) {
      opts.uf2Path = argv[++i];
    } else if (arg === '--uf2-url' && argv[i + 1]) {
      opts.uf2Url = argv[++i];
    } else if (arg === '--bootrom' && argv[i + 1]) {
      opts.bootromPath = argv[++i];
    } else if (arg === '--steps' && argv[i + 1]) {
      opts.steps = Number.parseInt(argv[++i], 10);
    } else if (arg === '--report-json' && argv[i + 1]) {
      opts.reportJsonPath = argv[++i];
    } else if (arg === '--download') {
      opts.download = true;
    } else if (arg === '--no-repl-test') {
      opts.replTest = false;
    } else if (arg === '--json') {
      opts.jsonOnly = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node emulator/rp2040-cpu/run-probe.mjs [--uf2 <path>] [--download] [--steps <N>] [--report-json <path>] [--no-repl-test] [--json]',
      );
      process.exit(0);
    }
  }
  return opts;
}

function buildFidelitySummary(armSelfTest, cpProbe) {
  const verifiedArmCpu = [
    `Bare-metal ARMv6-M Thumb firmware (${armSelfTest.imageBytes} B UF2) executed ${armSelfTest.instructionsExecuted} instructions on rp2040js Cortex-M0+ core`,
    `Read active-low Keybow switches SW0..SW15 directly from RP2040 SIO.GPIO_IN (mask ${armSelfTest.sramPressedMask})`,
    `Executed ${armSelfTest.i2cTransactions} real RP2040 I2C0 transactions to IS31FL3731 @ 0x74 and decoded charlieplexed RGB LEDs`,
    `Emitted UART0 telemetry: ${JSON.stringify(armSelfTest.uartOutput.trim())}`,
  ];

  const circuitPythonObserved = [];
  const gapsAndLimits = [
    'RP2040 QSPI flash write/erase (SSI/IO_QSPI) is not modeled in rp2040js: CircuitPython cannot format an empty flash partition at 0x100000 (enters SafeModeReason.NO_CIRCUITPY unless a pre-built FAT12 CIRCUITPY image is loaded at flash offset 0x100000)',
    'rp2040js built-in USBCDC host binds a single CDC data interface; testing dual-CDC (console + usb_cdc.data) requires a multi-interface USB host driver',
    'ROSC_BASE (0x40060000), IO_QSPI_BASE (0x40018000), and VREG_AND_CHIP_RESET_BASE (0x40064000) are unimplemented stubs in rp2040js',
    'No physical USB-C cable, silicon timing jitter, or physical optical LED brightness verification occurs in emulation',
  ];

  if (!cpProbe) {
    circuitPythonObserved.push(
      'Skipped CircuitPython UF2 probe (pass --uf2 <path> or --download to execute upstream Adafruit CircuitPython pimoroni_keybow2040 UF2)',
    );
  } else {
    circuitPythonObserved.push(
      `Loaded ${cpProbe.uf2File} (${cpProbe.uf2Meta.bytesLoaded} bytes across ${cpProbe.uf2Meta.blocksLoaded} UF2 blocks, bootrom=${cpProbe.bootromSource})`,
      `Executed ${cpProbe.instructionsExecuted.toLocaleString()} ARM Cortex-M0+ instructions (${cpProbe.simulatedMillis} ms simulated in ${cpProbe.wallMillis} ms wall time), outcome=${cpProbe.bootOutcome}`,
      `USB controller enabled=${cpProbe.usbState.usbEnabled}, CDC enumerated=${cpProbe.usbState.cdcConnected} (descriptors=${cpProbe.usbState.descriptorsReceivedBytes} B, EP IN=${cpProbe.usbState.inEndpoint}/OUT=${cpProbe.usbState.outEndpoint}), REPL prompt seen=${cpProbe.usbState.replPromptSeen}`,
      `I2C0 transactions=${cpProbe.i2cTransactions}, bit-bang probes=${cpProbe.i2cBitbangProbesCount} (acked=${JSON.stringify(cpProbe.i2cBitbangAckedAddresses)}), IS31FL3731 shutdown=${cpProbe.is31Snapshot.shutdown}`,
      `Unimplemented peripheral warnings=${cpProbe.unimplementedWarningsTotal}, errors=${cpProbe.errorsTotal}`,
    );
  }

  return {
    verifiedArmCpu,
    circuitPythonObserved,
    gapsAndLimits,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  // 1. Always run genuine ARM Cortex-M0+ Keybow hardware self-test
  const armSelfTest = runKeybowArmSelfTest({ pressedKeys: [0, 15] });

  // 2. Optionally run upstream CircuitPython UF2 probe
  let circuitPythonProbe = null;
  if (opts.uf2Path || opts.download) {
    circuitPythonProbe = await probeCircuitPythonUF2({
      uf2Path: opts.uf2Path,
      uf2Url: opts.uf2Url,
      bootromPath: opts.bootromPath,
      downloadIfMissing: opts.download,
      steps: opts.steps,
      pressedKeys: [0],
      replCommand: opts.replTest ? DEFAULT_REPL_VERIFICATION_CMD : null,
    });
  }

  const report = {
    schemaVersion: 1,
    tool: 'keybow-rp2040-cpu-emu',
    emulator: 'rp2040js',
    timestamp: new Date().toISOString(),
    // Top-level contract fields for quick consumption
    instructionsExecuted:
      armSelfTest.instructionsExecuted + (circuitPythonProbe?.instructionsExecuted ?? 0),
    i2cTransactions:
      armSelfTest.i2cTransactions + (circuitPythonProbe?.i2cTransactions ?? 0),
    decodedLedsHw: circuitPythonProbe?.i2cTransactions
      ? circuitPythonProbe.decodedLedsHw
      : armSelfTest.decodedLedsHw,
    usbRegsTouched: circuitPythonProbe?.usbRegsTouched ?? {
      reads: 0,
      writes: 0,
      uniqueOffsetsCount: 0,
    },
    uartOutput: armSelfTest.uartOutput,
    // Strictly separated evidence sections
    armSelfTest,
    circuitPythonProbe,
    fidelityBoundary: buildFidelitySummary(armSelfTest, circuitPythonProbe),
  };

  if (opts.reportJsonPath) {
    fs.mkdirSync(path.dirname(path.resolve(opts.reportJsonPath)), { recursive: true });
    fs.writeFileSync(opts.reportJsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('=== Keybow 2040 RP2040 CPU-Level Emulation Report (rp2040js) ===\n');
    console.log('[1] VERIFIED ARM CORTEX-M0+ BARE-METAL SELF-TEST');
    console.log(`  Status:        ${armSelfTest.passed ? 'PASS' : 'FAIL'} (halted=${armSelfTest.halted}, BKPT=${armSelfTest.breakCode})`);
    console.log(`  Instructions:  ${armSelfTest.instructionsExecuted.toLocaleString()} (${armSelfTest.totalCycles.toLocaleString()} cycles, ${armSelfTest.simulatedMicros} us)`);
    console.log(`  GPIO Mask:     expected=${armSelfTest.expectedMask}, SRAM[0x20000000]=${armSelfTest.sramPressedMask}`);
    console.log(`  I2C0 -> 0x74:  ${armSelfTest.i2cTransactions} tx, IS31 shutdown=${armSelfTest.is31Snapshot.shutdown}, LEDs match=${armSelfTest.allLedsMatch}`);
    console.log(`  UART0 Output:  ${JSON.stringify(armSelfTest.uartOutput)}`);

    console.log('\n[2] UPSTREAM CIRCUITPYTHON UF2 PROBE');
    if (!circuitPythonProbe) {
      console.log('  Not run. Pass --uf2 <path> or --download to probe real CircuitPython UF2.');
    } else {
      console.log(`  Image:         ${circuitPythonProbe.uf2File} (${circuitPythonProbe.uf2Meta.bytesLoaded.toLocaleString()} B, bootrom=${circuitPythonProbe.bootromSource})`);
      console.log(`  Outcome:       ${circuitPythonProbe.bootOutcome}`);
      console.log(`  Instructions:  ${circuitPythonProbe.instructionsExecuted.toLocaleString()} (${circuitPythonProbe.simulatedMillis} ms sim in ${circuitPythonProbe.wallMillis} ms wall)`);
      console.log(`  USB CDC:       enabled=${circuitPythonProbe.usbState.usbEnabled}, connected=${circuitPythonProbe.usbState.cdcConnected}, REPL=${circuitPythonProbe.usbState.replPromptSeen}`);
      console.log(`  I2C0 / Probe:  ${circuitPythonProbe.i2cTransactions} HW tx, ${circuitPythonProbe.i2cBitbangProbesCount} bit-bang probes (acked=${JSON.stringify(circuitPythonProbe.i2cBitbangAckedAddresses)})`);
      console.log(`  IS31 LED[0]:   ${JSON.stringify(circuitPythonProbe.decodedLedsHw[0])}`);
      console.log(`  Warnings/Errs: ${circuitPythonProbe.unimplementedWarningsTotal} unimplemented-peripheral warnings, ${circuitPythonProbe.errorsTotal} errors`);
      if (circuitPythonProbe.usbCdcOutputPreview) {
        console.log('  USB CDC Output:');
        for (const line of circuitPythonProbe.usbCdcOutputPreview.split(/\r?\n/)) {
          console.log(`    | ${line}`);
        }
      }
    }

    console.log('\n[3] FIDELITY BOUNDARY & KNOWN GAPS');
    for (const gap of report.fidelityBoundary.gapsAndLimits) {
      console.log(`  - ${gap}`);
    }
    if (opts.reportJsonPath) {
      console.log(`\nWrote JSON report to ${opts.reportJsonPath}`);
    }
  }

  if (!armSelfTest.passed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
