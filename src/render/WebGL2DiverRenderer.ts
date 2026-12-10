/**
 * 2.5D pixel-diorama batched WebGL2 renderer for Krunked the Diver.
 *
 * Strict boundaries:
 * - ZERO src/data/ imports (receives optional plain obstacle rects from caller).
 * - ZERO per-frame JS/GPU heap allocations (pre-allocated typed vertex buffers
 *   and fixed layer slice queues uploaded once per frame).
 * - Crisp NEAREST atlas sampling with directional rim contrast & abyssal headlamp
 *   illumination, layered sunlit surface / karst / boat reflection staging,
 *   seamless 2.5D beveled canyon rock terraces with swaying shader-space corals,
 *   kelp & bioluminescent abyssal tube sponges, silky volumetric headlamp cone,
 *   open-air seaside night izakaya veranda with neon OPEN sign, bottle shelves,
 *   yellow bar stools, right-side stainless exhaust hood & lit neta display case,
 *   and prev/curr snapshot interpolation honoring classicTickSnap.
 */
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
  PARTICLE_CONE,
  PARTICLE_CORAL,
  PARTICLE_GRAD_V,
  PARTICLE_KELP,
  PARTICLE_ORB,
  PARTICLE_RING,
  PARTICLE_ROCK,
  PARTICLE_SOLID,
  PARTICLE_SPONGE,
  ParticlesAndVfx,
} from "./ParticlesAndVfx.js";
import {
  BACKDROP_FRAG,
  BACKDROP_VERT,
  PRIM_FRAG,
  PRIM_VERT,
  SPRITE_FRAG,
  SPRITE_VERT,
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

const DEFAULT_SPECIES_DESC: SpeciesRenderDesc = { key: "fish_sunburst_tang", w: 1.5, h: 1.12 };

const SPECIES_RENDER_MAP: Readonly<Record<string, SpeciesRenderDesc>> = {
  // Shallows (0-50m)
  sunburst_tang: { key: "fish_sunburst_tang", w: 1.55, h: 1.16 },
  coral_clown: { key: "fish_coral_clown", w: 1.32, h: 1.05 },
  cobalt_sardine: { key: "fish_cobalt_sardine", w: 1.18, h: 0.74 },
  amber_snapper: { key: "fish_amber_snapper", w: 2.05, h: 1.4 },
  glass_jelly: { key: "fish_glass_jelly", w: 1.65, h: 2.12 },
  silver_reef_cod: { key: "fish_frost_cod", w: 2.35, h: 1.42 },
  reef_lionfish: { key: "fish_reef_lionfish", w: 2.15, h: 1.78 },
  skipjack_tuna: { key: "fish_kelp_tuna", w: 3.35, h: 1.68 },
  razor_barracuda: { key: "fish_razor_barracuda", w: 3.1, h: 1.12 },
  ember_moray: { key: "fish_ember_eel", w: 3.2, h: 1.12 },
  crimson_saw_shark: { key: "fish_crimson_shark", w: 5.7, h: 2.62 },
  // Medium Depth (50-130m)
  twilight_chromis: { key: "fish_cobalt_sardine", w: 1.36, h: 0.86, r: 0.68, g: 0.84, b: 1.0 },
  kelp_parrotfish: { key: "fish_sunburst_tang", w: 2.05, h: 1.52, r: 0.56, g: 1.0, b: 0.82 },
  lantern_gurnard: { key: "fish_amber_snapper", w: 2.35, h: 1.62, r: 1.0, g: 0.68, b: 0.62 },
  sea_nettle_jelly: { key: "fish_glass_jelly", w: 1.82, h: 2.32, r: 1.0, g: 0.74, b: 0.96 },
  great_barracuda: { key: "fish_razor_barracuda", w: 3.65, h: 1.32, r: 0.82, g: 0.96, b: 1.0 },
  jade_cave_moray: { key: "fish_ember_eel", w: 3.6, h: 1.24, r: 0.58, g: 0.98, b: 0.74 },
  bluefin_tuna: { key: "fish_kelp_tuna", w: 4.15, h: 2.08, r: 0.76, g: 0.92, b: 1.0 },
  thresher_shark: { key: "fish_crimson_shark", w: 6.2, h: 2.75, r: 0.64, g: 0.82, b: 1.0 },
  gilded_opah: { key: "fish_coral_clown", w: 2.85, h: 2.28, r: 1.0, g: 0.92, b: 0.54 },
  // Blue Hole Depths (130-260m)
  lantern_angler: { key: "fish_lantern_angler", w: 3.1, h: 2.38, r: 0.96, g: 0.88, b: 1.0 },
  comb_jelly_swarm: { key: "fish_glass_jelly", w: 1.92, h: 2.46, r: 0.62, g: 0.98, b: 1.0 },
  pale_grenadier: { key: "fish_frost_cod", w: 2.65, h: 1.58, r: 0.78, g: 0.84, b: 1.0 },
  obsidian_scorpionfish: { key: "fish_reef_lionfish", w: 2.6, h: 2.16, r: 0.86, g: 0.62, b: 0.98 },
  viper_moray: { key: "fish_ember_eel", w: 3.9, h: 1.35, r: 0.98, g: 0.54, b: 0.72 },
  dread_barracuda: { key: "fish_razor_barracuda", w: 3.9, h: 1.42, r: 0.94, g: 0.68, b: 0.96 },
  abyssal_ridge_shark: { key: "fish_crimson_shark", w: 6.5, h: 2.95, r: 0.88, g: 0.56, b: 0.78 },
  royal_coelacanth: { key: "fish_kelp_tuna", w: 4.45, h: 2.24, r: 0.74, g: 0.86, b: 1.0 },
  // Deep Cavern Flagship Bosses
  boss_giant_squid: { key: "fish_glass_jelly", w: 6.8, h: 8.1, r: 0.98, g: 0.46, b: 0.72 },
  boss_wolf_eel: { key: "fish_ember_eel", w: 8.6, h: 3.6, r: 0.64, g: 0.94, b: 0.80 },
  boss_mantis_shrimp: { key: "fish_lantern_angler", w: 7.4, h: 5.5, r: 0.44, g: 0.98, b: 0.94 },
};

const DEFAULT_PLATE_DESC: { readonly key: string; readonly frame: number; readonly w: number; readonly h: number } = {
  key: "sushi_plate_nigiri",
  frame: 0,
  w: 1.05,
  h: 0.72,
};

const RECIPE_PLATE_MAP: Readonly<Record<string, { readonly key: string; readonly frame: number; readonly w: number; readonly h: number }>> = {
  sushi_cobalt_sardine: { key: "sushi_plate_nigiri", frame: 2, w: 1.02, h: 0.68 },
  sushi_coral_clown: { key: "sushi_plate_nigiri", frame: 0, w: 1.02, h: 0.68 },
  sushi_sunburst_tang: { key: "sushi_plate_nigiri", frame: 1, w: 1.04, h: 0.7 },
  sushi_amber_snapper: { key: "sushi_plate_nigiri", frame: 0, w: 1.08, h: 0.72 },
  sushi_glass_jelly: { key: "sushi_plate_special", frame: 2, w: 1.18, h: 0.78 },
  sushi_silver_reef_cod: { key: "sushi_plate_nigiri", frame: 2, w: 1.08, h: 0.72 },
  sushi_reef_lionfish: { key: "sushi_plate_special", frame: 0, w: 1.2, h: 0.78 },
  sushi_razor_barracuda: { key: "sushi_plate_special", frame: 1, w: 1.2, h: 0.78 },
  sushi_ember_moray: { key: "sushi_plate_special", frame: 1, w: 1.2, h: 0.78 },
  sushi_skipjack_tuna: { key: "sushi_plate_nigiri", frame: 3, w: 1.12, h: 0.75 },
  sushi_crimson_saw_shark: { key: "sushi_plate_special", frame: 3, w: 1.28, h: 0.84 },
  sushi_twilight_chromis: { key: "sushi_plate_nigiri", frame: 2, w: 1.04, h: 0.7 },
  sushi_kelp_parrotfish: { key: "sushi_plate_nigiri", frame: 1, w: 1.08, h: 0.72 },
  sushi_sea_nettle_jelly: { key: "sushi_plate_special", frame: 2, w: 1.18, h: 0.78 },
  sushi_lantern_gurnard: { key: "sushi_plate_nigiri", frame: 0, w: 1.1, h: 0.74 },
  sushi_great_barracuda: { key: "sushi_plate_special", frame: 1, w: 1.22, h: 0.8 },
  sushi_jade_cave_moray: { key: "sushi_plate_special", frame: 1, w: 1.22, h: 0.8 },
  sushi_bluefin_tuna: { key: "sushi_plate_nigiri", frame: 3, w: 1.16, h: 0.78 },
  sushi_thresher_shark: { key: "sushi_plate_special", frame: 3, w: 1.3, h: 0.86 },
  sushi_gilded_opah: { key: "sushi_plate_special", frame: 0, w: 1.26, h: 0.84 },
  sushi_comb_jelly_swarm: { key: "sushi_plate_special", frame: 2, w: 1.2, h: 0.8 },
  sushi_pale_grenadier: { key: "sushi_plate_nigiri", frame: 2, w: 1.12, h: 0.74 },
  sushi_lantern_angler: { key: "sushi_plate_special", frame: 2, w: 1.24, h: 0.82 },
  sushi_obsidian_scorpionfish: { key: "sushi_plate_special", frame: 0, w: 1.24, h: 0.82 },
  sushi_viper_moray: { key: "sushi_plate_special", frame: 1, w: 1.24, h: 0.82 },
  sushi_dread_barracuda: { key: "sushi_plate_special", frame: 1, w: 1.26, h: 0.82 },
  sushi_abyssal_ridge_shark: { key: "sushi_plate_special", frame: 3, w: 1.32, h: 0.86 },
  sushi_royal_coelacanth: { key: "sushi_plate_special", frame: 3, w: 1.34, h: 0.88 },
  sushi_boss_giant_squid: { key: "sushi_plate_special", frame: 2, w: 1.38, h: 0.92 },
  sushi_boss_wolf_eel: { key: "sushi_plate_special", frame: 1, w: 1.38, h: 0.92 },
  sushi_boss_mantis_shrimp: { key: "sushi_plate_special", frame: 0, w: 1.4, h: 0.94 },
};

const MAX_SPRITES = 2048;
const SPRITE_STRIDE = 12; // x, y, u, v, r, g, b, a, flash, fog, lx, ly
const MAX_PRIMS = 4096;
const PRIM_STRIDE = 9; // x, y, lx, ly, r, g, b, a, mode
const MAX_LAYERS = 16;
const LAYER_PRIM = 0;
const LAYER_SPRITE = 1;

const WOLF_ANCHOR_XS: readonly number[] = [3.5, 23.5];

// Vibrant tropical reef coral palette (interleaved RGB: magenta, violet, coral-orange, emerald, peach-gold)
const CORAL_RGB = new Float32Array([
  0.96, 0.24, 0.66,
  0.64, 0.34, 0.98,
  1.00, 0.44, 0.26,
  0.14, 0.86, 0.58,
  1.00, 0.72, 0.26,
]);

// Deep cavern bioluminescent sponge & sprig palette (teal, seafoam, abyss-cyan, soft violet)
const ABYSS_BIO_RGB = new Float32Array([
  0.10, 0.95, 0.88,
  0.24, 0.98, 0.74,
  0.16, 0.80, 1.00,
  0.58, 0.46, 1.00,
]);

// Upper floating izakaya bottle shelf layout: [x, width, height, r, g, b]
const UPPER_BOTTLES_LEFT = new Float32Array([
  -11.10, 0.24, 0.62, 0.16, 0.46, 0.34,
  -10.74, 0.20, 0.50, 0.62, 0.34, 0.14,
  -10.36, 0.28, 0.46, 0.24, 0.28, 0.42,
  -9.96, 0.22, 0.66, 0.18, 0.38, 0.26,
  -9.56, 0.25, 0.56, 0.72, 0.46, 0.18,
  -7.08, 0.24, 0.64, 0.14, 0.44, 0.36,
  -6.70, 0.22, 0.52, 0.58, 0.26, 0.18,
  -6.30, 0.26, 0.48, 0.22, 0.34, 0.52,
]);

const UPPER_BOTTLES_RIGHT = new Float32Array([
  5.68, 0.20, 0.48, 0.18, 0.48, 0.36,
  6.00, 0.18, 0.40, 0.68, 0.40, 0.16,
  6.32, 0.22, 0.52, 0.22, 0.32, 0.48,
  6.66, 0.18, 0.44, 0.54, 0.24, 0.18,
  7.00, 0.21, 0.50, 0.16, 0.44, 0.32,
  7.32, 0.19, 0.42, 0.72, 0.48, 0.20,
]);

// Sushi display case (neta-bako) colorful sashimi cut fillets: [dx, w, h, r, g, b]
const NETA_CUTS = new Float32Array([
  -0.84, 0.34, 0.17, 0.92, 0.20, 0.26, // ruby tuna
  -0.42, 0.34, 0.17, 1.00, 0.52, 0.28, // vibrant coral salmon
  0.00, 0.32, 0.16, 1.00, 0.84, 0.26,  // sunny tamago
  0.40, 0.32, 0.16, 0.98, 0.88, 0.82,  // pale sea bream
  0.80, 0.34, 0.17, 0.26, 0.80, 0.48,  // emerald kappa roll
]);

function hashDet(a: number, b: number, c = 0): number {
  let n = Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 2147483647);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 0x100000000;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Failed to allocate WebGL2 shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "unknown error";
    gl.deleteShader(shader);
    throw new Error(`WebGL2 shader compile failed: ${log}`);
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error("Failed to allocate WebGL2 program");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? "unknown error";
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 program link failed: ${log}`);
  }
  return prog;
}

function colorblindIndex(palette: RenderSettings["colorblindPalette"]): number {
  if (palette === "deuteranopia") return 1;
  if (palette === "protanopia") return 2;
  if (palette === "tritanopia") return 3;
  return 0;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function isPointBlocked(x: number, y: number, skipId: number, obstacles: readonly RenderObstacleBox[]): boolean {
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i]!;
    if (o.id === skipId) continue;
    if (x >= o.x - 0.08 && x <= o.x + o.width + 0.08 && y >= o.y - 0.08 && y <= o.y + o.height + 0.08) {
      return true;
    }
  }
  return false;
}

export class WebGL2DiverRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext | null;
  private readonly vfx = new ParticlesAndVfx();

  private atlas: SpriteAtlasData;
  private atlasTex: WebGLTexture | null = null;
  private backdropProg: WebGLProgram | null = null;
  private backdropVao: WebGLVertexArrayObject | null = null;
  private spriteProg: WebGLProgram | null = null;
  private spriteVao: WebGLVertexArrayObject | null = null;
  private spriteVbo: WebGLBuffer | null = null;
  private primProg: WebGLProgram | null = null;
  private primVao: WebGLVertexArrayObject | null = null;
  private primVbo: WebGLBuffer | null = null;
  private sharedEbo: WebGLBuffer | null = null;

  // Cached uniform locations (zero string lookups in hot loop)
  private uBgCam: WebGLUniformLocation | null = null;
  private uBgTime: WebGLUniformLocation | null = null;
  private uBgMaxDepth: WebGLUniformLocation | null = null;
  private uBgMood: WebGLUniformLocation | null = null;
  private uBgDanger: WebGLUniformLocation | null = null;
  private uBgHitPulse: WebGLUniformLocation | null = null;
  private uBgReduced: WebGLUniformLocation | null = null;
  private uBgCb: WebGLUniformLocation | null = null;
  private uBgLampPos: WebGLUniformLocation | null = null;
  private uBgLampDir: WebGLUniformLocation | null = null;

  private uSpCam: WebGLUniformLocation | null = null;
  private uSpAtlas: WebGLUniformLocation | null = null;
  private uSpFog: WebGLUniformLocation | null = null;
  private uSpRim: WebGLUniformLocation | null = null;
  private uSpLampPos: WebGLUniformLocation | null = null;
  private uSpLampDir: WebGLUniformLocation | null = null;
  private uSpCb: WebGLUniformLocation | null = null;

  private uPrCam: WebGLUniformLocation | null = null;
  private uPrTime: WebGLUniformLocation | null = null;
  private uPrCb: WebGLUniformLocation | null = null;

  // Pre-allocated batch buffers & draw-slice layer queue (zero per-frame heap allocations)
  private readonly spriteVerts = new Float32Array(MAX_SPRITES * 4 * SPRITE_STRIDE);
  private spriteCount = 0;
  private readonly primVerts = new Float32Array(MAX_PRIMS * 4 * PRIM_STRIDE);
  private primCount = 0;
  private readonly layerKind = new Uint8Array(MAX_LAYERS);
  private readonly layerStart = new Int32Array(MAX_LAYERS);
  private readonly layerCount = new Int32Array(MAX_LAYERS);
  private layerLen = 0;

  // Scratch coordinates for rotated boat overlays (zero tuple allocation)
  private tmpX = 0;
  private tmpY = 0;

  // Persistent camera state shared with pointer-to-world projection
  private camX = 0;
  private camY = -1.6;
  private halfW = 13.5;
  private halfH = 7.6;
  private animTime = 0;
  private diverScreenX = 0.5;
  private diverScreenY = 0.5;
  private widthPx = 1280;
  private heightPx = 720;

  constructor(canvas: HTMLCanvasElement, initialAtlas: SpriteAtlasData) {
    this.canvas = canvas;
    this.atlas = initialAtlas;
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      premultipliedAlpha: false,
    });
    this.gl = gl;
    if (gl) {
      this.initResources(gl);
      this.uploadAtlas(initialAtlas);
    }
    this.canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
    this.canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);
    this.resize();
  }

  private readonly handleContextLost = (ev: Event): void => {
    ev.preventDefault();
  };

  private readonly handleContextRestored = (): void => {
    if (!this.gl) return;
    this.initResources(this.gl);
    this.uploadAtlas(this.atlas);
  };

  isWebGL2Active(): boolean {
    return this.gl !== null && !this.gl.isContextLost();
  }

  getDiverNormalizedScreenX(): number {
    return this.diverScreenX;
  }

  getDiverNormalizedScreenY(): number {
    return this.diverScreenY;
  }

  private initResources(gl: WebGL2RenderingContext): void {
    this.backdropProg = linkProgram(gl, BACKDROP_VERT, BACKDROP_FRAG);
    this.spriteProg = linkProgram(gl, SPRITE_VERT, SPRITE_FRAG);
    this.primProg = linkProgram(gl, PRIM_VERT, PRIM_FRAG);

    this.uBgCam = gl.getUniformLocation(this.backdropProg, "uCam");
    this.uBgTime = gl.getUniformLocation(this.backdropProg, "uTime");
    this.uBgMaxDepth = gl.getUniformLocation(this.backdropProg, "uMaxDepth");
    this.uBgMood = gl.getUniformLocation(this.backdropProg, "uMood");
    this.uBgDanger = gl.getUniformLocation(this.backdropProg, "uDanger");
    this.uBgHitPulse = gl.getUniformLocation(this.backdropProg, "uHitPulse");
    this.uBgReduced = gl.getUniformLocation(this.backdropProg, "uReduced");
    this.uBgCb = gl.getUniformLocation(this.backdropProg, "uColorblind");
    this.uBgLampPos = gl.getUniformLocation(this.backdropProg, "uLampPos");
    this.uBgLampDir = gl.getUniformLocation(this.backdropProg, "uLampDir");

    this.uSpCam = gl.getUniformLocation(this.spriteProg, "uCam");
    this.uSpAtlas = gl.getUniformLocation(this.spriteProg, "uAtlas");
    this.uSpFog = gl.getUniformLocation(this.spriteProg, "uFogColor");
    this.uSpRim = gl.getUniformLocation(this.spriteProg, "uRimColor");
    this.uSpLampPos = gl.getUniformLocation(this.spriteProg, "uLampPos");
    this.uSpLampDir = gl.getUniformLocation(this.spriteProg, "uLampDir");
    this.uSpCb = gl.getUniformLocation(this.spriteProg, "uColorblind");

    this.uPrCam = gl.getUniformLocation(this.primProg, "uCam");
    this.uPrTime = gl.getUniformLocation(this.primProg, "uTime");
    this.uPrCb = gl.getUniformLocation(this.primProg, "uColorblind");

    this.backdropVao = gl.createVertexArray();

    // Shared quad index buffer for sprite & primitive batches (max 16384 verts < 65535 Uint16 cap)
    const maxQuads = Math.max(MAX_SPRITES, MAX_PRIMS);
    const indices = new Uint16Array(maxQuads * 6);
    for (let i = 0; i < maxQuads; i++) {
      const vi = i * 4;
      const ii = i * 6;
      indices[ii] = vi;
      indices[ii + 1] = vi + 1;
      indices[ii + 2] = vi + 2;
      indices[ii + 3] = vi;
      indices[ii + 4] = vi + 2;
      indices[ii + 5] = vi + 3;
    }
    const sharedEbo = gl.createBuffer();
    this.sharedEbo = sharedEbo;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sharedEbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

    // Sprite VAO
    this.spriteVao = gl.createVertexArray();
    this.spriteVbo = gl.createBuffer();
    gl.bindVertexArray(this.spriteVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.spriteVerts.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sharedEbo);
    const spBytes = SPRITE_STRIDE * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, spBytes, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, spBytes, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, spBytes, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, spBytes, 32);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 2, gl.FLOAT, false, spBytes, 40);

    // Primitive VAO
    this.primVao = gl.createVertexArray();
    this.primVbo = gl.createBuffer();
    gl.bindVertexArray(this.primVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.primVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.primVerts.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sharedEbo);
    const prBytes = PRIM_STRIDE * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, prBytes, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, prBytes, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, prBytes, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, prBytes, 32);

    gl.bindVertexArray(null);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  uploadAtlas(atlas: SpriteAtlasData): void {
    this.atlas = atlas;
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return;
    if (!this.atlasTex) this.atlasTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    // Strict NEAREST filtering for razor-sharp pixel art sprites
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      atlas.width,
      atlas.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      atlas.pixels,
    );
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.round(rect.width * dpr));
    const h = Math.max(200, Math.round(rect.height * dpr));
    if (w !== this.widthPx || h !== this.heightPx || this.canvas.width !== w || this.canvas.height !== h) {
      this.widthPx = w;
      this.heightPx = h;
      this.canvas.width = w;
      this.canvas.height = h;
      if (this.gl && !this.gl.isContextLost()) {
        this.gl.viewport(0, 0, w, h);
      }
    }
  }

  ingestEvents(state: SimState, events: readonly SimEvent[], reducedMotion: boolean): void {
    this.vfx.ingestEvents(state, events, reducedMotion);
  }

  resetVfx(): void {
    this.vfx.reset();
  }

  private recordLayer(kind: number, start: number, end: number): void {
    const count = end - start;
    if (count <= 0 || this.layerLen >= MAX_LAYERS) return;
    this.layerKind[this.layerLen] = kind;
    this.layerStart[this.layerLen] = start;
    this.layerCount[this.layerLen] = count;
    this.layerLen += 1;
  }

  private setBoatPoint(boatY: number, cos: number, sin: number, lx: number, ly: number): void {
    this.tmpX = lx * cos - ly * sin;
    this.tmpY = boatY + lx * sin + ly * cos;
  }

  private getFrame(key: string, frameIndex: number): AtlasFrameRect | undefined {
    const list = this.atlas.frames.get(key);
    if (!list || list.length === 0) return undefined;
    return list[((frameIndex % list.length) + list.length) % list.length];
  }

  private pushSprite(
    cx: number,
    cy: number,
    w: number,
    h: number,
    rect: AtlasFrameRect | undefined,
    flipX = false,
    rot = 0,
    r = 1,
    g = 1,
    b = 1,
    a = 1,
    flash = 0,
    fog = 0,
  ): void {
    if (!rect || this.spriteCount >= MAX_SPRITES) return;
    const hw = w * 0.5;
    const hh = h * 0.5;
    const cos = rot === 0 ? 1 : Math.cos(rot);
    const sin = rot === 0 ? 0 : Math.sin(rot);
    const uL = flipX ? rect.u1 : rect.u0;
    const uR = flipX ? rect.u0 : rect.u1;
    const vT = rect.v0;
    const vB = rect.v1;

    let o = this.spriteCount * 4 * SPRITE_STRIDE;
    const buf = this.spriteVerts;

    // Top-left (-hw, -hh)
    buf[o++] = cx - hw * cos + hh * sin;
    buf[o++] = cy - hw * sin - hh * cos;
    buf[o++] = uL;
    buf[o++] = vT;
    buf[o++] = r;
    buf[o++] = g;
    buf[o++] = b;
    buf[o++] = a;
    buf[o++] = flash;
    buf[o++] = fog;
    buf[o++] = 0;
    buf[o++] = 0;

    // Top-right (+hw, -hh)
    buf[o++] = cx + hw * cos + hh * sin;
    buf[o++] = cy + hw * sin - hh * cos;
    buf[o++] = uR;
    buf[o++] = vT;
    buf[o++] = r;
    buf[o++] = g;
    buf[o++] = b;
    buf[o++] = a;
    buf[o++] = flash;
    buf[o++] = fog;
    buf[o++] = 1;
    buf[o++] = 0;

    // Bottom-right (+hw, +hh)
    buf[o++] = cx + hw * cos - hh * sin;
    buf[o++] = cy + hw * sin + hh * cos;
    buf[o++] = uR;
    buf[o++] = vB;
    buf[o++] = r;
    buf[o++] = g;
    buf[o++] = b;
    buf[o++] = a;
    buf[o++] = flash;
    buf[o++] = fog;
    buf[o++] = 1;
    buf[o++] = 1;

    // Bottom-left (-hw, +hh)
    buf[o++] = cx - hw * cos - hh * sin;
    buf[o++] = cy - hw * sin + hh * cos;
    buf[o++] = uL;
    buf[o++] = vB;
    buf[o++] = r;
    buf[o++] = g;
    buf[o++] = b;
    buf[o++] = a;
    buf[o++] = flash;
    buf[o++] = fog;
    buf[o++] = 0;
    buf[o++] = 1;

    this.spriteCount += 1;
  }

  private pushPrimQuad(
    cx: number,
    cy: number,
    w: number,
    h: number,
    rot: number,
    r: number,
    g: number,
    b: number,
    a: number,
    mode: number,
  ): void {
    if (this.primCount >= MAX_PRIMS) return;
    const hw = w * 0.5;
    const hh = h * 0.5;
    const cos = rot === 0 ? 1 : Math.cos(rot);
    const sin = rot === 0 ? 0 : Math.sin(rot);
    let o = this.primCount * 4 * PRIM_STRIDE;
    const buf = this.primVerts;

    buf[o++] = cx - hw * cos + hh * sin;
    buf[o++] = cy - hw * sin - hh * cos;
    buf[o++] = -1;
    buf[o++] = -1;
    buf[o++] = r;
    buf[o++] = g;
    buf[o++] = b;
    buf[o++] = a;
    buf[o++] = mode;

    buf[o++] = cx + hw * cos + hh * sin;
    buf[o++] = cy + hw * sin - hh * cos;
    buf[o++] = 1;
    buf[o++] = -1;
    buf[o++] = r;
    buf[o++] = g;
    buf[o++] = b;
    buf[o++] = a;
    buf[o++] = mode;

    buf[o++] = cx + hw * cos - hh * sin;
    buf[o++] = cy + hw * sin + hh * cos;
    buf[o++] = 1;
    buf[o++] = 1;
    buf[o++] = r;
    buf[o++] = g;
    buf[o++] = b;
    buf[o++] = a;
    buf[o++] = mode;

    buf[o++] = cx - hw * cos - hh * sin;
    buf[o++] = cy - hw * sin + hh * cos;
    buf[o++] = -1;
    buf[o++] = 1;
    buf[o++] = r;
    buf[o++] = g;
    buf[o++] = b;
    buf[o++] = a;
    buf[o++] = mode;

    this.primCount += 1;
  }

  private pushSegment(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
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
    this.pushPrimQuad((x0 + x1) * 0.5, (y0 + y1) * 0.5, len, thickness, Math.atan2(dy, dx), r, g, b, a, PARTICLE_SOLID);
  }

  private pushGlowStroke(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    coreW: number,
    gr: number,
    gg: number,
    gb: number,
    cr: number,
    cg: number,
    cb: number,
    alpha: number,
  ): void {
    this.pushSegment(x0, y0, x1, y1, coreW * 3.1, gr, gg, gb, alpha * 0.30);
    this.pushSegment(x0, y0, x1, y1, coreW * 1.75, gr, gg, gb, alpha * 0.56);
    this.pushSegment(x0, y0, x1, y1, coreW, cr, cg, cb, alpha);
  }

  private pushBar(cx: number, cy: number, w: number, h: number, ratio: number, r: number, g: number, b: number): void {
    const clamped = ratio < 0 ? 0 : ratio > 1 ? 1 : ratio;
    this.pushPrimQuad(cx, cy, w + 0.14, h + 0.12, 0, 0.03, 0.08, 0.14, 0.88, PARTICLE_SOLID);
    const fillW = w * clamped;
    if (fillW > 0.01) {
      this.pushPrimQuad(cx - (w - fillW) * 0.5, cy, fillW, h, 0, r, g, b, 0.96, PARTICLE_SOLID);
      this.pushPrimQuad(cx - (w - fillW) * 0.5, cy - h * 0.24, fillW, h * 0.34, 0, 1, 1, 1, 0.24, PARTICLE_SOLID);
    }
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

  private pushNeonOpenSign(cx: number, cy: number, t: number, isOpen: boolean): void {
    const flicker = isOpen ? 0.92 + 0.08 * Math.sin(t * 7.3) * Math.sin(t * 17.1 + 0.8) : 0.42;
    const hw = 1.18;
    const hh = 0.41;
    // Ambient glowing bloom pool over the dark open night bay
    this.pushPrimQuad(cx, cy, 4.4, 2.3, 0, 1.0, 0.32, 0.48, 0.22 * flicker, PARTICLE_ORB);
    this.pushPrimQuad(cx, cy, 3.3, 1.55, 0, 0.22, 0.92, 1.0, 0.14 * flicker, PARTICLE_ORB);
    // Slender mounting hang wires attaching to overhead timber fascia
    this.pushSegment(cx - hw * 0.72, -4.08, cx - hw * 0.72, cy - hh, 0.03, 0.06, 0.05, 0.05, 0.85);
    this.pushSegment(cx + hw * 0.72, -4.08, cx + hw * 0.72, cy - hh, 0.03, 0.06, 0.05, 0.05, 0.85);
    // Dark smoky acrylic backing panel
    this.pushPrimQuad(cx, cy, hw * 2.1, hh * 2.12, 0, 0.03, 0.05, 0.11, 0.74, PARTICLE_CAPSULE);
    // Crisp glowing electric-aqua neon border tube
    this.pushGlowStroke(cx - hw, cy - hh, cx + hw, cy - hh, 0.042, 0.18, 0.92, 1.0, 0.78, 0.99, 1.0, 0.92 * flicker);
    this.pushGlowStroke(cx - hw, cy + hh, cx + hw, cy + hh, 0.042, 0.18, 0.92, 1.0, 0.78, 0.99, 1.0, 0.92 * flicker);
    this.pushGlowStroke(cx - hw, cy - hh, cx - hw, cy + hh, 0.042, 0.18, 0.92, 1.0, 0.78, 0.99, 1.0, 0.92 * flicker);
    this.pushGlowStroke(cx + hw, cy - hh, cx + hw, cy + hh, 0.042, 0.18, 0.92, 1.0, 0.78, 0.99, 1.0, 0.92 * flicker);

    // Warm coral-amber neon lettering: O P E N
    const top = cy - 0.23;
    const mid = cy;
    const bot = cy + 0.23;
    const cw = 0.046;
    const gr = 1.0;
    const gg = 0.34;
    const gb = 0.28;
    const cr = 1.0;
    const cg = 0.90;
    const cb = 0.76;
    const a = 0.96 * flicker;

    // O
    const ox = cx - 0.81;
    this.pushGlowStroke(ox - 0.16, top, ox + 0.16, top, cw, gr, gg, gb, cr, cg, cb, a);
    this.pushGlowStroke(ox - 0.16, bot, ox + 0.16, bot, cw, gr, gg, gb, cr, cg, cb, a);
    this.pushGlowStroke(ox - 0.16, top, ox - 0.16, bot, cw, gr, gg, gb, cr, cg, cb, a);
    this.pushGlowStroke(ox + 0.16, top, ox + 0.16, bot, cw, gr, gg, gb, cr, cg, cb, a);

    // P
    const px = cx - 0.27;
    this.pushGlowStroke(px - 0.15, top, px - 0.15, bot, cw, gr, gg, gb, cr, cg, cb, a);
    this.pushGlowStroke(px - 0.15, top, px + 0.14, top, cw, gr, gg, gb, cr, cg, cb, a);
    this.pushGlowStroke(px + 0.14, top, px + 0.14, mid, cw, gr, gg, gb, cr, cg, cb, a);
    this.pushGlowStroke(px - 0.15, mid, px + 0.14, mid, cw, gr, gg, gb, cr, cg, cb, a);

    // E
    const ex = cx + 0.26;
    this.pushGlowStroke(ex - 0.15, top, ex - 0.15, bot, cw, gr, gg, gb, cr, cg, cb, a);
    this.pushGlowStroke(ex - 0.15, top, ex + 0.15, top, cw, gr, gg, gb, cr, cg, cb, a);
    this.pushGlowStroke(ex - 0.15, mid, ex + 0.11, mid, cw, gr, gg, gb, cr, cg, cb, a);
    this.pushGlowStroke(ex - 0.15, bot, ex + 0.15, bot, cw, gr, gg, gb, cr, cg, cb, a);

    // N
    const nx = cx + 0.80;
    this.pushGlowStroke(nx - 0.16, bot, nx - 0.16, top, cw, gr, gg, gb, cr, cg, cb, a);
    this.pushGlowStroke(nx - 0.16, top, nx + 0.16, bot, cw, gr, gg, gb, cr, cg, cb, a);
    this.pushGlowStroke(nx + 0.16, bot, nx + 0.16, top, cw, gr, gg, gb, cr, cg, cb, a);
  }

  private pushBottleRow(data: Float32Array, shelfY: number, shelfLeft: number, shelfRight: number): void {
    const shelfW = shelfRight - shelfLeft;
    const shelfCx = (shelfLeft + shelfRight) * 0.5;
    // Slender wrought-iron ceiling suspension rods holding floating shelf cleanly over open ocean
    this.pushSegment(shelfLeft + 0.28, -4.10, shelfLeft + 0.28, shelfY, 0.045, 0.08, 0.07, 0.08, 0.90);
    this.pushSegment(shelfRight - 0.28, -4.10, shelfRight - 0.28, shelfY, 0.045, 0.08, 0.07, 0.08, 0.90);
    // Warm indirect underside LED/amber glow strip beneath floating shelf
    this.pushPrimQuad(shelfCx, shelfY + 0.24, shelfW * 0.96, 0.44, 0, 1.0, 0.68, 0.26, 0.24, PARTICLE_GRAD_V);
    // Dark varnished walnut floating plank + bright warm rim trim
    this.pushPrimQuad(shelfCx, shelfY, shelfW, 0.14, 0, 0.18, 0.095, 0.048, 0.96, PARTICLE_SOLID);
    this.pushPrimQuad(shelfCx, shelfY - 0.06, shelfW, 0.035, 0, 0.68, 0.42, 0.20, 0.72, PARTICLE_SOLID);

    for (let i = 0; i < data.length; i += 6) {
      const bx = data[i]!;
      const bw = data[i + 1]!;
      const bh = data[i + 2]!;
      const br = data[i + 3]!;
      const bg = data[i + 4]!;
      const bb = data[i + 5]!;
      const bodyH = bh * 0.72;
      const neckH = bh * 0.28;
      const baseY = shelfY - 0.07;
      // Glass bottle body silhouette + narrow tapered neck + gold foil cap + crisp amber rim highlight
      this.pushPrimQuad(bx, baseY - bodyH * 0.5, bw, bodyH, 0, br, bg, bb, 0.88, PARTICLE_CAPSULE);
      this.pushPrimQuad(bx, baseY - bodyH - neckH * 0.45, bw * 0.38, neckH, 0, br * 0.85, bg * 0.85, bb * 0.85, 0.90, PARTICLE_SOLID);
      this.pushPrimQuad(bx, baseY - bh + 0.02, bw * 0.42, 0.075, 0, 0.94, 0.78, 0.42, 0.88, PARTICLE_SOLID);
      this.pushPrimQuad(bx - bw * 0.24, baseY - bodyH * 0.52, bw * 0.14, bodyH * 0.68, 0, 1.0, 0.92, 0.72, 0.34, PARTICLE_SOLID);
      // Tiny pale rice-paper front sake label
      this.pushPrimQuad(bx, baseY - bodyH * 0.44, bw * 0.66, bodyH * 0.34, 0, 0.96, 0.90, 0.74, 0.56, PARTICLE_SOLID);
    }
  }

  private pushStainlessHood(cx: number, topY: number, botY: number, topW: number, botW: number): void {
    const h = botY - topY;
    // Recessed warm tungsten under-hood downlight cone illuminating the station/display below
    this.pushPrimQuad(cx, botY + 1.38, botW * 1.08, 2.75, 0, 1.0, 0.84, 0.48, 0.24, PARTICLE_GRAD_V);
    this.pushPrimQuad(cx, botY + 0.12, botW * 0.82, 0.48, 0, 1.0, 0.94, 0.72, 0.46, PARTICLE_ORB);
    // Vertical chimney flue bolted flush under dark cedar ceiling lintel beam (worldY = -4.12)
    const ceilY = -4.12;
    const flueH = Math.max(0.08, topY - ceilY);
    const flueCy = ceilY + flueH * 0.5;
    this.pushPrimQuad(cx, ceilY + 0.03, topW * 0.88, 0.09, 0, 0.14, 0.16, 0.20, 0.98, PARTICLE_SOLID);
    if (topY > ceilY + 0.02) {
      this.pushPrimQuad(cx, flueCy, topW * 0.76, flueH, 0, 0.36, 0.42, 0.49, 0.97, PARTICLE_SOLID);
      this.pushPrimQuad(cx - topW * 0.16, flueCy, topW * 0.18, flueH, 0, 0.72, 0.80, 0.88, 0.52, PARTICLE_SOLID);
    }
    // Smooth trapezoidal brushed stainless steel hood canopy (16 tight bevel slices — zero staircase edges)
    const steps = 16;
    const sh = h / steps;
    for (let s = 0; s < steps; s++) {
      const u = (s + 0.5) / steps;
      const w = lerp(topW, botW, u);
      const sy = topY + u * h;
      const shade = lerp(0.40, 0.65, u);
      this.pushPrimQuad(cx, sy, w, sh + 0.025, 0, shade * 0.90, shade * 0.97, shade * 1.06, 0.98, PARTICLE_SOLID);
      // Crisp dark beveled silhouette side rails
      this.pushPrimQuad(cx - w * 0.5 + 0.03, sy, 0.06, sh + 0.025, 0, 0.18, 0.22, 0.28, 0.92, PARTICLE_SOLID);
      this.pushPrimQuad(cx + w * 0.5 - 0.03, sy, 0.06, sh + 0.025, 0, 0.16, 0.20, 0.26, 0.92, PARTICLE_SOLID);
      // Sleek tapered brushed-chrome specular reflection bands
      this.pushPrimQuad(cx - w * 0.24, sy, w * 0.16, sh + 0.025, 0, 0.88, 0.94, 1.0, 0.44, PARTICLE_SOLID);
      this.pushPrimQuad(cx + w * 0.16, sy, w * 0.075, sh + 0.025, 0, 0.94, 0.97, 1.0, 0.28, PARTICLE_SOLID);
      // Warm amber reflected bounce light from hanging lanterns hugging lower skirt
      if (u > 0.58) {
        this.pushPrimQuad(cx, sy, w * 0.95, sh + 0.02, 0, 1.0, 0.72, 0.34, ((u - 0.58) / 0.42) * 0.20, PARTICLE_SOLID);
      }
    }
    // Crisp dark stainless frame border, lower valence fascia & recessed bright halogen bar
    this.pushPrimQuad(cx, botY - 0.14, botW + 0.12, 0.28, 0, 0.52, 0.58, 0.66, 0.98, PARTICLE_SOLID);
    this.pushPrimQuad(cx, botY - 0.26, botW + 0.12, 0.045, 0, 0.92, 0.96, 1.0, 0.72, PARTICLE_SOLID);
    this.pushPrimQuad(cx, botY + 0.01, botW + 0.06, 0.08, 0, 0.14, 0.17, 0.22, 0.98, PARTICLE_SOLID);
    this.pushPrimQuad(cx, botY + 0.05, botW * 0.84, 0.075, 0, 1.0, 0.96, 0.80, 0.94, PARTICLE_SOLID);
    // Tiny subtle emerald ventilation status pip
    this.pushPrimQuad(cx - botW * 0.42, botY - 0.14, 0.09, 0.09, 0, 0.26, 0.98, 0.62, 0.95, PARTICLE_ORB);
  }

  private renderBoatBackReflection(boatY: number, boatTilt: number, t: number, reducedMotion: boolean): void {
    const keelY = boatY + 2.42;
    if (keelY < -1.8) return;
    const motion = reducedMotion ? 0.18 : 1.0;
    // Soft deep turquoise grounding contact shadow hugging right under the floating keel
    this.pushPrimQuad(-0.1, keelY + 0.20, 11.8, 0.68, 0, 0.01, 0.18, 0.32, 0.46, PARTICLE_ORB);
    // Rippled horizontally-broken mirrored hull reflection (crimson keel, teal band, ivory hull, cabin & yellow canopy)
    const slices = 10;
    for (let i = 0; i < slices; i++) {
      const u = i / (slices - 1);
      const ry = keelY + 0.14 + u * 1.92;
      const phase = t * 2.9 * motion + i * 1.48;
      const wobble = Math.sin(phase) * (0.14 + u * 0.36) + boatTilt * 4.0 * u;
      const wobbleB = Math.cos(phase * 0.85 + 1.1) * (0.12 + u * 0.30);
      const alpha = (1 - u * 0.86) * 0.44;
      const sh = 0.14 + u * 0.035;
      if (i < 3) {
        // Vivid crimson lower hull reflection split softly across lagoon ripples
        const halfSpan = (5.0 - u * 0.65);
        this.pushPrimQuad(-halfSpan * 0.50 + wobble, ry, halfSpan * 0.98, sh, 0, 0.88, 0.12, 0.18, alpha * 1.22, PARTICLE_CAPSULE);
        this.pushPrimQuad(halfSpan * 0.48 + wobbleB, ry, halfSpan * 0.94, sh, 0, 0.82, 0.10, 0.16, alpha * 1.14, PARTICLE_CAPSULE);
      } else if (i < 5) {
        // Rich ocean-teal waterline hull stripe reflection
        const w = 10.6 - u * 1.4;
        this.pushPrimQuad(-0.15 + wobble, ry, w, sh, 0, 0.02, 0.36, 0.56, alpha * 1.05, PARTICLE_CAPSULE);
      } else if (i < 7) {
        // Bright sunlit ivory gunwale reflection streaks
        this.pushPrimQuad(-2.45 + wobble, ry, 4.4, sh * 0.92, 0, 0.88, 0.97, 1.0, alpha * 0.84, PARTICLE_CAPSULE);
        this.pushPrimQuad(2.25 + wobbleB, ry, 4.1, sh * 0.92, 0, 0.84, 0.96, 1.0, alpha * 0.78, PARTICLE_CAPSULE);
      } else {
        // Golden-yellow sun canopy, bright wheelhouse & yellow stern hoist reflected deeper
        this.pushPrimQuad(-2.95 + wobble * 1.15, ry, 3.05, sh, 0, 1.0, 0.84, 0.18, alpha * 0.98, PARTICLE_CAPSULE);
        this.pushPrimQuad(0.45 + wobbleB, ry, 3.65, sh, 0, 0.86, 0.97, 1.0, alpha * 0.76, PARTICLE_CAPSULE);
        this.pushPrimQuad(4.15 + wobble * 0.9, ry, 1.20, sh * 0.82, 0, 0.98, 0.78, 0.18, alpha * 0.58, PARTICLE_CAPSULE);
      }
    }
  }

  private renderBoatOverlay(boatY: number, boatTilt: number, t: number, reducedMotion: boolean): void {
    const cos = Math.cos(boatTilt);
    const sin = Math.sin(boatTilt);

    // 1. Pixel-aligned 2.5D bevel shading across white gunwale, teal hull stripe & crimson keel
    //    (trimmed at lx = +4.35 so the crisp yellow stern boarding ladder stays untouched)
    this.setBoatPoint(boatY, cos, sin, -0.72, 0.88);
    this.pushPrimQuad(this.tmpX, this.tmpY, 10.2, 0.40, boatTilt, 1.0, 0.99, 0.95, 0.24, PARTICLE_GRAD_V);
    // Crisp dark nautical rub-rail hugging the transition into the teal hull stripe
    this.setBoatPoint(boatY, cos, sin, -0.64, 1.14);
    this.pushPrimQuad(this.tmpX, this.tmpY, 10.0, 0.065, boatTilt, 0.03, 0.18, 0.28, 0.76, PARTICLE_SOLID);
    // Rich translucent nautical teal glaze over the flat blue hull band (preserves crisp pixel portholes)
    this.setBoatPoint(boatY, cos, sin, -0.62, 1.34);
    this.pushPrimQuad(this.tmpX, this.tmpY, 9.95, 0.36, boatTilt, 0.0, 0.52, 0.56, 0.46, PARTICLE_SOLID);
    this.setBoatPoint(boatY, cos, sin, -0.62, 1.23);
    this.pushPrimQuad(this.tmpX, this.tmpY, 9.85, 0.14, boatTilt, 0.32, 0.88, 0.92, 0.30, PARTICLE_GRAD_V);
    // Subtle crisp grounding shadow at bottom edge of the lower ivory accent strip (never tints it pink)
    this.setBoatPoint(boatY, cos, sin, -0.52, 1.79);
    this.pushPrimQuad(this.tmpX, this.tmpY, 9.65, 0.13, boatTilt + Math.PI, 0.08, 0.20, 0.32, 0.18, PARTICLE_GRAD_V);
    // Deep crimson-to-burgundy 2.5D curved shading aligned cleanly to the red lower keel hull
    this.setBoatPoint(boatY, cos, sin, -0.44, 1.96);
    this.pushPrimQuad(this.tmpX, this.tmpY, 9.50, 0.16, boatTilt, 1.0, 0.36, 0.34, 0.22, PARTICLE_GRAD_V);
    this.setBoatPoint(boatY, cos, sin, -0.44, 2.24);
    this.pushPrimQuad(this.tmpX, this.tmpY, 9.45, 0.34, boatTilt + Math.PI, 0.30, 0.02, 0.06, 0.46, PARTICLE_GRAD_V);
    // Gleaming warm sunlit rim gleam locked onto the wheelhouse blue roof brow (ly = -1.17)
    this.setBoatPoint(boatY, cos, sin, 0.46, -1.16);
    this.pushPrimQuad(this.tmpX, this.tmpY, 3.88, 0.10, boatTilt, 0.62, 0.96, 1.0, 0.56, PARTICLE_SOLID);

    // 2. Glossy angled sky reflection streaks locked inside the three wheelhouse bridge windows
    const winCenters0 = -0.56;
    const winCenters1 = 0.65;
    const winCenters2 = 1.68;
    this.setBoatPoint(boatY, cos, sin, winCenters0, -0.34);
    this.pushPrimQuad(this.tmpX, this.tmpY, 0.24, 0.48, boatTilt + 0.32, 0.92, 0.99, 1.0, 0.46, PARTICLE_SOLID);
    this.setBoatPoint(boatY, cos, sin, winCenters1, -0.34);
    this.pushPrimQuad(this.tmpX, this.tmpY, 0.24, 0.48, boatTilt + 0.32, 0.92, 0.99, 1.0, 0.46, PARTICLE_SOLID);
    this.setBoatPoint(boatY, cos, sin, winCenters2, -0.34);
    this.pushPrimQuad(this.tmpX, this.tmpY, 0.20, 0.46, boatTilt + 0.32, 0.92, 0.99, 1.0, 0.44, PARTICLE_SOLID);

    // 3. Pixel-aligned golden-yellow scalloped sun canopy cleanly replacing the sprite awning (zero double canopy!)
    const canopyCx = -2.98;
    const canopyW = 3.22;
    this.setBoatPoint(boatY, cos, sin, canopyCx - canopyW * 0.43, 0.08);
    this.pushPrimQuad(this.tmpX, this.tmpY, 0.10, 0.42, boatTilt, 0.84, 0.66, 0.24, 0.98, PARTICLE_SOLID);
    this.setBoatPoint(boatY, cos, sin, canopyCx + canopyW * 0.43, 0.08);
    this.pushPrimQuad(this.tmpX, this.tmpY, 0.10, 0.42, boatTilt, 0.84, 0.66, 0.24, 0.98, PARTICLE_SOLID);
    // Soft cast shadow beneath scalloped canopy canvas onto rail
    this.setBoatPoint(boatY, cos, sin, canopyCx, -0.02);
    this.pushPrimQuad(this.tmpX, this.tmpY, canopyW * 0.96, 0.24, boatTilt, 0.04, 0.14, 0.24, 0.34, PARTICLE_GRAD_V);
    // Crisp dark ink framing silhouette behind awning canvas
    this.setBoatPoint(boatY, cos, sin, canopyCx, -0.32);
    this.pushPrimQuad(this.tmpX, this.tmpY, canopyW + 0.16, 0.56, boatTilt, 0.05, 0.10, 0.16, 0.96, PARTICLE_CAPSULE);
    // Pleated sunny golden-yellow & warm marigold stripes + scalloped lower valance
    const stripes = 7;
    const sw = canopyW / stripes;
    for (let s = 0; s < stripes; s++) {
      const slx = canopyCx - canopyW * 0.5 + (s + 0.5) * sw;
      const light = s % 2 === 0;
      this.setBoatPoint(boatY, cos, sin, slx, -0.34);
      this.pushPrimQuad(
        this.tmpX,
        this.tmpY,
        sw + 0.03,
        0.44,
        boatTilt,
        light ? 1.0 : 0.97,
        light ? 0.90 : 0.72,
        light ? 0.26 : 0.12,
        1.0,
        PARTICLE_CAPSULE,
      );
      this.setBoatPoint(boatY, cos, sin, slx, -0.14);
      this.pushPrimQuad(
        this.tmpX,
        this.tmpY,
        sw * 0.94,
        0.18,
        boatTilt,
        light ? 0.96 : 0.84,
        light ? 0.76 : 0.48,
        light ? 0.14 : 0.07,
        1.0,
        PARTICLE_CAPSULE,
      );
    }
    // Crisp bright sunlit canopy crest highlight strip
    this.setBoatPoint(boatY, cos, sin, canopyCx, -0.52);
    this.pushPrimQuad(this.tmpX, this.tmpY, canopyW * 0.96, 0.09, boatTilt, 1.0, 0.98, 0.78, 0.90, PARTICLE_CAPSULE);

    // 4. Crisp hanging red-and-white segmented lifebuoys locked directly over the upper hull gunwale
    for (let bi = 0; bi < 3; bi++) {
      const blx = bi === 0 ? -2.88 : bi === 1 ? 0.0 : 2.78;
      const bly = bi === 1 ? 0.86 : 0.82;
      const dia = bi === 1 ? 0.88 : 0.78;
      // Short dark tether strap tying lifebuoy cleanly to wooden deck timber rail
      this.setBoatPoint(boatY, cos, sin, blx, bly - dia * 0.56);
      this.pushPrimQuad(this.tmpX, this.tmpY, 0.07, 0.28, boatTilt, 0.18, 0.11, 0.07, 0.94, PARTICLE_SOLID);
      // Soft contact drop shadow resting against white upper hull
      this.setBoatPoint(boatY, cos, sin, blx + 0.05, bly + 0.08);
      this.pushPrimQuad(this.tmpX, this.tmpY, dia * 1.12, dia * 1.12, boatTilt, 0.02, 0.08, 0.15, 0.40, PARTICLE_ORB);
      // For the center buoy, mask the underlying flat orange sprite ring with matching crisp hull tones
      if (bi === 1) {
        this.setBoatPoint(boatY, cos, sin, blx, bly);
        this.pushPrimQuad(this.tmpX, this.tmpY, dia * 0.88, dia * 0.88, boatTilt, 0.96, 0.98, 0.99, 1.0, PARTICLE_RING);
      }
      // Crisp bright white torus lifebuoy ring + 4 vivid crimson quadrant bands
      this.setBoatPoint(boatY, cos, sin, blx, bly);
      this.pushPrimQuad(this.tmpX, this.tmpY, dia * 1.12, dia * 1.12, boatTilt, 0.08, 0.11, 0.17, 0.92, PARTICLE_RING);
      this.pushPrimQuad(this.tmpX, this.tmpY, dia * 1.02, dia * 1.02, boatTilt, 0.99, 0.99, 0.96, 1.0, PARTICLE_RING);
      const off = dia * 0.36;
      const bw = dia * 0.24;
      const bh = dia * 0.17;
      this.setBoatPoint(boatY, cos, sin, blx, bly - off);
      this.pushPrimQuad(this.tmpX, this.tmpY, bw, bh, boatTilt, 0.92, 0.14, 0.18, 0.99, PARTICLE_SOLID);
      this.setBoatPoint(boatY, cos, sin, blx, bly + off);
      this.pushPrimQuad(this.tmpX, this.tmpY, bw, bh, boatTilt, 0.92, 0.14, 0.18, 0.99, PARTICLE_SOLID);
      this.setBoatPoint(boatY, cos, sin, blx - off, bly);
      this.pushPrimQuad(this.tmpX, this.tmpY, bh, bw, boatTilt, 0.92, 0.14, 0.18, 0.99, PARTICLE_SOLID);
      this.setBoatPoint(boatY, cos, sin, blx + off, bly);
      this.pushPrimQuad(this.tmpX, this.tmpY, bh, bw, boatTilt, 0.92, 0.14, 0.18, 0.99, PARTICLE_SOLID);
    }

    // 5. Delicate animated bow & keel waterline sea-foam sheen seating hull cleanly into lagoon waves
    const motion = reducedMotion ? 0.18 : 1.0;
    for (let fi = 0; fi < 11; fi++) {
      const u = fi / 10;
      const edgeFade = Math.sin(u * Math.PI);
      const fx = lerp(-5.45, 5.45, u) + Math.sin(t * 2.4 * motion + fi * 1.3) * 0.10;
      const fy = boatY + 2.46 + Math.sin(fx * 0.95 + t * 3.1 * motion) * 0.045;
      const fw = 1.25 + edgeFade * 0.45;
      this.pushPrimQuad(fx, fy, fw, 0.16, 0, 0.96, 1.0, 1.0, 0.48 + edgeFade * 0.36, PARTICLE_ORB);
    }
  }

  private pushLedgeFlora(x: number, topY: number, seedA: number, seedB: number, isDeep: boolean, isMedium: boolean): void {
    const r = hashDet(seedA, seedB, 17);
    if (isDeep) {
      if (r < 0.34) return;
      const pIdx = Math.floor(hashDet(seedA, seedB, 29) * 4) * 3;
      const br = ABYSS_BIO_RGB[pIdx]!;
      const bg = ABYSS_BIO_RGB[pIdx + 1]!;
      const bb = ABYSS_BIO_RGB[pIdx + 2]!;
      const w = 1.05 + hashDet(seedA, seedB, 41) * 0.72;
      const h = 1.18 + hashDet(seedA, seedB, 53) * 0.92;
      // Soft radial teal/cyan bioluminescent pool illuminating dark surrounding basalt rim
      this.pushPrimQuad(x, topY - h * 0.38, w * 3.2, h * 2.7, 0, br, bg, bb, 0.24, PARTICLE_ORB);
      this.pushPrimQuad(x, topY + 0.08, w * 2.2, 0.65, 0, br, bg, bb, 0.18, PARTICLE_ORB);
      const mode = r > 0.58 ? PARTICLE_SPONGE : PARTICLE_CORAL;
      this.pushPrimQuad(x, topY - h * 0.44, w, h, 0, br, bg, bb, 0.95, mode);
      return;
    }

    if (r < 0.16) return;
    const scale = 0.85 + hashDet(seedA, seedB, 61) * 0.68;
    const dim = isMedium ? 0.78 : 1.0;
    if (r < 0.72) {
      // Vibrant magenta, violet, coral-orange, emerald, or peach-gold branching reef coral fan
      const pIdx = Math.floor(hashDet(seedA, seedB, 73) * 5) * 3;
      const cr = CORAL_RGB[pIdx]! * dim;
      const cg = CORAL_RGB[pIdx + 1]! * dim;
      const cb = CORAL_RGB[pIdx + 2]! * dim;
      const w = 1.24 * scale;
      const h = 1.28 * scale;
      // Grounding warm bounce shadow directly under coral stem
      this.pushPrimQuad(x, topY + 0.02, w * 0.85, 0.26, 0, 0.04, 0.10, 0.16, 0.42, PARTICLE_ORB);
      this.pushPrimQuad(x, topY - h * 0.46, w, h, 0, cr, cg, cb, 0.96, PARTICLE_CORAL);
    } else {
      // Swaying emerald-jade kelp ribbon tuft anchored along sunlit terrace rim
      const w = 1.18 * scale;
      const h = 1.72 * scale;
      this.pushPrimQuad(x, topY - h * 0.46, w, h, 0, 0.12 * dim, 0.78 * dim, 0.52 * dim, 0.94, PARTICLE_KELP);
    }
  }

  private renderSculptedRockTerraces(
    worldHalf: number,
    maxDepth: number,
    drawCamX: number,
    drawCamY: number,
    t: number,
    obstacles: readonly RenderObstacleBox[],
  ): void {
    const viewL = drawCamX - this.halfW - 2.5;
    const viewR = drawCamX + this.halfW + 2.5;
    const viewT = drawCamY - this.halfH - 3.5;
    const viewB = drawCamY + this.halfH + 3.0;

    // 1. Sculpted stepped outer west & east Blue Hole boundary canyon walls
    const rowH = 3.0;
    const rStart = Math.max(0, Math.floor(viewT / rowH) - 1);
    const rEnd = Math.ceil(viewB / rowH) + 1;
    for (let row = rStart; row <= rEnd; row++) {
      const cy = row * rowH + rowH * 0.5;
      if (cy > maxDepth + 4) continue;
      const isDeep = cy >= 128;
      const isMed = cy >= 50 && !isDeep;
      const rr = isDeep ? 0.055 : isMed ? 0.12 : 0.20;
      const rg = isDeep ? 0.084 : isMed ? 0.24 : 0.36;
      const rb = isDeep ? 0.172 : isMed ? 0.36 : 0.44;
      for (let side = -1; side <= 1; side += 2) {
        const edgeX = side * worldHalf;
        if (side === -1 && edgeX < viewL - 2) continue;
        if (side === 1 && edgeX > viewR + 2) continue;
        const jut = hashDet(row, side + 3, 11) * 0.65;
        const innerX = edgeX + side * (1.85 - jut);
        // Deep unified backing rock fill
        this.pushPrimQuad(edgeX + side * 2.8, cy, 5.6, rowH + 0.35, 0, rr * 0.62, rg * 0.66, rb * 0.72, 1.0, PARTICLE_SOLID);
        // Chunky overlapping beveled vertical terrace block
        this.pushPrimQuad(innerX, cy, 4.1, rowH + 0.65, 0, rr, rg, rb, 1.0, PARTICLE_ROCK);
        // Occasional sunlit stepped rim ledge & coral sprig along jutting canyon ribs
        if (jut > 0.34) {
          const capX = edgeX - side * (jut * 0.35);
          const capY = cy - rowH * 0.44;
          const capR = isDeep ? 0.11 : isMed ? 0.28 : 0.62;
          const capG = isDeep ? 0.24 : isMed ? 0.56 : 0.78;
          const capB = isDeep ? 0.38 : isMed ? 0.66 : 0.68;
          this.pushPrimQuad(capX, capY, 1.65, 0.38, 0, capR, capG, capB, 0.96, PARTICLE_CAPSULE);
          this.pushLedgeFlora(capX, capY - 0.10, row * 7, side + 5, isDeep, isMed);
        }
      }
    }

    // 2. Unified deep rock backing pass across all visible interior obstacles (kills stacked brick seam stripes!)
    for (let i = 0; i < obstacles.length; i++) {
      const ob = obstacles[i]!;
      if (ob.y + ob.height < viewT || ob.y > viewB || ob.x + ob.width < viewL || ob.x > viewR) continue;
      const isDeep = ob.y >= 126 || ob.zoneId === "abyssal_depths";
      const isMed = (ob.y >= 50 || ob.zoneId === "twilight_kelp") && !isDeep;
      const br = isDeep ? 0.036 : isMed ? 0.075 : 0.125;
      const bg = isDeep ? 0.056 : isMed ? 0.165 : 0.255;
      const bb = isDeep ? 0.124 : isMed ? 0.265 : 0.340;
      const midX = ob.x + ob.width * 0.5;
      const topBlocked = isPointBlocked(midX, ob.y - 0.18, ob.id, obstacles);
      const botBlocked = isPointBlocked(midX, ob.y + ob.height + 0.18, ob.id, obstacles);
      const padT = topBlocked ? 0.18 : 0.0;
      const padB = botBlocked ? 0.18 : 0.0;
      // Soft atmospheric depth shadow halo behind the terrace slab for crisp 2.5D separation
      this.pushPrimQuad(midX, ob.y + ob.height * 0.5 + 0.28, ob.width + 0.55, ob.height + 0.62, 0, 0.01, 0.04, 0.10, isDeep ? 0.56 : 0.30, PARTICLE_CAPSULE);
      // Unified interior dark stone core
      this.pushPrimQuad(
        midX,
        ob.y - padT + (ob.height + padT + padB) * 0.5,
        ob.width + 0.08,
        ob.height + padT + padB,
        0,
        br,
        bg,
        bb,
        1.0,
        PARTICLE_SOLID,
      );
    }

    // 3. Sculpted chunky 2.5D beveled limestone/basalt strata slabs & jutting shoulder boulders
    for (let i = 0; i < obstacles.length; i++) {
      const ob = obstacles[i]!;
      if (ob.y + ob.height < viewT || ob.y > viewB || ob.x + ob.width < viewL || ob.x > viewR) continue;
      const isDeep = ob.y >= 126 || ob.zoneId === "abyssal_depths";
      const isMed = (ob.y >= 50 || ob.zoneId === "twilight_kelp") && !isDeep;
      const kindShade = ob.kind === "overhang" ? 0.88 : ob.kind === "pillar" ? 0.84 : 1.0;
      const baseR = (isDeep ? 0.062 : isMed ? 0.125 : 0.225) * kindShade;
      const baseG = (isDeep ? 0.094 : isMed ? 0.260 : 0.395) * kindShade;
      const baseB = (isDeep ? 0.192 : isMed ? 0.380 : 0.465) * kindShade;

      const cols = Math.max(1, Math.round(ob.width / 3.4));
      const rows = Math.max(1, Math.round(ob.height / 2.6));
      const cw = ob.width / cols;
      const ch = ob.height / rows;
      for (let r = 0; r < rows; r++) {
        const sy = ob.y + (r + 0.5) * ch;
        const depthDark = lerp(1.04, 0.78, rows > 1 ? r / (rows - 1) : 0.2);
        for (let c = 0; c < cols; c++) {
          const sx = ob.x + (c + 0.5) * cw;
          if (sx + cw < viewL || sx - cw > viewR) continue;
          const v = 0.90 + hashDet(ob.id, c, r) * 0.20;
          const ox = (hashDet(ob.id, c + 19, r) - 0.5) * 0.26;
          const oy = (hashDet(ob.id, c, r + 31) - 0.5) * 0.18;
          this.pushPrimQuad(
            sx + ox,
            sy + oy,
            cw + 0.48,
            ch + 0.44,
            0,
            baseR * v * depthDark,
            baseG * v * depthDark,
            baseB * v * depthDark,
            0.98,
            PARTICLE_ROCK,
          );
        }

        // Organically staggered beveled rock shoulder boulders along exposed vertical left/right cliff drops
        if (!isPointBlocked(ob.x - 0.20, sy, ob.id, obstacles) && ob.x > viewL) {
          const jut = 0.16 + hashDet(ob.id, r, 71) * 0.42;
          const bx = ob.x + 0.34 - jut * 0.5;
          this.pushPrimQuad(bx, sy, 1.38 + jut, ch * 0.94, 0, baseR * 1.12, baseG * 1.12, baseB * 1.10, 0.99, PARTICLE_ROCK);
          if (r === 0 && !isPointBlocked(ob.x + 0.18, ob.y - 0.18, ob.id, obstacles)) {
            this.pushLedgeFlora(bx - 0.12, ob.y - 0.10, ob.id * 19 + r, 7, isDeep, isMed);
          }
        }
        if (!isPointBlocked(ob.x + ob.width + 0.20, sy, ob.id, obstacles) && ob.x + ob.width < viewR) {
          const jut = 0.16 + hashDet(ob.id, r, 89) * 0.42;
          const bx = ob.x + ob.width - 0.34 + jut * 0.5;
          this.pushPrimQuad(bx, sy, 1.38 + jut, ch * 0.94, 0, baseR * 0.92, baseG * 0.95, baseB * 1.0, 0.99, PARTICLE_ROCK);
          if (r === 0 && !isPointBlocked(ob.x + ob.width - 0.18, ob.y - 0.18, ob.id, obstacles)) {
            this.pushLedgeFlora(bx + 0.12, ob.y - 0.10, ob.id * 23 + r, 11, isDeep, isMed);
          }
        }
      }

      // Cool recessed cast shadow tucked beneath exposed overhangs
      const botSegs = Math.max(1, Math.round(ob.width / 2.2));
      const bsw = ob.width / botSegs;
      for (let s = 0; s < botSegs; s++) {
        const bx = ob.x + (s + 0.5) * bsw;
        if (bx < viewL || bx > viewR) continue;
        if (isPointBlocked(bx, ob.y + ob.height + 0.18, ob.id, obstacles)) continue;
        this.pushPrimQuad(bx, ob.y + ob.height - 0.18, bsw + 0.24, 0.44, 0, baseR * 0.44, baseG * 0.48, baseB * 0.58, 0.85, PARTICLE_CAPSULE);
        this.pushPrimQuad(bx, ob.y + ob.height + 0.34, bsw + 0.18, 0.72, 0, 0.01, 0.04, 0.11, isDeep ? 0.52 : 0.28, PARTICLE_GRAD_V);
      }

      // 4. Exposed 2.5D sunlit beveled top cap ledge slabs + warm caustic shimmer + lush swaying coral/kelp/tube sponges
      const topSegs = Math.max(1, Math.round(ob.width / 1.75));
      const tsw = ob.width / topSegs;
      for (let s = 0; s < topSegs; s++) {
        const tx = ob.x + (s + 0.5) * tsw;
        if (tx < viewL || tx > viewR) continue;
        if (isPointBlocked(tx, ob.y - 0.18, ob.id, obstacles)) continue;
        const leftOpen = s === 0 && !isPointBlocked(ob.x - 0.18, ob.y - 0.12, ob.id, obstacles);
        const rightOpen = s === topSegs - 1 && !isPointBlocked(ob.x + ob.width + 0.18, ob.y - 0.12, ob.id, obstacles);
        const capW = tsw + 0.34 + (leftOpen ? 0.18 : 0) + (rightOpen ? 0.18 : 0);
        const capShift = (rightOpen ? 0.09 : 0) - (leftOpen ? 0.09 : 0);
        const jitterY = (hashDet(ob.id, s, 103) - 0.5) * 0.10;
        const capY = ob.y + 0.06 + jitterY;

        // Soft shadow lip directly beneath the protruding 2.5D top shelf rim
        this.pushPrimQuad(tx + capShift, capY + 0.36, capW, 0.50, 0, 0.02, 0.07, 0.14, 0.54, PARTICLE_GRAD_V);
        if (isDeep) {
          // Dark monolithic abyssal terrace crown kissed by subtle bioluminescent slate-teal rim bounce
          this.pushPrimQuad(tx + capShift, capY + 0.02, capW, 0.56, 0, 0.085, 0.135, 0.255, 0.99, PARTICLE_CAPSULE);
          this.pushPrimQuad(tx + capShift, capY - 0.13, capW * 0.92, 0.16, 0, 0.14, 0.58, 0.66, 0.44, PARTICLE_CAPSULE);
        } else if (isMed) {
          // Cool twilight cerulean-teal beveled limestone shelf top
          this.pushPrimQuad(tx + capShift, capY + 0.03, capW, 0.58, 0, 0.21, 0.45, 0.55, 0.99, PARTICLE_CAPSULE);
          this.pushPrimQuad(tx + capShift, capY - 0.12, capW * 0.92, 0.22, 0, 0.38, 0.72, 0.79, 0.86, PARTICLE_CAPSULE);
          const shim = 0.5 + 0.5 * Math.sin(t * 2.1 + tx * 0.95);
          this.pushPrimQuad(tx + capShift, capY - 0.16, capW * 0.82, 0.16, 0, 0.62, 0.96, 1.0, 0.24 + shim * 0.24, PARTICLE_ORB);
        } else {
          // Sun-drenched warm limestone-sandstone 2.5D top ledge terrace with golden caustic shimmer
          this.pushPrimQuad(tx + capShift, capY + 0.05, capW, 0.62, 0, 0.44, 0.64, 0.56, 0.99, PARTICLE_CAPSULE);
          this.pushPrimQuad(tx + capShift, capY - 0.12, capW * 0.94, 0.28, 0, 0.76, 0.86, 0.66, 0.95, PARTICLE_CAPSULE);
          const shim = 0.5 + 0.5 * Math.sin(t * 2.6 + tx * 1.15);
          this.pushPrimQuad(tx + capShift, capY - 0.18, capW * 0.88, 0.22, 0, 0.98, 1.0, 0.82, 0.42 + shim * 0.34, PARTICLE_ORB);
        }

        // Swaying shader-space vibrant corals, emerald kelp, or abyssal bioluminescent tube sponges
        const floraX = tx + (hashDet(ob.id, s, 127) - 0.5) * (tsw * 0.45);
        this.pushLedgeFlora(floraX, capY - 0.14, ob.id * 13 + s, Math.round(ob.y), isDeep, isMed);
      }
    }
  }

  private renderIzakayaLayered(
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
    const rightHoodX = Math.max(9.65, trashX - 0.55);
    const displayX = Math.max(9.35, trashX - 0.85);

    // ---- LAYER 1: Back architectural primitives (behind characters & counter) ----
    const pBackStart = this.primCount;

    // Upper floating walnut bottle shelves positioned cleanly clear of hanging chochin paper lanterns
    this.pushBottleRow(UPPER_BOTTLES_LEFT, -1.92, -11.42, -5.98);
    this.pushBottleRow(UPPER_BOTTLES_RIGHT, -3.26, 5.38, 7.64);

    // Retro glowing neon OPEN sign suspended cleanly below the hanging amber lantern above the drink zone
    this.pushNeonOpenSign(-4.74, -2.36, t * animScale, sushi ? sushi.isOpen : true);

    // Sleek companion brushed stainless exhaust canopy bolted flush beneath veranda fascia over Chef Kuro's pass
    this.pushStainlessHood(passX, -3.72, -2.58, 2.20, 3.40);

    // Prominent brushed stainless steel kitchen exhaust hood bolted flush beneath fascia on the right side
    this.pushStainlessHood(rightHoodX, -3.72, -2.36, 2.15, 3.35);

    // Soft downward radial warm amber lantern wash columns grazing behind diners
    const lanternSpacing = 4.35;
    for (let li = -3; li <= 3; li++) {
      const lx = li * lanternSpacing + this.camX * 0.22;
      const pulse = 0.94 + 0.06 * Math.sin(t * 4.2 + li * 2.4);
      this.pushPrimQuad(lx, -1.15, 3.85, 5.1, 0, 1.0, 0.64, 0.24, 0.11 * pulse, PARTICLE_ORB);
    }

    // Warm golden backlight glow halo framing Chef Kuro's pass
    this.pushPrimQuad(passX, -0.35, 4.2, 3.4, 0, 1.0, 0.74, 0.34, 0.19, PARTICLE_ORB);

    // Crisp sunny-yellow cushioned wooden bar stools properly layered behind seated customers
    if (sushi) {
      for (let i = 0; i < sushi.seats.length; i++) {
        const sx = sushi.seats[i]!.x;
        // Curved warm oak backrest crest & twin slender spindles peeking cleanly behind empty seats
        this.pushPrimQuad(sx - 0.36, -0.02, 0.11, 0.74, 0, 0.30, 0.16, 0.08, 0.94, PARTICLE_SOLID);
        this.pushPrimQuad(sx + 0.36, -0.02, 0.11, 0.74, 0, 0.30, 0.16, 0.08, 0.94, PARTICLE_SOLID);
        this.pushPrimQuad(sx, -0.38, 1.24, 0.26, 0, 0.42, 0.22, 0.10, 0.96, PARTICLE_CAPSULE);
        this.pushPrimQuad(sx, -0.45, 1.12, 0.07, 0, 0.86, 0.56, 0.26, 0.62, PARTICLE_SOLID);
        // Thick crisp golden-yellow stitched bar stool seat cushion peeking wide on both sides of guests
        this.pushPrimQuad(sx, 0.40, 1.56, 0.44, 0, 0.76, 0.46, 0.06, 0.99, PARTICLE_CAPSULE);
        this.pushPrimQuad(sx, 0.30, 1.52, 0.34, 0, 1.00, 0.85, 0.20, 0.99, PARTICLE_CAPSULE);
        this.pushPrimQuad(sx, 0.20, 1.26, 0.11, 0, 1.00, 0.97, 0.68, 0.78, PARTICLE_CAPSULE);
      }
    }
    this.recordLayer(LAYER_PRIM, pBackStart, this.primCount);

    // ---- LAYER 2: Mid sprites (Chef Kuro, staff, guests, hinoki counter tiles) ----
    const sMidStart = this.spriteCount;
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
    this.pushSprite(
      passX,
      -0.02,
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
      for (let i = 0; i < sushi.kitchenStaff.length; i++) {
        const ks = sushi.kitchenStaff[i]!;
        this.pushSprite(
          ks.x,
          0.02,
          2.25,
          2.76,
          this.getFrame("sushi_chef_work", Math.floor(t * (ks.task === "cook" ? 9.5 : 2.4) * animScale + i * 2)),
          false,
          0,
          0.92,
          0.96,
          1.0,
          1,
          0,
          0,
        );
      }
      for (let i = 0; i < sushi.customers.length; i++) {
        const c = sushi.customers[i]!;
        const pc = prevSushi ? this.findPrevCustomer(prevSushi.customers, c.id) : null;
        const cx = pc ? lerp(pc.x, c.x, alpha) : c.x;
        const walking = c.state === "entering" || c.state === "leaving_happy" || c.state === "leaving_angry";
        const eating = c.state === "eating";
        const waitFrac = c.maxWaitSec > 0 ? Math.max(0, Math.min(1, 1 - c.stateTimerSec / c.maxWaitSec)) : 1;
        const impatient = (c.state === "waiting_drink" || c.state === "waiting_food") && waitFrac < 0.32;
        const spriteKey = c.archetypeId === "guest_b" ? "sushi_guest_b" : "sushi_guest_a";
        const rate = walking ? 8.5 : eating ? 6.0 : 2.1;
        const flip = c.state === "leaving_happy" || c.state === "leaving_angry";
        const bobY = walking
          ? Math.abs(Math.sin(t * 11 * animScale + c.id)) * -0.16
          : eating
            ? Math.sin(t * 8 * animScale + c.id) * -0.05
            : 0;
        const flash = impatient ? -(0.18 + 0.24 * (0.5 + 0.5 * Math.sin(t * 14))) : 0;
        this.pushSprite(
          cx,
          -0.02 + bobY,
          2.12,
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

    // Continuous varnished hinoki cypress bar counter spanning dining deck
    const tileW = 2.04;
    const tileH = 2.04;
    const counterY = 1.48;
    for (let idx = 0; idx < 13; idx++) {
      const tx = -12.2 + idx * tileW;
      this.pushSprite(tx, counterY, tileW + 0.04, tileH, this.getFrame("sushi_counter_tile", idx % 2), false, 0, 1, 0.96, 0.90, 1, 0, 0);
    }
    this.recordLayer(LAYER_SPRITE, sMidStart, this.spriteCount);

    // ---- LAYER 3: Counter wood-slat trim, overhead rim light, lit sushi display case interior & station cue halos ----
    const pCounterStart = this.primCount;

    // Rich vertical wood-slat depth ribbing + warm amber pooled lantern sheen sweeping down bar front
    for (let sx = -12.4; sx <= 12.4; sx += 0.64) {
      this.pushPrimQuad(sx, 1.66, 0.09, 1.44, 0, 0.14, 0.06, 0.025, 0.42, PARTICLE_SOLID);
      this.pushPrimQuad(sx + 0.12, 1.66, 0.08, 1.44, 0, 0.88, 0.56, 0.26, 0.10, PARTICLE_SOLID);
    }
    for (let li = -3; li <= 3; li++) {
      const lx = li * lanternSpacing + this.camX * 0.22;
      this.pushPrimQuad(lx, 1.62, 2.75, 1.52, 0, 1.0, 0.68, 0.24, 0.18, PARTICLE_ORB);
      this.pushPrimQuad(lx, 0.56, 2.65, 0.24, 0, 1.0, 0.92, 0.58, 0.36, PARTICLE_ORB);
    }
    // Deep recessed overhang shadow band beneath cypress slab lip
    this.pushPrimQuad(0, 1.06, 26.8, 0.36, 0, 0.05, 0.02, 0.008, 0.58, PARTICLE_GRAD_V);
    // Warm sunlit honey-hinoki beveled counter lip & gleaming overhead rim light line
    this.pushPrimQuad(0, 0.54, 26.8, 0.14, 0, 0.96, 0.76, 0.44, 0.44, PARTICLE_SOLID);
    this.pushPrimQuad(0, 0.49, 26.8, 0.055, 0, 1.0, 0.95, 0.76, 0.78, PARTICLE_SOLID);
    this.pushPrimQuad(0, 0.86, 26.8, 0.06, 0, 0.20, 0.095, 0.04, 0.76, PARTICLE_SOLID);
    // Polished brushed-brass footrest rail running along lower bar kickboard + iron mounting brackets
    this.pushPrimQuad(0, 2.40, 26.6, 0.12, 0, 0.86, 0.66, 0.28, 0.92, PARTICLE_SOLID);
    this.pushPrimQuad(0, 2.36, 26.6, 0.04, 0, 1.0, 0.94, 0.66, 0.86, PARTICLE_SOLID);
    for (let bx = -10.0; bx <= 10.0; bx += 4.0) {
      this.pushPrimQuad(bx, 2.44, 0.14, 0.20, 0, 0.18, 0.12, 0.08, 0.95, PARTICLE_SOLID);
    }
    // Grounding soft counter shadow onto varnished walnut plank floor
    this.pushPrimQuad(0, 2.74, 26.8, 0.56, 0, 0.02, 0.01, 0.004, 0.58, PARTICLE_GRAD_V);
    // Golden lacquer runner mat marking Chef Kuro's kitchen pass
    this.pushPrimQuad(passX, 0.62, 3.05, 0.22, 0, 0.98, 0.74, 0.22, 0.82, PARTICLE_CAPSULE);

    // Lit refrigerated glass sushi display case (neta-bako) anchored cleanly on the right end of the bar
    const caseW = 2.42;
    const caseH = 0.88;
    const caseY = 0.08;
    this.pushPrimQuad(displayX, caseY, caseW + 0.95, caseH + 0.85, 0, 1.0, 0.94, 0.76, 0.28, PARTICLE_ORB);
    // Dark stainless steel lower compressor base plinth
    this.pushPrimQuad(displayX, caseY + 0.36, caseW + 0.10, 0.24, 0, 0.26, 0.31, 0.37, 0.98, PARTICLE_SOLID);
    this.pushPrimQuad(displayX, caseY + 0.26, caseW + 0.08, 0.05, 0, 0.78, 0.85, 0.92, 0.86, PARTICLE_SOLID);
    // Bright crisp chilled illuminated glass case backdrop interior
    this.pushPrimQuad(displayX, caseY - 0.03, caseW - 0.10, caseH - 0.26, 0, 0.86, 0.94, 0.98, 0.34, PARTICLE_SOLID);
    this.pushPrimQuad(displayX, caseY - 0.22, caseW - 0.16, 0.28, 0, 1.0, 0.97, 0.84, 0.56, PARTICLE_GRAD_V);
    // Pale cedar chilled neta display platter lined with vibrant fresh sashimi cuts
    this.pushPrimQuad(displayX, caseY + 0.19, caseW - 0.22, 0.11, 0, 0.88, 0.72, 0.46, 0.98, PARTICLE_SOLID);
    for (let ni = 0; ni < NETA_CUTS.length; ni += 6) {
      const nx = displayX + NETA_CUTS[ni]!;
      const nw = NETA_CUTS[ni + 1]!;
      const nh = NETA_CUTS[ni + 2]!;
      this.pushPrimQuad(nx, caseY + 0.09, nw, nh, 0, NETA_CUTS[ni + 3]!, NETA_CUTS[ni + 4]!, NETA_CUTS[ni + 5]!, 0.98, PARTICLE_CAPSULE);
      this.pushPrimQuad(nx, caseY + 0.03, nw * 0.72, 0.04, 0, 1.0, 0.98, 0.94, 0.58, PARTICLE_SOLID);
    }
    // Side brushed stainless frame caps + warm internal LED top light bar
    this.pushPrimQuad(displayX - caseW * 0.5, caseY - 0.02, 0.11, caseH, 0, 0.58, 0.65, 0.74, 0.98, PARTICLE_SOLID);
    this.pushPrimQuad(displayX + caseW * 0.5, caseY - 0.02, 0.11, caseH, 0, 0.48, 0.55, 0.64, 0.98, PARTICLE_SOLID);
    this.pushPrimQuad(displayX, caseY - caseH * 0.5 + 0.06, caseW + 0.10, 0.12, 0, 0.72, 0.79, 0.88, 0.98, PARTICLE_SOLID);
    this.pushPrimQuad(displayX, caseY - caseH * 0.5 + 0.14, caseW - 0.18, 0.06, 0, 1.0, 0.98, 0.86, 0.98, PARTICLE_SOLID);

    // Compact wooden dish-scrap hamper tucked neatly beside the right bar edge
    this.pushPrimQuad(trashX + 0.25, 0.42, 0.96, 0.64, 0, 0.24, 0.13, 0.08, 0.96, PARTICLE_CAPSULE);
    this.pushPrimQuad(trashX + 0.25, 0.14, 1.08, 0.14, 0, 0.82, 0.60, 0.30, 0.96, PARTICLE_SOLID);

    // Station highlight aura beacons (behind station sprites so pixel art stays razor crisp!)
    const wasabiUrgent = sushi !== null && (sushi.wasabiCharges <= 0 || sushi.wasabiLowWarning);
    const grindingNow = sushi !== null && sushi.activeQte?.kind === "grate_wasabi";
    if (wasabiUrgent || grindingNow) {
      const pulse = 0.55 + 0.45 * Math.sin(t * 10 * animScale);
      const empty = sushi !== null && sushi.wasabiCharges <= 0;
      this.pushPrimQuad(wasabiX, 0.06, 2.9, 2.6, 0, empty ? 1.0 : 0.34, empty ? 0.24 : 0.96, empty ? 0.24 : 0.42, 0.26 + pulse * 0.24, PARTICLE_ORB);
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
      this.pushPrimQuad(drinkX, -0.05, 2.8, 2.8, 0, 0.28, 0.94, 0.58, 0.22 + pulse * 0.2, PARTICLE_ORB);
    }
    if (sushi) {
      for (let i = 0; i < sushi.passPlates.length; i++) {
        this.pushPrimQuad(passX - 0.95 + i * 0.68, 0.28, 1.35, 1.0, 0, 1.0, 0.86, 0.42, 0.24, PARTICLE_ORB);
      }
      for (let i = 0; i < sushi.seats.length; i++) {
        const seat = sushi.seats[i]!;
        if (seat.hasTrash) {
          this.pushPrimQuad(seat.x, 0.26, 1.45, 0.92, 0, 0.42, 0.90, 1.0, 0.22, PARTICLE_ORB);
        }
      }
      const sx = prevSushi ? lerp(prevSushi.server.x, sushi.server.x, alpha) : sushi.server.x;
      this.pushPrimQuad(sx, 3.50, 2.35, 0.58, 0, 0.02, 0.01, 0.005, 0.64, PARTICLE_ORB);
    }
    this.recordLayer(LAYER_PRIM, pCounterStart, this.primCount);

    // ---- LAYER 4: Foreground sprites (stations, plates, hall staff, diver-server, tray) ----
    const sForeStart = this.spriteCount;
    this.pushSprite(
      wasabiX,
      0.08,
      2.02,
      1.82,
      this.getFrame("sushi_wasabi_station", grindingNow ? Math.floor(t * 14) % 2 : 0),
      false,
      0,
      1,
      1,
      1,
      1,
      wasabiBlocked ? -0.3 : 0,
      0,
    );
    this.pushSprite(
      drinkX,
      -0.08,
      1.78,
      2.18,
      this.getFrame("sushi_tea_dispenser", teaWanted || pouringNow ? 1 : 0),
      false,
      0,
      1,
      1,
      1,
      1,
      0,
      0,
    );
    this.pushSprite(drinkX + 1.48, -0.05, 1.45, 1.78, this.getFrame("sushi_beer_tap", 0), false, 0, 0.94, 0.92, 0.88, 0.98, 0, 0);
    if (sushi && sushi.server.tray.length > 0) {
      this.pushSprite(trashX + 0.25, -0.18, 0.88, 0.54, this.getFrame("sushi_trash_plate", 0), false, 0, 1, 0.92, 0.88, 0.88, 0, 0);
    }

    if (sushi) {
      for (let i = 0; i < sushi.passPlates.length; i++) {
        const plate = sushi.passPlates[i]!;
        const desc = RECIPE_PLATE_MAP[plate.recipeId] ?? DEFAULT_PLATE_DESC;
        this.pushSprite(passX - 0.95 + i * 0.68, 0.28, desc.w, desc.h, this.getFrame(desc.key, desc.frame), false, 0, 1, 1, 1, 1, 0, 0);
      }
      for (let i = 0; i < sushi.customers.length; i++) {
        const c = sushi.customers[i]!;
        if (c.drinkServedGrade && (c.state === "ordering" || c.state === "waiting_food" || c.state === "eating")) {
          this.pushSprite(c.x + 0.54, 0.24, 0.54, 0.62, this.getFrame("sushi_cup_tea", 0), false, 0, 1, 1, 1, 1, 0, 0);
        }
        if (c.state === "eating" && c.orderedRecipeId) {
          const desc = RECIPE_PLATE_MAP[c.orderedRecipeId] ?? DEFAULT_PLATE_DESC;
          this.pushSprite(c.x - 0.1, 0.30, desc.w * 0.92, desc.h * 0.92, this.getFrame(desc.key, desc.frame), false, 0, 1, 1, 1, 1, 0, 0);
        }
      }
      for (let i = 0; i < sushi.seats.length; i++) {
        const seat = sushi.seats[i]!;
        if (!seat.hasTrash) continue;
        this.pushSprite(seat.x, 0.28, 1.08, 0.68, this.getFrame("sushi_trash_plate", 0), false, 0, 1, 1, 1, 1, 0, 0);
      }
      for (let i = 0; i < sushi.hallStaff.length; i++) {
        const hs = sushi.hallStaff[i]!;
        this.pushSprite(
          hs.x,
          1.96,
          2.12,
          2.84,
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
      const sy = 2.02;
      const mode = sushi.server.moveMode;
      const sKey =
        mode === "sprint"
          ? "sushi_server_sprint"
          : mode === "walk" || mode === "exhausted"
            ? "sushi_server_walk"
            : "sushi_server_idle";
      const sW = mode === "sprint" ? 2.66 : 2.38;
      const sH = 3.16;
      const sRate = mode === "sprint" ? 13.5 : mode === "walk" ? 8.5 : mode === "exhausted" ? 4.2 : 3.2;
      const flip = sushi.server.facing === -1;
      const sFlash = mode === "exhausted" ? -(0.2 + 0.15 * Math.sin(t * 10)) : 0;
      this.pushSprite(sx, sy, sW, sH, this.getFrame(sKey, Math.floor(t * sRate * animScale)), flip, 0, 1, 1, 1, 1, sFlash, 0);

      const handX = sx + sushi.server.facing * (mode === "sprint" ? 0.96 : 0.76);
      for (let i = 0; i < sushi.server.tray.length; i++) {
        const item = sushi.server.tray[i]!;
        const py = sy - 0.18 - i * 0.56;
        const desc = RECIPE_PLATE_MAP[item.recipeOrDrinkId] ?? DEFAULT_PLATE_DESC;
        this.pushSprite(handX, py, desc.w, desc.h, this.getFrame(desc.key, desc.frame), false, 0, 1, 1, 1, 1, 0, 0);
      }
    }
    this.recordLayer(LAYER_SPRITE, sForeStart, this.spriteCount);

    // ---- LAYER 5: Display glass reflection sheen, diegetic plaques/bars & pooled izakaya steam/spark VFX ----
    const pForeStart = this.primCount;
    // Glossy diagonal specular glass glint reflections sweeping across right sushi display case
    this.pushPrimQuad(displayX - 0.52, caseY - 0.04, 0.24, 0.62, 0.36, 0.94, 0.99, 1.0, 0.32, PARTICLE_SOLID);
    this.pushPrimQuad(displayX - 0.20, caseY - 0.04, 0.09, 0.62, 0.36, 1.0, 1.0, 1.0, 0.36, PARTICLE_SOLID);
    this.pushPrimQuad(displayX + 0.56, caseY - 0.04, 0.16, 0.62, 0.36, 0.94, 0.99, 1.0, 0.24, PARTICLE_SOLID);

    if (sushi) {
      const wasabiRatio = sushi.wasabiCharges / Math.max(1, sushi.maxWasabiCharges);
      const wr = wasabiRatio <= 0 ? 0.98 : wasabiRatio <= 0.25 ? 0.98 : 0.28;
      const wg = wasabiRatio <= 0 ? 0.22 : wasabiRatio <= 0.25 ? 0.72 : 0.92;
      const wb = wasabiRatio <= 0 ? 0.26 : wasabiRatio <= 0.25 ? 0.2 : 0.42;
      this.pushBar(wasabiX, -1.16, 1.92, 0.24, Math.max(wasabiRatio > 0 ? 0.05 : 0, wasabiRatio), wr, wg, wb);

      for (let i = 0; i < sushi.cookingSlots.length; i++) {
        const cs = sushi.cookingSlots[i]!;
        if (!cs.recipeId) continue;
        const frac = cs.durationSec > 0 ? Math.min(1, cs.progressSec / cs.durationSec) : 0;
        const stalled = sushi.wasabiCharges <= 0 && frac >= 0.99;
        this.pushBar(passX, -1.78 - i * 0.42, 2.05, 0.23, frac, stalled ? 0.98 : 1.0, stalled ? 0.24 : 0.80, stalled ? 0.24 : 0.22);
      }

      for (let i = 0; i < sushi.seats.length; i++) {
        const seat = sushi.seats[i]!;
        if (seat.hasTrash && seat.cleanProgressSec > 0.01) {
          this.pushBar(seat.x, -0.35, 1.38, 0.2, seat.cleanProgressSec / 0.85, 0.26, 0.92, 1.0);
        }
      }

      for (let i = 0; i < sushi.customers.length; i++) {
        const c = sushi.customers[i]!;
        const pc = prevSushi ? this.findPrevCustomer(prevSushi.customers, c.id) : null;
        const cx = pc ? lerp(pc.x, c.x, alpha) : c.x;
        const waitFrac = c.maxWaitSec > 0 ? Math.max(0, Math.min(1, 1 - c.stateTimerSec / c.maxWaitSec)) : 1;
        if (c.state === "waiting_drink" || c.state === "waiting_food") {
          const by = -2.18 + Math.sin(t * 3.4 * animScale + c.id) * 0.06;
          this.pushPrimQuad(cx, by + 0.06, 1.68, 1.34, 0, 0.02, 0.01, 0.03, 0.36, PARTICLE_CAPSULE);
          this.pushPrimQuad(cx, by, 1.60, 1.26, 0, 0.99, 0.93, 0.78, 0.96, PARTICLE_CAPSULE);
          this.pushPrimQuad(cx, by, 1.44, 1.10, 0, 0.13, 0.085, 0.06, 0.95, PARTICLE_SOLID);
          this.pushPrimQuad(cx, by + 0.66, 0.26, 0.22, Math.PI * 0.25, 0.99, 0.93, 0.78, 0.96, PARTICLE_SOLID);
          const pr = waitFrac > 0.55 ? 0.22 : waitFrac > 0.28 ? 0.98 : 0.96;
          const pg = waitFrac > 0.55 ? 0.90 : waitFrac > 0.28 ? 0.76 : 0.24;
          const pb = waitFrac > 0.55 ? 0.50 : waitFrac > 0.28 ? 0.18 : 0.28;
          this.pushBar(cx, by - 0.80, 1.46, 0.2, waitFrac, pr, pg, pb);
        } else if (c.state === "eating") {
          const eatFrac = Math.max(0, Math.min(1, c.stateTimerSec / 3.6));
          this.pushBar(cx, -1.68, 1.22, 0.15, eatFrac, 0.98, 0.84, 0.30);
        }
      }

      const sx = prevSushi ? lerp(prevSushi.server.x, sushi.server.x, alpha) : sushi.server.x;
      const mode = sushi.server.moveMode;
      const stamRatio = sushi.server.stamina / Math.max(1, sushi.server.maxStamina);
      if (sushi.isOpen && (stamRatio < 0.99 || mode === "exhausted")) {
        const sr = mode === "exhausted" ? 0.98 : stamRatio < 0.3 ? 0.98 : 0.24;
        const sg = mode === "exhausted" ? 0.24 : stamRatio < 0.3 ? 0.72 : 0.88;
        const sb = mode === "exhausted" ? 0.30 : stamRatio < 0.3 ? 0.18 : 1.0;
        this.pushBar(sx, 3.88, 2.05, 0.22, stamRatio, sr, sg, sb);
      }
    }
    this.emitPooledParticles();
    this.recordLayer(LAYER_PRIM, pForeStart, this.primCount);

    // ---- LAYER 6: Top order-bubble icons above primitive plaques ----
    if (sushi) {
      const sTopStart = this.spriteCount;
      for (let i = 0; i < sushi.customers.length; i++) {
        const c = sushi.customers[i]!;
        if (c.state !== "waiting_drink" && c.state !== "waiting_food") continue;
        const pc = prevSushi ? this.findPrevCustomer(prevSushi.customers, c.id) : null;
        const cx = pc ? lerp(pc.x, c.x, alpha) : c.x;
        const by = -2.18 + Math.sin(t * 3.4 * animScale + c.id) * 0.06;
        if (c.state === "waiting_drink") {
          this.pushSprite(cx, by - 0.04, 0.82, 0.92, this.getFrame("sushi_cup_tea", 0), false, 0, 1, 1, 1, 1, 0, 0);
        } else {
          const pDesc = (c.orderedRecipeId ? RECIPE_PLATE_MAP[c.orderedRecipeId] : undefined) ?? DEFAULT_PLATE_DESC;
          this.pushSprite(cx, by - 0.02, pDesc.w * 1.08, pDesc.h * 1.08, this.getFrame(pDesc.key, pDesc.frame), false, 0, 1, 1, 1, 1, 0, 0);
        }
      }
      this.recordLayer(LAYER_SPRITE, sTopStart, this.spriteCount);
    }
  }

  private emitPooledParticles(): void {
    const vfx = this.vfx;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (vfx.active[i] === 0) continue;
      const lifeRatio = (vfx.life[i] ?? 0) / Math.max(0.001, vfx.maxLife[i] ?? 1);
      const isRing = (vfx.mode[i] ?? 0) === PARTICLE_RING;
      const sz = isRing ? (vfx.size[i] ?? 0.5) : (vfx.size[i] ?? 0.15) * (0.58 + lifeRatio * 0.42);
      this.pushPrimQuad(
        vfx.x[i] ?? 0,
        vfx.y[i] ?? 0,
        sz,
        sz,
        vfx.rot[i] ?? 0,
        vfx.r[i] ?? 1,
        vfx.g[i] ?? 1,
        vfx.b[i] ?? 1,
        (vfx.a[i] ?? 1) * (isRing ? lifeRatio * lifeRatio : lifeRatio),
        vfx.mode[i] ?? 0,
      );
    }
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
    const alpha = settings.classicTickSnap ? 1 : Math.max(0, Math.min(1, rawAlpha));

    const isSushiPhase =
      curr.phase === "sushi_prep" || curr.phase === "sushi_service" || curr.phase === "night_summary";
    const aspect = this.widthPx / Math.max(1, this.heightPx);
    const baseHalfH = curr.phase === "dive" ? 7.8 : isSushiPhase ? 6.38 : 7.4;
    this.halfH = baseHalfH;
    this.halfW = Math.max(8.5, Math.min(17.5, baseHalfH * aspect));

    let targetCamX = 0;
    let targetCamY = isSushiPhase ? -0.25 : -0.5;
    let maxDepth = 50;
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
        const maxPan = Math.max(0, 12.6 - this.halfW);
        targetCamX = Math.max(-maxPan, Math.min(maxPan, sx * 0.58));
        if (sushi.lastSpurtActive) danger = 0.65;
        else if (sushi.wasabiCharges <= 0) danger = 0.42;
      } else {
        targetCamX = -1.2;
      }
    } else if (curr.phase === "dive" && dive) {
      maxDepth = dive.worldMaxDepthMeters;
      const sameDive = prevDive !== null && prevDive.layoutSeed === dive.layoutSeed;
      diverX = sameDive ? lerp(prevDive.diver.x, dive.diver.x, alpha) : dive.diver.x;
      diverY = sameDive ? lerp(prevDive.diver.y, dive.diver.y, alpha) : dive.diver.y;
      diverAim = sameDive ? lerpAngle(prevDive.diver.aimAngleRad, dive.diver.aimAngleRad, alpha) : dive.diver.aimAngleRad;

      const worldHalf = dive.worldWidthUnits * 0.5;
      const minX = -worldHalf + Math.min(this.halfW, worldHalf);
      const maxX = worldHalf - Math.min(this.halfW, worldHalf);
      targetCamX = Math.max(minX, Math.min(maxX, diverX + Math.cos(diverAim) * 1.1));
      targetCamY = Math.max(-2.6, Math.min(maxDepth - this.halfH + 1.4, diverY + 0.6));

      if (dive.diver.warningLevel === "urgent" || dive.diver.pressureTier === "limit") danger = 0.90;
      else if (dive.diver.pressureTier === "danger") danger = 0.58;
      else if (dive.diver.warningLevel === "low" || dive.diver.pressureTier === "warning") danger = 0.30;

      if (dive.depthMeters >= 130 || dive.isNightDive) {
        lampDx = Math.cos(diverAim);
        lampDy = Math.sin(diverAim);
        lampX = diverX + lampDx * 0.85;
        lampY = diverY + lampDy * 0.85 - 0.16;
        lampIntensity = dive.isNightDive ? 0.86 : 0.78 + 0.22 * Math.min(1, (dive.depthMeters - 130) / 30);
      }
    }

    const follow = Math.min(1, frameDt * 8.5);
    const wasSushi = prev.phase === "sushi_prep" || prev.phase === "sushi_service" || prev.phase === "night_summary";
    if ((curr.phase === "dive" && prev.phase !== "dive") || (isSushiPhase && !wasSushi)) {
      this.camX = targetCamX;
      this.camY = targetCamY;
    } else {
      this.camX = lerp(this.camX, targetCamX, follow);
      this.camY = lerp(this.camY, targetCamY, follow);
    }

    this.vfx.update(frameDt, curr, this.camX, this.camY, settings);
    let hitPulse = 0;
    if (curr.phase === "dive") {
      hitPulse = this.vfx.getDamagePulse();
      if (dive?.diver.action === "hitstun") hitPulse = Math.max(hitPulse, 0.92);
    }
    const drawCamX = this.camX + this.vfx.getShakeX();
    const drawCamY = this.camY + this.vfx.getShakeY();

    if (curr.phase === "dive") {
      this.diverScreenX = 0.5 + (diverX - drawCamX) / (this.halfW * 2);
      this.diverScreenY = 0.5 + (diverY - drawCamY) / (this.halfH * 2);
    }

    const gl = this.gl;
    if (!gl || gl.isContextLost() || !this.backdropProg || !this.spriteProg || !this.primProg) {
      return;
    }

    const t = this.animTime;
    const animT = settings.reducedMotion ? t * 0.15 : t;
    const mood = isSushiPhase
      ? 3.0
      : curr.timeOfDay === "evening"
        ? 2.0
        : curr.weather === "rain" || curr.weather === "heavy_rain" || curr.weather === "fog"
          ? 0.95
          : 0.0;
    const cbMode = colorblindIndex(settings.colorblindPalette);
    const invHalfW = 1 / this.halfW;
    const invHalfH = 1 / this.halfH;

    // 1. Fullscreen procedural sky / karst / bay / multi-plane 2.5D underwater canyon backdrop pass
    gl.useProgram(this.backdropProg);
    gl.bindVertexArray(this.backdropVao);
    gl.uniform4f(this.uBgCam, drawCamX, drawCamY, this.halfW, this.halfH);
    gl.uniform1f(this.uBgTime, t);
    gl.uniform1f(this.uBgMaxDepth, maxDepth);
    gl.uniform1f(this.uBgMood, mood);
    gl.uniform1f(this.uBgDanger, danger);
    gl.uniform1f(this.uBgHitPulse, hitPulse);
    gl.uniform1f(this.uBgReduced, settings.reducedMotion ? 1 : 0);
    gl.uniform1i(this.uBgCb, cbMode);
    gl.uniform2f(this.uBgLampPos, lampX, lampY);
    gl.uniform3f(this.uBgLampDir, lampDx, lampDy, lampIntensity);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. Build ordered sprite & primitive layer slices inside single pre-allocated frame buffers
    this.spriteCount = 0;
    this.primCount = 0;
    this.layerLen = 0;

    if (isSushiPhase) {
      this.renderIzakayaLayered(prevSushi, sushi, alpha, t, settings.reducedMotion);
    } else {
      const boatBob = Math.sin(t * 1.9) * (settings.reducedMotion ? 0.04 : 0.14);
      const boatTilt = Math.cos(t * 1.45) * (settings.reducedMotion ? 0.004 : 0.018);
      const boatY = curr.phase === "dive" ? -2.42 + boatBob : -2.08 + boatBob;
      const showBoat = boatY > drawCamY - this.halfH - 5 && boatY < drawCamY + this.halfH + 5;

      // ---- Back prim layer (boat water reflection, sculpted 2.5D rock shelves, corals, headlamp beam, rim auras) ----
      const pBackStart = this.primCount;
      if (showBoat) {
        this.renderBoatBackReflection(boatY, boatTilt, t, settings.reducedMotion);
      }

      if (curr.phase !== "dive" || !dive) {
        // Framing sculpted shallow coral ledges flanking the sunlit title/boat lagoon floor
        this.pushPrimQuad(-11.4, 6.55, 5.4, 2.8, 0, 0.21, 0.39, 0.46, 0.98, PARTICLE_ROCK);
        this.pushPrimQuad(-11.2, 5.22, 5.1, 0.56, 0, 0.72, 0.84, 0.66, 0.94, PARTICLE_CAPSULE);
        this.pushLedgeFlora(-12.1, 5.02, 2, 1, false, false);
        this.pushLedgeFlora(-10.1, 5.04, 4, 3, false, false);
        this.pushPrimQuad(11.4, 6.6, 5.4, 2.8, 0, 0.21, 0.39, 0.46, 0.98, PARTICLE_ROCK);
        this.pushPrimQuad(11.2, 5.28, 5.1, 0.56, 0, 0.72, 0.84, 0.66, 0.94, PARTICLE_CAPSULE);
        this.pushLedgeFlora(10.2, 5.08, 6, 2, false, false);
        this.pushLedgeFlora(12.2, 5.06, 9, 5, false, false);
      } else {
        const worldHalf = dive.worldWidthUnits * 0.5;
        // Subtle animated current zone streamlines
        for (let i = 0; i < dive.currentZones.length; i++) {
          const cz = dive.currentZones[i]!;
          if (cz.y + cz.height < drawCamY - this.halfH || cz.y > drawCamY + this.halfH) continue;
          this.pushPrimQuad(cz.x + cz.width * 0.5, cz.y + cz.height * 0.5, cz.width, cz.height, 0, 0.52, 0.96, 1.0, 0.07, PARTICLE_SOLID);
          const dir = cz.forceX >= 0 ? 1 : -1;
          for (let s = 0; s < 5; s++) {
            const laneY = cz.y + 0.55 + (s / 4) * (cz.height - 1.1);
            const span = cz.width - 2.4;
            const offset = (((t * 3.8 * dir + s * 4.7) % span) + span) % span;
            const sx = cz.x + 1.2 + offset;
            this.pushSegment(sx - 1.15, laneY, sx + 1.15, laneY, 0.08, 0.72, 0.99, 1.0, 0.30);
          }
        }

        // Seamless chunky 2.5D beveled canyon walls, sunlit caustic top caps & swaying flora
        this.renderSculptedRockTerraces(worldHalf, maxDepth, drawCamX, drawCamY, t, obstacles);

        // Optional depth-safe zone dashed guide line
        if (settings.showDepthGuide && dive.diver.safeDepthMeters < maxDepth + 2) {
          const gy = dive.diver.safeDepthMeters;
          if (gy > drawCamY - this.halfH && gy < drawCamY + this.halfH) {
            for (let gx = -worldHalf; gx < worldHalf; gx += 2.2) {
              this.pushSegment(gx, gy, gx + 1.1, gy, 0.08, 1.0, 0.58, 0.24, 0.42);
            }
          }
        }

        // Ready O2 clam, escape pod & pickup back beacon halos (behind sprites for crisp pixels)
        for (let i = 0; i < dive.oxygenNodes.length; i++) {
          const n = dive.oxygenNodes[i]!;
          if (n.cooldownTicks !== 0) continue;
          const halo = 3.1 + Math.sin(t * 3.6 + n.id) * 0.38;
          this.pushPrimQuad(n.x, n.y - 0.1, halo, halo, 0, 0.22, 0.96, 1.0, 0.36, PARTICLE_ORB);
        }
        for (let i = 0; i < dive.escapePods.length; i++) {
          const pod = dive.escapePods[i]!;
          const halo = 4.2 + Math.sin(t * 4.0) * 0.45;
          this.pushPrimQuad(pod.x, pod.y - 1.2, halo, halo, 0, 0.22, 0.98, 0.68, 0.32, PARTICLE_ORB);
        }
        for (let i = 0; i < dive.pickups.length; i++) {
          const p = dive.pickups[i]!;
          if (p.collected) continue;
          const bob = Math.sin(t * 2.8 + p.id) * 0.14;
          let pw = 1.5;
          let gr = 0.98;
          let gg = 0.86;
          let gb = 0.32;
          if (p.kind === "weapon_crate") {
            pw = 2.05;
            if (p.itemId === "dive_scooter") {
              gr = 0.22;
              gg = 0.98;
              gb = 0.92;
            } else {
              gr = 1.0;
              gg = 0.76;
              gb = 0.18;
            }
          } else if (p.kind === "o2_tank") {
            pw = 1.18;
            gr = 0.26;
            gg = 0.92;
            gb = 1.0;
          } else if (p.kind === "harpoon_tip") {
            pw = 1.65;
            if (p.itemId === "poison") {
              gr = 0.62;
              gg = 0.96;
              gb = 0.24;
            } else if (p.itemId === "flame") {
              gr = 1.0;
              gg = 0.48;
              gb = 0.16;
            } else if (p.itemId === "tranq") {
              gr = 0.78;
              gg = 0.56;
              gb = 1.0;
            } else {
              gr = 0.26;
              gg = 0.96;
              gb = 1.0;
            }
          } else if (p.kind === "material") {
            pw = 1.48;
            const isCrystal = p.itemId.includes("amethyst");
            gr = isCrystal ? 0.82 : 0.96;
            gg = isCrystal ? 0.52 : 0.78;
            gb = isCrystal ? 1.0 : 0.42;
          } else if (p.kind === "gold_cache") {
            pw = 1.15;
          }
          this.pushPrimQuad(p.x, p.y + bob, pw * 1.65, pw * 1.65, 0, gr, gg, gb, 0.30, PARTICLE_ORB);
        }

        // Soft bioluminescent back rim-glow auras & telegraph lanes for deep-sea creatures & flagship bosses
        const sameDive = prevDive !== null && prevDive.layoutSeed === dive.layoutSeed;
        for (let i = 0; i < dive.creatures.length; i++) {
          const c = dive.creatures[i]!;
          if (c.aiState === "dead") continue;
          const pc = sameDive ? this.findPrevCreature(prevDive.creatures, c.id) : null;
          const cx = pc ? lerp(pc.x, c.x, alpha) : c.x;
          const cy = pc ? lerp(pc.y, c.y, alpha) : c.y;
          if (Math.abs(cx - drawCamX) > this.halfW + 5.5 || Math.abs(cy - drawCamY) > this.halfH + 5.5) continue;
          const desc = SPECIES_RENDER_MAP[c.speciesId] ?? DEFAULT_SPECIES_DESC;
          const isBoss = c.behavior === "boss";
          if (isBoss) {
            const bp = 0.90 + 0.12 * Math.sin(t * 3.4 + c.id);
            if (c.speciesId === "boss_giant_squid") {
              this.pushPrimQuad(cx, cy - 0.5, desc.w * 1.85 * bp, desc.h * 1.55 * bp, 0, 0.68, 0.18, 0.88, 0.34, PARTICLE_ORB);
              this.pushPrimQuad(cx, cy - 0.9, desc.w * 1.25 * bp, desc.h * 1.08 * bp, 0, 1.0, 0.34, 0.66, 0.24, PARTICLE_RING);
            } else if (c.speciesId === "boss_wolf_eel") {
              this.pushPrimQuad(cx, cy, desc.w * 1.55 * bp, desc.h * 2.15 * bp, 0, 0.16, 0.92, 0.72, 0.32, PARTICLE_ORB);
            } else {
              this.pushPrimQuad(cx, cy, desc.w * 1.65 * bp, desc.h * 1.65 * bp, 0, 0.14, 0.94, 0.98, 0.34, PARTICLE_ORB);
              this.pushPrimQuad(cx, cy, desc.w * 1.28 * bp, desc.h * 1.28 * bp, 0, 0.88, 0.30, 0.96, 0.20, PARTICLE_RING);
            }
          } else if (cy >= 112 || c.speciesId === "glass_jelly" || c.speciesId === "sea_nettle_jelly" || c.speciesId === "lantern_angler") {
            const ar = c.speciesId === "viper_moray" || c.speciesId === "abyssal_ridge_shark" ? 0.96 : c.speciesId === "lantern_angler" ? 1.0 : 0.24;
            const ag = c.speciesId === "viper_moray" || c.speciesId === "abyssal_ridge_shark" ? 0.36 : c.speciesId === "lantern_angler" ? 0.88 : 0.94;
            const ab = c.speciesId === "lantern_angler" ? 0.40 : 1.0;
            this.pushPrimQuad(cx, cy, desc.w * 1.68, desc.h * 1.68, 0, ar, ag, ab, cy >= 128 ? 0.28 : 0.16, PARTICLE_ORB);
          }

          if (c.aiState === "telegraph") {
            const isShark =
              isBoss ||
              c.speciesId === "crimson_saw_shark" ||
              c.speciesId === "thresher_shark" ||
              c.speciesId === "abyssal_ridge_shark";
            const pulse = 0.5 + 0.5 * Math.sin(t * 28.0);
            const vLen = Math.hypot(c.vx, c.vy);
            const lx = vLen > 0.0001 ? c.vx / vLen : c.facing;
            const ly = vLen > 0.0001 ? c.vy / vLen : 0;
            const laneLen = isBoss ? 14.5 : isShark ? 10.5 : 5.4;
            const laneH = isBoss ? 2.4 : isShark ? 1.55 : 0.72;
            const laneAngle = Math.atan2(ly, lx);
            this.pushPrimQuad(cx + lx * laneLen * 0.5, cy + ly * laneLen * 0.5, laneLen, laneH, laneAngle, 1.0, 0.16, 0.24, 0.18 + pulse * 0.2, PARTICLE_SOLID);
            this.pushSegment(cx, cy, cx + lx * laneLen, cy + ly * laneLen, isBoss ? 0.18 : isShark ? 0.13 : 0.09, 1.0, 0.40, 0.36, 0.92);
          }
        }

        // Silky volumetric golden-white diver headlamp cone (drawn behind diver/boss sprites — zero circle stepping!)
        if (lampIntensity > 0.01) {
          const beamLen = 13.8 + lampIntensity * 3.8;
          const beamW = 8.4 + lampIntensity * 3.2;
          const midX = lampX + lampDx * (beamLen * 0.5);
          const midY = lampY + lampDy * (beamLen * 0.5);
          this.pushPrimQuad(midX, midY, beamLen, beamW, diverAim, 1.0, 0.91, 0.62, 0.42 * lampIntensity, PARTICLE_CONE);
          this.pushPrimQuad(
            lampX + lampDx * (beamLen * 0.42),
            lampY + lampDy * (beamLen * 0.42),
            beamLen * 0.84,
            beamW * 0.48,
            diverAim,
            1.0,
            0.97,
            0.84,
            0.34 * lampIntensity,
            PARTICLE_CONE,
          );
          // Warm radial bounce illuminating immediate water around diver silhouette in abyssal trench
          this.pushPrimQuad(diverX, diverY, 5.2, 4.4, 0, 0.72, 0.88, 1.0, 0.16 * lampIntensity, PARTICLE_ORB);
        }
      }
      this.recordLayer(LAYER_PRIM, pBackStart, this.primCount);

      // ---- Main crisp NEAREST sprite layer ----
      const sMainStart = this.spriteCount;
      if (showBoat) {
        this.pushSprite(0, boatY, 13.8, 5.2, this.getFrame("boat_deck_hull", 0), false, boatTilt, 1, 1, 1, 1, 0, 0);
      }

      if (curr.phase !== "dive" || !dive) {
        const kelpFrame = Math.floor(t * 3.0);
        this.pushSprite(-9.3, 4.5, 1.65, 4.1, this.getFrame("prop_kelp_frond", kelpFrame), false, 0, 1, 1, 0.96, 0.92, 0, 0.10);
        this.pushSprite(9.1, 4.6, 1.65, 4.0, this.getFrame("prop_kelp_frond", kelpFrame + 1), true, 0, 1, 1, 0.96, 0.92, 0, 0.12);

        const s1x = ((t * 1.6 + 14) % 30) - 15;
        const s2x = 15 - ((t * 1.2 + 5) % 30);
        const s3x = ((t * 2.1 + 2) % 32) - 16;
        const ff = Math.floor(t * 6.5);
        this.pushSprite(s1x, 2.5 + Math.sin(t * 2.1) * 0.35, 1.5, 1.1, this.getFrame("fish_sunburst_tang", ff), false, 0, 1, 1, 1, 0.96, 0, 0.08);
        this.pushSprite(s1x - 1.4, 3.1 + Math.sin(t * 2.1 + 0.8) * 0.3, 1.25, 0.96, this.getFrame("fish_coral_clown", ff + 1), false, 0, 1, 1, 1, 0.96, 0, 0.10);
        this.pushSprite(s2x, 4.1 + Math.cos(t * 1.8) * 0.4, 2.0, 1.38, this.getFrame("fish_amber_snapper", ff + 2), true, 0, 1, 1, 1, 0.94, 0, 0.14);
        this.pushSprite(s3x, 5.3 + Math.sin(t * 2.6) * 0.28, 1.15, 0.72, this.getFrame("fish_cobalt_sardine", ff), false, 0, 1, 1, 1, 0.90, 0, 0.18);
        this.pushSprite(s3x - 1.2, 5.0 + Math.sin(t * 2.6 + 1) * 0.28, 1.15, 0.72, this.getFrame("fish_cobalt_sardine", ff + 1), false, 0, 1, 1, 1, 0.90, 0, 0.18);
      } else {
        const kelpFrame = Math.floor(t * (settings.reducedMotion ? 1.2 : 3.2));
        for (let i = 0; i < obstacles.length; i++) {
          const ob = obstacles[i]!;
          if (!ob.hasKelp) continue;
          if (
            ob.y + ob.height < drawCamY - this.halfH - 4 ||
            ob.y > drawCamY + this.halfH + 2 ||
            ob.x + ob.width < drawCamX - this.halfW - 2 ||
            ob.x > drawCamX + this.halfW + 2
          ) {
            continue;
          }
          const kx1 = ob.x + ob.width * 0.35;
          const kx2 = ob.x + ob.width * 0.72;
          const fog = Math.min(0.36, (ob.y / maxDepth) * 0.30);
          const isDeep = ob.y >= 128;
          const kr = isDeep ? 0.34 : 0.92;
          const kg = isDeep ? 0.92 : 1.0;
          const kb = isDeep ? 0.88 : 0.92;
          if (!isPointBlocked(kx1, ob.y - 0.18, ob.id, obstacles)) {
            this.pushSprite(kx1, ob.y - 1.5, 1.35, 3.4, this.getFrame("prop_kelp_frond", kelpFrame + ob.id), false, 0, kr, kg, kb, 0.94, 0, fog);
          }
          if (!isPointBlocked(kx2, ob.y - 0.18, ob.id, obstacles)) {
            this.pushSprite(kx2, ob.y - 1.2, 1.15, 2.8, this.getFrame("prop_kelp_frond", kelpFrame + ob.id + 2), true, 0, kr * 0.9, kg, kb, 0.88, 0, fog + 0.04);
          }
        }

        for (let i = 0; i < dive.oxygenNodes.length; i++) {
          const n = dive.oxygenNodes[i]!;
          const ready = n.cooldownTicks === 0;
          const fog = Math.min(0.28, (n.y / maxDepth) * 0.22);
          this.pushSprite(n.x, n.y, 1.95, 1.72, this.getFrame("prop_o2_clam", ready ? 0 : 1), false, 0, 1, 1, 1, 1, 0, fog);
        }

        for (let i = 0; i < dive.escapePods.length; i++) {
          const pod = dive.escapePods[i]!;
          this.pushSprite(pod.x, pod.y, 2.45, 3.45, this.getFrame("prop_escape_pod", Math.floor(t * 2.5) % 2), false, 0, 1, 1, 1, 1, 0, 0.12);
        }

        const pFrame = Math.floor(t * 3.0) % 2;
        for (let i = 0; i < dive.pickups.length; i++) {
          const p = dive.pickups[i]!;
          if (p.collected) continue;
          const bob = Math.sin(t * 2.8 + p.id) * 0.14;
          let spriteKey = "pickup_ammo_crate";
          let pw = 1.5;
          let ph = 1.28;
          let sr = 1;
          let sg = 1;
          let sb = 1;
          if (p.kind === "weapon_crate") {
            spriteKey = "pickup_weapon_chest";
            pw = 2.05;
            ph = 1.65;
            if (p.itemId === "dive_scooter") {
              sr = 0.56;
              sg = 1.0;
              sb = 0.96;
            }
          } else if (p.kind === "o2_tank") {
            spriteKey = "pickup_o2_canister";
            pw = 1.18;
            ph = 1.68;
          } else if (p.kind === "harpoon_tip") {
            spriteKey = "weapon_harpoon_tip_shock";
            pw = 1.65;
            ph = 0.86;
            if (p.itemId === "poison") {
              sr = 0.74;
              sg = 1.0;
              sb = 0.45;
            } else if (p.itemId === "flame") {
              sr = 1.0;
              sg = 0.68;
              sb = 0.36;
            } else if (p.itemId === "tranq") {
              sr = 0.84;
              sg = 0.72;
              sb = 1.0;
            }
          } else if (p.kind === "material") {
            spriteKey = "pickup_fillet_pack";
            pw = 1.48;
            ph = 1.24;
          } else if (p.kind === "gold_cache") {
            spriteKey = "ui_gold_coin";
            pw = 1.15;
            ph = 1.15;
          }
          this.pushSprite(p.x, p.y + bob, pw, ph, this.getFrame(spriteKey, pFrame), false, 0, sr, sg, sb, 1, 0, 0.09);
        }

        const sameDive = prevDive !== null && prevDive.layoutSeed === dive.layoutSeed;
        for (let i = 0; i < dive.creatures.length; i++) {
          const c = dive.creatures[i]!;
          if (c.aiState === "dead") continue;
          const pc = sameDive ? this.findPrevCreature(prevDive.creatures, c.id) : null;
          const cx = pc ? lerp(pc.x, c.x, alpha) : c.x;
          const cy = pc ? lerp(pc.y, c.y, alpha) : c.y;
          if (Math.abs(cx - drawCamX) > this.halfW + 4.5 || Math.abs(cy - drawCamY) > this.halfH + 4.5) continue;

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
          const rate = c.aiState === "charge" || c.aiState === "flee" ? 13 : 6.5;
          const frame = Math.floor(t * rate + c.id * 1.7);
          const fog = Math.min(0.24, (cy / maxDepth) * 0.18);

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
            const pitch = Math.max(-0.35, Math.min(0.35, c.vy * 0.065));
            rot = c.facing === 1 ? pitch : -pitch;
          }

          const baseR = desc.r ?? 1.0;
          const baseG = desc.g ?? 1.0;
          const baseB = desc.b ?? 1.0;
          const tr = c.shockTicks > 0 ? 0.55 : c.aiState === "carvable" ? 0.78 * baseR : baseR;
          const tg = c.shockTicks > 0 ? 0.96 : c.aiState === "carvable" ? 0.82 * baseG : baseG;
          const tb = c.shockTicks > 0 ? 1.0 : baseB;
          this.pushSprite(
            cx + jitterX,
            cy + jitterY,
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
            fog,
          );
        }

        // Diver pixel-art sprite + held weapon overlay
        let diverKey = "diver_idle";
        let diverW = 2.6;
        let diverH = 1.74;
        let diverRate = 4.5;
        if (dive.diver.action === "hitstun" || dive.diver.action === "blackout") {
          diverKey = "diver_hit";
          diverRate = 10;
        } else if (dive.diver.action === "knife_slash") {
          diverKey = "diver_slash";
          diverW = 3.05;
          diverH = 2.18;
          diverRate = 22;
        } else if (dive.diver.action === "dash") {
          diverKey = "diver_dash";
          diverW = 2.82;
          diverRate = 13;
        } else if (dive.diver.action === "aim" || dive.diver.action === "harpoon_cast" || dive.diver.action === "harpoon_struggle") {
          diverKey = "diver_aim";
          diverRate = 6;
        } else if (dive.diver.action === "swim" || dive.diver.action === "surfacing") {
          diverKey = "diver_swim";
          diverRate = 9;
        }

        const flip = dive.diver.facing === -1;
        const bodyTilt = Math.max(-0.42, Math.min(0.42, dive.diver.vy * 0.055)) * (flip ? -1 : 1);
        const blinkAlpha = dive.diver.invulnTicks > 0 && Math.floor(dive.diver.invulnTicks / 3) % 2 === 0 ? 0.58 : 1.0;
        const hitFlash = dive.diver.action === "hitstun" ? -0.82 : 0;
        this.pushSprite(diverX, diverY, diverW, diverH, this.getFrame(diverKey, Math.floor(t * diverRate)), flip, bodyTilt, 1, 1, 1, blinkAlpha, hitFlash, 0);

        if (dive.diver.action !== "knife_slash") {
          const wKey = dive.activeSlot === "firearm" ? "weapon_rifle_underwater" : dive.activeSlot === "harpoon" ? "weapon_harpoon_body" : null;
          if (wKey) {
            const wx = diverX + Math.cos(diverAim) * 0.68;
            const wy = diverY + Math.sin(diverAim) * 0.68 + 0.08;
            const wRot = flip ? diverAim - Math.PI : diverAim;
            this.pushSprite(wx, wy, 1.5, 0.56, this.getFrame(wKey, 0), flip, wRot, 1, 1, 1, blinkAlpha, 0, 0);
          }
        }
      }
      this.recordLayer(LAYER_SPRITE, sMainStart, this.spriteCount);

      // ---- Foreground prim layer (boat hull bevels/canopy/lifebuoys/foam, boss eyes/pulley, aim line, glowing tether, particles) ----
      const pForeStart = this.primCount;
      if (showBoat) {
        this.renderBoatOverlay(boatY, boatTilt, t, settings.reducedMotion);
      }

      if (curr.phase === "dive" && dive) {
        for (let i = 0; i < dive.oxygenNodes.length; i++) {
          const n = dive.oxygenNodes[i]!;
          if (n.cooldownTicks !== 0) {
            this.pushBar(n.x, n.y + 1.1, 1.5, 0.18, 1 - n.cooldownTicks / 1000, 0.35, 0.88, 0.98);
          }
        }
        for (let i = 0; i < dive.escapePods.length; i++) {
          const pod = dive.escapePods[i]!;
          if (pod.holdProgressSec > 0.01) {
            this.pushBar(pod.x, pod.y - 2.2, 2.4, 0.28, pod.holdProgressSec / 1.25, 0.22, 0.95, 0.56);
          }
        }

        const sameDive = prevDive !== null && prevDive.layoutSeed === dive.layoutSeed;
        for (let i = 0; i < dive.creatures.length; i++) {
          const c = dive.creatures[i]!;
          if (c.aiState === "dead") continue;
          const pc = sameDive ? this.findPrevCreature(prevDive.creatures, c.id) : null;
          const cx = pc ? lerp(pc.x, c.x, alpha) : c.x;
          const cy = pc ? lerp(pc.y, c.y, alpha) : c.y;
          if (Math.abs(cx - drawCamX) > this.halfW + 4.5 || Math.abs(cy - drawCamY) > this.halfH + 4.5) continue;

          const desc = SPECIES_RENDER_MAP[c.speciesId] ?? DEFAULT_SPECIES_DESC;
          const isBoss = c.behavior === "boss";
          const isShark =
            isBoss ||
            c.speciesId === "crimson_saw_shark" ||
            c.speciesId === "thresher_shark" ||
            c.speciesId === "abyssal_ridge_shark";

          if (c.aiState === "telegraph") {
            this.pushPrimQuad(cx, cy - desc.h * 0.58, isBoss ? 1.15 : 0.68, isBoss ? 1.15 : 0.68, 0, 1.0, 0.22, 0.24, 0.94, PARTICLE_ORB);
            this.pushPrimQuad(cx, cy - desc.h * 0.58, isBoss ? 1.55 : 0.92, isBoss ? 1.55 : 0.92, 0, 1.0, 0.80, 0.28, 0.62, PARTICLE_RING);
          }

          // Anglerfish glowing lure lantern bulb
          if (c.speciesId === "lantern_angler" && c.aiState !== "carvable") {
            const lx = cx + c.facing * desc.w * 0.44;
            const ly = cy - desc.h * 0.28 + Math.sin(t * 4.5 + c.id) * 0.1;
            this.pushPrimQuad(lx, ly, 1.7, 1.7, 0, 0.46, 0.98, 1.0, 0.42, PARTICLE_ORB);
            this.pushPrimQuad(lx, ly, 0.46, 0.46, 0, 1.0, 0.98, 0.84, 0.95, PARTICLE_ORB);
          }

          // Flagship boss arena environmental fixtures (upgraded metallic bevels & bioluminescent glows)
          if (c.speciesId === "boss_wolf_eel" && c.aiState !== "carvable") {
            const suctionActive = (Math.floor(c.sleepGauge) % 10) % 4 === 2 && c.aiState === "charge";
            const anchorPulse = 0.5 + 0.5 * Math.sin(t * (suctionActive ? 12.0 : 3.2));
            for (let ai = 0; ai < WOLF_ANCHOR_XS.length; ai++) {
              const ax = WOLF_ANCHOR_XS[ai]!;
              const ay = 203.2;
              this.pushPrimQuad(ax, ay, suctionActive ? 3.5 + anchorPulse * 0.9 : 2.2, suctionActive ? 3.5 + anchorPulse * 0.9 : 2.2, 0, 0.20, 0.98, 1.0, suctionActive ? 0.48 : 0.22, PARTICLE_ORB);
              this.pushPrimQuad(ax, ay + 0.45, 1.28, 0.46, 0, 0.36, 0.44, 0.54, 0.98, PARTICLE_CAPSULE);
              this.pushPrimQuad(ax, ay, 0.98, 0.98, 0, 0.84, 0.94, 1.0, 0.96, PARTICLE_RING);
            }
            if (suctionActive) {
              const mouthX = cx + c.facing * c.radius * 0.72;
              for (let s = 0; s < 6; s++) {
                const frac = (((s / 6) - t * 1.45) % 1 + 1) % 1;
                const distStream = 2.0 + frac * 11.5;
                const spreadY = (s - 2.5) * 0.95 * frac;
                const sx = mouthX + c.facing * distStream;
                const sy = cy + spreadY;
                this.pushSegment(sx, sy, sx - c.facing * 1.9, cy + spreadY * 0.78, 0.14, 0.44, 0.98, 1.0, 0.62 * (1 - frac * 0.42));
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
            // Beveled overhead steel gantry truss + glowing brass pulley sheave + braided cable + riveted iron ball
            this.pushPrimQuad(px, ceilingY + 0.35, 6.8, 0.62, 0, 0.30, 0.36, 0.44, 0.98, PARTICLE_CAPSULE);
            this.pushPrimQuad(px, ceilingY + 0.22, 6.4, 0.12, 0, 0.76, 0.84, 0.94, 0.56, PARTICLE_SOLID);
            this.pushGlowStroke(px, ceilingY + 0.55, px, ballY, 0.11, 0.48, 0.78, 0.92, 0.84, 0.90, 0.96, 0.94);
            this.pushPrimQuad(px, ceilingY + 0.72, 1.18, 1.18, 0, 0.94, 0.76, 0.26, 0.96, PARTICLE_RING);
            if (ready) {
              const lp = 0.88 + 0.22 * Math.sin(t * 7.5);
              this.pushPrimQuad(px, latchY, 2.9 * lp, 2.9 * lp, 0, 1.0, 0.86, 0.24, 0.60, PARTICLE_ORB);
              this.pushPrimQuad(px, latchY, 1.75 * lp, 1.75 * lp, 0, 1.0, 0.96, 0.58, 0.78, PARTICLE_RING);
              this.pushPrimQuad(px, dropFloorY + 0.6, 10.6, 0.32, 0, 1.0, 0.78, 0.20, 0.36, PARTICLE_CAPSULE);
            }
            this.pushPrimQuad(px, latchY, 1.06, 0.66, 0, ready ? 1.0 : 0.44, ready ? 0.84 : 0.50, ready ? 0.22 : 0.60, 0.99, PARTICLE_CAPSULE);
            this.pushPrimQuad(px, ballY, 2.55, 2.55, 0, 0.16, 0.20, 0.28, 0.98, PARTICLE_ORB);
            this.pushPrimQuad(px, ballY, 1.98, 1.98, t * 0.45, 0.42, 0.49, 0.60, 0.98, PARTICLE_CAPSULE);
            this.pushPrimQuad(px, ballY, 2.18, 2.18, 0, 0.68, 0.88, 0.98, 0.48, PARTICLE_RING);
          }

          // Signature glowing boss weak points (Giant Squid blazing eye, Wolf Eel glowing tail, Mantis prism shield)
          if (isBoss && c.aiState !== "carvable") {
            const wolfTailExposed =
              c.speciesId === "boss_wolf_eel" && (c.aiState === "bite_cooldown" || c.aiState === "stunned");
            const squidFlared =
              c.speciesId === "boss_giant_squid" && (c.aiState === "bite_cooldown" || c.aiState === "stunned");
            const wpOffX =
              c.speciesId === "boss_mantis_shrimp"
                ? -c.facing * c.radius * 0.58
                : c.speciesId === "boss_wolf_eel"
                  ? (wolfTailExposed ? -c.facing * c.radius * 0.62 : c.facing * c.radius * 0.52)
                  : c.facing * c.radius * 0.38;
            const wpOffY = wolfTailExposed ? -c.radius * 0.08 : -c.radius * 0.22;
            const wx = cx + wpOffX;
            const wy = cy + wpOffY;
            const wpScale = wolfTailExposed || squidFlared ? 1.28 : 0.96;
            const wpPulse = 0.90 + 0.18 * Math.sin(t * (wolfTailExposed || squidFlared ? 13.0 : 8.5));
            const glowD = c.radius * wpScale * wpPulse;

            if (c.speciesId === "boss_giant_squid") {
              // Piercing luminous oval amber-gold Giant Squid abyssal eye with crisp slit pupil
              this.pushPrimQuad(wx, wy, glowD * 1.65, glowD * 1.50, 0, 1.0, 0.50, 0.14, squidFlared ? 0.72 : 0.52, PARTICLE_ORB);
              this.pushPrimQuad(wx, wy, glowD * 1.08, glowD * 0.90, 0, 0.24, 0.04, 0.14, 0.82, PARTICLE_ORB);
              this.pushPrimQuad(wx, wy, glowD * 0.94, glowD * 0.76, 0, 1.0, 0.88, 0.28, 0.98, PARTICLE_ORB);
              this.pushPrimQuad(wx, wy, glowD * 0.62, glowD * 0.50, 0, 1.0, 0.98, 0.78, 0.98, PARTICLE_ORB);
              this.pushPrimQuad(wx, wy, glowD * 0.11, glowD * 0.42, 0, 0.10, 0.02, 0.08, 0.96, PARTICLE_ORB);
              this.pushPrimQuad(wx - glowD * 0.14, wy - glowD * 0.10, glowD * 0.16, glowD * 0.16, 0, 1.0, 1.0, 0.96, 0.92, PARTICLE_ORB);
              this.pushPrimQuad(wx, wy, glowD * 1.12, glowD * 0.96, 0, 1.0, 0.86, 0.34, squidFlared ? 0.82 : 0.48, PARTICLE_RING);
            } else if (c.speciesId === "boss_wolf_eel") {
              // Glowing radiant tail node + fierce luminous amber snout eye
              const tailX = cx - c.facing * c.radius * 0.64;
              this.pushPrimQuad(tailX, cy - 0.1, glowD * (wolfTailExposed ? 1.55 : 0.92), glowD * (wolfTailExposed ? 1.55 : 0.92), 0, 0.52, 1.0, 0.44, wolfTailExposed ? 0.78 : 0.44, PARTICLE_ORB);
              this.pushPrimQuad(tailX, cy - 0.1, glowD * (wolfTailExposed ? 0.96 : 0.54), glowD * (wolfTailExposed ? 0.96 : 0.54), 0, 1.0, 0.96, 0.42, wolfTailExposed ? 0.88 : 0.55, PARTICLE_RING);
              this.pushPrimQuad(cx + c.facing * c.radius * 0.56, cy - c.radius * 0.22, 0.92, 0.92, 0, 1.0, 0.72, 0.20, 0.85, PARTICLE_ORB);
            } else {
              this.pushPrimQuad(wx, wy, glowD * 1.25, glowD * 1.25, 0, 1.0, 0.92, 0.28, 0.68, PARTICLE_ORB);
              this.pushPrimQuad(wx, wy, glowD * 0.88, glowD * 0.88, 0, 1.0, 0.98, 0.66, 0.62, PARTICLE_RING);
              if (c.aiState !== "stunned" && c.aiState !== "bite_cooldown") {
                this.pushPrimQuad(cx + c.facing * c.radius * 0.74, cy, 0.84, c.radius * 1.62, 0, 0.28, 0.96, 1.0, 0.32, PARTICLE_ORB);
                this.pushPrimQuad(cx + c.facing * c.radius * 0.72, cy, 0.36, c.radius * 1.44, 0, 0.66, 0.99, 1.0, 0.58, PARTICLE_CAPSULE);
              }
            }
          }

          if (c.aiState === "carvable") {
            this.pushBar(cx, cy - desc.h * 0.62, 2.2, 0.24, c.carvesRemaining / 3, 1.0, 0.84, 0.24);
          } else if (c.hp < c.maxHp || (isShark && c.aggroTargetActive)) {
            this.pushBar(cx, cy - desc.h * 0.62, isShark ? 3.2 : 1.5, isShark ? 0.26 : 0.17, c.hp / Math.max(1, c.maxHp), isShark ? 0.96 : 0.98, isShark ? 0.22 : 0.76, isShark ? 0.26 : 0.24);
          }
        }

        // Crisp glowing harpoon aim sightline + pulsing endpoint target reticle + charge glow
        const charging = dive.activeSlot === "harpoon" && dive.harpoon.phase === "ready" && dive.harpoon.phaseTimerSec > 0.01;
        if ((aimActive || charging) && dive.activeSlot !== "knife" && dive.harpoon.phase === "ready") {
          const chargeRatio = charging ? Math.min(1, dive.harpoon.phaseTimerSec / 0.8) : 0;
          const range = dive.activeSlot === "harpoon" ? dive.harpoon.maxRangeUnits * (1 + chargeRatio * 0.28) : 11.5;
          const ax = Math.cos(diverAim);
          const ay = Math.sin(diverAim);
          const ar = dive.activeSlot === "firearm" ? 1.0 : lerp(0.36, 1.0, chargeRatio);
          const ag = dive.activeSlot === "firearm" ? 0.86 : lerp(0.99, 0.82, chargeRatio * chargeRatio);
          const ab = dive.activeSlot === "firearm" ? 0.30 : lerp(1.0, 0.26, chargeRatio);
          // Delicate faint aiming ray core linking beads
          this.pushSegment(diverX + ax * 1.15, diverY + ay * 1.15, diverX + ax * range, diverY + ay * range, 0.045 + chargeRatio * 0.03, ar, ag, ab, 0.22 + chargeRatio * 0.24);
          const dots = 12;
          const march = (t * 2.4) % 1;
          for (let d = 1; d <= dots; d++) {
            const dist = ((d - 0.5 + march * 0.55) / dots) * range;
            const dotAlpha = (1 - d / (dots + 2.5)) * (0.56 + chargeRatio * 0.42);
            const ds = 0.18 + chargeRatio * 0.11;
            const bx = diverX + ax * dist;
            const by = diverY + ay * dist;
            this.pushPrimQuad(bx, by, ds * 1.9, ds * 1.9, 0, ar, ag, ab, dotAlpha * 0.42, PARTICLE_ORB);
            this.pushPrimQuad(bx, by, ds, ds, diverAim, 1.0, 0.99, 0.94, dotAlpha, PARTICLE_CAPSULE);
          }
          // Crisp diamond ring reticle marking effective reach
          const rx = diverX + ax * range;
          const ry = diverY + ay * range;
          const rSize = 0.72 - chargeRatio * 0.18 + Math.sin(t * 7.5) * 0.06;
          this.pushPrimQuad(rx, ry, rSize, rSize, 0, ar, ag, ab, 0.68 + chargeRatio * 0.28, PARTICLE_RING);
          if (charging) {
            const mz = 0.85 + chargeRatio * 1.15;
            this.pushPrimQuad(diverX + ax * 1.18, diverY + ay * 1.18, mz, mz, 0, ar, ag, ab, 0.45 + chargeRatio * 0.42, PARTICLE_ORB);
            this.pushBar(diverX, diverY - 1.48, 1.95, 0.22, chargeRatio, 1.0, 0.88 - chargeRatio * 0.28, 0.24);
          }
        }

        // Taut dual-pass glowing harpoon tether rope (with shimmering tension wave during struggle)
        if (dive.harpoon.phase !== "ready") {
          const tipX = sameDive && prevDive.harpoon.phase !== "ready"
            ? lerp(prevDive.harpoon.tipX, dive.harpoon.tipX, alpha)
            : dive.harpoon.tipX;
          const tipY = sameDive && prevDive.harpoon.phase !== "ready"
            ? lerp(prevDive.harpoon.tipY, dive.harpoon.tipY, alpha)
            : dive.harpoon.tipY;
          const startX = diverX + Math.cos(diverAim) * 0.76;
          const startY = diverY + Math.sin(diverAim) * 0.76;
          const isStruggle = dive.harpoon.phase === "struggle";
          const segs = isStruggle ? 12 : 4;
          const vibrate = isStruggle ? 0.24 : dive.harpoon.phase === "extending" ? 0.05 : 0.025;
          const dx = tipX - startX;
          const dy = tipY - startY;
          const len = Math.max(0.01, Math.hypot(dx, dy));
          const nx = -dy / len;
          const ny = dx / len;
          let px = startX;
          let py = startY;
          const tipKind = dive.harpoon.tip;
          const isShock = tipKind === "shock";
          const ropeR = tipKind === "flame" ? 1.0 : tipKind === "poison" ? 0.56 : tipKind === "tranq" ? 0.78 : isShock ? 0.24 : 0.46;
          const ropeG = tipKind === "flame" ? 0.54 : tipKind === "poison" ? 0.98 : tipKind === "tranq" ? 0.58 : isShock ? 0.96 : 0.96;
          const ropeB = tipKind === "flame" ? 0.20 : tipKind === "poison" ? 0.28 : tipKind === "tranq" ? 1.0 : isShock ? 1.0 : 1.0;
          for (let s = 1; s <= segs; s++) {
            const u = s / segs;
            const wave = Math.sin(u * Math.PI) * Math.sin(t * (isStruggle ? 46 : 24) + u * 9.5) * vibrate;
            const qx = startX + dx * u + nx * wave;
            const qy = startY + dy * u + ny * wave;
            this.pushGlowStroke(px, py, qx, qy, isStruggle ? 0.088 : 0.070, ropeR, ropeG, ropeB, 1.0, 0.99, 0.92, 0.96);
            px = qx;
            py = qy;
          }
          // Subtle glowing tension nodes pulses along active tether
          const nodeU = (t * 2.8) % 1;
          this.pushPrimQuad(startX + dx * nodeU, startY + dy * nodeU, isStruggle ? 0.52 : 0.34, isStruggle ? 0.52 : 0.34, 0, ropeR, ropeG, ropeB, 0.72, PARTICLE_ORB);
          this.pushPrimQuad(tipX, tipY, isStruggle ? 0.92 : 0.62, isStruggle ? 0.92 : 0.62, 0, ropeR, ropeG, ropeB, 0.58, PARTICLE_ORB);
        }

        // Creature ink clouds / cavitation shockwaves & dart tracer tails
        for (let i = 0; i < dive.projectiles.length; i++) {
          const pr = dive.projectiles[i]!;
          if (pr.owner === "creature") {
            if (pr.kind === "net") {
              this.pushPrimQuad(pr.x, pr.y, pr.radius * 2.6, pr.radius * 2.6, 0, 0.14, 0.04, 0.26, 0.80, PARTICLE_ORB);
              this.pushPrimQuad(pr.x, pr.y, pr.radius * 1.5, pr.radius * 1.5, 0, 0.42, 0.14, 0.64, 0.60, PARTICLE_ORB);
            } else if (pr.kind === "shockwave") {
              const ang = Math.atan2(pr.vy, pr.vx);
              this.pushPrimQuad(pr.x, pr.y, pr.radius * 2.4, pr.radius * 2.4, ang, 0.28, 0.96, 1.0, 0.74, PARTICLE_ORB);
              this.pushPrimQuad(pr.x, pr.y, pr.radius * 1.1, pr.radius * 2.1, ang, 1.0, 0.96, 0.64, 0.90, PARTICLE_CAPSULE);
            } else {
              const ang = Math.atan2(pr.vy, pr.vx);
              this.pushGlowStroke(
                pr.x - Math.cos(ang) * 1.55,
                pr.y - Math.sin(ang) * 1.55,
                pr.x + Math.cos(ang) * 0.42,
                pr.y + Math.sin(ang) * 0.42,
                0.24,
                0.98,
                0.26,
                0.56,
                1.0,
                0.86,
                0.94,
                0.92,
              );
            }
          } else {
            const ang = Math.atan2(pr.vy, pr.vx);
            this.pushGlowStroke(
              pr.x - Math.cos(ang) * 0.78,
              pr.y - Math.sin(ang) * 0.78,
              pr.x,
              pr.y,
              0.10,
              1.0,
              0.84,
              0.28,
              1.0,
              0.99,
              0.84,
              0.85,
            );
          }
        }

        // Crisp subtle diver helmet headlamp bezel flare + soft foreground beam dust veil
        if (lampIntensity > 0.01) {
          this.pushPrimQuad(lampX, lampY, 1.15, 1.15, 0, 1.0, 0.94, 0.72, 0.62 * lampIntensity, PARTICLE_ORB);
          this.pushPrimQuad(lampX, lampY, 0.42, 0.42, 0, 1.0, 0.99, 0.92, 0.96 * lampIntensity, PARTICLE_ORB);
          const veilLen = 11.2;
          this.pushPrimQuad(
            lampX + lampDx * (veilLen * 0.5),
            lampY + lampDy * (veilLen * 0.5),
            veilLen,
            6.2,
            diverAim,
            1.0,
            0.95,
            0.78,
            0.10 * lampIntensity,
            PARTICLE_CONE,
          );
        }

        if (dive.diver.surfaceHoldSec > 0.02) {
          this.pushBar(diverX, diverY - 1.55, 2.3, 0.28, dive.diver.surfaceHoldSec / 1.0, 0.34, 0.96, 0.68);
        }
      }

      this.emitPooledParticles();
      this.recordLayer(LAYER_PRIM, pForeStart, this.primCount);

      // ---- Front sprite slice (razor-sharp harpoon tip & dart bolts over luminous tether aura) ----
      if (curr.phase === "dive" && dive) {
        const sFrontStart = this.spriteCount;
        const sameDive = prevDive !== null && prevDive.layoutSeed === dive.layoutSeed;
        if (dive.harpoon.phase !== "ready") {
          const tipX = sameDive && prevDive.harpoon.phase !== "ready"
            ? lerp(prevDive.harpoon.tipX, dive.harpoon.tipX, alpha)
            : dive.harpoon.tipX;
          const tipY = sameDive && prevDive.harpoon.phase !== "ready"
            ? lerp(prevDive.harpoon.tipY, dive.harpoon.tipY, alpha)
            : dive.harpoon.tipY;
          const startX = diverX + Math.cos(diverAim) * 0.76;
          const startY = diverY + Math.sin(diverAim) * 0.76;
          const tipKind = dive.harpoon.tip;
          const tipKey = tipKind !== "steel" ? "weapon_harpoon_tip_shock" : "weapon_harpoon_tip_steel";
          const tr = tipKind === "flame" ? 1.0 : tipKind === "poison" ? 0.68 : tipKind === "tranq" ? 0.84 : 0.96;
          const tg = tipKind === "flame" ? 0.64 : tipKind === "poison" ? 1.0 : tipKind === "tranq" ? 0.72 : 0.99;
          const tb = tipKind === "flame" ? 0.34 : tipKind === "poison" ? 0.42 : 1.0;
          this.pushSprite(tipX, tipY, 1.04, 0.52, this.getFrame(tipKey, Math.floor(t * 14)), false, Math.atan2(tipY - startY, tipX - startX), tr, tg, tb, 1, 0.14, 0);
        }
        for (let i = 0; i < dive.projectiles.length; i++) {
          const pr = dive.projectiles[i]!;
          if (pr.owner === "creature") continue;
          this.pushSprite(pr.x, pr.y, 0.74, 0.32, this.getFrame("proj_dart", 0), false, Math.atan2(pr.vy, pr.vx), 1, 1, 1, 1, 0.35, 0);
        }
        this.recordLayer(LAYER_SPRITE, sFrontStart, this.spriteCount);
      }
    }

    // 3. Single GPU upload per dynamic vertex buffer (zero driver buffer stalls)
    if (this.spriteCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.spriteVerts, 0, this.spriteCount * 4 * SPRITE_STRIDE);
    }
    if (this.primCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.primVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.primVerts, 0, this.primCount * 4 * PRIM_STRIDE);
    }

    // Atmospheric depth fog & directional pixel-art top rim tint matching active biome
    const isDeepCam = !isSushiPhase && drawCamY >= 122;
    const depthFrac = Math.max(0, Math.min(1, drawCamY / Math.max(1, maxDepth)));
    const fogR = isDeepCam ? 0.012 : lerp(0.06, 0.016, depthFrac);
    const fogG = isDeepCam ? 0.032 : lerp(0.56, 0.10, depthFrac);
    const fogB = isDeepCam ? 0.098 : lerp(0.76, 0.28, depthFrac);
    const rimR = isSushiPhase ? 1.0 : isDeepCam ? 0.24 : 0.76;
    const rimG = isSushiPhase ? 0.78 : isDeepCam ? 0.88 : 0.99;
    const rimB = isSushiPhase ? 0.42 : isDeepCam ? 0.96 : 0.98;
    const rimA = isSushiPhase ? 0.30 : isDeepCam ? 0.32 : 0.28;

    // 4. Execute recorded painter-ordered sub-range draws
    let activeKind = -1;
    for (let i = 0; i < this.layerLen; i++) {
      const kind = this.layerKind[i]!;
      const start = this.layerStart[i]!;
      const count = this.layerCount[i]!;
      if (count <= 0) continue;
      if (kind !== activeKind) {
        activeKind = kind;
        if (kind === LAYER_SPRITE) {
          gl.useProgram(this.spriteProg);
          gl.bindVertexArray(this.spriteVao);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
          gl.uniform4f(this.uSpCam, drawCamX, drawCamY, invHalfW, invHalfH);
          gl.uniform1i(this.uSpAtlas, 0);
          gl.uniform3f(this.uSpFog, fogR, fogG, fogB);
          gl.uniform4f(this.uSpRim, rimR, rimG, rimB, rimA);
          gl.uniform2f(this.uSpLampPos, lampX, lampY);
          gl.uniform3f(this.uSpLampDir, lampDx, lampDy, lampIntensity);
          gl.uniform1i(this.uSpCb, cbMode);
        } else {
          gl.useProgram(this.primProg);
          gl.bindVertexArray(this.primVao);
          gl.uniform4f(this.uPrCam, drawCamX, drawCamY, invHalfW, invHalfH);
          gl.uniform1f(this.uPrTime, animT);
          gl.uniform1i(this.uPrCb, cbMode);
        }
      }
      gl.drawElements(gl.TRIANGLES, count * 6, gl.UNSIGNED_SHORT, start * 6 * 2);
    }

    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.canvas.removeEventListener("webglcontextlost", this.handleContextLost, false);
    this.canvas.removeEventListener("webglcontextrestored", this.handleContextRestored, false);
    const gl = this.gl;
    if (!gl) return;
    if (this.atlasTex) gl.deleteTexture(this.atlasTex);
    if (this.backdropProg) gl.deleteProgram(this.backdropProg);
    if (this.spriteProg) gl.deleteProgram(this.spriteProg);
    if (this.primProg) gl.deleteProgram(this.primProg);
    if (this.spriteVbo) gl.deleteBuffer(this.spriteVbo);
    if (this.primVbo) gl.deleteBuffer(this.primVbo);
    if (this.sharedEbo) gl.deleteBuffer(this.sharedEbo);
    if (this.backdropVao) gl.deleteVertexArray(this.backdropVao);
    if (this.spriteVao) gl.deleteVertexArray(this.spriteVao);
    if (this.primVao) gl.deleteVertexArray(this.primVao);
  }
}
