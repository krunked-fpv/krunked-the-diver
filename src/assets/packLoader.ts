/**
 * Dual-pack atlas manager: defaults to the shipping Built-In Original Krunked
 * Pixel Art Pack and optionally overlays local `.diver-assets/custom-pack/`
 * textures in Vite dev mode with seamless per-key fallback and zero throws.
 */
import type { AssetPackMode } from "../contracts/index.js";
import { buildProceduralAtlas, type SpriteAtlasData } from "./proceduralPack.js";

export interface PackLoadReport {
  readonly mode: AssetPackMode;
  readonly overriddenKeys: number;
  readonly statusMessage: string;
}

interface CustomPackManifest {
  readonly sprites?: Readonly<Record<string, string>>;
}

function isSafeRelativeAssetPath(rel: string): boolean {
  if (rel.length === 0 || rel.startsWith("/") || rel.startsWith("\\")) return false;
  if (rel.includes("..") || rel.includes(":")) return false;
  return /^[A-Za-z0-9_./-]+$/.test(rel);
}

async function decodeImagePixels(
  url: string,
  targetW: number,
  targetH: number,
): Promise<Uint8ClampedArray | null> {
  if (typeof fetch !== "function" || typeof document === "undefined") return null;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const blob = await res.blob();
    const imgUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("image decode failed"));
        el.src = imgUrl;
      });
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, targetW, targetH);
      ctx.drawImage(img, 0, 0, targetW, targetH);
      return ctx.getImageData(0, 0, targetW, targetH).data;
    } finally {
      URL.revokeObjectURL(imgUrl);
    }
  } catch {
    return null;
  }
}

export class AssetPackLoader {
  private readonly baseAtlas: SpriteAtlasData;
  private activeAtlas: SpriteAtlasData;
  private mode: AssetPackMode = "builtin";
  private lastReport: PackLoadReport = {
    mode: "builtin",
    overriddenKeys: 0,
    statusMessage: "Built-In Krunked Pixel Pack active",
  };

  constructor() {
    this.baseAtlas = buildProceduralAtlas();
    this.activeAtlas = this.baseAtlas;
  }

  getAtlas(): SpriteAtlasData {
    return this.activeAtlas;
  }

  getMode(): AssetPackMode {
    return this.mode;
  }

  getReport(): PackLoadReport {
    return this.lastReport;
  }

  async setMode(mode: AssetPackMode): Promise<PackLoadReport> {
    this.mode = mode;
    if (mode === "builtin") {
      this.activeAtlas = this.baseAtlas;
      this.lastReport = {
        mode: "builtin",
        overriddenKeys: 0,
        statusMessage: "Built-In Krunked Pixel Pack active",
      };
      return this.lastReport;
    }

    // Clone built-in pixels so any missing or unreadable custom slot falls back cleanly
    const pixels = new Uint8ClampedArray(this.baseAtlas.pixels);
    let overriddenKeys = 0;

    if (typeof fetch === "function") {
      try {
        const res = await fetch("/@diver-assets/custom-pack/manifest.json", { cache: "no-store" });
        if (res.ok) {
          const parsed = (await res.json()) as CustomPackManifest;
          const sprites = parsed.sprites ?? {};
          for (const [key, relPath] of Object.entries(sprites)) {
            if (typeof relPath !== "string" || !isSafeRelativeAssetPath(relPath)) continue;
            const rects = this.baseAtlas.frames.get(key);
            if (!rects || rects.length === 0) continue;
            const first = rects[0]!;
            const stripW = first.w * rects.length;
            const decoded = await decodeImagePixels(
              `/@diver-assets/custom-pack/${relPath}`,
              stripW,
              first.h,
            );
            if (!decoded) continue;
            for (let f = 0; f < rects.length; f++) {
              const r = rects[f]!;
              for (let y = 0; y < r.h; y++) {
                const srcRow = (y * stripW + f * r.w) * 4;
                const dstRow = ((r.y + y) * this.baseAtlas.width + r.x) * 4;
                pixels.set(decoded.subarray(srcRow, srcRow + r.w * 4), dstRow);
              }
            }
            overriddenKeys += 1;
          }
        }
      } catch {
        // Silent per-key fallback to Built-In pack
      }
    }

    this.activeAtlas = {
      width: this.baseAtlas.width,
      height: this.baseAtlas.height,
      pixels,
      frames: this.baseAtlas.frames,
    };
    this.lastReport = {
      mode: "custom",
      overriddenKeys,
      statusMessage:
        overriddenKeys > 0
          ? `Custom pack loaded (${overriddenKeys} slots overridden; remainder Built-In)`
          : "Custom pack not mounted — seamless Built-In fallback active",
    };
    return this.lastReport;
  }
}

export type { AtlasFrameRect, SpriteAtlasData } from "./proceduralPack.js";
