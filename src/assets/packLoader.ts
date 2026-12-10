/**
 * Dual-pack atlas manager: defaults to the shipping Built-In Original Krunked
 * Pixel Art Pack and optionally overlays user-selected folder packs cached in
 * browser IndexedDB (with Vite dev-mode `/@diver-assets/custom-pack/` fallback).
 * Missing or unreadable custom slots always fall back seamlessly per key.
 */
import type { AssetPackMode } from "../contracts/index.js";
import {
  CustomPackStore,
  isSafeRelativeAssetPath,
  matchPackFilesToManifest,
  type RawPickedPackFile,
} from "./customPack.js";
import { buildProceduralAtlas, type SpriteAtlasData } from "./proceduralPack.js";

export interface PackLoadReport {
  readonly mode: AssetPackMode;
  readonly overriddenKeys: number;
  readonly audioKeys: number;
  readonly hasCachedPack: boolean;
  readonly cachedLabel: string | null;
  readonly statusMessage: string;
}

interface CustomPackManifest {
  readonly sprites?: Readonly<Record<string, string>>;
}

async function decodeBlobPixels(
  blob: Blob,
  targetW: number,
  targetH: number,
): Promise<Uint8ClampedArray | null> {
  if (typeof document === "undefined" || typeof URL === "undefined") return null;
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
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

async function decodeUrlPixels(
  url: string,
  targetW: number,
  targetH: number,
): Promise<Uint8ClampedArray | null> {
  if (typeof fetch !== "function" || typeof document === "undefined") return null;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    return await decodeBlobPixels(await res.blob(), targetW, targetH);
  } catch {
    return null;
  }
}

function blitStripIntoAtlas(
  baseAtlas: SpriteAtlasData,
  pixels: Uint8ClampedArray,
  key: string,
  decoded: Uint8ClampedArray,
  stripW: number,
): boolean {
  const rects = baseAtlas.frames.get(key);
  if (!rects || rects.length === 0) return false;
  for (let f = 0; f < rects.length; f++) {
    const r = rects[f]!;
    for (let y = 0; y < r.h; y++) {
      const srcRow = (y * stripW + f * r.w) * 4;
      const dstRow = ((r.y + y) * baseAtlas.width + r.x) * 4;
      pixels.set(decoded.subarray(srcRow, srcRow + r.w * 4), dstRow);
    }
  }
  return true;
}

export class AssetPackLoader {
  private readonly baseAtlas: SpriteAtlasData;
  private readonly store: CustomPackStore;
  private activeAtlas: SpriteAtlasData;
  private mode: AssetPackMode = "builtin";
  private hasCachedPack = false;
  private cachedLabel: string | null = null;
  private lastReport: PackLoadReport = {
    mode: "builtin",
    overriddenKeys: 0,
    audioKeys: 0,
    hasCachedPack: false,
    cachedLabel: null,
    statusMessage: "Built-In Krunked Pixel Pack active",
  };

  constructor(store: CustomPackStore = new CustomPackStore()) {
    this.baseAtlas = buildProceduralAtlas();
    this.store = store;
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

  async refreshCachedMeta(): Promise<PackLoadReport> {
    const meta = await this.store.loadMeta();
    this.hasCachedPack = meta !== null;
    this.cachedLabel = meta?.label ?? null;
    if (this.mode === "builtin") {
      this.lastReport = {
        mode: "builtin",
        overriddenKeys: 0,
        audioKeys: 0,
        hasCachedPack: this.hasCachedPack,
        cachedLabel: this.cachedLabel,
        statusMessage: this.hasCachedPack
          ? `Built-In Art active (cached pack ready: ${this.cachedLabel})`
          : "Built-In Krunked Pixel Pack active",
      };
    }
    return this.lastReport;
  }

  async importCustomPackFiles(
    files: readonly RawPickedPackFile[],
    folderLabel = "Custom Pack",
  ): Promise<PackLoadReport> {
    const matched = matchPackFilesToManifest(files, folderLabel);
    if (matched.entries.length === 0) {
      this.lastReport = {
        ...this.lastReport,
        statusMessage: `No matching manifest sprites or audio found in "${folderLabel}" — Built-In retained`,
      };
      return this.lastReport;
    }
    const meta = await this.store.saveMatchedPack(matched);
    this.hasCachedPack = true;
    this.cachedLabel = meta.label;
    return this.setMode("custom");
  }

  async clearCustomPack(): Promise<PackLoadReport> {
    await this.store.clear();
    this.hasCachedPack = false;
    this.cachedLabel = null;
    return this.setMode("builtin");
  }

  async setMode(mode: AssetPackMode): Promise<PackLoadReport> {
    this.mode = mode;
    const cachedMeta = await this.store.loadMeta();
    this.hasCachedPack = cachedMeta !== null;
    this.cachedLabel = cachedMeta?.label ?? null;

    if (mode === "builtin") {
      this.activeAtlas = this.baseAtlas;
      this.lastReport = {
        mode: "builtin",
        overriddenKeys: 0,
        audioKeys: 0,
        hasCachedPack: this.hasCachedPack,
        cachedLabel: this.cachedLabel,
        statusMessage: this.hasCachedPack
          ? `Built-In Art active (cached: ${this.cachedLabel})`
          : "Built-In Krunked Pixel Pack active",
      };
      return this.lastReport;
    }

    const pixels = new Uint8ClampedArray(this.baseAtlas.pixels);
    let overriddenKeys = 0;
    let audioKeys = 0;

    // 1. Prefer user-picked pack persisted locally in IndexedDB
    const cachedBundle = await this.store.loadBundle();
    if (cachedBundle && cachedBundle.entries.length > 0) {
      for (const entry of cachedBundle.entries) {
        if (entry.kind === "audio") {
          audioKeys += 1;
          continue;
        }
        const rects = this.baseAtlas.frames.get(entry.key);
        if (!rects || rects.length === 0) continue;
        const first = rects[0]!;
        const stripW = first.w * rects.length;
        const blob = new Blob([entry.bytes], { type: entry.mimeType });
        const decoded = await decodeBlobPixels(blob, stripW, first.h);
        if (decoded && blitStripIntoAtlas(this.baseAtlas, pixels, entry.key, decoded, stripW)) {
          overriddenKeys += 1;
        }
      }
    }

    // 2. Fall back to dev-only local mount when no IndexedDB sprite overrides decoded
    if (overriddenKeys === 0 && typeof fetch === "function") {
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
            const decoded = await decodeUrlPixels(
              `/@diver-assets/custom-pack/${relPath}`,
              stripW,
              first.h,
            );
            if (decoded && blitStripIntoAtlas(this.baseAtlas, pixels, key, decoded, stripW)) {
              overriddenKeys += 1;
            }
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
    const labelSuffix = this.cachedLabel ? ` (${this.cachedLabel})` : "";
    this.lastReport = {
      mode: "custom",
      overriddenKeys,
      audioKeys,
      hasCachedPack: this.hasCachedPack,
      cachedLabel: this.cachedLabel,
      statusMessage:
        overriddenKeys > 0 || audioKeys > 0
          ? `Custom Pack active${labelSuffix}: ${overriddenKeys} sprites, ${audioKeys} audio (rest Built-In)`
          : cachedBundle && cachedBundle.entries.length > 0
            ? `Custom Pack cached${labelSuffix} (${cachedBundle.meta.spriteCount} sprites staged; Built-In fallback active)`
            : "No Custom Pack loaded — pick a folder or use Built-In Art",
    };
    return this.lastReport;
  }
}

export type { AtlasFrameRect, SpriteAtlasData } from "./proceduralPack.js";
export type { CachedCustomPackMeta, RawPickedPackFile } from "./customPack.js";
