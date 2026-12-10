# Krunked the Diver

Original 50 Hz hybrid deep-sea spearfishing and nighttime sushi bar game built with Vite, strict TypeScript, and a decoupled deterministic simulation core targeting 30 / 60 / 120 FPS (default 120 FPS).

## Status — Wave 0 Foundation

- Fixed 50 Hz (`dt = 0.02 s`) DOM-free contracts locked in `src/contracts/index.ts`.
- Canonical Built-In / optional local Custom Pack key registry in `src/assets/manifest.ts` (60 sprite keys, 47 audio keys).
- Reproducible strictly read-only local tooling in `tools/` writing exclusively under gitignored `.diver-assets/`.
- IP-firewall verification (`npm run verify:assets`), determinism check stub (`npm run verify:sim`), Vitest smoke test (`npm test`), and strict TypeScript typecheck (`npm run typecheck`).

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Vite development server |
| `npm run play` | Start Vite and open browser |
| `npm run typecheck` | Run `tsc --noEmit` in strict mode |
| `npm test` | Run Vitest unit tests once |
| `npm run verify:assets` | Verify git/dist IP firewall, `.gitignore` rules, contract purity, and manifest parity |
| `npm run verify:sim` | Run headless deterministic simulation contract verifier |
| `npm run verify` | Run `typecheck`, `test`, `verify:assets`, and `verify:sim` |
| `npm run build` | Build production bundle into `dist/` |
| `npm run oracle` | Generate local read-only timing/economy oracle into `.diver-assets/oracle.json` |
| `npm run extract` | Generate local Custom Pack plan into `.diver-assets/custom-pack/` |
| `npm run export:dna` | Run local DNA vault exporter (gitignored script) |

## Repository Structure

```text
src/
  contracts/index.ts        # Frozen DOM-free SimState, InputFrame, SimEvent, RenderSettings, SaveData, DebugBridge
  contracts/contracts.test.ts
  assets/manifest.ts        # Canonical sprite & audio key registry for Built-In / Custom pack parity
  main.ts                   # Wave 0 entry shell mounting globalThis.__KRUNKED_DEBUG__
scripts/verify/
  verify-assets.ts          # Zero-leak IP firewall, purity check & manifest parity gate
  verify-sim.ts             # Deterministic simulation verification entrypoint
tools/
  unityfs-reader.ts         # Read-only UnityFS / SerializedFile / Addressables parser
  oracle-dump.ts            # Local read-only numeric extractor -> .diver-assets/oracle.json
  extract-assets.ts         # Local Custom Pack extraction scaffold -> .diver-assets/custom-pack/
```

## IP & Asset Policy

This repository ships strictly original code, data schemas, and (in upcoming waves) procedural pixel art and Web Audio synthesis. Local extraction outputs under `.diver-assets/`, QA captures under `.krunked-qa/`, proprietary container binaries, and internal planning markdown files remain gitignored and excluded from `dist/`.
