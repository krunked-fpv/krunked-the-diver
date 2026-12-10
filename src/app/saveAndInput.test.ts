import { describe, expect, it, vi } from "vitest";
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
import { InputDriver } from "../input/inputDriver.js";
import { WebGL2DiverRenderer } from "../render/WebGL2DiverRenderer.js";
import { shouldAutoSave } from "./gameApp.js";
import { SaveManager, buildSaveData, hydrateSimStateFromSave, type StorageLike } from "./saveManager.js";
import { createDiveState, finalizeSimState, stepSim } from "../sim/index.js";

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

    // Insufficient gold leaves gold and candidates unchanged -> no autosave
    const rejected = stepSim(boat, { ...createNeutralInputFrame(2), command: { type: "recruit_staff", tier: 0 } });
    expect(rejected.state.meta.gold).toBe(boat.meta.gold);
    expect(rejected.state.meta.recruitCandidates).toEqual([]);
    expect(shouldAutoSave(boat, rejected.state, rejected.events)).toBe(false);

    // Successful recruitment in boat deducts gold, populates candidates, and triggers autosave
    const fundedBoat = finalizeSimState({
      ...boat,
      meta: { ...boat.meta, gold: 500, pantry: { cobalt_sardine: 4 } },
    });
    const boatRecruit = stepSim(fundedBoat, {
      ...createNeutralInputFrame(3),
      command: { type: "recruit_staff", tier: 0 },
    });
    expect(boatRecruit.state.meta.gold).toBeLessThan(500);
    expect(boatRecruit.state.meta.recruitCandidates.length).toBeGreaterThan(0);
    expect(shouldAutoSave(fundedBoat, boatRecruit.state, boatRecruit.events)).toBe(true);

    // Successful recruitment in sushi_prep triggers autosave while refunding stocked menu servings on disk
    let prep = stepSim(boatRecruit.state, { ...createNeutralInputFrame(4), command: { type: "enter_sushi_prep" } }).state;
    prep = stepSim(prep, {
      ...createNeutralInputFrame(5),
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_cobalt_sardine", servings: 3, autoSupply: false },
    }).state;
    const prepRecruit = stepSim(prep, {
      ...createNeutralInputFrame(6),
      command: { type: "recruit_staff", tier: 1 },
    });
    expect(prepRecruit.state.meta.gold).toBeLessThan(prep.meta.gold);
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

describe("WebGL2DiverRenderer zero-subarray batch upload", () => {
  it("uploads sprite and primitive batches via WebGL2 srcOffset/length without subarray allocations", () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = { devicePixelRatio: 1 };
    const bufferSubDataCalls: unknown[][] = [];

    const fakeGl = {
      ARRAY_BUFFER: 0x8892,
      ELEMENT_ARRAY_BUFFER: 0x8893,
      STATIC_DRAW: 0x88e4,
      DYNAMIC_DRAW: 0x88e8,
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      FLOAT: 0x1406,
      UNSIGNED_SHORT: 0x1403,
      TRIANGLES: 0x0004,
      TEXTURE0: 0x84c0,
      TEXTURE_2D: 0x0de1,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      NEAREST: 0x2600,
      CLAMP_TO_EDGE: 0x812f,
      UNPACK_ALIGNMENT: 0x0cf5,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      BLEND: 0x0be2,
      SRC_ALPHA: 0x0302,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      createShader: () => ({}),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => true,
      deleteShader: () => {},
      createProgram: () => ({}),
      attachShader: () => {},
      linkProgram: () => {},
      getProgramParameter: () => true,
      deleteProgram: () => {},
      getUniformLocation: () => ({}),
      createVertexArray: () => ({}),
      bindVertexArray: () => {},
      deleteVertexArray: () => {},
      createBuffer: () => ({}),
      bindBuffer: () => {},
      bufferData: () => {},
      bufferSubData: (...args: unknown[]) => {
        bufferSubDataCalls.push(args);
      },
      deleteBuffer: () => {},
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      enable: () => {},
      blendFunc: () => {},
      createTexture: () => ({}),
      deleteTexture: () => {},
      activeTexture: () => {},
      bindTexture: () => {},
      texParameteri: () => {},
      pixelStorei: () => {},
      texImage2D: () => {},
      viewport: () => {},
      isContextLost: () => false,
      useProgram: () => {},
      uniform1i: () => {},
      uniform1f: () => {},
      uniform2f: () => {},
      uniform3f: () => {},
      uniform4f: () => {},
      drawArrays: () => {},
      drawElements: () => {},
    } as unknown as WebGL2RenderingContext;

    const canvasHub = createEventHub();
    const canvas = {
      width: 1280,
      height: 720,
      getContext: () => fakeGl,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
      addEventListener: canvasHub.addEventListener,
      removeEventListener: canvasHub.removeEventListener,
    } as unknown as HTMLCanvasElement;

    const subarraySpy = vi.spyOn(Float32Array.prototype, "subarray");
    try {
      const renderer = new WebGL2DiverRenderer(canvas, buildProceduralAtlas());
      const diveState = createFakeDiveState();
      subarraySpy.mockClear();
      bufferSubDataCalls.length = 0;

      renderer.render(diveState, diveState, 1, 0.02, DEFAULT_RENDER_SETTINGS, [], true);

      expect(subarraySpy).not.toHaveBeenCalled();
      expect(bufferSubDataCalls.length).toBe(2);
      for (const call of bufferSubDataCalls) {
        expect(call).toHaveLength(5);
        expect(call[1]).toBe(0);
        expect(call[2]).toBeInstanceOf(Float32Array);
        expect(call[3]).toBe(0);
        expect(typeof call[4]).toBe("number");
        expect(call[4] as number).toBeGreaterThan(0);
        expect(call[4] as number).toBeLessThanOrEqual((call[2] as Float32Array).length);
      }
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
