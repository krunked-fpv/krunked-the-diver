import assert from "node:assert/strict";
import {
  CONTRACT_VERSION,
  DEBUG_BRIDGE_GLOBAL_KEY,
  DEFAULT_RENDER_SETTINGS,
  NIGHT_DIVE_PENALTY_SEC,
  SAVE_SCHEMA_VERSION,
  SAVE_STORAGE_KEY,
  SERVICE_AFTER_NIGHT_DIVE_SEC,
  SERVICE_DURATION_SEC,
  SIM_FIXED_DT,
  SIM_TICK_HZ,
  computeSimStateHash,
  createInitialSimState,
  createNeutralInputFrame,
} from "../../src/contracts/index.js";

/**
 * Wave 0 deterministic contract verifier (`npm run verify:sim`).
 *
 * Wave 1 extends this entrypoint into a headless multi-phase 50 Hz soak harness
 * exercising diving, spearfishing QTEs, oxygen/pressure curves, cargo limits,
 * evening sushi bar service, drink pours, wasabi grating, and save migration.
 */
function main(): void {
  assert.equal(CONTRACT_VERSION, 1);
  assert.equal(SAVE_SCHEMA_VERSION, 1);
  assert.equal(SAVE_STORAGE_KEY, "krunked_the_diver_save_v1");
  assert.equal(DEBUG_BRIDGE_GLOBAL_KEY, "__KRUNKED_DEBUG__");
  assert.equal(SIM_TICK_HZ, 50);
  assert.equal(SIM_FIXED_DT, 0.02);
  assert.equal(DEFAULT_RENDER_SETTINGS.targetFps, 120);
  assert.equal(DEFAULT_RENDER_SETTINGS.assetPack, "builtin");
  assert.equal(SERVICE_DURATION_SEC, 90);
  assert.equal(NIGHT_DIVE_PENALTY_SEC, 36);
  assert.equal(SERVICE_AFTER_NIGHT_DIVE_SEC, 54);

  const s1 = createInitialSimState(0x1234abcd);
  const s2 = createInitialSimState(0x1234abcd);
  const s3 = createInitialSimState(0x5678ef01);
  const sZero = createInitialSimState(0);

  assert.match(s1.stateHash, /^[0-9a-f]{8}$/);
  assert.equal(s1.stateHash, s2.stateHash, "Identical seeds must hash identically");
  assert.notEqual(s1.stateHash, s3.stateHash, "Distinct seeds must produce distinct hashes");
  assert.equal(sZero.seed, 0x4b524e4b, "Zero seed must normalize to canonical default");
  assert.equal(s1.phase, "title");
  assert.equal(s1.tick, 0);
  assert.equal(s1.day, 1);
  assert.equal(s1.timeOfDay, "morning");

  const roundTripped = JSON.parse(JSON.stringify(s1)) as typeof s1;
  const { stateHash, ...withoutHash } = roundTripped;
  assert.equal(computeSimStateHash(withoutHash), stateHash, "JSON round-trip must preserve hash");

  const neutral = createNeutralInputFrame(7);
  assert.equal(neutral.tick, 7);
  assert.equal(neutral.moveX, 0);
  assert.equal(neutral.moveY, 0);
  assert.equal(neutral.command, null);

  console.log(
    `[verify:sim] PASS (Wave 0 contract stub) — ${SIM_TICK_HZ} Hz (${SIM_FIXED_DT} s), ` +
      `seed=0x${s1.seed.toString(16)} hash=${s1.stateHash}, targetFps=${DEFAULT_RENDER_SETTINGS.targetFps}.`,
  );
}

main();
