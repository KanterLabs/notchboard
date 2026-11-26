import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {COLUMNS} from './grid.js';
import {chromeParams} from './shellCompat.js';

// The grid map: shown while Super is held or pinned from the notch.
// Mixed into the Notchboard runtime class; `this` is the extension.
export const gridMap = {
    _watchSuperRelease() {
        // Modifier releases can also go straight to Wayland clients. Watch
        // compositor modifier state only while Super is down; no idle polling.
        this._later(16, () => {
            if (!(global.get_pointer()[2] & Clutter.ModifierType.MOD4_MASK))
                this._superHeld = false;
            if (this._superHeld)
                this._watchSuperRelease();
        });
    },

    _restoreSuperChord() {
        if (!this._superHeld)
            return;
        // A chord is not a standalone toggle. Retain the pin state from
        // before Super was pressed; navigation will show its normal preview.
        const wasPinned = this._superWasPinned;
        if (!wasPinned && this._mapPinned)
            this._hideMap(true);
        this._mapPinned = wasPinned;
        if (wasPinned && !this._map)
            this._showMap();
    },

    // Super shows the map only while held; releasing it hides the map again,
    // including one pinned by the notch button (a chord keeps that pin).
    _peekGrid() {
        this._mapPinned = false;
        this._showMap();
    },

    toggleGrid() {
        if (this._map && this._mapPinned) {
            this._hideMap();
        } else {
            this._mapPinned = true;
            this._showMap();
        }
    },

    _hideMap(immediate = false) {
        this._mapPinned = false;
        this._cancel(this._mapTimer);
        this._mapTimer = 0;
        this._mapBackdrop?.destroy();
        this._mapBackdrop = null;
        if (!this._map)
            return;
        const actor = this._map;
        this._map = null;
        this._selection = null;
        // Track fading actors so disable also removes them.
        this._fading ??= new Set();
        const destroy = () => { this._fading.delete(actor); actor.destroy(); };
        if (immediate) {
            destroy();
        } else {
            this._fading.add(actor);
            // Contents fade first, then the empty black shape folds back up
            // into the notch it came from.
            const duration = this._duration() ? 190 : 0;
            for (const child of actor.get_children()) {
                child.remove_all_transitions();
                child.ease({opacity: 0, duration: duration / 2, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            }
            actor.remove_all_transitions();
            actor.ease({scale_x: this._notchScale(actor.width), scale_y: 0.1, translation_y: -10,
                duration, mode: Clutter.AnimationMode.EASE_IN_CUBIC, onComplete: destroy});
            actor.ease({opacity: 0, duration, mode: Clutter.AnimationMode.EASE_IN_QUAD});
        }
    },

    // Horizontal scale at which a map of this width matches the notch.
    _notchScale(width) {
        const notch = this._desktop?.revealed && this._desktop.notch;
        return notch?.visible ? Math.min(1, notch.width / width) : 0.3;
    },

    _showMap() {
        if (this._stopping || Main.sessionMode.isLocked || Main.overview.visible || !Main.layoutManager.primaryMonitor)
            return;
        const wm = global.workspace_manager;
        const active = wm.get_active_workspace_index();
        const monitor = Main.layoutManager.primaryMonitor;
        const totalRows = Math.ceil(wm.n_workspaces / COLUMNS);
        const rows = Math.min(3, totalRows);
        const firstRow = Math.min(Math.max(0, Math.floor(active / COLUMNS) - 1), totalRows - rows);
        const signature = `${firstRow}:${rows}:${wm.n_workspaces}:${[...this._windows.keys()].map(w => `${w.get_stable_sequence()}@${w.get_workspace()?.index()}`).join(',')}`;
        // A rebuild while navigating swaps contents in place, without regrowing.
        const rebuild = !!this._map && this._mapSignature !== signature;
        if (rebuild) {
            const pinned = this._mapPinned;
            this._hideMap(true);
            this._mapPinned = pinned;
        }
        const tileW = Math.floor(Math.min(164, (monitor.width - 100) / COLUMNS));
        const tileH = Math.round(tileW * 0.66);
        const gap = 10;
        const inset = 18;
        if (!this._map) {
            this._mapSignature = signature;
            // Client clicks bypass stage capture on Wayland. Cover the desktop
            // while the map is open, below the islands and other Shell controls.
            this._mapBackdrop = new St.Widget({reactive: true,
                width: global.stage.width, height: global.stage.height});
            Main.layoutManager.addTopChrome(this._mapBackdrop,
                chromeParams(true));
            Main.uiGroup.set_child_above_sibling(this._mapBackdrop, global.top_window_group);
            const width = inset * 2 + tileW * COLUMNS + gap * (COLUMNS - 1);
            const height = inset * 2 + 32 + rows * tileH + gap * (rows - 1) + 28;
            // Hung beneath the notch and grown out of it, so the map reads as
            // the large form of the notch's grid dots.
            const grow = !rebuild && this._duration();
            this._map = new St.Widget({style_class: 'notchboard-map', reactive: true,
                width, height, pivot_point: new Graphene.Point({x: 0.5, y: 0})});
            const map = this._map;
            this._syncOverlayCompositing();
            // Keep navigation above fullscreen windows and application popups.
            // Session-mode changes still explicitly hide it when locked.
            Main.layoutManager.addTopChrome(map, chromeParams(true));
            map.set_position(Math.round(monitor.x + (monitor.width - width) / 2),
                this._desktop?.mapAnchor() ?? monitor.y + 16);
            const heading = new St.Label({style_class: 'notchboard-heading',
                text: `NOTCHBOARD   ·   ${wm.n_workspaces} spaces`});
            map.add_child(heading);
            heading.set_position(inset, inset);
            const tiles = [];
            for (let i = firstRow * COLUMNS; i < (firstRow + rows) * COLUMNS; i++) {
                const workspace = wm.get_workspace_by_index(i);
                const window = workspace.list_windows().find(w => this._eligible(w));
                const tile = new St.Button({style_class: 'notchboard-cell',
                    accessible_name: `Row ${Math.floor(i / COLUMNS) + 1}, column ${i % COLUMNS + 1}: ${window?.get_title() ?? 'Empty'}`,
                    width: tileW, height: tileH});
                tile.set_position(inset + (i % COLUMNS) * (tileW + gap),
                    inset + 32 + (Math.floor(i / COLUMNS) - firstRow) * (tileH + gap));
                map.add_child(tile);
                tiles.push([tile, i]);
                const contents = new St.Widget({width: tileW, height: tileH, clip_to_allocation: true});
                tile.set_child(contents);
                if (window) {
                    const actor = window.get_compositor_private();
                    if (actor && actor.width > 0 && actor.height > 0) {
                        const clone = new Clutter.Clone({source: actor});
                        const scale = Math.min((tileW - 10) / actor.width, (tileH - 32) / actor.height);
                        clone.set_scale(scale, scale);
                        clone.set_position((tileW - actor.width * scale) / 2, 5);
                        contents.add_child(clone);
                    }
                    const app = Shell.WindowTracker.get_default().get_window_app(window);
                    if (app) {
                        const icon = app.create_icon_texture(16);
                        contents.add_child(icon);
                        icon.set_position(8, tileH - 25);
                    }
                }
                const label = new St.Label({style_class: window ? 'notchboard-title' : 'notchboard-empty',
                    text: window?.get_title() ?? 'Empty', width: tileW - 38});
                contents.add_child(label);
                label.set_position(window ? 30 : 10, tileH - 25);
                tile.connect('clicked', () => {
                    workspace.activate(global.get_current_time());
                    if (this._mapPinned)
                        this._showMap();
                    else
                        this._hideMap(true);
                });
            }
            this._selection = new St.Widget({style_class: 'notchboard-selection',
                reactive: false, width: tileW, height: tileH});
            map.add_child(this._selection);
            const hint = new St.Label({style_class: 'notchboard-hint',
                text: 'Super + ↑ ↓ ← →   ·   Shift carries the window'});
            map.add_child(hint);
            hint.set_position(inset, height - inset - 15);
            if (grow)
                this._growMap(map, tiles, [heading, hint], active);
            // The map shows the position, so the notch drawer stays shut.
            this._desktop?._syncIsland();
            map.queue_redraw();
        }
        const x = inset + active % COLUMNS * (tileW + gap);
        const y = inset + 32 + (Math.floor(active / COLUMNS) - firstRow) * (tileH + gap);
        if (!this._selection.positioned) {
            this._selection.set_position(x, y);
            this._selection.positioned = true;
        } else {
            this._selection.ease({x, y, duration: this._duration() ? 260 : 0,
                mode: Clutter.AnimationMode.EASE_OUT_BACK});
        }
        this._cancel(this._mapTimer);
        this._mapShownAt = GLib.get_monotonic_time();
        this._checkMapHeld();
    },

    // The notch stretches into the map like a Dynamic Island, then the cells
    // pop in, rippling out from the active one. Only geometry overshoots:
    // opacity is a byte, and an overshooting curve wraps it and flashes.
    _growMap(map, tiles, labels, active) {
        const {EASE_OUT_BACK, EASE_OUT_QUAD} = Clutter.AnimationMode;
        map.set({scale_x: this._notchScale(map.width), scale_y: 0.1, translation_y: -10, opacity: 0});
        map.ease({scale_x: 1, scale_y: 1, translation_y: 0, duration: 340, mode: EASE_OUT_BACK});
        map.ease({opacity: 255, duration: 90, mode: EASE_OUT_QUAD});
        for (const [tile, index] of tiles) {
            const distance = Math.abs(Math.floor(index / COLUMNS) - Math.floor(active / COLUMNS)) +
                Math.abs(index % COLUMNS - active % COLUMNS);
            const delay = 120 + distance * 40;
            tile.set({pivot_point: new Graphene.Point({x: 0.5, y: 0.5}), scale_x: 0.8, scale_y: 0.8, opacity: 0});
            tile.ease({scale_x: 1, scale_y: 1, delay, duration: 300, mode: EASE_OUT_BACK});
            tile.ease({opacity: 255, delay, duration: 160, mode: EASE_OUT_QUAD});
        }
        // The ring lands on the active cell just after it appears.
        const ring = this._selection;
        ring.set({pivot_point: new Graphene.Point({x: 0.5, y: 0.5}), scale_x: 1.2, scale_y: 1.2, opacity: 0});
        ring.ease({scale_x: 1, scale_y: 1, delay: 180, duration: 320, mode: EASE_OUT_BACK});
        ring.ease({opacity: 255, delay: 180, duration: 140, mode: EASE_OUT_QUAD});
        for (const label of labels) {
            label.opacity = 0;
            label.ease({opacity: 255, delay: 160, duration: 200, mode: EASE_OUT_QUAD});
        }
    },

    _checkMapHeld() {
        this._mapTimer = this._later(80, () => {
            const [, , modifiers] = global.get_pointer();
            const age = (GLib.get_monotonic_time() - this._mapShownAt) / 1000;
            if (this._map && (this._mapPinned || (modifiers & Clutter.ModifierType.MOD4_MASK) || age < 250))
                this._checkMapHeld();
            else
                this._hideMap();
        });
    },

    _nudge(direction) {
        if (!this._map || !this._duration())
            return;
        const horizontal = direction === 'left' || direction === 'right';
        const distance = direction === 'left' || direction === 'up' ? -7 : 7;
        const actor = this._map;
        actor.ease({translation_x: horizontal ? distance : 0,
            translation_y: horizontal ? 0 : distance, duration: 65,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => actor.ease({translation_x: 0, translation_y: 0,
                duration: 100, mode: Clutter.AnimationMode.EASE_OUT_CUBIC})});
    },
};
