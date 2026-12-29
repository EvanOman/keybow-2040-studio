import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Code2,
  Copy,
  Download,
  FileJson,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { SoundCue, SoundEngineAPI } from '../shared/audioTypes';
import {
  type KeyEvent,
  type LEDFrame,
  makeBlankFrame,
  type MascotMood,
  type RGB,
  rgbToCss,
  safeLoadStorage,
  safeSaveStorage,
} from '../shared/types';
import { exportProgramToCircuitPython } from './circuitpythonExport';
import { BlockProgramRunner } from './engine';
import {
  createStarterProgram,
  isValidBlockProgram,
  MAGIC_RECIPES,
  parseProgram,
  serializeProgram,
} from './presets';
import {
  BLOCK_COLORS,
  BLOCK_MOOD_OPTIONS,
  BLOCK_SOUND_OPTIONS,
  type BlockNode,
  type BlockProgram,
  type BlockRule,
  type HatBlock,
  makeBlockId,
  type ScoreDelta,
  type TickIntervalMs,
  type WaitDurationMs,
} from './types';
import './MagicBlocks.css';

export interface MagicBlocksProps {
  onFrameChange: (frame: LEDFrame) => void;
  sound: SoundEngineAPI;
  onMascotChange: (mood: MascotMood, badge?: string) => void;
  onConfetti: () => void;
  subscribeKeys: (cb: (ev: KeyEvent) => void) => () => void;
  getPressedKeys: () => ReadonlySet<number>;
}

type PaletteCategory = 'events' | 'lights' | 'sounds' | 'fun' | 'control';
type DrawerTab = 'none' | 'recipes' | 'python' | 'json';

type InsertTarget =
  | { kind: 'rule'; ruleId: string }
  | { kind: 'container'; ruleId: string; containerId: string };

type ActivePicker =
  | {
      kind: 'key';
      allowTrigger: boolean;
      current: number | 'trigger';
      onPick: (val: number | 'trigger') => void;
    }
  | {
      kind: 'color';
      allowRandom: boolean;
      current: RGB | 'random';
      onPick: (val: RGB | 'random') => void;
    }
  | {
      kind: 'sound';
      current: SoundCue;
      onPick: (cue: SoundCue) => void;
    }
  | {
      kind: 'mood';
      current: MascotMood;
      onPick: (mood: MascotMood) => void;
    };

const STORAGE_KEY_PROGRAM = 'keybow_magic_blocks_program_v1';

interface PaletteItemDef {
  id: string;
  label: string;
  icon: string;
  category: PaletteCategory;
  isHat?: boolean;
  createHat?: () => HatBlock;
  createNode?: () => BlockNode;
}

const PALETTE_ITEMS: readonly PaletteItemDef[] = [
  // Events (Hats)
  {
    id: 'hat_when_key',
    label: 'When Key Pressed',
    icon: '🔘',
    category: 'events',
    isHat: true,
    createHat: () => ({ id: makeBlockId('hat'), kind: 'when_key', keyIndex: 0 }),
  },
  {
    id: 'hat_when_any',
    label: 'When Any Key',
    icon: '🌟',
    category: 'events',
    isHat: true,
    createHat: () => ({ id: makeBlockId('hat'), kind: 'when_any_key' }),
  },
  {
    id: 'hat_when_start',
    label: 'When ▶ Run Starts',
    icon: '🚀',
    category: 'events',
    isHat: true,
    createHat: () => ({ id: makeBlockId('hat'), kind: 'when_start' }),
  },
  {
    id: 'hat_every_tick',
    label: 'Every Beat',
    icon: '⏱️',
    category: 'events',
    isHat: true,
    createHat: () => ({ id: makeBlockId('hat'), kind: 'every_tick', intervalMs: 500 }),
  },

  // Lights
  {
    id: 'act_light_key',
    label: 'Light Key',
    icon: '💡',
    category: 'lights',
    createNode: () => ({
      id: makeBlockId('blk'),
      kind: 'light_key',
      target: 'trigger',
      color: [56, 226, 196],
    }),
  },
  {
    id: 'act_light_all',
    label: 'Light All Keys',
    icon: '✨',
    category: 'lights',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'light_all', color: [255, 92, 168] }),
  },
  {
    id: 'act_random_key',
    label: 'Random Glow Key',
    icon: '🎲',
    category: 'lights',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'random_key_light', color: 'random' }),
  },
  {
    id: 'act_rainbow',
    label: 'Rainbow Wave',
    icon: '🌈',
    category: 'lights',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'rainbow_wave', durationMs: 700 }),
  },
  {
    id: 'act_sparkle',
    label: 'Sparkle Burst',
    icon: '🎆',
    category: 'lights',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'sparkle_burst', count: 6 }),
  },
  {
    id: 'act_clear',
    label: 'Lights Off',
    icon: '🌙',
    category: 'lights',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'clear_all' }),
  },

  // Sounds
  {
    id: 'act_sound_boing',
    label: 'Play Boing',
    icon: '🌀',
    category: 'sounds',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'play_sound', cue: 'boing' }),
  },
  {
    id: 'act_sound_frog',
    label: 'Play Frog',
    icon: '🐸',
    category: 'sounds',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'play_sound', cue: 'frog' }),
  },
  {
    id: 'act_sound_laser',
    label: 'Play Laser',
    icon: '⚡',
    category: 'sounds',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'play_sound', cue: 'laser' }),
  },
  {
    id: 'act_sound_drum',
    label: 'Play Drum',
    icon: '🥁',
    category: 'sounds',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'play_sound', cue: 'drum-kick' }),
  },
  {
    id: 'act_sound_cheer',
    label: 'Play Cheer',
    icon: '🎉',
    category: 'sounds',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'play_sound', cue: 'cheer' }),
  },

  // Fun & Score
  {
    id: 'act_confetti',
    label: 'Confetti Party!',
    icon: '🎊',
    category: 'fun',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'confetti' }),
  },
  {
    id: 'act_mascot',
    label: 'Beep Mood',
    icon: '🤖',
    category: 'fun',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'mascot_react', mood: 'cheering' }),
  },
  {
    id: 'act_score_up',
    label: 'Star +1',
    icon: '⭐',
    category: 'fun',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'change_score', delta: 1 }),
  },

  // Control & Logic
  {
    id: 'act_wait',
    label: 'Wait',
    icon: '⏳',
    category: 'control',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'wait', ms: 500 }),
  },
  {
    id: 'act_repeat',
    label: 'Repeat Loop',
    icon: '🔁',
    category: 'control',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'repeat', times: 3, children: [] }),
  },
  {
    id: 'act_if_key',
    label: 'If Key Held',
    icon: '❓',
    category: 'control',
    createNode: () => ({ id: makeBlockId('blk'), kind: 'if_key_pressed', keyIndex: 1, children: [] }),
  },
];

const CATEGORY_META: readonly { id: PaletteCategory; icon: string; label: string; color: string }[] = [
  { id: 'lights', icon: '💡', label: 'Lights', color: '#955eff' },
  { id: 'sounds', icon: '🔊', label: 'Sound', color: '#f551a0' },
  { id: 'fun', icon: '🎉', label: 'Fun', color: '#1ec9b3' },
  { id: 'control', icon: '🔁', label: 'Logic', color: '#f7872c' },
  { id: 'events', icon: '⚡', label: 'When', color: '#f5b82e' },
];

function blockCategoryClass(kind: BlockNode['kind']): string {
  switch (kind) {
    case 'light_key':
    case 'light_all':
    case 'rainbow_wave':
    case 'sparkle_burst':
    case 'clear_all':
    case 'random_key_light':
      return 'mb-block-lights';
    case 'play_sound':
      return 'mb-block-sounds';
    case 'mascot_react':
    case 'confetti':
    case 'change_score':
      return 'mb-block-fun';
    case 'wait':
    case 'repeat':
    case 'if_key_pressed':
      return 'mb-block-control';
  }
}

function paletteBgStyle(category: PaletteCategory): React.CSSProperties {
  switch (category) {
    case 'events':
      return { background: 'linear-gradient(135deg, #f5b82e 0%, #d98c10 100%)', color: '#1f1404' };
    case 'lights':
      return { background: 'linear-gradient(135deg, #955eff 0%, #6f35e8 100%)' };
    case 'sounds':
      return { background: 'linear-gradient(135deg, #f551a0 0%, #cc2d7e 100%)' };
    case 'fun':
      return { background: 'linear-gradient(135deg, #1ec9b3 0%, #0d9688 100%)', color: '#06211e' };
    case 'control':
      return { background: 'linear-gradient(135deg, #f7872c 0%, #d95d12 100%)' };
  }
}

function programUsesScore(program: BlockProgram): boolean {
  const walk = (nodes: readonly BlockNode[]): boolean => {
    for (const n of nodes) {
      if (n.kind === 'change_score') return true;
      if ((n.kind === 'repeat' || n.kind === 'if_key_pressed') && walk(n.children)) return true;
    }
    return false;
  };
  return program.rules.some((r) => walk(r.body));
}

function mapNodesRecursive(
  nodes: readonly BlockNode[],
  fn: (n: BlockNode) => BlockNode,
): BlockNode[] {
  return nodes.map((n) => {
    const mapped = fn(n);
    if (mapped.kind === 'repeat') {
      return { ...mapped, children: mapNodesRecursive(mapped.children, fn) };
    }
    if (mapped.kind === 'if_key_pressed') {
      return { ...mapped, children: mapNodesRecursive(mapped.children, fn) };
    }
    return mapped;
  });
}

function appendToContainer(
  nodes: readonly BlockNode[],
  containerId: string,
  newNode: BlockNode,
): BlockNode[] {
  return nodes.map((n) => {
    if (n.id === containerId && (n.kind === 'repeat' || n.kind === 'if_key_pressed')) {
      return { ...n, children: [...n.children, newNode] };
    }
    if (n.kind === 'repeat' || n.kind === 'if_key_pressed') {
      return { ...n, children: appendToContainer(n.children, containerId, newNode) };
    }
    return n;
  });
}

function removeNodeById(nodes: readonly BlockNode[], id: string): BlockNode[] {
  const out: BlockNode[] = [];
  for (const n of nodes) {
    if (n.id === id) continue;
    if (n.kind === 'repeat' || n.kind === 'if_key_pressed') {
      out.push({ ...n, children: removeNodeById(n.children, id) });
    } else {
      out.push(n);
    }
  }
  return out;
}

function moveNodeInList(nodes: readonly BlockNode[], id: string, dir: -1 | 1): BlockNode[] {
  const idx = nodes.findIndex((n) => n.id === id);
  if (idx !== -1) {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= nodes.length) return nodes.slice();
    const copy = nodes.slice();
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item!);
    return copy;
  }
  return nodes.map((n) => {
    if (n.kind === 'repeat' || n.kind === 'if_key_pressed') {
      return { ...n, children: moveNodeInList(n.children, id, dir) };
    }
    return n;
  });
}

function reorderInList(nodes: readonly BlockNode[], fromId: string, toId: string): BlockNode[] {
  const fromIdx = nodes.findIndex((n) => n.id === fromId);
  const toIdx = nodes.findIndex((n) => n.id === toId);
  if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
    const copy = nodes.slice();
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved!);
    return copy;
  }
  return nodes.map((n) => {
    if (n.kind === 'repeat' || n.kind === 'if_key_pressed') {
      return { ...n, children: reorderInList(n.children, fromId, toId) };
    }
    return n;
  });
}

function MiniKeyIcon({ keyIndex }: { keyIndex: number | 'trigger' }) {
  return (
    <span className="mb-mini-grid-icon" aria-hidden="true">
      {Array.from({ length: 16 }, (_, i) => (
        <span
          key={i}
          className="mb-mini-grid-cell"
          data-lit={keyIndex === 'trigger' ? i % 5 === 0 : i === keyIndex ? 'true' : 'false'}
        />
      ))}
    </span>
  );
}

export function MagicBlocks({
  onFrameChange,
  sound,
  onMascotChange,
  onConfetti,
  subscribeKeys,
  getPressedKeys,
}: MagicBlocksProps) {
  const [program, setProgram] = useState<BlockProgram>(() =>
    safeLoadStorage<BlockProgram>(STORAGE_KEY_PROGRAM, createStarterProgram(), isValidBlockProgram),
  );
  const [isRunning, setIsRunning] = useState(false);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [score, setScore] = useState(0);
  const [category, setCategory] = useState<PaletteCategory>('lights');
  const [drawer, setDrawer] = useState<DrawerTab>('none');
  const [insertTarget, setInsertTarget] = useState<InsertTarget>(() => ({
    kind: 'rule',
    ruleId: program.rules[0]?.id ?? 'rule_starter_1',
  }));
  const [picker, setPicker] = useState<ActivePicker | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [jsonInput, setJsonInput] = useState('');
  const [jsonFeedback, setJsonFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  const dragPayloadRef = useRef<
    | { kind: 'palette'; itemId: string }
    | { kind: 'reorder'; ruleId: string; nodeId: string }
    | null
  >(null);

  const callbacksRef = useRef({
    onFrameChange,
    sound,
    onMascotChange,
    onConfetti,
    getPressedKeys,
  });
  callbacksRef.current = { onFrameChange, sound, onMascotChange, onConfetti, getPressedKeys };

  const runnerRef = useRef<BlockProgramRunner | null>(null);
  if (!runnerRef.current) {
    runnerRef.current = new BlockProgramRunner({
      onFrameChange: (frame) => callbacksRef.current.onFrameChange(frame),
      sound: {
        isMuted: () => callbacksRef.current.sound.isMuted(),
        setMuted: (m) => callbacksRef.current.sound.setMuted(m),
        unlock: () => callbacksRef.current.sound.unlock(),
        play: (cue, pitch) => callbacksRef.current.sound.play(cue, pitch),
        playNote: (k, style) => callbacksRef.current.sound.playNote(k, style),
      },
      onMascotChange: (mood, badge) => callbacksRef.current.onMascotChange(mood, badge),
      onConfetti: () => callbacksRef.current.onConfetti(),
      getPressedKeys: () => callbacksRef.current.getPressedKeys(),
      onActiveBlock: (blockId) => setActiveBlockId(blockId),
      onScoreChange: (nextScore) => setScore(nextScore),
    });
  }

  // Persist workspace safely
  useEffect(() => {
    safeSaveStorage(STORAGE_KEY_PROGRAM, program);
  }, [program]);

  // Keep insert target valid if rules change
  useEffect(() => {
    const exists = program.rules.some((r) => r.id === insertTarget.ruleId);
    if (!exists && program.rules[0]) {
      setInsertTarget({ kind: 'rule', ruleId: program.rules[0].id });
    }
  }, [program.rules, insertTarget.ruleId]);

  // Live-update running runner when program changes while running
  useEffect(() => {
    if (isRunning && runnerRef.current) {
      runnerRef.current.start(program);
    }
  }, [program, isRunning]);

  // Stop runner cleanly on unmount
  useEffect(() => {
    return () => {
      runnerRef.current?.stop();
    };
  }, []);

  // Forward physical & virtual Keybow presses to the running Magic Blocks interpreter
  useEffect(() => {
    return subscribeKeys((ev) => {
      runnerRef.current?.handleKeyEvent(ev);
    });
  }, [subscribeKeys]);

  const handleToggleRun = useCallback(() => {
    if (isRunning) {
      runnerRef.current?.stop();
      setIsRunning(false);
      setActiveBlockId(null);
      onFrameChange(makeBlankFrame());
      sound.play('pop');
      onMascotChange('happy', '⏹️');
    } else {
      sound.unlock();
      sound.play('sparkle');
      setIsRunning(true);
      runnerRef.current?.start(program);
      onMascotChange('excited', '▶️');
    }
  }, [isRunning, program, onFrameChange, sound, onMascotChange]);

  const addFromPalette = useCallback(
    (item: PaletteItemDef, explicitTarget?: InsertTarget) => {
      sound.play('pop');
      if (item.isHat && item.createHat) {
        const newRule: BlockRule = {
          id: makeBlockId('rule'),
          hat: item.createHat(),
          body: [],
        };
        setProgram((prev) => ({ ...prev, rules: [...prev.rules, newRule] }));
        setInsertTarget({ kind: 'rule', ruleId: newRule.id });
        return;
      }
      if (!item.createNode) return;
      const newNode = item.createNode();
      const target = explicitTarget ?? insertTarget;

      setProgram((prev) => {
        if (prev.rules.length === 0) {
          const fallbackRule: BlockRule = {
            id: makeBlockId('rule'),
            hat: { id: makeBlockId('hat'), kind: 'when_key', keyIndex: 0 },
            body: [newNode],
          };
          setInsertTarget({ kind: 'rule', ruleId: fallbackRule.id });
          return { ...prev, rules: [fallbackRule] };
        }
        return {
          ...prev,
          rules: prev.rules.map((rule) => {
            if (rule.id !== target.ruleId) return rule;
            if (target.kind === 'container') {
              return { ...rule, body: appendToContainer(rule.body, target.containerId, newNode) };
            }
            return { ...rule, body: [...rule.body, newNode] };
          }),
        };
      });
    },
    [insertTarget, sound],
  );

  const updateHat = (ruleId: string, updater: (hat: HatBlock) => HatBlock) => {
    setProgram((prev) => ({
      ...prev,
      rules: prev.rules.map((r) => (r.id === ruleId ? { ...r, hat: updater(r.hat) } : r)),
    }));
  };

  const updateNode = (ruleId: string, nodeId: string, updater: (n: BlockNode) => BlockNode) => {
    setProgram((prev) => ({
      ...prev,
      rules: prev.rules.map((r) =>
        r.id === ruleId
          ? {
              ...r,
              body: mapNodesRecursive(r.body, (n) => (n.id === nodeId ? updater(n) : n)),
            }
          : r,
      ),
    }));
  };

  const deleteNode = (ruleId: string, nodeId: string) => {
    sound.play('pop');
    setProgram((prev) => ({
      ...prev,
      rules: prev.rules.map((r) =>
        r.id === ruleId ? { ...r, body: removeNodeById(r.body, nodeId) } : r,
      ),
    }));
  };

  const moveNode = (ruleId: string, nodeId: string, dir: -1 | 1) => {
    sound.play('tap');
    setProgram((prev) => ({
      ...prev,
      rules: prev.rules.map((r) =>
        r.id === ruleId ? { ...r, body: moveNodeInList(r.body, nodeId, dir) } : r,
      ),
    }));
  };

  const deleteRule = (ruleId: string) => {
    sound.play('pop');
    setProgram((prev) => {
      const remaining = prev.rules.filter((r) => r.id !== ruleId);
      return {
        ...prev,
        rules: remaining.length > 0 ? remaining : createStarterProgram().rules,
      };
    });
  };

  const handleLoadRecipe = (recipe: BlockProgram) => {
    const cloned = JSON.parse(JSON.stringify(recipe)) as BlockProgram;
    setProgram(cloned);
    setInsertTarget({ kind: 'rule', ruleId: cloned.rules[0]?.id ?? '' });
    setDrawer('none');
    sound.play('cheer');
    onMascotChange('cheering', cloned.icon ?? '✨');
  };

  const pythonCode = useMemo(() => exportProgramToCircuitPython(program), [program]);
  const showScore = score > 0 || useMemo(() => programUsesScore(program), [program]);

  const handleCopyPython = async () => {
    try {
      await navigator.clipboard.writeText(pythonCode);
      setCopiedCode(true);
      sound.play('bell');
      window.setTimeout(() => setCopiedCode(false), 1500);
    } catch {
      // Clipboard may be unavailable in non-secure contexts
    }
  };

  const handleDownloadFile = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    sound.play('sparkle');
  };

  const handleImportJson = () => {
    const res = parseProgram(jsonInput);
    if (!res.ok) {
      setJsonFeedback({ ok: false, msg: res.error });
      sound.play('bonk');
      return;
    }
    setProgram(res.program);
    setJsonFeedback({ ok: true, msg: `Loaded "${res.program.name}"!` });
    sound.play('cheer');
    onMascotChange('cheering', '📦');
  };

  const renderBlockNode = (ruleId: string, node: BlockNode) => {
    const isActive = activeBlockId === node.id;
    const catCls = blockCategoryClass(node.kind);

    const onDragStart = (ev: React.DragEvent) => {
      ev.stopPropagation();
      dragPayloadRef.current = { kind: 'reorder', ruleId, nodeId: node.id };
      ev.dataTransfer.effectAllowed = 'move';
    };

    const onDropOnNode = (ev: React.DragEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      const payload = dragPayloadRef.current;
      dragPayloadRef.current = null;
      if (!payload) return;
      if (payload.kind === 'reorder' && payload.ruleId === ruleId) {
        setProgram((prev) => ({
          ...prev,
          rules: prev.rules.map((r) =>
            r.id === ruleId ? { ...r, body: reorderInList(r.body, payload.nodeId, node.id) } : r,
          ),
        }));
        sound.play('pop');
      } else if (payload.kind === 'palette') {
        const item = PALETTE_ITEMS.find((p) => p.id === payload.itemId);
        if (item) addFromPalette(item, { kind: 'rule', ruleId });
      }
    };

    const controls = (
      <span className="mb-block-controls">
        <button
          type="button"
          className="mb-icon-mini"
          aria-label="Move block up"
          title="Move Up"
          onClick={() => moveNode(ruleId, node.id, -1)}
        >
          <ArrowUp size={14} />
        </button>
        <button
          type="button"
          className="mb-icon-mini"
          aria-label="Move block down"
          title="Move Down"
          onClick={() => moveNode(ruleId, node.id, 1)}
        >
          <ArrowDown size={14} />
        </button>
        <button
          type="button"
          className="mb-icon-mini"
          aria-label="Delete block"
          title="Remove"
          onClick={() => deleteNode(ruleId, node.id)}
        >
          <Trash2 size={14} />
        </button>
      </span>
    );

    // C-shaped container blocks (`repeat` and `if_key_pressed`)
    if (node.kind === 'repeat' || node.kind === 'if_key_pressed') {
      const isTargeted =
        insertTarget.kind === 'container' &&
        insertTarget.ruleId === ruleId &&
        insertTarget.containerId === node.id;

      return (
        <div
          key={node.id}
          className="mb-cblock"
          draggable
          onDragStart={onDragStart}
          onDragOver={(e) => e.preventDefault()}
          onDrop={onDropOnNode}
        >
          <div className={`mb-block mb-block-action ${catCls}${isActive ? ' mb-block-active' : ''}`}>
            {node.kind === 'repeat' ? (
              <>
                <span>🔁 Repeat</span>
                <button
                  type="button"
                  className="mb-chip"
                  onClick={() =>
                    updateNode(ruleId, node.id, (n) =>
                      n.kind === 'repeat'
                        ? { ...n, times: n.times >= 8 ? 2 : n.times + 1 }
                        : n,
                    )
                  }
                >
                  {node.times}×
                </button>
              </>
            ) : (
              <>
                <span>❓ If</span>
                <button
                  type="button"
                  className="mb-chip"
                  onClick={() =>
                    setPicker({
                      kind: 'key',
                      allowTrigger: false,
                      current: node.keyIndex,
                      onPick: (val) => {
                        if (typeof val === 'number') {
                          updateNode(ruleId, node.id, (n) =>
                            n.kind === 'if_key_pressed' ? { ...n, keyIndex: val } : n,
                          );
                        }
                      },
                    })
                  }
                >
                  <MiniKeyIcon keyIndex={node.keyIndex} />
                  <span>Key {node.keyIndex + 1}</span>
                </button>
                <span>Held</span>
              </>
            )}
            {controls}
          </div>

          <div
            className="mb-cblock-inner"
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const payload = dragPayloadRef.current;
              dragPayloadRef.current = null;
              if (payload?.kind === 'palette') {
                const item = PALETTE_ITEMS.find((p) => p.id === payload.itemId);
                if (item && !item.isHat) {
                  addFromPalette(item, { kind: 'container', ruleId, containerId: node.id });
                }
              }
            }}
          >
            {node.children.map((ch) => renderBlockNode(ruleId, ch))}
            <button
              type="button"
              className="mb-drop-hint"
              data-targeted={isTargeted ? 'true' : 'false'}
              onClick={() =>
                setInsertTarget({ kind: 'container', ruleId, containerId: node.id })
              }
            >
              <Plus size={14} />
              <span>{isTargeted ? 'Tap any block on left to snap inside!' : 'Snap inside here'}</span>
            </button>
          </div>
          <div className="mb-cblock-foot" />
        </div>
      );
    }

    // Standard Action Stack Blocks
    return (
      <div
        key={node.id}
        className={`mb-block mb-block-action ${catCls}${isActive ? ' mb-block-active' : ''}`}
        draggable
        onDragStart={onDragStart}
        onDragOver={(e) => e.preventDefault()}
        onDrop={onDropOnNode}
      >
        {node.kind === 'light_key' && (
          <>
            <span>💡 Light</span>
            <button
              type="button"
              className="mb-chip"
              onClick={() =>
                setPicker({
                  kind: 'key',
                  allowTrigger: true,
                  current: node.target,
                  onPick: (val) =>
                    updateNode(ruleId, node.id, (n) =>
                      n.kind === 'light_key' ? { ...n, target: val } : n,
                    ),
                })
              }
            >
              <MiniKeyIcon keyIndex={node.target} />
              <span>{node.target === 'trigger' ? 'Pressed Key' : `Key ${node.target + 1}`}</span>
            </button>
            <button
              type="button"
              className="mb-chip"
              aria-label="Pick light color"
              onClick={() =>
                setPicker({
                  kind: 'color',
                  allowRandom: false,
                  current: node.color,
                  onPick: (val) => {
                    if (val !== 'random') {
                      updateNode(ruleId, node.id, (n) =>
                        n.kind === 'light_key' ? { ...n, color: val } : n,
                      );
                    }
                  },
                })
              }
            >
              <span className="mb-color-dot" style={{ background: rgbToCss(node.color) }} />
            </button>
          </>
        )}

        {node.kind === 'light_all' && (
          <>
            <span>✨ Light All</span>
            <button
              type="button"
              className="mb-chip"
              aria-label="Pick all-keys color"
              onClick={() =>
                setPicker({
                  kind: 'color',
                  allowRandom: false,
                  current: node.color,
                  onPick: (val) => {
                    if (val !== 'random') {
                      updateNode(ruleId, node.id, (n) =>
                        n.kind === 'light_all' ? { ...n, color: val } : n,
                      );
                    }
                  },
                })
              }
            >
              <span className="mb-color-dot" style={{ background: rgbToCss(node.color) }} />
            </button>
          </>
        )}

        {node.kind === 'random_key_light' && (
          <>
            <span>🎲 Light Random Key</span>
            <button
              type="button"
              className="mb-chip"
              onClick={() =>
                setPicker({
                  kind: 'color',
                  allowRandom: true,
                  current: node.color,
                  onPick: (val) =>
                    updateNode(ruleId, node.id, (n) =>
                      n.kind === 'random_key_light' ? { ...n, color: val } : n,
                    ),
                })
              }
            >
              {node.color === 'random' ? (
                <span>🌈 Random</span>
              ) : (
                <span className="mb-color-dot" style={{ background: rgbToCss(node.color) }} />
              )}
            </button>
          </>
        )}

        {node.kind === 'rainbow_wave' && (
          <>
            <span>🌈 Rainbow Wave</span>
            <button
              type="button"
              className="mb-chip"
              onClick={() =>
                updateNode(ruleId, node.id, (n) => {
                  if (n.kind !== 'rainbow_wave') return n;
                  const next = n.durationMs <= 500 ? 900 : n.durationMs <= 900 ? 1500 : 500;
                  return { ...n, durationMs: next };
                })
              }
            >
              {(node.durationMs / 1000).toFixed(1)}s
            </button>
          </>
        )}

        {node.kind === 'sparkle_burst' && (
          <>
            <span>🎆 Sparkle Burst</span>
            <button
              type="button"
              className="mb-chip"
              onClick={() =>
                updateNode(ruleId, node.id, (n) =>
                  n.kind === 'sparkle_burst'
                    ? { ...n, count: n.count >= 12 ? 4 : n.count + 2 }
                    : n,
                )
              }
            >
              {node.count}✨
            </button>
          </>
        )}

        {node.kind === 'clear_all' && <span>🌙 Turn All Lights Off</span>}

        {node.kind === 'play_sound' && (() => {
          const opt = BLOCK_SOUND_OPTIONS.find((s) => s.cue === node.cue) ?? BLOCK_SOUND_OPTIONS[0]!;
          return (
            <>
              <span>🔊 Play</span>
              <button
                type="button"
                className="mb-chip"
                onClick={() =>
                  setPicker({
                    kind: 'sound',
                    current: node.cue,
                    onPick: (cue) => {
                      sound.play(cue);
                      updateNode(ruleId, node.id, (n) =>
                        n.kind === 'play_sound' ? { ...n, cue } : n,
                      );
                    },
                  })
                }
              >
                <span>{opt.icon}</span>
                <span>{opt.label}</span>
              </button>
            </>
          );
        })()}

        {node.kind === 'mascot_react' && (() => {
          const opt = BLOCK_MOOD_OPTIONS.find((m) => m.mood === node.mood) ?? BLOCK_MOOD_OPTIONS[0]!;
          return (
            <>
              <span>🤖 Beep Feels</span>
              <button
                type="button"
                className="mb-chip"
                onClick={() =>
                  setPicker({
                    kind: 'mood',
                    current: node.mood,
                    onPick: (mood) =>
                      updateNode(ruleId, node.id, (n) =>
                        n.kind === 'mascot_react' ? { ...n, mood } : n,
                      ),
                  })
                }
              >
                <span>{opt.icon}</span>
                <span>{opt.label}</span>
              </button>
            </>
          );
        })()}

        {node.kind === 'confetti' && <span>🎊 Shoot Confetti!</span>}

        {node.kind === 'wait' && (
          <>
            <span>⏳ Wait</span>
            <button
              type="button"
              className="mb-chip"
              onClick={() =>
                updateNode(ruleId, node.id, (n) => {
                  if (n.kind !== 'wait') return n;
                  const next: WaitDurationMs = n.ms === 200 ? 500 : n.ms === 500 ? 1000 : 200;
                  return { ...n, ms: next };
                })
              }
            >
              {node.ms === 200 ? 'Quick (0.2s)' : node.ms === 500 ? 'Half (0.5s)' : '1 Sec'}
            </button>
          </>
        )}

        {node.kind === 'change_score' && (
          <>
            <span>⭐ Stars</span>
            <button
              type="button"
              className="mb-chip"
              onClick={() =>
                updateNode(ruleId, node.id, (n) => {
                  if (n.kind !== 'change_score') return n;
                  const next: ScoreDelta = n.delta === 1 ? -1 : n.delta === -1 ? 0 : 1;
                  return { ...n, delta: next };
                })
              }
            >
              {node.delta === 1 ? '+1 Star' : node.delta === -1 ? '-1 Star' : 'Reset 0'}
            </button>
          </>
        )}

        {controls}
      </div>
    );
  };

  const visiblePalette = PALETTE_ITEMS.filter((item) => item.category === category);

  return (
    <div className="mb-root">
      {/* Clean Top Bar: Primary ▶ RUN button + Live Star Score + Progressive-Disclosure Icons */}
      <div className="mb-toolbar">
        <div className="mb-toolbar-left">
          <button
            type="button"
            className="mb-run-btn"
            data-running={isRunning ? 'true' : 'false'}
            onClick={handleToggleRun}
          >
            {isRunning ? <Square size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
            <span>{isRunning ? 'STOP' : 'RUN'}</span>
          </button>

          {showScore && (
            <div className="mb-score-badge" aria-live="polite">
              <Star size={18} fill="#ffd24c" color="#ffd24c" />
              <span>{score}</span>
            </div>
          )}
        </div>

        <div className="mb-toolbar-right">
          <button
            type="button"
            className="mb-tool-btn"
            data-active={drawer === 'recipes' ? 'true' : 'false'}
            onClick={() => setDrawer((d) => (d === 'recipes' ? 'none' : 'recipes'))}
          >
            <Sparkles size={16} color="#ffd24c" />
            <span>Recipes</span>
          </button>

          <button
            type="button"
            className="mb-tool-btn"
            data-active={drawer === 'python' ? 'true' : 'false'}
            onClick={() => setDrawer((d) => (d === 'python' ? 'none' : 'python'))}
          >
            <Code2 size={16} color="#38e2c4" />
            <span>Python</span>
          </button>

          <button
            type="button"
            className="mb-tool-btn"
            data-active={drawer === 'json' ? 'true' : 'false'}
            onClick={() => {
              setJsonFeedback(null);
              setJsonInput(serializeProgram(program));
              setDrawer((d) => (d === 'json' ? 'none' : 'json'));
            }}
          >
            <FileJson size={16} color="#ff5ca8" />
            <span>Save / Load</span>
          </button>
        </div>
      </div>

      {/* Progressive Disclosure Drawers */}
      {drawer === 'recipes' && (
        <div className="mb-drawer">
          <div className="mb-drawer-head">
            <span className="mb-drawer-title">
              <Sparkles size={18} color="#ffd24c" />
              <span>Magic Recipes</span>
            </span>
            <button type="button" className="mb-icon-mini" onClick={() => setDrawer('none')} aria-label="Close Recipes">
              <X size={16} />
            </button>
          </div>
          <div className="mb-recipe-grid">
            <button
              type="button"
              className="mb-recipe-card"
              onClick={() => handleLoadRecipe(createStarterProgram())}
            >
              <RotateCcw size={24} color="#38e2c4" />
              <span>Simple Starter</span>
            </button>
            {MAGIC_RECIPES.map((recipe) => (
              <button
                key={recipe.id}
                type="button"
                className="mb-recipe-card"
                onClick={() => handleLoadRecipe(recipe)}
              >
                <span style={{ fontSize: 26 }}>{recipe.icon ?? '✨'}</span>
                <span>{recipe.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {drawer === 'python' && (
        <div className="mb-drawer">
          <div className="mb-drawer-head">
            <span className="mb-drawer-title">
              <Code2 size={18} color="#38e2c4" />
              <span>Keybow 2040 CircuitPython (code.py)</span>
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="mb-tool-btn" onClick={handleCopyPython}>
                {copiedCode ? <Check size={15} color="#49e67c" /> : <Copy size={15} />}
                <span>{copiedCode ? 'Copied!' : 'Copy'}</span>
              </button>
              <button
                type="button"
                className="mb-tool-btn"
                onClick={() => handleDownloadFile('code.py', pythonCode, 'text/x-python')}
              >
                <Download size={15} />
                <span>Download</span>
              </button>
              <button type="button" className="mb-icon-mini" onClick={() => setDrawer('none')} aria-label="Close Python">
                <X size={16} />
              </button>
            </div>
          </div>
          <pre className="mb-code-pre">
            <code>{pythonCode}</code>
          </pre>
        </div>
      )}

      {drawer === 'json' && (
        <div className="mb-drawer">
          <div className="mb-drawer-head">
            <span className="mb-drawer-title">
              <FileJson size={18} color="#ff5ca8" />
              <span>Export / Import Program JSON</span>
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="mb-tool-btn"
                onClick={() =>
                  handleDownloadFile(
                    `${program.id || 'magic-blocks'}.json`,
                    serializeProgram(program),
                    'application/json',
                  )
                }
              >
                <Download size={15} />
                <span>Download JSON</span>
              </button>
              <button type="button" className="mb-icon-mini" onClick={() => setDrawer('none')} aria-label="Close JSON">
                <X size={16} />
              </button>
            </div>
          </div>
          <textarea
            className="mb-json-area"
            value={jsonInput}
            onChange={(e) => setJsonInput(e.target.value)}
            aria-label="Program JSON"
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="mb-tool-btn" onClick={handleImportJson}>
              <span>Load JSON</span>
            </button>
            {jsonFeedback && (
              <span
                style={{
                  fontWeight: 800,
                  fontSize: 13,
                  color: jsonFeedback.ok ? '#49e67c' : '#ff6b81',
                }}
              >
                {jsonFeedback.msg}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Main Block Drawer + Interlocking Workspace */}
      <div className="mb-layout">
        {/* Visual Block Drawer */}
        <aside className="mb-palette" aria-label="Block Drawer">
          <div className="mb-cat-tabs" role="tablist">
            {CATEGORY_META.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={category === cat.id}
                className="mb-cat-tab"
                data-active={category === cat.id ? 'true' : 'false'}
                style={category === cat.id ? { borderColor: cat.color } : undefined}
                onClick={() => {
                  setCategory(cat.id);
                  sound.play('tap');
                }}
              >
                <span style={{ fontSize: 18 }}>{cat.icon}</span>
                <span>{cat.label}</span>
              </button>
            ))}
          </div>

          <div className="mb-palette-list">
            {visiblePalette.map((item) => (
              <button
                key={item.id}
                type="button"
                className="mb-palette-item"
                style={paletteBgStyle(item.category)}
                draggable
                onDragStart={(ev) => {
                  dragPayloadRef.current = { kind: 'palette', itemId: item.id };
                  ev.dataTransfer.effectAllowed = 'copy';
                }}
                onClick={() => addFromPalette(item)}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 18 }}>{item.icon}</span>
                  <span>{item.label}</span>
                </span>
                <span className="mb-palette-plus" aria-hidden="true">
                  <Plus size={15} />
                </span>
              </button>
            ))}
          </div>
        </aside>

        {/* Interlocking Rule Canvas */}
        <section className="mb-workspace" aria-label="Magic Blocks Workspace">
          {program.rules.map((rule) => {
            const isSelected = insertTarget.kind === 'rule' && insertTarget.ruleId === rule.id;
            const hatActive = activeBlockId === rule.hat.id;

            return (
              <div
                key={rule.id}
                className="mb-rule-stack"
                data-selected={isSelected ? 'true' : 'false'}
                onClick={() => {
                  if (insertTarget.ruleId !== rule.id || insertTarget.kind !== 'rule') {
                    setInsertTarget({ kind: 'rule', ruleId: rule.id });
                  }
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const payload = dragPayloadRef.current;
                  dragPayloadRef.current = null;
                  if (payload?.kind === 'palette') {
                    const item = PALETTE_ITEMS.find((p) => p.id === payload.itemId);
                    if (item) addFromPalette(item, { kind: 'rule', ruleId: rule.id });
                  }
                }}
              >
                {/* Yellow Event Hat Block */}
                <div className={`mb-block mb-block-hat${hatActive ? ' mb-block-active' : ''}`}>
                  {rule.hat.kind === 'when_key' && (
                    <>
                      <span>⚡ When</span>
                      <button
                        type="button"
                        className="mb-chip"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPicker({
                            kind: 'key',
                            allowTrigger: false,
                            current: rule.hat.kind === 'when_key' ? rule.hat.keyIndex : 0,
                            onPick: (val) => {
                              if (typeof val === 'number') {
                                updateHat(rule.id, (h) =>
                                  h.kind === 'when_key' ? { ...h, keyIndex: val } : h,
                                );
                              }
                            },
                          });
                        }}
                      >
                        <MiniKeyIcon keyIndex={rule.hat.keyIndex} />
                        <span>Key {rule.hat.keyIndex + 1}</span>
                      </button>
                      <span>Pressed</span>
                    </>
                  )}

                  {rule.hat.kind === 'when_any_key' && <span>🌟 When Any Key Pressed</span>}

                  {rule.hat.kind === 'when_start' && <span>🚀 When ▶ Run Clicked</span>}

                  {rule.hat.kind === 'every_tick' && (
                    <>
                      <span>⏱️ Every</span>
                      <button
                        type="button"
                        className="mb-chip"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateHat(rule.id, (h) => {
                            if (h.kind !== 'every_tick') return h;
                            const next: TickIntervalMs =
                              h.intervalMs === 250 ? 500 : h.intervalMs === 500 ? 1000 : 250;
                            return { ...h, intervalMs: next };
                          });
                        }}
                      >
                        {rule.hat.intervalMs === 250
                          ? 'Fast (0.25s)'
                          : rule.hat.intervalMs === 500
                            ? 'Medium (0.5s)'
                            : 'Slow (1s)'}
                      </button>
                    </>
                  )}

                  {program.rules.length > 1 && (
                    <span className="mb-block-controls">
                      <button
                        type="button"
                        className="mb-icon-mini"
                        aria-label="Remove rule"
                        title="Delete Rule"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteRule(rule.id);
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </span>
                  )}
                </div>

                {/* Stacked Action & Control Blocks */}
                {rule.body.map((node) => renderBlockNode(rule.id, node))}

                {rule.body.length === 0 && (
                  <div className="mb-drop-hint" data-targeted={isSelected ? 'true' : 'false'}>
                    <Plus size={15} />
                    <span>Tap any block on the left to snap it here!</span>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      </div>

      {/* Visual Pickers (4x4 Key Picker, Big Color Dots, Sounds, Mascot Moods) */}
      {picker && (
        <div
          className="mb-popover-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setPicker(null)}
        >
          <div className="mb-popover-card" onClick={(e) => e.stopPropagation()}>
            {picker.kind === 'key' && (
              <>
                <div style={{ fontWeight: 900, fontSize: 16 }}>Tap a Keybow Button!</div>
                <div className="mb-picker-grid">
                  {Array.from({ length: 16 }, (_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="mb-picker-key"
                      data-selected={picker.current === idx ? 'true' : 'false'}
                      onClick={() => {
                        picker.onPick(idx);
                        sound.play('tap', idx);
                        setPicker(null);
                      }}
                    >
                      {idx + 1}
                    </button>
                  ))}
                </div>
                {picker.allowTrigger && (
                  <button
                    type="button"
                    className="mb-tool-btn"
                    data-active={picker.current === 'trigger' ? 'true' : 'false'}
                    onClick={() => {
                      picker.onPick('trigger');
                      sound.play('sparkle');
                      setPicker(null);
                    }}
                  >
                    <span>✨ Whichever Key Was Pressed</span>
                  </button>
                )}
              </>
            )}

            {picker.kind === 'color' && (
              <>
                <div style={{ fontWeight: 900, fontSize: 16 }}>Pick a Glow Color!</div>
                <div className="mb-picker-swatches">
                  {BLOCK_COLORS.map((c) => (
                    <button
                      key={c.name}
                      type="button"
                      aria-label={c.name}
                      className="mb-picker-swatch"
                      style={{ background: rgbToCss(c.rgb) }}
                      onClick={() => {
                        picker.onPick(c.rgb);
                        sound.play('tap', 8);
                        setPicker(null);
                      }}
                    />
                  ))}
                </div>
                {picker.allowRandom && (
                  <button
                    type="button"
                    className="mb-tool-btn"
                    onClick={() => {
                      picker.onPick('random');
                      sound.play('sparkle');
                      setPicker(null);
                    }}
                  >
                    <span>🌈 Random Rainbow Color</span>
                  </button>
                )}
              </>
            )}

            {picker.kind === 'sound' && (
              <>
                <div style={{ fontWeight: 900, fontSize: 16 }}>Pick a Silly Sound!</div>
                <div className="mb-picker-options">
                  {BLOCK_SOUND_OPTIONS.map((opt) => (
                    <button
                      key={opt.cue}
                      type="button"
                      className="mb-picker-opt"
                      onClick={() => {
                        picker.onPick(opt.cue);
                        setPicker(null);
                      }}
                    >
                      <span style={{ fontSize: 20 }}>{opt.icon}</span>
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {picker.kind === 'mood' && (
              <>
                <div style={{ fontWeight: 900, fontSize: 16 }}>Pick Beep&apos;s Mood!</div>
                <div className="mb-picker-options">
                  {BLOCK_MOOD_OPTIONS.map((opt) => (
                    <button
                      key={opt.mood}
                      type="button"
                      className="mb-picker-opt"
                      onClick={() => {
                        picker.onPick(opt.mood);
                        sound.play('giggle');
                        setPicker(null);
                      }}
                    >
                      <span style={{ fontSize: 20 }}>{opt.icon}</span>
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
