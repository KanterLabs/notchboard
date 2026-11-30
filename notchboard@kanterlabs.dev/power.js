import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Mpris from 'resource:///org/gnome/shell/ui/mpris.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import {EAR, EDGE, HIDE_MARGIN, IslandEars} from './desktop.js';
import {powerSession} from './powerSession.js';
import {powerSound} from './powerSound.js';
import {powerMenu} from './powerMenu.js';
import {powerCharge} from './powerCharge.js';
import {powerGlance} from './powerGlance.js';
import {chromeParams} from './shellCompat.js';

// One MPRIS watcher per Shell session: its D-Bus proxies outlive a runtime, so
// hot reloads reuse it rather than leaving a stale watcher behind each time.
const MEDIA = Symbol.for('notchboard-mpris');
// The second island: power and sound in the bottom-left corner. It follows the
// top island's visibility, including the hide setting and edge peek.
export class PowerIsland {
    constructor(desktop) {
        this._desktop = desktop;
        this.revealed = true;
        this._peek = false;
        this.confirming = null;
        this._actions = SystemActions.getDefault();
        this._control = Volume.getMixerControl();
        this._build();
        this._buildMenu();
        this._actions.connectObject(
            'notify::can-lock-screen', () => this._syncActions(),
            'notify::can-suspend', () => this._syncActions(),
            'notify::can-restart', () => this._syncActions(),
            'notify::can-power-off', () => this._syncActions(),
            'notify::can-logout', () => this._syncActions(), this);
        this._control.connectObject(
            'state-changed', () => this._syncStreams(),
            'default-sink-changed', () => this._syncStreams(),
            'default-source-changed', () => this._syncStreams(),
            'stream-added', () => this._syncDevices(),
            'stream-removed', () => this._syncDevices(), this);
        this._media = globalThis[MEDIA] ??= new Mpris.MprisSource();
        this._media.connectObject(
            'player-added', (_source, player) => this._watchPlayer(player),
            'player-removed', () => this._syncMedia(), this);
        for (const player of this._media.players)
            this._watchPlayer(player);
        this._patchShell();
        this._syncActions();
        this._syncStreams();
    }

    _build() {
        this.notch = new St.BoxLayout({style_class: 'notchboard-notch notchboard-power', vertical: true,
            reactive: true, track_hover: true});
        this.button = new St.Button({style_class: 'notchboard-power-button', can_focus: true,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO, accessible_name: 'Power and sound'});
        this._compact = new St.BoxLayout({style_class: 'notchboard-power-box'});
        this._compact.add_child(new St.Icon({icon_name: 'system-shutdown-symbolic',
            style_class: 'notchboard-power-icon', y_align: Clutter.ActorAlign.CENTER}));
        // Volume lives in the expanded island; the pill only names what's playing.
        this._nowPlaying = new St.BoxLayout({style_class: 'notchboard-power-box', visible: false});
        this._nowPlaying.add_child(new St.Widget({style_class: 'notchboard-power-sep', y_align: Clutter.ActorAlign.CENTER}));
        this._nowPlaying.add_child(new St.Icon({icon_name: 'audio-x-generic-symbolic',
            style_class: 'notchboard-power-icon notchboard-media-note', y_align: Clutter.ActorAlign.CENTER}));
        this._nowPlayingLabel = new St.Label({style_class: 'notchboard-power-label notchboard-media-label',
            y_align: Clutter.ActorAlign.CENTER});
        this._nowPlayingLabel.clutter_text.ellipsize = 3;
        this._nowPlaying.add_child(this._nowPlayingLabel);
        this._compact.add_child(this._nowPlaying);
        // Volume-key peek: the pill stretches into a level bar for a moment.
        this._level = new St.BoxLayout({style_class: 'notchboard-power-box notchboard-power-level', visible: false});
        this._levelIcon = new St.Icon({style_class: 'notchboard-power-icon', y_align: Clutter.ActorAlign.CENTER});
        this._level.add_child(this._levelIcon);
        this._levelTrack = new St.Widget({style_class: 'notchboard-power-level-track', y_align: Clutter.ActorAlign.CENTER});
        this._levelFill = new St.Widget({style_class: 'notchboard-power-level-fill'});
        this._levelTrack.add_child(this._levelFill);
        this._level.add_child(this._levelTrack);
        this._levelLabel = new St.Label({style_class: 'notchboard-power-label', y_align: Clutter.ActorAlign.CENTER});
        this._level.add_child(this._levelLabel);
        this._buildCharge();
        const content = new St.BoxLayout();
        content.add_child(this._compact);
        content.add_child(this._level);
        content.add_child(this._charge);
        this.button.set_child(content);
        this.button.connect('clicked', (_button, clicked) => {
            if (clicked === Clutter.BUTTON_MIDDLE)
                this._toggleMute();
            else
                this.toggle();
        });
        this.button.connect('scroll-event', (_actor, event) => this._scroll(event));
        this._buildGlance();
        this.notch.add_child(this._glance);
        const status = this._status = new St.BoxLayout();
        status.add_child(this.button);
        status.add_child(this._desktop.airpods.button);
        // Extension chips follow the built-in items.
        this.extSlot = new St.BoxLayout({style_class: 'notchboard-ext-slot', y_align: Clutter.ActorAlign.CENTER,
            visible: false});
        status.add_child(this.extSlot);
        this.notch.add_child(status);
        this._levelTrack.connect('notify::width', () => this._paintLevel());
        this.notch.connectObject(
            'notify::width', () => this.position(),
            'notify::height', () => this.position(),
            'notify::hover', () => this.queueConceal(), this);
        Main.layoutManager.addTopChrome(this.notch, chromeParams(true));
        // Fills the bottom-left corner, with ears up the left edge and along the bottom.
        this._ears = new IslandEars(this.notch, [
            {fill: [0, 1], place: (x, y) => [x, y - EAR]},
            {fill: [0, 1], place: (x, y, w, h) => [x + w, y + h - EAR]},
        ]);
        this._edge = new St.Widget({reactive: true, track_hover: true, visible: false, height: EDGE});
        this._edge.connect('notify::hover', () => {
            if (this._edge.hover && this._desktop._hidden()) {
                this._peek = true;
                this.syncReveal();
            } else {
                this.queueConceal();
            }
        });
        Main.layoutManager.addTopChrome(this._edge, chromeParams(true));
    }

    // Ease the pill to one of its faces: the compact icons, the volume level
    // or the charging row.
    _morph(face) {
        const notch = this.notch;
        const from = notch.width;
        notch.remove_transition('width');
        this._compact.visible = face === 'compact';
        this._level.visible = face === 'level';
        this._charge.visible = face === 'charge';
        notch.width = -1;
        const [, to] = notch.get_preferred_width(-1);
        notch.width = from;
        notch.ease({width: to, duration: this._desktop.owner._duration() ? 220 : 0,
            mode: face === 'compact' ? Clutter.AnimationMode.EASE_OUT_CUBIC : Clutter.AnimationMode.EASE_OUT_BACK,
            onComplete: () => { notch.width = -1; }});
        this._paintLevel();
    }

    resetPeek() {
        this._peek = false;
    }

    queueConceal() {
        if (this._destroyed)
            return;
        if (this._concealId)
            GLib.source_remove(this._concealId);
        this._concealId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            this._concealId = 0;
            if (this._peek && !this._chargeId && !this._edge.hover && !this.notch.hover && !this.menu.isOpen &&
                !this._desktop.airpods.menu.isOpen && !this._desktop.extensions?.panelOpen('corner') &&
                !this.confirming && !this._desktop.summoned()) {
                this._peek = false;
                this.syncReveal();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    peek() {
        this._peek = true;
    }

    // The same rules as the top island, sliding down out of view instead of up.
    // A pending end-session confirmation keeps it in view.
    syncReveal(instant = false) {
        if (this._destroyed)
            return;
        const locked = Main.sessionMode.isLocked;
        const hidden = this._desktop._hidden();
        this._edge.visible = !locked && hidden;
        const show = !locked && (!hidden || this._peek || !!this.confirming);
        if (show === this.revealed)
            return;
        this.revealed = show;
        const notch = this.notch;
        const offset = notch.height + HIDE_MARGIN;
        const duration = instant || locked || !this._desktop.owner._duration() ? 0 : 240;
        notch.remove_transition('translation-y');
        if (show) {
            if (!notch.visible)
                notch.translation_y = offset;
            notch.show();
            this._desktop.owner._syncOverlayCompositing();
            notch.ease({translation_y: 0, duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        } else {
            this.setExpanded(false);
            this._endCharge();
            this.menu.close();
            this._desktop.airpods.menu.close();
            this._desktop.extensions?.closePanels(null, 'corner');
            notch.ease({translation_y: offset, duration, mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                onComplete: () => {
                    if (this.revealed || this._destroyed)
                        return;
                    notch.hide();
                    notch.translation_y = 0;
                    this._desktop.owner._syncOverlayCompositing();
                }});
        }
    }

    position() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || this._destroyed || !this.notch.get_stage())
            return;
        const [, height] = this.notch.get_preferred_height(-1);
        this.notch.set_position(monitor.x, monitor.y + monitor.height - height);
        // Each frame of a resize, not a frame behind the island's allocation.
        this._ears?.sync();
        this._edge.width = Math.max(this.notch.width, 120) + 40;
        this._edge.set_position(monitor.x, monitor.y + monitor.height - EDGE);
    }

    destroy() {
        if (this.confirming)
            this._answer(null);
        this._destroyed = true;
        this._unpatchShell();
        this._stopCountdown();
        for (const id of [this._concealId, this._levelId, this._chargeId, this._glowId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._concealId = this._levelId = this._chargeId = this._glowId = 0;
        this._actions.disconnectObject(this);
        this._control.disconnectObject(this);
        this._media.disconnectObject(this);
        for (const player of this._media._players?.values() ?? [])
            player.disconnectObject(this);
        this._player = null;
        this._output.stream?.disconnectObject(this);
        this._input.stream?.disconnectObject(this);
        this.menu.destroy();
        this._edge.destroy();
        this._ears.destroy();
        this.notch.destroy();
    }
}

// Keep these actor operations on the island while grouping their implementations.
Object.assign(PowerIsland.prototype, powerSession, powerSound, powerMenu, powerCharge, powerGlance);
