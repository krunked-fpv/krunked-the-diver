import castSheetUrl from "./castSheet.png";
import type { AtlasFrameRect } from "./proceduralPack.js";

export const CAST_SHEET_URL: string = castSheetUrl;
export const CAST_SHEET_WIDTH = 512;
export const CAST_SHEET_HEIGHT = 512;

export type CastSpriteKey =
  | "chef"
  | "server"
  | "captain"
  | "deckhand"
  | "patron_cardigan"
  | "patron_salaryman"
  | "patron_fisherman"
  | "patron_tourist"
  | "patron_hoodie"
  | "patron_critic";

export interface CastFrameRect extends AtlasFrameRect {
  /** Normalized top-to-bottom anchor ratio (1.0 = sprite bottom; <1.0 = flat forearm line above draped fingertips). */
  readonly anchorY: number;
}

function makeCastFrame(x: number, y: number, w: number, h: number, anchorY: number): CastFrameRect {
  return {
    x,
    y,
    w,
    h,
    u0: x / CAST_SHEET_WIDTH,
    v0: y / CAST_SHEET_HEIGHT,
    u1: (x + w) / CAST_SHEET_WIDTH,
    v1: (y + h) / CAST_SHEET_HEIGHT,
    anchorY,
  };
}

export const CAST_SHEET_FRAMES: Readonly<Record<CastSpriteKey, CastFrameRect>> = {
  chef: makeCastFrame(4, 4, 63, 158, 1.0),
  server: makeCastFrame(200, 4, 95, 146, 1.0),
  captain: makeCastFrame(71, 4, 53, 153, 1.0),
  deckhand: makeCastFrame(128, 4, 68, 148, 1.0),
  patron_cardigan: makeCastFrame(268, 166, 80, 103, 0.9612),
  patron_salaryman: makeCastFrame(4, 166, 91, 107, 0.972),
  patron_fisherman: makeCastFrame(396, 4, 103, 109, 0.9633),
  patron_tourist: makeCastFrame(99, 166, 76, 107, 0.9439),
  patron_hoodie: makeCastFrame(299, 4, 93, 112, 0.9554),
  patron_critic: makeCastFrame(179, 166, 85, 106, 0.9528),
};

export const CAST_PATRON_KEYS: readonly CastSpriteKey[] = [
  "patron_cardigan",
  "patron_salaryman",
  "patron_fisherman",
  "patron_tourist",
  "patron_hoodie",
  "patron_critic",
];
