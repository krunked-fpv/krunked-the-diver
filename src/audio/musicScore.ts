/**
 * Pure, DOM-free music score data and stem-mix math for the procedural OST.
 *
 * Nothing here touches Web Audio: every function is a deterministic mapping from
 * an immutable `SimState` snapshot to layer ids, stem weights, and harmony tables
 * so the crossfade logic stays unit-testable without an AudioContext.
 *
 * Harmony plan (all original):
 *   surface  — G major coastal (Gmaj7 / Em7 / Cmaj7 / D6), marimba + kalimba plucks, upright bass pulse
 *   shallows — D major (Dmaj9 / Bm9 / Gmaj9 / A6/9), rhodes comping + bell arpeggios
 *   medium   — B minor pentatonic (Bm9 / Gmaj7 / Em9 / F#m7), sub-bass pad, whale calls, sonar chimes
 *   abyss    — B phrygian tension (Bm(add9) / Cmaj7#11 / Bm / Em/B), taut low ostinato, sonar pings
 *   night    — high B-minor-pentatonic shimmer layered over any dive stem during Night Dives
 *   boss     — E minor drive (Em / C / D / B7) with kick/hat pulse, low-pass brass stabs, tension swells
 *   izakaya  — D major pentatonic (Em7 / A7 / Dmaj7 / Bm7) shamisen + koto, walking bass, woodblock/shaker
 *
 * The shallows/medium/abyss stems share key signature and tempo so the depth
 * crossfade stays consonant and beat-aligned.
 */
import type { SimState } from "../contracts/index.js";
import { MEDIUM_MAX_DEPTH_METERS, SHALLOWS_MAX_DEPTH_METERS } from "../data/biomes.js";

export type MusicLayerId = "none" | "surface" | "shallows" | "depths" | "boss" | "izakaya";

export type StemId = "surface" | "shallows" | "medium" | "abyss" | "night" | "boss" | "izakaya";

export const STEM_IDS: readonly StemId[] = Object.freeze([
  "surface",
  "shallows",
  "medium",
  "abyss",
  "night",
  "boss",
  "izakaya",
]);

export type StemMix = Readonly<Record<StemId, number>>;

/** Coarse layer threshold (custom-pack track selection + legacy layer API). */
export const DEPTHS_THRESHOLD_METERS = 28 as const;

/** Procedural depth crossfade windows (meters), centered on the biome boundaries. */
export const SHALLOWS_TO_MEDIUM_FADE = [SHALLOWS_MAX_DEPTH_METERS - 10, SHALLOWS_MAX_DEPTH_METERS + 10] as const;
export const MEDIUM_TO_ABYSS_FADE = [MEDIUM_MAX_DEPTH_METERS - 10, MEDIUM_MAX_DEPTH_METERS + 10] as const;

/** Boss underlay: how much of the depth score stays audible beneath the boss layer. */
export const BOSS_DIVE_UNDERLAY = 0.18 as const;

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** MIDI note number to Hz (A4 = 69 = 440 Hz). */
export function mtof(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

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

export function selectAmbientTrackKey(layer: MusicLayerId): string | null {
  if (layer === "surface") return "amb_surface_waves";
  if (layer === "shallows" || layer === "depths" || layer === "boss") return "amb_underwater_hum";
  if (layer === "izakaya") return "amb_sushi_chatter";
  return null;
}

/** Normalized 0..1 position of `v` across [start, end]. */
function progress(v: number, start: number, end: number): number {
  return clamp01((v - start) / Math.max(1e-6, end - start));
}

export interface DiveDepthMix {
  readonly shallows: number;
  readonly medium: number;
  readonly abyss: number;
  readonly night: number;
  /** 0..1 tension intensity below the abyss crossfade (drives ostinato density). */
  readonly abyssIntensity: number;
}

/** Continuous equal-power depth crossfade: Shallows (0–50m) → Medium (50–130m) → Depths (130m+). */
export function computeDiveDepthMix(depthMeters: number, isNightDive: boolean, worldMaxDepthMeters = 260): DiveDepthMix {
  const d = Number.isFinite(depthMeters) ? Math.max(0, depthMeters) : 0;
  const [s0, s1] = SHALLOWS_TO_MEDIUM_FADE;
  const [a0, a1] = MEDIUM_TO_ABYSS_FADE;
  const half = Math.PI * 0.5;
  const t = progress(d, s0, s1);
  const u = progress(d, a0, a1);
  const snap = (w: number): number => (w < 1e-4 ? 0 : w > 1 - 1e-4 ? 1 : w);
  return {
    shallows: snap(Math.cos(t * half)),
    medium: snap(Math.sin(t * half) * Math.cos(u * half)),
    abyss: snap(Math.sin(u * half)),
    night: isNightDive ? 0.85 : 0,
    abyssIntensity: progress(d, a0, Math.max(a1, worldMaxDepthMeters)),
  };
}

const ZERO_MIX: StemMix = Object.freeze({
  surface: 0,
  shallows: 0,
  medium: 0,
  abyss: 0,
  night: 0,
  boss: 0,
  izakaya: 0,
});

/** Target stem weights (0..1) for the procedural score given the current layer. */
export function computeStemTargets(state: SimState, layer: MusicLayerId): StemMix {
  if (layer === "none") return ZERO_MIX;
  if (layer === "surface") return { ...ZERO_MIX, surface: 1 };
  if (layer === "izakaya") return { ...ZERO_MIX, izakaya: 1 };
  const dive = state.dive;
  const mix = dive
    ? computeDiveDepthMix(dive.depthMeters, dive.isNightDive, dive.worldMaxDepthMeters)
    : computeDiveDepthMix(0, false);
  const scale = layer === "boss" ? BOSS_DIVE_UNDERLAY : 1;
  return {
    surface: 0,
    shallows: mix.shallows * scale,
    medium: mix.medium * scale,
    abyss: mix.abyss * scale,
    night: mix.night * (layer === "boss" ? 0.3 : 1),
    boss: layer === "boss" ? 1 : 0,
    izakaya: 0,
  };
}

/** Highest-weight stem (drives the shared pad chord); `null` when silent. */
export function dominantStem(mix: StemMix): StemId | null {
  let best: StemId | null = null;
  let bestW = 0.02;
  for (const id of STEM_IDS) {
    if (id === "night") continue;
    const w = mix[id];
    if (w > bestW) {
      bestW = w;
      best = id;
    }
  }
  return best;
}

export interface StemScore {
  readonly bpm: number;
  /** Sequencer steps per beat (2 = eighth notes, 4 = sixteenth notes). */
  readonly stepsPerBeat: number;
  readonly stepsPerBar: number;
  /** Bar-by-bar chord voicings in MIDI (root first). */
  readonly chords: readonly (readonly number[])[];
  /** Melodic pool in MIDI, ascending. */
  readonly scale: readonly number[];
  /** Pad cutoff center (Hz). */
  readonly padCutoffHz: number;
  /** Persistent chord-pad contribution (0..1). */
  readonly padLevel: number;
  /** Persistent sub-bass contribution (0..1). */
  readonly subLevel: number;
  /** Stem lowpass "aquatic" cutoff (Hz). */
  readonly stemCutoffHz: number;
  /** Reverb / echo send levels for the whole stem. */
  readonly wet: number;
  readonly echo: number;
}

/** Shared dive tempo keeps shallows/medium/abyss/night beat-aligned during depth crossfades. */
export const DIVE_BPM = 80 as const;

export const STEM_SCORES: Readonly<Record<StemId, StemScore>> = Object.freeze({
  surface: {
    bpm: 96,
    stepsPerBeat: 2,
    stepsPerBar: 8,
    chords: [
      [43, 47, 50, 54], // Gmaj7
      [40, 43, 47, 50], // Em7
      [36, 40, 43, 47], // Cmaj7
      [38, 42, 45, 47], // D6
    ],
    scale: [67, 69, 71, 74, 76, 79, 81, 83, 86], // G major pentatonic
    padCutoffHz: 760,
    padLevel: 0.42,
    subLevel: 0.15,
    stemCutoffHz: 5200,
    wet: 0.28,
    echo: 0.12,
  },
  shallows: {
    bpm: DIVE_BPM,
    stepsPerBeat: 2,
    stepsPerBar: 8,
    chords: [
      [50, 54, 57, 61, 64], // Dmaj9
      [47, 50, 54, 57, 61], // Bm9
      [43, 47, 50, 54, 57], // Gmaj9
      [45, 49, 52, 54, 59], // A6/9
    ],
    scale: [74, 76, 78, 81, 83, 86, 88, 90], // D major pentatonic (bells)
    padCutoffHz: 1150,
    padLevel: 0.8,
    subLevel: 0.22,
    stemCutoffHz: 3600,
    wet: 0.42,
    echo: 0.3,
  },
  medium: {
    bpm: DIVE_BPM,
    stepsPerBeat: 2,
    stepsPerBar: 8,
    chords: [
      [47, 50, 54, 57, 61], // Bm9
      [43, 47, 50, 54], // Gmaj7
      [40, 43, 47, 50, 54], // Em9
      [42, 45, 49, 52], // F#m7
    ],
    scale: [59, 62, 64, 66, 69, 71, 74, 76], // B minor pentatonic
    padCutoffHz: 620,
    padLevel: 0.85,
    subLevel: 0.8,
    stemCutoffHz: 2200,
    wet: 0.55,
    echo: 0.34,
  },
  abyss: {
    bpm: DIVE_BPM,
    stepsPerBeat: 2,
    stepsPerBar: 8,
    chords: [
      [35, 47, 54, 61], // Bm(add9)
      [36, 52, 55, 59, 66], // Cmaj7#11 (phrygian bII)
      [35, 47, 50, 54], // Bm
      [35, 47, 52, 55], // Em/B
    ],
    scale: [71, 72, 74, 78, 83, 84], // B phrygian glints
    padCutoffHz: 420,
    padLevel: 0.9,
    subLevel: 1,
    stemCutoffHz: 1500,
    wet: 0.6,
    echo: 0.4,
  },
  night: {
    bpm: DIVE_BPM,
    stepsPerBeat: 2,
    stepsPerBar: 8,
    chords: [[47, 54, 59]],
    scale: [83, 86, 88, 90, 93, 95, 98], // high B minor pentatonic shimmer
    padCutoffHz: 900,
    padLevel: 0,
    subLevel: 0,
    stemCutoffHz: 7000,
    wet: 0.7,
    echo: 0.5,
  },
  boss: {
    bpm: 132,
    stepsPerBeat: 4,
    stepsPerBar: 16,
    chords: [
      [40, 47, 52, 55], // Em
      [36, 48, 52, 55], // C
      [38, 50, 54, 57], // D
      [35, 47, 51, 54, 57], // B7
    ],
    scale: [64, 66, 67, 71, 72, 74, 76],
    padCutoffHz: 980,
    padLevel: 0.5,
    subLevel: 0.7,
    stemCutoffHz: 6500,
    wet: 0.18,
    echo: 0.08,
  },
  izakaya: {
    bpm: 108,
    stepsPerBeat: 2,
    stepsPerBar: 8,
    chords: [
      [40, 47, 50, 55], // Em7
      [45, 49, 52, 55], // A7
      [38, 50, 54, 57, 61], // Dmaj7
      [47, 50, 54, 57], // Bm7
    ],
    scale: [62, 64, 66, 69, 71, 74, 76, 78, 81], // D major pentatonic (shamisen)
    padCutoffHz: 820,
    padLevel: 0.24,
    subLevel: 0.18,
    stemCutoffHz: 7200,
    wet: 0.22,
    echo: 0.1,
  },
});

/** Izakaya walking-bass roots per bar (E2, A2, D2, B2). */
export const IZAKAYA_BASS_ROOTS: readonly number[] = Object.freeze([40, 45, 38, 47]);

/** Two-bar shamisen phrases as scale-degree indices (-1 = rest), cycled A B A C. */
export const IZAKAYA_PHRASES: readonly (readonly number[])[] = Object.freeze([
  [4, -1, 3, 4, 6, -1, 5, 3, 2, -1, 1, 2, 3, -1, -1, -1],
  [5, 6, 7, 6, 5, -1, 3, -1, 4, 3, 2, 0, 1, -1, -1, -1],
  [4, -1, 3, 4, 6, -1, 5, 3, 2, -1, 1, 2, 3, -1, 4, -1],
  [7, -1, 8, 7, 5, 4, 5, -1, 3, 4, 2, 1, 0, -1, -1, -1],
]);

/** Boss bass riff (semitones above bar root, per eighth note). */
export const BOSS_BASS_RIFF: readonly number[] = Object.freeze([0, 0, 12, 0, 10, 0, 7, 5]);

/** Surface marimba arpeggio (indices into the chord-extended tone pool). */
export const SURFACE_ARP: readonly number[] = Object.freeze([0, 2, 1, 3, 2, 4, 3, 5]);

/** Shallows bell arpeggio contour (scale indices, -1 = rest). */
export const SHALLOWS_BELL_ARP: readonly number[] = Object.freeze([0, 2, 4, -1, 5, 3, 6, 4]);

/** Seconds per sequencer step for a stem at an optional tempo override. */
export function stepDurationSec(score: StemScore, bpmOverride?: number): number {
  const bpm = bpmOverride && Number.isFinite(bpmOverride) && bpmOverride > 20 ? bpmOverride : score.bpm;
  return 60 / bpm / score.stepsPerBeat;
}

/** Izakaya tempo from service phase, last-spurt flag, and 0..1 dinner-rush energy. */
export function izakayaTempoBpm(serviceOpen: boolean, lastSpurt: boolean, energy: number): number {
  if (!serviceOpen) return 88;
  if (lastSpurt) return 124;
  return 106 + clamp01(energy) * 10;
}

/** 0..1 dinner-rush energy from occupancy, waiting guests, and recent serve streak. */
export function computeRushEnergy(state: SimState, recentServePulse: number): number {
  const sushi = state.sushi;
  if (!sushi || state.phase !== "sushi_service") return 0;
  let waiting = 0;
  let seated = 0;
  for (const c of sushi.customers) {
    if (c.state === "leaving_happy" || c.state === "leaving_angry" || c.state === "entering") continue;
    seated += 1;
    if (c.state === "waiting_drink" || c.state === "waiting_food" || c.state === "ordering") waiting += 1;
  }
  const openSeats = Math.max(1, sushi.seats.filter((s) => !s.locked).length);
  const occupancy = clamp01(seated / openSeats);
  const pressure = clamp01(waiting / 4);
  const streak = clamp01(recentServePulse);
  return clamp01(occupancy * 0.35 + pressure * 0.3 + streak * 0.35 + (sushi.lastSpurtActive ? 0.25 : 0));
}
