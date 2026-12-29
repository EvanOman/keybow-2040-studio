import type { SoundCue, SoundEngineAPI } from '../shared/audioTypes';
import { safeLoadStorage, safeSaveStorage } from '../shared/types';

const AUDIO_MUTE_STORAGE_KEY = 'keybow.audio.muted.v1';

/**
 * 16-note C-major pentatonic scale spanning 3 warm, joyful octaves (C4..C7),
 * mapped cleanly to UI keys 0..15 so every random kid press sounds musical!
 */
export const PENTATONIC_FREQS: readonly number[] = [
  261.63, // 0: C4
  293.66, // 1: D4
  329.63, // 2: E4
  392.0, // 3: G4
  440.0, // 4: A4
  523.25, // 5: C5
  587.33, // 6: D5
  659.25, // 7: E5
  783.99, // 8: G5
  880.0, // 9: A5
  1046.5, // 10: C6
  1174.66, // 11: D6
  1318.51, // 12: E6
  1567.98, // 13: G6
  1760.0, // 14: A6
  2093.0, // 15: C7
] as const;

type AudioContextCtor = new () => AudioContext;

function getAudioContextConstructor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function clampIndex(idx: number): number {
  if (!Number.isFinite(idx)) return 0;
  return Math.max(0, Math.min(15, Math.round(idx)));
}

function semitoneRatio(semitones: number): number {
  return Math.pow(2, semitones / 12);
}

/**
 * Original 100% procedural Web Audio synthesizer for Keybow Wonder Studio.
 * Zero external files, zero network calls, crash-proof in headless Node/tests.
 */
export function createSoundEngine(): SoundEngineAPI {
  let muted = safeLoadStorage<boolean>(
    AUDIO_MUTE_STORAGE_KEY,
    false,
    (v): v is boolean => typeof v === 'boolean',
  );
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let noiseBuffer: AudioBuffer | null = null;

  function ensureContext(): { ctx: AudioContext; out: AudioNode } | null {
    if (muted) return null;
    try {
      if (!ctx) {
        const Ctor = getAudioContextConstructor();
        if (!Ctor) return null;
        ctx = new Ctor();
        master = ctx.createGain();
        master.gain.value = 0.55;

        if (typeof ctx.createDynamicsCompressor === 'function') {
          const comp = ctx.createDynamicsCompressor();
          comp.threshold.value = -14;
          comp.knee.value = 18;
          comp.ratio.value = 6;
          comp.attack.value = 0.004;
          comp.release.value = 0.14;
          master.connect(comp);
          comp.connect(ctx.destination);
        } else {
          master.connect(ctx.destination);
        }
      }
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {
          // Ignore autoplay rejection until user interaction unlocks audio
        });
      }
      if (!master) return null;
      return { ctx, out: master };
    } catch {
      return null;
    }
  }

  function getNoiseBuffer(audioCtx: AudioContext): AudioBuffer | null {
    try {
      if (noiseBuffer && noiseBuffer.sampleRate === audioCtx.sampleRate) {
        return noiseBuffer;
      }
      const len = Math.max(1, Math.floor(audioCtx.sampleRate * 0.6));
      const buffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      noiseBuffer = buffer;
      return buffer;
    } catch {
      return null;
    }
  }

  function tone(
    audioCtx: AudioContext,
    out: AudioNode,
    opts: {
      type?: OscillatorType;
      startFreq: number;
      endFreq?: number;
      startTime: number;
      duration: number;
      gain?: number;
      attack?: number;
      filterFreq?: number;
      filterType?: BiquadFilterType;
      q?: number;
    },
  ): void {
    const osc = audioCtx.createOscillator();
    const env = audioCtx.createGain();
    const t0 = opts.startTime;
    const dur = Math.max(0.02, opts.duration);
    const peak = opts.gain ?? 0.25;
    const attack = Math.min(dur * 0.4, opts.attack ?? 0.008);

    osc.type = opts.type ?? 'sine';
    osc.frequency.setValueAtTime(Math.max(20, opts.startFreq), t0);
    if (opts.endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.endFreq), t0 + dur);
    }

    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(peak, t0 + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    if (opts.filterFreq !== undefined) {
      const filt = audioCtx.createBiquadFilter();
      filt.type = opts.filterType ?? 'lowpass';
      filt.frequency.setValueAtTime(opts.filterFreq, t0);
      if (opts.q !== undefined) filt.Q.setValueAtTime(opts.q, t0);
      osc.connect(filt);
      filt.connect(env);
    } else {
      osc.connect(env);
    }

    env.connect(out);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  function noiseBurst(
    audioCtx: AudioContext,
    out: AudioNode,
    opts: {
      startTime: number;
      duration: number;
      gain?: number;
      filterType?: BiquadFilterType;
      startFreq: number;
      endFreq?: number;
      q?: number;
    },
  ): void {
    const buf = getNoiseBuffer(audioCtx);
    if (!buf) return;
    const src = audioCtx.createBufferSource();
    src.buffer = buf;

    const filt = audioCtx.createBiquadFilter();
    filt.type = opts.filterType ?? 'bandpass';
    filt.frequency.setValueAtTime(opts.startFreq, opts.startTime);
    if (opts.endFreq !== undefined) {
      filt.frequency.exponentialRampToValueAtTime(
        Math.max(40, opts.endFreq),
        opts.startTime + opts.duration,
      );
    }
    if (opts.q !== undefined) filt.Q.setValueAtTime(opts.q, opts.startTime);

    const env = audioCtx.createGain();
    env.gain.setValueAtTime(0.0001, opts.startTime);
    env.gain.linearRampToValueAtTime(opts.gain ?? 0.2, opts.startTime + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, opts.startTime + opts.duration);

    src.connect(filt);
    filt.connect(env);
    env.connect(out);
    src.start(opts.startTime);
    src.stop(opts.startTime + opts.duration + 0.02);
  }

  function playNote(
    keyIndex: number,
    style: 'marimba' | 'synth' | 'bell' | 'bass' = 'marimba',
  ): void {
    const ready = ensureContext();
    if (!ready) return;
    try {
      const { ctx: audioCtx, out } = ready;
      const now = audioCtx.currentTime;
      const idx = clampIndex(keyIndex);
      const baseFreq = PENTATONIC_FREQS[idx] ?? 440;

      if (style === 'marimba') {
        tone(audioCtx, out, {
          type: 'sine',
          startFreq: baseFreq,
          startTime: now,
          duration: 0.28,
          gain: 0.3,
          attack: 0.004,
        });
        tone(audioCtx, out, {
          type: 'triangle',
          startFreq: baseFreq * 4,
          endFreq: baseFreq * 2,
          startTime: now,
          duration: 0.045,
          gain: 0.12,
          attack: 0.002,
        });
      } else if (style === 'synth') {
        tone(audioCtx, out, {
          type: 'sawtooth',
          startFreq: baseFreq,
          startTime: now,
          duration: 0.26,
          gain: 0.16,
          attack: 0.01,
          filterFreq: Math.min(4800, baseFreq * 4.5),
          filterType: 'lowpass',
          q: 2.2,
        });
        tone(audioCtx, out, {
          type: 'triangle',
          startFreq: baseFreq * 1.004,
          startTime: now,
          duration: 0.24,
          gain: 0.14,
          attack: 0.01,
        });
      } else if (style === 'bell') {
        tone(audioCtx, out, {
          type: 'sine',
          startFreq: baseFreq,
          startTime: now,
          duration: 0.55,
          gain: 0.24,
          attack: 0.004,
        });
        tone(audioCtx, out, {
          type: 'sine',
          startFreq: baseFreq * 2.756,
          startTime: now,
          duration: 0.34,
          gain: 0.09,
          attack: 0.003,
        });
      } else {
        // Warm bouncy bass
        const bassFreq = Math.max(55, baseFreq / 4);
        tone(audioCtx, out, {
          type: 'triangle',
          startFreq: bassFreq * 1.04,
          endFreq: bassFreq,
          startTime: now,
          duration: 0.34,
          gain: 0.38,
          attack: 0.008,
          filterFreq: 420,
          filterType: 'lowpass',
        });
        tone(audioCtx, out, {
          type: 'sine',
          startFreq: bassFreq,
          startTime: now,
          duration: 0.36,
          gain: 0.28,
          attack: 0.008,
        });
      }
    } catch {
      // Never crash gameplay on audio error
    }
  }

  function play(cue: SoundCue, pitchIndex = 0): void {
    const ready = ensureContext();
    if (!ready) return;
    try {
      const { ctx: audioCtx, out } = ready;
      const now = audioCtx.currentTime;
      const pitchShift = semitoneRatio((pitchIndex % 12) * 0.75);

      switch (cue) {
        case 'tap': {
          tone(audioCtx, out, {
            type: 'triangle',
            startFreq: 680 * pitchShift,
            endFreq: 260 * pitchShift,
            startTime: now,
            duration: 0.065,
            gain: 0.22,
            attack: 0.003,
          });
          break;
        }
        case 'pop': {
          tone(audioCtx, out, {
            type: 'sine',
            startFreq: 240 * pitchShift,
            endFreq: 780 * pitchShift,
            startTime: now,
            duration: 0.075,
            gain: 0.28,
            attack: 0.004,
          });
          break;
        }
        case 'boing': {
          const osc = audioCtx.createOscillator();
          const lfo = audioCtx.createOscillator();
          const lfoGain = audioCtx.createGain();
          const env = audioCtx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(145 * pitchShift, now);
          osc.frequency.exponentialRampToValueAtTime(490 * pitchShift, now + 0.09);
          osc.frequency.exponentialRampToValueAtTime(220 * pitchShift, now + 0.21);
          osc.frequency.exponentialRampToValueAtTime(380 * pitchShift, now + 0.34);

          lfo.frequency.setValueAtTime(22, now);
          lfoGain.gain.setValueAtTime(36, now);
          lfo.connect(lfoGain);
          lfoGain.connect(osc.frequency);

          env.gain.setValueAtTime(0.0001, now);
          env.gain.linearRampToValueAtTime(0.32, now + 0.01);
          env.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);

          osc.connect(env);
          env.connect(out);
          osc.start(now);
          lfo.start(now);
          osc.stop(now + 0.4);
          lfo.stop(now + 0.4);
          break;
        }
        case 'frog': {
          // Cheerful cartoon double "rib-bit!"
          tone(audioCtx, out, {
            type: 'sawtooth',
            startFreq: 175 * pitchShift,
            endFreq: 420 * pitchShift,
            startTime: now,
            duration: 0.085,
            gain: 0.22,
            filterType: 'bandpass',
            filterFreq: 780 * pitchShift,
            q: 4,
          });
          tone(audioCtx, out, {
            type: 'sawtooth',
            startFreq: 215 * pitchShift,
            endFreq: 560 * pitchShift,
            startTime: now + 0.095,
            duration: 0.11,
            gain: 0.25,
            filterType: 'bandpass',
            filterFreq: 960 * pitchShift,
            q: 4.5,
          });
          break;
        }
        case 'bonk': {
          // Funny hollow cartoon bonk + dizzy slide
          tone(audioCtx, out, {
            type: 'triangle',
            startFreq: 310,
            endFreq: 92,
            startTime: now,
            duration: 0.24,
            gain: 0.35,
            attack: 0.004,
          });
          tone(audioCtx, out, {
            type: 'square',
            startFreq: 190,
            endFreq: 80,
            startTime: now,
            duration: 0.18,
            gain: 0.12,
            filterType: 'lowpass',
            filterFreq: 540,
          });
          noiseBurst(audioCtx, out, {
            startTime: now,
            duration: 0.06,
            gain: 0.18,
            filterType: 'bandpass',
            startFreq: 480,
          });
          break;
        }
        case 'zap': {
          tone(audioCtx, out, {
            type: 'sawtooth',
            startFreq: 1750,
            endFreq: 220,
            startTime: now,
            duration: 0.15,
            gain: 0.2,
            filterType: 'bandpass',
            filterFreq: 1900,
            q: 2.5,
          });
          tone(audioCtx, out, {
            type: 'square',
            startFreq: 980,
            endFreq: 1420,
            startTime: now + 0.04,
            duration: 0.12,
            gain: 0.12,
          });
          noiseBurst(audioCtx, out, {
            startTime: now,
            duration: 0.09,
            gain: 0.16,
            filterType: 'highpass',
            startFreq: 3400,
          });
          break;
        }
        case 'laser': {
          tone(audioCtx, out, {
            type: 'sawtooth',
            startFreq: 1480 * pitchShift,
            endFreq: 185 * pitchShift,
            startTime: now,
            duration: 0.22,
            gain: 0.22,
            filterType: 'lowpass',
            filterFreq: 2600,
            q: 5,
          });
          break;
        }
        case 'duck': {
          // Playful double "quack-quack!"
          for (let i = 0; i < 2; i++) {
            const t = now + i * 0.13;
            const osc = audioCtx.createOscillator();
            const filt = audioCtx.createBiquadFilter();
            const env = audioCtx.createGain();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(340 * pitchShift, t);
            osc.frequency.exponentialRampToValueAtTime(245 * pitchShift, t + 0.1);

            filt.type = 'bandpass';
            filt.Q.setValueAtTime(5.5, t);
            filt.frequency.setValueAtTime(1180 * pitchShift, t);
            filt.frequency.exponentialRampToValueAtTime(520 * pitchShift, t + 0.1);

            env.gain.setValueAtTime(0.0001, t);
            env.gain.linearRampToValueAtTime(0.32, t + 0.012);
            env.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);

            osc.connect(filt);
            filt.connect(env);
            env.connect(out);
            osc.start(t);
            osc.stop(t + 0.12);
          }
          break;
        }
        case 'bell': {
          const f = 880 * pitchShift;
          tone(audioCtx, out, {
            type: 'sine',
            startFreq: f,
            startTime: now,
            duration: 0.5,
            gain: 0.24,
          });
          tone(audioCtx, out, {
            type: 'sine',
            startFreq: f * 2.756,
            startTime: now,
            duration: 0.3,
            gain: 0.09,
          });
          break;
        }
        case 'drum-kick': {
          tone(audioCtx, out, {
            type: 'sine',
            startFreq: 165,
            endFreq: 42,
            startTime: now,
            duration: 0.19,
            gain: 0.48,
            attack: 0.003,
          });
          tone(audioCtx, out, {
            type: 'triangle',
            startFreq: 92,
            endFreq: 46,
            startTime: now,
            duration: 0.12,
            gain: 0.2,
            attack: 0.002,
          });
          break;
        }
        case 'drum-snare': {
          noiseBurst(audioCtx, out, {
            startTime: now,
            duration: 0.15,
            gain: 0.3,
            filterType: 'highpass',
            startFreq: 1450,
          });
          tone(audioCtx, out, {
            type: 'triangle',
            startFreq: 210,
            endFreq: 115,
            startTime: now,
            duration: 0.09,
            gain: 0.26,
            attack: 0.002,
          });
          break;
        }
        case 'drum-hat': {
          noiseBurst(audioCtx, out, {
            startTime: now,
            duration: 0.055,
            gain: 0.22,
            filterType: 'highpass',
            startFreq: 6800,
          });
          break;
        }
        case 'drum-tom': {
          const base = 175 * pitchShift;
          tone(audioCtx, out, {
            type: 'sine',
            startFreq: base * 1.4,
            endFreq: base * 0.65,
            startTime: now,
            duration: 0.22,
            gain: 0.36,
            attack: 0.003,
          });
          break;
        }
        case 'giggle': {
          const notes = [520, 690, 580, 780];
          notes.forEach((freq, i) => {
            tone(audioCtx, out, {
              type: 'sine',
              startFreq: freq * 0.9,
              endFreq: freq * 1.12,
              startTime: now + i * 0.075,
              duration: 0.068,
              gain: 0.22,
              attack: 0.008,
            });
          });
          break;
        }
        case 'rocket': {
          noiseBurst(audioCtx, out, {
            startTime: now,
            duration: 0.58,
            gain: 0.34,
            filterType: 'lowpass',
            startFreq: 140,
            endFreq: 1400,
            q: 2,
          });
          tone(audioCtx, out, {
            type: 'sawtooth',
            startFreq: 95,
            endFreq: 520,
            startTime: now,
            duration: 0.56,
            gain: 0.16,
            filterType: 'lowpass',
            filterFreq: 880,
          });
          break;
        }
        case 'sparkle': {
          const arp = [783.99, 1046.5, 1318.51, 1567.98, 2093.0];
          arp.forEach((f, i) => {
            tone(audioCtx, out, {
              type: 'triangle',
              startFreq: f,
              startTime: now + i * 0.052,
              duration: 0.24,
              gain: 0.17,
              attack: 0.004,
            });
          });
          break;
        }
        case 'cheer': {
          const chord = [523.25, 659.25, 783.99, 1046.5];
          chord.forEach((f, i) => {
            tone(audioCtx, out, {
              type: 'triangle',
              startFreq: f,
              startTime: now + i * 0.065,
              duration: 0.38,
              gain: 0.2,
              attack: 0.008,
            });
          });
          break;
        }
        case 'countdown': {
          const stepFreqs = [440, 523.25, 659.25, 880];
          const f = stepFreqs[Math.max(0, Math.min(stepFreqs.length - 1, Math.round(pitchIndex)))] ?? 440;
          tone(audioCtx, out, {
            type: 'triangle',
            startFreq: f,
            startTime: now,
            duration: pitchIndex >= 3 ? 0.22 : 0.12,
            gain: 0.26,
            attack: 0.005,
          });
          break;
        }
        case 'hot': {
          tone(audioCtx, out, {
            type: 'sine',
            startFreq: 987.77,
            startTime: now,
            duration: 0.11,
            gain: 0.24,
          });
          tone(audioCtx, out, {
            type: 'sine',
            startFreq: 1318.51,
            startTime: now + 0.085,
            duration: 0.15,
            gain: 0.26,
          });
          break;
        }
        case 'warm': {
          tone(audioCtx, out, {
            type: 'sine',
            startFreq: 587.33,
            endFreq: 698.46,
            startTime: now,
            duration: 0.16,
            gain: 0.24,
          });
          break;
        }
        case 'cold': {
          tone(audioCtx, out, {
            type: 'sine',
            startFreq: 349.23,
            endFreq: 261.63,
            startTime: now,
            duration: 0.22,
            gain: 0.22,
          });
          break;
        }
        case 'win': {
          const melody = [
            { f: 523.25, t: 0, d: 0.14 },
            { f: 659.25, t: 0.11, d: 0.14 },
            { f: 783.99, t: 0.22, d: 0.16 },
            { f: 1046.5, t: 0.34, d: 0.48 },
          ];
          melody.forEach((n) => {
            tone(audioCtx, out, {
              type: 'triangle',
              startFreq: n.f,
              startTime: now + n.t,
              duration: n.d,
              gain: 0.24,
              attack: 0.006,
            });
            tone(audioCtx, out, {
              type: 'sine',
              startFreq: n.f * 2,
              startTime: now + n.t,
              duration: n.d * 0.7,
              gain: 0.08,
              attack: 0.006,
            });
          });
          break;
        }
      }
    } catch {
      // Ignore synthesis errors in restricted environments
    }
  }

  return {
    isMuted: () => muted,
    setMuted: (next: boolean) => {
      muted = Boolean(next);
      safeSaveStorage(AUDIO_MUTE_STORAGE_KEY, muted);
    },
    unlock: () => {
      if (muted) return;
      ensureContext();
    },
    play,
    playNote,
  };
}

export const soundEngine: SoundEngineAPI = createSoundEngine();
