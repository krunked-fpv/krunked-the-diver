import { describe, expect, it } from "vitest";
import { ASSET_KEY_SET } from "../assets/manifest.js";
import { SHALLOWS_SPECIES, deriveDiveStats, getNextGearTier } from "../data/index.js";
import {
  createInitialSimState,
  createNeutralInputFrame,
  finalizeSimState,
  hashSimState,
  stepSim,
  verifyShallowsReachability,
} from "./index.js";
import type { DiveState, InputFrame, SimEvent, SimState } from "../contracts/index.js";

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
    expect(capturedEvent!.starRank).toBe(3);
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
    s = finalizeSimState({ ...s, meta: { ...s.meta, gold: 400 } });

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
