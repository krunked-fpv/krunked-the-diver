/**
 * Pure, DOM-free SFX cue router.
 *
 * The 50 Hz sim emits a compact vocabulary of canonical `sfx_cue` manifest keys
 * (several gadgets intentionally share generic keys such as `sfx_rank_up` or
 * `sfx_ui_confirm`). This router resolves each cue into a specific procedural
 * voice using the typed `SimEvent`s emitted in the same tick plus a
 * prev → next `SimState` diff — without ever touching `src/sim/`.
 *
 * Every routed cue keeps its original `manifestKey` so a decoded Custom Pack
 * buffer for that key always wins over the procedural variant.
 */
import type { CatchQualityStar, DrinkKind, SimEvent, SimState } from "../contracts/index.js";
import { TUNING } from "../data/tuning.js";

export type ProceduralCueId =
  // Harpoon & capture
  | "harpoon_fire"
  | "harpoon_hit"
  | "harpoon_deflect"
  | "harpoon_reel"
  | "qte_tick"
  | "catch_1"
  | "catch_2"
  | "catch_3"
  | "net_capture"
  // Weapon reports
  | "dart_rifle"
  | "coral_carbine"
  | "tranq_dart"
  | "net_gun"
  | "sniper_crack"
  | "knife_slash"
  | "sleep_chime"
  | "lightning_arc"
  | "poison_tick"
  // Diver movement & survival
  | "swim_kick"
  | "dash_burst"
  | "dash_bubbles"
  | "splash_enter"
  | "o2_refill"
  | "o2_warning"
  | "o2_urgent"
  | "pressure_creak"
  | "diver_hit"
  | "pickup"
  | "crate_unlock"
  | "zone_shift_down"
  | "zone_shift_up"
  | "overweight_clunk"
  // Gadgets, drone & charms
  | "salvage_drone"
  | "uv_flare"
  | "sonar_ping"
  | "o2_booster"
  | "prism_deflect"
  | "boss_trophy"
  // Night sushi bar
  | "service_gong"
  | "last_spurt_gong"
  | "order_chime"
  | "dish_ready"
  | "dish_serve"
  | "coin_tip"
  | "pour_good"
  | "pour_perfect_tea"
  | "pour_perfect_beer"
  | "pour_bad"
  | "wasabi_grate"
  | "wasabi_scrape_miss"
  | "wasabi_low"
  | "table_clean"
  | "customer_angry"
  | "customer_enter"
  | "stamina_exhaust"
  | "rank_fanfare"
  | "recipe_fanfare"
  // Boat & UI
  | "upgrade_buy"
  | "ui_move"
  | "ui_confirm"
  | "ui_cancel"
  | "generic";

export interface RoutedCue {
  /** Canonical AUDIO_MANIFEST key whose Custom Pack buffer overrides this cue (`null` = procedural-only accent). */
  readonly manifestKey: string | null;
  readonly cue: ProceduralCueId;
  /** 0..1 linear gain from the sim event. */
  readonly gain: number;
  /** Cue-specific variant parameter (harpoon charge ratio, wasabi stroke direction, ...). */
  readonly param: number;
}

const GADGET_IDS = new Set(["uv_flare", "sonar_ping", "o2_booster"]);

export type GadgetUseId = "uv_flare" | "sonar_ping" | "o2_booster";

/** Detects a one-shot dive gadget activation from a prev → next state diff. */
export function detectGadgetUse(prev: SimState | undefined, next: SimState | undefined): GadgetUseId | null {
  const a = prev?.dive?.reserveFirearm;
  if (!a || !GADGET_IDS.has(a.weaponId)) return null;
  const b = next?.dive?.reserveFirearm ?? null;
  if (b && b.weaponId !== a.weaponId) return null;
  const used = b ? b.ammoInMag < a.ammoInMag : a.ammoInMag === 1 && next?.phase === "dive";
  return used ? (a.weaponId as GadgetUseId) : null;
}

/** Detects a Prism Carapace charm absorbing a hit (shield cooldown re-armed this tick). */
export function detectPrismAbsorb(prev: SimState | undefined, next: SimState | undefined): boolean {
  const a = prev?.dive?.diver.shieldCooldownTicks ?? 0;
  const b = next?.dive?.diver.shieldCooldownTicks ?? 0;
  return b > a && b > 1;
}

/** Harpoon charge ratio (0..1) held on the tick before release. */
export function harpoonChargeRatio(state: SimState | undefined): number {
  const h = state?.dive?.harpoon;
  if (!h || h.phase !== "ready") return 0;
  const max = TUNING.harpoon.maxChargeSec > 0 ? TUNING.harpoon.maxChargeSec : 1;
  const r = h.phaseTimerSec / max;
  return Number.isFinite(r) ? Math.max(0, Math.min(1, r)) : 0;
}

function clampGain(v: number | undefined): number {
  const g = v ?? 1;
  if (!Number.isFinite(g)) return 0;
  return g < 0 ? 0 : g > 1 ? 1 : g;
}

const ZONE_ORDER: Readonly<Record<string, number>> = {
  reef_shallows: 0,
  night_reef: 0,
  twilight_kelp: 1,
  frost_passage: 1,
  abyssal_depths: 2,
  glacial_basin: 2,
  thermal_vents: 3,
};

interface BatchContext {
  captureStar: CatchQualityStar | 0;
  firearmWeaponId: string | null;
  pouredDrink: DrinkKind | null;
  pressureDamage: boolean;
  urgentO2: boolean;
  zoneDelta: number;
  lastSpurt: boolean;
  reputationUp: boolean;
  recipeResearched: boolean;
  goodPour: boolean;
}

function scanBatch(events: readonly SimEvent[], prev: SimState | undefined): BatchContext {
  const ctx: BatchContext = {
    captureStar: 0,
    firearmWeaponId: null,
    pouredDrink: null,
    pressureDamage: false,
    urgentO2: false,
    zoneDelta: 0,
    lastSpurt: false,
    reputationUp: false,
    recipeResearched: false,
    goodPour: false,
  };
  for (const ev of events) {
    switch (ev.type) {
      case "creature_captured":
        if (ev.starRank > ctx.captureStar) ctx.captureStar = ev.starRank;
        break;
      case "firearm_fired":
        ctx.firearmWeaponId = ev.weaponId;
        break;
      case "drink_poured":
        ctx.pouredDrink = ev.drink;
        if (ev.grade === "good") ctx.goodPour = true;
        break;
      case "diver_damaged":
        if (ev.cause === "pressure") ctx.pressureDamage = true;
        break;
      case "oxygen_warning":
        if (ev.level === "urgent") ctx.urgentO2 = true;
        break;
      case "zone_changed": {
        const from = ZONE_ORDER[prev?.dive?.currentZone ?? "reef_shallows"] ?? 0;
        const to = ZONE_ORDER[ev.zone] ?? 0;
        ctx.zoneDelta = to - from || 1;
        break;
      }
      case "service_last_spurt":
        ctx.lastSpurt = true;
        break;
      case "reputation_ranked_up":
        ctx.reputationUp = true;
        break;
      case "recipe_updated":
        if (ev.researched) ctx.recipeResearched = true;
        break;
      default:
        break;
    }
  }
  return ctx;
}

function activeDrink(prev: SimState | undefined, next: SimState | undefined): DrinkKind | null {
  const q = next?.sushi?.activeQte ?? prev?.sushi?.activeQte ?? null;
  return q && q.kind === "pour_drink" ? q.drink : null;
}

/** Stroke direction (+1 / -1) of the wasabi grate that just landed (the sim flips `expectedDir` after a stroke). */
function wasabiStroke(next: SimState | undefined): { dir: number; streak: number } {
  const q = next?.sushi?.activeQte;
  if (!q || q.kind !== "grate_wasabi") return { dir: 1, streak: 0 };
  const expected = q.expectedDir ?? 1;
  return { dir: expected === 1 ? -1 : 1, streak: q.rhythmStreak ?? 0 };
}

function inDive(prev: SimState | undefined, next: SimState | undefined): boolean {
  return next?.phase === "dive" || prev?.phase === "dive";
}

/**
 * Resolves a tick's events into concrete procedural cue voices.
 *
 * `prev` / `next` are optional: without them every cue maps to its canonical default voice.
 */
export function resolveAudioCues(
  events: readonly SimEvent[],
  next?: SimState,
  prev?: SimState,
): RoutedCue[] {
  const out: RoutedCue[] = [];
  if (events.length === 0) return out;
  const batch = scanBatch(events, prev);
  const gadget = detectGadgetUse(prev, next);
  const prism = detectPrismAbsorb(prev, next);
  const diving = inDive(prev, next);

  for (const ev of events) {
    if (ev.type !== "sfx_cue") continue;
    const key = ev.key;
    const gain = clampGain(ev.gain);
    const push = (cue: ProceduralCueId, param = 0): void => {
      out.push({ manifestKey: key, cue, gain, param });
    };
    switch (key) {
      case "sfx_harpoon_fire":
        push("harpoon_fire", harpoonChargeRatio(prev));
        break;
      case "sfx_harpoon_hit":
        push("harpoon_hit");
        break;
      case "sfx_harpoon_deflect":
        push(prism ? "prism_deflect" : "harpoon_deflect");
        break;
      case "sfx_harpoon_reel":
        push("harpoon_reel");
        break;
      case "sfx_qte_tick":
        push("qte_tick");
        break;
      case "sfx_catch_confirm":
        if (batch.captureStar === 3) push("catch_3");
        else if (batch.captureStar === 2) push("catch_2");
        else if (batch.captureStar === 1) push("catch_1");
        else push(diving ? "net_capture" : "catch_1");
        break;
      case "sfx_firearm_shot":
        push(batch.firearmWeaponId === "coral_carbine" ? "coral_carbine" : "dart_rifle");
        break;
      case "sfx_tranq_shot":
        push("tranq_dart");
        break;
      case "sfx_net_shot":
        push("net_gun");
        break;
      case "sfx_sniper_shot":
        push("sniper_crack");
        break;
      case "sfx_knife_slash":
        push("knife_slash");
        break;
      case "sfx_sleep_proc":
        push("sleep_chime");
        break;
      case "sfx_lightning_arc":
        push("lightning_arc");
        break;
      case "sfx_poison_tick":
        push("poison_tick");
        break;
      case "sfx_swim_kick":
        push("swim_kick");
        break;
      case "sfx_dash_burst":
        push(gain < 0.6 ? "dash_bubbles" : "dash_burst");
        break;
      case "sfx_splash_enter":
        push("splash_enter");
        break;
      case "sfx_o2_refill":
        push(gadget === "o2_booster" ? "o2_booster" : "o2_refill");
        break;
      case "sfx_o2_warning":
        if (batch.pressureDamage) push("pressure_creak");
        else if (batch.urgentO2) push("o2_urgent");
        else push("o2_warning");
        break;
      case "sfx_diver_hit":
        push("diver_hit");
        break;
      case "sfx_pickup":
        push("pickup");
        break;
      case "sfx_drone_launch":
        push("salvage_drone");
        break;
      case "sfx_rank_up":
        if (diving) push(gadget === "uv_flare" ? "uv_flare" : "boss_trophy");
        else if (batch.recipeResearched && !batch.reputationUp) push("recipe_fanfare");
        else push("rank_fanfare");
        break;
      case "sfx_ui_confirm":
        if (diving && gadget === "sonar_ping") push("sonar_ping");
        else if (batch.goodPour) push("pour_good");
        else push("ui_confirm");
        break;
      case "sfx_ui_move":
        if (batch.zoneDelta !== 0) push(batch.zoneDelta > 0 ? "zone_shift_down" : "zone_shift_up");
        else if (next?.sushi?.activeQte?.kind === "grate_wasabi") push("wasabi_scrape_miss");
        else push("ui_move");
        break;
      case "sfx_ui_cancel":
        push("ui_cancel");
        break;
      case "sfx_upgrade_buy":
        push(diving ? "crate_unlock" : "upgrade_buy");
        break;
      case "sfx_service_gong":
        push(batch.lastSpurt ? "last_spurt_gong" : "service_gong");
        break;
      case "sfx_order_chime":
        push("order_chime");
        break;
      case "sfx_dish_ready":
        push("dish_ready");
        break;
      case "sfx_dish_serve":
        push("dish_serve");
        break;
      case "sfx_coin_tip":
        push("coin_tip");
        break;
      case "sfx_pour_perfect":
        push((batch.pouredDrink ?? activeDrink(prev, next)) === "draft_beer" ? "pour_perfect_beer" : "pour_perfect_tea");
        break;
      case "sfx_pour_bad":
        push("pour_bad");
        break;
      case "sfx_wasabi_grate": {
        const stroke = wasabiStroke(next);
        push("wasabi_grate", stroke.dir * (1 + Math.min(8, stroke.streak)));
        break;
      }
      case "sfx_wasabi_low":
        push("wasabi_low");
        break;
      case "sfx_table_clean":
        push("table_clean");
        break;
      case "sfx_customer_angry":
        push("customer_angry");
        break;
      case "sfx_stamina_exhaust":
        push("stamina_exhaust");
        break;
      default:
        push("generic");
        break;
    }
  }

  // Semantic accents for typed events that carry no dedicated sfx_cue of their own
  for (const ev of events) {
    if (ev.type === "customer_entered") {
      out.push({ manifestKey: null, cue: "customer_enter", gain: 0.5, param: ev.tierLevel });
    } else if (ev.type === "overweight_changed") {
      const before = prev?.dive?.diver.overweightTier ?? 0;
      if (ev.tier > before) out.push({ manifestKey: null, cue: "overweight_clunk", gain: 0.7, param: ev.tier });
    }
  }
  return out;
}
