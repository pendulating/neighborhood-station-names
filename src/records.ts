/**
 * Per-playthrough record of what the mod has done to each station, persisted
 * in mod storage under `run:<gameSessionId>:stations`.
 *
 * The record is what lets the mod respect manual renames across save/load:
 *  - `named`:   the mod gave the station `name`. If the station's current name
 *               differs, the player renamed it by hand.
 *  - `pending`: the mod looked at the station but found no usable name, and it
 *               was called `name` at the time. It is retried while the name is
 *               unchanged; once the player renames it, it is left alone.
 *
 * A save with no record yet (a v0.4-era save, or the mod newly installed) gets
 * a baseline timestamp: stations created before it are treated as the player's
 * and are only touched by the explicit "Rename existing stations" button.
 */

import type { ScopedStorage } from './types/api';
import type { Station } from './types/game-state';

export type RecordsBackend = Pick<ScopedStorage, 'get' | 'set'>;

export interface StationRecord {
  status: 'named' | 'pending';
  name: string;
}

/** How the mod should treat a station on an automatic (non-forced) pass. */
export type StationClass =
  | 'new' // never seen: name it
  | 'pending' // seen, no name found yet, untouched since: retry
  | 'named' // named by the mod and unchanged: done
  | 'manual' // renamed by the player: leave alone
  | 'foreign'; // existed before the mod started tracking this save: leave alone

interface Persisted {
  v: 1;
  baselineAt: number | null;
  stations: Record<string, StationRecord>;
}

let records = new Map<string, StationRecord>();
let baselineAt: number | null = null;
let backend: RecordsBackend | null = null;
let storageKey: string | null = null;

function isRecord(value: unknown): value is StationRecord {
  if (value === null || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (r.status === 'named' || r.status === 'pending') && typeof r.name === 'string';
}

function isPersisted(value: unknown): value is Persisted {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return (
    p.v === 1 &&
    (p.baselineAt === null || typeof p.baselineAt === 'number') &&
    p.stations !== null &&
    typeof p.stations === 'object'
  );
}

/**
 * Load the record for a playthrough. Call on every map ready (a new game or a
 * different save may have started since the last one).
 *
 * @param store      Mod storage, or null for in-memory only.
 * @param sessionId  `api.gameState.getGameSessionId()`; null disables persistence.
 * @param now        Baseline timestamp used when no record exists yet.
 */
export async function loadRecords(
  store: RecordsBackend | null,
  sessionId: string | null,
  now: number = Date.now(),
): Promise<void> {
  backend = store;
  storageKey = sessionId ? `run:${sessionId}:stations` : null;
  records = new Map();
  baselineAt = null;

  let stored: unknown;
  if (backend && storageKey) {
    try {
      stored = await backend.get(storageKey);
    } catch {
      stored = undefined;
    }
  }

  if (isPersisted(stored)) {
    baselineAt = stored.baselineAt;
    for (const [id, rec] of Object.entries(stored.stations)) {
      if (isRecord(rec)) records.set(id, { status: rec.status, name: rec.name });
    }
  } else {
    baselineAt = now;
    saveRecords();
  }
}

/** Classify a station for an automatic naming pass. */
export function classify(station: Station): StationClass {
  const rec = records.get(station.id);
  if (!rec) {
    const created = typeof station.createdAt === 'number' ? station.createdAt : 0;
    return baselineAt !== null && created < baselineAt ? 'foreign' : 'new';
  }
  if (station.name !== rec.name) return 'manual';
  return rec.status;
}

export function getRecord(stationId: string): StationRecord | undefined {
  return records.get(stationId);
}

export function markNamed(stationId: string, name: string): void {
  records.set(stationId, { status: 'named', name });
}

export function markPending(stationId: string, name: string): void {
  records.set(stationId, { status: 'pending', name });
}

/** Drop a deleted station from the record. */
export function forgetStation(stationId: string): void {
  if (records.delete(stationId)) saveRecords();
}

/** Write the record to mod storage (best-effort, fire-and-forget). */
export function saveRecords(): void {
  if (!backend || !storageKey) return;
  const payload: Persisted = {
    v: 1,
    baselineAt,
    stations: Object.fromEntries(records),
  };
  backend.set(storageKey, payload).catch(() => {
    /* persistence is best-effort */
  });
}

/** Clear in-memory state (game end, tests). Does not touch storage. */
export function resetRecords(): void {
  records = new Map();
  baselineAt = null;
  backend = null;
  storageKey = null;
}
