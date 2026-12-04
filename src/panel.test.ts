import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('./suggestions', () => ({
  getSuggestions: vi.fn(),
  applySuggestion: vi.fn(() => true),
  restoreRoadName: vi.fn(() => true),
}));

import { createSuggestPanel, getSelectedStation, registerSuggestPanel, selectStation } from './panel';
import { applySuggestion, getSuggestions, restoreRoadName, type StationSuggestions } from './suggestions';
import type { ModdingAPI } from './types/api';
import type { Station } from './types/game-state';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const station = { id: 's1', name: 'Road St' } as Station;

function data(over: Partial<StationSuggestions> = {}): StationSuggestions {
  return {
    station,
    status: 'named',
    groups: [
      {
        mode: 'neighborhood',
        label: 'Neighborhood',
        suggestions: [
          { name: 'East Village', source: 'neighborhood', distanceM: 120.4, taken: false, current: false },
          { name: 'Alphabet City', source: 'suburb', distanceM: 250, taken: true, current: false },
          { name: 'Road St', source: 'neighborhood', distanceM: 10, taken: false, current: true },
        ],
      },
      { mode: 'street', label: 'Street', suggestions: [] },
    ],
    ...over,
  };
}

function makeApi() {
  return {
    utils: { React },
    ui: { showNotification: vi.fn(), addToolbarPanel: vi.fn() },
  } as unknown as ModdingAPI & { ui: { showNotification: ReturnType<typeof vi.fn> } };
}

let container: HTMLDivElement;
let root: Root;

async function render(api: ModdingAPI) {
  const Panel = createSuggestPanel(api) as React.FC;
  await act(async () => {
    root.render(React.createElement(Panel));
  });
}

const text = () => container.textContent ?? '';
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!;

beforeEach(() => {
  vi.clearAllMocks();
  selectStation(null);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(getSuggestions).mockResolvedValue(data());
  vi.mocked(applySuggestion).mockReturnValue(true);
  vi.mocked(restoreRoadName).mockReturnValue(true);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('selection', () => {
  it('tracks the selected station', () => {
    selectStation('s9');
    expect(getSelectedStation()).toBe('s9');
  });
});

describe('SuggestPanel', () => {
  it('prompts to select a station', async () => {
    await render(makeApi());
    expect(text()).toContain('Select a station');
  });

  it('shows suggestions for the station selected before it opened', async () => {
    selectStation('s1');
    await render(makeApi());

    expect(getSuggestions).toHaveBeenCalledWith(expect.anything(), 's1');
    expect(text()).toContain('Road St');
    expect(text()).toContain('Named by this mod');
    expect(text()).toContain('East Village120 m');
    expect(text()).toContain('in use · 250 m');
    expect(text()).toContain('current');
    expect(text()).toContain('Nothing nearby');
    expect(button('Road St').disabled).toBe(true);
  });

  it('follows station selection while open', async () => {
    await render(makeApi());
    let resolve!: (d: StationSuggestions) => void;
    vi.mocked(getSuggestions).mockReturnValueOnce(new Promise((r) => (resolve = r)));

    await act(async () => selectStation('s1'));
    expect(text()).toContain('Looking for names');

    await act(async () => resolve(data({ status: 'new' })));
    expect(text()).toContain('East Village');
    expect(text()).not.toContain('Named by this mod');

    await act(async () => selectStation(null));
    expect(text()).toContain('Select a station');
  });

  it('ignores a stale result after the selection changed', async () => {
    await render(makeApi());
    let resolveFirst!: (d: StationSuggestions) => void;
    vi.mocked(getSuggestions)
      .mockReturnValueOnce(new Promise((r) => (resolveFirst = r)))
      .mockResolvedValueOnce(data({ station: { id: 's2', name: 'Second' } as Station }));

    await act(async () => selectStation('s1'));
    await act(async () => selectStation('s2'));
    await act(async () => resolveFirst(data({ station: { id: 's1', name: 'Stale' } as Station })));

    expect(text()).toContain('Second');
    expect(text()).not.toContain('Stale');
  });

  it('reports a station that no longer exists, or a failed lookup', async () => {
    vi.mocked(getSuggestions).mockResolvedValueOnce(null);
    selectStation('s1');
    await render(makeApi());
    expect(text()).toContain('no longer exists');

    vi.mocked(getSuggestions).mockRejectedValueOnce(new Error('boom'));
    await act(async () => selectStation('s2'));
    expect(text()).toContain('no longer exists');
  });

  it('applies a suggestion and refreshes', async () => {
    const api = makeApi();
    selectStation('s1');
    await render(api);

    await act(async () => button('East Village').click());
    expect(applySuggestion).toHaveBeenCalledWith(api, 's1', 'East Village');
    expect(api.ui.showNotification).toHaveBeenCalledWith('Renamed to East Village.', 'success');
    expect(getSuggestions).toHaveBeenCalledTimes(2);
  });

  it('reports a failed rename', async () => {
    vi.mocked(applySuggestion).mockReturnValue(false);
    const api = makeApi();
    selectStation('s1');
    await render(api);

    await act(async () => button('Alphabet City').click());
    expect(api.ui.showNotification).toHaveBeenCalledWith("Couldn't rename Road St.", 'error');
  });

  it('restores the road name', async () => {
    const api = makeApi();
    selectStation('s1');
    await render(api);

    await act(async () => button('Restore road name').click());
    expect(restoreRoadName).toHaveBeenCalledWith(api, 's1');
    expect(api.ui.showNotification).toHaveBeenCalledWith('Restored the road name.', 'success');

    vi.mocked(restoreRoadName).mockReturnValue(false);
    await act(async () => button('Restore road name').click());
    expect(api.ui.showNotification).toHaveBeenCalledWith("Couldn't restore the road name.", 'error');
  });

  it('refreshes on demand', async () => {
    selectStation('s1');
    await render(makeApi());
    await act(async () => button('Refresh').click());
    expect(getSuggestions).toHaveBeenCalledTimes(2);
  });
});

describe('registerSuggestPanel', () => {
  it('adds a toolbar panel', () => {
    const api = makeApi();
    registerSuggestPanel(api, 'x.suggest');
    expect(api.ui.addToolbarPanel).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'x.suggest', icon: 'Signpost', render: expect.any(Function) }),
    );
  });

  it('does nothing on builds without toolbar panels', () => {
    const api = { ui: {} } as unknown as ModdingAPI;
    expect(() => registerSuggestPanel(api, 'x.suggest')).not.toThrow();
  });
});
