/**
 * Fixed-capacity struct-of-arrays underwater & izakaya particle / hit-feedback system.
 *
 * ZERO per-frame heap allocations: all slots live inside typed arrays allocated
 * once at construction. Driven purely by SimState snapshots and SimEvent cues.
 */
import type { RenderSettings, SimEvent, SimState } from "../contracts/index.js";

export const MAX_PARTICLES = 640;
const FLASH_SLOTS = 32;

export const PARTICLE_SOLID = 0;
export const PARTICLE_ORB = 1;
export const PARTICLE_BUBBLE = 2;
export const PARTICLE_SLASH = 3;
export const PARTICLE_ROCK = 4;
export const PARTICLE_CORAL = 5;
export const PARTICLE_CONE = 6;
export const PARTICLE_GRAD_V = 7;
export const PARTICLE_RING = 8;
export const PARTICLE_KELP = 9;
export const PARTICLE_SPONGE = 10;
export const PARTICLE_CAPSULE = 11;
export const PARTICLE_PIXEL_BUBBLE = 12;
export const PARTICLE_PIXEL_PUFF = 13;

export class ParticlesAndVfx {
  readonly active = new Uint8Array(MAX_PARTICLES);
  readonly x = new Float32Array(MAX_PARTICLES);
  readonly y = new Float32Array(MAX_PARTICLES);
  readonly vx = new Float32Array(MAX_PARTICLES);
  readonly vy = new Float32Array(MAX_PARTICLES);
  readonly size = new Float32Array(MAX_PARTICLES);
  readonly grow = new Float32Array(MAX_PARTICLES);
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
  private damagePulse = 0;
  private shakeX = 0;
  private shakeY = 0;
  private breatheAccum = 0;
  private finAccum = 0;
  private moteAccum = 0;

  // Compact parallel fixed array tracking white hit-flash timers by creature id
  private readonly flashId = new Int32Array(FLASH_SLOTS);
  private readonly flashTime = new Float32Array(FLASH_SLOTS);

  reset(): void {
    this.active.fill(0);
    this.flashId.fill(0);
    this.flashTime.fill(0);
    this.shakeTrauma = 0;
    this.damagePulse = 0;
    this.shakeX = 0;
    this.shakeY = 0;
    this.breatheAccum = 0;
    this.finAccum = 0;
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

  getDamagePulse(): number {
    return this.damagePulse;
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
    grow = 0,
  ): void {
    const idx = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    this.active[idx] = 1;
    this.x[idx] = x;
    this.y[idx] = y;
    this.vx[idx] = vx;
    this.vy[idx] = vy;
    this.size[idx] = size;
    this.grow[idx] = grow;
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

  private findCustomerX(state: SimState, customerId: number): number {
    const sushi = state.sushi;
    if (!sushi) return 0;
    const list = sushi.customers;
    for (let j = 0; j < list.length; j++) {
      const c = list[j]!;
      if (c.id === customerId) return c.x;
    }
    return sushi.server.x;
  }

  ingestEvents(state: SimState, events: readonly SimEvent[], reducedMotion: boolean): void {
    const sushi = state.sushi;
    if (sushi) {
      for (let i = 0; i < events.length; i++) {
        const ev = events[i]!;
        switch (ev.type) {
          case "phase_changed":
            this.shakeTrauma = 0;
            this.damagePulse = 0;
            break;
          case "dish_ready": {
            // Appetizing rising savory steam plume + crisp warm pass chime ring
            this.spawn(sushi.kitchenPassX, 0.16, 0, -0.35, 0.9, 0.42, 1.0, 0.88, 0.42, 0.72, PARTICLE_RING, 0, 1.2, 0, 4.2);
            const count = reducedMotion ? 4 : 11;
            for (let k = 0; k < count; k++) {
              this.spawn(
                sushi.kitchenPassX + (this.rand() - 0.5) * 1.35,
                0.18 + (this.rand() - 0.5) * 0.18,
                (this.rand() - 0.5) * 0.75,
                -1.05 - this.rand() * 1.25,
                0.32 + this.rand() * 0.28,
                0.82 + this.rand() * 0.46,
                1.0,
                0.96,
                0.88,
                0.24,
                PARTICLE_ORB,
                0,
                0.75,
                -0.55,
                0.85,
              );
            }
            break;
          }
          case "dish_served": {
            const sx = this.findCustomerX(state, ev.customerId);
            const tipped = ev.tipGold > 0;
            // Expanding golden service burst ring
            this.spawn(sx, -0.3, 0, -0.4, 0.75, 0.44, 1.0, 0.86, 0.28, 0.85, PARTICLE_RING, 0, 1.4, 0, 5.2);
            const count = reducedMotion ? 6 : tipped ? 20 : 16;
            for (let k = 0; k < count; k++) {
              const a = this.rand() * Math.PI * 2;
              const spd = 1.6 + this.rand() * 4.1;
              const rose = ev.liked && k % 3 === 0;
              const glint = k % 5 === 0;
              this.spawn(
                sx + (this.rand() - 0.5) * 0.35,
                -0.35,
                Math.cos(a) * spd,
                Math.sin(a) * spd - 1.75,
                glint ? 0.26 : 0.17 + this.rand() * 0.14,
                0.56 + this.rand() * 0.32,
                glint ? 1.0 : 1.0,
                glint ? 0.98 : rose ? 0.40 : 0.86,
                glint ? 0.72 : rose ? 0.62 : 0.20,
                0.96,
                PARTICLE_ORB,
                0,
                2.0,
                2.4,
              );
            }
            break;
          }
          case "drink_poured": {
            const sx = this.findCustomerX(state, ev.customerId);
            const perfect = ev.grade === "perfect";
            const isBeer = ev.drink === "draft_beer";
            this.spawn(
              sx,
              -0.25,
              0,
              -0.3,
              0.7,
              0.42,
              perfect ? 1.0 : isBeer ? 1.0 : 0.30,
              perfect ? 0.90 : isBeer ? 0.80 : 0.96,
              perfect ? 0.34 : isBeer ? 0.28 : 0.60,
              0.82,
              PARTICLE_RING,
              0,
              1.4,
              0,
              perfect ? 5.6 : 3.8,
            );
            const count = reducedMotion ? 5 : perfect ? 20 : 12;
            for (let k = 0; k < count; k++) {
              const a = (k / count) * Math.PI * 2 + (this.rand() - 0.5) * 0.22;
              const spd = perfect ? 2.2 + this.rand() * 2.9 : 1.3 + this.rand() * 2.0;
              const gold = (perfect && k % 2 === 0) || isBeer;
              const bubble = k % 3 === 1;
              this.spawn(
                sx,
                -0.25,
                Math.cos(a) * spd,
                Math.sin(a) * spd - 1.25,
                perfect ? 0.22 + this.rand() * 0.08 : 0.16 + this.rand() * 0.08,
                0.56 + this.rand() * 0.28,
                gold ? 1.0 : ev.grade === "bad" ? 0.92 : 0.28,
                gold ? 0.88 : ev.grade === "bad" ? 0.44 : 0.95,
                gold ? 0.32 : ev.grade === "bad" ? 0.32 : 0.58,
                0.94,
                bubble ? PARTICLE_BUBBLE : PARTICLE_ORB,
                0,
                2.0,
                bubble ? -1.4 : 0.9,
              );
            }
            break;
          }
          case "wasabi_refilled": {
            // Tactile zesty lime-emerald mist cloud + crisp sparkle fleck burst
            this.spawn(sushi.wasabiStationX, -0.05, 0, -0.3, 0.72, 0.38, 0.44, 0.99, 0.46, 0.84, PARTICLE_RING, 0, 1.5, 0, 4.6);
            const count = reducedMotion ? 5 : 18;
            for (let k = 0; k < count; k++) {
              const a = this.rand() * Math.PI * 2;
              const spd = 1.1 + this.rand() * 3.4;
              const mist = k % 4 === 0;
              this.spawn(
                sushi.wasabiStationX + (this.rand() - 0.5) * 0.4,
                -0.05,
                Math.cos(a) * spd,
                Math.sin(a) * spd - 1.35,
                mist ? 0.36 + this.rand() * 0.18 : 0.15 + this.rand() * 0.13,
                0.48 + this.rand() * 0.30,
                mist ? 0.62 : 0.34,
                1.0,
                mist ? 0.58 : 0.40,
                mist ? 0.55 : 0.94,
                PARTICLE_ORB,
                0,
                2.3,
                mist ? -0.9 : 0.6,
                mist ? 0.75 : 0,
              );
            }
            break;
          }
          case "table_cleaned": {
            const seat = sushi.seats[ev.seatIndex];
            const sx = seat ? seat.x : sushi.server.x;
            this.spawn(sx, 0.24, 0, -0.25, 0.62, 0.36, 0.52, 0.97, 1.0, 0.82, PARTICLE_RING, 0, 1.8, 0, 4.1);
            const count = reducedMotion ? 4 : 13;
            for (let k = 0; k < count; k++) {
              const a = (k / count) * Math.PI * 2;
              const tipSpark = ev.tipGold > 0 && k % 3 === 0;
              this.spawn(
                sx,
                0.28,
                Math.cos(a) * (1.8 + this.rand() * 1.1),
                Math.sin(a) * 1.9 - 0.95,
                tipSpark ? 0.20 : 0.16,
                0.46 + this.rand() * 0.16,
                tipSpark ? 1.0 : 0.52,
                tipSpark ? 0.88 : 0.97,
                tipSpark ? 0.30 : 1.0,
                0.94,
                tipSpark ? PARTICLE_ORB : PARTICLE_BUBBLE,
                0,
                2.4,
                -0.9,
              );
            }
            break;
          }
          case "customer_left": {
            const sx = this.findCustomerX(state, ev.customerId);
            if (!ev.satisfied) {
              this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.24);
              for (let k = 0; k < (reducedMotion ? 3 : 10); k++) {
                this.spawn(
                  sx + (this.rand() - 0.5) * 0.7,
                  -0.65,
                  (this.rand() - 0.5) * 1.7,
                  -1.8 - this.rand() * 1.7,
                  0.26,
                  0.50,
                  1.0,
                  0.30,
                  0.24,
                  0.88,
                  PARTICLE_ORB,
                  0,
                  1.4,
                  -0.8,
                );
              }
            }
            break;
          }
          default:
            break;
        }
      }
      return;
    }

    const dive = state.dive;
    if (!dive) {
      for (let i = 0; i < events.length; i++) {
        if (events[i]?.type === "phase_changed") {
          this.shakeTrauma = 0;
          this.damagePulse = 0;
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
          this.spawn(dx + cx * 0.98, dy + cy * 0.98, cx * 1.2, cy * 1.2, 0.58, 0.26, 0.62, 0.98, 1.0, 0.82, PARTICLE_RING, 0, 2.2, 0, 4.4);
          const count = reducedMotion ? 4 : 11;
          for (let k = 0; k < count; k++) {
            const spread = (this.rand() - 0.5) * 0.88;
            const spd = 2.2 + this.rand() * 4.8;
            this.spawn(
              dx + cx * 0.92,
              dy + cy * 0.92,
              Math.cos(ev.angleRad + spread) * spd,
              Math.sin(ev.angleRad + spread) * spd,
              0.12 + this.rand() * 0.16,
              0.42 + this.rand() * 0.34,
              0.56,
              0.98,
              1.0,
              0.88,
              PARTICLE_BUBBLE,
              0,
              2.5,
              -2.7,
            );
          }
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.18);
          break;
        }

        case "harpoon_hit": {
          this.markCreatureFlash(ev.creatureId, 0.15);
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
          this.spawn(
            tx,
            ty,
            0,
            0,
            0.78,
            0.28,
            shock ? 0.36 : 1.0,
            shock ? 0.96 : 0.92,
            shock ? 1.0 : 0.48,
            0.94,
            PARTICLE_RING,
            0,
            1.6,
            0,
            6.8,
          );
          const count = reducedMotion ? 5 : 16;
          for (let k = 0; k < count; k++) {
            const a = this.rand() * Math.PI * 2;
            const spd = 2.4 + this.rand() * 6.8;
            const isBub = k % 4 === 0;
            this.spawn(
              tx,
              ty,
              Math.cos(a) * spd,
              Math.sin(a) * spd,
              isBub ? 0.16 + this.rand() * 0.14 : 0.14 + this.rand() * 0.18,
              isBub ? 0.48 + this.rand() * 0.26 : 0.24 + this.rand() * 0.18,
              isBub ? 0.62 : shock ? 0.35 : 1.0,
              isBub ? 0.98 : shock ? 0.96 : 0.92,
              isBub ? 1.0 : shock ? 1.0 : 0.48,
              0.96,
              isBub ? PARTICLE_BUBBLE : PARTICLE_ORB,
              0,
              isBub ? 2.1 : 4.2,
              isBub ? -2.6 : -0.4,
            );
          }
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.36);
          break;
        }

        case "harpoon_deflected": {
          const count = reducedMotion ? 4 : 10;
          for (let k = 0; k < count; k++) {
            const a = this.rand() * Math.PI * 2;
            const spd = 3.2 + this.rand() * 5.4;
            this.spawn(
              dive.harpoon.tipX,
              dive.harpoon.tipY,
              Math.cos(a) * spd,
              Math.sin(a) * spd,
              0.13,
              0.24,
              1.0,
              0.86,
              0.40,
              0.96,
              PARTICLE_SOLID,
              a,
              4.8,
              0.8,
            );
          }
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.26);
          break;
        }

        case "firearm_fired": {
          const ang = dive.diver.aimAngleRad;
          const cx = Math.cos(ang);
          const cy = Math.sin(ang);
          this.spawn(dx + cx * 1.15, dy + cy * 1.15, 0, 0, 0.88, 0.12, 1.0, 0.94, 0.56, 0.96, PARTICLE_ORB, 0, 0, 0);
          for (let k = 0; k < (reducedMotion ? 3 : 9); k++) {
            const spread = (this.rand() - 0.5) * 0.72;
            const spd = 2.8 + this.rand() * 4.8;
            this.spawn(
              dx + cx * 1.05,
              dy + cy * 1.05,
              Math.cos(ang + spread) * spd,
              Math.sin(ang + spread) * spd,
              0.11 + this.rand() * 0.13,
              0.44,
              0.72,
              0.99,
              1.0,
              0.84,
              PARTICLE_BUBBLE,
              0,
              3.0,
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
            dx + cx * 1.38,
            dy + cy * 1.38,
            cx * 1.9,
            cy * 1.9,
            2.32,
            0.17,
            0.78,
            0.99,
            1.0,
            0.95,
            PARTICLE_SLASH,
            ev.angleRad,
            3.8,
            0,
          );
          break;
        }

        case "creature_captured": {
          const gold = ev.starRank === 3;
          // Crisp twin capture pop rings + celebratory turquoise bubble & gold shimmer burst
          this.spawn(dx, dy, 0, 0, 0.92, 0.42, gold ? 1.0 : 0.34, gold ? 0.90 : 0.99, gold ? 0.30 : 0.96, 0.92, PARTICLE_RING, 0, 1.3, 0, 6.6);
          this.spawn(dx, dy, 0, 0, 0.55, 0.30, 0.88, 1.0, 1.0, 0.85, PARTICLE_RING, 0, 1.6, 0, 4.8);
          const count = reducedMotion ? 6 : 22;
          for (let k = 0; k < count; k++) {
            const a = this.rand() * Math.PI * 2;
            const spd = 1.6 + this.rand() * 4.9;
            const isBub = k % 2 === 0;
            this.spawn(
              dx + (this.rand() - 0.5) * 0.5,
              dy + (this.rand() - 0.5) * 0.5,
              Math.cos(a) * spd,
              Math.sin(a) * spd - 1.15,
              isBub ? 0.16 + this.rand() * 0.20 : 0.16 + this.rand() * 0.15,
              isBub ? 0.62 + this.rand() * 0.36 : 0.48 + this.rand() * 0.25,
              isBub ? 0.42 : gold ? 1.0 : 0.40,
              isBub ? 0.98 : gold ? 0.89 : 0.98,
              isBub ? 1.0 : gold ? 0.28 : 0.92,
              0.96,
              isBub ? PARTICLE_BUBBLE : PARTICLE_ORB,
              0,
              isBub ? 1.6 : 2.5,
              isBub ? -2.9 : -1.4,
            );
          }
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.22);
          break;
        }

        case "oxygen_refilled": {
          this.spawn(dx, dy, 0, 0, 0.85, 0.46, 0.32, 0.98, 1.0, 0.84, PARTICLE_RING, 0, 1.4, 0, 5.4);
          for (let k = 0; k < (reducedMotion ? 6 : 22); k++) {
            this.spawn(
              dx + (this.rand() - 0.5) * 1.9,
              dy + (this.rand() - 0.5) * 1.0,
              (this.rand() - 0.5) * 1.9,
              -2.3 - this.rand() * 3.8,
              0.16 + this.rand() * 0.23,
              0.68 + this.rand() * 0.48,
              0.42,
              0.98,
              1.0,
              0.94,
              PARTICLE_BUBBLE,
              0,
              0.8,
              -2.5,
            );
          }
          break;
        }

        case "drone_extracted": {
          // Rising Salvage Drone lift-off beacon rings & upward bubble-thruster plume (zero heap allocations)
          const isThreeStar = ev.starRank === 3;
          this.spawn(
            dx,
            dy - 0.4,
            0,
            -3.8,
            0.95,
            0.55,
            isThreeStar ? 1.0 : 0.34,
            isThreeStar ? 0.90 : 0.98,
            isThreeStar ? 0.30 : 1.0,
            0.94,
            PARTICLE_RING,
            0,
            0.8,
            -2.4,
            6.2,
          );
          this.spawn(dx, dy - 0.9, 0, -5.4, 0.58, 0.72, 0.48, 0.98, 1.0, 0.9, PARTICLE_RING, 0, 0.6, -3.2, 4.4);
          const count = reducedMotion ? 8 : 26;
          for (let k = 0; k < count; k++) {
            const isSpark = k % 3 === 0;
            this.spawn(
              dx + (this.rand() - 0.5) * 1.15,
              dy - this.rand() * 1.2,
              (this.rand() - 0.5) * 1.4,
              -4.2 - this.rand() * 4.6,
              isSpark ? 0.16 + this.rand() * 0.12 : 0.12 + this.rand() * 0.18,
              0.72 + this.rand() * 0.58,
              isSpark ? (isThreeStar ? 1.0 : 0.56) : 0.48,
              isSpark ? (isThreeStar ? 0.92 : 0.98) : 0.99,
              isSpark ? (isThreeStar ? 0.32 : 1.0) : 1.0,
              0.94,
              isSpark ? PARTICLE_ORB : PARTICLE_BUBBLE,
              0,
              0.7,
              -3.4,
            );
          }
          break;
        }

        case "pickup_collected": {
          this.spawn(dx, dy, 0, 0, 0.65, 0.34, 1.0, 0.90, 0.38, 0.82, PARTICLE_RING, 0, 1.8, 0, 4.8);
          for (let k = 0; k < (reducedMotion ? 4 : 14); k++) {
            const a = (k / 14) * Math.PI * 2;
            this.spawn(
              dx,
              dy,
              Math.cos(a) * 3.6,
              Math.sin(a) * 3.6,
              0.20,
              0.44,
              1.0,
              0.89,
              0.34,
              0.96,
              PARTICLE_ORB,
              0,
              2.8,
              -0.8,
            );
          }
          break;
        }

        case "diver_damaged": {
          const isBite = ev.cause === "creature";
          this.shakeTrauma = Math.min(1, this.shakeTrauma + (isBite ? 0.72 : 0.24));
          this.damagePulse = Math.max(
            this.damagePulse,
            isBite ? 1.0 : ev.cause === "hazard" ? 0.80 : 0.36,
          );
          if (isBite) {
            this.spawn(dx, dy, 0, 0, 0.95, 0.34, 1.0, 0.22, 0.28, 0.92, PARTICLE_RING, 0, 1.5, 0, 7.6);
          }
          for (let k = 0; k < (reducedMotion ? 4 : isBite ? 18 : 10); k++) {
            const a = this.rand() * Math.PI * 2;
            const spd = 2.2 + this.rand() * 5.8;
            this.spawn(
              dx,
              dy,
              Math.cos(a) * spd,
              Math.sin(a) * spd,
              0.18 + this.rand() * 0.18,
              0.38,
              1.0,
              0.26,
              0.32,
              0.92,
              PARTICLE_ORB,
              0,
              3.0,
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
    for (let i = 0; i < FLASH_SLOTS; i++) {
      const rem = this.flashTime[i] ?? 0;
      if (rem > 0) this.flashTime[i] = Math.max(0, rem - dt);
    }

    this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 2.05);
    this.damagePulse = Math.max(0, this.damagePulse - dt * 2.4);
    if (settings.reducedMotion || this.shakeTrauma <= 0.001) {
      this.shakeX = 0;
      this.shakeY = 0;
    } else {
      const mag = this.shakeTrauma * this.shakeTrauma * 0.48 * settings.screenShakeScale;
      this.shakeX = (this.rand() * 2 - 1) * mag;
      this.shakeY = (this.rand() * 2 - 1) * mag;
    }

    const dive = state.dive;
    if (dive && !state.paused) {
      // Regulator exhalation bubbles drifting gracefully upward from mask
      const rate = dive.diver.dashActive ? 0.04 : 0.20;
      this.breatheAccum += dt;
      while (this.breatheAccum >= rate) {
        this.breatheAccum -= rate;
        this.spawn(
          dive.diver.x + dive.diver.facing * 0.56 + (this.rand() - 0.5) * 0.18,
          dive.diver.y - 0.22 + (this.rand() - 0.5) * 0.14,
          (this.rand() - 0.5) * 0.55 - dive.diver.vx * 0.08,
          -1.45 - this.rand() * 1.35,
          0.11 + this.rand() * 0.13,
          0.78 + this.rand() * 0.65,
          0.56,
          0.99,
          1.0,
          0.84,
          PARTICLE_BUBBLE,
          0,
          0.85,
          -1.9,
        );
      }

      // Crisp turquoise fin-kick bubble & slipstream trail behind diver flippers
      const swimSpd = Math.hypot(dive.diver.vx, dive.diver.vy);
      if (swimSpd > 0.65 || dive.diver.dashActive) {
        // Denser, finer pixel-bubble plume: many tiny crisp bubbles instead of a few large rounds
        const finRate = settings.reducedMotion ? 0.12 : dive.diver.dashActive ? 0.014 : 0.026;
        this.finAccum += dt;
        const tailX = dive.diver.x - dive.diver.facing * 1.12;
        const tailY = dive.diver.y + 0.12;
        while (this.finAccum >= finRate) {
          this.finAccum -= finRate;
          const kickOff = (this.rand() - 0.5) * 0.5;
          const roll = this.rand();
          const isPearl = !dive.diver.dashActive && roll < 0.12;
          const isRound = roll > 0.9;
          this.spawn(
            tailX + (this.rand() - 0.5) * 0.3,
            tailY + kickOff,
            -dive.diver.vx * 0.26 + (this.rand() - 0.5) * 0.75,
            -dive.diver.vy * 0.18 - 0.6 - this.rand() * 0.9,
            isRound ? 0.12 + this.rand() * 0.08 : dive.diver.dashActive ? 0.1 + this.rand() * 0.08 : 0.065 + this.rand() * 0.075,
            dive.diver.dashActive ? 0.7 + this.rand() * 0.45 : 0.6 + this.rand() * 0.45,
            isPearl ? 0.22 : 0.72,
            0.97,
            1.0,
            dive.diver.dashActive ? 0.94 : 0.86,
            isPearl ? PARTICLE_ORB : isRound ? PARTICLE_BUBBLE : PARTICLE_PIXEL_BUBBLE,
            0,
            1.45,
            isPearl ? -0.6 : -1.75,
          );
        }
      }

      // Ready O2 clam pearls emit inviting rising aqua bubbles
      for (let i = 0; i < dive.oxygenNodes.length; i++) {
        const n = dive.oxygenNodes[i]!;
        if (n.cooldownTicks === 0 && this.rand() < dt * 3.1) {
          this.spawn(
            n.x + (this.rand() - 0.5) * 0.55,
            n.y - 0.25,
            (this.rand() - 0.5) * 0.4,
            -1.95 - this.rand() * 1.15,
            0.13 + this.rand() * 0.15,
            0.95 + this.rand() * 0.5,
            0.34,
            0.98,
            1.0,
            0.88,
            PARTICLE_BUBBLE,
            0,
            0.5,
            -1.25,
          );
        }
      }
    }

    const isSushiPhase =
      state.phase === "sushi_prep" || state.phase === "sushi_service" || state.phase === "night_summary";

    if (isSushiPhase) {
      const sushi = state.sushi;
      if (sushi && !state.paused) {
        let cookingActive = false;
        for (let i = 0; i < sushi.cookingSlots.length; i++) {
          if (sushi.cookingSlots[i]!.recipeId !== null) {
            cookingActive = true;
            break;
          }
        }
        this.breatheAccum += dt;
        const steamRate = settings.reducedMotion ? 0.34 : 0.115;
        while (this.breatheAccum >= steamRate) {
          this.breatheAccum -= steamRate;
          // Fragrant pale-jade steam ribbon drifting from cast-iron green tea urn
          this.spawn(
            sushi.drinkStationX + 0.22 + (this.rand() - 0.5) * 0.26,
            -0.68,
            (this.rand() - 0.5) * 0.26,
            -0.88 - this.rand() * 0.56,
            0.22 + this.rand() * 0.18,
            1.15 + this.rand() * 0.45,
            0.88,
            0.99,
            0.90,
            0.36,
            PARTICLE_PIXEL_PUFF,
            0,
            0.48,
            -0.36,
            0.52,
          );
          // Sizzling warm ivory steam puffs curling beneath Chef Kuro's kitchen pass hood
          if (cookingActive || sushi.passPlates.length > 0) {
            this.spawn(
              sushi.kitchenPassX + (this.rand() - 0.5) * 1.25,
              -0.05,
              (this.rand() - 0.5) * 0.36,
              -1.08 - this.rand() * 0.72,
              0.28 + this.rand() * 0.24,
              1.05 + this.rand() * 0.45,
              1.0,
              0.96,
              0.86,
              0.14,
              PARTICLE_PIXEL_PUFF,
              0,
              0.56,
              -0.38,
              0.68,
            );
          }
          // Pixel steam wisps curling up off freshly served nigiri plates
          for (let i = 0; i < sushi.customers.length; i++) {
            const c = sushi.customers[i]!;
            if (c.state !== "eating" || this.rand() > 0.7) continue;
            this.spawn(
              c.x - 0.1 + (this.rand() - 0.5) * 0.5,
              -0.02,
              (this.rand() - 0.5) * 0.2,
              -0.7 - this.rand() * 0.45,
              0.16 + this.rand() * 0.12,
              0.95 + this.rand() * 0.4,
              0.98,
              0.97,
              0.92,
              0.42,
              PARTICLE_PIXEL_PUFF,
              0,
              0.45,
              -0.3,
              0.5,
            );
          }
          // Soft ambient savory steam curl rising toward the right-side stainless exhaust hood
          if (this.rand() < 0.55) {
            const hoodX = Math.max(9.2, sushi.trashBinX - 0.85);
            this.spawn(
              hoodX + (this.rand() - 0.5) * 1.35,
              -0.42,
              (this.rand() - 0.5) * 0.22,
              -0.92 - this.rand() * 0.52,
              0.24 + this.rand() * 0.22,
              1.0 + this.rand() * 0.42,
              0.98,
              0.95,
              0.88,
              0.26,
              PARTICLE_ORB,
              0,
              0.42,
              -0.34,
              0.58,
            );
          }
          if (sushi.server.moveMode === "sprint") {
            this.spawn(
              sushi.server.x - sushi.server.facing * 0.65,
              3.32,
              -sushi.server.facing * (1.2 + this.rand() * 0.9),
              -0.35 - this.rand() * 0.4,
              0.24 + this.rand() * 0.12,
              0.34,
              0.99,
              0.88,
              0.66,
              0.50,
              PARTICLE_ORB,
              0,
              3.2,
              -0.2,
            );
          }
        }
      }

      // Warm floating amber lantern dust motes across the breezy veranda
      const moteRate = settings.reducedMotion ? 0.34 : 0.14;
      this.moteAccum += dt;
      while (this.moteAccum >= moteRate) {
        this.moteAccum -= moteRate;
        this.spawn(
          camX + (this.rand() - 0.5) * 23,
          camY + (this.rand() - 0.5) * 10,
          (this.rand() - 0.5) * 0.36,
          -0.16 - this.rand() * 0.24,
          0.10 + this.rand() * 0.08,
          2.2 + this.rand() * 1.4,
          1.0,
          0.84,
          0.44,
          0.38,
          PARTICLE_ORB,
          0,
          0.15,
          0,
        );
      }
    } else {
      // Drifting sunlit marine snow (Shallows/Medium) & eerie glowing teal bioluminescent motes (Depths)
      const moteRate = settings.reducedMotion ? 0.22 : 0.068;
      this.moteAccum += dt;
      while (this.moteAccum >= moteRate) {
        this.moteAccum -= moteRate;
        const my = camY + (this.rand() - 0.5) * 16.5;
        if (my > 0.7) {
          const isDeep = my >= 126;
          this.spawn(
            camX + (this.rand() - 0.5) * 29,
            my,
            (this.rand() - 0.5) * 0.46,
            -0.22 - this.rand() * 0.30,
            isDeep ? 0.11 + this.rand() * 0.10 : 0.09 + this.rand() * 0.08,
            2.2 + this.rand() * 1.6,
            isDeep ? 0.22 : 0.84,
            isDeep ? 0.98 : 0.99,
            isDeep ? 0.92 : 0.94,
            isDeep ? 0.56 : 0.42,
            PARTICLE_ORB,
            0,
            0.2,
            0,
          );
        }
      }
    }

    // Integrate active slots in place
    const topClipY = isSushiPhase ? -8.5 : 0.05;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this.active[i] === 0) continue;
      const nextLife = (this.life[i] ?? 0) - dt;
      if (nextLife <= 0 || (this.y[i] ?? 0) < topClipY) {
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
      const gRate = this.grow[i] ?? 0;
      if (gRate !== 0) {
        this.size[i] = (this.size[i] ?? 0.15) + gRate * dt;
      }
    }
  }
}
