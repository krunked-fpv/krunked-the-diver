/**
 * Built-In Original Krunked Pixel Art Pack (16-bit craft pass).
 *
 * Pure deterministic RGBA8 rasterizer packing every entry in ASSET_MANIFEST
 * (all 60 sprite keys and every animation frame) into one crisp texture atlas
 * sampled with NEAREST filtering. Zero DOM imports, zero embedded binaries.
 *
 * Craft pipeline per sprite frame:
 *   1. Shapes are filled with *materials* (5-tone hue-shifted ramps: outline,
 *      core shadow, midtone, light, rim highlight) grouped into regions.
 *   2. `bake()` auto-shades every region from a top-down light direction
 *      (rim highlight on lit edges, core shadow on the far side, vertical
 *      falloff) and quantizes with sparse checker dithering.
 *   3. Flat accent pixels (eye glints, specular streaks, stitching) are added.
 *   4. `selOut()` grows a *selective colored* outline from each region's own
 *      darkest ramp tone (deep navy / slate-teal / warm espresso) - never #000.
 *
 * Key sprites rasterize at 2-3x their manifest footprint (RENDER_SIZE) so the
 * renderer gets far more pixel detail while keeping world-space sizes.
 */
import { ASSET_MANIFEST, type SpriteManifestEntry } from "./manifest.js";

export interface AtlasFrameRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

export interface SpriteAtlasData {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly frames: ReadonlyMap<string, readonly AtlasFrameRect[]>;
}

const ATLAS_WIDTH = 2048;
const PADDING = 2;

// ---------------------------------------------------------------------------
// Color ramps
// ---------------------------------------------------------------------------

/** [outline, coreShadow, midtone, light, rimHighlight] */
export type Ramp = readonly [number, number, number, number, number];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function hexToHsl(hex: number): [number, number, number] {
  const r = ((hex >> 16) & 0xff) / 255;
  const g = ((hex >> 8) & 0xff) / 255;
  const b = (hex & 0xff) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToHex(h: number, s: number, l: number): number {
  const hh = (((h % 360) + 360) % 360) / 360;
  const ss = clamp01(s);
  const ll = clamp01(l);
  if (ss === 0) {
    const v = Math.round(ll * 255);
    return (v << 16) | (v << 8) | v;
  }
  const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
  const p = 2 * ll - q;
  const conv = (t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const r = Math.round(conv(hh + 1 / 3) * 255);
  const g = Math.round(conv(hh) * 255);
  const b = Math.round(conv(hh - 1 / 3) * 255);
  return (r << 16) | (g << 8) | b;
}

function shiftHue(h: number, target: number, maxDeg: number): number {
  let diff = target - h;
  while (diff > 180) diff -= 360;
  while (diff < -180) diff += 360;
  const step = Math.max(-maxDeg, Math.min(maxDeg, diff));
  return h + step;
}

export function mixHex(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 0xff;
  const ag = (a >> 8) & 0xff;
  const ab = a & 0xff;
  const br = (b >> 16) & 0xff;
  const bg = (b >> 8) & 0xff;
  const bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

/**
 * Build a 5-tone hue-shifted ramp around a midtone: shadows drift toward cool
 * violet-blue, highlights toward warm sunlight; the outline is a deep tinted
 * espresso (warm hues) or navy / slate-teal (cool hues) - never pure black.
 */
export function ramp(mid: number, opts?: { readonly outline?: number; readonly contrast?: number }): Ramp {
  const [h, s, l] = hexToHsl(mid);
  const k = opts?.contrast ?? 1;
  const warm = h < 70 || h > 315;
  const outline =
    opts?.outline ??
    hslToHex(
      shiftHue(h, warm ? 14 : 214, warm ? 26 : 40),
      clamp01(s * 0.7 + (warm ? 0.22 : 0.18)),
      Math.max(0.08, Math.min(0.2, l * 0.3 + 0.03)),
    );
  const shadow = hslToHex(shiftHue(h, 252, 16), clamp01(s * 1.04 + 0.04), l * (1 - 0.3 * k));
  const light = hslToHex(shiftHue(h, 52, 9), clamp01(s * 0.96), l + (1 - l) * 0.26 * k);
  const hi = hslToHex(shiftHue(h, 52, 16), clamp01(s * 0.78), l + (1 - l) * 0.58 * k);
  return [outline, shadow, mid, light, hi];
}

const BAYER4: readonly number[] = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

// ---------------------------------------------------------------------------
// Pixel surface with material regions, auto-shading bake & selective outline
// ---------------------------------------------------------------------------

export interface MatOptions {
  /** Tone bias added before quantization (+1 = one ramp step lighter). */
  readonly bias?: number;
  /** Vertical top-to-bottom light falloff strength inside the region. */
  readonly vgrad?: number;
  /** Re-use the current region instead of opening a new one (merged silhouettes). */
  readonly join?: boolean;
}

export class PixelSurface {
  readonly w: number;
  readonly h: number;
  readonly data: Uint8ClampedArray;
  private readonly grp: Int32Array;
  private readonly rmp: Int16Array;
  private readonly bias: Float32Array;
  private readonly ramps: Ramp[] = [];
  private readonly vgrad: number[] = [0];
  private gid = 0;
  private rid = -1;
  private curBias = 0;

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.data = new Uint8ClampedArray(w * h * 4);
    this.grp = new Int32Array(w * h);
    this.rmp = new Int16Array(w * h).fill(-1);
    this.bias = new Float32Array(w * h);
  }

  get group(): number {
    return this.gid;
  }

  /** Open a shaded material region. */
  mat(r: Ramp, opts?: MatOptions): this {
    if (!opts?.join) {
      this.gid += 1;
      this.vgrad[this.gid] = opts?.vgrad ?? 0.9;
    }
    let idx = this.ramps.indexOf(r);
    if (idx < 0) {
      this.ramps.push(r);
      idx = this.ramps.length - 1;
    }
    this.rid = idx;
    this.curBias = opts?.bias ?? 0;
    return this;
  }

  private writeMat(x: number, y: number, alpha: number): void {
    if (x < 0 || x >= this.w || y < 0 || y >= this.h) return;
    const p = y * this.w + x;
    const i = p * 4;
    const r = this.ramps[this.rid];
    const col = r ? r[2] : 0xff00ff;
    this.data[i] = (col >> 16) & 0xff;
    this.data[i + 1] = (col >> 8) & 0xff;
    this.data[i + 2] = col & 0xff;
    this.data[i + 3] = alpha;
    this.grp[p] = this.gid;
    this.rmp[p] = this.rid;
    this.bias[p] = this.curBias;
  }

  // ---- generic rasterizers (pixel-center sampling) ----

  private forEllipse(cx: number, cy: number, rx: number, ry: number, fn: (x: number, y: number) => void): void {
    if (rx <= 0 || ry <= 0) return;
    const x0 = Math.floor(cx - rx - 1);
    const x1 = Math.ceil(cx + rx + 1);
    const y0 = Math.floor(cy - ry - 1);
    const y1 = Math.ceil(cy + ry + 1);
    for (let y = y0; y <= y1; y++) {
      const ny = (y + 0.5 - cy) / ry;
      for (let x = x0; x <= x1; x++) {
        const nx = (x + 0.5 - cx) / rx;
        if (nx * nx + ny * ny <= 1.0) fn(x, y);
      }
    }
  }

  private forRect(x: number, y: number, w: number, h: number, fn: (x: number, y: number) => void): void {
    const x0 = Math.round(x);
    const y0 = Math.round(y);
    const x1 = Math.round(x + w);
    const y1 = Math.round(y + h);
    for (let py = y0; py < y1; py++) for (let px = x0; px < x1; px++) fn(px, py);
  }

  private forPoly(pts: readonly number[], fn: (x: number, y: number) => void): void {
    const n = pts.length >> 1;
    if (n < 3) return;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const py = pts[i * 2 + 1]!;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const xs: number[] = [];
    for (let y = Math.floor(minY); y <= Math.ceil(maxY); y++) {
      const sy = y + 0.5;
      xs.length = 0;
      for (let i = 0; i < n; i++) {
        const ax = pts[i * 2]!;
        const ay = pts[i * 2 + 1]!;
        const bx = pts[((i + 1) % n) * 2]!;
        const by = pts[((i + 1) % n) * 2 + 1]!;
        if ((ay <= sy && by > sy) || (by <= sy && ay > sy)) {
          xs.push(ax + ((sy - ay) / (by - ay)) * (bx - ax));
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xa = Math.ceil(xs[k]! - 0.5);
        const xb = Math.floor(xs[k + 1]! - 0.5);
        for (let x = xa; x <= xb; x++) fn(x, y);
      }
    }
  }

  private forLine(x0: number, y0: number, x1: number, y1: number, thick: number, fn: (x: number, y: number) => void): void {
    const r = Math.max(0.5, thick * 0.5);
    const minX = Math.floor(Math.min(x0, x1) - r - 1);
    const maxX = Math.ceil(Math.max(x0, x1) + r + 1);
    const minY = Math.floor(Math.min(y0, y1) - r - 1);
    const maxY = Math.ceil(Math.max(y0, y1) + r + 1);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    const r2 = r * r;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        let t = len2 > 0 ? ((px - x0) * dx + (py - y0) * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = x0 + dx * t - px;
        const qy = y0 + dy * t - py;
        if (qx * qx + qy * qy <= r2) fn(x, y);
      }
    }
  }

  // ---- material fills ----

  mEllipse(cx: number, cy: number, rx: number, ry: number, alpha = 255): this {
    this.forEllipse(cx, cy, rx, ry, (x, y) => this.writeMat(x, y, alpha));
    return this;
  }

  mRect(x: number, y: number, w: number, h: number, alpha = 255): this {
    this.forRect(x, y, w, h, (px, py) => this.writeMat(px, py, alpha));
    return this;
  }

  mPoly(pts: readonly number[], alpha = 255): this {
    this.forPoly(pts, (x, y) => this.writeMat(x, y, alpha));
    return this;
  }

  mLine(x0: number, y0: number, x1: number, y1: number, thick: number, alpha = 255): this {
    this.forLine(x0, y0, x1, y1, thick, (x, y) => this.writeMat(x, y, alpha));
    return this;
  }

  /** Smooth tapered tube through a polyline (radius lerps from r0 to r1). */
  mTube(pts: readonly number[], r0: number, r1: number, alpha = 255): this {
    const n = pts.length >> 1;
    for (let i = 0; i + 1 < n; i++) {
      const t0 = i / Math.max(1, n - 1);
      const t1 = (i + 1) / Math.max(1, n - 1);
      const ra = r0 + (r1 - r0) * t0;
      const rb = r0 + (r1 - r0) * t1;
      this.mLine(pts[i * 2]!, pts[i * 2 + 1]!, pts[i * 2 + 2]!, pts[i * 2 + 3]!, (ra + rb), alpha);
    }
    return this;
  }

  // ---- tone modulation (applied before bake) ----

  /** Offset shading tone of already-filled material pixels of the current (or given) region. */
  toneWhere(pred: (x: number, y: number) => boolean, delta: number, group = this.gid): this {
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const p = y * this.w + x;
        if (this.grp[p] !== group || (this.rmp[p] ?? -1) < 0) continue;
        if (pred(x, y)) this.bias[p] = (this.bias[p] ?? 0) + delta;
      }
    }
    return this;
  }

  toneEllipse(cx: number, cy: number, rx: number, ry: number, delta: number, group = this.gid): this {
    this.forEllipse(cx, cy, rx, ry, (x, y) => {
      if (x < 0 || x >= this.w || y < 0 || y >= this.h) return;
      const p = y * this.w + x;
      if (this.grp[p] === group) this.bias[p] = (this.bias[p] ?? 0) + delta;
    });
    return this;
  }

  toneLine(x0: number, y0: number, x1: number, y1: number, thick: number, delta: number, group = this.gid): this {
    this.forLine(x0, y0, x1, y1, thick, (x, y) => {
      if (x < 0 || x >= this.w || y < 0 || y >= this.h) return;
      const p = y * this.w + x;
      if (this.grp[p] === group) this.bias[p] = (this.bias[p] ?? 0) + delta;
    });
    return this;
  }

  // ---- flat painting (post-bake accents; also used by legacy/simple sprites) ----

  px(x: number, y: number, rgb: number, alpha = 255): void {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || ix >= this.w || iy < 0 || iy >= this.h) return;
    const p = iy * this.w + ix;
    const i = p * 4;
    this.rmp[p] = -1;
    if (alpha >= 255 || this.data[i + 3] === 0) {
      this.data[i] = (rgb >> 16) & 0xff;
      this.data[i + 1] = (rgb >> 8) & 0xff;
      this.data[i + 2] = rgb & 0xff;
      this.data[i + 3] = alpha;
      return;
    }
    const a = alpha / 255;
    const inv = 1 - a;
    this.data[i] = Math.round(((rgb >> 16) & 0xff) * a + (this.data[i] ?? 0) * inv);
    this.data[i + 1] = Math.round(((rgb >> 8) & 0xff) * a + (this.data[i + 1] ?? 0) * inv);
    this.data[i + 2] = Math.round((rgb & 0xff) * a + (this.data[i + 2] ?? 0) * inv);
    this.data[i + 3] = Math.min(255, Math.round(alpha + (this.data[i + 3] ?? 0) * inv));
  }

  rect(x: number, y: number, w: number, h: number, rgb: number, alpha = 255): void {
    this.forRect(x, y, w, h, (px, py) => this.px(px, py, rgb, alpha));
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, rgb: number, alpha = 255): void {
    this.forEllipse(cx, cy, rx, ry, (x, y) => this.px(x, y, rgb, alpha));
  }

  line(x0: number, y0: number, x1: number, y1: number, rgb: number, thickness = 1, alpha = 255): void {
    if (thickness <= 1.01) {
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        this.px(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, rgb, alpha);
      }
      return;
    }
    this.forLine(x0, y0, x1, y1, thickness, (x, y) => this.px(x, y, rgb, alpha));
  }

  tri(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, rgb: number, alpha = 255): void {
    this.forPoly([x0, y0, x1, y1, x2, y2], (x, y) => this.px(x, y, rgb, alpha));
  }

  poly(pts: readonly number[], rgb: number, alpha = 255): void {
    this.forPoly(pts, (x, y) => this.px(x, y, rgb, alpha));
  }

  /** Is this pixel currently opaque? */
  isSolid(x: number, y: number): boolean {
    if (x < 0 || x >= this.w || y < 0 || y >= this.h) return false;
    return (this.data[(y * this.w + x) * 4 + 3] ?? 0) > 100;
  }

  /** Flat paint only where pixels are already opaque (masked accents / patterns). */
  pxOn(x: number, y: number, rgb: number, alpha = 255): void {
    if (this.isSolid(Math.floor(x), Math.floor(y))) this.px(x, y, rgb, alpha);
  }

  // ---- shading bake ----

  /**
   * Auto-shade every material region from a light source located toward
   * (lx, ly) (default: top-down sun slightly from the upper-left).
   */
  bake(lx = -0.36, ly = -1): this {
    const len = Math.hypot(lx, ly) || 1;
    const ux = lx / len;
    const uy = ly / len;
    const lox = [0, Math.round(ux), Math.round(ux * 2), Math.round(ux * 3)];
    const loy = [0, Math.round(uy), Math.round(uy * 2), Math.round(uy * 3)];
    const groups = this.gid + 1;
    const gy0 = new Float32Array(groups).fill(1e9);
    const gy1 = new Float32Array(groups).fill(-1e9);
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const g = this.grp[y * this.w + x] ?? 0;
        if (g <= 0) continue;
        if (y < (gy0[g] ?? 0)) gy0[g] = y;
        if (y > (gy1[g] ?? 0)) gy1[g] = y;
      }
    }
    const grpAt = (x: number, y: number): number => {
      if (x < 0 || x >= this.w || y < 0 || y >= this.h) return 0;
      const p = y * this.w + x;
      if ((this.data[p * 4 + 3] ?? 0) < 24) return 0;
      return this.grp[p] ?? 0;
    };
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const p = y * this.w + x;
        const ri = this.rmp[p] ?? -1;
        const g = this.grp[p] ?? 0;
        if (ri < 0 || g <= 0) continue;
        const r = this.ramps[ri];
        if (!r) continue;
        let dl = 4;
        for (let d = 1; d <= 3; d++) {
          if (grpAt(x + lox[d]!, y + loy[d]!) !== g) {
            dl = d;
            break;
          }
        }
        let ds = 4;
        for (let d = 1; d <= 3; d++) {
          if (grpAt(x - lox[d]!, y - loy[d]!) !== g) {
            ds = d;
            break;
          }
        }
        const b = this.bias[p] ?? 0;
        let tone = 2 + b;
        tone += dl === 1 ? 1.3 : dl === 2 ? 0.72 : dl === 3 ? 0.34 : 0;
        tone -= ds === 1 ? 1.05 : ds === 2 ? 0.72 : ds === 3 ? 0.36 : 0;
        const top = gy0[g] ?? y;
        const span = Math.max(1, (gy1[g] ?? y) - top);
        tone += (0.5 - (y - top) / span) * (this.vgrad[g] ?? 0.9);
        const fl = Math.floor(tone);
        const f = tone - fl;
        let ti = f < 0.42 ? fl : f > 0.58 ? fl + 1 : ((x + y) & 1) === 0 ? fl + 1 : fl;
        if (ti >= 4 && dl !== 1 && b < 1.2) ti = 3;
        ti = ti < 1 ? 1 : ti > 4 ? 4 : ti;
        const col = r[ti]!;
        const i = p * 4;
        this.data[i] = (col >> 16) & 0xff;
        this.data[i + 1] = (col >> 8) & 0xff;
        this.data[i + 2] = col & 0xff;
      }
    }
    return this;
  }

  /** Ordered-dither helper (0..1) for flat accents. */
  static bayer(x: number, y: number): number {
    return ((BAYER4[((y & 3) << 2) | (x & 3)] ?? 0) + 0.5) / 16;
  }

  /**
   * Selective colored outline: every transparent pixel touching the sprite
   * (4-neighbourhood) takes the darkest tone of the touching material ramp.
   * Top edges use a lifted outline for a soft lit silhouette; flat pixels get a
   * hue-preserving deep tint. No pure-black keylines.
   */
  selOut(alpha = 255): this {
    const src = new Uint8ClampedArray(this.data);
    const rmpSrc = new Int16Array(this.rmp);
    const solid = (x: number, y: number): boolean => {
      if (x < 0 || x >= this.w || y < 0 || y >= this.h) return false;
      return (src[(y * this.w + x) * 4 + 3] ?? 0) >= 110;
    };
    const nbx = [0, -1, 1, 0];
    const nby = [1, 0, 0, -1];
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const p = y * this.w + x;
        if ((src[p * 4 + 3] ?? 0) > 40) continue;
        for (let k = 0; k < 4; k++) {
          const nx = x + nbx[k]!;
          const ny = y + nby[k]!;
          if (!solid(nx, ny)) continue;
          const np = ny * this.w + nx;
          const ri = rmpSrc[np] ?? -1;
          const r = ri >= 0 ? this.ramps[ri] : undefined;
          let col: number;
          if (r) {
            col = k === 0 ? mixHex(r[0], r[1], 0.38) : r[0];
          } else {
            const nc = ((src[np * 4] ?? 0) << 16) | ((src[np * 4 + 1] ?? 0) << 8) | (src[np * 4 + 2] ?? 0);
            col = mixHex(mixHex(nc, 0x172033, 0.55), 0x0e1626, 0.35);
          }
          const i = p * 4;
          this.data[i] = (col >> 16) & 0xff;
          this.data[i + 1] = (col >> 8) & 0xff;
          this.data[i + 2] = col & 0xff;
          this.data[i + 3] = alpha;
          break;
        }
      }
    }
    return this;
  }
}

// ---------------------------------------------------------------------------
// Shared palettes
// ---------------------------------------------------------------------------

const R = {
  skinLight: ramp(0xeab48a),
  skinTan: ramp(0xd99a6c),
  skinDeep: ramp(0x9a5f3d),
  white: ramp(0xe9ecef, { outline: 0x2b3a4e }),
  cream: ramp(0xf1e4c6),
  navy: ramp(0x24405e),
  deepNavy: ramp(0x1a2c45),
  teal: ramp(0x2b8f98),
  yellow: ramp(0xf2c23a),
  orange: ramp(0xec7a34),
  steel: ramp(0xb9c8d2, { outline: 0x22364a }),
  darkSteel: ramp(0x4b5866),
  rubber: ramp(0x2d343f),
  wood: ramp(0x9c6a3e),
  darkWood: ramp(0x5e3a20),
  rice: ramp(0xf3efe4, { outline: 0x4a3a2c }),
  nori: ramp(0x23402e),
  red: ramp(0xc83c3c),
  green: ramp(0x46a05a),
};

function eye(s: PixelSurface, x: number, y: number, r: number, iris = 0x1b2333, ring = 0xf2e8c8): void {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (r >= 2) {
    s.ellipse(x, y, r + 0.6, r + 0.6, ring);
    s.ellipse(x, y, r - 0.2, r - 0.2, iris);
    s.px(ix + Math.round(r * 0.35) - 1, iy - Math.round(r * 0.45), 0xffffff);
    if (r >= 3) s.px(ix + Math.round(r * 0.35), iy - Math.round(r * 0.45), 0xffffff);
  } else {
    s.px(ix, iy, iris);
    s.px(ix + 1, iy, iris);
    s.px(ix + 1, iy - 1, 0xffffff);
  }
}

/** Fusiform fish body polygon from tail peduncle (x0) to snout (x1). */
function fishPoly(x0: number, x1: number, cy: number, top: number, bot: number, peak = 0.56, ped = 0.16, snout = 0.12): number[] {
  const pts: number[] = [];
  const n = 26;
  const b = Math.log(0.5) / Math.log(peak);
  const prof = (t: number): number => {
    const base = Math.pow(Math.sin(Math.PI * Math.pow(Math.min(0.999, Math.max(0.001, t)), b)), 0.72);
    const nose = snout * Math.pow(t, 6);
    return ped + (1 - ped) * Math.max(base, nose);
  };
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push(x0 + (x1 - x0) * t, cy - top * prof(t));
  }
  for (let i = n; i >= 0; i--) {
    const t = i / n;
    pts.push(x0 + (x1 - x0) * t, cy + bot * prof(t));
  }
  return pts;
}

/** Forked / lunate caudal fin polygon attached at x (peduncle), extending left. */
function tailPoly(x: number, cy: number, len: number, spread: number, wag: number, fork = 0.45): number[] {
  return [
    x + 2, cy - spread * 0.22,
    x - len, cy - spread + wag,
    x - len * (1 - fork), cy + wag * 0.6,
    x - len, cy + spread + wag,
    x + 2, cy + spread * 0.22,
  ];
}

// ---------------------------------------------------------------------------
// Diver
// ---------------------------------------------------------------------------

function drawDiver(s: PixelSurface, key: string, frame: number, totalFrames: number): void {
  const phase = (frame / Math.max(1, totalFrames)) * Math.PI * 2;
  const hit = key === "diver_hit";
  const aim = key === "diver_aim";
  const dash = key === "diver_dash";
  const slash = key === "diver_slash";
  const kick = dash ? Math.sin(phase) * 6.5 : key === "diver_swim" ? Math.sin(phase) * 4.6 : Math.sin(phase) * 1.8;
  const bob = key === "diver_idle" ? Math.round(Math.sin(phase) * 1.2) : 0;
  const ox = Math.floor((s.w - 96) / 2) - (slash ? 6 : 0) + (dash ? 3 : 0);
  const cy = Math.floor(s.h / 2) + 1 + bob;

  const suit = hit ? ramp(0x9e3b47) : R.navy;
  const suitBack = hit ? ramp(0x7e2e3c) : R.deepNavy;
  const panel = hit ? ramp(0xe0806a) : R.teal;
  const fin = ramp(0xf4c534);
  const finBack = ramp(0xd9a524);
  const tank = ramp(0xc7d3db, { outline: 0x1f3247 });
  const tankBand = ramp(0x2e6fb3);
  const hood = ramp(0x1e2f47);
  const maskFrame = ramp(0x2c3846);
  const glass: Ramp = [0x10283f, 0x1f5f87, 0x3f9fca, 0x8fdcf2, 0xeafcff];
  const glove = ramp(0x2b323c);
  const strap = ramp(0xe0722f);

  // Back leg + flipper (farther, cooler & darker)
  const bAnkX = ox + 21;
  const bAnkY = cy - 3 - kick;
  s.mat(suitBack, { bias: -0.2 }).mLine(ox + 46, cy - 1, ox + 32, cy - 2 - kick * 0.45, 8).mLine(ox + 32, cy - 2 - kick * 0.45, bAnkX, bAnkY, 6.5);
  s.mat(finBack, { bias: -0.25, vgrad: 0.4 }).mPoly([
    bAnkX + 2, bAnkY - 3,
    bAnkX - 15, bAnkY - 8 - kick * 0.55,
    bAnkX - 19, bAnkY - 4 - kick * 0.5,
    bAnkX - 17, bAnkY + 1 - kick * 0.4,
    bAnkX + 1, bAnkY + 3,
  ]);

  // Scuba tank strapped high on the back (rounded cylinder, domed end caps)
  s.mat(tank, { vgrad: 1.5 }).mLine(ox + 36, cy - 11, ox + 62, cy - 11, 11);
  s.mat(tankBand, { vgrad: 1.0 }).mRect(ox + 47, cy - 16.5, 5, 11);

  // Torso & hips + charcoal BCD vest
  s.mat(suit, { vgrad: 1.1 }).mEllipse(ox + 55, cy, 15, 9).mEllipse(ox + 44, cy + 1, 8.5, 7.5);
  s.toneLine(ox + 41, cy + 4, ox + 67, cy + 1, 2.2, 0.9);
  s.mat(ramp(0x323a46), { vgrad: 0.9 }).mPoly([ox + 49, cy - 7, ox + 66, cy - 6, ox + 68, cy + 3, ox + 50, cy + 3]);

  // Front leg + flipper
  const fAnkX = ox + 21;
  const fAnkY = cy + 4 + kick;
  s.mat(suit, { vgrad: 0.7 }).mLine(ox + 46, cy + 3, ox + 32, cy + 4 + kick * 0.45, 8.5).mLine(ox + 32, cy + 4 + kick * 0.45, fAnkX, fAnkY, 7);
  s.toneLine(ox + 44, cy + 1, ox + 24, fAnkY - 2, 1.6, 0.8);
  s.mat(fin, { vgrad: 0.5 }).mPoly([
    fAnkX + 2, fAnkY - 3,
    fAnkX - 16, fAnkY - 6 + kick * 0.35,
    fAnkX - 21, fAnkY - 1 + kick * 0.5,
    fAnkX - 18, fAnkY + 4 + kick * 0.55,
    fAnkX + 1, fAnkY + 4,
  ]);

  // Teal side panels & BCD harness straps
  s.mat(panel, { vgrad: 0.6 }).mLine(ox + 40, cy + 3, ox + 52, cy + 2, 3);
  s.mat(strap).mRect(ox + 58, cy - 8, 3, 13);
  s.mat(glove).mRect(ox + 41, cy - 6, 3, 14);

  // Hooded head (raised, clearly readable), cheek, mask & regulator
  const hx = ox + 76;
  const hy = cy - 7;
  s.mat(hood, { vgrad: 1.2 }).mEllipse(hx, hy, 10, 9.5).mEllipse(hx - 6, hy + 5, 6, 5);
  s.mat(hit ? ramp(0xeaa08a) : R.skinTan, { vgrad: 0.6 }).mEllipse(hx + 5, hy + 5, 5.5, 4.5);
  s.mat(maskFrame, { vgrad: 0.6 }).mEllipse(hx + 5, hy - 2, 7, 6);
  s.mat(glass, { vgrad: 1.7 }).mEllipse(hx + 6, hy - 2.5, 5.2, 4.4);
  s.mat(ramp(0x40505e)).mEllipse(hx + 10, hy + 6, 3, 2.6);

  // Arms tucked forward under the head (aim / dash pose extends straight ahead)
  const extended = aim || dash || slash;
  const shX = ox + 63;
  const shY = cy + 1;
  const handX = aim ? ox + 92 : dash ? ox + 93 : slash ? ox + 91 : ox + 83;
  const handY = aim ? cy + 1 : dash ? cy : slash ? cy - 4 : cy + 9 + Math.round(Math.cos(phase) * 1.2);
  const elbX = extended ? (shX + handX) * 0.5 : shX + 9;
  const elbY = extended ? (shY + handY) * 0.5 + 1 : cy + 8;
  s.mat(suit, { vgrad: 0.5 }).mLine(shX, shY, elbX, elbY, 6).mLine(elbX, elbY, handX - 2, handY, 5);
  s.toneLine(shX, shY - 2, handX - 3, handY - 2, 1.2, 0.8);
  s.mat(glove).mEllipse(handX, handY, 3.2, 3);

  s.bake();

  // Flat accents: fin ribs, tank specular, valve, hose, visor glint, buckle
  for (let k = 0; k < 3; k++) {
    s.line(fAnkX - 3 - k * 5, fAnkY - 2 + k * 0.4 + kick * 0.1 * k, fAnkX - 6 - k * 5, fAnkY + 2 + kick * 0.2 * k, 0xc98d16, 1);
  }
  // tank specular streak (shiny cylinder) + valve knob
  s.line(ox + 37, cy - 14, ox + 46, cy - 14, 0xffffff, 1);
  s.line(ox + 53, cy - 14, ox + 61, cy - 14, 0xffffff, 1);
  s.line(ox + 39, cy - 13, ox + 44, cy - 13, 0xeef8fc, 1);
  s.rect(ox + 65, cy - 14, 3, 5, 0x5e6b78);
  s.rect(ox + 67, cy - 16, 3, 3, 0xf08a2e);
  s.px(ox + 67, cy - 16, 0xffd29a);
  // regulator hose loop
  s.line(ox + 69, cy - 12, ox + 72, cy - 2, 0x26303c, 2);
  s.line(ox + 72, cy - 2, hx + 8, hy + 8, 0x26303c, 2);
  // reflective visor glints
  s.px(hx + 3, hy - 4, 0xffffff);
  s.px(hx + 4, hy - 4, 0xffffff);
  s.px(hx + 3, hy - 3, 0xffffff);
  s.px(hx + 8, hy - 1, 0xd8f6ff);
  s.px(hx + 7, hy, 0xd8f6ff);
  // buckle
  s.rect(ox + 41, cy, 3, 3, 0xf4c534);
  s.px(ox + 42, cy + 1, 0x8a6510);
  if (hit) {
    s.px(hx + 5, hy - 3, 0xffffff);
    s.px(hx + 8, hy - 3, 0xffffff);
  }

  s.selOut();

  if (slash) {
    const arcAlpha = Math.max(110, 245 - frame * 34);
    const startA = -1.3 + frame * 0.3;
    for (let step = 0; step <= 26; step++) {
      const a = startA + (step / 26) * 1.95;
      const rr = 22 + Math.sin((step / 26) * Math.PI) * 3;
      const rx = ox + 80 + Math.cos(a) * rr;
      const ry = cy - 2 + Math.sin(a) * rr;
      const thick = 1.6 + Math.sin((step / 26) * Math.PI) * 2.2;
      s.ellipse(rx, ry, thick, thick, 0xbfefff, arcAlpha);
      s.px(rx + Math.cos(a) * 1.5, ry + Math.sin(a) * 1.5, 0xffffff, arcAlpha);
    }
  }
}

// ---------------------------------------------------------------------------
// Fish, sharks & deep creatures
// ---------------------------------------------------------------------------

function drawFish(s: PixelSurface, key: string, frame: number, totalFrames: number): void {
  const phase = (frame / Math.max(1, totalFrames)) * Math.PI * 2;
  const W = s.w;
  const H = s.h;
  const wag = Math.sin(phase) * H * 0.1;
  const cy = Math.floor(H * 0.52);

  if (key === "fish_sunburst_tang") {
    // Disc-shaped yellow surgeonfish with high dorsal/anal fins and pale scalpel spine
    const body = ramp(0xf0c02c);
    const finR = ramp(0xe3a21e);
    s.mat(finR, { vgrad: 0.3 }).mPoly(tailPoly(W * 0.2, cy, W * 0.18, H * 0.28, wag, 0.3));
    s.mat(finR, { vgrad: 0.2 }).mPoly([W * 0.26, cy - H * 0.14, W * 0.4, cy - H * 0.47, W * 0.66, cy - H * 0.38, W * 0.62, cy - H * 0.2]);
    s.mat(finR, { vgrad: 0.2 }).mPoly([W * 0.26, cy + H * 0.12, W * 0.42, cy + H * 0.44, W * 0.64, cy + H * 0.34, W * 0.6, cy + H * 0.16]);
    s.mat(body, { vgrad: 1.1 }).mEllipse(W * 0.53, cy, W * 0.3, H * 0.34);
    s.mPoly([W * 0.7, cy - H * 0.22, W * 0.88, cy - H * 0.02, W * 0.86, cy + H * 0.08, W * 0.7, cy + H * 0.18]);
    s.toneWhere((x, y) => (x + y * 2) % 7 === 0 && y % 2 === 0, -0.5);
    s.bake();
    s.line(W * 0.24, cy + 1, W * 0.28, cy - 1, 0xffffff, 1);
    s.line(W * 0.73, cy - H * 0.05, W * 0.8, cy + H * 0.1, 0xd99a1c, 1);
    eye(s, W * 0.74, cy - H * 0.1, 2);
    s.selOut();
    return;
  }

  if (key === "fish_coral_clown") {
    const body = ramp(0xec7330);
    const band = ramp(0xf3eee4, { outline: 0x3a2018 });
    s.mat(ramp(0xe05a24), { vgrad: 0.3 }).mPoly(tailPoly(W * 0.22, cy, W * 0.2, H * 0.3, wag, 0.15));
    s.mat(ramp(0xe05a24), { vgrad: 0.2 }).mPoly([W * 0.3, cy - H * 0.2, W * 0.44, cy - H * 0.44, W * 0.62, cy - H * 0.4, W * 0.66, cy - H * 0.24]);
    s.mat(body, { vgrad: 1.1 }).mPoly(fishPoly(W * 0.2, W * 0.92, cy, H * 0.3, H * 0.3, 0.6, 0.34, 0.45));
    const g = s.group;
    s.mat(band, { vgrad: 0.6 }).mEllipse(W * 0.42, cy, W * 0.06, H * 0.3);
    s.mat(band, { vgrad: 0.6 }).mEllipse(W * 0.7, cy, W * 0.055, H * 0.29);
    s.mat(ramp(0xd8641f), { vgrad: 0.2 }).mEllipse(W * 0.6, cy + H * 0.2, W * 0.08, H * 0.08);
    s.toneWhere((x, y) => y > cy + H * 0.12, -0.3, g);
    s.bake();
    // thin dark band edging
    for (const bx of [W * 0.42, W * 0.7]) {
      for (let y = Math.floor(cy - H * 0.28); y <= cy + H * 0.28; y++) {
        s.pxOn(bx - W * 0.075, y, 0x3a2018);
        s.pxOn(bx + W * 0.07, y, 0x3a2018);
      }
    }
    eye(s, W * 0.8, cy - H * 0.08, 1.8);
    s.selOut();
    return;
  }

  if (key === "fish_cobalt_sardine") {
    const back = ramp(0x2f5f86);
    const flank = ramp(0xb6c8d3, { outline: 0x1d3550 });
    s.mat(ramp(0x3c6d8f), { vgrad: 0.3 }).mPoly(tailPoly(W * 0.2, cy, W * 0.18, H * 0.38, wag * 0.8, 0.55));
    s.mat(flank, { vgrad: 0.9 }).mPoly(fishPoly(W * 0.18, W * 0.96, cy, H * 0.32, H * 0.3, 0.5, 0.22, 0.1));
    const g = s.group;
    s.toneWhere((_x, y) => y > cy + 1, 0.6, g);
    s.mat(back, { vgrad: 0.6 }).mPoly(fishPoly(W * 0.2, W * 0.9, cy - H * 0.06, H * 0.26, 1, 0.48, 0.25, 0.05));
    s.bake();
    for (let i = 0; i < 4; i++) s.pxOn(W * (0.42 + i * 0.09), cy - 1, 0x1d3550);
    s.line(W * 0.26, cy, W * 0.8, cy, 0xe8f4fa, 1);
    eye(s, W * 0.84, cy - 1, 1.2);
    s.selOut();
    return;
  }

  if (key === "fish_amber_snapper") {
    const body = ramp(0xd95a40);
    const belly = ramp(0xf0b597, { outline: 0x5a2420 });
    const finR = ramp(0xc4433a);
    s.mat(finR, { vgrad: 0.3 }).mPoly(tailPoly(W * 0.2, cy, W * 0.19, H * 0.36, wag, 0.35));
    s.mat(finR, { vgrad: 0.3 }).mPoly([W * 0.28, cy - H * 0.2, W * 0.4, cy - H * 0.45, W * 0.66, cy - H * 0.42, W * 0.72, cy - H * 0.26]);
    s.mat(body, { vgrad: 1.1 }).mPoly(fishPoly(W * 0.18, W * 0.95, cy, H * 0.36, H * 0.3, 0.55, 0.2, 0.25));
    s.mat(belly, { vgrad: 0.4 }).mPoly(fishPoly(W * 0.3, W * 0.86, cy + H * 0.14, 2, H * 0.15, 0.5, 0.3, 0.1));
    s.mat(finR, { vgrad: 0.2 }).mPoly([W * 0.58, cy + H * 0.02, W * 0.5, cy + H * 0.2, W * 0.64, cy + H * 0.12]);
    s.toneWhere((x, y) => (x * 2 + y) % 6 === 0 && y % 2 === 1 && y < cy + H * 0.1, -0.55, s.group - 2);
    s.bake();
    s.line(W * 0.3, cy - H * 0.05, W * 0.8, cy - H * 0.08, 0xf6c9a4, 1);
    s.line(W * 0.86, cy + H * 0.08, W * 0.93, cy + H * 0.07, 0x5a2420, 1);
    eye(s, W * 0.82, cy - H * 0.1, 2.4, 0x221316, 0xf3d26a);
    s.selOut();
    return;
  }

  if (key === "fish_reef_lionfish") {
    const ray = ramp(0xd9a088);
    // Feathery pectoral fan & dorsal spines
    for (let sp = 0; sp < 9; sp++) {
      const a = -2.55 + sp * 0.2;
      const len = W * (0.26 + (sp % 3) * 0.03);
      s.mat(sp % 2 === 0 ? ramp(0xb84a3a) : ramp(0xf0e0cc, { outline: 0x5a2620 }), { vgrad: 0 })
        .mLine(W * 0.5, cy - H * 0.06, W * 0.5 + Math.cos(a) * len, cy - H * 0.06 + Math.sin(a) * len * 1.05 + wag * 0.2, 2.2);
    }
    s.mat(ray, { vgrad: 0.3 }).mPoly([W * 0.56, cy + H * 0.05, W * 0.3, cy + H * 0.48, W * 0.52, cy + H * 0.44, W * 0.72, cy + H * 0.12]);
    const fanG = s.group;
    s.toneWhere((x, y) => ((x >> 1) + (y >> 1)) % 3 === 0, -1.0, fanG);
    s.mat(ramp(0xe8d2bc), { vgrad: 0.3 }).mPoly(tailPoly(W * 0.24, cy, W * 0.2, H * 0.24, wag, 0.1));
    s.mat(ramp(0xa63c32), { vgrad: 1.0 }).mPoly(fishPoly(W * 0.22, W * 0.92, cy, H * 0.22, H * 0.2, 0.55, 0.3, 0.3));
    const bodyG = s.group;
    s.toneWhere((x) => Math.floor(x / 4) % 2 === 0, 1.6, bodyG);
    s.bake();
    s.line(W * 0.84, cy - H * 0.16, W * 0.88, cy - H * 0.28, 0xe8d2bc, 1);
    eye(s, W * 0.8, cy - H * 0.06, 2, 0x1e1014, 0xf2d97a);
    s.selOut();
    return;
  }

  if (key === "fish_razor_barracuda") {
    const back = ramp(0x4c6470);
    const flank = ramp(0xc2cdd2, { outline: 0x1f3242 });
    s.mat(ramp(0x6e7c64), { vgrad: 0.3 }).mPoly(tailPoly(W * 0.14, cy, W * 0.12, H * 0.42, wag * 0.8, 0.5));
    s.mat(ramp(0x55666f)).mPoly([W * 0.38, cy - H * 0.12, W * 0.42, cy - H * 0.4, W * 0.5, cy - H * 0.14]);
    s.mat(ramp(0x55666f)).mPoly([W * 0.24, cy - H * 0.08, W * 0.27, cy - H * 0.3, W * 0.32, cy - H * 0.1]);
    s.mat(flank, { vgrad: 0.8 }).mPoly(fishPoly(W * 0.13, W * 0.98, cy, H * 0.26, H * 0.24, 0.45, 0.3, 0.2));
    const fg = s.group;
    s.toneWhere((_x, y) => y > cy + 2, 0.7, fg);
    s.mat(back, { vgrad: 0.4 }).mPoly(fishPoly(W * 0.15, W * 0.9, cy - H * 0.04, H * 0.22, 1, 0.45, 0.4, 0.05));
    s.bake();
    for (let st = 0; st < 9; st++) {
      const bx = W * (0.22 + st * 0.075);
      s.line(bx, cy - H * 0.2, bx - 2, cy + H * 0.02, 0x2a3e4a, 1);
    }
    // underbite jaw & teeth
    s.line(W * 0.86, cy + H * 0.1, W * 0.99, cy + H * 0.04, 0x2a3e4a, 1);
    for (let t = 0; t < 4; t++) s.px(W * (0.88 + t * 0.025), cy + H * 0.06, 0xf6f2e6);
    s.px(W * 0.98, cy + H * 0.02, 0xf6f2e6);
    eye(s, W * 0.85, cy - H * 0.06, 2, 0x16202a, 0xf0e08a);
    s.selOut();
    return;
  }

  if (key === "fish_lantern_angler") {
    // Deep anglerfish: mottled umber bulk, cavernous toothy maw, glowing lure
    const body = ramp(0x5a4560, { outline: 0x15101e });
    const lure = Math.sin(phase) * 2;
    s.mat(ramp(0x463650), { vgrad: 0.3 }).mPoly(tailPoly(W * 0.2, cy, W * 0.17, H * 0.3, wag * 0.6, 0.2));
    s.mat(ramp(0x4b3a56)).mPoly([W * 0.3, cy - H * 0.2, W * 0.36, cy - H * 0.38, W * 0.5, cy - H * 0.3]);
    s.mat(body, { vgrad: 1.0 }).mEllipse(W * 0.52, cy, W * 0.32, H * 0.36);
    s.mEllipse(W * 0.32, cy + H * 0.02, W * 0.14, H * 0.2);
    const bg = s.group;
    s.toneWhere((x, y) => ((x * 7 + y * 13) % 23) < 3, -0.9, bg);
    s.toneWhere((x, y) => ((x * 5 + y * 11) % 31) < 2, 0.8, bg);
    // jaw cavity
    s.mat(ramp(0x2a1424), { vgrad: 0 }).mPoly([W * 0.62, cy + H * 0.0, W * 0.86, cy - H * 0.1, W * 0.9, cy + H * 0.12, W * 0.66, cy + H * 0.24]);
    s.mat(ramp(0x4c3a58), { vgrad: 0.4 }).mPoly([W * 0.6, cy + H * 0.2, W * 0.9, cy + H * 0.1, W * 0.86, cy + H * 0.3, W * 0.62, cy + H * 0.34]);
    // pectoral fin
    s.mat(ramp(0x6b5674), { vgrad: 0.3 }).mPoly([W * 0.46, cy + H * 0.08, W * 0.4, cy + H * 0.38, W * 0.54, cy + H * 0.3]);
    // illicium rod
    s.mat(ramp(0x6b5674), { vgrad: 0 }).mTube([W * 0.6, cy - H * 0.3, W * 0.72, cy - H * 0.46, W * 0.86, cy - H * 0.42 + lure], 1.2, 0.9);
    s.bake();
    // teeth
    for (let t = 0; t < 6; t++) {
      const tx = W * (0.66 + t * 0.04);
      s.line(tx, cy - H * 0.04 + t * 0.5, tx + 1, cy + H * 0.04 + t * 0.5, 0xf1ead6, 1);
      s.line(tx, cy + H * 0.21 - t * 0.6, tx + 1, cy + H * 0.13 - t * 0.6, 0xf1ead6, 1);
    }
    // glowing lure bulb
    const lx = W * 0.88;
    const ly = cy - H * 0.4 + lure;
    s.ellipse(lx, ly, W * 0.06, W * 0.06, 0x9ff6ff, 110);
    s.ellipse(lx, ly, W * 0.035, W * 0.035, 0xe8fffb);
    s.px(lx - 1, ly - 2, 0xffffff);
    eye(s, W * 0.66, cy - H * 0.14, 2.6, 0x0f1622, 0xb7e6f0);
    s.selOut();
    return;
  }

  if (key === "fish_kelp_tuna") {
    const back = ramp(0x203a5e);
    const mid = ramp(0x6f8fae, { outline: 0x15243a });
    const belly = ramp(0xdfe6ea, { outline: 0x2a3a4c });
    s.mat(ramp(0x22385a), { vgrad: 0.2 }).mPoly([
      W * 0.2, cy - 2, W * 0.04, cy - H * 0.46 + wag, W * 0.1, cy + wag * 0.3, W * 0.04, cy + H * 0.46 + wag, W * 0.2, cy + 2,
    ]);
    s.mat(ramp(0x2a466e)).mPoly([W * 0.42, cy - H * 0.22, W * 0.52, cy - H * 0.48, W * 0.6, cy - H * 0.22]);
    s.mat(ramp(0xc9a23a)).mPoly([W * 0.5, cy + H * 0.2, W * 0.56, cy + H * 0.42, W * 0.6, cy + H * 0.2]);
    s.mat(mid, { vgrad: 0.6 }).mPoly(fishPoly(W * 0.18, W * 0.96, cy, H * 0.34, H * 0.32, 0.5, 0.12, 0.2));
    const mg = s.group;
    s.mat(back, { vgrad: 0.5 }).mPoly(fishPoly(W * 0.2, W * 0.9, cy - H * 0.04, H * 0.3, 2, 0.5, 0.15, 0.1));
    s.mat(belly, { vgrad: 0.4 }).mPoly(fishPoly(W * 0.26, W * 0.9, cy + H * 0.12, 2, H * 0.2, 0.5, 0.2, 0.1));
    s.toneWhere((x, y) => (x + (y >> 1)) % 5 === 0 && y % 2 === 0, -0.6, mg);
    s.mat(ramp(0x3a5a80), { vgrad: 0.2 }).mPoly([W * 0.66, cy + H * 0.0, W * 0.52, cy + H * 0.14, W * 0.66, cy + H * 0.08]);
    s.bake();
    for (let f = 0; f < 6; f++) {
      const fx = W * (0.22 + f * 0.035);
      s.rect(fx, cy - H * 0.26 + f * 0.6, 2, 2, 0xf0c43a);
      s.rect(fx, cy + H * 0.22 - f * 0.4, 2, 2, 0xf0c43a);
    }
    s.line(W * 0.24, cy - 1, W * 0.68, cy - 3, 0x9fb8cf, 1);
    s.line(W * 0.78, cy - H * 0.2, W * 0.8, cy + H * 0.14, 0x1a2c44, 1);
    eye(s, W * 0.86, cy - H * 0.08, 2.4, 0x0d1624, 0xd6e2ea);
    s.selOut();
    return;
  }

  if (key === "fish_crimson_shark") {
    // Saw shark: muted rust-slate predator, heterocercal tail, toothed rostrum
    const tailWag = Math.sin(phase) * H * 0.12;
    const back = ramp(0x8a4e48, { outline: 0x241216 });
    const belly = ramp(0xe6ded6, { outline: 0x3a2a2a });
    const finR = ramp(0x744038, { outline: 0x1f1014 });
    s.mat(finR, { vgrad: 0.3 }).mPoly([
      W * 0.26, cy - H * 0.04, W * 0.02, cy - H * 0.44 + tailWag, W * 0.1, cy - H * 0.06 + tailWag * 0.4,
      W * 0.06, cy + H * 0.24 + tailWag, W * 0.26, cy + H * 0.08,
    ]);
    s.mat(finR, { vgrad: 0.3 }).mPoly([W * 0.42, cy - H * 0.18, W * 0.5, cy - H * 0.5, W * 0.6, cy - H * 0.18]);
    s.mat(finR).mPoly([W * 0.3, cy - H * 0.1, W * 0.33, cy - H * 0.26, W * 0.38, cy - H * 0.1]);
    s.mat(back, { vgrad: 0.9 }).mPoly(fishPoly(W * 0.22, W * 0.78, cy, H * 0.26, H * 0.22, 0.6, 0.2, 0.55));
    const bg = s.group;
    s.toneWhere((x, y) => ((x * 3 + y * 7) % 19) < 2 && y < cy, -0.7, bg);
    s.mat(belly, { vgrad: 0.3 }).mPoly(fishPoly(W * 0.3, W * 0.77, cy + H * 0.1, 2, H * 0.12, 0.6, 0.2, 0.3));
    s.mat(finR, { vgrad: 0.3 }).mPoly([W * 0.58, cy + H * 0.06, W * 0.48, cy + H * 0.42, W * 0.66, cy + H * 0.14]);
    // rostrum (saw)
    s.mat(ramp(0xa8685a, { outline: 0x2a1418 }), { vgrad: 0.6 }).mPoly([W * 0.76, cy - H * 0.08, W * 0.99, cy - H * 0.02, W * 0.99, cy + H * 0.02, W * 0.76, cy + H * 0.06]);
    s.bake();
    for (let t = 0; t < 9; t++) {
      const tx = W * (0.79 + t * 0.022);
      s.px(tx, cy - H * 0.07 - 1, 0xf2ead8);
      s.px(tx + 1, cy + H * 0.05 + 1, 0xf2ead8);
    }
    for (let g = 0; g < 4; g++) s.line(W * (0.66 + g * 0.018), cy - H * 0.06, W * (0.655 + g * 0.018), cy + H * 0.08, 0x3a1c20, 1);
    s.line(W * 0.7, cy + H * 0.12, W * 0.76, cy + H * 0.1, 0x3a1c20, 1);
    eye(s, W * 0.72, cy - H * 0.08, 2.2, 0x14080c, 0xe8b860);
    s.selOut();
    return;
  }

  if (key === "fish_glass_jelly") {
    const pulse = Math.sin(phase);
    const bcx = W * 0.5;
    const bcy = H * 0.3;
    const brx = W * (0.4 + pulse * 0.03);
    const bry = H * (0.22 - pulse * 0.015);
    // trailing tentacles (frilly oral arms + fine threads)
    for (let t = 0; t < 7; t++) {
      const tx = bcx - brx * 0.75 + (t / 6) * brx * 1.5;
      for (let seg = 0; seg < Math.floor(H * 0.55); seg++) {
        const wv = Math.sin(phase + seg * 0.22 + t * 1.3) * (1.5 + seg * 0.05);
        s.px(tx + wv, bcy + bry * 0.6 + seg, t % 2 === 0 ? 0xd2a6f0 : 0x9ee6f2, 170);
      }
    }
    s.mat(ramp(0xe6b8f2, { outline: 0x4a2a66 }), { vgrad: 0.2 }).mTube([bcx - 3, bcy + bry * 0.6, bcx - 5, bcy + H * 0.45, bcx - 2, bcy + H * 0.6], 2.6, 1.2, 215);
    s.mat(ramp(0xe6b8f2, { outline: 0x4a2a66 }), { vgrad: 0.2 }).mTube([bcx + 3, bcy + bry * 0.6, bcx + 6, bcy + H * 0.48, bcx + 3, bcy + H * 0.64], 2.6, 1.2, 215);
    // translucent bell
    s.mat(ramp(0x8fd2ee, { outline: 0x234a6a }), { vgrad: 1.3 }).mEllipse(bcx, bcy, brx, bry, 200);
    s.mRect(bcx - brx, bcy, brx * 2, bry * 0.5, 200);
    s.mat(ramp(0xc59ae8, { outline: 0x4a2a66 }), { vgrad: 0.4 }).mEllipse(bcx, bcy + bry * 0.1, brx * 0.42, bry * 0.42, 220);
    s.bake();
    for (let k = 0; k < 4; k++) s.ellipse(bcx - brx * 0.35 + k * brx * 0.23, bcy + bry * 0.08, 1.4, 1.4, 0xf0d6ff);
    s.line(bcx - brx * 0.6, bcy - bry * 0.45, bcx - brx * 0.2, bcy - bry * 0.75, 0xffffff, 1);
    s.line(bcx - brx, bcy + bry * 0.5, bcx + brx, bcy + bry * 0.5, 0xe6f8ff, 1, 220);
    s.selOut(200);
    return;
  }

  if (key === "fish_frost_cod") {
    const back = ramp(0x7d8a6c);
    const belly = ramp(0xe6e1cc, { outline: 0x3a3a30 });
    s.mat(ramp(0x6b7860), { vgrad: 0.3 }).mPoly(tailPoly(W * 0.18, cy, W * 0.16, H * 0.32, wag, 0.08));
    s.mat(ramp(0x6b7860)).mPoly([W * 0.3, cy - H * 0.22, W * 0.36, cy - H * 0.42, W * 0.46, cy - H * 0.24]);
    s.mat(ramp(0x6b7860)).mPoly([W * 0.48, cy - H * 0.26, W * 0.54, cy - H * 0.44, W * 0.62, cy - H * 0.26]);
    s.mat(back, { vgrad: 1.0 }).mPoly(fishPoly(W * 0.16, W * 0.95, cy, H * 0.32, H * 0.3, 0.6, 0.22, 0.4));
    const bg = s.group;
    s.toneWhere((x, y) => ((x * 5 + y * 9) % 13) === 0 && y < cy + 2, -1.0, bg);
    s.mat(belly, { vgrad: 0.3 }).mPoly(fishPoly(W * 0.26, W * 0.88, cy + H * 0.14, 2, H * 0.14, 0.55, 0.2, 0.2));
    s.mat(ramp(0x8a9776)).mPoly([W * 0.66, cy + H * 0.02, W * 0.58, cy + H * 0.24, W * 0.72, cy + H * 0.12]);
    s.bake();
    s.line(W * 0.22, cy, W * 0.8, cy - H * 0.06, 0xd8dcc4, 1);
    s.line(W * 0.92, cy + H * 0.14, W * 0.9, cy + H * 0.28, 0x5a5e48, 1);
    eye(s, W * 0.84, cy - H * 0.1, 2.2, 0x161a12, 0xe4e0b0);
    s.selOut();
    return;
  }

  if (key === "fish_ember_eel") {
    // Moray eel: sinuous mottled body, dorsal fin ribbon, gaping toothy head
    const body = ramp(0xb06a34, { outline: 0x2a160c });
    const pts: number[] = [];
    const x0 = W * 0.03;
    const x1 = W * 0.82;
    const n = 22;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = x0 + (x1 - x0) * t;
      pts.push(x, cy + Math.sin(phase + t * 5.2) * H * 0.16 * (1 - t * 0.6));
    }
    s.mat(ramp(0x7a4a24), { vgrad: 0.2 }).mTube(pts.map((v, i) => (i % 2 === 1 ? v - H * 0.1 : v)), H * 0.05, H * 0.1);
    s.mat(body, { vgrad: 1.0 }).mTube(pts, H * 0.08, H * 0.2);
    const hy = pts[pts.length - 1]!;
    s.mEllipse(W * 0.86, hy - H * 0.02, W * 0.09, H * 0.22);
    const g = s.group;
    s.toneWhere((x, y) => ((x * 3 + y * 5) % 11) < 2, -1.1, g);
    s.toneWhere((x, y) => ((x * 7 + y * 3) % 17) === 0, 1.0, g);
    s.mat(ramp(0x3a1a12), { vgrad: 0 }).mPoly([W * 0.88, hy + H * 0.02, W * 0.99, hy - H * 0.04, W * 0.99, hy + H * 0.12, W * 0.88, hy + H * 0.12]);
    s.bake();
    for (let t = 0; t < 4; t++) s.px(W * (0.9 + t * 0.022), hy + H * 0.0, 0xf4ecd8);
    for (let t = 0; t < 3; t++) s.px(W * (0.91 + t * 0.022), hy + H * 0.11, 0xf4ecd8);
    s.line(W * 0.8, hy - H * 0.02, W * 0.81, hy + H * 0.12, 0x4a2414, 1);
    eye(s, W * 0.89, hy - H * 0.1, 1.8, 0x1a0c06, 0xe6d24a);
    s.selOut();
    return;
  }

  // Generic fallback creature
  s.mat(ramp(0x2dd4bf)).mEllipse(W * 0.5, cy, W * 0.34, H * 0.34);
  s.bake();
  eye(s, W * 0.66, cy - 2, 1.5);
  s.selOut();
}

// ---------------------------------------------------------------------------
// Environment, props & boat
// ---------------------------------------------------------------------------

function drawEnvironmentOrProp(s: PixelSurface, key: string, frame: number): void {
  if (key.startsWith("tile_")) {
    const baseHex =
      key === "tile_reef_rock"
        ? 0x3f6f74
        : key === "tile_kelp_rock"
          ? 0x2f5a50
          : key === "tile_glacial_ice"
            ? 0x6a9ab4
            : key === "tile_vent_obsidian"
              ? 0x2c2a3a
              : 0x2a3a4c;
    const r = ramp(baseHex);
    const sand = ramp(0xd8cfa8);
    s.mat(r, { vgrad: 0.4 }).mRect(0, 4, s.w, s.h - 4);
    const g = s.group;
    const shift = (frame * 7) % 16;
    s.toneWhere((x, y) => ((y + (x >> 3)) % 7 === 0), -1.0, g);
    s.toneWhere((x, y) => ((x + shift) % 11 === 0 && y % 7 > 2), -0.8, g);
    s.toneWhere((x, y) => ((x * 3 + y * 5 + frame) % 17 === 0), 0.9, g);
    s.mat(sand, { vgrad: 0.2 }).mRect(0, 0, s.w, 5);
    s.bake();
    if (key === "tile_reef_rock" && frame % 2 === 0) {
      s.ellipse(10 + frame * 4, 2, 4, 2.2, frame === 0 ? 0xd45b58 : 0xd6963d);
      s.px(9 + frame * 4, 1, 0xf6e8d8);
    }
    return;
  }

  if (key === "prop_kelp_frond") {
    const phase = (frame / 4) * Math.PI * 2;
    const stalk = ramp(0x3f8a4a);
    const leaf = ramp(0x5aa85a);
    const pts: number[] = [];
    for (let y = s.h - 1; y >= 4; y -= 4) {
      const t = 1 - y / s.h;
      pts.push(12 + Math.sin(phase + t * 3.8) * (3.8 * t + 1.0), y);
    }
    s.mat(stalk, { vgrad: 0.6 }).mTube(pts, 1.4, 0.8);
    for (let k = 1; k < (pts.length >> 1) - 1; k += 2) {
      const sx = pts[k * 2]!;
      const sy = pts[k * 2 + 1]!;
      const side = k % 4 === 1 ? 1 : -1;
      s.mat(leaf, { vgrad: 0.5 }).mPoly([sx, sy, sx + side * 8, sy - 4, sx + side * 9, sy - 1, sx + side * 2, sy + 2]);
    }
    s.bake();
    s.selOut();
    return;
  }

  if (key === "prop_o2_clam") {
    const open = frame === 0;
    const W = s.w;
    const H = s.h;
    const shell = ramp(0x8e5bc4);
    const lip = ramp(0xc48ee6, { outline: 0x3a2058 });
    s.mat(shell, { vgrad: 0.9 }).mPoly([W * 0.08, H * 0.7, W * 0.5, H * 0.98, W * 0.92, H * 0.7, W * 0.82, H * 0.58, W * 0.18, H * 0.58]);
    const lower = s.group;
    s.toneWhere((x) => Math.floor(x / 5) % 2 === 0, -0.6, lower);
    if (open) {
      s.mat(ramp(0xf1d9e8, { outline: 0x5a3a58 }), { vgrad: 0.4 }).mEllipse(W * 0.5, H * 0.6, W * 0.32, H * 0.1);
      s.mat(shell, { vgrad: 0.9 }).mPoly([W * 0.1, H * 0.44, W * 0.18, H * 0.12, W * 0.5, H * 0.02, W * 0.82, H * 0.12, W * 0.9, H * 0.44, W * 0.5, H * 0.36]);
      const upper = s.group;
      s.toneWhere((x) => Math.floor(x / 5) % 2 === 0, -0.6, upper);
      s.mat(lip, { vgrad: 0.4 }).mRect(W * 0.14, H * 0.4, W * 0.72, 3);
      s.bake();
      s.ellipse(W * 0.5, H * 0.5, W * 0.17, W * 0.17, 0x22d3ee, 130);
      s.ellipse(W * 0.5, H * 0.5, W * 0.11, W * 0.11, 0xa5f3fc);
      s.ellipse(W * 0.47, H * 0.46, W * 0.04, W * 0.04, 0xffffff);
    } else {
      s.mat(shell, { vgrad: 0.9 }).mPoly([W * 0.08, H * 0.66, W * 0.2, H * 0.36, W * 0.5, H * 0.3, W * 0.8, H * 0.36, W * 0.92, H * 0.66]);
      const upper = s.group;
      s.toneWhere((x) => Math.floor(x / 5) % 2 === 0, -0.6, upper);
      s.bake();
      s.line(W * 0.1, H * 0.66, W * 0.9, H * 0.66, 0x3a2058, 1);
    }
    s.selOut();
    return;
  }

  if (key === "prop_escape_pod") {
    const W = s.w;
    const H = s.h;
    const beacon = frame === 0 ? 0x5ef0a8 : 0x7fd8ff;
    s.mat(R.darkSteel, { vgrad: 0.5 }).mRect(W * 0.25, H * 0.78, W * 0.5, H * 0.13);
    s.mat(R.orange).mRect(W * 0.32, H * 0.88, W * 0.12, H * 0.08).mRect(W * 0.56, H * 0.88, W * 0.12, H * 0.08);
    s.mat(R.yellow, { vgrad: 1.2 }).mEllipse(W * 0.5, H * 0.52, W * 0.36, H * 0.32);
    s.mat(R.rubber).mRect(W * 0.16, H * 0.62, W * 0.68, H * 0.07);
    s.mat(R.darkSteel).mEllipse(W * 0.5, H * 0.4, W * 0.22, W * 0.22);
    s.mat([0x10283f, 0x1f5f87, 0x3f9fca, 0x8fdcf2, 0xeafcff], { vgrad: 1.4 }).mEllipse(W * 0.5, H * 0.4, W * 0.17, W * 0.17);
    s.mat(R.steel).mRect(W * 0.46, H * 0.06, W * 0.08, H * 0.08);
    s.bake();
    for (let cx = W * 0.2; cx < W * 0.8; cx += W * 0.14) s.rect(cx, H * 0.625, W * 0.07, H * 0.06, 0xf08a2e);
    s.ellipse(W * 0.5, H * 0.08, W * 0.1, W * 0.09, beacon);
    s.px(W * 0.47, H * 0.05, 0xffffff);
    s.rect(W * 0.42, H * 0.33, 3, 2, 0xffffff);
    s.selOut();
    return;
  }

  if (key === "boat_deck_hull") {
    // Legacy 2D trawler card (unused by 3D renderer but kept populated & on-palette)
    const white = ramp(0xeef0ea, { outline: 0x22364a });
    const teal = ramp(0x1f8a93);
    const crimson = ramp(0xb2363a);
    s.mat(R.steel).mRect(168, 8, 4, 42);
    s.mat(white, { vgrad: 0.8 }).mRect(128, 34, 86, 40);
    s.mat(teal).mRect(124, 30, 94, 7);
    s.mat(R.yellow).mRect(56, 46, 70, 8);
    s.mat(white, { vgrad: 0.6 }).mPoly([14, 74, 298, 74, 276, 112, 48, 112]);
    s.mat(teal).mRect(28, 84, 260, 9);
    s.mat(crimson).mRect(44, 100, 236, 12);
    s.bake();
    for (let x = 136; x < 210; x += 26) s.rect(x, 42, 20, 14, 0x3f9fca);
    for (let px = 76; px <= 236; px += 40) s.ellipse(px, 88, 4, 4, 0x8fdcf2);
    s.ellipse(160, 77, 8, 8, 0xc83c3c);
    s.ellipse(160, 77, 4, 4, 0xf4f0e6);
    s.selOut();
    return;
  }

  s.rect(2, 2, s.w - 4, s.h - 4, 0x38bdf8);
  s.selOut();
}

// ---------------------------------------------------------------------------
// Weapons & pickups
// ---------------------------------------------------------------------------

function drawWeaponOrPickup(s: PixelSurface, key: string, frame: number): void {
  const W = s.w;
  const H = s.h;
  if (key === "weapon_harpoon_body") {
    // Compact pneumatic spear gun: wood stock, steel barrel, rubber bands, spear shaft
    s.mat(R.darkWood, { vgrad: 0.6 }).mPoly([W * 0.04, H * 0.4, W * 0.3, H * 0.4, W * 0.34, H * 0.9, W * 0.24, H * 0.95, W * 0.2, H * 0.6, W * 0.04, H * 0.62]);
    s.mat(R.darkSteel, { vgrad: 1.0 }).mRect(W * 0.2, H * 0.32, W * 0.62, H * 0.28);
    s.mat(R.steel, { vgrad: 0.6 }).mRect(W * 0.3, H * 0.12, W * 0.68, H * 0.14);
    s.mat(R.rubber).mRect(W * 0.66, H * 0.26, W * 0.05, H * 0.36);
    s.bake();
    s.line(W * 0.22, H * 0.36, W * 0.8, H * 0.36, 0xdfe8ee, 1);
    s.rect(W * 0.9, H * 0.08, W * 0.08, H * 0.22, 0xe8eef2);
    s.rect(W * 0.34, H * 0.62, W * 0.04, H * 0.18, 0x2b323c);
  } else if (key.startsWith("weapon_harpoon_tip_")) {
    const color = key.includes("shock") ? (frame === 0 ? 0x5ee0f0 : 0xe0f6ff) : key.includes("tranq") ? 0xb07ae8 : 0xdfe6ea;
    s.mat(R.steel).mRect(W * 0.02, H * 0.38, W * 0.6, H * 0.24);
    s.mat(ramp(color, { outline: 0x1f2f44 }), { vgrad: 1.0 }).mPoly([W * 0.48, H * 0.06, W * 0.98, H * 0.5, W * 0.48, H * 0.94, W * 0.56, H * 0.5]);
    s.bake();
    s.line(W * 0.56, H * 0.36, W * 0.9, H * 0.48, 0xffffff, 1);
  } else if (key === "weapon_rifle_underwater" || key === "weapon_net_launcher") {
    const net = key === "weapon_net_launcher";
    s.mat(R.wood, { vgrad: 0.6 }).mPoly([W * 0.02, H * 0.36, W * 0.3, H * 0.36, W * 0.3, H * 0.66, W * 0.12, H * 0.9, W * 0.02, H * 0.7]);
    s.mat(R.darkSteel, { vgrad: 1.0 }).mRect(W * 0.26, H * 0.28, W * 0.52, H * 0.34);
    s.mat(net ? ramp(0x2f8f6a) : R.teal, { vgrad: 0.8 }).mRect(W * 0.32, H * 0.12, W * 0.36, H * 0.18);
    s.mat(R.steel).mRect(W * 0.74, H * 0.34, W * (net ? 0.2 : 0.24), H * (net ? 0.3 : 0.16));
    s.mat(R.darkWood).mRect(W * 0.44, H * 0.6, W * 0.07, H * 0.3);
    s.bake();
    s.rect(W * 0.94, H * 0.38, W * 0.04, H * 0.08, 0xf4c534);
    s.line(W * 0.34, H * 0.16, W * 0.64, H * 0.16, 0xd8f4f0, 1);
  } else if (key === "proj_dart") {
    s.rect(0, H * 0.25, W * 0.6, H * 0.5, 0xe8d27a);
    s.rect(W * 0.6, H * 0.25, W * 0.3, H * 0.5, 0xffffff);
    s.px(W - 1, H * 0.5, 0xfff6cc);
    s.selOut();
    return;
  } else if (key === "proj_net_expanded") {
    const glow = frame === 0 ? 0x9fe8d8 : 0xd2f6ee;
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      s.line(W * 0.1 + t * W * 0.8, H * 0.1, W * 0.1 + t * W * 0.8, H * 0.9, glow, 1, 220);
      s.line(W * 0.1, H * 0.1 + t * H * 0.8, W * 0.9, H * 0.1 + t * H * 0.8, glow, 1, 220);
    }
    for (let k = 0; k < 4; k++) s.ellipse(k % 2 === 0 ? W * 0.1 : W * 0.9, k < 2 ? H * 0.1 : H * 0.9, 3, 3, 0xf4c534);
    s.selOut(200);
    return;
  } else if (key === "pickup_o2_canister") {
    const glow = frame === 0 ? 0x3fb6e8 : 0x7fd4f6;
    s.mat(R.steel).mRect(W * 0.36, H * 0.03, W * 0.28, H * 0.12);
    s.mat(ramp(0x2a82c0), { vgrad: 1.2 }).mEllipse(W * 0.5, H * 0.56, W * 0.36, H * 0.4);
    s.mRect(W * 0.14, H * 0.3, W * 0.72, H * 0.5, 255);
    s.mat(ramp(glow, { outline: 0x123a5a }), { vgrad: 0.4 }).mRect(W * 0.14, H * 0.44, W * 0.72, H * 0.2);
    s.bake();
    s.line(W * 0.26, H * 0.32, W * 0.26, H * 0.86, 0xe8f6ff, 1);
    s.rect(W * 0.42, H * 0.48, W * 0.16, H * 0.04, 0xffffff);
    s.rect(W * 0.48, H * 0.45, W * 0.04, H * 0.1, 0xffffff);
  } else if (key === "pickup_ammo_crate") {
    s.mat(ramp(0x55752e), { vgrad: 0.9 }).mRect(W * 0.06, H * 0.2, W * 0.88, H * 0.72);
    s.mat(ramp(0x7a9a3c)).mRect(W * 0.06, H * 0.2, W * 0.88, H * 0.18);
    s.bake();
    s.rect(W * 0.14, H * 0.52, W * 0.72, H * 0.14, 0xf2c23a);
    s.rect(W * 0.42, H * 0.42, W * 0.16, H * 0.36, 0xfff0b0);
    for (let x = W * 0.12; x < W * 0.9; x += W * 0.25) s.px(x, H * 0.84, 0x2c3a18);
  } else if (key === "pickup_weapon_chest") {
    const rim = frame === 0 ? 0xe8a828 : 0xffe07a;
    s.mat(ramp(0x7a4426), { vgrad: 0.8 }).mRect(W * 0.06, H * 0.34, W * 0.88, H * 0.6);
    s.mat(ramp(0x9a5a30), { vgrad: 1.0 }).mPoly([W * 0.06, H * 0.36, W * 0.12, H * 0.14, W * 0.88, H * 0.14, W * 0.94, H * 0.36]);
    s.mat(ramp(rim, { outline: 0x4a2a0c })).mRect(W * 0.2, H * 0.14, W * 0.08, H * 0.8).mRect(W * 0.72, H * 0.14, W * 0.08, H * 0.8);
    s.mat(ramp(rim, { outline: 0x4a2a0c })).mRect(W * 0.06, H * 0.38, W * 0.88, H * 0.08);
    s.bake();
    s.rect(W * 0.42, H * 0.44, W * 0.16, H * 0.2, 0x3fb6e8);
    s.px(W * 0.45, H * 0.47, 0xffffff);
  } else if (key === "pickup_fillet_pack") {
    s.mat(ramp(0xf0857a, { outline: 0x5a2228 }), { vgrad: 1.0 }).mEllipse(W * 0.5, H * 0.52, W * 0.4, H * 0.34);
    const g = s.group;
    s.toneWhere((x, y) => (x + y * 2) % 7 === 0, 1.2, g);
    s.bake();
    s.line(W * 0.22, H * 0.4, W * 0.76, H * 0.62, 0xfde0dc, 1);
    s.line(W * 0.3, H * 0.32, W * 0.8, H * 0.5, 0xfde0dc, 1);
  } else {
    // UI icons (native resolution)
    if (key === "ui_gold_coin") {
      s.mat(ramp(0xf2c23a, { outline: 0x5a3a0a }), { vgrad: 1.2 }).mEllipse(W * 0.5, H * 0.5, W * 0.4, H * 0.42);
      s.bake();
      s.rect(W * 0.44, H * 0.3, 2, H * 0.42, 0xfff2b8);
      if (frame % 2 === 1) s.px(W * 0.3, H * 0.28, 0xffffff);
    } else if (key === "ui_star_rank") {
      const pts: number[] = [];
      for (let k = 0; k < 10; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / 5;
        const rr = k % 2 === 0 ? W * 0.48 : W * 0.2;
        pts.push(W * 0.5 + Math.cos(a) * rr, H * 0.54 + Math.sin(a) * rr);
      }
      s.mat(ramp(frame === 0 ? 0xc8a050 : frame === 1 ? 0xf2d23a : 0xffe680, { outline: 0x5a3a0a }), { vgrad: 1.0 }).mPoly(pts);
      s.bake();
    } else if (key === "ui_like_heart") {
      s.mat(ramp(frame === 0 ? 0xe8485a : 0xff7a8a, { outline: 0x4a1020 }), { vgrad: 1.0 })
        .mEllipse(W * 0.32, H * 0.38, W * 0.22, H * 0.22)
        .mEllipse(W * 0.68, H * 0.38, W * 0.22, H * 0.22)
        .mPoly([W * 0.12, H * 0.48, W * 0.88, H * 0.48, W * 0.5, H * 0.9]);
      s.bake();
      s.px(W * 0.26, H * 0.3, 0xffffff);
    } else if (key === "ui_o2_badge") {
      s.mat(ramp(0x3fb6e8), { vgrad: 1.0 }).mEllipse(W * 0.5, H * 0.5, W * 0.42, H * 0.42);
      s.bake();
      s.ellipse(W * 0.4, H * 0.5, W * 0.12, H * 0.16, 0xffffff);
      s.ellipse(W * 0.4, H * 0.5, W * 0.06, H * 0.1, 0x3fb6e8);
    } else {
      s.mat(ramp(frame === 0 ? 0x8aa0b0 : frame === 1 ? 0xe8a828 : 0xe8485a), { vgrad: 1.0 }).mRect(W * 0.15, H * 0.25, W * 0.7, H * 0.6);
      s.bake();
    }
  }
  s.selOut();
}

// ---------------------------------------------------------------------------
// Sushi bar characters, stations & food
// ---------------------------------------------------------------------------

interface FaceSpec {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly skin: Ramp;
  readonly blush?: number;
  readonly mood?: "smile" | "grin" | "calm" | "focus";
  readonly shades?: boolean;
}

/** Expressive 16-bit face: brows, glinting eyes, nose shade, cheeks, mouth. */
function face(s: PixelSurface, f: FaceSpec, facing = 1): void {
  const { cx, cy, r } = f;
  const ex1 = cx + facing * r * 0.08;
  const ex2 = cx + facing * r * 0.62;
  const ey = cy + r * 0.05;
  const brow = mixHex(f.skin[0], 0x2a1a12, 0.5);
  if (f.shades) {
    s.rect(Math.min(ex1, ex2) - r * 0.42, ey - r * 0.22, Math.abs(ex2 - ex1) + r * 0.84, r * 0.38, 0x151c26);
    s.line(Math.min(ex1, ex2) - r * 0.42, ey - r * 0.22, Math.max(ex1, ex2) + r * 0.42, ey - r * 0.22, 0x3a4a5e, 1);
    s.px(Math.min(ex1, ex2) - r * 0.2, ey - r * 0.08, 0x9fdcf2);
    s.px(Math.min(ex1, ex2) - r * 0.1, ey - r * 0.08, 0x9fdcf2);
    s.px(Math.max(ex1, ex2) - r * 0.1, ey - r * 0.08, 0x9fdcf2);
  } else {
    for (const ex of [ex1, ex2]) {
      s.rect(ex - 1, ey - 2, 2, 3, 0x1e1a24);
      s.px(ex, ey - 2, 0xffffff);
      s.line(ex - 2, ey - 4.2, ex + 1.5, ey - 4.6, brow, 1);
    }
  }
  // nose & cheek blush
  s.px(cx + facing * r * 0.36, ey + r * 0.3, f.skin[1]);
  s.px(cx + facing * r * 0.36 + facing, ey + r * 0.3, f.skin[1]);
  const blush = f.blush ?? 0xf08a8a;
  s.px(ex1 - facing * 2, ey + r * 0.32, blush, 170);
  s.px(ex2 + facing * 2, ey + r * 0.32, blush, 170);
  // mouth
  const my = cy + r * 0.62;
  const mx = cx + facing * r * 0.34;
  if (f.mood === "grin") {
    s.rect(mx - 2, my - 1, 5, 2, 0x5a1e1e);
    s.rect(mx - 1, my - 1, 3, 1, 0xffffff);
  } else if (f.mood === "focus") {
    s.line(mx - 2, my, mx + 2, my, 0x5a2a1e, 1);
  } else if (f.mood === "calm") {
    s.line(mx - 1, my, mx + 1, my, 0x7a3a2e, 1);
  } else {
    s.px(mx - 2, my - 1, 0x5a2a1e);
    s.line(mx - 1, my, mx + 1, my, 0x5a2a1e, 1);
    s.px(mx + 2, my - 1, 0x5a2a1e);
  }
}

function drawSushiAsset(s: PixelSurface, key: string, frame: number, totalFrames: number): void {
  const phase = (frame / Math.max(1, totalFrames)) * Math.PI * 2;
  const W = s.w;
  const H = s.h;
  const bob = Math.round(Math.sin(phase) * 1.4);

  if (key === "sushi_server_idle" || key === "sushi_server_walk" || key === "sushi_server_sprint") {
    // Player diver-turned-server: teal happi coat, crisp cream apron, golden hachimaki, lacquer tray
    const isWalk = key === "sushi_server_walk";
    const isSprint = key === "sushi_server_sprint";
    const cx = Math.floor(W * 0.46) + (isSprint ? 3 : 0);
    const lean = isSprint ? 5 : isWalk ? 1 : 0;
    const stride = isSprint ? Math.sin(phase) * 9 : isWalk ? Math.sin(phase) * 6 : 0;
    const bounce = isSprint ? Math.abs(Math.round(Math.cos(phase) * 3)) : isWalk ? Math.abs(bob) : frame % 2 === 0 ? 0 : 1;
    const by = bounce;

    const happi = ramp(0x248f8c);
    const happiDark = ramp(0x1a6a70);
    const apron = ramp(0xf2ead2, { outline: 0x4a3a2a });
    const pants = ramp(0x2c3448);
    const shoe = ramp(0x2f6fa8);
    const band = ramp(0xf2c23a);
    const hair = ramp(0x3a2a22);
    const skin = R.skinTan;
    const tray = ramp(0x8a3424, { outline: 0x2a0c08 });

    // headband tails
    const tw = Math.round(Math.sin(phase * 1.5) * (isSprint ? 4 : 1.5));
    s.mat(band, { vgrad: 0.3 }).mLine(cx - 10 + lean, 20 + by, cx - (isSprint ? 24 : 18), 22 + by + tw, 3.4).mLine(cx - 10 + lean, 23 + by, cx - (isSprint ? 21 : 16), 29 + by - tw, 2.8);
    // back leg, front leg
    s.mat(pants, { bias: -0.3, vgrad: 0.5 }).mLine(cx - 2 + lean * 0.3, 66 + by, cx - 4 - stride, 86, 8);
    s.mat(shoe, { bias: -0.2 }).mRect(cx - 9 - stride, 85, 12, 6);
    s.mat(pants, { vgrad: 0.5 }).mLine(cx + 4 + lean * 0.3, 66 + by, cx + 4 + stride, 86, 8.5);
    s.mat(shoe).mRect(cx - 1 + stride, 85, 13, 6);
    // torso coat
    s.mat(happi, { vgrad: 1.0 }).mPoly([cx - 13 + lean, 42 + by, cx + 13 + lean, 42 + by, cx + 15 + lean * 0.6, 70 + by, cx - 13 + lean * 0.6, 70 + by]);
    s.mat(happiDark, { vgrad: 0.4 }).mLine(cx - 13 + lean, 44 + by, cx - 15 + lean * 0.6, 62 + by, 6);
    s.mat(apron, { vgrad: 0.8 }).mPoly([cx - 8 + lean, 50 + by, cx + 10 + lean, 50 + by, cx + 12 + lean * 0.6, 76 + by, cx - 9 + lean * 0.6, 76 + by]);
    s.mat(ramp(0xb2562a)).mRect(cx - 13 + lean, 52 + by, 27, 4);
    // serving arm & lacquer tray
    const trayX = cx + 18 + lean;
    const trayY = 49 + by;
    s.mat(happi, { vgrad: 0.4 }).mLine(cx + 9 + lean, 46 + by, cx + 15 + lean, 54 + by, 6.5);
    s.mat(skin).mLine(cx + 15 + lean, 54 + by, trayX + 3, trayY + 3, 5);
    s.mat(tray, { vgrad: 0.6 }).mRect(trayX - 6, trayY, 22, 4);
    // head
    const hx = cx + 2 + lean;
    const hy = 28 + by;
    s.mat(skin, { vgrad: 0.9 }).mEllipse(hx, hy, 12.5, 12);
    s.mat(hair, { vgrad: 0.8 }).mEllipse(hx - 1, hy - 8.5, 13.5, 6.5).mPoly([hx - 13, hy - 6, hx - 10, hy + 4, hx - 6, hy - 4]);
    s.mat(band, { vgrad: 0.4 }).mRect(hx - 13, hy - 7, 26, 5);
    s.mat(skin, { vgrad: 0.4 }).mEllipse(hx - 11, hy + 2, 3, 3.5);
    s.bake();
    // band knot & sheen, apron pocket stitch, tray lacquer sheen
    s.rect(hx + 4, hy - 7, 4, 5, 0xffe07a);
    s.line(hx - 12, hy - 6, hx + 12, hy - 6, 0xffe9a0, 1);
    s.line(cx - 4 + lean, 62 + by, cx + 6 + lean, 62 + by, 0xc9b894, 1);
    s.line(trayX - 5, trayY, trayX + 14, trayY, 0xd86a4a, 1);
    s.px(trayX + 12, trayY + 1, 0xffd0a0);
    face(s, { cx: hx + 1, cy: hy + 1, r: 10, skin, mood: isSprint ? "grin" : "smile" });
    s.selOut();
    return;
  }

  if (key === "sushi_chef_work") {
    // Chef Kuro: dark skin, crisp white headband & jacket, cobalt apron, mirrored sunglasses, gleaming yanagiba
    const chop = frame === 1 ? 7 : frame === 2 ? 3 : frame === 3 ? -2 : 0;
    const cx = Math.floor(W * 0.44);
    const jacket = ramp(0xeef0ee, { outline: 0x26364a });
    const apron = ramp(0x243a6a);
    const skin = R.skinDeep;
    const hair = ramp(0x231a16);
    // torso jacket
    s.mat(jacket, { vgrad: 0.9 }).mPoly([cx - 17, 46, cx + 17, 46, cx + 19, 94, cx - 19, 94]);
    s.mat(ramp(0xd6dcdc, { outline: 0x26364a }), { vgrad: 0.3 }).mPoly([cx - 9, 46, cx + 2, 62, cx + 9, 46]);
    s.mat(apron, { vgrad: 0.7 }).mRect(cx - 17, 66, 35, 30);
    s.mat(ramp(0xe0901e)).mRect(cx - 18, 64, 37, 4);
    // off arm steadying board
    s.mat(jacket, { vgrad: 0.5 }).mLine(cx - 15, 52, cx - 10, 70, 8);
    s.mat(skin).mEllipse(cx - 9, 72, 4, 3.5);
    // head
    const hx = cx;
    const hy = 28;
    s.mat(skin, { vgrad: 0.9 }).mEllipse(hx, hy, 13.5, 13);
    s.mat(hair, { vgrad: 0.6 }).mEllipse(hx, hy - 9, 13, 6);
    s.mat(ramp(0xf4f6f4, { outline: 0x2a3a4a }), { vgrad: 0.4 }).mRect(hx - 15, hy - 10, 30, 6);
    s.mat(ramp(0xf4f6f4, { outline: 0x2a3a4a })).mPoly([hx + 13, hy - 9, hx + 22, hy - 4, hx + 20, hy - 1, hx + 13, hy - 5]);
    // goatee
    s.mat(hair).mRect(hx - 3, hy + 9, 7, 4);
    // knife arm
    const handX = cx + 22;
    const handY = 60 + chop * 0.5;
    s.mat(jacket, { vgrad: 0.5 }).mLine(cx + 15, 52, cx + 19, 60, 8);
    s.mat(skin).mLine(cx + 19, 60, handX, handY, 6);
    s.mat(ramp(0x6a3a1c)).mRect(handX - 2, handY - 3, 7, 5);
    s.bake();
    // yanagiba blade
    s.line(handX + 4, handY - 1, handX + 18, handY - 9 + chop, 0xdfe8ee, 2);
    s.line(handX + 5, handY - 2, handX + 17, handY - 10 + chop, 0xffffff, 1);
    s.line(cx - 8, 50, cx - 8, 64, 0x26364a, 1);
    s.px(cx + 6, 54, 0x26364a);
    s.px(cx + 6, 59, 0x26364a);
    face(s, { cx: hx - 3, cy: hy + 1, r: 11, skin, shades: true, mood: frame === 1 ? "grin" : "focus", blush: 0xb4584a });
    s.selOut();
    return;
  }

  if (key === "sushi_staff_hall" || key === "sushi_guest_a" || key === "sushi_guest_b") {
    const cx = Math.floor(W * 0.5);
    const isStaff = key === "sushi_staff_hall";
    const isA = key === "sushi_guest_a";
    const stride = frame % 2 === 0 ? 3 : -3;
    const b = bob;
    const skin = isA ? R.skinTan : isStaff ? R.skinLight : ramp(0xf0c49a);
    const hairR = isStaff ? ramp(0x2a1e1a) : isA ? ramp(0x5a3a22) : ramp(0xa8482e);
    const top = isStaff ? ramp(0xc8363a) : isA ? ramp(0x2a7ab8) : ramp(0xf2b02e);
    const bottom = isStaff ? ramp(0x2c3448) : isA ? ramp(0x8a7a58) : ramp(0x3a5a8a);

    // legs
    s.mat(bottom, { bias: -0.2, vgrad: 0.5 }).mLine(cx - 5, 66, cx - 6 - stride * 0.6, 86, 8);
    s.mat(bottom, { vgrad: 0.5 }).mLine(cx + 5, 66, cx + 6 + stride * 0.6, 86, 8);
    s.mat(isA ? ramp(0xe8e4dc) : ramp(0x5a3a2a)).mRect(cx - 12 - stride * 0.6, 85, 12, 6).mRect(cx + stride * 0.6, 85, 12, 6);
    // torso
    s.mat(top, { vgrad: 1.0 }).mPoly([cx - 14, 42 + b, cx + 14, 42 + b, cx + 15, 70, cx - 15, 70]);
    const torsoG = s.group;
    if (isA) {
      // aloha shirt hibiscus dots
      s.toneWhere((x, y) => ((x * 3 + y * 5) % 13) < 2, 1.6, torsoG);
    }
    s.mat(top, { vgrad: 0.4 }).mLine(cx - 13, 45 + b, cx - 16, 64, 6.5).mLine(cx + 13, 45 + b, cx + 16, 64, 6.5);
    s.mat(skin).mEllipse(cx - 16, 66, 3.5, 3.5).mEllipse(cx + 16, 66, 3.5, 3.5);
    if (isStaff) {
      s.mat(ramp(0xf2ead2, { outline: 0x4a3a2a }), { vgrad: 0.6 }).mRect(cx - 9, 50 + b, 18, 26);
      s.mat(ramp(0x1e2a3a)).mRect(cx - 15, 52 + b, 30, 3);
    } else if (!isA) {
      // crimson scarf & sundress sash
      s.mat(ramp(0xb02a44), { vgrad: 0.4 }).mRect(cx - 10, 42 + b, 20, 5);
      s.mat(ramp(0xb02a44)).mRect(cx - 15, 60, 30, 4);
    } else {
      s.mat(ramp(0xf2ecdc)).mPoly([cx - 6, 42 + b, cx, 52 + b, cx + 6, 42 + b]);
    }
    // head & hairstyles
    const hx = cx + 1;
    const hy = 27 + b;
    if (!isStaff && !isA) {
      // long auburn hair falling behind shoulders
      s.mat(hairR, { vgrad: 0.6 }).mPoly([hx - 13, hy - 8, hx + 11, hy - 8, hx + 13, hy + 10, hx + 9, hy + 20, hx - 12, hy + 21, hx - 16, hy + 8]);
    }
    s.mat(skin, { vgrad: 0.9 }).mEllipse(hx, hy, 12.5, 12);
    if (isStaff) {
      s.mat(hairR, { vgrad: 0.6 }).mEllipse(hx, hy - 9, 13, 6);
      s.mat(ramp(0xf2ead2, { outline: 0x4a3a2a }), { vgrad: 0.6 }).mEllipse(hx, hy - 9, 13.5, 6).mRect(hx - 14, hy - 9, 28, 3);
      s.mat(ramp(0xc8363a)).mRect(hx - 14, hy - 6, 28, 2);
    } else if (isA) {
      // tousled hair under a backwards ochre cap
      s.mat(hairR, { vgrad: 0.6 }).mEllipse(hx, hy - 8.5, 13, 6).mPoly([hx - 13, hy - 5, hx - 15, hy + 3, hx - 10, hy - 3]);
      s.mat(ramp(0xd6963d), { vgrad: 0.8 }).mEllipse(hx, hy - 10, 12, 6).mRect(hx - 18, hy - 8, 8, 3);
    } else {
      // bangs + top bun with jade pin
      s.mat(hairR, { vgrad: 0.6 }).mEllipse(hx, hy - 8.5, 13.5, 6.5).mEllipse(hx + 1, hy - 18, 5.5, 5);
      s.mPoly([hx + 3, hy - 9, hx + 13, hy - 5, hx + 12, hy + 3]);
    }
    s.bake();
    if (isA) {
      for (let k = 0; k < 6; k++) s.pxOn(cx - 10 + ((k * 7) % 20), 48 + b + ((k * 5) % 18), k % 2 === 0 ? 0xf6f0a0 : 0xf08aa0);
    }
    if (!isStaff && !isA) {
      s.line(hx - 4, hy - 18, hx + 6, hy - 15, 0x46b07a, 1);
      s.px(hx + 6, hy - 15, 0xbff0d0);
      s.px(hx + 12, hy + 6, 0xf2d23a);
    }
    if (isStaff) s.px(cx - 4, 62 + b, 0x8a7a5a);
    face(s, {
      cx: hx,
      cy: hy + 1,
      r: 10,
      skin,
      mood: isStaff ? "smile" : isA ? (frame % 2 === 0 ? "grin" : "smile") : frame === 2 ? "grin" : "calm",
      blush: isA ? 0xd8745e : 0xf28a96,
    });
    s.selOut();
    return;
  }

  if (key === "sushi_counter_tile") {
    // Varnished hinoki countertop + slatted cedar front with crisp pixel wood grain
    const top = ramp(0xe0ad6a, { outline: 0x4a2a12 });
    const slat = ramp(0x8a5228, { outline: 0x2a1408 });
    s.mat(top, { vgrad: 1.4 }).mRect(0, 0, W, 14);
    const tg = s.group;
    s.toneWhere((x, y) => ((x + (frame === 0 ? 0 : 9) + ((y * 5) >> 2)) % 13 === 0), -0.8, tg);
    s.mat(ramp(0x6b3a19), { vgrad: 0.2 }).mRect(0, 14, W, 6);
    for (let sx = 2; sx < W; sx += 10) {
      s.mat(slat, { vgrad: 0.5 }).mRect(sx, 21, 7, H - 27);
      const sg = s.group;
      s.toneWhere((x, y) => ((x * 3 + y + sx) % 9 === 0), -0.8, sg);
    }
    s.mat(ramp(0x3a1e0e)).mRect(0, H - 6, W, 6);
    s.bake();
    s.line(0, 1, W, 1, 0xfff0c8, 1);
    s.line(0, 20, W, 20, 0xe8a83a, 1, 170);
    return;
  }

  if (key === "sushi_wasabi_station") {
    const shift = frame === 1 ? 3 : 0;
    s.mat(ramp(0x9a6a1c), { vgrad: 0.6 }).mRect(W * 0.06, H * 0.7, W * 0.88, H * 0.22);
    const mg = s.group;
    s.toneWhere((x) => x % 6 === 0, -1.0, mg);
    s.mat(ramp(0xd6b27c), { vgrad: 1.0 }).mPoly([W * 0.18, H * 0.74, W * 0.48, H * 0.22, W * 0.76, H * 0.32, W * 0.5, H * 0.8]);
    s.mat(ramp(0xc8d2da), { vgrad: 0.6 }).mPoly([W * 0.3, H * 0.66, W * 0.5, H * 0.34, W * 0.66, H * 0.42, W * 0.48, H * 0.72]);
    const tg = s.group;
    s.toneWhere((x, y) => (x + y) % 3 === 0, -0.9, tg);
    s.mat(ramp(0x5ab84a), { vgrad: 1.0 }).mEllipse(W * 0.42, H * 0.66, W * 0.16, H * 0.12);
    const wg = s.group;
    s.toneWhere((x, y) => ((x * 3 + y * 7) % 5) === 0, 1.0, wg);
    s.mat(ramp(0x3f8a3a), { vgrad: 0.8 }).mLine(W * 0.6 + shift, H * 0.52 - shift, W * 0.86 + shift, H * 0.24 - shift, 9);
    const rg = s.group;
    s.toneWhere((x, y) => ((x + y * 2) % 5) === 0, -0.9, rg);
    s.mat(ramp(0x2a6a2a)).mPoly([W * 0.84 + shift, H * 0.22 - shift, W * 0.96 + shift, H * 0.06 - shift, W * 0.92 + shift, H * 0.26 - shift]);
    s.bake();
    s.px(W * 0.38, H * 0.6, 0xdcfce0);
    s.px(W * 0.39, H * 0.6, 0xdcfce0);
    s.selOut();
    return;
  }

  if (key === "sushi_tea_dispenser") {
    const glow = frame === 0 ? 0x4ee0a0 : 0xffe066;
    s.mat(R.darkWood, { vgrad: 0.6 }).mRect(W * 0.12, H * 0.8, W * 0.76, H * 0.14);
    s.mat(ramp(0xe8e2d8, { outline: 0x3a3a3a }), { vgrad: 0.8 }).mRect(W * 0.6, H * 0.7, W * 0.24, H * 0.1);
    s.mat(ramp(0x2f3a44), { vgrad: 1.1 }).mEllipse(W * 0.44, H * 0.54, W * 0.3, H * 0.27);
    const ug = s.group;
    s.toneWhere((x, y) => ((x * 5 + y * 3) % 11) === 0, 1.0, ug);
    s.mat(ramp(0x1f7a5a), { vgrad: 0.5 }).mRect(W * 0.16, H * 0.46, W * 0.56, H * 0.12);
    s.mat(ramp(0xb8741e), { vgrad: 0.8 }).mEllipse(W * 0.44, H * 0.28, W * 0.24, H * 0.07);
    s.mat(ramp(0xf2c23a), { vgrad: 0.8 }).mEllipse(W * 0.44, H * 0.2, W * 0.08, H * 0.06);
    s.mat(ramp(0xd88a2a), { vgrad: 0.4 }).mLine(W * 0.7, H * 0.5, W * 0.82, H * 0.58, 5);
    s.mat(R.darkSteel).mTube([W * 0.16, H * 0.36, W * 0.07, H * 0.52, W * 0.16, H * 0.68], 2, 2);
    s.bake();
    s.ellipse(W * 0.44, H * 0.52, W * 0.06, W * 0.06, glow);
    s.px(W * 0.43, H * 0.5, 0xffffff);
    s.line(W * 0.18, H * 0.46, W * 0.72, H * 0.46, 0xf2c23a, 1);
    if (frame === 1) s.line(W * 0.82, H * 0.6, W * 0.78, H * 0.7, 0x7ee07a, 2);
    s.selOut();
    return;
  }

  if (key === "sushi_beer_tap") {
    s.mat(R.darkWood, { vgrad: 0.6 }).mRect(W * 0.18, H * 0.78, W * 0.62, H * 0.16);
    s.mat(ramp(0xd8962a), { vgrad: 1.0 }).mRect(W * 0.36, H * 0.3, W * 0.24, H * 0.5);
    s.mat(ramp(0xb8741e), { vgrad: 0.6 }).mRect(W * 0.3, H * 0.24, W * 0.38, H * 0.1);
    s.mat(R.darkSteel).mLine(W * 0.5, H * 0.24, W * 0.58, H * 0.08, 4);
    s.mat(ramp(0xf2d23a)).mEllipse(W * 0.59, H * 0.07, W * 0.06, W * 0.06);
    s.mat(R.steel).mRect(W * 0.64, H * 0.36, W * 0.08, H * 0.12);
    s.bake();
    s.line(W * 0.4, H * 0.32, W * 0.4, H * 0.76, 0xffe9a0, 1);
    s.selOut();
    return;
  }

  if (key === "sushi_plate_nigiri") {
    // Geta board with two glossy nigiri: salmon / tamago / aji / maguro by frame
    const toppings = [0xf2875a, 0xf2cc3a, 0x9ab6c8, 0xc8303e];
    const top = toppings[frame % toppings.length]!;
    s.mat(ramp(0x6a4428, { outline: 0x22120a }), { vgrad: 0.8 }).mRect(W * 0.06, H * 0.62, W * 0.88, H * 0.18);
    s.mat(ramp(0x3a2414)).mRect(W * 0.16, H * 0.8, W * 0.1, H * 0.12).mRect(W * 0.74, H * 0.8, W * 0.1, H * 0.12);
    for (const nx of [W * 0.3, W * 0.68]) {
      s.mat(R.rice, { vgrad: 0.6 }).mEllipse(nx, H * 0.54, W * 0.15, H * 0.14);
      const rg = s.group;
      s.toneWhere((x, y) => ((x * 3 + y * 5) % 7) === 0, -0.9, rg);
      s.mat(ramp(top, { outline: frame === 1 ? 0x5a3a0a : 0x4a1418 }), { vgrad: 1.2 }).mEllipse(nx, H * 0.38, W * 0.18, H * 0.13);
      s.mRect(nx - W * 0.18, H * 0.38, W * 0.36, H * 0.06);
      if (frame === 1) s.mat(R.nori).mRect(nx - 2, H * 0.26, 4, H * 0.34);
    }
    s.bake();
    for (const nx of [W * 0.3, W * 0.68]) {
      if (frame === 0) {
        for (let k = -2; k <= 2; k++) s.line(nx + k * 3, H * 0.28, nx + k * 3 + 2, H * 0.46, 0xfde0c8, 1);
      } else if (frame === 3) {
        s.line(nx - W * 0.12, H * 0.34, nx + W * 0.08, H * 0.3, 0xe86a6e, 1);
      } else if (frame === 2) {
        s.line(nx - W * 0.14, H * 0.36, nx + W * 0.14, H * 0.36, 0xe6eef2, 1);
        s.line(nx - W * 0.1, H * 0.32, nx + W * 0.1, H * 0.32, 0x4a6a80, 1);
      }
      s.px(nx - W * 0.08, H * 0.3, 0xffffff);
    }
    s.line(W * 0.08, H * 0.62, W * 0.92, H * 0.62, 0xc89060, 1);
    s.selOut();
    return;
  }

  if (key === "sushi_plate_special") {
    const accents = [0xf2875a, 0xe8a82e, 0x7fb4d8, 0xc8303e];
    const acc = accents[frame % accents.length]!;
    s.mat(ramp(0x24202a, { outline: 0x0e0a12 }), { vgrad: 0.6 }).mPoly([W * 0.02, H * 0.56, W * 0.98, H * 0.56, W * 0.86, H * 0.86, W * 0.14, H * 0.86]);
    s.mat(ramp(0x3f9a4a), { vgrad: 0.8 }).mEllipse(W * 0.36, H * 0.46, W * 0.2, H * 0.16);
    s.mat(ramp(0xf4f2ec, { outline: 0x4a4a4a })).mEllipse(W * 0.72, H * 0.5, W * 0.12, H * 0.08);
    for (let k = 0; k < 4; k++) {
      s.mat(ramp(acc, { outline: 0x3a1418 }), { vgrad: 1.1 }).mEllipse(W * (0.3 + k * 0.1), H * (0.42 - Math.sin(k * 0.9) * 0.04), W * 0.09, H * 0.14);
    }
    s.mat(ramp(0x6ad05a)).mEllipse(W * 0.86, H * 0.46, W * 0.05, H * 0.08);
    s.bake();
    for (let k = 0; k < 4; k++) s.px(W * (0.27 + k * 0.1), H * 0.34, 0xffffff);
    s.line(W * 0.06, H * 0.57, W * 0.94, H * 0.57, 0xe2b44a, 1);
    s.selOut();
    return;
  }

  if (key === "sushi_cup_tea") {
    s.mat(ramp(0xb8b0a4, { outline: 0x3a3430 }), { vgrad: 1.0 }).mRect(W * 0.18, H * 0.3, W * 0.64, H * 0.58);
    s.mEllipse(W * 0.5, H * 0.86, W * 0.32, H * 0.08);
    const cg = s.group;
    s.toneWhere((_x, y) => y > H * 0.52 && y < H * 0.6, -1.0, cg);
    s.mat(ramp(0x5ab84a), { vgrad: 0.4 }).mEllipse(W * 0.5, H * 0.3, W * 0.3, H * 0.08);
    s.bake();
    s.px(W * 0.36, H * 0.29, 0xdcfce0);
    s.line(W * 0.28, H * 0.4, W * 0.28, H * 0.8, 0xece6dc, 1);
    s.selOut();
    return;
  }

  if (key === "sushi_mug_beer") {
    s.mat(ramp(0xe8a82e, { outline: 0x4a2a0a }), { vgrad: 1.0 }).mRect(W * 0.18, H * 0.28, W * 0.5, H * 0.62);
    s.mat(R.steel).mTube([W * 0.68, H * 0.42, W * 0.86, H * 0.5, W * 0.68, H * 0.72], 1.6, 1.6);
    s.mat(ramp(0xfaf4e4, { outline: 0x5a4a3a }), { vgrad: 0.6 }).mEllipse(W * 0.43, H * 0.26, W * 0.3, H * 0.12);
    s.bake();
    s.line(W * 0.26, H * 0.36, W * 0.26, H * 0.84, 0xfff0b0, 1);
    s.px(W * 0.5, H * 0.6, 0xfff6d0);
    s.selOut();
    return;
  }

  // sushi_trash_plate
  s.mat(ramp(0x8a8278), { vgrad: 0.8 }).mEllipse(W * 0.5, H * 0.66, W * 0.42, H * 0.22);
  s.mat(ramp(0xb8b0a4), { vgrad: 0.6 }).mEllipse(W * 0.48, H * 0.5, W * 0.34, H * 0.18);
  s.bake();
  s.line(W * 0.2, H * 0.4, W * 0.82, H * 0.54, 0xb8741e, 1);
  s.line(W * 0.24, H * 0.52, W * 0.84, H * 0.38, 0x8a5a22, 1);
  s.px(W * 0.5, H * 0.46, 0xf3efe4);
  s.px(W * 0.56, H * 0.48, 0xf3efe4);
  s.selOut();
}

// ---------------------------------------------------------------------------
// Per-key internal raster resolution (2-3x manifest footprint for key sprites)
// ---------------------------------------------------------------------------

const RENDER_SIZE_OVERRIDE: Readonly<Record<string, readonly [number, number]>> = {
  fish_lantern_angler: [132, 102],
  fish_glass_jelly: [84, 108],
  fish_ember_eel: [160, 55],
  prop_kelp_frond: [24, 64],
  boat_deck_hull: [320, 120],
};

function renderScale(entry: SpriteManifestEntry): number {
  if (entry.category === "ui") return 1;
  if (entry.key.startsWith("tile_")) return 1;
  return 2;
}

export function getRenderSize(entry: SpriteManifestEntry): readonly [number, number] {
  const o = RENDER_SIZE_OVERRIDE[entry.key];
  if (o) return o;
  const k = renderScale(entry);
  return [entry.width * k, entry.height * k];
}

function rasterizeEntryFrame(entry: SpriteManifestEntry, frame: number): PixelSurface {
  const [w, h] = getRenderSize(entry);
  const s = new PixelSurface(w, h);
  if (entry.category === "diver") {
    drawDiver(s, entry.key, frame, entry.frames);
  } else if (entry.category === "creature") {
    drawFish(s, entry.key, frame, entry.frames);
  } else if (entry.category === "environment" || entry.category === "boat") {
    drawEnvironmentOrProp(s, entry.key, frame);
  } else if (
    entry.category === "sushi_character" ||
    entry.category === "sushi_station" ||
    entry.category === "sushi_food"
  ) {
    drawSushiAsset(s, entry.key, frame, entry.frames);
  } else {
    drawWeaponOrPickup(s, entry.key, frame);
  }
  return s;
}

export function buildProceduralAtlas(): SpriteAtlasData {
  // 1. Shelf-pack every frame (tallest first) to determine atlas height
  interface Slot {
    readonly entry: SpriteManifestEntry;
    readonly frame: number;
    readonly w: number;
    readonly h: number;
    x: number;
    y: number;
  }
  const slots: Slot[] = [];
  for (const entry of ASSET_MANIFEST) {
    const [w, h] = getRenderSize(entry);
    for (let f = 0; f < entry.frames; f++) slots.push({ entry, frame: f, w, h, x: 0, y: 0 });
  }
  const order = slots.slice().sort((a, b) => b.h - a.h || b.w - a.w);
  let cursorX = PADDING;
  let cursorY = PADDING;
  let rowHeight = 0;
  for (const slot of order) {
    if (cursorX + slot.w + PADDING > ATLAS_WIDTH) {
      cursorX = PADDING;
      cursorY += rowHeight + PADDING;
      rowHeight = 0;
    }
    slot.x = cursorX;
    slot.y = cursorY;
    cursorX += slot.w + PADDING;
    if (slot.h > rowHeight) rowHeight = slot.h;
  }
  const usedH = cursorY + rowHeight + PADDING;
  let atlasH = 256;
  while (atlasH < usedH) atlasH *= 2;
  if (atlasH > 4096) throw new Error(`Procedural sprite atlas overflow (${usedH}px tall)`);

  // 2. Rasterize & blit
  const pixels = new Uint8ClampedArray(ATLAS_WIDTH * atlasH * 4);
  const frames = new Map<string, AtlasFrameRect[]>();
  for (const slot of slots) {
    const surf = rasterizeEntryFrame(slot.entry, slot.frame);
    for (let y = 0; y < slot.h; y++) {
      const srcStart = y * slot.w * 4;
      const dstStart = ((slot.y + y) * ATLAS_WIDTH + slot.x) * 4;
      pixels.set(surf.data.subarray(srcStart, srcStart + slot.w * 4), dstStart);
    }
    let rects = frames.get(slot.entry.key);
    if (!rects) {
      rects = [];
      frames.set(slot.entry.key, rects);
    }
    rects.push({
      x: slot.x,
      y: slot.y,
      w: slot.w,
      h: slot.h,
      u0: slot.x / ATLAS_WIDTH,
      v0: slot.y / atlasH,
      u1: (slot.x + slot.w) / ATLAS_WIDTH,
      v1: (slot.y + slot.h) / atlasH,
    });
  }

  return { width: ATLAS_WIDTH, height: atlasH, pixels, frames };
}
