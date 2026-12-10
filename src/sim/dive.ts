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
  type InputFrame,
  type OverweightTier,
  type OxygenWarningLevel,
  type PressureTier,
  type SimEvent,
  type SimState,
  type WeaponSlot,
} from "../contracts/index.js";
import {
  TUNING,
  deriveDiveStats,
  getFirearmById,
  getSpeciesById,
} from "../data/index.js";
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
} from "./weapons.js";
import { getShallowsObstacles, pointHitsObstacle, type ReefObstacle } from "./worldGen.js";

const SLOT_ORDER: readonly WeaponSlot[] = ["harpoon", "firearm", "knife"];

interface CircleBody {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

function resolveCircleObstacles(
  body: CircleBody,
  obstacles: readonly ReefObstacle[],
  halfW: number,
  maxD: number,
): boolean {
  let hit = false;
  if (body.x - body.radius < -halfW) {
    body.x = -halfW + body.radius;
    if (body.vx < 0) body.vx = 0;
    hit = true;
  } else if (body.x + body.radius > halfW) {
    body.x = halfW - body.radius;
    if (body.vx > 0) body.vx = 0;
    hit = true;
  }
  if (body.y < 0.25) {
    body.y = 0.25;
    if (body.vy < 0) body.vy = 0;
    hit = true;
  } else if (body.y + body.radius > maxD) {
    body.y = maxD - body.radius;
    if (body.vy > 0) body.vy = 0;
    hit = true;
  }

  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i]!;
    const closestX = clamp(body.x, o.x, o.x + o.width);
    const closestY = clamp(body.y, o.y, o.y + o.height);
    const dx = body.x - closestX;
    const dy = body.y - closestY;
    const distSq = dx * dx + dy * dy;
    if (distSq < body.radius * body.radius) {
      hit = true;
      if (distSq > 0.000001) {
        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const ny = dy / dist;
        const push = body.radius - dist;
        body.x += nx * push;
        body.y += ny * push;
        const vn = body.vx * nx + body.vy * ny;
        if (vn < 0) {
          body.vx -= vn * nx;
          body.vy -= vn * ny;
        }
      } else {
        const leftPen = Math.abs(body.x - o.x);
        const rightPen = Math.abs(o.x + o.width - body.x);
        const topPen = Math.abs(body.y - o.y);
        const botPen = Math.abs(o.y + o.height - body.y);
        const minPen = Math.min(leftPen, rightPen, topPen, botPen);
        if (minPen === topPen) body.y = o.y - body.radius;
        else if (minPen === botPen) body.y = o.y + o.height + body.radius;
        else if (minPen === leftPen) body.x = o.x - body.radius;
        else body.x = o.x + o.width + body.radius;
      }
    }
  }
  return hit;
}

function computePressureTier(depthMeters: number, safeDepthMeters: number): PressureTier {
  const over = depthMeters - safeDepthMeters;
  if (over <= 0) return "safe";
  if (over <= TUNING.oxygen.warningBufferMeters) return "warning";
  if (over <= TUNING.oxygen.dangerBufferMeters) return "danger";
  return "limit";
}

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

function degradeStar(star: CatchQualityStar, targetMax: CatchQualityStar): CatchQualityStar {
  return star < targetMax ? star : targetMax;
}

function sumBagWeightKg(bag: readonly DiveLootItem[]): number {
  let total = 0;
  for (let i = 0; i < bag.length; i++) {
    const item = bag[i]!;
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

export function stepDive(
  state: SimState,
  dive: DiveState,
  input: InputFrame,
  nextTick: number,
  events: SimEvent[],
): Omit<SimState, "stateHash"> {
  const dt = SIM_FIXED_DT;
  const rng = new DeterministicRng(state.rngState);
  const stats = deriveDiveStats(state.meta.gear);
  const halfW = dive.worldWidthUnits * 0.5;
  const maxD = dive.worldMaxDepthMeters;
  const obstacles = getShallowsObstacles(dive.layoutSeed);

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

  const bag: DiveLootItem[] = [...dive.bag];
  const creatures = dive.creatures.map((c) => ({ ...c }));
  const projectiles = dive.projectiles.map((p) => ({ ...p }));
  const pickups = dive.pickups.map((p) => ({ ...p }));
  const oxygenNodes = dive.oxygenNodes.map((n) => ({ ...n }));
  const escapePods = dive.escapePods.map((p) => ({ ...p }));
  const isStruggling = harpoon.phase === "struggle" && harpoon.struggle !== null;

  // 1. Weapon slot swap (disabled during active reel struggle)
  if (input.weaponSwapPressed && harpoon.phase === "ready") {
    const idx = SLOT_ORDER.indexOf(activeSlot);
    activeSlot = SLOT_ORDER[(idx + 1) % SLOT_ORDER.length]!;
    harpoon.phaseTimerSec = 0;
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.5 });
  }

  // 2. Aim orientation
  const moveLenRaw = Math.hypot(input.moveX, input.moveY);
  const moveX = moveLenRaw > 1 ? input.moveX / moveLenRaw : moveLenRaw > 0.04 ? input.moveX : 0;
  const moveY = moveLenRaw > 1 ? input.moveY / moveLenRaw : moveLenRaw > 0.04 ? input.moveY : 0;
  const isMoving = Math.hypot(moveX, moveY) > 0.05;

  const aimLen = Math.hypot(input.aimX, input.aimY);
  if (aimLen > 0.15 && (input.aimActive || input.primaryHeld || input.primaryPressed)) {
    diver.aimAngleRad = Math.atan2(input.aimY / aimLen, input.aimX / aimLen);
    diver.facing = input.aimX >= 0 ? 1 : -1;
  } else if (isMoving && !isStruggling) {
    diver.facing = Math.abs(moveX) > 0.05 ? (moveX >= 0 ? 1 : -1) : diver.facing;
    if (!input.aimActive) {
      diver.aimAngleRad = Math.atan2(moveY, moveX);
    }
  }

  // 3. Underwater swim kinematics (acceleration + smooth hydrodynamic drag + currents)
  if (diver.invulnTicks > 0) diver.invulnTicks -= 1;
  if (diver.hitFreezeTicks > 0) diver.hitFreezeTicks -= 1;
  diver.actionTicks += 1;

  const owMult =
    diver.overweightTier === 2
      ? TUNING.overweight.tier2SpeedMultiplier
      : diver.overweightTier === 1
        ? TUNING.overweight.tier1SpeedMultiplier
        : 1;
  const canDash = input.dashHeld && isMoving && !isStruggling && !input.aimActive && harpoon.phase === "ready";
  diver.dashActive = canDash;
  const dashMult = canDash ? TUNING.diver.dashSpeedMultiplier : 1;
  const aimMult = (input.aimActive || (activeSlot === "harpoon" && input.primaryHeld && harpoon.phase === "ready")) ? TUNING.diver.aimSpeedMultiplier : 1;
  const maxSpeed = isStruggling ? 0.9 : TUNING.diver.baseSwimSpeed * owMult * dashMult * aimMult;

  if (diver.hitFreezeTicks === 0 && isMoving && !isStruggling) {
    const targetVx = moveX * maxSpeed;
    const targetVy = moveY * maxSpeed;
    const accelStep = TUNING.diver.swimAccel * (canDash ? 1.35 : 1) * dt;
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
  resolveCircleObstacles(diver, obstacles, halfW, maxD);

  const depthMeters = clamp(quantize(diver.y), 0, maxD);
  const maxDepthReachedMeters = Math.max(dive.maxDepthReachedMeters, depthMeters);

  // Dash bubble SFX cadence
  if (canDash && dive.elapsedTicks % 18 === 0) {
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_dash_burst", gain: 0.45 });
  }

  // Helper to deposit caught fish/fillet into diver's bag and update weight tier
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

  // Helper to complete capture of a creature
  const captureCreature = (c: (typeof creatures)[number], starRank: CatchQualityStar): void => {
    c.aiState = "dead";
    c.hp = 0;
    catchesCount += 1;
    addLootToBag({
      kind: "fish_whole",
      itemId: c.speciesId,
      speciesId: c.speciesId,
      quantity: 1,
      unitWeightKg: c.weightKg,
      starRank,
    });
    events.push({
      type: "creature_captured",
      tick: nextTick,
      creatureId: c.id,
      speciesId: c.speciesId,
      starRank,
      weightKg: c.weightKg,
    });
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_catch_confirm" });
  };

  // Helper to defeat a creature via lethal blade/bullet damage
  const defeatCreatureByDamage = (c: (typeof creatures)[number], starCap: CatchQualityStar): void => {
    const spec = getSpeciesById(c.speciesId);
    const carvable = (spec?.carvableCount ?? 0) > 0;
    c.hp = 0;
    killsCount += 1;
    if (carvable) {
      c.aiState = "carvable";
      c.vx = 0;
      c.vy = 0;
      c.potentialStar = degradeStar(c.potentialStar, starCap);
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
      const awardedStar = degradeStar(c.potentialStar, starCap);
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
        harpoon.phaseTimerSec = Math.min(TUNING.harpoon.maxChargeSec, harpoon.phaseTimerSec + dt);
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
      // Check creature collision along tip
      for (let i = 0; i < creatures.length; i++) {
        const c = creatures[i]!;
        if (c.aiState === "dead" || c.aiState === "carvable") continue;
        const dist = Math.hypot(harpoon.tipX - c.x, harpoon.tipY - c.y);
        if (dist <= c.radius + TUNING.harpoon.hitRadius) {
          const spec = getSpeciesById(c.speciesId);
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
          c.hp = Math.max(0, c.hp - harpoon.damage);
          applyHarpoonTipOnHit(harpoon.tip, state.meta.gear, c, creatures, nextTick, events, defeatCreatureByDamage);
          alertNearbyPassiveFish(creatures, c.x, c.y, TUNING.combat.creatureAlertRadius);

          if (spec?.isApexPredator) {
            // Large shark takes harpoon piercing damage without getting tether-reeled alive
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
              defeatCreatureByDamage(c, 3);
            }
            harpoon.phase = "retracting";
            harpoon.phaseTimerSec = 0;
          } else if (c.hp <= 0) {
            // Clean one-shot harpoon takedown preserves 3-star rank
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
          } else {
            // Hooked alive -> brief freeze then interactive tether-reel struggle QTE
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
          }
          break;
        }
      }
    }
  } else if (harpoon.phase === "hooked") {
    const target = creatures.find((c) => c.id === harpoon.hookedCreatureId);
    if (!target || target.aiState === "dead") {
      harpoon.phase = "retracting";
      harpoon.hookedCreatureId = null;
    } else {
      harpoon.tipX = target.x;
      harpoon.tipY = target.y;
      harpoon.phaseTimerSec -= dt;
      if (harpoon.phaseTimerSec <= 0) {
        const spec = getSpeciesById(target.speciesId);
        const baseDrain = spec?.qteDrainPerSec ?? 22;
        const drain = baseDrain * getHarpoonQteDrainScale(harpoon.tip, target.shockTicks, target.stunTicks, state.meta.gear);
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
    if (!target || target.aiState === "dead") {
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
        // Won reel struggle — fast clean struggle preserves 3★, prolonged fight settles at 2★
        if (qte.elapsedTicks > 150) {
          target.potentialStar = degradeStar(target.potentialStar, 2);
        }
        harpoon.phase = "reeling";
        harpoon.struggle = null;
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_reel" });
      } else if (qte.gauge <= 0 || qte.elapsedTicks >= TUNING.harpoon.qteTimeoutTicks || input.cancelPressed) {
        // Fish breaks loose and flees
        const spec = getSpeciesById(target.speciesId);
        const fleeSpeed = spec?.fleeSpeed ?? 5.5;
        target.aiState = "flee";
        target.stateTicks = TUNING.combat.creatureFleeDurationTicks;
        target.vx = (dx / dist) * fleeSpeed;
        target.vy = (dy / dist) * fleeSpeed;
        target.facing = target.vx >= 0 ? 1 : -1;
        target.potentialStar = degradeStar(target.potentialStar, 2);
        harpoon.phase = "retracting";
        harpoon.hookedCreatureId = null;
        harpoon.struggle = null;
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 0.65 });
      }
    }
  } else if (harpoon.phase === "reeling") {
    const target = creatures.find((c) => c.id === harpoon.hookedCreatureId);
    if (!target || target.aiState === "dead") {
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

      c.hp = Math.max(0, c.hp - stats.knifeDamage);
      c.potentialStar = degradeStar(c.potentialStar, 1);
      hitstopTicks = Math.max(hitstopTicks, TUNING.knife.hitstopTicks);
      if (dist > 0.001) {
        c.vx += (dx / dist) * TUNING.knife.knockbackSpeed;
        c.vy += (dy / dist) * TUNING.knife.knockbackSpeed;
      }
      if (c.behavior === "aggressive_pursuit" || c.behavior === "territorial") {
        c.aggroTargetActive = true;
      } else {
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

  // 7. Projectiles step & hit detection
  const liveProjectiles: DiveProjectile[] = [];
  for (let i = 0; i < projectiles.length; i++) {
    const p = projectiles[i]!;
    p.remainingTicks -= 1;
    if (p.remainingTicks <= 0) {
      if (p.owner === "diver" && p.statusKind === "net") {
        triggerNetBurst(p, creatures, nextTick, events);
      }
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (
      Math.abs(p.x) > halfW ||
      p.y < 0 ||
      p.y > maxD ||
      pointHitsObstacle(p.x, p.y, p.radius, obstacles)
    ) {
      continue;
    }

    let consumed = false;
    if (p.owner === "diver") {
      for (let j = 0; j < creatures.length; j++) {
        const c = creatures[j]!;
        if (c.aiState === "dead" || c.aiState === "carvable") continue;
        if (Math.hypot(p.x - c.x, p.y - c.y) <= c.radius + p.radius) {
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
          c.potentialStar = degradeStar(c.potentialStar, 2);
          hitstopTicks = Math.max(hitstopTicks, TUNING.firearm.hitstopTicks);
          if (c.behavior === "aggressive_pursuit" || c.behavior === "territorial" || c.behavior === "ambush") {
            c.aggroTargetActive = true;
          } else {
            c.aiState = "flee";
            c.stateTicks = TUNING.combat.creatureFleeDurationTicks;
          }
          if (c.hp <= 0) {
            defeatCreatureByDamage(c, 2);
          } else {
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_hit", gain: 0.65 });
          }
          consumed = true;
          break;
        }
      }
    }
    if (!consumed) {
      liveProjectiles.push({
        ...p,
        x: quantize(p.x),
        y: quantize(p.y),
      });
    }
  }

  // 7b. Proximity interact live-capture for tranquilized or netted fauna (guaranteed 3★)
  if (input.interactPressed && !isStruggling) {
    collectSubduedCreaturesNearDiver(diver.x, diver.y, TUNING.world.pickupCollectRadius, creatures, captureCreature);
  }

  // 8. Creature AI & predator telegraph / charge / contact damage
  for (let i = 0; i < creatures.length; i++) {
    const c = creatures[i]!;
    if (c.aiState === "dead") continue;
    if (c.shockTicks > 0) c.shockTicks -= 1;
    if (c.stunTicks > 0) c.stunTicks -= 1;
    if (stepCreatureVenomDot(c, state.meta.gear, nextTick, events, defeatCreatureByDamage)) continue;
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
    const patrolSpeed = spec?.patrolSpeed ?? 2.2;
    const fleeSpeed = spec?.fleeSpeed ?? 5.0;
    const dxToDiver = diver.x - c.x;
    const dyToDiver = diver.y - c.y;
    const distToDiver = Math.hypot(dxToDiver, dyToDiver);
    const speedScale = c.shockTicks > 0 ? 0.45 : 1;

    if (c.aiState === "patrol") {
      c.stateTicks += 1;
      const swayRange = spec?.isApexPredator ? 12.0 : 5.5;
      const dxHome = c.x - c.patrolOriginX;
      if (dxHome > swayRange) c.facing = -1;
      else if (dxHome < -swayRange) c.facing = 1;
      else if (rng.nextFloat() < 0.004) c.facing = c.facing === 1 ? -1 : 1;

      const desiredVx = c.facing * patrolSpeed * speedScale;
      const waveFreq = spec?.isApexPredator ? 0.035 : 0.06;
      const waveAmp = c.speciesId === "glass_jelly" ? 1.15 : 0.65;
      const homePullY = clamp((c.patrolOriginY - c.y) * 0.7, -1.2, 1.2);
      const desiredVy = (Math.sin(c.stateTicks * waveFreq + c.id) * waveAmp + homePullY) * speedScale;
      c.vx += (desiredVx - c.vx) * 0.08;
      c.vy += (desiredVy - c.vy) * 0.08;

      if (c.behavior === "skittish") {
        const spookDist = diver.dashActive ? 7.8 : 4.6;
        if (distToDiver < spookDist) {
          c.aiState = "flee";
          c.stateTicks = TUNING.combat.creatureFleeDurationTicks;
        }
      } else if (c.behavior === "aggressive_pursuit") {
        if (distToDiver < TUNING.combat.sharkAggroRadius || c.aggroTargetActive) {
          c.aggroTargetActive = true;
          if (distToDiver > TUNING.combat.sharkDeaggroRadius) {
            c.aggroTargetActive = false;
          } else if (distToDiver <= 9.2 && distToDiver > 0.1) {
            // Unmistakable telegraph wind-up before lunging
            c.aiState = "telegraph";
            c.stateTicks = TUNING.combat.sharkTelegraphTicks;
            c.vx = (dxToDiver / distToDiver) * 0.01;
            c.vy = (dyToDiver / distToDiver) * 0.01;
            c.facing = dxToDiver >= 0 ? 1 : -1;
            events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_warning", gain: 0.55 });
          } else if (distToDiver > 0.1) {
            const stalkSpeed = patrolSpeed * 1.48 * speedScale;
            c.vx += ((dxToDiver / distToDiver) * stalkSpeed - c.vx) * 0.09;
            c.vy += ((dyToDiver / distToDiver) * stalkSpeed - c.vy) * 0.09;
            c.facing = dxToDiver >= 0 ? 1 : -1;
          }
        }
      } else if (c.behavior === "territorial" || c.behavior === "ambush") {
        const aggroR =
          c.behavior === "territorial"
            ? TUNING.combat.territorialAggroRadius
            : TUNING.combat.ambushAggroRadius;
        if ((distToDiver < aggroR || (c.aggroTargetActive && distToDiver < aggroR * 1.45)) && distToDiver > 0.1) {
          c.aggroTargetActive = true;
          c.aiState = "telegraph";
          c.stateTicks =
            c.behavior === "territorial"
              ? TUNING.combat.territorialTelegraphTicks
              : TUNING.combat.ambushTelegraphTicks;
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
      // Track aim gently for the first 55% of telegraph, then lock lane cleanly so player can dodge!
      const totalTicks =
        c.behavior === "aggressive_pursuit"
          ? TUNING.combat.sharkTelegraphTicks
          : c.behavior === "territorial"
            ? TUNING.combat.territorialTelegraphTicks
            : TUNING.combat.ambushTelegraphTicks;
      if (c.stateTicks > totalTicks * 0.45 && distToDiver > 0.1) {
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
              : TUNING.combat.ambushChargeSpeed) * speedScale;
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
        c.stateTicks =
          c.behavior === "aggressive_pursuit"
            ? TUNING.combat.sharkBiteCooldownTicks
            : TUNING.combat.biteCooldownTicks;
      }
    } else if (c.aiState === "bite_cooldown") {
      c.stateTicks -= 1;
      c.vx = approachZero(c.vx, 7.5, dt);
      c.vy = approachZero(c.vy, 7.5, dt);
      if (c.stateTicks <= 0) {
        c.aiState = "patrol";
        c.stateTicks = 0;
      }
    }

    if (c.aiState !== "telegraph") {
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      const minY = spec?.isApexPredator ? 12 : 1.6;
      const bumped = resolveCircleObstacles(c, obstacles, halfW - 0.5, maxD - 0.4);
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

    // Contact damage to diver (aggressive lunge / venomous jelly)
    const contactDamage = spec?.contactDamage ?? 0;
    const canHurt =
      contactDamage > 0 &&
      (c.speciesId === "glass_jelly" || c.aiState === "charge" || (spec?.isApexPredator && c.aiState === "patrol"));
    if (canHurt && diver.invulnTicks === 0) {
      const hitDist = Math.hypot(diver.x - c.x, diver.y - c.y);
      if (hitDist <= diver.radius + c.radius * 0.85) {
        diver.oxygen = Math.max(0, diver.oxygen - contactDamage);
        diver.invulnTicks = TUNING.diver.invulnTicks;
        diver.hitFreezeTicks = TUNING.diver.hitFreezeTicks;
        diver.action = "hitstun";
        diver.actionTicks = 0;
        hitstopTicks = Math.max(hitstopTicks, 5);
        const nx = hitDist > 0.001 ? (diver.x - c.x) / hitDist : c.facing;
        const ny = hitDist > 0.001 ? (diver.y - c.y) / hitDist : -0.4;
        diver.vx = nx * TUNING.diver.knockbackSpeed;
        diver.vy = ny * TUNING.diver.knockbackSpeed;
        if (c.aiState === "charge") {
          c.aiState = "bite_cooldown";
          c.stateTicks =
            c.behavior === "aggressive_pursuit"
              ? TUNING.combat.sharkBiteCooldownTicks
              : TUNING.combat.biteCooldownTicks;
        }
        events.push({
          type: "diver_damaged",
          tick: nextTick,
          amount: contactDamage,
          cause: "creature",
          remainingOxygen: quantize(diver.oxygen),
        });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_diver_hit" });
      }
    }
  }

  // 9. Oxygen refill clams
  const nextOxygenNodes: DiveOxygenNode[] = oxygenNodes.map((node) => {
    let cooldownTicks = Math.max(0, node.cooldownTicks - 1);
    const dist = Math.hypot(diver.x - node.x, diver.y - node.y);
    if (cooldownTicks === 0 && dist <= TUNING.world.clamInteractRadius && diver.oxygen < diver.maxOxygen - 0.5) {
      const before = diver.oxygen;
      diver.oxygen = Math.min(diver.maxOxygen, diver.oxygen + node.refillAmount);
      const gained = quantize(diver.oxygen - before);
      cooldownTicks = TUNING.world.clamCooldownTicks;
      events.push({
        type: "oxygen_refilled",
        tick: nextTick,
        amount: gained,
        oxygen: quantize(diver.oxygen),
      });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_refill" });
    }
    return { ...node, cooldownTicks };
  });

  // 10. Pickups (ammo crate, salvage/weapon crate, O2 canister, shock harpoon tip, sunken gold)
  let nextGear = state.meta.gear;
  const nextPickups: DivePickup[] = pickups.map((p) => {
    if (p.collected) return p;
    if (Math.hypot(diver.x - p.x, diver.y - p.y) > TUNING.world.pickupCollectRadius) return p;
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
    } else if (p.kind === "ammo_box" && firearm) {
      firearm.reserveAmmo += p.amount;
      firearm.ammoInMag = firearm.magCapacity;
      firearm.reloadTicks = 0;
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_pickup" });
    } else if (p.kind === "harpoon_tip") {
      harpoon.tip = "shock";
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy", gain: 0.7 });
    } else if (p.kind === "weapon_crate") {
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
      if (!nextGear.ownedFirearmIds.includes(crateDef.id)) {
        nextGear = {
          ...nextGear,
          ownedFirearmIds: [...nextGear.ownedFirearmIds, crateDef.id],
          equippedFirearmId: crateDef.id,
        };
      }
      addLootToBag({
        kind: "material",
        itemId: "gold_coins",
        speciesId: null,
        quantity: p.amount,
        unitWeightKg: 0,
        starRank: 1,
      });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_upgrade_buy" });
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
    return { ...p, collected: true };
  });

  // 11. Oxygen burn & depth-pressure damage
  const baseDrain = canDash
    ? TUNING.oxygen.dashDrainPerSec
    : isMoving
      ? TUNING.oxygen.swimDrainPerSec
      : TUNING.oxygen.idleDrainPerSec;
  const owDrainMult = diver.overweightTier === 2 ? TUNING.overweight.tier2DrainMultiplier : 1;
  diver.oxygen = Math.max(0, diver.oxygen - baseDrain * owDrainMult * dt);

  diver.pressureTier = computePressureTier(depthMeters, diver.safeDepthMeters);
  if (diver.pressureTier !== "safe") {
    diver.pressureTickAccumSec += dt;
    if (diver.pressureTickAccumSec >= TUNING.oxygen.pressureTickIntervalSec) {
      diver.pressureTickAccumSec -= TUNING.oxygen.pressureTickIntervalSec;
      const pDmg =
        diver.pressureTier === "limit"
          ? TUNING.oxygen.limitDepthDamage
          : diver.pressureTier === "danger"
            ? TUNING.oxygen.dangerDepthDamage
            : TUNING.oxygen.warningDepthDamage;
      diver.oxygen = Math.max(0, diver.oxygen - pDmg);
      events.push({
        type: "diver_damaged",
        tick: nextTick,
        amount: pDmg,
        cause: "pressure",
        remainingOxygen: quantize(diver.oxygen),
      });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_warning", gain: 0.7 });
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

  const nextEscapePods: DiveEscapePod[] = escapePods.map((pod) => {
    const nearPod =
      Math.hypot(diver.x - pod.x, diver.y - pod.y) <= TUNING.world.escapePodInteractRadius &&
      input.interactHeld &&
      !isStruggling;
    let holdProgressSec = pod.holdProgressSec;
    let activated = pod.activated;
    if (nearPod) {
      holdProgressSec += dt;
      if (holdProgressSec >= TUNING.world.escapePodHoldSec) {
        activated = true;
        exitReason = "escape_pod";
      }
    } else {
      holdProgressSec = Math.max(0, holdProgressSec - dt * 1.6);
    }
    return { ...pod, activated, holdProgressSec: quantize(holdProgressSec) };
  });

  if (diver.oxygen <= 0 && exitReason === "active") {
    exitReason = "oxygen_depleted";
  }

  // Derive visible diver action state
  const keepTransient =
    (diver.action === "knife_slash" && diver.actionTicks < TUNING.knife.slashActionTicks) ||
    (diver.action === "hitstun" && diver.actionTicks < 14);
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

  const nextFirearm: EquippedFirearmState | null = firearm ? { ...firearm } : null;
  const nextDive: DiveState = {
    ...dive,
    elapsedTicks: dive.elapsedTicks + 1,
    depthMeters,
    maxDepthReachedMeters: quantize(maxDepthReachedMeters),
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
    bag,
    creatures: creatures.map((c) => ({
      ...c,
      x: quantize(c.x),
      y: quantize(c.y),
      vx: quantize(c.vx),
      vy: quantize(c.vy),
    })),
    projectiles: liveProjectiles,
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
    meta: nextGear === state.meta.gear ? state.meta : { ...state.meta, gear: nextGear },
  };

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
