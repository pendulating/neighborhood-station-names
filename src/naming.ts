/**
 * Orchestrates station naming via the active strategy: consult the strategy
 * for candidates, pick the best, and disambiguate on collision.
 *
 * Rules:
 *  - A name belongs to at most one station, except that members of the same
 *    station group (an interchange) share a name, the way the game names groups.
 *  - Pocket/turnaround stations (`noBoarding`) are never renamed and never
 *    hold a name.
 *  - Automatic passes only touch stations the per-save record says are new or
 *    still pending (see records.ts), so manual renames survive save/load.
 */

import type { ModdingAPI } from './types/api';
import type { Station, Route } from './types/game-state';
import type {
  BuildingHit,
  MaplibreLike,
  NameCandidate,
  NamingSettings,
  StrategyContext,
} from './types/naming';
import { getStore, setStationName, refreshStationName } from './store';
import { getSettings } from './settings';
import { getStrategy } from './strategies';
import { disambiguate } from './disambiguation';
import { classify, getRecord, markNamed, markPending, saveRecords } from './records';

const TAG = '[NeighborhoodNames]';

/** Outcome of one naming pass. */
export interface NamingResult {
  /** Stations whose name the mod changed. */
  renamed: number;
  /** Eligible stations for which the strategy found no candidate at all. */
  noCandidates: number;
}

/** All stations, from the API when available, else the internal store. */
export function getAllStations(api: ModdingAPI): Station[] {
  let fromApi: Station[] | undefined;
  try {
    fromApi = api.gameState?.getStations?.();
  } catch {
    fromApi = undefined;
  }
  if (fromApi && fromApi.length > 0) return fromApi;
  return getStore()?.stations ?? fromApi ?? [];
}

/** Ids of the other stations in this station's group (interchange). */
export function siblingsOf(api: ModdingAPI, stationId: string): Set<string> {
  try {
    return new Set(api.gameState?.getSiblingStationIds?.(stationId) ?? []);
  } catch {
    return new Set();
  }
}

/** Which stations hold which names. */
class NameTable {
  private holders = new Map<string, Set<string>>();

  add(name: string, stationId: string): void {
    let set = this.holders.get(name);
    if (!set) this.holders.set(name, (set = new Set()));
    set.add(stationId);
  }

  /** Names held by at least one station outside `exclude`. */
  takenExcluding(exclude: ReadonlySet<string>): Set<string> {
    const taken = new Set<string>();
    for (const [name, ids] of this.holders) {
      for (const id of ids) {
        if (!exclude.has(id)) {
          taken.add(name);
          break;
        }
      }
    }
    return taken;
  }
}

/**
 * Build the ordered list of station IDs for the route that a station belongs to.
 * Returns null when the route has no stations array or the route is not found.
 */
function computeRouteOrder(station: Station, routes: Route[]): string[] | null {
  const primaryRouteId = station.routeIds[0];
  if (!primaryRouteId) return null;
  const route = routes.find((r) => r.id === primaryRouteId);
  if (!route?.stations || route.stations.length === 0) return null;
  return route.stations.map((s) => s.id);
}

function streetsAtFor(api: ModdingAPI): StrategyContext['streetsAt'] {
  const fn = api.gameState?.getStreetsAt;
  if (typeof fn !== 'function') return null;
  return (coords, radiusM) => fn.call(api.gameState, coords, radiusM);
}

function buildingsAtFor(api: ModdingAPI): StrategyContext['buildingsAt'] {
  const fn = api.gameState?.getBuildingsAt;
  if (typeof fn !== 'function') return null;
  return (coords) => fn.call(api.gameState, coords) as Promise<BuildingHit[]>;
}

/** Everything about the game a strategy needs, gathered once per pass. */
export interface GameLookups {
  map: MaplibreLike | null;
  routes: Route[];
  streetsAt: StrategyContext['streetsAt'];
  buildingsAt: StrategyContext['buildingsAt'];
}

export function gameLookups(api: ModdingAPI): GameLookups {
  return {
    map: api.utils.getMap() as unknown as MaplibreLike | null,
    routes: api.gameState.getRoutes(),
    streetsAt: streetsAtFor(api),
    buildingsAt: buildingsAtFor(api),
  };
}

/** The {@link StrategyContext} for one station. */
export function buildContext(
  station: Station,
  settings: NamingSettings,
  usedNames: ReadonlySet<string>,
  game: GameLookups,
): StrategyContext {
  return {
    coords: station.coords,
    stationId: station.id,
    routeIds: station.routeIds,
    map: game.map,
    settings,
    usedNames,
    routeStationOrder:
      settings.mode === 'sequential' ? computeRouteOrder(station, game.routes) : undefined,
    streetsAt: game.streetsAt,
    buildingsAt: game.buildingsAt,
  };
}

/**
 * Names held by stations other than `stationId` and its groupmates — the
 * names `stationId` cannot take. Turnarounds hold no name.
 */
export function takenNamesFor(api: ModdingAPI, stationId: string): Set<string> {
  const exclude = siblingsOf(api, stationId);
  exclude.add(stationId);
  const table = new NameTable();
  for (const s of getAllStations(api)) if (!s.noBoarding) table.add(s.name, s.id);
  return table.takenExcluding(exclude);
}

/**
 * Name every eligible station.
 *
 * @param force  When true (the "Rename existing stations" button), every
 *               station except turnarounds is re-evaluated, including ones the
 *               player renamed by hand or that predate the mod.
 */
export async function applyToAllStationsDetailed(
  api: ModdingAPI,
  force = false,
): Promise<NamingResult> {
  const result: NamingResult = { renamed: 0, noCandidates: 0 };
  const settings = getSettings();
  if (!settings.enabled) return result;

  const stations = getAllStations(api).filter((s) => !s.noBoarding);
  if (stations.length === 0) return result;

  const byId = new Map(stations.map((s) => [s.id, s]));
  const table = new NameTable();
  const eligible: Station[] = [];
  for (const station of stations) {
    const cls = force ? 'new' : classify(station);
    if (cls === 'new' || cls === 'pending') eligible.push(station);
    else table.add(station.name, station.id);
  }
  if (eligible.length === 0) return result;

  const eligibleIds = new Set(eligible.map((s) => s.id));
  const assignedThisRun = new Map<string, string>();
  const strategy = getStrategy(settings.mode);
  const game = gameLookups(api);

  /** A name the mod gave a sibling, which this station should share. */
  const siblingName = (siblings: ReadonlySet<string>): string | null => {
    for (const sid of siblings) {
      const assigned = assignedThisRun.get(sid);
      if (assigned) return assigned;
      const sib = byId.get(sid);
      if (sib && !eligibleIds.has(sid) && classify(sib) === 'named') {
        return getRecord(sid)!.name;
      }
    }
    return null;
  };

  for (const station of eligible) {
    const siblings = siblingsOf(api, station.id);
    let chosenName = siblingName(siblings);

    if (chosenName === null) {
      const taken = table.takenExcluding(siblings);
      const ctx = buildContext(station, settings, taken, game);
      const candidates: NameCandidate[] = await strategy.candidates(ctx);

      if (candidates.length === 0) {
        result.noCandidates++;
        markPending(station.id, station.name);
        continue;
      }

      chosenName = candidates.find((c) => !taken.has(c.name))?.name ?? null;

      // All candidates collided — try disambiguation with the top candidate.
      if (chosenName === null) {
        const top = candidates[0];
        const disambiguated = disambiguate({
          takenName: top.name,
          stationCoords: station.coords,
          featureCoords: top.featureCoords ?? station.coords,
          candidates,
          style: settings.disambiguation,
          usedNames: taken,
        });
        if (disambiguated !== null && !taken.has(disambiguated)) chosenName = disambiguated;
      }
    }

    if (chosenName === null) {
      // No usable name — the station keeps (or, when forced, goes back to) its
      // road name, and stays pending so it can take a name that frees up later.
      let currentName = station.name;
      if (force && refreshStationName(station.id)) {
        currentName = getAllStations(api).find((s) => s.id === station.id)?.name ?? currentName;
      }
      markPending(station.id, currentName);
      continue;
    }

    if (station.name !== chosenName) {
      if (!setStationName(api, station.id, chosenName)) continue; // not ready; retry later
      console.log(`${TAG} "${station.name}" -> "${chosenName}" (${station.id})`);
      result.renamed++;
    }
    table.add(chosenName, station.id);
    assignedThisRun.set(station.id, chosenName);
    markNamed(station.id, chosenName);
  }

  saveRecords();
  return result;
}

/** {@link applyToAllStationsDetailed}, returning just the rename count. */
export async function applyToAllStations(api: ModdingAPI, force = false): Promise<number> {
  return (await applyToAllStationsDetailed(api, force)).renamed;
}

/**
 * The game's `setTracks` fires `onBlueprintPlaced`/`onStationBuilt` *before* it
 * recomputes the stations array from a stale snapshot and writes it back, which
 * clobbers any rename done synchronously inside the hook. Deferring to a macrotask
 * guarantees we run after that write settles, so our rename is the last one. The
 * debounce coalesces rapid successive placements into a single scan.
 */
let applyTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Schedule a deferred application of station naming. Debounces rapid calls.
 *
 * @param api   The Modding API instance.
 * @param delay Delay in milliseconds before applying (default 0 = next tick).
 */
export async function scheduleApplyToAllStations(api: ModdingAPI, delay = 0): Promise<void> {
  return new Promise<void>((resolve) => {
    if (applyTimer !== null) clearTimeout(applyTimer);
    applyTimer = setTimeout(async () => {
      applyTimer = null;
      try {
        await applyToAllStations(api);
      } catch (err) {
        console.error(`${TAG} Error in deferred naming:`, err);
      } finally {
        resolve();
      }
    }, delay);
  });
}
