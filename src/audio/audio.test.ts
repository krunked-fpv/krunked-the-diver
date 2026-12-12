import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_RENDER_SETTINGS, type SimEvent, type SimState } from "../contracts/index.js";
import { AUDIO_MANIFEST } from "../assets/manifest.js";
import { resolveAudioCues, detectGadgetUse, detectPrismAbsorb } from "./cueRouting.js";
import {
  computeDiveDepthMix,
  computeRushEnergy,
  computeStemTargets,
  izakayaTempoBpm,
  selectMusicLayer,
  STEM_IDS,
} from "./musicScore.js";
import { MAX_ACTIVE_VOICES, MAX_MUSIC_VOICES, SynthAudioEngine } from "./synthAudio.js";

// ---------------------------------------------------------------------------
// Minimal SimState fixtures (router/score only read a handful of fields)
// ---------------------------------------------------------------------------

interface DiveOpts {
  depth?: number;
  zone?: string;
  night?: boolean;
  reserve?: { weaponId: string; ammoInMag: number; reloadTicks?: number; cooldownTicks?: number } | null;
  shield?: number;
  harpoonTimer?: number;
  creatures?: unknown[];
  paused?: boolean;
}

function diveState(o: DiveOpts = {}): SimState {
  return {
    phase: "dive",
    paused: o.paused ?? false,
    sushi: null,
    dive: {
      depthMeters: o.depth ?? 10,
      currentZone: o.zone ?? "reef_shallows",
      isNightDive: o.night ?? false,
      worldMaxDepthMeters: 260,
      activeSlot: "harpoon",
      harpoon: { phase: "ready", phaseTimerSec: o.harpoonTimer ?? 0 },
      reserveFirearm: o.reserve
        ? { tier: 1, magCapacity: 3, reserveAmmo: 0, cooldownTicks: 0, reloadTicks: 0, ...o.reserve }
        : null,
      diver: {
        x: 10,
        y: o.depth ?? 10,
        vx: 0,
        vy: 0,
        dashActive: false,
        dodgeBurstTicks: 0,
        shieldCooldownTicks: o.shield ?? 0,
        overweightTier: 0,
      },
      creatures: o.creatures ?? [],
    },
  } as unknown as SimState;
}

function sushiState(opts: { activeQte?: unknown; lastSpurt?: boolean; customers?: unknown[] } = {}): SimState {
  return {
    phase: "sushi_service",
    paused: false,
    dive: null,
    sushi: {
      activeQte: opts.activeQte ?? null,
      lastSpurtActive: opts.lastSpurt ?? false,
      customers: opts.customers ?? [],
      seats: Array.from({ length: 6 }, (_, i) => ({ seatIndex: i, locked: false })),
    },
  } as unknown as SimState;
}

const cue = (key: string, gain?: number): SimEvent => ({ type: "sfx_cue", tick: 1, key, ...(gain !== undefined ? { gain } : {}) });

// ---------------------------------------------------------------------------
// Strict fake Web Audio context: throws on the same invalid automation real browsers reject
// ---------------------------------------------------------------------------

interface Rig {
  readonly ctxRef: { current: FakeCtx | null };
  readonly ended: Array<() => void>;
  readonly counts: { osc: number; bufferStarts: number; convolver: number; delay: number };
  readonly filterTargets: number[];
  endAll(): void;
}

type FakeCtx = { currentTime: number; state: string };

function assertTime(t: unknown): void {
  if (typeof t !== "number" || !Number.isFinite(t) || t < 0) throw new TypeError(`invalid time ${String(t)}`);
}

function installFakeAudio(opts: { rich: boolean }): Rig {
  const ended: Array<() => void> = [];
  const counts = { osc: 0, bufferStarts: 0, convolver: 0, delay: 0 };
  const filterTargets: number[] = [];
  const ctxRef: { current: FakeCtx | null } = { current: null };

  const mkParam = (onTarget?: (v: number) => void) => ({
    value: 0,
    setValueAtTime(v: number, t: number) {
      if (!Number.isFinite(v)) throw new TypeError("non-finite value");
      assertTime(t);
    },
    linearRampToValueAtTime(v: number, t: number) {
      if (!Number.isFinite(v)) throw new TypeError("non-finite value");
      assertTime(t);
    },
    exponentialRampToValueAtTime(v: number, t: number) {
      if (!(v > 0) || !Number.isFinite(v)) throw new RangeError(`exponential ramp to non-positive ${v}`);
      assertTime(t);
    },
    setTargetAtTime(v: number, t: number, tau: number) {
      if (!Number.isFinite(v)) throw new TypeError("non-finite target");
      assertTime(t);
      if (!(tau > 0)) throw new RangeError("tau must be > 0");
      onTarget?.(v);
    },
  });
  const node = () => ({ connect: () => {}, disconnect: () => {} });
  const source = (isBuffer: boolean) => {
    const n = {
      ...node(),
      buffer: null as unknown,
      loop: false,
      type: "sine",
      frequency: mkParam(),
      detune: opts.rich ? mkParam() : undefined,
      onended: null as null | (() => void),
      started: false,
      start(t?: number, offset?: number) {
        if (t !== undefined) assertTime(t);
        if (offset !== undefined) assertTime(offset);
        if (n.started) throw new Error("start() called twice");
        n.started = true;
        if (isBuffer) counts.bufferStarts += 1;
        // Non-looping one-shot buffers end on their own
        if (isBuffer && !n.loop && n.onended && !n.queued) {
          n.queued = true;
          ended.push(n.onended);
        }
      },
      stop(t?: number) {
        if (t !== undefined) assertTime(t);
        if (n.onended && !n.queued) {
          n.queued = true;
          ended.push(n.onended);
        }
      },
      queued: false,
    };
    return n;
  };

  class FakeAudioContext {
    state = "running";
    currentTime = 0;
    sampleRate = 8000;
    destination = node();
    constructor() {
      ctxRef.current = this;
    }
    resume = () => Promise.resolve();
    suspend = () => Promise.resolve();
    close = () => Promise.resolve();
    createDynamicsCompressor = () => ({
      ...node(),
      threshold: mkParam(),
      knee: mkParam(),
      ratio: mkParam(),
      attack: mkParam(),
      release: mkParam(),
    });
    createGain = () => ({ ...node(), gain: mkParam() });
    createBiquadFilter = () => ({
      ...node(),
      type: "lowpass",
      frequency: mkParam((v) => filterTargets.push(v)),
      Q: mkParam(),
    });
    createBuffer = (ch: number, len: number) => {
      const data = Array.from({ length: ch }, () => new Float32Array(len));
      return { length: len, numberOfChannels: ch, getChannelData: (i: number) => data[i]! };
    };
    createOscillator = () => {
      counts.osc += 1;
      return source(false);
    };
    createBufferSource = () => source(true);
    declare createConvolver?: () => unknown;
    declare createDelay?: () => unknown;
    declare createStereoPanner?: () => unknown;
  }
  if (opts.rich) {
    FakeAudioContext.prototype.createConvolver = function () {
      counts.convolver += 1;
      return { ...node(), buffer: null };
    };
    FakeAudioContext.prototype.createDelay = function () {
      counts.delay += 1;
      return { ...node(), delayTime: mkParam() };
    };
    FakeAudioContext.prototype.createStereoPanner = function () {
      return { ...node(), pan: mkParam() };
    };
  }
  (globalThis as { window?: unknown }).window = { AudioContext: FakeAudioContext };
  return {
    ctxRef,
    ended,
    counts,
    filterTargets,
    endAll() {
      while (ended.length > 0) ended.shift()!();
    },
  };
}

let prevWindow: unknown;
beforeEach(() => {
  prevWindow = (globalThis as { window?: unknown }).window;
});
afterEach(() => {
  if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = prevWindow;
});

// ---------------------------------------------------------------------------

describe("musicScore depth-adaptive stem mix", () => {
  it("crossfades Shallows → Medium → Depths with equal power and keeps legacy layer ids", () => {
    const at = (d: number) => computeDiveDepthMix(d, false);
    expect(at(10)).toMatchObject({ shallows: 1, medium: 0, abyss: 0 });
    expect(at(90)).toMatchObject({ shallows: 0, medium: 1, abyss: 0 });
    expect(at(220)).toMatchObject({ shallows: 0, medium: 0, abyss: 1 });
    expect(at(50).shallows).toBeCloseTo(Math.SQRT1_2, 5);
    expect(at(50).medium).toBeCloseTo(Math.SQRT1_2, 5);
    expect(at(130).medium).toBeCloseTo(Math.SQRT1_2, 5);
    expect(at(130).abyss).toBeCloseTo(Math.SQRT1_2, 5);
    for (let d = 0; d <= 260; d += 5) {
      const m = at(d);
      expect(m.shallows ** 2 + m.medium ** 2 + m.abyss ** 2).toBeCloseTo(1, 5);
    }
    expect(at(260).abyssIntensity).toBe(1);
    expect(at(100).abyssIntensity).toBe(0);
    expect(computeDiveDepthMix(40, true).night).toBeGreaterThan(0);
    expect(computeDiveDepthMix(Number.NaN, false).shallows).toBe(1);

    expect(selectMusicLayer(diveState({ depth: 12 }))).toBe("shallows");
    expect(selectMusicLayer(diveState({ depth: 34 }))).toBe("depths");
  });

  it("engages the boss layer over a faint depth underlay and maps phases to stems", () => {
    const boss = computeStemTargets(diveState({ depth: 90 }), "boss");
    expect(boss.boss).toBe(1);
    expect(boss.medium).toBeGreaterThan(0);
    expect(boss.medium).toBeLessThan(0.25);
    expect(computeStemTargets(sushiState(), "izakaya")).toMatchObject({ izakaya: 1, boss: 0, surface: 0 });
    expect(computeStemTargets(diveState(), "surface").surface).toBe(1);
    expect(Object.values(computeStemTargets(diveState(), "none")).every((v) => v === 0)).toBe(true);
    expect(STEM_IDS).toHaveLength(7);
  });

  it("raises izakaya energy & tempo with the dinner rush", () => {
    const quiet = computeRushEnergy(sushiState(), 0);
    const busy = computeRushEnergy(
      sushiState({
        customers: Array.from({ length: 5 }, () => ({ state: "waiting_food" })),
        lastSpurt: true,
      }),
      1,
    );
    expect(quiet).toBe(0);
    expect(busy).toBeGreaterThan(0.8);
    expect(izakayaTempoBpm(false, false, 1)).toBeLessThan(izakayaTempoBpm(true, false, 0));
    expect(izakayaTempoBpm(true, false, 0)).toBeLessThan(izakayaTempoBpm(true, false, 1));
    expect(izakayaTempoBpm(true, true, 0)).toBeGreaterThan(izakayaTempoBpm(true, false, 1));
  });
});

describe("cueRouting context-specific SFX resolution", () => {
  it("routes every canonical sfx manifest key to a dedicated voice and preserves the override key", () => {
    const sfxKeys = AUDIO_MANIFEST.map((e) => e.key).filter((k) => k.startsWith("sfx_") && k !== "sfx_pour_stream");
    expect(sfxKeys.length).toBeGreaterThan(30);
    for (const key of sfxKeys) {
      const routed = resolveAudioCues([cue(key)]);
      expect(routed, key).toHaveLength(1);
      expect(routed[0]!.manifestKey).toBe(key);
      expect(routed[0]!.cue, key).not.toBe("generic");
    }
    expect(resolveAudioCues([cue("sfx_unknown_future")])[0]!.cue).toBe("generic");
  });

  it("distinguishes weapon classes and capture star tiers", () => {
    const fire = (weaponId: string) =>
      resolveAudioCues([{ type: "firearm_fired", tick: 1, weaponId, remainingMag: 3 }, cue("sfx_firearm_shot")])[0]!.cue;
    expect(fire("coral_carbine")).toBe("coral_carbine");
    expect(fire("reef_dart_rifle")).toBe("dart_rifle");
    expect(resolveAudioCues([cue("sfx_tranq_shot")])[0]!.cue).toBe("tranq_dart");
    expect(resolveAudioCues([cue("sfx_net_shot")])[0]!.cue).toBe("net_gun");
    expect(resolveAudioCues([cue("sfx_sniper_shot")])[0]!.cue).toBe("sniper_crack");

    const capture = (star: 1 | 2 | 3) =>
      resolveAudioCues(
        [
          { type: "creature_captured", tick: 1, creatureId: 1, speciesId: "x", starRank: star, weightKg: 1 },
          cue("sfx_catch_confirm"),
        ],
        diveState(),
        diveState(),
      )[0]!.cue;
    expect(capture(1)).toBe("catch_1");
    expect(capture(2)).toBe("catch_2");
    expect(capture(3)).toBe("catch_3");
    expect(resolveAudioCues([cue("sfx_catch_confirm", 0.8)], diveState(), diveState())[0]!.cue).toBe("net_capture");
  });

  it("detects gadgets, Prism Carapace, and harpoon charge from state diffs", () => {
    const before = (id: string) => diveState({ reserve: { weaponId: id, ammoInMag: 2 } });
    const after = (id: string) => diveState({ reserve: { weaponId: id, ammoInMag: 1, reloadTicks: 40 } });
    expect(detectGadgetUse(before("uv_flare"), after("uv_flare"))).toBe("uv_flare");
    expect(detectGadgetUse(before("dive_scooter"), after("dive_scooter"))).toBeNull();
    expect(detectGadgetUse(before("uv_flare"), before("uv_flare"))).toBeNull();

    expect(resolveAudioCues([cue("sfx_rank_up", 0.85)], after("uv_flare"), before("uv_flare"))[0]!.cue).toBe("uv_flare");
    expect(resolveAudioCues([cue("sfx_rank_up")], diveState(), diveState())[0]!.cue).toBe("boss_trophy");
    expect(resolveAudioCues([cue("sfx_ui_confirm", 0.9)], after("sonar_ping"), before("sonar_ping"))[0]!.cue).toBe(
      "sonar_ping",
    );
    expect(resolveAudioCues([cue("sfx_o2_refill", 0.95)], after("o2_booster"), before("o2_booster"))[0]!.cue).toBe(
      "o2_booster",
    );
    expect(resolveAudioCues([cue("sfx_o2_refill")], diveState(), diveState())[0]!.cue).toBe("o2_refill");

    const shieldPrev = diveState({ shield: 0 });
    const shieldNext = diveState({ shield: 300 });
    expect(detectPrismAbsorb(shieldPrev, shieldNext)).toBe(true);
    expect(resolveAudioCues([cue("sfx_harpoon_deflect", 0.95)], shieldNext, shieldPrev)[0]!.cue).toBe("prism_deflect");
    expect(resolveAudioCues([cue("sfx_harpoon_deflect")], diveState(), diveState())[0]!.cue).toBe("harpoon_deflect");

    const charged = resolveAudioCues([cue("sfx_harpoon_fire")], diveState(), diveState({ harpoonTimer: 10 }))[0]!;
    expect(charged.cue).toBe("harpoon_fire");
    expect(charged.param).toBe(1);
  });

  it("resolves izakaya drinks, wasabi strokes, fanfares, and semantic accents", () => {
    const beer = resolveAudioCues([
      { type: "drink_poured", tick: 1, customerId: 1, drink: "draft_beer", grade: "perfect", gold: 5 },
      cue("sfx_pour_perfect"),
    ]);
    expect(beer[0]!.cue).toBe("pour_perfect_beer");
    const tea = resolveAudioCues([
      { type: "drink_poured", tick: 1, customerId: 1, drink: "green_tea", grade: "perfect", gold: 5 },
      cue("sfx_pour_perfect"),
    ]);
    expect(tea[0]!.cue).toBe("pour_perfect_tea");

    const grate = (expectedDir: 1 | -1, rhythmStreak: number) =>
      resolveAudioCues(
        [cue("sfx_wasabi_grate")],
        sushiState({ activeQte: { kind: "grate_wasabi", expectedDir, rhythmStreak } }),
      )[0]!;
    expect(Math.sign(grate(1, 0).param)).toBe(-1);
    expect(Math.sign(grate(-1, 0).param)).toBe(1);
    expect(Math.abs(grate(-1, 4).param)).toBe(5);

    expect(resolveAudioCues([cue("sfx_rank_up")], sushiState(), sushiState())[0]!.cue).toBe("rank_fanfare");
    expect(
      resolveAudioCues(
        [{ type: "recipe_updated", tick: 1, recipeId: "r", newLevel: 1, researched: true }, cue("sfx_rank_up")],
        sushiState(),
        sushiState(),
      )[0]!.cue,
    ).toBe("recipe_fanfare");
    expect(
      resolveAudioCues([{ type: "service_last_spurt", tick: 1, remainingSec: 12 }, cue("sfx_service_gong")])[0]!.cue,
    ).toBe("last_spurt_gong");

    const entered = resolveAudioCues([{ type: "customer_entered", tick: 1, customerId: 3, seatIndex: 0, tierLevel: 1 }]);
    expect(entered).toEqual([{ manifestKey: null, cue: "customer_enter", gain: 0.5, param: 1 }]);

    const zone = resolveAudioCues(
      [{ type: "zone_changed", tick: 1, zone: "twilight_kelp", depthMeters: 50 }, cue("sfx_ui_move", 0.65)],
      diveState({ depth: 50, zone: "twilight_kelp" }),
      diveState({ depth: 49, zone: "reef_shallows" }),
    );
    expect(zone[0]!.cue).toBe("zone_shift_down");
  });
});

describe("SynthAudioEngine procedural OST & SFX", () => {
  it("stays a silent no-op without Web Audio", () => {
    delete (globalThis as { window?: unknown }).window;
    const audio = new SynthAudioEngine();
    audio.unlock();
    expect(audio.isUnlocked()).toBe(false);
    audio.playEvents([cue("sfx_harpoon_fire")], DEFAULT_RENDER_SETTINGS);
    audio.updateAmbience(diveState(), DEFAULT_RENDER_SETTINGS, 0.016);
    expect(audio.getCurrentMusicLayer()).toBe("shallows");
    expect(audio.getActiveVoiceCount()).toBe(0);
  });

  it("builds reverb/echo sends, plays every cue with valid click-free automation, and releases all voices", () => {
    const rig = installFakeAudio({ rich: true });
    const audio = new SynthAudioEngine();
    audio.unlock();
    expect(audio.isUnlocked()).toBe(true);
    expect(rig.counts.convolver).toBe(1);
    expect(rig.counts.delay).toBe(1);
    const ctx = rig.ctxRef.current!;

    const keys = AUDIO_MANIFEST.map((e) => e.key).filter((k) => k.startsWith("sfx_"));
    for (const key of keys) {
      ctx.currentTime += 1;
      audio.playEvents([cue(key)], DEFAULT_RENDER_SETTINGS, diveState(), diveState());
      expect(audio.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);
      rig.endAll();
    }
    // Context-only variants and semantic accents
    const variants: Array<[SimEvent[], SimState | undefined, SimState | undefined]> = [
      [[cue("sfx_rank_up")], diveState({ reserve: { weaponId: "uv_flare", ammoInMag: 1 } }), diveState({ reserve: { weaponId: "uv_flare", ammoInMag: 2 } })],
      [[cue("sfx_ui_confirm")], diveState({ reserve: { weaponId: "sonar_ping", ammoInMag: 1 } }), diveState({ reserve: { weaponId: "sonar_ping", ammoInMag: 2 } })],
      [[cue("sfx_harpoon_deflect")], diveState({ shield: 300 }), diveState({ shield: 0 })],
      [[{ type: "creature_captured", tick: 1, creatureId: 1, speciesId: "x", starRank: 3, weightKg: 1 }, cue("sfx_catch_confirm")], diveState(), diveState()],
      [[{ type: "firearm_fired", tick: 1, weaponId: "coral_carbine", remainingMag: 1 }, cue("sfx_firearm_shot")], diveState(), diveState()],
      [[{ type: "customer_entered", tick: 1, customerId: 1, seatIndex: 0, tierLevel: 2 }], sushiState(), sushiState()],
      [[cue("sfx_rank_up")], sushiState(), sushiState()],
    ];
    for (const [events, next, prev] of variants) {
      ctx.currentTime += 1;
      audio.playEvents(events, DEFAULT_RENDER_SETTINGS, next, prev);
      rig.endAll();
    }
    expect(rig.counts.osc).toBeGreaterThan(100);
    expect(audio.getActiveVoiceCount()).toBe(0);
    audio.dispose();
  });

  it("enforces per-cue micro-cooldowns and hard polyphony caps under spam", () => {
    const rig = installFakeAudio({ rich: false });
    const audio = new SynthAudioEngine();
    audio.unlock();
    const ctx = rig.ctxRef.current!;
    ctx.currentTime = 5;
    audio.playEvents([cue("sfx_harpoon_hit")], DEFAULT_RENDER_SETTINGS);
    const afterFirst = rig.counts.osc;
    audio.playEvents([cue("sfx_harpoon_hit")], DEFAULT_RENDER_SETTINGS);
    expect(rig.counts.osc).toBe(afterFirst);
    ctx.currentTime += 0.2;
    audio.playEvents([cue("sfx_harpoon_hit")], DEFAULT_RENDER_SETTINGS);
    expect(rig.counts.osc).toBeGreaterThan(afterFirst);

    const flood = AUDIO_MANIFEST.map((e) => e.key)
      .filter((k) => k.startsWith("sfx_"))
      .map((k) => cue(k));
    for (let i = 0; i < 6; i++) {
      ctx.currentTime += 1;
      audio.playEvents(flood, DEFAULT_RENDER_SETTINGS);
      expect(audio.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);
    }
    expect(audio.getActiveVoiceCount()).toBe(MAX_ACTIVE_VOICES);
    rig.endAll();
    expect(audio.getActiveVoiceCount()).toBe(0);
    audio.dispose();
  });

  it("lets Custom Pack buffers override routed variants by canonical manifest key", () => {
    const rig = installFakeAudio({ rich: true });
    const audio = new SynthAudioEngine();
    audio.unlock();
    const buf = { tag: "custom_shot" } as unknown as AudioBuffer;
    audio.setCustomAudioBuffers(new Map([["sfx_firearm_shot", buf], ["sfx_rank_up", buf]]));
    const oscBefore = rig.counts.osc;
    const startsBefore = rig.counts.bufferStarts;
    audio.playEvents(
      [{ type: "firearm_fired", tick: 1, weaponId: "coral_carbine", remainingMag: 1 }, cue("sfx_firearm_shot")],
      DEFAULT_RENDER_SETTINGS,
      diveState(),
      diveState(),
    );
    audio.playEvents(
      [cue("sfx_rank_up")],
      DEFAULT_RENDER_SETTINGS,
      diveState({ reserve: { weaponId: "uv_flare", ammoInMag: 1 } }),
      diveState({ reserve: { weaponId: "uv_flare", ammoInMag: 2 } }),
    );
    expect(rig.counts.osc).toBe(oscBefore);
    expect(rig.counts.bufferStarts).toBe(startsBefore + 2);
    expect(audio.getActiveVoiceCount()).toBe(2);
    rig.endAll();
    expect(audio.getActiveVoiceCount()).toBe(0);
    audio.dispose();
  });

  it("schedules depth stems ahead on the audio clock, crossfades, muffles on pause, and respects voice caps", () => {
    const rig = installFakeAudio({ rich: true });
    const audio = new SynthAudioEngine();
    audio.unlock();
    const ctx = rig.ctxRef.current!;
    const oscBase = rig.counts.osc;

    // 6 s descending from the Shallows into the Medium depth band
    for (let f = 0; f < 360; f++) {
      ctx.currentTime += 1 / 60;
      audio.updateAmbience(diveState({ depth: 20 + f * 0.25 }), DEFAULT_RENDER_SETTINGS, 1 / 60);
      expect(audio.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_MUSIC_VOICES);
      if (f % 20 === 0) rig.endAll();
    }
    expect(rig.counts.osc).toBeGreaterThan(oscBase + 10);
    expect(rig.counts.bufferStarts).toBeGreaterThan(0); // ambient pink-noise bed started lazily
    const levels = audio.getStemLevels();
    expect(levels.medium).toBeGreaterThan(0.5);
    expect(levels.shallows).toBeLessThan(levels.medium);
    expect(levels.izakaya).toBe(0);

    // Pause engages the master low-pass muffle, unpause opens it again
    rig.filterTargets.length = 0;
    ctx.currentTime += 0.1;
    audio.updateAmbience(diveState({ depth: 110, paused: true }), DEFAULT_RENDER_SETTINGS, 1 / 60);
    expect(rig.filterTargets).toContain(650);
    ctx.currentTime += 0.1;
    audio.updateAmbience(diveState({ depth: 110 }), DEFAULT_RENDER_SETTINGS, 1 / 60);
    expect(rig.filterTargets).toContain(19000);

    // Boss encounter takes over the mix
    const boss = diveState({
      depth: 110,
      creatures: [
        { id: 9, speciesId: "boss_x", behavior: "boss", aiState: "telegraph", aggroTargetActive: true, hp: 10, maxHp: 10, x: 10, y: 110 },
      ],
    });
    for (let f = 0; f < 240; f++) {
      ctx.currentTime += 1 / 60;
      audio.updateAmbience(boss, DEFAULT_RENDER_SETTINGS, 1 / 60);
      if (f % 10 === 0) rig.endAll();
    }
    expect(audio.getCurrentMusicLayer()).toBe("boss");
    expect(audio.getStemLevels().boss).toBeGreaterThan(0.9);
    expect(audio.getStemLevels().medium).toBeLessThan(0.3);

    // Muting music silences the score without throwing
    for (let f = 0; f < 360; f++) {
      ctx.currentTime += 1 / 60;
      audio.updateAmbience(diveState({ depth: 110 }), { ...DEFAULT_RENDER_SETTINGS, musicVolume: 0 }, 1 / 60);
    }
    expect(Math.max(...Object.values(audio.getStemLevels()))).toBeLessThan(0.05);
    rig.endAll();
    audio.dispose();
  });

  it("grooves through a busy izakaya service with pour loops and tip combos", () => {
    const rig = installFakeAudio({ rich: false });
    const audio = new SynthAudioEngine();
    audio.unlock();
    const ctx = rig.ctxRef.current!;
    const busy = sushiState({
      customers: Array.from({ length: 5 }, () => ({ state: "waiting_food" })),
      activeQte: { kind: "pour_drink", drink: "draft_beer", fillRatio: 0.5, foamRatio: 0.3, pouring: true },
    });
    for (let f = 0; f < 300; f++) {
      ctx.currentTime += 1 / 60;
      audio.updateAmbience(busy, DEFAULT_RENDER_SETTINGS, 1 / 60);
      if (f % 15 === 0) {
        audio.playEvents(
          [
            { type: "dish_served", tick: f, customerId: 1, recipeId: "r", gold: 10, tipGold: 2, liked: true },
            cue("sfx_dish_serve", 0.85),
            cue("sfx_coin_tip", 0.78),
          ],
          DEFAULT_RENDER_SETTINGS,
          busy,
          busy,
        );
        rig.endAll();
      }
      expect(audio.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);
    }
    expect(audio.getCurrentMusicLayer()).toBe("izakaya");
    expect(audio.getStemLevels().izakaya).toBeGreaterThan(0.9);
    expect(audio.getRushEnergy()).toBeGreaterThan(0.5);
    rig.endAll();
    audio.dispose();
    expect(audio.getActiveVoiceCount()).toBe(0);
  });
});
