import { describe, expect, it } from "vitest";
import { ASSET_KEY_SET } from "../assets/manifest.js";
import {
  ALL_SPECIES,
  BLUE_HOLE_MAX_DEPTH_METERS,
  BOSS_SPECIES,
  DEPTHS_SPECIES,
  DEPTH_ZONE_BANDS,
  HEADLAMP_ACTIVATION_DEPTH_METERS,
  MEDIUM_DEPTH_SPECIES,
  NIGHT_REEF_SPECIES,
  SHALLOWS_SPECIES,
  SUIT_DEPTH_GATES,
  TUNING,
  computeHeadlampState,
  deriveDiveStats,
  evaluateDepthPressure,
  getDepthZoneIdForMeters,
  isHeadlampActiveAtDepth,
} from "../data/index.js";
import type { DiveCreature, InputFrame, SimEvent, SimState } from "../contracts/index.js";
import {
  BOSS_DEFINITIONS,
  CAVE_POCKETS,
  computeBossDamage,
  countPantryFillets,
  createInitialSimState,
  createNeutralInputFrame,
  encodeBossMeta,
  finalizeSimState,
  getActiveBossHud,
  getBlueHoleObstacles,
  getBossDefinition,
  getBossPhase,
  getBossRecordedPhase,
  getBossWeakPoint,
  getDiveCarriedGold,
  getStoredBossTrophies,
  getStoredMaterials,
  hashSimState,
  settleDiveExtraction,
  stepSim,
  verifyBlueHoleReachability,
} from "./index.js";

function stepWith(
  state: SimState,
  partial: Partial<InputFrame>,
): { state: SimState; events: readonly SimEvent[] } {
  const input: InputFrame = { ...createNeutralInputFrame(state.tick + 1), ...partial };
  return stepSim(state, input);
}

function launchDive(seed = 0x3a202609, suitLevel = 5): SimState {
  let s = createInitialSimState(seed);
  s = stepWith(s, { command: { type: "start_new_game", seed } }).state;
  s = finalizeSimState({
    ...s,
    meta: {
      ...s.meta,
      gear: { ...s.meta.gear, divingSuitLevel: suitLevel, o2TankLevel: 5, harpoonLevel: 5 },
    },
  });
  return stepWith(s, { command: { type: "launch_dive" } }).state;
}

function isolateBossEncounter(
  speciesId: "boss_giant_squid" | "boss_wolf_eel" | "boss_mantis_shrimp",
  diverOffsetX: number,
  diverOffsetY = 0,
  overrides: Partial<DiveCreature> = {},
): SimState {
  const base = launchDive(0x771133, 5);
  const boss = base.dive!.creatures.find((c) => c.speciesId === speciesId)!;
  expect(boss).toBeDefined();
  const def = getBossDefinition(speciesId)!;
  const placedBoss: DiveCreature = {
    ...boss,
    x: def.lairAnchorX,
    y: def.lairAnchorY,
    vx: 0,
    vy: 0,
    facing: diverOffsetX >= 0 ? 1 : -1,
    aiState: "patrol",
    stateTicks: 0,
    aggroTargetActive: true,
    sleepGauge: encodeBossMeta(getBossPhase(overrides.hp ?? boss.hp, boss.maxHp), 0),
    ...overrides,
  };
  return finalizeSimState({
    ...base,
    dive: {
      ...base.dive!,
      depthMeters: def.lairAnchorY,
      currentZone: "abyssal_depths",
      diver: {
        ...base.dive!.diver,
        x: def.lairAnchorX + diverOffsetX,
        y: def.lairAnchorY + diverOffsetY,
        vx: 0,
        vy: 0,
        oxygen: 350,
        maxOxygen: 350,
        invulnTicks: 0,
      },
      creatures: [placedBoss],
      projectiles: [],
    },
  });
}

describe("Wave 3A: depth zones, pressure gating, headlamp & sculpted cave reachability", () => {
  it("spans Shallows (0–50m), Medium Depth (50–130m), and Depths (130–260m) with live zone_changed events and auto headlamp", () => {
    expect(DEPTH_ZONE_BANDS.map((z) => z.id)).toEqual([
      "reef_shallows",
      "twilight_kelp",
      "abyssal_depths",
    ]);
    expect(BLUE_HOLE_MAX_DEPTH_METERS).toBeGreaterThanOrEqual(250);
    expect(getDepthZoneIdForMeters(0)).toBe("reef_shallows");
    expect(getDepthZoneIdForMeters(49.9)).toBe("reef_shallows");
    expect(getDepthZoneIdForMeters(50)).toBe("twilight_kelp");
    expect(getDepthZoneIdForMeters(129.9)).toBe("twilight_kelp");
    expect(getDepthZoneIdForMeters(130)).toBe("abyssal_depths");
    expect(getDepthZoneIdForMeters(260)).toBe("abyssal_depths");

    expect(isHeadlampActiveAtDepth(HEADLAMP_ACTIVATION_DEPTH_METERS - 0.1)).toBe(false);
    expect(computeHeadlampState(120, 0).active).toBe(false);
    const lampAt130 = computeHeadlampState(130, 0.5);
    const lampAt180 = computeHeadlampState(180, 0.5);
    expect(lampAt130.active).toBe(true);
    expect(lampAt130.intensity).toBeGreaterThan(0.6);
    expect(lampAt180.intensity).toBe(1);
    expect(lampAt180.rangeUnits).toBeGreaterThan(lampAt130.rangeUnits);

    let s = launchDive(0x12345, 5);
    expect(s.dive!.worldMaxDepthMeters).toBe(BLUE_HOLE_MAX_DEPTH_METERS);
    expect(s.dive!.currentZone).toBe("reef_shallows");

    // Cross into Medium Depth (50–130m)
    s = finalizeSimState({
      ...s,
      dive: { ...s.dive!, depthMeters: 52, diver: { ...s.dive!.diver, x: 0, y: 52 } },
    });
    const toMed = stepWith(s, {});
    expect(toMed.state.dive!.currentZone).toBe("twilight_kelp");
    expect(toMed.events.some((e) => e.type === "zone_changed" && e.zone === "twilight_kelp")).toBe(true);

    // Cross into Blue Hole Depths (130–260m)
    const preDepths = finalizeSimState({
      ...toMed.state,
      dive: {
        ...toMed.state.dive!,
        depthMeters: 138,
        diver: { ...toMed.state.dive!.diver, x: 0, y: 138 },
      },
    });
    const toDepths = stepWith(preDepths, {});
    expect(toDepths.state.dive!.currentZone).toBe("abyssal_depths");
    expect(toDepths.events.some((e) => e.type === "zone_changed" && e.zone === "abyssal_depths")).toBe(true);
  });

  it("enforces diving suit depth gates and applies periodic & crushing Depths pressure damage", () => {
    const base = createInitialSimState(99);
    for (const gate of SUIT_DEPTH_GATES) {
      const stats = deriveDiveStats({ ...base.meta.gear, divingSuitLevel: gate.suitLevel });
      expect(stats.safeDepthMeters).toBe(gate.safeDepthMeters);
      expect(evaluateDepthPressure(gate.safeDepthMeters, stats.safeDepthMeters).tier).toBe("safe");
      expect(evaluateDepthPressure(gate.safeDepthMeters + 3, stats.safeDepthMeters).tier).toBe("warning");
      expect(evaluateDepthPressure(gate.safeDepthMeters + 8, stats.safeDepthMeters).tier).toBe("danger");
      expect(evaluateDepthPressure(gate.safeDepthMeters + 15, stats.safeDepthMeters).tier).toBe("limit");
    }

    const shallowLimit = evaluateDepthPressure(55, 40);
    const depthsCrushing = evaluateDepthPressure(175, 80);
    expect(depthsCrushing.crushingDepths).toBe(true);
    expect(depthsCrushing.damagePerTick).toBeGreaterThan(shallowLimit.damagePerTick);

    // Live simulation with Lv.2 suit (80m rating) placed at 175m receives crushing pressure damage
    let s = launchDive(0x9999, 2);
    s = finalizeSimState({
      ...s,
      dive: {
        ...s.dive!,
        depthMeters: 175,
        diver: { ...s.dive!.diver, x: 0, y: 175, oxygen: 200, maxOxygen: 350 },
        creatures: [],
      },
    });
    const events: SimEvent[] = [];
    for (let i = 0; i < 55; i++) {
      const res = stepWith(s, {});
      s = res.state;
      events.push(...res.events);
    }
    const pEvent = events.find(
      (e): e is Extract<SimEvent, { type: "diver_damaged" }> =>
        e.type === "diver_damaged" && e.cause === "pressure",
    );
    expect(s.dive!.diver.pressureTier).toBe("limit");
    expect(pEvent).toBeDefined();
    expect(pEvent!.amount).toBe(TUNING.oxygen.depthsLimitDepthDamage);
  });

  it("generates sculpted cave walls, overhangs, sea-floor ores, and 16-seed bidirectional BFS lane reachability", () => {
    expect(CAVE_POCKETS.length).toBeGreaterThanOrEqual(6);
    const maxOverweightClimb = TUNING.diver.baseSwimSpeed * TUNING.overweight.tier2SpeedMultiplier;

    for (let i = 0; i < 16; i++) {
      const seed = (0x20260001 + i * 7919) >>> 0;
      const dive = launchDive(seed, 5).dive!;
      const obstacles = getBlueHoleObstacles(dive.layoutSeed);
      expect(obstacles.some((o) => o.kind === "wall")).toBe(true);
      expect(obstacles.some((o) => o.kind === "overhang")).toBe(true);
      expect(obstacles.some((o) => o.kind === "floor")).toBe(true);
      expect(obstacles.some((o) => o.zoneId === "twilight_kelp")).toBe(true);
      expect(obstacles.some((o) => o.zoneId === "abyssal_depths")).toBe(true);

      const reach = verifyBlueHoleReachability(dive);
      expect(reach.ok, `seed=0x${seed.toString(16)}: ${reach.reason ?? "failed"}`).toBe(true);
      expect(reach.maxReachableDepthMeters).toBeGreaterThanOrEqual(BLUE_HOLE_MAX_DEPTH_METERS - 6);
      expect(reach.reachableEscapePods).toBe(3);
      expect(reach.reachableBosses).toBe(3);

      // Verify sea-floor ore/salvage nodes and gentle non-softlocking vertical currents
      const seafloorNodes = dive.pickups.filter((p) => p.kind === "material" && p.y >= 250);
      expect(seafloorNodes.length).toBeGreaterThanOrEqual(3);
      for (const cz of dive.currentZones) {
        expect(Math.abs(cz.forceY)).toBeLessThan(maxOverweightClimb);
      }
    }
  });

  it("populates manifest-valid Medium Depth, Depths, predator, rare 3-star, and boss fauna and collects ore salvage", () => {
    expect(SHALLOWS_SPECIES.length).toBe(11);
    expect(MEDIUM_DEPTH_SPECIES.length).toBe(9);
    expect(DEPTHS_SPECIES.length).toBe(8);
    expect(BOSS_SPECIES.length).toBe(3);
    expect(NIGHT_REEF_SPECIES.length).toBe(4);
    expect(ALL_SPECIES.length).toBe(35);

    const seenIds = new Set<string>();
    for (const sp of ALL_SPECIES) {
      expect(seenIds.has(sp.id)).toBe(false);
      seenIds.add(sp.id);
      expect(ASSET_KEY_SET.has(sp.spriteKey), `Missing spriteKey ${sp.spriteKey}`).toBe(true);
    }

    let s = launchDive(0x55aa, 5);
    const spawnedIds = new Set(s.dive!.creatures.map((c) => c.speciesId));
    for (const requiredId of [
      "great_barracuda",
      "thresher_shark",
      "sea_nettle_jelly",
      "jade_cave_moray",
      "gilded_opah",
      "lantern_angler",
      "comb_jelly_swarm",
      "viper_moray",
      "royal_coelacanth",
      "boss_giant_squid",
      "boss_wolf_eel",
      "boss_mantis_shrimp",
    ]) {
      expect(spawnedIds.has(requiredId), `Expected species ${requiredId} to spawn`).toBe(true);
    }

    // Collecting an ore pickup deposits the material item and credits gold value
    const ore = s.dive!.pickups.find((p) => p.kind === "material")!;
    s = finalizeSimState({
      ...s,
      dive: {
        ...s.dive!,
        diver: { ...s.dive!.diver, x: ore.x, y: ore.y },
        creatures: [],
      },
    });
    const res = stepWith(s, {});
    expect(res.state.dive!.bag.some((b) => b.kind === "material" && b.itemId === ore.itemId)).toBe(true);
    expect(getDiveCarriedGold(res.state.dive!)).toBeGreaterThanOrEqual(ore.amount);
  });
});

describe("Wave 3A: three multi-phase flagship underwater bosses", () => {
  it("drives Giant Squid through phases I -> II -> III, eye weak point crits, tentacle sweep, ink cloud, and trophy drop", () => {
    let s = isolateBossEncounter("boss_giant_squid", 9.0, 0);
    const initial = s.dive!.creatures[0]!;
    const wp = getBossWeakPoint(initial);
    const crit = computeBossDamage(initial, wp.x, wp.y, 40, { isHarpoon: true, isShockTip: false });
    const body = computeBossDamage(initial, initial.x - 1.5, initial.y + 1.8, 40, {
      isHarpoon: true,
      isShockTip: false,
    });
    expect(crit.hitWeakPoint).toBe(true);
    expect(crit.damage).toBeGreaterThan(body.damage * 1.5);
    expect(getActiveBossHud(s.dive!)?.phase).toBe(1);

    // Cycle 0: telegraph -> tentacle_sweep spine fan
    let sawTelegraph = false;
    let sawSweepSpines = false;
    for (let i = 0; i < 65; i++) {
      s = stepWith(s, {}).state;
      const b = s.dive!.creatures[0]!;
      if (b.aiState === "telegraph") sawTelegraph = true;
      if (s.dive!.projectiles.some((p) => p.owner === "creature" && p.kind === "spine")) {
        sawSweepSpines = true;
        break;
      }
    }
    expect(sawTelegraph).toBe(true);
    expect(sawSweepSpines).toBe(true);

    // Cross into Phase II (<= 66% HP) with cycle 1 ready -> triggers stunned phase roar then ink_cloud barrage
    s = isolateBossEncounter("boss_giant_squid", 9.5, 0, {
      hp: Math.floor(initial.maxHp * 0.6),
      sleepGauge: encodeBossMeta(1, 0),
    });
    s = stepWith(s, {}).state;
    expect(getBossPhase(s.dive!.creatures[0]!.hp, initial.maxHp)).toBe(2);
    expect(getBossRecordedPhase(s.dive!.creatures[0]!.sleepGauge)).toBe(2);
    expect(s.dive!.creatures[0]!.aiState).toBe("stunned");

    let sawInkCloud = false;
    for (let i = 0; i < 110; i++) {
      s = stepWith(s, {}).state;
      if (
        s.dive!.projectiles.some(
          (p) => p.owner === "creature" && p.kind === "net" && p.statusKind === "poison",
        )
      ) {
        sawInkCloud = true;
        break;
      }
    }
    expect(sawInkCloud).toBe(true);

    // Phase III transition (<= 33% HP) and lethal rifle shot granting unique Kraken Eye Tentacle relic
    s = isolateBossEncounter("boss_giant_squid", 6.0, 0, {
      hp: Math.floor(initial.maxHp * 0.28),
      sleepGauge: encodeBossMeta(2, 0),
    });
    s = stepWith(s, {}).state;
    expect(getBossRecordedPhase(s.dive!.creatures[0]!.sleepGauge)).toBe(3);

    s = isolateBossEncounter("boss_giant_squid", 4.0, 0, { hp: 5, sleepGauge: encodeBossMeta(3, 0) });
    s = finalizeSimState({ ...s, dive: { ...s.dive!, activeSlot: "firearm" } });
    s = stepWith(s, { aimX: -1, aimY: 0, aimActive: true, primaryPressed: true }).state;
    for (let i = 0; i < 12; i++) {
      s = stepWith(s, {}).state;
    }
    expect(s.dive!.creatures[0]!.aiState).toBe("carvable");
    expect(
      s.dive!.bag.some(
        (b) =>
          b.kind === "relic" &&
          b.itemId === "kraken_eye_tentacle" &&
          b.speciesId === null &&
          b.starRank === 3,
      ),
    ).toBe(true);
  });

  it("drives Wolf Eel through phases I -> II -> III, bite telegraph lunge, burrow lunge with shards, and trophy drop", () => {
    let s = isolateBossEncounter("boss_wolf_eel", -9.0, 0);
    const initial = s.dive!.creatures[0]!;
    const teleBoss: DiveCreature = { ...initial, aiState: "telegraph" };
    const wp = getBossWeakPoint(teleBoss);
    const crit = computeBossDamage(teleBoss, wp.x, wp.y, 40, { isHarpoon: false, isShockTip: false });
    const tail = computeBossDamage(teleBoss, teleBoss.x + 2.0, teleBoss.y, 40, {
      isHarpoon: false,
      isShockTip: false,
    });
    expect(crit.hitWeakPoint).toBe(true);
    expect(crit.damage).toBeGreaterThan(tail.damage * 1.8);

    // Cycle 0: bite telegraph -> charge lunge
    let sawCharge = false;
    for (let i = 0; i < 60; i++) {
      s = stepWith(s, {}).state;
      if (s.dive!.creatures[0]!.aiState === "charge") {
        sawCharge = true;
        break;
      }
    }
    expect(sawCharge).toBe(true);

    // Phase II transition (<= 66% HP) -> advances to cycle 1 (burrow_lunge) and spawns debris shards
    s = isolateBossEncounter("boss_wolf_eel", -8.5, 0, {
      hp: Math.floor(initial.maxHp * 0.62),
      sleepGauge: encodeBossMeta(1, 0),
    });
    s = stepWith(s, {}).state;
    expect(getBossRecordedPhase(s.dive!.creatures[0]!.sleepGauge)).toBe(2);

    let sawBurrowShards = false;
    for (let i = 0; i < 110; i++) {
      s = stepWith(s, {}).state;
      const b = s.dive!.creatures[0]!;
      if (b.aiState === "telegraph") {
        expect(Math.hypot(b.x - s.dive!.diver.x, b.y - s.dive!.diver.y)).toBeGreaterThanOrEqual(6.5);
      }
      if (s.dive!.projectiles.some((p) => p.owner === "creature" && p.kind === "spine")) {
        sawBurrowShards = true;
        break;
      }
    }
    expect(sawBurrowShards).toBe(true);

    // Phase III & unique trophy drop
    s = isolateBossEncounter("boss_wolf_eel", -8.5, 0, {
      hp: Math.floor(initial.maxHp * 0.25),
      sleepGauge: encodeBossMeta(2, 1),
    });
    s = stepWith(s, {}).state;
    expect(getBossRecordedPhase(s.dive!.creatures[0]!.sleepGauge)).toBe(3);

    s = isolateBossEncounter("boss_wolf_eel", -4.0, 0, { hp: 5, sleepGauge: encodeBossMeta(3, 0) });
    s = finalizeSimState({ ...s, dive: { ...s.dive!, activeSlot: "firearm" } });
    s = stepWith(s, { aimX: 1, aimY: 0, aimActive: true, primaryPressed: true }).state;
    for (let i = 0; i < 12; i++) {
      s = stepWith(s, {}).state;
    }
    expect(s.dive!.creatures[0]!.aiState).toBe("carvable");
    expect(s.dive!.bag.some((b) => b.kind === "relic" && b.itemId === "wolf_eel_fang_crown" && b.starRank === 3)).toBe(
      true,
    );
  });

  it("drives Mantis Shrimp frontal armor deflection, rear weak-point crit, escalating 1/3/5 shockwave punches, phases I -> II -> III, and trophy drop", () => {
    // Frontal uncharged steel harpoon deflects cleanly off armored shell
    let front = isolateBossEncounter("boss_mantis_shrimp", 4.6, 0, { facing: 1 });
    front = stepWith(front, { aimX: -1, aimY: 0, aimActive: true, primaryPressed: true }).state;
    const deflectEvents: SimEvent[] = [];
    for (let i = 0; i < 12; i++) {
      const res = stepWith(front, {});
      front = res.state;
      deflectEvents.push(...res.events);
    }
    expect(deflectEvents.some((e) => e.type === "harpoon_deflected")).toBe(true);

    // Rear abdominal weak point scores 1.8x critical hit
    const boss = front.dive!.creatures[0]!;
    const wp = getBossWeakPoint(boss);
    const rearCrit = computeBossDamage(boss, wp.x, wp.y, 50, { isHarpoon: true, isShockTip: false });
    expect(rearCrit.hitWeakPoint).toBe(true);
    expect(rearCrit.deflected).toBe(false);
    expect(rearCrit.damage).toBe(90);

    // Escalating shockwave projectile counts across Phase I (1), Phase II (3), Phase III (5)
    for (const [phase, hpFrac, expectedCount] of [
      [1, 0.95, 1],
      [2, 0.55, 3],
      [3, 0.25, 5],
    ] as const) {
      let ps = isolateBossEncounter("boss_mantis_shrimp", 10.5, 0, {
        hp: Math.floor(boss.maxHp * hpFrac),
        sleepGauge: encodeBossMeta(phase, 0),
      });
      let shockwaves = 0;
      for (let i = 0; i < 70; i++) {
        ps = stepWith(ps, {}).state;
        const count = ps.dive!.projectiles.filter(
          (p) => p.owner === "creature" && p.kind === "shockwave",
        ).length;
        if (count > 0) {
          shockwaves = count;
          // Punch transitions to armored bite_cooldown (no free-crit self-stun; pulley or rear-flanking required)
          expect(ps.dive!.creatures[0]!.aiState).toBe("bite_cooldown");
          expect(getBossWeakPoint(ps.dive!.creatures[0]!).exposedEverywhere).toBe(false);
          break;
        }
      }
      expect(shockwaves).toBe(expectedCount);
    }

    // Phase threshold transitions I -> II -> III and unique trophy drop
    let tr = isolateBossEncounter("boss_mantis_shrimp", 10, 0, {
      hp: Math.floor(boss.maxHp * 0.6),
      sleepGauge: encodeBossMeta(1, 0),
    });
    tr = stepWith(tr, {}).state;
    expect(getBossRecordedPhase(tr.dive!.creatures[0]!.sleepGauge)).toBe(2);
    tr = isolateBossEncounter("boss_mantis_shrimp", 10, 0, {
      hp: Math.floor(boss.maxHp * 0.3),
      sleepGauge: encodeBossMeta(2, 0),
    });
    tr = stepWith(tr, {}).state;
    expect(getBossRecordedPhase(tr.dive!.creatures[0]!.sleepGauge)).toBe(3);

    let kill = isolateBossEncounter("boss_mantis_shrimp", -4.0, 0, {
      hp: 5,
      facing: 1,
      sleepGauge: encodeBossMeta(3, 0),
    });
    kill = finalizeSimState({ ...kill, dive: { ...kill.dive!, activeSlot: "firearm" } });
    kill = stepWith(kill, { aimX: 1, aimY: 0, aimActive: true, primaryPressed: true }).state;
    for (let i = 0; i < 12; i++) {
      kill = stepWith(kill, {}).state;
    }
    expect(kill.dive!.creatures[0]!.aiState).toBe("carvable");
    expect(
      kill.dive!.bag.some((b) => b.kind === "relic" && b.itemId === "mantis_prism_gauntlet" && b.starRank === 3),
    ).toBe(true);
    expect(BOSS_DEFINITIONS.length).toBe(3);
  });

  it("maintains bit-for-bit hashSimState() determinism across 300 ticks of deep boss & zone simulation", () => {
    const runReplay = (): string[] => {
      let s = isolateBossEncounter("boss_giant_squid", 9.0, -1.2);
      const hashes: string[] = [s.stateHash];
      for (let t = 0; t < 300; t++) {
        if (t === 120) {
          s = finalizeSimState({
            ...s,
            dive: {
              ...s.dive!,
              creatures: s.dive!.creatures.map((c) => ({ ...c, hp: Math.floor(c.maxHp * 0.5) })),
            },
          });
        }
        const res = stepWith(s, {
          moveX: t % 60 < 30 ? 0.65 : -0.65,
          moveY: t % 90 < 45 ? 0.45 : -0.45,
          dashHeld: t % 45 < 8,
          aimX: -1,
          aimY: 0.1,
          aimActive: t % 12 === 0,
          primaryPressed: t % 28 === 5,
          weaponSwapPressed: t === 15,
        });
        s = res.state;
        expect(s.stateHash).toBe(hashSimState(s));
        hashes.push(s.stateHash);
      }
      return hashes;
    };

    expect(runReplay()).toEqual(runReplay());
  });

  it("retains extracted boss trophy relics and ore materials without converting trophies into fish fillets or duplicate gold", () => {
    // 1. Defeat Giant Squid and extract via escape pod without carving
    let s = isolateBossEncounter("boss_giant_squid", 4.0, 0, { hp: 5, sleepGauge: encodeBossMeta(3, 0) });
    const startGold = s.meta.gold;
    const squidDef = getBossDefinition("boss_giant_squid")!;
    s = finalizeSimState({ ...s, dive: { ...s.dive!, activeSlot: "firearm" } });
    s = stepWith(s, { aimX: -1, aimY: 0, aimActive: true, primaryPressed: true }).state;
    for (let i = 0; i < 12; i++) {
      s = stepWith(s, {}).state;
    }

    // Also add two ore pickups (same material accumulated) and one distinct salvage material
    const oreDive = {
      ...s.dive!,
      bag: [
        ...s.dive!.bag,
        { uid: 9001, kind: "material" as const, itemId: "copper_ore", speciesId: null, quantity: 1, unitWeightKg: 0.8, starRank: 2 as const },
        { uid: 9002, kind: "material" as const, itemId: "copper_ore", speciesId: null, quantity: 1, unitWeightKg: 0.8, starRank: 2 as const },
        { uid: 9003, kind: "material" as const, itemId: "titanium_ore", speciesId: null, quantity: 1, unitWeightKg: 1.3, starRank: 2 as const },
        { uid: 9004, kind: "material" as const, itemId: "gold_coins", speciesId: null, quantity: 166, unitWeightKg: 0, starRank: 1 as const },
      ],
    };
    const events: SimEvent[] = [];
    const settled = finalizeSimState(settleDiveExtraction(s, oreDive, "escape_pod", s.tick + 1, events));

    expect(settled.meta.pantry["kraken_eye_tentacle"]).toBe(1);
    expect(settled.meta.pantry["boss_giant_squid"]).toBeUndefined();
    expect(settled.meta.pantry["copper_ore"]).toBe(2);
    expect(settled.meta.pantry["titanium_ore"]).toBe(1);
    expect(settled.meta.pantry["gold_coins"]).toBeUndefined();
    expect(countPantryFillets(settled.meta.pantry)).toBe(0);
    expect(getStoredBossTrophies(settled.meta.pantry)).toEqual({ kraken_eye_tentacle: 1 });
    expect(getStoredMaterials(settled.meta.pantry)).toEqual({ copper_ore: 2, titanium_ore: 1 });
    expect(settled.meta.gold).toBe(startGold + squidDef.trophyBonusGold + 166);
    expect(settled.meta.lifetime.totalFishCaught).toBe(0);
    expect(settled.meta.discoveredSpecies["boss_giant_squid"]).toMatchObject({
      caughtCount: 0,
      bestStar: 3,
    });

    // 2. Legacy relic carrying speciesId plus real carved boss cuts keeps trophy separate from fillets
    const mixedDive = {
      ...s.dive!,
      bag: [
        { uid: 9101, kind: "relic" as const, itemId: "wolf_eel_fang_crown", speciesId: "boss_wolf_eel", quantity: 1, unitWeightKg: 3.0, starRank: 3 as const },
        { uid: 9102, kind: "fillet" as const, itemId: "boss_wolf_eel_cut", speciesId: "boss_wolf_eel", quantity: 2, unitWeightKg: 8.5, starRank: 3 as const },
      ],
    };
    const mixed = finalizeSimState(settleDiveExtraction(settled, mixedDive, "surfaced", settled.tick + 1, []));
    expect(mixed.meta.pantry["wolf_eel_fang_crown"]).toBe(1);
    expect(mixed.meta.pantry["boss_wolf_eel"]).toBe(2);
    expect(countPantryFillets(mixed.meta.pantry)).toBe(2);
    expect(mixed.meta.lifetime.totalFishCaught).toBe(2);
    expect(mixed.meta.discoveredSpecies["boss_wolf_eel"]?.caughtCount).toBe(2);

    // 3. Emergency blackout rescue prioritizes the unique boss trophy over regular catches
    const blackoutDive = {
      ...s.dive!,
      bag: [
        { uid: 9201, kind: "fish_whole" as const, itemId: "amber_snapper", speciesId: "amber_snapper", quantity: 1, unitWeightKg: 2.0, starRank: 3 as const },
        { uid: 9202, kind: "relic" as const, itemId: "mantis_prism_gauntlet", speciesId: null, quantity: 1, unitWeightKg: 3.5, starRank: 3 as const },
      ],
    };
    const rescued = finalizeSimState(settleDiveExtraction(s, blackoutDive, "oxygen_depleted", s.tick + 1, []));
    expect(rescued.meta.lastDiveSummary?.securedItems).toHaveLength(1);
    expect(rescued.meta.lastDiveSummary?.securedItems[0]?.itemId).toBe("mantis_prism_gauntlet");
    expect(rescued.meta.pantry["mantis_prism_gauntlet"]).toBe(1);
    expect(rescued.meta.pantry["boss_mantis_shrimp"]).toBeUndefined();
    expect(countPantryFillets(rescued.meta.pantry)).toBe(0);
  });
});
