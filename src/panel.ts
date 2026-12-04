/**
 * "Suggest names" toolbar panel: ranked neighborhood, street and landmark
 * names for the station the player last selected, applied with one click.
 *
 * Built with the game's own React (`api.utils.React`), so the mod bundles no
 * React of its own.
 */

import type { ModdingAPI } from './types/api';
import type { StationClass } from './records';
import {
  applySuggestion,
  getSuggestions,
  restoreRoadName,
  type StationSuggestions,
  type Suggestion,
} from './suggestions';

// ---------------------------------------------------------------------------
// Selected station (set from the onStationSelected hook)
// ---------------------------------------------------------------------------

let selectedId: string | null = null;
const listeners = new Set<(id: string | null) => void>();

export function selectStation(id: string | null): void {
  selectedId = id;
  for (const fn of listeners) fn(id);
}

export function getSelectedStation(): string | null {
  return selectedId;
}

function subscribe(fn: (id: string | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

const STATUS_TEXT: Partial<Record<StationClass, string>> = {
  named: 'Named by this mod',
  manual: 'Renamed by you',
  pending: 'No name found yet',
};

type PanelState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'ready'; data: StationSuggestions };

/** Create the panel component, bound to the API. */
export function createSuggestPanel(api: ModdingAPI): () => unknown {
  const { React } = api.utils;
  const h = React.createElement;

  return function SuggestPanel() {
    const [id, setId] = React.useState<string | null>(selectedId);
    const [state, setState] = React.useState<PanelState>({ kind: 'idle' });
    const [version, setVersion] = React.useState(0);

    React.useEffect(() => subscribe(setId), []);

    React.useEffect(() => {
      if (!id) {
        setState({ kind: 'idle' });
        return;
      }
      let live = true;
      setState({ kind: 'loading' });
      getSuggestions(api, id)
        .then((data) => {
          if (live) setState(data ? { kind: 'ready', data } : { kind: 'missing' });
        })
        .catch(() => {
          if (live) setState({ kind: 'missing' });
        });
      return () => {
        live = false;
      };
    }, [id, version]);

    const refresh = () => setVersion((v) => v + 1);

    if (state.kind === 'idle') {
      return h('p', { className: 'p-3 text-sm text-muted-foreground' }, 'Select a station to see name suggestions.');
    }
    if (state.kind === 'loading') {
      return h('p', { className: 'p-3 text-sm text-muted-foreground' }, 'Looking for names nearby…');
    }
    if (state.kind === 'missing') {
      return h('p', { className: 'p-3 text-sm text-muted-foreground' }, 'That station no longer exists.');
    }

    const { station, status, groups } = state.data;

    const pick = (s: Suggestion) => {
      if (applySuggestion(api, station.id, s.name)) {
        api.ui.showNotification(`Renamed to ${s.name}.`, 'success');
      } else {
        api.ui.showNotification(`Couldn't rename ${station.name}.`, 'error');
      }
      refresh();
    };

    const restore = () => {
      if (restoreRoadName(api, station.id)) {
        api.ui.showNotification('Restored the road name.', 'success');
      } else {
        api.ui.showNotification("Couldn't restore the road name.", 'error');
      }
      refresh();
    };

    const row = (s: Suggestion) =>
      h(
        'li',
        { key: s.name },
        h(
          'button',
          {
            type: 'button',
            disabled: s.current,
            onClick: () => pick(s),
            title: s.taken ? 'Another station already uses this name' : undefined,
            className:
              'w-full flex items-center justify-between gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent disabled:opacity-60 disabled:hover:bg-transparent',
          },
          h('span', { className: 'truncate' }, s.name),
          h(
            'span',
            { className: 'shrink-0 text-xs text-muted-foreground tabular-nums' },
            s.current ? 'current' : s.taken ? `in use · ${Math.round(s.distanceM)} m` : `${Math.round(s.distanceM)} m`,
          ),
        ),
      );

    return h(
      'div',
      { className: 'p-3 space-y-3' },
      h(
        'div',
        null,
        h('div', { className: 'font-medium' }, station.name),
        STATUS_TEXT[status] ? h('div', { className: 'text-xs text-muted-foreground' }, STATUS_TEXT[status]) : null,
      ),
      ...groups.map((g) =>
        h(
          'section',
          { key: g.mode },
          h('h3', { className: 'mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground' }, g.label),
          g.suggestions.length > 0
            ? h('ul', { className: 'space-y-0.5' }, ...g.suggestions.map(row))
            : h('p', { className: 'px-2 text-xs text-muted-foreground' }, 'Nothing nearby'),
        ),
      ),
      h(
        'div',
        { className: 'flex gap-2 pt-1' },
        h(
          'button',
          { type: 'button', onClick: restore, className: 'rounded border px-2 py-1 text-xs hover:bg-accent' },
          'Restore road name',
        ),
        h(
          'button',
          { type: 'button', onClick: refresh, className: 'rounded border px-2 py-1 text-xs hover:bg-accent' },
          'Refresh',
        ),
      ),
    );
  };
}

/** Add the panel to the top bar (no-op on builds without toolbar panels). */
export function registerSuggestPanel(api: ModdingAPI, id: string): void {
  if (typeof api.ui.addToolbarPanel !== 'function') return;
  api.ui.addToolbarPanel({
    id,
    icon: 'Signpost',
    tooltip: 'Suggest station names',
    title: 'Station names',
    width: 320,
    render: createSuggestPanel(api) as never,
  });
}
