/**
 * Client-local Custom Pack validation, manifest/filename matching, folder
 * picker helper, and IndexedDB cache (`krunked_custom_pack_db_v1`).
 *
 * Strictly browser-local: zero network uploads, zero embedded media bytes,
 * and automatic rejection of unsafe paths or archive/binary executables.
 */
import { ASSET_KEY_SET, AUDIO_KEY_SET, PACK_SCHEMA_VERSION } from "./manifest.js";

export const CUSTOM_PACK_DB_NAME = "krunked_custom_pack_db_v1" as const;
const STORE_NAME = "pack_records";
const META_RECORD_KEY = "meta";
const ENTRIES_RECORD_KEY = "entries";

const MAX_SINGLE_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_PACK_BYTES = 64 * 1024 * 1024;
const MAX_WALK_DEPTH = 4;

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = Object.freeze({
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
});

const AUDIO_MIME_BY_EXT: Readonly<Record<string, string>> = Object.freeze({
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
});

export interface RawPickedPackFile {
  readonly relativePath: string;
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: ArrayBuffer;
}

export interface CustomPackEntry {
  readonly key: string;
  readonly kind: "sprite" | "audio";
  readonly relativePath: string;
  readonly mimeType: string;
  readonly bytes: ArrayBuffer;
}

export interface CachedCustomPackMeta {
  readonly schemaVersion: typeof PACK_SCHEMA_VERSION;
  readonly label: string;
  readonly savedAtIso: string;
  readonly spriteCount: number;
  readonly audioCount: number;
  readonly totalBytes: number;
}

export interface StoredCustomPackBundle {
  readonly meta: CachedCustomPackMeta;
  readonly entries: readonly CustomPackEntry[];
}

export interface MatchedCustomPack {
  readonly label: string;
  readonly entries: readonly CustomPackEntry[];
  readonly skippedCount: number;
  readonly totalBytes: number;
}

export interface CustomPackStorageBackend {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T): Promise<void>;
  clear(): Promise<void>;
}

interface RawPackManifest {
  readonly schemaVersion?: number;
  readonly name?: string;
  readonly sprites?: Readonly<Record<string, string>>;
  readonly audio?: Readonly<Record<string, string>>;
}

export function isSafeRelativeAssetPath(rel: string): boolean {
  if (rel.length === 0 || rel.startsWith("/") || rel.startsWith("\\")) return false;
  if (rel.includes("..") || rel.includes(":")) return false;
  return /^[A-Za-z0-9_./-]+$/.test(rel);
}

function normalizeRelativePath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

function stripTopFolderPrefix(paths: readonly string[]): string | null {
  if (paths.length === 0) return null;
  const firstSlash = paths[0]!.indexOf("/");
  if (firstSlash <= 0) return null;
  const prefix = paths[0]!.slice(0, firstSlash + 1);
  for (let i = 1; i < paths.length; i++) {
    if (!paths[i]!.startsWith(prefix)) return null;
  }
  return prefix;
}

function getExtensionLower(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  const base = slash >= 0 ? filePath.slice(slash + 1) : filePath;
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot).toLowerCase() : "";
}

function getBaseStemLower(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  const base = slash >= 0 ? filePath.slice(slash + 1) : filePath;
  const dot = base.lastIndexOf(".");
  return (dot >= 0 ? base.slice(0, dot) : base).toLowerCase();
}

/**
 * Pure matcher turning user-selected folder entries into canonical manifest-keyed
 * sprite/audio overrides while discarding unrecognized or unsafe files.
 */
export function matchPackFilesToManifest(
  rawFiles: readonly RawPickedPackFile[],
  fallbackLabel = "Custom Pack",
): MatchedCustomPack {
  const normalizedPaths = rawFiles.map((f) => normalizeRelativePath(f.relativePath || f.name));
  const sharedPrefix = stripTopFolderPrefix(normalizedPaths);
  const byRel = new Map<string, { rel: string; file: RawPickedPackFile }>();
  let skippedCount = 0;

  for (let i = 0; i < rawFiles.length; i++) {
    const file = rawFiles[i]!;
    let rel = normalizedPaths[i]!;
    if (sharedPrefix && rel.startsWith(sharedPrefix)) {
      rel = rel.slice(sharedPrefix.length);
    }
    if (!isSafeRelativeAssetPath(rel)) {
      skippedCount += 1;
      continue;
    }
    byRel.set(rel.toLowerCase(), { rel, file });
  }

  let label = fallbackLabel.trim() || "Custom Pack";
  const entriesByKey = new Map<string, CustomPackEntry>();
  let totalBytes = 0;

  const tryAdd = (kind: "sprite" | "audio", key: string, rel: string, file: RawPickedPackFile): boolean => {
    const validKey = kind === "sprite" ? ASSET_KEY_SET.has(key) : AUDIO_KEY_SET.has(key);
    if (!validKey) return false;
    const ext = getExtensionLower(rel);
    const mime = kind === "sprite" ? IMAGE_MIME_BY_EXT[ext] : AUDIO_MIME_BY_EXT[ext];
    if (!mime) return false;
    const size = file.bytes.byteLength;
    if (size <= 0 || size > MAX_SINGLE_FILE_BYTES) return false;
    const mapKey = `${kind}:${key}`;
    if (entriesByKey.has(mapKey)) return true;
    if (totalBytes + size > MAX_TOTAL_PACK_BYTES) return false;
    totalBytes += size;
    entriesByKey.set(mapKey, {
      key,
      kind,
      relativePath: rel,
      mimeType: file.mimeType || mime,
      bytes: file.bytes,
    });
    return true;
  };

  // 1. Honor explicit manifest.json mapping first when supplied
  const manifestHit = byRel.get("manifest.json");
  if (manifestHit && manifestHit.file.bytes.byteLength <= 1_048_576) {
    try {
      const text = new TextDecoder("utf-8").decode(manifestHit.file.bytes);
      const parsed = JSON.parse(text) as RawPackManifest;
      if (typeof parsed.name === "string" && parsed.name.trim().length > 0) {
        label = parsed.name.trim().slice(0, 48);
      }
      if (parsed.sprites && typeof parsed.sprites === "object") {
        for (const [key, relRaw] of Object.entries(parsed.sprites)) {
          if (typeof relRaw !== "string") continue;
          const relNorm = normalizeRelativePath(relRaw);
          if (!isSafeRelativeAssetPath(relNorm)) {
            skippedCount += 1;
            continue;
          }
          const found = byRel.get(relNorm.toLowerCase());
          if (!found || !tryAdd("sprite", key, found.rel, found.file)) {
            skippedCount += 1;
          }
        }
      }
      if (parsed.audio && typeof parsed.audio === "object") {
        for (const [key, relRaw] of Object.entries(parsed.audio)) {
          if (typeof relRaw !== "string") continue;
          const relNorm = normalizeRelativePath(relRaw);
          if (!isSafeRelativeAssetPath(relNorm)) {
            skippedCount += 1;
            continue;
          }
          const found = byRel.get(relNorm.toLowerCase());
          if (!found || !tryAdd("audio", key, found.rel, found.file)) {
            skippedCount += 1;
          }
        }
      }
    } catch {
      skippedCount += 1;
    }
  }

  // 2. Also match direct `<manifest_key>.<ext>` assets for drop-in folder convenience
  for (const [relLower, { rel, file }] of byRel.entries()) {
    if (relLower === "manifest.json" || relLower === "custom-pack-plan.json") continue;
    const stem = getBaseStemLower(rel);
    const ext = getExtensionLower(rel);
    if (ext in IMAGE_MIME_BY_EXT && ASSET_KEY_SET.has(stem)) {
      if (!entriesByKey.has(`sprite:${stem}`)) {
        if (!tryAdd("sprite", stem, rel, file)) skippedCount += 1;
      }
    } else if (ext in AUDIO_MIME_BY_EXT && AUDIO_KEY_SET.has(stem)) {
      if (!entriesByKey.has(`audio:${stem}`)) {
        if (!tryAdd("audio", stem, rel, file)) skippedCount += 1;
      }
    }
  }

  return {
    label,
    entries: [...entriesByKey.values()],
    skippedCount,
    totalBytes,
  };
}

function openCustomPackDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(CUSTOM_PACK_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function createIndexedDbPackBackend(): CustomPackStorageBackend {
  return {
    async get<T>(key: string): Promise<T | null> {
      const db = await openCustomPackDb();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, "readonly");
          const req = tx.objectStore(STORE_NAME).get(key);
          req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
          req.onerror = () => resolve(null);
          tx.oncomplete = () => db.close();
          tx.onabort = () => db.close();
        } catch {
          db.close();
          resolve(null);
        }
      });
    },
    async set<T>(key: string, value: T): Promise<void> {
      const db = await openCustomPackDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).put(value, key);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            resolve();
          };
        } catch {
          db.close();
          resolve();
        }
      });
    },
    async clear(): Promise<void> {
      const db = await openCustomPackDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).clear();
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
        } catch {
          db.close();
          resolve();
        }
      });
    },
  };
}

export class CustomPackStore {
  private readonly backend: CustomPackStorageBackend;

  constructor(backend: CustomPackStorageBackend = createIndexedDbPackBackend()) {
    this.backend = backend;
  }

  async saveMatchedPack(
    matched: MatchedCustomPack,
    savedAtIso = new Date().toISOString(),
  ): Promise<CachedCustomPackMeta> {
    let spriteCount = 0;
    let audioCount = 0;
    for (const entry of matched.entries) {
      if (entry.kind === "sprite") spriteCount += 1;
      else audioCount += 1;
    }
    const meta: CachedCustomPackMeta = {
      schemaVersion: PACK_SCHEMA_VERSION,
      label: matched.label,
      savedAtIso,
      spriteCount,
      audioCount,
      totalBytes: matched.totalBytes,
    };
    await this.backend.set(META_RECORD_KEY, meta);
    await this.backend.set(ENTRIES_RECORD_KEY, [...matched.entries]);
    return meta;
  }

  async loadMeta(): Promise<CachedCustomPackMeta | null> {
    const meta = await this.backend.get<CachedCustomPackMeta>(META_RECORD_KEY);
    if (!meta || meta.schemaVersion !== PACK_SCHEMA_VERSION) return null;
    return meta;
  }

  async loadBundle(): Promise<StoredCustomPackBundle | null> {
    const meta = await this.loadMeta();
    if (!meta) return null;
    const entries = await this.backend.get<CustomPackEntry[]>(ENTRIES_RECORD_KEY);
    if (!Array.isArray(entries)) return null;
    return { meta, entries };
  }

  async clear(): Promise<void> {
    await this.backend.clear();
  }
}

interface DirectoryHandleLike {
  readonly name: string;
  entries(): AsyncIterableIterator<[string, HandleEntryLike]>;
}

type HandleEntryLike =
  | { readonly kind: "file"; getFile(): Promise<File> }
  | { readonly kind: "directory"; readonly name: string; entries(): AsyncIterableIterator<[string, HandleEntryLike]> };

async function walkDirectoryHandle(
  dir: DirectoryHandleLike,
  prefix: string,
  depth: number,
  out: RawPickedPackFile[],
): Promise<void> {
  if (depth > MAX_WALK_DEPTH) return;
  for await (const [name, handle] of dir.entries()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === "directory") {
      await walkDirectoryHandle(handle, rel, depth + 1, out);
    } else if (handle.kind === "file") {
      const ext = getExtensionLower(name);
      const keep = name.toLowerCase() === "manifest.json" || ext in IMAGE_MIME_BY_EXT || ext in AUDIO_MIME_BY_EXT;
      if (!keep) continue;
      const file = await handle.getFile();
      if (file.size <= 0 || file.size > MAX_SINGLE_FILE_BYTES) continue;
      out.push({
        relativePath: rel,
        name: file.name,
        mimeType: file.type,
        bytes: await file.arrayBuffer(),
      });
    }
  }
}

/**
 * Prompt the user to select a local user-owned Custom Pack folder read-only.
 * Returns `null` when canceled or running outside a browser document context.
 */
export async function pickCustomPackFilesViaBrowser(): Promise<{
  label: string;
  files: RawPickedPackFile[];
} | null> {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  const picker = (window as unknown as { showDirectoryPicker?: (opts?: { mode?: string }) => Promise<DirectoryHandleLike> })
    .showDirectoryPicker;
  if (typeof picker === "function") {
    try {
      const rootHandle = await picker({ mode: "read" });
      const files: RawPickedPackFile[] = [];
      await walkDirectoryHandle(rootHandle, "", 0, files);
      return { label: rootHandle.name || "Custom Pack", files };
    } catch {
      return null;
    }
  }

  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.setAttribute("webkitdirectory", "");
    input.style.display = "none";
    let settled = false;
    const finish = (value: { label: string; files: RawPickedPackFile[] } | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(value);
    };
    input.addEventListener("change", () => {
      const list = input.files ? Array.from(input.files) : [];
      if (list.length === 0) {
        finish(null);
        return;
      }
      const firstRel = (list[0] as File & { webkitRelativePath?: string }).webkitRelativePath ?? "";
      const folderName = firstRel.includes("/") ? firstRel.split("/")[0]! : "Custom Pack";
      void Promise.all(
        list
          .filter((f) => {
            const ext = getExtensionLower(f.name);
            return (
              f.size > 0 &&
              f.size <= MAX_SINGLE_FILE_BYTES &&
              (f.name.toLowerCase() === "manifest.json" || ext in IMAGE_MIME_BY_EXT || ext in AUDIO_MIME_BY_EXT)
            );
          })
          .map(async (f) => ({
            relativePath: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
            name: f.name,
            mimeType: f.type,
            bytes: await f.arrayBuffer(),
          })),
      ).then((files) => finish({ label: folderName, files }));
    });
    input.addEventListener("cancel", () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}
