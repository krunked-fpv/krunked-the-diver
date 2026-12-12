/**
 * Pure original iDiver upgrade ladders and starter firearm catalog.
 */
import type { GearLevels, GearUpgradeKey } from "../contracts/index.js";

export interface UpgradeTierStat {
  readonly level: number;
  readonly costGold: number;
  readonly primaryValue: number;
  readonly secondaryValue?: number;
  readonly summary: string;
}

export interface GearUpgradeTrack {
  readonly key: GearUpgradeKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly featuredInIntermission: boolean;
  readonly tiers: readonly UpgradeTierStat[];
}

export const GEAR_UPGRADE_TRACKS: readonly GearUpgradeTrack[] = Object.freeze([
  {
    key: "o2TankLevel",
    label: "Air Tank",
    shortLabel: "O2 Tank",
    featuredInIntermission: true,
    tiers: [
      { level: 1, costGold: 0, primaryValue: 100, summary: "100 bar O2" },
      { level: 2, costGold: 50, primaryValue: 145, summary: "145 bar O2" },
      { level: 3, costGold: 120, primaryValue: 200, summary: "200 bar O2" },
      { level: 4, costGold: 230, primaryValue: 270, summary: "270 bar O2" },
      { level: 5, costGold: 390, primaryValue: 350, summary: "350 bar O2" },
    ],
  },
  {
    key: "cargoBoxLevel",
    label: "Cargo Box",
    shortLabel: "Cargo",
    featuredInIntermission: true,
    tiers: [
      { level: 1, costGold: 0, primaryValue: 14, secondaryValue: 21, summary: "14 kg / 21 kg max" },
      { level: 2, costGold: 45, primaryValue: 22, secondaryValue: 32, summary: "22 kg / 32 kg max" },
      { level: 3, costGold: 110, primaryValue: 34, secondaryValue: 48, summary: "34 kg / 48 kg max" },
      { level: 4, costGold: 210, primaryValue: 48, secondaryValue: 68, summary: "48 kg / 68 kg max" },
      { level: 5, costGold: 360, primaryValue: 68, secondaryValue: 96, summary: "68 kg / 96 kg max" },
    ],
  },
  {
    key: "divingSuitLevel",
    label: "Diving Suit",
    shortLabel: "Suit",
    featuredInIntermission: true,
    tiers: [
      { level: 1, costGold: 0, primaryValue: 50, summary: "50m safe depth" },
      { level: 2, costGold: 60, primaryValue: 80, summary: "80m safe depth" },
      { level: 3, costGold: 150, primaryValue: 150, summary: "150m safe depth" },
      { level: 4, costGold: 300, primaryValue: 230, summary: "230m safe depth" },
      { level: 5, costGold: 520, primaryValue: 375, summary: "375m safe depth" },
    ],
  },
  {
    key: "harpoonLevel",
    label: "Harpoon Gun",
    shortLabel: "Harpoon",
    featuredInIntermission: true,
    tiers: [
      { level: 1, costGold: 0, primaryValue: 16, secondaryValue: 9.2, summary: "16 dmg · 9.2m line" },
      { level: 2, costGold: 55, primaryValue: 24, secondaryValue: 10.6, summary: "24 dmg · 10.6m line" },
      { level: 3, costGold: 135, primaryValue: 34, secondaryValue: 12.0, summary: "34 dmg · 12.0m line" },
      { level: 4, costGold: 260, primaryValue: 46, secondaryValue: 13.4, summary: "46 dmg · 13.4m line" },
      { level: 5, costGold: 440, primaryValue: 62, secondaryValue: 14.8, summary: "62 dmg · 14.8m line" },
    ],
  },
  {
    key: "knifeLevel",
    label: "Dive Knife",
    shortLabel: "Knife",
    featuredInIntermission: true,
    tiers: [
      { level: 1, costGold: 0, primaryValue: 12, summary: "12 slash dmg" },
      { level: 2, costGold: 75, primaryValue: 17, summary: "17 slash dmg" },
      { level: 3, costGold: 180, primaryValue: 22, summary: "22 slash dmg" },
    ],
  },
  {
    key: "salvageDroneLevel",
    label: "Salvage Drone",
    shortLabel: "Drone",
    featuredInIntermission: true,
    tiers: [
      { level: 0, costGold: 0, primaryValue: 0, summary: "0 calls/dive" },
      { level: 1, costGold: 200, primaryValue: 1, summary: "1 call/dive" },
      { level: 2, costGold: 420, primaryValue: 2, summary: "2 calls/dive" },
      { level: 3, costGold: 680, primaryValue: 3, summary: "3 calls/dive" },
    ],
  },
]);

export const GEAR_TRACK_BY_KEY: ReadonlyMap<GearUpgradeKey, GearUpgradeTrack> = new Map(
  GEAR_UPGRADE_TRACKS.map((t) => [t.key, t]),
);

export function getGearTier(key: GearUpgradeKey, level: number): UpgradeTierStat {
  const track = GEAR_TRACK_BY_KEY.get(key)!;
  let chosen = track.tiers[0]!;
  for (const tier of track.tiers) {
    if (tier.level <= level) chosen = tier;
  }
  return chosen;
}

export function getNextGearTier(key: GearUpgradeKey, currentLevel: number): UpgradeTierStat | null {
  const track = GEAR_TRACK_BY_KEY.get(key);
  if (!track) return null;
  for (const tier of track.tiers) {
    if (tier.level === currentLevel + 1) return tier;
  }
  return null;
}

export function getMaxGearLevel(key: GearUpgradeKey): number {
  const track = GEAR_TRACK_BY_KEY.get(key)!;
  return track.tiers[track.tiers.length - 1]!.level;
}

export function getMinGearLevel(key: GearUpgradeKey): number {
  const track = GEAR_TRACK_BY_KEY.get(key)!;
  return track.tiers[0]!.level;
}

export interface DerivedDiveStats {
  readonly maxOxygen: number;
  readonly cargoCapacityKg: number;
  readonly overweightLimitKg: number;
  readonly safeDepthMeters: number;
  readonly harpoonDamage: number;
  readonly harpoonRangeUnits: number;
  readonly knifeDamage: number;
  readonly droneCalls: number;
}

export function deriveDiveStats(gear: GearLevels): DerivedDiveStats {
  const tank = getGearTier("o2TankLevel", gear.o2TankLevel);
  const cargo = getGearTier("cargoBoxLevel", gear.cargoBoxLevel);
  const suit = getGearTier("divingSuitLevel", gear.divingSuitLevel);
  const harpoon = getGearTier("harpoonLevel", gear.harpoonLevel);
  const knife = getGearTier("knifeLevel", gear.knifeLevel);
  const drone = getGearTier("salvageDroneLevel", gear.salvageDroneLevel);
  return {
    maxOxygen: tank.primaryValue,
    cargoCapacityKg: cargo.primaryValue,
    overweightLimitKg: cargo.secondaryValue ?? Math.round(cargo.primaryValue * 1.5),
    safeDepthMeters: suit.primaryValue,
    harpoonDamage: harpoon.primaryValue,
    harpoonRangeUnits: harpoon.secondaryValue ?? 9.2,
    knifeDamage: knife.primaryValue,
    droneCalls: drone.primaryValue,
  };
}

export interface FirearmDefinition {
  readonly id: string;
  readonly name: string;
  readonly spriteKey: string;
  readonly damage: number;
  readonly magCapacity: number;
  readonly startReserveAmmo: number;
  readonly cooldownTicks: number;
  readonly reloadTicks: number;
  readonly tierBonusDamage: number;
}

export const STARTER_FIREARM_ID = "reef_dart_rifle" as const;

export const FIREARMS: readonly FirearmDefinition[] = Object.freeze([
  {
    id: "reef_dart_rifle",
    name: "Reef Dart Rifle",
    spriteKey: "weapon_rifle_underwater",
    damage: 18,
    magCapacity: 6,
    startReserveAmmo: 12,
    cooldownTicks: 14,
    reloadTicks: 52,
    tierBonusDamage: 8,
  },
  {
    id: "coral_carbine",
    name: "Coral Carbine",
    spriteKey: "weapon_rifle_underwater",
    damage: 26,
    magCapacity: 8,
    startReserveAmmo: 16,
    cooldownTicks: 12,
    reloadTicks: 48,
    tierBonusDamage: 9,
  },
]);

export function getFirearmById(id: string): FirearmDefinition {
  return FIREARMS.find((f) => f.id === id) ?? FIREARMS[0]!;
}
