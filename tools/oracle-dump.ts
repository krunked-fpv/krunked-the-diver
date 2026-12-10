import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_STEAM_DIR,
  assertInsideDirectory,
  assertReadOnlySource,
  decodeTextAsset,
  decodeTypeTreeObject,
  loadAddressablesCatalog,
  parseSerializedFile,
  readUnityFsBundle,
  readUnityFsHeaderAndNodes,
  type SerializedFile,
} from "./unityfs-reader.js";

type ProvenanceTag = "extracted" | "measured" | "estimated" | "design";

interface TaggedValue<T> {
  value: T;
  source: ProvenanceTag;
  origin: string;
}

const tag = <T>(value: T, source: ProvenanceTag, origin: string): TaggedValue<T> => ({
  value,
  source,
  origin,
});

function requireNumber(raw: unknown, label: string): number {
  if (raw === undefined || raw === null || raw === "") {
    throw new Error(`Missing extracted numeric field: ${label}`);
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`Non-finite extracted numeric field ${label}: ${String(raw)}`);
  }
  return n;
}

function requireString(raw: unknown, label: string): string {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error(`Missing extracted string field: ${label}`);
  }
  return raw;
}

function countProvenanceTags(root: unknown): Record<ProvenanceTag, number> {
  const counts: Record<ProvenanceTag, number> = {
    extracted: 0,
    measured: 0,
    estimated: 0,
    design: 0,
  };
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    if (Array.isArray(cur)) {
      for (const item of cur) stack.push(item);
      continue;
    }
    const rec = cur as Record<string, unknown>;
    const src = rec["source"];
    if (src === "extracted" || src === "measured" || src === "estimated" || src === "design") {
      counts[src] += 1;
    }
    for (const [k, v] of Object.entries(rec)) {
      if (k !== "provenanceLegend" && k !== "provenanceSummary") {
        stack.push(v);
      }
    }
  }
  return counts;
}

function parseArgs(argv: string[]): { steamDir: string; outPath: string } {
  let steamDir = process.env["DAVE_STEAM_DIR"] ?? DEFAULT_STEAM_DIR;
  let outPath = path.resolve(process.cwd(), ".diver-assets", "oracle.json");
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--steam-dir" && next) {
      steamDir = next;
      i++;
    } else if (arg === "--out" && next) {
      outPath = path.resolve(process.cwd(), next);
      i++;
    }
  }
  return { steamDir, outPath };
}

function readBootConfig(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = fs.readFileSync(filePath, "utf-8").split(/\r?\n/);
  for (const line of lines) {
    const idx = line.indexOf("=");
    if (idx > 0) {
      out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
  }
  return out;
}

function countMarker(filePath: string, marker: string): { sizeBytes: number; count: number } {
  const buf = fs.readFileSync(filePath);
  const needle = Buffer.from(marker, "ascii");
  let count = 0;
  let idx = 0;
  while (idx <= buf.length - needle.length) {
    const found = buf.indexOf(needle, idx);
    if (found < 0) break;
    count++;
    idx = found + needle.length;
  }
  return { sizeBytes: buf.length, count };
}

function auditSyncHashed(dirPath: string): {
  totalFiles: number;
  totalBytes: number;
  formats: Record<string, { files: number; bytes: number }>;
} {
  const files = fs.readdirSync(dirPath);
  const formats: Record<string, { files: number; bytes: number }> = {};
  let totalBytes = 0;
  const hdr = Buffer.alloc(16);

  for (const name of files) {
    const full = path.join(dirPath, name);
    const fd = fs.openSync(full, "r");
    try {
      const sz = fs.fstatSync(fd).size;
      totalBytes += sz;
      fs.readSync(fd, hdr, 0, 16, 0);
      let kind = "unknown";
      if (hdr.subarray(0, 4).toString("ascii") === "RIFF" && hdr.subarray(8, 12).toString("ascii") === "WAVE") {
        kind = "RIFF/WAVE";
      } else if (hdr.subarray(0, 4).toString("ascii") === "OggS") {
        kind = "OggS";
      } else if (hdr.subarray(0, 4).toString("ascii") === "FSB5") {
        kind = "FSB5";
      }
      const bucket = formats[kind] ?? { files: 0, bytes: 0 };
      bucket.files += 1;
      bucket.bytes += sz;
      formats[kind] = bucket;
    } finally {
      fs.closeSync(fd);
    }
  }
  return { totalFiles: files.length, totalBytes, formats };
}

function inspectIl2CppMetadata(metaPath: string): {
  sizeBytes: number;
  magicHex: string;
  version: number;
  encrypted: boolean;
  stringLiteralCount: number;
  stringIdentifierCount: number;
} {
  const buf = fs.readFileSync(metaPath);
  const magic = buf.readUInt32LE(0);
  const version = buf.readInt32LE(4);
  const stringLiteralSize = buf.readUInt32LE(12);
  const stringOffset = buf.readUInt32LE(24);
  const stringSize = buf.readUInt32LE(28);
  let stringIdentifierCount = 0;
  for (let i = stringOffset; i < stringOffset + stringSize; i++) {
    if (buf[i] === 0) stringIdentifierCount++;
  }
  return {
    sizeBytes: buf.length,
    magicHex: `0x${magic.toString(16)}`,
    version,
    encrypted: magic !== 0xfab11baf,
    stringLiteralCount: Math.floor(stringLiteralSize / 8),
    stringIdentifierCount,
  };
}

function readGlobalGameManagers(ggmPath: string) {
  const raw = fs.readFileSync(ggmPath);
  const sf = parseSerializedFile(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  const byClass = (cid: number) => sf.objects.find((o) => o.classId === cid);

  const tmBytes = byClass(5)?.bytes;
  let timeManager: Record<string, unknown> = {};
  if (tmBytes) {
    const dv = new DataView(tmBytes.buffer, tmBytes.byteOffset, tmBytes.byteLength);
    const count = Number(dv.getBigInt64(0, true));
    const rateNum = dv.getUint32(8, true);
    const rateDen = dv.getUint32(12, true);
    const exactSeconds = rateDen > 0 ? (count * rateNum) / rateDen : 0;
    const nominalHz = exactSeconds > 0 ? Math.round(1 / exactSeconds) : 0;
    timeManager = {
      rationalCount: count,
      rationalNumerator: rateNum,
      rationalDenominator: rateDen,
      fixedDeltaTimeExactSec: Number(exactSeconds.toFixed(9)),
      fixedDeltaTimeNominalSec: nominalHz > 0 ? 1 / nominalHz : 0,
      tickRateHz: nominalHz,
      maxAllowedTimestepSec: Number(dv.getFloat32(16, true).toFixed(4)),
      timeScale: dv.getFloat32(20, true),
      maxParticleTimestepSec: Number(dv.getFloat32(24, true).toFixed(4)),
    };
  }

  const audioBytes = byClass(11)?.bytes;
  let audioManager: Record<string, unknown> = {};
  if (audioBytes) {
    const dv = new DataView(audioBytes.buffer, audioBytes.byteOffset, audioBytes.byteLength);
    audioManager = {
      volume: dv.getFloat32(0, true),
      rolloffScale: dv.getFloat32(4, true),
      dopplerFactor: dv.getFloat32(8, true),
      defaultSpeakerMode: dv.getInt32(12, true),
      sampleRate: dv.getInt32(16, true),
      dspBufferSize: dv.getInt32(20, true),
      virtualVoiceCount: dv.getInt32(24, true),
      realVoiceCount: dv.getInt32(28, true),
    };
  }

  const p2dBytes = byClass(19)?.bytes;
  let physics2DGravity = { x: 0, y: 0 };
  if (p2dBytes) {
    const dv = new DataView(p2dBytes.buffer, p2dBytes.byteOffset, p2dBytes.byteLength);
    physics2DGravity = {
      x: Number(dv.getFloat32(0, true).toFixed(4)),
      y: Number(dv.getFloat32(4, true).toFixed(4)),
    };
  }

  const p3dBytes = byClass(55)?.bytes;
  let physics3DGravity = { x: 0, y: 0, z: 0 };
  if (p3dBytes) {
    const dv = new DataView(p3dBytes.buffer, p3dBytes.byteOffset, p3dBytes.byteLength);
    physics3DGravity = {
      x: Number(dv.getFloat32(0, true).toFixed(4)),
      y: Number(dv.getFloat32(4, true).toFixed(4)),
      z: Number(dv.getFloat32(8, true).toFixed(4)),
    };
  }

  const bsBytes = byClass(141)?.bytes;
  const buildScenes: string[] = [];
  if (bsBytes) {
    const dv = new DataView(bsBytes.buffer, bsBytes.byteOffset, bsBytes.byteLength);
    const sc = dv.getUint32(0, true);
    let p = 4;
    for (let i = 0; i < sc; i++) {
      const len = dv.getUint32(p, true);
      p += 4;
      buildScenes.push(Buffer.from(bsBytes.subarray(p, p + len)).toString("utf-8"));
      p = (p + len + 3) & ~3;
    }
  }

  return {
    unityVersion: sf.unityVersion,
    serializedFileVersion: sf.version,
    targetPlatform: sf.targetPlatform,
    timeManager,
    audioManager,
    physics2DGravity,
    physics3DGravity,
    buildScenes,
  };
}

function loadPrimarySerialized(bundlePath: string, readExternals = false): SerializedFile {
  const nodes = readUnityFsBundle(bundlePath);
  let bestBlob: Uint8Array | null = null;
  for (const [name, blob] of nodes) {
    if (name.endsWith(".resS") || name.endsWith(".resource")) continue;
    if (!bestBlob || blob.byteLength > bestBlob.byteLength) {
      bestBlob = blob;
    }
  }
  if (!bestBlob) {
    throw new Error(`No SerializedFile node found inside ${bundlePath}`);
  }
  return parseSerializedFile(bestBlob, readExternals);
}

function findMonoByName(sf: SerializedFile, name: string): Record<string, unknown> | null {
  for (const obj of sf.objects) {
    if (obj.classId !== 114 || !obj.typeTree) continue;
    const decoded = decodeTypeTreeObject(obj.typeTree, obj.bytes, sf.littleEndian);
    if (decoded["m_Name"] === name) {
      return decoded;
    }
  }
  return null;
}

function findMonoByPathId(sf: SerializedFile, pathId: bigint): Record<string, unknown> | null {
  const obj = sf.objects.find((o) => o.classId === 114 && o.pathId === pathId);
  if (!obj?.typeTree) return null;
  return decodeTypeTreeObject(obj.typeTree, obj.bytes, sf.littleEndian);
}

function resolveCabBundle(
  bundleDir: string,
  candidateBundles: string[],
  cabName: string,
): string | null {
  for (const bf of candidateBundles) {
    const full = path.join(bundleDir, bf);
    if (!fs.existsSync(full)) continue;
    const { nodeNames } = readUnityFsHeaderAndNodes(full);
    if (nodeNames.includes(cabName)) {
      return full;
    }
  }
  return null;
}

function extractOdinDashFields(rawBytes: Uint8Array): {
  dashLevel: number | null;
  dashSpeedParam: number | null;
  breathDebuffId: number | null;
  animSpeedParam: number | null;
} {
  const buf = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const readAfterUtf16 = (field: string): number => {
    const needle = Buffer.from(field, "utf16le");
    const idx = buf.indexOf(needle);
    return idx >= 0 ? idx + needle.length : -1;
  };
  const lPos = readAfterUtf16("dashLevel");
  const dPos = readAfterUtf16("dashSpeedParam");
  const bPos = readAfterUtf16("breathDebuffID");
  const aPos = readAfterUtf16("animSpeedParam");
  return {
    dashLevel: lPos >= 0 ? buf.readInt32LE(lPos) : null,
    dashSpeedParam: dPos >= 0 ? Number(buf.readFloatLE(dPos).toFixed(4)) : null,
    breathDebuffId: bPos >= 0 ? buf.readInt32LE(bPos) : null,
    animSpeedParam: aPos >= 0 ? Number(buf.readFloatLE(aPos).toFixed(4)) : null,
  };
}

function main(): void {
  const { steamDir, outPath } = parseArgs(process.argv.slice(2));
  const allowedRoot = path.resolve(process.cwd(), ".diver-assets");
  assertReadOnlySource(steamDir, outPath);
  assertInsideDirectory(allowedRoot, outPath);

  const dataDir = path.join(steamDir, "DaveTheDiver_Data");
  const aaDir = path.join(dataDir, "StreamingAssets", "aa");
  const bundleDir = path.join(aaDir, "StandaloneWindows64");
  if (!fs.existsSync(dataDir) || !fs.existsSync(bundleDir)) {
    throw new Error(`Retail data directory not found at ${steamDir}`);
  }

  const appInfoLines = fs
    .readFileSync(path.join(dataDir, "app.info"), "utf-8")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const bootConfig = readBootConfig(path.join(dataDir, "boot.config"));
  const aaSettings = JSON.parse(
    fs.readFileSync(path.join(aaDir, "settings.json"), "utf-8"),
  ) as { m_AddressablesVersion?: string; m_buildTarget?: string };
  const assembliesJson = JSON.parse(
    fs.readFileSync(path.join(dataDir, "ScriptingAssemblies.json"), "utf-8"),
  ) as { names: string[] };
  const buildVerFile = path.join(dataDir, "StreamingAssets", "UBSData", "build_version.txt");
  const ubsBuildVersion = fs.existsSync(buildVerFile)
    ? fs.readFileSync(buildVerFile, "utf-8").trim()
    : null;

  const bundleFiles = fs.readdirSync(bundleDir).filter((f) => f.endsWith(".bundle"));
  let bundleTotalBytes = 0;
  for (const bf of bundleFiles) {
    bundleTotalBytes += fs.statSync(path.join(bundleDir, bf)).size;
  }
  const sampleBundle = bundleFiles[0]
    ? readUnityFsHeaderAndNodes(path.join(bundleDir, bundleFiles[0])).header
    : null;

  const dlcDredgeDir = path.join(steamDir, "DLC", "StandaloneWindows64", "Dredge");
  const dlcDredgeBundles = fs.existsSync(dlcDredgeDir)
    ? fs.readdirSync(dlcDredgeDir).filter((f) => f.endsWith(".bundle")).length
    : 0;

  const il2cppMeta = inspectIl2CppMetadata(
    path.join(dataDir, "il2cpp_data", "Metadata", "global-metadata.dat"),
  );
  const gameAssemblySizeBytes = fs.statSync(path.join(steamDir, "GameAssembly.dll")).size;
  const ggm = readGlobalGameManagers(path.join(dataDir, "globalgamemanagers"));
  const syncHashedAudit = auditSyncHashed(path.join(dataDir, "StreamingAssets", "SyncHashed"));
  const resourcesFsb = countMarker(path.join(dataDir, "resources.resource"), "FSB5");
  const shared0Fsb = countMarker(path.join(dataDir, "sharedassets0.resource"), "FSB5");

  const catalog = loadAddressablesCatalog(path.join(aaDir, "catalog.json"));

  // Load plaintext GameDataSheet TextAssets (format: TableName@/<JSON>@/...)
  const sheetBundleName = catalog.findPrimaryBundle("GameDataSheet/DR_GameData_ConstValues.json");
  if (!sheetBundleName) {
    throw new Error("Could not locate GameDataSheet bundle in Addressables catalog.json");
  }
  const sheetSf = loadPrimarySerialized(path.join(bundleDir, sheetBundleName));
  const tables: Record<string, unknown> = {};
  const sheetNames: string[] = [];
  for (const obj of sheetSf.objects) {
    if (obj.classId !== 49) continue;
    const ta = decodeTextAsset(obj.bytes, sheetSf.littleEndian);
    sheetNames.push(ta.name);
    const chunks = ta.text.split("@/");
    for (let i = 0; i < chunks.length - 1; i += 2) {
      const tname = chunks[i]?.trim();
      const body = chunks[i + 1];
      if (tname && body) {
        tables[tname] = JSON.parse(body);
      }
    }
  }

  const gv = (tables["GameConstValue"] ?? {}) as Record<string, unknown>;
  const subEquip = (tables["SubEquipment"] ?? []) as Array<Record<string, unknown>>;
  const equipItems = (tables["EquipmentItem"] ?? []) as Array<Record<string, unknown>>;
  const crafts = (tables["Craft"] ?? []) as Array<Record<string, unknown>>;
  const fishRows = (tables["FishInfoData"] ?? []) as Array<Record<string, unknown>>;
  const dropRows = (tables["FishDropPackage"] ?? []) as Array<Record<string, unknown>>;
  const itemRows = (tables["Items"] ?? []) as Array<Record<string, unknown>>;
  const resistRows = (tables["ResistProperty"] ?? []) as Array<Record<string, unknown>>;
  const sourcePaths = (tables["SourcePath"] ?? []) as Array<Record<string, unknown>>;
  const farmAreas = (tables["FishFarmArea"] ?? []) as Array<Record<string, unknown>>;
  const gameScenes = (tables["GameScene"] ?? []) as Array<Record<string, unknown>>;
  const cookStars = (tables["CookStar"] ?? []) as Array<Record<string, unknown>>;
  const cookConds = (tables["CookstaRankUpCondition"] ?? []) as Array<Record<string, unknown>>;
  const customerRows = (tables["Customer"] ?? []) as Array<Record<string, unknown>>;
  const customerEatRows = (tables["CustomerEat"] ?? []) as Array<Record<string, unknown>>;
  const recipeRows = (tables["Recipe"] ?? []) as Array<Record<string, unknown>>;
  const staffRows = (tables["Staff"] ?? []) as Array<Record<string, unknown>>;
  const staffSkillRows = (tables["StaffSkill"] ?? []) as Array<Record<string, unknown>>;

  // Resolve CharacterProperty & InitialStatus from PlayerGroup.prefab dependencies
  const playerGroupDeps = catalog.findDependencyBundles("Prefabs/Player/PlayerGroup.prefab");
  const playerGroupBundle = playerGroupDeps[0]
    ? path.join(bundleDir, playerGroupDeps[0])
    : null;
  let moveProp: Record<string, unknown> | null = null;
  let overweightProp: Record<string, unknown> | null = null;
  let harpoonHandler: Record<string, unknown> | null = null;
  let dashOdin = {
    dashLevel: null as number | null,
    dashSpeedParam: null as number | null,
    breathDebuffId: null as number | null,
    animSpeedParam: null as number | null,
  };

  if (playerGroupBundle) {
    const pgSf = loadPrimarySerialized(playerGroupBundle, true);
    for (const obj of pgSf.objects) {
      if (obj.classId !== 114 || !obj.typeTree) continue;
      const fields = new Set(obj.typeTree.children.map((c) => c.name));
      if (fields.has("recallSpeed") && fields.has("hookPullSpeed") && fields.has("greenZoneTap")) {
        harpoonHandler = decodeTypeTreeObject(obj.typeTree, obj.bytes, pgSf.littleEndian);
      }
      if (fields.has("moveProperty") && fields.has("overweightProperty") && fields.has("initialStatus")) {
        const pc = decodeTypeTreeObject(obj.typeTree, obj.bytes, pgSf.littleEndian);
        const moveRef = pc["moveProperty"] as { m_FileID?: number } | undefined;
        const initRef = pc["initialStatus"] as { m_FileID?: number } | undefined;
        const moveCab = moveRef?.m_FileID ? pgSf.externals[moveRef.m_FileID - 1]?.split("/").pop() : undefined;
        const initCab = initRef?.m_FileID ? pgSf.externals[initRef.m_FileID - 1]?.split("/").pop() : undefined;
        if (moveCab) {
          const mbPath = resolveCabBundle(bundleDir, playerGroupDeps, moveCab);
          if (mbPath) {
            const msf = loadPrimarySerialized(mbPath);
            moveProp = findMonoByName(msf, "moveProperty");
            overweightProp = findMonoByName(msf, "OverweightProperty");
          }
        }
        if (initCab) {
          const ibPath = resolveCabBundle(bundleDir, playerGroupDeps, initCab);
          if (ibPath) {
            const isf = loadPrimarySerialized(ibPath);
            const initObj = findMonoByName(isf, "InitialStatus");
            const sdata = initObj?.["serializationData"] as { SerializedBytes?: Uint8Array } | undefined;
            if (sdata?.SerializedBytes instanceof Uint8Array) {
              dashOdin = extractOdinDashFields(sdata.SerializedBytes);
            }
          }
        }
      }
    }
  }

  // DivingConfig & StickRLQTELevelData
  const divingCfgBundle = catalog.findPrimaryBundle("ScriptableObjects/Configs/DivingConfig.asset");
  const divingCfg = divingCfgBundle
    ? findMonoByName(loadPrimarySerialized(path.join(bundleDir, divingCfgBundle)), "DivingConfig")
    : null;
  const qteBundle = catalog.findPrimaryBundle("QTELevelData/StickRLQTELevelData.asset");
  const stickQte = qteBundle
    ? findMonoByName(loadPrimarySerialized(path.join(bundleDir, qteBundle)), "StickRLQTELevelData")
    : null;

  // FishSpecData_*.asset speeds & turn dynamics (117 species)
  const fishSpecByTid = new Map<
    number,
    { maxSpeed: number; maxAcceleration: number; angularSpeed: number; limitRotateAngle: number }
  >();
  const fishSpecBundle = catalog.findPrimaryBundle("FishSpecData_ClownFish.asset");
  if (fishSpecBundle) {
    const fsf = loadPrimarySerialized(path.join(bundleDir, fishSpecBundle));
    for (const obj of fsf.objects) {
      if (obj.classId !== 114 || !obj.typeTree) continue;
      const names = new Set(obj.typeTree.children.map((c) => c.name));
      if (!names.has("_TID") || !names.has("_MaxSpeed") || !names.has("_AngularSpeed")) continue;
      const rec = decodeTypeTreeObject(obj.typeTree, obj.bytes, fsf.littleEndian);
      const tid = Number(rec["_TID"] ?? 0);
      if (tid > 0) {
        fishSpecByTid.set(tid, {
          maxSpeed: Number(rec["_MaxSpeed"] ?? 0),
          maxAcceleration: Number(rec["_MaxAcceleration"] ?? 0),
          angularSpeed: Number(rec["_AngularSpeed"] ?? 0),
          limitRotateAngle: Number(rec["_LimitRotateAngle"] ?? 0),
        });
      }
    }
  }

  // SushiBar QTE configs & Staff_Dave stamina/movement
  const wasabiBundle = catalog.findPrimaryBundle("ScriptableObjects/Sushibar/QTEWasabiGratersSettings.asset");
  let wasabiSettings: Record<string, unknown> | null = null;
  let staffHireSettings: Record<string, unknown> | null = null;
  if (wasabiBundle) {
    const wsf = loadPrimarySerialized(path.join(bundleDir, wasabiBundle));
    for (const obj of wsf.objects) {
      if (obj.classId !== 114 || !obj.typeTree) continue;
      const fields = new Set(obj.typeTree.children.map((c) => c.name));
      if (fields.has("m_WheelSpeed") && fields.has("m_GratersThreshold")) {
        wasabiSettings = decodeTypeTreeObject(obj.typeTree, obj.bytes, wsf.littleEndian);
      } else if (fields.has("tierCost") && fields.has("tierHireMax")) {
        staffHireSettings = decodeTypeTreeObject(obj.typeTree, obj.bytes, wsf.littleEndian);
      }
    }
  }

  const liquidBundle = catalog.findPrimaryBundle("Staffs/0_Common/QTECoreLiquidSettings.asset");
  let liquidSettings: Record<string, unknown> | null = null;
  if (liquidBundle) {
    const lsf = loadPrimarySerialized(path.join(bundleDir, liquidBundle));
    for (const obj of lsf.objects) {
      if (obj.classId !== 114 || !obj.typeTree) continue;
      const fields = new Set(obj.typeTree.children.map((c) => c.name));
      if (fields.has("m_ResultRateCollection") && fields.has("m_ExitAfterDelay")) {
        liquidSettings = decodeTypeTreeObject(obj.typeTree, obj.bytes, lsf.littleEndian);
        break;
      }
    }
  }

  const staffDaveDeps = catalog.findDependencyBundles("Staffs/Dave/Prefabs/Staff_Dave.prefab");
  let staffDaveDefaultSpeed: number | null = null;
  let staffDaveTrashHoldSec: number | null = null;
  let staffDaveMoveData: Record<string, unknown> | null = null;
  if (staffDaveDeps[0]) {
    const sdsf = loadPrimarySerialized(path.join(bundleDir, staffDaveDeps[0]), true);
    for (const obj of sdsf.objects) {
      if (obj.classId !== 114 || !obj.typeTree) continue;
      const fields = new Set(obj.typeTree.children.map((c) => c.name));
      if (fields.has("trashHoldTime")) {
        const rec = decodeTypeTreeObject(obj.typeTree, obj.bytes, sdsf.littleEndian);
        staffDaveTrashHoldSec = Number(rec["trashHoldTime"] ?? 0);
      } else if (staffDaveDefaultSpeed === null && fields.has("canMove") && fields.has("speed")) {
        const rec = decodeTypeTreeObject(obj.typeTree, obj.bytes, sdsf.littleEndian);
        staffDaveDefaultSpeed = Number(rec["speed"] ?? 0);
      }
    }
  }
  const daveMoveBundle = catalog.findPrimaryBundle("ScriptableObjects/Common/DaveMoveDataData.asset");
  if (daveMoveBundle) {
    staffDaveMoveData = findMonoByName(
      loadPrimarySerialized(path.join(bundleDir, daveMoveBundle)),
      "DaveMoveDataData",
    );
  }

  const sushiSceneBundle = catalog.findPrimaryBundle("Assets/Scenes/InGame/DR_SushiBar.unity");
  let greenTeaChecker: Record<string, unknown> | null = null;
  let greenTeaTable: Record<string, unknown> | null = null;
  let draftBeerChecker: Record<string, unknown> | null = null;
  let draftBeerTable: Record<string, unknown> | null = null;
  let eveningWarningValue: number | null = null;
  let wasabiBlinkRatio: number | null = null;
  let servingOffsetUnits: number | null = null;

  if (sushiSceneBundle) {
    const sssf = loadPrimarySerialized(path.join(bundleDir, sushiSceneBundle));
    for (const obj of sssf.objects) {
      if (obj.classId !== 114 || !obj.typeTree) continue;
      const fields = new Set(obj.typeTree.children.map((c) => c.name));
      if (fields.has("eveningWarningValue")) {
        const rec = decodeTypeTreeObject(obj.typeTree, obj.bytes, sssf.littleEndian);
        eveningWarningValue = Number(rec["eveningWarningValue"] ?? 0);
      } else if (fields.has("m_TweenBlinkRate") && fields.has("m_EmptyArrowObject")) {
        const rec = decodeTypeTreeObject(obj.typeTree, obj.bytes, sssf.littleEndian);
        wasabiBlinkRatio = Number(rec["m_TweenBlinkRate"] ?? 0);
      } else if (fields.has("m_WasabiGraters") && fields.has("m_ServingOffset")) {
        const rec = decodeTypeTreeObject(obj.typeTree, obj.bytes, sssf.littleEndian);
        servingOffsetUnits = Number(rec["m_ServingOffset"] ?? 0);
      } else if (fields.has("m_ResultGoodRange") && fields.has("m_MaxCountInGlass")) {
        const rec = decodeTypeTreeObject(obj.typeTree, obj.bytes, sssf.littleEndian);
        const maxCount = Number(rec["m_MaxCountInGlass"] ?? 0);
        const tblRef = rec["m_ReslutTable"] as { m_PathID?: number } | undefined;
        const tbl = tblRef?.m_PathID ? findMonoByPathId(sssf, BigInt(tblRef.m_PathID)) : null;
        if (maxCount === 250) {
          greenTeaChecker = rec;
          greenTeaTable = tbl;
        } else if (maxCount === 200) {
          draftBeerChecker = rec;
          draftBeerTable = tbl;
        }
      }
    }
  }

  // Indexing helpers for tabular joins
  const dropByTid = new Map(dropRows.map((r) => [Number(r["TID"]), r]));
  const itemByTid = new Map(itemRows.map((r) => [Number(r["TID"]), r]));
  const resistByTid = new Map(resistRows.map((r) => [Number(r["TID"]), r]));
  const sourceByTid = new Map(sourcePaths.map((r) => [Number(r["TID"]), String(r["SourcePathTextID"] ?? "")]));
  const condByTid = new Map(cookConds.map((r) => [Number(r["TID"]), r]));
  const craftByProduct = new Map(crafts.map((r) => [Number(r["ProductItemID"]), r]));

  const subByEquipId = new Map(
    subEquip
      .filter((r) => Number(r["EquipmentItemID"] ?? -1) > 0)
      .map((r) => [Number(r["EquipmentItemID"]), r]),
  );

  const subGroups: Record<string, Array<Record<string, unknown>>> = {
    o2Tank: [],
    divingSuit: [],
    cargoBox: [],
    harpoonGun: [],
    salvageDrone: [],
    knife: [],
    crabTrap: [],
    otherSuit: [],
  };
  const subTypeKey: Record<number, string> = {
    1: "o2Tank",
    2: "divingSuit",
    3: "cargoBox",
    4: "harpoonGun",
    5: "salvageDrone",
    6: "knife",
    7: "crabTrap",
    8: "otherSuit",
  };
  for (const r of subEquip) {
    const key = subTypeKey[Number(r["SubEquipmentType"] ?? 0)] ?? "otherSuit";
    const price = Array.isArray(r["Price"]) ? r["Price"] : [0, 0];
    subGroups[key]?.push({
      tid: Number(r["TID"]),
      level: Number(r["SubEquipmentLevel"]),
      priceGold: Number(price[0] ?? 0),
      priceAlt: Number(price[1] ?? 0),
      maxO2: Number(r["MaxHP"] ?? 0),
      maxDepthMeters: Number(r["MaxDepthWater"] ?? 0),
      cargoCapacityKg: Number(r["LootboxWeight"] ?? 0),
      overweightLimitKg: Number(r["OverwightThreshold"] ?? 0),
      linkedEquipmentTid: Number(r["EquipmentItemID"] ?? -1),
      droneCount: Number(r["DroneCount"] ?? 0),
      trapCount: Number(r["TrapCount"] ?? 0),
      source: "extracted",
    });
  }
  for (const list of Object.values(subGroups)) {
    list.sort((a, b) => Number(a["level"]) - Number(b["level"]));
  }

  const equipTypeCounts: Record<string, number> = {};
  for (const r of equipItems) {
    const k = String(r["ItemType"]);
    equipTypeCounts[k] = (equipTypeCounts[k] ?? 0) + 1;
  }

  const mapWeapon = (r: Record<string, unknown>) => {
    const tid = Number(r["TID"]);
    const craft = craftByProduct.get(tid);
    const sub = subByEquipId.get(tid);
    const subPrice = Array.isArray(sub?.["Price"]) ? sub["Price"] : null;
    return {
      tid,
      slug: String(r["ItemTextID"] ?? ""),
      itemType: Number(r["ItemType"]),
      level: Number(r["ItemLevel"]),
      rank: Number(r["ItemRank"]),
      damage: Number(r["WeaponDamage"] ?? 0),
      distance: Number(r["WeaponDistance"] ?? 0),
      ammoCount: Number(r["WeaponAmmoCount"] ?? 0),
      craftPriceGold: craft ? Number(craft["Price"] ?? 0) : subPrice ? Number(subPrice[0] ?? 0) : null,
      fragmentCount: Number(r["FragmentCount"] ?? 0),
      dlcType: Number(r["DLCType"] ?? 0),
      source: "extracted" as const,
    };
  };

  const species = fishRows.map((f) => {
    const tid = Number(f["TID"]);
    const drop = dropByTid.get(Number(f["DropItemID"] ?? -1));
    const itemIds = Array.isArray(drop?.["ItemIDList"]) ? (drop["ItemIDList"] as number[]) : [];
    const primaryItem = itemIds[0] !== undefined ? itemByTid.get(Number(itemIds[0])) : undefined;
    const resist = resistByTid.get(Number(f["ResistDataID"] ?? -1));
    const spec = fishSpecByTid.get(tid);
    const activeType = Number(f["FishActiveType"] ?? 0);
    return {
      tid,
      code: String(f["FishName"] ?? ""),
      dlcType: Number(f["DLCType"] ?? 0),
      fishType: Number(f["FishType"] ?? 0),
      activeType,
      aggressive: activeType !== 0,
      sizeType: Number(f["FishSizeType"] ?? 0),
      dimensionCm: Number(f["FishDimension"] ?? 0),
      rank: Number(f["FishRank"] ?? 0),
      hp: Number(f["HP"] ?? 0),
      damage: Number(f["Damage"] ?? 0),
      flockFish: Boolean(f["FlockFish"]),
      carvableCount: Number(f["CarvableCount"] ?? 0),
      collectionCategory: Number(f["FishCollectionCategory"] ?? 0),
      depthBandKey: sourceByTid.get(Number(f["SourcePath"] ?? 0)) ?? "",
      weightKg: primaryItem ? Number(primaryItem["ItemWeight"] ?? 0) : null,
      sellPrice: primaryItem ? Number(primaryItem["ItemSellPrice"] ?? 0) : null,
      exchangeFormula: primaryItem ? String(primaryItem["DataExchangeFormula"] ?? "") : null,
      ingredientTid: primaryItem ? Number(primaryItem["ItemDataID"] ?? 0) : null,
      captureLevel: resist ? Number(resist["CaptureLevel"] ?? 0) : null,
      fightResistDegree: resist ? Number(resist["FightResistDegree"] ?? 0) : null,
      fightResistTerm: resist ? Number(resist["FightResistTerm"] ?? 0) : null,
      knockBackImmune: resist ? Boolean(resist["KnockBackImmune"]) : null,
      sleepMaxGauge: resist ? Number(resist["SleepMaxGuage"] ?? 0) : null,
      maxSpeed: spec?.maxSpeed ?? null,
      maxAcceleration: spec?.maxAcceleration ?? null,
      angularSpeed: spec?.angularSpeed ?? null,
      limitRotateAngle: spec?.limitRotateAngle ?? null,
      source: "extracted" as const,
    };
  });

  const sceneHeightsByArea: Record<number, { count: number; minH: number; maxH: number }> = {};
  for (const s of gameScenes) {
    const code = Number(s["SceneAreaCode"] ?? 0);
    const h = Number(s["Height"] ?? 0);
    if (h <= 0) continue;
    const cur = sceneHeightsByArea[code] ?? { count: 0, minH: h, maxH: h };
    cur.count += 1;
    cur.minH = Math.min(cur.minH, h);
    cur.maxH = Math.max(cur.maxH, h);
    sceneHeightsByArea[code] = cur;
  }

  const numAvg = (vals: number[]) =>
    vals.length > 0 ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(4)) : 0;
  const blueholeCustomers = customerRows.filter((c) => c["ZoneType"] === "Bluehole");

  const notableMiddleware = [
    "Unity.RenderPipelines.Universal.Runtime.dll",
    "Unity.RenderPipelines.Universal.2D.Runtime.dll",
    "Unity.Addressables.dll",
    "Unity.InputSystem.dll",
    "Unity.Burst.dll",
    "Cinemachine.dll",
    "Obi.dll",
    "spine-unity.dll",
    "BehaviorDesigner.Runtime.dll",
    "AstarPathfindingProject.dll",
    "DOTween.dll",
    "Destructible2D.dll",
    "sc.stylizedwater2.runtime.dll",
    "Sirenix.Serialization.dll",
    "MessagePack.dll",
    "UniRx.dll",
    "UniTask.dll",
    "DialogueSystem.dll",
    "Zirpl.CalcEngine.Portable.dll",
    "SheetDataTool.Encryption.dll",
    "com.rlabrecque.steamworks.net.dll",
    "com.playeveryware.eos.core.dll",
  ].filter((name) => assembliesJson.names.includes(name));

  const liquidPay = liquidSettings?.["m_PayCollection"] as
    | { keyData?: number[]; valueData?: number[] }
    | undefined;
  const liquidRates = liquidSettings?.["m_ResultRateCollection"] as
    | { keyData?: number[]; valueData?: number[] }
    | undefined;
  const toPairMap = (col?: { keyData?: number[]; valueData?: number[] }) => {
    const out: Record<string, number> = {};
    const ks = col?.keyData ?? [];
    const vs = col?.valueData ?? [];
    for (let i = 0; i < ks.length; i++) {
      const k = ks[i];
      if (k !== undefined) out[String(k)] = Number(vs[i] ?? 0);
    }
    return out;
  };

  const baseMoveSpeed = requireNumber(moveProp?.["moveSpeed"], "moveProperty.asset.moveSpeed");
  const dashSpeedParam = requireNumber(
    dashOdin.dashSpeedParam,
    "InitialStatus.asset.DashAbilityData.dashSpeedParam",
  );
  const dashAdditiveEstimate = Number(((baseMoveSpeed + dashSpeedParam) / baseMoveSpeed).toFixed(4));
  const eveningDurationSec = requireNumber(gv["EveningHours"], "GameConstValue.EveningHours");
  const nightDivePenaltySec = requireNumber(
    gv["NightDivingPenalty"],
    "GameConstValue.NightDivingPenalty",
  );
  const recipeMaxLevel = recipeRows.reduce(
    (max, r) => Math.max(max, requireNumber(r["MaxLevel"], "Recipe.MaxLevel")),
    0,
  );
  const glacialPassageStats = sceneHeightsByArea[13];
  const suitLv6Depth = requireNumber(
    subGroups.divingSuit?.find((s) => Number(s["level"]) === 6)?.["maxDepthMeters"],
    "SubEquipment.divingSuit[level=6].maxDepthMeters",
  );
  const suitLv8Depth = requireNumber(
    subGroups.divingSuit?.find((s) => Number(s["level"]) === 8)?.["maxDepthMeters"],
    "SubEquipment.divingSuit[level=8].maxDepthMeters",
  );

  const oracle = {
    schemaVersion: 1,
    generatedAtIso: new Date().toISOString(),
    readOnlyPolicy: "Generated strictly read-only from local retail install; gitignored under .diver-assets/.",
    provenanceLegend: {
      extracted:
        "Read verbatim from local Unity headers, SerializedFiles, Addressables bundles, or plaintext GameDataSheet JSON tables without fallback substitution.",
      measured:
        "Reserved strictly for values backed by a recorded runtime measurement against the local retail binary (0 entries recorded in Wave 0).",
      estimated:
        "Provisional Wave 0 assumption, unverified formula/proxy, or unextracted runtime constant not directly serialized in inspected assets; NOT retail ground truth.",
      design:
        "Original Krunked design choice (for example, original biome anchor palettes), authored independently rather than read from retail data.",
    },
    provenanceSummary: {
      extracted: 0,
      measured: 0,
      estimated: 0,
      design: 0,
    },
    engine: {
      source: "extracted" as const,
      unityVersion: tag(ggm.unityVersion, "extracted", "DaveTheDiver_Data/globalgamemanagers"),
      buildGuid: tag(bootConfig["build-guid"] ?? "", "extracted", "DaveTheDiver_Data/boot.config"),
      ubsBuildVersion: tag(ubsBuildVersion, "extracted", "StreamingAssets/UBSData/build_version.txt"),
      appInfo: tag(appInfoLines, "extracted", "DaveTheDiver_Data/app.info"),
      scriptingBackend: tag("IL2CPP", "extracted", "GameAssembly.dll + il2cpp_data/Metadata/global-metadata.dat"),
      gameAssemblySizeBytes: tag(gameAssemblySizeBytes, "extracted", "GameAssembly.dll"),
      il2cppMetadata: tag(il2cppMeta, "extracted", "il2cpp_data/Metadata/global-metadata.dat"),
      totalScriptingAssemblies: tag(assembliesJson.names.length, "extracted", "ScriptingAssemblies.json"),
      notableMiddleware: tag(notableMiddleware, "extracted", "ScriptingAssemblies.json"),
      addressables: tag(
        {
          version: aaSettings.m_AddressablesVersion ?? null,
          buildTarget: aaSettings.m_buildTarget ?? null,
          catalogInternalIdCount: catalog.internalIds.length,
          catalogEntryCount: catalog.entryCount,
          standaloneBundleCount: bundleFiles.length,
          standaloneBundleTotalMb: Number((bundleTotalBytes / (1024 * 1024)).toFixed(2)),
          sampleBundleHeader: sampleBundle,
          dlcDredgeBundleCount: dlcDredgeBundles,
          gameDataSheetBundle: sheetBundleName,
          gameDataSheetCount: sheetNames.length,
          gameDataSubTableCount: Object.keys(tables).length,
        },
        "extracted",
        "StreamingAssets/aa/{settings.json,catalog.json,StandaloneWindows64/*.bundle}",
      ),
      audioContainers: tag(
        {
          resourcesResource: { format: "FSB5 (codec 0x0f Vorbis)", ...resourcesFsb },
          sharedAssets0Resource: { format: "FSB5 (codec 0x0f Vorbis)", ...shared0Fsb },
          syncHashedStreaming: {
            totalFiles: syncHashedAudit.totalFiles,
            totalMb: Number((syncHashedAudit.totalBytes / (1024 * 1024)).toFixed(2)),
            formats: syncHashedAudit.formats,
          },
          audioManager: ggm.audioManager,
          middlewareDlls: ["xaudio2_9redist.dll"],
        },
        "extracted",
        "resources.resource, sharedassets0.resource, StreamingAssets/SyncHashed, globalgamemanagers",
      ),
      buildScenes: tag(ggm.buildScenes, "extracted", "globalgamemanagers (BuildSettings)"),
    },
    tickAndPhysics: {
      timeManager: tag(ggm.timeManager, "extracted", "globalgamemanagers (TimeManager RationalTime)"),
      physics2DGravity: tag(ggm.physics2DGravity, "extracted", "globalgamemanagers (Physics2DSettings)"),
      physics3DGravity: tag(ggm.physics3DGravity, "extracted", "globalgamemanagers (PhysicsManager)"),
      meterUnit: tag(requireNumber(gv["meter_unit"], "GameConstValue.meter_unit"), "extracted", "GameConstValue.meter_unit"),
      feetUnit: tag(requireNumber(gv["Feet_unit"], "GameConstValue.Feet_unit"), "extracted", "GameConstValue.Feet_unit"),
    },
    diver: {
      swimMovement: {
        baseMoveSpeedUnitsPerSec: tag(baseMoveSpeed, "extracted", "moveProperty.asset"),
        moveDeceleration: tag(requireNumber(moveProp?.["MoveDeaccelation"], "moveProperty.MoveDeaccelation"), "extracted", "moveProperty.asset"),
        forceDeceleration: tag(requireNumber(moveProp?.["ForceDeaccelation"], "moveProperty.ForceDeaccelation"), "extracted", "moveProperty.asset"),
        joystickApplyThreshold: tag(requireNumber(moveProp?.["joystickApplyThreshold"], "moveProperty.joystickApplyThreshold"), "extracted", "moveProperty.asset"),
        joystickDeadzoneThreshold: tag(requireNumber(moveProp?.["joystickDeadzoneThreshold"], "moveProperty.joystickDeadzoneThreshold"), "extracted", "moveProperty.asset"),
        hitFreezeDurationSec: tag(requireNumber(moveProp?.["freezeDuration"], "moveProperty.freezeDuration"), "extracted", "moveProperty.asset"),
        villageMoveBuffTid: tag(requireNumber(moveProp?.["villageMoveBuffID"], "moveProperty.villageMoveBuffID"), "extracted", "moveProperty.asset"),
        dashLevel:
          dashOdin.dashLevel !== null
            ? tag(dashOdin.dashLevel, "extracted", "InitialStatus.asset (DashAbilityData.dashLevel)")
            : tag(null, "estimated", "dashLevel field not directly decoded from Odin SerializedBytes; not hardcoded as extracted"),
        dashSpeedParam: tag(dashSpeedParam, "extracted", "InitialStatus.asset (DashAbilityData.dashSpeedParam)"),
        dashBreathDebuffTid: tag(
          requireNumber(dashOdin.breathDebuffId, "InitialStatus.asset.DashAbilityData.breathDebuffID"),
          "extracted",
          "InitialStatus.asset (DashAbilityData.breathDebuffID)",
        ),
        dashAnimSpeedParam: tag(
          requireNumber(dashOdin.animSpeedParam, "InitialStatus.asset.DashAbilityData.animSpeedParam"),
          "extracted",
          "InitialStatus.asset (DashAbilityData.animSpeedParam)",
        ),
        dashEffectiveMultiplier: tag(
          dashAdditiveEstimate,
          "estimated",
          "Unverified estimate assuming additive (baseMoveSpeed + dashSpeedParam) / baseMoveSpeed; exact operator is compiled inside IL2CPP PlayerCharacter",
        ),
        swimAccelerationUnitsPerSec2: tag(
          10.0,
          "estimated",
          "Provisional tuning assumption (not extracted from PlayerCharacter.asset and not backed by a recorded runtime measurement)",
        ),
      },
      oxygenAndPressure: {
        warningPercent: tag(requireNumber(gv["warning_percent"], "GameConstValue.warning_percent"), "extracted", "GameConstValue.warning_percent"),
        urgentWarningPercent: tag(requireNumber(gv["urgent_warning_Percent"], "GameConstValue.urgent_warning_Percent"), "extracted", "GameConstValue.urgent_warning_Percent"),
        warningOxygenCap: tag(requireNumber(gv["Warning_Oxygen_MaxValue"], "GameConstValue.Warning_Oxygen_MaxValue"), "extracted", "GameConstValue.Warning_Oxygen_MaxValue"),
        urgentWarningOxygenCap: tag(requireNumber(gv["Urgent_Warning_Oxygen_MaxValue"], "GameConstValue.Urgent_Warning_Oxygen_MaxValue"), "extracted", "GameConstValue.Urgent_Warning_Oxygen_MaxValue"),
        depthWarningBufferMeters: tag(requireNumber(gv["depth_warning_notify"], "GameConstValue.depth_warning_notify"), "extracted", "GameConstValue.depth_warning_notify"),
        maxLimitDepthOverMeters: tag(requireNumber(gv["Max_Limit_Depth"], "GameConstValue.Max_Limit_Depth"), "extracted", "GameConstValue.Max_Limit_Depth"),
        normalDepthDamage: tag(requireNumber(gv["Nomal_Depth_Damage"], "GameConstValue.Nomal_Depth_Damage"), "extracted", "GameConstValue.Nomal_Depth_Damage"),
        dangerDepthDamage: tag(requireNumber(gv["Danger_Depth_Damage"], "GameConstValue.Danger_Depth_Damage"), "extracted", "GameConstValue.Danger_Depth_Damage"),
        limitDepthDamage: tag(requireNumber(gv["Limit_Depth_Damage"], "GameConstValue.Limit_Depth_Damage"), "extracted", "GameConstValue.Limit_Depth_Damage"),
        surfaceReturnHoldSec: tag(requireNumber(gv["cobraship_returntime"], "GameConstValue.cobraship_returntime"), "extracted", "GameConstValue.cobraship_returntime"),
        divingWaitTimeSec: tag(requireNumber(divingCfg?.["divingWaitTime"], "DivingConfig.divingWaitTime"), "extracted", "DivingConfig.asset"),
        idleDrainO2PerSec: tag(
          1.0,
          "estimated",
          "Provisional tuning placeholder; runtime idle O2 drain is not serialized in inspected GameDataSheet or CharacterProperty assets",
        ),
        swimDrainO2PerSec: tag(
          1.5,
          "estimated",
          "Provisional tuning placeholder; runtime swim O2 drain is not serialized in inspected assets",
        ),
        dashDrainO2PerSec: tag(
          3.5,
          "estimated",
          "Provisional tuning placeholder for dash breathDebuffID 14083302; debuff magnitude was not found in plaintext GameDataSheet tables",
        ),
        pressureTickIntervalSec: tag(
          1.0,
          "estimated",
          "Provisional 1 Hz pressure interval assumption paired with extracted Nomal/Danger/Limit_Depth_Damage; not directly extracted or measured",
        ),
      },
      overweight: {
        debuffs: tag(overweightProp?.["_debuffs"] ?? [], "extracted", "OverweightProperty.asset"),
        tier0SpeedMultiplier: tag(
          0.7,
          "estimated",
          "Provisional speed multiplier for buff TID 14083201 (above cargoCapacityKg); buff effect was not found in plaintext GameDataSheet tables",
        ),
        tier1SpeedMultiplier: tag(
          0.4,
          "estimated",
          "Provisional speed multiplier for buff TID 14083202 (at/above overweightLimitKg); buff effect was not found in plaintext GameDataSheet tables",
        ),
        note: "Exact kg breakpoints per cargo upgrade tier are extracted under weaponsAndProgression.iDiver.cargoBox.",
      },
    },
    zonesAndSchedule: {
      depthZones: [
        {
          id: "blue_hole_shallows",
          rangeMeters: tag([0, 50], "extracted", "FishFarmArea[1] detailKey=0-50m / SourcePath 1040003"),
          sceneAreaCode: tag(10, "extracted", "GameScene A*"),
          sceneStats: tag(sceneHeightsByArea[10] ?? null, "extracted", "GameScene Height"),
          suitGateLevel: tag(1, "extracted", "SubEquipment 3060101 (40m) / 3060102 (80m)"),
          paletteHex: tag(["#48CAE4", "#0096C7", "#023E8A", "#90E0EF", "#F4A261"], "design", "Original Krunked sunlit reef anchor palette (not retail data)"),
        },
        {
          id: "blue_hole_medium",
          rangeMeters: tag([50, 130], "extracted", "FishFarmArea[2] detailKey=50-130m / SourcePath 1040004"),
          sceneAreaCode: tag(11, "extracted", "GameScene B*"),
          sceneStats: tag(sceneHeightsByArea[11] ?? null, "extracted", "GameScene Height"),
          suitGateLevel: tag(3, "extracted", "SubEquipment 3060103 (150m)"),
          paletteHex: tag(["#0077B6", "#023E8A", "#031D44", "#2EC4B6", "#E9C46A"], "design", "Original Krunked twilight kelp anchor palette (not retail data)"),
        },
        {
          id: "blue_hole_depths",
          rangeMeters: tag([130, 250], "extracted", "FishFarmArea[3] detailKey=130-250m / SourcePath 1040007"),
          sceneAreaCode: tag(12, "extracted", "GameScene C*"),
          sceneStats: tag(sceneHeightsByArea[12] ?? null, "extracted", "GameScene Height"),
          suitGateLevel: tag(4, "extracted", "SubEquipment 3060104 (230m)"),
          paletteHex: tag(["#0B132B", "#1C2541", "#090C1A", "#5BC0BE", "#C77DFF"], "design", "Original Krunked bioluminescent abyss palette (not retail data)"),
        },
        {
          id: "glacial_passage",
          rangeMeters: tag(
            [
              requireNumber(glacialPassageStats?.minH, "sceneHeightsByArea[13].minH"),
              requireNumber(glacialPassageStats?.maxH, "sceneHeightsByArea[13].maxH"),
            ],
            "extracted",
            "GameScene GlacialPassage_Area01..03 (minH..maxH)",
          ),
          sceneAreaCode: tag(13, "extracted", "GameScene GlacialPassage*"),
          sceneStats: tag(glacialPassageStats ?? null, "extracted", "GameScene Height"),
          suitGateLevel: tag(5, "extracted", "SubEquipment 3060105 (375m)"),
          paletteHex: tag(["#1D3557", "#2B4C7E", "#102138", "#A8DADC", "#E0FBFC"], "design", "Original Krunked frost trench palette (not retail data)"),
        },
        {
          id: "glacial_area",
          rangeMeters: tag(
            [requireNumber(glacialPassageStats?.maxH, "sceneHeightsByArea[13].maxH"), suitLv6Depth],
            "extracted",
            "GameScene area 13 maxH to SubEquipment divingSuit Lv.6 maxDepthMeters",
          ),
          sceneAreaCode: tag(14, "extracted", "GameScene GlacialArea*"),
          sceneStats: tag(sceneHeightsByArea[14] ?? null, "extracted", "GameScene Height"),
          suitGateLevel: tag(6, "extracted", "SubEquipment 3060106 (540m)"),
          paletteHex: tag(["#244B6E", "#16324F", "#0D1F33", "#CAF0F8", "#72EFDD"], "design", "Original Krunked glacial basin palette (not retail data)"),
        },
        {
          id: "hydrothermal_vents",
          rangeMeters: tag(
            [suitLv6Depth, suitLv8Depth],
            "extracted",
            "SubEquipment divingSuit Lv.6 maxDepthMeters to Lv.8 maxDepthMeters (FishFarmArea[6] LA)",
          ),
          sceneAreaCode: tag(14, "extracted", "Lower GlacialArea / LA source tag 1040019"),
          sceneStats: tag(null, "estimated", "No distinct GameScene Height area code extracted for lower thermal basin"),
          suitGateLevel: tag(8, "extracted", "SubEquipment 3060502 (800m)"),
          paletteHex: tag(["#2B1918", "#4A1C1A", "#140A0A", "#FF6B35", "#FFD166"], "design", "Original Krunked hydrothermal vent palette (not retail data)"),
        },
        {
          id: "night_blue_hole",
          rangeMeters: tag([0, 130], "extracted", "FishFarmArea[7] (IsNightArea=true, Simple_Source_130)"),
          sceneAreaCode: tag(10, "extracted", "GameScene A*_Night / B*_Night"),
          sceneStats: tag(sceneHeightsByArea[10] ?? null, "extracted", "GameScene Night Height"),
          suitGateLevel: tag(1, "estimated", "Base suit tier assumption; night dive entry is gated by night slot unlock rather than a separate suit row"),
          paletteHex: tag(["#0B192C", "#07111F", "#03070E", "#38BDF8", "#F43F5E"], "design", "Original Krunked nocturnal dive palette (not retail data)"),
        },
      ],
      fishFarmAreas: tag(
        farmAreas.map((a) => ({
          tid: Number(a["TID"]),
          areaId: Number(a["AreaID"]),
          isNightArea: Boolean(a["IsNightArea"]),
          simpleKey: String(a["SimplePathTextID"] ?? ""),
          detailKey: String(a["DetailPathTextID"] ?? ""),
        })),
        "extracted",
        "DR_GameData_FishFarm.FishFarmArea",
      ),
      timeOfDaySlots: tag(
        {
          morning: { enumIndex: 0, label: requireString(gv["TodayMorningTime"], "GameConstValue.TodayMorningTime"), diveAllowed: true },
          afternoon: { enumIndex: 1, label: requireString(gv["TodayAfternoonTime"], "GameConstValue.TodayAfternoonTime"), diveAllowed: true },
          evening: {
            enumIndex: 2,
            startLabel: requireString(gv["TodayEveningStartTime"], "GameConstValue.TodayEveningStartTime"),
            endLabel: requireString(gv["TodayEveningEndTime"], "GameConstValue.TodayEveningEndTime"),
            maxNightDivingCount: requireNumber(gv["MaxNightDivingCount"], "GameConstValue.MaxNightDivingCount"),
            serviceDurationSec: eveningDurationSec,
            nightDivePenaltySec,
            eveningWarningRemainingRatio: eveningWarningValue,
          },
          weather: {
            enumValues: ["Sunny", "Rain", "HeavyRain", "Fog"],
            forecastDays: requireNumber(gv["Weather_Forecast_Days"], "GameConstValue.Weather_Forecast_Days"),
            sunnyRate: requireNumber(gv["Weather_Sunny_Rate"], "GameConstValue.Weather_Sunny_Rate"),
            rainyRate: requireNumber(gv["Weather_Rainy_Rate"], "GameConstValue.Weather_Rainy_Rate"),
            fogMinIntervalDays: requireNumber(gv["weather_fog_minimum_interval_days"], "GameConstValue.weather_fog_minimum_interval_days"),
          },
        },
        "extracted",
        "GameConstValue + DR_SushiBar.unity",
      ),
    },
    fishRoster: {
      totalEntries: tag(species.length, "extracted", "DR_GameData_Fish.FishInfoData"),
      baseGameEntries: tag(species.filter((s) => s.dlcType === 0).length, "extracted", "FishInfoData (DLCType=0)"),
      specDataJoinedCount: tag(fishSpecByTid.size, "extracted", "ScriptableObjects/AI/Fish/SpecData"),
      starRankMeatYield: tag(
        {
          ExchangeSmall: { star1: 1, star2: 2, star3: 3 },
          ExchangeMedium: { star1: 2, star2: 3, star3: 5 },
          ExchangeLarge: { star1: 3, star2: 5, star3: 7 },
        },
        "estimated",
        "Provisional 1-star / 2-star / 3-star fillet yield assumption keyed by extracted Items.DataExchangeFormula names; exact formula rules were not found in inspected plaintext tables",
      ),
      species,
    },
    weaponsAndProgression: {
      equipmentItemTypeCounts: tag(equipTypeCounts, "extracted", "DR_GameData_Equipment.EquipmentItem"),
      subWeaponCaps: tag(
        {
          maxPower: requireNumber(gv["SubWeaponMaxPower"], "GameConstValue.SubWeaponMaxPower"),
          maxDistance: requireNumber(gv["SubWeaponMaxDistance"], "GameConstValue.SubWeaponMaxDistance"),
          maxAmmo: requireNumber(gv["SubWeaponMaxAmmo"], "GameConstValue.SubWeaponMaxAmmo"),
        },
        "extracted",
        "GameConstValue",
      ),
      harpoonPhysics: tag(
        {
          recallSpeed: requireNumber(harpoonHandler?.["recallSpeed"], "HarpoonHandler.recallSpeed"),
          hookPullSpeed: requireNumber(harpoonHandler?.["hookPullSpeed"], "HarpoonHandler.hookPullSpeed"),
          reflectForce: requireNumber(harpoonHandler?.["reflectForce"], "HarpoonHandler.reflectForce"),
          reflectionTimeSec: requireNumber(harpoonHandler?.["reflectionTime"], "HarpoonHandler.reflectionTime"),
          missingZoomReleaseTimeSec: requireNumber(harpoonHandler?.["missingZoomReleaseTime"], "HarpoonHandler.missingZoomReleaseTime"),
          pushBackDist: requireNumber(harpoonHandler?.["pushBackDist"], "HarpoonHandler.pushBackDist"),
          pushBackAngleDeg: requireNumber(harpoonHandler?.["pushBackAngle"], "HarpoonHandler.pushBackAngle"),
          shockResistHandicap: requireNumber(harpoonHandler?.["shockResistHandicap"], "HarpoonHandler.shockResistHandicap"),
          shockTimeHandicap: requireNumber(harpoonHandler?.["shockTimeHandicap"], "HarpoonHandler.shockTimeHandicap"),
          shockStunTimeSec: requireNumber(harpoonHandler?.["shockStunTime"], "HarpoonHandler.shockStunTime"),
          pointerIntervalTimeSec: requireNumber(harpoonHandler?.["pointerIntervalTime"], "HarpoonHandler.pointerIntervalTime"),
          resetTermSec: requireNumber(harpoonHandler?.["resetTerm"], "HarpoonHandler.resetTerm"),
          greenZoneTap: requireNumber(harpoonHandler?.["greenZoneTap"], "HarpoonHandler.greenZoneTap"),
          yellowZoneTap: requireNumber(harpoonHandler?.["yellowZoneTap"], "HarpoonHandler.yellowZoneTap"),
          orangeZoneTap: requireNumber(harpoonHandler?.["orangeZoneTap"], "HarpoonHandler.orangeZoneTap"),
          stickStruggleLevels: stickQte?.["datas"] ?? [],
        },
        "extracted",
        "PlayerGroup.prefab (HarpoonHandler) + StickRLQTELevelData.asset",
      ),
      harpoonGuns: equipItems.filter((r) => Number(r["ItemType"]) === 1).map(mapWeapon),
      meleeWeapons: equipItems.filter((r) => Number(r["ItemType"]) === 3).map(mapWeapon),
      firearmsBase: equipItems
        .filter((r) => Number(r["ItemType"]) === 0 && Number(r["DLCType"] ?? 0) === 0)
        .map(mapWeapon),
      firearmsTotalCount: tag(
        equipItems.filter((r) => Number(r["ItemType"]) === 0).length,
        "extracted",
        "EquipmentItem (ItemType=0)",
      ),
      iDiver: subGroups,
    },
    sushiBar: {
      serviceConstants: tag(
        {
          eveningDurationSec,
          nightDivePenaltySec,
          remainingAfterNightDiveSec: eveningDurationSec - nightDivePenaltySec,
          lastSpurtRemainingRatio: requireNumber(eveningWarningValue, "DR_SushiBar.eveningWarningValue"),
          maxTables: requireNumber(gv["Max_Sushibar_Table"], "GameConstValue.Max_Sushibar_Table"),
          tableCleanTimeSec: requireNumber(gv["Max_Sushibar_CleanTime"], "GameConstValue.Max_Sushibar_CleanTime"),
          trashHoldTimeSec: requireNumber(staffDaveTrashHoldSec, "Staff_Dave.trashHoldTime"),
          servingOffsetUnits: requireNumber(servingOffsetUnits, "DR_SushiBar.m_ServingOffset"),
          tipCostRate: requireNumber(gv["GiveTip_Cost_Rate"], "GameConstValue.GiveTip_Cost_Rate"),
          tipChanceFactor: requireNumber(gv["GiveTip_Chance_Factor"], "GameConstValue.GiveTip_Chance_Factor"),
          minTipRecipePrice: requireNumber(gv["Min_Tip_Recipe_Price"], "GameConstValue.Min_Tip_Recipe_Price"),
          tableChanceFactor: requireNumber(gv["Sushibar_Table_Chance_Factor"], "GameConstValue.Sushibar_Table_Chance_Factor"),
          customerFavourMiddle: requireNumber(gv["Customer_Favour_Middle"], "GameConstValue.Customer_Favour_Middle"),
          customerFavourHigh: requireNumber(gv["Customer_Favour_High"], "GameConstValue.Customer_Favour_High"),
          staffReturnHallMultiplier: requireNumber(gv["Staff_Return_Hall_Variable"], "GameConstValue.Staff_Return_Hall_Variable"),
          offlineLikeMultiplier: requireNumber(gv["Offline_Like_Variable"], "GameConstValue.Offline_Like_Variable"),
          defaultMenuRating: requireNumber(gv["DefalutMenuRating"], "GameConstValue.DefalutMenuRating"),
          minPartyCustomerCount: requireNumber(gv["MinPartyCustomerCount"], "GameConstValue.MinPartyCustomerCount"),
          maxPartyCustomerCount: requireNumber(gv["MaxPartyCustomerCount"], "GameConstValue.MaxPartyCustomerCount"),
          enterPartyCustomerRate: requireNumber(gv["EnterPartyCustomerRate"], "GameConstValue.EnterPartyCustomerRate"),
          startGold: requireNumber(gv["Start_Gold"], "GameConstValue.Start_Gold"),
        },
        "extracted",
        "GameConstValue + DR_SushiBar.unity + Staff_Dave.prefab",
      ),
      serverMovement: tag(
        {
          defaultSpeed: requireNumber(staffDaveDefaultSpeed, "Staff_Dave.speed"),
          staminaInit: requireNumber(staffDaveMoveData?.["staminaInit"], "DaveMoveDataData.staminaInit"),
          staminaMax: requireNumber(staffDaveMoveData?.["staminaMax"], "DaveMoveDataData.staminaMax"),
          staminaZeroPenaltyTimeSec: requireNumber(staffDaveMoveData?.["staminaZeroPenaltyTime"], "DaveMoveDataData.staminaZeroPenaltyTime"),
          staminaZeroPenaltyRecover: requireNumber(staffDaveMoveData?.["staminaZeroPenaltyRecover"], "DaveMoveDataData.staminaZeroPenaltyRecover"),
          moveThreshold: requireNumber(staffDaveMoveData?.["moveThreshold"], "DaveMoveDataData.moveThreshold"),
          modes: staffDaveMoveData?.["_datas"] ?? [],
        },
        "extracted",
        "Staff_Dave.prefab + DaveMoveDataData.asset",
      ),
      greenTeaPour: tag(
        {
          preCheckDelaySec: requireNumber(greenTeaChecker?.["m_PreCheckDelay"], "greenTeaChecker.m_PreCheckDelay"),
          autoCheckTimeSec: requireNumber(greenTeaChecker?.["m_AutoCheckTime"], "greenTeaChecker.m_AutoCheckTime"),
          maxCountInGlass: requireNumber(greenTeaChecker?.["m_MaxCountInGlass"], "greenTeaChecker.m_MaxCountInGlass"),
          resultGoodRangeHint: greenTeaChecker?.["m_ResultGoodRange"] ?? null,
          thresholds: greenTeaTable?.["m_Probability"] ?? [],
          bands: greenTeaTable?.["m_OriginObj"] ?? [],
          payoutMultipliers: toPairMap(liquidRates),
          drinkBasePayByBit: toPairMap(liquidPay),
          exitAfterDelaySec: requireNumber(liquidSettings?.["m_ExitAfterDelay"], "QTECoreLiquidSettings.m_ExitAfterDelay"),
        },
        "extracted",
        "DR_SushiBar.unity + QTECoreLiquidSettings.asset",
      ),
      draftBeerPour: tag(
        {
          preCheckDelaySec: requireNumber(draftBeerChecker?.["m_PreCheckDelay"], "draftBeerChecker.m_PreCheckDelay"),
          autoCheckTimeSec: requireNumber(draftBeerChecker?.["m_AutoCheckTime"], "draftBeerChecker.m_AutoCheckTime"),
          maxCountInGlass: requireNumber(draftBeerChecker?.["m_MaxCountInGlass"], "draftBeerChecker.m_MaxCountInGlass"),
          resultGoodRangeHint: draftBeerChecker?.["m_ResultGoodRange"] ?? null,
          thresholds: draftBeerTable?.["m_Probability"] ?? [],
          bands: draftBeerTable?.["m_OriginObj"] ?? [],
        },
        "extracted",
        "DR_SushiBar.unity",
      ),
      wasabi: {
        wheelSpeed: tag(requireNumber(wasabiSettings?.["m_WheelSpeed"], "QTEWasabiGratersSettings.m_WheelSpeed"), "extracted", "QTEWasabiGratersSettings.asset"),
        gratersThreshold: tag(requireNumber(wasabiSettings?.["m_GratersThreshold"], "QTEWasabiGratersSettings.m_GratersThreshold"), "extracted", "QTEWasabiGratersSettings.asset"),
        gratersDelaySec: tag(requireNumber(wasabiSettings?.["m_GratersDelay"], "QTEWasabiGratersSettings.m_GratersDelay"), "extracted", "QTEWasabiGratersSettings.asset"),
        resultAfterDelaySec: tag(requireNumber(wasabiSettings?.["m_ResultAfterDelay"], "QTEWasabiGratersSettings.m_ResultAfterDelay"), "extracted", "QTEWasabiGratersSettings.asset"),
        lowWarningBlinkRatio: tag(requireNumber(wasabiBlinkRatio, "DR_SushiBar.WasabiGauge.m_TweenBlinkRate"), "extracted", "DR_SushiBar.unity (WasabiGauge)"),
        consumePerServedDish: tag(
          1,
          "estimated",
          "Provisional assumption of 1 charge consumed per plated dish against extracted CookStar.MaxWasibiCount; not extracted from a serialized field or runtime measurement",
        ),
      },
      dishScaling: {
        maxLevel: tag(recipeMaxLevel, "extracted", "DR_GameData_SushiBar.Recipe.MaxLevel (max across rows)"),
        priceLevelMultiplierAtMax: tag(
          3.7,
          "estimated",
          "Provisional Lv.1..10 enhancement multiplier (+30% linear step assumption); not serialized as a standalone field in Recipe",
        ),
        enhanceIngredientCurve: tag(
          [2, 3, 5, 8, 12, 18, 27, 40, 60],
          "estimated",
          "Provisional escalating ingredient count curve for Lv.1->Lv.10; not extracted from Recipe",
        ),
        recipeCount: tag(recipeRows.length, "extracted", "DR_GameData_SushiBar.Recipe"),
      },
      recipes: recipeRows.map((r) => ({
        tid: Number(r["TID"]),
        type: String(r["Type"] ?? ""),
        dlcType: Number(r["DLCType"] ?? 0),
        ingredientTids: Array.isArray(r["IngredientIDList"]) ? r["IngredientIDList"] : [],
        ingredientQuantities: Array.isArray(r["IngredientQuantityList"]) ? r["IngredientQuantityList"] : [],
        maxLevel: Number(r["MaxLevel"] ?? 10),
        baseTaste: Number(r["BaseTasteValue"] ?? 0),
        repeatStudyTaste: Number(r["RepeatStudyTasteValue"] ?? 0),
        researchCost: Number(r["ResearchCost"] ?? 0),
        plateCount: Number(r["PlateCount"] ?? 1),
        price: Number(r["Price"] ?? 0),
        salesTimePerPlateSec: Number(r["SalesTimePerPlate"] ?? 0),
        zoneCode: Number(r["ContentsZoneCode"] ?? 0),
        source: "extracted" as const,
      })),
      customerSummary: tag(
        {
          totalCount: customerRows.length,
          blueholeCount: blueholeCustomers.length,
          avgEnterSpeed: numAvg(blueholeCustomers.map((c) => Number(c["EnterSpeed"] ?? 0))),
          avgExitSpeed: numAvg(blueholeCustomers.map((c) => Number(c["ExitSpeed"] ?? 0))),
          avgAngryExitSpeed: numAvg(blueholeCustomers.map((c) => Number(c["AngryExitSpeed"] ?? 0))),
          avgThrowTrashChance: numAvg(blueholeCustomers.map((c) => Number(c["ThrowTrashChance"] ?? 0))),
          avgPreOrderDrinkChance: numAvg(blueholeCustomers.map((c) => Number(c["PreOrderDrinkChance"] ?? 0))),
          avgOrderDrinkChance: numAvg(blueholeCustomers.map((c) => Number(c["OrderDrinkChance"] ?? 0))),
        },
        "extracted",
        "DR_GameData_NPC.Customer",
      ),
      customerEatTiers: customerEatRows.map((r) => ({
        tid: Number(r["TID"]),
        level: Number(r["Level"]),
        preOrderDelaySec: Number(r["PreOrderDelay"]),
        orderTimeSec: Number(r["OrderTime"]),
        maxServingWaitSec: Number(r["MaxServingWaitTime"]),
        maxEndureAngerSec: Number(r["MaxEndureAngerTime"]),
        maxDrinkWaitSec: Number(r["MaxDrinkWaitTime"]),
        maxEndureDrinkWaitSec: Number(r["MaxEndureDrinkWaitTime"]),
        eatingTimeSec: Number(r["EatingTime"]),
        afterEatDelaySec: Number(r["AfterEatDelay"]),
        fullValueRange: String(r["FullValueRange"] ?? ""),
        source: "extracted" as const,
      })),
      staffHireTiers: tag(
        {
          tierCost: staffHireSettings?.["tierCost"] ?? [],
          tierHireMax: staffHireSettings?.["tierHireMax"] ?? [],
        },
        "extracted",
        "SushiBar staff recruit ScriptableObject",
      ),
      staffRoster: staffRows.map((s) => ({
        tid: Number(s["TID"]),
        rank: Number(s["Rank"]),
        employType: Number(s["EmployType"]),
        maxLevel: Number(s["MaxLevel"]),
        baseCharm: Number(s["BaseCharm"]),
        addCharm: Number(s["AddCharm"]),
        baseCook: Number(s["BaseCook"]),
        addCook: Number(s["AddCook"]),
        baseDispatch: Number(s["BaseDispatch"]),
        addDispatch: Number(s["AddDispatch"]),
        baseSpeed: Number(s["BaseSpeed"]),
        addSpeed: Number(s["AddSpeed"]),
        servedDelaySec: Number(s["ServedDelay"]),
        dailyPayGold: Number(s["Pay"]),
        source: "extracted" as const,
      })),
      staffSkills: staffSkillRows.map((sk) => ({
        tid: Number(sk["TID"]),
        type: Number(sk["Type"]),
        position: Number(sk["Position"]),
        level: Number(sk["Level"]),
        chance: Number(sk["Chance"]),
        value: Number(sk["Value"]),
        maxDurationSec: Number(sk["MaxDuration"]),
        source: "extracted" as const,
      })),
      cookstaRanks: cookStars.map((c) => {
        const reqIds = Array.isArray(c["RequiredConditionList"])
          ? (c["RequiredConditionList"] as number[])
          : [];
        const conditions = reqIds
          .filter((id) => id > 0)
          .map((id) => {
            const cond = condByTid.get(id);
            return {
              tid: id,
              type: Number(cond?.["ConditionType"] ?? 0),
              key: String(cond?.["ConditionText"] ?? ""),
              value: Number(cond?.["ConditionValue"] ?? 0),
            };
          });
        return {
          tid: Number(c["TID"]),
          gradeCode: Number(c["GradeCode"]),
          rankKey: String(c["RankNameText"] ?? ""),
          autoRankUp: Boolean(c["AutoRankUp"]),
          unlockMenuSlots: Number(c["UnlockMenuSlotCount"]),
          barTableRateRange: String(c["BarTableRateRange"] ?? ""),
          maxHallStaff: Number(c["MaxHallStaffCount"]),
          maxKitchenStaff: Number(c["MaxKitchenStaffCount"]),
          maxHireCount: Number(c["MaxHireCount"]),
          customerVisitIntervalSec: Number(c["CustomerVisitInterval"]),
          defaultCookValue: Number(c["DefaultCookValue"]),
          operatingExpenseGold: Number(c["SushiBarExpenses"]),
          normalCustomerLevels: c["NormalCustomerLevelList"] ?? [],
          normalCustomerChances: c["NormalCustomerChancesList"] ?? [],
          fixedFullValue: Number(c["FixedFullValue"]),
          maxCookingSlots: Number(c["MaxCookingSlot"]),
          maxWasabiCount: Number(c["MaxWasibiCount"]),
          wasabiGrindAmount: Number(c["WasabiAmount"]),
          cleanTipGold: Number(c["CleanTip"]),
          feedbackProbabilityPct: Number(c["FeedbackProbability"]),
          lockedSeats: c["LockSeatNumList"] ?? [],
          conditions,
          source: "extracted" as const,
        };
      }),
    },
  };

  oracle.provenanceSummary = countProvenanceTags(oracle);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(oracle, null, 2)}\n`, "utf-8");

  console.log(
    `[oracle-dump] Wrote ${outPath} (Unity ${ggm.unityVersion}, ${ggm.timeManager["tickRateHz"] ?? "?"} Hz, ` +
      `${species.length} fish [${fishSpecByTid.size} with speed specs], ${recipeRows.length} recipes, ` +
      `${cookStars.length} rank tiers, ${staffRows.length} staff; ` +
      `tags: extracted=${oracle.provenanceSummary.extracted}, measured=${oracle.provenanceSummary.measured}, ` +
      `estimated=${oracle.provenanceSummary.estimated}, design=${oracle.provenanceSummary.design}).`,
  );
}

main();
