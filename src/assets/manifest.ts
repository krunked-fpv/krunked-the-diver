/**
 * Canonical Built-In / Custom asset pack key manifest for Krunked the Diver.
 *
 * Pure data contract (no DOM or Node imports). Every sprite and audio cue key
 * emitted by the renderer, audio engine, and optional local Custom Pack
 * extractor must stay in strict parity with these registries.
 */

export const PACK_SCHEMA_VERSION = 1 as const;

export type SpriteCategory =
  | "diver"
  | "weapon"
  | "creature"
  | "environment"
  | "pickup"
  | "boat"
  | "sushi_character"
  | "sushi_station"
  | "sushi_food"
  | "ui";

export interface SpriteManifestEntry {
  readonly key: string;
  readonly category: SpriteCategory;
  readonly width: number;
  readonly height: number;
  readonly frames: number;
}

export type AudioBus = "music" | "sfx" | "ambient";

export interface AudioManifestEntry {
  readonly key: string;
  readonly bus: AudioBus;
  readonly loop: boolean;
}

export const ASSET_MANIFEST: readonly SpriteManifestEntry[] = Object.freeze([
  // Diver
  { key: "diver_idle", category: "diver", width: 48, height: 32, frames: 4 },
  { key: "diver_swim", category: "diver", width: 48, height: 32, frames: 6 },
  { key: "diver_dash", category: "diver", width: 52, height: 32, frames: 4 },
  { key: "diver_aim", category: "diver", width: 48, height: 32, frames: 2 },
  { key: "diver_slash", category: "diver", width: 56, height: 40, frames: 4 },
  { key: "diver_hit", category: "diver", width: 48, height: 32, frames: 2 },

  // Weapons & projectiles
  { key: "weapon_harpoon_body", category: "weapon", width: 32, height: 12, frames: 1 },
  { key: "weapon_harpoon_tip_steel", category: "weapon", width: 16, height: 8, frames: 1 },
  { key: "weapon_harpoon_tip_shock", category: "weapon", width: 16, height: 8, frames: 2 },
  { key: "weapon_harpoon_tip_tranq", category: "weapon", width: 16, height: 8, frames: 1 },
  { key: "weapon_rifle_underwater", category: "weapon", width: 32, height: 12, frames: 1 },
  { key: "weapon_net_launcher", category: "weapon", width: 32, height: 14, frames: 1 },
  { key: "proj_dart", category: "weapon", width: 10, height: 4, frames: 1 },
  { key: "proj_net_expanded", category: "weapon", width: 40, height: 40, frames: 2 },

  // Creatures (Wave 0 baseline roster archetypes; expanded in Wave 1/3)
  { key: "fish_sunburst_tang", category: "creature", width: 24, height: 18, frames: 4 },
  { key: "fish_coral_clown", category: "creature", width: 20, height: 16, frames: 4 },
  { key: "fish_cobalt_sardine", category: "creature", width: 16, height: 10, frames: 4 },
  { key: "fish_amber_snapper", category: "creature", width: 32, height: 22, frames: 4 },
  { key: "fish_reef_lionfish", category: "creature", width: 34, height: 28, frames: 4 },
  { key: "fish_razor_barracuda", category: "creature", width: 56, height: 20, frames: 4 },
  { key: "fish_lantern_angler", category: "creature", width: 44, height: 34, frames: 4 },
  { key: "fish_kelp_tuna", category: "creature", width: 68, height: 34, frames: 4 },
  { key: "fish_crimson_shark", category: "creature", width: 96, height: 44, frames: 6 },
  { key: "fish_glass_jelly", category: "creature", width: 28, height: 36, frames: 4 },
  { key: "fish_frost_cod", category: "creature", width: 40, height: 24, frames: 4 },
  { key: "fish_ember_eel", category: "creature", width: 64, height: 22, frames: 4 },

  // Environment & props
  { key: "tile_reef_rock", category: "environment", width: 32, height: 32, frames: 4 },
  { key: "tile_kelp_rock", category: "environment", width: 32, height: 32, frames: 4 },
  { key: "tile_abyss_basalt", category: "environment", width: 32, height: 32, frames: 4 },
  { key: "tile_glacial_ice", category: "environment", width: 32, height: 32, frames: 4 },
  { key: "tile_vent_obsidian", category: "environment", width: 32, height: 32, frames: 4 },
  { key: "prop_kelp_frond", category: "environment", width: 24, height: 64, frames: 4 },
  { key: "prop_o2_clam", category: "environment", width: 32, height: 28, frames: 2 },
  { key: "prop_escape_pod", category: "environment", width: 40, height: 56, frames: 2 },
  { key: "boat_deck_hull", category: "boat", width: 320, height: 120, frames: 1 },

  // Pickups
  { key: "pickup_o2_canister", category: "pickup", width: 18, height: 26, frames: 2 },
  { key: "pickup_ammo_crate", category: "pickup", width: 24, height: 20, frames: 1 },
  { key: "pickup_weapon_chest", category: "pickup", width: 30, height: 24, frames: 2 },
  { key: "pickup_fillet_pack", category: "pickup", width: 20, height: 16, frames: 1 },

  // Sushi bar characters, stations & food
  { key: "sushi_server_idle", category: "sushi_character", width: 36, height: 48, frames: 4 },
  { key: "sushi_server_walk", category: "sushi_character", width: 36, height: 48, frames: 6 },
  { key: "sushi_server_sprint", category: "sushi_character", width: 40, height: 48, frames: 6 },
  { key: "sushi_chef_work", category: "sushi_character", width: 42, height: 48, frames: 4 },
  { key: "sushi_staff_hall", category: "sushi_character", width: 34, height: 46, frames: 4 },
  { key: "sushi_guest_a", category: "sushi_character", width: 34, height: 46, frames: 4 },
  { key: "sushi_guest_b", category: "sushi_character", width: 34, height: 46, frames: 4 },
  { key: "sushi_counter_tile", category: "sushi_station", width: 32, height: 32, frames: 2 },
  { key: "sushi_wasabi_station", category: "sushi_station", width: 40, height: 36, frames: 2 },
  { key: "sushi_tea_dispenser", category: "sushi_station", width: 36, height: 44, frames: 2 },
  { key: "sushi_beer_tap", category: "sushi_station", width: 36, height: 44, frames: 2 },
  { key: "sushi_plate_nigiri", category: "sushi_food", width: 24, height: 16, frames: 4 },
  { key: "sushi_plate_special", category: "sushi_food", width: 28, height: 18, frames: 4 },
  { key: "sushi_cup_tea", category: "sushi_food", width: 16, height: 18, frames: 1 },
  { key: "sushi_mug_beer", category: "sushi_food", width: 18, height: 22, frames: 1 },
  { key: "sushi_trash_plate", category: "sushi_food", width: 22, height: 14, frames: 1 },

  // UI icons
  { key: "ui_star_rank", category: "ui", width: 12, height: 12, frames: 3 },
  { key: "ui_o2_badge", category: "ui", width: 20, height: 20, frames: 1 },
  { key: "ui_weight_badge", category: "ui", width: 20, height: 20, frames: 3 },
  { key: "ui_gold_coin", category: "ui", width: 14, height: 14, frames: 4 },
  { key: "ui_like_heart", category: "ui", width: 14, height: 14, frames: 2 },
]);

export const AUDIO_MANIFEST: readonly AudioManifestEntry[] = Object.freeze([
  // Music stems / loops
  { key: "bgm_title", bus: "music", loop: true },
  { key: "bgm_boat_day", bus: "music", loop: true },
  { key: "bgm_dive_shallows", bus: "music", loop: true },
  { key: "bgm_dive_medium", bus: "music", loop: true },
  { key: "bgm_dive_depths", bus: "music", loop: true },
  { key: "bgm_dive_glacial", bus: "music", loop: true },
  { key: "bgm_dive_night", bus: "music", loop: true },
  { key: "bgm_sushi_prep", bus: "music", loop: true },
  { key: "bgm_sushi_service", bus: "music", loop: true },
  { key: "bgm_sushi_last_spurt", bus: "music", loop: true },

  // Ambient beds
  { key: "amb_surface_waves", bus: "ambient", loop: true },
  { key: "amb_underwater_hum", bus: "ambient", loop: true },
  { key: "amb_sushi_chatter", bus: "ambient", loop: true },

  // Dive SFX
  { key: "sfx_splash_enter", bus: "sfx", loop: false },
  { key: "sfx_swim_kick", bus: "sfx", loop: false },
  { key: "sfx_dash_burst", bus: "sfx", loop: false },
  { key: "sfx_harpoon_fire", bus: "sfx", loop: false },
  { key: "sfx_harpoon_hit", bus: "sfx", loop: false },
  { key: "sfx_harpoon_deflect", bus: "sfx", loop: false },
  { key: "sfx_harpoon_reel", bus: "sfx", loop: false },
  { key: "sfx_qte_tick", bus: "sfx", loop: false },
  { key: "sfx_catch_confirm", bus: "sfx", loop: false },
  { key: "sfx_firearm_shot", bus: "sfx", loop: false },
  { key: "sfx_knife_slash", bus: "sfx", loop: false },
  { key: "sfx_diver_hit", bus: "sfx", loop: false },
  { key: "sfx_o2_warning", bus: "sfx", loop: false },
  { key: "sfx_o2_refill", bus: "sfx", loop: false },
  { key: "sfx_pickup", bus: "sfx", loop: false },
  { key: "sfx_drone_launch", bus: "sfx", loop: false },

  // Sushi bar SFX
  { key: "sfx_service_gong", bus: "sfx", loop: false },
  { key: "sfx_order_chime", bus: "sfx", loop: false },
  { key: "sfx_dish_ready", bus: "sfx", loop: false },
  { key: "sfx_dish_serve", bus: "sfx", loop: false },
  { key: "sfx_coin_tip", bus: "sfx", loop: false },
  { key: "sfx_pour_stream", bus: "sfx", loop: true },
  { key: "sfx_pour_perfect", bus: "sfx", loop: false },
  { key: "sfx_pour_bad", bus: "sfx", loop: false },
  { key: "sfx_wasabi_grate", bus: "sfx", loop: false },
  { key: "sfx_wasabi_low", bus: "sfx", loop: false },
  { key: "sfx_table_clean", bus: "sfx", loop: false },
  { key: "sfx_customer_angry", bus: "sfx", loop: false },
  { key: "sfx_stamina_exhaust", bus: "sfx", loop: false },

  // UI & meta SFX
  { key: "sfx_ui_move", bus: "sfx", loop: false },
  { key: "sfx_ui_confirm", bus: "sfx", loop: false },
  { key: "sfx_ui_cancel", bus: "sfx", loop: false },
  { key: "sfx_upgrade_buy", bus: "sfx", loop: false },
  { key: "sfx_rank_up", bus: "sfx", loop: false },
]);

export const ASSET_KEY_SET: ReadonlySet<string> = new Set(
  ASSET_MANIFEST.map((entry) => entry.key),
);

export const AUDIO_KEY_SET: ReadonlySet<string> = new Set(
  AUDIO_MANIFEST.map((entry) => entry.key),
);
