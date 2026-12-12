/**
 * Pure original Blue Hole depth-zone definitions, Diving Suit rating gates,
 * depth-pressure evaluation, and automatic abyssal headlamp state (>= 130m).
 *
 * ZERO DOM, ZERO browser/Node globals, ZERO Math.random().
 * Uses strictly the frozen DepthZoneId and PressureTier contracts.
 */
import type { DepthZoneId, PressureTier } from "../contracts/index.js";
import { TUNING } from "./tuning.js";

export const BLUE_HOLE_MAX_DEPTH_METERS = 260 as const;
export const SHALLOWS_MAX_DEPTH_METERS = 50 as const;
export const MEDIUM_MAX_DEPTH_METERS = 130 as const;
export const HEADLAMP_ACTIVATION_DEPTH_METERS = 130 as const;

export interface DepthZoneDefinition {
  readonly id: DepthZoneId;
  readonly name: string;
  readonly shortName: string;
  readonly subtitle: string;
  readonly minDepthMeters: number;
  readonly maxDepthMeters: number;
  readonly recommendedSuitLevel: number;
  readonly tileKey: "tile_reef_rock" | "tile_kelp_rock" | "tile_abyss_basalt";
  readonly accentHex: string;
  readonly hasKelp: boolean;
  readonly headlampAutoOn: boolean;
  readonly bgmKey: "bgm_dive_shallows" | "bgm_dive_medium" | "bgm_dive_depths";
  readonly oreItemId: string;
  readonly oreLabel: string;
  readonly oreBaseGold: number;
}

export const DEPTH_ZONE_BANDS: readonly DepthZoneDefinition[] = Object.freeze([
  {
    id: "reef_shallows",
    name: "Blue Hole Shallows",
    shortName: "Shallows",
    subtitle: "Sunlit Coral Shelf",
    minDepthMeters: 0,
    maxDepthMeters: SHALLOWS_MAX_DEPTH_METERS,
    recommendedSuitLevel: 1,
    tileKey: "tile_reef_rock",
    accentHex: "#38bdf8",
    hasKelp: true,
    headlampAutoOn: false,
    bgmKey: "bgm_dive_shallows",
    oreItemId: "copper_ore",
    oreLabel: "Limestone Copper",
    oreBaseGold: 28,
  },
  {
    id: "twilight_kelp",
    name: "Blue Hole Medium Depth",
    shortName: "Medium Depth",
    subtitle: "Twilight Limestone Shafts",
    minDepthMeters: SHALLOWS_MAX_DEPTH_METERS,
    maxDepthMeters: MEDIUM_MAX_DEPTH_METERS,
    recommendedSuitLevel: 3,
    tileKey: "tile_kelp_rock",
    accentHex: "#818cf8",
    hasKelp: true,
    headlampAutoOn: false,
    bgmKey: "bgm_dive_medium",
    oreItemId: "silver_ore",
    oreLabel: "Twilight Silver Vein",
    oreBaseGold: 56,
  },
  {
    id: "abyssal_depths",
    name: "Blue Hole Depths",
    shortName: "Depths",
    subtitle: "Abyssal Caves · Headlamp Auto",
    minDepthMeters: MEDIUM_MAX_DEPTH_METERS,
    maxDepthMeters: BLUE_HOLE_MAX_DEPTH_METERS,
    recommendedSuitLevel: 5,
    tileKey: "tile_abyss_basalt",
    accentHex: "#c084fc",
    hasKelp: false,
    headlampAutoOn: true,
    bgmKey: "bgm_dive_depths",
    oreItemId: "amethyst_crystal",
    oreLabel: "Abyssal Amethyst",
    oreBaseGold: 95,
  },
]);

export interface SuitDepthGate {
  readonly suitLevel: number;
  readonly safeDepthMeters: number;
  readonly unlockedZone: DepthZoneId;
  readonly label: string;
}

/** Canonical diving suit safe-depth progression matching src/data/gear.ts. */
export const SUIT_DEPTH_GATES: readonly SuitDepthGate[] = Object.freeze([
  { suitLevel: 1, safeDepthMeters: 50, unlockedZone: "reef_shallows", label: "Full Shallows (50m)" },
  { suitLevel: 2, safeDepthMeters: 80, unlockedZone: "twilight_kelp", label: "Upper Medium Depth (80m)" },
  { suitLevel: 3, safeDepthMeters: 150, unlockedZone: "abyssal_depths", label: "Upper Depths (150m)" },
  { suitLevel: 4, safeDepthMeters: 230, unlockedZone: "abyssal_depths", label: "Deep Caverns (230m)" },
  { suitLevel: 5, safeDepthMeters: 375, unlockedZone: "abyssal_depths", label: "Full Abyss Floor (375m)" },
]);

export const ORE_SALVAGE_CATALOG: Readonly<Record<string, { readonly label: string; readonly weightKg: number }>> =
  Object.freeze({
    copper_ore: { label: "Copper Ore Chunk", weightKg: 0.8 },
    iron_ore: { label: "Limestone Iron Ore", weightKg: 1.0 },
    silver_ore: { label: "Twilight Silver Vein", weightKg: 1.1 },
    sunken_hull_salvage: { label: "Sunken Hull Plating", weightKg: 1.4 },
    amethyst_crystal: { label: "Abyssal Amethyst", weightKg: 0.9 },
    titanium_ore: { label: "Basalt Titanium Ore", weightKg: 1.3 },
    abyssal_relic_salvage: { label: "Deep Trench Salvage", weightKg: 1.5 },
    sea_kelp: { label: "Sunlit Sea Kelp", weightKg: 0.4 },
    brine_sea_salt: { label: "Brine Sea Salt", weightKg: 0.5 },
    abyssal_kombu: { label: "Abyssal Kombu", weightKg: 0.6 },
  });

export interface DepthPressureAssessment {
  readonly tier: PressureTier;
  readonly overMeters: number;
  readonly damagePerTick: number;
  readonly crushingDepths: boolean;
}

export interface HeadlampState {
  readonly active: boolean;
  readonly intensity: number;
  readonly rangeUnits: number;
  readonly halfAngleRad: number;
  readonly aimAngleRad: number;
}

const ZONE_BY_ID: ReadonlyMap<DepthZoneId, DepthZoneDefinition> = new Map(
  DEPTH_ZONE_BANDS.map((z) => [z.id, z]),
);

export function getDepthZoneForMeters(depthMeters: number): DepthZoneDefinition {
  if (depthMeters >= MEDIUM_MAX_DEPTH_METERS) return DEPTH_ZONE_BANDS[2]!;
  if (depthMeters >= SHALLOWS_MAX_DEPTH_METERS) return DEPTH_ZONE_BANDS[1]!;
  return DEPTH_ZONE_BANDS[0]!;
}

export function getDepthZoneIdForMeters(depthMeters: number): DepthZoneId {
  return getDepthZoneForMeters(depthMeters).id;
}

export function getDepthZoneById(id: DepthZoneId): DepthZoneDefinition {
  return ZONE_BY_ID.get(id) ?? DEPTH_ZONE_BANDS[0]!;
}

export function isHeadlampActiveAtDepth(depthMeters: number): boolean {
  return depthMeters >= HEADLAMP_ACTIVATION_DEPTH_METERS;
}

export function computeHeadlampState(depthMeters: number, aimAngleRad: number): HeadlampState {
  if (!isHeadlampActiveAtDepth(depthMeters)) {
    return {
      active: false,
      intensity: 0,
      rangeUnits: 0,
      halfAngleRad: 0.42,
      aimAngleRad,
    };
  }
  const ramp = Math.max(0, Math.min(1, (depthMeters - HEADLAMP_ACTIVATION_DEPTH_METERS) / 35));
  return {
    active: true,
    intensity: Number((0.68 + ramp * 0.32).toFixed(3)),
    rangeUnits: Number((12.0 + ramp * 3.0).toFixed(2)),
    halfAngleRad: 0.44,
    aimAngleRad,
  };
}

export function evaluateDepthPressure(
  depthMeters: number,
  safeDepthMeters: number,
): DepthPressureAssessment {
  const overMeters = Math.max(0, Number((depthMeters - safeDepthMeters).toFixed(3)));
  if (overMeters <= 0) {
    return { tier: "safe", overMeters: 0, damagePerTick: 0, crushingDepths: false };
  }
  if (overMeters <= TUNING.oxygen.warningBufferMeters) {
    return {
      tier: "warning",
      overMeters,
      damagePerTick: TUNING.oxygen.warningDepthDamage,
      crushingDepths: false,
    };
  }
  if (overMeters <= TUNING.oxygen.dangerBufferMeters) {
    return {
      tier: "danger",
      overMeters,
      damagePerTick: TUNING.oxygen.dangerDepthDamage,
      crushingDepths: false,
    };
  }
  const crushingDepths = depthMeters >= MEDIUM_MAX_DEPTH_METERS && overMeters > 30;
  return {
    tier: "limit",
    overMeters,
    damagePerTick: crushingDepths
      ? TUNING.oxygen.depthsLimitDepthDamage
      : TUNING.oxygen.limitDepthDamage,
    crushingDepths,
  };
}

export function getOreSalvageLabel(itemId: string): string | undefined {
  return ORE_SALVAGE_CATALOG[itemId]?.label;
}
