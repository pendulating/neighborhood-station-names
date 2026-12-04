/**
 * Mod settings, persisted through the Modding API's per-mod storage.
 *
 * `initSettings` is called once at startup with `api.storage.scoped()` (captured
 * at script top level so later async writes keep the mod context). Settings are
 * then read synchronously from an in-memory cache. Values saved to
 * `localStorage` by v0.4 and earlier are migrated on first load. Without a
 * storage backend (tests, or a browser build) `localStorage` is used instead.
 */

import type { ScopedStorage } from './types/api';
import { type NamingSettings, DEFAULT_SETTINGS } from './types/naming';

/** Key in the mod's storage file, and the legacy localStorage key. */
const STORAGE_KEY = 'settings';
const LEGACY_LOCALSTORAGE_KEY = 'neighborhood-station-names:settings';

export type SettingsBackend = Pick<ScopedStorage, 'get' | 'set'>;

/** In-memory cache of the merged settings. */
let cached: NamingSettings | null = null;
let backend: SettingsBackend | null = null;

/** Merge an unknown stored value with the defaults, dropping bad fields. */
function normalize(parsed: unknown): NamingSettings {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...DEFAULT_SETTINGS };
  }
  const stored = parsed as Record<string, unknown>;
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_SETTINGS.enabled,
    mode: typeof stored.mode === 'string' ? stored.mode as NamingSettings['mode'] : DEFAULT_SETTINGS.mode,
    disambiguation:
      typeof stored.disambiguation === 'string'
        ? stored.disambiguation as NamingSettings['disambiguation']
        : DEFAULT_SETTINGS.disambiguation,
    radiusM: typeof stored.radiusM === 'number' ? stored.radiusM : DEFAULT_SETTINGS.radiusM,
    sequentialFormat:
      typeof stored.sequentialFormat === 'string'
        ? stored.sequentialFormat as NamingSettings['sequentialFormat']
        : DEFAULT_SETTINGS.sequentialFormat,
  };
}

/** Raw legacy value from localStorage, or undefined when absent/unreadable. */
function readLegacy(): unknown {
  try {
    const raw = localStorage.getItem(LEGACY_LOCALSTORAGE_KEY);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * Load settings from mod storage (migrating any legacy localStorage value) and
 * make `backend` the persistence target for later updates.
 */
export async function initSettings(store: SettingsBackend | null): Promise<NamingSettings> {
  backend = store;
  let stored: unknown;
  if (store) {
    try {
      stored = await store.get(STORAGE_KEY);
    } catch {
      stored = undefined;
    }
  }
  if (stored === undefined) {
    stored = readLegacy();
    cached = normalize(stored);
    if (store && stored !== undefined) persist(cached); // one-time migration
  } else {
    cached = normalize(stored);
  }
  return getSettings();
}

/** Persist the current settings (best-effort). */
function persist(settings: NamingSettings): void {
  if (backend) {
    backend.set(STORAGE_KEY, settings).catch(() => {
      /* persistence is best-effort */
    });
    return;
  }
  try {
    localStorage.setItem(LEGACY_LOCALSTORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* persistence is best-effort */
  }
}

/**
 * Return the current merged settings (defaults + stored overrides).
 * The result is a fresh object — mutations are harmless.
 */
export function getSettings(): NamingSettings {
  if (cached === null) {
    cached = normalize(readLegacy());
  }
  return { ...cached };
}

/** Merge a partial update into the settings and persist immediately. */
export function updateSettings(partial: Partial<NamingSettings>): void {
  const next: NamingSettings = { ...getSettings(), ...partial };
  cached = next;
  persist(next);
}

/** Whether station naming is currently active. */
export function isEnabled(): boolean {
  return getSettings().enabled;
}

/** Update the master toggle and persist it. */
export function setEnabled(value: boolean): void {
  updateSettings({ enabled: value });
}
