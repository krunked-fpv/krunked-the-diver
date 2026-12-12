/**
 * Frozen Wave 0 domain contracts for Krunked the Diver.
 *
 * STRICT PURITY RULE:
 * - Zero DOM, WebGL, Canvas, WebAudio, browser-global, or Node.js imports.
 * - All simulation state is plain JSON-serializable data so FNV-1a hashing,
 *   deterministic replay, save persistence, and headless soak runs share one
 *   canonical schema.
 */

export const CONTRACT_VERSION = 1 as const;
export const SAVE_SCHEMA_VERSION = 1 as const;
export const SAVE_STORAGE_KEY = "krunked_the_diver_save_v1" as const;
export const DEBUG_BRIDGE_GLOBAL_KEY = "__KRUNKED_DEBUG__" as const;
export const QA_BRIDGE_GLOBAL_KEY = "__KRUNKED_QA__" as const;

/** Fixed simulation cadence matching the 0.02 s nominal physics timestep. */
export const SIM_TICK_HZ = 50 as const;
export const SIM_FIXED_DT = 1 / SIM_TICK_HZ;
export const SIM_MAX_FRAME_DT = 0.066;

/** Canonical evening service lengths in seconds (and fixed 50 Hz ticks). */
export const SERVICE_DURATION_SEC = 90 as const;
export const NIGHT_DIVE_PENALTY_SEC = 36 as const;
export const SERVICE_AFTER_NIGHT_DIVE_SEC =
  SERVICE_DURATION_SEC - NIGHT_DIVE_PENALTY_SEC;
export const SERVICE_LAST_SPURT_RATIO = 0.142 as const;
export const MAX_SERVICE_SEATS = 14 as const;

export type TargetFps = 30 | 60 | 90 | 120;
export type AssetPackMode = "builtin" | "custom";
export type ColorblindPalette = "none" | "deuteranopia" | "protanopia" | "tritanopia";
export type PixelScaleOption = "auto" | 1 | 2 | 3 | 4;

export type GamePhase =
  | "title"
  | "boat"
  | "dive"
  | "dive_summary"
  | "sushi_prep"
  | "sushi_service"
  | "night_summary"
  | "gameover";

export type TimeOfDay = "morning" | "afternoon" | "evening";
export type WeatherKind = "sunny" | "rain" | "heavy_rain" | "fog";

export type DepthZoneId =
  | "reef_shallows"
  | "twilight_kelp"
  | "abyssal_depths"
  | "frost_passage"
  | "glacial_basin"
  | "thermal_vents"
  | "night_reef";

export type CatchQualityStar = 1 | 2 | 3;
export type PressureTier = "safe" | "warning" | "danger" | "limit";
export type OxygenWarningLevel = "none" | "low" | "urgent";
export type OverweightTier = 0 | 1 | 2;
export type ReputationRank =
  | "coal"
  | "bronze"
  | "silver"
  | "gold"
  | "platinum"
  | "diamond";

export type HarpoonTipKind = "steel" | "shock" | "flame" | "poison" | "tranq";
export type WeaponSlot = "harpoon" | "firearm" | "knife";
export type DiverActionState =
  | "idle"
  | "swim"
  | "dash"
  | "aim"
  | "harpoon_cast"
  | "harpoon_struggle"
  | "knife_slash"
  | "carving"
  | "surfacing"
  | "hitstun"
  | "blackout";

export type DiveExitReason =
  | "active"
  | "surfaced"
  | "escape_pod"
  | "oxygen_depleted";

export type HarpoonFlightPhase =
  | "ready"
  | "extending"
  | "hooked"
  | "struggle"
  | "reeling"
  | "deflected"
  | "retracting";

export type HarpoonQteKind = "tap" | "alternate_lr" | "timing_bar";

export interface HarpoonStruggleQte {
  readonly kind: HarpoonQteKind;
  readonly targetCreatureId: number;
  readonly gauge: number;
  readonly maxGauge: number;
  readonly drainPerSec: number;
  readonly pointerPos: number;
  readonly pointerDir: 1 | -1;
  readonly expectedSide: -1 | 1;
  readonly elapsedTicks: number;
}

export interface HarpoonState {
  readonly phase: HarpoonFlightPhase;
  readonly tip: HarpoonTipKind;
  readonly tipX: number;
  readonly tipY: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly lengthUnits: number;
  readonly maxRangeUnits: number;
  readonly damage: number;
  readonly hookedCreatureId: number | null;
  readonly phaseTimerSec: number;
  readonly struggle: HarpoonStruggleQte | null;
}

export interface EquippedFirearmState {
  readonly weaponId: string;
  readonly tier: number;
  readonly ammoInMag: number;
  readonly magCapacity: number;
  readonly reserveAmmo: number;
  readonly cooldownTicks: number;
  readonly reloadTicks: number;
}

export interface DiveLootItem {
  readonly uid: number;
  readonly kind: "fish_whole" | "fillet" | "material" | "relic" | "roe";
  readonly itemId: string;
  readonly speciesId: string | null;
  readonly quantity: number;
  readonly unitWeightKg: number;
  readonly starRank: CatchQualityStar;
  readonly keptOnRescue?: boolean;
  readonly droneExtracted?: boolean;
}

export type CreatureBehavior =
  | "passive_school"
  | "passive_wander"
  | "skittish"
  | "territorial"
  | "aggressive_pursuit"
  | "ambush"
  | "armored"
  | "boss";

export type CreatureAiState =
  | "patrol"
  | "flee"
  | "telegraph"
  | "charge"
  | "bite_cooldown"
  | "hooked"
  | "stunned"
  | "sleeping"
  | "netted"
  | "carvable"
  | "dead";

export interface DiveCreature {
  readonly id: number;
  readonly speciesId: string;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly facing: 1 | -1;
  readonly radius: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly behavior: CreatureBehavior;
  readonly aiState: CreatureAiState;
  readonly stateTicks: number;
  readonly aggroTargetActive: boolean;
  readonly sleepGauge: number;
  readonly sleepMaxGauge: number;
  readonly stunTicks: number;
  readonly shockTicks: number;
  readonly poisonTicks?: number;
  readonly burnTicks?: number;
  readonly carvesRemaining: number;
  readonly potentialStar: CatchQualityStar;
  readonly patrolOriginX: number;
  readonly patrolOriginY: number;
  readonly weightKg: number;
}

export interface DiveProjectile {
  readonly id: number;
  readonly owner: "diver" | "creature";
  readonly kind: "dart" | "bullet" | "pellet" | "net" | "tranq" | "spine" | "shockwave";
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly radius: number;
  readonly damage: number;
  readonly remainingTicks: number;
  readonly pierceLeft: number;
  readonly statusKind: "none" | "tranq" | "shock" | "poison" | "flame" | "net";
  readonly statusValue: number;
}

export interface DivePickup {
  readonly id: number;
  readonly kind: "o2_tank" | "ammo_box" | "harpoon_tip" | "weapon_crate" | "material" | "fillet" | "gold_cache";
  readonly itemId: string;
  readonly amount: number;
  readonly x: number;
  readonly y: number;
  readonly collected: boolean;
}

export interface DiveOxygenNode {
  readonly id: number;
  readonly kind: "clam" | "shell_tank" | "bubble_vent";
  readonly x: number;
  readonly y: number;
  readonly refillAmount: number;
  readonly cooldownTicks: number;
}

export interface DiveEscapePod {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly activated: boolean;
  readonly holdProgressSec: number;
}

export interface DiveCurrentZone {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly forceX: number;
  readonly forceY: number;
}

export interface DiverEntityState {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly radius: number;
  readonly facing: 1 | -1;
  readonly aimAngleRad: number;
  readonly action: DiverActionState;
  readonly actionTicks: number;
  readonly dashActive: boolean;
  readonly hitFreezeTicks: number;
  readonly invulnTicks: number;
  readonly surfaceHoldSec: number;
  readonly oxygen: number;
  readonly maxOxygen: number;
  readonly safeDepthMeters: number;
  readonly pressureTier: PressureTier;
  readonly pressureTickAccumSec: number;
  readonly warningLevel: OxygenWarningLevel;
  readonly weightKg: number;
  readonly cargoCapacityKg: number;
  readonly overweightLimitKg: number;
  readonly overweightTier: OverweightTier;
  readonly dodgeBurstTicks?: number;
  readonly dodgeCooldownTicks?: number;
  readonly shieldCooldownTicks?: number;
}

export interface DiveState {
  readonly layoutSeed: number;
  readonly isNightDive: boolean;
  readonly elapsedTicks: number;
  readonly worldWidthUnits: number;
  readonly worldMaxDepthMeters: number;
  readonly depthMeters: number;
  readonly maxDepthReachedMeters: number;
  readonly currentZone: DepthZoneId;
  readonly diver: DiverEntityState;
  readonly activeSlot: WeaponSlot;
  readonly harpoon: HarpoonState;
  readonly knifeCooldownTicks: number;
  readonly primaryFirearm: EquippedFirearmState | null;
  readonly reserveFirearm: EquippedFirearmState | null;
  readonly bag: readonly DiveLootItem[];
  readonly droneExtractionsRemaining: number;
  readonly creatures: readonly DiveCreature[];
  readonly projectiles: readonly DiveProjectile[];
  readonly pickups: readonly DivePickup[];
  readonly oxygenNodes: readonly DiveOxygenNode[];
  readonly escapePods: readonly DiveEscapePod[];
  readonly currentZones: readonly DiveCurrentZone[];
  readonly nextEntityId: number;
  readonly catchesCount: number;
  readonly killsCount: number;
  readonly exitReason: DiveExitReason;
}

export interface DiveSummary {
  readonly day: number;
  readonly timeOfDay: TimeOfDay;
  readonly exitReason: DiveExitReason;
  readonly durationSec: number;
  readonly maxDepthMeters: number;
  readonly totalWeightKg: number;
  readonly catchesCount: number;
  readonly killsCount: number;
  readonly securedItems: readonly DiveLootItem[];
  readonly lostItemCount: number;
  readonly droneExtractedCount: number;
  readonly goldFound: number;
}

export type ServerMoveMode = "idle" | "walk" | "sprint" | "exhausted";
export type DrinkKind = "green_tea" | "draft_beer";
export type PourGrade = "bad" | "good" | "perfect";

export interface TrayItem {
  readonly kind: "dish" | "drink";
  readonly recipeOrDrinkId: string;
  readonly taste: number;
  readonly priceGold: number;
  readonly pourGrade?: PourGrade;
}

export type ActiveServiceQte =
  | {
      readonly kind: "pour_drink";
      readonly seatIndex: number;
      readonly customerId: number;
      readonly drink: DrinkKind;
      readonly fillRatio: number;
      readonly foamRatio: number;
      readonly pouring: boolean;
      readonly released: boolean;
      readonly settleElapsedSec: number;
      readonly totalElapsedSec: number;
      readonly maxAutoCheckSec: number;
      readonly preCheckDelaySec: number;
    }
  | {
      readonly kind: "grate_wasabi";
      readonly progress: number;
      readonly stepCooldownSec: number;
      readonly chargesAdded: number;
      readonly completed: boolean;
      readonly exitDelaySec: number;
      readonly expectedDir?: 1 | -1;
      readonly rhythmStreak?: number;
      readonly cadenceSec?: number;
    };

export interface MenuSlotEntry {
  readonly slotIndex: number;
  readonly recipeId: string | null;
  readonly stockedServings: number;
  readonly soldServings: number;
  readonly autoSupply: boolean;
  readonly unitPriceGold: number;
  readonly tasteValue: number;
}

export interface CookingSlot {
  readonly slotIndex: number;
  readonly recipeId: string | null;
  readonly targetCustomerId: number | null;
  readonly progressSec: number;
  readonly durationSec: number;
  readonly chefId: string | null;
  readonly ready: boolean;
}

export interface PlatedDish {
  readonly id: number;
  readonly recipeId: string;
  readonly targetCustomerId: number;
  readonly taste: number;
  readonly priceGold: number;
  readonly freshTicksRemaining: number;
}

export interface ServiceSeat {
  readonly seatIndex: number;
  readonly x: number;
  readonly locked: boolean;
  readonly occupantId: number | null;
  readonly hasTrash: boolean;
  readonly cleanProgressSec: number;
}

export type CustomerState =
  | "entering"
  | "seated_preorder"
  | "waiting_drink"
  | "ordering"
  | "waiting_food"
  | "eating"
  | "leaving_happy"
  | "leaving_angry";

export interface ServiceCustomer {
  readonly id: number;
  readonly archetypeId: string;
  readonly tierLevel: number;
  readonly seatIndex: number;
  readonly x: number;
  readonly state: CustomerState;
  readonly stateTimerSec: number;
  readonly maxWaitSec: number;
  readonly angerTimerSec: number;
  readonly maxAngerSec: number;
  readonly wantsDrink: DrinkKind | null;
  readonly drinkServedGrade: PourGrade | null;
  readonly orderedRecipeId: string | null;
  readonly likesRollReady: boolean;
  readonly satisfaction: number;
  readonly isPartyGuest: boolean;
}

export interface ActiveStaffMember {
  readonly staffId: string;
  readonly role: "hall" | "kitchen";
  readonly x: number;
  readonly task: "idle" | "cook" | "deliver" | "pour_drink" | "clean" | "grate_wasabi";
  readonly taskTargetId: number | null;
  readonly taskTimerSec: number;
  readonly carrying: TrayItem | null;
}

export interface ServerEntityState {
  readonly x: number;
  readonly vx: number;
  readonly facing: 1 | -1;
  readonly moveMode: ServerMoveMode;
  readonly stamina: number;
  readonly maxStamina: number;
  readonly exhaustedTimerSec: number;
  readonly tray: readonly TrayItem[];
  readonly maxTraySlots: number;
  readonly cleaningSeatIndex: number | null;
  readonly trashHoldSec: number;
}

export interface SushiServiceState {
  readonly isOpen: boolean;
  readonly elapsedTicks: number;
  readonly totalTicks: number;
  readonly remainingTicks: number;
  readonly lastSpurtActive: boolean;
  readonly counterWidthUnits: number;
  readonly kitchenPassX: number;
  readonly wasabiStationX: number;
  readonly drinkStationX: number;
  readonly trashBinX: number;
  readonly server: ServerEntityState;
  readonly wasabiCharges: number;
  readonly maxWasabiCharges: number;
  readonly wasabiGrindAmount: number;
  readonly wasabiLowWarning: boolean;
  readonly activeQte: ActiveServiceQte | null;
  readonly menu: readonly MenuSlotEntry[];
  readonly cookingSlots: readonly CookingSlot[];
  readonly passPlates: readonly PlatedDish[];
  readonly seats: readonly ServiceSeat[];
  readonly customers: readonly ServiceCustomer[];
  readonly hallStaff: readonly ActiveStaffMember[];
  readonly kitchenStaff: readonly ActiveStaffMember[];
  readonly spawnCooldownSec: number;
  readonly nextEntityId: number;
  readonly revenueGold: number;
  readonly tipsGold: number;
  readonly operatingExpenseGold: number;
  readonly staffWagesGold: number;
  readonly dishesServed: number;
  readonly dishesWasted: number;
  readonly drinksServed: number;
  readonly perfectPours: number;
  readonly tablesCleaned: number;
  readonly customersSatisfied: number;
  readonly customersWalkedOut: number;
  readonly likesEarned: number;
  readonly bestDishGold: number;
}

export interface NightSummary {
  readonly day: number;
  readonly revenueGold: number;
  readonly tipsGold: number;
  readonly operatingExpenseGold: number;
  readonly staffWagesGold: number;
  readonly netProfitGold: number;
  readonly dishesServed: number;
  readonly dishesWasted: number;
  readonly drinksServed: number;
  readonly perfectPours: number;
  readonly customersSatisfied: number;
  readonly customersWalkedOut: number;
  readonly likesEarned: number;
  readonly rankBefore: ReputationRank;
  readonly rankAfter: ReputationRank;
  readonly bestDishGold: number;
}

export type GearUpgradeKey =
  | "o2TankLevel"
  | "divingSuitLevel"
  | "cargoBoxLevel"
  | "harpoonLevel"
  | "knifeLevel"
  | "salvageDroneLevel";

export interface GearLevels {
  readonly o2TankLevel: number;
  readonly divingSuitLevel: number;
  readonly cargoBoxLevel: number;
  readonly harpoonLevel: number;
  readonly knifeLevel: number;
  readonly salvageDroneLevel: number;
  readonly ownedFirearmIds: readonly string[];
  readonly equippedFirearmId: string | null;
  readonly weaponBlueprints: Readonly<Record<string, number>>;
}

export interface RecipeProgress {
  readonly recipeId: string;
  readonly unlocked: boolean;
  readonly level: number;
  readonly timesServed: number;
}

export type StaffAssignment = "unassigned" | "hall" | "kitchen" | "dispatch";

export interface StaffRosterEntry {
  readonly staffId: string;
  readonly level: number;
  readonly assignment: StaffAssignment;
  readonly dispatchDaysRemaining: number;
}

export interface SpeciesDiscoveryRecord {
  readonly caughtCount: number;
  readonly bestStar: CatchQualityStar;
  readonly heaviestKg: number;
}

export interface ReputationState {
  readonly rank: ReputationRank;
  readonly likes: number;
  readonly highestDishTaste: number;
  readonly researchedRecipeCount: number;
  readonly bestNightRevenueGold: number;
}

export interface LifetimeStats {
  readonly totalDives: number;
  readonly failedDives: number;
  readonly totalNightsServed: number;
  readonly totalFishCaught: number;
  readonly totalDishesServed: number;
  readonly totalGoldEarned: number;
  readonly deepestMeters: number;
}

export interface MetaState {
  readonly gold: number;
  readonly pearlTokens: number;
  readonly pantry: Readonly<Record<string, number>>;
  readonly recipes: readonly RecipeProgress[];
  readonly gear: GearLevels;
  readonly staff: readonly StaffRosterEntry[];
  readonly recruitCandidates: readonly string[];
  readonly discoveredSpecies: Readonly<Record<string, SpeciesDiscoveryRecord>>;
  readonly reputation: ReputationState;
  readonly lifetime: LifetimeStats;
  readonly lastDiveSummary: DiveSummary | null;
  readonly lastNightSummary: NightSummary | null;
}

export interface SimState {
  readonly schemaVersion: typeof CONTRACT_VERSION;
  readonly tick: number;
  readonly seed: number;
  readonly rngState: number;
  readonly stateHash: string;
  readonly phase: GamePhase;
  readonly previousPhase: GamePhase | null;
  readonly day: number;
  readonly timeOfDay: TimeOfDay;
  readonly weather: WeatherKind;
  readonly forecast: readonly WeatherKind[];
  readonly nightDiveUsedToday: boolean;
  readonly paused: boolean;
  readonly hitstopTicks: number;
  readonly dive: DiveState | null;
  readonly sushi: SushiServiceState | null;
  readonly meta: MetaState;
}

export type MenuCommand =
  | { readonly type: "start_new_game"; readonly seed?: number }
  | { readonly type: "continue_game" }
  | { readonly type: "launch_dive" }
  | { readonly type: "skip_to_evening" }
  | { readonly type: "enter_sushi_prep" }
  | { readonly type: "open_sushi_service" }
  | { readonly type: "acknowledge_summary" }
  | { readonly type: "buy_gear_upgrade"; readonly key: GearUpgradeKey }
  | { readonly type: "equip_firearm"; readonly weaponId: string | null }
  | { readonly type: "set_menu_slot"; readonly slotIndex: number; readonly recipeId: string | null; readonly servings: number; readonly autoSupply: boolean }
  | { readonly type: "enhance_recipe"; readonly recipeId: string }
  | { readonly type: "research_recipe"; readonly recipeId: string }
  | { readonly type: "recruit_staff"; readonly tier: 0 | 1 | 2 }
  | { readonly type: "hire_staff"; readonly staffId: string }
  | { readonly type: "train_staff"; readonly staffId: string }
  | { readonly type: "assign_staff"; readonly staffId: string; readonly assignment: StaffAssignment }
  | { readonly type: "claim_rank_up" }
  | { readonly type: "select_rescue_item"; readonly uid: number };

export interface InputFrame {
  readonly tick: number;
  readonly moveX: number;
  readonly moveY: number;
  readonly aimX: number;
  readonly aimY: number;
  readonly aimActive: boolean;
  readonly dashHeld: boolean;
  readonly primaryHeld: boolean;
  readonly primaryPressed: boolean;
  readonly secondaryPressed: boolean;
  readonly interactHeld: boolean;
  readonly interactPressed: boolean;
  readonly discardHeld: boolean;
  readonly reloadPressed: boolean;
  readonly weaponSwapPressed: boolean;
  readonly droneExtractPressed: boolean;
  readonly useGadgetPressed?: boolean;
  readonly qteTapPressed: boolean;
  readonly qteLeftPressed: boolean;
  readonly qteRightPressed: boolean;
  readonly pourHeld: boolean;
  readonly grateDelta: number;
  readonly pausePressed: boolean;
  readonly confirmPressed: boolean;
  readonly cancelPressed: boolean;
  readonly command: MenuCommand | null;
}

export type SimEvent =
  | { readonly type: "phase_changed"; readonly tick: number; readonly from: GamePhase; readonly to: GamePhase }
  | { readonly type: "day_advanced"; readonly tick: number; readonly day: number; readonly timeOfDay: TimeOfDay; readonly weather: WeatherKind }
  | { readonly type: "zone_changed"; readonly tick: number; readonly zone: DepthZoneId; readonly depthMeters: number }
  | { readonly type: "harpoon_fired"; readonly tick: number; readonly tip: HarpoonTipKind; readonly angleRad: number }
  | { readonly type: "harpoon_hit"; readonly tick: number; readonly creatureId: number; readonly damage: number; readonly hooked: boolean }
  | { readonly type: "harpoon_deflected"; readonly tick: number; readonly creatureId: number }
  | { readonly type: "firearm_fired"; readonly tick: number; readonly weaponId: string; readonly remainingMag: number }
  | { readonly type: "knife_slashed"; readonly tick: number; readonly angleRad: number }
  | { readonly type: "creature_captured"; readonly tick: number; readonly creatureId: number; readonly speciesId: string; readonly starRank: CatchQualityStar; readonly weightKg: number }
  | { readonly type: "creature_defeated"; readonly tick: number; readonly creatureId: number; readonly speciesId: string; readonly carvable: boolean }
  | { readonly type: "diver_damaged"; readonly tick: number; readonly amount: number; readonly cause: "creature" | "pressure" | "hazard"; readonly remainingOxygen: number }
  | { readonly type: "oxygen_warning"; readonly tick: number; readonly level: OxygenWarningLevel; readonly oxygen: number }
  | { readonly type: "oxygen_refilled"; readonly tick: number; readonly amount: number; readonly oxygen: number }
  | { readonly type: "overweight_changed"; readonly tick: number; readonly tier: OverweightTier; readonly weightKg: number }
  | { readonly type: "pickup_collected"; readonly tick: number; readonly kind: DivePickup["kind"]; readonly itemId: string; readonly amount: number }
  | { readonly type: "drone_extracted"; readonly tick: number; readonly speciesId: string; readonly starRank: CatchQualityStar }
  | { readonly type: "dive_ended"; readonly tick: number; readonly reason: DiveExitReason; readonly maxDepthMeters: number; readonly catchesCount: number }
  | { readonly type: "service_opened"; readonly tick: number; readonly day: number; readonly durationSec: number }
  | { readonly type: "service_last_spurt"; readonly tick: number; readonly remainingSec: number }
  | { readonly type: "customer_entered"; readonly tick: number; readonly customerId: number; readonly seatIndex: number; readonly tierLevel: number }
  | { readonly type: "customer_ordered"; readonly tick: number; readonly customerId: number; readonly recipeId: string; readonly wantsDrink: DrinkKind | null }
  | { readonly type: "dish_ready"; readonly tick: number; readonly slotIndex: number; readonly recipeId: string; readonly plateId: number }
  | { readonly type: "dish_served"; readonly tick: number; readonly customerId: number; readonly recipeId: string; readonly gold: number; readonly tipGold: number; readonly liked: boolean }
  | { readonly type: "dish_discarded"; readonly tick: number; readonly recipeId: string }
  | { readonly type: "drink_poured"; readonly tick: number; readonly customerId: number; readonly drink: DrinkKind; readonly grade: PourGrade; readonly gold: number }
  | { readonly type: "wasabi_alert"; readonly tick: number; readonly level: "low" | "empty"; readonly charges: number }
  | { readonly type: "wasabi_refilled"; readonly tick: number; readonly charges: number; readonly maxCharges: number }
  | { readonly type: "table_cleaned"; readonly tick: number; readonly seatIndex: number; readonly tipGold: number }
  | { readonly type: "customer_left"; readonly tick: number; readonly customerId: number; readonly satisfied: boolean; readonly leftTrash: boolean }
  | { readonly type: "service_closed"; readonly tick: number; readonly netProfitGold: number; readonly likesEarned: number }
  | { readonly type: "upgrade_purchased"; readonly tick: number; readonly key: GearUpgradeKey; readonly newLevel: number; readonly costGold: number }
  | { readonly type: "recipe_updated"; readonly tick: number; readonly recipeId: string; readonly newLevel: number; readonly researched: boolean }
  | { readonly type: "staff_updated"; readonly tick: number; readonly staffId: string; readonly action: "hired" | "trained" | "assigned"; readonly level: number }
  | { readonly type: "reputation_ranked_up"; readonly tick: number; readonly from: ReputationRank; readonly to: ReputationRank }
  | { readonly type: "sfx_cue"; readonly tick: number; readonly key: string; readonly gain?: number };

export interface StepResult {
  readonly state: SimState;
  readonly events: readonly SimEvent[];
}

export type SimStepFn = (state: SimState, input: InputFrame) => StepResult;

export interface RenderSettings {
  readonly targetFps: TargetFps;
  readonly classicTickSnap: boolean;
  readonly pixelScale: PixelScaleOption;
  readonly reducedMotion: boolean;
  readonly screenShakeScale: number;
  readonly colorblindPalette: ColorblindPalette;
  readonly showFpsOverlay: boolean;
  readonly showDepthGuide: boolean;
  readonly masterVolume: number;
  readonly musicVolume: number;
  readonly sfxVolume: number;
  readonly assetPack: AssetPackMode;
}

export const DEFAULT_RENDER_SETTINGS: RenderSettings = Object.freeze({
  targetFps: 120,
  classicTickSnap: false,
  pixelScale: "auto",
  reducedMotion: false,
  screenShakeScale: 1,
  colorblindPalette: "none",
  showFpsOverlay: false,
  showDepthGuide: true,
  masterVolume: 0.8,
  musicVolume: 0.65,
  sfxVolume: 0.85,
  assetPack: "builtin",
});

export interface ControlsProfile {
  readonly keyboardBindings: Readonly<Record<string, string>>;
  readonly gamepadDeadzone: number;
  readonly touchOverlayOpacity: number;
  readonly touchOverlayScale: number;
}

export const DEFAULT_CONTROLS_PROFILE: ControlsProfile = Object.freeze({
  keyboardBindings: Object.freeze({
    moveUp: "KeyW",
    moveDown: "KeyS",
    moveLeft: "KeyA",
    moveRight: "KeyD",
    dash: "ShiftLeft",
    interact: "Space",
    reload: "KeyR",
    weaponSwap: "KeyQ",
    droneExtract: "KeyF",
    discard: "KeyX",
    pause: "Escape",
  }),
  gamepadDeadzone: 0.15,
  touchOverlayOpacity: 0.36,
  touchOverlayScale: 1,
});

export interface SaveDataPayload {
  readonly schemaVersion: typeof SAVE_SCHEMA_VERSION;
  readonly savedAtIso: string;
  readonly seed: number;
  readonly day: number;
  readonly timeOfDay: TimeOfDay;
  readonly weather: WeatherKind;
  readonly forecast: readonly WeatherKind[];
  readonly nightDiveUsedToday: boolean;
  readonly meta: MetaState;
  readonly renderSettings: RenderSettings;
  readonly controlsProfile: ControlsProfile;
}

export interface SaveData extends SaveDataPayload {
  readonly checksum: string;
}

/** Deterministic inspection and automation handle exposed on globalThis.__KRUNKED_DEBUG__. */
export interface DebugBridge {
  readonly version: typeof CONTRACT_VERSION;
  getState(): SimState;
  getStateHash(): string;
  getTick(): number;
  getPhase(): GamePhase;
  getRenderSettings(): RenderSettings;
  setRenderSettings(partial: Partial<RenderSettings>): RenderSettings;
  getAssetPackMode(): AssetPackMode;
  setAssetPackMode(mode: AssetPackMode): void;
  stepTicks(count: number, input?: Partial<InputFrame>): StepResult;
  reset(seed?: number): SimState;
  jumpToPhase(phase: GamePhase): SimState;
  grantGold(delta: number): number;
  grantIngredient(ingredientId: string, quantity: number): number;
  setDiveOxygen(oxygen: number): number;
  setDiveDepth(depthMeters: number): number;
  exportSave(): string;
  importSave(rawJson: string): boolean;
}

export interface DebugBridgeHost {
  [DEBUG_BRIDGE_GLOBAL_KEY]?: DebugBridge;
  [QA_BRIDGE_GLOBAL_KEY]?: QaBridge;
}

export type QaLoadoutPreset = "starter" | "shallows_plus" | "mid_tier" | "boss_ready";

export interface QaBossSnapshot {
  readonly id: string;
  readonly name: string;
  readonly hp: number;
  readonly maxHp: number;
  readonly phase: number;
  readonly aiState: CreatureAiState;
  readonly x: number;
  readonly y: number;
}

export interface QaTelemetrySnapshot {
  readonly phase: GamePhase;
  readonly day: number;
  readonly depth: number;
  readonly o2: number;
  readonly maxO2: number;
  readonly carriedWeightKg: number;
  readonly maxWeightKg: number;
  readonly activeWeapon: string | null;
  readonly activeSlot: WeaponSlot | null;
  readonly coords: { readonly x: number; readonly y: number } | null;
  readonly aimAngleRad: number | null;
  readonly aimActive: boolean;
  readonly touchActive: boolean;
  readonly bossState: QaBossSnapshot | null;
  readonly renderFps: number;
  readonly simHz: number;
  readonly seed: number;
  readonly consoleErrorCount: number;
}

/** Read-only QA telemetry and warp helper bridge exposed on globalThis.__KRUNKED_QA__. */
export interface QaBridge extends QaTelemetrySnapshot {
  getSnapshot(): QaTelemetrySnapshot;
  warpPhase(phase: GamePhase): SimState;
  warpDepth(depthMeters: number): SimState;
  warpBoss(bossId: "boss_giant_squid" | "boss_wolf_eel" | "boss_mantis_shrimp"): SimState;
  applyLoadoutPreset(preset: QaLoadoutPreset): SimState;
  projectWorldToScreen?(worldX: number, worldY: number): { readonly x: number; readonly y: number } | null;
}

/** Deterministic 32-bit FNV-1a digest encoded as lowercase 8-character hex. */
export function fnv1a32Hex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Computes canonical state digest excluding the stateHash slot itself. */
export function computeSimStateHash(state: Omit<SimState, "stateHash">): string {
  return fnv1a32Hex(JSON.stringify(state));
}

export function createNeutralInputFrame(tick = 0): InputFrame {
  return {
    tick,
    moveX: 0,
    moveY: 0,
    aimX: 1,
    aimY: 0,
    aimActive: false,
    dashHeld: false,
    primaryHeld: false,
    primaryPressed: false,
    secondaryPressed: false,
    interactHeld: false,
    interactPressed: false,
    discardHeld: false,
    reloadPressed: false,
    weaponSwapPressed: false,
    droneExtractPressed: false,
    useGadgetPressed: false,
    qteTapPressed: false,
    qteLeftPressed: false,
    qteRightPressed: false,
    pourHeld: false,
    grateDelta: 0,
    pausePressed: false,
    confirmPressed: false,
    cancelPressed: false,
    command: null,
  };
}

export function createInitialMetaState(): MetaState {
  return {
    gold: 0,
    pearlTokens: 0,
    pantry: {},
    recipes: [],
    gear: {
      o2TankLevel: 1,
      divingSuitLevel: 1,
      cargoBoxLevel: 1,
      harpoonLevel: 1,
      knifeLevel: 1,
      salvageDroneLevel: 0,
      ownedFirearmIds: [],
      equippedFirearmId: null,
      weaponBlueprints: {},
    },
    staff: [],
    recruitCandidates: [],
    discoveredSpecies: {},
    reputation: {
      rank: "coal",
      likes: 0,
      highestDishTaste: 0,
      researchedRecipeCount: 0,
      bestNightRevenueGold: 0,
    },
    lifetime: {
      totalDives: 0,
      failedDives: 0,
      totalNightsServed: 0,
      totalFishCaught: 0,
      totalDishesServed: 0,
      totalGoldEarned: 0,
      deepestMeters: 0,
    },
    lastDiveSummary: null,
    lastNightSummary: null,
  };
}

export function createInitialSimState(seed: number): SimState {
  const normalizedSeed = seed >>> 0 || 0x4b524e4b;
  const base: Omit<SimState, "stateHash"> = {
    schemaVersion: CONTRACT_VERSION,
    tick: 0,
    seed: normalizedSeed,
    rngState: normalizedSeed,
    phase: "title",
    previousPhase: null,
    day: 1,
    timeOfDay: "morning",
    weather: "sunny",
    forecast: ["sunny", "sunny"],
    nightDiveUsedToday: false,
    paused: false,
    hitstopTicks: 0,
    dive: null,
    sushi: null,
    meta: createInitialMetaState(),
  };
  return {
    ...base,
    stateHash: computeSimStateHash(base),
  };
}
