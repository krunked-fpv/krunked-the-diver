/**
 * Procedural Web Audio OST + tactile SFX engine for Krunked the Diver.
 *
 * - Zero bundled sound files or embedded audio payloads. Optional decoded
 *   user-owned Custom Pack AudioBuffers override matching manifest keys per
 *   cue/track with seamless procedural fallback.
 * - Graph: voices → stem filters/gains → music bus ┐
 *          voices → sfx bus ────────────────────────┼→ master → pause low-pass → glue comp → brickwall limiter → out
 *          stem / sfx sends → generated-impulse reverb + filtered feedback echo ┘
 *   Reverb/echo/panner/detune are feature-detected so headless/legacy contexts degrade gracefully.
 * - Depth-adaptive score (see `musicScore.ts`): surface marimba/kalimba coast, shallows rhodes + bells,
 *   equal-power crossfade into medium minor-pentatonic sub pads & whale calls and taut abyss tension,
 *   night shimmer, boss drive layer, and a swung izakaya shamisen/koto groove that tracks dinner-rush energy.
 *   Notes are scheduled ahead on the AudioContext clock (lookahead sequencer) for tight timing at any FPS.
 * - SFX: every sim cue is resolved to a context-specific voice (see `cueRouting.ts`) with per-cue
 *   micro-cooldowns, strict polyphony caps, and click-free exponential envelopes.
 */
import type { RenderSettings, SimEvent, SimState } from "../contracts/index.js";
import { TUNING } from "../data/tuning.js";
import { harpoonChargeRatio, resolveAudioCues, type ProceduralCueId, type RoutedCue } from "./cueRouting.js";
import {
  BOSS_BASS_RIFF,
  IZAKAYA_BASS_ROOTS,
  IZAKAYA_PHRASES,
  SHALLOWS_BELL_ARP,
  STEM_IDS,
  STEM_SCORES,
  SURFACE_ARP,
  clamp01,
  computeDiveDepthMix,
  computeRushEnergy,
  computeStemTargets,
  dominantStem,
  izakayaTempoBpm,
  mtof,
  selectAmbientTrackKey,
  selectMusicLayer,
  selectMusicTrackKeyCandidates,
  stepDurationSec,
  type MusicLayerId,
  type StemId,
  type StemMix,
} from "./musicScore.js";

export {
  selectMusicLayer,
  selectMusicTrackKeyCandidates,
  computeStemTargets,
  computeDiveDepthMix,
  type MusicLayerId,
  type StemId,
  type StemMix,
} from "./musicScore.js";

/** Hard cap on simultaneously sounding one-shot voices (music + SFX). */
export const MAX_ACTIVE_VOICES = 32 as const;
/** Music may never occupy more than this many voices. */
export const MAX_MUSIC_VOICES = 16 as const;
/** Voices always kept free for SFX regardless of music load. */
const SFX_VOICE_RESERVE = 10 as const;

const LOOKAHEAD_SEC = 0.16;
const MAX_STEPS_PER_UPDATE = 8;
const LOOP_IDLE_TEARDOWN_SEC = 2.5;
const BED_IDLE_TEARDOWN_SEC = 4;

/** Per-cue anti-spam micro-cooldowns (seconds). */
const CUE_COOLDOWN_SEC: Partial<Record<ProceduralCueId, number>> = {
  qte_tick: 0.03,
  harpoon_reel: 0.045,
  harpoon_hit: 0.03,
  dash_bubbles: 0.12,
  swim_kick: 0.08,
  coin_tip: 0.04,
  wasabi_grate: 0.05,
  wasabi_scrape_miss: 0.06,
  customer_enter: 0.35,
  o2_warning: 0.4,
  o2_urgent: 0.4,
  pressure_creak: 0.35,
  diver_hit: 0.08,
  rank_fanfare: 0.8,
  recipe_fanfare: 0.6,
  boss_trophy: 0.8,
  salvage_drone: 0.3,
  service_gong: 0.5,
  last_spurt_gong: 0.8,
  splash_enter: 0.4,
  zone_shift_down: 0.8,
  zone_shift_up: 0.8,
  uv_flare: 0.3,
  sonar_ping: 0.3,
  catch_1: 0.08,
  catch_2: 0.08,
  catch_3: 0.08,
  pickup: 0.05,
  ui_move: 0.03,
  overweight_clunk: 0.4,
  generic: 0.05,
};
const DEFAULT_CUE_COOLDOWN_SEC = 0.035;
const CUSTOM_SFX_COOLDOWN_SEC = 0.03;

type Bus = "sfx" | "music";
type LoopingSlot = "music" | "ambient" | "pour";

interface LoopingTrackHandle {
  readonly key: string;
  readonly buffer: AudioBuffer;
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
}

/** One oscillator partial of a voice: frequency ratio, level, optional waveform, decay fraction, detune cents. */
interface PartialSpec {
  readonly r: number;
  readonly l: number;
  readonly t?: OscillatorType;
  readonly d?: number;
  readonly c?: number;
}

interface NoiseSpec {
  readonly l: number;
  readonly ft: BiquadFilterType;
  readonly f0: number;
  readonly f1?: number;
  readonly q?: number;
  /** Noise layer duration (defaults to voice duration). */
  readonly d?: number;
}

interface FilterSpec {
  readonly t?: BiquadFilterType;
  readonly f0: number;
  /** Optional fast "open" target reached early in the note (brass-style filter envelope). */
  readonly peak?: number;
  readonly f1?: number;
  readonly q?: number;
}

interface VoiceSpec {
  readonly bus: Bus;
  readonly stem?: StemId;
  readonly f?: number;
  readonly f1?: number;
  readonly glide?: number;
  readonly path?: readonly (readonly [number, number])[];
  readonly type?: OscillatorType;
  readonly partials?: readonly PartialSpec[];
  readonly noise?: NoiseSpec;
  readonly a?: number;
  readonly hold?: number;
  readonly dur: number;
  readonly peak: number;
  /** Absolute AudioContext start time (music scheduling). */
  readonly at?: number;
  /** Relative delay from now (SFX). */
  readonly delay?: number;
  readonly lp?: FilterSpec;
  readonly wet?: number;
  readonly echo?: number;
  readonly pan?: number;
}

type SfxSpec = Omit<VoiceSpec, "bus" | "stem" | "at">;
type MusicSpec = Omit<VoiceSpec, "bus" | "stem" | "at" | "delay" | "wet" | "echo">;

interface StemRuntime {
  readonly id: StemId;
  readonly input: BiquadFilterNode;
  readonly gain: GainNode;
  readonly sends: GainNode[];
  level: number;
  target: number;
  nextStepTime: number;
  step: number;
  active: boolean;
}

interface PadRuntime {
  readonly sub: OscillatorNode;
  readonly subGain: GainNode;
  readonly tones: OscillatorNode[];
  readonly toneDetuneMul: number[];
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
  readonly sends: GainNode[];
}

interface BedRuntime {
  readonly src: AudioBufferSourceNode;
  readonly surfFilter: BiquadFilterNode;
  readonly surfGain: GainNode;
  readonly humFilter: BiquadFilterNode;
  readonly humGain: GainNode;
  idleSec: number;
}

interface LoopVoice {
  readonly sources: AudioScheduledSourceNode[];
  readonly oscs: OscillatorNode[];
  readonly nodes: AudioNode[];
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
  idleSec: number;
}

type LoopSlot = "charge" | "scooter" | "pourTea" | "pourBeer";

const MARIMBA: readonly PartialSpec[] = [
  { r: 1, l: 1 },
  { r: 3.99, l: 0.3, d: 0.1 },
];
const KALIMBA: readonly PartialSpec[] = [
  { r: 1, l: 1 },
  { r: 5.4, l: 0.2, d: 0.08 },
  { r: 2.0, l: 0.1, d: 0.3 },
];
const BELL: readonly PartialSpec[] = [
  { r: 1, l: 1 },
  { r: 2.76, l: 0.3, d: 0.35 },
  { r: 5.4, l: 0.1, d: 0.15 },
];
const CHIME: readonly PartialSpec[] = [
  { r: 1, l: 1 },
  { r: 2.0, l: 0.25, d: 0.4 },
  { r: 3.0, l: 0.08, d: 0.2 },
];
const KOTO: readonly PartialSpec[] = [
  { r: 1, l: 1, t: "triangle" },
  { r: 2.0, l: 0.35, d: 0.4 },
  { r: 3.0, l: 0.12, d: 0.2 },
];
const UPRIGHT: readonly PartialSpec[] = [
  { r: 1, l: 1, t: "triangle" },
  { r: 2.0, l: 0.22, d: 0.3 },
];
const COIN: readonly PartialSpec[] = [
  { r: 1, l: 1 },
  { r: 1.34, l: 0.6, d: 0.5 },
  { r: 2.66, l: 0.2, d: 0.3 },
];

function pick<T>(arr: readonly T[], i: number): T {
  const n = arr.length;
  return arr[((Math.floor(i) % n) + n) % n]!;
}

function chordPartials(midis: readonly number[], type: OscillatorType, spread = 0): PartialSpec[] {
  const base = midis[0] ?? 60;
  const baseHz = mtof(base);
  const out: PartialSpec[] = [];
  const level = 1 / Math.max(1, midis.length);
  for (let i = 0; i < midis.length; i++) {
    out.push({ r: mtof(midis[i]!) / baseHz, l: level, t: type, c: spread ? (i % 2 === 0 ? spread : -spread) : 0 });
  }
  return out;
}

function detuneParam(osc: OscillatorNode): AudioParam | null {
  const p = (osc as { detune?: AudioParam }).detune;
  return p && typeof p.setValueAtTime === "function" ? p : null;
}

export class SynthAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private pauseFilter: BiquadFilterNode | null = null;
  private musicWetBus: GainNode | null = null;
  private musicEchoBus: GainNode | null = null;
  private sfxWetBus: GainNode | null = null;
  private sfxEchoBus: GainNode | null = null;
  private persistentNodes: AudioNode[] = [];
  private noiseBuffer: AudioBuffer | null = null;
  private noiseDurSec = 1;
  private pinkBuffer: AudioBuffer | null = null;
  private pinkDurSec = 1;

  private stems = new Map<StemId, StemRuntime>();
  private pad: PadRuntime | null = null;
  private bed: BedRuntime | null = null;
  private loops: Partial<Record<LoopSlot, LoopVoice>> = {};
  private paramTargets = new Map<AudioParam, number>();

  private currentLayer: MusicLayerId = "none";
  private dominant: StemId | null = null;
  private customBuffers = new Map<string, AudioBuffer>();
  private customMusicTrack: LoopingTrackHandle | null = null;
  private customAmbientTrack: LoopingTrackHandle | null = null;
  private customPourTrack: LoopingTrackHandle | null = null;

  private unlocked = false;
  private hiddenSuspended = false;
  private paused = false;
  private musicVoices = 0;
  private sfxVoices = 0;
  private rng = 0x51a7f321;
  private transportAnchor = 0;
  private cueLastAt = new Map<string, number>();
  private telegraphIds = new Set<number>();
  private telegraphScratch = new Set<number>();
  private bubbleTimerSec = 1.1;
  private pourTimerSec = 0;
  private fizzTimerSec = 0;
  private ambienceTimerSec = 0;
  private swellPhaseA = 0;
  private swellPhaseB = 0;
  private swayPhaseRad = 0;
  private servePulse = 0;
  private rushEnergy = 0;
  private tipCombo = 0;
  private lastTipAt = -10;
  private qteFlip = false;
  private lastChargeRatio = 0;
  private abyssIntensity = 0;

  getActiveVoiceCount(): number {
    return this.musicVoices + this.sfxVoices;
  }

  getMaxVoices(): number {
    return MAX_ACTIVE_VOICES;
  }

  getCurrentMusicLayer(): MusicLayerId {
    return this.currentLayer;
  }

  /** Smoothed live stem levels (0..1) for debugging / tests. */
  getStemLevels(): StemMix {
    const out: Record<StemId, number> = {
      surface: 0,
      shallows: 0,
      medium: 0,
      abyss: 0,
      night: 0,
      boss: 0,
      izakaya: 0,
    };
    for (const s of this.stems.values()) out[s.id] = s.level;
    return out;
  }

  getRushEnergy(): number {
    return this.rushEnergy;
  }

  isUnlocked(): boolean {
    return this.unlocked;
  }

  /** True when a user gesture should (re)attempt `unlock()` (no context yet, suspended, or iOS-interrupted). */
  needsUnlock(): boolean {
    return !this.ctx || (this.ctx.state !== "running" && !this.hiddenSuspended);
  }

  getDecodeContext(): AudioContext | null {
    return this.ctx && typeof this.ctx.decodeAudioData === "function" ? this.ctx : null;
  }

  getCustomAudioCount(): number {
    return this.customBuffers.size;
  }

  getActiveCustomMusicKey(): string | null {
    return this.customMusicTrack?.key ?? null;
  }

  setCustomAudioBuffers(buffers: ReadonlyMap<string, AudioBuffer>): void {
    this.customBuffers = new Map(buffers);
    for (const slot of ["music", "ambient", "pour"] as const) {
      const active = this.getLoopingTrack(slot);
      if (active && this.customBuffers.get(active.key) !== active.buffer) {
        this.stopLoopingTrack(slot);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  unlock(): void {
    if (typeof window === "undefined") return;
    const AudioCtor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    try {
      if (!this.ctx) {
        const ctx = new AudioCtor();
        this.ctx = ctx;
        try {
          this.buildGraph(ctx);
        } catch (err) {
          this.ctx = null;
          void ctx.close?.().catch(() => {});
          throw err;
        }
      }
      const ctx = this.ctx;
      if (ctx.state !== "running" && !this.hiddenSuspended) {
        void ctx.resume().catch(() => {});
        this.primeSilentBuffer(ctx);
      }
      this.unlocked = true;
    } catch {
      // Headless or blocked Web Audio environment — remain silently disabled
    }
  }

  /** Suspends the context while the page is hidden (mobile battery) and resumes when visible again. */
  setPageHidden(hidden: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (hidden) {
      if (ctx.state === "running" && typeof ctx.suspend === "function") {
        this.hiddenSuspended = true;
        void ctx.suspend().catch(() => {});
      }
    } else if (this.hiddenSuspended) {
      this.hiddenSuspended = false;
      void ctx.resume().catch(() => {});
    }
  }

  /** Legacy iOS Safari unlock: a 1-sample silent buffer started inside the user gesture. */
  private primeSilentBuffer(ctx: AudioContext): void {
    try {
      const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => src.disconnect();
      src.start(0);
    } catch {
      // Ignore — resume() alone suffices on modern engines
    }
  }

  private buildGraph(ctx: AudioContext): void {
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -18;
    glue.knee.value = 10;
    glue.ratio.value = 2.5;
    glue.attack.value = 0.012;
    glue.release.value = 0.22;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2.5;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.08;

    const pauseFilter = ctx.createBiquadFilter();
    pauseFilter.type = "lowpass";
    pauseFilter.frequency.value = 19000;
    pauseFilter.Q.value = 0.7;

    this.masterGain = ctx.createGain();
    this.musicGain = ctx.createGain();
    this.sfxGain = ctx.createGain();
    this.pauseFilter = pauseFilter;

    this.musicGain.connect(this.masterGain);
    this.sfxGain.connect(this.masterGain);
    this.masterGain.connect(pauseFilter);
    pauseFilter.connect(glue);
    glue.connect(limiter);
    limiter.connect(ctx.destination);
    this.persistentNodes.push(glue, limiter);

    this.noiseBuffer = this.createWhiteNoise(ctx, 2);
    this.noiseDurSec = 2;
    this.transportAnchor = ctx.currentTime;

    // Generated-impulse reverb (feature-detected)
    if (typeof ctx.createConvolver === "function") {
      const reverbIn = ctx.createGain();
      const convolver = ctx.createConvolver();
      convolver.buffer = this.createImpulse(ctx, 2.4, 2.8);
      const reverbReturn = ctx.createGain();
      reverbReturn.gain.value = 0.55;
      reverbIn.connect(convolver);
      convolver.connect(reverbReturn);
      reverbReturn.connect(this.masterGain);
      this.musicWetBus = ctx.createGain();
      this.sfxWetBus = ctx.createGain();
      this.musicWetBus.connect(reverbIn);
      this.sfxWetBus.connect(reverbIn);
      this.persistentNodes.push(reverbIn, convolver, reverbReturn);
    }

    // Filtered feedback echo (feature-detected)
    if (typeof ctx.createDelay === "function") {
      const echoIn = ctx.createGain();
      const delay = ctx.createDelay(1.5);
      delay.delayTime.value = 0.36;
      const tone = ctx.createBiquadFilter();
      tone.type = "lowpass";
      tone.frequency.value = 2300;
      tone.Q.value = 0.5;
      const feedback = ctx.createGain();
      feedback.gain.value = 0.32;
      const echoReturn = ctx.createGain();
      echoReturn.gain.value = 0.42;
      echoIn.connect(delay);
      delay.connect(tone);
      tone.connect(feedback);
      feedback.connect(delay);
      tone.connect(echoReturn);
      echoReturn.connect(this.masterGain);
      this.musicEchoBus = ctx.createGain();
      this.sfxEchoBus = ctx.createGain();
      this.musicEchoBus.connect(echoIn);
      this.sfxEchoBus.connect(echoIn);
      this.persistentNodes.push(echoIn, delay, tone, feedback, echoReturn);
    }

    for (const id of STEM_IDS) {
      const score = STEM_SCORES[id];
      const input = ctx.createBiquadFilter();
      input.type = "lowpass";
      input.frequency.value = score.stemCutoffHz;
      input.Q.value = 0.5;
      const gain = ctx.createGain();
      gain.gain.value = 0.0001;
      input.connect(gain);
      gain.connect(this.musicGain);
      const sends: GainNode[] = [];
      if (this.musicWetBus && score.wet > 0) {
        const s = ctx.createGain();
        s.gain.value = score.wet;
        gain.connect(s);
        s.connect(this.musicWetBus);
        sends.push(s);
      }
      if (this.musicEchoBus && score.echo > 0) {
        const s = ctx.createGain();
        s.gain.value = score.echo;
        gain.connect(s);
        s.connect(this.musicEchoBus);
        sends.push(s);
      }
      this.stems.set(id, { id, input, gain, sends, level: 0, target: 0, nextStepTime: 0, step: 0, active: false });
    }

    this.initPad(ctx);
  }

  private initPad(ctx: AudioContext): void {
    if (!this.musicGain) return;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 700;
    filter.Q.value = 0.8;
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    filter.connect(gain);
    gain.connect(this.musicGain);
    const sends: GainNode[] = [];
    if (this.musicWetBus) {
      const s = ctx.createGain();
      s.gain.value = 0.4;
      gain.connect(s);
      s.connect(this.musicWetBus);
      sends.push(s);
    }

    const detunes = [7, -6, 3];
    const tones: OscillatorNode[] = [];
    const toneDetuneMul: number[] = [];
    const startHz = [123.47, 146.83, 185.0];
    for (let i = 0; i < 3; i++) {
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      const det = detuneParam(osc);
      if (det) {
        det.value = detunes[i]!;
        toneDetuneMul.push(1);
      } else {
        toneDetuneMul.push(Math.pow(2, detunes[i]! / 1200));
      }
      osc.frequency.value = startHz[i]! * toneDetuneMul[i]!;
      osc.connect(filter);
      osc.start();
      tones.push(osc);
    }

    const sub = ctx.createOscillator();
    sub.type = "sine";
    sub.frequency.value = 61.74;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.0001;
    sub.connect(subGain);
    subGain.connect(this.musicGain);
    sub.start();

    this.pad = { sub, subGain, tones, toneDetuneMul, filter, gain, sends };
  }

  private createWhiteNoise(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.max(1024, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = this.nextRand() * 2 - 1;
    return buffer;
  }

  /** Seamlessly looping pink noise (Kellet filter, tail cross-faded into head). */
  private createPinkNoise(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.max(2048, Math.floor(ctx.sampleRate * seconds));
    const xfade = Math.min(4096, Math.floor(length / 8));
    const raw = new Float32Array(length + xfade);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < raw.length; i++) {
      const white = this.nextRand() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      raw[i] = (b0 + b1 + b2 + white * 0.1848) * 0.16;
    }
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      if (i < xfade) {
        const w = i / xfade;
        data[i] = raw[i]! * w + raw[length + i]! * (1 - w);
      } else {
        data[i] = raw[i]!;
      }
    }
    return buffer;
  }

  /** Stereo decaying-noise impulse that darkens over time (warm plate/hall tail). */
  private createImpulse(ctx: AudioContext, seconds: number, decay: number): AudioBuffer {
    const rate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(rate * seconds));
    const buffer = ctx.createBuffer(2, length, rate);
    const preDelay = Math.max(1, Math.floor(rate * 0.012));
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const white = this.nextRand() * 2 - 1;
        lp += (white - lp) * (0.62 - 0.5 * t);
        const env = Math.pow(1 - t, decay);
        data[i] = i < preDelay ? 0 : lp * env * 0.9;
      }
    }
    return buffer;
  }

  private nextRand(): number {
    let x = this.rng >>> 0;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this.rng = x >>> 0 || 0x51a7f321;
    return this.rng / 0x100000000;
  }

  // ---------------------------------------------------------------------------
  // Parameter helpers
  // ---------------------------------------------------------------------------

  /** Click-free target glide that skips redundant automation events. */
  private glide(param: AudioParam, value: number, tau: number, eps = 0.002): void {
    const ctx = this.ctx;
    if (!ctx || !Number.isFinite(value)) return;
    const prev = this.paramTargets.get(param);
    if (prev !== undefined && Math.abs(prev - value) <= eps * Math.max(1, Math.abs(value))) return;
    this.paramTargets.set(param, value);
    param.setTargetAtTime(value, ctx.currentTime, tau);
  }

  private syncBusVolumes(settings: RenderSettings): { master: number; music: number; sfx: number } {
    const master = clamp01(settings.masterVolume);
    const music = clamp01(settings.musicVolume);
    const sfx = clamp01(settings.sfxVolume);
    if (this.ctx && this.masterGain && this.musicGain && this.sfxGain) {
      const musicLevel = music * 0.8 * (this.paused ? 0.55 : 1);
      this.glide(this.masterGain.gain, master * 0.85, 0.03);
      this.glide(this.musicGain.gain, musicLevel, 0.06);
      this.glide(this.sfxGain.gain, sfx * 0.95, 0.02);
      if (this.musicWetBus) this.glide(this.musicWetBus.gain, musicLevel, 0.06);
      if (this.musicEchoBus) this.glide(this.musicEchoBus.gain, musicLevel, 0.06);
      if (this.sfxWetBus) this.glide(this.sfxWetBus.gain, sfx * 0.95, 0.02);
      if (this.sfxEchoBus) this.glide(this.sfxEchoBus.gain, sfx * 0.95, 0.02);
    }
    return { master, music, sfx };
  }

  private reserveVoice(bus: Bus): (() => void) | null {
    const total = this.musicVoices + this.sfxVoices;
    if (bus === "music") {
      if (this.musicVoices >= MAX_MUSIC_VOICES || total >= MAX_ACTIVE_VOICES - SFX_VOICE_RESERVE) return null;
      this.musicVoices += 1;
    } else {
      if (total >= MAX_ACTIVE_VOICES) return null;
      this.sfxVoices += 1;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (bus === "music") this.musicVoices = Math.max(0, this.musicVoices - 1);
      else this.sfxVoices = Math.max(0, this.sfxVoices - 1);
    };
  }

  private cooldownOk(id: string, cooldownSec: number): boolean {
    const now = this.ctx?.currentTime ?? 0;
    const last = this.cueLastAt.get(id);
    if (last !== undefined && now - last < cooldownSec && now >= last) return false;
    this.cueLastAt.set(id, now);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Voice synthesis
  // ---------------------------------------------------------------------------

  /** Builds one enveloped voice (oscillator partials + optional filtered noise) counted as a single polyphony slot. */
  private spawnVoice(spec: VoiceSpec): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const dest: AudioNode | null =
      spec.bus === "music" ? (spec.stem ? this.stems.get(spec.stem)?.input ?? null : this.musicGain) : this.sfxGain;
    if (!dest || !(spec.peak > 0.0005)) return;
    const hasTone = typeof spec.f === "number" && spec.f > 0;
    const hasNoise = !!spec.noise && !!this.noiseBuffer && spec.noise.l > 0;
    if (!hasTone && !hasNoise) return;
    const release = this.reserveVoice(spec.bus);
    if (!release) return;

    const nowT = ctx.currentTime;
    const t = Math.max(nowT, spec.at ?? nowT + Math.max(0, spec.delay ?? 0));
    const dur = Math.max(0.02, spec.dur);
    const end = t + dur;
    const a = Math.min(Math.max(0.0015, spec.a ?? 0.006), dur * 0.85);
    const hold = Math.max(0, Math.min(spec.hold ?? 0, dur - a - 0.015));
    const peak = Math.min(0.3, spec.peak);
    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(peak, t + a);
    if (hold > 0) env.gain.setValueAtTime(peak, t + a + hold);
    env.gain.exponentialRampToValueAtTime(0.0001, end);
    nodes.push(env);

    let out: AudioNode = env;
    if (spec.pan && typeof ctx.createStereoPanner === "function") {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, spec.pan));
      env.connect(panner);
      out = panner;
      nodes.push(panner);
    }
    out.connect(dest);
    if (spec.bus === "sfx") {
      if (spec.wet && this.sfxWetBus) {
        const s = ctx.createGain();
        s.gain.value = spec.wet;
        out.connect(s);
        s.connect(this.sfxWetBus);
        nodes.push(s);
      }
      if (spec.echo && this.sfxEchoBus) {
        const s = ctx.createGain();
        s.gain.value = spec.echo;
        out.connect(s);
        s.connect(this.sfxEchoBus);
        nodes.push(s);
      }
    }

    let input: AudioNode = env;
    if (spec.lp) {
      const lp = spec.lp;
      const filter = ctx.createBiquadFilter();
      filter.type = lp.t ?? "lowpass";
      filter.Q.value = lp.q ?? 0.7;
      const f0 = Math.max(30, lp.f0);
      filter.frequency.setValueAtTime(f0, t);
      if (lp.peak) {
        filter.frequency.exponentialRampToValueAtTime(Math.max(30, lp.peak), t + Math.min(0.06, dur * 0.3));
      }
      if (lp.f1) filter.frequency.exponentialRampToValueAtTime(Math.max(30, lp.f1), end);
      filter.connect(env);
      input = filter;
      nodes.push(filter);
    }

    if (hasTone) {
      const f = spec.f!;
      const partials = spec.partials ?? [{ r: 1, l: 1 }];
      for (let i = 0; i < partials.length && i < 7; i++) {
        const p = partials[i]!;
        const osc = ctx.createOscillator();
        osc.type = p.t ?? spec.type ?? "sine";
        const det = p.c ? detuneParam(osc) : null;
        const mul = p.r * (p.c && !det ? Math.pow(2, p.c / 1200) : 1);
        if (det) det.setValueAtTime(p.c!, t);
        if (spec.path && spec.path.length > 0) {
          const first = spec.path[0]!;
          osc.frequency.setValueAtTime(Math.max(20, first[1] * mul), t + Math.max(0, first[0]));
          for (let k = 1; k < spec.path.length; k++) {
            const pt = spec.path[k]!;
            osc.frequency.exponentialRampToValueAtTime(Math.max(20, pt[1] * mul), t + Math.max(0.001, pt[0]));
          }
        } else {
          osc.frequency.setValueAtTime(Math.max(20, f * mul), t);
          if (spec.f1 && spec.f1 > 0) {
            osc.frequency.exponentialRampToValueAtTime(
              Math.max(20, spec.f1 * mul),
              t + Math.min(dur, Math.max(0.005, spec.glide ?? dur)),
            );
          }
        }
        const pg = ctx.createGain();
        pg.gain.setValueAtTime(p.l, t);
        if (p.d && p.d < 1) {
          pg.gain.exponentialRampToValueAtTime(Math.max(0.0001, p.l * 0.002), t + Math.max(0.01, dur * p.d));
        }
        osc.connect(pg);
        pg.connect(input);
        nodes.push(osc, pg);
        sources.push(osc);
      }
    }

    let noiseSrc: AudioBufferSourceNode | null = null;
    if (hasNoise) {
      const n = spec.noise!;
      const nd = Math.max(0.015, Math.min(dur, n.d ?? dur));
      const src = ctx.createBufferSource();
      noiseSrc = src;
      src.buffer = this.noiseBuffer;
      src.loop = true;
      const nf = ctx.createBiquadFilter();
      nf.type = n.ft;
      nf.Q.value = n.q ?? 1;
      nf.frequency.setValueAtTime(Math.max(30, n.f0), t);
      if (n.f1) nf.frequency.exponentialRampToValueAtTime(Math.max(30, n.f1), t + nd);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime(n.l, t + Math.min(a, nd * 0.5));
      ng.gain.exponentialRampToValueAtTime(0.0001, t + nd);
      src.connect(nf);
      nf.connect(ng);
      ng.connect(input);
      nodes.push(src, nf, ng);
      sources.push(src);
    }

    let remaining = sources.length;
    const finish = (): void => {
      remaining -= 1;
      if (remaining > 0) return;
      for (const node of nodes) node.disconnect();
      release();
    };
    const offset = this.nextRand() * Math.max(0, this.noiseDurSec - 0.5);
    for (const src of sources) {
      src.onended = finish;
      if (src === noiseSrc) noiseSrc.start(t, offset);
      else src.start(t);
      src.stop(end + 0.03);
    }
  }

  private sfx(spec: SfxSpec): void {
    this.spawnVoice({ bus: "sfx", ...spec });
  }

  private note(stem: StemId, at: number, spec: MusicSpec): void {
    // Skip notes a fading stem would render inaudibly so crossfades never starve the voice pool
    const level = this.stems.get(stem)?.level ?? 0;
    if (Math.max(level, this.stems.get(stem)?.target ?? 0) * spec.peak < 0.004) return;
    this.spawnVoice({ bus: "music", stem, at, ...spec });
  }

  private bubble(gain: number, baseHz: number, delay = 0, bus: Bus = "sfx"): void {
    this.spawnVoice({ bus, f: baseHz, f1: baseHz * 2.1, glide: 0.06, a: 0.003, dur: 0.075, peak: gain, delay });
  }

  private bells(midis: readonly number[], spacing: number, peak: number, opts: Partial<SfxSpec> = {}): void {
    for (let i = 0; i < midis.length; i++) {
      this.sfx({
        f: mtof(midis[i]!),
        partials: CHIME,
        a: 0.002,
        dur: 0.6,
        peak: peak * (1 - i * 0.05),
        wet: 0.25,
        pan: midis.length > 1 ? (i / (midis.length - 1) - 0.5) * 0.4 : 0,
        ...opts,
        delay: (opts.delay ?? 0) + i * spacing,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Custom Pack looping tracks
  // ---------------------------------------------------------------------------

  private getLoopingTrack(slot: LoopingSlot): LoopingTrackHandle | null {
    if (slot === "music") return this.customMusicTrack;
    if (slot === "ambient") return this.customAmbientTrack;
    return this.customPourTrack;
  }

  private setLoopingTrack(slot: LoopingSlot, handle: LoopingTrackHandle | null): void {
    if (slot === "music") this.customMusicTrack = handle;
    else if (slot === "ambient") this.customAmbientTrack = handle;
    else this.customPourTrack = handle;
  }

  private stopLoopingTrack(slot: LoopingSlot): void {
    const active = this.getLoopingTrack(slot);
    if (!active) return;
    this.setLoopingTrack(slot, null);
    const ctx = this.ctx;
    try {
      if (ctx) {
        const now = ctx.currentTime;
        active.gain.gain.setTargetAtTime(0.0001, now, 0.02);
        active.source.stop(now + 0.08);
      } else {
        active.source.stop();
      }
    } catch {
      // Source already stopped
    }
    if (!ctx) {
      active.source.disconnect();
      active.gain.disconnect();
    }
  }

  private resolveCustomKey(candidates: readonly string[]): string | null {
    for (let i = 0; i < candidates.length; i++) {
      const key = candidates[i]!;
      if (this.customBuffers.has(key)) return key;
    }
    return null;
  }

  private syncLoopingTrack(
    slot: LoopingSlot,
    desiredKey: string | null,
    dest: GainNode | null,
    targetGain: number,
  ): boolean {
    const buffer = desiredKey ? this.customBuffers.get(desiredKey) ?? null : null;
    if (!desiredKey || !buffer) {
      this.stopLoopingTrack(slot);
      return false;
    }
    const ctx = this.ctx;
    if (!ctx || !dest || targetGain <= 0.0005) {
      this.stopLoopingTrack(slot);
      return true;
    }
    const existing = this.getLoopingTrack(slot);
    if (existing && existing.key === desiredKey && existing.buffer === buffer) {
      existing.gain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.08);
      return true;
    }
    this.stopLoopingTrack(slot);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.05);
    source.connect(gain);
    gain.connect(dest);
    const handle: LoopingTrackHandle = { key: desiredKey, buffer, source, gain };
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      if (this.getLoopingTrack(slot) === handle) {
        this.setLoopingTrack(slot, null);
      }
    };
    this.setLoopingTrack(slot, handle);
    source.start(ctx.currentTime);
    return true;
  }

  private playCustomSfx(buffer: AudioBuffer, v: number): void {
    const ctx = this.ctx;
    const dest = this.sfxGain;
    if (!ctx || !dest || v <= 0.001) return;
    const release = this.reserveVoice("sfx");
    if (!release) return;
    const now = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(clamp01(v), now);
    source.connect(gain);
    gain.connect(dest);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      release();
    };
    source.start(now);
  }

  // ---------------------------------------------------------------------------
  // Per-frame ambience, score scheduling & continuous SFX loops
  // ---------------------------------------------------------------------------

  updateAmbience(state: SimState, settings: RenderSettings, dt: number): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.1, dt) : 0;
    this.paused = state.paused;
    const { master, music, sfx } = this.syncBusVolumes(settings);
    const layer = selectMusicLayer(state);
    if (layer !== this.currentLayer) {
      this.currentLayer = layer;
    }
    this.servePulse *= Math.exp(-safeDt / 6);
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;

    const now = ctx.currentTime;
    this.swayPhaseRad = (this.swayPhaseRad + safeDt * 0.7) % (Math.PI * 2);
    const sway = Math.sin(this.swayPhaseRad);

    if (this.pauseFilter) {
      this.glide(this.pauseFilter.frequency, state.paused ? 650 : 19000, state.paused ? 0.05 : 0.12, 0.01);
    }

    const musicAudible = master > 0.005 && music > 0.005;
    const desiredMusicKey = this.resolveCustomKey(selectMusicTrackKeyCandidates(state, layer));
    const hasCustomMusic = this.syncLoopingTrack(
      "music",
      desiredMusicKey,
      this.musicGain,
      musicAudible ? (state.paused ? 0.3 : 0.85) : 0,
    );
    const desiredAmbientKey = selectAmbientTrackKey(layer);
    const hasCustomAmbient = this.syncLoopingTrack(
      "ambient",
      desiredAmbientKey,
      this.musicGain,
      musicAudible ? (state.paused ? 0.14 : 0.42) : 0,
    );

    // Procedural score stem mix
    const rawTargets = computeStemTargets(state, layer);
    const scoreOn = musicAudible && !hasCustomMusic;
    this.rushEnergy += (computeRushEnergy(state, this.servePulse) - this.rushEnergy) * (1 - Math.exp(-safeDt / 1.5));
    if (state.dive) {
      this.abyssIntensity = computeDiveDepthMix(
        state.dive.depthMeters,
        state.dive.isNightDive,
        state.dive.worldMaxDepthMeters,
      ).abyssIntensity;
    }
    this.updateStems(rawTargets, scoreOn, safeDt, sway);
    this.updateAmbientBed(state, layer, musicAudible && !hasCustomAmbient, safeDt);

    if (master <= 0.005) {
      this.stopLoopingTrack("pour");
      this.updateContinuousSfx(null, false, safeDt);
      return;
    }

    if (scoreOn) this.scheduleStems(state, now);

    // Ambient rising underwater bubble flecks during exploration layers
    if (!hasCustomAmbient && (layer === "shallows" || layer === "depths") && music > 0.01 && !state.paused) {
      this.bubbleTimerSec -= safeDt;
      if (this.bubbleTimerSec <= 0) {
        this.bubbleTimerSec = (layer === "shallows" ? 1.3 : 1.9) + this.nextRand() * 1.6;
        const base = (layer === "shallows" ? 380 : 250) + this.nextRand() * 300;
        this.bubble(0.035, base, 0, "music");
        if (this.nextRand() < 0.4) this.bubble(0.025, base * 1.3, 0.09, "music");
      }
    }

    if (state.paused) {
      this.stopLoopingTrack("pour");
      this.updateContinuousSfx(null, false, safeDt);
      return;
    }

    if (sfx > 0.005) this.checkPredatorTelegraph(state);
    this.updateContinuousSfx(state, sfx > 0.005, safeDt);
  }

  private updateStems(targets: StemMix, scoreOn: boolean, dt: number, sway: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    let padSum = 0;
    let subSum = 0;
    for (const stem of this.stems.values()) {
      const target = scoreOn ? clamp01(targets[stem.id]) : 0;
      const rising = target > stem.level;
      const tau = stem.id === "boss" ? (rising ? 0.35 : 1.2) : rising ? 1.0 : 1.4;
      stem.target = target;
      stem.level += (target - stem.level) * (1 - Math.exp(-dt / tau));
      if (Math.abs(stem.level - target) < 0.002) stem.level = target;
      this.glide(stem.gain.gain, Math.max(0.0001, target), tau, 0.01);
      const score = STEM_SCORES[stem.id];
      padSum += target * score.padLevel;
      subSum += target * score.subLevel;
      if (stem.id === "shallows" && target > 0.01) {
        // Gentle low-pass "aquatic shimmer" on the sunlit stem
        this.glide(stem.input.frequency, score.stemCutoffHz * (1 + 0.18 * sway), 0.4, 0.03);
      } else if (stem.id === "abyss" && target > 0.01) {
        this.glide(stem.input.frequency, score.stemCutoffHz * (1 - 0.35 * this.abyssIntensity), 0.6, 0.03);
      }
    }

    const dom = scoreOn ? dominantStem(targets) : null;
    if (dom !== this.dominant) {
      this.dominant = dom;
      if (dom) {
        const stem = this.stems.get(dom);
        const score = STEM_SCORES[dom];
        const bar = stem && stem.active ? Math.floor(stem.step / score.stepsPerBar) : 0;
        this.setPadChord(pick(score.chords, bar), ctx.currentTime);
      }
    }

    const pad = this.pad;
    if (pad) {
      const padLevel = Math.min(1.2, padSum);
      const subLevel = Math.min(1.2, subSum);
      this.glide(pad.gain.gain, Math.max(0.0001, padLevel * 0.05 * (this.paused ? 0.6 : 1)), 0.6, 0.01);
      this.glide(pad.subGain.gain, Math.max(0.0001, subLevel * 0.085), 0.6, 0.01);
      if (dom) {
        const base = STEM_SCORES[dom].padCutoffHz;
        const cutoff = dom === "abyss" ? base * (1 - 0.3 * this.abyssIntensity) : base * (1 + 0.14 * sway);
        this.glide(pad.filter.frequency, cutoff, 0.5, 0.03);
      }
    }
  }

  private setPadChord(chord: readonly number[], at: number): void {
    const pad = this.pad;
    if (!pad) return;
    const root = chord[0] ?? 47;
    let sub = root;
    while (sub >= 45) sub -= 12;
    while (sub < 31) sub += 12;
    pad.sub.frequency.setTargetAtTime(mtof(sub), at, 0.15);
    const upper = [chord[1] ?? root + 7, chord[2] ?? root + 12, chord[3] ?? root + 16];
    for (let i = 0; i < pad.tones.length; i++) {
      let m = upper[i]!;
      while (m < 50) m += 12;
      while (m > 69) m -= 12;
      pad.tones[i]!.frequency.setTargetAtTime(mtof(m) * pad.toneDetuneMul[i]!, at, 0.2);
    }
  }

  private stemStepDur(id: StemId, state: SimState): number {
    const score = STEM_SCORES[id];
    if (id === "izakaya") {
      const open = state.phase === "sushi_service";
      return stepDurationSec(score, izakayaTempoBpm(open, state.sushi?.lastSpurtActive ?? false, this.rushEnergy));
    }
    return stepDurationSec(score);
  }

  private scheduleStems(state: SimState, now: number): void {
    const horizon = now + LOOKAHEAD_SEC;
    for (const stem of this.stems.values()) {
      if (stem.target < 0.01 && stem.level < 0.01) {
        stem.active = false;
        continue;
      }
      const stepDur = this.stemStepDur(stem.id, state);
      if (!stem.active || stem.nextStepTime < now - 0.25) {
        // (Re)align to the shared transport grid so same-tempo stems stay beat-locked
        const k = Math.max(0, Math.ceil((now + 0.04 - this.transportAnchor) / stepDur));
        stem.step = k;
        stem.nextStepTime = this.transportAnchor + k * stepDur;
        stem.active = true;
      }
      let guard = 0;
      while (stem.nextStepTime < horizon && guard < MAX_STEPS_PER_UPDATE) {
        this.playStemStep(stem, stem.step, stem.nextStepTime, stepDur, state);
        stem.step += 1;
        stem.nextStepTime += stepDur;
        guard += 1;
      }
    }
  }

  private human(): number {
    return (this.nextRand() - 0.5) * 0.008;
  }

  private playStemStep(stem: StemRuntime, step: number, t: number, sd: number, state: SimState): void {
    const score = STEM_SCORES[stem.id];
    const bar = Math.floor(step / score.stepsPerBar);
    const s = step % score.stepsPerBar;
    const chord = pick(score.chords, bar);
    if (s === 0 && this.dominant === stem.id) this.setPadChord(chord, t);
    switch (stem.id) {
      case "surface":
        this.stepSurface(t, bar, s, chord);
        break;
      case "shallows":
        this.stepShallows(t, bar, s, chord, sd);
        break;
      case "medium":
        this.stepMedium(t, bar, s, chord, sd);
        break;
      case "abyss":
        this.stepAbyss(t, bar, s, chord);
        break;
      case "night":
        this.stepNight(t);
        break;
      case "boss":
        this.stepBoss(t, bar, s, chord, sd);
        break;
      case "izakaya":
        this.stepIzakaya(t, bar, s, chord, sd, state);
        break;
      default:
        break;
    }
  }

  /** Breezy coastal marimba/kalimba plucks over a warm upright-bass pulse. */
  private stepSurface(t: number, bar: number, s: number, chord: readonly number[]): void {
    const root = chord[0]!;
    if (s === 0 || s === 3 || s === 6) {
      const m = s === 6 ? (chord[2] ?? root + 7) - 12 : root;
      this.note("surface", t, {
        f: mtof(m),
        partials: UPRIGHT,
        lp: { f0: 560, f1: 170, q: 0.8 },
        a: 0.008,
        dur: s === 0 ? 0.75 : 0.45,
        peak: s === 0 ? 0.2 : 0.13,
      });
    }
    if (s % 2 === 1 && this.nextRand() > 0.6) return;
    const upper = chord.slice(1);
    const idx = SURFACE_ARP[s]!;
    const m = pick(upper, idx) + (idx >= upper.length ? 24 : 12);
    const kalimba = bar % 2 === 1;
    const vel = 0.85 + this.nextRand() * 0.15;
    this.note("surface", t + this.human(), {
      f: mtof(m),
      partials: kalimba ? KALIMBA : MARIMBA,
      a: 0.003,
      dur: kalimba ? 0.95 : 0.55,
      peak: (s % 2 === 0 ? 0.085 : 0.06) * vel,
    });
  }

  /** Sunlit liquid rhodes comping, buoyant bass, and sparkling bell arpeggios. */
  private stepShallows(t: number, bar: number, s: number, chord: readonly number[], sd: number): void {
    const score = STEM_SCORES.shallows;
    if (s === 0 || s === 3 || (s === 6 && bar % 2 === 1)) {
      const tones = s === 0 ? chord.slice(1) : chord.slice(-2);
      const partials: PartialSpec[] = chordPartials(tones, "sine", 4);
      partials.push({ r: (mtof(tones[tones.length - 1]!) / mtof(tones[0]!)) * 2, l: 0.08, d: 0.25 });
      this.note("shallows", t, {
        f: mtof(tones[0]!),
        partials,
        lp: { f0: 2600, f1: 900, q: 0.6 },
        a: 0.012,
        dur: s === 0 ? sd * 5 : sd * 2.5,
        peak: s === 0 ? 0.085 : 0.05,
      });
    }
    if (s === 0 || s === 5) {
      const m = (s === 0 ? chord[0]! : chord[0]! + 7) - 12;
      this.note("shallows", t, {
        f: mtof(m),
        partials: [{ r: 1, l: 1 }, { r: 2, l: 0.18, t: "triangle", d: 0.4 }],
        lp: { f0: 420 },
        a: 0.02,
        dur: s === 0 ? sd * 6.5 : sd * 2.5,
        peak: s === 0 ? 0.13 : 0.08,
      });
    }
    const deg = SHALLOWS_BELL_ARP[s]!;
    if (deg >= 0 && this.nextRand() < 0.85) {
      this.note("shallows", t + this.human(), {
        f: mtof(pick(score.scale, deg + (bar % 4 === 3 ? 1 : 0))),
        partials: BELL,
        a: 0.002,
        dur: 1.1,
        peak: 0.045 + this.nextRand() * 0.012,
      });
    }
  }

  /** Mysterious minor-pentatonic glass plucks, sub pulses, distant whale calls & sonar chimes. */
  private stepMedium(t: number, bar: number, s: number, chord: readonly number[], sd: number): void {
    const score = STEM_SCORES.medium;
    if (s === 0) {
      this.note("medium", t, { f: mtof(chord[0]! - 12), a: 0.12, dur: sd * 7.5, peak: 0.1 });
    }
    if (s % 2 === 0 && this.nextRand() < 0.55) {
      const idx = (bar * 3 + (s / 2) * 2) % score.scale.length;
      this.note("medium", t + this.human(), {
        f: mtof(pick(score.scale, idx)),
        partials: [{ r: 1, l: 1, t: "triangle" }, { r: 3.0, l: 0.16, d: 0.3 }],
        lp: { f0: 1500, f1: 600 },
        a: 0.004,
        dur: 1.2,
        peak: 0.06,
      });
    }
    if (bar % 4 === 2 && s === 1) {
      const base = this.nextRand() < 0.5 ? 196 : 174.6;
      this.note("medium", t, {
        f: base,
        path: [
          [0, base],
          [0.7, base * 1.5],
          [1.6, base * 1.33],
          [2.8, base * 0.9],
        ],
        partials: [{ r: 1, l: 1 }, { r: 2, l: 0.18 }, { r: 3, l: 0.05 }],
        lp: { f0: 900 },
        a: 0.6,
        hold: 1.2,
        dur: 3.2,
        peak: 0.04,
      });
    }
    if (bar % 8 === 5 && s === 4) {
      this.note("medium", t, { f: mtof(95), partials: CHIME, a: 0.003, dur: 1.8, peak: 0.035 });
    }
  }

  /** Taut abyssal tension: muted low ostinato, sonar pings, beating minor-second glints, dark swells. */
  private stepAbyss(t: number, bar: number, s: number, chord: readonly number[]): void {
    const score = STEM_SCORES.abyss;
    const k = this.abyssIntensity;
    if (s % 2 === 0 || k > 0.55) {
      const m = s % 4 === 2 ? chord[0]! + 1 : chord[0]!;
      this.note("abyss", t, {
        f: mtof(m),
        partials: [{ r: 1, l: 1, t: "triangle" }, { r: 2, l: 0.2, t: "square", d: 0.3 }],
        lp: { f0: 460, f1: 110, q: 4 },
        a: 0.004,
        dur: 0.32,
        peak: (s % 2 === 0 ? 0.09 : 0.06) + 0.05 * k,
      });
    }
    if (s === 0 && bar % 2 === 0) {
      this.note("abyss", t, { f: mtof(83), partials: [{ r: 1, l: 1 }, { r: 2, l: 0.05, d: 0.3 }], a: 0.004, dur: 2.2, peak: 0.04 });
    }
    if (s % 2 === 1 && this.nextRand() < 0.08 + 0.12 * k) {
      this.note("abyss", t, {
        f: mtof(pick(score.scale, Math.floor(this.nextRand() * score.scale.length))),
        partials: [{ r: 1, l: 1 }, { r: 1.0595, l: 0.7 }],
        a: 0.05,
        dur: 1.6,
        peak: 0.022,
      });
    }
    if (bar % 4 === 3 && s === 2) {
      this.note("abyss", t, {
        f: mtof(chord[0]! + 12),
        type: "sawtooth",
        partials: [{ r: 1, l: 1 }, { r: 1.0595, l: 0.8 }],
        lp: { f0: 200, f1: 900, q: 1.5 },
        a: 1.4,
        dur: 2.6,
        peak: 0.05,
      });
    }
  }

  /** Nocturnal high shimmer sprinkled over the depth score on Night Dives. */
  private stepNight(t: number): void {
    if (this.nextRand() >= 0.32) return;
    const score = STEM_SCORES.night;
    this.note("night", t + this.human(), {
      f: mtof(pick(score.scale, Math.floor(this.nextRand() * score.scale.length))),
      partials: [{ r: 1, l: 1 }, { r: 2, l: 0.2, d: 0.3 }, { r: 3, l: 0.06, d: 0.15 }],
      a: 0.01,
      dur: 1.8,
      peak: 0.028,
      pan: this.nextRand() - 0.5,
    });
  }

  /** Driving boss pulse: kick/clap/hat kit, taut saw bass riff, brassy low-pass stabs, tension swells. */
  private stepBoss(t: number, bar: number, s: number, chord: readonly number[], sd: number): void {
    if (s === 0 || s === 6 || s === 8 || s === 14 || (bar % 2 === 1 && s === 11)) {
      this.note("boss", t, {
        f: 150,
        path: [
          [0, 150],
          [0.09, 46],
        ],
        noise: { l: 0.25, ft: "lowpass", f0: 2400, f1: 300, d: 0.03 },
        a: 0.002,
        dur: 0.26,
        peak: 0.22,
      });
    }
    if (s === 4 || s === 12) {
      this.note("boss", t, {
        f: 190,
        f1: 160,
        partials: [{ r: 1, l: 0.4, t: "triangle", d: 0.4 }],
        noise: { l: 1, ft: "bandpass", f0: 1800, f1: 1200, q: 0.9 },
        a: 0.002,
        dur: 0.15,
        peak: 0.11,
      });
    }
    if (s % 2 === 1) {
      this.note("boss", t, {
        noise: { l: 1, ft: "highpass", f0: 7500, q: 0.7 },
        a: 0.001,
        dur: 0.04,
        peak: s % 4 === 3 ? 0.045 : 0.028,
      });
    }
    if (s % 2 === 0) {
      const semi = BOSS_BASS_RIFF[(s / 2) % BOSS_BASS_RIFF.length]!;
      this.note("boss", t, {
        f: mtof(chord[0]! + semi),
        type: "sawtooth",
        partials: [{ r: 1, l: 1 }, { r: 1, l: 0.6, c: 9 }],
        lp: { f0: 240, peak: 950, f1: 200, q: 5 },
        a: 0.003,
        dur: sd * 1.8,
        peak: 0.09,
      });
    }
    if (s === 0 || (bar % 2 === 1 && s === 10)) {
      const tones = chord.slice(1).map((m) => m + 12);
      const partials = chordPartials(tones, "sawtooth", 7);
      this.note("boss", t, {
        f: mtof(tones[0]!),
        partials,
        lp: { f0: 350, peak: 2200, f1: 480, q: 2.2 },
        a: 0.015,
        dur: 0.5,
        peak: 0.085,
      });
    }
    if (bar % 4 === 3 && s === 0) {
      this.note("boss", t, {
        noise: { l: 1, ft: "bandpass", f0: 300, f1: 3200, q: 1.4 },
        a: 1.5,
        dur: 1.8,
        peak: 0.06,
      });
      this.note("boss", t, {
        f: mtof(chord[0]! + 24),
        f1: mtof(chord[0]! + 36),
        glide: 1.8,
        type: "sawtooth",
        lp: { f0: 600, f1: 2400 },
        a: 1.5,
        dur: 1.85,
        peak: 0.04,
      });
    }
  }

  /** Cozy seaside izakaya: shamisen melody, koto, walking bass, woodblock/shaker groove, rush-energy fills. */
  private stepIzakaya(t: number, bar: number, s: number, chord: readonly number[], sd: number, state: SimState): void {
    const score = STEM_SCORES.izakaya;
    const service = state.phase === "sushi_service";
    const energy = this.rushEnergy;
    const spurt = state.sushi?.lastSpurtActive ?? false;
    const swing = service && s % 2 === 1 ? sd * 0.16 : 0;
    const at = t + swing;
    const root = IZAKAYA_BASS_ROOTS[bar % IZAKAYA_BASS_ROOTS.length]!;
    const nextRoot = IZAKAYA_BASS_ROOTS[(bar + 1) % IZAKAYA_BASS_ROOTS.length]!;

    if (!service) {
      if (s % 2 === 0) {
        const tones = chord.slice(1).map((m) => m + 12);
        this.note("izakaya", at + this.human(), {
          f: mtof(pick(tones, s / 2 + (bar % 2))),
          partials: KOTO,
          a: 0.002,
          dur: 1.1,
          peak: 0.07,
        });
      }
      if (s === 0 || s === 4) {
        this.note("izakaya", at, {
          f: mtof(s === 0 ? root : root + 7),
          partials: UPRIGHT,
          lp: { f0: 800, f1: 260 },
          a: 0.006,
          dur: 1.0,
          peak: 0.12,
        });
      }
      if (s === 6 && bar % 2 === 1) this.woodblock(at, 0.05);
      return;
    }

    // Walking jazz-izakaya bass on quarter notes
    if (s % 2 === 0) {
      const beat = s / 2;
      const pcs = chord.map((m) => m % 12);
      const minor = pcs.includes((root + 3) % 12);
      const walk = [0, minor ? 3 : 4, 7];
      const m = beat === 3 ? nextRoot + (nextRoot > root ? -1 : 1) : root + walk[beat]!;
      this.note("izakaya", at, {
        f: mtof(m),
        partials: UPRIGHT,
        lp: { f0: 950, f1: 280, q: 0.7 },
        a: 0.006,
        dur: sd * 1.9,
        peak: 0.15,
      });
    }
    if (s === 2 || s === 6) this.woodblock(at, 0.085);
    // Crisp shaker 8ths (+16th ghosts when the dinner rush heats up)
    this.note("izakaya", at, {
      noise: { l: 1, ft: "highpass", f0: 6800, q: 0.8 },
      a: 0.01,
      dur: 0.06,
      peak: s % 2 === 1 ? 0.032 : 0.022,
    });
    if (energy > 0.45) {
      this.note("izakaya", t + sd * 0.5, {
        noise: { l: 1, ft: "highpass", f0: 7600, q: 0.8 },
        a: 0.006,
        dur: 0.04,
        peak: 0.012 + 0.01 * energy,
      });
    }

    // Shamisen melody (bachi pluck with a tiny pitch settle)
    const phrase = pick(IZAKAYA_PHRASES, Math.floor(bar / 2));
    let deg = phrase[s + (bar % 2) * 8] ?? -1;
    if (deg < 0 && energy > 0.55 && this.nextRand() < energy - 0.45) {
      const prevDeg = phrase[Math.max(0, s + (bar % 2) * 8 - 1)] ?? 3;
      deg = Math.max(0, prevDeg + (this.nextRand() < 0.5 ? 1 : -1));
    }
    if (deg >= 0) {
      const hz = mtof(pick(score.scale, deg));
      this.note("izakaya", at + this.human(), {
        f: hz * 1.012,
        f1: hz,
        glide: 0.035,
        type: "sawtooth",
        partials: [{ r: 1, l: 0.7 }, { r: 1, l: 0.5, t: "sine" }],
        noise: { l: 0.18, ft: "bandpass", f0: 3200, q: 3, d: 0.018 },
        lp: { f0: 3800, f1: 1100, q: 1.6 },
        a: 0.002,
        dur: 0.34,
        peak: 0.07,
      });
    }
    // Koto grace fills on phrase turnarounds
    if (bar % 2 === 1 && s === 7 && (energy > 0.3 || bar % 4 === 3)) {
      const top = chord[chord.length - 1]! + 12;
      this.note("izakaya", at, { f: mtof(top), partials: KOTO, a: 0.002, dur: 0.8, peak: 0.05 });
      this.note("izakaya", at + sd * 0.4, { f: mtof(top + 2), partials: KOTO, a: 0.002, dur: 0.9, peak: 0.045 });
    }
    // Last-spurt taiko drive
    if (spurt && (s === 0 || s === 4 || (s === 3 && bar % 2 === 0))) {
      this.note("izakaya", t, {
        f: 120,
        path: [
          [0, 120],
          [0.12, 55],
        ],
        noise: { l: 0.3, ft: "lowpass", f0: 700, d: 0.08 },
        a: 0.003,
        dur: 0.45,
        peak: s === 0 ? 0.17 : 0.12,
      });
    }
  }

  private woodblock(at: number, peak: number): void {
    this.note("izakaya", at, {
      f: 1250,
      partials: [{ r: 1, l: 1 }, { r: 2.7, l: 0.25, d: 0.3 }],
      noise: { l: 0.4, ft: "bandpass", f0: 2600, q: 6, d: 0.02 },
      a: 0.001,
      dur: 0.08,
      peak,
    });
  }

  private updateAmbientBed(state: SimState, layer: MusicLayerId, enabled: boolean, dt: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.musicGain) return;
    let surf = 0;
    let hum = 0;
    if (enabled) {
      if (layer === "surface") {
        surf = 0.11;
      } else if (layer === "shallows" || layer === "depths" || layer === "boss") {
        const d = state.dive?.depthMeters ?? 0;
        hum = 0.06 + clamp01(d / 200) * 0.05;
        surf = 0.035 * clamp01(1 - d / 8);
      }
    }
    if (surf <= 0 && hum <= 0) {
      if (this.bed) {
        this.glide(this.bed.surfGain.gain, 0.0001, 0.3, 0.01);
        this.glide(this.bed.humGain.gain, 0.0001, 0.3, 0.01);
        this.bed.idleSec += dt;
        if (this.bed.idleSec > BED_IDLE_TEARDOWN_SEC) this.teardownBed();
      }
      return;
    }
    const bed = this.bed ?? this.createBed(ctx);
    if (!bed) return;
    bed.idleSec = 0;
    this.ambienceTimerSec -= dt;
    this.swellPhaseA = (this.swellPhaseA + dt * 0.55) % (Math.PI * 2);
    this.swellPhaseB = (this.swellPhaseB + dt * 0.23) % (Math.PI * 2);
    if (this.ambienceTimerSec > 0) return;
    this.ambienceTimerSec = 1 / 15;
    // Slow layered ocean swell: two incommensurate waves shape surf level and brightness
    const swell = clamp01(0.55 + 0.3 * Math.sin(this.swellPhaseA) + 0.2 * Math.sin(this.swellPhaseB * 1.7));
    const pausedMul = state.paused ? 0.5 : 1;
    this.glide(bed.surfGain.gain, Math.max(0.0001, surf * (0.45 + 0.75 * swell) * pausedMul), 0.25, 0.02);
    this.glide(bed.surfFilter.frequency, 360 + 820 * swell, 0.3, 0.03);
    this.glide(bed.humGain.gain, Math.max(0.0001, hum * pausedMul), 0.6, 0.02);
    const depth = state.dive?.depthMeters ?? 0;
    this.glide(bed.humFilter.frequency, 210 - clamp01(depth / 260) * 90 + 20 * swell, 0.5, 0.03);
  }

  private createBed(ctx: AudioContext): BedRuntime | null {
    if (!this.musicGain) return null;
    if (!this.pinkBuffer) {
      this.pinkBuffer = this.createPinkNoise(ctx, 3);
      this.pinkDurSec = 3;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.pinkBuffer;
    src.loop = true;
    const surfFilter = ctx.createBiquadFilter();
    surfFilter.type = "lowpass";
    surfFilter.frequency.value = 600;
    surfFilter.Q.value = 0.5;
    const surfGain = ctx.createGain();
    surfGain.gain.value = 0.0001;
    const humFilter = ctx.createBiquadFilter();
    humFilter.type = "lowpass";
    humFilter.frequency.value = 200;
    humFilter.Q.value = 0.7;
    const humGain = ctx.createGain();
    humGain.gain.value = 0.0001;
    src.connect(surfFilter);
    surfFilter.connect(surfGain);
    surfGain.connect(this.musicGain);
    src.connect(humFilter);
    humFilter.connect(humGain);
    humGain.connect(this.musicGain);
    src.start(ctx.currentTime, this.nextRand() * Math.max(0, this.pinkDurSec - 0.1));
    this.bed = { src, surfFilter, surfGain, humFilter, humGain, idleSec: 0 };
    this.ambienceTimerSec = 0;
    return this.bed;
  }

  private teardownBed(): void {
    const bed = this.bed;
    if (!bed) return;
    this.bed = null;
    for (const p of [bed.surfGain.gain, bed.humGain.gain, bed.surfFilter.frequency, bed.humFilter.frequency]) {
      this.paramTargets.delete(p);
    }
    const nodes: AudioNode[] = [bed.src, bed.surfFilter, bed.surfGain, bed.humFilter, bed.humGain];
    const cleanup = (): void => {
      for (const n of nodes) n.disconnect();
    };
    bed.src.onended = cleanup;
    try {
      bed.src.stop((this.ctx?.currentTime ?? 0) + 0.05);
    } catch {
      cleanup();
    }
  }

  private checkPredatorTelegraph(state: SimState): void {
    const dive = state.dive;
    const next = this.telegraphScratch;
    next.clear();
    let fresh = false;
    if (state.phase === "dive" && dive) {
      const diver = dive.diver;
      for (const c of dive.creatures) {
        if (c.aiState !== "telegraph") continue;
        const qualifies =
          c.behavior === "boss" ||
          c.speciesId === "crimson_saw_shark" ||
          ((c.behavior === "aggressive_pursuit" || c.behavior === "ambush" || c.behavior === "territorial") &&
            Math.hypot(c.x - diver.x, c.y - diver.y) <= 20);
        if (!qualifies) continue;
        next.add(c.id);
        if (!this.telegraphIds.has(c.id)) fresh = true;
      }
    }
    this.telegraphScratch = this.telegraphIds;
    this.telegraphIds = next;
    if (fresh && this.cooldownOk("predator_sting", 0.6)) this.playPredatorSting();
  }

  /** Readable two-hit "dun-DUN" lunge warning: suction pre-swell, dissonant brass stabs, low thump. */
  private playPredatorSting(): void {
    this.sfx({ noise: { l: 1, ft: "highpass", f0: 400, f1: 3000, q: 0.8 }, a: 0.13, dur: 0.17, peak: 0.06 });
    this.sfx({ f: 70, f1: 40, a: 0.003, dur: 0.35, peak: 0.2, delay: 0.14 });
    const stab = (hz: number, delay: number, peak: number): void =>
      this.sfx({
        f: hz,
        type: "sawtooth",
        partials: [{ r: 1, l: 1 }, { r: 1.0595, l: 0.75 }, { r: 2, l: 0.4, c: -8 }],
        lp: { f0: 300, peak: 2400, f1: 420, q: 3 },
        a: 0.01,
        dur: 0.42,
        peak,
        delay,
        wet: 0.2,
      });
    stab(110, 0.14, 0.12);
    stab(116.54, 0.4, 0.15);
  }

  // Continuous voices: harpoon charge hum, Sea Scooter motor, procedural drink pours ----------

  private createLoop(
    oscSpecs: readonly { type: OscillatorType; f: number; l: number }[],
    noise: boolean,
    filterType: BiquadFilterType,
    filterHz: number,
    q: number,
  ): LoopVoice | null {
    const ctx = this.ctx;
    if (!ctx || !this.sfxGain) return null;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = filterHz;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    filter.connect(gain);
    gain.connect(this.sfxGain);
    const nodes: AudioNode[] = [filter, gain];
    const sources: AudioScheduledSourceNode[] = [];
    const oscs: OscillatorNode[] = [];
    for (const o of oscSpecs) {
      const osc = ctx.createOscillator();
      osc.type = o.type;
      osc.frequency.value = o.f;
      const g = ctx.createGain();
      g.gain.value = o.l;
      osc.connect(g);
      g.connect(filter);
      osc.start();
      nodes.push(osc, g);
      sources.push(osc);
      oscs.push(osc);
    }
    if (noise && this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      src.connect(filter);
      src.start(ctx.currentTime, this.nextRand() * Math.max(0, this.noiseDurSec - 0.5));
      nodes.push(src);
      sources.push(src);
    }
    return { sources, oscs, nodes, filter, gain, idleSec: 0 };
  }

  private teardownLoop(slot: LoopSlot): void {
    const loop = this.loops[slot];
    if (!loop) return;
    delete this.loops[slot];
    this.paramTargets.delete(loop.gain.gain);
    this.paramTargets.delete(loop.filter.frequency);
    for (const o of loop.oscs) this.paramTargets.delete(o.frequency);
    const stopAt = (this.ctx?.currentTime ?? 0) + 0.06;
    let remaining = loop.sources.length;
    for (const src of loop.sources) {
      src.onended = () => {
        remaining -= 1;
        if (remaining <= 0) for (const n of loop.nodes) n.disconnect();
      };
      try {
        src.stop(stopAt);
      } catch {
        // Already stopped
      }
    }
  }

  private driveLoop(slot: LoopSlot, active: boolean, dt: number, make: () => LoopVoice | null, apply: (l: LoopVoice) => void): void {
    let loop = this.loops[slot];
    if (active) {
      if (!loop) {
        const created = make();
        if (!created) return;
        loop = created;
        this.loops[slot] = loop;
      }
      loop.idleSec = 0;
      apply(loop);
    } else if (loop) {
      this.glide(loop.gain.gain, 0.0001, 0.05, 0.01);
      loop.idleSec += dt;
      if (loop.idleSec > LOOP_IDLE_TEARDOWN_SEC) this.teardownLoop(slot);
    }
  }

  private updateContinuousSfx(state: SimState | null, audible: boolean, dt: number): void {
    const dive = state?.phase === "dive" ? state.dive : null;

    // Punchy harpoon charge hum (rises with charge, locks with a click at full)
    const charge = audible && dive && dive.activeSlot === "harpoon" ? harpoonChargeRatio(state ?? undefined) : 0;
    this.driveLoop(
      "charge",
      charge > 0,
      dt,
      () => this.createLoop([{ type: "triangle", f: 98, l: 1 }, { type: "sine", f: 196, l: 0.5 }], false, "lowpass", 700, 1.2),
      (l) => {
        const hz = 98 + 260 * Math.pow(charge, 1.2);
        this.glide(l.oscs[0]!.frequency, hz, 0.03, 0.005);
        this.glide(l.oscs[1]!.frequency, hz * 2.005, 0.03, 0.005);
        this.glide(l.filter.frequency, 600 + 2600 * charge, 0.05, 0.02);
        this.glide(l.gain.gain, 0.012 + 0.06 * charge, 0.04, 0.02);
      },
    );
    if (charge >= 0.999 && this.lastChargeRatio < 0.999 && this.cooldownOk("charge_full", 0.3)) {
      this.sfx({ f: 1760, partials: CHIME, a: 0.002, dur: 0.2, peak: 0.06 });
      this.sfx({ noise: { l: 1, ft: "bandpass", f0: 2800, q: 3 }, a: 0.001, dur: 0.025, peak: 0.06 });
    }
    this.lastChargeRatio = charge;

    // Muffled Sea Scooter motor hum (idle putter when equipped, throttle up while cruising/boosting)
    const rf = dive?.reserveFirearm ?? null;
    const scooterEquipped = audible && !!rf && rf.weaponId === TUNING.scooter.itemId && rf.ammoInMag > 0;
    const moving = !!dive && dive.diver.dashActive && Math.hypot(dive.diver.vx, dive.diver.vy) > 0.4;
    const boosting = !!dive && (dive.diver.dodgeBurstTicks ?? 0) > 0;
    this.driveLoop(
      "scooter",
      scooterEquipped,
      dt,
      () => this.createLoop([{ type: "sawtooth", f: 46, l: 1 }, { type: "square", f: 23, l: 0.45 }], false, "lowpass", 260, 2.5),
      (l) => {
        const wobble = 1 + 0.025 * Math.sin(this.swayPhaseRad * 9);
        const hz = (moving ? (boosting ? 64 : 54) : 40) * wobble;
        this.glide(l.oscs[0]!.frequency, hz, 0.12, 0.01);
        this.glide(l.oscs[1]!.frequency, hz * 0.5, 0.12, 0.01);
        this.glide(l.filter.frequency, moving ? (boosting ? 440 : 320) : 200, 0.15, 0.03);
        this.glide(l.gain.gain, moving ? (boosting ? 0.085 : 0.065) : 0.02, 0.12, 0.03);
      },
    );

    // Night Sushi Bar procedural pour stream (custom `sfx_pour_stream` loop wins when present)
    const qte = audible ? state?.sushi?.activeQte ?? null : null;
    const pouring = !!qte && qte.kind === "pour_drink" && qte.pouring;
    let teaActive = false;
    let beerActive = false;
    if (pouring && qte && qte.kind === "pour_drink") {
      const hasCustomPour = this.syncLoopingTrack("pour", "sfx_pour_stream", this.sfxGain, 0.75);
      if (!hasCustomPour) {
        const fill = clamp01(qte.fillRatio);
        const foam = clamp01(qte.foamRatio);
        if (qte.drink === "draft_beer") {
          beerActive = true;
          this.fizzTimerSec -= dt;
          if (this.fizzTimerSec <= 0) {
            this.fizzTimerSec = 0.05 + this.nextRand() * 0.05;
            this.sfx({ f: 1800 + this.nextRand() * 3000, a: 0.001, dur: 0.02, peak: 0.018 + this.nextRand() * 0.02 });
          }
          this.pourTimerSec -= dt;
          if (this.pourTimerSec <= 0) {
            this.pourTimerSec = 0.16;
            const p = 180 + fill * 260;
            this.sfx({ f: p * 0.75, f1: p, glide: 0.05, a: 0.004, dur: 0.07, peak: 0.04 });
          }
          this.driveLoop(
            "pourBeer",
            true,
            dt,
            () => this.createLoop([], true, "bandpass", 4200, 0.9),
            (l) => {
              this.glide(l.filter.frequency, 3800 + foam * 2500, 0.08, 0.02);
              this.glide(l.gain.gain, 0.04 + foam * 0.03, 0.06, 0.02);
            },
          );
        } else {
          teaActive = true;
          this.pourTimerSec -= dt;
          if (this.pourTimerSec <= 0) {
            this.pourTimerSec = 0.085 + this.nextRand() * 0.03;
            const pitch = 300 + fill * 650;
            this.sfx({ f: pitch * 0.72, f1: pitch, glide: 0.05, a: 0.004, dur: 0.06, peak: 0.06 });
          }
          this.driveLoop(
            "pourTea",
            true,
            dt,
            () => this.createLoop([], true, "bandpass", 500, 4),
            (l) => {
              this.glide(l.filter.frequency, 420 + fill * 900, 0.06, 0.02);
              this.glide(l.gain.gain, 0.05, 0.06, 0.02);
            },
          );
        }
      }
    } else {
      this.stopLoopingTrack("pour");
      this.pourTimerSec = 0;
      this.fizzTimerSec = 0;
    }
    if (!teaActive) this.driveLoop("pourTea", false, dt, () => null, () => {});
    if (!beerActive) this.driveLoop("pourBeer", false, dt, () => null, () => {});
  }

  // ---------------------------------------------------------------------------
  // Event-driven SFX
  // ---------------------------------------------------------------------------

  /**
   * Plays a tick's events. `state` / `prevState` (post- and pre-step snapshots) let the router
   * resolve context-specific variants (weapon class, gadget, capture star, drink kind...).
   */
  playEvents(events: readonly SimEvent[], settings: RenderSettings, state?: SimState, prevState?: SimState): void {
    const { master, sfx } = this.syncBusVolumes(settings);
    for (const ev of events) {
      if (ev.type === "dish_served" || ev.type === "drink_poured" || ev.type === "table_cleaned") {
        this.servePulse = Math.min(1, this.servePulse + 0.16);
      }
    }
    if (!this.ctx || this.ctx.state !== "running") return;
    if (master <= 0.005 || sfx <= 0.005) return;
    const routed = resolveAudioCues(events, state, prevState);
    for (const rc of routed) this.triggerRoutedCue(rc);
  }

  private triggerRoutedCue(rc: RoutedCue): void {
    if (rc.manifestKey) {
      const custom = this.customBuffers.get(rc.manifestKey);
      if (custom) {
        if (this.cooldownOk(`custom:${rc.manifestKey}`, CUSTOM_SFX_COOLDOWN_SEC)) this.playCustomSfx(custom, rc.gain);
        return;
      }
    }
    if (!this.cooldownOk(rc.cue, CUE_COOLDOWN_SEC[rc.cue] ?? DEFAULT_CUE_COOLDOWN_SEC)) return;
    this.playProceduralCue(rc.cue, rc.gain, rc.param);
  }

  private playProceduralCue(cue: ProceduralCueId, v: number, p: number): void {
    if (v <= 0.001) return;
    const r = (): number => this.nextRand();
    switch (cue) {
      // --- Harpoon & capture -------------------------------------------------
      case "harpoon_fire": {
        const c = clamp01(p);
        this.sfx({
          f: 190 + 150 * c,
          f1: 72,
          glide: 0.2,
          type: "triangle",
          partials: [{ r: 1, l: 1 }, { r: 2.01, l: 0.35, d: 0.4 }, { r: 3.02, l: 0.12, d: 0.25 }],
          lp: { f0: 2600, f1: 700, q: 1.4 },
          a: 0.002,
          dur: 0.26,
          peak: (0.16 + 0.06 * c) * v,
        });
        this.sfx({ f: 110, f1: 46, a: 0.002, dur: 0.14, peak: (0.17 + 0.05 * c) * v });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 2400, f1: 520, q: 1.1 }, a: 0.004, dur: 0.18, peak: (0.08 + 0.05 * c) * v, delay: 0.005 });
        this.sfx({ f: 1400, f1: 420, type: "sawtooth", lp: { t: "highpass", f0: 900 }, a: 0.002, dur: 0.12, peak: 0.03 * v, delay: 0.02 });
        break;
      }
      case "harpoon_hit":
        this.sfx({ f: 170, f1: 52, a: 0.002, dur: 0.16, peak: 0.22 * v });
        this.sfx({ noise: { l: 1, ft: "lowpass", f0: 1600, f1: 260, q: 1.2 }, a: 0.002, dur: 0.1, peak: 0.13 * v });
        this.sfx({ f: 380, f1: 150, type: "square", lp: { f0: 1400, f1: 400 }, a: 0.001, dur: 0.06, peak: 0.05 * v });
        break;
      case "harpoon_deflect":
        this.sfx({
          f: 640,
          partials: [{ r: 1, l: 1 }, { r: 2.76, l: 0.5, d: 0.5 }, { r: 5.4, l: 0.25, d: 0.25 }, { r: 8.93, l: 0.1, d: 0.12 }],
          a: 0.001,
          dur: 0.32,
          peak: 0.1 * v,
          wet: 0.2,
        });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 3200, q: 2 }, a: 0.001, dur: 0.04, peak: 0.09 * v });
        break;
      case "harpoon_reel": {
        const f = 1900 + r() * 300;
        this.sfx({ f, f1: f * 0.8, type: "square", lp: { t: "bandpass", f0: 2600, q: 3 }, a: 0.001, dur: 0.022, peak: 0.055 * v });
        this.sfx({ f: 140, f1: 90, a: 0.001, dur: 0.05, peak: 0.055 * v });
        break;
      }
      case "qte_tick": {
        this.qteFlip = !this.qteFlip;
        this.sfx({ f: this.qteFlip ? 1046.5 : 1318.5, partials: [{ r: 1, l: 1 }, { r: 2.7, l: 0.25, d: 0.3 }], a: 0.001, dur: 0.07, peak: 0.1 * v });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 3000, q: 4 }, a: 0.001, dur: 0.02, peak: 0.045 * v });
        break;
      }
      case "catch_1":
      case "catch_2":
      case "catch_3": {
        const n = cue === "catch_3" ? 3 : cue === "catch_2" ? 2 : 1;
        const notes = n === 1 ? [79, 84] : n === 2 ? [79, 84, 88] : [79, 84, 88, 91, 96];
        this.bells(notes, 0.07, 0.11 * v, { dur: n === 3 ? 1.1 : 0.6, wet: 0.25 + n * 0.08, echo: n === 3 ? 0.2 : 0 });
        this.bubble(0.07 * v, 520, 0.02);
        if (n >= 2) this.bubble(0.05 * v, 700, 0.1);
        if (n === 3) {
          this.sfx({ noise: { l: 1, ft: "highpass", f0: 6000, f1: 9000 }, a: 0.2, dur: 0.8, peak: 0.03 * v, delay: 0.25, wet: 0.5 });
          this.sfx({ f: 130.8, partials: [{ r: 1, l: 1 }, { r: 1.5, l: 0.4 }, { r: 2, l: 0.2, d: 0.4 }], a: 0.01, dur: 0.9, peak: 0.12 * v, delay: 0.28, wet: 0.3 });
        }
        break;
      }
      case "net_capture":
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 700, f1: 260, q: 0.8 }, a: 0.01, dur: 0.28, peak: 0.11 * v });
        this.bells([84, 91], 0.08, 0.08 * v, { delay: 0.1, dur: 0.5 });
        break;

      // --- Weapon reports ----------------------------------------------------
      case "dart_rifle":
        this.sfx({ noise: { l: 1, ft: "highpass", f0: 3800, f1: 1600, q: 0.7 }, a: 0.001, dur: 0.07, peak: 0.19 * v });
        this.sfx({ f: 240, f1: 85, a: 0.001, dur: 0.08, peak: 0.15 * v });
        this.sfx({ f: 1720, type: "triangle", partials: [{ r: 1, l: 1 }, { r: 2.3, l: 0.4, d: 0.4 }], a: 0.001, dur: 0.05, peak: 0.04 * v, delay: 0.004 });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 900, f1: 500, q: 2 }, a: 0.002, dur: 0.12, peak: 0.045 * v, delay: 0.02 });
        break;
      case "coral_carbine":
        for (let i = 0; i < 2; i++) {
          const d = i * 0.038;
          const k = i === 0 ? 1 : 0.68;
          this.sfx({ f: 560, f1: 150, type: "square", lp: { f0: 3200, f1: 800, q: 0.9 }, a: 0.001, dur: 0.06, peak: 0.12 * k * v, delay: d });
          this.sfx({ noise: { l: 1, ft: "bandpass", f0: 2600, f1: 1200, q: 1.3 }, a: 0.001, dur: 0.05, peak: 0.13 * k * v, delay: d });
        }
        this.sfx({ f: 120, f1: 60, a: 0.001, dur: 0.09, peak: 0.12 * v });
        break;
      case "tranq_dart":
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 1500, f1: 650, q: 2.4 }, a: 0.003, dur: 0.1, peak: 0.1 * v });
        this.sfx({ f: 300, f1: 180, a: 0.002, dur: 0.07, peak: 0.065 * v });
        this.bells([88, 84], 0.08, 0.038 * v, { delay: 0.09, dur: 0.5, wet: 0.45 });
        break;
      case "net_gun":
        this.sfx({ f: 135, f1: 52, glide: 0.22, partials: [{ r: 1, l: 1 }, { r: 2, l: 0.25, d: 0.3 }], a: 0.012, dur: 0.34, peak: 0.21 * v });
        this.sfx({ noise: { l: 1, ft: "lowpass", f0: 1100, f1: 180, q: 0.9 }, a: 0.015, dur: 0.36, peak: 0.15 * v });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 420, f1: 900, q: 0.6 }, a: 0.05, dur: 0.3, peak: 0.065 * v, delay: 0.04 });
        break;
      case "sniper_crack":
        this.sfx({ noise: { l: 1, ft: "highpass", f0: 5200, f1: 2400, q: 0.8 }, a: 0.001, dur: 0.045, peak: 0.23 * v });
        this.sfx({ f: 95, f1: 34, glide: 0.4, partials: [{ r: 1, l: 1 }, { r: 1.5, l: 0.3, d: 0.3 }], a: 0.002, dur: 0.5, peak: 0.23 * v });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 1150, f1: 900, q: 16 }, a: 0.002, dur: 0.6, peak: 0.12 * v, wet: 0.35, echo: 0.3 });
        this.sfx({ f: 1150, type: "triangle", partials: [{ r: 1, l: 1 }, { r: 2.41, l: 0.3, d: 0.4 }], a: 0.002, dur: 0.45, peak: 0.035 * v, wet: 0.3 });
        break;
      case "knife_slash":
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 1600, f1: 5600, q: 2.6 }, a: 0.008, dur: 0.12, peak: 0.15 * v });
        this.sfx({
          f: 2637,
          partials: [{ r: 1, l: 1 }, { r: 1.48, l: 0.5, d: 0.5 }, { r: 2.31, l: 0.25, d: 0.3 }],
          a: 0.004,
          dur: 0.22,
          peak: 0.04 * v,
          delay: 0.03,
        });
        break;
      case "sleep_chime":
        this.bells([81, 78, 74], 0.13, 0.085 * v, { a: 0.01, dur: 0.55, wet: 0.5, echo: 0.2 });
        break;
      case "lightning_arc":
        this.sfx({ f: 1480, f1: 440, type: "square", lp: { f0: 5000, f1: 1500 }, a: 0.001, dur: 0.09, peak: 0.06 * v });
        for (let i = 0; i < 3; i++) {
          this.sfx({ noise: { l: 1, ft: "highpass", f0: 3000 + r() * 2000, q: 1.2 }, a: 0.001, dur: 0.025 + r() * 0.02, peak: 0.11 * v, delay: i * 0.03 + r() * 0.012 });
        }
        break;
      case "poison_tick":
        this.bubble(0.08 * v, 260, 0);
        this.bubble(0.06 * v, 210, 0.05);
        this.sfx({ f: 330, f1: 210, type: "triangle", lp: { f0: 900 }, dur: 0.09, peak: 0.045 * v, delay: 0.02 });
        break;

      // --- Diver movement & survival -----------------------------------------
      case "swim_kick":
        this.sfx({ noise: { l: 1, ft: "lowpass", f0: 700, f1: 240, q: 0.8 }, a: 0.02, dur: 0.2, peak: 0.08 * v });
        this.bubble(0.05 * v, 360 + r() * 120, 0.03);
        break;
      case "dash_burst":
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 380, f1: 1500, q: 1.1 }, a: 0.02, dur: 0.24, peak: 0.11 * v });
        for (let i = 0; i < 3; i++) this.bubble(0.06 * v, 340 + i * 150 + r() * 60, 0.02 + i * 0.05);
        break;
      case "dash_bubbles":
        this.bubble(0.05 * v, 380 + r() * 200, 0);
        this.bubble(0.04 * v, 520 + r() * 240, 0.05);
        break;
      case "splash_enter":
        this.sfx({ noise: { l: 1, ft: "lowpass", f0: 3600, f1: 380, q: 0.7 }, a: 0.006, dur: 0.55, peak: 0.19 * v });
        this.sfx({ f: 190, f1: 58, a: 0.004, dur: 0.3, peak: 0.17 * v });
        for (let i = 0; i < 5; i++) this.bubble(0.055 * v, 380 + i * 90 + r() * 60, 0.15 + i * 0.06);
        this.sfx({ noise: { l: 1, ft: "lowpass", f0: 500, f1: 180 }, a: 0.2, dur: 0.9, peak: 0.055 * v, delay: 0.25 });
        break;
      case "o2_refill":
        for (let i = 0; i < 4; i++) this.bubble(0.09 * v, 400 + i * 140, i * 0.05);
        this.bells([88], 0, 0.06 * v, { delay: 0.2, wet: 0.3 });
        break;
      case "o2_booster":
        this.sfx({ f: 2600, f1: 1900, type: "square", lp: { t: "bandpass", f0: 2400, q: 6 }, a: 0.001, dur: 0.03, peak: 0.055 * v });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 2600, f1: 6800, q: 1.4 }, a: 0.25, hold: 0.15, dur: 0.75, peak: 0.1 * v, delay: 0.02 });
        this.sfx({ f: 260, f1: 820, glide: 0.7, type: "triangle", lp: { f0: 1600 }, a: 0.2, dur: 0.75, peak: 0.05 * v, delay: 0.02 });
        for (let i = 0; i < 3; i++) this.bubble(0.05 * v, 420 + i * 160, 0.25 + i * 0.12);
        this.bells([88, 93], 0.07, 0.065 * v, { delay: 0.72, wet: 0.3 });
        break;
      case "o2_warning":
        this.sfx({ f: 880, partials: [{ r: 1, l: 1 }, { r: 2, l: 0.12 }], lp: { f0: 2400 }, a: 0.01, dur: 0.16, peak: 0.12 * v });
        this.sfx({ f: 659.3, partials: [{ r: 1, l: 1 }, { r: 2, l: 0.12 }], lp: { f0: 2400 }, a: 0.01, dur: 0.2, peak: 0.12 * v, delay: 0.18 });
        break;
      case "o2_urgent":
        for (let i = 0; i < 3; i++) {
          this.sfx({ f: i === 2 ? 740 : 988, partials: [{ r: 1, l: 1 }, { r: 2, l: 0.15 }], lp: { f0: 2800 }, a: 0.006, dur: 0.1, peak: 0.13 * v, delay: i * 0.11 });
        }
        break;
      case "pressure_creak":
        this.sfx({ f: 72, f1: 55, glide: 0.5, type: "sawtooth", lp: { t: "bandpass", f0: 380, f1: 260, q: 7 }, a: 0.06, dur: 0.55, peak: 0.12 * v });
        this.sfx({ f: 46, f1: 40, a: 0.08, dur: 0.6, peak: 0.13 * v });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 900, f1: 600, q: 10 }, a: 0.02, dur: 0.3, peak: 0.05 * v, delay: 0.1 });
        break;
      case "diver_hit":
        // Muffled crimson O2 impact thud + escaping air
        this.sfx({ f: 120, f1: 38, glide: 0.25, partials: [{ r: 1, l: 1 }, { r: 1.5, l: 0.25, d: 0.3 }], a: 0.002, dur: 0.34, peak: 0.25 * v });
        this.sfx({ noise: { l: 1, ft: "lowpass", f0: 700, f1: 120, q: 1 }, a: 0.002, dur: 0.26, peak: 0.15 * v });
        this.sfx({ f: 220, f1: 140, type: "triangle", lp: { f0: 600 }, a: 0.002, dur: 0.12, peak: 0.07 * v });
        for (let i = 0; i < 4; i++) this.bubble(0.045 * v, 300 + r() * 300, 0.06 + i * 0.045);
        break;
      case "pickup":
        this.bells([84, 88], 0.05, 0.1 * v, { dur: 0.3, wet: 0.15 });
        this.bubble(0.05 * v, 600, 0.02);
        break;
      case "crate_unlock":
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 1800, q: 3 }, a: 0.001, dur: 0.03, peak: 0.11 * v });
        this.sfx({ f: 160, f1: 110, a: 0.001, dur: 0.06, peak: 0.08 * v });
        this.bells([84, 88, 91], 0.06, 0.09 * v, { delay: 0.05, dur: 0.45 });
        break;
      case "zone_shift_down":
        this.sfx({ f: 98, f1: 73, glide: 1.0, partials: [{ r: 1, l: 1 }, { r: 1.5, l: 0.3 }], a: 0.25, dur: 1.4, peak: 0.1 * v, wet: 0.4 });
        this.sfx({ noise: { l: 1, ft: "lowpass", f0: 600, f1: 200 }, a: 0.4, dur: 1.2, peak: 0.05 * v });
        break;
      case "zone_shift_up":
        this.sfx({ f: 147, f1: 196, glide: 0.8, partials: [{ r: 1, l: 1 }, { r: 1.5, l: 0.3 }], a: 0.2, dur: 1.0, peak: 0.08 * v, wet: 0.4 });
        for (let i = 0; i < 3; i++) this.bubble(0.04 * v, 420 + i * 140, 0.2 + i * 0.08);
        break;
      case "overweight_clunk":
        this.sfx({ f: 90, f1: 60, type: "square", lp: { f0: 320 }, a: 0.002, dur: 0.12, peak: 0.11 * v });
        this.sfx({ noise: { l: 1, ft: "lowpass", f0: 400 }, a: 0.002, dur: 0.08, peak: 0.08 * v });
        break;

      // --- Gadgets, drone & charms ------------------------------------------
      case "salvage_drone":
        this.sfx({
          f: 85,
          f1: 230,
          glide: 0.65,
          type: "sawtooth",
          partials: [{ r: 1, l: 1 }, { r: 1, l: 0.7, c: 9 }],
          lp: { f0: 500, f1: 1500, q: 4 },
          a: 0.08,
          dur: 0.8,
          peak: 0.075 * v,
        });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 700, f1: 2200, q: 2.2 }, a: 0.1, dur: 0.75, peak: 0.065 * v });
        for (let i = 0; i < 3; i++) this.bubble(0.05 * v, 420 + i * 180, 0.05 + i * 0.09);
        this.bells([88, 92, 95, 100], 0.075, 0.07 * v, { delay: 0.42, dur: 0.5, wet: 0.3, echo: 0.25 });
        break;
      case "uv_flare":
        this.sfx({ noise: { l: 1, ft: "highpass", f0: 5500, f1: 9000, q: 0.7 }, a: 0.001, dur: 0.06, peak: 0.19 * v });
        this.sfx({
          f: 2637,
          partials: [{ r: 1, l: 1 }, { r: 1.5, l: 0.6, d: 0.6 }, { r: 2.0, l: 0.4, d: 0.4 }, { r: 3.0, l: 0.15, d: 0.2 }],
          a: 0.002,
          dur: 0.7,
          peak: 0.08 * v,
          wet: 0.5,
          echo: 0.3,
        });
        this.sfx({ f: 4200, f1: 1500, glide: 0.35, a: 0.01, dur: 0.4, peak: 0.032 * v, delay: 0.03 });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 7000, f1: 4000, q: 1.5 }, a: 0.05, dur: 0.6, peak: 0.04 * v, delay: 0.04, wet: 0.4 });
        break;
      case "sonar_ping": {
        const ping = (delay: number, peak: number): void =>
          this.sfx({ f: 1480, partials: [{ r: 1, l: 1 }, { r: 2, l: 0.06, d: 0.3 }], a: 0.004, dur: 1.5, peak, delay, wet: 0.45, echo: this.sfxEchoBus ? 0.55 : 0 });
        ping(0, 0.12 * v);
        if (!this.sfxEchoBus) {
          ping(0.42, 0.045 * v);
          ping(0.84, 0.02 * v);
        }
        break;
      }
      case "prism_deflect":
        this.sfx({
          f: 1568,
          partials: [{ r: 1, l: 1 }, { r: 2.0, l: 0.4, d: 0.6 }, { r: 2.99, l: 0.25, d: 0.4 }, { r: 4.18, l: 0.12, d: 0.25 }],
          a: 0.002,
          dur: 1.1,
          peak: 0.1 * v,
          wet: 0.5,
          echo: 0.25,
          pan: -0.2,
        });
        this.sfx({ f: 2093, partials: [{ r: 1, l: 1 }, { r: 2.42, l: 0.3, d: 0.4 }], a: 0.002, dur: 0.9, peak: 0.065 * v, delay: 0.05, wet: 0.5, pan: 0.25 });
        this.sfx({ f: 392, f1: 523, glide: 0.25, type: "triangle", lp: { f0: 1200 }, a: 0.01, dur: 0.3, peak: 0.055 * v });
        break;
      case "boss_trophy":
        this.sfx({
          f: mtof(52),
          partials: chordPartials([52, 56, 59, 64], "sawtooth", 7),
          lp: { f0: 400, peak: 2600, f1: 900, q: 1.2 },
          a: 0.02,
          hold: 0.3,
          dur: 1.2,
          peak: 0.11 * v,
          wet: 0.3,
        });
        this.sfx({ f: 82.4, f1: 70, partials: [{ r: 1, l: 1 }, { r: 1.5, l: 0.3 }, { r: 2.0, l: 0.2, d: 0.3 }], a: 0.004, dur: 1.0, peak: 0.18 * v });
        this.bells([76, 80, 83, 88], 0.08, 0.08 * v, { delay: 0.1, dur: 0.9, wet: 0.4 });
        this.sfx({ noise: { l: 1, ft: "highpass", f0: 5000, f1: 8000 }, a: 0.3, dur: 1.2, peak: 0.045 * v, delay: 0.1, wet: 0.4 });
        break;

      // --- Night sushi bar ---------------------------------------------------
      case "service_gong":
        this.gong(196, 0.17 * v, 0);
        break;
      case "last_spurt_gong":
        this.gong(196, 0.15 * v, 0);
        this.gong(261.6, 0.13 * v, 0.25);
        for (let i = 0; i < 2; i++) {
          this.sfx({ f: 120, path: [[0, 120], [0.12, 55]], noise: { l: 0.3, ft: "lowpass", f0: 700, d: 0.08 }, a: 0.003, dur: 0.45, peak: 0.16 * v, delay: 0.5 + i * 0.18 });
        }
        break;
      case "order_chime":
        this.bells([88, 95], 0.08, 0.11 * v, { dur: 0.5, wet: 0.2 });
        this.sfx({ f: 1250, partials: [{ r: 1, l: 1 }, { r: 2.7, l: 0.25, d: 0.3 }], a: 0.001, dur: 0.05, peak: 0.035 * v });
        break;
      case "dish_ready":
        // Grill sizzle with crackles, knife chops on the board, then the ready bell
        this.sfx({ noise: { l: 1, ft: "highpass", f0: 4200, f1: 6500, q: 0.6 }, a: 0.01, dur: 0.45, peak: 0.065 * v });
        for (let i = 0; i < 4; i++) {
          this.sfx({ noise: { l: 1, ft: "highpass", f0: 5000, q: 1 }, a: 0.001, dur: 0.012, peak: 0.05 * v, delay: r() * 0.4 });
        }
        for (let i = 0; i < 3; i++) {
          const d = 0.05 + i * 0.085;
          this.sfx({ noise: { l: 1, ft: "bandpass", f0: 1100 + r() * 200, q: 3 }, a: 0.001, dur: 0.045, peak: 0.1 * v, delay: d });
          this.sfx({ f: 180, f1: 120, a: 0.001, dur: 0.04, peak: 0.06 * v, delay: d });
        }
        this.sfx({ f: 1568, partials: CHIME, a: 0.002, dur: 0.8, peak: 0.1 * v, delay: 0.32, wet: 0.3 });
        break;
      case "dish_serve":
        // Crisp wooden plate clack on the counter
        this.sfx({ f: 880, f1: 760, type: "triangle", partials: [{ r: 1, l: 1 }, { r: 2.4, l: 0.35, d: 0.3 }], a: 0.001, dur: 0.06, peak: 0.12 * v });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 1500, q: 3.5 }, a: 0.001, dur: 0.05, peak: 0.12 * v });
        this.sfx({ f: 210, f1: 180, a: 0.001, dur: 0.08, peak: 0.09 * v });
        this.bells([81], 0, 0.045 * v, { delay: 0.06, dur: 0.4, wet: 0.2 });
        break;
      case "coin_tip": {
        const now = this.ctx?.currentTime ?? 0;
        this.tipCombo = now - this.lastTipAt < 2.2 ? Math.min(8, this.tipCombo + 1) : 1;
        this.lastTipAt = now;
        const n = this.tipCombo;
        this.sfx({ f: 1318.5, partials: CHIME, a: 0.002, dur: 0.7, peak: 0.09 * v, wet: 0.3 });
        const coins = Math.min(2 + n, 6);
        for (let i = 0; i < coins; i++) {
          this.sfx({
            f: 2093 * (1 + i * 0.03 + r() * 0.02),
            partials: COIN,
            a: 0.001,
            dur: 0.09,
            peak: (0.055 + 0.005 * n) * v,
            delay: 0.05 + i * 0.045,
            pan: r() * 0.6 - 0.3,
          });
        }
        if (n >= 3) this.bells([88 + Math.min(n, 7)], 0, 0.06 * v, { delay: 0.08 + coins * 0.045, dur: 0.6, wet: 0.35 });
        break;
      }
      case "pour_good":
        this.bells([86, 90], 0.07, 0.09 * v, { dur: 0.45 });
        break;
      case "pour_perfect_tea":
        this.sfx({ f: 380, f1: 980, glide: 0.32, partials: [{ r: 1, l: 1 }, { r: 2, l: 0.2, d: 0.4 }], lp: { f0: 2400 }, a: 0.02, dur: 0.38, peak: 0.085 * v });
        this.bells([86, 90, 93], 0.07, 0.1 * v, { delay: 0.3, dur: 0.6, wet: 0.35 });
        break;
      case "pour_perfect_beer":
        this.sfx({ noise: { l: 1, ft: "highpass", f0: 4800, f1: 7000, q: 0.7 }, a: 0.02, dur: 0.55, peak: 0.065 * v });
        for (let i = 0; i < 7; i++) this.sfx({ f: 2200 + r() * 2600, a: 0.001, dur: 0.02, peak: 0.03 * v, delay: r() * 0.45 });
        this.bells([81, 88], 0.09, 0.1 * v, { delay: 0.32, dur: 0.6, wet: 0.35 });
        break;
      case "pour_bad":
        this.sfx({ f: 330, f1: 220, type: "triangle", lp: { f0: 1400 }, a: 0.01, dur: 0.24, peak: 0.1 * v });
        this.sfx({ f: 247, f1: 160, type: "triangle", lp: { f0: 1000 }, a: 0.01, dur: 0.3, peak: 0.09 * v, delay: 0.12 });
        this.sfx({ noise: { l: 1, ft: "lowpass", f0: 1600, f1: 400 }, a: 0.005, dur: 0.2, peak: 0.055 * v });
        break;
      case "wasabi_grate": {
        const dir = p >= 0 ? 1 : -1;
        const streak = Math.max(0, Math.abs(p) - 1);
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: dir > 0 ? 1700 : 3900, f1: dir > 0 ? 3900 : 1700, q: 2.6 }, a: 0.008, dur: 0.11, peak: 0.14 * v });
        this.sfx({ noise: { l: 1, ft: "highpass", f0: 5200, q: 0.8 }, a: 0.005, dur: 0.07, peak: 0.045 * v });
        this.sfx({ f: dir > 0 ? 300 : 260, f1: dir > 0 ? 360 : 220, type: "triangle", lp: { f0: 900 }, a: 0.004, dur: 0.06, peak: 0.04 * v });
        if (streak >= 2) {
          const pent = [76, 78, 81, 83, 86, 88, 90];
          this.bells([pick(pent, streak - 2)], 0, (0.03 + 0.004 * streak) * v, { dur: 0.25, wet: 0.15 });
        }
        break;
      }
      case "wasabi_scrape_miss":
        this.sfx({ noise: { l: 1, ft: "lowpass", f0: 900, q: 1 }, a: 0.005, dur: 0.08, peak: 0.07 * v });
        break;
      case "wasabi_low":
        this.sfx({ f: 740, type: "square", lp: { f0: 1600 }, a: 0.004, dur: 0.08, peak: 0.065 * v });
        this.sfx({ f: 587.3, type: "square", lp: { f0: 1600 }, a: 0.004, dur: 0.1, peak: 0.065 * v, delay: 0.12 });
        break;
      case "table_clean":
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 1800, f1: 4200, q: 1.2 }, a: 0.03, dur: 0.18, peak: 0.09 * v });
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 4000, f1: 1900, q: 1.2 }, a: 0.03, dur: 0.16, peak: 0.07 * v, delay: 0.12 });
        this.bells([91, 96], 0.06, 0.07 * v, { delay: 0.22, dur: 0.45, wet: 0.3 });
        break;
      case "customer_angry":
        this.sfx({ f: 311.1, f1: 246.9, type: "sawtooth", lp: { f0: 900 }, a: 0.01, dur: 0.16, peak: 0.1 * v });
        this.sfx({ f: 233.1, f1: 146.8, type: "sawtooth", lp: { f0: 800 }, a: 0.01, dur: 0.26, peak: 0.1 * v, delay: 0.12 });
        break;
      case "customer_enter":
        // Soft noren rustle + seaside wind-chime
        this.sfx({ noise: { l: 1, ft: "bandpass", f0: 1200, q: 0.8 }, a: 0.03, dur: 0.15, peak: 0.03 * v });
        this.bells([95, 90], 0.09, 0.05 * v, { dur: 0.7, wet: 0.45 });
        break;
      case "stamina_exhaust":
        this.sfx({ noise: { l: 1, ft: "lowpass", f0: 900, f1: 250, q: 0.9 }, a: 0.04, dur: 0.45, peak: 0.12 * v });
        this.sfx({ f: 210, f1: 118, a: 0.01, dur: 0.24, peak: 0.08 * v });
        break;
      case "rank_fanfare":
        this.fanfare(v, true);
        break;
      case "recipe_fanfare":
        this.fanfare(v, false);
        break;

      // --- Boat & UI ---------------------------------------------------------
      case "upgrade_buy":
        this.bells([84, 88, 91], 0.07, 0.11 * v, { dur: 0.5 });
        for (let i = 0; i < 2; i++) this.sfx({ f: 2093 * (1 + i * 0.05), partials: COIN, a: 0.001, dur: 0.09, peak: 0.05 * v, delay: 0.24 + i * 0.05 });
        break;
      case "ui_move":
        this.sfx({ f: 880, type: "triangle", lp: { f0: 3000 }, a: 0.002, dur: 0.035, peak: 0.055 * v });
        break;
      case "ui_confirm":
        this.sfx({ f: 784, type: "triangle", a: 0.002, dur: 0.06, peak: 0.08 * v });
        this.sfx({ f: 1046.5, type: "triangle", a: 0.002, dur: 0.08, peak: 0.08 * v, delay: 0.05 });
        break;
      case "ui_cancel":
        this.sfx({ f: 392, f1: 262, type: "triangle", a: 0.003, dur: 0.09, peak: 0.07 * v });
        break;
      case "generic":
      default:
        this.sfx({ f: 540, f1: 600, a: 0.003, dur: 0.05, peak: 0.055 * v });
        break;
    }
  }

  private gong(hz: number, peak: number, delay: number): void {
    this.sfx({
      f: hz,
      partials: [
        { r: 1, l: 1 },
        { r: 1.483, l: 0.55, d: 0.7 },
        { r: 2.0, l: 0.4, d: 0.6 },
        { r: 2.756, l: 0.3, d: 0.4 },
        { r: 3.93, l: 0.12, d: 0.25 },
      ],
      a: 0.004,
      dur: 2.4,
      peak,
      delay,
      wet: 0.5,
    });
    this.sfx({ noise: { l: 1, ft: "lowpass", f0: 900, f1: 200 }, a: 0.002, dur: 0.12, peak: peak * 0.6, delay });
  }

  /** Celebratory brass arpeggio → sustained chord with bell sparkle, timpani, and cymbal swell. */
  private fanfare(v: number, full: boolean): void {
    const brass = (midis: readonly number[], delay: number, dur: number, peak: number): void =>
      this.sfx({
        f: mtof(midis[0]!),
        partials: [...chordPartials(midis, "sawtooth", 6), { r: 1, l: 0.3, t: "sawtooth", c: -9 }],
        lp: { f0: 500, peak: 2800, f1: 1000, q: 1.2 },
        a: 0.02,
        hold: dur * 0.4,
        dur,
        peak,
        delay,
        wet: 0.3,
      });
    if (full) {
      brass([62], 0, 0.18, 0.1 * v);
      brass([66], 0.12, 0.18, 0.1 * v);
      brass([69], 0.24, 0.18, 0.1 * v);
      brass([62, 66, 69, 74], 0.36, 1.3, 0.12 * v);
      this.bells([86, 90, 93, 98], 0.07, 0.08 * v, { delay: 0.4, dur: 0.9, wet: 0.4 });
      this.sfx({ noise: { l: 1, ft: "highpass", f0: 5000, f1: 8000 }, a: 0.3, dur: 1.4, peak: 0.045 * v, delay: 0.3, wet: 0.4 });
      this.sfx({ f: 73.4, partials: [{ r: 1, l: 1 }, { r: 1.5, l: 0.3 }, { r: 2.0, l: 0.2, d: 0.3 }], a: 0.004, dur: 1.0, peak: 0.15 * v, delay: 0.36 });
    } else {
      this.bells([74, 78, 81, 86], 0.07, 0.09 * v, { dur: 0.7, wet: 0.35 });
      brass([62, 66, 69], 0.28, 0.8, 0.08 * v);
    }
  }

  dispose(): void {
    this.stopLoopingTrack("music");
    this.stopLoopingTrack("ambient");
    this.stopLoopingTrack("pour");
    this.customBuffers.clear();
    for (const slot of Object.keys(this.loops) as LoopSlot[]) this.teardownLoop(slot);
    this.teardownBed();
    const pad = this.pad;
    if (pad) {
      for (const osc of [pad.sub, ...pad.tones]) {
        try {
          osc.stop();
        } catch {
          // Oscillator already stopped
        }
        osc.disconnect();
      }
      pad.subGain.disconnect();
      pad.filter.disconnect();
      pad.gain.disconnect();
      for (const s of pad.sends) s.disconnect();
    }
    for (const stem of this.stems.values()) {
      stem.input.disconnect();
      stem.gain.disconnect();
      for (const s of stem.sends) s.disconnect();
    }
    for (const n of this.persistentNodes) {
      try {
        n.disconnect();
      } catch {
        // Minimal/legacy node without disconnect
      }
    }
    this.musicWetBus?.disconnect();
    this.musicEchoBus?.disconnect();
    this.sfxWetBus?.disconnect();
    this.sfxEchoBus?.disconnect();
    this.musicGain?.disconnect();
    this.sfxGain?.disconnect();
    this.masterGain?.disconnect();
    this.pauseFilter?.disconnect();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.pad = null;
    this.stems.clear();
    this.persistentNodes = [];
    this.paramTargets.clear();
    this.cueLastAt.clear();
    this.unlocked = false;
    this.musicVoices = 0;
    this.sfxVoices = 0;
    this.currentLayer = "none";
    this.dominant = null;
  }
}
