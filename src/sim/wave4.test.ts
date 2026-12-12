import { describe, expect, it } from "vitest";
import { ASSET_KEY_SET } from "../assets/manifest.js";
import {
  DEFAULT_RENDER_SETTINGS,
  NIGHT_DIVE_PENALTY_SEC,
  SERVICE_AFTER_NIGHT_DIVE_SEC,
  SERVICE_DURATION_SEC,
  SIM_TICK_HZ,
  type DiveCreature,
  type DiveLootItem,
  type InputFrame,
  type SimEvent,
  type SimState,
} from "../contracts/index.js";
import {
  ALL_SPECIES,
  BOSS_SPECIES,
  DEPTHS_SPECIES,
  MEDIUM_DEPTH_SPECIES,
  NIGHT_REEF_SPECIES,
  SHALLOWS_SPECIES,
  SIGNATURE_RECIPES,
  SUSHI_RECIPES,
  TUNING,
  getRecipeBySpeciesId,
  getRecipeEnhanceFilletCost,
  getRecipePrice,
  getRecipeTaste,
} from "../data/index.js";
import { ParticlesAndVfx } from "../render/ParticlesAndVfx.js";
import {
  MANTIS_PULLEY,
  WOLF_EEL_ANCHORS,
  WOLF_EEL_EXPOSED_TAIL_TICKS,
  WOLF_EEL_SUCTION_DURATION_TICKS,
  computeBossDamage,
  computeOverweightSpeedMultiplier,
  createInitialSimState,
  createNeutralInputFrame,
  encodeBossMeta,
  finalizeSimState,
  getBossAttackKind,
  getBossDefinition,
  getBossWeakPoint,
  getDiveScooterFuel,
  getMantisPulleyState,
  getRecipeLevel,
  hashSimState,
  pickQuickReleaseBagItem,
  stepSim,
} from "./index.js";

function stepWith(
  state: SimState,
  partial: Partial<InputFrame>,
): { state: SimState; events: readonly SimEvent[] } {
  return stepSim(state, { ...createNeutralInputFrame(state.tick + 1), ...partial });
}

function startDive(seed = 0x44440001, suitLevel = 5): SimState {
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

function isolateBoss(
  speciesId: "boss_giant_squid" | "boss_wolf_eel" | "boss_mantis_shrimp",
  diverX: number,
  diverY: number,
  overrides: Partial<DiveCreature> = {},
): SimState {
  const base = startDive(0x884422, 5);
  const boss = base.dive!.creatures.find((c) => c.speciesId === speciesId)!;
  const def = getBossDefinition(speciesId)!;
  const placed: DiveCreature = {
    ...boss,
    x: def.lairAnchorX,
    y: def.lairAnchorY,
    vx: 0,
    vy: 0,
    facing: diverX >= def.lairAnchorX ? 1 : -1,
    aiState: "patrol",
    stateTicks: 0,
    aggroTargetActive: true,
    sleepGauge: encodeBossMeta(1, 0),
    sleepMaxGauge: MANTIS_PULLEY.baseSleepMax,
    ...overrides,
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
        oxygen: 350,
        maxOxygen: 350,
        invulnTicks: 0,
      },
      creatures: [placed],
      projectiles: [],
      pickups: [],
      oxygenNodes: [],
      currentZones: [],
    },
  });
}

describe("Wave 4 parity: 31-species sushi catalog", () => {
  it("covers all 35 Blue Hole species (11 Shallows, 9 Medium, 8 Depths, 3 Boss cuts, 4 Nocturnal) plus 6 Signature Platters", () => {
    expect(SHALLOWS_SPECIES.length + MEDIUM_DEPTH_SPECIES.length + DEPTHS_SPECIES.length + BOSS_SPECIES.length).toBe(31);
    expect(NIGHT_REEF_SPECIES.length).toBe(4);
    expect(ALL_SPECIES.length).toBe(35);
    expect(SIGNATURE_RECIPES.length).toBe(6);
    expect(SUSHI_RECIPES.length).toBe(41);

    const recipeIds = new Set<string>();
    const speciesIds = new Set<string>();

    for (const species of ALL_SPECIES) {
      const recipe = getRecipeBySpeciesId(species.id);
      expect(recipe, `Missing SUSHI_RECIPES entry for species ${species.id}`).toBeDefined();
      expect(recipeIds.has(recipe!.id)).toBe(false);
      expect(speciesIds.has(recipe!.speciesId)).toBe(false);
      recipeIds.add(recipe!.id);
      speciesIds.add(recipe!.speciesId);
      expect(ASSET_KEY_SET.has(recipe!.spriteKey)).toBe(true);
      expect(recipe!.basePriceGold).toBeGreaterThan(0);
      expect(recipe!.baseTaste).toBeGreaterThan(0);
      expect(recipe!.cookDurationSec).toBeGreaterThan(0);

      // Verify each recipe can be enhanced to Lv.2 and queued & opened in Night Sushi service
      const enhanceCost = getRecipeEnhanceFilletCost(recipe!, 1)!;
      let s = createInitialSimState(1001);
      s = stepWith(s, { command: { type: "start_new_game", seed: 1001 } }).state;
      s = finalizeSimState({
        ...s,
        meta: { ...s.meta, pantry: { [species.id]: enhanceCost + recipe!.filletsPerServing * 2 } },
      });
      s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
      const enhanced = stepWith(s, { command: { type: "enhance_recipe", recipeId: recipe!.id } });
      s = enhanced.state;
      expect(getRecipeLevel(s.meta, recipe!.id)).toBe(2);
      expect(enhanced.events.some((e) => e.type === "recipe_updated" && e.recipeId === recipe!.id && e.newLevel === 2)).toBe(true);

      s = stepWith(s, {
        command: { type: "set_menu_slot", slotIndex: 0, recipeId: recipe!.id, servings: 1, autoSupply: false },
      }).state;
      expect(s.sushi!.menu[0]!.recipeId).toBe(recipe!.id);
      expect(s.sushi!.menu[0]!.unitPriceGold).toBe(getRecipePrice(recipe!, 2));
      expect(s.sushi!.menu[0]!.tasteValue).toBe(getRecipeTaste(recipe!, 2));

      s = stepWith(s, { command: { type: "open_sushi_service" } }).state;
      expect(s.phase).toBe("sushi_service");
    }

    // Also serve a Deep Cavern Boss trophy cut end-to-end to verify plate lookup and gold payout
    const mantisRecipe = getRecipeBySpeciesId("boss_mantis_shrimp")!;
    let svc = createInitialSimState(2026);
    svc = stepWith(svc, { command: { type: "start_new_game", seed: 2026 } }).state;
    svc = finalizeSimState({ ...svc, meta: { ...svc.meta, pantry: { boss_mantis_shrimp: 3 } } });
    svc = stepWith(svc, { command: { type: "enter_sushi_prep" } }).state;
    svc = stepWith(svc, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: mantisRecipe.id, servings: 2, autoSupply: false },
    }).state;
    svc = stepWith(svc, { command: { type: "open_sushi_service" } }).state;
    const seat0 = svc.sushi!.seats[0]!;
    svc = finalizeSimState({
      ...svc,
      sushi: {
        ...svc.sushi!,
        server: {
          ...svc.sushi!.server,
          x: seat0.x,
          tray: [{ kind: "dish", recipeOrDrinkId: mantisRecipe.id, taste: mantisRecipe.baseTaste, priceGold: mantisRecipe.basePriceGold }],
        },
        customers: [
          {
            id: 77,
            archetypeId: "guest_a",
            tierLevel: 3,
            seatIndex: 0,
            x: seat0.x,
            state: "waiting_food",
            stateTimerSec: 1,
            maxWaitSec: 34,
            angerTimerSec: 0,
            maxAngerSec: 6,
            wantsDrink: null,
            drinkServedGrade: null,
            orderedRecipeId: mantisRecipe.id,
            likesRollReady: false,
            satisfaction: 1,
            isPartyGuest: false,
          },
        ],
      },
    });
    const served = stepWith(svc, { interactPressed: true });
    expect(served.state.sushi!.dishesServed).toBe(1);
    expect(served.state.sushi!.revenueGold).toBe(mantisRecipe.basePriceGold);
    expect(served.events.some((e) => e.type === "dish_served" && e.recipeId === mantisRecipe.id)).toBe(true);
  });
});

describe("Wave 4 parity: O2-as-HP, 1-item rescue, overburden curve, quick-release & temporary pickups", () => {
  it("applies O2 loss, knockback, hitstun, VFX red pulse, integer i-frames, and allows a second hit after i-frames expire", () => {
    expect(Number.isInteger(TUNING.diver.invulnTicks)).toBe(true);
    const base = startDive(0x1111, 5);
    const jelly = base.dive!.creatures.find((c) => c.speciesId === "glass_jelly")!;
    let s = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 0, y: 20, vx: 0, vy: 0, oxygen: 200, maxOxygen: 350, invulnTicks: 0 },
        creatures: [{ ...jelly, x: 0.4, y: 20, vx: 0, vy: 0, aiState: "patrol" }],
        currentZones: [],
      },
    });

    const hit1 = stepWith(s, {});
    s = hit1.state;
    const dmg1 = hit1.events.find((e): e is Extract<SimEvent, { type: "diver_damaged" }> => e.type === "diver_damaged");
    expect(dmg1).toBeDefined();
    expect(dmg1!.amount).toBe(8);
    expect(s.dive!.diver.oxygen).toBeLessThan(192.1);
    expect(s.dive!.diver.invulnTicks).toBe(TUNING.diver.invulnTicks);
    expect(s.dive!.diver.action).toBe("hitstun");
    expect(s.dive!.diver.vx).toBeLessThan(-5);

    const vfx = new ParticlesAndVfx();
    vfx.ingestEvents(s, hit1.events, false);
    expect(vfx.getDamagePulse()).toBeGreaterThanOrEqual(0.95);
    vfx.update(0.25, s, 0, 20, DEFAULT_RENDER_SETTINGS);
    expect(vfx.getDamagePulse()).toBeLessThan(0.5);

    // Wait out hitstop and verify diver is protected while i-frames are active
    for (let i = 0; i < 12; i++) {
      s = stepWith(s, {}).state;
    }
    expect(s.dive!.diver.invulnTicks).toBeGreaterThan(0);
    s = finalizeSimState({
      ...s,
      dive: {
        ...s.dive!,
        creatures: [{ ...s.dive!.creatures[0]!, x: s.dive!.diver.x, y: s.dive!.diver.y }],
      },
    });
    const blocked = stepWith(s, {});
    expect(blocked.events.some((e) => e.type === "diver_damaged")).toBe(false);

    // Finish remaining i-frames; invulnTicks must reach exact 0 (never -0.5) and permit hit #2
    const remaining = blocked.state.dive!.diver.invulnTicks;
    s = blocked.state;
    for (let i = 0; i < remaining; i++) {
      s = stepWith(s, {}).state;
    }
    expect(s.dive!.diver.invulnTicks).toBe(0);
    s = finalizeSimState({
      ...s,
      dive: {
        ...s.dive!,
        creatures: [{ ...s.dive!.creatures[0]!, x: s.dive!.diver.x + 0.2, y: s.dive!.diver.y }],
      },
    });
    const hit2 = stepWith(s, {});
    expect(hit2.events.some((e) => e.type === "diver_damaged" && e.cause === "creature")).toBe(true);
  });

  it("pauses on O2 blackout with 2+ catches so the player selects which 1 item to rescue", () => {
    const base = startDive(0x2222, 5);
    const bag: DiveLootItem[] = [
      { uid: 501, kind: "fish_whole", itemId: "cobalt_sardine", speciesId: "cobalt_sardine", quantity: 1, unitWeightKg: 0.5, starRank: 1 },
      { uid: 502, kind: "fish_whole", itemId: "royal_coelacanth", speciesId: "royal_coelacanth", quantity: 1, unitWeightKg: 9.8, starRank: 3 },
      { uid: 503, kind: "material", itemId: "gold_coins", speciesId: null, quantity: 100, unitWeightKg: 0, starRank: 1 },
    ];
    let s = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        bag,
        diver: { ...base.dive!.diver, x: 0, y: 20, oxygen: 0.01 },
        creatures: [],
      },
    });

    // O2 hits 0 -> frozen blackout rescue state waiting for explicit player choice
    s = stepWith(s, {}).state;
    expect(s.phase).toBe("dive");
    expect(s.dive!.exitReason).toBe("oxygen_depleted");
    expect(s.dive!.diver.action).toBe("blackout");

    // Stepping neutral ticks keeps blackout modal frozen cleanly
    const frozenPos = s.dive!.diver.y;
    s = stepWith(s, { moveY: -1 }).state;
    expect(s.phase).toBe("dive");
    expect(s.dive!.diver.y).toBe(frozenPos);

    // Choose the lower-value cobalt_sardine (uid 501) -> settles keeping strictly uid 501
    const chosen = stepWith(s, { command: { type: "select_rescue_item", uid: 501 } }).state;
    expect(chosen.phase).toBe("dive_summary");
    expect(chosen.dive).toBeNull();
    expect(chosen.meta.lastDiveSummary!.securedItems.map((i) => i.uid)).toEqual([501]);
    expect(chosen.meta.lastDiveSummary!.lostItemCount).toBe(1);
    expect(chosen.meta.pantry["cobalt_sardine"]).toBe(1);
    expect(chosen.meta.pantry["royal_coelacanth"]).toBeUndefined();

    // Auto-settles immediately when carrying 1 or fewer non-gold items
    let single = finalizeSimState({
      ...base,
      dive: { ...base.dive!, bag: [bag[0]!], diver: { ...base.dive!.diver, x: 0, y: 20, oxygen: 0.01 }, creatures: [] },
    });
    single = stepWith(single, {}).state;
    expect(single.phase).toBe("dive_summary");
    expect(single.meta.lastDiveSummary!.securedItems.map((i) => i.uid)).toEqual([501]);
  });

  it("scales swim slowdown progressively past cargo kg limit and supports quick-release drop (preserving relics)", () => {
    const cap = 14;
    const limit = 21;
    const m0 = computeOverweightSpeedMultiplier(14, cap, limit);
    const m1 = computeOverweightSpeedMultiplier(15.5, cap, limit);
    const m2 = computeOverweightSpeedMultiplier(19.5, cap, limit);
    const m3 = computeOverweightSpeedMultiplier(22, cap, limit);
    const m4 = computeOverweightSpeedMultiplier(28, cap, limit);
    expect(m0).toBe(1);
    expect(m1).toBeLessThan(m0);
    expect(m2).toBeLessThan(m1);
    expect(m3).toBeLessThan(m2);
    expect(m4).toBeLessThan(m3);
    expect(m4).toBeGreaterThanOrEqual(TUNING.overweight.tier2MinSpeedMultiplier);

    const bag: DiveLootItem[] = [
      { uid: 601, kind: "relic", itemId: "kraken_eye_tentacle", speciesId: null, quantity: 1, unitWeightKg: 12, starRank: 3 },
      { uid: 602, kind: "fish_whole", itemId: "sunburst_tang", speciesId: "sunburst_tang", quantity: 1, unitWeightKg: 1.5, starRank: 2 },
      { uid: 603, kind: "fish_whole", itemId: "skipjack_tuna", speciesId: "skipjack_tuna", quantity: 1, unitWeightKg: 9.0, starRank: 3 },
    ];
    expect(pickQuickReleaseBagItem(bag)?.uid).toBe(603);

    const base = startDive(0x3333, 5);
    let s = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        bag,
        diver: { ...base.dive!.diver, x: 0, y: 20, weightKg: 22.5, cargoCapacityKg: 14, overweightLimitKg: 21, overweightTier: 2 },
        creatures: [],
        currentZones: [],
      },
    });
    const events: SimEvent[] = [];
    for (let i = 0; i <= TUNING.overweight.quickReleaseHoldTicks + 1; i++) {
      const res = stepWith(s, { discardHeld: true });
      s = res.state;
      events.push(...res.events);
      if (s.dive!.bag.length < bag.length) break;
    }
    expect(s.dive!.bag.map((i) => i.uid)).toEqual([601, 602]);
    expect(s.dive!.diver.weightKg).toBe(13.5);
    expect(s.dive!.diver.overweightTier).toBe(0);
    expect(events.some((e) => e.type === "overweight_changed" && e.tier === 0)).toBe(true);

    // Direct quick-release command drops the requested negative uid immediately
    const dropped = stepWith(s, { command: { type: "select_rescue_item", uid: -602 } }).state;
    expect(dropped.dive!.bag.map((i) => i.uid)).toEqual([601]);
  });

  it("equips dive-only Sea Scooter and elemental harpoon tip chests without mutating permanent meta.gear", () => {
    const base = startDive(0x4444, 5);
    const scooterWorld = base.dive!.pickups.some((p) => p.kind === "weapon_crate" && p.itemId === TUNING.scooter.itemId);
    const tipKinds = new Set(base.dive!.pickups.filter((p) => p.kind === "harpoon_tip").map((p) => p.itemId));
    expect(scooterWorld).toBe(true);
    expect(tipKinds.has("shock")).toBe(true);
    expect(tipKinds.has("poison")).toBe(true);
    expect(tipKinds.has("flame")).toBe(true);
    expect(tipKinds.has("tranq")).toBe(true);

    let plain = finalizeSimState({
      ...base,
      dive: { ...base.dive!, diver: { ...base.dive!.diver, x: 0, y: 20, oxygen: 200 }, creatures: [], pickups: [], currentZones: [] },
    });
    let boosted = finalizeSimState({
      ...base,
      dive: {
        ...base.dive!,
        diver: { ...base.dive!.diver, x: 0, y: 20, oxygen: 200 },
        creatures: [],
        currentZones: [],
        pickups: [
          { id: 7001, kind: "weapon_crate", itemId: TUNING.scooter.itemId, amount: 55, x: 0, y: 20, collected: false },
          { id: 7002, kind: "harpoon_tip", itemId: "flame", amount: 1, x: 0, y: 20, collected: false },
          { id: 7003, kind: "o2_tank", itemId: "o2_reserve", amount: 50, x: 0, y: 20, collected: false },
        ],
      },
    });
    boosted = stepWith(boosted, {}).state;
    expect(boosted.dive!.harpoon.tip).toBe("flame");
    expect(boosted.dive!.diver.oxygen).toBeGreaterThan(245);
    expect(getDiveScooterFuel(boosted.dive!).active).toBe(true);
    expect(boosted.meta.gear.ownedFirearmIds).not.toContain(TUNING.scooter.itemId);
    expect(boosted.meta.gear.weaponBlueprints["equipped_tip"]).toBeUndefined();

    // Cruise movement with scooter outpaces normal swim speed and burns fuel only while moving
    const fuelBeforeIdle = getDiveScooterFuel(boosted.dive!).remainingTicks;
    boosted = stepWith(boosted, {}).state;
    expect(getDiveScooterFuel(boosted.dive!).remainingTicks).toBe(fuelBeforeIdle);

    for (let i = 0; i < 35; i++) {
      plain = stepWith(plain, { moveY: 1 }).state;
      boosted = stepWith(boosted, { moveY: 1 }).state;
    }
    expect(boosted.dive!.diver.y).toBeGreaterThan(plain.dive!.diver.y + 0.8);
    expect(getDiveScooterFuel(boosted.dive!).remainingTicks).toBe(fuelBeforeIdle - 35);

    // Exhaust remaining fuel -> scooter clears cleanly
    for (let i = 0; i < 20; i++) {
      boosted = stepWith(boosted, { moveY: 1 }).state;
    }
    expect(getDiveScooterFuel(boosted.dive!).active).toBe(false);

    // Starting a new dive resets temporary tip back to Workshop default ("steel")
    const freshDive = startDive(0x4445, 5);
    expect(freshDive.dive!.harpoon.tip).toBe("steel");
    expect(getDiveScooterFuel(freshDive.dive!).active).toBe(false);
  });
});

describe("Wave 4 parity: signature gimmicks for Giant Squid, Wolf Eel, and Mantis Shrimp", () => {
  it("flares Giant Squid's glowing eyeball weak point to a wider 2.0x crit window during post-barrage cooldown", () => {
    const s = isolateBoss("boss_giant_squid", -6.5, 158.5);
    const patrol = s.dive!.creatures[0]!;
    const cooldown: DiveCreature = { ...patrol, aiState: "bite_cooldown" };
    const wpPatrol = getBossWeakPoint(patrol);
    const wpCool = getBossWeakPoint(cooldown);
    expect(wpCool.radius).toBeGreaterThan(wpPatrol.radius);
    const coolCrit = computeBossDamage(cooldown, wpCool.x, wpCool.y, 40, { isHarpoon: true, isShockTip: false });
    const coolBody = computeBossDamage(cooldown, cooldown.x - 1.5, cooldown.y + 1.8, 40, { isHarpoon: true, isShockTip: false });
    expect(coolCrit.hitWeakPoint).toBe(true);
    expect(coolCrit.damage).toBe(80);
    expect(coolCrit.damage).toBeGreaterThan(coolBody.damage * 2);
  });

  it("pulls unanchored divers during Wolf Eel suction, neutralizes pull when anchored, then exposes the rear tail", () => {
    const anchor = WOLF_EEL_ANCHORS[0]!;
    expect(getBossAttackKind("boss_wolf_eel", 2)).toBe("suction_pull");

    let unanchored = isolateBoss("boss_wolf_eel", anchor.x, anchor.y, {
      aiState: "charge",
      stateTicks: WOLF_EEL_SUCTION_DURATION_TICKS,
      sleepGauge: encodeBossMeta(1, 2),
      facing: -1,
    });
    let anchored = isolateBoss("boss_wolf_eel", anchor.x, anchor.y, {
      aiState: "charge",
      stateTicks: WOLF_EEL_SUCTION_DURATION_TICKS,
      sleepGauge: encodeBossMeta(1, 2),
      facing: -1,
    });

    for (let i = 0; i < 45; i++) {
      unanchored = stepWith(unanchored, { interactHeld: false }).state;
      anchored = stepWith(anchored, { interactHeld: true }).state;
    }
    const bossX = unanchored.dive!.creatures[0]!.x;
    expect(Math.abs(bossX - unanchored.dive!.diver.x)).toBeLessThan(Math.abs(bossX - anchor.x) - 1.5);
    expect(Math.abs(anchored.dive!.diver.x - anchor.x)).toBeLessThan(0.25);

    // Finish suction duration -> transitions into bite_cooldown exposing rear tail for 2.0x crit
    for (let i = 0; i < WOLF_EEL_SUCTION_DURATION_TICKS; i++) {
      anchored = stepWith(anchored, { interactHeld: true }).state;
      if (anchored.dive!.creatures[0]!.aiState === "bite_cooldown") break;
    }
    const recovered = anchored.dive!.creatures[0]!;
    expect(recovered.aiState).toBe("bite_cooldown");
    expect(recovered.stateTicks).toBe(WOLF_EEL_EXPOSED_TAIL_TICKS);
    const tailWp = getBossWeakPoint(recovered);
    expect((tailWp.x - recovered.x) * recovered.facing).toBeLessThan(0);
    const tailCrit = computeBossDamage(recovered, tailWp.x, tailWp.y, 40, { isHarpoon: true, isShockTip: false });
    expect(tailCrit.hitWeakPoint).toBe(true);
    expect(tailCrit.damage).toBe(80);
  });

  it("drops the hanging wrecking-ball pulley to smash and stun Mantis Shrimp and starts winch cooldown", () => {
    let s = isolateBoss("boss_mantis_shrimp", MANTIS_PULLEY.x - 1.0, MANTIS_PULLEY.y, { facing: -1 });
    const startHp = s.dive!.creatures[0]!.hp;
    expect(getMantisPulleyState(s.dive!.creatures[0]!).ready).toBe(true);

    const triggered = stepWith(s, { interactPressed: true });
    s = triggered.state;
    const boss = s.dive!.creatures[0]!;
    expect(boss.hp).toBe(startHp - MANTIS_PULLEY.damage);
    expect(boss.aiState).toBe("stunned");
    expect(boss.stunTicks).toBe(MANTIS_PULLEY.stunTicks - 1);
    expect(getMantisPulleyState(boss).ready).toBe(false);
    expect(getMantisPulleyState(boss).cooldownTicks).toBe(MANTIS_PULLEY.cooldownTicks - 1);

    // Stunned Mantis Shrimp takes 1.8x critical damage even from the front
    const frontHit = computeBossDamage(boss, boss.x + boss.facing * 2.0, boss.y, 50, {
      isHarpoon: true,
      isShockTip: false,
    });
    expect(frontHit.deflected).toBe(false);
    expect(frontHit.hitWeakPoint).toBe(true);
    expect(frontHit.damage).toBe(90);

    // Shooting the pulley latch with a firearm also triggers the drop cleanly
    let shot = isolateBoss("boss_mantis_shrimp", MANTIS_PULLEY.x - 4.0, MANTIS_PULLEY.y, { facing: -1 });
    shot = finalizeSimState({ ...shot, dive: { ...shot.dive!, activeSlot: "firearm" } });
    shot = stepWith(shot, { aimX: 1, aimY: 0, aimActive: true, primaryPressed: true }).state;
    for (let i = 0; i < 12; i++) {
      shot = stepWith(shot, {}).state;
      if (!getMantisPulleyState(shot.dive!.creatures[0]!).ready) break;
    }
    expect(getMantisPulleyState(shot.dive!.creatures[0]!).ready).toBe(false);
    expect(shot.dive!.creatures[0]!.aiState).toBe("stunned");
  });
});

describe("Wave 4 parity: Night Sushi unsold menu waste, optional Night Dive & clean staff AI handoffs", () => {
  it("wastes unsold non-auto-supply menu stock at closing time while returning the single trailing auto-supply refill", () => {
    let s = createInitialSimState(6060);
    s = stepWith(s, { command: { type: "start_new_game", seed: 6060 } }).state;
    s = finalizeSimState({
      ...s,
      meta: { ...s.meta, pantry: { sunburst_tang: 5, amber_snapper: 5 } },
    });
    s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
    // Slot 0: 4 manual servings (autoSupply OFF) -> 4 wasted if unsold
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_sunburst_tang", servings: 4, autoSupply: false },
    }).state;
    // Slot 1: 1 serving + autoSupply ON (4 remaining in cold pantry)
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 1, recipeId: "sushi_amber_snapper", servings: 1, autoSupply: true },
    }).state;
    s = stepWith(s, { command: { type: "open_sushi_service" } }).state;

    // Simulate 1 amber_snapper already sold and replaced by auto-supply (pantry dropped 4 -> 3, bar holds 1)
    s = finalizeSimState({
      ...s,
      meta: { ...s.meta, pantry: { ...s.meta.pantry, amber_snapper: 3 } },
      sushi: {
        ...s.sushi!,
        menu: s.sushi!.menu.map((slot) =>
          slot.slotIndex === 1 ? { ...slot, soldServings: 1, stockedServings: 1 } : slot,
        ),
      },
    });
    const closed = stepWith(s, { command: { type: "acknowledge_summary" } }).state;
    expect(closed.phase).toBe("night_summary");
    expect(closed.meta.lastNightSummary!.dishesWasted).toBe(4);
    expect(closed.meta.pantry["sunburst_tang"]).toBe(1);
    expect(closed.meta.pantry["amber_snapper"]).toBe(4);
  });

  it("allows one optional Night Dive from sushi_prep, refunds slotted prep stock, and trims service from 90s to 54s", () => {
    let s = createInitialSimState(7070);
    s = stepWith(s, { command: { type: "start_new_game", seed: 7070 } }).state;
    s = finalizeSimState({ ...s, meta: { ...s.meta, pantry: { coral_clown: 4 } } });
    s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
    expect(s.sushi!.totalTicks).toBe(SERVICE_DURATION_SEC * SIM_TICK_HZ);

    // Slot 2 fillets before opting into Night Dive -> must refund safely into pantry
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_coral_clown", servings: 2, autoSupply: false },
    }).state;
    expect(s.meta.pantry["coral_clown"]).toBe(2);

    s = stepWith(s, { command: { type: "launch_dive" } }).state;
    expect(s.phase).toBe("dive");
    expect(s.dive!.isNightDive).toBe(true);
    expect(s.nightDiveUsedToday).toBe(true);
    expect(s.meta.pantry["coral_clown"]).toBe(4);

    // Surface cleanly from the Night Dive -> returns to sushi_prep with trimmed shift
    s = finalizeSimState({
      ...s,
      dive: { ...s.dive!, depthMeters: 0.4, diver: { ...s.dive!.diver, x: 0, y: 0.4, surfaceHoldSec: 0.99 } },
    });
    s = stepWith(s, { interactHeld: true }).state;
    expect(s.phase).toBe("dive_summary");
    s = stepWith(s, { command: { type: "acknowledge_summary" } }).state;
    expect(s.phase).toBe("sushi_prep");
    expect(s.sushi!.totalTicks).toBe(SERVICE_AFTER_NIGHT_DIVE_SEC * SIM_TICK_HZ);
    expect(SERVICE_DURATION_SEC - s.sushi!.totalTicks / SIM_TICK_HZ).toBe(NIGHT_DIVE_PENALTY_SEC);

    // Second Night Dive on the same evening is refused
    const blocked = stepWith(s, { command: { type: "launch_dive" } }).state;
    expect(blocked.phase).toBe("sushi_prep");
  });

  it("assigns distinct customers to sibling hall staff on orphaned pass plates without double-claiming or premature waste", () => {
    let s = createInitialSimState(8080);
    s = stepWith(s, { command: { type: "start_new_game", seed: 8080 } }).state;
    s = finalizeSimState({
      ...s,
      meta: {
        ...s.meta,
        pantry: { sunburst_tang: 4 },
        staff: [
          { staffId: "staff_hana", level: 3, assignment: "hall", dispatchDaysRemaining: 0 },
          { staffId: "staff_ren", level: 3, assignment: "hall", dispatchDaysRemaining: 0 },
        ],
      },
    });
    s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_sunburst_tang", servings: 2, autoSupply: false },
    }).state;
    s = stepWith(s, { command: { type: "open_sushi_service" } }).state;

    // Two orphaned plates (stale targetCustomerId 998/999) but ONLY ONE waiting guest (id 10)
    const seat0 = s.sushi!.seats[0]!;
    s = finalizeSimState({
      ...s,
      sushi: {
        ...s.sushi!,
        hallStaff: s.sushi!.hallStaff.map((m, idx) => ({ ...m, x: -4 + idx, task: "idle", taskTargetId: null, carrying: null })),
        passPlates: [
          { id: 101, recipeId: "sushi_sunburst_tang", targetCustomerId: 998, taste: 30, priceGold: 26, freshTicksRemaining: 900 },
          { id: 102, recipeId: "sushi_sunburst_tang", targetCustomerId: 999, taste: 30, priceGold: 26, freshTicksRemaining: 900 },
        ],
        customers: [
          {
            id: 10,
            archetypeId: "guest_a",
            tierLevel: 1,
            seatIndex: 0,
            x: seat0.x,
            state: "waiting_food",
            stateTimerSec: 2,
            maxWaitSec: 34,
            angerTimerSec: 0,
            maxAngerSec: 6,
            wantsDrink: null,
            drinkServedGrade: null,
            orderedRecipeId: "sushi_sunburst_tang",
            likesRollReady: false,
            satisfaction: 1,
            isPartyGuest: false,
          },
        ],
      },
    });
    const next = stepWith(s, {}).state;
    const delivering = next.sushi!.hallStaff.filter((m) => m.task === "deliver");
    expect(delivering).toHaveLength(1);
    expect(next.sushi!.dishesWasted).toBe(0);

    // If the player clears the lone waiting guest mid-walk, the heading staff resets to idle without trashing plate 101
    const afterPlayerServe = finalizeSimState({
      ...next,
      sushi: {
        ...next.sushi!,
        customers: next.sushi!.customers.map((c) => ({ ...c, state: "eating" })),
      },
    });
    const handoff = stepWith(afterPlayerServe, {}).state;
    expect(handoff.sushi!.hallStaff.every((m) => m.task === "idle")).toBe(true);
    expect(handoff.sushi!.passPlates).toHaveLength(2);
    expect(handoff.sushi!.dishesWasted).toBe(0);
  });

  it("preserves deterministic hashSimState() replay across Wolf Eel suction and Mantis pulley ticks", () => {
    const run = (): string => {
      const anchor = WOLF_EEL_ANCHORS[0]!;
      let w = isolateBoss("boss_wolf_eel", anchor.x, anchor.y, {
        aiState: "charge",
        stateTicks: 40,
        sleepGauge: encodeBossMeta(1, 2),
        facing: -1,
      });
      for (let i = 0; i < 60; i++) {
        w = stepWith(w, { interactHeld: i < 20, moveX: i >= 20 ? 0.5 : 0 }).state;
        expect(w.stateHash).toBe(hashSimState(w));
      }
      let m = isolateBoss("boss_mantis_shrimp", MANTIS_PULLEY.x, MANTIS_PULLEY.y, { facing: 1 });
      m = stepWith(m, { interactPressed: true }).state;
      for (let i = 0; i < 40; i++) {
        m = stepWith(m, { moveX: -0.4 }).state;
        expect(m.stateHash).toBe(hashSimState(m));
      }
      return `${w.stateHash}:${m.stateHash}`;
    };
    expect(run()).toBe(run());
  });
});
