/**
 * Station renaming.
 *
 * Renames go through the official `api.actions.renameStation`. Two things
 * still need the game's internal Zustand store bridge
 * (`globalThis.__subwayBuilder_storeCallbacks__.getState()`):
 *  - `refreshStationName`: the public API has no "recompute the road-based
 *    name" action (the in-game refresh button), and
 *  - a fallback rename for game builds that predate `actions.renameStation`.
 */

import type { ModdingAPI } from './types/api';
import type { MainStoreState, UpdateStationNamePayload } from './types/store';

/** Returns the live main store state, or null if the bridge isn't ready yet. */
export function getStore(): MainStoreState | null {
  const bridge = globalThis.__subwayBuilder_storeCallbacks__;
  if (!bridge || typeof bridge.getState !== 'function') return null;
  try {
    const state = bridge.getState();
    return state && typeof state.updateStationName === 'function' ? state : null;
  } catch {
    return null;
  }
}

/**
 * Rename a station. Prefers `api.actions.renameStation`; falls back to the
 * internal store on builds without it. Returns true only when the rename was
 * accepted (the API returns `undefined` during a daily challenge, which counts
 * as not renamed).
 */
export function setStationName(api: ModdingAPI, stationId: string, newName: string): boolean {
  const rename = api.actions?.renameStation;
  if (typeof rename === 'function') {
    try {
      return rename.call(api.actions, stationId, newName) === true;
    } catch {
      return false;
    }
  }
  const store = getStore();
  if (!store) return false;
  try {
    store.updateStationName(stationId, { type: 'newName', newName } satisfies UpdateStationNamePayload);
    return true;
  } catch {
    return false;
  }
}

/**
 * Recompute a station's default road-based name (what the in-game refresh button
 * calls). Used to revert a station to its road name when keeping its neighborhood
 * name would duplicate another station.
 */
export function refreshStationName(stationId: string): boolean {
  const store = getStore();
  if (!store) return false;
  try {
    store.updateStationName(stationId, { type: 'refresh' } satisfies UpdateStationNamePayload);
    return true;
  } catch {
    return false;
  }
}
