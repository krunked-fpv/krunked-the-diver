import { describe, expect, it } from "vitest";
import {
  createInitialSimState,
  createNeutralInputFrame,
  type DiveCreature,
  type InputFrame,
  type SimEvent,
  type SimState,
} from "../contracts/index.js";
import {
  EQUIPPED_TIP_KEY,
  O2_BOOSTER_REFILL_AMOUNT,
  UV_FLARE_STUN_TICKS,
  encodeHarpoonTip,
  getSpeciesById,
  harpoonTipKey,
} from "../data/index.js";
import { computeAdaptiveCamera, computeBossArenaCameraTarget } from "../render/WebGL2DiverRenderer.js";
import {
  applySetMenuSlot,
  createDiveState,
  createSeededDebugSushiService,
  createSushiPrepState,
  finalizeSimState,
  getActiveBossHud,
  getBlueHoleHazards,
  getBossDefinition,
  hashSimState,
  isThermalVentErupting,
  openSushiService,
  resolveSushiInteractTarget,
  settleDiveExtraction,
  stepSim,
} from "./index.js";

function stepWith(
  state: SimState,
  partial: Partial<InputFrame>,
): { state: SimState; events: readonly SimEvent[] } {
  return stepSim(state, { ...createNeutralInputFrame(state.tick + 1), ...partial });
}

function startDive(seed: number, gearOverrides: Partial<SimState["meta"]["gear"]> = {}): SimState {
  let s = createInitialSimState(seed);
  s = stepWith(s, { command: { type: "start_new_game", seed } }).state;
  if (Object.keys(gearOverrides).length > 0) {
    s = finalizeSimState({
      ...s,
      meta: { ...s.meta, gear: { ...s.meta.gear, ...gearOverrides } },
    });
  }
  return stepWith(s, { command: { type: "launch_dive" } }).state;
}

describe("Playtest Fix Wave Regressions (P0/P1/P2)", () => {
  it("[P0] clears Boss HUD and Boss Arena Camera immediately when retreating from a damaged boss (seed 2002)", () => {
    const base = createInitialSimState(2002);
    const dive = createDiveState(base.meta, 2002, 1, false, "sunny");
    const squid = dive.creatures.find((c) => c.speciesId === "boss_giant_squid")!;
    const squidDef = getBossDefinition("boss_giant_squid")!;

    // Inside lair: damaged Giant Squid activates Boss HUD & Boss Arena Camera
    const inLairDive = {
      ...dive,
      depthMeters: squidDef.lairAnchorY,
      currentZone: "abyssal_depths" as const,
      diver: { ...dive.diver, x: squidDef.lairAnchorX + 8, y: squidDef.lairAnchorY },
      creatures: dive.creatures.map((c) =>
        c.id === squid.id ? { ...c, hp: c.maxHp - 10, aggroTargetActive: true } : c,
      ),
    };
    const framing = computeAdaptiveCamera("dive", 16 / 9);
    expect(getActiveBossHud(inLairDive)?.speciesId).toBe("boss_giant_squid");
    expect(
      computeBossArenaCameraTarget(inLairDive, inLairDive.diver.x, inLairDive.diver.y, 0, framing, 16 / 9).active,
    ).toBe(true);

    // Retreated up to y=5m Shallows: Boss HUD clears and camera stays locked cleanly on the diver
    const retreatedDive = {
      ...inLairDive,
      depthMeters: 5,
      currentZone: "reef_shallows" as const,
      diver: { ...dive.diver, x: 0, y: 5 },
    };
    expect(getActiveBossHud(retreatedDive)).toBeNull();
    const cam = computeBossArenaCameraTarget(retreatedDive, 0, 5, 0, framing, 16 / 9);
    expect(cam.active).toBe(false);
    expect(Math.abs(cam.targetCamY - 5)).toBeLessThan(1.5);
  });

  it("[P1] UV Flare recovers non-boss predators after stun expires and preserves subdued sleeping/netted captures (seed 0x11223344)", () => {
    let s = startDive(0x11223344);
    const dive = s.dive!;
    const predId = dive.nextEntityId;
    const sleepId = dive.nextEntityId + 1;
    const pred: DiveCreature = {
      id: predId,
      speciesId: "razor_barracuda",
      x: dive.diver.x + 3.0,
      y: dive.diver.y,
      vx: 0,
      vy: 0,
      facing: -1,
      radius: 1.0,
      hp: 40,
      maxHp: 40,
      behavior: "territorial",
      aiState: "patrol",
      stateTicks: 0,
      aggroTargetActive: false,
      sleepGauge: 0,
      sleepMaxGauge: 75,
      stunTicks: 0,
      shockTicks: 0,
      poisonTicks: 0,
      burnTicks: 0,
      carvesRemaining: 0,
      potentialStar: 3,
      patrolOriginX: dive.diver.x + 3.0,
      patrolOriginY: dive.diver.y,
      weightKg: 3.6,
    };
    const sleeper: DiveCreature = {
      ...pred,
      id: sleepId,
      speciesId: "crimson_saw_shark",
      behavior: "aggressive_pursuit",
      aiState: "sleeping",
      stateTicks: 400,
      sleepGauge: 140,
      sleepMaxGauge: 140,
      x: dive.diver.x - 3.0,
      patrolOriginX: dive.diver.x - 3.0,
    };
    s = finalizeSimState({
      ...s,
      dive: {
        ...dive,
        creatures: [...dive.creatures, pred, sleeper],
        nextEntityId: dive.nextEntityId + 2,
        reserveFirearm: {
          weaponId: "uv_flare",
          tier: 1,
          ammoInMag: 2,
          magCapacity: 2,
          reserveAmmo: 0,
          cooldownTicks: 0,
          reloadTicks: 0,
        },
      },
    });

    s = stepWith(s, { useGadgetPressed: true }).state;
    expect(s.dive!.creatures.find((c) => c.id === predId)!.aiState).toBe("stunned");
    expect(s.dive!.creatures.find((c) => c.id === sleepId)!.aiState).toBe("sleeping");

    for (let i = 0; i < UV_FLARE_STUN_TICKS + 20; i++) {
      s = stepWith(s, {}).state;
    }
    const laterPred = s.dive!.creatures.find((c) => c.id === predId)!;
    const laterSleeper = s.dive!.creatures.find((c) => c.id === sleepId)!;
    expect(laterPred.aiState).not.toBe("stunned");
    expect(laterPred.stunTicks).toBe(0);
    expect(laterSleeper.aiState).toBe("sleeping");
  });

  it("[P1] hydrothermal vent damage breaks active Harpoon Struggle and RMB/Esc abort hooked phase without pausing (seed 0x55aa7711)", () => {
    const s = startDive(0x55aa7711);
    const dive = s.dive!;
    const hazards = getBlueHoleHazards(dive.layoutSeed);
    const vent = hazards.thermalVents[0]!;
    let eruptTick = 0;
    for (let t = 0; t < vent.cycleTicks; t++) {
      if (isThermalVentErupting(vent, t)) {
        eruptTick = t;
        break;
      }
    }

    const fishId = dive.nextEntityId;
    const hookedFish: DiveCreature = {
      id: fishId,
      speciesId: "amber_snapper",
      x: vent.x + 2,
      y: vent.y - 1,
      vx: 0,
      vy: 0,
      facing: 1,
      radius: 0.78,
      hp: 10,
      maxHp: 22,
      behavior: "passive_wander",
      aiState: "hooked",
      stateTicks: 0,
      aggroTargetActive: false,
      sleepGauge: 0,
      sleepMaxGauge: 45,
      stunTicks: 0,
      shockTicks: 0,
      poisonTicks: 0,
      burnTicks: 0,
      carvesRemaining: 0,
      potentialStar: 2,
      patrolOriginX: vent.x + 2,
      patrolOriginY: vent.y - 1,
      weightKg: 1.9,
    };

    const sVent = finalizeSimState({
      ...s,
      dive: {
        ...dive,
        elapsedTicks: eruptTick,
        depthMeters: vent.y - 1,
        diver: { ...dive.diver, x: vent.x, y: vent.y - 1, invulnTicks: 0, oxygen: 100 },
        harpoon: {
          ...dive.harpoon,
          phase: "struggle",
          hookedCreatureId: fishId,
          struggle: {
            kind: "tap",
            targetCreatureId: fishId,
            gauge: 40,
            maxGauge: 100,
            drainPerSec: 18,
            pointerPos: 0.5,
            pointerDir: 1,
            expectedSide: -1,
            elapsedTicks: 5,
          },
        },
        creatures: [...dive.creatures, hookedFish],
        nextEntityId: dive.nextEntityId + 1,
      },
    });
    const ventRes = stepWith(sVent, {});
    expect(ventRes.events.some((e) => e.type === "diver_damaged" && e.cause === "hazard")).toBe(true);
    expect(ventRes.state.dive!.harpoon.phase).toBe("retracting");
    expect(ventRes.state.dive!.harpoon.struggle).toBeNull();

    // Hooked pre-struggle window (0.14s) aborts cleanly via RMB or Esc without pausing
    const sHooked = finalizeSimState({
      ...s,
      dive: {
        ...dive,
        harpoon: { ...dive.harpoon, phase: "hooked", hookedCreatureId: fishId, phaseTimerSec: 0.14, struggle: null },
        creatures: [...dive.creatures, { ...hookedFish, x: dive.diver.x + 3, y: dive.diver.y }],
        nextEntityId: dive.nextEntityId + 1,
      },
    });
    const rmbRes = stepWith(sHooked, { cancelPressed: true }).state;
    const escRes = stepWith(sHooked, { pausePressed: true, cancelPressed: true }).state;
    expect(rmbRes.dive!.harpoon.phase).toBe("retracting");
    expect(escRes.paused).toBe(false);
    expect(escRes.dive!.harpoon.phase).toBe("retracting");
  });

  it("[P1] pressing Esc during O2-depleted 1-Item Emergency Rescue does not pause or block keyboard confirm (seed 4004)", () => {
    let s = startDive(4004);
    s = finalizeSimState({
      ...s,
      dive: {
        ...s.dive!,
        exitReason: "oxygen_depleted",
        diver: { ...s.dive!.diver, oxygen: 0, action: "blackout" },
        bag: [
          { uid: 901, kind: "fish_whole", itemId: "sunburst_tang", speciesId: "sunburst_tang", quantity: 1, unitWeightKg: 1.5, starRank: 2 },
          { uid: 902, kind: "fish_whole", itemId: "amber_snapper", speciesId: "amber_snapper", quantity: 1, unitWeightKg: 2.2, starRank: 3 },
        ],
      },
    });
    s = stepWith(s, { pausePressed: true, cancelPressed: true }).state;
    expect(s.paused).toBe(false);
    const settled = stepWith(s, { confirmPressed: true }).state;
    expect(settled.phase).toBe("dive_summary");
  });

  it("[P1] processes urgent dive utility inputs (O2 Booster [G], Drone [F], Weapon Swap) during hitstop frames (seed 8008)", () => {
    let s = startDive(8008, { salvageDroneLevel: 1 });
    const dive = s.dive!;
    s = finalizeSimState({
      ...s,
      hitstopTicks: 3,
      dive: {
        ...dive,
        diver: { ...dive.diver, oxygen: 50, maxOxygen: 100, hitFreezeTicks: 0 },
        reserveFirearm: {
          weaponId: "o2_booster",
          tier: 1,
          ammoInMag: 2,
          magCapacity: 2,
          reserveAmmo: 0,
          cooldownTicks: 0,
          reloadTicks: 0,
        },
        bag: [
          { uid: 401, kind: "fish_whole", itemId: "amber_snapper", speciesId: "amber_snapper", quantity: 1, unitWeightKg: 2.0, starRank: 2 },
        ],
      },
    });

    const afterGadget = stepWith(s, { useGadgetPressed: true }).state;
    expect(afterGadget.hitstopTicks).toBe(2);
    expect(afterGadget.dive!.diver.oxygen).toBe(50 + O2_BOOSTER_REFILL_AMOUNT);
    expect(afterGadget.dive!.reserveFirearm?.ammoInMag).toBe(1);

    const afterDrone = stepWith(afterGadget, { droneExtractPressed: true }).state;
    expect(afterDrone.hitstopTicks).toBe(1);
    expect(afterDrone.dive!.droneExtractionsRemaining).toBe(0);
    expect(afterDrone.dive!.bag[0]?.droneExtracted).toBe(true);

    const afterSwap = stepWith(afterDrone, { weaponSwapPressed: true }).state;
    expect(afterSwap.hitstopTicks).toBe(0);
    expect(afterSwap.dive!.activeSlot).toBe("firearm");
  });

  it("[P2] prevents knife-reeling carvable double-state glitch and DoT 0-HP hooked zombies (seeds 0x13572468 & 6006)", () => {
    // 1. Slashing a reeling carvable bluefin_tuna releases the harpoon cleanly instead of reeling the carcass whole
    let sTuna = startDive(0x13572468);
    const d1 = sTuna.dive!;
    const tunaId = d1.nextEntityId;
    const tuna: DiveCreature = {
      id: tunaId,
      speciesId: "bluefin_tuna",
      x: d1.diver.x + 3.0,
      y: d1.diver.y,
      vx: 0,
      vy: 0,
      facing: 1,
      radius: 1.38,
      hp: 5,
      maxHp: 82,
      behavior: "skittish",
      aiState: "hooked",
      stateTicks: 0,
      aggroTargetActive: false,
      sleepGauge: 0,
      sleepMaxGauge: 120,
      stunTicks: 0,
      shockTicks: 0,
      poisonTicks: 0,
      burnTicks: 0,
      carvesRemaining: 3,
      potentialStar: 2,
      patrolOriginX: d1.diver.x + 3.0,
      patrolOriginY: d1.diver.y,
      weightKg: 7.4,
    };
    sTuna = finalizeSimState({
      ...sTuna,
      dive: {
        ...d1,
        diver: { ...d1.diver, aimAngleRad: 0, facing: 1 },
        harpoon: { ...d1.harpoon, phase: "reeling", hookedCreatureId: tunaId, tipX: d1.diver.x + 3.0, tipY: d1.diver.y },
        creatures: [...d1.creatures, tuna],
        nextEntityId: d1.nextEntityId + 1,
      },
    });
    sTuna = stepWith(sTuna, { secondaryPressed: true, aimX: 1, aimY: 0 }).state;
    expect(sTuna.dive!.creatures.find((c) => c.id === tunaId)!.aiState).toBe("carvable");
    expect(sTuna.dive!.harpoon.phase).toBe("retracting");
    for (let i = 0; i < 20; i++) sTuna = stepWith(sTuna, {}).state;
    expect(sTuna.dive!.bag.some((b) => b.speciesId === "bluefin_tuna" && b.kind === "fish_whole")).toBe(false);

    // 2. Poison DoT draining hooked fish to 0 HP followed by QTE abort defeats it instead of creating a 0-HP zombie
    let sDot = startDive(6006);
    const d2 = sDot.dive!;
    const fish = d2.creatures.find((c) => c.behavior === "passive_wander")!;
    sDot = finalizeSimState({
      ...sDot,
      dive: {
        ...d2,
        creatures: d2.creatures.map((c) =>
          c.id === fish.id ? { ...c, x: d2.diver.x + 3, y: d2.diver.y, hp: 2, aiState: "hooked", poisonTicks: 50 } : c,
        ),
        harpoon: {
          ...d2.harpoon,
          phase: "struggle",
          tip: "poison",
          hookedCreatureId: fish.id,
          struggle: {
            kind: "tap",
            targetCreatureId: fish.id,
            gauge: 50,
            maxGauge: 100,
            drainPerSec: 15,
            pointerPos: 0.5,
            pointerDir: 1,
            expectedSide: -1,
            elapsedTicks: 10,
          },
        },
      },
    });
    for (let i = 0; i < 30; i++) sDot = stepWith(sDot, {}).state;
    sDot = stepWith(sDot, { cancelPressed: true }).state;
    const postFish = sDot.dive!.creatures.find((c) => c.id === fish.id)!;
    expect(postFish.aiState).toBe("dead");
  });

  it("[P2] blocks carve-then-drone fillet double-dip, blocks hand-bagging sleeping apex sharks, and protects sleeping/armored targets from Shock chain lightning", () => {
    // 1. Carving 2/3 of Giant Squid then deploying Salvage Drone yields <= 12 fillets (seed 0x99887766)
    let sCarve = startDive(0x99887766, { salvageDroneLevel: 1 });
    const dCarve = sCarve.dive!;
    const squidId = dCarve.nextEntityId;
    sCarve = finalizeSimState({
      ...sCarve,
      dive: {
        ...dCarve,
        droneExtractionsRemaining: 1,
        creatures: [
          ...dCarve.creatures,
          {
            id: squidId,
            speciesId: "boss_giant_squid",
            x: dCarve.diver.x + 1.0,
            y: dCarve.diver.y,
            vx: 0,
            vy: 0,
            facing: 1,
            radius: 2.6,
            hp: 0,
            maxHp: 650,
            behavior: "boss",
            aiState: "carvable",
            stateTicks: 0,
            aggroTargetActive: false,
            sleepGauge: 10,
            sleepMaxGauge: 999,
            stunTicks: 0,
            shockTicks: 0,
            poisonTicks: 0,
            burnTicks: 0,
            carvesRemaining: 3,
            potentialStar: 3,
            patrolOriginX: dCarve.diver.x + 1.0,
            patrolOriginY: dCarve.diver.y,
            weightKg: 14.0,
          },
        ],
        nextEntityId: dCarve.nextEntityId + 1,
      },
    });
    sCarve = stepWith(sCarve, { interactPressed: true }).state;
    sCarve = stepWith(sCarve, { interactPressed: true }).state;
    sCarve = stepWith(sCarve, { droneExtractPressed: true }).state;
    const settled = settleDiveExtraction(sCarve, sCarve.dive!, "surfaced", sCarve.tick + 1, []);
    expect(settled.meta.pantry["boss_giant_squid"] ?? 0).toBeLessThanOrEqual(12);

    // 2. Sleeping Apex Shark cannot be hand-bagged via [Space] with 0 drone charges (seed 5005)
    let sApex = startDive(5005);
    const dApex = sApex.dive!;
    const shark = dApex.creatures.find((c) => getSpeciesById(c.speciesId)?.isApexPredator)!;
    sApex = finalizeSimState({
      ...sApex,
      dive: {
        ...dApex,
        droneExtractionsRemaining: 0,
        diver: { ...dApex.diver, x: shark.x + 0.5, y: shark.y },
        creatures: dApex.creatures.map((c) =>
          c.id === shark.id ? { ...c, aiState: "sleeping", stateTicks: 200, sleepGauge: c.sleepMaxGauge } : c,
        ),
      },
    });
    sApex = stepWith(sApex, { interactPressed: true }).state;
    expect(sApex.dive!.bag.some((b) => b.speciesId === shark.speciesId)).toBe(false);

    // 3. Shock Harpoon chain lightning skips sleeping 3★ fish and respects Mantis Shrimp frontal armor
    let sShock = startDive(0x44332211, {
      divingSuitLevel: 5,
      weaponBlueprints: {
        [harpoonTipKey("shock")]: 3,
        [EQUIPPED_TIP_KEY]: encodeHarpoonTip("shock"),
      },
    });
    const dShock = sShock.dive!;
    const mantis = dShock.creatures.find((c) => c.speciesId === "boss_mantis_shrimp")!;
    const baitId = dShock.nextEntityId;
    const sleepSardineId = dShock.nextEntityId + 1;
    const bait: DiveCreature = {
      id: baitId,
      speciesId: "pale_grenadier",
      x: mantis.x + 3.5,
      y: mantis.y,
      vx: 0,
      vy: 0,
      facing: -1,
      radius: 0.9,
      hp: 60,
      maxHp: 60,
      behavior: "passive_school",
      aiState: "patrol",
      stateTicks: 0,
      aggroTargetActive: false,
      sleepGauge: 0,
      sleepMaxGauge: 90,
      stunTicks: 0,
      shockTicks: 0,
      poisonTicks: 0,
      burnTicks: 0,
      carvesRemaining: 0,
      potentialStar: 3,
      patrolOriginX: mantis.x + 3.5,
      patrolOriginY: mantis.y,
      weightKg: 3.8,
    };
    const sleepSardine: DiveCreature = {
      ...bait,
      id: sleepSardineId,
      speciesId: "cobalt_sardine",
      x: mantis.x + 3.5,
      y: mantis.y - 1.8,
      hp: 8,
      maxHp: 8,
      aiState: "sleeping",
      stateTicks: 300,
      sleepGauge: 20,
      sleepMaxGauge: 20,
      weightKg: 0.5,
    };
    sShock = finalizeSimState({
      ...sShock,
      dive: {
        ...dShock,
        diver: { ...dShock.diver, x: mantis.x + 6.5, y: mantis.y, aimAngleRad: Math.PI, facing: -1 },
        creatures: [
          ...dShock.creatures.map((c) => (c.id === mantis.id ? { ...c, facing: 1 as const, hp: 20 } : c)),
          bait,
          sleepSardine,
        ],
        nextEntityId: dShock.nextEntityId + 2,
      },
    });
    sShock = stepWith(sShock, { aimX: -1, aimY: 0, primaryPressed: true }).state;
    for (let i = 0; i < 8; i++) sShock = stepWith(sShock, {}).state;
    expect(sShock.dive!.creatures.find((c) => c.id === mantis.id)!.hp).toBe(20);
    expect(sShock.dive!.creatures.find((c) => c.id === sleepSardineId)!.aiState).toBe("sleeping");
  });

  it("[P1/P2] fixes Sushi tray duplicate-drink pour, 240ms tap autofail, returned-plate duplicate cook & debug warp parity (seeds 0x336699cc, 9009, 1111)", () => {
    // 1. Tray-aware drink target resolution (seed 0x336699cc)
    let s = createInitialSimState(0x336699cc);
    s = stepWith(s, { command: { type: "start_new_game", seed: 0x336699cc } }).state;
    s = finalizeSimState({
      ...s,
      meta: {
        ...s.meta,
        pantry: { sunburst_tang: 10, amber_snapper: 10 },
        reputation: { ...s.meta.reputation, rank: "silver", likes: 50, highestDishTaste: 80 },
      },
    });
    s = stepWith(s, { command: { type: "enter_sushi_prep" } }).state;
    s = stepWith(s, {
      command: { type: "set_menu_slot", slotIndex: 0, recipeId: "sushi_sunburst_tang", servings: 5, autoSupply: true },
    }).state;
    s = stepWith(s, { command: { type: "open_sushi_service" } }).state;

    const su = s.sushi!;
    const custBeer = {
      id: 10,
      archetypeId: "guest_a",
      tierLevel: 2,
      seatIndex: 0,
      x: su.seats[0]!.x,
      state: "waiting_drink" as const,
      stateTimerSec: 12.0,
      maxWaitSec: 26,
      angerTimerSec: 0,
      maxAngerSec: 6,
      wantsDrink: "draft_beer" as const,
      drinkServedGrade: null,
      orderedRecipeId: null,
      likesRollReady: false,
      satisfaction: 1,
      isPartyGuest: false,
    };
    const custTea = {
      ...custBeer,
      id: 11,
      seatIndex: 1,
      x: su.seats[1]!.x,
      stateTimerSec: 4.0,
      wantsDrink: "green_tea" as const,
    };
    const carryingBeer = {
      ...su,
      server: {
        ...su.server,
        x: su.drinkStationX,
        tray: [
          {
            kind: "drink" as const,
            recipeOrDrinkId: "draft_beer",
            taste: 100,
            priceGold: 22,
            pourGrade: "perfect" as const,
          },
        ],
      },
      customers: [custBeer, custTea],
    };
    const targetBoth = resolveSushiInteractTarget(carryingBeer);
    expect(targetBoth?.kind).toBe("pour");
    if (targetBoth?.kind === "pour") {
      expect(targetBoth.drink).toBe("green_tea");
      expect(targetBoth.seatIndex).toBe(1);
    }
    expect(resolveSushiInteractTarget({ ...carryingBeer, customers: [custBeer] })).toBeNull();

    // 2. Holding Space ~240ms (12 ticks) while opening Draft Beer tap does not auto-fail as 'bad' (seed 9009)
    const base9 = createInitialSimState(9009);
    const meta9 = {
      ...base9.meta,
      pantry: { sunburst_tang: 10 },
      reputation: { ...base9.meta.reputation, rank: "silver" as const, likes: 40, highestDishTaste: 85 },
    };
    const prep9 = createSushiPrepState(3, false, "silver", []);
    const slotted = applySetMenuSlot(meta9, prep9, 0, "sushi_sunburst_tang", 4, true, 1, []);
    const opened9 = openSushiService(
      { ...base9, phase: "sushi_prep", day: 3, meta: slotted.meta, sushi: slotted.sushi },
      2,
      [],
    )!;
    let sPour = finalizeSimState({
      ...opened9,
      sushi: {
        ...opened9.sushi!,
        server: { ...opened9.sushi!.server, x: opened9.sushi!.drinkStationX },
        customers: [{ ...custBeer, id: 77, stateTimerSec: 1.0, x: opened9.sushi!.seats[0]!.x }],
      },
    });
    sPour = stepWith(sPour, { interactPressed: true, interactHeld: true, pourHeld: true }).state;
    for (let i = 0; i < 12; i++) {
      sPour = stepWith(sPour, { interactHeld: true, pourHeld: true }).state;
    }
    for (let i = 0; i < 16; i++) {
      sPour = stepWith(sPour, {}).state;
    }
    expect(sPour.sushi!.server.tray.length).toBe(0);
    expect(sPour.sushi!.activeQte?.kind).toBe("pour_drink");

    // 3. Returned pass plate (targetCustomerId = 0) prevents Chef Kuro from cooking a duplicate dish
    let sPass = finalizeSimState({
      ...s,
      sushi: {
        ...su,
        passPlates: [
          {
            id: 99,
            recipeId: "sushi_sunburst_tang",
            targetCustomerId: 0,
            taste: 40,
            priceGold: 26,
            freshTicksRemaining: 900,
          },
        ],
        customers: [
          {
            ...custBeer,
            id: 21,
            state: "waiting_food",
            wantsDrink: null,
            orderedRecipeId: "sushi_sunburst_tang",
          },
        ],
      },
    });
    sPass = stepWith(sPass, {}).state;
    expect(sPass.sushi!.cookingSlots.every((cs) => cs.recipeId === null)).toBe(true);

    // 4. createSeededDebugSushiService honors Diamond rank (14 seats) & active staff (seed 1111)
    const dBase = createInitialSimState(1111);
    const dMeta = {
      ...dBase.meta,
      reputation: { ...dBase.meta.reputation, rank: "diamond" as const, likes: 300, highestDishTaste: 350 },
      staff: [{ staffId: "staff_sora", level: 5, assignment: "hall" as const, dispatchDaysRemaining: 0 }],
    };
    const seeded = createSeededDebugSushiService(dMeta, 5, false);
    expect(seeded.sushi.seats.length).toBe(14);
    expect(seeded.sushi.hallStaff.length).toBe(1);
  });

  it("preserves bit-for-bit twin-replay hashSimState() determinism across all fixed paths", () => {
    const run = (): string => {
      let s = startDive(0x61626364, { salvageDroneLevel: 2 });
      s = finalizeSimState({
        ...s,
        hitstopTicks: 2,
        dive: {
          ...s.dive!,
          diver: { ...s.dive!.diver, oxygen: 60 },
          reserveFirearm: {
            weaponId: "o2_booster",
            tier: 1,
            ammoInMag: 1,
            magCapacity: 1,
            reserveAmmo: 0,
            cooldownTicks: 0,
            reloadTicks: 0,
          },
        },
      });
      for (let i = 0; i < 60; i++) {
        s = stepWith(s, {
          moveX: i % 20 < 10 ? 0.5 : -0.5,
          moveY: 0.6,
          useGadgetPressed: i === 0,
          weaponSwapPressed: i === 1,
          primaryPressed: i === 18,
          cancelPressed: i === 35,
        }).state;
      }
      return hashSimState(s);
    };
    const h1 = run();
    const h2 = run();
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{8}$/);
  });
});
