import { describe, expect, it } from "vitest";
import {
  CustomPackStore,
  matchPackFilesToManifest,
  type CustomPackStorageBackend,
  type RawPickedPackFile,
} from "../assets/customPack.js";
import { AssetPackLoader } from "../assets/packLoader.js";
import { MAX_ACTIVE_VOICES, SynthAudioEngine, selectMusicLayer } from "../audio/synthAudio.js";
import { SaveManager, hydrateSimStateFromSave, type StorageLike } from "../app/saveManager.js";
import {
  DEFAULT_CONTROLS_PROFILE,
  DEFAULT_RENDER_SETTINGS,
  SAVE_SCHEMA_VERSION,
  SAVE_STORAGE_KEY,
  createInitialMetaState,
  createInitialSimState,
  createNeutralInputFrame,
  fnv1a32Hex,
  type DiveCreature,
  type InputFrame,
  type SimEvent,
  type SimState,
} from "../contracts/index.js";
import {
  WORKSHOP_CMD,
  getEquippedHarpoonTip,
  getOwnedWeaponTier,
  getRecipeById,
  getRecipeEnhanceFilletCost,
  getRecipePrice,
  getRecipeTaste,
  getSpecialEventNight,
  getUnlockedSeatCount,
} from "../data/index.js";
import { finalizeSimState, getRecipeLevel, stepSim } from "./index.js";

function stepWith(state: SimState, partial: Partial<InputFrame>): { state: SimState; events: readonly SimEvent[] } {
  return stepSim(state, { ...createNeutralInputFrame(state.tick + 1), ...partial });
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function createMemoryPackBackend(): CustomPackStorageBackend {
  const map = new Map<string, unknown>();
  return {
    async get<T>(key: string): Promise<T | null> {
      return (map.get(key) as T | undefined) ?? null;
    },
    async set<T>(key: string, value: T): Promise<void> {
      map.set(key, value);
    },
    async clear(): Promise<void> {
      map.clear();
    },
  };
}

function makeCreature(overrides: Partial<DiveCreature>): DiveCreature {
  return {
    id: 500,
    speciesId: "amber_snapper",
    x: 4,
    y: 10,
    vx: 0,
    vy: 0,
    facing: 1,
    radius: 0.78,
    hp: 22,
    maxHp: 22,
    behavior: "passive_wander",
    aiState: "patrol",
    stateTicks: 0,
    aggroTargetActive: false,
    sleepGauge: 0,
    sleepMaxGauge: 45,
    stunTicks: 0,
    shockTicks: 0,
    carvesRemaining: 0,
    potentialStar: 3,
    patrolOriginX: 4,
    patrolOriginY: 10,
    weightKg: 1.9,
    ...overrides,
  };
}

function startBoatWithGold(seed: number, gold: number): SimState {
  let s = createInitialSimState(seed);
  s = stepWith(s, { command: { type: "start_new_game", seed } }).state;
  return finalizeSimState({ ...s, meta: { ...s.meta, gold } });
}

describe("Wave 3B: Boat Workshop weapon crafting & elemental dive behavior", () => {
  it("enforces blueprint requirements, crafts/upgrades Tranq Rifle, and sleeps fish for guaranteed 3-star capture", () => {
    let s = startBoatWithGold(1001, 1000);

    // Cannot craft without blueprints
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.craftWeapon("tranq_rifle") } }).state;
    expect(s.meta.gear.ownedFirearmIds).not.toContain("tranq_rifle");

    // Buy 2 blueprints (2 * 55g) and craft Tranq Rifle (120g)
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.buyBlueprint("tranq_rifle") } }).state;
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.buyBlueprint("tranq_rifle") } }).state;
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.craftWeapon("tranq_rifle") } }).state;
    expect(s.meta.gear.ownedFirearmIds).toContain("tranq_rifle");
    expect(s.meta.gear.equippedFirearmId).toBe("tranq_rifle");
    expect(getOwnedWeaponTier(s.meta.gear, "tranq_rifle")).toBe(1);
    expect(s.meta.gold).toBe(1000 - 110 - 120);

    // Upgrade Tranq Rifle to Lv.2 (1 BP = 55g, upgrade = 220g + copper_ore: 2)
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.buyBlueprint("tranq_rifle") } }).state;
    // Blocked cleanly while copper_ore is missing
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.upgradeWeapon("tranq_rifle") } }).state;
    expect(getOwnedWeaponTier(s.meta.gear, "tranq_rifle")).toBe(1);
    // Supply copper_ore: 2 -> upgrade succeeds and consumes ore from pantry
    s = finalizeSimState({ ...s, meta: { ...s.meta, pantry: { ...s.meta.pantry, copper_ore: 2 } } });
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.upgradeWeapon("tranq_rifle") } }).state;
    expect(getOwnedWeaponTier(s.meta.gear, "tranq_rifle")).toBe(2);
    expect(s.meta.pantry["copper_ore"]).toBeUndefined();

    // Launch dive and verify equipped firearm + tier carry into DiveState
    s = stepWith(s, { command: { type: "launch_dive" } }).state;
    expect(s.dive?.primaryFirearm?.weaponId).toBe("tranq_rifle");
    expect(s.dive?.primaryFirearm?.tier).toBe(2);

    // Place a fragile, already-degraded (2-star, 2 HP) fish directly ahead in clear water
    const target = makeCreature({
      id: 701,
      speciesId: "amber_snapper",
      x: 2.2,
      y: 6,
      hp: 2,
      maxHp: 22,
      sleepMaxGauge: 60,
      potentialStar: 2,
    });
    s = finalizeSimState({
      ...s,
      dive: {
        ...s.dive!,
        activeSlot: "firearm",
        diver: { ...s.dive!.diver, x: 0, y: 6, aimAngleRad: 0, facing: 1 },
        creatures: [target],
        projectiles: [],
      },
    });

    // Fire Tranq dart right toward the target (Lv.2 deals 70 sleep >= 60 sleepMaxGauge, non-lethal)
    let slept = false;
    for (let i = 0; i < 12; i++) {
      const res = stepWith(s, { primaryPressed: i === 0, aimActive: true, aimX: 1, aimY: 0 });
      s = res.state;
      const cur = s.dive!.creatures.find((c) => c.id === 701)!;
      if (cur.aiState === "sleeping") {
        slept = true;
        expect(cur.hp).toBeGreaterThanOrEqual(1);
        expect(cur.potentialStar).toBe(3);
        break;
      }
    }
    expect(slept).toBe(true);

    // Move right beside the sleeping fish and interact to live-capture with guaranteed 3★ quality
    const sleepingFish = s.dive!.creatures.find((c) => c.id === 701)!;
    s = finalizeSimState({
      ...s,
      dive: {
        ...s.dive!,
        diver: { ...s.dive!.diver, x: sleepingFish.x - 0.6, y: sleepingFish.y },
      },
    });
    const capRes = stepWith(s, { interactPressed: true });
    const capturedEv = capRes.events.find((e) => e.type === "creature_captured");
    expect(capturedEv).toBeDefined();
    if (capturedEv && capturedEv.type === "creature_captured") {
      expect(capturedEv.starRank).toBe(3);
    }
    expect(capRes.state.dive!.bag.some((item) => item.speciesId === "amber_snapper" && item.starRank === 3)).toBe(true);
  });

  it("multi-catches small schools with Net Gun, deals boss-multiplier Sniper damage, and procs Lightning & Poison tips", () => {
    // 1. Net Gun multi-catch (Lv.1 caps at 3 fish <= 2.4 kg)
    let s = startBoatWithGold(1002, 2000);
    for (let i = 0; i < 2; i++) {
      s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.buyBlueprint("net_gun") } }).state;
    }
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.craftWeapon("net_gun") } }).state;
    s = stepWith(s, { command: { type: "launch_dive" } }).state;

    const school = [1, 2, 3, 4].map((idx) =>
      makeCreature({
        id: 800 + idx,
        speciesId: "cobalt_sardine",
        behavior: "passive_school",
        x: 2.0 + idx * 0.25,
        y: 8,
        radius: 0.48,
        hp: 8,
        maxHp: 8,
        weightKg: 0.5,
      }),
    );
    s = finalizeSimState({
      ...s,
      dive: {
        ...s.dive!,
        activeSlot: "firearm",
        diver: { ...s.dive!.diver, x: 0, y: 8, aimAngleRad: 0, facing: 1 },
        creatures: school,
      },
    });
    for (let i = 0; i < 15; i++) {
      s = stepWith(s, { primaryPressed: i === 0, aimActive: true, aimX: 1, aimY: 0 }).state;
    }
    const netted = s.dive!.creatures.filter((c) => c.aiState === "netted");
    expect(netted.length).toBe(3);
    expect(netted.every((c) => c.potentialStar === 3)).toBe(true);

    // 2. Sniper Rifle 1.45x apex/boss multiplier
    let sn = startBoatWithGold(1003, 2000);
    for (let i = 0; i < 3; i++) {
      sn = stepWith(sn, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.buyBlueprint("sniper_rifle") } }).state;
    }
    sn = stepWith(sn, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.craftWeapon("sniper_rifle") } }).state;
    sn = stepWith(sn, { command: { type: "launch_dive" } }).state;
    const shark = makeCreature({
      id: 901,
      speciesId: "crimson_saw_shark",
      behavior: "aggressive_pursuit",
      x: 3.0,
      y: 20,
      radius: 1.85,
      hp: 110,
      maxHp: 110,
      weightKg: 5.2,
    });
    sn = finalizeSimState({
      ...sn,
      dive: {
        ...sn.dive!,
        activeSlot: "firearm",
        diver: { ...sn.dive!.diver, x: 0, y: 20, aimAngleRad: 0, facing: 1 },
        creatures: [shark],
      },
    });
    for (let i = 0; i < 10; i++) {
      sn = stepWith(sn, { primaryPressed: i === 0, aimActive: true, aimX: 1, aimY: 0 }).state;
    }
    const damagedShark = sn.dive!.creatures.find((c) => c.id === 901)!;
    expect(damagedShark.hp).toBe(110 - Math.round(58 * 1.45));

    // 3. Lightning harpoon tip chains shock arc to neighboring fish
    let lt = startBoatWithGold(1004, 1000);
    lt = stepWith(lt, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.craftTip("shock") } }).state;
    expect(getEquippedHarpoonTip(lt.meta.gear)).toBe("shock");
    lt = stepWith(lt, { command: { type: "launch_dive" } }).state;
    expect(lt.dive!.harpoon.tip).toBe("shock");
    lt = finalizeSimState({
      ...lt,
      dive: {
        ...lt.dive!,
        activeSlot: "harpoon",
        diver: { ...lt.dive!.diver, x: 0, y: 10, aimAngleRad: 0, facing: 1 },
        creatures: [
          makeCreature({ id: 910, x: 2.0, y: 10, hp: 60, maxHp: 60 }),
          makeCreature({ id: 911, x: 4.1, y: 10, hp: 40, maxHp: 40 }),
        ],
      },
    });
    for (let i = 0; i < 10; i++) {
      lt = stepWith(lt, { primaryPressed: i === 0, aimActive: true, aimX: 1, aimY: 0 }).state;
    }
    const chained = lt.dive!.creatures.find((c) => c.id === 911)!;
    expect(chained.hp).toBe(32); // 40 - 8 chain arc damage
    expect(chained.shockTicks).toBeGreaterThan(0);

    // 4. Poison harpoon tip applies periodic venom DoT
    let ps = startBoatWithGold(1005, 1000);
    ps = stepWith(ps, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.craftTip("poison") } }).state;
    expect(getEquippedHarpoonTip(ps.meta.gear)).toBe("poison");
    ps = stepWith(ps, { command: { type: "launch_dive" } }).state;
    ps = finalizeSimState({
      ...ps,
      dive: {
        ...ps.dive!,
        activeSlot: "harpoon",
        diver: { ...ps.dive!.diver, x: 0, y: 10, aimAngleRad: 0, facing: 1 },
        creatures: [makeCreature({ id: 920, speciesId: "crimson_saw_shark", behavior: "aggressive_pursuit", x: 2.6, y: 10, radius: 1.85, hp: 110, maxHp: 110 })],
      },
    });
    let hpRightAfterHit = 110;
    for (let i = 0; i < 45; i++) {
      const res = stepWith(ps, { primaryPressed: i === 0, aimActive: true, aimX: 1, aimY: 0 });
      ps = res.state;
      const cur = ps.dive!.creatures.find((c) => c.id === 920)!;
      if (res.events.some((e) => e.type === "harpoon_hit")) {
        hpRightAfterHit = cur.hp;
        expect(hpRightAfterHit).toBe(110 - (16 + 5)); // Lv.1 steel base 16 + Poison I bonus 5
      }
    }
    const afterDot = ps.dive!.creatures.find((c) => c.id === 920)!;
    expect(afterDot.hp).toBeLessThan(hpRightAfterHit);
  });
});

describe("Wave 3B: Dish Enhancement, Staff AI, and Cooksta Rank progression", () => {
  it("enhances dishes using surplus fish fillets and updates menu Taste, Gold price, and highestDishTaste", () => {
    const recipe = getRecipeById("sushi_skipjack_tuna")!;
    const costLv1 = getRecipeEnhanceFilletCost(recipe, 1)!;
    const costLv2 = getRecipeEnhanceFilletCost(recipe, 2)!;
    expect(costLv2).toBeGreaterThan(costLv1);

    let s = startBoatWithGold(2001, 200);
    s = finalizeSimState({ ...s, meta: { ...s.meta, pantry: { skipjack_tuna: costLv1 + 2 } } });
    s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: recipe.id, servings: 1, autoSupply: false },
    }).state;
    expect(s.sushi!.menu[0]!.unitPriceGold).toBe(getRecipePrice(recipe, 1));
    expect(s.sushi!.menu[0]!.tasteValue).toBe(getRecipeTaste(recipe, 1));

    const res = stepWith(s, { command: { type: "enhance_recipe", recipeId: recipe.id } });
    s = res.state;
    expect(res.events.some((e) => e.type === "recipe_updated" && e.newLevel === 2)).toBe(true);
    expect(getRecipeLevel(s.meta, recipe.id)).toBe(2);
    expect(s.meta.pantry["skipjack_tuna"]).toBe(1);
    expect(s.sushi!.menu[0]!.unitPriceGold).toBe(getRecipePrice(recipe, 2));
    expect(s.sushi!.menu[0]!.tasteValue).toBe(getRecipeTaste(recipe, 2));
    expect(s.meta.reputation.highestDishTaste).toBeGreaterThanOrEqual(getRecipeTaste(recipe, 2));

    // Insufficient fillets cleanly blocks further enhancement
    const blocked = stepWith(s, { command: { type: "enhance_recipe", recipeId: recipe.id } }).state;
    expect(getRecipeLevel(blocked.meta, recipe.id)).toBe(2);
    expect(blocked.meta.pantry["skipjack_tuna"]).toBe(1);
  });

  it("accelerates cooking with Kitchen staff and autonomously serves plates, pours tea, and busses dirty seats with Hall staff", () => {
    // Compare cooking speed with and without Kitchen helper Maki (trained to Lv.2)
    const runCookTicks = (withKitchen: boolean): number => {
      let s = startBoatWithGold(2002, 500);
      s = finalizeSimState({ ...s, meta: { ...s.meta, pantry: { sunburst_tang: 4 } } });
      s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
      if (withKitchen) {
        s = stepWith(s, { command: { type: "hire_staff", staffId: "staff_maki" } }).state;
        s = stepWith(s, { command: { type: "train_staff", staffId: "staff_maki" } }).state;
      }
      s = stepWith(s, {
        command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_sunburst_tang", servings: 2, autoSupply: false },
      }).state;
      s = stepWith(s, { command: { type: "open_sushi_service" } }).state;
      s = finalizeSimState({
        ...s,
        sushi: {
          ...s.sushi!,
          customers: [
            {
              id: 1,
              archetypeId: "guest_a",
              tierLevel: 1,
              seatIndex: 0,
              x: s.sushi!.seats[0]!.x,
              state: "waiting_food",
              stateTimerSec: 1,
              maxWaitSec: 34,
              angerTimerSec: 0,
              maxAngerSec: 6,
              wantsDrink: null,
              drinkServedGrade: null,
              orderedRecipeId: "sushi_sunburst_tang",
              likesRollReady: true,
              satisfaction: 1,
              isPartyGuest: false,
            },
          ],
        },
      });
      for (let tick = 1; tick <= 200; tick++) {
        const res = stepWith(s, {});
        s = res.state;
        if (withKitchen && tick === 5) {
          expect(s.sushi!.kitchenStaff[0]!.task).toBe("cook");
        }
        if (res.events.some((e) => e.type === "dish_ready")) return tick;
      }
      return 999;
    };

    const soloTicks = runCookTicks(false);
    const assistedTicks = runCookTicks(true);
    expect(assistedTicks).toBeLessThan(soloTicks);

    // Autonomous Hall server Ren (recruited via Tier 1 ad, trained Lv.2 -> perfect pours) handles dish delivery, tray-carried tea, and table bussing
    let h = startBoatWithGold(2003, 1400);
    h = finalizeSimState({ ...h, meta: { ...h.meta, pantry: { amber_snapper: 4 } } });
    h = stepWith(h, { command: { type: "enter_sushi_prep" } }).state;
    // Strict recruitment gating: hiring un-recruited Tier 1 Ren directly must be blocked until recruited
    const blockedRen = stepWith(h, { command: { type: "hire_staff", staffId: "staff_ren" } }).state;
    expect(blockedRen.meta.staff.some((s) => s.staffId === "staff_ren")).toBe(false);
    // Run Tier 1 ad until staff_ren is in recruitCandidates (or seed pool via ad)
    for (let attempt = 0; attempt < 3 && !h.meta.recruitCandidates.includes("staff_ren"); attempt++) {
      h = stepWith(h, { command: { type: "recruit_staff", tier: 1 } }).state;
    }
    expect(h.meta.recruitCandidates).toContain("staff_ren");
    h = stepWith(h, { command: { type: "hire_staff", staffId: "staff_ren" } }).state;
    h = stepWith(h, { command: { type: "train_staff", staffId: "staff_ren" } }).state;
    h = stepWith(h, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_amber_snapper", servings: 2, autoSupply: false },
    }).state;
    h = stepWith(h, { command: { type: "open_sushi_service" } }).state;
    const seats = h.sushi!.seats.map((seat, idx) =>
      idx === 0
        ? { ...seat, occupantId: 10 }
        : idx === 1
          ? { ...seat, occupantId: 11 }
          : idx === 2
            ? { ...seat, hasTrash: true }
            : seat,
    );
    h = finalizeSimState({
      ...h,
      sushi: {
        ...h.sushi!,
        spawnCooldownSec: 99,
        seats,
        passPlates: [
          {
            id: 50,
            recipeId: "sushi_amber_snapper",
            targetCustomerId: 10,
            taste: 42,
            priceGold: 36,
            freshTicksRemaining: 1000,
          },
        ],
        customers: [
          {
            id: 10,
            archetypeId: "guest_a",
            tierLevel: 1,
            seatIndex: 0,
            x: seats[0]!.x,
            state: "waiting_food",
            stateTimerSec: 0,
            maxWaitSec: 60,
            angerTimerSec: 0,
            maxAngerSec: 6,
            wantsDrink: null,
            drinkServedGrade: null,
            orderedRecipeId: "sushi_amber_snapper",
            likesRollReady: true,
            satisfaction: 1,
            isPartyGuest: false,
          },
          {
            id: 11,
            archetypeId: "guest_b",
            tierLevel: 1,
            seatIndex: 1,
            x: seats[1]!.x,
            state: "waiting_drink",
            stateTimerSec: 0,
            maxWaitSec: 60,
            angerTimerSec: 0,
            maxAngerSec: 6,
            wantsDrink: "green_tea",
            drinkServedGrade: null,
            orderedRecipeId: null,
            likesRollReady: false,
            satisfaction: 1,
            isPartyGuest: false,
          },
        ],
      },
    });

    // Step with completely neutral player input so ONLY Hall staff AI acts
    for (let i = 0; i < 400; i++) {
      h = stepWith(h, {}).state;
    }
    expect(h.sushi!.dishesServed).toBeGreaterThanOrEqual(1);
    expect(h.sushi!.drinksServed).toBeGreaterThanOrEqual(1);
    expect(h.sushi!.perfectPours).toBeGreaterThanOrEqual(1);
    expect(h.sushi!.tablesCleaned).toBeGreaterThanOrEqual(1);
    expect(h.sushi!.seats[2]!.hasTrash).toBe(false);
    expect(h.sushi!.revenueGold).toBeGreaterThanOrEqual(36 + 14);
  });

  it("ranks up Cooksta tiers, unlocks extra counter seats, and triggers VIP Special-Event Night pricing", () => {
    expect(getUnlockedSeatCount("coal")).toBe(6);
    expect(getUnlockedSeatCount("bronze")).toBe(7);
    expect(getUnlockedSeatCount("silver")).toBe(8);
    expect(getUnlockedSeatCount("gold")).toBe(10);
    expect(getUnlockedSeatCount("platinum")).toBe(12);

    expect(getSpecialEventNight(3, "coal")).toBeNull();
    expect(getSpecialEventNight(3, "bronze")?.id).toBe("tuna_party");
    expect(getSpecialEventNight(5, "silver")?.id).toBe("shark_party");

    let s = startBoatWithGold(2004, 100);
    s = finalizeSimState({
      ...s,
      day: 5,
      meta: {
        ...s.meta,
        pantry: { crimson_saw_shark: 6 },
        reputation: { ...s.meta.reputation, rank: "bronze", likes: 35, highestDishTaste: 120 },
      },
    });
    s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
    expect(s.sushi!.seats.length).toBe(7);

    // Stock Shark Roast before rank-up, then claim Cooksta Silver rank on Day 5 (unlocks Shark Party 1.75x)
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_crimson_saw_shark", servings: 2, autoSupply: false },
    }).state;
    const baseSharkPrice = getRecipePrice(getRecipeById("sushi_crimson_saw_shark")!, 1);
    expect(s.sushi!.menu[0]!.unitPriceGold).toBe(baseSharkPrice);

    const rankRes = stepWith(s, { command: { type: "claim_rank_up" } });
    s = rankRes.state;
    expect(rankRes.events.some((e) => e.type === "reputation_ranked_up" && e.from === "bronze" && e.to === "silver")).toBe(true);
    expect(s.meta.reputation.rank).toBe("silver");
    expect(s.sushi!.seats.length).toBe(8);
    expect(s.sushi!.menu[0]!.unitPriceGold).toBe(Math.round(baseSharkPrice * 1.75));
  });
});

describe("Wave 3B: Save-migration compatibility, depth-adaptive audio, and custom pack store", () => {
  it("loads Slice 2B saves cleanly and round-trips Wave 3B staff, blueprints, and harpoon tips", () => {
    const baseMeta = createInitialMetaState();
    const { staff: _omitStaff, recruitCandidates: _omitRec, ...legacyMetaCore } = baseMeta;
    const { weaponBlueprints: _omitBp, ...legacyGearCore } = baseMeta.gear;
    const legacyPayload = {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAtIso: "2026-12-09T22:07:35.000Z",
      seed: 7777,
      day: 4,
      timeOfDay: "evening" as const,
      weather: "sunny" as const,
      forecast: ["rain", "sunny"] as const,
      nightDiveUsedToday: false,
      meta: {
        ...legacyMetaCore,
        gold: 345,
        pantry: { sunburst_tang: 5, skipjack_tuna: 3 },
        recipes: [{ recipeId: "sushi_sunburst_tang", unlocked: true, level: 2, timesServed: 4 }],
        gear: { ...legacyGearCore, o2TankLevel: 3, harpoonLevel: 2 },
        reputation: { ...baseMeta.reputation, rank: "bronze", likes: 9, highestDishTaste: 88 },
      },
      renderSettings: DEFAULT_RENDER_SETTINGS,
      controlsProfile: DEFAULT_CONTROLS_PROFILE,
    };
    const rawSlice2B = JSON.stringify({
      ...legacyPayload,
      checksum: fnv1a32Hex(JSON.stringify(legacyPayload)),
    });

    const storage = createMemoryStorage();
    storage.setItem(SAVE_STORAGE_KEY, rawSlice2B);
    const mgr = new SaveManager(storage);
    const migrated = mgr.load();
    expect(migrated.ok).toBe(true);
    expect(migrated.hasExistingSave).toBe(true);
    expect(migrated.recovered).toBe(false);
    expect(migrated.data.meta.gold).toBe(345);
    expect(migrated.data.meta.pantry["skipjack_tuna"]).toBe(3);
    expect(migrated.data.meta.reputation.rank).toBe("bronze");
    expect(migrated.data.meta.staff).toEqual([]);
    expect(migrated.data.meta.recruitCandidates).toEqual([]);
    expect(migrated.data.meta.gear.weaponBlueprints).toEqual({});

    // Mutate with Wave 3B progression and verify full persistence round-trip
    let s = hydrateSimStateFromSave(migrated.data, "boat");
    s = finalizeSimState({ ...s, meta: { ...s.meta, gold: 1800 } });
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.buyBlueprint("tranq_rifle") } }).state;
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.buyBlueprint("tranq_rifle") } }).state;
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.craftWeapon("tranq_rifle") } }).state;
    s = stepWith(s, { command: { type: "equip_firearm", weaponId: WORKSHOP_CMD.craftTip("poison") } }).state;
    // Legacy save had empty recruitCandidates: run Tier 0 ad first before hiring Maki & Hana
    s = stepWith(s, { command: { type: "recruit_staff", tier: 0 } }).state;
    s = stepWith(s, { command: { type: "hire_staff", staffId: "staff_maki" } }).state;
    s = stepWith(s, { command: { type: "train_staff", staffId: "staff_maki" } }).state;
    s = stepWith(s, { command: { type: "hire_staff", staffId: "staff_hana" } }).state;

    mgr.save(s, DEFAULT_RENDER_SETTINGS, DEFAULT_CONTROLS_PROFILE);
    const reloaded = mgr.load();
    expect(reloaded.ok).toBe(true);
    expect(reloaded.data.meta.gear.equippedFirearmId).toBe("tranq_rifle");
    expect(getOwnedWeaponTier(reloaded.data.meta.gear, "tranq_rifle")).toBe(1);
    expect(getEquippedHarpoonTip(reloaded.data.meta.gear)).toBe("poison");
    expect(reloaded.data.meta.staff).toEqual([
      { staffId: "staff_maki", level: 2, assignment: "kitchen", dispatchDaysRemaining: 0 },
      { staffId: "staff_hana", level: 1, assignment: "hall", dispatchDaysRemaining: 0 },
    ]);
  });

  it("selects depth-adaptive music layers cleanly and respects CustomPackStore security filtering", async () => {
    let s = startBoatWithGold(3001, 0);
    expect(selectMusicLayer(s)).toBe("surface");

    s = stepWith(s, { command: { type: "launch_dive" } }).state;
    const calmShallow = finalizeSimState({
      ...s,
      dive: { ...s.dive!, depthMeters: 12, currentZone: "reef_shallows", creatures: [makeCreature({ id: 1 })] },
    });
    expect(selectMusicLayer(calmShallow)).toBe("shallows");

    const deepWater = finalizeSimState({
      ...calmShallow,
      dive: { ...calmShallow.dive!, depthMeters: 34 },
    });
    expect(selectMusicLayer(deepWater)).toBe("depths");

    const bossEncounter = finalizeSimState({
      ...deepWater,
      dive: {
        ...deepWater.dive!,
        creatures: [makeCreature({ id: 2, speciesId: "crimson_saw_shark", behavior: "boss", aiState: "charge" })],
      },
    });
    expect(selectMusicLayer(bossEncounter)).toBe("boss");

    const sushiState = stepWith(startBoatWithGold(3002, 0), { command: { type: "enter_sushi_prep" } }).state;
    expect(selectMusicLayer(sushiState)).toBe("izakaya");

    const audio = new SynthAudioEngine();
    audio.updateAmbience(bossEncounter, DEFAULT_RENDER_SETTINGS, 0.05);
    expect(audio.getCurrentMusicLayer()).toBe("boss");
    expect(audio.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);

    const enc = new TextEncoder();
    const rawFiles: RawPickedPackFile[] = [
      {
        relativePath: "my-pack/manifest.json",
        name: "manifest.json",
        mimeType: "application/json",
        bytes: enc.encode(JSON.stringify({ name: "Reef HD", sprites: { diver_idle: "sprites/diver_idle.png", evil: "../secret.png" } })).buffer,
      },
      {
        relativePath: "my-pack/sprites/diver_idle.png",
        name: "diver_idle.png",
        mimeType: "image/png",
        bytes: new Uint8Array([1, 2, 3, 4]).buffer,
      },
      {
        relativePath: "my-pack/audio/bgm_sushi_service.wav",
        name: "bgm_sushi_service.wav",
        mimeType: "audio/wav",
        bytes: new Uint8Array([5, 6, 7, 8]).buffer,
      },
      {
        relativePath: "my-pack/blocked.bundle",
        name: "blocked.bundle",
        mimeType: "application/octet-stream",
        bytes: new Uint8Array([9, 10]).buffer,
      },
    ];
    const matched = matchPackFilesToManifest(rawFiles, "my-pack");
    expect(matched.label).toBe("Reef HD");
    expect(matched.entries.map((e) => e.key).sort()).toEqual(["bgm_sushi_service", "diver_idle"]);

    const store = new CustomPackStore(createMemoryPackBackend());
    const loader = new AssetPackLoader(store);
    const importReport = await loader.importCustomPackFiles(rawFiles, "my-pack");
    expect(importReport.mode).toBe("custom");
    expect(importReport.hasCachedPack).toBe(true);
    expect(importReport.cachedLabel).toBe("Reef HD");
    // Without a Web Audio decode context, audio stays staged instead of falsely reporting active
    expect(importReport.audioKeys).toBe(0);
    expect(loader.getAudioBuffers().size).toBe(0);
    expect(loader.hasPendingAudioDecode()).toBe(true);
    expect(importReport.statusMessage).toContain("staged");

    const builtInReport = await loader.setMode("builtin");
    expect(builtInReport.mode).toBe("builtin");
    expect(builtInReport.hasCachedPack).toBe(true);
    expect(loader.hasPendingAudioDecode()).toBe(false);

    const cleared = await loader.clearCustomPack();
    expect(cleared.hasCachedPack).toBe(false);
    expect(cleared.mode).toBe("builtin");
  });

  it("decodes custom pack audio into SynthAudioEngine, plays overrides with procedural fallback, and clears on builtin", async () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const validMusicBytes = new Uint8Array([0x11, 0x22, 0x33, 0x44]).buffer;
    const validSfxBytes = new Uint8Array([0x55, 0x66, 0x77, 0x88]).buffer;
    const corruptSfxBytes = new Uint8Array([0xff, 0x00]).buffer;
    const decodedMusic = { tag: "bgm_sushi_service" } as unknown as AudioBuffer;
    const decodedSfx = { tag: "sfx_harpoon_fire" } as unknown as AudioBuffer;
    const startedSources: Array<{
      buffer: unknown;
      loop: boolean;
      stopped: boolean;
      onended: null | (() => void);
    }> = [];
    let oscillatorCount = 0;

    const mkParam = () => ({
      value: 0,
      setValueAtTime: () => {},
      linearRampToValueAtTime: () => {},
      exponentialRampToValueAtTime: () => {},
      setTargetAtTime: () => {},
    });

    class FakeAudioContext {
      state: AudioContextState = "running";
      currentTime = 0;
      sampleRate = 44100;
      destination = {};
      resume = () => Promise.resolve();
      close = () => Promise.resolve();
      decodeAudioData = async (buf: ArrayBuffer): Promise<AudioBuffer> => {
        const view = new Uint8Array(buf);
        if (view[0] === 0x11) {
          expect(buf).not.toBe(validMusicBytes);
          return decodedMusic;
        }
        if (view[0] === 0x55) {
          expect(buf).not.toBe(validSfxBytes);
          return decodedSfx;
        }
        throw new Error("corrupt audio");
      };
      createDynamicsCompressor = () => ({
        threshold: mkParam(),
        knee: mkParam(),
        ratio: mkParam(),
        attack: mkParam(),
        release: mkParam(),
        connect: () => {},
      });
      createGain = () => ({ gain: mkParam(), connect: () => {}, disconnect: () => {} });
      createBiquadFilter = () => ({
        type: "lowpass",
        frequency: mkParam(),
        Q: mkParam(),
        connect: () => {},
        disconnect: () => {},
      });
      createBuffer = (_ch: number, len: number) => ({ getChannelData: () => new Float32Array(len) });
      createOscillator = () => {
        oscillatorCount += 1;
        return {
          type: "sine",
          frequency: mkParam(),
          connect: () => {},
          disconnect: () => {},
          onended: null as null | (() => void),
          start: () => {},
          stop: () => {},
        };
      };
      createBufferSource = () => {
        const rec = {
          buffer: null as unknown,
          loop: false,
          stopped: false,
          onended: null as null | (() => void),
          connect: () => {},
          disconnect: () => {},
          start: () => {
            startedSources.push(rec);
          },
          stop: () => {
            rec.stopped = true;
            rec.onended?.();
          },
        };
        return rec;
      };
    }

    (globalThis as { window?: unknown }).window = { AudioContext: FakeAudioContext };
    try {
      const audio = new SynthAudioEngine();
      audio.unlock();
      const baseOscillators = oscillatorCount;

      const store = new CustomPackStore(createMemoryPackBackend());
      const loader = new AssetPackLoader(store, () => audio.getDecodeContext());
      const report = await loader.importCustomPackFiles(
        [
          {
            relativePath: "pack/audio/bgm_sushi_service.wav",
            name: "bgm_sushi_service.wav",
            mimeType: "audio/wav",
            bytes: validMusicBytes,
          },
          {
            relativePath: "pack/audio/sfx_harpoon_fire.wav",
            name: "sfx_harpoon_fire.wav",
            mimeType: "audio/wav",
            bytes: validSfxBytes,
          },
          {
            relativePath: "pack/audio/sfx_catch_confirm.wav",
            name: "sfx_catch_confirm.wav",
            mimeType: "audio/wav",
            bytes: corruptSfxBytes,
          },
        ],
        "Audio Pack",
      );
      expect(report.audioKeys).toBe(2);
      expect(loader.getAudioBuffers().get("bgm_sushi_service")).toBe(decodedMusic);
      expect(loader.getAudioBuffers().get("sfx_harpoon_fire")).toBe(decodedSfx);
      expect(loader.getAudioBuffers().has("sfx_catch_confirm")).toBe(false);
      expect(loader.hasPendingAudioDecode()).toBe(false);

      audio.setCustomAudioBuffers(loader.getAudioBuffers());
      expect(audio.getCustomAudioCount()).toBe(2);

      // Start sushi_service and verify custom BGM loops without firing procedural sequencer oscillators
      let s = startBoatWithGold(3010, 0);
      s = finalizeSimState({ ...s, meta: { ...s.meta, pantry: { sunburst_tang: 3 } } });
      s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
      s = stepWith(s, {
        command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_sunburst_tang", servings: 2, autoSupply: false },
      }).state;
      s = stepWith(s, { command: { type: "open_sushi_service" } }).state;

      audio.updateAmbience(s, DEFAULT_RENDER_SETTINGS, 0.1);
      audio.updateAmbience(s, DEFAULT_RENDER_SETTINGS, 0.1);
      expect(audio.getActiveCustomMusicKey()).toBe("bgm_sushi_service");
      expect(startedSources).toHaveLength(1);
      expect(startedSources[0]!.buffer).toBe(decodedMusic);
      expect(startedSources[0]!.loop).toBe(true);
      expect(oscillatorCount).toBe(baseOscillators);

      // Custom SFX overrides procedural oscillators and releases voice cleanly on end
      audio.playEvents([{ type: "sfx_cue", tick: 1, key: "sfx_harpoon_fire", gain: 0.9 }], DEFAULT_RENDER_SETTINGS);
      expect(startedSources).toHaveLength(2);
      expect(startedSources[1]!.buffer).toBe(decodedSfx);
      expect(startedSources[1]!.loop).toBe(false);
      expect(oscillatorCount).toBe(baseOscillators);
      expect(audio.getActiveVoiceCount()).toBe(1);
      startedSources[1]!.onended?.();
      expect(audio.getActiveVoiceCount()).toBe(0);

      // Undecoded cue falls back seamlessly to procedural synth tones
      audio.playEvents([{ type: "sfx_cue", tick: 2, key: "sfx_catch_confirm", gain: 0.9 }], DEFAULT_RENDER_SETTINGS);
      expect(oscillatorCount).toBeGreaterThan(baseOscillators);

      // Switching back to built-in clears custom buffers and halts looping custom BGM immediately
      const builtIn = await loader.setMode("builtin");
      expect(builtIn.audioKeys).toBe(0);
      expect(loader.getAudioBuffers().size).toBe(0);
      audio.setCustomAudioBuffers(loader.getAudioBuffers());
      expect(audio.getCustomAudioCount()).toBe(0);
      expect(audio.getActiveCustomMusicKey()).toBeNull();
      expect(startedSources[0]!.stopped).toBe(true);

      audio.dispose();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});
