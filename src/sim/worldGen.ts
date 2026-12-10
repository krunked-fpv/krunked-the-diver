/**
 * Deterministic Blue Hole Shallows (0m–50m) layout generator, terrain shelves,
 * kelp anchor metadata (derived purely from layoutSeed), and BFS reachability verifier.
 */
import type {
  DiveCreature,
  DiveCurrentZone,
  DiveEscapePod,
  DiveOxygenNode,
  DivePickup,
  DiveState,
  MetaState,
} from "../contracts/index.js";
import {
  SHALLOWS_SPECIES,
  STARTER_FIREARM_ID,
  TUNING,
  deriveDiveStats,
  getFirearmById,
} from "../data/index.js";
import { DeterministicRng, clamp, quantize } from "./prng.js";

export interface ReefObstacle {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly hasKelp: boolean;
}

/**
 * Derive static rock shelves purely from layoutSeed so DiveState remains strictly
 * compliant with the frozen Wave 0 schema while guaranteeing reproducible geometry.
 * A central vertical shaft (|x| <= 5.5m) is always kept generously navigable.
 */
export function getShallowsObstacles(layoutSeed: number): readonly ReefObstacle[] {
  const rng = new DeterministicRng((layoutSeed ^ 0x5a17beef) >>> 0);
  const halfW = TUNING.world.halfWidthUnits;
  const maxD = TUNING.world.maxDepthMeters;
  const obstacles: ReefObstacle[] = [];
  let nextId = 1;

  // Curated tiered reef shelves flanking the sunlit central shaft
  const shelfRows: ReadonlyArray<readonly [number, number, number]> = [
    [10, 9.5, 3.2],
    [19, 11.0, 3.6],
    [28, 10.5, 3.8],
    [37, 11.5, 3.6],
    [45, 9.0, 3.0],
  ];

  for (let rowIdx = 0; rowIdx < shelfRows.length; rowIdx++) {
    const [baseDepth, baseWidth, baseHeight] = shelfRows[rowIdx]!;
    const jitterLeftY = quantize(rng.nextRange(-1.4, 1.4));
    const jitterRightY = quantize(rng.nextRange(-1.4, 1.4));
    const jitterLeftW = quantize(baseWidth + rng.nextRange(-1.8, 2.2));
    const jitterRightW = quantize(baseWidth + rng.nextRange(-1.8, 2.2));
    const shelfGap = rng.nextRange(1.2, 4.6);

    // Left wall shelf protruding inward from west cliff
    obstacles.push({
      id: nextId++,
      x: -halfW,
      y: clamp(quantize(baseDepth + jitterLeftY), 5.5, maxD - baseHeight - 2.5),
      width: clamp(jitterLeftW, 6.5, 14.5),
      height: baseHeight,
      hasKelp: rowIdx % 2 === 0,
    });

    // Right wall shelf protruding inward from east cliff
    const rw = clamp(jitterRightW, 6.5, 14.5);
    obstacles.push({
      id: nextId++,
      x: quantize(halfW - rw),
      y: clamp(quantize(baseDepth + jitterRightY), 5.5, maxD - baseHeight - 2.5),
      width: rw,
      height: baseHeight,
      hasKelp: rowIdx % 2 === 1,
    });

    // Mid-basin floating coral outcroppings strictly offset from the open central lane
    if (rowIdx === 1 || rowIdx === 3) {
      const side: -1 | 1 = (rowIdx === 1 ? 1 : -1) * rng.nextSign() as -1 | 1;
      const w = quantize(rng.nextRange(4.8, 6.4));
      const h = 2.6;
      const cx = side * (8.8 + shelfGap);
      obstacles.push({
        id: nextId++,
        x: clamp(quantize(cx - w * 0.5), -halfW + 15.5, halfW - 15.5 - w),
        y: quantize(baseDepth + rng.nextRange(-0.9, 1.1)),
        width: w,
        height: h,
        hasKelp: true,
      });
    }
  }

  return obstacles;
}

export function pointHitsObstacle(
  x: number,
  y: number,
  padding: number,
  obstacles: readonly ReefObstacle[],
): boolean {
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i]!;
    if (
      x + padding > o.x &&
      x - padding < o.x + o.width &&
      y + padding > o.y &&
      y - padding < o.y + o.height
    ) {
      return true;
    }
  }
  return false;
}

export function findClearPoint(
  rng: DeterministicRng,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  padding: number,
  obstacles: readonly ReefObstacle[],
  fallbackX: number,
  fallbackY: number,
): { x: number; y: number } {
  for (let attempt = 0; attempt < 40; attempt++) {
    const x = quantize(rng.nextRange(minX, maxX));
    const y = quantize(rng.nextRange(minY, maxY));
    if (!pointHitsObstacle(x, y, padding, obstacles)) {
      return { x, y };
    }
  }
  return { x: quantize(fallbackX), y: quantize(fallbackY) };
}

export function createDiveState(meta: MetaState, layoutSeed: number, _day: number): DiveState {
  const normalizedSeed = layoutSeed >>> 0 || 0x4b524e4b;
  const rng = new DeterministicRng(normalizedSeed);
  const stats = deriveDiveStats(meta.gear);
  const halfW = TUNING.world.halfWidthUnits;
  const maxD = TUNING.world.maxDepthMeters;
  const obstacles = getShallowsObstacles(normalizedSeed);

  let nextEntityId = 1;
  const creatures: DiveCreature[] = [];

  for (const spec of SHALLOWS_SPECIES) {
    let remaining = spec.spawnCount;
    while (remaining > 0) {
      const groupCount = Math.min(remaining, spec.schoolSize);
      const anchorMinX = spec.isApexPredator ? -10 : -halfW + 4.5;
      const anchorMaxX = spec.isApexPredator ? 10 : halfW - 4.5;
      const anchor = findClearPoint(
        rng,
        anchorMinX,
        anchorMaxX,
        spec.minDepthMeters,
        spec.maxDepthMeters,
        spec.radius + 1.0,
        obstacles,
        0,
        (spec.minDepthMeters + spec.maxDepthMeters) * 0.5,
      );
      const facing = rng.nextSign();

      for (let i = 0; i < groupCount; i++) {
        const offsetX = groupCount === 1 ? 0 : rng.nextRange(-2.6, 2.6);
        const offsetY = groupCount === 1 ? 0 : rng.nextRange(-1.3, 1.3);
        const rawX = clamp(quantize(anchor.x + offsetX), -halfW + spec.radius + 1, halfW - spec.radius - 1);
        const rawY = clamp(quantize(anchor.y + offsetY), 2.2, maxD - spec.radius - 1.2);
        const pos = pointHitsObstacle(rawX, rawY, spec.radius + 0.4, obstacles) ? anchor : { x: rawX, y: rawY };
        const weightVariance = rng.nextRange(0.88, 1.18);

        creatures.push({
          id: nextEntityId++,
          speciesId: spec.id,
          x: pos.x,
          y: pos.y,
          vx: quantize(facing * spec.patrolSpeed * 0.6),
          vy: 0,
          facing,
          radius: spec.radius,
          hp: spec.maxHp,
          maxHp: spec.maxHp,
          behavior: spec.behavior,
          aiState: "patrol",
          stateTicks: rng.nextInt(0, 120),
          aggroTargetActive: false,
          sleepGauge: 0,
          sleepMaxGauge: spec.sleepMaxGauge,
          stunTicks: 0,
          shockTicks: 0,
          carvesRemaining: spec.carvableCount,
          potentialStar: 3,
          patrolOriginX: pos.x,
          patrolOriginY: pos.y,
          weightKg: quantize(spec.weightKg * weightVariance),
        });
      }
      remaining -= groupCount;
    }
  }

  // Oxygen refill clams spaced reliably from upper to deep Shallows
  const clamBands: ReadonlyArray<readonly [number, number, number]> = [
    [-16, -6, 13],
    [6, 17, 23],
    [-17, -6, 34],
    [5, 16, 45],
  ];
  const oxygenNodes: DiveOxygenNode[] = clamBands.map(([minX, maxX, depthY], idx) => {
    const pos = findClearPoint(rng, minX, maxX, depthY - 1.6, depthY + 1.6, 1.4, obstacles, idx % 2 === 0 ? -3.5 : 3.5, depthY);
    return {
      id: nextEntityId++,
      kind: "clam",
      x: pos.x,
      y: pos.y,
      refillAmount: idx >= 2 ? 60 : 48,
      cooldownTicks: 0,
    };
  });

  // Escape pod anchored near the lower Shallows extraction point
  const podSide = rng.nextSign();
  const podPos = findClearPoint(
    rng,
    podSide > 0 ? 7 : -15,
    podSide > 0 ? 15 : -7,
    37,
    41,
    1.8,
    obstacles,
    podSide * 3.5,
    39,
  );
  const escapePods: DiveEscapePod[] = [
    {
      id: nextEntityId++,
      x: podPos.x,
      y: podPos.y,
      activated: false,
      holdProgressSec: 0,
    },
  ];

  // Pickups: ammo crate, salvage/weapon crate, spare O2 canister, shock harpoon tip, gold caches
  const ammoPos = findClearPoint(rng, -13, 13, 15, 20, 1.2, obstacles, -2.5, 17.5);
  const shockPos = findClearPoint(rng, -15, 15, 21, 26, 1.2, obstacles, 3.0, 23.5);
  const weaponPos = findClearPoint(rng, -14, 14, 27, 32, 1.3, obstacles, -2.0, 29.5);
  const o2TankPos = findClearPoint(rng, -18, 18, 30, 36, 1.2, obstacles, 2.5, 33.0);
  const goldShallowPos = findClearPoint(rng, -20, 20, 24, 34, 1.1, obstacles, -3.5, 29.0);
  const goldDeepPos = findClearPoint(rng, -14, 14, 44, 48.2, 1.1, obstacles, 0, 46.8);

  const pickups: DivePickup[] = [
    { id: nextEntityId++, kind: "ammo_box", itemId: "ammo_pack", amount: 10, x: ammoPos.x, y: ammoPos.y, collected: false },
    { id: nextEntityId++, kind: "harpoon_tip", itemId: "shock", amount: 1, x: shockPos.x, y: shockPos.y, collected: false },
    { id: nextEntityId++, kind: "weapon_crate", itemId: "coral_carbine", amount: 35, x: weaponPos.x, y: weaponPos.y, collected: false },
    { id: nextEntityId++, kind: "o2_tank", itemId: "o2_reserve", amount: 42, x: o2TankPos.x, y: o2TankPos.y, collected: false },
    { id: nextEntityId++, kind: "gold_cache", itemId: "sunken_coins", amount: 25, x: goldShallowPos.x, y: goldShallowPos.y, collected: false },
    { id: nextEntityId++, kind: "gold_cache", itemId: "reef_relic_coins", amount: 45, x: goldDeepPos.x, y: goldDeepPos.y, collected: false },
  ];

  // Subtle horizontal tide currents for underwater traversal texture
  const currentZones: DiveCurrentZone[] = [
    {
      id: nextEntityId++,
      x: -18,
      y: 14,
      width: 24,
      height: 3.4,
      forceX: quantize(rng.nextSign() * 3.1),
      forceY: 0,
    },
    {
      id: nextEntityId++,
      x: -6,
      y: 33,
      width: 26,
      height: 3.8,
      forceX: quantize(rng.nextSign() * 3.6),
      forceY: -0.35,
    },
  ];

  const firearmId = meta.gear.equippedFirearmId ?? STARTER_FIREARM_ID;
  const firearmDef = getFirearmById(firearmId);

  return {
    layoutSeed: normalizedSeed,
    isNightDive: false,
    elapsedTicks: 0,
    worldWidthUnits: TUNING.world.widthUnits,
    worldMaxDepthMeters: maxD,
    depthMeters: 1.5,
    maxDepthReachedMeters: 1.5,
    currentZone: "reef_shallows",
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
      invulnTicks: 25,
      surfaceHoldSec: 0,
      oxygen: stats.maxOxygen,
      maxOxygen: stats.maxOxygen,
      safeDepthMeters: stats.safeDepthMeters,
      pressureTier: "safe",
      pressureTickAccumSec: 0,
      warningLevel: "none",
      weightKg: 0,
      cargoCapacityKg: stats.cargoCapacityKg,
      overweightLimitKg: stats.overweightLimitKg,
      overweightTier: 0,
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
    primaryFirearm: {
      weaponId: firearmDef.id,
      tier: 1,
      ammoInMag: firearmDef.magCapacity,
      magCapacity: firearmDef.magCapacity,
      reserveAmmo: firearmDef.startReserveAmmo,
      cooldownTicks: 0,
      reloadTicks: 0,
    },
    reserveFirearm: null,
    bag: [],
    droneExtractionsRemaining: stats.droneCalls,
    creatures,
    projectiles: [],
    pickups,
    oxygenNodes,
    escapePods,
    currentZones,
    nextEntityId,
    catchesCount: 0,
    killsCount: 0,
    exitReason: "active",
  };
}

/**
 * Pure grid BFS verifying diver swim reachability from the surface spawn (0, 1.5)
 * down to the seabed (y >= 48m) and every oxygen node, pickup, and escape pod.
 */
export function verifyShallowsReachability(
  dive: DiveState,
): { ok: boolean; reason?: string; visitedCells: number } {
  const cellSize = 1.5;
  const halfW = TUNING.world.halfWidthUnits;
  const cols = Math.floor(TUNING.world.widthUnits / cellSize);
  const rows = Math.floor(TUNING.world.maxDepthMeters / cellSize);
  const obstacles = getShallowsObstacles(dive.layoutSeed);
  const pad = TUNING.diver.radius * 0.9;

  const toCol = (x: number) => clamp(Math.floor((x + halfW) / cellSize), 0, cols - 1);
  const toRow = (y: number) => clamp(Math.floor(y / cellSize), 0, rows - 1);
  const isBlocked = (c: number, r: number) => {
    const wx = -halfW + (c + 0.5) * cellSize;
    const wy = (r + 0.5) * cellSize;
    return pointHitsObstacle(wx, wy, pad, obstacles);
  };

  const visited = new Uint8Array(cols * rows);
  const queueCol: number[] = [];
  const queueRow: number[] = [];
  const sc = toCol(dive.diver.x);
  const sr = toRow(dive.diver.y);
  visited[sr * cols + sc] = 1;
  queueCol.push(sc);
  queueRow.push(sr);

  let head = 0;
  let reachedSeabed = false;
  while (head < queueCol.length) {
    const c = queueCol[head]!;
    const r = queueRow[head]!;
    head++;
    if ((r + 0.5) * cellSize >= 47.5) reachedSeabed = true;
    const neighbors: ReadonlyArray<readonly [number, number]> = [
      [c + 1, r],
      [c - 1, r],
      [c, r + 1],
      [c, r - 1],
    ];
    for (const [nc, nr] of neighbors) {
      if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
      const idx = nr * cols + nc;
      if (visited[idx] === 1 || isBlocked(nc, nr)) continue;
      visited[idx] = 1;
      queueCol.push(nc);
      queueRow.push(nr);
    }
  }

  const hasReachedNear = (wx: number, wy: number) => {
    const tc = toCol(wx);
    const tr = toRow(wy);
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const nc = tc + dc;
        const nr = tr + dr;
        if (nc >= 0 && nc < cols && nr >= 0 && nr < rows && visited[nr * cols + nc] === 1) {
          return true;
        }
      }
    }
    return false;
  };

  if (!reachedSeabed) {
    return { ok: false, reason: "Seabed (>=47.5m) unreachable from surface spawn", visitedCells: head };
  }
  for (const node of dive.oxygenNodes) {
    if (!hasReachedNear(node.x, node.y)) {
      return { ok: false, reason: `Oxygen node #${node.id} unreachable`, visitedCells: head };
    }
  }
  for (const pod of dive.escapePods) {
    if (!hasReachedNear(pod.x, pod.y)) {
      return { ok: false, reason: `Escape pod #${pod.id} unreachable`, visitedCells: head };
    }
  }
  for (const pickup of dive.pickups) {
    if (!hasReachedNear(pickup.x, pickup.y)) {
      return { ok: false, reason: `Pickup ${pickup.kind} #${pickup.id} unreachable`, visitedCells: head };
    }
  }
  return { ok: true, visitedCells: head };
}
