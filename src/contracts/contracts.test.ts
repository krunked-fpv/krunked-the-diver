import { describe, expect, it } from "vitest";
import {
  ASSET_KEY_SET,
  ASSET_MANIFEST,
  AUDIO_KEY_SET,
  AUDIO_MANIFEST,
  PACK_SCHEMA_VERSION,
} from "../assets/manifest.js";
import {
  CONTRACT_VERSION,
  DEBUG_BRIDGE_GLOBAL_KEY,
  DEFAULT_CONTROLS_PROFILE,
  DEFAULT_RENDER_SETTINGS,
  MAX_SERVICE_SEATS,
  NIGHT_DIVE_PENALTY_SEC,
  SAVE_SCHEMA_VERSION,
  SAVE_STORAGE_KEY,
  SERVICE_AFTER_NIGHT_DIVE_SEC,
  SERVICE_DURATION_SEC,
  SERVICE_LAST_SPURT_RATIO,
  SIM_FIXED_DT,
  SIM_TICK_HZ,
  computeSimStateHash,
  createInitialSimState,
  createNeutralInputFrame,
  fnv1a32Hex,
} from "./index.js";

describe("Wave 0 frozen contracts", () => {
  it("locks core timing, rendering, storage, and bridge identifiers", () => {
    expect(CONTRACT_VERSION).toBe(1);
    expect(SAVE_SCHEMA_VERSION).toBe(1);
    expect(SAVE_STORAGE_KEY).toBe("krunked_the_diver_save_v1");
    expect(DEBUG_BRIDGE_GLOBAL_KEY).toBe("__KRUNKED_DEBUG__");
    expect(SIM_TICK_HZ).toBe(50);
    expect(SIM_FIXED_DT).toBe(0.02);
    expect(DEFAULT_RENDER_SETTINGS.targetFps).toBe(120);
    expect(DEFAULT_RENDER_SETTINGS.classicTickSnap).toBe(false);
    expect(DEFAULT_RENDER_SETTINGS.assetPack).toBe("builtin");
    expect(DEFAULT_CONTROLS_PROFILE.gamepadDeadzone).toBeGreaterThan(0);
    expect(SERVICE_DURATION_SEC).toBe(90);
    expect(NIGHT_DIVE_PENALTY_SEC).toBe(36);
    expect(SERVICE_AFTER_NIGHT_DIVE_SEC).toBe(54);
    expect(SERVICE_LAST_SPURT_RATIO).toBe(0.142);
    expect(MAX_SERVICE_SEATS).toBe(14);
  });

  it("produces deterministic FNV-1a initial state hashes across runs", () => {
    const a = createInitialSimState(42);
    const b = createInitialSimState(42);
    const c = createInitialSimState(43);

    expect(a.stateHash).toMatch(/^[0-9a-f]{8}$/);
    expect(a.stateHash).toBe(b.stateHash);
    expect(a.stateHash).not.toBe(c.stateHash);
    expect(fnv1a32Hex("")).toBe("811c9dc5");

    const { stateHash, ...rest } = JSON.parse(JSON.stringify(a)) as typeof a;
    expect(computeSimStateHash(rest)).toBe(stateHash);
  });

  it("normalizes seed zero to canonical non-zero default", () => {
    const s = createInitialSimState(0);
    expect(s.seed).toBe(0x4b524e4b);
    expect(s.rngState).toBe(0x4b524e4b);
  });

  it("creates neutral input frames and clean initial meta state", () => {
    const frame = createNeutralInputFrame(12);
    expect(frame.tick).toBe(12);
    expect(frame.moveX).toBe(0);
    expect(frame.moveY).toBe(0);
    expect(frame.dashHeld).toBe(false);
    expect(frame.command).toBeNull();

    const state = createInitialSimState(99);
    expect(state.phase).toBe("title");
    expect(state.dive).toBeNull();
    expect(state.sushi).toBeNull();
    expect(state.meta.gear.o2TankLevel).toBe(1);
    expect(state.meta.gear.divingSuitLevel).toBe(1);
    expect(state.meta.gear.cargoBoxLevel).toBe(1);
    expect(state.meta.reputation.rank).toBe("coal");
  });

  it("maintains unique snake_case sprite and audio manifest keys", () => {
    expect(PACK_SCHEMA_VERSION).toBe(1);
    expect(ASSET_MANIFEST.length).toBeGreaterThan(0);
    expect(AUDIO_MANIFEST.length).toBeGreaterThan(0);
    expect(ASSET_KEY_SET.size).toBe(ASSET_MANIFEST.length);
    expect(AUDIO_KEY_SET.size).toBe(AUDIO_MANIFEST.length);
  });
});
