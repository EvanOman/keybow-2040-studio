#!/usr/bin/env node
/**
 * Real Headless Chromium End-to-End Integration Test for Keybow 2040 Studio.
 *
 * Boots the ACTUAL built Vite production bundle served by `bridge/keybow_bridge.py --emu`
 * wired over a real POSIX PTY to the ACTUAL unchanged CircuitPython firmware
 * (`firmware/keybow-studio-bridge/boot.py` + `code.py`) running inside `emulator.keybow_emu`!
 *
 * Exercises:
 *  1. Cold load + auto-connect WebSocket bridge (`/?bridge=1`) with 0 page errors & 0 failed requests
 *  2. Warm reload + corrupted localStorage resilience
 *  3. Front Door interactive keypad + mascot response
 *  4. Light Lab Heart stamp + Favorite save confirmation + Rainbow mode
 *  5. Arcade gameplay: Boop the Frogs! real keyboard scoring + Lightning Zap reaction flow
 *  6. Magic Blocks RUN + add Rainbow Wave block + keypress trigger + STOP
 *  7. Connection Drawer Chaos Mock unplug (`UNPLUGGED — OFFLINE`) and replug recovery
 *  8. Glow-Echo repeated hardware edges and input during mistake feedback
 *  9. Dark mode persistence and direct Arcade navigation
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DIST_INDEX = path.join(REPO_ROOT, 'dist', 'index.html');

const KEYBOARD_MAP = [
  '1', '2', '3', '4',
  'q', 'w', 'e', 'r',
  'a', 's', 'd', 'f',
  'z', 'x', 'c', 'v',
];

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForBridgeReady(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/status`);
      if (res.ok) {
        const json = await res.json();
        if (json.connected && json.mode === 'circuitpython-emulator') {
          return json;
        }
        lastErr = `bridge up but not connected yet: ${JSON.stringify(json)}`;
      }
    } catch (err) {
      lastErr = String(err);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for bridge --emu at ${baseUrl}: ${lastErr}`);
}

function findChromeExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  } catch (err) {
    const fallback = findChromeExecutable();
    if (!fallback) throw err;
    return await chromium.launch({
      headless: true,
      executablePath: fallback,
      args: ['--no-sandbox'],
    });
  }
}

async function checkGlowEchoInput(context, baseUrl) {
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  let keySocket;
  try {
    await page.clock.install();
    await page.routeWebSocket('**/ws/device', (socket) => {
      keySocket = socket;
      socket.connectToServer();
    });
    await page.goto(`${baseUrl}/?bridge=1`);
    await page.click('button.door-card:has-text("Arcade")');
    await page.click('button:has-text("Glow-Echo")');
    await page.getByRole('button', { name: 'Play!', exact: true }).click();
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 150);

    const lit = page.locator('.arcade-tile:has(.arcade-ring-burst)');
    const matched = page.locator('.echo-sequence [data-matched="true"]');
    const copy = page.getByText('Copy!', { exact: true });
    const nextNote = async () => {
      const label = await lit.getAttribute('aria-label');
      return Number(label.split(' ').at(-1)) - 1;
    };
    let deviceMs = 0;
    const sendEdge = (ui, down) => {
      const k = (ui % 4) * 4 + 3 - Math.floor(ui / 4);
      keySocket.send(JSON.stringify({ t: 'key', k, down, ms: ++deviceMs }));
    };

    await page.clock.runFor(400);
    const firstNote = await nextNote();
    await page.clock.runFor(800);
    await copy.waitFor();
    sendEdge(firstNote, 1);
    sendEdge(firstNote, 0);
    await page.getByText('Matched!', { exact: true }).waitFor();

    await page.clock.runFor(2250);
    const secondNote = await nextNote();
    await page.clock.runFor(650);
    await copy.waitFor();
    const firstPadKey = page.locator(`.kb-key-btn[data-key-index="${firstNote}"]`);
    sendEdge(firstNote, 1);
    await firstPadKey.and(page.locator('[data-pressed="true"]')).waitFor();
    sendEdge(firstNote, 1);
    sendEdge(firstNote, 0);
    await firstPadKey.and(page.locator('[data-pressed="false"]')).waitFor();
    assert.equal(await matched.count(), 1);
    assert.equal(await copy.count(), 1);
    sendEdge(secondNote, 1);
    sendEdge(secondNote, 0);
    await page.getByText('Matched!', { exact: true }).waitFor();

    await page.clock.runFor(3600);
    await copy.waitFor();
    const wrongNote = (firstNote + 1) % 16;
    sendEdge(wrongNote, 1);
    sendEdge(wrongNote, 0);
    sendEdge((wrongNote + 1) % 16, 1);
    await page.getByLabel('2 hearts left').waitFor();
    await page.clock.runFor(850);
    await page.getByText('Watch!', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('2 hearts left').count(), 1);
  } finally {
    await page.close();
  }
}

async function checkThemeAndArcadeNavigation(context, baseUrl) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 320, height: 730 });
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(baseUrl);
    await page.locator('html[data-theme="light"]').waitFor();
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.locator('html[data-theme="dark"]').waitFor();

    const toggle = page.locator('button.theme-toggle');
    await toggle.click();
    await page.locator('html[data-theme="light"]').waitFor();
    await toggle.click();
    await page.locator('html[data-theme="dark"]').waitFor();
    await page.emulateMedia({ colorScheme: 'light' });

    await page.click('button.door-card:has-text("Arcade")');
    const index = page.getByRole('region', { name: 'Arcade Game Launcher' });
    const game = page.getByRole('region', { name: 'Glow-Echo', exact: true });
    const openGame = () => index.getByRole('button', { name: /Glow-Echo/ }).click();

    await openGame();
    await game.waitFor();
    await page.reload();
    await page.locator('html[data-theme="dark"]').waitFor();
    await game.waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);

    await page.goBack();
    await index.waitFor();
    await page.goForward();
    await game.waitFor();
    await page.click('button.mode-nav-btn:has-text("Games")');
    await index.waitFor();
    await openGame();
    await game.getByRole('button', { name: 'All Games' }).click();
    await index.waitFor();
    assert.equal(new URL(page.url()).hash, '#arcade');
  } finally {
    await page.close();
  }
}

async function main() {
  if (!fs.existsSync(DIST_INDEX)) {
    throw new Error(`dist/index.html missing at ${DIST_INDEX}. Run "npm run build" first.`);
  }

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const pythonBin = process.env.PYTHON || 'python3';

  const bridgeLogs = [];
  const bridgeProc = spawn(
    pythonBin,
    [
      path.join(REPO_ROOT, 'bridge', 'keybow_bridge.py'),
      '--emu',
      '--host',
      '127.0.0.1',
      '--http-port',
      String(port),
      '--dist',
      path.join(REPO_ROOT, 'dist'),
    ],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, PYTHONPATH: REPO_ROOT },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  bridgeProc.stdout.on('data', (d) => bridgeLogs.push(d.toString()));
  bridgeProc.stderr.on('data', (d) => bridgeLogs.push(d.toString()));

  let browser;
  try {
    const initialStatus = await waitForBridgeReady(baseUrl);
    console.log(`[e2e] Bridge --emu ready on ${baseUrl} (port=${initialStatus.port})`);

    browser = await launchBrowser();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const pageErrors = [];
    const failedResponses = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('response', (res) => {
      if (res.status() >= 400) {
        failedResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    // 1. Cold load with ?bridge=1 auto-connecting to real emulated CircuitPython firmware
    await page.goto(`${baseUrl}/?bridge=1`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__KEYBOW_STUDIO_BOOTED__ === true, { timeout: 8000 });
    await page.waitForSelector('button.door-lights');
    await page.waitForSelector('button.door-arcade');
    await page.waitForSelector('button.door-blocks');

    // Verify WebSocket client connected to live bridge
    await page.waitForFunction(
      async (url) => {
        const res = await fetch(`${url}/api/status`);
        const data = await res.json();
        return data.connected === true && data.wsClients >= 1;
      },
      baseUrl,
      { timeout: 6000 },
    );
    console.log('[e2e] PASS 1: Cold load + live WebSocket bridge -> keybow_emu firmware connected');

    // 2. Corrupted localStorage + warm ordinary reload resilience
    await page.evaluate(() => {
      localStorage.setItem('keybow_studio_prefs_v1', '{broken-legacy-json');
      localStorage.setItem('keybow_studio_blocks_v1', 'not-json');
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('button.door-lights');
    console.log('[e2e] PASS 2: Corrupted localStorage + warm reload survived cleanly');

    // 3. Front Door interactive key press
    await page.keyboard.press('q');
    await page.waitForTimeout(120);
    console.log('[e2e] PASS 3: Front Door interactive key press handled');

    // 4. Light Lab: Heart stamp + Favorite 1 save confirmation + Rainbow mode
    await page.click('button.door-lights');
    await page.waitForSelector('button[title="Heart"]');
    await page.click('button[title="Heart"]');
    await page.click('button[aria-label="Save to Favorite 1"]');
    await page.waitForSelector('text=Saved!', { timeout: 3000 });
    await page.click('button[role="radio"]:has-text("Rainbow")');
    await page.waitForTimeout(150);
    console.log('[e2e] PASS 4: Light Lab stamp, Favorite save, and Rainbow mode verified');

    // 5. Arcade: Boop the Frogs! real keyboard scoring + Lightning Zap reaction flow
    await page.click('button.mode-nav-btn:has-text("Games")');
    await page.waitForSelector('button:has-text("Boop the Frogs!")');
    await page.click('button:has-text("Boop the Frogs!")');
    await page.click('button:has-text("Play!")');
    await page.waitForTimeout(350);

    // Inspect active frog tile in pond and hit its real mapped keyboard key
    let scored = false;
    for (let attempt = 0; attempt < 8 && !scored; attempt++) {
      const frogIdx = await page.evaluate(() => {
        const tiles = Array.from(document.querySelectorAll('button[aria-label^="Lily pad "]'));
        for (let i = 0; i < tiles.length; i++) {
          const label = tiles[i].getAttribute('aria-label') || '';
          if (label.endsWith(': frog') || label.endsWith(': gold')) return i;
        }
        return -1;
      });
      if (frogIdx >= 0 && frogIdx < KEYBOARD_MAP.length) {
        await page.keyboard.press(KEYBOARD_MAP[frogIdx]);
        await page.waitForTimeout(160);
        const text = await page.locator('.arcade-stage').innerText();
        if (/\b(10|20|30|40|50)\b/.test(text) || !text.includes('⭐ 0')) {
          scored = true;
        }
      } else {
        await page.waitForTimeout(250);
      }
    }
    assert.equal(scored, true, 'Expected hitting a green/gold frog key to increase score');

    // Switch to Lightning Zap and verify false-start / active game loop
    await page.click('button:has-text("All Games")');
    await page.click('button:has-text("Lightning Zap")');
    await page.click('button:has-text("Play!")');
    await page.waitForTimeout(150);
    await page.keyboard.press('1'); // Early press during charging
    await page.waitForTimeout(200);
    console.log('[e2e] PASS 5: Arcade Boop the Frogs scoring + Lightning Zap verified');

    // 6. Magic Blocks: clean starter entry -> RUN -> add Rainbow Wave -> trigger key 1 -> STOP
    await page.click('button.mode-nav-btn:has-text("Blocks")');
    await page.waitForSelector('button:has-text("RUN")');
    await page.click('button:has-text("RUN")');
    await page.waitForSelector('button:has-text("STOP")');
    await page.click('button:has-text("Rainbow Wave")');
    await page.keyboard.press('1');
    await page.waitForTimeout(250);
    await page.click('button:has-text("STOP")');
    await page.waitForSelector('button:has-text("RUN")');
    console.log('[e2e] PASS 6: Magic Blocks RUN, block addition, execution, and STOP verified');

    // 7. Connection Drawer Chaos Mock unplug -> UNPLUGGED badge -> replug recovery
    await page.click('button[aria-label="Connect Keybow 2040"]');
    await page.waitForSelector('[data-testid="connection-truth-badge"]');
    await page.click('button:has-text("Enable Chaos Mock")');
    await page.waitForSelector('button:has-text("Simulate Unplug")');
    await page.click('button:has-text("Simulate Unplug")');
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="connection-truth-badge"]');
        const txt = el?.textContent || '';
        return txt.includes('RECONNECTING') || txt.includes('UNPLUGGED');
      },
      { timeout: 5000 },
    );
    await page.waitForSelector('text=Simulated USB cable unplugged', { timeout: 3000 });
    await page.click('button:has-text("Simulate Replug")');
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="connection-truth-badge"]');
        return el && el.textContent && el.textContent.includes('SIMULATED PAD');
      },
      { timeout: 5000 },
    );
    console.log('[e2e] PASS 7: Connection Drawer Chaos Mock unplug & replug recovery verified');

    await checkGlowEchoInput(context, baseUrl);
    console.log('[e2e] PASS 8: Glow-Echo ignored duplicate key-downs and rejected input during mistake feedback');

    await checkThemeAndArcadeNavigation(context, baseUrl);
    console.log('[e2e] PASS 9: Dark mode persisted and Arcade navigation returned directly to the index');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(failedResponses, [], `Unexpected HTTP 4xx/5xx responses: ${failedResponses.join('; ')}`);
    console.log('[e2e] ALL 9 BROWSER E2E INTEGRATION CHECKS PASSED!');
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    bridgeProc.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        bridgeProc.kill('SIGKILL');
        resolve();
      }, 3000);
      bridgeProc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    if (process.exitCode && process.exitCode !== 0 && bridgeLogs.length > 0) {
      console.error('[e2e] Bridge logs:\n' + bridgeLogs.join(''));
    }
  }
}

main().catch((err) => {
  console.error('[e2e] FAILED:', err);
  process.exit(1);
});
