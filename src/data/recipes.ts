/**
 * Pure original Night Sushi Bar recipe catalog, drink definitions, and
 * reputation rank thresholds spanning all 31 Blue Hole species (Shallows,
 * Medium Depth, Blue Hole Depths, and Deep Cavern Boss trophy cuts).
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
  // Medium Depth (50m–130m)
  {
    id: "sushi_twilight_chromis",
    name: "Twilight Chromis Nigiri",
    shortName: "Chromis",
    speciesId: "twilight_chromis",
    filletsPerServing: 1,
    basePriceGold: 52,
    baseTaste: 58,
    cookDurationSec: 2.7,
    spriteKey: "sushi_plate_nigiri",
    plateFrame: 2,
    accentHex: "#60a5fa",
    isSpecial: false,
  },
  {
    id: "sushi_kelp_parrotfish",
    name: "Emerald Parrotfish Nigiri",
    shortName: "Parrotfish",
    speciesId: "kelp_parrotfish",
    filletsPerServing: 1,
    basePriceGold: 76,
    baseTaste: 76,
    cookDurationSec: 3.0,
    spriteKey: "sushi_plate_nigiri",
    plateFrame: 1,
    accentHex: "#34d399",
    isSpecial: false,
  },
  {
    id: "sushi_sea_nettle_jelly",
    name: "Sea Nettle Sunomono",
    shortName: "Nettle",
    speciesId: "sea_nettle_jelly",
    filletsPerServing: 1,
    basePriceGold: 84,
    baseTaste: 82,
    cookDurationSec: 3.0,
    spriteKey: "sushi_plate_special",
    plateFrame: 2,
    accentHex: "#e879f9",
    isSpecial: true,
  },
  {
    id: "sushi_lantern_gurnard",
    name: "Crimson Gurnard Aburi",
    shortName: "Gurnard",
    speciesId: "lantern_gurnard",
    filletsPerServing: 1,
    basePriceGold: 88,
    baseTaste: 86,
    cookDurationSec: 3.2,
    spriteKey: "sushi_plate_nigiri",
    plateFrame: 0,
    accentHex: "#fb7185",
    isSpecial: false,
  },
  {
    id: "sushi_great_barracuda",
    name: "Chevron Barracuda Tataki",
    shortName: "Gt. Cuda",
    speciesId: "great_barracuda",
    filletsPerServing: 1,
    basePriceGold: 118,
    baseTaste: 104,
    cookDurationSec: 3.5,
    spriteKey: "sushi_plate_special",
    plateFrame: 1,
    accentHex: "#93c5fd",
    isSpecial: true,
  },
  {
    id: "sushi_jade_cave_moray",
    name: "Jade Moray Unagi",
    shortName: "Jade Eel",
    speciesId: "jade_cave_moray",
    filletsPerServing: 1,
    basePriceGold: 126,
    baseTaste: 110,
    cookDurationSec: 3.6,
    spriteKey: "sushi_plate_special",
    plateFrame: 1,
    accentHex: "#4ade80",
    isSpecial: true,
  },
  {
    id: "sushi_bluefin_tuna",
    name: "Bluefin Hon-Maguro Otoro",
    shortName: "Bluefin",
    speciesId: "bluefin_tuna",
    filletsPerServing: 1,
    basePriceGold: 158,
    baseTaste: 132,
    cookDurationSec: 3.7,
    spriteKey: "sushi_plate_nigiri",
    plateFrame: 3,
    accentHex: "#f43f5e",
    isSpecial: true,
  },
  {
    id: "sushi_thresher_shark",
    name: "Thresher Fin Steak",
    shortName: "Thresher",
    speciesId: "thresher_shark",
    filletsPerServing: 2,
    basePriceGold: 224,
    baseTaste: 156,
    cookDurationSec: 4.3,
    spriteKey: "sushi_plate_special",
    plateFrame: 3,
    accentHex: "#60a5fa",
    isSpecial: true,
  },
  {
    id: "sushi_gilded_opah",
    name: "Crown Moonfish Carpaccio",
    shortName: "Moonfish",
    speciesId: "gilded_opah",
    filletsPerServing: 1,
    basePriceGold: 242,
    baseTaste: 168,
    cookDurationSec: 3.8,
    spriteKey: "sushi_plate_special",
    plateFrame: 0,
    accentHex: "#facc15",
    isSpecial: true,
  },
  // Blue Hole Depths (130m–260m)
  {
    id: "sushi_comb_jelly_swarm",
    name: "Voltaic Jelly Aspic",
    shortName: "Comb Jelly",
    speciesId: "comb_jelly_swarm",
    filletsPerServing: 1,
    basePriceGold: 128,
    baseTaste: 112,
    cookDurationSec: 3.2,
    spriteKey: "sushi_plate_special",
    plateFrame: 2,
    accentHex: "#22d3ee",
    isSpecial: true,
  },
  {
    id: "sushi_pale_grenadier",
    name: "Grenadier Kombu-Jime",
    shortName: "Grenadier",
    speciesId: "pale_grenadier",
    filletsPerServing: 1,
    basePriceGold: 146,
    baseTaste: 124,
    cookDurationSec: 3.5,
    spriteKey: "sushi_plate_nigiri",
    plateFrame: 2,
    accentHex: "#cbd5e1",
    isSpecial: false,
  },
  {
    id: "sushi_lantern_angler",
    name: "Abyssal Angler Ankimo",
    shortName: "Angler",
    speciesId: "lantern_angler",
    filletsPerServing: 1,
    basePriceGold: 186,
    baseTaste: 142,
    cookDurationSec: 3.8,
    spriteKey: "sushi_plate_special",
    plateFrame: 2,
    accentHex: "#c084fc",
    isSpecial: true,
  },
  {
    id: "sushi_obsidian_scorpionfish",
    name: "Obsidian Kasago Sashimi",
    shortName: "Scorpion",
    speciesId: "obsidian_scorpionfish",
    filletsPerServing: 1,
    basePriceGold: 196,
    baseTaste: 148,
    cookDurationSec: 3.9,
    spriteKey: "sushi_plate_special",
    plateFrame: 0,
    accentHex: "#a855f7",
    isSpecial: true,
  },
  {
    id: "sushi_viper_moray",
    name: "Viper Moray Shirayaki",
    shortName: "Viper Eel",
    speciesId: "viper_moray",
    filletsPerServing: 1,
    basePriceGold: 226,
    baseTaste: 162,
    cookDurationSec: 4.0,
    spriteKey: "sushi_plate_special",
    plateFrame: 1,
    accentHex: "#fb7185",
    isSpecial: true,
  },
  {
    id: "sushi_dread_barracuda",
    name: "Dread Barracuda Pressed Roll",
    shortName: "Dread Cuda",
    speciesId: "dread_barracuda",
    filletsPerServing: 1,
    basePriceGold: 234,
    baseTaste: 166,
    cookDurationSec: 4.0,
    spriteKey: "sushi_plate_special",
    plateFrame: 1,
    accentHex: "#d8b4fe",
    isSpecial: true,
  },
  {
    id: "sushi_abyssal_ridge_shark",
    name: "Abyssal Shark Braise",
    shortName: "Ridge Shark",
    speciesId: "abyssal_ridge_shark",
    filletsPerServing: 2,
    basePriceGold: 318,
    baseTaste: 196,
    cookDurationSec: 4.5,
    spriteKey: "sushi_plate_special",
    plateFrame: 3,
    accentHex: "#e11d48",
    isSpecial: true,
  },
  {
    id: "sushi_royal_coelacanth",
    name: "Regal Coelacanth Imperial",
    shortName: "Coelacanth",
    speciesId: "royal_coelacanth",
    filletsPerServing: 1,
    basePriceGold: 392,
    baseTaste: 218,
    cookDurationSec: 4.4,
    spriteKey: "sushi_plate_special",
    plateFrame: 3,
    accentHex: "#38bdf8",
    isSpecial: true,
  },
  // Deep Cavern Boss Trophy Cuts
  {
    id: "sushi_boss_giant_squid",
    name: "Kraken Eye Ikizukuri",
    shortName: "Kraken Cut",
    speciesId: "boss_giant_squid",
    filletsPerServing: 1,
    basePriceGold: 440,
    baseTaste: 240,
    cookDurationSec: 4.6,
    spriteKey: "sushi_plate_special",
    plateFrame: 2,
    accentHex: "#f472b6",
    isSpecial: true,
  },
  {
    id: "sushi_boss_wolf_eel",
    name: "Fang Den Wolf Eel Unaju",
    shortName: "Wolf Eel",
    speciesId: "boss_wolf_eel",
    filletsPerServing: 1,
    basePriceGold: 495,
    baseTaste: 265,
    cookDurationSec: 4.8,
    spriteKey: "sushi_plate_special",
    plateFrame: 1,
    accentHex: "#34d399",
    isSpecial: true,
  },
  {
    id: "sushi_boss_mantis_shrimp",
    name: "Prismatic Mantis Sashimi",
    shortName: "Mantis Cut",
    speciesId: "boss_mantis_shrimp",
    filletsPerServing: 1,
    basePriceGold: 560,
    baseTaste: 295,
    cookDurationSec: 5.0,
    spriteKey: "sushi_plate_special",
    plateFrame: 0,
    accentHex: "#2dd4bf",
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

export const RECIPE_PRICE_SCALE_PER_LEVEL = 0.35 as const;

export function getRecipePrice(recipe: SushiRecipeDefinition, level = 1): number {
  const clamped = Math.max(1, Math.min(10, Math.floor(level)));
  return Math.round(recipe.basePriceGold * (1 + (clamped - 1) * RECIPE_PRICE_SCALE_PER_LEVEL));
}

/** Optional Boat Ledger direct-sell payout per surplus fillet (50% of Lv.1 sushi per-fillet value). */
export function getDockFishFilletSellPrice(speciesId: string): number {
  const recipe = RECIPE_BY_SPECIES_ID.get(speciesId);
  if (!recipe) return 0;
  return Math.max(1, Math.round((recipe.basePriceGold / Math.max(1, recipe.filletsPerServing)) * 0.5));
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
  { rank: "bronze", minLikes: 12, minTaste: 35 },
  { rank: "silver", minLikes: 35, minTaste: 75 },
  { rank: "gold", minLikes: 75, minTaste: 135 },
  { rank: "platinum", minLikes: 140, minTaste: 210 },
  { rank: "diamond", minLikes: 240, minTaste: 310 },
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
