import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const STEP = 0.05;
const PEEK_MS = 1500;

function isHeadphones(stream) {
    return !!stream && (['headset', 'headphone', 'hands-free'].includes(stream.get_form_factor()) ||
        stream.get_name()?.startsWith('bluez_'));
}
// Audio devices, volume, and the compact level indicator.
export const powerSound = {
    _syncStreams() {
        if (this._destroyed)
            return;
        for (const [entry, stream] of [[this._output, this._control.get_default_sink()],
            [this._input, this._control.get_default_source()]]) {
            if (entry.stream === stream)
                continue;
            entry.stream?.disconnectObject(this);
            entry.stream = stream;
            stream?.connectObject(
                'notify::volume', () => this._render(),
                'notify::is-muted', () => this._render(),
                'notify::port', () => this._render(), this);
        }
        this._render();
        this._syncDevices();
    },

    _fraction(stream) {
        return !stream || stream.is_muted ? 0 : stream.volume / this._control.get_vol_max_norm();
    },

    _volumeIconName(stream) {
        const fraction = this._fraction(stream);
        if (!stream || fraction <= 0)
            return 'audio-volume-muted-symbolic';
        if (isHeadphones(stream))
            return 'audio-headphones-symbolic';
        return fraction < 0.34 ? 'audio-volume-low-symbolic' : fraction < 0.67
            ? 'audio-volume-medium-symbolic' : 'audio-volume-high-symbolic';
    },

    _render() {
        if (this._destroyed)
            return;
        const stream = this._output.stream;
        const fraction = this._fraction(stream);
        const percent = Math.round(fraction * 100);
        const muted = !stream || fraction <= 0;
        this._levelIcon.icon_name = this._volumeIconName(stream);
        this._levelLabel.text = muted ? '0' : `${percent}`;
        this._syncing = true;
        for (const [entry, icon] of [[this._output, this._volumeIconName(stream)],
            [this._input, 'audio-input-microphone-symbolic']]) {
            const value = this._fraction(entry.stream);
            entry.row.visible = !!entry.stream;
            entry.slider.value = Math.min(1, value);
            entry.value.text = `${Math.round(value * 100)}%`;
            entry.icon.icon_name = icon;
            if (value < 0.12)
                entry.icon.add_style_class_name('low');
            else
                entry.icon.remove_style_class_name('low');
        }
        this._syncing = false;
        this._soundLabel.visible = this._output.row.visible || this._input.row.visible;
        this._paintLevel();
        if (this.expanded)
            this._syncGlance();
    },

    _paintLevel() {
        const fraction = Math.min(1, this._fraction(this._output.stream));
        this._levelFill.width = Math.round(this._levelTrack.width * fraction);
    },

    _syncDevices() {
        if (this._destroyed || !this._devices)
            return;
        this._devices.destroy_all_children();
        const current = this._control.get_default_sink();
        const sinks = this._control.get_sinks();
        this._devices.visible = sinks.length > 1;
        for (const sink of sinks) {
            const row = new St.Button({style_class: 'notchboard-power-device', can_focus: true, x_expand: true,
                accessible_name: sink.get_description()});
            if (sink === current)
                row.add_style_pseudo_class('checked');
            const box = new St.BoxLayout({x_expand: true});
            box.add_child(new St.Bin({style_class: 'notchboard-power-device-art', y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({icon_name: isHeadphones(sink) ? 'audio-headphones-symbolic' : 'audio-speakers-symbolic',
                    icon_size: 14})}));
            box.add_child(new St.Label({text: sink.get_description() ?? sink.get_name(), x_expand: true,
                style_class: 'notchboard-power-device-name', y_align: Clutter.ActorAlign.CENTER}));
            const pods = this._desktop.airpods;
            if (sink.get_name()?.startsWith('bluez_') && pods?.connected) {
                const level = pods.summary().level;
                if (level >= 0)
                    box.add_child(new St.Label({text: `${level}%`, style_class: 'notchboard-power-device-note',
                        y_align: Clutter.ActorAlign.CENTER}));
            }
            if (sink === current)
                box.add_child(new St.Icon({icon_name: 'object-select-symbolic', style_class: 'notchboard-power-device-check',
                    y_align: Clutter.ActorAlign.CENTER}));
            row.set_child(box);
            row.connect('clicked', () => this._control.set_default_sink(sink));
            this._devices.add_child(row);
        }
    },

    _setVolume(stream, fraction) {
        const volume = Math.round(Math.max(0, Math.min(1, fraction)) * this._control.get_vol_max_norm());
        if (volume < 1) {
            stream.volume = 0;
            if (!stream.is_muted)
                stream.change_is_muted(true);
        } else {
            stream.volume = volume;
            if (stream.is_muted)
                stream.change_is_muted(false);
        }
        stream.push_volume();
    },

    _toggleMute() {
        const stream = this._output.stream;
        if (!stream)
            return;
        if (stream.is_muted && stream.volume === 0) {
            stream.volume = 0.25 * this._control.get_vol_max_norm();
            stream.push_volume();
        }
        stream.change_is_muted(!stream.is_muted);
    },

    _scroll(event) {
        const stream = this._output.stream;
        if (!stream)
            return Clutter.EVENT_PROPAGATE;
        let delta = 0;
        const direction = event.get_scroll_direction();
        if (direction === Clutter.ScrollDirection.UP)
            delta = STEP;
        else if (direction === Clutter.ScrollDirection.DOWN)
            delta = -STEP;
        else if (direction === Clutter.ScrollDirection.SMOOTH)
            delta = -event.get_scroll_delta()[1] * STEP;
        if (!delta)
            return Clutter.EVENT_PROPAGATE;
        this._setVolume(stream, Math.min(1, this._fraction(stream)) + delta);
        this.peekVolume();
        return Clutter.EVENT_STOP;
    },

    // Volume keys stretch the compact pill into a level bar, then it settles.
    peekVolume() {
        if (this._destroyed || !this.revealed || !this.notch.visible || this.menu.isOpen || Main.sessionMode.isLocked)
            return false;
        this._render();
        // The glance already shows the level.
        if (this.expanded)
            return true;
        // The level takes over from a charge on screen.
        if (this._chargeId)
            GLib.source_remove(this._chargeId);
        this._chargeId = 0;
        if (!this._level.visible)
            this._morph('level');
        if (this._levelId)
            GLib.source_remove(this._levelId);
        this._levelId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PEEK_MS, () => {
            this._levelId = 0;
            this._morph('compact');
            // Tucks away an island that a charge brought out of hiding.
            this.queueConceal();
            return GLib.SOURCE_REMOVE;
        });
        return true;
    },
};
