/**
 * Pure deterministic 50 Hz Blue Hole Shallows dive simulation.
 *
 * Covers: underwater drag/inertia swim physics, dash boost (O2 burn),
 * oxygen depletion + depth pressure tiers, refill clams, surface & escape-pod
 * extraction, carry-weight overburden tiers, harpoon aim/charge/tether/QTE
 * capture minigame (1–3 star quality), melee knife + carving, starter rifle +
 * ammo/weapon crates, 10 Shallows fish species, and the Crimson Saw Shark AI.
 */
import {
  SIM_FIXED_DT,
  type CatchQualityStar,
  type DiveCreature,
  type DiveEscapePod,
  type DiveExitReason,
  type DiveLootItem,
  type DiveOxygenNode,
  type DivePickup,
  type DiveProjectile,
  type DiveState,
  type DiverActionState,
  type EquippedFirearmState,
  type HarpoonState,
  type HarpoonStruggleQte,
  type HarpoonTipKind,
  type InputFrame,
  type OverweightTier,
  type OxygenWarningLevel,
  type SimEvent,
  type SimState,
  type WeaponSlot,
} from "../contracts/index.js";
import {
  FANG_GRIP_CHARGE_SPEED_MULT,
  FANG_GRIP_INTERACT_RANGE_MULT,
  INK_WEAVE_AGGRO_MULTIPLIER,
  INK_WEAVE_INK_SLOW_RETAIN,
  O2_BOOSTER_REFILL_AMOUNT,
  ORE_SALVAGE_CATALOG,
  PRISM_CARAPACE_COOLDOWN_TICKS,
  SNIPER_BOSS_DAMAGE_MULTIPLIER,
  TUNING,
  UV_FLARE_INK_CLEAR_RADIUS,
  UV_FLARE_STUN_RADIUS,
  UV_FLARE_STUN_TICKS,
  deriveDiveStats,
  evaluateDepthPressure,
  getDepthZoneIdForMeters,
  getDiveGadgetById,
  getFirearmById,
  getSpeciesById,
  hasEquippedCharm,
  isDiveGadgetId,
  type DiveGadgetId,
} from "../data/index.js";
import {
  MANTIS_PULLEY,
  MANTIS_SEABED_POD_POS,
  computeBossDamage,
  getBossDefinition,
  stepBossCreature,
  triggerMantisPulley,
  type MutableBossProjectile,
} from "./boss.js";
import { isGoldLootItem, settleDiveExtraction } from "./meta.js";
import { DeterministicRng, clamp, quantize } from "./prng.js";
import {
  applyHarpoonTipOnHit,
  collectSubduedCreaturesNearDiver,
  createFirearmProjectile,
  getHarpoonQteDrainScale,
  getHarpoonTipBonusDamage,
  resolveSpecialProjectileHit,
  stepCreatureVenomDot,
  triggerNetBurst,
  type MutableCreature,
} from "./weapons.js";
import {
  getBlueHoleHazards,
  getBlueHoleObstacles,
  getObstacleBuckets,
  isThermalVentErupting,
  pointHitsObstacle,
  resolveCircleObstacles,
} from "./worldGen.js";

const SLOT_ORDER: readonly WeaponSlot[] = ["harpoon", "firearm", "knife"];
const VALID_HARPOON_TIPS: ReadonlySet<string> = new Set<HarpoonTipKind>([
  "steel",
  "shock",
  "flame",
  "poison",
  "tranq",
]);

function computeWarningLevel(oxygen: number, maxOxygen: number): OxygenWarningLevel {
  if (maxOxygen <= 0) return "urgent";
  const ratio = oxygen / maxOxygen;
  if (ratio <= TUNING.oxygen.urgentWarningRatio) return "urgent";
  if (ratio <= TUNING.oxygen.lowWarningRatio) return "low";
  return "none";
}

function computeOverweightTier(
  weightKg: number,
  cargoCapacityKg: number,
  overweightLimitKg: number,
): OverweightTier {
  if (weightKg > overweightLimitKg) return 2;
  if (weightKg > cargoCapacityKg) return 1;
  return 0;
}

/**
 * Progressive swim-speed multiplier once carried cargo exceeds cargoCapacityKg.
 * Smoothly tapers across Tier 1 (0.86 -> 0.56) and Tier 2 (0.48 -> 0.36 floor)
 * so heavy hauls feel tense without ever soft-locking upward ascent.
 */
export function computeOverweightSpeedMultiplier(
  weightKg: number,
  cargoCapacityKg: number,
  overweightLimitKg: number,
): number {
  if (weightKg <= cargoCapacityKg) return 1;
  const span = Math.max(1, overweightLimitKg - cargoCapacityKg);
  if (weightKg <= overweightLimitKg) {
    const t = clamp((weightKg - cargoCapacityKg) / span, 0, 1);
    const { tier1StartSpeedMultiplier: hi, tier1EndSpeedMultiplier: lo } = TUNING.overweight;
    return quantize(hi - t * (hi - lo));
  }
  const excess = clamp((weightKg - overweightLimitKg) / span, 0, 1);
  const { tier2StartSpeedMultiplier: hi, tier2MinSpeedMultiplier: lo } = TUNING.overweight;
  return quantize(hi - excess * (hi - lo));
}

/** Select the heaviest releasable non-gold cargo item (protecting boss trophy relics unless none else exist). */
export function pickQuickReleaseBagItem(bag: readonly DiveLootItem[]): DiveLootItem | null {
  const nonGold = bag.filter((item) => !isGoldLootItem(item) && !item.droneExtracted && item.unitWeightKg > 0);
  if (nonGold.length === 0) return null;
  const preferred = nonGold.filter((item) => item.kind !== "relic");
  const pool = preferred.length > 0 ? preferred : nonGold;
  let heaviest = pool[0]!;
  let heaviestKg = heaviest.quantity * heaviest.unitWeightKg;
  for (let i = 1; i < pool.length; i++) {
    const candidate = pool[i]!;
    const kg = candidate.quantity * candidate.unitWeightKg;
    if (kg > heaviestKg || (kg === heaviestKg && candidate.uid < heaviest.uid)) {
      heaviest = candidate;
      heaviestKg = kg;
    }
  }
  return heaviest;
}

/** Jettison a specific non-gold bag item underwater to shed cargo weight cleanly. */
export function dropDiveBagItem(
  dive: DiveState,
  uid: number,
  nextTick: number,
  events: SimEvent[],
): DiveState {
  const idx = dive.bag.findIndex((item) => item.uid === uid && !isGoldLootItem(item) && !item.droneExtracted);
  if (idx < 0) return dive;
  const nextBag = [...dive.bag.slice(0, idx), ...dive.bag.slice(idx + 1)];
  const nextWeightKg = sumBagWeightKg(nextBag);
  const nextTier = computeOverweightTier(
    nextWeightKg,
    dive.diver.cargoCapacityKg,
    dive.diver.overweightLimitKg,
  );
  if (nextTier !== dive.diver.overweightTier) {
    events.push({
      type: "overweight_changed",
      tick: nextTick,
      tier: nextTier,
      weightKg: nextWeightKg,
    });
  }
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.55 });
  return {
    ...dive,
    bag: nextBag,
    diver: {
      ...dive.diver,
      weightKg: nextWeightKg,
      overweightTier: nextTier,
      action: dive.diver.action === "carving" ? "idle" : dive.diver.action,
      actionTicks: dive.diver.action === "carving" ? 0 : dive.diver.actionTicks,
    },
  };
}

/** Inspect remaining dive-only sea scooter fuel stored inside frozen DiveState.reserveFirearm. */
export function getDiveScooterFuel(dive: DiveState): {
  readonly active: boolean;
  readonly remainingTicks: number;
  readonly maxTicks: number;
  readonly ratio: number;
} {
  const slot = dive.reserveFirearm;
  if (!slot || slot.weaponId !== TUNING.scooter.itemId || slot.ammoInMag <= 0) {
    return { active: false, remainingTicks: 0, maxTicks: 0, ratio: 0 };
  }
  const maxTicks = Math.max(1, slot.magCapacity);
  return {
    active: true,
    remainingTicks: slot.ammoInMag,
    maxTicks,
    ratio: clamp(slot.ammoInMag / maxTicks, 0, 1),
  };
}

export interface DiveReserveGadgetStatus {
  readonly id: DiveGadgetId;
  readonly name: string;
  readonly shortName: string;
  readonly charges: number;
  readonly maxCharges: number;
  readonly activeTicks: number;
  readonly maxActiveTicks: number;
  readonly cooldownTicks: number;
  readonly accentHex: string;
}

/** Pure query exposing the active dive-only reserve gadget (UV Flare, Sonar Ping, O2 Booster, or Scooter). */
export function getDiveReserveGadget(dive: DiveState): DiveReserveGadgetStatus | null {
  const slot = dive.reserveFirearm;
  if (!slot || !isDiveGadgetId(slot.weaponId)) return null;
  if (slot.ammoInMag <= 0 && slot.reloadTicks <= 0) return null;
  const def = getDiveGadgetById(slot.weaponId);
  if (!def) return null;
  return {
    id: def.id,
    name: def.name,
    shortName: def.shortName,
    charges: Math.max(0, Math.round(slot.ammoInMag)),
    maxCharges: Math.max(1, Math.round(slot.magCapacity || def.defaultCharges)),
    activeTicks: Math.max(0, Math.round(slot.reloadTicks)),
    maxActiveTicks: def.activeDurationTicks,
    cooldownTicks: Math.max(0, Math.round(slot.cooldownTicks)),
    accentHex: def.accentHex,
  };
}

export function getSonarPingRemainingTicks(dive: DiveState): number {
  const slot = dive.reserveFirearm;
  if (!slot || slot.weaponId !== "sonar_ping") return 0;
  return Math.max(0, Math.round(slot.reloadTicks));
}

export function getUvFlareFlashTicks(dive: DiveState): number {
  const slot = dive.reserveFirearm;
  if (!slot || slot.weaponId !== "uv_flare") return 0;
  return Math.max(0, Math.round(slot.reloadTicks));
}

function degradeStar(star: CatchQualityStar, targetMax: CatchQualityStar): CatchQualityStar {
  return star < targetMax ? star : targetMax;
}

function sumBagWeightKg(bag: readonly DiveLootItem[]): number {
  let total = 0;
  for (let i = 0; i < bag.length; i++) {
    const item = bag[i]!;
    if (item.droneExtracted) continue;
    total += item.quantity * item.unitWeightKg;
  }
  return quantize(total);
}

function approachZero(v: number, decel: number, dt: number): number {
  const step = decel * dt;
  if (Math.abs(v) <= step) return 0;
  return v > 0 ? v - step : v + step;
}

function alertNearbyPassiveFish(
  creatures: Array<{
    x: number;
    y: number;
    vx: number;
    vy: number;
    facing: 1 | -1;
    behavior: DiveCreature["behavior"];
    aiState: DiveCreature["aiState"];
    stateTicks: number;
    speciesId: string;
  }>,
  originX: number,
  originY: number,
  radius: number,
): void {
  const rSq = radius * radius;
  for (let i = 0; i < creatures.length; i++) {
    const c = creatures[i]!;
    if (c.aiState !== "patrol") continue;
    if (c.behavior !== "passive_school" && c.behavior !== "skittish") continue;
    const dx = c.x - originX;
    const dy = c.y - originY;
    const dSq = dx * dx + dy * dy;
    if (dSq <= rSq && dSq > 0.0001) {
      const dist = Math.sqrt(dSq);
      const spec = getSpeciesById(c.speciesId);
      const fleeSpeed = spec?.fleeSpeed ?? 5;
      c.aiState = "flee";
      c.stateTicks = TUNING.combat.creatureFleeDurationTicks;
      c.vx = (dx / dist) * fleeSpeed;
      c.vy = (dy / dist) * fleeSpeed;
      c.facing = c.vx >= 0 ? 1 : -1;
    }
  }
}

/**
 * Handles urgent non-physics dive utility inputs (weapon slot swap, dive gadgets, Salvage Drone)
 * during brief impact hitstop frames so edge-triggered player inputs are never silently dropped.
 */
export function stepDiveDuringHitstop(
  dive: DiveState,
  input: InputFrame,
  nextTick: number,
  events: SimEvent[],
): DiveState {
  if (dive.exitReason !== "active") return dive;
  const wantsSwap = input.weaponSwapPressed && dive.harpoon.phase === "ready";
  const isStruggling = dive.harpoon.phase === "struggle" && dive.harpoon.struggle !== null;
  const wantsGadget =
    Boolean(input.useGadgetPressed) &&
    !isStruggling &&
    dive.diver.hitFreezeTicks === 0 &&
    dive.reserveFirearm !== null &&
    dive.reserveFirearm.weaponId !== TUNING.scooter.itemId &&
    isDiveGadgetId(dive.reserveFirearm.weaponId);
  const wantsDrone = Boolean(input.droneExtractPressed) && !isStruggling && dive.diver.hitFreezeTicks === 0;
  if (!wantsSwap && !wantsGadget && !wantsDrone) return dive;

  let activeSlot = dive.activeSlot;
  let harpoon = dive.harpoon;
  const diver = { ...dive.diver };
  let reserveFirearm = dive.reserveFirearm ? { ...dive.reserveFirearm } : null;
  const bag: DiveLootItem[] = dive.bag.slice();
  let droneExtractionsRemaining = dive.droneExtractionsRemaining;
  let nextEntityId = dive.nextEntityId;
  let catchesCount = dive.catchesCount;
  let creaturesChanged = false;
  let projectilesChanged = false;
  const creatures: MutableCreature[] = dive.creatures.map((c) => ({
    ...c,
    poisonTicks: c.poisonTicks ?? 0,
    burnTicks: c.burnTicks ?? 0,
  }));
  const projectiles: MutableBossProjectile[] = dive.projectiles.map((p) => ({ ...p }));

  if (wantsSwap) {
    const idx = SLOT_ORDER.indexOf(activeSlot);
    activeSlot = SLOT_ORDER[(idx + 1) % SLOT_ORDER.length]!;
    harpoon = { ...harpoon, phaseTimerSec: 0 };
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.5 });
  }

  if (wantsGadget && reserveFirearm && isDiveGadgetId(reserveFirearm.weaponId)) {
    const gDef = getDiveGadgetById(reserveFirearm.weaponId);
    if (gDef && reserveFirearm.ammoInMag > 0 && reserveFirearm.cooldownTicks === 0) {
      reserveFirearm.ammoInMag -= 1;
      reserveFirearm.cooldownTicks = gDef.cooldownTicks;
      reserveFirearm.reloadTicks = gDef.activeDurationTicks;
      if (gDef.id === "uv_flare") {
        for (let pi = 0; pi < projectiles.length; pi++) {
          const proj = projectiles[pi]!;
          if (
            proj.owner === "creature" &&
            proj.kind === "net" &&
            proj.statusKind === "poison" &&
            Math.hypot(proj.x - diver.x, proj.y - diver.y) <= UV_FLARE_INK_CLEAR_RADIUS
          ) {
            proj.remainingTicks = 0;
            projectilesChanged = true;
          }
        }
        for (let ci = 0; ci < creatures.length; ci++) {
          const c = creatures[ci]!;
          if (
            c.aiState === "dead" ||
            c.aiState === "carvable" ||
            c.aiState === "sleeping" ||
            c.aiState === "netted" ||
            c.aiState === "hooked"
          ) {
            continue;
          }
          const dist = Math.hypot(c.x - diver.x, c.y - diver.y);
          if (dist > UV_FLARE_STUN_RADIUS + c.radius) continue;
          if (c.behavior === "boss") {
            if (c.speciesId === "boss_giant_squid") {
              c.shockTicks = Math.max(c.shockTicks, 120);
              if (c.aiState === "telegraph") {
                c.aiState = "bite_cooldown";
                c.stateTicks = 55;
              }
              creaturesChanged = true;
            }
          } else if (
            c.behavior === "ambush" ||
            c.behavior === "territorial" ||
            c.behavior === "aggressive_pursuit"
          ) {
            c.aiState = "stunned";
            c.stunTicks = Math.max(c.stunTicks, UV_FLARE_STUN_TICKS);
            c.stateTicks = Math.max(c.stateTicks, UV_FLARE_STUN_TICKS);
            c.vx = 0;
            c.vy = 0;
            creaturesChanged = true;
          }
        }
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_rank_up", gain: 0.85 });
      } else if (gDef.id === "sonar_ping") {
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm", gain: 0.9 });
      } else if (gDef.id === "o2_booster") {
        const before = diver.oxygen;
        diver.oxygen = Math.min(diver.maxOxygen, diver.oxygen + O2_BOOSTER_REFILL_AMOUNT);
        diver.warningLevel = computeWarningLevel(diver.oxygen, diver.maxOxygen);
        const gained = quantize(diver.oxygen - before);
        events.push({
          type: "oxygen_refilled",
          tick: nextTick,
          amount: gained,
          oxygen: quantize(diver.oxygen),
        });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_refill", gain: 0.95 });
      }
      if (reserveFirearm.ammoInMag <= 0 && reserveFirearm.reloadTicks <= 0) {
        reserveFirearm = null;
      }
    }
  }

  if (wantsDrone) {
    if (droneExtractionsRemaining <= 0) {
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.55 });
    } else {
      let apexTarget: MutableCreature | null = null;
      let apexDist = Infinity;
      for (let i = 0; i < creatures.length; i++) {
        const c = creatures[i]!;
        if (c.aiState !== "sleeping" && c.aiState !== "carvable") continue;
        const spec = getSpeciesById(c.speciesId);
        if (!spec?.isApexPredator && (spec?.carvableCount ?? 0) <= 0) continue;
        const dist = Math.hypot(diver.x - c.x, diver.y - c.y);
        if (dist <= TUNING.world.droneExtractRadius + c.radius && dist < apexDist) {
          apexDist = dist;
          apexTarget = c;
        }
      }
      if (apexTarget) {
        const spec = getSpeciesById(apexTarget.speciesId);
        const extractedStar: CatchQualityStar = apexTarget.aiState === "sleeping" ? 3 : apexTarget.potentialStar;
        const maxCarves = spec?.carvableCount ?? 0;
        const isPartiallyCarved =
          apexTarget.aiState === "carvable" && maxCarves > 0 && apexTarget.carvesRemaining < maxCarves;
        if (isPartiallyCarved) {
          const fullYield = spec ? spec.filletYield[extractedStar] : extractedStar;
          const carvedSoFar = maxCarves - apexTarget.carvesRemaining;
          const remainingFillets = Math.max(
            1,
            Math.min(fullYield - carvedSoFar, Math.round((fullYield * apexTarget.carvesRemaining) / maxCarves)),
          );
          bag.push({
            uid: nextEntityId++,
            kind: "fillet",
            itemId: `${apexTarget.speciesId}_cut`,
            speciesId: apexTarget.speciesId,
            quantity: remainingFillets,
            unitWeightKg: quantize(apexTarget.weightKg * 0.55),
            starRank: extractedStar,
            droneExtracted: true,
          });
        } else {
          bag.push({
            uid: nextEntityId++,
            kind: "fish_whole",
            itemId: apexTarget.speciesId,
            speciesId: apexTarget.speciesId,
            quantity: 1,
            unitWeightKg: apexTarget.weightKg,
            starRank: extractedStar,
            droneExtracted: true,
          });
        }
        apexTarget.aiState = "dead";
        apexTarget.hp = 0;
        apexTarget.carvesRemaining = 0;
        catchesCount += 1;
        creaturesChanged = true;
        droneExtractionsRemaining -= 1;
        events.push({
          type: "drone_extracted",
          tick: nextTick,
          speciesId: apexTarget.speciesId,
          starRank: extractedStar,
        });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_drone_launch", gain: 0.9 });
      } else {
        let heaviestIdx = -1;
        let heaviestKg = -1;
        for (let i = 0; i < bag.length; i++) {
          const item = bag[i]!;
          if (item.droneExtracted || isGoldLootItem(item) || item.unitWeightKg <= 0) continue;
          const totalKg = item.quantity * item.unitWeightKg;
          if (
            totalKg > heaviestKg ||
            (totalKg === heaviestKg && heaviestIdx >= 0 && item.uid < bag[heaviestIdx]!.uid)
          ) {
            heaviestKg = totalKg;
            heaviestIdx = i;
          }
        }
        if (heaviestIdx >= 0) {
          const picked = bag[heaviestIdx]!;
          const prevTier = diver.overweightTier;
          bag[heaviestIdx] = { ...picked, droneExtracted: true };
          diver.weightKg = sumBagWeightKg(bag);
          diver.overweightTier = computeOverweightTier(
            diver.weightKg,
            diver.cargoCapacityKg,
            diver.overweightLimitKg,
          );
          if (diver.overweightTier !== prevTier) {
            events.push({
              type: "overweight_changed",
              tick: nextTick,
              tier: diver.overweightTier,
              weightKg: diver.weightKg,
            });
          }
          droneExtractionsRemaining -= 1;
          events.push({
            type: "drone_extracted",
            tick: nextTick,
            speciesId: picked.speciesId ?? picked.itemId,
            starRank: picked.starRank,
          });
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_drone_launch", gain: 0.9 });
        } else {
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.55 });
        }
      }
    }
  }

  return {
    ...dive,
    activeSlot,
    harpoon,
    diver: {
      ...diver,
      oxygen: quantize(diver.oxygen),
      weightKg: quantize(diver.weightKg),
    },
    reserveFirearm,
    bag,
    droneExtractionsRemaining,
    creatures: creaturesChanged ? creatures : dive.creatures,
    projectiles: projectilesChanged ? (projectiles as DiveProjectile[]) : dive.projectiles,
    nextEntityId,
    catchesCount,
  };
}

export function stepDive(
  state: SimState,
  dive: DiveState,
  input: InputFrame,
  nextTick: number,
  events: SimEvent[],
): Omit<SimState, "stateHash"> {
  // While awaiting 1-item emergency rescue choice after O2 blackout, freeze dive physics cleanly
  if (dive.exitReason === "oxygen_depleted") {
    if (input.confirmPressed) {
      return settleDiveExtraction(state, dive, "oxygen_depleted", nextTick, events);
    }
    return {
      schemaVersion: state.schemaVersion,
      tick: nextTick,
      seed: state.seed,
      rngState: state.rngState,
      phase: "dive",
      previousPhase: state.previousPhase,
      day: state.day,
      timeOfDay: state.timeOfDay,
      weather: state.weather,
      forecast: state.forecast,
      nightDiveUsedToday: state.nightDiveUsedToday,
      paused: false,
      hitstopTicks: 0,
      dive,
      sushi: null,
      meta: state.meta,
    };
  }

  const dt = SIM_FIXED_DT;
  const rng = new DeterministicRng(state.rngState);
  const stats = deriveDiveStats(state.meta.gear);
  const hasInkWeaveCloak = hasEquippedCharm(state.meta.gear, "ink_weave_cloak");
  const hasFangGrip = hasEquippedCharm(state.meta.gear, "fang_grip");
  const hasPrismCarapace = hasEquippedCharm(state.meta.gear, "prism_carapace");
  const fangRangeMult = hasFangGrip ? FANG_GRIP_INTERACT_RANGE_MULT : 1;
  const halfW = dive.worldWidthUnits * 0.5;
  const maxD = dive.worldMaxDepthMeters;
  const obstacles = getBlueHoleObstacles(dive.layoutSeed);
  const obstacleBuckets = getObstacleBuckets(obstacles);

  let nextEntityId = dive.nextEntityId;
  let hitstopTicks = 0;
  let catchesCount = dive.catchesCount;
  let killsCount = dive.killsCount;

  // Working mutable shallow clones (never mutate prior immutable snapshot)
  const diver = { ...dive.diver };
  const harpoon: {
    phase: HarpoonState["phase"];
    tip: HarpoonState["tip"];
    tipX: number;
    tipY: number;
    dirX: number;
    dirY: number;
    lengthUnits: number;
    maxRangeUnits: number;
    damage: number;
    hookedCreatureId: number | null;
    phaseTimerSec: number;
    struggle: {
      kind: HarpoonStruggleQte["kind"];
      targetCreatureId: number;
      gauge: number;
      maxGauge: number;
      drainPerSec: number;
      pointerPos: number;
      pointerDir: 1 | -1;
      expectedSide: -1 | 1;
      elapsedTicks: number;
    } | null;
  } = {
    ...dive.harpoon,
    struggle: dive.harpoon.struggle ? { ...dive.harpoon.struggle } : null,
  };
  let activeSlot: WeaponSlot = dive.activeSlot;
  let knifeCooldownTicks = Math.max(0, dive.knifeCooldownTicks - 1);
  let firearm: {
    weaponId: string;
    tier: number;
    ammoInMag: number;
    magCapacity: number;
    reserveAmmo: number;
    cooldownTicks: number;
    reloadTicks: number;
  } | null = dive.primaryFirearm ? { ...dive.primaryFirearm } : null;
  let reserveFirearm: {
    weaponId: string;
    tier: number;
    ammoInMag: number;
    magCapacity: number;
    reserveAmmo: number;
    cooldownTicks: number;
    reloadTicks: number;
  } | null = dive.reserveFirearm ? { ...dive.reserveFirearm } : null;

  const bag: DiveLootItem[] = dive.bag.length > 0 ? dive.bag.slice() : [];
  let nextEscapePods: readonly DiveEscapePod[] = dive.escapePods;
  let podsCloned = false;
  let droneExtractionsRemaining = dive.droneExtractionsRemaining;
  const creaturesLen = dive.creatures.length;
  const creatures: MutableCreature[] = new Array(creaturesLen);
  for (let i = 0; i < creaturesLen; i++) {
    const c = dive.creatures[i]!;
    creatures[i] = {
      id: c.id,
      speciesId: c.speciesId,
      x: c.x,
      y: c.y,
      vx: c.vx,
      vy: c.vy,
      facing: c.facing,
      radius: c.radius,
      hp: c.hp,
      maxHp: c.maxHp,
      behavior: c.behavior,
      aiState: c.aiState,
      stateTicks: c.stateTicks,
      aggroTargetActive: c.aggroTargetActive,
      sleepGauge: c.sleepGauge,
      sleepMaxGauge: c.sleepMaxGauge,
      stunTicks: c.stunTicks,
      shockTicks: c.shockTicks,
      poisonTicks: c.poisonTicks ?? 0,
      burnTicks: c.burnTicks ?? 0,
      carvesRemaining: c.carvesRemaining,
      potentialStar: c.potentialStar,
      patrolOriginX: c.patrolOriginX,
      patrolOriginY: c.patrolOriginY,
      weightKg: c.weightKg,
    };
  }
  const projectiles: MutableBossProjectile[] =
    dive.projectiles.length > 0 ? dive.projectiles.map((p) => ({ ...p })) : [];
  const isStruggling = harpoon.phase === "struggle" && harpoon.struggle !== null;

  // 1. Weapon slot swap (disabled during active reel struggle)
  if (input.weaponSwapPressed && harpoon.phase === "ready") {
    const idx = SLOT_ORDER.indexOf(activeSlot);
    activeSlot = SLOT_ORDER[(idx + 1) % SLOT_ORDER.length]!;
    harpoon.phaseTimerSec = 0;
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.5 });
  }

  // 2. Aim orientation (tracks passive cursor aim without slowing swim or blocking dash)
  const moveLenRaw = Math.hypot(input.moveX, input.moveY);
  const moveX = moveLenRaw > 1 ? input.moveX / moveLenRaw : moveLenRaw > 0.04 ? input.moveX : 0;
  const moveY = moveLenRaw > 1 ? input.moveY / moveLenRaw : moveLenRaw > 0.04 ? input.moveY : 0;
  const isMoving = Math.hypot(moveX, moveY) > 0.05;

  const aimLen = Math.hypot(input.aimX, input.aimY);
  const isDefaultNeutralAim = input.aimX === 1 && input.aimY === 0;
  if (
    aimLen > 0.15 &&
    (input.aimActive || input.primaryHeld || input.primaryPressed || input.secondaryPressed || !isDefaultNeutralAim)
  ) {
    diver.aimAngleRad = Math.atan2(input.aimY / aimLen, input.aimX / aimLen);
    diver.facing = input.aimX >= 0 ? 1 : -1;
  } else if (isMoving && !isStruggling) {
    diver.facing = Math.abs(moveX) > 0.05 ? (moveX >= 0 ? 1 : -1) : diver.facing;
    if (!input.aimActive) {
      diver.aimAngleRad = Math.atan2(moveY, moveX);
    }
  }

  // 3. Underwater swim kinematics (crisp drag + snappy burst-dodge impulse + currents)
  if (diver.invulnTicks > 0) diver.invulnTicks = Math.max(0, diver.invulnTicks - 1);
  if (diver.hitFreezeTicks > 0) diver.hitFreezeTicks = Math.max(0, diver.hitFreezeTicks - 1);
  let dodgeBurstTicks = Math.max(0, (dive.diver.dodgeBurstTicks ?? 0) - 1);
  let dodgeCooldownTicks = Math.max(0, (dive.diver.dodgeCooldownTicks ?? 0) - 1);
  let shieldCooldownTicks = Math.max(0, (dive.diver.shieldCooldownTicks ?? 0) - 1);
  const tryAbsorbWithPrismShield = (): boolean => {
    if (!hasPrismCarapace || shieldCooldownTicks > 0) return false;
    shieldCooldownTicks = PRISM_CARAPACE_COOLDOWN_TICKS;
    diver.invulnTicks = TUNING.diver.invulnTicks;
    hitstopTicks = Math.max(hitstopTicks, 3);
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.95 });
    return true;
  };
  diver.actionTicks += 1;

  diver.overweightTier = computeOverweightTier(
    diver.weightKg,
    diver.cargoCapacityKg,
    diver.overweightLimitKg,
  );
  const owMult = computeOverweightSpeedMultiplier(
    diver.weightKg,
    diver.cargoCapacityKg,
    diver.overweightLimitKg,
  );
  const scooterActive =
    reserveFirearm !== null &&
    reserveFirearm.weaponId === TUNING.scooter.itemId &&
    reserveFirearm.ammoInMag > 0;
  const canDash = input.dashHeld && isMoving && !isStruggling && !input.aimActive && harpoon.phase === "ready";
  const triggeredDodgeBurst =
    canDash && !dive.diver.dashActive && dodgeCooldownTicks === 0 && diver.hitFreezeTicks === 0;
  if (triggeredDodgeBurst) {
    dodgeBurstTicks = TUNING.diver.dodgeBurstTicks;
    dodgeCooldownTicks = TUNING.diver.dodgeCooldownTicks;
    const burstSpeed = TUNING.diver.baseSwimSpeed * owMult * TUNING.diver.dodgeBurstSpeedMultiplier;
    diver.vx = moveX * burstSpeed;
    diver.vy = moveY * burstSpeed;
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_dash_burst", gain: 0.72 });
  }
  diver.dashActive = canDash || dodgeBurstTicks > 0 || (scooterActive && isMoving && !isStruggling && !input.aimActive);
  const burstRatio = dodgeBurstTicks / Math.max(1, TUNING.diver.dodgeBurstTicks);
  const burstDashMult =
    dodgeBurstTicks > 0
      ? TUNING.diver.dashSpeedMultiplier +
        (TUNING.diver.dodgeBurstSpeedMultiplier - TUNING.diver.dashSpeedMultiplier) * burstRatio
      : TUNING.diver.dashSpeedMultiplier;
  const dashMult = scooterActive && isMoving && !isStruggling
    ? canDash || dodgeBurstTicks > 0
      ? Math.max(TUNING.scooter.boostSpeedMultiplier, burstDashMult)
      : TUNING.scooter.cruiseSpeedMultiplier
    : canDash || dodgeBurstTicks > 0
      ? burstDashMult
      : 1;
  if (scooterActive && isMoving && !isStruggling && reserveFirearm) {
    const fuelCost = canDash ? TUNING.scooter.boostFuelPerTick : 1;
    reserveFirearm.ammoInMag = Math.max(0, reserveFirearm.ammoInMag - fuelCost);
    if (reserveFirearm.ammoInMag <= 0) {
      reserveFirearm = null;
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.45 });
    }
  }
  const aimMult = (input.aimActive || (activeSlot === "harpoon" && input.primaryHeld && harpoon.phase === "ready")) ? TUNING.diver.aimSpeedMultiplier : 1;
  const maxSpeed = isStruggling ? 0.9 : TUNING.diver.baseSwimSpeed * owMult * dashMult * aimMult;

  if (diver.hitFreezeTicks === 0 && isMoving && !isStruggling) {
    const targetVx = moveX * maxSpeed;
    const targetVy = moveY * maxSpeed;
    const accelStep = TUNING.diver.swimAccel * (dodgeBurstTicks > 0 ? 1.8 : scooterActive ? 1.45 : canDash ? 1.35 : 1) * dt;
    const dvx = targetVx - diver.vx;
    const dvy = targetVy - diver.vy;
    const dLen = Math.hypot(dvx, dvy);
    if (dLen <= accelStep) {
      diver.vx = targetVx;
      diver.vy = targetVy;
    } else {
      diver.vx += (dvx / dLen) * accelStep;
      diver.vy += (dvy / dLen) * accelStep;
    }
  } else {
    const decel = diver.hitFreezeTicks > 0 ? TUNING.diver.forceDecel : TUNING.diver.moveDecel;
    diver.vx = approachZero(diver.vx, decel, dt);
    diver.vy = approachZero(diver.vy, decel, dt);
  }

  // Tide current zone advection
  for (let i = 0; i < dive.currentZones.length; i++) {
    const cz = dive.currentZones[i]!;
    if (
      diver.x >= cz.x &&
      diver.x <= cz.x + cz.width &&
      diver.y >= cz.y &&
      diver.y <= cz.y + cz.height
    ) {
      diver.vx += cz.forceX * dt;
      diver.vy += cz.forceY * dt;
    }
  }

  diver.x += diver.vx * dt;
  diver.y += diver.vy * dt;
  resolveCircleObstacles(diver, obstacles, halfW, maxD, obstacleBuckets);

  const depthMeters = clamp(quantize(diver.y), 0, maxD);
  const maxDepthReachedMeters = Math.max(dive.maxDepthReachedMeters, depthMeters);
  const currentZone = getDepthZoneIdForMeters(depthMeters);
  if (currentZone !== dive.currentZone) {
    events.push({ type: "zone_changed", tick: nextTick, zone: currentZone, depthMeters });
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.65 });
  }

  // Dash bubble SFX cadence
  if (canDash && dive.elapsedTicks % 18 === 0) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_dash_burst", gain: 0.45 });
  }

  // Shared helpers hoisted before hazards/combat so vents, projectiles, and QTE aborts stay consistent
  const addLootToBag = (item: Omit<DiveLootItem, "uid">): void => {
    const prevTier = diver.overweightTier;
    bag.push({ uid: nextEntityId++, ...item });
    diver.weightKg = sumBagWeightKg(bag);
    diver.overweightTier = computeOverweightTier(
      diver.weightKg,
      diver.cargoCapacityKg,
      diver.overweightLimitKg,
    );
    if (diver.overweightTier !== prevTier) {
      events.push({
        type: "overweight_changed",
        tick: nextTick,
        tier: diver.overweightTier,
        weightKg: diver.weightKg,
      });
    }
  };

  const captureCreature = (c: (typeof creatures)[number], starRank: CatchQualityStar): void => {
    let finalStar: CatchQualityStar = starRank;
    if (dive.isNightDive && finalStar === 2 && rng.nextFloat() < 0.5) {
      finalStar = 3;
    }
    c.aiState = "dead";
    c.hp = 0;
    catchesCount += 1;
    addLootToBag({
      kind: "fish_whole",
      itemId: c.speciesId,
      speciesId: c.speciesId,
      quantity: 1,
      unitWeightKg: c.weightKg,
      starRank: finalStar,
    });
    events.push({
      type: "creature_captured",
      tick: nextTick,
      creatureId: c.id,
      speciesId: c.speciesId,
      starRank: finalStar,
      weightKg: c.weightKg,
    });
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_catch_confirm" });
  };

  const defeatCreatureByDamage = (c: (typeof creatures)[number], starCap: CatchQualityStar): void => {
    const spec = getSpeciesById(c.speciesId);
    const bossDef = c.behavior === "boss" ? getBossDefinition(c.speciesId) : undefined;
    const carvable = (spec?.carvableCount ?? 0) > 0;
    const effectiveStarCap: CatchQualityStar =
      dive.isNightDive && starCap === 2 && rng.nextFloat() < 0.5 ? 3 : starCap;
    c.hp = 0;
    killsCount += 1;
    if (harpoon.hookedCreatureId === c.id) {
      harpoon.phase = "retracting";
      harpoon.hookedCreatureId = null;
      harpoon.struggle = null;
    }
    if (bossDef) {
      addLootToBag({
        kind: "relic",
        itemId: bossDef.trophyItemId,
        speciesId: null,
        quantity: 1,
        unitWeightKg: bossDef.trophyWeightKg,
        starRank: 3,
      });
      addLootToBag({
        kind: "material",
        itemId: "gold_coins",
        speciesId: null,
        quantity: bossDef.trophyBonusGold,
        unitWeightKg: 0,
        starRank: 1,
      });
      events.push({
        type: "pickup_collected",
        tick: nextTick,
        kind: "material",
        itemId: bossDef.trophyItemId,
        amount: bossDef.trophyBonusGold,
      });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_rank_up" });

      // Defeating the Mantis Shrimp unlocks a seabed escape pod at ~248m to skip the 75m overweight climb
      if (bossDef.id === "boss_mantis_shrimp") {
        const hasSeabedPod = nextEscapePods.some((pod) => pod.y >= 240);
        if (!hasSeabedPod) {
          if (!podsCloned) {
            nextEscapePods = dive.escapePods.slice();
            podsCloned = true;
          }
          (nextEscapePods as DiveEscapePod[]).push({
            id: nextEntityId++,
            x: MANTIS_SEABED_POD_POS.x,
            y: MANTIS_SEABED_POD_POS.y,
            activated: false,
            holdProgressSec: 0,
          });
          events.push({
            type: "pickup_collected",
            tick: nextTick,
            kind: "material",
            itemId: "seabed_escape_pod",
            amount: 0,
          });
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_refill", gain: 0.95 });
        }
      }
    }
    if (carvable) {
      c.aiState = "carvable";
      c.vx = 0;
      c.vy = 0;
      c.potentialStar = bossDef
        ? 3
        : effectiveStarCap === 3 && c.potentialStar >= 2
          ? 3
          : degradeStar(c.potentialStar, effectiveStarCap);
      c.carvesRemaining = spec!.carvableCount;
      events.push({
        type: "creature_defeated",
        tick: nextTick,
        creatureId: c.id,
        speciesId: c.speciesId,
        carvable: true,
      });
    } else {
      c.aiState = "dead";
      const awardedStar: CatchQualityStar =
        effectiveStarCap === 3 && c.potentialStar >= 2 ? 3 : degradeStar(c.potentialStar, effectiveStarCap);
      addLootToBag({
        kind: "fish_whole",
        itemId: c.speciesId,
        speciesId: c.speciesId,
        quantity: 1,
        unitWeightKg: c.weightKg,
        starRank: awardedStar,
      });
      catchesCount += 1;
      events.push({
        type: "creature_defeated",
        tick: nextTick,
        creatureId: c.id,
        speciesId: c.speciesId,
        carvable: false,
      });
      events.push({
        type: "creature_captured",
        tick: nextTick,
        creatureId: c.id,
        speciesId: c.speciesId,
        starRank: awardedStar,
        weightKg: c.weightKg,
      });
    }
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_catch_confirm", gain: 0.85 });
  };

  const releaseHookedCreature = (target: MutableCreature): void => {
    if (target.hp <= 0) {
      defeatCreatureByDamage(target, 2);
      return;
    }
    const tSpec = getSpeciesById(target.speciesId);
    const fleeSpd = tSpec?.fleeSpeed ?? 5.5;
    const ddx = target.x - diver.x;
    const ddy = target.y - diver.y;
    const dLen = Math.max(0.01, Math.hypot(ddx, ddy));
    target.aiState = "flee";
    target.stateTicks = TUNING.combat.creatureFleeDurationTicks;
    target.vx = (ddx / dLen) * fleeSpd;
    target.vy = (ddy / dLen) * fleeSpd;
    target.facing = target.vx >= 0 ? 1 : -1;
    target.potentialStar = degradeStar(target.potentialStar, 2);
  };

  const releaseHarpoonOnDamage = (grantInvuln: boolean): void => {
    if (harpoon.phase === "struggle" || harpoon.phase === "hooked") {
      const hookedId = harpoon.struggle?.targetCreatureId ?? harpoon.hookedCreatureId;
      if (hookedId !== null) {
        const target = creatures.find((cr) => cr.id === hookedId);
        if (target && target.aiState === "hooked") {
          releaseHookedCreature(target);
        }
      }
      harpoon.phase = "retracting";
      harpoon.hookedCreatureId = null;
      harpoon.struggle = null;
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.65 });
      if (grantInvuln && diver.invulnTicks <= 0) {
        diver.invulnTicks = TUNING.diver.invulnTicks;
      }
    }
  };

  // 3a. Hydrothermal vent plumes in Medium Depth & Depths (seeded environmental hazards)
  if (diver.y >= 50 && diver.invulnTicks <= 0) {
    const hazards = getBlueHoleHazards(dive.layoutSeed);
    for (let i = 0; i < hazards.thermalVents.length; i++) {
      const vent = hazards.thermalVents[i]!;
      if (Math.abs(diver.x - vent.x) > vent.radius + diver.radius) continue;
      if (diver.y < vent.y - vent.plumeHeight || diver.y > vent.y + vent.radius) continue;
      if (!isThermalVentErupting(vent, dive.elapsedTicks)) continue;
      diver.oxygen = Math.max(0, diver.oxygen - vent.damage);
      diver.invulnTicks = TUNING.diver.invulnTicks;
      diver.hitFreezeTicks = 3;
      diver.action = "hitstun";
      diver.actionTicks = 0;
      releaseHarpoonOnDamage(true);
      diver.vy = -5.2;
      diver.vx += diver.x >= vent.x ? 2.4 : -2.4;
      hitstopTicks = Math.max(hitstopTicks, 3);
      events.push({
        type: "diver_damaged",
        tick: nextTick,
        amount: vent.damage,
        cause: "hazard",
        remainingOxygen: quantize(diver.oxygen),
      });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_diver_hit", gain: 0.85 });
      break;
    }
  }

  // 3a-ii. Reserve tactical dive gadgets (UV Flash-Flare, Sonar Ping, Portable O2 Booster)
  if (reserveFirearm && reserveFirearm.weaponId !== TUNING.scooter.itemId && isDiveGadgetId(reserveFirearm.weaponId)) {
    if (reserveFirearm.cooldownTicks > 0) reserveFirearm.cooldownTicks -= 1;
    if (reserveFirearm.reloadTicks > 0) reserveFirearm.reloadTicks -= 1;
    const gDef = getDiveGadgetById(reserveFirearm.weaponId);
    if (
      gDef &&
      input.useGadgetPressed &&
      !isStruggling &&
      diver.hitFreezeTicks === 0 &&
      reserveFirearm.ammoInMag > 0 &&
      reserveFirearm.cooldownTicks === 0
    ) {
      reserveFirearm.ammoInMag -= 1;
      reserveFirearm.cooldownTicks = gDef.cooldownTicks;
      reserveFirearm.reloadTicks = gDef.activeDurationTicks;
      if (gDef.id === "uv_flare") {
        // Disperse Giant Squid ink clouds & stun nearby ambush/ink/territorial predators
        for (let pi = 0; pi < projectiles.length; pi++) {
          const proj = projectiles[pi]!;
          if (
            proj.owner === "creature" &&
            proj.kind === "net" &&
            proj.statusKind === "poison" &&
            Math.hypot(proj.x - diver.x, proj.y - diver.y) <= UV_FLARE_INK_CLEAR_RADIUS
          ) {
            proj.remainingTicks = 0;
          }
        }
        for (let ci = 0; ci < creatures.length; ci++) {
          const c = creatures[ci]!;
          if (
            c.aiState === "dead" ||
            c.aiState === "carvable" ||
            c.aiState === "sleeping" ||
            c.aiState === "netted" ||
            c.aiState === "hooked"
          ) {
            continue;
          }
          const dist = Math.hypot(c.x - diver.x, c.y - diver.y);
          if (dist > UV_FLARE_STUN_RADIUS + c.radius) continue;
          if (c.behavior === "boss") {
            if (c.speciesId === "boss_giant_squid") {
              c.shockTicks = Math.max(c.shockTicks, 120);
              if (c.aiState === "telegraph") {
                c.aiState = "bite_cooldown";
                c.stateTicks = 55;
              }
            }
          } else if (
            c.behavior === "ambush" ||
            c.behavior === "territorial" ||
            c.behavior === "aggressive_pursuit"
          ) {
            c.aiState = "stunned";
            c.stunTicks = Math.max(c.stunTicks, UV_FLARE_STUN_TICKS);
            c.stateTicks = Math.max(c.stateTicks, UV_FLARE_STUN_TICKS);
            c.vx = 0;
            c.vy = 0;
          }
        }
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_rank_up", gain: 0.85 });
      } else if (gDef.id === "sonar_ping") {
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm", gain: 0.9 });
      } else if (gDef.id === "o2_booster") {
        const before = diver.oxygen;
        diver.oxygen = Math.min(diver.maxOxygen, diver.oxygen + O2_BOOSTER_REFILL_AMOUNT);
        const gained = quantize(diver.oxygen - before);
        events.push({
          type: "oxygen_refilled",
          tick: nextTick,
          amount: gained,
          oxygen: quantize(diver.oxygen),
        });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_refill", gain: 0.95 });
      }
    }
    if (reserveFirearm.ammoInMag <= 0 && reserveFirearm.reloadTicks <= 0) {
      reserveFirearm = null;
    }
  }

  // 3b. Quick-release hold [X] jettisons heaviest non-relic cargo item underwater
  if (input.discardHeld && !isStruggling && diver.hitFreezeTicks === 0 && bag.length > 0) {
    const releaseCandidate = pickQuickReleaseBagItem(bag);
    if (releaseCandidate !== null) {
      if (diver.action !== "carving") {
        diver.action = "carving";
        diver.actionTicks = 0;
      } else if (diver.actionTicks >= TUNING.overweight.quickReleaseHoldTicks) {
        const dropIdx = bag.findIndex((item) => item.uid === releaseCandidate.uid);
        if (dropIdx >= 0) {
          const prevTier = diver.overweightTier;
          bag.splice(dropIdx, 1);
          diver.weightKg = sumBagWeightKg(bag);
          diver.overweightTier = computeOverweightTier(
            diver.weightKg,
            diver.cargoCapacityKg,
            diver.overweightLimitKg,
          );
          if (diver.overweightTier !== prevTier) {
            events.push({
              type: "overweight_changed",
              tick: nextTick,
              tier: diver.overweightTier,
              weightKg: diver.weightKg,
            });
          }
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.55 });
        }
        diver.action = "idle";
        diver.actionTicks = 0;
      }
    }
  }

  // 3c. Salvage Drone extraction [F] — lifts sleeping/carvable apex or heaviest carried cargo item safely to boat
  if (input.droneExtractPressed && !isStruggling && diver.hitFreezeTicks === 0) {
    if (droneExtractionsRemaining <= 0) {
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.55 });
    } else {
      // Priority 1: nearest nearby sleeping or carvable apex / large carvable creature
      let apexTarget: (typeof creatures)[number] | null = null;
      let apexDist = Infinity;
      for (let i = 0; i < creatures.length; i++) {
        const c = creatures[i]!;
        if (c.aiState !== "sleeping" && c.aiState !== "carvable") continue;
        const spec = getSpeciesById(c.speciesId);
        if (!spec?.isApexPredator && (spec?.carvableCount ?? 0) <= 0) continue;
        const dist = Math.hypot(diver.x - c.x, diver.y - c.y);
        if (dist <= TUNING.world.droneExtractRadius + c.radius && dist < apexDist) {
          apexDist = dist;
          apexTarget = c;
        }
      }

      if (apexTarget) {
        const spec = getSpeciesById(apexTarget.speciesId);
        const extractedStar: CatchQualityStar = apexTarget.aiState === "sleeping" ? 3 : apexTarget.potentialStar;
        const maxCarves = spec?.carvableCount ?? 0;
        const isPartiallyCarved =
          apexTarget.aiState === "carvable" && maxCarves > 0 && apexTarget.carvesRemaining < maxCarves;
        if (isPartiallyCarved) {
          const fullYield = spec ? spec.filletYield[extractedStar] : extractedStar;
          const carvedSoFar = maxCarves - apexTarget.carvesRemaining;
          const remainingFillets = Math.max(
            1,
            Math.min(fullYield - carvedSoFar, Math.round((fullYield * apexTarget.carvesRemaining) / maxCarves)),
          );
          bag.push({
            uid: nextEntityId++,
            kind: "fillet",
            itemId: `${apexTarget.speciesId}_cut`,
            speciesId: apexTarget.speciesId,
            quantity: remainingFillets,
            unitWeightKg: quantize(apexTarget.weightKg * 0.55),
            starRank: extractedStar,
            droneExtracted: true,
          });
        } else {
          bag.push({
            uid: nextEntityId++,
            kind: "fish_whole",
            itemId: apexTarget.speciesId,
            speciesId: apexTarget.speciesId,
            quantity: 1,
            unitWeightKg: apexTarget.weightKg,
            starRank: extractedStar,
            droneExtracted: true,
          });
        }
        apexTarget.aiState = "dead";
        apexTarget.hp = 0;
        apexTarget.carvesRemaining = 0;
        catchesCount += 1;
        droneExtractionsRemaining -= 1;
        events.push({
          type: "drone_extracted",
          tick: nextTick,
          speciesId: apexTarget.speciesId,
          starRank: extractedStar,
        });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_drone_launch", gain: 0.9 });
      } else {
        // Priority 2: heaviest carried weighted non-gold cargo item in bag
        let heaviestIdx = -1;
        let heaviestKg = -1;
        for (let i = 0; i < bag.length; i++) {
          const item = bag[i]!;
          if (item.droneExtracted || isGoldLootItem(item) || item.unitWeightKg <= 0) continue;
          const totalKg = item.quantity * item.unitWeightKg;
          if (
            totalKg > heaviestKg ||
            (totalKg === heaviestKg && heaviestIdx >= 0 && item.uid < bag[heaviestIdx]!.uid)
          ) {
            heaviestKg = totalKg;
            heaviestIdx = i;
          }
        }

        if (heaviestIdx >= 0) {
          const picked = bag[heaviestIdx]!;
          const prevTier = diver.overweightTier;
          bag[heaviestIdx] = { ...picked, droneExtracted: true };
          diver.weightKg = sumBagWeightKg(bag);
          diver.overweightTier = computeOverweightTier(
            diver.weightKg,
            diver.cargoCapacityKg,
            diver.overweightLimitKg,
          );
          if (diver.overweightTier !== prevTier) {
            events.push({
              type: "overweight_changed",
              tick: nextTick,
              tier: diver.overweightTier,
              weightKg: diver.weightKg,
            });
          }
          droneExtractionsRemaining -= 1;
          events.push({
            type: "drone_extracted",
            tick: nextTick,
            speciesId: picked.speciesId ?? picked.itemId,
            starRank: picked.starRank,
          });
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_drone_launch", gain: 0.9 });
        } else {
          // Empty bag (no weighted cargo or subdued apex) — no charge lost
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.55 });
        }
      }
    }
  }

  // 4. Harpoon charge / fire / tether-reel struggle state machine
  const launchHarpoon = (chargeRatio: number): void => {
    const dirX = Math.cos(diver.aimAngleRad);
    const dirY = Math.sin(diver.aimAngleRad);
    const dmgMult = 1 + chargeRatio * (TUNING.harpoon.maxChargeDamageMult - 1);
    const rngMult = 1 + chargeRatio * (TUNING.harpoon.maxChargeRangeMult - 1);
    const tipBonus = getHarpoonTipBonusDamage(harpoon.tip, state.meta.gear);
    harpoon.phase = "extending";
    harpoon.dirX = dirX;
    harpoon.dirY = dirY;
    harpoon.lengthUnits = 0.55;
    harpoon.tipX = diver.x + dirX * harpoon.lengthUnits;
    harpoon.tipY = diver.y + dirY * harpoon.lengthUnits;
    harpoon.maxRangeUnits = stats.harpoonRangeUnits * rngMult;
    harpoon.damage = Math.round(stats.harpoonDamage * dmgMult) + tipBonus;
    harpoon.hookedCreatureId = null;
    harpoon.phaseTimerSec = 0;
    harpoon.struggle = null;
    diver.action = "harpoon_cast";
    diver.actionTicks = 0;
    events.push({
      type: "harpoon_fired",
      tick: nextTick,
      tip: harpoon.tip,
      angleRad: quantize(diver.aimAngleRad),
    });
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_fire" });
  };

  if (harpoon.phase === "ready") {
    harpoon.tipX = diver.x + Math.cos(diver.aimAngleRad) * 0.7;
    harpoon.tipY = diver.y + Math.sin(diver.aimAngleRad) * 0.7;
    harpoon.dirX = Math.cos(diver.aimAngleRad);
    harpoon.dirY = Math.sin(diver.aimAngleRad);
    harpoon.lengthUnits = 0;
    if (activeSlot === "harpoon") {
      if (input.primaryHeld) {
        const chargeStep = dt * (hasFangGrip ? FANG_GRIP_CHARGE_SPEED_MULT : 1);
        harpoon.phaseTimerSec = Math.min(TUNING.harpoon.maxChargeSec, harpoon.phaseTimerSec + chargeStep);
      } else if (harpoon.phaseTimerSec > 0) {
        // Released after holding (supports both crisp quick-click release and full charge)
        const chargeRatio = clamp(harpoon.phaseTimerSec / TUNING.harpoon.maxChargeSec, 0, 1);
        launchHarpoon(chargeRatio);
      } else if (input.primaryPressed) {
        // Instant single-tick synthetic tap (primaryPressed without primaryHeld)
        launchHarpoon(0);
      }
    } else {
      harpoon.phaseTimerSec = 0;
    }
  } else if (harpoon.phase === "extending") {
    harpoon.lengthUnits += TUNING.harpoon.extendSpeed * dt;
    harpoon.tipX = diver.x + harpoon.dirX * harpoon.lengthUnits;
    harpoon.tipY = diver.y + harpoon.dirY * harpoon.lengthUnits;

    if (
      harpoon.lengthUnits >= harpoon.maxRangeUnits ||
      Math.abs(harpoon.tipX) >= halfW ||
      harpoon.tipY <= 0.1 ||
      harpoon.tipY >= maxD
    ) {
      harpoon.phase = "retracting";
      harpoon.phaseTimerSec = 0;
    } else if (pointHitsObstacle(harpoon.tipX, harpoon.tipY, 0.18, obstacles)) {
      harpoon.phase = "deflected";
      harpoon.phaseTimerSec = TUNING.harpoon.deflectDurationSec;
      events.push({ type: "harpoon_deflected", tick: nextTick, creatureId: 0 });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.7 });
    } else {
      // Check Mantis Shrimp hanging wrecking-ball pulley latch before creature body hits
      let hitPulley = false;
      const mantis = creatures.find(
        (c) => c.speciesId === "boss_mantis_shrimp" && c.aiState !== "dead" && c.aiState !== "carvable",
      );
      if (
        mantis &&
        Math.hypot(harpoon.tipX - MANTIS_PULLEY.x, harpoon.tipY - MANTIS_PULLEY.y) <=
          MANTIS_PULLEY.hitRadius + TUNING.harpoon.hitRadius
      ) {
        const drop = triggerMantisPulley(mantis, nextTick, events);
        if (drop.triggered) {
          hitPulley = true;
          hitstopTicks = Math.max(hitstopTicks, drop.hitBoss ? 5 : 2);
          if (drop.defeated) defeatCreatureByDamage(mantis, 3);
          harpoon.phase = "retracting";
          harpoon.phaseTimerSec = 0;
        }
      }
      // Check creature collision along tip
      for (let i = 0; !hitPulley && i < creatures.length; i++) {
        const c = creatures[i]!;
        if (c.aiState === "dead" || c.aiState === "carvable") continue;
        const dist = Math.hypot(harpoon.tipX - c.x, harpoon.tipY - c.y);
        if (dist <= c.radius + TUNING.harpoon.hitRadius) {
          const spec = getSpeciesById(c.speciesId);
          if (c.behavior === "boss") {
            const tipBonus = getHarpoonTipBonusDamage(harpoon.tip, state.meta.gear);
            const bossHit = computeBossDamage(c, harpoon.tipX, harpoon.tipY, harpoon.damage, {
              isHarpoon: true,
              isShockTip: harpoon.tip === "shock",
              isChargedHarpoon: harpoon.damage > stats.harpoonDamage + tipBonus + 4,
            });
            c.aggroTargetActive = true;
            if (bossHit.deflected) {
              harpoon.phase = "deflected";
              harpoon.phaseTimerSec = TUNING.harpoon.deflectDurationSec;
              events.push({ type: "harpoon_deflected", tick: nextTick, creatureId: c.id });
              events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.85 });
              break;
            }
            c.hp = Math.max(0, c.hp - bossHit.damage);
            if (harpoon.tip === "shock") {
              c.shockTicks = Math.max(c.shockTicks, Math.round(TUNING.harpoon.shockStunTicks * 0.75));
            } else if (harpoon.tip === "poison" || harpoon.tip === "flame") {
              applyHarpoonTipOnHit(harpoon.tip, state.meta.gear, c, creatures, nextTick, events, defeatCreatureByDamage);
            }
            hitstopTicks = Math.max(hitstopTicks, bossHit.hitWeakPoint ? 4 : 2);
            events.push({
              type: "harpoon_hit",
              tick: nextTick,
              creatureId: c.id,
              damage: bossHit.damage,
              hooked: false,
            });
            events.push({
              type: "sfx_cue",
              tick: nextTick,
              key: bossHit.armored ? "sfx_harpoon_deflect" : "sfx_harpoon_hit",
              gain: bossHit.hitWeakPoint ? 1.0 : 0.75,
            });
            if (c.hp <= 0) {
              defeatCreatureByDamage(c, 3);
            }
            harpoon.phase = "retracting";
            harpoon.phaseTimerSec = 0;
            break;
          }
          if ((c.aiState === "sleeping" || c.aiState === "netted") && !spec?.isApexPredator) {
            // Subdued fish reel straight in at guaranteed 3-star quality with zero struggle
            c.potentialStar = 3;
            c.aiState = "hooked";
            harpoon.hookedCreatureId = c.id;
            harpoon.phase = "reeling";
            harpoon.phaseTimerSec = 0;
            events.push({ type: "harpoon_hit", tick: nextTick, creatureId: c.id, damage: 0, hooked: true });
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_reel" });
            break;
          }
          if (harpoon.tip === "tranq") {
            // Non-lethal tranquilizer harpoon tip preserves 3-star live capture on sleep
            c.hp = Math.max(1, c.hp - Math.min(4, harpoon.damage));
            applyHarpoonTipOnHit(harpoon.tip, state.meta.gear, c, creatures, nextTick, events, defeatCreatureByDamage);
            alertNearbyPassiveFish(creatures, c.x, c.y, TUNING.combat.creatureAlertRadius * 0.65);
            if (!spec?.isApexPredator && c.aiState === "sleeping") {
              c.potentialStar = 3;
              c.aiState = "hooked";
              harpoon.hookedCreatureId = c.id;
              harpoon.phase = "reeling";
              harpoon.phaseTimerSec = 0;
              hitstopTicks = Math.max(hitstopTicks, 2);
              events.push({ type: "harpoon_hit", tick: nextTick, creatureId: c.id, damage: 4, hooked: true });
              events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_reel" });
            } else {
              if (c.aiState !== "sleeping" && (c.behavior === "aggressive_pursuit" || c.behavior === "territorial" || c.behavior === "ambush")) {
                c.aggroTargetActive = true;
              }
              events.push({ type: "harpoon_hit", tick: nextTick, creatureId: c.id, damage: 4, hooked: false });
              events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_hit", gain: 0.6 });
              harpoon.phase = "retracting";
              harpoon.phaseTimerSec = 0;
            }
            break;
          }

          c.hp = Math.max(0, c.hp - harpoon.damage);
          c.potentialStar = degradeStar(c.potentialStar, 2);
          applyHarpoonTipOnHit(harpoon.tip, state.meta.gear, c, creatures, nextTick, events, defeatCreatureByDamage);
          alertNearbyPassiveFish(creatures, c.x, c.y, TUNING.combat.creatureAlertRadius);

          if (spec?.isApexPredator) {
            // Large shark takes harpoon piercing damage without getting tether-reeled alive (capped at 2★)
            hitstopTicks = Math.max(hitstopTicks, 3);
            c.aggroTargetActive = true;
            events.push({
              type: "harpoon_hit",
              tick: nextTick,
              creatureId: c.id,
              damage: harpoon.damage,
              hooked: false,
            });
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_hit" });
            if (c.hp <= 0) {
              defeatCreatureByDamage(c, 2);
            }
            harpoon.phase = "retracting";
            harpoon.phaseTimerSec = 0;
          } else if (c.hp <= 0) {
            // Clean one-shot harpoon takedown reels straight in (capped at 2★)
            c.aiState = "hooked";
            harpoon.hookedCreatureId = c.id;
            harpoon.phase = "reeling";
            harpoon.phaseTimerSec = 0;
            hitstopTicks = Math.max(hitstopTicks, 3);
            events.push({
              type: "harpoon_hit",
              tick: nextTick,
              creatureId: c.id,
              damage: harpoon.damage,
              hooked: true,
            });
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_hit" });
          } else if (c.hp <= harpoon.damage * 1.5) {
            // Weakened enough to tether-hook -> brief freeze then interactive struggle QTE (capped at 2★)
            c.aiState = "hooked";
            c.vx = 0;
            c.vy = 0;
            harpoon.hookedCreatureId = c.id;
            harpoon.phase = "hooked";
            harpoon.phaseTimerSec = TUNING.harpoon.hookedPauseSec;
            hitstopTicks = Math.max(hitstopTicks, 2);
            events.push({
              type: "harpoon_hit",
              tick: nextTick,
              creatureId: c.id,
              damage: harpoon.damage,
              hooked: true,
            });
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_hit" });
          } else {
            // Too healthy to hook yet -> deal damage, yank slightly toward diver, and aggro/flee
            const pullDx = diver.x - c.x;
            const pullDy = diver.y - c.y;
            const pullDist = Math.hypot(pullDx, pullDy);
            if (pullDist > 0.1) {
              c.vx += (pullDx / pullDist) * 3.2;
              c.vy += (pullDy / pullDist) * 3.2;
            }
            if (c.behavior === "aggressive_pursuit" || c.behavior === "territorial" || c.behavior === "ambush") {
              c.aggroTargetActive = true;
            } else {
              c.aiState = "flee";
              c.stateTicks = TUNING.combat.creatureFleeDurationTicks;
            }
            hitstopTicks = Math.max(hitstopTicks, 2);
            events.push({
              type: "harpoon_hit",
              tick: nextTick,
              creatureId: c.id,
              damage: harpoon.damage,
              hooked: false,
            });
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_hit" });
            harpoon.phase = "retracting";
            harpoon.phaseTimerSec = 0;
          }
          break;
        }
      }
    }
  } else if (harpoon.phase === "hooked") {
    const target = creatures.find((c) => c.id === harpoon.hookedCreatureId);
    if (!target || target.aiState === "dead" || target.aiState === "carvable") {
      harpoon.phase = "retracting";
      harpoon.hookedCreatureId = null;
    } else if (input.cancelPressed || input.pausePressed) {
      releaseHookedCreature(target);
      harpoon.phase = "retracting";
      harpoon.hookedCreatureId = null;
      harpoon.struggle = null;
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.65 });
    } else {
      harpoon.tipX = target.x;
      harpoon.tipY = target.y;
      harpoon.phaseTimerSec -= dt;
      if (harpoon.phaseTimerSec <= 0) {
        const spec = getSpeciesById(target.speciesId);
        const baseDrain = spec?.qteDrainPerSec ?? 22;
        const drain =
          baseDrain *
          getHarpoonQteDrainScale(
            harpoon.tip,
            target.shockTicks,
            target.poisonTicks ?? 0,
            target.burnTicks ?? 0,
            state.meta.gear,
          );
        harpoon.phase = "struggle";
        harpoon.struggle = {
          kind: spec?.qteKind ?? "tap",
          targetCreatureId: target.id,
          gauge: TUNING.harpoon.qteStartGauge,
          maxGauge: TUNING.harpoon.qteMaxGauge,
          drainPerSec: quantize(drain),
          pointerPos: 0.15,
          pointerDir: 1,
          expectedSide: -1,
          elapsedTicks: 0,
        };
      }
    }
  } else if (harpoon.phase === "struggle" && harpoon.struggle) {
    const qte = harpoon.struggle;
    const target = creatures.find((c) => c.id === qte.targetCreatureId);
    if (!target || target.aiState === "dead" || target.aiState === "carvable") {
      harpoon.phase = "retracting";
      harpoon.hookedCreatureId = null;
      harpoon.struggle = null;
    } else {
      qte.elapsedTicks += 1;
      qte.gauge -= qte.drainPerSec * dt;

      // Thrashing visual pull on hooked fish
      const sway = Math.sin(qte.elapsedTicks * 0.55) * 0.08;
      const dx = target.x - diver.x;
      const dy = target.y - diver.y;
      const dist = Math.max(1.2, Math.hypot(dx, dy));
      target.x += (-dy / dist) * sway;
      target.y += (dx / dist) * sway;
      harpoon.tipX = target.x;
      harpoon.tipY = target.y;
      harpoon.lengthUnits = dist;

      const tapAction = input.qteTapPressed || input.primaryPressed || input.interactPressed;
      if (qte.kind === "tap") {
        if (tapAction) {
          qte.gauge += TUNING.harpoon.qteTapGain;
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_qte_tick", gain: 0.65 });
        }
      } else if (qte.kind === "alternate_lr") {
        const pressedLeft = input.qteLeftPressed || (moveX < -0.55 && qte.expectedSide === -1);
        const pressedRight = input.qteRightPressed || (moveX > 0.55 && qte.expectedSide === 1);
        if ((qte.expectedSide === -1 && pressedLeft) || (qte.expectedSide === 1 && pressedRight)) {
          qte.gauge += TUNING.harpoon.qteAlternateGain;
          qte.expectedSide = qte.expectedSide === -1 ? 1 : -1;
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_qte_tick", gain: 0.65 });
        } else if (tapAction) {
          qte.gauge += TUNING.harpoon.qteAlternateGain * 0.55;
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_qte_tick", gain: 0.45 });
        }
      } else {
        // timing_bar: sweet spot centered around 0.5
        qte.pointerPos += qte.pointerDir * TUNING.harpoon.qtePointerSpeed * dt;
        if (qte.pointerPos >= 1) {
          qte.pointerPos = 1;
          qte.pointerDir = -1;
        } else if (qte.pointerPos <= 0) {
          qte.pointerPos = 0;
          qte.pointerDir = 1;
        }
        if (tapAction) {
          if (Math.abs(qte.pointerPos - 0.5) <= TUNING.harpoon.qteTimingSweetHalfWidth) {
            qte.gauge += TUNING.harpoon.qteTimingPerfectGain;
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_reel" });
          } else {
            qte.gauge -= TUNING.harpoon.qteTimingMissPenalty;
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.5 });
          }
        }
      }

      if (qte.gauge >= qte.maxGauge) {
        // Won reel struggle — harpoon catches are capped at 2★ (3★ reserved for live tranq/net capture)
        target.potentialStar = degradeStar(target.potentialStar, 2);
        harpoon.phase = "reeling";
        harpoon.struggle = null;
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_reel" });
      } else if (
        qte.gauge <= 0 ||
        qte.elapsedTicks >= TUNING.harpoon.qteTimeoutTicks ||
        input.cancelPressed ||
        input.pausePressed
      ) {
        // Fish breaks loose (or resolves as defeated if DoT drained HP to 0 while hooked)
        releaseHookedCreature(target);
        harpoon.phase = "retracting";
        harpoon.hookedCreatureId = null;
        harpoon.struggle = null;
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.65 });
      }
    }
  } else if (harpoon.phase === "reeling") {
    const target = creatures.find((c) => c.id === harpoon.hookedCreatureId);
    if (!target || target.aiState === "dead" || target.aiState === "carvable") {
      harpoon.phase = "retracting";
      harpoon.hookedCreatureId = null;
    } else {
      const dx = diver.x - target.x;
      const dy = diver.y - target.y;
      const dist = Math.hypot(dx, dy);
      const stepDist = TUNING.harpoon.reelSpeed * dt;
      if (dist <= diver.radius + target.radius + 0.35 || dist <= stepDist) {
        captureCreature(target, target.potentialStar);
        harpoon.phase = "ready";
        harpoon.hookedCreatureId = null;
        harpoon.lengthUnits = 0;
        harpoon.tipX = diver.x;
        harpoon.tipY = diver.y;
      } else {
        target.x += (dx / dist) * stepDist;
        target.y += (dy / dist) * stepDist;
        harpoon.tipX = target.x;
        harpoon.tipY = target.y;
        harpoon.lengthUnits = dist;
      }
    }
  } else if (harpoon.phase === "deflected") {
    harpoon.phaseTimerSec -= dt;
    if (harpoon.phaseTimerSec <= 0) {
      harpoon.phase = "retracting";
    }
  } else if (harpoon.phase === "retracting") {
    const dx = diver.x - harpoon.tipX;
    const dy = diver.y - harpoon.tipY;
    const dist = Math.hypot(dx, dy);
    const stepDist = TUNING.harpoon.retractSpeed * dt;
    if (dist <= stepDist + 0.45) {
      harpoon.phase = "ready";
      harpoon.lengthUnits = 0;
      harpoon.tipX = diver.x;
      harpoon.tipY = diver.y;
      harpoon.phaseTimerSec = 0;
    } else {
      harpoon.tipX += (dx / dist) * stepDist;
      harpoon.tipY += (dy / dist) * stepDist;
      harpoon.lengthUnits = dist;
    }
  }

  // 5. Melee knife slash (slot "knife" primary press OR quick-melee secondary press anytime free)
  const triggerKnife =
    knifeCooldownTicks === 0 &&
    !isStruggling &&
    (input.secondaryPressed || (activeSlot === "knife" && input.primaryPressed));
  if (triggerKnife) {
    knifeCooldownTicks = TUNING.knife.cooldownTicks;
    diver.action = "knife_slash";
    diver.actionTicks = 0;
    const dirX = Math.cos(diver.aimAngleRad);
    const dirY = Math.sin(diver.aimAngleRad);
    events.push({ type: "knife_slashed", tick: nextTick, angleRad: quantize(diver.aimAngleRad) });
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_knife_slash" });

    for (let i = 0; i < creatures.length; i++) {
      const c = creatures[i]!;
      if (c.aiState === "dead") continue;
      const dx = c.x - diver.x;
      const dy = c.y - diver.y;
      const dist = Math.hypot(dx, dy);
      if (dist > TUNING.knife.rangeUnits + c.radius) continue;
      const dot = dist > 0.001 ? (dx * dirX + dy * dirY) / dist : 1;
      if (dot < TUNING.knife.arcCosHalfAngle) continue;

      if (c.aiState === "carvable" && c.carvesRemaining > 0) {
        c.carvesRemaining -= 1;
        addLootToBag({
          kind: "fillet",
          itemId: `${c.speciesId}_cut`,
          speciesId: c.speciesId,
          quantity: 1,
          unitWeightKg: quantize(c.weightKg * 0.55),
          starRank: c.potentialStar,
        });
        catchesCount += 1;
        events.push({
          type: "creature_captured",
          tick: nextTick,
          creatureId: c.id,
          speciesId: c.speciesId,
          starRank: c.potentialStar,
          weightKg: quantize(c.weightKg * 0.55),
        });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_pickup" });
        if (c.carvesRemaining <= 0) c.aiState = "dead";
        continue;
      }

      if (c.behavior === "boss") {
        const hitX = dist > 0.001 ? c.x - (dx / dist) * c.radius * 0.62 : diver.x;
        const hitY = dist > 0.001 ? c.y - (dy / dist) * c.radius * 0.62 : diver.y;
        const bossHit = computeBossDamage(c, hitX, hitY, stats.knifeDamage, {
          isHarpoon: false,
          isShockTip: false,
        });
        c.hp = Math.max(0, c.hp - bossHit.damage);
        c.aggroTargetActive = true;
        hitstopTicks = Math.max(hitstopTicks, bossHit.hitWeakPoint ? 4 : TUNING.knife.hitstopTicks);
        if (c.hp <= 0) {
          defeatCreatureByDamage(c, 3);
        } else {
          events.push({
            type: "sfx_cue",
            tick: nextTick,
            key: bossHit.armored ? "sfx_harpoon_deflect" : "sfx_harpoon_hit",
            gain: bossHit.hitWeakPoint ? 0.95 : 0.65,
          });
        }
        continue;
      }

      c.hp = Math.max(0, c.hp - stats.knifeDamage);
      c.potentialStar = degradeStar(c.potentialStar, 1);
      hitstopTicks = Math.max(hitstopTicks, TUNING.knife.hitstopTicks);
      if (dist > 0.001) {
        c.vx += (dx / dist) * TUNING.knife.knockbackSpeed;
        c.vy += (dy / dist) * TUNING.knife.knockbackSpeed;
      }
      if (c.behavior === "aggressive_pursuit" || c.behavior === "territorial" || c.behavior === "ambush") {
        c.aggroTargetActive = true;
      } else if (c.aiState !== "hooked") {
        c.aiState = "flee";
        c.stateTicks = TUNING.combat.creatureFleeDurationTicks;
      }
      if (c.hp <= 0) {
        defeatCreatureByDamage(c, 1);
      } else {
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_hit", gain: 0.7 });
      }
    }
  }

  // 6. Starter underwater firearm firing & reload
  if (firearm) {
    const fDef = getFirearmById(firearm.weaponId);
    if (firearm.cooldownTicks > 0) firearm.cooldownTicks -= 1;
    if (firearm.reloadTicks > 0) {
      firearm.reloadTicks -= 1;
      if (firearm.reloadTicks === 0 && firearm.reserveAmmo > 0) {
        const needed = firearm.magCapacity - firearm.ammoInMag;
        const loaded = Math.min(needed, firearm.reserveAmmo);
        firearm.ammoInMag += loaded;
        firearm.reserveAmmo -= loaded;
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_pickup", gain: 0.55 });
      }
    } else if (
      input.reloadPressed &&
      firearm.ammoInMag < firearm.magCapacity &&
      firearm.reserveAmmo > 0
    ) {
      firearm.reloadTicks = fDef.reloadTicks;
    } else if (
      activeSlot === "firearm" &&
      input.primaryPressed &&
      !isStruggling &&
      firearm.cooldownTicks === 0
    ) {
      if (firearm.ammoInMag > 0) {
        firearm.ammoInMag -= 1;
        firearm.cooldownTicks = fDef.cooldownTicks;
        const dirX = Math.cos(diver.aimAngleRad);
        const dirY = Math.sin(diver.aimAngleRad);
        const launched = createFirearmProjectile(
          nextEntityId++,
          firearm.weaponId,
          firearm.tier,
          diver.x,
          diver.y,
          dirX,
          dirY,
        );
        projectiles.push(launched.projectile);
        events.push({
          type: "firearm_fired",
          tick: nextTick,
          weaponId: firearm.weaponId,
          remainingMag: firearm.ammoInMag,
        });
        events.push({ type: "sfx_cue", tick: nextTick, key: launched.fireSfxKey });
        alertNearbyPassiveFish(creatures, diver.x, diver.y, TUNING.combat.creatureAlertRadius * launched.alertMultiplier);
        if (firearm.ammoInMag === 0 && firearm.reserveAmmo > 0) {
          firearm.reloadTicks = fDef.reloadTicks;
        }
      } else if (firearm.reserveAmmo > 0) {
        firearm.reloadTicks = fDef.reloadTicks;
      } else {
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_cancel", gain: 0.45 });
      }
    }
  }

  // 7. Projectiles step & hit detection (diver darts + boss sweeps, ink clouds & shockwaves)
  const liveProjectiles: MutableBossProjectile[] = [];
  for (let i = 0; i < projectiles.length; i++) {
    const p = projectiles[i]!;
    p.remainingTicks -= 1;
    if (p.remainingTicks <= 0) {
      if (p.owner === "diver" && p.statusKind === "net") {
        triggerNetBurst(p, creatures, nextTick, events);
      }
      continue;
    }
    const isInkCloud = p.owner === "creature" && p.kind === "net" && p.statusKind === "poison";
    if (isInkCloud) {
      p.vx *= 0.94;
      p.vy *= 0.94;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (
      Math.abs(p.x) > halfW ||
      p.y < 0 ||
      p.y > maxD ||
      (!isInkCloud && pointHitsObstacle(p.x, p.y, p.radius, obstacles))
    ) {
      continue;
    }

    let consumed = false;
    if (p.owner === "diver") {
      const mantis = creatures.find(
        (c) => c.speciesId === "boss_mantis_shrimp" && c.aiState !== "dead" && c.aiState !== "carvable",
      );
      if (
        mantis &&
        Math.hypot(p.x - MANTIS_PULLEY.x, p.y - MANTIS_PULLEY.y) <= MANTIS_PULLEY.hitRadius + p.radius
      ) {
        const drop = triggerMantisPulley(mantis, nextTick, events);
        if (drop.triggered) {
          hitstopTicks = Math.max(hitstopTicks, drop.hitBoss ? 5 : 2);
          if (drop.defeated) defeatCreatureByDamage(mantis, 3);
          consumed = true;
        }
      }
      for (let j = 0; !consumed && j < creatures.length; j++) {
        const c = creatures[j]!;
        if (c.aiState === "dead" || c.aiState === "carvable") continue;
        if (Math.hypot(p.x - c.x, p.y - c.y) <= c.radius + p.radius) {
          if (c.behavior === "boss") {
            if (p.statusKind === "net") {
              const caught = triggerNetBurst(p, creatures, nextTick, events);
              if (caught === 0) {
                events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.6 });
              }
              hitstopTicks = Math.max(hitstopTicks, caught > 0 ? 2 : 0);
              consumed = true;
              break;
            }
            if (p.statusKind === "tranq") {
              // Bosses are immune to tranquilizer sleep (sleepGauge stores boss phase/cycle metadata)
              const bossHit = computeBossDamage(c, p.x, p.y, p.damage, {
                isHarpoon: false,
                isShockTip: false,
              });
              c.hp = Math.max(1, c.hp - bossHit.damage);
              c.aggroTargetActive = true;
              events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.65 });
              consumed = true;
              break;
            }
            const isSniperBullet = p.kind === "bullet";
            const rawBossDamage =
              isSniperBullet ? Math.round(p.damage * SNIPER_BOSS_DAMAGE_MULTIPLIER) : p.damage;
            const bossHit = computeBossDamage(c, p.x, p.y, rawBossDamage, {
              isHarpoon: false,
              isShockTip: p.statusKind === "shock",
              isSniper: isSniperBullet,
            });
            c.hp = Math.max(0, c.hp - bossHit.damage);
            c.aggroTargetActive = true;
            if (p.statusKind === "shock") {
              c.shockTicks = Math.max(c.shockTicks, Math.round(p.statusValue));
            } else if (p.statusKind === "flame") {
              c.burnTicks = Math.max(c.burnTicks ?? 0, Math.round(p.statusValue));
            } else if (p.statusKind === "poison") {
              c.poisonTicks = Math.max(c.poisonTicks ?? 0, Math.round(p.statusValue));
            }
            hitstopTicks = Math.max(hitstopTicks, bossHit.hitWeakPoint ? 3 : TUNING.firearm.hitstopTicks);
            if (c.hp <= 0) {
              defeatCreatureByDamage(c, 3);
            } else {
              events.push({
                type: "sfx_cue",
                tick: nextTick,
                key: bossHit.armored ? "sfx_harpoon_deflect" : "sfx_harpoon_hit",
                gain: bossHit.hitWeakPoint ? 0.9 : 0.6,
              });
            }
            if (p.pierceLeft > 0) {
              p.pierceLeft -= 1;
              const speed = Math.hypot(p.vx, p.vy);
              if (speed > 0.001) {
                const advance = c.radius * 2 + p.radius + 0.15;
                p.x += (p.vx / speed) * advance;
                p.y += (p.vy / speed) * advance;
              }
              continue;
            }
            consumed = true;
            break;
          }
          const special = resolveSpecialProjectileHit(
            p,
            c,
            creatures,
            TUNING.combat.creatureFleeDurationTicks,
            nextTick,
            events,
            defeatCreatureByDamage,
          );
          if (special !== null) {
            hitstopTicks = Math.max(hitstopTicks, special.hitstop);
            if (special.consumed) {
              consumed = true;
              break;
            }
            continue;
          }
          c.hp = Math.max(0, c.hp - p.damage);
          c.potentialStar = degradeStar(c.potentialStar, 1);
          hitstopTicks = Math.max(hitstopTicks, TUNING.firearm.hitstopTicks);
          if (c.behavior === "aggressive_pursuit" || c.behavior === "territorial" || c.behavior === "ambush") {
            c.aggroTargetActive = true;
          } else {
            c.aiState = "flee";
            c.stateTicks = TUNING.combat.creatureFleeDurationTicks;
          }
          if (c.hp <= 0) {
            defeatCreatureByDamage(c, 1);
          } else {
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_hit", gain: 0.65 });
          }
          consumed = true;
          break;
        }
      }
    } else if (diver.invulnTicks <= 0) {
      const hitDist = Math.hypot(p.x - diver.x, p.y - diver.y);
      if (hitDist <= diver.radius + p.radius) {
        if (!tryAbsorbWithPrismShield()) {
          diver.oxygen = Math.max(0, diver.oxygen - p.damage);
          diver.invulnTicks = TUNING.diver.invulnTicks;
          diver.hitFreezeTicks = isInkCloud ? 2 : TUNING.diver.hitFreezeTicks;
          diver.action = "hitstun";
          diver.actionTicks = 0;
          releaseHarpoonOnDamage(true);
          hitstopTicks = Math.max(hitstopTicks, isInkCloud ? 2 : 4);
          if (isInkCloud) {
            const inkRetain = hasInkWeaveCloak ? INK_WEAVE_INK_SLOW_RETAIN : 0.35;
            diver.vx *= inkRetain;
            diver.vy *= inkRetain;
          } else {
            const pSpd = Math.hypot(p.vx, p.vy);
            const nx = pSpd > 0.05 ? p.vx / pSpd : diver.x >= p.x ? 1 : -1;
            const ny = pSpd > 0.05 ? p.vy / pSpd : -0.3;
            diver.vx = nx * TUNING.diver.knockbackSpeed * 1.1;
            diver.vy = ny * TUNING.diver.knockbackSpeed * 1.1;
          }
          events.push({
            type: "diver_damaged",
            tick: nextTick,
            amount: p.damage,
            cause: isInkCloud ? "hazard" : "creature",
            remainingOxygen: quantize(diver.oxygen),
          });
          events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_diver_hit" });
        }
        if (p.pierceLeft > 0) {
          p.pierceLeft -= 1;
        } else {
          consumed = true;
        }
      }
    }
    if (!consumed) {
      liveProjectiles.push({
        ...p,
        x: quantize(p.x),
        y: quantize(p.y),
        vx: quantize(p.vx),
        vy: quantize(p.vy),
      });
    }
  }

  // 7b. Proximity interact live-capture for tranquilized/netted fauna and Mantis pulley lever
  if (input.interactPressed && !isStruggling) {
    collectSubduedCreaturesNearDiver(diver.x, diver.y, TUNING.world.pickupCollectRadius, creatures, captureCreature);
    const mantis = creatures.find(
      (c) => c.speciesId === "boss_mantis_shrimp" && c.aiState !== "dead" && c.aiState !== "carvable",
    );
    if (
      mantis &&
      Math.hypot(diver.x - MANTIS_PULLEY.x, diver.y - MANTIS_PULLEY.y) <=
        MANTIS_PULLEY.interactRadius * fangRangeMult
    ) {
      const drop = triggerMantisPulley(mantis, nextTick, events);
      if (drop.triggered) {
        hitstopTicks = Math.max(hitstopTicks, drop.hitBoss ? 5 : 2);
        if (drop.defeated) defeatCreatureByDamage(mantis, 3);
      }
    }
  }

  // 8. Creature AI & predator telegraph / charge / contact damage
  for (let i = 0; i < creatures.length; i++) {
    const c = creatures[i]!;
    if (c.aiState === "dead") continue;
    if (c.shockTicks > 0) c.shockTicks -= 1;
    if (c.stunTicks > 0) c.stunTicks -= 1;
    if (c.poisonTicks > 0) c.poisonTicks -= 1;
    if (c.burnTicks > 0) c.burnTicks -= 1;
    if ((c.poisonTicks > 0 || c.burnTicks > 0) && stepCreatureVenomDot(c, state.meta.gear, nextTick, events, defeatCreatureByDamage)) continue;
    if (c.aiState === "sleeping" || c.aiState === "netted") {
      c.vx = approachZero(c.vx, 9.0, dt);
      c.vy = approachZero(c.vy, 9.0, dt);
      c.stateTicks -= 1;
      if (c.stateTicks <= 0) {
        c.aiState = "patrol";
        c.sleepGauge = 0;
        c.stateTicks = 0;
      }
      continue;
    }

    if (c.aiState === "carvable") {
      // Allow proximity interact to carve defeated Crimson Saw Shark easily
      const distToDiver = Math.hypot(diver.x - c.x, diver.y - c.y);
      if (input.interactPressed && distToDiver <= TUNING.world.carveInteractRadius + c.radius && c.carvesRemaining > 0) {
        c.carvesRemaining -= 1;
        addLootToBag({
          kind: "fillet",
          itemId: `${c.speciesId}_cut`,
          speciesId: c.speciesId,
          quantity: 1,
          unitWeightKg: quantize(c.weightKg * 0.55),
          starRank: c.potentialStar,
        });
        catchesCount += 1;
        events.push({
          type: "creature_captured",
          tick: nextTick,
          creatureId: c.id,
          speciesId: c.speciesId,
          starRank: c.potentialStar,
          weightKg: quantize(c.weightKg * 0.55),
        });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_pickup" });
        if (c.carvesRemaining <= 0) c.aiState = "dead";
      }
      continue;
    }

    if (c.aiState === "hooked") {
      c.x = quantize(c.x);
      c.y = quantize(c.y);
      continue;
    }

    const spec = getSpeciesById(c.speciesId);
    const isJelly = Boolean(spec?.isVenomousSwarm || c.speciesId === "glass_jelly");
    if (c.behavior === "boss") {
      stepBossCreature(
        c,
        diver,
        liveProjectiles,
        obstacles,
        halfW,
        maxD,
        nextTick,
        events,
        () => nextEntityId++,
        input.interactHeld,
        fangRangeMult,
      );
      const bossDamage = spec?.contactDamage ?? 28;
      if (
        diver.invulnTicks <= 0 &&
        (c.aiState === "charge" || c.aiState === "patrol")
      ) {
        const hitDist = Math.hypot(diver.x - c.x, diver.y - c.y);
        if (hitDist <= diver.radius + c.radius * 0.84) {
          if (!tryAbsorbWithPrismShield()) {
            diver.oxygen = Math.max(0, diver.oxygen - bossDamage);
            diver.invulnTicks = TUNING.diver.invulnTicks;
            diver.hitFreezeTicks = TUNING.diver.hitFreezeTicks;
            diver.action = "hitstun";
            diver.actionTicks = 0;
            releaseHarpoonOnDamage(true);
            hitstopTicks = Math.max(hitstopTicks, 5);
            const nx = hitDist > 0.001 ? (diver.x - c.x) / hitDist : c.facing;
            const ny = hitDist > 0.001 ? (diver.y - c.y) / hitDist : -0.4;
            diver.vx = nx * TUNING.diver.knockbackSpeed * 1.15;
            diver.vy = ny * TUNING.diver.knockbackSpeed * 1.15;
            events.push({
              type: "diver_damaged",
              tick: nextTick,
              amount: bossDamage,
              cause: "creature",
              remainingOxygen: quantize(diver.oxygen),
            });
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_diver_hit" });
          }
        }
      }
      continue;
    }

    const patrolSpeed = spec?.patrolSpeed ?? 2.2;
    const fleeSpeed = spec?.fleeSpeed ?? 5.0;
    const dxToDiver = diver.x - c.x;
    const dyToDiver = diver.y - c.y;
    const absDx = dxToDiver < 0 ? -dxToDiver : dxToDiver;
    const absDy = dyToDiver < 0 ? -dyToDiver : dyToDiver;
    const cullSpan = dive.isNightDive ? 30 : 22;
    const distToDiver =
      c.aiState === "patrol" && (absDx > cullSpan || absDy > cullSpan) ? 999 : Math.hypot(dxToDiver, dyToDiver);
    const speedScale = c.shockTicks > 0 ? 0.45 : 1;
    const weatherAggroMult = state.weather === "fog" && c.y <= 50 ? TUNING.combat.fogAggroMult : 1;
    const nightAggroMult = dive.isNightDive ? TUNING.combat.nightDiveAggroMult : 1;
    const cloakAggroMult = hasInkWeaveCloak ? INK_WEAVE_AGGRO_MULTIPLIER : 1;
    const effectiveAggroMult = nightAggroMult * weatherAggroMult * cloakAggroMult;
    const nightPredSpeedMult = dive.isNightDive ? TUNING.combat.nightDiveSpeedMult : 1;
    const nightCooldownScale = dive.isNightDive ? TUNING.combat.nightDiveCooldownScale : 1;

    if (c.aiState === "patrol") {
      c.stateTicks += 1;
      const swayRange = spec?.isApexPredator ? 12.0 : 5.5;
      const dxHome = c.x - c.patrolOriginX;
      if (dxHome > swayRange) c.facing = -1;
      else if (dxHome < -swayRange) c.facing = 1;
      else if (rng.nextFloat() < 0.004) c.facing = c.facing === 1 ? -1 : 1;

      const desiredVx = c.facing * patrolSpeed * speedScale;
      const waveFreq = spec?.isApexPredator ? 0.035 : 0.06;
      const waveAmp = isJelly ? 1.15 : 0.65;
      const homePullY = clamp((c.patrolOriginY - c.y) * 0.7, -1.2, 1.2);
      const desiredVy = (Math.sin(c.stateTicks * waveFreq + c.id) * waveAmp + homePullY) * speedScale;
      c.vx += (desiredVx - c.vx) * 0.08;
      c.vy += (desiredVy - c.vy) * 0.08;

      if (c.behavior === "skittish") {
        const spookDist = (diver.dashActive ? 7.8 : 4.6) * weatherAggroMult;
        if (distToDiver < spookDist) {
          c.aiState = "flee";
          c.stateTicks = TUNING.combat.creatureFleeDurationTicks;
        }
      } else if (c.behavior === "aggressive_pursuit") {
        const sharkAggroR = TUNING.combat.sharkAggroRadius * effectiveAggroMult;
        const sharkDeaggroR = TUNING.combat.sharkDeaggroRadius * nightAggroMult;
        const sharkLungeR = 9.2 * nightAggroMult;
        if (distToDiver < sharkAggroR || c.aggroTargetActive) {
          c.aggroTargetActive = true;
          if (distToDiver > sharkDeaggroR) {
            c.aggroTargetActive = false;
          } else if (distToDiver <= sharkLungeR) {
            // Unmistakable telegraph wind-up before lunging (including close-range bite)
            const tnx = distToDiver > 0.001 ? dxToDiver / distToDiver : c.facing;
            const tny = distToDiver > 0.001 ? dyToDiver / distToDiver : 0;
            c.aiState = "telegraph";
            c.stateTicks = Math.max(28, Math.round(TUNING.combat.sharkTelegraphTicks * nightCooldownScale));
            c.vx = tnx * 0.01;
            c.vy = tny * 0.01;
            c.facing = tnx >= 0 ? 1 : -1;
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_warning", gain: 0.55 });
          } else if (distToDiver > 0.1) {
            const stalkSpeed = patrolSpeed * 1.48 * nightPredSpeedMult * speedScale;
            c.vx += ((dxToDiver / distToDiver) * stalkSpeed - c.vx) * 0.09;
            c.vy += ((dyToDiver / distToDiver) * stalkSpeed - c.vy) * 0.09;
            c.facing = dxToDiver >= 0 ? 1 : -1;
          }
        }
      } else if (c.behavior === "territorial" || c.behavior === "ambush") {
        const aggroR =
          (c.behavior === "territorial"
            ? TUNING.combat.territorialAggroRadius
            : TUNING.combat.ambushAggroRadius) * effectiveAggroMult;
        if ((distToDiver < aggroR || (c.aggroTargetActive && distToDiver < aggroR * 1.45)) && distToDiver > 0.1) {
          c.aggroTargetActive = true;
          c.aiState = "telegraph";
          const baseTele =
            c.behavior === "territorial"
              ? TUNING.combat.territorialTelegraphTicks
              : TUNING.combat.ambushTelegraphTicks;
          c.stateTicks = Math.max(24, Math.round(baseTele * nightCooldownScale));
          c.vx = (dxToDiver / distToDiver) * 0.01;
          c.vy = (dyToDiver / distToDiver) * 0.01;
          c.facing = dxToDiver >= 0 ? 1 : -1;
        } else {
          c.aggroTargetActive = false;
        }
      }
    } else if (c.aiState === "flee") {
      c.stateTicks -= 1;
      if (distToDiver > 0.05) {
        const awayX = -dxToDiver / distToDiver;
        const awayY = -dyToDiver / distToDiver;
        c.vx += (awayX * fleeSpeed * speedScale - c.vx) * 0.14;
        c.vy += (awayY * fleeSpeed * speedScale - c.vy) * 0.14;
        c.facing = c.vx >= 0 ? 1 : -1;
      }
      if (c.stateTicks <= 0) {
        c.aiState = "patrol";
        c.stateTicks = 0;
      }
    } else if (c.aiState === "telegraph") {
      // Track aim for the first 40% of telegraph elapsed, then lock lane cleanly (>=0.45s dodge read)
      const baseTotal =
        c.behavior === "aggressive_pursuit"
          ? TUNING.combat.sharkTelegraphTicks
          : c.behavior === "territorial"
            ? TUNING.combat.territorialTelegraphTicks
            : TUNING.combat.ambushTelegraphTicks;
      const totalTicks = Math.max(24, Math.round(baseTotal * nightCooldownScale));
      if (c.stateTicks > totalTicks * 0.6 && distToDiver > 0.1) {
        c.vx = (dxToDiver / distToDiver) * 0.01;
        c.vy = (dyToDiver / distToDiver) * 0.01;
        c.facing = dxToDiver >= 0 ? 1 : -1;
      }
      c.stateTicks -= 1;
      if (c.stateTicks <= 0) {
        const dirLen = Math.hypot(c.vx, c.vy);
        const lx = dirLen > 0.0001 ? c.vx / dirLen : c.facing;
        const ly = dirLen > 0.0001 ? c.vy / dirLen : 0;
        const chargeSpeed =
          (c.behavior === "aggressive_pursuit"
            ? TUNING.combat.sharkChargeSpeed
            : c.behavior === "territorial"
              ? TUNING.combat.territorialChargeSpeed
              : TUNING.combat.ambushChargeSpeed) *
          nightPredSpeedMult *
          speedScale;
        c.vx = lx * chargeSpeed;
        c.vy = ly * chargeSpeed;
        c.aiState = "charge";
        c.stateTicks =
          c.behavior === "aggressive_pursuit"
            ? TUNING.combat.sharkChargeTicks
            : c.behavior === "territorial"
              ? TUNING.combat.territorialChargeTicks
              : TUNING.combat.ambushChargeTicks;
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_dash_burst", gain: 0.75 });
      }
    } else if (c.aiState === "charge") {
      c.stateTicks -= 1;
      if (c.stateTicks <= 0) {
        c.aiState = "bite_cooldown";
        const baseCd =
          c.behavior === "aggressive_pursuit"
            ? TUNING.combat.sharkBiteCooldownTicks
            : TUNING.combat.biteCooldownTicks;
        c.stateTicks = Math.max(24, Math.round(baseCd * nightCooldownScale));
      }
    } else if (c.aiState === "bite_cooldown") {
      c.stateTicks -= 1;
      c.vx = approachZero(c.vx, 7.5, dt);
      c.vy = approachZero(c.vy, 7.5, dt);
      if (c.stateTicks <= 0) {
        c.aiState = "patrol";
        c.stateTicks = 0;
      }
    } else if (c.aiState === "stunned") {
      c.stateTicks = Math.max(0, c.stateTicks - 1);
      c.vx = approachZero(c.vx, 8.5, dt);
      c.vy = approachZero(c.vy, 8.5, dt);
      if (c.stunTicks <= 0 && c.stateTicks <= 0) {
        c.aiState = "patrol";
        c.stateTicks = 0;
      }
    }

    if (c.aiState !== "telegraph") {
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      const minY = spec?.isApexPredator ? Math.max(12, spec.minDepthMeters - 10) : 1.6;
      const bumped = resolveCircleObstacles(c, obstacles, halfW - 0.5, maxD - 0.4, obstacleBuckets);
      if (c.y < minY) {
        c.y = minY;
        if (c.vy < 0) c.vy = -c.vy * 0.4;
      }
      if (bumped && c.aiState === "patrol") {
        c.facing = c.facing === 1 ? -1 : 1;
      } else if (bumped && c.aiState === "charge") {
        c.aiState = "bite_cooldown";
        c.stateTicks = TUNING.combat.biteCooldownTicks;
      }
    }

    // Contact damage to diver (active charge lunge / venomous jelly; crimson_saw_shark never deals patrol contact damage)
    const contactDamage = spec?.contactDamage ?? 0;
    const canHurt =
      contactDamage > 0 &&
      (isJelly ||
        c.aiState === "charge" ||
        (spec?.isApexPredator && c.speciesId !== "crimson_saw_shark" && c.aiState === "patrol"));
    if (canHurt && diver.invulnTicks <= 0) {
      const hitLim = diver.radius + c.radius * 0.85;
      if (Math.abs(diver.x - c.x) <= hitLim && Math.abs(diver.y - c.y) <= hitLim) {
        const hitDist = Math.hypot(diver.x - c.x, diver.y - c.y);
        if (hitDist <= hitLim) {
          if (!tryAbsorbWithPrismShield()) {
            diver.oxygen = Math.max(0, diver.oxygen - contactDamage);
            diver.invulnTicks = TUNING.diver.invulnTicks;
            diver.hitFreezeTicks = TUNING.diver.hitFreezeTicks;
            diver.action = "hitstun";
            diver.actionTicks = 0;
            releaseHarpoonOnDamage(true);
            hitstopTicks = Math.max(hitstopTicks, 5);
            const nx = hitDist > 0.001 ? (diver.x - c.x) / hitDist : c.facing;
            const ny = hitDist > 0.001 ? (diver.y - c.y) / hitDist : -0.4;
            diver.vx = nx * TUNING.diver.knockbackSpeed;
            diver.vy = ny * TUNING.diver.knockbackSpeed;
            events.push({
              type: "diver_damaged",
              tick: nextTick,
              amount: contactDamage,
              cause: "creature",
              remainingOxygen: quantize(diver.oxygen),
            });
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_diver_hit" });
          }
          if (c.aiState === "charge") {
            c.aiState = "bite_cooldown";
            c.stateTicks =
              c.behavior === "aggressive_pursuit"
                ? TUNING.combat.sharkBiteCooldownTicks
                : TUNING.combat.biteCooldownTicks;
          }
        }
      }
    }
  }

  // 9. Oxygen refill clams (copy-on-write for zero idle GC overhead)
  const clamR = TUNING.world.clamInteractRadius;
  let nextOxygenNodes: readonly DiveOxygenNode[] = dive.oxygenNodes;
  let oxyCloned = false;
  for (let i = 0; i < dive.oxygenNodes.length; i++) {
    const node = dive.oxygenNodes[i]!;
    let cooldownTicks = node.cooldownTicks > 0 ? node.cooldownTicks - 1 : 0;
    let changed = cooldownTicks !== node.cooldownTicks;
    if (
      cooldownTicks === 0 &&
      diver.oxygen < diver.maxOxygen - 0.5 &&
      Math.abs(diver.x - node.x) <= clamR &&
      Math.abs(diver.y - node.y) <= clamR &&
      Math.hypot(diver.x - node.x, diver.y - node.y) <= clamR
    ) {
      const before = diver.oxygen;
      diver.oxygen = Math.min(diver.maxOxygen, diver.oxygen + node.refillAmount);
      const gained = quantize(diver.oxygen - before);
      cooldownTicks = TUNING.world.clamCooldownTicks;
      changed = true;
      events.push({
        type: "oxygen_refilled",
        tick: nextTick,
        amount: gained,
        oxygen: quantize(diver.oxygen),
      });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_refill" });
    }
    if (changed) {
      if (!oxyCloned) {
        nextOxygenNodes = dive.oxygenNodes.slice();
        oxyCloned = true;
      }
      (nextOxygenNodes as DiveOxygenNode[])[i] = { ...node, cooldownTicks };
    }
  }

  // 10. Pickups (copy-on-write: ammo crate, temporary weapon/scooter crates, O2 canister, harpoon tip, sunken gold)
  const pickR = TUNING.world.pickupCollectRadius;
  let nextPickups: readonly DivePickup[] = dive.pickups;
  let pickupsCloned = false;
  for (let i = 0; i < dive.pickups.length; i++) {
    const p = dive.pickups[i]!;
    if (p.collected) continue;
    if (Math.abs(diver.x - p.x) > pickR || Math.abs(diver.y - p.y) > pickR) continue;
    if (Math.hypot(diver.x - p.x, diver.y - p.y) > pickR) continue;
    if (p.kind === "o2_tank") {
      const before = diver.oxygen;
      diver.oxygen = Math.min(diver.maxOxygen, diver.oxygen + p.amount);
      events.push({
        type: "oxygen_refilled",
        tick: nextTick,
        amount: quantize(diver.oxygen - before),
        oxygen: quantize(diver.oxygen),
      });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_refill" });
      if (droneExtractionsRemaining < 5 && rng.nextFloat() < 0.25) {
        droneExtractionsRemaining += 1;
      }
    } else if (p.kind === "ammo_box" && firearm) {
      firearm.reserveAmmo += p.amount;
      firearm.ammoInMag = firearm.magCapacity;
      firearm.reloadTicks = 0;
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_pickup" });
      if (droneExtractionsRemaining < 5 && rng.nextFloat() < 0.25) {
        droneExtractionsRemaining += 1;
      }
    } else if (p.kind === "harpoon_tip") {
      // Temporary dive-only elemental harpoon tip (never persists into meta.gear)
      harpoon.tip = VALID_HARPOON_TIPS.has(p.itemId) ? (p.itemId as HarpoonTipKind) : "shock";
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy", gain: 0.7 });
    } else if (p.kind === "weapon_crate" && isDiveGadgetId(p.itemId)) {
      // Temporary dive-only utility gadget (Sea Scooter, UV Flash-Flare, Sonar Ping, or Portable O2 Booster)
      const gDef = getDiveGadgetById(p.itemId)!;
      const charges = p.amount > 0 ? Math.round(p.amount) : gDef.defaultCharges;
      reserveFirearm = {
        weaponId: gDef.id,
        tier: 1,
        ammoInMag: charges,
        magCapacity: charges,
        reserveAmmo: 0,
        cooldownTicks: 0,
        reloadTicks: 0,
      };
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy", gain: 0.85 });
    } else if (p.kind === "weapon_crate") {
      // Temporary dive-only weapon chest (never mutates permanent meta.gear.ownedFirearmIds)
      const crateDef = getFirearmById(p.itemId);
      const nextTier = firearm && firearm.weaponId === crateDef.id ? firearm.tier + 1 : 2;
      firearm = {
        weaponId: crateDef.id,
        tier: nextTier,
        ammoInMag: crateDef.magCapacity,
        magCapacity: crateDef.magCapacity,
        reserveAmmo: (firearm?.reserveAmmo ?? 0) + crateDef.magCapacity,
        cooldownTicks: 0,
        reloadTicks: 0,
      };
      addLootToBag({
        kind: "material",
        itemId: "gold_coins",
        speciesId: null,
        quantity: p.amount,
        unitWeightKg: 0,
        starRank: 1,
      });
      if (droneExtractionsRemaining < 5 && rng.nextFloat() < 0.3) {
        droneExtractionsRemaining += 1;
      }
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy" });
    } else if (p.kind === "material") {
      const oreInfo = ORE_SALVAGE_CATALOG[p.itemId];
      addLootToBag({
        kind: "material",
        itemId: p.itemId,
        speciesId: null,
        quantity: 1,
        unitWeightKg: oreInfo?.weightKg ?? 1.0,
        starRank: 2,
      });
      if (p.amount > 0) {
        addLootToBag({
          kind: "material",
          itemId: "gold_coins",
          speciesId: null,
          quantity: p.amount,
          unitWeightKg: 0,
          starRank: 1,
        });
      }
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_pickup" });
    } else if (p.kind === "gold_cache") {
      addLootToBag({
        kind: "material",
        itemId: "gold_coins",
        speciesId: null,
        quantity: p.amount,
        unitWeightKg: 0,
        starRank: 1,
      });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_pickup" });
    }
    events.push({
      type: "pickup_collected",
      tick: nextTick,
      kind: p.kind,
      itemId: p.itemId,
      amount: p.amount,
    });
    if (!pickupsCloned) {
      nextPickups = dive.pickups.slice();
      pickupsCloned = true;
    }
    (nextPickups as DivePickup[])[i] = { ...p, collected: true };
  }

  // 11. Oxygen burn & depth-pressure damage
  const baseDrain = canDash
    ? TUNING.oxygen.dashDrainPerSec * (scooterActive ? TUNING.scooter.boostDrainMultiplier : 1)
    : isMoving
      ? TUNING.oxygen.swimDrainPerSec
      : TUNING.oxygen.idleDrainPerSec;
  const owDrainMult = diver.overweightTier === 2 ? TUNING.overweight.tier2DrainMultiplier : 1;
  diver.oxygen = Math.max(0, diver.oxygen - baseDrain * owDrainMult * dt);

  const pressure = evaluateDepthPressure(depthMeters, diver.safeDepthMeters);
  diver.pressureTier = pressure.tier;
  if (diver.pressureTier !== "safe") {
    diver.pressureTickAccumSec += dt;
    if (diver.pressureTickAccumSec >= TUNING.oxygen.pressureTickIntervalSec) {
      diver.pressureTickAccumSec -= TUNING.oxygen.pressureTickIntervalSec;
      const pDmg = pressure.damagePerTick;
      diver.oxygen = Math.max(0, diver.oxygen - pDmg);
      releaseHarpoonOnDamage(true);
      events.push({
        type: "diver_damaged",
        tick: nextTick,
        amount: pDmg,
        cause: "pressure",
        remainingOxygen: quantize(diver.oxygen),
      });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_warning", gain: pressure.crushingDepths ? 0.95 : 0.7 });
    }
  } else {
    diver.pressureTickAccumSec = 0;
  }

  const prevWarn = diver.warningLevel;
  diver.warningLevel = computeWarningLevel(diver.oxygen, diver.maxOxygen);
  if (diver.warningLevel !== prevWarn && diver.warningLevel !== "none") {
    events.push({
      type: "oxygen_warning",
      tick: nextTick,
      level: diver.warningLevel,
      oxygen: quantize(diver.oxygen),
    });
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_warning" });
  }

  // 12. Surface & Escape Pod extraction progress
  let exitReason: DiveExitReason = "active";
  const nearSurface =
    (depthMeters <= TUNING.world.surfaceExtractDepthMeters && input.interactHeld) ||
    (depthMeters <= TUNING.world.surfaceAutoUpDepthMeters && moveY < -0.55);
  if (nearSurface && !isStruggling) {
    diver.surfaceHoldSec += dt;
    if (diver.surfaceHoldSec >= TUNING.world.surfaceReturnHoldSec) {
      exitReason = "surfaced";
    }
  } else {
    diver.surfaceHoldSec = Math.max(0, diver.surfaceHoldSec - dt * 1.8);
  }

  const podR = TUNING.world.escapePodInteractRadius;
  for (let i = 0; i < nextEscapePods.length; i++) {
    const pod = nextEscapePods[i]!;
    const nearPod =
      input.interactHeld &&
      !isStruggling &&
      Math.abs(diver.x - pod.x) <= podR &&
      Math.abs(diver.y - pod.y) <= podR &&
      Math.hypot(diver.x - pod.x, diver.y - pod.y) <= podR;
    let holdProgressSec = pod.holdProgressSec;
    let activated = pod.activated;
    if (nearPod) {
      holdProgressSec += dt;
      if (holdProgressSec >= TUNING.world.escapePodHoldSec) {
        activated = true;
        exitReason = "escape_pod";
      }
    } else if (holdProgressSec > 0) {
      holdProgressSec = Math.max(0, holdProgressSec - dt * 1.6);
    }
    const qHold = quantize(holdProgressSec);
    if (activated !== pod.activated || qHold !== pod.holdProgressSec) {
      if (!podsCloned) {
        nextEscapePods = dive.escapePods.slice();
        podsCloned = true;
      }
      (nextEscapePods as DiveEscapePod[])[i] = { ...pod, activated, holdProgressSec: qHold };
    }
  }

  if (diver.oxygen <= 0 && exitReason === "active") {
    exitReason = "oxygen_depleted";
  }

  // Derive visible diver action state
  const keepTransient =
    (diver.action === "knife_slash" && diver.actionTicks < TUNING.knife.slashActionTicks) ||
    (diver.action === "hitstun" && diver.actionTicks < 14) ||
    (diver.action === "carving" && input.discardHeld && pickQuickReleaseBagItem(bag) !== null && exitReason === "active");
  if (!keepTransient) {
    let nextAction: DiverActionState = "idle";
    if (exitReason === "oxygen_depleted") nextAction = "blackout";
    else if (diver.surfaceHoldSec > 0.05) nextAction = "surfacing";
    else if (isStruggling) nextAction = "harpoon_struggle";
    else if (harpoon.phase !== "ready") nextAction = "harpoon_cast";
    else if (input.aimActive || (activeSlot === "harpoon" && input.primaryHeld)) nextAction = "aim";
    else if (canDash) nextAction = "dash";
    else if (isMoving) nextAction = "swim";
    if (nextAction !== diver.action) {
      diver.action = nextAction;
      diver.actionTicks = 0;
    }
  }

  for (let i = 0; i < creatures.length; i++) {
    const c = creatures[i]!;
    c.x = quantize(c.x);
    c.y = quantize(c.y);
    c.vx = quantize(c.vx);
    c.vy = quantize(c.vy);
  }
  const nextFirearm: EquippedFirearmState | null = firearm ? { ...firearm } : null;
  const nextDive: DiveState = {
    ...dive,
    elapsedTicks: dive.elapsedTicks + 1,
    depthMeters,
    maxDepthReachedMeters: quantize(maxDepthReachedMeters),
    currentZone,
    diver: {
      ...diver,
      x: quantize(diver.x),
      y: quantize(diver.y),
      vx: quantize(diver.vx),
      vy: quantize(diver.vy),
      aimAngleRad: quantize(diver.aimAngleRad),
      surfaceHoldSec: quantize(diver.surfaceHoldSec),
      oxygen: quantize(diver.oxygen),
      pressureTickAccumSec: quantize(diver.pressureTickAccumSec),
      weightKg: quantize(diver.weightKg),
      dodgeBurstTicks,
      dodgeCooldownTicks,
      shieldCooldownTicks,
    },
    activeSlot,
    harpoon: {
      ...harpoon,
      tipX: quantize(harpoon.tipX),
      tipY: quantize(harpoon.tipY),
      dirX: quantize(harpoon.dirX),
      dirY: quantize(harpoon.dirY),
      lengthUnits: quantize(harpoon.lengthUnits),
      maxRangeUnits: quantize(harpoon.maxRangeUnits),
      phaseTimerSec: quantize(harpoon.phaseTimerSec),
      struggle: harpoon.struggle
        ? {
            ...harpoon.struggle,
            gauge: quantize(harpoon.struggle.gauge),
            pointerPos: quantize(harpoon.struggle.pointerPos),
          }
        : null,
    },
    knifeCooldownTicks,
    primaryFirearm: nextFirearm,
    reserveFirearm: reserveFirearm ? { ...reserveFirearm } : null,
    bag,
    droneExtractionsRemaining,
    creatures,
    projectiles: liveProjectiles as DiveProjectile[],
    pickups: nextPickups,
    oxygenNodes: nextOxygenNodes,
    escapePods: nextEscapePods,
    nextEntityId,
    catchesCount,
    killsCount,
    exitReason,
  };

  const stateWithRng: SimState = {
    ...state,
    rngState: rng.getState(),
  };

  if (exitReason === "oxygen_depleted") {
    const nonGoldCount = bag.filter((item) => !isGoldLootItem(item) && !item.droneExtracted).length;
    if (nonGoldCount > 1) {
      // Hold dive snapshot frozen in blackout so the diver chooses 1 item to rescue
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_warning", gain: 0.95 });
      return {
        schemaVersion: stateWithRng.schemaVersion,
        tick: nextTick,
        seed: stateWithRng.seed,
        rngState: stateWithRng.rngState,
        phase: "dive",
        previousPhase: stateWithRng.previousPhase,
        day: stateWithRng.day,
        timeOfDay: stateWithRng.timeOfDay,
        weather: stateWithRng.weather,
        forecast: stateWithRng.forecast,
        nightDiveUsedToday: stateWithRng.nightDiveUsedToday,
        paused: false,
        hitstopTicks: 0,
        dive: {
          ...nextDive,
          diver: { ...nextDive.diver, vx: 0, vy: 0, oxygen: 0, action: "blackout", actionTicks: 0 },
          exitReason: "oxygen_depleted",
        },
        sushi: null,
        meta: stateWithRng.meta,
      };
    }
    return settleDiveExtraction(stateWithRng, nextDive, exitReason, nextTick, events);
  }

  if (exitReason !== "active") {
    return settleDiveExtraction(stateWithRng, nextDive, exitReason, nextTick, events);
  }

  return {
    schemaVersion: stateWithRng.schemaVersion,
    tick: nextTick,
    seed: stateWithRng.seed,
    rngState: stateWithRng.rngState,
    phase: "dive",
    previousPhase: stateWithRng.previousPhase,
    day: stateWithRng.day,
    timeOfDay: stateWithRng.timeOfDay,
    weather: stateWithRng.weather,
    forecast: stateWithRng.forecast,
    nightDiveUsedToday: stateWithRng.nightDiveUsedToday,
    paused: false,
    hitstopTicks,
    dive: nextDive,
    sushi: null,
    meta: stateWithRng.meta,
  };
}

/** Expose active gold carried in bag (for live HUD counter without duplicating fields). */
export function getDiveCarriedGold(dive: DiveState): number {
  let sum = 0;
  for (let i = 0; i < dive.bag.length; i++) {
    const item = dive.bag[i]!;
    if (isGoldLootItem(item)) sum += item.quantity;
  }
  return sum;
}
