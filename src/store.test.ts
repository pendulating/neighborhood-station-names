import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getStore, setStationName, refreshStationName } from './store';
import type { StoreCallbacks } from './types/store';
import type { ModdingAPI } from './types/api';

/** An API without actions.renameStation (older game builds). */
const legacyApi = { actions: {} } as unknown as ModdingAPI;

function apiWithRename(renameStation: (...args: unknown[]) => unknown): ModdingAPI {
  return { actions: { renameStation } } as unknown as ModdingAPI;
}

function installBridge(bridge: unknown): void {
  (globalThis as Record<string, unknown>).__subwayBuilder_storeCallbacks__ = bridge;
}

describe('getStore', () => {
  beforeEach(() => {
    delete (globalThis as Record<string, unknown>).__subwayBuilder_storeCallbacks__;
  });

  it('returns null when the bridge is not registered', () => {
    expect(getStore()).toBeNull();
  });

  it('returns null when getState is not a function', () => {
    installBridge({ getState: 'nope' });
    expect(getStore()).toBeNull();
  });

  it('returns null when getState throws', () => {
    installBridge({
      getState: () => {
        throw new Error('store not ready');
      },
    });
    expect(getStore()).toBeNull();
  });

  it('returns null when the state has no updateStationName action', () => {
    installBridge({ getState: () => ({ stations: [] }) });
    expect(getStore()).toBeNull();
  });

  it('returns the live store state when valid', () => {
    const state = { stations: [], updateStationName: vi.fn() };
    installBridge({ getState: () => state } satisfies StoreCallbacks);
    expect(getStore()).toBe(state);
  });
});

describe('setStationName via api.actions.renameStation', () => {
  it('calls the official action and reports success', () => {
    const rename = vi.fn(() => true);
    const updateStationName = vi.fn();
    installBridge({ getState: () => ({ stations: [], updateStationName }) });

    expect(setStationName(apiWithRename(rename), 's1', 'Greenpoint')).toBe(true);
    expect(rename).toHaveBeenCalledWith('s1', 'Greenpoint');
    expect(updateStationName).not.toHaveBeenCalled();
  });

  it('treats false (bad args / unknown station) as not renamed', () => {
    expect(setStationName(apiWithRename(() => false), 's1', 'Greenpoint')).toBe(false);
  });

  it('treats undefined (active daily challenge) as not renamed', () => {
    expect(setStationName(apiWithRename(() => undefined), 's1', 'Greenpoint')).toBe(false);
  });

  it('returns false when the action throws', () => {
    const rename = () => {
      throw new Error('boom');
    };
    expect(setStationName(apiWithRename(rename), 's1', 'Greenpoint')).toBe(false);
  });
});

describe('setStationName fallback to the internal store', () => {
  beforeEach(() => {
    delete (globalThis as Record<string, unknown>).__subwayBuilder_storeCallbacks__;
  });

  it('returns false when the store is unavailable', () => {
    expect(setStationName(legacyApi, 's1', 'Greenpoint')).toBe(false);
  });

  it('dispatches a newName payload identical to the in-game rename box', () => {
    const updateStationName = vi.fn();
    installBridge({ getState: () => ({ stations: [], updateStationName }) });

    expect(setStationName(legacyApi, 's1', 'Greenpoint')).toBe(true);
    expect(updateStationName).toHaveBeenCalledTimes(1);
    expect(updateStationName).toHaveBeenCalledWith('s1', { type: 'newName', newName: 'Greenpoint' });
  });

  it('returns false (without throwing) when the store action throws', () => {
    installBridge({
      getState: () => ({
        stations: [],
        updateStationName: () => {
          throw new Error('write failed');
        },
      }),
    });
    expect(setStationName(legacyApi, 's1', 'Greenpoint')).toBe(false);
  });
});

describe('refreshStationName', () => {
  beforeEach(() => {
    delete (globalThis as Record<string, unknown>).__subwayBuilder_storeCallbacks__;
  });

  it('returns false when the store is unavailable', () => {
    expect(refreshStationName('s1')).toBe(false);
  });

  it('dispatches a refresh payload identical to the in-game refresh button', () => {
    const updateStationName = vi.fn();
    installBridge({ getState: () => ({ stations: [], updateStationName }) });

    expect(refreshStationName('s1')).toBe(true);
    expect(updateStationName).toHaveBeenCalledTimes(1);
    expect(updateStationName).toHaveBeenCalledWith('s1', { type: 'refresh' });
  });

  it('returns false (without throwing) when the store action throws', () => {
    installBridge({
      getState: () => ({
        stations: [],
        updateStationName: () => {
          throw new Error('refresh failed');
        },
      }),
    });
    expect(refreshStationName('s1')).toBe(false);
  });
});
