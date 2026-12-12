/**
 * Pure original Boat Workshop weapon crafting catalog, elemental upgrade tiers,
 * and Poison / Lightning harpoon tip ladders.
 *
 * ZERO DOM, ZERO browser/Node globals, ZERO Math.random().
 * Persistence rides cleanly inside the frozen `GearLevels.weaponBlueprints` map.
 */
import type {
  DiveProjectile,
  GearLevels,
  HarpoonTipKind,
} from "../contracts/index.js";
import { FIREARMS, type FirearmDefinition, type MaterialRequirement } from "./gear.js";

export const MAX_WEAPON_TIER = 3 as const;
export const MAX_HARPOON_TIP_TIER = 3 as const;
export const SNIPER_BOSS_DAMAGE_MULTIPLIER = 1.2 as const;

export const EQUIPPED_TIP_KEY = "equipped_tip" as const;

const TIP_CODE_TO_KIND: Readonly<Record<number, HarpoonTipKind>> = Object.freeze({
  0: "steel",
  1: "shock",
  2: "poison",
  3: "tranq",
});

const TIP_KIND_TO_CODE: Readonly<Record<HarpoonTipKind, number>> = Object.freeze({
  steel: 0,
  shock: 1,
  flame: 0,
  poison: 2,
  tranq: 3,
});

export type WeaponElement = "kinetic" | "tranq" | "net" | "shock" | "flame" | "poison";

export interface WeaponTierSpec {
  readonly tier: 1 | 2 | 3;
  readonly label: string;
  readonly upgradeCostGold: number;
  readonly upgradeBlueprints: number;
  readonly requiredMaterials?: readonly MaterialRequirement[];
  readonly element: WeaponElement;
  readonly damage: number;
  readonly statusKind: DiveProjectile["statusKind"];
  readonly statusValue: number;
  readonly projectileSpeed: number;
  readonly projectileRadius: number;
  readonly projectileLifeTicks: number;
  readonly pierceLeft: number;
  readonly netRadius: number;
  readonly maxCatchesPerNet: number;
  readonly maxTargetWeightKg: number;
  readonly summary: string;
}

export interface CraftableWeaponDefinition extends FirearmDefinition {
  readonly shortName: string;
  readonly roleTag: string;
  readonly description: string;
  readonly craftable: boolean;
  readonly blueprintsRequired: number;
  readonly blueprintCostGold: number;
  readonly craftCostGold: number;
  readonly projectileKind: DiveProjectile["kind"];
  readonly bossDamageMultiplier: number;
  readonly nonLethalTranq: boolean;
  readonly fireSfxKey: string;
  readonly tiers: readonly WeaponTierSpec[];
}

export interface HarpoonTipTierSpec {
  readonly tier: 1 | 2 | 3;
  readonly label: string;
  readonly costGold: number;
  readonly requiredMaterials?: readonly MaterialRequirement[];
  readonly bonusDamage: number;
  readonly statusTicks: number;
  readonly qteDrainScale: number;
  readonly dotDamagePerPulse: number;
  readonly chainDamage: number;
  readonly chainRadiusUnits: number;
  readonly chainMaxTargets: number;
  readonly summary: string;
}

export interface HarpoonTipDefinition {
  readonly tip: Extract<HarpoonTipKind, "steel" | "shock" | "poison">;
  readonly name: string;
  readonly shortLabel: string;
  readonly accentHex: string;
  readonly description: string;
  readonly starterUnlocked: boolean;
  readonly tiers: readonly HarpoonTipTierSpec[];
}

const STARTER_WEAPON_WRAPPERS: readonly CraftableWeaponDefinition[] = Object.freeze(
  FIREARMS.map((base) => ({
    ...base,
    shortName: base.id === "coral_carbine" ? "Carbine" : "Dart Rifle",
    roleTag: "Standard",
    description:
      base.id === "coral_carbine"
        ? "Salvaged semi-auto reef carbine with crisp recoil and steady damage."
        : "Reliable starter underwater dart rifle issued to every harbor diver.",
    craftable: base.id === "coral_carbine",
    blueprintsRequired: 0,
    blueprintCostGold: 45,
    craftCostGold: base.id === "coral_carbine" ? 115 : 0,
    projectileKind: "dart" as const,
    bossDamageMultiplier: 1,
    nonLethalTranq: false,
    fireSfxKey: "sfx_firearm_shot",
    tiers: [
      {
        tier: 1 as const,
        label: base.name,
        upgradeCostGold: 0,
        upgradeBlueprints: 0,
        element: "kinetic" as const,
        damage: base.damage,
        statusKind: "none" as const,
        statusValue: 0,
        projectileSpeed: 32,
        projectileRadius: 0.26,
        projectileLifeTicks: 34,
        pierceLeft: 0,
        netRadius: 0,
        maxCatchesPerNet: 0,
        maxTargetWeightKg: 0,
        summary: `${base.damage} dmg · ${base.magCapacity} mag`,
      },
      {
        tier: 2 as const,
        label: `${base.name} II`,
        upgradeCostGold: 180,
        upgradeBlueprints: 0,
        requiredMaterials: [{ itemId: "copper_ore", quantity: 1 }],
        element: "kinetic" as const,
        damage: base.damage + base.tierBonusDamage,
        statusKind: "none" as const,
        statusValue: 0,
        projectileSpeed: 34,
        projectileRadius: 0.28,
        projectileLifeTicks: 36,
        pierceLeft: 0,
        netRadius: 0,
        maxCatchesPerNet: 0,
        maxTargetWeightKg: 0,
        summary: `${base.damage + base.tierBonusDamage} dmg · faster dart`,
      },
      {
        tier: 3 as const,
        label: `Volt ${base.name}`,
        upgradeCostGold: 360,
        upgradeBlueprints: 1,
        requiredMaterials: [
          { itemId: "iron_ore", quantity: 1 },
          { itemId: "silver_ore", quantity: 1 },
        ],
        element: "shock" as const,
        damage: base.damage + base.tierBonusDamage * 2,
        statusKind: "shock" as const,
        statusValue: 75,
        projectileSpeed: 36,
        projectileRadius: 0.28,
        projectileLifeTicks: 38,
        pierceLeft: 0,
        netRadius: 0,
        maxCatchesPerNet: 0,
        maxTargetWeightKg: 0,
        summary: `${base.damage + base.tierBonusDamage * 2} dmg · Shock stun`,
      },
    ],
  })),
);

export const WORKSHOP_WEAPONS: readonly CraftableWeaponDefinition[] = Object.freeze([
  {
    id: "tranq_rifle",
    name: "Tranq Rifle",
    shortName: "Tranq",
    roleTag: "3★ Capture",
    description: "Non-lethal sedative darts fill sleep gauge for guaranteed 3-star live capture.",
    spriteKey: "weapon_rifle_underwater",
    damage: 4,
    magCapacity: 5,
    startReserveAmmo: 10,
    cooldownTicks: 18,
    reloadTicks: 54,
    tierBonusDamage: 0,
    craftable: true,
    blueprintsRequired: 2,
    blueprintCostGold: 55,
    craftCostGold: 120,
    projectileKind: "tranq",
    bossDamageMultiplier: 1,
    nonLethalTranq: true,
    fireSfxKey: "sfx_tranq_shot",
    tiers: [
      {
        tier: 1 as const,
        label: "Hush Tranq Rifle",
        upgradeCostGold: 0,
        upgradeBlueprints: 0,
        element: "tranq",
        damage: 4,
        statusKind: "tranq",
        statusValue: 45,
        projectileSpeed: 33,
        projectileRadius: 0.28,
        projectileLifeTicks: 36,
        pierceLeft: 0,
        netRadius: 0,
        maxCatchesPerNet: 0,
        maxTargetWeightKg: 0,
        summary: "45 sleep/dart · 3★ live capture",
      },
      {
        tier: 2,
        label: "Deep-Sleep Rifle II",
        upgradeCostGold: 220,
        upgradeBlueprints: 1,
        requiredMaterials: [{ itemId: "copper_ore", quantity: 2 }],
        element: "tranq",
        damage: 4,
        statusKind: "tranq",
        statusValue: 70,
        projectileSpeed: 36,
        projectileRadius: 0.3,
        projectileLifeTicks: 40,
        pierceLeft: 0,
        netRadius: 0,
        maxCatchesPerNet: 0,
        maxTargetWeightKg: 0,
        summary: "70 sleep/dart · sleeps mid-tier fast",
      },
      {
        tier: 3,
        label: "Modified Hush III",
        upgradeCostGold: 420,
        upgradeBlueprints: 2,
        requiredMaterials: [
          { itemId: "silver_ore", quantity: 2 },
          { itemId: "amethyst_crystal", quantity: 1 },
        ],
        element: "tranq",
        damage: 6,
        statusKind: "tranq",
        statusValue: 105,
        projectileSpeed: 39,
        projectileRadius: 0.34,
        projectileLifeTicks: 44,
        pierceLeft: 0,
        netRadius: 0,
        maxCatchesPerNet: 0,
        maxTargetWeightKg: 0,
        summary: "105 sleep/dart · drops tuna in 1 shot",
      },
    ],
  },
  {
    id: "net_gun",
    name: "Net Gun",
    shortName: "Net Gun",
    roleTag: "Multi-Catch",
    description: "Fires an expanding woven mesh that bundles small schooling fish at 3 stars.",
    spriteKey: "weapon_net_launcher",
    damage: 0,
    magCapacity: 4,
    startReserveAmmo: 8,
    cooldownTicks: 24,
    reloadTicks: 60,
    tierBonusDamage: 0,
    craftable: true,
    blueprintsRequired: 2,
    blueprintCostGold: 60,
    craftCostGold: 140,
    projectileKind: "net",
    bossDamageMultiplier: 1,
    nonLethalTranq: false,
    fireSfxKey: "sfx_net_shot",
    tiers: [
      {
        tier: 1 as const,
        label: "Small Net Gun",
        upgradeCostGold: 0,
        upgradeBlueprints: 0,
        element: "net",
        damage: 0,
        statusKind: "net",
        statusValue: 3,
        projectileSpeed: 21,
        projectileRadius: 0.55,
        projectileLifeTicks: 26,
        pierceLeft: 0,
        netRadius: 2.5,
        maxCatchesPerNet: 3,
        maxTargetWeightKg: 2.4,
        summary: "Catch up to 3 fish (<=2.4 kg) · 2.5m net",
      },
      {
        tier: 2,
        label: "Wide Net Gun II",
        upgradeCostGold: 240,
        upgradeBlueprints: 1,
        requiredMaterials: [
          { itemId: "copper_ore", quantity: 1 },
          { itemId: "iron_ore", quantity: 1 },
        ],
        element: "net",
        damage: 0,
        statusKind: "net",
        statusValue: 4,
        projectileSpeed: 23,
        projectileRadius: 0.65,
        projectileLifeTicks: 28,
        pierceLeft: 0,
        netRadius: 3.1,
        maxCatchesPerNet: 4,
        maxTargetWeightKg: 3.8,
        summary: "Catch up to 4 fish (<=3.8 kg) · 3.1m net",
      },
      {
        tier: 3,
        label: "Steel-Weave Net III",
        upgradeCostGold: 450,
        upgradeBlueprints: 2,
        requiredMaterials: [
          { itemId: "silver_ore", quantity: 2 },
          { itemId: "sunken_hull_salvage", quantity: 1 },
        ],
        element: "net",
        damage: 0,
        statusKind: "net",
        statusValue: 5,
        projectileSpeed: 25,
        projectileRadius: 0.72,
        projectileLifeTicks: 30,
        pierceLeft: 0,
        netRadius: 3.7,
        maxCatchesPerNet: 5,
        maxTargetWeightKg: 5.5,
        summary: "Catch up to 5 fish (<=5.5 kg) · 3.7m net",
      },
    ],
  },
  {
    id: "sniper_rifle",
    name: "Sniper Rifle",
    shortName: "Sniper",
    roleTag: "Precision Rifle",
    description: "Long-range armor-piercing rounds dealing 1.20× bonus damage to apex & boss fauna.",
    spriteKey: "weapon_rifle_underwater",
    damage: 48,
    magCapacity: 3,
    startReserveAmmo: 9,
    cooldownTicks: 32,
    reloadTicks: 68,
    tierBonusDamage: 18,
    craftable: true,
    blueprintsRequired: 3,
    blueprintCostGold: 75,
    craftCostGold: 210,
    projectileKind: "bullet",
    bossDamageMultiplier: SNIPER_BOSS_DAMAGE_MULTIPLIER,
    nonLethalTranq: false,
    fireSfxKey: "sfx_sniper_shot",
    tiers: [
      {
        tier: 1 as const,
        label: "Reef Longshot",
        upgradeCostGold: 0,
        upgradeBlueprints: 0,
        element: "kinetic",
        damage: 48,
        statusKind: "none",
        statusValue: 0,
        projectileSpeed: 48,
        projectileRadius: 0.24,
        projectileLifeTicks: 46,
        pierceLeft: 1,
        netRadius: 0,
        maxCatchesPerNet: 0,
        maxTargetWeightKg: 0,
        summary: "48 dmg (58 vs boss) · pierce 1",
      },
      {
        tier: 2,
        label: "Shock-Core Sniper II",
        upgradeCostGold: 300,
        upgradeBlueprints: 1,
        requiredMaterials: [
          { itemId: "iron_ore", quantity: 2 },
          { itemId: "silver_ore", quantity: 1 },
        ],
        element: "shock",
        damage: 66,
        statusKind: "shock",
        statusValue: 95,
        projectileSpeed: 52,
        projectileRadius: 0.26,
        projectileLifeTicks: 48,
        pierceLeft: 1,
        netRadius: 0,
        maxCatchesPerNet: 0,
        maxTargetWeightKg: 0,
        summary: "66 dmg (79 vs boss) · Shock slow",
      },
      {
        tier: 3,
        label: "Thermal-Core Sniper III",
        upgradeCostGold: 540,
        upgradeBlueprints: 2,
        requiredMaterials: [
          { itemId: "amethyst_crystal", quantity: 1 },
          { itemId: "titanium_ore", quantity: 1 },
        ],
        element: "flame",
        damage: 84,
        statusKind: "flame",
        statusValue: 150,
        projectileSpeed: 56,
        projectileRadius: 0.28,
        projectileLifeTicks: 52,
        pierceLeft: 2,
        netRadius: 0,
        maxCatchesPerNet: 0,
        maxTargetWeightKg: 0,
        summary: "84 dmg (101 vs boss) · Burn DoT · pierce 2",
      },
    ],
  },
]);

export const ALL_WEAPONS: readonly CraftableWeaponDefinition[] = Object.freeze([
  ...STARTER_WEAPON_WRAPPERS,
  ...WORKSHOP_WEAPONS,
]);

const WEAPON_BY_ID: ReadonlyMap<string, CraftableWeaponDefinition> = new Map(
  ALL_WEAPONS.map((w) => [w.id, w]),
);

export const HARPOON_TIP_DEFS: readonly HarpoonTipDefinition[] = Object.freeze([
  {
    tip: "steel",
    name: "Tempered Steel Tip",
    shortLabel: "Steel",
    accentHex: "#cbd5e1",
    description: "Balanced standard barb with reliable line integrity.",
    starterUnlocked: true,
    tiers: [
      {
        tier: 1 as const,
        label: "Steel Tip",
        costGold: 0,
        bonusDamage: 0,
        statusTicks: 0,
        qteDrainScale: 1,
        dotDamagePerPulse: 0,
        chainDamage: 0,
        chainRadiusUnits: 0,
        chainMaxTargets: 0,
        summary: "Standard harpoon damage",
      },
    ],
  },
  {
    tip: "shock",
    name: "Lightning Harpoon Tip",
    shortLabel: "Lightning",
    accentHex: "#38bdf8",
    description: "Jolts hooked fish to slow reel drain and arcs shock damage to nearby fauna.",
    starterUnlocked: false,
    tiers: [
      {
        tier: 1 as const,
        label: "Volt Tip I",
        costGold: 110,
        bonusDamage: 6,
        statusTicks: 80,
        qteDrainScale: 0.62,
        dotDamagePerPulse: 0,
        chainDamage: 8,
        chainRadiusUnits: 4.2,
        chainMaxTargets: 2,
        summary: "+6 dmg · −38% reel drain · arcs 8 dmg",
      },
      {
        tier: 2,
        label: "Arc Tip II",
        costGold: 260,
        requiredMaterials: [
          { itemId: "copper_ore", quantity: 1 },
          { itemId: "iron_ore", quantity: 1 },
        ],
        bonusDamage: 12,
        statusTicks: 110,
        qteDrainScale: 0.52,
        dotDamagePerPulse: 0,
        chainDamage: 13,
        chainRadiusUnits: 4.8,
        chainMaxTargets: 2,
        summary: "+12 dmg · −48% reel drain · arcs 13 dmg",
      },
      {
        tier: 3,
        label: "Storm Tip III",
        costGold: 420,
        requiredMaterials: [
          { itemId: "silver_ore", quantity: 1 },
          { itemId: "amethyst_crystal", quantity: 1 },
        ],
        bonusDamage: 19,
        statusTicks: 140,
        qteDrainScale: 0.44,
        dotDamagePerPulse: 0,
        chainDamage: 18,
        chainRadiusUnits: 5.5,
        chainMaxTargets: 3,
        summary: "+19 dmg · −56% reel drain · arcs 18 dmg",
      },
    ],
  },
  {
    tip: "poison",
    name: "Poison Harpoon Tip",
    shortLabel: "Poison",
    accentHex: "#a3e635",
    description: "Coats the lance in reef venom, dealing steady damage over time while wearing prey down.",
    starterUnlocked: false,
    tiers: [
      {
        tier: 1 as const,
        label: "Toxic Barb I",
        costGold: 95,
        bonusDamage: 5,
        statusTicks: 150,
        qteDrainScale: 0.84,
        dotDamagePerPulse: 4,
        chainDamage: 0,
        chainRadiusUnits: 0,
        chainMaxTargets: 0,
        summary: "+5 dmg · 4 venom dmg / 0.5s (3s)",
      },
      {
        tier: 2,
        label: "Venom Spine II",
        costGold: 240,
        requiredMaterials: [
          { itemId: "copper_ore", quantity: 1 },
          { itemId: "iron_ore", quantity: 1 },
        ],
        bonusDamage: 10,
        statusTicks: 200,
        qteDrainScale: 0.76,
        dotDamagePerPulse: 7,
        chainDamage: 0,
        chainRadiusUnits: 0,
        chainMaxTargets: 0,
        summary: "+10 dmg · 7 venom dmg / 0.5s (4s)",
      },
      {
        tier: 3,
        label: "Abyssal Toxin III",
        costGold: 390,
        requiredMaterials: [
          { itemId: "silver_ore", quantity: 1 },
          { itemId: "amethyst_crystal", quantity: 1 },
        ],
        bonusDamage: 16,
        statusTicks: 250,
        qteDrainScale: 0.68,
        dotDamagePerPulse: 10,
        chainDamage: 0,
        chainRadiusUnits: 0,
        chainMaxTargets: 0,
        summary: "+16 dmg · 10 venom dmg / 0.5s (5s)",
      },
    ],
  },
]);

export function weaponTierKey(weaponId: string): string {
  return `tier:${weaponId}`;
}

export function harpoonTipKey(tip: HarpoonTipKind): string {
  return `tip:${tip}`;
}

export function encodeHarpoonTip(tip: HarpoonTipKind): number {
  return TIP_KIND_TO_CODE[tip] ?? 0;
}

export function decodeHarpoonTip(code: number | undefined): HarpoonTipKind {
  if (typeof code !== "number") return "steel";
  return TIP_CODE_TO_KIND[Math.floor(code)] ?? "steel";
}

export function getWeaponById(id: string): CraftableWeaponDefinition | undefined {
  return WEAPON_BY_ID.get(id);
}

/** Unified lookup covering starter firearms and Boat Workshop crafted weapons. */
export function getFirearmById(id: string): CraftableWeaponDefinition {
  return WEAPON_BY_ID.get(id) ?? ALL_WEAPONS[0]!;
}

export function getWeaponTierSpec(weaponId: string, tier: number): WeaponTierSpec {
  const def = getFirearmById(weaponId);
  const clamped = Math.max(1, Math.min(def.tiers.length, Math.floor(tier)));
  return def.tiers[clamped - 1] ?? def.tiers[0]!;
}

export function getBlueprintCount(gear: GearLevels, weaponId: string): number {
  return Math.max(0, Math.floor(gear.weaponBlueprints[weaponId] ?? 0));
}

export function getOwnedWeaponTier(gear: GearLevels, weaponId: string): number {
  const owned = weaponId === "reef_dart_rifle" || gear.ownedFirearmIds.includes(weaponId);
  if (!owned) return 0;
  const raw = gear.weaponBlueprints[weaponTierKey(weaponId)];
  if (typeof raw !== "number" || raw < 1) return 1;
  return Math.min(MAX_WEAPON_TIER, Math.floor(raw));
}

export function getNextWeaponTierSpec(gear: GearLevels, weaponId: string): WeaponTierSpec | null {
  const def = getWeaponById(weaponId);
  if (!def) return null;
  const cur = getOwnedWeaponTier(gear, weaponId);
  if (cur <= 0 || cur >= def.tiers.length) return null;
  return def.tiers[cur] ?? null;
}

export function getHarpoonTipDef(tip: HarpoonTipKind): HarpoonTipDefinition {
  return HARPOON_TIP_DEFS.find((d) => d.tip === tip) ?? HARPOON_TIP_DEFS[0]!;
}

export function getHarpoonTipLevel(gear: GearLevels, tip: HarpoonTipKind): number {
  if (tip === "steel") return 1;
  const raw = gear.weaponBlueprints[harpoonTipKey(tip)];
  if (typeof raw !== "number" || raw <= 0) return 0;
  return Math.min(MAX_HARPOON_TIP_TIER, Math.floor(raw));
}

export function getHarpoonTipTierSpec(tip: HarpoonTipKind, level: number): HarpoonTipTierSpec {
  const def = getHarpoonTipDef(tip);
  const clamped = Math.max(1, Math.min(def.tiers.length, Math.floor(level)));
  return def.tiers[clamped - 1] ?? def.tiers[0]!;
}

export function getNextHarpoonTipTierSpec(gear: GearLevels, tip: HarpoonTipKind): HarpoonTipTierSpec | null {
  const def = getHarpoonTipDef(tip);
  if (def.starterUnlocked) return null;
  const cur = getHarpoonTipLevel(gear, tip);
  if (cur >= def.tiers.length) return null;
  return def.tiers[cur] ?? null;
}

export function getEquippedHarpoonTip(gear: GearLevels): HarpoonTipKind {
  const decoded = decodeHarpoonTip(gear.weaponBlueprints[EQUIPPED_TIP_KEY]);
  if (decoded === "steel") return "steel";
  return getHarpoonTipLevel(gear, decoded) > 0 ? decoded : "steel";
}

/** Deterministic Boat Workshop command encodings carried inside frozen `equip_firearm.weaponId`. */
export const WORKSHOP_CMD = Object.freeze({
  buyBlueprint: (weaponId: string) => `buy_bp:${weaponId}`,
  craftWeapon: (weaponId: string) => `craft:${weaponId}`,
  upgradeWeapon: (weaponId: string) => `upgrade:${weaponId}`,
  craftTip: (tip: Extract<HarpoonTipKind, "shock" | "poison">) => `craft_tip:${tip}`,
  equipTip: (tip: Extract<HarpoonTipKind, "steel" | "shock" | "poison">) => `equip_tip:${tip}`,
  sellPantryFish: (speciesId: string, quantity = 1) =>
    `sell_pantry_fish:${speciesId}:${Math.max(1, Math.floor(quantity))}`,
  forgeCharm: (charmId: string) => `forge_charm:${charmId}`,
  toggleCharm: (charmId: string) => `toggle_charm:${charmId}`,
});

export const POISON_DOT_INTERVAL_TICKS = 25 as const;
export const BURN_DOT_INTERVAL_TICKS = 20 as const;
export const FLAME_BURN_DAMAGE_PER_PULSE = 5 as const;

export type DiveGadgetId = "dive_scooter" | "uv_flare" | "sonar_ping" | "o2_booster";

export interface DiveGadgetDefinition {
  readonly id: DiveGadgetId;
  readonly name: string;
  readonly shortName: string;
  readonly description: string;
  readonly defaultCharges: number;
  readonly cooldownTicks: number;
  readonly activeDurationTicks: number;
  readonly accentHex: string;
}

export const O2_BOOSTER_REFILL_AMOUNT = 45 as const;
export const UV_FLARE_STUN_RADIUS = 14.5 as const;
export const UV_FLARE_STUN_TICKS = 150 as const;
export const UV_FLARE_INK_CLEAR_RADIUS = 28 as const;

export const DIVE_GADGETS: readonly DiveGadgetDefinition[] = Object.freeze([
  {
    id: "dive_scooter",
    name: "Sea Scooter",
    shortName: "Scooter",
    description: "Dive-only propulsion pack: hold Dash for +58% speed at half O2 burn.",
    defaultCharges: 450,
    cooldownTicks: 0,
    activeDurationTicks: 0,
    accentHex: "#22d3ee",
  },
  {
    id: "uv_flare",
    name: "UV Flash-Flare",
    shortName: "UV Flare",
    description: "Stuns nearby ambush/ink predators (14.5m) & clears Giant Squid ink clouds.",
    defaultCharges: 2,
    cooldownTicks: 40,
    activeDurationTicks: 35,
    accentHex: "#c084fc",
  },
  {
    id: "sonar_ping",
    name: "Sonar Ping",
    shortName: "Sonar",
    description: "Highlights rare 3★ fish and ore veins through Depths darkness for 8s.",
    defaultCharges: 2,
    cooldownTicks: 50,
    activeDurationTicks: 400,
    accentHex: "#38bdf8",
  },
  {
    id: "o2_booster",
    name: "Portable O2 Booster",
    shortName: "O2 Boost",
    description: "Emergency pocket canister restoring +45 O2 on demand.",
    defaultCharges: 2,
    cooldownTicks: 25,
    activeDurationTicks: 20,
    accentHex: "#4ade80",
  },
]);

const DIVE_GADGET_BY_ID: ReadonlyMap<string, DiveGadgetDefinition> = new Map(
  DIVE_GADGETS.map((g) => [g.id, g]),
);

export function getDiveGadgetById(id: string): DiveGadgetDefinition | undefined {
  return DIVE_GADGET_BY_ID.get(id);
}

export function isDiveGadgetId(id: string): id is DiveGadgetId {
  return DIVE_GADGET_BY_ID.has(id);
}
