/**
 * Street naming strategy.
 *
 * Produces candidates from nearby roads (e.g. "Bloor Street", "Broadway").
 * Uses `api.gameState.getStreetsAt` when the game provides it — it reads the
 * city's road data directly, so it works for stations anywhere in the city.
 * Falls back to the base map's road label tiles, which only cover the area
 * currently loaded on screen.
 */

import type { NamingStrategy, StrategyContext, NameCandidate } from '../types/naming';
import { findNameCandidates } from '../spatial';

/** Road weight used by the tile-based scorer, kept for comparable scores. */
const ROAD_WEIGHT = 0.4;

/** Candidates from the road data, one per distinct street name, nearest first. */
function fromStreetData(ctx: StrategyContext): NameCandidate[] {
  const radiusM = ctx.settings.radiusM;
  let rows: Array<Record<string, unknown>>;
  try {
    rows = ctx.streetsAt!(ctx.coords, radiusM) ?? [];
  } catch {
    return [];
  }

  const best = new Map<string, number>();
  for (const row of rows) {
    const name = row.name;
    const distanceM = row.distanceMeters;
    if (typeof name !== 'string' || !name.trim() || typeof distanceM !== 'number') continue;
    if (distanceM > radiusM) continue;
    const prev = best.get(name);
    if (prev === undefined || distanceM < prev) best.set(name, distanceM);
  }

  return [...best]
    .map(([name, distanceM]) => ({
      name,
      source: 'road' as const,
      distanceM,
      score: ROAD_WEIGHT * (1 - distanceM / radiusM),
    }))
    .sort((a, b) => b.score - a.score);
}

/**
 * Road naming strategy: nearest distinct street names, closest first.
 */
export const streetStrategy: NamingStrategy = {
  id: 'street',
  candidates(ctx: StrategyContext): NameCandidate[] {
    if (ctx.streetsAt) return fromStreetData(ctx);
    const all = findNameCandidates(ctx.map, ctx.coords, ctx.settings);
    const filtered = all.filter((c): boolean => c.source === 'road');
    filtered.sort((a, b) => b.score - a.score);
    return filtered;
  },
};
