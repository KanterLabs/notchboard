import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const CHARGE_MS = 2800;
const GLOW_MS = 1400;
// Bundled: Adwaita has no plain bolt.
const BOLT = Gio.FileIcon.new(Gio.File.new_for_uri(import.meta.url.split('?')[0]).get_parent()
    .get_child('icons').get_child('notchboard-bolt-symbolic.svg'));

// The charge animation: the island grows into a bolt and level when power connects.
// Mixed into PowerIsland; `this` is the island.
export const powerCharge = {
    // Each battery reading: plugging in plays the charge, unplugging cuts it
    // short, and a charge on screen follows the reading.
    batteryChanged(change) {
        if (this._destroyed)
            return;
        if (change === 'plugged') {
            this.playCharge();
        } else if (change === 'unplugged') {
            this._endCharge();
            this.queueConceal();
        } else if (this._charge.visible) {
            this._syncCharge();
        }
    },

    // Plugging in: the island glows green and the pill stretches into the
    // charging row for a moment. A hidden island comes out to show it and
    // tucks away again after, like any other peek.
    playCharge() {
        if (this._destroyed || !this._desktop.battery.reading || Main.sessionMode.isLocked || !this.notch.get_stage())
            return;
        this._glow();
        // An open menu, a confirmation or the glance already shows the charge.
        if (this.menu.isOpen || this.confirming || this.expanded)
            return;
        if (!this.revealed) {
            this._peek = true;
            this.syncReveal();
        }
        if (this._levelId)
            GLib.source_remove(this._levelId);
        this._levelId = 0;
        const fill = this._chargeFill, bolt = this._chargeBolt;
        fill.remove_all_transitions();
        bolt.remove_all_transitions();
        this._syncCharge();
        const animate = !!this._desktop.owner._duration();
        // The battery fills from empty and the bolt pops in; only geometry
        // overshoots.
        fill.scale_x = animate ? 0 : this._chargeTarget;
        bolt.scale_x = bolt.scale_y = animate ? 0.3 : 1;
        if (!this._charge.visible)
            this._morph('charge');
        if (animate) {
            fill.ease({scale_x: this._chargeTarget, delay: 120, duration: 800,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            bolt.ease({scale_x: 1, scale_y: 1, duration: 420, mode: Clutter.AnimationMode.EASE_OUT_BACK});
        }
        if (this._chargeId)
            GLib.source_remove(this._chargeId);
        this._chargeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CHARGE_MS, () => {
            this._chargeId = 0;
            this._morph('compact');
            this.queueConceal();
            return GLib.SOURCE_REMOVE;
        });
    },

    // Plugging in stretches the pill into a charging row, as on iPhone: a
    // bolt and what the supply is doing, then the charge and a battery that
    // fills up to it.
    _buildCharge() {
        this._charge = new St.BoxLayout({style_class: 'notchboard-power-box notchboard-power-charge', visible: false});
        this._chargeBolt = new St.Icon({gicon: BOLT, style_class: 'notchboard-power-icon notchboard-charge-bolt',
            y_align: Clutter.ActorAlign.CENTER});
        this._chargeBolt.set_pivot_point(0.5, 0.5);
        this._chargeState = new St.Label({style_class: 'notchboard-power-label notchboard-charge-state',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._chargePercent = new St.Label({style_class: 'notchboard-power-label notchboard-charge-percent',
            y_align: Clutter.ActorAlign.CENTER});
        const cell = new St.BoxLayout({style_class: 'notchboard-charge-cell', y_align: Clutter.ActorAlign.CENTER});
        const body = new St.Widget({style_class: 'notchboard-charge-body', layout_manager: new Clutter.BinLayout()});
        const fill = this._chargeFill = new St.Widget({style_class: 'notchboard-charge-fill', x_expand: true, y_expand: true});
        fill.set_pivot_point(0, 0.5);
        // The percentage counts up with the fill.
        fill.connect('notify::scale-x', () => {
            this._chargePercent.text = `${Math.round(fill.scale_x * 100)}%`;
        });
        body.add_child(fill);
        cell.add_child(body);
        cell.add_child(new St.Widget({style_class: 'notchboard-charge-nub', y_align: Clutter.ActorAlign.CENTER}));
        for (const actor of [this._chargeBolt, this._chargeState, this._chargePercent, cell])
            this._charge.add_child(actor);
        this._chargeTarget = 1;
    },

    _syncCharge() {
        const battery = this._desktop.battery;
        if (!battery.reading)
            return;
        // A blip of an unknown state keeps the row's word.
        const status = battery.status();
        if (status !== 'Battery' || !this._chargeState.text)
            this._chargeState.text = status === 'Battery' ? 'Charging' : status;
        this._chargeTarget = Math.max(0, Math.min(1, Math.round(battery.reading.percentage) / 100));
        if (!this._chargeFill.get_transition('scale-x'))
            this._chargeFill.scale_x = this._chargeTarget;
    },

    // Settle a charge on screen back into the pill.
    _endCharge() {
        if (this._chargeId)
            GLib.source_remove(this._chargeId);
        this._chargeId = 0;
        if (this._charge.visible)
            this._morph('compact');
    },

    // A green glow around the island while the charge comes in.
    _glow() {
        if (this._glowId)
            GLib.source_remove(this._glowId);
        this.notch.add_style_class_name('charged');
        this._glowId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, GLOW_MS, () => {
            this._glowId = 0;
            this.notch.remove_style_class_name('charged');
            return GLib.SOURCE_REMOVE;
        });
    },
};
