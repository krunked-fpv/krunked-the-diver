/**
 * Procedural Web Audio synthesizer and adaptive ambient engine for Krunked the Diver.
 *
 * - Zero external sound files or embedded audio payloads.
 * - Clean lazy autoplay unlock on first user gesture (safe silent no-op when blocked/headless).
 * - Master / Music-Ambient / SFX buses behind a soft compressor with persisted RenderSettings gain/mute.
 * - Strict voice polyphony cap (`MAX_ACTIVE_VOICES`) preventing node saturation during rapid play.
 * - Adaptive ambient beds: surface breeze, depth-filtered underwater pad + bubble pops + shark telegraph sting,
 *   lantern-lit izakaya warm pentatonic chime bed, and pitch-tracking Green Tea pour glugs.
 */
import type { RenderSettings, SimEvent, SimState } from "../contracts/index.js";

export const MAX_ACTIVE_VOICES = 14 as const;
type AmbientScene = "none" | "surface" | "underwater" | "izakaya";

const IZAKAYA_PENTATONIC_HZ: readonly number[] = [
  587.33, // D5
  659.25, // E5
  739.99, // F#5
  880.0,  // A5
  987.77, // B5
  1174.66, // D6
];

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

  // Persistent lightweight ambient drone nodes
  private padOscA: OscillatorNode | null = null;
  private padOscB: OscillatorNode | null = null;
  private padFilter: BiquadFilterNode | null = null;
  private padGain: GainNode | null = null;
  private currentScene: AmbientScene = "none";

  private unlocked = false;
  private activeVoices = 0;
  private rng = 0x51a7f321;
  private chimeTimerSec = 1.4;
  private bubbleTimerSec = 1.1;
  private pourGlugTimerSec = 0;
  private sharkTelegraphActive = false;
  private chimeStep = 0;

  getActiveVoiceCount(): number {
    return this.activeVoices;
  }

  getMaxVoices(): number {
    return MAX_ACTIVE_VOICES;
  }

  isUnlocked(): boolean {
    return this.unlocked;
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
    oscA.frequency.value = 65.41;
    oscB.frequency.value = 98.0;

    filter.type = "lowpass";
    filter.frequency.value = 340;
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
      this.musicGain.gain.setTargetAtTime(music * 0.52, now, 0.05);
      this.sfxGain.gain.setTargetAtTime(sfx, now, 0.02);
    }
    return { master, music, sfx };
  }

  private reserveVoice(): (() => void) | null {
    if (this.activeVoices >= MAX_ACTIVE_VOICES) return null;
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
    const release = this.reserveVoice();
    if (!release) return;

    const now = ctx.currentTime + delaySec;
    const dur = Math.max(0.02, durationSec);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(Math.max(80, freqStart), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(80, freqEnd), now + dur);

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
    // Low tense minor-second brassy sting without modifying frozen dive event schema
    this.tone("sfx", "sawtooth", 82.41, 79.0, 0.24, 0.16, 0);
    this.tone("sfx", "triangle", 164.81, 155.56, 0.22, 0.11, 0);
    this.tone("sfx", "sawtooth", 87.31, 84.0, 0.34, 0.19, 0.22);
    this.tone("sfx", "triangle", 174.61, 164.81, 0.32, 0.12, 0.22);
  }

  updateAmbience(state: SimState, settings: RenderSettings, dt: number): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.1, dt) : 0;
    const { master, music, sfx } = this.syncBusVolumes(settings);
    if (!this.ctx || this.ctx.state !== "running") return;

    const scene: AmbientScene =
      state.phase === "dive"
        ? "underwater"
        : state.phase === "sushi_prep" || state.phase === "sushi_service" || state.phase === "night_summary"
          ? "izakaya"
          : "surface";

    const now = this.ctx.currentTime;
    if (this.padOscA && this.padOscB && this.padFilter && this.padGain) {
      if (scene !== this.currentScene) {
        this.currentScene = scene;
      }
      if (master <= 0.005 || music <= 0.005) {
        this.padGain.gain.setTargetAtTime(0.0001, now, 0.08);
      } else if (scene === "underwater") {
        const depthFrac = state.dive ? clamp01(state.dive.depthMeters / Math.max(1, state.dive.worldMaxDepthMeters)) : 0;
        this.padOscA.type = "sine";
        this.padOscB.type = "triangle";
        this.padOscA.frequency.setTargetAtTime(65.41 - depthFrac * 10, now, 0.25);
        this.padOscB.frequency.setTargetAtTime(98.0 - depthFrac * 14, now, 0.25);
        this.padFilter.frequency.setTargetAtTime(420 - depthFrac * 240, now, 0.25);
        this.padGain.gain.setTargetAtTime(state.paused ? 0.04 : 0.11, now, 0.15);
      } else if (scene === "izakaya") {
        this.padOscA.type = "triangle";
        this.padOscB.type = "sine";
        this.padOscA.frequency.setTargetAtTime(146.83, now, 0.22); // warm D3
        this.padOscB.frequency.setTargetAtTime(220.0, now, 0.22);  // warm A3 fifth
        this.padFilter.frequency.setTargetAtTime(state.sushi?.lastSpurtActive ? 680 : 480, now, 0.2);
        this.padGain.gain.setTargetAtTime(state.paused ? 0.035 : 0.085, now, 0.15);
      } else {
        this.padOscA.type = "sine";
        this.padOscB.type = "sine";
        this.padOscA.frequency.setTargetAtTime(110.0, now, 0.3);
        this.padOscB.frequency.setTargetAtTime(164.81, now, 0.3);
        this.padFilter.frequency.setTargetAtTime(360, now, 0.3);
        this.padGain.gain.setTargetAtTime(0.055, now, 0.2);
      }
    }

    if (master <= 0.005 || state.paused) return;

    // Detect Crimson Saw Shark telegraph transition for tension sting
    const sharkWarningNow =
      state.phase === "dive" &&
      state.dive !== null &&
      state.dive.creatures.some((c) => c.speciesId === "crimson_saw_shark" && c.aiState === "telegraph");
    if (sharkWarningNow && !this.sharkTelegraphActive && sfx > 0.005) {
      this.playSharkWarningSting();
    }
    this.sharkTelegraphActive = sharkWarningNow;

    // Gentle ambient underwater bubble pop flecks
    if (scene === "underwater" && music > 0.01) {
      this.bubbleTimerSec -= safeDt;
      if (this.bubbleTimerSec <= 0) {
        this.bubbleTimerSec = 1.05 + this.nextRand() * 1.4;
        const base = 340 + this.nextRand() * 340;
        this.tone("music", "sine", base, base * 1.9, 0.08, 0.055);
      }
    }

    // Warm lantern-lit izakaya ambient wind-chime / koto pluck motif
    if (scene === "izakaya" && music > 0.01) {
      this.chimeTimerSec -= safeDt;
      if (this.chimeTimerSec <= 0) {
        const spurt = state.sushi?.lastSpurtActive ?? false;
        this.chimeTimerSec = (spurt ? 0.62 : 1.18) + this.nextRand() * (spurt ? 0.42 : 0.9);
        const idx = (this.chimeStep * 2 + Math.floor(this.nextRand() * 2)) % IZAKAYA_PENTATONIC_HZ.length;
        this.chimeStep += 1;
        const note = IZAKAYA_PENTATONIC_HZ[idx]!;
        this.tone("music", "triangle", note, note * 0.997, 0.55, 0.075);
        this.tone("music", "sine", note * 2, note * 1.995, 0.32, 0.028);
      }
    }

    // Rising pitch-tracking Green Tea pour glug cues during pour minigame
    const qte = state.sushi?.activeQte;
    if (qte && qte.kind === "pour_drink" && qte.pouring && sfx > 0.005) {
      this.pourGlugTimerSec -= safeDt;
      if (this.pourGlugTimerSec <= 0) {
        this.pourGlugTimerSec = 0.075;
        const fill = clamp01(qte.fillRatio);
        const pitch = 340 + fill * 640;
        this.noiseBurst("sfx", "bandpass", pitch, pitch * 1.24, 5.2, 0.068, 0.13);
        this.tone("sfx", "sine", pitch * 0.72, pitch * 0.98, 0.055, 0.065);
      }
    } else {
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
    switch (key) {
      case "sfx_harpoon_fire":
        // Elastic band twang + quick aquatic release splash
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
        // Crisp dry rasp simulating sharkskin grating fresh wasabi rhizome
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
        // End-of-night cash-register drawer snap + golden ka-ching fanfare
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
    const release = this.reserveVoice();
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
  }
}
