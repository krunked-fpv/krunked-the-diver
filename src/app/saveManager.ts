/**
 * Schema-validated localStorage persistence (`krunked_the_diver_save_v1`)
 * with FNV-1a integrity checksum and automatic non-throwing corruption recovery.
 */
import {
  DEFAULT_CONTROLS_PROFILE,
  DEFAULT_RENDER_SETTINGS,
  SAVE_SCHEMA_VERSION,
  SAVE_STORAGE_KEY,
  createInitialMetaState,
  fnv1a32Hex,
  type AssetPackMode,
  type CatchQualityStar,
  type ColorblindPalette,
  type ControlsProfile,
  type GearUpgradeKey,
  type MetaState,
  type PixelScaleOption,
  type RecipeProgress,
  type RenderSettings,
  type ReputationRank,
  type SaveData,
  type SaveDataPayload,
  type SimState,
  type SpeciesDiscoveryRecord,
  type StaffAssignment,
  type StaffRosterEntry,
  type TargetFps,
  type TimeOfDay,
  type WeatherKind,
} from "../contracts/index.js";
import { MAX_STAFF_LEVEL, getMaxGearLevel, getMinGearLevel, getStaffById } from "../data/index.js";
import { DEFAULT_RNG_SEED, finalizeSimState, refundMenuStockToPantry } from "../sim/index.js";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface PersistedSaveDataPayload extends SaveDataPayload {
  readonly rngState?: number;
  readonly diveAttempts?: number;
}

export interface PersistedSaveData extends PersistedSaveDataPayload {
  readonly checksum: string;
}

export interface SaveLoadResult {
  readonly ok: boolean;
  readonly hasExistingSave: boolean;
  readonly recovered: boolean;
  readonly reason: string | null;
  readonly data: PersistedSaveData;
}

const VALID_TIME_OF_DAY = new Set<TimeOfDay>(["morning", "afternoon", "evening"]);
const VALID_WEATHER = new Set<WeatherKind>(["sunny", "rain", "heavy_rain", "fog"]);
const VALID_FPS = new Set<TargetFps>([30, 60, 90, 120]);
const VALID_PALETTE = new Set<ColorblindPalette>(["none", "deuteranopia", "protanopia", "tritanopia"]);
const VALID_PIXEL_SCALE = new Set<PixelScaleOption>(["auto", 1, 2, 3, 4]);
const VALID_PACK = new Set<AssetPackMode>(["builtin", "custom"]);
const VALID_RANK = new Set<ReputationRank>(["coal", "bronze", "silver", "gold", "platinum", "diamond"]);
const VALID_STAFF_ASSIGNMENT = new Set<StaffAssignment>(["unassigned", "hall", "kitchen", "dispatch"]);
const VALID_BLUEPRINT_KEY = /^[a-z0-9:_-]{1,64}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function finiteNumber(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return v < min ? min : v > max ? max : v;
}

function clampGear(key: GearUpgradeKey, raw: unknown): number {
  const min = getMinGearLevel(key);
  const max = getMaxGearLevel(key);
  return Math.round(finiteNumber(raw, min, min, max));
}

function normalizeRngState(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const normalized = raw >>> 0;
  return normalized === 0 ? DEFAULT_RNG_SEED : normalized;
}

function deriveFallbackRngState(seed: number, day: number, diveAttempts: number): number {
  const base = (seed ^ Math.imul(day, 0x9e3779b1)) >>> 0;
  if (diveAttempts <= 0) return base || DEFAULT_RNG_SEED;
  return (base ^ Math.imul(diveAttempts, 0x85ebca6b)) >>> 0 || DEFAULT_RNG_SEED;
}

export function computeSaveChecksum(payload: PersistedSaveDataPayload): string {
  return fnv1a32Hex(JSON.stringify(payload));
}

export function buildSaveData(
  state: SimState,
  renderSettings: RenderSettings,
  controlsProfile: ControlsProfile,
  savedAtIso = new Date().toISOString(),
  diveAttempts?: number,
): PersistedSaveData {
  const meta =
    state.phase === "sushi_prep" || state.phase === "sushi_service"
      ? refundMenuStockToPantry(state.meta, state.sushi)
      : state.meta;
  const seed = state.seed >>> 0 || DEFAULT_RNG_SEED;
  const rngState = state.rngState >>> 0 || DEFAULT_RNG_SEED;
  const normalizedAttempts = Math.max(
    meta.lifetime.totalDives,
    Math.floor(finiteNumber(diveAttempts, 0, 0, 1_000_000)),
  );
  const payload: PersistedSaveDataPayload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAtIso,
    seed,
    rngState,
    diveAttempts: normalizedAttempts,
    day: Math.max(1, Math.floor(state.day)),
    timeOfDay: state.timeOfDay,
    weather: state.weather,
    forecast: [...state.forecast],
    nightDiveUsedToday: state.nightDiveUsedToday,
    meta,
    renderSettings,
    controlsProfile,
  };
  return {
    ...payload,
    checksum: computeSaveChecksum(payload),
  };
}

export function createDefaultSaveData(seed = DEFAULT_RNG_SEED): PersistedSaveData {
  const normalizedSeed = seed >>> 0 || DEFAULT_RNG_SEED;
  const payload: PersistedSaveDataPayload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAtIso: "1970-01-01T00:00:00.000Z",
    seed: normalizedSeed,
    rngState: normalizedSeed,
    diveAttempts: 0,
    day: 1,
    timeOfDay: "morning",
    weather: "sunny",
    forecast: ["sunny", "sunny"],
    nightDiveUsedToday: false,
    meta: createInitialMetaState(),
    renderSettings: { ...DEFAULT_RENDER_SETTINGS },
    controlsProfile: {
      ...DEFAULT_CONTROLS_PROFILE,
      keyboardBindings: { ...DEFAULT_CONTROLS_PROFILE.keyboardBindings },
    },
  };
  return {
    ...payload,
    checksum: computeSaveChecksum(payload),
  };
}

function validateAndNormalizePayload(
  raw: unknown,
): { ok: true; data: PersistedSaveData } | { ok: false; reason: string } {
  if (!isRecord(raw)) return { ok: false, reason: "root is not an object" };
  if (raw["schemaVersion"] !== SAVE_SCHEMA_VERSION) {
    return { ok: false, reason: `unsupported schemaVersion: ${String(raw["schemaVersion"])}` };
  }
  const checksum = raw["checksum"];
  if (typeof checksum !== "string" || !/^[0-9a-f]{8}$/.test(checksum)) {
    return { ok: false, reason: "invalid checksum format" };
  }

  const { checksum: _omit, ...payloadCandidate } = raw;
  const expected = fnv1a32Hex(JSON.stringify(payloadCandidate));
  if (checksum !== expected) {
    return { ok: false, reason: "checksum mismatch" };
  }

  const metaRaw = raw["meta"];
  if (!isRecord(metaRaw) || !isRecord(metaRaw["gear"]) || !isRecord(metaRaw["lifetime"])) {
    return { ok: false, reason: "missing required meta blocks" };
  }
  if (typeof metaRaw["gold"] !== "number" || !Number.isFinite(metaRaw["gold"]) || metaRaw["gold"] < 0) {
    return { ok: false, reason: "invalid meta.gold" };
  }
  if (!VALID_TIME_OF_DAY.has(raw["timeOfDay"] as TimeOfDay)) {
    return { ok: false, reason: "invalid timeOfDay" };
  }
  if (!VALID_WEATHER.has(raw["weather"] as WeatherKind)) {
    return { ok: false, reason: "invalid weather" };
  }

  const baseMeta = createInitialMetaState();
  const gearRaw = metaRaw["gear"];
  const pantry: Record<string, number> = {};
  if (isRecord(metaRaw["pantry"])) {
    for (const [k, v] of Object.entries(metaRaw["pantry"])) {
      if (typeof k === "string" && k.length > 0 && typeof v === "number" && Number.isFinite(v) && v > 0) {
        pantry[k] = Math.floor(v);
      }
    }
  }

  const discoveredSpecies: Record<string, SpeciesDiscoveryRecord> = {};
  if (isRecord(metaRaw["discoveredSpecies"])) {
    for (const [k, v] of Object.entries(metaRaw["discoveredSpecies"])) {
      if (!isRecord(v)) continue;
      const starRaw = Math.round(finiteNumber(v["bestStar"], 1, 1, 3));
      const bestStar: CatchQualityStar = starRaw === 3 ? 3 : starRaw === 2 ? 2 : 1;
      discoveredSpecies[k] = {
        caughtCount: Math.max(0, Math.floor(finiteNumber(v["caughtCount"], 0, 0, 1_000_000))),
        bestStar,
        heaviestKg: finiteNumber(v["heaviestKg"], 0, 0, 10_000),
      };
    }
  }

  const ownedFirearmIds = Array.isArray(gearRaw["ownedFirearmIds"])
    ? [...new Set(gearRaw["ownedFirearmIds"].filter((id): id is string => typeof id === "string" && id.length > 0))]
    : [];
  const equippedFirearmId =
    typeof gearRaw["equippedFirearmId"] === "string" && ownedFirearmIds.includes(gearRaw["equippedFirearmId"])
      ? gearRaw["equippedFirearmId"]
      : null;

  const weaponBlueprints: Record<string, number> = {};
  if (isRecord(gearRaw["weaponBlueprints"])) {
    for (const [k, v] of Object.entries(gearRaw["weaponBlueprints"])) {
      if (VALID_BLUEPRINT_KEY.test(k) && typeof v === "number" && Number.isFinite(v) && v >= 0) {
        const normalized = Math.floor(Math.min(99_999, v));
        if (normalized > 0) weaponBlueprints[k] = normalized;
      }
    }
  }

  const seenStaffIds = new Set<string>();
  const staff: StaffRosterEntry[] = [];
  if (Array.isArray(metaRaw["staff"])) {
    for (const entry of metaRaw["staff"]) {
      if (!isRecord(entry) || typeof entry["staffId"] !== "string" || seenStaffIds.has(entry["staffId"])) {
        continue;
      }
      if (!getStaffById(entry["staffId"])) continue;
      seenStaffIds.add(entry["staffId"]);
      const rawAssign = entry["assignment"] as StaffAssignment;
      staff.push({
        staffId: entry["staffId"],
        level: Math.floor(finiteNumber(entry["level"], 1, 1, MAX_STAFF_LEVEL)),
        assignment: VALID_STAFF_ASSIGNMENT.has(rawAssign) ? rawAssign : "unassigned",
        dispatchDaysRemaining: Math.floor(finiteNumber(entry["dispatchDaysRemaining"], 0, 0, 30)),
      });
    }
  }

  const recruitCandidates = Array.isArray(metaRaw["recruitCandidates"])
    ? [
        ...new Set(
          metaRaw["recruitCandidates"].filter(
            (id): id is string => typeof id === "string" && !seenStaffIds.has(id) && Boolean(getStaffById(id)),
          ),
        ),
      ].slice(0, 6)
    : [];

  const recipes: RecipeProgress[] = [];
  if (Array.isArray(metaRaw["recipes"])) {
    for (const entry of metaRaw["recipes"]) {
      if (!isRecord(entry) || typeof entry["recipeId"] !== "string" || entry["recipeId"].length === 0) continue;
      recipes.push({
        recipeId: entry["recipeId"],
        unlocked: Boolean(entry["unlocked"]),
        level: Math.floor(finiteNumber(entry["level"], 1, 1, 10)),
        timesServed: Math.floor(finiteNumber(entry["timesServed"], 0, 0, 1_000_000)),
      });
    }
  }

  const repRaw = isRecord(metaRaw["reputation"]) ? metaRaw["reputation"] : {};
  const rankCandidate = repRaw["rank"] as ReputationRank;
  const reputation = {
    rank: VALID_RANK.has(rankCandidate) ? rankCandidate : baseMeta.reputation.rank,
    likes: Math.floor(finiteNumber(repRaw["likes"], 0, 0, 10_000_000)),
    highestDishTaste: Math.floor(finiteNumber(repRaw["highestDishTaste"], 0, 0, 10_000)),
    researchedRecipeCount: Math.floor(finiteNumber(repRaw["researchedRecipeCount"], 0, 0, 1_000)),
    bestNightRevenueGold: Math.floor(finiteNumber(repRaw["bestNightRevenueGold"], 0, 0, 100_000_000)),
  };

  const lifeRaw = metaRaw["lifetime"];
  const meta: MetaState = {
    ...baseMeta,
    gold: Math.floor(finiteNumber(metaRaw["gold"], 0, 0, 100_000_000)),
    pearlTokens: Math.floor(finiteNumber(metaRaw["pearlTokens"], 0, 0, 1_000_000)),
    pantry,
    recipes,
    gear: {
      o2TankLevel: clampGear("o2TankLevel", gearRaw["o2TankLevel"]),
      divingSuitLevel: clampGear("divingSuitLevel", gearRaw["divingSuitLevel"]),
      cargoBoxLevel: clampGear("cargoBoxLevel", gearRaw["cargoBoxLevel"]),
      harpoonLevel: clampGear("harpoonLevel", gearRaw["harpoonLevel"]),
      knifeLevel: clampGear("knifeLevel", gearRaw["knifeLevel"]),
      salvageDroneLevel: clampGear("salvageDroneLevel", gearRaw["salvageDroneLevel"]),
      ownedFirearmIds,
      equippedFirearmId,
      weaponBlueprints,
    },
    staff,
    recruitCandidates,
    discoveredSpecies,
    reputation,
    lifetime: {
      totalDives: Math.floor(finiteNumber(lifeRaw["totalDives"], 0, 0, 1_000_000)),
      failedDives: Math.floor(finiteNumber(lifeRaw["failedDives"], 0, 0, 1_000_000)),
      totalNightsServed: Math.floor(finiteNumber(lifeRaw["totalNightsServed"], 0, 0, 1_000_000)),
      totalFishCaught: Math.floor(finiteNumber(lifeRaw["totalFishCaught"], 0, 0, 1_000_000)),
      totalDishesServed: Math.floor(finiteNumber(lifeRaw["totalDishesServed"], 0, 0, 1_000_000)),
      totalGoldEarned: Math.floor(finiteNumber(lifeRaw["totalGoldEarned"], 0, 0, 1_000_000_000)),
      deepestMeters: finiteNumber(lifeRaw["deepestMeters"], 0, 0, 1000),
    },
    lastDiveSummary: null,
    lastNightSummary: null,
  };

  const rsRaw = isRecord(raw["renderSettings"]) ? raw["renderSettings"] : {};
  const renderSettings: RenderSettings = {
    targetFps: VALID_FPS.has(rsRaw["targetFps"] as TargetFps)
      ? (rsRaw["targetFps"] as TargetFps)
      : DEFAULT_RENDER_SETTINGS.targetFps,
    classicTickSnap:
      typeof rsRaw["classicTickSnap"] === "boolean"
        ? rsRaw["classicTickSnap"]
        : DEFAULT_RENDER_SETTINGS.classicTickSnap,
    pixelScale: VALID_PIXEL_SCALE.has(rsRaw["pixelScale"] as PixelScaleOption)
      ? (rsRaw["pixelScale"] as PixelScaleOption)
      : DEFAULT_RENDER_SETTINGS.pixelScale,
    reducedMotion:
      typeof rsRaw["reducedMotion"] === "boolean"
        ? rsRaw["reducedMotion"]
        : DEFAULT_RENDER_SETTINGS.reducedMotion,
    screenShakeScale: finiteNumber(rsRaw["screenShakeScale"], DEFAULT_RENDER_SETTINGS.screenShakeScale, 0, 1.5),
    colorblindPalette: VALID_PALETTE.has(rsRaw["colorblindPalette"] as ColorblindPalette)
      ? (rsRaw["colorblindPalette"] as ColorblindPalette)
      : DEFAULT_RENDER_SETTINGS.colorblindPalette,
    showFpsOverlay:
      typeof rsRaw["showFpsOverlay"] === "boolean"
        ? rsRaw["showFpsOverlay"]
        : DEFAULT_RENDER_SETTINGS.showFpsOverlay,
    showDepthGuide:
      typeof rsRaw["showDepthGuide"] === "boolean"
        ? rsRaw["showDepthGuide"]
        : DEFAULT_RENDER_SETTINGS.showDepthGuide,
    masterVolume: finiteNumber(rsRaw["masterVolume"], DEFAULT_RENDER_SETTINGS.masterVolume, 0, 1),
    musicVolume: finiteNumber(rsRaw["musicVolume"], DEFAULT_RENDER_SETTINGS.musicVolume, 0, 1),
    sfxVolume: finiteNumber(rsRaw["sfxVolume"], DEFAULT_RENDER_SETTINGS.sfxVolume, 0, 1),
    assetPack: VALID_PACK.has(rsRaw["assetPack"] as AssetPackMode)
      ? (rsRaw["assetPack"] as AssetPackMode)
      : DEFAULT_RENDER_SETTINGS.assetPack,
  };

  const cpRaw = isRecord(raw["controlsProfile"]) ? raw["controlsProfile"] : {};
  const controlsProfile: ControlsProfile = {
    keyboardBindings: { ...DEFAULT_CONTROLS_PROFILE.keyboardBindings },
    gamepadDeadzone: finiteNumber(cpRaw["gamepadDeadzone"], DEFAULT_CONTROLS_PROFILE.gamepadDeadzone, 0.05, 0.45),
    touchOverlayOpacity: finiteNumber(cpRaw["touchOverlayOpacity"], DEFAULT_CONTROLS_PROFILE.touchOverlayOpacity, 0.12, 0.85),
    touchOverlayScale: finiteNumber(cpRaw["touchOverlayScale"], DEFAULT_CONTROLS_PROFILE.touchOverlayScale, 0.75, 1.4),
  };

  const rawForecast = Array.isArray(raw["forecast"])
    ? raw["forecast"].filter((w): w is WeatherKind => VALID_WEATHER.has(w as WeatherKind))
    : [];
  const forecast: WeatherKind[] =
    rawForecast.length >= 2 ? [rawForecast[0]!, rawForecast[1]!] : ["sunny", "sunny"];

  const seed = (typeof raw["seed"] === "number" ? raw["seed"] >>> 0 : DEFAULT_RNG_SEED) || DEFAULT_RNG_SEED;
  const day = Math.max(1, Math.floor(finiteNumber(raw["day"], 1, 1, 99999)));
  const diveAttempts = Math.max(
    meta.lifetime.totalDives,
    Math.floor(finiteNumber(raw["diveAttempts"], meta.lifetime.totalDives, 0, 1_000_000)),
  );
  const rngState = normalizeRngState(raw["rngState"]) ?? deriveFallbackRngState(seed, day, diveAttempts);

  const normalizedPayload: PersistedSaveDataPayload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAtIso: typeof raw["savedAtIso"] === "string" ? raw["savedAtIso"] : "1970-01-01T00:00:00.000Z",
    seed,
    rngState,
    diveAttempts,
    day,
    timeOfDay: raw["timeOfDay"] as TimeOfDay,
    weather: raw["weather"] as WeatherKind,
    forecast,
    nightDiveUsedToday: Boolean(raw["nightDiveUsedToday"]),
    meta,
    renderSettings,
    controlsProfile,
  };

  return {
    ok: true,
    data: {
      ...normalizedPayload,
      checksum: computeSaveChecksum(normalizedPayload),
    },
  };
}

export function parseSaveJson(
  rawJson: string,
): { ok: true; data: PersistedSaveData } | { ok: false; reason: string } {
  if (typeof rawJson !== "string" || rawJson.length === 0 || rawJson.length > 512_000) {
    return { ok: false, reason: "empty or oversized save payload" };
  }
  try {
    const parsed: unknown = JSON.parse(rawJson);
    return validateAndNormalizePayload(parsed);
  } catch {
    return { ok: false, reason: "malformed JSON" };
  }
}

export function hydrateSimStateFromSave(
  save: SaveData & Partial<Pick<PersistedSaveData, "rngState" | "diveAttempts">>,
  phase: SimState["phase"] = "title",
): SimState {
  const seed = save.seed >>> 0 || DEFAULT_RNG_SEED;
  const attempts = Math.max(
    save.meta.lifetime.totalDives,
    Math.floor(finiteNumber(save.diveAttempts, 0, 0, 1_000_000)),
  );
  const rngState = normalizeRngState(save.rngState) ?? deriveFallbackRngState(seed, save.day, attempts);
  return finalizeSimState({
    schemaVersion: 1,
    tick: 0,
    seed,
    rngState,
    phase,
    previousPhase: null,
    day: save.day,
    timeOfDay: save.timeOfDay,
    weather: save.weather,
    forecast: [...save.forecast],
    nightDiveUsedToday: save.nightDiveUsedToday,
    paused: false,
    hitstopTicks: 0,
    dive: null,
    sushi: null,
    meta: save.meta,
  });
}

function defaultBrowserStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export class SaveManager {
  private readonly storage: StorageLike | null;
  private readonly key: string;
  private diveAttempts = 0;

  constructor(storage: StorageLike | null = defaultBrowserStorage(), key = SAVE_STORAGE_KEY) {
    this.storage = storage;
    this.key = key;
  }

  resetDiveAttempts(): void {
    this.diveAttempts = 0;
  }

  load(): SaveLoadResult {
    if (!this.storage) {
      return { ok: true, hasExistingSave: false, recovered: false, reason: null, data: createDefaultSaveData() };
    }
    let raw: string | null = null;
    try {
      raw = this.storage.getItem(this.key);
    } catch {
      return { ok: false, hasExistingSave: false, recovered: true, reason: "storage read failed", data: createDefaultSaveData() };
    }
    if (raw === null) {
      this.diveAttempts = 0;
      return { ok: true, hasExistingSave: false, recovered: false, reason: null, data: createDefaultSaveData() };
    }
    const parsed = parseSaveJson(raw);
    if (!parsed.ok) {
      // Recover cleanly without throwing and heal corrupt slot with fresh valid payload
      const fresh = createDefaultSaveData();
      this.diveAttempts = 0;
      this.writeRaw(JSON.stringify(fresh));
      return { ok: false, hasExistingSave: false, recovered: true, reason: parsed.reason, data: fresh };
    }
    this.diveAttempts = Math.max(
      parsed.data.meta.lifetime.totalDives,
      parsed.data.diveAttempts ?? 0,
    );
    return { ok: true, hasExistingSave: true, recovered: false, reason: null, data: parsed.data };
  }

  save(state: SimState, renderSettings: RenderSettings, controlsProfile: ControlsProfile): string {
    this.diveAttempts = Math.max(this.diveAttempts, state.meta.lifetime.totalDives);
    const record = buildSaveData(
      state,
      renderSettings,
      controlsProfile,
      new Date().toISOString(),
      this.diveAttempts,
    );
    const json = JSON.stringify(record);
    this.writeRaw(json);
    return json;
  }

  /**
   * Persist live RNG advance & dive attempt counter on dive launch without mutating
   * boat meta/pantry so refreshing mid-dive cannot save-scum identical Blue Hole spawns.
   */
  recordDiveAttempt(nextRngState: number, savedAtIso = new Date().toISOString()): boolean {
    if (!this.storage) return false;
    let raw: string | null = null;
    try {
      raw = this.storage.getItem(this.key);
    } catch {
      return false;
    }
    if (raw === null) return false;
    const parsed = parseSaveJson(raw);
    if (!parsed.ok) return false;
    const { checksum: _omit, ...base } = parsed.data;
    const nextAttempts = Math.max(this.diveAttempts, base.diveAttempts ?? 0, base.meta.lifetime.totalDives) + 1;
    let rngState = normalizeRngState(nextRngState) ?? DEFAULT_RNG_SEED;
    if (rngState === base.rngState) {
      rngState = (rngState ^ Math.imul(nextAttempts, 0x9e3779b1)) >>> 0 || DEFAULT_RNG_SEED;
    }
    this.diveAttempts = nextAttempts;
    const payload: PersistedSaveDataPayload = {
      ...base,
      savedAtIso,
      rngState,
      diveAttempts: nextAttempts,
    };
    this.writeRaw(JSON.stringify({ ...payload, checksum: computeSaveChecksum(payload) }));
    return true;
  }

  /** Update saved settings/controls on an existing valid checkpoint without overwriting meta mid-service. */
  saveSettings(
    renderSettings: RenderSettings,
    controlsProfile: ControlsProfile,
    savedAtIso = new Date().toISOString(),
  ): boolean {
    if (!this.storage) return false;
    let raw: string | null = null;
    try {
      raw = this.storage.getItem(this.key);
    } catch {
      return false;
    }
    if (raw === null) return false;
    const parsed = parseSaveJson(raw);
    if (!parsed.ok) return false;
    const { checksum: _omit, ...base } = parsed.data;
    const payload: PersistedSaveDataPayload = {
      ...base,
      savedAtIso,
      renderSettings,
      controlsProfile,
    };
    this.writeRaw(JSON.stringify({ ...payload, checksum: computeSaveChecksum(payload) }));
    return true;
  }

  importJson(rawJson: string): PersistedSaveData | null {
    const parsed = parseSaveJson(rawJson);
    if (!parsed.ok) return null;
    this.diveAttempts = Math.max(
      parsed.data.meta.lifetime.totalDives,
      parsed.data.diveAttempts ?? 0,
    );
    this.writeRaw(JSON.stringify(parsed.data));
    return parsed.data;
  }

  private writeRaw(json: string): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(this.key, json);
    } catch {
      // Ignore quota / private-browsing storage rejections safely
    }
  }
}
