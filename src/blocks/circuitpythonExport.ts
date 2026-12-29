import { uiIndexToHwIndex } from '../shared/protocol';
import { clampByte, type RGB } from '../shared/types';
import type { BlockNode, BlockProgram } from './types';

function pyRgb(rgb: RGB): string {
  return `(${clampByte(rgb[0])}, ${clampByte(rgb[1])}, ${clampByte(rgb[2])})`;
}

function pyKeyExpr(uiIndex: number): string {
  const hw = uiIndexToHwIndex(uiIndex, 0);
  return `keys[${hw}]`;
}

function usesBlockKind(nodes: readonly BlockNode[], kind: BlockNode['kind']): boolean {
  for (const node of nodes) {
    if (node.kind === kind) return true;
    if (node.kind === 'repeat' || node.kind === 'if_key_pressed') {
      if (usesBlockKind(node.children, kind)) return true;
    }
  }
  return false;
}

function emitNodes(
  nodes: readonly BlockNode[],
  indent: string,
  hasTriggerKeyVar: boolean,
): string[] {
  if (nodes.length === 0) {
    return [`${indent}pass`];
  }
  const lines: string[] = [];

  for (const node of nodes) {
    switch (node.kind) {
      case 'light_key': {
        if (node.target === 'trigger' && hasTriggerKeyVar) {
          lines.push(`${indent}key.set_led${pyRgb(node.color)}`);
        } else {
          const uiIdx = node.target === 'trigger' ? 0 : node.target;
          const hw = uiIndexToHwIndex(uiIdx, 0);
          lines.push(
            `${indent}keys[${hw}].set_led${pyRgb(node.color)}  # Key ${uiIdx + 1} (SW${hw})`,
          );
        }
        break;
      }
      case 'light_all': {
        lines.push(`${indent}keybow.set_all${pyRgb(node.color)}`);
        break;
      }
      case 'clear_all': {
        lines.push(`${indent}keybow.set_all(0, 0, 0)`);
        break;
      }
      case 'rainbow_wave': {
        const sec = (node.durationMs / 1000).toFixed(2);
        lines.push(`${indent}rainbow_wave(${sec})`);
        break;
      }
      case 'sparkle_burst': {
        lines.push(`${indent}sparkle_burst(${Math.round(node.count)})`);
        break;
      }
      case 'play_sound': {
        lines.push(`${indent}# Sound cue (played on Mac companion): ${node.cue}`);
        break;
      }
      case 'mascot_react': {
        lines.push(`${indent}# Beep the Glow-Bot mood: ${node.mood}`);
        break;
      }
      case 'confetti': {
        lines.push(`${indent}# Confetti burst on screen!`);
        lines.push(`${indent}sparkle_burst(4)`);
        break;
      }
      case 'wait': {
        lines.push(`${indent}time.sleep(${(node.ms / 1000).toFixed(2)})`);
        break;
      }
      case 'repeat': {
        lines.push(`${indent}for _ in range(${Math.max(1, Math.min(8, Math.round(node.times)))}):`);
        lines.push(...emitNodes(node.children, indent + '    ', hasTriggerKeyVar));
        break;
      }
      case 'if_key_pressed': {
        const hw = uiIndexToHwIndex(node.keyIndex, 0);
        lines.push(
          `${indent}keybow.update()`,
        );
        lines.push(
          `${indent}if ${pyKeyExpr(node.keyIndex)}.pressed:  # Key ${node.keyIndex + 1} (SW${hw})`,
        );
        lines.push(...emitNodes(node.children, indent + '    ', hasTriggerKeyVar));
        break;
      }
      case 'random_key_light': {
        if (node.color === 'random') {
          lines.push(
            `${indent}keys[random.randint(0, 15)].set_led(*hsv_to_rgb(random.random(), 1.0, 1.0))`,
          );
        } else {
          lines.push(
            `${indent}keys[random.randint(0, 15)].set_led${pyRgb(node.color)}`,
          );
        }
        break;
      }
      case 'change_score': {
        if (node.delta === 0) {
          lines.push(`${indent}score = 0`);
        } else {
          const sign = node.delta > 0 ? '+' : '-';
          lines.push(`${indent}score = max(0, score ${sign} ${Math.abs(node.delta)})`);
        }
        lines.push(`${indent}print("Score:", score)`);
        break;
      }
    }
  }

  return lines;
}

/**
 * Generates clean, readable, standalone Pimoroni Keybow 2040 CircuitPython code.py
 * from any Magic Blocks program.
 */
export function exportProgramToCircuitPython(program: BlockProgram): string {
  const allNodes = program.rules.flatMap((r) => r.body);
  const needsRainbow = usesBlockKind(allNodes, 'rainbow_wave');
  const needsSparkle = usesBlockKind(allNodes, 'sparkle_burst') || usesBlockKind(allNodes, 'confetti');
  const needsRandom = needsSparkle || usesBlockKind(allNodes, 'random_key_light');
  const needsScore = usesBlockKind(allNodes, 'change_score');
  const needsHsv = needsRainbow || needsSparkle || usesBlockKind(allNodes, 'random_key_light');

  const lines: string[] = [
    `# Keybow Wonder Studio — Magic Blocks Export`,
    `# Program: ${program.name}`,
    `# Board: Pimoroni Keybow 2040 (PIM565) with USB-C at TOP (rotation=0)`,
    ``,
    `import time`,
  ];

  if (needsRandom) {
    lines.push(`import random`);
  }

  lines.push(
    `from pmk import PMK${needsHsv ? ', hsv_to_rgb' : ''}`,
    `from pmk.platform.keybow2040 import Keybow2040 as Hardware`,
    ``,
    `keybow = PMK(Hardware())`,
    `keys = keybow.keys`,
  );

  if (needsScore) {
    lines.push(`score = 0`);
  }

  if (needsRainbow) {
    lines.push(
      ``,
      `def rainbow_wave(duration_s):`,
      `    start = time.monotonic()`,
      `    step = 0`,
      `    while time.monotonic() - start < duration_s:`,
      `        for i in range(16):`,
      `            hue = ((i / 16.0) + step * 0.05) % 1.0`,
      `            keys[i].set_led(*hsv_to_rgb(hue, 1.0, 1.0))`,
      `        step += 1`,
      `        time.sleep(0.06)`,
    );
  }

  if (needsSparkle) {
    lines.push(
      ``,
      `def sparkle_burst(count):`,
      `    for _ in range(count):`,
      `        idx = random.randint(0, 15)`,
      `        keys[idx].set_led(*hsv_to_rgb(random.random(), 1.0, 1.0))`,
      `        time.sleep(0.075)`,
    );
  }

  // Emit rule handler functions
  const startCalls: string[] = [];
  const keyRules: { uiIndex: number; hwIndex: number; fnName: string }[] = [];
  const anyKeyFns: string[] = [];
  const tickRules: { intervalSec: number; fnName: string; timerVar: string }[] = [];

  program.rules.forEach((rule, index) => {
    const fnName = `rule_${index + 1}`;
    lines.push(``);

    if (rule.hat.kind === 'when_start') {
      lines.push(`def ${fnName}():`);
      if (needsScore) lines.push(`    global score`);
      lines.push(...emitNodes(rule.body, '    ', false));
      startCalls.push(`${fnName}()`);
    } else if (rule.hat.kind === 'when_key') {
      const ui = rule.hat.keyIndex;
      const hw = uiIndexToHwIndex(ui, 0);
      lines.push(`def ${fnName}(key):  # When Key ${ui + 1} (SW${hw}) Pressed`);
      if (needsScore) lines.push(`    global score`);
      lines.push(...emitNodes(rule.body, '    ', true));
      keyRules.push({ uiIndex: ui, hwIndex: hw, fnName });
    } else if (rule.hat.kind === 'when_any_key') {
      lines.push(`def ${fnName}(key):  # When Any Key Pressed`);
      if (needsScore) lines.push(`    global score`);
      lines.push(...emitNodes(rule.body, '    ', true));
      anyKeyFns.push(fnName);
    } else if (rule.hat.kind === 'every_tick') {
      lines.push(`def ${fnName}():  # Every ${rule.hat.intervalMs}ms`);
      if (needsScore) lines.push(`    global score`);
      lines.push(...emitNodes(rule.body, '    ', false));
      tickRules.push({
        intervalSec: rule.hat.intervalMs / 1000,
        fnName,
        timerVar: `last_tick_${index + 1}`,
      });
    }
  });

  // Register on_press handlers cleanly
  if (keyRules.length > 0 || anyKeyFns.length > 0) {
    lines.push(``);
    lines.push(`for k in keys:`);
    lines.push(`    @keybow.on_press(k)`);
    lines.push(`    def _handle_press(key):`);
    for (const kr of keyRules) {
      lines.push(`        if key.number == ${kr.hwIndex}:  # Key ${kr.uiIndex + 1}`);
      lines.push(`            ${kr.fnName}(key)`);
    }
    for (const anyFn of anyKeyFns) {
      lines.push(`        ${anyFn}(key)`);
    }
  }

  // Run start rules
  if (startCalls.length > 0) {
    lines.push(``);
    for (const call of startCalls) {
      lines.push(call);
    }
  }

  // Initialize tick timers
  if (tickRules.length > 0) {
    lines.push(``);
    for (const tr of tickRules) {
      lines.push(`${tr.timerVar} = time.monotonic()`);
    }
  }

  // Main loop
  lines.push(``);
  lines.push(`while True:`);
  lines.push(`    keybow.update()`);
  if (tickRules.length > 0) {
    lines.push(`    now = time.monotonic()`);
    for (const tr of tickRules) {
      lines.push(`    if now - ${tr.timerVar} >= ${tr.intervalSec.toFixed(2)}:`);
      lines.push(`        ${tr.timerVar} = now`);
      lines.push(`        ${tr.fnName}()`);
    }
  }
  lines.push(`    time.sleep(0.01)`);
  lines.push(``);

  return lines.join('\n');
}
