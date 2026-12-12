import { describe, expect, it } from "vitest";
import { ASSET_KEY_SET } from "../assets/manifest.js";
import {
  SHALLOWS_SPECIES,
  TUNING,
  WORKSHOP_CMD,
  deriveDiveStats,
  evaluateDepthPressure,
  getDockFishFilletSellPrice,
  getNextGearTier,
  getRecipeBySpeciesId,
  getTotalGearUpgradeGold,
} from "../data/index.js";
import {
  createInitialSimState,
  createNeutralInputFrame,
  finalizeSimState,
  hashSimState,
  stepSim,
  verifyShallowsReachability,
} from "./index.js";
import {
  DEFAULT_RENDER_SETTINGS,
  type DiveState,
  type InputFrame,
  type SimEvent,
  type SimState,
} from "../contracts/index.js";
import { ParticlesAndVfx } from "../render/ParticlesAndVfx.js";

function stepWith(state: SimState, partial: Partial<InputFrame>): { state: SimState; events: readonly SimEvent[] } {
  const input: InputFrame = { ...createNeutralInputFrame(state.tick + 1), ...partial };
  return stepSim(state, input);
}

function launchDayDive(seed = 0x20260209): SimState {
  let s = createInitialSimState(seed);
  s = stepWith(s, { command: { type: "start_new_game", seed } }).state;
  expect(s.phase).toBe("boat");
  s = stepWith(s, { command: { type: "launch_dive" } }).state;
  expect(s.phase).toBe("dive");
  expect(s.dive).not.toBeNull();
  expect(s.sushi).toBeNull();
  return s;
}

describe("Slice 2A deterministic dive simulation", () => {
  it("populates 10 Shallows fish species plus 1 Crimson Saw Shark with valid manifest keys and BFS reachability", () => {
    const fish = SHALLOWS_SPECIES.filter((s) => !s.isApexPredator);
    const sharks = SHALLOWS_SPECIES.filter((s) => s.isApexPredator);
    expect(fish.length).toBe(10);
    expect(sharks.length).toBe(1);
    for (const spec of SHALLOWS_SPECIES) {
      expect(ASSET_KEY_SET.has(spec.spriteKey)).toBe(true);
    }

    for (let i = 1; i <= 8; i++) {
      const s = launchDayDive(0x1000 + i * 97);
      const dive = s.dive!;
      const reach = verifyShallowsReachability(dive);
      expect(reach.ok, reach.reason).toBe(true);
      expect(dive.creatures.some((c) => c.speciesId === "crimson_saw_shark")).toBe(true);
      expect(dive.oxygenNodes.length).toBeGreaterThanOrEqual(4);
      expect(dive.escapePods.length).toBe(3);
      expect(dive.escapePods.some((p) => p.y < 50)).toBe(true);
      expect(dive.escapePods.some((p) => p.y >= 50 && p.y < 130)).toBe(true);
      expect(dive.escapePods.some((p) => p.y >= 130)).toBe(true);
      expect(dive.pickups.some((p) => p.kind === "ammo_box")).toBe(true);
      expect(dive.pickups.some((p) => p.kind === "weapon_crate")).toBe(true);
    }
  });

  it("simulates underwater drag inertia, dash boost with faster O2 burn, and depth pressure damage", () => {
    let normal = launchDayDive(777);
    let dashing = launchDayDive(777);

    // Move straight downward safely down central corridor for 40 ticks (0.8s)
    for (let i = 0; i < 40; i++) {
      normal = stepWith(normal, { moveY: 1 }).state;
      dashing = stepWith(dashing, { moveY: 1, dashHeld: true }).state;
    }

    expect(dashing.dive!.depthMeters).toBeGreaterThan(normal.dive!.depthMeters + 1.2);
    expect(dashing.dive!.diver.oxygen).toBeLessThan(normal.dive!.diver.oxygen - 1.0);

    // Release stick -> underwater inertia coasts forward while smoothly decelerating toward zero
    const speedAtRelease = normal.dive!.diver.vy;
    expect(speedAtRelease).toBeGreaterThan(3.0);
    normal = stepWith(normal, {}).state;
    expect(normal.dive!.diver.vy).toBeGreaterThan(0);
    expect(normal.dive!.diver.vy).toBeLessThan(speedAtRelease);
    for (let i = 0; i < 60; i++) {
      normal = stepWith(normal, {}).state;
    }
    expect(normal.dive!.diver.vy).toBe(0);

    // Diving past Lv.1 suit safe depth (40m) activates pressure tier and deals periodic O2 damage
    const deepDive: DiveState = {
      ...normal.dive!,
      depthMeters: 47,
      diver: { ...normal.dive!.diver, x: 0, y: 47, oxygen: 80, safeDepthMeters: 40 },
    };
    let deepState = finalizeSimState({ ...normal, dive: deepDive });
    const pressureEvents: SimEvent[] = [];
    for (let i = 0; i < 55; i++) {
      const res = stepWith(deepState, {});
      deepState = res.state;
      pressureEvents.push(...res.events);
    }
    expect(deepState.dive!.diver.pressureTier).toBe("danger");
    expect(pressureEvents.some((e) => e.type === "diver_damaged" && e.cause === "pressure")).toBe(true);
  });

  it("applies carry-weight overburden tiers without soft-locking upward ascent", () => {
    const base = launchDayDive(555);
    const heavyBag = [
      { uid: 900, kind: "fish_whole" as const, itemId: "skipjack_tuna", speciesId: "skipjack_tuna", quantity: 5, unitWeightKg: 5.0, starRank: 3 as const },
    ];
    const lightState = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 0, y: 20, weightKg: 0, overweightTier: 0 },
      },
    });
    const heavyState = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        bag: heavyBag,
        diver: { ...base.dive!.diver, x: 0, y: 20, weightKg: 25, cargoCapacityKg: 14, overweightLimitKg: 21, overweightTier: 2 },
      },
    });

    let ls = lightState;
    let hs = heavyState;
    for (let i = 0; i < 30; i++) {
      ls = stepWith(ls, { moveY: -1 }).state;
      hs = stepWith(hs, { moveY: -1 }).state;
    }
    const lightClimb = 20 - ls.dive!.diver.y;
    const heavyClimb = 20 - hs.dive!.diver.y;
    expect(heavyClimb).toBeGreaterThan(0.5);
    expect(heavyClimb).toBeLessThan(lightClimb * 0.55);
  });

  it("captures small fish in 3 stars via clean harpoon cast and reels struggling fish via QTE", () => {
    const base = launchDayDive(909);
    const target = {
      ...base.dive!.creatures[0]!,
      id: 500,
      speciesId: "amber_snapper",
      x: 3.4,
      y: 8.0,
      vx: 0,
      vy: 0,
      hp: 26, // Survives Lv.1 uncharged 16-dmg harpoon -> enters struggle QTE
      maxHp: 26,
      aiState: "patrol" as const,
      potentialStar: 3 as const,
      weightKg: 2.0,
    };
    let s = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 0, y: 8.0, aimAngleRad: 0, facing: 1 },
        creatures: [target],
      },
    });

    // Fire harpoon right along +X
    s = stepWith(s, { aimX: 1, aimY: 0, aimActive: true, primaryPressed: true }).state;
    expect(s.dive!.harpoon.phase).toBe("extending");

    // Advance until hooked -> struggle QTE activates, then tap repeatedly to reel capture
    let sawStruggle = false;
    let capturedEvent: Extract<SimEvent, { type: "creature_captured" }> | undefined;
    for (let i = 0; i < 120; i++) {
      const inStruggle = s.dive!.harpoon.phase === "struggle";
      if (inStruggle) sawStruggle = true;
      const res = stepWith(s, { qteTapPressed: inStruggle && i % 2 === 0 });
      s = res.state;
      const hit = res.events.find((e): e is Extract<SimEvent, { type: "creature_captured" }> => e.type === "creature_captured");
      if (hit) {
        capturedEvent = hit;
        break;
      }
    }

    expect(sawStruggle).toBe(true);
    expect(capturedEvent).toBeDefined();
    expect(capturedEvent!.speciesId).toBe("amber_snapper");
    expect(capturedEvent!.starRank).toBe(2);
    expect(s.dive!.catchesCount).toBe(1);
    expect(s.dive!.diver.weightKg).toBe(2);
  });

  it("triggers Crimson Saw Shark attack telegraph before lunging and handles rifle ammo + refill clam + escape pod", () => {
    const base = launchDayDive(1234);
    const shark = base.dive!.creatures.find((c) => c.speciesId === "crimson_saw_shark")!;
    let s = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 0, y: 34, oxygen: 40, maxOxygen: 100 },
        creatures: [{ ...shark, x: 6.5, y: 34, aiState: "patrol", aggroTargetActive: false }],
        oxygenNodes: [{ id: 801, kind: "clam", x: 0, y: 34, refillAmount: 45, cooldownTicks: 0 }],
        pickups: [{ id: 802, kind: "ammo_box", itemId: "ammo_pack", amount: 10, x: 0, y: 34, collected: false }],
      },
    });

    const first = stepWith(s, { weaponSwapPressed: true });
    s = first.state;
    expect(s.dive!.diver.oxygen).toBeGreaterThan(80);
    expect(s.dive!.primaryFirearm!.reserveAmmo).toBe(22);
    expect(s.dive!.activeSlot).toBe("firearm");
    expect(s.dive!.creatures[0]!.aiState).toBe("telegraph");

    // Fire starter rifle round
    s = stepWith(s, { aimX: 1, aimY: 0, aimActive: true, primaryPressed: true }).state;
    expect(s.dive!.primaryFirearm!.ammoInMag).toBe(5);

    // Wait through shark telegraph wind-up -> shifts into high-speed lunge charge
    for (let i = 0; i < 45; i++) {
      s = stepWith(s, {}).state;
      if (s.dive!.creatures[0]!.aiState === "charge") break;
    }
    expect(s.dive!.creatures[0]!.aiState).toBe("charge");

    // Extract via escape pod hold
    const pod = s.dive!.escapePods[0]!;
    s = finalizeSimState({
      ...s,
      dive: {
        ...s.dive!,
        creatures: [],
        diver: { ...s.dive!.diver, x: pod.x, y: pod.y },
      },
    });
    for (let i = 0; i < 70; i++) {
      s = stepWith(s, { interactHeld: true }).state;
      if (s.phase === "dive_summary") break;
    }
    expect(s.phase).toBe("dive_summary");
    expect(s.dive).toBeNull();
    expect(s.meta.lastDiveSummary?.exitReason).toBe("escape_pod");
  });

  it("purchases iDiver upgrades in boat intermission and advances evening stub cleanly to Day 2", () => {
    let s = createInitialSimState(42);
    s = stepWith(s, { command: { type: "start_new_game", seed: 42 } }).state;
    s = finalizeSimState({ ...s, meta: { ...s.meta, gold: 1100 } });

    for (const key of ["o2TankLevel", "cargoBoxLevel", "divingSuitLevel", "harpoonLevel"] as const) {
      const next = getNextGearTier(key, s.meta.gear[key])!;
      const beforeGold = s.meta.gold;
      const res = stepWith(s, { command: { type: "buy_gear_upgrade", key } });
      s = res.state;
      expect(s.meta.gear[key]).toBe(2);
      expect(s.meta.gold).toBe(beforeGold - next.costGold);
      expect(res.events.some((e) => e.type === "upgrade_purchased" && e.key === key)).toBe(true);
    }

    const stats = deriveDiveStats(s.meta.gear);
    expect(stats.maxOxygen).toBe(145);
    expect(stats.cargoCapacityKg).toBe(22);
    expect(stats.safeDepthMeters).toBe(80);
    expect(stats.harpoonDamage).toBe(24);

    // Transition into Slice 2B evening stub and advance cleanly to Day 2 morning
    s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
    expect(s.phase).toBe("sushi_prep");
    s = stepWith(s, { command: { type: "acknowledge_summary" } }).state;
    expect(s.phase).toBe("boat");
    expect(s.day).toBe(2);
    expect(s.timeOfDay).toBe("morning");
  });

  it("replays bit-for-bit identically via hashSimState() across 250 scripted fixed ticks", () => {
    const runReplay = (): string[] => {
      let s = launchDayDive(0xdeadbeef);
      const hashes: string[] = [s.stateHash];
      for (let t = 0; t < 250; t++) {
        const res = stepWith(s, {
          moveX: t % 80 < 40 ? 0.8 : -0.6,
          moveY: t < 150 ? 0.75 : -0.85,
          dashHeld: t % 35 < 12,
          aimX: t % 2 === 0 ? 1 : -1,
          aimY: 0.2,
          aimActive: t % 20 === 0,
          primaryPressed: t === 30 || t === 95,
          secondaryPressed: t === 60,
          weaponSwapPressed: t === 80 || t === 110,
          qteTapPressed: t % 4 === 0,
        });
        s = res.state;
        expect(s.stateHash).toBe(hashSimState(s));
        hashes.push(s.stateHash);
      }
      return hashes;
    };

    expect(runReplay()).toEqual(runReplay());
  });
});

describe("Sprint 1: dive feel, capture triangle, Salvage Drone, weapon integrity & Shallows fairness", () => {
  it("tracks passive cursor aim without blocking dash and cancels Harpoon QTE on Escape before opening Pause", () => {
    const base = launchDayDive(3101);
    const target = {
      ...base.dive!.creatures[0]!,
      id: 610,
      speciesId: "amber_snapper",
      x: 3.0,
      y: 8.0,
      vx: 0,
      vy: 0,
      hp: 26,
      maxHp: 26,
      aiState: "patrol" as const,
      potentialStar: 3 as const,
      weightKg: 2.0,
    };
    let s = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 0, y: 8.0, aimAngleRad: 0, facing: 1 },
        creatures: [target],
      },
    });

    // Passive cursor aim updates aimAngleRad without engaging aimActive or blocking dash
    const passiveRes = stepWith(s, { moveX: -1, moveY: 0, dashHeld: true, aimX: 0, aimY: 1, aimActive: false });
    expect(passiveRes.state.dive!.diver.aimAngleRad).toBeCloseTo(Math.PI / 2, 2);
    expect(passiveRes.state.dive!.diver.dashActive).toBe(true);
    expect(passiveRes.state.dive!.diver.dodgeBurstTicks).toBeGreaterThan(0);
    expect(passiveRes.state.dive!.diver.dodgeCooldownTicks).toBe(TUNING.diver.dodgeCooldownTicks);

    // Hook fish into Harpoon QTE struggle
    s = stepWith(s, { aimX: 1, aimY: 0, aimActive: true, primaryPressed: true }).state;
    for (let i = 0; i < 40; i++) {
      s = stepWith(s, {}).state;
      if (s.dive!.harpoon.phase === "struggle") break;
    }
    expect(s.dive!.harpoon.phase).toBe("struggle");

    // Pressing Escape during QTE cancels struggle WITHOUT pausing
    s = stepWith(s, { pausePressed: true, cancelPressed: true }).state;
    expect(s.paused).toBe(false);
    expect(s.dive!.harpoon.phase).toBe("retracting");
    expect(s.dive!.harpoon.struggle).toBeNull();

    // Second Escape now opens Pause cleanly
    s = stepWith(s, { pausePressed: true, cancelPressed: true }).state;
    expect(s.paused).toBe(true);
  });

  it("enforces the 1★/2★/3★ capture triangle and requires c.hp <= harpoonDamage * 1.5 before hooking large fish", () => {
    const base = launchDayDive(3102);

    // 1. Medium/large fish (skipjack_tuna, 44 HP) resists Lv.1 uncharged 16-dmg harpoon hook on hit 1 (44-16 = 28 > 24)
    const tuna = {
      ...base.dive!.creatures[0]!,
      id: 620,
      speciesId: "skipjack_tuna",
      x: 3.0,
      y: 12.0,
      vx: 0,
      vy: 0,
      hp: 44,
      maxHp: 44,
      aiState: "patrol" as const,
      potentialStar: 3 as const,
      weightKg: 4.8,
    };
    let s = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 0, y: 12.0, aimAngleRad: 0, facing: 1 },
        creatures: [tuna],
      },
    });
    let firstHitEv: Extract<SimEvent, { type: "harpoon_hit" }> | undefined;
    for (let i = 0; i < 15; i++) {
      const res = stepWith(s, { primaryPressed: i === 0, aimActive: true, aimX: 1, aimY: 0 });
      s = res.state;
      const ev = res.events.find((e): e is Extract<SimEvent, { type: "harpoon_hit" }> => e.type === "harpoon_hit");
      if (ev) {
        firstHitEv = ev;
        break;
      }
    }
    expect(firstHitEv).toBeDefined();
    expect(firstHitEv!.hooked).toBe(false);
    expect(s.dive!.creatures[0]!.hp).toBe(28);
    expect(s.dive!.harpoon.phase).toBe("retracting");

    // 2. Lethal firearm kill is strictly capped at 1★
    let rifle = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        activeSlot: "firearm",
        diver: { ...base.dive!.diver, x: 0, y: 12.0, aimAngleRad: 0, facing: 1 },
        creatures: [{ ...tuna, id: 621, speciesId: "sunburst_tang", hp: 10, maxHp: 14, weightKg: 1.1 }],
      },
    });
    let rifleCap: Extract<SimEvent, { type: "creature_captured" }> | undefined;
    for (let i = 0; i < 12; i++) {
      const res = stepWith(rifle, { primaryPressed: i === 0, aimActive: true, aimX: 1, aimY: 0 });
      rifle = res.state;
      rifleCap = res.events.find((e): e is Extract<SimEvent, { type: "creature_captured" }> => e.type === "creature_captured");
      if (rifleCap) break;
    }
    expect(rifleCap?.starRank).toBe(1);

    // 3. Tranq harpoon tip sleeps and reels live fish at 3★
    let tranq = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        activeSlot: "harpoon",
        harpoon: { ...base.dive!.harpoon, tip: "tranq" },
        diver: { ...base.dive!.diver, x: 0, y: 12.0, aimAngleRad: 0, facing: 1 },
        creatures: [{ ...tuna, id: 622, speciesId: "sunburst_tang", hp: 14, maxHp: 14, sleepMaxGauge: 30, weightKg: 1.1 }],
      },
    });
    let tranqCap: Extract<SimEvent, { type: "creature_captured" }> | undefined;
    for (let i = 0; i < 40; i++) {
      const res = stepWith(tranq, { primaryPressed: i === 0, aimActive: true, aimX: 1, aimY: 0 });
      tranq = res.state;
      tranqCap = res.events.find((e): e is Extract<SimEvent, { type: "creature_captured" }> => e.type === "creature_captured");
      if (tranqCap) break;
    }
    expect(tranqCap?.starRank).toBe(3);
  });

  it("wires Salvage Drone extraction (weight relief, sleeping apex 3★, rescue survival, zero duplication, zero-charge/empty guards)", () => {
    // Boat upgrade ladder supports salvageDroneLevel 1->3 (ore-gated at Lv.2-3), knifeLevel 2-3, and coral_carbine buy/upgrade
    let boat = createInitialSimState(3103);
    boat = stepWith(boat, { command: { type: "start_new_game", seed: 3103 } }).state;
    boat = finalizeSimState({
      ...boat,
      meta: {
        ...boat.meta,
        gold: 2500,
        pantry: { copper_ore: 1, iron_ore: 1, silver_ore: 1, amethyst_crystal: 1 },
      },
    });
    for (let lv = 1; lv <= 3; lv++) {
      boat = stepWith(boat, { command: { type: "buy_gear_upgrade", key: "salvageDroneLevel" } }).state;
      expect(boat.meta.gear.salvageDroneLevel).toBe(lv);
    }
    expect(boat.meta.pantry["copper_ore"]).toBeUndefined();
    expect(boat.meta.pantry["amethyst_crystal"]).toBeUndefined();
    expect(deriveDiveStats(boat.meta.gear).droneCalls).toBe(3);
    boat = stepWith(boat, { command: { type: "buy_gear_upgrade", key: "knifeLevel" } }).state;
    expect(boat.meta.gear.knifeLevel).toBe(2);
    boat = stepWith(boat, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.craftWeapon("coral_carbine") } }).state;
    expect(boat.meta.gear.ownedFirearmIds).toContain("coral_carbine");

    // Empty bag guard -> no charge lost
    let dive = stepWith(boat, { command: { type: "launch_dive" } }).state;
    expect(dive.dive!.droneExtractionsRemaining).toBe(3);
    const emptyTry = stepWith(dive, { droneExtractPressed: true });
    expect(emptyTry.state.dive!.droneExtractionsRemaining).toBe(3);
    expect(emptyTry.events.some((e) => e.type === "drone_extracted")).toBe(false);

    // Zero charges guard -> no negative charges
    const zeroState = finalizeSimState({
      ...dive,
      dive: {
        ...dive.dive!,
        droneExtractionsRemaining: 0,
        bag: [
          { uid: 701, kind: "fish_whole", itemId: "skipjack_tuna", speciesId: "skipjack_tuna", quantity: 1, unitWeightKg: 10, starRank: 2 },
        ],
      },
    });
    const zeroTry = stepWith(zeroState, { droneExtractPressed: true });
    expect(zeroTry.state.dive!.droneExtractionsRemaining).toBe(0);
    expect(zeroTry.events.some((e) => e.type === "drone_extracted")).toBe(false);

    // Extract sleeping apex shark at 3★, then extract heaviest weighted bag item to relieve overburden
    const shark = dive.dive!.creatures.find((c) => c.speciesId === "crimson_saw_shark")!;
    let loaded = finalizeSimState({
      ...dive,
      dive: {
        ...dive.dive!,
        droneExtractionsRemaining: 2,
        bag: [
          { uid: 710, kind: "fish_whole", itemId: "amber_snapper", speciesId: "amber_snapper", quantity: 1, unitWeightKg: 2.0, starRank: 2 },
          { uid: 711, kind: "fish_whole", itemId: "skipjack_tuna", speciesId: "skipjack_tuna", quantity: 1, unitWeightKg: 15.0, starRank: 3 },
          { uid: 712, kind: "fish_whole", itemId: "cobalt_sardine", speciesId: "cobalt_sardine", quantity: 1, unitWeightKg: 0.6, starRank: 1 },
        ],
        diver: {
          ...dive.dive!.diver,
          x: 0,
          y: 20,
          weightKg: 17.6,
          cargoCapacityKg: 14,
          overweightLimitKg: 21,
          overweightTier: 1,
        },
        creatures: [{ ...shark, x: 2.5, y: 20, aiState: "sleeping", potentialStar: 3 }],
      },
    });

    // Call 1 lifts sleeping Crimson Saw Shark directly to safe boat cargo at 3★ (0 weight added)
    const apexRes = stepWith(loaded, { droneExtractPressed: true });
    loaded = apexRes.state;
    expect(loaded.dive!.droneExtractionsRemaining).toBe(1);
    expect(apexRes.events.some((e) => e.type === "drone_extracted" && e.speciesId === "crimson_saw_shark" && e.starRank === 3)).toBe(true);
    expect(loaded.dive!.creatures[0]!.aiState).toBe("dead");

    const vfx = new ParticlesAndVfx();
    vfx.ingestEvents(loaded, apexRes.events, false);
    expect(vfx.active.some((a) => a === 1)).toBe(true);

    // Call 2 lifts heaviest carried cargo (skipjack_tuna 15 kg), dropping weightKg 17.6 -> 2.6 and overweightTier 1 -> 0
    const bagRes = stepWith(loaded, { droneExtractPressed: true });
    loaded = bagRes.state;
    expect(loaded.dive!.droneExtractionsRemaining).toBe(0);
    expect(loaded.dive!.diver.weightKg).toBe(2.6);
    expect(loaded.dive!.diver.overweightTier).toBe(0);
    expect(bagRes.events.some((e) => e.type === "overweight_changed" && e.tier === 0)).toBe(true);

    // Branch A: O2 blackout 1-Item Emergency Rescue keeps BOTH drone-extracted items PLUS 1 rescued carried item
    let blackout = finalizeSimState({
      ...loaded,
      dive: { ...loaded.dive!, diver: { ...loaded.dive!.diver, oxygen: 0.01 }, creatures: [] },
    });
    blackout = stepWith(blackout, {}).state;
    expect(blackout.dive!.exitReason).toBe("oxygen_depleted");
    const settledBlackout = stepWith(blackout, { command: { type: "select_rescue_item", uid: 710 } }).state;
    expect(settledBlackout.phase).toBe("dive_summary");
    const sum = settledBlackout.meta.lastDiveSummary!;
    expect(sum.droneExtractedCount).toBe(2);
    expect(sum.securedItems.map((i) => i.speciesId).sort()).toEqual([
      "amber_snapper",
      "crimson_saw_shark",
      "skipjack_tuna",
    ]);
    expect(sum.lostItemCount).toBe(1); // Only cobalt_sardine lost

    // Branch B: Normal surface return secures all 4 items with ZERO duplication
    let normalRet = finalizeSimState({
      ...loaded,
      dive: {
        ...loaded.dive!,
        depthMeters: 0.4,
        diver: { ...loaded.dive!.diver, x: 0, y: 0.4, surfaceHoldSec: 0.99 },
        creatures: [],
      },
    });
    normalRet = stepWith(normalRet, { interactHeld: true }).state;
    expect(normalRet.phase).toBe("dive_summary");
    expect(normalRet.meta.lastDiveSummary!.securedItems.length).toBe(4);
    expect(normalRet.meta.lastDiveSummary!.droneExtractedCount).toBe(2);
  });

  it("keeps dive weapon chests temporary, fires Tier-1 Shock chain at tipLevel 0, separates Burn/Poison/Stun, and aggros ambush prey on knife", () => {
    const base = launchDayDive(3104);

    // 1. Coral carbine crate is dive-only (never mutates meta.gear.ownedFirearmIds)
    const crateState = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 0, y: 20 },
        creatures: [],
        pickups: [{ id: 880, kind: "weapon_crate", itemId: "coral_carbine", amount: 35, x: 0, y: 20, collected: false }],
      },
    });
    const afterCrate = stepWith(crateState, {}).state;
    expect(afterCrate.dive!.primaryFirearm?.weaponId).toBe("coral_carbine");
    expect(afterCrate.meta.gear.ownedFirearmIds).not.toContain("coral_carbine");
    expect(afterCrate.meta.gear.equippedFirearmId).toBeNull();

    // 2. Dive-found Shock harpoon tip fires Tier-1 chain lightning even when tipLevel === 0
    const shockBase = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        activeSlot: "harpoon",
        harpoon: { ...base.dive!.harpoon, tip: "shock" },
        diver: { ...base.dive!.diver, x: 0, y: 10, aimAngleRad: 0, facing: 1 },
        creatures: [
          { ...base.dive!.creatures[0]!, id: 901, speciesId: "amber_snapper", x: 2.0, y: 10, vx: 0, vy: 0, hp: 50, maxHp: 50, aiState: "patrol" },
          { ...base.dive!.creatures[0]!, id: 902, speciesId: "amber_snapper", x: 4.0, y: 10, vx: 0, vy: 0, hp: 40, maxHp: 40, aiState: "patrol" },
        ],
      },
    });
    let sh = shockBase;
    for (let i = 0; i < 10; i++) {
      sh = stepWith(sh, { primaryPressed: i === 0, aimActive: true, aimX: 1, aimY: 0 }).state;
    }
    expect(sh.dive!.creatures.find((c) => c.id === 902)!.hp).toBe(32);

    // 3. Flame burn, Poison, and Stun timers remain strictly separated
    let dotState = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        activeSlot: "harpoon",
        harpoon: { ...base.dive!.harpoon, tip: "flame" },
        diver: { ...base.dive!.diver, x: 0, y: 20, aimAngleRad: 0, facing: 1 },
        creatures: [
          {
            ...base.dive!.creatures.find((c) => c.speciesId === "crimson_saw_shark")!,
            id: 903,
            x: 2.6,
            y: 20,
            vx: 0,
            vy: 0,
            hp: 110,
            maxHp: 110,
            stunTicks: 0,
            poisonTicks: 0,
            burnTicks: 0,
          },
        ],
      },
    });
    for (let i = 0; i < 6; i++) {
      dotState = stepWith(dotState, { primaryPressed: i === 0, aimActive: true, aimX: 1, aimY: 0 }).state;
    }
    const burnedShark = dotState.dive!.creatures[0]!;
    expect(burnedShark.burnTicks).toBeGreaterThan(0);
    expect(burnedShark.poisonTicks).toBe(0);
    expect(burnedShark.stunTicks).toBe(0);

    // 4. Knife slash aggros "ambush" predators (ember_moray)
    const moray = base.dive!.creatures.find((c) => c.speciesId === "ember_moray")!;
    const knifeState = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 0, y: 28, aimAngleRad: 0, facing: 1 },
        creatures: [{ ...moray, id: 904, x: 1.8, y: 28, vx: 0, vy: 0, aiState: "patrol", aggroTargetActive: false }],
      },
    });
    const afterKnife = stepWith(knifeState, { secondaryPressed: true, aimX: 1, aimY: 0, aimActive: true }).state;
    expect(afterKnife.dive!.creatures[0]!.aggroTargetActive).toBe(true);
    expect(afterKnife.dive!.creatures[0]!.aiState).not.toBe("flee");
  });

  it("enforces fair Lv.1 Shallows ecosystem pacing (50m suit, 34-48m shark, no patrol contact dmg, 40% telegraph lock, QTE break on hit)", () => {
    const base = launchDayDive(3105);
    expect(base.dive!.diver.safeDepthMeters).toBe(50);
    expect(evaluateDepthPressure(49.5, base.dive!.diver.safeDepthMeters).tier).toBe("safe");

    const sharkSpec = SHALLOWS_SPECIES.find((s) => s.id === "crimson_saw_shark")!;
    expect(sharkSpec.minDepthMeters).toBe(34);
    expect(sharkSpec.maxDepthMeters).toBe(48);

    // 1. Crimson Saw Shark deals ZERO contact damage during patrol (transitions to telegraph first)
    const shark = base.dive!.creatures.find((c) => c.speciesId === "crimson_saw_shark")!;
    const patrolOverlap = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 0, y: 38, oxygen: 100, invulnTicks: 0 },
        creatures: [{ ...shark, x: 0.4, y: 38, vx: 0, vy: 0, aiState: "patrol", aggroTargetActive: false }],
      },
    });
    const patrolRes = stepWith(patrolOverlap, {});
    expect(patrolRes.events.some((e) => e.type === "diver_damaged" && e.cause === "creature")).toBe(false);
    expect(patrolRes.state.dive!.creatures[0]!.aiState).toBe("telegraph");

    // 2. Predator lunge vector locks at 40% of telegraph elapsed (>= 0.45s locked dodge read)
    let tele = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 6, y: 38, oxygen: 100, invulnTicks: 0 },
        creatures: [
          {
            ...shark,
            x: 0,
            y: 38,
            vx: 0.01,
            vy: 0,
            aiState: "telegraph",
            stateTicks: TUNING.combat.sharkTelegraphTicks,
            aggroTargetActive: true,
          },
        ],
      },
    });
    // Advance past 40% elapsed (17 ticks of 42 -> 25 ticks = 0.50s remaining locked)
    for (let i = 0; i < 18; i++) {
      tele = stepWith(tele, {}).state;
    }
    const lockedVx = tele.dive!.creatures[0]!.vx;
    const lockedVy = tele.dive!.creatures[0]!.vy;
    expect(tele.dive!.creatures[0]!.stateTicks * 0.02).toBeGreaterThanOrEqual(0.45);
    // Diver dodges far upward during the locked window -> shark lunge vector must NOT re-aim
    tele = finalizeSimState({
      ...tele,
      dive: { ...tele.dive!, diver: { ...tele.dive!.diver, x: 0, y: 30 } },
    });
    tele = stepWith(tele, {}).state;
    expect(tele.dive!.creatures[0]!.vx).toBeCloseTo(lockedVx, 4);
    expect(tele.dive!.creatures[0]!.vy).toBeCloseTo(lockedVy, 4);

    // 3. Taking damage mid-Harpoon-QTE immediately breaks/releases struggle and applies invulnTicks
    const jelly = base.dive!.creatures.find((c) => c.speciesId === "glass_jelly")!;
    const fish = {
      ...base.dive!.creatures[0]!,
      id: 950,
      speciesId: "amber_snapper",
      x: 3.0,
      y: 12.0,
      vx: 0,
      vy: 0,
      hp: 10,
      maxHp: 22,
      aiState: "hooked" as const,
      potentialStar: 2 as const,
    };
    const midStruggle = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 0, y: 12, invulnTicks: 0, oxygen: 100 },
        harpoon: {
          ...base.dive!.harpoon,
          phase: "struggle",
          hookedCreatureId: 950,
          struggle: {
            kind: "tap",
            targetCreatureId: 950,
            gauge: 40,
            maxGauge: 100,
            drainPerSec: 20,
            pointerPos: 0.5,
            pointerDir: 1,
            expectedSide: -1,
            elapsedTicks: 5,
          },
        },
        creatures: [fish, { ...jelly, id: 951, x: 0.3, y: 12, vx: 0, vy: 0, aiState: "patrol" }],
      },
    });
    const hitDuringQte = stepWith(midStruggle, {});
    expect(hitDuringQte.events.some((e) => e.type === "diver_damaged")).toBe(true);
    expect(hitDuringQte.state.dive!.harpoon.phase).toBe("retracting");
    expect(hitDuringQte.state.dive!.harpoon.struggle).toBeNull();
    expect(hitDuringQte.state.dive!.diver.invulnTicks).toBe(TUNING.diver.invulnTicks);
  });
});

describe("Sprint 2A: no dock double-dip, 50% dock fish sell, and ~7,500g ore-gated gear ladder", () => {
  it("eliminates surfacing fish-gold double-dip while still paying salvaged relic/treasure bounties", () => {
    let s = launchDayDive(4101);
    s = finalizeSimState({
      ...s,
      meta: { ...s.meta, gold: 100 },
      dive: {
        ...s.dive!,
        depthMeters: 1.0,
        diver: { ...s.dive!.diver, x: 0, y: 1.0, surfaceHoldSec: 0.99 },
        bag: [
          {
            uid: 1,
            kind: "fish_whole",
            itemId: "skipjack_tuna",
            speciesId: "skipjack_tuna",
            quantity: 2,
            unitWeightKg: 4.8,
            starRank: 3,
          },
          {
            uid: 2,
            kind: "material",
            itemId: "copper_ore",
            speciesId: null,
            quantity: 2,
            unitWeightKg: 0.8,
            starRank: 2,
          },
          {
            uid: 3,
            kind: "material",
            itemId: "gold_coins",
            speciesId: null,
            quantity: 45,
            unitWeightKg: 0,
            starRank: 1,
          },
        ],
      },
    });
    for (let i = 0; i < 5; i++) {
      s = stepWith(s, { interactHeld: true }).state;
      if (s.phase === "dive_summary") break;
    }
    expect(s.phase).toBe("dive_summary");
    // Only the 45g treasure bounty is awarded at dock — 0g double-dip for fish kept in pantry!
    expect(s.meta.lastDiveSummary?.goldFound).toBe(45);
    expect(s.meta.gold).toBe(145);
    expect(s.meta.pantry["skipjack_tuna"]).toBeGreaterThanOrEqual(6);
    expect(s.meta.pantry["copper_ore"]).toBe(2);
  });

  it("supports optional 50% Boat Ledger dock fish liquidation without softlocking cash", () => {
    let s = createInitialSimState(4102);
    s = stepWith(s, { command: { type: "start_new_game", seed: 4102 } }).state;
    s = finalizeSimState({
      ...s,
      meta: { ...s.meta, gold: 0, pantry: { amber_snapper: 3 } },
    });

    const recipe = getRecipeBySpeciesId("amber_snapper")!;
    const unitSell = getDockFishFilletSellPrice("amber_snapper");
    expect(unitSell).toBe(Math.round((recipe.basePriceGold / recipe.filletsPerServing) * 0.5));

    // Sell 1 fillet -> awards exact 50% unit payout and leaves 2 fillets
    s = stepWith(s, {
      command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.sellPantryFish("amber_snapper", 1) },
    }).state;
    expect(s.meta.gold).toBe(unitSell);
    expect(s.meta.pantry["amber_snapper"]).toBe(2);
    expect(s.meta.lifetime.totalGoldEarned).toBe(unitSell);

    // Sell remaining 2 fillets -> cleans pantry key completely
    s = stepWith(s, {
      command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.sellPantryFish("amber_snapper", 10) },
    }).state;
    expect(s.meta.gold).toBe(unitSell * 3);
    expect(s.meta.pantry["amber_snapper"]).toBeUndefined();

    // Selling empty stock is a safe no-op
    const beforeGold = s.meta.gold;
    s = stepWith(s, {
      command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.sellPantryFish("amber_snapper", 1) },
    }).state;
    expect(s.meta.gold).toBe(beforeGold);
  });

  it("scales total iDiver gear tracks to ~7,500g and enforces ore sinks on Lv.3-5 upgrades", () => {
    const totalGearGold = getTotalGearUpgradeGold();
    expect(totalGearGold).toBeGreaterThanOrEqual(7000);
    expect(totalGearGold).toBeLessThanOrEqual(8000);

    let s = createInitialSimState(4103);
    s = stepWith(s, { command: { type: "start_new_game", seed: 4103 } }).state;
    s = finalizeSimState({
      ...s,
      meta: {
        ...s.meta,
        gold: 5000,
        gear: { ...s.meta.gear, o2TankLevel: 2, divingSuitLevel: 2 },
        pantry: {},
      },
    });

    // Lv.3 Air Tank requires copper_ore: 1 -> blocked without ore, zero gold deducted
    const goldBefore = s.meta.gold;
    const blocked = stepWith(s, { command: { type: "buy_gear_upgrade", key: "o2TankLevel" } });
    expect(blocked.state.meta.gear.o2TankLevel).toBe(2);
    expect(blocked.state.meta.gold).toBe(goldBefore);

    // Supply copper_ore: 2 -> Lv.3 Air Tank succeeds and consumes 1 copper_ore cleanly
    s = finalizeSimState({ ...s, meta: { ...s.meta, pantry: { copper_ore: 2 } } });
    const lv3Cost = getNextGearTier("o2TankLevel", 2)!.costGold;
    const bought = stepWith(s, { command: { type: "buy_gear_upgrade", key: "o2TankLevel" } });
    expect(bought.state.meta.gear.o2TankLevel).toBe(3);
    expect(bought.state.meta.gold).toBe(goldBefore - lv3Cost);
    expect(bought.state.meta.pantry["copper_ore"]).toBe(1);
  });
});
