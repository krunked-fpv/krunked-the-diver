/**
 * Fast, zero-DOM headless persona & 10-day economy swarm runner for Krunked the Diver.
 *
 * 1. Dive Swarm: 180 seeded deterministic `src/sim/` runs across 6 player archetypes
 *    (30 runs each), pushing Casual & Speedrunner deeper into 30–50m Shallows to stress
 *    predator pressure, capture-star splits, softlocks, NaN/OOB invariants & mortality.
 * 2. 10-Day Meta + Sushi Economy Swarm: 30 seeded 10-day campaigns (300 full game days)
 *    running genuine `settleDiveExtraction`, ore-gated iDiver/Workshop upgrades, Dish
 *    Enhancement, Staff hiring, Cooksta Rank progression, optional 50% dock fish sales,
 *    and full tick-by-tick `stepSushiService` nights, reporting Day 1 / Day 3 / Day 5 / Day 10
 *    Gold, Cooksta Rank, Gear Progression %, and Ore Utilization in < 6 seconds total.
 */
import { performance } from "node:perf_hooks";
import {
  createInitialSimState,
  createNeutralInputFrame,
  type CatchQualityStar,
  type DiveCreature,
  type DiveLootItem,
  type DiveState,
  type GearUpgradeKey,
  type InputFrame,
  type MetaState,
  type ReputationRank,
  type SimEvent,
  type SimState,
  type SushiServiceState,
} from "../src/contracts/index.js";
import {
  ALL_SPECIES,
  EQUIPPED_TIP_KEY,
  GEAR_UPGRADE_TRACKS,
  ORE_SALVAGE_CATALOG,
  RANK_ORDER,
  RECRUIT_AD_TIERS,
  SIGNATURE_RECIPES,
  STARTER_RECRUIT_CANDIDATES,
  SUSHI_RECIPES,
  TUNING,
  WORKSHOP_CMD,
  canResearchRecipe,
  deriveDiveStats,
  encodeHarpoonTip,
  getBlueprintCount,
  getEffectiveMenuRecipePrice,
  getHarpoonTipLevel,
  getMaxGearLevel,
  getMaxServingsFromPantry,
  getMinGearLevel,
  getNextGearTier,
  getNextHarpoonTipTierSpec,
  getNextWeaponTierSpec,
  getOwnedWeaponTier,
  getRankIndex,
  getRecipeEnhanceFilletCost,
  getSpecialEventNight,
  getSpeciesById,
  getStaffById,
  getWeaponById,
  harpoonTipKey,
  hasRequiredMaterials,
  isRecipeUnlocked,
  weaponTierKey,
} from "../src/data/index.js";
import {
  DeterministicRng,
  MANTIS_PULLEY,
  WOLF_EEL_ANCHORS,
  WOLF_EEL_SUCTION_DURATION_TICKS,
  advanceToNextDay,
  applyBuyGearUpgrade,
  applyClaimRankUp,
  applyEnhanceRecipe,
  applyHireStaff,
  applyRecruitStaff,
  applyResearchRecipe,
  applySellPantryFish,
  applySetMenuSlot,
  applyTrainStaff,
  applyWorkshopFirearmCommand,
  applyWorkshopLoadoutToDive,
  countPantryFillets,
  createDiveState,
  createSushiPrepState,
  encodeBossMeta,
  getBossDefinition,
  getBossWeakPoint,
  getProceduralBiomeChunks,
  getRecipeLevel,
  getShaftCenterX,
  hashSimState,
  openSushiService,
  settleDiveExtraction,
  stepDive,
  stepSim,
  stepSushiService,
  verifyBlueHoleReachability,
  type BossId,
} from "../src/sim/index.js";

type ArchetypeName =
  | "Speedrunner"
  | "Wall-Hugger/Seam Hunter"
  | "Chaos Monkey"
  | "Economy Hoarder"
  | "Casual/Bad Player"
  | "Boss Cheeser";

const ARCHETYPES: readonly ArchetypeName[] = [
  "Speedrunner",
  "Wall-Hugger/Seam Hunter",
  "Chaos Monkey",
  "Economy Hoarder",
  "Casual/Bad Player",
  "Boss Cheeser",
];

const RUNS_PER_ARCHETYPE = 30;
const ECONOMY_CAMPAIGNS_PER_ARCHETYPE = 8;
const ECONOMY_DAYS = 10;

type EconomyArchetype = "Variety Chef" | "1-Dish Cheeser" | "Night Diver";
const ECONOMY_ARCHETYPES: readonly EconomyArchetype[] = [
  "Variety Chef",
  "1-Dish Cheeser",
  "Night Diver",
];
const BOSS_IDS: readonly BossId[] = [
  "boss_giant_squid",
  "boss_wolf_eel",
  "boss_mantis_shrimp",
];

interface RunOutcome {
  readonly archetype: ArchetypeName;
  readonly seed: number;
  readonly survived: boolean;
  readonly blackout: boolean;
  readonly maxDepthMeters: number;
  readonly haulKg: number;
  readonly star1: number;
  readonly star2: number;
  readonly star3: number;
  readonly softlock: boolean;
  readonly nanViolations: number;
  readonly oobViolations: number;
  readonly lv1ShallowsRun: boolean;
  readonly lv1ShallowsDeath: boolean;
  readonly predatorHits: number;
  readonly droneExtractions: number;
  readonly ticksExecuted: number;
}

interface ArchetypeScorecard {
  readonly archetype: ArchetypeName;
  readonly runs: number;
  readonly survivalRatePct: number;
  readonly blackoutRatePct: number;
  readonly avgDepthM: number;
  readonly avgHaulKg: number;
  readonly star1Pct: number;
  readonly star2Pct: number;
  readonly star3Pct: number;
  readonly totalCatches: number;
  readonly softlocks: number;
  readonly nanErrors: number;
  readonly oobErrors: number;
}

interface DaySnapshot {
  readonly day: number;
  readonly gold: number;
  readonly cumulativeGold: number;
  readonly nightProfit: number;
  readonly rank: ReputationRank;
  readonly rankIndex: number;
  readonly likes: number;
  readonly highestTaste: number;
  readonly gearProgPct: number;
  readonly oreMined: number;
  readonly oreConsumed: number;
  readonly maxDishLevel: number;
  readonly dockSalesGold: number;
  readonly totalWaste: number;
  readonly researchedCount: number;
  readonly cashSoftlock: boolean;
}

interface EconomyArchetypeSummary {
  readonly archetype: EconomyArchetype;
  readonly campaigns: number;
  readonly day10AvgBankGold: number;
  readonly day10AvgCumGold: number;
  readonly avgNightProfit: number;
  readonly avgHighestTaste: number;
  readonly modalRank: ReputationRank;
  readonly avgRankIndex: number;
  readonly avgLikes: number;
  readonly avgTotalWaste: number;
  readonly avgResearched: number;
  readonly avgGearProgPct: number;
}

interface EconomyDaySummary {
  readonly day: number;
  readonly avgGold: number;
  readonly avgCumulativeGold: number;
  readonly avgNightProfit: number;
  readonly modalRank: ReputationRank;
  readonly avgRankIndex: number;
  readonly avgLikes: number;
  readonly avgGearProgPct: number;
  readonly maxGearProgPct: number;
  readonly avgOreUtilizationPct: number;
  readonly avgMaxDishLevel: number;
}

function isFiniteDive(dive: DiveState): { nan: boolean; oob: boolean } {
  const d = dive.diver;
  const nan =
    !Number.isFinite(d.x) ||
    !Number.isFinite(d.y) ||
    !Number.isFinite(d.vx) ||
    !Number.isFinite(d.vy) ||
    !Number.isFinite(d.oxygen) ||
    !Number.isFinite(d.weightKg) ||
    !Number.isFinite(d.aimAngleRad) ||
    !Number.isFinite(dive.depthMeters);
  const halfW = dive.worldWidthUnits * 0.5 + 0.15;
  const oob =
    Math.abs(d.x) > halfW ||
    d.y < -0.1 ||
    d.y > dive.worldMaxDepthMeters + 0.15;
  return { nan, oob };
}

function findNearestCreature(
  dive: DiveState,
  predicate: (c: DiveCreature) => boolean,
  maxDist = 14,
): DiveCreature | null {
  let best: DiveCreature | null = null;
  let bestDistSq = maxDist * maxDist;
  let bestDist = maxDist;
  const dx0 = dive.diver.x;
  const dy0 = dive.diver.y;
  for (let i = 0; i < dive.creatures.length; i++) {
    const c = dive.creatures[i]!;
    const dx = c.x - dx0;
    const dy = c.y - dy0;
    if (dx > bestDist || dx < -bestDist || dy > bestDist || dy < -bestDist) continue;
    const dSq = dx * dx + dy * dy;
    if (dSq >= bestDistSq) continue;
    if (!predicate(c)) continue;
    bestDistSq = dSq;
    bestDist = Math.sqrt(dSq);
    best = c;
  }
  return best;
}

function setupArchetypeState(archetype: ArchetypeName, seed: number, runIdx: number): SimState {
  const base = createInitialSimState(seed);
  let gear = base.meta.gear;

  if (archetype === "Speedrunner") {
    gear = {
      ...gear,
      o2TankLevel: runIdx % 2 === 0 ? 1 : 2,
      divingSuitLevel: 1,
      harpoonLevel: runIdx % 2 === 0 ? 1 : 2,
    };
  } else if (archetype === "Wall-Hugger/Seam Hunter") {
    gear = {
      ...gear,
      o2TankLevel: 2,
      divingSuitLevel: 2,
      cargoBoxLevel: 2,
      harpoonLevel: 2,
      salvageDroneLevel: 1,
    };
  } else if (archetype === "Chaos Monkey") {
    gear = {
      ...gear,
      o2TankLevel: 2,
      divingSuitLevel: 2,
      cargoBoxLevel: 2,
      harpoonLevel: 2,
      knifeLevel: 2,
      salvageDroneLevel: 2,
      ownedFirearmIds: ["coral_carbine", "tranq_rifle"],
      equippedFirearmId: runIdx % 2 === 0 ? "coral_carbine" : "tranq_rifle",
      weaponBlueprints: {
        [weaponTierKey("coral_carbine")]: 2,
        [weaponTierKey("tranq_rifle")]: 1,
        [harpoonTipKey("shock")]: 1,
        [EQUIPPED_TIP_KEY]: encodeHarpoonTip("shock"),
      },
    };
  } else if (archetype === "Economy Hoarder") {
    const useNet = runIdx % 3 === 0;
    gear = {
      ...gear,
      o2TankLevel: 3,
      divingSuitLevel: 3,
      cargoBoxLevel: 2,
      harpoonLevel: 3,
      salvageDroneLevel: 2,
      ownedFirearmIds: ["tranq_rifle", "net_gun"],
      equippedFirearmId: useNet ? "net_gun" : "tranq_rifle",
      weaponBlueprints: {
        [weaponTierKey("tranq_rifle")]: 2,
        [weaponTierKey("net_gun")]: 2,
        [harpoonTipKey("shock")]: 2,
        [EQUIPPED_TIP_KEY]: encodeHarpoonTip("shock"),
      },
    };
  } else if (archetype === "Casual/Bad Player") {
    // Strictly Lv.1 starter gear for honest Day 1 deep Shallows mortality telemetry
    gear = { ...base.meta.gear };
  } else if (archetype === "Boss Cheeser") {
    gear = {
      o2TankLevel: 5,
      divingSuitLevel: 5,
      cargoBoxLevel: 5,
      harpoonLevel: 5,
      knifeLevel: 3,
      salvageDroneLevel: 3,
      ownedFirearmIds: ["sniper_rifle", "tranq_rifle"],
      equippedFirearmId: "sniper_rifle",
      weaponBlueprints: {
        [weaponTierKey("sniper_rifle")]: 3,
        [harpoonTipKey("shock")]: 3,
        [EQUIPPED_TIP_KEY]: encodeHarpoonTip("shock"),
      },
    };
  }

  const meta = { ...base.meta, gear };
  let dive = applyWorkshopLoadoutToDive(createDiveState(meta, seed, 1), gear);

  if (archetype === "Boss Cheeser") {
    const bossId = BOSS_IDS[runIdx % BOSS_IDS.length]!;
    const def = getBossDefinition(bossId)!;
    const stageX = bossId === "boss_giant_squid" ? -5.5 : bossId === "boss_wolf_eel" ? 4.5 : 0;
    const stageY = bossId === "boss_mantis_shrimp" ? def.lairAnchorY - 4.5 : def.lairAnchorY;
    dive = {
      ...dive,
      depthMeters: stageY,
      maxDepthReachedMeters: stageY,
      currentZone: "abyssal_depths",
      diver: {
        ...dive.diver,
        x: stageX,
        y: stageY,
      },
    };
  }

  return {
    ...base,
    phase: "dive",
    previousPhase: "boat",
    dive,
    sushi: null,
    meta,
    stateHash: "00000000",
  };
}

const SCRATCH_SUSHI_INPUT: {
  tick: number;
  moveX: number;
  moveY: number;
  aimX: number;
  aimY: number;
  aimActive: boolean;
  dashHeld: boolean;
  primaryHeld: boolean;
  primaryPressed: boolean;
  secondaryPressed: boolean;
  interactHeld: boolean;
  interactPressed: boolean;
  discardHeld: boolean;
  reloadPressed: boolean;
  weaponSwapPressed: boolean;
  droneExtractPressed: boolean;
  qteTapPressed: boolean;
  qteLeftPressed: boolean;
  qteRightPressed: boolean;
  pourHeld: boolean;
  grateDelta: number;
  pausePressed: boolean;
  confirmPressed: boolean;
  cancelPressed: boolean;
  command: null;
} = {
  ...createNeutralInputFrame(0),
  command: null,
};

function resetScratchSushiInput(tick: number): typeof SCRATCH_SUSHI_INPUT {
  SCRATCH_SUSHI_INPUT.tick = tick;
  SCRATCH_SUSHI_INPUT.moveX = 0;
  SCRATCH_SUSHI_INPUT.dashHeld = false;
  SCRATCH_SUSHI_INPUT.interactHeld = false;
  SCRATCH_SUSHI_INPUT.interactPressed = false;
  SCRATCH_SUSHI_INPUT.pourHeld = false;
  SCRATCH_SUSHI_INPUT.grateDelta = 0;
  return SCRATCH_SUSHI_INPUT;
}

const SCRATCH_DIVE_INPUT: {
  tick: number;
  moveX: number;
  moveY: number;
  aimX: number;
  aimY: number;
  aimActive: boolean;
  dashHeld: boolean;
  primaryHeld: boolean;
  primaryPressed: boolean;
  secondaryPressed: boolean;
  interactHeld: boolean;
  interactPressed: boolean;
  discardHeld: boolean;
  reloadPressed: boolean;
  weaponSwapPressed: boolean;
  droneExtractPressed: boolean;
  qteTapPressed: boolean;
  qteLeftPressed: boolean;
  qteRightPressed: boolean;
  pourHeld: boolean;
  grateDelta: number;
  pausePressed: boolean;
  confirmPressed: boolean;
  cancelPressed: boolean;
  command: null;
} = {
  ...createNeutralInputFrame(0),
  command: null,
};

function resetScratchDiveInput(tick: number): typeof SCRATCH_DIVE_INPUT {
  SCRATCH_DIVE_INPUT.tick = tick;
  SCRATCH_DIVE_INPUT.moveX = 0;
  SCRATCH_DIVE_INPUT.moveY = 0;
  SCRATCH_DIVE_INPUT.aimX = 1;
  SCRATCH_DIVE_INPUT.aimY = 0;
  SCRATCH_DIVE_INPUT.aimActive = false;
  SCRATCH_DIVE_INPUT.dashHeld = false;
  SCRATCH_DIVE_INPUT.primaryHeld = false;
  SCRATCH_DIVE_INPUT.primaryPressed = false;
  SCRATCH_DIVE_INPUT.secondaryPressed = false;
  SCRATCH_DIVE_INPUT.interactHeld = false;
  SCRATCH_DIVE_INPUT.interactPressed = false;
  SCRATCH_DIVE_INPUT.discardHeld = false;
  SCRATCH_DIVE_INPUT.reloadPressed = false;
  SCRATCH_DIVE_INPUT.weaponSwapPressed = false;
  SCRATCH_DIVE_INPUT.droneExtractPressed = false;
  SCRATCH_DIVE_INPUT.qteTapPressed = false;
  SCRATCH_DIVE_INPUT.qteLeftPressed = false;
  SCRATCH_DIVE_INPUT.qteRightPressed = false;
  SCRATCH_DIVE_INPUT.confirmPressed = false;
  SCRATCH_DIVE_INPUT.cancelPressed = false;
  return SCRATCH_DIVE_INPUT;
}

function buildPersonaInput(
  archetype: ArchetypeName,
  dive: DiveState,
  tickIdx: number,
  rng: DeterministicRng,
  stateBag: {
    returning: boolean;
    reachedTargetDepth: boolean;
    wallSide: -1 | 1;
    casualReactCooldown: number;
    bossId: BossId;
  },
): InputFrame {
  const base = resetScratchDiveInput(tickIdx + 1);
  const d = dive.diver;
  const o2Ratio = d.oxygen / Math.max(1, d.maxOxygen);

  // Active Harpoon QTE resolution (shared across non-chaos personas)
  if (dive.harpoon.phase === "struggle" && dive.harpoon.struggle) {
    const q = dive.harpoon.struggle;
    if (archetype === "Chaos Monkey") {
      base.qteTapPressed = rng.nextFloat() < 0.4;
      base.qteLeftPressed = rng.nextFloat() < 0.35;
      base.qteRightPressed = rng.nextFloat() < 0.35;
      base.cancelPressed = rng.nextFloat() < 0.08;
      return base;
    }
    if (q.kind === "tap") {
      base.qteTapPressed = tickIdx % 3 === 0;
      return base;
    }
    if (q.kind === "alternate_lr") {
      base.qteLeftPressed = q.expectedSide === -1 && tickIdx % 3 === 0;
      base.qteRightPressed = q.expectedSide === 1 && tickIdx % 3 === 0;
      return base;
    }
    base.qteTapPressed = Math.abs(q.pointerPos - 0.5) <= TUNING.harpoon.qteTimingSweetHalfWidth * 0.9;
    return base;
  }

  // Emergency blackout rescue auto-confirm
  if (dive.exitReason === "oxygen_depleted") {
    base.confirmPressed = true;
    return base;
  }

  // Threat avoidance helper for telegraphed lunges
  const threateningPred =
    archetype === "Speedrunner" || archetype === "Economy Hoarder" || archetype === "Casual/Bad Player"
      ? findNearestCreature(
          dive,
          (c) =>
            (c.aiState === "telegraph" || c.aiState === "charge") &&
            c.behavior !== "passive_school" &&
            c.behavior !== "passive_wander",
          10.5,
        )
      : null;

  // Check if returning to surface or nearby escape pod
  if (stateBag.returning) {
    if (d.y > 24) {
      for (let i = 0; i < dive.escapePods.length; i++) {
        const p = dive.escapePods[i]!;
        if (Math.abs(d.x - p.x) <= 10.0 && Math.abs(d.y - p.y) <= 10.0) {
          const dx = p.x - d.x;
          const dy = p.y - d.y;
          const dist = Math.hypot(dx, dy);
          if (dist <= 10.0) {
            if (dist <= TUNING.world.escapePodInteractRadius * 0.85) {
              base.interactHeld = true;
              return base;
            }
            base.moveX = dx / Math.max(0.1, dist);
            base.moveY = dy / Math.max(0.1, dist);
            base.dashHeld = o2Ratio < 0.35;
            return base;
          }
        }
      }
    }
    if (d.y >= 146 && d.y <= 171 && d.x < -3.5) {
      base.moveX = 1;
      base.moveY = d.y < 153 ? 0.35 : 0;
      base.dashHeld = o2Ratio > 0.25;
      return base;
    }
    if (d.y >= 189 && d.y <= 214 && d.x > 3.5) {
      base.moveX = -1;
      base.moveY = d.y < 196 ? 0.35 : 0;
      base.dashHeld = o2Ratio > 0.25;
      return base;
    }
    if (d.y >= 231 && Math.abs(d.x) > 12) {
      base.moveX = d.x > 0 ? -1 : 1;
      base.moveY = d.y < 236 ? 0.3 : -0.2;
      return base;
    }
    const shaftX = getShaftCenterX(Math.max(1, d.y - 4), dive.layoutSeed);
    const dxShaft = shaftX - d.x;
    const steerX = Math.max(-1, Math.min(1, dxShaft * 0.45));
    const atSurface = d.y <= TUNING.world.surfaceExtractDepthMeters;
    base.moveX = atSurface ? 0 : steerX;
    base.moveY = atSurface ? -0.7 : Math.abs(dxShaft) > 6 ? -0.35 : -1;
    base.dashHeld = !atSurface && o2Ratio > 0.2 && tickIdx % 45 < 12;
    base.interactHeld = atSurface;
    return base;
  }

  if (archetype === "Speedrunner") {
    // Push deliberately down into the 32–48m Shallows band to hunt high-value prey under shark/predator pressure
    if (d.y >= 34) stateBag.reachedTargetDepth = true;
    if ((stateBag.reachedTargetDepth && dive.catchesCount >= 4) || o2Ratio < 0.34 || tickIdx > 345) {
      stateBag.returning = true;
    }
    if (threateningPred) {
      const dx = d.x - threateningPred.x;
      const dy = d.y - threateningPred.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      base.moveX = -dy / len;
      base.moveY = dx / len;
      base.dashHeld = true;
      return base;
    }
    if (!stateBag.reachedTargetDepth) {
      const shaftX = getShaftCenterX(d.y + 4, dive.layoutSeed);
      base.moveX = Math.max(-1, Math.min(1, (shaftX - d.x) * 0.35));
      base.moveY = 1;
      base.dashHeld = tickIdx % 20 < 14 && o2Ratio > 0.45;
      return base;
    }
    const prey = findNearestCreature(
      dive,
      (c) =>
        c.aiState === "patrol" &&
        c.behavior !== "boss" &&
        c.y >= 24 &&
        c.y <= 48 &&
        !getSpeciesById(c.speciesId)?.isApexPredator,
      11.5,
    );
    if (prey) {
      const dx = prey.x - d.x;
      const dy = prey.y - d.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      // Use rifle bursts on tougher deep Shallows targets (tests 1★ vs 2★ capture triangle)
      const useFirearm = prey.hp > 32 && dive.primaryFirearm && dive.primaryFirearm.ammoInMag > 0;
      const wantSlot = useFirearm ? "firearm" : "harpoon";
      if (dive.activeSlot !== wantSlot) {
        base.weaponSwapPressed = true;
        base.moveX = dx / len;
        base.moveY = dy / len;
        return base;
      }
      base.moveX = len > 3.6 ? dx / len : 0;
      base.moveY = len > 3.6 ? dy / len : 0;
      base.aimX = dx / len;
      base.aimY = dy / len;
      base.primaryPressed = len < 8.5 && tickIdx % 6 === 0;
      return base;
    }
    base.moveX = Math.sin(tickIdx * 0.04 + (dive.layoutSeed % 13)) * 0.85;
    base.moveY = d.y < 42 ? 0.55 : -0.4;
    base.dashHeld = tickIdx % 40 < 10 && o2Ratio > 0.45;
    return base;
  }

  if (archetype === "Wall-Hugger/Seam Hunter") {
    if (o2Ratio < 0.36 || tickIdx > 175) {
      stateBag.returning = true;
    }
    if (tickIdx % 140 === 0) stateBag.wallSide = stateBag.wallSide === 1 ? -1 : 1;
    for (let i = 0; i < dive.pickups.length; i++) {
      const p = dive.pickups[i]!;
      if (p.collected) continue;
      if (Math.abs(p.x - d.x) < 9 && Math.abs(p.y - d.y) < 9) {
        const dx = p.x - d.x;
        const dy = p.y - d.y;
        const len = Math.hypot(dx, dy);
        if (len < 9) {
          base.moveX = dx / Math.max(0.1, len);
          base.moveY = dy / Math.max(0.1, len);
          return base;
        }
      }
    }
    const targetDepth = Math.min(d.safeDepthMeters - 4, 58);
    const prey = findNearestCreature(dive, (c) => c.aiState === "patrol" && c.behavior !== "boss", 6.5);
    let aimX = stateBag.wallSide;
    let aimY = 0;
    let fire = false;
    if (prey) {
      const len = Math.max(0.1, Math.hypot(prey.x - d.x, prey.y - d.y));
      aimX = (prey.x - d.x) / len;
      aimY = (prey.y - d.y) / len;
      fire = tickIdx % 16 === 0;
    }
    base.moveX = stateBag.wallSide * 0.92;
    base.moveY = d.y < targetDepth ? 0.85 : -0.45;
    base.dashHeld = d.y < 32 && tickIdx % 30 < 10;
    base.aimX = aimX;
    base.aimY = aimY;
    base.primaryPressed = fire;
    base.droneExtractPressed = d.overweightTier >= 1 && dive.droneExtractionsRemaining > 0 && tickIdx % 25 === 0;
    return base;
  }

  if (archetype === "Chaos Monkey") {
    if (o2Ratio < 0.25 && rng.nextFloat() < 0.08) {
      stateBag.returning = true;
    }
    const angle = rng.nextRange(-Math.PI, Math.PI);
    base.moveX = rng.nextRange(-1, 1);
    base.moveY = d.y > d.safeDepthMeters + 5 ? -0.9 : rng.nextRange(-0.85, 0.95);
    base.aimX = Math.cos(angle);
    base.aimY = Math.sin(angle);
    base.aimActive = rng.nextFloat() < 0.2;
    base.dashHeld = rng.nextFloat() < 0.3;
    base.primaryHeld = rng.nextFloat() < 0.25;
    base.primaryPressed = rng.nextFloat() < 0.22;
    base.secondaryPressed = rng.nextFloat() < 0.14;
    base.interactPressed = rng.nextFloat() < 0.15;
    base.interactHeld = rng.nextFloat() < 0.12;
    base.reloadPressed = rng.nextFloat() < 0.05;
    base.weaponSwapPressed = rng.nextFloat() < 0.09;
    base.droneExtractPressed = rng.nextFloat() < 0.06;
    base.discardHeld = rng.nextFloat() < 0.04;
    base.cancelPressed = rng.nextFloat() < 0.04;
    return base;
  }

  if (archetype === "Economy Hoarder") {
    if (
      o2Ratio < 0.36 ||
      tickIdx > 195 ||
      (d.weightKg >= d.overweightLimitKg * 1.15 && dive.droneExtractionsRemaining === 0)
    ) {
      stateBag.returning = true;
    }
    if (threateningPred) {
      const dx = d.x - threateningPred.x;
      const dy = d.y - threateningPred.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      base.moveX = -dy / len;
      base.moveY = dx / len;
      base.dashHeld = true;
      return base;
    }
    const sleepingApex = findNearestCreature(
      dive,
      (c) =>
        (c.aiState === "sleeping" || c.aiState === "carvable") &&
        Boolean(getSpeciesById(c.speciesId)?.isApexPredator),
      TUNING.world.droneExtractRadius,
    );
    if ((sleepingApex || d.overweightTier >= 1) && dive.droneExtractionsRemaining > 0) {
      base.droneExtractPressed = true;
      return base;
    }
    const subdued = findNearestCreature(
      dive,
      (c) => (c.aiState === "sleeping" || c.aiState === "netted") && !getSpeciesById(c.speciesId)?.isApexPredator,
      10,
    );
    if (subdued) {
      const dx = subdued.x - d.x;
      const dy = subdued.y - d.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      base.moveX = dx / len;
      base.moveY = dy / len;
      base.interactPressed = len <= TUNING.world.pickupCollectRadius + subdued.radius;
      return base;
    }
    const hasAmmo =
      dive.primaryFirearm !== null &&
      (dive.primaryFirearm.ammoInMag > 0 || dive.primaryFirearm.reserveAmmo > 0);
    const wantSlot = hasAmmo ? "firearm" : "harpoon";
    if (dive.activeSlot !== wantSlot) {
      base.weaponSwapPressed = true;
      return base;
    }
    const target = findNearestCreature(
      dive,
      (c) => c.aiState === "patrol" && c.behavior !== "boss" && c.y <= d.safeDepthMeters - 4,
      12,
    );
    if (target) {
      const dx = target.x - d.x;
      const dy = target.y - d.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      base.moveX = len > 4.2 ? dx / len : 0;
      base.moveY = len > 4.2 ? dy / len : 0;
      base.aimX = dx / len;
      base.aimY = dy / len;
      base.primaryPressed = len <= 8.5 && tickIdx % 8 === 0;
      return base;
    }
    const shaftX = getShaftCenterX(d.y + 4, dive.layoutSeed);
    base.moveX = Math.max(-1, Math.min(1, (shaftX - d.x) * 0.25));
    base.moveY = d.y < 62 ? 0.9 : -0.3;
    base.dashHeld = d.y < 30 && tickIdx % 25 < 10;
    return base;
  }

  if (archetype === "Casual/Bad Player") {
    // Realistic Lv.1 Shallows player pushing into 30–48m deeper Shallows where lionfish,
    // barracuda, moray, and Crimson Saw Shark roam; reacts sloppily to telegraphs.
    const targetFloor = 34 + (dive.layoutSeed % 13); // 34m..46m Shallows band
    if (d.y >= 31) stateBag.reachedTargetDepth = true;
    if ((stateBag.reachedTargetDepth && dive.catchesCount >= 5) || o2Ratio < 0.3 || tickIdx > 340) {
      stateBag.returning = true;
    }
    if (o2Ratio < 0.58) {
      for (let i = 0; i < dive.oxygenNodes.length; i++) {
        const n = dive.oxygenNodes[i]!;
        if (n.cooldownTicks === 0 && n.y <= 47 && Math.abs(n.x - d.x) < 11 && Math.abs(n.y - d.y) < 11) {
          const dx = n.x - d.x;
          const dy = n.y - d.y;
          const len = Math.hypot(dx, dy);
          if (len < 11) {
            base.moveX = dx / Math.max(0.1, len);
            base.moveY = dy / Math.max(0.1, len);
            return base;
          }
        }
      }
    }
    if (threateningPred) {
      // Sloppy human-like delayed reaction: dodges after ~14 ticks of telegraph
      stateBag.casualReactCooldown += 1;
      if (stateBag.casualReactCooldown >= 14) {
        const dx = d.x - threateningPred.x;
        const dy = d.y - threateningPred.y;
        const len = Math.max(0.1, Math.hypot(dx, dy));
        base.moveX = -dy / len;
        base.moveY = dx / len - 0.3;
        base.dashHeld = true;
        return base;
      }
    } else {
      stateBag.casualReactCooldown = 0;
    }
    if (!stateBag.reachedTargetDepth) {
      const shaftX = getShaftCenterX(d.y + 4, dive.layoutSeed);
      const wanderX = Math.sin(tickIdx * 0.04 + (dive.layoutSeed % 9)) * 0.3;
      base.moveX = Math.max(-1, Math.min(1, (shaftX - d.x) * 0.25 + wanderX));
      base.moveY = 1;
      base.dashHeld = o2Ratio > 0.48;
      return base;
    }
    const nearbyFish = findNearestCreature(
      dive,
      (c) => c.aiState === "patrol" && c.behavior !== "boss" && c.y >= 24 && c.y <= 48,
      11,
    );
    if (nearbyFish) {
      const dx = nearbyFish.x - d.x;
      const dy = nearbyFish.y - d.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      const swap = tickIdx % 90 === 40;
      const slash = len < 2.6 && tickIdx % 22 === 0;
      base.moveX = len > 3.5 ? dx / len : 0;
      base.moveY = len > 3.5 ? dy / len : 0;
      base.aimX = dx / len;
      base.aimY = dy / len;
      base.weaponSwapPressed = swap;
      base.secondaryPressed = slash;
      base.primaryPressed = !swap && !slash && len < 8.0 && tickIdx % 12 === 0;
      return base;
    }
    base.moveX = Math.sin(tickIdx * 0.03 + (dive.layoutSeed % 17)) * 0.78;
    base.moveY = d.y < targetFloor ? 0.75 : -0.35;
    return base;
  }

  // Boss Cheeser
  let boss: DiveCreature | undefined;
  for (let i = 0; i < dive.creatures.length; i++) {
    if (dive.creatures[i]!.speciesId === stateBag.bossId) {
      boss = dive.creatures[i]!;
      break;
    }
  }
  if (!boss || boss.aiState === "dead" || boss.aiState === "carvable" || o2Ratio < 0.25 || tickIdx > 195) {
    if (boss && boss.aiState === "carvable" && dive.droneExtractionsRemaining > 0) {
      const dx = boss.x - d.x;
      const dy = boss.y - d.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      if (len <= TUNING.world.droneExtractRadius + boss.radius) {
        base.droneExtractPressed = true;
        return base;
      }
      base.moveX = dx / len;
      base.moveY = dy / len;
      return base;
    }
    stateBag.returning = true;
  }
  if (boss) {
    if (stateBag.bossId === "boss_mantis_shrimp" && boss.sleepMaxGauge <= MANTIS_PULLEY.baseSleepMax) {
      const pdx = MANTIS_PULLEY.x - d.x;
      const pdy = MANTIS_PULLEY.y - d.y;
      const plen = Math.max(0.1, Math.hypot(pdx, pdy));
      if (plen <= MANTIS_PULLEY.interactRadius) {
        base.interactPressed = true;
        return base;
      }
      if (dive.activeSlot === "firearm" && plen < 11) {
        base.aimX = pdx / plen;
        base.aimY = pdy / plen;
        base.primaryPressed = tickIdx % 10 === 0;
        return base;
      }
    }
    if (stateBag.bossId === "boss_wolf_eel" && boss.aiState === "charge") {
      const anchor = WOLF_EEL_ANCHORS[0]!;
      const adx = anchor.x - d.x;
      const ady = anchor.y - d.y;
      const alen = Math.max(0.1, Math.hypot(adx, ady));
      if (alen <= 2.6) {
        base.interactHeld = true;
        return base;
      }
      base.moveX = adx / alen;
      base.moveY = ady / alen;
      base.dashHeld = true;
      return base;
    }
    const wantSlot =
      dive.primaryFirearm && (dive.primaryFirearm.ammoInMag > 0 || dive.primaryFirearm.reserveAmmo > 0)
        ? "firearm"
        : "harpoon";
    if (dive.activeSlot !== wantSlot) {
      base.weaponSwapPressed = true;
      return base;
    }
    const dx = boss.x - d.x;
    const dy = boss.y - d.y;
    const len = Math.max(0.1, Math.hypot(dx, dy));
    const radial = len < 6.5 ? -0.6 : len > 9.5 ? 0.6 : 0;
    const tangent = tickIdx % 120 < 60 ? 0.8 : -0.8;
    base.moveX = (dx / len) * radial + (-dy / len) * tangent;
    base.moveY = (dy / len) * radial + (dx / len) * tangent;
    base.dashHeld = boss.aiState === "telegraph" || boss.aiState === "charge";
    base.aimX = dx / len;
    base.aimY = dy / len;
    base.primaryPressed = tickIdx % 12 === 0;
    return base;
  }
  return base;
}

function getArchetypeMaxTicks(archetype: ArchetypeName): number {
  switch (archetype) {
    case "Speedrunner":
      return 360;
    case "Casual/Bad Player":
      return 350;
    case "Wall-Hugger/Seam Hunter":
      return 185;
    case "Chaos Monkey":
      return 160;
    case "Economy Hoarder":
      return 205;
    case "Boss Cheeser":
      return 205;
  }
}

function runSingleSimulation(archetype: ArchetypeName, seed: number, runIdx: number): RunOutcome {
  let state = setupArchetypeState(archetype, seed, runIdx);
  const rng = new DeterministicRng((seed ^ 0x9e3779b1) >>> 0);
  const maxTicks = getArchetypeMaxTicks(archetype);

  let star1 = 0;
  let star2 = 0;
  let star3 = 0;
  let nanViolations = 0;
  let oobViolations = 0;
  let stuckTicks = 0;
  let softlock = false;
  let predatorHits = 0;
  let droneExtractions = 0;
  let ticksExecuted = 0;

  const stateBag = {
    returning: false,
    reachedTargetDepth: false,
    wallSide: (runIdx % 2 === 0 ? 1 : -1) as -1 | 1,
    casualReactCooldown: 0,
    bossId: BOSS_IDS[runIdx % BOSS_IDS.length]!,
  };

  let lastX = state.dive!.diver.x;
  let lastY = state.dive!.diver.y;

  const events: SimEvent[] = [];
  for (let t = 0; t < maxTicks; t++) {
    if (state.phase !== "dive" || !state.dive) break;
    const dive = state.dive;
    const input = buildPersonaInput(archetype, dive, t, rng, stateBag);
    events.length = 0;
    const nextBase = stepDive(state, dive, input, state.tick + 1, events);
    (nextBase as { stateHash?: string }).stateHash = "00000000";
    state = nextBase as SimState;
    ticksExecuted += 1;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      if (ev.type === "creature_captured") {
        if (ev.starRank === 1) star1 += 1;
        else if (ev.starRank === 2) star2 += 1;
        else star3 += 1;
      } else if (ev.type === "drone_extracted") {
        droneExtractions += 1;
      } else if (ev.type === "diver_damaged" && ev.cause === "creature") {
        predatorHits += 1;
      }
    }

    if (state.phase === "dive" && state.dive) {
      const chk = isFiniteDive(state.dive);
      if (chk.nan) nanViolations += 1;
      if (chk.oob) oobViolations += 1;

      const moved = Math.hypot(state.dive.diver.x - lastX, state.dive.diver.y - lastY);
      const tryingToMove =
        Math.hypot(input.moveX, input.moveY) > 0.35 &&
        state.dive.harpoon.phase === "ready" &&
        !input.interactHeld;
      if (tryingToMove && moved < 0.002 && state.dive.exitReason === "active") {
        stuckTicks += 1;
        if (stuckTicks >= 300) {
          softlock = true;
          break;
        }
      } else {
        stuckTicks = 0;
      }
      lastX = state.dive.diver.x;
      lastY = state.dive.diver.y;
    }
  }

  const summary = state.meta.lastDiveSummary;
  const blackout = summary
    ? summary.exitReason === "oxygen_depleted"
    : state.dive?.exitReason === "oxygen_depleted" || (state.dive?.diver.oxygen ?? 1) <= 0;
  const survived = !blackout && !softlock;
  const maxDepthMeters = summary ? summary.maxDepthMeters : state.dive?.maxDepthReachedMeters ?? 0;
  const haulKg = summary
    ? summary.securedItems.reduce((acc, it) => acc + it.unitWeightKg * it.quantity, 0)
    : (state.dive?.bag ?? [])
        .filter((it) => it.unitWeightKg > 0)
        .reduce((acc, it) => acc + it.unitWeightKg * it.quantity, 0);

  const lv1ShallowsRun = archetype === "Casual/Bad Player";
  return {
    archetype,
    seed,
    survived,
    blackout,
    maxDepthMeters,
    haulKg,
    star1,
    star2,
    star3,
    softlock,
    nanViolations,
    oobViolations,
    lv1ShallowsRun,
    lv1ShallowsDeath: lv1ShallowsRun && blackout,
    predatorHits,
    droneExtractions,
    ticksExecuted,
  };
}

// ---------------------------------------------------------------------------
// 30-Campaign 10-Day Meta + Sushi Economy Swarm
// ---------------------------------------------------------------------------

const TOTAL_GEAR_UPGRADE_STEPS = GEAR_UPGRADE_TRACKS.reduce(
  (sum, track) => sum + (getMaxGearLevel(track.key) - getMinGearLevel(track.key)),
  0,
);

const GEAR_UPGRADE_PRIORITY: readonly GearUpgradeKey[] = [
  "divingSuitLevel",
  "o2TankLevel",
  "cargoBoxLevel",
  "harpoonLevel",
  "salvageDroneLevel",
  "knifeLevel",
];

/** Zone ore & culinary seasoning nodes mirroring `src/sim/worldGen.ts` pickup depth bands. */
const ZONE_ORE_NODES: readonly {
  readonly itemId: string;
  readonly minSafeDepth: number;
  readonly bountyGold: number;
  readonly chance: number;
  readonly isCulinary?: boolean;
}[] = [
  { itemId: "sea_kelp", minSafeDepth: 50, bountyGold: 12, chance: 0.78, isCulinary: true },
  { itemId: "brine_sea_salt", minSafeDepth: 50, bountyGold: 18, chance: 0.65, isCulinary: true },
  { itemId: "copper_ore", minSafeDepth: 50, bountyGold: 28, chance: 0.85 },
  { itemId: "iron_ore", minSafeDepth: 80, bountyGold: 42, chance: 0.82 },
  { itemId: "silver_ore", minSafeDepth: 150, bountyGold: 56, chance: 0.88 },
  { itemId: "sunken_hull_salvage", minSafeDepth: 150, bountyGold: 72, chance: 0.72 },
  { itemId: "abyssal_kombu", minSafeDepth: 150, bountyGold: 36, chance: 0.74, isCulinary: true },
  { itemId: "silver_ore", minSafeDepth: 150, bountyGold: 64, chance: 0.76 },
  { itemId: "amethyst_crystal", minSafeDepth: 230, bountyGold: 95, chance: 0.86 },
  { itemId: "titanium_ore", minSafeDepth: 375, bountyGold: 110, chance: 0.85 },
  { itemId: "amethyst_crystal", minSafeDepth: 375, bountyGold: 120, chance: 0.8 },
];

function computeGearProgressPct(meta: MetaState): number {
  let bought = 0;
  for (let i = 0; i < GEAR_UPGRADE_TRACKS.length; i++) {
    const key = GEAR_UPGRADE_TRACKS[i]!.key;
    bought += Math.max(0, meta.gear[key] - getMinGearLevel(key));
  }
  return Number(((bought / Math.max(1, TOTAL_GEAR_UPGRADE_STEPS)) * 100).toFixed(1));
}

function getMaxEnhancedDishLevel(meta: MetaState): number {
  let maxLv = 1;
  for (let i = 0; i < meta.recipes.length; i++) {
    if (meta.recipes[i]!.level > maxLv) maxLv = meta.recipes[i]!.level;
  }
  return maxLv;
}

/** Synthesize a realistic gear-gated dive haul and settle it strictly through `settleDiveExtraction`. */
function executeRealisticDiveSettlement(
  state: SimState,
  rng: DeterministicRng,
  counters: { oreMined: number },
  isNightDive = false,
): SimState {
  const stats = deriveDiveStats(state.meta.gear);
  const hasTranq = state.meta.gear.ownedFirearmIds.includes("tranq_rifle");
  const hasNet = state.meta.gear.ownedFirearmIds.includes("net_gun");
  const weather = state.weather;
  // Starter Lv.1 O2 (100 bar) keeps Day 1 inside the sunlit upper reef shelf (3–13m);
  // higher O2 + Suit tiers progressively unlock deep Shallows, Medium Depth, and Abyssal Depths.
  // On Night Dives, the diver accesses both nocturnal Shallows fauna and deeper +50% rare/3★ veins up to safeDepthMeters.
  const o2DepthReach =
    stats.maxOxygen <= 110
      ? state.day === 1 && state.timeOfDay === "morning"
        ? 10.5
        : isNightDive
          ? 42
          : 13.5
      : stats.maxOxygen <= 155
        ? 84
        : stats.maxOxygen <= 210
          ? 152
          : 258;
  const maxDepth = Math.min(258, stats.safeDepthMeters, o2DepthReach);
  const bag: DiveLootItem[] = [];
  let nextUid = 1;
  let weightKg = 0;

  // 1. Collect accessible zone ores & culinary seaweeds (Fog boosts bonus salvage/ores!)
  const fogOreBoost = weather === "fog" ? 1.25 : 1.0;
  for (let i = 0; i < ZONE_ORE_NODES.length; i++) {
    const node = ZONE_ORE_NODES[i]!;
    if (stats.safeDepthMeters < node.minSafeDepth) continue;
    const needCopper = (state.meta.pantry["copper_ore"] ?? 0) < 3;
    const needIron = (state.meta.pantry["iron_ore"] ?? 0) < 3;
    const needSilver = (state.meta.pantry["silver_ore"] ?? 0) < 4;
    if (node.itemId === "copper_ore" && stats.safeDepthMeters >= 150 && !needCopper) continue;
    if (node.itemId === "iron_ore" && stats.safeDepthMeters >= 230 && !needIron) continue;
    if (node.itemId === "silver_ore" && stats.safeDepthMeters >= 375 && !needSilver) continue;
    const reachScale = node.itemId === "copper_ore" && stats.maxOxygen <= 110 ? 0.55 : 0.92;
    if (rng.nextFloat() < Math.min(0.98, node.chance * reachScale * fogOreBoost)) {
      const w = ORE_SALVAGE_CATALOG[node.itemId]?.weightKg ?? 1.0;
      if (weightKg + w <= stats.overweightLimitKg) {
        bag.push({
          uid: nextUid++,
          kind: "material",
          itemId: node.itemId,
          speciesId: null,
          quantity: 1,
          unitWeightKg: w,
          starRank: 2,
        });
        bag.push({
          uid: nextUid++,
          kind: "material",
          itemId: "gold_coins",
          speciesId: null,
          quantity: node.bountyGold,
          unitWeightKg: 0,
          starRank: 1,
        });
        weightKg += w;
        if (!node.isCulinary) counters.oreMined += 1;
      }
    }
  }

  // Fog extra salvage cache; Night Dive sunken lantern coins
  if (rng.nextFloat() < (weather === "fog" ? 0.78 : 0.45)) {
    const cacheGold =
      weather === "fog"
        ? 58
        : isNightDive
          ? 65
          : stats.safeDepthMeters >= 230
            ? 90
            : stats.safeDepthMeters >= 150
              ? 50
              : 25;
    bag.push({
      uid: nextUid++,
      kind: "material",
      itemId: "gold_coins",
      speciesId: null,
      quantity: cacheGold,
      unitWeightKg: 0,
      starRank: 1,
    });
  }

  // 2. Catch zone-appropriate species (Night Dive targets nocturnal fauna +50% rare; Storm spawns Shallows crossovers)
  const weightedPool: { sp: (typeof ALL_SPECIES)[number]; weight: number }[] = [];
  let totalPoolWeight = 0;
  for (let i = 0; i < ALL_SPECIES.length; i++) {
    const sp = ALL_SPECIES[i]!;
    if (sp.isBoss) continue;
    if (sp.isNocturnal && !isNightDive) continue;
    const stormCrossover =
      !isNightDive &&
      weather === "heavy_rain" &&
      (sp.id === "bluefin_tuna" || sp.id === "great_barracuda");
    if (!stormCrossover && sp.minDepthMeters > maxDepth - 2) continue;
    if (sp.isApexPredator && stats.harpoonDamage < 28 && !hasTranq && !isNightDive) continue;
    if (sp.isApexPredator && isNightDive && stats.harpoonDamage < 24 && !hasTranq) continue;

    let w = sp.spawnCount;
    if (isNightDive) {
      if (sp.isNocturnal) w *= maxDepth < 130 ? 4.8 : 2.2;
      else if (sp.isRare) w *= 2.4; // +50% nocturnal rare encounter focus
      else if (maxDepth >= 130 && sp.minDepthMeters >= 100) w *= 2.6;
      else w *= 0.35;
    }
    if (sp.maxHp > stats.harpoonDamage * 2.1 && !hasTranq) w *= isNightDive ? 0.5 : 0.22;
    if (sp.isRare && !isNightDive) w *= 0.45;
    if (stormCrossover) w = 1.6;
    if (!isNightDive) {
      if (maxDepth >= 130 && sp.minDepthMeters >= 100) w *= 2.4;
      else if (maxDepth >= 80 && sp.minDepthMeters >= 45) w *= 2.1;
      else if (maxDepth >= 50 && sp.minDepthMeters >= 14) w *= 1.25;
    }
    if (w > 0) {
      weightedPool.push({ sp, weight: w });
      totalPoolWeight += w;
    }
  }

  // Fill ratio grows realistically with O2 endurance (Lv.1 ~34-48% cargo; Lv.3+ ~82-102%)
  const minFill = stats.maxOxygen <= 110 ? 0.34 : stats.maxOxygen <= 155 ? 0.74 : 0.84;
  const maxFill = stats.maxOxygen <= 110 ? 0.48 : stats.maxOxygen <= 155 ? 0.92 : 1.04;
  const targetWeight = stats.cargoCapacityKg * rng.nextRange(minFill, maxFill);
  let catches = 0;
  let attempts = 0;
  while (weightKg < targetWeight && attempts < 24 && weightedPool.length > 0) {
    attempts += 1;
    let roll = rng.nextFloat() * totalPoolWeight;
    let sp = weightedPool[weightedPool.length - 1]!.sp;
    for (let i = 0; i < weightedPool.length; i++) {
      roll -= weightedPool[i]!.weight;
      if (roll <= 0) {
        sp = weightedPool[i]!.sp;
        break;
      }
    }
    if (weightKg + sp.weightKg > stats.overweightLimitKg * 1.02) continue;

    let star: CatchQualityStar = 2;
    if (sp.minStarRank === 3) {
      star = 3;
    } else if (hasTranq || (hasNet && sp.weightKg <= 3.5)) {
      star = rng.nextFloat() < (isNightDive ? 0.84 : 0.68) ? 3 : 2;
    } else {
      const r = rng.nextFloat();
      star = r < 0.2 ? 1 : 2;
      // Night Dive +50% 3★ preservation on harpoon captures
      if (isNightDive && star === 2 && rng.nextFloat() < 0.5) {
        star = 3;
      }
    }
    bag.push({
      uid: nextUid++,
      kind: "fish_whole",
      itemId: sp.id,
      speciesId: sp.id,
      quantity: 1,
      unitWeightKg: sp.weightKg,
      starRank: star,
    });
    weightKg += sp.weightKg;
    catches += 1;
  }

  // 3. Salvage Drone extracts extra high-value heavy catches boat-safe (0 carried weight!)
  if (stats.droneCalls > 0 && weightedPool.length > 0) {
    const heavyTop = weightedPool
      .map((e) => e.sp)
      .sort((a, b) => b.baseMarketGold - a.baseMarketGold)
      .slice(0, 4);
    for (let d = 0; d < stats.droneCalls; d++) {
      const sp = heavyTop[rng.nextInt(0, heavyTop.length - 1)]!;
      const star: CatchQualityStar =
        hasTranq || sp.minStarRank === 3 || (isNightDive && rng.nextFloat() < 0.5) ? 3 : 2;
      bag.push({
        uid: nextUid++,
        kind: "fish_whole",
        itemId: sp.id,
        speciesId: sp.id,
        quantity: 1,
        unitWeightKg: sp.weightKg,
        starRank: star,
        droneExtracted: true,
      });
      catches += 1;
    }
  }

  // Night Dive carries slightly higher predator danger (7% vs 5% daytime blackout rate)
  const blackout = state.day >= 2 && rng.nextFloat() < (isNightDive ? 0.06 : 0.05);
  const reason = blackout ? "oxygen_depleted" : "surfaced";

  // Build minimal valid DiveState for real settleDiveExtraction()
  const mockDive: DiveState = {
    layoutSeed: rng.nextUint32(),
    isNightDive,
    elapsedTicks: Math.round(rng.nextRange(1800, 3400)),
    worldWidthUnits: TUNING.world.widthUnits,
    worldMaxDepthMeters: TUNING.world.maxDepthMeters,
    depthMeters: 1.5,
    maxDepthReachedMeters: Math.round(maxDepth * rng.nextRange(0.75, 0.96)),
    currentZone: maxDepth >= 130 ? "abyssal_depths" : maxDepth >= 50 ? "twilight_kelp" : "reef_shallows",
    diver: {
      x: 0,
      y: 1.5,
      vx: 0,
      vy: 0,
      radius: TUNING.diver.radius,
      facing: 1,
      aimAngleRad: 0,
      action: "idle",
      actionTicks: 0,
      dashActive: false,
      hitFreezeTicks: 0,
      invulnTicks: 0,
      surfaceHoldSec: 1,
      oxygen: blackout ? 0 : stats.maxOxygen * 0.35,
      maxOxygen: stats.maxOxygen,
      safeDepthMeters: stats.safeDepthMeters,
      pressureTier: "safe",
      pressureTickAccumSec: 0,
      warningLevel: "none",
      weightKg,
      cargoCapacityKg: stats.cargoCapacityKg,
      overweightLimitKg: stats.overweightLimitKg,
      overweightTier: weightKg > stats.overweightLimitKg ? 2 : weightKg > stats.cargoCapacityKg ? 1 : 0,
    },
    activeSlot: "harpoon",
    harpoon: {
      phase: "ready",
      tip: "steel",
      tipX: 0,
      tipY: 1.5,
      dirX: 1,
      dirY: 0,
      lengthUnits: 0,
      maxRangeUnits: stats.harpoonRangeUnits,
      damage: stats.harpoonDamage,
      hookedCreatureId: null,
      phaseTimerSec: 0,
      struggle: null,
    },
    knifeCooldownTicks: 0,
    primaryFirearm: null,
    reserveFirearm: null,
    bag,
    droneExtractionsRemaining: 0,
    creatures: [],
    projectiles: [],
    pickups: [],
    oxygenNodes: [],
    escapePods: [],
    currentZones: [],
    nextEntityId: nextUid,
    catchesCount: catches,
    killsCount: 0,
    exitReason: reason,
  };

  const events: SimEvent[] = [];
  const settled = settleDiveExtraction(state, mockDive, reason, state.tick + 1, events);
  return {
    ...settled,
    rngState: rng.getState(),
    phase: settled.timeOfDay === "evening" ? "sushi_prep" : "boat",
    stateHash: "00000000",
  };
}

/** Deterministic active Sushi Server bot driving real `stepSushiService` ticks (zero-alloc scratch input). */
function buildSushiServerInput(sushi: SushiServiceState, tickIdx: number): InputFrame {
  const inp = resetScratchSushiInput(tickIdx + 1);
  const sx = sushi.server.x;

  if (sushi.activeQte) {
    if (sushi.activeQte.kind === "pour_drink") {
      if (sushi.activeQte.drink === "draft_beer") {
        inp.pourHeld =
          !sushi.activeQte.released &&
          sushi.activeQte.fillRatio < 0.68 &&
          sushi.activeQte.fillRatio + sushi.activeQte.foamRatio < 0.90;
      } else {
        inp.pourHeld = !sushi.activeQte.released && sushi.activeQte.fillRatio < 0.78;
      }
      return inp;
    }
    // Tactile alternating W/S rhythm strokes on 0.14s cadence
    inp.grateDelta = tickIdx % 7 === 0 ? (sushi.activeQte.expectedDir ?? 1) : 0;
    return inp;
  }

  const stationRange = TUNING.sushi.stationInteractRadius * 0.78;
  const seatRange = TUNING.sushi.seatInteractRadius * 0.78;

  // Priority 1: Refill empty/low wasabi before Chef Kuro stalls (if no Lv.4+ Hall staff already grating)
  const hallGrating = sushi.hallStaff.some((hs) => hs.task === "grate_wasabi");
  if (sushi.wasabiCharges <= 20 && !hallGrating) {
    const dist = sushi.wasabiStationX - sx;
    if (Math.abs(dist) <= stationRange) {
      inp.interactPressed = true;
      return inp;
    }
    inp.moveX = dist > 0 ? 1 : -1;
    inp.dashHeld = sushi.server.stamina > 35;
    return inp;
  }

  // Priority 2: Deliver dish or tray-carried drink already on tray
  if (sushi.server.tray.length > 0) {
    for (let i = 0; i < sushi.customers.length; i++) {
      const c = sushi.customers[i]!;
      let match = false;
      if (c.state === "waiting_food" && c.orderedRecipeId) {
        for (let t = 0; t < sushi.server.tray.length; t++) {
          const ti = sushi.server.tray[t]!;
          if (ti.kind === "dish" && ti.recipeOrDrinkId === c.orderedRecipeId) {
            match = true;
            break;
          }
        }
      } else if (c.state === "waiting_drink" && c.wantsDrink) {
        for (let t = 0; t < sushi.server.tray.length; t++) {
          const ti = sushi.server.tray[t]!;
          if (ti.kind === "drink" && ti.recipeOrDrinkId === c.wantsDrink) {
            match = true;
            break;
          }
        }
      }
      if (match) {
        const dist = c.x - sx;
        if (Math.abs(dist) <= seatRange) {
          inp.interactPressed = true;
          return inp;
        }
        inp.moveX = dist > 0 ? 1 : -1;
        inp.dashHeld = sushi.server.stamina > 30;
        return inp;
      }
    }
    // Discard orphaned tray item if guest walked out
    const distTrash = sushi.trashBinX - sx;
    if (Math.abs(distTrash) <= stationRange) {
      inp.interactPressed = true;
      return inp;
    }
    inp.moveX = distTrash > 0 ? 1 : -1;
    return inp;
  }

  // Priority 3: Pick up plated dish from pass
  if (sushi.passPlates.length > 0 && sushi.server.tray.length < sushi.server.maxTraySlots) {
    const dist = sushi.kitchenPassX - sx;
    if (Math.abs(dist) <= stationRange) {
      inp.interactPressed = true;
      return inp;
    }
    inp.moveX = dist > 0 ? 1 : -1;
    inp.dashHeld = sushi.server.stamina > 30;
    return inp;
  }

  // Priority 4: Walk to Drink Station (Kettle / Beer Tap) to pour for waiting guest
  let needsDrinkPour = false;
  for (let i = 0; i < sushi.customers.length; i++) {
    const c = sushi.customers[i]!;
    if (c.state === "waiting_drink" && c.wantsDrink) {
      needsDrinkPour = true;
      break;
    }
  }
  if (needsDrinkPour && sushi.server.tray.length < sushi.server.maxTraySlots) {
    const dist = sushi.drinkStationX - sx;
    if (Math.abs(dist) <= stationRange) {
      inp.interactPressed = true;
      return inp;
    }
    inp.moveX = dist > 0 ? 1 : -1;
    inp.dashHeld = sushi.server.stamina > 40;
    return inp;
  }

  // Priority 5: Bus dirty tables so seats reopen cleanly
  for (let i = 0; i < sushi.seats.length; i++) {
    const seat = sushi.seats[i]!;
    if (!seat.hasTrash) continue;
    const dist = seat.x - sx;
    if (Math.abs(dist) <= seatRange) {
      inp.interactHeld = true;
      inp.interactPressed = tickIdx % 6 === 0;
      return inp;
    }
    inp.moveX = dist > 0 ? 1 : -1;
    return inp;
  }

  // Park near the kitchen pass ready for the next plate
  const idleDist = sushi.kitchenPassX + 2.5 - sx;
  if (Math.abs(idleDist) > 0.6) {
    inp.moveX = idleDist > 0 ? 1 : -1;
  }
  return inp;
}

/** Spend available gold + mined ores on Boat iDiver & Workshop upgrades (strictly via real sim functions). */
function spendBoatUpgrades(
  state: SimState,
  counters: { oreConsumed: number; dockSalesGold: number },
): SimState {
  let meta = state.meta;
  let tick = state.tick;
  const events: SimEvent[] = [];

  // Optional 50% dock fish sale when player has surplus low-tier fillets and is close to a Suit upgrade
  const nextSuit = getNextGearTier("divingSuitLevel", meta.gear.divingSuitLevel);
  if (
    nextSuit &&
    hasRequiredMaterials(meta.pantry, nextSuit.requiredMaterials) &&
    meta.gold < nextSuit.costGold &&
    nextSuit.costGold - meta.gold <= 80
  ) {
    for (const spId of ["cobalt_sardine", "coral_clown", "sunburst_tang"]) {
      const avail = meta.pantry[spId] ?? 0;
      if (avail > 3) {
        const beforeGold = meta.gold;
        const sold = applySellPantryFish(meta, spId, Math.min(3, avail - 2), ++tick, events);
        if (sold && sold.gold > beforeGold) {
          counters.dockSalesGold += sold.gold - beforeGold;
          meta = sold;
          break;
        }
      }
    }
  }

  // 1. Buy affordable iDiver gear upgrades in realistic priority order (respecting gold + ore sinks!)
  let boughtAny = true;
  while (boughtAny) {
    boughtAny = false;
    // Choose the lowest-level priority track that is currently affordable (both gold AND ores)
    let bestKey: GearUpgradeKey | null = null;
    let bestScore = Infinity;
    for (let i = 0; i < GEAR_UPGRADE_PRIORITY.length; i++) {
      const key = GEAR_UPGRADE_PRIORITY[i]!;
      const curLv = meta.gear[key];
      const nextTier = getNextGearTier(key, curLv);
      if (!nextTier) continue;
      if (meta.gold < nextTier.costGold) continue;
      if (!hasRequiredMaterials(meta.pantry, nextTier.requiredMaterials)) continue;
      // Prioritize Suit first when affordable so depth zones unlock on schedule
      const score = (key === "divingSuitLevel" ? curLv - 0.8 : curLv) + i * 0.08;
      if (score < bestScore) {
        bestScore = score;
        bestKey = key;
      }
    }
    if (bestKey) {
      const nextTier = getNextGearTier(bestKey, meta.gear[bestKey])!;
      const oreCount = (nextTier.requiredMaterials ?? []).reduce((s, m) => s + m.quantity, 0);
      const nextMeta = applyBuyGearUpgrade({ ...state, meta }, bestKey, ++tick, events);
      if (nextMeta !== meta) {
        meta = nextMeta;
        counters.oreConsumed += oreCount;
        boughtAny = true;
      }
    }
  }

  // 2. Craft & upgrade Workshop firearms (Tranq -> Net -> Sniper) & elemental tips using mined ores
  const workshopTargets: readonly { readonly id: string; readonly minDay: number; readonly minSuit: number }[] = [
    { id: "tranq_rifle", minDay: 3, minSuit: 2 },
    { id: "net_gun", minDay: 5, minSuit: 3 },
    { id: "sniper_rifle", minDay: 6, minSuit: 4 },
  ];
  for (let wi = 0; wi < workshopTargets.length; wi++) {
    const wt = workshopTargets[wi]!;
    if (state.day < wt.minDay || meta.gear.divingSuitLevel < wt.minSuit) continue;
    const def = getWeaponById(wt.id)!;
    if (!meta.gear.ownedFirearmIds.includes(wt.id)) {
      const bpHave = getBlueprintCount(meta.gear, wt.id);
      const bpNeed = Math.max(0, def.blueprintsRequired - bpHave);
      const totalCost = bpNeed * def.blueprintCostGold + def.craftCostGold;
      if (meta.gold >= totalCost + 120) {
        for (let b = 0; b < bpNeed; b++) {
          meta = applyWorkshopFirearmCommand(meta, WORKSHOP_CMD.buyBlueprint(wt.id), ++tick, events) ?? meta;
        }
        meta = applyWorkshopFirearmCommand(meta, WORKSHOP_CMD.craftWeapon(wt.id), ++tick, events) ?? meta;
      }
    } else {
      const nextSpec = getNextWeaponTierSpec(meta.gear, wt.id);
      if (nextSpec && hasRequiredMaterials(meta.pantry, nextSpec.requiredMaterials)) {
        const bpHave = getBlueprintCount(meta.gear, wt.id);
        const bpNeed = Math.max(0, nextSpec.upgradeBlueprints - bpHave);
        const totalCost = bpNeed * def.blueprintCostGold + nextSpec.upgradeCostGold;
        if (meta.gold >= totalCost + 120) {
          for (let b = 0; b < bpNeed; b++) {
            meta = applyWorkshopFirearmCommand(meta, WORKSHOP_CMD.buyBlueprint(wt.id), ++tick, events) ?? meta;
          }
          const beforeTier = getOwnedWeaponTier(meta.gear, wt.id);
          meta = applyWorkshopFirearmCommand(meta, WORKSHOP_CMD.upgradeWeapon(wt.id), ++tick, events) ?? meta;
          if (getOwnedWeaponTier(meta.gear, wt.id) > beforeTier) {
            counters.oreConsumed += (nextSpec.requiredMaterials ?? []).reduce((s, m) => s + m.quantity, 0);
          }
        }
      }
    }
  }

  // 3. Forge & upgrade Shock / Poison harpoon tips using mined ores
  if (state.day >= 4) {
    for (const tip of ["shock", "poison"] as const) {
      const beforeLv = getHarpoonTipLevel(meta.gear, tip);
      const nextTip = getNextHarpoonTipTierSpec(meta.gear, tip);
      if (
        nextTip &&
        meta.gold >= nextTip.costGold + 150 &&
        hasRequiredMaterials(meta.pantry, nextTip.requiredMaterials)
      ) {
        meta = applyWorkshopFirearmCommand(meta, WORKSHOP_CMD.craftTip(tip), ++tick, events) ?? meta;
        if (getHarpoonTipLevel(meta.gear, tip) > beforeLv) {
          counters.oreConsumed += (nextTip.requiredMaterials ?? []).reduce((s, m) => s + m.quantity, 0);
        }
      }
    }
  }

  return { ...state, tick, meta };
}

function runSingleEconomyCampaign(
  archetype: EconomyArchetype,
  campaignIdx: number,
): {
  readonly snapshots: readonly DaySnapshot[];
  readonly sushiTicksExecuted: number;
} {
  const seed = ((0x71e00001 + campaignIdx * 104_729) >>> 0) || 1;
  const init = createInitialSimState(seed);
  let state: SimState = {
    ...init,
    phase: "boat",
    previousPhase: "title",
    meta: {
      ...init.meta,
      recruitCandidates: [...STARTER_RECRUIT_CANDIDATES],
    },
  };
  const diveRng = new DeterministicRng((seed ^ 0x55aa33cc) >>> 0);
  const counters = { oreMined: 0, oreConsumed: 0, dockSalesGold: 0, totalWaste: 0 };
  const snapshots: DaySnapshot[] = [];
  let sushiTicksExecuted = 0;

  for (let day = 1; day <= ECONOMY_DAYS; day++) {
    // Morning Dive + Afternoon Dive
    state = executeRealisticDiveSettlement(state, diveRng, counters, false);
    state = executeRealisticDiveSettlement(state, diveRng, counters, false);

    // Skilled Night Diver takes Night Dives strategically on Days 2–7 (harvesting nocturnal fauna +50% 3★ rares
    // to accelerate gear, dish levels & Cooksta rank, then running full 90s Diamond banquets on Days 8–10)
    const takeNightDive = archetype === "Night Diver" && day >= 2 && day <= 7;
    if (takeNightDive) {
      state = executeRealisticDiveSettlement(state, diveRng, counters, true);
    }

    // Enter Night Sushi Prep
    let sushi: SushiServiceState = createSushiPrepState(
      state.day,
      state.nightDiveUsedToday,
      state.meta.reputation.rank,
      state.meta.staff,
    );
    let meta = state.meta;
    let tick = state.tick + 1;
    const prepEvents: SimEvent[] = [];

    // Claim any eligible Cooksta Rank-Up before opening
    const rankUp = applyClaimRankUp(meta, sushi, state.day, ++tick, prepEvents);
    meta = rankUp.meta;
    if (rankUp.sushi) sushi = rankUp.sushi;

    // Strict recruitment gating: hire starter Tier-0 Maki & Hana from recruitCandidates, then run Ads for Tier-1/2 elites
    if (state.day >= 3 && !meta.staff.some((s) => s.staffId === "staff_maki")) {
      const maki = getStaffById("staff_maki")!;
      if (meta.gold >= maki.hireCostGold + 180) {
        meta = applyHireStaff(meta, "staff_maki", ++tick, prepEvents);
      }
    }
    if (state.day >= 4 && !meta.staff.some((s) => s.staffId === "staff_hana")) {
      const hana = getStaffById("staff_hana")!;
      if (meta.gold >= hana.hireCostGold + 240) {
        meta = applyHireStaff(meta, "staff_hana", ++tick, prepEvents);
      }
    }
    // Run Tier-1 and Tier-2 Recruitment Ads once bank is healthy so mid/late-game gold sinks engage cleanly
    if (state.day >= 5 && meta.staff.length < 4 && meta.gold >= 560) {
      const targetAdTier: 1 | 2 = state.day >= 7 && meta.gold >= 1100 ? 2 : 1;
      const hasTargetTier = meta.recruitCandidates.some((id) => (getStaffById(id)?.tier ?? 0) >= targetAdTier);
      if (!hasTargetTier) {
        const ad = RECRUIT_AD_TIERS[targetAdTier]!;
        if (meta.gold >= ad.costGold + 350) {
          const rec = applyRecruitStaff(meta, targetAdTier, diveRng.getState(), ++tick, prepEvents);
          meta = rec.meta;
        }
      }
      const bestCand = meta.recruitCandidates
        .filter((id) => !meta.staff.some((s) => s.staffId === id))
        .map((id) => getStaffById(id)!)
        .filter(Boolean)
        .sort((a, b) => b.tier - a.tier)[0];
      if (bestCand && meta.gold >= bestCand.hireCostGold + 250) {
        meta = applyHireStaff(meta, bestCand.id, ++tick, prepEvents);
      }
    }
    // Train active staff along the quadratic late-game gold sink curve (Lv.4+ unlocks Hall Auto-Wasabi!)
    if (state.day >= 5 && meta.gold >= 400) {
      const targetMaxLv = state.day >= 8 ? 8 : state.day >= 6 ? 6 : 4;
      for (const member of [...meta.staff]) {
        if (member.assignment === "unassigned" || member.level >= targetMaxLv) continue;
        if (meta.gold >= 500) {
          meta = applyTrainStaff(meta, member.staffId, ++tick, prepEvents);
        }
      }
    }

    // Variety Chef & Night Diver research Signature Platters using Gold + Artisan Flames + Ores/Seasonings
    if (archetype !== "1-Dish Cheeser") {
      for (let si = 0; si < SIGNATURE_RECIPES.length; si++) {
        const sig = SIGNATURE_RECIPES[si]!;
        if (!isRecipeUnlocked(meta, sig) && canResearchRecipe(meta, sig) && meta.gold >= (sig.researchCostGold ?? 0) + 120) {
          const oreSpent = (sig.researchMaterials ?? [])
            .filter((m) => m.itemId.includes("ore") || m.itemId.includes("crystal") || m.itemId.includes("salvage"))
            .reduce((acc, m) => acc + m.quantity, 0);
          const res = applyResearchRecipe(meta, sushi, sig.id, state.day, ++tick, prepEvents);
          if (res.meta !== meta) {
            meta = res.meta;
            if (res.sushi) sushi = res.sushi;
            counters.oreConsumed += oreSpent;
            break;
          }
        }
      }
    }

    // Dish Enhancement: invest surplus fillets into top-value unlocked recipes (Day 2+, leaving >= 3 servings to serve)
    if (state.day >= 2) {
      const activeEvent = getSpecialEventNight(state.day, meta.reputation.rank);
      const enhanceCandidates = [...SUSHI_RECIPES]
        .filter((r) => isRecipeUnlocked(meta, r) && (meta.pantry[r.speciesId] ?? 0) > 0)
        .sort(
          (a, b) =>
            getEffectiveMenuRecipePrice(b, getRecipeLevel(meta, b.id), activeEvent) -
            getEffectiveMenuRecipePrice(a, getRecipeLevel(meta, a.id), activeEvent),
        );
      for (let c = 0; c < Math.min(4, enhanceCandidates.length); c++) {
        const rec = enhanceCandidates[c]!;
        const lv = getRecipeLevel(meta, rec.id);
        const cost = getRecipeEnhanceFilletCost(rec, lv);
        const avail = meta.pantry[rec.speciesId] ?? 0;
        if (cost !== null && avail >= cost + rec.filletsPerServing * 3) {
          const enh = applyEnhanceRecipe(meta, sushi, rec.id, state.day, ++tick, prepEvents);
          meta = enh.meta;
          if (enh.sushi) sushi = enh.sushi;
        }
      }
    }

    // Re-check Cooksta Rank-Up after Research / Enhancement raised highestDishTaste!
    const rankUpPostEnh = applyClaimRankUp(meta, sushi, state.day, ++tick, prepEvents);
    meta = rankUpPostEnh.meta;
    if (rankUpPostEnh.sushi) sushi = rankUpPostEnh.sushi;

    // Menu curation strategy:
    // - Variety Chef & Night Diver: stock 4–5 distinct highest-value unlocked recipes (triggers +25% Variety Bonus!)
    // - 1-Dish Cheeser: stock strictly 1 single Auto-Supply dish (triggers 1-dish Auto-Supply fatigue!)
    const finalEvent = getSpecialEventNight(state.day, meta.reputation.rank);
    const maxMenuDishes = archetype === "1-Dish Cheeser" ? 1 : 5;
    const menuCandidates = [...SUSHI_RECIPES]
      .filter((r) => isRecipeUnlocked(meta, r) && getMaxServingsFromPantry(r, meta.pantry) >= 1)
      .sort((a, b) => {
        if (archetype === "1-Dish Cheeser") {
          // Cheeser picks highest total stock × price single dish so it doesn't run out mid-night
          const sa = getMaxServingsFromPantry(a, meta.pantry);
          const sb = getMaxServingsFromPantry(b, meta.pantry);
          const pa = getEffectiveMenuRecipePrice(a, getRecipeLevel(meta, a.id), finalEvent);
          const pb = getEffectiveMenuRecipePrice(b, getRecipeLevel(meta, b.id), finalEvent);
          return Math.min(10, sb) * pb - Math.min(10, sa) * pa;
        }
        return (
          getEffectiveMenuRecipePrice(b, getRecipeLevel(meta, b.id), finalEvent) -
          getEffectiveMenuRecipePrice(a, getRecipeLevel(meta, a.id), finalEvent)
        );
      });

    let slottedCount = 0;
    for (let i = 0; i < menuCandidates.length && slottedCount < maxMenuDishes; i++) {
      const rec = menuCandidates[i]!;
      const availServings = getMaxServingsFromPantry(rec, meta.pantry);
      if (availServings <= 0) continue;
      const res = applySetMenuSlot(
        meta,
        sushi,
        slottedCount,
        rec.id,
        1,
        availServings > 1,
        ++tick,
        prepEvents,
        finalEvent,
      );
      meta = res.meta;
      sushi = res.sushi;
      slottedCount += 1;
    }

    // Open and step REAL Night Sushi Service!
    state = {
      ...state,
      tick,
      phase: "sushi_prep",
      timeOfDay: "evening",
      dive: null,
      sushi,
      meta,
    };
    const openedBase = openSushiService(state, ++tick, prepEvents);
    let nightProfit = 0;
    if (openedBase) {
      let svcState: SimState = { ...openedBase, stateHash: "00000000" };
      const svcEvents: SimEvent[] = [];
      for (let t = 0; t < 5100; t++) {
        if (svcState.phase !== "sushi_service" || !svcState.sushi) break;
        svcEvents.length = 0;
        const inp = buildSushiServerInput(svcState.sushi, t);
        const nextBase = stepSushiService(svcState, svcState.sushi, inp, svcState.tick + 1, svcEvents);
        (nextBase as { stateHash?: string }).stateHash = "00000000";
        svcState = nextBase as SimState;
        sushiTicksExecuted += 1;
      }
      state = svcState;
      nightProfit = state.meta.lastNightSummary?.netProfitGold ?? 0;
      counters.totalWaste += state.meta.lastNightSummary?.dishesWasted ?? 0;
    }

    // Advance to next morning on Boat and invest earned gold + mined ores into gear/workshop upgrades
    const advEvents: SimEvent[] = [];
    const nextMorning = advanceToNextDay(state, state.tick + 1, advEvents);
    state = { ...nextMorning, stateHash: "00000000" };
    state = spendBoatUpgrades(state, counters);

    // Check cash softlock invariant: can NEVER be stuck with 0g AND 0 fillets AND unable to earn
    const filletsLeft = countPantryFillets(state.meta.pantry);
    const cashSoftlock = state.meta.gold <= 0 && filletsLeft <= 0 && state.meta.lifetime.totalGoldEarned <= 0;

    snapshots.push({
      day,
      gold: state.meta.gold,
      cumulativeGold: state.meta.lifetime.totalGoldEarned,
      nightProfit,
      rank: state.meta.reputation.rank,
      rankIndex: getRankIndex(state.meta.reputation.rank),
      likes: state.meta.reputation.likes,
      highestTaste: state.meta.reputation.highestDishTaste,
      gearProgPct: computeGearProgressPct(state.meta),
      oreMined: counters.oreMined,
      oreConsumed: counters.oreConsumed,
      maxDishLevel: getMaxEnhancedDishLevel(state.meta),
      dockSalesGold: counters.dockSalesGold,
      totalWaste: counters.totalWaste,
      researchedCount: state.meta.reputation.researchedRecipeCount,
      cashSoftlock,
    });
  }

  return { snapshots, sushiTicksExecuted };
}

function summarizeEconomyArchetype(
  archetype: EconomyArchetype,
  allCampaigns: readonly (readonly DaySnapshot[])[],
): EconomyArchetypeSummary {
  const n = allCampaigns.length;
  const rankCounts = new Map<ReputationRank, number>();
  let sumBank = 0;
  let sumCumGold = 0;
  let sumNightProfit = 0;
  let sumHighestTaste = 0;
  let sumRankIdx = 0;
  let sumLikes = 0;
  let sumWaste = 0;
  let sumResearched = 0;
  let sumGearPct = 0;

  for (let i = 0; i < n; i++) {
    const camp = allCampaigns[i]!;
    const d10 = camp[ECONOMY_DAYS - 1]!;
    sumBank += d10.gold;
    sumCumGold += d10.cumulativeGold;
    sumHighestTaste += d10.highestTaste;
    sumRankIdx += d10.rankIndex;
    sumLikes += d10.likes;
    sumWaste += d10.totalWaste;
    sumResearched += d10.researchedCount;
    sumGearPct += d10.gearProgPct;
    rankCounts.set(d10.rank, (rankCounts.get(d10.rank) ?? 0) + 1);
    let campNightSum = 0;
    for (let d = 0; d < camp.length; d++) campNightSum += camp[d]!.nightProfit;
    sumNightProfit += campNightSum / camp.length;
  }

  let modalRank: ReputationRank = "coal";
  let modalCount = -1;
  for (const r of RANK_ORDER) {
    const cnt = rankCounts.get(r) ?? 0;
    if (cnt > modalCount) {
      modalCount = cnt;
      modalRank = r;
    }
  }

  return {
    archetype,
    campaigns: n,
    day10AvgBankGold: Math.round(sumBank / n),
    day10AvgCumGold: Math.round(sumCumGold / n),
    avgNightProfit: Math.round(sumNightProfit / n),
    avgHighestTaste: Math.round(sumHighestTaste / n),
    modalRank,
    avgRankIndex: Number((sumRankIdx / n).toFixed(2)),
    avgLikes: Number((sumLikes / n).toFixed(1)),
    avgTotalWaste: Number((sumWaste / n).toFixed(2)),
    avgResearched: Number((sumResearched / n).toFixed(2)),
    avgGearProgPct: Number((sumGearPct / n).toFixed(1)),
  };
}

function summarizeEconomyDay(allCampaigns: readonly (readonly DaySnapshot[])[], day: number): EconomyDaySummary {
  const rows = allCampaigns.map((c) => c[day - 1]!);
  const n = rows.length;
  const rankCounts = new Map<ReputationRank, number>();
  let sumGold = 0;
  let sumCumGold = 0;
  let sumNightProfit = 0;
  let sumRankIdx = 0;
  let sumLikes = 0;
  let sumGearPct = 0;
  let maxGearPct = 0;
  let sumOreUtilPct = 0;
  let sumMaxDishLv = 0;

  for (let i = 0; i < n; i++) {
    const r = rows[i]!;
    sumGold += r.gold;
    sumCumGold += r.cumulativeGold;
    sumNightProfit += r.nightProfit;
    sumRankIdx += r.rankIndex;
    sumLikes += r.likes;
    sumGearPct += r.gearProgPct;
    if (r.gearProgPct > maxGearPct) maxGearPct = r.gearProgPct;
    sumOreUtilPct += r.oreMined > 0 ? Math.min(100, (r.oreConsumed / r.oreMined) * 100) : 0;
    sumMaxDishLv += r.maxDishLevel;
    rankCounts.set(r.rank, (rankCounts.get(r.rank) ?? 0) + 1);
  }

  let modalRank: ReputationRank = "coal";
  let modalCount = -1;
  for (const r of RANK_ORDER) {
    const cnt = rankCounts.get(r) ?? 0;
    if (cnt > modalCount) {
      modalCount = cnt;
      modalRank = r;
    }
  }

  return {
    day,
    avgGold: Math.round(sumGold / n),
    avgCumulativeGold: Math.round(sumCumGold / n),
    avgNightProfit: Math.round(sumNightProfit / n),
    modalRank,
    avgRankIndex: Number((sumRankIdx / n).toFixed(2)),
    avgLikes: Number((sumLikes / n).toFixed(1)),
    avgGearProgPct: Number((sumGearPct / n).toFixed(1)),
    maxGearProgPct: Number(maxGearPct.toFixed(1)),
    avgOreUtilizationPct: Number((sumOreUtilPct / n).toFixed(1)),
    avgMaxDishLevel: Number((sumMaxDishLv / n).toFixed(2)),
  };
}

function verifyTwinReplayDeterminism(): boolean {
  const runTwin = (): string => {
    let s = createInitialSimState(0x5a7f0001);
    s = stepSim(s, { ...createNeutralInputFrame(1), command: { type: "start_new_game", seed: 0x5a7f0001 } }).state;
    s = stepSim(s, { ...createNeutralInputFrame(2), command: { type: "launch_dive" } }).state;
    for (let i = 0; i < 60; i++) {
      s = stepSim(s, {
        ...createNeutralInputFrame(s.tick + 1),
        moveX: i % 20 < 10 ? 0.7 : -0.7,
        moveY: 0.65,
        dashHeld: i % 15 < 5,
        primaryPressed: i % 18 === 4,
        droneExtractPressed: i === 40,
      }).state;
    }
    return hashSimState(s);
  };
  return runTwin() === runTwin();
}

interface BossDepthsStressReport {
  readonly elapsedMs: number;
  readonly sniper4ShotSurvival: ReadonlyArray<{
    readonly bossId: BossId;
    readonly maxHp: number;
    readonly hpAfter4Shots: number;
    readonly survived: boolean;
  }>;
  readonly wolfEelUnanchoredPullDelta: number;
  readonly wolfEelAnchoredDrift: number;
  readonly wolfEelGimmickPass: boolean;
  readonly mantisNoAutoSelfStun: boolean;
  readonly mantisPulleyStunPass: boolean;
  readonly mantisSeabedPodY: number;
  readonly mantisPodExtractPass: boolean;
  readonly proceduralSeedsTested: number;
  readonly proceduralReachableCount: number;
  readonly proceduralUniqueChunkLayouts: number;
  readonly proceduralGadgetTypesSeen: number;
  readonly proceduralSoftlocks: number;
  readonly proceduralNanErrors: number;
  readonly proceduralOobErrors: number;
  readonly allPassed: boolean;
}

function runBossAndDeepBiomeStressTrack(): BossDepthsStressReport {
  const t0 = performance.now();
  const baseEvents: SimEvent[] = [];

  const mkBossReadyState = (seed: number): SimState => {
    let s = createInitialSimState(seed);
    s = {
      ...s,
      phase: "dive",
      meta: {
        ...s.meta,
        gear: {
          ...s.meta.gear,
          o2TankLevel: 5,
          divingSuitLevel: 5,
          cargoBoxLevel: 5,
          harpoonLevel: 5,
          knifeLevel: 3,
          salvageDroneLevel: 3,
          ownedFirearmIds: ["sniper_rifle"],
          equippedFirearmId: "sniper_rifle",
          weaponBlueprints: {
            [weaponTierKey("sniper_rifle")]: 3,
          },
        },
      },
    };
    const dive = applyWorkshopLoadoutToDive(createDiveState(s.meta, seed, 1, false, "sunny"), s.meta.gear);
    return { ...s, dive };
  };

  const stepDiveFast = (s: SimState, partial: Partial<InputFrame>): SimState => {
    baseEvents.length = 0;
    const inp = resetScratchDiveInput(s.tick + 1);
    if (partial.moveX !== undefined) inp.moveX = partial.moveX;
    if (partial.moveY !== undefined) inp.moveY = partial.moveY;
    if (partial.aimX !== undefined) inp.aimX = partial.aimX;
    if (partial.aimY !== undefined) inp.aimY = partial.aimY;
    if (partial.aimActive !== undefined) inp.aimActive = partial.aimActive;
    if (partial.dashHeld !== undefined) inp.dashHeld = partial.dashHeld;
    if (partial.primaryPressed !== undefined) inp.primaryPressed = partial.primaryPressed;
    if (partial.interactHeld !== undefined) inp.interactHeld = partial.interactHeld;
    if (partial.interactPressed !== undefined) inp.interactPressed = partial.interactPressed;
    const next = stepDive(s, s.dive!, inp, s.tick + 1, baseEvents);
    return { ...next, stateHash: "00000000" };
  };

  // 1. Verify Sniper T3 cannot kill Giant Squid, Wolf Eel, or Mantis Shrimp in <= 4 shots
  const bossIds: readonly BossId[] = ["boss_giant_squid", "boss_wolf_eel", "boss_mantis_shrimp"];
  const sniper4ShotSurvival: Array<{ bossId: BossId; maxHp: number; hpAfter4Shots: number; survived: boolean }> = [];
  for (let bIdx = 0; bIdx < bossIds.length; bIdx++) {
    const bossId = bossIds[bIdx]!;
    const def = getBossDefinition(bossId)!;
    const base = mkBossReadyState(0x700100 + bIdx * 97);
    const boss = base.dive!.creatures.find((c) => c.speciesId === bossId)!;
    const facing: 1 | -1 = 1;
    const placedBoss: DiveCreature = {
      ...boss,
      x: def.lairAnchorX,
      y: def.lairAnchorY,
      vx: 0,
      vy: 0,
      facing,
      aiState: "patrol",
      stateTicks: 0,
      aggroTargetActive: true,
      sleepGauge: encodeBossMeta(1, 0),
    };
    const wp = getBossWeakPoint(placedBoss);
    const shootFromRight = bossId !== "boss_mantis_shrimp";
    const diverX = shootFromRight ? wp.x + 5.2 : wp.x - 5.2;
    const diverY = wp.y;
    const aimX = shootFromRight ? -1 : 1;
    let st: SimState = {
      ...base,
      dive: {
        ...base.dive!,
        activeSlot: "firearm",
        primaryFirearm: {
          ...base.dive!.primaryFirearm!,
          weaponId: "sniper_rifle",
          tier: 3,
          ammoInMag: 6,
          magCapacity: 6,
          reserveAmmo: 12,
          cooldownTicks: 0,
          reloadTicks: 0,
        },
        diver: {
          ...base.dive!.diver,
          x: diverX,
          y: diverY,
          vx: 0,
          vy: 0,
          oxygen: 400,
          maxOxygen: 400,
          invulnTicks: 999,
        },
        creatures: [placedBoss],
        projectiles: [],
      },
    };
    for (let shot = 0; shot < 4; shot++) {
      // Pin boss cleanly on weakpoint line before each Sniper T3 shot
      const curBoss = st.dive!.creatures[0]!;
      if (curBoss.aiState === "carvable" || curBoss.aiState === "dead") break;
      const curWp = getBossWeakPoint(curBoss);
      const dx = curWp.x - st.dive!.diver.x;
      const dy = curWp.y - st.dive!.diver.y;
      const len = Math.max(0.01, Math.hypot(dx, dy));
      st = {
        ...st,
        dive: {
          ...st.dive!,
          primaryFirearm: { ...st.dive!.primaryFirearm!, ammoInMag: 6, cooldownTicks: 0, reloadTicks: 0 },
        },
      };
      st = stepDiveFast(st, { aimX: dx / len, aimY: dy / len, aimActive: true, primaryPressed: true });
      for (let t = 0; t < 18; t++) {
        st = stepDiveFast(st, { aimX, aimY: 0 });
      }
    }
    const afterBoss = st.dive!.creatures[0]!;
    const survived = afterBoss.hp > 0 && afterBoss.aiState !== "carvable" && afterBoss.aiState !== "dead";
    sniper4ShotSurvival.push({
      bossId,
      maxHp: afterBoss.maxHp,
      hpAfter4Shots: afterBoss.hp,
      survived,
    });
  }

  // 2. Wolf Eel suction (28 u/s²) pulls unanchored dashing diver while anchored diver resists
  const wolfAnchor = WOLF_EEL_ANCHORS[0]!;
  const wolfDef = getBossDefinition("boss_wolf_eel")!;
  const setupWolfSuction = (): SimState => {
    const base = mkBossReadyState(0x700201);
    const boss = base.dive!.creatures.find((c) => c.speciesId === "boss_wolf_eel")!;
    return {
      ...base,
      dive: {
        ...base.dive!,
        diver: {
          ...base.dive!.diver,
          x: wolfAnchor.x,
          y: wolfAnchor.y,
          vx: 0,
          vy: 0,
          oxygen: 350,
          maxOxygen: 350,
          invulnTicks: 200,
        },
        creatures: [
          {
            ...boss,
            x: wolfDef.lairAnchorX,
            y: wolfDef.lairAnchorY,
            vx: 0,
            vy: 0,
            facing: -1,
            aiState: "charge",
            stateTicks: WOLF_EEL_SUCTION_DURATION_TICKS,
            aggroTargetActive: true,
            sleepGauge: encodeBossMeta(1, 2),
          },
        ],
        projectiles: [],
      },
    };
  };
  let unanchored = setupWolfSuction();
  let anchored = setupWolfSuction();
  const startDistToWolf = Math.hypot(wolfDef.lairAnchorX - wolfAnchor.x, wolfDef.lairAnchorY - wolfAnchor.y);
  for (let i = 0; i < 65; i++) {
    // Unanchored diver tries dashing full speed AWAY from Wolf Eel (-X) without grabbing anchor
    unanchored = stepDiveFast(unanchored, { moveX: -1, dashHeld: true, interactHeld: false });
    anchored = stepDiveFast(anchored, { moveX: 0, interactHeld: true });
  }
  const endDistUnanchored = Math.hypot(
    unanchored.dive!.creatures[0]!.x - unanchored.dive!.diver.x,
    unanchored.dive!.creatures[0]!.y - unanchored.dive!.diver.y,
  );
  const wolfEelUnanchoredPullDelta = Number((startDistToWolf - endDistUnanchored).toFixed(2));
  const wolfEelAnchoredDrift = Number(
    Math.hypot(anchored.dive!.diver.x - wolfAnchor.x, anchored.dive!.diver.y - wolfAnchor.y).toFixed(2),
  );
  const wolfEelGimmickPass = wolfEelUnanchoredPullDelta >= 0.8 && wolfEelAnchoredDrift <= 0.35;

  // 3. Mantis Shrimp: no auto self-stun on shockwave_punch, pulley triggers stun, defeat unlocks 248m escape pod
  const mantisBase = mkBossReadyState(0x700303);
  const mantisEntity = mantisBase.dive!.creatures.find((c) => c.speciesId === "boss_mantis_shrimp")!;
  const mantisDef = getBossDefinition("boss_mantis_shrimp")!;
  let mantisNoAuto = false;
  let ms: SimState = {
    ...mantisBase,
    dive: {
      ...mantisBase.dive!,
      diver: {
        ...mantisBase.dive!.diver,
        x: mantisDef.lairAnchorX + 10.0,
        y: mantisDef.lairAnchorY,
        vx: 0,
        vy: 0,
        oxygen: 350,
        maxOxygen: 350,
        invulnTicks: 400,
      },
      creatures: [
        {
          ...mantisEntity,
          x: mantisDef.lairAnchorX,
          y: mantisDef.lairAnchorY,
          vx: 0,
          vy: 0,
          facing: 1,
          aiState: "patrol",
          stateTicks: 0,
          aggroTargetActive: true,
          sleepGauge: encodeBossMeta(1, 0),
        },
      ],
      projectiles: [],
    },
  };
  for (let i = 0; i < 70; i++) {
    ms = stepDiveFast(ms, {});
    if (ms.dive!.projectiles.some((p) => p.owner === "creature" && p.kind === "shockwave")) {
      const b = ms.dive!.creatures[0]!;
      mantisNoAuto = b.aiState !== "stunned" && !getBossWeakPoint(b).exposedEverywhere;
      break;
    }
  }

  // Pulley drop stuns Mantis Shrimp -> exposedEverywhere === true
  let mp: SimState = {
    ...mantisBase,
    dive: {
      ...mantisBase.dive!,
      diver: {
        ...mantisBase.dive!.diver,
        x: MANTIS_PULLEY.x - 0.8,
        y: MANTIS_PULLEY.y,
        vx: 0,
        vy: 0,
        oxygen: 350,
        maxOxygen: 350,
        invulnTicks: 400,
      },
      creatures: [
        {
          ...mantisEntity,
          x: MANTIS_PULLEY.x,
          y: mantisDef.lairAnchorY,
          vx: 0,
          vy: 0,
          facing: 1,
          aiState: "patrol",
          stateTicks: 0,
          aggroTargetActive: true,
          sleepGauge: encodeBossMeta(1, 0),
        },
      ],
      projectiles: [],
    },
  };
  mp = stepDiveFast(mp, { interactPressed: true });
  const mantisPulleyStunPass =
    mp.dive!.creatures[0]!.aiState === "stunned" &&
    getBossWeakPoint(mp.dive!.creatures[0]!).exposedEverywhere === true;

  // Defeat Mantis Shrimp -> seabed escape pod spawns at ~248m & extracts cleanly
  let mk: SimState = {
    ...mp,
    dive: {
      ...mp.dive!,
      activeSlot: "firearm",
      diver: { ...mp.dive!.diver, x: MANTIS_PULLEY.x - 4.0, y: mantisDef.lairAnchorY },
      creatures: [{ ...mp.dive!.creatures[0]!, hp: 5 }],
    },
  };
  mk = stepDiveFast(mk, { aimX: 1, aimY: 0, aimActive: true, primaryPressed: true });
  for (let i = 0; i < 12; i++) {
    mk = stepDiveFast(mk, {});
  }
  const seabedPod = mk.dive!.escapePods.find((p) => p.y >= 245);
  const mantisSeabedPodY = seabedPod ? seabedPod.y : 0;
  let mantisPodExtractPass = false;
  if (seabedPod) {
    let pe: SimState = {
      ...mk,
      dive: {
        ...mk.dive!,
        diver: { ...mk.dive!.diver, x: seabedPod.x, y: seabedPod.y, vx: 0, vy: 0 },
      },
    };
    const holdTicks = Math.ceil(TUNING.world.escapePodHoldSec * 50) + 5;
    for (let i = 0; i < holdTicks && pe.phase === "dive"; i++) {
      pe = stepDiveFast(pe, { interactHeld: true });
    }
    mantisPodExtractPass = pe.phase === "dive_summary" && pe.meta.lastDiveSummary?.exitReason === "escape_pod";
  }

  // 4. 20 Seeded Procedural Medium/Depths Layouts: BFS reachability + 0 softlocks / NaN / OOB
  const proceduralSeedsTested = 20;
  let proceduralReachableCount = 0;
  let proceduralSoftlocks = 0;
  let proceduralNanErrors = 0;
  let proceduralOobErrors = 0;
  const chunkSignatures = new Set<string>();
  const gadgetIdsSeen = new Set<string>();

  for (let i = 0; i < proceduralSeedsTested; i++) {
    const seed = ((0x31000001 + i * 7919) >>> 0) || 1;
    const stBase = mkBossReadyState(seed);
    const dive = stBase.dive!;
    const chunks = getProceduralBiomeChunks(dive.layoutSeed);
    chunkSignatures.add(chunks.map((c) => `${c.kind}:${c.side}`).join("|"));
    for (const p of dive.pickups) {
      if (p.kind === "weapon_crate" && (p.itemId === "uv_flare" || p.itemId === "sonar_ping" || p.itemId === "o2_booster")) {
        gadgetIdsSeen.add(p.itemId);
      }
    }
    const reach = verifyBlueHoleReachability(dive);
    if (reach.ok) proceduralReachableCount += 1;
    else proceduralSoftlocks += 1;

    // Active swim stress inside Medium Depth (75m) and Depths (145m)
    for (const startDepth of [75, 145] as const) {
      let cur: SimState = {
        ...stBase,
        dive: {
          ...dive,
          depthMeters: startDepth,
          diver: {
            ...dive.diver,
            x: getShaftCenterX(startDepth, dive.layoutSeed),
            y: startDepth,
            vx: 0,
            vy: 0,
            oxygen: 320,
            maxOxygen: 320,
          },
        },
      };
      const halfW = cur.dive!.worldWidthUnits * 0.5 + 0.25;
      const maxD = cur.dive!.worldMaxDepthMeters + 0.25;
      let movedDist = 0;
      for (let t = 0; t < 45 && cur.phase === "dive"; t++) {
        const px = cur.dive!.diver.x;
        const py = cur.dive!.diver.y;
        const dirX = t < 22 ? (i % 2 === 0 ? 0.65 : -0.65) : i % 2 === 0 ? -0.65 : 0.65;
        cur = stepDiveFast(cur, { moveX: dirX, moveY: 0.55, dashHeld: t % 12 < 4 });
        if (cur.phase !== "dive" || !cur.dive) break;
        const dv = cur.dive.diver;
        if (!Number.isFinite(dv.x) || !Number.isFinite(dv.y) || !Number.isFinite(dv.oxygen)) {
          proceduralNanErrors += 1;
          break;
        }
        if (Math.abs(dv.x) > halfW || dv.y < -0.25 || dv.y > maxD) {
          proceduralOobErrors += 1;
          break;
        }
        movedDist += Math.hypot(dv.x - px, dv.y - py);
      }
      if (movedDist < 2.0) proceduralSoftlocks += 1;
    }
  }

  const allPassed =
    sniper4ShotSurvival.every((r) => r.survived) &&
    wolfEelGimmickPass &&
    mantisNoAuto &&
    mantisPulleyStunPass &&
    mantisSeabedPodY >= 245 &&
    mantisPodExtractPass &&
    proceduralReachableCount === proceduralSeedsTested &&
    chunkSignatures.size >= 8 &&
    gadgetIdsSeen.size === 3 &&
    proceduralSoftlocks === 0 &&
    proceduralNanErrors === 0 &&
    proceduralOobErrors === 0;

  return {
    elapsedMs: Math.round(performance.now() - t0),
    sniper4ShotSurvival,
    wolfEelUnanchoredPullDelta,
    wolfEelAnchoredDrift,
    wolfEelGimmickPass,
    mantisNoAutoSelfStun: mantisNoAuto,
    mantisPulleyStunPass,
    mantisSeabedPodY,
    mantisPodExtractPass,
    proceduralSeedsTested,
    proceduralReachableCount,
    proceduralUniqueChunkLayouts: chunkSignatures.size,
    proceduralGadgetTypesSeen: gadgetIdsSeen.size,
    proceduralSoftlocks,
    proceduralNanErrors,
    proceduralOobErrors,
    allPassed,
  };
}

function main(): void {
  const t0 = performance.now();

  // 1. 180-Run Dive Swarm
  const outcomes: RunOutcome[] = [];
  let totalDiveTicks = 0;

  for (let aIdx = 0; aIdx < ARCHETYPES.length; aIdx++) {
    const archetype = ARCHETYPES[aIdx]!;
    for (let r = 0; r < RUNS_PER_ARCHETYPE; r++) {
      const seed = ((0x4b524e4b + aIdx * 100_003 + r * 7919) >>> 0) || 1;
      const out = runSingleSimulation(archetype, seed, r);
      outcomes.push(out);
      totalDiveTicks += out.ticksExecuted;
    }
  }
  const diveElapsedMs = Math.round(performance.now() - t0);

  // 2. 3-Archetype 10-Day Meta + Sushi Economy Swarm (Variety Chef vs. 1-Dish Cheeser vs. Night Diver)
  const tEcon0 = performance.now();
  const campaignsByArchetype = new Map<EconomyArchetype, (readonly DaySnapshot[])[]>();
  let totalSushiTicks = 0;
  for (const econArch of ECONOMY_ARCHETYPES) {
    const list: (readonly DaySnapshot[])[] = [];
    for (let c = 0; c < ECONOMY_CAMPAIGNS_PER_ARCHETYPE; c++) {
      const res = runSingleEconomyCampaign(econArch, c);
      list.push(res.snapshots);
      totalSushiTicks += res.sushiTicksExecuted;
    }
    campaignsByArchetype.set(econArch, list);
  }
  const econElapsedMs = Math.round(performance.now() - tEcon0);
  const varietyCampaigns = campaignsByArchetype.get("Variety Chef")!;
  const allEconCampaigns = ECONOMY_ARCHETYPES.flatMap((a) => campaignsByArchetype.get(a)!);
  const archetypeComparisons = ECONOMY_ARCHETYPES.map((a) =>
    summarizeEconomyArchetype(a, campaignsByArchetype.get(a)!),
  );
  const varietySummary = archetypeComparisons.find((s) => s.archetype === "Variety Chef")!;
  const cheeserSummary = archetypeComparisons.find((s) => s.archetype === "1-Dish Cheeser")!;
  const nightDiverSummary = archetypeComparisons.find((s) => s.archetype === "Night Diver")!;
  const varietyBeatsCheeser =
    varietySummary.day10AvgCumGold > cheeserSummary.day10AvgCumGold &&
    varietySummary.avgLikes > cheeserSummary.avgLikes;
  const nightDivePositiveEv =
    nightDiverSummary.day10AvgCumGold > varietySummary.day10AvgCumGold;

  // 3. Boss Gimmicks & Deep Biome Stress Track (Sniper cap, Wolf Eel suction, Mantis pulley + 248m pod, 20 seeded layouts)
  const bossDepths = runBossAndDeepBiomeStressTrack();

  const determinismOk = verifyTwinReplayDeterminism();
  const elapsedMs = Math.round(performance.now() - t0);

  // Dive Scorecard Aggregation
  const perArchetype: ArchetypeScorecard[] = ARCHETYPES.map((arch) => {
    const group = outcomes.filter((o) => o.archetype === arch);
    const n = group.length;
    const survived = group.filter((o) => o.survived).length;
    const blackouts = group.filter((o) => o.blackout).length;
    const avgDepthM = Number((group.reduce((s, o) => s + o.maxDepthMeters, 0) / n).toFixed(1));
    const avgHaulKg = Number((group.reduce((s, o) => s + o.haulKg, 0) / n).toFixed(2));
    const s1 = group.reduce((s, o) => s + o.star1, 0);
    const s2 = group.reduce((s, o) => s + o.star2, 0);
    const s3 = group.reduce((s, o) => s + o.star3, 0);
    const totalCatches = s1 + s2 + s3;
    const denom = Math.max(1, totalCatches);
    return {
      archetype: arch,
      runs: n,
      survivalRatePct: Number(((survived / n) * 100).toFixed(1)),
      blackoutRatePct: Number(((blackouts / n) * 100).toFixed(1)),
      avgDepthM,
      avgHaulKg,
      star1Pct: Number(((s1 / denom) * 100).toFixed(1)),
      star2Pct: Number(((s2 / denom) * 100).toFixed(1)),
      star3Pct: Number(((s3 / denom) * 100).toFixed(1)),
      totalCatches,
      softlocks: group.filter((o) => o.softlock).length,
      nanErrors: group.reduce((s, o) => s + o.nanViolations, 0),
      oobErrors: group.reduce((s, o) => s + o.oobViolations, 0),
    };
  });

  const totalRuns = outcomes.length;
  const totalSurvived = outcomes.filter((o) => o.survived).length;
  const totalBlackouts = outcomes.filter((o) => o.blackout).length;
  const totalS1 = outcomes.reduce((s, o) => s + o.star1, 0);
  const totalS2 = outcomes.reduce((s, o) => s + o.star2, 0);
  const totalS3 = outcomes.reduce((s, o) => s + o.star3, 0);
  const totalCatches = totalS1 + totalS2 + totalS3;
  const catchDenom = Math.max(1, totalCatches);
  const totalSoftlocks = outcomes.reduce((s, o) => s + (o.softlock ? 1 : 0), 0);
  const totalNan = outcomes.reduce((s, o) => s + o.nanViolations, 0);
  const totalOob = outcomes.reduce((s, o) => s + o.oobViolations, 0);
  const lv1Runs = outcomes.filter((o) => o.lv1ShallowsRun);
  const lv1Deaths = lv1Runs.filter((o) => o.lv1ShallowsDeath).length;
  const lv1MortalityPct = Number(((lv1Deaths / Math.max(1, lv1Runs.length)) * 100).toFixed(1));
  const totalPredatorHits = outcomes.reduce((s, o) => s + o.predatorHits, 0);

  // Economy Scorecard Aggregation (Day 1 / Day 3 / Day 5 / Day 10 + Day 2 collapse check)
  const econReportDays = [1, 3, 5, 10] as const;
  const economyMilestones = econReportDays.map((d) => summarizeEconomyDay(varietyCampaigns, d));
  const day2Summary = summarizeEconomyDay(varietyCampaigns, 2);
  const day2MaxOutCollapses = allEconCampaigns.filter((c) => c[1]!.gearProgPct >= 75).length;
  const night1OverRankCount = allEconCampaigns.filter((c) => c[0]!.rankIndex > 1).length;
  const cashSoftlocks = allEconCampaigns.reduce(
    (sum, c) => sum + c.filter((snap) => snap.cashSoftlock).length,
    0,
  );

  const scorecard = {
    totalRuns,
    totalDiveTicks,
    totalSushiTicks,
    diveElapsedMs,
    econElapsedMs,
    elapsedMs,
    determinismOk,
    overall: {
      survivalRatePct: Number(((totalSurvived / totalRuns) * 100).toFixed(1)),
      blackoutRatePct: Number(((totalBlackouts / totalRuns) * 100).toFixed(1)),
      avgDepthM: Number((outcomes.reduce((s, o) => s + o.maxDepthMeters, 0) / totalRuns).toFixed(1)),
      avgHaulKg: Number((outcomes.reduce((s, o) => s + o.haulKg, 0) / totalRuns).toFixed(2)),
      starSplitPct: {
        star1: Number(((totalS1 / catchDenom) * 100).toFixed(1)),
        star2: Number(((totalS2 / catchDenom) * 100).toFixed(1)),
        star3: Number(((totalS3 / catchDenom) * 100).toFixed(1)),
      },
      totalCatches,
      predatorHits: totalPredatorHits,
      softlocks: totalSoftlocks,
      nanErrors: totalNan,
      oobErrors: totalOob,
      lv1ShallowsMortalityPct: lv1MortalityPct,
    },
    archetypes: perArchetype,
    economy: {
      campaignsPerArchetype: ECONOMY_CAMPAIGNS_PER_ARCHETYPE,
      totalCampaigns: allEconCampaigns.length,
      daysPerCampaign: ECONOMY_DAYS,
      day2AvgGearProgPct: day2Summary.avgGearProgPct,
      day2MaxGearProgPct: day2Summary.maxGearProgPct,
      day2MaxOutCollapses,
      night1OverRankCount,
      cashSoftlocks,
      varietyBeatsCheeser,
      nightDivePositiveEv,
      milestones: economyMilestones,
      archetypeComparison: archetypeComparisons,
    },
    bossDepths,
  };

  console.log("### Playtest Swarm Scorecard (180 Headless Seeded Dive Runs)");
  console.log("");
  console.log(
    "| Archetype | Runs | Survival | Blackout | Avg Depth | Avg Haul | 1★/2★/3★ Split | Catches | Softlocks | NaN/OOB |",
  );
  console.log("| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |");
  for (const row of perArchetype) {
    console.log(
      `| ${row.archetype} | ${row.runs} | ${row.survivalRatePct.toFixed(1)}% | ${row.blackoutRatePct.toFixed(1)}% | ${row.avgDepthM.toFixed(1)}m | ${row.avgHaulKg.toFixed(2)} kg | ${row.star1Pct.toFixed(0)}%/${row.star2Pct.toFixed(0)}%/${row.star3Pct.toFixed(0)}% | ${row.totalCatches} | ${row.softlocks} | ${row.nanErrors}/${row.oobErrors} |`,
    );
  }
  console.log("");
  console.log(
    `**Dive Overall:** ${totalRuns} runs (${totalDiveTicks} ticks) in **${diveElapsedMs}ms** · Survival ${scorecard.overall.survivalRatePct}% · Blackout ${scorecard.overall.blackoutRatePct}% · Lv.1 Shallows Mortality ${lv1MortalityPct}% · Predator Hits ${totalPredatorHits} · 1★/2★/3★ ${scorecard.overall.starSplitPct.star1}%/${scorecard.overall.starSplitPct.star2}%/${scorecard.overall.starSplitPct.star3}% · Softlocks ${totalSoftlocks} · NaN ${totalNan} · OOB ${totalOob}`,
  );
  console.log("");
  console.log(`### 10-Day Meta + Sushi Economy Swarm — Variety Chef Milestones (${ECONOMY_CAMPAIGNS_PER_ARCHETYPE} Campaigns · ${ECONOMY_CAMPAIGNS_PER_ARCHETYPE * ECONOMY_DAYS} Nights)`);
  console.log("");
  console.log(
    "| Day | Avg Gold (Bank) | Avg Cum. Gold | Avg Night Profit | Cooksta Rank (Avg) | Gear Prog % | Ore Utilization | Avg Max Dish Lv |",
  );
  console.log("| ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |");
  for (const m of economyMilestones) {
    const rankLabel = m.modalRank.charAt(0).toUpperCase() + m.modalRank.slice(1);
    console.log(
      `| Day ${m.day} | ${m.avgGold}g | ${m.avgCumulativeGold}g | +${m.avgNightProfit}g | ${rankLabel} (${m.avgRankIndex.toFixed(2)} · ${m.avgLikes.toFixed(1)}♥) | ${m.avgGearProgPct.toFixed(1)}% | ${m.avgOreUtilizationPct.toFixed(1)}% | Lv.${m.avgMaxDishLevel.toFixed(1)} |`,
    );
  }
  console.log("");
  console.log(`### 10-Day Economy Archetype Comparison (${allEconCampaigns.length} Campaigns · ${allEconCampaigns.length * ECONOMY_DAYS} Nights)`);
  console.log("");
  console.log(
    "| Archetype | Campaigns | Day-10 Bank | Avg Cum. Gold | Avg Night Profit | Avg Best Taste | Cooksta Rank (Likes) | Avg Total Waste | Researched Platters | Gear Prog % |",
  );
  console.log("| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |");
  for (const s of archetypeComparisons) {
    const rankLabel = s.modalRank.charAt(0).toUpperCase() + s.modalRank.slice(1);
    console.log(
      `| ${s.archetype} | ${s.campaigns} | ${s.day10AvgBankGold}g | ${s.day10AvgCumGold}g | +${s.avgNightProfit}g | ${s.avgHighestTaste} | ${rankLabel} (${s.avgRankIndex.toFixed(2)} · ${s.avgLikes.toFixed(1)}♥) | ${s.avgTotalWaste.toFixed(2)} | ${s.avgResearched.toFixed(2)} | ${s.avgGearProgPct.toFixed(1)}% |`,
    );
  }
  console.log("");
  console.log(
    `**Economy Overall:** ${allEconCampaigns.length} campaigns (${totalSushiTicks} sushi ticks) in **${econElapsedMs}ms** · Variety > 1-Dish Cheese **${varietyBeatsCheeser ? "PASS" : "FAIL"}** · Night Dive Positive EV **${nightDivePositiveEv ? "PASS" : "FAIL"}** · Day-2 Gear Prog ${day2Summary.avgGearProgPct.toFixed(1)}% (max ${day2Summary.maxGearProgPct.toFixed(1)}%) · Day-2 Max-Out Collapses **${day2MaxOutCollapses}** · Night-1 Over-Rank **${night1OverRankCount}** · Cash Softlocks **${cashSoftlocks}** · Total Runtime **${elapsedMs}ms** · Determinism ${determinismOk ? "PASS" : "FAIL"}`,
  );
  console.log("");
  console.log("### Boss Gimmicks & Deep Biome Stress Track");
  console.log("");
  console.log("| Check | Measured Result | Status |");
  console.log("| --- | --- | --- |");
  for (const row of bossDepths.sniper4ShotSurvival) {
    console.log(
      `| Sniper T3 4-Shot Cap (${row.bossId}) | ${row.hpAfter4Shots}/${row.maxHp} HP left after 4 weakpoint shots | ${row.survived ? "PASS" : "FAIL"} |`,
    );
  }
  console.log(
    `| Wolf Eel Suction (28 u/s²) vs Anchor | Unanchored pull +${bossDepths.wolfEelUnanchoredPullDelta}m (vs Dash) · Anchored drift ${bossDepths.wolfEelAnchoredDrift}m | ${bossDepths.wolfEelGimmickPass ? "PASS" : "FAIL"} |`,
  );
  console.log(
    `| Mantis Shrimp Pulley & No Auto-Stun | No auto-stun=${bossDepths.mantisNoAutoSelfStun} · Pulley stun=${bossDepths.mantisPulleyStunPass} · Pod @ ${bossDepths.mantisSeabedPodY}m (extract=${bossDepths.mantisPodExtractPass}) | ${bossDepths.mantisNoAutoSelfStun && bossDepths.mantisPulleyStunPass && bossDepths.mantisPodExtractPass ? "PASS" : "FAIL"} |`,
  );
  console.log(
    `| 20 Seeded Procedural Medium/Depths | Reachable ${bossDepths.proceduralReachableCount}/${bossDepths.proceduralSeedsTested} · ${bossDepths.proceduralUniqueChunkLayouts} chunk layouts · ${bossDepths.proceduralGadgetTypesSeen}/3 deep gadgets · Softlocks ${bossDepths.proceduralSoftlocks} · NaN/OOB ${bossDepths.proceduralNanErrors}/${bossDepths.proceduralOobErrors} | ${bossDepths.proceduralReachableCount === bossDepths.proceduralSeedsTested && bossDepths.proceduralSoftlocks === 0 && bossDepths.proceduralNanErrors === 0 && bossDepths.proceduralOobErrors === 0 ? "PASS" : "FAIL"} |`,
  );
  console.log("");
  console.log(
    `**Boss/Depths Overall:** completed in **${bossDepths.elapsedMs}ms** · All Checks **${bossDepths.allPassed ? "PASS" : "FAIL"}** · Total Swarm Runtime **${elapsedMs}ms**`,
  );
  console.log("");
  console.log("```json");
  console.log(JSON.stringify(scorecard));
  console.log("```");

  if (
    !determinismOk ||
    !bossDepths.allPassed ||
    totalSoftlocks > 0 ||
    totalNan > 0 ||
    totalOob > 0 ||
    day2MaxOutCollapses > 0 ||
    night1OverRankCount > 0 ||
    cashSoftlocks > 0 ||
    !varietyBeatsCheeser ||
    !nightDivePositiveEv
  ) {
    process.exitCode = 1;
  }
}

main();
