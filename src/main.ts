/**
 * Neighborhood Station Names
 *
 * Names stations after the nearest neighborhood label (from the base map's
 * `general-tiles` vector source), street name, or sequential position
 * — depending on the selected naming strategy.
 *
 * How it works:
 *  - A grouped settings section lets the player choose the naming mode,
 *    disambiguation style, and search radius. Settings persist in mod storage.
 *  - When blueprint tracks are placed (and again when stations are built), we
 *    look up the best name candidate for each new station and rename it via
 *    `api.actions.renameStation`.
 *  - A "Station names" toolbar panel (panel.ts) suggests names for the
 *    selected station from every strategy and applies one with a click.
 *  - A per-save record (records.ts) remembers what the mod named, so manual
 *    renames are never overwritten by automatic passes, even after reloading.
 */

import { getSettings, initSettings, updateSettings } from './settings';
import { applyToAllStationsDetailed, scheduleApplyToAllStations } from './naming';
import { forgetStation, loadRecords, resetRecords } from './records';
import { registerSuggestPanel, selectStation } from './panel';
import type { ModdingAPI } from './types/api';
import type { NamingMode, DisambiguationStyle } from './types/naming';

// Injected at build time from manifest.json (see vite.config.ts).
declare const __MOD_VERSION__: string;

const MOD_ID = 'neighborhood-station-names';
const MOD_VERSION = __MOD_VERSION__;
const TAG = '[NeighborhoodNames]';

const api = window.SubwayBuilderAPI;

if (!api) {
  console.error(`${TAG} SubwayBuilderAPI not found!`);
} else {
  console.log(`${TAG} v${MOD_VERSION} | API v${api.version}`);

  // Storage calls made after an await or from a UI handler have no mod
  // context, so the mod id must be captured here, at script top level.
  const store = typeof api.storage?.scoped === 'function' ? api.storage.scoped() : null;
  const settingsReady = initSettings(store).catch(() => getSettings());

  /** Resolves once settings and this playthrough's station record are loaded. */
  let ready: Promise<void> = settingsReady.then(() => undefined);

  const sessionId = (): string | null => {
    try {
      return api.gameState.getGameSessionId?.() ?? null;
    } catch {
      return null;
    }
  };

  // onMapReady fires for every game, including a new game after Exit to Menu
  // (which clears all mod UI), so the settings UI is registered every time.
  api.hooks.onMapReady(() => {
    ready = (async () => {
      await settingsReady;
      registerSettingsUI(api);
      registerSuggestPanel(api, `${MOD_ID}.suggest`);
      await loadRecords(store, sessionId());
      const s = getSettings();
      console.log(`${TAG} Ready (mode: ${s.mode}, naming ${s.enabled ? 'on' : 'off'}).`);
    })().catch((err: unknown) => {
      console.error(`${TAG} Failed to initialize:`, err);
      api.ui.showNotification('Neighborhood Station Names failed to load. Check console.', 'error');
    });
  });

  // The game recomputes station names *after* these hooks fire (see
  // scheduleApplyToAllStations), so the rename is deferred to run last.
  const scheduleNaming = (): void => {
    void ready.then(() => scheduleApplyToAllStations(api));
  };
  api.hooks.onBlueprintPlaced(scheduleNaming);
  // Safety net: catch stations built directly.
  api.hooks.onStationBuilt(scheduleNaming);
  api.hooks.onStationDeleted?.((stationId: string) => forgetStation(stationId));
  api.hooks.onStationSelected?.((station) => selectStation(station.id));
  api.hooks.onGameEnd?.(() => {
    resetRecords();
    selectStation(null);
  });
}

/** Add the "Station Naming" section to the settings menu (idempotent by id). */
function registerSettingsUI(api: ModdingAPI): void {
  const settings = getSettings();

  api.ui.addSeparator('settings-menu', { id: `${MOD_ID}.section-start` });
  api.ui.addText('settings-menu', { id: `${MOD_ID}.header`, text: 'Station Naming' });

  // --- Master toggle ---
  api.ui.addToggle('settings-menu', {
    id: `${MOD_ID}.enabled`,
    label: 'Name stations by neighborhood',
    defaultValue: settings.enabled,
    onChange: (value: boolean) => {
      updateSettings({ enabled: value });
      api.ui.showNotification(value ? 'Station naming on' : 'Station naming off', 'info');
    },
  });

  // --- Naming mode selector ---
  const modeOptions: { value: NamingMode; label: string }[] = [
    { value: 'neighborhood', label: 'Neighborhood' },
    { value: 'street', label: 'Street' },
    { value: 'landmark', label: 'Landmark' },
    { value: 'sequential', label: 'Sequential' },
  ];

  /**
   * Register (or re-register) the mode select with the current stored value.
   * `addSelect` is uncontrolled: the settings menu re-mounts components on
   * open and reads `defaultValue` from the registration, so re-register after
   * each change to keep it in sync.
   */
  function registerModeSelect(): void {
    api.ui.unregisterComponent('settings-menu', `${MOD_ID}.mode`);
    api.ui.addSelect('settings-menu', {
      id: `${MOD_ID}.mode`,
      label: 'Naming mode',
      options: modeOptions,
      defaultValue: getSettings().mode,
      onChange: (value: string) => {
        updateSettings({ mode: value as NamingMode });
        registerModeSelect();
        api.ui.showNotification(
          `Naming mode: ${modeOptions.find((o) => o.value === value)?.label ?? value}`,
          'info',
        );
      },
    });
  }
  registerModeSelect();

  // --- Disambiguation style selector ---
  const disambigOptions: { value: DisambiguationStyle; label: string }[] = [
    { value: 'auto', label: 'Auto' },
    { value: 'compass', label: 'Compass' },
    { value: 'hyphen', label: 'Hyphen' },
    { value: 'sequential', label: 'Sequential' },
  ];

  function registerDisambigSelect(): void {
    api.ui.unregisterComponent('settings-menu', `${MOD_ID}.disambiguation`);
    api.ui.addSelect('settings-menu', {
      id: `${MOD_ID}.disambiguation`,
      label: 'When names collide',
      options: disambigOptions,
      defaultValue: getSettings().disambiguation,
      onChange: (value: string) => {
        updateSettings({ disambiguation: value as DisambiguationStyle });
        registerDisambigSelect();
        api.ui.showNotification(
          `Disambiguation: ${disambigOptions.find((o) => o.value === value)?.label ?? value}`,
          'info',
        );
      },
    });
  }
  registerDisambigSelect();

  // --- Search radius slider ---
  api.ui.addSlider('settings-menu', {
    id: `${MOD_ID}.radius`,
    label: 'Search radius (m)',
    min: 100,
    max: 1000,
    step: 50,
    defaultValue: settings.radiusM,
    onChange: (value: number) => {
      updateSettings({ radiusM: value });
      api.ui.showNotification(`Search radius: ${value} m`, 'info');
    },
  });

  // --- Rename existing stations button ---
  api.ui.addButton('settings-menu', {
    id: `${MOD_ID}.rename-existing`,
    label: 'Rename existing stations',
    onClick: () => {
      if (!getSettings().enabled) {
        api.ui.showNotification('Turn on station naming first.', 'warning');
        return;
      }
      void applyToAllStationsDetailed(api, /* force */ true).then(({ renamed, noCandidates }) => {
        let message =
          renamed > 0 ? `Renamed ${renamed} station${renamed === 1 ? '' : 's'}.` : 'No stations renamed.';
        if (noCandidates > 0 && getSettings().mode === 'neighborhood') {
          message += ` ${noCandidates} had no nearby label. Labels only load for the area on screen, so pan there and try again.`;
        }
        api.ui.showNotification(message, renamed > 0 ? 'success' : 'info');
      });
    },
  });
}
