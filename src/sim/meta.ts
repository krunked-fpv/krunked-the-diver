/**
 * Pure deterministic meta-progression helpers: dive extraction settlement,
 * rescue item selection on blackout, iDiver gear upgrades, and day advancement.
 */
import {
  SIM_FIXED_DT,
  type DiveExitReason,
  type DiveLootItem,
  type DiveState,
  type DiveSummary,
  type GearUpgradeKey,
  type SimEvent,
  type SimState,
  type SpeciesDiscoveryRecord,
  type TimeOfDay,
  type WeatherKind,
} from "../contracts/index.js";
import {
  TUNING,
  computeLootGoldValue,
  getNextGearTier,
  getSpeciesById,
} from "../data/index.js";
import { DeterministicRng, quantize } from "./prng.js";

function rollWeather(rng: DeterministicRng): WeatherKind {
  const r = rng.nextFloat();
  let accum = 0;
  for (const entry of TUNING.weatherWeights) {
    accum += entry.weight;
    if (r < accum) return entry.kind;
  }
  return "sunny";
}

function nextTimeSlot(current: TimeOfDay): TimeOfDay {
  if (current === "morning") return "afternoon";
  if (current === "afternoon") return "evening";
  return "evening";
}

function lootItemScore(item: DiveLootItem): number {
  if (item.kind === "relic" || item.itemId === "sunken_coins" || item.itemId === "reef_relic_coins" || item.itemId === "salvage_gold") {
    return item.quantity;
  }
  return computeLootGoldValue(item.speciesId, item.starRank, item.quantity);
}

export function isGoldLootItem(item: DiveLootItem): boolean {
  return item.kind === "material" && item.itemId === "gold_coins";
}

export function settleDiveExtraction(
  state: SimState,
  dive: DiveState,
  reason: DiveExitReason,
  nextTick: number,
  events: SimEvent[],
): Omit<SimState, "stateHash"> {
  const nonGoldItems = dive.bag.filter((i) => !isGoldLootItem(i));
  const pickupGold = dive.bag
    .filter((i) => isGoldLootItem(i))
    .reduce((sum, i) => sum + i.quantity, 0);

  let securedItems: DiveLootItem[];
  let lostItemCount = 0;
  let goldFound = 0;

  if (reason === "oxygen_depleted") {
    // Keep one highest-value catch (or explicitly pinned keptOnRescue item) on rescue blackout
    let rescued: DiveLootItem | null = nonGoldItems.find((i) => i.keptOnRescue) ?? null;
    if (!rescued && nonGoldItems.length > 0) {
      rescued = nonGoldItems.reduce((best, cur) =>
        lootItemScore(cur) > lootItemScore(best) ? cur : best,
      );
    }
    securedItems = rescued ? [{ ...rescued, keptOnRescue: true }] : [];
    lostItemCount = Math.max(0, nonGoldItems.length - securedItems.length);
    goldFound = Math.round(pickupGold * 0.25);
  } else {
    securedItems = [...nonGoldItems];
    lostItemCount = 0;
    goldFound = pickupGold;
  }

  const nextPantry: Record<string, number> = { ...state.meta.pantry };
  const nextDiscovered: Record<string, SpeciesDiscoveryRecord> = {
    ...state.meta.discoveredSpecies,
  };

  let catchGold = 0;
  let securedFishCount = 0;
  for (const item of securedItems) {
    if (item.speciesId) {
      const spec = getSpeciesById(item.speciesId);
      const filletCount =
        item.kind === "fillet"
          ? item.quantity
          : (spec ? spec.filletYield[item.starRank] : item.starRank) * item.quantity;
      nextPantry[item.speciesId] = (nextPantry[item.speciesId] ?? 0) + filletCount;
      catchGold += computeLootGoldValue(item.speciesId, item.starRank, item.quantity);
      securedFishCount += item.quantity;

      const prev = nextDiscovered[item.speciesId];
      nextDiscovered[item.speciesId] = {
        caughtCount: (prev?.caughtCount ?? 0) + item.quantity,
        bestStar: prev && prev.bestStar > item.starRank ? prev.bestStar : item.starRank,
        heaviestKg: quantize(Math.max(prev?.heaviestKg ?? 0, item.unitWeightKg)),
      };
    }
  }

  const totalGoldEarnedThisDive = goldFound + catchGold;
  const summary: DiveSummary = {
    day: state.day,
    timeOfDay: state.timeOfDay,
    exitReason: reason,
    durationSec: quantize(dive.elapsedTicks * SIM_FIXED_DT),
    maxDepthMeters: quantize(dive.maxDepthReachedMeters),
    totalWeightKg: quantize(dive.diver.weightKg),
    catchesCount: dive.catchesCount,
    killsCount: dive.killsCount,
    securedItems,
    lostItemCount,
    droneExtractedCount: Math.max(0, state.meta.gear.salvageDroneLevel - dive.droneExtractionsRemaining),
    goldFound: totalGoldEarnedThisDive,
  };

  events.push({
    type: "dive_ended",
    tick: nextTick,
    reason,
    maxDepthMeters: summary.maxDepthMeters,
    catchesCount: summary.catchesCount,
  });
  events.push({
    type: "phase_changed",
    tick: nextTick,
    from: state.phase,
    to: "dive_summary",
  });
  events.push({
    type: "sfx_cue",
    tick: nextTick,
    key: reason === "oxygen_depleted" ? "sfx_o2_warning" : "sfx_splash_enter",
  });

  return {
    schemaVersion: state.schemaVersion,
    tick: nextTick,
    seed: state.seed,
    rngState: state.rngState,
    phase: "dive_summary",
    previousPhase: state.phase,
    day: state.day,
    timeOfDay: nextTimeSlot(state.timeOfDay),
    weather: state.weather,
    forecast: state.forecast,
    nightDiveUsedToday: state.nightDiveUsedToday,
    paused: false,
    hitstopTicks: 0,
    dive: null,
    sushi: null,
    meta: {
      ...state.meta,
      gold: state.meta.gold + totalGoldEarnedThisDive,
      pantry: nextPantry,
      discoveredSpecies: nextDiscovered,
      lifetime: {
        ...state.meta.lifetime,
        totalDives: state.meta.lifetime.totalDives + 1,
        failedDives: state.meta.lifetime.failedDives + (reason === "oxygen_depleted" ? 1 : 0),
        totalFishCaught: state.meta.lifetime.totalFishCaught + securedFishCount,
        totalGoldEarned: state.meta.lifetime.totalGoldEarned + totalGoldEarnedThisDive,
        deepestMeters: quantize(Math.max(state.meta.lifetime.deepestMeters, summary.maxDepthMeters)),
      },
      lastDiveSummary: summary,
    },
  };
}

export function applyBuyGearUpgrade(
  state: SimState,
  key: GearUpgradeKey,
  nextTick: number,
  events: SimEvent[],
): SimState["meta"] {
  const currentLevel = state.meta.gear[key];
  const nextTier = getNextGearTier(key, currentLevel);
  if (!nextTier) return state.meta;
  if (state.meta.gold < nextTier.costGold) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return state.meta;
  }
  events.push({
    type: "upgrade_purchased",
    tick: nextTick,
    key,
    newLevel: nextTier.level,
    costGold: nextTier.costGold,
  });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy" });
  return {
    ...state.meta,
    gold: state.meta.gold - nextTier.costGold,
    gear: {
      ...state.meta.gear,
      [key]: nextTier.level,
    },
  };
}

export function advanceToNextDay(
  state: SimState,
  nextTick: number,
  events: SimEvent[],
): Omit<SimState, "stateHash"> {
  const rng = new DeterministicRng(state.rngState);
  const nextWeather: WeatherKind = state.forecast[0] ?? rollWeather(rng);
  const f1: WeatherKind = state.forecast[1] ?? rollWeather(rng);
  const f2: WeatherKind = rollWeather(rng);
  const nextDay = state.day + 1;

  events.push({
    type: "day_advanced",
    tick: nextTick,
    day: nextDay,
    timeOfDay: "morning",
    weather: nextWeather,
  });
  events.push({
    type: "phase_changed",
    tick: nextTick,
    from: state.phase,
    to: "boat",
  });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm" });

  return {
    schemaVersion: state.schemaVersion,
    tick: nextTick,
    seed: state.seed,
    rngState: rng.getState(),
    phase: "boat",
    previousPhase: state.phase,
    day: nextDay,
    timeOfDay: "morning",
    weather: nextWeather,
    forecast: [f1, f2],
    nightDiveUsedToday: false,
    paused: false,
    hitstopTicks: 0,
    dive: null,
    sushi: null,
    meta: state.meta,
  };
}
