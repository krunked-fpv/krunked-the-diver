import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONTROLS_PROFILE,
  DEFAULT_RENDER_SETTINGS,
  SAVE_STORAGE_KEY,
  createInitialSimState,
  createNeutralInputFrame,
} from "../contracts/index.js";
import { ASSET_MANIFEST } from "../assets/manifest.js";
import { buildProceduralAtlas } from "../assets/proceduralPack.js";
import { AxisBaselineCalibrator } from "../input/axisBaseline.js";
import { SaveManager, hydrateSimStateFromSave, type StorageLike } from "./saveManager.js";
import { finalizeSimState, stepSim } from "../sim/index.js";

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };
}

describe("iDiver upgrade persistence and corruption recovery", () => {
  it("persists upgraded gear, gold, and pantry across SaveManager reload", () => {
    const mem = createMemoryStorage();
    const mgr = new SaveManager(mem);

    let s = createInitialSimState(31415);
    s = stepSim(s, { ...createNeutralInputFrame(1), command: { type: "start_new_game", seed: 31415 } }).state;
    s = finalizeSimState({
      ...s,
      day: 3,
      timeOfDay: "afternoon",
      meta: { ...s.meta, gold: 260, pantry: { sunburst_tang: 6 } },
    });
    s = stepSim(s, { ...createNeutralInputFrame(2), command: { type: "buy_gear_upgrade", key: "o2TankLevel" } }).state;
    s = stepSim(s, { ...createNeutralInputFrame(3), command: { type: "buy_gear_upgrade", key: "harpoonLevel" } }).state;

    mgr.save(s, { ...DEFAULT_RENDER_SETTINGS, targetFps: 60 }, DEFAULT_CONTROLS_PROFILE);
    expect(mem.store.has(SAVE_STORAGE_KEY)).toBe(true);

    const loaded = mgr.load();
    expect(loaded.ok).toBe(true);
    expect(loaded.hasExistingSave).toBe(true);
    expect(loaded.recovered).toBe(false);
    expect(loaded.data.day).toBe(3);
    expect(loaded.data.meta.gear.o2TankLevel).toBe(2);
    expect(loaded.data.meta.gear.harpoonLevel).toBe(2);
    expect(loaded.data.meta.gold).toBe(155);
    expect(loaded.data.meta.pantry["sunburst_tang"]).toBe(6);
    expect(loaded.data.renderSettings.targetFps).toBe(60);

    const hydrated = hydrateSimStateFromSave(loaded.data, "boat");
    expect(hydrated.meta.gear.o2TankLevel).toBe(2);
    expect(hydrated.phase).toBe("boat");
  });

  it("recovers safely without throwing from malformed JSON, tampered checksums, and bad schemaVersion", () => {
    const cases = [
      "{truncated json",
      "null",
      JSON.stringify({ schemaVersion: 99, checksum: "00000000" }),
      (() => {
        const mem = createMemoryStorage();
        const mgr = new SaveManager(mem);
        const raw = JSON.parse(mgr.save(createInitialSimState(7), DEFAULT_RENDER_SETTINGS, DEFAULT_CONTROLS_PROFILE)) as Record<string, unknown>;
        (raw["meta"] as Record<string, unknown>)["gold"] = 999999; // tamper without updating checksum
        return JSON.stringify(raw);
      })(),
    ];

    for (const badPayload of cases) {
      const mem = createMemoryStorage();
      mem.setItem(SAVE_STORAGE_KEY, badPayload);
      const mgr = new SaveManager(mem);
      const loaded = mgr.load();
      expect(loaded.ok).toBe(false);
      expect(loaded.recovered).toBe(true);
      expect(loaded.data.meta.gold).toBe(0);
      expect(loaded.data.meta.gear.o2TankLevel).toBe(1);
    }
  });
});

describe("AxisBaselineCalibrator", () => {
  it("suppresses phantom fire/aim from resting -1.0 Xbox/PS/Switch/Tesla triggers until actuated", () => {
    const cal = new AxisBaselineCalibrator();
    const pad = "0:Generic HID Controller";

    // Initial resting samples stuck at -1.0 must produce strictly 0 and unpressed
    for (let i = 0; i < 10; i++) {
      const trig = cal.readTriggerAxis(pad, "a5", -1.0);
      expect(trig.value).toBe(0);
      expect(trig.pressed).toBe(false);
      expect(cal.readStickAxis(pad, 2, -1.0)).toBe(0);
    }

    // Halfway pull (-1.0 -> +0.2 = 60% travel) activates cleanly
    const pulled = cal.readTriggerAxis(pad, "a5", 0.2);
    expect(pulled.pressed).toBe(true);
    expect(pulled.value).toBeGreaterThan(0.5);

    // Releasing back to -1.0 returns cleanly to 0 / unpressed
    const released = cal.readTriggerAxis(pad, "a5", -1.0);
    expect(released.pressed).toBe(false);
    expect(released.value).toBe(0);
  });
});

describe("Built-In procedural pixel art atlas", () => {
  it("packs every manifest sprite key and frame cleanly with non-transparent pixels", () => {
    const atlas = buildProceduralAtlas();
    expect(atlas.frames.size).toBe(ASSET_MANIFEST.length);
    for (const entry of ASSET_MANIFEST) {
      const rects = atlas.frames.get(entry.key);
      expect(rects, `missing atlas entry ${entry.key}`).toBeDefined();
      expect(rects!.length).toBe(entry.frames);
      const r = rects![0]!;
      let opaqueCount = 0;
      for (let y = r.y; y < r.y + r.h; y++) {
        for (let x = r.x; x < r.x + r.w; x++) {
          if ((atlas.pixels[(y * atlas.width + x) * 4 + 3] ?? 0) > 0) opaqueCount++;
        }
      }
      expect(opaqueCount, `blank sprite ${entry.key}`).toBeGreaterThan(0);
    }
  });
});
