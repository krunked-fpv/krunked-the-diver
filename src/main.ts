import {
  CONTRACT_VERSION,
  DEBUG_BRIDGE_GLOBAL_KEY,
  DEFAULT_RENDER_SETTINGS,
  SIM_TICK_HZ,
  createInitialSimState,
  type DebugBridge,
  type DebugBridgeHost,
} from "./contracts/index.js";

const initialState = createInitialSimState(0x4b524e4b);
let renderSettings = { ...DEFAULT_RENDER_SETTINGS };

const bridge: DebugBridge = {
  version: CONTRACT_VERSION,
  getState: () => initialState,
  getStateHash: () => initialState.stateHash,
  getTick: () => initialState.tick,
  getPhase: () => initialState.phase,
  getRenderSettings: () => ({ ...renderSettings }),
  setRenderSettings: (partial) => {
    renderSettings = { ...renderSettings, ...partial };
    return { ...renderSettings };
  },
  getAssetPackMode: () => renderSettings.assetPack,
  setAssetPackMode: (mode) => {
    renderSettings = { ...renderSettings, assetPack: mode };
  },
  stepTicks: () => ({ state: initialState, events: [] }),
  reset: (seed = 0x4b524e4b) => createInitialSimState(seed),
  jumpToPhase: () => initialState,
  grantGold: () => initialState.meta.gold,
  grantIngredient: (_id, qty) => qty,
  setDiveOxygen: () => 0,
  setDiveDepth: () => 0,
  exportSave: () => JSON.stringify({ schemaVersion: CONTRACT_VERSION, meta: initialState.meta }),
  importSave: () => false,
};

(globalThis as unknown as DebugBridgeHost)[DEBUG_BRIDGE_GLOBAL_KEY] = bridge;

const root = document.getElementById("app");
if (root) {
  root.textContent = `Krunked the Diver — Wave 0 contract shell (${SIM_TICK_HZ} Hz sim, ${renderSettings.targetFps} FPS default target).`;
}
