/**
 * Deterministic seeded PRNG (xorshift32) and canonical FNV-1a state hashing.
 * ZERO Math.random(), ZERO global mutable state.
 */
import { computeSimStateHash, type SimState } from "../contracts/index.js";

export const DEFAULT_RNG_SEED = 0x4b524e4b;

export class DeterministicRng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0 || DEFAULT_RNG_SEED;
  }

  getState(): number {
    return this.state >>> 0;
  }

  /** Advance state via xorshift32 and return unsigned 32-bit integer. */
  nextUint32(): number {
    let x = this.state >>> 0;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this.state = x >>> 0 || DEFAULT_RNG_SEED;
    return this.state;
  }

  /** Return deterministic float in [0, 1). */
  nextFloat(): number {
    return (this.nextUint32() >>> 0) / 0x100000000;
  }

  /** Return deterministic float in [min, max). */
  nextRange(min: number, max: number): number {
    return min + this.nextFloat() * (max - min);
  }

  /** Return deterministic integer in [min, max] inclusive. */
  nextInt(min: number, max: number): number {
    if (max <= min) return min;
    const span = max - min + 1;
    return min + (this.nextUint32() % span);
  }

  /** Return -1 or 1 deterministically. */
  nextSign(): -1 | 1 {
    return (this.nextUint32() & 1) === 0 ? 1 : -1;
  }
}

/** Round scalar to 4 decimal places and normalize -0 to 0 for rock-solid JSON hashing. */
export function quantize(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 10000) / 10000;
  return rounded === 0 ? 0 : rounded;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Compute deterministic 8-char lowercase FNV-1a digest for any SimState snapshot. */
export function hashSimState(state: SimState | Omit<SimState, "stateHash">): string {
  if ("stateHash" in state) {
    const { stateHash: _ignored, ...rest } = state;
    return computeSimStateHash(rest);
  }
  return computeSimStateHash(state);
}

export function finalizeSimState(base: SimState | Omit<SimState, "stateHash">): SimState {
  const { stateHash: _ignored, ...rest } = base as SimState;
  const normalized: Omit<SimState, "stateHash"> = {
    ...rest,
    rngState: rest.rngState >>> 0 || DEFAULT_RNG_SEED,
  };
  return {
    ...normalized,
    stateHash: computeSimStateHash(normalized),
  };
}
