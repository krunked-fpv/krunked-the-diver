/**
 * Pure original Night Sushi Bar recipe catalog, drink definitions, and
 * reputation rank thresholds derived cleanly from SHALLOWS_SPECIES.
 *
 * ZERO DOM, ZERO browser/Node globals, ZERO Math.random().
 */
import type { DrinkKind, ReputationRank } from "../contracts/index.js";

export interface SushiRecipeDefinition {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly speciesId: string;
  readonly filletsPerServing: number;
  readonly basePriceGold: number;
  readonly baseTaste: number;
  readonly cookDurationSec: number;
  readonly spriteKey: "sushi_plate_nigiri" | "sushi_plate_special";
  readonly plateFrame: 0 | 1 | 2 | 3;
  readonly accentHex: string;
  readonly isSpecial: boolean;
}

export interface DrinkDefinition {
  readonly kind: DrinkKind;
  readonly name: string;
  readonly baseGold: number;
  readonly badGold: number;
  readonly goodTipGold: number;
  readonly perfectTipGold: number;
}

export const MAX_MENU_SLOTS = 5 as const;

export const SUSHI_RECIPES: readonly SushiRecipeDefinition[] = Object.freeze([
  {
    id: "sushi_cobalt_sardine",
    name: "Cobalt Sardine Nigiri",
    shortName: "Sardine",
    speciesId: "cobalt_sardine",
    filletsPerServing: 1,
    basePriceGold: 18,
    baseTaste: 22,
    cookDurationSec: 2.2,
    spriteKey: "sushi_plate_nigiri",
    plateFrame: 2,
    accentHex: "#60a5fa",
    isSpecial: false,
  },
  {
    id: "sushi_coral_clown",
    name: "Coral Clown Nigiri",
    shortName: "Clownfish",
    speciesId: "coral_clown",
    filletsPerServing: 1,
    basePriceGold: 22,
    baseTaste: 26,
    cookDurationSec: 2.4,
    spriteKey: "sushi_plate_nigiri",
    plateFrame: 0,
    accentHex: "#fb923c",
    isSpecial: false,
  },
  {
    id: "sushi_sunburst_tang",
    name: "Sunburst Tang Nigiri",
    shortName: "Tang",
    speciesId: "sunburst_tang",
    filletsPerServing: 1,
    basePriceGold: 26,
    baseTaste: 30,
    cookDurationSec: 2.5,
    spriteKey: "sushi_plate_nigiri",
    plateFrame: 1,
    accentHex: "#facc15",
    isSpecial: false,
  },
  {
    id: "sushi_amber_snapper",
    name: "Amber Snapper Nigiri",
    shortName: "Snapper",
    speciesId: "amber_snapper",
    filletsPerServing: 1,
    basePriceGold: 36,
    baseTaste: 42,
    cookDurationSec: 2.8,
    spriteKey: "sushi_plate_nigiri",
    plateFrame: 0,
    accentHex: "#f97316",
    isSpecial: false,
  },
  {
    id: "sushi_glass_jelly",
    name: "Moon Jelly Ponzu",
    shortName: "Jelly",
    speciesId: "glass_jelly",
    filletsPerServing: 1,
    basePriceGold: 40,
    baseTaste: 46,
    cookDurationSec: 2.7,
    spriteKey: "sushi_plate_special",
    plateFrame: 2,
    accentHex: "#67e8f9",
    isSpecial: true,
  },
  {
    id: "sushi_silver_reef_cod",
    name: "Silver Cod Aburi",
    shortName: "Reef Cod",
    speciesId: "silver_reef_cod",
    filletsPerServing: 1,
    basePriceGold: 48,
    baseTaste: 54,
    cookDurationSec: 3.1,
    spriteKey: "sushi_plate_nigiri",
    plateFrame: 2,
    accentHex: "#cbd5e1",
    isSpecial: false,
  },
  {
    id: "sushi_reef_lionfish",
    name: "Seared Lionfish Sashimi",
    shortName: "Lionfish",
    speciesId: "reef_lionfish",
    filletsPerServing: 1,
    basePriceGold: 56,
    baseTaste: 62,
    cookDurationSec: 3.3,
    spriteKey: "sushi_plate_special",
    plateFrame: 0,
    accentHex: "#fb7185",
    isSpecial: true,
  },
  {
    id: "sushi_razor_barracuda",
    name: "Torched Barracuda Roll",
    shortName: "Barracuda",
    speciesId: "razor_barracuda",
    filletsPerServing: 1,
    basePriceGold: 66,
    baseTaste: 70,
    cookDurationSec: 3.4,
    spriteKey: "sushi_plate_special",
    plateFrame: 1,
    accentHex: "#a5b4fc",
    isSpecial: true,
  },
  {
    id: "sushi_ember_moray",
    name: "Glazed Moray Kabayaki",
    shortName: "Moray",
    speciesId: "ember_moray",
    filletsPerServing: 1,
    basePriceGold: 74,
    baseTaste: 78,
    cookDurationSec: 3.6,
    spriteKey: "sushi_plate_special",
    plateFrame: 1,
    accentHex: "#fbbf24",
    isSpecial: true,
  },
  {
    id: "sushi_skipjack_tuna",
    name: "Ruby Skipjack Otoro",
    shortName: "Tuna",
    speciesId: "skipjack_tuna",
    filletsPerServing: 1,
    basePriceGold: 84,
    baseTaste: 88,
    cookDurationSec: 3.5,
    spriteKey: "sushi_plate_nigiri",
    plateFrame: 3,
    accentHex: "#ef4444",
    isSpecial: true,
  },
  {
    id: "sushi_crimson_saw_shark",
    name: "Crimson Shark Roast",
    shortName: "Shark Cut",
    speciesId: "crimson_saw_shark",
    filletsPerServing: 2,
    basePriceGold: 138,
    baseTaste: 120,
    cookDurationSec: 4.2,
    spriteKey: "sushi_plate_special",
    plateFrame: 3,
    accentHex: "#f43f5e",
    isSpecial: true,
  },
]);

export const RECIPE_BY_ID: ReadonlyMap<string, SushiRecipeDefinition> = new Map(
  SUSHI_RECIPES.map((r) => [r.id, r]),
);

export const RECIPE_BY_SPECIES_ID: ReadonlyMap<string, SushiRecipeDefinition> = new Map(
  SUSHI_RECIPES.map((r) => [r.speciesId, r]),
);

export function getRecipeById(recipeId: string | null | undefined): SushiRecipeDefinition | undefined {
  if (!recipeId) return undefined;
  return RECIPE_BY_ID.get(recipeId);
}

export function getRecipeBySpeciesId(speciesId: string): SushiRecipeDefinition | undefined {
  return RECIPE_BY_SPECIES_ID.get(speciesId);
}

export function getRecipePrice(recipe: SushiRecipeDefinition, level = 1): number {
  const clamped = Math.max(1, Math.min(10, Math.floor(level)));
  return Math.round(recipe.basePriceGold * (1 + (clamped - 1) * 0.25));
}

export function getRecipeTaste(recipe: SushiRecipeDefinition, level = 1): number {
  const clamped = Math.max(1, Math.min(10, Math.floor(level)));
  return Math.round(recipe.baseTaste * (1 + (clamped - 1) * 0.2));
}

export const DRINK_CATALOG: Readonly<Record<DrinkKind, DrinkDefinition>> = Object.freeze({
  green_tea: {
    kind: "green_tea",
    name: "Green Tea",
    baseGold: 14,
    badGold: 6,
    goodTipGold: 5,
    perfectTipGold: 12,
  },
  draft_beer: {
    kind: "draft_beer",
    name: "Draft Beer",
    baseGold: 22,
    badGold: 8,
    goodTipGold: 7,
    perfectTipGold: 16,
  },
});

export interface ReputationThreshold {
  readonly rank: ReputationRank;
  readonly minLikes: number;
  readonly minTaste: number;
}

export const REPUTATION_THRESHOLDS: readonly ReputationThreshold[] = Object.freeze([
  { rank: "coal", minLikes: 0, minTaste: 0 },
  { rank: "bronze", minLikes: 5, minTaste: 25 },
  { rank: "silver", minLikes: 16, minTaste: 45 },
  { rank: "gold", minLikes: 35, minTaste: 70 },
  { rank: "platinum", minLikes: 70, minTaste: 95 },
  { rank: "diamond", minLikes: 120, minTaste: 120 },
]);

export function computeReputationRank(likes: number, highestTaste: number): ReputationRank {
  let rank: ReputationRank = "coal";
  for (let i = 0; i < REPUTATION_THRESHOLDS.length; i++) {
    const tier = REPUTATION_THRESHOLDS[i]!;
    if (likes >= tier.minLikes && highestTaste >= tier.minTaste) {
      rank = tier.rank;
    }
  }
  return rank;
}
