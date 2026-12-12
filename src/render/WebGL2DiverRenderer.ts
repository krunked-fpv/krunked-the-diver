/**
 * True 2.5D-in-3D Three.js WebGL2 perspective renderer for Krunked the Diver.
 *
 * Strict boundaries:
 * - ZERO src/data/ imports (receives optional plain collision obstacle rects).
 * - PerspectiveCamera (fov: 40 deg) tracking the z = 0 gameplay plane into real
 *   3D extruded beveled canyon depth, instanced multi-plane parallax walls/pillars/
 *   arches (z = -6..-32), instanced 3D tiered plate-corals / branching clusters /
 *   swaying kelp fronds, depth-interpolated FogExp2 moody teal-slate lighting,
 *   subtle soft cellular caustics strictly on upward top caps, a real 3D SpotLight
 *   + volumetric Fresnel cone beam below 130m, 3D coastal surface & trawler boat,
 *   and an open-air moonlit bay night sushi bar in the same WebGL2 pipeline.
 * - Crisp NearestFilter pixel-art sprites for Diver, Fish, Bosses, Crates, and
 *   Sushi characters inside pre-allocated zero-subarray batched plane buffers.
 */
import * as THREE from "three";
import {
  CAST_CHEF_ANIM_FRAMES,
  CAST_PATRON_KEYS,
  CAST_SERVER_WALK_FRAMES,
  CAST_SHEET_FRAMES,
  CAST_SHEET_HEIGHT,
  CAST_SHEET_URL,
  CAST_SHEET_WIDTH,
} from "../assets/castSheet.js";
import type { AtlasFrameRect, SpriteAtlasData } from "../assets/packLoader.js";
import type {
  DiveCreature,
  DiveState,
  RenderSettings,
  ServiceCustomer,
  SimEvent,
  SimState,
  SushiServiceState,
} from "../contracts/index.js";
import { getActiveBossHud, getBossDefinition } from "../sim/boss.js";
import { getSonarPingRemainingTicks, getUvFlareFlashTicks } from "../sim/dive.js";
import { getBlueHoleHazards, isThermalVentErupting } from "../sim/worldGen.js";
import {
  MAX_PARTICLES,
  PARTICLE_BUBBLE,
  PARTICLE_CAPSULE,
  PARTICLE_ORB,
  PARTICLE_RING,
  PARTICLE_SOLID,
  ParticlesAndVfx,
} from "./ParticlesAndVfx.js";
import {
  appendBeveledPrism,
  applyDisplayEncoding,
  applyPixelDiorama,
  createBloomBlurMaterial,
  createBloomBrightMaterial,
  createFullscreenTriangleGeometry,
  createPostCompositeMaterial,
  createCoralClusterGeometry,
  createDecalAtlas,
  createDecalMaterial,
  createDecalQuadGeometry,
  createHeadlampConeMaterial,
  type DecalAtlas,
  SPRITE_MAX_LANTERNS,
  createKelpFrondGeometry,
  createKelpMaterial,
  createCanyonTerraceGeometry,
  createCanyonTerraceMaterial,
  createBracketCoralGeometry,
  createSchoolFishGeometry,
  createFishSchoolMaterial,
  createGodRayMaterial,
  createMoteFieldMaterial,
  createNightBayBackdropMaterial,
  createNightBayWaterMaterial,
  createOceanBackdropMaterial,
  createOceanSurfaceMaterial,
  createPebbleGeometry,
  createPlateCoralGeometry,
  createPrimBatchMaterial,
  createRockArchGeometry,
  createRockColumnGeometry,
  createRockWallTexture,
  createSandyCapTexture,
  createSpriteBatchMaterial,
  buildPatronVariantAtlas,
  createTopCapRockMaterial,
  createTubeSpongeGeometry,
  createWoodPlankTexture,
  finalizeMergedRockGeometry,
  hashDet,
  type MergedRockBuffers,
  type RGBTuple,
  type TopCapCausticUniforms,
} from "./shaders.js";

export interface RenderObstacleBox {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly hasKelp: boolean;
  readonly kind?: "wall" | "overhang" | "shelf" | "pillar" | "floor";
  readonly zoneId?: string;
}

interface SpeciesRenderDesc {
  readonly key: string;
  readonly w: number;
  readonly h: number;
  readonly r?: number;
  readonly g?: number;
  readonly b?: number;
}

export type AdaptiveCameraMode = "dive" | "surface" | "sushi";

export interface AdaptiveCameraFraming {
  readonly fovDeg: number;
  readonly camZ: number;
  readonly halfW: number;
  readonly halfH: number;
}

export interface BossArenaCameraTarget {
  readonly active: boolean;
  readonly targetCamX: number;
  readonly targetCamY: number;
  readonly targetCamZ: number;
  readonly halfW: number;
  readonly halfH: number;
}

const CAMERA_FOV_DEG = 40;
const CAMERA_REF_ASPECT = 16 / 9;
const CAMERA_ULTRAWIDE_ASPECT = 21 / 9;
const DIVE_CAMERA_Z = 28.5;
const SURFACE_CAMERA_Z = 22.8;
const SUSHI_CAMERA_Z = 18.6;

/**
 * Pure boss-arena camera framing target: smoothly widens camZ to 34–38 (scaled by
 * adaptive portrait/ultrawide ratio) and gently biases targetCamX/Y toward the midpoint
 * between the diver and the active boss/arena anchor so Mantis Shrimp's overhead pulley
 * (y = 239.7) and Wolf Eel's iron anchors (x = 3.5 & 23.5) remain continuously visible.
 */
export function computeBossArenaCameraTarget(
  dive: DiveState,
  diverX: number,
  diverY: number,
  diverAim: number,
  framing: AdaptiveCameraFraming,
  aspect: number,
): BossArenaCameraTarget {
  const worldHalf = dive.worldWidthUnits * 0.5;
  const bossHud = getActiveBossHud(dive);
  if (!bossHud) {
    const panBound = Math.max(4, worldHalf - Math.min(framing.halfW * 0.72, worldHalf - 4));
    return {
      active: false,
      targetCamX: clamp(diverX + Math.cos(diverAim) * 0.9, -panBound, panBound),
      targetCamY: clamp(diverY + 0.45, -1.8, dive.worldMaxDepthMeters - framing.halfH * 0.72),
      targetCamZ: framing.camZ,
      halfW: framing.halfW,
      halfH: framing.halfH,
    };
  }

  const bossBaseZ =
    bossHud.speciesId === "boss_mantis_shrimp"
      ? 36.8
      : bossHud.speciesId === "boss_wolf_eel"
        ? 36.0
        : 35.0;
  const adaptiveScale = framing.camZ / DIVE_CAMERA_Z;
  const targetCamZ = Math.min(62, bossBaseZ * adaptiveScale);
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(framing.fovDeg * 0.5));
  const halfH = targetCamZ * tanHalf;
  const halfW = halfH * aspect;

  const bossDef = getBossDefinition(bossHud.speciesId);
  const bossEntity = dive.creatures.find((c) => c.id === bossHud.id);
  const arenaX =
    bossHud.speciesId === "boss_wolf_eel"
      ? 13.5
      : (bossDef?.lairAnchorX ?? diverX);
  const arenaY =
    bossHud.speciesId === "boss_mantis_shrimp"
      ? 245.2
      : (bossDef?.lairAnchorY ?? diverY);

  const bossFocusX = bossEntity ? lerp(bossEntity.x, arenaX, 0.45) : arenaX;
  const bossFocusY = bossEntity ? lerp(bossEntity.y, arenaY, 0.45) : arenaY;

  const panBound = Math.max(4, worldHalf - Math.min(halfW * 0.72, worldHalf - 4));
  let targetCamX = clamp(lerp(diverX, bossFocusX, 0.44), -panBound, panBound);
  let targetCamY = clamp(lerp(diverY + 0.35, bossFocusY, 0.48), -1.8, dive.worldMaxDepthMeters - halfH * 0.72);

  if (bossHud.speciesId === "boss_mantis_shrimp") {
    const maxPulleyCamY = 239.7 + halfH * 0.78;
    targetCamY = Math.min(targetCamY, maxPulleyCamY);
    targetCamX = clamp(lerp(diverX, 0, 0.48), -panBound, panBound);
  }

  return {
    active: true,
    targetCamX,
    targetCamY,
    targetCamZ,
    halfW,
    halfH,
  };
}

/**
 * Deterministic aspect-adaptive perspective framing for Dive, Surface, and Sushi Bar scenes.
 * Keeps the exact 16:9 baseline (40 deg FOV, base Z) unchanged for 16:9 through 21:9 desktop
 * layouts, widens FOV modestly and pulls camera Z back below 16:9 so portrait phones and
 * 4:3 tablets keep clear horizontal framing, and adds clamped Z headroom beyond 21:9 so
 * ultrawide monitors never over-crop vertical landmarks.
 */
export function computeAdaptiveCamera(mode: AdaptiveCameraMode, rawAspect: number): AdaptiveCameraFraming {
  const aspect = clamp(Number.isFinite(rawAspect) && rawAspect > 0 ? rawAspect : CAMERA_REF_ASPECT, 0.35, 4.5);
  const baseZ = mode === "dive" ? DIVE_CAMERA_Z : mode === "sushi" ? SUSHI_CAMERA_Z : SURFACE_CAMERA_Z;
  const baseTan = Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV_DEG * 0.5));
  const baseHalfH = baseZ * baseTan;

  if (Math.abs(aspect - CAMERA_REF_ASPECT) <= 1e-4) {
    return { fovDeg: CAMERA_FOV_DEG, camZ: baseZ, halfW: baseHalfH * aspect, halfH: baseHalfH };
  }

  if (aspect < CAMERA_REF_ASPECT) {
    const baseHalfW = baseHalfH * CAMERA_REF_ASPECT;
    const narrowRatio = CAMERA_REF_ASPECT / aspect;
    const narrowT = clamp(Math.log(narrowRatio) / Math.log(CAMERA_REF_ASPECT / 0.45), 0, 1);
    const maxFovDeg = mode === "sushi" ? 48 : 50;
    const horExponent = mode === "dive" ? 0.48 : mode === "surface" ? 0.42 : 0.36;
    const fovDeg = lerp(CAMERA_FOV_DEG, maxFovDeg, Math.pow(narrowT, 0.85));
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5));
    const targetHalfW = baseHalfW * Math.pow(aspect / CAMERA_REF_ASPECT, horExponent);
    const targetHalfH = targetHalfW / aspect;
    const camZ = Math.min(mode === "sushi" ? 44 : 58, targetHalfH / tanHalf);
    const halfH = camZ * tanHalf;
    return { fovDeg, camZ, halfW: halfH * aspect, halfH };
  }

  if (aspect > CAMERA_ULTRAWIDE_ASPECT) {
    const wideScale = Math.min(1.22, Math.pow(aspect / CAMERA_ULTRAWIDE_ASPECT, 0.32));
    const camZ = baseZ * wideScale;
    const halfH = camZ * baseTan;
    return { fovDeg: CAMERA_FOV_DEG, camZ, halfW: halfH * aspect, halfH };
  }

  return { fovDeg: CAMERA_FOV_DEG, camZ: baseZ, halfW: baseHalfH * aspect, halfH: baseHalfH };
}

const DEFAULT_SPECIES_DESC: SpeciesRenderDesc = { key: "fish_sunburst_tang", w: 1.38, h: 1.04 };

const SPECIES_RENDER_MAP: Readonly<Record<string, SpeciesRenderDesc>> = {
  // Shallows (0-50m)
  sunburst_tang: { key: "fish_sunburst_tang", w: 1.42, h: 1.06 },
  coral_clown: { key: "fish_coral_clown", w: 1.22, h: 0.96 },
  cobalt_sardine: { key: "fish_cobalt_sardine", w: 1.08, h: 0.68 },
  amber_snapper: { key: "fish_amber_snapper", w: 1.88, h: 1.28 },
  glass_jelly: { key: "fish_glass_jelly", w: 1.52, h: 1.96 },
  silver_reef_cod: { key: "fish_frost_cod", w: 2.15, h: 1.30 },
  reef_lionfish: { key: "fish_reef_lionfish", w: 1.98, h: 1.62 },
  skipjack_tuna: { key: "fish_kelp_tuna", w: 3.15, h: 1.56 },
  razor_barracuda: { key: "fish_razor_barracuda", w: 2.90, h: 1.05 },
  ember_moray: { key: "fish_ember_eel", w: 2.95, h: 1.04 },
  crimson_saw_shark: { key: "fish_crimson_shark", w: 5.5, h: 2.52 },
  // Medium Depth (50-130m)
  twilight_chromis: { key: "fish_cobalt_sardine", w: 1.28, h: 0.80, r: 0.68, g: 0.86, b: 1.0 },
  kelp_parrotfish: { key: "fish_sunburst_tang", w: 1.92, h: 1.42, r: 0.56, g: 1.0, b: 0.84 },
  lantern_gurnard: { key: "fish_amber_snapper", w: 2.20, h: 1.50, r: 1.0, g: 0.70, b: 0.62 },
  sea_nettle_jelly: { key: "fish_glass_jelly", w: 1.72, h: 2.18, r: 1.0, g: 0.74, b: 0.96 },
  great_barracuda: { key: "fish_razor_barracuda", w: 3.45, h: 1.24, r: 0.82, g: 0.96, b: 1.0 },
  jade_cave_moray: { key: "fish_ember_eel", w: 3.40, h: 1.18, r: 0.58, g: 0.98, b: 0.74 },
  bluefin_tuna: { key: "fish_kelp_tuna", w: 3.95, h: 1.96, r: 0.76, g: 0.92, b: 1.0 },
  thresher_shark: { key: "fish_crimson_shark", w: 6.0, h: 2.65, r: 0.64, g: 0.84, b: 1.0 },
  gilded_opah: { key: "fish_coral_clown", w: 2.68, h: 2.14, r: 1.0, g: 0.92, b: 0.56 },
  // Blue Hole Depths (130-260m)
  lantern_angler: { key: "fish_lantern_angler", w: 2.95, h: 2.26, r: 0.96, g: 0.88, b: 1.0 },
  comb_jelly_swarm: { key: "fish_glass_jelly", w: 1.82, h: 2.34, r: 0.62, g: 0.98, b: 1.0 },
  pale_grenadier: { key: "fish_frost_cod", w: 2.52, h: 1.50, r: 0.78, g: 0.84, b: 1.0 },
  obsidian_scorpionfish: { key: "fish_reef_lionfish", w: 2.48, h: 2.06, r: 0.86, g: 0.64, b: 0.98 },
  viper_moray: { key: "fish_ember_eel", w: 3.75, h: 1.28, r: 0.98, g: 0.54, b: 0.72 },
  dread_barracuda: { key: "fish_razor_barracuda", w: 3.75, h: 1.36, r: 0.94, g: 0.68, b: 0.96 },
  abyssal_ridge_shark: { key: "fish_crimson_shark", w: 6.3, h: 2.84, r: 0.88, g: 0.56, b: 0.78 },
  royal_coelacanth: { key: "fish_kelp_tuna", w: 4.25, h: 2.14, r: 0.74, g: 0.86, b: 1.0 },
  // Deep Cavern Flagship Bosses
  boss_giant_squid: { key: "fish_glass_jelly", w: 6.8, h: 8.1, r: 0.98, g: 0.46, b: 0.72 },
  boss_wolf_eel: { key: "fish_ember_eel", w: 8.6, h: 3.6, r: 0.64, g: 0.94, b: 0.80 },
  boss_mantis_shrimp: { key: "fish_lantern_angler", w: 7.4, h: 5.5, r: 0.44, g: 0.98, b: 0.94 },
  // Nocturnal Night-Dive Fauna (bioluminescent nocturnal tints)
  biolum_reef_squid: { key: "fish_glass_jelly", w: 1.95, h: 2.38, r: 0.36, g: 0.94, b: 1.0 },
  nocturnal_moray: { key: "fish_ember_eel", w: 3.45, h: 1.20, r: 0.78, g: 0.48, b: 1.0 },
  night_reef_tuna: { key: "fish_kelp_tuna", w: 3.65, h: 1.82, r: 0.46, g: 0.82, b: 1.0 },
  phantom_night_shark: { key: "fish_crimson_shark", w: 5.8, h: 2.66, r: 0.56, g: 0.44, b: 0.98 },
};

const DEFAULT_PLATE_DESC = { key: "sushi_plate_nigiri", frame: 0, w: 1.05, h: 0.72 } as const;

const RECIPE_PLATE_MAP: Readonly<Record<string, { readonly key: string; readonly frame: number; readonly w: number; readonly h: number }>> = {
  sushi_cobalt_sardine: { key: "sushi_plate_nigiri", frame: 2, w: 1.02, h: 0.68 },
  sushi_coral_clown: { key: "sushi_plate_nigiri", frame: 0, w: 1.02, h: 0.68 },
  sushi_sunburst_tang: { key: "sushi_plate_nigiri", frame: 1, w: 1.04, h: 0.70 },
  sushi_amber_snapper: { key: "sushi_plate_nigiri", frame: 0, w: 1.08, h: 0.72 },
  sushi_glass_jelly: { key: "sushi_plate_special", frame: 2, w: 1.18, h: 0.78 },
  sushi_silver_reef_cod: { key: "sushi_plate_nigiri", frame: 2, w: 1.08, h: 0.72 },
  sushi_reef_lionfish: { key: "sushi_plate_special", frame: 0, w: 1.20, h: 0.78 },
  sushi_razor_barracuda: { key: "sushi_plate_special", frame: 1, w: 1.20, h: 0.78 },
  sushi_ember_moray: { key: "sushi_plate_special", frame: 1, w: 1.20, h: 0.78 },
  sushi_skipjack_tuna: { key: "sushi_plate_nigiri", frame: 3, w: 1.12, h: 0.75 },
  sushi_crimson_saw_shark: { key: "sushi_plate_special", frame: 3, w: 1.28, h: 0.84 },
  sushi_twilight_chromis: { key: "sushi_plate_nigiri", frame: 2, w: 1.04, h: 0.70 },
  sushi_kelp_parrotfish: { key: "sushi_plate_nigiri", frame: 1, w: 1.08, h: 0.72 },
  sushi_sea_nettle_jelly: { key: "sushi_plate_special", frame: 2, w: 1.18, h: 0.78 },
  sushi_lantern_gurnard: { key: "sushi_plate_nigiri", frame: 0, w: 1.10, h: 0.74 },
  sushi_great_barracuda: { key: "sushi_plate_special", frame: 1, w: 1.22, h: 0.80 },
  sushi_jade_cave_moray: { key: "sushi_plate_special", frame: 1, w: 1.22, h: 0.80 },
  sushi_bluefin_tuna: { key: "sushi_plate_nigiri", frame: 3, w: 1.16, h: 0.78 },
  sushi_thresher_shark: { key: "sushi_plate_special", frame: 3, w: 1.30, h: 0.86 },
  sushi_gilded_opah: { key: "sushi_plate_special", frame: 0, w: 1.26, h: 0.84 },
  sushi_comb_jelly_swarm: { key: "sushi_plate_special", frame: 2, w: 1.20, h: 0.80 },
  sushi_pale_grenadier: { key: "sushi_plate_nigiri", frame: 2, w: 1.12, h: 0.74 },
  sushi_lantern_angler: { key: "sushi_plate_special", frame: 2, w: 1.24, h: 0.82 },
  sushi_obsidian_scorpionfish: { key: "sushi_plate_special", frame: 0, w: 1.24, h: 0.82 },
  sushi_viper_moray: { key: "sushi_plate_special", frame: 1, w: 1.24, h: 0.82 },
  sushi_dread_barracuda: { key: "sushi_plate_special", frame: 1, w: 1.26, h: 0.82 },
  sushi_abyssal_ridge_shark: { key: "sushi_plate_special", frame: 3, w: 1.32, h: 0.86 },
  sushi_royal_coelacanth: { key: "sushi_plate_special", frame: 3, w: 1.34, h: 0.88 },
  sushi_boss_giant_squid: { key: "sushi_plate_special", frame: 2, w: 1.38, h: 0.92 },
  sushi_boss_wolf_eel: { key: "sushi_plate_special", frame: 1, w: 1.38, h: 0.92 },
  sushi_boss_mantis_shrimp: { key: "sushi_plate_special", frame: 0, w: 1.40, h: 0.94 },
  // Nocturnal Night-Dive Sushi
  sushi_biolum_reef_squid: { key: "sushi_plate_special", frame: 2, w: 1.24, h: 0.82 },
  sushi_nocturnal_moray: { key: "sushi_plate_special", frame: 1, w: 1.26, h: 0.84 },
  sushi_night_reef_tuna: { key: "sushi_plate_nigiri", frame: 3, w: 1.22, h: 0.82 },
  sushi_phantom_night_shark: { key: "sushi_plate_special", frame: 3, w: 1.34, h: 0.88 },
  // Researched Signature Platters
  sig_kelp_reef_moriawase: { key: "sushi_plate_special", frame: 0, w: 1.30, h: 0.86 },
  sig_salted_tuna_tataki: { key: "sushi_plate_special", frame: 3, w: 1.32, h: 0.88 },
  sig_copper_torched_unaju: { key: "sushi_plate_special", frame: 1, w: 1.32, h: 0.88 },
  sig_crimson_shark_hotpot: { key: "sushi_plate_special", frame: 3, w: 1.36, h: 0.90 },
  sig_silver_moonfish_carpaccio: { key: "sushi_plate_special", frame: 2, w: 1.38, h: 0.92 },
  sig_abyssal_imperial_boat: { key: "sushi_plate_special", frame: 0, w: 1.44, h: 0.96 },
};

const WOLF_ANCHOR_XS: readonly number[] = [3.5, 23.5];

const CAST_OVERRIDE_KEYS: readonly string[] = [
  "sushi_chef_work",
  "sushi_server_idle",
  "sushi_server_walk",
  "sushi_server_sprint",
  "sushi_guest_a",
  "sushi_guest_b",
  "sushi_staff_hall",
];

function hashAtlasKeyPixels(atlas: SpriteAtlasData, key: string): number {
  const rects = atlas.frames.get(key);
  if (!rects || rects.length === 0) return 0;
  let h = 0x811c9dc5;
  const px = atlas.pixels;
  const stride = atlas.width * 4;
  for (let fi = 0; fi < rects.length; fi++) {
    const r = rects[fi]!;
    for (let y = 0; y < r.h; y++) {
      const row = (r.y + y) * stride + r.x * 4;
      const end = row + r.w * 4;
      for (let i = row; i < end; i++) {
        h ^= px[i] ?? 0;
        h = Math.imul(h, 0x01000193);
      }
    }
  }
  return h >>> 0;
}

// Wheeling surface seagulls: [centerX, centerY, z, radiusX, radiusY, angularSpeed, phase, wingSpan]
const SEAGULLS: ReadonlyArray<readonly [number, number, number, number, number, number, number, number]> = [
  [-7.5, 8.2, -12, 5.0, 0.8, 0.32, 0.0, 1.6],
  [-3.5, 9.6, -16, 6.0, 1.0, 0.26, 2.2, 1.45],
  [8.5, 8.8, -14, 4.6, 0.8, 0.36, 4.1, 1.5],
  [12.0, 10.8, -22, 5.4, 0.9, 0.22, 1.1, 1.35],
  [-15.0, 11.2, -24, 4.0, 0.7, 0.28, 3.3, 1.3],
  [3.0, 11.6, -26, 6.5, 0.9, 0.2, 5.2, 1.25],
];

// Authentic grounded tiered plate-coral palette (teal, crimson/terracotta, golden ochre)
const PLATE_CORAL_HEX: readonly number[] = [
  0x229c97, // reef teal
  0x2eb6aa, // seafoam teal
  0xc84b58, // coral crimson
  0xb63f52, // deep terracotta crimson
  0xd6963d, // warm golden ochre
  0xc58234, // amber ochre
];

const CLUSTER_CORAL_HEX: readonly number[] = [
  0xd45b58, // coral vermilion
  0xde9e44, // sunlit ochre
  0x249e92, // lagoon teal
  0xbe4a6b, // rose crimson
  0x6b8f71, // reef olive-sage
];

const KELP_SHALLOW_HEX: readonly number[] = [0x2a8563, 0x36966d, 0x227559, 0x3f9d6b];
const KELP_MEDIUM_HEX: readonly number[] = [0x1c695c, 0x257a6b, 0x175a52, 0x2a8474];
/** Side-mounted bracket plate-coral palette: teal, crimson-rust, ochre. */
const BRACKET_CORAL_HEX: readonly number[] = [0x3fd6c0, 0xe05a3a, 0xf2b648];
const ABYSS_SPONGE_HEX: readonly number[] = [0x1bd6cb, 0x34dfb2, 0x2cb7e8, 0x7b6be6];

// Floating walnut izakaya bottle shelves: [x, radius, height, hex]
const UPPER_BOTTLES_LEFT: ReadonlyArray<readonly [number, number, number, number]> = [
  [-11.1, 0.11, 0.62, 0x286b4f],
  [-10.74, 0.095, 0.50, 0x995524],
  [-10.36, 0.125, 0.46, 0x3b486b],
  [-9.96, 0.10, 0.66, 0x2c5e42],
  [-9.56, 0.115, 0.56, 0xb2732d],
  [-7.08, 0.11, 0.64, 0x226854],
  [-6.70, 0.10, 0.52, 0x8f412c],
  [-6.30, 0.12, 0.48, 0x365480],
];

const UPPER_BOTTLES_RIGHT: ReadonlyArray<readonly [number, number, number, number]> = [
  [5.68, 0.095, 0.48, 0x2b7457],
  [6.00, 0.09, 0.42, 0xa86428],
  [6.32, 0.105, 0.54, 0x364f78],
  [6.66, 0.09, 0.45, 0x863c2d],
  [7.00, 0.10, 0.52, 0x286b4e],
  [7.32, 0.092, 0.44, 0xb47832],
];

// Lit refrigerated display case (neta-bako) sashimi fillets: [dx, w, h, hex]
const NETA_CUTS: ReadonlyArray<readonly [number, number, number, number]> = [
  [-0.84, 0.34, 0.16, 0xe83342], // ruby tuna
  [-0.42, 0.34, 0.16, 0xfc8447], // coral salmon
  [0.00, 0.32, 0.15, 0xfbd542],  // sunny tamago
  [0.40, 0.32, 0.15, 0xf8dfd0],  // pale sea bream
  [0.80, 0.34, 0.16, 0x42c97a],  // emerald kappa roll
];

// Mood anchor colors in hex (exact prompt palette)
const COL_SHALLOW_MID = new THREE.Color("#1f7a91");
const COL_SHALLOW_TOP = new THREE.Color("#3298ae");
const COL_SHALLOW_BOT = new THREE.Color("#135266");
const COL_MED_MID = new THREE.Color("#144b5e");
const COL_MED_TOP = new THREE.Color("#1f6479");
const COL_MED_BOT = new THREE.Color("#0b2e3d");
const COL_DEEP_MID = new THREE.Color("#06131f");
const COL_DEEP_TOP = new THREE.Color("#0c2033");
const COL_DEEP_BOT = new THREE.Color("#030a12");
const COL_NIGHT_MID = new THREE.Color("#071c2b");
const COL_NIGHT_TOP = new THREE.Color("#0e2c40");
const COL_NIGHT_BOT = new THREE.Color("#040e18");

const COL_HEMI_SKY_SHALLOW = new THREE.Color("#9fdce5");
const COL_HEMI_GND_SHALLOW = new THREE.Color("#0b2836");
const COL_HEMI_SKY_MED = new THREE.Color("#589fb2");
const COL_HEMI_GND_MED = new THREE.Color("#061924");
const COL_HEMI_SKY_DEEP = new THREE.Color("#19324a");
const COL_HEMI_GND_DEEP = new THREE.Color("#030910");

const COL_SUN_SHALLOW = new THREE.Color("#f0f7e6");
const COL_SUN_MED = new THREE.Color("#8ecbd6");
const COL_SUN_DEEP = new THREE.Color("#1e3952");

const COL_CAUSTIC_SHALLOW = new THREE.Color("#f3f8da");
const COL_CAUSTIC_MED = new THREE.Color("#89d8e2");

const COL_RIM_SHALLOW = new THREE.Color("#bfeef4");
const COL_RIM_DEEP = new THREE.Color("#4ec8de");
const COL_RIM_SUSHI = new THREE.Color("#ffd08a");

const COL_SUSHI_BG = new THREE.Color("#071022");
const COL_SKY_HAZE_CYAN = new THREE.Color("#bfeaf2");

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / Math.max(0.0001, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function colorblindIndex(palette: RenderSettings["colorblindPalette"]): number {
  if (palette === "deuteranopia") return 1;
  if (palette === "protanopia") return 2;
  if (palette === "tritanopia") return 3;
  return 0;
}

function srgbToLinearChan(c: number): number {
  return Math.pow(clamp(c, 0, 1), 2.2);
}

function makeLinearRgb(r: number, g: number, b: number, mul = 1): RGBTuple {
  return {
    r: srgbToLinearChan(r * mul),
    g: srgbToLinearChan(g * mul),
    b: srgbToLinearChan(b * mul),
  };
}

function lerpRgb(a: RGBTuple, b: RGBTuple, t: number): RGBTuple {
  return {
    r: lerp(a.r, b.r, t),
    g: lerp(a.g, b.g, t),
    b: lerp(a.b, b.b, t),
  };
}

function scaleRgb(a: RGBTuple, s: number): RGBTuple {
  return { r: a.r * s, g: a.g * s, b: a.b * s };
}

function isPointBlocked(x: number, y: number, skipId: number, obstacles: readonly RenderObstacleBox[]): boolean {
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i]!;
    if (o.id === skipId) continue;
    if (x >= o.x - 0.06 && x <= o.x + o.width + 0.06 && y >= o.y - 0.06 && y <= o.y + o.height + 0.06) {
      return true;
    }
  }
  return false;
}

function supportsThreeWebGL2(gl: WebGL2RenderingContext | null): gl is WebGL2RenderingContext {
  if (!gl) return false;
  return (
    typeof gl.getParameter === "function" &&
    typeof gl.getExtension === "function" &&
    typeof gl.getShaderPrecisionFormat === "function" &&
    typeof gl.getContextAttributes === "function"
  );
}

function buildSharedQuadIndexBuffer(maxQuads: number): THREE.BufferAttribute {
  const indices = new Uint16Array(maxQuads * 6);
  for (let i = 0; i < maxQuads; i++) {
    const vi = i * 4;
    const ii = i * 6;
    indices[ii] = vi;
    indices[ii + 1] = vi + 3;
    indices[ii + 2] = vi + 2;
    indices[ii + 3] = vi;
    indices[ii + 4] = vi + 2;
    indices[ii + 5] = vi + 1;
  }
  return new THREE.BufferAttribute(indices, 1);
}

/** Pre-allocated zero-subarray batched 3D sprite quad mesh. */
class SpriteBatch3D {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly maxQuads: number;
  private readonly posArr: Float32Array;
  private readonly uvArr: Float32Array;
  private readonly colArr: Float32Array;
  private readonly metaArr: Float32Array;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;
  private readonly metaAttr: THREE.BufferAttribute;
  private count = 0;

  constructor(maxQuads: number, indexAttr: THREE.BufferAttribute, material: THREE.ShaderMaterial, renderOrder: number) {
    this.maxQuads = maxQuads;
    this.posArr = new Float32Array(maxQuads * 4 * 3);
    this.uvArr = new Float32Array(maxQuads * 4 * 2);
    this.colArr = new Float32Array(maxQuads * 4 * 4);
    this.metaArr = new Float32Array(maxQuads * 4 * 4);
    this.posAttr = new THREE.BufferAttribute(this.posArr, 3);
    this.uvAttr = new THREE.BufferAttribute(this.uvArr, 2);
    this.colAttr = new THREE.BufferAttribute(this.colArr, 4);
    this.metaAttr = new THREE.BufferAttribute(this.metaArr, 4);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);
    this.metaAttr.setUsage(THREE.DynamicDrawUsage);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", this.posAttr);
    geom.setAttribute("uv", this.uvAttr);
    geom.setAttribute("aColor", this.colAttr);
    geom.setAttribute("aMeta", this.metaAttr);
    geom.setIndex(indexAttr);
    geom.setDrawRange(0, 0);

    this.mesh = new THREE.Mesh(geom, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
  }

  reset(): void {
    this.count = 0;
  }

  getCount(): number {
    return this.count;
  }

  /** Push a pixel-art sprite quad expressed in Three.js world coordinates (Y-up). */
  push(
    wx: number,
    wy: number,
    wz: number,
    w: number,
    h: number,
    rect: AtlasFrameRect | undefined,
    flipX = false,
    simRot = 0,
    r = 1,
    g = 1,
    b = 1,
    a = 1,
    flash = 0,
    fog = 0,
  ): void {
    if (!rect || this.count >= this.maxQuads) return;
    const hw = w * 0.5;
    const hh = h * 0.5;
    const rot = -simRot; // sim Y-down angle -> Three.js Y-up CCW angle
    const cos = rot === 0 ? 1 : Math.cos(rot);
    const sin = rot === 0 ? 0 : Math.sin(rot);
    const uL = flipX ? rect.u1 : rect.u0;
    const uR = flipX ? rect.u0 : rect.u1;
    const vT = rect.v0;
    const vB = rect.v1;

    let p = this.count * 12;
    let u = this.count * 8;
    let c = this.count * 16;
    let m = this.count * 16;

    // 0: Top-left (-hw, +hh)
    this.posArr[p++] = wx - hw * cos - hh * sin;
    this.posArr[p++] = wy - hw * sin + hh * cos;
    this.posArr[p++] = wz;
    this.uvArr[u++] = uL;
    this.uvArr[u++] = vT;
    this.colArr[c++] = r;
    this.colArr[c++] = g;
    this.colArr[c++] = b;
    this.colArr[c++] = a;
    this.metaArr[m++] = flash;
    this.metaArr[m++] = fog;
    this.metaArr[m++] = 0;
    this.metaArr[m++] = 0;

    // 1: Top-right (+hw, +hh)
    this.posArr[p++] = wx + hw * cos - hh * sin;
    this.posArr[p++] = wy + hw * sin + hh * cos;
    this.posArr[p++] = wz;
    this.uvArr[u++] = uR;
    this.uvArr[u++] = vT;
    this.colArr[c++] = r;
    this.colArr[c++] = g;
    this.colArr[c++] = b;
    this.colArr[c++] = a;
    this.metaArr[m++] = flash;
    this.metaArr[m++] = fog;
    this.metaArr[m++] = 1;
    this.metaArr[m++] = 0;

    // 2: Bottom-right (+hw, -hh)
    this.posArr[p++] = wx + hw * cos + hh * sin;
    this.posArr[p++] = wy + hw * sin - hh * cos;
    this.posArr[p++] = wz;
    this.uvArr[u++] = uR;
    this.uvArr[u++] = vB;
    this.colArr[c++] = r;
    this.colArr[c++] = g;
    this.colArr[c++] = b;
    this.colArr[c++] = a;
    this.metaArr[m++] = flash;
    this.metaArr[m++] = fog;
    this.metaArr[m++] = 1;
    this.metaArr[m++] = 1;

    // 3: Bottom-left (-hw, -hh)
    this.posArr[p++] = wx - hw * cos + hh * sin;
    this.posArr[p++] = wy - hw * sin - hh * cos;
    this.posArr[p++] = wz;
    this.uvArr[u++] = uL;
    this.uvArr[u++] = vB;
    this.colArr[c++] = r;
    this.colArr[c++] = g;
    this.colArr[c++] = b;
    this.colArr[c++] = a;
    this.metaArr[m++] = flash;
    this.metaArr[m++] = fog;
    this.metaArr[m++] = 0;
    this.metaArr[m++] = 1;

    this.count += 1;
  }

  commit(): void {
    const geom = this.mesh.geometry;
    geom.setDrawRange(0, this.count * 6);
    this.mesh.visible = this.count > 0;
    if (this.count <= 0) return;
    this.posAttr.clearUpdateRanges();
    this.posAttr.addUpdateRange(0, this.count * 12);
    this.posAttr.needsUpdate = true;
    this.uvAttr.clearUpdateRanges();
    this.uvAttr.addUpdateRange(0, this.count * 8);
    this.uvAttr.needsUpdate = true;
    this.colAttr.clearUpdateRanges();
    this.colAttr.addUpdateRange(0, this.count * 16);
    this.colAttr.needsUpdate = true;
    this.metaAttr.clearUpdateRanges();
    this.metaAttr.addUpdateRange(0, this.count * 16);
    this.metaAttr.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
  }
}

/** Pre-allocated zero-subarray batched primitive / VFX quad mesh. */
class PrimBatch3D {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly maxQuads: number;
  private readonly posArr: Float32Array;
  private readonly uvArr: Float32Array;
  private readonly colArr: Float32Array;
  private readonly modeArr: Float32Array;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;
  private readonly modeAttr: THREE.BufferAttribute;
  private count = 0;

  constructor(maxQuads: number, indexAttr: THREE.BufferAttribute, material: THREE.ShaderMaterial, renderOrder: number) {
    this.maxQuads = maxQuads;
    this.posArr = new Float32Array(maxQuads * 4 * 3);
    this.uvArr = new Float32Array(maxQuads * 4 * 2);
    this.colArr = new Float32Array(maxQuads * 4 * 4);
    this.modeArr = new Float32Array(maxQuads * 4);
    this.posAttr = new THREE.BufferAttribute(this.posArr, 3);
    this.uvAttr = new THREE.BufferAttribute(this.uvArr, 2);
    this.colAttr = new THREE.BufferAttribute(this.colArr, 4);
    this.modeAttr = new THREE.BufferAttribute(this.modeArr, 1);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);
    this.modeAttr.setUsage(THREE.DynamicDrawUsage);

    // Pre-fill constant local corner coordinates (-1..+1) once
    for (let i = 0; i < maxQuads; i++) {
      const o = i * 8;
      this.uvArr[o] = -1;
      this.uvArr[o + 1] = 1;
      this.uvArr[o + 2] = 1;
      this.uvArr[o + 3] = 1;
      this.uvArr[o + 4] = 1;
      this.uvArr[o + 5] = -1;
      this.uvArr[o + 6] = -1;
      this.uvArr[o + 7] = -1;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", this.posAttr);
    geom.setAttribute("uv", this.uvAttr);
    geom.setAttribute("aColor", this.colAttr);
    geom.setAttribute("aMode", this.modeAttr);
    geom.setIndex(indexAttr);
    geom.setDrawRange(0, 0);

    this.mesh = new THREE.Mesh(geom, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
  }

  reset(): void {
    this.count = 0;
  }

  getCount(): number {
    return this.count;
  }

  pushQuad(
    wx: number,
    wy: number,
    wz: number,
    w: number,
    h: number,
    simRot: number,
    r: number,
    g: number,
    b: number,
    a: number,
    mode: number,
  ): void {
    if (this.count >= this.maxQuads) return;
    const hw = w * 0.5;
    const hh = h * 0.5;
    const rot = -simRot;
    const cos = rot === 0 ? 1 : Math.cos(rot);
    const sin = rot === 0 ? 0 : Math.sin(rot);
    let p = this.count * 12;
    let c = this.count * 16;
    let m = this.count * 4;

    this.posArr[p++] = wx - hw * cos - hh * sin;
    this.posArr[p++] = wy - hw * sin + hh * cos;
    this.posArr[p++] = wz;
    this.posArr[p++] = wx + hw * cos - hh * sin;
    this.posArr[p++] = wy + hw * sin + hh * cos;
    this.posArr[p++] = wz;
    this.posArr[p++] = wx + hw * cos + hh * sin;
    this.posArr[p++] = wy + hw * sin - hh * cos;
    this.posArr[p++] = wz;
    this.posArr[p++] = wx - hw * cos + hh * sin;
    this.posArr[p++] = wy - hw * sin - hh * cos;
    this.posArr[p++] = wz;

    for (let k = 0; k < 4; k++) {
      this.colArr[c++] = r;
      this.colArr[c++] = g;
      this.colArr[c++] = b;
      this.colArr[c++] = a;
      this.modeArr[m++] = mode;
    }
    this.count += 1;
  }

  pushSegment(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    wz: number,
    thickness: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 0.001) return;
    this.pushQuad((x0 + x1) * 0.5, (y0 + y1) * 0.5, wz, len, thickness, -Math.atan2(dy, dx), r, g, b, a, PARTICLE_SOLID);
  }

  pushGlowStroke(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    wz: number,
    coreW: number,
    gr: number,
    gg: number,
    gb: number,
    cr: number,
    cg: number,
    cb: number,
    alpha: number,
  ): void {
    this.pushSegment(x0, y0, x1, y1, wz, coreW * 2.9, gr, gg, gb, alpha * 0.28);
    this.pushSegment(x0, y0, x1, y1, wz + 0.004, coreW * 1.65, gr, gg, gb, alpha * 0.56);
    this.pushSegment(x0, y0, x1, y1, wz + 0.008, coreW, cr, cg, cb, alpha);
  }

  pushBar(wx: number, wy: number, wz: number, w: number, h: number, ratio: number, r: number, g: number, b: number): void {
    const clamped = clamp(ratio, 0, 1);
    this.pushQuad(wx, wy, wz, w + 0.14, h + 0.12, 0, 0.03, 0.08, 0.14, 0.88, PARTICLE_SOLID);
    const fillW = w * clamped;
    if (fillW > 0.01) {
      this.pushQuad(wx - (w - fillW) * 0.5, wy, wz + 0.005, fillW, h, 0, r, g, b, 0.96, PARTICLE_SOLID);
      this.pushQuad(wx - (w - fillW) * 0.5, wy + h * 0.24, wz + 0.008, fillW, h * 0.34, 0, 1, 1, 1, 0.24, PARTICLE_SOLID);
    }
  }

  commit(): void {
    const geom = this.mesh.geometry;
    geom.setDrawRange(0, this.count * 6);
    this.mesh.visible = this.count > 0;
    if (this.count <= 0) return;
    this.posAttr.clearUpdateRanges();
    this.posAttr.addUpdateRange(0, this.count * 12);
    this.posAttr.needsUpdate = true;
    this.colAttr.clearUpdateRanges();
    this.colAttr.addUpdateRange(0, this.count * 16);
    this.colAttr.needsUpdate = true;
    this.modeAttr.clearUpdateRanges();
    this.modeAttr.addUpdateRange(0, this.count * 4);
    this.modeAttr.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
  }
}

interface TerrainColorBand {
  readonly top: RGBTuple;
  readonly bevelTop: RGBTuple;
  readonly side: RGBTuple;
  readonly innerSide: RGBTuple;
  readonly bot: RGBTuple;
}

const BAND_SHALLOW: TerrainColorBand = {
  top: makeLinearRgb(0.97, 0.91, 0.74),      // bright sunlit cream-sand limestone shelf cap
  bevelTop: makeLinearRgb(0.86, 0.83, 0.67), // sunlit cream bevel highlight lip
  side: makeLinearRgb(0.12, 0.33, 0.41),     // weathered deep-teal vertical rock face
  innerSide: makeLinearRgb(0.20, 0.45, 0.52), // slightly brighter inner canyon wall showing perspective
  bot: makeLinearRgb(0.03, 0.10, 0.15),      // dark shadowed overhang underside
};

const BAND_MEDIUM: TerrainColorBand = {
  top: makeLinearRgb(0.62, 0.74, 0.70),      // pale cool silt-limestone cap
  bevelTop: makeLinearRgb(0.44, 0.58, 0.58), // beveled slate-teal shoulder highlight
  side: makeLinearRgb(0.10, 0.25, 0.32),     // moody deep petrol-teal vertical rock
  innerSide: makeLinearRgb(0.14, 0.33, 0.40),
  bot: makeLinearRgb(0.02, 0.06, 0.10),      // deep brooding overhang shadow
};

const BAND_DEEP: TerrainColorBand = {
  top: makeLinearRgb(0.20, 0.31, 0.41),      // slate-indigo abyssal terrace cap (catches SpotLight)
  bevelTop: makeLinearRgb(0.14, 0.23, 0.31),
  side: makeLinearRgb(0.07, 0.13, 0.20),     // dark charcoal-blue basalt face
  innerSide: makeLinearRgb(0.10, 0.18, 0.26),
  bot: makeLinearRgb(0.02, 0.05, 0.09),      // obsidian soffit
};

function sampleTerrainBand(depthMeters: number, jitter: number): TerrainColorBand {
  const tMed = smoothstep(38, 62, depthMeters);
  const tDeep = smoothstep(112, 142, depthMeters);
  const mixBand = (a: TerrainColorBand, b: TerrainColorBand, t: number): TerrainColorBand => ({
    top: lerpRgb(a.top, b.top, t),
    bevelTop: lerpRgb(a.bevelTop, b.bevelTop, t),
    side: lerpRgb(a.side, b.side, t),
    innerSide: lerpRgb(a.innerSide, b.innerSide, t),
    bot: lerpRgb(a.bot, b.bot, t),
  });
  const base = mixBand(mixBand(BAND_SHALLOW, BAND_MEDIUM, tMed), BAND_DEEP, tDeep);
  return {
    top: scaleRgb(base.top, 0.94 + jitter * 0.12),
    bevelTop: scaleRgb(base.bevelTop, 0.93 + jitter * 0.14),
    side: scaleRgb(base.side, 0.88 + jitter * 0.22),
    innerSide: scaleRgb(base.innerSide, 0.90 + jitter * 0.20),
    bot: scaleRgb(base.bot, 0.88 + jitter * 0.18),
  };
}

/** One static pixel-art billboard decal placement (bottom-center anchored). */
interface DecalItem {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** world height (width follows the painted aspect) */
  readonly h: number;
  readonly flip?: boolean;
  readonly r?: number;
  readonly g?: number;
  readonly b?: number;
  /** 0..1 atmospheric haze toward the material haze color */
  readonly haze?: number;
  readonly sway?: number;
}

/** [decal name, min height, max height, sway amplitude] */
type ReefSpec = readonly [string, number, number, number];

const REEF_SHALLOW: readonly ReefSpec[] = [
  ["fan_red", 1.5, 2.3, 0.05],
  ["fan_violet", 1.3, 2.0, 0.05],
  ["fan_ochre", 1.2, 1.8, 0.05],
  ["anemone_teal", 0.75, 1.05, 0.1],
  ["anemone_pink", 0.7, 0.95, 0.1],
  ["grass_a", 1.0, 1.7, 0.16],
  ["grass_b", 0.8, 1.2, 0.16],
  ["plate_ochre", 0.95, 1.45, 0],
  ["plate_teal", 0.85, 1.3, 0],
  ["branch_teal", 1.0, 1.5, 0.02],
  ["branch_red", 0.9, 1.4, 0.02],
  ["sponge_ochre", 1.0, 1.5, 0],
  ["brain", 0.55, 0.8, 0],
];
const REEF_MEDIUM: readonly ReefSpec[] = [
  ["fan_violet", 1.5, 2.4, 0.04],
  ["fan_red", 1.4, 2.1, 0.04],
  ["plate_teal", 1.0, 1.5, 0],
  ["plate_ochre", 0.9, 1.3, 0],
  ["grass_b", 1.0, 1.5, 0.14],
  ["sponge_violet", 1.3, 2.0, 0],
  ["anemone_teal", 0.8, 1.1, 0.1],
  ["branch_teal", 1.0, 1.5, 0.02],
  ["boulder", 0.6, 0.95, 0],
];
const REEF_DEEP: readonly ReefSpec[] = [
  ["sponge_violet", 1.1, 1.8, 0],
  ["boulder", 0.6, 1.0, 0],
  ["anemone_teal", 0.7, 1.0, 0.08],
  ["boulder", 0.5, 0.8, 0],
  ["grass_b", 0.6, 0.9, 0.1],
  ["fan_violet", 1.1, 1.6, 0.03],
];

/**
 * Crowd a shelf rim with pixel-art reef flora billboards in three receding rows
 * (small front tufts, mid fans/plates, larger back silhouettes).
 */
function scatterReef(
  out: DecalItem[],
  set: readonly ReefSpec[],
  x0: number,
  x1: number,
  y: number,
  zFront: number,
  zBackLimit: number,
  seed: number,
  r: number,
  g: number,
  b: number,
  hScale = 1,
  spacing = 1,
): void {
  let i = 0;
  for (let x = x0; x < x1; i++) {
    const hk = hashDet(seed, i, 7);
    const spec = set[Math.floor(hk * set.length) % set.length]!;
    const hv = hashDet(seed, i, 9);
    const row = i % 3;
    const rel = row === 0 ? -hv * 0.55 : row === 1 ? -0.75 - hv * 1.1 : -2.1 - hv * 2.6;
    const z = Math.max(zBackLimit, zFront + rel);
    const scale = row === 2 ? 1.3 : row === 1 ? 1.08 : 0.86;
    out.push({
      name: spec[0],
      x: x + (hashDet(seed, i, 11) - 0.5) * 0.3,
      y: y - 0.06,
      z,
      h: (spec[1] + (spec[2] - spec[1]) * hv) * scale * hScale,
      flip: hashDet(seed, i, 13) > 0.5,
      r,
      g,
      b,
      sway: spec[3],
    });
    x += (0.42 + hashDet(seed, i, 17) * 0.5) * spacing;
  }
}

/** Bake a list of decal placements into one static instanced billboard mesh (build-time only). */
function buildDecalMesh(atlas: DecalAtlas, mat: THREE.ShaderMaterial, items: readonly DecalItem[], renderOrder = 0): THREE.InstancedMesh | null {
  const valid = items.filter((it) => atlas.rects.has(it.name));
  if (valid.length === 0) return null;
  const n = valid.length;
  const geom = createDecalQuadGeometry();
  const rect = new Float32Array(n * 4);
  const tint = new Float32Array(n * 4);
  const sway = new Float32Array(n * 2);
  const mesh = new THREE.InstancedMesh(geom, mat, n);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < n; i++) {
    const it = valid[i]!;
    const r = atlas.rects.get(it.name)!;
    const w = it.h * r.aspect;
    m4.makeScale(it.flip ? -w : w, it.h, 1);
    m4.setPosition(it.x, it.y, it.z);
    mesh.setMatrixAt(i, m4);
    rect[i * 4] = r.u0;
    rect[i * 4 + 1] = r.v0;
    rect[i * 4 + 2] = r.u1;
    rect[i * 4 + 3] = r.v1;
    tint[i * 4] = it.r ?? 1;
    tint[i * 4 + 1] = it.g ?? 1;
    tint[i * 4 + 2] = it.b ?? 1;
    tint[i * 4 + 3] = it.haze ?? 0;
    sway[i * 2] = it.sway ?? 0;
    sway[i * 2 + 1] = (it.x * 1.7 + it.y * 0.6) % 6.283;
  }
  geom.setAttribute("aRect", new THREE.InstancedBufferAttribute(rect, 4));
  geom.setAttribute("aTint", new THREE.InstancedBufferAttribute(tint, 4));
  geom.setAttribute("aSway", new THREE.InstancedBufferAttribute(sway, 2));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  mesh.userData["sharedMat"] = true;
  return mesh;
}

function disposeObjectTree(group: THREE.Object3D): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh || obj instanceof THREE.Line) {
      if (obj.userData["sharedGeom"] !== true) {
        obj.geometry.dispose();
      }
      if (obj.userData["sharedMat"] !== true) {
        if (Array.isArray(obj.material)) {
          for (const m of obj.material) m.dispose();
        } else {
          obj.material.dispose();
        }
      }
    }
  });
}

export class WebGL2DiverRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext | null;
  private readonly threeRenderer: THREE.WebGLRenderer | null;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly aimCamera: THREE.PerspectiveCamera;
  private readonly vfx = new ParticlesAndVfx();

  // Primary isolated scenes sharing one WebGL2 context
  private readonly oceanScene: THREE.Scene;
  private readonly oceanFog: THREE.FogExp2;
  private readonly sushiScene: THREE.Scene;
  private readonly dynamicOverlay = new THREE.Group();

  // Shared procedural textures & reusable geometries/materials
  private readonly rockTex: THREE.DataTexture;
  private readonly sandTex: THREE.DataTexture;
  private readonly woodTex: THREE.DataTexture;
  private readonly plateCoralGeom: THREE.BufferGeometry;
  private readonly clusterCoralGeom: THREE.BufferGeometry;
  private readonly tubeSpongeGeom: THREE.BufferGeometry;
  private readonly kelpGeom: THREE.BufferGeometry;
  private readonly rockColumnGeom: THREE.BufferGeometry;
  private readonly pebbleGeom: THREE.BufferGeometry;

  private readonly topCapUniforms: TopCapCausticUniforms;
  private readonly topCapMat: THREE.MeshLambertMaterial;
  private readonly sideRockMat: THREE.MeshLambertMaterial;
  private readonly botRockMat: THREE.MeshLambertMaterial;
  private readonly bgRockMat: THREE.MeshLambertMaterial;
  private readonly bgArchMat: THREE.MeshLambertMaterial;
  private readonly reefCoralMat: THREE.MeshLambertMaterial;
  private readonly abyssSpongeMat: THREE.MeshBasicMaterial;
  private readonly kelpMat: THREE.ShaderMaterial;
  // Blue Hole living background: terraced canyon walls, bracket corals, fish schools, god-rays, motes
  private readonly canyonTerraceMat: THREE.ShaderMaterial;
  private readonly bracketCoralGeom: THREE.BufferGeometry;
  private readonly schoolFishGeom: THREE.BufferGeometry;
  private readonly fishSchoolMat: THREE.ShaderMaterial;
  private readonly godRayMat: THREE.ShaderMaterial;
  private readonly godRayGroup = new THREE.Group();
  private readonly moteFieldMat: THREE.ShaderMaterial;
  private readonly moteField: THREE.InstancedMesh;

  // Pixel-art billboard decals: reef flora (fogged), surface skyline (sky haze), sushi bar props
  private readonly decalAtlas: DecalAtlas;
  private readonly reefDecalMat: THREE.ShaderMaterial;
  private readonly skyDecalMat: THREE.ShaderMaterial;
  private readonly sushiDecalMat: THREE.ShaderMaterial;
  private readonly lanternUniform: THREE.Vector4[];

  // Dynamic backdrop, ocean surface, headlamp, and sprite/prim batches
  private readonly oceanBackdrop: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly oceanBackdropMat: THREE.ShaderMaterial;
  private readonly oceanSurface: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly oceanSurfaceMat: THREE.ShaderMaterial;
  private readonly oceanHemi: THREE.HemisphereLight;
  private readonly oceanSun: THREE.DirectionalLight;
  private readonly oceanFill: THREE.DirectionalLight;
  private readonly headlampSpot: THREE.SpotLight;
  private readonly headlampTarget: THREE.Object3D;
  private readonly headlampCone: THREE.Mesh<THREE.ConeGeometry, THREE.ShaderMaterial>;
  private readonly headlampConeMat: THREE.ShaderMaterial;

  private readonly boatGroup: THREE.Group;
  private readonly boatPennant: THREE.Mesh;
  private readonly horizonCliffsGroup: THREE.Group;
  private readonly surfaceLedgesGroup: THREE.Group;
  private readonly diveTerrainGroup = new THREE.Group();

  // Open-air moonlit night sushi bar dynamic elements
  private readonly nightBayBackdrop: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly nightBayBackdropMat: THREE.ShaderMaterial;
  private readonly nightBayWaterMat: THREE.ShaderMaterial;
  private readonly sushiLanterns: THREE.Group[] = [];
  private readonly sushiLanternLights: THREE.PointLight[] = [];
  private readonly sushiStools: THREE.Group[] = [];
  private readonly sushiPlaceSettings: THREE.Group[] = [];
  private readonly sushiPassRunner: THREE.Mesh;
  private readonly sushiLeftHood: THREE.Group;
  private readonly sushiDisplayCase: THREE.Group;
  private readonly sushiTrashHamper: THREE.Group;
  private readonly sushiNeonAquaMat: THREE.MeshBasicMaterial;
  private readonly sushiNeonCoralMat: THREE.MeshBasicMaterial;
  private readonly sushiNeonLight: THREE.PointLight;

  // Pixel-art atlas DataTexture & pre-allocated zero-subarray draw batches
  private atlas: SpriteAtlasData;
  private readonly atlasTex: THREE.DataTexture;
  private readonly sharedQuadIndex: THREE.BufferAttribute;
  private readonly spriteMat: THREE.ShaderMaterial;
  private readonly primMat: THREE.ShaderMaterial;
  private readonly primBack: PrimBatch3D;
  private readonly spriteMain: SpriteBatch3D;
  private readonly primFore: PrimBatch3D;
  private readonly spriteFront: SpriteBatch3D;
  // Palette-swapped sushi patrons (8 looks) drawn from their own small atlas, sharing the sprite uniforms
  private readonly patronTex: THREE.DataTexture;
  private readonly patronMat: THREE.ShaderMaterial;
  private readonly patronBatch: SpriteBatch3D;
  private patronVariants: ReadonlyArray<readonly AtlasFrameRect[]> = [];
  // Clean-room raster pixel-art human cast sheet (async THREE.Texture, instant procedural fallback, Custom Pack priority)
  private readonly baseCastKeyHashes = new Map<string, number>();
  private readonly customOverriddenCastKeys = new Set<string>();
  private readonly customerCastSlots = new Map<number, number>();
  private readonly castTex: THREE.Texture;
  private readonly castMat: THREE.ShaderMaterial;
  private readonly castBackBatch: SpriteBatch3D;
  private readonly castForeBatch: SpriteBatch3D;
  private castLoaded = false;
  private castImage: HTMLImageElement | null = null;
  private serverWalkPhase = 0;
  private disposed = false;

  // Scratch vectors/colors (zero per-frame heap allocation)
  private readonly projScratch = new THREE.Vector3();
  private readonly rayOriginScratch = new THREE.Vector3();
  private readonly rayTargetScratch = new THREE.Vector3();
  private readonly rayDirScratch = new THREE.Vector3();
  private readonly aimPlaneOut = { x: 0, y: 0 };
  private readonly aimDirOut = { x: 1, y: 0 };
  private readonly tmpFogCol = new THREE.Color();
  private readonly tmpTopCol = new THREE.Color();
  private readonly tmpBotCol = new THREE.Color();
  private readonly tmpHemiSky = new THREE.Color();
  private readonly tmpHemiGnd = new THREE.Color();
  private readonly tmpSunCol = new THREE.Color();
  private readonly tmpCausticCol = new THREE.Color();

  // HD-2D post pipeline (off-screen display-referred HDR scene buffer -> soft bloom -> filmic grade)
  private readonly postScene = new THREE.Scene();
  private readonly postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly postQuad: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly postBrightMat: THREE.ShaderMaterial;
  private readonly postBlurMat: THREE.ShaderMaterial;
  private readonly postCompositeMat: THREE.ShaderMaterial;
  private readonly sceneRT: THREE.WebGLRenderTarget;
  private readonly bloomRTs: readonly THREE.WebGLRenderTarget[];
  private postEnabled = false;
  /** 0..1 headlamp volumetric beam gate (visor rim-glow only in Medium Depth, full cone in the Depths). */
  private lampBeam = 0;
  private postW = 0;
  private postH = 0;

  // Terrain cache key
  private cachedTerrainObstacles: readonly RenderObstacleBox[] | null = null;
  private cachedTerrainSeed = -1;
  private cachedWorldHalf = 30;
  private cachedMaxDepth = 260;

  // Camera tracking & screen anchor state
  private camX = 0;
  private camY = -0.8; // stored in sim Y-down coordinates for seamless smoothing
  private camZ = SURFACE_CAMERA_Z;
  private halfW = 14.5;
  private halfH = 8.2;
  private animTime = 0;
  private diverScreenX = 0.5;
  private diverScreenY = 0.5;
  private lastDiverSimX = 0;
  private lastDiverSimY = 1.5;
  private lastRenderedDiverX = 0;
  private lastRenderedDiverY = 1.5;
  private lastCameraMode: AdaptiveCameraMode = "surface";
  private lastRenderAspect = CAMERA_REF_ASPECT;
  private lastBossCameraActive = false;
  private widthPx = 1280;
  private heightPx = 720;

  constructor(canvas: HTMLCanvasElement, initialAtlas: SpriteAtlasData) {
    this.canvas = canvas;
    this.atlas = initialAtlas;
    const rawGl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: true,
      depth: true,
      stencil: false,
      powerPreference: "high-performance",
      premultipliedAlpha: false,
    });
    this.gl = rawGl;

    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, CAMERA_REF_ASPECT, 0.5, 220);
    this.camera.position.set(0, 1.4, SURFACE_CAMERA_Z);
    this.aimCamera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, CAMERA_REF_ASPECT, 0.5, 220);
    this.aimCamera.position.set(0, 1.4, SURFACE_CAMERA_Z);
    this.aimCamera.updateMatrixWorld();

    // Procedural repeating surface textures
    this.rockTex = createRockWallTexture();
    this.sandTex = createSandyCapTexture();
    this.woodTex = createWoodPlankTexture();

    // Shared procedural 3D reef & background rock geometries
    this.plateCoralGeom = createPlateCoralGeometry();
    this.clusterCoralGeom = createCoralClusterGeometry();
    this.tubeSpongeGeom = createTubeSpongeGeometry();
    this.kelpGeom = createKelpFrondGeometry();
    this.rockColumnGeom = createRockColumnGeometry();
    this.pebbleGeom = createPebbleGeometry();

    this.topCapUniforms = {
      uTime: { value: 0 },
      uCausticStrength: { value: 1 },
      uCausticColor: { value: new THREE.Color("#f3f8da") },
    };
    this.topCapMat = createTopCapRockMaterial(this.sandTex, this.topCapUniforms);
    this.sideRockMat = new THREE.MeshLambertMaterial({ map: this.rockTex, vertexColors: true });
    this.botRockMat = new THREE.MeshLambertMaterial({ map: this.rockTex, vertexColors: true });
    this.bgRockMat = new THREE.MeshLambertMaterial({ map: this.rockTex, color: 0xffffff });
    this.bgArchMat = new THREE.MeshLambertMaterial({ map: this.rockTex, vertexColors: true });
    this.reefCoralMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.abyssSpongeMat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: true });
    this.kelpMat = createKelpMaterial();
    this.canyonTerraceMat = createCanyonTerraceMaterial();
    this.bracketCoralGeom = createBracketCoralGeometry();
    this.schoolFishGeom = createSchoolFishGeometry();
    this.fishSchoolMat = createFishSchoolMaterial();
    this.godRayMat = createGodRayMaterial();
    this.moteFieldMat = createMoteFieldMaterial();
    {
      // Static diagonal sunbeam sheets layered through the sunlit water column behind the play plane
      const rayGeom = new THREE.PlaneGeometry(120, 84);
      const rayZ = [-4.5, -10.5, -17.5];
      for (let i = 0; i < rayZ.length; i++) {
        const ray = new THREE.Mesh(rayGeom, this.godRayMat);
        ray.position.set(0, -42, rayZ[i]!);
        ray.renderOrder = 3;
        ray.frustumCulled = false;
        this.godRayGroup.add(ray);
      }
      // Camera-wrapped plankton / marine-snow mote field (GPU drift, zero CPU per frame)
      const moteCount = 520;
      const moteGeom = new THREE.PlaneGeometry(1, 1);
      const moteData = new Float32Array(moteCount * 4);
      for (let i = 0; i < moteCount; i++) {
        moteData[i * 4] = hashDet(i, 1, 77);
        moteData[i * 4 + 1] = hashDet(i, 2, 77);
        moteData[i * 4 + 2] = hashDet(i, 3, 77);
        moteData[i * 4 + 3] = hashDet(i, 4, 77);
      }
      moteGeom.setAttribute("aMote", new THREE.InstancedBufferAttribute(moteData, 4));
      this.moteField = new THREE.InstancedMesh(moteGeom, this.moteFieldMat, moteCount);
      this.moteField.frustumCulled = false;
      this.moteField.renderOrder = 4;
    }
    // Hand-painted 16-bit diorama look: world-texel dithered, posterized, hue-shifted lighting
    applyPixelDiorama(this.topCapMat, { texelsPerUnit: 9, levels: 7, strength: 0.8 });
    applyPixelDiorama(this.sideRockMat, { texelsPerUnit: 9, levels: 6, strength: 0.9 });
    applyPixelDiorama(this.botRockMat, { texelsPerUnit: 9, levels: 5, strength: 0.9 });
    applyPixelDiorama(this.bgRockMat, { texelsPerUnit: 5, levels: 5, strength: 0.9 });

    this.decalAtlas = createDecalAtlas();
    this.reefDecalMat = createDecalMaterial(this.decalAtlas.texture);
    this.skyDecalMat = createDecalMaterial(this.decalAtlas.texture);
    this.sushiDecalMat = createDecalMaterial(this.decalAtlas.texture);

    // Crisp NEAREST pixel-art DataTexture (flipY = false matches top-down atlas UVs)
    this.atlasTex = new THREE.DataTexture(
      new Uint8Array(initialAtlas.pixels.buffer, initialAtlas.pixels.byteOffset, initialAtlas.pixels.byteLength),
      initialAtlas.width,
      initialAtlas.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    this.atlasTex.flipY = false;
    this.atlasTex.minFilter = THREE.NearestFilter;
    this.atlasTex.magFilter = THREE.NearestFilter;
    this.atlasTex.wrapS = THREE.ClampToEdgeWrapping;
    this.atlasTex.wrapT = THREE.ClampToEdgeWrapping;
    this.atlasTex.generateMipmaps = false;
    this.atlasTex.unpackAlignment = 1;
    this.atlasTex.colorSpace = THREE.NoColorSpace;
    this.atlasTex.needsUpdate = true;

    this.sharedQuadIndex = buildSharedQuadIndexBuffer(2560);
    this.spriteMat = createSpriteBatchMaterial(this.atlasTex);
    this.lanternUniform = this.spriteMat.uniforms["uLanterns"]!.value as THREE.Vector4[];
    this.primMat = createPrimBatchMaterial();
    this.primBack = new PrimBatch3D(1800, this.sharedQuadIndex, this.primMat, 10);
    this.spriteMain = new SpriteBatch3D(1200, this.sharedQuadIndex, this.spriteMat, 20);
    this.primFore = new PrimBatch3D(2400, this.sharedQuadIndex, this.primMat, 30);
    this.spriteFront = new SpriteBatch3D(256, this.sharedQuadIndex, this.spriteMat, 40);
    this.patronTex = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.patronTex.flipY = false;
    this.patronTex.minFilter = THREE.NearestFilter;
    this.patronTex.magFilter = THREE.NearestFilter;
    this.patronTex.generateMipmaps = false;
    this.patronTex.unpackAlignment = 1;
    this.patronTex.colorSpace = THREE.NoColorSpace;
    this.patronMat = createSpriteBatchMaterial(this.patronTex);
    // Share every per-frame sprite uniform object (fog, rim, lanterns, scene mode) except the atlas binding
    for (const key of Object.keys(this.spriteMat.uniforms)) {
      if (key === "uAtlas" || key === "uTexel") continue;
      this.patronMat.uniforms[key] = this.spriteMat.uniforms[key]!;
    }
    this.patronBatch = new SpriteBatch3D(48, this.sharedQuadIndex, this.patronMat, 21);
    this.rebuildPatronAtlas(initialAtlas);
    for (let i = 0; i < CAST_OVERRIDE_KEYS.length; i++) {
      const key = CAST_OVERRIDE_KEYS[i]!;
      this.baseCastKeyHashes.set(key, hashAtlasKeyPixels(initialAtlas, key));
    }
    this.castTex = new THREE.Texture();
    this.castTex.flipY = false;
    this.castTex.minFilter = THREE.NearestFilter;
    this.castTex.magFilter = THREE.NearestFilter;
    this.castTex.wrapS = THREE.ClampToEdgeWrapping;
    this.castTex.wrapT = THREE.ClampToEdgeWrapping;
    this.castTex.generateMipmaps = false;
    this.castTex.colorSpace = THREE.SRGBColorSpace;
    this.castMat = createSpriteBatchMaterial(this.castTex);
    (this.castMat.uniforms["uTexel"]!.value as THREE.Vector2).set(1 / CAST_SHEET_WIDTH, 1 / CAST_SHEET_HEIGHT);
    this.castMat.uniforms["uLinearAtlas"]!.value = 1.0;
    for (const key of Object.keys(this.spriteMat.uniforms)) {
      if (key === "uAtlas" || key === "uTexel" || key === "uLinearAtlas") continue;
      this.castMat.uniforms[key] = this.spriteMat.uniforms[key]!;
    }
    this.castBackBatch = new SpriteBatch3D(48, this.sharedQuadIndex, this.castMat, 19);
    this.castForeBatch = new SpriteBatch3D(16, this.sharedQuadIndex, this.castMat, 22);
    this.loadCastSheetAsync();
    this.dynamicOverlay.add(
      this.primBack.mesh,
      this.castBackBatch.mesh,
      this.spriteMain.mesh,
      this.patronBatch.mesh,
      this.castForeBatch.mesh,
      this.primFore.mesh,
      this.spriteFront.mesh,
    );

    // ---- Build Ocean / Surface / Dive Scene ----
    this.oceanScene = new THREE.Scene();
    this.oceanFog = new THREE.FogExp2(COL_SHALLOW_MID.getHex(), 0.0165);
    this.oceanScene.fog = this.oceanFog;
    this.oceanScene.background = COL_SHALLOW_MID.clone();

    this.oceanBackdropMat = createOceanBackdropMaterial();
    this.oceanBackdrop = new THREE.Mesh(new THREE.PlaneGeometry(340, 190, 1, 1), this.oceanBackdropMat);
    this.oceanBackdrop.position.set(0, 0, -64);
    this.oceanBackdrop.renderOrder = -20;
    this.oceanScene.add(this.oceanBackdrop);

    this.oceanSurfaceMat = createOceanSurfaceMaterial();
    const surfGeom = new THREE.PlaneGeometry(200, 74, 72, 32);
    surfGeom.rotateX(-Math.PI * 0.5);
    this.oceanSurface = new THREE.Mesh(surfGeom, this.oceanSurfaceMat);
    this.oceanSurface.position.set(0, 0, -29);
    this.oceanSurface.renderOrder = 14;
    this.oceanScene.add(this.oceanSurface);

    this.oceanHemi = new THREE.HemisphereLight(COL_HEMI_SKY_SHALLOW, COL_HEMI_GND_SHALLOW, 1.35);
    this.oceanScene.add(this.oceanHemi);

    this.oceanSun = new THREE.DirectionalLight(COL_SUN_SHALLOW, 1.75);
    this.oceanSun.position.set(-14, 38, 18);
    this.oceanScene.add(this.oceanSun);

    this.oceanFill = new THREE.DirectionalLight("#78bfd0", 0.34);
    this.oceanFill.position.set(16, 4, 24);
    this.oceanScene.add(this.oceanFill);

    // Real 3D SpotLight diver headlamp + feathered Fresnel volumetric cone below 130m
    this.headlampSpot = new THREE.SpotLight("#ffe9b8", 0, 48, 0.56, 0.68, 0.35);
    this.headlampTarget = new THREE.Object3D();
    this.headlampSpot.target = this.headlampTarget;
    this.oceanScene.add(this.headlampSpot, this.headlampTarget);

    this.headlampConeMat = createHeadlampConeMaterial();
    const coneGeom = new THREE.ConeGeometry(5.6, 20.5, 28, 1, true);
    this.headlampCone = new THREE.Mesh(coneGeom, this.headlampConeMat);
    this.headlampCone.visible = false;
    this.headlampCone.renderOrder = 26;
    this.oceanScene.add(this.headlampCone);

    this.horizonCliffsGroup = this.buildHorizonCliffs();
    this.oceanScene.add(this.horizonCliffsGroup);

    const builtBoat = this.buildDiveBoat();
    this.boatGroup = builtBoat.group;
    this.boatPennant = builtBoat.pennant;
    this.oceanScene.add(this.boatGroup);

    this.surfaceLedgesGroup = this.buildSurfaceLagoonLedges();
    this.oceanScene.add(this.surfaceLedgesGroup);
    this.oceanScene.add(this.diveTerrainGroup);
    this.godRayGroup.visible = false;
    this.moteField.visible = false;
    this.oceanScene.add(this.godRayGroup);
    this.oceanScene.add(this.moteField);
    this.oceanScene.add(this.dynamicOverlay);

    // ---- Build Open-Air Moonlit Night Sushi Bar Scene ----
    this.sushiScene = new THREE.Scene();
    this.sushiScene.background = COL_SUSHI_BG.clone();
    this.sushiScene.fog = new THREE.FogExp2(0x0c1b2e, 0.0085);

    this.nightBayBackdropMat = createNightBayBackdropMaterial();
    this.nightBayBackdrop = new THREE.Mesh(new THREE.PlaneGeometry(210, 130), this.nightBayBackdropMat);
    this.nightBayBackdrop.position.set(0, 12.0, -46);
    this.nightBayBackdrop.renderOrder = -20;
    this.sushiScene.add(this.nightBayBackdrop);

    this.nightBayWaterMat = createNightBayWaterMaterial();
    const bayGeom = new THREE.PlaneGeometry(140, 44);
    bayGeom.rotateX(-Math.PI * 0.5);
    const bayMesh = new THREE.Mesh(bayGeom, this.nightBayWaterMat);
    bayMesh.position.set(0, -0.55, -25.2);
    this.sushiScene.add(bayMesh);

    const builtSushi = this.buildSushiBarArchitecture();
    this.sushiPassRunner = builtSushi.passRunner;
    this.sushiLeftHood = builtSushi.leftHood;
    this.sushiDisplayCase = builtSushi.displayCase;
    this.sushiTrashHamper = builtSushi.trashHamper;
    this.sushiNeonAquaMat = builtSushi.neonAquaMat;
    this.sushiNeonCoralMat = builtSushi.neonCoralMat;
    this.sushiNeonLight = builtSushi.neonLight;

    // Post pipeline objects (GPU storage is only allocated lazily on first sized render)
    this.postBrightMat = createBloomBrightMaterial();
    this.postBlurMat = createBloomBlurMaterial();
    this.postCompositeMat = createPostCompositeMaterial();
    this.postQuad = new THREE.Mesh(createFullscreenTriangleGeometry(), this.postCompositeMat);
    this.postQuad.frustumCulled = false;
    this.postScene.add(this.postQuad);
    const rtOpts = {
      depthBuffer: false,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      colorSpace: THREE.NoColorSpace,
    } as const;
    this.sceneRT = new THREE.WebGLRenderTarget(1, 1, { ...rtOpts, depthBuffer: true, samples: 4 });
    this.bloomRTs = [
      new THREE.WebGLRenderTarget(1, 1, rtOpts),
      new THREE.WebGLRenderTarget(1, 1, rtOpts),
      new THREE.WebGLRenderTarget(1, 1, rtOpts),
      new THREE.WebGLRenderTarget(1, 1, rtOpts),
    ];

    if (supportsThreeWebGL2(rawGl)) {
      const tr = new THREE.WebGLRenderer({
        canvas,
        context: rawGl,
        alpha: false,
        antialias: true,
        depth: true,
        stencil: false,
        powerPreference: "high-performance",
        premultipliedAlpha: false,
      });
      tr.outputColorSpace = THREE.SRGBColorSpace;
      tr.toneMapping = THREE.NoToneMapping;
      tr.autoClear = true;
      this.threeRenderer = tr;
      // HDR headroom (values > 1 from emissive cores feed the bloom) when float targets are renderable
      const hdr = tr.extensions.has("EXT_color_buffer_float");
      const rtType = hdr ? THREE.HalfFloatType : THREE.UnsignedByteType;
      this.sceneRT.texture.type = rtType;
      for (const rt of this.bloomRTs) rt.texture.type = rtType;
      this.postEnabled = true;
    } else {
      this.threeRenderer = null;
    }

    // Every built-in material emits display-referred sRGB so it matches the custom shaders
    // inside the off-screen bloom buffer (identical output when drawing straight to screen).
    for (const m of [this.topCapMat, this.sideRockMat, this.botRockMat, this.bgRockMat, this.bgArchMat, this.reefCoralMat, this.abyssSpongeMat]) {
      applyDisplayEncoding(m);
    }
    this.encodeSceneMaterials(this.oceanScene);
    this.encodeSceneMaterials(this.sushiScene);
    if (this.postEnabled && this.sushiScene.background instanceof THREE.Color) {
      this.sushiScene.background.convertLinearToSRGB();
    }

    this.canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
    this.canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);
    this.resize();
  }

  private encodeSceneMaterials(root: THREE.Object3D): void {
    root.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (!mat) return;
      if (Array.isArray(mat)) {
        for (const m of mat) applyDisplayEncoding(m);
      } else {
        applyDisplayEncoding(mat);
      }
    });
  }

  /** (Re)size the off-screen scene buffer and the 1/4 + 1/8 resolution bloom octaves. */
  private ensurePostTargets(): void {
    const w = this.widthPx;
    const h = this.heightPx;
    if (w === this.postW && h === this.postH) return;
    this.postW = w;
    this.postH = h;
    this.sceneRT.setSize(w, h);
    const w4 = Math.max(1, Math.ceil(w / 4));
    const h4 = Math.max(1, Math.ceil(h / 4));
    const w8 = Math.max(1, Math.ceil(w / 8));
    const h8 = Math.max(1, Math.ceil(h / 8));
    this.bloomRTs[0]!.setSize(w4, h4);
    this.bloomRTs[1]!.setSize(w4, h4);
    this.bloomRTs[2]!.setSize(w8, h8);
    this.bloomRTs[3]!.setSize(w8, h8);
  }

  private runPostPass(tr: THREE.WebGLRenderer, mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.postQuad.material = mat;
    tr.setRenderTarget(target);
    tr.render(this.postScene, this.postCamera);
  }

  /** Render the active scene through the bloom + filmic grade chain (zero per-frame allocation). */
  private renderWithPost(tr: THREE.WebGLRenderer, scene: THREE.Scene): void {
    this.ensurePostTargets();
    const b0 = this.bloomRTs[0]!;
    const b1 = this.bloomRTs[1]!;
    const b2 = this.bloomRTs[2]!;
    const b3 = this.bloomRTs[3]!;
    tr.setRenderTarget(this.sceneRT);
    tr.render(scene, this.camera);

    const bu = this.postBrightMat.uniforms;
    bu["uSrc"]!.value = this.sceneRT.texture;
    (bu["uTexel"]!.value as THREE.Vector2).set(1 / this.postW, 1 / this.postH);
    this.runPostPass(tr, this.postBrightMat, b0);

    const lu = this.postBlurMat.uniforms;
    const dir = lu["uDir"]!.value as THREE.Vector2;
    lu["uSrc"]!.value = b0.texture;
    dir.set(1 / b0.width, 0);
    this.runPostPass(tr, this.postBlurMat, b1);
    lu["uSrc"]!.value = b1.texture;
    dir.set(0, 1 / b0.height);
    this.runPostPass(tr, this.postBlurMat, b0);
    // Second, wider octave at 1/8 resolution for the broad atmospheric halo
    lu["uSrc"]!.value = b0.texture;
    dir.set(1 / b0.width, 0);
    this.runPostPass(tr, this.postBlurMat, b2);
    lu["uSrc"]!.value = b2.texture;
    dir.set(1 / b2.width, 0);
    this.runPostPass(tr, this.postBlurMat, b3);
    lu["uSrc"]!.value = b3.texture;
    dir.set(0, 1 / b2.height);
    this.runPostPass(tr, this.postBlurMat, b2);

    const cu = this.postCompositeMat.uniforms;
    cu["uScene"]!.value = this.sceneRT.texture;
    cu["uBloomA"]!.value = b0.texture;
    cu["uBloomB"]!.value = b2.texture;
    cu["uAspect"]!.value = this.postW / Math.max(1, this.postH);
    this.runPostPass(tr, this.postCompositeMat, null);
  }

  /** Per-scene cinematic grade: warm sunlit surface, depth-graded ocean, amber izakaya night. */
  private updatePostGrade(isSushi: boolean, isDive: boolean, depth: number, isNightDive: boolean, sunStrength: number): void {
    const cu = this.postCompositeMat.uniforms;
    const bu = this.postBrightMat.uniforms;
    const tint = cu["uBloomTint"]!.value as THREE.Color;
    const lift = cu["uLift"]!.value as THREE.Color;
    const gain = cu["uGain"]!.value as THREE.Color;
    const vig = cu["uVignette"]!.value as THREE.Vector3;
    const vigCol = cu["uVignetteColor"]!.value as THREE.Color;
    if (isSushi) {
      bu["uThreshold"]!.value = 0.8;
      cu["uBloomStrength"]!.value = 0.8;
      tint.setRGB(1.0, 0.8, 0.56);
      cu["uExposure"]!.value = 1.04;
      cu["uContrast"]!.value = 1.06;
      cu["uSaturation"]!.value = 1.1;
      lift.setRGB(0.03, 0.012, 0.04);
      gain.setRGB(1.05, 0.99, 0.92);
      vig.set(0.5, 1.32, 0.5);
      vigCol.setRGB(0.16, 0.07, 0.1);
      return;
    }
    if (!isDive) {
      bu["uThreshold"]!.value = 0.76;
      cu["uBloomStrength"]!.value = 0.5 + 0.3 * sunStrength;
      tint.setRGB(1.0, 0.92, 0.74);
      cu["uExposure"]!.value = 1.03;
      cu["uContrast"]!.value = 1.06;
      cu["uSaturation"]!.value = 1.12;
      lift.setRGB(0.0, 0.012, 0.024);
      gain.setRGB(1.03, 1.0, 0.96);
      vig.set(0.62, 1.4, 0.26);
      vigCol.setRGB(0.12, 0.24, 0.32);
      return;
    }
    const tMed = smoothstep(30, 70, depth);
    const tDeep = smoothstep(105, 150, depth);
    bu["uThreshold"]!.value = lerp(lerp(0.66, 0.52, tMed), 0.4, tDeep);
    cu["uBloomStrength"]!.value = lerp(lerp(0.62, 0.74, tMed), 0.95, tDeep);
    tint.setRGB(lerp(lerp(0.82, 0.86, tMed), 1.0, tDeep), lerp(lerp(1.0, 0.98, tMed), 0.9, tDeep), lerp(lerp(1.0, 0.96, tMed), 0.78, tDeep));
    cu["uExposure"]!.value = lerp(lerp(1.03, 1.06, tMed), 1.1, tDeep) + (isNightDive ? 0.04 : 0);
    cu["uContrast"]!.value = lerp(1.05, 1.1, tMed);
    cu["uSaturation"]!.value = lerp(lerp(1.1, 1.02, tMed), 0.96, tDeep);
    lift.setRGB(lerp(0.0, 0.02, tDeep), lerp(0.016, 0.012, tDeep), lerp(0.024, 0.05, tDeep));
    gain.setRGB(lerp(0.98, 1.02, tDeep), 1.0, lerp(1.02, 0.98, tDeep));
    vig.set(lerp(0.58, 0.42, tDeep), lerp(1.38, 1.18, tDeep), lerp(0.3, 0.55, tDeep));
    vigCol.setRGB(lerp(0.05, 0.06, tDeep), lerp(0.2, 0.05, tDeep), lerp(0.26, 0.16, tDeep));
  }

  private readonly handleContextLost = (ev: Event): void => {
    ev.preventDefault();
  };

  private loadCastSheetAsync(): void {
    if (typeof Image === "undefined" || !CAST_SHEET_URL) return;
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (this.disposed) return;
      const w = img.naturalWidth || CAST_SHEET_WIDTH;
      const h = img.naturalHeight || CAST_SHEET_HEIGHT;
      this.castTex.image = img;
      this.castTex.flipY = false;
      this.castTex.minFilter = THREE.NearestFilter;
      this.castTex.magFilter = THREE.NearestFilter;
      this.castTex.generateMipmaps = false;
      this.castTex.colorSpace = THREE.SRGBColorSpace;
      this.castTex.needsUpdate = true;
      (this.castMat.uniforms["uTexel"]!.value as THREE.Vector2).set(1 / Math.max(1, w), 1 / Math.max(1, h));
      this.castLoaded = true;
    };
    img.onerror = () => {
      // Retain built-in procedural sprite fallback silently if image decoding fails.
      this.castLoaded = false;
    };
    this.castImage = img;
    img.src = CAST_SHEET_URL;
  }

  private canUseCast(manifestKey: string): boolean {
    return this.castLoaded && !this.customOverriddenCastKeys.has(manifestKey);
  }

  private refreshCustomCastOverrides(atlas: SpriteAtlasData): void {
    this.customOverriddenCastKeys.clear();
    for (let i = 0; i < CAST_OVERRIDE_KEYS.length; i++) {
      const key = CAST_OVERRIDE_KEYS[i]!;
      if (hashAtlasKeyPixels(atlas, key) !== this.baseCastKeyHashes.get(key)) {
        this.customOverriddenCastKeys.add(key);
      }
    }
  }

  private readonly handleContextRestored = (): void => {
    this.atlasTex.needsUpdate = true;
    this.patronTex.needsUpdate = true;
    if (this.castLoaded) this.castTex.needsUpdate = true;
    this.rockTex.needsUpdate = true;
    this.sandTex.needsUpdate = true;
    this.woodTex.needsUpdate = true;
    this.decalAtlas.texture.needsUpdate = true;
    this.resize();
  };

  isWebGL2Active(): boolean {
    return this.threeRenderer !== null && this.gl !== null && !this.gl.isContextLost();
  }

  getCameraFov(): number {
    return this.camera.fov;
  }

  getAtlasTextureFilters(): { readonly minFilter: number; readonly magFilter: number } {
    return { minFilter: this.atlasTex.minFilter, magFilter: this.atlasTex.magFilter };
  }

  getLastBatchCounts(): { readonly sprites: number; readonly prims: number } {
    return {
      sprites:
        this.spriteMain.getCount() +
        this.spriteFront.getCount() +
        this.patronBatch.getCount() +
        this.castBackBatch.getCount() +
        this.castForeBatch.getCount(),
      prims: this.primBack.getCount() + this.primFore.getCount(),
    };
  }

  getDiverNormalizedScreenX(): number {
    return this.diverScreenX;
  }

  getDiverNormalizedScreenY(): number {
    return this.diverScreenY;
  }

  /** Projects a sim-space world point (Y-down, z = 0) into normalized viewport coords (0..1 top-left) via unshaken aimCamera. */
  projectWorldToScreen(worldX: number, worldY: number): { readonly x: number; readonly y: number } {
    this.projScratch.set(worldX, -worldY, 0).project(this.aimCamera);
    return {
      x: (this.projScratch.x + 1) * 0.5,
      y: (1 - this.projScratch.y) * 0.5,
    };
  }

  /** Returns the current unshaken camera framing coordinates for diagnostics and tests. */
  getCameraSnapshot(): { readonly camX: number; readonly camY: number; readonly camZ: number; readonly halfW: number; readonly halfH: number; readonly bossActive: boolean } {
    return {
      camX: this.camX,
      camY: this.camY,
      camZ: this.camZ,
      halfW: this.halfW,
      halfH: this.halfH,
      bossActive: this.lastBossCameraActive,
    };
  }

  /** Unprojects normalized viewport coords (0..1 top-left origin) onto the z = 0 sim aim plane (Y-down) using the unshaken aimCamera. */
  screenToWorldOnAimPlane(normX: number, normY: number): { readonly x: number; readonly y: number } | null {
    const ndcX = normX * 2 - 1;
    const ndcY = 1 - normY * 2;
    this.rayOriginScratch.copy(this.aimCamera.position);
    this.rayTargetScratch.set(ndcX, ndcY, 0.5).unproject(this.aimCamera);
    this.rayDirScratch.subVectors(this.rayTargetScratch, this.rayOriginScratch);
    if (Math.abs(this.rayDirScratch.z) < 1e-5) return null;
    const t = -this.rayOriginScratch.z / this.rayDirScratch.z;
    if (t <= 0) return null;
    this.aimPlaneOut.x = this.rayOriginScratch.x + this.rayDirScratch.x * t;
    this.aimPlaneOut.y = -(this.rayOriginScratch.y + this.rayDirScratch.y * t);
    return this.aimPlaneOut;
  }

  /** Computes normalized sim-space aim vector from the active diver position to normalized viewport coords on z = 0. */
  getAimDirectionFromScreen(normX: number, normY: number): { readonly x: number; readonly y: number } | null {
    const hit = this.screenToWorldOnAimPlane(normX, normY);
    if (!hit) return null;
    const dx = hit.x - this.lastDiverSimX;
    const dy = hit.y - this.lastDiverSimY;
    const len = Math.hypot(dx, dy);
    if (len <= 0.08) return null;
    this.aimDirOut.x = dx / len;
    this.aimDirOut.y = dy / len;
    return this.aimDirOut;
  }

  /**
   * Syncs the unshaken aimCamera and diver aim anchor to the current 50 Hz sim tick
   * before sampling input, eliminating both camera-shake skew and 1-frame render lag.
   */
  syncAimAnchor(
    diverX: number,
    diverY: number,
    worldWidthUnits = 64,
    worldMaxDepthMeters = 260,
  ): void {
    const deltaX = diverX - this.lastRenderedDiverX;
    const deltaY = diverY - this.lastRenderedDiverY;
    const worldHalf = worldWidthUnits * 0.5;
    const camZ = this.lastCameraMode === "dive" ? this.camZ : computeAdaptiveCamera("dive", this.lastRenderAspect).camZ;
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(this.aimCamera.fov * 0.5));
    const effHalfH = camZ * tanHalf;
    const effHalfW = effHalfH * this.lastRenderAspect;
    const panBound = Math.max(4, worldHalf - Math.min(effHalfW * 0.72, worldHalf - 4));
    const jumped = Math.hypot(deltaX, deltaY) > 14;
    const bossWeight = this.lastBossCameraActive ? 0.54 : 1;
    const unshakenCamX = clamp(jumped ? diverX : this.camX + deltaX * bossWeight, -panBound, panBound);
    const unshakenCamY = clamp(
      jumped ? diverY + 0.45 : this.camY + deltaY * bossWeight,
      -1.8,
      worldMaxDepthMeters - effHalfH * 0.72,
    );
    this.aimCamera.position.set(unshakenCamX, -unshakenCamY + 0.15, camZ);
    this.aimCamera.lookAt(unshakenCamX, -unshakenCamY - 0.22, 0);
    this.aimCamera.updateMatrixWorld();
    this.refreshDiverScreenAnchor(diverX, diverY);
  }

  private applyCameraProjection(mode: AdaptiveCameraMode, aspect: number): AdaptiveCameraFraming {
    const framing = computeAdaptiveCamera(mode, aspect);
    let dirty = false;
    if (Math.abs(this.camera.aspect - aspect) > 0.0005) {
      this.camera.aspect = aspect;
      this.aimCamera.aspect = aspect;
      dirty = true;
    }
    if (Math.abs(this.camera.fov - framing.fovDeg) > 0.005) {
      this.camera.fov = framing.fovDeg;
      this.aimCamera.fov = framing.fovDeg;
      dirty = true;
    }
    if (dirty) {
      this.camera.updateProjectionMatrix();
      this.aimCamera.updateProjectionMatrix();
    }
    this.halfH = framing.halfH;
    this.halfW = framing.halfW;
    return framing;
  }

  private refreshDiverScreenAnchor(diverX: number, diverY: number): void {
    this.lastDiverSimX = diverX;
    this.lastDiverSimY = diverY;
    this.projScratch.set(diverX, -diverY, 0.34).project(this.aimCamera);
    this.diverScreenX = (this.projScratch.x + 1) * 0.5;
    this.diverScreenY = (1 - this.projScratch.y) * 0.5;
  }

  uploadAtlas(atlas: SpriteAtlasData): void {
    this.atlas = atlas;
    this.atlasTex.image = {
      data: new Uint8Array(atlas.pixels.buffer, atlas.pixels.byteOffset, atlas.pixels.byteLength),
      width: atlas.width,
      height: atlas.height,
    };
    this.atlasTex.minFilter = THREE.NearestFilter;
    this.atlasTex.magFilter = THREE.NearestFilter;
    this.atlasTex.needsUpdate = true;
    (this.spriteMat.uniforms["uTexel"]!.value as THREE.Vector2).set(1 / Math.max(1, atlas.width), 1 / Math.max(1, atlas.height));
    this.refreshCustomCastOverrides(atlas);
    this.rebuildPatronAtlas(atlas);
  }

  private rebuildPatronAtlas(atlas: SpriteAtlasData): void {
    const pv = buildPatronVariantAtlas(atlas);
    if (!pv) {
      this.patronVariants = [];
      return;
    }
    this.patronVariants = pv.variants;
    this.patronTex.image = { data: pv.pixels, width: pv.width, height: pv.height };
    this.patronTex.needsUpdate = true;
    (this.patronMat.uniforms["uTexel"]!.value as THREE.Vector2).set(1 / pv.width, 1 / pv.height);
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(240, rect.width || this.canvas.width || 1280);
    const cssH = Math.max(180, rect.height || this.canvas.height || 720);
    const dpr = Math.min((typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1, 2);
    const w = Math.max(240, Math.round(cssW * dpr));
    const h = Math.max(180, Math.round(cssH * dpr));
    if (w !== this.widthPx || h !== this.heightPx || this.canvas.width !== w || this.canvas.height !== h) {
      this.widthPx = w;
      this.heightPx = h;
      if (this.threeRenderer) {
        this.threeRenderer.setPixelRatio(dpr);
        this.threeRenderer.setSize(cssW, cssH, false);
      } else {
        this.canvas.width = w;
        this.canvas.height = h;
      }
    }
    const aspect = this.widthPx / Math.max(1, this.heightPx);
    const aspectChanged = Math.abs(aspect - this.lastRenderAspect) > 0.005;
    const framing = this.applyCameraProjection(this.lastCameraMode, aspect);
    if (aspectChanged) {
      this.camZ = framing.camZ;
      this.camera.position.z = framing.camZ;
      this.camera.updateMatrixWorld();
      this.aimCamera.position.z = framing.camZ;
      this.aimCamera.updateMatrixWorld();
      if (this.lastCameraMode === "dive") {
        this.refreshDiverScreenAnchor(this.lastDiverSimX, this.lastDiverSimY);
      }
    }
  }

  ingestEvents(state: SimState, events: readonly SimEvent[], reducedMotion: boolean): void {
    this.vfx.ingestEvents(state, events, reducedMotion);
  }

  resetVfx(): void {
    this.vfx.reset();
    this.customerCastSlots.clear();
    this.serverWalkPhase = 0;
  }

  // -------------------------------------------------------------------------
  // 3D Surface Horizon Cliffs, Dive Trawler Boat & Framing Lagoon Ledges
  // -------------------------------------------------------------------------

  /**
   * Jagged layered karst limestone towers receding in misty atmospheric
   * perspective (3 haze layers), pixel-art palm clusters on a near islet, and
   * a sushi shack perched on stilts at the right - all crisp NearestFilter
   * billboard decals painted in the same 16-bit ramp style as the sprites.
   */
  private buildHorizonCliffs(): THREE.Group {
    const group = new THREE.Group();
    const items: DecalItem[] = [];
    // Far layer (heavy haze, cool desaturated)
    const far: ReadonlyArray<readonly [string, number, number, boolean]> = [
      ["karst_b", -46, 19, false],
      ["karst_c", -30, 12, true],
      ["karst_a", -14, 15, false],
      ["karst_c", 8, 10, false],
      ["karst_a", 28, 21, true],
      ["karst_b", 46, 16, false],
    ];
    for (const [name, x, h, flip] of far) items.push({ name, x, y: -1.2, z: -48, h, flip, r: 0.86, g: 0.94, b: 1.0, haze: 0.78 });
    const mid: ReadonlyArray<readonly [string, number, number, boolean]> = [
      ["karst_a", -36, 16, false],
      ["karst_c", -22, 9.5, false],
      ["karst_b", 22, 13, true],
      ["karst_c", 37, 11, true],
    ];
    for (const [name, x, h, flip] of mid) items.push({ name, x, y: -1.0, z: -38, h, flip, r: 0.92, g: 0.98, b: 1.0, haze: 0.56 });
    const near: ReadonlyArray<readonly [string, number, number, boolean]> = [
      ["karst_b", -29, 12.5, false],
      ["karst_a", 31, 13.5, true],
    ];
    for (const [name, x, h, flip] of near) items.push({ name, x, y: -1.0, z: -29, h, flip, haze: 0.3 });
    // Low limestone islet with a palm cluster (left) and palms behind the stilt shack (right)
    items.push({ name: "karst_c", x: -16.5, y: -1.4, z: -24, h: 3.2, haze: 0.06 });
    const palms: ReadonlyArray<readonly [string, number, number, number, boolean]> = [
      ["palm_a", -18.6, 1.2, 6.2, false],
      ["palm_b", -16.4, 1.4, 5.2, true],
      ["palm_a", -14.6, 1.0, 5.6, true],
      ["palm_b", -20.2, 0.8, 4.6, false],
      ["palm_a", 23.8, -0.4, 6.4, true],
      ["palm_b", 26.0, -0.6, 5.4, false],
    ];
    for (const [name, x, y, h, flip] of palms) items.push({ name, x, y, z: -23.4, h, flip, haze: 0.05, sway: 0.08 });
    items.push({ name: "shack", x: 18.2, y: -1.5, z: -22.6, h: 8.2, haze: 0.04 });
    const mesh = buildDecalMesh(this.decalAtlas, this.skyDecalMat, items, -10);
    if (mesh) group.add(mesh);
    return group;
  }

  private buildDiveBoat(): { readonly group: THREE.Group; readonly pennant: THREE.Mesh } {
    const group = new THREE.Group();

    // Teal / white / crimson trawler livery with weathered pixel-dithered diorama shading
    const hullCream = new THREE.MeshLambertMaterial({ color: 0xf2efe4, fog: false });
    const hullKeel = new THREE.MeshLambertMaterial({ color: 0xb3243a, fog: false });
    const hullStripe = new THREE.MeshLambertMaterial({ color: 0x1c8c8a, fog: false });
    const navyTrim = new THREE.MeshLambertMaterial({ color: 0x153547, fog: false });
    const teakMat = new THREE.MeshLambertMaterial({ color: 0xab7d52, map: this.woodTex, fog: false });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x1f5a74,
      emissive: 0x143c52,
      roughness: 0.16,
      metalness: 0.55,
      fog: false,
    });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0xcbd5df, roughness: 0.34, metalness: 0.72, fog: false });
    const canopyRed = new THREE.MeshLambertMaterial({ color: 0xf0b02a, fog: false });
    const canopyGold = new THREE.MeshLambertMaterial({ color: 0xffd257, fog: false });
    const canopyCream = new THREE.MeshLambertMaterial({ color: 0xf5f1e6, fog: false });
    const buoyOrange = new THREE.MeshLambertMaterial({ color: 0xd8243a, fog: false });
    for (const m of [hullCream, hullKeel, hullStripe, navyTrim, teakMat, canopyRed, canopyGold, canopyCream, buoyOrange]) {
      applyPixelDiorama(m, { texelsPerUnit: 16, levels: 10, strength: 0.45 });
    }
    const tankYellow = new THREE.MeshLambertMaterial({ color: 0xf2c138, fog: false });
    const crateWood = new THREE.MeshLambertMaterial({ color: 0x8f6239, fog: false });
    const glowAmber = new THREE.MeshBasicMaterial({ color: 0xffd97d, fog: false });

    // Lower rust-red submerged keel section
    const keelShape = new THREE.Shape();
    keelShape.moveTo(-5.35, -0.82);
    keelShape.lineTo(4.45, -0.82);
    keelShape.quadraticCurveTo(5.35, -0.68, 5.72, 0.08);
    keelShape.lineTo(-5.58, 0.08);
    keelShape.closePath();
    const keelGeom = new THREE.ExtrudeGeometry(keelShape, {
      depth: 2.65,
      bevelEnabled: true,
      bevelThickness: 0.18,
      bevelSize: 0.12,
      bevelSegments: 2,
    });
    keelGeom.translate(0, 0, -1.325);
    const keelMesh = new THREE.Mesh(keelGeom, hullKeel);
    group.add(keelMesh);

    // Upper flared cream-white fishing trawler freeboard hull
    const upperShape = new THREE.Shape();
    upperShape.moveTo(-5.58, 0.04);
    upperShape.lineTo(5.70, 0.04);
    upperShape.quadraticCurveTo(6.32, 0.86, 6.62, 1.56);
    upperShape.lineTo(1.75, 1.32);
    upperShape.lineTo(-5.68, 1.18);
    upperShape.closePath();
    const upperGeom = new THREE.ExtrudeGeometry(upperShape, {
      depth: 2.96,
      bevelEnabled: true,
      bevelThickness: 0.16,
      bevelSize: 0.10,
      bevelSegments: 2,
    });
    upperGeom.translate(0, 0, -1.48);
    const upperMesh = new THREE.Mesh(upperGeom, hullCream);
    group.add(upperMesh);

    // Bold maritime teal sheer hull stripe & dark navy rub rail
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(11.95, 0.30, 3.30), hullStripe);
    stripe.position.set(0.28, 0.46, 0);
    group.add(stripe);
    const rubRail = new THREE.Mesh(new THREE.BoxGeometry(12.22, 0.14, 3.38), navyTrim);
    rubRail.position.set(0.32, 1.16, 0);
    rubRail.rotation.z = 0.022;
    group.add(rubRail);

    // Planked teak main working deck
    const deck = new THREE.Mesh(new THREE.BoxGeometry(11.6, 0.14, 2.86), teakMat);
    deck.position.set(0.25, 1.24, 0);
    group.add(deck);

    // Sculpted wheelhouse cabin sitting slightly forward of amidships
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(3.85, 2.28, 2.38), hullCream);
    cabin.position.set(1.25, 2.38, 0);
    group.add(cabin);
    const cabinBand = new THREE.Mesh(new THREE.BoxGeometry(3.94, 0.36, 2.46), hullStripe);
    cabinBand.position.set(1.25, 1.58, 0);
    group.add(cabinBand);

    // Chamfered forward-raked pilothouse roof visor
    const roof = new THREE.Mesh(new THREE.BoxGeometry(4.52, 0.24, 2.74), canopyCream);
    roof.position.set(1.36, 3.58, 0);
    roof.rotation.z = -0.02;
    group.add(roof);
    const roofTrim = new THREE.Mesh(new THREE.BoxGeometry(4.60, 0.11, 2.80), navyTrim);
    roofTrim.position.set(1.36, 3.46, 0);
    roofTrim.rotation.z = -0.02;
    group.add(roofTrim);

    // Recessed glossy wheelhouse side & windshield windows
    const sideWinA = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.84, 2.44), glassMat);
    sideWinA.position.set(2.12, 2.66, 0);
    group.add(sideWinA);
    const sideWinB = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.84, 2.44), glassMat);
    sideWinB.position.set(0.68, 2.66, 0);
    group.add(sideWinB);
    const frontWin = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.86, 1.92), glassMat);
    frontWin.position.set(3.15, 2.68, 0);
    frontWin.rotation.z = -0.10;
    group.add(frontWin);

    // Cabin running beacon lamp
    const cabinLamp = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), glowAmber);
    cabinLamp.position.set(1.42, 3.24, 1.30);
    group.add(cabinLamp);
    const bowLight = new THREE.Mesh(new THREE.SphereGeometry(0.10, 8, 8), new THREE.MeshBasicMaterial({ color: 0x4ade80, fog: false }));
    bowLight.position.set(3.26, 3.28, 1.18);
    group.add(bowLight);

    // Striped coastal coral-red & cream aft deck sun canopy on steel stanchions
    const canopyStripes = 7;
    const canopySpan = 4.55;
    const stripeW = canopySpan / canopyStripes;
    for (let i = 0; i < canopyStripes; i++) {
      const sx = -4.92 + (i + 0.5) * stripeW;
      const mat = i % 2 === 0 ? canopyRed : canopyGold;
      const panel = new THREE.Mesh(new THREE.BoxGeometry(stripeW + 0.01, 0.14, 2.68), mat);
      panel.position.set(sx, 3.74, 0);
      panel.rotation.z = 0.04;
      group.add(panel);
      const valance = new THREE.Mesh(new THREE.BoxGeometry(stripeW + 0.01, 0.28, 0.08), mat);
      valance.position.set(sx, 3.56, 1.34);
      group.add(valance);
    }
    for (const px of [-4.85, -2.75]) {
      for (const pz of [-1.20, 1.20]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 2.50, 6), steelMat);
        post.position.set(px, 2.47, pz);
        group.add(post);
      }
    }

    // Mast, crossbar, radar radome pod, and fluttering triangular maritime pennant
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.10, 2.35, 8), steelMat);
    mast.position.set(1.05, 4.78, 0);
    mast.rotation.z = 0.07;
    group.add(mast);
    const yard = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.45, 6), steelMat);
    yard.rotation.x = Math.PI * 0.5;
    yard.position.set(1.02, 5.22, 0);
    group.add(yard);
    const radome = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.50, 0.30, 12), canopyCream);
    radome.position.set(2.12, 3.92, 0);
    group.add(radome);
    const radomeFoot = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 0.24, 8), navyTrim);
    radomeFoot.position.set(2.12, 3.72, 0);
    group.add(radomeFoot);
    const topLight = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), glowAmber);
    topLight.position.set(0.96, 5.98, 0);
    group.add(topLight);

    const penShape = new THREE.Shape();
    penShape.moveTo(0, 0.18);
    penShape.lineTo(-1.18, 0.0);
    penShape.lineTo(0, -0.18);
    penShape.closePath();
    const pennant = new THREE.Mesh(
      new THREE.ShapeGeometry(penShape),
      new THREE.MeshBasicMaterial({ color: 0xe6533c, side: THREE.DoubleSide, fog: false }),
    );
    pennant.position.set(0.95, 5.66, 0.02);
    group.add(pennant);

    // Twin iconic orange & white 3D lifebuoys mounted visibly on wheelhouse and starboard side
    const addLifebuoy = (x: number, y: number, z: number, scale: number) => {
      const buoy = new THREE.Group();
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42 * scale, 0.13 * scale, 8, 16), buoyOrange);
      buoy.add(ring);
      for (let k = 0; k < 4; k++) {
        const ang = (k * Math.PI) / 2;
        const band = new THREE.Mesh(new THREE.BoxGeometry(0.20 * scale, 0.29 * scale, 0.29 * scale), canopyCream);
        band.position.set(Math.cos(ang) * 0.42 * scale, Math.sin(ang) * 0.42 * scale, 0);
        band.rotation.z = ang + Math.PI * 0.5;
        buoy.add(band);
      }
      buoy.position.set(x, y, z);
      group.add(buoy);
    };
    addLifebuoy(-2.45, 0.86, 1.66, 0.96);
    addLifebuoy(1.42, 1.98, 1.28, 0.82);

    // Stowage crates, twin yellow SCUBA tanks, bow rail, and stern boarding dive ladder
    const crateA = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.72, 0.96), crateWood);
    crateA.position.set(-1.65, 1.64, 0.22);
    group.add(crateA);
    const crateB = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.56, 0.82), hullStripe);
    crateB.position.set(-2.72, 1.56, -0.18);
    group.add(crateB);
    for (const tx of [-3.78, -4.16]) {
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.88, 10), tankYellow);
      tank.position.set(tx, 1.74, 0.35);
      group.add(tank);
      const valve = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.16, 6), steelMat);
      valve.position.set(tx, 2.24, 0.35);
      group.add(valve);
    }

    // Stern dive ladder rails dipping into the sunlit water
    for (const lx of [-5.84, -5.28]) {
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 2.35, 6), steelMat);
      rail.position.set(lx, 0.48, 0.65);
      rail.rotation.z = -0.12;
      group.add(rail);
    }
    for (let r = 0; r < 5; r++) {
      const rung = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.56, 6), tankYellow);
      rung.rotation.z = Math.PI * 0.5;
      rung.position.set(-5.64 + r * 0.05, -0.36 + r * 0.44, 0.65);
      group.add(rung);
    }

    // Bow safety rail
    const bowRailTop = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.75, 6), steelMat);
    bowRailTop.rotation.z = Math.PI * 0.5 + 0.09;
    bowRailTop.position.set(4.78, 2.02, 1.12);
    group.add(bowRailTop);
    for (const bx of [3.55, 4.78, 6.02]) {
      const st = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.68, 6), steelMat);
      st.position.set(bx, 1.62 + (bx - 3.55) * 0.08, 1.12);
      group.add(st);
    }

    // Full-length aft deck railings (top rail, mid rail & stanchions) along both gunwales
    for (const rz of [1.36, -1.36]) {
      for (const [ry, rr] of [[2.12, 0.04], [1.7, 0.028]] as const) {
        const rail = new THREE.Mesh(new THREE.CylinderGeometry(rr, rr, 5.6, 6), steelMat);
        rail.rotation.z = Math.PI * 0.5;
        rail.position.set(-2.62, ry, rz);
        group.add(rail);
      }
      for (let sx = -5.35; sx <= 0.2; sx += 0.62) {
        const st = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 5), steelMat);
        st.position.set(sx, 1.72, rz);
        group.add(st);
      }
    }

    // Scuba tank rack: row of yellow & teal cylinders strapped to a steel rack
    const tankTeal = new THREE.MeshLambertMaterial({ color: 0x2aa6a0, fog: false });
    applyPixelDiorama(tankTeal, { texelsPerUnit: 16, levels: 10, strength: 0.45 });
    applyPixelDiorama(tankYellow, { texelsPerUnit: 16, levels: 10, strength: 0.45 });
    for (let k = 0; k < 4; k++) {
      const tx = -1.2 - k * 0.36;
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.86, 10), k % 2 === 0 ? tankYellow : tankTeal);
      tank.position.set(tx, 1.74, -0.9);
      group.add(tank);
      const valve = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.14, 6), steelMat);
      valve.position.set(tx, 2.23, -0.9);
      group.add(valve);
    }
    const rackBar = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.08, 0.36), steelMat);
    rackBar.position.set(-1.74, 1.9, -0.9);
    group.add(rackBar);

    // Weathering: rust weeps under scuppers & a salt-stained waterline scum band
    const rustMat = new THREE.MeshBasicMaterial({ color: 0x8a4a2a, transparent: true, opacity: 0.55, fog: false, depthWrite: false });
    for (let k = 0; k < 6; k++) {
      const rx = -4.6 + k * 1.72 + hashDet(k, 3, 211) * 0.5;
      const len = 0.28 + hashDet(k, 5, 211) * 0.42;
      const weep = new THREE.Mesh(new THREE.PlaneGeometry(0.07, len), rustMat);
      weep.position.set(rx, 1.06 - len * 0.5, 1.67);
      group.add(weep);
    }
    const scum = new THREE.Mesh(
      new THREE.BoxGeometry(11.4, 0.09, 3.08),
      new THREE.MeshBasicMaterial({ color: 0x5c7a5a, transparent: true, opacity: 0.6, fog: false, depthWrite: false }),
    );
    scum.position.set(0.1, 0.1, 0);
    group.add(scum);

    // ---- Hand-crafted trim pass: bevel highlights, framed bridge glass, boot stripe, piping ----
    const trimCream = new THREE.MeshLambertMaterial({ color: 0xfffaf0, fog: false });
    const trimRed = new THREE.MeshLambertMaterial({ color: 0xc8323a, fog: false });
    const trimGold = new THREE.MeshLambertMaterial({ color: 0xffc94a, emissive: 0x3a2200, fog: false });
    for (const m of [trimCream, trimRed, trimGold]) applyPixelDiorama(m, { texelsPerUnit: 16, levels: 10, strength: 0.4 });
    const sky = new THREE.MeshBasicMaterial({ color: 0xbfeef8, transparent: true, opacity: 0.55, depthWrite: false, fog: false });

    // Crisp white waterline boot-stripe & lit sheer-line bevel catching the sun
    const boot = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.12, 3.24), trimCream);
    boot.position.set(0.05, 0.2, 0);
    group.add(boot);
    const sheer = new THREE.Mesh(new THREE.BoxGeometry(12.12, 0.05, 3.36), trimCream);
    sheer.position.set(0.32, 1.06, 0);
    sheer.rotation.z = 0.022;
    group.add(sheer);
    const deckEdge = new THREE.Mesh(new THREE.BoxGeometry(11.64, 0.04, 2.9), trimGold);
    deckEdge.position.set(0.25, 1.32, 0);
    group.add(deckEdge);

    // Framed, angled bridge windows: cream mullions + sills, a raked sun visor and sky glints
    for (const [wx, ww] of [[2.12, 1.18], [0.68, 1.06]] as const) {
      for (const sy of [2.22, 3.1]) {
        const sill = new THREE.Mesh(new THREE.BoxGeometry(ww + 0.16, 0.08, 2.5), trimCream);
        sill.position.set(wx, sy, 0);
        group.add(sill);
      }
      for (const sx of [wx - ww * 0.5 - 0.04, wx + ww * 0.5 + 0.04]) {
        const mull = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.96, 2.5), trimCream);
        mull.position.set(sx, 2.66, 0);
        group.add(mull);
      }
      const glintA = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.7), sky);
      glintA.position.set(wx - ww * 0.18, 2.68, 1.235);
      glintA.rotation.z = -0.6;
      group.add(glintA);
      const glintB = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.5), sky);
      glintB.position.set(wx + ww * 0.02, 2.62, 1.235);
      glintB.rotation.z = -0.6;
      group.add(glintB);
    }
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.08, 2.6), navyTrim);
    visor.position.set(3.32, 3.22, 0);
    visor.rotation.z = -0.38;
    group.add(visor);
    const frontFrame = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.02, 2.06), trimCream);
    frontFrame.position.set(3.2, 2.68, 0);
    frontFrame.rotation.z = -0.1;
    group.add(frontFrame);

    // Brass-ringed portholes along the forward hull
    const glassPort = new THREE.MeshBasicMaterial({ color: 0x8fe0f0, fog: false });
    for (const px of [2.55, 3.55, 4.5]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.05, 6, 14), trimGold);
      ring.position.set(px, 0.74, 1.66);
      group.add(ring);
      const pane = new THREE.Mesh(new THREE.CircleGeometry(0.14, 12), glassPort);
      pane.position.set(px, 0.74, 1.65);
      group.add(pane);
    }

    // Navy bow name board with gold pinstripe border
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.34, 0.04), navyTrim);
    board.position.set(5.35, 0.98, 1.7);
    board.rotation.y = 0.12;
    group.add(board);
    for (const by of [0.84, 1.12]) {
      const pin = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.035, 0.05), trimGold);
      pin.position.set(5.35, by, 1.71);
      pin.rotation.y = 0.12;
      group.add(pin);
    }

    // Golden canopy: crimson piping along both eaves + scalloped valance tabs
    for (const pz of [1.36, -1.36]) {
      const pipe = new THREE.Mesh(new THREE.BoxGeometry(canopySpan + 0.1, 0.05, 0.06), trimRed);
      pipe.position.set(-4.92 + canopySpan * 0.5, 3.81, pz);
      pipe.rotation.z = 0.04;
      group.add(pipe);
    }
    for (let i = 0; i < canopyStripes * 2; i++) {
      const tab = new THREE.Mesh(new THREE.CylinderGeometry(stripeW * 0.24, stripeW * 0.24, 0.06, 10, 1, false, 0, Math.PI), i % 2 === 0 ? canopyGold : canopyRed);
      tab.rotation.x = Math.PI * 0.5;
      tab.rotation.y = Math.PI;
      tab.position.set(-4.92 + (i + 0.5) * stripeW * 0.5, 3.42, 1.36);
      group.add(tab);
    }

    return { group, pennant };
  }

  private buildSurfaceLagoonLedges(): THREE.Group {
    const group = new THREE.Group();
    const buf: MergedRockBuffers = { pos: [], norm: [], uv: [], col: [], topIdx: [], sideIdx: [], botIdx: [] };
    const bL = sampleTerrainBand(10, 0.45);
    const bR = sampleTerrainBand(11, 0.62);
    appendBeveledPrism(buf, -26, -8.2, -14.0, -4.4, -8.5, 1.2, 0.42, bL.top, bL.bevelTop, bL.side, bL.innerSide, bL.bot, false, true, true, false, 701);
    appendBeveledPrism(buf, -28, -12.6, -12.0, -3.1, -13.5, -5.2, 0.42, bL.top, bL.bevelTop, bL.side, bL.innerSide, bL.bot, false, true, true, false, 702);
    appendBeveledPrism(buf, 8.2, 26, -14.0, -4.5, -8.5, 1.2, 0.42, bR.top, bR.bevelTop, bR.side, bR.innerSide, bR.bot, true, false, true, false, 703);
    appendBeveledPrism(buf, 12.6, 28, -12.0, -3.2, -13.5, -5.2, 0.42, bR.top, bR.bevelTop, bR.side, bR.innerSide, bR.bot, true, false, true, false, 704);
    const rockMesh = new THREE.Mesh(finalizeMergedRockGeometry(buf), [this.topCapMat, this.sideRockMat, this.botRockMat]);
    rockMesh.userData["sharedMat"] = true;
    group.add(rockMesh);

    // Dense pixel-art reef crowding the sunlit lagoon shelf rims (fans, anemones, grass, plates)
    const reef: DecalItem[] = [];
    scatterReef(reef, REEF_SHALLOW, -15.2, -8.4, -4.4, -0.35, -4.8, 41, 1, 1, 1);
    scatterReef(reef, REEF_SHALLOW, -22.5, -12.8, -3.1, -5.6, -12.6, 43, 0.92, 0.98, 1);
    scatterReef(reef, REEF_SHALLOW, 8.4, 15.4, -4.5, -0.35, -4.8, 47, 1, 1, 1);
    scatterReef(reef, REEF_SHALLOW, 12.8, 22.5, -3.2, -5.6, -12.6, 53, 0.92, 0.98, 1);
    const reefMesh = buildDecalMesh(this.decalAtlas, this.reefDecalMat, reef);
    if (reefMesh) group.add(reefMesh);

    const dummy = new THREE.Object3D();
    const cTmp = new THREE.Color();

    const kelpPts: ReadonlyArray<readonly [number, number, number, number]> = [
      [-8.9, -4.42, -1.8, 3.6],
      [-10.6, -4.42, -3.5, 4.1],
      [-13.0, -4.42, -0.8, 3.2],
      [8.8, -4.52, -1.7, 3.7],
      [10.8, -4.52, -3.6, 4.0],
      [13.1, -4.52, -0.9, 3.3],
    ];
    const kelp = new THREE.InstancedMesh(this.kelpGeom, this.kelpMat, kelpPts.length);
    kelp.userData["sharedGeom"] = true;
    kelp.userData["sharedMat"] = true;
    for (let i = 0; i < kelpPts.length; i++) {
      const [kx, ky, kz, h] = kelpPts[i]!;
      dummy.position.set(kx, ky, kz);
      dummy.rotation.set(0, i * 0.9, 0);
      dummy.scale.set(1.5, h, 1.5);
      dummy.updateMatrix();
      kelp.setMatrixAt(i, dummy.matrix);
      kelp.setColorAt(i, cTmp.setHex(KELP_SHALLOW_HEX[i % KELP_SHALLOW_HEX.length]!));
    }
    kelp.instanceMatrix.needsUpdate = true;
    if (kelp.instanceColor) kelp.instanceColor.needsUpdate = true;
    group.add(kelp);

    return group;
  }

  // -------------------------------------------------------------------------
  // 3D Extruded Beveled Blue Hole Canyon, Parallax Architecture & Reef Dressing
  // -------------------------------------------------------------------------

  private rebuildDiveTerrain(
    obstacles: readonly RenderObstacleBox[],
    layoutSeed: number,
    worldHalf: number,
    maxDepth: number,
  ): void {
    disposeObjectTree(this.diveTerrainGroup);
    this.diveTerrainGroup.clear();

    this.cachedTerrainObstacles = obstacles;
    this.cachedTerrainSeed = layoutSeed;
    this.cachedWorldHalf = worldHalf;
    this.cachedMaxDepth = maxDepth;

    const rockBuf: MergedRockBuffers = { pos: [], norm: [], uv: [], col: [], topIdx: [], sideIdx: [], botIdx: [] };

    const reefDecals: DecalItem[] = [];
    const kelpTransforms: Array<{ x: number; y: number; z: number; ry: number; w: number; h: number; hex: number }> = [];

    const outerMargin = 32;
    const sampleStep = 0.75;

    for (let i = 0; i < obstacles.length; i++) {
      const ob = obstacles[i]!;
      const touchesLeftWorld = ob.x <= -worldHalf + 0.5;
      const touchesRightWorld = ob.x + ob.width >= worldHalf - 0.5;
      const x0 = touchesLeftWorld ? -worldHalf - outerMargin : ob.x;
      const x1 = touchesRightWorld ? worldHalf + outerMargin : ob.x + ob.width;
      const yTop = -ob.y; // Three.js Y-up
      const yBot = -(ob.y + ob.height);

      // Subtle per-stratum depth variation within 7.4..9.6u centered behind the z = 0 gameplay plane
      const zFront = ob.kind === "overhang" ? 1.15 : ob.kind === "pillar" ? 0.85 : 0.55 + (hashDet(ob.id, 3, layoutSeed) - 0.5) * 0.42;
      const prismDepth = ob.kind === "pillar" ? 7.0 : 8.2 + hashDet(ob.id, 9, layoutSeed) * 1.6;
      const zBack = zFront - prismDepth;
      const jitter = hashDet(ob.id, 17, layoutSeed);
      const band = sampleTerrainBand(ob.y + ob.height * 0.5, jitter);

      // Detect exposed horizontal spans along top edge (shelves) and bottom edge (overhangs)
      const scanStart = Math.max(-worldHalf + 0.2, ob.x + 0.15);
      const scanEnd = Math.min(worldHalf - 0.2, ob.x + ob.width - 0.15);
      const topRuns: Array<[number, number]> = [];
      const botRuns: Array<[number, number]> = [];
      let curTopStart: number | null = null;
      let curBotStart: number | null = null;

      for (let sx = scanStart; sx <= scanEnd; sx += sampleStep) {
        const topFree = !isPointBlocked(sx, ob.y - 0.14, ob.id, obstacles);
        const botFree = ob.y + ob.height < maxDepth - 0.2 && !isPointBlocked(sx, ob.y + ob.height + 0.14, ob.id, obstacles);
        if (topFree && curTopStart === null) curTopStart = sx;
        else if (!topFree && curTopStart !== null) {
          topRuns.push([curTopStart, sx - sampleStep * 0.35]);
          curTopStart = null;
        }
        if (botFree && curBotStart === null) curBotStart = sx;
        else if (!botFree && curBotStart !== null) {
          botRuns.push([curBotStart, sx - sampleStep * 0.35]);
          curBotStart = null;
        }
      }
      if (curTopStart !== null) topRuns.push([curTopStart, scanEnd + 0.15]);
      if (curBotStart !== null) botRuns.push([curBotStart, scanEnd + 0.15]);

      const openLeft = !touchesLeftWorld && !isPointBlocked(ob.x - 0.25, ob.y + ob.height * 0.5, ob.id, obstacles);
      const openRight = !touchesRightWorld && !isPointBlocked(ob.x + ob.width + 0.25, ob.y + ob.height * 0.5, ob.id, obstacles);

      // Main vertical stone prism omits flush top/bottom caps when stacked so protruding
      // exposed shelf caps and overhang lips below define crisp organic ledges without stray seams.
      const isStandaloneTop = ob.y <= 6.5 || ob.kind === "pillar";
      appendBeveledPrism(
        rockBuf,
        x0,
        x1,
        yBot - 0.04,
        yTop + 0.04,
        zBack,
        zFront,
        0.30,
        band.top,
        band.bevelTop,
        band.side,
        band.innerSide,
        band.bot,
        openLeft,
        openRight,
        isStandaloneTop && topRuns.length > 0,
        ob.kind === "pillar" && botRuns.length > 0,
        ob.id,
      );

      const isDeep = ob.y >= 126;
      const isMed = ob.y >= 48 && !isDeep;
      const isUpper = ob.y < 126;

      // Chunky protruding pale-sandy beveled cap slabs along every actually exposed top ledge span
      for (let ri = 0; ri < topRuns.length; ri++) {
        const [rx0Raw, rx1Raw] = topRuns[ri]!;
        const rx0 = rx0Raw <= ob.x + 0.45 && openLeft ? ob.x - 0.30 : rx0Raw - 0.18;
        const rx1 = rx1Raw >= ob.x + ob.width - 0.45 && openRight ? ob.x + ob.width + 0.30 : rx1Raw + 0.18;
        const runW = rx1 - rx0;
        if (runW < 1.25) continue;

        const capH = 0.46;
        appendBeveledPrism(
          rockBuf,
          rx0,
          rx1,
          yTop - capH * 0.55,
          yTop + capH * 0.48,
          zBack - 0.35,
          zFront + 0.26,
          0.19,
          band.top,
          band.bevelTop,
          scaleRgb(band.bevelTop, 0.72),
          scaleRgb(band.bevelTop, 0.78),
          band.bot,
          true,
          true,
          true,
          true,
          ob.id * 31 + ri,
        );

        const capSurfaceY = yTop + capH * 0.44;
        // Dense pixel-art billboard reef crowding the whole exposed rim (muted coral-red, violet, ochre, teal)
        if (isDeep) {
          scatterReef(reefDecals, REEF_DEEP, rx0 + 0.3, rx1 - 0.3, capSurfaceY, -0.35, -prismDepth * 0.6, ob.id * 7 + ri + layoutSeed, 0.4, 0.46, 0.62, 1.2, 1.1);
        } else if (isMed) {
          scatterReef(reefDecals, REEF_MEDIUM, rx0 + 0.2, rx1 - 0.2, capSurfaceY, -0.35, -prismDepth * 0.6, ob.id * 7 + ri + layoutSeed, 0.8, 0.9, 0.96, 1.35, 0.78);
        } else {
          scatterReef(reefDecals, REEF_SHALLOW, rx0 + 0.2, rx1 - 0.2, capSurfaceY, -0.35, -prismDepth * 0.6, ob.id * 7 + ri + layoutSeed, 1, 1, 1, 1.35, 0.72);
        }
        const slots = Math.max(1, Math.floor(runW / 2.35));
        for (let s = 0; s < slots; s++) {
          const frac = (s + 0.25 + hashDet(ob.id, s, 41) * 0.5) / slots;
          const fx = rx0 + 0.35 + frac * Math.max(0.2, runW - 0.7);

          if (!isDeep) {
            // Extra lush swaying 3D kelp stalks clustered on ledges across varying Z depth
            if ((ob.hasKelp || hashDet(ob.id, s, 151) < (isMed ? 0.42 : 0.36)) && !isPointBlocked(fx, ob.y - 2.6, ob.id, obstacles)) {
              const palette = isMed ? KELP_MEDIUM_HEX : KELP_SHALLOW_HEX;
              const strands = hashDet(ob.id, s, 157) < 0.55 ? 2 : 1;
              for (let k = 0; k < strands; k++) {
                kelpTransforms.push({
                  x: fx + (k - 0.5) * 0.58,
                  y: capSurfaceY - 0.08,
                  z: -0.9 - hashDet(ob.id, s * 3 + k, 163) * (prismDepth * 0.62),
                  ry: hashDet(ob.id, s * 3 + k, 167) * Math.PI,
                  w: 1.15 + hashDet(ob.id, s * 3 + k, 173) * 0.55,
                  h: 2.7 + hashDet(ob.id, s * 3 + k, 179) * (isMed ? 3.2 : 2.6),
                  hex: palette[Math.floor(hashDet(ob.id, s * 3 + k, 181) * palette.length)]!,
                });
              }
            }
          }
        }
      }

      // Sculpted overhanging shadowed underside lips for dramatic roof depth readability
      for (let ri = 0; ri < botRuns.length; ri++) {
        const [rx0Raw, rx1Raw] = botRuns[ri]!;
        const rx0 = rx0Raw - 0.14;
        const rx1 = rx1Raw + 0.14;
        if (rx1 - rx0 < 1.1) continue;
        appendBeveledPrism(
          rockBuf,
          rx0,
          rx1,
          yBot - 0.30,
          yBot + 0.24,
          zBack + 0.2,
          zFront + 0.24,
          0.18,
          band.side,
          band.side,
          scaleRgb(band.side, 0.74),
          scaleRgb(band.innerSide, 0.74),
          scaleRgb(band.bot, 0.85),
          true,
          true,
          false,
          true,
          ob.id * 53 + ri,
        );
      }

      // Side-mounted horizontal bracket plate-corals sprouting dramatically off vertical canyon cliff faces
      if (isUpper && hashDet(ob.id, 191, layoutSeed) < (isMed ? 0.82 : 0.72)) {
        const mountY = yBot + 1.1 + hashDet(ob.id, 193, layoutSeed) * (ob.height - 2.0);
        const mountZ = -0.3 - hashDet(ob.id, 197, layoutSeed) * 3.4;
        const scale = (isMed ? 1.05 : 0.88) + hashDet(ob.id, 199, layoutSeed) * 0.58;
        // Wall-clinging fans & branching coral sprouting from the open cliff faces
        const name = hashDet(ob.id, 211, layoutSeed) < 0.5 ? "fan_red" : "fan_violet";
        const alt = hashDet(ob.id, 213, layoutSeed) < 0.5 ? "branch_teal" : "anemone_pink";
        const tint = isMed ? 0.84 : 1;
        if (openRight) {
          reefDecals.push({ name, x: ob.x + ob.width + 0.25, y: mountY - 0.7, z: mountZ, h: 1.4 * scale, r: tint, g: tint, b: 1, sway: 0.04 });
          reefDecals.push({ name: alt, x: ob.x + ob.width + 0.2, y: mountY - 2.3, z: mountZ - 0.5, h: 0.9 * scale, r: tint, g: tint, b: 1 });
        }
        if (openLeft) {
          reefDecals.push({ name, x: ob.x - 0.25, y: mountY - 0.7, z: mountZ, h: 1.4 * scale, flip: true, r: tint, g: tint, b: 1, sway: 0.04 });
          reefDecals.push({ name: alt, x: ob.x - 0.2, y: mountY - 2.3, z: mountZ - 0.5, h: 0.9 * scale, flip: true, r: tint, g: tint, b: 1 });
        }
      }
    }

    // Massive grounded 3D abyssal seabed slab at maxDepth (260m)
    const floorBand = sampleTerrainBand(maxDepth, 0.5);
    appendBeveledPrism(
      rockBuf,
      -worldHalf - outerMargin,
      worldHalf + outerMargin,
      -maxDepth - 9.0,
      -maxDepth,
      -34,
      8.0,
      0.4,
      floorBand.top,
      floorBand.bevelTop,
      floorBand.side,
      floorBand.innerSide,
      floorBand.bot,
      false,
      false,
      true,
      false,
      9999,
    );

    const canyonMesh = new THREE.Mesh(finalizeMergedRockGeometry(rockBuf), [this.topCapMat, this.sideRockMat, this.botRockMat]);
    canyonMesh.userData["sharedMat"] = true;
    this.diveTerrainGroup.add(canyonMesh);

    // ---- Instanced Multi-Plane Background Canyon Architecture (z = -9 to -32) ----
    const dummy = new THREE.Object3D();
    const colTmp = new THREE.Color();

    // Massive broad stepped canyon walls & terraced cliff silhouettes receding across 3 haze layers.
    // Each wall's stepped inner edge faces the open sinkhole; left walls mirror via scale.x = -1.
    const TERRACE_LAYERS: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
      // [layer, zFront, depth, innerX, innerJitter, wallStep]
      [0, -11.5, 7, 15.5, 4.5, 15],
      [1, -19.5, 8, 11.5, 4.0, 19],
      [2, -30.5, 10, 8.0, 3.5, 24],
    ];
    for (let li = 0; li < TERRACE_LAYERS.length; li++) {
      const [layer, zFront, zDepth, innerX, innerJit, wallStep] = TERRACE_LAYERS[li]!;
      const items: number[] = [];
      for (const side of [-1, 1] as const) {
        for (let d = -6 + hashDet(li, side + 3, layoutSeed) * 6; d < maxDepth + 8; d += wallStep * (0.75 + hashDet(d | 0, side + li * 7, layoutSeed) * 0.5)) {
          const r = hashDet(d | 0, side * 13 + li * 5, layoutSeed);
          const h = wallStep * (1.35 + r * 0.7);
          const w = 18 + hashDet(d | 0, side * 17 + li, layoutSeed) * 16 + layer * 6;
          const inner = innerX + Math.sin(d * 0.045 + li * 1.7 + side) * innerJit + (r - 0.5) * 2.4;
          const topY = Math.min(-0.6, -d + h * 0.08);
          items.push(side, side * (inner + w * 0.5), topY - h * 0.5, zFront - hashDet(d | 0, side * 19 + li, layoutSeed) * 2.2, w, h, zDepth, 0.88 + r * 0.24);
        }
      }
      const count = items.length / 8;
      const geom = createCanyonTerraceGeometry(layoutSeed * 7 + li * 131);
      const aLayer = new Float32Array(count);
      const aTint = new Float32Array(count);
      const mesh = new THREE.InstancedMesh(geom, this.canyonTerraceMat, count);
      mesh.userData["sharedMat"] = true;
      for (let i = 0; i < count; i++) {
        const o = i * 8;
        dummy.position.set(items[o + 1]!, items[o + 2]!, items[o + 3]!);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(items[o]! * items[o + 4]!, items[o + 5]!, items[o + 6]!);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        aLayer[i] = layer;
        aTint[i] = items[o + 7]!;
      }
      geom.setAttribute("aLayer", new THREE.InstancedBufferAttribute(aLayer, 1));
      geom.setAttribute("aTint", new THREE.InstancedBufferAttribute(aTint, 1));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      mesh.renderOrder = -4 + li;
      this.diveTerrainGroup.add(mesh);
    }

    // Side-protruding 3D bracket plate-corals jutting sideways off open gameplay cliff faces
    const bracketItems: number[] = [];
    for (let i = 0; i < obstacles.length; i++) {
      const ob = obstacles[i]!;
      if (ob.y >= 140 || ob.height < 2.4) continue;
      const touchesL = ob.x <= -worldHalf + 0.5;
      const touchesR = ob.x + ob.width >= worldHalf - 0.5;
      for (const side of [-1, 1] as const) {
        const faceX = side > 0 ? ob.x + ob.width : ob.x;
        if ((side > 0 && touchesR) || (side < 0 && touchesL)) continue;
        const probeY = ob.y + ob.height * 0.5;
        if (isPointBlocked(faceX + side * 0.25, probeY, ob.id, obstacles)) continue;
        const n = ob.height > 7 ? 2 : 1;
        for (let k = 0; k < n; k++) {
          if (hashDet(ob.id, side * 29 + k, layoutSeed) > 0.82) continue;
          const yy = ob.y + 0.9 + ((k + 0.3 + hashDet(ob.id, side * 31 + k, layoutSeed) * 0.4) / n) * (ob.height - 1.8);
          const pal = Math.floor(hashDet(ob.id, side * 37 + k, layoutSeed) * 3);
          const s = 0.75 + hashDet(ob.id, side * 41 + k, layoutSeed) * 0.55;
          bracketItems.push(faceX - side * 0.12, -yy, -0.5 - hashDet(ob.id, side * 43 + k, layoutSeed) * 2.0, side * s, pal, ob.y);
        }
      }
    }
    if (bracketItems.length > 0) {
      const count = bracketItems.length / 6;
      const m = new THREE.InstancedMesh(this.bracketCoralGeom, this.reefCoralMat, count);
      m.userData["sharedGeom"] = true;
      m.userData["sharedMat"] = true;
      for (let i = 0; i < count; i++) {
        const o = i * 6;
        const s = bracketItems[o + 3]!;
        dummy.position.set(bracketItems[o]!, bracketItems[o + 1]!, bracketItems[o + 2]!);
        // Tilt the shelf tops toward the camera so the fluted plates read as broad brackets, not slivers
        dummy.rotation.set(0.62, 0, (s > 0 ? 1 : -1) * 0.12);
        dummy.scale.set(s, Math.abs(s) * 1.1, Math.abs(s));
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);
        const depthDim = bracketItems[o + 5]! >= 48 ? 0.78 : 1;
        colTmp.setHex(BRACKET_CORAL_HEX[bracketItems[o + 4]!]!).multiplyScalar(depthDim);
        m.setColorAt(i, colTmp);
      }
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      this.diveTerrainGroup.add(m);
    }

    // Instanced distant fish schools (GPU-animated: ~20 fish per school, one school every ~17 m)
    {
      const fishPer = 20;
      const schools: number[] = [];
      for (let d = 7; d < maxDepth - 8; d += 12) {
        const r = hashDet(d, 5, layoutSeed);
        const dir = hashDet(d, 7, layoutSeed) < 0.5 ? -1 : 1;
        const far = (d / 12) % 2 > 1 ? 1 : 0;
        schools.push((r - 0.5) * 70, -(d + r * 5), -12.5 - far * 9 - hashDet(d, 11, layoutSeed) * 4, dir * (1.1 + hashDet(d, 13, layoutSeed) * 1.3));
      }
      const nSchools = schools.length / 4;
      const total = nSchools * fishPer;
      if (total > 0) {
        const geom = new THREE.InstancedBufferGeometry();
        geom.setAttribute("position", this.schoolFishGeom.getAttribute("position").clone());
        geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
        const aSchool = new Float32Array(total * 4);
        const aFish = new Float32Array(total * 4);
        for (let si = 0; si < nSchools; si++) {
          for (let f = 0; f < fishPer; f++) {
            const i = si * fishPer + f;
            for (let c = 0; c < 4; c++) aSchool[i * 4 + c] = schools[si * 4 + c]!;
            // Loose teardrop school shape, denser at its leading edge
            const u = hashDet(i, 17, layoutSeed);
            const v = hashDet(i, 19, layoutSeed);
            const along = (u - 0.35) * 7.5;
            aFish[i * 4] = -along;
            aFish[i * 4 + 1] = (v - 0.5) * (3.4 - Math.abs(along) * 0.25);
            aFish[i * 4 + 2] = hashDet(i, 23, layoutSeed) * 6.28;
            aFish[i * 4 + 3] = 0.62 + hashDet(i, 29, layoutSeed) * 0.34;
          }
        }
        geom.setAttribute("aSchool", new THREE.InstancedBufferAttribute(aSchool, 4));
        geom.setAttribute("aFish", new THREE.InstancedBufferAttribute(aFish, 4));
        geom.instanceCount = total;
        const mesh = new THREE.Mesh(geom, this.fishSchoolMat);
        mesh.userData["sharedMat"] = true;
        mesh.frustumCulled = false;
        mesh.renderOrder = -1;
        this.diveTerrainGroup.add(mesh);
      }
    }

    // ---- Dense pixel-art billboard reef (coral fans, anemones, sea-grass, tiered plates, sponges) ----
    const reefMesh = buildDecalMesh(this.decalAtlas, this.reefDecalMat, reefDecals);
    if (reefMesh) this.diveTerrainGroup.add(reefMesh);

    if (kelpTransforms.length > 0) {
      const m = new THREE.InstancedMesh(this.kelpGeom, this.kelpMat, kelpTransforms.length);
      m.userData["sharedGeom"] = true;
      m.userData["sharedMat"] = true;
      for (let i = 0; i < kelpTransforms.length; i++) {
        const it = kelpTransforms[i]!;
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(0, it.ry, 0);
        dummy.scale.set(it.w, it.h, it.w);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);
        m.setColorAt(i, colTmp.setHex(it.hex));
      }
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      this.diveTerrainGroup.add(m);
    }
  }

  // -------------------------------------------------------------------------
  // 3D Open-Air Moonlit Night Sushi Bar Scene Architecture
  // -------------------------------------------------------------------------

  private buildSushiBarArchitecture(): {
    readonly passRunner: THREE.Mesh;
    readonly leftHood: THREE.Group;
    readonly displayCase: THREE.Group;
    readonly trashHamper: THREE.Group;
    readonly neonAquaMat: THREE.MeshBasicMaterial;
    readonly neonCoralMat: THREE.MeshBasicMaterial;
    readonly neonLight: THREE.PointLight;
  } {
    const scene = this.sushiScene;

    // Warm izakaya interior hemisphere fill balanced against cool moonlit ocean air
    const hemi = new THREE.HemisphereLight("#ffdba4", "#24130a", 0.92);
    scene.add(hemi);
    const moonDir = new THREE.DirectionalLight("#8fb8e4", 0.58);
    moonDir.position.set(10, 14, -22);
    scene.add(moonDir);
    const frontWarm = new THREE.DirectionalLight("#ffcf8c", 0.62);
    frontWarm.position.set(-4, 9, 16);
    scene.add(frontWarm);

    // Distant dark silhouettes of coastal bay headlands & tiny twinkling harbor lights
    // Jagged layered karst headland silhouettes (stepped pixel-ish skyline, far layer lighter in moon haze)
    const headland = (x0: number, x1: number, peak: number, z: number, hex: number, seed: number): void => {
      const shape = new THREE.Shape();
      shape.moveTo(x0, -0.6);
      const steps = Math.max(8, Math.round((x1 - x0) * 1.6));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const env = Math.sin(t * Math.PI) ** 0.7;
        const jag = (hashDet(seed, i, 5) - 0.5) * peak * 0.34;
        const h = Math.max(0.2, peak * env + jag);
        const sx = x0 + (x1 - x0) * t;
        // stepped profile: hold height then jump (karst ledges)
        shape.lineTo(sx, Math.round(h * 4) / 4);
        shape.lineTo(sx + (x1 - x0) / steps, Math.round(h * 4) / 4);
      }
      shape.lineTo(x1, -0.6);
      shape.closePath();
      const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: hex, fog: false }));
      m.position.set(0, -0.55, z);
      scene.add(m);
    };
    headland(-44, -14, 7.2, -40, 0x1a2c4c, 11);
    headland(10, 46, 8.4, -40.5, 0x1a2c4c, 13);
    headland(-34, -8, 4.6, -36, 0x0f1d36, 17);
    headland(14, 38, 5.6, -36.5, 0x0f1d36, 19);
    // Glowing harbor lights strung along the far shore (HDR so they bloom); their soft vertical
    // color reflections are shaded directly into the night bay water (uLights / uLightCols)
    const harborMat = new THREE.MeshBasicMaterial({ fog: false });
    harborMat.color.setRGB(2.4, 1.75, 0.85);
    const harborRed = new THREE.MeshBasicMaterial({ fog: false });
    harborRed.color.setRGB(2.4, 0.7, 0.55);
    const harborCyan = new THREE.MeshBasicMaterial({ fog: false });
    harborCyan.color.setRGB(0.7, 1.9, 2.2);
    const bayLights = this.nightBayWaterMat.uniforms["uLights"]!.value as THREE.Vector4[];
    const bayCols = this.nightBayWaterMat.uniforms["uLightCols"]!.value as THREE.Color[];
    let bayN = 0;
    const addBayLight = (x: number, z: number, strength: number, r: number, g: number, b: number): void => {
      if (bayN >= bayLights.length) return;
      bayLights[bayN]!.set(x, 0, z, strength);
      bayCols[bayN]!.setRGB(r, g, b);
      bayN++;
    };
    const harborXs = [-27.5, -25.2, -22.8, -21.5, -19.8, -17.9, -16.6, -15.4, 12.6, 13.8, 14.9, 16.4, 18.1, 19.2, 20.6, 22.1, 24.4];
    for (let i = 0; i < harborXs.length; i++) {
      const hx = harborXs[i]!;
      const hy = -0.3 + hashDet(Math.round(hx * 10), 3) * 0.55;
      const red = i % 5 === 2;
      const dot = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.24, 0.1), red ? harborRed : harborMat);
      dot.position.set(hx, hy, -33.5);
      scene.add(dot);
      if (red) addBayLight(hx, -33.4, 0.5, 1.0, 0.36, 0.28);
      else addBayLight(hx, -33.4, 0.42 + hashDet(i, 9) * 0.2, 1.0, 0.7, 0.32);
    }
    // Small moored fishing boats bobbing out in the bay: dark hulls, cabin glow and a mast lamp
    const boatHullMat = new THREE.MeshBasicMaterial({ color: 0x0a1424, fog: false });
    const boatCabinMat = new THREE.MeshBasicMaterial({ color: 0x14223a, fog: false });
    const boatWindowMat = new THREE.MeshBasicMaterial({ fog: false });
    boatWindowMat.color.setRGB(1.9, 1.3, 0.6);
    const boats: ReadonlyArray<readonly [number, number, number, boolean]> = [
      [-11.5, -27, 1.0, false],
      [17.5, -25, 1.2, true],
      [-21, -30, 0.8, true],
    ];
    for (const [bx, bz, bs, cyanMast] of boats) {
      const boat = new THREE.Group();
      const hull = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.32, 0.6), boatHullMat);
      hull.position.set(0, 0.06, 0);
      boat.add(hull);
      const bow = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 0.56), boatHullMat);
      bow.position.set(1.18, 0.14, 0);
      bow.rotation.z = 0.5;
      boat.add(bow);
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.42, 0.5), boatCabinMat);
      cabin.position.set(-0.3, 0.42, 0);
      boat.add(cabin);
      const win = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.12, 0.52), boatWindowMat);
      win.position.set(-0.3, 0.46, 0);
      boat.add(win);
      const mast = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.3, 0.05), boatHullMat);
      mast.position.set(0.2, 0.9, 0);
      boat.add(mast);
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.13, 0.1), cyanMast ? harborCyan : harborMat);
      lamp.position.set(0.2, 1.6, 0);
      boat.add(lamp);
      boat.scale.setScalar(bs);
      boat.position.set(bx, -0.62, bz);
      scene.add(boat);
      addBayLight(bx - 0.3 * bs, bz + 0.4, 0.55, 1.0, 0.66, 0.3);
      addBayLight(bx + 0.2 * bs, bz + 0.3, 0.6, cyanMast ? 0.35 : 1.0, cyanMast ? 0.9 : 0.72, cyanMast ? 1.0 : 0.34);
    }

    const darkCedar = new THREE.MeshLambertMaterial({ color: 0x2f1b10 });
    const warmCedar = new THREE.MeshLambertMaterial({ color: 0x56321b, map: this.woodTex });
    const hinokiTop = new THREE.MeshStandardMaterial({ color: 0xe3b87a, map: this.woodTex, roughness: 0.42, metalness: 0.04 });
    const slatDark = new THREE.MeshLambertMaterial({ color: 0x3b2112, map: this.woodTex });
    const slatWarm = new THREE.MeshLambertMaterial({ color: 0x7a4626, map: this.woodTex });
    const floorTex = this.woodTex.clone();
    floorTex.repeat.set(6, 4.2);
    floorTex.needsUpdate = true;
    // Dark warm-stained matte veranda boards (Lambert: no grey specular checker glare under the lanterns)
    const floorMat = new THREE.MeshLambertMaterial({ color: 0x3e2414, map: floorTex });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xe2b14c, roughness: 0.24, metalness: 0.84 });
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x22262d, roughness: 0.55, metalness: 0.65 });
    const stainlessMat = new THREE.MeshStandardMaterial({ color: 0xc2ccd6, roughness: 0.30, metalness: 0.74 });
    const norenMat = new THREE.MeshLambertMaterial({ color: 0x172d4a, side: THREE.DoubleSide });
    // Pixel wood-grain diorama shading on all timber (texel-matched dither + warm/cool ramp shift)
    for (const m of [darkCedar, warmCedar, hinokiTop, slatDark, slatWarm]) {
      applyPixelDiorama(m, { texelsPerUnit: 12, levels: 7, strength: 0.7 });
    }
    applyPixelDiorama(floorMat, { texelsPerUnit: 12, levels: 6, strength: 0.42 });

    // Planked warm veranda deck floor extending cleanly to the bottom edge of the camera frustum
    const floor = new THREE.Mesh(new THREE.BoxGeometry(36, 0.36, 17.5), floorMat);
    floor.position.set(0, -3.55, 4.75);
    scene.add(floor);
    // Extended foreground apron & side wings visible only when pulled back on portrait/ultrawide screens
    const floorApron = new THREE.Mesh(new THREE.BoxGeometry(58, 0.36, 22), floorMat);
    floorApron.position.set(0, -3.555, 24.45);
    scene.add(floorApron);

    // Soft 1D falloff ramp shared by floor contact shadows & amber lantern reflections (alphaMap uses G)
    const rampPx = new Uint8Array(32 * 32 * 4);
    for (let i = 0; i < 32; i++) {
      for (let j = 0; j < 32; j++) {
        const across = Math.sin(((j + 0.5) / 32) * Math.PI);
        const v = Math.round(255 * Math.pow(1 - i / 31, 1.6) * Math.pow(across, 0.8));
        const o = (i * 32 + j) * 4;
        rampPx[o] = v;
        rampPx[o + 1] = v;
        rampPx[o + 2] = v;
        rampPx[o + 3] = 255;
      }
    }
    const falloffTex = new THREE.DataTexture(rampPx, 32, 32, THREE.RGBAFormat, THREE.UnsignedByteType);
    falloffTex.magFilter = THREE.LinearFilter;
    falloffTex.minFilter = THREE.LinearFilter;
    falloffTex.colorSpace = THREE.NoColorSpace;
    falloffTex.needsUpdate = true;
    // Contact shadow pooled along the foot of the bar counter
    const counterShadowGeom = new THREE.PlaneGeometry(27.4, 1.9);
    counterShadowGeom.rotateX(-Math.PI * 0.5);
    counterShadowGeom.rotateY(Math.PI);
    const counterShadow = new THREE.Mesh(
      counterShadowGeom,
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.72, alphaMap: falloffTex, depthWrite: false }),
    );
    counterShadow.position.set(0, -3.355, 0.42 + 0.95);
    counterShadow.renderOrder = 1;
    scene.add(counterShadow);
    // Glossy amber lantern reflections streaking down the stained boards toward the viewer
    const reflMatFloor = new THREE.MeshBasicMaterial({
      color: 0xff9a3c,
      transparent: true,
      opacity: 0.22,
      alphaMap: falloffTex,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    for (const rx of [-10.9, -6.55, -2.2, 2.15, 6.5, 10.85]) {
      const g = new THREE.PlaneGeometry(2.2, 7.5);
      g.rotateX(-Math.PI * 0.5);
      g.rotateY(Math.PI);
      const refl = new THREE.Mesh(g, reflMatFloor);
      refl.position.set(rx * 1.08, -3.35, 1.7 + 3.25);
      refl.renderOrder = 2;
      scene.add(refl);
    }

    // Open-air seaside timber deck balustrade railing along z = -3.65 (leaves full moonlit bay open)
    const railTop = new THREE.Mesh(new THREE.BoxGeometry(32, 0.18, 0.28), warmCedar);
    railTop.position.set(0, -0.22, -3.65);
    scene.add(railTop);
    const railMid = new THREE.Mesh(new THREE.BoxGeometry(32, 0.10, 0.16), darkCedar);
    railMid.position.set(0, -1.35, -3.65);
    scene.add(railMid);
    const railBase = new THREE.Mesh(new THREE.BoxGeometry(32, 0.24, 0.24), darkCedar);
    railBase.position.set(0, -3.22, -3.65);
    scene.add(railBase);
    for (let px = -14.8; px <= 14.8; px += 0.92) {
      const bal = new THREE.Mesh(new THREE.BoxGeometry(0.10, 2.95, 0.10), darkCedar);
      bal.position.set(px, -1.78, -3.65);
      scene.add(bal);
    }

    // Structural veranda cedar timber pillars leaving a wide unobstructed central moonlit bay span
    for (const cx of [-13.1, -6.55, 6.85, 13.1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.42, 8.2, 0.42), darkCedar);
      post.position.set(cx, 0.55, -3.52);
      scene.add(post);
      const collar = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.24, 0.52), brassMat);
      collar.position.set(cx, -3.18, -3.52);
      scene.add(collar);
    }

    // Dramatic overhanging 3D sloped timber veranda roof fascia & exposed transverse rafters
    const fasciaBack = new THREE.Mesh(new THREE.BoxGeometry(34, 0.56, 0.55), darkCedar);
    fasciaBack.position.set(0, 4.18, -3.45);
    scene.add(fasciaBack);
    const ceilingDeck = new THREE.Mesh(new THREE.BoxGeometry(35, 0.30, 8.6), darkCedar);
    ceilingDeck.position.set(0, 4.92, -0.15);
    ceilingDeck.rotation.x = 0.11;
    scene.add(ceilingDeck);
    const fasciaFront = new THREE.Mesh(new THREE.BoxGeometry(35, 0.62, 0.46), warmCedar);
    fasciaFront.position.set(0, 5.05, 3.85);
    scene.add(fasciaFront);
    for (let rx = -14.4; rx <= 14.4; rx += 2.2) {
      const rafter = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.36, 8.2), warmCedar);
      rafter.position.set(rx, 4.62, -0.10);
      rafter.rotation.x = 0.11;
      scene.add(rafter);
    }

    // Short traditional scalloped indigo noren fabric valances tucked near outer wings
    const norenRanges: ReadonlyArray<readonly [number, number]> = [
      [-12.5, -7.2],
      [8.0, 12.6],
    ];
    for (const [nx0, nx1] of norenRanges) {
      const panels = 4;
      const pw = (nx1 - nx0) / panels;
      for (let i = 0; i < panels; i++) {
        const cloth = new THREE.Mesh(new THREE.BoxGeometry(pw - 0.10, 0.92, 0.05), norenMat);
        cloth.position.set(nx0 + (i + 0.5) * pw, 3.44, -3.28);
        scene.add(cloth);
      }
    }

    // Glowing lathe-turned 3D hanging chochin paper lanterns + cozy amber PointLights
    const lanternProfile = [
      new THREE.Vector2(0.0, -0.58),
      new THREE.Vector2(0.24, -0.54),
      new THREE.Vector2(0.46, -0.34),
      new THREE.Vector2(0.54, 0.0),
      new THREE.Vector2(0.46, 0.34),
      new THREE.Vector2(0.24, 0.54),
      new THREE.Vector2(0.0, 0.58),
    ];
    const lanternGeom = new THREE.LatheGeometry(lanternProfile, 14);
    const lanternXs = [-10.9, -6.55, -2.2, 2.15, 6.5, 10.85];
    for (let i = 0; i < lanternXs.length; i++) {
      const lx = lanternXs[i]!;
      const isWarmAmber = i % 2 === 0;
      const holder = new THREE.Group();
      holder.position.set(lx, 4.35, -1.65);

      const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.95, 5), ironMat);
      cord.position.set(0, -0.47, 0);
      holder.add(cord);

      const paperMat = new THREE.MeshStandardMaterial({
        color: isWarmAmber ? 0xffd27a : 0xff9a52,
        emissive: isWarmAmber ? 0xff9c2a : 0xe85324,
        emissiveIntensity: 1.35,
        roughness: 0.72,
      });
      const body = new THREE.Mesh(lanternGeom, paperMat);
      body.position.set(0, -1.32, 0);
      holder.add(body);

      for (const cy of [-0.78, -1.86]) {
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.11, 12), darkCedar);
        cap.position.set(0, cy, 0);
        holder.add(cap);
      }
      // Subtle rib hoops hugging paper body
      for (const ry of [-1.56, -1.32, -1.08]) {
        const r = ry === -1.32 ? 0.545 : 0.49;
        const rib = new THREE.Mesh(new THREE.TorusGeometry(r, 0.015, 4, 16), darkCedar);
        rib.rotation.x = Math.PI * 0.5;
        rib.position.set(0, ry, 0);
        holder.add(rib);
      }
      scene.add(holder);
      this.sushiLanterns.push(holder);

      if (i === 0 || i === 2 || i === 4) {
        const pt = new THREE.PointLight(0xffa947, 16, 19, 1.35);
        pt.position.set(lx, 2.35, -0.1);
        scene.add(pt);
        this.sushiLanternLights.push(pt);
      }
    }

    // Floating walnut liquor & sake bottle shelves
    const buildBottleShelf = (
      bottles: ReadonlyArray<readonly [number, number, number, number]>,
      simY: number,
      x0: number,
      x1: number,
    ) => {
      const wy = -simY;
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, 0.14, 0.56), warmCedar);
      shelf.position.set((x0 + x1) * 0.5, wy, -2.95);
      scene.add(shelf);
      for (const bx of [x0 + 0.35, x1 - 0.35]) {
        const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 4.2 - wy, 5), ironMat);
        rod.position.set(bx, (4.2 + wy) * 0.5, -3.02);
        scene.add(rod);
      }
      for (const [bx, rad, h, hex] of bottles) {
        const bMat = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.22, metalness: 0.18 });
        const body = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad * 1.04, h * 0.72, 9), bMat);
        body.position.set(bx, wy + 0.07 + h * 0.36, -2.92);
        scene.add(body);
        const neck = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.38, rad * 0.55, h * 0.30, 8), bMat);
        neck.position.set(bx, wy + 0.07 + h * 0.85, -2.92);
        scene.add(neck);
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.42, rad * 0.42, 0.06, 8), brassMat);
        cap.position.set(bx, wy + 0.07 + h * 1.01, -2.92);
        scene.add(cap);
      }
    };
    buildBottleShelf(UPPER_BOTTLES_LEFT, -1.92, -11.48, -5.94);
    buildBottleShelf(UPPER_BOTTLES_RIGHT, -3.12, 5.36, 7.66);

    // Warm red/pink pixel LED dot-matrix OPEN sign (5x7 glyphs) between Chef Kuro's hood and the dining bay
    const neonGroup = new THREE.Group();
    neonGroup.position.set(-4.95, 2.52, -2.18);
    const neonBack = new THREE.Mesh(
      new THREE.BoxGeometry(2.62, 1.02, 0.1),
      new THREE.MeshBasicMaterial({ color: 0x140810 }),
    );
    neonGroup.add(neonBack);
    const neonCase = new THREE.Mesh(new THREE.BoxGeometry(2.74, 1.14, 0.06), ironMat);
    neonCase.position.set(0, 0, -0.04);
    neonGroup.add(neonCase);
    const neonAquaMat = new THREE.MeshBasicMaterial({ color: 0xff6aa0 }); // pink chaser frame
    const neonCoralMat = new THREE.MeshBasicMaterial({ color: 0xff3048 }); // red glyph LEDs
    const GLYPHS: readonly (readonly string[])[] = [
      [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
      ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
      ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
      ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
    ];
    const pitch = 0.088;
    const glyphW = 5 * pitch;
    const gap = pitch * 1.4;
    const totalW = GLYPHS.length * glyphW + (GLYPHS.length - 1) * gap;
    const ledPts: Array<readonly [number, number]> = [];
    for (let gi = 0; gi < GLYPHS.length; gi++) {
      const rows = GLYPHS[gi]!;
      const gx0 = -totalW * 0.5 + gi * (glyphW + gap);
      for (let ry = 0; ry < rows.length; ry++) {
        const row = rows[ry]!;
        for (let cx = 0; cx < row.length; cx++) {
          if (row[cx] === "#") ledPts.push([gx0 + (cx + 0.5) * pitch, (3 - ry) * pitch]);
        }
      }
    }
    const ledGeom = new THREE.BoxGeometry(pitch * 0.72, pitch * 0.72, 0.04);
    const leds = new THREE.InstancedMesh(ledGeom, neonCoralMat, ledPts.length);
    const ledM = new THREE.Matrix4();
    for (let i = 0; i < ledPts.length; i++) {
      ledM.makeTranslation(ledPts[i]![0], ledPts[i]![1], 0.07);
      leds.setMatrixAt(i, ledM);
    }
    leds.instanceMatrix.needsUpdate = true;
    neonGroup.add(leds);
    const framePts: Array<readonly [number, number]> = [];
    const fw = 1.22;
    const fh = 0.43;
    for (let x = -fw; x <= fw + 0.001; x += 0.122) {
      framePts.push([x, fh], [x, -fh]);
    }
    for (let y = -fh + 0.122; y < fh - 0.06; y += 0.122) {
      framePts.push([-fw, y], [fw, y]);
    }
    const frameLeds = new THREE.InstancedMesh(new THREE.BoxGeometry(0.05, 0.05, 0.04), neonAquaMat, framePts.length);
    for (let i = 0; i < framePts.length; i++) {
      ledM.makeTranslation(framePts[i]![0], framePts[i]![1], 0.07);
      frameLeds.setMatrixAt(i, ledM);
    }
    frameLeds.instanceMatrix.needsUpdate = true;
    neonGroup.add(frameLeds);
    for (const wx of [-0.95, 0.95]) {
      const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1.8, 4), ironMat);
      wire.position.set(wx, 1.4, 0);
      neonGroup.add(wire);
    }
    scene.add(neonGroup);
    const neonLight = new THREE.PointLight(0xff4060, 4.5, 7.5, 1.6);
    neonLight.position.set(-4.95, 2.4, -1.2);
    scene.add(neonLight);

    // Upper sake beam: a shelf of isshobin bottles with hanging wooden oshinagaki menu plaques below
    const sakeBeam = new THREE.Mesh(new THREE.BoxGeometry(8.6, 0.14, 0.42), warmCedar);
    sakeBeam.position.set(0.15, 3.93, -3.02);
    scene.add(sakeBeam);
    const beamBracket = new THREE.Mesh(new THREE.BoxGeometry(8.6, 0.2, 0.1), darkCedar);
    beamBracket.position.set(0.15, 3.82, -3.2);
    scene.add(beamBracket);
    const sakeHex = [0x2f6a3a, 0x6a3a1a, 0xb8cfc4, 0x1f3f6a, 0x2f6a3a, 0x8a2a2a, 0x6a3a1a];
    const labelMat = new THREE.MeshLambertMaterial({ color: 0xf2e6c8 });
    const sakeMats = sakeHex.map((hex) => new THREE.MeshStandardMaterial({ color: hex, roughness: 0.2, metalness: 0.15 }));
    let bi = 0;
    for (let bx = -3.95; bx <= 4.2; bx += 0.36, bi++) {
      const tall = 0.42 + hashDet(bi, 3, 601) * 0.14;
      const mat = sakeMats[bi % sakeMats.length]!;
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.08, tall * 0.68, 8), mat);
      body.position.set(bx, 4.0 + tall * 0.34, -2.98);
      scene.add(body);
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.05, tall * 0.3, 6), mat);
      neck.position.set(bx, 4.0 + tall * 0.83, -2.98);
      scene.add(neck);
      const label = new THREE.Mesh(new THREE.BoxGeometry(0.1, tall * 0.3, 0.02), labelMat);
      label.position.set(bx, 4.0 + tall * 0.3, -2.9);
      scene.add(label);
    }
    const plaques: DecalItem[] = [];
    for (let k = 0; k < 9; k++) {
      const px = -3.55 + k * 0.9;
      const h = 0.86 + hashDet(k, 5, 607) * 0.1;
      plaques.push({ name: k % 2 === 0 ? "plaque_a" : "plaque_b", x: px, y: 3.78 - h, z: -3.0, h });
    }
    // Dark-pink pixel sakura branches reaching in under the upper-right eaves
    plaques.push({ name: "sakura_a", x: 11.2, y: 3.35, z: -2.35, h: 2.5, sway: 0.03 });
    plaques.push({ name: "sakura_b", x: 13.8, y: 2.4, z: -2.2, h: 2.0, sway: 0.03 });
    plaques.push({ name: "sakura_b", x: 8.8, y: 4.1, z: -2.5, h: 1.5, sway: 0.025, r: 0.86, g: 0.82, b: 0.9 });
    const plaqueMesh = buildDecalMesh(this.decalAtlas, this.sushiDecalMat, plaques);
    if (plaqueMesh) scene.add(plaqueMesh);

    // ONE brushed-stainless exhaust hood above Chef Kuro's prep station
    const buildHood = (topW: number, botW: number, height: number): THREE.Group => {
      const g = new THREE.Group();
      const flue = new THREE.Mesh(new THREE.BoxGeometry(topW * 0.52, 0.9, 1.15), stainlessMat);
      flue.position.set(0, height * 0.5 + 0.4, 0);
      g.add(flue);
      const skirt = new THREE.Mesh(new THREE.CylinderGeometry(topW * 0.54, botW * 0.62, height, 4), stainlessMat);
      skirt.rotation.y = Math.PI * 0.25;
      skirt.scale.set(1.12, 1, 0.68);
      g.add(skirt);
      const lip = new THREE.Mesh(new THREE.BoxGeometry(botW, 0.16, 1.68), stainlessMat);
      lip.position.set(0, -height * 0.5, 0);
      g.add(lip);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(botW * 0.86, 0.05, 0.28), new THREE.MeshBasicMaterial({ color: 0xfff3cc }));
      strip.position.set(0, -height * 0.5 - 0.07, 0.18);
      g.add(strip);
      return g;
    };
    const leftHood = buildHood(2.1, 3.25, 1.05);
    leftHood.position.set(-8.1, 3.05, -1.15);
    scene.add(leftHood);

    // Hero continuous 3D varnished hinoki cypress bar counter with wood-slat vertical ribbing
    const counterBase = new THREE.Mesh(new THREE.BoxGeometry(27.0, 2.74, 1.48), slatDark);
    counterBase.position.set(0, -2.02, -0.32);
    scene.add(counterBase);
    for (let sx = -13.1; sx <= 13.1; sx += 0.56) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.28, 2.52, 0.09), slatWarm);
      slat.position.set(sx, -2.04, 0.44);
      scene.add(slat);
    }
    const counterTex = this.woodTex.clone();
    counterTex.repeat.set(7, 1);
    counterTex.needsUpdate = true;
    hinokiTop.map = counterTex;
    hinokiTop.needsUpdate = true;
    const counterSlab = new THREE.Mesh(new THREE.BoxGeometry(27.6, 0.28, 1.98), hinokiTop);
    counterSlab.position.set(0, -0.58, -0.22);
    scene.add(counterSlab);
    const counterTrim = new THREE.Mesh(new THREE.BoxGeometry(27.62, 0.08, 2.02), new THREE.MeshLambertMaterial({ color: 0x6f4320 }));
    counterTrim.position.set(0, -0.74, -0.22);
    scene.add(counterTrim);

    // Polished brushed-brass footrest rail running along the bar kickboard
    const footRail = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 26.8, 10), brassMat);
    footRail.rotation.z = Math.PI * 0.5;
    footRail.position.set(0, -2.54, 0.78);
    scene.add(footRail);
    for (let bx = -10.5; bx <= 10.5; bx += 3.5) {
      const brk = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.12, 0.36), ironMat);
      brk.position.set(bx, -2.54, 0.60);
      scene.add(brk);
    }

    // Golden lacquer mat marking Chef Kuro's kitchen pass
    const passRunner = new THREE.Mesh(
      new THREE.BoxGeometry(3.15, 0.05, 1.25),
      new THREE.MeshLambertMaterial({ color: 0xefa92b }),
    );
    passRunner.position.set(-8.1, -0.42, 0.02);
    scene.add(passRunner);

    // Lit 3D glass refrigerated sushi display case (neta-bako)
    const displayCase = new THREE.Group();
    const caseW = 2.48;
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(caseW + 0.08, 0.24, 0.94), ironMat);
    plinth.position.set(0, 0.12, 0);
    displayCase.add(plinth);
    const cedarTray = new THREE.Mesh(new THREE.BoxGeometry(caseW - 0.16, 0.08, 0.72), hinokiTop);
    cedarTray.position.set(0, 0.28, 0);
    displayCase.add(cedarTray);
    // Warm backlit interior (pixel nigiri sprites are drawn inside the case each frame)
    const backGlow = new THREE.Mesh(new THREE.PlaneGeometry(caseW - 0.2, 0.46), new THREE.MeshBasicMaterial({ color: 0xffe2a8 }));
    backGlow.position.set(0, 0.54, -0.37);
    displayCase.add(backGlow);
    const iceBed = new THREE.Mesh(new THREE.BoxGeometry(caseW - 0.22, 0.05, 0.62), new THREE.MeshBasicMaterial({ color: 0xd8f2ff }));
    iceBed.position.set(0, 0.335, 0.02);
    displayCase.add(iceBed);
    const caseLight = new THREE.PointLight(0xffe8c0, 2.4, 3.4, 1.6);
    caseLight.position.set(0, 0.72, 0.35);
    displayCase.add(caseLight);
    for (const [gx, gr] of [[-0.78, 0.5], [-0.58, 0.32], [0.62, 0.42]] as const) {
      const glint = new THREE.Mesh(
        new THREE.PlaneGeometry(0.05, gr),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false }),
      );
      glint.rotation.z = 0.55;
      glint.position.set(gx, 0.52, 0.47);
      glint.renderOrder = 25;
      displayCase.add(glint);
    }
    for (const side of [-1, 1] as const) {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.74, 0.92), stainlessMat);
      cap.position.set(side * (caseW * 0.5), 0.46, 0);
      displayCase.add(cap);
    }
    const topBar = new THREE.Mesh(new THREE.BoxGeometry(caseW + 0.10, 0.11, 0.78), stainlessMat);
    topBar.position.set(0, 0.84, -0.06);
    displayCase.add(topBar);
    const ledBar = new THREE.Mesh(new THREE.BoxGeometry(caseW - 0.18, 0.04, 0.22), new THREE.MeshBasicMaterial({ color: 0xfff9e0 }));
    ledBar.position.set(0, 0.77, -0.04);
    displayCase.add(ledBar);
    const glassBox = new THREE.Mesh(
      new THREE.BoxGeometry(caseW - 0.06, 0.58, 0.88),
      new THREE.MeshStandardMaterial({
        color: 0xd6f4ff,
        emissive: 0x5fb8d8,
        emissiveIntensity: 0.22,
        transparent: true,
        opacity: 0.2,
        roughness: 0.06,
        metalness: 0.2,
        depthWrite: false,
      }),
    );
    glassBox.position.set(0, 0.52, 0.01);
    displayCase.add(glassBox);
    displayCase.position.set(9.35, -0.44, -0.08);
    scene.add(displayCase);

    // Compact wooden dish-scrap hamper beside trash station
    const trashHamper = new THREE.Group();
    const binBody = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.64, 0.78), darkCedar);
    binBody.position.set(0, 0.32, 0);
    trashHamper.add(binBody);
    const binRim = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.10, 0.88), hinokiTop);
    binRim.position.set(0, 0.66, 0);
    trashHamper.add(binRim);
    trashHamper.position.set(10.85, -0.44, -0.08);
    scene.add(trashHamper);

    // Pool of 14 sunny-yellow cushioned 3D oak bar stools behind the counter
    const cushionMat = new THREE.MeshLambertMaterial({ color: 0xffd83a, emissive: 0x3a2600 });
    const cushionRimMat = new THREE.MeshLambertMaterial({ color: 0xd88a14 });
    const cushionHiMat = new THREE.MeshBasicMaterial({ color: 0xfff1a0 });
    const piping = new THREE.MeshLambertMaterial({ color: 0x8a4a10 });
    // Counter place settings: lacquered chopsticks on a hashi rest, soy dish & celadon teacup
    const chopMat = new THREE.MeshLambertMaterial({ color: 0xb8322a });
    const chopTipMat = new THREE.MeshLambertMaterial({ color: 0xf2e2c0 });
    const restMat = new THREE.MeshLambertMaterial({ color: 0x2a3a5a });
    const dishMat = new THREE.MeshLambertMaterial({ color: 0xf0ece2 });
    const soyMat = new THREE.MeshBasicMaterial({ color: 0x2a1208 });
    const cupMat = new THREE.MeshLambertMaterial({ color: 0x8cc4a2 });
    const cupRimMat = new THREE.MeshLambertMaterial({ color: 0x4a7a62 });
    const teaMat = new THREE.MeshBasicMaterial({ color: 0x9ab04a });
    for (let i = 0; i < 14; i++) {
      const set = new THREE.Group();
      for (const dz of [-0.035, 0.035]) {
        const stick = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.025, 0.025), chopMat);
        stick.position.set(0, 0.05, dz);
        stick.rotation.y = dz * 0.6;
        set.add(stick);
        const tip = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.026, 0.026), chopTipMat);
        tip.position.set(-0.27, 0.05, dz * 0.8);
        set.add(tip);
      }
      const rest = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.04, 0.12), restMat);
      rest.position.set(0.18, 0.02, 0);
      set.add(rest);
      const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.12, 0.05, 10), dishMat);
      dish.position.set(-0.62, 0.025, 0.22);
      set.add(dish);
      const soy = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.012, 10), soyMat);
      soy.position.set(-0.62, 0.052, 0.22);
      set.add(soy);
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.085, 0.2, 10), cupMat);
      cup.position.set(-0.95, 0.1, -0.06);
      set.add(cup);
      const cupRim = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.115, 0.03, 10), cupRimMat);
      cupRim.position.set(-0.95, 0.19, -0.06);
      set.add(cupRim);
      const tea = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.01, 10), teaMat);
      tea.position.set(-0.95, 0.205, -0.06);
      set.add(tea);
      set.visible = false;
      scene.add(set);
      this.sushiPlaceSettings.push(set);

      const stool = new THREE.Group();
      const seatBase = new THREE.Mesh(new THREE.CylinderGeometry(0.66, 0.60, 0.16, 12), cushionRimMat);
      seatBase.position.set(0, -0.54, 0);
      stool.add(seatBase);
      const cushion = new THREE.Mesh(new THREE.CylinderGeometry(0.64, 0.66, 0.24, 12), cushionMat);
      cushion.position.set(0, -0.36, 0);
      stool.add(cushion);
      // Crisp cushion top highlight ring + stitched piping band
      const hiRing = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.035, 4, 16), cushionHiMat);
      hiRing.rotation.x = Math.PI * 0.5;
      hiRing.position.set(0, -0.235, 0);
      stool.add(hiRing);
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.665, 0.665, 0.04, 12), piping);
      pipe.position.set(0, -0.46, 0);
      stool.add(pipe);
      for (const sx of [-0.36, 0.36]) {
        const spindle = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.78, 6), warmCedar);
        spindle.position.set(sx, 0.02, -0.44);
        stool.add(spindle);
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.045, 2.75, 6), darkCedar);
        leg.position.set(sx, -1.96, -0.22);
        stool.add(leg);
      }
      const backrest = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.26, 0.16), warmCedar);
      backrest.position.set(0, 0.42, -0.46);
      stool.add(backrest);
      stool.visible = false;
      scene.add(stool);
      this.sushiStools.push(stool);
    }

    return {
      passRunner,
      leftHood,
      displayCase,
      trashHamper,
      neonAquaMat,
      neonCoralMat,
      neonLight,
    };
  }

  // -------------------------------------------------------------------------
  // Sprite Lookup & Per-Frame Entity Emission
  // -------------------------------------------------------------------------

  private getFrame(key: string, frameIndex: number): AtlasFrameRect | undefined {
    const list = this.atlas.frames.get(key);
    if (!list || list.length === 0) return undefined;
    return list[((frameIndex % list.length) + list.length) % list.length];
  }

  private findPrevCreature(prevList: readonly DiveCreature[], id: number): DiveCreature | null {
    for (let i = 0; i < prevList.length; i++) {
      const c = prevList[i]!;
      if (c.id === id) return c;
    }
    return null;
  }

  /**
   * Pick one of 4 looks per archetype by guest id, then step past any same-archetype guest seated
   * directly beside them (allocation-free O(n^2) over <= 14 seats) so neighbours never look like twins.
   */
  private patronSub(c: ServiceCustomer, list: readonly ServiceCustomer[]): number {
    // Greedy colouring in id order: a guest only yields to lower-id same-archetype seat neighbours,
    // whose final looks are resolved first (recursion strictly descends ids, so it terminates).
    let left = -1;
    let right = -1;
    for (let i = 0; i < list.length; i++) {
      const o = list[i]!;
      if (o.id >= c.id || o.archetypeId !== c.archetypeId) continue;
      if (o.seatIndex === c.seatIndex - 1) left = this.patronSub(o, list);
      else if (o.seatIndex === c.seatIndex + 1) right = this.patronSub(o, list);
    }
    let sub = (c.id * 3 + 1) & 3;
    for (let k = 0; k < 4 && (sub === left || sub === right); k++) sub = (sub + 1) & 3;
    return sub;
  }

  /**
   * Deterministically map each seated customer to one of the 6 raster patron portraits, keeping the
   * pick locked for the customer's visit. Prefers portraits unused anywhere at the counter when
   * <= 6 guests are seated, and always excludes immediate left/right seat neighbors so adjacent
   * patrons are never clones.
   */
  private resolvePatronCastSlot(c: ServiceCustomer, list: readonly ServiceCustomer[]): number {
    const existing = this.customerCastSlots.get(c.id);
    if (existing !== undefined) return existing;
    const total = CAST_PATRON_KEYS.length;
    let allMask = 0;
    let neighborMask = 0;
    for (let i = 0; i < list.length; i++) {
      const o = list[i]!;
      if (o.id === c.id) continue;
      let slot = this.customerCastSlots.get(o.id);
      if (slot === undefined) {
        if (o.id > c.id) continue;
        slot = this.resolvePatronCastSlot(o, list);
      }
      const bit = 1 << slot;
      allMask |= bit;
      if (Math.abs(o.seatIndex - c.seatIndex) === 1) neighborMask |= bit;
    }
    const base = ((Math.imul(c.id, 5) + c.seatIndex) % total + total) % total;
    const fullMask = (1 << total) - 1;
    const avoidMask = (allMask & fullMask) !== fullMask ? allMask : neighborMask;
    let chosen = base;
    for (let k = 0; k < total; k++) {
      const cand = (base + k) % total;
      if ((avoidMask & (1 << cand)) === 0) {
        chosen = cand;
        break;
      }
    }
    this.customerCastSlots.set(c.id, chosen);
    return chosen;
  }

  private findPrevCustomer(prevList: readonly ServiceCustomer[], id: number): ServiceCustomer | null {
    for (let i = 0; i < prevList.length; i++) {
      const c = prevList[i]!;
      if (c.id === id) return c;
    }
    return null;
  }

  private emitPooledParticles(wz: number): void {
    const vfx = this.vfx;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (vfx.active[i] === 0) continue;
      const lifeRatio = (vfx.life[i] ?? 0) / Math.max(0.001, vfx.maxLife[i] ?? 1);
      const mode = vfx.mode[i] ?? 0;
      const isRing = mode === PARTICLE_RING;
      const isBubble = mode === PARTICLE_BUBBLE;
      const baseSz = isRing ? (vfx.size[i] ?? 0.5) : (vfx.size[i] ?? 0.15) * (0.64 + lifeRatio * 0.42);
      const sz = isBubble ? baseSz * 1.48 : baseSz;
      this.primFore.pushQuad(
        vfx.x[i] ?? 0,
        -(vfx.y[i] ?? 0),
        wz + (i & 7) * 0.004,
        sz,
        sz,
        vfx.rot[i] ?? 0,
        isBubble ? 0.34 : (vfx.r[i] ?? 1),
        isBubble ? 0.96 : (vfx.g[i] ?? 1),
        isBubble ? 0.98 : (vfx.b[i] ?? 1),
        (vfx.a[i] ?? 1) * (isRing ? lifeRatio * lifeRatio : Math.min(1, lifeRatio * (isBubble ? 1.18 : 1.0))),
        mode,
      );
    }
  }

  private populateSushiSprites(
    prevSushi: SushiServiceState | null,
    sushi: SushiServiceState | null,
    alpha: number,
    frameDt: number,
    t: number,
    reducedMotion: boolean,
  ): void {
    const passX = sushi ? sushi.kitchenPassX : -8.1;
    const wasabiX = sushi ? sushi.wasabiStationX : -10.5;
    const drinkX = sushi ? sushi.drinkStationX : -5.6;
    const trashX = sushi ? sushi.trashBinX : 10.4;
    const animScale = reducedMotion ? 0.35 : 1.0;
    const displayX = Math.max(9.2, trashX - 0.9);

    this.sushiPassRunner.position.x = passX;
    this.sushiLeftHood.position.x = passX;
    this.sushiDisplayCase.position.x = displayX;
    this.sushiTrashHamper.position.x = trashX + 0.35;

    // Gentle ocean-breeze lantern sway & warm flicker; feed the sprite shader's amber point-light falloff
    const lanternCount = Math.min(this.sushiLanterns.length, SPRITE_MAX_LANTERNS);
    for (let i = 0; i < this.sushiLanterns.length; i++) {
      const lantern = this.sushiLanterns[i]!;
      const sway = Math.sin(t * 1.45 * animScale + i * 1.15) * (reducedMotion ? 0.01 : 0.045);
      lantern.rotation.z = sway;
      if (i < lanternCount) {
        const glow = 0.62 + 0.05 * Math.sin(t * 4.2 + i * 2.1);
        // Paper body hangs 1.32 below the pivot; sway swings it sideways
        this.lanternUniform[i]!.set(lantern.position.x + Math.sin(sway) * 1.32, lantern.position.y - 1.32, lantern.position.z, glow);
      }
    }
    for (let i = 0; i < this.sushiLanternLights.length; i++) {
      this.sushiLanternLights[i]!.intensity = 15.5 + Math.sin(t * 4.2 + i * 2.1) * 1.1;
    }

    const isOpen = sushi ? sushi.isOpen : true;
    const flicker = isOpen ? 0.93 + 0.07 * Math.sin(t * 7.3) * Math.sin(t * 17.1 + 0.8) : 0.42;
    // Pink chaser frame pulses gently; red OPEN glyph LEDs hold steady with a faint mains flicker
    const chase = isOpen ? 0.78 + 0.22 * Math.sin(t * 5.5) : 0.35;
    this.sushiNeonAquaMat.color.setRGB(1.0 * chase, 0.42 * chase, 0.64 * chase);
    this.sushiNeonCoralMat.color.setRGB(1.0 * flicker, 0.19 * flicker, 0.26 * flicker);
    this.sushiNeonLight.intensity = 4.6 * flicker;
    this.sushiDecalMat.uniforms["uTime"]!.value = t;
    this.primBack.pushQuad(-4.95, 2.52, -2.3, 3.6, 1.9, 0, 1.0, 0.25, 0.35, 0.22 * flicker, PARTICLE_ORB);

    // Glowing glass display case: pixel nigiri lined up on the ice bed behind the glass
    for (let k = 0; k < 4; k++) {
      this.spriteMain.push(displayX - 0.84 + k * 0.56, 0.05, -0.06, 0.5, 0.34, this.getFrame("sushi_plate_nigiri", k), false, 0, 1, 1, 1, 1, 0.06, 0);
    }
    this.primBack.pushQuad(displayX, 0.1, -0.5, 3.0, 1.2, 0, 0.75, 0.92, 1.0, 0.2, PARTICLE_ORB);

    // Sync 3D yellow bar stools to sim seat X positions behind the counter
    const seatCount = sushi ? Math.min(this.sushiStools.length, sushi.seats.length) : 6;
    const anyCastPatronEnabled = this.canUseCast("sushi_guest_a") || this.canUseCast("sushi_guest_b");
    for (let i = 0; i < this.sushiStools.length; i++) {
      const stool = this.sushiStools[i]!;
      if (i < seatCount) {
        stool.visible = true;
        const seat = sushi ? sushi.seats[i]! : null;
        const sx = seat ? seat.x : -2.6 + i * 1.95;
        const occupied = anyCastPatronEnabled && seat !== null && seat.occupantId !== null;
        // Tuck occupied stool cushion slightly behind the patron plane so its front rim never clips their resting forearms
        stool.position.set(sx, 0, occupied ? -1.98 : -1.72);
      } else {
        stool.visible = false;
      }
    }
    for (let i = 0; i < this.sushiPlaceSettings.length; i++) {
      const set = this.sushiPlaceSettings[i]!;
      if (i < seatCount) {
        set.visible = true;
        const sx = sushi ? sushi.seats[i]!.x : -2.6 + i * 1.95;
        set.position.set(sx + 0.35, -0.44, -0.72);
      } else {
        set.visible = false;
      }
    }

    // Soft additive warm glow pools around hanging lanterns & Chef Kuro pass
    for (let i = 0; i < this.sushiLanterns.length; i++) {
      const lx = this.sushiLanterns[i]!.position.x;
      const pulse = 0.92 + 0.08 * Math.sin(t * 4.2 + i * 2.1);
      this.primBack.pushQuad(lx, 3.02, -1.1, 2.8, 2.8, 0, 1.0, 0.68, 0.24, 0.16, PARTICLE_ORB);
      // Warm amber light pools spilling onto the hinoki counter top and the veranda floor below
      this.primBack.pushQuad(lx, -0.36, 0.05, 3.6, 0.42, 0, 1.0, 0.7, 0.3, 0.2 * pulse, PARTICLE_ORB);
      this.primBack.pushQuad(lx, -3.3, 2.2, 5.2, 0.9, 0, 1.0, 0.62, 0.26, 0.16 * pulse, PARTICLE_ORB);
    }
    this.primBack.pushQuad(passX, 0.45, -1.55, 3.8, 3.0, 0, 1.0, 0.76, 0.36, 0.18, PARTICLE_ORB);

    // ---- Mid-back characters behind the 3D hinoki bar counter (depthTest naturally clips lower legs) ----
    let isCooking = false;
    let wasabiBlocked = false;
    if (sushi) {
      for (let i = 0; i < sushi.cookingSlots.length; i++) {
        const cs = sushi.cookingSlots[i]!;
        if (cs.recipeId !== null) {
          isCooking = true;
          if (sushi.wasabiCharges <= 0 && cs.progressSec >= cs.durationSec - 0.01) {
            wasabiBlocked = true;
          }
        }
      }
    }
    const chefRate = isCooking && !wasabiBlocked ? 10.5 : 2.2;
    const chefFlash = wasabiBlocked ? -(0.22 + 0.22 * Math.sin(t * 14 * animScale)) : 0;
    const counterTopY = -0.44;
    const useChefCast = this.canUseCast("sushi_chef_work");

    if (useChefCast) {
      // Matched pixel-to-world ratio with seated patrons (1/50), waist bottom locked cleanly behind the pass counter
      const chefWorldPerPx = 1 / 50;
      const chefBottomY = -1.42;
      if (sushi) {
        for (let i = 0; i < sushi.kitchenStaff.length; i++) {
          const ks = sushi.kitchenStaff[i]!;
          const ksCooking = ks.task === "cook";
          const ksFrameIdx = ksCooking ? 1 + (Math.floor(t * 5.6 * animScale + i) & 1) : 0;
          const ksRect = CAST_CHEF_ANIM_FRAMES[ksFrameIdx]!;
          const ksScale = 0.93;
          const ksBreath = ksCooking ? 1 : 1 + Math.sin(t * 2.2 * animScale + i * 1.7) * 0.01;
          const ksW = ksRect.w * chefWorldPerPx * ksScale;
          const ksH = ksRect.h * chefWorldPerPx * ksScale * ksBreath;
          const ksDrawX = ks.x + (0.5 - ksRect.anchorX) * ksW;
          this.castBackBatch.push(
            ksDrawX,
            chefBottomY - 0.04 + ksH * 0.5,
            -1.48,
            ksW,
            ksH,
            ksRect,
            false,
            0,
            0.70,
            0.69,
            0.71,
            1,
            0,
            0,
          );
        }
      }
      const chefActivelyCooking = isCooking && !wasabiBlocked;
      const chefFrameIdx = chefActivelyCooking ? 1 + (Math.floor(t * 6.0 * animScale) & 1) : 0;
      const chefRect = CAST_CHEF_ANIM_FRAMES[chefFrameIdx]!;
      const chefBreath = chefActivelyCooking ? 1 : 1 + Math.sin(t * 2.1 * animScale) * 0.01;
      const chefW = chefRect.w * chefWorldPerPx;
      const chefH = chefRect.h * chefWorldPerPx * chefBreath;
      const chefDrawX = passX + (0.5 - chefRect.anchorX) * chefW;
      this.castBackBatch.push(
        chefDrawX,
        chefBottomY + chefH * 0.5,
        -1.36,
        chefW,
        chefH,
        chefRect,
        false,
        0,
        0.75,
        0.72,
        0.67,
        1,
        chefFlash,
        0,
      );
    } else {
      if (sushi) {
        for (let i = 0; i < sushi.kitchenStaff.length; i++) {
          const ks = sushi.kitchenStaff[i]!;
          this.spriteMain.push(
            ks.x,
            0.18,
            -1.48,
            2.25,
            2.76,
            this.getFrame("sushi_chef_work", Math.floor(t * (ks.task === "cook" ? 9.5 : 2.4) * animScale + i * 2)),
            false,
            0,
            0.94,
            0.96,
            1.0,
            1,
            0,
            0,
          );
        }
      }
      this.spriteMain.push(
        passX,
        0.28,
        -1.36,
        2.65,
        3.02,
        this.getFrame("sushi_chef_work", Math.floor(t * chefRate * animScale)),
        false,
        0,
        1,
        1,
        1,
        1,
        chefFlash,
        0,
      );
    }

    let anyRasterPatron = false;
    if (sushi) {
      for (const id of this.customerCastSlots.keys()) {
        if (!this.findPrevCustomer(sushi.customers, id)) {
          this.customerCastSlots.delete(id);
        }
      }
      const patronWorldPerPx = 1 / 50;
      for (let i = 0; i < sushi.customers.length; i++) {
        const c = sushi.customers[i]!;
        const pc = prevSushi ? this.findPrevCustomer(prevSushi.customers, c.id) : null;
        const cx = pc ? lerp(pc.x, c.x, alpha) : c.x;
        const walking = c.state === "entering" || c.state === "leaving_happy" || c.state === "leaving_angry";
        const eating = c.state === "eating";
        const waitFrac = c.maxWaitSec > 0 ? clamp(1 - c.stateTimerSec / c.maxWaitSec, 0, 1) : 1;
        const impatient = (c.state === "waiting_drink" || c.state === "waiting_food") && waitFrac < 0.32;
        const spriteKey = c.archetypeId === "guest_b" ? "sushi_guest_b" : "sushi_guest_a";
        const flip = c.state === "leaving_happy" || c.state === "leaving_angry";
        const flash = impatient ? -(0.18 + 0.24 * (0.5 + 0.5 * Math.sin(t * 14))) : 0;
        const angryG = c.state === "leaving_angry" ? 0.72 : 1;
        const angryB = c.state === "leaving_angry" ? 0.68 : 1;
        if (this.canUseCast(spriteKey)) {
          anyRasterPatron = true;
          const slot = this.resolvePatronCastSlot(c, sushi.customers);
          const pRect = CAST_SHEET_FRAMES[CAST_PATRON_KEYS[slot]!];
          const baseW = pRect.w * patronWorldPerPx;
          const baseH = pRect.h * patronWorldPerPx;
          // Rest folded forearms cleanly along the hinoki counter edge with gentle breathing/nodding & happy eating bounce
          const fingerDrape = (1 - pRect.anchorY) * baseH;
          const happy = eating || c.state === "leaving_happy";
          const happyBounce = happy ? Math.abs(Math.sin(t * 6.8 * animScale + c.id * 1.3)) : 0;
          const breath = Math.sin(t * 2.35 * animScale + c.id * 1.7);
          const nod = Math.max(0, Math.sin(t * 1.4 * animScale + c.id * 2.3));
          const scaleY = happy
            ? 1 + happyBounce * 0.036
            : walking
              ? 1 + Math.sin(t * 10 * animScale + c.id) * 0.018
              : 1 + breath * 0.016 - nod * 0.012;
          const scaleX = happy ? 1 - happyBounce * 0.014 : 1 - breath * 0.005;
          const pW = baseW * scaleX;
          const pH = baseH * scaleY;
          const bobY = walking
            ? Math.sin(t * 10 * animScale + c.id) * 0.024 - 0.024
            : happy
              ? happyBounce * 0.045 - 0.02
              : -nod * 0.014;
          const tilt = walking
            ? Math.sin(t * 10 * animScale + c.id) * 0.032
            : happy
              ? Math.sin(t * 3.4 * animScale + c.id * 1.3) * 0.036
              : Math.sin(t * 1.15 * animScale + c.id * 1.9) * 0.018;
          const bottomY = counterTopY - fingerDrape * 0.14 + bobY;
          this.castBackBatch.push(
            cx,
            bottomY + pH * 0.5,
            -1.14,
            pW,
            pH,
            pRect,
            flip,
            tilt,
            0.79,
            0.75 * angryG,
            0.70 * angryB,
            1,
            flash,
            0,
          );
          continue;
        }
        const rate = walking ? 8.5 : eating ? 6.0 : 2.1;
        const bobY = walking
          ? Math.abs(Math.sin(t * 11 * animScale + c.id)) * 0.16
          : eating
            ? Math.sin(t * 8 * animScale + c.id) * 0.05
            : 0;
        // 8 distinct patron looks: neighbouring seats always get a different sub-variant
        const arch = c.archetypeId === "guest_b" ? 1 : 0;
        const variant = this.patronVariants[arch * 4 + this.patronSub(c, sushi.customers)];
        const vFrames = variant && variant.length > 0 ? variant : null;
        const fIdx = Math.floor(t * rate * animScale + c.id);
        const patronBatch = vFrames ? this.patronBatch : this.spriteMain;
        patronBatch.push(
          cx,
          0.32 + bobY,
          -1.26,
          2.14,
          2.88,
          vFrames ? vFrames[((fIdx % vFrames.length) + vFrames.length) % vFrames.length] : this.getFrame(spriteKey, fIdx),
          flip,
          0,
          1,
          angryG,
          angryB,
          1,
          flash,
          0,
        );
      }
    }

    // ---- Stations & plated dishes resting on top of the 3D hinoki cypress slab ----
    const wasabiUrgent = sushi !== null && (sushi.wasabiCharges <= 0 || sushi.wasabiLowWarning);
    const grindingNow = sushi !== null && sushi.activeQte?.kind === "grate_wasabi";
    if (wasabiUrgent || grindingNow) {
      const pulse = 0.55 + 0.45 * Math.sin(t * 10 * animScale);
      const empty = sushi !== null && sushi.wasabiCharges <= 0;
      this.primBack.pushQuad(wasabiX, 0.22, 0.10, 2.7, 2.4, 0, empty ? 1.0 : 0.34, empty ? 0.24 : 0.96, empty ? 0.24 : 0.42, 0.24 + pulse * 0.22, PARTICLE_ORB);
    }
    let teaWanted = false;
    let beerWanted = false;
    if (sushi) {
      for (let i = 0; i < sushi.customers.length; i++) {
        const cust = sushi.customers[i]!;
        if (cust.state === "waiting_drink") {
          if (cust.wantsDrink === "draft_beer") beerWanted = true;
          else teaWanted = true;
        }
      }
    }
    const pouringTea =
      sushi !== null &&
      sushi.activeQte?.kind === "pour_drink" &&
      sushi.activeQte.drink === "green_tea" &&
      sushi.activeQte.pouring;
    const pouringBeer =
      sushi !== null &&
      sushi.activeQte?.kind === "pour_drink" &&
      sushi.activeQte.drink === "draft_beer" &&
      sushi.activeQte.pouring;
    if (teaWanted || pouringTea) {
      const pulse = 0.55 + 0.45 * Math.sin(t * 6.5 * animScale);
      this.primBack.pushQuad(drinkX, 0.35, 0.10, 2.6, 2.6, 0, 0.28, 0.94, 0.58, 0.22 + pulse * 0.18, PARTICLE_ORB);
    }
    if (beerWanted || pouringBeer) {
      const pulse = 0.55 + 0.45 * Math.sin(t * 7.2 * animScale);
      this.primBack.pushQuad(drinkX + 1.44, 0.35, 0.10, 2.5, 2.5, 0, 1.0, 0.78, 0.24, 0.24 + pulse * 0.20, PARTICLE_ORB);
    }

    this.spriteMain.push(wasabiX, 0.18, 0.22, 1.88, 1.70, this.getFrame("sushi_wasabi_station", grindingNow ? Math.floor(t * 14) % 2 : 0), false, 0, 1, 1, 1, 1, wasabiBlocked ? -0.3 : 0, 0);
    this.spriteMain.push(drinkX, 0.36, 0.22, 1.66, 2.04, this.getFrame("sushi_tea_dispenser", teaWanted || pouringTea ? 1 : 0), false, 0, 1, 1, 1, 1, 0, 0);
    this.spriteMain.push(drinkX + 1.44, 0.30, 0.22, 1.38, 1.68, this.getFrame("sushi_beer_tap", beerWanted || pouringBeer ? 1 : 0), false, 0, 0.98, 0.95, 0.90, 1, 0, 0);

    if (sushi) {
      if (sushi.server.tray.length > 0) {
        this.spriteMain.push(trashX + 0.35, 0.44, 0.30, 0.88, 0.54, this.getFrame("sushi_trash_plate", 0), false, 0, 1, 0.92, 0.88, 0.9, 0, 0);
      }
      for (let i = 0; i < sushi.passPlates.length; i++) {
        const plate = sushi.passPlates[i]!;
        const desc = RECIPE_PLATE_MAP[plate.recipeId] ?? DEFAULT_PLATE_DESC;
        const px = passX - 0.95 + i * 0.68;
        this.primBack.pushQuad(px, -0.06, 0.24, 1.3, 0.9, 0, 1.0, 0.86, 0.42, 0.24, PARTICLE_ORB);
        this.spriteMain.push(px, -0.06, 0.36, desc.w, desc.h, this.getFrame(desc.key, desc.frame), false, 0, 1, 1, 1, 1, 0, 0);
      }
      for (let i = 0; i < sushi.customers.length; i++) {
        const c = sushi.customers[i]!;
        if (c.drinkServedGrade && (c.state === "ordering" || c.state === "waiting_food" || c.state === "eating")) {
          this.spriteMain.push(c.x + 0.54, -0.08, 0.36, 0.54, 0.62, this.getFrame("sushi_cup_tea", 0), false, 0, 1, 1, 1, 1, 0, 0);
        }
        if (c.state === "eating" && c.orderedRecipeId) {
          const desc = RECIPE_PLATE_MAP[c.orderedRecipeId] ?? DEFAULT_PLATE_DESC;
          this.spriteMain.push(c.x - 0.1, -0.14, 0.36, desc.w * 0.92, desc.h * 0.92, this.getFrame(desc.key, desc.frame), false, 0, 1, 1, 1, 1, 0, 0);
        }
      }
      for (let i = 0; i < sushi.seats.length; i++) {
        const seat = sushi.seats[i]!;
        if (!seat.hasTrash) continue;
        this.primBack.pushQuad(seat.x, -0.12, 0.24, 1.38, 0.86, 0, 0.42, 0.90, 1.0, 0.22, PARTICLE_ORB);
        this.spriteMain.push(seat.x, -0.12, 0.36, 1.06, 0.66, this.getFrame("sushi_trash_plate", 0), false, 0, 1, 1, 1, 1, 0, 0);
      }

      // ---- Hall staff & player diver-server walking along the veranda floor in front of counter ----
      for (let i = 0; i < sushi.hallStaff.length; i++) {
        const hs = sushi.hallStaff[i]!;
        this.primBack.pushQuad(hs.x, -3.3, 1.14, 2.0, 0.4, 0, 0.02, 0.008, 0.004, 0.72, PARTICLE_ORB);
        this.spriteMain.push(
          hs.x,
          -1.88,
          1.28,
          2.10,
          2.80,
          this.getFrame("sushi_staff_hall", Math.floor(t * (hs.task === "idle" ? 2.6 : 8.2) * animScale + i)),
          false,
          0,
          1,
          1,
          1,
          1,
          0,
          0,
        );
        if (hs.carrying) {
          const desc =
            hs.carrying.kind === "drink"
              ? hs.carrying.recipeOrDrinkId === "draft_beer"
                ? { key: "sushi_mug_beer", frame: 0, w: 0.64, h: 0.74 }
                : { key: "sushi_cup_tea", frame: 0, w: 0.62, h: 0.72 }
              : (RECIPE_PLATE_MAP[hs.carrying.recipeOrDrinkId] ?? DEFAULT_PLATE_DESC);
          this.spriteMain.push(hs.x + 0.62, -1.62, 1.38, desc.w, desc.h, this.getFrame(desc.key, desc.frame), false, 0, 1, 1, 1, 1, 0, 0);
        }
      }

      const sx = prevSushi ? lerp(prevSushi.server.x, sushi.server.x, alpha) : sushi.server.x;
      const svx = sushi.server.vx;
      const absVx = Math.abs(svx);
      const isMoving = absVx >= 0.05;
      const mode = sushi.server.moveMode;
      const sKey =
        mode === "sprint"
          ? "sushi_server_sprint"
          : mode === "walk" || mode === "exhausted"
            ? "sushi_server_walk"
            : "sushi_server_idle";
      const facingDir: 1 | -1 = svx < -0.05 ? -1 : svx > 0.05 ? 1 : sushi.server.facing;
      const flip = facingDir === -1;
      const sFlash = mode === "exhausted" ? -(0.2 + 0.15 * Math.sin(t * 10)) : 0;
      const useServerCast = this.canUseCast(sKey);
      let sy = -1.94;
      let handX = sx + facingDir * (mode === "sprint" ? 0.94 : 0.74);
      let trayBaseY = sy + 0.18;
      let trayStepY = 0.56;
      let trayZ = 1.56;
      if (useServerCast) {
        if (isMoving) {
          this.serverWalkPhase = (this.serverWalkPhase + absVx * frameDt * 1.45 * animScale) % 4;
        } else {
          this.serverWalkPhase = 0;
        }
        const walkFrameIdx = isMoving ? Math.floor(this.serverWalkPhase) & 3 : 1;
        const srvRect = CAST_SERVER_WALK_FRAMES[walkFrameIdx]!;
        // Upright idle frame (196 px) reads at 5.05 world units in the foreground aisle so head/shoulders top the seated patrons
        const serverWorldPerPx = 5.05 / 196;
        const idleBreath = isMoving ? 1 : 1 + Math.sin(t * 2.4 * animScale) * 0.008;
        const sW = srvRect.w * serverWorldPerPx;
        const sH = srvRect.h * serverWorldPerPx * idleBreath;
        const floorTopY = -3.37;
        const drawX = sx + (flip ? srvRect.anchorX - 0.5 : 0.5 - srvRect.anchorX) * sW;
        const lean = isMoving && mode === "sprint" ? facingDir * 0.045 : 0;
        sy = floorTopY + sH * 0.5;
        this.primBack.pushQuad(sx, -3.3, 1.50, 2.45, 0.44, 0, 0.02, 0.008, 0.004, 0.8, PARTICLE_ORB);
        this.castForeBatch.push(drawX, sy, 1.65, sW, sH, srvRect, flip, lean, 0.86, 0.82, 0.77, 1, sFlash, 0);
        handX = sx + facingDir * 1.08;
        trayBaseY = floorTopY + 2.58;
        trayStepY = 0.52;
        trayZ = 1.78;
      } else {
        this.primBack.pushQuad(sx, -3.3, 1.30, 2.3, 0.42, 0, 0.02, 0.008, 0.004, 0.8, PARTICLE_ORB);
        const sW = mode === "sprint" ? 2.60 : 2.34;
        const sH = 3.12;
        const sRate = mode === "sprint" ? 13.5 : mode === "walk" ? 8.5 : mode === "exhausted" ? 4.2 : 3.2;
        this.spriteMain.push(sx, sy, 1.44, sW, sH, this.getFrame(sKey, Math.floor(t * sRate * animScale)), flip, 0, 1, 1, 1, 1, sFlash, 0);
      }

      const trayBatch = useServerCast ? this.spriteFront : this.spriteMain;
      for (let i = 0; i < sushi.server.tray.length; i++) {
        const item = sushi.server.tray[i]!;
        const py = trayBaseY + i * trayStepY;
        const desc =
          item.kind === "drink"
            ? item.recipeOrDrinkId === "draft_beer"
              ? { key: "sushi_mug_beer", frame: 0, w: 0.68, h: 0.78 }
              : { key: "sushi_cup_tea", frame: 0, w: 0.66, h: 0.76 }
            : (RECIPE_PLATE_MAP[item.recipeOrDrinkId] ?? DEFAULT_PLATE_DESC);
        const itemScale = useServerCast ? 1.14 : 1.0;
        trayBatch.push(handX, py, trayZ, desc.w * itemScale, desc.h * itemScale, this.getFrame(desc.key, desc.frame), false, 0, 1, 1, 1, 1, 0, 0);
      }

      // ---- Diegetic station gauges & floating guest order speech bubbles ----
      const wasabiRatio = sushi.wasabiCharges / Math.max(1, sushi.maxWasabiCharges);
      const wr = wasabiRatio <= 0 ? 0.98 : wasabiRatio <= 0.25 ? 0.98 : 0.28;
      const wg = wasabiRatio <= 0 ? 0.22 : wasabiRatio <= 0.25 ? 0.72 : 0.92;
      const wb = wasabiRatio <= 0 ? 0.26 : wasabiRatio <= 0.25 ? 0.20 : 0.42;
      this.primFore.pushBar(wasabiX, 1.24, 0.55, 1.85, 0.22, Math.max(wasabiRatio > 0 ? 0.05 : 0, wasabiRatio), wr, wg, wb);

      const cookBarBaseY = useChefCast ? 2.34 : 1.82;
      const cookBarStepY = useChefCast ? 0.34 : 0.40;
      for (let i = 0; i < sushi.cookingSlots.length; i++) {
        const cs = sushi.cookingSlots[i]!;
        if (!cs.recipeId) continue;
        const frac = cs.durationSec > 0 ? Math.min(1, cs.progressSec / cs.durationSec) : 0;
        const stalled = sushi.wasabiCharges <= 0 && frac >= 0.99;
        this.primFore.pushBar(passX, cookBarBaseY + i * cookBarStepY, 0.55, 1.98, 0.22, frac, stalled ? 0.98 : 1.0, stalled ? 0.24 : 0.80, stalled ? 0.24 : 0.22);
      }

      for (let i = 0; i < sushi.seats.length; i++) {
        const seat = sushi.seats[i]!;
        if (seat.hasTrash && seat.cleanProgressSec > 0.01) {
          this.primFore.pushBar(seat.x, 0.45, 0.55, 1.34, 0.19, seat.cleanProgressSec / 0.85, 0.26, 0.92, 1.0);
        }
      }

      for (let i = 0; i < sushi.customers.length; i++) {
        const c = sushi.customers[i]!;
        const pc = prevSushi ? this.findPrevCustomer(prevSushi.customers, c.id) : null;
        const cx = pc ? lerp(pc.x, c.x, alpha) : c.x;
        const waitFrac = c.maxWaitSec > 0 ? clamp(1 - c.stateTimerSec / c.maxWaitSec, 0, 1) : 1;
        if (c.state === "waiting_drink" || c.state === "waiting_food") {
          const by = (anyRasterPatron ? 2.74 : 2.48) + Math.sin(t * 3.4 * animScale + c.id) * 0.06;
          this.primFore.pushQuad(cx, by - 0.05, 0.62, 1.62, 1.28, 0, 0.02, 0.01, 0.03, 0.36, PARTICLE_CAPSULE);
          this.primFore.pushQuad(cx, by, 0.64, 1.54, 1.22, 0, 0.99, 0.93, 0.78, 0.96, PARTICLE_CAPSULE);
          this.primFore.pushQuad(cx, by, 0.66, 1.38, 1.06, 0, 0.13, 0.085, 0.06, 0.95, PARTICLE_SOLID);
          this.primFore.pushQuad(cx, by - 0.62, 0.64, 0.24, 0.22, Math.PI * 0.25, 0.99, 0.93, 0.78, 0.96, PARTICLE_SOLID);
          const pr = waitFrac > 0.55 ? 0.22 : waitFrac > 0.28 ? 0.98 : 0.96;
          const pg = waitFrac > 0.55 ? 0.90 : waitFrac > 0.28 ? 0.76 : 0.24;
          const pb = waitFrac > 0.55 ? 0.50 : waitFrac > 0.28 ? 0.18 : 0.28;
          this.primFore.pushBar(cx, by + 0.78, 0.68, 1.42, 0.19, waitFrac, pr, pg, pb);
          if (c.state === "waiting_drink") {
            const drinkKey = c.wantsDrink === "draft_beer" ? "sushi_mug_beer" : "sushi_cup_tea";
            this.spriteFront.push(cx, by + 0.03, 0.76, 0.80, 0.88, this.getFrame(drinkKey, 0), false, 0, 1, 1, 1, 1, 0, 0);
          } else {
            const pDesc = (c.orderedRecipeId ? RECIPE_PLATE_MAP[c.orderedRecipeId] : undefined) ?? DEFAULT_PLATE_DESC;
            this.spriteFront.push(cx, by + 0.02, 0.76, pDesc.w * 1.04, pDesc.h * 1.04, this.getFrame(pDesc.key, pDesc.frame), false, 0, 1, 1, 1, 1, 0, 0);
          }
        } else if (c.state === "eating") {
          const eatFrac = clamp(c.stateTimerSec / 3.6, 0, 1);
          this.primFore.pushBar(cx, 1.98, 0.64, 1.20, 0.15, eatFrac, 0.98, 0.84, 0.30);
        }
      }

      const stamRatio = sushi.server.stamina / Math.max(1, sushi.server.maxStamina);
      if (sushi.isOpen && (stamRatio < 0.99 || mode === "exhausted")) {
        const sr = mode === "exhausted" ? 0.98 : stamRatio < 0.3 ? 0.98 : 0.24;
        const sg = mode === "exhausted" ? 0.24 : stamRatio < 0.3 ? 0.72 : 0.88;
        const sb = mode === "exhausted" ? 0.30 : stamRatio < 0.3 ? 0.18 : 1.0;
        this.primFore.pushBar(sx, -3.52, 1.62, 1.96, 0.20, stamRatio, sr, sg, sb);
      }
    }

    this.emitPooledParticles(0.86);
  }

  private populateOceanEntities(
    prev: SimState,
    curr: SimState,
    alpha: number,
    t: number,
    settings: RenderSettings,
    obstacles: readonly RenderObstacleBox[],
    aimActive: boolean,
    passiveAimVisible: boolean,
    drawCamX: number,
    drawCamY: number,
    diverX: number,
    diverY: number,
    diverAim: number,
    lampIntensity: number,
  ): void {
    const dive = curr.dive;
    const prevDive = prev.dive;
    const boatBob = Math.sin(t * 1.65) * (settings.reducedMotion ? 0.03 : 0.12);
    const boatTilt = Math.cos(t * 1.25) * (settings.reducedMotion ? 0.004 : 0.022);
    this.boatGroup.position.set(0, 0.06 + boatBob, -0.35);
    this.boatGroup.rotation.set(Math.sin(t * 1.1) * 0.015, 0.17, boatTilt);
    this.boatPennant.rotation.y = Math.sin(t * 5.2) * (settings.reducedMotion ? 0.05 : 0.26);

    const isDive = curr.phase === "dive" && dive !== null;
    this.surfaceLedgesGroup.visible = !isDive;
    this.diveTerrainGroup.visible = isDive;
    this.godRayGroup.visible = isDive && drawCamY < 96;
    this.moteField.visible = isDive;
    this.boatGroup.visible = !isDive || drawCamY < 18;
    this.horizonCliffsGroup.visible = !isDive || drawCamY < 16;
    this.oceanSurface.visible = !isDive || drawCamY < 20;

    if (!isDive) {
      // Schooling crisp pixel-art fish gliding quietly beneath the sunlit surface lagoon
      const s1x = ((t * 1.5 + 14) % 34) - 17;
      const s2x = 17 - ((t * 1.15 + 5) % 34);
      const s3x = ((t * 1.95 + 2) % 36) - 18;
      const ff = Math.floor(t * 6.5);
      this.spriteMain.push(s1x, -(2.4 + Math.sin(t * 2.1) * 0.3), -1.2, 1.38, 1.02, this.getFrame("fish_sunburst_tang", ff), false, 0, 1, 1, 1, 0.96, 0, 0.12);
      this.spriteMain.push(s1x - 1.45, -(3.05 + Math.sin(t * 2.1 + 0.8) * 0.25), -1.6, 1.14, 0.88, this.getFrame("fish_coral_clown", ff + 1), false, 0, 1, 1, 1, 0.95, 0, 0.15);
      this.spriteMain.push(s2x, -(3.85 + Math.cos(t * 1.8) * 0.35), -2.1, 1.85, 1.28, this.getFrame("fish_amber_snapper", ff + 2), true, 0, 1, 1, 1, 0.94, 0, 0.18);
      this.spriteMain.push(s3x, -(5.15 + Math.sin(t * 2.5) * 0.26), -3.2, 1.05, 0.66, this.getFrame("fish_cobalt_sardine", ff), false, 0, 1, 1, 1, 0.90, 0, 0.24);
      this.spriteMain.push(s3x - 1.25, -(4.85 + Math.sin(t * 2.5 + 1.0) * 0.26), -3.2, 1.05, 0.66, this.getFrame("fish_cobalt_sardine", ff + 1), false, 0, 1, 1, 1, 0.90, 0, 0.24);

      // Wheeling pixel seagulls: crisp flapping V silhouettes (white inner wing, slate tips)
      const gullT = settings.reducedMotion ? t * 0.3 : t;
      for (let gi = 0; gi < SEAGULLS.length; gi++) {
        const g = SEAGULLS[gi]!;
        const a = gullT * g[5] + g[6];
        const gx = g[0] + Math.cos(a) * g[3];
        const gy = g[1] + Math.sin(a * 1.3) * g[4];
        const span = g[7];
        const dirX = -Math.sin(a) >= 0 ? 1 : -1;
        const flap = Math.sin(gullT * (5.6 + gi * 0.7) + gi * 2.1);
        const glide = Math.sin(a * 0.5) > 0.35 ? 0.25 : 1.0;
        const lift = span * (0.12 + 0.3 * flap * glide);
        const elbowY = gy + lift * 0.55;
        const tipY = gy + lift * 1.25 - span * 0.06;
        const th = span * 0.085;
        this.primBack.pushSegment(gx, gy, gx - span * 0.26, elbowY, g[2], th, 0.97, 0.98, 1.0, 0.96);
        this.primBack.pushSegment(gx - span * 0.26, elbowY, gx - span * 0.5, tipY, g[2], th * 0.85, 0.32, 0.38, 0.46, 0.96);
        this.primBack.pushSegment(gx, gy, gx + span * 0.26, elbowY, g[2], th, 0.97, 0.98, 1.0, 0.96);
        this.primBack.pushSegment(gx + span * 0.26, elbowY, gx + span * 0.5, tipY, g[2], th * 0.85, 0.32, 0.38, 0.46, 0.96);
        this.primBack.pushQuad(gx + dirX * span * 0.05, gy - th * 0.3, g[2] + 0.01, span * 0.2, th * 1.3, 0, 0.94, 0.95, 0.97, 0.98, PARTICLE_SOLID);
      }

      // Pixel crew working the trawler deck (boat-local -> world via the fixed 0.17 rad yaw)
      const deckY = 1.43 + boatBob;
      const tiltSin = Math.sin(boatTilt);
      const yawC = 0.98558; // cos(0.17)
      const yawS = 0.16918; // sin(0.17)
      if (this.canUseCast("sushi_staff_hall")) {
        const deckhandRect = CAST_SHEET_FRAMES.deckhand;
        const aftX = -3.32;
        const aftZ = 0.94;
        const dhH = 2.12;
        const dhW = dhH * (deckhandRect.w / deckhandRect.h);
        const dhBob = Math.sin(t * 2.2) * (settings.reducedMotion ? 0.004 : 0.014);
        this.castForeBatch.push(
          yawC * aftX + yawS * aftZ,
          1.32 + boatBob + aftX * tiltSin + dhH * 0.5 + dhBob,
          -yawS * aftX + yawC * aftZ - 0.35,
          dhW,
          dhH,
          deckhandRect,
          false,
          -boatTilt,
          0.91,
          0.90,
          0.88,
          1,
          0,
          0,
        );
      } else {
        const aftX = -3.15;
        const aftZ = 0.78;
        this.spriteMain.push(
          yawC * aftX + yawS * aftZ,
          deckY + 0.86,
          -yawS * aftX + yawC * aftZ - 0.35,
          1.3,
          1.76,
          this.getFrame("sushi_staff_hall", Math.floor(t * 2.4)),
          false,
          0,
          1,
          1,
          1,
          1,
          0,
          0,
        );
      }
      if (this.canUseCast("sushi_chef_work")) {
        const captainRect = CAST_SHEET_FRAMES.captain;
        const bowX = 4.22;
        const bowZ = 0.62;
        const capH = 2.34;
        const capW = capH * (captainRect.w / captainRect.h);
        const capBob = Math.sin(t * 1.8 + 1.4) * (settings.reducedMotion ? 0.004 : 0.012);
        this.castForeBatch.push(
          yawC * bowX + yawS * bowZ,
          1.32 + boatBob + bowX * tiltSin + capH * 0.5 + capBob,
          -yawS * bowX + yawC * bowZ - 0.35,
          capW,
          capH,
          captainRect,
          true,
          -boatTilt,
          0.91,
          0.90,
          0.88,
          1,
          0,
          0,
        );
      } else {
        const bowX = 4.25;
        const bowZ = 0.55;
        this.spriteMain.push(
          yawC * bowX + yawS * bowZ,
          deckY + 0.8,
          -yawS * bowX + yawC * bowZ - 0.35,
          1.4,
          1.6,
          this.getFrame("sushi_chef_work", Math.floor(t * 1.8) + 1),
          true,
          0,
          1,
          1,
          1,
          1,
          0,
          0,
        );
      }
      return;
    }

    const worldHalf = dive.worldWidthUnits * 0.5;
    const maxDepth = dive.worldMaxDepthMeters;
    if (
      this.cachedTerrainObstacles !== obstacles ||
      this.cachedTerrainSeed !== dive.layoutSeed ||
      this.cachedWorldHalf !== worldHalf ||
      this.cachedMaxDepth !== maxDepth
    ) {
      this.rebuildDiveTerrain(obstacles, dive.layoutSeed, worldHalf, maxDepth);
    }

    const cullX = this.halfW + 6.5;
    const cullY = this.halfH + 6.5;
    const spriteDepthFog = clamp(0.08 + (drawCamY / Math.max(1, maxDepth)) * 0.18, 0.08, 0.26);

    // Seeded hydrothermal vents & abyssal darkness pockets
    const hazards = getBlueHoleHazards(dive.layoutSeed);
    const sonarTicks = getSonarPingRemainingTicks(dive);
    const uvFlareTicks = getUvFlareFlashTicks(dive);
    for (let i = 0; i < hazards.darknessPockets.length; i++) {
      const dp = hazards.darknessPockets[i]!;
      if (Math.abs(dp.y - drawCamY) > cullY + dp.radius) continue;
      const shroudAlpha = sonarTicks > 0 ? 0.12 : 0.36;
      this.primBack.pushQuad(dp.x, -dp.y, -0.30, dp.radius * 2.1, dp.radius * 1.85, 0, 0.02, 0.03, 0.09, shroudAlpha, PARTICLE_ORB);
    }
    for (let i = 0; i < hazards.thermalVents.length; i++) {
      const vent = hazards.thermalVents[i]!;
      if (Math.abs(vent.y - drawCamY) > cullY + vent.plumeHeight) continue;
      const erupting = isThermalVentErupting(vent, dive.elapsedTicks);
      const phase = (dive.elapsedTicks + vent.phaseOffset) % vent.cycleTicks;
      const warning = !erupting && phase >= vent.cycleTicks - vent.activeTicks - 30;
      // Basalt vent chimney collar
      this.primBack.pushQuad(vent.x, -vent.y, -0.14, 2.6, 1.15, 0, 0.18, 0.14, 0.16, 0.96, PARTICLE_CAPSULE);
      this.primBack.pushQuad(vent.x, -(vent.y - 0.2), -0.10, 1.8, 0.65, 0, erupting ? 1.0 : warning ? 0.96 : 0.55, erupting ? 0.42 : warning ? 0.36 : 0.18, 0.12, erupting ? 0.92 : warning ? 0.72 : 0.42, PARTICLE_ORB);
      if (erupting) {
        const flicker = 0.88 + 0.18 * Math.sin(t * 28.0 + vent.id);
        this.primFore.pushQuad(
          vent.x,
          -(vent.y - vent.plumeHeight * 0.5),
          0.36,
          vent.radius * 1.9 * flicker,
          vent.plumeHeight,
          0,
          1.0,
          0.38,
          0.12,
          0.46,
          PARTICLE_CAPSULE,
        );
        this.primFore.pushQuad(
          vent.x,
          -(vent.y - vent.plumeHeight * 0.45),
          0.38,
          vent.radius * 1.05 * flicker,
          vent.plumeHeight * 0.85,
          0,
          1.0,
          0.82,
          0.26,
          0.62,
          PARTICLE_CAPSULE,
        );
      } else if (warning) {
        const wp = 0.5 + 0.5 * Math.sin(t * 18.0 + vent.id);
        this.primFore.pushQuad(vent.x, -(vent.y - 1.2), 0.36, 1.4 + wp * 0.5, 2.2, 0, 1.0, 0.56, 0.18, 0.32 + wp * 0.25, PARTICLE_ORB);
      }
    }

    // Active Sonar Ping radar waves & UV Flash-Flare burst around diver
    if (sonarTicks > 0) {
      const wavePhase = (t * 0.85) % 1;
      const ringR = 2.0 + wavePhase * 28.0;
      const ringAlpha = (1 - wavePhase) * 0.45;
      this.primFore.pushQuad(diverX, -diverY, 0.54, ringR, ringR, 0, 0.24, 0.92, 1.0, ringAlpha, PARTICLE_RING);
    }
    if (uvFlareTicks > 0) {
      const flareFrac = clamp(1 - uvFlareTicks / 35, 0, 1);
      const flareR = 2.5 + flareFrac * 24.0;
      const flareAlpha = (1 - flareFrac) * 0.72;
      this.primFore.pushQuad(diverX, -diverY, 0.56, flareR, flareR, 0, 0.82, 0.48, 1.0, flareAlpha, PARTICLE_RING);
      this.primFore.pushQuad(diverX, -diverY, 0.55, flareR * 0.55, flareR * 0.55, 0, 0.94, 0.74, 1.0, flareAlpha * 0.45, PARTICLE_ORB);
    }

    // Soft wispy animated underwater current streamlines (no sharp rectangular alpha box)
    for (let i = 0; i < dive.currentZones.length; i++) {
      const cz = dive.currentZones[i]!;
      if (cz.y + cz.height < drawCamY - cullY || cz.y > drawCamY + cullY) continue;
      const dir = cz.forceX >= 0 ? 1 : -1;
      for (let s = 0; s < 5; s++) {
        const laneY = -(cz.y + 0.55 + (s / 4) * (cz.height - 1.1));
        const span = cz.width - 2.6;
        const offset = (((t * 3.5 * dir + s * 4.7) % span) + span) % span;
        const sx = cz.x + 1.3 + offset;
        this.primBack.pushQuad(sx, laneY, -0.22, 2.5, 0.085, 0, 0.68, 0.93, 0.96, 0.22, PARTICLE_CAPSULE);
      }
    }

    // Optional safe-depth dashed guide line
    if (settings.showDepthGuide && dive.diver.safeDepthMeters < maxDepth + 2) {
      const gy = -dive.diver.safeDepthMeters;
      if (dive.diver.safeDepthMeters > drawCamY - cullY && dive.diver.safeDepthMeters < drawCamY + cullY) {
        for (let gx = -worldHalf; gx < worldHalf; gx += 2.6) {
          this.primBack.pushSegment(gx, gy, gx + 1.15, gy, -0.18, 0.065, 0.98, 0.62, 0.26, 0.34);
        }
      }
    }

    // Oxygen clams / vents
    for (let i = 0; i < dive.oxygenNodes.length; i++) {
      const n = dive.oxygenNodes[i]!;
      if (Math.abs(n.y - drawCamY) > cullY) continue;
      const ready = n.cooldownTicks === 0;
      if (ready) {
        const halo = 2.8 + Math.sin(t * 3.6 + n.id) * 0.32;
        this.primBack.pushQuad(n.x, -(n.y - 0.1), -0.25, halo, halo, 0, 0.24, 0.90, 0.94, 0.26, PARTICLE_ORB);
        // Bioluminescent HDR pearl core blooms through the post pass
        const pp = 0.5 + 0.5 * Math.sin(t * 3.6 + n.id);
        this.primFore.pushQuad(n.x, -(n.y - 0.12), 0.06, 0.62 + pp * 0.14, 0.62 + pp * 0.14, 0, 1.25, 1.85, 1.9, 0.5 + pp * 0.25, PARTICLE_ORB);
      } else {
        this.primFore.pushBar(n.x, -(n.y + 1.05), 0.55, 1.4, 0.17, 1 - n.cooldownTicks / 1000, 0.35, 0.88, 0.98);
      }
      this.spriteMain.push(n.x, -n.y, -0.10, 1.80, 1.58, this.getFrame("prop_o2_clam", ready ? 0 : 1), false, 0, 1, 1, 1, 1, 0, spriteDepthFog);
    }

    // Escape pods
    for (let i = 0; i < dive.escapePods.length; i++) {
      const pod = dive.escapePods[i]!;
      if (Math.abs(pod.y - drawCamY) > cullY) continue;
      const halo = 3.9 + Math.sin(t * 4.0) * 0.4;
      this.primBack.pushQuad(pod.x, -(pod.y - 1.1), -0.25, halo, halo, 0, 0.22, 0.94, 0.68, 0.24, PARTICLE_ORB);
      this.spriteMain.push(pod.x, -pod.y, -0.06, 2.30, 3.24, this.getFrame("prop_escape_pod", Math.floor(t * 2.5) % 2), false, 0, 1, 1, 1, 1, 0, spriteDepthFog * 0.75);
      if (pod.holdProgressSec > 0.01) {
        this.primFore.pushBar(pod.x, -(pod.y - 2.1), 0.55, 2.25, 0.26, pod.holdProgressSec / 1.25, 0.22, 0.95, 0.56);
      }
    }

    // Crates, O2 canisters, harpoon tip cases, ores & gold caches
    const pFrame = Math.floor(t * 3.0) % 2;
    for (let i = 0; i < dive.pickups.length; i++) {
      const p = dive.pickups[i]!;
      if (p.collected || Math.abs(p.y - drawCamY) > cullY) continue;
      const bob = Math.sin(t * 2.8 + p.id) * 0.13;
      let spriteKey = "pickup_ammo_crate";
      let pw = 1.40;
      let ph = 1.18;
      let sr = 1;
      let sg = 1;
      let sb = 1;
      let gr = 0.96;
      let gg = 0.84;
      let gb = 0.34;
      if (p.kind === "weapon_crate") {
        spriteKey = "pickup_weapon_chest";
        pw = 1.88;
        ph = 1.52;
        if (p.itemId === "dive_scooter") {
          sr = 0.58;
          sg = 1.0;
          sb = 0.96;
          gr = 0.24;
          gg = 0.94;
          gb = 0.90;
        } else if (p.itemId === "uv_flare") {
          sr = 0.86;
          sg = 0.68;
          sb = 1.0;
          gr = 0.76;
          gg = 0.38;
          gb = 1.0;
        } else if (p.itemId === "sonar_ping") {
          sr = 0.62;
          sg = 0.92;
          sb = 1.0;
          gr = 0.22;
          gg = 0.84;
          gb = 1.0;
        } else if (p.itemId === "o2_booster") {
          sr = 0.62;
          sg = 1.0;
          sb = 0.76;
          gr = 0.26;
          gg = 0.96;
          gb = 0.54;
        } else {
          gr = 1.0;
          gg = 0.76;
          gb = 0.22;
        }
      } else if (p.kind === "o2_tank") {
        spriteKey = "pickup_o2_canister";
        pw = 1.12;
        ph = 1.58;
        gr = 0.28;
        gg = 0.90;
        gb = 0.98;
      } else if (p.kind === "harpoon_tip") {
        spriteKey = "weapon_harpoon_tip_shock";
        pw = 1.54;
        ph = 0.80;
        if (p.itemId === "poison") {
          sr = 0.74;
          sg = 1.0;
          sb = 0.45;
          gr = 0.60;
          gg = 0.94;
          gb = 0.26;
        } else if (p.itemId === "flame") {
          sr = 1.0;
          sg = 0.68;
          sb = 0.36;
          gr = 1.0;
          gg = 0.48;
          gb = 0.18;
        } else if (p.itemId === "tranq") {
          sr = 0.84;
          sg = 0.72;
          sb = 1.0;
          gr = 0.78;
          gg = 0.56;
          gb = 1.0;
        } else {
          gr = 0.26;
          gg = 0.94;
          gb = 0.98;
        }
      } else if (p.kind === "material") {
        spriteKey = "pickup_fillet_pack";
        pw = 1.38;
        ph = 1.15;
        if (p.itemId.includes("amethyst")) {
          gr = 0.82;
          gg = 0.52;
          gb = 1.0;
        }
      } else if (p.kind === "gold_cache") {
        spriteKey = "ui_gold_coin";
        pw = 1.08;
        ph = 1.08;
      }
      const py = -(p.y + bob);
      this.primBack.pushQuad(p.x, py, -0.12, pw * 1.55, pw * 1.55, 0, gr, gg, gb, 0.22, PARTICLE_ORB);
      this.spriteMain.push(p.x, py, 0.04, pw, ph, this.getFrame(spriteKey, pFrame), false, 0, sr, sg, sb, 1, 0, spriteDepthFog * 0.7);
      if (sonarTicks > 0 && p.kind === "material") {
        const sp = 0.88 + 0.22 * Math.sin(t * 9.0 + p.id);
        this.primFore.pushQuad(p.x, py, 0.54, 2.6 * sp, 2.6 * sp, 0, 0.34, 0.96, 1.0, 0.72, PARTICLE_RING);
        this.primFore.pushQuad(p.x, py, 0.53, 1.45 * sp, 1.45 * sp, 0, 0.98, 0.90, 0.34, 0.44, PARTICLE_ORB);
      }
    }

    // Fish & Flagship Boss pixel sprites + subtle abyss rim glows & boss arena gimmicks
    const sameDive = prevDive !== null && prevDive.layoutSeed === dive.layoutSeed;
    for (let i = 0; i < dive.creatures.length; i++) {
      const c = dive.creatures[i]!;
      if (c.aiState === "dead") continue;
      const pc = sameDive ? this.findPrevCreature(prevDive.creatures, c.id) : null;
      const cx = pc ? lerp(pc.x, c.x, alpha) : c.x;
      const cy = pc ? lerp(pc.y, c.y, alpha) : c.y;
      if (Math.abs(cx - drawCamX) > cullX || Math.abs(cy - drawCamY) > cullY) continue;
      const wy = -cy;

      const desc = SPECIES_RENDER_MAP[c.speciesId] ?? DEFAULT_SPECIES_DESC;
      const isBoss = c.behavior === "boss";
      const isShark =
        isBoss ||
        c.speciesId === "crimson_saw_shark" ||
        c.speciesId === "thresher_shark" ||
        c.speciesId === "abyssal_ridge_shark";
      const isJelly =
        c.speciesId === "glass_jelly" ||
        c.speciesId === "sea_nettle_jelly" ||
        c.speciesId === "comb_jelly_swarm" ||
        c.speciesId === "boss_giant_squid";

      if (isBoss) {
        const bp = 0.90 + 0.12 * Math.sin(t * 3.4 + c.id);
        if (c.speciesId === "boss_giant_squid") {
          this.primBack.pushQuad(cx, wy + 0.5, -0.18, desc.w * 1.75 * bp, desc.h * 1.48 * bp, 0, 0.68, 0.18, 0.88, 0.30, PARTICLE_ORB);
          this.primBack.pushQuad(cx, wy + 0.9, -0.14, desc.w * 1.22 * bp, desc.h * 1.05 * bp, 0, 1.0, 0.34, 0.66, 0.22, PARTICLE_RING);
        } else if (c.speciesId === "boss_wolf_eel") {
          this.primBack.pushQuad(cx, wy, -0.18, desc.w * 1.50 * bp, desc.h * 2.05 * bp, 0, 0.16, 0.92, 0.72, 0.28, PARTICLE_ORB);
        } else {
          this.primBack.pushQuad(cx, wy, -0.18, desc.w * 1.58 * bp, desc.h * 1.58 * bp, 0, 0.14, 0.94, 0.98, 0.30, PARTICLE_ORB);
        }
      } else if (cy >= 112 || c.speciesId === "glass_jelly" || c.speciesId === "sea_nettle_jelly" || c.speciesId === "lantern_angler") {
        const ar = c.speciesId === "viper_moray" || c.speciesId === "abyssal_ridge_shark" ? 0.96 : c.speciesId === "lantern_angler" ? 1.0 : 0.24;
        const ag = c.speciesId === "viper_moray" || c.speciesId === "abyssal_ridge_shark" ? 0.36 : c.speciesId === "lantern_angler" ? 0.88 : 0.90;
        const ab = c.speciesId === "lantern_angler" ? 0.40 : 0.96;
        this.primBack.pushQuad(cx, wy, -0.16, desc.w * 1.52, desc.h * 1.52, 0, ar, ag, ab, cy >= 128 ? 0.24 : 0.12, PARTICLE_ORB);
      }

      // Bioluminescence: HDR cores bloom through the post pass (jelly bells, boss weak-point nodes)
      if (isJelly && !isBoss) {
        const jp = 0.5 + 0.5 * Math.sin(t * 2.6 + c.id * 1.3);
        const jr = desc.r ?? 0.6;
        const jg = desc.g ?? 1.0;
        const jb = desc.b ?? 1.0;
        this.primFore.pushQuad(cx, wy + desc.h * 0.16, 0.3, desc.w * 0.62, desc.w * 0.62, 0, jr * 1.7, jg * 1.7, jb * 1.8, 0.3 + jp * 0.3, PARTICLE_ORB);
        this.primBack.pushQuad(cx, wy + desc.h * 0.1, -0.2, desc.w * 2.1, desc.h * 1.7, 0, jr * 0.7, jg * 0.9, jb, 0.1 + jp * 0.1, PARTICLE_ORB);
      } else if (isBoss) {
        const vulnerable = c.aiState === "stunned" || c.aiState === "carvable";
        const wp = 0.5 + 0.5 * Math.sin(t * (vulnerable ? 9.0 : 3.2) + c.id);
        const f = c.facing === -1 ? -1 : 1;
        const wr = c.speciesId === "boss_giant_squid" ? 1.0 : 0.4;
        const wg = c.speciesId === "boss_giant_squid" ? 0.42 : 1.0;
        const wb = c.speciesId === "boss_giant_squid" ? 0.9 : 0.86;
        const k = vulnerable ? 2.4 : 1.5;
        const sz = (vulnerable ? 1.25 : 0.85) * (0.85 + wp * 0.3);
        // Eye / brain node and a gill node pulsing with weak-point bioluminescence
        this.primFore.pushQuad(cx + f * desc.w * 0.3, wy + desc.h * 0.12, 0.3, sz, sz, 0, wr * k, wg * k, wb * k, 0.55 + wp * 0.35, PARTICLE_ORB);
        this.primFore.pushQuad(cx + f * desc.w * 0.08, wy - desc.h * 0.06, 0.3, sz * 0.75, sz * 0.75, 0, wr * k, wg * k, wb * k, 0.4 + wp * 0.3, PARTICLE_ORB);
      }

      if (c.aiState === "telegraph") {
        const pulse = 0.5 + 0.5 * Math.sin(t * 28.0);
        const vLen = Math.hypot(c.vx, c.vy);
        const lx = vLen > 0.0001 ? c.vx / vLen : c.facing;
        const ly = vLen > 0.0001 ? c.vy / vLen : 0;
        const laneLen = isBoss ? 14.5 : isShark ? 10.5 : 5.4;
        const laneH = isBoss ? 2.4 : isShark ? 1.55 : 0.72;
        this.primBack.pushQuad(cx + lx * laneLen * 0.5, -(cy + ly * laneLen * 0.5), -0.1, laneLen, laneH, Math.atan2(ly, lx), 1.0, 0.16, 0.24, 0.18 + pulse * 0.18, PARTICLE_SOLID);
        this.primBack.pushSegment(cx, wy, cx + lx * laneLen, -(cy + ly * laneLen), -0.06, isBoss ? 0.16 : 0.11, 1.0, 0.40, 0.36, 0.90);
        this.primFore.pushQuad(cx, wy + desc.h * 0.58, 0.55, isBoss ? 1.12 : 0.64, isBoss ? 1.12 : 0.64, 0, 1.0, 0.22, 0.24, 0.92, PARTICLE_ORB);
        this.primFore.pushQuad(cx, wy + desc.h * 0.58, 0.56, isBoss ? 1.50 : 0.88, isBoss ? 1.50 : 0.88, 0, 1.0, 0.80, 0.28, 0.60, PARTICLE_RING);
      }

      const rate = c.aiState === "charge" || c.aiState === "flee" ? 13 : 6.5;
      const frame = Math.floor(t * rate + c.id * 1.7);
      let jitterX = 0;
      let jitterY = 0;
      let flash = this.vfx.getCreatureFlash(c.id);
      let rot = 0;
      if (c.aiState === "telegraph") {
        const pulse = 0.5 + 0.5 * Math.sin(t * 28.0);
        flash = -(0.35 + pulse * 0.55);
        const shake = isBoss ? 0.22 : isShark ? 0.14 : 0.08;
        jitterX = Math.sin(t * 62.0 + c.id) * shake;
        jitterY = Math.cos(t * 54.0 + c.id) * shake;
      } else if (c.aiState === "stunned" && isBoss) {
        flash = 0.28 + 0.22 * Math.sin(t * 18.0);
      } else if (c.aiState === "charge") {
        const ang = Math.atan2(c.vy, c.vx);
        rot = c.facing === 1 ? ang : ang - Math.PI;
        flash = -0.25;
      } else if (c.aiState === "carvable") {
        rot = Math.PI;
      } else if (!isJelly) {
        const pitch = clamp(c.vy * 0.065, -0.35, 0.35);
        rot = c.facing === 1 ? pitch : -pitch;
      }

      // Give school fish very subtle Z depth stagger for crisp layered 3D feel
      const fishZ = isBoss ? 0.22 : 0.10 + ((c.id % 5) - 2) * 0.08;
      const baseR = desc.r ?? 1.0;
      const baseG = desc.g ?? 1.0;
      const baseB = desc.b ?? 1.0;
      const tr = c.shockTicks > 0 ? 0.55 : c.aiState === "carvable" ? 0.78 * baseR : baseR;
      const tg = c.shockTicks > 0 ? 0.96 : c.aiState === "carvable" ? 0.82 * baseG : baseG;
      const tb = c.shockTicks > 0 ? 1.0 : baseB;
      this.spriteMain.push(
        cx + jitterX,
        wy - jitterY,
        fishZ,
        desc.w,
        desc.h,
        this.getFrame(desc.key, frame),
        c.facing === -1,
        rot,
        tr,
        tg,
        tb,
        1,
        flash,
        spriteDepthFog * (isBoss ? 0.65 : 1.0),
      );

      if (c.speciesId === "lantern_angler" && c.aiState !== "carvable") {
        const lx = cx + c.facing * desc.w * 0.44;
        const ly = wy + desc.h * 0.28 - Math.sin(t * 4.5 + c.id) * 0.1;
        this.primFore.pushQuad(lx, ly, 0.45, 1.6, 1.6, 0, 0.46, 0.98, 1.0, 0.40, PARTICLE_ORB);
        this.primFore.pushQuad(lx, ly, 0.47, 0.44, 0.44, 0, 1.0, 0.98, 0.84, 0.95, PARTICLE_ORB);
      }

      if (c.speciesId === "boss_wolf_eel" && c.aiState !== "carvable") {
        const suctionActive = (Math.floor(c.sleepGauge) % 10) % 4 === 2 && c.aiState === "charge";
        const anchorPulse = 0.5 + 0.5 * Math.sin(t * (suctionActive ? 12.0 : 3.2));
        for (let ai = 0; ai < WOLF_ANCHOR_XS.length; ai++) {
          const ax = WOLF_ANCHOR_XS[ai]!;
          const ay = -203.2;
          const halo = suctionActive ? 3.4 + anchorPulse * 0.85 : 2.1;
          this.primFore.pushQuad(ax, ay, 0.42, halo, halo, 0, 0.20, 0.98, 1.0, suctionActive ? 0.46 : 0.22, PARTICLE_ORB);
          this.primFore.pushQuad(ax, ay - 0.45, 0.44, 1.24, 0.44, 0, 0.36, 0.44, 0.54, 0.98, PARTICLE_CAPSULE);
          this.primFore.pushQuad(ax, ay, 0.46, 0.96, 0.96, 0, 0.84, 0.94, 1.0, 0.96, PARTICLE_RING);
        }
        if (suctionActive) {
          const mouthX = cx + c.facing * c.radius * 0.72;
          for (let s = 0; s < 6; s++) {
            const frac = (((s / 6 - t * 1.45) % 1) + 1) % 1;
            const distStream = 2.0 + frac * 11.5;
            const spreadY = (s - 2.5) * 0.95 * frac;
            const sx = mouthX + c.facing * distStream;
            this.primFore.pushSegment(sx, wy - spreadY, sx - c.facing * 1.85, wy - spreadY * 0.78, 0.48, 0.14, 0.44, 0.98, 1.0, 0.60 * (1 - frac * 0.42));
          }
        }
      } else if (c.speciesId === "boss_mantis_shrimp" && c.aiState !== "carvable") {
        const px = 0;
        const latchY = 239.7;
        const ceilingY = 234.0;
        const dropFloorY = 253.5;
        const restY = latchY + 1.1;
        const cd = Math.max(0, Math.round(c.sleepMaxGauge - 999));
        const ready = cd === 0;
        let ballY = restY;
        if (!ready) {
          const elapsed = 320 - cd;
          if (elapsed <= 18) {
            const u = elapsed / 18;
            ballY = restY + (dropFloorY - restY) * (u * u);
          } else if (elapsed <= 50) {
            ballY = dropFloorY;
          } else {
            ballY = dropFloorY + (restY - dropFloorY) * ((elapsed - 50) / 270);
          }
        }
        this.primFore.pushQuad(px, -(ceilingY + 0.35), 0.42, 6.8, 0.62, 0, 0.30, 0.36, 0.44, 0.98, PARTICLE_CAPSULE);
        this.primFore.pushGlowStroke(px, -(ceilingY + 0.55), px, -ballY, 0.44, 0.11, 0.48, 0.78, 0.92, 0.84, 0.90, 0.96, 0.94);
        this.primFore.pushQuad(px, -(ceilingY + 0.72), 0.46, 1.15, 1.15, 0, 0.94, 0.76, 0.26, 0.96, PARTICLE_RING);
        if (ready) {
          const lp = 0.88 + 0.22 * Math.sin(t * 7.5);
          this.primFore.pushQuad(px, -latchY, 0.44, 2.8 * lp, 2.8 * lp, 0, 1.0, 0.86, 0.24, 0.56, PARTICLE_ORB);
          this.primFore.pushQuad(px, -(dropFloorY + 0.6), 0.42, 10.4, 0.30, 0, 1.0, 0.78, 0.20, 0.36, PARTICLE_CAPSULE);
        }
        this.primFore.pushQuad(px, -latchY, 0.48, 1.04, 0.64, 0, ready ? 1.0 : 0.44, ready ? 0.84 : 0.50, ready ? 0.22 : 0.60, 0.99, PARTICLE_CAPSULE);
        this.primFore.pushQuad(px, -ballY, 0.47, 2.45, 2.45, 0, 0.18, 0.22, 0.30, 0.98, PARTICLE_ORB);
        this.primFore.pushQuad(px, -ballY, 0.49, 1.92, 1.92, t * 0.45, 0.42, 0.49, 0.60, 0.98, PARTICLE_CAPSULE);
      }

      if (isBoss && c.aiState !== "carvable") {
        const wolfTailExposed = c.speciesId === "boss_wolf_eel" && (c.aiState === "bite_cooldown" || c.aiState === "stunned");
        const squidFlared = c.speciesId === "boss_giant_squid" && (c.aiState === "bite_cooldown" || c.aiState === "stunned");
        const wpOffX =
          c.speciesId === "boss_mantis_shrimp"
            ? -c.facing * c.radius * 0.58
            : c.speciesId === "boss_wolf_eel"
              ? (wolfTailExposed ? -c.facing * c.radius * 0.62 : c.facing * c.radius * 0.52)
              : c.facing * c.radius * 0.38;
        const wpOffY = wolfTailExposed ? 0.08 * c.radius : 0.22 * c.radius;
        const wpx = cx + wpOffX;
        const wpy = wy + wpOffY;
        const glowD = c.radius * (wolfTailExposed || squidFlared ? 1.25 : 0.95) * (0.9 + 0.16 * Math.sin(t * 9.0));
        if (c.speciesId === "boss_giant_squid") {
          this.primFore.pushQuad(wpx, wpy, 0.48, glowD * 1.55, glowD * 1.40, 0, 1.0, 0.50, 0.14, 0.58, PARTICLE_ORB);
          this.primFore.pushQuad(wpx, wpy, 0.50, glowD * 0.90, glowD * 0.72, 0, 1.0, 0.88, 0.28, 0.98, PARTICLE_ORB);
          this.primFore.pushQuad(wpx, wpy, 0.52, glowD * 0.11, glowD * 0.40, 0, 0.10, 0.02, 0.08, 0.96, PARTICLE_ORB);
        } else if (c.speciesId === "boss_wolf_eel") {
          const tailX = cx - c.facing * c.radius * 0.64;
          this.primFore.pushQuad(tailX, wy + 0.1, 0.48, glowD * (wolfTailExposed ? 1.5 : 0.9), glowD * (wolfTailExposed ? 1.5 : 0.9), 0, 0.52, 1.0, 0.44, wolfTailExposed ? 0.76 : 0.44, PARTICLE_ORB);
          this.primFore.pushQuad(cx + c.facing * c.radius * 0.56, wy + c.radius * 0.22, 0.48, 0.9, 0.9, 0, 1.0, 0.72, 0.20, 0.85, PARTICLE_ORB);
        } else {
          this.primFore.pushQuad(wpx, wpy, 0.48, glowD * 1.2, glowD * 1.2, 0, 1.0, 0.92, 0.28, 0.66, PARTICLE_ORB);
          if (c.aiState !== "stunned") {
            this.primFore.pushQuad(cx + c.facing * c.radius * 0.72, wy, 0.48, 0.36, c.radius * 1.42, 0, 0.66, 0.99, 1.0, 0.58, PARTICLE_CAPSULE);
          }
        }
      }

      if (sonarTicks > 0 && !isBoss && c.potentialStar === 3 && c.aiState !== "carvable") {
        const sp = 0.86 + 0.22 * Math.sin(t * 8.5 + c.id);
        const sDim = Math.max(desc.w, desc.h) * 1.35 * sp;
        this.primFore.pushQuad(cx, wy, 0.55, sDim, sDim, 0, 1.0, 0.90, 0.30, 0.74, PARTICLE_RING);
      }

      if (c.aiState === "carvable") {
        this.primFore.pushBar(cx, wy + desc.h * 0.62, 0.58, 2.1, 0.22, c.carvesRemaining / 3, 1.0, 0.84, 0.24);
      } else if (c.hp < c.maxHp || (isShark && c.aggroTargetActive)) {
        this.primFore.pushBar(cx, wy + desc.h * 0.62, 0.58, isShark ? 3.1 : 1.45, isShark ? 0.24 : 0.16, c.hp / Math.max(1, c.maxHp), isShark ? 0.96 : 0.98, isShark ? 0.22 : 0.76, isShark ? 0.26 : 0.24);
      }
    }

    // Compact crisp pixel-art Diver sprite + held weapon (authentic monumental exploration scale)
    let diverKey = "diver_idle";
    let diverW = 2.20;
    let diverH = 1.48;
    let diverRate = 4.5;
    if (dive.diver.action === "hitstun" || dive.diver.action === "blackout") {
      diverKey = "diver_hit";
      diverRate = 10;
    } else if (dive.diver.action === "knife_slash") {
      diverKey = "diver_slash";
      diverW = 2.62;
      diverH = 1.88;
      diverRate = 22;
    } else if (dive.diver.action === "dash") {
      diverKey = "diver_dash";
      diverW = 2.40;
      diverRate = 13;
    } else if (dive.diver.action === "aim" || dive.diver.action === "harpoon_cast" || dive.diver.action === "harpoon_struggle") {
      diverKey = "diver_aim";
      diverRate = 6;
    } else if (dive.diver.action === "swim" || dive.diver.action === "surfacing") {
      diverKey = "diver_swim";
      diverRate = 9;
    }
    const flip = dive.diver.facing === -1;
    const bodyTilt = clamp(dive.diver.vy * 0.055, -0.42, 0.42) * (flip ? -1 : 1);
    const blinkAlpha = dive.diver.invulnTicks > 0 && Math.floor(dive.diver.invulnTicks / 3) % 2 === 0 ? 0.58 : 1.0;
    const hitFlash = dive.diver.action === "hitstun" ? -0.82 : 0;
    const diverWY = -diverY;
    const prismShieldReady =
      (curr.meta.gear.weaponBlueprints["charm_eq:prism_carapace"] ?? 0) > 0 &&
      (dive.diver.shieldCooldownTicks ?? 0) <= 0;
    if (prismShieldReady) {
      const shPulse = 0.94 + 0.08 * Math.sin(t * 5.0);
      this.primFore.pushQuad(diverX, diverWY, 0.44, 2.75 * shPulse, 2.25 * shPulse, 0, 0.46, 0.94, 1.0, 0.48, PARTICLE_RING);
      this.primBack.pushQuad(diverX, diverWY, 0.20, 2.55 * shPulse, 2.05 * shPulse, 0, 0.32, 0.86, 1.0, 0.16, PARTICLE_ORB);
    }
    this.spriteMain.push(diverX, diverWY, 0.34, diverW, diverH, this.getFrame(diverKey, Math.floor(t * diverRate)), flip, bodyTilt, 1, 1, 1, blinkAlpha, hitFlash, 0.05);

    if (dive.diver.action !== "knife_slash") {
      const wKey = dive.activeSlot === "firearm" ? "weapon_rifle_underwater" : dive.activeSlot === "harpoon" ? "weapon_harpoon_body" : null;
      if (wKey) {
        const wx = diverX + Math.cos(diverAim) * 0.58;
        const wy = -(diverY + Math.sin(diverAim) * 0.58 + 0.06);
        const wRot = flip ? diverAim - Math.PI : diverAim;
        this.spriteMain.push(wx, wy, 0.40, 1.32, 0.48, this.getFrame(wKey, 0), flip, wRot, 1, 1, 1, blinkAlpha, 0, 0.04);
      }
    }

    // Headlamp / visor rim-glow: a warm HDR bezel halo from Medium Depth that blooms through the post pass
    if (lampIntensity > 0.01) {
      const lx = diverX + Math.cos(diverAim) * 0.72;
      const ly = -(diverY + Math.sin(diverAim) * 0.72 - 0.18);
      const halo = 1.3 + this.lampBeam * 0.5;
      this.primFore.pushQuad(lx, ly, 0.5, halo, halo, 0, 1.0, 0.86, 0.6, 0.34 * lampIntensity, PARTICLE_ORB);
      this.primFore.pushQuad(lx, ly, 0.52, 0.95, 0.95, 0, 1.0, 0.94, 0.72, 0.56 * lampIntensity, PARTICLE_ORB);
      this.primFore.pushQuad(lx, ly, 0.54, 0.34, 0.34, 0, 1.6, 1.55, 1.4, 0.94 * lampIntensity, PARTICLE_ORB);
    }

    // Aim sightline & reticle (full when aiming/charging, subtle passive cursor sightline otherwise)
    const charging = dive.activeSlot === "harpoon" && dive.harpoon.phase === "ready" && dive.harpoon.phaseTimerSec > 0.01;
    if ((aimActive || charging) && dive.activeSlot !== "knife" && dive.harpoon.phase === "ready") {
      const chargeRatio = charging ? Math.min(1, dive.harpoon.phaseTimerSec / 0.8) : 0;
      const range = dive.activeSlot === "harpoon" ? dive.harpoon.maxRangeUnits * (1 + chargeRatio * 0.28) : 11.5;
      const ax = Math.cos(diverAim);
      const ay = -Math.sin(diverAim);
      const ar = dive.activeSlot === "firearm" ? 1.0 : lerp(0.42, 1.0, chargeRatio);
      const ag = dive.activeSlot === "firearm" ? 0.86 : lerp(0.98, 0.82, chargeRatio * chargeRatio);
      const ab = dive.activeSlot === "firearm" ? 0.30 : lerp(1.0, 0.26, chargeRatio);
      this.primFore.pushSegment(diverX + ax * 1.05, diverWY + ay * 1.05, diverX + ax * range, diverWY + ay * range, 0.52, 0.04 + chargeRatio * 0.025, ar, ag, ab, 0.24 + chargeRatio * 0.22);
      const dots = 11;
      const march = (t * 2.4) % 1;
      for (let di = 1; di <= dots; di++) {
        const dist = ((di - 0.5 + march * 0.55) / dots) * range;
        const dotAlpha = (1 - di / (dots + 2.5)) * (0.56 + chargeRatio * 0.42);
        const ds = 0.16 + chargeRatio * 0.09;
        this.primFore.pushQuad(diverX + ax * dist, diverWY + ay * dist, 0.54, ds, ds, diverAim, 1.0, 0.99, 0.94, dotAlpha, PARTICLE_CAPSULE);
      }
      const rSize = 0.68 - chargeRatio * 0.16 + Math.sin(t * 7.5) * 0.05;
      this.primFore.pushQuad(diverX + ax * range, diverWY + ay * range, 0.55, rSize, rSize, 0, ar, ag, ab, 0.70 + chargeRatio * 0.26, PARTICLE_RING);
      if (charging) {
        this.primFore.pushBar(diverX, diverWY + 1.38, 0.60, 1.82, 0.20, chargeRatio, 1.0, 0.88 - chargeRatio * 0.28, 0.24);
      }
    } else if (passiveAimVisible && dive.activeSlot !== "knife" && dive.harpoon.phase === "ready") {
      const range = dive.activeSlot === "harpoon" ? dive.harpoon.maxRangeUnits : 10.5;
      const ax = Math.cos(diverAim);
      const ay = -Math.sin(diverAim);
      const ar = dive.activeSlot === "firearm" ? 0.98 : 0.56;
      const ag = dive.activeSlot === "firearm" ? 0.88 : 0.96;
      const ab = dive.activeSlot === "firearm" ? 0.44 : 1.0;
      this.primFore.pushSegment(diverX + ax * 1.15, diverWY + ay * 1.15, diverX + ax * range, diverWY + ay * range, 0.51, 0.025, ar, ag, ab, 0.14);
      for (let di = 1; di <= 5; di++) {
        const dist = (di / 5.5) * range;
        const dotAlpha = (1 - di / 6.5) * 0.28;
        this.primFore.pushQuad(diverX + ax * dist, diverWY + ay * dist, 0.53, 0.10, 0.10, diverAim, 0.95, 0.99, 1.0, dotAlpha, PARTICLE_CAPSULE);
      }
      this.primFore.pushQuad(diverX + ax * range, diverWY + ay * range, 0.54, 0.46, 0.46, 0, ar, ag, ab, 0.34, PARTICLE_RING);
    }

    // Active harpoon tether & tip sprite
    if (dive.harpoon.phase !== "ready") {
      const tipX = sameDive && prevDive.harpoon.phase !== "ready" ? lerp(prevDive.harpoon.tipX, dive.harpoon.tipX, alpha) : dive.harpoon.tipX;
      const tipWY = -(sameDive && prevDive.harpoon.phase !== "ready" ? lerp(prevDive.harpoon.tipY, dive.harpoon.tipY, alpha) : dive.harpoon.tipY);
      const startX = diverX + Math.cos(diverAim) * 0.68;
      const startWY = diverWY - Math.sin(diverAim) * 0.68;
      const isStruggle = dive.harpoon.phase === "struggle";
      const segs = isStruggle ? 12 : 4;
      const vibrate = isStruggle ? 0.22 : dive.harpoon.phase === "extending" ? 0.05 : 0.02;
      const dx = tipX - startX;
      const dy = tipWY - startWY;
      const len = Math.max(0.01, Math.hypot(dx, dy));
      const nx = -dy / len;
      const ny = dx / len;
      const tipKind = dive.harpoon.tip;
      const ropeR = tipKind === "flame" ? 1.0 : tipKind === "poison" ? 0.56 : tipKind === "tranq" ? 0.78 : tipKind === "shock" ? 0.24 : 0.46;
      const ropeG = tipKind === "flame" ? 0.54 : tipKind === "poison" ? 0.98 : tipKind === "tranq" ? 0.58 : 0.96;
      const ropeB = tipKind === "flame" ? 0.20 : tipKind === "poison" ? 0.28 : 1.0;
      let px = startX;
      let py = startWY;
      for (let s = 1; s <= segs; s++) {
        const u = s / segs;
        const wave = Math.sin(u * Math.PI) * Math.sin(t * (isStruggle ? 46 : 24) + u * 9.5) * vibrate;
        const qx = startX + dx * u + nx * wave;
        const qy = startWY + dy * u + ny * wave;
        this.primFore.pushGlowStroke(px, py, qx, qy, 0.56, isStruggle ? 0.08 : 0.065, ropeR, ropeG, ropeB, 1.0, 0.99, 0.92, 0.96);
        px = qx;
        py = qy;
      }
      const tipKey = tipKind !== "steel" ? "weapon_harpoon_tip_shock" : "weapon_harpoon_tip_steel";
      const simTipAng = Math.atan2(-(tipWY - startWY), tipX - startX);
      this.spriteFront.push(tipX, tipWY, 0.68, 0.98, 0.48, this.getFrame(tipKey, Math.floor(t * 14)), false, simTipAng, ropeR, ropeG, ropeB, 1, 0.14, 0);
    }

    // Projectiles
    for (let i = 0; i < dive.projectiles.length; i++) {
      const pr = dive.projectiles[i]!;
      const pwy = -pr.y;
      if (pr.owner === "creature") {
        if (pr.kind === "net") {
          this.primFore.pushQuad(pr.x, pwy, 0.55, pr.radius * 2.5, pr.radius * 2.5, 0, 0.14, 0.04, 0.26, 0.80, PARTICLE_ORB);
        } else if (pr.kind === "shockwave") {
          const ang = Math.atan2(pr.vy, pr.vx);
          this.primFore.pushQuad(pr.x, pwy, 0.55, pr.radius * 2.3, pr.radius * 2.3, ang, 0.28, 0.96, 1.0, 0.72, PARTICLE_ORB);
          this.primFore.pushQuad(pr.x, pwy, 0.57, pr.radius * 1.1, pr.radius * 2.0, ang, 1.0, 0.96, 0.64, 0.88, PARTICLE_CAPSULE);
        } else {
          const ang = Math.atan2(pr.vy, pr.vx);
          this.primFore.pushGlowStroke(pr.x - Math.cos(ang) * 1.45, -(pr.y - Math.sin(ang) * 1.45), pr.x + Math.cos(ang) * 0.4, -(pr.y + Math.sin(ang) * 0.4), 0.56, 0.22, 0.98, 0.26, 0.56, 1.0, 0.86, 0.94, 0.92);
        }
      } else {
        const ang = Math.atan2(pr.vy, pr.vx);
        this.primFore.pushGlowStroke(pr.x - Math.cos(ang) * 0.72, -(pr.y - Math.sin(ang) * 0.72), pr.x, pwy, 0.56, 0.09, 1.0, 0.84, 0.28, 1.0, 0.99, 0.84, 0.85);
        this.spriteFront.push(pr.x, pwy, 0.68, 0.72, 0.30, this.getFrame("proj_dart", 0), false, ang, 1, 1, 1, 1, 0.35, 0);
      }
    }

    if (dive.diver.surfaceHoldSec > 0.02) {
      this.primFore.pushBar(diverX, diverWY + 1.45, 0.62, 2.2, 0.26, dive.diver.surfaceHoldSec, 0.34, 0.96, 0.68);
    }

    // Subtle pooled particle bubbles & combat VFX right beside the diver plane
    this.emitPooledParticles(0.50);
  }

  private updateOceanAtmosphere(
    curr: SimState,
    drawCamX: number,
    drawCamY: number,
    animT: number,
    danger: number,
    hitPulse: number,
    lampX: number,
    lampY: number,
    lampDx: number,
    lampDy: number,
    lampIntensity: number,
    cbMode: number,
  ): void {
    const isNightDive = curr.phase === "dive" && Boolean(curr.dive?.isNightDive);
    const depth = Math.max(0, drawCamY);
    const tMed = smoothstep(26, 62, depth);
    const tDeep = smoothstep(98, 138, depth);

    this.tmpFogCol.copy(COL_SHALLOW_MID).lerp(COL_MED_MID, tMed).lerp(COL_DEEP_MID, tDeep);
    this.tmpTopCol.copy(COL_SHALLOW_TOP).lerp(COL_MED_TOP, tMed).lerp(COL_DEEP_TOP, tDeep);
    this.tmpBotCol.copy(COL_SHALLOW_BOT).lerp(COL_MED_BOT, tMed).lerp(COL_DEEP_BOT, tDeep);
    if (isNightDive) {
      const nightMix = 0.85 * (1 - tDeep);
      this.tmpFogCol.lerp(COL_NIGHT_MID, nightMix);
      this.tmpTopCol.lerp(COL_NIGHT_TOP, nightMix);
      this.tmpBotCol.lerp(COL_NIGHT_BOT, nightMix);
    }

    const refCamZ = curr.phase === "dive" ? DIVE_CAMERA_Z : SURFACE_CAMERA_Z;
    const pullbackFogScale = this.camZ > refCamZ ? lerp(1, refCamZ / this.camZ, 0.78) : 1;
    const weatherFogAdd = curr.weather === "fog" ? 0.0055 : curr.weather === "heavy_rain" ? 0.0018 : 0;
    const fogDensity =
      (lerp(lerp(0.0155, 0.020, tMed), 0.0215, tDeep) + (isNightDive ? 0.0035 : 0) + weatherFogAdd) * pullbackFogScale;
    this.oceanFog.color.copy(this.tmpFogCol);
    this.oceanFog.density = fogDensity;
    if (this.oceanScene.background instanceof THREE.Color) {
      this.oceanScene.background.copy(this.tmpFogCol);
      // Off-screen buffer clears in working space: pre-encode so the clear matches on-screen output
      if (this.postEnabled) this.oceanScene.background.convertLinearToSRGB();
    }

    // Sky mood (sunny / overcast rain / golden dusk)
    const uSkyZen = this.oceanBackdropMat.uniforms["uSkyZenith"]!.value as THREE.Color;
    const uSkyMid = this.oceanBackdropMat.uniforms["uSkyMid"]!.value as THREE.Color;
    const uSkyHor = this.oceanBackdropMat.uniforms["uSkyHorizon"]!.value as THREE.Color;
    const uSunCol = this.oceanBackdropMat.uniforms["uSunCol"]!.value as THREE.Color;
    const uSkyRef = this.oceanSurfaceMat.uniforms["uSkyReflect"]!.value as THREE.Color;
    const uSurfSun = this.oceanSurfaceMat.uniforms["uSunCol"]!.value as THREE.Color;
    let sunStrength = 1.0;

    if (curr.timeOfDay === "evening" || isNightDive) {
      uSkyZen.set("#1c2f59");
      uSkyMid.set("#7a5c7e");
      uSkyHor.set("#f2a679");
      uSunCol.set("#ffd099");
      uSkyRef.set("#b3848a");
      sunStrength = isNightDive ? 0.15 : 0.82;
    } else if (curr.weather === "rain" || curr.weather === "heavy_rain" || curr.weather === "fog") {
      uSkyZen.set("#446377");
      uSkyMid.set("#7392a2");
      uSkyHor.set("#b5c9d1");
      uSunCol.set("#dce8ed");
      uSkyRef.set("#8eabb8");
      sunStrength = 0.35;
    } else {
      // Vibrant tropical cyan zenith melting into a luminous white-gold horizon
      uSkyZen.set("#1478c8");
      uSkyMid.set("#3fc0e6");
      uSkyHor.set("#fff0cf");
      uSunCol.set("#fff0c4");
      uSkyRef.set("#8fd9ec");
      sunStrength = 1.0;
    }
    uSurfSun.copy(uSunCol);

    this.oceanBackdrop.position.set(drawCamX, -drawCamY, -64);
    this.oceanBackdropMat.uniforms["uTime"]!.value = animT;
    (this.oceanBackdropMat.uniforms["uCamPos"]!.value as THREE.Vector3).set(drawCamX, -drawCamY, this.camZ);
    (this.oceanBackdropMat.uniforms["uWaterTop"]!.value as THREE.Color).copy(this.tmpTopCol);
    (this.oceanBackdropMat.uniforms["uWaterMid"]!.value as THREE.Color).copy(this.tmpFogCol);
    (this.oceanBackdropMat.uniforms["uWaterBot"]!.value as THREE.Color).copy(this.tmpBotCol);
    this.oceanBackdropMat.uniforms["uSunStrength"]!.value = sunStrength;
    this.oceanBackdropMat.uniforms["uShaftStrength"]!.value = isNightDive ? 0.0 : (1 - tDeep) * sunStrength;
    this.oceanBackdropMat.uniforms["uDanger"]!.value = danger;
    this.oceanBackdropMat.uniforms["uHitPulse"]!.value = hitPulse;
    this.oceanBackdropMat.uniforms["uNightDive"]!.value = isNightDive ? 1 : 0;
    this.oceanBackdropMat.uniforms["uColorblind"]!.value = cbMode;

    this.oceanSurfaceMat.uniforms["uTime"]!.value = animT;
    this.oceanSurfaceMat.uniforms["uSunStrength"]!.value = sunStrength;
    this.oceanSurfaceMat.uniforms["uColorblind"]!.value = cbMode;

    // Hemisphere + directional sunlight tracks depth smoothly so top caps glow warmly and overhangs darken
    this.tmpHemiSky.copy(COL_HEMI_SKY_SHALLOW).lerp(COL_HEMI_SKY_MED, tMed).lerp(COL_HEMI_SKY_DEEP, tDeep);
    this.tmpHemiGnd.copy(COL_HEMI_GND_SHALLOW).lerp(COL_HEMI_GND_MED, tMed).lerp(COL_HEMI_GND_DEEP, tDeep);
    this.tmpSunCol.copy(COL_SUN_SHALLOW).lerp(COL_SUN_MED, tMed).lerp(COL_SUN_DEEP, tDeep);
    const nightDim = isNightDive ? 0.36 : 1.0;
    this.oceanHemi.color.copy(this.tmpHemiSky);
    this.oceanHemi.groundColor.copy(this.tmpHemiGnd);
    this.oceanHemi.intensity = lerp(lerp(1.42, 1.18, tMed), 0.72, tDeep) * nightDim;
    this.oceanSun.color.copy(this.tmpSunCol);
    this.oceanSun.intensity = lerp(lerp(1.88, 1.38, tMed), 0.48, tDeep) * nightDim;
    this.oceanSun.position.set(drawCamX - 12, -drawCamY + 34, 18);
    this.oceanFill.intensity = lerp(lerp(0.36, 0.28, tMed), 0.14, tDeep) * nightDim;

    // Subtle soft cellular caustics strictly on upward top shelf faces
    this.tmpCausticCol.copy(COL_CAUSTIC_SHALLOW).lerp(COL_CAUSTIC_MED, tMed);
    this.topCapUniforms.uTime.value = animT;
    this.topCapUniforms.uCausticStrength.value = isNightDive ? 0.0 : (1 - smoothstep(45, 118, depth)) * sunStrength;
    this.topCapUniforms.uCausticColor.value.copy(this.tmpCausticCol);

    // Instanced swaying 3D kelp uniforms
    this.kelpMat.uniforms["uTime"]!.value = animT;
    (this.kelpMat.uniforms["uFogColor"]!.value as THREE.Color).copy(this.tmpFogCol);
    this.kelpMat.uniforms["uFogDensity"]!.value = fogDensity;
    this.kelpMat.uniforms["uLightScale"]!.value = lerp(lerp(1.06, 0.88, tMed), 0.45, tDeep) * nightDim;
    this.kelpMat.uniforms["uColorblind"]!.value = cbMode;

    // Pixel-art reef decals share the water column's fog, depth light falloff and Shallows sun rim
    const reefU = this.reefDecalMat.uniforms;
    reefU["uTime"]!.value = animT;
    (reefU["uFogColor"]!.value as THREE.Color).copy(this.tmpFogCol);
    reefU["uFogDensity"]!.value = fogDensity;
    const reefLight = lerp(lerp(1.0, 0.8, tMed), 0.48, tDeep) * (isNightDive ? 0.55 : 1.0);
    (reefU["uLight"]!.value as THREE.Color).setRGB(reefLight * 0.97, reefLight, reefLight);
    reefU["uSunRim"]!.value = (1 - smoothstep(6, 60, depth)) * sunStrength * 0.38;
    (reefU["uRimColor"]!.value as THREE.Color).copy(uSunCol);
    reefU["uColorblind"]!.value = cbMode;

    // Blue Hole living background: terraced canyon haze layers, fish schools, god-rays, motes
    const night01 = isNightDive ? 1 : 0;
    const canyonU = this.canyonTerraceMat.uniforms;
    canyonU["uTime"]!.value = animT;
    canyonU["uNight"]!.value = night01;
    canyonU["uCaustic"]!.value = isNightDive ? 0 : sunStrength;
    canyonU["uColorblind"]!.value = cbMode;
    const fishU = this.fishSchoolMat.uniforms;
    fishU["uTime"]!.value = animT;
    fishU["uNight"]!.value = night01;
    fishU["uColorblind"]!.value = cbMode;
    const raysOn = isNightDive ? 0 : sunStrength * (1 - smoothstep(30, 92, depth));
    this.godRayMat.uniforms["uTime"]!.value = animT;
    this.godRayMat.uniforms["uStrength"]!.value = raysOn;
    const moteU = this.moteFieldMat.uniforms;
    moteU["uTime"]!.value = animT;
    (moteU["uCam"]!.value as THREE.Vector3).set(drawCamX, -drawCamY, 0);
    moteU["uRay"]!.value = raysOn;
    moteU["uBase"]!.value = lerp(lerp(0.22, 0.16, tMed), 0.1, tDeep);
    (moteU["uGlow"]!.value as THREE.Color).setRGB(lerp(0.95, 0.55, tDeep), lerp(1.0, 0.75, tDeep), lerp(0.9, 1.0, tDeep));

    // Surface skyline decals: misty atmospheric perspective toward the horizon sky color
    const skyU = this.skyDecalMat.uniforms;
    skyU["uTime"]!.value = animT;
    skyU["uFogDensity"]!.value = 0;
    // Pale-cyan aerial perspective so distant karst recedes and foreground silhouettes separate
    (skyU["uHazeColor"]!.value as THREE.Color).copy(uSkyHor).lerp(uSkyMid, 0.5).lerp(COL_SKY_HAZE_CYAN, sunStrength > 0.9 ? 0.45 : 0.15);
    (skyU["uRimColor"]!.value as THREE.Color).copy(uSunCol);
    skyU["uSunRim"]!.value = 0.3 * sunStrength;
    if (curr.timeOfDay === "evening" || isNightDive) {
      (skyU["uLight"]!.value as THREE.Color).setRGB(1.0, 0.8, 0.72);
    } else if (sunStrength < 0.5) {
      (skyU["uLight"]!.value as THREE.Color).setRGB(0.78, 0.83, 0.87);
    } else {
      (skyU["uLight"]!.value as THREE.Color).setRGB(1.0, 1.0, 0.97);
    }
    skyU["uColorblind"]!.value = cbMode;

    // Real 3D SpotLight + feathered Fresnel volumetric headlamp cone below 130m (or night dive)
    const lampWY = -lampY;
    const lampDirWY = -lampDy;
    if (lampIntensity > 0.01 && this.lampBeam > 0.01) {
      this.headlampSpot.intensity = 14.5 * lampIntensity * this.lampBeam;
      this.headlampSpot.position.set(lampX, lampWY, 4.6);
      this.headlampTarget.position.set(lampX + lampDx * 18, lampWY + lampDirWY * 18, -2.8);
      this.headlampTarget.updateMatrixWorld();

      const coneLen = 20.5;
      this.headlampCone.visible = true;
      this.headlampCone.position.set(lampX + lampDx * (coneLen * 0.48), lampWY + lampDirWY * (coneLen * 0.48), -0.15);
      // Align ConeGeometry apex (+Y) back toward the diver headlamp origin
      const angZ = Math.atan2(lampDirWY, lampDx) + Math.PI * 0.5;
      this.headlampCone.rotation.set(0, 0, angZ);
      this.headlampConeMat.uniforms["uIntensity"]!.value = lampIntensity * this.lampBeam;
    } else {
      this.headlampSpot.intensity = 0;
      this.headlampCone.visible = false;
    }

    // Sprite batch atmospheric tinting
    (this.spriteMat.uniforms["uFogSrgb"]!.value as THREE.Color).copy(this.tmpFogCol);
    (this.spriteMat.uniforms["uRimColor"]!.value as THREE.Color).copy(COL_RIM_SHALLOW).lerp(COL_RIM_DEEP, tDeep);
    this.spriteMat.uniforms["uScene"]!.value = 0;
    this.spriteMat.uniforms["uRimStrength"]!.value = 0.24;
    // Top-down sun rim on silhouettes is strongest in the sunlit Shallows and fades with depth
    this.spriteMat.uniforms["uSunRim"]!.value = (1 - smoothstep(8, 70, depth)) * sunStrength * 0.62 + (1 - tDeep) * 0.08;
    // Teal-slate distance haze/desaturation deepens through the water column
    this.spriteMat.uniforms["uDepthHaze"]!.value = tMed * 0.07 + tDeep * 0.1 + (isNightDive ? 0.06 : 0);
    (this.spriteMat.uniforms["uLampPos"]!.value as THREE.Vector2).set(lampX, lampWY);
    (this.spriteMat.uniforms["uLampDir"]!.value as THREE.Vector3).set(lampDx, lampDirWY, lampIntensity);
    (reefU["uLampPos"]!.value as THREE.Vector2).set(lampX, lampWY);
    (reefU["uLampDir"]!.value as THREE.Vector3).set(lampDx, lampDirWY, lampIntensity);
    this.spriteMat.uniforms["uAmbientLift"]!.value =
      lerp(1.0, 0.66, tDeep) * (isNightDive ? 0.74 : 1.0) * (1 - Math.min(1, lampIntensity) * 0.1);
    this.spriteMat.uniforms["uColorblind"]!.value = cbMode;
    this.primMat.uniforms["uColorblind"]!.value = cbMode;
  }

  render(
    prev: SimState,
    curr: SimState,
    rawAlpha: number,
    frameDt: number,
    settings: RenderSettings,
    obstacles: readonly RenderObstacleBox[],
    aimActive: boolean,
    passiveAimVisible = false,
  ): void {
    this.resize();
    this.animTime += frameDt;
    const alpha = settings.classicTickSnap ? 1 : clamp(rawAlpha, 0, 1);
    const t = this.animTime;
    const animT = settings.reducedMotion ? t * 0.15 : t;
    const cbMode = colorblindIndex(settings.colorblindPalette);

    const isSushiPhase =
      curr.phase === "sushi_prep" || curr.phase === "sushi_service" || curr.phase === "night_summary";
    const wasSushi =
      prev.phase === "sushi_prep" || prev.phase === "sushi_service" || prev.phase === "night_summary";

    const cameraMode: AdaptiveCameraMode = curr.phase === "dive" ? "dive" : isSushiPhase ? "sushi" : "surface";
    this.lastCameraMode = cameraMode;
    const aspect = this.widthPx / Math.max(1, this.heightPx);
    const aspectChanged = Math.abs(aspect - this.lastRenderAspect) > 0.005;
    this.lastRenderAspect = aspect;
    const framing = this.applyCameraProjection(cameraMode, aspect);
    let targetCamZ = framing.camZ;
    let bossCameraActive = false;

    let targetCamX = 0;
    let targetCamY = isSushiPhase ? -0.35 : curr.phase === "boat" ? -0.45 : -0.75;
    let lookOffsetY = isSushiPhase ? -0.75 : curr.phase === "dive" ? -0.15 : -1.05;
    let danger = 0;

    const dive = curr.dive;
    const prevDive = prev.dive;
    const sushi = curr.sushi;
    const prevSushi = prev.sushi;
    let diverX = 0;
    let diverY = 1.5;
    let diverAim = 0;
    let lampX = 0;
    let lampY = 0;
    let lampDx = 1;
    let lampDy = 0;
    let lampIntensity = 0;

    if (isSushiPhase) {
      if (sushi) {
        const sx = prevSushi ? lerp(prevSushi.server.x, sushi.server.x, alpha) : sushi.server.x;
        const maxPan = Math.max(0, 13.0 - Math.min(13.0, this.halfW));
        targetCamX = clamp(sx * 0.58, -maxPan, maxPan);
      } else {
        targetCamX = -0.8;
      }
    } else if (curr.phase === "dive" && dive) {
      const sameDive = prevDive !== null && prevDive.layoutSeed === dive.layoutSeed;
      diverX = sameDive ? lerp(prevDive.diver.x, dive.diver.x, alpha) : dive.diver.x;
      diverY = sameDive ? lerp(prevDive.diver.y, dive.diver.y, alpha) : dive.diver.y;
      diverAim = sameDive ? lerpAngle(prevDive.diver.aimAngleRad, dive.diver.aimAngleRad, alpha) : dive.diver.aimAngleRad;

      const bossCam = computeBossArenaCameraTarget(dive, diverX, diverY, diverAim, framing, aspect);
      bossCameraActive = bossCam.active;
      targetCamX = bossCam.targetCamX;
      targetCamY = bossCam.targetCamY;
      targetCamZ = bossCam.targetCamZ;
      lookOffsetY = -0.22;

      if (dive.diver.warningLevel === "urgent" || dive.diver.pressureTier === "limit") danger = 0.90;
      else if (dive.diver.pressureTier === "danger") danger = 0.56;
      else if (dive.diver.warningLevel === "low" || dive.diver.pressureTier === "warning") danger = 0.28;

      // Visor rim-glow kicks in through Medium Depth and grows into a full volumetric beam in the Depths
      this.lampBeam = dive.isNightDive ? 1 : smoothstep(96, 132, dive.depthMeters);
      if (dive.depthMeters >= 45 || dive.isNightDive) {
        lampDx = Math.cos(diverAim);
        lampDy = Math.sin(diverAim);
        lampX = diverX + lampDx * 0.78;
        lampY = diverY + lampDy * 0.78 - 0.14;
        lampIntensity = dive.isNightDive
          ? 0.88
          : dive.depthMeters >= 130
            ? 0.80 + 0.20 * clamp((dive.depthMeters - 130) / 30, 0, 1)
            : lerp(0.18, 0.8, smoothstep(45, 130, dive.depthMeters));
      }
    }

    const snapCam =
      aspectChanged ||
      (curr.phase === "dive" && prev.phase !== "dive") ||
      (curr.phase !== "dive" && prev.phase === "dive") ||
      (isSushiPhase && !wasSushi) ||
      (!isSushiPhase && wasSushi) ||
      Math.hypot(targetCamX - this.camX, targetCamY - this.camY) > 14;
    const follow = snapCam ? 1 : Math.min(1, frameDt * 8.5);
    this.camX = lerp(this.camX, targetCamX, follow);
    this.camY = lerp(this.camY, targetCamY, follow);
    this.camZ = lerp(this.camZ, targetCamZ, follow);
    this.lastBossCameraActive = bossCameraActive;
    const effTanHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    this.halfH = this.camZ * effTanHalf;
    this.halfW = this.halfH * aspect;

    this.vfx.update(frameDt, curr, this.camX, this.camY, settings);
    let hitPulse = 0;
    if (curr.phase === "dive") {
      hitPulse = this.vfx.getDamagePulse();
      if (dive?.diver.action === "hitstun") hitPulse = Math.max(hitPulse, 0.92);
    }

    const drawCamX = this.camX + this.vfx.getShakeX();
    const drawCamY = this.camY + this.vfx.getShakeY();
    const camWorldY = -drawCamY;
    const unshakenWorldY = -this.camY;
    const camPosYOffset = isSushiPhase ? 0.65 : curr.phase === "dive" ? 0.15 : 1.55;

    this.camera.position.set(drawCamX, camWorldY + camPosYOffset, this.camZ);
    this.camera.lookAt(drawCamX, camWorldY + lookOffsetY, 0);
    this.camera.updateMatrixWorld();

    this.aimCamera.position.set(this.camX, unshakenWorldY + camPosYOffset, this.camZ);
    this.aimCamera.lookAt(this.camX, unshakenWorldY + lookOffsetY, 0);
    this.aimCamera.updateMatrixWorld();

    if (curr.phase === "dive") {
      this.lastRenderedDiverX = diverX;
      this.lastRenderedDiverY = diverY;
      this.refreshDiverScreenAnchor(diverX, diverY);
    }

    // Reset & populate shared dynamic sprite/primitive overlay batches
    this.primBack.reset();
    this.castBackBatch.reset();
    this.spriteMain.reset();
    this.patronBatch.reset();
    this.castForeBatch.reset();
    this.primFore.reset();
    this.spriteFront.reset();

    if (isSushiPhase) {
      if (this.dynamicOverlay.parent !== this.sushiScene) {
        this.sushiScene.add(this.dynamicOverlay);
      }
      this.nightBayBackdrop.position.x = drawCamX * 0.35;
      this.nightBayBackdropMat.uniforms["uTime"]!.value = animT;
      this.nightBayBackdropMat.uniforms["uColorblind"]!.value = cbMode;
      this.nightBayWaterMat.uniforms["uTime"]!.value = animT;
      this.nightBayWaterMat.uniforms["uColorblind"]!.value = cbMode;
      (this.spriteMat.uniforms["uFogSrgb"]!.value as THREE.Color).copy(COL_SUSHI_BG);
      (this.spriteMat.uniforms["uRimColor"]!.value as THREE.Color).copy(COL_RIM_SUSHI);
      this.spriteMat.uniforms["uScene"]!.value = 1;
      this.spriteMat.uniforms["uRimStrength"]!.value = 0.28;
      this.spriteMat.uniforms["uMoonRim"]!.value = 0.2;
      this.spriteMat.uniforms["uDepthHaze"]!.value = 0;
      (this.spriteMat.uniforms["uLampDir"]!.value as THREE.Vector3).set(1, 0, 0);
      this.spriteMat.uniforms["uAmbientLift"]!.value = 0.8;
      this.spriteMat.uniforms["uColorblind"]!.value = cbMode;
      this.primMat.uniforms["uColorblind"]!.value = cbMode;
      this.populateSushiSprites(prevSushi, sushi, alpha, frameDt, t, settings.reducedMotion);
    } else {
      if (this.dynamicOverlay.parent !== this.oceanScene) {
        this.oceanScene.add(this.dynamicOverlay);
      }
      this.updateOceanAtmosphere(curr, drawCamX, drawCamY, animT, danger, hitPulse, lampX, lampY, lampDx, lampDy, lampIntensity, cbMode);
      this.populateOceanEntities(prev, curr, alpha, t, settings, obstacles, aimActive, passiveAimVisible, drawCamX, drawCamY, diverX, diverY, diverAim, lampIntensity);
    }

    this.primBack.commit();
    this.castBackBatch.commit();
    this.spriteMain.commit();
    this.patronBatch.commit();
    this.castForeBatch.commit();
    this.primFore.commit();
    this.spriteFront.commit();

    const tr = this.threeRenderer;
    if (tr && this.gl && !this.gl.isContextLost()) {
      const scene = isSushiPhase ? this.sushiScene : this.oceanScene;
      if (this.postEnabled) {
        this.updatePostGrade(
          isSushiPhase,
          curr.phase === "dive",
          Math.max(0, this.camY),
          curr.phase === "dive" && Boolean(dive?.isNightDive),
          this.oceanBackdropMat.uniforms["uSunStrength"]!.value as number,
        );
        this.renderWithPost(tr, scene);
      } else {
        tr.render(scene, this.camera);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.castImage) {
      this.castImage.onload = null;
      this.castImage.onerror = null;
      this.castImage = null;
    }
    this.canvas.removeEventListener("webglcontextlost", this.handleContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.handleContextRestored);
    this.dynamicOverlay.removeFromParent();
    disposeObjectTree(this.diveTerrainGroup);
    disposeObjectTree(this.surfaceLedgesGroup);
    disposeObjectTree(this.boatGroup);
    disposeObjectTree(this.horizonCliffsGroup);
    this.oceanBackdrop.geometry.dispose();
    this.oceanBackdropMat.dispose();
    this.oceanSurface.geometry.dispose();
    this.oceanSurfaceMat.dispose();
    this.headlampCone.geometry.dispose();
    this.headlampConeMat.dispose();
    disposeObjectTree(this.sushiScene);
    this.primBack.dispose();
    this.spriteMain.dispose();
    this.primFore.dispose();
    this.spriteFront.dispose();
    this.patronBatch.dispose();
    this.patronMat.dispose();
    this.patronTex.dispose();
    this.castBackBatch.dispose();
    this.castForeBatch.dispose();
    this.castMat.dispose();
    this.castTex.dispose();
    this.spriteMat.dispose();
    this.primMat.dispose();
    this.topCapMat.dispose();
    this.sideRockMat.dispose();
    this.botRockMat.dispose();
    this.bgRockMat.dispose();
    this.bgArchMat.dispose();
    this.reefCoralMat.dispose();
    this.abyssSpongeMat.dispose();
    this.kelpMat.dispose();
    this.canyonTerraceMat.dispose();
    this.bracketCoralGeom.dispose();
    this.schoolFishGeom.dispose();
    this.fishSchoolMat.dispose();
    this.godRayMat.dispose();
    (this.godRayGroup.children[0] as THREE.Mesh | undefined)?.geometry.dispose();
    this.moteFieldMat.dispose();
    this.moteField.geometry.dispose();
    this.plateCoralGeom.dispose();
    this.clusterCoralGeom.dispose();
    this.tubeSpongeGeom.dispose();
    this.kelpGeom.dispose();
    this.rockColumnGeom.dispose();
    this.pebbleGeom.dispose();
    this.reefDecalMat.dispose();
    this.skyDecalMat.dispose();
    this.sushiDecalMat.dispose();
    this.decalAtlas.texture.dispose();
    this.atlasTex.dispose();
    this.postQuad.geometry.dispose();
    this.postBrightMat.dispose();
    this.postBlurMat.dispose();
    this.postCompositeMat.dispose();
    this.sceneRT.dispose();
    for (const rt of this.bloomRTs) rt.dispose();
    this.rockTex.dispose();
    this.sandTex.dispose();
    this.woodTex.dispose();
    this.threeRenderer?.dispose();
  }
}
