/**
 * Thin DOM overlay layer for Title, Boat Intermission (iDiver Upgrades & Ledger),
 * Active Dive HUD (+ Harpoon Struggle QTE), Dive Summary, Night Sushi Stub
 * (Slice 2B placeholder), Pause Settings, Touch Overlay shell, and dev F9 Drawer.
 *
 * Emits pure MenuCommand / setting intents; never mutates SimState directly.
 */
import type {
  AssetPackMode,
  ColorblindPalette,
  GamePhase,
  MenuCommand,
  RenderSettings,
  SimEvent,
  SimState,
  TargetFps,
} from "../contracts/index.js";
import type { PackLoadReport } from "../assets/packLoader.js";
import {
  GEAR_UPGRADE_TRACKS,
  SHALLOWS_SPECIES,
  TUNING,
  computeLootGoldValue,
  getFirearmById,
  getGearTier,
  getNextGearTier,
  getSpeciesById,
} from "../data/index.js";
import { getDiveCarriedGold } from "../sim/index.js";

export interface HudCallbacks {
  onCommand(cmd: MenuCommand): void;
  onUpdateSettings(partial: Partial<RenderSettings>): void;
  onSelectAssetPack(mode: AssetPackMode): void;
  onTogglePause(): void;
  onReturnToTitle(): void;
  onDebugWarp(phase: GamePhase): void;
  onDebugToggleGodO2(enabled: boolean): void;
  onDebugAddGold(amount: number): void;
  onDebugAddFish(): void;
  onDebugStepTicks(count: number): void;
  onDebugReset(seed: number): void;
}

interface ToastEntry {
  readonly text: string;
  expiresAtMs: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatStars(count: number): string {
  return "★".repeat(Math.max(1, Math.min(3, count))) + "☆".repeat(Math.max(0, 3 - count));
}

function capitalize(word: string): string {
  return word.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export class HudOverlay {
  private readonly layerEl: HTMLDivElement;
  private readonly touchEl: HTMLDivElement;
  private readonly debugEl: HTMLElement;
  private readonly callbacks: HudCallbacks;
  private readonly devMode: boolean;

  private boatTab: "upgrades" | "ledger" = "upgrades";
  private debugOpen = false;
  private godO2Enabled = false;
  private hasExistingSave = false;
  private recoveryNotice: string | null = null;
  private lastSignature = "";
  private lastDebugText = "";
  private readonly toasts: ToastEntry[] = [];

  constructor(root: HTMLElement, callbacks: HudCallbacks, devMode: boolean) {
    this.callbacks = callbacks;
    this.devMode = devMode;

    this.layerEl = document.createElement("div");
    this.layerEl.className = "kd-layer";
    root.appendChild(this.layerEl);

    // Strictly hidden at desktop boot; InputDriver unhides only on genuine touch gesture
    this.touchEl = document.createElement("div");
    this.touchEl.className = "kd-touch";
    this.touchEl.hidden = true;
    this.touchEl.innerHTML = `
      <div class="kd-touch-stick" data-touch-stick>
        <div class="kd-touch-knob" data-touch-knob></div>
      </div>
      <div class="kd-touch-actions">
        <button type="button" class="kd-touch-btn" data-touch-swap>SWAP</button>
        <button type="button" class="kd-touch-btn" data-touch-dash>DASH</button>
        <button type="button" class="kd-touch-btn" data-touch-knife>KNIFE</button>
        <button type="button" class="kd-touch-btn" data-touch-fire>FIRE</button>
        <button type="button" class="kd-touch-btn" style="grid-column: span 2; width: 138px; height: 48px; border-radius: 24px;" data-touch-act>REEL / ACT</button>
      </div>
    `;
    root.appendChild(this.touchEl);

    this.debugEl = document.createElement("aside");
    this.debugEl.className = "kd-debug";
    this.debugEl.hidden = true;
    if (this.devMode) {
      this.debugEl.innerHTML = `
        <div class="kd-row">
          <h4>F9 PLAYTEST DRAWER</h4>
          <button type="button" data-dbg="close">×</button>
        </div>
        <div class="kd-debug-kv" data-dbg-stats></div>
        <div>Phase Warp</div>
        <div class="kd-debug-grid">
          <button type="button" data-warp="title">title</button>
          <button type="button" data-warp="boat">boat</button>
          <button type="button" data-warp="dive">dive</button>
          <button type="button" data-warp="dive_summary">summary</button>
          <button type="button" data-warp="sushi_prep">sushi stub</button>
        </div>
        <label style="display:flex;align-items:center;gap:6px;margin:6px 0;">
          <input type="checkbox" data-dbg="god-o2" /> God-Mode O2
        </label>
        <div class="kd-debug-grid">
          <button type="button" data-dbg="gold">+250 Gold</button>
          <button type="button" data-dbg="fish">+3 Fish</button>
          <button type="button" data-dbg="reset">Reset Seed</button>
        </div>
        <div>Deterministic Step</div>
        <div class="kd-debug-grid">
          <button type="button" data-step="1">+1 tick</button>
          <button type="button" data-step="10">+10 ticks</button>
          <button type="button" data-step="50">+50 ticks</button>
        </div>
      `;
      this.debugEl.addEventListener("click", (e) => {
        const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("button");
        if (!target) return;
        const warp = target.dataset["warp"] as GamePhase | undefined;
        if (warp) {
          this.callbacks.onDebugWarp(warp);
          return;
        }
        const stepStr = target.dataset["step"];
        if (stepStr) {
          this.callbacks.onDebugStepTicks(Number(stepStr));
          return;
        }
        const action = target.dataset["dbg"];
        if (action === "close") this.setDebugOpen(false);
        else if (action === "gold") this.callbacks.onDebugAddGold(250);
        else if (action === "fish") this.callbacks.onDebugAddFish();
        else if (action === "reset") this.callbacks.onDebugReset(0x4b524e4b);
      });
      this.debugEl.addEventListener("change", (e) => {
        const input = e.target as HTMLInputElement | null;
        if (input?.dataset["dbg"] === "god-o2") {
          this.godO2Enabled = input.checked;
          this.callbacks.onDebugToggleGodO2(input.checked);
        }
      });
      root.appendChild(this.debugEl);
    }

    this.layerEl.addEventListener("click", this.handleClick);
    this.layerEl.addEventListener("change", this.handleChange);
  }

  getTouchOverlayElement(): HTMLElement {
    return this.touchEl;
  }

  setSaveStatus(hasExistingSave: boolean, recoveryNotice: string | null): void {
    this.hasExistingSave = hasExistingSave;
    this.recoveryNotice = recoveryNotice;
    this.lastSignature = "";
  }

  toggleDebug(): void {
    if (!this.devMode) return;
    this.setDebugOpen(!this.debugOpen);
  }

  setDebugOpen(open: boolean): void {
    if (!this.devMode) return;
    this.debugOpen = open;
    this.debugEl.hidden = !open;
    this.lastDebugText = "";
  }

  pushToast(text: string, durationMs = 2600): void {
    this.toasts.push({ text, expiresAtMs: performance.now() + durationMs });
    if (this.toasts.length > 4) this.toasts.shift();
    this.lastSignature = "";
  }

  ingestEvents(events: readonly SimEvent[]): void {
    for (const ev of events) {
      if (ev.type === "creature_captured") {
        const name = getSpeciesById(ev.speciesId)?.name ?? capitalize(ev.speciesId);
        this.pushToast(`${formatStars(ev.starRank)} ${name} · ${ev.weightKg.toFixed(1)} kg`);
      } else if (ev.type === "pickup_collected") {
        if (ev.kind === "ammo_box") this.pushToast(`Ammo Crate +${ev.amount} darts`);
        else if (ev.kind === "weapon_crate") this.pushToast(`Salvage Chest! ${getFirearmById(ev.itemId).name} +${ev.amount}g`);
        else if (ev.kind === "harpoon_tip") this.pushToast("Harpoon Tip: SHOCK installed!");
        else if (ev.kind === "o2_tank") this.pushToast(`Spare Tank +${ev.amount} O2`);
        else if (ev.kind === "gold_cache") this.pushToast(`Sunken Coins +${ev.amount}g`);
      } else if (ev.type === "oxygen_refilled") {
        this.pushToast(`O2 Refilled +${Math.round(ev.amount)}`);
      } else if (ev.type === "upgrade_purchased") {
        const track = GEAR_UPGRADE_TRACKS.find((t) => t.key === ev.key);
        this.pushToast(`${track?.label ?? ev.key} upgraded to Lv.${ev.newLevel}!`);
      }
    }
  }

  private readonly handleClick = (e: Event): void => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (!btn) return;
    const action = btn.dataset["action"];
    switch (action) {
      case "new_game":
        this.recoveryNotice = null;
        this.callbacks.onCommand({ type: "start_new_game" });
        break;
      case "continue_game":
        this.callbacks.onCommand({ type: "continue_game" });
        break;
      case "launch_dive":
        this.callbacks.onCommand({ type: "launch_dive" });
        break;
      case "enter_sushi":
        this.callbacks.onCommand({ type: "enter_sushi_prep" });
        break;
      case "ack_summary":
      case "next_day":
        this.callbacks.onCommand({ type: "acknowledge_summary" });
        break;
      case "resume":
        this.callbacks.onTogglePause();
        break;
      case "go_title":
        this.callbacks.onReturnToTitle();
        break;
      case "tab_upgrades":
        this.boatTab = "upgrades";
        this.lastSignature = "";
        break;
      case "tab_ledger":
        this.boatTab = "ledger";
        this.lastSignature = "";
        break;
      case "buy_gear": {
        const key = btn.dataset["key"];
        if (
          key === "o2TankLevel" ||
          key === "cargoBoxLevel" ||
          key === "divingSuitLevel" ||
          key === "harpoonLevel"
        ) {
          this.callbacks.onCommand({ type: "buy_gear_upgrade", key });
        }
        break;
      }
      case "pack_mode": {
        const mode = btn.dataset["mode"];
        if (mode === "builtin" || mode === "custom") {
          this.callbacks.onSelectAssetPack(mode);
        }
        break;
      }
      case "cycle_fps": {
        const cur = Number(btn.dataset["fps"] ?? "120");
        const next: TargetFps = cur === 30 ? 60 : cur === 60 ? 120 : 30;
        this.callbacks.onUpdateSettings({ targetFps: next });
        break;
      }
      default:
        break;
    }
  };

  private readonly handleChange = (e: Event): void => {
    const el = e.target as HTMLInputElement | HTMLSelectElement | null;
    if (!el) return;
    const setting = el.dataset["setting"];
    if (!setting) return;
    if (setting === "targetFps") {
      const v = Number(el.value);
      if (v === 30 || v === 60 || v === 120) this.callbacks.onUpdateSettings({ targetFps: v });
    } else if (setting === "classicTickSnap" && el instanceof HTMLInputElement) {
      this.callbacks.onUpdateSettings({ classicTickSnap: el.checked });
    } else if (setting === "reducedMotion" && el instanceof HTMLInputElement) {
      this.callbacks.onUpdateSettings({ reducedMotion: el.checked });
    } else if (setting === "showFpsOverlay" && el instanceof HTMLInputElement) {
      this.callbacks.onUpdateSettings({ showFpsOverlay: el.checked });
    } else if (setting === "colorblindPalette") {
      this.callbacks.onUpdateSettings({ colorblindPalette: el.value as ColorblindPalette });
    } else if (setting === "masterVolume") {
      this.callbacks.onUpdateSettings({ masterVolume: Number(el.value) });
    }
  };

  render(
    state: SimState,
    settings: RenderSettings,
    packReport: PackLoadReport,
    measuredFps: number,
  ): void {
    const now = performance.now();
    let activeToastCount = 0;
    while (this.toasts.length > 0 && (this.toasts[0]?.expiresAtMs ?? 0) <= now) {
      this.toasts.shift();
    }
    activeToastCount = this.toasts.length;

    if (this.devMode && this.debugOpen) {
      const dive = state.dive;
      const statsText = [
        `tick: ${state.tick} | phase: ${state.phase}`,
        `day: ${state.day} (${state.timeOfDay}) | ${state.weather}`,
        `gold: ${state.meta.gold} | rng: 0x${(state.rngState >>> 0).toString(16)}`,
        `hash: ${state.stateHash}`,
        dive
          ? `pos: (${dive.diver.x.toFixed(1)}, ${dive.depthMeters.toFixed(1)}m) | o2: ${dive.diver.oxygen.toFixed(1)}/${dive.diver.maxOxygen}${this.godO2Enabled ? " [GOD]" : ""}`
          : "dive: inactive",
      ].join("\n");
      if (statsText !== this.lastDebugText) {
        this.lastDebugText = statsText;
        const slot = this.debugEl.querySelector<HTMLElement>("[data-dbg-stats]");
        if (slot) slot.textContent = statsText;
      }
    }

    const d = state.dive;
    const sig =
      state.phase === "dive" && d
        ? [
            state.phase,
            state.paused ? 1 : 0,
            Math.round(d.diver.oxygen),
            d.diver.maxOxygen,
            d.depthMeters.toFixed(1),
            d.diver.pressureTier,
            d.diver.warningLevel,
            d.diver.weightKg.toFixed(1),
            d.diver.overweightTier,
            d.activeSlot,
            d.harpoon.tip,
            d.harpoon.phase,
            d.harpoon.struggle ? `${d.harpoon.struggle.kind}:${Math.round(d.harpoon.struggle.gauge)}:${d.harpoon.struggle.pointerPos.toFixed(2)}:${d.harpoon.struggle.expectedSide}` : "",
            d.primaryFirearm ? `${d.primaryFirearm.weaponId}:${d.primaryFirearm.ammoInMag}/${d.primaryFirearm.reserveAmmo}:${d.primaryFirearm.reloadTicks > 0 ? 1 : 0}` : "",
            d.catchesCount,
            getDiveCarriedGold(d),
            Math.round(d.diver.surfaceHoldSec * 10),
            d.escapePods.some((p) => Math.hypot(d.diver.x - p.x, d.diver.y - p.y) <= TUNING.world.escapePodInteractRadius) ? 1 : 0,
            d.creatures.some((c) => c.speciesId === "crimson_saw_shark" && c.aiState === "telegraph") ? 1 : 0,
            d.creatures.some((c) => c.aiState === "carvable" && Math.hypot(d.diver.x - c.x, d.diver.y - c.y) <= TUNING.world.carveInteractRadius + c.radius) ? 1 : 0,
            activeToastCount,
            settings.showFpsOverlay ? measuredFps : 0,
            settings.targetFps,
            settings.classicTickSnap ? 1 : 0,
            settings.colorblindPalette,
          ].join("|")
        : [
            state.phase,
            state.stateHash,
            this.boatTab,
            this.hasExistingSave ? 1 : 0,
            this.recoveryNotice ?? "",
            packReport.mode,
            packReport.overriddenKeys,
            settings.targetFps,
            activeToastCount,
            settings.showFpsOverlay ? measuredFps : 0,
          ].join("|");

    if (sig === this.lastSignature) return;
    this.lastSignature = sig;

    const fpsHtml = settings.showFpsOverlay ? `<div class="kd-fps">${measuredFps} FPS · 50 Hz sim</div>` : "";
    const toastHtml =
      this.toasts.length > 0
        ? `<div class="kd-toast-stack">${this.toasts.map((t) => `<div class="kd-toast">${escapeHtml(t.text)}</div>`).join("")}</div>`
        : "";

    if (state.phase === "title") {
      this.layerEl.innerHTML = `
        <div class="kd-center" style="height:100%;">
          <div class="kd-panel kd-title-card">
            <div class="kd-kicker">Blue Hole Expedition · 0m–50m</div>
            <h1 class="kd-logo">KRUNKED<br/>THE DIVER</h1>
            <p class="kd-sub">Spearfish the sunlit Shallows, outmaneuver the Crimson Saw Shark, and upgrade your iDiver rig on deck.</p>
            ${this.recoveryNotice ? `<div class="kd-notice">${escapeHtml(this.recoveryNotice)}</div>` : ""}
            <div class="kd-stack">
              ${this.hasExistingSave ? `<button type="button" class="kd-btn kd-btn-primary" data-action="continue_game">Continue Expedition (Day ${state.day} · ${state.meta.gold}g)</button>` : ""}
              <button type="button" class="kd-btn ${this.hasExistingSave ? "" : "kd-btn-primary"}" data-action="new_game">${this.hasExistingSave ? "Start New Expedition" : "Dive In — New Expedition"}</button>
            </div>
            <div class="kd-pack-bar">
              <div class="kd-row">
                <strong>Asset Pack</strong>
                <div class="kd-row" style="gap:6px;">
                  <button type="button" class="kd-btn kd-btn-sm ${packReport.mode === "builtin" ? "kd-tab-active" : ""}" data-action="pack_mode" data-mode="builtin">Built-In Pixel</button>
                  <button type="button" class="kd-btn kd-btn-sm ${packReport.mode === "custom" ? "kd-tab-active" : ""}" data-action="pack_mode" data-mode="custom">.diver-assets/</button>
                  <button type="button" class="kd-btn kd-btn-sm" data-action="cycle_fps" data-fps="${settings.targetFps}">${settings.targetFps} FPS</button>
                </div>
              </div>
              <div class="kd-pack-note">${escapeHtml(packReport.statusMessage)}</div>
            </div>
            <div class="kd-keys-strip">
              WASD / Stick: Swim · Shift: Dash · Mouse / RT: Aim &amp; Hold Harpoon · RMB / K: Knife · Q: Swap · R: Reload · Space: Reel / Extract
            </div>
          </div>
        </div>
        ${fpsHtml}
      `;
      return;
    }

    if (state.phase === "boat") {
      const totalFillets = Object.values(state.meta.pantry).reduce((a, b) => a + b, 0);
      const isEvening = state.timeOfDay === "evening";
      const featuredTracks = GEAR_UPGRADE_TRACKS.filter((t) => t.featuredInIntermission);
      const bodyHtml =
        this.boatTab === "upgrades"
          ? `<div class="kd-upgrade-grid">${featuredTracks
              .map((track) => {
                const lv = state.meta.gear[track.key];
                const cur = getGearTier(track.key, lv);
                const next = getNextGearTier(track.key, lv);
                const canAfford = next !== null && state.meta.gold >= next.costGold;
                return `
                  <div class="kd-upgrade-card">
                    <div>
                      <div class="kd-row">
                        <span class="kd-upgrade-title">${escapeHtml(track.label)}</span>
                        <span class="kd-upgrade-lv">Lv.${lv}</span>
                      </div>
                      <div class="kd-upgrade-stat">${escapeHtml(cur.summary)}</div>
                      <div class="kd-upgrade-next">${next ? `Next: ${escapeHtml(next.summary)}` : "MAX TIER"}</div>
                    </div>
                    <button type="button" class="kd-btn kd-btn-sm ${canAfford ? "kd-btn-accent" : ""}" data-action="buy_gear" data-key="${track.key}" ${!canAfford ? "disabled" : ""}>
                      ${next ? `Upgrade · ${next.costGold}g` : "Maxed"}
                    </button>
                  </div>
                `;
              })
              .join("")}</div>`
          : `<div class="kd-ledger-list">${SHALLOWS_SPECIES.map((sp) => {
              const rec = state.meta.discoveredSpecies[sp.id];
              const fillets = state.meta.pantry[sp.id] ?? 0;
              return `
                <div class="kd-ledger-item">
                  <div class="kd-row">
                    <strong>${escapeHtml(rec ? sp.name : "???")}</strong>
                    <span class="kd-stars">${rec ? formatStars(rec.bestStar) : "☆☆☆"}</span>
                  </div>
                  <div style="color:#94a3b8;font-size:11px;margin-top:3px;">
                    ${rec ? `Caught ${rec.caughtCount} · Best ${rec.heaviestKg.toFixed(1)} kg · Pantry ${fillets}` : `${sp.minDepthMeters}–${sp.maxDepthMeters}m Shallows`}
                  </div>
                </div>
              `;
            }).join("")}</div>`;

      this.layerEl.innerHTML = `
        <div class="kd-boat-shell">
          <div class="kd-topbar">
            <div class="kd-chip-group">
              <div class="kd-chip">Day ${state.day} · ${capitalize(state.timeOfDay)}</div>
              <div class="kd-chip">${capitalize(state.weather)}</div>
              <div class="kd-chip kd-chip-gold">${state.meta.gold}g Gold</div>
              <div class="kd-chip">Pantry: ${totalFillets} fillets</div>
            </div>
            <div class="kd-chip-group">
              ${!isEvening ? `<button type="button" class="kd-btn kd-btn-sm" data-action="enter_sushi">Skip to Evening</button>` : ""}
              <button type="button" class="kd-btn kd-btn-sm" data-action="go_title">Title</button>
            </div>
          </div>

          <div class="kd-panel kd-boat-dock">
            <div class="kd-row" style="margin-bottom:10px;">
              <div class="kd-tabs" style="margin-bottom:0;">
                <button type="button" class="kd-btn kd-btn-sm ${this.boatTab === "upgrades" ? "kd-tab-active" : ""}" data-action="tab_upgrades">iDiver Upgrades</button>
                <button type="button" class="kd-btn kd-btn-sm ${this.boatTab === "ledger" ? "kd-tab-active" : ""}" data-action="tab_ledger">Catch Ledger (${Object.keys(state.meta.discoveredSpecies).length}/${SHALLOWS_SPECIES.length})</button>
              </div>
              ${
                isEvening
                  ? `<button type="button" class="kd-btn kd-btn-primary" data-action="enter_sushi">Evening Dock →</button>`
                  : `<button type="button" class="kd-btn kd-btn-primary" data-action="launch_dive">Launch Dive · Shallows</button>`
              }
            </div>
            ${bodyHtml}
          </div>
        </div>
        ${toastHtml}
        ${fpsHtml}
      `;
      return;
    }

    if (state.phase === "dive" && d) {
      const o2Pct = Math.max(0, Math.min(100, (d.diver.oxygen / Math.max(1, d.diver.maxOxygen)) * 100));
      const o2Cls = d.diver.warningLevel === "urgent" ? "urgent" : d.diver.warningLevel === "low" ? "warn" : "";
      const wtPct = Math.max(0, Math.min(100, (d.diver.weightKg / Math.max(1, d.diver.overweightLimitKg)) * 100));
      const wtCls = d.diver.overweightTier === 2 ? "urgent" : d.diver.overweightTier === 1 ? "warn" : "";
      const pressureLabel =
        d.diver.pressureTier === "safe"
          ? "SAFE"
          : `${d.diver.pressureTier.toUpperCase()} PRESSURE`;
      const firearmLabel = d.primaryFirearm
        ? d.primaryFirearm.reloadTicks > 0
          ? "RELOAD…"
          : `${d.primaryFirearm.ammoInMag}/${d.primaryFirearm.reserveAmmo}`
        : "—";

      let bottomHtml = "";
      if (d.harpoon.phase === "struggle" && d.harpoon.struggle) {
        const q = d.harpoon.struggle;
        const pct = Math.max(0, Math.min(100, (q.gauge / q.maxGauge) * 100));
        const instruction =
          q.kind === "tap"
            ? "TAP SPACE / CLICK TO REEL!"
            : q.kind === "alternate_lr"
              ? `PULL ${q.expectedSide === -1 ? "◄ A / LEFT" : "D / RIGHT ►"}!`
              : "HIT SPACE / CLICK IN GREEN!";
        const timingHtml =
          q.kind === "timing_bar"
            ? `<div class="kd-timing-track"><div class="kd-timing-sweet"></div><div class="kd-timing-needle" style="left:${Math.round(q.pointerPos * 100)}%;"></div></div>`
            : "";
        bottomHtml = `
          <div class="kd-qte-card">
            <div class="kd-qte-title">${instruction}</div>
            ${timingHtml}
            <div class="kd-bar-track"><div class="kd-bar-fill kd-bar-wt" style="width:${pct.toFixed(1)}%;"></div></div>
          </div>
        `;
      } else {
        const sharkLock = d.creatures.some((c) => c.speciesId === "crimson_saw_shark" && c.aiState === "telegraph");
        const nearPod = d.escapePods.some((p) => Math.hypot(d.diver.x - p.x, d.diver.y - p.y) <= TUNING.world.escapePodInteractRadius);
        const nearCarve = d.creatures.some((c) => c.aiState === "carvable" && Math.hypot(d.diver.x - c.x, d.diver.y - c.y) <= TUNING.world.carveInteractRadius + c.radius);
        if (sharkLock) {
          bottomHtml += `<div class="kd-prompt-pill kd-prompt-danger">⚠ SAW SHARK CHARGING — DASH CLEAR!</div>`;
        }
        if (nearCarve) {
          bottomHtml += `<div class="kd-prompt-pill">PRESS SPACE OR RMB — Carve Prime Shark Cut</div>`;
        } else if (nearPod) {
          bottomHtml += `<div class="kd-prompt-pill">HOLD SPACE — Launch Escape Pod</div>`;
        } else if (d.depthMeters <= TUNING.world.surfaceExtractDepthMeters) {
          bottomHtml += `<div class="kd-prompt-pill">HOLD SPACE — Return to Boat</div>`;
        }
      }

      const pauseHtml = state.paused
        ? `
          <div class="kd-center" style="position:absolute;inset:0;background:rgba(2,8,18,0.62);">
            <div class="kd-panel" style="width:360px;">
              <h3 style="margin:0 0 12px;color:#fef08a;">Dive Paused</h3>
              <div class="kd-stack" style="font-size:13px;margin-bottom:14px;">
                <label class="kd-row">
                  <span>Target FPS</span>
                  <select data-setting="targetFps">
                    <option value="30" ${settings.targetFps === 30 ? "selected" : ""}>30 FPS</option>
                    <option value="60" ${settings.targetFps === 60 ? "selected" : ""}>60 FPS</option>
                    <option value="120" ${settings.targetFps === 120 ? "selected" : ""}>120 FPS</option>
                  </select>
                </label>
                <label class="kd-row">
                  <span>Colorblind Mode</span>
                  <select data-setting="colorblindPalette">
                    <option value="none" ${settings.colorblindPalette === "none" ? "selected" : ""}>None</option>
                    <option value="deuteranopia" ${settings.colorblindPalette === "deuteranopia" ? "selected" : ""}>Deuteranopia</option>
                    <option value="protanopia" ${settings.colorblindPalette === "protanopia" ? "selected" : ""}>Protanopia</option>
                    <option value="tritanopia" ${settings.colorblindPalette === "tritanopia" ? "selected" : ""}>Tritanopia</option>
                  </select>
                </label>
                <label class="kd-row">
                  <span>Classic 50 Hz Tick Snap</span>
                  <input type="checkbox" data-setting="classicTickSnap" ${settings.classicTickSnap ? "checked" : ""} />
                </label>
                <label class="kd-row">
                  <span>Reduced Motion</span>
                  <input type="checkbox" data-setting="reducedMotion" ${settings.reducedMotion ? "checked" : ""} />
                </label>
                <label class="kd-row">
                  <span>Show FPS Counter</span>
                  <input type="checkbox" data-setting="showFpsOverlay" ${settings.showFpsOverlay ? "checked" : ""} />
                </label>
                <label class="kd-row">
                  <span>Master Volume</span>
                  <input type="range" min="0" max="1" step="0.05" value="${settings.masterVolume}" data-setting="masterVolume" />
                </label>
              </div>
              <div class="kd-stack">
                <button type="button" class="kd-btn kd-btn-primary" data-action="resume">Resume Dive</button>
                <button type="button" class="kd-btn" data-action="go_title">Exit to Title</button>
              </div>
            </div>
          </div>
        `
        : "";

      this.layerEl.innerHTML = `
        <div class="kd-hud-tl">
          <div class="kd-meter-box ${o2Cls}">
            <div class="kd-meter-head">
              <span>O₂ TANK</span>
              <span>${Math.ceil(d.diver.oxygen)} / ${d.diver.maxOxygen}</span>
            </div>
            <div class="kd-bar-track">
              <div class="kd-bar-fill kd-bar-o2 ${o2Cls}" style="width:${o2Pct.toFixed(1)}%;"></div>
            </div>
            <div class="kd-row" style="margin-top:6px;font-size:11px;color:${d.diver.pressureTier === "safe" ? "#7dd3fc" : "#fda4af"};font-weight:700;">
              <span>Depth ${d.depthMeters.toFixed(1)}m</span>
              <span>${pressureLabel} (${d.diver.safeDepthMeters}m)</span>
            </div>
          </div>
        </div>

        <div class="kd-hud-tr">
          <div class="kd-meter-box ${wtCls}">
            <div class="kd-meter-head">
              <span>CARGO ${d.diver.overweightTier === 2 ? "· HEAVY!" : d.diver.overweightTier === 1 ? "· FULL" : ""}</span>
              <span>${d.diver.weightKg.toFixed(1)} / ${d.diver.cargoCapacityKg} kg</span>
            </div>
            <div class="kd-bar-track">
              <div class="kd-bar-fill kd-bar-wt ${wtCls}" style="width:${wtPct.toFixed(1)}%;"></div>
            </div>
            <div class="kd-row" style="margin-top:6px;font-size:11px;font-weight:700;">
              <span style="color:#e2e8f0;">Catch: ${d.catchesCount}</span>
              <span style="color:#fde047;">Found: +${getDiveCarriedGold(d)}g</span>
            </div>
          </div>
          <div class="kd-slots">
            <div class="kd-slot ${d.activeSlot === "harpoon" ? "active" : ""}">[Q] Harpoon · ${d.harpoon.tip.toUpperCase()}</div>
            <div class="kd-slot ${d.activeSlot === "firearm" ? "active" : ""}">Rifle · ${firearmLabel}</div>
            <div class="kd-slot ${d.activeSlot === "knife" ? "active" : ""}">Knife [RMB]</div>
          </div>
        </div>

        <div class="kd-hud-bc">${bottomHtml}</div>
        ${toastHtml}
        ${pauseHtml}
        ${fpsHtml}
      `;
      return;
    }

    if (state.phase === "dive_summary") {
      const sum = state.meta.lastDiveSummary;
      const reasonTitle =
        sum?.exitReason === "escape_pod"
          ? "Escape Pod Extraction"
          : sum?.exitReason === "oxygen_depleted"
            ? "Oxygen Depleted — Rescued"
            : "Surfaced Safely";
      const rowsHtml =
        sum && sum.securedItems.length > 0
          ? sum.securedItems
              .map((item) => {
                const name = item.speciesId
                  ? (getSpeciesById(item.speciesId)?.name ?? capitalize(item.speciesId))
                  : capitalize(item.itemId);
                const val = computeLootGoldValue(item.speciesId, item.starRank, item.quantity);
                return `
                  <div class="kd-catch-row">
                    <span><strong>${escapeHtml(name)}</strong> · ${item.unitWeightKg.toFixed(1)} kg</span>
                    <span><span class="kd-stars">${formatStars(item.starRank)}</span> &nbsp; <strong style="color:#fde047;">+${val}g</strong></span>
                  </div>
                `;
              })
              .join("")
          : `<div class="kd-catch-row" style="justify-content:center;color:#94a3b8;">No catches secured on this dive.</div>`;

      this.layerEl.innerHTML = `
        <div class="kd-center" style="height:100%;">
          <div class="kd-panel kd-summary-card">
            <div class="kd-kicker">Day ${sum?.day ?? state.day} · Dive Log</div>
            <h2 style="margin:0 0 8px;color:${sum?.exitReason === "oxygen_depleted" ? "#fda4af" : "#fef08a"};">${reasonTitle}</h2>
            ${sum && sum.lostItemCount > 0 ? `<div class="kd-notice">Emergency salvage preserved your highest-value item; ${sum.lostItemCount} other item(s) were left in the reef.</div>` : ""}
            <div class="kd-summary-grid">
              <div class="kd-stat-tile"><div class="kd-stat-label">Max Depth</div><div class="kd-stat-val">${(sum?.maxDepthMeters ?? 0).toFixed(1)}m</div></div>
              <div class="kd-stat-tile"><div class="kd-stat-label">Duration</div><div class="kd-stat-val">${Math.round(sum?.durationSec ?? 0)}s</div></div>
              <div class="kd-stat-tile"><div class="kd-stat-label">Earned Gold</div><div class="kd-stat-val" style="color:#fde047;">+${sum?.goldFound ?? 0}g</div></div>
            </div>
            <div class="kd-catch-rows">${rowsHtml}</div>
            <div class="kd-row">
              <span style="font-size:12px;color:#cbd5e1;">Total Bank: <strong style="color:#fde047;">${state.meta.gold}g</strong></span>
              <button type="button" class="kd-btn kd-btn-primary" data-action="ack_summary">
                ${state.timeOfDay === "evening" ? "Proceed to Evening Dock →" : "Return to Boat Deck"}
              </button>
            </div>
          </div>
        </div>
        ${fpsHtml}
      `;
      return;
    }

    // Night Sushi Bar placeholder stub for Slice 2B (sushi_prep / sushi_service / night_summary / gameover)
    const pantryEntries = Object.entries(state.meta.pantry);
    const totalFillets = pantryEntries.reduce((sum, [, qty]) => sum + qty, 0);
    this.layerEl.innerHTML = `
      <div class="kd-center" style="height:100%;">
        <div class="kd-panel kd-summary-card" style="text-align:center;">
          <div class="kd-kicker">Day ${state.day} · Evening Intermission</div>
          <h2 style="margin:0 0 8px;color:#fef08a;">Night Sushi Bar (Slice 2B Stub)</h2>
          <p class="kd-sub" style="margin-bottom:14px;">
            Full evening counter service, drink pouring, wasabi grating, and staff management arrive in Slice 2B.
            Today&apos;s catch has been appraised at dockside (<strong style="color:#fde047;">${state.meta.gold}g</strong> banked) and stored fresh in cold pantry.
          </p>
          <div class="kd-stat-tile" style="margin-bottom:16px;">
            <div class="kd-stat-label">Cold Pantry Stock</div>
            <div class="kd-stat-val">${totalFillets} fillets across ${pantryEntries.length} species</div>
          </div>
          <button type="button" class="kd-btn kd-btn-primary" data-action="next_day">Advance to Next Day (Day ${state.day + 1})</button>
        </div>
      </div>
      ${fpsHtml}
    `;
  }

  dispose(): void {
    this.layerEl.removeEventListener("click", this.handleClick);
    this.layerEl.removeEventListener("change", this.handleChange);
  }
}
