import { describe, expect, it } from 'vitest';
import { getStrategy, ALL_STRATEGIES } from './index';
import { neighborhoodStrategy } from './neighborhood';
import { streetStrategy } from './street';
import { sequentialStrategy } from './sequential';
import { landmarkStrategy } from './landmark';
import type { StrategyContext, NamingSettings, MaplibreLike, NameCandidate } from '../types/naming';

function makeMap(features: Array<{ name: string; lng: number; lat: number; layer: string }>): MaplibreLike {
  return {
    querySourceFeatures(_sourceId: string, params: { sourceLayer?: string }) {
      const layer = params.sourceLayer ?? '';
      return features
        .filter((f) => f.layer === layer)
        .map((f) => ({
          geometry: { type: 'Point', coordinates: [f.lng, f.lat] },
          properties: { name: f.name },
        }));
    },
    getSource: () => ({}),
  };
}

function makeCtx(map: MaplibreLike | null): StrategyContext {
  const settings: NamingSettings = {
    enabled: true,
    mode: 'neighborhood',
    disambiguation: 'auto',
    radiusM: 500,
    sequentialFormat: 'number',
  };
  return {
    coords: [-73.95, 40.73],
    stationId: 's1',
    routeIds: ['r1'],
    map,
    settings,
    usedNames: new Set(),
  };
}

describe('getStrategy', () => {
  it('resolves each registered mode', () => {
    expect(getStrategy('neighborhood')).toBe(neighborhoodStrategy);
    expect(getStrategy('street')).toBe(streetStrategy);
    expect(getStrategy('sequential')).toBe(sequentialStrategy);
    expect(getStrategy('landmark')).toBe(landmarkStrategy);
  });

  it('falls back to neighborhood for an unrecognised mode', () => {
    expect(getStrategy('bogus' as never)).toBe(neighborhoodStrategy);
  });

  it('ALL_STRATEGIES contains exactly four strategies', () => {
    expect(ALL_STRATEGIES).toHaveLength(4);
  });
});

describe('neighborhoodStrategy', () => {
  it('returns only neighborhood and suburb candidates', () => {
    const map = makeMap([
      { name: 'Greenpoint', lng: -73.95, lat: 40.7301, layer: 'neighborhood_labels' },
      { name: 'Bloor Street', lng: -73.95, lat: 40.7302, layer: 'road_labels' },
      { name: 'Williamsburg', lng: -73.95, lat: 40.7303, layer: 'suburb_labels' },
    ]);
    const result = neighborhoodStrategy.candidates(makeCtx(map)) as Array<{ name: string; source: string }>;
    const names = result.map((c) => c.name);
    expect(names).toContain('Greenpoint');
    expect(names).toContain('Williamsburg');
    expect(names).not.toContain('Bloor Street');
  });

  it('returns empty when map is null', () => {
    const result = neighborhoodStrategy.candidates(makeCtx(null));
    expect(result).toEqual([]);
  });
});

describe('streetStrategy', () => {
  it('returns only road candidates', () => {
    const map = makeMap([
      { name: 'Greenpoint', lng: -73.95, lat: 40.7301, layer: 'neighborhood_labels' },
      { name: 'Bloor Street', lng: -73.95, lat: 40.7302, layer: 'road_labels' },
    ]);
    const result = streetStrategy.candidates(makeCtx(map)) as Array<{ name: string; source: string }>;
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('Bloor Street');
    expect(result[0].source).toBe('road');
  });

  it('sorts multiple road candidates by score descending', () => {
    const map = makeMap([
      { name: 'Far Road', lng: -73.95, lat: 40.734, layer: 'road_labels' },
      { name: 'Near Road', lng: -73.95, lat: 40.7301, layer: 'road_labels' },
    ]);
    const result = streetStrategy.candidates(makeCtx(map)) as Array<{ name: string; score: number }>;
    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('Near Road');
    expect(result[0].score).toBeGreaterThan(result[1].score);
  });

  it('returns empty when map is null', () => {
    const result = streetStrategy.candidates(makeCtx(null));
    expect(result).toEqual([]);
  });
});

describe('streetStrategy with api.gameState.getStreetsAt', () => {
  function ctxWithStreets(rows: Array<Record<string, unknown>> | (() => never)): StrategyContext {
    const ctx = makeCtx(null);
    ctx.streetsAt = typeof rows === 'function' ? rows : () => rows;
    return ctx;
  }

  it('returns one candidate per distinct street, nearest first, ignoring the map', () => {
    const ctx = ctxWithStreets([
      { name: 'Broadway', distanceMeters: 40 },
      { name: '5th Avenue', distanceMeters: 10 },
      { name: 'Broadway', distanceMeters: 5 },
    ]);
    const result = streetStrategy.candidates(ctx) as NameCandidate[];
    expect(result.map((c) => [c.name, c.distanceM])).toEqual([
      ['Broadway', 5],
      ['5th Avenue', 10],
    ]);
    expect(result.every((c) => c.source === 'road')).toBe(true);
  });

  it('skips unnamed, blank and out-of-radius segments', () => {
    const ctx = ctxWithStreets([
      { name: '  ', distanceMeters: 1 },
      { distanceMeters: 2 },
      { name: 'Far Rd', distanceMeters: 501 },
      { name: 'No Distance' },
      { name: 'Main St', distanceMeters: 100 },
    ]);
    const result = streetStrategy.candidates(ctx) as NameCandidate[];
    expect(result.map((c) => c.name)).toEqual(['Main St']);
  });

  it('returns empty when getStreetsAt throws or returns nothing', () => {
    expect(
      streetStrategy.candidates(
        ctxWithStreets(() => {
          throw new Error('roads not loaded');
        }),
      ),
    ).toEqual([]);
    const ctx = makeCtx(null);
    ctx.streetsAt = () => undefined as unknown as [];
    expect(streetStrategy.candidates(ctx)).toEqual([]);
  });

  it('passes the station coords and search radius', () => {
    const calls: unknown[][] = [];
    const ctx = makeCtx(null);
    ctx.streetsAt = (...args) => {
      calls.push(args);
      return [];
    };
    streetStrategy.candidates(ctx);
    expect(calls).toEqual([[[-73.95, 40.73], 500]]);
  });
});
