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
  type HarpoonTipKind,
  type MetaState,
  type SimEvent,
  type SimState,
  type SpeciesDiscoveryRecord,
  type StaffAssignment,
  type StaffRosterEntry,
  type TimeOfDay,
  type WeatherKind,
} from "../contracts/index.js";
import {
  EQUIPPED_TIP_KEY,
  MAX_EQUIPPED_CHARMS,
  MAX_HALL_STAFF,
  MAX_KITCHEN_STAFF,
  RECRUIT_AD_TIERS,
  SUSHI_STAFF_CATALOG,
  TUNING,
  charmEquippedKey,
  charmOwnedKey,
  computeLootGoldValue,
  encodeHarpoonTip,
  getBlueprintCount,
  getCharmById,
  getDockFishFilletSellPrice,
  getEquippedCharmIds,
  getHarpoonTipLevel,
  getNextGearTier,
  getNextHarpoonTipTierSpec,
  getNextWeaponTierSpec,
  getOreSalvageLabel,
  getOwnedWeaponTier,
  getSpeciesById,
  getStaffById,
  getStaffTrainCostGold,
  getWeaponById,
  harpoonTipKey,
  hasRequiredMaterials,
  isCharmEquipped,
  isCharmForged,
  weaponTierKey,
  type MaterialRequirement,
} from "../data/index.js";
import {
  bossDefeatDayKey,
  getBossTrophyDefinition,
  isBossSpecies,
  type BossId,
} from "./boss.js";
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
  if (item.kind === "relic") {
    const trophy = getBossTrophyDefinition(item.itemId);
    return (trophy ? trophy.trophyBonusGold * 4 : 1) * item.quantity;
  }
  if (item.kind === "material") {
    if (item.itemId === "sunken_coins" || item.itemId === "reef_relic_coins" || item.itemId === "salvage_gold") {
      return item.quantity;
    }
    return (getOreSalvageLabel(item.itemId) ? 25 : 1) * item.quantity;
  }
  return computeLootGoldValue(item.speciesId, item.starRank, item.quantity);
}

export function isGoldLootItem(item: DiveLootItem): boolean {
  return item.kind === "material" && item.itemId === "gold_coins";
}

/** Deducts required crafting ores/materials from pantry, removing zeroed keys cleanly. */
export function consumeRequiredMaterials(
  pantry: Readonly<Record<string, number>>,
  requirements?: readonly MaterialRequirement[],
): Record<string, number> {
  const next: Record<string, number> = { ...pantry };
  if (!requirements || requirements.length === 0) return next;
  for (let i = 0; i < requirements.length; i++) {
    const req = requirements[i]!;
    const rem = Math.max(0, Math.floor((next[req.itemId] ?? 0) - req.quantity));
    if (rem <= 0) delete next[req.itemId];
    else next[req.itemId] = rem;
  }
  return next;
}

/** Counts strictly fish/species fillets stored inside the frozen meta.pantry map. */
export function countPantryFillets(pantry: Readonly<Record<string, number>>): number {
  let total = 0;
  for (const [itemId, qty] of Object.entries(pantry)) {
    if (qty > 0 && getSpeciesById(itemId) !== undefined) {
      total += qty;
    }
  }
  return total;
}

/** Returns extracted boss trophy relics retained by trophyItemId inside meta.pantry. */
export function getStoredBossTrophies(pantry: Readonly<Record<string, number>>): Record<string, number> {
  const trophies: Record<string, number> = {};
  for (const [itemId, qty] of Object.entries(pantry)) {
    if (qty > 0 && getBossTrophyDefinition(itemId) !== undefined) {
      trophies[itemId] = qty;
    }
  }
  return trophies;
}

/** Returns extracted ore/salvage materials retained by itemId inside meta.pantry. */
export function getStoredMaterials(pantry: Readonly<Record<string, number>>): Record<string, number> {
  const materials: Record<string, number> = {};
  for (const [itemId, qty] of Object.entries(pantry)) {
    if (qty > 0 && getOreSalvageLabel(itemId) !== undefined) {
      materials[itemId] = qty;
    }
  }
  return materials;
}

export function settleDiveExtraction(
  state: SimState,
  dive: DiveState,
  reason: DiveExitReason,
  nextTick: number,
  events: SimEvent[],
): Omit<SimState, "stateHash"> {
  const droneSafeItems = dive.bag.filter((i) => i.droneExtracted === true && !isGoldLootItem(i));
  const nonGoldItems = dive.bag.filter((i) => !i.droneExtracted && !isGoldLootItem(i));
  const pickupGold = dive.bag
    .filter((i) => isGoldLootItem(i))
    .reduce((sum, i) => sum + i.quantity, 0);

  let securedItems: DiveLootItem[];
  let lostItemCount = 0;
  let goldFound = 0;

  if (reason === "oxygen_depleted") {
    // Keep all boat-safe Salvage Drone extractions plus 1 emergency-rescued carried catch
    let rescued: DiveLootItem | null = nonGoldItems.find((i) => i.keptOnRescue) ?? null;
    if (!rescued && nonGoldItems.length > 0) {
      rescued = nonGoldItems.reduce((best, cur) =>
        lootItemScore(cur) > lootItemScore(best) ? cur : best,
      );
    }
    const rescuedList = rescued ? [{ ...rescued, keptOnRescue: true }] : [];
    securedItems = [...droneSafeItems, ...rescuedList];
    lostItemCount = Math.max(0, nonGoldItems.length - rescuedList.length);
    goldFound = Math.round(pickupGold * 0.25);
  } else {
    securedItems = [...droneSafeItems, ...nonGoldItems];
    lostItemCount = 0;
    goldFound = pickupGold;
  }

  const nextPantry: Record<string, number> = { ...state.meta.pantry };
  const nextDiscovered: Record<string, SpeciesDiscoveryRecord> = {
    ...state.meta.discoveredSpecies,
  };
  let nextWeaponBlueprints: Record<string, number> | null = null;
  for (let i = 0; i < dive.creatures.length; i++) {
    const c = dive.creatures[i]!;
    if (
      c.behavior === "boss" &&
      (c.aiState === "carvable" || c.aiState === "dead") &&
      isBossSpecies(c.speciesId)
    ) {
      if (!nextWeaponBlueprints) {
        nextWeaponBlueprints = { ...state.meta.gear.weaponBlueprints };
      }
      nextWeaponBlueprints[bossDefeatDayKey(c.speciesId as BossId)] = Math.max(1, Math.floor(state.day));
    }
  }

  let securedFishCount = 0;
  for (const item of securedItems) {
    // Persist boss trophy relics and non-gold ore/salvage materials under their unique itemId
    // inside the frozen Wave 0 meta.pantry ledger instead of converting relics to fish fillets.
    if (item.kind === "relic" || item.kind === "material") {
      if (item.quantity > 0 && item.itemId.length > 0 && !isGoldLootItem(item)) {
        nextPantry[item.itemId] = (nextPantry[item.itemId] ?? 0) + item.quantity;
      }
      if (item.kind === "relic") {
        const trophyBoss = getBossTrophyDefinition(item.itemId);
        if (trophyBoss) {
          const bossSpec = getSpeciesById(trophyBoss.id);
          const prev = nextDiscovered[trophyBoss.id];
          nextDiscovered[trophyBoss.id] = {
            caughtCount: prev?.caughtCount ?? 0,
            bestStar: 3,
            heaviestKg: quantize(Math.max(prev?.heaviestKg ?? 0, bossSpec?.weightKg ?? item.unitWeightKg)),
          };
          if (!nextWeaponBlueprints) {
            nextWeaponBlueprints = { ...state.meta.gear.weaponBlueprints };
          }
          nextWeaponBlueprints[bossDefeatDayKey(trophyBoss.id)] = Math.max(1, Math.floor(state.day));
        }
      }
      continue;
    }

    if (item.speciesId) {
      const spec = getSpeciesById(item.speciesId);
      const filletCount =
        item.kind === "fillet"
          ? item.quantity
          : (spec ? spec.filletYield[item.starRank] : item.starRank) * item.quantity;
      nextPantry[item.speciesId] = (nextPantry[item.speciesId] ?? 0) + filletCount;
      securedFishCount += item.quantity;

      const prev = nextDiscovered[item.speciesId];
      nextDiscovered[item.speciesId] = {
        caughtCount: (prev?.caughtCount ?? 0) + item.quantity,
        bestStar: prev && prev.bestStar > item.starRank ? prev.bestStar : item.starRank,
        heaviestKg: quantize(Math.max(prev?.heaviestKg ?? 0, item.unitWeightKg)),
      };
    }
  }

  // Fish kept in meta.pantry earn their value at the Night Sushi Bar (or via optional 50% dock sale);
  // surfacing pays strictly salvaged relic/treasure/ore bounties so fish are never double-dipped.
  const totalGoldEarnedThisDive = goldFound;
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
    droneExtractedCount: droneSafeItems.length,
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
      gear: nextWeaponBlueprints
        ? { ...state.meta.gear, weaponBlueprints: nextWeaponBlueprints }
        : state.meta.gear,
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
  if (
    state.meta.gold < nextTier.costGold ||
    !hasRequiredMaterials(state.meta.pantry, nextTier.requiredMaterials)
  ) {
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
    pantry: consumeRequiredMaterials(state.meta.pantry, nextTier.requiredMaterials),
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

/** Purchase a weapon blueprint fragment inside the Boat Workshop. */
export function applyBuyWeaponBlueprint(
  meta: MetaState,
  weaponId: string,
  nextTick: number,
  events: SimEvent[],
): MetaState | null {
  const def = getWeaponById(weaponId);
  if (!def || def.blueprintCostGold <= 0) return null;
  if (meta.gold < def.blueprintCostGold) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return meta;
  }
  const cur = getBlueprintCount(meta.gear, weaponId);
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_pickup", gain: 0.85 });
  return {
    ...meta,
    gold: meta.gold - def.blueprintCostGold,
    gear: {
      ...meta.gear,
      weaponBlueprints: {
        ...meta.gear.weaponBlueprints,
        [weaponId]: cur + 1,
      },
    },
  };
}

/** Craft a Boat Workshop weapon once required blueprint count and gold are available. */
export function applyCraftWeapon(
  meta: MetaState,
  weaponId: string,
  nextTick: number,
  events: SimEvent[],
): MetaState | null {
  const def = getWeaponById(weaponId);
  if (!def || !def.craftable) return null;
  if (meta.gear.ownedFirearmIds.includes(weaponId)) return meta;
  const bpCount = getBlueprintCount(meta.gear, weaponId);
  if (bpCount < def.blueprintsRequired || meta.gold < def.craftCostGold) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return meta;
  }
  const nextBlueprints: Record<string, number> = {
    ...meta.gear.weaponBlueprints,
    [weaponTierKey(weaponId)]: 1,
  };
  const remainingBp = bpCount - def.blueprintsRequired;
  if (remainingBp > 0) nextBlueprints[weaponId] = remainingBp;
  else delete nextBlueprints[weaponId];

  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy", gain: 0.95 });
  return {
    ...meta,
    gold: meta.gold - def.craftCostGold,
    gear: {
      ...meta.gear,
      ownedFirearmIds: [...meta.gear.ownedFirearmIds, weaponId],
      equippedFirearmId: weaponId,
      weaponBlueprints: nextBlueprints,
    },
  };
}

/** Upgrade an owned firearm to its next elemental/power tier. */
export function applyUpgradeWeapon(
  meta: MetaState,
  weaponId: string,
  nextTick: number,
  events: SimEvent[],
): MetaState | null {
  const def = getWeaponById(weaponId);
  if (!def) return null;
  const curTier = getOwnedWeaponTier(meta.gear, weaponId);
  const nextSpec = getNextWeaponTierSpec(meta.gear, weaponId);
  if (curTier <= 0 || !nextSpec) return meta;
  const bpCount = getBlueprintCount(meta.gear, weaponId);
  if (
    meta.gold < nextSpec.upgradeCostGold ||
    bpCount < nextSpec.upgradeBlueprints ||
    !hasRequiredMaterials(meta.pantry, nextSpec.requiredMaterials)
  ) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return meta;
  }
  const nextBlueprints: Record<string, number> = {
    ...meta.gear.weaponBlueprints,
    [weaponTierKey(weaponId)]: nextSpec.tier,
  };
  if (nextSpec.upgradeBlueprints > 0) {
    const rem = bpCount - nextSpec.upgradeBlueprints;
    if (rem > 0) nextBlueprints[weaponId] = rem;
    else delete nextBlueprints[weaponId];
  }
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy", gain: 0.95 });
  return {
    ...meta,
    gold: meta.gold - nextSpec.upgradeCostGold,
    pantry: consumeRequiredMaterials(meta.pantry, nextSpec.requiredMaterials),
    gear: {
      ...meta.gear,
      weaponBlueprints: nextBlueprints,
    },
  };
}

/** Craft or upgrade a Poison / Lightning elemental harpoon tip and equip it immediately. */
export function applyCraftHarpoonTip(
  meta: MetaState,
  tip: Extract<HarpoonTipKind, "shock" | "poison">,
  nextTick: number,
  events: SimEvent[],
): MetaState | null {
  const nextSpec = getNextHarpoonTipTierSpec(meta.gear, tip);
  if (!nextSpec) return meta;
  if (
    meta.gold < nextSpec.costGold ||
    !hasRequiredMaterials(meta.pantry, nextSpec.requiredMaterials)
  ) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return meta;
  }
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy", gain: 0.95 });
  return {
    ...meta,
    gold: meta.gold - nextSpec.costGold,
    pantry: consumeRequiredMaterials(meta.pantry, nextSpec.requiredMaterials),
    gear: {
      ...meta.gear,
      weaponBlueprints: {
        ...meta.gear.weaponBlueprints,
        [harpoonTipKey(tip)]: nextSpec.tier,
        [EQUIPPED_TIP_KEY]: encodeHarpoonTip(tip),
      },
    },
  };
}

/** Equip steel or any unlocked elemental harpoon tip for future dives. */
export function applyEquipHarpoonTip(
  meta: MetaState,
  tip: HarpoonTipKind,
  nextTick: number,
  events: SimEvent[],
): MetaState | null {
  if (tip !== "steel" && tip !== "shock" && tip !== "poison") return null;
  if (tip !== "steel" && getHarpoonTipLevel(meta.gear, tip) <= 0) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.55 });
    return meta;
  }
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm", gain: 0.7 });
  return {
    ...meta,
    gear: {
      ...meta.gear,
      weaponBlueprints: {
        ...meta.gear.weaponBlueprints,
        [EQUIPPED_TIP_KEY]: encodeHarpoonTip(tip),
      },
    },
  };
}

/**
 * Optional Boat Ledger dock sale: liquidate surplus fish fillets directly for 50%
 * of their Lv.1 Sushi per-fillet value so players are never soft-locked out of cash.
 */
export function applySellPantryFish(
  meta: MetaState,
  speciesId: string,
  quantity: number,
  nextTick: number,
  events: SimEvent[],
): MetaState | null {
  const spec = getSpeciesById(speciesId);
  if (!spec) return null;
  const available = Math.floor(meta.pantry[speciesId] ?? 0);
  if (available <= 0) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return meta;
  }
  const unitPrice = getDockFishFilletSellPrice(speciesId);
  if (unitPrice <= 0) return null;
  const sellQty = Math.min(available, Math.max(1, Math.floor(Number.isFinite(quantity) ? quantity : 1)));
  const payout = unitPrice * sellQty;
  const nextPantry: Record<string, number> = { ...meta.pantry };
  const rem = available - sellQty;
  if (rem <= 0) delete nextPantry[speciesId];
  else nextPantry[speciesId] = rem;

  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_coin_tip", gain: 0.85 });
  return {
    ...meta,
    gold: meta.gold + payout,
    pantry: nextPantry,
    lifetime: {
      ...meta.lifetime,
      totalGoldEarned: meta.lifetime.totalGoldEarned + payout,
    },
  };
}

/** Forge a passive Boss Trophy Diver Charm spending its boss trophy, ores, and gold. */
export function applyForgeCharm(
  meta: MetaState,
  charmId: string,
  nextTick: number,
  events: SimEvent[],
): MetaState | null {
  const def = getCharmById(charmId);
  if (!def) return null;
  if (isCharmForged(meta.gear, def.id)) return meta;
  if (meta.gold < def.costGold || !hasRequiredMaterials(meta.pantry, def.requiredMaterials)) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return meta;
  }
  const nextBlueprints: Record<string, number> = {
    ...meta.gear.weaponBlueprints,
    [charmOwnedKey(def.id)]: 1,
  };
  if (getEquippedCharmIds(meta.gear).length < MAX_EQUIPPED_CHARMS) {
    nextBlueprints[charmEquippedKey(def.id)] = 1;
  }
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_rank_up", gain: 0.95 });
  return {
    ...meta,
    gold: meta.gold - def.costGold,
    pantry: consumeRequiredMaterials(meta.pantry, def.requiredMaterials),
    gear: {
      ...meta.gear,
      weaponBlueprints: nextBlueprints,
    },
  };
}

/** Equip or unequip an owned Diver Charm while enforcing the 2-charm active cap. */
export function applyToggleCharm(
  meta: MetaState,
  charmId: string,
  nextTick: number,
  events: SimEvent[],
): MetaState | null {
  const def = getCharmById(charmId);
  if (!def) return null;
  if (!isCharmForged(meta.gear, def.id)) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return meta;
  }
  const nextBlueprints: Record<string, number> = { ...meta.gear.weaponBlueprints };
  if (isCharmEquipped(meta.gear, def.id)) {
    delete nextBlueprints[charmEquippedKey(def.id)];
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.65 });
  } else {
    if (getEquippedCharmIds(meta.gear).length >= MAX_EQUIPPED_CHARMS) {
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.65 });
      return meta;
    }
    nextBlueprints[charmEquippedKey(def.id)] = 1;
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm", gain: 0.75 });
  }
  return {
    ...meta,
    gear: {
      ...meta.gear,
      weaponBlueprints: nextBlueprints,
    },
  };
}

/**
 * Resolve either a standard `equip_firearm` request or a namespaced Boat Workshop /
 * Dock Ledger directive (`buy_bp:`, `craft:`, `upgrade:`, `craft_tip:`, `equip_tip:`,
 * `forge_charm:`, `toggle_charm:`, `sell_pantry_fish:`).
 */
export function applyWorkshopFirearmCommand(
  meta: MetaState,
  weaponId: string | null,
  nextTick: number,
  events: SimEvent[],
): MetaState | null {
  if (weaponId === null) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.55 });
    return { ...meta, gear: { ...meta.gear, equippedFirearmId: null } };
  }
  if (weaponId.startsWith("forge_charm:")) {
    return applyForgeCharm(meta, weaponId.slice(12), nextTick, events);
  }
  if (weaponId.startsWith("toggle_charm:")) {
    return applyToggleCharm(meta, weaponId.slice(13), nextTick, events);
  }
  if (weaponId.startsWith("sell_pantry_fish:")) {
    const parts = weaponId.slice(17).split(":");
    const speciesId = parts[0] ?? "";
    const qtyRaw = parts[1] !== undefined ? Number(parts[1]) : 1;
    const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.floor(qtyRaw) : 1;
    return applySellPantryFish(meta, speciesId, qty, nextTick, events);
  }
  if (weaponId.startsWith("buy_bp:")) {
    return applyBuyWeaponBlueprint(meta, weaponId.slice(7), nextTick, events);
  }
  if (weaponId.startsWith("craft:")) {
    return applyCraftWeapon(meta, weaponId.slice(6), nextTick, events);
  }
  if (weaponId.startsWith("upgrade:")) {
    return applyUpgradeWeapon(meta, weaponId.slice(8), nextTick, events);
  }
  if (weaponId.startsWith("craft_tip:")) {
    const tip = weaponId.slice(10);
    if (tip !== "shock" && tip !== "poison") return null;
    return applyCraftHarpoonTip(meta, tip, nextTick, events);
  }
  if (weaponId.startsWith("equip_tip:")) {
    const tip = weaponId.slice(10) as HarpoonTipKind;
    return applyEquipHarpoonTip(meta, tip, nextTick, events);
  }
  if (weaponId === "reef_dart_rifle" || meta.gear.ownedFirearmIds.includes(weaponId)) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm", gain: 0.65 });
    return {
      ...meta,
      gear: {
        ...meta.gear,
        equippedFirearmId: weaponId === "reef_dart_rifle" ? null : weaponId,
      },
    };
  }
  return null;
}

/**
 * Deterministically run a staff recruitment ad tier to roll and expand the
 * applicant pool (`meta.recruitCandidates`) up to `ad.maxStaffTier`.
 */
export function applyRecruitStaff(
  meta: MetaState,
  tier: 0 | 1 | 2,
  rngState: number,
  nextTick: number,
  events: SimEvent[],
): { meta: MetaState; rngState: number } {
  const ad = RECRUIT_AD_TIERS.find((t) => t.tier === tier) ?? RECRUIT_AD_TIERS[0]!;
  const owned = new Set(meta.staff.map((s) => s.staffId));
  const existing = meta.recruitCandidates.filter((id) => !owned.has(id) && Boolean(getStaffById(id)));
  const existingSet = new Set(existing);
  const pool = SUSHI_STAFF_CATALOG.filter((s) => !owned.has(s.id) && s.tier <= ad.maxStaffTier);
  if (pool.length === 0 || meta.gold < ad.costGold) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return { meta, rngState };
  }

  const rng = new DeterministicRng(rngState);
  const shuffle = <T>(arr: readonly T[]): T[] => {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = rng.nextInt(0, i);
      const tmp = out[i]!;
      out[i] = out[j]!;
      out[j] = tmp;
    }
    return out;
  };

  // Prioritize newly unlocked higher-tier elites, then any other unseen eligible staff
  const unseenAtTier = shuffle(pool.filter((s) => !existingSet.has(s.id) && s.tier === ad.maxStaffTier));
  const unseenOther = shuffle(pool.filter((s) => !existingSet.has(s.id) && s.tier < ad.maxStaffTier));
  const newlyAdded = [...unseenAtTier, ...unseenOther].slice(0, 2).map((s) => s.id);

  let nextCandidates: string[];
  if (newlyAdded.length > 0) {
    nextCandidates = [...existing, ...newlyAdded].slice(0, 6);
  } else {
    // All eligible applicants up to this tier are already visible -> refresh ordering deterministically
    const refreshed = shuffle(pool).slice(0, 3).map((s) => s.id);
    const merged = [...existing];
    for (const id of refreshed) {
      if (!merged.includes(id)) merged.push(id);
    }
    nextCandidates = merged.slice(0, 6);
  }

  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm", gain: 0.85 });
  return {
    meta: {
      ...meta,
      gold: meta.gold - ad.costGold,
      recruitCandidates: nextCandidates,
    },
    rngState: rng.getState(),
  };
}

/**
 * Hire a sushi bar staff member strictly from the current `recruitCandidates`
 * applicant pool and auto-assign to their preferred role if a slot is free.
 */
export function applyHireStaff(
  meta: MetaState,
  staffId: string,
  nextTick: number,
  events: SimEvent[],
): MetaState {
  const def = getStaffById(staffId);
  if (!def) return meta;
  if (meta.staff.some((s) => s.staffId === staffId)) return meta;
  if (!meta.recruitCandidates.includes(staffId)) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return meta;
  }
  if (meta.gold < def.hireCostGold) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return meta;
  }
  const roleCount = meta.staff.filter((s) => s.assignment === def.preferredRole).length;
  const cap = def.preferredRole === "hall" ? MAX_HALL_STAFF : MAX_KITCHEN_STAFF;
  const assignment: StaffAssignment = roleCount < cap ? def.preferredRole : "unassigned";
  const nextEntry: StaffRosterEntry = {
    staffId: def.id,
    level: 1,
    assignment,
    dispatchDaysRemaining: 0,
  };
  events.push({ type: "staff_updated", tick: nextTick, staffId: def.id, action: "hired", level: 1 });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy", gain: 0.9 });
  return {
    ...meta,
    gold: meta.gold - def.hireCostGold,
    staff: [...meta.staff, nextEntry],
    recruitCandidates: meta.recruitCandidates.filter((id) => id !== def.id),
  };
}

/** Train an owned staff member +1 level to boost movement, prep speed, and tea-pour precision. */
export function applyTrainStaff(
  meta: MetaState,
  staffId: string,
  nextTick: number,
  events: SimEvent[],
): MetaState {
  const def = getStaffById(staffId);
  const existing = meta.staff.find((s) => s.staffId === staffId);
  if (!def || !existing) return meta;
  const cost = getStaffTrainCostGold(def, existing.level);
  if (cost === null || meta.gold < cost) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
    return meta;
  }
  const nextLevel = existing.level + 1;
  events.push({ type: "staff_updated", tick: nextTick, staffId: def.id, action: "trained", level: nextLevel });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy", gain: 0.85 });
  return {
    ...meta,
    gold: meta.gold - cost,
    staff: meta.staff.map((s) => (s.staffId === staffId ? { ...s, level: nextLevel } : s)),
  };
}

/** Reassign an owned staff member between Hall, Kitchen, and Unassigned (enforcing slot caps). */
export function applyAssignStaff(
  meta: MetaState,
  staffId: string,
  assignment: StaffAssignment,
  nextTick: number,
  events: SimEvent[],
): MetaState {
  const existing = meta.staff.find((s) => s.staffId === staffId);
  if (!existing || existing.assignment === assignment) return meta;
  if (assignment === "hall" || assignment === "kitchen") {
    const cap = assignment === "hall" ? MAX_HALL_STAFF : MAX_KITCHEN_STAFF;
    const occupied = meta.staff.filter((s) => s.staffId !== staffId && s.assignment === assignment).length;
    if (occupied >= cap) {
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.6 });
      return meta;
    }
  }
  events.push({
    type: "staff_updated",
    tick: nextTick,
    staffId,
    action: "assigned",
    level: existing.level,
  });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.6 });
  return {
    ...meta,
    staff: meta.staff.map((s) => (s.staffId === staffId ? { ...s, assignment } : s)),
  };
}
