/**
 * Procedural Web Audio synthesizer and depth-adaptive music engine for Krunked the Diver.
 *
 * - Zero bundled sound files or embedded audio payloads; optional decoded
 *   user-owned Custom Pack AudioBuffers override matching manifest keys per
 *   cue/track with seamless procedural fallback.
 * - Lazy autoplay unlock on first user gesture (safe silent no-op when blocked/headless).
 * - Master / Music-Ambient / SFX buses behind a soft compressor with persisted gain/mute.
 * - Strict voice polyphony cap (`MAX_ACTIVE_VOICES`) reserving headroom for combat/service SFX.
 * - Adaptive music layers:
 *     surface  -> gentle harbor pad swell
 *     shallows -> bright sunlit marimba motif + warm pad + rising bubble flecks
 *     depths   -> tense minor synth arpeggio + sub drone + sonar glint
 *     boss     -> urgent battle pulse bass + kick noise + dissonant stabs
 *     izakaya  -> upbeat pentatonic shamisen/koto groove + bass + wooden click (faster on last spurt)
 */
import type { RenderSettings, SimEvent, SimState } from "../contracts/index.js";

export const MAX_ACTIVE_VOICES = 14 as const;
const MUSIC_VOICE_RESERVE = 4 as const;
const DEPTHS_THRESHOLD_METERS = 28 as const;

export type MusicLayerId = "none" | "surface" | "shallows" | "depths" | "boss" | "izakaya";

type LoopingSlot = "music" | "ambient" | "pour";

interface LoopingTrackHandle {
  readonly key: string;
  readonly buffer: AudioBuffer;
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
}

const SHALLOWS_MARIMBA_HZ: readonly number[] = [
  523.25, // C5
  659.25, // E5
  783.99, // G5
  987.77, // B5
  1174.66, // D6
  783.99, // G5
  659.25, // E5
  880.0, // A5
];

const DEPTHS_SYNTH_HZ: readonly number[] = [
  146.83, // D3
  155.56, // Eb3
  174.61, // F3
  220.0, // A3
  233.08, // Bb3
  220.0, // A3
  174.61, // F3
  155.56, // Eb3
];

const BOSS_PULSE_HZ: readonly number[] = [
  82.41, // E2
  82.41,
  87.31, // F2
  82.41,
  98.0, // G2
  87.31, // F2
  73.42, // D2
  77.78, // Eb2
];

const IZAKAYA_MELODY_HZ: readonly number[] = [
  587.33, // D5
  659.25, // E5
  739.99, // F#5
  880.0, // A5
  987.77, // B5
  880.0, // A5
  739.99, // F#5
  1174.66, // D6
];

const IZAKAYA_BASS_HZ: readonly number[] = [
  146.83, // D3
  220.0, // A3
  164.81, // E3
  220.0, // A3
];

/** Pure deterministic music-layer classifier driven strictly from `SimState`. */
export function selectMusicLayer(state: SimState): MusicLayerId {
  if (state.phase === "dive" && state.dive) {
    const diver = state.dive.diver;
    const bossActive = state.dive.creatures.some(
      (c) =>
        c.aiState !== "dead" &&
        c.aiState !== "carvable" &&
        ((c.behavior === "boss" &&
          (c.aggroTargetActive ||
            c.hp < c.maxHp ||
            c.aiState === "telegraph" ||
            c.aiState === "charge" ||
            c.aiState === "stunned" ||
            Math.hypot(diver.x - c.x, diver.y - c.y) <= 21.5)) ||
          (c.speciesId === "crimson_saw_shark" &&
            (c.aggroTargetActive || c.aiState === "telegraph" || c.aiState === "charge"))),
    );
    if (bossActive) return "boss";
    if (
      state.dive.depthMeters >= DEPTHS_THRESHOLD_METERS ||
      state.dive.currentZone !== "reef_shallows" ||
      state.dive.isNightDive
    ) {
      return "depths";
    }
    return "shallows";
  }
  if (state.phase === "sushi_prep" || state.phase === "sushi_service" || state.phase === "night_summary") {
    return "izakaya";
  }
  return "surface";
}

/** Ordered canonical AUDIO_MANIFEST music keys eligible to override a music layer. */
export function selectMusicTrackKeyCandidates(state: SimState, layer: MusicLayerId): readonly string[] {
  if (layer === "none") return [];
  if (state.phase === "title") return ["bgm_title"];
  if (state.phase === "dive" && state.dive) {
    if (state.dive.isNightDive) return ["bgm_dive_night", "bgm_dive_depths"];
    if (state.dive.currentZone === "frost_passage" || state.dive.currentZone === "glacial_basin") {
      return ["bgm_dive_glacial", "bgm_dive_depths"];
    }
    if (layer === "boss") return ["bgm_dive_depths"];
    if (state.dive.currentZone === "twilight_kelp") return ["bgm_dive_medium", "bgm_dive_depths"];
    if (layer === "depths") return ["bgm_dive_depths", "bgm_dive_medium"];
    return ["bgm_dive_shallows"];
  }
  if (state.phase === "sushi_service") {
    return state.sushi?.lastSpurtActive
      ? ["bgm_sushi_last_spurt", "bgm_sushi_service"]
      : ["bgm_sushi_service"];
  }
  if (state.phase === "sushi_prep" || state.phase === "night_summary") {
    return ["bgm_sushi_prep"];
  }
  return ["bgm_boat_day"];
}

function selectAmbientTrackKey(layer: MusicLayerId): string | null {
  if (layer === "surface") return "amb_surface_waves";
  if (layer === "shallows" || layer === "depths" || layer === "boss") return "amb_underwater_hum";
  if (layer === "izakaya") return "amb_sushi_chatter";
  return null;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export class SynthAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  // Persistent lightweight ambient harmonic drone nodes
  private padOscA: OscillatorNode | null = null;
  private padOscB: OscillatorNode | null = null;
  private padFilter: BiquadFilterNode | null = null;
  private padGain: GainNode | null = null;
  private currentLayer: MusicLayerId = "none";
  private customBuffers = new Map<string, AudioBuffer>();
  private customMusicTrack: LoopingTrackHandle | null = null;
  private customAmbientTrack: LoopingTrackHandle | null = null;
  private customPourTrack: LoopingTrackHandle | null = null;

  private unlocked = false;
  private activeVoices = 0;
  private rng = 0x51a7f321;
  private musicStepTimerSec = 0.25;
  private musicStep = 0;
  private bubbleTimerSec = 1.1;
  private pourGlugTimerSec = 0;
  private swayPhaseRad = 0;
  private sharkTelegraphActive = false;

  getActiveVoiceCount(): number {
    return this.activeVoices;
  }

  getMaxVoices(): number {
    return MAX_ACTIVE_VOICES;
  }

  getCurrentMusicLayer(): MusicLayerId {
    return this.currentLayer;
  }

  isUnlocked(): boolean {
    return this.unlocked;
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
    try {
      active.source.stop();
    } catch {
      // Source already stopped
    }
    active.source.disconnect();
    active.gain.disconnect();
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
    gain.gain.setValueAtTime(targetGain, ctx.currentTime);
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

  private nextRand(): number {
    let x = this.rng >>> 0;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this.rng = x >>> 0 || 0x51a7f321;
    return this.rng / 0x100000000;
  }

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

        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -16;
        compressor.knee.value = 18;
        compressor.ratio.value = 4;
        compressor.attack.value = 0.008;
        compressor.release.value = 0.16;

        this.masterGain = ctx.createGain();
        this.musicGain = ctx.createGain();
        this.sfxGain = ctx.createGain();

        this.musicGain.connect(this.masterGain);
        this.sfxGain.connect(this.masterGain);
        this.masterGain.connect(compressor);
        compressor.connect(ctx.destination);

        this.noiseBuffer = this.createNoiseBuffer(ctx);
        this.initAmbientPad(ctx);
      }
      if (this.ctx.state === "suspended") {
        void this.ctx.resume().catch(() => {});
      }
      this.unlocked = true;
    } catch {
      // Headless or blocked Web Audio environment — remain silently disabled
    }
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.max(1024, Math.floor(ctx.sampleRate * 0.8));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = this.nextRand() * 2 - 1;
    }
    return buffer;
  }

  private initAmbientPad(ctx: AudioContext): void {
    if (!this.musicGain) return;
    const oscA = ctx.createOscillator();
    const oscB = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    oscA.type = "sine";
    oscB.type = "triangle";
    oscA.frequency.value = 110.0;
    oscB.frequency.value = 164.81;

    filter.type = "lowpass";
    filter.frequency.value = 360;
    filter.Q.value = 0.9;

    gain.gain.value = 0.0001;

    oscA.connect(filter);
    oscB.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicGain);

    oscA.start();
    oscB.start();

    this.padOscA = oscA;
    this.padOscB = oscB;
    this.padFilter = filter;
    this.padGain = gain;
  }

  private syncBusVolumes(settings: RenderSettings): { master: number; music: number; sfx: number } {
    const master = clamp01(settings.masterVolume);
    const music = clamp01(settings.musicVolume);
    const sfx = clamp01(settings.sfxVolume);
    const ctx = this.ctx;
    if (ctx && this.masterGain && this.musicGain && this.sfxGain) {
      const now = ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(master, now, 0.03);
      this.musicGain.gain.setTargetAtTime(music * 0.54, now, 0.05);
      this.sfxGain.gain.setTargetAtTime(sfx, now, 0.02);
    }
    return { master, music, sfx };
  }

  private reserveVoice(bus: "sfx" | "music"): (() => void) | null {
    const cap = bus === "music" ? MAX_ACTIVE_VOICES - MUSIC_VOICE_RESERVE : MAX_ACTIVE_VOICES;
    if (this.activeVoices >= cap) return null;
    this.activeVoices += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
    };
  }

  private noiseBurst(
    bus: "sfx" | "music",
    filterType: BiquadFilterType,
    freqStart: number,
    freqEnd: number,
    q: number,
    durationSec: number,
    gainPeak: number,
    delaySec = 0,
  ): void {
    const ctx = this.ctx;
    const dest = bus === "music" ? this.musicGain : this.sfxGain;
    if (!ctx || !dest || !this.noiseBuffer || gainPeak <= 0.001) return;
    const release = this.reserveVoice(bus);
    if (!release) return;

    const now = ctx.currentTime + delaySec;
    const dur = Math.max(0.02, durationSec);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(Math.max(60, freqStart), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(60, freqEnd), now + dur);

    const gain = ctx.createGain();
    const peak = Math.min(0.26, gainPeak);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + Math.min(0.01, dur * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
      release();
    };
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  private playBubblePop(gain: number, baseHz = 420, delaySec = 0): void {
    this.tone("sfx", "sine", baseHz, baseHz * 2.15, 0.065, gain, delaySec);
  }

  private playSharkWarningSting(): void {
    this.tone("sfx", "sawtooth", 82.41, 79.0, 0.24, 0.16, 0);
    this.tone("sfx", "triangle", 164.81, 155.56, 0.22, 0.11, 0);
    this.tone("sfx", "sawtooth", 87.31, 84.0, 0.34, 0.19, 0.22);
    this.tone("sfx", "triangle", 174.61, 164.81, 0.32, 0.12, 0.22);
  }

  private stepMusicSequencer(layer: MusicLayerId, state: SimState): void {
    const step = this.musicStep++;
    if (layer === "shallows") {
      // Bright sunlit marimba pluck motif with soft octave sparkle on accents
      const playRest = step % 4 === 3 && this.nextRand() < 0.38;
      if (!playRest) {
        const idx = (step + (step >= 8 ? 2 : 0)) % SHALLOWS_MARIMBA_HZ.length;
        const note = SHALLOWS_MARIMBA_HZ[idx]!;
        this.tone("music", "triangle", note, note * 0.996, 0.24, 0.072);
        if (step % 2 === 0) {
          this.tone("music", "sine", note * 2, note * 1.99, 0.1, 0.024);
        }
      }
      this.musicStepTimerSec = 0.42;
      return;
    }

    if (layer === "depths") {
      // Tense minor synth arpeggio with deep periodic sonar reflection
      const note = DEPTHS_SYNTH_HZ[step % DEPTHS_SYNTH_HZ.length]!;
      this.tone("music", "sawtooth", note, note * 0.994, 0.36, 0.044);
      this.tone("music", "sine", note * 0.5, note * 0.5, 0.42, 0.055);
      if (step % 8 === 4) {
        this.tone("music", "sine", 1174.66, 1168.0, 0.62, 0.032, 0.06);
      }
      this.musicStepTimerSec = 0.54;
      return;
    }

    if (layer === "boss") {
      // Driving 138 BPM battle pulse + sub kick + minor-second stabs
      const bass = BOSS_PULSE_HZ[step % BOSS_PULSE_HZ.length]!;
      this.tone("music", "sawtooth", bass, bass * 0.96, 0.17, 0.095);
      if (step % 2 === 0) {
        this.noiseBurst("music", "lowpass", 220, 75, 1.4, 0.11, 0.11);
      }
      if (step % 4 === 0) {
        const stab = step % 8 === 0 ? 329.63 : 349.23; // E4 / F4 tension
        this.tone("music", "square", stab, stab * 0.985, 0.14, 0.048);
      }
      this.musicStepTimerSec = 0.217;
      return;
    }

    if (layer === "izakaya") {
      const spurt = state.sushi?.lastSpurtActive ?? false;
      const party = state.sushi?.customers.some((c) => c.isPartyGuest) ?? false;
      const upbeat = state.phase === "sushi_service";
      const melNote = IZAKAYA_MELODY_HZ[(step + (step % 4 === 2 ? 1 : 0)) % IZAKAYA_MELODY_HZ.length]!;
      const rest = !upbeat && step % 2 === 1;
      if (!rest) {
        this.tone("music", "triangle", melNote, melNote * 0.997, upbeat ? 0.28 : 0.48, upbeat ? 0.072 : 0.058);
      }
      if (upbeat && step % 2 === 0) {
        const bass = IZAKAYA_BASS_HZ[Math.floor(step / 2) % IZAKAYA_BASS_HZ.length]!;
        this.tone("music", "sine", bass, bass * 0.99, 0.26, 0.068);
      } else if (upbeat && step % 2 === 1) {
        // Light crisp wooden hyoshigi percussion tick
        this.noiseBurst("music", "bandpass", 1900, 1450, 4.5, 0.038, 0.045);
      }
      this.musicStepTimerSec = spurt ? 0.24 : party && upbeat ? 0.29 : upbeat ? 0.34 : 0.56;
      return;
    }

    // Surface harbor breeze cadence (pad carries primary texture)
    this.musicStepTimerSec = 0.9;
  }

  updateAmbience(state: SimState, settings: RenderSettings, dt: number): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.1, dt) : 0;
    const { master, music, sfx } = this.syncBusVolumes(settings);
    const layer = selectMusicLayer(state);
    if (layer !== this.currentLayer) {
      this.currentLayer = layer;
      this.musicStepTimerSec = Math.min(this.musicStepTimerSec, 0.14);
    }
    if (!this.ctx || this.ctx.state !== "running") return;

    this.swayPhaseRad = (this.swayPhaseRad + safeDt * 0.7) % (Math.PI * 2);
    const sway = Math.sin(this.swayPhaseRad);
    const now = this.ctx.currentTime;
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

    if (this.padOscA && this.padOscB && this.padFilter && this.padGain) {
      if (!musicAudible || hasCustomMusic) {
        this.padGain.gain.setTargetAtTime(0.0001, now, 0.08);
      } else if (layer === "shallows") {
        const shallowFrac = state.dive ? clamp01(state.dive.depthMeters / DEPTHS_THRESHOLD_METERS) : 0;
        this.padOscA.type = "sine";
        this.padOscB.type = "triangle";
        this.padOscA.frequency.setTargetAtTime(130.81, now, 0.28); // warm C3
        this.padOscB.frequency.setTargetAtTime(196.0, now, 0.28); // bright G3 fifth
        this.padFilter.frequency.setTargetAtTime(590 - shallowFrac * 220 + sway * 35, now, 0.25);
        this.padGain.gain.setTargetAtTime(state.paused ? 0.035 : 0.095, now, 0.18);
      } else if (layer === "depths") {
        const depthSpan = Math.max(1, (state.dive?.worldMaxDepthMeters ?? 100) - DEPTHS_THRESHOLD_METERS);
        const deepFrac = state.dive ? clamp01((state.dive.depthMeters - DEPTHS_THRESHOLD_METERS) / depthSpan) : 0.5;
        this.padOscA.type = "sine";
        this.padOscB.type = "sawtooth";
        this.padOscA.frequency.setTargetAtTime(58.27 - deepFrac * 8, now, 0.3);
        this.padOscB.frequency.setTargetAtTime(87.31 - deepFrac * 12, now, 0.3);
        this.padFilter.frequency.setTargetAtTime(290 - deepFrac * 130, now, 0.3);
        this.padGain.gain.setTargetAtTime(state.paused ? 0.035 : 0.115, now, 0.18);
      } else if (layer === "boss") {
        this.padOscA.type = "sawtooth";
        this.padOscB.type = "triangle";
        this.padOscA.frequency.setTargetAtTime(61.74, now, 0.12); // tense B1/E2 bed
        this.padOscB.frequency.setTargetAtTime(87.31, now, 0.12); // tritone friction
        this.padFilter.frequency.setTargetAtTime(640 + sway * 90, now, 0.12);
        this.padGain.gain.setTargetAtTime(state.paused ? 0.035 : 0.125, now, 0.12);
      } else if (layer === "izakaya") {
        this.padOscA.type = "triangle";
        this.padOscB.type = "sine";
        this.padOscA.frequency.setTargetAtTime(146.83, now, 0.22); // warm D3
        this.padOscB.frequency.setTargetAtTime(220.0, now, 0.22); // warm A3
        this.padFilter.frequency.setTargetAtTime(state.sushi?.lastSpurtActive ? 740 : 520, now, 0.2);
        this.padGain.gain.setTargetAtTime(state.paused ? 0.035 : 0.088, now, 0.15);
      } else {
        this.padOscA.type = "sine";
        this.padOscB.type = "sine";
        this.padOscA.frequency.setTargetAtTime(110.0, now, 0.3);
        this.padOscB.frequency.setTargetAtTime(164.81, now, 0.3);
        this.padFilter.frequency.setTargetAtTime(360 + sway * 55, now, 0.3);
        this.padGain.gain.setTargetAtTime(0.055, now, 0.2);
      }
    }

    if (master <= 0.005 || state.paused) {
      this.stopLoopingTrack("pour");
      return;
    }

    // Shark lunge telegraph warning sting
    const sharkWarningNow =
      state.phase === "dive" &&
      state.dive !== null &&
      state.dive.creatures.some(
        (c) => (c.speciesId === "crimson_saw_shark" || c.behavior === "boss") && c.aiState === "telegraph",
      );
    if (sharkWarningNow && !this.sharkTelegraphActive && sfx > 0.005) {
      this.playSharkWarningSting();
    }
    this.sharkTelegraphActive = sharkWarningNow;

    // Advance depth-adaptive procedural music stem sequencer when no custom music clip covers this layer
    if (!hasCustomMusic && music > 0.01 && layer !== "surface") {
      this.musicStepTimerSec -= safeDt;
      if (this.musicStepTimerSec <= 0) {
        this.stepMusicSequencer(layer, state);
      }
    }

    // Ambient rising underwater bubble flecks during exploration layers
    if (!hasCustomAmbient && (layer === "shallows" || layer === "depths") && music > 0.01) {
      this.bubbleTimerSec -= safeDt;
      if (this.bubbleTimerSec <= 0) {
        this.bubbleTimerSec = (layer === "shallows" ? 1.0 : 1.55) + this.nextRand() * 1.4;
        const base = (layer === "shallows" ? 380 : 250) + this.nextRand() * 300;
        this.tone("music", "sine", base, base * 1.9, 0.08, 0.048);
      }
    }

    // Rising pitch-tracking Green Tea pour glug cues during pour minigame (or custom pour loop)
    const qte = state.sushi?.activeQte;
    if (qte && qte.kind === "pour_drink" && qte.pouring && sfx > 0.005) {
      const hasCustomPour = this.syncLoopingTrack("pour", "sfx_pour_stream", this.sfxGain, 0.75);
      if (!hasCustomPour) {
        this.pourGlugTimerSec -= safeDt;
        if (this.pourGlugTimerSec <= 0) {
          this.pourGlugTimerSec = 0.075;
          const fill = clamp01(qte.fillRatio);
          const pitch = 340 + fill * 640;
          this.noiseBurst("sfx", "bandpass", pitch, pitch * 1.24, 5.2, 0.068, 0.13);
          this.tone("sfx", "sine", pitch * 0.72, pitch * 0.98, 0.055, 0.065);
        }
      }
    } else {
      this.stopLoopingTrack("pour");
      this.pourGlugTimerSec = 0;
    }
  }

  playEvents(events: readonly SimEvent[], settings: RenderSettings): void {
    const { master, sfx } = this.syncBusVolumes(settings);
    if (!this.ctx || this.ctx.state !== "running") return;
    if (master <= 0.005 || sfx <= 0.005) return;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      if (ev.type !== "sfx_cue") continue;
      this.triggerCue(ev.key, clamp01(ev.gain ?? 1));
    }
  }

  private triggerCue(key: string, v: number): void {
    const customBuffer = this.customBuffers.get(key);
    if (customBuffer) {
      this.playCustomSfx(customBuffer, v);
      return;
    }
    switch (key) {
      case "sfx_harpoon_fire":
        this.tone("triangle", 520, 128, 0.16, 0.19 * v);
        this.tone("sawtooth", 260, 96, 0.09, 0.08 * v);
        this.noiseBurst("sfx", "bandpass", 1400, 540, 2.2, 0.11, 0.1 * v, 0.01);
        break;
      case "sfx_harpoon_hit":
        this.tone("square", 240, 88, 0.09, 0.14 * v);
        this.noiseBurst("sfx", "lowpass", 920, 280, 1.4, 0.08, 0.1 * v);
        break;
      case "sfx_harpoon_deflect":
        this.tone("square", 880, 420, 0.09, 0.11 * v);
        break;
      case "sfx_harpoon_reel":
      case "sfx_qte_tick":
        this.tone("triangle", 560, 790, 0.055, 0.11 * v);
        break;
      case "sfx_catch_confirm":
        this.tone("triangle", 523.25, 659.25, 0.1, 0.16 * v, 0);
        this.tone("triangle", 659.25, 1046.5, 0.18, 0.16 * v, 0.08);
        this.playBubblePop(0.09 * v, 560, 0.12);
        break;
      case "sfx_firearm_shot":
        this.tone("sawtooth", 340, 68, 0.12, 0.15 * v);
        this.noiseBurst("sfx", "bandpass", 1200, 320, 1.2, 0.1, 0.13 * v);
        break;
      case "sfx_tranq_shot":
        this.noiseBurst("sfx", "bandpass", 1900, 780, 3.6, 0.075, 0.11 * v);
        this.tone("sine", 620, 290, 0.08, 0.09 * v);
        break;
      case "sfx_net_shot":
        this.tone("triangle", 210, 84, 0.18, 0.17 * v);
        this.noiseBurst("sfx", "bandpass", 920, 340, 1.1, 0.2, 0.16 * v, 0.015);
        break;
      case "sfx_sniper_shot":
        this.tone("sawtooth", 560, 52, 0.22, 0.21 * v);
        this.noiseBurst("sfx", "highpass", 1600, 420, 0.9, 0.16, 0.2 * v);
        break;
      case "sfx_sleep_proc":
        this.tone("sine", 880, 870, 0.18, 0.13 * v, 0);
        this.tone("sine", 739.99, 732, 0.2, 0.12 * v, 0.11);
        this.tone("sine", 587.33, 580, 0.28, 0.13 * v, 0.22);
        break;
      case "sfx_lightning_arc":
        this.tone("square", 1480, 440, 0.08, 0.12 * v, 0);
        this.noiseBurst("sfx", "highpass", 2800, 1200, 2.2, 0.09, 0.12 * v, 0.01);
        break;
      case "sfx_poison_tick":
        this.playBubblePop(0.09 * v, 290, 0);
        this.tone("triangle", 340, 210, 0.08, 0.07 * v, 0.02);
        break;
      case "sfx_knife_slash":
        this.tone("sine", 740, 190, 0.09, 0.13 * v);
        this.noiseBurst("sfx", "highpass", 1800, 900, 1.0, 0.07, 0.09 * v);
        break;
      case "sfx_swim_kick":
      case "sfx_dash_burst":
        this.noiseBurst("sfx", "bandpass", 480, 240, 1.8, 0.14, 0.11 * v);
        this.playBubblePop(0.08 * v, 360, 0.02);
        this.playBubblePop(0.07 * v, 510, 0.07);
        break;
      case "sfx_splash_enter":
        this.tone("sine", 260, 82, 0.26, 0.17 * v);
        this.noiseBurst("sfx", "bandpass", 1100, 320, 1.1, 0.28, 0.18 * v);
        this.playBubblePop(0.08 * v, 440, 0.14);
        break;
      case "sfx_o2_refill":
        this.playBubblePop(0.13 * v, 420, 0);
        this.playBubblePop(0.13 * v, 590, 0.06);
        this.playBubblePop(0.12 * v, 820, 0.12);
        break;
      case "sfx_o2_warning":
        this.tone("sine", 800, 610, 0.18, 0.15 * v);
        break;
      case "sfx_diver_hit":
        this.tone("sawtooth", 160, 54, 0.24, 0.2 * v);
        this.noiseBurst("sfx", "lowpass", 650, 180, 1.0, 0.18, 0.14 * v);
        break;
      case "sfx_pickup":
        this.tone("triangle", 640, 960, 0.11, 0.14 * v);
        break;
      case "sfx_drone_launch":
        this.noiseBurst("sfx", "bandpass", 620, 1950, 2.4, 0.24, 0.14 * v, 0);
        this.tone("triangle", 340, 880, 0.22, 0.15 * v, 0.02);
        this.tone("sine", 660, 1320, 0.26, 0.13 * v, 0.08);
        this.playBubblePop(0.1 * v, 520, 0.05);
        this.playBubblePop(0.09 * v, 740, 0.14);
        break;

      // Night Sushi Bar procedural cues
      case "sfx_service_gong":
        this.tone("sine", 220, 212, 0.72, 0.2 * v, 0);
        this.tone("triangle", 331.4, 322, 0.56, 0.11 * v, 0);
        this.tone("sine", 548, 536, 0.34, 0.06 * v, 0.01);
        break;
      case "sfx_order_chime":
        this.tone("triangle", 659.25, 659.25, 0.12, 0.13 * v, 0);
        this.tone("triangle", 987.77, 987.77, 0.18, 0.14 * v, 0.075);
        break;
      case "sfx_dish_ready":
        this.tone("sine", 1046.5, 1042, 0.26, 0.16 * v, 0);
        this.tone("sine", 2093.0, 2080, 0.16, 0.07 * v, 0);
        break;
      case "sfx_dish_serve":
        this.tone("triangle", 440, 587.33, 0.09, 0.14 * v, 0);
        this.tone("sine", 739.99, 880, 0.12, 0.11 * v, 0.05);
        break;
      case "sfx_coin_tip":
        this.tone("sine", 1174.66, 1174.66, 0.075, 0.13 * v, 0);
        this.tone("sine", 1567.98, 1567.98, 0.16, 0.14 * v, 0.055);
        break;
      case "sfx_pour_perfect":
        this.tone("triangle", 587.33, 587.33, 0.2, 0.14 * v, 0);
        this.tone("triangle", 739.99, 739.99, 0.22, 0.14 * v, 0.06);
        this.tone("triangle", 880.0, 880.0, 0.26, 0.15 * v, 0.12);
        this.tone("sine", 1318.5, 1318.5, 0.32, 0.13 * v, 0.17);
        break;
      case "sfx_pour_bad":
        this.tone("sawtooth", 230, 145, 0.22, 0.12 * v, 0);
        this.tone("triangle", 175, 112, 0.24, 0.11 * v, 0.07);
        break;
      case "sfx_wasabi_grate":
        this.noiseBurst("sfx", "bandpass", 2400, 3600, 2.8, 0.085, 0.17 * v, 0);
        this.tone("triangle", 310, 420, 0.05, 0.055 * v, 0);
        break;
      case "sfx_wasabi_low":
        this.tone("square", 620, 520, 0.075, 0.12 * v, 0);
        this.tone("square", 620, 460, 0.095, 0.12 * v, 0.11);
        break;
      case "sfx_table_clean":
        this.noiseBurst("sfx", "highpass", 2200, 3800, 1.5, 0.09, 0.09 * v, 0);
        this.tone("sine", 784, 1174.66, 0.14, 0.12 * v, 0.04);
        break;
      case "sfx_customer_angry":
        this.tone("sawtooth", 311.13, 246.94, 0.14, 0.13 * v, 0);
        this.tone("sawtooth", 233.08, 146.83, 0.24, 0.14 * v, 0.12);
        break;
      case "sfx_stamina_exhaust":
        this.noiseBurst("sfx", "lowpass", 780, 220, 1.1, 0.24, 0.14 * v, 0);
        this.tone("sine", 210, 118, 0.22, 0.1 * v, 0);
        break;
      case "sfx_rank_up":
        this.noiseBurst("sfx", "bandpass", 1900, 2800, 3.0, 0.06, 0.16 * v, 0);
        this.tone("sine", 1318.51, 1318.51, 0.14, 0.16 * v, 0.045);
        this.tone("sine", 1975.53, 1975.53, 0.34, 0.17 * v, 0.11);
        this.tone("triangle", 587.33, 587.33, 0.16, 0.12 * v, 0.18);
        this.tone("triangle", 880.0, 880.0, 0.2, 0.13 * v, 0.27);
        this.tone("triangle", 1174.66, 1174.66, 0.36, 0.15 * v, 0.36);
        break;

      // UI & dock cues
      case "sfx_upgrade_buy":
        this.tone("triangle", 440, 554.37, 0.09, 0.14 * v, 0);
        this.tone("triangle", 554.37, 659.25, 0.09, 0.14 * v, 0.07);
        this.tone("triangle", 659.25, 880, 0.18, 0.16 * v, 0.14);
        break;
      case "sfx_ui_confirm":
        this.tone("triangle", 500, 720, 0.07, 0.1 * v);
        break;
      case "sfx_ui_cancel":
        this.tone("triangle", 260, 160, 0.08, 0.1 * v);
        break;
      default:
        this.tone("sine", 540, 600, 0.04, 0.06 * v);
        break;
    }
  }

  private tone(
    type: OscillatorType,
    freqStart: number,
    freqEnd: number,
    durationSec: number,
    gainPeak: number,
    delaySec?: number,
  ): void;
  private tone(
    bus: "sfx" | "music",
    type: OscillatorType,
    freqStart: number,
    freqEnd: number,
    durationSec: number,
    gainPeak: number,
    delaySec?: number,
  ): void;
  private tone(
    a: "sfx" | "music" | OscillatorType,
    b: OscillatorType | number,
    c: number,
    d: number,
    e: number,
    f?: number,
    g?: number,
  ): void {
    if (a === "sfx" || a === "music") {
      this.spawnTone(a, b as OscillatorType, c, d, e, f ?? 0.08, g ?? 0);
    } else {
      this.spawnTone("sfx", a, b as number, c, d, e, f ?? 0);
    }
  }

  private spawnTone(
    bus: "sfx" | "music",
    type: OscillatorType,
    freqStart: number,
    freqEnd: number,
    durationSec: number,
    gainPeak: number,
    delaySec: number,
  ): void {
    const ctx = this.ctx;
    const dest = bus === "music" ? this.musicGain : this.sfxGain;
    if (!ctx || !dest || gainPeak <= 0.001) return;
    const release = this.reserveVoice(bus);
    if (!release) return;

    const now = ctx.currentTime + delaySec;
    const dur = Math.max(0.02, durationSec);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(36, freqStart), now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(36, freqEnd), now + dur);

    const peak = Math.min(0.28, gainPeak);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + Math.min(0.012, dur * 0.35));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(gain);
    gain.connect(dest);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
      release();
    };
    osc.start(now);
    osc.stop(now + dur + 0.025);
  }

  dispose(): void {
    this.stopLoopingTrack("music");
    this.stopLoopingTrack("ambient");
    this.stopLoopingTrack("pour");
    this.customBuffers.clear();
    try {
      this.padOscA?.stop();
      this.padOscB?.stop();
    } catch {
      // Oscillator already stopped
    }
    this.padOscA?.disconnect();
    this.padOscB?.disconnect();
    this.padFilter?.disconnect();
    this.padGain?.disconnect();
    this.musicGain?.disconnect();
    this.sfxGain?.disconnect();
    this.masterGain?.disconnect();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.unlocked = false;
    this.activeVoices = 0;
    this.currentLayer = "none";
  }
}
