/**
 * Pure original tuning parameters for Krunked the Diver (Slice 2A — Blue Hole Shallows).
 *
 * ZERO DOM, ZERO browser/Node globals, ZERO Math.random().
 * Timing constants are anchored directly to the frozen Wave 0 contract (50 Hz / 0.02 s).
 */
import { SIM_FIXED_DT, SIM_TICK_HZ } from "../contracts/index.js";

export const TUNING = Object.freeze({
  simTickHz: SIM_TICK_HZ,
  fixedDt: SIM_FIXED_DT,

  world: Object.freeze({
    widthUnits: 64,
    halfWidthUnits: 32,
    maxDepthMeters: 50,
    surfaceExtractDepthMeters: 2.0,
    surfaceAutoUpDepthMeters: 0.65,
    surfaceReturnHoldSec: 1.0,
    escapePodInteractRadius: 2.8,
    escapePodHoldSec: 1.25,
    clamInteractRadius: 2.35,
    clamCooldownTicks: SIM_TICK_HZ * 20,
    pickupCollectRadius: 1.85,
    carveInteractRadius: 2.75,
  }),

  diver: Object.freeze({
    radius: 0.78,
    baseSwimSpeed: 5.4,
    swimAccel: 18.0,
    moveDecel: 7.2,
    forceDecel: 9.5,
    dashSpeedMultiplier: 1.62,
    aimSpeedMultiplier: 0.62,
    hitFreezeTicks: 4,
    invulnTicks: SIM_TICK_HZ * 1.15,
    knockbackSpeed: 8.6,
  }),

  oxygen: Object.freeze({
    idleDrainPerSec: 0.85,
    swimDrainPerSec: 1.35,
    dashDrainPerSec: 3.6,
    lowWarningRatio: 0.3,
    urgentWarningRatio: 0.15,
    warningBufferMeters: 5.0,
    dangerBufferMeters: 10.0,
    pressureTickIntervalSec: 1.0,
    warningDepthDamage: 2.5,
    dangerDepthDamage: 6.0,
    limitDepthDamage: 12.0,
  }),

  overweight: Object.freeze({
    tier1SpeedMultiplier: 0.7,
    tier2SpeedMultiplier: 0.42,
    tier2DrainMultiplier: 1.35,
  }),

  harpoon: Object.freeze({
    extendSpeed: 28.0,
    retractSpeed: 26.0,
    reelSpeed: 13.5,
    deflectDurationSec: 0.24,
    hookedPauseSec: 0.14,
    maxChargeSec: 0.8,
    maxChargeDamageMult: 1.45,
    maxChargeRangeMult: 1.28,
    hitRadius: 0.58,
    shockDamageBonus: 6,
    shockStunTicks: SIM_TICK_HZ * 1.6,
    shockDrainScale: 0.62,
    qteStartGauge: 34,
    qteMaxGauge: 100,
    qteTapGain: 22,
    qteAlternateGain: 24,
    qteTimingSweetHalfWidth: 0.17,
    qteTimingPerfectGain: 54,
    qteTimingMissPenalty: 14,
    qtePointerSpeed: 1.65,
    qteTimeoutTicks: SIM_TICK_HZ * 8,
  }),

  knife: Object.freeze({
    baseDamage: 12,
    damagePerLevel: 5,
    rangeUnits: 2.55,
    arcCosHalfAngle: 0.15,
    cooldownTicks: 15,
    slashActionTicks: 10,
    knockbackSpeed: 6.8,
    hitstopTicks: 3,
  }),

  firearm: Object.freeze({
    projectileSpeed: 32.0,
    projectileRadius: 0.26,
    projectileLifeTicks: 34,
    hitstopTicks: 2,
  }),

  combat: Object.freeze({
    creatureFleeDurationTicks: SIM_TICK_HZ * 2.8,
    creatureAlertRadius: 5.2,
    biteCooldownTicks: SIM_TICK_HZ * 1.45,
    sharkAggroRadius: 14.0,
    sharkDeaggroRadius: 21.0,
    sharkTelegraphTicks: 42,
    sharkChargeTicks: 34,
    sharkChargeSpeed: 14.2,
    sharkBiteCooldownTicks: 72,
    territorialAggroRadius: 6.6,
    territorialTelegraphTicks: 32,
    territorialChargeTicks: 24,
    territorialChargeSpeed: 10.2,
    ambushAggroRadius: 5.4,
    ambushTelegraphTicks: 28,
    ambushChargeTicks: 20,
    ambushChargeSpeed: 11.4,
  }),

  weatherWeights: Object.freeze([
    { kind: "sunny" as const, weight: 0.62 },
    { kind: "rain" as const, weight: 0.2 },
    { kind: "heavy_rain" as const, weight: 0.08 },
    { kind: "fog" as const, weight: 0.1 },
  ]),
});
