/**
 * Built-In Original Krunked Pixel Art Pack.
 *
 * Pure deterministic RGBA8 rasterizer packing every entry in ASSET_MANIFEST
 * (all 60 sprite keys and every animation frame) into one crisp texture atlas
 * sampled with NEAREST filtering. Zero DOM imports, zero embedded binaries.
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

const ATLAS_SIZE = 1024;
const PADDING = 2;

class PixelSurface {
  readonly w: number;
  readonly h: number;
  readonly data: Uint8ClampedArray;

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.data = new Uint8ClampedArray(w * h * 4);
  }

  px(x: number, y: number, rgb: number, alpha = 255): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= this.w || iy < 0 || iy >= this.h) return;
    const i = (iy * this.w + ix) * 4;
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
    const x0 = Math.round(x);
    const y0 = Math.round(y);
    const x1 = Math.round(x + w);
    const y1 = Math.round(y + h);
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        this.px(px, py, rgb, alpha);
      }
    }
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, rgb: number, alpha = 255): void {
    const x0 = Math.floor(cx - rx);
    const x1 = Math.ceil(cx + rx);
    const y0 = Math.floor(cy - ry);
    const y1 = Math.ceil(cy + ry);
    const invRx = rx > 0 ? 1 / rx : 0;
    const invRy = ry > 0 ? 1 / ry : 0;
    for (let py = y0; py <= y1; py++) {
      const ny = (py - cy) * invRy;
      for (let px = x0; px <= x1; px++) {
        const nx = (px - cx) * invRx;
        if (nx * nx + ny * ny <= 1.0) {
          this.px(px, py, rgb, alpha);
        }
      }
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, rgb: number, thickness = 1, alpha = 255): void {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 1.4));
    const r = Math.max(0, (thickness - 1) * 0.5);
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = x0 + (x1 - x0) * t;
      const y = y0 + (y1 - y0) * t;
      if (r <= 0.1) {
        this.px(x, y, rgb, alpha);
      } else {
        this.ellipse(x, y, r, r, rgb, alpha);
      }
    }
  }

  tri(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    rgb: number,
    alpha = 255,
  ): void {
    const minX = Math.floor(Math.min(x0, x1, x2));
    const maxX = Math.ceil(Math.max(x0, x1, x2));
    const minY = Math.floor(Math.min(y0, y1, y2));
    const maxY = Math.ceil(Math.max(y0, y1, y2));
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (Math.abs(area) < 0.001) return;
    const sign = area > 0 ? 1 : -1;
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) * sign;
        const w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) * sign;
        const w2 = ((x0 - px) * (y1 - py) - (x1 - px) * (y0 - py)) * sign;
        if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
          this.px(px, py, rgb, alpha);
        }
      }
    }
  }

  /** Apply a crisp 1px dark silhouette rim for vibrant retro readability. */
  outline(rgb = 0x07131f, alpha = 245): void {
    const src = new Uint8ClampedArray(this.data);
    const isOpaque = (x: number, y: number): boolean => {
      if (x < 0 || x >= this.w || y < 0 || y >= this.h) return false;
      return (src[(y * this.w + x) * 4 + 3] ?? 0) > 120;
    };
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const i = (y * this.w + x) * 4;
        if ((src[i + 3] ?? 0) > 60) continue;
        if (isOpaque(x - 1, y) || isOpaque(x + 1, y) || isOpaque(x, y - 1) || isOpaque(x, y + 1)) {
          this.px(x, y, rgb, alpha);
        }
      }
    }
  }
}

function drawDiver(s: PixelSurface, key: string, frame: number, totalFrames: number): void {
  const phase = (frame / Math.max(1, totalFrames)) * Math.PI * 2;
  const kick = key === "diver_dash" ? Math.sin(phase) * 5.2 : key === "diver_swim" ? Math.sin(phase) * 3.8 : Math.sin(phase) * 1.4;
  const bob = key === "diver_idle" ? Math.round(Math.sin(phase)) : 0;
  const ox = key === "diver_slash" ? 4 : 2;
  const cy = Math.floor(s.h * 0.52) + bob;

  // Back flipper & leg
  s.line(ox + 15, cy + 2, ox + 8, cy + 4 - kick, 0x16293d, 4);
  s.tri(ox + 9, cy + 4 - kick, ox + 1, cy + 1 - kick, ox + 2, cy + 7 - kick, 0xf59e0b);
  s.line(ox + 2, cy + 2 - kick, ox + 8, cy + 4 - kick, 0xfde68a, 1);

  // Bright golden twin oxygen cylinder + hose valve
  s.ellipse(ox + 22, cy - 8, 9, 4.2, 0xf59e0b);
  s.ellipse(ox + 22, cy - 9.2, 7.5, 1.8, 0xfde68a);
  s.rect(ox + 16, cy - 11, 2, 6, 0x334155);
  s.rect(ox + 26, cy - 11, 2, 6, 0x334155);
  s.rect(ox + 30, cy - 9, 3, 2, 0x94a3b8);
  s.line(ox + 31, cy - 8, ox + 35, cy - 4, 0x1e293b, 1.5);

  // Front flipper & leg
  s.line(ox + 16, cy + 3, ox + 9, cy + 5 + kick, 0x1e3a5f, 4);
  s.tri(ox + 10, cy + 5 + kick, ox + 1, cy + 2 + kick, ox + 2, cy + 9 + kick, 0xfbbf24);

  // Broad wetsuit torso with coral harness belt
  const suitMain = key === "diver_hit" ? 0xef4444 : 0x1e3a5f;
  const suitLight = key === "diver_hit" ? 0xfca5a5 : 0x2d5a88;
  s.ellipse(ox + 24, cy + 1, 10.5, 6.8, suitMain);
  s.ellipse(ox + 24, cy - 1.2, 8.5, 3.6, suitLight);
  s.rect(ox + 20, cy - 5, 3, 12, 0xf97316);
  s.rect(ox + 16, cy - 3, 2, 8, 0x0f172a);
  s.rect(ox + 16, cy, 2, 3, 0xfacc15);

  // Hooded head & glowing diving mask
  s.ellipse(ox + 35, cy - 2, 6.4, 6.2, 0x0f253d);
  s.ellipse(ox + 37, cy - 1, 4.4, 4.3, 0xf1c27d);
  s.rect(ox + 34, cy - 5, 7, 4.5, 0x38bdf8);
  s.rect(ox + 35, cy - 4, 5, 2, 0xe0f2fe);
  s.px(ox + 39, cy - 3, 0xffffff);
  s.rect(ox + 33, cy - 5, 1, 4, 0xfacc15);
  s.ellipse(ox + 37, cy + 2.5, 3.6, 2.1, 0x3b2618); // beard/regulator
  s.rect(ox + 39, cy + 1, 3, 2, 0xfbbf24);

  // Arms (+ aim forward pose or bright sweeping melee slash crescent)
  const armEndX = key === "diver_aim" ? ox + 43 : key === "diver_dash" ? ox + 45 : ox + 39;
  const armEndY = key === "diver_aim" ? cy + 2 : cy + 4 + Math.cos(phase);
  s.line(ox + 27, cy + 2, armEndX, armEndY, suitLight, 3.5);
  s.ellipse(armEndX, armEndY, 2.2, 2.0, 0xf97316);

  if (key === "diver_slash") {
    const arcAlpha = Math.max(90, 240 - frame * 40);
    const startA = -1.25 + frame * 0.28;
    for (let step = 0; step <= 18; step++) {
      const a = startA + (step / 18) * 1.9;
      const rx = ox + 36 + Math.cos(a) * 14;
      const ry = cy + Math.sin(a) * 14;
      s.ellipse(rx, ry, 2.0, 2.0, 0xe0f2fe, arcAlpha);
      s.px(rx + Math.cos(a) * 1.6, ry + Math.sin(a) * 1.6, 0xffffff, arcAlpha);
    }
  }

  s.outline(0x06121e);
}

function drawFish(s: PixelSurface, key: string, frame: number, totalFrames: number): void {
  const phase = (frame / Math.max(1, totalFrames)) * Math.PI * 2;
  const wag = Math.sin(phase) * (s.h * 0.13);
  const cx = s.w * 0.56;
  const cy = s.h * 0.52;

  if (key === "fish_sunburst_tang") {
    s.tri(7, cy, 1, cy - 6 + wag, 1, cy + 6 + wag, 0xfacc15);
    s.ellipse(cx, cy, 7.6, 6.8, 0xfde047);
    s.ellipse(cx - 0.5, cy - 2.6, 6.2, 2.8, 0x2563eb);
    s.ellipse(cx + 1, cy + 3.2, 5.2, 2.0, 0xf59e0b);
    s.line(12, cy - 7, 17, cy - 4, 0xfef08a, 1.5);
    s.px(cx + 4.4, cy - 1.5, 0x06121e);
    s.px(cx + 4.8, cy - 2.2, 0xffffff);
  } else if (key === "fish_coral_clown") {
    s.tri(6, cy, 1, cy - 4.5 + wag, 1, cy + 4.5 + wag, 0xf97316);
    s.ellipse(cx, cy, 6.2, 5.2, 0xf97316);
    s.ellipse(cx, cy - 2.2, 5.0, 2.0, 0xfb923c);
    s.rect(8, cy - 4, 2, 9, 0xffffff);
    s.rect(13, cy - 5, 2, 10, 0xffffff);
    s.px(cx + 3.5, cy - 1, 0x06121e);
    s.px(cx + 3.8, cy - 1.8, 0xffffff);
  } else if (key === "fish_cobalt_sardine") {
    s.tri(4, cy, 1, cy - 3 + wag * 0.7, 1, cy + 3 + wag * 0.7, 0x38bdf8);
    s.ellipse(cx, cy, 5.4, 2.8, 0x0ea5e9);
    s.ellipse(cx, cy + 1.2, 4.6, 1.4, 0xe0f2fe);
    s.px(cx + 3.4, cy - 0.6, 0x06121e);
    s.px(cx + 3.7, cy - 1.0, 0xffffff);
  } else if (key === "fish_amber_snapper") {
    s.tri(10, cy, 2, cy - 7.5 + wag, 3, cy + 7.5 + wag, 0xea580c);
    s.tri(11, cy - 6, 19, cy - 10, 24, cy - 5, 0xfb923c);
    s.ellipse(cx, cy, 10.5, 7.2, 0xf97316);
    s.ellipse(cx + 1, cy - 2.6, 8.6, 3.0, 0xfdba74);
    s.ellipse(cx, cy + 3.2, 8.2, 2.4, 0xfef3c7);
    s.line(13, cy, 24, cy - 1, 0xfef08a, 1);
    s.ellipse(cx + 6.4, cy - 1.8, 1.6, 1.6, 0x06121e);
    s.px(cx + 6.9, cy - 2.3, 0xffffff);
  } else if (key === "fish_glass_jelly") {
    const pulse = Math.sin(phase) * 1.8;
    for (let t = 0; t < 4; t++) {
      const tx = 8 + t * 4;
      for (let seg = 0; seg < 15; seg++) {
        const wave = Math.sin(phase + seg * 0.42 + t) * 2.1;
        s.px(tx + wave, 16 + seg, t % 2 === 0 ? 0x67e8f9 : 0xc4b5fd, 195);
      }
    }
    s.ellipse(14, 12, 9.5 + pulse * 0.6, 7.6 - pulse * 0.3, 0x38bdf8, 190);
    s.ellipse(14, 10, 7.2, 4.4, 0xbae6fd, 225);
    s.ellipse(14, 13, 5.2, 2.4, 0xe879f9, 175);
    s.rect(7, 15, 14, 2, 0xe0f2fe, 210);
    return;
  } else if (key === "fish_frost_cod") {
    s.tri(12, cy, 2, cy - 8 + wag, 2, cy + 8 + wag, 0x475569);
    s.ellipse(cx, cy, 13.5, 8.0, 0x64748b);
    s.ellipse(cx + 1, cy - 2.6, 11.2, 3.6, 0x94a3b8);
    s.ellipse(cx, cy + 3.5, 10.5, 2.8, 0xe2e8f0);
    for (let d = 0; d < 5; d++) s.rect(14 + d * 4, cy - 4 + (d % 2) * 2, 2, 2, 0x334155);
    s.ellipse(cx + 8.5, cy - 2, 1.8, 1.8, 0x06121e);
    s.px(cx + 9.1, cy - 2.6, 0xffffff);
  } else if (key === "fish_reef_lionfish") {
    for (let sp = 0; sp < 7; sp++) {
      const a = -2.4 + sp * 0.34;
      s.line(cx, cy, cx + Math.cos(a) * 14, cy + Math.sin(a) * 12 + wag * 0.3, sp % 2 === 0 ? 0xf43f5e : 0xfff1f2, 1.5);
    }
    for (let sp = 0; sp < 4; sp++) {
      const a = 1.1 + sp * 0.38;
      s.line(cx, cy + 2, cx + Math.cos(a) * 11, cy + Math.sin(a) * 11 - wag * 0.3, 0xfb7185, 1.5);
    }
    s.tri(10, cy, 2, cy - 7 + wag, 2, cy + 7 + wag, 0xfecdd3);
    s.ellipse(cx, cy, 9.5, 6.8, 0xbe123c);
    for (let bx = 12; bx <= 26; bx += 4) s.rect(bx, cy - 6, 2, 12, 0xfff1f2);
    s.ellipse(cx + 6, cy - 2, 1.7, 1.7, 0xfef08a);
    s.px(cx + 6.3, cy - 2, 0x06121e);
  } else if (key === "fish_kelp_tuna") {
    s.tri(16, cy, 3, cy - 13 + wag, 9, cy, 0x1e3a8a);
    s.tri(16, cy, 3, cy + 13 + wag, 9, cy, 0x1e3a8a);
    s.tri(28, cy - 11, 36, cy - 16, 40, cy - 10, 0x1d4ed8);
    s.ellipse(cx + 2, cy, 22.5, 11.4, 0x1e40af);
    s.ellipse(cx + 3, cy + 1.5, 20.5, 8.2, 0x60a5fa);
    s.ellipse(cx + 2, cy + 5.2, 18.0, 4.6, 0xf1f5f9);
    for (let f = 0; f < 5; f++) {
      s.rect(16 + f * 3, cy - 7 - (f > 2 ? 1 : 0), 2, 2, 0xfacc15);
      s.rect(16 + f * 3, cy + 6, 2, 2, 0xfacc15);
    }
    s.ellipse(cx + 16.5, cy - 2.5, 2.3, 2.3, 0x06121e);
    s.px(cx + 17.3, cy - 3.3, 0xffffff);
  } else if (key === "fish_razor_barracuda") {
    s.tri(12, cy, 2, cy - 7 + wag * 0.8, 6, cy, 0x334155);
    s.tri(12, cy, 2, cy + 7 + wag * 0.8, 6, cy, 0x334155);
    s.ellipse(cx, cy, 21, 5.2, 0x475569);
    s.ellipse(cx, cy + 1.2, 19.5, 3.4, 0xcbd5e1);
    s.ellipse(cx, cy + 2.8, 17.5, 1.8, 0xf8fafc);
    s.tri(cx + 18, cy - 3, cx + 24, cy + 1, cx + 17, cy + 3, 0x94a3b8);
    for (let st = 0; st < 7; st++) s.line(16 + st * 4.5, cy - 4, 14 + st * 4.5, cy, 0x1e293b, 1.3);
    s.px(cx + 16, cy - 1.5, 0xfef08a);
    s.px(cx + 16.8, cy - 1.5, 0x06121e);
  } else if (key === "fish_ember_eel") {
    for (let x = 5; x < 54; x++) {
      const wave = Math.sin(phase + x * 0.17) * 4.2;
      const thick = x < 14 ? 2.2 + (x - 5) * 0.25 : x > 46 ? 4.4 : 4.1;
      s.ellipse(x, cy + wave - 2.2, 1.6, thick * 0.7, 0xf97316);
      s.ellipse(x, cy + wave, 1.8, thick, 0x9a3412);
      s.px(x, cy + wave + thick * 0.4, 0xfdba74);
    }
    const hy = cy + Math.sin(phase + 54 * 0.17) * 4.2;
    s.ellipse(54, hy, 5.5, 4.6, 0xc2410c);
    s.rect(55, hy + 1, 5, 1.6, 0x450a0a);
    s.px(56, hy - 1.6, 0xa3e635);
    s.px(57, hy - 1.6, 0x06121e);
  } else if (key === "fish_crimson_shark") {
    // Apex Predator: Crimson Saw Shark with toothed rostrum & jagged silhouette
    const tailWag = Math.sin(phase) * 6.5;
    // Asymmetrical heterocercal tail fin
    s.tri(24, cy, 3, cy - 18 + tailWag, 14, cy + 2, 0x7f1d1d);
    s.tri(24, cy + 2, 7, cy + 13 + tailWag, 15, cy + 2, 0x450a0a);
    // Towering curved dorsal fin + secondary dorsal
    s.tri(39, cy - 9, 46, cy - 21, 55, cy - 8, 0x991b1b);
    s.line(40, cy - 9, 46, cy - 20, 0xf87171, 1.5);
    s.tri(26, cy - 6, 29, cy - 12, 33, cy - 6, 0x7f1d1d);
    // Long muscular predator body
    s.ellipse(49, cy + 1, 26, 11.8, 0x991b1b);
    s.ellipse(51, cy - 3.6, 23, 5.2, 0xdc2626);
    s.ellipse(50, cy + 6.4, 21.5, 4.8, 0xf1f5f9);
    // Swept crimson stripes
    for (let st = 0; st < 5; st++) {
      s.line(34 + st * 7, cy - 9, 30 + st * 7, cy + 2, 0x450a0a, 2.2);
    }
    // Pectoral fin
    s.tri(47, cy + 6, 40, cy + 19, 57, cy + 9, 0x7f1d1d);
    // Gill slits
    for (let g = 0; g < 3; g++) {
      s.line(58 + g * 2.5, cy - 1, 57 + g * 2.5, cy + 6, 0x2a0808, 1.3);
    }
    // Elongated toothed saw rostrum!
    s.tri(71, cy - 4, 94, cy - 1, 71, cy + 3, 0xb91c1c);
    s.line(72, cy - 2, 93, cy - 1, 0xfca5a5, 1.5);
    for (let t = 75; t <= 91; t += 4) {
      s.rect(t, cy - 6, 2, 3, 0xfef3c7);
      s.rect(t + 1, cy + 2, 2, 3, 0xfef3c7);
    }
    // Fierce jaw & amber-red glowing predator eye
    s.tri(66, cy + 5, 75, cy + 5, 69, cy + 10, 0x3b0712);
    s.px(68, cy + 6, 0xffffff);
    s.px(71, cy + 6, 0xffffff);
    s.ellipse(68, cy - 3.2, 2.8, 2.1, 0xfef08a);
    s.rect(68, cy - 4, 1.6, 2.8, 0x991b1b);
  } else {
    // Generic fallback creature (unused in Shallows)
    s.ellipse(cx, cy, s.w * 0.34, s.h * 0.34, 0x2dd4bf);
    s.px(cx + 4, cy - 2, 0x06121e);
  }

  s.outline(0x06121e);
}

function drawEnvironmentOrProp(s: PixelSurface, key: string, frame: number): void {
  if (key.startsWith("tile_")) {
    const base =
      key === "tile_reef_rock"
        ? 0x264653
        : key === "tile_kelp_rock"
          ? 0x1d3b42
          : key === "tile_glacial_ice"
            ? 0x3b6e8c
            : 0x1e293b;
    const mid = key === "tile_reef_rock" ? 0x2f5d6b : 0x334155;
    const hi = key === "tile_reef_rock" ? 0x64a6a1 : 0x64748b;
    const deep = 0x10232e;
    s.rect(0, 0, s.w, s.h, base);
    // Textured strata crevices unique per variant frame
    const shift = (frame * 7) % 16;
    s.rect(0, 0, s.w, 5, mid);
    s.rect(0, 0, s.w, 2, hi);
    for (let row = 0; row < 4; row++) {
      const y = 7 + row * 7;
      s.line(0, y, s.w, y + ((row + frame) % 2), deep, 1);
      const vx = (row * 11 + shift) % s.w;
      s.line(vx, y, vx, y + 7, deep, 1);
      s.rect((vx + 2) % (s.w - 4), y + 2, 4, 2, mid);
    }
    // Small coral tuft accent on frame 0 and 2
    if (key === "tile_reef_rock" && frame % 2 === 0) {
      const coral = frame === 0 ? 0xf472b6 : 0xfbbf24;
      s.ellipse(10 + frame * 4, 2, 4, 2.2, coral);
      s.px(9 + frame * 4, 1, 0xfff1f2);
    }
    return;
  }

  if (key === "prop_kelp_frond") {
    const phase = (frame / 4) * Math.PI * 2;
    for (let y = s.h - 1; y >= 4; y--) {
      const t = 1 - y / s.h;
      const sx = 12 + Math.sin(phase + t * 3.8) * (3.8 * t + 1.0);
      s.rect(sx - 1, y, 2, 1, 0x15803d);
      if (y % 9 === 0 && y < s.h - 6) {
        const side = (y / 9) % 2 === 0 ? 1 : -1;
        s.ellipse(sx + side * 4.5, y - 1, 4.4, 2.1, 0x22c55e);
        s.line(sx + side * 1, y - 1, sx + side * 6.5, y - 2, 0x86efac, 1);
      }
    }
    s.outline(0x052e16, 200);
    return;
  }

  if (key === "prop_o2_clam") {
    const open = frame === 0;
    // Lower fluted shell cradle
    s.ellipse(16, 21, 13, 6, 0x9d4edd);
    s.ellipse(16, 20, 10.5, 4, 0xc77dff);
    if (open) {
      // Glowing cyan oxygen pearl orb
      s.ellipse(16, 15, 6.2, 6.2, 0x22d3ee, 180);
      s.ellipse(16, 15, 4.4, 4.4, 0xa5f3fc);
      s.px(14, 13, 0xffffff);
      // Raised top shell rim
      s.ellipse(16, 8, 12.5, 5, 0x7b2cbf);
      s.ellipse(16, 6.8, 10, 2.8, 0xe0aaff);
    } else {
      s.ellipse(16, 16.5, 13, 5.5, 0x5a189a);
      s.line(4, 18, 28, 18, 0x240046, 1.5);
    }
    s.outline(0x06121e);
    return;
  }

  if (key === "prop_escape_pod") {
    // Beacon crown flashing alternating green/cyan
    const beacon = frame === 0 ? 0x34d399 : 0x38bdf8;
    s.ellipse(20, 7, 5, 4.5, beacon);
    s.px(19, 5, 0xffffff);
    // Thruster skirt
    s.rect(10, 44, 20, 7, 0x334155);
    s.rect(13, 50, 5, 4, 0xf97316);
    s.rect(22, 50, 5, 4, 0xf97316);
    // Safety yellow hull capsule
    s.ellipse(20, 29, 14.5, 18, 0xfacc15);
    s.ellipse(17, 26, 8.5, 14, 0xfef08a);
    s.rect(7, 35, 26, 4, 0x0f172a);
    for (let cx = 8; cx < 30; cx += 6) s.rect(cx, 35, 3, 4, 0xf97316);
    // Dome glass viewport
    s.ellipse(20, 22, 8.5, 8.5, 0x1e293b);
    s.ellipse(20, 22, 6.8, 6.8, 0x38bdf8);
    s.ellipse(17.5, 19.5, 2.5, 2.2, 0xe0f2fe);
    s.outline(0x06121e);
    return;
  }

  if (key === "boat_deck_hull") {
    // Crisp sunlit diving trawler hull floating along surface horizon
    // Mast & antenna
    s.rect(168, 8, 4, 42, 0xcbd5e1);
    s.rect(152, 18, 36, 3, 0x94a3b8);
    s.ellipse(170, 7, 4, 3, 0xfacc15);
    // Cozy deck wheelhouse cabin
    s.rect(128, 34, 86, 40, 0xf8fafc);
    s.rect(124, 30, 94, 7, 0x0284c7);
    s.rect(136, 42, 22, 15, 0x38bdf8);
    s.rect(164, 42, 22, 15, 0x38bdf8);
    s.rect(192, 42, 14, 15, 0x38bdf8);
    s.rect(138, 44, 18, 4, 0xe0f2fe);
    s.rect(166, 44, 18, 4, 0xe0f2fe);
    s.rect(128, 66, 86, 8, 0x0369a1);
    // Striped amber/coral shade canopy on bow deck
    for (let x = 58; x < 126; x += 12) {
      s.rect(x, 48, 6, 8, 0xf97316);
      s.rect(x + 6, 48, 6, 8, 0xfef3c7);
    }
    s.rect(64, 56, 3, 18, 0x475569);
    s.rect(118, 56, 3, 18, 0x475569);
    // Rear stern salvage crane boom
    s.line(226, 74, 244, 28, 0xf59e0b, 5);
    s.line(244, 28, 286, 40, 0xfbbf24, 4);
    s.line(282, 42, 282, 68, 0x1e293b, 1.5);
    s.ellipse(282, 70, 4, 3, 0xe2e8f0);
    // Wooden railing
    s.rect(36, 64, 240, 3, 0xb45309);
    for (let x = 42; x <= 272; x += 20) s.rect(x, 64, 3, 11, 0x92400e);
    // Main trawler hull with cobalt accent stripe & crimson waterline
    s.tri(14, 74, 48, 112, 48, 74, 0xf1f5f9);
    s.rect(48, 74, 228, 38, 0xf1f5f9);
    s.tri(276, 74, 276, 112, 298, 74, 0xe2e8f0);
    s.rect(28, 84, 260, 9, 0x0284c7);
    s.rect(40, 100, 240, 13, 0xdc2626);
    // Portholes & orange life preserver ring
    for (let px = 76; px <= 236; px += 40) {
      s.ellipse(px, 88, 5, 5, 0x0f172a);
      s.ellipse(px, 88, 3.2, 3.2, 0x7dd3fc);
    }
    s.ellipse(160, 77, 8, 8, 0xf97316);
    s.ellipse(160, 77, 4, 4, 0xf8fafc);
    // Boarding dive ladder at stern
    s.rect(270, 78, 3, 38, 0xfacc15);
    s.rect(284, 78, 3, 38, 0xfacc15);
    for (let ly = 84; ly <= 112; ly += 7) s.rect(270, ly, 17, 2, 0xfef08a);
    s.outline(0x06121e);
    return;
  }

  s.rect(2, 2, s.w - 4, s.h - 4, 0x38bdf8);
  s.outline(0x06121e);
}

function drawWeaponOrPickup(s: PixelSurface, key: string, frame: number): void {
  if (key === "weapon_harpoon_body") {
    s.rect(4, 4, 22, 4, 0x475569);
    s.rect(6, 3, 18, 2, 0xfacc15);
    s.rect(5, 8, 4, 3, 0x92400e);
  } else if (key.startsWith("weapon_harpoon_tip_")) {
    const color =
      key.includes("shock")
        ? frame === 0
          ? 0x22d3ee
          : 0xe0f2fe
        : key.includes("tranq")
          ? 0xa855f7
          : 0xe2e8f0;
    s.rect(1, 3, 9, 2, 0x94a3b8);
    s.tri(7, 1, 15, 4, 7, 7, color);
  } else if (key === "weapon_rifle_underwater" || key === "weapon_net_launcher") {
    s.rect(3, 4, 24, 5, 0x1e293b);
    s.rect(7, 2, 16, 3, 0x14b8a6);
    s.rect(4, 8, 5, 4, 0x78350f);
    s.rect(24, 5, 6, 3, 0xfbbf24);
  } else if (key === "proj_dart") {
    s.rect(1, 1, 6, 2, 0xfef08a);
    s.rect(6, 1, 3, 2, 0xffffff);
  } else if (key === "pickup_o2_canister") {
    const glow = frame === 0 ? 0x38bdf8 : 0x7dd3fc;
    s.rect(6, 2, 6, 4, 0x94a3b8);
    s.ellipse(9, 15, 6.2, 8.5, 0x0284c7);
    s.rect(4, 11, 10, 6, glow);
    s.rect(6, 8, 2, 13, 0xe0f2fe);
  } else if (key === "pickup_ammo_crate") {
    s.rect(2, 4, 20, 14, 0x3f6212);
    s.rect(2, 4, 20, 4, 0x65a30d);
    s.rect(4, 10, 16, 3, 0xfacc15);
    s.rect(10, 7, 4, 8, 0xfef08a);
  } else if (key === "pickup_weapon_chest") {
    const rim = frame === 0 ? 0xf59e0b : 0xfef08a;
    s.rect(2, 5, 26, 17, 0x7c2d12);
    s.rect(2, 5, 26, 6, 0xb45309);
    s.rect(2, 10, 26, 3, rim);
    s.rect(6, 5, 3, 17, rim);
    s.rect(21, 5, 3, 17, rim);
    s.rect(12, 9, 6, 6, 0x38bdf8);
  } else if (key === "pickup_fillet_pack") {
    s.ellipse(10, 8, 7.5, 5.2, 0xfb7185);
    s.line(5, 6, 14, 10, 0xffe4e6, 1.5);
  } else {
    // Crisp coin / UI / Slice 2B placeholder sprite so all manifest keys remain populated
    const color =
      key === "ui_gold_coin"
        ? 0xfacc15
        : key === "ui_star_rank"
          ? 0xfde047
          : key === "ui_o2_badge"
            ? 0x38bdf8
            : key === "ui_like_heart"
              ? 0xf43f5e
              : 0x94a3b8;
    s.ellipse(s.w * 0.5, s.h * 0.5, s.w * 0.36, s.h * 0.36, color);
  }
  s.outline(0x06121e);
}

function drawSushiAsset(s: PixelSurface, key: string, frame: number, totalFrames: number): void {
  const phase = (frame / Math.max(1, totalFrames)) * Math.PI * 2;
  const bob = Math.round(Math.sin(phase) * 1.1);

  if (key === "sushi_server_idle" || key === "sushi_server_walk" || key === "sushi_server_sprint") {
    const isWalk = key === "sushi_server_walk";
    const isSprint = key === "sushi_server_sprint";
    const cx = Math.floor(s.w * 0.5) + (isSprint ? 2 : 0);
    const lean = isSprint ? 3 : 0;
    const stride = isSprint ? Math.round(Math.sin(phase) * 6) : isWalk ? Math.round(Math.sin(phase) * 4) : 0;
    const bounce = isSprint ? Math.abs(Math.round(Math.cos(phase) * 2)) : isWalk ? Math.abs(bob) : (frame % 2 === 0 ? 0 : 1);

    // Trailing golden hachimaki headband tails
    const tailWave = Math.round(Math.sin(phase * 1.5) * (isSprint ? 3 : 1));
    s.line(cx - 5 + lean, 12 + bounce, cx - (isSprint ? 15 : 10), 14 + bounce + tailWave, 0xfacc15, 2.4);
    s.line(cx - 5 + lean, 14 + bounce, cx - (isSprint ? 13 : 9), 18 + bounce - tailWave, 0xf59e0b, 1.8);

    // Legs & dark reef boots
    s.rect(cx - 5 - stride, 36 + bounce, 4, 8, 0x1e293b);
    s.rect(cx + 1 + stride, 36 + bounce, 4, 8, 0x0f172a);
    s.rect(cx - 6 - stride, 43, 6, 3, 0x0284c7);
    s.rect(cx + 1 + stride, 43, 6, 3, 0x0369a1);

    // Sturdy diver torso in teal izakaya happi & warm cream apron
    s.ellipse(cx + lean * 0.5, 29 + bounce, 8.8, 9.2, 0x0f766e);
    s.ellipse(cx + lean * 0.5 + 1, 29 + bounce, 6.2, 8.2, 0x14b8a6);
    s.rect(cx - 5 + lean * 0.5, 25 + bounce, 11, 13, 0xfef3c7);
    s.rect(cx - 7 + lean * 0.5, 25 + bounce, 14, 3, 0xb45309); // obi sash
    s.rect(cx - 3 + lean * 0.5, 29 + bounce, 6, 5, 0xfde68a); // front pocket

    // Extended serving forearm & wooden lacquer tray
    const trayX = cx + 7 + lean;
    const trayY = 23 + bounce;
    s.line(cx + 3 + lean * 0.5, 26 + bounce, trayX + 2, trayY + 2, 0xf1c27d, 3);
    s.rect(trayX - 2, trayY, 10, 2, 0x7c2d12);
    s.rect(trayX - 1, trayY - 1, 8, 1, 0xfbbf24);

    // Head, warm beard stubble, tousled dark hair & golden hachimaki band
    const hx = cx + lean;
    const hy = 14 + bounce;
    s.ellipse(hx, hy, 7.2, 6.8, 0xf1c27d);
    s.ellipse(hx, hy + 3.4, 6.4, 3.3, 0x92400e, 145); // cheerful diver beard
    s.ellipse(hx - 0.5, hy - 3.6, 7.4, 4.1, 0x1c1917);
    s.rect(hx - 7, hy - 3, 14, 3, 0xfacc15); // hachimaki
    s.rect(hx + 2, hy - 3, 3, 3, 0xfef08a);
    s.px(hx + 3, hy, 0x0f172a);
    s.px(hx + 3, hy + 1, 0x0f172a);
    s.px(hx + 5, hy, 0x0f172a);
    s.rect(hx + 2, hy + 3, 3, 1, 0xfffbeb); // confident smile
    s.outline(0x140c08);
    return;
  }

  if (key === "sushi_chef_work") {
    const chop = frame === 1 ? 5 : frame === 2 ? 2 : frame === 3 ? -1 : 0;
    const cx = 20;
    // Broad stoic Chef Kuro silhouette in dark cedar kitchen coat & ivory kimono lapels
    s.rect(cx - 10, 22, 20, 22, 0xf8fafc);
    s.rect(cx - 10, 32, 20, 12, 0x1e293b); // charcoal waist apron
    s.rect(cx - 10, 31, 20, 3, 0xd97706); // amber sash cord
    s.line(cx - 6, 22, cx + 1, 31, 0x334155, 2);
    s.line(cx + 6, 22, cx - 1, 31, 0x334155, 2);
    s.px(cx + 3, 25, 0x0f172a);
    s.px(cx + 3, 28, 0x0f172a);

    // Shoulders & head with dark skin tone, stark white hachimaki headband & gleaming shades
    s.ellipse(cx, 13, 7.4, 7.2, 0x6f432a);
    s.ellipse(cx, 8.8, 7.5, 3.2, 0x1c1917);
    s.rect(cx - 8, 8, 16, 3, 0xf8fafc); // crisp white headband
    s.rect(cx + 7, 9, 4, 2, 0xe2e8f0);
    // Iconic reflective chef sunglasses
    s.rect(cx - 6, 11, 5, 3, 0x090d16);
    s.rect(cx + 1, 11, 5, 3, 0x090d16);
    s.px(cx, 12, 0x94a3b8);
    s.px(cx - 5, 11, 0x7dd3fc);
    s.px(cx + 2, 11, 0x7dd3fc);
    s.rect(cx - 2, 17, 4, 1, 0x3b1f12);

    // Arms & gleaming yanagiba sashimi blade chopping rhythmically
    s.line(cx - 8, 25, cx - 4, 33, 0x6f432a, 3.2);
    s.line(cx + 8, 25, cx + 11, 29 + chop * 0.5, 0x6f432a, 3.2);
    s.line(cx + 11, 29 + chop * 0.5, cx + 18, 24 + chop, 0xe2e8f0, 2.5);
    s.line(cx + 12, 28 + chop * 0.5, cx + 18, 23 + chop, 0xffffff, 1);
    s.rect(cx + 9, 28 + Math.round(chop * 0.5), 3, 3, 0x92400e);
    s.outline(0x140c08);
    return;
  }

  if (key === "sushi_staff_hall" || key === "sushi_guest_a" || key === "sushi_guest_b") {
    const cx = 17;
    const isStaff = key === "sushi_staff_hall";
    const isGuestA = key === "sushi_guest_a";
    const coat = isStaff ? 0xdc2626 : isGuestA ? 0x1d4ed8 : 0xd97706;
    const coatHi = isStaff ? 0xf87171 : isGuestA ? 0x3b82f6 : 0xfbbf24;
    const skin = isGuestA ? 0xe8b48a : 0xf5cfa8;
    const hair = isStaff ? 0x1c1917 : isGuestA ? 0x334155 : 0x451a03;
    const stride = frame % 2 === 0 ? 2 : -2;

    s.rect(cx - 5 - stride * 0.5, 34, 4, 9, 0x1e293b);
    s.rect(cx + 1 + stride * 0.5, 34, 4, 9, 0x0f172a);
    s.ellipse(cx, 27 + bob, 8.2, 8.8, coat);
    s.ellipse(cx - 1.2, 26 + bob, 5.2, 6.8, coatHi);
    if (isStaff) {
      s.rect(cx - 5, 25 + bob, 10, 11, 0xfef3c7);
    } else if (isGuestA) {
      s.rect(cx - 6, 22 + bob, 12, 3, 0xf8fafc); // striped collar scarf
      s.rect(cx - 4, 29 + bob, 8, 2, 0x93c5fd);
    } else {
      s.rect(cx - 6, 22 + bob, 12, 3, 0xfef08a); // warm saffron kimono collar
      s.rect(cx - 7, 29 + bob, 14, 3, 0x9f1239); // crimson obi
    }
    s.ellipse(cx, 13 + bob, 6.6, 6.4, skin);
    s.ellipse(cx, 9 + bob, 6.8, 3.8, hair);
    if (isGuestA) {
      // Cozy knit harbor beanie
      s.ellipse(cx, 7.2 + bob, 6.4, 3.6, 0x0f766e);
      s.rect(cx - 7, 9 + bob, 14, 2, 0x2dd4bf);
    } else if (!isStaff) {
      // Hair bun with jade pin
      s.ellipse(cx, 4.5 + bob, 3.2, 2.8, hair);
      s.line(cx - 4, 4 + bob, cx + 4, 5 + bob, 0x34d399, 1);
    }
    s.px(cx - 3, 13 + bob, 0x0f172a);
    s.px(cx + 2, 13 + bob, 0x0f172a);
    s.px(cx - 4, 15 + bob, 0xfb7185, 160);
    s.px(cx + 3, 15 + bob, 0xfb7185, 160);
    s.rect(cx - 2, 16 + bob, 3, 1, 0x7c2d12);
    s.outline(0x140c08);
    return;
  }

  if (key === "sushi_counter_tile") {
    // Rich varnished hinoki cypress countertop + recessed cedar slatted front panel
    s.rect(0, 0, 32, 3, 0xfde68a); // sunlit warm lip sheen
    s.rect(0, 3, 32, 7, 0xd99b52); // thick cypress slab
    s.rect(0, 5, 32, 1, 0xc2803a);
    s.rect(frame === 0 ? 4 : 14, 7, 10, 1, 0xe8b572);
    s.rect(0, 10, 32, 3, 0x6b3a19); // counter overhang drop shadow
    s.rect(0, 13, 32, 16, 0x4b2611); // rich walnut backing
    for (let sx = 1; sx < 32; sx += 5) {
      s.rect(sx, 14, 3, 14, 0x7c431f);
      s.rect(sx, 14, 1, 14, 0x925229);
    }
    s.rect(0, 13, 32, 1, 0xf59e0b, 120); // brass trim line
    s.rect(0, 29, 32, 3, 0x2b1509); // dark baseboard kickplate
    return;
  }

  if (key === "sushi_wasabi_station") {
    const shift = frame === 1 ? 2 : 0;
    // Bamboo tray mat
    s.rect(3, 25, 34, 8, 0x854d0e);
    s.rect(4, 26, 32, 5, 0xca8a04);
    for (let x = 7; x < 34; x += 5) s.rect(x, 26, 1, 5, 0xa16207);
    // Traditional tilted wooden oroshigane grater paddle
    s.tri(8, 26, 20, 8, 30, 12, 0xd6b27c);
    s.tri(8, 26, 30, 12, 20, 29, 0xb88f55);
    s.tri(12, 24, 20, 12, 26, 15, 0xe2e8f0); // fine steel/sharkskin teeth
    // Fresh bright emerald mound of grated wasabi paste
    s.ellipse(17, 23, 6.2, 4.4, 0x22c55e);
    s.ellipse(16, 21.6, 4.4, 3.0, 0x86efac);
    s.px(15, 20, 0xdcfce7);
    // Gnarled green wasabi rhizome held against paddle
    s.line(23 + shift, 19 - shift, 33 + shift, 10 - shift, 0x15803d, 5.2);
    s.line(23 + shift, 18 - shift, 32 + shift, 10 - shift, 0x4ade80, 2.4);
    s.rect(32 + shift, 7 - shift, 3, 3, 0x166534);
    s.outline(0x140c08);
    return;
  }

  if (key === "sushi_tea_dispenser") {
    const glow = frame === 0 ? 0x34d399 : 0xfde047;
    // Cedar stand plinth
    s.rect(5, 35, 26, 6, 0x5c2e14);
    s.rect(6, 35, 24, 2, 0xa16207);
    // Ceramic yunomi drip saucer under spout
    s.rect(22, 31, 8, 4, 0xe7e5e4);
    s.rect(23, 30, 6, 2, 0x22c55e);
    // Hammered iron tetsubin green-tea urn body
    s.ellipse(16, 24, 10.5, 12, 0x1f2937);
    s.ellipse(14, 23, 7.2, 10, 0x374151);
    s.rect(6, 20, 20, 6, 0x047857); // emerald lacquer band
    s.rect(6, 19, 20, 1, 0xf59e0b);
    s.rect(6, 26, 20, 1, 0xf59e0b);
    s.ellipse(16, 23, 2.4, 2.4, glow); // warm brew indicator gem
    // Brass lid, finial knob & curved pouring spout
    s.ellipse(16, 12, 8.5, 3.2, 0xb45309);
    s.ellipse(16, 8.8, 3.0, 2.4, 0xfacc15);
    s.line(25, 21, 29, 25, 0xf59e0b, 3);
    s.line(29, 25, 27, 29, 0x22c55e, frame === 1 ? 2 : 0.9);
    // Side arch handle
    s.line(6, 17, 3, 24, 0x9ca3af, 2);
    s.line(3, 24, 6, 30, 0x9ca3af, 2);
    s.outline(0x140c08);
    return;
  }

  if (key === "sushi_beer_tap") {
    s.rect(8, 34, 20, 7, 0x451a03);
    s.rect(14, 14, 8, 21, 0xd97706);
    s.rect(15, 14, 3, 21, 0xfde047);
    s.rect(12, 11, 14, 5, 0xb45309);
    s.line(18, 11, 21, 4, 0x1e293b, 2.6);
    s.ellipse(21, 4, 2.4, 2.4, 0xfef08a);
    s.rect(24, 15, 3, 6, 0xf59e0b);
    s.outline(0x140c08);
    return;
  }

  if (key === "sushi_plate_nigiri") {
    const toppings = [0xfb7185, 0xfacc15, 0x60a5fa, 0xef4444];
    const highlights = [0xffe4e6, 0xfef9c3, 0xdbeafe, 0xfca5a5];
    const top = toppings[frame % toppings.length]!;
    const hi = highlights[frame % highlights.length]!;
    // Dark lacquer geta wood serving slab
    s.rect(2, 10, 20, 4, 0x292524);
    s.rect(3, 10, 18, 1, 0xf59e0b);
    s.rect(5, 14, 3, 2, 0x1c1917);
    s.rect(16, 14, 3, 2, 0x1c1917);
    // Twin plump nigiri pieces
    for (const nx of [8, 16]) {
      s.ellipse(nx, 8.8, 3.6, 2.4, 0xfffbeb);
      s.ellipse(nx, 6.8, 4.1, 2.1, top);
      s.rect(nx - 2, 5, 4, 1, hi);
      s.rect(nx - 1, 5, 2, 6, 0x052e16); // crisp nori ribbon
    }
    s.outline(0x140c08);
    return;
  }

  if (key === "sushi_plate_special") {
    const accents = [0xfb7185, 0xfbbf24, 0x38bdf8, 0xe11d48];
    const hiAcc = [0xffedd5, 0xfef9c3, 0xe0f2fe, 0xfda4af];
    const cMain = accents[frame % accents.length]!;
    const cHi = hiAcc[frame % hiAcc.length]!;
    // Ornate gold-trimmed sashimi boat platter
    s.tri(1, 10, 6, 15, 6, 10, 0x1c1917);
    s.rect(6, 10, 16, 5, 0x1c1917);
    s.tri(22, 10, 22, 15, 27, 10, 0x1c1917);
    s.rect(3, 10, 22, 1, 0xfacc15);
    // Green shiso garnish leaf + fanned jewel sashimi slices + wasabi gem
    s.ellipse(11, 8, 5.2, 3.2, 0x15803d);
    s.ellipse(10, 7, 3.8, 2.6, cMain);
    s.ellipse(15, 6.4, 4.1, 2.8, cMain);
    s.ellipse(19.5, 7.4, 3.4, 2.4, cMain);
    s.rect(9, 5, 2, 1, cHi);
    s.rect(14, 4, 3, 1, cHi);
    s.ellipse(22, 8.8, 2.0, 1.5, 0x4ade80);
    s.outline(0x140c08);
    return;
  }

  if (key === "sushi_cup_tea") {
    s.ellipse(8, 11, 5.2, 5.8, 0xd6d3d1);
    s.rect(3, 6, 10, 9, 0x78716c);
    s.rect(4, 9, 8, 3, 0xa8a29e);
    s.ellipse(8, 5.6, 5.0, 2.2, 0x22c55e); // glowing jade matcha surface
    s.ellipse(7, 5.2, 2.4, 1.0, 0xbbf7d0);
    s.outline(0x140c08);
    return;
  }

  if (key === "sushi_mug_beer") {
    s.rect(4, 6, 9, 13, 0xf59e0b);
    s.rect(5, 8, 3, 9, 0xfde047);
    s.line(13, 9, 16, 12, 0xe2e8f0, 2);
    s.line(16, 12, 13, 16, 0xe2e8f0, 2);
    s.ellipse(8.5, 5.5, 5.0, 2.8, 0xfffbeb);
    s.outline(0x140c08);
    return;
  }

  // sushi_trash_plate
  s.ellipse(11, 10.5, 8.6, 2.4, 0x57534e);
  s.ellipse(10.5, 8.2, 7.6, 2.2, 0x78716c);
  s.ellipse(12, 6.2, 6.2, 1.8, 0xa8a29e);
  s.line(4, 5, 19, 8, 0xd97706, 1.3);
  s.line(5, 7, 19, 5, 0xb45309, 1.2);
  s.outline(0x140c08);
}

function rasterizeEntryFrame(entry: SpriteManifestEntry, frame: number): PixelSurface {
  const s = new PixelSurface(entry.width, entry.height);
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
  const pixels = new Uint8ClampedArray(ATLAS_SIZE * ATLAS_SIZE * 4);
  const frames = new Map<string, AtlasFrameRect[]>();

  let cursorX = PADDING;
  let cursorY = PADDING;
  let rowHeight = 0;

  for (const entry of ASSET_MANIFEST) {
    const rects: AtlasFrameRect[] = [];
    for (let f = 0; f < entry.frames; f++) {
      if (cursorX + entry.width + PADDING > ATLAS_SIZE) {
        cursorX = PADDING;
        cursorY += rowHeight + PADDING;
        rowHeight = 0;
      }
      if (cursorY + entry.height + PADDING > ATLAS_SIZE) {
        throw new Error(`Procedural sprite atlas overflow placing ${entry.key}[${f}]`);
      }

      const surf = rasterizeEntryFrame(entry, f);
      for (let y = 0; y < entry.height; y++) {
        const srcStart = y * entry.width * 4;
        const dstStart = ((cursorY + y) * ATLAS_SIZE + cursorX) * 4;
        pixels.set(surf.data.subarray(srcStart, srcStart + entry.width * 4), dstStart);
      }

      rects.push({
        x: cursorX,
        y: cursorY,
        w: entry.width,
        h: entry.height,
        u0: cursorX / ATLAS_SIZE,
        v0: cursorY / ATLAS_SIZE,
        u1: (cursorX + entry.width) / ATLAS_SIZE,
        v1: (cursorY + entry.height) / ATLAS_SIZE,
      });

      cursorX += entry.width + PADDING;
      if (entry.height > rowHeight) rowHeight = entry.height;
    }
    frames.set(entry.key, rects);
  }

  return { width: ATLAS_SIZE, height: ATLAS_SIZE, pixels, frames };
}
