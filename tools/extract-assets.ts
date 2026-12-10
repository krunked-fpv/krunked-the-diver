import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  ASSET_MANIFEST,
  AUDIO_MANIFEST,
  PACK_SCHEMA_VERSION,
} from "../src/assets/manifest.js";
import {
  DEFAULT_STEAM_DIR,
  assertInsideDirectory,
  assertReadOnlySource,
  decodeTypeTreeObject,
  loadAddressablesCatalog,
  parseSerializedFile,
  readUnityFsBundle,
} from "./unityfs-reader.js";

/**
 * Local user-owned Custom Pack extractor (`npm run extract [-- --apply]`).
 *
 * Strictly read-only against the user's local Steam directory or `--source-folder`.
 * All generated outputs are confined to gitignored `.diver-assets/custom-pack/` so
 * zero retail media can ever enter tracked source folders or `dist/`.
 *
 * Outputs:
 *   - `.diver-assets/custom-pack/custom-pack-plan.json` (1:1 manifest parity plan)
 *   - `.diver-assets/custom-pack/manifest.json` (written on `--apply`, compatible with
 *     both Vite dev mode and the Title screen LOAD CUSTOM PACK folder picker)
 *   - `.diver-assets/custom-pack/sprites/<key>.png` (uncompressed Unity Texture2D or folder images)
 *   - `.diver-assets/custom-pack/audio/<key>.(wav|ogg)` (RIFF/WAVE or OggS audio clips)
 */

const UNITY_CLASS_TEXTURE2D = 28;
const ALLOWED_IMAGE_EXTS = new Set([".png", ".webp", ".jpg", ".jpeg"]);
const ALLOWED_AUDIO_EXTS = new Set([".wav", ".ogg", ".mp3"]);

interface ExtractOptions {
  steamDir: string;
  sourceFolder: string | null;
  outDir: string;
  apply: boolean;
  maxBundles: number;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBytes, data, crcBuf]);
}

/** Zero-dependency RGBA8888 PNG encoder for extracted Unity Texture2D assets. */
function encodeRgbaToPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

/** Convert common uncompressed Unity TextureFormat payloads (bottom-up) into top-down RGBA8. */
function decodeUncompressedUnityTexture(
  width: number,
  height: number,
  textureFormat: number,
  src: Uint8Array,
): Uint8Array | null {
  if (width <= 0 || height <= 0 || width > 2048 || height > 2048) return null;
  const pixelCount = width * height;
  const out = new Uint8Array(pixelCount * 4);
  const writePixel = (x: number, yBottom: number, r: number, g: number, b: number, a: number) => {
    const dst = ((height - 1 - yBottom) * width + x) * 4;
    out[dst] = r;
    out[dst + 1] = g;
    out[dst + 2] = b;
    out[dst + 3] = a;
  };

  if (textureFormat === 4 && src.length >= pixelCount * 4) {
    // RGBA32
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        writePixel(x, y, src[i]!, src[i + 1]!, src[i + 2]!, src[i + 3]!);
      }
    }
    return out;
  }
  if (textureFormat === 5 && src.length >= pixelCount * 4) {
    // ARGB32
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        writePixel(x, y, src[i + 1]!, src[i + 2]!, src[i + 3]!, src[i]!);
      }
    }
    return out;
  }
  if (textureFormat === 14 && src.length >= pixelCount * 4) {
    // BGRA32
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        writePixel(x, y, src[i + 2]!, src[i + 1]!, src[i]!, src[i + 3]!);
      }
    }
    return out;
  }
  if (textureFormat === 3 && src.length >= pixelCount * 3) {
    // RGB24
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3;
        writePixel(x, y, src[i]!, src[i + 1]!, src[i + 2]!, 255);
      }
    }
    return out;
  }
  if ((textureFormat === 1 || textureFormat === 63) && src.length >= pixelCount) {
    // Alpha8 / R8
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const v = src[y * width + x]!;
        writePixel(x, y, 255, 255, 255, v);
      }
    }
    return out;
  }
  return null;
}

function tokenizeKey(key: string): string[] {
  return key
    .toLowerCase()
    .split("_")
    .filter((tok) => tok.length >= 3 && tok !== "fish" && tok !== "tile" && tok !== "prop" && tok !== "sfx" && tok !== "bgm" && tok !== "amb");
}

function matchManifestKeyByName(assetName: string, keys: readonly { key: string }[]): string | null {
  const lower = assetName.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  for (const entry of keys) {
    if (lower === entry.key) return entry.key;
  }
  for (const entry of keys) {
    const tokens = tokenizeKey(entry.key);
    if (tokens.length >= 2 && tokens.every((t) => lower.includes(t))) {
      return entry.key;
    }
  }
  return null;
}

function detectAudioContainerExt(buf: Buffer): ".wav" | ".ogg" | null {
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WAVE") {
    return ".wav";
  }
  if (buf.length >= 4 && buf.subarray(0, 4).toString("ascii") === "OggS") {
    return ".ogg";
  }
  return null;
}

function walkReadOnly(dir: string, maxFiles: number, out: string[] = []): string[] {
  if (!fs.existsSync(dir) || out.length >= maxFiles) return out;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= maxFiles) break;
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkReadOnly(full, maxFiles, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function toUint8Array(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return raw;
  if (Array.isArray(raw) && raw.every((n) => typeof n === "number")) {
    return Uint8Array.from(raw);
  }
  return null;
}

function extractFromSourceFolder(
  sourceFolder: string,
  outDir: string,
  apply: boolean,
): { sprites: Record<string, string>; audio: Record<string, string>; scanned: number } {
  const sprites: Record<string, string> = {};
  const audio: Record<string, string> = {};
  const files = walkReadOnly(sourceFolder, 4000);
  const spriteDir = path.join(outDir, "sprites");
  const audioDir = path.join(outDir, "audio");
  if (apply) {
    fs.mkdirSync(spriteDir, { recursive: true });
    fs.mkdirSync(audioDir, { recursive: true });
  }
  for (const full of files) {
    const ext = path.extname(full).toLowerCase();
    const stem = path.basename(full, ext);
    if (ALLOWED_IMAGE_EXTS.has(ext)) {
      const key = matchManifestKeyByName(stem, ASSET_MANIFEST);
      if (key && !sprites[key]) {
        const rel = `sprites/${key}${ext}`;
        if (apply) fs.copyFileSync(full, path.join(outDir, rel));
        sprites[key] = rel;
      }
    } else if (ALLOWED_AUDIO_EXTS.has(ext)) {
      const key = matchManifestKeyByName(stem, AUDIO_MANIFEST);
      if (key && !audio[key]) {
        const rel = `audio/${key}${ext}`;
        if (apply) fs.copyFileSync(full, path.join(outDir, rel));
        audio[key] = rel;
      }
    }
  }
  return { sprites, audio, scanned: files.length };
}

function extractFromSteamInstall(
  steamDir: string,
  outDir: string,
  apply: boolean,
  maxBundles: number,
): {
  catalogExists: boolean;
  catalogInternalIds: number;
  catalogEntries: number;
  bundlesScanned: number;
  texturesDecoded: number;
  sprites: Record<string, string>;
  audio: Record<string, string>;
} {
  const dataDir = path.join(steamDir, "DaveTheDiver_Data");
  const catalogPath = path.join(dataDir, "StreamingAssets", "aa", "catalog.json");
  const catalogExists = fs.existsSync(catalogPath);
  let catalogInternalIds = 0;
  let catalogEntries = 0;

  if (catalogExists) {
    const catalog = loadAddressablesCatalog(catalogPath);
    catalogInternalIds = catalog.internalIds.length;
    catalogEntries = catalog.entryCount;
  }

  const sprites: Record<string, string> = {};
  const audio: Record<string, string> = {};
  let bundlesScanned = 0;
  let texturesDecoded = 0;

  if (!apply || !catalogExists) {
    return { catalogExists, catalogInternalIds, catalogEntries, bundlesScanned, texturesDecoded, sprites, audio };
  }

  const spriteDir = path.join(outDir, "sprites");
  const audioDir = path.join(outDir, "audio");
  fs.mkdirSync(spriteDir, { recursive: true });
  fs.mkdirSync(audioDir, { recursive: true });

  // 1. Extract matching uncompressed UnityFS Texture2D assets
  const bundleRoot = path.join(dataDir, "StreamingAssets", "aa", "StandaloneWindows64");
  const bundleFiles = walkReadOnly(bundleRoot, maxBundles).filter((f) => f.toLowerCase().endsWith(".bundle"));
  for (const bundlePath of bundleFiles) {
    if (Object.keys(sprites).length >= ASSET_MANIFEST.length) break;
    bundlesScanned += 1;
    let nodes: Map<string, Uint8Array>;
    try {
      nodes = readUnityFsBundle(bundlePath);
    } catch {
      continue;
    }
    const resBuffers = new Map<string, Uint8Array>();
    for (const [nodeName, bytes] of nodes.entries()) {
      if (nodeName.endsWith(".resS")) resBuffers.set(path.posix.basename(nodeName), bytes);
    }
    for (const [nodeName, bytes] of nodes.entries()) {
      if (nodeName.endsWith(".resS") || nodeName.endsWith(".resource")) continue;
      let sf;
      try {
        sf = parseSerializedFile(bytes);
      } catch {
        continue;
      }
      for (const obj of sf.objects) {
        if (obj.classId !== UNITY_CLASS_TEXTURE2D || !obj.typeTree) continue;
        let decoded: Record<string, unknown>;
        try {
          decoded = decodeTypeTreeObject(obj.typeTree, obj.bytes, sf.littleEndian);
        } catch {
          continue;
        }
        const texName = typeof decoded["m_Name"] === "string" ? decoded["m_Name"] : "";
        const slotKey = matchManifestKeyByName(texName, ASSET_MANIFEST);
        if (!slotKey || sprites[slotKey]) continue;

        const width = Number(decoded["m_Width"] ?? 0);
        const height = Number(decoded["m_Height"] ?? 0);
        const fmt = Number(decoded["m_TextureFormat"] ?? 0);
        let rawPixels = toUint8Array(decoded["image data"]);
        if (!rawPixels || rawPixels.length === 0) {
          const stream = decoded["m_StreamData"] as Record<string, unknown> | undefined;
          const streamPath = typeof stream?.["path"] === "string" ? path.posix.basename(stream["path"]) : "";
          const offset = Number(stream?.["offset"] ?? 0);
          const size = Number(stream?.["size"] ?? 0);
          const backing = resBuffers.get(streamPath);
          if (backing && size > 0 && offset >= 0 && offset + size <= backing.length) {
            rawPixels = backing.subarray(offset, offset + size);
          }
        }
        if (!rawPixels || rawPixels.length === 0) continue;
        const rgba = decodeUncompressedUnityTexture(width, height, fmt, rawPixels);
        if (!rgba) continue;
        const rel = `sprites/${slotKey}.png`;
        fs.writeFileSync(path.join(outDir, rel), encodeRgbaToPng(width, height, rgba));
        sprites[slotKey] = rel;
        texturesDecoded += 1;
      }
    }
  }

  // 2. Copy matching decoded RIFF/WAVE and OggS audio blobs from StreamingAssets/SyncHashed
  const syncAudioDir = path.join(dataDir, "StreamingAssets", "SyncHashed");
  const audioCandidates = walkReadOnly(syncAudioDir, 2500);
  for (const audioPath of audioCandidates) {
    if (Object.keys(audio).length >= AUDIO_MANIFEST.length) break;
    const key = matchManifestKeyByName(path.basename(audioPath, path.extname(audioPath)), AUDIO_MANIFEST);
    if (!key || audio[key]) continue;
    try {
      const fd = fs.openSync(audioPath, "r");
      const header = Buffer.alloc(12);
      fs.readSync(fd, header, 0, 12, 0);
      fs.closeSync(fd);
      const ext = detectAudioContainerExt(header);
      if (!ext) continue;
      const rel = `audio/${key}${ext}`;
      fs.copyFileSync(audioPath, path.join(outDir, rel));
      audio[key] = rel;
    } catch {
      continue;
    }
  }

  return { catalogExists, catalogInternalIds, catalogEntries, bundlesScanned, texturesDecoded, sprites, audio };
}

function parseArgs(argv: string[]): ExtractOptions {
  let steamDir = process.env["DAVE_STEAM_DIR"] ?? DEFAULT_STEAM_DIR;
  let sourceFolder: string | null = null;
  let outDir = path.resolve(process.cwd(), ".diver-assets", "custom-pack");
  let apply = false;
  let maxBundles = 200;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--steam-dir" && next) {
      steamDir = next;
      i++;
    } else if (arg === "--source-folder" && next) {
      sourceFolder = path.resolve(process.cwd(), next);
      i++;
    } else if (arg === "--out" && next) {
      outDir = path.resolve(process.cwd(), next);
      i++;
    } else if (arg === "--max-bundles" && next) {
      const parsed = Number(next);
      if (Number.isFinite(parsed) && parsed > 0) maxBundles = Math.min(2000, Math.floor(parsed));
      i++;
    } else if (arg === "--apply") {
      apply = true;
    }
  }
  return { steamDir, sourceFolder, outDir, apply, maxBundles };
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  const allowedRoot = path.resolve(process.cwd(), ".diver-assets");
  assertReadOnlySource(opts.steamDir, opts.outDir);
  if (opts.sourceFolder) {
    assertReadOnlySource(opts.sourceFolder, opts.outDir);
  }
  assertInsideDirectory(allowedRoot, opts.outDir);
  fs.mkdirSync(opts.outDir, { recursive: true });

  const folderResult = opts.sourceFolder
    ? extractFromSourceFolder(opts.sourceFolder, opts.outDir, opts.apply)
    : null;
  const steamResult = folderResult
    ? null
    : extractFromSteamInstall(opts.steamDir, opts.outDir, opts.apply, opts.maxBundles);

  const sprites = folderResult ? folderResult.sprites : steamResult!.sprites;
  const audio = folderResult ? folderResult.audio : steamResult!.audio;
  const sourceAvailable = folderResult ? fs.existsSync(opts.sourceFolder!) : steamResult!.catalogExists;
  const generatedAtIso = new Date().toISOString();

  const plan = {
    schemaVersion: PACK_SCHEMA_VERSION,
    mode: opts.apply ? "applied" : "dry-run",
    sourceKind: folderResult ? "source-folder" : "steam-install",
    generatedAtIso,
    sourceAvailable,
    catalogStats: steamResult
      ? {
          internalIdCount: steamResult.catalogInternalIds,
          entryCount: steamResult.catalogEntries,
          bundlesScanned: steamResult.bundlesScanned,
          texturesDecoded: steamResult.texturesDecoded,
          bundleContainer: "UnityFS v8 (LZ4HC)",
          audioContainers: ["StreamingAssets/SyncHashed (RIFF/WAVE, OggS)"],
        }
      : {
          scannedFiles: folderResult!.scanned,
          matchedSprites: Object.keys(sprites).length,
          matchedAudio: Object.keys(audio).length,
        },
    spriteSlots: ASSET_MANIFEST.map((entry) => ({
      key: entry.key,
      category: entry.category,
      width: entry.width,
      height: entry.height,
      status: sprites[entry.key] ? `extracted:${sprites[entry.key]}` : "builtin-procedural-default",
    })),
    audioSlots: AUDIO_MANIFEST.map((entry) => ({
      key: entry.key,
      bus: entry.bus,
      loop: entry.loop,
      status: audio[entry.key] ? `extracted:${audio[entry.key]}` : "builtin-synth-default",
    })),
  };

  const planPath = path.join(opts.outDir, "custom-pack-plan.json");
  fs.writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf-8");

  if (opts.apply) {
    const manifest = {
      schemaVersion: PACK_SCHEMA_VERSION,
      name: folderResult ? path.basename(opts.sourceFolder!) : "Local Extracted Pack",
      generatedAtIso,
      sprites,
      audio,
    };
    const manifestPath = path.join(opts.outDir, "manifest.json");
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
    console.log(
      `[extract-assets] Applied custom pack (${Object.keys(sprites).length}/${ASSET_MANIFEST.length} sprites, ` +
        `${Object.keys(audio).length}/${AUDIO_MANIFEST.length} audio, sourceAvailable=${sourceAvailable}) -> ${manifestPath}`,
    );
  } else {
    console.log(
      `[extract-assets] Dry-run pack plan written (${ASSET_MANIFEST.length} sprite keys, ` +
        `${AUDIO_MANIFEST.length} audio keys, sourceAvailable=${sourceAvailable}) -> ${planPath}`,
    );
  }
}

main();
