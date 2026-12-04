import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./naming', () => ({
  applyToAllStationsDetailed: vi.fn(() => Promise.resolve({ renamed: 0, noCandidates: 0 })),
  scheduleApplyToAllStations: vi.fn(() => Promise.resolve()),
}));
vi.mock('./settings', () => ({
  getSettings: vi.fn(() => ({
    enabled: true,
    mode: 'neighborhood' as const,
    disambiguation: 'auto' as const,
    radiusM: 500,
    sequentialFormat: 'number' as const,
  })),
  initSettings: vi.fn(() => Promise.resolve()),
  updateSettings: vi.fn(),
}));
vi.mock('./records', () => ({
  loadRecords: vi.fn(() => Promise.resolve()),
  forgetStation: vi.fn(),
  resetRecords: vi.fn(),
}));

vi.mock('./panel', () => ({
  registerSuggestPanel: vi.fn(),
  selectStation: vi.fn(),
}));

type Handler = (...args: unknown[]) => void;

const SCOPED = { get: vi.fn(), set: vi.fn(), delete: vi.fn(), keys: vi.fn(), modId: 'neighborhood-station-names' };

function makeMockApi() {
  const handlers: Record<string, Handler[]> = {};
  const toggles: Array<Record<string, unknown>> = [];
  const buttons: Array<Record<string, unknown>> = [];
  const selects: Array<Record<string, unknown>> = [];
  const sliders: Array<Record<string, unknown>> = [];
  const notifications: Array<{ message: string; type?: string }> = [];
  const on = (name: string) => (cb: Handler) => {
    (handlers[name] ??= []).push(cb);
  };
  const api = {
    version: '1.0.0',
    storage: { scoped: vi.fn(() => SCOPED) } as Record<string, unknown>,
    gameState: { getGameSessionId: vi.fn((): string | null => 'session-1') },
    ui: {
      addToggle: vi.fn((_p: string, opts: Record<string, unknown>) => void toggles.push(opts)),
      addButton: vi.fn((_p: string, opts: Record<string, unknown>) => void buttons.push(opts)),
      addSelect: vi.fn((_p: string, opts: Record<string, unknown>) => void selects.push(opts)),
      addSlider: vi.fn((_p: string, opts: Record<string, unknown>) => void sliders.push(opts)),
      addText: vi.fn(),
      addSeparator: vi.fn(),
      unregisterComponent: vi.fn(),
      showNotification: vi.fn((message: string, type?: string) => {
        notifications.push({ message, type });
      }),
    },
    hooks: {
      onMapReady: on('mapReady'),
      onBlueprintPlaced: on('blueprintPlaced'),
      onStationBuilt: on('stationBuilt'),
      onStationDeleted: on('stationDeleted'),
      onStationSelected: on('stationSelected'),
      onGameEnd: on('gameEnd'),
    },
  };
  return { api, handlers, toggles, buttons, selects, sliders, notifications };
}

// main.ts reads window.SubwayBuilderAPI at import time and keeps module-level
// state, so each test resets the registry and re-imports with a fresh API.
async function loadMain(api: unknown) {
  (globalThis as Record<string, unknown>).SubwayBuilderAPI = api;
  if (typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>).SubwayBuilderAPI = api;
  }
  vi.resetModules();
  await import('./main');
  const [naming, settings, records, panel] = await Promise.all([
    import('./naming'),
    import('./settings'),
    import('./records'),
    import('./panel'),
  ]);
  return { naming, settings, records, panel };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function fireMapReady(handlers: Record<string, Handler[]>) {
  handlers.mapReady[0]();
  await flush();
}

describe('main wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fails gracefully when the API is missing', async () => {
    await loadMain(undefined);
    expect(console.error).toHaveBeenCalled();
  });

  it('captures the storage scope at load and initializes settings with it', async () => {
    const mock = makeMockApi();
    const { settings } = await loadMain(mock.api);
    expect(mock.api.storage.scoped).toHaveBeenCalledTimes(1);
    expect(settings.initSettings).toHaveBeenCalledWith(SCOPED);
  });

  it('uses no storage backend on builds without storage.scoped', async () => {
    const mock = makeMockApi();
    delete mock.api.storage.scoped;
    const { settings } = await loadMain(mock.api);
    expect(settings.initSettings).toHaveBeenCalledWith(null);
  });

  it('registers game hooks once, at load', async () => {
    const mock = makeMockApi();
    await loadMain(mock.api);
    for (const name of ['mapReady', 'blueprintPlaced', 'stationBuilt', 'stationDeleted', 'stationSelected', 'gameEnd']) {
      expect(mock.handlers[name]).toHaveLength(1);
    }
  });

  it('registers UI and loads the session record when the map is ready', async () => {
    const mock = makeMockApi();
    const { records } = await loadMain(mock.api);
    await fireMapReady(mock.handlers);

    expect(mock.toggles.map((t) => t.id)).toEqual(['neighborhood-station-names.enabled']);
    expect(mock.buttons.map((b) => b.id)).toEqual(['neighborhood-station-names.rename-existing']);
    expect(records.loadRecords).toHaveBeenCalledWith(SCOPED, 'session-1');
  });

  it('re-registers the UI on every map ready (a new game after Exit to Menu clears it)', async () => {
    const mock = makeMockApi();
    const { records } = await loadMain(mock.api);
    await fireMapReady(mock.handlers);
    mock.handlers.gameEnd[0]();
    mock.api.gameState.getGameSessionId.mockReturnValue('session-2');
    await fireMapReady(mock.handlers);

    expect(mock.toggles).toHaveLength(2);
    expect(records.resetRecords).toHaveBeenCalledTimes(1);
    expect(records.loadRecords).toHaveBeenLastCalledWith(SCOPED, 'session-2');
  });

  it('loads without a session id when getGameSessionId throws', async () => {
    const mock = makeMockApi();
    mock.api.gameState.getGameSessionId.mockImplementation(() => {
      throw new Error('no game');
    });
    const { records } = await loadMain(mock.api);
    await fireMapReady(mock.handlers);
    expect(records.loadRecords).toHaveBeenCalledWith(SCOPED, null);
  });

  it('still starts when settings fail to load', async () => {
    const mock = makeMockApi();
    const settingsMod = await import('./settings');
    vi.mocked(settingsMod.initSettings).mockRejectedValueOnce(new Error('bad'));
    await loadMain(mock.api);
    await fireMapReady(mock.handlers);
    expect(mock.toggles).toHaveLength(1);
  });

  it('reports a failed initialization', async () => {
    const mock = makeMockApi();
    const { records } = await loadMain(mock.api);
    vi.mocked(records.loadRecords).mockRejectedValueOnce(new Error('boom'));
    await fireMapReady(mock.handlers);
    expect(mock.notifications.some((n) => n.type === 'error')).toBe(true);
  });

  it('routes blueprint placement through the deferred scheduler', async () => {
    const mock = makeMockApi();
    const { naming } = await loadMain(mock.api);
    await fireMapReady(mock.handlers);

    mock.handlers.blueprintPlaced[0]();
    await flush();

    expect(naming.scheduleApplyToAllStations).toHaveBeenCalledTimes(1);
    expect(naming.scheduleApplyToAllStations).toHaveBeenCalledWith(mock.api);
    expect(naming.applyToAllStationsDetailed).not.toHaveBeenCalled();
  });

  it('routes station construction through the deferred scheduler', async () => {
    const mock = makeMockApi();
    const { naming } = await loadMain(mock.api);
    await fireMapReady(mock.handlers);

    mock.handlers.stationBuilt[0]();
    await flush();

    expect(naming.scheduleApplyToAllStations).toHaveBeenCalledWith(mock.api);
  });

  it('registers the suggest panel on every map ready', async () => {
    const mock = makeMockApi();
    const { panel } = await loadMain(mock.api);
    await fireMapReady(mock.handlers);
    await fireMapReady(mock.handlers);
    expect(panel.registerSuggestPanel).toHaveBeenCalledTimes(2);
    expect(panel.registerSuggestPanel).toHaveBeenCalledWith(mock.api, 'neighborhood-station-names.suggest');
  });

  it('feeds station selection to the panel, and clears it at game end', async () => {
    const mock = makeMockApi();
    const { panel } = await loadMain(mock.api);
    mock.handlers.stationSelected[0]({ id: 's4' });
    expect(panel.selectStation).toHaveBeenLastCalledWith('s4');
    mock.handlers.gameEnd[0]();
    expect(panel.selectStation).toHaveBeenLastCalledWith(null);
  });

  it('offers landmark as a naming mode', async () => {
    const mock = makeMockApi();
    await loadMain(mock.api);
    await fireMapReady(mock.handlers);
    const modeSelect = mock.selects.find((s) => s.id === 'neighborhood-station-names.mode')!;
    expect((modeSelect.options as Array<{ value: string }>).map((o) => o.value)).toEqual([
      'neighborhood',
      'street',
      'landmark',
      'sequential',
    ]);
  });

  it('forgets deleted stations', async () => {
    const mock = makeMockApi();
    const { records } = await loadMain(mock.api);
    mock.handlers.stationDeleted[0]('s9', 'Old Name');
    expect(records.forgetStation).toHaveBeenCalledWith('s9');
  });

  it('toggle change persists the setting without touching existing stations', async () => {
    const mock = makeMockApi();
    const { settings, naming } = await loadMain(mock.api);
    await fireMapReady(mock.handlers);

    (mock.toggles[0].onChange as (value: boolean) => void)(false);
    (mock.toggles[0].onChange as (value: boolean) => void)(true);

    expect(settings.updateSettings).toHaveBeenCalledWith({ enabled: false });
    expect(settings.updateSettings).toHaveBeenCalledWith({ enabled: true });
    expect(naming.applyToAllStationsDetailed).not.toHaveBeenCalled();
    expect(mock.notifications.map((n) => n.message)).toEqual(['Station naming off', 'Station naming on']);
  });

  it('rename button warns and does nothing while disabled', async () => {
    const mock = makeMockApi();
    const { naming, settings } = await loadMain(mock.api);
    await fireMapReady(mock.handlers);
    vi.mocked(settings.getSettings).mockReturnValueOnce({
      enabled: false,
      mode: 'neighborhood',
      disambiguation: 'auto',
      radiusM: 500,
      sequentialFormat: 'number',
    });

    (mock.buttons[0].onClick as () => void)();

    expect(mock.notifications.some((n) => n.type === 'warning')).toBe(true);
    expect(naming.applyToAllStationsDetailed).not.toHaveBeenCalled();
  });

  it('rename button force-applies and reports the count', async () => {
    const mock = makeMockApi();
    const { naming } = await loadMain(mock.api);
    vi.mocked(naming.applyToAllStationsDetailed).mockResolvedValue({ renamed: 3, noCandidates: 0 });
    await fireMapReady(mock.handlers);

    (mock.buttons[0].onClick as () => void)();
    await flush();

    expect(naming.applyToAllStationsDetailed).toHaveBeenCalledWith(mock.api, true);
    expect(mock.notifications).toContainEqual({ message: 'Renamed 3 stations.', type: 'success' });
  });

  it('rename button explains stations with no label in neighborhood mode', async () => {
    const mock = makeMockApi();
    const { naming } = await loadMain(mock.api);
    vi.mocked(naming.applyToAllStationsDetailed).mockResolvedValue({ renamed: 1, noCandidates: 2 });
    await fireMapReady(mock.handlers);

    (mock.buttons[0].onClick as () => void)();
    await flush();

    const last = mock.notifications[mock.notifications.length - 1]!;
    expect(last.message).toMatch(/^Renamed 1 station\. 2 had no nearby label/);
    expect(last.type).toBe('success');
  });

  it('rename button omits the label hint outside neighborhood mode', async () => {
    const mock = makeMockApi();
    const { naming, settings } = await loadMain(mock.api);
    vi.mocked(naming.applyToAllStationsDetailed).mockResolvedValue({ renamed: 0, noCandidates: 2 });
    await fireMapReady(mock.handlers);
    vi.mocked(settings.getSettings).mockReturnValue({
      enabled: true,
      mode: 'street',
      disambiguation: 'auto',
      radiusM: 500,
      sequentialFormat: 'number',
    });

    (mock.buttons[0].onClick as () => void)();
    await flush();

    expect(mock.notifications[mock.notifications.length - 1]).toEqual({ message: 'No stations renamed.', type: 'info' });
  });

  it('mode select change persists the setting and re-registers the select', async () => {
    const mock = makeMockApi();
    const { settings } = await loadMain(mock.api);
    await fireMapReady(mock.handlers);

    const modeSelect = mock.selects.find((s) => s.id === 'neighborhood-station-names.mode')!;
    (modeSelect.onChange as (v: string) => void)('street');
    (modeSelect.onChange as (v: string) => void)('unknown');

    expect(settings.updateSettings).toHaveBeenCalledWith({ mode: 'street' });
    expect(mock.notifications.some((n) => n.message.includes('Street'))).toBe(true);
    expect(mock.notifications.some((n) => n.message.includes('unknown'))).toBe(true);
    expect(mock.selects.filter((s) => s.id === 'neighborhood-station-names.mode')).toHaveLength(3);
  });

  it('disambiguation select change persists the setting', async () => {
    const mock = makeMockApi();
    const { settings } = await loadMain(mock.api);
    await fireMapReady(mock.handlers);

    const select = mock.selects.find((s) => s.id === 'neighborhood-station-names.disambiguation')!;
    (select.onChange as (v: string) => void)('compass');
    (select.onChange as (v: string) => void)('unknown');

    expect(settings.updateSettings).toHaveBeenCalledWith({ disambiguation: 'compass' });
    expect(mock.notifications.some((n) => n.message.includes('Compass'))).toBe(true);
  });

  it('radius slider change persists the setting', async () => {
    const mock = makeMockApi();
    const { settings } = await loadMain(mock.api);
    await fireMapReady(mock.handlers);

    (mock.sliders[0].onChange as (v: number) => void)(750);

    expect(settings.updateSettings).toHaveBeenCalledWith({ radiusM: 750 });
    expect(mock.notifications.some((n) => n.message.includes('750'))).toBe(true);
  });
});
