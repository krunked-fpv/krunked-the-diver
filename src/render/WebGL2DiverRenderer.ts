/**
 * Honey-ready batched WebGL2 pixel-art renderer for Krunked the Diver.
 *
 * Strict boundaries:
 * - ZERO src/data/ imports (receives optional plain obstacle rects from caller).
 * - ZERO per-frame JS heap allocations (pre-allocated typed vertex/index buffers).
 * - Crisp NEAREST atlas sampling, animated multi-plane underwater parallax,
 *   volumetric god-rays, depth color grading, vibrating harpoon tether rope,
 *   dotted aim sightline + charge arc, predator crimson lunge telegraph lanes,
 *   and prev/curr snapshot interpolation honoring classicTickSnap.
 */
import type { AtlasFrameRect, SpriteAtlasData } from "../assets/packLoader.js";
import type {
  DiveCreature,
  RenderSettings,
  SimEvent,
  SimState,
} from "../contracts/index.js";
import {
  MAX_PARTICLES,
  PARTICLE_ORB,
  PARTICLE_SOLID,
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
}

interface SpeciesRenderDesc {
  readonly key: string;
  readonly w: number;
  readonly h: number;
}

const DEFAULT_SPECIES_DESC: SpeciesRenderDesc = { key: "fish_sunburst_tang", w: 1.5, h: 1.12 };

const SPECIES_RENDER_MAP: Readonly<Record<string, SpeciesRenderDesc>> = {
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
};

const MAX_SPRITES = 768;
const SPRITE_STRIDE = 10; // x, y, u, v, r, g, b, a, flash, fog
const MAX_PRIMS = 1536;
const PRIM_STRIDE = 9; // x, y, lx, ly, r, g, b, a, mode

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

  // Cached uniform locations (zero string lookups in hot loop)
  private uBgCam: WebGLUniformLocation | null = null;
  private uBgTime: WebGLUniformLocation | null = null;
  private uBgMaxDepth: WebGLUniformLocation | null = null;
  private uBgMood: WebGLUniformLocation | null = null;
  private uBgDanger: WebGLUniformLocation | null = null;
  private uBgReduced: WebGLUniformLocation | null = null;
  private uBgCb: WebGLUniformLocation | null = null;

  private uSpCam: WebGLUniformLocation | null = null;
  private uSpAtlas: WebGLUniformLocation | null = null;
  private uSpFog: WebGLUniformLocation | null = null;
  private uSpCb: WebGLUniformLocation | null = null;

  private uPrCam: WebGLUniformLocation | null = null;

  // Pre-allocated batch buffers (zero per-frame allocations)
  private readonly spriteVerts = new Float32Array(MAX_SPRITES * 4 * SPRITE_STRIDE);
  private spriteCount = 0;
  private readonly primVerts = new Float32Array(MAX_PRIMS * 4 * PRIM_STRIDE);
  private primCount = 0;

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
    this.uBgReduced = gl.getUniformLocation(this.backdropProg, "uReduced");
    this.uBgCb = gl.getUniformLocation(this.backdropProg, "uColorblind");

    this.uSpCam = gl.getUniformLocation(this.spriteProg, "uCam");
    this.uSpAtlas = gl.getUniformLocation(this.spriteProg, "uAtlas");
    this.uSpFog = gl.getUniformLocation(this.spriteProg, "uFogColor");
    this.uSpCb = gl.getUniformLocation(this.spriteProg, "uColorblind");

    this.uPrCam = gl.getUniformLocation(this.primProg, "uCam");

    this.backdropVao = gl.createVertexArray();

    // Shared quad index buffer for sprite & primitive batches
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

  private pushBar(cx: number, cy: number, w: number, h: number, ratio: number, r: number, g: number, b: number): void {
    const clamped = ratio < 0 ? 0 : ratio > 1 ? 1 : ratio;
    this.pushPrimQuad(cx, cy, w + 0.14, h + 0.12, 0, 0.03, 0.08, 0.14, 0.85, PARTICLE_SOLID);
    const fillW = w * clamped;
    if (fillW > 0.01) {
      this.pushPrimQuad(cx - (w - fillW) * 0.5, cy, fillW, h, 0, r, g, b, 0.96, PARTICLE_SOLID);
    }
  }

  private findPrevCreature(prevList: readonly DiveCreature[], id: number): DiveCreature | null {
    for (let i = 0; i < prevList.length; i++) {
      const c = prevList[i]!;
      if (c.id === id) return c;
    }
    return null;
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

    const aspect = this.widthPx / Math.max(1, this.heightPx);
    const baseHalfH = curr.phase === "dive" ? 7.8 : 7.4;
    this.halfH = baseHalfH;
    this.halfW = Math.max(8.5, Math.min(17.5, baseHalfH * aspect));

    let targetCamX = 0;
    let targetCamY = -0.5;
    let maxDepth = 50;
    let danger = 0;
    const dive = curr.dive;
    const prevDive = prev.dive;

    let diverX = 0;
    let diverY = 1.5;
    let diverAim = 0;

    if (curr.phase === "dive" && dive) {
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

      if (dive.diver.warningLevel === "urgent" || dive.diver.pressureTier === "limit") danger = 0.92;
      else if (dive.diver.pressureTier === "danger") danger = 0.62;
      else if (dive.diver.warningLevel === "low" || dive.diver.pressureTier === "warning") danger = 0.34;
    }

    const follow = Math.min(1, frameDt * 8.5);
    if (curr.phase === "dive" && prev.phase !== "dive") {
      this.camX = targetCamX;
      this.camY = targetCamY;
    } else {
      this.camX = lerp(this.camX, targetCamX, follow);
      this.camY = lerp(this.camY, targetCamY, follow);
    }

    this.vfx.update(frameDt, curr, this.camX, this.camY, settings);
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
    const mood =
      curr.phase === "sushi_prep" || curr.phase === "sushi_service" || curr.phase === "night_summary" || curr.timeOfDay === "evening"
        ? 2.0
        : curr.weather === "rain" || curr.weather === "heavy_rain" || curr.weather === "fog"
          ? 0.95
          : 0.0;
    const cbMode = colorblindIndex(settings.colorblindPalette);
    const invHalfW = 1 / this.halfW;
    const invHalfH = 1 / this.halfH;

    // 1. Fullscreen multi-plane underwater parallax + god-rays + color grade pass
    gl.useProgram(this.backdropProg);
    gl.bindVertexArray(this.backdropVao);
    gl.uniform4f(this.uBgCam, drawCamX, drawCamY, this.halfW, this.halfH);
    gl.uniform1f(this.uBgTime, t);
    gl.uniform1f(this.uBgMaxDepth, maxDepth);
    gl.uniform1f(this.uBgMood, mood);
    gl.uniform1f(this.uBgDanger, danger);
    gl.uniform1f(this.uBgReduced, settings.reducedMotion ? 1 : 0);
    gl.uniform1i(this.uBgCb, cbMode);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. Populate pre-allocated sprite & primitive batches (zero heap allocation)
    this.spriteCount = 0;
    this.primCount = 0;

    // Surface Krunked dive trawler hull bobbing cleanly on wave crest
    const boatBob = Math.sin(t * 1.9) * (settings.reducedMotion ? 0.04 : 0.16);
    const boatTilt = Math.cos(t * 1.45) * (settings.reducedMotion ? 0.005 : 0.022);
    const boatY = curr.phase === "dive" ? -2.45 + boatBob : -2.1 + boatBob;
    if (boatY > drawCamY - this.halfH - 5 && boatY < drawCamY + this.halfH + 5) {
      this.pushSprite(0, boatY, 13.8, 5.2, this.getFrame("boat_deck_hull", 0), false, boatTilt, 1, 1, 1, 1, 0, 0);
    }

    if (curr.phase !== "dive" || !dive) {
      // Lively sunlit ambient fish cruising gracefully under the trawler hull on Title / Boat screens
      const kelpFrame = Math.floor(t * 3.0);
      this.pushSprite(-9.4, 5.4, 1.8, 4.6, this.getFrame("prop_kelp_frond", kelpFrame), false, 0, 1, 1, 1, 0.9, 0, 0.14);
      this.pushSprite(-7.8, 5.9, 1.5, 3.8, this.getFrame("prop_kelp_frond", kelpFrame + 2), true, 0, 1, 1, 1, 0.85, 0, 0.2);
      this.pushSprite(8.9, 5.5, 1.8, 4.5, this.getFrame("prop_kelp_frond", kelpFrame + 1), false, 0, 1, 1, 1, 0.9, 0, 0.16);

      const s1x = ((t * 1.6 + 14) % 30) - 15;
      const s2x = 15 - ((t * 1.2 + 5) % 30);
      const s3x = ((t * 2.1 + 2) % 32) - 16;
      const ff = Math.floor(t * 6.5);
      this.pushSprite(s1x, 2.5 + Math.sin(t * 2.1) * 0.35, 1.5, 1.1, this.getFrame("fish_sunburst_tang", ff), false, 0, 1, 1, 1, 0.92, 0, 0.12);
      this.pushSprite(s1x - 1.4, 3.1 + Math.sin(t * 2.1 + 0.8) * 0.3, 1.25, 0.96, this.getFrame("fish_coral_clown", ff + 1), false, 0, 1, 1, 1, 0.92, 0, 0.14);
      this.pushSprite(s2x, 4.1 + Math.cos(t * 1.8) * 0.4, 2.0, 1.38, this.getFrame("fish_amber_snapper", ff + 2), true, 0, 1, 1, 1, 0.88, 0, 0.22);
      this.pushSprite(s3x, 5.3 + Math.sin(t * 2.6) * 0.28, 1.15, 0.72, this.getFrame("fish_cobalt_sardine", ff), false, 0, 1, 1, 1, 0.85, 0, 0.26);
      this.pushSprite(s3x - 1.2, 5.0 + Math.sin(t * 2.6 + 1) * 0.28, 1.15, 0.72, this.getFrame("fish_cobalt_sardine", ff + 1), false, 0, 1, 1, 1, 0.85, 0, 0.26);
    } else {
      const worldHalf = dive.worldWidthUnits * 0.5;
      const kelpFrame = Math.floor(t * (settings.reducedMotion ? 1.2 : 3.2));

      // Subtle animated current zone streamlines
      for (let i = 0; i < dive.currentZones.length; i++) {
        const cz = dive.currentZones[i]!;
        if (cz.y + cz.height < drawCamY - this.halfH || cz.y > drawCamY + this.halfH) continue;
        this.pushPrimQuad(cz.x + cz.width * 0.5, cz.y + cz.height * 0.5, cz.width, cz.height, 0, 0.56, 0.96, 1.0, 0.07, PARTICLE_SOLID);
        const dir = cz.forceX >= 0 ? 1 : -1;
        for (let s = 0; s < 5; s++) {
          const laneY = cz.y + 0.55 + (s / 4) * (cz.height - 1.1);
          const span = cz.width - 2.4;
          const offset = (((t * 3.8 * dir + s * 4.7) % span) + span) % span;
          const sx = cz.x + 1.2 + offset;
          this.pushSegment(sx - 1.1, laneY, sx + 1.1, laneY, 0.08, 0.76, 0.99, 1.0, 0.28);
        }
      }

      // West & east reef canyon cliff walls framing playable bounds
      const tileSize = 2.0;
      const rowStart = Math.max(0, Math.floor((drawCamY - this.halfH) / tileSize) - 1);
      const rowEnd = Math.ceil((drawCamY + this.halfH) / tileSize) + 1;
      for (let row = rowStart; row <= rowEnd; row++) {
        const ty = row * tileSize + tileSize * 0.5;
        if (ty > maxDepth + 4) continue;
        const fog = Math.min(0.42, (ty / maxDepth) * 0.36);
        this.pushSprite(-worldHalf - tileSize * 0.5, ty, tileSize, tileSize, this.getFrame("tile_reef_rock", row), false, 0, 0.84, 0.9, 0.94, 1, 0, fog);
        this.pushSprite(-worldHalf - tileSize * 1.5, ty, tileSize, tileSize, this.getFrame("tile_reef_rock", row + 1), true, 0, 0.62, 0.72, 0.78, 1, 0, fog);
        this.pushSprite(worldHalf + tileSize * 0.5, ty, tileSize, tileSize, this.getFrame("tile_reef_rock", row + 2), true, 0, 0.84, 0.9, 0.94, 1, 0, fog);
        this.pushSprite(worldHalf + tileSize * 1.5, ty, tileSize, tileSize, this.getFrame("tile_reef_rock", row + 3), false, 0, 0.62, 0.72, 0.78, 1, 0, fog);
      }

      // Tiled reef shelf rock obstacles + lush waving kelp fronds
      for (let i = 0; i < obstacles.length; i++) {
        const ob = obstacles[i]!;
        if (ob.y + ob.height < drawCamY - this.halfH - 4 || ob.y > drawCamY + this.halfH + 2) continue;
        const fog = Math.min(0.38, (ob.y / maxDepth) * 0.32);
        if (ob.hasKelp) {
          this.pushSprite(ob.x + ob.width * 0.32, ob.y - 1.55, 1.35, 3.5, this.getFrame("prop_kelp_frond", kelpFrame + ob.id), false, 0, 1, 1, 1, 0.94, 0, fog);
          this.pushSprite(ob.x + ob.width * 0.68, ob.y - 1.25, 1.15, 2.9, this.getFrame("prop_kelp_frond", kelpFrame + ob.id + 2), true, 0, 0.9, 1, 0.94, 0.88, 0, fog + 0.05);
        }
        const cols = Math.max(1, Math.round(ob.width / 1.8));
        const rows = Math.max(1, Math.round(ob.height / 1.8));
        const cw = ob.width / cols;
        const ch = ob.height / rows;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const shade = r === 0 ? 1.0 : 0.78;
            this.pushSprite(
              ob.x + (c + 0.5) * cw,
              ob.y + (r + 0.5) * ch,
              cw + 0.04,
              ch + 0.04,
              this.getFrame("tile_reef_rock", ob.id + c * 3 + r),
              (c + r) % 2 === 1,
              0,
              shade,
              shade * 1.02,
              shade * 1.04,
              1,
              0,
              fog,
            );
          }
        }
      }

      // Oxygen refill clams with soft aqua beacon halo when ready
      for (let i = 0; i < dive.oxygenNodes.length; i++) {
        const n = dive.oxygenNodes[i]!;
        const ready = n.cooldownTicks === 0;
        const fog = Math.min(0.32, (n.y / maxDepth) * 0.26);
        if (ready) {
          const halo = 2.7 + Math.sin(t * 3.6 + n.id) * 0.35;
          this.pushPrimQuad(n.x, n.y - 0.1, halo, halo, 0, 0.25, 0.94, 1.0, 0.32, PARTICLE_ORB);
        }
        this.pushSprite(n.x, n.y, 1.95, 1.72, this.getFrame("prop_o2_clam", ready ? 0 : 1), false, 0, 1, 1, 1, 1, 0, fog);
        if (!ready) {
          this.pushBar(n.x, n.y + 1.1, 1.5, 0.18, 1 - n.cooldownTicks / 1000, 0.35, 0.88, 0.98);
        }
      }

      // Escape pod extraction capsule
      for (let i = 0; i < dive.escapePods.length; i++) {
        const pod = dive.escapePods[i]!;
        const frame = Math.floor(t * 2.5) % 2;
        const halo = 3.8 + Math.sin(t * 4.0) * 0.4;
        this.pushPrimQuad(pod.x, pod.y - 1.2, halo, halo, 0, 0.24, 0.96, 0.68, 0.28, PARTICLE_ORB);
        this.pushSprite(pod.x, pod.y, 2.45, 3.45, this.getFrame("prop_escape_pod", frame), false, 0, 1, 1, 1, 1, 0, 0.15);
        if (pod.holdProgressSec > 0.01) {
          this.pushBar(pod.x, pod.y - 2.2, 2.4, 0.28, pod.holdProgressSec / 1.25, 0.22, 0.95, 0.56);
        }
      }

      // Pickups (ammo crate, weapon salvage chest, O2 tank, shock tip, gold cache)
      const pFrame = Math.floor(t * 3.0) % 2;
      for (let i = 0; i < dive.pickups.length; i++) {
        const p = dive.pickups[i]!;
        if (p.collected) continue;
        const bob = Math.sin(t * 2.8 + p.id) * 0.14;
        let spriteKey = "pickup_ammo_crate";
        let pw = 1.5;
        let ph = 1.28;
        let gr = 0.98;
        let gg = 0.86;
        let gb = 0.32;
        if (p.kind === "weapon_crate") {
          spriteKey = "pickup_weapon_chest";
          pw = 2.05;
          ph = 1.65;
          gr = 1.0;
          gg = 0.76;
          gb = 0.18;
        } else if (p.kind === "o2_tank") {
          spriteKey = "pickup_o2_canister";
          pw = 1.18;
          ph = 1.68;
          gr = 0.28;
          gg = 0.9;
          gb = 1.0;
        } else if (p.kind === "harpoon_tip") {
          spriteKey = "weapon_harpoon_tip_shock";
          pw = 1.65;
          ph = 0.86;
          gr = 0.26;
          gg = 0.96;
          gb = 1.0;
        } else if (p.kind === "gold_cache") {
          spriteKey = "ui_gold_coin";
          pw = 1.15;
          ph = 1.15;
        }
        this.pushPrimQuad(p.x, p.y + bob, pw * 1.45, pw * 1.45, 0, gr, gg, gb, 0.26, PARTICLE_ORB);
        this.pushSprite(p.x, p.y + bob, pw, ph, this.getFrame(spriteKey, pFrame), false, 0, 1, 1, 1, 1, 0, 0.12);
      }

      // Optional depth-safe zone dashed guide horizontal line
      if (settings.showDepthGuide && dive.diver.safeDepthMeters < maxDepth + 2) {
        const gy = dive.diver.safeDepthMeters;
        if (gy > drawCamY - this.halfH && gy < drawCamY + this.halfH) {
          for (let gx = -worldHalf; gx < worldHalf; gx += 2.2) {
            this.pushSegment(gx, gy, gx + 1.1, gy, 0.08, 1.0, 0.56, 0.24, 0.45);
          }
        }
      }

      // Creatures + unmistakable predator crimson lunge telegraph sightline
      const sameDive = prevDive !== null && prevDive.layoutSeed === dive.layoutSeed;
      for (let i = 0; i < dive.creatures.length; i++) {
        const c = dive.creatures[i]!;
        if (c.aiState === "dead") continue;
        const pc = sameDive ? this.findPrevCreature(prevDive.creatures, c.id) : null;
        const cx = pc ? lerp(pc.x, c.x, alpha) : c.x;
        const cy = pc ? lerp(pc.y, c.y, alpha) : c.y;
        if (Math.abs(cx - drawCamX) > this.halfW + 4.5 || Math.abs(cy - drawCamY) > this.halfH + 4.5) continue;

        const desc = SPECIES_RENDER_MAP[c.speciesId] ?? DEFAULT_SPECIES_DESC;
        const isShark = c.speciesId === "crimson_saw_shark";
        const rate = c.aiState === "charge" || c.aiState === "flee" ? 13 : 6.5;
        const frame = Math.floor(t * rate + c.id * 1.7);
        const fog = Math.min(0.32, (cy / maxDepth) * 0.25);

        let jitterX = 0;
        let jitterY = 0;
        let flash = this.vfx.getCreatureFlash(c.id);
        let rot = 0;

        if (c.aiState === "telegraph") {
          const pulse = 0.5 + 0.5 * Math.sin(t * 28.0);
          flash = -(0.35 + pulse * 0.55);
          const shake = isShark ? 0.14 : 0.08;
          jitterX = Math.sin(t * 62.0 + c.id) * shake;
          jitterY = Math.cos(t * 54.0 + c.id) * shake;
          const vLen = Math.hypot(c.vx, c.vy);
          const lx = vLen > 0.0001 ? c.vx / vLen : c.facing;
          const ly = vLen > 0.0001 ? c.vy / vLen : 0;
          const laneLen = isShark ? 10.5 : 5.4;
          const laneH = isShark ? 1.55 : 0.72;
          const laneAngle = Math.atan2(ly, lx);
          this.pushPrimQuad(cx + lx * laneLen * 0.5, cy + ly * laneLen * 0.5, laneLen, laneH, laneAngle, 1.0, 0.16, 0.22, 0.16 + pulse * 0.18, PARTICLE_SOLID);
          this.pushSegment(cx, cy, cx + lx * laneLen, cy + ly * laneLen, isShark ? 0.14 : 0.09, 1.0, 0.36, 0.34, 0.85);
          this.pushPrimQuad(cx, cy - desc.h * 0.68, 0.65, 0.65, 0, 1.0, 0.22, 0.24, 0.9, PARTICLE_ORB);
        } else if (c.aiState === "charge") {
          const ang = Math.atan2(c.vy, c.vx);
          rot = c.facing === 1 ? ang : ang - Math.PI;
          flash = -0.25;
        } else if (c.aiState === "carvable") {
          rot = Math.PI;
        } else if (c.speciesId !== "glass_jelly") {
          const pitch = Math.max(-0.35, Math.min(0.35, c.vy * 0.065));
          rot = c.facing === 1 ? pitch : -pitch;
        }

        const tr = c.shockTicks > 0 ? 0.55 : c.aiState === "carvable" ? 0.78 : 1.0;
        const tg = c.shockTicks > 0 ? 0.96 : c.aiState === "carvable" ? 0.82 : 1.0;
        const tb = 1.0;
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

        // Clean compact HP bar when injured or predator active, or golden carve indicator
        if (c.aiState === "carvable") {
          this.pushBar(cx, cy - desc.h * 0.62, 2.2, 0.24, c.carvesRemaining / 3, 1.0, 0.84, 0.24);
        } else if (c.hp < c.maxHp || (isShark && c.aggroTargetActive)) {
          this.pushBar(cx, cy - desc.h * 0.62, isShark ? 3.2 : 1.5, isShark ? 0.26 : 0.17, c.hp / Math.max(1, c.maxHp), isShark ? 0.96 : 0.98, isShark ? 0.22 : 0.76, isShark ? 0.26 : 0.24);
        }
      }

      // Aim sightline + harpoon charge intensity glow
      const charging = dive.activeSlot === "harpoon" && dive.harpoon.phase === "ready" && dive.harpoon.phaseTimerSec > 0.01;
      if ((aimActive || charging) && dive.activeSlot !== "knife" && dive.harpoon.phase === "ready") {
        const chargeRatio = charging ? Math.min(1, dive.harpoon.phaseTimerSec / 0.8) : 0;
        const range = dive.activeSlot === "harpoon" ? dive.harpoon.maxRangeUnits * (1 + chargeRatio * 0.28) : 11.5;
        const ax = Math.cos(diverAim);
        const ay = Math.sin(diverAim);
        const dots = 11;
        for (let d = 1; d <= dots; d++) {
          const dist = (d / dots) * range;
          const dotAlpha = (1 - d / (dots + 2)) * (0.42 + chargeRatio * 0.45);
          this.pushPrimQuad(
            diverX + ax * dist,
            diverY + ay * dist,
            0.16 + chargeRatio * 0.1,
            0.16 + chargeRatio * 0.1,
            0,
            dive.activeSlot === "firearm" ? 1.0 : chargeRatio > 0.65 ? 1.0 : 0.68,
            dive.activeSlot === "firearm" ? 0.86 : 0.98,
            dive.activeSlot === "firearm" ? 0.32 : chargeRatio > 0.65 ? 0.4 : 1.0,
            dotAlpha,
            PARTICLE_ORB,
          );
        }
        if (charging) {
          this.pushBar(diverX, diverY - 1.45, 1.9, 0.2, chargeRatio, 1.0, 0.88 - chargeRatio * 0.28, 0.26);
        }
      }

      // Harpoon tether rope (vibrating tension sine curve during struggle!) + barbed tip
      if (dive.harpoon.phase !== "ready") {
        const tipX = sameDive && prevDive.harpoon.phase !== "ready"
          ? lerp(prevDive.harpoon.tipX, dive.harpoon.tipX, alpha)
          : dive.harpoon.tipX;
        const tipY = sameDive && prevDive.harpoon.phase !== "ready"
          ? lerp(prevDive.harpoon.tipY, dive.harpoon.tipY, alpha)
          : dive.harpoon.tipY;
        const startX = diverX + Math.cos(diverAim) * 0.72;
        const startY = diverY + Math.sin(diverAim) * 0.72;
        const segs = dive.harpoon.phase === "struggle" ? 10 : 1;
        const vibrate = dive.harpoon.phase === "struggle" ? 0.22 : 0;
        const dx = tipX - startX;
        const dy = tipY - startY;
        const len = Math.max(0.01, Math.hypot(dx, dy));
        const nx = -dy / len;
        const ny = dx / len;
        let px = startX;
        let py = startY;
        const isShock = dive.harpoon.tip === "shock";
        for (let s = 1; s <= segs; s++) {
          const u = s / segs;
          const wave = Math.sin(u * Math.PI) * Math.sin(t * 42 + u * 9.0) * vibrate;
          const qx = startX + dx * u + nx * wave;
          const qy = startY + dy * u + ny * wave;
          this.pushSegment(px, py, qx, qy, 0.085, isShock ? 0.36 : 0.94, isShock ? 0.96 : 0.96, isShock ? 1.0 : 0.86, 0.94);
          px = qx;
          py = qy;
        }
        const tipKey = isShock ? "weapon_harpoon_tip_shock" : "weapon_harpoon_tip_steel";
        this.pushSprite(tipX, tipY, 0.95, 0.48, this.getFrame(tipKey, Math.floor(t * 14)), false, Math.atan2(dy, dx), 1, 1, 1, 1, 0, 0);
      }

      // Firearm dart projectiles
      for (let i = 0; i < dive.projectiles.length; i++) {
        const pr = dive.projectiles[i]!;
        const ang = Math.atan2(pr.vy, pr.vx);
        this.pushSegment(pr.x - Math.cos(ang) * 0.7, pr.y - Math.sin(ang) * 0.7, pr.x, pr.y, 0.14, 1.0, 0.92, 0.42, 0.7);
        this.pushSprite(pr.x, pr.y, 0.72, 0.3, this.getFrame("proj_dart", 0), false, ang, 1, 1, 1, 1, 0.35, 0);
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
      const hitFlash = dive.diver.action === "hitstun" ? 0.75 : 0;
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

      // Surface return hold bar above diver when holding Space / Up near boat
      if (dive.diver.surfaceHoldSec > 0.02) {
        this.pushBar(diverX, diverY - 1.55, 2.3, 0.28, dive.diver.surfaceHoldSec / 1.0, 0.34, 0.96, 0.68);
      }
    }

    // Emit pooled bubbles, marine snow, hit sparks & knife arcs
    const vfx = this.vfx;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (vfx.active[i] === 0) continue;
      const lifeRatio = (vfx.life[i] ?? 0) / Math.max(0.001, vfx.maxLife[i] ?? 1);
      const sz = (vfx.size[i] ?? 0.15) * (0.55 + lifeRatio * 0.45);
      this.pushPrimQuad(
        vfx.x[i] ?? 0,
        vfx.y[i] ?? 0,
        sz,
        sz,
        vfx.rot[i] ?? 0,
        vfx.r[i] ?? 1,
        vfx.g[i] ?? 1,
        vfx.b[i] ?? 1,
        (vfx.a[i] ?? 1) * lifeRatio,
        vfx.mode[i] ?? 0,
      );
    }

    // 3. Flush batched crisp NEAREST sprites
    const depthFrac = Math.max(0, Math.min(1, drawCamY / Math.max(1, maxDepth)));
    const fogR = lerp(0.16, 0.015, depthFrac);
    const fogG = lerp(0.68, 0.16, depthFrac);
    const fogB = lerp(0.84, 0.38, depthFrac);

    if (this.spriteCount > 0) {
      gl.useProgram(this.spriteProg);
      gl.bindVertexArray(this.spriteVao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
      gl.uniform4f(this.uSpCam, drawCamX, drawCamY, invHalfW, invHalfH);
      gl.uniform1i(this.uSpAtlas, 0);
      gl.uniform3f(this.uSpFog, fogR, fogG, fogB);
      gl.uniform1i(this.uSpCb, cbMode);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteVbo);
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        0,
        this.spriteVerts,
        0,
        this.spriteCount * 4 * SPRITE_STRIDE,
      );
      gl.drawElements(gl.TRIANGLES, this.spriteCount * 6, gl.UNSIGNED_SHORT, 0);
    }

    // 4. Flush batched primitives / ribbons / bubbles / VFX
    if (this.primCount > 0) {
      gl.useProgram(this.primProg);
      gl.bindVertexArray(this.primVao);
      gl.uniform4f(this.uPrCam, drawCamX, drawCamY, invHalfW, invHalfH);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.primVbo);
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        0,
        this.primVerts,
        0,
        this.primCount * 4 * PRIM_STRIDE,
      );
      gl.drawElements(gl.TRIANGLES, this.primCount * 6, gl.UNSIGNED_SHORT, 0);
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
    if (this.backdropVao) gl.deleteVertexArray(this.backdropVao);
    if (this.spriteVao) gl.deleteVertexArray(this.spriteVao);
    if (this.primVao) gl.deleteVertexArray(this.primVao);
  }
}
