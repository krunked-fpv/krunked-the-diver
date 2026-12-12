/**
 * Pure original iDiver upgrade ladders and starter firearm catalog.
 */
import type { GearLevels, GearUpgradeKey } from "../contracts/index.js";

export interface MaterialRequirement {
  readonly itemId: string;
  readonly quantity: number;
}

export interface UpgradeTierStat {
  readonly level: number;
  readonly costGold: number;
  readonly requiredMaterials?: readonly MaterialRequirement[];
  readonly primaryValue: number;
  readonly secondaryValue?: number;
  readonly summary: string;
}

export function hasRequiredMaterials(
  pantry: Readonly<Record<string, number>>,
  requirements?: readonly MaterialRequirement[],
): boolean {
  if (!requirements || requirements.length === 0) return true;
  for (let i = 0; i < requirements.length; i++) {
    const req = requirements[i]!;
    if ((pantry[req.itemId] ?? 0) < req.quantity) return false;
  }
  return true;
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
      { level: 2, costGold: 220, primaryValue: 145, summary: "145 bar O2" },
      {
        level: 3,
        costGold: 290,
        requiredMaterials: [{ itemId: "copper_ore", quantity: 1 }],
        primaryValue: 200,
        summary: "200 bar O2",
      },
      {
        level: 4,
        costGold: 380,
        requiredMaterials: [
          { itemId: "silver_ore", quantity: 1 },
          { itemId: "iron_ore", quantity: 1 },
        ],
        primaryValue: 270,
        summary: "270 bar O2",
      },
      {
        level: 5,
        costGold: 480,
        requiredMaterials: [
          { itemId: "amethyst_crystal", quantity: 1 },
          { itemId: "titanium_ore", quantity: 1 },
        ],
        primaryValue: 350,
        summary: "350 bar O2",
      },
    ],
  },
  {
    key: "cargoBoxLevel",
    label: "Cargo Box",
    shortLabel: "Cargo",
    featuredInIntermission: true,
    tiers: [
      { level: 1, costGold: 0, primaryValue: 14, secondaryValue: 21, summary: "14 kg / 21 kg max" },
      { level: 2, costGold: 200, primaryValue: 22, secondaryValue: 32, summary: "22 kg / 32 kg max" },
      {
        level: 3,
        costGold: 270,
        requiredMaterials: [{ itemId: "copper_ore", quantity: 1 }],
        primaryValue: 34,
        secondaryValue: 48,
        summary: "34 kg / 48 kg max",
      },
      {
        level: 4,
        costGold: 350,
        requiredMaterials: [
          { itemId: "silver_ore", quantity: 1 },
          { itemId: "sunken_hull_salvage", quantity: 1 },
        ],
        primaryValue: 48,
        secondaryValue: 68,
        summary: "48 kg / 68 kg max",
      },
      {
        level: 5,
        costGold: 440,
        requiredMaterials: [
          { itemId: "amethyst_crystal", quantity: 1 },
          { itemId: "sunken_hull_salvage", quantity: 1 },
        ],
        primaryValue: 68,
        secondaryValue: 96,
        summary: "68 kg / 96 kg max",
      },
    ],
  },
  {
    key: "divingSuitLevel",
    label: "Diving Suit",
    shortLabel: "Suit",
    featuredInIntermission: true,
    tiers: [
      { level: 1, costGold: 0, primaryValue: 50, summary: "50m safe depth" },
      { level: 2, costGold: 280, primaryValue: 80, summary: "80m safe depth" },
      {
        level: 3,
        costGold: 360,
        requiredMaterials: [
          { itemId: "copper_ore", quantity: 2 },
          { itemId: "iron_ore", quantity: 1 },
        ],
        primaryValue: 150,
        summary: "150m safe depth",
      },
      {
        level: 4,
        costGold: 460,
        requiredMaterials: [
          { itemId: "silver_ore", quantity: 2 },
          { itemId: "sunken_hull_salvage", quantity: 1 },
        ],
        primaryValue: 230,
        summary: "230m safe depth",
      },
      {
        level: 5,
        costGold: 580,
        requiredMaterials: [
          { itemId: "silver_ore", quantity: 2 },
          { itemId: "amethyst_crystal", quantity: 1 },
        ],
        primaryValue: 375,
        summary: "375m safe depth",
      },
    ],
  },
  {
    key: "harpoonLevel",
    label: "Harpoon Gun",
    shortLabel: "Harpoon",
    featuredInIntermission: true,
    tiers: [
      { level: 1, costGold: 0, primaryValue: 16, secondaryValue: 9.2, summary: "16 dmg · 9.2m line" },
      { level: 2, costGold: 230, primaryValue: 24, secondaryValue: 10.6, summary: "24 dmg · 10.6m line" },
      {
        level: 3,
        costGold: 300,
        requiredMaterials: [
          { itemId: "copper_ore", quantity: 1 },
          { itemId: "iron_ore", quantity: 1 },
        ],
        primaryValue: 34,
        secondaryValue: 12.0,
        summary: "34 dmg · 12.0m line",
      },
      {
        level: 4,
        costGold: 390,
        requiredMaterials: [{ itemId: "silver_ore", quantity: 2 }],
        primaryValue: 46,
        secondaryValue: 13.4,
        summary: "46 dmg · 13.4m line",
      },
      {
        level: 5,
        costGold: 490,
        requiredMaterials: [
          { itemId: "amethyst_crystal", quantity: 2 },
          { itemId: "titanium_ore", quantity: 1 },
        ],
        primaryValue: 62,
        secondaryValue: 14.8,
        summary: "62 dmg · 14.8m line",
      },
    ],
  },
  {
    key: "knifeLevel",
    label: "Dive Knife",
    shortLabel: "Knife",
    featuredInIntermission: true,
    tiers: [
      { level: 1, costGold: 0, primaryValue: 12, summary: "12 slash dmg" },
      { level: 2, costGold: 180, primaryValue: 17, summary: "17 slash dmg" },
      {
        level: 3,
        costGold: 260,
        requiredMaterials: [
          { itemId: "copper_ore", quantity: 1 },
          { itemId: "iron_ore", quantity: 1 },
        ],
        primaryValue: 22,
        summary: "22 slash dmg",
      },
    ],
  },
  {
    key: "salvageDroneLevel",
    label: "Salvage Drone",
    shortLabel: "Drone",
    featuredInIntermission: true,
    tiers: [
      { level: 0, costGold: 0, primaryValue: 0, summary: "0 calls/dive" },
      { level: 1, costGold: 240, primaryValue: 1, summary: "1 call/dive" },
      {
        level: 2,
        costGold: 420,
        requiredMaterials: [
          { itemId: "copper_ore", quantity: 1 },
          { itemId: "iron_ore", quantity: 1 },
        ],
        primaryValue: 2,
        summary: "2 calls/dive",
      },
      {
        level: 3,
        costGold: 680,
        requiredMaterials: [
          { itemId: "silver_ore", quantity: 1 },
          { itemId: "amethyst_crystal", quantity: 1 },
        ],
        primaryValue: 3,
        summary: "3 calls/dive",
      },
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

export function getTotalGearUpgradeGold(): number {
  let total = 0;
  for (let i = 0; i < GEAR_UPGRADE_TRACKS.length; i++) {
    const track = GEAR_UPGRADE_TRACKS[i]!;
    for (let t = 0; t < track.tiers.length; t++) {
      total += track.tiers[t]!.costGold;
    }
  }
  return total;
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

export type DiverCharmId = "ink_weave_cloak" | "fang_grip" | "prism_carapace";

export interface DiverCharmDefinition {
  readonly id: DiverCharmId;
  readonly name: string;
  readonly shortName: string;
  readonly trophyItemId: string;
  readonly trophyLabel: string;
  readonly costGold: number;
  readonly requiredMaterials: readonly MaterialRequirement[];
  readonly summary: string;
  readonly accentHex: string;
}

export const MAX_EQUIPPED_CHARMS = 2 as const;
export const PRISM_CARAPACE_COOLDOWN_TICKS = 750 as const; // 15s at 50 Hz
export const INK_WEAVE_AGGRO_MULTIPLIER = 0.7 as const;
export const INK_WEAVE_INK_SLOW_RETAIN = 0.78 as const;
export const FANG_GRIP_CHARGE_SPEED_MULT = 1.25 as const;
export const FANG_GRIP_INTERACT_RANGE_MULT = 1.45 as const;

export const DIVER_CHARMS: readonly DiverCharmDefinition[] = Object.freeze([
  {
    id: "ink_weave_cloak",
    name: "Ink-Weave Cloak",
    shortName: "Ink Cloak",
    trophyItemId: "kraken_eye_tentacle",
    trophyLabel: "Kraken Eye Tentacle",
    costGold: 1800,
    requiredMaterials: [
      { itemId: "kraken_eye_tentacle", quantity: 1 },
      { itemId: "silver_ore", quantity: 2 },
      { itemId: "abyssal_kombu", quantity: 2 },
    ],
    summary: "−30% predator aggro radius & reduced ink-cloud slowdown",
    accentHex: "#c084fc",
  },
  {
    id: "fang_grip",
    name: "Fang Grip",
    shortName: "Fang Grip",
    trophyItemId: "wolf_eel_fang_crown",
    trophyLabel: "Wolf Eel Fang Crown",
    costGold: 2400,
    requiredMaterials: [
      { itemId: "wolf_eel_fang_crown", quantity: 1 },
      { itemId: "iron_ore", quantity: 2 },
      { itemId: "amethyst_crystal", quantity: 2 },
    ],
    summary: "+25% harpoon charge speed & +45% anchor/pulley range",
    accentHex: "#34d399",
  },
  {
    id: "prism_carapace",
    name: "Prism Carapace",
    shortName: "Prism Shield",
    trophyItemId: "mantis_prism_gauntlet",
    trophyLabel: "Prismatic Crusher Claw",
    costGold: 3200,
    requiredMaterials: [
      { itemId: "mantis_prism_gauntlet", quantity: 1 },
      { itemId: "titanium_ore", quantity: 2 },
      { itemId: "amethyst_crystal", quantity: 2 },
    ],
    summary: "15s recharging barrier absorbing 1 predator or boss hit",
    accentHex: "#38bdf8",
  },
]);

const CHARM_BY_ID: ReadonlyMap<string, DiverCharmDefinition> = new Map(
  DIVER_CHARMS.map((c) => [c.id, c]),
);

export function charmOwnedKey(id: DiverCharmId): string {
  return `charm_own:${id}`;
}

export function charmEquippedKey(id: DiverCharmId): string {
  return `charm_eq:${id}`;
}

export function getCharmById(id: string): DiverCharmDefinition | undefined {
  return CHARM_BY_ID.get(id);
}

export function isCharmForged(gear: Pick<GearLevels, "weaponBlueprints">, id: DiverCharmId): boolean {
  return (gear.weaponBlueprints[charmOwnedKey(id)] ?? 0) > 0;
}

export function isCharmEquipped(gear: Pick<GearLevels, "weaponBlueprints">, id: DiverCharmId): boolean {
  return isCharmForged(gear, id) && (gear.weaponBlueprints[charmEquippedKey(id)] ?? 0) > 0;
}

export function getEquippedCharmIds(gear: Pick<GearLevels, "weaponBlueprints">): readonly DiverCharmId[] {
  const result: DiverCharmId[] = [];
  for (let i = 0; i < DIVER_CHARMS.length; i++) {
    const charm = DIVER_CHARMS[i]!;
    if (isCharmEquipped(gear, charm.id)) {
      result.push(charm.id);
      if (result.length >= MAX_EQUIPPED_CHARMS) break;
    }
  }
  return result;
}

export function hasEquippedCharm(gear: Pick<GearLevels, "weaponBlueprints">, id: DiverCharmId): boolean {
  if (!isCharmEquipped(gear, id)) return false;
  let equippedIndex = 0;
  for (let i = 0; i < DIVER_CHARMS.length; i++) {
    const charm = DIVER_CHARMS[i]!;
    if (isCharmEquipped(gear, charm.id)) {
      if (charm.id === id) return equippedIndex < MAX_EQUIPPED_CHARMS;
      equippedIndex += 1;
    }
  }
  return false;
}

export function canForgeCharm(
  gold: number,
  pantry: Readonly<Record<string, number>>,
  gear: Pick<GearLevels, "weaponBlueprints">,
  id: DiverCharmId,
): boolean {
  const def = getCharmById(id);
  if (!def || isCharmForged(gear, id)) return false;
  return gold >= def.costGold && hasRequiredMaterials(pantry, def.requiredMaterials);
}

export function getFirearmById(id: string): FirearmDefinition {
  return FIREARMS.find((f) => f.id === id) ?? FIREARMS[0]!;
}
