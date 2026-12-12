/**
 * Deterministic sculpted Blue Hole (0m–260m) layout generator covering all three
 * depth zones:
 *   - Shallows (0m–50m): sunlit coral sinkhole mouth, side cave pockets & limestone overhangs
 *   - Medium Depth (50m–130m): winding twilight limestone shafts, karst arches & grottos
 *   - Blue Hole Depths (130m–260m): abyssal basalt caverns, sea-floor ore nodes & 3 carved boss lairs
 *
 * All static rock geometry is derived purely from layoutSeed so DiveState remains
 * 100% compliant with the frozen Wave 0 contract while guaranteeing zero softlocks
 * and bidirectional swim lanes connecting surface, boss lairs, and escape pods.
 */
import type {
  DepthZoneId,
  DiveCreature,
  DiveCurrentZone,
  DiveEscapePod,
  DiveOxygenNode,
  DivePickup,
  DiveState,
  MetaState,
  WeatherKind,
} from "../contracts/index.js";
import {
  ALL_SPECIES,
  STARTER_FIREARM_ID,
  TUNING,
  deriveDiveStats,
  getDepthZoneIdForMeters,
  getFirearmById,
  getSpeciesById,
} from "../data/index.js";
import { BOSS_BY_ID, encodeBossMeta, isBossAvailableOnDay, type BossId } from "./boss.js";
import { DeterministicRng, clamp, quantize } from "./prng.js";

export type ObstacleKind = "wall" | "overhang" | "shelf" | "pillar" | "floor";

export interface ReefObstacle {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly hasKelp: boolean;
  readonly kind?: ObstacleKind;
  readonly zoneId?: DepthZoneId;
}

export interface CircleBody {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

export interface CavePocketSpec {
  readonly id: string;
  readonly side: -1 | 1;
  readonly minY: number;
  readonly maxY: number;
  readonly zoneId: DepthZoneId;
}

export type BiomeChunkKind =
  | "west_alcove_vault"
  | "east_grotto_arch"
  | "vertical_shortcut_shaft"
  | "thermal_vent_canyon"
  | "abyss_rift_shortcut"
  | "thermal_chimney_corridor"
  | "biolum_twin_arch"
  | "shadow_trench_pocket";

export interface ProceduralBiomeChunk {
  readonly bandIndex: number;
  readonly zoneId: DepthZoneId;
  readonly kind: BiomeChunkKind;
  readonly minY: number;
  readonly maxY: number;
  readonly side: -1 | 1;
  readonly shortcutX: number;
}

export interface ThermalVentHazard {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly plumeHeight: number;
  readonly cycleTicks: number;
  readonly activeTicks: number;
  readonly phaseOffset: number;
  readonly damage: number;
  readonly zoneId: DepthZoneId;
}

export interface DarknessPocketHazard {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly zoneId: DepthZoneId;
}

export interface BlueHoleHazards {
  readonly chunks: readonly ProceduralBiomeChunk[];
  readonly thermalVents: readonly ThermalVentHazard[];
  readonly darknessPockets: readonly DarknessPocketHazard[];
}

export const CAVE_POCKETS: readonly CavePocketSpec[] = Object.freeze([
  { id: "shallows_west_alcove", side: -1, minY: 21, maxY: 29, zoneId: "reef_shallows" },
  { id: "shallows_east_pod_cave", side: 1, minY: 37, maxY: 45, zoneId: "reef_shallows" },
  { id: "medium_west_grotto", side: -1, minY: 66, maxY: 78, zoneId: "twilight_kelp" },
  { id: "medium_east_kelp_pocket", side: 1, minY: 96, maxY: 108, zoneId: "twilight_kelp" },
  { id: "depths_east_angler_cave", side: 1, minY: 135, maxY: 145, zoneId: "abyssal_depths" },
  { id: "depths_west_ore_vault", side: -1, minY: 218, maxY: 229, zoneId: "abyssal_depths" },
]);

const MEDIUM_CHUNK_POOL: readonly BiomeChunkKind[] = Object.freeze([
  "west_alcove_vault",
  "east_grotto_arch",
  "vertical_shortcut_shaft",
  "thermal_vent_canyon",
]);

const DEPTHS_CHUNK_POOL: readonly BiomeChunkKind[] = Object.freeze([
  "abyss_rift_shortcut",
  "thermal_chimney_corridor",
  "biolum_twin_arch",
  "shadow_trench_pocket",
]);

const chunksCache = new Map<number, readonly ProceduralBiomeChunk[]>();
const hazardsCache = new Map<number, BlueHoleHazards>();

/** Deterministically selects modular Medium Depth & Depths cave chunks from layoutSeed. */
export function getProceduralBiomeChunks(layoutSeed: number): readonly ProceduralBiomeChunk[] {
  const normalizedSeed = layoutSeed >>> 0 || 0x4b524e4b;
  const cached = chunksCache.get(normalizedSeed);
  if (cached) return cached;

  const rng = new DeterministicRng((normalizedSeed ^ 0x2c91a4d7) >>> 0);
  const medPool = MEDIUM_CHUNK_POOL.slice();
  const pickUnique = (pool: BiomeChunkKind[]): BiomeChunkKind => {
    const idx = rng.nextInt(0, pool.length - 1);
    return pool.splice(idx, 1)[0]!;
  };
  const depPool = DEPTHS_CHUNK_POOL.slice();

  const med0 = pickUnique(medPool);
  const med1 = pickUnique(medPool);
  const dep0 = pickUnique(depPool);
  const dep1 = pickUnique(depPool);
  const dep2 = pickUnique(depPool);

  const mkSide = (kind: BiomeChunkKind): -1 | 1 => {
    if (kind === "west_alcove_vault") return -1;
    if (kind === "east_grotto_arch") return 1;
    return rng.nextSign();
  };

  const chunks: ProceduralBiomeChunk[] = [
    {
      bandIndex: 0,
      zoneId: "twilight_kelp",
      kind: med0,
      minY: 54,
      maxY: 90,
      side: mkSide(med0),
      shortcutX: quantize(rng.nextRange(-7.5, 7.5)),
    },
    {
      bandIndex: 1,
      zoneId: "twilight_kelp",
      kind: med1,
      minY: 90,
      maxY: 124,
      side: mkSide(med1),
      shortcutX: quantize(rng.nextRange(-7.5, 7.5)),
    },
    {
      bandIndex: 2,
      zoneId: "abyssal_depths",
      kind: dep0,
      minY: 133,
      maxY: 147,
      side: mkSide(dep0),
      shortcutX: quantize(rng.nextRange(-5.5, 8.5)),
    },
    {
      bandIndex: 3,
      zoneId: "abyssal_depths",
      kind: dep1,
      minY: 173,
      maxY: 187,
      side: mkSide(dep1),
      shortcutX: quantize(rng.nextRange(-8.5, 6.5)),
    },
    {
      bandIndex: 4,
      zoneId: "abyssal_depths",
      kind: dep2,
      minY: 214,
      maxY: 230,
      side: mkSide(dep2),
      shortcutX: quantize(rng.nextRange(-8.0, 8.0)),
    },
  ];

  const frozen = Object.freeze(chunks.map((c) => Object.freeze(c)));
  if (chunksCache.size >= OBSTACLE_CACHE_MAX) {
    const oldest = chunksCache.keys().next().value;
    if (oldest !== undefined) chunksCache.delete(oldest);
  }
  chunksCache.set(normalizedSeed, frozen);
  return frozen;
}

/** Deterministic hydrothermal vents and abyssal darkness pockets derived from layoutSeed. */
export function getBlueHoleHazards(layoutSeed: number): BlueHoleHazards {
  const normalizedSeed = layoutSeed >>> 0 || 0x4b524e4b;
  const cached = hazardsCache.get(normalizedSeed);
  if (cached) return cached;

  const chunks = getProceduralBiomeChunks(normalizedSeed);
  const obstacles = getBlueHoleObstacles(normalizedSeed);
  const rng = new DeterministicRng((normalizedSeed ^ 0x6f19c3b5) >>> 0);
  const thermalVents: ThermalVentHazard[] = [];
  const darknessPockets: DarknessPocketHazard[] = [];
  let nextHazardId = 1;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    const midY = (chunk.minY + chunk.maxY) * 0.5;
    const shaftX = getShaftCenterX(midY, normalizedSeed);

    if (chunk.kind === "thermal_vent_canyon" || chunk.kind === "thermal_chimney_corridor") {
      const ventY = quantize(chunk.maxY - 3.0);
      const preferredX = clamp(shaftX + chunk.side * 6.5, -20, 20);
      const pos = findClearPoint(
        rng,
        preferredX - 4.5,
        preferredX + 4.5,
        ventY - 2.0,
        ventY + 1.0,
        1.4,
        obstacles,
        shaftX,
        ventY,
      );
      thermalVents.push(
        Object.freeze({
          id: nextHazardId++,
          x: pos.x,
          y: pos.y,
          radius: 1.7,
          plumeHeight: chunk.zoneId === "abyssal_depths" ? 6.2 : 5.2,
          cycleTicks: 180,
          activeTicks: 55,
          phaseOffset: rng.nextInt(0, 179),
          damage: chunk.zoneId === "abyssal_depths" ? 15 : 11,
          zoneId: chunk.zoneId,
        }),
      );
    }

    if (chunk.kind === "shadow_trench_pocket" || (chunk.zoneId === "abyssal_depths" && chunk.bandIndex === 4)) {
      const pocketX = clamp(shaftX + chunk.side * 9.5, -22, 22);
      darknessPockets.push(
        Object.freeze({
          id: nextHazardId++,
          x: quantize(pocketX),
          y: quantize(midY),
          radius: 9.5,
          zoneId: chunk.zoneId,
        }),
      );
    }
  }

  // Guarantee at least one abyssal thermal vent on every seed for consistent environmental hazard identity
  if (thermalVents.length === 0) {
    const fallbackY = 223;
    const shaftX = getShaftCenterX(fallbackY, normalizedSeed);
    const pos = findClearPoint(rng, -12, 12, 219, 226, 1.4, obstacles, shaftX, fallbackY);
    thermalVents.push(
      Object.freeze({
        id: nextHazardId++,
        x: pos.x,
        y: pos.y,
        radius: 1.7,
        plumeHeight: 5.8,
        cycleTicks: 180,
        activeTicks: 55,
        phaseOffset: rng.nextInt(0, 179),
        damage: 14,
        zoneId: "abyssal_depths",
      }),
    );
  }

  const frozen: BlueHoleHazards = Object.freeze({
    chunks,
    thermalVents: Object.freeze(thermalVents),
    darknessPockets: Object.freeze(darknessPockets),
  });
  if (hazardsCache.size >= OBSTACLE_CACHE_MAX) {
    const oldest = hazardsCache.keys().next().value;
    if (oldest !== undefined) hazardsCache.delete(oldest);
  }
  hazardsCache.set(normalizedSeed, frozen);
  return frozen;
}

/** Pure deterministic check for whether a hydrothermal vent plume is currently erupting at elapsedTicks. */
export function isThermalVentErupting(vent: ThermalVentHazard, elapsedTicks: number): boolean {
  const phase = (elapsedTicks + vent.phaseOffset) % vent.cycleTicks;
  return phase >= vent.cycleTicks - vent.activeTicks;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(0.0001, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function getShaftPhases(layoutSeed: number): { readonly pA: number; readonly pB: number; readonly pC: number } {
  const s = (layoutSeed ^ 0x5a17beef) >>> 0;
  return {
    pA: ((s & 0xffff) / 0xffff) * Math.PI * 2,
    pB: (((s >>> 16) & 0xffff) / 0xffff) * Math.PI * 2,
    pC: (((Math.imul(s, 0x9e3779b1) >>> 0) & 0xffff) / 0xffff) * Math.PI * 2,
  };
}

/** Deterministic centerline X of the primary navigable vertical Blue Hole shaft at depthY. */
export function getShaftCenterX(depthY: number, layoutSeed: number): number {
  if (depthY <= 50) return 0;
  const { pA, pB } = getShaftPhases(layoutSeed);
  const blendIn = smoothstep(50, 62, depthY);
  const blendFloor = 1 - smoothstep(228, 240, depthY);
  const raw = Math.sin(depthY * 0.052 + pA) * 6.8 + Math.cos(depthY * 0.104 + pB) * 2.8;
  return quantize(clamp(raw * blendIn * blendFloor, -9.8, 9.8));
}

function computeCorridorSpan(
  cy: number,
  layoutSeed: number,
  halfW: number,
  jitterL: number,
  jitterR: number,
  chunks: readonly ProceduralBiomeChunk[],
): { leftOpenX: number; rightOpenX: number; kindL: ObstacleKind; kindR: ObstacleKind } {
  const { pC } = getShaftPhases(layoutSeed);
  const center = getShaftCenterX(cy, layoutSeed);
  const organicHalf = 9.4 + Math.sin(cy * 0.095 + pC) * 2.6;

  let leftOpenX = center - organicHalf + jitterL;
  let rightOpenX = center + organicHalf + jitterR;
  let kindL: ObstacleKind = "wall";
  let kindR: ObstacleKind = "wall";

  if (cy < 12) {
    // Sunlit flared sinkhole funnel below the dive trawler hull
    const flare = (1 - cy / 12) * 8.5;
    leftOpenX = Math.min(leftOpenX, -15.5 - flare);
    rightOpenX = Math.max(rightOpenX, 15.5 + flare);
  } else if (cy >= 16 && cy < 21) {
    // Upper limestone overhang framing the west Shallows cave pocket
    leftOpenX = Math.max(leftOpenX, -11.5);
    kindL = "overhang";
  } else if (cy >= 29 && cy < 33) {
    leftOpenX = Math.max(leftOpenX, -11.8);
    kindL = "shelf";
  } else if (cy >= 33 && cy < 37) {
    // Framing overhang lip above east Shallows escape pod alcove
    rightOpenX = Math.min(rightOpenX, 11.8);
    kindR = "overhang";
  } else if (cy >= 45 && cy < 51) {
    // Dramatic Shallows-to-Medium limestone arch transition (center remains wide open)
    leftOpenX = Math.max(leftOpenX, -9.6);
    rightOpenX = Math.min(rightOpenX, 9.6);
    kindL = "overhang";
    kindR = "overhang";
  } else if (cy >= 113 && cy < 125) {
    // Medium Depth escape sanctuary bay
    leftOpenX = Math.min(leftOpenX, -24.5);
    rightOpenX = Math.max(rightOpenX, 24.5);
  } else if (cy >= 126 && cy < 133) {
    // Abyssal threshold arch at 130m where diver headlamp automatically illuminates
    leftOpenX = Math.max(leftOpenX, center - 7.6);
    rightOpenX = Math.min(rightOpenX, center + 7.6);
    kindL = "overhang";
    kindR = "overhang";
  } else if ((cy >= 145 && cy < 149) || (cy >= 169 && cy < 173)) {
    // Framing overhangs above and below Giant Squid Grotto (east throat stays clear)
    leftOpenX = Math.max(leftOpenX, -5.5);
    rightOpenX = Math.max(rightOpenX, 14.0);
    kindL = cy < 149 ? "overhang" : "shelf";
  } else if (cy >= 149 && cy < 169) {
    // Boss Lair 1 — Giant Squid Ink Grotto (west cavern)
    leftOpenX = -28.8;
    rightOpenX = Math.max(rightOpenX, 12.0);
  } else if (cy >= 175 && cy < 187) {
    // Deep cavern sanctuary & escape pod chamber between Squid and Wolf Eel
    leftOpenX = -26.5;
    rightOpenX = 21.5;
  } else if ((cy >= 188 && cy < 192) || (cy >= 212 && cy < 216)) {
    // Framing overhangs above and below Wolf Eel Fang Den (west throat stays clear)
    leftOpenX = Math.min(leftOpenX, -14.0);
    rightOpenX = Math.min(rightOpenX, 5.5);
    kindR = cy < 192 ? "overhang" : "shelf";
  } else if (cy >= 192 && cy < 212) {
    // Boss Lair 2 — Wolf Eel Fang Den (east cavern)
    leftOpenX = Math.min(leftOpenX, -12.0);
    rightOpenX = 28.8;
  } else if (cy >= 230 && cy < 234) {
    // Grand lintel opening into the abyssal Mantis Shrimp amphitheater
    leftOpenX = -15.5;
    rightOpenX = 15.5;
    kindL = "overhang";
    kindR = "overhang";
  } else if (cy >= 234) {
    // Boss Lair 3 — Titan Mantis Basalt Amphitheater (sea floor 234m–260m)
    leftOpenX = -28.8;
    rightOpenX = 28.8;
  }

  // Apply seeded modular biome cave-chunk sculpting across Medium Depth & non-boss Depths bands
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    if (cy < chunk.minY || cy >= chunk.maxY) continue;
    const tBand = (cy - chunk.minY) / Math.max(1, chunk.maxY - chunk.minY);
    if (chunk.kind === "west_alcove_vault") {
      if (tBand >= 0.22 && tBand <= 0.78) {
        leftOpenX = Math.min(leftOpenX, -28.6);
      } else {
        leftOpenX = Math.max(leftOpenX, center - 7.8);
        kindL = tBand < 0.22 ? "overhang" : "shelf";
      }
    } else if (chunk.kind === "east_grotto_arch") {
      if (tBand >= 0.22 && tBand <= 0.78) {
        rightOpenX = Math.max(rightOpenX, 28.6);
      } else {
        rightOpenX = Math.min(rightOpenX, center + 7.8);
        kindR = tBand < 0.22 ? "overhang" : "shelf";
      }
    } else if (chunk.kind === "vertical_shortcut_shaft" || chunk.kind === "abyss_rift_shortcut") {
      // Straight express shortcut chute flanked by twin recessed side pockets
      leftOpenX = Math.min(leftOpenX, chunk.shortcutX - 8.6);
      rightOpenX = Math.max(rightOpenX, chunk.shortcutX + 8.6);
      if (tBand >= 0.32 && tBand <= 0.68) {
        if (chunk.side < 0) leftOpenX = Math.min(leftOpenX, -27.8);
        else rightOpenX = Math.max(rightOpenX, 27.8);
      }
    } else if (chunk.kind === "thermal_vent_canyon" || chunk.kind === "thermal_chimney_corridor") {
      // Opposing staggered ledges framing an active hydrothermal vent basin
      if (tBand < 0.42) {
        if (chunk.side < 0) {
          leftOpenX = Math.max(leftOpenX, center - 7.2);
          kindL = "overhang";
          rightOpenX = Math.max(rightOpenX, 23.5);
        } else {
          rightOpenX = Math.min(rightOpenX, center + 7.2);
          kindR = "overhang";
          leftOpenX = Math.min(leftOpenX, -23.5);
        }
      } else {
        leftOpenX = Math.min(leftOpenX, -23.5);
        rightOpenX = Math.max(rightOpenX, 23.5);
        if (tBand > 0.78) {
          if (chunk.side < 0) kindR = "shelf";
          else kindL = "shelf";
        }
      }
    } else if (chunk.kind === "biolum_twin_arch") {
      leftOpenX = Math.min(leftOpenX, -25.2);
      rightOpenX = Math.max(rightOpenX, 25.2);
    } else if (chunk.kind === "shadow_trench_pocket") {
      if (chunk.side < 0) {
        leftOpenX = Math.min(leftOpenX, -28.6);
        rightOpenX = Math.min(rightOpenX, center + 9.2);
        if (tBand < 0.25) kindL = "overhang";
      } else {
        rightOpenX = Math.max(rightOpenX, 28.6);
        leftOpenX = Math.max(leftOpenX, center - 9.2);
        if (tBand < 0.25) kindR = "overhang";
      }
    }
  }

  // Carve recessed Shallows side cave pockets (Medium & Depths pockets are now procedurally chunked)
  for (let i = 0; i < CAVE_POCKETS.length; i++) {
    const pocket = CAVE_POCKETS[i]!;
    if (pocket.zoneId !== "reef_shallows") continue;
    if (cy >= pocket.minY && cy < pocket.maxY) {
      if (pocket.side < 0) leftOpenX = Math.min(leftOpenX, -28.6);
      else rightOpenX = Math.max(rightOpenX, 28.6);
    }
  }

  // Guarantee upper Shallows central dive shaft (|x| <= 8.2m) is unconditionally wide open
  if (cy <= 51) {
    leftOpenX = Math.min(leftOpenX, -8.2);
    rightOpenX = Math.max(rightOpenX, 8.2);
  }

  // Guarantee minimum generous corridor width (>= 13.4m, >8x diver diameter) at every stratum
  const minWidth = 13.4;
  if (rightOpenX - leftOpenX < minWidth) {
    const mid = (leftOpenX + rightOpenX) * 0.5;
    leftOpenX = mid - minWidth * 0.5;
    rightOpenX = mid + minWidth * 0.5;
  }

  leftOpenX = clamp(quantize(leftOpenX), -halfW + 2.8, halfW - minWidth - 2.8);
  rightOpenX = clamp(quantize(rightOpenX), leftOpenX + minWidth, halfW - 2.8);
  return { leftOpenX, rightOpenX, kindL, kindR };
}

const OBSTACLE_CACHE_MAX = 32;
const OBSTACLE_BUCKET_SIZE = 4;
const OBSTACLE_BUCKET_PAD = 3.2;
const obstacleCache = new Map<number, readonly ReefObstacle[]>();
const obstacleBucketsByArray = new WeakMap<readonly ReefObstacle[], readonly (readonly ReefObstacle[])[]>();

function buildObstacleBuckets(obstacles: readonly ReefObstacle[], maxD: number): readonly (readonly ReefObstacle[])[] {
  const bucketCount = Math.ceil(maxD / OBSTACLE_BUCKET_SIZE) + 2;
  const buckets: ReefObstacle[][] = Array.from({ length: bucketCount }, () => []);
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i]!;
    const bMin = Math.max(0, Math.floor((o.y - OBSTACLE_BUCKET_PAD) / OBSTACLE_BUCKET_SIZE));
    const bMax = Math.min(bucketCount - 1, Math.floor((o.y + o.height + OBSTACLE_BUCKET_PAD) / OBSTACLE_BUCKET_SIZE));
    for (let b = bMin; b <= bMax; b++) {
      buckets[b]!.push(o);
    }
  }
  return Object.freeze(buckets.map((list) => Object.freeze(list)));
}

/**
 * Derive continuous contoured limestone/basalt strata walls, overhangs, recessed
 * side cave pockets, twin-lane karst arch pillars, and sea-floor terraces purely
 * from layoutSeed.
 */
export function getBlueHoleObstacles(layoutSeed: number): readonly ReefObstacle[] {
  const normalizedSeed = layoutSeed >>> 0 || 0x4b524e4b;
  const cached = obstacleCache.get(normalizedSeed);
  if (cached) return cached;
  const rng = new DeterministicRng((normalizedSeed ^ 0x5a17beef) >>> 0);
  const chunks = getProceduralBiomeChunks(normalizedSeed);
  const halfW = TUNING.world.halfWidthUnits;
  const maxD = TUNING.world.maxDepthMeters;
  const obstacles: ReefObstacle[] = [];
  let nextId = 1;

  const bandH = 4.0;
  let prevLeftW = 0;
  let prevRightW = 0;
  let prevLeftOpen = -halfW + 3.0;
  let prevRightOpen = halfW - 3.0;
  const minVerticalOverlap = 8.4;

  for (let y = 6; y < maxD; y += bandH) {
    const h = Math.min(bandH, maxD - y);
    const cy = y + h * 0.5;
    const zoneId = getDepthZoneIdForMeters(cy);
    const jitterL = rng.nextRange(-1.7, 1.7);
    const jitterR = rng.nextRange(-1.7, 1.7);
    const span = computeCorridorSpan(cy, normalizedSeed, halfW, jitterL, jitterR, chunks);

    // Guarantee consecutive horizontal strata overlap generously so vertical swim lanes never pinch
    if (span.leftOpenX > prevRightOpen - minVerticalOverlap) {
      span.leftOpenX = clamp(quantize(prevRightOpen - minVerticalOverlap), -halfW + 2.8, span.rightOpenX - 13.4);
    }
    if (span.rightOpenX < prevLeftOpen + minVerticalOverlap) {
      span.rightOpenX = clamp(quantize(prevLeftOpen + minVerticalOverlap), span.leftOpenX + 13.4, halfW - 2.8);
    }

    const leftW = quantize(span.leftOpenX - -halfW);
    const rightW = quantize(halfW - span.rightOpenX);
    const canGrowKelp = zoneId !== "abyssal_depths";

    if (leftW >= 1.2) {
      obstacles.push({
        id: nextId++,
        x: -halfW,
        y: quantize(y),
        width: leftW,
        height: quantize(h),
        hasKelp: canGrowKelp && leftW - prevLeftW >= 1.6,
        kind: span.kindL,
        zoneId,
      });
    }
    if (rightW >= 1.2) {
      obstacles.push({
        id: nextId++,
        x: span.rightOpenX,
        y: quantize(y),
        width: rightW,
        height: quantize(h),
        hasKelp: canGrowKelp && rightW - prevRightW >= 1.6,
        kind: span.kindR,
        zoneId,
      });
    }

    // Seeded twin-lane karst/basalt pillars inside broad modular chambers (never inside express shortcut chutes)
    let activeChunk: ProceduralBiomeChunk | null = null;
    for (let ci = 0; ci < chunks.length; ci++) {
      const ch = chunks[ci]!;
      if (cy >= ch.minY && cy < ch.maxY) {
        activeChunk = ch;
        break;
      }
    }
    const chunkMidY = activeChunk ? (activeChunk.minY + activeChunk.maxY) * 0.5 : -1;
    const chunkAllowsPillar =
      activeChunk !== null &&
      (activeChunk.kind === "west_alcove_vault" ||
        activeChunk.kind === "east_grotto_arch" ||
        activeChunk.kind === "biolum_twin_arch") &&
      Math.abs(cy - chunkMidY) <= 2.4;
    const isPillarDepth = chunkAllowsPillar || (cy >= 117 && cy < 122);
    if (isPillarDepth && span.rightOpenX - span.leftOpenX >= 22.0) {
      const pillarW = quantize(rng.nextRange(3.0, 3.8));
      const midX = quantize((span.leftOpenX + span.rightOpenX) * 0.5 + rng.nextRange(-2.4, 2.4));
      obstacles.push({
        id: nextId++,
        x: quantize(midX - pillarW * 0.5),
        y: quantize(y),
        width: pillarW,
        height: quantize(h),
        hasKelp: zoneId !== "abyssal_depths",
        kind: "pillar",
        zoneId,
      });
    }

    prevLeftW = leftW;
    prevRightW = rightW;
    prevLeftOpen = span.leftOpenX;
    prevRightOpen = span.rightOpenX;
  }

  // Basalt sea-floor terrace ledges flanking the abyssal amphitheater bottom
  const terraceL = quantize(rng.nextRange(6.2, 8.4));
  const terraceR = quantize(rng.nextRange(6.2, 8.4));
  obstacles.push(
    {
      id: nextId++,
      x: -halfW + 3.0,
      y: maxD - 3.6,
      width: terraceL,
      height: 3.6,
      hasKelp: false,
      kind: "floor",
      zoneId: "abyssal_depths",
    },
    {
      id: nextId++,
      x: quantize(halfW - 3.0 - terraceR),
      y: maxD - 3.6,
      width: terraceR,
      height: 3.6,
      hasKelp: false,
      kind: "floor",
      zoneId: "abyssal_depths",
    },
  );

  const frozen = Object.freeze(obstacles.map((o) => Object.freeze(o)));
  obstacleBucketsByArray.set(frozen, buildObstacleBuckets(frozen, maxD));
  if (obstacleCache.size >= OBSTACLE_CACHE_MAX) {
    const oldest = obstacleCache.keys().next().value;
    if (oldest !== undefined) obstacleCache.delete(oldest);
  }
  obstacleCache.set(normalizedSeed, frozen);
  return frozen;
}

/** Backwards-compatible alias retained for GameApp and Slice 2 callers. */
export function getShallowsObstacles(layoutSeed: number): readonly ReefObstacle[] {
  return getBlueHoleObstacles(layoutSeed);
}

export function pointHitsObstacle(
  x: number,
  y: number,
  padding: number,
  obstacles: readonly ReefObstacle[],
): boolean {
  let list = obstacles;
  if (padding <= OBSTACLE_BUCKET_PAD) {
    const buckets = obstacleBucketsByArray.get(obstacles);
    if (buckets) {
      const idx = Math.max(0, Math.min(buckets.length - 1, Math.floor(y / OBSTACLE_BUCKET_SIZE)));
      list = buckets[idx]!;
    }
  }
  for (let i = 0; i < list.length; i++) {
    const o = list[i]!;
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

export function getObstacleBuckets(
  obstacles: readonly ReefObstacle[],
): readonly (readonly ReefObstacle[])[] | undefined {
  return obstacleBucketsByArray.get(obstacles);
}

export function resolveCircleObstacles(
  body: CircleBody,
  obstacles: readonly ReefObstacle[],
  halfW: number,
  maxD: number,
  preloadedBuckets?: readonly (readonly ReefObstacle[])[],
): boolean {
  let hit = false;
  const r = body.radius;
  if (body.x - r < -halfW) {
    body.x = -halfW + r;
    if (body.vx < 0) body.vx = 0;
    hit = true;
  } else if (body.x + r > halfW) {
    body.x = halfW - r;
    if (body.vx > 0) body.vx = 0;
    hit = true;
  }
  if (body.y < 0.25) {
    body.y = 0.25;
    if (body.vy < 0) body.vy = 0;
    hit = true;
  } else if (body.y + r > maxD) {
    body.y = maxD - r;
    if (body.vy > 0) body.vy = 0;
    hit = true;
  }

  let list = obstacles;
  if (r <= OBSTACLE_BUCKET_PAD) {
    const buckets = preloadedBuckets ?? obstacleBucketsByArray.get(obstacles);
    if (buckets) {
      let idx = Math.floor(body.y / OBSTACLE_BUCKET_SIZE);
      if (idx < 0) idx = 0;
      else if (idx >= buckets.length) idx = buckets.length - 1;
      list = buckets[idx]!;
    }
  }
  const rSq = r * r;
  for (let i = 0; i < list.length; i++) {
    const o = list[i]!;
    const ox2 = o.x + o.width;
    const oy2 = o.y + o.height;
    if (body.x + r <= o.x || body.x - r >= ox2 || body.y + r <= o.y || body.y - r >= oy2) {
      continue;
    }
    const closestX = body.x < o.x ? o.x : body.x > ox2 ? ox2 : body.x;
    const closestY = body.y < o.y ? o.y : body.y > oy2 ? oy2 : body.y;
    const dx = body.x - closestX;
    const dy = body.y - closestY;
    const distSq = dx * dx + dy * dy;
    if (distSq < rSq) {
      hit = true;
      if (distSq > 0.000001) {
        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const ny = dy / dist;
        const push = r - dist;
        body.x += nx * push;
        body.y += ny * push;
        const vn = body.vx * nx + body.vy * ny;
        if (vn < 0) {
          body.vx -= vn * nx;
          body.vy -= vn * ny;
        }
      } else {
        const leftPen = Math.abs(body.x - o.x);
        const rightPen = Math.abs(ox2 - body.x);
        const topPen = Math.abs(body.y - o.y);
        const botPen = Math.abs(oy2 - body.y);
        const minPen = Math.min(leftPen, rightPen, topPen, botPen);
        if (minPen === topPen) body.y = o.y - r;
        else if (minPen === botPen) body.y = oy2 + r;
        else if (minPen === leftPen) body.x = o.x - r;
        else body.x = ox2 + r;
      }
    }
  }
  return hit;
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
  for (let attempt = 0; attempt < 48; attempt++) {
    const x = quantize(rng.nextRange(minX, maxX));
    const y = quantize(rng.nextRange(minY, maxY));
    if (!pointHitsObstacle(x, y, padding, obstacles)) {
      return { x, y };
    }
  }
  // Sweep horizontally outward from fallbackX in small steps if default point touches a pillar
  for (let offset = 0; offset <= 16; offset += 1.5) {
    for (const sign of [1, -1] as const) {
      const cx = clamp(quantize(fallbackX + sign * offset), -27.5, 27.5);
      const cy = quantize(fallbackY);
      if (!pointHitsObstacle(cx, cy, padding, obstacles)) {
        return { x: cx, y: cy };
      }
    }
  }
  return { x: quantize(fallbackX), y: quantize(fallbackY) };
}

export function createDiveState(
  meta: MetaState,
  layoutSeed: number,
  day: number,
  isNightDive = false,
  weather: WeatherKind = "sunny",
): DiveState {
  const normalizedSeed = layoutSeed >>> 0 || 0x4b524e4b;
  const rng = new DeterministicRng(normalizedSeed);
  const stats = deriveDiveStats(meta.gear);
  const halfW = TUNING.world.halfWidthUnits;
  const maxD = TUNING.world.maxDepthMeters;
  const obstacles = getBlueHoleObstacles(normalizedSeed);

  let nextEntityId = 1;
  const creatures: DiveCreature[] = [];

  const spawnSpeciesGroup = (
    spec: (typeof ALL_SPECIES)[number],
    count: number,
    minDepthOverride?: number,
    maxDepthOverride?: number,
  ): void => {
    const minDepth = minDepthOverride ?? spec.minDepthMeters;
    const maxDepth = maxDepthOverride ?? spec.maxDepthMeters;
    let remaining = count;
    while (remaining > 0) {
      const groupCount = Math.min(remaining, spec.schoolSize);
      const midY = (minDepth + maxDepth) * 0.5;
      const shaftX = getShaftCenterX(midY, normalizedSeed);
      const anchorMinX = spec.isApexPredator ? clamp(shaftX - 9, -halfW + 5, halfW - 5) : -halfW + 4.2;
      const anchorMaxX = spec.isApexPredator ? clamp(shaftX + 9, -halfW + 5, halfW - 5) : halfW - 4.2;
      const anchor = findClearPoint(
        rng,
        anchorMinX,
        anchorMaxX,
        minDepth,
        maxDepth,
        spec.radius + 0.9,
        obstacles,
        shaftX,
        midY,
      );
      const facing = rng.nextSign();

      for (let i = 0; i < groupCount; i++) {
        const offsetX = groupCount === 1 ? 0 : rng.nextRange(-2.6, 2.6);
        const offsetY = groupCount === 1 ? 0 : rng.nextRange(-1.5, 1.5);
        const rawX = clamp(quantize(anchor.x + offsetX), -halfW + spec.radius + 1, halfW - spec.radius - 1);
        const rawY = clamp(quantize(anchor.y + offsetY), 2.2, maxD - spec.radius - 1.4);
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
          poisonTicks: 0,
          burnTicks: 0,
          carvesRemaining: spec.carvableCount,
          potentialStar: 3,
          patrolOriginX: pos.x,
          patrolOriginY: pos.y,
          weightKg: quantize(spec.weightKg * weightVariance),
        });
      }
      remaining -= groupCount;
    }
  };

  for (const spec of ALL_SPECIES) {
    // Nocturnal reef species appear exclusively on Night Dives
    if (spec.isNocturnal && !isNightDive) continue;

    if (spec.isBoss) {
      if (!isBossAvailableOnDay(meta.gear, spec.id as BossId, day)) {
        continue;
      }
      const bossDef = BOSS_BY_ID.get(spec.id);
      const anchorX = bossDef?.lairAnchorX ?? 0;
      const anchorY = bossDef?.lairAnchorY ?? (spec.minDepthMeters + spec.maxDepthMeters) * 0.5;
      const pos = findClearPoint(
        rng,
        anchorX - 2.2,
        anchorX + 2.2,
        anchorY - 1.4,
        anchorY + 1.4,
        spec.radius + 0.8,
        obstacles,
        anchorX,
        anchorY,
      );
      const facing: 1 | -1 = anchorX < 0 ? 1 : -1;
      creatures.push({
        id: nextEntityId++,
        speciesId: spec.id,
        x: pos.x,
        y: pos.y,
        vx: 0,
        vy: 0,
        facing,
        radius: spec.radius,
        hp: spec.maxHp,
        maxHp: spec.maxHp,
        behavior: "boss",
        aiState: "patrol",
        stateTicks: 0,
        aggroTargetActive: false,
        sleepGauge: encodeBossMeta(1, 0),
        sleepMaxGauge: spec.sleepMaxGauge,
        stunTicks: 0,
        shockTicks: 0,
        poisonTicks: 0,
        burnTicks: 0,
        carvesRemaining: spec.carvableCount,
        potentialStar: 3,
        patrolOriginX: anchorX,
        patrolOriginY: anchorY,
        weightKg: spec.weightKg,
      });
      continue;
    }

    let spawnCount = spec.spawnCount;
    if (isNightDive) {
      // +50% rare encounter rate on Night Dives; trim daytime baitfish schools so nocturnal fauna shine
      if (spec.isRare) {
        spawnCount = Math.max(spec.spawnCount + 1, Math.ceil(spec.spawnCount * 1.5));
      } else if (spec.id === "cobalt_sardine" || spec.id === "coral_clown") {
        spawnCount = Math.max(2, spec.spawnCount - 2);
      }
    }
    spawnSpeciesGroup(spec, spawnCount);
  }

  // Weather-driven surface crossovers: storms pull open-water tuna & predators up into the Shallows
  if (weather === "heavy_rain") {
    const stormBluefin = getSpeciesById("bluefin_tuna");
    const stormBarracuda = getSpeciesById("great_barracuda");
    const stormSkipjack = getSpeciesById("skipjack_tuna");
    if (stormBluefin) spawnSpeciesGroup(stormBluefin, 1, 15, 38);
    if (stormBarracuda) spawnSpeciesGroup(stormBarracuda, 1, 19, 43);
    if (stormSkipjack) spawnSpeciesGroup(stormSkipjack, 1, 11, 32);
  } else if (weather === "rain") {
    const rainSkipjack = getSpeciesById("skipjack_tuna");
    if (rainSkipjack) spawnSpeciesGroup(rainSkipjack, 1, 12, 34);
  }

  // Oxygen refill clams, shell tanks, and abyssal bubble vents across all 3 depth zones
  const oxygenSpecs: ReadonlyArray<readonly [DiveOxygenNode["kind"], number, number, number, number]> = [
    // Shallows (0–50m)
    ["clam", -14, -5, 13, 48],
    ["clam", -25, -15, 25, 48],
    ["clam", -12, 12, 34, 60],
    ["clam", 5, 22, 43, 60],
    // Medium Depth (50–130m)
    ["clam", -14, 14, 60, 68],
    ["shell_tank", -26, -15, 72, 74],
    ["clam", -14, 14, 88, 72],
    ["shell_tank", 15, 26, 102, 78],
    ["bubble_vent", -18, 18, 119, 82],
    // Blue Hole Depths (130–260m), including staging vents near each boss lair
    ["bubble_vent", -12, 14, 138, 86],
    ["shell_tank", 4, 13, 157, 90],
    ["bubble_vent", -18, 14, 179, 95],
    ["shell_tank", -13, -4, 200, 95],
    ["bubble_vent", -24, -12, 223, 98],
    ["bubble_vent", -16, 16, 236, 105],
  ];
  const oxygenNodes: DiveOxygenNode[] = oxygenSpecs.map(([kind, minX, maxX, depthY, refillAmount]) => {
    const pos = findClearPoint(
      rng,
      minX,
      maxX,
      depthY - 1.5,
      depthY + 1.5,
      1.35,
      obstacles,
      getShaftCenterX(depthY, normalizedSeed),
      depthY,
    );
    return {
      id: nextEntityId++,
      kind,
      x: pos.x,
      y: pos.y,
      refillAmount,
      cooldownTicks: 0,
    };
  });

  // Three extraction escape pods: one anchored inside each major depth zone
  const podTargets: ReadonlyArray<readonly [number, number, number, number]> = [
    [13, 24, 39, 43],     // Shallows east side cave pocket
    [-22, -11, 117, 122], // Medium Depth sanctuary bay
    [-22, -10, 179, 184], // Blue Hole Depths central sanctuary (between Squid & Wolf Eel)
  ];
  const escapePods: DiveEscapePod[] = podTargets.map(([minX, maxX, minY, maxY]) => {
    const midY = (minY + maxY) * 0.5;
    const pos = findClearPoint(
      rng,
      minX,
      maxX,
      minY,
      maxY,
      1.8,
      obstacles,
      getShaftCenterX(midY, normalizedSeed),
      midY,
    );
    return {
      id: nextEntityId++,
      x: pos.x,
      y: pos.y,
      activated: false,
      holdProgressSec: 0,
    };
  });

  // Medium Depth & Depths seeded tactical gadget chests rolling UV Flash-Flare, Sonar Ping,
  // Portable O2 Booster, and Sea Scooter into the dive-only reserve utility slot
  const tacticalGadgetRollPool: ReadonlyArray<readonly [string, number]> = [
    ["uv_flare", 2],
    ["sonar_ping", 2],
    ["o2_booster", 2],
    [TUNING.scooter.itemId, TUNING.scooter.defaultFuelTicks],
  ];
  const rollGadget = (excludeId?: string): readonly [string, number] => {
    const candidates = excludeId
      ? tacticalGadgetRollPool.filter(([id]) => id !== excludeId)
      : tacticalGadgetRollPool;
    return candidates[rng.nextInt(0, candidates.length - 1)]!;
  };
  const medGadget1 = rollGadget(TUNING.scooter.itemId);
  const medGadget2 = rollGadget(medGadget1[0]);
  const depGadget1 = rollGadget();
  const depGadget2 = rollGadget(depGadget1[0]);
  const depGadget3 = rollGadget(depGadget2[0]);

  // Supplies, cave-pocket treasures, tactical gadget chests, culinary seaweeds & sea-floor ore/salvage nodes
  const pickupSpecs: Array<
    readonly [DivePickup["kind"], string, number, number, number, number, number]
  > = [
    // Shallows supplies, temporary scooter chest, culinary seaweeds & limestone ore
    ["ammo_box", "ammo_pack", 10, -11, 11, 15, 19],
    ["material", "sea_kelp", 12, -11, 9, 10, 15],
    ["weapon_crate", TUNING.scooter.itemId, TUNING.scooter.defaultFuelTicks, -9, 9, 20, 24],
    ["harpoon_tip", "shock", 1, -26, -15, 22, 27],
    ["material", "sea_kelp", 14, -8, 10, 25, 30],
    ["weapon_crate", "coral_carbine", 35, -10, 10, 27, 32],
    ["o2_tank", "o2_reserve", 42, -11, 11, 31, 36],
    ["gold_cache", "sunken_coins", 25, -25, -14, 24, 28],
    ["material", "brine_sea_salt", 18, -9, 9, 36, 42],
    ["material", "copper_ore", 28, 12, 24, 41, 44.5],
    ["gold_cache", "reef_relic_coins", 45, -7, 7, 45.5, 48.5],
    // Medium Depth side-cave ore veins, seasoning, salvage, elemental tips, tactical gadget chests & restocks
    ["material", "iron_ore", 42, -26, -16, 68, 76],
    ["material", "brine_sea_salt", 24, -10, 10, 62, 72],
    ["ammo_box", "ammo_pack", 14, -12, 12, 74, 82],
    ["harpoon_tip", "poison", 1, -24, -14, 70, 78],
    ["weapon_crate", medGadget1[0], medGadget1[1], -12, 12, 79, 87],
    ["harpoon_tip", "tranq", 1, 14, 24, 96, 104],
    ["material", "silver_ore", 56, 16, 26, 98, 106],
    ["weapon_crate", medGadget2[0], medGadget2[1], -14, 14, 106, 114],
    ["o2_tank", "o2_reserve", 65, -16, 16, 114, 122],
    ["material", "sunken_hull_salvage", 72, 12, 24, 115, 123],
    // Blue Hole Depths ore vaults, abyssal kombu, flame tip, tactical gadget chests, pre-boss restocks & sea-floor salvage
    ["material", "silver_ore", 64, 16, 26, 137, 143],
    ["material", "abyssal_kombu", 36, -9, 9, 136, 143],
    ["weapon_crate", depGadget1[0], depGadget1[1], -12, 12, 140, 146],
    ["harpoon_tip", "flame", 1, -12, 12, 144, 150],
    ["ammo_box", "ammo_pack", 18, 2, 12, 153, 163],
    ["weapon_crate", depGadget2[0], depGadget2[1], -14, 14, 173, 181],
    ["o2_tank", "o2_reserve", 80, -10, 16, 177, 185],
    ["ammo_box", "ammo_pack", 18, -12, -2, 196, 206],
    ["material", "abyssal_kombu", 44, -10, 10, 212, 218],
    ["weapon_crate", depGadget3[0], depGadget3[1], -14, 14, 218, 226],
    ["material", "amethyst_crystal", 95, -26, -16, 220, 227],
    ["material", "titanium_ore", 110, -21, -8, 252.5, 257.2],
    ["material", "abyssal_relic_salvage", 145, -6, 6, 253.0, 257.4],
    ["material", "amethyst_crystal", 120, 8, 21, 252.5, 257.2],
    ["gold_cache", "abyssal_coins", 130, -18, 18, 249, 255.5],
  ];

  // Fog banks expose sunken salvage and extra mineral/seasoning pockets across the sinkhole
  if (weather === "fog") {
    pickupSpecs.push(
      ["material", "copper_ore", 34, -8, 8, 24, 34],
      ["material", "brine_sea_salt", 24, -8, 8, 35, 44],
      ["gold_cache", "fog_drift_salvage", 58, -7, 7, 38, 46],
      ["material", "silver_ore", 68, -10, 10, 74, 92],
      ["material", "sunken_hull_salvage", 86, -10, 10, 114, 122],
    );
  }

  const pickups: DivePickup[] = pickupSpecs.map(([kind, itemId, amount, minX, maxX, minY, maxY]) => {
    const midY = (minY + maxY) * 0.5;
    const pos = findClearPoint(
      rng,
      minX,
      maxX,
      minY,
      maxY,
      1.15,
      obstacles,
      getShaftCenterX(midY, normalizedSeed),
      midY,
    );
    return {
      id: nextEntityId++,
      kind,
      itemId,
      amount,
      x: pos.x,
      y: pos.y,
      collected: false,
    };
  });

  // Underwater currents shaped by procedural modular chunks (always capped below overweight swim speed)
  const procChunks = getProceduralBiomeChunks(normalizedSeed);
  const currentSpecs: Array<readonly [number, number, number, number, number]> = [
    [14, 18, 3.4, 2.8, 0.2],
    [33, 20, 3.6, 3.1, -0.35],
    [64, 20, 4.0, 3.5, 0.2],
    [94, 22, 4.2, 3.7, -0.35],
    [118, 24, 4.0, 3.2, -0.95],
    [140, 20, 4.0, 3.8, 0.2],
    [179, 24, 4.4, 3.6, -0.95],
    [220, 20, 4.0, 3.9, -0.35],
  ];
  const currentZones: DiveCurrentZone[] = currentSpecs.map(([baseY, width, height, mag, defaultFy], idx) => {
    const chunk = procChunks.find((ch) => baseY >= ch.minY - 2 && baseY <= ch.maxY + 2) ?? null;
    const y = quantize(
      chunk && idx >= 2
        ? clamp(baseY + rng.nextRange(-3.5, 3.5), chunk.minY + 1, chunk.maxY - height - 1)
        : baseY,
    );
    const cx =
      chunk && (chunk.kind === "vertical_shortcut_shaft" || chunk.kind === "abyss_rift_shortcut")
        ? chunk.shortcutX
        : getShaftCenterX(y + height * 0.5, normalizedSeed);
    const dir = (chunk ? chunk.side : idx % 2 === 0 ? 1 : -1) * rng.nextSign();
    const isShortcut =
      chunk !== null && (chunk.kind === "vertical_shortcut_shaft" || chunk.kind === "abyss_rift_shortcut");
    const isThermal =
      chunk !== null && (chunk.kind === "thermal_vent_canyon" || chunk.kind === "thermal_chimney_corridor");
    const weatherCurrentScale =
      weather === "heavy_rain"
        ? 1.4
        : weather === "rain" && y < 50
          ? 1.18
          : 1.0;
    const chunkMagScale = isShortcut ? 0.55 : isThermal ? 1.18 : 1.0;
    const baseForceY = isShortcut ? -1.05 : isThermal ? -0.45 : defaultFy;
    const scaledForceY = clamp(quantize(baseForceY * (weather === "heavy_rain" ? 1.25 : 1)), -1.25, 0.45);
    return {
      id: nextEntityId++,
      x: clamp(quantize(cx - width * 0.5), -halfW + 3, halfW - 3 - width),
      y,
      width,
      height,
      forceX: quantize(dir * mag * chunkMagScale * weatherCurrentScale),
      forceY: scaledForceY,
    };
  });

  const firearmId = meta.gear.equippedFirearmId ?? STARTER_FIREARM_ID;
  const firearmDef = getFirearmById(firearmId);

  return {
    layoutSeed: normalizedSeed,
    isNightDive,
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
      dodgeBurstTicks: 0,
      dodgeCooldownTicks: 0,
      shieldCooldownTicks: 0,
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

export interface ReachabilityReport {
  readonly ok: boolean;
  readonly reason?: string;
  readonly visitedCells: number;
  readonly maxReachableDepthMeters: number;
  readonly reachableEscapePods: number;
  readonly reachableBosses: number;
}

/**
 * Pure undirected grid BFS verifying guaranteed bidirectional diver swim lanes
 * connecting surface spawn (0, 1.5), the abyssal seabed (>= 254m), every oxygen
 * node, every ore/salvage & supply pickup, every escape pod, and all 3 boss lairs.
 */
export function verifyBlueHoleReachability(dive: DiveState): ReachabilityReport {
  const cellSize = 1.5;
  const halfW = dive.worldWidthUnits * 0.5;
  const maxD = dive.worldMaxDepthMeters;
  const cols = Math.floor(dive.worldWidthUnits / cellSize);
  const rows = Math.floor(maxD / cellSize);
  const obstacles = getBlueHoleObstacles(dive.layoutSeed);
  const pad = TUNING.diver.radius * 0.9;

  const toCol = (x: number) => clamp(Math.floor((x + halfW) / cellSize), 0, cols - 1);
  const toRow = (y: number) => clamp(Math.floor(y / cellSize), 0, rows - 1);
  const isBlocked = (c: number, r: number) => {
    const wx = -halfW + (c + 0.5) * cellSize;
    const wy = (r + 0.5) * cellSize;
    return pointHitsObstacle(wx, wy, pad, obstacles);
  };

  const totalCells = cols * rows;
  const visited = new Uint8Array(totalCells);
  const queueCol = new Int16Array(totalCells);
  const queueRow = new Int16Array(totalCells);
  const sc = toCol(dive.diver.x);
  const sr = toRow(dive.diver.y);
  visited[sr * cols + sc] = 1;
  queueCol[0] = sc;
  queueRow[0] = sr;

  let head = 0;
  let tail = 1;
  let maxReachableDepthMeters = (sr + 0.5) * cellSize;
  const dCols = [1, -1, 0, 0];
  const dRows = [0, 0, 1, -1];
  while (head < tail) {
    const c = queueCol[head]!;
    const r = queueRow[head]!;
    head++;
    const depthY = (r + 0.5) * cellSize;
    if (depthY > maxReachableDepthMeters) maxReachableDepthMeters = depthY;
    for (let k = 0; k < 4; k++) {
      const nc = c + dCols[k]!;
      const nr = r + dRows[k]!;
      if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
      const idx = nr * cols + nc;
      if (visited[idx] === 1 || isBlocked(nc, nr)) continue;
      visited[idx] = 1;
      queueCol[tail] = nc;
      queueRow[tail] = nr;
      tail++;
    }
  }

  const hasReachedNear = (wx: number, wy: number, span = 1) => {
    const tc = toCol(wx);
    const tr = toRow(wy);
    for (let dr = -span; dr <= span; dr++) {
      for (let dc = -span; dc <= span; dc++) {
        const nc = tc + dc;
        const nr = tr + dr;
        if (nc >= 0 && nc < cols && nr >= 0 && nr < rows && visited[nr * cols + nc] === 1) {
          return true;
        }
      }
    }
    return false;
  };

  const requiredFloor = Math.max(47.5, maxD - 6);
  let reachableEscapePods = 0;
  for (const pod of dive.escapePods) {
    if (hasReachedNear(pod.x, pod.y)) reachableEscapePods += 1;
  }
  let reachableBosses = 0;
  const bosses = dive.creatures.filter((c) => c.behavior === "boss");
  for (const boss of bosses) {
    if (hasReachedNear(boss.x, boss.y, 2)) reachableBosses += 1;
  }

  if (maxReachableDepthMeters < requiredFloor) {
    return {
      ok: false,
      reason: `Seabed (>=${requiredFloor}m) unreachable from surface spawn (reached ${maxReachableDepthMeters.toFixed(1)}m)`,
      visitedCells: head,
      maxReachableDepthMeters,
      reachableEscapePods,
      reachableBosses,
    };
  }
  for (const node of dive.oxygenNodes) {
    if (!hasReachedNear(node.x, node.y)) {
      return {
        ok: false,
        reason: `Oxygen node #${node.id} at (${node.x}, ${node.y}) unreachable`,
        visitedCells: head,
        maxReachableDepthMeters,
        reachableEscapePods,
        reachableBosses,
      };
    }
  }
  if (reachableEscapePods !== dive.escapePods.length) {
    return {
      ok: false,
      reason: `Only ${reachableEscapePods}/${dive.escapePods.length} escape pods reachable`,
      visitedCells: head,
      maxReachableDepthMeters,
      reachableEscapePods,
      reachableBosses,
    };
  }
  for (const pickup of dive.pickups) {
    if (!hasReachedNear(pickup.x, pickup.y)) {
      return {
        ok: false,
        reason: `Pickup ${pickup.kind}:${pickup.itemId} #${pickup.id} at (${pickup.x}, ${pickup.y}) unreachable`,
        visitedCells: head,
        maxReachableDepthMeters,
        reachableEscapePods,
        reachableBosses,
      };
    }
  }
  if (reachableBosses !== bosses.length) {
    return {
      ok: false,
      reason: `Only ${reachableBosses}/${bosses.length} boss lairs reachable`,
      visitedCells: head,
      maxReachableDepthMeters,
      reachableEscapePods,
      reachableBosses,
    };
  }
  return {
    ok: true,
    visitedCells: head,
    maxReachableDepthMeters: quantize(maxReachableDepthMeters),
    reachableEscapePods,
    reachableBosses,
  };
}

/** Backwards-compatible alias retained for Slice 2 tests and verify-sim. */
export function verifyShallowsReachability(dive: DiveState): ReachabilityReport {
  return verifyBlueHoleReachability(dive);
}
