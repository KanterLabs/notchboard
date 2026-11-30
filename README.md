<div align="center">

<img alt="Notchboard: a black notch hung from the top edge, a corner island in the bottom left with the playing song and AirPods battery, and an empty workspace's app launcher" src="docs/assets/launchpad.png" width="720">

<br>

**Every app on its own screen in a 2D grid, with two Dynamic Islands in place of the top bar.**

[![CI](https://github.com/KanterLabs/notchboard/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/KanterLabs/notchboard/actions/workflows/ci.yml)
![GNOME Shell](https://img.shields.io/badge/GNOME_Shell-49_%7C_50-4A86CF?logo=gnome&logoColor=white)
![GJS](https://img.shields.io/badge/GJS-ESM-F7DF1E?logo=javascript&logoColor=black)
![No build step](https://img.shields.io/badge/build_step-none-6d5efc)
![Tested headless](https://img.shields.io/badge/tested-real_headless_gnome--shell-2ea44f)

[Quick start](#quick-start) ·
[Features](#features) ·
[Shortcuts](#shortcuts) ·
[Settings](#settings) ·
[How it works](#how-it-works) ·
[Development](#development)

</div>

---

Notchboard is a GNOME Shell extension that turns workspaces into a board.
Each normal window gets its own workspace in a three-column grid, and
`Super` + arrows slides between them. The full-width top bar is replaced by
two black islands styled like iPhone's Dynamic Island, curved into the edges
of the screen. A **notch** hung from the top edge holds a live mini-map of the
grid, the date and clock, and your notifications. A **corner island** in the bottom left
holds power, sound, the song that's playing, AirPods and the laptop battery.

<a id="quick-start"></a>

## 🚀 Quick start

Requires GNOME Shell 49 or 50 on Wayland.

```sh
git clone https://github.com/KanterLabs/notchboard.git
cd notchboard
make install
```

Log out and back in once so GNOME Shell discovers the extension. After that,
`make install` updates a running copy in place, with no logout.

To turn it off, use the Extensions app or
`gnome-extensions disable notchboard@kanterlabs.dev`. Disabling puts every
window, setting, shortcut, dock and the top bar back the way they were.

<a id="features"></a>

## ✨ Features

### The board

- **One app per screen.** New windows open maximized in the nearest empty
  cell. Positions stay put when other windows close, and rows grow as needed
  (up to GNOME's 36 workspaces).
- **Spatial navigation.** `Super` + arrows, or `Super` + `W` `A` `S` `D`,
  slides to the neighbouring cell; add `Shift` to carry the focused window
  with you. Edges and occupied cells
  give a small nudge instead of wrapping.
- **Live map.** Hold `Super` and the notch grows into a map of every cell with
  live thumbnails, while the corner island grows up out of its corner with
  what's playing, the volume and the battery; release it and both fold away. Click the notch's grid to
  pin the map, then click a cell to jump there.
- **Launcher on empty screens.** An empty cell shows your favourite and
  most-used apps with search, so a new screen is always one keystroke from
  something useful.
- **Search from anywhere.** A quick tap of `Super` drops a search panel from
  the notch. It finds apps, open windows and the cell each one is in, answers
  sums, runs system and grid actions, and lists files, settings and anything
  else GNOME's search providers offer, with a web search last. `Enter` opens
  the top result.

<img alt="The Notchboard map: a three-column grid of live window thumbnails with empty cells" src="docs/assets/map.png" width="360">
### The notch

<img alt="The notch hung from the top edge: grid dots, clock, AI usage readings and a notification bell" src="docs/assets/island.png" width="520">

- **Grid at a glance.** Dots show which cells are occupied and where you are.
  A red dot marks a window with unseen notifications.
  Hover for a drawer with your position, `+` (new space), `↻` (pack the grid)
  and hide.
- **Date and calendar.** The day sits in grey before the time. Click it for a
  month view with today ringed and event days dotted; pick a day to see its
  events from GNOME's calendar accounts.
- **Notifications without pop-ups.** Banners go to a bell instead. It wiggles
  and counts what you missed, and a click shows the list. Critical alerts,
  such as low battery, still pop up.
- **Copy sign-in codes.** A verification code in an incoming notification
  briefly expands the notch with a **Copy code** button, a countdown and a
  “Copied” confirmation. Works with Gmail in Chrome when the code is in its
  desktop notification preview.
- **AI plan usage.** Claude and Codex each show their logo inside a ring of
  what is left in their tightest window: green, then amber with a countdown
  to the reset at 25% left, then red. A click drops a card with every window,
  its reset, and a pace tick marking what would be left if usage were spread
  evenly. It reads the sign-ins `claude` and `codex` already keep (in
  `~/.claude` and `~/.codex`, or `CLAUDE_CONFIG_DIR` and `CODEX_HOME`), never
  writes or stores them, and a provider you are not signed in to stays hidden.
- **One panel indicator of your choice** can also live in the notch, by its
  status-area key (`hosted-indicator`).

<img alt="Notification list dropping down from the bell" src="docs/assets/notifications.png" width="520">

### The corner island

<img alt="The corner island in the bottom left: power icon, the playing song, AirPods battery ring, and a battery line along its bottom" src="docs/assets/power-island.png" width="300">

- **Now playing.** While music or video plays, the song and artist show in the
  island. Click for the cover, previous, play/pause and next.
- **Power without a menu bar.** Lock, Sleep, Restart and Shut Down, plus Log
  Out. Restart, shut down and log out are confirmed right in the island with a
  countdown ring instead of GNOME's dialog, and apps with unsaved work are
  named.
- **Sound.** Volume and microphone sliders and output devices live in the
  expanded island. Scroll on the island to change the volume, middle-click to
  mute; volume keys stretch it into a level bar instead of GNOME's pop-up.
- **AirPods.** With [EarPort](https://github.com/Anoryth/earport) installed,
  the island shows AirPods battery and noise control. A card appears when they
  connect. When AirPods don't report battery over EarPort's link, Notchboard
  reads their Bluetooth LE broadcast instead (10% steps).
- **Battery.** Hold `Super` and the grown island shows laptop charge with the
  time left, or the time to full while charging: white, green on power, red
  when low. Plugging in glows the island green and stretches the pill into a
  charging row whose battery fills up to the charge, coming out for a moment
  even while the islands are hidden.

<p>
<img alt="The expanded corner island: battery, the playing song with playback controls, and Lock, Sleep, Restart and Shut Down" src="docs/assets/power-menu.png" width="345">
<img alt="Shut down confirmation in the corner island with a red countdown ring" src="docs/assets/power-confirm.png" width="345">
</p>
<img alt="AirPods card with battery for each bud and the case, and noise control" src="docs/assets/airpods.png" width="420">

### Hiding

`Super` + `Shift` + `H` hides both islands. Touch the top edge or the
bottom-left corner to peek at one; it tucks away again when you leave. A
shutdown or restart confirmation always shows.

<a id="shortcuts"></a>

## ⌨️ Shortcuts

| Shortcut | Action |
| --- | --- |
| `Super` (tap) | Open or close search |
| `Super` (hold) | Show the grid map until released |
| `Super` + arrows or `W` `A` `S` `D` | Move to the neighbouring cell |
| `Super` + `Shift` + arrows or `W` `A` `S` `D` | Carry the focused window to an empty neighbour |
| `Super` + `Shift` + `Backspace` | Pack windows together and remove unused rows |
| `Super` + `Shift` + `R` | Close this cell's windows and show its launcher |
| `Super` + `Shift` + `H` | Hide or show both islands |
| `Super` + `Space` | Open or close search, like a tap |

Every shortcut is a setting and can be rebound.

<a id="settings"></a>

## ⚙️ Settings

```sh
schemas=~/.local/share/gnome-shell/extensions/notchboard@kanterlabs.dev/schemas
gsettings --schemadir $schemas list-recursively org.gnome.shell.extensions.notchboard
```

| Key | Default | Meaning |
| --- | --- | --- |
| `animation-ms` | `280` | Workspace switch duration; GNOME's reduced-motion setting is respected |
| `notch-hidden` | `false` | Hide both islands until the pointer touches their edge |
| `ai-usage` | `['claude', 'codex']` | AI plan usage shown in the notch, by provider, in order; empty for none |
| `hosted-indicator` | `''` | Panel indicator shown in the notch, by status-area key; empty for none |
| `super-hold-ms` | `200` | How long `Super` is held before the map shows; a shorter press is a tap |
| `search-web-url` | `'https://duckduckgo.com/?q=%s'` | Web search used by search, with `%s` for the query; empty for no web results |
| `grid-*` | see [Shortcuts](#shortcuts) | Keybindings |
| `extensions` | `[]` | Enabled out-of-process widget providers, in chip order. See the [extension guide](docs/EXTENSIONS.md). |

<a id="how-it-works"></a>

## 🔧 How it works

- **Live updates.** `extension.js` is a small loader that GNOME caches for
  the session. Each update is staged as an immutable, content-addressed release
  and swapped in over a session D-Bus call, keeping every window in its
  cell. A release that fails to import or start is rolled back automatically.
- **Leaves no trace.** Every GNOME setting Notchboard changes, such as fixed
  workspaces or the Super key, is journaled first and restored on disable.
  The journal survives a Shell crash, and `make restore` replays it if the
  extension can't load. Docks and the top bar are only hidden, never
  reconfigured.
- **Plays well with others.** It claims only its own navigation and search
  shortcuts, from GNOME and Tiling Assistant, and leaves their other
  shortcuts alone. By default that takes `Super` + `A` (app grid), `Super` +
  `S` (quick settings) and `Super` + `Space` (switching input sources) from
  GNOME; change the matching `grid-*` setting to keep one.

More detail is in [docs/USAGE.md](docs/USAGE.md).

<a id="development"></a>

## 🧪 Development

```sh
make test         # grid, search and calendar logic, settings schema
make test-shell   # the integration suite in a real headless gnome-shell
make status       # which release is running
```

The integration suite starts an isolated headless GNOME Shell with its own
D-Bus session, settings and data. It drives real GTK windows, keyboard and
pointer input, notifications, a fake EarPort service and hot reloads, and
saves screenshots. Set `NOTCHBOARD_TEST_TILING=1` or `NOTCHBOARD_TEST_DOCK=1`
to also run your installed Tiling Assistant or Dash to Dock alongside it.
`NOTCHBOARD_TEST_SCALE=2` renders the same layout at 2x on a light
background; the screenshots in `docs/assets` are cropped from such a run.

## License

[MIT](LICENSE) © KanterLabs

The Claude and OpenAI logos in `icons/` come from [Simple Icons](https://simpleicons.org)
(CC0) and identify those services only. They are trademarks of Anthropic and
OpenAI, are not covered by the MIT license, and imply no endorsement.
