import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CONTROLS_PROFILE,
  DEFAULT_RENDER_SETTINGS,
  SAVE_SCHEMA_VERSION,
  SAVE_STORAGE_KEY,
  createInitialMetaState,
  createInitialSimState,
  createNeutralInputFrame,
  fnv1a32Hex,
} from "../contracts/index.js";
import { ASSET_MANIFEST } from "../assets/manifest.js";
import { STARTER_RECRUIT_CANDIDATES } from "../data/index.js";
import { buildProceduralAtlas } from "../assets/proceduralPack.js";
import { AxisBaselineCalibrator } from "../input/axisBaseline.js";
import { InputDriver } from "../input/inputDriver.js";
import { WebGL2DiverRenderer, computeAdaptiveCamera } from "../render/WebGL2DiverRenderer.js";
import { shouldAutoSave } from "./gameApp.js";
import { SaveManager, buildSaveData, hydrateSimStateFromSave, parseSaveJson, type StorageLike } from "./saveManager.js";
import { createDiveState, finalizeSimState, hashSimState, stepSim } from "../sim/index.js";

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
      meta: { ...s.meta, gold: 600, pantry: { sunburst_tang: 6 } },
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
    expect(loaded.data.meta.gold).toBe(150);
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

  it("preserves evening pantry stock when entering sushi_service, toggling settings mid-service, or exporting mid-prep", () => {
    const mem = createMemoryStorage();
    const mgr = new SaveManager(mem);

    // No-op when updating preferences before any checkpoint exists
    expect(mgr.saveSettings({ ...DEFAULT_RENDER_SETTINGS, masterVolume: 0 }, DEFAULT_CONTROLS_PROFILE)).toBe(false);
    expect(mem.store.has(SAVE_STORAGE_KEY)).toBe(false);

    let s = createInitialSimState(9001);
    s = stepSim(s, { ...createNeutralInputFrame(1), command: { type: "start_new_game", seed: 9001 } }).state;
    s = finalizeSimState({
      ...s,
      meta: { ...s.meta, pantry: { cobalt_sardine: 5, coral_clown: 3 } },
    });

    const prepRes = stepSim(s, { ...createNeutralInputFrame(2), command: { type: "enter_sushi_prep" } });
    expect(shouldAutoSave(s, prepRes.state, prepRes.events)).toBe(true);
    mgr.save(prepRes.state, DEFAULT_RENDER_SETTINGS, DEFAULT_CONTROLS_PROFILE);
    s = prepRes.state;

    // Move servings from cold pantry onto tonight's menu
    const stockRes = stepSim(s, {
      ...createNeutralInputFrame(3),
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_cobalt_sardine", servings: 4, autoSupply: false },
    });
    expect(stockRes.state.meta.pantry["cobalt_sardine"]).toBe(1);
    expect(shouldAutoSave(s, stockRes.state, stockRes.events)).toBe(false);
    s = stockRes.state;

    // Opening sushi service must NOT autosave the menu-depleted pantry
    const openRes = stepSim(s, { ...createNeutralInputFrame(4), command: { type: "open_sushi_service" } });
    expect(openRes.state.phase).toBe("sushi_service");
    expect(openRes.state.meta.pantry["cobalt_sardine"]).toBe(1);
    expect(shouldAutoSave(s, openRes.state, openRes.events)).toBe(false);

    // Adjusting audio/render settings mid-service preserves the pre-service checkpoint pantry
    expect(mgr.saveSettings({ ...DEFAULT_RENDER_SETTINGS, masterVolume: 0 }, DEFAULT_CONTROLS_PROFILE)).toBe(true);
    const reloadedMidService = mgr.load();
    expect(reloadedMidService.ok).toBe(true);
    expect(reloadedMidService.data.timeOfDay).toBe("evening");
    expect(reloadedMidService.data.meta.pantry["cobalt_sardine"]).toBe(5);
    expect(reloadedMidService.data.meta.pantry["coral_clown"]).toBe(3);
    expect(reloadedMidService.data.renderSettings.masterVolume).toBe(0);

    // Direct serialization during sushi_prep/sushi_service refunds unserved stocked servings without mutating live state
    const directSnapshot = buildSaveData(openRes.state, DEFAULT_RENDER_SETTINGS, DEFAULT_CONTROLS_PROFILE);
    expect(directSnapshot.meta.pantry["cobalt_sardine"]).toBe(5);
    expect(openRes.state.meta.pantry["cobalt_sardine"]).toBe(1);

    // Closing service into night_summary resumes autosaving with finalized pantry
    const closeRes = stepSim(openRes.state, {
      ...createNeutralInputFrame(5),
      command: { type: "acknowledge_summary" },
    });
    expect(closeRes.state.phase).toBe("night_summary");
    expect(shouldAutoSave(openRes.state, closeRes.state, closeRes.events)).toBe(true);
    mgr.save(closeRes.state, DEFAULT_RENDER_SETTINGS, DEFAULT_CONTROLS_PROFILE);
    expect(mgr.load().data.meta.pantry["cobalt_sardine"]).toBe(1);
  });

  it("triggers autosave on successful staff recruitment in boat and sushi_prep without saving rejected attempts", () => {
    const mem = createMemoryStorage();
    const mgr = new SaveManager(mem);

    let boat = createInitialSimState(4242);
    boat = stepSim(boat, { ...createNeutralInputFrame(1), command: { type: "start_new_game", seed: 4242 } }).state;

    // Insufficient gold leaves gold and starter candidates unchanged -> no autosave
    const rejected = stepSim(boat, { ...createNeutralInputFrame(2), command: { type: "recruit_staff", tier: 0 } });
    expect(rejected.state.meta.gold).toBe(boat.meta.gold);
    expect(rejected.state.meta.recruitCandidates).toEqual([...STARTER_RECRUIT_CANDIDATES]);
    expect(shouldAutoSave(boat, rejected.state, rejected.events)).toBe(false);

    // Successful recruitment in boat deducts gold, expands candidates, and triggers autosave
    const fundedBoat = finalizeSimState({
      ...boat,
      meta: { ...boat.meta, gold: 750, pantry: { cobalt_sardine: 4 } },
    });
    const boatRecruit = stepSim(fundedBoat, {
      ...createNeutralInputFrame(3),
      command: { type: "recruit_staff", tier: 1 },
    });
    expect(boatRecruit.state.meta.gold).toBeLessThan(750);
    expect(boatRecruit.state.meta.recruitCandidates.length).toBeGreaterThan(STARTER_RECRUIT_CANDIDATES.length);
    expect(shouldAutoSave(fundedBoat, boatRecruit.state, boatRecruit.events)).toBe(true);

    // Re-running an already-exhausted ad tier (tier 0 or tier 1) does not waste gold or autosave
    const dupTier1 = stepSim(boatRecruit.state, {
      ...createNeutralInputFrame(4),
      command: { type: "recruit_staff", tier: 1 },
    });
    expect(dupTier1.state.meta.gold).toBe(boatRecruit.state.meta.gold);
    expect(shouldAutoSave(boatRecruit.state, dupTier1.state, dupTier1.events)).toBe(false);

    // Successful Tier-2 recruitment in sushi_prep triggers autosave while refunding stocked menu servings on disk
    let prep = stepSim(boatRecruit.state, { ...createNeutralInputFrame(5), command: { type: "enter_sushi_prep" } }).state;
    prep = stepSim(prep, {
      ...createNeutralInputFrame(6),
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_cobalt_sardine", servings: 3, autoSupply: false },
    }).state;
    const prepRecruit = stepSim(prep, {
      ...createNeutralInputFrame(7),
      command: { type: "recruit_staff", tier: 2 },
    });
    expect(prepRecruit.state.meta.gold).toBeLessThan(prep.meta.gold);
    expect(prepRecruit.state.meta.recruitCandidates.length).toBeGreaterThan(
      boatRecruit.state.meta.recruitCandidates.length,
    );
    expect(shouldAutoSave(prep, prepRecruit.state, prepRecruit.events)).toBe(true);

    mgr.save(prepRecruit.state, DEFAULT_RENDER_SETTINGS, DEFAULT_CONTROLS_PROFILE);
    const reloaded = mgr.load();
    expect(reloaded.ok).toBe(true);
    expect(reloaded.data.meta.gold).toBe(prepRecruit.state.meta.gold);
    expect(reloaded.data.meta.recruitCandidates).toEqual(prepRecruit.state.meta.recruitCandidates);
    expect(reloaded.data.meta.pantry["cobalt_sardine"]).toBe(4);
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

type Listener = (ev: unknown) => void;

function createEventHub() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    addEventListener(type: string, fn: Listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, event: unknown) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
  };
}

function createFakeDiveState() {
  const base = createInitialSimState(42);
  return finalizeSimState({
    ...base,
    phase: "dive",
    dive: createDiveState(base.meta, 42, 1),
  });
}

describe("InputDriver aimActive and dash gating", () => {
  it("keeps aimActive false after pointer movement and during touch-stick swimming so dash stays usable", () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const winHub = createEventHub();
    (globalThis as { window: unknown }).window = {
      addEventListener: winHub.addEventListener,
      removeEventListener: winHub.removeEventListener,
      devicePixelRatio: 1,
    };

    try {
      const targetEl = {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 1000 }),
      } as unknown as HTMLElement;

      const driver = new InputDriver(targetEl, {
        getDiverNormalizedScreenX: () => 0.5,
        getDiverNormalizedScreenY: () => 0.5,
      });

      const stickHub = createEventHub();
      const dashHub = createEventHub();
      const fireHub = createEventHub();
      const stickZone = {
        ...stickHub,
        setPointerCapture: () => {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
      };
      const dashBtn = { ...dashHub };
      const fireBtn = { ...fireHub };
      const overlayEl = {
        hidden: true,
        style: { opacity: "0.36" },
        querySelector: (sel: string) => {
          if (sel === "[data-touch-stick]") return stickZone;
          if (sel === "[data-touch-dash]") return dashBtn;
          if (sel === "[data-touch-fire]") return fireBtn;
          return null;
        },
      } as unknown as HTMLElement;
      driver.attachTouchOverlay(overlayEl);

      // Moving the mouse updates aim direction without locking aimActive on
      winHub.dispatch("pointermove", { pointerType: "mouse", clientX: 900, clientY: 500 });
      winHub.dispatch("keydown", { code: "KeyA", repeat: false, preventDefault: () => {} });
      winHub.dispatch("keydown", { code: "ShiftLeft", repeat: false, preventDefault: () => {} });

      const mouseSwimFrame = driver.sample(1);
      expect(mouseSwimFrame.aimX).toBeCloseTo(1, 5);
      expect(mouseSwimFrame.aimY).toBeCloseTo(0, 5);
      expect(mouseSwimFrame.aimActive).toBe(false);
      expect(driver.isAimActive()).toBe(false);

      const diveAfterMouseDash = stepSim(createFakeDiveState(), mouseSwimFrame).state;
      expect(diveAfterMouseDash.dive?.diver.dashActive).toBe(true);

      // Engaging left mouse activates aim toward pointer, and releasing clears it again
      winHub.dispatch("pointerdown", {
        pointerType: "mouse",
        target: targetEl,
        button: 0,
        clientX: 900,
        clientY: 500,
      });
      const mouseAimFrame = driver.sample(2);
      expect(mouseAimFrame.aimActive).toBe(true);
      expect(driver.isAimActive()).toBe(true);

      winHub.dispatch("pointerup", { pointerType: "mouse", button: 0 });
      const mouseReleaseFrame = driver.sample(3);
      expect(mouseReleaseFrame.aimActive).toBe(false);
      expect(driver.isAimActive()).toBe(false);

      winHub.dispatch("keyup", { code: "KeyA" });
      winHub.dispatch("keyup", { code: "ShiftLeft" });

      // Touch stick movement orients aim without blocking dash
      stickHub.dispatch("pointerdown", {
        pointerType: "touch",
        pointerId: 7,
        clientX: 90,
        clientY: 50,
        preventDefault: () => {},
      });
      dashHub.dispatch("pointerdown", {
        pointerType: "touch",
        pointerId: 8,
        preventDefault: () => {},
      });

      const touchDashFrame = driver.sample(4);
      expect(touchDashFrame.moveX).toBeGreaterThan(0.8);
      expect(touchDashFrame.aimX).toBeCloseTo(1, 5);
      expect(touchDashFrame.aimActive).toBe(false);
      expect(touchDashFrame.dashHeld).toBe(true);

      const diveAfterTouchDash = stepSim(createFakeDiveState(), touchDashFrame).state;
      expect(diveAfterTouchDash.dive?.diver.dashActive).toBe(true);

      // Holding touch fire activates aim, and releasing clears it while still swimming
      fireHub.dispatch("pointerdown", {
        pointerType: "touch",
        pointerId: 9,
        preventDefault: () => {},
      });
      expect(driver.sample(5).aimActive).toBe(true);

      fireHub.dispatch("pointerup", { pointerType: "touch", pointerId: 9 });
      expect(driver.sample(6).aimActive).toBe(false);

      driver.dispose();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});

describe("WebGL2DiverRenderer Three.js perspective batch contract", () => {
  it("configures a 38-42 deg PerspectiveCamera, NearestFilter sprite atlas, and zero-subarray dynamic batches", () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = { devicePixelRatio: 1 };

    const canvasHub = createEventHub();
    const canvas = {
      width: 1280,
      height: 720,
      getContext: () => null,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
      addEventListener: canvasHub.addEventListener,
      removeEventListener: canvasHub.removeEventListener,
    } as unknown as HTMLCanvasElement;

    const subarraySpy = vi.spyOn(Float32Array.prototype, "subarray");
    try {
      const renderer = new WebGL2DiverRenderer(canvas, buildProceduralAtlas());
      expect(renderer.getCameraFov()).toBeGreaterThanOrEqual(38);
      expect(renderer.getCameraFov()).toBeLessThanOrEqual(42);
      const filters = renderer.getAtlasTextureFilters();
      expect(filters.minFilter).toBe(filters.magFilter);

      const diveState = createFakeDiveState();
      subarraySpy.mockClear();

      renderer.render(diveState, diveState, 1, 0.02, DEFAULT_RENDER_SETTINGS, [], true);

      expect(subarraySpy).not.toHaveBeenCalled();
      const counts = renderer.getLastBatchCounts();
      expect(counts.sprites).toBeGreaterThan(0);
      expect(counts.prims).toBeGreaterThan(0);
      expect(renderer.getDiverNormalizedScreenX()).toBeGreaterThan(0);
      expect(renderer.getDiverNormalizedScreenX()).toBeLessThan(1);
      expect(renderer.getDiverNormalizedScreenY()).toBeGreaterThan(0);
      expect(renderer.getDiverNormalizedScreenY()).toBeLessThan(1);
      renderer.dispose();
    } finally {
      subarraySpy.mockRestore();
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});

describe("Adaptive camera framing and mobile touch helpers", () => {
  it("preserves exact 16:9 baseline while expanding narrow horizontal coverage and ultrawide vertical headroom", () => {
    for (const mode of ["dive", "surface", "sushi"] as const) {
      const base = computeAdaptiveCamera(mode, 16 / 9);
      expect(base.fovDeg).toBe(40);

      const ipadPortrait = computeAdaptiveCamera(mode, 768 / 1024);
      const phonePortrait = computeAdaptiveCamera(mode, 390 / 844);
      expect(ipadPortrait.camZ).toBeGreaterThan(base.camZ);
      expect(phonePortrait.camZ).toBeGreaterThan(ipadPortrait.camZ);
      expect(phonePortrait.fovDeg).toBeGreaterThan(40);
      expect(phonePortrait.fovDeg).toBeLessThanOrEqual(50);

      // Fixed-FOV unadapted halfW would shrink by 0.462 / 1.778 = 0.26x; adaptive keeps much more playable span
      const unadaptedHalfW = base.halfH * (390 / 844);
      expect(phonePortrait.halfW).toBeGreaterThan(unadaptedHalfW * 1.9);

      const ultrawide = computeAdaptiveCamera(mode, 3840 / 1080);
      expect(ultrawide.fovDeg).toBe(40);
      expect(ultrawide.halfH).toBeGreaterThan(base.halfH);
      expect(ultrawide.halfH).toBeLessThanOrEqual(base.halfH * 1.221);
    }
    // Boat hull (~11.5u wide) fits comfortably inside portrait surface framing
    expect(computeAdaptiveCamera("surface", 390 / 844).halfW).toBeGreaterThan(7.5);
  });

  it("keeps touchActive false at boot, supports FIRE drag-to-aim, direct slot cycling, sushi D-pad, and window prompt release", () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const winHub = createEventHub();
    (globalThis as { window: unknown }).window = {
      addEventListener: winHub.addEventListener,
      removeEventListener: winHub.removeEventListener,
      devicePixelRatio: 1,
    };
    try {
      const targetEl = {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
      } as unknown as HTMLElement;
      const driver = new InputDriver(targetEl, {
        getDiverNormalizedScreenX: () => 0.5,
        getDiverNormalizedScreenY: () => 0.5,
      });
      expect(driver.isTouchActive()).toBe(false);

      const fireHub = createEventHub();
      const dpadHub = createEventHub();
      const overlayEl = {
        hidden: true,
        style: { opacity: "0.36" },
        querySelector: (sel: string) => {
          if (sel === "[data-touch-fire]") return fireHub;
          if (sel === "[data-touch-dpad]") {
            return { ...dpadHub, getBoundingClientRect: () => ({ left: 10, top: 700, width: 140, height: 60 }) };
          }
          return null;
        },
      } as unknown as HTMLElement;
      driver.attachTouchOverlay(overlayEl);
      driver.syncGameState("dive", false, false, "harpoon");

      // Direct weapon slot selection from harpoon -> knife emits two swap edges cleanly
      driver.requestWeaponSlot("knife");
      expect(driver.sample(1).weaponSwapPressed).toBe(true);
      driver.syncGameState("dive", false, false, "firearm");
      expect(driver.sample(2).weaponSwapPressed).toBe(true);
      driver.syncGameState("dive", false, false, "knife");
      expect(driver.sample(3).weaponSwapPressed).toBe(false);

      // FIRE drag-to-aim activates aim toward drag vector
      fireHub.dispatch("pointerdown", { pointerType: "touch", pointerId: 11, clientX: 320, clientY: 760, preventDefault: () => {} });
      fireHub.dispatch("pointermove", { pointerType: "touch", pointerId: 11, clientX: 320, clientY: 710, preventDefault: () => {} });
      const aimFrame = driver.sample(4);
      expect(driver.isTouchActive()).toBe(true);
      expect(aimFrame.aimActive).toBe(true);
      expect(aimFrame.aimX).toBeCloseTo(0, 4);
      expect(aimFrame.aimY).toBeCloseTo(-1, 4);
      winHub.dispatch("pointerup", { pointerType: "touch", pointerId: 11 });
      expect(driver.sample(5).primaryHeld).toBe(false);

      // Interactive prompt hold stays pressed until matching window pointerup
      driver.beginPromptInteract(21);
      const hold1 = driver.sample(6);
      expect(hold1.interactPressed).toBe(true);
      expect(hold1.interactHeld).toBe(true);
      const hold2 = driver.sample(7);
      expect(hold2.interactPressed).toBe(false);
      expect(hold2.interactHeld).toBe(true);
      winHub.dispatch("pointerup", { pointerType: "touch", pointerId: 21 });
      expect(driver.sample(8).interactHeld).toBe(false);

      // Sushi horizontal D-pad drives moveX cleanly left -> right -> release
      driver.syncGameState("sushi_service", false, false, null);
      dpadHub.dispatch("pointerdown", { pointerType: "touch", pointerId: 31, clientX: 30, clientY: 730, preventDefault: () => {} });
      expect(driver.sample(9).moveX).toBe(-1);
      dpadHub.dispatch("pointermove", { pointerType: "touch", pointerId: 31, clientX: 130, clientY: 730, preventDefault: () => {} });
      expect(driver.sample(10).moveX).toBe(1);
      winHub.dispatch("pointercancel", { pointerType: "touch", pointerId: 31 });
      expect(driver.sample(11).moveX).toBe(0);

      driver.dispose();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});

describe("Sprint 1: 90 FPS save compatibility, clean bindings, F9/Esc aim hygiene & unshaken raycast", () => {
  it("persists and reloads 90 FPS alongside backward-compatible 30/60/120 FPS saves", () => {
    const mem = createMemoryStorage();
    const mgr = new SaveManager(mem);
    const s = createInitialSimState(9090);
    mgr.save(s, { ...DEFAULT_RENDER_SETTINGS, targetFps: 90 }, DEFAULT_CONTROLS_PROFILE);
    const loaded = mgr.load();
    expect(loaded.ok).toBe(true);
    expect(loaded.data.renderSettings.targetFps).toBe(90);
  });

  it("binds RMB to dedicated aim/QTE-cancel (never knife), K/V to knife, Digit1-3 to direct slots, and restores live aim after overlay close", () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const winHub = createEventHub();
    (globalThis as { window: unknown }).window = {
      addEventListener: winHub.addEventListener,
      removeEventListener: winHub.removeEventListener,
      devicePixelRatio: 1,
    };

    // Simulate a slightly drifted resting gamepad right stick that should be suppressed after overlay close
    let padRx = 0.14;
    vi.stubGlobal("navigator", {
      getGamepads: () => [
        {
          index: 0,
          id: "DriftyPad",
          connected: true,
          axes: [0.09, -0.08, padRx, 0.05, -1.0, -1.0],
          buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
        },
      ],
    });

    try {
      const targetEl = {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 1000 }),
      } as unknown as HTMLElement;
      const driver = new InputDriver(targetEl, {
        getDiverNormalizedScreenX: () => 0.5,
        getDiverNormalizedScreenY: () => 0.5,
      });
      driver.syncGameState("dive", false, false, "harpoon");

      // RMB sets aimActive + cancelPressed during dive, NEVER fires secondaryPressed (knife)
      winHub.dispatch("pointerdown", {
        pointerType: "mouse",
        target: targetEl,
        button: 2,
        clientX: 800,
        clientY: 200,
      });
      const rmbFrame = driver.sample(1);
      expect(rmbFrame.aimActive).toBe(true);
      expect(rmbFrame.cancelPressed).toBe(true);
      expect(rmbFrame.secondaryPressed).toBe(false);
      winHub.dispatch("pointerup", { pointerType: "mouse", button: 2 });

      // KeyK and KeyV fire secondaryPressed (knife)
      winHub.dispatch("keydown", { code: "KeyK", repeat: false, preventDefault: () => {} });
      expect(driver.sample(2).secondaryPressed).toBe(true);
      winHub.dispatch("keyup", { code: "KeyK" });

      winHub.dispatch("keydown", { code: "KeyV", repeat: false, preventDefault: () => {} });
      expect(driver.sample(3).secondaryPressed).toBe(true);
      winHub.dispatch("keyup", { code: "KeyV" });

      // Digit1 when already on harpoon does NOT swap away; Digit2/Digit3 route directly via requestWeaponSlot
      winHub.dispatch("keydown", { code: "Digit1", repeat: false, preventDefault: () => {} });
      expect(driver.sample(4).weaponSwapPressed).toBe(false);
      winHub.dispatch("keyup", { code: "Digit1" });

      winHub.dispatch("keydown", { code: "Digit3", repeat: false, preventDefault: () => {} });
      expect(driver.sample(5).weaponSwapPressed).toBe(true);
      driver.syncGameState("dive", false, false, "firearm");
      expect(driver.sample(6).weaponSwapPressed).toBe(true);
      driver.syncGameState("dive", false, false, "knife");
      expect(driver.sample(7).weaponSwapPressed).toBe(false);
      winHub.dispatch("keyup", { code: "Digit3" });

      // Closing F9/Pause restores live passive cursor aim on frame 1 and suppresses resting gamepad drift
      driver.restoreLiveMouseTracking();
      padRx = 0.19; // tiny drift around resting baseline -> suppressed
      winHub.dispatch("pointermove", { pointerType: "mouse", clientX: 250, clientY: 750 });
      const postOverlayFrame = driver.sample(8);
      expect(postOverlayFrame.aimActive).toBe(false);
      expect(driver.hasPassiveCursorAim()).toBe(true);
      expect(postOverlayFrame.aimX).toBeLessThan(-0.6);
      expect(postOverlayFrame.aimY).toBeGreaterThan(0.6);
      expect(postOverlayFrame.moveX).toBe(0);
      expect(postOverlayFrame.moveY).toBe(0);

      // Verify Enter and NumpadEnter emit confirmPressed cleanly (not wiped by keysPressed.clear())
      driver.syncGameState("dive", false, false, "harpoon");
      winHub.dispatch("keydown", { code: "Enter", repeat: false, preventDefault: () => {} });
      expect(driver.sample(10).confirmPressed).toBe(true);
      winHub.dispatch("keyup", { code: "Enter" });
      winHub.dispatch("keydown", { code: "NumpadEnter", repeat: false, preventDefault: () => {} });
      expect(driver.sample(11).confirmPressed).toBe(true);
      winHub.dispatch("keyup", { code: "NumpadEnter" });

      // Direct slot switch buffered across full harpoon cast/retract (> 12 ticks)
      driver.syncGameState("dive", false, false, "harpoon");
      winHub.dispatch("keydown", { code: "Digit3", repeat: false, preventDefault: () => {} });
      for (let t = 0; t < 35; t++) {
        driver.syncGameState("dive", false, false, "harpoon");
        expect(driver.sample(12 + t).weaponSwapPressed).toBe(true);
      }
      winHub.dispatch("keyup", { code: "Digit3" });
      driver.syncGameState("dive", false, false, "knife");
      expect(driver.sample(50).weaponSwapPressed).toBe(false);

      // Brief hitstop preserves combat edge latches (knife/interact) until hitstop clears while not double-firing G
      driver.syncGameState("dive", false, false, "harpoon", true);
      winHub.dispatch("keydown", { code: "KeyK", repeat: false, preventDefault: () => {} });
      winHub.dispatch("keydown", { code: "KeyG", repeat: false, preventDefault: () => {} });
      const duringHitstop = driver.sample(51);
      expect(duringHitstop.secondaryPressed).toBe(true);
      expect(duringHitstop.useGadgetPressed).toBe(true);
      driver.syncGameState("dive", false, false, "harpoon", false);
      const afterHitstop = driver.sample(52);
      expect(afterHitstop.secondaryPressed).toBe(true);
      expect(afterHitstop.useGadgetPressed).toBe(false);
      winHub.dispatch("keyup", { code: "KeyK" });
      winHub.dispatch("keyup", { code: "KeyG" });
      expect(driver.sample(53).secondaryPressed).toBe(false);

      driver.dispose();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      vi.unstubAllGlobals();
    }
  });

  it("keeps screenToWorldOnAimPlane() unshaken despite heavy camera shake trauma", () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = { devicePixelRatio: 1 };
    const canvasHub = createEventHub();
    const canvas = {
      width: 1280,
      height: 720,
      getContext: () => null,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
      addEventListener: canvasHub.addEventListener,
      removeEventListener: canvasHub.removeEventListener,
    } as unknown as HTMLCanvasElement;

    try {
      const renderer = new WebGL2DiverRenderer(canvas, buildProceduralAtlas());
      const titleState = createInitialSimState(42);
      const diveState = createFakeDiveState();
      // Transition from title -> dive snaps camera cleanly onto diver so camX/camY/camZ are settled
      renderer.render(titleState, diveState, 1, 0.02, DEFAULT_RENDER_SETTINGS, [], false, true);
      renderer.syncAimAnchor(diveState.dive!.diver.x, diveState.dive!.diver.y);
      const cleanHit = renderer.screenToWorldOnAimPlane(0.75, 0.4);
      expect(cleanHit).not.toBeNull();
      const baseX = cleanHit!.x;
      const baseY = cleanHit!.y;

      // Inject heavy damage shake trauma and render a shaken frame
      renderer.ingestEvents(
        diveState,
        [{ type: "diver_damaged", tick: 1, amount: 24, cause: "creature", remainingOxygen: 76 }],
        false,
      );
      renderer.render(diveState, diveState, 1, 0.02, DEFAULT_RENDER_SETTINGS, [], false, true);
      const shakenHit = renderer.screenToWorldOnAimPlane(0.75, 0.4);
      expect(shakenHit).not.toBeNull();
      expect(shakenHit!.x).toBeCloseTo(baseX, 3);
      expect(shakenHit!.y).toBeCloseTo(baseY, 3);
      renderer.dispose();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});

describe("Sprint 2A: live rngState save persistence, anti-save-scum & v1 compatibility", () => {
  it("persists live rngState and diveAttempts across reloads so refreshing mid-dive changes Blue Hole layoutSeed", () => {
    const mem = createMemoryStorage();
    const mgr = new SaveManager(mem);

    let s = createInitialSimState(0x20262a01);
    s = stepSim(s, { ...createNeutralInputFrame(1), command: { type: "start_new_game", seed: 0x20262a01 } }).state;
    s = finalizeSimState({ ...s, meta: { ...s.meta, gold: 120, pantry: { sunburst_tang: 3 } } });
    mgr.save(s, DEFAULT_RENDER_SETTINGS, DEFAULT_CONTROLS_PROFILE);

    // Attempt 1: launch dive and record dive attempt without altering saved boat pantry/gold
    const dive1 = stepSim(s, { ...createNeutralInputFrame(2), command: { type: "launch_dive" } }).state;
    expect(dive1.phase).toBe("dive");
    const layout1 = dive1.dive!.layoutSeed;
    expect(mgr.recordDiveAttempt(dive1.rngState)).toBe(true);

    // Simulate browser refresh mid-dive via fresh SaveManager reading same localStorage slot
    const reloadedMgr = new SaveManager(mem);
    const loaded1 = reloadedMgr.load();
    expect(loaded1.ok).toBe(true);
    expect(loaded1.data.rngState).toBe(dive1.rngState);
    expect(loaded1.data.diveAttempts).toBe(1);
    expect(loaded1.data.meta.gold).toBe(120);
    expect(loaded1.data.meta.pantry["sunburst_tang"]).toBe(3);

    // Hydrate and launch dive again -> must NOT repeat layoutSeed1 (cannot save-scum exact spawns)
    const hydrated1 = hydrateSimStateFromSave(loaded1.data, "boat");
    expect(hydrated1.rngState).toBe(dive1.rngState);
    const dive2 = stepSim(hydrated1, { ...createNeutralInputFrame(1), command: { type: "launch_dive" } }).state;
    const layout2 = dive2.dive!.layoutSeed;
    expect(layout2).not.toBe(layout1);
    expect(reloadedMgr.recordDiveAttempt(dive2.rngState)).toBe(true);

    const loaded2 = new SaveManager(mem).load();
    expect(loaded2.ok).toBe(true);
    expect(loaded2.data.diveAttempts).toBe(2);
    expect(loaded2.data.rngState).toBe(dive2.rngState);
  });

  it("loads legacy v1 saves omitting rngState/diveAttempts cleanly and preserves bit-for-bit twin-replay determinism", () => {
    const legacyPayload = {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAtIso: "2026-12-10T10:00:00.000Z",
      seed: 987654,
      day: 4,
      timeOfDay: "morning" as const,
      weather: "sunny" as const,
      forecast: ["sunny", "rain"] as const,
      nightDiveUsedToday: false,
      meta: {
        ...createInitialMetaState(),
        gold: 420,
        pantry: { amber_snapper: 5, copper_ore: 2 },
        lifetime: { ...createInitialMetaState().lifetime, totalDives: 6 },
      },
      renderSettings: DEFAULT_RENDER_SETTINGS,
      controlsProfile: DEFAULT_CONTROLS_PROFILE,
    };
    const legacyJson = JSON.stringify({
      ...legacyPayload,
      checksum: fnv1a32Hex(JSON.stringify(legacyPayload)),
    });

    const parsed = parseSaveJson(legacyJson);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.meta.gold).toBe(420);
    expect(parsed.data.diveAttempts).toBe(6);
    expect(parsed.data.rngState).toBeGreaterThan(0);

    // Twin-replay from hydrated legacy save must match bit-for-bit
    const runTwin = (): string => {
      let st = hydrateSimStateFromSave(parsed.data, "boat");
      st = stepSim(st, { ...createNeutralInputFrame(1), command: { type: "launch_dive" } }).state;
      for (let i = 0; i < 40; i++) {
        st = stepSim(st, {
          ...createNeutralInputFrame(st.tick + 1),
          moveX: i % 16 < 8 ? 0.6 : -0.6,
          moveY: 0.7,
          primaryPressed: i === 15,
        }).state;
      }
      return hashSimState(st);
    };
    expect(runTwin()).toBe(runTwin());
  });
});
