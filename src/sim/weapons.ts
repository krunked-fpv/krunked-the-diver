/**
 * Pure deterministic weapon combat helpers for Boat Workshop firearms and
 * elemental harpoon tips (Tranq Rifle 3-star capture, Net Gun multi-catch,
 * Sniper Rifle boss-killer piercing, and Lightning / Poison harpoon tips).
 *
 * ZERO DOM, ZERO browser/Node globals, ZERO Math.random().
 */
import {
  SIM_TICK_HZ,
  type CatchQualityStar,
  type DiveCreature,
  type DiveProjectile,
  type DiveState,
  type GearLevels,
  type HarpoonTipKind,
  type SimEvent,
} from "../contracts/index.js";
import {
  BURN_DOT_INTERVAL_TICKS,
  FLAME_BURN_DAMAGE_PER_PULSE,
  POISON_DOT_INTERVAL_TICKS,
  SNIPER_BOSS_DAMAGE_MULTIPLIER,
  getEquippedHarpoonTip,
  getFirearmById,
  getHarpoonTipLevel,
  getHarpoonTipTierSpec,
  getOwnedWeaponTier,
  getSpeciesById,
  getWeaponTierSpec,
} from "../data/index.js";
import { computeBossDamage } from "./boss.js";
import { quantize } from "./prng.js";

export const SLEEP_DURATION_TICKS = SIM_TICK_HZ * 8;
export const NETTED_DURATION_TICKS = SIM_TICK_HZ * 9;
const SNIPER_BOSS_MULTIPLIER = SNIPER_BOSS_DAMAGE_MULTIPLIER;

export interface MutableCreature {
  id: number;
  speciesId: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  radius: number;
  hp: number;
  maxHp: number;
  behavior: DiveCreature["behavior"];
  aiState: DiveCreature["aiState"];
  stateTicks: number;
  aggroTargetActive: boolean;
  sleepGauge: number;
  sleepMaxGauge: number;
  stunTicks: number;
  shockTicks: number;
  poisonTicks: number;
  burnTicks: number;
  carvesRemaining: number;
  potentialStar: CatchQualityStar;
  patrolOriginX: number;
  patrolOriginY: number;
  weightKg: number;
}

export interface MutableProjectile {
  id: number;
  owner: "diver" | "creature";
  kind: DiveProjectile["kind"];
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  damage: number;
  remainingTicks: number;
  pierceLeft: number;
  statusKind: DiveProjectile["statusKind"];
  statusValue: number;
}

/** Apply Boat Workshop equipped harpoon tip and firearm upgrade tier when entering a dive. */
export function applyWorkshopLoadoutToDive(dive: DiveState, gear: GearLevels): DiveState {
  const equippedTip = getEquippedHarpoonTip(gear);
  const primary = dive.primaryFirearm
    ? {
        ...dive.primaryFirearm,
        tier: Math.max(dive.primaryFirearm.tier, getOwnedWeaponTier(gear, dive.primaryFirearm.weaponId) || 1),
      }
    : null;
  if (equippedTip === dive.harpoon.tip && primary?.tier === dive.primaryFirearm?.tier) {
    return dive;
  }
  return {
    ...dive,
    harpoon: { ...dive.harpoon, tip: equippedTip },
    primaryFirearm: primary,
  };
}

export function getHarpoonTipBonusDamage(tip: HarpoonTipKind, gear: GearLevels): number {
  if (tip === "flame") return 9;
  if (tip !== "shock" && tip !== "poison") return 0;
  const level = Math.max(1, getHarpoonTipLevel(gear, tip));
  return getHarpoonTipTierSpec(tip, level).bonusDamage;
}

export function getHarpoonQteDrainScale(
  tip: HarpoonTipKind,
  shockTicks: number,
  poisonTicks: number,
  burnTicks: number,
  gear: GearLevels,
): number {
  if (tip === "tranq") return 0.55;
  if (shockTicks > 0) {
    const level = Math.max(1, getHarpoonTipLevel(gear, "shock"));
    return getHarpoonTipTierSpec("shock", level).qteDrainScale;
  }
  if (poisonTicks > 0) {
    const level = Math.max(1, getHarpoonTipLevel(gear, "poison"));
    return getHarpoonTipTierSpec("poison", level).qteDrainScale;
  }
  if (burnTicks > 0) {
    return 0.85;
  }
  return 1;
}

export function applyHarpoonTipOnHit(
  tip: HarpoonTipKind,
  gear: GearLevels,
  target: MutableCreature,
  creatures: readonly MutableCreature[],
  nextTick: number,
  events: SimEvent[],
  onDefeat: (c: MutableCreature, starCap: CatchQualityStar) => void,
): void {
  if (tip === "shock") {
    const level = Math.max(1, getHarpoonTipLevel(gear, "shock"));
    const spec = getHarpoonTipTierSpec("shock", level);
    target.shockTicks = Math.max(target.shockTicks, spec.statusTicks);

    // Chain lightning arc onto nearby active creatures deterministically (including dive-found Tier-1 Shock tip when tipLevel === 0)
    if (spec.chainDamage > 0 && spec.chainMaxTargets > 0) {
      const candidates: Array<{ creature: MutableCreature; dist: number }> = [];
      for (let i = 0; i < creatures.length; i++) {
        const other = creatures[i]!;
        if (other.id === target.id) continue;
        if (
          other.aiState === "dead" ||
          other.aiState === "carvable" ||
          other.aiState === "sleeping" ||
          other.aiState === "netted"
        ) {
          continue;
        }
        const dist = Math.hypot(other.x - target.x, other.y - target.y);
        if (dist <= spec.chainRadiusUnits + other.radius) {
          candidates.push({ creature: other, dist });
        }
      }
      candidates.sort((a, b) => a.dist - b.dist || a.creature.id - b.creature.id);
      const count = Math.min(spec.chainMaxTargets, candidates.length);
      for (let i = 0; i < count; i++) {
        const arcTarget = candidates[i]!.creature;
        if (arcTarget.behavior === "boss") {
          // Indirect chain lightning respects boss frontal armor (never bypasses Mantis Shrimp's raised carapace)
          const bossArc = computeBossDamage(arcTarget, target.x, target.y, spec.chainDamage, {
            isHarpoon: true,
            isShockTip: false,
          });
          arcTarget.aggroTargetActive = true;
          if (bossArc.deflected || bossArc.damage <= 0) {
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.65 });
            continue;
          }
          arcTarget.hp = Math.max(0, arcTarget.hp - bossArc.damage);
          arcTarget.shockTicks = Math.max(arcTarget.shockTicks, Math.round(spec.statusTicks * 0.65));
          if (arcTarget.hp <= 0) {
            onDefeat(arcTarget, 3);
          }
          continue;
        }
        arcTarget.hp = Math.max(0, arcTarget.hp - spec.chainDamage);
        arcTarget.shockTicks = Math.max(arcTarget.shockTicks, Math.round(spec.statusTicks * 0.65));
        if (arcTarget.hp <= 0) {
          onDefeat(arcTarget, 2);
        }
      }
      if (count > 0) {
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_lightning_arc", gain: 0.85 });
      }
    }
  } else if (tip === "poison") {
    const level = Math.max(1, getHarpoonTipLevel(gear, "poison"));
    const spec = getHarpoonTipTierSpec("poison", level);
    target.poisonTicks = Math.max(target.poisonTicks ?? 0, spec.statusTicks);
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_poison_tick", gain: 0.72 });
  } else if (tip === "flame") {
    target.burnTicks = Math.max(target.burnTicks ?? 0, 150);
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_dash_burst", gain: 0.65 });
  } else if (tip === "tranq" && target.behavior !== "boss") {
    target.sleepGauge = Math.min(target.sleepMaxGauge, target.sleepGauge + 55);
    if (target.sleepGauge >= target.sleepMaxGauge) {
      target.aiState = "sleeping";
      target.stateTicks = SLEEP_DURATION_TICKS;
      target.vx = 0;
      target.vy = 0;
      target.aggroTargetActive = false;
      target.potentialStar = 3;
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_sleep_proc", gain: 0.9 });
    }
  }
}

export function stepCreatureVenomDot(
  c: MutableCreature,
  gear: GearLevels,
  nextTick: number,
  events: SimEvent[],
  onDefeat: (c: MutableCreature, starCap: CatchQualityStar) => void,
): boolean {
  if (
    c.aiState === "dead" ||
    c.aiState === "carvable" ||
    c.aiState === "sleeping" ||
    c.aiState === "netted"
  ) {
    return false;
  }

  const poisonTicks = c.poisonTicks ?? 0;
  if (poisonTicks > 0 && poisonTicks % POISON_DOT_INTERVAL_TICKS === 0) {
    const level = Math.max(1, getHarpoonTipLevel(gear, "poison"));
    const dot = Math.max(4, getHarpoonTipTierSpec("poison", level).dotDamagePerPulse);
    c.hp = Math.max(0, c.hp - dot);
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_poison_tick", gain: 0.45 });
    if (c.hp <= 0 && c.aiState !== "hooked") {
      onDefeat(c, c.behavior === "boss" ? 3 : 2);
      return true;
    }
  }

  const burnTicks = c.burnTicks ?? 0;
  if (burnTicks > 0 && burnTicks % BURN_DOT_INTERVAL_TICKS === 0) {
    c.hp = Math.max(0, c.hp - FLAME_BURN_DAMAGE_PER_PULSE);
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_dash_burst", gain: 0.35 });
    if (c.hp <= 0 && c.aiState !== "hooked") {
      onDefeat(c, c.behavior === "boss" ? 3 : 2);
      return true;
    }
  }

  return false;
}

export function createFirearmProjectile(
  id: number,
  weaponId: string,
  tier: number,
  originX: number,
  originY: number,
  dirX: number,
  dirY: number,
): { projectile: MutableProjectile; fireSfxKey: string; alertMultiplier: number } {
  const def = getFirearmById(weaponId);
  const spec = getWeaponTierSpec(weaponId, tier);
  const statusValue = spec.statusKind === "net" ? spec.tier : spec.statusValue;
  const projectile: MutableProjectile = {
    id,
    owner: "diver",
    kind: def.projectileKind,
    x: quantize(originX + dirX * 0.9),
    y: quantize(originY + dirY * 0.9),
    vx: quantize(dirX * spec.projectileSpeed),
    vy: quantize(dirY * spec.projectileSpeed),
    radius: spec.projectileRadius,
    damage: spec.damage,
    remainingTicks: spec.projectileLifeTicks,
    pierceLeft: spec.pierceLeft,
    statusKind: spec.statusKind,
    statusValue,
  };
  const alertMultiplier = def.nonLethalTranq ? 0.45 : def.projectileKind === "net" ? 0.7 : 1.4;
  return { projectile, fireSfxKey: def.fireSfxKey, alertMultiplier };
}

/** Deploy a Net Gun mesh burst capturing up to `maxCatchesPerNet` eligible schooling fish at 3★. */
export function triggerNetBurst(
  p: MutableProjectile,
  creatures: readonly MutableCreature[],
  nextTick: number,
  events: SimEvent[],
): number {
  const tierSpec = getWeaponTierSpec("net_gun", Math.max(1, Math.round(p.statusValue || 1)));
  const eligible: Array<{ creature: MutableCreature; dist: number }> = [];
  for (let i = 0; i < creatures.length; i++) {
    const c = creatures[i]!;
    if (c.aiState === "dead" || c.aiState === "carvable" || c.aiState === "netted" || c.aiState === "hooked") {
      continue;
    }
    const spec = getSpeciesById(c.speciesId);
    if (spec?.isApexPredator || c.behavior === "boss") continue;
    if (c.weightKg > tierSpec.maxTargetWeightKg) continue;
    const dist = Math.hypot(p.x - c.x, p.y - c.y);
    if (dist <= tierSpec.netRadius + c.radius) {
      eligible.push({ creature: c, dist });
    }
  }
  eligible.sort((a, b) => a.dist - b.dist || a.creature.id - b.creature.id);
  const count = Math.min(tierSpec.maxCatchesPerNet, eligible.length);
  for (let i = 0; i < count; i++) {
    const target = eligible[i]!.creature;
    target.aiState = "netted";
    target.stateTicks = NETTED_DURATION_TICKS;
    target.vx = 0;
    target.vy = 0;
    target.aggroTargetActive = false;
    target.potentialStar = 3;
  }
  if (count > 0) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_catch_confirm", gain: 0.8 });
  }
  return count;
}

export interface ProjectileHitOutcome {
  readonly consumed: boolean;
  readonly hitstop: number;
}

export function resolveSpecialProjectileHit(
  p: MutableProjectile,
  c: MutableCreature,
  creatures: readonly MutableCreature[],
  fleeDurationTicks: number,
  nextTick: number,
  events: SimEvent[],
  onDefeat: (c: MutableCreature, starCap: CatchQualityStar) => void,
): ProjectileHitOutcome | null {
  if (p.statusKind === "tranq") {
    // Non-lethal sedative hit: never drops HP below 1 and preserves / grants 3-star quality on sleep
    c.hp = Math.max(1, c.hp - p.damage);
    c.sleepGauge = Math.min(c.sleepMaxGauge, c.sleepGauge + Math.max(1, p.statusValue));
    if (c.sleepGauge >= c.sleepMaxGauge) {
      c.aiState = "sleeping";
      c.stateTicks = SLEEP_DURATION_TICKS;
      c.vx = 0;
      c.vy = 0;
      c.aggroTargetActive = false;
      c.potentialStar = 3;
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_sleep_proc", gain: 0.9 });
    } else {
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_hit", gain: 0.45 });
    }
    return { consumed: true, hitstop: 0 };
  }

  if (p.statusKind === "net") {
    const caught = triggerNetBurst(p, creatures, nextTick, events);
    if (caught === 0) {
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.6 });
    }
    return { consumed: true, hitstop: caught > 0 ? 2 : 0 };
  }

  if (p.kind === "bullet" || p.statusKind === "shock" || p.statusKind === "flame" || p.statusKind === "poison") {
    const spec = getSpeciesById(c.speciesId);
    const isBossOrApex = c.behavior === "boss" || Boolean(spec?.isApexPredator);
    const mult = p.kind === "bullet" && isBossOrApex ? SNIPER_BOSS_MULTIPLIER : 1;
    const damage = Math.round(p.damage * mult);
    c.hp = Math.max(0, c.hp - damage);
    if (c.potentialStar > 1) c.potentialStar = 1;
    if (p.statusKind === "shock") {
      c.shockTicks = Math.max(c.shockTicks, Math.round(p.statusValue));
    } else if (p.statusKind === "flame") {
      c.burnTicks = Math.max(c.burnTicks ?? 0, Math.round(p.statusValue));
    } else if (p.statusKind === "poison") {
      c.poisonTicks = Math.max(c.poisonTicks ?? 0, Math.round(p.statusValue));
    }
    if (c.behavior === "aggressive_pursuit" || c.behavior === "territorial" || c.behavior === "ambush" || c.behavior === "boss") {
      c.aggroTargetActive = true;
    } else if (c.aiState !== "sleeping" && c.aiState !== "netted") {
      c.aiState = "flee";
      c.stateTicks = fleeDurationTicks;
    }
    if (c.hp <= 0) {
      onDefeat(c, 1);
    } else {
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_hit", gain: 0.8 });
    }
    if (p.pierceLeft > 0) {
      p.pierceLeft -= 1;
      const speed = Math.hypot(p.vx, p.vy);
      if (speed > 0.001) {
        const advance = c.radius * 2 + p.radius + 0.15;
        p.x += (p.vx / speed) * advance;
        p.y += (p.vy / speed) * advance;
      }
      return { consumed: false, hitstop: 3 };
    }
    return { consumed: true, hitstop: p.kind === "bullet" ? 3 : 2 };
  }

  return null;
}

/** Collect any non-apex sleeping (Tranq) or netted (Net Gun) creatures near the diver at guaranteed 3-star rank. */
export function collectSubduedCreaturesNearDiver(
  diverX: number,
  diverY: number,
  collectRadius: number,
  creatures: readonly MutableCreature[],
  onCapture: (c: MutableCreature, starRank: CatchQualityStar) => void,
): number {
  let collected = 0;
  for (let i = 0; i < creatures.length; i++) {
    const c = creatures[i]!;
    if (c.aiState !== "sleeping" && c.aiState !== "netted") continue;
    const spec = getSpeciesById(c.speciesId);
    if (spec?.isApexPredator || c.behavior === "boss") continue;
    if (Math.hypot(diverX - c.x, diverY - c.y) <= collectRadius + c.radius) {
      onCapture(c, 3);
      collected += 1;
    }
  }
  return collected;
}
