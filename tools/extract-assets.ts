import fs from "node:fs";
import path from "node:path";
import {
  ASSET_MANIFEST,
  AUDIO_MANIFEST,
  PACK_SCHEMA_VERSION,
} from "../src/assets/manifest.js";
import {
  DEFAULT_STEAM_DIR,
  assertInsideDirectory,
  assertReadOnlySource,
  loadAddressablesCatalog,
} from "./unityfs-reader.js";

/**
 * Wave 0 scaffold for optional local Custom Pack extraction (`npm run extract`).
 *
 * Strictly read-only against the user's local Steam directory. All outputs are
 * confined to gitignored `.diver-assets/custom-pack/` so zero retail media can
 * ever enter tracked source folders or `dist/`.
 *
 * Wave 3 wires Texture2D/Sprite PNG transcoding (UnityFS v8 LZ4HC) and
 * SyncHashed RIFF/WAVE + FSB5 Vorbis decoding into this manifest contract.
 */

interface ExtractOptions {
  steamDir: string;
  outDir: string;
  apply: boolean;
}

function parseArgs(argv: string[]): ExtractOptions {
  let steamDir = process.env["DAVE_STEAM_DIR"] ?? DEFAULT_STEAM_DIR;
  let outDir = path.resolve(process.cwd(), ".diver-assets", "custom-pack");
  let apply = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--steam-dir" && next) {
      steamDir = next;
      i++;
    } else if (arg === "--out" && next) {
      outDir = path.resolve(process.cwd(), next);
      i++;
    } else if (arg === "--apply") {
      apply = true;
    }
  }
  return { steamDir, outDir, apply };
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  const allowedRoot = path.resolve(process.cwd(), ".diver-assets");
  assertReadOnlySource(opts.steamDir, opts.outDir);
  assertInsideDirectory(allowedRoot, opts.outDir);

  const catalogPath = path.join(
    opts.steamDir,
    "DaveTheDiver_Data",
    "StreamingAssets",
    "aa",
    "catalog.json",
  );
  const catalogExists = fs.existsSync(catalogPath);
  let catalogInternalIds = 0;
  let catalogEntries = 0;

  if (catalogExists) {
    const catalog = loadAddressablesCatalog(catalogPath);
    catalogInternalIds = catalog.internalIds.length;
    catalogEntries = catalog.entryCount;
  }

  const plan = {
    schemaVersion: PACK_SCHEMA_VERSION,
    mode: opts.apply ? "scaffold-apply-pending-wave3" : "dry-run",
    generatedAtIso: new Date().toISOString(),
    sourceAvailable: catalogExists,
    catalogStats: {
      internalIdCount: catalogInternalIds,
      entryCount: catalogEntries,
      bundleContainer: "UnityFS v8 (LZ4HC)",
      audioContainers: ["StreamingAssets/SyncHashed (RIFF/WAVE, OggS)", "resources.resource (FSB5 Vorbis)"],
    },
    spriteSlots: ASSET_MANIFEST.map((entry) => ({
      key: entry.key,
      category: entry.category,
      width: entry.width,
      height: entry.height,
      status: "builtin-procedural-default",
    })),
    audioSlots: AUDIO_MANIFEST.map((entry) => ({
      key: entry.key,
      bus: entry.bus,
      loop: entry.loop,
      status: "builtin-synth-default",
    })),
  };

  fs.mkdirSync(opts.outDir, { recursive: true });
  const planPath = path.join(opts.outDir, "custom-pack-plan.json");
  fs.writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf-8");

  console.log(
    `[extract-assets] Wrote Wave 0 pack plan (${ASSET_MANIFEST.length} sprite keys, ` +
      `${AUDIO_MANIFEST.length} audio keys, sourceAvailable=${catalogExists}) -> ${planPath}`,
  );
  if (opts.apply) {
    console.log(
      "[extract-assets] Full Texture2D/Sprite and FSB5/WAV extraction is staged for Wave 3; Built-In procedural pack remains active.",
    );
  }
}

main();
