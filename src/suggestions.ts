/**
 * Name suggestions for one station, for the "Suggest names" panel: the top
 * candidates from each place-based strategy, whichever mode is selected, plus
 * the actions the panel offers.
 */

import type { ModdingAPI } from './types/api';
import type { Station } from './types/game-state';
import type { CandidateSource, NameCandidate, NamingMode } from './types/naming';
import { getSettings } from './settings';
import { getStrategy } from './strategies';
import { buildContext, gameLookups, getAllStations, takenNamesFor } from './naming';
import { classify, markNamed, saveRecords, type StationClass } from './records';
import { refreshStationName, setStationName } from './store';

export interface Suggestion {
  name: string;
  source: CandidateSource;
  distanceM: number;
  /** Another station (outside this station's group) already has this name. */
  taken: boolean;
  /** The station is already called this. */
  current: boolean;
}

export interface SuggestionGroup {
  mode: Exclude<NamingMode, 'sequential'>;
  label: string;
  suggestions: Suggestion[];
}

export interface StationSuggestions {
  station: Station;
  status: StationClass;
  groups: SuggestionGroup[];
}

const GROUPS: Array<{ mode: SuggestionGroup['mode']; label: string; sources: CandidateSource[] }> = [
  { mode: 'neighborhood', label: 'Neighborhood', sources: ['neighborhood', 'suburb'] },
  { mode: 'street', label: 'Street', sources: ['road'] },
  // The landmark strategy falls back to neighborhoods; show landmarks only.
  { mode: 'landmark', label: 'Landmark', sources: ['landmark', 'park'] },
];

/**
 * Suggestions for a station, or null when it no longer exists.
 *
 * @param limit  Suggestions per group.
 */
export async function getSuggestions(
  api: ModdingAPI,
  stationId: string,
  limit = 5,
): Promise<StationSuggestions | null> {
  const station = getAllStations(api).find((s) => s.id === stationId);
  if (!station) return null;

  const settings = getSettings();
  const taken = takenNamesFor(api, stationId);
  const game = gameLookups(api);

  const groups = await Promise.all(
    GROUPS.map(async ({ mode, label, sources }): Promise<SuggestionGroup> => {
      const ctx = buildContext(station, { ...settings, mode }, taken, game);
      let candidates: NameCandidate[];
      try {
        candidates = await getStrategy(mode).candidates(ctx);
      } catch {
        candidates = [];
      }
      const seen = new Set<string>();
      const suggestions: Suggestion[] = [];
      for (const c of candidates) {
        if (!sources.includes(c.source) || seen.has(c.name)) continue;
        seen.add(c.name);
        suggestions.push({
          name: c.name,
          source: c.source,
          distanceM: c.distanceM,
          taken: taken.has(c.name),
          current: c.name === station.name,
        });
        if (suggestions.length >= limit) break;
      }
      return { mode, label, suggestions };
    }),
  );

  return { station, status: classify(station), groups };
}

/**
 * Rename a station to a suggestion the player picked. It is recorded as named
 * by the mod, so the station's groupmates adopt it and automatic passes leave
 * it alone.
 */
export function applySuggestion(api: ModdingAPI, stationId: string, name: string): boolean {
  if (!setStationName(api, stationId, name)) return false;
  markNamed(stationId, name);
  saveRecords();
  return true;
}

/**
 * Put back the game's road-based name. The result is recorded as settled so
 * automatic passes don't rename the station again.
 */
export function restoreRoadName(api: ModdingAPI, stationId: string): boolean {
  if (!refreshStationName(stationId)) return false;
  const name = getAllStations(api).find((s) => s.id === stationId)?.name;
  if (name !== undefined) {
    markNamed(stationId, name);
    saveRecords();
  }
  return true;
}
