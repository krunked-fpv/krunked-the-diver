import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CONTROLS_PROFILE,
  DEFAULT_RENDER_SETTINGS,
  SAVE_STORAGE_KEY,
  SIM_FIXED_DT,
  createInitialSimState,
  createNeutralInputFrame,
  type InputFrame,
  type SimEvent,
  type SimState,
  type SushiServiceState,
} from "../contracts/index.js";
import { ASSET_KEY_SET } from "../assets/manifest.js";
import { buildProceduralAtlas } from "../assets/proceduralPack.js";
import { MAX_ACTIVE_VOICES, SynthAudioEngine } from "../audio/synthAudio.js";
import { SaveManager, hydrateSimStateFromSave, type StorageLike } from "../app/saveManager.js";
import {
  ENHANCE_FILLET_STEPS,
  RECIPE_PRICE_SCALE_PER_LEVEL,
  REPUTATION_THRESHOLDS,
  SUSHI_RECIPES,
  TUNING,
  computeReputationRank,
  getRecipeById,
  getRecipeEnhanceFilletCost,
  getRecipePrice,
} from "../data/index.js";
import { WebGL2DiverRenderer } from "../render/WebGL2DiverRenderer.js";
import {
  computeServiceCombo,
  createSeededDebugSushiService,
  finalizeSimState,
  gradeDrinkPour,
  hashSimState,
  stepSim,
} from "./index.js";

function stepWith(
  state: SimState,
  partial: Partial<InputFrame>,
): { state: SimState; events: readonly SimEvent[] } {
  const input: InputFrame = { ...createNeutralInputFrame(state.tick + 1), ...partial };
  return stepSim(state, input);
}

function enterPrepWithPantry(seed: number, pantry: Record<string, number>, gold = 50): SimState {
  let s = createInitialSimState(seed);
  s = stepWith(s, { command: { type: "start_new_game", seed } }).state;
  s = finalizeSimState({
    ...s,
    meta: { ...s.meta, gold, pantry },
  });
  s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
  expect(s.phase).toBe("sushi_prep");
  expect(s.dive).toBeNull();
  expect(s.sushi).not.toBeNull();
  return s;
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

describe("Slice 2B Night Sushi Bar deterministic simulation", () => {
  it("maps every sushi recipe to a valid manifest sprite key and consumes/auto-supplies pantry stock on order", () => {
    for (const rec of SUSHI_RECIPES) {
      expect(ASSET_KEY_SET.has(rec.spriteKey)).toBe(true);
      expect(rec.basePriceGold).toBeGreaterThan(0);
      expect(rec.baseTaste).toBeGreaterThan(0);
    }

    let s = enterPrepWithPantry(1001, { sunburst_tang: 4, amber_snapper: 2 });

    // Refuses to open service while menu has 0 stocked servings
    const refused = stepWith(s, { command: { type: "open_sushi_service" } });
    expect(refused.state.phase).toBe("sushi_prep");

    // Assign 1 serving of Sunburst Tang with auto-supply enabled -> leaves 3 reserve fillets in pantry
    s = stepWith(s, {
      command: {
        type: "set_menu_slot",
        slotIndex: 0,
        recipeId: "sushi_sunburst_tang",
        servings: 1,
        autoSupply: true,
      },
    }).state;
    expect(s.meta.pantry["sunburst_tang"]).toBe(3);
    expect(s.sushi!.menu[0]!.stockedServings).toBe(1);
    expect(s.sushi!.menu[0]!.autoSupply).toBe(true);

    // Reject duplicate assignment of same recipe to another slot without altering stock
    const dup = stepWith(s, {
      command: {
        type: "set_menu_slot",
        slotIndex: 1,
        recipeId: "sushi_sunburst_tang",
        servings: 1,
        autoSupply: false,
      },
    }).state;
    expect(dup.sushi!.menu[1]!.recipeId).toBeNull();
    expect(dup.meta.pantry["sunburst_tang"]).toBe(3);

    // Open service and seat a customer directly in "ordering" state
    s = stepWith(s, { command: { type: "open_sushi_service" } }).state;
    expect(s.phase).toBe("sushi_service");
    const sushi = s.sushi!;
    const seat0 = sushi.seats[0]!;
    const withGuest: SushiServiceState = {
      ...sushi,
      seats: sushi.seats.map((st, idx) => (idx === 0 ? { ...st, occupantId: 77 } : st)),
      customers: [
        {
          id: 77,
          archetypeId: "guest_b",
          tierLevel: 1,
          seatIndex: 0,
          x: seat0.x,
          state: "ordering",
          stateTimerSec: 0.64,
          maxWaitSec: 30,
          angerTimerSec: 0,
          maxAngerSec: 6,
          wantsDrink: null,
          drinkServedGrade: null,
          orderedRecipeId: null,
          likesRollReady: false,
          satisfaction: 1,
          isPartyGuest: false,
        },
      ],
    };
    s = finalizeSimState({ ...s, sushi: withGuest });
    const res = stepWith(s, {});
    s = res.state;
    expect(res.events.some((e) => e.type === "customer_ordered" && e.recipeId === "sushi_sunburst_tang")).toBe(true);
    // Ordered serving incremented soldServings to 1 and auto-supply replenished stockedServings back to 1 from pantry (3 -> 2)
    expect(s.sushi!.menu[0]!.soldServings).toBe(1);
    expect(s.sushi!.menu[0]!.stockedServings).toBe(1);
    expect(s.meta.pantry["sunburst_tang"]).toBe(2);

    // Turning off auto-supply and skipping prep on a fresh night refunds stocked prep servings cleanly
    let prepSkip = enterPrepWithPantry(1002, { amber_snapper: 5 });
    prepSkip = stepWith(prepSkip, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_amber_snapper", servings: 3, autoSupply: false },
    }).state;
    expect(prepSkip.meta.pantry["amber_snapper"]).toBe(2);
    prepSkip = stepWith(prepSkip, { command: { type: "acknowledge_summary" } }).state;
    expect(prepSkip.phase).toBe("boat");
    expect(prepSkip.day).toBe(2);
    expect(prepSkip.meta.pantry["amber_snapper"]).toBe(5);
  });

  it("runs chef cooking queue -> pass pickup -> stamina dash without spilling -> customer serve -> tip payout & bussing", () => {
    let s = enterPrepWithPantry(2002, { amber_snapper: 4 });
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_amber_snapper", servings: 3, autoSupply: false },
    }).state;
    s = stepWith(s, { command: { type: "open_sushi_service" } }).state;

    const recipe = getRecipeById("sushi_amber_snapper")!;
    const seat3 = s.sushi!.seats[3]!;
    s = finalizeSimState({
      ...s,
      sushi: {
        ...s.sushi!,
        spawnCooldownSec: 99,
        server: { ...s.sushi!.server, x: s.sushi!.kitchenPassX },
        seats: s.sushi!.seats.map((st, idx) => (idx === 3 ? { ...st, occupantId: 10 } : st)),
        customers: [
          {
            id: 10,
            archetypeId: "guest_a",
            tierLevel: 1,
            seatIndex: 3,
            x: seat3.x,
            state: "waiting_food",
            stateTimerSec: 0,
            maxWaitSec: TUNING.sushi.foodWaitSec,
            angerTimerSec: 0,
            maxAngerSec: 6,
            wantsDrink: null,
            drinkServedGrade: null,
            orderedRecipeId: recipe.id,
            likesRollReady: false,
            satisfaction: 1,
            isPartyGuest: false,
          },
        ],
      },
    });

    // Advance until Chef Kuro finishes cooking and plates onto the pass
    const cookTicks = Math.ceil(recipe.cookDurationSec / SIM_FIXED_DT) + 5;
    let readyFired = false;
    for (let i = 0; i < cookTicks; i++) {
      const res = stepWith(s, {});
      s = res.state;
      if (res.events.some((e) => e.type === "dish_ready")) readyFired = true;
    }
    expect(readyFired).toBe(true);
    expect(s.sushi!.passPlates.length).toBe(1);
    expect(s.sushi!.wasabiCharges).toBe(100 - TUNING.sushi.wasabiCostPerDish);

    // Pick up plated dish at kitchen pass
    s = stepWith(s, { interactPressed: true }).state;
    expect(s.sushi!.passPlates.length).toBe(0);
    expect(s.sushi!.server.tray.length).toBe(1);

    // Dash-serve all the way toward seat 3; stamina drains but plate never spills and chef does not duplicate-cook
    const startStamina = s.sushi!.server.stamina;
    for (let i = 0; i < 65; i++) {
      if (s.sushi!.server.x >= seat3.x - 0.55) break;
      s = stepWith(s, { moveX: 1, dashHeld: true }).state;
    }
    // Let momentum settle cleanly within tightened 0.85 seatInteractRadius
    for (let i = 0; i < 40; i++) {
      const dx = seat3.x - s.sushi!.server.x;
      if (Math.abs(dx) <= 0.35 && Math.abs(s.sushi!.server.vx) < 0.25) break;
      s = stepWith(s, { moveX: Math.abs(dx) > 0.25 ? Math.sign(dx) : 0 }).state;
    }
    expect(s.sushi!.server.stamina).toBeLessThan(startStamina);
    expect(s.sushi!.server.tray.length).toBe(1);
    expect(s.sushi!.cookingSlots.every((cs) => cs.recipeId === null)).toBe(true);

    // Serve seated guest -> revenue + positive tip + combo increment
    const serveRes = stepWith(s, { interactPressed: true });
    s = serveRes.state;
    const servedEv = serveRes.events.find((e) => e.type === "dish_served");
    expect(servedEv).toBeDefined();
    expect(s.sushi!.server.tray.length).toBe(0);
    expect(s.sushi!.revenueGold).toBe(recipe.basePriceGold);
    expect(s.sushi!.tipsGold).toBeGreaterThan(0);
    expect(s.sushi!.dishesServed).toBe(1);
    expect(computeServiceCombo(s.sushi!).multiplier).toBeGreaterThan(1.0);

    // Wait until guest finishes eating and leaves dirty dish, then bus it for clean tip bonus
    const eatTicks = Math.ceil(TUNING.sushi.eatingDurationSec / SIM_FIXED_DT) + 4;
    for (let i = 0; i < eatTicks; i++) {
      s = stepWith(s, {}).state;
    }
    expect(s.sushi!.customersSatisfied).toBe(1);
    expect(s.sushi!.seats[3]!.hasTrash).toBe(true);
    const tipsBeforeClean = s.sushi!.tipsGold;
    for (let i = 0; i < 50 && s.sushi!.seats[3]!.hasTrash; i++) {
      s = stepWith(s, { interactHeld: true }).state;
    }
    expect(s.sushi!.seats[3]!.hasTrash).toBe(false);
    expect(s.sushi!.tablesCleaned).toBe(1);
    expect(s.sushi!.tipsGold).toBe(tipsBeforeClean + TUNING.sushi.cleanTipGold);
  });

  it("grades the Green Tea pour window accurately and pays perfect bonus tips", () => {
    expect(gradeDrinkPour(0.3)).toBe("bad");
    expect(gradeDrinkPour(0.62)).toBe("good");
    expect(gradeDrinkPour(0.8)).toBe("perfect");
    expect(gradeDrinkPour(0.92)).toBe("good");
    expect(gradeDrinkPour(1.0)).toBe("bad");

    let s = enterPrepWithPantry(3003, { sunburst_tang: 3 });
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_sunburst_tang", servings: 2, autoSupply: false },
    }).state;
    s = stepWith(s, { command: { type: "open_sushi_service" } }).state;

    const seat0 = s.sushi!.seats[0]!;
    s = finalizeSimState({
      ...s,
      sushi: {
        ...s.sushi!,
        spawnCooldownSec: 99,
        server: { ...s.sushi!.server, x: s.sushi!.drinkStationX },
        seats: s.sushi!.seats.map((st, idx) => (idx === 0 ? { ...st, occupantId: 21 } : st)),
        customers: [
          {
            id: 21,
            archetypeId: "guest_a",
            tierLevel: 1,
            seatIndex: 0,
            x: seat0.x,
            state: "waiting_drink",
            stateTimerSec: 0,
            maxWaitSec: TUNING.sushi.drinkWaitSec,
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

    // Open pour QTE at the Tea Kettle; a brief 5-tick release tail must not prematurely fail the pour
    s = stepWith(s, { interactPressed: true }).state;
    expect(s.sushi!.activeQte?.kind).toBe("pour_drink");
    for (let i = 0; i < 5; i++) {
      s = stepWith(s, { pourHeld: true }).state;
    }
    s = stepWith(s, { pourHeld: false }).state;
    expect(s.sushi!.activeQte?.kind).toBe("pour_drink");
    if (s.sushi!.activeQte?.kind === "pour_drink") {
      expect(s.sushi!.activeQte.released).toBe(false);
    }

    // Hold pour until fillRatio lands squarely inside sweet spot (0.72..0.88)
    for (let i = 0; i < 120; i++) {
      const q = s.sushi!.activeQte;
      if (q?.kind === "pour_drink" && q.fillRatio >= 0.79) break;
      s = stepWith(s, { pourHeld: true }).state;
    }
    const qMid = s.sushi!.activeQte;
    expect(qMid?.kind).toBe("pour_drink");
    if (qMid?.kind === "pour_drink") {
      expect(qMid.fillRatio).toBeGreaterThanOrEqual(TUNING.sushi.pourSweetMin);
      expect(qMid.fillRatio).toBeLessThanOrEqual(TUNING.sushi.pourSweetMax);
    }

    // Release and settle -> poured Green Tea lands on server.tray (no teleport!)
    for (let i = 0; i < 20; i++) {
      s = stepWith(s, { pourHeld: false }).state;
    }
    expect(s.sushi!.activeQte).toBeNull();
    expect(s.sushi!.drinksServed).toBe(0);
    expect(s.sushi!.server.tray.length).toBe(1);
    expect(s.sushi!.server.tray[0]!.kind).toBe("drink");
    expect(s.sushi!.server.tray[0]!.recipeOrDrinkId).toBe("green_tea");
    expect(s.sushi!.server.tray[0]!.pourGrade).toBe("perfect");

    // Walk to seat 0 and deliver tray-carried Green Tea
    for (let i = 0; i < 45; i++) {
      if (Math.abs(s.sushi!.server.x - seat0.x) <= 0.45) break;
      s = stepWith(s, { moveX: s.sushi!.server.x < seat0.x ? 1 : -1 }).state;
    }
    const deliverRes = stepWith(s, { interactPressed: true });
    s = deliverRes.state;
    const pourEv = deliverRes.events.find((e) => e.type === "drink_poured");
    expect(pourEv).toBeDefined();
    if (pourEv?.type === "drink_poured") {
      expect(pourEv.grade).toBe("perfect");
    }
    expect(s.sushi!.server.tray.length).toBe(0);
    expect(s.sushi!.drinksServed).toBe(1);
    expect(s.sushi!.perfectPours).toBe(1);
    expect(s.sushi!.tipsGold).toBeGreaterThan(0);
    expect(s.sushi!.customers[0]!.state).toBe("ordering");
  });

  it("blocks dish plating when wasabi is empty and resumes immediately after grinding refill", () => {
    let s = enterPrepWithPantry(4004, { coral_clown: 3 });
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_coral_clown", servings: 2, autoSupply: false },
    }).state;
    s = stepWith(s, { command: { type: "open_sushi_service" } }).state;

    s = finalizeSimState({
      ...s,
      sushi: {
        ...s.sushi!,
        spawnCooldownSec: 99,
        wasabiCharges: 0,
        wasabiLowWarning: false,
        server: { ...s.sushi!.server, x: s.sushi!.wasabiStationX },
        cookingSlots: s.sushi!.cookingSlots.map((slot, idx) =>
          idx === 0
            ? {
                ...slot,
                recipeId: "sushi_coral_clown",
                targetCustomerId: 33,
                progressSec: 2.38,
                durationSec: 2.4,
                ready: false,
              }
            : slot,
        ),
      },
    });

    const blockedEvents: SimEvent[] = [];
    for (let i = 0; i < 15; i++) {
      const res = stepWith(s, {});
      s = res.state;
      blockedEvents.push(...res.events);
    }
    // Dish reached 100% progress yet must remain blocked from plating while wasabi === 0
    expect(s.sushi!.passPlates.length).toBe(0);
    expect(s.sushi!.wasabiLowWarning).toBe(true);
    expect(blockedEvents.some((e) => e.type === "wasabi_alert" && e.level === "empty")).toBe(true);

    // Engage wasabi grater and pump grateDelta strokes until refilled
    s = stepWith(s, { interactPressed: true }).state;
    expect(s.sushi!.activeQte?.kind).toBe("grate_wasabi");
    const refillEvents: SimEvent[] = [];
    for (let i = 0; i < 30; i++) {
      const res = stepWith(s, { grateDelta: i % 4 === 0 ? (i % 8 === 0 ? 1 : -1) : 0 });
      s = res.state;
      refillEvents.push(...res.events);
      if (s.sushi!.passPlates.length > 0 && s.sushi!.activeQte === null) break;
    }
    expect(refillEvents.some((e) => e.type === "wasabi_refilled")).toBe(true);
    expect(refillEvents.some((e) => e.type === "dish_ready")).toBe(true);
    expect(s.sushi!.passPlates.length).toBe(1);
    // Chef immediately unblocks plating once stroke 1 adds fresh wasabi (25 -> 5); finishing the grind tops bowl back to 100
    expect(s.sushi!.wasabiCharges).toBe(100);
    expect(s.sushi!.wasabiLowWarning).toBe(false);
  });

  it("round-trips Day 1 -> Night 1 payout ledger -> Day 2 morning + volume/mute through SaveManager", () => {
    const mem = createMemoryStorage();
    const mgr = new SaveManager(mem);

    let s = enterPrepWithPantry(5005, { skipjack_tuna: 4, sunburst_tang: 2 }, 100);
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_skipjack_tuna", servings: 2, autoSupply: true },
    }).state;
    s = stepWith(s, { command: { type: "open_sushi_service" } }).state;
    expect(s.meta.pantry["skipjack_tuna"]).toBe(2);

    // Credit 1 served tuna night and let remaining timer expire cleanly to close service into night_summary
    s = finalizeSimState({
      ...s,
      sushi: {
        ...s.sushi!,
        elapsedTicks: s.sushi!.totalTicks - 1,
        remainingTicks: 1,
        revenueGold: 84,
        tipsGold: 32,
        dishesServed: 1,
        drinksServed: 1,
        perfectPours: 1,
        customersSatisfied: 1,
        likesEarned: 12,
      },
      meta: {
        ...s.meta,
        recipes: [{ recipeId: "sushi_skipjack_tuna", unlocked: true, level: 1, timesServed: 1 }],
        reputation: { ...s.meta.reputation, highestDishTaste: 88 },
      },
    });
    const closeRes = stepWith(s, {});
    s = closeRes.state;
    expect(s.phase).toBe("night_summary");
    expect(s.sushi).toBeNull();
    expect(s.dive).toBeNull();
    expect(closeRes.events.some((e) => e.type === "service_closed")).toBe(true);
    // 100 starting + 84 revenue + 32 tips - 10 Day 1 operating expense = 206
    expect(s.meta.gold).toBe(206);
    expect(s.meta.reputation.rank).toBe("bronze");
    expect(s.meta.lifetime.totalNightsServed).toBe(1);
    expect(s.meta.lifetime.totalDishesServed).toBe(1);

    // Advance to Day 2 morning
    s = stepWith(s, { command: { type: "acknowledge_summary" } }).state;
    expect(s.phase).toBe("boat");
    expect(s.day).toBe(2);
    expect(s.timeOfDay).toBe("morning");

    // Persist with muted masterVolume & custom sfx/music gains
    mgr.save(
      s,
      { ...DEFAULT_RENDER_SETTINGS, masterVolume: 0, musicVolume: 0.4, sfxVolume: 0.7 },
      DEFAULT_CONTROLS_PROFILE,
    );
    expect(mem.store.has(SAVE_STORAGE_KEY)).toBe(true);

    const loaded = mgr.load();
    expect(loaded.ok).toBe(true);
    expect(loaded.data.day).toBe(2);
    expect(loaded.data.timeOfDay).toBe("morning");
    expect(loaded.data.meta.gold).toBe(206);
    expect(loaded.data.meta.pantry["skipjack_tuna"]).toBe(2);
    expect(loaded.data.meta.pantry["sunburst_tang"]).toBe(2);
    expect(loaded.data.meta.reputation.rank).toBe("bronze");
    expect(loaded.data.meta.reputation.likes).toBe(12);
    expect(loaded.data.meta.recipes[0]?.timesServed).toBe(1);
    expect(loaded.data.renderSettings.masterVolume).toBe(0);
    expect(loaded.data.renderSettings.musicVolume).toBe(0.4);
    expect(loaded.data.renderSettings.sfxVolume).toBe(0.7);

    const hydrated = hydrateSimStateFromSave(loaded.data, "boat");
    expect(hydrated.day).toBe(2);
    expect(hydrated.meta.gold).toBe(206);
  });

  it("replays bit-for-bit identically via hashSimState() across both Dive and Sushi phases", () => {
    const runCombined = (): string[] => {
      let s = createInitialSimState(0xcafe1234);
      s = stepWith(s, { command: { type: "start_new_game", seed: 0xcafe1234 } }).state;
      s = stepWith(s, { command: { type: "launch_dive" } }).state;
      const hashes: string[] = [s.stateHash];

      for (let i = 0; i < 120; i++) {
        s = stepWith(s, {
          moveX: i % 40 < 20 ? 0.8 : -0.7,
          moveY: 0.6,
          dashHeld: i % 30 < 8,
          aimX: 1,
          aimY: 0.1,
          aimActive: i % 16 === 0,
          primaryPressed: i === 25 || i === 75,
        }).state;
        expect(s.sushi).toBeNull();
        expect(s.stateHash).toBe(hashSimState(s));
        hashes.push(s.stateHash);
      }

      // Transition into seeded Night Sushi Bar service
      const seeded = createSeededDebugSushiService(s.meta, s.day, false);
      s = finalizeSimState({
        ...s,
        phase: "sushi_service",
        timeOfDay: "evening",
        dive: null,
        sushi: seeded.sushi,
        meta: seeded.meta,
      });
      hashes.push(s.stateHash);

      for (let i = 0; i < 240; i++) {
        s = stepWith(s, {
          moveX: i % 90 < 45 ? 1 : -1,
          dashHeld: i % 45 < 15,
          interactPressed: i % 22 === 5,
          interactHeld: i % 30 >= 10 && i % 30 < 18,
          pourHeld: i % 60 < 24,
          grateDelta: i % 14 === 0 ? 1 : 0,
        }).state;
        expect(s.dive).toBeNull();
        expect(s.stateHash).toBe(hashSimState(s));
        hashes.push(s.stateHash);
      }
      return hashes;
    };

    expect(runCombined()).toEqual(runCombined());
  });

  it("caps SynthAudioEngine voice polyphony and renders sushi_service with zero Float32Array.subarray calls", () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const endedCallbacks: Array<() => void> = [];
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
      createDynamicsCompressor = () => ({
        threshold: mkParam(),
        knee: mkParam(),
        ratio: mkParam(),
        attack: mkParam(),
        release: mkParam(),
        connect: () => {},
      });
      createGain = () => ({ gain: mkParam(), connect: () => {}, disconnect: () => {} });
      createBiquadFilter = () => ({ type: "lowpass", frequency: mkParam(), Q: mkParam(), connect: () => {}, disconnect: () => {} });
      createBuffer = (_ch: number, len: number) => ({ getChannelData: () => new Float32Array(len) });
      createOscillator = () => {
        const node = {
          type: "sine",
          frequency: mkParam(),
          connect: () => {},
          disconnect: () => {},
          onended: null as null | (() => void),
          start: () => {},
          stop: () => {
            if (node.onended) endedCallbacks.push(node.onended);
          },
        };
        return node;
      };
      createBufferSource = () => {
        const node = {
          buffer: null as unknown,
          connect: () => {},
          disconnect: () => {},
          onended: null as null | (() => void),
          start: () => {},
          stop: () => {
            if (node.onended) endedCallbacks.push(node.onended);
          },
        };
        return node;
      };
    }

    (globalThis as { window?: unknown }).window = {
      AudioContext: FakeAudioContext,
      devicePixelRatio: 1,
    };

    const subarraySpy = vi.spyOn(Float32Array.prototype, "subarray");
    try {
      const audio = new SynthAudioEngine();
      audio.unlock();
      const burst: SimEvent[] = Array.from({ length: 40 }, (_, i) => ({
        type: "sfx_cue" as const,
        tick: i,
        key: "sfx_rank_up",
      }));
      audio.playEvents(burst, DEFAULT_RENDER_SETTINGS);
      expect(audio.getActiveVoiceCount()).toBeLessThanOrEqual(MAX_ACTIVE_VOICES);
      for (const fn of endedCallbacks) fn();
      expect(audio.getActiveVoiceCount()).toBe(0);
      audio.dispose();

      // Verify zero subarray allocations while rendering active sushi_service frame
      const fakeGl = {
        VERTEX_SHADER: 1,
        FRAGMENT_SHADER: 2,
        COMPILE_STATUS: 3,
        LINK_STATUS: 4,
        ELEMENT_ARRAY_BUFFER: 5,
        ARRAY_BUFFER: 6,
        STATIC_DRAW: 7,
        DYNAMIC_DRAW: 8,
        FLOAT: 9,
        BLEND: 10,
        SRC_ALPHA: 11,
        ONE_MINUS_SRC_ALPHA: 12,
        TEXTURE0: 13,
        TEXTURE_2D: 14,
        TEXTURE_MIN_FILTER: 15,
        TEXTURE_MAG_FILTER: 16,
        TEXTURE_WRAP_S: 17,
        TEXTURE_WRAP_T: 18,
        NEAREST: 19,
        CLAMP_TO_EDGE: 20,
        UNPACK_ALIGNMENT: 21,
        RGBA: 22,
        UNSIGNED_BYTE: 23,
        TRIANGLES: 24,
        UNSIGNED_SHORT: 25,
        createShader: () => ({}),
        shaderSource: () => {},
        compileShader: () => {},
        getShaderParameter: () => true,
        deleteShader: () => {},
        createProgram: () => ({}),
        attachShader: () => {},
        linkProgram: () => {},
        getProgramParameter: () => true,
        deleteProgram: () => {},
        getUniformLocation: () => ({}),
        createVertexArray: () => ({}),
        bindVertexArray: () => {},
        deleteVertexArray: () => {},
        createBuffer: () => ({}),
        bindBuffer: () => {},
        bufferData: () => {},
        bufferSubData: () => {},
        deleteBuffer: () => {},
        enableVertexAttribArray: () => {},
        vertexAttribPointer: () => {},
        enable: () => {},
        blendFunc: () => {},
        createTexture: () => ({}),
        deleteTexture: () => {},
        activeTexture: () => {},
        bindTexture: () => {},
        texParameteri: () => {},
        pixelStorei: () => {},
        texImage2D: () => {},
        viewport: () => {},
        isContextLost: () => false,
        useProgram: () => {},
        uniform1i: () => {},
        uniform1f: () => {},
        uniform2f: () => {},
        uniform3f: () => {},
        uniform4f: () => {},
        drawArrays: () => {},
        drawElements: () => {},
      } as unknown as WebGL2RenderingContext;
      const canvas = {
        width: 1280,
        height: 720,
        getContext: () => fakeGl,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
        addEventListener: () => {},
        removeEventListener: () => {},
      } as unknown as HTMLCanvasElement;
      const renderer = new WebGL2DiverRenderer(canvas, buildProceduralAtlas());
      const base = createInitialSimState(99);
      const seeded = createSeededDebugSushiService(base.meta, 1, false);
      const sushiState = finalizeSimState({
        ...base,
        phase: "sushi_service",
        timeOfDay: "evening",
        dive: null,
        sushi: seeded.sushi,
        meta: seeded.meta,
      });
      subarraySpy.mockClear();
      renderer.render(sushiState, sushiState, 0.5, 0.02, DEFAULT_RENDER_SETTINGS, [], false);
      expect(subarraySpy).not.toHaveBeenCalled();
      renderer.dispose();
    } finally {
      subarraySpy.mockRestore();
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});

describe("Sprint 2A: capped sushi tips, +35%/lv Dish Enhancement ROI, no tea-like spam & Cooksta curve", () => {
  it("caps combo multiplier at 1.4x (8 steps * 0.05) and caps dish tips strictly at <= 35% of dish price", () => {
    expect(TUNING.sushi.comboMaxSteps).toBe(8);
    expect(TUNING.sushi.comboStepBonus).toBe(0.05);
    expect(TUNING.sushi.maxDishTipRatio).toBe(0.35);
    expect(computeServiceCombo({ dishesServed: 25, perfectPours: 12, customersWalkedOut: 0 }).multiplier).toBe(1.4);

    let s = enterPrepWithPantry(6201, { skipjack_tuna: 4 });
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_skipjack_tuna", servings: 2, autoSupply: false },
    }).state;
    s = stepWith(s, { command: { type: "open_sushi_service" } }).state;

    const tuna = getRecipeById("sushi_skipjack_tuna")!;
    const seat0 = s.sushi!.seats[0]!;
    s = finalizeSimState({
      ...s,
      sushi: {
        ...s.sushi!,
        spawnCooldownSec: 99,
        dishesServed: 20,
        perfectPours: 10,
        customersWalkedOut: 0,
        server: {
          ...s.sushi!.server,
          x: seat0.x,
          tray: [{ kind: "dish", recipeOrDrinkId: tuna.id, taste: tuna.baseTaste, priceGold: tuna.basePriceGold }],
        },
        seats: s.sushi!.seats.map((st, idx) => (idx === 0 ? { ...st, occupantId: 88 } : st)),
        customers: [
          {
            id: 88,
            archetypeId: "guest_a",
            tierLevel: 1,
            seatIndex: 0,
            x: seat0.x,
            state: "waiting_food",
            stateTimerSec: 0,
            maxWaitSec: TUNING.sushi.foodWaitSec,
            angerTimerSec: 0,
            maxAngerSec: 6,
            wantsDrink: null,
            drinkServedGrade: "perfect",
            orderedRecipeId: tuna.id,
            likesRollReady: false,
            satisfaction: 1,
            isPartyGuest: false,
          },
        ],
      },
    });
    const res = stepWith(s, { interactPressed: true });
    const servedEv = res.events.find((e) => e.type === "dish_served");
    expect(servedEv).toBeDefined();
    if (servedEv && servedEv.type === "dish_served") {
      expect(servedEv.gold).toBe(tuna.basePriceGold);
      expect(servedEv.tipGold).toBeLessThanOrEqual(Math.floor(tuna.basePriceGold * 0.35));
      expect(servedEv.tipGold).toBeGreaterThan(0);
    }
  });

  it("removes +1 Cooksta Like spam on perfect tea pours while keeping tips and guest satisfaction intact", () => {
    let s = enterPrepWithPantry(6202, { amber_snapper: 3 });
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_amber_snapper", servings: 2, autoSupply: false },
    }).state;
    s = stepWith(s, { command: { type: "open_sushi_service" } }).state;

    const seat1 = s.sushi!.seats[1]!;
    s = finalizeSimState({
      ...s,
      sushi: {
        ...s.sushi!,
        spawnCooldownSec: 99,
        likesEarned: 0,
        server: { ...s.sushi!.server, x: seat1.x },
        seats: s.sushi!.seats.map((st, idx) => (idx === 1 ? { ...st, occupantId: 91 } : st)),
        customers: [
          {
            id: 91,
            archetypeId: "guest_b",
            tierLevel: 1,
            seatIndex: 1,
            x: seat1.x,
            state: "waiting_drink",
            stateTimerSec: 0,
            maxWaitSec: TUNING.sushi.drinkWaitSec,
            angerTimerSec: 0,
            maxAngerSec: 6,
            wantsDrink: "green_tea",
            drinkServedGrade: null,
            orderedRecipeId: null,
            likesRollReady: false,
            satisfaction: 0.5,
            isPartyGuest: false,
          },
        ],
        activeQte: {
          kind: "pour_drink",
          seatIndex: 1,
          customerId: 91,
          drink: "green_tea",
          fillRatio: 0.8,
          foamRatio: 0.08,
          pouring: false,
          released: true,
          settleElapsedSec: 0.21,
          totalElapsedSec: 1.5,
          maxAutoCheckSec: 4.5,
          preCheckDelaySec: 0.22,
        },
      },
    });
    // Settle places poured cup onto server tray; then serve at seat 1 -> completes drink without Like spam
    const settled = stepWith(s, {});
    expect(settled.state.sushi!.activeQte).toBeNull();
    expect(settled.state.sushi!.server.tray[0]?.kind).toBe("drink");
    const res = stepWith(settled.state, { interactPressed: true });
    expect(res.events.some((e) => e.type === "drink_poured" && e.grade === "perfect")).toBe(true);
    expect(res.state.sushi!.perfectPours).toBe(1);
    expect(res.state.sushi!.tipsGold).toBeGreaterThan(0);
    expect(res.state.sushi!.tipsGold).toBeLessThanOrEqual(Math.floor(14 * 0.35));
    expect(res.state.sushi!.customers[0]!.satisfaction).toBe(1);
    // Perfect pour must NOT spam Cooksta Likes
    expect(res.state.sushi!.likesEarned).toBe(0);
  });

  it("curves Dish Enhancement to +35%/lv with front-loaded fillets and enforces raised Cooksta rank thresholds", () => {
    expect(RECIPE_PRICE_SCALE_PER_LEVEL).toBe(0.35);
    expect(ENHANCE_FILLET_STEPS).toEqual([2, 3, 4, 6, 8, 11, 15, 20, 26]);

    const snapper = getRecipeById("sushi_amber_snapper")!;
    const lv1Price = getRecipePrice(snapper, 1);
    const lv2Price = getRecipePrice(snapper, 2);
    const lv3Price = getRecipePrice(snapper, 3);
    expect(lv2Price).toBe(Math.round(snapper.basePriceGold * 1.35));
    expect(lv3Price).toBe(Math.round(snapper.basePriceGold * 1.7));

    // Break-even servings for Lv.1 -> Lv.2: opportunity cost (2 fillets * lv1Price) / per-serving gain (~5.7 -> ~6 servings)
    const lv1CostFillets = getRecipeEnhanceFilletCost(snapper, 1)!;
    const lv2CostFillets = getRecipeEnhanceFilletCost(snapper, 2)!;
    expect(lv1CostFillets).toBe(2);
    expect(lv2CostFillets).toBe(3);
    const breakEvenLv2 = (lv1CostFillets * lv1Price) / (lv2Price - lv1Price);
    const breakEvenLv3 = (lv2CostFillets * lv2Price) / (lv3Price - lv2Price);
    expect(breakEvenLv2).toBeGreaterThanOrEqual(5);
    expect(breakEvenLv2).toBeLessThanOrEqual(7);
    expect(breakEvenLv3).toBeGreaterThanOrEqual(9);
    expect(breakEvenLv3).toBeLessThanOrEqual(15);

    // Verify exact raised Cooksta thresholds across all 6 tiers
    expect(REPUTATION_THRESHOLDS.map((t) => t.minLikes)).toEqual([0, 12, 35, 75, 140, 240]);
    expect(REPUTATION_THRESHOLDS.map((t) => t.minTaste)).toEqual([0, 35, 75, 135, 210, 310]);
    expect(computeReputationRank(11, 35)).toBe("coal");
    expect(computeReputationRank(12, 35)).toBe("bronze");
    expect(computeReputationRank(34, 75)).toBe("bronze");
    expect(computeReputationRank(35, 75)).toBe("silver");
    expect(computeReputationRank(75, 134)).toBe("silver");
    expect(computeReputationRank(75, 135)).toBe("gold");
    expect(computeReputationRank(140, 210)).toBe("platinum");
    expect(computeReputationRank(240, 310)).toBe("diamond");
  });
});
