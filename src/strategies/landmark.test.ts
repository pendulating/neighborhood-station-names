import { describe, expect, it, vi } from 'vitest';
import { findLandmarkBuildings, landmarkStrategy, landmarkWeight, samplePoints } from './landmark';
import { haversineMeters } from '../spatial';
import type { BuildingHit, MaplibreLike, NameCandidate, StrategyContext } from '../types/naming';
import type { Coordinate } from '../types/core';

const CENTER: Coordinate = [-73.95, 40.73];

function ctx(over: Partial<StrategyContext> = {}): StrategyContext {
  return {
    coords: CENTER,
    stationId: 's1',
    routeIds: [],
    map: null,
    settings: { enabled: true, mode: 'landmark', disambiguation: 'auto', radiusM: 300, sequentialFormat: 'number' },
    usedNames: new Set(),
    ...over,
  };
}

function hit(osmId: number, tags: Record<string, string>, demolished = false): BuildingHit {
  return { osmId, tags, demolished };
}

/** A buildingsAt that returns `hits` for probes within `withinM` of `at`. */
function buildingAt(at: Coordinate, withinM: number, hits: BuildingHit[]) {
  return (p: Coordinate) => Promise.resolve(haversineMeters(p, at) <= withinM ? hits : []);
}

describe('landmarkWeight', () => {
  it.each([
    [{ name: 'Union Station', railway: 'station' }, 1],
    [{ name: 'Bus Terminal', amenity: 'bus_station' }, 1],
    [{ name: 'Penn', public_transport: 'station' }, 1],
    [{ name: 'Grand Central', building: 'train_station' }, 1],
    [{ name: 'City Hall', amenity: 'townhall' }, 0.85],
    [{ name: 'The Met', tourism: 'museum' }, 0.85],
    [{ name: 'Arena', leisure: 'stadium' }, 0.85],
    [{ name: 'St Mary', building: 'cathedral' }, 0.85],
    [{ name: 'Mall', shop: 'mall' }, 0.85],
    [{ name: 'Old Fort', historic: 'fort' }, 0.85],
    [{ name: 'Acme Tower', building: 'office' }, 0.5],
    [{ name: 'The Willows', building: 'apartments' }, 0],
    [{ building: 'office' }, 0],
    [{ name: '   ', railway: 'station' }, 0],
  ])('%o → %d', (tags, weight) => {
    expect(landmarkWeight(tags as Record<string, string>)).toBe(weight);
  });
});

describe('samplePoints', () => {
  it('covers the disc out to the radius, starting at the center', () => {
    const points = samplePoints(CENTER, 300);
    expect(points[0]).toEqual({ coords: CENTER, distanceM: 0 });
    for (const p of points) {
      expect(Math.abs(haversineMeters(CENTER, p.coords) - p.distanceM)).toBeLessThan(1);
    }
    expect(Math.max(...points.map((p) => p.distanceM))).toBe(300);
  });

  it('keeps the probe count bounded for large radii', () => {
    expect(samplePoints(CENTER, 1000).length).toBeLessThan(160);
    expect(samplePoints(CENTER, 100).length).toBeGreaterThan(6);
  });
});

describe('findLandmarkBuildings', () => {
  it('returns [] without getBuildingsAt', async () => {
    expect(await findLandmarkBuildings(ctx())).toEqual([]);
  });

  it('finds named landmarks around the station, nearest hit per building', async () => {
    const station = hit(1, { name: 'Union Station', railway: 'station' });
    const buildingsAt = buildingAt(CENTER, 1, [station]);
    const result = await findLandmarkBuildings(ctx({ buildingsAt }));
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ name: 'Union Station', source: 'landmark', distanceM: 0, score: 1 });
  });

  it('ranks by notability and distance, and skips demolished and ordinary buildings', async () => {
    const far: Coordinate = [CENTER[0], CENTER[1] + 250 / 111_320];
    const responses = [
      buildingAt(CENTER, 60, [hit(1, { name: 'Acme Tower', building: 'office' })]),
      buildingAt(far, 60, [hit(2, { name: 'City Library', amenity: 'library' })]),
      buildingAt(CENTER, 60, [hit(3, { name: 'Gone Hall', amenity: 'townhall' }, true)]),
      buildingAt(CENTER, 60, [hit(4, { name: 'The Willows', building: 'apartments' })]),
    ];
    const buildingsAt = async (p: Coordinate) => (await Promise.all(responses.map((r) => r(p)))).flat();

    const names = (await findLandmarkBuildings(ctx({ buildingsAt }))).map((c) => c.name);
    expect(names).toEqual(['City Library', 'Acme Tower']);
  });

  it('merges buildings that share a name, keeping the best', async () => {
    const buildingsAt = buildingAt(CENTER, 120, [
      hit(1, { name: 'State University', amenity: 'university' }),
      hit(2, { name: 'State University', building: 'yes' }),
    ]);
    const result = await findLandmarkBuildings(ctx({ buildingsAt }));
    expect(result).toHaveLength(1);
    expect(result[0].score).toBe(0.85);
  });

  it('ignores probes that fail', async () => {
    let n = 0;
    const buildingsAt = vi.fn(async () => {
      if (n++ === 0) throw new Error('index not loaded');
      return null as unknown as BuildingHit[];
    });
    expect(await findLandmarkBuildings(ctx({ buildingsAt }))).toEqual([]);
  });
});

describe('landmarkStrategy', () => {
  function labelMap(labels: Array<{ name: string; layer: string; lng: number; lat: number }>): MaplibreLike {
    return {
      querySourceFeatures: (_id, params) =>
        labels
          .filter((l) => l.layer === params.sourceLayer)
          .map((l) => ({ geometry: { type: 'Point', coordinates: [l.lng, l.lat] }, properties: { name: l.name } })),
      getSource: () => ({}),
    };
  }

  it('puts buildings and parks first, then falls back to neighborhoods', async () => {
    const map = labelMap([
      { name: 'Tompkins Square Park', layer: 'park_labels', lng: CENTER[0], lat: CENTER[1] + 0.0005 },
      { name: 'East Village', layer: 'neighborhood_labels', lng: CENTER[0], lat: CENTER[1] },
      { name: 'City Hall', layer: 'neighborhood_labels', lng: CENTER[0], lat: CENTER[1] }, // duplicate name
    ]);
    const buildingsAt = buildingAt(CENTER, 1, [hit(1, { name: 'City Hall', amenity: 'townhall' })]);

    const result = (await landmarkStrategy.candidates(ctx({ map, buildingsAt }))) as NameCandidate[];
    expect(result.map((c) => [c.name, c.source])).toEqual([
      ['City Hall', 'landmark'],
      ['Tompkins Square Park', 'park'],
      ['East Village', 'neighborhood'],
    ]);
  });

  it('is just the neighborhood fallback when no landmark is near', async () => {
    const map = labelMap([{ name: 'East Village', layer: 'neighborhood_labels', lng: CENTER[0], lat: CENTER[1] }]);
    const result = (await landmarkStrategy.candidates(ctx({ map }))) as NameCandidate[];
    expect(result.map((c) => c.name)).toEqual(['East Village']);
  });
});
