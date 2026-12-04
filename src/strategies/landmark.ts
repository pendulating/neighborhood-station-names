/**
 * Landmark naming strategy.
 *
 * Names a station after a nearby named landmark: an existing rail/bus station,
 * a civic or cultural building (city hall, university, museum, stadium …),
 * or a park. When nothing qualifies it falls back to the neighborhood.
 *
 * Buildings come from `api.gameState.getBuildingsAt`, which only answers
 * "which footprints cover this point". To search an area the strategy probes
 * a set of points on concentric rings around the station (see
 * {@link samplePoints}) and keeps the nearest hit per building. Parks come
 * from the base map's park labels.
 */

import type { Coordinate } from '../types/core';
import type { BuildingHit, NameCandidate, NamingStrategy, StrategyContext } from '../types/naming';
import { findNameCandidates } from '../spatial';
import { neighborhoodStrategy } from './neighborhood';

const METERS_PER_DEGREE_LAT = 111_320;

/** Building tags that mark an existing transit station. */
function isTransit(tags: Record<string, string>): boolean {
  return (
    tags.railway === 'station' ||
    tags.public_transport === 'station' ||
    tags.building === 'train_station' ||
    tags.amenity === 'bus_station'
  );
}

const MAJOR_AMENITY = new Set([
  'townhall',
  'university',
  'college',
  'hospital',
  'library',
  'theatre',
  'arts_centre',
  'courthouse',
  'place_of_worship',
  'marketplace',
  'community_centre',
]);
const MAJOR_TOURISM = new Set(['museum', 'attraction', 'gallery']);
const MAJOR_LEISURE = new Set(['stadium', 'sports_centre']);
const MAJOR_BUILDING = new Set([
  'stadium',
  'cathedral',
  'church',
  'mosque',
  'synagogue',
  'temple',
  'university',
  'college',
  'hospital',
  'civic',
  'government',
  'public',
]);

/** Named buildings people don't navigate by. */
const MINOR_BUILDING = new Set([
  'residential',
  'apartments',
  'house',
  'detached',
  'semidetached_house',
  'terrace',
  'dormitory',
  'garage',
  'garages',
  'shed',
  'hut',
  'roof',
]);

/**
 * How notable a building is as a station name, 0 when it should not be used.
 * Transit stations rank highest, then civic and cultural buildings, then any
 * other named non-residential building.
 */
export function landmarkWeight(tags: Record<string, string>): number {
  if (!tags.name?.trim()) return 0;
  if (isTransit(tags)) return 1.0;
  if (
    MAJOR_AMENITY.has(tags.amenity) ||
    MAJOR_TOURISM.has(tags.tourism) ||
    MAJOR_LEISURE.has(tags.leisure) ||
    MAJOR_BUILDING.has(tags.building) ||
    tags.shop === 'mall' ||
    tags.historic !== undefined
  ) {
    return 0.85;
  }
  if (MINOR_BUILDING.has(tags.building)) return 0;
  return 0.5;
}

/** Move `distanceM` from `origin` along `bearingRad` (0 = north). */
function offset([lng, lat]: Coordinate, distanceM: number, bearingRad: number): Coordinate {
  const dLat = (distanceM * Math.cos(bearingRad)) / METERS_PER_DEGREE_LAT;
  const dLng =
    (distanceM * Math.sin(bearingRad)) / (METERS_PER_DEGREE_LAT * Math.cos((lat * Math.PI) / 180));
  return [lng + dLng, lat + dLat];
}

/**
 * Probe points covering a disc of `radiusM` around `center`: the center plus
 * rings every `spacing` metres, with points about `spacing` apart on each
 * ring. Spacing grows with the radius so a search stays around 130 probes.
 */
export function samplePoints(
  center: Coordinate,
  radiusM: number,
): Array<{ coords: Coordinate; distanceM: number }> {
  const spacing = Math.max(50, radiusM / 6);
  const points = [{ coords: center, distanceM: 0 }];
  for (let r = spacing; r <= radiusM + 1e-6; r += spacing) {
    const n = Math.max(6, Math.round((2 * Math.PI * r) / spacing));
    for (let i = 0; i < n; i++) {
      points.push({ coords: offset(center, r, (2 * Math.PI * i) / n), distanceM: r });
    }
  }
  return points;
}

/** Named landmark buildings near the station, best first. */
export async function findLandmarkBuildings(ctx: StrategyContext): Promise<NameCandidate[]> {
  const buildingsAt = ctx.buildingsAt;
  if (!buildingsAt) return [];
  const radiusM = ctx.settings.radiusM;

  const probes = samplePoints(ctx.coords, radiusM);
  const results = await Promise.all(
    probes.map((p) => buildingsAt(p.coords).catch((): BuildingHit[] => [])),
  );

  // Nearest probe per building.
  const nearest = new Map<number, { hit: BuildingHit; distanceM: number; coords: Coordinate }>();
  results.forEach((hits, i) => {
    for (const hit of hits ?? []) {
      if (hit.demolished) continue;
      const prev = nearest.get(hit.osmId);
      if (!prev || probes[i].distanceM < prev.distanceM) {
        nearest.set(hit.osmId, { hit, distanceM: probes[i].distanceM, coords: probes[i].coords });
      }
    }
  });

  // Best entry per name (a campus can be several buildings with one name).
  const byName = new Map<string, NameCandidate>();
  for (const { hit, distanceM, coords } of nearest.values()) {
    const weight = landmarkWeight(hit.tags);
    if (weight === 0) continue;
    const name = hit.tags.name.trim();
    const score = weight * (1 - (0.5 * distanceM) / radiusM);
    const prev = byName.get(name);
    if (!prev || score > prev.score) {
      byName.set(name, { name, source: 'landmark', distanceM, score, featureCoords: coords });
    }
  }
  return [...byName.values()].sort((a, b) => b.score - a.score);
}

export const landmarkStrategy: NamingStrategy = {
  id: 'landmark',
  async candidates(ctx: StrategyContext): Promise<NameCandidate[]> {
    const buildings = await findLandmarkBuildings(ctx);
    const parks = findNameCandidates(ctx.map, ctx.coords, ctx.settings).filter(
      (c) => c.source === 'park',
    );
    const landmarks = [...buildings, ...parks].sort((a, b) => b.score - a.score);

    // Fall back to the neighborhood, after every landmark.
    const seen = new Set(landmarks.map((c) => c.name));
    const fallback = (await neighborhoodStrategy.candidates(ctx)).filter((c) => !seen.has(c.name));
    return [...landmarks, ...fallback];
  },
};
