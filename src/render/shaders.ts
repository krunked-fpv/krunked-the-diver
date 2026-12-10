/**
 * Modular GLSL shaders, procedural seamless DataTextures, and 3D stylized
 * geometry builders for the Three.js WebGL2 perspective renderer.
 *
 * Strict boundaries:
 * - ZERO src/data/ imports.
 * - ZERO embedded binary assets or data URIs (all textures generated procedurally).
 * - One-time startup/layout-build allocation only; hot frame updates mutate uniforms only.
 */
import * as THREE from "three";
import { PixelSurface, mixHex, ramp } from "../assets/proceduralPack.js";
import type { AtlasFrameRect } from "../assets/proceduralPack.js";

export interface TopCapCausticUniforms {
  readonly uTime: { value: number };
  readonly uCausticStrength: { value: number };
  readonly uCausticColor: { value: THREE.Color };
}

export interface MergedRockBuffers {
  readonly pos: number[];
  readonly norm: number[];
  readonly uv: number[];
  readonly col: number[];
  readonly topIdx: number[];
  readonly sideIdx: number[];
  readonly botIdx: number[];
}

export interface RGBTuple {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export function hashDet(a: number, b: number, c = 0): number {
  let n = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 2147483647);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 0x100000000;
}

function tileNoise2D(u: number, v: number, periodX: number, periodY: number, seed: number): number {
  const x = u * periodX;
  const y = v * periodY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const ix0 = ((x0 % periodX) + periodX) % periodX;
  const ix1 = (ix0 + 1) % periodX;
  const iy0 = ((y0 % periodY) + periodY) % periodY;
  const iy1 = (iy0 + 1) % periodY;
  const n00 = hashDet(ix0, iy0, seed);
  const n10 = hashDet(ix1, iy0, seed);
  const n01 = hashDet(ix0, iy1, seed);
  const n11 = hashDet(ix1, iy1, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function makeTiledTexture(size: number, data: Uint8Array, srgb = false, pixel = false): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  // Pixel-art maps stay crisp (NearestFilter) so world texels match the sprite atlas craft.
  tex.minFilter = pixel ? THREE.NearestMipmapNearestFilter : THREE.LinearMipmapLinearFilter;
  tex.magFilter = pixel ? THREE.NearestFilter : THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const;

function bayer4(x: number, y: number): number {
  return (BAYER4[((y & 3) << 2) | (x & 3)]! + 0.5) / 16;
}

/** Ordered-dither a continuous tone onto a short pixel-art tone ladder. */
function ditherTone(h: number, levels: readonly number[], x: number, y: number): number {
  if (h <= levels[0]!) return levels[0]!;
  for (let i = 0; i < levels.length - 1; i++) {
    const a = levels[i]!;
    const b = levels[i + 1]!;
    if (h <= b) {
      const f = (h - a) / (b - a);
      // Only dither inside a narrow transition band so flats stay clean
      const t = f < 0.3 ? 0 : f > 0.7 ? 1 : f > bayer4(x, y) ? 1 : 0;
      return t ? b : a;
    }
  }
  return levels[levels.length - 1]!;
}

function writeTexel(data: Uint8Array, idx: number, h: number, r: number, g: number, b: number): void {
  data[idx] = Math.max(0, Math.min(255, Math.round(h * r)));
  data[idx + 1] = Math.max(0, Math.min(255, Math.round(h * g)));
  data[idx + 2] = Math.max(0, Math.min(255, Math.round(h * b)));
  data[idx + 3] = 255;
}

const ROCK_LEVELS = [0.46, 0.6, 0.73, 0.85, 0.97] as const;

/**
 * Pixel-dithered stratified limestone albedo (NearestFilter): jagged sediment
 * beds with lit ledge lips, shadowed undercut seams, pitting and fossil flecks,
 * quantized onto a 5-step tone ladder with ordered Bayer dithering.
 */
export function createRockWallTexture(): THREE.DataTexture {
  const size = 128;
  const beds = 9;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Stepped (pixel-jagged) bed boundaries
      const jag = Math.floor((tileNoise2D(u, 0.5, 16, 1, 11) - 0.5) * 5) / size;
      const warp = (tileNoise2D(u, v, 4, 2, 17) - 0.5) * 0.05 + jag;
      const bedF = (v + warp + 1) * beds;
      const bed = Math.floor(bedF) % beds;
      const lv = bedF - Math.floor(bedF);
      const bedTone = 0.7 + hashDet(bed, 3, 23) * 0.2;
      const med = tileNoise2D(u, v, 8, 8, 37);
      const grain = tileNoise2D(u, v, 32, 32, 59);
      let h = bedTone + (med - 0.5) * 0.16 + (grain - 0.5) * 0.08;
      // Lit upper lip of each bed, deep shadowed undercut seam beneath it
      if (lv < 0.09) h += 0.16;
      else if (lv > 0.9) h -= 0.3;
      else if (lv > 0.8) h -= 0.12;
      // Vertical solution runnels (karst weathering)
      const runnel = tileNoise2D(u, v * 0.25, 24, 2, 71);
      if (runnel > 0.74) h -= 0.08;
      // Pits & fossil flecks
      const pit = hashDet(x, y, 89);
      if (pit > 0.985) h -= 0.22;
      else if (pit < 0.008) h += 0.14;
      const q = ditherTone(h, ROCK_LEVELS, x, y);
      const warm = hashDet(bed, 5, 41) > 0.55;
      writeTexel(data, (y * size + x) * 4, q, warm ? 252 : 238, warm ? 244 : 244, warm ? 226 : 248);
    }
  }
  return makeTiledTexture(size, data, true, true);
}

const SAND_LEVELS = [0.72, 0.82, 0.9, 0.97, 1.04] as const;

/** Pixel-dithered pale sandy terrace cap: stepped current ripples, pebbles & shell flecks. */
export function createSandyCapTexture(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const drift = tileNoise2D(u, v, 4, 4, 71) * 0.55;
      const ripple = 0.5 + 0.5 * Math.sin((u * 4.0 + v * 2.0 + drift) * Math.PI * 2.0);
      const patch = tileNoise2D(u, v, 6, 6, 83);
      let h = 0.84 + (ripple > 0.8 ? 0.1 : ripple < 0.18 ? -0.08 : 0) + (patch - 0.5) * 0.14;
      const speck = hashDet(x, y, 97);
      if (speck > 0.975) h += 0.14;
      else if (speck < 0.02) h -= 0.16;
      const q = ditherTone(h, SAND_LEVELS, x, y);
      writeTexel(data, (y * size + x) * 4, q, 255, 246, 226);
    }
  }
  return makeTiledTexture(size, data, true, true);
}

const WOOD_LEVELS = [0.44, 0.6, 0.74, 0.86, 0.98] as const;

/** Pixel-art timber planks: per-plank tone, stepped grain streaks, knots, dark seams & nail heads. */
export function createWoodPlankTexture(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const planks = 8;
  const ph = size / planks;
  for (let y = 0; y < size; y++) {
    const plankId = Math.floor(y / ph);
    const ly = y - plankId * ph;
    const plankTone = 0.74 + hashDet(plankId, 13, 109) * 0.16;
    const jointX = Math.floor(hashDet(plankId, 29, 131) * size);
    const knotX = Math.floor(hashDet(plankId, 31, 137) * size);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const grainRow = Math.floor(tileNoise2D(u, plankId / planks, 2, planks, 149) * 6 + ly);
      let h = plankTone + ((grainRow % 3 === 0) ? -0.1 : 0) + (tileNoise2D(u, y / size, 8, 32, 163) - 0.5) * 0.1;
      if (ly === 0) h += 0.12; // lit upper bevel
      if (ly === ph - 1) h -= 0.42; // dark seam between planks
      const dj = Math.abs(x - jointX);
      if (dj === 0) h -= 0.42;
      if ((dj === 2 || dj === size - 2) && (ly === 2 || ly === ph - 3)) h -= 0.3; // nail heads
      const kd = Math.hypot((x - knotX) * 0.6, ly - ph * 0.5);
      if (kd < 2.2) h -= 0.26;
      else if (kd < 3.4) h -= 0.1;
      const q = ditherTone(h, WOOD_LEVELS, x, y);
      writeTexel(data, (y * size + x) * 4, q, 255, 236, 212);
    }
  }
  return makeTiledTexture(size, data, true, true);
}

/**
 * World-texel diorama shading patch for Lambert/Standard materials: lighting is
 * posterized onto a short tone ladder with ordered Bayer dithering snapped to a
 * world-space texel grid (matching the sprite pixel density), and shadows are
 * hue-shifted cool while lights shift warm - so lit 3D geometry reads as
 * hand-painted 16-bit pixel art instead of smooth "Roblox" shading.
 * Chains any existing onBeforeCompile hook.
 */
export function applyPixelDiorama(
  mat: THREE.Material,
  opts: { readonly texelsPerUnit?: number; readonly levels?: number; readonly strength?: number } = {},
): THREE.Material {
  const tpu = (opts.texelsPerUnit ?? 8).toFixed(3);
  const levels = (opts.levels ?? 6).toFixed(3);
  const strength = (opts.strength ?? 0.85).toFixed(3);
  const prev = mat.onBeforeCompile.bind(mat);
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey()}|dio_${tpu}_${levels}_${strength}`;
  mat.onBeforeCompile = (shader, renderer) => {
    prev(shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        varying vec3 vDioWorld;
        varying vec3 vDioNormal;`,
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `#include <begin_vertex>
        {
          mat4 dioM = modelMatrix;
          #ifdef USE_INSTANCING
            dioM = modelMatrix * instanceMatrix;
          #endif
          vDioWorld = (dioM * vec4(transformed, 1.0)).xyz;
          vDioNormal = normalize(mat3(dioM) * objectNormal);
        }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        varying vec3 vDioWorld;
        varying vec3 vDioNormal;
        float dioBayer(vec2 c) {
          vec2 m = mod(c, 4.0);
          int i = int(m.y) * 4 + int(m.x);
          float b = 0.0;
          if (i == 0) b = 0.0; else if (i == 1) b = 8.0; else if (i == 2) b = 2.0; else if (i == 3) b = 10.0;
          else if (i == 4) b = 12.0; else if (i == 5) b = 4.0; else if (i == 6) b = 14.0; else if (i == 7) b = 6.0;
          else if (i == 8) b = 3.0; else if (i == 9) b = 11.0; else if (i == 10) b = 1.0; else if (i == 11) b = 9.0;
          else if (i == 12) b = 15.0; else if (i == 13) b = 7.0; else if (i == 14) b = 13.0; else b = 5.0;
          return (b + 0.5) / 16.0;
        }`,
      )
      .replace(
        "#include <opaque_fragment>",
        /* glsl */ `{
          vec3 an = abs(vDioNormal);
          vec2 plane = an.y > 0.62 ? vDioWorld.xz : (an.x > an.z ? vDioWorld.zy : vDioWorld.xy);
          vec2 cell = floor(plane * ${tpu});
          float lum = max(1e-4, dot(outgoingLight, vec3(0.299, 0.587, 0.114)));
          float L = ${levels};
          float lv = lum * L;
          float f = fract(lv);
          // Clean flat tone steps; ordered dither only inside a narrow band between steps
          float up = f > 0.62 ? 1.0 : (f < 0.38 ? 0.0 : step(dioBayer(cell), (f - 0.38) / 0.24));
          float q = (floor(lv) + up) / L;
          q = max(q, lum * 0.45);
          vec3 tint = mix(vec3(0.84, 0.93, 1.14), vec3(1.07, 1.01, 0.92), smoothstep(0.12, 0.72, q));
          outgoingLight = mix(outgoingLight, outgoingLight * (q / lum) * tint, ${strength});
        }
        #include <opaque_fragment>`,
      );
  };
  mat.needsUpdate = true;
  return mat;
}

// ---------------------------------------------------------------------------
// Pixel-art billboard decal atlas (reef flora, karst cliffs, palms, shack, plaques)
// ---------------------------------------------------------------------------

export interface DecalRect {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
  /** width / height aspect of the painted pixel frame */
  readonly aspect: number;
}

export interface DecalAtlas {
  readonly texture: THREE.DataTexture;
  readonly rects: ReadonlyMap<string, DecalRect>;
}

type DecalPainter = (s: PixelSurface) => void;

function paintBranches(
  s: PixelSurface,
  x: number,
  y: number,
  ang: number,
  len: number,
  thick: number,
  depth: number,
  seed: number,
  spread: number,
): void {
  const ex = x + Math.sin(ang) * len;
  const ey = y - Math.cos(ang) * len;
  s.mLine(x, y, ex, ey, thick);
  if (depth <= 0) {
    s.mEllipse(ex, ey, Math.max(1, thick * 0.6), Math.max(1, thick * 0.6));
    return;
  }
  const j = hashDet(seed, depth, Math.round(x * 7 + y * 13));
  const nt = Math.max(1, thick - 0.7);
  paintBranches(s, ex, ey, ang - spread * (0.7 + j * 0.6), len * (0.7 + j * 0.12), nt, depth - 1, seed + 1, spread);
  paintBranches(s, ex, ey, ang + spread * (0.7 + (1 - j) * 0.6), len * (0.74 - j * 0.1), nt, depth - 1, seed + 2, spread);
}

/** Gorgonian sea fan: dense fanned lattice of fine branches from a single holdfast. */
function seaFan(mid: number, seed: number): DecalPainter {
  return (s) => {
    const cx = s.w * 0.5;
    const by = s.h - 1;
    s.mat(ramp(mid), { vgrad: 0.6 });
    s.mLine(cx, by, cx, by - 5, 3);
    for (let k = 0; k < 7; k++) {
      const a = -1.15 + (k / 6) * 2.3 + (hashDet(seed, k, 3) - 0.5) * 0.18;
      paintBranches(s, cx, by - 4, a * 0.85, 7 + hashDet(seed, k, 5) * 3, 2, 3, seed * 31 + k, 0.24);
    }
    // Lattice cross-ties for the fine net look
    for (let k = 0; k < 26; k++) {
      const a = -1.0 + hashDet(seed, k, 7) * 2.0;
      const r = 7 + hashDet(seed, k, 9) * Math.min(s.h - 18, 17);
      const x0 = cx + Math.sin(a) * r;
      const y0 = by - 4 - Math.cos(a) * r * 0.95;
      s.mLine(x0, y0, x0 + Math.cos(a) * 4, y0 + Math.sin(a) * 4, 1);
    }
    s.bake().selOut();
    for (let k = 0; k < 14; k++) {
      const a = -1.0 + hashDet(seed, k, 11) * 2.0;
      const r = 8 + hashDet(seed, k, 13) * (s.h - 14);
      s.pxOn(cx + Math.sin(a) * r, by - 4 - Math.cos(a) * r, mixHex(mid, 0xfff1d6, 0.55));
    }
  };
}

/** Bulb-tipped anemone: stocky column with swaying tentacle crown. */
function anemone(column: number, tentacle: number): DecalPainter {
  return (s) => {
    const cx = s.w * 0.5;
    const by = s.h - 1;
    s.mat(ramp(column)).mPoly([cx - 7, by + 1, cx + 7, by + 1, cx + 6, by - 8, cx - 6, by - 8]);
    s.mEllipse(cx, by - 8, 7, 3);
    s.mat(ramp(tentacle), { vgrad: 0.4 });
    for (let k = 0; k < 13; k++) {
      const a = -1.45 + (k / 12) * 2.9;
      const len = 9 + hashDet(k, 3, 17) * 6;
      const mx = cx + Math.sin(a) * len * 0.55 + Math.sin(k * 1.7) * 1.5;
      const my = by - 9 - Math.cos(a) * len * 0.55;
      const ex = cx + Math.sin(a) * len;
      const ey = by - 9 - Math.cos(a) * len * 0.9;
      s.mTube([cx + Math.sin(a) * 3, by - 9, mx, my, ex, ey], 1.2, 0.8);
      s.mEllipse(ex, ey, 1.5, 1.5);
    }
    s.bake().selOut();
    for (let k = 0; k < 13; k += 2) {
      const a = -1.45 + (k / 12) * 2.9;
      const len = 9 + hashDet(k, 3, 17) * 6;
      s.pxOn(cx + Math.sin(a) * len - 0.5, by - 9 - Math.cos(a) * len * 0.9 - 1, mixHex(tentacle, 0xffffff, 0.6));
    }
  };
}

/** Tuft of ribbon sea-grass blades leaning with the current. */
function seaGrass(mid: number, seed: number): DecalPainter {
  return (s) => {
    const by = s.h;
    for (let k = 0; k < 9; k++) {
      const bx = 4 + (k / 8) * (s.w - 8) + (hashDet(seed, k, 1) - 0.5) * 3;
      const h = s.h * (0.5 + hashDet(seed, k, 2) * 0.46);
      const lean = (hashDet(seed, k, 3) - 0.35) * 10;
      s.mat(ramp(k % 3 === 0 ? mixHex(mid, 0xc8c04a, 0.3) : mid), { vgrad: 0.7 });
      s.mTube([bx, by, bx + lean * 0.3, by - h * 0.45, bx + lean * 0.8, by - h * 0.8, bx + lean, by - h + 1], 1.4, 0.6);
    }
    s.bake().selOut();
  };
}

/** Tiered plate / table coral: stacked flat shelves on a short stalk. */
function plateCoral(mid: number): DecalPainter {
  return (s) => {
    const cx = s.w * 0.5;
    const by = s.h;
    s.mat(ramp(mixHex(mid, 0x3a2a1a, 0.3))).mRect(cx - 3, by - 24, 6, 24);
    const tiers: ReadonlyArray<readonly [number, number, number]> = [
      [by - 6, s.w * 0.46, 4],
      [by - 15, s.w * 0.38, 3.5],
      [by - 24, s.w * 0.27, 3],
    ];
    for (const [ty, rx, ry] of tiers) {
      s.mat(ramp(mid), { vgrad: 1.4 }).mEllipse(cx + (ty % 3) - 1, ty, rx, ry);
      s.toneLine(cx - rx + 2, ty - ry * 0.4, cx + rx - 2, ty - ry * 0.4, 1, 1);
    }
    s.bake().selOut();
    for (const [ty, rx] of tiers) {
      for (let x = Math.ceil(cx - rx + 3); x < cx + rx - 3; x += 4) s.pxOn(x, ty + 1, mixHex(mid, 0x2a1a30, 0.4));
    }
  };
}

/** Staghorn / branching coral with rounded polyp tips. */
function branchCoral(mid: number, seed: number): DecalPainter {
  return (s) => {
    const cx = s.w * 0.5;
    const by = s.h;
    s.mat(ramp(mid), { vgrad: 0.8 });
    for (let k = 0; k < 4; k++) {
      const a = -0.75 + (k / 3) * 1.5;
      paintBranches(s, cx + (k - 1.5) * 3, by, a, s.h * 0.3, 4, 2, seed + k * 7, 0.42);
    }
    s.bake().selOut();
  };
}

/** Cluster of barrel tube sponges with dark oscula. */
function tubeSponge(mid: number): DecalPainter {
  return (s) => {
    const by = s.h;
    const tubes: ReadonlyArray<readonly [number, number, number]> = [
      [s.w * 0.3, s.h * 0.62, 5],
      [s.w * 0.6, s.h * 0.92, 6],
      [s.w * 0.82, s.h * 0.48, 4],
    ];
    for (const [tx, th, r] of tubes) {
      s.mat(ramp(mid), { vgrad: 0.6 }).mRect(tx - r, by - th + 2, r * 2, th - 2);
      s.mEllipse(tx, by - th + 2, r, 2.2);
      for (let y = Math.round(by - th + 6); y < by; y += 4) s.toneLine(tx - r, y, tx + r, y, 1, -0.6);
    }
    s.bake().selOut();
    for (const [tx, th, r] of tubes) s.ellipse(tx, by - th + 2, r - 1.6, 1.2, mixHex(mid, 0x120820, 0.78));
  };
}

/** Brain coral dome with meandering grooves. */
function brainCoral(mid: number): DecalPainter {
  return (s) => {
    const cx = s.w * 0.5;
    const by = s.h;
    s.mat(ramp(mid), { vgrad: 1.0 }).mEllipse(cx, by, s.w * 0.46, s.h * 0.9);
    for (let k = 0; k < 5; k++) {
      const yy = by - 3 - k * 3.5;
      s.toneWhere((x, py) => py === Math.round(yy + Math.sin(x * 0.7 + k) * 1.4), -1);
    }
    s.bake().selOut();
  };
}

/** Rounded slate boulder pile. */
function boulder(mid: number): DecalPainter {
  return (s) => {
    const by = s.h;
    s.mat(ramp(mid)).mEllipse(s.w * 0.36, by - s.h * 0.36, s.w * 0.32, s.h * 0.42);
    s.mat(ramp(mixHex(mid, 0x6a7a70, 0.3))).mEllipse(s.w * 0.68, by - s.h * 0.24, s.w * 0.26, s.h * 0.3);
    s.bake().selOut();
  };
}

/** Jagged karst limestone tower (Ha Long / Palawan) with vertical runnels and jungle tufts. */
function karstTower(seed: number): DecalPainter {
  return (s) => {
    const w = s.w;
    const h = s.h;
    const pts: number[] = [];
    const steps = 14;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = h - t * h * 0.84;
      const bulge = Math.sin(t * Math.PI * 0.9) * 0.08;
      const jag = Math.floor((hashDet(seed, i, 1) - 0.5) * 6);
      pts.push(w * (0.06 + t * 0.26 - bulge) + jag, y);
    }
    const crown = 6;
    for (let i = 1; i < crown; i++) {
      const t = i / crown;
      pts.push(w * (0.32 + t * 0.34), h * 0.16 - Math.sin(t * Math.PI) * h * 0.13 + Math.floor(hashDet(seed, i, 2) * 6));
    }
    for (let i = steps; i >= 0; i--) {
      const t = i / steps;
      const y = h - t * h * 0.84;
      const jag = Math.floor((hashDet(seed, i, 3) - 0.5) * 6);
      pts.push(w * (0.94 - t * 0.26 + Math.sin(t * 3.1) * 0.04) + jag, y);
    }
    s.mat(ramp(0xa9aea2, { contrast: 1.1 }), { vgrad: 0.5 }).mPoly(pts);
    for (let k = 0; k < 9; k++) {
      const rx = w * (0.2 + hashDet(seed, k, 4) * 0.6);
      const ry = h * (0.2 + hashDet(seed, k, 5) * 0.3);
      s.toneLine(rx, ry, rx + (hashDet(seed, k, 6) - 0.5) * 4, ry + h * (0.2 + hashDet(seed, k, 7) * 0.4), 1.4, -1);
    }
    const rock = s.group;
    // Broken bedding ledges (short, offset segments rather than a ruled grid)
    for (let k = 0; k < 7; k++) {
      const yy = h * (0.28 + hashDet(seed, k, 12) * 0.62);
      const x0 = w * hashDet(seed, k, 13) * 0.5;
      const x1 = x0 + w * (0.2 + hashDet(seed, k, 14) * 0.35);
      const tilt = (hashDet(seed, k, 8) - 0.5) * 5;
      s.toneLine(x0, yy, x1, yy + tilt, 1, -1.1, rock);
      s.toneLine(x0, yy - 1, x1, yy - 1 + tilt, 1, 0.7, rock);
    }
    // Sculpted volume: lit left flank, core shadow down the right flank, deep base
    s.toneWhere((x, y) => x > w * (0.6 + Math.sin(y * 0.09 + seed) * 0.06), -0.9, rock);
    s.toneWhere((x, y) => x > w * (0.78 + Math.sin(y * 0.13) * 0.04), -0.6, rock);
    s.toneWhere((x, y) => x < w * (0.36 + Math.sin(y * 0.11 + seed) * 0.05), 0.5, rock);
    s.toneWhere((_x, y) => y > h * 0.86, -0.6, rock);
    const green = ramp(0x4f7a3a);
    for (let k = 0; k < 18; k++) {
      const t = hashDet(seed, k, 9);
      const crownTuft = k < 7;
      const gy = crownTuft ? h * 0.06 + hashDet(seed, k, 10) * h * 0.1 : h * (0.25 + t * 0.6);
      const gx = crownTuft ? w * (0.28 + t * 0.44) : w * (0.18 + hashDet(seed, k, 11) * 0.64);
      if (!crownTuft && !s.isSolid(Math.floor(gx), Math.floor(gy) + 3)) continue;
      s.mat(green, { vgrad: 0.6 }).mEllipse(gx, gy, 3 + t * 4, 2 + t * 2);
    }
    s.bake(-0.55, -1).selOut();
  };
}

/** Leaning coconut palm with drooping fronds. */
function palmTree(lean: number): DecalPainter {
  return (s) => {
    const w = s.w;
    const h = s.h;
    const bx = w * 0.5 - lean * 6;
    const tx = w * 0.5 + lean * 10;
    const ty = h * 0.26;
    const trunk = [bx, h, bx + lean * 2, h * 0.7, bx + lean * 6, h * 0.45, tx, ty];
    s.mat(ramp(0x8a6a44), { vgrad: 0.3 }).mTube(trunk, 2.6, 1.6);
    const trunkGroup = s.group;
    for (let y = Math.floor(ty) + 3; y < h - 2; y += 3) s.toneWhere((_x, py) => py === y, -1, trunkGroup);
    for (let k = 0; k < 7; k++) {
      const a = -2.5 + (k / 6) * 5.0;
      const len = w * (0.36 + hashDet(k, 3, 7) * 0.1);
      const ex = tx + Math.sin(a) * len;
      const ey = ty + len * 0.42 - Math.cos(a) * len * 0.4;
      const mx = tx + Math.sin(a) * len * 0.55;
      const my = ty - Math.abs(Math.cos(a)) * len * 0.24 - 2;
      s.mat(ramp(k % 2 === 0 ? 0x3f8a3a : 0x4f9a46), { vgrad: 0.3 }).mTube([tx, ty, mx, my, ex, ey], 2.4, 0.7);
      for (let f = 1; f < 6; f++) {
        const ft = f / 6;
        const fx = tx + (ex - tx) * ft;
        const fy = (1 - ft) * (1 - ft) * ty + 2 * (1 - ft) * ft * my + ft * ft * ey;
        s.mLine(fx, fy, fx + Math.sin(a) * 2, fy + 4, 1);
      }
    }
    s.mat(ramp(0x6a4a24)).mEllipse(tx - 2, ty + 3, 2, 2);
    s.mEllipse(tx + 2, ty + 4, 2, 2);
    s.bake().selOut();
  };
}

/** Sushi shack perched on stilts over the lagoon: thatched roof, lanterns, noren & a lit window. */
function stiltShack(): DecalPainter {
  return (s) => {
    const w = s.w;
    const h = s.h;
    const deckY = Math.round(h * 0.62);
    const wood = ramp(0x7a5232);
    const dark = ramp(0x4a2e1c);
    s.mat(dark, { vgrad: 0.2 });
    for (let k = 0; k < 5; k++) s.mRect(w * 0.12 + k * w * 0.19, deckY, 3, h - deckY);
    s.mLine(w * 0.12, deckY + 4, w * 0.5, h - 6, 1.5);
    s.mLine(w * 0.88, deckY + 4, w * 0.5, h - 6, 1.5);
    s.mat(wood, { vgrad: 0.2 }).mRect(w * 0.04, deckY - 4, w * 0.92, 5);
    s.mat(ramp(0xb58a58), { vgrad: 0.5 }).mRect(w * 0.16, h * 0.34, w * 0.68, deckY - 4 - h * 0.34);
    const wallGroup = s.group;
    for (let x = Math.floor(w * 0.16) + 4; x < w * 0.84; x += 5) s.toneWhere((px) => px === x, -1, wallGroup);
    s.mat(ramp(0xc9a052), { vgrad: 1.0 }).mPoly([w * 0.02, h * 0.37, w * 0.5, h * 0.04, w * 0.98, h * 0.37, w * 0.9, h * 0.41, w * 0.1, h * 0.41]);
    for (let k = 0; k < 6; k++) {
      const yy = h * (0.12 + k * 0.045);
      s.toneLine(0, yy + 3, w, yy, 1, -1);
    }
    s.mat(dark).mRect(w * 0.04, deckY - 11, w * 0.92, 2);
    for (let x = w * 0.06; x < w * 0.95; x += 6) s.mRect(x, deckY - 11, 1.5, 8);
    s.bake().selOut();
    s.rect(w * 0.24, h * 0.44, w * 0.2, h * 0.1, 0xffc35a);
    s.rect(w * 0.24, h * 0.44, w * 0.2, 2, 0xffe6a0);
    s.rect(w * 0.54, h * 0.44, w * 0.22, h * 0.07, 0xc8323a);
    for (let x = Math.floor(w * 0.54) + 3; x < w * 0.76; x += 4) s.rect(x, h * 0.44 + 2, 1, h * 0.07 - 2, 0x8a1c28);
    s.rect(w * 0.4, h * 0.36, w * 0.2, 4, 0x2a1a12);
    s.rect(w * 0.41, h * 0.365, w * 0.18, 2, 0xf2e2c0);
    for (const lx of [w * 0.14, w * 0.86]) {
      s.ellipse(lx, h * 0.47, 2.5, 3.2, 0xff7a3a);
      s.px(lx - 1, h * 0.46, 0xffd890);
    }
  };
}

/** Hanging wooden menu plaque (oshinagaki) with brush-stroke glyphs and a red seal. */
function menuPlaque(seed: number): DecalPainter {
  return (s) => {
    const w = s.w;
    const h = s.h;
    s.mat(ramp(0x6e4526), { vgrad: 0.4 }).mRect(0, 0, w, h);
    s.mat(ramp(0xe9d9b4), { vgrad: 0.2 }).mRect(3, 3, w - 6, h - 6);
    s.bake();
    const ink = 0x2a1810;
    for (let col = 0; col < 2; col++) {
      const gx = w - 8 - col * 7;
      let y = 6;
      for (let k = 0; k < 4 && y < h - 10; k++) {
        const kind = Math.floor(hashDet(seed, col * 9 + k, 1) * 4);
        s.rect(gx - 2, y, 5, 1, ink);
        if (kind === 0) s.rect(gx, y, 1, 5, ink);
        else if (kind === 1) {
          s.rect(gx - 2, y + 2, 5, 1, ink);
          s.rect(gx - 2, y + 4, 5, 1, ink);
        } else if (kind === 2) {
          s.rect(gx - 2, y, 1, 5, ink);
          s.rect(gx + 2, y, 1, 5, ink);
        } else {
          s.px(gx - 1, y + 2, ink);
          s.px(gx + 1, y + 3, ink);
          s.rect(gx - 2, y + 4, 5, 1, ink);
        }
        y += 7;
      }
    }
    s.rect(4, h - 9, 4, 4, 0xc0302c);
    s.px(5, h - 8, 0xf08070);
  };
}

/** Gnarled sakura branch reaching in from the right edge, heavy with dark-pink pixel blossom clusters. */
function sakuraBranch(seed: number): DecalPainter {
  return (s) => {
    const w = s.w;
    const h = s.h;
    const bark = ramp(0x4a2a26);
    // main limb entering from the upper-right, drooping toward the left
    const pts: number[] = [];
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      pts.push(w - 1 - t * (w * 0.92), h * 0.16 + Math.sin(t * 2.6) * h * 0.22 + t * h * 0.22 + (hashDet(seed, k, 3) - 0.5) * 4);
    }
    s.mat(bark, { vgrad: 0.5 });
    for (let k = 0; k < 8; k++) s.mLine(pts[k * 2]!, pts[k * 2 + 1]!, pts[k * 2 + 2]!, pts[k * 2 + 3]!, Math.max(1.5, 5 - k * 0.5));
    // side twigs
    const tips: number[] = [];
    for (let k = 1; k < 8; k++) {
      const bx = pts[k * 2]!;
      const by = pts[k * 2 + 1]!;
      const up = hashDet(seed, k, 7) > 0.5 ? -1 : 1;
      const tx = bx - 6 - hashDet(seed, k, 11) * 10;
      const ty = by + up * (5 + hashDet(seed, k, 13) * 9);
      s.mLine(bx, by, tx, ty, 1.5);
      tips.push(tx, ty);
    }
    for (let k = 0; k <= 8; k += 2) tips.push(pts[k * 2]!, pts[k * 2 + 1]!);
    // blossom clusters (two tone pink, baked & outlined)
    s.mat(ramp(0xd0507a), { vgrad: 0.6 });
    for (let k = 0; k < tips.length; k += 2) {
      const cx = tips[k]!;
      const cy = tips[k + 1]!;
      const n = 3 + Math.floor(hashDet(seed, k, 17) * 3);
      for (let j = 0; j < n; j++) {
        s.mEllipse(cx + (hashDet(seed, k * 5 + j, 19) - 0.5) * 9, cy + (hashDet(seed, k * 5 + j, 23) - 0.5) * 7, 2.6, 2.3);
      }
    }
    s.bake().selOut();
    // pale petal hearts, falling petals
    for (let k = 0; k < tips.length; k += 2) {
      s.px(tips[k]! - 1, tips[k + 1]! - 1, 0xffd2e2);
      s.px(tips[k]! + 2, tips[k + 1]! + 1, 0xffe8f0);
    }
    for (let k = 0; k < 7; k++) {
      s.px(hashDet(seed, k, 29) * w * 0.85, h * 0.55 + hashDet(seed, k, 31) * h * 0.42, k % 2 === 0 ? 0xf08ab0 : 0xc04070);
    }
  };
}

const DECAL_DEFS: ReadonlyArray<readonly [string, number, number, DecalPainter]> = [
  ["sakura_a", 120, 64, sakuraBranch(5)],
  ["sakura_b", 96, 56, sakuraBranch(19)],
  ["karst_a", 112, 176, karstTower(11)],
  ["karst_b", 96, 150, karstTower(29)],
  ["karst_c", 128, 132, karstTower(53)],
  ["shack", 128, 120, stiltShack()],
  ["palm_a", 72, 96, palmTree(0.7)],
  ["palm_b", 64, 84, palmTree(-0.5)],
  ["fan_red", 56, 48, seaFan(0xc4504a, 3)],
  ["fan_violet", 52, 46, seaFan(0x8a5ac8, 7)],
  ["fan_ochre", 48, 40, seaFan(0xcf9a3e, 13)],
  ["anemone_teal", 40, 32, anemone(0xb86a7a, 0x5fc4b4)],
  ["anemone_pink", 36, 30, anemone(0x6a8a5a, 0xf08aa8)],
  ["grass_a", 36, 40, seaGrass(0x4f8f4a, 5)],
  ["grass_b", 30, 30, seaGrass(0x3f7a6a, 9)],
  ["plate_ochre", 60, 36, plateCoral(0xc89a4a)],
  ["plate_teal", 52, 32, plateCoral(0x4a9a8e)],
  ["branch_teal", 44, 40, branchCoral(0x3f9c94, 17)],
  ["branch_red", 40, 36, branchCoral(0xc0605a, 23)],
  ["sponge_violet", 30, 44, tubeSponge(0x8a5aa8)],
  ["sponge_ochre", 26, 38, tubeSponge(0xb8843a)],
  ["brain", 36, 22, brainCoral(0x9aa04e)],
  ["boulder", 44, 24, boulder(0x5a6a74)],
  ["plaque_a", 24, 44, menuPlaque(3)],
  ["plaque_b", 24, 40, menuPlaque(8)],
];

let decalAtlasCache: DecalAtlas | null = null;

/** One-time startup bake of every pixel-art decal into a NearestFilter DataTexture atlas. */
export function createDecalAtlas(): DecalAtlas {
  if (decalAtlasCache) return decalAtlasCache;
  const W = 512;
  const pad = 2;
  const order = [...DECAL_DEFS].sort((a, b) => b[2] - a[2]);
  const placed: Array<readonly [string, number, number, PixelSurface]> = [];
  let x = 0;
  let y = 0;
  let shelfH = 0;
  for (const [name, w, h, paint] of order) {
    if (x + w + pad > W) {
      x = 0;
      y += shelfH + pad;
      shelfH = 0;
    }
    const s = new PixelSurface(w, h);
    paint(s);
    placed.push([name, x, y, s]);
    x += w + pad;
    shelfH = Math.max(shelfH, h);
  }
  let H = 64;
  while (H < y + shelfH) H *= 2;
  const data = new Uint8Array(W * H * 4);
  const rects = new Map<string, DecalRect>();
  for (const [name, ox, oy, s] of placed) {
    for (let py = 0; py < s.h; py++) {
      for (let px = 0; px < s.w; px++) {
        const si = (py * s.w + px) * 4;
        const di = ((oy + py) * W + ox + px) * 4;
        data[di] = s.data[si]!;
        data[di + 1] = s.data[si + 1]!;
        data[di + 2] = s.data[si + 2]!;
        data[di + 3] = s.data[si + 3]!;
      }
    }
    // flipY=false: row 0 of the data is v=0, so the painted top sits at v0.
    rects.set(name, { u0: ox / W, v0: oy / H, u1: (ox + s.w) / W, v1: (oy + s.h) / H, aspect: s.w / s.h });
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  decalAtlasCache = { texture: tex, rects };
  return decalAtlasCache;
}

/**
 * Instanced pixel-art billboard decal material (reef flora, karst towers, palms,
 * shack, plaques). Per-instance: aRect (atlas uv rect), aTint (rgb multiplier +
 * atmospheric haze amount), aSway (amplitude, phase). Exponential-squared fog,
 * scene light scale, top-edge sun rim, crisp alpha cut-out with depth writes.
 */
export function createDecalMaterial(atlas: THREE.DataTexture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    transparent: false,
    depthWrite: true,
    toneMapped: false,
    fog: false,
    uniforms: {
      uAtlas: { value: atlas },
      uAtlasTexel: { value: new THREE.Vector2(1 / Math.max(1, (atlas.image as { width: number }).width), 1 / Math.max(1, (atlas.image as { height: number }).height)) },
      uTime: { value: 0 },
      uFogColor: { value: new THREE.Color("#1f7a91") },
      uFogDensity: { value: 0.0 },
      uHazeColor: { value: new THREE.Color("#a9c8d4") },
      uLight: { value: new THREE.Color(1, 1, 1) },
      uSunRim: { value: 0.0 },
      uRimColor: { value: new THREE.Color("#fff2cf") },
      uLampPos: { value: new THREE.Vector2() },
      uLampDir: { value: new THREE.Vector3(1, 0, 0) },
      uLampColor: { value: new THREE.Color("#ffc46a") },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aRect;
      attribute vec4 aTint;
      attribute vec2 aSway;
      uniform float uTime;
      varying vec2 vUv;
      varying vec4 vTint;
      varying float vFogDepth;
      varying vec2 vWorldXY;
      void main() {
        vUv = vec2(mix(aRect.x, aRect.z, uv.x), mix(aRect.w, aRect.y, uv.y));
        vTint = aTint;
        vec3 p = position;
        float top = uv.y * uv.y;
        p.x += sin(uTime * 1.25 + aSway.y) * aSway.x * top;
        vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
        vWorldXY = wp.xy;
        vec4 mv = viewMatrix * wp;
        vFogDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAtlas;
      uniform vec2 uAtlasTexel;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uHazeColor;
      uniform vec3 uLight;
      uniform float uSunRim;
      uniform vec3 uRimColor;
      uniform vec2 uLampPos;
      uniform vec3 uLampDir;
      uniform vec3 uLampColor;
      uniform int uColorblind;
      varying vec2 vUv;
      varying vec4 vTint;
      varying float vFogDepth;
      varying vec2 vWorldXY;

      ${COLORBLIND_GLSL}

      vec3 toSrgb(vec3 c) { return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2)); }

      void main() {
        vec4 tex = texture2D(uAtlas, vUv);
        if (tex.a < 0.5) discard;
        float above = texture2D(uAtlas, vUv - vec2(0.0, uAtlasTexel.y)).a;
        float rimTop = 1.0 - step(0.5, above);
        vec3 col = tex.rgb * vTint.rgb * toSrgb(uLight);
        col = mix(col, toSrgb(uRimColor), rimTop * uSunRim);
        // Warm golden headlamp cone/halo falloff (deep zone / night dive)
        float lampBoost = 0.0;
        if (uLampDir.z > 0.01) {
          vec2 delta = vWorldXY - uLampPos;
          float dist = length(delta);
          vec2 dir = dist > 0.001 ? delta / dist : uLampDir.xy;
          float cone = smoothstep(0.66, 0.95, dot(dir, normalize(uLampDir.xy)));
          float reach = 1.0 - smoothstep(1.5, 19.0, dist);
          lampBoost = clamp((cone * reach + exp(-dist * 0.3) * 0.6) * uLampDir.z, 0.0, 1.3);
          col *= vec3(1.0) + toSrgb(uLampColor) * lampBoost * 1.6;
          col = mix(col, toSrgb(uLampColor), rimTop * lampBoost * 0.3);
        }
        col = mix(col, toSrgb(uHazeColor), clamp(vTint.a, 0.0, 1.0));
        float fogF = (1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth)) * (1.0 - min(1.0, lampBoost) * 0.6);
        col = mix(col, toSrgb(uFogColor), clamp(fogF, 0.0, 1.0));
        gl_FragColor = vec4(applyColorblind(col, uColorblind), 1.0);
      }
    `,
  });
}

/** Unit billboard quad anchored at its bottom-center (so instance position = ground contact). */
export function createDecalQuadGeometry(): THREE.PlaneGeometry {
  const g = new THREE.PlaneGeometry(1, 1);
  g.translate(0, 0.5, 0);
  return g;
}

const COLORBLIND_GLSL = /* glsl */ `
vec3 applyColorblind(vec3 c, int mode) {
  if (mode == 1) {
    return vec3(
      dot(c, vec3(0.625, 0.375, 0.0)),
      dot(c, vec3(0.70, 0.30, 0.0)),
      dot(c, vec3(0.0, 0.30, 0.70))
    );
  }
  if (mode == 2) {
    return vec3(
      dot(c, vec3(0.567, 0.433, 0.0)),
      dot(c, vec3(0.558, 0.442, 0.0)),
      dot(c, vec3(0.0, 0.242, 0.758))
    );
  }
  if (mode == 3) {
    return vec3(
      dot(c, vec3(0.95, 0.05, 0.0)),
      dot(c, vec3(0.0, 0.433, 0.567)),
      dot(c, vec3(0.0, 0.475, 0.525))
    );
  }
  return c;
}
`;

/** Moody sky + depth-interpolated underwater vertical dome plane (zero harsh caustics). */
export function createOceanBackdropMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    depthWrite: false,
    depthTest: true,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uCamPos: { value: new THREE.Vector3() },
      uWaterTop: { value: new THREE.Color("#2c8ea5") },
      uWaterMid: { value: new THREE.Color("#1f7a91") },
      uWaterBot: { value: new THREE.Color("#135266") },
      uSkyZenith: { value: new THREE.Color("#2e79b8") },
      uSkyMid: { value: new THREE.Color("#73b9d9") },
      uSkyHorizon: { value: new THREE.Color("#d9edf2") },
      uSunCol: { value: new THREE.Color("#fff3d1") },
      uSunStrength: { value: 1.0 },
      uShaftStrength: { value: 1.0 },
      uDanger: { value: 0 },
      uHitPulse: { value: 0 },
      uNightDive: { value: 0 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uCamPos;
      uniform vec3 uWaterTop;
      uniform vec3 uWaterMid;
      uniform vec3 uWaterBot;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHorizon;
      uniform vec3 uSunCol;
      uniform float uSunStrength;
      uniform float uShaftStrength;
      uniform float uDanger;
      uniform float uHitPulse;
      uniform float uNightDive;
      uniform int uColorblind;
      varying vec3 vWorldPos;
      varying vec2 vUv;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise2(p);
          p = p * 2.03 + vec2(17.1, 9.2);
          a *= 0.5;
        }
        return v;
      }

      vec3 toSrgb(vec3 c) {
        return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
      }

      ${COLORBLIND_GLSL}

      void main() {
        vec3 waterTop = toSrgb(uWaterTop);
        vec3 waterMid = toSrgb(uWaterMid);
        vec3 waterBot = toSrgb(uWaterBot);
        vec3 skyZenith = toSrgb(uSkyZenith);
        vec3 skyMid = toSrgb(uSkyMid);
        vec3 skyHorizon = toSrgb(uSkyHorizon);
        vec3 sunCol = toSrgb(uSunCol);
        vec3 col;
        float wy = vWorldPos.y;
        float underwaterMask = smoothstep(-2.0, -10.5, uCamPos.y);
        float skyMix = step(0.0, wy) * (1.0 - underwaterMask);
        if (skyMix > 0.001) {
          float h = clamp(wy / 34.0, 0.0, 1.0);
          vec3 skyCol = mix(skyHorizon, skyMid, smoothstep(0.0, 0.34, h));
          skyCol = mix(skyCol, skyZenith, smoothstep(0.28, 1.0, h));

          // Blazing radiant sun: HDR white-gold core (feeds the bloom), warm scattering corona,
          // slow-turning sunburst rays and a faint prismatic circular lens halo
          vec2 sunPos = vec2(-27.5, 11.4);
          vec2 sdv = (vWorldPos.xy - sunPos) * vec2(0.78, 1.0);
          float sd = length(sdv);
          float halo = exp(-sd * 0.075) * 0.5 * uSunStrength;
          float core = smoothstep(3.3, 1.1, sd) * 1.55 * uSunStrength;
          skyCol += sunCol * halo + mix(sunCol, vec3(1.0, 0.98, 0.9), 0.6) * core;
          float ang = atan(sdv.y, sdv.x);
          float rays = pow(abs(sin(ang * 7.0 + uTime * 0.03)), 10.0) + 0.6 * pow(abs(sin(ang * 11.0 - uTime * 0.02 + 1.3)), 14.0);
          skyCol += vec3(1.0, 0.9, 0.66) * rays * exp(-sd * 0.06) * smoothstep(2.0, 5.0, sd) * 0.16 * uSunStrength;
          float ring = exp(-pow((sd - 8.6) / 0.75, 2.0));
          vec3 prism = mix(vec3(1.0, 0.72, 0.5), vec3(0.62, 0.9, 1.0), smoothstep(7.8, 9.4, sd));
          skyCol += prism * ring * 0.085 * uSunStrength;

          // Huge luminous white-gold horizon sunburst: a broad flattened glow pooled on the
          // horizon beneath the sun, a golden haze band and an anamorphic waterline streak
          float horizonBand = exp(-wy * 0.36) * (0.55 + 0.45 * exp(-abs(vWorldPos.x - sunPos.x) * 0.03));
          vec3 flareCol = mix(sunCol, vec3(1.0, 0.8, 0.5), 0.5);
          skyCol += flareCol * horizonBand * 0.42 * uSunStrength;
          float burst = exp(-length((vWorldPos.xy - vec2(sunPos.x * 0.85, 0.6)) * vec2(0.03, 0.26)));
          skyCol += vec3(1.0, 0.95, 0.8) * burst * 0.62 * uSunStrength;
          float streak = exp(-abs(wy - 0.35) * 3.0) * exp(-abs(vWorldPos.x - sunPos.x) * 0.018);
          skyCol += vec3(1.0, 0.88, 0.62) * streak * 0.34 * uSunStrength;

          // Layered painterly coastal cumulus cloud bands receding softly toward horizon
          vec2 cuv = vec2(vWorldPos.x * 0.024 + uTime * 0.0055, (wy - 3.0) * 0.085);
          float cloudBand = smoothstep(0.04, 0.24, h) * (1.0 - smoothstep(0.56, 0.90, h));
          float cShape = fbm(cuv);
          float cMask = smoothstep(0.51, 0.74, cShape) * cloudBand;
          float cShade = fbm(cuv + vec2(0.18, -0.22));
          vec3 cloudShadow = mix(skyMid, vec3(0.76, 0.87, 0.92), 0.58);
          vec3 cloudLit = mix(vec3(0.95, 0.98, 0.99), sunCol, 0.26 * uSunStrength);
          vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.36, 0.72, cShade));
          col = mix(skyCol, cloudCol, cMask * 0.72);
        }
        if (skyMix < 0.999) {
          // Moody underwater teal-slate depth gradient anchored smoothly around camera vertical span
          float relY = clamp((wy - uCamPos.y) / 30.0 * 0.5 + 0.5, 0.0, 1.0);
          vec3 uwCol = mix(waterBot, waterMid, smoothstep(0.0, 0.52, relY));
          uwCol = mix(uwCol, waterTop, smoothstep(0.48, 1.0, relY));

          float depth = max(0.0, -wy);
          // Subtle glowing backlit sinkhole throat near center in Shallows & upper Medium Depth
          float centerGlow = exp(-pow(vWorldPos.x * 0.036, 2.0));
          float surfWindow = exp(-depth * 0.024) * centerGlow * mix(1.0, 0.16, uNightDive);
          uwCol += vec3(0.13, 0.30, 0.33) * surfWindow * (0.45 + 0.55 * relY);

          // Broad, quiet diagonal sunlit volumetric god-ray shafts (never busy sine stripes)
          if (uShaftStrength > 0.005) {
            float skewX = vWorldPos.x - depth * 0.26;
            float rayA = smoothstep(0.42, 0.94, 0.5 + 0.5 * sin(skewX * 0.19 + uTime * 0.16));
            float rayB = smoothstep(0.48, 0.96, 0.5 + 0.5 * sin(skewX * 0.11 - 1.4 - uTime * 0.10));
            float ray = (rayA * 0.62 + rayB * 0.38) * exp(-depth * 0.021) * exp(-pow(vWorldPos.x * 0.032, 2.0));
            uwCol += vec3(0.24, 0.44, 0.44) * ray * 0.28 * uShaftStrength;
          }

          // Subtle soft pelagic haze near outer bottom depth edge
          float distShade = smoothstep(0.0, 0.95, abs(vUv.x - 0.5) * 1.45);
          uwCol *= mix(1.0, 0.80, distShade * 0.65);
          col = skyMix > 0.001 ? mix(uwCol, col, skyMix) : uwCol;
        }

        // Crisp subtle edge danger / damage vignette feedback
        vec2 edge = (vUv - 0.5) * 2.0;
        float vig = smoothstep(0.58, 1.32, length(edge));
        col *= mix(1.0, 0.78, vig * 0.45);
        float alert = max(uHitPulse * 0.55, uDanger * (0.18 + 0.12 * sin(uTime * 6.5)));
        col = mix(col, vec3(0.72, 0.08, 0.14), clamp(vig * alert, 0.0, 0.62));

        gl_FragColor = vec4(applyColorblind(col, uColorblind), 1.0);
      }
    `,
  });
}

/** Waterline foam anchors on the surface skyline: [x, z, half-width, strength]. */
const OCEAN_FOAM_ANCHORS: ReadonlyArray<readonly [number, number, number, number]> = [
  [-16.5, -24.0, 3.6, 0.85], // palm islet
  [-18.4, -23.4, 3.0, 0.6],
  [18.2, -22.6, 4.4, 0.8], // stilt sushi shack
  [25.0, -23.4, 2.6, 0.55],
  [-29.0, -29.0, 4.2, 0.62], // near karst towers
  [31.0, -29.0, 4.6, 0.62],
  [-36.0, -38.0, 5.0, 0.36], // mid karst towers (fainter with distance)
  [-22.0, -38.0, 3.4, 0.34],
  [22.0, -38.0, 4.4, 0.34],
  [37.0, -38.0, 4.0, 0.34],
];

/** Translucent animated 3D coastal sea plane with specular glint, foam wake, and cross-section crest line. */
export function createOceanSurfaceMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uDeepCol: { value: new THREE.Color("#135c73") },
      uShallowCol: { value: new THREE.Color("#298fa6") },
      uSkyReflect: { value: new THREE.Color("#a8d9e8") },
      uSunCol: { value: new THREE.Color("#fff5d6") },
      uSunStrength: { value: 1.0 },
      uBoatWakeX: { value: 0 },
      uFoamAnchors: { value: OCEAN_FOAM_ANCHORS.map((a) => new THREE.Vector4(a[0], a[1], a[2], a[3])) },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vWorldPos;
      varying float vWaveH;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float w1 = sin(wp.x * 0.28 + uTime * 1.35 + wp.z * 0.14) * 0.16;
        float w2 = cos(wp.x * 0.52 - uTime * 1.05 - wp.z * 0.32) * 0.09;
        float w3 = sin(wp.z * 0.46 + uTime * 0.85) * 0.07;
        float damp = smoothstep(54.0, 12.0, abs(wp.z));
        float h = (w1 + w2 + w3) * damp;
        wp.y += h;
        vWaveH = h;
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uDeepCol;
      uniform vec3 uShallowCol;
      uniform vec3 uSkyReflect;
      uniform vec3 uSunCol;
      uniform float uSunStrength;
      uniform float uBoatWakeX;
      uniform vec4 uFoamAnchors[${OCEAN_FOAM_ANCHORS.length}];
      uniform int uColorblind;
      varying vec3 vWorldPos;
      varying float vWaveH;

      ${COLORBLIND_GLSL}

      float wHash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 19.19);
        return fract(p.x * p.y);
      }

      void main() {
        vec3 deepCol = pow(max(uDeepCol, vec3(0.0)), vec3(1.0 / 2.2));
        vec3 shallowCol = pow(max(uShallowCol, vec3(0.0)), vec3(1.0 / 2.2));
        vec3 skyReflect = pow(max(uSkyReflect, vec3(0.0)), vec3(1.0 / 2.2));
        vec3 sunCol = pow(max(uSunCol, vec3(0.0)), vec3(1.0 / 2.2));
        float zDist = clamp(-vWorldPos.z / 52.0, 0.0, 1.0);
        vec3 base = mix(shallowCol, deepCol, smoothstep(0.0, 0.58, zDist));

        // Perturbed gentle ocean swell normal
        float nx = cos(vWorldPos.x * 0.55 + uTime * 1.65 + vWorldPos.z * 0.28) * 0.10
                 + cos(vWorldPos.x * 1.45 - uTime * 2.1 + vWorldPos.z * 0.92) * 0.045;
        float nz = sin(vWorldPos.z * 0.72 + uTime * 1.25 - vWorldPos.x * 0.22) * 0.11
                 + sin(vWorldPos.z * 1.95 + uTime * 1.85) * 0.045;
        vec3 N = normalize(vec3(-nx, 1.0, -nz));
        vec3 V = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);
        vec3 col = mix(base, skyReflect, clamp(fresnel * 0.72 + zDist * 0.34, 0.0, 0.88));

        // Subtle sunlit specular sparkle path
        vec3 L = normalize(vec3(-0.36, 0.42, -0.83));
        vec3 H = normalize(L + V);
        float specBroad = pow(max(dot(N, H), 0.0), 28.0) * 0.30 * uSunStrength;
        float specTight = pow(max(dot(N, H), 0.0), 160.0) * 0.85 * uSunStrength;
        col += sunCol * (specBroad + specTight);

        // Shimmering golden-white specular sun-path: a widening glitter road from the
        // low sun toward the viewer, broken into crisp pixel glints by the swell
        float sunPathX = cameraPosition.x + (-27.5 - cameraPosition.x) * clamp((cameraPosition.z - vWorldPos.z) / (cameraPosition.z + 64.0), 0.0, 1.0);
        float pathW = mix(1.1, 6.5, smoothstep(0.0, 0.85, zDist));
        float pathMask = exp(-pow((vWorldPos.x - sunPathX) / pathW, 2.0)) * smoothstep(-0.05, 0.12, zDist);
        vec2 gcell = floor(vec2(vWorldPos.x * 2.6, vWorldPos.z * 5.5 + uTime * 1.7));
        float glint = step(0.86 - pathMask * 0.3, wHash(gcell + floor(uTime * 3.0) * 0.37)) * step(0.0, nx + nz * 0.6);
        col += mix(sunCol, vec3(1.0, 0.86, 0.52), 0.35) * pathMask * (0.16 + glint * 1.35) * uSunStrength;

        // Bright white waterline foam collar hugging the trawler hull (+ soft lapping ring)
        vec2 wakeP = vec2((vWorldPos.x - uBoatWakeX - 0.45) / 6.7, (vWorldPos.z + 0.3) / 2.55);
        float wd = length(wakeP);
        float lap = 0.05 * sin(uTime * 2.4 + vWorldPos.x * 0.8) + 0.025 * sin(uTime * 3.7 - vWorldPos.x * 1.9);
        float rippleRing = smoothstep(0.07, 0.0, abs(wd - (1.1 + lap)));
        float collar = smoothstep(1.02 + lap, 0.9, wd) * smoothstep(0.55, 0.8, wd);
        float chunk = step(0.38, wHash(floor(vWorldPos.xz * vec2(5.0, 9.0)) + floor(uTime * 4.0)));
        float foam = clamp(rippleRing * 0.62 + collar * (0.72 + 0.28 * chunk), 0.0, 0.96);

        // Waterline foam lapping the bases of karst islets, reef rocks & the stilt shack
        for (int i = 0; i < ${OCEAN_FOAM_ANCHORS.length}; i++) {
          vec4 fa = uFoamAnchors[i];
          float along = smoothstep(fa.z, fa.z - 1.2, abs(vWorldPos.x - fa.x));
          float band = exp(-pow((vWorldPos.z - fa.y - 0.9 - 0.3 * sin(uTime * 1.6 + vWorldPos.x)) / 1.05, 2.0));
          float brk = 0.55 + 0.45 * step(0.35, wHash(floor(vec2(vWorldPos.x * 3.0, uTime * 2.0 + fa.x))));
          foam = max(foam, along * band * brk * fa.w);
        }

        // Delicate backlit crest highlights along gentle swells and soft feathered foreground cut
        float crest = smoothstep(0.16, 0.29, vWaveH) * (1.0 - zDist) * 0.30;
        float waveCutZ = 2.0 + sin(vWorldPos.x * 0.42 + uTime * 1.3) * 0.35;
        float cutLine = smoothstep(0.65, 0.0, abs(vWorldPos.z - waveCutZ)) * 0.38;
        float frontFade = smoothstep(3.6, 1.2, vWorldPos.z);
        foam = clamp(foam + crest + cutLine, 0.0, 0.90);
        col = mix(col, vec3(0.89, 0.96, 0.98), foam);

        float alpha = mix(0.42, 0.96, smoothstep(-0.2, 0.36, zDist)) * frontFade;
        alpha = max(alpha, foam * 0.84 * frontFade);
        // Translucent luminous sunlit teal portal when viewed from beneath during diving
        if (cameraPosition.y < -0.5) {
          col = mix(vec3(0.18, 0.56, 0.67), vec3(0.48, 0.84, 0.89), clamp(fresnel * 0.40 + crest + specBroad * 0.6, 0.0, 1.0));
          alpha = mix(0.32, 0.64, zDist);
        }

        gl_FragColor = vec4(applyColorblind(col, uColorblind), alpha);
      }
    `,
  });
}

/** Velvety moonlit night bay sky backdrop for the open-air seaside sushi bar. */
export function createNightBayBackdropMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    depthWrite: false,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform int uColorblind;
      varying vec3 vWorldPos;

      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      ${COLORBLIND_GLSL}

      void main() {
        float h = clamp((vWorldPos.y + 1.0) / 17.5, 0.0, 1.0);
        vec3 zenith = vec3(0.024, 0.055, 0.125);
        vec3 mid = vec3(0.058, 0.132, 0.248);
        vec3 horizon = vec3(0.118, 0.238, 0.365);
        vec3 col = mix(horizon, mid, smoothstep(0.0, 0.42, h));
        col = mix(col, zenith, smoothstep(0.36, 1.0, h));

        // Faint warm coastal sky glow mirrored subtly behind the moonlit veranda
        col += vec3(0.08, 0.045, 0.02) * exp(-h * 5.0) * 0.45;

        // Luminous full moon framed cleanly inside the wide unobstructed central bay span
        vec2 moonPos = vec2(2.4, 3.25);
        float md = length(vWorldPos.xy - moonPos);
        col += vec3(0.38, 0.56, 0.78) * exp(-md * 0.14) * 0.34;
        col += vec3(0.95, 0.92, 0.80) * exp(-md * 0.52) * 0.52;
        float disk = smoothstep(1.62, 1.44, md);
        float mare = smoothstep(0.35, 0.85, sin(vWorldPos.x * 1.9) * cos(vWorldPos.y * 2.1 + 0.6));
        vec3 moonCol = mix(vec3(0.99, 0.96, 0.86), vec3(0.86, 0.84, 0.76), mare * 0.24);
        col = mix(col, moonCol, disk);

        // Crisp subtle twinkling stars scattered above the horizon mist
        if (vWorldPos.y > 0.6) {
          vec2 cell = floor(vWorldPos.xy * 1.65);
          vec2 f = fract(vWorldPos.xy * 1.65) - 0.5;
          float r = hash21(cell);
          if (r > 0.925) {
            vec2 jitter = vec2(hash21(cell + 7.1), hash21(cell + 19.3)) - 0.5;
            float d = length(f - jitter * 0.55);
            float twinkle = 0.62 + 0.38 * sin(uTime * (1.8 + r * 3.5) + r * 40.0);
            float star = smoothstep(0.11, 0.015, d) * twinkle * smoothstep(0.6, 4.2, vWorldPos.y) * smoothstep(1.8, 3.2, md);
            col += mix(vec3(0.78, 0.90, 1.0), vec3(1.0, 0.94, 0.80), fract(r * 13.7)) * star * 0.9;
          }
        }

        // Wispy translucent night sea clouds drifting softly past moon halo
        float cloud = sin(vWorldPos.x * 0.18 + uTime * 0.05) * cos(vWorldPos.x * 0.09 - vWorldPos.y * 0.32);
        float cMask = smoothstep(0.45, 0.92, cloud) * smoothstep(0.8, 3.5, vWorldPos.y) * (1.0 - smoothstep(5.5, 9.0, vWorldPos.y));
        col = mix(col, vec3(0.20, 0.34, 0.49) + vec3(0.18, 0.17, 0.13) * exp(-md * 0.22), cMask * 0.24);

        gl_FragColor = vec4(applyColorblind(col, uColorblind), 1.0);
      }
    `,
  });
}

/** Animated moonlit ocean bay water plane stretching outward behind the sushi veranda railing. */
/** Max harbor / boat light sources reflected as soft vertical color columns on the night bay. */
export const NIGHT_BAY_MAX_LIGHTS = 24;

export function createNightBayWaterMaterial(): THREE.ShaderMaterial {
  const lights: THREE.Vector4[] = [];
  const colors: THREE.Color[] = [];
  for (let i = 0; i < NIGHT_BAY_MAX_LIGHTS; i++) {
    lights.push(new THREE.Vector4(0, 0, 0, 0));
    colors.push(new THREE.Color(0, 0, 0));
  }
  return new THREE.ShaderMaterial({
    depthWrite: true,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uColorblind: { value: 0 },
      // xyz = light world position (x, y, z), w = strength (0 = unused slot)
      uLights: { value: lights },
      uLightCols: { value: colors },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform int uColorblind;
      uniform vec4 uLights[${NIGHT_BAY_MAX_LIGHTS}];
      uniform vec3 uLightCols[${NIGHT_BAY_MAX_LIGHTS}];
      varying vec3 vWorldPos;

      ${COLORBLIND_GLSL}

      void main() {
        float dist = clamp((-vWorldPos.z - 3.5) / 40.0, 0.0, 1.0);
        vec3 nearCol = vec3(0.032, 0.092, 0.165);
        vec3 farCol = vec3(0.088, 0.188, 0.305);
        vec3 col = mix(nearCol, farCol, smoothstep(0.0, 0.85, dist));

        float waveA = sin(vWorldPos.z * 2.1 - uTime * 1.45 + sin(vWorldPos.x * 0.42) * 1.6);
        float waveB = cos(vWorldPos.z * 4.4 + uTime * 1.15 - vWorldPos.x * 0.85);
        float shimmer = smoothstep(0.18, 0.92, waveA * 0.6 + waveB * 0.4);

        // Silver-ivory shimmering moonpath stretching across the dark bay
        float moonX = 2.4 + sin(vWorldPos.z * 0.35 + uTime * 0.7) * 0.35;
        float pathW = mix(3.6, 1.4, dist);
        float moonBand = exp(-pow((vWorldPos.x - moonX) / pathW, 2.0));
        col += vec3(0.88, 0.91, 0.82) * moonBand * (0.20 + 0.68 * shimmer);

        // Subtle distant aqua ripple glints across the wider bay
        col += vec3(0.16, 0.36, 0.50) * shimmer * 0.14;

        // Warm golden lantern reflections pooled gently along the near pier edge
        float nearEdge = exp(-max(0.0, -vWorldPos.z - 3.8) * 0.24);
        float lanternPool = 0.55 + 0.45 * cos(vWorldPos.x * 1.42);
        col += vec3(0.96, 0.58, 0.20) * nearEdge * lanternPool * (0.20 + 0.18 * shimmer);

        // Harbor & boat lights: soft vertical color reflection columns broken into rippling pixel bands
        for (int i = 0; i < ${NIGHT_BAY_MAX_LIGHTS}; i++) {
          vec4 L = uLights[i];
          if (L.w <= 0.0) continue;
          float dz = vWorldPos.z - L.z;
          if (dz < 0.0) continue;
          float w = 0.32 + dz * 0.07;
          float wob = sin(dz * 3.1 - uTime * 2.2 + L.x) * 0.06 * (1.0 + dz * 0.1);
          float col1 = exp(-pow((vWorldPos.x - L.x - wob) / w, 2.0));
          float bands = 0.45 + 0.55 * step(0.0, sin(dz * 7.5 - uTime * 3.0 + L.x * 2.0));
          col += uLightCols[i] * col1 * bands * exp(-dz * 0.11) * L.w * 1.8;
        }

        gl_FragColor = vec4(applyColorblind(col, uColorblind), 1.0);
      }
    `,
  });
}

/** Soft Fresnel-feathered additive 3D volumetric cone beam for the diver headlamp below 130m. */
export function createHeadlampConeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    fog: false,
    toneMapped: false,
    uniforms: {
      uColor: { value: new THREE.Color("#ffeab8") },
      uIntensity: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vAlong;
      void main() {
        // ConeGeometry apex is at y = +0.5, base rim at y = -0.5
        vAlong = clamp(0.5 - position.y, 0.0, 1.0);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vAlong;
      void main() {
        float edge = pow(abs(dot(normalize(vViewNormal), normalize(vViewDir))), 1.45);
        float axial = smoothstep(0.0, 0.07, vAlong) * pow(1.0 - vAlong, 1.35);
        float alpha = edge * axial * uIntensity * 0.58;
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
  });
}

/**
 * Top-cap sandstone/silt Lambert material injecting subtle soft dual-layer cellular
 * caustic shimmer strictly onto upward-facing rock ledges (zero spaghetti sine waves).
 */
export function createTopCapRockMaterial(
  map: THREE.DataTexture,
  uniforms: TopCapCausticUniforms,
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    map,
    vertexColors: true,
  });
  mat.customProgramCacheKey = () => "krunked_top_cap_caustics_v1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uTime"] = uniforms.uTime;
    shader.uniforms["uCausticStrength"] = uniforms.uCausticStrength;
    shader.uniforms["uCausticColor"] = uniforms.uCausticColor;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        varying vec3 vCapWorldPos;
        varying vec3 vCapWorldNormal;
        `,
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        vec4 capWp = modelMatrix * vec4(transformed, 1.0);
        vCapWorldPos = capWp.xyz;
        vCapWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        `,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        uniform float uTime;
        uniform float uCausticStrength;
        uniform vec3 uCausticColor;
        varying vec3 vCapWorldPos;
        varying vec3 vCapWorldNormal;

        float capSoftCell(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          float minD = 1.0;
          for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
              vec2 g = vec2(float(x), float(y));
              vec2 h = fract(sin(vec2(dot(i + g, vec2(127.1, 311.7)), dot(i + g, vec2(269.5, 183.3)))) * 43758.5453);
              vec2 o = 0.5 + 0.38 * sin(uTime * 0.9 + 6.2831 * h);
              float d = length(g + o - f);
              minD = min(minD, d);
            }
          }
          return smoothstep(0.28, 0.78, minD);
        }
        `,
      )
      .replace(
        "#include <emissivemap_fragment>",
        /* glsl */ `
        #include <emissivemap_fragment>
        float upMask = smoothstep(0.55, 0.90, vCapWorldNormal.y);
        float depthFade = exp(-max(0.0, -vCapWorldPos.y) * 0.017);
        if (upMask > 0.01 && depthFade > 0.02 && uCausticStrength > 0.005) {
          // Texel-snapped (world pixel grid) cellular caustics, quantized to 3 crisp light steps
          vec2 cp = (floor(vCapWorldPos.xz * 9.0) + 0.5) / 9.0 * 0.46;
          float c1 = capSoftCell(cp + vec2(uTime * 0.14, uTime * 0.08));
          float c2 = capSoftCell(cp.yx * 1.24 - vec2(uTime * 0.11, -uTime * 0.09));
          float caustic = smoothstep(0.24, 0.84, c1 * 0.58 + c2 * 0.42);
          caustic = floor(caustic * 3.0 + 0.35) / 3.0;
          totalEmissiveRadiance += uCausticColor * caustic * upMask * depthFade * uCausticStrength * 0.5;
        }
        `,
      );
  };
  return mat;
}

/** Instanced gently swaying 3D kelp frond material with directional lighting and exponential fog. */
export function createKelpMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexColors: true,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.28, 0.88, 0.38).normalize() },
      uFogColor: { value: new THREE.Color("#1f7a91") },
      uFogDensity: { value: 0.0175 },
      uLightScale: { value: 1.0 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vColor;
      varying vec3 vNormalW;
      varying float vFogDepth;
      varying float vHeightT;
      void main() {
        vHeightT = clamp(position.y, 0.0, 1.0);
        vec3 instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        float phase = instOrigin.x * 0.47 + instOrigin.y * 0.31 + instOrigin.z * 0.53;
        float sway = sin(uTime * 1.55 + phase + vHeightT * 2.4) * 0.28
                   + cos(uTime * 0.92 + phase * 1.7 + vHeightT * 3.8) * 0.10;
        vec3 p = position;
        float flex = pow(vHeightT, 1.45);
        p.x += sway * flex;
        p.z += cos(uTime * 1.15 + phase + vHeightT * 2.1) * 0.12 * flex;
        vec4 worldPos = modelMatrix * instanceMatrix * vec4(p, 1.0);
        vec4 mvPos = viewMatrix * worldPos;
        vFogDepth = -mvPos.z;
        vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        #ifdef USE_INSTANCING_COLOR
          vColor = color * instanceColor;
        #else
          vColor = color;
        #endif
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uLightScale;
      uniform int uColorblind;
      varying vec3 vColor;
      varying vec3 vNormalW;
      varying float vFogDepth;
      varying float vHeightT;

      ${COLORBLIND_GLSL}

      void main() {
        vec3 n = gl_FrontFacing ? vNormalW : -vNormalW;
        float ndl = dot(normalize(n), uSunDir) * 0.5 + 0.5;
        float lit = (0.44 + 0.56 * ndl) * (0.76 + 0.30 * vHeightT) * uLightScale;
        vec3 col = vColor * lit;
        // Convert lit color toward exact sRGB fog mix matching scene mood
        vec3 fogSrgb = pow(max(uFogColor, vec3(0.0)), vec3(1.0 / 2.2));
        float fogF = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, fogSrgb, clamp(fogF, 0.0, 0.96));
        gl_FragColor = vec4(applyColorblind(col, uColorblind), 1.0);
      }
    `,
  });
}

export const SPRITE_MAX_LANTERNS = 6;

/**
 * Crisp NearestFilter 3D plane sprite batch shader that integrates pixel-art
 * sprites into the 3D scene lighting (no sticker effect):
 * - Ocean: texel-accurate top-down sun rim light on silhouette top edges
 *   (Shallows), moody teal-slate depth haze + desaturation, and a warm golden
 *   headlamp cone/halo falloff below 130m that multiplies a dimmed ambient.
 * - Sushi bar: warm amber inverse-square falloff from the hanging paper
 *   lanterns plus a subtle indigo moonlit rim from the bay behind.
 */
export function createSpriteBatchMaterial(atlasTex: THREE.Texture): THREE.ShaderMaterial {
  const lanterns: THREE.Vector4[] = [];
  for (let i = 0; i < SPRITE_MAX_LANTERNS; i++) lanterns.push(new THREE.Vector4(0, 0, 0, 0));
  const img = atlasTex.image as { width?: number; height?: number } | undefined;
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
    uniforms: {
      uAtlas: { value: atlasTex },
      uTexel: { value: new THREE.Vector2(1 / Math.max(1, img?.width ?? 2048), 1 / Math.max(1, img?.height ?? 1024)) },
      uLinearAtlas: { value: atlasTex.colorSpace === THREE.SRGBColorSpace ? 1.0 : 0.0 },
      uScene: { value: 0 },
      uFogSrgb: { value: new THREE.Color("#1f7a91") },
      uRimColor: { value: new THREE.Color("#bcecf5") },
      uRimStrength: { value: 0.24 },
      uSunRim: { value: 0.5 },
      uDepthHaze: { value: 0.0 },
      uLampPos: { value: new THREE.Vector2() },
      uLampDir: { value: new THREE.Vector3(1, 0, 0) },
      uLampColor: { value: new THREE.Color("#ffc46a") },
      uAmbientLift: { value: 1.0 },
      uLanterns: { value: lanterns },
      uLanternColor: { value: new THREE.Color("#ffb45c") },
      uMoonRimColor: { value: new THREE.Color("#6f7fe8") },
      uMoonRim: { value: 0.0 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aColor;
      attribute vec4 aMeta; // flash, fogAmt, localU, localV
      varying vec2 vUv;
      varying vec4 vColor;
      varying vec4 vMeta;
      varying vec3 vWorld;
      void main() {
        vUv = uv;
        vColor = aColor;
        vMeta = aMeta;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAtlas;
      uniform vec2 uTexel;
      uniform float uLinearAtlas;
      uniform int uScene;
      uniform vec3 uFogSrgb;
      uniform vec3 uRimColor;
      uniform float uRimStrength;
      uniform float uSunRim;
      uniform float uDepthHaze;
      uniform vec2 uLampPos;
      uniform vec3 uLampDir;
      uniform vec3 uLampColor;
      uniform float uAmbientLift;
      uniform vec4 uLanterns[${SPRITE_MAX_LANTERNS}];
      uniform vec3 uLanternColor;
      uniform vec3 uMoonRimColor;
      uniform float uMoonRim;
      uniform int uColorblind;
      varying vec2 vUv;
      varying vec4 vColor;
      varying vec4 vMeta;
      varying vec3 vWorld;

      ${COLORBLIND_GLSL}

      vec3 toSrgb(vec3 c) { return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2)); }

      vec3 linearToSrgbExact(vec3 c) {
        vec3 clamped = max(c, vec3(0.0));
        vec3 lo = clamped * 12.92;
        vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
        return mix(lo, hi, step(vec3(0.0031308), clamped));
      }

      void main() {
        vec4 tex = texture2D(uAtlas, vUv);
        float alpha = tex.a * vColor.a;
        if (alpha < 0.03) discard;

        // Texel-accurate silhouette edge detection (crisp pixel rim, not a quad gradient)
        float aU1 = texture2D(uAtlas, vUv - vec2(0.0, uTexel.y)).a;
        float aU2 = texture2D(uAtlas, vUv - vec2(0.0, uTexel.y * 2.0)).a;
        float aL = texture2D(uAtlas, vUv - vec2(uTexel.x, 0.0)).a;
        float aR = texture2D(uAtlas, vUv + vec2(uTexel.x, 0.0)).a;
        float rimTop = (1.0 - step(0.3, aU1)) * 0.62 + (1.0 - step(0.3, aU2)) * 0.38;
        float rimSide = max(1.0 - step(0.3, aL), 1.0 - step(0.3, aR));

        // WebGL2 decodes SRGB8_ALPHA8 textures to linear on fetch; return to display-referred sRGB to match the batch pipeline.
        vec3 texRgb = uLinearAtlas > 0.5 ? linearToSrgbExact(tex.rgb) : tex.rgb;
        vec3 col = texRgb * vColor.rgb;
        float lampBoost = 0.0;

        if (uScene == 1) {
          // Warm amber paper-lantern point-light falloff
          vec3 warm = vec3(0.0);
          for (int i = 0; i < ${SPRITE_MAX_LANTERNS}; i++) {
            vec4 L = uLanterns[i];
            vec3 d = vWorld - L.xyz;
            warm += L.w / (1.0 + dot(d, d) * 0.16);
          }
          col *= uAmbientLift + toSrgb(uLanternColor) * warm;
          // Subtle indigo moonlit rim from the bay behind
          float moonRim = clamp(rimTop * 0.9 + rimSide * 0.55, 0.0, 1.0) * uMoonRim;
          col = mix(col, toSrgb(uMoonRimColor), moonRim);
          col = mix(col, toSrgb(uRimColor), rimTop * uRimStrength * 0.35);
        } else {
          // Top-down sun rim light (Shallows) on the silhouette's upper pixel rows
          col = mix(col, toSrgb(uRimColor), clamp(rimTop * uSunRim, 0.0, 0.7));

          // Warm golden headlamp cone + halo falloff (>=130m or night dive)
          if (uLampDir.z > 0.01) {
            vec2 delta = vWorld.xy - uLampPos;
            float dist = length(delta);
            vec2 dir = dist > 0.001 ? delta / dist : uLampDir.xy;
            float cone = smoothstep(0.66, 0.95, dot(dir, normalize(uLampDir.xy)));
            float reach = 1.0 - smoothstep(1.5, 19.0, dist);
            float halo = exp(-dist * 0.30) * 0.7;
            lampBoost = clamp((cone * reach + halo) * uLampDir.z, 0.0, 1.4);
          }
          vec3 lampCol = toSrgb(uLampColor);
          col *= vec3(uAmbientLift) + lampCol * lampBoost * 0.95;
          col = mix(col, lampCol, clamp(rimTop * lampBoost * 0.35, 0.0, 0.4));
        }

        float flash = vMeta.x;
        if (flash > 0.0) {
          col = mix(col, vec3(1.0, 0.99, 0.94), clamp(flash, 0.0, 1.0));
        } else if (flash < 0.0) {
          col = mix(col, vec3(1.0, 0.20, 0.26), clamp(-flash, 0.0, 1.0));
        }

        // Moody teal-slate distance fog: desaturate + tint toward scene water color with depth
        float haze = clamp(vMeta.y + uDepthHaze, 0.0, 0.78) * (1.0 - min(1.0, lampBoost) * 0.6);
        float lum = dot(col, vec3(0.299, 0.587, 0.114));
        col = mix(col, vec3(lum), uDepthHaze * 0.4 * (1.0 - min(1.0, lampBoost)));
        col = mix(col, toSrgb(uFogSrgb), haze);

        gl_FragColor = vec4(applyColorblind(col, uColorblind), alpha);
      }
    `,
  });
}

/** Dynamic batched primitive/VFX quad shader (clean bubbles, orbs, rings, slashes, capsules, UI bars). */
export function createPrimBatchMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
    uniforms: {
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aColor;
      attribute float aMode;
      varying vec2 vLocal;
      varying vec4 vColor;
      varying float vMode;
      void main() {
        vLocal = uv; // -1..+1
        vColor = aColor;
        vMode = aMode;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform int uColorblind;
      varying vec2 vLocal;
      varying vec4 vColor;
      varying float vMode;

      ${COLORBLIND_GLSL}

      void main() {
        int mode = int(vMode + 0.5);
        vec3 col = vColor.rgb;
        float a = vColor.a;
        float r = length(vLocal);

        if (mode == 1) {
          // Soft radial orb glow
          float fall = smoothstep(1.0, 0.0, r);
          a *= fall * fall;
        } else if (mode == 2) {
          // Crisp gleaming turquoise underwater bubble
          if (r > 1.0) discard;
          float rim = smoothstep(0.46, 0.88, r) * (1.0 - smoothstep(0.88, 1.0, r));
          float fill = (1.0 - smoothstep(0.0, 0.92, r)) * 0.22;
          float spec = smoothstep(0.28, 0.06, length(vLocal - vec2(-0.34, 0.34)));
          col = mix(col, vec3(0.92, 1.0, 1.0), clamp(rim * 0.5 + spec, 0.0, 1.0));
          a *= clamp(rim * 0.95 + fill + spec * 0.95, 0.0, 1.0);
        } else if (mode == 3) {
          // Luminous tapered crescent knife slash arc
          float outer = smoothstep(1.0, 0.72, r);
          float inner = smoothstep(0.44, 0.76, length(vLocal - vec2(-0.28, 0.0)));
          float arc = outer * inner * smoothstep(-0.2, 0.35, vLocal.x);
          col = mix(col, vec3(1.0), arc * 0.45);
          a *= arc;
        } else if (mode == 7) {
          // Smooth vertical gradient (top opaque -> bottom transparent)
          a *= clamp(vLocal.y * 0.5 + 0.5, 0.0, 1.0);
        } else if (mode == 8) {
          // Clean anti-aliased ring
          float ring = 1.0 - smoothstep(0.09, 0.21, abs(r - 0.78));
          a *= ring;
        } else if (mode == 11) {
          // Rounded pill/capsule plate
          vec2 q = abs(vLocal) - vec2(0.56, 0.52);
          float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.44;
          a *= 1.0 - smoothstep(-0.06, 0.05, d);
        } else if (mode == 12) {
          // Crisp 6x6 pixel-art bubble: hard pixel ring, hollow core, single top-left glint pixel
          vec2 c = floor((vLocal * 0.5 + 0.5) * 6.0) - 2.5;
          float pr = length(c);
          if (pr > 2.95) discard;
          float ring = step(1.6, pr);
          bool glint = c.x < -0.9 && c.x > -1.1 && c.y > 0.9 && c.y < 1.1;
          col = glint ? vec3(1.0) : mix(col * 0.55, col, ring);
          a *= glint ? 1.0 : (ring > 0.5 ? 1.0 : 0.16);
        } else if (mode == 13) {
          // Chunky pixel steam / vapor puff: 5x5 quantized soft blob with hard pixel edges
          vec2 c = floor((vLocal * 0.5 + 0.5) * 5.0) - 2.0;
          float pr = length(c);
          if (pr > 2.3) discard;
          a *= pr < 1.1 ? 1.0 : 0.55;
        }

        if (a < 0.012) discard;
        gl_FragColor = vec4(applyColorblind(col, uColorblind), a);
      }
    `,
  });
}

// ---------------------------------------------------------------------------
// Stylized 3D Geometry Builders
// ---------------------------------------------------------------------------

function pushFacetQuad(
  out: MergedRockBuffers,
  idxTarget: number[],
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  p2: readonly [number, number, number],
  p3: readonly [number, number, number],
  uvScale: number,
  color: RGBTuple,
  uvMode: "xy" | "xz" | "zy",
): void {
  const e1x = p1[0] - p0[0];
  const e1y = p1[1] - p0[1];
  const e1z = p1[2] - p0[2];
  const e2x = p2[0] - p0[0];
  const e2y = p2[1] - p0[1];
  const e2z = p2[2] - p0[2];
  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return;
  nx /= len;
  ny /= len;
  nz /= len;

  const base = out.pos.length / 3;
  const pts = [p0, p1, p2, p3] as const;
  for (let i = 0; i < 4; i++) {
    const p = pts[i]!;
    out.pos.push(p[0], p[1], p[2]);
    out.norm.push(nx, ny, nz);
    if (uvMode === "xz") out.uv.push(p[0] * uvScale, p[2] * uvScale);
    else if (uvMode === "zy") out.uv.push(p[2] * uvScale, p[1] * uvScale);
    else out.uv.push(p[0] * uvScale, p[1] * uvScale);
    out.col.push(color.r, color.g, color.b);
  }
  idxTarget.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/**
 * Append a 3D chamfered beveled canyon stone prism (top cap, 45Â° beveled rim collars,
 * vertical rock front/side faces, and shadowed underside soffit) into grouped index lists.
 * Outer buried faces can be skipped via flags to cut triangle count and avoid internal seams.
 */
export function appendBeveledPrism(
  out: MergedRockBuffers,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  bevel: number,
  topCol: RGBTuple,
  bevelTopCol: RGBTuple,
  sideCol: RGBTuple,
  innerSideCol: RGBTuple,
  botCol: RGBTuple,
  openLeft: boolean,
  openRight: boolean,
  openTop: boolean,
  openBot: boolean,
  seedId: number,
): void {
  const bX = Math.min(bevel, (x1 - x0) * 0.26);
  const bY = Math.min(bevel, (y1 - y0) * 0.24);
  const bZ = Math.min(bevel, (z1 - z0) * 0.22);

  const bxL = openLeft ? bX : 0;
  const bxR = openRight ? bX : 0;
  const byT = openTop ? bY : 0;
  const byB = openBot ? bY : 0;
  const bzF = bZ;
  const uvScale = 0.16;

  // Deterministic subtle organic edge offset on exposed inner corners (breaks ruler-straight stack edges)
  const jTopL = openLeft && openTop ? (hashDet(seedId, 3, 7) - 0.5) * 0.14 : 0;
  const jTopR = openRight && openTop ? (hashDet(seedId, 5, 11) - 0.5) * 0.14 : 0;
  const jBotL = openLeft && openBot ? (hashDet(seedId, 13, 17) - 0.5) * 0.14 : 0;
  const jBotR = openRight && openBot ? (hashDet(seedId, 19, 23) - 0.5) * 0.14 : 0;

  // Front plane outer-inset ring (at z = z1)
  const fTL: [number, number, number] = [x0 + bxL + jTopL, y1 - byT, z1];
  const fTR: [number, number, number] = [x1 - bxR + jTopR, y1 - byT, z1];
  const fBL: [number, number, number] = [x0 + bxL + jBotL, y0 + byB, z1];
  const fBR: [number, number, number] = [x1 - bxR + jBotR, y0 + byB, z1];

  // Recessed main body mid-ring just behind the front bevel (at z = z1 - bzF)
  const zM = z1 - bzF;
  const mTTL: [number, number, number] = [x0 + bxL + jTopL, y1, zM];
  const mTTR: [number, number, number] = [x1 - bxR + jTopR, y1, zM];
  const mTLL: [number, number, number] = [x0, y1 - byT, zM];
  const mTRR: [number, number, number] = [x1, y1 - byT, zM];
  const mBBL: [number, number, number] = [x0 + bxL + jBotL, y0, zM];
  const mBBR: [number, number, number] = [x1 - bxR + jBotR, y0, zM];
  const mBLL: [number, number, number] = [x0, y0 + byB, zM];
  const mBRR: [number, number, number] = [x1, y0 + byB, zM];

  // Back plane matching body cross-section (at z = z0)
  const kTTL: [number, number, number] = [x0 + bxL, y1, z0];
  const kTTR: [number, number, number] = [x1 - bxR, y1, z0];
  const kTLL: [number, number, number] = [x0, y1 - byT, z0];
  const kTRR: [number, number, number] = [x1, y1 - byT, z0];
  const kBBL: [number, number, number] = [x0 + bxL, y0, z0];
  const kBBR: [number, number, number] = [x1 - bxR, y0, z0];
  const kBLL: [number, number, number] = [x0, y0 + byB, z0];
  const kBRR: [number, number, number] = [x1, y0 + byB, z0];

  // 1. Front vertical rock face (+Z)
  pushFacetQuad(out, out.sideIdx, fBL, fBR, fTR, fTL, uvScale, sideCol, "xy");

  // 2. Top sunlit sandy cap (+Y) + front/side chamfer strips
  if (openTop) {
    pushFacetQuad(out, out.topIdx, mTTL, mTTR, kTTR, kTTL, uvScale, topCol, "xz");
    pushFacetQuad(out, out.topIdx, fTL, fTR, mTTR, mTTL, uvScale, bevelTopCol, "xz");
    if (openLeft) {
      pushFacetQuad(out, out.topIdx, mTLL, mTTL, kTTL, kTLL, uvScale, bevelTopCol, "xz");
      const base = out.pos.length / 3;
      out.pos.push(...mTLL, ...fTL, ...mTTL);
      out.norm.push(-0.577, 0.577, 0.577, -0.577, 0.577, 0.577, -0.577, 0.577, 0.577);
      out.uv.push(mTLL[0] * uvScale, mTLL[2] * uvScale, fTL[0] * uvScale, fTL[2] * uvScale, mTTL[0] * uvScale, mTTL[2] * uvScale);
      out.col.push(bevelTopCol.r, bevelTopCol.g, bevelTopCol.b, bevelTopCol.r, bevelTopCol.g, bevelTopCol.b, bevelTopCol.r, bevelTopCol.g, bevelTopCol.b);
      out.topIdx.push(base, base + 1, base + 2);
    }
    if (openRight) {
      pushFacetQuad(out, out.topIdx, mTTR, mTRR, kTRR, kTTR, uvScale, bevelTopCol, "xz");
      const base = out.pos.length / 3;
      out.pos.push(...fTR, ...mTRR, ...mTTR);
      out.norm.push(0.577, 0.577, 0.577, 0.577, 0.577, 0.577, 0.577, 0.577, 0.577);
      out.uv.push(fTR[0] * uvScale, fTR[2] * uvScale, mTRR[0] * uvScale, mTRR[2] * uvScale, mTTR[0] * uvScale, mTTR[2] * uvScale);
      out.col.push(bevelTopCol.r, bevelTopCol.g, bevelTopCol.b, bevelTopCol.r, bevelTopCol.g, bevelTopCol.b, bevelTopCol.r, bevelTopCol.g, bevelTopCol.b);
      out.topIdx.push(base, base + 1, base + 2);
    }
  }

  // 3. Underside shadowed overhang soffit (-Y) + front/side dark bevels
  if (openBot) {
    pushFacetQuad(out, out.botIdx, kBBL, kBBR, mBBR, mBBL, uvScale, botCol, "xz");
    pushFacetQuad(out, out.botIdx, mBBL, mBBR, fBR, fBL, uvScale, botCol, "xz");
    if (openLeft) {
      pushFacetQuad(out, out.botIdx, kBLL, kBBL, mBBL, mBLL, uvScale, botCol, "xz");
      const base = out.pos.length / 3;
      out.pos.push(...mBLL, ...mBBL, ...fBL);
      out.norm.push(-0.577, -0.577, 0.577, -0.577, -0.577, 0.577, -0.577, -0.577, 0.577);
      out.uv.push(mBLL[0] * uvScale, mBLL[2] * uvScale, mBBL[0] * uvScale, mBBL[2] * uvScale, fBL[0] * uvScale, fBL[2] * uvScale);
      out.col.push(botCol.r, botCol.g, botCol.b, botCol.r, botCol.g, botCol.b, botCol.r, botCol.g, botCol.b);
      out.botIdx.push(base, base + 1, base + 2);
    }
    if (openRight) {
      pushFacetQuad(out, out.botIdx, kBBR, kBRR, mBRR, mBBR, uvScale, botCol, "xz");
      const base = out.pos.length / 3;
      out.pos.push(...mBBR, ...mBRR, ...fBR);
      out.norm.push(0.577, -0.577, 0.577, 0.577, -0.577, 0.577, 0.577, -0.577, 0.577);
      out.uv.push(mBBR[0] * uvScale, mBBR[2] * uvScale, mBRR[0] * uvScale, mBRR[2] * uvScale, fBR[0] * uvScale, fBR[2] * uvScale);
      out.col.push(botCol.r, botCol.g, botCol.b, botCol.r, botCol.g, botCol.b, botCol.r, botCol.g, botCol.b);
      out.botIdx.push(base, base + 1, base + 2);
    }
  }

  // 4. Left exposed vertical canyon cliff face (-X)
  if (openLeft) {
    pushFacetQuad(out, out.sideIdx, kBLL, mBLL, mTLL, kTLL, uvScale, innerSideCol, "zy");
    pushFacetQuad(out, out.sideIdx, mBLL, fBL, fTL, mTLL, uvScale, innerSideCol, "zy");
  }

  // 5. Right exposed vertical canyon cliff face (+X)
  if (openRight) {
    pushFacetQuad(out, out.sideIdx, mBRR, kBRR, kTRR, mTRR, uvScale, innerSideCol, "zy");
    pushFacetQuad(out, out.sideIdx, fBR, mBRR, mTRR, fTR, uvScale, innerSideCol, "zy");
  }
}

export function finalizeMergedRockGeometry(buf: MergedRockBuffers): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(buf.pos, 3));
  geom.setAttribute("normal", new THREE.Float32BufferAttribute(buf.norm, 3));
  geom.setAttribute("uv", new THREE.Float32BufferAttribute(buf.uv, 2));
  geom.setAttribute("color", new THREE.Float32BufferAttribute(buf.col, 3));
  const combined = new Uint32Array(buf.topIdx.length + buf.sideIdx.length + buf.botIdx.length);
  combined.set(buf.topIdx, 0);
  combined.set(buf.sideIdx, buf.topIdx.length);
  combined.set(buf.botIdx, buf.topIdx.length + buf.sideIdx.length);
  geom.setIndex(new THREE.BufferAttribute(combined, 1));
  geom.addGroup(0, buf.topIdx.length, 0);
  geom.addGroup(buf.topIdx.length, buf.sideIdx.length, 1);
  geom.addGroup(buf.topIdx.length + buf.sideIdx.length, buf.botIdx.length, 2);
  geom.computeBoundingSphere();
  return geom;
}

function mergeSimpleGeometries(parts: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const g of parts) {
    totalVerts += g.getAttribute("position").count;
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const indices: number[] = [];
  let vertOffset = 0;

  for (const src of parts) {
    const g = src.index ? src : src;
    const pos = g.getAttribute("position");
    const norm = g.getAttribute("normal");
    const col = g.getAttribute("color");
    for (let i = 0; i < pos.count; i++) {
      const dst = (vertOffset + i) * 3;
      positions[dst] = pos.getX(i);
      positions[dst + 1] = pos.getY(i);
      positions[dst + 2] = pos.getZ(i);
      normals[dst] = norm ? norm.getX(i) : 0;
      normals[dst + 1] = norm ? norm.getY(i) : 1;
      normals[dst + 2] = norm ? norm.getZ(i) : 0;
      colors[dst] = col ? col.getX(i) : 1;
      colors[dst + 1] = col ? col.getY(i) : 1;
      colors[dst + 2] = col ? col.getZ(i) : 1;
    }
    if (g.index) {
      for (let i = 0; i < g.index.count; i++) {
        indices.push(g.index.getX(i) + vertOffset);
      }
    } else {
      for (let i = 0; i < pos.count; i++) {
        indices.push(vertOffset + i);
      }
    }
    vertOffset += pos.count;
    src.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  merged.setIndex(indices);
  merged.computeBoundingSphere();
  return merged;
}

function paintGeometryTint(g: THREE.BufferGeometry, topShade: number, botShade: number, yMin: number, yMax: number): void {
  const pos = g.getAttribute("position");
  const col = new Float32Array(pos.count * 3);
  const span = Math.max(0.001, yMax - yMin);
  for (let i = 0; i < pos.count; i++) {
    const t = Math.max(0, Math.min(1, (pos.getY(i) - yMin) / span));
    const s = botShade + (topShade - botShade) * t;
    col[i * 3] = s;
    col[i * 3 + 1] = s;
    col[i * 3 + 2] = s;
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
}

/** Sculpted fluted horizontal saucer disc for tiered 3D mushroom plate corals. */
function makeFlutedPlate(radiusX: number, radiusZ: number, thickness: number, cupY: number, waveFreq: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(1.0, 0.56, thickness, 14, 1, false);
  const pos = g.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ang = Math.atan2(z, x);
    const r = Math.hypot(x, z);
    const flute = 1.0 + Math.sin(ang * waveFreq + 0.6) * 0.14 + Math.cos(ang * (waveFreq - 2)) * 0.07;
    const sx = x * radiusX * flute;
    const sz = z * radiusZ * flute;
    const dish = r > 0.25 ? (r * r) * cupY + Math.sin(ang * waveFreq) * 0.045 * r : 0;
    pos.setXYZ(i, sx, y + dish, sz);
  }
  g.computeVertexNormals();
  paintGeometryTint(g, 1.08, 0.58, -thickness * 0.5, thickness * 0.5 + Math.abs(cupY));
  return g;
}

/** Instanced 3D tiered plate-coral cluster (3 staggered fluted horizontal mushroom discs on stalks). */
export function createPlateCoralGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const specs: ReadonlyArray<readonly [number, number, number, number, number, number, number]> = [
    [0.0, 0.22, 0.0, 1.02, 0.84, 0.16, 5],
    [-0.48, 0.52, 0.16, 0.72, 0.60, 0.13, 6],
    [0.44, 0.68, -0.10, 0.56, 0.48, 0.12, 5],
  ];
  for (const [ox, oy, oz, rx, rz, th, freq] of specs) {
    const stem = new THREE.CylinderGeometry(rx * 0.20, rx * 0.30, oy + 0.08, 7);
    stem.translate(ox * 0.68, (oy - 0.06) * 0.5, oz * 0.68);
    paintGeometryTint(stem, 0.68, 0.40, 0, oy);
    parts.push(stem);

    const disc = makeFlutedPlate(rx, rz, th, 0.11, freq);
    disc.rotateZ(ox * -0.11);
    disc.translate(ox, oy, oz);
    parts.push(disc);
  }
  return mergeSimpleGeometries(parts);
}

/** Instanced 3D organic rounded coral cluster bouquet (zero flat pasted triangles). */
export function createCoralClusterGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const arms: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
    [0.0, 0.96, 0.17, 0.09, 0.04, 0.02],
    [-0.24, 0.82, 0.14, 0.08, 0.42, 0.14],
    [0.26, 0.78, 0.14, 0.08, -0.46, -0.12],
    [-0.08, 0.72, 0.13, 0.075, 0.18, -0.44],
    [0.10, 0.68, 0.13, 0.075, -0.20, 0.42],
  ];
  for (const [ox, h, rBot, rTop, rz, rx] of arms) {
    const branch = new THREE.CylinderGeometry(rTop, rBot, h, 7, 1);
    branch.translate(0, h * 0.5, 0);
    const tip = new THREE.SphereGeometry(rTop * 1.32, 7, 5);
    tip.translate(0, h, 0);
    branch.rotateZ(rz);
    branch.rotateX(rx);
    branch.translate(ox, 0, 0);
    tip.rotateZ(rz);
    tip.rotateX(rx);
    tip.translate(ox, 0, 0);
    paintGeometryTint(branch, 1.05, 0.52, 0, h);
    paintGeometryTint(tip, 1.18, 0.92, h * 0.6, h + rTop);
    parts.push(branch, tip);
  }
  return mergeSimpleGeometries(parts);
}

/** Instanced sculpted glowing chimney tube sponges for abyssal depths (>=130m). */
export function createTubeSpongeGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const tubes: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [0.0, 0.0, 1.15, 0.18, 0.05],
    [-0.26, 0.12, 0.84, 0.14, 0.24],
    [0.24, -0.08, 0.72, 0.13, -0.22],
  ];
  for (const [ox, oz, h, r, tilt] of tubes) {
    const body = new THREE.CylinderGeometry(r * 1.16, r * 0.72, h, 8, 1, true);
    body.translate(0, h * 0.5, 0);
    body.rotateZ(tilt);
    body.translate(ox, 0, oz);
    paintGeometryTint(body, 1.25, 0.42, 0, h);
    parts.push(body);
  }
  return mergeSimpleGeometries(parts);
}

/** Sculpted curved 3D kelp ribbon stalk with alternating elongated tapered leaf blades (height 0..1). */
export function createKelpFrondGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const pushTri = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number],
    ca: RGBTuple,
    cb: RGBTuple,
    cc: RGBTuple,
  ) => {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c);
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    colors.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
    indices.push(base, base + 1, base + 2);
  };

  const shade = (t: number): RGBTuple => ({
    r: 0.46 + t * 0.48,
    g: 0.62 + t * 0.42,
    b: 0.56 + t * 0.34,
  });

  // Gentle waving ribbon stipe
  const segs = 9;
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs;
    const t1 = (i + 1) / segs;
    const x0 = Math.sin(t0 * 4.2) * 0.04;
    const x1 = Math.sin(t1 * 4.2) * 0.04;
    const w0 = 0.045 * (1 - t0 * 0.55);
    const w1 = 0.045 * (1 - t1 * 0.55);
    const c0 = shade(t0);
    const c1 = shade(t1);
    pushTri([x0 - w0, t0, 0], [x0 + w0, t0, 0], [x1 + w1, t1, 0.015], c0, c0, c1);
    pushTri([x0 - w0, t0, 0], [x1 + w1, t1, 0.015], [x1 - w1, t1, 0.015], c0, c1, c1);
  }

  // Alternating rounded diamond/lanceolate leaf blades angled softly out in X & Z
  const bladeCount = 8;
  for (let b = 0; b < bladeCount; b++) {
    const t = 0.12 + (b / (bladeCount - 1)) * 0.80;
    const side = b % 2 === 0 ? 1 : -1;
    const rootX = Math.sin(t * 4.2) * 0.04;
    const bladeLen = (0.28 + (1 - Math.abs(t - 0.54) * 1.4) * 0.18) * side;
    const bladeW = 0.058 + (1 - t) * 0.024;
    const rise = 0.11;
    const zOut = (b % 3 - 1) * 0.085;
    const root: [number, number, number] = [rootX, t, 0];
    const midTop: [number, number, number] = [rootX + bladeLen * 0.52, t + rise * 0.62 + bladeW, zOut * 0.6 + 0.03];
    const midBot: [number, number, number] = [rootX + bladeLen * 0.52, t + rise * 0.25 - bladeW * 0.65, zOut * 0.6 - 0.03];
    const tip: [number, number, number] = [rootX + bladeLen, t + rise, zOut];
    const cRoot = shade(t * 0.9);
    const cMid = shade(Math.min(1, t + 0.14));
    const cTip = shade(Math.min(1, t + 0.28));
    pushTri(root, midBot, midTop, cRoot, cMid, cMid);
    pushTri(midTop, midBot, tip, cMid, cMid, cTip);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(indices);
  g.computeBoundingSphere();
  return g;
}

/** Tapered faceted karst rock monolith column for multi-plane background parallax stacks. */
/**
 * Stratified, stepped limestone pillar (normalized height 1, y in [-0.5, 0.5]):
 * a stack of offset sediment beds of varying girth so every bed casts a ledge
 * and an undercut shadow - reads as layered karst under the pixel diorama shading.
 */
export function createRockColumnGeometry(): THREE.BufferGeometry {
  const beds = 9;
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  let y = -0.5;
  for (let i = 0; i < beds; i++) {
    const h = (1 / beds) * (0.78 + hashDet(i, 5, 977) * 0.44);
    const top = i === beds - 1 ? 0.5 : Math.min(0.5, y + h);
    const taper = 1.0 - (i / beds) * 0.32;
    const w = (1.7 + (hashDet(i, 7, 977) - 0.5) * 0.5) * taper;
    const d = (1.25 + (hashDet(i, 11, 977) - 0.5) * 0.4) * taper;
    const ox = (hashDet(i, 13, 977) - 0.5) * 0.28;
    const box = new THREE.BoxGeometry(w, top - y + 0.004, d).toNonIndexed();
    box.translate(ox, (y + top) * 0.5, 0);
    const p = box.getAttribute("position");
    const n = box.getAttribute("normal");
    for (let k = 0; k < p.count; k++) {
      pos.push(p.getX(k), p.getY(k), p.getZ(k));
      norm.push(n.getX(k), n.getY(k), n.getZ(k));
      // World-ish planar UVs so the pixel strata map lines up across beds
      const ax = Math.abs(n.getX(k));
      uv.push((ax > 0.5 ? p.getZ(k) : p.getX(k)) * 0.5, p.getY(k) * 2.2);
    }
    box.dispose();
    y = top;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(norm, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

/** Sculpted thick natural limestone arch spanning normalized X in [-0.5, +0.5]. */
export function createRockArchGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const segs = 11;
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs;
    const t1 = (i + 1) / segs;
    const tm = (t0 + t1) * 0.5;
    const a0 = Math.PI * (1 - t0);
    const a1 = Math.PI * (1 - t1);
    const x0 = Math.cos(a0) * 0.5;
    const y0 = Math.sin(a0) * 0.38;
    const x1 = Math.cos(a1) * 0.5;
    const y1 = Math.sin(a1) * 0.38;
    const len = Math.hypot(x1 - x0, y1 - y0) * 1.18;
    const thick = 0.13 + Math.abs(tm - 0.5) * 0.14 + (hashDet(i, 7, 211) - 0.5) * 0.03;
    const depth = 0.24 + Math.abs(tm - 0.5) * 0.12;
    const block = new THREE.BoxGeometry(len, thick, depth);
    block.rotateZ(Math.atan2(y1 - y0, x1 - x0));
    block.translate((x0 + x1) * 0.5, (y0 + y1) * 0.5, 0);
    paintGeometryTint(block, 1.08, 0.62, -0.05, 0.45);
    parts.push(block);
  }
  return mergeSimpleGeometries(parts);
}

// ---------------------------------------------------------------------------
// Blue Hole living background: terraced canyon walls, bracket corals, fish
// schools, volumetric god-rays & light-catching plankton motes
// ---------------------------------------------------------------------------

/**
 * Depth-banded atmospheric water haze (display space): bright teal-cyan in the
 * sunlit Shallows, moody deep-slate teal through Medium Depth, abyssal indigo below.
 */
const ABYSS_HAZE_GLSL = /* glsl */ `
vec3 abyssHaze(float depth) {
  vec3 sh = vec3(0.24, 0.62, 0.70);
  vec3 md = vec3(0.10, 0.29, 0.36);
  vec3 dp = vec3(0.07, 0.07, 0.2);
  return mix(mix(sh, md, smoothstep(28.0, 78.0, depth)), dp, smoothstep(104.0, 160.0, depth));
}
`;

/** Shared slanted sunbeam field so the god-ray planes and the motes agree on where light falls. */
const GOD_RAY_GLSL = /* glsl */ `
float godRayField(vec3 wp, float t) {
  float depth = max(0.0, -wp.y);
  float skew = wp.x - wp.y * 0.36 + wp.z * 0.55;
  float a = sin(skew * 0.21 + t * 0.07);
  float b = sin(skew * 0.53 - t * 0.05 + 1.7);
  float c = sin(skew * 0.097 + t * 0.03 + 4.1);
  float beams = smoothstep(0.38, 0.96, a) * 0.75 + smoothstep(0.62, 0.99, b) * 0.5 + smoothstep(0.32, 0.92, c) * 0.6;
  float flicker = 0.78 + 0.22 * sin(t * 0.8 + skew * 0.6);
  return beams * flicker * exp(-depth * 0.026) * smoothstep(0.0, -1.2, wp.y);
}
`;

function mergePositionNormal(parts: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  for (const g of parts) {
    const src = g.index ? g.toNonIndexed() : g;
    const p = src.getAttribute("position");
    const n = src.getAttribute("normal");
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      norm.push(n.getX(i), n.getY(i), n.getZ(i));
    }
    if (src !== g) src.dispose();
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(norm, 3));
  out.computeBoundingSphere();
  return out;
}

/**
 * Massive stepped canyon wall (normalized x,y in [-0.5, 0.5], z in [-1, 0]):
 * stacked strata whose inner (+x) edge steps back as it rises, so every bed
 * exposes a terrace ledge; occasional protruding beds form overhang lips.
 */
export function createCanyonTerraceGeometry(seed: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const beds = 7;
  for (let i = 0; i < beds; i++) {
    const y0 = -0.5 + i / beds;
    const h = 1 / beds + 0.003;
    const overhang = hashDet(seed, i, 3) > 0.78 && i > 1;
    const step = overhang ? 0.02 : 0.03 + i * 0.045 + hashDet(seed, i, 5) * 0.07;
    const x1 = 0.5 - step;
    const w = x1 + 0.5;
    const zf = -hashDet(seed, i, 7) * 0.16;
    const d = 1 + zf;
    const box = new THREE.BoxGeometry(w, h, d);
    box.translate(-0.5 + w * 0.5, y0 + h * 0.5, -1 + d * 0.5);
    parts.push(box);
    // Broken block at the lip: a smaller fallen/jutting boulder course on every other bed
    if (hashDet(seed, i, 9) > 0.45) {
      const bw = 0.05 + hashDet(seed, i, 11) * 0.06;
      const bh = h * (0.45 + hashDet(seed, i, 13) * 0.4);
      const b = new THREE.BoxGeometry(bw, bh, d * 0.7);
      b.translate(x1 + bw * 0.5 - 0.01, y0 + bh * 0.5, -1 + d * 0.65);
      parts.push(b);
    }
  }
  return mergePositionNormal(parts);
}

/**
 * Pixel-diorama shaded canyon wall material: cream-lit terrace tops, teal
 * vertical faces, dark undersides, world-texel strata dither, depth light
 * falloff and per-layer (near / mid / far) depth-banded atmospheric haze.
 */
export function createCanyonTerraceMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uLayerHaze: { value: new THREE.Vector3(0.3, 0.52, 0.72) },
      uNight: { value: 0 },
      uCaustic: { value: 1 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aLayer;
      attribute float aTint;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying float vLayer;
      varying float vTint;
      varying float vLocalY;
      void main() {
        mat4 m = modelMatrix * instanceMatrix;
        vec4 wp = m * vec4(position, 1.0);
        vWorld = wp.xyz;
        vNormal = normalize(mat3(m) * normal);
        vLayer = aLayer;
        vTint = aTint;
        vLocalY = position.y;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uLayerHaze;
      uniform float uNight;
      uniform float uCaustic;
      uniform int uColorblind;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying float vLayer;
      varying float vTint;
      varying float vLocalY;

      ${COLORBLIND_GLSL}
      ${ABYSS_HAZE_GLSL}

      float h21(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

      void main() {
        float depth = max(0.0, -vWorld.y);
        float tMed = smoothstep(28.0, 78.0, depth);
        float tDeep = smoothstep(104.0, 160.0, depth);
        vec3 side = mix(mix(vec3(0.16, 0.39, 0.45), vec3(0.1, 0.24, 0.3), tMed), vec3(0.08, 0.09, 0.2), tDeep);
        vec3 top = mix(mix(vec3(0.84, 0.86, 0.72), vec3(0.46, 0.58, 0.56), tMed), vec3(0.2, 0.22, 0.38), tDeep);
        vec3 n = normalize(vNormal);
        vec3 col;
        vec2 plane;
        if (n.y > 0.55) {
          col = top;
          plane = vWorld.xz;
          // Soft caustic shimmer on sunlit terraces
          float cz = sin(vWorld.x * 1.3 + uTime * 0.9) * sin(vWorld.z * 1.7 - uTime * 0.7);
          col += vec3(0.16, 0.14, 0.08) * smoothstep(0.35, 0.9, cz) * uCaustic * (1.0 - tMed);
        } else if (n.y < -0.55) {
          col = side * 0.4;
          plane = vWorld.xz;
        } else if (abs(n.z) > 0.55) {
          col = side;
          plane = vWorld.xy;
        } else {
          col = side * (n.x < 0.0 ? 1.14 : 0.78);
          plane = vWorld.zy;
        }
        // Terrace beds: lit cream ledge lip along each bed crest, shadow band under the overhanging bed above
        float bed = fract((vLocalY + 0.5) * 7.0);
        if (n.y <= 0.55 && n.y >= -0.55) {
          float lip = step(0.88, bed);
          float under = step(bed, 0.07);
          col = mix(col, top * 0.82, lip * 0.75);
          col *= 1.0 - under * 0.38;
        }
        // World-texel pixel strata: posterized grain, dark bedding seams, sparse flecks
        vec2 cell = floor(plane * 2.2);
        float grain = h21(cell);
        float seam = step(0.9, fract(plane.y * 0.55 + floor(plane.x * 0.31) * 0.17));
        col *= 0.9 + floor(grain * 3.0) * 0.06 - seam * 0.16 * step(n.y, 0.55);
        // Light falls from above: lift toward the wall crest, darken toward the base
        col *= mix(0.78, 1.08, smoothstep(-0.5, 0.5, vLocalY)) * vTint;
        col *= mix(1.0, 0.6, tDeep) * (1.0 - uNight * 0.45);
        float haze = vLayer < 0.5 ? uLayerHaze.x : (vLayer < 1.5 ? uLayerHaze.y : uLayerHaze.z);
        col = mix(col, abyssHaze(depth) * (1.0 - uNight * 0.5), clamp(haze, 0.0, 0.95));
        gl_FragColor = vec4(applyColorblind(col, uColorblind), 1.0);
      }
    `,
  });
}

/** Side-mounted bracket / shelf plate-coral cluster jutting out along +X from a cliff face at x = 0. */
export function createBracketCoralGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const specs: ReadonlyArray<readonly [number, number, number, number]> = [
    // [y, radius, thickness, z offset]
    [0.0, 1.0, 0.2, 0.0],
    [0.42, 0.78, 0.17, -0.18],
    [0.78, 0.56, 0.15, 0.12],
    [-0.36, 0.62, 0.15, 0.2],
  ];
  for (const [y, r, th, oz] of specs) {
    const g = new THREE.CylinderGeometry(r, r * 0.9, th, 14, 1, false, 0, Math.PI);
    const pos = g.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const py = pos.getY(i);
      const z = pos.getZ(i);
      const ang = Math.atan2(x, z);
      const rad = Math.hypot(x, z);
      const flute = 1 + Math.sin(ang * 9 + y * 7) * 0.07;
      const cup = (rad * rad) * 0.16;
      pos.setXYZ(i, x * flute, py + cup + Math.sin(ang * 9) * 0.02 * rad, z * flute * 0.8 + oz);
    }
    g.translate(0, y, 0);
    g.computeVertexNormals();
    paintGeometryTint(g, 1.2, 0.62, y - th * 0.5, y + th * 0.5 + 0.16);
    parts.push(g);
  }
  return mergeSimpleGeometries(parts);
}

/** Tiny fish silhouette (head toward +X, length 1) for instanced background schools. */
export function createSchoolFishGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const p = [
    // body diamond
    0.5, 0.0, 0, 0.05, 0.16, 0, -0.25, 0.0, 0,
    0.5, 0.0, 0, -0.25, 0.0, 0, 0.05, -0.15, 0,
    // forked tail
    -0.2, 0.0, 0, -0.5, 0.15, 0, -0.42, 0.0, 0,
    -0.2, 0.0, 0, -0.42, 0.0, 0, -0.5, -0.15, 0,
  ];
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  return g;
}

/**
 * GPU-animated distant fish schools: each instance carries its school track
 * (aSchool: baseX, baseY, z, speed) and in-school offset (aFish: dx, dy, phase,
 * size). Zero CPU per frame - only uTime advances. Hazed silhouettes with an
 * occasional silver flank flash as individuals turn into the light.
 */
export function createFishSchoolMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aSchool;
      attribute vec4 aFish;
      uniform float uTime;
      varying float vDepth;
      varying float vFlash;
      varying float vBelly;
      varying float vZ;
      void main() {
        // Schools patrol back and forth across the open sinkhole chasm, turning at each end
        float ph = uTime * aSchool.w * 0.06 + aSchool.x;
        float sx = sin(ph) * 12.5;
        float dir = cos(ph) * sign(aSchool.w) >= 0.0 ? 1.0 : -1.0;
        float sy = aSchool.y + sin(uTime * 0.19 + aSchool.x * 0.7) * 1.4;
        vec2 off = vec2(aFish.x * dir, aFish.y) + vec2(sin(uTime * 0.8 + aFish.z) * 0.4, cos(uTime * 0.65 + aFish.z * 1.3) * 0.28);
        vec3 p = position * aFish.w;
        float tail = smoothstep(-0.05, -0.5, position.x);
        p.y += sin(uTime * 8.5 + aFish.z * 5.0) * 0.1 * tail * aFish.w;
        p.x *= dir;
        vec3 wp = vec3(sx + off.x, sy + off.y, aSchool.z) + p;
        vDepth = max(0.0, -wp.y);
        vFlash = pow(max(0.0, sin(uTime * 0.9 + aFish.z * 7.3)), 28.0);
        vBelly = position.y < 0.0 ? 1.0 : 0.0;
        vZ = aSchool.z;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uNight;
      uniform int uColorblind;
      varying float vDepth;
      varying float vFlash;
      varying float vBelly;
      varying float vZ;
      ${COLORBLIND_GLSL}
      ${ABYSS_HAZE_GLSL}
      void main() {
        vec3 haze = abyssHaze(vDepth);
        float far = smoothstep(-12.0, -28.0, vZ);
        vec3 sil = haze * mix(0.42, 0.7, far) + vec3(0.04, 0.06, 0.07) * vBelly * (1.0 - far);
        sil += vec3(0.75, 0.9, 0.95) * vFlash * (1.0 - far * 0.6) * exp(-vDepth * 0.02);
        sil *= 1.0 - uNight * 0.5;
        gl_FragColor = vec4(applyColorblind(sil, uColorblind), mix(0.92, 0.6, far));
      }
    `,
  });
}

/** Additive volumetric diagonal sunbeam sheet slicing down through the water column. */
export function createGodRayMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uStrength: { value: 1 },
      uColor: { value: new THREE.Color(0.8, 1.0, 0.94) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uStrength;
      uniform vec3 uColor;
      varying vec3 vWorld;
      varying vec2 vUv;
      ${GOD_RAY_GLSL}
      void main() {
        float f = godRayField(vWorld, uTime);
        float edge = smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.88, vUv.x) * smoothstep(0.0, 0.1, vUv.y);
        float a = f * edge * uStrength * 0.3;
        if (a < 0.002) discard;
        gl_FragColor = vec4(uColor * a, a);
      }
    `,
  });
}

/** Crisp square plankton / marine-snow motes that sparkle when drifting through a sunbeam. */
export function createMoteFieldMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uRay: { value: 1 },
      uGlow: { value: new THREE.Color(0.95, 1.0, 0.92) },
      uBase: { value: 0.22 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aMote;
      uniform float uTime;
      uniform vec3 uCam;
      varying float vLight;
      varying vec3 vWorld;
      void main() {
        vec2 box = vec2(70.0, 40.0);
        vec2 local = aMote.xy * box + vec2(sin(uTime * 0.17 + aMote.w * 6.3) * 0.7, -uTime * (0.16 + aMote.w * 0.12));
        vec2 rel = mod(local - uCam.xy + box * 0.5, box) - box * 0.5;
        float z = -1.5 - aMote.z * 13.0;
        float size = 0.06 + aMote.w * 0.07;
        vec3 wp = vec3(uCam.xy + rel, z) + vec3(position.xy * size, 0.0);
        vWorld = wp;
        vLight = 1.0 - smoothstep(0.7, 1.0, abs(rel.y) / (box.y * 0.5));
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uRay;
      uniform vec3 uGlow;
      uniform float uBase;
      varying float vLight;
      varying vec3 vWorld;
      ${GOD_RAY_GLSL}
      void main() {
        if (vWorld.y > -0.3) discard;
        float lit = uBase + godRayField(vWorld, uTime) * 2.4 * uRay;
        float a = clamp(lit, 0.0, 1.6) * vLight * 0.55;
        gl_FragColor = vec4(uGlow * a, a);
      }
    `,
  });
}

// ---------------------------------------------------------------------------
// Sushi bar patron variants: exact-ramp CPU palette swaps of the guest sprites
// ---------------------------------------------------------------------------

export interface PatronVariantAtlas {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  /** variants[archetype * 4 + sub] -> per-animation-frame rects in this atlas. */
  readonly variants: ReadonlyArray<readonly AtlasFrameRect[]>;
}

type RampSwap = readonly [number, number];

// Source ramps exactly as painted by the procedural guest sprites
const GA_SKIN = 0xd99a6c;
const GA_HAIR = 0x5a3a22;
const GA_TOP = 0x2a7ab8;
const GA_BOTTOM = 0x8a7a58;
const GA_SHOES = 0xe8e4dc;
const GA_CAP = 0xd6963d;
const GB_SKIN = 0xf0c49a;
const GB_HAIR = 0xa8482e;
const GB_TOP = 0xf2b02e;
const GB_BOTTOM = 0x3a5a8a;
const GB_SHOES = 0x5a3a2a;
const GB_SASH = 0xb02a44;

/** Three recolors per archetype (sub-variant 0 keeps the original painting). */
const PATRON_SWAPS: ReadonlyArray<ReadonlyArray<readonly RampSwap[]>> = [
  [
    // A1: deep-brown skin, black hair, jade aloha, crimson cap, slate slacks
    [[GA_SKIN, 0x8d5a3c], [GA_HAIR, 0x231c1c], [GA_TOP, 0x2f9a6a], [GA_CAP, 0xc83a3a], [GA_BOTTOM, 0x3e4458]],
    // A2: fair skin, cap-less dark hair, pink aloha, charcoal shoes
    [[GA_SKIN, 0xeab48a], [GA_HAIR, 0x2c2a34], [GA_CAP, 0x2c2a34], [GA_TOP, 0xc85a8a], [GA_BOTTOM, 0x6a5a48], [GA_SHOES, 0x34302e]],
    // A3: silver-haired uncle, tangerine aloha, navy cap
    [[GA_SKIN, 0xb87c54], [GA_HAIR, 0x9a9aa2], [GA_TOP, 0xe08a2a], [GA_CAP, 0x2a4a92], [GA_BOTTOM, 0x4a4a4a]],
  ],
  [
    // B1: black hair, sky-blue top, sunflower sash, white skirt
    [[GB_SKIN, 0xc89066], [GB_HAIR, 0x1c1618], [GB_TOP, 0x46a0c8], [GB_SASH, 0xf2c83a], [GB_BOTTOM, 0xe4e0d8]],
    // B2: deep skin, espresso hair, violet top, teal sash
    [[GB_SKIN, 0x8d5a3c], [GB_HAIR, 0x3a2418], [GB_TOP, 0x9a5ac8], [GB_SASH, 0x2fa88a], [GB_BOTTOM, 0x2c2c3c]],
    // B3: platinum-blonde, emerald top, coral sash, tan sandals
    [[GB_HAIR, 0xe8c878], [GB_TOP, 0x3aa86a], [GB_SASH, 0xe85a3a], [GB_BOTTOM, 0x7a4a8a], [GB_SHOES, 0xa87a4a]],
  ],
];

function addRampSwap(map: Map<number, number>, from: number, to: number): void {
  const a = ramp(from);
  const b = ramp(to);
  for (let i = 0; i < 5; i++) map.set(a[i]!, b[i]!);
  // Selective-outline soft edge tone emitted by PixelSurface.selOut()
  map.set(mixHex(a[0]!, a[1]!, 0.38), mixHex(b[0]!, b[1]!, 0.38));
}

/**
 * Build 8 distinct patron looks (guest_a x4, guest_b x4) by exact palette
 * remapping of the baked guest frames. Runs once per atlas upload; zero per-frame work.
 */
export function buildPatronVariantAtlas(
  src: { readonly width: number; readonly pixels: Uint8ClampedArray; readonly frames: ReadonlyMap<string, readonly AtlasFrameRect[]> },
): PatronVariantAtlas | null {
  const keys = ["sushi_guest_a", "sushi_guest_b"] as const;
  let cellW = 0;
  let cellH = 0;
  let cols = 0;
  for (const k of keys) {
    const list = src.frames.get(k);
    if (!list || list.length === 0) return null;
    cols = Math.max(cols, list.length);
    for (const r of list) {
      cellW = Math.max(cellW, r.w);
      cellH = Math.max(cellH, r.h);
    }
  }
  const pad = 2;
  const width = cols * (cellW + pad) + pad;
  const height = 8 * (cellH + pad) + pad;
  const pixels = new Uint8Array(width * height * 4);
  const variants: AtlasFrameRect[][] = [];
  for (let arch = 0; arch < 2; arch++) {
    const list = src.frames.get(keys[arch]!)!;
    for (let sub = 0; sub < 4; sub++) {
      const map = new Map<number, number>();
      if (sub > 0) for (const [f, t] of PATRON_SWAPS[arch]![sub - 1]!) addRampSwap(map, f, t);
      const row = arch * 4 + sub;
      const rects: AtlasFrameRect[] = [];
      for (let fi = 0; fi < list.length; fi++) {
        const r = list[fi]!;
        const ox = pad + fi * (cellW + pad);
        const oy = pad + row * (cellH + pad);
        for (let y = 0; y < r.h; y++) {
          for (let x = 0; x < r.w; x++) {
            const si = ((r.y + y) * src.width + (r.x + x)) * 4;
            const di = ((oy + y) * width + (ox + x)) * 4;
            const a = src.pixels[si + 3]!;
            let rgb = (src.pixels[si]! << 16) | (src.pixels[si + 1]! << 8) | src.pixels[si + 2]!;
            if (a > 0) rgb = map.get(rgb) ?? rgb;
            pixels[di] = (rgb >> 16) & 0xff;
            pixels[di + 1] = (rgb >> 8) & 0xff;
            pixels[di + 2] = rgb & 0xff;
            pixels[di + 3] = a;
          }
        }
        rects.push({
          x: ox,
          y: oy,
          w: r.w,
          h: r.h,
          u0: ox / width,
          v0: oy / height,
          u1: (ox + r.w) / width,
          v1: (oy + r.h) / height,
        });
      }
      variants.push(rects);
    }
  }
  return { width, height, pixels, variants };
}

// ---------------------------------------------------------------------------
// HD-2D post pipeline: display-referred scene buffer, soft bloom, filmic grade
// ---------------------------------------------------------------------------

const displayEncoded = new WeakSet<THREE.Material>();

/**
 * Pin a built-in (Lambert/Standard/Basic) material to display-referred sRGB
 * output regardless of the bound render target, so it composes identically to
 * the hand-written ShaderMaterials (which already emit display values) when the
 * scene is rendered into the off-screen HDR bloom buffer. Idempotent; chains
 * any existing onBeforeCompile hook (e.g. the pixel-diorama patch).
 */
export function applyDisplayEncoding(mat: THREE.Material): void {
  if (displayEncoded.has(mat) || (mat as THREE.ShaderMaterial).isShaderMaterial) return;
  displayEncoded.add(mat);
  const prev = mat.onBeforeCompile.bind(mat);
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey()}|dispEnc`;
  mat.onBeforeCompile = (shader, renderer) => {
    prev(shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <colorspace_fragment>",
      "gl_FragColor = sRGBTransferOETF( gl_FragColor );",
    );
  };
  mat.needsUpdate = true;
}

/** One oversized clip-space triangle covering the viewport (shared by every post pass). */
export function createFullscreenTriangleGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  return g;
}

const POST_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

function postMaterial(uniforms: Record<string, THREE.IUniform>, fragmentShader: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: POST_VERT,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    fog: false,
  });
}

/** Soft-knee bright-pass + 4-tap box downsample feeding the bloom chain. */
export function createBloomBrightMaterial(): THREE.ShaderMaterial {
  return postMaterial(
    {
      uSrc: { value: null },
      uTexel: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
      uThreshold: { value: 0.72 },
      uKnee: { value: 0.22 },
    },
    /* glsl */ `
      uniform sampler2D uSrc;
      uniform vec2 uTexel;
      uniform float uThreshold;
      uniform float uKnee;
      varying vec2 vUv;
      vec3 prefilter(vec3 c) {
        float br = max(c.r, max(c.g, c.b));
        float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
        soft = soft * soft / (4.0 * uKnee + 1e-4);
        float contrib = max(soft, br - uThreshold) / max(br, 1e-4);
        return c * contrib;
      }
      void main() {
        vec3 a = texture2D(uSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
        vec3 b = texture2D(uSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb;
        vec3 c = texture2D(uSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb;
        vec3 d = texture2D(uSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
        gl_FragColor = vec4(prefilter((a + b + c + d) * 0.25), 1.0);
      }
    `,
  );
}

/** Separable 9-tap gaussian (linear-sampled) blur; also used as a downsample step. */
export function createBloomBlurMaterial(): THREE.ShaderMaterial {
  return postMaterial(
    {
      uSrc: { value: null },
      uDir: { value: new THREE.Vector2(1 / 320, 0) },
    },
    /* glsl */ `
      uniform sampler2D uSrc;
      uniform vec2 uDir;
      varying vec2 vUv;
      void main() {
        vec3 c = texture2D(uSrc, vUv).rgb * 0.2270270270;
        c += texture2D(uSrc, vUv + uDir * 1.3846153846).rgb * 0.3162162162;
        c += texture2D(uSrc, vUv - uDir * 1.3846153846).rgb * 0.3162162162;
        c += texture2D(uSrc, vUv + uDir * 3.2307692308).rgb * 0.0702702703;
        c += texture2D(uSrc, vUv - uDir * 3.2307692308).rgb * 0.0702702703;
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  );
}

export interface PostGradeUniforms {
  readonly uBloomStrength: { value: number };
  readonly uBloomTint: { value: THREE.Color };
  readonly uExposure: { value: number };
  readonly uShoulder: { value: number };
  readonly uContrast: { value: number };
  readonly uSaturation: { value: number };
  readonly uLift: { value: THREE.Color };
  readonly uGain: { value: THREE.Color };
  readonly uVignette: { value: THREE.Vector3 };
  readonly uVignetteColor: { value: THREE.Color };
}

/**
 * Final composite: scene + two-octave soft bloom halo, luminance-preserving
 * filmic shoulder (highlights roll off into warm white instead of clipping),
 * contrast/saturation/lift/gain grade, tinted lens vignette and 1-LSB dither.
 */
export function createPostCompositeMaterial(): THREE.ShaderMaterial {
  return postMaterial(
    {
      uScene: { value: null },
      uBloomA: { value: null },
      uBloomB: { value: null },
      uAspect: { value: 16 / 9 },
      uBloomStrength: { value: 0.6 },
      uBloomTint: { value: new THREE.Color(1, 0.96, 0.88) },
      uExposure: { value: 1.0 },
      uShoulder: { value: 0.78 },
      uContrast: { value: 1.04 },
      uSaturation: { value: 1.06 },
      uLift: { value: new THREE.Color(0, 0, 0) },
      uGain: { value: new THREE.Color(1, 1, 1) },
      uVignette: { value: new THREE.Vector3(0.55, 1.25, 0.32) },
      uVignetteColor: { value: new THREE.Color(0.06, 0.1, 0.16) },
    },
    /* glsl */ `
      uniform sampler2D uScene;
      uniform sampler2D uBloomA;
      uniform sampler2D uBloomB;
      uniform float uAspect;
      uniform float uBloomStrength;
      uniform vec3 uBloomTint;
      uniform float uExposure;
      uniform float uShoulder;
      uniform float uContrast;
      uniform float uSaturation;
      uniform vec3 uLift;
      uniform vec3 uGain;
      uniform vec3 uVignette;
      uniform vec3 uVignetteColor;
      varying vec2 vUv;

      float shoulder(float x) {
        float k = uShoulder;
        if (x <= k) return x;
        return k + (1.0 - k) * (1.0 - exp(-(x - k) / (1.0 - k)));
      }

      void main() {
        vec3 scene = texture2D(uScene, vUv).rgb;
        vec3 bloom = texture2D(uBloomA, vUv).rgb * 0.62 + texture2D(uBloomB, vUv).rgb * 0.9;
        vec3 c = (scene + bloom * uBloomTint * uBloomStrength) * uExposure;

        // Luminance-preserving filmic shoulder; blown highlights bleach toward warm white
        float m = max(c.r, max(c.g, c.b));
        float mt = shoulder(m);
        vec3 tc = c * (mt / max(m, 1e-4));
        tc = mix(tc, vec3(mt) * vec3(1.0, 0.97, 0.9), smoothstep(1.0, 2.4, m) * 0.55);

        // Grade: gentle S-contrast around mid-grey, saturation, lift/gain
        tc = clamp((tc - 0.5) * uContrast + 0.5, 0.0, 1.0);
        float lum = dot(tc, vec3(0.2126, 0.7152, 0.0722));
        tc = mix(vec3(lum), tc, uSaturation);
        tc = tc * uGain + uLift * (1.0 - tc);

        // Lens vignette (aspect-correct, tinted rather than pure black)
        vec2 q = (vUv - 0.5) * 2.0 * vec2(1.0, mix(1.0, 1.0 / uAspect, 0.35));
        float v = smoothstep(uVignette.x, uVignette.y, length(q)) * uVignette.z;
        tc = mix(tc, tc * uVignetteColor * 2.0, v);

        // 1-LSB ordered noise kills banding in the smooth sky / water gradients
        float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        tc += (n - 0.5) / 255.0;
        gl_FragColor = vec4(clamp(tc, 0.0, 1.0), 1.0);
      }
    `,
  );
}

/** Flattened faceted limestone boulder/pebble grounding shelf flora onto sandy rock caps. */
export function createPebbleGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1.0, 0);
  const pos = g.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    pos.setXYZ(i, x * 1.18, y > 0 ? y * 0.58 : y * 0.28, z * 0.88);
  }
  g.computeVertexNormals();
  paintGeometryTint(g, 1.14, 0.58, -0.3, 0.6);
  return g;
}
