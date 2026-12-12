/**
 * Pure original Night Sushi Bar progression catalogs:
 * - Dish Enhancement fillet cost curves
 * - Kitchen & Hall Staff roster catalog, training costs, wages, and speed curves
 * - Cooksta Rank perks (unlocked seat counts up to MAX_SERVICE_SEATS)
 * - VIP Special-Event Nights (Tuna Party, Shark Party, Lantern Jelly Gala)
 *
 * ZERO DOM, ZERO browser/Node globals, ZERO Math.random().
 */
import {
  MAX_SERVICE_SEATS,
  type ReputationRank,
  type StaffRosterEntry,
} from "../contracts/index.js";
import {
  REPUTATION_THRESHOLDS,
  getRecipePrice,
  type SushiRecipeDefinition,
} from "./recipes.js";

export const MAX_RECIPE_LEVEL = 10 as const;
export const MAX_STAFF_LEVEL = 10 as const;
export const MAX_HALL_STAFF = 2 as const;
export const MAX_KITCHEN_STAFF = 2 as const;

/** Two Tier-0 starter applicants seeded on Day 1; higher tiers require running Recruitment Ads. */
export const STARTER_RECRUIT_CANDIDATES: readonly string[] = Object.freeze([
  "staff_maki",
  "staff_hana",
]);

/** Front-loaded surplus-fillet cost multipliers to enhance a dish from level `L` -> `L + 1`. */
export const ENHANCE_FILLET_STEPS: readonly number[] = Object.freeze([2, 3, 4, 6, 8, 11, 15, 20, 26]);

/**
 * Surplus fish fillets required to enhance `recipe` from `currentLevel` to `currentLevel + 1`.
 * Returns `null` once the dish reaches `MAX_RECIPE_LEVEL`.
 */
export function getRecipeEnhanceFilletCost(
  recipe: Pick<SushiRecipeDefinition, "filletsPerServing">,
  currentLevel: number,
): number | null {
  const lv = Math.max(1, Math.floor(currentLevel));
  if (lv >= MAX_RECIPE_LEVEL) return null;
  const mult = ENHANCE_FILLET_STEPS[lv - 1] ?? ENHANCE_FILLET_STEPS[ENHANCE_FILLET_STEPS.length - 1]!;
  return Math.max(1, mult * Math.max(1, recipe.filletsPerServing));
}

export interface StaffDefinition {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly preferredRole: "kitchen" | "hall";
  readonly tier: 0 | 1 | 2;
  readonly hireCostGold: number;
  readonly baseWageGold: number;
  readonly wagePerLevelGold: number;
  readonly baseTrainCostGold: number;
  /** Kitchen prep speed additive bonus (e.g. 0.28 = +28% faster prep). */
  readonly cookSpeedBonusBase: number;
  readonly cookSpeedBonusPerLevel: number;
  /** Hall movement speed in counter world units/sec. */
  readonly moveSpeedBase: number;
  readonly moveSpeedPerLevel: number;
  /** Hall tea-pour and table-bussing execution speed multiplier. */
  readonly actionSpeedBase: number;
  readonly actionSpeedPerLevel: number;
  /** Minimum training level at which this hall server pours "perfect" tea. */
  readonly perfectPourMinLevel: number;
  readonly summary: string;
}

export const SUSHI_STAFF_CATALOG: readonly StaffDefinition[] = Object.freeze([
  {
    id: "staff_maki",
    name: "Maki",
    title: "Prep Apprentice",
    preferredRole: "kitchen",
    tier: 0,
    hireCostGold: 110,
    baseWageGold: 16,
    wagePerLevelGold: 3,
    baseTrainCostGold: 55,
    cookSpeedBonusBase: 0.28,
    cookSpeedBonusPerLevel: 0.1,
    moveSpeedBase: 3.4,
    moveSpeedPerLevel: 0.25,
    actionSpeedBase: 0.75,
    actionSpeedPerLevel: 0.1,
    perfectPourMinLevel: 6,
    summary: "Speeds Chef Kuro's sushi board prep queue.",
  },
  {
    id: "staff_kenji",
    name: "Kenji",
    title: "Knife Sous-Chef",
    preferredRole: "kitchen",
    tier: 1,
    hireCostGold: 260,
    baseWageGold: 30,
    wagePerLevelGold: 5,
    baseTrainCostGold: 90,
    cookSpeedBonusBase: 0.48,
    cookSpeedBonusPerLevel: 0.14,
    moveSpeedBase: 3.6,
    moveSpeedPerLevel: 0.25,
    actionSpeedBase: 0.8,
    actionSpeedPerLevel: 0.1,
    perfectPourMinLevel: 5,
    summary: "High-tempo sashimi prep slicing wait times cleanly.",
  },
  {
    id: "staff_haru",
    name: "Haru",
    title: "Master Expediter",
    preferredRole: "kitchen",
    tier: 2,
    hireCostGold: 480,
    baseWageGold: 48,
    wagePerLevelGold: 7,
    baseTrainCostGold: 125,
    cookSpeedBonusBase: 0.68,
    cookSpeedBonusPerLevel: 0.16,
    moveSpeedBase: 3.8,
    moveSpeedPerLevel: 0.25,
    actionSpeedBase: 0.85,
    actionSpeedPerLevel: 0.1,
    perfectPourMinLevel: 4,
    summary: "Elite kitchen hand built for packed VIP event nights.",
  },
  {
    id: "staff_hana",
    name: "Hana",
    title: "Floor Runner",
    preferredRole: "hall",
    tier: 0,
    hireCostGold: 125,
    baseWageGold: 18,
    wagePerLevelGold: 3,
    baseTrainCostGold: 60,
    cookSpeedBonusBase: 0.12,
    cookSpeedBonusPerLevel: 0.04,
    moveSpeedBase: 4.5,
    moveSpeedPerLevel: 0.45,
    actionSpeedBase: 1.0,
    actionSpeedPerLevel: 0.16,
    perfectPourMinLevel: 4,
    summary: "Auto-serves plates, pours drinks, busses tables & grates wasabi at Lv.4+.",
  },
  {
    id: "staff_ren",
    name: "Ren",
    title: "Tea Sommelier",
    preferredRole: "hall",
    tier: 1,
    hireCostGold: 285,
    baseWageGold: 34,
    wagePerLevelGold: 5,
    baseTrainCostGold: 95,
    cookSpeedBonusBase: 0.15,
    cookSpeedBonusPerLevel: 0.05,
    moveSpeedBase: 5.1,
    moveSpeedPerLevel: 0.5,
    actionSpeedBase: 1.25,
    actionSpeedPerLevel: 0.18,
    perfectPourMinLevel: 2,
    summary: "Brisk hall server earning perfect pours early & auto-wasabi at Lv.4+.",
  },
  {
    id: "staff_sora",
    name: "Sora",
    title: "Head Maitre D'",
    preferredRole: "hall",
    tier: 2,
    hireCostGold: 540,
    baseWageGold: 54,
    wagePerLevelGold: 8,
    baseTrainCostGold: 130,
    cookSpeedBonusBase: 0.18,
    cookSpeedBonusPerLevel: 0.05,
    moveSpeedBase: 5.9,
    moveSpeedPerLevel: 0.55,
    actionSpeedBase: 1.5,
    actionSpeedPerLevel: 0.2,
    perfectPourMinLevel: 1,
    summary: "Sprint-tier host delivering perfect pours from Lv.1 & auto-wasabi at Lv.4+.",
  },
]);

export const RECRUIT_AD_TIERS: readonly {
  readonly tier: 0 | 1 | 2;
  readonly label: string;
  readonly costGold: number;
  readonly maxStaffTier: 0 | 1 | 2;
}[] = Object.freeze([
  { tier: 0, label: "Harbor Flyer", costGold: 45, maxStaffTier: 0 },
  { tier: 1, label: "Radio Spot", costGold: 160, maxStaffTier: 1 },
  { tier: 2, label: "Gourmet Scout", costGold: 380, maxStaffTier: 2 },
]);

const STAFF_BY_ID: ReadonlyMap<string, StaffDefinition> = new Map(
  SUSHI_STAFF_CATALOG.map((s) => [s.id, s]),
);

export function getStaffById(staffId: string): StaffDefinition | undefined {
  return STAFF_BY_ID.get(staffId);
}

export function getStaffTrainCostGold(def: StaffDefinition, currentLevel: number): number | null {
  const lv = Math.max(1, Math.floor(currentLevel));
  if (lv >= MAX_STAFF_LEVEL) return null;
  const step = lv - 1;
  return Math.round(def.baseTrainCostGold * (1 + step * 0.65 + step * step * 0.28));
}

export function getStaffDailyWage(def: StaffDefinition, level: number): number {
  const lv = Math.max(1, Math.min(MAX_STAFF_LEVEL, Math.floor(level)));
  return def.baseWageGold + (lv - 1) * def.wagePerLevelGold;
}

export function computeTotalActiveStaffWages(roster: readonly StaffRosterEntry[]): number {
  let total = 0;
  for (let i = 0; i < roster.length; i++) {
    const entry = roster[i]!;
    if (entry.assignment !== "hall" && entry.assignment !== "kitchen") continue;
    const def = STAFF_BY_ID.get(entry.staffId);
    if (!def) continue;
    total += getStaffDailyWage(def, entry.level);
  }
  return total;
}

export function getStaffCookSpeedBonus(def: StaffDefinition, level: number): number {
  const lv = Math.max(1, Math.min(MAX_STAFF_LEVEL, Math.floor(level)));
  return Math.round((def.cookSpeedBonusBase + (lv - 1) * def.cookSpeedBonusPerLevel) * 100) / 100;
}

export function computeKitchenCookSpeedMultiplier(roster: readonly StaffRosterEntry[]): number {
  let mult = 1;
  for (let i = 0; i < roster.length; i++) {
    const entry = roster[i]!;
    if (entry.assignment !== "kitchen") continue;
    const def = STAFF_BY_ID.get(entry.staffId);
    if (!def) continue;
    mult += getStaffCookSpeedBonus(def, entry.level);
  }
  return Math.round(mult * 100) / 100;
}

export interface HallStaffDerivedStats {
  readonly moveSpeed: number;
  readonly actionSpeed: number;
  readonly pourDurationSec: number;
  readonly poursPerfectTea: boolean;
}

export function getHallStaffStats(def: StaffDefinition, level: number): HallStaffDerivedStats {
  const lv = Math.max(1, Math.min(MAX_STAFF_LEVEL, Math.floor(level)));
  const moveSpeed = Math.round((def.moveSpeedBase + (lv - 1) * def.moveSpeedPerLevel) * 100) / 100;
  const actionSpeed = Math.round((def.actionSpeedBase + (lv - 1) * def.actionSpeedPerLevel) * 100) / 100;
  return {
    moveSpeed,
    actionSpeed,
    pourDurationSec: Math.max(0.55, Math.round((1.5 / actionSpeed) * 100) / 100),
    poursPerfectTea: lv >= def.perfectPourMinLevel,
  };
}

export const RANK_ORDER: readonly ReputationRank[] = Object.freeze([
  "coal",
  "bronze",
  "silver",
  "gold",
  "platinum",
  "diamond",
]);

export function getRankIndex(rank: ReputationRank): number {
  const idx = RANK_ORDER.indexOf(rank);
  return idx >= 0 ? idx : 0;
}

export function isRankAtLeast(rank: ReputationRank, required: ReputationRank): boolean {
  return getRankIndex(rank) >= getRankIndex(required);
}

export interface CookstaRankPerk {
  readonly rank: ReputationRank;
  readonly label: string;
  readonly minLikes: number;
  readonly minTaste: number;
  readonly unlockedSeats: number;
  readonly perkSummary: string;
  readonly accentHex: string;
}

const SEAT_BY_RANK: Readonly<Record<ReputationRank, number>> = Object.freeze({
  coal: 6,
  bronze: 7,
  silver: 8,
  gold: 10,
  platinum: 12,
  diamond: MAX_SERVICE_SEATS,
});

const PERK_COPY_BY_RANK: Readonly<Record<ReputationRank, { label: string; summary: string; accent: string }>> =
  Object.freeze({
    coal: { label: "Coal", summary: "6 counter seats · Starter parlor", accent: "#94a3b8" },
    bronze: { label: "Bronze", summary: "7 seats · Unlocks Tuna Party nights", accent: "#f59e0b" },
    silver: { label: "Silver", summary: "8 seats · Draft Beer & Shark Party", accent: "#e2e8f0" },
    gold: { label: "Gold", summary: "10 seats · Unlocks Lantern Jelly Gala", accent: "#facc15" },
    platinum: { label: "Platinum", summary: "12 seats · VIP dining rush", accent: "#67e8f9" },
    diamond: { label: "Diamond", summary: "14 seats · Legendary harbor table", accent: "#c084fc" },
  });

export const COOKSTA_RANK_PERKS: readonly CookstaRankPerk[] = Object.freeze(
  REPUTATION_THRESHOLDS.map((t) => {
    const meta = PERK_COPY_BY_RANK[t.rank];
    return {
      rank: t.rank,
      label: meta.label,
      minLikes: t.minLikes,
      minTaste: t.minTaste,
      unlockedSeats: SEAT_BY_RANK[t.rank],
      perkSummary: meta.summary,
      accentHex: meta.accent,
    };
  }),
);

export function getCookstaRankPerk(rank: ReputationRank): CookstaRankPerk {
  return COOKSTA_RANK_PERKS[getRankIndex(rank)] ?? COOKSTA_RANK_PERKS[0]!;
}

export function getNextCookstaRankPerk(rank: ReputationRank): CookstaRankPerk | null {
  const nextIdx = getRankIndex(rank) + 1;
  return COOKSTA_RANK_PERKS[nextIdx] ?? null;
}

export function getUnlockedSeatCount(rank: ReputationRank): number {
  return Math.min(MAX_SERVICE_SEATS, SEAT_BY_RANK[rank] ?? 6);
}

export interface SpecialEventNightDef {
  readonly id: "tuna_party" | "shark_party" | "jelly_festival";
  readonly name: string;
  readonly minRank: ReputationRank;
  readonly cadenceDays: number;
  readonly featuredSpeciesId: string;
  readonly featuredRecipeId: string;
  readonly priceMultiplier: number;
  readonly spawnIntervalScale: number;
  readonly featuredOrderBias: number;
  readonly bonusLikesOnFeatured: number;
  readonly accentHex: string;
}

export const SPECIAL_EVENT_NIGHTS: readonly SpecialEventNightDef[] = Object.freeze([
  {
    id: "shark_party",
    name: "Shark Party Night",
    minRank: "silver",
    cadenceDays: 5,
    featuredSpeciesId: "crimson_saw_shark",
    featuredRecipeId: "sushi_crimson_saw_shark",
    priceMultiplier: 1.75,
    spawnIntervalScale: 0.78,
    featuredOrderBias: 0.72,
    bonusLikesOnFeatured: 1,
    accentHex: "#fb7185",
  },
  {
    id: "jelly_festival",
    name: "Lantern Jelly Gala",
    minRank: "gold",
    cadenceDays: 4,
    featuredSpeciesId: "glass_jelly",
    featuredRecipeId: "sushi_glass_jelly",
    priceMultiplier: 1.7,
    spawnIntervalScale: 0.8,
    featuredOrderBias: 0.68,
    bonusLikesOnFeatured: 1,
    accentHex: "#67e8f9",
  },
  {
    id: "tuna_party",
    name: "Tuna Party Night",
    minRank: "bronze",
    cadenceDays: 3,
    featuredSpeciesId: "skipjack_tuna",
    featuredRecipeId: "sushi_skipjack_tuna",
    priceMultiplier: 1.6,
    spawnIntervalScale: 0.82,
    featuredOrderBias: 0.7,
    bonusLikesOnFeatured: 1,
    accentHex: "#ef4444",
  },
]);

/**
 * Deterministic active VIP Special-Event Night derived purely from `(day, rank)`.
 * Always returns `null` on Coal rank or Day 1 so early nights remain calm baseline shifts.
 */
export function getSpecialEventNight(day: number, rank: ReputationRank): SpecialEventNightDef | null {
  const safeDay = Math.max(1, Math.floor(day));
  if (safeDay <= 1) return null;
  for (let i = 0; i < SPECIAL_EVENT_NIGHTS.length; i++) {
    const ev = SPECIAL_EVENT_NIGHTS[i]!;
    if (isRankAtLeast(rank, ev.minRank) && safeDay % ev.cadenceDays === 0) {
      return ev;
    }
  }
  return null;
}

export function getEffectiveMenuRecipePrice(
  recipe: SushiRecipeDefinition,
  level: number,
  event: SpecialEventNightDef | null,
): number {
  const base = getRecipePrice(recipe, level);
  if (event && event.featuredRecipeId === recipe.id) {
    return Math.round(base * event.priceMultiplier);
  }
  return base;
}
