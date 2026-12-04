import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./settings', () => ({
  getSettings: vi.fn(() => ({
    enabled: true,
    mode: 'sequential',
    disambiguation: 'auto',
    radiusM: 300,
    sequentialFormat: 'number',
  })),
}));

import { applySuggestion, getSuggestions, restoreRoadName } from './suggestions';
import { classify, getRecord, markNamed, resetRecords } from './records';
import * as strategies from './strategies';
import type { ModdingAPI } from './types/api';
import type { Station } from './types/game-state';
import type { Coordinate } from './types/core';

const CENTER: Coordinate = [-73.95, 40.73];

function makeStation(over: Partial<Station> = {}): Station {
  return {
    id: 's1',
    name: 'Road St',
    coords: CENTER,
    trackIds: [],
    trackGroupId: 's1',
    buildType: 'constructed',
    stNodeIds: [],
    routeIds: [],
    createdAt: 1000,
    nearbyStations: [],
    ...over,
  };
}

function makeGame(stations: Station[], groups: string[][] = []) {
  const labels = [
    { name: 'East Village', layer: 'neighborhood_labels' },
    { name: 'Alphabet City', layer: 'suburb_labels' },
    { name: 'Tompkins Square Park', layer: 'park_labels' },
  ];
  const map = {
    querySourceFeatures: (_id: string, params: { sourceLayer?: string }) =>
      labels
        .filter((l) => l.layer === params.sourceLayer)
        .map((l) => ({ geometry: { type: 'Point', coordinates: CENTER }, properties: { name: l.name } })),
    getSource: () => ({}),
  };
  const api = {
    utils: { getMap: () => map },
    actions: {
      renameStation: vi.fn((id: string, name: string) => {
        const s = stations.find((x) => x.id === id);
        if (!s) return false;
        s.name = name;
        return true;
      }),
    },
    gameState: {
      getStations: () => stations,
      getRoutes: () => [],
      getSiblingStationIds: (id: string) => groups.find((g) => g.includes(id))?.filter((x) => x !== id) ?? [],
      getStreetsAt: () => [
        { name: 'Avenue A', distanceMeters: 12 },
        { name: 'East 7th Street', distanceMeters: 30 },
        { name: 'Avenue A', distanceMeters: 40 },
      ],
      getBuildingsAt: async () => [{ osmId: 1, tags: { name: 'Public Library', amenity: 'library' }, demolished: false }],
    },
  } as unknown as ModdingAPI;
  return { api, stations };
}

beforeEach(() => {
  resetRecords();
  delete (globalThis as Record<string, unknown>).__subwayBuilder_storeCallbacks__;
});

describe('getSuggestions', () => {
  it('returns null for an unknown station', async () => {
    expect(await getSuggestions(makeGame([]).api, 'nope')).toBeNull();
  });

  it('groups suggestions by strategy regardless of the selected mode', async () => {
    const { api } = makeGame([makeStation()]);
    const result = (await getSuggestions(api, 's1'))!;

    expect(result.station.id).toBe('s1');
    expect(result.status).toBe('new');
    const byMode = Object.fromEntries(result.groups.map((g) => [g.mode, g.suggestions.map((s) => s.name)]));
    expect(byMode).toEqual({
      neighborhood: ['East Village', 'Alphabet City'],
      street: ['Avenue A', 'East 7th Street'],
      // Landmark group shows only landmarks, not its neighborhood fallback.
      landmark: ['Public Library', 'Tompkins Square Park'],
    });
  });

  it('flags names other stations hold, but not groupmates, and the current name', async () => {
    const { api } = makeGame(
      [
        makeStation({ id: 's1', name: 'Avenue A' }),
        makeStation({ id: 's2', name: 'East Village' }),
        makeStation({ id: 's3', name: 'Public Library' }),
        makeStation({ id: 'pocket', name: 'Alphabet City', noBoarding: true }),
      ],
      [['s1', 's3']],
    );
    const result = (await getSuggestions(api, 's1'))!;
    const all = result.groups.flatMap((g) => g.suggestions);
    const find = (n: string) => all.find((s) => s.name === n)!;

    expect(find('East Village').taken).toBe(true);
    expect(find('Public Library').taken).toBe(false); // groupmate
    expect(find('Alphabet City').taken).toBe(false); // turnarounds hold no name
    expect(find('Avenue A')).toMatchObject({ current: true, taken: false });
  });

  it('respects the limit per group', async () => {
    const { api } = makeGame([makeStation()]);
    const result = (await getSuggestions(api, 's1', 1))!;
    expect(result.groups.every((g) => g.suggestions.length <= 1)).toBe(true);
  });

  it('shows an empty group when a strategy fails', async () => {
    const real = strategies.getStrategy;
    const spy = vi.spyOn(strategies, 'getStrategy').mockImplementation((mode) =>
      mode === 'street'
        ? { id: 'street', candidates: () => Promise.reject(new Error('boom')) }
        : real(mode),
    );
    const { api } = makeGame([makeStation()]);
    const result = (await getSuggestions(api, 's1'))!;
    expect(result.groups.find((g) => g.mode === 'street')!.suggestions).toEqual([]);
    spy.mockRestore();
  });
});

describe('applySuggestion', () => {
  it('renames and records the station as named', () => {
    const { api, stations } = makeGame([makeStation()]);
    expect(applySuggestion(api, 's1', 'East Village')).toBe(true);
    expect(stations[0].name).toBe('East Village');
    expect(classify(stations[0])).toBe('named');
  });

  it('records nothing when the rename fails', () => {
    const { api } = makeGame([makeStation()]);
    expect(applySuggestion(api, 'missing', 'East Village')).toBe(false);
    expect(getRecord('missing')).toBeUndefined();
  });
});

describe('restoreRoadName', () => {
  it('refreshes the name and records it as settled', () => {
    const { api, stations } = makeGame([makeStation({ name: 'East Village' })]);
    markNamed('s1', 'East Village');
    (globalThis as Record<string, unknown>).__subwayBuilder_storeCallbacks__ = {
      getState: () => ({
        stations,
        updateStationName: (id: string) => {
          stations.find((s) => s.id === id)!.name = 'Avenue A & 7th St';
        },
      }),
    };

    expect(restoreRoadName(api, 's1')).toBe(true);
    expect(stations[0].name).toBe('Avenue A & 7th St');
    expect(classify(stations[0])).toBe('named'); // not 'manual', not renamed again
  });

  it('returns false without the store bridge', () => {
    const { api } = makeGame([makeStation()]);
    expect(restoreRoadName(api, 's1')).toBe(false);
  });

  it('records nothing if the station vanished', () => {
    const { api } = makeGame([]);
    (globalThis as Record<string, unknown>).__subwayBuilder_storeCallbacks__ = {
      getState: () => ({ stations: [], updateStationName: () => {} }),
    };
    expect(restoreRoadName(api, 'gone')).toBe(true);
    expect(getRecord('gone')).toBeUndefined();
  });
});
