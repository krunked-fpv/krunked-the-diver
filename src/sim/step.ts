/**
 * Canonical fixed-timestep 50 Hz simulation transition kernel:
 *   stepSim(state: SimState, input: InputFrame) -> StepResult
 *
 * Strictly pure, DOM-free, zero Math.random(). Drives both Blue Hole Shallows
 * diving and the full Night Sushi Bar prep/service/ledger phases.
 */
import {
  createInitialSimState,
  type InputFrame,
  type MenuCommand,
  type SimEvent,
  type SimState,
  type StepResult,
} from "../contracts/index.js";
import { STARTER_RECRUIT_CANDIDATES, getSpecialEventNight } from "../data/index.js";
import { dropDiveBagItem, stepDive, stepDiveDuringHitstop } from "./dive.js";
import {
  advanceToNextDay,
  applyAssignStaff,
  applyBuyGearUpgrade,
  applyHireStaff,
  applyRecruitStaff,
  applyTrainStaff,
  applyWorkshopFirearmCommand,
  isGoldLootItem,
  settleDiveExtraction,
} from "./meta.js";
import { DeterministicRng, finalizeSimState } from "./prng.js";
import {
  applyClaimRankUp,
  applyEnhanceRecipe,
  applyResearchRecipe,
  applySetMenuSlot,
  closeSushiService,
  createSushiPrepState,
  openSushiService,
  refundMenuStockToPantry,
  stepSushiService,
} from "./sushi.js";
import { applyWorkshopLoadoutToDive } from "./weapons.js";
import { createDiveState } from "./worldGen.js";

function handleMenuCommand(
  state: SimState,
  command: MenuCommand,
  nextTick: number,
  events: SimEvent[],
): Omit<SimState, "stateHash"> | null {
  switch (command.type) {
    case "start_new_game": {
      const fresh = createInitialSimState(command.seed ?? state.seed);
      const { stateHash: _ignored, ...rest } = fresh;
      events.push({ type: "phase_changed", tick: 0, from: state.phase, to: "boat" });
      events.push({ type: "sfx_cue", tick: 0, key: "sfx_ui_confirm" });
      return {
        ...rest,
        phase: "boat",
        previousPhase: "title",
        dive: null,
        sushi: null,
        meta: {
          ...rest.meta,
          recruitCandidates: [...STARTER_RECRUIT_CANDIDATES],
        },
      };
    }

    case "continue_game": {
      if (state.phase !== "title") return null;
      events.push({ type: "phase_changed", tick: nextTick, from: "title", to: "boat" });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm" });
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: "boat",
        previousPhase: "title",
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: false,
        hitstopTicks: 0,
        dive: null,
        sushi: null,
        meta: state.meta,
      };
    }

    case "launch_dive": {
      if (state.phase === "sushi_prep" && !state.nightDiveUsedToday) {
        const refundedMeta = refundMenuStockToPantry(state.meta, state.sushi);
        const rng = new DeterministicRng(state.rngState);
        const layoutSeed = rng.nextUint32();
        const dive = applyWorkshopLoadoutToDive(
          createDiveState(refundedMeta, layoutSeed, state.day, true, state.weather),
          refundedMeta.gear,
        );
        events.push({ type: "phase_changed", tick: nextTick, from: "sushi_prep", to: "dive" });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_splash_enter" });
        return {
          schemaVersion: state.schemaVersion,
          tick: nextTick,
          seed: state.seed,
          rngState: rng.getState(),
          phase: "dive",
          previousPhase: "sushi_prep",
          day: state.day,
          timeOfDay: "evening",
          weather: state.weather,
          forecast: state.forecast,
          nightDiveUsedToday: true,
          paused: false,
          hitstopTicks: 0,
          dive,
          sushi: null,
          meta: refundedMeta,
        };
      }
      if (state.phase !== "boat") return null;
      if (state.timeOfDay === "evening") {
        // Redirect evening boat launch straight into Night Sushi Menu Prep
        events.push({ type: "phase_changed", tick: nextTick, from: "boat", to: "sushi_prep" });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm" });
        return {
          schemaVersion: state.schemaVersion,
          tick: nextTick,
          seed: state.seed,
          rngState: state.rngState,
          phase: "sushi_prep",
          previousPhase: "boat",
          day: state.day,
          timeOfDay: state.timeOfDay,
          weather: state.weather,
          forecast: state.forecast,
          nightDiveUsedToday: state.nightDiveUsedToday,
          paused: false,
          hitstopTicks: 0,
          dive: null,
          sushi: createSushiPrepState(
            state.day,
            state.nightDiveUsedToday,
            state.meta.reputation.rank,
            state.meta.staff,
          ),
          meta: state.meta,
        };
      }
      const rng = new DeterministicRng(state.rngState);
      const layoutSeed = rng.nextUint32();
      const dive = applyWorkshopLoadoutToDive(
        createDiveState(state.meta, layoutSeed, state.day, false, state.weather),
        state.meta.gear,
      );
      events.push({ type: "phase_changed", tick: nextTick, from: "boat", to: "dive" });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_splash_enter" });
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: rng.getState(),
        phase: "dive",
        previousPhase: "boat",
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: false,
        hitstopTicks: 0,
        dive,
        sushi: null,
        meta: state.meta,
      };
    }

    case "skip_to_evening":
    case "enter_sushi_prep": {
      if (state.phase !== "boat" && state.phase !== "dive_summary") return null;
      events.push({ type: "phase_changed", tick: nextTick, from: state.phase, to: "sushi_prep" });
      events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm" });
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: "sushi_prep",
        previousPhase: state.phase,
        day: state.day,
        timeOfDay: "evening",
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: false,
        hitstopTicks: 0,
        dive: null,
        sushi: createSushiPrepState(
          state.day,
          state.nightDiveUsedToday,
          state.meta.reputation.rank,
          state.meta.staff,
        ),
        meta: state.meta,
      };
    }

    case "open_sushi_service": {
      return openSushiService(state, nextTick, events);
    }

    case "set_menu_slot": {
      if ((state.phase !== "sushi_prep" && state.phase !== "sushi_service") || !state.sushi) return null;
      const updated = applySetMenuSlot(
        state.meta,
        state.sushi,
        command.slotIndex,
        command.recipeId,
        command.servings,
        command.autoSupply,
        nextTick,
        events,
        getSpecialEventNight(state.day, state.meta.reputation.rank),
      );
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: state.paused,
        hitstopTicks: state.hitstopTicks,
        dive: null,
        sushi: updated.sushi,
        meta: updated.meta,
      };
    }

    case "acknowledge_summary": {
      if (state.phase === "dive" && state.dive?.exitReason === "oxygen_depleted") {
        return settleDiveExtraction(state, state.dive, "oxygen_depleted", nextTick, events);
      }
      if (state.phase === "dive_summary") {
        const dest = state.timeOfDay === "evening" ? "sushi_prep" : "boat";
        events.push({ type: "phase_changed", tick: nextTick, from: "dive_summary", to: dest });
        events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_confirm" });
        return {
          schemaVersion: state.schemaVersion,
          tick: nextTick,
          seed: state.seed,
          rngState: state.rngState,
          phase: dest,
          previousPhase: "dive_summary",
          day: state.day,
          timeOfDay: state.timeOfDay,
          weather: state.weather,
          forecast: state.forecast,
          nightDiveUsedToday: state.nightDiveUsedToday,
          paused: false,
          hitstopTicks: 0,
          dive: null,
          sushi:
            dest === "sushi_prep"
              ? createSushiPrepState(
                  state.day,
                  state.nightDiveUsedToday,
                  state.meta.reputation.rank,
                  state.meta.staff,
                )
              : null,
          meta: state.meta,
        };
      }
      if (state.phase === "sushi_prep") {
        const refundedMeta = refundMenuStockToPantry(state.meta, state.sushi);
        return advanceToNextDay({ ...state, meta: refundedMeta }, nextTick, events);
      }
      if (state.phase === "sushi_service" && state.sushi) {
        return closeSushiService(state, state.sushi, state.meta, state.rngState, nextTick, events);
      }
      if (state.phase === "night_summary") {
        return advanceToNextDay(state, nextTick, events);
      }
      if (state.phase === "gameover") {
        events.push({ type: "phase_changed", tick: nextTick, from: "gameover", to: "boat" });
        return {
          schemaVersion: state.schemaVersion,
          tick: nextTick,
          seed: state.seed,
          rngState: state.rngState,
          phase: "boat",
          previousPhase: "gameover",
          day: state.day,
          timeOfDay: "morning",
          weather: state.weather,
          forecast: state.forecast,
          nightDiveUsedToday: false,
          paused: false,
          hitstopTicks: 0,
          dive: null,
          sushi: null,
          meta: state.meta,
        };
      }
      return null;
    }

    case "buy_gear_upgrade": {
      if (state.phase !== "boat") return null;
      const nextMeta = applyBuyGearUpgrade(state, command.key, nextTick, events);
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: state.paused,
        hitstopTicks: state.hitstopTicks,
        dive: state.dive,
        sushi: null,
        meta: nextMeta,
      };
    }

    case "equip_firearm": {
      if (state.phase !== "boat") return null;
      // Handles Boat Workshop commands (buy_bp/craft/upgrade/tips) and dock Ledger sell_pantry_fish
      const nextMeta = applyWorkshopFirearmCommand(state.meta, command.weaponId, nextTick, events);
      if (nextMeta === null) return null;
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: state.paused,
        hitstopTicks: state.hitstopTicks,
        dive: null,
        sushi: null,
        meta: nextMeta,
      };
    }

    case "select_rescue_item": {
      if (state.phase !== "dive" || !state.dive) return null;
      if (command.uid < 0 && state.dive.exitReason === "active") {
        const lightened = dropDiveBagItem(state.dive, -command.uid, nextTick, events);
        return {
          schemaVersion: state.schemaVersion,
          tick: nextTick,
          seed: state.seed,
          rngState: state.rngState,
          phase: state.phase,
          previousPhase: state.previousPhase,
          day: state.day,
          timeOfDay: state.timeOfDay,
          weather: state.weather,
          forecast: state.forecast,
          nightDiveUsedToday: state.nightDiveUsedToday,
          paused: state.paused,
          hitstopTicks: state.hitstopTicks,
          dive: lightened,
          sushi: null,
          meta: state.meta,
        };
      }
      const hasChoice = state.dive.bag.some(
        (item) => item.uid === command.uid && !isGoldLootItem(item) && !item.droneExtracted,
      );
      const nextBag = hasChoice
        ? state.dive.bag.map((item) => ({
            ...item,
            keptOnRescue: item.uid === command.uid,
          }))
        : state.dive.bag;
      const updatedDive = { ...state.dive, bag: nextBag };
      if (state.dive.exitReason === "oxygen_depleted") {
        if (!hasChoice) return null;
        return settleDiveExtraction(state, updatedDive, "oxygen_depleted", nextTick, events);
      }
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: state.paused,
        hitstopTicks: state.hitstopTicks,
        dive: updatedDive,
        sushi: null,
        meta: state.meta,
      };
    }

    case "enhance_recipe": {
      if (state.phase !== "sushi_prep" && state.phase !== "boat") return null;
      const updated = applyEnhanceRecipe(state.meta, state.sushi, command.recipeId, state.day, nextTick, events);
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: state.paused,
        hitstopTicks: state.hitstopTicks,
        dive: null,
        sushi: updated.sushi,
        meta: updated.meta,
      };
    }

    case "recruit_staff": {
      if (state.phase !== "sushi_prep" && state.phase !== "boat") return null;
      const updated = applyRecruitStaff(state.meta, command.tier, state.rngState, nextTick, events);
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: updated.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: state.paused,
        hitstopTicks: state.hitstopTicks,
        dive: null,
        sushi: state.sushi,
        meta: updated.meta,
      };
    }

    case "hire_staff": {
      if (state.phase !== "sushi_prep" && state.phase !== "boat") return null;
      const nextMeta = applyHireStaff(state.meta, command.staffId, nextTick, events);
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: state.paused,
        hitstopTicks: state.hitstopTicks,
        dive: null,
        sushi: state.sushi,
        meta: nextMeta,
      };
    }

    case "train_staff": {
      if (state.phase !== "sushi_prep" && state.phase !== "boat") return null;
      const nextMeta = applyTrainStaff(state.meta, command.staffId, nextTick, events);
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: state.paused,
        hitstopTicks: state.hitstopTicks,
        dive: null,
        sushi: state.sushi,
        meta: nextMeta,
      };
    }

    case "assign_staff": {
      if (state.phase !== "sushi_prep" && state.phase !== "boat") return null;
      const nextMeta = applyAssignStaff(state.meta, command.staffId, command.assignment, nextTick, events);
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: state.paused,
        hitstopTicks: state.hitstopTicks,
        dive: null,
        sushi: state.sushi,
        meta: nextMeta,
      };
    }

    case "claim_rank_up": {
      if (state.phase !== "sushi_prep" && state.phase !== "boat" && state.phase !== "night_summary") {
        return null;
      }
      const updated = applyClaimRankUp(state.meta, state.sushi, state.day, nextTick, events);
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: state.paused,
        hitstopTicks: state.hitstopTicks,
        dive: null,
        sushi: updated.sushi,
        meta: updated.meta,
      };
    }

    case "research_recipe": {
      if (state.phase !== "sushi_prep" && state.phase !== "boat") return null;
      const updated = applyResearchRecipe(state.meta, state.sushi, command.recipeId, state.day, nextTick, events);
      return {
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: state.paused,
        hitstopTicks: state.hitstopTicks,
        dive: null,
        sushi: updated.sushi,
        meta: updated.meta,
      };
    }
  }
}

export function stepSim(state: SimState, input: InputFrame): StepResult {
  const events: SimEvent[] = [];
  const nextTick = state.tick + 1;

  if (input.command !== null) {
    const handled = handleMenuCommand(state, input.command, nextTick, events);
    if (handled !== null) {
      return { state: finalizeSimState(handled), events };
    }
  }

  const rescueModalActive =
    state.phase === "dive" &&
    state.dive?.exitReason === "oxygen_depleted";
  const harpoonAbortableActive =
    state.phase === "dive" &&
    !state.paused &&
    (state.dive?.harpoon.phase === "hooked" ||
      (state.dive?.harpoon.phase === "struggle" && state.dive.harpoon.struggle !== null));
  const canPause =
    (state.phase === "dive" && !harpoonAbortableActive && !rescueModalActive) ||
    (state.phase === "sushi_service" && state.sushi?.activeQte === null);
  if (input.pausePressed && canPause) {
    const nextPaused = !state.paused;
    events.push({ type: "sfx_cue", tick: nextTick, key: "sfx_ui_move", gain: 0.5 });
    return {
      state: finalizeSimState({
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: nextPaused,
        hitstopTicks: state.hitstopTicks,
        dive: state.dive,
        sushi: state.sushi,
        meta: state.meta,
      }),
      events,
    };
  }

  if (state.paused) {
    return {
      state: finalizeSimState({
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: true,
        hitstopTicks: state.hitstopTicks,
        dive: state.dive,
        sushi: state.sushi,
        meta: state.meta,
      }),
      events,
    };
  }

  if (state.hitstopTicks > 0) {
    const nextDive =
      state.phase === "dive" && state.dive && state.dive.exitReason === "active"
        ? stepDiveDuringHitstop(state.dive, input, nextTick, events)
        : state.dive;
    return {
      state: finalizeSimState({
        schemaVersion: state.schemaVersion,
        tick: nextTick,
        seed: state.seed,
        rngState: state.rngState,
        phase: state.phase,
        previousPhase: state.previousPhase,
        day: state.day,
        timeOfDay: state.timeOfDay,
        weather: state.weather,
        forecast: state.forecast,
        nightDiveUsedToday: state.nightDiveUsedToday,
        paused: false,
        hitstopTicks: state.hitstopTicks - 1,
        dive: nextDive,
        sushi: state.sushi,
        meta: state.meta,
      }),
      events,
    };
  }

  if (state.phase === "dive" && state.dive) {
    const nextBase = stepDive(state, state.dive, input, nextTick, events);
    return { state: finalizeSimState(nextBase), events };
  }

  if (state.phase === "sushi_service" && state.sushi) {
    const nextBase = stepSushiService(state, state.sushi, input, nextTick, events);
    return { state: finalizeSimState(nextBase), events };
  }

  return {
    state: finalizeSimState({
      schemaVersion: state.schemaVersion,
      tick: nextTick,
      seed: state.seed,
      rngState: state.rngState,
      phase: state.phase,
      previousPhase: state.previousPhase,
      day: state.day,
      timeOfDay: state.timeOfDay,
      weather: state.weather,
      forecast: state.forecast,
      nightDiveUsedToday: state.nightDiveUsedToday,
      paused: false,
      hitstopTicks: 0,
      dive: null,
      sushi: state.phase === "sushi_prep" ? state.sushi : null,
      meta: state.meta,
    }),
    events,
  };
}
