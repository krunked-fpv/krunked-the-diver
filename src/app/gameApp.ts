/**
 * Top-level client application loop binding the pure 50 Hz simulation kernel,
 * batched WebGL2 pixel-art renderer, unified calibrated input driver,
 * dual-pack atlas loader, schema-validated SaveManager, synth Web Audio,
 * HUD overlay, dev-only F9 Playtest Drawer, and `globalThis.__KRUNKED_DEBUG__`.
 */
import { pickCustomPackFilesViaBrowser } from "../assets/customPack.js";
import { AssetPackLoader, type PackLoadReport } from "../assets/packLoader.js";
import { SynthAudioEngine } from "../audio/synthAudio.js";
import {
  CONTRACT_VERSION,
  DEBUG_BRIDGE_GLOBAL_KEY,
  DEFAULT_CONTROLS_PROFILE,
  DEFAULT_RENDER_SETTINGS,
  QA_BRIDGE_GLOBAL_KEY,
  SIM_FIXED_DT,
  SIM_MAX_FRAME_DT,
  SIM_TICK_HZ,
  createInitialSimState,
  createNeutralInputFrame,
  type AssetPackMode,
  type ControlsProfile,
  type DebugBridge,
  type DebugBridgeHost,
  type GamePhase,
  type InputFrame,
  type QaBossSnapshot,
  type QaBridge,
  type QaLoadoutPreset,
  type QaTelemetrySnapshot,
  type RenderSettings,
  type SimEvent,
  type SimState,
  type StepResult,
} from "../contracts/index.js";
import {
  EQUIPPED_TIP_KEY,
  encodeHarpoonTip,
  getDepthZoneIdForMeters,
  getSpeciesById,
  harpoonTipKey,
  weaponTierKey,
} from "../data/index.js";
import { InputDriver } from "../input/inputDriver.js";
import { WebGL2DiverRenderer, type RenderObstacleBox } from "../render/WebGL2DiverRenderer.js";
import {
  DEFAULT_RNG_SEED,
  applyWorkshopLoadoutToDive,
  createDiveState,
  createSeededDebugSushiService,
  createSushiPrepState,
  encodeBossMeta,
  ensureSeededSushiPantry,
  finalizeSimState,
  getActiveBossHud,
  getBossDefinition,
  getShaftCenterX,
  getShallowsObstacles,
  quantize,
  stepSim,
  type BossId,
} from "../sim/index.js";
import { HudOverlay } from "../ui/hudOverlay.js";
import { SaveManager, hydrateSimStateFromSave } from "./saveManager.js";

/**
 * Determine whether a simulation step should overwrite the meta-only save slot.
 * Active `dive` and `sushi_service` transitions are skipped because SaveDataPayload
 * omits transient run/menu state; autosaving upon entering `sushi_service` would
 * persist the pantry after menu servings were deducted.
 */
export function shouldAutoSave(prev: SimState, next: SimState, events: readonly SimEvent[]): boolean {
  if (
    prev.phase !== next.phase &&
    (next.phase === "dive_summary" ||
      next.phase === "boat" ||
      next.phase === "sushi_prep" ||
      next.phase === "night_summary")
  ) {
    return true;
  }
  for (let i = 0; i < events.length; i++) {
    const t = events[i]?.type;
    if (
      t === "upgrade_purchased" ||
      t === "day_advanced" ||
      t === "service_closed" ||
      t === "recipe_updated" ||
      t === "staff_updated" ||
      t === "reputation_ranked_up"
    ) {
      return true;
    }
  }
  if (next.phase === "boat" && prev.meta.gear !== next.meta.gear) {
    return true;
  }
  if (
    (next.phase === "boat" || next.phase === "sushi_prep") &&
    (prev.meta.recruitCandidates !== next.meta.recruitCandidates || prev.meta.gold !== next.meta.gold)
  ) {
    return true;
  }
  return false;
}

export class GameApp {
  private readonly wrapper: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly audio = new SynthAudioEngine();
  private readonly packLoader = new AssetPackLoader(undefined, () => this.audio.getDecodeContext());
  private readonly renderer: WebGL2DiverRenderer;
  private readonly input: InputDriver;
  private readonly saveManager = new SaveManager();
  private readonly hud: HudOverlay;

  private prevState: SimState;
  private state: SimState;
  private renderSettings: RenderSettings;
  private controlsProfile: ControlsProfile;
  private packReport: PackLoadReport;

  private cachedObstacleSeed = -1;
  private cachedObstacles: readonly RenderObstacleBox[] = [];
  private godModeO2 = false;
  private accumulator = 0;
  private lastRafMs = 0;
  private lastDrawMs = 0;
  private fpsWindowStart = 0;
  private fpsFrames = 0;
  private measuredFps = 60;
  private rafId = 0;
  private consoleErrorCount = 0;
  private readonly origConsoleError: typeof console.error;

  constructor(mountEl: HTMLElement, devMode: boolean) {
    this.origConsoleError = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      this.consoleErrorCount += 1;
      this.origConsoleError(...args);
    };
    window.addEventListener("error", this.onRuntimeError);
    window.addEventListener("unhandledrejection", this.onRuntimeError);

    const loaded = this.saveManager.load();
    this.renderSettings = { ...loaded.data.renderSettings };
    this.controlsProfile = {
      ...loaded.data.controlsProfile,
      keyboardBindings: { ...DEFAULT_CONTROLS_PROFILE.keyboardBindings },
    };
    this.state = loaded.hasExistingSave
      ? hydrateSimStateFromSave(loaded.data, "title")
      : createInitialSimState(loaded.data.seed);
    this.prevState = this.state;
    this.packReport = this.packLoader.getReport();

    const wrapper = document.createElement("div");
    wrapper.className = "kd-root";
    this.wrapper = wrapper;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "kd-canvas";
    wrapper.appendChild(this.canvas);
    mountEl.replaceChildren(wrapper);

    this.renderer = new WebGL2DiverRenderer(this.canvas, this.packLoader.getAtlas());
    this.input = new InputDriver(this.canvas, this.renderer, this.controlsProfile);
    this.hud = new HudOverlay(
      wrapper,
      {
        onCommand: (cmd) => {
          this.unlockAudio();
          this.input.enqueueCommand(cmd);
        },
        onSelectWeaponSlot: (slot, reloadIfActive) => {
          this.unlockAudio();
          this.input.requestWeaponSlot(slot, reloadIfActive);
        },
        onTriggerDroneExtract: () => {
          this.unlockAudio();
          this.input.requestDroneExtract();
        },
        onTriggerUseGadget: () => {
          this.unlockAudio();
          this.input.requestUseGadget();
        },
        onBeginPromptInteract: (pointerId) => {
          this.unlockAudio();
          this.input.beginPromptInteract(pointerId);
        },
        onTriggerQteDirection: (side) => {
          this.unlockAudio();
          this.input.triggerQteDirection(side);
        },
        onTriggerGrateStroke: (dir) => {
          this.unlockAudio();
          this.input.triggerGrateStroke(dir);
        },
        onUpdateSettings: (partial) => this.updateRenderSettings(partial),
        onSelectAssetPack: (mode) => {
          this.audio.unlock();
          this.setAssetPackMode(mode);
        },
        onLoadCustomPack: () => {
          this.audio.unlock();
          this.loadCustomPackFolder();
        },
        onClearCustomPack: () => this.clearCustomPackCache(),
        onTogglePause: () => {
          this.applyStep({ ...createNeutralInputFrame(this.state.tick + 1), pausePressed: true });
          this.renderNow(1, SIM_FIXED_DT);
        },
        onReturnToTitle: () => this.jumpToPhase("title"),
        onDebugWarp: (phase) => this.jumpToPhase(phase),
        onDebugWarpDepth: (depthMeters) => {
          this.warpToDepth(depthMeters);
        },
        onDebugWarpBoss: (bossId) => {
          this.warpToBoss(bossId);
        },
        onDebugLoadout: (preset) => {
          this.applyLoadoutPreset(preset);
        },
        onDebugOpenChange: (open) => {
          if (!open) {
            this.input.restoreLiveMouseTracking();
          }
        },
        onDebugToggleGodO2: (enabled) => {
          this.godModeO2 = enabled;
          if (enabled && this.state.dive) {
            this.setDiveOxygen(this.state.dive.diver.maxOxygen);
          }
        },
        onDebugAddGold: (amount) => this.grantGold(amount),
        onDebugAddFish: () => {
          this.grantIngredient("sunburst_tang", 2);
          this.grantIngredient("amber_snapper", 1);
        },
        onDebugStepTicks: (count) => {
          this.stepTicks(count);
        },
        onDebugReset: (seed) => {
          this.reset(seed);
        },
      },
      devMode,
    );
    this.input.attachTouchOverlay(this.hud.getTouchOverlayElement());
    this.input.setOnTouchActiveChange((active) => {
      this.wrapper.classList.toggle("kd-touch-active", active);
      this.renderNow(1, SIM_FIXED_DT);
    });
    this.hud.setSaveStatus(
      loaded.hasExistingSave,
      loaded.recovered ? `Corrupt save recovered cleanly (${loaded.reason ?? "invalid data"}).` : null,
    );

    if (this.renderSettings.assetPack === "custom") {
      this.setAssetPackMode("custom");
    } else {
      void this.packLoader.refreshCachedMeta().then((report) => {
        this.packReport = report;
      });
    }

    if (devMode) {
      window.addEventListener("keydown", this.onDevKeyDown);
    }
    // Persistent (cheap no-op once running) so iOS "interrupted"/suspended contexts re-resume on the next gesture
    window.addEventListener("pointerdown", this.onUnlockAudio, { passive: true });
    window.addEventListener("touchend", this.onUnlockAudio, { passive: true });
    window.addEventListener("keydown", this.onUnlockAudio);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    window.addEventListener("resize", this.onResize);
    window.addEventListener("orientationchange", this.onResize);
    window.visualViewport?.addEventListener("resize", this.onResize);
    window.visualViewport?.addEventListener("scroll", this.onResize);

    this.exposeDebugBridge();
    this.lastRafMs = performance.now();
    this.fpsWindowStart = this.lastRafMs;
    this.renderNow(1, SIM_FIXED_DT);
    this.rafId = requestAnimationFrame(this.loop);
  }

  private unlockAudio(): void {
    this.audio.unlock();
    if (this.packLoader.hasPendingAudioDecode()) {
      this.setAssetPackMode("custom");
    }
  }

  private readonly onUnlockAudio = (): void => {
    if (this.audio.needsUnlock() || this.packLoader.hasPendingAudioDecode()) {
      this.unlockAudio();
    }
  };

  private readonly onVisibilityChange = (): void => {
    this.audio.setPageHidden(document.visibilityState === "hidden");
  };

  private readonly onResize = (): void => {
    this.renderer.resize();
    this.renderNow(1, 0);
  };

  private readonly onRuntimeError = (): void => {
    this.consoleErrorCount += 1;
  };

  private readonly onDevKeyDown = (e: KeyboardEvent): void => {
    if (e.code === "F9") {
      e.preventDefault();
      this.hud.toggleDebug();
    }
  };

  private getObstaclesForState(state: SimState): readonly RenderObstacleBox[] {
    const seed = state.dive?.layoutSeed ?? -1;
    if (seed !== this.cachedObstacleSeed) {
      this.cachedObstacleSeed = seed;
      this.cachedObstacles = seed === -1 ? [] : getShallowsObstacles(seed);
    }
    return this.cachedObstacles;
  }

  private persist(): void {
    this.saveManager.save(this.state, this.renderSettings, this.controlsProfile);
    this.hud.setSaveStatus(true, null);
  }

  private applyStep(input: InputFrame): StepResult {
    this.prevState = this.state;
    const res = stepSim(this.state, input);
    let nextState = res.state;
    if (this.godModeO2 && nextState.dive) {
      const maxO2 = nextState.dive.diver.maxOxygen;
      nextState = finalizeSimState({
        ...nextState,
        dive: {
          ...nextState.dive,
          diver: {
            ...nextState.dive.diver,
            oxygen: maxO2,
            warningLevel: "none",
          },
        },
      });
    }
    this.state = nextState;
    if (
      input.droneExtractPressed &&
      this.prevState.phase === "dive" &&
      this.prevState.dive &&
      this.prevState.dive.exitReason === "active" &&
      this.prevState.dive.harpoon.phase !== "struggle" &&
      !res.events.some((e) => e.type === "drone_extracted")
    ) {
      if (this.prevState.dive.droneExtractionsRemaining <= 0) {
        this.hud.pushToast("No Salvage Drone charges — upgrade Drone on Boat or find crates!", 2400);
      } else {
        this.hud.pushToast("No cargo or subdued apex to lift — drone charge saved.", 2200);
      }
    }
    if (
      this.prevState.dive &&
      this.state.dive &&
      this.state.dive.droneExtractionsRemaining > this.prevState.dive.droneExtractionsRemaining
    ) {
      this.hud.pushToast("+1 Temporary Salvage Drone Charge!", 2400);
    }
    if (res.events.length > 0) {
      this.renderer.ingestEvents(this.state, res.events, this.renderSettings.reducedMotion);
      this.hud.ingestEvents(res.events);
      this.audio.playEvents(res.events, this.renderSettings, this.state, this.prevState);
      if (shouldAutoSave(this.prevState, this.state, res.events)) {
        if (input.command?.type === "start_new_game") {
          this.saveManager.resetDiveAttempts();
        }
        this.persist();
      } else if (this.prevState.phase !== "dive" && this.state.phase === "dive") {
        this.saveManager.recordDiveAttempt(this.state.rngState);
      }
    }
    if (
      this.prevState.phase !== this.state.phase &&
      (this.state.phase === "dive" || this.state.phase === "sushi_prep" || this.state.phase === "sushi_service")
    ) {
      this.renderer.resetVfx();
    }
    return { state: this.state, events: res.events };
  }

  private syncInputState(): void {
    if (this.state.phase === "dive" && this.state.dive) {
      this.renderer.syncAimAnchor(
        this.state.dive.diver.x,
        this.state.dive.diver.y,
        this.state.dive.worldWidthUnits,
        this.state.dive.worldMaxDepthMeters,
      );
    }
    this.input.syncGameState(
      this.state.phase,
      this.state.paused,
      this.state.dive?.exitReason === "oxygen_depleted",
      this.state.dive?.activeSlot ?? null,
      this.state.hitstopTicks > 0,
    );
  }

  private renderNow(alpha: number, frameDt: number): void {
    const touchActive = this.input.isTouchActive();
    this.wrapper.classList.toggle("kd-touch-active", touchActive);
    this.syncInputState();
    this.audio.updateAmbience(this.state, this.renderSettings, frameDt);
    this.renderer.render(
      this.prevState,
      this.state,
      alpha,
      frameDt,
      this.renderSettings,
      this.getObstaclesForState(this.state),
      this.input.isAimActive(),
      this.input.hasPassiveCursorAim(),
    );
    this.hud.render(this.state, this.renderSettings, this.packReport, this.measuredFps, touchActive);
  }

  private readonly loop = (nowMs: number): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const rawDt = Math.max(0, (nowMs - this.lastRafMs) / 1000);
    this.lastRafMs = nowMs;
    const clampedDt = Math.min(SIM_MAX_FRAME_DT, rawDt);
    this.accumulator += clampedDt;

    while (this.accumulator >= SIM_FIXED_DT) {
      this.syncInputState();
      const frame = this.input.sample(this.state.tick + 1);
      this.applyStep(frame);
      this.accumulator -= SIM_FIXED_DT;
    }

    const minFrameMs = this.renderSettings.targetFps >= 120 ? 0 : 1000 / this.renderSettings.targetFps - 0.5;
    if (minFrameMs > 0 && nowMs - this.lastDrawMs < minFrameMs) {
      return;
    }
    const drawDt = this.lastDrawMs > 0 ? Math.min(SIM_MAX_FRAME_DT, (nowMs - this.lastDrawMs) / 1000) : clampedDt;
    this.lastDrawMs = nowMs;

    this.fpsFrames += 1;
    if (nowMs - this.fpsWindowStart >= 500) {
      this.measuredFps = Math.max(1, Math.round((this.fpsFrames * 1000) / (nowMs - this.fpsWindowStart)));
      this.fpsFrames = 0;
      this.fpsWindowStart = nowMs;
    }

    const alpha = this.accumulator / SIM_FIXED_DT;
    this.renderNow(alpha, drawDt);
  };

  private updateRenderSettings(partial: Partial<RenderSettings>): RenderSettings {
    const prevPack = this.renderSettings.assetPack;
    this.renderSettings = { ...this.renderSettings, ...partial };
    if (partial.assetPack && partial.assetPack !== prevPack) {
      this.setAssetPackMode(partial.assetPack);
    }
    if (this.state.phase === "sushi_prep" || this.state.phase === "sushi_service") {
      this.saveManager.saveSettings(this.renderSettings, this.controlsProfile);
    } else {
      this.persist();
    }
    return { ...this.renderSettings };
  }

  private applyPackReport(report: PackLoadReport): void {
    this.packReport = report;
    this.renderSettings = { ...this.renderSettings, assetPack: report.mode };
    this.renderer.uploadAtlas(this.packLoader.getAtlas());
    this.audio.setCustomAudioBuffers(this.packLoader.getAudioBuffers());
    this.saveManager.saveSettings(this.renderSettings, this.controlsProfile);
  }

  private setAssetPackMode(mode: AssetPackMode): void {
    this.renderSettings = { ...this.renderSettings, assetPack: mode };
    void this.packLoader.setMode(mode).then((report) => {
      this.applyPackReport(report);
    });
  }

  private loadCustomPackFolder(): void {
    void pickCustomPackFilesViaBrowser().then(async (picked) => {
      if (!picked) return;
      const report = await this.packLoader.importCustomPackFiles(picked.files, picked.label);
      this.applyPackReport(report);
      this.hud.pushToast(report.statusMessage, 3000);
    });
  }

  private clearCustomPackCache(): void {
    void this.packLoader.clearCustomPack().then((report) => {
      this.applyPackReport(report);
      this.hud.pushToast("Cached Custom Pack cleared — Built-In Art active", 2600);
    });
  }

  private stepTicks(count: number, partialInput?: Partial<InputFrame>): StepResult {
    const safeCount = Math.max(0, Math.min(5000, Math.floor(count)));
    const allEvents: SimEvent[] = [];
    for (let i = 0; i < safeCount; i++) {
      const base = createNeutralInputFrame(this.state.tick + 1);
      const frame: InputFrame = partialInput ? { ...base, ...partialInput, tick: this.state.tick + 1 } : base;
      const res = this.applyStep(frame);
      for (const ev of res.events) allEvents.push(ev);
    }
    this.renderNow(1, SIM_FIXED_DT);
    return { state: this.state, events: allEvents };
  }

  private reset(seed = DEFAULT_RNG_SEED): SimState {
    this.saveManager.resetDiveAttempts();
    this.state = createInitialSimState(seed);
    this.prevState = this.state;
    this.accumulator = 0;
    this.renderer.resetVfx();
    this.renderNow(1, SIM_FIXED_DT);
    return this.state;
  }

  private jumpToPhase(phase: GamePhase): SimState {
    let nextMeta = this.state.meta;
    let nextTimeOfDay = this.state.timeOfDay;
    const dive =
      phase === "dive"
        ? applyWorkshopLoadoutToDive(
            createDiveState(
              nextMeta,
              (this.state.rngState ^ 0x2468ace1) >>> 0,
              this.state.day,
              false,
              this.state.weather,
            ),
            nextMeta.gear,
          )
        : null;
    let sushi: SimState["sushi"] = null;
    if (phase === "sushi_prep") {
      nextMeta = ensureSeededSushiPantry(nextMeta);
      sushi = createSushiPrepState(
        this.state.day,
        this.state.nightDiveUsedToday,
        nextMeta.reputation.rank,
        nextMeta.staff,
      );
      nextTimeOfDay = "evening";
    } else if (phase === "sushi_service") {
      const seeded = createSeededDebugSushiService(nextMeta, this.state.day, this.state.nightDiveUsedToday);
      nextMeta = seeded.meta;
      sushi = seeded.sushi;
      nextTimeOfDay = "evening";
    } else if (phase === "night_summary") {
      nextTimeOfDay = "evening";
      if (!nextMeta.lastNightSummary) {
        nextMeta = {
          ...nextMeta,
          lastNightSummary: {
            day: this.state.day,
            revenueGold: 146,
            tipsGold: 48,
            operatingExpenseGold: 10,
            staffWagesGold: 0,
            netProfitGold: 184,
            dishesServed: 4,
            dishesWasted: 0,
            drinksServed: 2,
            perfectPours: 2,
            customersSatisfied: 4,
            customersWalkedOut: 0,
            likesEarned: 4,
            rankBefore: nextMeta.reputation.rank,
            rankAfter: nextMeta.reputation.rank,
            bestDishGold: 64,
          },
        };
      }
    }
    this.prevState = this.state;
    this.state = finalizeSimState({
      ...this.state,
      phase,
      previousPhase: this.state.phase,
      timeOfDay: nextTimeOfDay,
      paused: false,
      hitstopTicks: 0,
      dive,
      sushi,
      meta: nextMeta,
    });
    if (phase === "dive" || phase === "sushi_prep" || phase === "sushi_service") {
      this.renderer.resetVfx();
    }
    this.renderNow(1, SIM_FIXED_DT);
    return this.state;
  }

  private grantGold(delta: number): number {
    const nextGold = Math.max(0, Math.floor(this.state.meta.gold + delta));
    this.state = finalizeSimState({
      ...this.state,
      meta: {
        ...this.state.meta,
        gold: nextGold,
        lifetime: {
          ...this.state.meta.lifetime,
          totalGoldEarned: this.state.meta.lifetime.totalGoldEarned + Math.max(0, Math.floor(delta)),
        },
      },
    });
    this.prevState = this.state;
    this.persist();
    this.renderNow(1, SIM_FIXED_DT);
    return this.state.meta.gold;
  }

  private grantIngredient(ingredientId: string, quantity: number): number {
    const cur = this.state.meta.pantry[ingredientId] ?? 0;
    const next = Math.max(0, Math.floor(cur + quantity));
    this.state = finalizeSimState({
      ...this.state,
      meta: {
        ...this.state.meta,
        pantry: { ...this.state.meta.pantry, [ingredientId]: next },
      },
    });
    this.prevState = this.state;
    this.persist();
    return next;
  }

  private setDiveOxygen(oxygen: number): number {
    if (!this.state.dive) return 0;
    const clamped = quantize(Math.max(0, Math.min(this.state.dive.diver.maxOxygen, oxygen)));
    this.state = finalizeSimState({
      ...this.state,
      dive: {
        ...this.state.dive,
        diver: { ...this.state.dive.diver, oxygen: clamped },
      },
    });
    this.prevState = this.state;
    return clamped;
  }

  private setDiveDepth(depthMeters: number): number {
    if (!this.state.dive) return 0;
    const clamped = quantize(Math.max(0.25, Math.min(this.state.dive.worldMaxDepthMeters, depthMeters)));
    const nextZone = getDepthZoneIdForMeters(clamped);
    this.state = finalizeSimState({
      ...this.state,
      dive: {
        ...this.state.dive,
        depthMeters: clamped,
        maxDepthReachedMeters: Math.max(this.state.dive.maxDepthReachedMeters, clamped),
        currentZone: nextZone,
        diver: { ...this.state.dive.diver, y: clamped, vx: 0, vy: 0 },
      },
    });
    this.prevState = this.state;
    this.renderNow(1, SIM_FIXED_DT);
    return clamped;
  }

  private warpToDepth(depthMeters: number): SimState {
    if (this.state.phase !== "dive" || !this.state.dive) {
      this.jumpToPhase("dive");
    }
    const dive = this.state.dive!;
    const clamped = quantize(Math.max(1.5, Math.min(dive.worldMaxDepthMeters - 2, depthMeters)));
    const shaftX = getShaftCenterX(clamped, dive.layoutSeed);
    const nextZone = getDepthZoneIdForMeters(clamped);
    this.state = finalizeSimState({
      ...this.state,
      dive: {
        ...dive,
        depthMeters: clamped,
        maxDepthReachedMeters: Math.max(dive.maxDepthReachedMeters, clamped),
        currentZone: nextZone,
        diver: { ...dive.diver, x: shaftX, y: clamped, vx: 0, vy: 0 },
      },
    });
    this.prevState = this.state;
    this.renderNow(1, SIM_FIXED_DT);
    return this.state;
  }

  private warpToBoss(bossId: BossId): SimState {
    if (this.state.phase !== "dive" || !this.state.dive) {
      this.jumpToPhase("dive");
    }
    const dive = this.state.dive!;
    const def = getBossDefinition(bossId);
    if (!def) return this.state;
    const stageX =
      bossId === "boss_giant_squid"
        ? -5.5
        : bossId === "boss_wolf_eel"
          ? 4.5
          : 0;
    const stageY = quantize(def.lairAnchorY - (bossId === "boss_mantis_shrimp" ? 4.5 : 0));
    const hasLivingBoss = dive.creatures.some(
      (c) => c.speciesId === bossId && c.aiState !== "dead" && c.aiState !== "carvable",
    );
    let nextCreatures = dive.creatures;
    let nextEntityId = dive.nextEntityId;
    if (!hasLivingBoss) {
      const spec = getSpeciesById(bossId);
      if (spec) {
        nextCreatures = [
          ...dive.creatures,
          {
            id: nextEntityId++,
            speciesId: spec.id,
            x: def.lairAnchorX,
            y: def.lairAnchorY,
            vx: 0,
            vy: 0,
            facing: def.lairAnchorX < 0 ? 1 : -1,
            radius: spec.radius,
            hp: spec.maxHp,
            maxHp: spec.maxHp,
            behavior: "boss",
            aiState: "patrol",
            stateTicks: 0,
            aggroTargetActive: false,
            sleepGauge: encodeBossMeta(1, 0),
            sleepMaxGauge: spec.sleepMaxGauge,
            stunTicks: 0,
            shockTicks: 0,
            poisonTicks: 0,
            burnTicks: 0,
            carvesRemaining: spec.carvableCount,
            potentialStar: 3,
            patrolOriginX: def.lairAnchorX,
            patrolOriginY: def.lairAnchorY,
            weightKg: spec.weightKg,
          },
        ];
      }
    }
    this.state = finalizeSimState({
      ...this.state,
      dive: {
        ...dive,
        creatures: nextCreatures,
        nextEntityId,
        depthMeters: stageY,
        maxDepthReachedMeters: Math.max(dive.maxDepthReachedMeters, stageY),
        currentZone: "abyssal_depths",
        diver: {
          ...dive.diver,
          x: stageX,
          y: stageY,
          vx: 0,
          vy: 0,
          oxygen: dive.diver.maxOxygen,
          warningLevel: "none",
        },
      },
    });
    this.prevState = this.state;
    this.renderNow(1, SIM_FIXED_DT);
    return this.state;
  }

  private applyLoadoutPreset(preset: QaLoadoutPreset): SimState {
    const baseGear = this.state.meta.gear;
    let nextGear = baseGear;
    if (preset === "starter") {
      nextGear = {
        o2TankLevel: 1,
        divingSuitLevel: 1,
        cargoBoxLevel: 1,
        harpoonLevel: 1,
        knifeLevel: 1,
        salvageDroneLevel: 0,
        ownedFirearmIds: [],
        equippedFirearmId: null,
        weaponBlueprints: {},
      };
    } else if (preset === "shallows_plus") {
      nextGear = {
        o2TankLevel: 2,
        divingSuitLevel: 2,
        cargoBoxLevel: 2,
        harpoonLevel: 2,
        knifeLevel: 2,
        salvageDroneLevel: 1,
        ownedFirearmIds: ["coral_carbine", "tranq_rifle"],
        equippedFirearmId: "tranq_rifle",
        weaponBlueprints: {
          [weaponTierKey("coral_carbine")]: 2,
          [weaponTierKey("tranq_rifle")]: 1,
          [harpoonTipKey("shock")]: 1,
          [EQUIPPED_TIP_KEY]: encodeHarpoonTip("shock"),
        },
      };
    } else if (preset === "mid_tier") {
      nextGear = {
        o2TankLevel: 3,
        divingSuitLevel: 3,
        cargoBoxLevel: 3,
        harpoonLevel: 3,
        knifeLevel: 2,
        salvageDroneLevel: 2,
        ownedFirearmIds: ["coral_carbine", "tranq_rifle", "net_gun"],
        equippedFirearmId: "tranq_rifle",
        weaponBlueprints: {
          [weaponTierKey("tranq_rifle")]: 2,
          [weaponTierKey("net_gun")]: 2,
          [harpoonTipKey("poison")]: 2,
          [EQUIPPED_TIP_KEY]: encodeHarpoonTip("poison"),
        },
      };
    } else {
      nextGear = {
        o2TankLevel: 5,
        divingSuitLevel: 5,
        cargoBoxLevel: 5,
        harpoonLevel: 5,
        knifeLevel: 3,
        salvageDroneLevel: 3,
        ownedFirearmIds: ["coral_carbine", "tranq_rifle", "net_gun", "sniper_rifle"],
        equippedFirearmId: "sniper_rifle",
        weaponBlueprints: {
          [weaponTierKey("coral_carbine")]: 3,
          [weaponTierKey("tranq_rifle")]: 3,
          [weaponTierKey("net_gun")]: 3,
          [weaponTierKey("sniper_rifle")]: 3,
          [harpoonTipKey("shock")]: 3,
          [harpoonTipKey("poison")]: 3,
          [EQUIPPED_TIP_KEY]: encodeHarpoonTip("shock"),
        },
      };
    }
    const nextMeta = { ...this.state.meta, gear: nextGear };
    const prevDive = this.state.dive;
    const nextDive =
      this.state.phase === "dive" && prevDive
        ? (() => {
            const rebuilt = applyWorkshopLoadoutToDive(
              createDiveState(nextMeta, prevDive.layoutSeed, this.state.day, prevDive.isNightDive, this.state.weather),
              nextGear,
            );
            return {
              ...rebuilt,
              depthMeters: prevDive.depthMeters,
              maxDepthReachedMeters: prevDive.maxDepthReachedMeters,
              currentZone: prevDive.currentZone,
              diver: {
                ...rebuilt.diver,
                x: prevDive.diver.x,
                y: prevDive.diver.y,
                aimAngleRad: prevDive.diver.aimAngleRad,
                facing: prevDive.diver.facing,
              },
            };
          })()
        : null;
    this.state = finalizeSimState({
      ...this.state,
      meta: nextMeta,
      dive: nextDive,
    });
    this.prevState = this.state;
    this.renderNow(1, SIM_FIXED_DT);
    return this.state;
  }

  private buildQaBossState(): QaBossSnapshot | null {
    const dive = this.state.dive;
    if (this.state.phase !== "dive" || !dive) return null;
    const hud = getActiveBossHud(dive);
    if (!hud) return null;
    const entity = dive.creatures.find((c) => c.id === hud.id);
    return Object.freeze({
      id: hud.speciesId,
      name: hud.name,
      hp: hud.hp,
      maxHp: hud.maxHp,
      phase: hud.phase,
      aiState: hud.aiState,
      x: entity?.x ?? 0,
      y: entity?.y ?? 0,
    });
  }

  private buildQaSnapshot(): QaTelemetrySnapshot {
    const dive = this.state.dive;
    const activeWeapon =
      this.state.phase === "dive" && dive
        ? dive.activeSlot === "firearm"
          ? (dive.primaryFirearm?.weaponId ?? "firearm")
          : dive.activeSlot
        : null;
    return Object.freeze({
      phase: this.state.phase,
      day: this.state.day,
      depth: dive ? dive.depthMeters : 0,
      o2: dive ? dive.diver.oxygen : 0,
      maxO2: dive ? dive.diver.maxOxygen : 0,
      carriedWeightKg: dive ? dive.diver.weightKg : 0,
      maxWeightKg: dive ? dive.diver.cargoCapacityKg : 0,
      activeWeapon,
      activeSlot: dive ? dive.activeSlot : null,
      coords: dive ? Object.freeze({ x: dive.diver.x, y: dive.diver.y }) : null,
      aimAngleRad: dive ? dive.diver.aimAngleRad : null,
      aimActive: this.input.isAimActive(),
      touchActive: this.input.isTouchActive(),
      bossState: this.buildQaBossState(),
      renderFps: this.measuredFps,
      simHz: SIM_TICK_HZ,
      seed: this.state.seed,
      consoleErrorCount: this.consoleErrorCount,
    });
  }

  private exposeDebugBridge(): void {
    const bridge: DebugBridge = {
      version: CONTRACT_VERSION,
      getState: () => this.state,
      getStateHash: () => this.state.stateHash,
      getTick: () => this.state.tick,
      getPhase: () => this.state.phase,
      getRenderSettings: () => ({ ...this.renderSettings }),
      setRenderSettings: (partial) => this.updateRenderSettings(partial),
      getAssetPackMode: () => this.renderSettings.assetPack,
      setAssetPackMode: (mode) => this.setAssetPackMode(mode),
      stepTicks: (count, input) => this.stepTicks(count, input),
      reset: (seed) => this.reset(seed),
      jumpToPhase: (phase) => this.jumpToPhase(phase),
      grantGold: (delta) => this.grantGold(delta),
      grantIngredient: (id, qty) => this.grantIngredient(id, qty),
      setDiveOxygen: (oxygen) => this.setDiveOxygen(oxygen),
      setDiveDepth: (depth) => this.setDiveDepth(depth),
      exportSave: () => this.saveManager.save(this.state, this.renderSettings, this.controlsProfile),
      importSave: (rawJson) => {
        const imported = this.saveManager.importJson(rawJson);
        if (!imported) return false;
        this.renderSettings = { ...DEFAULT_RENDER_SETTINGS, ...imported.renderSettings };
        this.controlsProfile = imported.controlsProfile;
        this.state = hydrateSimStateFromSave(imported, "boat");
        this.prevState = this.state;
        this.hud.setSaveStatus(true, null);
        this.renderNow(1, SIM_FIXED_DT);
        return true;
      },
    };
    const host = globalThis as unknown as DebugBridgeHost;
    host[DEBUG_BRIDGE_GLOBAL_KEY] = bridge;

    const qaBridge = {} as QaBridge;
    Object.defineProperties(qaBridge, {
      phase: { enumerable: true, get: () => this.state.phase },
      day: { enumerable: true, get: () => this.state.day },
      depth: { enumerable: true, get: () => (this.state.dive ? this.state.dive.depthMeters : 0) },
      o2: { enumerable: true, get: () => (this.state.dive ? this.state.dive.diver.oxygen : 0) },
      maxO2: { enumerable: true, get: () => (this.state.dive ? this.state.dive.diver.maxOxygen : 0) },
      carriedWeightKg: { enumerable: true, get: () => (this.state.dive ? this.state.dive.diver.weightKg : 0) },
      maxWeightKg: { enumerable: true, get: () => (this.state.dive ? this.state.dive.diver.cargoCapacityKg : 0) },
      activeWeapon: {
        enumerable: true,
        get: () =>
          this.state.phase === "dive" && this.state.dive
            ? this.state.dive.activeSlot === "firearm"
              ? (this.state.dive.primaryFirearm?.weaponId ?? "firearm")
              : this.state.dive.activeSlot
            : null,
      },
      activeSlot: { enumerable: true, get: () => (this.state.dive ? this.state.dive.activeSlot : null) },
      coords: {
        enumerable: true,
        get: () =>
          this.state.dive
            ? Object.freeze({ x: this.state.dive.diver.x, y: this.state.dive.diver.y })
            : null,
      },
      aimAngleRad: { enumerable: true, get: () => (this.state.dive ? this.state.dive.diver.aimAngleRad : null) },
      aimActive: { enumerable: true, get: () => this.input.isAimActive() },
      touchActive: { enumerable: true, get: () => this.input.isTouchActive() },
      bossState: { enumerable: true, get: () => this.buildQaBossState() },
      renderFps: { enumerable: true, get: () => this.measuredFps },
      simHz: { enumerable: true, get: () => SIM_TICK_HZ },
      seed: { enumerable: true, get: () => this.state.seed },
      consoleErrorCount: { enumerable: true, get: () => this.consoleErrorCount },
      getSnapshot: { enumerable: true, value: () => this.buildQaSnapshot() },
      warpPhase: { enumerable: true, value: (phase: GamePhase) => this.jumpToPhase(phase) },
      warpDepth: { enumerable: true, value: (depthMeters: number) => this.warpToDepth(depthMeters) },
      warpBoss: { enumerable: true, value: (bossId: BossId) => this.warpToBoss(bossId) },
      applyLoadoutPreset: { enumerable: true, value: (preset: QaLoadoutPreset) => this.applyLoadoutPreset(preset) },
      projectWorldToScreen: {
        enumerable: true,
        value: (worldX: number, worldY: number) =>
          this.state.phase === "dive" ? this.renderer.projectWorldToScreen(worldX, worldY) : null,
      },
    });
    host[QA_BRIDGE_GLOBAL_KEY] = Object.freeze(qaBridge);
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    console.error = this.origConsoleError;
    window.removeEventListener("error", this.onRuntimeError);
    window.removeEventListener("unhandledrejection", this.onRuntimeError);
    window.removeEventListener("keydown", this.onDevKeyDown);
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("orientationchange", this.onResize);
    window.visualViewport?.removeEventListener("resize", this.onResize);
    window.visualViewport?.removeEventListener("scroll", this.onResize);
    window.removeEventListener("pointerdown", this.onUnlockAudio);
    window.removeEventListener("touchend", this.onUnlockAudio);
    window.removeEventListener("keydown", this.onUnlockAudio);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.hud.dispose();
    this.input.dispose();
    this.audio.dispose();
    this.renderer.dispose();
  }
}
