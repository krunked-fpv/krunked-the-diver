/**
 * Thin DOM overlay layer for Title, Boat Intermission (iDiver Upgrades & Ledger),
 * Active Dive HUD (+ Harpoon Struggle QTE), Dive Summary, Night Sushi Bar
 * (Menu Prep, Live Service HUD, Green Tea / Wasabi QTEs, Closing Payout Ledger),
 * Pause Settings, Touch Overlay shell, and dev F9 Drawer.
 *
 * Emits pure MenuCommand / setting intents; never mutates SimState directly.
 */
import {
  NIGHT_DIVE_PENALTY_SEC,
  SIM_TICK_HZ,
  type AssetPackMode,
  type ColorblindPalette,
  type GamePhase,
  type MenuCommand,
  type QaLoadoutPreset,
  type RenderSettings,
  type SimEvent,
  type SimState,
  type TargetFps,
  type WeaponSlot,
} from "../contracts/index.js";
import type { PackLoadReport } from "../assets/packLoader.js";
import {
  ALL_SPECIES,
  ALL_WEAPONS,
  COOKSTA_RANK_PERKS,
  DIVER_CHARMS,
  DRINK_CATALOG,
  FANG_GRIP_INTERACT_RANGE_MULT,
  GEAR_UPGRADE_TRACKS,
  HARPOON_TIP_DEFS,
  MAX_EQUIPPED_CHARMS,
  MAX_HALL_STAFF,
  MAX_KITCHEN_STAFF,
  RECRUIT_AD_TIERS,
  SIGNATURE_RECIPES,
  SPECIAL_EVENT_NIGHTS,
  SUSHI_RECIPES,
  SUSHI_STAFF_CATALOG,
  TUNING,
  WORKSHOP_CMD,
  canForgeCharm,
  canResearchRecipe,
  computeKitchenCookSpeedMultiplier,
  computeReputationRank,
  computeTotalActiveStaffWages,
  getAvailableArtisanFlames,
  getBlueprintCount,
  getCharmById,
  getCookstaRankPerk,
  getDepthZoneById,
  getDiveGadgetById,
  getDockFishFilletSellPrice,
  getEffectiveMenuRecipePrice,
  getEquippedCharmIds,
  getEquippedHarpoonTip,
  getFirearmById,
  getGearTier,
  getHallStaffStats,
  getHarpoonTipLevel,
  getHarpoonTipTierSpec,
  getMaxServingsFromPantry,
  getNextCookstaRankPerk,
  getNextGearTier,
  getNextHarpoonTipTierSpec,
  getNextWeaponTierSpec,
  getOreSalvageLabel,
  getOwnedWeaponTier,
  getRankIndex,
  getRecipeById,
  getRecipeEnhanceFilletCost,
  getRecipePrice,
  getRecipeServingIngredients,
  getRecipeTaste,
  getSpecialEventNight,
  getSpeciesById,
  getStaffById,
  getStaffCookSpeedBonus,
  getStaffDailyWage,
  getStaffTrainCostGold,
  getWeaponTierSpec,
  hasEquippedCharm,
  hasRequiredMaterials,
  isCharmEquipped,
  isCharmForged,
  isDiveGadgetId,
  isHeadlampActiveAtDepth,
  isRecipeUnlocked,
  type MaterialRequirement,
} from "../data/index.js";
import {
  MANTIS_PULLEY,
  buildRecommendedMenuPlan,
  computeServiceCombo,
  countPantryFillets,
  describeSushiContextPrompt,
  evaluateMenuVariety,
  findNearbyWolfEelAnchor,
  getActiveBossHud,
  getBossCooldownDaysRemaining,
  getBossDefinition,
  getBossTrophyDefinition,
  getDiveReserveGadget,
  getDiveScooterFuel,
  getRecipeLevel,
  getStoredBossTrophies,
  getStoredMaterials,
  getTotalMenuServings,
  getWeatherDiningModifiers,
  pickQuickReleaseBagItem,
  type BossId,
} from "../sim/index.js";

export interface HudCallbacks {
  onCommand(cmd: MenuCommand): void;
  onSelectWeaponSlot(slot: WeaponSlot, reloadIfActive: boolean): void;
  onTriggerDroneExtract(): void;
  onTriggerUseGadget?(): void;
  onBeginPromptInteract(pointerId: number): void;
  onTriggerQteDirection(side: -1 | 1): void;
  onTriggerGrateStroke?(dir: -1 | 1): void;
  onUpdateSettings(partial: Partial<RenderSettings>): void;
  onSelectAssetPack(mode: AssetPackMode): void;
  onLoadCustomPack(): void;
  onClearCustomPack(): void;
  onTogglePause(): void;
  onReturnToTitle(): void;
  onDebugWarp(phase: GamePhase): void;
  onDebugWarpDepth(depthMeters: number): void;
  onDebugWarpBoss(bossId: BossId): void;
  onDebugLoadout(preset: QaLoadoutPreset): void;
  onDebugOpenChange(open: boolean): void;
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

function formatWeatherEffectBadge(weather: SimState["weather"]): string {
  switch (weather) {
    case "heavy_rain":
      return "Heavy Rain · Storm Tuna & +15% Tips";
    case "rain":
      return "Rain · Shallows Tuna & +8% Tips";
    case "fog":
      return "Fog · Bonus Ore/Salvage & Stealth";
    default:
      return "Sunny · Clear Reef";
  }
}

function renderMaterialCostHtml(
  requirements: readonly MaterialRequirement[] | undefined,
  pantry: Readonly<Record<string, number>>,
  prefixLabel = "Ores",
): string {
  if (!requirements || requirements.length === 0) return "";
  const badges = requirements
    .map((req) => {
      const have = Math.floor(pantry[req.itemId] ?? 0);
      const ok = have >= req.quantity;
      const rawLabel =
        getBossTrophyDefinition(req.itemId)?.trophyName ??
        getOreSalvageLabel(req.itemId) ??
        capitalize(req.itemId);
      const shortLabel = rawLabel
        .replace(/^Limestone\s+/i, "")
        .replace(/^Twilight\s+/i, "")
        .replace(/^Abyssal\s+/i, "")
        .replace(/^Basalt\s+/i, "")
        .replace(/\s+Chunk$/i, "")
        .replace(/\s+Vein$/i, "");
      return `<span style="color:${ok ? "#86efac" : "#fda4af"};font-weight:700;">${escapeHtml(shortLabel)} ${have}/${req.quantity}</span>`;
    })
    .join(" · ");
  return `<div class="kd-upgrade-ores" style="font-size:10px;margin-top:3px;">${escapeHtml(prefixLabel)}: ${badges}</div>`;
}

function formatClock(ticks: number): string {
  const totalSec = Math.max(0, Math.ceil(ticks / SIM_TICK_HZ));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatTouchSushiPrompt(
  kind: string,
  rawLabel: string,
): { readonly label: string; readonly actCaption: string } {
  const clean = rawLabel.replace(/^\[[^\]]+\]\s*/i, "").trim();
  switch (kind) {
    case "serve":
      return { label: `TAP — ${clean}`, actCaption: "SERVE" };
    case "pour":
      return {
        label: clean.toLowerCase().includes("beer") ? "TAP — Pour Draft Beer" : clean.toLowerCase().includes("kettle") ? "TAP — Pour Tea" : `TAP — ${clean}`,
        actCaption: clean.toLowerCase().includes("beer") ? "POUR BEER" : "POUR TEA",
      };
    case "clean":
      return { label: `HOLD — ${clean}`, actCaption: "HOLD BUS" };
    case "wasabi":
      return {
        label: clean.toUpperCase().includes("BLOCKED")
          ? "HOLD — Grate Wasabi (Empty!)"
          : `HOLD — ${clean.replace(/^Grate Fresh Wasabi/i, "Grate Wasabi")}`,
        actCaption: "GRATE",
      };
    case "pickup":
      return { label: `TAP — ${clean}`, actCaption: "PICK UP" };
    case "trash":
      return { label: "TAP — Discard Front Plate", actCaption: "DISCARD" };
    default:
      return { label: `TAP — ${clean}`, actCaption: "ACT" };
  }
}

interface DiveHudRefs {
  readonly touchActive: boolean;
  readonly dialCirc: number;
  readonly damageVignetteEl: HTMLElement | null;
  readonly bossWrapEl: HTMLElement | null;
  readonly bossNameEl: HTMLElement | null;
  readonly bossTitleEl: HTMLElement | null;
  readonly bossTagEl: HTMLElement | null;
  readonly bossPhaseEl: HTMLElement | null;
  readonly bossFillEl: HTMLElement | null;
  readonly bossHintEl: HTMLElement | null;
  readonly bossHpTextEl: HTMLElement | null;
  readonly quickReleaseDesktopBtn: HTMLButtonElement | null;
  readonly quickReleaseMobileBtn: HTMLButtonElement | null;
  readonly clusterEl: HTMLElement | null;
  readonly dialEl: HTMLElement | null;
  readonly o2RingEl: SVGElement | null;
  readonly o2ValEl: HTMLElement | null;
  readonly o2MaxEl: HTMLElement | null;
  readonly depthNumEl: HTMLElement | null;
  readonly pressureFlagEl: HTMLElement | null;
  readonly lampEl: HTMLElement | null;
  readonly zoneEl: HTMLElement | null;
  readonly zoneTextEl: HTMLElement | null;
  readonly wtWrapEl: HTMLElement | null;
  readonly wtTextEl: HTMLElement | null;
  readonly wtFillEl: HTMLElement | null;
  readonly charmsWrapEl: HTMLElement | null;
  readonly charmPills: readonly HTMLElement[];
  readonly slotHarpoonBtn: HTMLButtonElement | null;
  readonly slotHarpoonMetaEl: HTMLElement | null;
  readonly slotFirearmBtn: HTMLButtonElement | null;
  readonly slotFirearmKeyEl: HTMLElement | null;
  readonly slotFirearmNameEl: HTMLElement | null;
  readonly slotFirearmMetaEl: HTMLElement | null;
  readonly slotKnifeBtn: HTMLButtonElement | null;
  readonly slotKnifeMetaEl: HTMLElement | null;
  readonly slotUtilityBtn: HTMLButtonElement | null;
  readonly slotUtilityKeyEl: HTMLElement | null;
  readonly slotUtilityNameEl: HTMLElement | null;
  readonly slotUtilityMetaEl: HTMLElement | null;
  readonly slotDroneBtn: HTMLButtonElement | null;
  readonly slotDroneMetaEl: HTMLElement | null;
  readonly qteCardEl: HTMLElement | null;
  readonly qteTitleEl: HTMLElement | null;
  readonly qteTimingTrackEl: HTMLElement | null;
  readonly qteTimingNeedleEl: HTMLElement | null;
  readonly qteGaugeFillEl: HTMLElement | null;
  readonly qteTouchLrRowEl: HTMLElement | null;
  readonly qteTouchLeftBtn: HTMLButtonElement | null;
  readonly qteTouchRightBtn: HTMLButtonElement | null;
  readonly qteTouchTapBtn: HTMLButtonElement | null;
  readonly promptsWrapEl: HTMLElement | null;
  readonly promptPressureEl: HTMLElement | null;
  readonly promptThreatEl: HTMLElement | null;
  readonly promptActionEl: HTMLElement | null;
  readonly promptHintEl: HTMLElement | null;
  readonly promptReleaseEl: HTMLElement | null;
  readonly toastStackEl: HTMLElement | null;
  readonly toastItems: readonly HTMLElement[];
  readonly fpsEl: HTMLElement | null;
}

interface SushiHudRefs {
  readonly touchActive: boolean;
  readonly clockBoxEl: HTMLElement | null;
  readonly clockTitleEl: HTMLElement | null;
  readonly clockValEl: HTMLElement | null;
  readonly clockFillEl: HTMLElement | null;
  readonly wasabiValEl: HTMLElement | null;
  readonly wasabiFillEl: HTMLElement | null;
  readonly stamLabelEl: HTMLElement | null;
  readonly stamValEl: HTMLElement | null;
  readonly stamFillEl: HTMLElement | null;
  readonly registerEl: HTMLElement | null;
  readonly comboEl: HTMLElement | null;
  readonly salesEl: HTMLElement | null;
  readonly tipsEl: HTMLElement | null;
  readonly dishesEl: HTMLElement | null;
  readonly drinksEl: HTMLElement | null;
  readonly trayEl: HTMLElement | null;
  readonly muteBtnEl: HTMLButtonElement | null;
  readonly pourCardEl: HTMLElement | null;
  readonly pourTitleEl: HTMLElement | null;
  readonly pourTrackEl: HTMLElement | null;
  readonly pourGoodEl: HTMLElement | null;
  readonly pourSweetEl: HTMLElement | null;
  readonly pourFillEl: HTMLElement | null;
  readonly pourFoamEl: HTMLElement | null;
  readonly pourHintEl: HTMLElement | null;
  readonly pourTouchBtn: HTMLButtonElement | null;
  readonly wasabiCardEl: HTMLElement | null;
  readonly wasabiQteTitleEl: HTMLElement | null;
  readonly wasabiQteFillEl: HTMLElement | null;
  readonly wasabiQteHintEl: HTMLElement | null;
  readonly wasabiTouchRowEl: HTMLElement | null;
  readonly wasabiTouchUpBtn: HTMLButtonElement | null;
  readonly wasabiTouchDownBtn: HTMLButtonElement | null;
  readonly promptsWrapEl: HTMLElement | null;
  readonly wasabiEmptyEl: HTMLElement | null;
  readonly promptInteractiveEl: HTMLElement | null;
  readonly promptHintEl: HTMLElement | null;
  readonly toastStackEl: HTMLElement | null;
  readonly toastItems: readonly HTMLElement[];
  readonly fpsEl: HTMLElement | null;
}

function setTextIfChanged(el: Element | null, next: string): void {
  if (el && el.textContent !== next) el.textContent = next;
}

function setClassIfChanged(el: HTMLElement | null, next: string): void {
  if (el && el.className !== next) el.className = next;
}

function setHiddenIfChanged(el: HTMLElement | null, hidden: boolean): void {
  if (el && el.hidden !== hidden) el.hidden = hidden;
}

function setAttrIfChanged(el: Element | null, attr: string, value: string): void {
  if (el && el.getAttribute(attr) !== value) el.setAttribute(attr, value);
}

export class HudOverlay {
  private readonly layerEl: HTMLDivElement;
  private readonly touchEl: HTMLDivElement;
  private readonly touchActBtnEl: HTMLButtonElement | null;
  private readonly debugEl: HTMLElement;
  private readonly callbacks: HudCallbacks;
  private readonly devMode: boolean;

  private lastTouchActCaption = "SERVE";
  private suppressSlotClickUntilMs = 0;

  private boatTab: "upgrades" | "workshop" | "staff" | "ledger" = "upgrades";
  private sushiTab: "menu" | "staff" | "cooksta" = "menu";
  private debugOpen = false;
  private godO2Enabled = false;
  private hasExistingSave = false;
  private recoveryNotice: string | null = null;
  private lastNonZeroVolume = 0.8;
  private latestState: SimState | null = null;
  private latestSettings: RenderSettings | null = null;
  private lastSignature = "";
  private mountedLayout: "none" | "dive" | "sushi_service" = "none";
  private mountedStructSig = "";
  private diveRefs: DiveHudRefs | null = null;
  private sushiRefs: SushiHudRefs | null = null;
  private lastDebugText = "";
  private zoneBannerUntilMs = 0;
  private damageFlashUntilMs = 0;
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
    this.touchEl.setAttribute("data-touch-mode", "dive");
    this.touchEl.setAttribute("data-phase-hidden", "true");
    this.touchEl.innerHTML = `
      <div class="kd-touch-group kd-touch-dive">
        <div class="kd-touch-stick" data-touch-stick aria-label="Move Joystick">
          <div class="kd-touch-stick-ring" aria-hidden="true"></div>
          <div class="kd-touch-knob" data-touch-knob></div>
        </div>
        <div class="kd-touch-actions-dive">
          <button type="button" class="kd-touch-btn kd-touch-swap" data-touch-swap aria-label="Swap Weapon">SWAP</button>
          <button type="button" class="kd-touch-btn kd-touch-knife" data-touch-knife aria-label="Knife Slash">KNIFE</button>
          <button type="button" class="kd-touch-btn kd-touch-dash" data-touch-dash aria-label="Dash Boost">DASH</button>
          <button type="button" class="kd-touch-btn kd-touch-fire" data-touch-fire aria-label="Fire Weapon">
            <span class="kd-touch-fire-label">FIRE</span>
            <span class="kd-touch-fire-sub">DRAG AIM</span>
          </button>
        </div>
      </div>
      <div class="kd-touch-group kd-touch-sushi">
        <div class="kd-touch-dpad" data-touch-dpad aria-label="Move Along Counter">
          <button type="button" class="kd-touch-btn kd-touch-dir" data-touch-left aria-label="Move Left">◄</button>
          <button type="button" class="kd-touch-btn kd-touch-dir" data-touch-right aria-label="Move Right">►</button>
        </div>
        <div class="kd-touch-actions-sushi">
          <button type="button" class="kd-touch-btn kd-touch-sushi-dash" data-touch-sushi-dash aria-label="Dash Serve">DASH</button>
          <button type="button" class="kd-touch-btn kd-touch-act" data-touch-act aria-label="Interact or Serve">SERVE</button>
        </div>
      </div>
    `;
    this.touchActBtnEl = this.touchEl.querySelector<HTMLButtonElement>("[data-touch-act]");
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
          <button type="button" data-warp="title">Title</button>
          <button type="button" data-warp="boat">Boat</button>
          <button type="button" data-warp="dive">Dive</button>
          <button type="button" data-warp="dive_summary">Summary</button>
          <button type="button" data-warp="sushi_prep">MenuPrep</button>
          <button type="button" data-warp="sushi_service">SushiService</button>
          <button type="button" data-warp="night_summary">NightLedger</button>
        </div>
        <div>Depth Warp</div>
        <div class="kd-debug-grid">
          <button type="button" data-warp-depth="15">Shallows 15m</button>
          <button type="button" data-warp-depth="38">Shark 38m</button>
          <button type="button" data-warp-depth="85">Medium 85m</button>
          <button type="button" data-warp-depth="145">Depths 145m</button>
        </div>
        <div>Boss Warp</div>
        <div class="kd-debug-grid">
          <button type="button" data-warp-boss="boss_giant_squid">Giant Squid</button>
          <button type="button" data-warp-boss="boss_wolf_eel">Wolf Eel</button>
          <button type="button" data-warp-boss="boss_mantis_shrimp">Mantis</button>
        </div>
        <div>Loadout Warp</div>
        <div class="kd-debug-grid">
          <button type="button" data-loadout="starter">Starter</button>
          <button type="button" data-loadout="shallows_plus">Tranq+Drone</button>
          <button type="button" data-loadout="boss_ready">Boss Kit</button>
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
        const warpDepthStr = target.dataset["warpDepth"];
        if (warpDepthStr) {
          this.callbacks.onDebugWarpDepth(Number(warpDepthStr));
          return;
        }
        const warpBoss = target.dataset["warpBoss"] as BossId | undefined;
        if (warpBoss) {
          this.callbacks.onDebugWarpBoss(warpBoss);
          return;
        }
        const loadout = target.dataset["loadout"] as QaLoadoutPreset | undefined;
        if (loadout) {
          this.callbacks.onDebugLoadout(loadout);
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

    this.layerEl.addEventListener("pointerdown", this.handlePointerDown);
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

  isDebugOpen(): boolean {
    return this.debugOpen;
  }

  toggleDebug(): void {
    if (!this.devMode) return;
    this.setDebugOpen(!this.debugOpen);
  }

  setDebugOpen(open: boolean): void {
    if (!this.devMode) return;
    const changed = this.debugOpen !== open;
    this.debugOpen = open;
    this.debugEl.hidden = !open;
    this.lastDebugText = "";
    if (changed) {
      this.callbacks.onDebugOpenChange(open);
    }
  }

  pushToast(text: string, durationMs = 2600): void {
    this.toasts.push({ text, expiresAtMs: performance.now() + durationMs });
    if (this.toasts.length > 4) this.toasts.shift();
    this.lastSignature = "";
  }

  ingestEvents(events: readonly SimEvent[]): void {
    for (const ev of events) {
      if (ev.type === "zone_changed") {
        const z = getDepthZoneById(ev.zone);
        this.zoneBannerUntilMs = performance.now() + 3400;
        this.pushToast(
          `${z.name} (${z.minDepthMeters}–${z.maxDepthMeters}m)${z.headlampAutoOn ? " · Headlamp ON" : ""}`,
          3200,
        );
      } else if (ev.type === "creature_captured") {
        const name = getSpeciesById(ev.speciesId)?.name ?? capitalize(ev.speciesId);
        this.pushToast(`${formatStars(ev.starRank)} ${name} · ${ev.weightKg.toFixed(1)} kg`);
      } else if (ev.type === "diver_damaged") {
        this.damageFlashUntilMs = performance.now() + (ev.cause === "creature" ? 380 : 240);
        this.lastSignature = "";
      } else if (ev.type === "drone_extracted") {
        const name =
          getSpeciesById(ev.speciesId)?.name ??
          getBossTrophyDefinition(ev.speciesId)?.trophyName ??
          getOreSalvageLabel(ev.speciesId) ??
          capitalize(ev.speciesId);
        this.pushToast(`Salvage Drone lifted ${formatStars(ev.starRank)} ${name} safely to boat!`, 3000);
      } else if (ev.type === "pickup_collected") {
        const trophy = getBossTrophyDefinition(ev.itemId);
        const oreLabel = getOreSalvageLabel(ev.itemId);
        if (ev.itemId === "seabed_escape_pod") {
          this.pushToast("★ Seabed Escape Pod unlocked at 248m!", 4400);
        } else if (trophy) {
          this.pushToast(`★ BOSS TROPHY: ${trophy.trophyName} (+${ev.amount}g)`, 4200);
        } else if (ev.kind === "ammo_box") {
          this.pushToast(`Ammo Crate +${ev.amount} darts`);
        } else if (ev.kind === "weapon_crate" && isDiveGadgetId(ev.itemId)) {
          const g = getDiveGadgetById(ev.itemId);
          this.pushToast(
            ev.itemId === TUNING.scooter.itemId
              ? "Sea Scooter equipped! Hold [Shift] to boost"
              : `Gadget: ${g?.name ?? capitalize(ev.itemId)}! Press [G] to deploy`,
            3000,
          );
        } else if (ev.kind === "weapon_crate") {
          this.pushToast(`Salvage Chest! ${getFirearmById(ev.itemId).name} (dive-only) +${ev.amount}g`);
        } else if (ev.kind === "harpoon_tip") {
          this.pushToast(`Harpoon Tip: ${ev.itemId.toUpperCase()} (dive-only)!`, 2600);
        } else if (ev.kind === "o2_tank") {
          this.pushToast(`Spare Tank +${ev.amount} O2`);
        } else if (ev.kind === "material") {
          this.pushToast(`${oreLabel ?? capitalize(ev.itemId)} · +${ev.amount}g`);
        } else if (ev.kind === "gold_cache") {
          this.pushToast(`Sunken Coins +${ev.amount}g`);
        }
      } else if (ev.type === "oxygen_refilled") {
        this.pushToast(`O2 Refilled +${Math.round(ev.amount)}`);
      } else if (ev.type === "upgrade_purchased") {
        const track = GEAR_UPGRADE_TRACKS.find((t) => t.key === ev.key);
        this.pushToast(`${track?.label ?? ev.key} upgraded to Lv.${ev.newLevel}!`);
      } else if (ev.type === "dish_served") {
        const name = getRecipeById(ev.recipeId)?.shortName ?? capitalize(ev.recipeId);
        this.pushToast(`Served ${name} · +${ev.gold}g (+${ev.tipGold}g tip)${ev.liked ? " ♥" : ""}`, 2100);
      } else if (ev.type === "drink_poured") {
        const drinkLabel = DRINK_CATALOG[ev.drink]?.name ?? capitalize(ev.drink);
        const tag =
          ev.grade === "perfect"
            ? `PERFECT ${drinkLabel.toUpperCase()}!`
            : ev.grade === "good"
              ? `Good ${drinkLabel}`
              : ev.drink === "draft_beer"
                ? "Foamed-Over Beer"
                : "Messy Pour";
        this.pushToast(`${tag} · +${ev.gold}g`, 2100);
      } else if (ev.type === "wasabi_alert") {
        this.pushToast(ev.level === "empty" ? "⚠ Wasabi EMPTY — plating halted!" : `Wasabi running low (${ev.charges}%)`, 2500);
      } else if (ev.type === "wasabi_refilled") {
        this.pushToast("Fresh Wasabi ground to 100%!", 1800);
      } else if (ev.type === "table_cleaned") {
        this.pushToast(`Seat ${ev.seatIndex + 1} bussed · +${ev.tipGold}g tip`, 1700);
      } else if (ev.type === "service_last_spurt") {
        this.pushToast("LAST SPURT — Final orders!", 2600);
      } else if (ev.type === "customer_left" && !ev.satisfied) {
        this.pushToast("Guest left impatiently! Combo dropped.", 2200);
      } else if (ev.type === "recipe_updated") {
        const name = getRecipeById(ev.recipeId)?.shortName ?? capitalize(ev.recipeId);
        this.pushToast(
          ev.researched ? `Researched Signature Platter: ${name}!` : `Enhanced ${name} to Lv.${ev.newLevel}!`,
          2500,
        );
      } else if (ev.type === "staff_updated") {
        const staffName = getStaffById(ev.staffId)?.name ?? ev.staffId;
        const verb = ev.action === "hired" ? "joined Tide Lantern!" : ev.action === "trained" ? `trained to Lv.${ev.level}!` : "reassigned.";
        this.pushToast(`Staff: ${staffName} ${verb}`, 2200);
      } else if (ev.type === "reputation_ranked_up") {
        this.pushToast(`Cooksta Rank Up! ${capitalize(ev.from)} → ${capitalize(ev.to)}!`, 3200);
      }
    }
  }

  private triggerSlotSelect(slot: string | undefined): void {
    if (slot === "harpoon" || slot === "knife") {
      this.callbacks.onSelectWeaponSlot(slot, false);
    } else if (slot === "firearm") {
      const gun = this.latestState?.dive?.primaryFirearm;
      const canReload = Boolean(gun && gun.ammoInMag < gun.magCapacity && gun.reserveAmmo > 0);
      this.callbacks.onSelectWeaponSlot("firearm", canReload);
    } else if (slot === "drone") {
      this.callbacks.onTriggerDroneExtract();
    } else if (slot === "gadget") {
      this.callbacks.onTriggerUseGadget?.();
    }
  }

  private readonly handlePointerDown = (e: PointerEvent): void => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const qteBtn = target.closest<HTMLElement>("[data-touch-qte]");
    if (qteBtn) {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onTriggerQteDirection(qteBtn.dataset["touchQte"] === "left" ? -1 : 1);
      return;
    }
    const grateBtn = target.closest<HTMLElement>("[data-touch-grate]");
    if (grateBtn) {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onTriggerGrateStroke?.(grateBtn.dataset["touchGrate"] === "up" ? 1 : -1);
      return;
    }
    const promptBtn = target.closest<HTMLElement>("[data-touch-prompt-act]");
    if (promptBtn) {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onBeginPromptInteract(e.pointerId);
      return;
    }
    const slotBtn = target.closest<HTMLElement>("[data-slot-select]");
    if (slotBtn) {
      e.preventDefault();
      e.stopPropagation();
      this.suppressSlotClickUntilMs = performance.now() + 450;
      this.triggerSlotSelect(slotBtn.dataset["slotSelect"]);
    }
  };

  private readonly handleClick = (e: Event): void => {
    const slotBtn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-slot-select]");
    if (slotBtn) {
      if (performance.now() >= this.suppressSlotClickUntilMs) {
        this.triggerSlotSelect(slotBtn.dataset["slotSelect"]);
      }
      return;
    }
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
      case "pick_rescue_item": {
        const uid = Number(btn.dataset["uid"] ?? "0");
        if (uid > 0) this.callbacks.onCommand({ type: "select_rescue_item", uid });
        break;
      }
      case "drop_bag_item": {
        const uid = Number(btn.dataset["uid"] ?? "0");
        if (uid > 0) this.callbacks.onCommand({ type: "select_rescue_item", uid: -uid });
        break;
      }
      case "enter_sushi":
        this.callbacks.onCommand({ type: "enter_sushi_prep" });
        break;
      case "open_service":
        this.callbacks.onCommand({ type: "open_sushi_service" });
        break;
      case "toggle_mute": {
        const cur = this.latestSettings?.masterVolume ?? 0.8;
        if (cur > 0.005) {
          this.lastNonZeroVolume = cur;
          this.callbacks.onUpdateSettings({ masterVolume: 0 });
        } else {
          this.callbacks.onUpdateSettings({ masterVolume: Math.max(0.2, this.lastNonZeroVolume) });
        }
        break;
      }
      case "menu_add_recipe": {
        const recipeId = btn.dataset["recipe"];
        const sushi = this.latestState?.sushi;
        if (!recipeId || !sushi) break;
        const existing = sushi.menu.find((m) => m.recipeId === recipeId);
        if (existing) {
          this.callbacks.onCommand({
            type: "set_menu_slot",
            slotIndex: existing.slotIndex,
            recipeId,
            servings: existing.stockedServings + 1,
            autoSupply: existing.autoSupply,
          });
        } else {
          const empty = sushi.menu.find((m) => m.recipeId === null);
          if (empty) {
            this.callbacks.onCommand({
              type: "set_menu_slot",
              slotIndex: empty.slotIndex,
              recipeId,
              servings: 1,
              autoSupply: false,
            });
          } else {
            this.pushToast("All 5 menu slots are full — clear one first.", 2000);
          }
        }
        break;
      }
      case "menu_delta": {
        const slotIndex = Number(btn.dataset["slot"] ?? "-1");
        const delta = Number(btn.dataset["delta"] ?? "0");
        const slot = this.latestState?.sushi?.menu[slotIndex];
        if (!slot || !slot.recipeId) break;
        const nextServings = slot.stockedServings + delta;
        this.callbacks.onCommand({
          type: "set_menu_slot",
          slotIndex,
          recipeId: nextServings > 0 ? slot.recipeId : null,
          servings: Math.max(0, nextServings),
          autoSupply: nextServings > 0 ? slot.autoSupply : false,
        });
        break;
      }
      case "menu_max": {
        const slotIndex = Number(btn.dataset["slot"] ?? "-1");
        const slot = this.latestState?.sushi?.menu[slotIndex];
        const recipe = getRecipeById(slot?.recipeId);
        if (!slot || !slot.recipeId || !recipe || !this.latestState) break;
        const extra = getMaxServingsFromPantry(recipe, this.latestState.meta.pantry);
        this.callbacks.onCommand({
          type: "set_menu_slot",
          slotIndex,
          recipeId: slot.recipeId,
          servings: slot.stockedServings + extra,
          autoSupply: slot.autoSupply,
        });
        break;
      }
      case "menu_toggle_auto": {
        const slotIndex = Number(btn.dataset["slot"] ?? "-1");
        const slot = this.latestState?.sushi?.menu[slotIndex];
        if (!slot || !slot.recipeId) break;
        this.callbacks.onCommand({
          type: "set_menu_slot",
          slotIndex,
          recipeId: slot.recipeId,
          servings: slot.stockedServings,
          autoSupply: !slot.autoSupply,
        });
        break;
      }
      case "menu_clear": {
        const slotIndex = Number(btn.dataset["slot"] ?? "-1");
        this.callbacks.onCommand({
          type: "set_menu_slot",
          slotIndex,
          recipeId: null,
          servings: 0,
          autoSupply: false,
        });
        break;
      }
      case "menu_auto_fill": {
        const state = this.latestState;
        if (!state || !state.sushi) break;
        // Build projected pantry including current slots, clear old slots, then queue recommended top dishes
        const combined: Record<string, number> = { ...state.meta.pantry };
        for (const slot of state.sushi.menu) {
          if (slot.recipeId && slot.stockedServings > 0) {
            const rec = getRecipeById(slot.recipeId);
            if (rec) {
              for (const ing of getRecipeServingIngredients(rec)) {
                combined[ing.itemId] = (combined[ing.itemId] ?? 0) + slot.stockedServings * ing.quantity;
              }
            }
            this.callbacks.onCommand({
              type: "set_menu_slot",
              slotIndex: slot.slotIndex,
              recipeId: null,
              servings: 0,
              autoSupply: false,
            });
          }
        }
        const plan = buildRecommendedMenuPlan({ ...state.meta, pantry: combined }, 4);
        for (const entry of plan) {
          this.callbacks.onCommand({
            type: "set_menu_slot",
            slotIndex: entry.slotIndex,
            recipeId: entry.recipeId,
            servings: entry.servings,
            autoSupply: entry.autoSupply,
          });
        }
        break;
      }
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
      case "tab_workshop":
        this.boatTab = "workshop";
        this.lastSignature = "";
        break;
      case "tab_staff":
        this.boatTab = "staff";
        this.lastSignature = "";
        break;
      case "tab_ledger":
        this.boatTab = "ledger";
        this.lastSignature = "";
        break;
      case "sushi_tab": {
        const tab = btn.dataset["tab"];
        if (tab === "menu" || tab === "staff" || tab === "cooksta") {
          this.sushiTab = tab;
          this.lastSignature = "";
        }
        break;
      }
      case "workshop_cmd": {
        const cmd = btn.dataset["cmd"];
        if (cmd) {
          this.callbacks.onCommand({ type: "equip_firearm", weaponId: cmd });
        }
        break;
      }
      case "sell_pantry_fish": {
        const speciesId = btn.dataset["species"];
        const qty = Math.max(1, Math.floor(Number(btn.dataset["qty"] ?? "1")));
        if (speciesId) {
          this.callbacks.onCommand({
            type: "equip_firearm",
            weaponId: WORKSHOP_CMD.sellPantryFish(speciesId, qty),
          });
          const unitPrice = getDockFishFilletSellPrice(speciesId);
          const avail = Math.floor(this.latestState?.meta.pantry[speciesId] ?? 0);
          const sold = Math.min(avail, qty);
          if (sold > 0 && unitPrice > 0) {
            const name = getSpeciesById(speciesId)?.name ?? capitalize(speciesId);
            this.pushToast(`Sold ${sold}× ${name} fillet at dock (+${sold * unitPrice}g)`, 2200);
          }
        }
        break;
      }
      case "enhance_recipe": {
        const recipeId = btn.dataset["recipe"];
        if (recipeId) {
          this.callbacks.onCommand({ type: "enhance_recipe", recipeId });
        }
        break;
      }
      case "research_recipe": {
        const recipeId = btn.dataset["recipe"];
        if (recipeId) {
          this.callbacks.onCommand({ type: "research_recipe", recipeId });
        }
        break;
      }
      case "recruit_staff": {
        const tier = Number(btn.dataset["tier"] ?? "0");
        if (tier === 0 || tier === 1 || tier === 2) {
          this.callbacks.onCommand({ type: "recruit_staff", tier });
        }
        break;
      }
      case "hire_staff": {
        const staffId = btn.dataset["staff"];
        if (staffId) {
          this.callbacks.onCommand({ type: "hire_staff", staffId });
        }
        break;
      }
      case "train_staff": {
        const staffId = btn.dataset["staff"];
        if (staffId) {
          this.callbacks.onCommand({ type: "train_staff", staffId });
        }
        break;
      }
      case "assign_staff": {
        const staffId = btn.dataset["staff"];
        const role = btn.dataset["role"];
        if (staffId && (role === "hall" || role === "kitchen" || role === "unassigned")) {
          this.callbacks.onCommand({ type: "assign_staff", staffId, assignment: role });
        }
        break;
      }
      case "claim_rank_up":
        this.callbacks.onCommand({ type: "claim_rank_up" });
        break;
      case "load_custom_pack":
        this.callbacks.onLoadCustomPack();
        break;
      case "clear_custom_pack":
        this.callbacks.onClearCustomPack();
        break;
      case "toggle_asset_pack": {
        const nextMode: AssetPackMode = (this.latestSettings?.assetPack ?? "builtin") === "custom" ? "builtin" : "custom";
        this.callbacks.onSelectAssetPack(nextMode);
        break;
      }
      case "buy_gear": {
        const key = btn.dataset["key"];
        if (
          key === "o2TankLevel" ||
          key === "cargoBoxLevel" ||
          key === "divingSuitLevel" ||
          key === "harpoonLevel" ||
          key === "knifeLevel" ||
          key === "salvageDroneLevel"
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
        const next: TargetFps = cur === 30 ? 60 : cur === 60 ? 90 : cur === 90 ? 120 : 30;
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
      if (v === 30 || v === 60 || v === 90 || v === 120) this.callbacks.onUpdateSettings({ targetFps: v });
    } else if (setting === "classicTickSnap" && el instanceof HTMLInputElement) {
      this.callbacks.onUpdateSettings({ classicTickSnap: el.checked });
    } else if (setting === "reducedMotion" && el instanceof HTMLInputElement) {
      this.callbacks.onUpdateSettings({ reducedMotion: el.checked });
    } else if (setting === "showFpsOverlay" && el instanceof HTMLInputElement) {
      this.callbacks.onUpdateSettings({ showFpsOverlay: el.checked });
    } else if (setting === "colorblindPalette") {
      this.callbacks.onUpdateSettings({ colorblindPalette: el.value as ColorblindPalette });
    } else if (setting === "masterVolume") {
      const vol = Number(el.value);
      if (vol > 0.005) this.lastNonZeroVolume = vol;
      this.callbacks.onUpdateSettings({ masterVolume: vol });
    } else if (setting === "musicVolume") {
      this.callbacks.onUpdateSettings({ musicVolume: Number(el.value) });
    } else if (setting === "sfxVolume") {
      this.callbacks.onUpdateSettings({ sfxVolume: Number(el.value) });
    }
  };

  private renderPauseModal(title: string, resumeLabel: string, settings: RenderSettings): string {
    const muted = settings.masterVolume <= 0.005;
    return `
      <div class="kd-center kd-modal-backdrop">
        <div class="kd-panel kd-pause-card">
          <h3 style="margin:0 0 12px;color:#fef08a;">${escapeHtml(title)}</h3>
          <div class="kd-stack" style="font-size:13px;margin-bottom:14px;">
            <label class="kd-row">
              <span>Target FPS</span>
              <select data-setting="targetFps">
                <option value="30" ${settings.targetFps === 30 ? "selected" : ""}>30 FPS</option>
                <option value="60" ${settings.targetFps === 60 ? "selected" : ""}>60 FPS</option>
                <option value="90" ${settings.targetFps === 90 ? "selected" : ""}>90 FPS</option>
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
              <span>Master Volume (${muted ? "MUTED" : `${Math.round(settings.masterVolume * 100)}%`})</span>
              <input type="range" min="0" max="1" step="0.05" value="${settings.masterVolume}" data-setting="masterVolume" />
            </label>
            <label class="kd-row">
              <span>Ambience / Music (${Math.round(settings.musicVolume * 100)}%)</span>
              <input type="range" min="0" max="1" step="0.05" value="${settings.musicVolume}" data-setting="musicVolume" />
            </label>
            <label class="kd-row">
              <span>SFX Volume (${Math.round(settings.sfxVolume * 100)}%)</span>
              <input type="range" min="0" max="1" step="0.05" value="${settings.sfxVolume}" data-setting="sfxVolume" />
            </label>
          </div>
          <div class="kd-stack">
            <button type="button" class="kd-btn kd-btn-sm" data-action="toggle_mute">${muted ? "Unmute Audio" : "Mute All Audio"}</button>
            <button type="button" class="kd-btn kd-btn-primary" data-action="resume">${escapeHtml(resumeLabel)}</button>
            <button type="button" class="kd-btn" data-action="go_title">Exit to Title</button>
          </div>
        </div>
      </div>
    `;
  }

  private renderStaffPanelHtml(state: SimState): string {
    const hallCount = state.meta.staff.filter((s) => s.assignment === "hall").length;
    const kitchenCount = state.meta.staff.filter((s) => s.assignment === "kitchen").length;
    const activeWages = computeTotalActiveStaffWages(state.meta.staff);
    const cookMult = computeKitchenCookSpeedMultiplier(state.meta.staff);
    const hiredIds = new Set(state.meta.staff.map((s) => s.staffId));
    const hiredRows =
      state.meta.staff.length > 0
        ? state.meta.staff
            .map((entry) => {
              const def = getStaffById(entry.staffId);
              if (!def) return "";
              const trainCost = getStaffTrainCostGold(def, entry.level);
              const canTrain = trainCost !== null && state.meta.gold >= trainCost;
              const wage = getStaffDailyWage(def, entry.level);
              const hallStats = getHallStaffStats(def, entry.level);
              const cookPct = Math.round(getStaffCookSpeedBonus(def, entry.level) * 100);
              const autoWasabiTag = entry.level >= TUNING.sushi.hallStaffWasabiMinLevel ? " · Auto-Wasabi" : "";
              return `
                <div class="kd-menu-slot">
                  <div class="kd-menu-info">
                    <div class="kd-menu-title"><strong>${escapeHtml(def.name)}</strong> · ${escapeHtml(def.title)} <span style="color:#fbbf24;">Lv.${entry.level}</span></div>
                    <div class="kd-menu-meta">Cook +${cookPct}% · Speed ${hallStats.moveSpeed.toFixed(1)}${hallStats.poursPerfectTea ? " · Perfect Drinks" : ""}${autoWasabiTag} · Wage ${wage}g</div>
                  </div>
                  <div class="kd-menu-controls">
                    <button type="button" class="kd-btn kd-btn-sm ${entry.assignment === "kitchen" ? "kd-auto-on" : ""}" data-action="assign_staff" data-staff="${def.id}" data-role="kitchen">Kitchen</button>
                    <button type="button" class="kd-btn kd-btn-sm ${entry.assignment === "hall" ? "kd-auto-on" : ""}" data-action="assign_staff" data-staff="${def.id}" data-role="hall">Hall</button>
                    <button type="button" class="kd-btn kd-btn-sm ${entry.assignment === "unassigned" ? "kd-tab-active" : ""}" data-action="assign_staff" data-staff="${def.id}" data-role="unassigned">Off</button>
                    <button type="button" class="kd-btn kd-btn-sm kd-btn-warm" data-action="train_staff" data-staff="${def.id}" ${!canTrain ? "disabled" : ""}>${trainCost !== null ? `Train ${trainCost}g` : "Max"}</button>
                  </div>
                </div>
              `;
            })
            .join("")
        : `<div class="kd-menu-slot empty"><span style="color:#a8a29e;font-size:12px;">No staff hired yet — review applicants or run a Recruitment Ad →</span></div>`;

    // Strictly gate applicants to rolled recruitCandidates (no 0g catalog bypass)
    const candidateIds = state.meta.recruitCandidates.filter((id) => !hiredIds.has(id));
    const recruitCards = candidateIds
      .map((id) => {
        const def = getStaffById(id);
        if (!def) return "";
        const canHire = state.meta.gold >= def.hireCostGold;
        const tierLabel = def.tier === 2 ? "Elite T2" : def.tier === 1 ? "Pro T1" : "Starter T0";
        return `
          <div class="kd-pantry-card" data-recruit-card="${def.id}">
            <div class="kd-row">
              <strong style="font-size:12px;">${escapeHtml(def.name)} (${capitalize(def.preferredRole)})</strong>
              <span style="color:#fde047;font-size:11px;font-weight:800;">${tierLabel} · ${def.baseWageGold}g/n</span>
            </div>
            <div style="font-size:11px;color:#d6d3d1;margin-top:3px;">${escapeHtml(def.summary)}</div>
            <button type="button" class="kd-btn kd-btn-sm ${canHire ? "kd-btn-accent" : ""}" style="width:100%;margin-top:6px;" data-action="hire_staff" data-staff="${def.id}" ${!canHire ? "disabled" : ""}>Hire · ${def.hireCostGold}g</button>
          </div>
        `;
      })
      .join("");

    const candidateSet = new Set(candidateIds);
    const adBtns = RECRUIT_AD_TIERS.map((ad) => {
      const hasUnseen = SUSHI_STAFF_CATALOG.some(
        (s) => !hiredIds.has(s.id) && !candidateSet.has(s.id) && s.tier <= ad.maxStaffTier,
      );
      const disabled = state.meta.gold < ad.costGold || !hasUnseen;
      const title = hasUnseen
        ? `Scouts up to Tier ${ad.maxStaffTier} applicants`
        : `All Tier 0–${ad.maxStaffTier} applicants already scouted or hired`;
      return `<button type="button" class="kd-btn kd-btn-sm" data-action="recruit_staff" data-tier="${ad.tier}" ${disabled ? "disabled" : ""} title="${title}">${escapeHtml(ad.label)} (${ad.costGold}g)</button>`;
    }).join("");

    return `
      <div class="kd-prep-columns">
        <div>
          <div class="kd-prep-heading">Roster · Kitchen ${kitchenCount}/${MAX_KITCHEN_STAFF} (×${cookMult.toFixed(2)}) · Hall ${hallCount}/${MAX_HALL_STAFF} · Wages ${activeWages}g</div>
          <div class="kd-menu-list">${hiredRows}</div>
          <div style="font-size:11px;color:#a8a29e;margin-top:6px;">Hall staff Lv.${TUNING.sushi.hallStaffWasabiMinLevel}+ automatically grate wasabi below 30% &amp; prioritize dirty seats when crowded.</div>
        </div>
        <div>
          <div class="kd-row" style="margin-bottom:6px;flex-wrap:wrap;gap:6px;">
            <div class="kd-prep-heading" style="margin-bottom:0;">Applicants (${candidateIds.length})</div>
            <div class="kd-chip-group" style="gap:4px;">${adBtns}</div>
          </div>
          <div class="kd-pantry-grid">${recruitCards || `<div class="kd-notice" style="grid-column:1/-1;margin:0;">No unhired applicants in pool — run a Recruitment Ad above to scout Tier 1–2 elites!</div>`}</div>
        </div>
      </div>
    `;
  }

  render(
    state: SimState,
    settings: RenderSettings,
    packReport: PackLoadReport,
    measuredFps: number,
    touchActive = false,
  ): void {
    if (this.latestState && this.latestState.phase !== state.phase) {
      this.toasts.length = 0;
      this.zoneBannerUntilMs = 0;
      this.damageFlashUntilMs = 0;
      this.lastSignature = "";
    }
    this.latestState = state;
    this.latestSettings = settings;
    if (settings.masterVolume > 0.005) this.lastNonZeroVolume = settings.masterVolume;
    const muted = settings.masterVolume <= 0.005;
    const muteBtnHtml = `<button type="button" class="kd-btn kd-btn-sm" data-action="toggle_mute" title="Toggle Audio">${muted ? "Audio: OFF" : "Audio: ON"}</button>`;

    const now = performance.now();
    let activeToastCount = 0;
    while (this.toasts.length > 0 && (this.toasts[0]?.expiresAtMs ?? 0) <= now) {
      this.toasts.shift();
    }
    activeToastCount = this.toasts.length;

    if (this.devMode && this.debugOpen) {
      const dive = state.dive;
      const sushi = state.sushi;
      const statsText = [
        `tick: ${state.tick} | phase: ${state.phase}`,
        `day: ${state.day} (${state.timeOfDay}) | ${state.weather}`,
        `gold: ${state.meta.gold} | rng: 0x${(state.rngState >>> 0).toString(16)}`,
        `hash: ${state.stateHash}`,
        dive
          ? `pos: (${dive.diver.x.toFixed(1)}, ${dive.depthMeters.toFixed(1)}m) | o2: ${dive.diver.oxygen.toFixed(1)}/${dive.diver.maxOxygen}${this.godO2Enabled ? " [GOD]" : ""}`
          : sushi
            ? `srvX: ${sushi.server.x.toFixed(1)} | stam: ${Math.round(sushi.server.stamina)} | wasabi: ${sushi.wasabiCharges}% | tray: ${sushi.server.tray.length}`
            : "scene: intermission",
      ].join("\n");
      if (statsText !== this.lastDebugText) {
        this.lastDebugText = statsText;
        const slot = this.debugEl.querySelector<HTMLElement>("[data-dbg-stats]");
        if (slot) slot.textContent = statsText;
      }
    }

    const d = state.dive;
    const su = state.sushi;

    // Hot zero-thrash path 1: Active Dive HUD (mounts DOM skeleton once per structural change;
    // patches O2 dial, depth, weight, boss HP, QTE needle/gauge, slots, prompts, toasts & FPS in place)
    if (state.phase === "dive" && d) {
      const rescueOpen = d.exitReason === "oxygen_depleted";
      const rescueSig = rescueOpen
        ? d.bag
            .filter((item) => !item.droneExtracted && !(item.kind === "material" && item.itemId === "gold_coins"))
            .map((item) => `${item.uid}:${item.keptOnRescue ? 1 : 0}`)
            .join(",")
        : "";
      const pauseSig =
        state.paused && !rescueOpen
          ? [
              1,
              settings.targetFps,
              settings.classicTickSnap ? 1 : 0,
              settings.reducedMotion ? 1 : 0,
              settings.colorblindPalette,
              Math.round(settings.masterVolume * 20),
              Math.round(settings.musicVolume * 20),
              Math.round(settings.sfxVolume * 20),
            ].join(":")
          : "0";
      const diveStructSig = `dive|${touchActive ? 1 : 0}|${pauseSig}|${rescueOpen ? `1:${rescueSig}` : "0"}`;
      if (this.mountedLayout !== "dive" || diveStructSig !== this.mountedStructSig) {
        this.mountDiveHud(state, d, settings, touchActive);
        this.mountedLayout = "dive";
        this.mountedStructSig = diveStructSig;
        this.sushiRefs = null;
        this.lastSignature = "";
      }
      this.patchDiveHud(state, d, settings, measuredFps, touchActive, now);
      return;
    }

    // Hot zero-thrash path 2: Active Night Sushi Service HUD (mounts DOM skeleton once per structural change;
    // patches clock, wasabi, stamina, register, pour/wasabi QTE bars, prompts, toasts & FPS in place)
    if (state.phase === "sushi_service" && su) {
      const pauseSig = state.paused
        ? [
            1,
            settings.targetFps,
            settings.classicTickSnap ? 1 : 0,
            settings.reducedMotion ? 1 : 0,
            settings.colorblindPalette,
            Math.round(settings.masterVolume * 20),
            Math.round(settings.musicVolume * 20),
            Math.round(settings.sfxVolume * 20),
          ].join(":")
        : "0";
      const sushiStructSig = `sushi_service|${touchActive ? 1 : 0}|${pauseSig}`;
      if (this.mountedLayout !== "sushi_service" || sushiStructSig !== this.mountedStructSig) {
        this.mountSushiHud(state, su, settings, touchActive, muted);
        this.mountedLayout = "sushi_service";
        this.mountedStructSig = sushiStructSig;
        this.diveRefs = null;
        this.lastSignature = "";
      }
      this.patchSushiHud(state, su, settings, measuredFps, touchActive, muted);
      return;
    }

    const sig = [
      state.phase,
      state.day,
      state.timeOfDay,
      state.weather,
      state.meta.gold,
      Object.entries(state.meta.pantry)
        .map(([k, v]) => `${k}:${v}`)
        .join(","),
      Object.entries(state.meta.discoveredSpecies)
        .map(([k, v]) => `${k}:${v.caughtCount}:${v.bestStar}`)
        .join(","),
      `${state.meta.gear.o2TankLevel}:${state.meta.gear.divingSuitLevel}:${state.meta.gear.cargoBoxLevel}:${state.meta.gear.harpoonLevel}:${state.meta.gear.knifeLevel}:${state.meta.gear.salvageDroneLevel}`,
      `${state.meta.gear.equippedFirearmId ?? ""}:${state.meta.gear.ownedFirearmIds.join(",")}:${Object.entries(state.meta.gear.weaponBlueprints).map(([k, v]) => `${k}=${v}`).join(",")}`,
      state.meta.recipes.map((r) => `${r.recipeId}:${r.level}`).join(","),
      state.meta.staff.map((s) => `${s.staffId}:${s.level}:${s.assignment}`).join(","),
      state.meta.recruitCandidates.join(","),
      `${state.meta.reputation.rank}:${state.meta.reputation.likes}:${state.meta.reputation.highestDishTaste}:${state.meta.reputation.researchedRecipeCount}`,
      state.meta.lastDiveSummary
        ? `${state.meta.lastDiveSummary.day}:${state.meta.lastDiveSummary.exitReason}:${state.meta.lastDiveSummary.goldFound}:${state.meta.lastDiveSummary.securedItems.length}`
        : "",
      state.meta.lastNightSummary
        ? `${state.meta.lastNightSummary.day}:${state.meta.lastNightSummary.netProfitGold}:${state.meta.lastNightSummary.dishesServed}`
        : "",
      su
        ? `${su.totalTicks}:${su.menu.map((m) => `${m.recipeId ?? ""}:${m.stockedServings}:${m.autoSupply ? 1 : 0}`).join(";")}`
        : "",
      this.boatTab,
      this.sushiTab,
      this.hasExistingSave ? 1 : 0,
      this.recoveryNotice ?? "",
      packReport.mode,
      packReport.overriddenKeys,
      packReport.audioKeys,
      packReport.hasCachedPack ? 1 : 0,
      packReport.statusMessage,
      settings.targetFps,
      muted ? 1 : 0,
      activeToastCount,
      settings.showFpsOverlay ? measuredFps : 0,
      touchActive ? 1 : 0,
    ].join("|");

    if (sig === this.lastSignature && this.mountedLayout === "none") return;
    this.lastSignature = sig;
    this.mountedLayout = "none";
    this.mountedStructSig = "";
    this.diveRefs = null;
    this.sushiRefs = null;

    const fpsHtml = settings.showFpsOverlay ? `<div class="kd-fps">${measuredFps} FPS · 50 Hz sim</div>` : "";
    const toastHtml =
      this.toasts.length > 0
        ? `<div class="kd-toast-stack">${this.toasts.map((t) => `<div class="kd-toast">${escapeHtml(t.text)}</div>`).join("")}</div>`
        : "";

    if (state.phase === "title") {
      this.layerEl.innerHTML = `
        <div class="kd-center" style="height:100%;">
          <div class="kd-panel kd-title-card">
            <div class="kd-kicker">Blue Hole Expedition · 0m–260m</div>
            <h1 class="kd-logo">KRUNKED<br/>THE DIVER</h1>
            <p class="kd-sub">Descend from the sunlit Shallows through twilight limestone shafts into pitch-dark Depths caverns and hunt three apex bosses.</p>
            ${this.recoveryNotice ? `<div class="kd-notice">${escapeHtml(this.recoveryNotice)}</div>` : ""}
            <div class="kd-stack">
              ${this.hasExistingSave ? `<button type="button" class="kd-btn kd-btn-primary" data-action="continue_game">Continue Expedition (Day ${state.day} · ${state.meta.gold}g)</button>` : ""}
              <button type="button" class="kd-btn ${this.hasExistingSave ? "" : "kd-btn-primary"}" data-action="new_game">${this.hasExistingSave ? "Start New Expedition" : "Dive In — New Expedition"}</button>
            </div>
            <div class="kd-pack-bar">
              <div class="kd-row">
                <strong>Asset Pack</strong>
                <div class="kd-row" style="gap:6px;">
                  <button type="button" class="kd-btn kd-btn-sm kd-btn-accent" data-action="load_custom_pack">LOAD CUSTOM PACK</button>
                  <button type="button" class="kd-btn kd-btn-sm ${packReport.mode === "custom" ? "kd-tab-active" : ""}" data-action="toggle_asset_pack">
                    ${packReport.mode === "custom" ? "USE BUILT-IN ART" : "USE CUSTOM PACK"}
                  </button>
                  ${packReport.hasCachedPack ? `<button type="button" class="kd-btn kd-btn-sm" data-action="clear_custom_pack" title="Clear browser-cached custom pack">Clear</button>` : ""}
                  <button type="button" class="kd-btn kd-btn-sm" data-action="cycle_fps" data-fps="${settings.targetFps}">${settings.targetFps} FPS</button>
                </div>
              </div>
              <div class="kd-pack-note">${escapeHtml(packReport.statusMessage)}</div>
            </div>
            <div class="kd-keys-strip">
              ${
                touchActive
                  ? "Left Stick: Swim · Drag Screen or Fire: Aim &amp; Harpoon · Dash: Boost · Knife: Slash · Tap Top Slots: Switch Gear &amp; Drone"
                  : "WASD: Swim · Shift: Dash/Dodge · Mouse: Aim · LMB: Fire/Reel · RMB: Aim/Cancel QTE · K/V: Knife · 1/2/3/Q: Gear · G: Gadget · F: Drone · R: Reload"
              }
            </div>
          </div>
        </div>
        ${fpsHtml}
      `;
      return;
    }

    if (state.phase === "boat") {
      const totalFillets = countPantryFillets(state.meta.pantry);
      const storedTrophies = getStoredBossTrophies(state.meta.pantry);
      const storedMaterials = getStoredMaterials(state.meta.pantry);
      const totalTrophies = Object.values(storedTrophies).reduce((a, b) => a + b, 0);
      const totalMaterials = Object.values(storedMaterials).reduce((a, b) => a + b, 0);
      const isEvening = state.timeOfDay === "evening";
      const featuredTracks = GEAR_UPGRADE_TRACKS.filter((t) => t.featuredInIntermission);
      const bodyHtml =
        this.boatTab === "upgrades"
          ? `<div class="kd-boat-body-scroll"><div class="kd-upgrade-grid">${featuredTracks
              .map((track) => {
                const lv = state.meta.gear[track.key];
                const cur = getGearTier(track.key, lv);
                const next = getNextGearTier(track.key, lv);
                const hasOres = next !== null && hasRequiredMaterials(state.meta.pantry, next.requiredMaterials);
                const canAfford = next !== null && state.meta.gold >= next.costGold && hasOres;
                const oreHtml = next ? renderMaterialCostHtml(next.requiredMaterials, state.meta.pantry) : "";
                return `
                  <div class="kd-upgrade-card">
                    <div>
                      <div class="kd-row">
                        <span class="kd-upgrade-title">${escapeHtml(track.label)}</span>
                        <span class="kd-upgrade-lv">Lv.${lv}</span>
                      </div>
                      <div class="kd-upgrade-stat">${escapeHtml(cur.summary)}</div>
                      <div class="kd-upgrade-next">${next ? `Next: ${escapeHtml(next.summary)}` : "MAX TIER"}</div>
                      ${oreHtml}
                    </div>
                    <button type="button" class="kd-btn kd-btn-sm ${canAfford ? "kd-btn-accent" : ""}" data-action="buy_gear" data-key="${track.key}" ${!canAfford ? "disabled" : ""}>
                      ${next ? (!hasOres && state.meta.gold >= next.costGold ? `Need Ore · ${next.costGold}g` : `Upgrade · ${next.costGold}g`) : "Maxed"}
                    </button>
                  </div>
                `;
              })
              .join("")}</div></div>`
          : this.boatTab === "workshop"
            ? (() => {
                const equippedGun = state.meta.gear.equippedFirearmId ?? "reef_dart_rifle";
                const equippedTip = getEquippedHarpoonTip(state.meta.gear);
                const weaponCards = ALL_WEAPONS.map((w) => {
                  const tier = getOwnedWeaponTier(state.meta.gear, w.id);
                  const owned = tier > 0;
                  const bp = getBlueprintCount(state.meta.gear, w.id);
                  const curSpec = getWeaponTierSpec(w.id, Math.max(1, tier));
                  const nextSpec = getNextWeaponTierSpec(state.meta.gear, w.id);
                  const isEquipped = owned && equippedGun === w.id;
                  const canBuyBp = w.blueprintCostGold > 0 && state.meta.gold >= w.blueprintCostGold && (owned ? nextSpec !== null && bp < nextSpec.upgradeBlueprints : bp < w.blueprintsRequired);
                  const canCraft = !owned && w.craftable && bp >= w.blueprintsRequired && state.meta.gold >= w.craftCostGold;
                  const hasUpgradeOres = nextSpec !== null && hasRequiredMaterials(state.meta.pantry, nextSpec.requiredMaterials);
                  const canUpgrade =
                    owned &&
                    nextSpec !== null &&
                    state.meta.gold >= nextSpec.upgradeCostGold &&
                    bp >= nextSpec.upgradeBlueprints &&
                    hasUpgradeOres;
                  const oreHtml = owned && nextSpec ? renderMaterialCostHtml(nextSpec.requiredMaterials, state.meta.pantry) : "";
                  return `
                    <div class="kd-upgrade-card">
                      <div>
                        <div class="kd-row">
                          <span class="kd-upgrade-title">${escapeHtml(owned ? curSpec.label : w.name)}</span>
                          <span class="kd-upgrade-lv">${owned ? `Lv.${tier}/3` : w.blueprintsRequired > 0 ? `${bp}/${w.blueprintsRequired} BP` : "Shop"}</span>
                        </div>
                        <div class="kd-workshop-tag">${escapeHtml(w.roleTag)}</div>
                        <div class="kd-upgrade-stat">${escapeHtml(curSpec.summary)}</div>
                        <div class="kd-upgrade-next">${owned ? (nextSpec ? `Next: ${escapeHtml(nextSpec.label)} (${nextSpec.upgradeCostGold}g${nextSpec.upgradeBlueprints > 0 ? ` · ${nextSpec.upgradeBlueprints} BP` : ""})` : "MAX TIER") : escapeHtml(w.description)}</div>
                        ${oreHtml}
                      </div>
                      <div class="kd-row" style="gap:6px;margin-top:4px;">
                        ${
                          !owned
                            ? `${w.blueprintsRequired > 0 ? `<button type="button" class="kd-btn kd-btn-sm" data-action="workshop_cmd" data-cmd="${WORKSHOP_CMD.buyBlueprint(w.id)}" ${!canBuyBp ? "disabled" : ""}>+1 BP · ${w.blueprintCostGold}g</button>` : ""}
                               <button type="button" class="kd-btn kd-btn-sm ${canCraft ? "kd-btn-accent" : ""}" data-action="workshop_cmd" data-cmd="${WORKSHOP_CMD.craftWeapon(w.id)}" ${!canCraft ? "disabled" : ""}>${w.blueprintsRequired > 0 ? "Craft" : "Buy"} · ${w.craftCostGold}g</button>`
                            : `<button type="button" class="kd-btn kd-btn-sm ${isEquipped ? "kd-tab-active" : ""}" data-action="workshop_cmd" data-cmd="${w.id}" ${isEquipped ? "disabled" : ""}>${isEquipped ? "Equipped" : "Equip"}</button>
                               ${nextSpec && bp < nextSpec.upgradeBlueprints ? `<button type="button" class="kd-btn kd-btn-sm" data-action="workshop_cmd" data-cmd="${WORKSHOP_CMD.buyBlueprint(w.id)}" ${!canBuyBp ? "disabled" : ""}>+BP ${w.blueprintCostGold}g</button>` : ""}
                               ${nextSpec ? `<button type="button" class="kd-btn kd-btn-sm ${canUpgrade ? "kd-btn-accent" : ""}" data-action="workshop_cmd" data-cmd="${WORKSHOP_CMD.upgradeWeapon(w.id)}" ${!canUpgrade ? "disabled" : ""}>${!hasUpgradeOres && state.meta.gold >= nextSpec.upgradeCostGold && bp >= nextSpec.upgradeBlueprints ? "Need Ore" : `Up · ${nextSpec.upgradeCostGold}g`}</button>` : ""}`
                        }
                      </div>
                    </div>
                  `;
                }).join("");

                const tipCards = HARPOON_TIP_DEFS.map((t) => {
                  const lv = getHarpoonTipLevel(state.meta.gear, t.tip);
                  const unlocked = lv > 0;
                  const curSpec = getHarpoonTipTierSpec(t.tip, Math.max(1, lv));
                  const nextSpec = getNextHarpoonTipTierSpec(state.meta.gear, t.tip);
                  const isEquipped = unlocked && equippedTip === t.tip;
                  const hasTipOres = nextSpec !== null && hasRequiredMaterials(state.meta.pantry, nextSpec.requiredMaterials);
                  const canForge = nextSpec !== null && state.meta.gold >= nextSpec.costGold && hasTipOres;
                  const tipOreHtml = nextSpec ? renderMaterialCostHtml(nextSpec.requiredMaterials, state.meta.pantry) : "";
                  return `
                    <div class="kd-upgrade-card">
                      <div>
                        <div class="kd-row">
                          <span class="kd-upgrade-title"><span class="kd-menu-dot" style="background:${t.accentHex};"></span>${escapeHtml(t.shortLabel)} Tip</span>
                          <span class="kd-upgrade-lv">${unlocked ? `Lv.${lv}/${t.tiers.length}` : "Locked"}</span>
                        </div>
                        <div class="kd-upgrade-stat">${escapeHtml(curSpec.summary)}</div>
                        ${tipOreHtml}
                      </div>
                      <div class="kd-row" style="gap:6px;">
                        ${unlocked ? `<button type="button" class="kd-btn kd-btn-sm ${isEquipped ? "kd-tab-active" : ""}" data-action="workshop_cmd" data-cmd="${WORKSHOP_CMD.equipTip(t.tip)}" ${isEquipped ? "disabled" : ""}>${isEquipped ? "Equipped" : "Equip"}</button>` : ""}
                        ${t.tip !== "steel" && nextSpec ? `<button type="button" class="kd-btn kd-btn-sm ${canForge ? "kd-btn-accent" : ""}" data-action="workshop_cmd" data-cmd="${WORKSHOP_CMD.craftTip(t.tip)}" ${!canForge ? "disabled" : ""}>${!hasTipOres && state.meta.gold >= nextSpec.costGold ? "Need Ore" : `${unlocked ? "Upgrade" : "Forge"} · ${nextSpec.costGold}g`}</button>` : ""}
                      </div>
                    </div>
                  `;
                }).join("");

                const equippedCharms = getEquippedCharmIds(state.meta.gear);
                const charmCards = DIVER_CHARMS.map((charm) => {
                  const forged = isCharmForged(state.meta.gear, charm.id);
                  const equipped = isCharmEquipped(state.meta.gear, charm.id);
                  const canForge = canForgeCharm(state.meta.gold, state.meta.pantry, state.meta.gear, charm.id);
                  const slotsFull = !equipped && equippedCharms.length >= MAX_EQUIPPED_CHARMS;
                  const matHtml = !forged ? renderMaterialCostHtml(charm.requiredMaterials, state.meta.pantry, "Req") : "";
                  return `
                    <div class="kd-upgrade-card">
                      <div>
                        <div class="kd-row">
                          <span class="kd-upgrade-title"><span class="kd-menu-dot" style="background:${charm.accentHex};"></span>${escapeHtml(charm.name)}</span>
                          <span class="kd-upgrade-lv">${equipped ? "Equipped" : forged ? "Forged" : "Locked"}</span>
                        </div>
                        <div class="kd-upgrade-stat">${escapeHtml(charm.summary)}</div>
                        ${matHtml}
                      </div>
                      <div class="kd-row" style="gap:6px;margin-top:4px;">
                        ${
                          forged
                            ? `<button type="button" class="kd-btn kd-btn-sm ${equipped ? "kd-tab-active" : "kd-btn-accent"}" data-action="workshop_cmd" data-cmd="${WORKSHOP_CMD.toggleCharm(charm.id)}" ${slotsFull ? "disabled" : ""}>${equipped ? "Unequip" : slotsFull ? `${MAX_EQUIPPED_CHARMS}/${MAX_EQUIPPED_CHARMS} Full` : "Equip"}</button>`
                            : `<button type="button" class="kd-btn kd-btn-sm ${canForge ? "kd-btn-accent" : ""}" data-action="workshop_cmd" data-cmd="${WORKSHOP_CMD.forgeCharm(charm.id)}" ${!canForge ? "disabled" : ""}>Forge · ${charm.costGold}g</button>`
                        }
                      </div>
                    </div>
                  `;
                }).join("");

                return `
                  <div class="kd-workshop-scroll">
                    <div class="kd-upgrade-grid">${weaponCards}</div>
                    <div class="kd-prep-heading" style="color:#7dd3fc;margin:10px 0 6px;">Elemental Harpoon Tips</div>
                    <div class="kd-upgrade-grid">${tipCards}</div>
                    <div class="kd-prep-heading" style="color:#e9d5ff;margin:10px 0 6px;">Boss Trophy Diver Charms (${equippedCharms.length}/${MAX_EQUIPPED_CHARMS} Equipped)</div>
                    <div class="kd-upgrade-grid">${charmCards}</div>
                  </div>
                `;
              })()
            : this.boatTab === "staff"
              ? `<div class="kd-boat-body-scroll">${this.renderStaffPanelHtml(state)}</div>`
              : `<div class="kd-ledger-list"><div class="kd-notice" style="grid-column:1/-1;margin:0 0 6px;font-size:11px;">Night Sushi Bar pays 2×+ (plus tips &amp; dish levels). Sell surplus pantry fillets at the dock below for 50% cash anytime.</div>${ALL_SPECIES.map((sp) => {
              const rec = state.meta.discoveredSpecies[sp.id];
              const fillets = state.meta.pantry[sp.id] ?? 0;
              const dockSellUnit = fillets > 0 ? getDockFishFilletSellPrice(sp.id) : 0;
              const bossDef = sp.isBoss ? getBossDefinition(sp.id) : undefined;
              const trophyCount = bossDef ? (state.meta.pantry[bossDef.trophyItemId] ?? 0) : 0;
              const discovered = Boolean(rec || trophyCount > 0 || fillets > 0);
              const zoneLabel = sp.zoneId ? getDepthZoneById(sp.zoneId).shortName : "Blue Hole";
              const bossCooldown = bossDef ? getBossCooldownDaysRemaining(state.meta.gear, bossDef.id, state.day) : 0;
              const detailText = discovered
                ? bossDef
                  ? `Trophies ${trophyCount} (${bossDef.trophyName}) · Cuts ${fillets} · ${bossCooldown > 0 ? `Bounty in ${bossCooldown}d` : "Bounty Active"}`
                  : `Caught ${rec ? rec.caughtCount : 0} · Best ${rec ? rec.heaviestKg.toFixed(1) : "0.0"} kg · Pantry ${fillets}`
                : `${sp.minDepthMeters}–${sp.maxDepthMeters}m ${zoneLabel}${sp.isRare ? " · Rare 3★" : ""}`;
              const sellControlsHtml =
                fillets > 0 && dockSellUnit > 0
                  ? `<div class="kd-row" style="gap:6px;margin-top:5px;">
                       <button type="button" class="kd-btn kd-btn-sm" data-action="sell_pantry_fish" data-species="${sp.id}" data-qty="1">Dock Sell 1 (+${dockSellUnit}g)</button>
                       ${fillets >= 2 ? `<button type="button" class="kd-btn kd-btn-sm" data-action="sell_pantry_fish" data-species="${sp.id}" data-qty="${fillets}">Sell All ${fillets} (+${dockSellUnit * fillets}g)</button>` : ""}
                     </div>`
                  : "";
              return `
                <div class="kd-ledger-item">
                  <div class="kd-row">
                    <strong>${escapeHtml(discovered ? sp.name : sp.isBoss ? "??? [BOSS]" : "???")}</strong>
                    <span class="kd-stars">${rec ? formatStars(rec.bestStar) : trophyCount > 0 ? formatStars(3) : "☆☆☆"}</span>
                  </div>
                  <div style="color:#94a3b8;font-size:11px;margin-top:3px;">
                    ${escapeHtml(detailText)}
                  </div>
                  ${sellControlsHtml}
                </div>
              `;
            }).join("")}${Object.entries(storedMaterials)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(
                ([itemId, qty]) => `
                  <div class="kd-ledger-item">
                    <div class="kd-row">
                      <strong>${escapeHtml(getOreSalvageLabel(itemId) ?? capitalize(itemId))}</strong>
                      <span style="color:#67e8f9;font-weight:700;">×${qty}</span>
                    </div>
                    <div style="color:#94a3b8;font-size:11px;margin-top:3px;">Stored Ore / Crafting Material</div>
                  </div>
                `,
              )
              .join("")}</div>`;

      this.layerEl.innerHTML = `
        <div class="kd-boat-shell">
          <div class="kd-topbar">
            <div class="kd-chip-group">
              <div class="kd-chip">Day ${state.day} · ${capitalize(state.timeOfDay)}</div>
              <div class="kd-chip">${escapeHtml(formatWeatherEffectBadge(state.weather))}</div>
              <div class="kd-chip kd-chip-gold">${state.meta.gold}g Gold</div>
              <div class="kd-chip">Pantry: ${totalFillets} fillets</div>
              ${totalTrophies > 0 ? `<div class="kd-chip">Trophies: ${totalTrophies}</div>` : ""}
              ${totalMaterials > 0 ? `<div class="kd-chip">Materials: ${totalMaterials}</div>` : ""}
            </div>
            <div class="kd-chip-group">
              ${muteBtnHtml}
              ${!isEvening ? `<button type="button" class="kd-btn kd-btn-sm" data-action="enter_sushi">Night Sushi Bar →</button>` : ""}
              <button type="button" class="kd-btn kd-btn-sm" data-action="go_title">Title</button>
            </div>
          </div>

          <div class="kd-panel kd-boat-dock">
            <div class="kd-row kd-dock-head">
              <div class="kd-tabs" style="margin-bottom:0;">
                <button type="button" class="kd-btn kd-btn-sm ${this.boatTab === "upgrades" ? "kd-tab-active" : ""}" data-action="tab_upgrades">iDiver Upgrades</button>
                <button type="button" class="kd-btn kd-btn-sm ${this.boatTab === "workshop" ? "kd-tab-active" : ""}" data-action="tab_workshop">Workshop (${state.meta.gear.ownedFirearmIds.length})</button>
                <button type="button" class="kd-btn kd-btn-sm ${this.boatTab === "staff" ? "kd-tab-active" : ""}" data-action="tab_staff">Staff &amp; Recruit (${state.meta.staff.length})</button>
                <button type="button" class="kd-btn kd-btn-sm ${this.boatTab === "ledger" ? "kd-tab-active" : ""}" data-action="tab_ledger">Catch Ledger (${Object.keys(state.meta.discoveredSpecies).length}/${ALL_SPECIES.length})</button>
              </div>
              ${
                isEvening
                  ? `<button type="button" class="kd-btn kd-btn-primary" data-action="enter_sushi">Evening Dock →</button>`
                  : `<button type="button" class="kd-btn kd-btn-primary" data-action="launch_dive">Launch Dive · Blue Hole</button>`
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
                const trophy = item.kind === "relic" ? getBossTrophyDefinition(item.itemId) : undefined;
                const oreLabel = item.kind === "material" ? getOreSalvageLabel(item.itemId) : undefined;
                const name = trophy
                  ? `Trophy: ${trophy.trophyName}`
                  : oreLabel
                    ? oreLabel
                    : item.speciesId
                      ? (getSpeciesById(item.speciesId)?.name ?? capitalize(item.speciesId))
                      : capitalize(item.itemId);
                const spec = item.speciesId ? getSpeciesById(item.speciesId) : undefined;
                const storedFillets = item.speciesId
                  ? item.kind === "fillet"
                    ? item.quantity
                    : (spec ? spec.filletYield[item.starRank] : item.starRank) * item.quantity
                  : 0;
                const rightHtml = trophy
                  ? `<span class="kd-stars">${formatStars(item.starRank)}</span> &nbsp; <strong style="color:#c084fc;">Trophy Kept</strong>`
                  : item.kind === "relic" || item.kind === "material"
                    ? `<strong style="color:#67e8f9;">Stored ×${item.quantity}</strong>`
                    : `<span class="kd-stars">${formatStars(item.starRank)}</span> &nbsp; <strong style="color:#86efac;">+${storedFillets}f → Pantry</strong>`;
                return `
                  <div class="kd-catch-row">
                    <span><strong>${escapeHtml(name)}</strong> · ${item.unitWeightKg.toFixed(1)} kg</span>
                    <span>${rightHtml}</span>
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
            ${sum && sum.lostItemCount > 0 ? `<div class="kd-notice">Emergency salvage preserved your chosen item; ${sum.lostItemCount} other item(s) were left in the reef.</div>` : ""}
            <div class="kd-summary-grid">
              <div class="kd-stat-tile"><div class="kd-stat-label">Max Depth</div><div class="kd-stat-val">${(sum?.maxDepthMeters ?? 0).toFixed(1)}m</div></div>
              <div class="kd-stat-tile"><div class="kd-stat-label">Duration</div><div class="kd-stat-val">${Math.round(sum?.durationSec ?? 0)}s</div></div>
              <div class="kd-stat-tile"><div class="kd-stat-label">Salvage Gold</div><div class="kd-stat-val" style="color:#fde047;">+${sum?.goldFound ?? 0}g</div></div>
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

    // Night Sushi Bar — Menu Prep, Dish Enhancement, Staff & Cooksta screen
    if (state.phase === "sushi_prep" && su) {
      const totalServings = getTotalMenuServings(su);
      const totalFillets = countPantryFillets(state.meta.pantry);
      const durationSec = Math.round(su.totalTicks / SIM_TICK_HZ);
      const activeEvent = getSpecialEventNight(state.day, state.meta.reputation.rank);
      const variety = evaluateMenuVariety(su.menu);
      const weatherMods = getWeatherDiningModifiers(state.weather);
      const artisanFlames = getAvailableArtisanFlames(state.meta);
      const hallCount = state.meta.staff.filter((s) => s.assignment === "hall").length;
      const kitchenCount = state.meta.staff.filter((s) => s.assignment === "kitchen").length;
      const eligibleRank = computeReputationRank(state.meta.reputation.likes, state.meta.reputation.highestDishTaste);
      const canRankUp = getRankIndex(eligibleRank) > getRankIndex(state.meta.reputation.rank);

      const varietyBadgeHtml =
        variety.varietyCount >= 4
          ? `<div class="kd-notice" style="margin:0 0 8px;border-color:rgba(134,239,172,0.55);color:#bbf7d0;">★ Menu Variety Bonus (${variety.varietyCount} dishes): +25% Tips &amp; Satisfaction · Connoisseur Likes Boost!</div>`
          : variety.varietyCount === 3
            ? `<div class="kd-notice" style="margin:0 0 8px;border-color:rgba(253,224,71,0.5);color:#fef08a;">★ Menu Variety Bonus (3 dishes): +15% Tips &amp; Satisfaction · Add 1 more dish for +25%!</div>`
            : variety.fatigueLevel > 0
              ? `<div class="kd-notice" style="margin:0 0 8px;border-color:rgba(251,113,133,0.65);color:#fecdd3;">⚠ 1-Dish Auto-Supply Fatigue: Tier 2–3 guests crave variety &amp; may balk (−${Math.round((1 - variety.tipMultiplier) * 100)}% tips). Stock 3+ distinct dishes!</div>`
              : `<div class="kd-notice" style="margin:0 0 8px;font-size:11px;">Curate 3 distinct dishes for +15% tips/satisfaction, or 4–5 dishes for +25%!</div>`;

      const slotsHtml = su.menu
        .map((slot) => {
          const rec = getRecipeById(slot.recipeId);
          if (!rec) {
            return `
              <div class="kd-menu-slot empty">
                <span style="color:#a8a29e;font-size:12px;">Slot ${slot.slotIndex + 1} · Empty — pick fish or signature platter from pantry</span>
              </div>
            `;
          }
          const lv = getRecipeLevel(state.meta, rec.id);
          const extraServings = getMaxServingsFromPantry(rec, state.meta.pantry);
          const canInc = extraServings >= 1;
          const isFeatured = activeEvent?.featuredRecipeId === rec.id;
          return `
            <div class="kd-menu-slot">
              <div class="kd-menu-info">
                <div class="kd-menu-title">
                  <span class="kd-menu-dot" style="background:${rec.accentHex};"></span>
                  <strong>${escapeHtml(rec.name)}</strong> <span style="color:#fbbf24;font-size:11px;">Lv.${lv}</span>${rec.isSignature ? ` <span class="kd-combo-pill">SIG</span>` : ""}${rec.isNocturnal ? ` <span class="kd-combo-pill" style="background:#312e81;color:#c7d2fe;">NIGHT</span>` : ""}${isFeatured ? ` <span class="kd-combo-pill">VIP</span>` : ""}
                </div>
                <div class="kd-menu-meta">
                  <span style="color:#fde047;">${slot.unitPriceGold}g</span> · Taste ${slot.tasteValue} · Reserve ${extraServings} serving${extraServings === 1 ? "" : "s"}
                </div>
              </div>
              <div class="kd-menu-controls">
                <button type="button" class="kd-btn kd-btn-sm" data-action="menu_delta" data-slot="${slot.slotIndex}" data-delta="-1">−</button>
                <span class="kd-menu-qty">${slot.stockedServings}</span>
                <button type="button" class="kd-btn kd-btn-sm" data-action="menu_delta" data-slot="${slot.slotIndex}" data-delta="1" ${!canInc ? "disabled" : ""}>+</button>
                <button type="button" class="kd-btn kd-btn-sm" data-action="menu_max" data-slot="${slot.slotIndex}" ${!canInc ? "disabled" : ""}>Max</button>
                <button type="button" class="kd-btn kd-btn-sm ${slot.autoSupply ? "kd-auto-on" : ""}" data-action="menu_toggle_auto" data-slot="${slot.slotIndex}">Auto ${slot.autoSupply ? "ON" : "OFF"}</button>
                <button type="button" class="kd-btn kd-btn-sm" data-action="menu_clear" data-slot="${slot.slotIndex}" title="Remove">×</button>
              </div>
            </div>
          `;
        })
        .join("");

      const stockedRecipes = SUSHI_RECIPES.filter(
        (r) =>
          isRecipeUnlocked(state.meta, r) &&
          (getMaxServingsFromPantry(r, state.meta.pantry) > 0 ||
            (state.meta.pantry[r.speciesId] ?? 0) > 0 ||
            su.menu.some((m) => m.recipeId === r.id) ||
            getRecipeLevel(state.meta, r.id) > 1),
      ).sort((a, b) => b.basePriceGold - a.basePriceGold);

      const pantryHtml =
        stockedRecipes.length > 0
          ? stockedRecipes
              .map((rec) => {
                const fillets = state.meta.pantry[rec.speciesId] ?? 0;
                const availServings = getMaxServingsFromPantry(rec, state.meta.pantry);
                const lv = getRecipeLevel(state.meta, rec.id);
                const price = getEffectiveMenuRecipePrice(rec, lv, activeEvent);
                const taste = getRecipeTaste(rec, lv);
                const nextPrice = getRecipePrice(rec, lv + 1);
                const nextTaste = getRecipeTaste(rec, lv + 1);
                const enhanceCost = getRecipeEnhanceFilletCost(rec, lv);
                const canAdd = availServings >= 1;
                const canEnhance = enhanceCost !== null && fillets >= enhanceCost;
                const extraIngHtml =
                  rec.extraIngredients && rec.extraIngredients.length > 0
                    ? `<div style="font-size:10px;color:#67e8f9;margin-top:2px;">+ ${rec.extraIngredients
                        .map((ex) => {
                          const have = Math.floor(state.meta.pantry[ex.itemId] ?? 0);
                          const label = getOreSalvageLabel(ex.itemId) ?? getSpeciesById(ex.itemId)?.name ?? capitalize(ex.itemId);
                          return `${escapeHtml(label)} ${have}/${ex.quantity}`;
                        })
                        .join(" · ")}</div>`
                    : "";
                return `
                  <div class="kd-pantry-card">
                    <div class="kd-row">
                      <span style="font-weight:800;font-size:12px;">
                        <span class="kd-menu-dot" style="background:${rec.accentHex};"></span>${escapeHtml(rec.shortName)} <span style="color:#fbbf24;">Lv.${lv}</span>${rec.isSignature ? ` <span style="color:#c084fc;font-size:10px;">★SIG</span>` : ""}
                      </span>
                      <span style="color:#fde047;font-weight:800;font-size:12px;">${price}g</span>
                    </div>
                    <div class="kd-row" style="font-size:11px;color:#d6d3d1;margin-top:3px;">
                      <span>Taste ${taste} · ${rec.filletsPerServing}f/dish</span>
                      <span>Ready: <strong>${availServings}</strong> (${fillets}f)</span>
                    </div>
                    ${extraIngHtml}
                    ${enhanceCost !== null ? `<div style="font-size:10px;color:#86efac;margin-top:2px;">Lv.${lv + 1}: ${nextPrice}g · Taste ${nextTaste}</div>` : `<div style="font-size:10px;color:#fde047;margin-top:2px;">MAX LEVEL</div>`}
                    <div class="kd-row" style="gap:4px;margin-top:6px;">
                      <button type="button" class="kd-btn kd-btn-sm kd-btn-warm" style="flex:1;" data-action="menu_add_recipe" data-recipe="${rec.id}" ${!canAdd ? "disabled" : ""}>+ Serve</button>
                      ${enhanceCost !== null ? `<button type="button" class="kd-btn kd-btn-sm ${canEnhance ? "kd-auto-on" : ""}" style="flex:1;" data-action="enhance_recipe" data-recipe="${rec.id}" ${!canEnhance ? "disabled" : ""}>Enhance (${enhanceCost}f)</button>` : ""}
                    </div>
                  </div>
                `;
              })
              .join("")
          : `<div class="kd-notice" style="grid-column:1/-1;margin:0;">Your cold pantry is empty today! Skip evening to return to morning dive and harvest fresh Blue Hole fish.</div>`;

      const lockedSignatures = SIGNATURE_RECIPES.filter((r) => !isRecipeUnlocked(state.meta, r));
      const researchHtml =
        lockedSignatures.length > 0
          ? `<div class="kd-prep-heading" style="margin-top:10px;color:#e9d5ff;">Signature Platter Research · 🔥 ${artisanFlames} Artisan Flame${artisanFlames === 1 ? "" : "s"} Ready</div>
             <div class="kd-pantry-grid">${lockedSignatures
               .map((rec) => {
                 const canUnlock = canResearchRecipe(state.meta, rec);
                 const goldCost = rec.researchCostGold ?? 0;
                 const minLikes = rec.researchMinLikes ?? 0;
                 const matHtml = renderMaterialCostHtml(rec.researchMaterials, state.meta.pantry);
                 return `
                   <div class="kd-pantry-card" style="border-color:rgba(192,132,252,0.45);">
                     <div class="kd-row">
                       <strong style="font-size:12px;"><span class="kd-menu-dot" style="background:${rec.accentHex};"></span>${escapeHtml(rec.shortName)}</strong>
                       <span style="color:#fde047;font-size:11px;font-weight:800;">${rec.basePriceGold}g · T${rec.baseTaste}</span>
                     </div>
                     <div style="font-size:10px;color:#d6d3d1;margin-top:2px;">${escapeHtml(rec.description ?? "Signature multi-ingredient platter")}</div>
                     <div style="font-size:10px;color:#fbcfe8;margin-top:2px;">Req: ${goldCost}g · ${minLikes} ♥ · 1 Flame</div>
                     ${matHtml}
                     <button type="button" class="kd-btn kd-btn-sm ${canUnlock ? "kd-btn-accent" : ""}" style="width:100%;margin-top:5px;" data-action="research_recipe" data-recipe="${rec.id}" ${!canUnlock ? "disabled" : ""}>Research · ${goldCost}g</button>
                   </div>
                 `;
               })
               .join("")}</div>`
          : "";

      const staffBodyHtml = this.renderStaffPanelHtml(state);

      const cookstaBodyHtml = (() => {
        const curPerk = getCookstaRankPerk(state.meta.reputation.rank);
        const nextPerk = getNextCookstaRankPerk(state.meta.reputation.rank);
        const likesPct = nextPerk ? Math.min(100, (state.meta.reputation.likes / Math.max(1, nextPerk.minLikes)) * 100) : 100;
        const tastePct = nextPerk ? Math.min(100, (state.meta.reputation.highestDishTaste / Math.max(1, nextPerk.minTaste)) * 100) : 100;
        const tiersHtml = COOKSTA_RANK_PERKS.map((perk) => {
          const reached = getRankIndex(state.meta.reputation.rank) >= getRankIndex(perk.rank);
          return `
            <div class="kd-pantry-card" style="border-color:${reached ? perk.accentHex : "rgba(168,162,158,0.25)"};">
              <div class="kd-row">
                <strong style="color:${perk.accentHex};font-size:12px;">${escapeHtml(perk.label)}</strong>
                <span style="font-size:11px;color:#fef3c7;">${perk.unlockedSeats} seats</span>
              </div>
              <div style="font-size:10px;color:#d6d3d1;margin-top:2px;">${perk.minLikes} ♥ · Taste ${perk.minTaste}</div>
              <div style="font-size:10px;color:#86efac;margin-top:2px;">${escapeHtml(perk.perkSummary)}</div>
            </div>
          `;
        }).join("");
        const eventsHtml = SPECIAL_EVENT_NIGHTS.map(
          (ev) => `<div class="kd-catch-row"><span><strong style="color:${ev.accentHex};">${escapeHtml(ev.name)}</strong> (every ${ev.cadenceDays} days · ${capitalize(ev.minRank)}+)</span><span>${ev.priceMultiplier}× gold · +${ev.bonusLikesOnFeatured} ♥</span></div>`,
        ).join("");
        return `
          <div class="kd-prep-columns">
            <div>
              <div class="kd-prep-heading">Cooksta Standing · ${escapeHtml(curPerk.label)} (${curPerk.unlockedSeats} Counter Seats)</div>
              <div class="kd-pantry-card" style="margin-bottom:8px;">
                <div class="kd-mini-head"><span>LIKES</span><span>${state.meta.reputation.likes} / ${nextPerk ? nextPerk.minLikes : curPerk.minLikes} ♥</span></div>
                <div class="kd-bar-track" style="height:9px;margin-bottom:7px;"><div class="kd-bar-fill kd-bar-clock" style="width:${likesPct.toFixed(1)}%;"></div></div>
                <div class="kd-mini-head"><span>BEST DISH TASTE</span><span>${state.meta.reputation.highestDishTaste} / ${nextPerk ? nextPerk.minTaste : curPerk.minTaste}</span></div>
                <div class="kd-bar-track" style="height:9px;"><div class="kd-bar-fill kd-bar-wasabi" style="width:${tastePct.toFixed(1)}%;"></div></div>
                ${canRankUp ? `<button type="button" class="kd-btn kd-btn-primary kd-btn-sm" style="width:100%;margin-top:8px;" data-action="claim_rank_up">Claim Cooksta Rank Up → ${capitalize(eligibleRank)}!</button>` : `<div style="font-size:11px;color:#d6d3d1;margin-top:7px;">${nextPerk ? `Next unlock: ${escapeHtml(nextPerk.perkSummary)}` : "Highest Cooksta rank reached!"}</div>`}
              </div>
              <div class="kd-prep-heading">VIP Special-Event Nights</div>
              <div class="kd-menu-list">${eventsHtml}</div>
            </div>
            <div>
              <div class="kd-prep-heading">Rank Ladder</div>
              <div class="kd-pantry-grid">${tiersHtml}</div>
            </div>
          </div>
        `;
      })();

      const prepMainHtml =
        this.sushiTab === "menu"
          ? `${varietyBadgeHtml}<div class="kd-prep-columns">
              <div>
                <div class="kd-prep-heading">Menu Slots (1–5) · Unsold manual servings wasted at close (Auto refills 1 at a time)</div>
                <div class="kd-menu-list">${slotsHtml}</div>
              </div>
              <div>
                <div class="kd-prep-heading">Cold Pantry · Add or Enhance with Surplus Fillets</div>
                <div class="kd-pantry-grid">${pantryHtml}</div>
                ${researchHtml}
              </div>
            </div>`
          : this.sushiTab === "staff"
            ? staffBodyHtml
            : cookstaBodyHtml;

      this.layerEl.innerHTML = `
        <div class="kd-boat-shell">
          <div class="kd-topbar">
            <div class="kd-chip-group">
              <div class="kd-chip kd-chip-warm">Day ${state.day} · Tide Lantern Sushi</div>
              <div class="kd-chip kd-chip-gold">${state.meta.gold}g Bank</div>
              <div class="kd-chip kd-chip-warm">Cooksta: ${capitalize(state.meta.reputation.rank)} (${state.meta.reputation.likes} ♥ · ${su.seats.length} seats)</div>
              <div class="kd-chip">Pantry: ${totalFillets} fillets</div>
              ${weatherMods.tipMultiplier > 1 || state.weather === "fog" ? `<div class="kd-chip" style="border-color:#7dd3fc;color:#bae6fd;">${escapeHtml(formatWeatherEffectBadge(state.weather))}</div>` : ""}
              ${activeEvent ? `<div class="kd-chip" style="border-color:${activeEvent.accentHex};color:${activeEvent.accentHex};">★ ${escapeHtml(activeEvent.name)} (${activeEvent.priceMultiplier}×)</div>` : ""}
            </div>
            <div class="kd-chip-group">
              ${muteBtnHtml}
              <button type="button" class="kd-btn kd-btn-sm" data-action="next_day">Skip to Morning</button>
            </div>
          </div>

          <div class="kd-panel kd-izakaya-panel kd-prep-card">
            <div class="kd-row" style="margin-bottom:10px;">
              <div class="kd-tabs" style="margin-bottom:0;">
                <button type="button" class="kd-btn kd-btn-sm ${this.sushiTab === "menu" ? "kd-tab-active" : ""}" data-action="sushi_tab" data-tab="menu">Menu &amp; Enhance (${totalServings})</button>
                <button type="button" class="kd-btn kd-btn-sm ${this.sushiTab === "staff" ? "kd-tab-active" : ""}" data-action="sushi_tab" data-tab="staff">Staff (${hallCount + kitchenCount})</button>
                <button type="button" class="kd-btn kd-btn-sm ${this.sushiTab === "cooksta" ? "kd-tab-active" : ""}" data-action="sushi_tab" data-tab="cooksta">Cooksta${canRankUp ? " ★" : ""}</button>
              </div>
              <div class="kd-chip-group">
                ${
                  !state.nightDiveUsedToday
                    ? `<button type="button" class="kd-btn kd-btn-sm kd-btn-accent" data-action="launch_dive" title="Take an optional Night Dive; trims tonight's sushi shift by ${NIGHT_DIVE_PENALTY_SEC}s">Night Dive (−${NIGHT_DIVE_PENALTY_SEC}s)</button>`
                    : `<span class="kd-chip" style="font-size:11px;">Night Dive Done</span>`
                }
                <button type="button" class="kd-btn kd-btn-sm" data-action="menu_auto_fill" ${totalFillets + totalServings === 0 ? "disabled" : ""}>Auto-Fill Best Menu</button>
                <button type="button" class="kd-btn kd-btn-primary" data-action="open_service" ${totalServings <= 0 ? "disabled" : ""}>Open Service (${durationSec}s) →</button>
              </div>
            </div>
            ${prepMainHtml}
            <div class="kd-keys-strip" style="color:#fde68a;margin-top:10px;text-align:center;">
              ${
                touchActive
                  ? "Left Pad: Move Along Bar · Dash: Sprint-Serve (No Spill!) · Serve / Act: Pick Up, Serve, Pour Tea, Grate Wasabi &amp; Bus Plates"
                  : "A/D: Move Along Bar · Shift: Dash-Serve (No Spill!) · Space / E: Pick Up, Serve, Pour Green Tea, Grate Wasabi &amp; Bus Plates · X: Discard"
              }
            </div>
          </div>
        </div>
        ${toastHtml}
        ${fpsHtml}
      `;
      return;
    }

    // End-of-Night Payout Ledger (`night_summary`)
    if (state.phase === "night_summary") {
      const sum = state.meta.lastNightSummary;
      const profit = sum?.netProfitGold ?? 0;
      const rankedUp = sum && sum.rankAfter !== sum.rankBefore;
      this.layerEl.innerHTML = `
        <div class="kd-center" style="height:100%;">
          <div class="kd-panel kd-izakaya-panel kd-summary-card">
            <div class="kd-kicker" style="color:#fbbf24;">Day ${sum?.day ?? state.day} · End-of-Night Payout Ledger</div>
            <h2 style="margin:0 0 6px;color:#fef3c7;">Tide Lantern Closing Register</h2>
            ${rankedUp ? `<div class="kd-notice">Reputation Rank Up! ${capitalize(sum.rankBefore)} → <strong>${capitalize(sum.rankAfter)}</strong></div>` : ""}
            <div class="kd-summary-grid">
              <div class="kd-stat-tile kd-stat-warm"><div class="kd-stat-label">Sales Revenue</div><div class="kd-stat-val" style="color:#fde047;">+${sum?.revenueGold ?? 0}g</div></div>
              <div class="kd-stat-tile kd-stat-warm"><div class="kd-stat-label">Tips &amp; Combo</div><div class="kd-stat-val" style="color:#86efac;">+${sum?.tipsGold ?? 0}g</div></div>
              <div class="kd-stat-tile kd-stat-warm"><div class="kd-stat-label">Net Profit</div><div class="kd-stat-val" style="color:${profit >= 0 ? "#fde047" : "#fda4af"};">${profit >= 0 ? "+" : ""}${profit}g</div></div>
            </div>
            <div class="kd-catch-rows">
              <div class="kd-catch-row"><span>Dishes Served</span><strong>${sum?.dishesServed ?? 0}</strong></div>
              <div class="kd-catch-row"><span>Drinks Poured</span><strong>${sum?.drinksServed ?? 0} (${sum?.perfectPours ?? 0} perfect)</strong></div>
              <div class="kd-catch-row"><span>Satisfied / Walkouts</span><strong>${sum?.customersSatisfied ?? 0} happy · ${sum?.customersWalkedOut ?? 0} left</strong></div>
              <div class="kd-catch-row"><span>Unsold &amp; Wasted Portions</span><strong style="color:${(sum?.dishesWasted ?? 0) > 0 ? "#fda4af" : "#86efac"};">${sum?.dishesWasted ?? 0}</strong></div>
              <div class="kd-catch-row"><span>Operating Expense</span><strong style="color:#fda4af;">−${sum?.operatingExpenseGold ?? 0}g</strong></div>
              ${(sum?.staffWagesGold ?? 0) > 0 ? `<div class="kd-catch-row"><span>Staff Wages</span><strong style="color:#fda4af;">−${sum!.staffWagesGold}g</strong></div>` : ""}
              <div class="kd-catch-row"><span>Likes Earned · Cooksta</span><strong style="color:#fb7185;">+${sum?.likesEarned ?? 0} ♥ · ${capitalize(state.meta.reputation.rank)}</strong></div>
            </div>
            <div class="kd-row">
              <span style="font-size:13px;color:#fef3c7;">Saved Bank: <strong style="color:#fde047;">${state.meta.gold}g</strong></span>
              <button type="button" class="kd-btn kd-btn-primary" data-action="next_day">Start Day ${state.day + 1} Morning →</button>
            </div>
          </div>
        </div>
        ${fpsHtml}
      `;
      return;
    }

    // Fallback (`gameover` recovery screen)
    this.layerEl.innerHTML = `
      <div class="kd-center" style="height:100%;">
        <div class="kd-panel kd-summary-card" style="text-align:center;">
          <div class="kd-kicker">Day ${state.day}</div>
          <h2 style="margin:0 0 8px;color:#fef08a;">Returning to Harbor Deck</h2>
          <button type="button" class="kd-btn kd-btn-primary" data-action="ack_summary">Continue on Boat</button>
        </div>
      </div>
      ${fpsHtml}
    `;
  }

  private mountDiveHud(
    state: SimState,
    d: NonNullable<SimState["dive"]>,
    settings: RenderSettings,
    touchActive: boolean,
  ): void {
    const dialRadius = 38;
    const dialCirc = 2 * Math.PI * dialRadius;
    const rescueModalHtml =
      d.exitReason === "oxygen_depleted"
        ? (() => {
            const droneSafeCount = d.bag.filter(
              (item) => item.droneExtracted && !(item.kind === "material" && item.itemId === "gold_coins"),
            ).length;
            const rescueChoices = d.bag.filter(
              (item) => !item.droneExtracted && !(item.kind === "material" && item.itemId === "gold_coins"),
            );
            const rows = rescueChoices
              .map((item) => {
                const trophy = item.kind === "relic" ? getBossTrophyDefinition(item.itemId) : undefined;
                const oreLabel = item.kind === "material" ? getOreSalvageLabel(item.itemId) : undefined;
                const name = trophy
                  ? `★ Trophy: ${trophy.trophyName}`
                  : oreLabel
                    ? oreLabel
                    : item.speciesId
                      ? (getSpeciesById(item.speciesId)?.name ?? capitalize(item.speciesId))
                      : capitalize(item.itemId);
                const spec = item.speciesId ? getSpeciesById(item.speciesId) : undefined;
                const rescueFillets = item.speciesId
                  ? item.kind === "fillet"
                    ? item.quantity
                    : (spec ? spec.filletYield[item.starRank] : item.starRank) * item.quantity
                  : 0;
                const valLabel = trophy
                  ? "Trophy Relic"
                  : item.kind === "material" || item.kind === "relic"
                    ? `×${item.quantity} material`
                    : `${formatStars(item.starRank)} · ${rescueFillets}f → Pantry`;
                return `
                  <button type="button" class="kd-catch-row kd-rescue-row ${item.keptOnRescue ? "pinned" : ""}" data-action="pick_rescue_item" data-uid="${item.uid}">
                    <span><strong>${escapeHtml(name)}</strong> · ${(item.unitWeightKg * item.quantity).toFixed(1)} kg</span>
                    <span style="color:#fde047;font-weight:800;">${valLabel} · SAVE</span>
                  </button>
                `;
              })
              .join("");
            return `
              <div class="kd-center kd-modal-backdrop kd-rescue-backdrop">
                <div class="kd-panel kd-summary-card" style="border-color:rgba(251,113,133,0.8);">
                  <div class="kd-kicker" style="color:#fda4af;">Emergency Rescue · O₂ Depleted</div>
                  <h2 style="margin:0 0 6px;color:#ffe4e6;">Choose 1 Item to Salvage</h2>
                  <div class="kd-notice" style="margin-bottom:8px;">You can only cling to a single catch during emergency extraction. Remaining carried items will be lost.${droneSafeCount > 0 ? ` (${droneSafeCount} drone-lifted item${droneSafeCount === 1 ? " is" : "s are"} already safe on the boat!)` : ""}</div>
                  <div class="kd-catch-rows">${rows}</div>
                  <div class="kd-row">
                    <span style="font-size:12px;color:#cbd5e1;">${touchActive ? "Tap any item above to keep it" : "Click any item above to keep it"}</span>
                    <button type="button" class="kd-btn kd-btn-sm kd-btn-primary" data-action="ack_summary">Auto-Keep Best Item</button>
                  </div>
                </div>
              </div>
            `;
          })()
        : "";
    const pauseHtml = state.paused && !rescueModalHtml ? this.renderPauseModal("Dive Paused", "Resume Dive", settings) : "";
    const keyBadge = (label: string, attr?: string): string =>
      touchActive ? "" : `<span class="kd-dc-key"${attr ? ` ${attr}` : ""}>${label}</span>`;
    const actionPromptMarkup = touchActive
      ? `<button type="button" class="kd-prompt-pill kd-prompt-interactive" data-touch-prompt-act data-dh="prompt-action" hidden></button>`
      : `<div class="kd-prompt-pill" data-dh="prompt-action" hidden></div>`;

    this.layerEl.innerHTML = `
      <div class="kd-damage-vignette" data-dh="dmg-vig" hidden></div>
      <div class="kd-hud-tc" data-dh="boss-wrap" hidden>
        <div class="kd-boss-hud">
          <div class="kd-boss-head">
            <div>
              <span class="kd-boss-name" data-dh="boss-name"></span>
              <span class="kd-boss-title" data-dh="boss-title"></span>
            </div>
            <div class="kd-boss-badges">
              <span class="kd-boss-tag" data-dh="boss-tag" hidden></span>
              <span class="kd-boss-phase" data-dh="boss-phase">PHASE I</span>
            </div>
          </div>
          <div class="kd-boss-track">
            <div class="kd-boss-fill" data-dh="boss-fill" style="width:100%;"></div>
            <span class="kd-boss-tick" style="left:33%;"></span>
            <span class="kd-boss-tick" style="left:66%;"></span>
          </div>
          <div class="kd-boss-foot">
            <span data-dh="boss-hint"></span>
            <span class="kd-num" data-dh="boss-hp"></span>
          </div>
        </div>
      </div>

      <div class="kd-dive-bl">
        <button type="button" class="kd-btn kd-btn-sm kd-drop-btn kd-drop-btn-desktop" data-action="drop_bag_item" data-uid="0" data-dh="drop-desktop" hidden></button>
        <div class="kd-dc-cluster" data-dh="cluster">
          <div class="kd-dc-dial" data-dh="dial">
            <svg class="kd-dc-svg" viewBox="0 0 92 92" aria-hidden="true">
              <circle class="kd-dc-ticks" cx="46" cy="46" r="42" />
              <circle class="kd-dc-track" cx="46" cy="46" r="${dialRadius}" />
              <circle class="kd-dc-ring" data-dh="o2-ring" cx="46" cy="46" r="${dialRadius}" stroke-dasharray="${dialCirc.toFixed(2)}" stroke-dashoffset="0" />
            </svg>
            <div class="kd-dc-dial-readout">
              <span class="kd-dc-o2-tag">O₂</span>
              <span class="kd-dc-o2-val kd-num" data-dh="o2-val"></span>
              <span class="kd-dc-o2-max kd-num" data-dh="o2-max"></span>
            </div>
          </div>

          <div class="kd-dc-readouts">
            <div class="kd-dc-depth-line">
              <span class="kd-dc-depth kd-num"><span data-dh="depth-num">0.0</span><small>m</small></span>
              <span class="kd-dc-flag" data-dh="pressure-flag" hidden></span>
              <span class="kd-dc-lamp" data-dh="lamp" title="Headlamp Active" hidden>◉</span>
            </div>
            <div class="kd-dc-zone" data-dh="zone">
              <span class="kd-dc-zone-dot"></span>
              <span data-dh="zone-text"></span>
            </div>
            <div class="kd-dc-weight" data-dh="wt-wrap">
              <div class="kd-dc-weight-row">
                <span>WT</span>
                <span class="kd-num" data-dh="wt-text"></span>
              </div>
              <div class="kd-dc-wt-track">
                <div class="kd-bar-fill kd-bar-wt" data-dh="wt-fill" style="width:0%;"></div>
              </div>
            </div>
          </div>
          <button type="button" class="kd-dc-pause" data-action="resume" aria-label="Pause Dive" title="Pause">❚❚</button>
        </div>
        <div class="kd-dc-charms" data-dh="charms-wrap" hidden>
          <span class="kd-dc-charm-pill" data-dh="charm-0" hidden></span>
          <span class="kd-dc-charm-pill" data-dh="charm-1" hidden></span>
        </div>
      </div>

      <div class="kd-dive-br">
        <div class="kd-dc-slots">
          <button type="button" class="kd-dc-slot" data-slot-select="harpoon" data-dh="slot-harpoon" aria-pressed="false">
            ${keyBadge("1")}
            <svg class="kd-dc-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 19L19 5M19 5l-5.5.8M19 5l-.8 5.5M14.5 9.5l-2-2" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" fill="none" />
            </svg>
            <span class="kd-dc-slot-name">Harpoon</span>
            <span class="kd-dc-slot-meta kd-num" data-dh="slot-harpoon-meta">STEEL</span>
          </button>
          <button type="button" class="kd-dc-slot" data-slot-select="firearm" data-dh="slot-firearm" aria-pressed="false">
            ${keyBadge("2", 'data-dh="slot-firearm-key"')}
            <svg class="kd-dc-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 11h14l4-1.5v3L17 14h-4l-1.5 5H8.5l1.2-5H6l-3 2v-5z" fill="currentColor" />
            </svg>
            <span class="kd-dc-slot-name" data-dh="slot-firearm-name">Rifle</span>
            <span class="kd-dc-slot-meta kd-num" data-dh="slot-firearm-meta">—</span>
          </button>
          <button type="button" class="kd-dc-slot" data-slot-select="knife" data-dh="slot-knife" aria-pressed="false">
            ${keyBadge("3/K")}
            <svg class="kd-dc-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 20l5-5m0 0l9-10c1 3.2.2 6.8-2.4 9.2L11 16.8 9 15z" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" fill="currentColor" fill-opacity="0.28" />
            </svg>
            <span class="kd-dc-slot-name">Knife</span>
            <span class="kd-dc-slot-meta kd-num" data-dh="slot-knife-meta">MELEE</span>
          </button>
          <button type="button" class="kd-dc-slot utility-active" data-slot-select="gadget" data-dh="slot-utility" hidden>
            ${keyBadge("G", 'data-dh="slot-utility-key"')}
            <svg class="kd-dc-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M13 2L4 14h7l-1 8 10-12h-7l0-8z" fill="currentColor" />
            </svg>
            <span class="kd-dc-slot-name" data-dh="slot-utility-name">Gadget</span>
            <span class="kd-dc-slot-meta kd-num" data-dh="slot-utility-meta">—</span>
          </button>
          <button type="button" class="kd-dc-slot" data-slot-select="drone" data-dh="slot-drone">
            ${keyBadge("F")}
            <svg class="kd-dc-icon" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2" />
              <path d="M4 8h5M15 8h5M6.5 8l2 3M17.5 8l-2 3M12 16.2V20" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
            </svg>
            <span class="kd-dc-slot-name">Drone</span>
            <span class="kd-dc-slot-meta kd-num" data-dh="slot-drone-meta">×0</span>
          </button>
        </div>
      </div>

      <div class="kd-hud-bc kd-hud-bc-dive">
        <button type="button" class="kd-btn kd-btn-sm kd-drop-btn kd-drop-btn-mobile" data-action="drop_bag_item" data-uid="0" data-dh="drop-mobile" hidden></button>
        <div class="kd-qte-card" data-dh="qte-card" hidden>
          <div class="kd-qte-title" data-dh="qte-title"></div>
          <div class="kd-timing-track" data-dh="qte-timing-track" hidden>
            <div class="kd-timing-sweet"></div>
            <div class="kd-timing-needle" data-dh="qte-timing-needle" style="left:50%;"></div>
          </div>
          <div class="kd-bar-track kd-dive-bar"><div class="kd-bar-fill kd-bar-wt" data-dh="qte-gauge-fill" style="width:0%;"></div></div>
          <div class="kd-qte-touch-row" data-dh="qte-touch-lr" hidden>
            <button type="button" class="kd-btn kd-qte-touch-btn" data-touch-qte="left" data-dh="qte-touch-left">◄ PULL LEFT</button>
            <button type="button" class="kd-btn kd-qte-touch-btn" data-touch-qte="right" data-dh="qte-touch-right">PULL RIGHT ►</button>
          </div>
          <button type="button" class="kd-btn kd-btn-primary kd-qte-touch-btn" data-touch-prompt-act data-dh="qte-touch-tap" hidden>TAP — REEL</button>
        </div>
        <div class="kd-stack" style="gap:6px;align-items:center;" data-dh="prompts-wrap">
          <div class="kd-prompt-pill kd-prompt-danger" data-dh="prompt-pressure" hidden></div>
          <div class="kd-prompt-pill kd-prompt-danger" data-dh="prompt-threat" hidden></div>
          ${actionPromptMarkup}
          <div class="kd-station-hint" data-dh="prompt-hint" hidden></div>
          <div class="kd-prompt-pill kd-prompt-danger" data-dh="prompt-release" hidden></div>
        </div>
      </div>

      <div class="kd-toast-stack kd-toast-dive" data-dh="toast-stack" hidden>
        <div class="kd-toast" data-dh="toast-0" hidden></div>
        <div class="kd-toast" data-dh="toast-1" hidden></div>
        <div class="kd-toast" data-dh="toast-2" hidden></div>
        <div class="kd-toast" data-dh="toast-3" hidden></div>
      </div>
      ${rescueModalHtml}
      ${pauseHtml}
      <div class="kd-fps" data-dh="fps" hidden></div>
    `;

    const q = <T extends Element>(key: string): T | null =>
      this.layerEl.querySelector<T>(`[data-dh="${key}"]`);
    this.diveRefs = {
      touchActive,
      dialCirc,
      damageVignetteEl: q<HTMLElement>("dmg-vig"),
      bossWrapEl: q<HTMLElement>("boss-wrap"),
      bossNameEl: q<HTMLElement>("boss-name"),
      bossTitleEl: q<HTMLElement>("boss-title"),
      bossTagEl: q<HTMLElement>("boss-tag"),
      bossPhaseEl: q<HTMLElement>("boss-phase"),
      bossFillEl: q<HTMLElement>("boss-fill"),
      bossHintEl: q<HTMLElement>("boss-hint"),
      bossHpTextEl: q<HTMLElement>("boss-hp"),
      quickReleaseDesktopBtn: q<HTMLButtonElement>("drop-desktop"),
      quickReleaseMobileBtn: q<HTMLButtonElement>("drop-mobile"),
      clusterEl: q<HTMLElement>("cluster"),
      dialEl: q<HTMLElement>("dial"),
      o2RingEl: q<SVGElement>("o2-ring"),
      o2ValEl: q<HTMLElement>("o2-val"),
      o2MaxEl: q<HTMLElement>("o2-max"),
      depthNumEl: q<HTMLElement>("depth-num"),
      pressureFlagEl: q<HTMLElement>("pressure-flag"),
      lampEl: q<HTMLElement>("lamp"),
      zoneEl: q<HTMLElement>("zone"),
      zoneTextEl: q<HTMLElement>("zone-text"),
      wtWrapEl: q<HTMLElement>("wt-wrap"),
      wtTextEl: q<HTMLElement>("wt-text"),
      wtFillEl: q<HTMLElement>("wt-fill"),
      charmsWrapEl: q<HTMLElement>("charms-wrap"),
      charmPills: [q<HTMLElement>("charm-0"), q<HTMLElement>("charm-1")].filter((el): el is HTMLElement => el !== null),
      slotHarpoonBtn: q<HTMLButtonElement>("slot-harpoon"),
      slotHarpoonMetaEl: q<HTMLElement>("slot-harpoon-meta"),
      slotFirearmBtn: q<HTMLButtonElement>("slot-firearm"),
      slotFirearmKeyEl: q<HTMLElement>("slot-firearm-key"),
      slotFirearmNameEl: q<HTMLElement>("slot-firearm-name"),
      slotFirearmMetaEl: q<HTMLElement>("slot-firearm-meta"),
      slotKnifeBtn: q<HTMLButtonElement>("slot-knife"),
      slotKnifeMetaEl: q<HTMLElement>("slot-knife-meta"),
      slotUtilityBtn: q<HTMLButtonElement>("slot-utility"),
      slotUtilityKeyEl: q<HTMLElement>("slot-utility-key"),
      slotUtilityNameEl: q<HTMLElement>("slot-utility-name"),
      slotUtilityMetaEl: q<HTMLElement>("slot-utility-meta"),
      slotDroneBtn: q<HTMLButtonElement>("slot-drone"),
      slotDroneMetaEl: q<HTMLElement>("slot-drone-meta"),
      qteCardEl: q<HTMLElement>("qte-card"),
      qteTitleEl: q<HTMLElement>("qte-title"),
      qteTimingTrackEl: q<HTMLElement>("qte-timing-track"),
      qteTimingNeedleEl: q<HTMLElement>("qte-timing-needle"),
      qteGaugeFillEl: q<HTMLElement>("qte-gauge-fill"),
      qteTouchLrRowEl: q<HTMLElement>("qte-touch-lr"),
      qteTouchLeftBtn: q<HTMLButtonElement>("qte-touch-left"),
      qteTouchRightBtn: q<HTMLButtonElement>("qte-touch-right"),
      qteTouchTapBtn: q<HTMLButtonElement>("qte-touch-tap"),
      promptsWrapEl: q<HTMLElement>("prompts-wrap"),
      promptPressureEl: q<HTMLElement>("prompt-pressure"),
      promptThreatEl: q<HTMLElement>("prompt-threat"),
      promptActionEl: q<HTMLElement>("prompt-action"),
      promptHintEl: q<HTMLElement>("prompt-hint"),
      promptReleaseEl: q<HTMLElement>("prompt-release"),
      toastStackEl: q<HTMLElement>("toast-stack"),
      toastItems: [
        q<HTMLElement>("toast-0"),
        q<HTMLElement>("toast-1"),
        q<HTMLElement>("toast-2"),
        q<HTMLElement>("toast-3"),
      ].filter((el): el is HTMLElement => el !== null),
      fpsEl: q<HTMLElement>("fps"),
    };
  }

  private patchDiveHud(
    state: SimState,
    d: NonNullable<SimState["dive"]>,
    settings: RenderSettings,
    measuredFps: number,
    touchActive: boolean,
    now: number,
  ): void {
    const r = this.diveRefs;
    if (!r) return;

    const zoneDef = getDepthZoneById(d.currentZone);
    const headlampOn = isHeadlampActiveAtDepth(d.depthMeters) || d.isNightDive;
    const zoneBannerFlash = now < this.zoneBannerUntilMs;
    const showDamagePulse = now < this.damageFlashUntilMs || d.diver.action === "hitstun";
    const activeBoss = getActiveBossHud(d);
    const fangRangeMult = hasEquippedCharm(state.meta.gear, "fang_grip") ? FANG_GRIP_INTERACT_RANGE_MULT : 1;
    const nearAnchor = findNearbyWolfEelAnchor(d.diver.x, d.diver.y, fangRangeMult) !== null;
    const nearPulley =
      Boolean(activeBoss?.pulley?.ready) &&
      Math.hypot(d.diver.x - MANTIS_PULLEY.x, d.diver.y - MANTIS_PULLEY.y) <=
        MANTIS_PULLEY.interactRadius * fangRangeMult;

    setHiddenIfChanged(r.damageVignetteEl, !showDamagePulse);

    // O2 Dial & Dive Computer Cluster
    const o2Pct = Math.max(0, Math.min(100, (d.diver.oxygen / Math.max(1, d.diver.maxOxygen)) * 100));
    const o2Cls = d.diver.warningLevel === "urgent" ? "urgent" : d.diver.warningLevel === "low" ? "warn" : "";
    const wtPct = Math.max(0, Math.min(100, (d.diver.weightKg / Math.max(1, d.diver.overweightLimitKg)) * 100));
    const wtCls = d.diver.overweightTier === 2 ? "urgent" : d.diver.overweightTier === 1 ? "warn" : "";
    const pressureCls =
      d.diver.pressureTier === "limit"
        ? "limit"
        : d.diver.pressureTier === "danger"
          ? "danger"
          : d.diver.pressureTier === "warning"
            ? "warn"
            : "safe";
    const dialStateCls = showDamagePulse
      ? "urgent"
      : o2Cls || (pressureCls === "limit" ? "urgent" : pressureCls === "danger" ? "warn" : "");

    setClassIfChanged(r.clusterEl, dialStateCls ? `kd-dc-cluster ${dialStateCls}` : "kd-dc-cluster");
    r.clusterEl?.style.setProperty("--zone-accent", zoneDef.accentHex);
    setClassIfChanged(r.dialEl, dialStateCls ? `kd-dc-dial ${dialStateCls}` : "kd-dc-dial");
    const o2Ceil = Math.ceil(d.diver.oxygen);
    setAttrIfChanged(r.dialEl, "aria-label", `Oxygen ${o2Ceil} of ${d.diver.maxOxygen}`);
    const dialOffset = (r.dialCirc * (1 - o2Pct / 100)).toFixed(2);
    setAttrIfChanged(r.o2RingEl, "class", o2Cls ? `kd-dc-ring ${o2Cls}` : "kd-dc-ring");
    setAttrIfChanged(r.o2RingEl, "stroke-dashoffset", dialOffset);
    setTextIfChanged(r.o2ValEl, String(o2Ceil));
    setTextIfChanged(r.o2MaxEl, `/${d.diver.maxOxygen}`);

    setTextIfChanged(r.depthNumEl, d.depthMeters.toFixed(1));
    if (d.diver.pressureTier === "safe") {
      setHiddenIfChanged(r.pressureFlagEl, true);
    } else {
      setHiddenIfChanged(r.pressureFlagEl, false);
      setClassIfChanged(r.pressureFlagEl, `kd-dc-flag ${pressureCls}`);
      setTextIfChanged(r.pressureFlagEl, d.diver.pressureTier === "limit" ? "CRUSH" : d.diver.pressureTier.toUpperCase());
    }
    setHiddenIfChanged(r.lampEl, !headlampOn);
    setClassIfChanged(r.zoneEl, zoneBannerFlash ? "kd-dc-zone flash" : "kd-dc-zone");
    setTextIfChanged(r.zoneTextEl, `${d.isNightDive ? "Night · " : ""}${zoneDef.shortName}`);
    setClassIfChanged(r.wtWrapEl, wtCls ? `kd-dc-weight ${wtCls}` : "kd-dc-weight");
    setTextIfChanged(r.wtTextEl, `${d.diver.weightKg.toFixed(1)} / ${d.diver.cargoCapacityKg.toFixed(1)} kg`);
    setClassIfChanged(r.wtFillEl, wtCls ? `kd-bar-fill kd-bar-wt ${wtCls}` : "kd-bar-fill kd-bar-wt");
    if (r.wtFillEl) {
      const nextW = `${wtPct.toFixed(1)}%`;
      if (r.wtFillEl.style.width !== nextW) r.wtFillEl.style.width = nextW;
    }

    // Equipped Boss Trophy Diver Charm badges + Prism Carapace shield timer
    const equippedCharms = getEquippedCharmIds(state.meta.gear);
    setHiddenIfChanged(r.charmsWrapEl, equippedCharms.length === 0);
    for (let i = 0; i < r.charmPills.length; i++) {
      const pill = r.charmPills[i]!;
      const cid = equippedCharms[i];
      if (!cid) {
        setHiddenIfChanged(pill, true);
        continue;
      }
      const cDef = getCharmById(cid);
      const isPrism = cid === "prism_carapace";
      const cdTicks = isPrism ? Math.max(0, Math.round(d.diver.shieldCooldownTicks ?? 0)) : 0;
      const label = isPrism
        ? cdTicks > 0
          ? `Prism ${Math.ceil(cdTicks / SIM_TICK_HZ)}s`
          : "Prism READY"
        : (cDef?.shortName ?? cid);
      setHiddenIfChanged(pill, false);
      setClassIfChanged(pill, isPrism && cdTicks > 0 ? "kd-dc-charm-pill recharging" : "kd-dc-charm-pill");
      setTextIfChanged(pill, label);
    }

    // Quick-release overweight catch buttons
    const releaseItem = pickQuickReleaseBagItem(d.bag);
    const showQuickRelease = d.diver.overweightTier > 0 && releaseItem !== null;
    if (showQuickRelease && releaseItem) {
      const releaseItemName =
        getSpeciesById(releaseItem.speciesId ?? "")?.name ??
        getOreSalvageLabel(releaseItem.itemId) ??
        capitalize(releaseItem.itemId);
      const releaseWt = (releaseItem.unitWeightKg * releaseItem.quantity).toFixed(1);
      const label = touchActive
        ? `TAP — Drop Heavy Catch (−${releaseWt} kg)`
        : `[X] Drop ${releaseItemName} (−${releaseWt} kg)`;
      const uidStr = String(releaseItem.uid);
      for (const btn of [r.quickReleaseDesktopBtn, r.quickReleaseMobileBtn]) {
        if (!btn) continue;
        setHiddenIfChanged(btn, false);
        setAttrIfChanged(btn, "data-uid", uidStr);
        setTextIfChanged(btn, label);
      }
    } else {
      setHiddenIfChanged(r.quickReleaseDesktopBtn, true);
      setHiddenIfChanged(r.quickReleaseMobileBtn, true);
    }

    // Boss HP Banner
    if (activeBoss) {
      setHiddenIfChanged(r.bossWrapEl, false);
      const bossPct = Math.max(0, Math.min(100, (activeBoss.hp / Math.max(1, activeBoss.maxHp)) * 100));
      const phaseRoman = activeBoss.phase === 3 ? "III" : activeBoss.phase === 2 ? "II" : "I";
      setTextIfChanged(r.bossNameEl, activeBoss.name.toUpperCase());
      setTextIfChanged(r.bossTitleEl, activeBoss.title);
      setTextIfChanged(r.bossPhaseEl, `PHASE ${phaseRoman}`);
      setTextIfChanged(r.bossHintEl, activeBoss.weakPointHint);
      setTextIfChanged(r.bossHpTextEl, `${activeBoss.hp} / ${activeBoss.maxHp} HP`);
      if (r.bossFillEl) {
        const nextW = `${bossPct.toFixed(1)}%`;
        if (r.bossFillEl.style.width !== nextW) r.bossFillEl.style.width = nextW;
      }
      if (activeBoss.aiState === "telegraph") {
        setHiddenIfChanged(r.bossTagEl, false);
        setClassIfChanged(r.bossTagEl, "kd-boss-tag alert");
        setTextIfChanged(r.bossTagEl, `⚠ ${activeBoss.attackLabel}`);
      } else if (activeBoss.isVulnerable) {
        setHiddenIfChanged(r.bossTagEl, false);
        setClassIfChanged(r.bossTagEl, "kd-boss-tag vuln");
        setTextIfChanged(r.bossTagEl, "EXPOSED · CRIT!");
      } else if (activeBoss.isArmoredFront) {
        setHiddenIfChanged(r.bossTagEl, false);
        setClassIfChanged(r.bossTagEl, "kd-boss-tag armor");
        setTextIfChanged(r.bossTagEl, "SHELL ARMORED");
      } else {
        setHiddenIfChanged(r.bossTagEl, true);
      }
    } else {
      setHiddenIfChanged(r.bossWrapEl, true);
    }

    // Weapon, Reserve Gadget / Scooter & Drone Slots
    setClassIfChanged(r.slotHarpoonBtn, d.activeSlot === "harpoon" ? "kd-dc-slot active" : "kd-dc-slot");
    setAttrIfChanged(r.slotHarpoonBtn, "aria-pressed", String(d.activeSlot === "harpoon"));
    setTextIfChanged(r.slotHarpoonMetaEl, d.harpoon.tip.toUpperCase());

    const firearmName = d.primaryFirearm ? getFirearmById(d.primaryFirearm.weaponId).shortName : "Rifle";
    const firearmLabel = d.primaryFirearm
      ? d.primaryFirearm.reloadTicks > 0
        ? "RELOAD"
        : `${d.primaryFirearm.ammoInMag}/${d.primaryFirearm.reserveAmmo}`
      : "—";
    const firearmKeyLabel =
      d.primaryFirearm && d.primaryFirearm.ammoInMag === 0 && d.primaryFirearm.reserveAmmo > 0 ? "R" : "2";
    setClassIfChanged(r.slotFirearmBtn, d.activeSlot === "firearm" ? "kd-dc-slot active" : "kd-dc-slot");
    setAttrIfChanged(r.slotFirearmBtn, "aria-pressed", String(d.activeSlot === "firearm"));
    setTextIfChanged(r.slotFirearmKeyEl, firearmKeyLabel);
    setTextIfChanged(r.slotFirearmNameEl, firearmName);
    setTextIfChanged(r.slotFirearmMetaEl, firearmLabel);

    setClassIfChanged(r.slotKnifeBtn, d.activeSlot === "knife" ? "kd-dc-slot active" : "kd-dc-slot");
    setAttrIfChanged(r.slotKnifeBtn, "aria-pressed", String(d.activeSlot === "knife"));
    setTextIfChanged(r.slotKnifeMetaEl, d.knifeCooldownTicks > 0 ? "WAIT" : "MELEE");

    const scooterInfo = getDiveScooterFuel(d);
    const reserveGadget = getDiveReserveGadget(d);
    if (scooterInfo.active) {
      setHiddenIfChanged(r.slotUtilityBtn, false);
      setAttrIfChanged(r.slotUtilityBtn, "data-slot-select", "scooter");
      setAttrIfChanged(r.slotUtilityBtn, "aria-label", `Sea Scooter ${Math.ceil(scooterInfo.ratio * 100)} percent`);
      setClassIfChanged(r.slotUtilityBtn, "kd-dc-slot utility-active");
      setTextIfChanged(r.slotUtilityKeyEl, "SHIFT");
      setTextIfChanged(r.slotUtilityNameEl, "Scooter");
      setTextIfChanged(r.slotUtilityMetaEl, `${Math.ceil(scooterInfo.ratio * 100)}%`);
    } else if (reserveGadget) {
      setHiddenIfChanged(r.slotUtilityBtn, false);
      setAttrIfChanged(r.slotUtilityBtn, "data-slot-select", "gadget");
      setAttrIfChanged(r.slotUtilityBtn, "aria-label", `${reserveGadget.name} ${reserveGadget.charges} charges`);
      setClassIfChanged(
        r.slotUtilityBtn,
        reserveGadget.activeTicks > 0 || reserveGadget.charges > 0 ? "kd-dc-slot utility-active" : "kd-dc-slot depleted",
      );
      setTextIfChanged(r.slotUtilityKeyEl, "G");
      setTextIfChanged(r.slotUtilityNameEl, reserveGadget.shortName);
      const metaLabel =
        reserveGadget.activeTicks > 0 && reserveGadget.id === "sonar_ping"
          ? `ON ${Math.ceil(reserveGadget.activeTicks / SIM_TICK_HZ)}s`
          : `×${reserveGadget.charges}`;
      setTextIfChanged(r.slotUtilityMetaEl, metaLabel);
    } else {
      setHiddenIfChanged(r.slotUtilityBtn, true);
    }

    setClassIfChanged(r.slotDroneBtn, d.droneExtractionsRemaining <= 0 ? "kd-dc-slot depleted" : "kd-dc-slot");
    setAttrIfChanged(r.slotDroneBtn, "aria-label", `Salvage Drone ${d.droneExtractionsRemaining} remaining`);
    setTextIfChanged(r.slotDroneMetaEl, `×${d.droneExtractionsRemaining}`);

    // Harpoon Struggle QTE OR Contextual Prompts (zero innerHTML mutation!)
    if (d.harpoon.phase === "struggle" && d.harpoon.struggle) {
      const q = d.harpoon.struggle;
      const pct = Math.max(0, Math.min(100, (q.gauge / q.maxGauge) * 100));
      const instruction = touchActive
        ? q.kind === "tap"
          ? "TAP TO REEL IN!"
          : q.kind === "alternate_lr"
            ? `PULL ${q.expectedSide === -1 ? "◄ LEFT" : "RIGHT ►"}!`
            : "TAP IN GREEN ZONE!"
        : q.kind === "tap"
          ? "TAP SPACE / CLICK TO REEL!"
          : q.kind === "alternate_lr"
            ? `PULL ${q.expectedSide === -1 ? "◄ A / LEFT" : "D / RIGHT ►"}!`
            : "HIT SPACE / CLICK IN GREEN!";
      setHiddenIfChanged(r.qteCardEl, false);
      setHiddenIfChanged(r.promptsWrapEl, true);
      if (r.qteCardEl) {
        if (touchActive && q.kind !== "alternate_lr") {
          setAttrIfChanged(r.qteCardEl, "data-touch-prompt-act", "");
        } else if (r.qteCardEl.hasAttribute("data-touch-prompt-act")) {
          r.qteCardEl.removeAttribute("data-touch-prompt-act");
        }
      }
      setTextIfChanged(r.qteTitleEl, instruction);
      setHiddenIfChanged(r.qteTimingTrackEl, q.kind !== "timing_bar");
      if (q.kind === "timing_bar" && r.qteTimingNeedleEl) {
        const leftStr = `${Math.round(q.pointerPos * 100)}%`;
        if (r.qteTimingNeedleEl.style.left !== leftStr) r.qteTimingNeedleEl.style.left = leftStr;
      }
      if (r.qteGaugeFillEl) {
        const wStr = `${pct.toFixed(1)}%`;
        if (r.qteGaugeFillEl.style.width !== wStr) r.qteGaugeFillEl.style.width = wStr;
      }
      const showLrTouch = touchActive && q.kind === "alternate_lr";
      const showTapTouch = touchActive && q.kind !== "alternate_lr";
      setHiddenIfChanged(r.qteTouchLrRowEl, !showLrTouch);
      setHiddenIfChanged(r.qteTouchTapBtn, !showTapTouch);
      if (showLrTouch) {
        setClassIfChanged(r.qteTouchLeftBtn, q.expectedSide === -1 ? "kd-btn kd-qte-touch-btn kd-btn-primary" : "kd-btn kd-qte-touch-btn");
        setClassIfChanged(r.qteTouchRightBtn, q.expectedSide === 1 ? "kd-btn kd-qte-touch-btn kd-btn-primary" : "kd-btn kd-qte-touch-btn");
      } else if (showTapTouch) {
        setTextIfChanged(r.qteTouchTapBtn, q.kind === "timing_bar" ? "TAP — STRIKE GREEN" : "TAP — REEL");
      }
    } else {
      setHiddenIfChanged(r.qteCardEl, true);
      setHiddenIfChanged(r.promptsWrapEl, false);

      if (d.diver.pressureTier === "danger" || d.diver.pressureTier === "limit") {
        setHiddenIfChanged(r.promptPressureEl, false);
        setTextIfChanged(
          r.promptPressureEl,
          `⚠ ${d.diver.pressureTier === "limit" ? "CRUSHING DEPTH PRESSURE" : "HIGH DEPTH PRESSURE"} — ASCEND ABOVE ${d.diver.safeDepthMeters}m!`,
        );
      } else {
        setHiddenIfChanged(r.promptPressureEl, true);
      }

      const apexLock = d.creatures.find(
        (c) =>
          c.aiState === "telegraph" &&
          (c.behavior === "boss" ||
            c.speciesId === "crimson_saw_shark" ||
            c.speciesId === "thresher_shark" ||
            c.speciesId === "abyssal_ridge_shark"),
      );
      if (activeBoss?.isSuctionActive && !nearAnchor) {
        setHiddenIfChanged(r.promptThreatEl, false);
        setTextIfChanged(
          r.promptThreatEl,
          touchActive
            ? "⚠ VORTEX SUCTION — Swim to Iron Anchor & Hold!"
            : "⚠ VORTEX SUCTION — SWIM TO IRON ANCHOR & HOLD [SPACE]!",
        );
      } else if (!activeBoss?.isSuctionActive && apexLock) {
        const threatName = (getSpeciesById(apexLock.speciesId)?.name ?? "PREDATOR").toUpperCase();
        const atkText = activeBoss && activeBoss.id === apexLock.id ? ` ${activeBoss.attackLabel}` : " CHARGING";
        setHiddenIfChanged(r.promptThreatEl, false);
        setTextIfChanged(
          r.promptThreatEl,
          `⚠ ${threatName}${atkText} — ${touchActive ? "TAP DASH CLEAR!" : "DASH CLEAR!"}`,
        );
      } else {
        setHiddenIfChanged(r.promptThreatEl, true);
      }

      const surfaceHoldPct = Math.max(
        0,
        Math.min(100, Math.round((d.diver.surfaceHoldSec / Math.max(0.1, TUNING.world.surfaceReturnHoldSec)) * 100)),
      );
      const nearPodObj = d.escapePods.find(
        (p) => Math.hypot(d.diver.x - p.x, d.diver.y - p.y) <= TUNING.world.escapePodInteractRadius,
      );
      const podHoldPct = nearPodObj
        ? Math.max(0, Math.min(100, Math.round((nearPodObj.holdProgressSec / Math.max(0.1, TUNING.world.escapePodHoldSec)) * 100)))
        : 0;
      const nearCarve = d.creatures.find(
        (c) => c.aiState === "carvable" && Math.hypot(d.diver.x - c.x, d.diver.y - c.y) <= TUNING.world.carveInteractRadius + c.radius,
      );

      let actionText = "";
      let actionHoldPct = 0;
      if (activeBoss?.isSuctionActive && nearAnchor) {
        actionText = touchActive
          ? "HOLD — Grip Iron Anchor"
          : "HOLD [SPACE] — GRIP IRON ANCHOR TO RESIST SUCTION!";
      } else if (nearPulley) {
        actionText = touchActive
          ? "TAP — Drop Wrecking Ball"
          : "PRESS [SPACE] — Drop Wrecking Ball on Mantis Shrimp!";
      } else if (nearCarve) {
        const carveName = getSpeciesById(nearCarve.speciesId)?.name ?? "Apex";
        actionText = touchActive
          ? `TAP — Carve ${carveName} (${nearCarve.carvesRemaining})`
          : `PRESS SPACE OR K/V — Carve ${carveName} Cut (${nearCarve.carvesRemaining})`;
      } else if (nearPodObj) {
        actionText = touchActive
          ? podHoldPct > 0
            ? `HOLD — Launching Pod (${podHoldPct}%)`
            : "HOLD — Launch Escape Pod"
          : "HOLD SPACE — Launch Escape Pod";
        actionHoldPct = podHoldPct;
      } else if (d.depthMeters <= TUNING.world.surfaceExtractDepthMeters) {
        actionText = touchActive
          ? surfaceHoldPct > 0
            ? `HOLD — Returning to Boat (${surfaceHoldPct}%)`
            : "HOLD — Return to Boat"
          : "HOLD SPACE — Return to Boat";
        actionHoldPct = surfaceHoldPct;
      }

      if (actionText && r.promptActionEl) {
        setHiddenIfChanged(r.promptActionEl, false);
        setTextIfChanged(r.promptActionEl, actionText);
        if (touchActive) {
          setClassIfChanged(
            r.promptActionEl,
            actionHoldPct > 0
              ? "kd-prompt-pill kd-prompt-interactive is-holding"
              : "kd-prompt-pill kd-prompt-interactive",
          );
          r.promptActionEl.style.setProperty("--hold-pct", `${actionHoldPct}%`);
        }
      } else {
        setHiddenIfChanged(r.promptActionEl, true);
      }

      if (!nearPulley && activeBoss?.pulley?.ready && activeBoss.aiState !== "stunned") {
        setHiddenIfChanged(r.promptHintEl, false);
        setTextIfChanged(
          r.promptHintEl,
          "Shoot or pull the overhead brass pulley latch to smash & stun Mantis Shrimp",
        );
      } else {
        setHiddenIfChanged(r.promptHintEl, true);
      }

      const releaseHoldPct =
        d.diver.action === "carving"
          ? Math.min(100, Math.round((d.diver.actionTicks / TUNING.overweight.quickReleaseHoldTicks) * 100))
          : 0;
      if (releaseHoldPct > 0 && releaseItem) {
        const releaseItemName =
          getSpeciesById(releaseItem.speciesId ?? "")?.name ??
          getOreSalvageLabel(releaseItem.itemId) ??
          capitalize(releaseItem.itemId);
        setHiddenIfChanged(r.promptReleaseEl, false);
        setTextIfChanged(
          r.promptReleaseEl,
          `Releasing ${releaseItemName} (${(releaseItem.unitWeightKg * releaseItem.quantity).toFixed(1)} kg)… ${releaseHoldPct}%`,
        );
      } else {
        setHiddenIfChanged(r.promptReleaseEl, true);
      }
    }

    // Toasts & FPS Counter (zero innerHTML!)
    setHiddenIfChanged(r.toastStackEl, this.toasts.length === 0);
    for (let i = 0; i < r.toastItems.length; i++) {
      const slot = r.toastItems[i]!;
      const toast = this.toasts[i];
      if (toast) {
        setHiddenIfChanged(slot, false);
        setTextIfChanged(slot, toast.text);
      } else {
        setHiddenIfChanged(slot, true);
      }
    }

    setHiddenIfChanged(r.fpsEl, !settings.showFpsOverlay);
    if (settings.showFpsOverlay) {
      setTextIfChanged(r.fpsEl, `${measuredFps} FPS · 50 Hz sim`);
    }
  }

  private mountSushiHud(
    state: SimState,
    _su: NonNullable<SimState["sushi"]>,
    settings: RenderSettings,
    touchActive: boolean,
    muted: boolean,
  ): void {
    const pauseHtml = state.paused ? this.renderPauseModal("Service Paused", "Resume Service", settings) : "";
    const promptNode = touchActive
      ? `<button type="button" class="kd-prompt-pill kd-prompt-warm kd-prompt-interactive" data-touch-prompt-act data-sh="prompt-act" hidden></button>`
      : `<div class="kd-prompt-pill kd-prompt-warm" data-sh="prompt-act" hidden></div>`;

    this.layerEl.innerHTML = `
      <div class="kd-hud-tl kd-sushi-tl">
        <div class="kd-meter-box kd-meter-warm" data-sh="clock-box">
          <div class="kd-meter-head">
            <span style="color:#fef08a;" data-sh="clock-title">NIGHT ${state.day} SERVICE</span>
            <span data-sh="clock-val">0:00</span>
          </div>
          <div class="kd-bar-track">
            <div class="kd-bar-fill kd-bar-clock" data-sh="clock-fill" style="width:100%;"></div>
          </div>
          <div class="kd-mini-meters">
            <div>
              <div class="kd-mini-head"><span>WASABI</span><span data-sh="wasabi-val">100%</span></div>
              <div class="kd-bar-track" style="height:8px;">
                <div class="kd-bar-fill kd-bar-wasabi" data-sh="wasabi-fill" style="width:100%;"></div>
              </div>
            </div>
            <div>
              <div class="kd-mini-head"><span data-sh="stam-label">STAMINA</span><span data-sh="stam-val">100%</span></div>
              <div class="kd-bar-track" style="height:8px;">
                <div class="kd-bar-fill kd-bar-o2" data-sh="stam-fill" style="width:100%;"></div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="kd-hud-tr kd-sushi-tr">
        <div class="kd-meter-box kd-meter-warm">
          <div class="kd-meter-head">
            <span style="color:#fde047;" data-sh="register">REGISTER · 0g</span>
            <span class="kd-combo-pill" data-sh="combo">×1.0</span>
          </div>
          <div class="kd-row kd-sushi-meta-row" style="font-size:11px;color:#fef3c7;">
            <span data-sh="sales">Sales 0g</span>
            <span style="color:#86efac;" data-sh="tips">Tips +0g</span>
            <span data-sh="dishes">Dishes 0</span>
          </div>
          <div class="kd-row kd-sushi-meta-row" style="font-size:11px;color:#d6d3d1;margin-top:3px;">
            <span data-sh="drinks">Drinks 0</span>
            <span class="kd-tray-label" data-sh="tray">Tray: Empty</span>
          </div>
        </div>
        <div class="kd-chip-group kd-sushi-util-btns">
          <button type="button" class="kd-btn kd-btn-sm" data-action="toggle_mute" data-sh="mute-btn" title="Toggle Audio">${
            touchActive ? (muted ? "Muted" : "Sound") : muted ? "Audio: OFF" : "Audio: ON"
          }</button>
          <button type="button" class="kd-btn kd-btn-sm" data-action="ack_summary">${touchActive ? "Close" : "Close Early"}</button>
          <button type="button" class="kd-btn kd-btn-sm kd-mobile-pause-btn" data-action="resume" aria-label="Pause Service">❚❚</button>
        </div>
      </div>

      <div class="kd-hud-bc kd-hud-bc-sushi">
        <div class="kd-qte-card kd-qte-warm kd-qte-wide"${touchActive ? " data-touch-prompt-act" : ""} data-sh="pour-card" hidden>
          <div class="kd-qte-title" data-sh="pour-title"></div>
          <div class="kd-pour-track" data-qte-drink="green_tea" data-sh="pour-track">
            <div class="kd-pour-good" data-sh="pour-good"></div>
            <div class="kd-pour-sweet" data-sh="pour-sweet"></div>
            <div class="kd-pour-fill" data-sh="pour-fill" style="width:0%;"></div>
            <div class="kd-pour-foam" data-sh="pour-foam" style="position:absolute;top:0;bottom:0;left:0%;width:0%;background:#fefce8;opacity:0.95;border-radius:0 4px 4px 0;" hidden></div>
          </div>
          <div style="font-size:11px;color:#fef3c7;margin-top:5px;" data-sh="pour-hint"></div>
          <button type="button" class="kd-btn kd-btn-primary kd-qte-touch-btn" data-touch-prompt-act data-sh="pour-touch-btn" hidden>HOLD — Pour</button>
        </div>

        <div class="kd-qte-card kd-qte-warm kd-qte-wide" data-qte-wasabi="active" data-sh="wasabi-card" hidden>
          <div class="kd-qte-title" data-sh="wasabi-qte-title"></div>
          <div class="kd-bar-track" style="height:14px;">
            <div class="kd-bar-fill kd-bar-wasabi" data-sh="wasabi-qte-fill" style="width:0%;"></div>
          </div>
          <div style="font-size:12px;color:#dcfce7;margin-top:6px;font-weight:700;" data-sh="wasabi-qte-hint"></div>
          <div class="kd-qte-touch-row" data-sh="wasabi-touch-row" hidden>
            <button type="button" class="kd-btn kd-qte-touch-btn" data-touch-grate="up" data-sh="wasabi-touch-up">▲ GRATE UP</button>
            <button type="button" class="kd-btn kd-qte-touch-btn" data-touch-grate="down" data-sh="wasabi-touch-down">▼ GRATE DOWN</button>
          </div>
        </div>

        <div class="kd-stack" style="gap:6px;align-items:center;" data-sh="prompts-wrap">
          <div class="kd-prompt-pill kd-prompt-danger" data-sh="wasabi-empty" hidden>⚠ WASABI EMPTY — HEAD FAR LEFT TO GRATE!</div>
          ${promptNode}
          <div class="kd-station-hint" data-sh="prompt-hint" hidden></div>
        </div>
      </div>

      <div class="kd-toast-stack" data-sh="toast-stack" hidden>
        <div class="kd-toast" data-sh="toast-0" hidden></div>
        <div class="kd-toast" data-sh="toast-1" hidden></div>
        <div class="kd-toast" data-sh="toast-2" hidden></div>
        <div class="kd-toast" data-sh="toast-3" hidden></div>
      </div>
      ${pauseHtml}
      <div class="kd-fps" data-sh="fps" hidden></div>
    `;

    const q = <T extends Element>(key: string): T | null =>
      this.layerEl.querySelector<T>(`[data-sh="${key}"]`);
    this.sushiRefs = {
      touchActive,
      clockBoxEl: q<HTMLElement>("clock-box"),
      clockTitleEl: q<HTMLElement>("clock-title"),
      clockValEl: q<HTMLElement>("clock-val"),
      clockFillEl: q<HTMLElement>("clock-fill"),
      wasabiValEl: q<HTMLElement>("wasabi-val"),
      wasabiFillEl: q<HTMLElement>("wasabi-fill"),
      stamLabelEl: q<HTMLElement>("stam-label"),
      stamValEl: q<HTMLElement>("stam-val"),
      stamFillEl: q<HTMLElement>("stam-fill"),
      registerEl: q<HTMLElement>("register"),
      comboEl: q<HTMLElement>("combo"),
      salesEl: q<HTMLElement>("sales"),
      tipsEl: q<HTMLElement>("tips"),
      dishesEl: q<HTMLElement>("dishes"),
      drinksEl: q<HTMLElement>("drinks"),
      trayEl: q<HTMLElement>("tray"),
      muteBtnEl: q<HTMLButtonElement>("mute-btn"),
      pourCardEl: q<HTMLElement>("pour-card"),
      pourTitleEl: q<HTMLElement>("pour-title"),
      pourTrackEl: q<HTMLElement>("pour-track"),
      pourGoodEl: q<HTMLElement>("pour-good"),
      pourSweetEl: q<HTMLElement>("pour-sweet"),
      pourFillEl: q<HTMLElement>("pour-fill"),
      pourFoamEl: q<HTMLElement>("pour-foam"),
      pourHintEl: q<HTMLElement>("pour-hint"),
      pourTouchBtn: q<HTMLButtonElement>("pour-touch-btn"),
      wasabiCardEl: q<HTMLElement>("wasabi-card"),
      wasabiQteTitleEl: q<HTMLElement>("wasabi-qte-title"),
      wasabiQteFillEl: q<HTMLElement>("wasabi-qte-fill"),
      wasabiQteHintEl: q<HTMLElement>("wasabi-qte-hint"),
      wasabiTouchRowEl: q<HTMLElement>("wasabi-touch-row"),
      wasabiTouchUpBtn: q<HTMLButtonElement>("wasabi-touch-up"),
      wasabiTouchDownBtn: q<HTMLButtonElement>("wasabi-touch-down"),
      promptsWrapEl: q<HTMLElement>("prompts-wrap"),
      wasabiEmptyEl: q<HTMLElement>("wasabi-empty"),
      promptInteractiveEl: q<HTMLElement>("prompt-act"),
      promptHintEl: q<HTMLElement>("prompt-hint"),
      toastStackEl: q<HTMLElement>("toast-stack"),
      toastItems: [
        q<HTMLElement>("toast-0"),
        q<HTMLElement>("toast-1"),
        q<HTMLElement>("toast-2"),
        q<HTMLElement>("toast-3"),
      ].filter((el): el is HTMLElement => el !== null),
      fpsEl: q<HTMLElement>("fps"),
    };
  }

  private patchSushiHud(
    state: SimState,
    su: NonNullable<SimState["sushi"]>,
    settings: RenderSettings,
    measuredFps: number,
    touchActive: boolean,
    muted: boolean,
  ): void {
    const r = this.sushiRefs;
    if (!r) return;

    const clockPct = Math.max(0, Math.min(100, (su.remainingTicks / Math.max(1, su.totalTicks)) * 100));
    const wasabiPct = Math.max(0, Math.min(100, (su.wasabiCharges / Math.max(1, su.maxWasabiCharges)) * 100));
    const wasabiCls = su.wasabiCharges <= 0 ? "urgent" : su.wasabiLowWarning ? "warn" : "";
    const stamPct = Math.max(0, Math.min(100, (su.server.stamina / Math.max(1, su.server.maxStamina)) * 100));
    const stamCls = su.server.moveMode === "exhausted" ? "urgent" : stamPct < 30 ? "warn" : "";
    const combo = computeServiceCombo(su);
    const waitingTea = su.customers.filter((c) => c.state === "waiting_drink").length;
    const trayText =
      su.server.tray.length > 0
        ? su.server.tray
            .map((item) =>
              item.kind === "drink"
                ? (DRINK_CATALOG[item.recipeOrDrinkId as "green_tea" | "draft_beer"]?.name ?? capitalize(item.recipeOrDrinkId))
                : (getRecipeById(item.recipeOrDrinkId)?.shortName ?? item.recipeOrDrinkId),
            )
            .join(" + ")
        : "Empty";

    setClassIfChanged(r.clockBoxEl, su.lastSpurtActive ? "kd-meter-box kd-meter-warm urgent" : "kd-meter-box kd-meter-warm");
    setTextIfChanged(r.clockTitleEl, su.lastSpurtActive ? "🔥 LAST SPURT" : `NIGHT ${state.day} SERVICE`);
    setTextIfChanged(r.clockValEl, formatClock(su.remainingTicks));
    setClassIfChanged(r.clockFillEl, su.lastSpurtActive ? "kd-bar-fill kd-bar-o2 urgent" : "kd-bar-fill kd-bar-clock");
    if (r.clockFillEl) {
      const w = `${clockPct.toFixed(1)}%`;
      if (r.clockFillEl.style.width !== w) r.clockFillEl.style.width = w;
    }

    setTextIfChanged(r.wasabiValEl, `${su.wasabiCharges}%`);
    setClassIfChanged(r.wasabiFillEl, wasabiCls ? `kd-bar-fill kd-bar-wasabi ${wasabiCls}` : "kd-bar-fill kd-bar-wasabi");
    if (r.wasabiFillEl) {
      const w = `${wasabiPct.toFixed(1)}%`;
      if (r.wasabiFillEl.style.width !== w) r.wasabiFillEl.style.width = w;
    }

    setTextIfChanged(r.stamLabelEl, su.server.moveMode === "exhausted" ? "TIRED" : "STAMINA");
    setTextIfChanged(r.stamValEl, `${Math.round(su.server.stamina)}%`);
    setClassIfChanged(r.stamFillEl, stamCls ? `kd-bar-fill kd-bar-o2 ${stamCls}` : "kd-bar-fill kd-bar-o2");
    if (r.stamFillEl) {
      const w = `${stamPct.toFixed(1)}%`;
      if (r.stamFillEl.style.width !== w) r.stamFillEl.style.width = w;
    }

    setTextIfChanged(r.registerEl, `REGISTER · ${su.revenueGold + su.tipsGold}g`);
    setTextIfChanged(r.comboEl, `×${combo.multiplier.toFixed(1)}`);
    setTextIfChanged(r.salesEl, `Sales ${su.revenueGold}g`);
    setTextIfChanged(r.tipsEl, `Tips +${su.tipsGold}g`);
    setTextIfChanged(r.dishesEl, `Dishes ${su.dishesServed}`);
    setTextIfChanged(r.drinksEl, `Drinks ${su.drinksServed}${su.perfectPours > 0 ? ` (${su.perfectPours}★)` : ""}`);
    setTextIfChanged(r.trayEl, `Tray: ${trayText}`);
    setTextIfChanged(
      r.muteBtnEl,
      touchActive ? (muted ? "Muted" : "Sound") : muted ? "Audio: OFF" : "Audio: ON",
    );

    let nextActCaption = "SERVE";
    if (su.activeQte?.kind === "pour_drink") {
      const isBeer = su.activeQte.drink === "draft_beer";
      nextActCaption = isBeer ? "HOLD TAP" : "HOLD POUR";
      const fillPct = Math.max(0, Math.min(100, su.activeQte.fillRatio * 100));
      const foamPct = Math.max(0, Math.min(100 - fillPct, su.activeQte.foamRatio * 100));
      const totalRatio = su.activeQte.fillRatio + su.activeQte.foamRatio;
      const foamOver = isBeer && (totalRatio > 1.0 || su.activeQte.foamRatio > TUNING.sushi.beerFoamOverLimit);
      const inSweet = isBeer
        ? !foamOver &&
          su.activeQte.fillRatio >= TUNING.sushi.beerSweetFillMin &&
          su.activeQte.fillRatio <= TUNING.sushi.beerSweetFillMax &&
          su.activeQte.foamRatio >= TUNING.sushi.beerSweetFoamMin &&
          su.activeQte.foamRatio <= TUNING.sushi.beerSweetFoamMax &&
          totalRatio >= 0.76 &&
          totalRatio <= 0.98
        : su.activeQte.fillRatio >= TUNING.sushi.pourSweetMin && su.activeQte.fillRatio <= TUNING.sushi.pourSweetMax;

      setHiddenIfChanged(r.pourCardEl, false);
      setHiddenIfChanged(r.wasabiCardEl, true);
      setHiddenIfChanged(r.promptsWrapEl, true);

      setTextIfChanged(
        r.pourTitleEl,
        isBeer
          ? `🍺 DRAFT BEER POUR · ${Math.round(fillPct)}% + ${Math.round(su.activeQte.foamRatio * 100)}% Foam${foamOver ? " · ⚠ FOAM OVER!" : ""}`
          : `🍵 GREEN TEA POUR · ${Math.round(fillPct)}%`,
      );
      setAttrIfChanged(r.pourTrackEl, "data-qte-drink", isBeer ? "draft_beer" : "green_tea");
      if (r.pourGoodEl) {
        r.pourGoodEl.style.left = isBeer ? "58%" : "";
        r.pourGoodEl.style.width = isBeer ? "40%" : "";
      }
      if (r.pourSweetEl) {
        r.pourSweetEl.style.left = isBeer ? "76%" : "";
        r.pourSweetEl.style.width = isBeer ? "22%" : "";
      }
      setClassIfChanged(r.pourFillEl, inSweet ? "kd-pour-fill sweet" : "kd-pour-fill");
      if (r.pourFillEl) {
        const w = `${fillPct.toFixed(1)}%`;
        if (r.pourFillEl.style.width !== w) r.pourFillEl.style.width = w;
        const bg = isBeer ? (foamOver ? "#ef4444" : "#f59e0b") : "";
        if (r.pourFillEl.style.background !== bg) r.pourFillEl.style.background = bg;
      }
      setHiddenIfChanged(r.pourFoamEl, !isBeer);
      if (isBeer && r.pourFoamEl) {
        const l = `${fillPct.toFixed(1)}%`;
        const w = `${foamPct.toFixed(1)}%`;
        const bg = foamOver ? "#fda4af" : "#fefce8";
        if (r.pourFoamEl.style.left !== l) r.pourFoamEl.style.left = l;
        if (r.pourFoamEl.style.width !== w) r.pourFoamEl.style.width = w;
        if (r.pourFoamEl.style.background !== bg) r.pourFoamEl.style.background = bg;
      }
      setTextIfChanged(
        r.pourHintEl,
        su.activeQte.released
          ? isBeer
            ? "Settling golden head onto tray…"
            : "Placing hot cup onto tray…"
          : isBeer
            ? touchActive
              ? "HOLD TO POUR DRAFT BEER — RELEASE FOR 60%–74% LIQUID + CREAMY HEAD (NO FOAM-OVER)!"
              : "HOLD SPACE / CLICK / S TO POUR BEER — RELEASE BEFORE FOAM-OVER (76%–98% TOTAL)!"
            : touchActive
              ? "HOLD BELOW OR SERVE TO POUR — RELEASE IN GREEN (72%–88%)!"
              : "HOLD SPACE / CLICK / S TO POUR — RELEASE IN GREEN (72%–88%)!",
      );
      setHiddenIfChanged(r.pourTouchBtn, !(touchActive && !su.activeQte.released));
      if (touchActive && !su.activeQte.released) {
        setTextIfChanged(r.pourTouchBtn, `HOLD — Pour ${isBeer ? "Draft Beer" : "Tea"}`);
      }
    } else if (su.activeQte?.kind === "grate_wasabi") {
      nextActCaption = "GRATE";
      const pct = Math.max(0, Math.min(100, su.activeQte.progress * 100));
      const expDir = su.activeQte.expectedDir ?? 1;
      const streak = su.activeQte.rhythmStreak ?? 0;

      setHiddenIfChanged(r.pourCardEl, true);
      setHiddenIfChanged(r.wasabiCardEl, false);
      setHiddenIfChanged(r.promptsWrapEl, true);

      setTextIfChanged(
        r.wasabiQteTitleEl,
        `🌿 WASABI GRATER · ${su.wasabiCharges}% / ${su.maxWasabiCharges}%${streak >= 2 ? ` · 🔥 RHYTHM ×${streak}` : ""}`,
      );
      if (r.wasabiQteFillEl) {
        const w = `${pct.toFixed(1)}%`;
        if (r.wasabiQteFillEl.style.width !== w) r.wasabiQteFillEl.style.width = w;
      }
      setTextIfChanged(
        r.wasabiQteHintEl,
        su.activeQte.completed
          ? "Fresh mound ready!"
          : touchActive
            ? `ALTERNATE STROKES: TAP ${expDir === 1 ? "▲ UP" : "▼ DOWN"}!`
            : `ALTERNATE W / S (OR ↑ / ↓) — NEXT STROKE: ${expDir === 1 ? "▲ W / UP" : "▼ S / DOWN"}`,
      );
      const showTouchGrate = touchActive && !su.activeQte.completed;
      setHiddenIfChanged(r.wasabiTouchRowEl, !showTouchGrate);
      if (showTouchGrate) {
        setClassIfChanged(r.wasabiTouchUpBtn, expDir === 1 ? "kd-btn kd-qte-touch-btn kd-btn-primary" : "kd-btn kd-qte-touch-btn");
        setClassIfChanged(r.wasabiTouchDownBtn, expDir === -1 ? "kd-btn kd-qte-touch-btn kd-btn-primary" : "kd-btn kd-qte-touch-btn");
      }
    } else {
      setHiddenIfChanged(r.pourCardEl, true);
      setHiddenIfChanged(r.wasabiCardEl, true);
      setHiddenIfChanged(r.promptsWrapEl, false);

      setHiddenIfChanged(r.wasabiEmptyEl, su.wasabiCharges > 0);
      const prompt = describeSushiContextPrompt(su);
      if (prompt) {
        if (prompt.kind === "hint") {
          setHiddenIfChanged(r.promptInteractiveEl, true);
          setHiddenIfChanged(r.promptHintEl, false);
          setTextIfChanged(r.promptHintEl, prompt.label);
        } else if (touchActive) {
          const mapped = formatTouchSushiPrompt(prompt.kind, prompt.label);
          nextActCaption = mapped.actCaption;
          setHiddenIfChanged(r.promptInteractiveEl, false);
          setHiddenIfChanged(r.promptHintEl, true);
          setTextIfChanged(r.promptInteractiveEl, mapped.label);
        } else {
          setHiddenIfChanged(r.promptInteractiveEl, false);
          setHiddenIfChanged(r.promptHintEl, true);
          setTextIfChanged(r.promptInteractiveEl, prompt.label);
        }
      } else {
        const staffNote =
          su.hallStaff.length + su.kitchenStaff.length > 0
            ? ` · Staff H${su.hallStaff.length}/K${su.kitchenStaff.length}`
            : "";
        setHiddenIfChanged(r.promptInteractiveEl, true);
        setHiddenIfChanged(r.promptHintEl, false);
        setTextIfChanged(
          r.promptHintEl,
          touchActive
            ? `Wasabi (Left) · Pass (${su.passPlates.length} ready) · Drinks (${waitingTea} waiting) · Seats 1–${su.seats.length}${staffNote}`
            : `Wasabi [Left] · Pass (${su.passPlates.length} ready) · Drinks (${waitingTea} waiting) · Seats 1–${su.seats.length}${staffNote} · Bus [Space]`,
        );
      }
    }

    if (this.touchActBtnEl && nextActCaption !== this.lastTouchActCaption) {
      this.lastTouchActCaption = nextActCaption;
      this.touchActBtnEl.textContent = nextActCaption;
    }

    setHiddenIfChanged(r.toastStackEl, this.toasts.length === 0);
    for (let i = 0; i < r.toastItems.length; i++) {
      const slot = r.toastItems[i]!;
      const toast = this.toasts[i];
      if (toast) {
        setHiddenIfChanged(slot, false);
        setTextIfChanged(slot, toast.text);
      } else {
        setHiddenIfChanged(slot, true);
      }
    }

    setHiddenIfChanged(r.fpsEl, !settings.showFpsOverlay);
    if (settings.showFpsOverlay) {
      setTextIfChanged(r.fpsEl, `${measuredFps} FPS · 50 Hz sim`);
    }
  }

  dispose(): void {
    this.layerEl.removeEventListener("pointerdown", this.handlePointerDown);
    this.layerEl.removeEventListener("click", this.handleClick);
    this.layerEl.removeEventListener("change", this.handleChange);
  }
}
