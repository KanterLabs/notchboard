# Extension surfaces

See the [extension guide](EXTENSIONS.md) for connection rules.

```
                 ┌ ear ┬──────────────────────────────────────┬ ear ┐
   notch         │ ▪▪▪  12:41  [AI]  [chip] [chip]        🔔  │
                 └──────┬───────────────────────────────┬─────┘
                        │ live card (like Copy code)    │   panel drops from
                        └───────────────────────────────┘   the chip on click

   corner  ┌──────────────────────────────────┐
   island  │ ⏻  Song · Artist  [AirPods] [chip] │   panel opens upward
           └──────────────────────────────────┘
```

| Surface | What it is | Built-in equivalent |
| --- | --- | --- |
| **Chip** (`chip`) | A compact item in the notch or the corner island: icon, short text, ring, badge, or a row of status dots | Hosted indicator, AirPods pill |
| **Panel** (`panel`) | The card that opens from a chip on click, built from the elements below | Bell list, AirPods card, power menu |
| **Live card** (`offer`) | A short-lived expansion under the notch: icon or ring, title, a line of text, an optional progress bar, up to two buttons and a countdown | Copy code |

Extension chips sit in the notch's compact row after the hosted indicator
and before the bell, and in the corner island after its built-in items, in
the order of the `extensions` setting. The notch re-centres as they come and
go.

### Chip

| Field | Type | Notes |
| --- | --- | --- |
| `where` | `"notch"` or `"corner"` | Required. Changing it moves the chip (and closes its panel). |
| `label` | string | Required. The accessible name. |
| `icon` | themed icon name | Must end in `-symbolic`. |
| `text` | string | Up to 12 characters (Unicode code points). Longer text is cut to its first 11 and `…`, so the chip shows 12; the document stays valid. Also ellipsized if the chip runs out of width. |
| `ring` | number 0–1, or `"busy"` | `"busy"` is an indeterminate spinner. |
| `dots` | 1–8 of `"run"`, `"queued"`, `"low"`, `"good"` | A chip with `dots` shows only the dots (and the badge): `run` solid white, `queued` grey, `low` red, `good` green, each 8 × 5 px like the notch's grid dots. |
| `badge` | integer 0–99 | Red count, as on the bell. 0 hides it. |
| `tone` | tone | Colours the icon, text and ring. Default `normal`. |

A chip needs at least one of `icon`, `text`, `ring` or `dots`. It is at most
96 px wide. A chip is clickable only when the state also has a `panel`; a
click toggles the panel.

### Panel

`{"title": string, "items": [0 to 12 elements]}`

| Element | Fields | Sends |
| --- | --- | --- |
| `row` | `id`?, `icon`? or `ring`? (0–1 or `"busy"`, not both), `title`, `subtitle`?, `hint`?, `tone`?, `uri`? | its `id` (value `null`) when clicked. Clickable only with an `id` or `uri`. The panel stays open unless the row has a `uri`. |
| `toggle` | `id`, `label`, `value` (bool) | the new value, `true` / `false`. The switch flips at once; the next state confirms it. |
| `slider` | `id`, `label`, `icon`?, `value` (0–1) | the new value, rounded to 0.001, at most 10 per second while dragging, always the final value. State updates do not move a slider while it is being dragged. |
| `tiles` | 1–4 `{id, label, icon, uri?}` (`icon` required) | the tile's `id` |
| `gauges` | 1–3 `{label, value 0–1, tone?, charging?}` rings | nothing |
| `pills` | 1–3 `{id, label, uri?}` footer buttons; the first sits left, the rest right | the pill's `id` |
| `text` | `text`, `tone`? | nothing. Wraps. |
| `separator` | | nothing |

A new state with the same shape (same element types, element ids, tile and
pill ids, and list lengths, in the same order) updates an open panel in
place; any other change rebuilds it. Ids are compared exactly, whatever
characters they contain.

### Live card (`offer`)

| Field | Type | Notes |
| --- | --- | --- |
| `id` | id | Required. Follows the id rules below (so not `notchboard.…`). Shown once per id. |
| `title` | string | Required. |
| `icon` or `ring` | icon name, or 0–1 / `"busy"` | Not both. |
| `text` | string | One line, ellipsized. |
| `progress` | number 0–1 or `"busy"` | Draws a thin bar under the text; `"busy"` slides back and forth. |
| `seconds` | number 3–30 | Default 8. The countdown pauses while the pointer is on the notch. |
| `tone` | tone | Colours the icon or ring and the bar. |
| `uri` | web address | Clicking the card opens it. |
| `actions` | 0–2 `{id, label, uri?}` | Buttons; the first is white. |

With no actions it is a pure status card. Republishing the **same id** with
changed fields updates the card in place without restarting its countdown.
Removing `offer` (or publishing a different id) withdraws it, without a
result.

**Keep `offer` in `State` until `notchboard.offer` reports its outcome.**
The countdown is Notchboard's: it starts when the card is actually shown and
pauses while the pointer is on the notch, so an extension that removes the
offer on its own timer cuts cards short and never learns their result.

**Once per id.** An id that has been shown, suppressed or skipped is not
shown again for 24 hours. Notchboard remembers up to 4096 such ids per
extension; while that many are remembered, every new id is `suppressed`
(reported once) until the oldest age out. Ids are never forgotten early to
make room. The memory lasts for the Notchboard runtime; after a restart or
hot reload, an offer already in `State` is skipped (see Lifecycle).

Clicks: a card with a `uri` opens it (result `opened`); a click on a card
without one puts it away (result `dismissed`). A button delivers
`Activate(button id, null)`, opens its `uri` if it has one, and puts the card
away (result `opened` with a `uri`, otherwise `dismissed`). Escape on a
focused card dismisses it. No separate `Activate` is sent with the offer's own
id; its fate arrives as `notchboard.offer`.

### Common rules

- **Tones** are `normal` (white), `dim` (grey), `good` (green) and `low` (red).
- **Icons** are themed icon names ending in `-symbolic`. A name the current
  icon theme does not have is left out (no artwork, never a broken-image
  placeholder).
  Check names against the theme you target: `emblem-ok-symbolic`, for
  example, is not in current Adwaita; `object-select-symbolic` is.
- **Ids** are non-empty strings and must not start with `notchboard.`.
- **`uri`** must be `http://` or `https://` with a valid host: a DNS name,
  an IPv4 address or a bracketed IPv6 address, optionally with a port up to
  65535. No user info, no whitespace, no control characters (U+0000–U+001F)
  and no DEL anywhere; at most 2048 characters. Notchboard opens it itself with the default browser,
  closes the panel or card, and still calls `Activate` with the element's id
  if it has one.
- **Strings** that are required must not be empty or blank.
- **Unknown keys** anywhere in the document are ignored, so later versions can
  add fields. Keys for surfaces the manifest does not list are ignored too,
  even if they would be invalid.

## Visibility rules

These are enforced by Notchboard and are the same for every extension. They
reuse the built-in gates (`_hidden()`, `_menuOpen()`, `_syncReveal`,
`_syncIsland`, `toggleNotch`).

| Rule | Effect on extensions |
| --- | --- |
| **Lock screen** | Nothing is shown (chips go with the hidden islands), open panels close and the live card is put away. No element action and no `uri` is delivered while locked. Lifecycle events (`notchboard.panel` `false`, `notchboard.offer`) are still sent. |
| **Hidden islands** (`notch-hidden`) | Chips hide with their island and come back on a peek. New offers are suppressed (not queued) whenever the setting is on, even during a peek; a card showing when the islands hide is dismissed. Hiding closes extension panels. An extension cannot reveal a hidden island. |
| **Do Not Disturb, no notifications, banners off for the app** | Offers are suppressed (the app's own setting applies when the manifest has `app-id`); turning Do Not Disturb on dismisses a showing card. Chips still update. |
| **One thing under the notch** | A new offer is suppressed while a menu (bell, AI usage, hosted indicator, AirPods, power, any extension panel), the map, the overview or a Copy code prompt is open. Opening any of those menus or the map dismisses a showing card. **Copy code wins:** a verification code replaces a showing card (`replaced`), and an offer arriving while a code shows is `suppressed`. A newer offer from any extension replaces an older one (`replaced`). The hover drawer stays shut while a card or a notch panel is open. |
| **One panel at a time** | Opening an extension panel closes the bell, AI usage, hosted indicator, AirPods, power and other extension panels; opening a built-in menu closes an extension panel. Hiding the islands closes them all. |
| **Fullscreen** | Chips stay above fullscreen windows, as the notch does, unless the islands are hidden. |
| **Nothing scrolls** | A panel that would not fit the screen is cut at the last whole element. |
| **Width** | A chip is at most 96 px wide and its text is ellipsized. |
| **Reduced motion** | Status dots are always static. With reduced motion enabled, busy rings and bars hold still, and cards and panels appear without animation. |
| **Critical things** | There is no "urgent" flag. Something that must be seen sends a critical notification, which already pops up over everything. |

An extension is told the outcome of an offer but not the reason for a
suppression or dismissal. Whether the user is in Do Not Disturb or has the
screen locked is not an extension's business.
