/**
 * Fixed-capacity struct-of-arrays underwater particle & hit-feedback system.
 *
 * ZERO per-frame heap allocations: all slots live inside typed arrays allocated
 * once at construction. Driven purely by SimState snapshots and SimEvent cues.
 */
import type { RenderSettings, SimEvent, SimState } from "../contracts/index.js";

export const MAX_PARTICLES = 512;
const FLASH_SLOTS = 32;

export const PARTICLE_SOLID = 0;
export const PARTICLE_ORB = 1;
export const PARTICLE_BUBBLE = 2;
export const PARTICLE_SLASH = 3;

export class ParticlesAndVfx {
  readonly active = new Uint8Array(MAX_PARTICLES);
  readonly x = new Float32Array(MAX_PARTICLES);
  readonly y = new Float32Array(MAX_PARTICLES);
  readonly vx = new Float32Array(MAX_PARTICLES);
  readonly vy = new Float32Array(MAX_PARTICLES);
  readonly size = new Float32Array(MAX_PARTICLES);
  readonly life = new Float32Array(MAX_PARTICLES);
  readonly maxLife = new Float32Array(MAX_PARTICLES);
  readonly r = new Float32Array(MAX_PARTICLES);
  readonly g = new Float32Array(MAX_PARTICLES);
  readonly b = new Float32Array(MAX_PARTICLES);
  readonly a = new Float32Array(MAX_PARTICLES);
  readonly mode = new Float32Array(MAX_PARTICLES);
  readonly rot = new Float32Array(MAX_PARTICLES);
  readonly drag = new Float32Array(MAX_PARTICLES);
  readonly buoyancy = new Float32Array(MAX_PARTICLES);

  private cursor = 0;
  private rng = 0x13579bdf;
  private shakeTrauma = 0;
  private shakeX = 0;
  private shakeY = 0;
  private breatheAccum = 0;
  private moteAccum = 0;

  // Compact parallel fixed array tracking white hit-flash timers by creature id
  private readonly flashId = new Int32Array(FLASH_SLOTS);
  private readonly flashTime = new Float32Array(FLASH_SLOTS);

  reset(): void {
    this.active.fill(0);
    this.flashId.fill(0);
    this.flashTime.fill(0);
    this.shakeTrauma = 0;
    this.shakeX = 0;
    this.shakeY = 0;
    this.breatheAccum = 0;
    this.moteAccum = 0;
  }

  private rand(): number {
    let x = this.rng >>> 0;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this.rng = x >>> 0 || 0x13579bdf;
    return this.rng / 0x100000000;
  }

  private markCreatureFlash(creatureId: number, duration: number): void {
    let freeSlot = 0;
    let lowest = 999;
    for (let i = 0; i < FLASH_SLOTS; i++) {
      if (this.flashId[i] === creatureId) {
        this.flashTime[i] = duration;
        return;
      }
      const rem = this.flashTime[i] ?? 0;
      if (rem < lowest) {
        lowest = rem;
        freeSlot = i;
      }
    }
    this.flashId[freeSlot] = creatureId;
    this.flashTime[freeSlot] = duration;
  }

  getCreatureFlash(creatureId: number): number {
    for (let i = 0; i < FLASH_SLOTS; i++) {
      if (this.flashId[i] === creatureId) {
        const rem = this.flashTime[i] ?? 0;
        return rem > 0 ? Math.min(1, rem / 0.14) : 0;
      }
    }
    return 0;
  }

  getShakeX(): number {
    return this.shakeX;
  }

  getShakeY(): number {
    return this.shakeY;
  }

  spawn(
    x: number,
    y: number,
    vx: number,
    vy: number,
    size: number,
    maxLife: number,
    r: number,
    g: number,
    b: number,
    a: number,
    mode: number,
    rot = 0,
    drag = 1.6,
    buoyancy = 0,
  ): void {
    const idx = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    this.active[idx] = 1;
    this.x[idx] = x;
    this.y[idx] = y;
    this.vx[idx] = vx;
    this.vy[idx] = vy;
    this.size[idx] = size;
    this.life[idx] = maxLife;
    this.maxLife[idx] = maxLife;
    this.r[idx] = r;
    this.g[idx] = g;
    this.b[idx] = b;
    this.a[idx] = a;
    this.mode[idx] = mode;
    this.rot[idx] = rot;
    this.drag[idx] = drag;
    this.buoyancy[idx] = buoyancy;
  }

  ingestEvents(state: SimState, events: readonly SimEvent[], reducedMotion: boolean): void {
    const dive = state.dive;
    if (!dive) {
      for (let i = 0; i < events.length; i++) {
        if (events[i]?.type === "phase_changed") {
          this.shakeTrauma = 0;
        }
      }
      return;
    }

    const dx = dive.diver.x;
    const dy = dive.diver.y;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      switch (ev.type) {
        case "harpoon_fired": {
          const cx = Math.cos(ev.angleRad);
          const cy = Math.sin(ev.angleRad);
          const count = reducedMotion ? 3 : 8;
          for (let k = 0; k < count; k++) {
            const spread = (this.rand() - 0.5) * 0.9;
            const spd = 2.0 + this.rand() * 4.2;
            this.spawn(
              dx + cx * 0.9,
              dy + cy * 0.9,
              Math.cos(ev.angleRad + spread) * spd,
              Math.sin(ev.angleRad + spread) * spd,
              0.12 + this.rand() * 0.14,
              0.38 + this.rand() * 0.3,
              0.78,
              0.96,
              1.0,
              0.85,
              PARTICLE_BUBBLE,
              0,
              2.6,
              -2.6,
            );
          }
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.16);
          break;
        }

        case "harpoon_hit": {
          this.markCreatureFlash(ev.creatureId, 0.14);
          let tx = dive.harpoon.tipX;
          let ty = dive.harpoon.tipY;
          for (let j = 0; j < dive.creatures.length; j++) {
            const c = dive.creatures[j]!;
            if (c.id === ev.creatureId) {
              tx = c.x;
              ty = c.y;
              break;
            }
          }
          const shock = dive.harpoon.tip === "shock";
          const count = reducedMotion ? 4 : 12;
          for (let k = 0; k < count; k++) {
            const a = this.rand() * Math.PI * 2;
            const spd = 2.5 + this.rand() * 6.5;
            this.spawn(
              tx,
              ty,
              Math.cos(a) * spd,
              Math.sin(a) * spd,
              0.14 + this.rand() * 0.18,
              0.24 + this.rand() * 0.18,
              shock ? 0.35 : 1.0,
              shock ? 0.95 : 0.92,
              shock ? 1.0 : 0.52,
              0.95,
              PARTICLE_ORB,
              0,
              4.2,
              -0.4,
            );
          }
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.34);
          break;
        }

        case "harpoon_deflected": {
          const count = reducedMotion ? 3 : 8;
          for (let k = 0; k < count; k++) {
            const a = this.rand() * Math.PI * 2;
            const spd = 3.0 + this.rand() * 5.0;
            this.spawn(
              dive.harpoon.tipX,
              dive.harpoon.tipY,
              Math.cos(a) * spd,
              Math.sin(a) * spd,
              0.12,
              0.22,
              1.0,
              0.84,
              0.42,
              0.95,
              PARTICLE_SOLID,
              a,
              5.0,
              0.8,
            );
          }
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.25);
          break;
        }

        case "firearm_fired": {
          const ang = dive.diver.aimAngleRad;
          const cx = Math.cos(ang);
          const cy = Math.sin(ang);
          this.spawn(dx + cx * 1.15, dy + cy * 1.15, 0, 0, 0.75, 0.11, 1.0, 0.93, 0.55, 0.92, PARTICLE_ORB, 0, 0, 0);
          for (let k = 0; k < (reducedMotion ? 2 : 7); k++) {
            const spread = (this.rand() - 0.5) * 0.7;
            const spd = 2.8 + this.rand() * 4.5;
            this.spawn(
              dx + cx * 1.05,
              dy + cy * 1.05,
              Math.cos(ang + spread) * spd,
              Math.sin(ang + spread) * spd,
              0.11 + this.rand() * 0.12,
              0.42,
              0.85,
              0.98,
              1.0,
              0.8,
              PARTICLE_BUBBLE,
              0,
              3.1,
              -2.9,
            );
          }
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.28);
          break;
        }

        case "knife_slashed": {
          const cx = Math.cos(ev.angleRad);
          const cy = Math.sin(ev.angleRad);
          this.spawn(
            dx + cx * 1.35,
            dy + cy * 1.35,
            cx * 1.8,
            cy * 1.8,
            2.15,
            0.16,
            0.88,
            0.99,
            1.0,
            0.92,
            PARTICLE_SLASH,
            ev.angleRad,
            4.0,
            0,
          );
          break;
        }

        case "creature_captured": {
          for (let k = 0; k < (reducedMotion ? 4 : 14); k++) {
            const a = this.rand() * Math.PI * 2;
            const spd = 1.6 + this.rand() * 4.4;
            const gold = ev.starRank === 3;
            this.spawn(
              dx,
              dy,
              Math.cos(a) * spd,
              Math.sin(a) * spd - 0.8,
              0.16 + this.rand() * 0.16,
              0.48 + this.rand() * 0.25,
              gold ? 1.0 : 0.45,
              gold ? 0.88 : 0.96,
              gold ? 0.30 : 0.88,
              0.95,
              PARTICLE_ORB,
              0,
              2.5,
              -1.8,
            );
          }
          break;
        }

        case "oxygen_refilled": {
          for (let k = 0; k < (reducedMotion ? 5 : 18); k++) {
            this.spawn(
              dx + (this.rand() - 0.5) * 1.8,
              dy + (this.rand() - 0.5) * 1.0,
              (this.rand() - 0.5) * 1.8,
              -2.2 - this.rand() * 3.6,
              0.16 + this.rand() * 0.22,
              0.65 + this.rand() * 0.45,
              0.48,
              0.97,
              1.0,
              0.92,
              PARTICLE_BUBBLE,
              0,
              0.8,
              -2.4,
            );
          }
          break;
        }

        case "pickup_collected": {
          for (let k = 0; k < (reducedMotion ? 4 : 12); k++) {
            const a = (k / 12) * Math.PI * 2;
            this.spawn(
              dx,
              dy,
              Math.cos(a) * 3.4,
              Math.sin(a) * 3.4,
              0.2,
              0.42,
              1.0,
              0.88,
              0.36,
              0.95,
              PARTICLE_ORB,
              0,
              2.8,
              -0.8,
            );
          }
          break;
        }

        case "diver_damaged": {
          this.shakeTrauma = Math.min(1, this.shakeTrauma + (ev.cause === "creature" ? 0.65 : 0.24));
          for (let k = 0; k < (reducedMotion ? 4 : 14); k++) {
            const a = this.rand() * Math.PI * 2;
            const spd = 2.0 + this.rand() * 5.2;
            this.spawn(
              dx,
              dy,
              Math.cos(a) * spd,
              Math.sin(a) * spd,
              0.18 + this.rand() * 0.16,
              0.36,
              1.0,
              0.32,
              0.36,
              0.9,
              PARTICLE_ORB,
              0,
              3.2,
              -1.4,
            );
          }
          break;
        }

        default:
          break;
      }
    }
  }

  update(dt: number, state: SimState, camX: number, camY: number, settings: RenderSettings): void {
    // Decay creature white flash slots
    for (let i = 0; i < FLASH_SLOTS; i++) {
      const rem = this.flashTime[i] ?? 0;
      if (rem > 0) this.flashTime[i] = Math.max(0, rem - dt);
    }

    // Decay trauma-squared camera shake
    this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 2.1);
    if (settings.reducedMotion || this.shakeTrauma <= 0.001) {
      this.shakeX = 0;
      this.shakeY = 0;
    } else {
      const mag = this.shakeTrauma * this.shakeTrauma * 0.48 * settings.screenShakeScale;
      this.shakeX = (this.rand() * 2 - 1) * mag;
      this.shakeY = (this.rand() * 2 - 1) * mag;
    }

    // Emit ambient diver regulator bubbles, dash plume, clam fizz & sunlit marine snow
    const dive = state.dive;
    if (dive && !state.paused) {
      const rate = dive.diver.dashActive ? 0.035 : 0.24;
      this.breatheAccum += dt;
      while (this.breatheAccum >= rate) {
        this.breatheAccum -= rate;
        const backX = dive.diver.dashActive ? -dive.diver.facing * 0.85 : dive.diver.facing * 0.45;
        this.spawn(
          dive.diver.x + backX + (this.rand() - 0.5) * 0.25,
          dive.diver.y - 0.18 + (this.rand() - 0.5) * 0.2,
          (this.rand() - 0.5) * 0.7 - (dive.diver.dashActive ? dive.diver.vx * 0.2 : 0),
          -1.4 - this.rand() * 1.4,
          dive.diver.dashActive ? 0.14 + this.rand() * 0.14 : 0.11 + this.rand() * 0.11,
          0.7 + this.rand() * 0.65,
          0.76,
          0.97,
          1.0,
          0.78,
          PARTICLE_BUBBLE,
          0,
          0.9,
          -1.85,
        );
      }

      // Ready O2 clam pearls emit inviting drifting aqua bubbles
      for (let i = 0; i < dive.oxygenNodes.length; i++) {
        const n = dive.oxygenNodes[i]!;
        if (n.cooldownTicks === 0 && this.rand() < dt * 2.8) {
          this.spawn(
            n.x + (this.rand() - 0.5) * 0.5,
            n.y - 0.25,
            (this.rand() - 0.5) * 0.4,
            -1.9 - this.rand() * 1.1,
            0.13 + this.rand() * 0.14,
            0.95 + this.rand() * 0.5,
            0.42,
            0.96,
            1.0,
            0.84,
            PARTICLE_BUBBLE,
            0,
            0.5,
            -1.2,
          );
        }
      }
    }

    // Subtle sunlit plankton dust floating underwater across camera frustum
    const moteRate = settings.reducedMotion ? 0.22 : 0.08;
    this.moteAccum += dt;
    while (this.moteAccum >= moteRate) {
      this.moteAccum -= moteRate;
      const my = camY + (this.rand() - 0.5) * 16;
      if (my > 0.8) {
        this.spawn(
          camX + (this.rand() - 0.5) * 28,
          my,
          (this.rand() - 0.5) * 0.45,
          -0.25 - this.rand() * 0.3,
          0.09 + this.rand() * 0.08,
          2.1 + this.rand() * 1.6,
          0.86,
          0.99,
          0.94,
          0.42,
          PARTICLE_ORB,
          0,
          0.2,
          0,
        );
      }
    }

    // Integrate active slots in place
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this.active[i] === 0) continue;
      const nextLife = (this.life[i] ?? 0) - dt;
      if (nextLife <= 0 || (this.y[i] ?? 0) < 0.05) {
        this.active[i] = 0;
        continue;
      }
      this.life[i] = nextLife;
      const damp = Math.max(0, 1 - (this.drag[i] ?? 0) * dt);
      const nvx = (this.vx[i] ?? 0) * damp;
      const nvy = (this.vy[i] ?? 0) * damp + (this.buoyancy[i] ?? 0) * dt;
      this.vx[i] = nvx;
      this.vy[i] = nvy;
      this.x[i] = (this.x[i] ?? 0) + nvx * dt;
      this.y[i] = (this.y[i] ?? 0) + nvy * dt;
    }
  }
}
