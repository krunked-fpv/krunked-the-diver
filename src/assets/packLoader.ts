/**
 * Dual-pack asset manager: defaults to the shipping Built-In Original Krunked
 * Pixel Art & procedural Web Audio packs and optionally overlays user-selected
 * folder packs cached in browser IndexedDB (with Vite dev-mode
 * `/@diver-assets/custom-pack/` fallback). Missing or unreadable custom slots
 * always fall back seamlessly per key.
 */
import type { AssetPackMode } from "../contracts/index.js";
import {
  CustomPackStore,
  isSafeRelativeAssetPath,
  matchPackFilesToManifest,
  type RawPickedPackFile,
} from "./customPack.js";
import { AUDIO_KEY_SET } from "./manifest.js";
import { buildProceduralAtlas, type SpriteAtlasData } from "./proceduralPack.js";

export interface AudioDecodeContextLike {
  decodeAudioData(audioData: ArrayBuffer): Promise<AudioBuffer>;
}

interface AcquiredAudioDecoder {
  decode(bytes: ArrayBuffer): Promise<AudioBuffer | null>;
  dispose(): void;
}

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
  readonly audio?: Readonly<Record<string, string>>;
}

function wrapDecodeContext(ctx: AudioDecodeContextLike, dispose: () => void): AcquiredAudioDecoder {
  return {
    decode: async (bytes) => {
      if (bytes.byteLength === 0) return null;
      try {
        return (await ctx.decodeAudioData(bytes.slice(0))) ?? null;
      } catch {
        return null;
      }
    },
    dispose,
  };
}

function acquireAudioDecoder(
  getAudioContext?: () => AudioDecodeContextLike | null,
): AcquiredAudioDecoder | null {
  const shared = getAudioContext?.() ?? null;
  if (shared && typeof shared.decodeAudioData === "function") {
    return wrapDecodeContext(shared, () => {});
  }
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
    OfflineAudioContext?: typeof OfflineAudioContext;
    webkitOfflineAudioContext?: typeof OfflineAudioContext;
  };
  const OfflineCtor = win.OfflineAudioContext ?? win.webkitOfflineAudioContext;
  if (typeof OfflineCtor === "function") {
    try {
      const ctx = new OfflineCtor(1, 1, 44100);
      if (typeof ctx.decodeAudioData === "function") {
        return wrapDecodeContext(ctx, () => {});
      }
    } catch {
      // Fall through to temporary AudioContext
    }
  }
  const AudioCtor = win.AudioContext ?? win.webkitAudioContext;
  if (typeof AudioCtor !== "function") return null;
  try {
    const ctx = new AudioCtor();
    if (typeof ctx.decodeAudioData !== "function") {
      if (typeof ctx.close === "function") void ctx.close().catch(() => {});
      return null;
    }
    return wrapDecodeContext(ctx, () => {
      if (typeof ctx.close === "function") void ctx.close().catch(() => {});
    });
  } catch {
    return null;
  }
}

async function fetchUrlAudioBytes(url: string): Promise<ArrayBuffer | null> {
  if (typeof fetch !== "function") return null;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  }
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
  private readonly getAudioContext?: () => AudioDecodeContextLike | null;
  private activeAtlas: SpriteAtlasData;
  private activeAudio: ReadonlyMap<string, AudioBuffer> = new Map();
  private needsAudioDecodeRetry = false;
  private loadEpoch = 0;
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

  constructor(
    store: CustomPackStore = new CustomPackStore(),
    getAudioContext?: () => AudioDecodeContextLike | null,
  ) {
    this.baseAtlas = buildProceduralAtlas();
    this.store = store;
    this.getAudioContext = getAudioContext;
    this.activeAtlas = this.baseAtlas;
  }

  getAtlas(): SpriteAtlasData {
    return this.activeAtlas;
  }

  getAudioBuffers(): ReadonlyMap<string, AudioBuffer> {
    return this.activeAudio;
  }

  hasPendingAudioDecode(): boolean {
    return this.mode === "custom" && this.needsAudioDecodeRetry;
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
    const epoch = ++this.loadEpoch;
    this.needsAudioDecodeRetry = false;
    const cachedMeta = await this.store.loadMeta();
    if (epoch !== this.loadEpoch) return this.lastReport;

    const hasCachedPack = cachedMeta !== null;
    const cachedLabel = cachedMeta?.label ?? null;

    if (mode === "builtin") {
      this.mode = "builtin";
      this.hasCachedPack = hasCachedPack;
      this.cachedLabel = cachedLabel;
      this.activeAtlas = this.baseAtlas;
      this.activeAudio = new Map();
      this.needsAudioDecodeRetry = false;
      this.lastReport = {
        mode: "builtin",
        overriddenKeys: 0,
        audioKeys: 0,
        hasCachedPack,
        cachedLabel,
        statusMessage: hasCachedPack
          ? `Built-In Art active (cached: ${cachedLabel})`
          : "Built-In Krunked Pixel Pack active",
      };
      return this.lastReport;
    }

    const pixels = new Uint8ClampedArray(this.baseAtlas.pixels);
    const audioBuffers = new Map<string, AudioBuffer>();
    let overriddenKeys = 0;
    const decoderSlot: { checked: boolean; instance: AcquiredAudioDecoder | null } = {
      checked: false,
      instance: null,
    };
    let needsAudioDecodeRetry = false;

    const ensureAudioDecoder = (): AcquiredAudioDecoder | null => {
      if (!decoderSlot.checked) {
        decoderSlot.checked = true;
        decoderSlot.instance = acquireAudioDecoder(this.getAudioContext);
      }
      return decoderSlot.instance;
    };

    const cachedBundle = await this.store.loadBundle();
    if (epoch !== this.loadEpoch) return this.lastReport;

    try {
      // 1. Prefer user-picked pack persisted locally in IndexedDB
      if (cachedBundle && cachedBundle.entries.length > 0) {
        for (const entry of cachedBundle.entries) {
          if (epoch !== this.loadEpoch) return this.lastReport;
          if (entry.kind === "audio") {
            if (!AUDIO_KEY_SET.has(entry.key)) continue;
            const audioDecoder = ensureAudioDecoder();
            if (!audioDecoder) {
              needsAudioDecodeRetry = true;
              continue;
            }
            const decodedAudio = await audioDecoder.decode(entry.bytes);
            if (decodedAudio) {
              audioBuffers.set(entry.key, decodedAudio);
            }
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

      // 2. Fall back to dev-only local mount when no IndexedDB overrides decoded (Vite dev server only)
      if (
        import.meta.env?.DEV === true &&
        overriddenKeys === 0 &&
        audioBuffers.size === 0 &&
        typeof fetch === "function"
      ) {
        try {
          const res = await fetch("/@diver-assets/custom-pack/manifest.json", { cache: "no-store" });
          if (res.ok) {
            const parsed = (await res.json()) as CustomPackManifest;
            const sprites = parsed.sprites ?? {};
            for (const [key, relPath] of Object.entries(sprites)) {
              if (epoch !== this.loadEpoch) return this.lastReport;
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
            const audio = parsed.audio ?? {};
            for (const [key, relPath] of Object.entries(audio)) {
              if (epoch !== this.loadEpoch) return this.lastReport;
              if (!AUDIO_KEY_SET.has(key)) continue;
              if (typeof relPath !== "string" || !isSafeRelativeAssetPath(relPath)) continue;
              const audioDecoder = ensureAudioDecoder();
              if (!audioDecoder) {
                needsAudioDecodeRetry = true;
                break;
              }
              const bytes = await fetchUrlAudioBytes(`/@diver-assets/custom-pack/${relPath}`);
              if (!bytes) continue;
              const decodedAudio = await audioDecoder.decode(bytes);
              if (decodedAudio) {
                audioBuffers.set(key, decodedAudio);
              }
            }
          }
        } catch {
          // Silent per-key fallback to Built-In pack
        }
      }
    } finally {
      decoderSlot.instance?.dispose();
    }

    if (epoch !== this.loadEpoch) return this.lastReport;

    const audioKeys = audioBuffers.size;
    this.mode = "custom";
    this.hasCachedPack = hasCachedPack;
    this.cachedLabel = cachedLabel;
    this.activeAtlas = {
      width: this.baseAtlas.width,
      height: this.baseAtlas.height,
      pixels,
      frames: this.baseAtlas.frames,
    };
    this.activeAudio = audioBuffers;
    this.needsAudioDecodeRetry = needsAudioDecodeRetry;
    const labelSuffix = cachedLabel ? ` (${cachedLabel})` : "";
    this.lastReport = {
      mode: "custom",
      overriddenKeys,
      audioKeys,
      hasCachedPack,
      cachedLabel,
      statusMessage:
        overriddenKeys > 0 || audioKeys > 0
          ? `Custom Pack active${labelSuffix}: ${overriddenKeys} sprites, ${audioKeys} audio (rest Built-In)`
          : cachedBundle && cachedBundle.entries.length > 0
            ? `Custom Pack cached${labelSuffix} (${cachedBundle.meta.spriteCount} sprites, ${cachedBundle.meta.audioCount} audio staged; Built-In fallback active)`
            : "No Custom Pack loaded — pick a folder or use Built-In Art",
    };
    return this.lastReport;
  }
}

export type { AtlasFrameRect, SpriteAtlasData } from "./proceduralPack.js";
export type { CachedCustomPackMeta, RawPickedPackFile } from "./customPack.js";
