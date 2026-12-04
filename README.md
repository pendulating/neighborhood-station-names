# Neighborhood Station Names

*A mod for Subway Builder that names stations after their neighborhoods, rather than the nearest road.*


## What it does

Specifically, the mod introduces three behaviors: a toggle, "Name stations by neighborhood," which switches neighborhood-based naming on or off (on by default); a button, "Rename existing stations by neighborhood," which re-applies neighborhood names to every station already on the map; and automatic naming, which labels each new station as we place it in blueprint mode or construct it, whenever the toggle is on.

## Naming modes and suggestions

The "Naming mode" setting picks where automatic names come from:

- **Neighborhood** (default): the nearest neighborhood or suburb label.
- **Street**: the nearest street, from the city's road data.
- **Landmark**: the nearest named landmark. Existing rail and bus stations rank first, then civic and cultural buildings (city halls, universities, libraries, museums, stadiums, places of worship), then other named non-residential buildings and parks. Falls back to the neighborhood when nothing qualifies.
- **Sequential**: numbers along the line.

The **Station names** button in the top bar (signpost icon) opens a panel for the station you last selected. It lists the top neighborhood, street and landmark names nearby, whatever mode is set, with distances and an "in use" marker for names another station already has. Click one to apply it, or restore the game's road-based name. Names chosen here are never changed by automatic naming, and other stations at the same interchange take them too.

## UX

The mod does not fight a manual rename: once you change a name by hand, automatic naming leaves it alone, and this holds across saving and reloading. The mod keeps a small per-playthrough record of the names it assigned, so it can tell its own names from yours. To pick a name, it considers every nearby neighborhood and suburb label and uses the single nearest one, so a closer suburb wins over a more distant neighborhood. It looks within the configured search radius of each station, and if nothing qualifies it leaves the road-based name in place.

Each name is given to at most one station. The exception is an interchange: stations the game groups together share one name. If several stations share the same nearest label, the first keeps it and the rest are disambiguated (e.g. "North Greenpoint") according to the "When names collide" setting, or keep their road-based names. Turnaround (pocket) stations are never renamed.

When you load a save that the mod has not seen before, stations that already exist are treated as yours and are left alone; only stations built from then on are named automatically. Use "Rename existing stations" to apply names to the whole network. That button is the one action that does override earlier names, including manual ones.

Neighborhood labels come from the base map, which only loads the area around what is on screen. If "Rename existing stations" reports stations with no nearby label, pan to them and run it again. Street mode reads the city's road data directly and works anywhere.

## Requirements

The mod requires the following:

- Subway Builder v1.3.0 or newer.
- A map that includes neighborhood labels, which is true of the default maps and most high-quality modded maps.

## Installation

Install with Railyard, then enable the mod in-game under Settings -> Mods.

## Usage

1. Open Settings and confirm that "Name stations by neighborhood" is on.
2. Place stations as usual; each new station takes the name of its nearest neighborhood.
3. To rename stations that already exist (e.g., after turning the toggle on for the first time), click "Rename existing stations by neighborhood."

Settings are saved with the game's per-mod storage. Settings saved by v0.4 and earlier are migrated automatically.

## Building from source
Contributions are welcome and please report issues! To build the mod yourself, use pnpm:

```bash
pnpm install      # install dependencies
pnpm build        # write the mod to dist/
pnpm test         # run the automated test suite
```

The repository ships with an automated test suite and continuous-integration checks; on every push, it runs the type checker, the tests (with enforced coverage thresholds), and a build.


## License

This mod is released under the MIT License.
