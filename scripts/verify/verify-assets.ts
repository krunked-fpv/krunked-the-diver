import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ASSET_MANIFEST,
  AUDIO_MANIFEST,
  PACK_SCHEMA_VERSION,
} from "../../src/assets/manifest.js";
import { DEFAULT_STEAM_DIR } from "../../tools/unityfs-reader.js";

const ROOT = process.cwd();
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });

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

/** Strict text-source allowlist: shipping repo uses code + procedural art/audio only. */
const ALLOWED_GIT_BASENAMES = new Set([
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".nvmrc",
  "LICENSE",
]);

const ALLOWED_GIT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".html",
  ".css",
  ".glsl",
  ".vert",
  ".frag",
  ".wgsl",
  ".yml",
  ".yaml",
  ".toml",
  ".md",
]);

const ALLOWED_DIST_EXTENSIONS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".map",
]);

/** Narrow path allowlist for vetted clean-room raster PNG atlases (header/trailer + SHA-256 checked). */
const ALLOWED_ORIGINAL_PNG_GIT_PATHS = new Set(["src/assets/castSheet.png"]);
const ALLOWED_ORIGINAL_PNG_DIST_PATTERN = /^assets\/castSheet(?:-[A-Za-z0-9_-]+)?\.png$/;
const PNG_SIGNATURE: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_IEND_TRAILER: readonly number[] = [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

function isAllowedOriginalPng(normalized: string, scope: "git" | "dist"): boolean {
  return scope === "git"
    ? ALLOWED_ORIGINAL_PNG_GIT_PATHS.has(normalized)
    : ALLOWED_ORIGINAL_PNG_DIST_PATTERN.test(normalized);
}

const FORBIDDEN_TEXT_SUBSTRINGS_LOWER = [
  "davethediver",
  "dave the diver",
  "mintrocket",
  "bancho",
  "cobraship",
  "gameassembly.dll",
  "global-metadata.dat",
  "synchashed",
  "program files (x86)\\steam",
  "program files (x86)/steam",
  "gamedatasheet/",
  "fishinfodata",
  "cookstarankupcondition",
  "dataexchangeformula",
  "subequipmenttype",
];

const DATA_URI_MEDIA_PATTERN =
  /data:(?:image|audio|video|font|application\/octet-stream)\/[a-z0-9.+-]+(?:;[a-z0-9=._-]+)*;base64,[A-Za-z0-9+/=\s]{64,}/i;

const LARGE_BASE64_BLOB_PATTERN = /[A-Za-z0-9+/]{8192,}={0,2}/;
const GAMEDATASHEET_DELIMITER_PATTERN = /@\/[[{]/;

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

const ASCII_PREFIX_SIGNATURES: ReadonlyArray<readonly [string, string]> = [
  ["UnityFS", "UnityFS AssetBundle"],
  ["UnityWeb", "UnityWeb AssetBundle"],
  ["UnityRaw", "UnityRaw AssetBundle"],
  ["UnityArchive", "UnityArchive container"],
  ["FSB5", "FMOD FSB5 audio bank"],
  ["OggS", "Ogg media container"],
  ["fLaC", "FLAC audio"],
  ["ID3", "MP3 ID3 audio"],
  ["GIF87a", "GIF87a image"],
  ["GIF89a", "GIF89a image"],
  ["DDS ", "DirectDraw Surface texture"],
  ["8BPS", "Photoshop PSD image"],
  ["wOFF", "WOFF font"],
  ["wOF2", "WOFF2 font"],
  ["OTTO", "OpenType font"],
];

const BYTE_PREFIX_SIGNATURES: ReadonlyArray<readonly [readonly number[], string]> = [
  [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "PNG image"],
  [[0xff, 0xd8, 0xff], "JPEG image"],
  [[0xab, 0x4b, 0x54, 0x58, 0x20], "KTX texture"],
  [[0x13, 0xab, 0xa1, 0x5c], "ASTC texture"],
  [[0x00, 0x00, 0x01, 0x00], "ICO icon"],
  [[0x00, 0x00, 0x02, 0x00], "CUR cursor"],
  [[0x00, 0x01, 0x00, 0x00], "TrueType font"],
  [[0x00, 0x61, 0x73, 0x6d], "WebAssembly binary"],
  [[0xaf, 0x1b, 0xb1, 0xfa], "IL2CPP global-metadata.dat"],
  [[0x7f, 0x45, 0x4c, 0x46], "ELF binary"],
  [[0xfe, 0xed, 0xfa, 0xce], "Mach-O 32-bit binary"],
  [[0xce, 0xfa, 0xed, 0xfe], "Mach-O 32-bit LE binary"],
  [[0xfe, 0xed, 0xfa, 0xcf], "Mach-O 64-bit binary"],
  [[0xcf, 0xfa, 0xed, 0xfe], "Mach-O 64-bit LE binary"],
  [[0xca, 0xfe, 0xba, 0xbe], "Mach-O universal binary"],
  [[0x50, 0x4b, 0x03, 0x04], "ZIP archive"],
  [[0x50, 0x4b, 0x05, 0x06], "ZIP empty archive"],
  [[0x1f, 0x8b, 0x08], "GZIP archive"],
  [[0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], "7-Zip archive"],
  [[0x28, 0xb5, 0x2f, 0xfd], "Zstandard archive"],
  [[0x04, 0x22, 0x4d, 0x18], "LZ4 frame archive"],
];

function startsWithBytes(buf: Buffer, prefix: readonly number[]): boolean {
  if (buf.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (buf[i] !== prefix[i]) return false;
  }
  return true;
}

export function detectBinaryMagic(buf: Buffer): string | null {
  for (const [ascii, label] of ASCII_PREFIX_SIGNATURES) {
    if (buf.length >= ascii.length && buf.subarray(0, ascii.length).toString("ascii") === ascii) {
      return label;
    }
  }
  for (const [bytes, label] of BYTE_PREFIX_SIGNATURES) {
    if (startsWithBytes(buf, bytes)) {
      return label;
    }
  }
  if (buf.length >= 12) {
    const fourCc = buf.subarray(0, 4).toString("ascii");
    const subCc = buf.subarray(8, 12).toString("ascii");
    if (fourCc === "RIFF" && (subCc === "WAVE" || subCc === "WEBP" || subCc === "AVI ")) {
      return `RIFF/${subCc.trim()} media`;
    }
    if (fourCc === "FORM" && (subCc === "AIFF" || subCc === "AIFC")) {
      return `AIFF audio`;
    }
  }
  if (buf.length >= 14 && buf[0] === 0x42 && buf[1] === 0x4d && buf.readUInt32LE(2) === buf.length) {
    return "BMP image";
  }
  if (buf.length >= 64 && buf[0] === 0x4d && buf[1] === 0x5a) {
    const peOffset = buf.readUInt32LE(60);
    if (
      (peOffset + 4 <= buf.length && buf.subarray(peOffset, peOffset + 4).equals(Buffer.from("PE\0\0"))) ||
      buf.includes(0)
    ) {
      return "Windows PE/DLL executable";
    }
  }
  if (buf.length >= 4 && buf[0] === 0xff && ((buf[1] ?? 0) & 0xe0) === 0xe0 && ((buf[1] ?? 0) & 0x06) !== 0x00) {
    return "MPEG audio frame";
  }
  return null;
}

function isAllowedExtension(rel: string, scope: "git" | "dist"): boolean {
  const base = path.posix.basename(rel);
  const ext = path.posix.extname(rel.toLowerCase());
  if (scope === "git") {
    if (ext === "") return ALLOWED_GIT_BASENAMES.has(base);
    return ALLOWED_GIT_EXTENSIONS.has(ext);
  }
  return ext !== "" && ALLOWED_DIST_EXTENSIONS.has(ext);
}

function shouldScanRetailText(rel: string, scope: "git" | "dist"): boolean {
  if (scope === "dist") return true;
  if (rel.startsWith("tools/")) return false;
  if (rel === "scripts/verify/verify-assets.ts" || rel === "scripts/verify/verify-assets.test.ts") {
    return false;
  }
  return true;
}

export function inspectBufferForIpViolations(
  rel: string,
  buf: Buffer,
  scope: "git" | "dist",
): string[] {
  const normalized = rel.replace(/\\/g, "/");
  const lower = normalized.toLowerCase();
  const ext = path.posix.extname(lower);
  const errors: string[] = [];

  if (FORBIDDEN_EXTENSIONS.has(ext) || lower.endsWith(".skel.bytes")) {
    errors.push(`Forbidden retail/binary extension inside ${scope}: ${normalized}`);
    return errors;
  }
  if (isAllowedOriginalPng(normalized, scope)) {
    const validPng =
      startsWithBytes(buf, PNG_SIGNATURE) &&
      buf.length >= PNG_SIGNATURE.length + PNG_IEND_TRAILER.length &&
      startsWithBytes(buf.subarray(buf.length - PNG_IEND_TRAILER.length), PNG_IEND_TRAILER);
    if (!validPng) {
      errors.push(`Allowlisted original PNG failed header/IEND validation inside ${scope}: ${normalized}`);
    }
    return errors;
  }
  if (!isAllowedExtension(normalized, scope)) {
    errors.push(`Disallowed ${scope} file outside strict text-source allowlist: ${normalized}`);
    return errors;
  }

  const magic = detectBinaryMagic(buf);
  if (magic !== null) {
    errors.push(`Detected ${magic} header inside ${scope} file (renamed binary blocked): ${normalized}`);
    return errors;
  }
  if (buf.includes(0)) {
    errors.push(`Detected NUL byte (non-text binary payload) inside ${scope} file: ${normalized}`);
    return errors;
  }

  let text: string;
  try {
    text = UTF8_FATAL.decode(buf);
  } catch {
    errors.push(`Invalid UTF-8 payload (non-text file blocked) inside ${scope} file: ${normalized}`);
    return errors;
  }

  if (DATA_URI_MEDIA_PATTERN.test(text)) {
    errors.push(`Embedded base64 media/binary data URI blocked in ${scope} file: ${normalized}`);
  }
  if (LARGE_BASE64_BLOB_PATTERN.test(text)) {
    errors.push(`Oversized contiguous base64 payload (>=8192 chars) blocked in ${scope} file: ${normalized}`);
  }

  if (shouldScanRetailText(normalized, scope)) {
    const textLower = text.toLowerCase();
    for (const needle of FORBIDDEN_TEXT_SUBSTRINGS_LOWER) {
      if (textLower.includes(needle)) {
        errors.push(`Disallowed retail identifier "${needle}" leaked into ${scope} file: ${normalized}`);
      }
    }
    if (GAMEDATASHEET_DELIMITER_PATTERN.test(text)) {
      errors.push(`Disallowed serialized table delimiter ("@/{ " or "@/[") detected in ${scope} file: ${normalized}`);
    }
  }

  return errors;
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  const chunk = Buffer.allocUnsafe(65536);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

export interface DigestCandidate {
  label: string;
  buf: Buffer;
}

export interface ReferenceRoot {
  name: string;
  dir: string;
}

export interface DigestCheckResult {
  matches: string[];
  scannedRoots: Array<{ name: string; fileCount: number; hashedCount: number }>;
  missingRoots: string[];
}

/**
 * Size-indexed cryptographic SHA-256 comparison against read-only reference trees.
 * Avoids hashing multi-gigabyte archives unless an exact byte length matches a candidate.
 */
export function findExactDigestMatches(
  candidates: readonly DigestCandidate[],
  referenceRoots: readonly ReferenceRoot[],
): DigestCheckResult {
  const bySize = new Map<number, DigestCandidate[]>();
  const hashCache = new WeakMap<DigestCandidate, string>();

  for (const candidate of candidates) {
    if (candidate.buf.length === 0) continue;
    const bucket = bySize.get(candidate.buf.length);
    if (bucket) {
      bucket.push(candidate);
    } else {
      bySize.set(candidate.buf.length, [candidate]);
    }
  }

  const getCandidateHash = (candidate: DigestCandidate): string => {
    let digest = hashCache.get(candidate);
    if (!digest) {
      digest = sha256Buffer(candidate.buf);
      hashCache.set(candidate, digest);
    }
    return digest;
  };

  const matches: string[] = [];
  const scannedRoots: Array<{ name: string; fileCount: number; hashedCount: number }> = [];
  const missingRoots: string[] = [];

  for (const ref of referenceRoots) {
    try {
      fs.accessSync(ref.dir, fs.constants.R_OK);
    } catch {
      missingRoots.push(ref.name);
      continue;
    }

    let fileCount = 0;
    let hashedCount = 0;
    const stack: string[] = [ref.dir];

    while (stack.length > 0) {
      const current = stack.pop()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          fileCount += 1;
          let size: number;
          try {
            size = fs.statSync(full).size;
          } catch {
            continue;
          }
          const sameSize = bySize.get(size);
          if (!sameSize) continue;
          hashedCount += 1;
          const refDigest = sha256File(full);
          const relRef = path.relative(ref.dir, full).replace(/\\/g, "/");
          for (const candidate of sameSize) {
            if (getCandidateHash(candidate) === refDigest) {
              matches.push(
                `Exact SHA-256 content match (${refDigest.slice(0, 12)}...) between ${candidate.label} and ${ref.name}/${relRef}`,
              );
            }
          }
        }
      }
    }

    scannedRoots.push({ name: ref.name, fileCount, hashedCount });
  }

  return { matches, scannedRoots, missingRoots };
}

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
  const deleted = new Set(
    execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=D", "-z"], {
      cwd: ROOT,
      encoding: "utf-8",
    })
      .split("\0")
      .filter(Boolean),
  );
  const staged = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"], {
    cwd: ROOT,
    encoding: "utf-8",
  })
    .split("\0")
    .filter(Boolean);
  return [...new Set([...tracked.filter((p) => !deleted.has(p)), ...staged])].map((p) =>
    p.replace(/\\/g, "/"),
  );
}

/** Reads exact staged/tracked blob bytes from the git index in a single invocation. */
function readGitIndexBlobs(relPaths: readonly string[]): Map<string, Buffer> {
  const result = new Map<string, Buffer>();
  if (relPaths.length === 0) return result;

  const input = relPaths.map((p) => `:${p}\n`).join("");
  const out = execFileSync("git", ["cat-file", "--batch"], {
    cwd: ROOT,
    input,
    maxBuffer: 128 * 1024 * 1024,
  });

  let offset = 0;
  for (const rel of relPaths) {
    const nl = out.indexOf(0x0a, offset);
    if (nl < 0) {
      throw new Error(`Unexpected end of git cat-file --batch output while reading ${rel}`);
    }
    const header = out.subarray(offset, nl).toString("utf-8").replace(/\r$/, "");
    offset = nl + 1;
    if (header.endsWith(" missing")) {
      continue;
    }
    const parts = header.split(" ");
    const size = Number(parts[2]);
    if (!Number.isFinite(size) || size < 0 || offset + size > out.length) {
      throw new Error(`Invalid git cat-file header "${header}" for ${rel}`);
    }
    result.set(rel, out.subarray(offset, offset + size));
    offset += size + 1; // trailing LF delimiter emitted by git cat-file --batch
  }
  return result;
}

function walkFiles(dir: string, base = dir): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, base));
    } else if (entry.isFile()) {
      results.push(path.relative(base, full).replace(/\\/g, "/"));
    }
  }
  return results;
}

function parseCliArgs(argv: readonly string[]): { steamDir: string; requireRetailCheck: boolean } {
  let steamDir = process.env["DAVE_STEAM_DIR"] ?? DEFAULT_STEAM_DIR;
  let requireRetailCheck = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--steam-dir" && next) {
      steamDir = next;
      i++;
    } else if (arg === "--require-retail-check") {
      requireRetailCheck = true;
    }
  }
  return { steamDir, requireRetailCheck };
}

function main(): void {
  const { steamDir, requireRetailCheck } = parseCliArgs(process.argv.slice(2));
  const errors: string[] = [];
  const digestCandidates: DigestCandidate[] = [];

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

  // 2. Scan tracked & staged git index blobs (plus modified working-tree contents)
  const gitPaths = listGitPaths();
  const indexBlobs = readGitIndexBlobs(gitPaths);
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

    const indexBuf = indexBlobs.get(rel);
    if (indexBuf) {
      errors.push(...inspectBufferForIpViolations(rel, indexBuf, "git"));
      digestCandidates.push({ label: `git-index:${rel}`, buf: indexBuf });
    }
    const diskPath = path.join(ROOT, rel);
    if (fs.existsSync(diskPath) && fs.statSync(diskPath).isFile()) {
      const diskBuf = fs.readFileSync(diskPath);
      if (!indexBuf || !diskBuf.equals(indexBuf)) {
        errors.push(...inspectBufferForIpViolations(rel, diskBuf, "git"));
        digestCandidates.push({ label: `worktree:${rel}`, buf: diskBuf });
      }
    }
  }

  // 3. Scan dist/ with identical allowlist, magic-byte, UTF-8, base64, and retail-text checks
  const distDir = path.join(ROOT, "dist");
  const distExists = fs.existsSync(distDir);
  const distFiles = distExists ? walkFiles(distDir) : [];
  for (const rel of distFiles) {
    const lower = rel.toLowerCase();
    if (lower.includes("oracle.json") || lower.startsWith("custom-pack/")) {
      errors.push(`Disallowed extraction artifact inside dist/: ${rel}`);
      continue;
    }
    const buf = fs.readFileSync(path.join(distDir, rel));
    errors.push(...inspectBufferForIpViolations(rel, buf, "dist"));
    digestCandidates.push({ label: `dist:${rel}`, buf });
  }

  // 4. Size-indexed SHA-256 content cross-check against local extraction dir and Steam install
  const digestCheck = findExactDigestMatches(digestCandidates, [
    { name: ".diver-assets", dir: path.join(ROOT, ".diver-assets") },
    { name: "retail-install", dir: steamDir },
  ]);
  errors.push(...digestCheck.matches);
  if (requireRetailCheck && digestCheck.missingRoots.includes("retail-install")) {
    errors.push(`--require-retail-check specified, but retail install is inaccessible at: ${steamDir}`);
  }

  // 5. Validate canonical sprite & audio manifests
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

  // 6. Validate optional local custom-pack-plan.json parity when present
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

  // 7. Verify DOM/Node purity and zero-import boundary isolation of frozen contract modules
  const pureFiles = ["src/contracts/index.ts", "src/assets/manifest.ts"];
  const forbiddenPureTokens = [
    /\bimport\s+(?:type\s+)?[\s\S]*?\bfrom\s+["']/,
    /\bexport\s+(?:type\s+)?[\s\S]*?\bfrom\s+["']/,
    /\bimport\s*\(/,
    /\brequire\s*\(/,
    /\bwindow\b/,
    /\bdocument\b/,
    /\bHTMLElement\b/,
    /\bWebGL2RenderingContext\b/,
    /\bCanvasRenderingContext2D\b/,
    /\bAudioContext\b/,
  ];
  for (const rel of pureFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf-8");
    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\r\n]*/g, "");
    for (const rx of forbiddenPureTokens) {
      if (rx.test(stripped)) {
        errors.push(`Pure contract module ${rel} violated purity/import boundary (${rx})`);
      }
    }
  }

  if (errors.length > 0) {
    fail(errors);
  }

  const distSummary = distExists
    ? `${distFiles.length} dist files content-verified`
    : "dist/ absent (run npm run build to verify bundle output)";
  const digestSummary = [
    ...digestCheck.scannedRoots.map(
      (r) => `${r.name}: ${r.fileCount} files size-indexed / ${r.hashedCount} SHA-256 compared`,
    ),
    ...digestCheck.missingRoots.map((name) => `${name}: unavailable (skipped)`),
  ].join("; ");

  console.log(
    `[verify:assets] PASS — ${gitPaths.length} git blobs content-verified, ${distSummary}, ` +
      `digests [${digestSummary}], ${spriteKeys.size} sprite keys, ${audioKeys.size} audio keys` +
      `${parityChecked ? " (custom-pack plan 1:1 parity verified)" : " (no local custom-pack plan yet)"}.`,
  );
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main();
}
