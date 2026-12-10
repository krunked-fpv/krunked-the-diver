# Krunked the Diver

Original 50 Hz hybrid deep-sea spearfishing and nighttime sushi bar game built with Vite, strict TypeScript, and a decoupled deterministic simulation core targeting 30 / 60 / 120 FPS (default 120 FPS).

## Status — Wave 0 Frozen Foundation

- Fixed 50 Hz (`SIM_FIXED_DT = 0.02 s`, `SIM_MAX_FRAME_DT = 0.066 s`) DOM-free contracts locked in `src/contracts/index.ts`.
- Canonical Built-In / optional local Custom Pack key registry in `src/assets/manifest.ts` (60 sprite keys, 47 audio keys).
- Reproducible strictly read-only local tooling in `tools/` writing exclusively under gitignored `.diver-assets/`.
- Hardened content-level IP-firewall verifier (`npm run verify:assets`), determinism verifier stub (`npm run verify:sim`), Vitest contract & firewall suites (`npm test`), and strict TypeScript check (`npm run typecheck`).

## Frozen Layer Boundaries & Dependency Direction

Dependencies flow strictly downward. Outer layers may read immutable `SimState` snapshots and emit `InputFrame` payloads or `MenuCommand` intents; they never mutate simulation internals directly.

```text
src/
  contracts/        # ZERO DOM, ZERO Node, ZERO imports (enforced by verify:assets).
    index.ts        #   Frozen types, defaults, constants, and FNV-1a state hashing.
  data/             # (Wave 1) Pure immutable original catalogs (zones, species, weapons, gear, recipes, staff, ranks, palettes).
  sim/              # (Wave 1) Pure deterministic 50 Hz kernel: (SimState, InputFrame) -> { state, events }.
  assets/           # Pure zero-import key registry (manifest.ts) + (Wave 3) procedural atlas, font, and optional local pack loader.
  audio/            # (Wave 3) Web Audio procedural synth + adaptive stem crossfader + optional custom buffers.
  render/           # (Wave 2/3) WebGL2 pixel-art renderer + Canvas2D fallback; prev/curr snapshot interpolation (30/60/120 FPS + 50 Hz snap).
  input/            # (Wave 2) Keyboard/mouse driver, gamepad adapter, touch overlay.
  ui/               # (Wave 2) Thin HUD and phase overlays emitting MenuCommand intents.
  app/              # (Wave 2) Fixed-step RAF loop, SaveManager, DebugBridge host.
  main.ts           # Thin DOM bootstrap binding globalThis.__KRUNKED_DEBUG__.
scripts/verify/
  verify-assets.ts  # Content-level IP firewall, pure-layer import boundary gate & manifest parity check.
  verify-assets.test.ts
  verify-sim.ts     # Headless deterministic simulation contract verifier.
tools/
  unityfs-reader.ts # Read-only local container reader.
  oracle-dump.ts    # Read-only numeric extractor writing gitignored .diver-assets/oracle.json.
  extract-assets.ts # Optional local Custom Pack dry-run scaffold writing gitignored .diver-assets/custom-pack/.
```

## Wave 0 Contract Specification Summary

- **Fixed-step cadence:** `SIM_TICK_HZ = 50`, `SIM_FIXED_DT = 0.02 s`, wall-clock clamp `SIM_MAX_FRAME_DT = 0.066 s`. Default `RenderSettings.targetFps = 120` (selectable `30 | 60 | 120`), `classicTickSnap = false` (set `true` to snap interpolation alpha to `1`).
- **Disjoint `SimState` slices (`CONTRACT_VERSION = 1`):**
  1. Envelope & schedule (`tick`, `seed`, `rngState`, 32-bit FNV-1a lowercase hex `stateHash`, `phase`, `previousPhase`, `day`, `timeOfDay`, `weather`, 2-day `forecast`, `nightDiveUsedToday`, `paused`, `hitstopTicks`).
  2. Nullable `DiveState` (active only while `phase === "dive"`): diver kinematics, oxygen & pressure tier (`safe | warning | danger | limit`), cargo kg & overweight tier (`0 | 1 | 2`), weapon slot (`harpoon | firearm | knife`), harpoon FSM + struggle QTE, ammo/reload, loot bag, salvage drones, creatures, projectiles, pickups, oxygen nodes, escape pods.
  3. Nullable `SushiServiceState` (active only during `sushi_prep` / `sushi_service`): `SERVICE_DURATION_SEC = 90` (`4,500` ticks), `NIGHT_DIVE_PENALTY_SEC = 36`, `SERVICE_AFTER_NIGHT_DIVE_SEC = 54` (`2,700` ticks), `SERVICE_LAST_SPURT_RATIO = 0.142`, `MAX_SERVICE_SEATS = 14`, server movement/stamina FSM, 2-slot tray, wasabi charge gauge (low alert at `<= 0.20`), active pour/grate QTE union, menu/cook/pass slots, guests, staff workers, live night tally.
  4. Persistent `MetaState`: gold, pearl tokens, pantry inventory, recipes (Lv. 1–10), dive gear upgrade tiers, staff roster (Lv. 1–20), recruit candidates, species journal (1–3 star best rank & max weight), 6-tier reputation progression (`coal | bronze | silver | gold | platinum | diamond`), lifetime stats, last dive/night summaries.
- **Persistence & Debug Bridge:** `localStorage["krunked_the_diver_save_v1"]` (`SAVE_SCHEMA_VERSION = 1`) with FNV-1a integrity checksum and safe fallback on corrupt payloads; automation surface at `globalThis.__KRUNKED_DEBUG__`.
- **Original Depth Zone IDs (`[design]` anchor palettes):** `reef_shallows`, `twilight_kelp`, `abyssal_depths`, `frost_passage`, `glacial_basin`, `thermal_vents`, `night_reef`.
- **Oracle Provenance Taxonomy (`tools/oracle-dump.ts` -> `.diver-assets/oracle.json`):**
  - `extracted` — Read verbatim from local source assets with no silent fallback defaults.
  - `measured` — Reserved strictly for values backed by a recorded runtime measurement (`0` entries recorded in Wave 0).
  - `estimated` — Provisional tuning placeholder or unverified proxy for values not serialized in inspected assets (never labeled `measured`).
  - `design` — Original Krunked design choice (for example, original biome anchor palettes).

## Top-5 Scope-vs-Quality Traps

1. **Content bloat over vertical-slice feel:** Ship a focused, high-contrast original roster and distinct weapon archetypes in Wave 1 rather than hundreds of stat clones.
2. **Physics fluid particles for drink pours:** Integrate scalar deterministic fill/foam levels at 50 Hz; keep bubbles and slosh purely visual in the renderer.
3. **Coupling Dive and Sushi Bar state:** Keep `dive` and `sushi` strictly disjoint nullable subtrees communicating only via `MetaState` updates and summaries.
4. **Unconstrained procedural cave carving:** Stitch curated vertical biome chunks with guaranteed swim clearance verified by reachability checks in `verify:sim`.
5. **Treating provisional estimates as ground truth:** Isolate every `estimated` parameter (breath drain rates, overweight speed multipliers, dish enhancement scaling) in `src/data/` and validate Day 1–3 solvency via deterministic headless soak runs.

## Testable Acceptance Checks

| ID | Gate / Wave | Pass Criterion | Verification |
| --- | --- | --- | --- |
| `AC-01` | Wave 0 — Type Safety | Strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`) compiles with 0 diagnostics. | `npm run typecheck` |
| `AC-02` | Wave 0 — Determinism Contract | Identical seeds yield identical 8-char lowercase FNV-1a `stateHash`; distinct seeds diverge; seed `0` normalizes to `0x4b524e4b`; JSON round-trip preserves `stateHash`. | `npm test` & `npm run verify:sim` |
| `AC-03` | Wave 0 — Locked Constants | `CONTRACT_VERSION === 1`, `SAVE_SCHEMA_VERSION === 1`, `SAVE_STORAGE_KEY === "krunked_the_diver_save_v1"`, `SIM_TICK_HZ === 50`, `SIM_FIXED_DT === 0.02`, `DEFAULT_RENDER_SETTINGS.targetFps === 120`, `assetPack === "builtin"`, service timers `90 / 36 / 54 s`, `SERVICE_LAST_SPURT_RATIO === 0.142`, `MAX_SERVICE_SEATS === 14`. | `npm test` & `npm run verify:sim` |
| `AC-04` | Wave 0 — Pure Layer Boundaries | `src/contracts/index.ts` and `src/assets/manifest.ts` contain zero static/dynamic imports, zero re-exports, and zero DOM/WebGL/Canvas/WebAudio/Node global references. | `npm run verify:assets` |
| `AC-05` | Wave 0 — Manifest Parity | `ASSET_MANIFEST` (60 sprites) and `AUDIO_MANIFEST` (47 cues) contain unique `snake_case` keys with positive dimensions/frame counts, matching `.diver-assets/custom-pack/custom-pack-plan.json` 1:1 when present. | `npm run verify:assets` |
| `AC-06` | Wave 0 — Content-Level IP Firewall | Tracked/staged git index blobs, modified tracked worktree files, and all files in `dist/` pass the strict text-source extension allowlist, binary magic-byte header scan, zero-NUL & fatal UTF-8 validation, embedded base64/data-URI rejection, case-insensitive retail identifier & serialized-table delimiter checks, and size-indexed SHA-256 cross-check against `.diver-assets/` and (when mounted) the local retail install (`--require-retail-check` fails closed if absent). | `npm run verify:assets` & `scripts/verify/verify-assets.test.ts` |
| `AC-07` | Wave 0 — Honest Oracle Provenance | `npm run oracle` operates strictly read-only, writes exclusively under `.diver-assets/`, rejects missing `extracted` fields instead of applying silent fallbacks, records `provenanceSummary.measured === 0` until a reproducible runtime measurement exists, and tags all provisional assumptions `estimated` and original palettes `design`. | `npm run oracle` (local) |
| `AC-08` | Wave 0 — Production Bundle | Vite builds `dist/` cleanly with exit code 0, and subsequent `verify:assets` confirms every emitted file in `dist/` passes `AC-06`. | `npm run build` then `npm run verify:assets` |
| `AC-09` | Wave 1 — Phase Isolation & Economy | Entering/exiting `dive` clears `sushi` to `null` (and vice versa); oxygen pressure tiers trigger at the configured suit margins; overweight tiers slow movement without soft-locking return; curated biome chunks pass BFS reachability; corrupt save payloads fall back cleanly without throwing. | Wave 1 `verify:sim` |
| `AC-10` | Wave 2/3 — Pacing & Dual Pack | Fixed-step accumulator supports `30 | 60 | 120` FPS and `classicTickSnap` toggle without altering tick hashes; switching `assetPack` between `"builtin"` and `"custom"` falls back per-key to Built-In procedural assets with zero missing textures or throws. | Wave 2/3 verification harness |

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Vite development server |
| `npm run play` | Start Vite and open browser |
| `npm run typecheck` | Run `tsc --noEmit` in strict mode |
| `npm test` | Run Vitest unit tests once |
| `npm run verify:assets` | Verify git/dist content-level IP firewall, `.gitignore` rules, pure-layer imports, and manifest parity |
| `npm run verify:sim` | Run headless deterministic simulation contract verifier |
| `npm run verify` | Run `typecheck`, `test`, `verify:assets`, and `verify:sim` |
| `npm run build` | Build production bundle into `dist/` |
| `npm run oracle` | Generate local read-only timing/economy oracle into `.diver-assets/oracle.json` |
| `npm run extract` | Generate local Custom Pack plan into `.diver-assets/custom-pack/` |
| `npm run export:dna` | Run local DNA vault exporter (gitignored script) |

## IP, Asset & Local-Only Docs Policy

This repository ships strictly original code, data schemas, and (in upcoming waves) procedural pixel art and Web Audio synthesis. Detailed local working notes (`ARCHITECTURE.md` and `SPEC.md`), extraction outputs under `.diver-assets/`, QA captures under `.krunked-qa/`, DNA export scripts, and proprietary container binaries are intentionally gitignored via `*.md` / `!README.md` and excluded from `dist/` so no local reconnaissance metadata or retail media can ever be committed or pushed.
