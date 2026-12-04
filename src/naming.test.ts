import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockCandidates = vi.fn<(ctx: StrategyContext) => NameCandidate[]>(() => []);

vi.mock('./strategies', () => ({
  getStrategy: vi.fn(() => ({
    id: 'neighborhood' as const,
    candidates: mockCandidates,
  })),
}));

vi.mock('./disambiguation', () => ({
  disambiguate: vi.fn(() => null),
}));

vi.mock('./settings', () => ({
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  isEnabled: vi.fn(() => true),
  setEnabled: vi.fn(),
}));

import {
  applyToAllStations,
  applyToAllStationsDetailed,
  scheduleApplyToAllStations,
} from './naming';
import { disambiguate } from './disambiguation';
import { getSettings } from './settings';
import { loadRecords, resetRecords, getRecord } from './records';
import type { ModdingAPI } from './types/api';
import type { Station, Route } from './types/game-state';
import type { NameCandidate, NamingSettings, StrategyContext } from './types/naming';

const SETTINGS: NamingSettings = {
  enabled: true,
  mode: 'neighborhood',
  disambiguation: 'auto',
  radiusM: 500,
  sequentialFormat: 'number',
};

function makeStation(over: Partial<Station> = {}): Station {
  return {
    id: 's1',
    name: 'Road St',
    coords: [-74.0, 40.7],
    trackIds: [],
    trackGroupId: 'g1',
    buildType: 'blueprint',
    stNodeIds: [],
    routeIds: [],
    createdAt: 1000,
    nearbyStations: [],
    ...over,
  };
}

function makeCandidate(name: string): NameCandidate {
  return { name, source: 'neighborhood', distanceM: 100, score: 0.8 };
}

interface FakeGame {
  api: ModdingAPI;
  stations: Station[];
  rename: ReturnType<typeof vi.fn>;
}

/**
 * A fake game: `actions.renameStation` mutates the live stations like the real
 * action does. `groups` lists station groups (interchanges) by member ids.
 */
function makeGame(
  stations: Station[],
  opts: { routes?: Route[]; groups?: string[][]; renameResult?: boolean } = {},
): FakeGame {
  const rename = vi.fn((id: string, name: string) => {
    if (opts.renameResult === false) return false;
    const s = stations.find((x) => x.id === id);
    if (s) s.name = name;
    return true;
  });
  const api = {
    utils: { getMap: () => ({}), getCityCode: () => 'NYC' },
    actions: { renameStation: rename },
    gameState: {
      getStations: () => stations,
      getRoutes: () => opts.routes ?? [],
      getSiblingStationIds: (id: string) =>
        (opts.groups ?? []).find((g) => g.includes(id))?.filter((x) => x !== id) ?? [],
    },
  } as unknown as ModdingAPI;
  return { api, stations, rename };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRecords();
  delete (globalThis as Record<string, unknown>).__subwayBuilder_storeCallbacks__;
  vi.mocked(getSettings).mockReturnValue({ ...SETTINGS });
  mockCandidates.mockReset();
  mockCandidates.mockReturnValue([]);
  vi.mocked(disambiguate).mockReset();
  vi.mocked(disambiguate).mockReturnValue(null);
});

describe('applyToAllStations', () => {
  it('renames every new station through api.actions.renameStation', async () => {
    mockCandidates
      .mockReturnValueOnce([makeCandidate('Greenpoint')])
      .mockReturnValueOnce([makeCandidate('Bushwick')]);
    const game = makeGame([makeStation({ id: 's1' }), makeStation({ id: 's2' })]);

    expect(await applyToAllStations(game.api)).toBe(2);
    expect(game.stations.map((s) => s.name)).toEqual(['Greenpoint', 'Bushwick']);
  });

  it('falls back to the internal store when the API returns no stations', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    const stations = [makeStation()];
    (globalThis as Record<string, unknown>).__subwayBuilder_storeCallbacks__ = {
      getState: () => ({ stations, updateStationName: vi.fn() }),
    };
    const game = makeGame([]);
    game.api.gameState.getStations = () => {
      throw new Error('not ready');
    };

    expect(await applyToAllStations(game.api)).toBe(1);
    expect(game.rename).toHaveBeenCalledWith('s1', 'Greenpoint');
  });

  it('returns 0 when there are no stations', async () => {
    expect(await applyToAllStations(makeGame([]).api)).toBe(0);
  });

  it('renames nothing when the toggle is off', async () => {
    vi.mocked(getSettings).mockReturnValue({ ...SETTINGS, enabled: false });
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    const game = makeGame([makeStation()]);

    expect(await applyToAllStations(game.api)).toBe(0);
    expect(game.rename).not.toHaveBeenCalled();
  });

  it('skips already-named stations unless forced', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    const game = makeGame([makeStation()]);

    expect(await applyToAllStations(game.api)).toBe(1);
    expect(await applyToAllStations(game.api)).toBe(0);
    game.stations[0].name = 'Road St';
    expect(await applyToAllStations(game.api, true)).toBe(1);
    expect(game.rename).toHaveBeenCalledTimes(2);
  });

  it('only renames stations that still need it in a mixed batch', async () => {
    mockCandidates
      .mockReturnValueOnce([makeCandidate('Greenpoint')])
      .mockReturnValueOnce([makeCandidate('Bushwick')]);
    const game = makeGame([makeStation({ id: 's1' })]);
    await applyToAllStations(game.api);

    game.stations.push(makeStation({ id: 's2' }));
    expect(await applyToAllStations(game.api)).toBe(1);
    expect(game.rename).toHaveBeenLastCalledWith('s2', 'Bushwick');
  });

  it('assigns a name to at most one station', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    const game = makeGame([makeStation({ id: 's1' }), makeStation({ id: 's2' })]);

    expect(await applyToAllStations(game.api)).toBe(1);
    expect(game.rename).toHaveBeenCalledWith('s1', 'Greenpoint');
  });

  it('takes the next candidate when the top one is held by another station', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint'), makeCandidate('Bushwick')]);
    const game = makeGame([makeStation({ id: 's1' }), makeStation({ id: 's2' })]);

    expect(await applyToAllStations(game.api)).toBe(2);
    expect(game.stations[1].name).toBe('Bushwick');
  });

  it('uses the disambiguated name when every candidate collides', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    vi.mocked(disambiguate).mockReturnValueOnce('North Greenpoint');
    const game = makeGame([makeStation({ id: 's1', name: 'Greenpoint' }), makeStation({ id: 's2' })]);
    await applyToAllStations(game.api); // s1 keeps Greenpoint, s2 disambiguates

    expect(game.stations[1].name).toBe('North Greenpoint');
  });

  it('rejects a disambiguated name that is itself taken', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    vi.mocked(disambiguate).mockReturnValueOnce('Greenpoint');
    const game = makeGame([makeStation({ id: 's1' }), makeStation({ id: 's2' })]);

    expect(await applyToAllStations(game.api)).toBe(1);
    expect(game.stations[1].name).toBe('Road St');
  });

  it('reverts a pre-existing duplicate to its road name when forced', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    const stations = [
      makeStation({ id: 's1', name: 'Greenpoint' }),
      makeStation({ id: 's2', name: 'Greenpoint' }),
    ];
    const updateStationName = vi.fn((id: string) => {
      stations.find((s) => s.id === id)!.name = 'Recomputed Rd';
    });
    (globalThis as Record<string, unknown>).__subwayBuilder_storeCallbacks__ = {
      getState: () => ({ stations, updateStationName }),
    };
    const game = makeGame(stations);

    await applyToAllStations(game.api, true);
    expect(updateStationName).toHaveBeenCalledTimes(1);
    expect(updateStationName).toHaveBeenCalledWith('s2', { type: 'refresh' });
    expect(game.rename).not.toHaveBeenCalled();
    // The reverted station is pending under its recomputed name, so it retries.
    expect(getRecord('s2')).toEqual({ status: 'pending', name: 'Recomputed Rd' });
  });

  it('does not revert a conflicting station outside of a force re-apply', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    const updateStationName = vi.fn();
    const stations = [makeStation({ id: 's1' }), makeStation({ id: 's2', name: 'Greenpoint' })];
    (globalThis as Record<string, unknown>).__subwayBuilder_storeCallbacks__ = {
      getState: () => ({ stations, updateStationName }),
    };
    await applyToAllStations(makeGame(stations).api);
    expect(updateStationName).not.toHaveBeenCalled();
  });

  it('keeps the road name and retries when no candidates are available', async () => {
    mockCandidates.mockReturnValueOnce([]).mockReturnValueOnce([makeCandidate('Greenpoint')]);
    const game = makeGame([makeStation()]);

    expect(await applyToAllStationsDetailed(game.api)).toEqual({ renamed: 0, noCandidates: 1 });
    expect(await applyToAllStations(game.api)).toBe(1);
    expect(game.rename).toHaveBeenCalledWith('s1', 'Greenpoint');
  });

  it('records a station that already has the name without a write', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    const game = makeGame([makeStation({ name: 'Greenpoint' })]);

    expect(await applyToAllStations(game.api)).toBe(0);
    expect(game.rename).not.toHaveBeenCalled();
    expect(getRecord('s1')).toEqual({ status: 'named', name: 'Greenpoint' });
  });

  it('retries a station whose rename was refused', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    const stations = [makeStation()];
    const refused = makeGame(stations, { renameResult: false });
    expect(await applyToAllStations(refused.api)).toBe(0);

    expect(await applyToAllStations(makeGame(stations).api)).toBe(1);
  });
});

describe('manual renames', () => {
  it('never overwrites a station the player renamed after the mod named it', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    const game = makeGame([makeStation()]);
    await applyToAllStations(game.api);

    game.stations[0].name = 'Penn Station';
    game.stations.push(makeStation({ id: 's2' }));
    await applyToAllStations(game.api);

    expect(game.stations[0].name).toBe('Penn Station');
  });

  it('never overwrites a pending station the player renamed', async () => {
    mockCandidates.mockReturnValueOnce([]).mockReturnValue([makeCandidate('Greenpoint')]);
    const game = makeGame([makeStation()]);
    await applyToAllStations(game.api); // pending as "Road St"

    game.stations[0].name = 'My Name';
    expect(await applyToAllStations(game.api)).toBe(0);
    expect(game.stations[0].name).toBe('My Name');
  });

  it('counts a manually renamed station\'s name as taken', async () => {
    mockCandidates.mockReturnValueOnce([makeCandidate('Greenpoint')]).mockReturnValue([makeCandidate('Bushwick')]);
    const game = makeGame([makeStation()]);
    await applyToAllStations(game.api);
    game.stations[0].name = 'Bushwick';

    game.stations.push(makeStation({ id: 's2' }));
    expect(await applyToAllStations(game.api)).toBe(0);
    expect(game.stations[1].name).toBe('Road St');
  });

  it('survives a reload: records persist per game session', async () => {
    const saved = new Map<string, unknown>();
    const storage = {
      get: vi.fn(async (k: string) => saved.get(k)),
      set: vi.fn(async (k: string, v: unknown) => void saved.set(k, JSON.parse(JSON.stringify(v)))),
    };
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);

    await loadRecords(storage as never, 'session-1', 0);
    const game = makeGame([makeStation()]);
    await applyToAllStations(game.api);
    game.stations[0].name = 'Penn Station';

    // "Reload": fresh in-memory state, same session.
    resetRecords();
    await loadRecords(storage as never, 'session-1', 5000);
    game.stations.push(makeStation({ id: 's2', createdAt: 6000 }));
    mockCandidates.mockReturnValue([makeCandidate('Bushwick')]);
    await applyToAllStations(game.api);

    expect(game.stations.map((s) => s.name)).toEqual(['Penn Station', 'Bushwick']);
  });

  it('leaves stations that predate tracking alone, but names new ones', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    await loadRecords(null, null, 5000);
    const game = makeGame([makeStation({ id: 'old', createdAt: 100 }), makeStation({ id: 'new', createdAt: 6000 })]);

    expect(await applyToAllStations(game.api)).toBe(1);
    expect(game.stations[0].name).toBe('Road St');
    expect(game.stations[1].name).toBe('Greenpoint');
  });

  it('the forced re-apply still renames stations that predate tracking', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    await loadRecords(null, null, 5000);
    const game = makeGame([makeStation({ id: 'old', createdAt: 100 })]);

    expect(await applyToAllStations(game.api, true)).toBe(1);
  });
});

describe('station kinds', () => {
  it('never renames a turnaround (noBoarding) station, nor counts its name', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Turnaround')]);
    const game = makeGame([
      makeStation({ id: 'pocket', name: 'Turnaround', noBoarding: true }),
      makeStation({ id: 's2' }),
    ]);

    expect(await applyToAllStations(game.api)).toBe(1);
    expect(game.rename).toHaveBeenCalledWith('s2', 'Turnaround');
    expect(game.rename).not.toHaveBeenCalledWith('pocket', expect.anything());
  });

  it('includes preview stations', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    const game = makeGame([makeStation({ buildType: 'preview' })]);

    expect(await applyToAllStations(game.api)).toBe(1);
  });
});

describe('station groups (interchanges)', () => {
  it('gives every member of a group the same name', async () => {
    mockCandidates
      .mockReturnValueOnce([makeCandidate('Greenpoint')])
      .mockReturnValueOnce([makeCandidate('Williamsburg')]);
    const game = makeGame([makeStation({ id: 'a' }), makeStation({ id: 'b' })], { groups: [['a', 'b']] });

    expect(await applyToAllStations(game.api)).toBe(2);
    expect(game.stations.map((s) => s.name)).toEqual(['Greenpoint', 'Greenpoint']);
  });

  it('adopts the name the mod gave a sibling in an earlier pass', async () => {
    mockCandidates.mockReturnValueOnce([makeCandidate('Greenpoint')]).mockReturnValue([makeCandidate('Other')]);
    const game = makeGame([makeStation({ id: 'a' })], { groups: [['a', 'b']] });
    await applyToAllStations(game.api);

    game.stations.push(makeStation({ id: 'b' }));
    await applyToAllStations(game.api);
    expect(game.stations[1].name).toBe('Greenpoint');
  });

  it('does not treat a sibling\'s name as a collision', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    // 'a' was named by hand (not by the mod), so it is not adopted, but its
    // name does not block 'b' either.
    const game = makeGame([makeStation({ id: 'a', name: 'Greenpoint', createdAt: 0 }), makeStation({ id: 'b' })], {
      groups: [['a', 'b']],
    });
    await loadRecords(null, null, 500);

    expect(await applyToAllStations(game.api)).toBe(1);
    expect(game.stations[1].name).toBe('Greenpoint');
  });

  it('tolerates getSiblingStationIds throwing', async () => {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    const game = makeGame([makeStation()]);
    game.api.gameState.getSiblingStationIds = () => {
      throw new Error('no groups');
    };
    expect(await applyToAllStations(game.api)).toBe(1);
  });
});

describe('strategy context', () => {
  it('passes route station order in sequential mode', async () => {
    vi.mocked(getSettings).mockReturnValue({ ...SETTINGS, mode: 'sequential' });
    mockCandidates.mockReturnValueOnce([makeCandidate('1')]).mockReturnValueOnce([makeCandidate('2')]);
    const routes = [{ id: 'r1', stations: [{ id: 's1' }, { id: 's2' }] }] as unknown as Route[];
    const game = makeGame(
      [makeStation({ id: 's1', routeIds: ['r1'] }), makeStation({ id: 's2', routeIds: ['r1'] })],
      { routes },
    );

    expect(await applyToAllStations(game.api)).toBe(2);
    expect(mockCandidates.mock.calls[0][0].routeStationOrder).toEqual(['s1', 's2']);
  });

  it('handles a station with no route (or an unknown route) in sequential mode', async () => {
    vi.mocked(getSettings).mockReturnValue({ ...SETTINGS, mode: 'sequential' });
    mockCandidates.mockReturnValueOnce([makeCandidate('1')]).mockReturnValueOnce([makeCandidate('2')]);
    const game = makeGame([makeStation({ id: 's1' }), makeStation({ id: 's2', routeIds: ['missing'] })]);

    expect(await applyToAllStations(game.api)).toBe(2);
    expect(mockCandidates.mock.calls[0][0].routeStationOrder).toBeNull();
    expect(mockCandidates.mock.calls[1][0].routeStationOrder).toBeNull();
  });

  it('exposes getStreetsAt to strategies when the game provides it', async () => {
    const getStreetsAt = vi.fn(() => [{ name: 'Broadway', distanceMeters: 10 }]);
    const game = makeGame([makeStation()]);
    (game.api.gameState as unknown as Record<string, unknown>).getStreetsAt = getStreetsAt;
    await applyToAllStations(game.api);

    const ctx = mockCandidates.mock.calls[0][0];
    expect(ctx.streetsAt!([1, 2], 300)).toEqual([{ name: 'Broadway', distanceMeters: 10 }]);
    expect(getStreetsAt).toHaveBeenCalledWith([1, 2], 300);
  });

  it('leaves streetsAt null on builds without getStreetsAt', async () => {
    await applyToAllStations(makeGame([makeStation()]).api);
    expect(mockCandidates.mock.calls[0][0].streetsAt).toBeNull();
  });
});

describe('scheduleApplyToAllStations', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  function setupRenamableStation(): FakeGame {
    mockCandidates.mockReturnValue([makeCandidate('Greenpoint')]);
    return makeGame([makeStation()]);
  }

  it('does not rename synchronously (the regression the deferral fixes)', async () => {
    const game = setupRenamableStation();
    const promise = scheduleApplyToAllStations(game.api);
    expect(game.rename).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(game.rename).toHaveBeenCalledWith('s1', 'Greenpoint');
  });

  it('renames after the configured delay', async () => {
    const game = setupRenamableStation();
    const promise = scheduleApplyToAllStations(game.api, 250);

    await vi.advanceTimersByTimeAsync(249);
    expect(game.rename).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(game.rename).toHaveBeenCalledTimes(1);
  });

  it('debounces rapid successive calls into a single scan', async () => {
    const game = setupRenamableStation();
    const getStations = vi.spyOn(game.api.gameState, 'getStations');
    void scheduleApplyToAllStations(game.api, 100);
    void scheduleApplyToAllStations(game.api, 100);
    const promise = scheduleApplyToAllStations(game.api, 100);

    await vi.advanceTimersByTimeAsync(100);
    await promise;
    expect(getStations).toHaveBeenCalledTimes(1);
    expect(game.rename).toHaveBeenCalledTimes(1);
  });

  it('swallows errors thrown during the deferred scan', async () => {
    const game = setupRenamableStation();
    game.api.gameState.getRoutes = () => {
      throw new Error('game state exploded');
    };
    const errorSpy = vi.spyOn(console, 'error');

    const promise = scheduleApplyToAllStations(game.api);
    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(errorSpy).toHaveBeenCalled();
  });
});
