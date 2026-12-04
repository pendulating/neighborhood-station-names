import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./types/naming', () => ({
  DEFAULT_SETTINGS: {
    enabled: true,
    mode: 'neighborhood',
    disambiguation: 'auto',
    radiusM: 500,
    sequentialFormat: 'number',
  },
}));

const STORAGE_KEY = 'neighborhood-station-names:settings';

const realLocalStorage = globalThis.localStorage;

// settings.ts reads localStorage once at module load and caches the result, so
// each test resets the module registry and re-imports after arranging storage.
async function loadSettings() {
  vi.resetModules();
  return await import('./settings');
}

// happy-dom's localStorage is a Proxy that does not survive vi.spyOn cleanly, so
// error-path tests swap the whole global for a stub and restore it afterwards.
function installStorageStub(overrides: Record<string, unknown> = {}) {
  const stub = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
    key: () => null,
    length: 0,
    ...overrides,
  };
  (globalThis as Record<string, unknown>).localStorage = stub;
}

function setStored(settings: Record<string, unknown>): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

describe('settings', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).localStorage = realLocalStorage;
  });

  it('defaults to enabled when nothing is stored', async () => {
    const { isEnabled } = await loadSettings();
    expect(isEnabled()).toBe(true);
  });

  it('reads a stored enabled=true', async () => {
    setStored({ enabled: true });
    const { isEnabled } = await loadSettings();
    expect(isEnabled()).toBe(true);
  });

  it('reads a stored enabled=false', async () => {
    setStored({ enabled: false });
    const { isEnabled } = await loadSettings();
    expect(isEnabled()).toBe(false);
  });

  it('treats a corrupted stored value as default (enabled)', async () => {
    localStorage.setItem(STORAGE_KEY, 'banana');
    const { isEnabled } = await loadSettings();
    expect(isEnabled()).toBe(true);
  });

  it('treats a stored array as default', async () => {
    localStorage.setItem(STORAGE_KEY, '[1,2,3]');
    const { isEnabled } = await loadSettings();
    expect(isEnabled()).toBe(true);
  });

  it('treats a stored null as default', async () => {
    localStorage.setItem(STORAGE_KEY, 'null');
    const { isEnabled } = await loadSettings();
    expect(isEnabled()).toBe(true);
  });

  it('defaults to enabled when reading storage throws', async () => {
    installStorageStub({
      getItem: () => {
        throw new Error('storage unavailable');
      },
    });
    const { isEnabled } = await loadSettings();
    expect(isEnabled()).toBe(true);
  });

  it('persists the toggle so a later load sees it', async () => {
    const first = await loadSettings();
    first.setEnabled(false);
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(stored.enabled).toBe(false);

    const second = await loadSettings();
    expect(second.isEnabled()).toBe(false);
  });

  it('updates the in-memory value immediately on setEnabled', async () => {
    const { isEnabled, setEnabled } = await loadSettings();
    expect(isEnabled()).toBe(true);
    setEnabled(false);
    expect(isEnabled()).toBe(false);
    setEnabled(true);
    expect(isEnabled()).toBe(true);
  });

  it('swallows write errors (persistence is best-effort)', async () => {
    installStorageStub({
      setItem: () => {
        throw new Error('quota exceeded');
      },
    });
    const { isEnabled, setEnabled } = await loadSettings();
    expect(() => setEnabled(false)).not.toThrow();
    expect(isEnabled()).toBe(false);
  });

  it('getSettings returns the full settings object', async () => {
    setStored({ enabled: true, mode: 'street', radiusM: 800 });
    const { getSettings } = await loadSettings();
    const settings = getSettings();
    expect(settings.enabled).toBe(true);
    expect(settings.mode).toBe('street');
    expect(settings.radiusM).toBe(800);
    expect(settings.disambiguation).toBe('auto'); // default
  });

  it('updateSettings merges partial updates', async () => {
    const { updateSettings, getSettings } = await loadSettings();
    updateSettings({ mode: 'sequential', radiusM: 300 });
    const settings = getSettings();
    expect(settings.mode).toBe('sequential');
    expect(settings.radiusM).toBe(300);
    expect(settings.enabled).toBe(true); // unchanged
  });

  it('updateSettings persists the merged object', async () => {
    const { updateSettings } = await loadSettings();
    updateSettings({ mode: 'sequential', radiusM: 200 });
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(stored.mode).toBe('sequential');
    expect(stored.radiusM).toBe(200);
    expect(stored.enabled).toBe(true);
  });

  it('degrades gracefully when stored mode is a removed value (e.g. landmark)', async () => {
    setStored({ enabled: true, mode: 'landmark', radiusM: 500 });
    const { getSettings } = await loadSettings();
    const settings = getSettings();
    expect(settings.mode).toBe('landmark');
    expect(settings.enabled).toBe(true);
    expect(settings.radiusM).toBe(500);
  });
});
describe('settings with mod storage (api.storage.scoped())', () => {
  function makeBackend(initial: Record<string, unknown> = {}) {
    const data = new Map(Object.entries(initial));
    return {
      data,
      get: vi.fn(async (key: string) => data.get(key)),
      set: vi.fn(async (key: string, value: unknown) => {
        data.set(key, value);
      }),
    };
  }

  beforeEach(() => {
    localStorage.clear();
  });

  it('loads settings from mod storage', async () => {
    const backend = makeBackend({ settings: { enabled: false, mode: 'street', radiusM: 700 } });
    const { initSettings, getSettings } = await loadSettings();

    await initSettings(backend as never);
    expect(getSettings()).toMatchObject({ enabled: false, mode: 'street', radiusM: 700 });
    expect(backend.set).not.toHaveBeenCalled();
  });

  it('migrates a legacy localStorage value into mod storage once', async () => {
    setStored({ enabled: false, mode: 'sequential' });
    const backend = makeBackend();
    const { initSettings, getSettings } = await loadSettings();

    await initSettings(backend as never);
    expect(getSettings()).toMatchObject({ enabled: false, mode: 'sequential' });
    expect(backend.set).toHaveBeenCalledTimes(1);
    expect(backend.data.get('settings')).toMatchObject({ enabled: false, mode: 'sequential' });
  });

  it('uses defaults (and writes nothing) when neither store has a value', async () => {
    const backend = makeBackend();
    const { initSettings, getSettings } = await loadSettings();

    expect(await initSettings(backend as never)).toMatchObject({ enabled: true, mode: 'neighborhood' });
    expect(getSettings().radiusM).toBe(500);
    expect(backend.set).not.toHaveBeenCalled();
  });

  it('falls back to the legacy value when mod storage throws', async () => {
    setStored({ mode: 'street' });
    const backend = makeBackend();
    backend.get.mockRejectedValueOnce(new Error('ipc down'));
    const { initSettings, getSettings } = await loadSettings();

    await initSettings(backend as never);
    expect(getSettings().mode).toBe('street');
  });

  it('persists updates to mod storage, not localStorage', async () => {
    const backend = makeBackend();
    const { initSettings, updateSettings } = await loadSettings();
    await initSettings(backend as never);

    updateSettings({ radiusM: 250 });
    expect(backend.data.get('settings')).toMatchObject({ radiusM: 250 });
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('swallows mod storage write failures', async () => {
    const backend = makeBackend();
    backend.set.mockRejectedValue(new Error('disk full'));
    const { initSettings, updateSettings, getSettings } = await loadSettings();
    await initSettings(backend as never);

    updateSettings({ radiusM: 250 });
    await Promise.resolve();
    expect(getSettings().radiusM).toBe(250);
  });

  it('works with no backend (browser / older game)', async () => {
    setStored({ mode: 'street' });
    const { initSettings } = await loadSettings();
    expect((await initSettings(null)).mode).toBe('street');
  });
});
