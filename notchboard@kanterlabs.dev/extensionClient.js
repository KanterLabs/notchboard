import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {IFACE, LIMITS, parseState} from './extensionState.js';
import {SeenOffers, planOffer} from './extensionOfferState.js';
import {ExtensionChip, ExtensionPanel} from './extensionWidgets.js';

// Out-of-process extensions. Each is a D-Bus service publishing one JSON
// state document; Notchboard is the client, draws the document with its own
// widgets and alone decides what is on screen. See docs/EXTENSIONS.md.
const PROPERTIES = 'org.freedesktop.DBus.Properties';
const CHANGED_SIGNATURE = '(sa{sv}as)';
// A PropertiesChanged larger than this is ignored without being read; the
// interface has one property, so a valid one is barely over the state limit.
const SIGNAL_BYTES = LIMITS.stateBytes + 4096;
// A serialised D-Bus string is its UTF-8 bytes and a NUL.
const STATE_VARIANT_BYTES = LIMITS.stateBytes + 1;
const TOO_LARGE = `state dropped: State is larger than ${LIMITS.stateBytes} bytes`;

// Runs a callback that handles another process's data. Nothing it throws
// reaches a signal handler or main loop source.
export function guard(what, callback) {
    try {
        callback();
    } catch (error) {
        console.error(`[Notchboard] extensions: ${what}: ${error?.stack ?? error}`);
    }
}

// Offer ids are remembered as digests, so a long id costs no more than a short one.
const digest = id => GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, id, -1);

function call(destination, path, iface, method, args, replyType, flags, cancellable, done) {
    Gio.DBus.session.call(destination, path, iface, method, args, replyType ?? null, flags,
        5000, cancellable ?? null, (connection, result) => {
            try {
                const reply = connection.call_finish(result);
                done?.(reply, null);
            } catch (error) {
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    done?.(null, error);
            }
        });
}

// Asks the session bus to start an activatable service; a name nobody can
// activate is simply not started.
function startService(busName) {
    call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'StartServiceByName',
        new GLib.Variant('(su)', [busName, 0]), null, Gio.DBusCallFlags.NONE, null, null);
}

export class ExtensionClient {
    constructor(host, manifest, text) {
        this.host = host;
        this.manifest = manifest;
        this.manifestText = text;
        this.id = manifest.id;
        this.order = 0;
        this.owner = null;
        this.state = null;
        this.error = null;
        this.calls = 0;
        this.gets = 0;
        this._seen = new SeenOffers({key: digest});
        this._lastShownAt = -Infinity;
        this._tickAt = -Infinity;
        this._resolved = false;
        // At most one Get in flight and one refresh waiting; `_generation`
        // counts values received from signals, so an older reply is ignored.
        this._generation = 0;
        this._fetching = false;
        this._wantFetch = false;
        this._pending = null;
        this._receivedAt = 0;
        this._watch = Gio.bus_watch_name_on_connection(Gio.DBus.session, manifest.busName,
            Gio.BusNameWatcherFlags.NONE,
            (_connection, _name, owner) => guard(`${this.id}: appeared`, () => this._appeared(owner)),
            () => guard(`${this.id}: vanished`, () => this._vanished()));
        startService(manifest.busName);
    }

    get surfaces() {
        return this.manifest.surfaces;
    }

    _appeared(owner) {
        // Only the first answer can be a name that was already there when
        // Notchboard (re)started.
        this._initial = !this._resolved;
        this._resolved = true;
        this._unsubscribe();
        this.owner = owner;
        this._signal = Gio.DBus.session.signal_subscribe(owner, PROPERTIES, 'PropertiesChanged',
            this.manifest.objectPath, IFACE, Gio.DBusSignalFlags.NONE,
            (_connection, _sender, _path, _iface, _signal, parameters) =>
                guard(`${this.id}: PropertiesChanged`, () => this._changed(parameters)));
        this._wantFetch = true;
        this._schedule();
    }

    // Read without trusting the sender: the signature, the sizes and the
    // property's type are checked before anything is unpacked.
    _changed(parameters) {
        if (this._destroyed || !parameters || parameters.get_type_string() !== CHANGED_SIGNATURE)
            return;
        if (parameters.get_size() > SIGNAL_BYTES) {
            this._fail(TOO_LARGE);
            return;
        }
        const value = parameters.get_child_value(1).lookup_value('State', null);
        if (value) {
            this._take(value);
            return;
        }
        const invalidated = parameters.get_child_value(2);
        const count = Math.min(invalidated.n_children(), 8);
        for (let i = 0; i < count; i++) {
            if (invalidated.get_child_value(i).get_string()[0] === 'State') {
                this._wantFetch = true;
                this._schedule();
                return;
            }
        }
    }

    // A State value from a signal or a Get reply. Only the latest is kept.
    _take(variant, generation = null) {
        if (generation !== null && generation !== this._generation)
            return false;
        if (variant.get_type_string() !== 's') {
            this._fail(`State must be a string, not ${variant.get_type_string()}`);
            return false;
        }
        if (variant.get_size() > STATE_VARIANT_BYTES) {
            this._fail(TOO_LARGE);
            return false;
        }
        if (generation === null) {
            // A newer value: any Get in flight is out of date, and so is a
            // refresh still waiting.
            this._generation++;
            this._wantFetch = false;
        }
        this._pending = variant.get_string()[0];
        this._receivedAt = GLib.get_monotonic_time() / 1000;
        this._schedule();
        return true;
    }

    // Search lists a client's actions, so a change to them refreshes it.
    _setState(state) {
        const before = JSON.stringify(this.state?.actions ?? []);
        this.state = state;
        if (JSON.stringify(state?.actions ?? []) !== before)
            this.host.actionsChanged();
    }

    _vanished() {
        this._resolved = true;
        this._unsubscribe();
        this.owner = null;
        this._setState(null);
        this._pending = null;
        this._wantFetch = false;
        this._cancelTick();
        this._render();
    }

    _unsubscribe() {
        this._cancellable?.cancel();
        this._cancellable = null;
        this._fetching = false;
        this._generation++;
        if (this._signal)
            Gio.DBus.session.signal_unsubscribe(this._signal);
        this._signal = 0;
    }

    // One scheduler for renders and Gets: one tick per LIMITS.renderMs at
    // most, each rendering the latest value or starting one Get.
    _schedule() {
        if (this._destroyed || this._tickId || (this._pending === null && !(this._wantFetch && !this._fetching)))
            return;
        const wait = Math.max(0, this._tickAt + LIMITS.renderMs - GLib.get_monotonic_time() / 1000);
        if (!wait) {
            this._tick();
            return;
        }
        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(wait), () => {
            this._tickId = 0;
            guard(`${this.id}: render`, () => this._tick());
            return GLib.SOURCE_REMOVE;
        });
    }

    _tick() {
        if (this._destroyed)
            return;
        this._tickAt = GLib.get_monotonic_time() / 1000;
        if (this._pending !== null)
            this._flush();
        else if (this._wantFetch && !this._fetching)
            this._fetch();
        // A refresh asked for meanwhile gets the next tick.
        this._schedule();
    }

    _fetch() {
        if (!this.owner)
            return;
        this._wantFetch = false;
        this._fetching = true;
        this.gets++;
        const generation = this._generation;
        const cancellable = this._cancellable ??= new Gio.Cancellable();
        call(this.owner, this.manifest.objectPath, PROPERTIES, 'Get', new GLib.Variant('(ss)', [IFACE, 'State']),
            new GLib.VariantType('(v)'), Gio.DBusCallFlags.NO_AUTO_START, cancellable, (reply, error) => guard(
                `${this.id}: Get`, () => {
                    if (this._destroyed || cancellable !== this._cancellable)
                        return;
                    this._fetching = false;
                    if (error)
                        this._fail(`reading State: ${error.message}`);
                    else if (generation === this._generation)
                        this._take(reply.get_child_value(0).get_variant(), generation);
                    // A refresh asked for meanwhile waits for its own tick.
                    this._schedule();
                }));
    }

    _cancelTick() {
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
    }

    // Logged once per distinct problem, so a flood of bad states is quiet.
    _fail(message) {
        if (message !== this.error)
            console.warn(`[Notchboard] extension ${this.id}: ${message}`);
        this.error = message;
    }

    _flush() {
        if (this._destroyed || this._pending === null)
            return;
        const text = this._pending;
        const receivedAt = this._receivedAt;
        this._pending = null;
        const result = parseState(text, this.surfaces);
        if (!result.ok) {
            // The last good document stays on screen.
            this._fail(`state dropped: ${result.error}`);
            return;
        }
        this.error = null;
        this._setState(result.state);
        const initial = this._initial;
        this._initial = false;
        this._render(initial, receivedAt);
    }

    // Draws the current state, or the idle chip (or nothing) while stopped.
    _render(initial = false, receivedAt = GLib.get_monotonic_time() / 1000) {
        if (this._destroyed)
            return;
        const state = this.state;
        const idle = !this.owner && this.manifest.idleChip;
        const chip = state?.chip ?? (idle ? this.manifest.idleChip : null);
        if (chip && this.chip && this.chip.where !== chip.where)
            this._removeChip();
        if (chip) {
            if (!this.chip) {
                this.chip = new ExtensionChip(() => this._chipClicked());
                this.chip.where = chip.where;
                this.chip.button._extOrder = this.order;
                this.host.slot(chip.where).add_child(this.chip.button);
                this.host.placeChips(chip.where);
            }
            const panel = this.owner ? state?.panel : null;
            this.chip.update(chip, {animate: this.host.animate(), clickable: !!panel || !!idle});
            if (panel) {
                this.panel ??= new ExtensionPanel(this.chip.button, chip.where, {
                    activate: (id, value, uri) => this.activate(id, value, uri),
                    openChanged: open => this.host.panelChanged(this, open),
                });
                this.panel.update(panel);
            } else {
                this._removePanel();
            }
        } else {
            this._removeChip();
        }
        this._renderOffer(state?.offer ?? null, initial, receivedAt);
        this.host.chipsChanged();
    }

    // `now` is when the document arrived, so the render throttle never
    // counts against the gap between offers.
    _renderOffer(offer, initial, now) {
        const card = this.host.card;
        const current = card.active && card.owner === this ? card.offer : null;
        const plan = planOffer({offer, current, seen: this._seen, lastShownAt: this._lastShownAt, now,
            canShow: !!offer && this.host.canOffer(this), initial});
        if (plan.action === 'update') {
            card.update(offer);
            return;
        }
        if (plan.action === 'withdraw' || plan.withdraw)
            card.close(null);
        if (!['show', 'suppress', 'skip'].includes(plan.action))
            return;
        if (plan.overflow) {
            // Not remembered, so reported once per id in a row rather than per render.
            if (this._refused !== offer.id)
                this.event('notchboard.offer', {id: offer.id, result: 'suppressed'});
            this._refused = offer.id;
            return;
        }
        this._seen.add(offer.id, now);
        if (plan.action === 'suppress') {
            this.event('notchboard.offer', {id: offer.id, result: 'suppressed'});
        } else if (plan.action === 'show') {
            this._lastShownAt = now;
            this.host.showOffer(this, offer);
        }
    }

    _chipClicked() {
        if (Main.sessionMode.isLocked)
            return;
        if (this.panel) {
            if (!this.panel.isOpen)
                this.host.closePanels(this);
            this.panel.toggle();
        } else if (!this.owner) {
            startService(this.manifest.busName);
        }
    }

    _removePanel() {
        const panel = this.panel;
        this.panel = null;
        panel?.destroy();
    }

    _removeChip() {
        this._removePanel();
        this.chip?.destroy();
        this.chip = null;
    }

    // A click, toggle, slider or action from one of this extension's elements.
    // Addresses are opened by Notchboard; nothing reaches an extension while
    // the screen is locked.
    activate(id, value = null, uri) {
        if (this._destroyed || Main.sessionMode.isLocked)
            return;
        if (uri)
            this.host.openUri(uri);
        if (id)
            this.event(id, value);
    }

    // Fire-and-forget; the extension answers by publishing a new state.
    event(id, value) {
        if (!this.owner)
            return;
        this.calls++;
        call(this.owner, this.manifest.objectPath, IFACE, 'Activate',
            new GLib.Variant('(ss)', [id, JSON.stringify(value ?? null)]), null,
            Gio.DBusCallFlags.NO_AUTO_START, null, (_reply, error) => {
                if (error && !this._destroyed)
                    console.warn(`[Notchboard] extension ${this.id}: Activate ${id}: ${error.message}`);
            });
    }

    destroy() {
        if (this._destroyed)
            return;
        if (this.host.card.owner === this)
            this.host.card.close(null, true);
        this._removeChip();
        this._destroyed = true;
        this._unsubscribe();
        this._cancelTick();
        this._pending = null;
        Gio.bus_unwatch_name(this._watch);
        this._watch = 0;
        this.owner = null;
    }
}
