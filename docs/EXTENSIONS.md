# Notchboard extensions

An extension runs as a separate program and publishes state on the session
D-Bus. Notchboard renders that state using its own UI. Extensions can show a
compact chip in either island, open a panel, or offer a short-lived live card
under the notch.

See the [widget and visibility reference](EXTENSION-SURFACES.md) for fields,
states, and examples. The running status dot is steady white.

## How an extension connects

Notchboard is the D-Bus client and the extension is the service, the same way
round as search providers, MPRIS players and EarPort. Notchboard exposes no
method that lets a process push UI into the Shell.

### 1. A manifest

`<XDG data dir>/notchboard/extensions/<id>.json`: `$XDG_DATA_HOME`
(`~/.local/share`) first, then each of `$XDG_DATA_DIRS`; the first file found
wins.

```json
{
  "id": "dev.example.Focus",
  "name": "Focus timer",
  "bus-name": "dev.example.Focus",
  "object-path": "/dev/example/Focus",
  "app-id": "dev.example.Focus.desktop",
  "surfaces": ["chip", "panel", "offer"],
  "idle-chip": {"where": "notch", "icon": "alarm-symbolic"},
  "exec": ["python3", "focus.py"]
}
```

| Key | Rules |
| --- | --- |
| `id` | Letters, digits, `.`, `-`, `_` (up to 128, not starting with `.` or `-`); must equal the file name. |
| `name` | Non-empty. |
| `bus-name` | A well-known D-Bus name. |
| `object-path` | A D-Bus object path. |
| `surfaces` | Any of `chip`, `panel`, `offer`, `actions`; what the user consents to. |
| `app-id` | Optional. Its notification banner setting gates offers. |
| `idle-chip` | Optional chip shown while the program is not running; `label` defaults to `name`. A click asks D-Bus to start the service. |
| `exec` | Optional list of strings, for the future installer. Ignored by Notchboard. |

An invalid manifest is logged and the extension is skipped.

Notchboard watches the manifest directories: adding, editing or deleting an
enabled extension's manifest takes effect within about a third of a second,
without touching the setting. An edited manifest restarts that extension's
client (its chip and panel are redrawn from a fresh `State`); a deleted one
removes everything it showed.

An extension is enabled when its id is in the `extensions` setting (`as`,
default `[]`), an ordered list. The list also controls chip order. Changing the setting takes effect at once; an extension whose
manifest file is unchanged keeps running undisturbed.

### 2. One interface

```xml
<interface name="dev.kanterlabs.Notchboard.Extension1">
  <property name="State" type="s" access="read"/>
  <method name="Activate">
    <arg type="s" name="id" direction="in"/>
    <arg type="s" name="value" direction="in"/>
  </method>
</interface>
```

`State` is a JSON document, announced with the standard `PropertiesChanged`
signal (the new value in `changed_properties`, or `State` listed as
invalidated, in which case Notchboard reads it again). The signal must have
the signature `(sa{sv}as)` and `State` must be a string (`s`) variant; any
other signal or type is ignored (a wrong type is logged). Emit the signal
from the name's owner on the manifest's object path. `Activate` is how every
click, toggle and slider comes back: `id` is the id the extension gave the
element, and `value` is JSON (`true`, `0.4`, `null`). Calls are
fire-and-forget: Notchboard does not wait for the reply; the extension answers
by publishing a new state. Calls go to the name's current unique owner and
never auto-start it.

Ids starting with `notchboard.` are reserved for lifecycle events:

| Id | Value | Use |
| --- | --- | --- |
| `notchboard.panel` | `true` / `false` | The panel opened or closed. Fetch expensive data only while it is open, as the AirPods card does with its Bluetooth scan. |
| `notchboard.offer` | `{"id": "...", "result": "..."}` | What happened to an offer: `shown`, `suppressed`, `replaced`, `expired`, `dismissed` or `opened`. |

### 3. The state document

```json
{
  "chip": {"where": "notch", "icon": "alarm-symbolic", "text": "18:42",
           "ring": 0.25, "tone": "normal", "label": "Focus, 18 minutes left"},
  "panel": {"title": "Focus", "items": [
    {"type": "gauges", "gauges": [{"label": "Session", "value": 0.25}]},
    {"type": "tiles", "tiles": [
      {"id": "pause", "label": "Pause", "icon": "media-playback-pause-symbolic"},
      {"id": "stop", "label": "Stop", "icon": "media-playback-stop-symbolic"}]},
    {"type": "toggle", "id": "quiet", "label": "Mute notifications", "value": true},
    {"type": "pills", "pills": [{"id": "settings", "label": "Settings"}]}
  ]},
  "offer": {"id": "break-7", "icon": "alarm-symbolic", "title": "Time for a break",
            "text": "25 minutes done", "progress": 1, "seconds": 10,
            "actions": [{"id": "break", "label": "Start break"}]}
}
```

Every key is optional, and an empty string is the same as `{}`. Removing
`chip` removes the chip (and its panel).

### Lifecycle

- **Start.** For each enabled manifest Notchboard watches the bus name and
  asks D-Bus once to start it (`StartServiceByName`; failure is ignored).
  When the name appears it reads `State` and renders it.
- **Updates.** Each `PropertiesChanged` is validated and rendered, at most
  four times a second per extension; the latest document wins. Reads caused
  by invalidation share that budget: at most one `Get` is in flight and one
  more is remembered, however many invalidations arrive. A `Get` reply that
  started before a newer value arrived by signal is ignored. Sending the
  value in the signal is cheaper than invalidating.
- **Bad state.** A document that fails validation is dropped whole. The last
  good one stays on screen and the error is logged
  (`[Notchboard] extension <id>: state dropped: …`), once per distinct
  error. A `State` over the size limit is refused from its serialised size,
  before it is read; a `PropertiesChanged` over about 20 KB is ignored
  whole.
- **Exit or crash.** The name vanishes and everything the extension showed is
  removed (a showing card without a result), or replaced by its `idle-chip`.
- **Hot reload.** A new Notchboard runtime re-reads `State` from every
  extension. Nothing is carried in the reload snapshot. An offer already
  present in `State` when Notchboard (re)starts, or when an already running
  extension is newly enabled, is treated as seen and never shown or reported,
  so a reload doesn't replay it.
- **Disable.** Everything disappears. The programs keep running and are never
  signalled; an open panel reports `notchboard.panel` `false` as it closes.

### Limits

| Limit | Value |
| --- | --- |
| State document | 16 KB (16384 bytes of UTF-8); larger values are refused unread |
| State changes rendered | 4 per second per extension, latest wins |
| Chip text | 12 characters; longer is cut to 11 and `…` |
| Chip width | 96 px |
| Chip dots | 1–8 |
| Badge | 0–99 |
| Panel | 12 elements |
| Offers | 1 new id per 10 seconds per extension (others are `suppressed`), 3–30 seconds each, default 8. The gap is measured between the arrival of the documents that introduce the ids, not when they are drawn, with 0.5 s allowed for delivery, so offers published exactly 10 s apart are never refused. |
| Remembered offer ids | 4096 per extension, each for 24 hours; new ids are `suppressed` while full |
| Offer buttons | 2 |
| Slider events | 10 per second |

## Try the demo

[tests/extension-demo.py](../tests/extension-demo.py) publishes job dots, a
panel, and progress cards. The Shell integration suite runs it as a
separate process. The demo's header describes how to run it in an
isolated GNOME Shell session.
