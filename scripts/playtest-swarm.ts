/**
 * Fast, zero-DOM headless persona swarm runner for Krunked the Diver.
 *
 * Executes 180 seeded deterministic `src/sim/` runs across 6 distinct player
 * archetypes (30 runs each) in < 5 seconds and prints a compact JSON +
 * Markdown scorecard covering survival rate, blackout rate, average depth,
 * average haul kg, 1★/2★/3★ capture split, softlocks, NaN/OOB invariants,
 * and Lv.1 Shallows mortality.
 */
import { performance } from "node:perf_hooks";
import {
  createInitialSimState,
  createNeutralInputFrame,
  type DiveCreature,
  type DiveState,
  type InputFrame,
  type SimEvent,
  type SimState,
} from "../src/contracts/index.js";
import {
  EQUIPPED_TIP_KEY,
  TUNING,
  encodeHarpoonTip,
  getSpeciesById,
  harpoonTipKey,
  weaponTierKey,
} from "../src/data/index.js";
import {
  DeterministicRng,
  MANTIS_PULLEY,
  WOLF_EEL_ANCHORS,
  applyWorkshopLoadoutToDive,
  createDiveState,
  finalizeSimState,
  getBossDefinition,
  getShaftCenterX,
  hashSimState,
  stepDive,
  stepSim,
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
  let bestDist = maxDist;
  for (let i = 0; i < dive.creatures.length; i++) {
    const c = dive.creatures[i]!;
    if (!predicate(c)) continue;
    const d = Math.hypot(c.x - dive.diver.x, c.y - dive.diver.y);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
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
    // Strictly Lv.1 starter gear for honest Day 1 Shallows mortality telemetry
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

function buildPersonaInput(
  archetype: ArchetypeName,
  dive: DiveState,
  tickIdx: number,
  rng: DeterministicRng,
  stateBag: {
    returning: boolean;
    wallSide: -1 | 1;
    casualReactCooldown: number;
    bossId: BossId;
  },
): InputFrame {
  const base = createNeutralInputFrame(tickIdx + 1);
  const d = dive.diver;
  const o2Ratio = d.oxygen / Math.max(1, d.maxOxygen);

  // Active Harpoon QTE resolution (shared across non-chaos personas)
  if (dive.harpoon.phase === "struggle" && dive.harpoon.struggle) {
    const q = dive.harpoon.struggle;
    if (archetype === "Chaos Monkey") {
      return {
        ...base,
        qteTapPressed: rng.nextFloat() < 0.4,
        qteLeftPressed: rng.nextFloat() < 0.35,
        qteRightPressed: rng.nextFloat() < 0.35,
        cancelPressed: rng.nextFloat() < 0.08,
      };
    }
    if (q.kind === "tap") {
      return { ...base, qteTapPressed: tickIdx % 3 === 0 };
    }
    if (q.kind === "alternate_lr") {
      return {
        ...base,
        qteLeftPressed: q.expectedSide === -1 && tickIdx % 3 === 0,
        qteRightPressed: q.expectedSide === 1 && tickIdx % 3 === 0,
      };
    }
    const nearSweet = Math.abs(q.pointerPos - 0.5) <= TUNING.harpoon.qteTimingSweetHalfWidth * 0.9;
    return { ...base, qteTapPressed: nearSweet };
  }

  // Emergency blackout rescue auto-confirm
  if (dive.exitReason === "oxygen_depleted") {
    return { ...base, confirmPressed: true };
  }

  // Threat avoidance helper for telegraphed lunges
  const threateningPred = findNearestCreature(
    dive,
    (c) => (c.aiState === "telegraph" || c.aiState === "charge") && c.behavior !== "passive_school" && c.behavior !== "passive_wander",
    10.5,
  );

  // Check if returning to surface or nearby escape pod
  if (stateBag.returning) {
    const nearPod = dive.escapePods.find((p) => Math.hypot(d.x - p.x, d.y - p.y) <= 8.5 && d.y > 24);
    if (nearPod) {
      const dx = nearPod.x - d.x;
      const dy = nearPod.y - d.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= TUNING.world.escapePodInteractRadius * 0.85) {
        return { ...base, interactHeld: true };
      }
      return {
        ...base,
        moveX: dx / Math.max(0.1, dist),
        moveY: dy / Math.max(0.1, dist),
        dashHeld: o2Ratio < 0.35,
      };
    }
    // Navigate cleanly out of recessed boss cavern overhangs before ascending the main shaft
    if (d.y >= 146 && d.y <= 171 && d.x < -3.5) {
      return { ...base, moveX: 1, moveY: d.y < 153 ? 0.35 : 0, dashHeld: o2Ratio > 0.25 };
    }
    if (d.y >= 189 && d.y <= 214 && d.x > 3.5) {
      return { ...base, moveX: -1, moveY: d.y < 196 ? 0.35 : 0, dashHeld: o2Ratio > 0.25 };
    }
    if (d.y >= 231 && Math.abs(d.x) > 12) {
      return { ...base, moveX: d.x > 0 ? -1 : 1, moveY: d.y < 236 ? 0.3 : -0.2 };
    }
    const shaftX = getShaftCenterX(Math.max(1, d.y - 4), dive.layoutSeed);
    const dxShaft = shaftX - d.x;
    const steerX = Math.max(-1, Math.min(1, dxShaft * 0.45));
    const atSurface = d.y <= TUNING.world.surfaceExtractDepthMeters;
    return {
      ...base,
      moveX: atSurface ? 0 : steerX,
      moveY: atSurface ? -0.7 : Math.abs(dxShaft) > 6 ? -0.35 : -1,
      dashHeld: !atSurface && o2Ratio > 0.2 && tickIdx % 45 < 12,
      interactHeld: atSurface,
    };
  }

  if (archetype === "Speedrunner") {
    if (dive.catchesCount >= 4 || o2Ratio < 0.44 || tickIdx > 900) {
      stateBag.returning = true;
    }
    if (threateningPred) {
      const dx = d.x - threateningPred.x;
      const dy = d.y - threateningPred.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      return { ...base, moveX: -dy / len, moveY: dx / len, dashHeld: true };
    }
    const prey = findNearestCreature(
      dive,
      (c) =>
        c.aiState === "patrol" &&
        c.behavior !== "boss" &&
        !getSpeciesById(c.speciesId)?.isApexPredator &&
        c.hp <= 30,
      9.0,
    );
    if (prey && dive.activeSlot === "harpoon" && dive.harpoon.phase === "ready") {
      const dx = prey.x - d.x;
      const dy = prey.y - d.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      return {
        ...base,
        moveX: dx / len,
        moveY: dy / len,
        aimX: dx / len,
        aimY: dy / len,
        primaryPressed: len < 7.5 && tickIdx % 6 === 0,
      };
    }
    const shaftX = getShaftCenterX(d.y + 4, dive.layoutSeed);
    const dx = Math.max(-1, Math.min(1, (shaftX - d.x) * 0.25));
    return {
      ...base,
      moveX: dx,
      moveY: d.y < 36 ? 0.95 : -0.35,
      dashHeld: tickIdx % 42 < 10 && o2Ratio > 0.5,
    };
  }

  if (archetype === "Wall-Hugger/Seam Hunter") {
    if (o2Ratio < 0.38 || tickIdx > 1050) {
      stateBag.returning = true;
    }
    if (tickIdx % 180 === 0) stateBag.wallSide = stateBag.wallSide === 1 ? -1 : 1;
    const nearPickup = dive.pickups.find((p) => !p.collected && Math.hypot(p.x - d.x, p.y - d.y) < 9);
    if (nearPickup) {
      const dx = nearPickup.x - d.x;
      const dy = nearPickup.y - d.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      return { ...base, moveX: dx / len, moveY: dy / len };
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
      fire = tickIdx % 18 === 0;
    }
    return {
      ...base,
      moveX: stateBag.wallSide * 0.92,
      moveY: d.y < targetDepth ? 0.6 : -0.45,
      aimX,
      aimY,
      primaryPressed: fire,
      droneExtractPressed: d.overweightTier >= 1 && dive.droneExtractionsRemaining > 0 && tickIdx % 25 === 0,
    };
  }

  if (archetype === "Chaos Monkey") {
    if (o2Ratio < 0.25 && rng.nextFloat() < 0.08) {
      stateBag.returning = true;
    }
    const angle = rng.nextRange(-Math.PI, Math.PI);
    return {
      ...base,
      moveX: rng.nextRange(-1, 1),
      moveY: d.y > d.safeDepthMeters + 5 ? -0.9 : rng.nextRange(-0.85, 0.95),
      aimX: Math.cos(angle),
      aimY: Math.sin(angle),
      aimActive: rng.nextFloat() < 0.2,
      dashHeld: rng.nextFloat() < 0.3,
      primaryHeld: rng.nextFloat() < 0.25,
      primaryPressed: rng.nextFloat() < 0.22,
      secondaryPressed: rng.nextFloat() < 0.14,
      interactPressed: rng.nextFloat() < 0.15,
      interactHeld: rng.nextFloat() < 0.12,
      reloadPressed: rng.nextFloat() < 0.05,
      weaponSwapPressed: rng.nextFloat() < 0.09,
      droneExtractPressed: rng.nextFloat() < 0.06,
      discardHeld: rng.nextFloat() < 0.04,
      cancelPressed: rng.nextFloat() < 0.04,
    };
  }

  if (archetype === "Economy Hoarder") {
    if (o2Ratio < 0.36 || tickIdx > 1150 || (d.weightKg >= d.overweightLimitKg * 1.15 && dive.droneExtractionsRemaining === 0)) {
      stateBag.returning = true;
    }
    if (threateningPred) {
      const dx = d.x - threateningPred.x;
      const dy = d.y - threateningPred.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      return { ...base, moveX: -dy / len, moveY: dx / len, dashHeld: true };
    }
    // Use Salvage Drone when near sleeping apex or overweight
    const sleepingApex = findNearestCreature(
      dive,
      (c) => (c.aiState === "sleeping" || c.aiState === "carvable") && Boolean(getSpeciesById(c.speciesId)?.isApexPredator),
      TUNING.world.droneExtractRadius,
    );
    if ((sleepingApex || d.overweightTier >= 1) && dive.droneExtractionsRemaining > 0) {
      return { ...base, droneExtractPressed: true };
    }
    // Collect any nearby sleeping/netted creature for 3★
    const subdued = findNearestCreature(
      dive,
      (c) => (c.aiState === "sleeping" || c.aiState === "netted") && !getSpeciesById(c.speciesId)?.isApexPredator,
      10,
    );
    if (subdued) {
      const dx = subdued.x - d.x;
      const dy = subdued.y - d.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      return {
        ...base,
        moveX: dx / len,
        moveY: dy / len,
        interactPressed: len <= TUNING.world.pickupCollectRadius + subdued.radius,
      };
    }
    // Prefer firearm (Tranq / Net Gun) while ammo remains for 3★ captures, else harpoon for 2★
    const hasAmmo =
      dive.primaryFirearm !== null &&
      (dive.primaryFirearm.ammoInMag > 0 || dive.primaryFirearm.reserveAmmo > 0);
    const wantSlot = hasAmmo ? "firearm" : "harpoon";
    if (dive.activeSlot !== wantSlot) {
      return { ...base, weaponSwapPressed: true };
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
      return {
        ...base,
        moveX: len > 4.2 ? dx / len : 0,
        moveY: len > 4.2 ? dy / len : 0,
        aimX: dx / len,
        aimY: dy / len,
        primaryPressed: len <= 8.5 && tickIdx % 8 === 0,
      };
    }
    const shaftX = getShaftCenterX(d.y + 4, dive.layoutSeed);
    return {
      ...base,
      moveX: Math.max(-1, Math.min(1, (shaftX - d.x) * 0.25)),
      moveY: d.y < 62 ? 0.85 : -0.3,
    };
  }

  if (archetype === "Casual/Bad Player") {
    // Realistic Lv.1 Shallows player: wanders 5m..44m, refills O2 clams, reacts imperfectly to shark
    if (o2Ratio < 0.36 || dive.catchesCount >= 5 || tickIdx > 1050) {
      stateBag.returning = true;
    }
    if (o2Ratio < 0.65) {
      const clam = dive.oxygenNodes.find(
        (n) => n.cooldownTicks === 0 && n.y <= 46 && Math.hypot(n.x - d.x, n.y - d.y) < 11,
      );
      if (clam) {
        const dx = clam.x - d.x;
        const dy = clam.y - d.y;
        const len = Math.max(0.1, Math.hypot(dx, dy));
        return { ...base, moveX: dx / len, moveY: dy / len };
      }
    }
    if (threateningPred) {
      // Sloppy reaction: only dodges after ~15 ticks of telegraph (fair >=0.45s lock still saves them!)
      stateBag.casualReactCooldown += 1;
      if (stateBag.casualReactCooldown >= 14) {
        const dx = d.x - threateningPred.x;
        const dy = d.y - threateningPred.y;
        const len = Math.max(0.1, Math.hypot(dx, dy));
        return { ...base, moveX: -dy / len, moveY: dx / len - 0.3, dashHeld: true };
      }
    } else {
      stateBag.casualReactCooldown = 0;
    }
    const nearbyFish = findNearestCreature(
      dive,
      (c) => c.aiState === "patrol" && c.behavior !== "boss" && c.y <= 45,
      10,
    );
    if (nearbyFish) {
      const dx = nearbyFish.x - d.x;
      const dy = nearbyFish.y - d.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      // Occasionally swaps to firearm or slashes knife sloppily
      const swap = tickIdx % 110 === 45;
      const slash = len < 2.6 && tickIdx % 25 === 0;
      return {
        ...base,
        moveX: len > 3.5 ? dx / len : 0,
        moveY: len > 3.5 ? dy / len : 0,
        aimX: dx / len,
        aimY: dy / len,
        weaponSwapPressed: swap,
        secondaryPressed: slash,
        primaryPressed: !swap && !slash && len < 7.8 && tickIdx % 14 === 0,
      };
    }
    const roamX = Math.sin(tickIdx * 0.025 + dive.layoutSeed % 17) * 0.7;
    const targetDepth = dive.layoutSeed % 2 === 0 ? 40 : 32;
    const roamY = d.y < targetDepth ? 0.75 : -0.4;
    return { ...base, moveX: roamX, moveY: roamY };
  }

  // Boss Cheeser
  const boss = dive.creatures.find((c) => c.speciesId === stateBag.bossId);
  if (!boss || boss.aiState === "dead" || boss.aiState === "carvable" || o2Ratio < 0.25 || tickIdx > 1100) {
    if (boss && boss.aiState === "carvable" && dive.droneExtractionsRemaining > 0) {
      const dx = boss.x - d.x;
      const dy = boss.y - d.y;
      const len = Math.max(0.1, Math.hypot(dx, dy));
      if (len <= TUNING.world.droneExtractRadius + boss.radius) {
        return { ...base, droneExtractPressed: true };
      }
      return { ...base, moveX: dx / len, moveY: dy / len };
    }
    stateBag.returning = true;
  }
  if (boss) {
    // Mantis pulley cheese
    if (stateBag.bossId === "boss_mantis_shrimp" && boss.sleepMaxGauge <= MANTIS_PULLEY.baseSleepMax) {
      const pdx = MANTIS_PULLEY.x - d.x;
      const pdy = MANTIS_PULLEY.y - d.y;
      const plen = Math.max(0.1, Math.hypot(pdx, pdy));
      if (plen <= MANTIS_PULLEY.interactRadius) {
        return { ...base, interactPressed: true };
      }
      if (dive.activeSlot === "firearm" && plen < 11) {
        return { ...base, aimX: pdx / plen, aimY: pdy / plen, primaryPressed: tickIdx % 10 === 0 };
      }
    }
    // Wolf Eel anchor grip during suction
    if (stateBag.bossId === "boss_wolf_eel" && boss.aiState === "charge") {
      const anchor = WOLF_EEL_ANCHORS[0]!;
      const adx = anchor.x - d.x;
      const ady = anchor.y - d.y;
      const alen = Math.max(0.1, Math.hypot(adx, ady));
      if (alen <= 2.6) {
        return { ...base, interactHeld: true };
      }
      return { ...base, moveX: adx / alen, moveY: ady / alen, dashHeld: true };
    }
    const wantSlot =
      dive.primaryFirearm && (dive.primaryFirearm.ammoInMag > 0 || dive.primaryFirearm.reserveAmmo > 0)
        ? "firearm"
        : "harpoon";
    if (dive.activeSlot !== wantSlot) {
      return { ...base, weaponSwapPressed: true };
    }
    const dx = boss.x - d.x;
    const dy = boss.y - d.y;
    const len = Math.max(0.1, Math.hypot(dx, dy));
    // Strafe around boss at 7.5m range, dash during telegraph/charge
    const radial = len < 6.5 ? -0.6 : len > 9.5 ? 0.6 : 0;
    const tangent = tickIdx % 120 < 60 ? 0.8 : -0.8;
    const mx = (dx / len) * radial + (-dy / len) * tangent;
    const my = (dy / len) * radial + (dx / len) * tangent;
    return {
      ...base,
      moveX: mx,
      moveY: my,
      dashHeld: boss.aiState === "telegraph" || boss.aiState === "charge",
      aimX: dx / len,
      aimY: dy / len,
      primaryPressed: tickIdx % 12 === 0,
    };
  }
  return base;
}

function runSingleSimulation(archetype: ArchetypeName, seed: number, runIdx: number): RunOutcome {
  let state = setupArchetypeState(archetype, seed, runIdx);
  const rng = new DeterministicRng((seed ^ 0x9e3779b1) >>> 0);
  const maxTicks = archetype === "Boss Cheeser" ? 520 : 480;

  let star1 = 0;
  let star2 = 0;
  let star3 = 0;
  let nanViolations = 0;
  let oobViolations = 0;
  let stuckTicks = 0;
  let softlock = false;
  let droneExtractions = 0;
  let ticksExecuted = 0;

  const stateBag = {
    returning: false,
    wallSide: (runIdx % 2 === 0 ? 1 : -1) as -1 | 1,
    casualReactCooldown: 0,
    bossId: BOSS_IDS[runIdx % BOSS_IDS.length]!,
  };

  let lastX = state.dive!.diver.x;
  let lastY = state.dive!.diver.y;

  for (let t = 0; t < maxTicks; t++) {
    if (state.phase !== "dive" || !state.dive) break;
    const dive = state.dive;
    const input = buildPersonaInput(archetype, dive, t, rng, stateBag);
    const events: SimEvent[] = [];
    const nextBase = stepDive(state, dive, input, state.tick + 1, events);
    state = { ...nextBase, stateHash: "00000000" };
    ticksExecuted += 1;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      if (ev.type === "creature_captured") {
        if (ev.starRank === 1) star1 += 1;
        else if (ev.starRank === 2) star2 += 1;
        else star3 += 1;
      } else if (ev.type === "drone_extracted") {
        droneExtractions += 1;
      }
    }

    if (state.phase === "dive" && state.dive) {
      const chk = isFiniteDive(state.dive);
      if (chk.nan) nanViolations += 1;
      if (chk.oob) oobViolations += 1;

      const moved = Math.hypot(state.dive.diver.x - lastX, state.dive.diver.y - lastY);
      const tryingToMove = Math.hypot(input.moveX, input.moveY) > 0.35 && state.dive.harpoon.phase === "ready" && !input.interactHeld;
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
  const maxDepthMeters = summary
    ? summary.maxDepthMeters
    : state.dive?.maxDepthReachedMeters ?? 0;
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
    droneExtractions,
    ticksExecuted,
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

function main(): void {
  const t0 = performance.now();
  const outcomes: RunOutcome[] = [];
  let totalTicks = 0;

  for (let aIdx = 0; aIdx < ARCHETYPES.length; aIdx++) {
    const archetype = ARCHETYPES[aIdx]!;
    for (let r = 0; r < RUNS_PER_ARCHETYPE; r++) {
      const seed = ((0x4b524e4b + aIdx * 100_003 + r * 7919) >>> 0) || 1;
      const out = runSingleSimulation(archetype, seed, r);
      outcomes.push(out);
      totalTicks += out.ticksExecuted;
    }
  }

  const determinismOk = verifyTwinReplayDeterminism();
  const elapsedMs = Math.round(performance.now() - t0);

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

  const scorecard = {
    totalRuns,
    totalTicks,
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
      softlocks: totalSoftlocks,
      nanErrors: totalNan,
      oobErrors: totalOob,
      lv1ShallowsMortalityPct: lv1MortalityPct,
    },
    archetypes: perArchetype,
  };

  console.log("### Playtest Swarm Scorecard (180 Headless Seeded Runs)");
  console.log("");
  console.log("| Archetype | Runs | Survival | Blackout | Avg Depth | Avg Haul | 1★/2★/3★ Split | Catches | Softlocks | NaN/OOB |");
  console.log("| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |");
  for (const row of perArchetype) {
    console.log(
      `| ${row.archetype} | ${row.runs} | ${row.survivalRatePct.toFixed(1)}% | ${row.blackoutRatePct.toFixed(1)}% | ${row.avgDepthM.toFixed(1)}m | ${row.avgHaulKg.toFixed(2)} kg | ${row.star1Pct.toFixed(0)}%/${row.star2Pct.toFixed(0)}%/${row.star3Pct.toFixed(0)}% | ${row.totalCatches} | ${row.softlocks} | ${row.nanErrors}/${row.oobErrors} |`,
    );
  }
  console.log("");
  console.log(
    `**Overall:** ${totalRuns} runs (${totalTicks} ticks) in **${elapsedMs}ms** · Survival ${scorecard.overall.survivalRatePct}% · Blackout ${scorecard.overall.blackoutRatePct}% · Lv.1 Shallows Mortality ${lv1MortalityPct}% · 1★/2★/3★ ${scorecard.overall.starSplitPct.star1}%/${scorecard.overall.starSplitPct.star2}%/${scorecard.overall.starSplitPct.star3}% · Softlocks ${totalSoftlocks} · NaN ${totalNan} · OOB ${totalOob} · Determinism ${determinismOk ? "PASS" : "FAIL"}`,
  );
  console.log("");
  console.log("```json");
  console.log(JSON.stringify(scorecard));
  console.log("```");

  if (!determinismOk || totalSoftlocks > 0 || totalNan > 0 || totalOob > 0) {
    process.exitCode = 1;
  }
}

main();
