import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  ASSET_MANIFEST,
  AUDIO_MANIFEST,
  PACK_SCHEMA_VERSION,
} from "../../src/assets/manifest.js";

const ROOT = process.cwd();

const REQUIRED_GITIGNORE_RULES = [
  "*.md",
  "!README.md",
  "dna/",
  "export-dna.ts",
  ".diver-assets/",
  ".krunked-qa/",
  "*.pck",
  "*.pak",
  "*.bundle",
  "*.assets",
  "*.resource",
  "*.resS",
  "*.dat",
  "*.dll",
  "*.exe",
  "node_modules/",
  "dist/",
];

const FORBIDDEN_PATH_PREFIXES = [
  ".diver-assets/",
  ".krunked-qa/",
  "raw-exports/",
  "public/custom-pack/",
  "dna/",
  "scripts/verify/playtest-100.ts",
  "scripts/verify/verify-all.ts",
];

const FORBIDDEN_EXTENSIONS = new Set([
  ".pck",
  ".pak",
  ".bundle",
  ".assetbundle",
  ".assets",
  ".resource",
  ".ress",
  ".bank",
  ".fsb",
  ".dat",
  ".dll",
  ".exe",
  ".skel",
  ".unity3d",
  ".obb",
  ".bak",
]);

const FORBIDDEN_DIST_SUBSTRINGS = [
  "DaveTheDiver",
  "Dave the Diver",
  "Program Files (x86)\\\\Steam",
  "Program Files (x86)/Steam",
];

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

function fail(errors: string[]): never {
  for (const err of errors) {
    console.error(`[verify:assets] FAIL: ${err}`);
  }
  process.exit(1);
}

function listGitPaths(): string[] {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf-8" })
    .split("\0")
    .filter(Boolean);
  const staged = execFileSync("git", ["diff", "--cached", "--name-only", "-z"], {
    cwd: ROOT,
    encoding: "utf-8",
  })
    .split("\0")
    .filter(Boolean);
  return [...new Set([...tracked, ...staged])].map((p) => p.replace(/\\/g, "/"));
}

function walkFiles(dir: string, base = dir): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, base));
    } else if (entry.isFile()) {
      results.push(path.relative(base, full).replace(/\\/g, "/"));
    }
  }
  return results;
}

function main(): void {
  const errors: string[] = [];

  // 1. Validate .gitignore firewall rules
  const gitignorePath = path.join(ROOT, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    errors.push("Missing .gitignore file.");
  } else {
    const lines = new Set(
      fs
        .readFileSync(gitignorePath, "utf-8")
        .split(/\r?\n/)
        .map((l) => l.trim()),
    );
    for (const rule of REQUIRED_GITIGNORE_RULES) {
      if (!lines.has(rule)) {
        errors.push(`.gitignore is missing mandatory IP-firewall entry: "${rule}"`);
      }
    }
  }

  // 2. Scan tracked & staged git files for retail leakage or local-only docs
  const gitPaths = listGitPaths();
  for (const rel of gitPaths) {
    const lower = rel.toLowerCase();
    if (lower.endsWith(".md") && rel !== "README.md") {
      errors.push(`Non-README markdown file is tracked/staged: ${rel}`);
    }
    if (lower === "export-dna.ts" || lower.includes("oracle.json")) {
      errors.push(`Local-only artifact is tracked/staged: ${rel}`);
    }
    for (const prefix of FORBIDDEN_PATH_PREFIXES) {
      if (lower === prefix.replace(/\/$/, "") || lower.startsWith(prefix)) {
        errors.push(`Forbidden path prefix tracked/staged: ${rel}`);
      }
    }
    const ext = path.extname(lower);
    if (FORBIDDEN_EXTENSIONS.has(ext) || lower.endsWith(".skel.bytes")) {
      errors.push(`Forbidden retail/binary file tracked/staged: ${rel}`);
    }
  }

  // 3. Scan dist/ if already built
  const distDir = path.join(ROOT, "dist");
  const distFiles = walkFiles(distDir);
  for (const rel of distFiles) {
    const lower = rel.toLowerCase();
    const ext = path.extname(lower);
    if (FORBIDDEN_EXTENSIONS.has(ext) || lower.endsWith(".skel.bytes")) {
      errors.push(`Forbidden retail/binary asset inside dist/: ${rel}`);
    }
    if (lower.includes("oracle.json") || lower.startsWith("custom-pack/")) {
      errors.push(`Disallowed extraction artifact inside dist/: ${rel}`);
    }
    if (ext === ".js" || ext === ".mjs" || ext === ".html" || ext === ".json" || ext === ".css") {
      const content = fs.readFileSync(path.join(distDir, rel), "utf-8");
      for (const needle of FORBIDDEN_DIST_SUBSTRINGS) {
        if (content.includes(needle)) {
          errors.push(`Disallowed retail reference "${needle}" leaked into dist/${rel}`);
        }
      }
    }
  }

  // 4. Validate canonical sprite & audio manifests
  const spriteKeys = new Set<string>();
  for (const entry of ASSET_MANIFEST) {
    if (!KEY_PATTERN.test(entry.key)) {
      errors.push(`Invalid sprite manifest key format: "${entry.key}"`);
    }
    if (spriteKeys.has(entry.key)) {
      errors.push(`Duplicate sprite manifest key: "${entry.key}"`);
    }
    spriteKeys.add(entry.key);
    if (entry.width <= 0 || entry.height <= 0 || entry.frames <= 0) {
      errors.push(`Sprite manifest entry "${entry.key}" must have positive width/height/frames.`);
    }
  }

  const audioKeys = new Set<string>();
  for (const entry of AUDIO_MANIFEST) {
    if (!KEY_PATTERN.test(entry.key)) {
      errors.push(`Invalid audio manifest key format: "${entry.key}"`);
    }
    if (audioKeys.has(entry.key)) {
      errors.push(`Duplicate audio manifest key: "${entry.key}"`);
    }
    audioKeys.add(entry.key);
  }

  // 5. Validate optional local custom-pack-plan.json parity when present
  const planPath = path.join(ROOT, ".diver-assets", "custom-pack", "custom-pack-plan.json");
  let parityChecked = false;
  if (fs.existsSync(planPath)) {
    const plan = JSON.parse(fs.readFileSync(planPath, "utf-8")) as {
      schemaVersion?: number;
      spriteSlots?: Array<{ key: string }>;
      audioSlots?: Array<{ key: string }>;
    };
    if (plan.schemaVersion !== PACK_SCHEMA_VERSION) {
      errors.push(
        `custom-pack-plan.json schemaVersion (${String(plan.schemaVersion)}) !== PACK_SCHEMA_VERSION (${PACK_SCHEMA_VERSION})`,
      );
    }
    const planSprites = new Set((plan.spriteSlots ?? []).map((s) => s.key));
    const planAudio = new Set((plan.audioSlots ?? []).map((a) => a.key));
    for (const k of spriteKeys) {
      if (!planSprites.has(k)) errors.push(`custom-pack-plan.json missing sprite key: ${k}`);
    }
    for (const k of planSprites) {
      if (!spriteKeys.has(k)) errors.push(`custom-pack-plan.json has extra sprite key: ${k}`);
    }
    for (const k of audioKeys) {
      if (!planAudio.has(k)) errors.push(`custom-pack-plan.json missing audio key: ${k}`);
    }
    for (const k of planAudio) {
      if (!audioKeys.has(k)) errors.push(`custom-pack-plan.json has extra audio key: ${k}`);
    }
    parityChecked = true;
  }

  // 6. Verify DOM/Node purity of frozen contracts & manifest
  const pureFiles = [
    "src/contracts/index.ts",
    "src/assets/manifest.ts",
  ];
  const forbiddenPureTokens = [
    /\bfrom\s+["']node:/,
    /\bwindow\b/,
    /\bdocument\b/,
    /\bHTMLElement\b/,
    /\bWebGL2RenderingContext\b/,
    /\bCanvasRenderingContext2D\b/,
    /\bAudioContext\b/,
  ];
  for (const rel of pureFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf-8");
    const stripped = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\r\n]*/g, "");
    for (const rx of forbiddenPureTokens) {
      if (rx.test(stripped)) {
        errors.push(`Pure contract module ${rel} matched forbidden runtime token ${rx}`);
      }
    }
  }

  if (errors.length > 0) {
    fail(errors);
  }

  console.log(
    `[verify:assets] PASS — ${gitPaths.length} git paths clean, ${distFiles.length} dist files clean, ` +
      `${spriteKeys.size} sprite keys, ${audioKeys.size} audio keys` +
      `${parityChecked ? " (custom-pack plan 1:1 parity verified)" : " (no local custom-pack plan yet)"}.`,
  );
}

main();
