import { describe, expect, it } from "vitest";
import {
  SIM_FIXED_DT,
  createInitialSimState,
  createNeutralInputFrame,
  type InputFrame,
  type SimEvent,
  type SimState,
} from "../contracts/index.js";
import {
  DRINK_CATALOG,
  NIGHT_REEF_SPECIES,
  NOCTURNAL_SUSHI_RECIPES,
  RECRUIT_AD_TIERS,
  SIGNATURE_RECIPES,
  STARTER_RECRUIT_CANDIDATES,
  TUNING,
  canResearchRecipe,
  getAvailableArtisanFlames,
  getMaxServingsFromPantry,
  getRecipeById,
  getStaffById,
  getStaffTrainCostGold,
  isRecipeUnlocked,
} from "../data/index.js";
import {
  createDiveState,
  createSushiPrepState,
  doesDishSatisfyTierCraving,
  evaluateMenuVariety,
  finalizeSimState,
  getWeatherDiningModifiers,
  gradeDrinkPour,
  hashSimState,
  resolveSushiInteractTarget,
  stepSim,
  verifyBlueHoleReachability,
} from "./index.js";

function stepWith(
  state: SimState,
  partial: Partial<InputFrame>,
): { state: SimState; events: readonly SimEvent[] } {
  return stepSim(state, {
    ...createNeutralInputFrame(state.tick + 1),
    ...partial,
  });
}

function enterPrep(
  seed: number,
  metaOverrides: Partial<SimState["meta"]> = {},
  extra: Partial<Pick<SimState, "day" | "weather">> = {},
): SimState {
  let s = createInitialSimState(seed);
  s = stepWith(s, { command: { type: "start_new_game", seed } }).state;
  s = finalizeSimState({
    ...s,
    day: extra.day ?? s.day,
    weather: extra.weather ?? s.weather,
    meta: { ...s.meta, ...metaOverrides },
  });
  return stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
}

describe("Sprint 2B: Menu Variety, Customer Tier Cravings & Signature Platter Research", () => {
  it("awards +15% at 3 dishes, +25% at 4–5 dishes, and penalizes 1-dish-only Auto-Supply fatigue", () => {
    const mkSlot = (slotIndex: number, recipeId: string | null, stockedServings: number, autoSupply: boolean, soldServings = 0) => ({
      slotIndex,
      recipeId,
      stockedServings,
      soldServings,
      autoSupply,
      unitPriceGold: 40,
      tasteValue: 50,
    });

    const threeDish = evaluateMenuVariety([
      mkSlot(0, "sushi_amber_snapper", 2, true),
      mkSlot(1, "sushi_sunburst_tang", 2, true),
      mkSlot(2, "sushi_coral_clown", 2, true),
      mkSlot(3, null, 0, false),
      mkSlot(4, null, 0, false),
    ]);
    expect(threeDish.varietyCount).toBe(3);
    expect(threeDish.tipBonusRatio).toBeCloseTo(0.15, 4);
    expect(threeDish.tipMultiplier).toBeCloseTo(1.15, 4);
    expect(threeDish.fatigueLevel).toBe(0);

    const fourDish = evaluateMenuVariety([
      mkSlot(0, "sushi_amber_snapper", 2, true),
      mkSlot(1, "sushi_sunburst_tang", 2, true),
      mkSlot(2, "sushi_coral_clown", 2, true),
      mkSlot(3, "sushi_skipjack_tuna", 2, true),
      mkSlot(4, null, 0, false),
    ]);
    expect(fourDish.varietyCount).toBe(4);
    expect(fourDish.tipBonusRatio).toBeCloseTo(0.25, 4);
    expect(fourDish.tipMultiplier).toBeCloseTo(1.25, 4);
    expect(fourDish.fatigueLevel).toBe(0);

    const singleAutoFatigued = evaluateMenuVariety([
      mkSlot(0, "sushi_amber_snapper", 1, true, 5),
      mkSlot(1, null, 0, false),
      mkSlot(2, null, 0, false),
      mkSlot(3, null, 0, false),
      mkSlot(4, null, 0, false),
    ]);
    expect(singleAutoFatigued.isSingleDishAutoSupply).toBe(true);
    expect(singleAutoFatigued.fatigueLevel).toBeGreaterThanOrEqual(3);
    expect(singleAutoFatigued.tipMultiplier).toBeLessThan(0.6);
    expect(singleAutoFatigued.satisfactionBonus).toBeLessThan(0);

    // Tier 2–3 patron cravings require elevated/varied/signature dishes
    const cheapTang = getRecipeById("sushi_sunburst_tang")!;
    const sigPlatter = getRecipeById("sig_kelp_reef_moriawase")!;
    expect(doesDishSatisfyTierCraving(1, cheapTang, 20, 1)).toBe(true);
    expect(doesDishSatisfyTierCraving(2, cheapTang, 20, 1)).toBe(false);
    expect(doesDishSatisfyTierCraving(2, cheapTang, 20, 3)).toBe(true);
    expect(doesDishSatisfyTierCraving(3, cheapTang, 20, 4)).toBe(false);
    expect(doesDishSatisfyTierCraving(3, sigPlatter, sigPlatter.baseTaste, 1)).toBe(true);
  });

  it("wires research_recipe for 6 multi-ingredient Signature Platters with Gold, Likes/Flame & ore/seaweed gating", () => {
    expect(SIGNATURE_RECIPES.length).toBe(6);
    const sig = getRecipeById("sig_kelp_reef_moriawase")!;
    expect(sig.isSignature).toBe(true);
    expect(sig.extraIngredients?.length).toBeGreaterThanOrEqual(2);

    // Locked initially — slotting before research is rejected
    let s = enterPrep(8101, {
      gold: 50,
      pantry: { amber_snapper: 6, sunburst_tang: 4, sea_kelp: 4 },
    });
    expect(isRecipeUnlocked(s.meta, sig)).toBe(false);
    expect(canResearchRecipe(s.meta, sig)).toBe(false);
    const blockedSlot = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: sig.id, servings: 1, autoSupply: false },
    }).state;
    expect(blockedSlot.sushi!.menu[0]!.recipeId).toBeNull();

    // Grant required Gold, Likes (>= 10 -> 1 Artisan Flame), and materials -> research succeeds
    s = finalizeSimState({
      ...s,
      meta: {
        ...s.meta,
        gold: 300,
        reputation: { ...s.meta.reputation, likes: 15, highestDishTaste: 50 },
      },
    });
    expect(getAvailableArtisanFlames(s.meta)).toBe(1);
    expect(canResearchRecipe(s.meta, sig)).toBe(true);

    const res = stepWith(s, { command: { type: "research_recipe", recipeId: sig.id } });
    s = res.state;
    expect(res.events.some((e) => e.type === "recipe_updated" && e.recipeId === sig.id && e.researched)).toBe(true);
    expect(isRecipeUnlocked(s.meta, sig)).toBe(true);
    expect(s.meta.gold).toBe(300 - (sig.researchCostGold ?? 0));
    expect(s.meta.pantry["sea_kelp"]).toBe(3); // 1 consumed by research
    expect(s.meta.reputation.researchedRecipeCount).toBe(1);
    expect(getAvailableArtisanFlames(s.meta)).toBe(0);

    // Slotting 2 servings deducts ALL serving ingredients (2 snapper + 1 tang + 1 sea_kelp per serving)
    expect(getMaxServingsFromPantry(sig, s.meta.pantry)).toBe(3);
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: sig.id, servings: 2, autoSupply: true },
    }).state;
    expect(s.sushi!.menu[0]!.recipeId).toBe(sig.id);
    expect(s.sushi!.menu[0]!.stockedServings).toBe(2);
    expect(s.meta.pantry["amber_snapper"]).toBe(2);
    expect(s.meta.pantry["sunburst_tang"]).toBe(2);
    expect(s.meta.pantry["sea_kelp"]).toBe(1);

    // Clearing slot refunds ALL multi-ingredients cleanly back to pantry
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: null, servings: 0, autoSupply: false },
    }).state;
    expect(s.meta.pantry["amber_snapper"]).toBe(6);
    expect(s.meta.pantry["sunburst_tang"]).toBe(4);
    expect(s.meta.pantry["sea_kelp"]).toBe(3);
  });
});

describe("Sprint 2B: Recruitment Gating, Late-Game Gold Sinks & Smart Hall Staff AI", () => {
  it("gates hiring strictly behind recruitCandidates and scales ad/training Gold sinks", () => {
    let s = createInitialSimState(8201);
    s = stepWith(s, { command: { type: "start_new_game", seed: 8201 } }).state;
    expect(s.meta.recruitCandidates).toEqual([...STARTER_RECRUIT_CANDIDATES]);

    // Fund player heavily — trying to bypass recruitment and hire Tier-2 Sora directly MUST fail
    s = finalizeSimState({ ...s, meta: { ...s.meta, gold: 5000 } });
    const bypass = stepWith(s, { command: { type: "hire_staff", staffId: "staff_sora" } }).state;
    expect(bypass.meta.staff.length).toBe(0);
    expect(bypass.meta.gold).toBe(5000);

    // Starter candidate Maki CAN be hired immediately
    s = stepWith(s, { command: { type: "hire_staff", staffId: "staff_maki" } }).state;
    expect(s.meta.staff.map((m) => m.staffId)).toEqual(["staff_maki"]);

    // Running Tier-2 Recruitment Ad deducts 380g and unlocks Tier-2 elite applicants (Sora / Haru)
    const beforeAd = s.meta.gold;
    s = stepWith(s, { command: { type: "recruit_staff", tier: 2 } }).state;
    expect(s.meta.gold).toBe(beforeAd - RECRUIT_AD_TIERS[2]!.costGold);
    const hasElite = s.meta.recruitCandidates.some((id) => id === "staff_sora" || id === "staff_haru");
    expect(hasElite).toBe(true);

    // Training cost scales quadratically to absorb mid/late-game income
    const sora = getStaffById("staff_sora")!;
    const lv1Cost = getStaffTrainCostGold(sora, 1)!;
    const lv5Cost = getStaffTrainCostGold(sora, 5)!;
    const lv9Cost = getStaffTrainCostGold(sora, 9)!;
    expect(lv5Cost).toBeGreaterThan(lv1Cost * 4);
    expect(lv9Cost).toBeGreaterThan(lv5Cost * 2);
  });

  it("runs Lv.4+ Hall staff Auto-Wasabi, urgent bussing when free seats <= 2, and pass-return with 0 waste", () => {
    // 1. Lv.4 Hall staff automatically grates wasabi below 30%; Lv.3 does not
    const runWasabiCheck = (staffLevel: number): { finalWasabi: number; taskSeen: boolean } => {
      let s = enterPrep(8202, {
        pantry: { amber_snapper: 4 },
        staff: [{ staffId: "staff_hana", level: staffLevel, assignment: "hall", dispatchDaysRemaining: 0 }],
      });
      s = stepWith(s, {
        command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_amber_snapper", servings: 2, autoSupply: false },
      }).state;
      s = stepWith(s, { command: { type: "open_sushi_service" } }).state;
      s = finalizeSimState({
        ...s,
        sushi: { ...s.sushi!, spawnCooldownSec: 99, wasabiCharges: 20, wasabiLowWarning: true },
      });
      let sawGrate = false;
      for (let i = 0; i < 240; i++) {
        s = stepWith(s, {}).state;
        if (s.sushi!.hallStaff[0]?.task === "grate_wasabi") sawGrate = true;
      }
      return { finalWasabi: s.sushi!.wasabiCharges, taskSeen: sawGrate };
    };

    const lv3 = runWasabiCheck(3);
    const lv4 = runWasabiCheck(4);
    expect(lv3.taskSeen).toBe(false);
    expect(lv3.finalWasabi).toBe(20);
    expect(lv4.taskSeen).toBe(true);
    expect(lv4.finalWasabi).toBe(100);

    // 2. Urgent bussing priority when free seats <= 2 beats ready pass plate pickup
    let bus = enterPrep(8203, {
      pantry: { amber_snapper: 4 },
      staff: [{ staffId: "staff_hana", level: 4, assignment: "hall", dispatchDaysRemaining: 0 }],
    });
    bus = stepWith(bus, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_amber_snapper", servings: 2, autoSupply: false },
    }).state;
    bus = stepWith(bus, { command: { type: "open_sushi_service" } }).state;
    // Occupy 4 of 6 seats and mark seat 4 dirty -> only 1 free seat (<= 2)!
    const crowdedSeats = bus.sushi!.seats.map((seat, idx) =>
      idx <= 3 ? { ...seat, occupantId: 50 + idx } : idx === 4 ? { ...seat, hasTrash: true } : seat,
    );
    bus = finalizeSimState({
      ...bus,
      sushi: {
        ...bus.sushi!,
        spawnCooldownSec: 99,
        seats: crowdedSeats,
        passPlates: [
          { id: 90, recipeId: "sushi_amber_snapper", targetCustomerId: 50, taste: 42, priceGold: 36, freshTicksRemaining: 1000 },
        ],
        customers: [
          {
            id: 50,
            archetypeId: "guest_a",
            tierLevel: 1,
            seatIndex: 0,
            x: crowdedSeats[0]!.x,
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
        ],
      },
    });
    bus = stepWith(bus, {}).state;
    expect(bus.sushi!.hallStaff[0]!.task).toBe("clean");
    expect(bus.sushi!.hallStaff[0]!.taskTargetId).toBe(4);

    // 3. Pass-return instead of trashing when player serves customer first while Hall staff carries plate
    let ret = enterPrep(8204, {
      pantry: { amber_snapper: 4 },
      staff: [{ staffId: "staff_hana", level: 4, assignment: "hall", dispatchDaysRemaining: 0 }],
    });
    ret = stepWith(ret, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_amber_snapper", servings: 2, autoSupply: false },
    }).state;
    ret = stepWith(ret, { command: { type: "open_sushi_service" } }).state;
    ret = finalizeSimState({
      ...ret,
      sushi: {
        ...ret.sushi!,
        spawnCooldownSec: 99,
        passPlates: [],
        customers: [], // Customer already served by player -> unclaimed plate in Hall staff hands!
        hallStaff: [
          {
            staffId: "staff_hana",
            role: "hall",
            x: 1.5,
            task: "deliver",
            taskTargetId: 77,
            taskTimerSec: 0,
            carrying: {
              kind: "dish",
              recipeOrDrinkId: "sushi_amber_snapper",
              taste: 42,
              priceGold: 36,
            },
          },
        ],
      },
    });
    for (let i = 0; i < 160; i++) {
      ret = stepWith(ret, {}).state;
      if (ret.sushi!.hallStaff[0]!.carrying === null) break;
    }
    expect(ret.sushi!.hallStaff[0]!.carrying).toBeNull();
    expect(ret.sushi!.passPlates.length).toBe(1);
    expect(ret.sushi!.passPlates[0]!.recipeId).toBe("sushi_amber_snapper");
    expect(ret.sushi!.dishesWasted).toBe(0);
  });
});

describe("Sprint 2B: Zero-Overlap Hitboxes, Tray-Carried Draft Beer & Alternating Wasabi", () => {
  it("enforces tightened non-overlapping station/seat radii across 14 Diamond seats with nearest-target tie-breaking", () => {
    expect(TUNING.sushi.stationInteractRadius).toBe(1.15);
    expect(TUNING.sushi.seatInteractRadius).toBe(0.85);

    const diamondPrep = createSushiPrepState(10, false, "diamond", []);
    expect(diamondPrep.seats.length).toBe(14);
    for (let i = 1; i < diamondPrep.seats.length; i++) {
      const gap = diamondPrep.seats[i]!.x - diamondPrep.seats[i - 1]!.x;
      expect(gap).toBeGreaterThan(TUNING.sushi.seatInteractRadius);
    }
    // Verify station-to-station & station-to-seat separation prevents overlap
    expect(diamondPrep.kitchenPassX - diamondPrep.wasabiStationX).toBeGreaterThan(
      TUNING.sushi.stationInteractRadius * 2,
    );
    expect(diamondPrep.drinkStationX - diamondPrep.kitchenPassX).toBeGreaterThan(
      TUNING.sushi.stationInteractRadius * 2,
    );
    expect(diamondPrep.seats[0]!.x - diamondPrep.drinkStationX).toBeGreaterThan(
      TUNING.sushi.stationInteractRadius + TUNING.sushi.seatInteractRadius,
    );
    expect(diamondPrep.trashBinX - diamondPrep.seats[13]!.x).toBeGreaterThan(
      TUNING.sushi.stationInteractRadius + TUNING.sushi.seatInteractRadius,
    );

    // Nearest-target tie-breaking between two dirty seats
    const seat0 = diamondPrep.seats[0]!;
    const seat1 = diamondPrep.seats[1]!;
    const midX = (seat0.x + seat1.x) * 0.5;
    const testSushi = {
      ...diamondPrep,
      isOpen: true,
      seats: diamondPrep.seats.map((st, idx) => (idx === 0 || idx === 1 ? { ...st, hasTrash: true } : st)),
      server: { ...diamondPrep.server, x: midX - 0.1 },
    };
    const closerTo0 = resolveSushiInteractTarget(testSushi);
    expect(closerTo0?.kind).toBe("clean");
    if (closerTo0?.kind === "clean") expect(closerTo0.seatIndex).toBe(0);

    const closerTo1 = resolveSushiInteractTarget({
      ...testSushi,
      server: { ...testSushi.server, x: midX + 0.1 },
    });
    expect(closerTo1?.kind).toBe("clean");
    if (closerTo1?.kind === "clean") expect(closerTo1.seatIndex).toBe(1);
  });

  it("enables Silver+ draft_beer foamRatio sweet-spot & foam-over penalty, tray delivery, and <= 35% tip cap", () => {
    // Draft beer grading: balanced liquid + creamy head = perfect; foam-over = bad
    expect(gradeDrinkPour(0.68, "draft_beer", 0.22)).toBe("perfect");
    expect(gradeDrinkPour(0.54, "draft_beer", 0.16)).toBe("good");
    expect(gradeDrinkPour(0.75, "draft_beer", 0.32)).toBe("bad"); // foam-over!
    expect(gradeDrinkPour(0.78, "draft_beer", 0.25)).toBe("bad"); // overflow total > 1.0!

    // Full tray-carried Draft Beer flow under Silver+ Cooksta + Heavy Rain + high combo -> tip strictly <= 35%
    let s = enterPrep(
      8301,
      {
        pantry: { amber_snapper: 5, sunburst_tang: 5, coral_clown: 5, skipjack_tuna: 5 },
        reputation: { rank: "silver", likes: 45, highestDishTaste: 100, researchedRecipeCount: 0, bestNightRevenueGold: 0 },
      },
      { day: 4, weather: "heavy_rain" },
    );
    s = stepWith(s, { command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_amber_snapper", servings: 2, autoSupply: true } }).state;
    s = stepWith(s, { command: { type: "set_menu_slot", slotIndex: 1, recipeId: "sushi_sunburst_tang", servings: 2, autoSupply: true } }).state;
    s = stepWith(s, { command: { type: "set_menu_slot", slotIndex: 2, recipeId: "sushi_coral_clown", servings: 2, autoSupply: true } }).state;
    s = stepWith(s, { command: { type: "set_menu_slot", slotIndex: 3, recipeId: "sushi_skipjack_tuna", servings: 2, autoSupply: true } }).state;
    s = stepWith(s, { command: { type: "open_sushi_service" } }).state;

    const seat2 = s.sushi!.seats[2]!;
    s = finalizeSimState({
      ...s,
      sushi: {
        ...s.sushi!,
        spawnCooldownSec: 99,
        dishesServed: 10, // max combo multiplier!
        server: { ...s.sushi!.server, x: s.sushi!.drinkStationX },
        seats: s.sushi!.seats.map((st, idx) => (idx === 2 ? { ...st, occupantId: 40 } : st)),
        customers: [
          {
            id: 40,
            archetypeId: "guest_a",
            tierLevel: 3,
            seatIndex: 2,
            x: seat2.x,
            state: "waiting_drink",
            stateTimerSec: 0,
            maxWaitSec: 30,
            angerTimerSec: 0,
            maxAngerSec: 6,
            wantsDrink: "draft_beer",
            drinkServedGrade: null,
            orderedRecipeId: null,
            likesRollReady: false,
            satisfaction: 0.7,
            isPartyGuest: false,
          },
        ],
      },
    });

    // Start pour at drinkStationX
    s = stepWith(s, { interactPressed: true }).state;
    expect(s.sushi!.activeQte?.kind).toBe("pour_drink");
    if (s.sushi!.activeQte?.kind === "pour_drink") {
      expect(s.sushi!.activeQte.drink).toBe("draft_beer");
    }
    // Pour into Draft Beer sweet spot (~0.66 fill, ~0.22 foam)
    for (let i = 0; i < 100; i++) {
      const q = s.sushi!.activeQte;
      if (q?.kind === "pour_drink" && q.fillRatio >= 0.66) break;
      s = stepWith(s, { pourHeld: true }).state;
    }
    // Release and settle onto tray
    for (let i = 0; i < 20; i++) {
      s = stepWith(s, { pourHeld: false }).state;
    }
    expect(s.sushi!.activeQte).toBeNull();
    expect(s.sushi!.drinksServed).toBe(0); // Not teleported!
    expect(s.sushi!.server.tray.length).toBe(1);
    expect(s.sushi!.server.tray[0]!.recipeOrDrinkId).toBe("draft_beer");
    expect(s.sushi!.server.tray[0]!.pourGrade).toBe("perfect");

    // Sprint to seat 2 and serve mug from tray
    for (let i = 0; i < 80; i++) {
      if (Math.abs(s.sushi!.server.x - seat2.x) <= 0.45) break;
      s = stepWith(s, { moveX: s.sushi!.server.x < seat2.x ? 1 : -1, dashHeld: true }).state;
    }
    const tipsBefore = s.sushi!.tipsGold;
    const res = stepWith(s, { interactPressed: true });
    s = res.state;
    expect(res.events.some((e) => e.type === "drink_poured" && e.drink === "draft_beer" && e.grade === "perfect")).toBe(true);
    const drinkTip = s.sushi!.tipsGold - tipsBefore;
    expect(drinkTip).toBeGreaterThan(0);
    expect(drinkTip).toBeLessThanOrEqual(Math.floor(DRINK_CATALOG.draft_beer.baseGold * TUNING.sushi.maxDishTipRatio));
    expect(s.sushi!.customers[0]!.state).toBe("ordering");
  });

  it("rewards alternating W/S tactile Wasabi grinding cadence over same-direction spam", () => {
    const startWasabiQte = (): SimState => {
      let s = enterPrep(8302, { pantry: { amber_snapper: 3 } });
      s = stepWith(s, {
        command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_amber_snapper", servings: 2, autoSupply: false },
      }).state;
      s = stepWith(s, { command: { type: "open_sushi_service" } }).state;
      s = finalizeSimState({
        ...s,
        sushi: {
          ...s.sushi!,
          spawnCooldownSec: 99,
          wasabiCharges: 10,
          server: { ...s.sushi!.server, x: s.sushi!.wasabiStationX },
        },
      });
      return stepWith(s, { interactPressed: true }).state;
    };

    // Alternating W (+1) / S (-1) on rhythm cadence (every 7 ticks = 0.14s)
    let alt = startWasabiQte();
    expect(alt.sushi!.activeQte?.kind).toBe("grate_wasabi");
    let maxStreak = 0;
    for (let t = 0; t < 40; t++) {
      const q = alt.sushi!.activeQte;
      if (!q || q.kind !== "grate_wasabi" || q.completed) break;
      if ((q.rhythmStreak ?? 0) > maxStreak) maxStreak = q.rhythmStreak ?? 0;
      const stroke = t % 7 === 0 ? (q.expectedDir ?? 1) : 0;
      alt = stepWith(alt, { grateDelta: stroke }).state;
    }

    // Same-direction spam (+1 only) over the same 40 ticks
    let spam = startWasabiQte();
    for (let t = 0; t < 40; t++) {
      const q = spam.sushi!.activeQte;
      if (!q || q.kind !== "grate_wasabi" || q.completed) break;
      const stroke = t % 7 === 0 ? 1 : 0;
      spam = stepWith(spam, { grateDelta: stroke }).state;
    }

    expect(maxStreak).toBeGreaterThanOrEqual(3);
    expect(alt.sushi!.wasabiCharges).toBeGreaterThan(spam.sushi!.wasabiCharges);
  });
});

describe("Sprint 2B: Nocturnal Night Dive Table, Weather Gameplay Modifiers & Determinism", () => {
  it("spawns exclusive NIGHT_REEF_SPECIES +50% rares, 1.35x predator aggression & high-value nocturnal recipes on Night Dive", () => {
    expect(NIGHT_REEF_SPECIES.length).toBe(4);
    expect(NOCTURNAL_SUSHI_RECIPES.length).toBe(4);

    // Nocturnal recipes pay 1.6x–2.0x+ comparable daytime Shallows species
    const dayMoray = getRecipeById("sushi_ember_moray")!;
    const nightMoray = getRecipeById("sushi_nocturnal_moray")!;
    const dayTuna = getRecipeById("sushi_skipjack_tuna")!;
    const nightTuna = getRecipeById("sushi_night_reef_tuna")!;
    expect(nightMoray.basePriceGold / dayMoray.basePriceGold).toBeGreaterThanOrEqual(1.6);
    expect(nightTuna.basePriceGold / dayTuna.basePriceGold).toBeGreaterThanOrEqual(1.6);

    const base = createInitialSimState(8401);
    const dayDive = createDiveState(base.meta, 8401, 2, false, "sunny");
    const nightDive = createDiveState(base.meta, 8401, 2, true, "sunny");

    // Daytime has ZERO nocturnal species; Night Dive spawns all 4 + passes 100% BFS reachability
    const nocturnalIds = new Set(NIGHT_REEF_SPECIES.map((sp) => sp.id));
    expect(dayDive.creatures.some((c) => nocturnalIds.has(c.speciesId))).toBe(false);
    for (const sp of NIGHT_REEF_SPECIES) {
      expect(nightDive.creatures.some((c) => c.speciesId === sp.id)).toBe(true);
    }
    expect(verifyBlueHoleReachability(nightDive).ok).toBe(true);

    // +50% rare encounter rate on Night Dive (e.g. gilded_opah 1 -> 2, bluefin_tuna 2 -> 3)
    const dayRares = dayDive.creatures.filter((c) => c.speciesId === "gilded_opah" || c.speciesId === "bluefin_tuna").length;
    const nightRares = nightDive.creatures.filter((c) => c.speciesId === "gilded_opah" || c.speciesId === "bluefin_tuna").length;
    expect(nightRares).toBeGreaterThan(dayRares);

    // 1.35x predator aggression radius on Night Dive: territorial predator (base 6.6m -> night 8.91m) at 7.8m aggros only at night
    const testAggro = (isNight: boolean): boolean => {
      const dive = createDiveState(base.meta, 8402, 2, isNight, "sunny");
      const predator = dive.creatures.find((c) => c.behavior === "territorial")!;
      let s: SimState = finalizeSimState({
        ...base,
        phase: "dive",
        dive: {
          ...dive,
          diver: { ...dive.diver, x: predator.x - 7.8, y: predator.y },
          creatures: [{ ...predator, aiState: "patrol", aggroTargetActive: false }],
        },
      });
      s = stepWith(s, {}).state;
      return s.dive!.creatures[0]!.aggroTargetActive;
    };
    expect(testAggro(false)).toBe(false);
    expect(testAggro(true)).toBe(true);

    // Night Dive +50% 3★ preservation on harpoon takedowns (daytime harpoon stays strictly capped at 2★)
    const runHarpoonCaptureStars = (isNight: boolean): number => {
      let threeStars = 0;
      for (let seed = 1; seed <= 20; seed++) {
        const dive = createDiveState(base.meta, 9000 + seed, 2, isNight, "sunny");
        const fish = dive.creatures.find((c) => c.speciesId === "cobalt_sardine")!;
        let s: SimState = finalizeSimState({
          ...base,
          rngState: (0x12345678 + seed * 9973) >>> 0,
          phase: "dive",
          dive: {
            ...dive,
            diver: { ...dive.diver, x: 0, y: 10, aimAngleRad: 0 },
            creatures: [{ ...fish, x: 2.0, y: 10, hp: 8, maxHp: 8, aiState: "patrol", potentialStar: 3 }],
          },
        });
        s = stepWith(s, { primaryPressed: true, aimX: 1, aimY: 0 }).state;
        for (let t = 0; t < 25 && s.dive!.bag.length === 0; t++) {
          s = stepWith(s, {}).state;
        }
        if (s.dive!.bag[0]?.starRank === 3) threeStars += 1;
      }
      return threeStars;
    };
    expect(runHarpoonCaptureStars(false)).toBe(0);
    expect(runHarpoonCaptureStars(true)).toBeGreaterThanOrEqual(5);
  });

  it("applies weather gameplay effects (Heavy Rain storm crossovers/currents/+15% tips, Fog bonus salvage & stealth)", () => {
    const base = createInitialSimState(8410);
    const sunnyDive = createDiveState(base.meta, 8410, 3, false, "sunny");
    const stormDive = createDiveState(base.meta, 8410, 3, false, "heavy_rain");
    const fogDive = createDiveState(base.meta, 8410, 3, false, "fog");

    // Heavy Rain: crossover bluefin_tuna & great_barracuda in Shallows (y <= 46m) + 1.4x currents + +15% dining tips
    expect(stormDive.creatures.some((c) => c.speciesId === "bluefin_tuna" && c.y <= 46)).toBe(true);
    expect(stormDive.creatures.some((c) => c.speciesId === "great_barracuda" && c.y <= 46)).toBe(true);
    expect(Math.abs(stormDive.currentZones[0]!.forceX)).toBeGreaterThan(Math.abs(sunnyDive.currentZones[0]!.forceX) * 1.3);
    expect(getWeatherDiningModifiers("heavy_rain").tipMultiplier).toBeCloseTo(1.15, 4);
    expect(verifyBlueHoleReachability(stormDive).ok).toBe(true);

    // Fog: extra salvage/ore spawns + 100% reachability
    expect(fogDive.pickups.length).toBeGreaterThan(sunnyDive.pickups.length);
    expect(verifyBlueHoleReachability(fogDive).ok).toBe(true);
  });

  it("maintains bit-for-bit twin-replay hashSimState() determinism across Night Dive, weather & Sprint 2B Sushi Bar", () => {
    const runTwin = (): string => {
      let s = createInitialSimState(0x2b2b2026);
      s = stepWith(s, { command: { type: "start_new_game", seed: 0x2b2b2026 } }).state;
      s = finalizeSimState({
        ...s,
        day: 4,
        weather: "heavy_rain",
        meta: {
          ...s.meta,
          gold: 1200,
          pantry: {
            amber_snapper: 8,
            sunburst_tang: 8,
            sea_kelp: 4,
            coral_clown: 6,
            biolum_reef_squid: 4,
          },
          reputation: { rank: "silver", likes: 45, highestDishTaste: 110, researchedRecipeCount: 0, bestNightRevenueGold: 0 },
          staff: [{ staffId: "staff_hana", level: 4, assignment: "hall", dispatchDaysRemaining: 0 }],
        },
      });
      s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
      s = stepWith(s, { command: { type: "research_recipe", recipeId: "sig_kelp_reef_moriawase" } }).state;
      s = stepWith(s, { command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sig_kelp_reef_moriawase", servings: 1, autoSupply: true } }).state;
      s = stepWith(s, { command: { type: "set_menu_slot", slotIndex: 1, recipeId: "sushi_biolum_reef_squid", servings: 1, autoSupply: true } }).state;
      s = stepWith(s, { command: { type: "set_menu_slot", slotIndex: 2, recipeId: "sushi_coral_clown", servings: 1, autoSupply: true } }).state;
      s = stepWith(s, { command: { type: "open_sushi_service" } }).state;
      for (let t = 0; t < 240; t++) {
        const su = s.sushi;
        if (!su) break;
        const moveX = t % 60 < 30 ? 1 : -1;
        s = stepWith(s, {
          moveX,
          dashHeld: t % 20 < 8,
          interactPressed: t % 15 === 0,
          pourHeld: su.activeQte?.kind === "pour_drink" && su.activeQte.fillRatio < 0.66,
          grateDelta: su.activeQte?.kind === "grate_wasabi" && t % 6 === 0 ? (su.activeQte.expectedDir ?? 1) : 0,
        }).state;
      }
      return hashSimState(s);
    };
    const h1 = runTwin();
    const h2 = runTwin();
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{8}$/);
  });
});
