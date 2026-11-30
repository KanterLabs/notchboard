import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {podRing} from './airpodsRing.js';
import {chromeParams} from './shellCompat.js';

const PEEK_MS = 3000;

// Mixed into AirPodsIndicator; `this` is the indicator.
export const airpodsPeek = {
    // A connect card that covers the island for a moment, as on iPhone.
    _buildPeek() {
        this._peek = new St.BoxLayout({style_class: 'notchboard-pods-peek', visible: false, opacity: 0});
        const art = new St.Bin({style_class: 'notchboard-pods-peek-art',
            child: new St.Icon({icon_name: 'audio-headphones-symbolic', icon_size: 34})});
        this._peek.add_child(art);
        const titles = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        this._peekName = new St.Label({style_class: 'notchboard-pods-peek-name'});
        this._peekStatus = new St.Label({style_class: 'notchboard-pods-status'});
        titles.add_child(this._peekName);
        titles.add_child(this._peekStatus);
        this._peek.add_child(titles);
        this._peekCells = {};
        for (const [key, title] of [['left', 'L'], ['right', 'R'], ['case', 'Case']]) {
            const cell = new St.BoxLayout({vertical: true, style_class: 'notchboard-pods-cell'});
            const holder = new St.Widget({layout_manager: new Clutter.BinLayout(), x_align: Clutter.ActorAlign.CENTER});
            const area = podRing(34, 3.5);
            const value = new St.Label({style_class: 'notchboard-pods-value',
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            holder.add_child(area);
            holder.add_child(value);
            cell.add_child(holder);
            const caption = new St.Label({text: title, style_class: 'notchboard-pods-caption',
                x_align: Clutter.ActorAlign.CENTER});
            cell.add_child(caption);
            this._peek.add_child(cell);
            this._peekCells[key] = {cell, area, value, caption, title};
        }
        Main.layoutManager.addTopChrome(this._peek, chromeParams(false));
    },

    showPeek() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || this._desktop._hidden() || Main.sessionMode.isLocked)
            return;
        const peek = this._peek;
        peek.width = -1;
        const [, natural] = peek.get_preferred_width(-1);
        // Fully cover the island, which can be wider than the card.
        const width = Math.max(natural, this._desktop.power.notch.width + 16);
        peek.width = width;
        const [, height] = peek.get_preferred_height(width);
        peek.set_position(monitor.x + 6, monitor.y + monitor.height - height - 6);
        peek.set_pivot_point(0, 1);
        peek.remove_all_transitions();
        // The island is added after this card, so raise the card over it.
        peek.get_parent()?.set_child_above_sibling(peek, null);
        peek.show();
        peek.scale_x = peek.scale_y = 0.6;
        const duration = this._desktop.owner._duration() ? 260 : 0;
        // Only the scale overshoots; an overshooting opacity wraps and flashes.
        peek.ease({scale_x: 1, scale_y: 1, duration, mode: Clutter.AnimationMode.EASE_OUT_BACK});
        peek.ease({opacity: 255, duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        if (this._peekId)
            GLib.source_remove(this._peekId);
        this._peekId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PEEK_MS, () => {
            this._peekId = 0;
            peek.ease({opacity: 0, scale_x: 0.6, scale_y: 0.6, duration: duration * 0.8,
                mode: Clutter.AnimationMode.EASE_IN_CUBIC, onComplete: () => {
                    if (!this._peekId)
                        peek.hide();
                }});
            return GLib.SOURCE_REMOVE;
        });
    },
};
