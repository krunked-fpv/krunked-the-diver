import castSheetUrl from "./castSheet.png";
import type { AtlasFrameRect } from "./proceduralPack.js";

export const CAST_SHEET_URL: string = castSheetUrl;
export const CAST_SHEET_WIDTH = 1024;
export const CAST_SHEET_HEIGHT = 512;

export type CastSpriteKey =
  | "server_walk_0"
  | "server_walk_1"
  | "server_walk_2"
  | "server_walk_3"
  | "chef_anim_0"
  | "chef_anim_1"
  | "chef_anim_2"
  | "captain"
  | "deckhand"
  | "patron_cardigan"
  | "patron_salaryman"
  | "patron_fisherman"
  | "patron_tourist"
  | "patron_hoodie"
  | "patron_critic";

export interface CastFrameRect extends AtlasFrameRect {
  /** Normalized left-to-right torso/foot anchor (0.5 = centered; keeps animated limbs/knife from shifting body X). */
  readonly anchorX: number;
  /** Normalized top-to-bottom anchor ratio (1.0 = sprite bottom; <1.0 = flat forearm line above draped fingertips). */
  readonly anchorY: number;
}

function makeCastFrame(
  x: number,
  y: number,
  w: number,
  h: number,
  anchorX: number,
  anchorY: number,
): CastFrameRect {
  return {
    x,
    y,
    w,
    h,
    u0: x / CAST_SHEET_WIDTH,
    v0: y / CAST_SHEET_HEIGHT,
    u1: (x + w) / CAST_SHEET_WIDTH,
    v1: (y + h) / CAST_SHEET_HEIGHT,
    anchorX,
    anchorY,
  };
}

export const CAST_SHEET_FRAMES: Readonly<Record<CastSpriteKey, CastFrameRect>> = {
  server_walk_0: makeCastFrame(279, 4, 100, 185, 0.4333, 1.0),
  server_walk_1: makeCastFrame(4, 4, 79, 196, 0.4708, 1.0),
  server_walk_2: makeCastFrame(170, 4, 105, 185, 0.4553, 1.0),
  server_walk_3: makeCastFrame(87, 4, 79, 196, 0.4579, 1.0),
  chef_anim_0: makeCastFrame(670, 4, 96, 171, 0.4981, 1.0),
  chef_anim_1: makeCastFrame(383, 4, 133, 182, 0.57, 1.0),
  chef_anim_2: makeCastFrame(770, 4, 123, 169, 0.545, 1.0),
  captain: makeCastFrame(520, 4, 62, 180, 0.5, 1.0),
  deckhand: makeCastFrame(586, 4, 80, 174, 0.5, 1.0),
  patron_cardigan: makeCastFrame(375, 204, 80, 103, 0.5, 0.9612),
  patron_salaryman: makeCastFrame(111, 204, 91, 107, 0.5, 0.972),
  patron_fisherman: makeCastFrame(4, 204, 103, 109, 0.5, 0.9633),
  patron_tourist: makeCastFrame(206, 204, 76, 107, 0.5, 0.9439),
  patron_hoodie: makeCastFrame(897, 4, 93, 112, 0.5, 0.9554),
  patron_critic: makeCastFrame(286, 204, 85, 106, 0.5, 0.9528),
};

export const CAST_SERVER_WALK_FRAMES: readonly [CastFrameRect, CastFrameRect, CastFrameRect, CastFrameRect] = [
  CAST_SHEET_FRAMES.server_walk_0,
  CAST_SHEET_FRAMES.server_walk_1,
  CAST_SHEET_FRAMES.server_walk_2,
  CAST_SHEET_FRAMES.server_walk_3,
];

export const CAST_CHEF_ANIM_FRAMES: readonly [CastFrameRect, CastFrameRect, CastFrameRect] = [
  CAST_SHEET_FRAMES.chef_anim_0,
  CAST_SHEET_FRAMES.chef_anim_1,
  CAST_SHEET_FRAMES.chef_anim_2,
];

export const CAST_PATRON_KEYS: readonly CastSpriteKey[] = [
  "patron_cardigan",
  "patron_salaryman",
  "patron_fisherman",
  "patron_tourist",
  "patron_hoodie",
  "patron_critic",
];
