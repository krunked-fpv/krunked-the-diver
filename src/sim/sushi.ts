/**
 * Pure deterministic 50 Hz Night Sushi Bar simulation engine.
 *
 * STRICT PURITY: ZERO DOM, ZERO browser/Node globals, ZERO Math.random().
 * All persistent numeric values are quantized to 4 decimals for stable FNV-1a hashing.
 */
import {
  SERVICE_AFTER_NIGHT_DIVE_SEC,
  SERVICE_DURATION_SEC,
  SERVICE_LAST_SPURT_RATIO,
  SIM_FIXED_DT,
  SIM_TICK_HZ,
  type ActiveServiceQte,
  type ActiveStaffMember,
  type CookingSlot,
  type DrinkKind,
  type InputFrame,
  type MenuSlotEntry,
  type MetaState,
  type NightSummary,
  type PlatedDish,
  type PourGrade,
  type RecipeProgress,
  type ReputationRank,
  type ServerEntityState,
  type ServerMoveMode,
  type ServiceCustomer,
  type ServiceSeat,
  type SimEvent,
  type SimState,
  type StaffRosterEntry,
  type SushiServiceState,
  type TrayItem,
} from "../contracts/index.js";
import {
  DRINK_CATALOG,
  MAX_HALL_STAFF,
  MAX_KITCHEN_STAFF,
  MAX_MENU_SLOTS,
  SUSHI_RECIPES,
  TUNING,
  computeKitchenCookSpeedMultiplier,
  computeReputationRank,
  computeTotalActiveStaffWages,
  getEffectiveMenuRecipePrice,
  getHallStaffStats,
  getRankIndex,
  getRecipeById,
  getRecipeEnhanceFilletCost,
  getRecipePrice,
  getRecipeTaste,
  getSpecialEventNight,
  getStaffById,
  getUnlockedSeatCount,
  type SpecialEventNightDef,
} from "../data/index.js";
import { DeterministicRng, clamp, quantize } from "./prng.js";

const S = TUNING.sushi;

// Reusable single-call scratch collections for stepSushiService (cleared before every read; zero cross-call state)
const SCRATCH_ASSIGNED_CUST_IDS = new Set<number>();
const SCRATCH_COVERED_BY_TRAY = new Map<string, number>();
const SCRATCH_CLAIMED_PLATE_IDS = new Set<number>();
const SCRATCH_CLAIMED_DRINK_CUST_IDS = new Set<number>();
const SCRATCH_CLAIMED_FOOD_CUST_IDS = new Set<number>();
const SCRATCH_CLAIMED_DIRTY_SEATS = new Set<number>();
const SCRATCH_PRE_RESERVED_CUST = new Map<number, number>();
const SCRATCH_FREE_SEATS: ServiceSeat[] = [];
const SCRATCH_STOCKED_INDICES: number[] = [];

function moveHallStaffToward(
  curX: number,
  targetX: number,
  speed: number,
  dt: number,
): { x: number; arrived: boolean } {
  const clampedTarget = clamp(targetX, S.minServerX, S.maxServerX);
  const diff = clampedTarget - curX;
  const stepDist = speed * dt;
  if (Math.abs(diff) <= Math.max(stepDist, 0.32)) {
    return { x: quantize(clampedTarget), arrived: true };
  }
  return { x: quantize(curX + Math.sign(diff) * stepDist), arrived: false };
}

function findUnclaimedFoodCustomerIdx(
  customers: readonly ServiceCustomer[],
  claimedFoodCustIds: ReadonlySet<number>,
  preferredId: number | null,
  recipeId: string,
): number {
  let fallbackIdx = -1;
  for (let i = 0; i < customers.length; i++) {
    const c = customers[i]!;
    if (c.state !== "waiting_food" || c.orderedRecipeId !== recipeId || claimedFoodCustIds.has(c.id)) {
      continue;
    }
    if (preferredId !== null && c.id === preferredId) return i;
    if (fallbackIdx < 0) fallbackIdx = i;
  }
  return fallbackIdx;
}

function findPlateIndexById(passPlates: readonly PlatedDish[], plateId: number | null): number {
  if (plateId === null) return -1;
  for (let i = 0; i < passPlates.length; i++) {
    if (passPlates[i]!.id === plateId) return i;
  }
  return -1;
}

function cloneCustomerWithTimer(c: ServiceCustomer, stateTimerSec: number): ServiceCustomer {
  return {
    id: c.id,
    archetypeId: c.archetypeId,
    tierLevel: c.tierLevel,
    seatIndex: c.seatIndex,
    x: c.x,
    state: c.state,
    stateTimerSec,
    maxWaitSec: c.maxWaitSec,
    angerTimerSec: c.angerTimerSec,
    maxAngerSec: c.maxAngerSec,
    wantsDrink: c.wantsDrink,
    drinkServedGrade: c.drinkServedGrade,
    orderedRecipeId: c.orderedRecipeId,
    likesRollReady: c.likesRollReady,
    satisfaction: c.satisfaction,
    isPartyGuest: c.isPartyGuest,
  };
}

function cloneCustomerWithX(c: ServiceCustomer, x: number): ServiceCustomer {
  return {
    id: c.id,
    archetypeId: c.archetypeId,
    tierLevel: c.tierLevel,
    seatIndex: c.seatIndex,
    x,
    state: c.state,
    stateTimerSec: c.stateTimerSec,
    maxWaitSec: c.maxWaitSec,
    angerTimerSec: c.angerTimerSec,
    maxAngerSec: c.maxAngerSec,
    wantsDrink: c.wantsDrink,
    drinkServedGrade: c.drinkServedGrade,
    orderedRecipeId: c.orderedRecipeId,
    likesRollReady: c.likesRollReady,
    satisfaction: c.satisfaction,
    isPartyGuest: c.isPartyGuest,
  };
}

interface MutableServiceTally {
  revenueGold: number;
  tipsGold: number;
  dishesServed: number;
  drinksServed: number;
  perfectPours: number;
  customersWalkedOut: number;
  likesEarned: number;
  bestDishGold: number;
  meta: MetaState;
}

const SCRATCH_SERVICE_TALLY: MutableServiceTally = {
  revenueGold: 0,
  tipsGold: 0,
  dishesServed: 0,
  drinksServed: 0,
  perfectPours: 0,
  customersWalkedOut: 0,
  likesEarned: 0,
  bestDishGold: 0,
  meta: null as unknown as MetaState,
};

function applyDrinkPourCompletion(
  tally: MutableServiceTally,
  customers: ServiceCustomer[],
  customerId: number,
  drink: DrinkKind,
  grade: PourGrade,
  nextTick: number,
  events: SimEvent[],
): void {
  const def = DRINK_CATALOG[drink];
  const combo = computeServiceCombo({
    dishesServed: tally.dishesServed,
    perfectPours: tally.perfectPours,
    customersWalkedOut: tally.customersWalkedOut,
  });
  const baseGold = grade === "bad" ? def.badGold : def.baseGold;
  const tipGold =
    grade === "perfect"
      ? Math.round(def.perfectTipGold * combo.multiplier)
      : grade === "good"
        ? def.goodTipGold
        : 0;
  tally.revenueGold += baseGold;
  tally.tipsGold += tipGold;
  tally.drinksServed += 1;
  if (grade === "perfect") {
    tally.perfectPours += 1;
  }
  if (baseGold + tipGold > tally.bestDishGold) {
    tally.bestDishGold = baseGold + tipGold;
  }

  let cIdx = -1;
  for (let i = 0; i < customers.length; i++) {
    if (customers[i]!.id === customerId) {
      cIdx = i;
      break;
    }
  }
  if (cIdx >= 0 && customers[cIdx]!.state === "waiting_drink") {
    customers[cIdx] = {
      ...customers[cIdx]!,
      state: "ordering",
      stateTimerSec: 0,
      wantsDrink: null,
      drinkServedGrade: grade,
      satisfaction: grade === "perfect" ? 1 : grade === "good" ? 0.82 : 0.48,
    };
  }
  events.push({
    type: "drink_poured",
    tick: nextTick,
    customerId,
    drink,
    grade,
    gold: baseGold + tipGold,
  });
  events.push({
    type: "sfx_cue",
    tick: nextTick,
    key: grade === "perfect" ? "sfx_pour_perfect" : grade === "good" ? "sfx_coin_tip" : "sfx_pour_bad",
    gain: 0.9,
  });
}

function applyDishServeCompletion(
  tally: MutableServiceTally,
  customers: ServiceCustomer[],
  custIdx: number,
  servedItem: TrayItem,
  specialEvent: ReturnType<typeof getSpecialEventNight>,
  nextTick: number,
  events: SimEvent[],
): void {
  const cust = customers[custIdx]!;
  const patienceRatio = clamp(1 - cust.stateTimerSec / Math.max(1, cust.maxWaitSec), 0, 1);
  const drinkBonus = cust.drinkServedGrade === "perfect" ? 0.08 : cust.drinkServedGrade === "good" ? 0.04 : 0;
  const combo = computeServiceCombo({
    dishesServed: tally.dishesServed,
    perfectPours: tally.perfectPours,
    customersWalkedOut: tally.customersWalkedOut,
  });
  const rawTipRatio = (0.06 + patienceRatio * 0.12 + drinkBonus) * combo.multiplier;
  const cappedTipRatio = Math.min(S.maxDishTipRatio, rawTipRatio);
  const maxTipGold = Math.max(1, Math.floor(servedItem.priceGold * S.maxDishTipRatio));
  const tipGold = Math.max(
    1,
    Math.min(maxTipGold, Math.round(servedItem.priceGold * cappedTipRatio)),
  );
  const liked = patienceRatio >= 0.35 || cust.drinkServedGrade === "perfect";
  tally.revenueGold += servedItem.priceGold;
  tally.tipsGold += tipGold;
  tally.dishesServed += 1;
  if (specialEvent && cust.isPartyGuest && servedItem.recipeOrDrinkId === specialEvent.featuredRecipeId) {
    tally.likesEarned += specialEvent.bonusLikesOnFeatured;
  }
  if (servedItem.priceGold + tipGold > tally.bestDishGold) {
    tally.bestDishGold = servedItem.priceGold + tipGold;
  }

  customers[custIdx] = {
    ...cust,
    state: "eating",
    stateTimerSec: 0,
    likesRollReady: liked,
    satisfaction: quantize(clamp(0.45 + patienceRatio * 0.55, 0, 1)),
  };

  tally.meta = {
    ...tally.meta,
    recipes: recordRecipeServed(tally.meta.recipes, servedItem.recipeOrDrinkId),
    reputation: {
      ...tally.meta.reputation,
      highestDishTaste: Math.max(tally.meta.reputation.highestDishTaste, servedItem.taste),
    },
  };

  events.push({
    type: "dish_served",
    tick: nextTick,
    customerId: cust.id,
    recipeId: servedItem.recipeOrDrinkId,
    gold: servedItem.priceGold,
    tipGold,
    liked,
  });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_dish_serve", gain: 0.85 });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_coin_tip", gain: 0.78 });
}

export interface ServiceComboInfo {
  readonly streak: number;
  readonly multiplier: number;
}

/** Deterministic combo/tip multiplier derived strictly from frozen SushiServiceState tallies. */
export function computeServiceCombo(sushi: Pick<SushiServiceState, "dishesServed" | "perfectPours" | "customersWalkedOut">): ServiceComboInfo {
  const streak = Math.max(
    0,
    sushi.dishesServed + sushi.perfectPours - sushi.customersWalkedOut * S.comboWalkoutPenaltySteps,
  );
  const steps = Math.min(S.comboMaxSteps, streak);
  const multiplier = Math.round((1 + steps * S.comboStepBonus) * 100) / 100;
  return { streak, multiplier };
}

/** Evaluate Green Tea / drink pour ratio against the calibrated sweet-spot fill window. */
export function gradeDrinkPour(fillRatio: number): PourGrade {
  if (fillRatio >= S.pourSweetMin && fillRatio <= S.pourSweetMax) return "perfect";
  if (fillRatio >= S.pourGoodMin && fillRatio <= S.pourGoodMax) return "good";
  return "bad";
}

export function getRecipeLevel(meta: MetaState, recipeId: string): number {
  for (let i = 0; i < meta.recipes.length; i++) {
    const entry = meta.recipes[i]!;
    if (entry.recipeId === recipeId) return Math.max(1, entry.level);
  }
  return 1;
}

export function getTotalMenuServings(sushi: SushiServiceState): number {
  let total = 0;
  for (let i = 0; i < sushi.menu.length; i++) {
    total += sushi.menu[i]!.stockedServings;
  }
  return total;
}

export function hasAvailableMenuStock(menu: readonly MenuSlotEntry[]): boolean {
  for (let i = 0; i < menu.length; i++) {
    const slot = menu[i]!;
    if (slot.recipeId !== null && slot.stockedServings > 0) return true;
  }
  return false;
}

function recordRecipeServed(recipes: readonly RecipeProgress[], recipeId: string): RecipeProgress[] {
  let found = false;
  const next = recipes.map((entry) => {
    if (entry.recipeId !== recipeId) return entry;
    found = true;
    return { ...entry, unlocked: true, timesServed: entry.timesServed + 1 };
  });
  if (!found) {
    next.push({ recipeId, unlocked: true, level: 1, timesServed: 1 });
  }
  return next;
}

function adjustPantry(
  pantry: Readonly<Record<string, number>>,
  speciesId: string,
  delta: number,
): Record<string, number> {
  const next: Record<string, number> = { ...pantry };
  const updated = Math.max(0, Math.floor((next[speciesId] ?? 0) + delta));
  if (updated <= 0) {
    delete next[speciesId];
  } else {
    next[speciesId] = updated;
  }
  return next;
}

function createInitialSeats(rank: ReputationRank = "coal"): ServiceSeat[] {
  const count = getUnlockedSeatCount(rank);
  const seats: ServiceSeat[] = [];
  const expanded = count > S.seatCount;
  const firstX = expanded ? -2.8 : S.firstSeatX;
  const spacing = expanded ? 12.2 / Math.max(1, count - 1) : S.seatSpacing;
  for (let i = 0; i < count; i++) {
    seats.push({
      seatIndex: i,
      x: quantize(firstX + i * spacing),
      locked: false,
      occupantId: null,
      hasTrash: false,
      cleanProgressSec: 0,
    });
  }
  return seats;
}

function buildActiveStaffArrays(roster: readonly StaffRosterEntry[]): {
  hallStaff: ActiveStaffMember[];
  kitchenStaff: ActiveStaffMember[];
} {
  const hallStaff: ActiveStaffMember[] = [];
  const kitchenStaff: ActiveStaffMember[] = [];
  for (let i = 0; i < roster.length; i++) {
    const entry = roster[i]!;
    if (!getStaffById(entry.staffId)) continue;
    if (entry.assignment === "hall" && hallStaff.length < MAX_HALL_STAFF) {
      hallStaff.push({
        staffId: entry.staffId,
        role: "hall",
        x: quantize(S.drinkStationX + hallStaff.length * 1.4),
        task: "idle",
        taskTargetId: null,
        taskTimerSec: 0,
        carrying: null,
      });
    } else if (entry.assignment === "kitchen" && kitchenStaff.length < MAX_KITCHEN_STAFF) {
      kitchenStaff.push({
        staffId: entry.staffId,
        role: "kitchen",
        x: quantize(S.kitchenPassX - 0.8 - kitchenStaff.length * 0.9),
        task: "idle",
        taskTargetId: null,
        taskTimerSec: 0,
        carrying: null,
      });
    }
  }
  return { hallStaff, kitchenStaff };
}

function refreshMenuPricing(
  menu: readonly MenuSlotEntry[],
  meta: MetaState,
  event: SpecialEventNightDef | null,
): MenuSlotEntry[] {
  return menu.map((slot) => {
    if (!slot.recipeId) return slot;
    const recipe = getRecipeById(slot.recipeId);
    if (!recipe) return slot;
    const lv = getRecipeLevel(meta, recipe.id);
    return {
      ...slot,
      unitPriceGold: getEffectiveMenuRecipePrice(recipe, lv, event),
      tasteValue: getRecipeTaste(recipe, lv),
    };
  });
}

function getStaffLevel(roster: readonly StaffRosterEntry[], staffId: string): number {
  for (let i = 0; i < roster.length; i++) {
    if (roster[i]!.staffId === staffId) return Math.max(1, roster[i]!.level);
  }
  return 1;
}

function createEmptyMenu(): MenuSlotEntry[] {
  const slots: MenuSlotEntry[] = [];
  for (let i = 0; i < MAX_MENU_SLOTS; i++) {
    slots.push({
      slotIndex: i,
      recipeId: null,
      stockedServings: 0,
      soldServings: 0,
      autoSupply: false,
      unitPriceGold: 0,
      tasteValue: 0,
    });
  }
  return slots;
}

function createEmptyCookingSlots(): CookingSlot[] {
  const slots: CookingSlot[] = [];
  for (let i = 0; i < S.cookingSlotCount; i++) {
    slots.push({
      slotIndex: i,
      recipeId: null,
      targetCustomerId: null,
      progressSec: 0,
      durationSec: 0,
      chefId: "chef_kuro",
      ready: false,
    });
  }
  return slots;
}

export function createSushiPrepState(
  day: number,
  nightDiveUsedToday: boolean,
  rank: ReputationRank = "coal",
  staff: readonly StaffRosterEntry[] = [],
): SushiServiceState {
  const durationSec = nightDiveUsedToday ? SERVICE_AFTER_NIGHT_DIVE_SEC : SERVICE_DURATION_SEC;
  const totalTicks = durationSec * SIM_TICK_HZ;
  const expense = S.baseOperatingExpenseGold + Math.max(0, day - 1) * S.operatingExpensePerDayGold;
  const wages = computeTotalActiveStaffWages(staff);
  const server: ServerEntityState = {
    x: -3.8,
    vx: 0,
    facing: 1,
    moveMode: "idle",
    stamina: S.maxStamina,
    maxStamina: S.maxStamina,
    exhaustedTimerSec: 0,
    tray: [],
    maxTraySlots: S.maxTraySlots,
    cleaningSeatIndex: null,
    trashHoldSec: 0,
  };
  return {
    isOpen: false,
    elapsedTicks: 0,
    totalTicks,
    remainingTicks: totalTicks,
    lastSpurtActive: false,
    counterWidthUnits: S.counterWidthUnits,
    kitchenPassX: S.kitchenPassX,
    wasabiStationX: S.wasabiStationX,
    drinkStationX: S.drinkStationX,
    trashBinX: S.trashBinX,
    server,
    wasabiCharges: S.maxWasabiCharges,
    maxWasabiCharges: S.maxWasabiCharges,
    wasabiGrindAmount: Math.round(S.maxWasabiCharges * S.wasabiStrokeProgress),
    wasabiLowWarning: false,
    activeQte: null,
    menu: createEmptyMenu(),
    cookingSlots: createEmptyCookingSlots(),
    passPlates: [],
    seats: createInitialSeats(rank),
    customers: [],
    hallStaff: [],
    kitchenStaff: [],
    spawnCooldownSec: S.initialSpawnDelaySec,
    nextEntityId: 1,
    revenueGold: 0,
    tipsGold: 0,
    operatingExpenseGold: expense,
    staffWagesGold: wages,
    dishesServed: 0,
    dishesWasted: 0,
    drinksServed: 0,
    perfectPours: 0,
    tablesCleaned: 0,
    customersSatisfied: 0,
    customersWalkedOut: 0,
    likesEarned: 0,
    bestDishGold: 0,
  };
}

export function applySetMenuSlot(
  meta: MetaState,
  sushi: SushiServiceState,
  slotIndex: number,
  recipeId: string | null,
  requestedServings: number,
  autoSupply: boolean,
  nextTick: number,
  events: SimEvent[],
  specialEvent: SpecialEventNightDef | null = null,
): { meta: MetaState; sushi: SushiServiceState } {
  if (slotIndex < 0 || slotIndex >= sushi.menu.length) {
    return { meta, sushi };
  }

  // Prevent assigning the exact same recipe into two separate menu slots
  if (recipeId !== null) {
    const duplicate = sushi.menu.some((slot) => slot.slotIndex !== slotIndex && slot.recipeId === recipeId);
    if (duplicate) {
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.55 });
      return { meta, sushi };
    }
  }

  const prevSlot = sushi.menu[slotIndex]!;
  let nextPantry: Record<string, number> = { ...meta.pantry };

  // Return currently stocked servings from this slot back into pantry before updating
  if (prevSlot.recipeId !== null && prevSlot.stockedServings > 0) {
    const prevRecipe = getRecipeById(prevSlot.recipeId);
    if (prevRecipe) {
      nextPantry = adjustPantry(nextPantry, prevRecipe.speciesId, prevSlot.stockedServings * prevRecipe.filletsPerServing);
    }
  }

  let updatedSlot: MenuSlotEntry;
  if (recipeId === null) {
    updatedSlot = {
      slotIndex,
      recipeId: null,
      stockedServings: 0,
      soldServings: prevSlot.soldServings,
      autoSupply: false,
      unitPriceGold: 0,
      tasteValue: 0,
    };
  } else {
    const recipe = getRecipeById(recipeId);
    if (!recipe) {
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.55 });
      return { meta, sushi };
    }
    const availableFillets = nextPantry[recipe.speciesId] ?? 0;
    const maxServings = Math.floor(availableFillets / recipe.filletsPerServing);
    const clampedServings = clamp(Math.floor(Number.isFinite(requestedServings) ? requestedServings : 0), 0, maxServings);
    if (clampedServings <= 0) {
      updatedSlot = {
        slotIndex,
        recipeId: null,
        stockedServings: 0,
        soldServings: prevSlot.soldServings,
        autoSupply: false,
        unitPriceGold: 0,
        tasteValue: 0,
      };
    } else {
      nextPantry = adjustPantry(nextPantry, recipe.speciesId, -(clampedServings * recipe.filletsPerServing));
      const lv = getRecipeLevel(meta, recipe.id);
      updatedSlot = {
        slotIndex,
        recipeId: recipe.id,
        stockedServings: clampedServings,
        soldServings: prevSlot.recipeId === recipe.id ? prevSlot.soldServings : 0,
        autoSupply,
        unitPriceGold: getEffectiveMenuRecipePrice(recipe, lv, specialEvent),
        tasteValue: getRecipeTaste(recipe, lv),
      };
    }
  }

  const nextMenu = sushi.menu.map((slot) => (slot.slotIndex === slotIndex ? updatedSlot : slot));
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.55 });
  return {
    meta: { ...meta, pantry: nextPantry },
    sushi: { ...sushi, menu: nextMenu },
  };
}

/** Return unserved stocked prep servings back to cold pantry when skipping evening before opening. */
export function refundMenuStockToPantry(meta: MetaState, sushi: SushiServiceState | null): MetaState {
  if (!sushi) return meta;
  let nextPantry: Record<string, number> = { ...meta.pantry };
  let changed = false;
  for (let i = 0; i < sushi.menu.length; i++) {
    const slot = sushi.menu[i]!;
    if (slot.recipeId !== null && slot.stockedServings > 0) {
      const recipe = getRecipeById(slot.recipeId);
      if (recipe) {
        nextPantry = adjustPantry(nextPantry, recipe.speciesId, slot.stockedServings * recipe.filletsPerServing);
        changed = true;
      }
    }
  }
  return changed ? { ...meta, pantry: nextPantry } : meta;
}

/** Deterministic list of top-value set_menu_slot specs built from current pantry stock. */
export function buildRecommendedMenuPlan(
  meta: MetaState,
  maxSlots = 4,
): Array<{ slotIndex: number; recipeId: string; servings: number; autoSupply: boolean }> {
  const candidates = [...SUSHI_RECIPES]
    .filter((r) => (meta.pantry[r.speciesId] ?? 0) >= r.filletsPerServing)
    .sort((a, b) => b.basePriceGold - a.basePriceGold || a.id.localeCompare(b.id));

  const plan: Array<{ slotIndex: number; recipeId: string; servings: number; autoSupply: boolean }> = [];
  for (let i = 0; i < Math.min(maxSlots, MAX_MENU_SLOTS, candidates.length); i++) {
    const recipe = candidates[i]!;
    const avail = Math.floor((meta.pantry[recipe.speciesId] ?? 0) / recipe.filletsPerServing);
    const servings = Math.min(avail, avail >= 4 ? 2 : 1);
    plan.push({
      slotIndex: i,
      recipeId: recipe.id,
      servings,
      autoSupply: avail > servings,
    });
  }
  return plan;
}

/** Spend surplus fish fillets to enhance a sushi dish's level, Taste, and Gold price. */
export function applyEnhanceRecipe(
  meta: MetaState,
  sushi: SushiServiceState | null,
  recipeId: string,
  day: number,
  nextTick: number,
  events: SimEvent[],
): { meta: MetaState; sushi: SushiServiceState | null } {
  const recipe = getRecipeById(recipeId);
  if (!recipe) return { meta, sushi };
  const currentLevel = getRecipeLevel(meta, recipe.id);
  const filletCost = getRecipeEnhanceFilletCost(recipe, currentLevel);
  if (filletCost === null) return { meta, sushi };
  const available = meta.pantry[recipe.speciesId] ?? 0;
  if (available < filletCost) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return { meta, sushi };
  }

  const nextLevel = currentLevel + 1;
  let found = false;
  const nextRecipes = meta.recipes.map((entry) => {
    if (entry.recipeId !== recipe.id) return entry;
    found = true;
    return { ...entry, unlocked: true, level: nextLevel };
  });
  if (!found) {
    nextRecipes.push({ recipeId: recipe.id, unlocked: true, level: nextLevel, timesServed: 0 });
  }

  const nextTaste = getRecipeTaste(recipe, nextLevel);
  const nextMeta: MetaState = {
    ...meta,
    pantry: adjustPantry(meta.pantry, recipe.speciesId, -filletCost),
    recipes: nextRecipes,
    reputation: {
      ...meta.reputation,
      highestDishTaste: Math.max(meta.reputation.highestDishTaste, nextTaste),
    },
  };

  const event = getSpecialEventNight(day, nextMeta.reputation.rank);
  const nextSushi = sushi
    ? { ...sushi, menu: refreshMenuPricing(sushi.menu, nextMeta, event) }
    : null;

  events.push({
    type: "recipe_updated",
    tick: nextTick,
    recipeId: recipe.id,
    newLevel: nextLevel,
    researched: false,
  });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy", gain: 0.9 });
  return { meta: nextMeta, sushi: nextSushi };
}

/** Promote Cooksta Rank immediately once Likes and highest dish Taste satisfy a higher tier. */
export function applyClaimRankUp(
  meta: MetaState,
  sushi: SushiServiceState | null,
  day: number,
  nextTick: number,
  events: SimEvent[],
): { meta: MetaState; sushi: SushiServiceState | null } {
  let highestTaste = meta.reputation.highestDishTaste;
  for (let i = 0; i < meta.recipes.length; i++) {
    const entry = meta.recipes[i]!;
    if (!entry.unlocked) continue;
    const rec = getRecipeById(entry.recipeId);
    if (rec) {
      highestTaste = Math.max(highestTaste, getRecipeTaste(rec, entry.level));
    }
  }
  const currentRank = meta.reputation.rank;
  const eligibleRank = computeReputationRank(meta.reputation.likes, highestTaste);
  if (getRankIndex(eligibleRank) <= getRankIndex(currentRank)) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.55 });
    return { meta, sushi };
  }

  const nextMeta: MetaState = {
    ...meta,
    reputation: {
      ...meta.reputation,
      rank: eligibleRank,
      highestDishTaste: highestTaste,
    },
  };
  const event = getSpecialEventNight(day, eligibleRank);
  const nextSushi =
    sushi && !sushi.isOpen
      ? {
          ...sushi,
          seats: createInitialSeats(eligibleRank),
          menu: refreshMenuPricing(sushi.menu, nextMeta, event),
        }
      : sushi;

  events.push({ type: "reputation_ranked_up", tick: nextTick, from: currentRank, to: eligibleRank });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_rank_up", gain: 0.95 });
  return { meta: nextMeta, sushi: nextSushi };
}

export function openSushiService(
  state: SimState,
  nextTick: number,
  events: SimEvent[],
): Omit<SimState, "stateHash"> | null {
  if (state.phase !== "sushi_prep" || !state.sushi) return null;
  if (getTotalMenuServings(state.sushi) <= 0) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.7 });
    return null;
  }
  const durationSec = Math.round(state.sushi.totalTicks / SIM_TICK_HZ);
  const { hallStaff, kitchenStaff } = buildActiveStaffArrays(state.meta.staff);
  const expectedSeatCount = getUnlockedSeatCount(state.meta.reputation.rank);
  const seats =
    state.sushi.seats.length === expectedSeatCount
      ? state.sushi.seats
      : createInitialSeats(state.meta.reputation.rank);
  const specialEvent = getSpecialEventNight(state.day, state.meta.reputation.rank);
  const opened: SushiServiceState = {
    ...state.sushi,
    isOpen: true,
    elapsedTicks: 0,
    remainingTicks: state.sushi.totalTicks,
    lastSpurtActive: false,
    menu: refreshMenuPricing(state.sushi.menu, state.meta, specialEvent),
    seats,
    hallStaff,
    kitchenStaff,
    staffWagesGold: computeTotalActiveStaffWages(state.meta.staff),
    spawnCooldownSec: 0.45,
  };
  events.push({ type: "service_opened", tick: nextTick, day: state.day, durationSec });
  events.push({ type: "phase_changed", tick: nextTick, from: "sushi_prep", to: "sushi_service" });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_service_gong", gain: 0.9 });
  return {
    schemaVersion: state.schemaVersion,
    tick: nextTick,
    seed: state.seed,
    rngState: state.rngState,
    phase: "sushi_service",
    previousPhase: "sushi_prep",
    day: state.day,
    timeOfDay: "evening",
    weather: state.weather,
    forecast: state.forecast,
    nightDiveUsedToday: state.nightDiveUsedToday,
    paused: false,
    hitstopTicks: 0,
    dive: null,
    sushi: opened,
    meta: state.meta,
  };
}

/** Seed realistic starter pantry fillets when warping straight to Night Sushi in F9 debug mode. */
export function ensureSeededSushiPantry(meta: MetaState): MetaState {
  const total = Object.values(meta.pantry).reduce((sum, qty) => sum + qty, 0);
  if (total > 0) return meta;
  return {
    ...meta,
    pantry: {
      sunburst_tang: 6,
      amber_snapper: 5,
      coral_clown: 5,
      skipjack_tuna: 4,
    },
  };
}

/** Build a lively pre-populated active service snapshot for instant F9 debug inspection. */
export function createSeededDebugSushiService(
  meta: MetaState,
  day: number,
  nightDiveUsedToday: boolean,
): { meta: MetaState; sushi: SushiServiceState } {
  let nextMeta = ensureSeededSushiPantry(meta);
  let sushi = createSushiPrepState(day, nightDiveUsedToday);
  const dummyEvents: SimEvent[] = [];
  for (const item of buildRecommendedMenuPlan(nextMeta, 4)) {
    const res = applySetMenuSlot(
      nextMeta,
      sushi,
      item.slotIndex,
      item.recipeId,
      Math.max(2, item.servings),
      true,
      0,
      dummyEvents,
    );
    nextMeta = res.meta;
    sushi = res.sushi;
  }

  const firstSlot = sushi.menu.find((m) => m.recipeId !== null && m.stockedServings > 0);
  const secondSlot = sushi.menu.find(
    (m) => m.recipeId !== null && m.stockedServings > 0 && m.recipeId !== firstSlot?.recipeId,
  ) ?? firstSlot;
  const firstRecipe = getRecipeById(firstSlot?.recipeId);
  const secondRecipe = getRecipeById(secondSlot?.recipeId);

  const seats = sushi.seats.map((s) => ({ ...s }));
  const customers: ServiceCustomer[] = [];
  const cookingSlots = sushi.cookingSlots.map((c) => ({ ...c }));
  const passPlates: PlatedDish[] = [];

  if (seats[0]) {
    seats[0].occupantId = 1;
    customers.push({
      id: 1,
      archetypeId: "guest_a",
      tierLevel: 1,
      seatIndex: 0,
      x: seats[0].x,
      state: "waiting_drink",
      stateTimerSec: 4.5,
      maxWaitSec: S.drinkWaitSec,
      angerTimerSec: 0,
      maxAngerSec: 6,
      wantsDrink: "green_tea",
      drinkServedGrade: null,
      orderedRecipeId: null,
      likesRollReady: false,
      satisfaction: 0.9,
      isPartyGuest: false,
    });
  }
  if (seats[2] && firstSlot && firstRecipe) {
    seats[2].occupantId = 2;
    customers.push({
      id: 2,
      archetypeId: "guest_b",
      tierLevel: 1,
      seatIndex: 2,
      x: seats[2].x,
      state: "waiting_food",
      stateTimerSec: 6.2,
      maxWaitSec: S.foodWaitSec,
      angerTimerSec: 0,
      maxAngerSec: 6,
      wantsDrink: null,
      drinkServedGrade: "perfect",
      orderedRecipeId: firstSlot.recipeId,
      likesRollReady: true,
      satisfaction: 0.95,
      isPartyGuest: false,
    });
    passPlates.push({
      id: 4,
      recipeId: firstSlot.recipeId!,
      targetCustomerId: 2,
      taste: firstSlot.tasteValue,
      priceGold: firstSlot.unitPriceGold,
      freshTicksRemaining: S.plateFreshTicks - 120,
    });
  }
  if (seats[4] && secondSlot && secondRecipe && cookingSlots[0]) {
    seats[4].occupantId = 3;
    customers.push({
      id: 3,
      archetypeId: "guest_a",
      tierLevel: 2,
      seatIndex: 4,
      x: seats[4].x,
      state: "waiting_food",
      stateTimerSec: 2.8,
      maxWaitSec: S.foodWaitSec,
      angerTimerSec: 0,
      maxAngerSec: 6,
      wantsDrink: null,
      drinkServedGrade: null,
      orderedRecipeId: secondSlot.recipeId,
      likesRollReady: false,
      satisfaction: 0.85,
      isPartyGuest: false,
    });
    cookingSlots[0] = {
      slotIndex: 0,
      recipeId: secondSlot.recipeId,
      targetCustomerId: 3,
      progressSec: quantize(secondRecipe.cookDurationSec * 0.62),
      durationSec: secondRecipe.cookDurationSec,
      chefId: "chef_kuro",
      ready: false,
    };
  }
  if (seats[1]) {
    seats[1].hasTrash = true;
  }

  const opened: SushiServiceState = {
    ...sushi,
    isOpen: true,
    elapsedTicks: 380,
    remainingTicks: Math.max(0, sushi.totalTicks - 380),
    wasabiCharges: 60,
    server: {
      ...sushi.server,
      x: quantize(S.kitchenPassX + 1.8),
      facing: 1,
      stamina: 82,
    },
    cookingSlots,
    passPlates,
    seats,
    customers,
    spawnCooldownSec: 3.4,
    nextEntityId: 5,
    revenueGold: 92,
    tipsGold: 28,
    dishesServed: 2,
    drinksServed: 1,
    perfectPours: 1,
    customersSatisfied: 2,
    likesEarned: 2,
    bestDishGold: 64,
  };
  return { meta: nextMeta, sushi: opened };
}

export function closeSushiService(
  state: SimState,
  sushi: SushiServiceState,
  meta: MetaState,
  rngState: number,
  nextTick: number,
  events: SimEvent[],
): Omit<SimState, "stateHash"> {
  let leftoverServings = 0;
  let refundedPantry: Record<string, number> | null = null;
  for (let i = 0; i < sushi.menu.length; i++) {
    const slot = sushi.menu[i]!;
    if (slot.stockedServings <= 0 || !slot.recipeId) continue;
    // Return the single trailing serving drawn automatically by Auto-Supply after a sale;
    // all unsold manually stocked (non-auto-supply or unconsumed initial) servings are wasted.
    if (slot.autoSupply && slot.soldServings > 0 && slot.stockedServings === 1) {
      const recipe = getRecipeById(slot.recipeId);
      if (recipe) {
        refundedPantry = adjustPantry(refundedPantry ?? meta.pantry, recipe.speciesId, recipe.filletsPerServing);
        continue;
      }
    }
    leftoverServings += slot.stockedServings;
  }
  const finalMeta: MetaState = refundedPantry ? { ...meta, pantry: refundedPantry } : meta;
  const staffCarriedCount = sushi.hallStaff.reduce((sum, m) => sum + (m.carrying ? 1 : 0), 0);
  const totalWasted =
    sushi.dishesWasted + leftoverServings + sushi.passPlates.length + sushi.server.tray.length + staffCarriedCount;
  const grossGold = sushi.revenueGold + sushi.tipsGold;
  const netProfitGold = grossGold - sushi.operatingExpenseGold - sushi.staffWagesGold;
  const nextGold = Math.max(0, meta.gold + netProfitGold);

  const nextLikes = meta.reputation.likes + sushi.likesEarned;
  const rankBefore = meta.reputation.rank;
  const computedRank = computeReputationRank(nextLikes, meta.reputation.highestDishTaste);
  const rankAfter = getRankIndex(computedRank) > getRankIndex(rankBefore) ? computedRank : rankBefore;

  const summary: NightSummary = {
    day: state.day,
    revenueGold: sushi.revenueGold,
    tipsGold: sushi.tipsGold,
    operatingExpenseGold: sushi.operatingExpenseGold,
    staffWagesGold: sushi.staffWagesGold,
    netProfitGold,
    dishesServed: sushi.dishesServed,
    dishesWasted: totalWasted,
    drinksServed: sushi.drinksServed,
    perfectPours: sushi.perfectPours,
    customersSatisfied: sushi.customersSatisfied,
    customersWalkedOut: sushi.customersWalkedOut,
    likesEarned: sushi.likesEarned,
    rankBefore,
    rankAfter,
    bestDishGold: sushi.bestDishGold,
  };

  events.push({ type: "service_closed", tick: nextTick, netProfitGold, likesEarned: sushi.likesEarned });
  if (rankAfter !== rankBefore) {
    events.push({ type: "reputation_ranked_up", tick: nextTick, from: rankBefore, to: rankAfter });
  }
  events.push({ type: "phase_changed", tick: nextTick, from: state.phase, to: "night_summary" });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_rank_up", gain: 0.95 });

  return {
    schemaVersion: state.schemaVersion,
    tick: nextTick,
    seed: state.seed,
    rngState,
    phase: "night_summary",
    previousPhase: state.phase,
    day: state.day,
    timeOfDay: "evening",
    weather: state.weather,
    forecast: state.forecast,
    nightDiveUsedToday: state.nightDiveUsedToday,
    paused: false,
    hitstopTicks: 0,
    dive: null,
    sushi: null,
    meta: {
      ...finalMeta,
      gold: nextGold,
      reputation: {
        ...meta.reputation,
        rank: rankAfter,
        likes: nextLikes,
        bestNightRevenueGold: Math.max(meta.reputation.bestNightRevenueGold, grossGold),
      },
      lifetime: {
        ...meta.lifetime,
        totalNightsServed: meta.lifetime.totalNightsServed + 1,
        totalDishesServed: meta.lifetime.totalDishesServed + sushi.dishesServed,
        totalGoldEarned: meta.lifetime.totalGoldEarned + Math.max(0, grossGold),
      },
      lastNightSummary: summary,
    },
  };
}

export interface SushiContextPrompt {
  readonly kind: "serve" | "pour" | "wasabi" | "pickup" | "clean" | "trash";
  readonly label: string;
  readonly seatIndex?: number;
}

/** Pure UI helper describing the primary interact prompt at the server's current counter position. */
export function describeSushiContextPrompt(sushi: SushiServiceState): SushiContextPrompt | null {
  if (sushi.activeQte) return null;
  const sx = sushi.server.x;

  // 1. Serving matching dish on tray
  for (let i = 0; i < sushi.customers.length; i++) {
    const c = sushi.customers[i]!;
    if (c.state !== "waiting_food" || !c.orderedRecipeId) continue;
    if (Math.abs(sx - c.x) > S.seatInteractRadius) continue;
    if (sushi.server.tray.some((t) => t.kind === "dish" && t.recipeOrDrinkId === c.orderedRecipeId)) {
      const name = getRecipeById(c.orderedRecipeId)?.shortName ?? c.orderedRecipeId;
      return { kind: "serve", label: `[SPACE] Serve ${name} → Seat ${c.seatIndex + 1}`, seatIndex: c.seatIndex };
    }
  }

  // 2. Pouring drink directly beside seated guest
  for (let i = 0; i < sushi.customers.length; i++) {
    const c = sushi.customers[i]!;
    if (c.state !== "waiting_drink" || !c.wantsDrink) continue;
    if (Math.abs(sx - c.x) <= S.seatInteractRadius) {
      return { kind: "pour", label: `[SPACE] Pour Green Tea → Seat ${c.seatIndex + 1}`, seatIndex: c.seatIndex };
    }
  }

  // 3. Bussing dirty plates
  for (let i = 0; i < sushi.seats.length; i++) {
    const seat = sushi.seats[i]!;
    if (seat.hasTrash && Math.abs(sx - seat.x) <= S.seatInteractRadius) {
      return { kind: "clean", label: `[HOLD SPACE] Bus Dirty Plates (Seat ${seat.seatIndex + 1})`, seatIndex: seat.seatIndex };
    }
  }

  // 4. Tea kettle dispenser station
  if (Math.abs(sx - sushi.drinkStationX) <= S.stationInteractRadius) {
    const waiting = sushi.customers.some((c) => c.state === "waiting_drink" && c.wantsDrink !== null);
    if (waiting) {
      return { kind: "pour", label: "[SPACE] Pour Green Tea at Kettle" };
    }
  }

  // 5. Wasabi grater station
  if (Math.abs(sx - sushi.wasabiStationX) <= S.stationInteractRadius && sushi.wasabiCharges < sushi.maxWasabiCharges) {
    return {
      kind: "wasabi",
      label: sushi.wasabiCharges <= 0 ? "[SPACE] GRIND WASABI — PLATING BLOCKED!" : `[SPACE] Grate Fresh Wasabi (${sushi.wasabiCharges}%)`,
    };
  }

  // 6. Kitchen pass pickup
  if (Math.abs(sx - sushi.kitchenPassX) <= S.stationInteractRadius && sushi.passPlates.length > 0) {
    if (sushi.server.tray.length < sushi.server.maxTraySlots) {
      const top = sushi.passPlates[0]!;
      const name = getRecipeById(top.recipeId)?.shortName ?? top.recipeId;
      return { kind: "pickup", label: `[SPACE] Pick Up ${name}` };
    }
  }

  // 7. Trash bin
  if (Math.abs(sx - sushi.trashBinX) <= S.stationInteractRadius && sushi.server.tray.length > 0) {
    return { kind: "trash", label: "[SPACE / X] Discard Front Plate" };
  }

  return null;
}

export function stepSushiService(
  state: SimState,
  sushi: SushiServiceState,
  input: InputFrame,
  nextTick: number,
  events: SimEvent[],
): Omit<SimState, "stateHash"> {
  const dt = SIM_FIXED_DT;
  const rng = new DeterministicRng(state.rngState);

  const elapsedTicks = sushi.elapsedTicks + 1;
  const remainingTicks = Math.max(0, sushi.totalTicks - elapsedTicks);
  const lastSpurtThreshold = Math.round(sushi.totalTicks * SERVICE_LAST_SPURT_RATIO);
  let lastSpurtActive = sushi.lastSpurtActive;
  if (!lastSpurtActive && remainingTicks > 0 && remainingTicks <= lastSpurtThreshold) {
    lastSpurtActive = true;
    events.push({ type: "service_last_spurt", tick: nextTick, remainingSec: quantize(remainingTicks * dt) });
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_service_gong", gain: 0.72 });
  }

  let serverX = sushi.server.x;
  let serverVx = sushi.server.vx;
  let serverFacing: 1 | -1 = sushi.server.facing;
  let moveMode: ServerMoveMode = sushi.server.moveMode;
  let stamina = sushi.server.stamina;
  let exhaustedTimerSec = sushi.server.exhaustedTimerSec;
  const tray: TrayItem[] = sushi.server.tray.length > 0 ? sushi.server.tray.slice() : [];
  let cleaningSeatIndex: number | null = null;
  let trashHoldSec = sushi.server.trashHoldSec;

  let wasabiCharges = sushi.wasabiCharges;
  let wasabiLowWarning = sushi.wasabiLowWarning;
  const lowThreshold = Math.round(sushi.maxWasabiCharges * S.wasabiLowRatio);
  let activeQte: ActiveServiceQte | null = sushi.activeQte ? { ...sushi.activeQte } : null;

  let menu: MenuSlotEntry[] = sushi.menu as MenuSlotEntry[];
  let menuCloned = false;
  let cookingSlots: CookingSlot[] = sushi.cookingSlots as CookingSlot[];
  let cookingCloned = false;
  const passPlates: PlatedDish[] = sushi.passPlates.length > 0 ? sushi.passPlates.slice() : [];
  let seats: ServiceSeat[] = sushi.seats as ServiceSeat[];
  let seatsCloned = false;
  const customers: ServiceCustomer[] = sushi.customers.length > 0 ? sushi.customers.slice() : [];
  const hallStaff: ActiveStaffMember[] = sushi.hallStaff.length > 0 ? sushi.hallStaff.slice() : [];
  let kitchenStaff: ActiveStaffMember[] = sushi.kitchenStaff as ActiveStaffMember[];
  let kitchenCloned = false;
  const specialEvent = getSpecialEventNight(state.day, state.meta.reputation.rank);

  let meta: MetaState = state.meta;
  let spawnCooldownSec = sushi.spawnCooldownSec;
  let nextEntityId = sushi.nextEntityId;
  let revenueGold = sushi.revenueGold;
  let tipsGold = sushi.tipsGold;
  let dishesServed = sushi.dishesServed;
  let dishesWasted = sushi.dishesWasted;
  let drinksServed = sushi.drinksServed;
  let perfectPours = sushi.perfectPours;
  let tablesCleaned = sushi.tablesCleaned;
  let customersSatisfied = sushi.customersSatisfied;
  let customersWalkedOut = sushi.customersWalkedOut;
  let likesEarned = sushi.likesEarned;
  let bestDishGold = sushi.bestDishGold;

  // 1. Active Green Tea pour / Wasabi grind minigame
  if (activeQte !== null) {
    serverVx = 0;
    trashHoldSec = 0;
    if (exhaustedTimerSec > 0) {
      exhaustedTimerSec = Math.max(0, exhaustedTimerSec - dt);
      moveMode = "exhausted";
    } else {
      moveMode = "idle";
      stamina = Math.min(sushi.server.maxStamina, stamina + S.staminaRegenIdlePerSec * 0.5 * dt);
    }

    if (input.cancelPressed) {
      activeQte = null;
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.5 });
    } else if (activeQte.kind === "pour_drink") {
      const totalElapsedSec = quantize(activeQte.totalElapsedSec + dt);
      let fillRatio = activeQte.fillRatio;
      let foamRatio = activeQte.foamRatio;
      let pouring = activeQte.pouring;
      let released = activeQte.released;
      let settleElapsedSec = activeQte.settleElapsedSec;

      if (!released) {
        const pourInput = input.pourHeld || input.interactHeld || input.primaryHeld;
        if (pourInput) {
          pouring = true;
          fillRatio = clamp(fillRatio + S.pourFillPerSec * dt, 0, 1.05);
          foamRatio = clamp(foamRatio + 0.085 * dt, 0, 0.14);
        } else if (pouring && fillRatio >= 0.12) {
          pouring = false;
          released = true;
        } else {
          pouring = false;
        }
        if (fillRatio >= 1.0 || totalElapsedSec >= activeQte.maxAutoCheckSec) {
          pouring = false;
          released = true;
        }
      }

      if (released) {
        settleElapsedSec += dt;
        if (settleElapsedSec >= activeQte.preCheckDelaySec) {
          const grade = gradeDrinkPour(fillRatio);
          SCRATCH_SERVICE_TALLY.revenueGold = revenueGold;
          SCRATCH_SERVICE_TALLY.tipsGold = tipsGold;
          SCRATCH_SERVICE_TALLY.dishesServed = dishesServed;
          SCRATCH_SERVICE_TALLY.drinksServed = drinksServed;
          SCRATCH_SERVICE_TALLY.perfectPours = perfectPours;
          SCRATCH_SERVICE_TALLY.customersWalkedOut = customersWalkedOut;
          SCRATCH_SERVICE_TALLY.likesEarned = likesEarned;
          SCRATCH_SERVICE_TALLY.bestDishGold = bestDishGold;
          SCRATCH_SERVICE_TALLY.meta = meta;
          applyDrinkPourCompletion(SCRATCH_SERVICE_TALLY, customers, activeQte.customerId, activeQte.drink, grade, nextTick, events);
          revenueGold = SCRATCH_SERVICE_TALLY.revenueGold;
          tipsGold = SCRATCH_SERVICE_TALLY.tipsGold;
          drinksServed = SCRATCH_SERVICE_TALLY.drinksServed;
          perfectPours = SCRATCH_SERVICE_TALLY.perfectPours;
          bestDishGold = SCRATCH_SERVICE_TALLY.bestDishGold;
          activeQte = null;
        } else {
          activeQte = {
            ...activeQte,
            fillRatio: quantize(fillRatio),
            foamRatio: quantize(foamRatio),
            pouring,
            released,
            settleElapsedSec: quantize(settleElapsedSec),
            totalElapsedSec,
          };
        }
      } else {
        activeQte = {
          ...activeQte,
          fillRatio: quantize(fillRatio),
          foamRatio: quantize(foamRatio),
          pouring,
          released,
          settleElapsedSec: quantize(settleElapsedSec),
          totalElapsedSec,
        };
      }
    } else if (activeQte.kind === "grate_wasabi") {
      if (activeQte.completed) {
        const nextDelay = activeQte.exitDelaySec + dt;
        activeQte = nextDelay >= S.wasabiExitDelaySec ? null : { ...activeQte, exitDelaySec: quantize(nextDelay) };
      } else {
        let stepCooldownSec = Math.max(0, activeQte.stepCooldownSec - dt);
        let progress = activeQte.progress;
        let chargesAdded = activeQte.chargesAdded;

        const stroke =
          stepCooldownSec <= 0 &&
          (input.grateDelta !== 0 ||
            input.qteTapPressed ||
            input.qteLeftPressed ||
            input.qteRightPressed);

        if (stroke) {
          progress = clamp(progress + S.wasabiStrokeProgress, 0, 1);
          const added = Math.min(sushi.maxWasabiCharges - wasabiCharges, sushi.wasabiGrindAmount);
          wasabiCharges += added;
          chargesAdded += added;
          stepCooldownSec = S.wasabiStrokeCooldownSec;
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_wasabi_grate", gain: 0.85 });
        } else if (input.interactHeld) {
          const prevBucket = Math.floor(progress * 4);
          progress = clamp(progress + S.wasabiHoldProgressPerSec * dt, 0, 1);
          const nextBucket = Math.floor(progress * 4);
          if (nextBucket > prevBucket) {
            const added = Math.min(sushi.maxWasabiCharges - wasabiCharges, sushi.wasabiGrindAmount);
            wasabiCharges += added;
            chargesAdded += added;
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_wasabi_grate", gain: 0.78 });
          }
        }

        if (wasabiCharges >= sushi.maxWasabiCharges || progress >= 1) {
          const rem = sushi.maxWasabiCharges - wasabiCharges;
          wasabiCharges = sushi.maxWasabiCharges;
          chargesAdded += rem;
          wasabiLowWarning = false;
          events.push({
            type: "wasabi_refilled",
            tick: nextTick,
            charges: wasabiCharges,
            maxCharges: sushi.maxWasabiCharges,
          });
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm", gain: 0.85 });
          activeQte = {
            ...activeQte,
            progress: 1,
            stepCooldownSec: 0,
            chargesAdded,
            completed: true,
            exitDelaySec: 0,
          };
        } else {
          wasabiLowWarning = wasabiCharges <= lowThreshold;
          activeQte = {
            ...activeQte,
            progress: quantize(progress),
            stepCooldownSec: quantize(stepCooldownSec),
            chargesAdded,
          };
        }
      }
    }
  } else {
    // 2. Side-scrolling server movement & stamina-cost dash-serving (plates stay stable without spilling)
    const dir = clamp(input.moveX, -1, 1);
    const moving = Math.abs(dir) > 0.08;
    if (dir > 0.05) serverFacing = 1;
    else if (dir < -0.05) serverFacing = -1;

    let targetSpeed = 0;
    if (exhaustedTimerSec > 0) {
      exhaustedTimerSec = Math.max(0, exhaustedTimerSec - dt);
      moveMode = "exhausted";
      targetSpeed = moving ? S.exhaustedSpeed : 0;
      if (exhaustedTimerSec === 0) {
        stamina = Math.max(stamina, 30);
      }
    } else if (input.dashHeld && moving && stamina > 0) {
      moveMode = "sprint";
      targetSpeed = S.sprintSpeed;
      const loadScale = 1 + tray.length * S.traySprintDrainFactor;
      stamina = Math.max(0, stamina - S.sprintDrainPerSec * loadScale * dt);
      if (stamina <= 0) {
        exhaustedTimerSec = S.exhaustedDurationSec;
        moveMode = "exhausted";
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_stamina_exhaust", gain: 0.85 });
      }
    } else if (moving) {
      moveMode = "walk";
      targetSpeed = S.walkSpeed;
      stamina = Math.min(sushi.server.maxStamina, stamina + S.staminaRegenWalkPerSec * dt);
    } else {
      moveMode = "idle";
      targetSpeed = 0;
      stamina = Math.min(sushi.server.maxStamina, stamina + S.staminaRegenIdlePerSec * dt);
    }

    const desiredVx = dir * targetSpeed;
    const rate = moving ? S.accel : S.decel;
    const maxDelta = rate * dt;
    if (desiredVx > serverVx) serverVx = Math.min(desiredVx, serverVx + maxDelta);
    else serverVx = Math.max(desiredVx, serverVx - maxDelta);

    serverX = clamp(serverX + serverVx * dt, S.minServerX, S.maxServerX);
    if (serverX === S.minServerX || serverX === S.maxServerX) {
      serverVx = 0;
    }

    // Hold-discard front tray plate
    if (tray.length > 0 && input.discardHeld) {
      trashHoldSec += dt;
      if (trashHoldSec >= S.discardHoldSec) {
        const dropped = tray.shift()!;
        dishesWasted += 1;
        trashHoldSec = 0;
        events.push({ type: "dish_discarded", tick: nextTick, recipeId: dropped.recipeOrDrinkId });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
      }
    } else {
      trashHoldSec = 0;
    }

    // Discrete context interaction press
    let consumedInteract = false;
    if (input.interactPressed) {
      // (a) Deliver matching dish from tray to nearest waiting customer
      let bestServeCust = -1;
      let bestServeTray = -1;
      let bestServeDist = S.seatInteractRadius + 0.001;
      for (let i = 0; i < customers.length; i++) {
        const c = customers[i]!;
        if (c.state !== "waiting_food" || !c.orderedRecipeId) continue;
        const dist = Math.abs(serverX - c.x);
        if (dist > bestServeDist) continue;
        let tIdx = -1;
        for (let ti = 0; ti < tray.length; ti++) {
          const t = tray[ti]!;
          if (t.kind === "dish" && t.recipeOrDrinkId === c.orderedRecipeId) {
            tIdx = ti;
            break;
          }
        }
        if (tIdx >= 0) {
          bestServeDist = dist;
          bestServeCust = i;
          bestServeTray = tIdx;
        }
      }

      if (bestServeCust >= 0 && bestServeTray >= 0) {
        const servedItem = tray.splice(bestServeTray, 1)[0]!;
        SCRATCH_SERVICE_TALLY.revenueGold = revenueGold;
        SCRATCH_SERVICE_TALLY.tipsGold = tipsGold;
        SCRATCH_SERVICE_TALLY.dishesServed = dishesServed;
        SCRATCH_SERVICE_TALLY.drinksServed = drinksServed;
        SCRATCH_SERVICE_TALLY.perfectPours = perfectPours;
        SCRATCH_SERVICE_TALLY.customersWalkedOut = customersWalkedOut;
        SCRATCH_SERVICE_TALLY.likesEarned = likesEarned;
        SCRATCH_SERVICE_TALLY.bestDishGold = bestDishGold;
        SCRATCH_SERVICE_TALLY.meta = meta;
        applyDishServeCompletion(SCRATCH_SERVICE_TALLY, customers, bestServeCust, servedItem, specialEvent, nextTick, events);
        revenueGold = SCRATCH_SERVICE_TALLY.revenueGold;
        tipsGold = SCRATCH_SERVICE_TALLY.tipsGold;
        dishesServed = SCRATCH_SERVICE_TALLY.dishesServed;
        likesEarned = SCRATCH_SERVICE_TALLY.likesEarned;
        bestDishGold = SCRATCH_SERVICE_TALLY.bestDishGold;
        meta = SCRATCH_SERVICE_TALLY.meta;
        consumedInteract = true;
      }

      // (b) Start Green Tea pour at waiting customer seat
      if (!consumedInteract) {
        let drinkTarget: ServiceCustomer | null = null;
        let bestDist = S.seatInteractRadius + 0.001;
        for (let i = 0; i < customers.length; i++) {
          const c = customers[i]!;
          if (c.state !== "waiting_drink" || !c.wantsDrink) continue;
          const dist = Math.abs(serverX - c.x);
          if (dist <= bestDist) {
            bestDist = dist;
            drinkTarget = c;
          }
        }
        // (c) Or initiate pour from the tea kettle station for the most impatient waiting guest
        if (!drinkTarget && Math.abs(serverX - sushi.drinkStationX) <= S.stationInteractRadius) {
          let maxWait = -1;
          for (let i = 0; i < customers.length; i++) {
            const c = customers[i]!;
            if (c.state === "waiting_drink" && c.wantsDrink && c.stateTimerSec > maxWait) {
              maxWait = c.stateTimerSec;
              drinkTarget = c;
            }
          }
        }
        if (drinkTarget && drinkTarget.wantsDrink) {
          const drink: DrinkKind = drinkTarget.wantsDrink;
          activeQte = {
            kind: "pour_drink",
            seatIndex: drinkTarget.seatIndex,
            customerId: drinkTarget.id,
            drink,
            fillRatio: 0,
            foamRatio: 0,
            pouring: false,
            released: false,
            settleElapsedSec: 0,
            totalElapsedSec: 0,
            maxAutoCheckSec: S.pourMaxAutoCheckSec,
            preCheckDelaySec: S.pourSettleDelaySec,
          };
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.55 });
          consumedInteract = true;
        }
      }

      // (d) Start Wasabi grating minigame at wasabi station
      if (
        !consumedInteract &&
        Math.abs(serverX - sushi.wasabiStationX) <= S.stationInteractRadius &&
        wasabiCharges < sushi.maxWasabiCharges
      ) {
        activeQte = {
          kind: "grate_wasabi",
          progress: 0,
          stepCooldownSec: 0,
          chargesAdded: 0,
          completed: false,
          exitDelaySec: 0,
        };
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.55 });
        consumedInteract = true;
      }

      // (e) Pick up plated sushi dish from Chef Kuro's kitchen pass
      if (
        !consumedInteract &&
        Math.abs(serverX - sushi.kitchenPassX) <= S.stationInteractRadius &&
        passPlates.length > 0 &&
        tray.length < sushi.server.maxTraySlots
      ) {
        let pickIdx = -1;
        for (let pIdx = 0; pIdx < passPlates.length; pIdx++) {
          const p = passPlates[pIdx]!;
          for (let ci = 0; ci < customers.length; ci++) {
            const c = customers[ci]!;
            if (c.id === p.targetCustomerId && c.state === "waiting_food") {
              pickIdx = pIdx;
              break;
            }
          }
          if (pickIdx >= 0) break;
        }
        if (pickIdx < 0) pickIdx = 0;
        const plate = passPlates.splice(pickIdx, 1)[0]!;
        tray.push({
          kind: "dish",
          recipeOrDrinkId: plate.recipeId,
          taste: plate.taste,
          priceGold: plate.priceGold,
        });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.7 });
        consumedInteract = true;
      }

      // (f) Discard front tray plate at trash bin
      if (
        !consumedInteract &&
        Math.abs(serverX - sushi.trashBinX) <= S.stationInteractRadius &&
        tray.length > 0
      ) {
        const dropped = tray.shift()!;
        dishesWasted += 1;
        events.push({ type: "dish_discarded", tick: nextTick, recipeId: dropped.recipeOrDrinkId });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
        consumedInteract = true;
      }
    }

    // Dirty dish bussing (hold interact or tap beside dirty seat)
    if (!consumedInteract && (input.interactHeld || input.interactPressed)) {
      let dirtyIdx = -1;
      let dirtyDist = S.seatInteractRadius + 0.001;
      for (let i = 0; i < seats.length; i++) {
        const seat = seats[i]!;
        if (!seat.hasTrash) continue;
        const d = Math.abs(serverX - seat.x);
        if (d <= dirtyDist) {
          dirtyDist = d;
          dirtyIdx = i;
        }
      }
      if (dirtyIdx >= 0) {
        const seat = seats[dirtyIdx]!;
        const nextProgress = seat.cleanProgressSec + dt + (input.interactPressed ? S.cleanTapBonusSec : 0);
        if (nextProgress >= S.cleanDurationSec) {
          if (!seatsCloned) { seats = sushi.seats.slice(); seatsCloned = true; }
          seats[dirtyIdx] = { ...seat, hasTrash: false, cleanProgressSec: 0 };
          tablesCleaned += 1;
          tipsGold += S.cleanTipGold;
          events.push({ type: "table_cleaned", tick: nextTick, seatIndex: seat.seatIndex, tipGold: S.cleanTipGold });
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_table_clean", gain: 0.85 });
        } else {
          if (!seatsCloned) { seats = sushi.seats.slice(); seatsCloned = true; }
          seats[dirtyIdx] = { ...seat, cleanProgressSec: quantize(nextProgress) };
          cleaningSeatIndex = seat.seatIndex;
        }
      }
    }
  }

  // 3. Age plated dishes resting on the kitchen pass
  for (let i = passPlates.length - 1; i >= 0; i--) {
    const p = passPlates[i]!;
    const rem = p.freshTicksRemaining - 1;
    if (rem <= 0) {
      passPlates.splice(i, 1);
      dishesWasted += 1;
      events.push({ type: "dish_discarded", tick: nextTick, recipeId: p.recipeId });
    } else {
      passPlates[i] = { ...p, freshTicksRemaining: rem };
    }
  }

  // 4. Chef Kuro + Kitchen helper cooking queue & wasabi empty-block plating gate
  let hasEmptyCookSlot = false;
  let hasActiveCookSlot = false;
  for (let sIdx = 0; sIdx < cookingSlots.length; sIdx++) {
    if (cookingSlots[sIdx]!.recipeId === null) {
      hasEmptyCookSlot = true;
    } else {
      hasActiveCookSlot = true;
    }
  }
  const cookSpeedMult = hasActiveCookSlot && kitchenStaff.length > 0 ? computeKitchenCookSpeedMultiplier(meta.staff) : 1;
  const assignedCustomerIds = SCRATCH_ASSIGNED_CUST_IDS;
  assignedCustomerIds.clear();
  if (hasEmptyCookSlot) {
    for (let i = 0; i < cookingSlots.length; i++) {
      const cid = cookingSlots[i]!.targetCustomerId;
      if (cid !== null) assignedCustomerIds.add(cid);
    }
    for (let i = 0; i < passPlates.length; i++) {
      assignedCustomerIds.add(passPlates[i]!.targetCustomerId);
    }
    const coveredByTray = SCRATCH_COVERED_BY_TRAY;
    coveredByTray.clear();
    for (let i = 0; i < tray.length; i++) {
      const item = tray[i]!;
      if (item.kind === "dish") {
        coveredByTray.set(item.recipeOrDrinkId, (coveredByTray.get(item.recipeOrDrinkId) ?? 0) + 1);
      }
    }
    for (let i = 0; i < hallStaff.length; i++) {
      const carried = hallStaff[i]!.carrying;
      if (carried && carried.kind === "dish") {
        coveredByTray.set(carried.recipeOrDrinkId, (coveredByTray.get(carried.recipeOrDrinkId) ?? 0) + 1);
      }
    }
    // Reserve carried tray dishes against the longest-waiting uncovered matching guests
    if (coveredByTray.size > 0) {
      const waitingOrdered = customers
        .filter((c) => c.state === "waiting_food" && c.orderedRecipeId !== null && !assignedCustomerIds.has(c.id))
        .sort((a, b) => b.stateTimerSec - a.stateTimerSec || a.id - b.id);
      for (let i = 0; i < waitingOrdered.length; i++) {
        const c = waitingOrdered[i]!;
        const rid = c.orderedRecipeId!;
        const avail = coveredByTray.get(rid) ?? 0;
        if (avail > 0) {
          coveredByTray.set(rid, avail - 1);
          assignedCustomerIds.add(c.id);
        }
      }
    }
  }

  for (let sIdx = 0; sIdx < cookingSlots.length; sIdx++) {
    const slot = cookingSlots[sIdx]!;
    if (slot.recipeId === null) {
      let chosen: ServiceCustomer | null = null;
      let longestWait = -1;
      for (let i = 0; i < customers.length; i++) {
        const c = customers[i]!;
        if (c.state !== "waiting_food" || !c.orderedRecipeId) continue;
        if (assignedCustomerIds.has(c.id)) continue;
        if (c.stateTimerSec > longestWait) {
          longestWait = c.stateTimerSec;
          chosen = c;
        }
      }
      if (chosen && chosen.orderedRecipeId) {
        const recipe = getRecipeById(chosen.orderedRecipeId);
        if (recipe) {
          assignedCustomerIds.add(chosen.id);
          if (!cookingCloned) { cookingSlots = sushi.cookingSlots.slice(); cookingCloned = true; }
          cookingSlots[sIdx] = {
            slotIndex: sIdx,
            recipeId: recipe.id,
            targetCustomerId: chosen.id,
            progressSec: 0,
            durationSec: recipe.cookDurationSec,
            chefId: "chef_kuro",
            ready: false,
          };
        }
      }
      continue;
    }

    const prevProgress = slot.progressSec;
    const nextProgress = Math.min(slot.durationSec, prevProgress + dt * cookSpeedMult);
    if (nextProgress >= slot.durationSec && passPlates.length < S.maxPassPlates) {
      if (wasabiCharges <= 0) {
        // Strictly block plating until player refills wasabi at the grater station
        if (!cookingCloned) { cookingSlots = sushi.cookingSlots.slice(); cookingCloned = true; }
        cookingSlots[sIdx] = { ...slot, progressSec: quantize(slot.durationSec), ready: false };
        if (prevProgress < slot.durationSec || !wasabiLowWarning) {
          wasabiLowWarning = true;
          events.push({ type: "wasabi_alert", tick: nextTick, level: "empty", charges: 0 });
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_wasabi_low", gain: 0.9 });
        }
      } else {
        const prevLow = wasabiLowWarning;
        wasabiCharges = Math.max(0, wasabiCharges - S.wasabiCostPerDish);
        if (wasabiCharges <= 0) {
          wasabiLowWarning = true;
          events.push({ type: "wasabi_alert", tick: nextTick, level: "empty", charges: 0 });
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_wasabi_low", gain: 0.9 });
        } else if (!prevLow && wasabiCharges <= lowThreshold) {
          wasabiLowWarning = true;
          events.push({ type: "wasabi_alert", tick: nextTick, level: "low", charges: wasabiCharges });
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_wasabi_low", gain: 0.72 });
        }

        let menuMatch: MenuSlotEntry | undefined;
        for (let m = 0; m < menu.length; m++) {
          if (menu[m]!.recipeId === slot.recipeId) { menuMatch = menu[m]!; break; }
        }
        const recipe = getRecipeById(slot.recipeId);
        const lv = recipe ? getRecipeLevel(meta, recipe.id) : 1;
        const priceGold = menuMatch && menuMatch.unitPriceGold > 0 ? menuMatch.unitPriceGold : recipe ? getRecipePrice(recipe, lv) : 20;
        const taste = menuMatch && menuMatch.tasteValue > 0 ? menuMatch.tasteValue : recipe ? getRecipeTaste(recipe, lv) : 20;
        const plateId = nextEntityId++;
        passPlates.push({
          id: plateId,
          recipeId: slot.recipeId,
          targetCustomerId: slot.targetCustomerId ?? 0,
          taste,
          priceGold,
          freshTicksRemaining: S.plateFreshTicks,
        });
        events.push({ type: "dish_ready", tick: nextTick, slotIndex: sIdx, recipeId: slot.recipeId, plateId });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_dish_ready", gain: 0.8 });
        if (!cookingCloned) { cookingSlots = sushi.cookingSlots.slice(); cookingCloned = true; }
        cookingSlots[sIdx] = {
          slotIndex: sIdx,
          recipeId: null,
          targetCustomerId: null,
          progressSec: 0,
          durationSec: 0,
          chefId: "chef_kuro",
          ready: false,
        };
      }
    } else {
      if (!cookingCloned) { cookingSlots = sushi.cookingSlots.slice(); cookingCloned = true; }
      cookingSlots[sIdx] = { ...slot, progressSec: quantize(nextProgress), ready: false };
    }
  }

  // Reflect active kitchen helper status
  if (kitchenStaff.length > 0) {
    let activelyCooking = false;
    for (let sIdx = 0; sIdx < cookingSlots.length; sIdx++) {
      const slot = cookingSlots[sIdx]!;
      if (slot.recipeId !== null && slot.progressSec < slot.durationSec) {
        activelyCooking = true;
        break;
      }
    }
    const nextTask = activelyCooking ? "cook" : "idle";
    for (let k = 0; k < kitchenStaff.length; k++) {
      const km = kitchenStaff[k]!;
      const nextTimer = activelyCooking ? quantize(km.taskTimerSec + dt) : 0;
      if (km.task !== nextTask || km.taskTimerSec !== nextTimer) {
        if (!kitchenCloned) { kitchenStaff = sushi.kitchenStaff.slice(); kitchenCloned = true; }
        kitchenStaff[k] = {
          ...km,
          task: nextTask,
          taskTimerSec: nextTimer,
        };
      }
    }
  }

  // 4b. Autonomous Hall Server AI (serve plated dishes, auto-pour tea, bus dirty tables)
  if (hallStaff.length > 0) {
    const claimedPlateIds = SCRATCH_CLAIMED_PLATE_IDS;
    const claimedDrinkCustIds = SCRATCH_CLAIMED_DRINK_CUST_IDS;
    const claimedFoodCustIds = SCRATCH_CLAIMED_FOOD_CUST_IDS;
    const claimedDirtySeats = SCRATCH_CLAIMED_DIRTY_SEATS;
    claimedPlateIds.clear();
    claimedDrinkCustIds.clear();
    claimedFoodCustIds.clear();
    claimedDirtySeats.clear();
    if (activeQte?.kind === "pour_drink") {
      claimedDrinkCustIds.add(activeQte.customerId);
    }
    for (let i = 0; i < hallStaff.length; i++) {
      const m = hallStaff[i]!;
      if (m.taskTargetId === null) continue;
      if (m.task === "deliver" && m.carrying !== null) {
        claimedFoodCustIds.add(m.taskTargetId);
      } else if (m.task === "pour_drink") {
        claimedDrinkCustIds.add(m.taskTargetId);
      } else if (m.task === "clean") {
        claimedDirtySeats.add(m.taskTargetId);
      }
    }
    const preReservedCustByStaff = SCRATCH_PRE_RESERVED_CUST;
    preReservedCustByStaff.clear();
    for (let i = 0; i < hallStaff.length; i++) {
      const m = hallStaff[i]!;
      if (m.task === "deliver" && m.carrying === null && m.taskTargetId !== null) {
        claimedPlateIds.add(m.taskTargetId);
        const plateIdx = findPlateIndexById(passPlates, m.taskTargetId);
        if (plateIdx >= 0) {
          const plate = passPlates[plateIdx]!;
          const resIdx = findUnclaimedFoodCustomerIdx(customers, claimedFoodCustIds, plate.targetCustomerId, plate.recipeId);
          if (resIdx >= 0) {
            const reservedId = customers[resIdx]!.id;
            claimedFoodCustIds.add(reservedId);
            preReservedCustByStaff.set(i, reservedId);
          }
        }
      }
    }

    for (let i = 0; i < hallStaff.length; i++) {
      let member = { ...hallStaff[i]! };
      const def = getStaffById(member.staffId);
      if (!def) continue;
      const lv = getStaffLevel(meta.staff, member.staffId);
      const stats = getHallStaffStats(def, lv);

      // Acquire next highest-priority unclaimed task when idle
      if (member.task === "idle") {
        if (member.carrying && member.carrying.kind === "dish") {
          const matchIdx = findUnclaimedFoodCustomerIdx(customers, claimedFoodCustIds, null, member.carrying.recipeOrDrinkId);
          if (matchIdx >= 0) {
            const match = customers[matchIdx]!;
            member.task = "deliver";
            member.taskTargetId = match.id;
            member.taskTimerSec = 0;
            claimedFoodCustIds.add(match.id);
          } else {
            dishesWasted += 1;
            events.push({ type: "dish_discarded", tick: nextTick, recipeId: member.carrying.recipeOrDrinkId });
            member.carrying = null;
          }
        }
        if (member.task === "idle" && passPlates.length > 0) {
          let chosenPlate: PlatedDish | undefined;
          let chosenCust: ServiceCustomer | undefined;
          for (let pIdx = 0; pIdx < passPlates.length; pIdx++) {
            const p = passPlates[pIdx]!;
            if (claimedPlateIds.has(p.id)) continue;
            const targetIdx = findUnclaimedFoodCustomerIdx(customers, claimedFoodCustIds, p.targetCustomerId, p.recipeId);
            if (targetIdx >= 0) {
              chosenPlate = p;
              chosenCust = customers[targetIdx]!;
              break;
            }
          }
          if (chosenPlate && chosenCust) {
            member.task = "deliver";
            member.taskTargetId = chosenPlate.id;
            member.taskTimerSec = 0;
            claimedPlateIds.add(chosenPlate.id);
            claimedFoodCustIds.add(chosenCust.id);
          }
        }
        if (member.task === "idle") {
          let teaCust: ServiceCustomer | null = null;
          let maxWait = -1;
          for (let cIdx = 0; cIdx < customers.length; cIdx++) {
            const c = customers[cIdx]!;
            if (c.state !== "waiting_drink" || !c.wantsDrink) continue;
            if (claimedDrinkCustIds.has(c.id)) continue;
            if (c.stateTimerSec > maxWait) {
              maxWait = c.stateTimerSec;
              teaCust = c;
            }
          }
          if (teaCust) {
            member.task = "pour_drink";
            member.taskTargetId = teaCust.id;
            member.taskTimerSec = 0;
            claimedDrinkCustIds.add(teaCust.id);
          }
        }
        if (member.task === "idle") {
          let dirtySeat: ServiceSeat | null = null;
          let bestDist = Infinity;
          for (let sIdx = 0; sIdx < seats.length; sIdx++) {
            const seat = seats[sIdx]!;
            if (!seat.hasTrash || claimedDirtySeats.has(seat.seatIndex)) continue;
            const d = Math.abs(member.x - seat.x);
            if (d < bestDist) {
              bestDist = d;
              dirtySeat = seat;
            }
          }
          if (dirtySeat) {
            member.task = "clean";
            member.taskTargetId = dirtySeat.seatIndex;
            member.taskTimerSec = 0;
            claimedDirtySeats.add(dirtySeat.seatIndex);
          }
        }
      }

      if (member.task === "deliver") {
        if (member.carrying === null) {
          const pIdx = findPlateIndexById(passPlates, member.taskTargetId);
          const pendingPlate = pIdx >= 0 ? passPlates[pIdx]! : undefined;
          let stillHasWaiting = false;
          if (pendingPlate !== undefined) {
            for (let cIdx = 0; cIdx < customers.length; cIdx++) {
              const c = customers[cIdx]!;
              if (c.state === "waiting_food" && c.orderedRecipeId === pendingPlate.recipeId) {
                stillHasWaiting = true;
                break;
              }
            }
          }
          if (pIdx < 0 || !stillHasWaiting) {
            member = { ...member, task: "idle", taskTargetId: null, taskTimerSec: 0 };
          } else {
            const moved = moveHallStaffToward(member.x, sushi.kitchenPassX, stats.moveSpeed, dt);
            member.x = moved.x;
            if (moved.arrived) {
              const ownReserved = preReservedCustByStaff.get(i);
              if (ownReserved !== undefined) claimedFoodCustIds.delete(ownReserved);
              const plate = passPlates.splice(pIdx, 1)[0]!;
              let destIdx = findUnclaimedFoodCustomerIdx(customers, claimedFoodCustIds, plate.targetCustomerId, plate.recipeId);
              if (destIdx < 0) {
                for (let cIdx = 0; cIdx < customers.length; cIdx++) {
                  const c = customers[cIdx]!;
                  if (c.state === "waiting_food" && c.orderedRecipeId === plate.recipeId) {
                    if (c.id === plate.targetCustomerId) { destIdx = cIdx; break; }
                    if (destIdx < 0) destIdx = cIdx;
                  }
                }
              }
              if (destIdx >= 0) {
                const destCust = customers[destIdx]!;
                member.carrying = {
                  kind: "dish",
                  recipeOrDrinkId: plate.recipeId,
                  taste: plate.taste,
                  priceGold: plate.priceGold,
                };
                member.taskTargetId = destCust.id;
                claimedFoodCustIds.add(destCust.id);
                events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.4 });
              } else {
                dishesWasted += 1;
                events.push({ type: "dish_discarded", tick: nextTick, recipeId: plate.recipeId });
                member = { ...member, task: "idle", taskTargetId: null, taskTimerSec: 0 };
              }
            }
          }
        } else {
          const carryId = member.carrying.recipeOrDrinkId;
          let cIdx = -1;
          for (let j = 0; j < customers.length; j++) {
            const c = customers[j]!;
            if (c.id === member.taskTargetId && c.state === "waiting_food" && c.orderedRecipeId === carryId) {
              cIdx = j;
              break;
            }
          }
          if (cIdx < 0) {
            cIdx = findUnclaimedFoodCustomerIdx(customers, claimedFoodCustIds, null, carryId);
            if (cIdx < 0) {
              for (let j = 0; j < customers.length; j++) {
                const c = customers[j]!;
                if (c.state === "waiting_food" && c.orderedRecipeId === carryId) {
                  cIdx = j;
                  break;
                }
              }
            }
            if (cIdx >= 0) {
              member.taskTargetId = customers[cIdx]!.id;
              claimedFoodCustIds.add(member.taskTargetId);
            }
          }
          if (cIdx < 0) {
            dishesWasted += 1;
            events.push({ type: "dish_discarded", tick: nextTick, recipeId: member.carrying.recipeOrDrinkId });
            member = { ...member, task: "idle", taskTargetId: null, taskTimerSec: 0, carrying: null };
          } else {
            const cust = customers[cIdx]!;
            const moved = moveHallStaffToward(member.x, cust.x, stats.moveSpeed, dt);
            member.x = moved.x;
            if (moved.arrived) {
              SCRATCH_SERVICE_TALLY.revenueGold = revenueGold;
              SCRATCH_SERVICE_TALLY.tipsGold = tipsGold;
              SCRATCH_SERVICE_TALLY.dishesServed = dishesServed;
              SCRATCH_SERVICE_TALLY.drinksServed = drinksServed;
              SCRATCH_SERVICE_TALLY.perfectPours = perfectPours;
              SCRATCH_SERVICE_TALLY.customersWalkedOut = customersWalkedOut;
              SCRATCH_SERVICE_TALLY.likesEarned = likesEarned;
              SCRATCH_SERVICE_TALLY.bestDishGold = bestDishGold;
              SCRATCH_SERVICE_TALLY.meta = meta;
              applyDishServeCompletion(SCRATCH_SERVICE_TALLY, customers, cIdx, member.carrying, specialEvent, nextTick, events);
              revenueGold = SCRATCH_SERVICE_TALLY.revenueGold;
              tipsGold = SCRATCH_SERVICE_TALLY.tipsGold;
              dishesServed = SCRATCH_SERVICE_TALLY.dishesServed;
              likesEarned = SCRATCH_SERVICE_TALLY.likesEarned;
              bestDishGold = SCRATCH_SERVICE_TALLY.bestDishGold;
              meta = SCRATCH_SERVICE_TALLY.meta;
              member = { ...member, task: "idle", taskTargetId: null, taskTimerSec: 0, carrying: null };
            }
          }
        }
      } else if (member.task === "pour_drink") {
        const playerPouringSame =
          activeQte?.kind === "pour_drink" && activeQte.customerId === member.taskTargetId;
        let cust: ServiceCustomer | undefined;
        if (!playerPouringSame) {
          for (let j = 0; j < customers.length; j++) {
            const c = customers[j]!;
            if (c.id === member.taskTargetId && c.state === "waiting_drink" && c.wantsDrink !== null) {
              cust = c;
              break;
            }
          }
        }
        if (!cust || !cust.wantsDrink) {
          member = { ...member, task: "idle", taskTargetId: null, taskTimerSec: 0 };
        } else {
          const moved = moveHallStaffToward(member.x, cust.x, stats.moveSpeed, dt);
          member.x = moved.x;
          if (moved.arrived) {
            const nextT = member.taskTimerSec + dt;
            if (nextT >= stats.pourDurationSec) {
              SCRATCH_SERVICE_TALLY.revenueGold = revenueGold;
              SCRATCH_SERVICE_TALLY.tipsGold = tipsGold;
              SCRATCH_SERVICE_TALLY.dishesServed = dishesServed;
              SCRATCH_SERVICE_TALLY.drinksServed = drinksServed;
              SCRATCH_SERVICE_TALLY.perfectPours = perfectPours;
              SCRATCH_SERVICE_TALLY.customersWalkedOut = customersWalkedOut;
              SCRATCH_SERVICE_TALLY.likesEarned = likesEarned;
              SCRATCH_SERVICE_TALLY.bestDishGold = bestDishGold;
              SCRATCH_SERVICE_TALLY.meta = meta;
              applyDrinkPourCompletion(
                SCRATCH_SERVICE_TALLY,
                customers,
                cust.id,
                cust.wantsDrink,
                stats.poursPerfectTea ? "perfect" : "good",
                nextTick,
                events,
              );
              revenueGold = SCRATCH_SERVICE_TALLY.revenueGold;
              tipsGold = SCRATCH_SERVICE_TALLY.tipsGold;
              drinksServed = SCRATCH_SERVICE_TALLY.drinksServed;
              perfectPours = SCRATCH_SERVICE_TALLY.perfectPours;
              bestDishGold = SCRATCH_SERVICE_TALLY.bestDishGold;
              member = { ...member, task: "idle", taskTargetId: null, taskTimerSec: 0 };
            } else {
              member.taskTimerSec = quantize(nextT);
            }
          }
        }
      } else if (member.task === "clean") {
        const seatIdx = member.taskTargetId ?? -1;
        const seat = seats[seatIdx];
        if (!seat || !seat.hasTrash) {
          member = { ...member, task: "idle", taskTargetId: null, taskTimerSec: 0 };
        } else {
          const moved = moveHallStaffToward(member.x, seat.x, stats.moveSpeed, dt);
          member.x = moved.x;
          if (moved.arrived) {
            const nextProgress = seat.cleanProgressSec + dt * stats.actionSpeed;
            if (nextProgress >= S.cleanDurationSec) {
              if (!seatsCloned) { seats = sushi.seats.slice(); seatsCloned = true; }
              seats[seatIdx] = { ...seat, hasTrash: false, cleanProgressSec: 0 };
              tablesCleaned += 1;
              tipsGold += S.cleanTipGold;
              events.push({ type: "table_cleaned", tick: nextTick, seatIndex: seat.seatIndex, tipGold: S.cleanTipGold });
              events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_table_clean", gain: 0.72 });
              member = { ...member, task: "idle", taskTargetId: null, taskTimerSec: 0 };
            } else {
              if (!seatsCloned) { seats = sushi.seats.slice(); seatsCloned = true; }
              seats[seatIdx] = { ...seat, cleanProgressSec: quantize(nextProgress) };
              member.taskTimerSec = quantize(nextProgress);
            }
          }
        }
      }

      hallStaff[i] = member;
    }
  }

  // 5. Spawn customers while open & stocked
  if (remainingTicks > 0 && hasAvailableMenuStock(menu)) {
    spawnCooldownSec -= dt;
    if (spawnCooldownSec <= 0) {
      const freeSeats = SCRATCH_FREE_SEATS;
      freeSeats.length = 0;
      for (let sIdx = 0; sIdx < seats.length; sIdx++) {
        const s = seats[sIdx]!;
        if (!s.locked && s.occupantId === null && !s.hasTrash) freeSeats.push(s);
      }
      if (freeSeats.length > 0) {
        const seatPick = freeSeats[rng.nextInt(0, freeSeats.length - 1)]!;
        const customerId = nextEntityId++;
        const wantsDrink: DrinkKind | null =
          customerId === 1
            ? "green_tea"
            : customerId === 2
              ? null
              : rng.nextFloat() < S.drinkRequestChance
                ? "green_tea"
                : null;
        if (!seatsCloned) { seats = sushi.seats.slice(); seatsCloned = true; }
        seats[seatPick.seatIndex] = { ...seatPick, occupantId: customerId };
        customers.push({
          id: customerId,
          archetypeId: rng.nextInt(0, 1) === 0 ? "guest_a" : "guest_b",
          tierLevel: Math.min(3, 1 + Math.floor((state.day - 1) / 2)),
          seatIndex: seatPick.seatIndex,
          x: S.entranceX,
          state: "entering",
          stateTimerSec: 0,
          maxWaitSec: wantsDrink ? S.drinkWaitSec : S.foodWaitSec,
          angerTimerSec: 0,
          maxAngerSec: 6,
          wantsDrink,
          drinkServedGrade: null,
          orderedRecipeId: null,
          likesRollReady: false,
          satisfaction: 1,
          isPartyGuest: specialEvent !== null,
        });
        events.push({
          type: "customer_entered",
          tick: nextTick,
          customerId,
          seatIndex: seatPick.seatIndex,
          tierLevel: Math.min(3, 1 + Math.floor((state.day - 1) / 2)),
        });
      }
      const baseInterval = Math.max(S.spawnIntervalMinSec, S.spawnIntervalBaseSec - (state.day - 1) * 0.35);
      const eventScale = specialEvent ? specialEvent.spawnIntervalScale : 1;
      spawnCooldownSec =
        baseInterval * eventScale * (lastSpurtActive ? S.lastSpurtSpawnScale : 1) * rng.nextRange(0.85, 1.15);
    }
  }

  // 6. Step customer FSM
  for (let i = customers.length - 1; i >= 0; i--) {
    const c = customers[i]!;
    const seat = seats[c.seatIndex];
    if (c.state === "entering") {
      const targetX = seat ? seat.x : 0;
      const step = S.customerWalkSpeed * dt;
      const nextX = c.x > targetX ? Math.max(targetX, c.x - step) : Math.min(targetX, c.x + step);
      if (Math.abs(nextX - targetX) <= 0.01) {
        customers[i] = { ...c, x: quantize(targetX), state: "seated_preorder", stateTimerSec: 0 };
      } else {
        customers[i] = cloneCustomerWithX(c, quantize(nextX));
      }
    } else if (c.state === "seated_preorder") {
      const nextT = c.stateTimerSec + dt;
      if (nextT >= S.preorderDurationSec) {
        if (c.wantsDrink !== null) {
          customers[i] = { ...c, state: "waiting_drink", stateTimerSec: 0, maxWaitSec: S.drinkWaitSec };
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_order_chime", gain: 0.65 });
        } else {
          customers[i] = { ...c, state: "ordering", stateTimerSec: 0 };
        }
      } else {
        customers[i] = cloneCustomerWithTimer(c, quantize(nextT));
      }
    } else if (c.state === "waiting_drink") {
      const beingServed = activeQte?.kind === "pour_drink" && activeQte.customerId === c.id;
      const nextT = c.stateTimerSec + dt * (beingServed ? 0.2 : 1);
      if (nextT >= c.maxWaitSec) {
        if (beingServed) activeQte = null;
        if (seat && seat.occupantId === c.id) {
          if (!seatsCloned) { seats = sushi.seats.slice(); seatsCloned = true; }
          seats[c.seatIndex] = { ...seat, occupantId: null };
        }
        customersWalkedOut += 1;
        customers[i] = { ...c, state: "leaving_angry", stateTimerSec: 0, satisfaction: 0 };
        events.push({ type: "customer_left", tick: nextTick, customerId: c.id, satisfied: false, leftTrash: false });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_customer_angry", gain: 0.85 });
      } else {
        customers[i] = cloneCustomerWithTimer(c, quantize(nextT));
      }
    } else if (c.state === "ordering") {
      const nextT = c.stateTimerSec + dt;
      if (nextT >= S.orderingDurationSec) {
        const stockedIndices = SCRATCH_STOCKED_INDICES;
        stockedIndices.length = 0;
        for (let m = 0; m < menu.length; m++) {
          if (menu[m]!.recipeId !== null && menu[m]!.stockedServings > 0) stockedIndices.push(m);
        }
        if (stockedIndices.length === 0) {
          if (seat && seat.occupantId === c.id) {
            if (!seatsCloned) { seats = sushi.seats.slice(); seatsCloned = true; }
            seats[c.seatIndex] = { ...seat, occupantId: null };
          }
          const angry = remainingTicks > 0;
          if (angry) customersWalkedOut += 1;
          customers[i] = { ...c, state: angry ? "leaving_angry" : "leaving_happy", stateTimerSec: 0 };
          events.push({ type: "customer_left", tick: nextTick, customerId: c.id, satisfied: !angry, leftTrash: false });
          if (angry) events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_customer_angry", gain: 0.72 });
        } else {
          let featuredSlotIdx: number | undefined;
          if (specialEvent && c.isPartyGuest) {
            for (let k = 0; k < stockedIndices.length; k++) {
              const idx = stockedIndices[k]!;
              if (menu[idx]!.recipeId === specialEvent.featuredRecipeId) {
                featuredSlotIdx = idx;
                break;
              }
            }
          }
          const pickedIdx =
            featuredSlotIdx !== undefined && stockedIndices.length > 1 && rng.nextFloat() < specialEvent!.featuredOrderBias
              ? featuredSlotIdx
              : stockedIndices[rng.nextInt(0, stockedIndices.length - 1)]!;
          const picked = menu[pickedIdx]!;
          const recipe = getRecipeById(picked.recipeId)!;
          let remainingServings = picked.stockedServings - 1;
          const soldServings = picked.soldServings + 1;

          // Auto-supply 1 replacement serving directly from cold pantry when enabled
          if (remainingServings === 0 && picked.autoSupply) {
            const pantryQty = meta.pantry[recipe.speciesId] ?? 0;
            if (pantryQty >= recipe.filletsPerServing) {
              meta = {
                ...meta,
                pantry: adjustPantry(meta.pantry, recipe.speciesId, -recipe.filletsPerServing),
              };
              remainingServings = 1;
            }
          }

          if (!menuCloned) { menu = sushi.menu.slice(); menuCloned = true; }
          menu[pickedIdx] = {
            ...picked,
            stockedServings: remainingServings,
            soldServings,
          };

          customers[i] = {
            ...c,
            orderedRecipeId: recipe.id,
            state: "waiting_food",
            stateTimerSec: 0,
            maxWaitSec: S.foodWaitSec,
          };
          events.push({
            type: "customer_ordered",
            tick: nextTick,
            customerId: c.id,
            recipeId: recipe.id,
            wantsDrink: null,
          });
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_order_chime", gain: 0.7 });
        }
      } else {
        customers[i] = cloneCustomerWithTimer(c, quantize(nextT));
      }
    } else if (c.state === "waiting_food") {
      const nextT = c.stateTimerSec + dt;
      if (nextT >= c.maxWaitSec) {
        if (seat && seat.occupantId === c.id) {
          if (!seatsCloned) { seats = sushi.seats.slice(); seatsCloned = true; }
          seats[c.seatIndex] = { ...seat, occupantId: null };
        }
        for (let k = 0; k < cookingSlots.length; k++) {
          if (cookingSlots[k]!.targetCustomerId === c.id) {
            if (!cookingCloned) { cookingSlots = sushi.cookingSlots.slice(); cookingCloned = true; }
            cookingSlots[k] = {
              slotIndex: k,
              recipeId: null,
              targetCustomerId: null,
              progressSec: 0,
              durationSec: 0,
              chefId: "chef_kuro",
              ready: false,
            };
          }
        }
        customersWalkedOut += 1;
        customers[i] = { ...c, state: "leaving_angry", stateTimerSec: 0, satisfaction: 0 };
        events.push({ type: "customer_left", tick: nextTick, customerId: c.id, satisfied: false, leftTrash: false });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_customer_angry", gain: 0.85 });
      } else {
        customers[i] = cloneCustomerWithTimer(c, quantize(nextT));
      }
    } else if (c.state === "eating") {
      const nextT = c.stateTimerSec + dt;
      if (nextT >= S.eatingDurationSec) {
        customersSatisfied += 1;
        if (c.likesRollReady) likesEarned += 1;
        if (seat && seat.occupantId === c.id) {
          if (!seatsCloned) { seats = sushi.seats.slice(); seatsCloned = true; }
          seats[c.seatIndex] = { ...seat, occupantId: null, hasTrash: true, cleanProgressSec: 0 };
        }
        customers[i] = { ...c, state: "leaving_happy", stateTimerSec: 0 };
        events.push({ type: "customer_left", tick: nextTick, customerId: c.id, satisfied: true, leftTrash: true });
      } else {
        customers[i] = cloneCustomerWithTimer(c, quantize(nextT));
      }
    } else {
      const nextX = c.x + S.customerWalkSpeed * 1.12 * dt;
      if (nextX >= S.entranceX + 0.8) {
        customers.splice(i, 1);
      } else {
        customers[i] = cloneCustomerWithX(c, quantize(nextX));
      }
    }
  }

  const nextSushi: SushiServiceState = {
    ...sushi,
    isOpen: true,
    elapsedTicks,
    remainingTicks,
    lastSpurtActive,
    server: {
      x: quantize(serverX),
      vx: quantize(serverVx),
      facing: serverFacing,
      moveMode,
      stamina: quantize(stamina),
      maxStamina: sushi.server.maxStamina,
      exhaustedTimerSec: quantize(exhaustedTimerSec),
      tray,
      maxTraySlots: sushi.server.maxTraySlots,
      cleaningSeatIndex,
      trashHoldSec: quantize(trashHoldSec),
    },
    wasabiCharges,
    wasabiLowWarning,
    activeQte,
    menu,
    cookingSlots,
    passPlates,
    seats,
    customers,
    hallStaff,
    kitchenStaff,
    spawnCooldownSec: quantize(Math.max(0, spawnCooldownSec)),
    nextEntityId,
    revenueGold,
    tipsGold,
    dishesServed,
    dishesWasted,
    drinksServed,
    perfectPours,
    tablesCleaned,
    customersSatisfied,
    customersWalkedOut,
    likesEarned,
    bestDishGold,
  };

  let hasActivePatrons = false;
  for (let i = 0; i < customers.length; i++) {
    const st = customers[i]!.state;
    if (st !== "leaving_happy" && st !== "leaving_angry") {
      hasActivePatrons = true;
      break;
    }
  }
  if (remainingTicks <= 0 && (!hasActivePatrons || elapsedTicks >= sushi.totalTicks + S.closingGraceTicks)) {
    return closeSushiService(state, nextSushi, meta, rng.getState(), nextTick, events);
  }

  return {
    schemaVersion: state.schemaVersion,
    tick: nextTick,
    seed: state.seed,
    rngState: rng.getState(),
    phase: "sushi_service",
    previousPhase: state.previousPhase,
    day: state.day,
    timeOfDay: "evening",
    weather: state.weather,
    forecast: state.forecast,
    nightDiveUsedToday: state.nightDiveUsedToday,
    paused: false,
    hitstopTicks: 0,
    dive: null,
    sushi: nextSushi,
    meta,
  };
}
