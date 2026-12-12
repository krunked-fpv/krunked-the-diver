import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONTROLS_PROFILE,
  DEFAULT_RENDER_SETTINGS,
  createInitialSimState,
  createNeutralInputFrame,
  type DiveCreature,
  type InputFrame,
  type SimEvent,
  type SimState,
} from "../contracts/index.js";
import {
  DIVER_CHARMS,
  MAX_EQUIPPED_CHARMS,
  O2_BOOSTER_REFILL_AMOUNT,
  PRISM_CARAPACE_COOLDOWN_TICKS,
  RECIPE_PRICE_SCALE_HIGH_LEVEL,
  RECIPE_PRICE_SCALE_PER_LEVEL,
  RECIPE_PRICE_TAPER_LEVEL,
  SNIPER_BOSS_DAMAGE_MULTIPLIER,
  TUNING,
  WORKSHOP_CMD,
  getDiveGadgetById,
  getEquippedCharmIds,
  getRecipeById,
  getRecipePrice,
  getSpeciesById,
  getWeaponById,
  getWeaponTierSpec,
  hasEquippedCharm,
  isCharmForged,
  weaponTierKey,
} from "../data/index.js";
import { SaveManager, type StorageLike } from "../app/saveManager.js";
import { computeAdaptiveCamera, computeBossArenaCameraTarget } from "../render/WebGL2DiverRenderer.js";
import { HudOverlay } from "../ui/hudOverlay.js";
import {
  BOSS_RESPAWN_COOLDOWN_DAYS,
  MANTIS_PULLEY,
  MANTIS_SEABED_POD_POS,
  WOLF_EEL_ANCHOR_RADIUS,
  WOLF_EEL_ANCHORS,
  WOLF_EEL_SUCTION_ACCEL,
  WOLF_EEL_SUCTION_DURATION_TICKS,
  advanceToNextDay,
  applyWorkshopLoadoutToDive,
  createDiveState,
  encodeBossMeta,
  finalizeSimState,
  getActiveBossHud,
  getBlueHoleHazards,
  getBlueHoleObstacles,
  getBossCooldownDaysRemaining,
  getBossDefinition,
  getBossWeakPoint,
  getDiveReserveGadget,
  getProceduralBiomeChunks,
  getSonarPingRemainingTicks,
  getUvFlareFlashTicks,
  hashSimState,
  isBossAvailableOnDay,
  isThermalVentErupting,
  stepSim,
  verifyBlueHoleReachability,
  type BossId,
} from "./index.js";

function stepWith(
  state: SimState,
  partial: Partial<InputFrame>,
): { state: SimState; events: readonly SimEvent[] } {
  return stepSim(state, { ...createNeutralInputFrame(state.tick + 1), ...partial });
}

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };
}

function launchPreparedDive(
  seed = 0x53030001,
  gearOverrides: Partial<SimState["meta"]["gear"]> = {},
): SimState {
  let s = createInitialSimState(seed);
  s = stepWith(s, { command: { type: "start_new_game", seed } }).state;
  s = finalizeSimState({
    ...s,
    meta: {
      ...s.meta,
      gear: {
        ...s.meta.gear,
        o2TankLevel: 5,
        divingSuitLevel: 5,
        cargoBoxLevel: 5,
        harpoonLevel: 5,
        knifeLevel: 3,
        salvageDroneLevel: 3,
        ...gearOverrides,
      },
    },
  });
  return stepWith(s, { command: { type: "launch_dive" } }).state;
}

function isolateBoss(
  bossId: BossId,
  diverX: number,
  diverY: number,
  bossOverrides: Partial<DiveCreature> = {},
  gearOverrides: Partial<SimState["meta"]["gear"]> = {},
): SimState {
  const base = launchPreparedDive(0x53031009, gearOverrides);
  const def = getBossDefinition(bossId)!;
  const rawBoss = base.dive!.creatures.find((c) => c.speciesId === bossId)!;
  const placed: DiveCreature = {
    ...rawBoss,
    x: def.lairAnchorX,
    y: def.lairAnchorY,
    vx: 0,
    vy: 0,
    facing: 1,
    aiState: "patrol",
    stateTicks: 0,
    aggroTargetActive: true,
    sleepGauge: encodeBossMeta(1, 0),
    ...bossOverrides,
  };
  return finalizeSimState({
    ...base,
    dive: {
      ...base.dive!,
      depthMeters: diverY,
      currentZone: "abyssal_depths",
      diver: {
        ...base.dive!.diver,
        x: diverX,
        y: diverY,
        vx: 0,
        vy: 0,
        oxygen: 400,
        maxOxygen: 400,
        invulnTicks: 0,
      },
      creatures: [placed],
      projectiles: [],
    },
  });
}

describe("Sprint 3: Boss gimmick integrity, Sniper rebalance & respawn cooldown", () => {
  it("raises boss HP (650/820/1000), caps Sniper bossDamageMultiplier at 1.20 with 48/66/84 damage, and prevents <= 4-shot Sniper T3 melts", () => {
    expect(getSpeciesById("boss_giant_squid")?.maxHp).toBe(650);
    expect(getSpeciesById("boss_wolf_eel")?.maxHp).toBe(820);
    expect(getSpeciesById("boss_mantis_shrimp")?.maxHp).toBe(1000);

    const sniper = getWeaponById("sniper_rifle")!;
    expect(SNIPER_BOSS_DAMAGE_MULTIPLIER).toBe(1.2);
    expect(sniper.bossDamageMultiplier).toBe(1.2);
    expect(getWeaponTierSpec("sniper_rifle", 1).damage).toBe(48);
    expect(getWeaponTierSpec("sniper_rifle", 2).damage).toBe(66);
    expect(getWeaponTierSpec("sniper_rifle", 3).damage).toBe(84);

    for (const bossId of ["boss_giant_squid", "boss_wolf_eel", "boss_mantis_shrimp"] as const) {
      const def = getBossDefinition(bossId)!;
      const shootFromRight = bossId !== "boss_mantis_shrimp";
      let s = isolateBoss(
        bossId,
        def.lairAnchorX + (shootFromRight ? 6.0 : -6.0),
        def.lairAnchorY,
        { facing: 1 },
        {
          ownedFirearmIds: ["sniper_rifle"],
          equippedFirearmId: "sniper_rifle",
          weaponBlueprints: { [weaponTierKey("sniper_rifle")]: 3 },
        },
      );
      s = finalizeSimState({
        ...s,
        dive: {
          ...s.dive!,
          activeSlot: "firearm",
          diver: { ...s.dive!.diver, invulnTicks: 999 },
        },
      });
      for (let shot = 0; shot < 4; shot++) {
        const curBoss = s.dive!.creatures[0]!;
        const wp = getBossWeakPoint(curBoss);
        const dx = wp.x - s.dive!.diver.x;
        const dy = wp.y - s.dive!.diver.y;
        const len = Math.max(0.01, Math.hypot(dx, dy));
        s = finalizeSimState({
          ...s,
          dive: {
            ...s.dive!,
            primaryFirearm: {
              ...s.dive!.primaryFirearm!,
              ammoInMag: 3,
              cooldownTicks: 0,
              reloadTicks: 0,
            },
          },
        });
        s = stepWith(s, { aimX: dx / len, aimY: dy / len, aimActive: true, primaryPressed: true }).state;
        for (let t = 0; t < 18; t++) {
          s = stepWith(s, {}).state;
        }
      }
      const after = s.dive!.creatures[0]!;
      expect(after.hp, `${bossId} should survive 4 Sniper T3 weakpoint shots`).toBeGreaterThan(0);
      expect(after.aiState).not.toBe("carvable");
      expect(after.aiState).not.toBe("dead");
    }
  });

  it("raises Wolf Eel suction to 28 u/s² beating diver dash acceleration while iron anchors completely resist pull", () => {
    expect(WOLF_EEL_SUCTION_ACCEL).toBe(28);
    const anchor = WOLF_EEL_ANCHORS[0]!;
    const def = getBossDefinition("boss_wolf_eel")!;
    const makeTrial = () =>
      isolateBoss("boss_wolf_eel", anchor.x, anchor.y, {
        aiState: "charge",
        stateTicks: WOLF_EEL_SUCTION_DURATION_TICKS,
        sleepGauge: encodeBossMeta(1, 2),
        facing: -1,
      });

    let unanchored = makeTrial();
    let anchored = makeTrial();
    const startDist = Math.hypot(def.lairAnchorX - anchor.x, def.lairAnchorY - anchor.y);

    for (let i = 0; i < 65; i++) {
      unanchored = stepWith(unanchored, { moveX: -1, dashHeld: true, interactHeld: false }).state;
      anchored = stepWith(anchored, { moveX: 0, interactHeld: true }).state;
    }

    const endDist = Math.hypot(
      unanchored.dive!.creatures[0]!.x - unanchored.dive!.diver.x,
      unanchored.dive!.creatures[0]!.y - unanchored.dive!.diver.y,
    );
    expect(startDist - endDist).toBeGreaterThan(1.0);
    expect(Math.hypot(anchored.dive!.diver.x - anchor.x, anchored.dive!.diver.y - anchor.y)).toBeLessThan(0.25);
  });

  it("removes Mantis Shrimp automatic self-stun and Phase 2/3 roar stun, requires pulley or rear-flanking, and unlocks 248m escape pod on defeat", () => {
    const def = getBossDefinition("boss_mantis_shrimp")!;

    // 1. Normal shockwave punch -> bite_cooldown (NOT stunned, exposedEverywhere === false)
    let punchState = isolateBoss("boss_mantis_shrimp", def.lairAnchorX + 10, def.lairAnchorY);
    let sawPunch = false;
    for (let i = 0; i < 70; i++) {
      punchState = stepWith(punchState, {}).state;
      if (punchState.dive!.projectiles.some((p) => p.owner === "creature" && p.kind === "shockwave")) {
        sawPunch = true;
        break;
      }
    }
    expect(sawPunch).toBe(true);
    expect(punchState.dive!.creatures[0]!.aiState).toBe("bite_cooldown");
    expect(getBossWeakPoint(punchState.dive!.creatures[0]!).exposedEverywhere).toBe(false);

    // 2. Phase 2 and Phase 3 threshold crosses escalate straight to telegraph (no free-crit roar stun)
    for (const [prevPhase, hpFrac] of [
      [1, 0.62],
      [2, 0.28],
    ] as const) {
      let tr = isolateBoss("boss_mantis_shrimp", def.lairAnchorX + 9, def.lairAnchorY, {
        hp: Math.floor(1000 * hpFrac),
        sleepGauge: encodeBossMeta(prevPhase, 0),
      });
      tr = stepWith(tr, {}).state;
      expect(tr.dive!.creatures[0]!.aiState).toBe("telegraph");
      expect(getBossWeakPoint(tr.dive!.creatures[0]!).exposedEverywhere).toBe(false);
    }

    // 3. Pulley drop stuns Mantis Shrimp -> exposedEverywhere === true
    let pulley = isolateBoss("boss_mantis_shrimp", MANTIS_PULLEY.x - 0.8, MANTIS_PULLEY.y, {
      x: MANTIS_PULLEY.x,
      y: def.lairAnchorY,
    });
    pulley = stepWith(pulley, { interactPressed: true }).state;
    expect(pulley.dive!.creatures[0]!.aiState).toBe("stunned");
    expect(getBossWeakPoint(pulley.dive!.creatures[0]!).exposedEverywhere).toBe(true);

    // 4. Defeating Mantis Shrimp unlocks the ~248m seabed escape pod and lets diver extract cleanly
    expect(pulley.dive!.escapePods.some((p) => p.y >= 245)).toBe(false);
    let kill = finalizeSimState({
      ...pulley,
      hitstopTicks: 0,
      dive: {
        ...pulley.dive!,
        activeSlot: "firearm",
        diver: { ...pulley.dive!.diver, x: MANTIS_PULLEY.x - 4.0, y: def.lairAnchorY },
        creatures: [{ ...pulley.dive!.creatures[0]!, hp: 5 }],
      },
    });
    kill = stepWith(kill, { aimX: 1, aimY: 0, aimActive: true, primaryPressed: true }).state;
    for (let i = 0; i < 12; i++) {
      kill = stepWith(kill, {}).state;
    }
    const seabedPod = kill.dive!.escapePods.find((p) => p.y >= 245);
    expect(seabedPod).toBeDefined();
    expect(seabedPod!.x).toBe(MANTIS_SEABED_POD_POS.x);
    expect(seabedPod!.y).toBe(MANTIS_SEABED_POD_POS.y);

    // Extract via seabed escape pod
    let extract = finalizeSimState({
      ...kill,
      dive: {
        ...kill.dive!,
        diver: { ...kill.dive!.diver, x: seabedPod!.x, y: seabedPod!.y, vx: 0, vy: 0 },
      },
    });
    const holdTicks = Math.ceil(TUNING.world.escapePodHoldSec * 50) + 4;
    for (let i = 0; i < holdTicks && extract.phase === "dive"; i++) {
      extract = stepWith(extract, { interactHeld: true }).state;
    }
    expect(extract.phase).toBe("dive_summary");
    expect(extract.meta.lastDiveSummary?.exitReason).toBe("escape_pod");
  });

  it("gates boss respawn farming with a 3-day repeatable Bounty cooldown persisted across saves", () => {
    expect(BOSS_RESPAWN_COOLDOWN_DAYS).toBe(3);

    // Defeat Giant Squid on Day 1 and extract via escape pod
    let s = isolateBoss("boss_giant_squid", -11.5, 158.5, { hp: 5, facing: 1 });
    s = finalizeSimState({ ...s, dive: { ...s.dive!, activeSlot: "firearm" } });
    s = stepWith(s, { aimX: -1, aimY: 0, aimActive: true, primaryPressed: true }).state;
    for (let i = 0; i < 12; i++) s = stepWith(s, {}).state;
    expect(s.dive!.creatures[0]!.aiState).toBe("carvable");

    // Extract via pod -> settles boss defeat day into meta.gear.weaponBlueprints
    const pod = s.dive!.escapePods[0]!;
    s = finalizeSimState({
      ...s,
      dive: { ...s.dive!, diver: { ...s.dive!.diver, x: pod.x, y: pod.y, vx: 0, vy: 0 } },
    });
    for (let i = 0; i < 75 && s.phase === "dive"; i++) {
      s = stepWith(s, { interactHeld: true }).state;
    }
    expect(s.phase).toBe("dive_summary");
    expect(isBossAvailableOnDay(s.meta.gear, "boss_giant_squid", 1)).toBe(false);
    expect(isBossAvailableOnDay(s.meta.gear, "boss_giant_squid", 2)).toBe(false);
    expect(isBossAvailableOnDay(s.meta.gear, "boss_giant_squid", 3)).toBe(false);
    expect(getBossCooldownDaysRemaining(s.meta.gear, "boss_giant_squid", 2)).toBe(2);
    expect(isBossAvailableOnDay(s.meta.gear, "boss_giant_squid", 4)).toBe(true);
    expect(isBossAvailableOnDay(s.meta.gear, "boss_wolf_eel", 1)).toBe(true);

    // Same-day afternoon dive does NOT respawn Giant Squid
    const sameDayDive = createDiveState(s.meta, 0x9191, 1, false, "sunny");
    expect(sameDayDive.creatures.some((c) => c.speciesId === "boss_giant_squid")).toBe(false);
    expect(sameDayDive.creatures.some((c) => c.speciesId === "boss_wolf_eel")).toBe(true);

    // Advance 3 days -> Day 4 Bounty dive respawns Giant Squid cleanly
    let progressed = s;
    for (let d = 0; d < 3; d++) {
      progressed = finalizeSimState(advanceToNextDay(progressed, progressed.tick + 1, []));
    }
    expect(progressed.day).toBe(4);
    const day4Dive = createDiveState(progressed.meta, 0x9191, progressed.day, false, "sunny");
    expect(day4Dive.creatures.some((c) => c.speciesId === "boss_giant_squid")).toBe(true);

    // SaveManager preserves boss defeat day cleanly
    const mem = createMemoryStorage();
    const mgr = new SaveManager(mem);
    mgr.save(s, DEFAULT_RENDER_SETTINGS, DEFAULT_CONTROLS_PROFILE);
    const loaded = mgr.load();
    expect(isBossAvailableOnDay(loaded.data.meta.gear, "boss_giant_squid", 2)).toBe(false);
    expect(isBossAvailableOnDay(loaded.data.meta.gear, "boss_giant_squid", 4)).toBe(true);
  });
});

describe("Sprint 3: Dynamic boss-arena camera framing, procedural biomes & tactical gadgets", () => {
  it("widens camera Z to 34–38 during boss fights while preserving adaptive scaling and keeping Mantis pulley & Wolf Eel anchors in frame", () => {
    const aspect16x9 = 16 / 9;
    const baseFraming = computeAdaptiveCamera("dive", aspect16x9);

    // Standard open-water dive stays at base 28.5 Z
    const openDive = launchPreparedDive(0x6101).dive!;
    const openCam = computeBossArenaCameraTarget(openDive, 0, 20, 0, baseFraming, aspect16x9);
    expect(openCam.active).toBe(false);
    expect(openCam.targetCamZ).toBeCloseTo(28.5, 2);

    // Mantis Shrimp at floor depth (y = 254.5): camZ in 34..38 & pulley y=239.7 comfortably inside top viewport edge
    const mantisState = isolateBoss("boss_mantis_shrimp", 10, 254.5);
    const mantisCam = computeBossArenaCameraTarget(
      mantisState.dive!,
      10,
      254.5,
      0,
      baseFraming,
      aspect16x9,
    );
    expect(mantisCam.active).toBe(true);
    expect(mantisCam.targetCamZ).toBeGreaterThanOrEqual(34);
    expect(mantisCam.targetCamZ).toBeLessThanOrEqual(38);
    expect(MANTIS_PULLEY.y).toBeGreaterThan(mantisCam.targetCamY - mantisCam.halfH + 1.5);
    expect(MANTIS_PULLEY.y).toBeLessThan(mantisCam.targetCamY + mantisCam.halfH);

    // Wolf Eel: both iron anchors (x = 3.5 & 23.5) comfortably visible in horizontal viewport
    const wolfState = isolateBoss("boss_wolf_eel", 6, 203.2);
    const wolfCam = computeBossArenaCameraTarget(wolfState.dive!, 6, 203.2, 0, baseFraming, aspect16x9);
    expect(wolfCam.active).toBe(true);
    expect(wolfCam.targetCamZ).toBeGreaterThanOrEqual(34);
    expect(wolfCam.targetCamZ).toBeLessThanOrEqual(38);
    for (const anchor of WOLF_EEL_ANCHORS) {
      expect(anchor.x).toBeGreaterThan(wolfCam.targetCamX - wolfCam.halfW + 1.0);
      expect(anchor.x).toBeLessThan(wolfCam.targetCamX + wolfCam.halfW - 1.0);
    }

    // Portrait and ultrawide scaling preserved proportionally
    const portraitAspect = 9 / 16;
    const portraitBase = computeAdaptiveCamera("dive", portraitAspect);
    const portraitBoss = computeBossArenaCameraTarget(
      mantisState.dive!,
      0,
      252,
      0,
      portraitBase,
      portraitAspect,
    );
    expect(portraitBoss.targetCamZ).toBeGreaterThan(portraitBase.camZ);
  });

  it("generates seeded modular Medium/Depths cave chunks, thermal/darkness hazards, and 20-seed BFS reachability", () => {
    const chunkSigs = new Set<string>();
    const obstacleSigs = new Set<string>();
    const deepGadgetsFound = new Set<string>();

    for (let i = 0; i < 20; i++) {
      const seed = (0x88110001 + i * 104_729) >>> 0;
      const dive = launchPreparedDive(seed).dive!;
      const chunks = getProceduralBiomeChunks(dive.layoutSeed);
      expect(chunks.length).toBe(5);
      chunkSigs.add(chunks.map((c) => `${c.kind}:${c.side}`).join("|"));

      const obs = getBlueHoleObstacles(dive.layoutSeed);
      obstacleSigs.add(
        obs
          .filter((o) => o.y >= 54 && o.y <= 125)
          .slice(0, 12)
          .map((o) => `${o.x}:${o.width}:${o.kind}`)
          .join(","),
      );

      const hazards = getBlueHoleHazards(dive.layoutSeed);
      expect(hazards.thermalVents.length).toBeGreaterThanOrEqual(1);

      for (const p of dive.pickups) {
        if (p.kind === "weapon_crate" && p.y >= 50 && getDiveGadgetById(p.itemId)) {
          deepGadgetsFound.add(p.itemId);
        }
      }

      const reach = verifyBlueHoleReachability(dive);
      expect(reach.ok, `seed 0x${seed.toString(16)}: ${reach.reason ?? "fail"}`).toBe(true);
    }

    expect(chunkSigs.size).toBeGreaterThanOrEqual(10);
    expect(obstacleSigs.size).toBeGreaterThanOrEqual(15);
    expect(deepGadgetsFound.has("uv_flare")).toBe(true);
    expect(deepGadgetsFound.has("sonar_ping")).toBe(true);
    expect(deepGadgetsFound.has("o2_booster")).toBe(true);

    // Thermal vent eruption deals deterministic hazard O2 damage
    const s0 = launchPreparedDive(0x88110001);
    const vent = getBlueHoleHazards(s0.dive!.layoutSeed).thermalVents[0]!;
    let eruptTick = 0;
    for (let t = 0; t < vent.cycleTicks; t++) {
      if (isThermalVentErupting(vent, t)) {
        eruptTick = t;
        break;
      }
    }
    const atVent = finalizeSimState({
      ...s0,
      dive: {
        ...s0.dive!,
        elapsedTicks: eruptTick,
        depthMeters: vent.y - 1.0,
        diver: {
          ...s0.dive!.diver,
          x: vent.x,
          y: vent.y - 1.0,
          vx: 0,
          vy: 0,
          oxygen: 200,
          maxOxygen: 200,
          invulnTicks: 0,
        },
        creatures: [],
      },
    });
    const ventStep = stepWith(atVent, {});
    expect(ventStep.events.some((e) => e.type === "diver_damaged" && e.cause === "hazard")).toBe(true);
    expect(ventStep.state.dive!.diver.oxygen).toBeLessThan(200);
  });

  it("activates UV Flash-Flare, Sonar Ping, and Portable O2 Booster dive-only tactical gadgets cleanly", () => {
    // 1. UV Flash-Flare clears Giant Squid ink clouds & stuns nearby ambush predator
    let uv = isolateBoss("boss_giant_squid", -10, 158.5);
    const ambushPred: DiveCreature = {
      id: 9901,
      speciesId: "viper_moray",
      x: -5,
      y: 158.5,
      vx: 2,
      vy: 0,
      facing: -1,
      radius: 1.1,
      hp: 100,
      maxHp: 100,
      behavior: "ambush",
      aiState: "patrol",
      stateTicks: 0,
      aggroTargetActive: true,
      sleepGauge: 0,
      sleepMaxGauge: 120,
      stunTicks: 0,
      shockTicks: 0,
      carvesRemaining: 0,
      potentialStar: 3,
      patrolOriginX: -5,
      patrolOriginY: 158.5,
      weightKg: 5,
    };
    uv = finalizeSimState({
      ...uv,
      dive: {
        ...uv.dive!,
        reserveFirearm: {
          weaponId: "uv_flare",
          tier: 1,
          ammoInMag: 2,
          magCapacity: 2,
          reserveAmmo: 0,
          cooldownTicks: 0,
          reloadTicks: 0,
        },
        creatures: [...uv.dive!.creatures, ambushPred],
        projectiles: [
          {
            id: 9950,
            owner: "creature",
            kind: "net",
            x: -12,
            y: 158.5,
            vx: 1,
            vy: 0,
            radius: 1.6,
            damage: 16,
            remainingTicks: 140,
            pierceLeft: 0,
            statusKind: "poison",
            statusValue: 1,
          },
        ],
      },
    });
    const uvRes = stepWith(uv, { useGadgetPressed: true });
    expect(getUvFlareFlashTicks(uvRes.state.dive!)).toBeGreaterThan(0);
    expect(uvRes.state.dive!.projectiles.length).toBe(0);
    const stunnedMoray = uvRes.state.dive!.creatures.find((c) => c.id === 9901)!;
    expect(stunnedMoray.aiState).toBe("stunned");
    expect(stunnedMoray.stunTicks).toBeGreaterThan(100);
    expect(getDiveReserveGadget(uvRes.state.dive!)?.charges).toBe(1);

    // 2. Sonar Ping activates timed highlight window
    let sonar = launchPreparedDive(0x6302);
    sonar = finalizeSimState({
      ...sonar,
      dive: {
        ...sonar.dive!,
        reserveFirearm: {
          weaponId: "sonar_ping",
          tier: 1,
          ammoInMag: 2,
          magCapacity: 2,
          reserveAmmo: 0,
          cooldownTicks: 0,
          reloadTicks: 0,
        },
      },
    });
    const sonarRes = stepWith(sonar, { useGadgetPressed: true });
    expect(getSonarPingRemainingTicks(sonarRes.state.dive!)).toBeGreaterThanOrEqual(395);
    expect(getDiveReserveGadget(sonarRes.state.dive!)?.charges).toBe(1);

    // 3. Portable O2 Booster restores +45 O2 immediately
    let o2 = launchPreparedDive(0x6303);
    o2 = finalizeSimState({
      ...o2,
      dive: {
        ...o2.dive!,
        diver: { ...o2.dive!.diver, oxygen: 80, maxOxygen: 200 },
        reserveFirearm: {
          weaponId: "o2_booster",
          tier: 1,
          ammoInMag: 1,
          magCapacity: 2,
          reserveAmmo: 0,
          cooldownTicks: 0,
          reloadTicks: 0,
        },
        creatures: [],
      },
    });
    const o2Res = stepWith(o2, { useGadgetPressed: true });
    expect(o2Res.events.some((e) => e.type === "oxygen_refilled" && e.amount >= 44)).toBe(true);
    expect(o2Res.state.dive!.diver.oxygen).toBeCloseTo(80 + O2_BOOSTER_REFILL_AMOUNT, 0);
  });
});

describe("Sprint 3: Boss Trophy Diver Charms & endgame dish-price taper", () => {
  it("forges Diver Charms from boss trophies + gold + ores, enforces max 2 equipped, persists via SaveManager, and applies all 3 passives", () => {
    let boat = createInitialSimState(0x7001);
    boat = stepWith(boat, { command: { type: "start_new_game", seed: 0x7001 } }).state;
    boat = finalizeSimState({
      ...boat,
      meta: {
        ...boat.meta,
        gold: 10_000,
        pantry: {
          kraken_eye_tentacle: 1,
          wolf_eel_fang_crown: 1,
          mantis_prism_gauntlet: 1,
          silver_ore: 4,
          abyssal_kombu: 4,
          iron_ore: 4,
          amethyst_crystal: 6,
          titanium_ore: 4,
        },
      },
    });

    // Forge all 3 charms: first 2 auto-equip, 3rd stays forged-unequipped due to 2-charm cap
    for (const charm of DIVER_CHARMS) {
      boat = stepWith(boat, {
        command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.forgeCharm(charm.id) },
      }).state;
      expect(isCharmForged(boat.meta.gear, charm.id)).toBe(true);
    }
    expect(boat.meta.gold).toBe(10_000 - (1800 + 2400 + 3200));
    expect(boat.meta.pantry["kraken_eye_tentacle"]).toBeUndefined();
    expect(boat.meta.pantry["wolf_eel_fang_crown"]).toBeUndefined();
    expect(boat.meta.pantry["mantis_prism_gauntlet"]).toBeUndefined();
    expect(getEquippedCharmIds(boat.meta.gear).length).toBe(MAX_EQUIPPED_CHARMS);
    expect(hasEquippedCharm(boat.meta.gear, "ink_weave_cloak")).toBe(true);
    expect(hasEquippedCharm(boat.meta.gear, "fang_grip")).toBe(true);
    expect(hasEquippedCharm(boat.meta.gear, "prism_carapace")).toBe(false);

    // Attempting to equip 3rd charm while 2 are equipped is blocked until one is unequipped
    const blocked = stepWith(boat, {
      command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.toggleCharm("prism_carapace") },
    }).state;
    expect(hasEquippedCharm(blocked.meta.gear, "prism_carapace")).toBe(false);

    // Unequip ink_weave_cloak, then equip prism_carapace
    boat = stepWith(boat, {
      command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.toggleCharm("ink_weave_cloak") },
    }).state;
    boat = stepWith(boat, {
      command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.toggleCharm("prism_carapace") },
    }).state;
    expect(getEquippedCharmIds(boat.meta.gear)).toEqual(["fang_grip", "prism_carapace"]);

    // Persistence round-trip
    const mem = createMemoryStorage();
    const mgr = new SaveManager(mem);
    mgr.save(boat, DEFAULT_RENDER_SETTINGS, DEFAULT_CONTROLS_PROFILE);
    const reloaded = mgr.load();
    expect(getEquippedCharmIds(reloaded.data.meta.gear)).toEqual(["fang_grip", "prism_carapace"]);

    // Passive 1: Ink-Weave Cloak (-30% predator aggro radius & reduced ink slowdown)
    const cloakGear = { weaponBlueprints: { "charm_own:ink_weave_cloak": 1, "charm_eq:ink_weave_cloak": 1 } };
    const mkAggroCheck = (withCloak: boolean) => {
      const base = launchPreparedDive(0x7101, withCloak ? cloakGear : {});
      const pred: DiveCreature = {
        id: 8801,
        speciesId: "great_barracuda",
        x: 0,
        y: 65,
        vx: 0,
        vy: 0,
        facing: 1,
        radius: 1.0,
        hp: 80,
        maxHp: 80,
        behavior: "territorial",
        aiState: "patrol",
        stateTicks: 0,
        aggroTargetActive: false,
        sleepGauge: 0,
        sleepMaxGauge: 100,
        stunTicks: 0,
        shockTicks: 0,
        carvesRemaining: 0,
        potentialStar: 3,
        patrolOriginX: 0,
        patrolOriginY: 65,
        weightKg: 4,
      };
      // Distance = 5.4m: inside base territorialAggroRadius (~6.4m) but outside 0.7x cloaked radius (~4.48m)
      return finalizeSimState({
        ...base,
        dive: {
          ...base.dive!,
          diver: { ...base.dive!.diver, x: 5.4, y: 65, vx: 6.0, vy: 0, invulnTicks: 0 },
          creatures: [pred],
          projectiles: [],
        },
      });
    };
    const noCloakStep = stepWith(mkAggroCheck(false), {}).state;
    const withCloakStep = stepWith(mkAggroCheck(true), {}).state;
    expect(noCloakStep.dive!.creatures[0]!.aiState).toBe("telegraph");
    expect(withCloakStep.dive!.creatures[0]!.aiState).toBe("patrol");

    // Ink-cloud velocity retain comparison
    const mkInkCheck = (withCloak: boolean) => {
      const base = launchPreparedDive(0x7102, withCloak ? cloakGear : {});
      return finalizeSimState({
        ...base,
        dive: {
          ...base.dive!,
          diver: { ...base.dive!.diver, x: 0, y: 158, vx: 6.0, vy: 0, invulnTicks: 0, oxygen: 200, maxOxygen: 200 },
          creatures: [],
          projectiles: [
            {
              id: 8810,
              owner: "creature",
              kind: "net",
              x: 0.2,
              y: 158,
              vx: 0,
              vy: 0,
              radius: 1.6,
              damage: 14,
              remainingTicks: 100,
              pierceLeft: 0,
              statusKind: "poison",
              statusValue: 1,
            },
          ],
        },
      });
    };
    const inkBare = stepWith(mkInkCheck(false), {}).state;
    const inkCloak = stepWith(mkInkCheck(true), {}).state;
    expect(inkCloak.dive!.diver.vx).toBeGreaterThan(inkBare.dive!.diver.vx * 1.8);

    // Passive 2: Fang Grip (+25% harpoon charge speed & extended pulley/anchor range)
    const fangGear = { weaponBlueprints: { "charm_own:fang_grip": 1, "charm_eq:fang_grip": 1 } };
    let bareCharge = launchPreparedDive(0x7201);
    let fangCharge = launchPreparedDive(0x7201, fangGear);
    for (let i = 0; i < 15; i++) {
      bareCharge = stepWith(bareCharge, { primaryHeld: true }).state;
      fangCharge = stepWith(fangCharge, { primaryHeld: true }).state;
    }
    expect(fangCharge.dive!.harpoon.phaseTimerSec).toBeCloseTo(bareCharge.dive!.harpoon.phaseTimerSec * 1.25, 2);

    // Extended pulley interact range (> base 3.1m, inside 3.1 * 1.45 = 4.495m)
    const pulleyDist = MANTIS_PULLEY.interactRadius + 0.9;
    const barePulley = stepWith(
      isolateBoss("boss_mantis_shrimp", MANTIS_PULLEY.x - pulleyDist, MANTIS_PULLEY.y),
      { interactPressed: true },
    ).state;
    const fangPulley = stepWith(
      isolateBoss("boss_mantis_shrimp", MANTIS_PULLEY.x - pulleyDist, MANTIS_PULLEY.y, {}, fangGear),
      { interactPressed: true },
    ).state;
    expect(barePulley.dive!.creatures[0]!.aiState).not.toBe("stunned");
    expect(fangPulley.dive!.creatures[0]!.aiState).toBe("stunned");

    // Extended Wolf Eel anchor range (> base 2.75m, inside 2.75 * 1.45 = 3.98m)
    const anchor = WOLF_EEL_ANCHORS[0]!;
    const farAnchorX = anchor.x - (WOLF_EEL_ANCHOR_RADIUS + 0.7);
    let fangAnchor = isolateBoss(
      "boss_wolf_eel",
      farAnchorX,
      anchor.y,
      { aiState: "charge", stateTicks: WOLF_EEL_SUCTION_DURATION_TICKS, sleepGauge: encodeBossMeta(1, 2), facing: -1 },
      fangGear,
    );
    for (let i = 0; i < 20; i++) {
      fangAnchor = stepWith(fangAnchor, { interactHeld: true }).state;
    }
    expect(Math.hypot(fangAnchor.dive!.diver.x - anchor.x, fangAnchor.dive!.diver.y - anchor.y)).toBeLessThan(0.5);

    // Passive 3: Prism Carapace (15s recharging shield absorbs 1 predator/boss hit with 0 O2 damage)
    const prismGear = { weaponBlueprints: { "charm_own:prism_carapace": 1, "charm_eq:prism_carapace": 1 } };
    const prismState = isolateBoss("boss_giant_squid", -15.5, 158.5, { aiState: "charge", stateTicks: 20 }, prismGear);
    const startO2 = prismState.dive!.diver.oxygen;
    const absorbed = stepWith(prismState, {});
    expect(absorbed.events.some((e) => e.type === "diver_damaged")).toBe(false);
    expect(absorbed.state.dive!.diver.oxygen).toBeGreaterThan(startO2 - 1);
    expect(absorbed.state.dive!.diver.shieldCooldownTicks).toBe(PRISM_CARAPACE_COOLDOWN_TICKS);

    // While recharging (cooldown > 0), a second hit after invuln expires deals normal damage
    const recharging = finalizeSimState({
      ...absorbed.state,
      hitstopTicks: 0,
      dive: {
        ...absorbed.state.dive!,
        diver: { ...absorbed.state.dive!.diver, x: -15.5, y: 158.5, invulnTicks: 0, shieldCooldownTicks: 200 },
        creatures: [{ ...absorbed.state.dive!.creatures[0]!, x: -15.5, y: 158.5, aiState: "charge", stateTicks: 20 }],
      },
    });
    const hitDuringCd = stepWith(recharging, {});
    expect(hitDuringCd.events.some((e) => e.type === "diver_damaged" && e.cause === "creature")).toBe(true);
  });

  it("preserves +35%/lv dish price growth for Lv.1–5 and gently tapers to +20%/lv for Lv.6–10", () => {
    expect(RECIPE_PRICE_SCALE_PER_LEVEL).toBe(0.35);
    expect(RECIPE_PRICE_TAPER_LEVEL).toBe(5);
    expect(RECIPE_PRICE_SCALE_HIGH_LEVEL).toBe(0.2);

    const recipe = getRecipeById("sushi_amber_snapper")!;
    expect(getRecipePrice(recipe, 1)).toBe(recipe.basePriceGold);
    expect(getRecipePrice(recipe, 5)).toBe(Math.round(recipe.basePriceGold * 2.4));
    expect(getRecipePrice(recipe, 6)).toBe(Math.round(recipe.basePriceGold * 2.6));
    expect(getRecipePrice(recipe, 10)).toBe(Math.round(recipe.basePriceGold * 3.4));
  });
});

describe("Sprint 3: Zero-thrash HudOverlay hot updates & twin-replay determinism", () => {
  it("performs zero layerEl.innerHTML rebuilds across 35 hot Dive + Harpoon QTE ticks and 35 Sushi QTE ticks", () => {
    // Minimal faithful DOM mock verifying exact innerHTML setter count & live cached node patching
    class MiniEl {
      tagName: string;
      className = "";
      hidden = false;
      textContent = "";
      dataset: Record<string, string> = {};
      attrs = new Map<string, string>();
      styleMap = new Map<string, string>();
      children: MiniEl[] = [];
      innerHtmlWrites = 0;
      private _innerHTML = "";

      readonly style = new Proxy({} as Record<string, string>, {
        get: (_t, prop) => {
          if (prop === "setProperty") {
            return (k: string, v: string) => this.styleMap.set(k, v);
          }
          return this.styleMap.get(String(prop)) ?? "";
        },
        set: (_t, prop, val) => {
          this.styleMap.set(String(prop), String(val));
          return true;
        },
      });

      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      appendChild(child: MiniEl): MiniEl {
        this.children.push(child);
        return child;
      }
      addEventListener(): void {}
      removeEventListener(): void {}
      setAttribute(k: string, v: string): void {
        this.attrs.set(k, v);
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
          this.dataset[camel] = v;
        }
      }
      getAttribute(k: string): string | null {
        return this.attrs.get(k) ?? null;
      }
      hasAttribute(k: string): boolean {
        return this.attrs.has(k);
      }
      removeAttribute(k: string): void {
        this.attrs.delete(k);
      }
      get innerHTML(): string {
        return this._innerHTML;
      }
      set innerHTML(html: string) {
        this.innerHtmlWrites += 1;
        this._innerHTML = html;
        this.children = [];
        // Parse data-dh / data-sh / data-touch-act markers into queryable child stubs
        const rx = /data-(dh|sh)="([^"]+)"/g;
        let m: RegExpExecArray | null;
        while ((m = rx.exec(html)) !== null) {
          const stub = new MiniEl("div");
          stub.setAttribute(`data-${m[1]}`, m[2]!);
          this.children.push(stub);
        }
        if (html.includes("data-touch-act")) {
          const btn = new MiniEl("button");
          btn.setAttribute("data-touch-act", "");
          this.children.push(btn);
        }
      }
      querySelector<T>(selector: string): T | null {
        const attrMatch = selector.match(/\[([^=\]]+)(?:="([^"]*)")?\]/);
        if (!attrMatch) return null;
        const [, key, val] = attrMatch;
        for (const ch of this.children) {
          if (val === undefined ? ch.hasAttribute(key!) : ch.getAttribute(key!) === val) {
            return ch as unknown as T;
          }
        }
        return null;
      }
    }

    const origDocument = globalThis.document;
    const root = new MiniEl("div");
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) => new MiniEl(tag),
    };
    try {
      const hud = new HudOverlay(
        root as unknown as HTMLElement,
        {
          onCommand: () => {},
          onSelectWeaponSlot: () => {},
          onTriggerDroneExtract: () => {},
          onTriggerUseGadget: () => {},
          onBeginPromptInteract: () => {},
          onTriggerQteDirection: () => {},
          onTriggerGrateStroke: () => {},
          onUpdateSettings: () => {},
          onSelectAssetPack: () => {},
          onLoadCustomPack: () => {},
          onClearCustomPack: () => {},
          onTogglePause: () => {},
          onReturnToTitle: () => {},
          onDebugWarp: () => {},
          onDebugWarpDepth: () => {},
          onDebugWarpBoss: () => {},
          onDebugLoadout: () => {},
          onDebugOpenChange: () => {},
          onDebugToggleGodO2: () => {},
          onDebugAddGold: () => {},
          onDebugAddFish: () => {},
          onDebugStepTicks: () => {},
          onDebugReset: () => {},
        },
        false,
      );
      const layerEl = root.children[0]!;
      const packReport = {
        mode: "builtin" as const,
        overriddenKeys: 0,
        audioKeys: 0,
        hasCachedPack: false,
        cachedLabel: null,
        statusMessage: "Built-in",
      };

      // 1. Active Dive + Boss + Harpoon Struggle QTE across 35 ticks -> 1 mount, 0 hot rebuilds!
      let s = isolateBoss("boss_mantis_shrimp", 0, 245);
      hud.render(s, DEFAULT_RENDER_SETTINGS, packReport, 120, false);
      const writesAfterMount = layerEl.innerHtmlWrites;
      expect(writesAfterMount).toBe(1);

      for (let t = 0; t < 35; t++) {
        const nextDive = {
          ...s.dive!,
          depthMeters: 245 + t * 0.12,
          diver: { ...s.dive!.diver, oxygen: Math.max(10, 350 - t * 2.5), weightKg: t * 0.4 },
          creatures: [{ ...s.dive!.creatures[0]!, hp: Math.max(50, 1000 - t * 14) }],
          harpoon:
            t >= 10 && t < 30
              ? {
                  ...s.dive!.harpoon,
                  phase: "struggle" as const,
                  struggle: {
                    kind: "timing_bar" as const,
                    targetCreatureId: 1,
                    gauge: 30 + (t - 10) * 3,
                    maxGauge: 100,
                    drainPerSec: 20,
                    pointerPos: ((t - 10) * 0.07) % 1,
                    pointerDir: 1 as const,
                    expectedSide: (t % 2 === 0 ? -1 : 1) as -1 | 1,
                    elapsedTicks: t - 10,
                  },
                }
              : s.dive!.harpoon,
        };
        s = finalizeSimState({ ...s, tick: s.tick + 1, dive: nextDive });
        hud.render(s, { ...DEFAULT_RENDER_SETTINGS, showFpsOverlay: true }, packReport, 118 + (t % 3), false);
      }
      expect(layerEl.innerHtmlWrites).toBe(writesAfterMount);
      expect(layerEl.querySelector<MiniEl>('[data-dh="o2-val"]')?.textContent).toBe(
        String(Math.ceil(s.dive!.diver.oxygen)),
      );
      expect(layerEl.querySelector<MiniEl>('[data-dh="boss-hp"]')?.textContent).toContain("/ 1000 HP");

      // 2. Active Sushi Service + Pour Beer QTE + Wasabi Grate QTE across 35 ticks -> 1 mount, 0 hot rebuilds!
      let suState = createInitialSimState(0x7401);
      suState = stepWith(suState, { command: { type: "start_new_game", seed: 0x7401 } }).state;
      suState = finalizeSimState({
        ...suState,
        meta: { ...suState.meta, pantry: { sunburst_tang: 10 } },
      });
      suState = stepWith(suState, { command: { type: "enter_sushi_prep" } }).state;
      suState = stepWith(suState, {
        command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_sunburst_tang", servings: 5, autoSupply: false },
      }).state;
      suState = stepWith(suState, { command: { type: "open_sushi_service" } }).state;
      hud.render(suState, DEFAULT_RENDER_SETTINGS, packReport, 120, false);
      const writesAfterSushiMount = layerEl.innerHtmlWrites;
      expect(writesAfterSushiMount).toBe(writesAfterMount + 1);

      for (let t = 0; t < 35; t++) {
        const activeQte =
          t < 18
            ? {
                kind: "pour_drink" as const,
                seatIndex: 0,
                customerId: 1,
                drink: "draft_beer" as const,
                fillRatio: Math.min(0.85, 0.1 + t * 0.04),
                foamRatio: Math.min(0.18, t * 0.008),
                pouring: true,
                released: false,
                settleElapsedSec: 0,
                totalElapsedSec: t * 0.02,
                maxAutoCheckSec: 4.5,
                preCheckDelaySec: 0.22,
              }
            : {
                kind: "grate_wasabi" as const,
                progress: Math.min(1, (t - 18) * 0.06),
                stepCooldownSec: 0,
                chargesAdded: 0,
                completed: false,
                exitDelaySec: 0,
                expectedDir: (t % 2 === 0 ? -1 : 1) as -1 | 1,
                rhythmStreak: t - 18,
              };
        suState = finalizeSimState({
          ...suState,
          tick: suState.tick + 1,
          sushi: {
            ...suState.sushi!,
            remainingTicks: Math.max(10, suState.sushi!.remainingTicks - 5),
            server: { ...suState.sushi!.server, stamina: Math.max(20, 100 - t * 2) },
            revenueGold: t * 25,
            activeQte,
          },
        });
        hud.render(suState, DEFAULT_RENDER_SETTINGS, packReport, 120, false);
      }
      expect(layerEl.innerHtmlWrites).toBe(writesAfterSushiMount);
      expect(layerEl.querySelector<MiniEl>('[data-sh="register"]')?.textContent).toContain("REGISTER");
      hud.dispose();
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
    }
  });

  it("maintains bit-for-bit twin-replay determinism across Sprint 3 procedural chunks, gadgets, charms, and boss gimmicks", () => {
    const runReplay = (): string => {
      let s = launchPreparedDive(0x33339999, {
        ownedFirearmIds: ["sniper_rifle"],
        equippedFirearmId: "sniper_rifle",
        weaponBlueprints: {
          [weaponTierKey("sniper_rifle")]: 3,
          "charm_own:fang_grip": 1,
          "charm_eq:fang_grip": 1,
          "charm_own:prism_carapace": 1,
          "charm_eq:prism_carapace": 1,
        },
      });
      const d = applyWorkshopLoadoutToDive(s.dive!, s.meta.gear);
      s = finalizeSimState({
        ...s,
        dive: {
          ...d,
          reserveFirearm: {
            weaponId: "sonar_ping",
            tier: 1,
            ammoInMag: 2,
            magCapacity: 2,
            reserveAmmo: 0,
            cooldownTicks: 0,
            reloadTicks: 0,
          },
        },
      });
      for (let i = 0; i < 80; i++) {
        s = stepWith(s, {
          moveX: i % 24 < 12 ? 0.65 : -0.65,
          moveY: 0.72,
          dashHeld: i % 16 < 5,
          primaryHeld: i >= 20 && i < 32,
          useGadgetPressed: i === 15,
        }).state;
      }
      return hashSimState(s);
    };

    const h1 = runReplay();
    const h2 = runReplay();
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{8}$/);
  });
});
