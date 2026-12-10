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
import type { AtlasFrameRect, SpriteAtlasData } from "../assets/packLoader.js";
import type {
  DiveCreature,
  RenderSettings,
  ServiceCustomer,
  SimEvent,
  SimState,
  SushiServiceState,
} from "../contracts/index.js";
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
  createCoralClusterGeometry,
  createHeadlampConeMaterial,
  createKelpFrondGeometry,
  createKelpMaterial,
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

const CAMERA_FOV_DEG = 40;
const DIVE_CAMERA_Z = 28.5;
const SURFACE_CAMERA_Z = 22.8;
const SUSHI_CAMERA_Z = 18.6;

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
};

const WOLF_ANCHOR_XS: readonly number[] = [3.5, 23.5];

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
  top: makeLinearRgb(0.84, 0.81, 0.67),      // pale sunlit sandy limestone shelf cap
  bevelTop: makeLinearRgb(0.62, 0.70, 0.61), // sunlit sandy-teal beveled lip
  side: makeLinearRgb(0.15, 0.36, 0.43),     // weathered deep-teal vertical rock face
  innerSide: makeLinearRgb(0.20, 0.45, 0.52), // slightly brighter inner canyon wall showing perspective
  bot: makeLinearRgb(0.05, 0.14, 0.20),      // dark shadowed overhang underside
};

const BAND_MEDIUM: TerrainColorBand = {
  top: makeLinearRgb(0.46, 0.64, 0.66),      // muted pale cool silt-limestone cap
  bevelTop: makeLinearRgb(0.30, 0.49, 0.54), // beveled slate-teal shoulder
  side: makeLinearRgb(0.10, 0.25, 0.32),     // moody deep petrol-teal vertical rock
  innerSide: makeLinearRgb(0.14, 0.33, 0.40),
  bot: makeLinearRgb(0.03, 0.09, 0.14),      // deep brooding overhang shadow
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
  private readonly rockArchGeom: THREE.BufferGeometry;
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
  private readonly sushiPassRunner: THREE.Mesh;
  private readonly sushiLeftHood: THREE.Group;
  private readonly sushiRightHood: THREE.Group;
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

  // Scratch vectors/colors (zero per-frame heap allocation)
  private readonly projScratch = new THREE.Vector3();
  private readonly tmpFogCol = new THREE.Color();
  private readonly tmpTopCol = new THREE.Color();
  private readonly tmpBotCol = new THREE.Color();
  private readonly tmpHemiSky = new THREE.Color();
  private readonly tmpHemiGnd = new THREE.Color();
  private readonly tmpSunCol = new THREE.Color();
  private readonly tmpCausticCol = new THREE.Color();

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

    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 16 / 9, 0.5, 160);
    this.camera.position.set(0, 1.4, SURFACE_CAMERA_Z);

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
    this.rockArchGeom = createRockArchGeometry();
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
    this.primMat = createPrimBatchMaterial();
    this.primBack = new PrimBatch3D(1800, this.sharedQuadIndex, this.primMat, 10);
    this.spriteMain = new SpriteBatch3D(1200, this.sharedQuadIndex, this.spriteMat, 20);
    this.primFore = new PrimBatch3D(2400, this.sharedQuadIndex, this.primMat, 30);
    this.spriteFront = new SpriteBatch3D(256, this.sharedQuadIndex, this.spriteMat, 40);
    this.dynamicOverlay.add(this.primBack.mesh, this.spriteMain.mesh, this.primFore.mesh, this.spriteFront.mesh);

    // ---- Build Ocean / Surface / Dive Scene ----
    this.oceanScene = new THREE.Scene();
    this.oceanFog = new THREE.FogExp2(COL_SHALLOW_MID.getHex(), 0.0165);
    this.oceanScene.fog = this.oceanFog;
    this.oceanScene.background = COL_SHALLOW_MID.clone();

    this.oceanBackdropMat = createOceanBackdropMaterial();
    this.oceanBackdrop = new THREE.Mesh(new THREE.PlaneGeometry(240, 130, 1, 1), this.oceanBackdropMat);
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
    this.oceanScene.add(this.dynamicOverlay);

    // ---- Build Open-Air Moonlit Night Sushi Bar Scene ----
    this.sushiScene = new THREE.Scene();
    this.sushiScene.background = COL_SUSHI_BG.clone();
    this.sushiScene.fog = new THREE.FogExp2(0x0c1b2e, 0.0085);

    this.nightBayBackdropMat = createNightBayBackdropMaterial();
    this.nightBayBackdrop = new THREE.Mesh(new THREE.PlaneGeometry(140, 48), this.nightBayBackdropMat);
    this.nightBayBackdrop.position.set(0, 5.2, -46);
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
    this.sushiRightHood = builtSushi.rightHood;
    this.sushiDisplayCase = builtSushi.displayCase;
    this.sushiTrashHamper = builtSushi.trashHamper;
    this.sushiNeonAquaMat = builtSushi.neonAquaMat;
    this.sushiNeonCoralMat = builtSushi.neonCoralMat;
    this.sushiNeonLight = builtSushi.neonLight;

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
    } else {
      this.threeRenderer = null;
    }

    this.canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
    this.canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);
    this.resize();
  }

  private readonly handleContextLost = (ev: Event): void => {
    ev.preventDefault();
  };

  private readonly handleContextRestored = (): void => {
    this.atlasTex.needsUpdate = true;
    this.rockTex.needsUpdate = true;
    this.sandTex.needsUpdate = true;
    this.woodTex.needsUpdate = true;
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
      sprites: this.spriteMain.getCount() + this.spriteFront.getCount(),
      prims: this.primBack.getCount() + this.primFore.getCount(),
    };
  }

  getDiverNormalizedScreenX(): number {
    return this.diverScreenX;
  }

  getDiverNormalizedScreenY(): number {
    return this.diverScreenY;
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
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(320, rect.width || this.canvas.width || 1280);
    const cssH = Math.max(200, rect.height || this.canvas.height || 720);
    const dpr = Math.min((typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1, 2);
    const w = Math.max(320, Math.round(cssW * dpr));
    const h = Math.max(200, Math.round(cssH * dpr));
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
    if (Math.abs(this.camera.aspect - aspect) > 0.0005) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
  }

  ingestEvents(state: SimState, events: readonly SimEvent[], reducedMotion: boolean): void {
    this.vfx.ingestEvents(state, events, reducedMotion);
  }

  resetVfx(): void {
    this.vfx.reset();
  }

  // -------------------------------------------------------------------------
  // 3D Surface Horizon Cliffs, Dive Trawler Boat & Framing Lagoon Ledges
  // -------------------------------------------------------------------------

  private buildHorizonCliffs(): THREE.Group {
    const group = new THREE.Group();
    const specs: ReadonlyArray<readonly [number, number, number, number, number, number, number]> = [
      // [x, z, radiusTop, radiusBot, height, rockHex, capHex]
      [-34, -29, 3.8, 8.8, 9.2, 0x507d89, 0x457962],
      [-23.5, -25, 2.3, 5.6, 5.6, 0x4a7783, 0x4a7f66],
      [-28.5, -27, 2.8, 6.4, 7.2, 0x44717d, 0x41745c],
      [-15.6, -34, 1.8, 5.0, 4.4, 0x6c99a7, 0x5c8c7b],
      [-46, -40, 7.2, 14.8, 11.6, 0x82abb8, 0x6f998e],
      [14.8, -38, 2.6, 7.0, 4.8, 0x739fae, 0x619180],
      [23.2, -27, 2.7, 6.2, 6.8, 0x497683, 0x487d64],
      [29.8, -29, 3.5, 7.6, 8.6, 0x52808c, 0x4a7f66],
      [37.2, -32, 4.8, 10.6, 10.4, 0x5f8c98, 0x54856f],
      [49, -41, 8.0, 15.2, 12.2, 0x84adb9, 0x729b90],
    ];
    for (let i = 0; i < specs.length; i++) {
      const [x, z, rt, rb, h, rockHex, capHex] = specs[i]!;
      const bodyG = new THREE.CylinderGeometry(rt, rb, h, 10, 3);
      const pos = bodyG.getAttribute("position");
      for (let v = 0; v < pos.count; v++) {
        const vx = pos.getX(v);
        const vy = pos.getY(v);
        const vz = pos.getZ(v);
        const ang = Math.atan2(vz, vx);
        const ridge = 1 + Math.sin(ang * 3 + i * 1.7) * 0.20 + Math.cos(vy * 0.65 + ang * 2) * 0.10;
        const slopeTilt = vy > 0 ? Math.sin(i * 2.1) * rt * 0.22 : 0;
        pos.setXYZ(v, vx * ridge + slopeTilt, vy, vz * ridge * 0.54);
      }
      const flatBody = bodyG.toNonIndexed();
      bodyG.dispose();
      flatBody.computeVertexNormals();
      const rockMat = new THREE.MeshLambertMaterial({ color: rockHex, fog: false });
      const body = new THREE.Mesh(flatBody, rockMat);
      body.position.set(x, h * 0.42 - 0.55, z);
      group.add(body);

      const capG = new THREE.SphereGeometry(rt * 1.18, 9, 5, 0, Math.PI * 2, 0, Math.PI * 0.56);
      capG.scale(1.12, 0.36, 0.58);
      const flatCap = capG.toNonIndexed();
      capG.dispose();
      flatCap.computeVertexNormals();
      const capMat = new THREE.MeshLambertMaterial({ color: capHex, fog: false });
      const cap = new THREE.Mesh(flatCap, capMat);
      cap.position.set(x + Math.sin(i * 2.1) * rt * 0.22, h * 0.88 - 0.60, z);
      group.add(cap);
    }
    return group;
  }

  private buildDiveBoat(): { readonly group: THREE.Group; readonly pennant: THREE.Mesh } {
    const group = new THREE.Group();

    const hullCream = new THREE.MeshLambertMaterial({ color: 0xf0ece0, fog: false });
    const hullKeel = new THREE.MeshLambertMaterial({ color: 0xa63a31, fog: false });
    const hullStripe = new THREE.MeshLambertMaterial({ color: 0x1a637c, fog: false });
    const navyTrim = new THREE.MeshLambertMaterial({ color: 0x153547, fog: false });
    const teakMat = new THREE.MeshLambertMaterial({ color: 0xab7d52, map: this.woodTex, fog: false });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x16384d,
      emissive: 0x0b2230,
      roughness: 0.16,
      metalness: 0.55,
      fog: false,
    });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0xcbd5df, roughness: 0.34, metalness: 0.72, fog: false });
    const canopyRed = new THREE.MeshLambertMaterial({ color: 0xc9483b, fog: false });
    const canopyCream = new THREE.MeshLambertMaterial({ color: 0xf5f1e6, fog: false });
    const buoyOrange = new THREE.MeshLambertMaterial({ color: 0xe95a2c, fog: false });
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
      const mat = i % 2 === 0 ? canopyRed : canopyCream;
      const panel = new THREE.Mesh(new THREE.BoxGeometry(stripeW + 0.01, 0.14, 2.68), mat);
      panel.position.set(sx, 3.16, 0);
      panel.rotation.z = 0.04;
      group.add(panel);
      const valance = new THREE.Mesh(new THREE.BoxGeometry(stripeW + 0.01, 0.28, 0.08), mat);
      valance.position.set(sx, 2.98, 1.34);
      group.add(valance);
    }
    for (const px of [-4.85, -2.75]) {
      for (const pz of [-1.20, 1.20]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 1.92, 6), steelMat);
        post.position.set(px, 2.18, pz);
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

    // Distant underwater karst sinkhole arch glimmering faintly beneath the boat
    const archMat = new THREE.MeshLambertMaterial({ color: 0x164959 });
    const arch = new THREE.Mesh(this.rockArchGeom, archMat);
    arch.userData["sharedGeom"] = true;
    arch.scale.set(28, 17, 16);
    arch.position.set(0, -11.5, -18.5);
    group.add(arch);

    const dummy = new THREE.Object3D();
    const cTmp = new THREE.Color();
    const platePts: ReadonlyArray<readonly [number, number, number, number, number]> = [
      [-9.6, -4.4, -0.4, 1.05, 0],
      [-11.8, -4.4, -2.4, 1.28, 2],
      [-14.2, -4.4, -1.2, 0.96, 4],
      [-13.4, -3.1, -7.2, 1.35, 1],
      [9.5, -4.5, -0.5, 1.12, 4],
      [11.9, -4.5, -2.2, 1.26, 0],
      [14.4, -4.5, -1.0, 0.98, 3],
      [13.6, -3.2, -7.0, 1.32, 2],
    ];
    const plates = new THREE.InstancedMesh(this.plateCoralGeom, this.reefCoralMat, platePts.length);
    plates.userData["sharedGeom"] = true;
    plates.userData["sharedMat"] = true;
    for (let i = 0; i < platePts.length; i++) {
      const [px, py, pz, s, ci] = platePts[i]!;
      dummy.position.set(px, py, pz);
      dummy.rotation.set(0, i * 1.1, 0);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      plates.setMatrixAt(i, dummy.matrix);
      plates.setColorAt(i, cTmp.setHex(PLATE_CORAL_HEX[ci % PLATE_CORAL_HEX.length]!));
    }
    plates.instanceMatrix.needsUpdate = true;
    if (plates.instanceColor) plates.instanceColor.needsUpdate = true;
    group.add(plates);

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

    const plateTransforms: Array<{ x: number; y: number; z: number; rx: number; ry: number; rz: number; s: number; hex: number }> = [];
    const clusterTransforms: Array<{ x: number; y: number; z: number; ry: number; rz: number; s: number; hex: number }> = [];
    const kelpTransforms: Array<{ x: number; y: number; z: number; ry: number; w: number; h: number; hex: number }> = [];
    const pebbleTransforms: Array<{ x: number; y: number; z: number; ry: number; sx: number; sy: number; sz: number; hex: number }> = [];
    const spongeTransforms: Array<{ x: number; y: number; z: number; ry: number; s: number; hex: number }> = [];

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
        const slots = Math.max(1, Math.floor(runW / 2.35));
        for (let s = 0; s < slots; s++) {
          const frac = (s + 0.25 + hashDet(ob.id, s, 41) * 0.5) / slots;
          const fx = rx0 + 0.35 + frac * Math.max(0.2, runW - 0.7);
          const roll = hashDet(ob.id, s, 67 + layoutSeed);
          const fz = -0.35 - hashDet(ob.id, s, 73) * (prismDepth * 0.62);

          if (isDeep) {
            if (roll < 0.46) {
              spongeTransforms.push({
                x: fx,
                y: capSurfaceY - 0.04,
                z: fz * 0.55,
                ry: hashDet(ob.id, s, 81) * Math.PI * 2,
                s: 0.72 + hashDet(ob.id, s, 83) * 0.62,
                hex: ABYSS_SPONGE_HEX[Math.floor(hashDet(ob.id, s, 89) * ABYSS_SPONGE_HEX.length)]!,
              });
            } else if (roll < 0.72) {
              pebbleTransforms.push({
                x: fx,
                y: capSurfaceY,
                z: fz,
                ry: roll * 6.28,
                sx: 0.55 + roll * 0.45,
                sy: 0.38 + roll * 0.25,
                sz: 0.52 + roll * 0.4,
                hex: 0x263848,
              });
            }
          } else {
            // Tiered 3D mushroom plate corals on shelf ledges (teal / crimson / ochre)
            if (roll < 0.46) {
              plateTransforms.push({
                x: fx,
                y: capSurfaceY - 0.04,
                z: fz,
                rx: (hashDet(ob.id, s, 91) - 0.5) * 0.14,
                ry: hashDet(ob.id, s, 97) * Math.PI * 2,
                rz: (hashDet(ob.id, s, 101) - 0.5) * 0.14,
                s: (isMed ? 0.92 : 0.80) + hashDet(ob.id, s, 103) * 0.58,
                hex: PLATE_CORAL_HEX[Math.floor(hashDet(ob.id, s, 107) * PLATE_CORAL_HEX.length)]!,
              });
            } else if (roll < 0.76) {
              clusterTransforms.push({
                x: fx,
                y: capSurfaceY - 0.05,
                z: fz,
                ry: hashDet(ob.id, s, 109) * Math.PI * 2,
                rz: (hashDet(ob.id, s, 113) - 0.5) * 0.2,
                s: 0.74 + hashDet(ob.id, s, 127) * 0.56,
                hex: CLUSTER_CORAL_HEX[Math.floor(hashDet(ob.id, s, 131) * CLUSTER_CORAL_HEX.length)]!,
              });
            } else {
              pebbleTransforms.push({
                x: fx,
                y: capSurfaceY,
                z: fz,
                ry: roll * 6.28,
                sx: 0.52 + hashDet(ob.id, s, 137) * 0.52,
                sy: 0.34 + hashDet(ob.id, s, 139) * 0.24,
                sz: 0.48 + hashDet(ob.id, s, 149) * 0.42,
                hex: isMed ? 0x456e75 : 0x9b9f88,
              });
            }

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
        const hex = PLATE_CORAL_HEX[Math.floor(hashDet(ob.id, 211, layoutSeed) * PLATE_CORAL_HEX.length)]!;
        if (openRight) {
          plateTransforms.push({ x: ob.x + ob.width + 0.22, y: mountY, z: mountZ, rx: 0.08, ry: 0.2, rz: -0.22, s: scale, hex });
        }
        if (openLeft) {
          plateTransforms.push({ x: ob.x - 0.22, y: mountY, z: mountZ, rx: 0.08, ry: Math.PI - 0.2, rz: 0.22, s: scale, hex });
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

    const colItems: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; ry: number; hex: number }> = [];
    for (let d = 10; d < maxDepth - 6; d += 11) {
      const bandT = smoothstep(42, 72, d);
      const deepT = smoothstep(115, 146, d);
      const midHex = deepT > 0.55 ? 0x0f1f2f : bandT > 0.55 ? 0x164252 : 0x1c5364;
      const farHex = deepT > 0.55 ? 0x0b1826 : bandT > 0.55 ? 0x133949 : 0x184b5c;

      // Mid-ground stepped organic karst canyon flanks (kept wide so central sinkhole breathes in fog)
      for (const side of [-1, 1] as const) {
        const j = hashDet(d, side + 5, layoutSeed);
        const xOff = (14.5 + j * 9.5) * side + Math.sin(d * 0.052) * 3.4;
        const zOff = -10.8 - hashDet(d, side + 11, layoutSeed) * 6.5;
        const rad = 3.8 + hashDet(d, side + 17, layoutSeed) * 3.6;
        const h = 18 + hashDet(d, side + 23, layoutSeed) * 16;
        colItems.push({ x: xOff, y: -d, z: zOff, sx: rad, sy: h, sz: rad * 0.78, ry: j * Math.PI, hex: midHex });

        // Outer receding karst terrace shoulder closing deep cave-pocket sightlines softly
        const j2 = hashDet(d, side + 71, layoutSeed);
        colItems.push({
          x: side * (24.0 + j2 * 8.0),
          y: -d + (j2 - 0.5) * 5,
          z: -15.5 - hashDet(d, side + 79, layoutSeed) * 9.0,
          sx: 6.4 + j2 * 4.2,
          sy: 24 + j * 14,
          sz: 5.2,
          ry: j2 * Math.PI * 1.4,
          hex: farHex,
        });
      }

      // Distant atmospheric karst sea-stack pillar drifting through the deep background chasm (z = -21..-31)
      if (d % 22 === 10) {
        const r1 = hashDet(d, 31, layoutSeed);
        const r2 = hashDet(d, 43, layoutSeed);
        const side = r1 > 0.5 ? 1 : -1;
        const px = side * (6.2 + Math.abs(r1 - 0.5) * 16.0);
        const pz = -21.5 - r2 * 9.8;
        const rad = 2.6 + hashDet(d, 59, layoutSeed) * 2.8;
        const h = 28 + hashDet(d, 61, layoutSeed) * 22;
        colItems.push({ x: px, y: -d - (r1 - 0.5) * 5, z: pz, sx: rad, sy: h, sz: rad * 0.85, ry: r2 * Math.PI, hex: farHex });
      }
    }

    if (colItems.length > 0) {
      const colMesh = new THREE.InstancedMesh(this.rockColumnGeom, this.bgRockMat, colItems.length);
      colMesh.userData["sharedGeom"] = true;
      colMesh.userData["sharedMat"] = true;
      for (let i = 0; i < colItems.length; i++) {
        const it = colItems[i]!;
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(0, it.ry, (hashDet(i, 7, layoutSeed) - 0.5) * 0.09);
        dummy.scale.set(it.sx, it.sy, it.sz);
        dummy.updateMatrix();
        colMesh.setMatrixAt(i, dummy.matrix);
        colMesh.setColorAt(i, colTmp.setHex(it.hex));
      }
      colMesh.instanceMatrix.needsUpdate = true;
      if (colMesh.instanceColor) colMesh.instanceColor.needsUpdate = true;
      this.diveTerrainGroup.add(colMesh);
    }

    // Distant sculpted natural 3D rock arches spanning across the sinkhole chasm (z = -14..-25)
    const archDepths = [18, 36, 56, 75, 96, 118, 140, 166, 194, 222, 246];
    const archMesh = new THREE.InstancedMesh(this.rockArchGeom, this.bgArchMat, archDepths.length);
    archMesh.userData["sharedGeom"] = true;
    archMesh.userData["sharedMat"] = true;
    for (let i = 0; i < archDepths.length; i++) {
      const d = archDepths[i]!;
      const r = hashDet(i, 101, layoutSeed);
      const span = 26 + r * 14;
      const archH = 14 + hashDet(i, 103, layoutSeed) * 8;
      const z = -14.5 - (i % 2) * 5.8 - r * 3.8;
      const shiftX = (r - 0.5) * 9.0;
      dummy.position.set(shiftX, -d - 2.5, z);
      dummy.rotation.set(0, (r - 0.5) * 0.28, (hashDet(i, 107, layoutSeed) - 0.5) * 0.14);
      dummy.scale.set(span, archH, 16);
      dummy.updateMatrix();
      archMesh.setMatrixAt(i, dummy.matrix);
      const hex = d >= 130 ? 0x0d1e2e : d >= 50 ? 0x164151 : 0x1d5464;
      archMesh.setColorAt(i, colTmp.setHex(hex));
    }
    archMesh.instanceMatrix.needsUpdate = true;
    if (archMesh.instanceColor) archMesh.instanceColor.needsUpdate = true;
    this.diveTerrainGroup.add(archMesh);

    // ---- Instanced 3D Reef Dressing (plate corals, coral clusters, pebbles, kelp, abyss sponges) ----
    if (plateTransforms.length > 0) {
      const m = new THREE.InstancedMesh(this.plateCoralGeom, this.reefCoralMat, plateTransforms.length);
      m.userData["sharedGeom"] = true;
      m.userData["sharedMat"] = true;
      for (let i = 0; i < plateTransforms.length; i++) {
        const it = plateTransforms[i]!;
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(it.rx, it.ry, it.rz);
        dummy.scale.setScalar(it.s);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);
        m.setColorAt(i, colTmp.setHex(it.hex));
      }
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      this.diveTerrainGroup.add(m);
    }

    if (clusterTransforms.length > 0) {
      const m = new THREE.InstancedMesh(this.clusterCoralGeom, this.reefCoralMat, clusterTransforms.length);
      m.userData["sharedGeom"] = true;
      m.userData["sharedMat"] = true;
      for (let i = 0; i < clusterTransforms.length; i++) {
        const it = clusterTransforms[i]!;
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(0, it.ry, it.rz);
        dummy.scale.setScalar(it.s);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);
        m.setColorAt(i, colTmp.setHex(it.hex));
      }
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      this.diveTerrainGroup.add(m);
    }

    if (pebbleTransforms.length > 0) {
      const m = new THREE.InstancedMesh(this.pebbleGeom, this.reefCoralMat, pebbleTransforms.length);
      m.userData["sharedGeom"] = true;
      m.userData["sharedMat"] = true;
      for (let i = 0; i < pebbleTransforms.length; i++) {
        const it = pebbleTransforms[i]!;
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(0, it.ry, 0);
        dummy.scale.set(it.sx, it.sy, it.sz);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);
        m.setColorAt(i, colTmp.setHex(it.hex));
      }
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      this.diveTerrainGroup.add(m);
    }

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

    if (spongeTransforms.length > 0) {
      const m = new THREE.InstancedMesh(this.tubeSpongeGeom, this.abyssSpongeMat, spongeTransforms.length);
      m.userData["sharedGeom"] = true;
      m.userData["sharedMat"] = true;
      for (let i = 0; i < spongeTransforms.length; i++) {
        const it = spongeTransforms[i]!;
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(0, it.ry, 0);
        dummy.scale.setScalar(it.s);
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
    readonly rightHood: THREE.Group;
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
    const ridgeMat = new THREE.MeshBasicMaterial({ color: 0x091627 });
    const ridges: ReadonlyArray<readonly [number, number, number, number]> = [
      [-24, -36, 18, 4.2],
      [-11, -39, 13, 2.5],
      [15, -37, 15, 3.6],
      [27, -34, 19, 5.1],
    ];
    for (const [rx, rz, rw, rh] of ridges) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(rw * 0.58, rh, 6), ridgeMat);
      cone.scale.set(1.4, 1, 0.28);
      cone.position.set(rx, rh * 0.36 - 0.55, rz);
      scene.add(cone);
    }
    const harborMat = new THREE.MeshBasicMaterial({ color: 0xffcf77 });
    for (const hx of [-21.5, -19.8, -17.9, -15.4, 12.6, 14.9, 16.4, 19.2, 22.1]) {
      const dot = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, 0.14), harborMat);
      dot.position.set(hx, -0.18 + hashDet(Math.round(hx * 10), 3) * 0.35, -33.5);
      scene.add(dot);
    }

    const darkCedar = new THREE.MeshLambertMaterial({ color: 0x2f1b10 });
    const warmCedar = new THREE.MeshLambertMaterial({ color: 0x56321b, map: this.woodTex });
    const hinokiTop = new THREE.MeshStandardMaterial({ color: 0xe3b87a, map: this.woodTex, roughness: 0.42, metalness: 0.04 });
    const slatDark = new THREE.MeshLambertMaterial({ color: 0x3b2112 });
    const slatWarm = new THREE.MeshLambertMaterial({ color: 0x6c3e22 });
    const floorTex = this.woodTex.clone();
    floorTex.repeat.set(6, 4.2);
    floorTex.needsUpdate = true;
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x5c361e, map: floorTex, roughness: 0.56, metalness: 0.06 });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xe2b14c, roughness: 0.24, metalness: 0.84 });
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x22262d, roughness: 0.55, metalness: 0.65 });
    const stainlessMat = new THREE.MeshStandardMaterial({ color: 0xc2ccd6, roughness: 0.30, metalness: 0.74 });
    const norenMat = new THREE.MeshLambertMaterial({ color: 0x172d4a, side: THREE.DoubleSide });

    // Planked warm veranda deck floor extending cleanly to the bottom edge of the camera frustum
    const floor = new THREE.Mesh(new THREE.BoxGeometry(36, 0.36, 17.5), floorMat);
    floor.position.set(0, -3.55, 4.75);
    scene.add(floor);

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

    // 3D glowing neon OPEN sign positioned clearly between Chef Kuro's hood and the dining bay
    const neonGroup = new THREE.Group();
    neonGroup.position.set(-4.95, 2.52, -2.18);
    neonGroup.scale.setScalar(0.84);
    const neonBack = new THREE.Mesh(
      new THREE.BoxGeometry(2.54, 0.92, 0.10),
      new THREE.MeshBasicMaterial({ color: 0x091020, transparent: true, opacity: 0.82 }),
    );
    neonGroup.add(neonBack);
    const neonAquaMat = new THREE.MeshBasicMaterial({ color: 0x5ff4ff });
    const neonCoralMat = new THREE.MeshBasicMaterial({ color: 0xff8c66 });
    const addTube = (x0: number, y0: number, x1: number, y1: number, r: number, mat: THREE.Material) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      const m = new THREE.Mesh(new THREE.BoxGeometry(len + r, r, r), mat);
      m.position.set((x0 + x1) * 0.5, (y0 + y1) * 0.5, 0.07);
      m.rotation.z = Math.atan2(dy, dx);
      neonGroup.add(m);
    };
    const hw = 1.18;
    const hh = 0.39;
    addTube(-hw, hh, hw, hh, 0.06, neonAquaMat);
    addTube(-hw, -hh, hw, -hh, 0.06, neonAquaMat);
    addTube(-hw, -hh, -hw, hh, 0.06, neonAquaMat);
    addTube(hw, -hh, hw, hh, 0.06, neonAquaMat);
    const lt = 0.22;
    const lb = -0.22;
    // O
    addTube(-0.96, lt, -0.64, lt, 0.065, neonCoralMat);
    addTube(-0.96, lb, -0.64, lb, 0.065, neonCoralMat);
    addTube(-0.96, lb, -0.96, lt, 0.065, neonCoralMat);
    addTube(-0.64, lb, -0.64, lt, 0.065, neonCoralMat);
    // P
    addTube(-0.42, lb, -0.42, lt, 0.065, neonCoralMat);
    addTube(-0.42, lt, -0.12, lt, 0.065, neonCoralMat);
    addTube(-0.12, 0.0, -0.12, lt, 0.065, neonCoralMat);
    addTube(-0.42, 0.0, -0.12, 0.0, 0.065, neonCoralMat);
    // E
    addTube(0.12, lb, 0.12, lt, 0.065, neonCoralMat);
    addTube(0.12, lt, 0.42, lt, 0.065, neonCoralMat);
    addTube(0.12, 0.0, 0.36, 0.0, 0.065, neonCoralMat);
    addTube(0.12, lb, 0.42, lb, 0.065, neonCoralMat);
    // N
    addTube(0.64, lb, 0.64, lt, 0.065, neonCoralMat);
    addTube(0.64, lt, 0.96, lb, 0.065, neonCoralMat);
    addTube(0.96, lb, 0.96, lt, 0.065, neonCoralMat);
    for (const wx of [-0.85, 0.85]) {
      const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1.95, 4), ironMat);
      wire.position.set(wx, 1.38, 0);
      neonGroup.add(wire);
    }
    scene.add(neonGroup);
    const neonLight = new THREE.PointLight(0xff7755, 4.5, 7.5, 1.6);
    neonLight.position.set(-4.35, 2.28, -1.2);
    scene.add(neonLight);

    // Twin 3D brushed-stainless exhaust hoods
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
    const rightHood = buildHood(2.0, 3.15, 1.08);
    rightHood.position.set(9.65, 3.02, -1.15);
    scene.add(rightHood);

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
    for (const [dx, nw, nh, hex] of NETA_CUTS) {
      const cut = new THREE.Mesh(
        new THREE.BoxGeometry(nw, nh, 0.42),
        new THREE.MeshStandardMaterial({ color: hex, emissive: hex, emissiveIntensity: 0.22, roughness: 0.28 }),
      );
      cut.position.set(dx, 0.32 + nh * 0.5, 0.04);
      displayCase.add(cut);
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
        color: 0xdff6ff,
        transparent: true,
        opacity: 0.24,
        roughness: 0.08,
        metalness: 0.22,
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
    const cushionMat = new THREE.MeshLambertMaterial({ color: 0xf7cf2e });
    const cushionRimMat = new THREE.MeshLambertMaterial({ color: 0xc27b11 });
    for (let i = 0; i < 14; i++) {
      const stool = new THREE.Group();
      const seatBase = new THREE.Mesh(new THREE.CylinderGeometry(0.66, 0.60, 0.16, 12), cushionRimMat);
      seatBase.position.set(0, -0.54, 0);
      stool.add(seatBase);
      const cushion = new THREE.Mesh(new THREE.CylinderGeometry(0.64, 0.66, 0.24, 12), cushionMat);
      cushion.position.set(0, -0.36, 0);
      stool.add(cushion);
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
      rightHood,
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
    t: number,
    reducedMotion: boolean,
  ): void {
    const passX = sushi ? sushi.kitchenPassX : -8.1;
    const wasabiX = sushi ? sushi.wasabiStationX : -10.5;
    const drinkX = sushi ? sushi.drinkStationX : -5.6;
    const trashX = sushi ? sushi.trashBinX : 10.4;
    const animScale = reducedMotion ? 0.35 : 1.0;
    const rightHoodX = Math.max(9.5, trashX - 0.6);
    const displayX = Math.max(9.2, trashX - 0.9);

    this.sushiPassRunner.position.x = passX;
    this.sushiLeftHood.position.x = passX;
    this.sushiRightHood.position.x = rightHoodX;
    this.sushiDisplayCase.position.x = displayX;
    this.sushiTrashHamper.position.x = trashX + 0.35;

    // Gentle ocean-breeze lantern sway & warm flicker
    for (let i = 0; i < this.sushiLanterns.length; i++) {
      this.sushiLanterns[i]!.rotation.z = Math.sin(t * 1.45 * animScale + i * 1.15) * (reducedMotion ? 0.01 : 0.045);
    }
    for (let i = 0; i < this.sushiLanternLights.length; i++) {
      this.sushiLanternLights[i]!.intensity = 15.5 + Math.sin(t * 4.2 + i * 2.1) * 1.1;
    }

    const isOpen = sushi ? sushi.isOpen : true;
    const flicker = isOpen ? 0.93 + 0.07 * Math.sin(t * 7.3) * Math.sin(t * 17.1 + 0.8) : 0.42;
    this.sushiNeonAquaMat.color.setRGB(0.32 * flicker, 0.96 * flicker, 1.0 * flicker);
    this.sushiNeonCoralMat.color.setRGB(1.0 * flicker, 0.54 * flicker, 0.38 * flicker);
    this.sushiNeonLight.intensity = 4.6 * flicker;

    // Sync 3D yellow bar stools to sim seat X positions behind the counter
    const seatCount = sushi ? Math.min(this.sushiStools.length, sushi.seats.length) : 6;
    for (let i = 0; i < this.sushiStools.length; i++) {
      const stool = this.sushiStools[i]!;
      if (i < seatCount) {
        stool.visible = true;
        const sx = sushi ? sushi.seats[i]!.x : -2.6 + i * 1.95;
        stool.position.set(sx, 0, -1.72);
      } else {
        stool.visible = false;
      }
    }

    // Soft additive warm glow pools around hanging lanterns & Chef Kuro pass
    for (let i = 0; i < this.sushiLanterns.length; i++) {
      const lx = this.sushiLanterns[i]!.position.x;
      this.primBack.pushQuad(lx, 3.02, -1.1, 2.8, 2.8, 0, 1.0, 0.68, 0.24, 0.16, PARTICLE_ORB);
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

    if (sushi) {
      for (let i = 0; i < sushi.customers.length; i++) {
        const c = sushi.customers[i]!;
        const pc = prevSushi ? this.findPrevCustomer(prevSushi.customers, c.id) : null;
        const cx = pc ? lerp(pc.x, c.x, alpha) : c.x;
        const walking = c.state === "entering" || c.state === "leaving_happy" || c.state === "leaving_angry";
        const eating = c.state === "eating";
        const waitFrac = c.maxWaitSec > 0 ? clamp(1 - c.stateTimerSec / c.maxWaitSec, 0, 1) : 1;
        const impatient = (c.state === "waiting_drink" || c.state === "waiting_food") && waitFrac < 0.32;
        const spriteKey = c.archetypeId === "guest_b" ? "sushi_guest_b" : "sushi_guest_a";
        const rate = walking ? 8.5 : eating ? 6.0 : 2.1;
        const flip = c.state === "leaving_happy" || c.state === "leaving_angry";
        const bobY = walking
          ? Math.abs(Math.sin(t * 11 * animScale + c.id)) * 0.16
          : eating
            ? Math.sin(t * 8 * animScale + c.id) * 0.05
            : 0;
        const flash = impatient ? -(0.18 + 0.24 * (0.5 + 0.5 * Math.sin(t * 14))) : 0;
        this.spriteMain.push(
          cx,
          0.32 + bobY,
          -1.26,
          2.14,
          2.88,
          this.getFrame(spriteKey, Math.floor(t * rate * animScale + c.id)),
          flip,
          0,
          1,
          c.state === "leaving_angry" ? 0.72 : 1,
          c.state === "leaving_angry" ? 0.68 : 1,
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
    if (sushi) {
      for (let i = 0; i < sushi.customers.length; i++) {
        if (sushi.customers[i]!.state === "waiting_drink") {
          teaWanted = true;
          break;
        }
      }
    }
    const pouringNow = sushi !== null && sushi.activeQte?.kind === "pour_drink" && sushi.activeQte.pouring;
    if (teaWanted || pouringNow) {
      const pulse = 0.55 + 0.45 * Math.sin(t * 6.5 * animScale);
      this.primBack.pushQuad(drinkX, 0.35, 0.10, 2.6, 2.6, 0, 0.28, 0.94, 0.58, 0.22 + pulse * 0.18, PARTICLE_ORB);
    }

    this.spriteMain.push(wasabiX, 0.18, 0.22, 1.88, 1.70, this.getFrame("sushi_wasabi_station", grindingNow ? Math.floor(t * 14) % 2 : 0), false, 0, 1, 1, 1, 1, wasabiBlocked ? -0.3 : 0, 0);
    this.spriteMain.push(drinkX, 0.36, 0.22, 1.66, 2.04, this.getFrame("sushi_tea_dispenser", teaWanted || pouringNow ? 1 : 0), false, 0, 1, 1, 1, 1, 0, 0);
    this.spriteMain.push(drinkX + 1.44, 0.30, 0.22, 1.38, 1.68, this.getFrame("sushi_beer_tap", 0), false, 0, 0.95, 0.93, 0.90, 1, 0, 0);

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
      }

      const sx = prevSushi ? lerp(prevSushi.server.x, sushi.server.x, alpha) : sushi.server.x;
      const sy = -1.94;
      this.primBack.pushQuad(sx, -3.28, 1.30, 2.2, 0.5, 0, 0.02, 0.01, 0.005, 0.62, PARTICLE_ORB);
      const mode = sushi.server.moveMode;
      const sKey =
        mode === "sprint"
          ? "sushi_server_sprint"
          : mode === "walk" || mode === "exhausted"
            ? "sushi_server_walk"
            : "sushi_server_idle";
      const sW = mode === "sprint" ? 2.60 : 2.34;
      const sH = 3.12;
      const sRate = mode === "sprint" ? 13.5 : mode === "walk" ? 8.5 : mode === "exhausted" ? 4.2 : 3.2;
      const flip = sushi.server.facing === -1;
      const sFlash = mode === "exhausted" ? -(0.2 + 0.15 * Math.sin(t * 10)) : 0;
      this.spriteMain.push(sx, sy, 1.44, sW, sH, this.getFrame(sKey, Math.floor(t * sRate * animScale)), flip, 0, 1, 1, 1, 1, sFlash, 0);

      const handX = sx + sushi.server.facing * (mode === "sprint" ? 0.94 : 0.74);
      for (let i = 0; i < sushi.server.tray.length; i++) {
        const item = sushi.server.tray[i]!;
        const py = sy + 0.18 + i * 0.56;
        const desc = RECIPE_PLATE_MAP[item.recipeOrDrinkId] ?? DEFAULT_PLATE_DESC;
        this.spriteMain.push(handX, py, 1.56, desc.w, desc.h, this.getFrame(desc.key, desc.frame), false, 0, 1, 1, 1, 1, 0, 0);
      }

      // ---- Diegetic station gauges & floating guest order speech bubbles ----
      const wasabiRatio = sushi.wasabiCharges / Math.max(1, sushi.maxWasabiCharges);
      const wr = wasabiRatio <= 0 ? 0.98 : wasabiRatio <= 0.25 ? 0.98 : 0.28;
      const wg = wasabiRatio <= 0 ? 0.22 : wasabiRatio <= 0.25 ? 0.72 : 0.92;
      const wb = wasabiRatio <= 0 ? 0.26 : wasabiRatio <= 0.25 ? 0.20 : 0.42;
      this.primFore.pushBar(wasabiX, 1.24, 0.55, 1.85, 0.22, Math.max(wasabiRatio > 0 ? 0.05 : 0, wasabiRatio), wr, wg, wb);

      for (let i = 0; i < sushi.cookingSlots.length; i++) {
        const cs = sushi.cookingSlots[i]!;
        if (!cs.recipeId) continue;
        const frac = cs.durationSec > 0 ? Math.min(1, cs.progressSec / cs.durationSec) : 0;
        const stalled = sushi.wasabiCharges <= 0 && frac >= 0.99;
        this.primFore.pushBar(passX, 1.82 + i * 0.40, 0.55, 1.98, 0.22, frac, stalled ? 0.98 : 1.0, stalled ? 0.24 : 0.80, stalled ? 0.24 : 0.22);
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
          const by = 2.48 + Math.sin(t * 3.4 * animScale + c.id) * 0.06;
          this.primFore.pushQuad(cx, by - 0.05, 0.62, 1.62, 1.28, 0, 0.02, 0.01, 0.03, 0.36, PARTICLE_CAPSULE);
          this.primFore.pushQuad(cx, by, 0.64, 1.54, 1.22, 0, 0.99, 0.93, 0.78, 0.96, PARTICLE_CAPSULE);
          this.primFore.pushQuad(cx, by, 0.66, 1.38, 1.06, 0, 0.13, 0.085, 0.06, 0.95, PARTICLE_SOLID);
          this.primFore.pushQuad(cx, by - 0.62, 0.64, 0.24, 0.22, Math.PI * 0.25, 0.99, 0.93, 0.78, 0.96, PARTICLE_SOLID);
          const pr = waitFrac > 0.55 ? 0.22 : waitFrac > 0.28 ? 0.98 : 0.96;
          const pg = waitFrac > 0.55 ? 0.90 : waitFrac > 0.28 ? 0.76 : 0.24;
          const pb = waitFrac > 0.55 ? 0.50 : waitFrac > 0.28 ? 0.18 : 0.28;
          this.primFore.pushBar(cx, by + 0.78, 0.68, 1.42, 0.19, waitFrac, pr, pg, pb);
          if (c.state === "waiting_drink") {
            this.spriteFront.push(cx, by + 0.03, 0.76, 0.80, 0.88, this.getFrame("sushi_cup_tea", 0), false, 0, 1, 1, 1, 1, 0, 0);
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
          if (c.aiState !== "stunned" && c.aiState !== "bite_cooldown") {
            this.primFore.pushQuad(cx + c.facing * c.radius * 0.72, wy, 0.48, 0.36, c.radius * 1.42, 0, 0.66, 0.99, 1.0, 0.58, PARTICLE_CAPSULE);
          }
        }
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

    // Subtle headlamp helmet bezel lens sparkle in abyssal / night dives
    if (lampIntensity > 0.01) {
      const lx = diverX + Math.cos(diverAim) * 0.72;
      const ly = -(diverY + Math.sin(diverAim) * 0.72 - 0.18);
      this.primFore.pushQuad(lx, ly, 0.52, 0.95, 0.95, 0, 1.0, 0.94, 0.72, 0.56 * lampIntensity, PARTICLE_ORB);
      this.primFore.pushQuad(lx, ly, 0.54, 0.34, 0.34, 0, 1.0, 0.99, 0.92, 0.94 * lampIntensity, PARTICLE_ORB);
    }

    // Aim sightline & reticle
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

    const fogDensity = lerp(lerp(0.0155, 0.020, tMed), 0.0215, tDeep) + (isNightDive ? 0.0035 : 0);
    this.oceanFog.color.copy(this.tmpFogCol);
    this.oceanFog.density = fogDensity;
    if (this.oceanScene.background instanceof THREE.Color) {
      this.oceanScene.background.copy(this.tmpFogCol);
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
      uSkyZen.set("#2f7ab8");
      uSkyMid.set("#72b9da");
      uSkyHor.set("#d9edf2");
      uSunCol.set("#fff2cf");
      uSkyRef.set("#9fd4e5");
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

    // Real 3D SpotLight + feathered Fresnel volumetric headlamp cone below 130m (or night dive)
    const lampWY = -lampY;
    const lampDirWY = -lampDy;
    if (lampIntensity > 0.01) {
      this.headlampSpot.intensity = 14.5 * lampIntensity;
      this.headlampSpot.position.set(lampX, lampWY, 4.6);
      this.headlampTarget.position.set(lampX + lampDx * 18, lampWY + lampDirWY * 18, -2.8);
      this.headlampTarget.updateMatrixWorld();

      const coneLen = 20.5;
      this.headlampCone.visible = true;
      this.headlampCone.position.set(lampX + lampDx * (coneLen * 0.48), lampWY + lampDirWY * (coneLen * 0.48), -0.15);
      // Align ConeGeometry apex (+Y) back toward the diver headlamp origin
      const angZ = Math.atan2(lampDirWY, lampDx) + Math.PI * 0.5;
      this.headlampCone.rotation.set(0, 0, angZ);
      this.headlampConeMat.uniforms["uIntensity"]!.value = lampIntensity;
    } else {
      this.headlampSpot.intensity = 0;
      this.headlampCone.visible = false;
    }

    // Sprite batch atmospheric tinting
    (this.spriteMat.uniforms["uFogSrgb"]!.value as THREE.Color).copy(this.tmpFogCol);
    (this.spriteMat.uniforms["uRimColor"]!.value as THREE.Color).copy(COL_RIM_SHALLOW).lerp(COL_RIM_DEEP, tDeep);
    this.spriteMat.uniforms["uRimStrength"]!.value = 0.24;
    (this.spriteMat.uniforms["uLampPos"]!.value as THREE.Vector2).set(lampX, lampWY);
    (this.spriteMat.uniforms["uLampDir"]!.value as THREE.Vector3).set(lampDx, lampDirWY, lampIntensity);
    this.spriteMat.uniforms["uAmbientLift"]!.value = lerp(1.0, 0.72, tDeep) * (isNightDive ? 0.78 : 1.0);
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

    const targetCamZ = curr.phase === "dive" ? DIVE_CAMERA_Z : isSushiPhase ? SUSHI_CAMERA_Z : SURFACE_CAMERA_Z;
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    const aspect = this.widthPx / Math.max(1, this.heightPx);
    this.halfH = targetCamZ * tanHalfFov;
    this.halfW = this.halfH * aspect;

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

      const worldHalf = dive.worldWidthUnits * 0.5;
      const panBound = Math.max(4, worldHalf - Math.min(this.halfW * 0.72, worldHalf - 4));
      targetCamX = clamp(diverX + Math.cos(diverAim) * 0.9, -panBound, panBound);
      targetCamY = clamp(diverY + 0.45, -1.8, dive.worldMaxDepthMeters - this.halfH * 0.72);
      lookOffsetY = -0.22;

      if (dive.diver.warningLevel === "urgent" || dive.diver.pressureTier === "limit") danger = 0.90;
      else if (dive.diver.pressureTier === "danger") danger = 0.56;
      else if (dive.diver.warningLevel === "low" || dive.diver.pressureTier === "warning") danger = 0.28;

      if (dive.depthMeters >= 130 || dive.isNightDive) {
        lampDx = Math.cos(diverAim);
        lampDy = Math.sin(diverAim);
        lampX = diverX + lampDx * 0.78;
        lampY = diverY + lampDy * 0.78 - 0.14;
        lampIntensity = dive.isNightDive ? 0.88 : 0.80 + 0.20 * clamp((dive.depthMeters - 130) / 30, 0, 1);
      }
    }

    const snapCam =
      (curr.phase === "dive" && prev.phase !== "dive") ||
      (curr.phase !== "dive" && prev.phase === "dive") ||
      (isSushiPhase && !wasSushi) ||
      (!isSushiPhase && wasSushi) ||
      Math.hypot(targetCamX - this.camX, targetCamY - this.camY) > 14;
    const follow = snapCam ? 1 : Math.min(1, frameDt * 8.5);
    this.camX = lerp(this.camX, targetCamX, follow);
    this.camY = lerp(this.camY, targetCamY, follow);
    this.camZ = lerp(this.camZ, targetCamZ, follow);

    this.vfx.update(frameDt, curr, this.camX, this.camY, settings);
    let hitPulse = 0;
    if (curr.phase === "dive") {
      hitPulse = this.vfx.getDamagePulse();
      if (dive?.diver.action === "hitstun") hitPulse = Math.max(hitPulse, 0.92);
    }

    const drawCamX = this.camX + this.vfx.getShakeX();
    const drawCamY = this.camY + this.vfx.getShakeY();
    const camWorldY = -drawCamY;

    this.camera.position.set(drawCamX, camWorldY + (isSushiPhase ? 0.65 : curr.phase === "dive" ? 0.15 : 1.55), this.camZ);
    this.camera.lookAt(drawCamX, camWorldY + lookOffsetY, 0);
    this.camera.updateMatrixWorld();

    if (curr.phase === "dive") {
      this.projScratch.set(diverX, -diverY, 0.34).project(this.camera);
      this.diverScreenX = (this.projScratch.x + 1) * 0.5;
      this.diverScreenY = (1 - this.projScratch.y) * 0.5;
    }

    // Reset & populate shared dynamic sprite/primitive overlay batches
    this.primBack.reset();
    this.spriteMain.reset();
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
      this.spriteMat.uniforms["uRimStrength"]!.value = 0.28;
      (this.spriteMat.uniforms["uLampDir"]!.value as THREE.Vector3).set(1, 0, 0);
      this.spriteMat.uniforms["uAmbientLift"]!.value = 1.0;
      this.spriteMat.uniforms["uColorblind"]!.value = cbMode;
      this.primMat.uniforms["uColorblind"]!.value = cbMode;
      this.populateSushiSprites(prevSushi, sushi, alpha, t, settings.reducedMotion);
    } else {
      if (this.dynamicOverlay.parent !== this.oceanScene) {
        this.oceanScene.add(this.dynamicOverlay);
      }
      this.updateOceanAtmosphere(curr, drawCamX, drawCamY, animT, danger, hitPulse, lampX, lampY, lampDx, lampDy, lampIntensity, cbMode);
      this.populateOceanEntities(prev, curr, alpha, t, settings, obstacles, aimActive, drawCamX, drawCamY, diverX, diverY, diverAim, lampIntensity);
    }

    this.primBack.commit();
    this.spriteMain.commit();
    this.primFore.commit();
    this.spriteFront.commit();

    if (this.threeRenderer && this.gl && !this.gl.isContextLost()) {
      this.threeRenderer.render(isSushiPhase ? this.sushiScene : this.oceanScene, this.camera);
    }
  }

  dispose(): void {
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
    this.plateCoralGeom.dispose();
    this.clusterCoralGeom.dispose();
    this.tubeSpongeGeom.dispose();
    this.kelpGeom.dispose();
    this.rockColumnGeom.dispose();
    this.rockArchGeom.dispose();
    this.pebbleGeom.dispose();
    this.atlasTex.dispose();
    this.rockTex.dispose();
    this.sandTex.dispose();
    this.woodTex.dispose();
    this.threeRenderer?.dispose();
  }
}
