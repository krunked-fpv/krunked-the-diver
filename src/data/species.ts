/**
 * Pure original Blue Hole Shallows (0m–50m) fauna catalog.
 *
 * Includes 10 distinct Shallows fish species + 1 aggressive Crimson Saw Shark
 * apex predator. Every spriteKey matches ASSET_MANIFEST 1:1.
 */
import type { CatchQualityStar, CreatureBehavior, HarpoonQteKind } from "../contracts/index.js";

export interface SpeciesDefinition {
  readonly id: string;
  readonly name: string;
  readonly spriteKey: string;
  readonly minDepthMeters: number;
  readonly maxDepthMeters: number;
  readonly radius: number;
  readonly maxHp: number;
  readonly contactDamage: number;
  readonly patrolSpeed: number;
  readonly fleeSpeed: number;
  readonly weightKg: number;
  readonly baseMarketGold: number;
  readonly filletYield: Readonly<Record<CatchQualityStar, number>>;
  readonly behavior: CreatureBehavior;
  readonly qteKind: HarpoonQteKind;
  readonly qteDrainPerSec: number;
  readonly carvableCount: number;
  readonly spawnCount: number;
  readonly schoolSize: number;
  readonly sleepMaxGauge: number;
  readonly isApexPredator: boolean;
}

export const SHALLOWS_SPECIES: readonly SpeciesDefinition[] = Object.freeze([
  {
    id: "sunburst_tang",
    name: "Sunburst Tang",
    spriteKey: "fish_sunburst_tang",
    minDepthMeters: 3,
    maxDepthMeters: 21,
    radius: 0.62,
    maxHp: 14,
    contactDamage: 0,
    patrolSpeed: 2.3,
    fleeSpeed: 5.1,
    weightKg: 1.1,
    baseMarketGold: 16,
    filletYield: { 1: 1, 2: 2, 3: 3 },
    behavior: "passive_school",
    qteKind: "tap",
    qteDrainPerSec: 18,
    carvableCount: 0,
    spawnCount: 4,
    schoolSize: 2,
    sleepMaxGauge: 30,
    isApexPredator: false,
  },
  {
    id: "coral_clown",
    name: "Coral Clownfish",
    spriteKey: "fish_coral_clown",
    minDepthMeters: 2.5,
    maxDepthMeters: 17,
    radius: 0.54,
    maxHp: 10,
    contactDamage: 0,
    patrolSpeed: 2.0,
    fleeSpeed: 4.8,
    weightKg: 0.7,
    baseMarketGold: 14,
    filletYield: { 1: 1, 2: 2, 3: 3 },
    behavior: "passive_school",
    qteKind: "tap",
    qteDrainPerSec: 16,
    carvableCount: 0,
    spawnCount: 4,
    schoolSize: 2,
    sleepMaxGauge: 25,
    isApexPredator: false,
  },
  {
    id: "cobalt_sardine",
    name: "Cobalt Sardine",
    spriteKey: "fish_cobalt_sardine",
    minDepthMeters: 4,
    maxDepthMeters: 26,
    radius: 0.48,
    maxHp: 8,
    contactDamage: 0,
    patrolSpeed: 2.9,
    fleeSpeed: 5.9,
    weightKg: 0.5,
    baseMarketGold: 11,
    filletYield: { 1: 1, 2: 2, 3: 3 },
    behavior: "passive_school",
    qteKind: "tap",
    qteDrainPerSec: 14,
    carvableCount: 0,
    spawnCount: 5,
    schoolSize: 3,
    sleepMaxGauge: 20,
    isApexPredator: false,
  },
  {
    id: "amber_snapper",
    name: "Amber Snapper",
    spriteKey: "fish_amber_snapper",
    minDepthMeters: 8,
    maxDepthMeters: 34,
    radius: 0.78,
    maxHp: 22,
    contactDamage: 0,
    patrolSpeed: 2.4,
    fleeSpeed: 5.5,
    weightKg: 1.9,
    baseMarketGold: 24,
    filletYield: { 1: 2, 2: 3, 3: 5 },
    behavior: "passive_wander",
    qteKind: "tap",
    qteDrainPerSec: 23,
    carvableCount: 0,
    spawnCount: 3,
    schoolSize: 1,
    sleepMaxGauge: 45,
    isApexPredator: false,
  },
  {
    id: "glass_jelly",
    name: "Glass Moon Jelly",
    spriteKey: "fish_glass_jelly",
    minDepthMeters: 11,
    maxDepthMeters: 40,
    radius: 0.72,
    maxHp: 18,
    contactDamage: 8,
    patrolSpeed: 1.2,
    fleeSpeed: 2.0,
    weightKg: 1.2,
    baseMarketGold: 26,
    filletYield: { 1: 1, 2: 2, 3: 3 },
    behavior: "passive_wander",
    qteKind: "tap",
    qteDrainPerSec: 20,
    carvableCount: 0,
    spawnCount: 2,
    schoolSize: 1,
    sleepMaxGauge: 40,
    isApexPredator: false,
  },
  {
    id: "silver_reef_cod",
    name: "Silver Reef Cod",
    spriteKey: "fish_frost_cod",
    minDepthMeters: 14,
    maxDepthMeters: 43,
    radius: 0.88,
    maxHp: 28,
    contactDamage: 0,
    patrolSpeed: 2.1,
    fleeSpeed: 4.9,
    weightKg: 2.8,
    baseMarketGold: 32,
    filletYield: { 1: 2, 2: 3, 3: 5 },
    behavior: "passive_wander",
    qteKind: "alternate_lr",
    qteDrainPerSec: 25,
    carvableCount: 0,
    spawnCount: 2,
    schoolSize: 1,
    sleepMaxGauge: 55,
    isApexPredator: false,
  },
  {
    id: "reef_lionfish",
    name: "Reef Lionfish",
    spriteKey: "fish_reef_lionfish",
    minDepthMeters: 16,
    maxDepthMeters: 44,
    radius: 0.84,
    maxHp: 30,
    contactDamage: 12,
    patrolSpeed: 1.85,
    fleeSpeed: 3.4,
    weightKg: 2.2,
    baseMarketGold: 38,
    filletYield: { 1: 2, 2: 3, 3: 5 },
    behavior: "territorial",
    qteKind: "alternate_lr",
    qteDrainPerSec: 28,
    carvableCount: 0,
    spawnCount: 2,
    schoolSize: 1,
    sleepMaxGauge: 60,
    isApexPredator: false,
  },
  {
    id: "skipjack_tuna",
    name: "Skipjack Reef Tuna",
    spriteKey: "fish_kelp_tuna",
    minDepthMeters: 18,
    maxDepthMeters: 46,
    radius: 1.15,
    maxHp: 44,
    contactDamage: 0,
    patrolSpeed: 3.6,
    fleeSpeed: 7.4,
    weightKg: 4.8,
    baseMarketGold: 56,
    filletYield: { 1: 3, 2: 5, 3: 7 },
    behavior: "skittish",
    qteKind: "timing_bar",
    qteDrainPerSec: 29,
    carvableCount: 0,
    spawnCount: 2,
    schoolSize: 1,
    sleepMaxGauge: 80,
    isApexPredator: false,
  },
  {
    id: "razor_barracuda",
    name: "Razor Barracuda",
    spriteKey: "fish_razor_barracuda",
    minDepthMeters: 21,
    maxDepthMeters: 47,
    radius: 1.02,
    maxHp: 40,
    contactDamage: 14,
    patrolSpeed: 3.2,
    fleeSpeed: 6.4,
    weightKg: 3.6,
    baseMarketGold: 48,
    filletYield: { 1: 2, 2: 3, 3: 5 },
    behavior: "territorial",
    qteKind: "alternate_lr",
    qteDrainPerSec: 31,
    carvableCount: 0,
    spawnCount: 2,
    schoolSize: 1,
    sleepMaxGauge: 75,
    isApexPredator: false,
  },
  {
    id: "ember_moray",
    name: "Ribbon Moray Eel",
    spriteKey: "fish_ember_eel",
    minDepthMeters: 27,
    maxDepthMeters: 48,
    radius: 0.96,
    maxHp: 46,
    contactDamage: 15,
    patrolSpeed: 1.7,
    fleeSpeed: 4.0,
    weightKg: 3.9,
    baseMarketGold: 54,
    filletYield: { 1: 2, 2: 3, 3: 5 },
    behavior: "ambush",
    qteKind: "timing_bar",
    qteDrainPerSec: 32,
    carvableCount: 0,
    spawnCount: 2,
    schoolSize: 1,
    sleepMaxGauge: 80,
    isApexPredator: false,
  },
  {
    id: "crimson_saw_shark",
    name: "Crimson Saw Shark",
    spriteKey: "fish_crimson_shark",
    minDepthMeters: 30,
    maxDepthMeters: 44,
    radius: 1.85,
    maxHp: 110,
    contactDamage: 24,
    patrolSpeed: 3.5,
    fleeSpeed: 5.5,
    weightKg: 5.2,
    baseMarketGold: 72,
    filletYield: { 1: 2, 2: 4, 3: 6 },
    behavior: "aggressive_pursuit",
    qteKind: "timing_bar",
    qteDrainPerSec: 42,
    carvableCount: 3,
    spawnCount: 1,
    schoolSize: 1,
    sleepMaxGauge: 140,
    isApexPredator: true,
  },
]);

export const SPECIES_BY_ID: ReadonlyMap<string, SpeciesDefinition> = new Map(
  SHALLOWS_SPECIES.map((s) => [s.id, s]),
);

export function getSpeciesById(id: string): SpeciesDefinition | undefined {
  return SPECIES_BY_ID.get(id);
}

/** Star quality market value multiplier for dock catch settlement. */
export function computeLootGoldValue(speciesId: string | null, starRank: CatchQualityStar, quantity: number): number {
  if (!speciesId) return 0;
  const spec = SPECIES_BY_ID.get(speciesId);
  if (!spec) return 10 * quantity;
  const mult = starRank === 3 ? 1.55 : starRank === 2 ? 1.2 : 0.85;
  return Math.max(1, Math.round(spec.baseMarketGold * mult * quantity));
}
