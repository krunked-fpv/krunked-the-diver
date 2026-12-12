/**
 * Pure deterministic multi-phase underwater boss definitions and state machine
 * for the three flagship Blue Hole Depths cavern bosses:
 *   1. Giant Squid (boss_giant_squid) — tentacle sweep + lingering ink cloud -> flared glowing eye weak point.
 *   2. Wolf Eel (boss_wolf_eel) — bite lunge, burrow ambush, and vortex suction (resist at cavern anchors) -> exposed tail weak point.
 *   3. Mantis Shrimp (boss_mantis_shrimp) — armored frontal carapace + cavitation shockwave punch + hanging wrecking-ball pulley stun.
 *
 * ZERO DOM, ZERO browser/Node globals, ZERO Math.random().
 * Encodes boss phase memory & attack cycle inside frozen DiveCreature.sleepGauge
 * and Mantis Shrimp pulley winch cooldown above 999 inside DiveCreature.sleepMaxGauge
 * so the canonical Wave 0 contract and FNV-1a state hashing remain unchanged.
 */
import {
  SIM_FIXED_DT,
  type DiveCreature,
  type DiveProjectile,
  type DiveState,
  type GearLevels,
  type SimEvent,
} from "../contracts/index.js";
import { getSpeciesById } from "../data/index.js";
import { clamp, quantize } from "./prng.js";
import { pointHitsObstacle, resolveCircleObstacles, type ReefObstacle } from "./worldGen.js";

export type BossId = "boss_giant_squid" | "boss_wolf_eel" | "boss_mantis_shrimp";
export type BossPhase = 1 | 2 | 3;
export type BossAttackKind =
  | "tentacle_sweep"
  | "ink_cloud"
  | "bite_lunge"
  | "burrow_lunge"
  | "suction_pull"
  | "shockwave_punch"
  | "shell_slam";

export interface BossAnchorPoint {
  readonly id: number;
  readonly x: number;
  readonly y: number;
}

/** Twin bolted iron anchor rings recessed inside the open Wolf Eel Fang Den (x in [-12, 28.8]). */
export const WOLF_EEL_ANCHORS: readonly BossAnchorPoint[] = Object.freeze([
  { id: 1, x: 3.5, y: 203.2 },
  { id: 2, x: 23.5, y: 203.2 },
]);
export const WOLF_EEL_ANCHOR_RADIUS = 2.75 as const;
export const WOLF_EEL_SUCTION_ACCEL = 28 as const;
export const WOLF_EEL_SUCTION_DURATION_TICKS = 90 as const;
export const WOLF_EEL_EXPOSED_TAIL_TICKS = 110 as const;

/** Post-Mantis Shrimp seabed escape pod coordinates spawned upon boss defeat. */
export const MANTIS_SEABED_POD_POS = Object.freeze({ x: 0, y: 248 });

/** Repeatable boss Bounty respawn cooldown in in-game days after a clear. */
export const BOSS_RESPAWN_COOLDOWN_DAYS = 3 as const;

export function bossDefeatDayKey(bossId: BossId): string {
  return `boss_clear:${bossId}`;
}

/** Returns the day number on which this boss was last defeated (0 if never defeated). */
export function getBossLastDefeatDay(
  gear: Pick<GearLevels, "weaponBlueprints">,
  bossId: BossId,
): number {
  const raw = gear.weaponBlueprints[bossDefeatDayKey(bossId)];
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.floor(raw);
}

/** True when the boss has never been defeated OR its repeatable Bounty cooldown has elapsed. */
export function isBossAvailableOnDay(
  gear: Pick<GearLevels, "weaponBlueprints">,
  bossId: BossId,
  day: number,
): boolean {
  const lastDay = getBossLastDefeatDay(gear, bossId);
  if (lastDay <= 0) return true;
  return day >= lastDay + BOSS_RESPAWN_COOLDOWN_DAYS;
}

/** Remaining in-game days until a defeated boss returns as a repeatable Bounty (0 if active now). */
export function getBossCooldownDaysRemaining(
  gear: Pick<GearLevels, "weaponBlueprints">,
  bossId: BossId,
  day: number,
): number {
  const lastDay = getBossLastDefeatDay(gear, bossId);
  if (lastDay <= 0) return 0;
  return Math.max(0, lastDay + BOSS_RESPAWN_COOLDOWN_DAYS - day);
}

/** Overhead hanging wrecking-ball pulley mounted inside the Mantis Shrimp Basalt Amphitheater. */
export const MANTIS_PULLEY = Object.freeze({
  x: 0,
  y: 239.7,
  ceilingY: 234.0,
  dropFloorY: 253.5,
  interactRadius: 3.1,
  hitRadius: 1.35,
  blastHalfWidth: 5.2,
  damage: 85,
  stunTicks: 175,
  cooldownTicks: 320,
  baseSleepMax: 999,
});

export interface MantisPulleyState {
  readonly x: number;
  readonly y: number;
  readonly ready: boolean;
  readonly cooldownTicks: number;
  readonly maxCooldownTicks: number;
  readonly ballY: number;
}

export function getWolfEelAnchors(): readonly BossAnchorPoint[] {
  return WOLF_EEL_ANCHORS;
}

export function findNearbyWolfEelAnchor(
  x: number,
  y: number,
  rangeMultiplier = 1,
): BossAnchorPoint | null {
  const radius = WOLF_EEL_ANCHOR_RADIUS * Math.max(1, rangeMultiplier);
  for (let i = 0; i < WOLF_EEL_ANCHORS.length; i++) {
    const anchor = WOLF_EEL_ANCHORS[i]!;
    if (Math.hypot(x - anchor.x, y - anchor.y) <= radius) {
      return anchor;
    }
  }
  return null;
}

export function isDiverAnchoredAgainstWolfEel(
  diver: { readonly x: number; readonly y: number },
  interactHeld: boolean,
  rangeMultiplier = 1,
): boolean {
  return interactHeld && findNearbyWolfEelAnchor(diver.x, diver.y, rangeMultiplier) !== null;
}

export function getMantisPulleyState(
  boss: Pick<DiveCreature, "speciesId" | "sleepMaxGauge">,
): MantisPulleyState {
  const cooldownTicks =
    boss.speciesId === "boss_mantis_shrimp"
      ? Math.max(0, Math.round(boss.sleepMaxGauge - MANTIS_PULLEY.baseSleepMax))
      : 0;
  const ready = cooldownTicks === 0;
  const restY = MANTIS_PULLEY.y + 1.1;
  let ballY = restY;
  if (!ready) {
    const elapsed = MANTIS_PULLEY.cooldownTicks - cooldownTicks;
    if (elapsed <= 18) {
      const t = elapsed / 18;
      ballY = restY + (MANTIS_PULLEY.dropFloorY - restY) * (t * t);
    } else if (elapsed <= 50) {
      ballY = MANTIS_PULLEY.dropFloorY;
    } else {
      const hoistT = (elapsed - 50) / (MANTIS_PULLEY.cooldownTicks - 50);
      ballY = MANTIS_PULLEY.dropFloorY + (restY - MANTIS_PULLEY.dropFloorY) * hoistT;
    }
  }
  return {
    x: MANTIS_PULLEY.x,
    y: MANTIS_PULLEY.y,
    ready,
    cooldownTicks,
    maxCooldownTicks: MANTIS_PULLEY.cooldownTicks,
    ballY: quantize(ballY),
  };
}

export function triggerMantisPulley(
  boss: MutableBossCreature,
  nextTick: number,
  events: SimEvent[],
): { readonly triggered: boolean; readonly hitBoss: boolean; readonly defeated: boolean } {
  if (
    boss.speciesId !== "boss_mantis_shrimp" ||
    boss.aiState === "dead" ||
    boss.aiState === "carvable" ||
    boss.sleepMaxGauge > MANTIS_PULLEY.baseSleepMax
  ) {
    return { triggered: false, hitBoss: false, defeated: false };
  }
  boss.sleepMaxGauge = MANTIS_PULLEY.baseSleepMax + MANTIS_PULLEY.cooldownTicks;
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_harpoon_deflect", gain: 1.0 });
  events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_dash_burst", gain: 0.98 });

  const inDropColumn =
    Math.abs(boss.x - MANTIS_PULLEY.x) <= boss.radius + MANTIS_PULLEY.blastHalfWidth &&
    boss.y >= MANTIS_PULLEY.y - 1.0 &&
    boss.y <= MANTIS_PULLEY.dropFloorY + 3.0;
  if (!inDropColumn) {
    return { triggered: true, hitBoss: false, defeated: false };
  }

  boss.hp = Math.max(0, boss.hp - MANTIS_PULLEY.damage);
  boss.aggroTargetActive = true;
  const phase = getBossPhase(boss.hp, boss.maxHp);
  const nextCycle = (getBossAttackCycle(boss.sleepGauge) + 1) % 4;
  boss.sleepGauge = encodeBossMeta(phase, nextCycle);
  boss.aiState = "stunned";
  boss.stunTicks = MANTIS_PULLEY.stunTicks;
  boss.stateTicks = MANTIS_PULLEY.stunTicks;
  boss.vx = 0;
  boss.vy = 0;
  events.push({
    type: "harpoon_hit",
    tick: nextTick,
    creatureId: boss.id,
    damage: MANTIS_PULLEY.damage,
    hooked: false,
  });
  return { triggered: true, hitBoss: true, defeated: boss.hp <= 0 };
}

export interface BossDefinition {
  readonly id: BossId;
  readonly name: string;
  readonly title: string;
  readonly lairName: string;
  readonly lairAnchorX: number;
  readonly lairAnchorY: number;
  readonly lairMinX: number;
  readonly lairMaxX: number;
  readonly lairMinY: number;
  readonly lairMaxY: number;
  readonly aggroRadius: number;
  readonly deaggroRadius: number;
  readonly weakPointHint: string;
  readonly trophyItemId: string;
  readonly trophyName: string;
  readonly trophyWeightKg: number;
  readonly trophyBonusGold: number;
  readonly armoredFront: boolean;
}

export const BOSS_DEFINITIONS: readonly BossDefinition[] = Object.freeze([
  {
    id: "boss_giant_squid",
    name: "Giant Squid",
    title: "Monarch of the Ink Grotto",
    lairName: "Ink Grotto",
    lairAnchorX: -15.5,
    lairAnchorY: 158.5,
    lairMinX: -26.2,
    lairMaxX: 6.5,
    lairMinY: 152,
    lairMaxY: 166,
    aggroRadius: 19.0,
    deaggroRadius: 28.0,
    weakPointHint: "DODGE TENTACLES & INK · STRIKE GLOWING EYE",
    trophyItemId: "kraken_eye_tentacle",
    trophyName: "Kraken Eye Tentacle",
    trophyWeightKg: 3.2,
    trophyBonusGold: 260,
    armoredFront: false,
  },
  {
    id: "boss_wolf_eel",
    name: "Wolf Eel",
    title: "Stalker of the Fang Den",
    lairName: "Fang Den",
    lairAnchorX: 15.5,
    lairAnchorY: 201.5,
    lairMinX: -6.5,
    lairMaxX: 26.2,
    lairMinY: 195,
    lairMaxY: 209,
    aggroRadius: 19.0,
    deaggroRadius: 28.0,
    weakPointHint: "HOLD SPACE AT ANCHOR IN SUCTION · STRIKE EXPOSED TAIL",
    trophyItemId: "wolf_eel_fang_crown",
    trophyName: "Wolf Eel Fang Crown",
    trophyWeightKg: 3.0,
    trophyBonusGold: 320,
    armoredFront: false,
  },
  {
    id: "boss_mantis_shrimp",
    name: "Mantis Shrimp",
    title: "Colossus of the Abyss Floor",
    lairName: "Basalt Amphitheater",
    lairAnchorX: 0,
    lairAnchorY: 244.5,
    lairMinX: -25.8,
    lairMaxX: 25.8,
    lairMinY: 236,
    lairMaxY: 255.5,
    aggroRadius: 21.0,
    deaggroRadius: 31.0,
    weakPointHint: "ARMORED FRONT · DROP PULLEY LATCH OR FLANK REAR",
    trophyItemId: "mantis_prism_gauntlet",
    trophyName: "Prismatic Crusher Claw",
    trophyWeightKg: 3.5,
    trophyBonusGold: 400,
    armoredFront: true,
  },
]);

export const BOSS_BY_ID: ReadonlyMap<string, BossDefinition> = new Map(
  BOSS_DEFINITIONS.map((b) => [b.id, b]),
);

const TROPHY_BY_ITEM_ID: ReadonlyMap<string, BossDefinition> = new Map(
  BOSS_DEFINITIONS.map((b) => [b.trophyItemId, b]),
);

export const BOSS_PHASE_TWO_RATIO = 0.66 as const;
export const BOSS_PHASE_THREE_RATIO = 0.33 as const;

export function getBossDefinition(speciesId: string): BossDefinition | undefined {
  return BOSS_BY_ID.get(speciesId);
}

export function getBossTrophyDefinition(itemId: string): BossDefinition | undefined {
  return TROPHY_BY_ITEM_ID.get(itemId);
}

export function isBossSpecies(speciesId: string): boolean {
  return BOSS_BY_ID.has(speciesId);
}

/** Deterministic multi-phase mapping derived cleanly from remaining HP fraction. */
export function getBossPhase(hp: number, maxHp: number): BossPhase {
  const ratio = hp / Math.max(1, maxHp);
  if (ratio <= BOSS_PHASE_THREE_RATIO) return 3;
  if (ratio <= BOSS_PHASE_TWO_RATIO) return 2;
  return 1;
}

export function getBossRecordedPhase(sleepGauge: number): BossPhase {
  const raw = Math.floor(sleepGauge / 10);
  if (raw >= 3) return 3;
  if (raw === 2) return 2;
  return 1;
}

export function getBossAttackCycle(sleepGauge: number): number {
  return Math.max(0, (Math.floor(sleepGauge) % 10) % 4);
}

export function encodeBossMeta(recordedPhase: BossPhase, cycleIndex: number): number {
  return recordedPhase * 10 + (((cycleIndex % 4) + 4) % 4);
}

export function getBossAttackKind(speciesId: string, cycleIndex: number): BossAttackKind {
  const mod = ((cycleIndex % 4) + 4) % 4;
  const alt = mod % 2 === 1;
  if (speciesId === "boss_giant_squid") {
    return alt ? "ink_cloud" : "tentacle_sweep";
  }
  if (speciesId === "boss_wolf_eel") {
    if (mod === 2) return "suction_pull";
    return alt ? "burrow_lunge" : "bite_lunge";
  }
  return alt ? "shell_slam" : "shockwave_punch";
}

export function getBossAttackLabel(kind: BossAttackKind): string {
  switch (kind) {
    case "tentacle_sweep":
      return "TENTACLE SWEEP";
    case "ink_cloud":
      return "INK CLOUD BARRAGE";
    case "bite_lunge":
      return "FANG BITE LUNGE";
    case "burrow_lunge":
      return "BURROW AMBUSH LUNGE";
    case "suction_pull":
      return "VORTEX SUCTION — GRIP ANCHOR!";
    case "shockwave_punch":
      return "SHOCKWAVE PUNCH";
    case "shell_slam":
      return "ARMORED SHELL SLAM";
  }
}

export interface BossWeakPoint {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly exposedEverywhere: boolean;
}

/** Canonical world-space weak point shared by combat damage calculation and UI/renderer. */
export function getBossWeakPoint(
  boss: Pick<DiveCreature, "speciesId" | "x" | "y" | "facing" | "radius" | "aiState">,
): BossWeakPoint {
  if (boss.speciesId === "boss_giant_squid") {
    const flared = boss.aiState === "bite_cooldown" || boss.aiState === "stunned";
    return {
      x: quantize(boss.x + boss.facing * boss.radius * 0.42),
      y: quantize(boss.y - boss.radius * 0.24),
      radius: quantize(boss.radius * (flared ? 0.78 : 0.58)),
      exposedEverywhere: boss.aiState === "stunned",
    };
  }
  if (boss.speciesId === "boss_wolf_eel") {
    const tailExposed = boss.aiState === "bite_cooldown" || boss.aiState === "stunned";
    if (tailExposed) {
      return {
        x: quantize(boss.x - boss.facing * boss.radius * 0.62),
        y: quantize(boss.y - boss.radius * 0.08),
        radius: quantize(boss.radius * 0.78),
        exposedEverywhere: boss.aiState === "stunned",
      };
    }
    return {
      x: quantize(boss.x + boss.facing * boss.radius * 0.52),
      y: quantize(boss.y - boss.radius * 0.18),
      radius: quantize(boss.radius * 0.6),
      exposedEverywhere: false,
    };
  }
  // Mantis Shrimp is exposed everywhere ONLY when stunned by the overhead wrecking-ball pulley;
  // normal move recovery keeps the frontal armored shell raised so pulley drop or rear-flanking is mandatory.
  return {
    x: quantize(boss.x - boss.facing * boss.radius * 0.58),
    y: quantize(boss.y - boss.radius * 0.2),
    radius: quantize(boss.radius * 0.64),
    exposedEverywhere: boss.aiState === "stunned",
  };
}

export interface BossDamageResult {
  readonly damage: number;
  readonly hitWeakPoint: boolean;
  readonly armored: boolean;
  readonly deflected: boolean;
}

/**
 * Evaluates weak-point critical amplification and Mantis Shrimp armored frontal carapace.
 * Steel harpoons bounce cleanly off the Mantis Shrimp's raised frontal shell; flanking its
 * dorsal tail segment or striking during post-punch recoil triggers a 1.8x critical strike.
 */
export function computeBossDamage(
  boss: Pick<DiveCreature, "speciesId" | "x" | "y" | "facing" | "radius" | "aiState">,
  hitX: number,
  hitY: number,
  rawDamage: number,
  options: {
    readonly isHarpoon: boolean;
    readonly isShockTip: boolean;
    readonly isChargedHarpoon?: boolean;
    readonly isSniper?: boolean;
  },
): BossDamageResult {
  const wp = getBossWeakPoint(boss);
  const dxWp = hitX - wp.x;
  const dyWp = hitY - wp.y;
  const nearWeakPoint = Math.hypot(dxWp, dyWp) <= wp.radius;
  const hitFromFront = (hitX - boss.x) * boss.facing > boss.radius * 0.12;
  // Cap Sniper weakpoint crit stacking so Sniper T3's 1.20x boss bonus never stacks into a 2–4 shot melt
  const critScale = (mult: number): number => (options.isSniper ? Math.min(1.45, mult) : mult);

  if (boss.speciesId === "boss_mantis_shrimp") {
    if (wp.exposedEverywhere || nearWeakPoint) {
      return {
        damage: Math.max(1, Math.round(rawDamage * critScale(1.8))),
        hitWeakPoint: true,
        armored: false,
        deflected: false,
      };
    }
    if (hitFromFront) {
      if (options.isHarpoon && !options.isShockTip && !options.isChargedHarpoon) {
        return { damage: 0, hitWeakPoint: false, armored: true, deflected: true };
      }
      return {
        damage: Math.max(1, Math.round(rawDamage * 0.3)),
        hitWeakPoint: false,
        armored: true,
        deflected: false,
      };
    }
    return { damage: Math.max(1, Math.round(rawDamage)), hitWeakPoint: false, armored: false, deflected: false };
  }

  if (boss.speciesId === "boss_wolf_eel") {
    if ((boss.aiState === "bite_cooldown" || boss.aiState === "stunned") && nearWeakPoint) {
      return {
        damage: Math.max(1, Math.round(rawDamage * critScale(2.0))),
        hitWeakPoint: true,
        armored: false,
        deflected: false,
      };
    }
    if (wp.exposedEverywhere || (nearWeakPoint && boss.aiState === "telegraph")) {
      return {
        damage: Math.max(1, Math.round(rawDamage * critScale(1.75))),
        hitWeakPoint: true,
        armored: false,
        deflected: false,
      };
    }
    if (nearWeakPoint) {
      return {
        damage: Math.max(1, Math.round(rawDamage * critScale(1.45))),
        hitWeakPoint: true,
        armored: false,
        deflected: false,
      };
    }
    return {
      damage: Math.max(1, Math.round(rawDamage * 0.78)),
      hitWeakPoint: false,
      armored: false,
      deflected: false,
    };
  }

  // Giant Squid: glowing eye weak point widens to 2.0x crit for harpoons/standard guns during post-barrage cooldown
  if (nearWeakPoint && (boss.aiState === "bite_cooldown" || boss.aiState === "stunned")) {
    return {
      damage: Math.max(1, Math.round(rawDamage * critScale(2.0))),
      hitWeakPoint: true,
      armored: false,
      deflected: false,
    };
  }
  if (wp.exposedEverywhere || nearWeakPoint) {
    return {
      damage: Math.max(1, Math.round(rawDamage * critScale(1.65))),
      hitWeakPoint: true,
      armored: false,
      deflected: false,
    };
  }
  return {
    damage: Math.max(1, Math.round(rawDamage * 0.8)),
    hitWeakPoint: false,
    armored: false,
    deflected: false,
  };
}

export interface MutableBossCreature {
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
  carvesRemaining: number;
  potentialStar: DiveCreature["potentialStar"];
  patrolOriginX: number;
  patrolOriginY: number;
  weightKg: number;
}

export interface MutableBossProjectile {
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

function getTelegraphTicks(speciesId: string, attack: BossAttackKind, phase: BossPhase): number {
  const phaseScale = phase === 3 ? 0.62 : phase === 2 ? 0.78 : 1.0;
  let base = 48;
  if (speciesId === "boss_giant_squid") {
    base = attack === "ink_cloud" ? 44 : 50;
  } else if (speciesId === "boss_wolf_eel") {
    base = attack === "suction_pull" ? 40 : attack === "burrow_lunge" ? 42 : 46;
  } else {
    base = attack === "shockwave_punch" ? 52 : 46;
  }
  return Math.max(22, Math.round(base * phaseScale));
}

function getCooldownTicks(speciesId: string, phase: BossPhase): number {
  const base = speciesId === "boss_mantis_shrimp" ? 66 : speciesId === "boss_wolf_eel" ? 58 : 62;
  const phaseScale = phase === 3 ? 0.65 : phase === 2 ? 0.82 : 1.0;
  return Math.max(30, Math.round(base * phaseScale));
}

/** Advances one active deep-cavern boss creature deterministically by one 50 Hz fixed tick. */
export function stepBossCreature(
  c: MutableBossCreature,
  diver: { x: number; y: number; vx?: number; vy?: number },
  projectiles: MutableBossProjectile[],
  obstacles: readonly ReefObstacle[],
  halfW: number,
  maxD: number,
  nextTick: number,
  events: SimEvent[],
  allocEntityId: () => number,
  interactHeld = false,
  anchorRangeMultiplier = 1,
): void {
  const def = BOSS_BY_ID.get(c.speciesId);
  if (!def) return;
  const spec = getSpeciesById(c.speciesId);
  const dt = SIM_FIXED_DT;
  const speedScale = c.shockTicks > 0 ? 0.65 : 1.0;

  if (def.id === "boss_mantis_shrimp" && c.sleepMaxGauge > MANTIS_PULLEY.baseSleepMax) {
    c.sleepMaxGauge = Math.max(MANTIS_PULLEY.baseSleepMax, c.sleepMaxGauge - 1);
  }

  const phase = getBossPhase(c.hp, c.maxHp);
  const recordedPhase = getBossRecordedPhase(c.sleepGauge);
  let cycleIndex = getBossAttackCycle(c.sleepGauge);

  // Sync initial phase encoding without interrupting spawn idle
  if (c.sleepGauge < 10) {
    c.sleepGauge = encodeBossMeta(1, cycleIndex);
  }

  // Trigger enraged phase escalation on threshold cross
  if (phase > recordedPhase) {
    const nextCycle = (cycleIndex + 1) % 4;
    c.sleepGauge = encodeBossMeta(phase, nextCycle);
    c.aggroTargetActive = true;
    if (def.id === "boss_mantis_shrimp") {
      // Mantis Shrimp never hands out a free-crit roar stun; it escalates straight into a crisp enraged attack telegraph
      const adx = diver.x - c.x;
      const ady = diver.y - c.y;
      const adist = Math.max(0.1, Math.hypot(adx, ady));
      const escalatedAttack = getBossAttackKind(def.id, nextCycle);
      c.aiState = "telegraph";
      c.stunTicks = 0;
      c.stateTicks = Math.max(18, Math.round(getTelegraphTicks(def.id, escalatedAttack, phase) * 0.72));
      c.vx = (adx / adist) * 0.01;
      c.vy = (ady / adist) * 0.01;
      c.facing = adx >= 0 ? 1 : -1;
    } else {
      c.aiState = "stunned";
      c.stunTicks = 28;
      c.stateTicks = 28;
      c.vx = 0;
      c.vy = 0;
    }
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_warning", gain: 0.95 });
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_dash_burst", gain: 0.9 });
    return;
  }

  const dx = diver.x - c.x;
  const dy = diver.y - c.y;
  const dist = Math.hypot(dx, dy);
  const activeAttack = getBossAttackKind(c.speciesId, cycleIndex);

  if (c.aiState === "stunned") {
    c.stateTicks = Math.max(0, c.stateTicks - 1);
    c.vx *= 0.86;
    c.vy *= 0.86;
    if (c.stateTicks <= 0) {
      c.aiState = "patrol";
      c.stateTicks = 0;
    }
  } else if (c.aiState === "patrol") {
    c.stateTicks += 1;
    const engaged = dist <= def.aggroRadius || c.aggroTargetActive || c.hp < c.maxHp;
    if (engaged && dist <= def.deaggroRadius) {
      c.aggroTargetActive = true;
      const triggerRange = def.id === "boss_mantis_shrimp" ? 15.5 : 14.5;
      if (dist <= triggerRange && dist > 0.1) {
        // Wolf Eel burrow lunge erupts cleanly from the opposite cavern flank (never atop diver)
        if (def.id === "boss_wolf_eel" && activeAttack === "burrow_lunge") {
          const flankSide: -1 | 1 = diver.x >= def.lairAnchorX ? -1 : 1;
          const candidateX = clamp(diver.x + flankSide * 9.8, def.lairMinX + 1.2, def.lairMaxX - 1.2);
          const candidateY = clamp(diver.y + (phase === 3 ? -0.6 : 0.4), def.lairMinY + 1.0, def.lairMaxY - 1.0);
          if (
            Math.hypot(candidateX - diver.x, candidateY - diver.y) >= 6.8 &&
            !pointHitsObstacle(candidateX, candidateY, c.radius + 0.3, obstacles)
          ) {
            c.x = quantize(candidateX);
            c.y = quantize(candidateY);
          }
        }
        const adx = diver.x - c.x;
        const ady = diver.y - c.y;
        const adist = Math.max(0.1, Math.hypot(adx, ady));
        c.aiState = "telegraph";
        c.stateTicks = getTelegraphTicks(def.id, activeAttack, phase);
        c.vx = (adx / adist) * 0.01;
        c.vy = (ady / adist) * 0.01;
        c.facing = adx >= 0 ? 1 : -1;
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_o2_warning", gain: 0.78 });
      } else if (dist > 0.1) {
        const stalkSpeed = (spec?.patrolSpeed ?? 2.8) * (1.28 + (phase - 1) * 0.18) * speedScale;
        c.vx += ((dx / dist) * stalkSpeed - c.vx) * 0.08;
        c.vy += ((dy / dist) * stalkSpeed - c.vy) * 0.08;
        c.facing = dx >= 0 ? 1 : -1;
      }
    } else {
      c.aggroTargetActive = false;
      const swayX = def.lairAnchorX + Math.sin(c.stateTicks * 0.025 + c.id) * 5.2;
      const swayY = def.lairAnchorY + Math.cos(c.stateTicks * 0.038 + c.id) * 2.1;
      const patrolSpd = (spec?.patrolSpeed ?? 2.6) * speedScale;
      const hx = swayX - c.x;
      const hy = swayY - c.y;
      const hLen = Math.max(0.1, Math.hypot(hx, hy));
      c.vx += ((hx / hLen) * Math.min(patrolSpd, hLen) - c.vx) * 0.06;
      c.vy += ((hy / hLen) * Math.min(patrolSpd, hLen) - c.vy) * 0.06;
      if (Math.abs(c.vx) > 0.15) c.facing = c.vx >= 0 ? 1 : -1;
    }
  } else if (c.aiState === "telegraph") {
    const total = getTelegraphTicks(def.id, activeAttack, phase);
    if (c.stateTicks > total * 0.45 && dist > 0.1) {
      c.vx = (dx / dist) * 0.01;
      c.vy = (dy / dist) * 0.01;
      c.facing = dx >= 0 ? 1 : -1;
    }
    c.stateTicks -= 1;
    if (c.stateTicks <= 0) {
      const dirLen = Math.hypot(c.vx, c.vy);
      const lx = dirLen > 0.0001 ? c.vx / dirLen : c.facing;
      const ly = dirLen > 0.0001 ? c.vy / dirLen : 0;
      const baseAngle = Math.atan2(ly, lx);

      if (def.id === "boss_giant_squid") {
        if (activeAttack === "tentacle_sweep") {
          const sweepSpeed = (11.2 + (phase - 1) * 1.9) * speedScale;
          c.vx = lx * sweepSpeed;
          c.vy = ly * sweepSpeed;
          const lashCount = phase === 3 ? 5 : phase === 2 ? 4 : 3;
          const spread = 0.28;
          for (let k = 0; k < lashCount; k++) {
            const offset = (k - (lashCount - 1) * 0.5) * spread;
            const ang = baseAngle + offset;
            const projSpd = 11.8 + phase * 1.4;
            projectiles.push({
              id: allocEntityId(),
              owner: "creature",
              kind: "spine",
              x: quantize(c.x + Math.cos(ang) * (c.radius * 0.9)),
              y: quantize(c.y + Math.sin(ang) * (c.radius * 0.9)),
              vx: quantize(Math.cos(ang) * projSpd),
              vy: quantize(Math.sin(ang) * projSpd),
              radius: 0.72,
              damage: 18 + phase * 3,
              remainingTicks: 38,
              pierceLeft: 0,
              statusKind: "none",
              statusValue: 0,
            });
          }
          c.aiState = "charge";
          c.stateTicks = 28;
        } else {
          // Ink Cloud Barrage: billowing slow poison hazard clouds + slight defensive recoil jet
          const cloudCount = phase === 3 ? 7 : phase === 2 ? 5 : 3;
          const spread = 0.36;
          for (let k = 0; k < cloudCount; k++) {
            const offset = (k - (cloudCount - 1) * 0.5) * spread;
            const ang = baseAngle + offset;
            const cloudSpd = 5.4 + (k % 2) * 1.6;
            projectiles.push({
              id: allocEntityId(),
              owner: "creature",
              kind: "net",
              x: quantize(c.x + Math.cos(ang) * (c.radius * 0.85)),
              y: quantize(c.y + Math.sin(ang) * (c.radius * 0.85)),
              vx: quantize(Math.cos(ang) * cloudSpd),
              vy: quantize(Math.sin(ang) * cloudSpd),
              radius: 1.6,
              damage: 14 + phase * 2,
              remainingTicks: 185,
              pierceLeft: 0,
              statusKind: "poison",
              statusValue: 1,
            });
          }
          c.vx = -lx * 4.5;
          c.vy = -ly * 3.0;
          cycleIndex = (cycleIndex + 1) % 4;
          c.sleepGauge = encodeBossMeta(phase, cycleIndex);
          c.aiState = "bite_cooldown";
          c.stateTicks = getCooldownTicks(def.id, phase);
        }
      } else if (def.id === "boss_wolf_eel") {
        if (activeAttack === "suction_pull") {
          c.vx = 0;
          c.vy = 0;
          c.facing = dx >= 0 ? 1 : -1;
          c.aiState = "charge";
          c.stateTicks = WOLF_EEL_SUCTION_DURATION_TICKS;
        } else {
          const isBurrow = activeAttack === "burrow_lunge";
          const lungeSpeed = ((isBurrow ? 16.4 : 14.4) + (phase - 1) * 2.1) * speedScale;
          c.vx = lx * lungeSpeed;
          c.vy = ly * lungeSpeed;
          if (isBurrow) {
            const shardCount = phase === 3 ? 4 : phase === 2 ? 3 : 2;
            for (let k = 0; k < shardCount; k++) {
              const offset = (k - (shardCount - 1) * 0.5) * 0.42;
              const ang = baseAngle + offset;
              projectiles.push({
                id: allocEntityId(),
                owner: "creature",
                kind: "spine",
                x: quantize(c.x + Math.cos(ang) * (c.radius * 0.7)),
                y: quantize(c.y + Math.sin(ang) * (c.radius * 0.7)),
                vx: quantize(Math.cos(ang) * (10.5 + phase * 1.2)),
                vy: quantize(Math.sin(ang) * (10.5 + phase * 1.2)),
                radius: 0.52,
                damage: 16 + phase * 3,
                remainingTicks: 46,
                pierceLeft: 0,
                statusKind: "none",
                statusValue: 0,
              });
            }
          }
          c.aiState = "charge";
          c.stateTicks = isBurrow ? 36 : 32;
        }
      } else {
        // Titan Mantis Shrimp: cavitation shockwave punch or armored dash slam
        if (activeAttack === "shockwave_punch") {
          const waveCount = phase === 3 ? 5 : phase === 2 ? 3 : 1;
          const spread = 0.24;
          const waveSpeed = 16.5 + (phase - 1) * 2.5;
          for (let k = 0; k < waveCount; k++) {
            const offset = (k - (waveCount - 1) * 0.5) * spread;
            const ang = baseAngle + offset;
            projectiles.push({
              id: allocEntityId(),
              owner: "creature",
              kind: "shockwave",
              x: quantize(c.x + Math.cos(ang) * (c.radius + 0.4)),
              y: quantize(c.y + Math.sin(ang) * (c.radius + 0.4)),
              vx: quantize(Math.cos(ang) * waveSpeed),
              vy: quantize(Math.sin(ang) * waveSpeed),
              radius: 1.12,
              damage: 24 + phase * 4,
              remainingTicks: 54,
              pierceLeft: 1,
              statusKind: "shock",
              statusValue: 1,
            });
          }
          // Armored claw recovery: frontal carapace remains raised; rear flanking or pulley drop required
          c.vx = -lx * 3.8;
          c.vy = -ly * 2.0;
          cycleIndex = (cycleIndex + 1) % 4;
          c.sleepGauge = encodeBossMeta(phase, cycleIndex);
          c.aiState = "bite_cooldown";
          c.stunTicks = 0;
          c.stateTicks = Math.max(28, Math.round(44 * (phase === 3 ? 0.72 : phase === 2 ? 0.86 : 1.0)));
        } else {
          const slamSpeed = (13.8 + (phase - 1) * 2.0) * speedScale;
          c.vx = lx * slamSpeed;
          c.vy = ly * slamSpeed;
          c.aiState = "charge";
          c.stateTicks = 34;
        }
      }
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_dash_burst", gain: 0.92 });
    }
  } else if (c.aiState === "charge") {
    if (def.id === "boss_wolf_eel" && activeAttack === "suction_pull") {
      c.vx = 0;
      c.vy = 0;
      if (dist > 1.2 && dist <= def.deaggroRadius) {
        const anchor = interactHeld
          ? findNearbyWolfEelAnchor(diver.x, diver.y, anchorRangeMultiplier)
          : null;
        if (anchor) {
          if (diver.vx !== undefined) diver.vx = 0;
          if (diver.vy !== undefined) diver.vy = 0;
          diver.x = quantize(diver.x + (anchor.x - diver.x) * 0.25);
          diver.y = quantize(diver.y + (anchor.y - diver.y) * 0.25);
        } else {
          const pullAccel = WOLF_EEL_SUCTION_ACCEL + (phase - 1) * 1.8;
          const outNx = dx / dist;
          const outNy = dy / dist;
          if (diver.vx !== undefined && diver.vy !== undefined) {
            // Vortex turbulence shears away outward dash/burst glide while pulling inward at 28+ u/s²
            const outwardSpeed = diver.vx * outNx + diver.vy * outNy;
            if (outwardSpeed > 0) {
              const shed = outwardSpeed * 0.85;
              diver.vx -= outNx * shed;
              diver.vy -= outNy * shed;
            }
            diver.vx += -outNx * pullAccel * dt;
            diver.vy += -outNy * pullAccel * dt;
          }
        }
      }
    }
    c.stateTicks -= 1;
    if (c.stateTicks <= 0) {
      const wasSuction = def.id === "boss_wolf_eel" && activeAttack === "suction_pull";
      cycleIndex = (cycleIndex + 1) % 4;
      c.sleepGauge = encodeBossMeta(phase, cycleIndex);
      if (def.id === "boss_mantis_shrimp") {
        c.aiState = "bite_cooldown";
        c.stunTicks = 0;
        c.stateTicks = getCooldownTicks(def.id, phase);
      } else if (wasSuction) {
        c.aiState = "bite_cooldown";
        c.stateTicks = WOLF_EEL_EXPOSED_TAIL_TICKS;
      } else {
        c.aiState = "bite_cooldown";
        c.stateTicks = getCooldownTicks(def.id, phase);
      }
    }
  } else if (c.aiState === "bite_cooldown") {
    c.stateTicks -= 1;
    c.vx *= 0.88;
    c.vy *= 0.88;
    if (c.stateTicks <= 0) {
      c.aiState = "patrol";
      c.stateTicks = 0;
    }
  }

  if (c.aiState !== "telegraph") {
    c.x += c.vx * dt;
    c.y += c.vy * dt;
    const bumped = resolveCircleObstacles(c, obstacles, halfW - 0.6, maxD - 0.6);
    if (c.y < def.lairMinY - 3.5) {
      c.y = def.lairMinY - 3.5;
      if (c.vy < 0) c.vy = 0;
    } else if (c.y > def.lairMaxY + 2.5) {
      c.y = def.lairMaxY + 2.5;
      if (c.vy > 0) c.vy = 0;
    }
    if (bumped && c.aiState === "charge") {
      cycleIndex = (cycleIndex + 1) % 4;
      c.sleepGauge = encodeBossMeta(phase, cycleIndex);
      if (def.id === "boss_mantis_shrimp") {
        c.aiState = "bite_cooldown";
        c.stunTicks = 0;
        c.stateTicks = 44;
      } else {
        c.aiState = "stunned";
        c.stunTicks = 34;
        c.stateTicks = 34;
      }
      c.vx = 0;
      c.vy = 0;
    }
  }
}

export interface BossHudSnapshot {
  readonly id: number;
  readonly speciesId: BossId;
  readonly name: string;
  readonly title: string;
  readonly hp: number;
  readonly maxHp: number;
  readonly phase: BossPhase;
  readonly aiState: DiveCreature["aiState"];
  readonly attackKind: BossAttackKind;
  readonly attackLabel: string;
  readonly weakPointHint: string;
  readonly isArmoredFront: boolean;
  readonly isVulnerable: boolean;
  readonly isSuctionActive: boolean;
  readonly pulley: MantisPulleyState | null;
  readonly weakPoint: BossWeakPoint;
}

/** Finds the closest engaged or nearby living boss for the Dive HUD HP bar. */
export function getActiveBossHud(dive: DiveState): BossHudSnapshot | null {
  let best: DiveCreature | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < dive.creatures.length; i++) {
    const c = dive.creatures[i]!;
    if (c.behavior !== "boss" || c.aiState === "dead" || c.aiState === "carvable") continue;
    const def = BOSS_BY_ID.get(c.speciesId);
    if (!def) continue;
    const dist = Math.hypot(dive.diver.x - c.x, dive.diver.y - c.y);
    const inLair =
      dive.diver.x >= def.lairMinX - 2.5 &&
      dive.diver.x <= def.lairMaxX + 2.5 &&
      dive.diver.y >= def.lairMinY - 4.0 &&
      dive.diver.y <= def.lairMaxY + 4.0;
    if (dist > def.deaggroRadius && !inLair) continue;
    if (dist <= 21.5 || inLair || c.aggroTargetActive || c.hp < c.maxHp) {
      if (dist < bestDist) {
        best = c;
        bestDist = dist;
      }
    }
  }
  if (!best) return null;
  const def = BOSS_BY_ID.get(best.speciesId);
  if (!def) return null;
  const phase = getBossPhase(best.hp, best.maxHp);
  const cycle = getBossAttackCycle(best.sleepGauge);
  const attackKind = getBossAttackKind(def.id, cycle);
  const weakPoint = getBossWeakPoint(best);
  return {
    id: best.id,
    speciesId: def.id,
    name: def.name,
    title: def.title,
    hp: best.hp,
    maxHp: best.maxHp,
    phase,
    aiState: best.aiState,
    attackKind,
    attackLabel: getBossAttackLabel(attackKind),
    weakPointHint: def.weakPointHint,
    isArmoredFront: def.armoredFront && !weakPoint.exposedEverywhere,
    isVulnerable:
      def.id === "boss_mantis_shrimp"
        ? weakPoint.exposedEverywhere
        : weakPoint.exposedEverywhere || best.aiState === "telegraph" || best.aiState === "bite_cooldown",
    isSuctionActive: def.id === "boss_wolf_eel" && attackKind === "suction_pull" && best.aiState === "charge",
    pulley: def.id === "boss_mantis_shrimp" ? getMantisPulleyState(best) : null,
    weakPoint,
  };
}
