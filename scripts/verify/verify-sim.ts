import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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
import { buildProceduralAtlas } from "../../src/assets/proceduralPack.js";
import { ASSET_MANIFEST } from "../../src/assets/manifest.js";
import { SHALLOWS_SPECIES } from "../../src/data/index.js";
import {
  createSeededDebugSushiService,
  finalizeSimState,
  hashSimState,
  stepSim,
  verifyShallowsReachability,
} from "../../src/sim/index.js";

function verifyArchitectureBoundaries(): void {
  const root = process.cwd();

  // Enforce strict 3-file renderer cap and zero src/data/ imports inside src/render/
  const renderDir = path.join(root, "src", "render");
  const renderFiles = fs.readdirSync(renderDir).sort();
  assert.deepEqual(
    renderFiles,
    ["ParticlesAndVfx.ts", "WebGL2DiverRenderer.ts", "shaders.ts"],
    `src/render/ must contain strictly 3 files, found: ${renderFiles.join(", ")}`,
  );
  for (const file of renderFiles) {
    const src = fs.readFileSync(path.join(renderDir, file), "utf-8");
    assert.equal(
      /from\s+["'][^"']*\/data(?:\/|["'])/.test(src),
      false,
      `src/render/${file} must not import src/data/`,
    );
  }

  // Enforce ZERO DOM / ZERO Math.random() inside src/sim/ (excluding tests)
  const simDir = path.join(root, "src", "sim");
  const simFiles = fs.readdirSync(simDir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const forbidden = [/\bMath\.random\b/, /\bwindow\b/, /\bdocument\b/, /\blocalStorage\b/, /\bWebGL2RenderingContext\b/];
  for (const file of simFiles) {
    const src = fs
      .readFileSync(path.join(simDir, file), "utf-8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\r\n]*/g, "");
    for (const rx of forbidden) {
      assert.equal(rx.test(src), false, `src/sim/${file} violated determinism/DOM purity (${rx})`);
    }
  }
}

function runDeterminismSoak(seed: number, ticks: number): string {
  let state = createInitialSimState(seed);
  state = stepSim(state, { ...createNeutralInputFrame(1), command: { type: "start_new_game", seed } }).state;
  state = stepSim(state, { ...createNeutralInputFrame(2), command: { type: "launch_dive" } }).state;
  assert.equal(state.phase, "dive");
  assert.equal(state.sushi, null);

  for (let i = 0; i < ticks; i++) {
    const res = stepSim(state, {
      ...createNeutralInputFrame(state.tick + 1),
      moveX: Math.sin(i * 0.09) > 0 ? 0.75 : -0.75,
      moveY: i < ticks * 0.6 ? 0.65 : -0.75,
      dashHeld: i % 40 < 10,
      aimX: i % 2 === 0 ? 1 : -1,
      aimY: 0.15,
      aimActive: i % 15 === 0,
      primaryPressed: i % 45 === 12,
      secondaryPressed: i % 70 === 20,
      weaponSwapPressed: i % 90 === 30,
      interactHeld: i > ticks * 0.88,
      qteTapPressed: i % 3 === 0,
    });
    state = res.state;
    assert.equal(state.stateHash, hashSimState(state), `Hash drift at tick ${state.tick}`);
    if (state.phase === "dive") {
      assert.equal(state.sushi, null, "sushi must stay null during dive");
    } else if (state.phase === "dive_summary") {
      assert.equal(state.dive, null, "dive must clear to null after extraction");
      state = stepSim(state, { ...createNeutralInputFrame(state.tick + 1), command: { type: "acknowledge_summary" } }).state;
    } else if (state.phase === "sushi_prep") {
      state = stepSim(state, { ...createNeutralInputFrame(state.tick + 1), command: { type: "acknowledge_summary" } }).state;
    } else if (state.phase === "boat") {
      state = stepSim(state, { ...createNeutralInputFrame(state.tick + 1), command: { type: "launch_dive" } }).state;
    }
  }
  return state.stateHash;
}

function runSushiDeterminismSoak(seed: number, ticks: number): string {
  const base = createInitialSimState(seed);
  const seeded = createSeededDebugSushiService(base.meta, 1, false);
  let state = finalizeSimState({
    ...base,
    phase: "sushi_service",
    timeOfDay: "evening",
    dive: null,
    sushi: seeded.sushi,
    meta: seeded.meta,
  });
  for (let i = 0; i < ticks; i++) {
    state = stepSim(state, {
      ...createNeutralInputFrame(state.tick + 1),
      moveX: i % 80 < 40 ? 1 : -1,
      dashHeld: i % 50 < 15,
      interactPressed: i % 19 === 3,
      interactHeld: i % 25 < 10,
      pourHeld: i % 55 < 25,
      grateDelta: i % 11 === 0 ? 1 : 0,
    }).state;
    assert.equal(state.stateHash, hashSimState(state), `Sushi hash drift at tick ${state.tick}`);
    assert.equal(state.dive, null, "dive must stay null during sushi phase");
  }
  return state.stateHash;
}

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

  const roundTripped = JSON.parse(JSON.stringify(s1)) as typeof s1;
  const { stateHash, ...withoutHash } = roundTripped;
  assert.equal(computeSimStateHash(withoutHash), stateHash, "JSON round-trip must preserve hash");

  verifyArchitectureBoundaries();

  // Verify 10-seed Shallows reachability
  for (let seed = 101; seed <= 110; seed++) {
    let st = createInitialSimState(seed);
    st = stepSim(st, { ...createNeutralInputFrame(1), command: { type: "start_new_game", seed } }).state;
    st = stepSim(st, { ...createNeutralInputFrame(2), command: { type: "launch_dive" } }).state;
    const reach = verifyShallowsReachability(st.dive!);
    assert.equal(reach.ok, true, `Seed ${seed} reachability failed: ${reach.reason ?? "unknown"}`);
  }

  // Verify procedural atlas parity
  const atlas = buildProceduralAtlas();
  assert.equal(atlas.frames.size, ASSET_MANIFEST.length);

  // Verify bit-for-bit 600-tick Dive + 300-tick Night Sushi replay determinism
  const hA = runDeterminismSoak(0x4b524e4b, 600);
  const hB = runDeterminismSoak(0x4b524e4b, 600);
  assert.equal(hA, hB, "600-tick soak hash must match bit-for-bit");
  const sA = runSushiDeterminismSoak(0x4b524e4b, 300);
  const sB = runSushiDeterminismSoak(0x4b524e4b, 300);
  assert.equal(sA, sB, "300-tick sushi soak hash must match bit-for-bit");

  console.log(
    `[verify:sim] PASS (Slice 2B) — ${SIM_TICK_HZ} Hz (${SIM_FIXED_DT} s), ` +
      `${SHALLOWS_SPECIES.length} Shallows fauna, ${atlas.frames.size} atlas sprites, ` +
      `10-seed BFS reachability OK, dive=${hA} sushi=${sA}, 3-file renderer boundary OK.`,
  );
}

main();
