import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import {COLUMNS, cellName} from './grid.js';
import {AirPodsIndicator} from './airpods.js';
import {Battery} from './battery.js';
import {PowerIsland} from './power.js';
import {ExtensionHost} from './extensions.js';
import {Spotlight} from './spotlight.js';
import {desktopLauncher} from './desktopLauncher.js';
import {desktopNotch} from './desktopNotch.js';
import {desktopChrome} from './desktopChrome.js';

const DOCK = 'dash-to-dock@micxgx.gmail.com';
export {EDGE, EAR, HIDE_MARGIN, IslandEars} from './islandEars.js';

// Desktop chrome is independent of workspace placement and owns every actor,
// signal and temporarily hidden dock that it creates or changes.
export class GridDesktop {
    constructor(owner) {
        this.owner = owner;
        this._signals = [];
        this._docks = new Map();
        this.expanded = false;
        this.revealed = true;
        this._peek = false;
        this._pulseUntil = 0;
        this._lastActive = null;
        this._appSystem = Shell.AppSystem.get_default();
        this._favorites = AppFavorites.getAppFavorites();
        this._buildNotch();
        this.airpods = new AirPodsIndicator(this);
        this.battery = new Battery(this);
        this.power = new PowerIsland(this);
        this.spotlight = new Spotlight(this);
        this.extensions = new ExtensionHost(this);
        this._connect(owner._settings, 'changed::hosted-indicator', () => {
            this._restoreAi();
            this._syncAi();
        });
        this._connect(owner._settings, 'changed::notch-hidden', () => {
            this._peek = false;
            this.power.resetPeek();
            this._syncReveal();
        });
        this._syncReveal(true);
        this._takePanel();
        this._connect(this._appSystem, 'installed-changed', () => this._reloadApps());
        this._connect(this._favorites, 'changed', () => this._reloadApps());
        this._connect(Main.overview, 'showing', () => this.sync());
        this._connect(Main.overview, 'hidden', () => this.sync());
        this._connect(global.display, 'in-fullscreen-changed', () => this.sync());
        this._connect(Main.sessionMode, 'updated', () => this.sync());
        this._connect(Main.layoutManager, 'monitors-changed', () => {
            this._destroyLauncher();
            this.sync();
            this.power.position();
            this._hideDocks();
        });
        this._connect(Main.extensionManager, 'extension-state-changed', (_m, extension) => {
            if (extension.uuid === DOCK && extension.state === 1)
                this._hideDocks();
            if (extension.uuid === this._hostedKey())
                this._syncAi();
        });
        this._connect(Main.layoutManager, 'startup-complete', () => {
            this.sync();
            this._hideDocks();
        });
        this._reloadApps();
        this._hideDocks();
        this.sync();
    }

    _connect(object, signal, callback) {
        const pair = [object, object.connect(signal, callback)];
        this._signals.push(pair);
        return pair;
    }

    sync() {
        if (this._destroyed)
            return;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const wm = global.workspace_manager;
        const active = wm.get_active_workspace_index();
        const occupied = this.owner._occupied();
        const notified = this.bell.notifiedCells();
        const hidden = Main.sessionMode.isLocked || Main.overview.visible || monitor.inFullscreen;
        this._hidePanel();
        this._syncAi();
        this._syncReveal();
        if (Main.sessionMode.isLocked) {
            this.bell.menu.close();
            this.calendar.menu.close();
            this.aiUsage.menu.close();
            this.airpods.menu.close();
            this.power.menu.close();
            this.extensions?.closePanels();
        }
        this.owner._syncOverlayCompositing();
        const row = Math.floor(active / COLUMNS);
        const rows = Math.min(3, Math.ceil(wm.n_workspaces / COLUMNS));
        const firstRow = Math.min(Math.max(0, row - 1), Math.ceil(wm.n_workspaces / COLUMNS) - rows);
        this._mini.destroy_all_children();
        for (let i = firstRow * COLUMNS; i < (firstRow + rows) * COLUMNS; i++) {
            const dot = new St.Widget({width: 8, height: 5,
                style_class: `notchboard-dot${occupied.has(i) ? ' occupied' : ''}${notified.has(i) ? ' notified' : ''}${i === active ? ' active' : ''}`});
            dot.set_position(i % COLUMNS * 11, (Math.floor(i / COLUMNS) - firstRow) * 8 + (rows === 2 ? 4 : 0));
            this._mini.add_child(dot);
        }
        this._position.text = `${cellName(active)}${occupied.has(active) ? '' : '  ·  Empty'}`;
        if (this._lastActive !== null && this._lastActive !== active)
            this._pulseIsland();
        this._lastActive = active;
        this._positionNotch();
        this.power.position();
        const empty = !occupied.has(active) && !wm.get_active_workspace().list_windows().some(window =>
            !window.is_on_all_workspaces() && !window.is_override_redirect() &&
            (window.get_transient_for() || window.get_window_type() === Meta.WindowType.NORMAL));
        if (hidden || !empty) {
            if (this.launcher?.visible) {
                const focus = global.stage.get_key_focus();
                if (focus && this.launcher.contains(focus))
                    global.stage.set_key_focus(null);
                this.launcher.hide();
            }
            return;
        }
        if (!this.launcher)
            this._buildLauncher(monitor);
        this._launcherSubtitle.text = `${cellName(active)}  ·  Choose an app to begin`;
        const justAppeared = !this.launcher.visible;
        if (justAppeared)
            this.search.set_text('');
        this.launcher.remove_transition('opacity');
        this.launcher.opacity = 255;
        this.launcher.show();
        const [, height] = this.launcher.get_preferred_height(this.launcher.width);
        this.launcher.set_position(Math.round(monitor.x + (monitor.width - this.launcher.width) / 2),
            Math.round(monitor.y + (monitor.height - height) / 2 + 20));
        if (justAppeared) {
            this.launcher.translation_y = 10;
            this.launcher.ease({translation_y: 0, duration: this.owner._duration(),
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            // Open search keeps the keyboard.
            if (!this.spotlight.visible)
                this.search.grab_key_focus();
        }
    }

    destroy() {
        this._destroyed = true;
        this._restoreAi();
        for (const [object, id] of this._signals) {
            if (!(object instanceof GObject.Object) || GObject.signal_handler_is_connected(object, id))
                object.disconnect(id);
        }
        this._signals = [];
        if (this._islandId)
            GLib.source_remove(this._islandId);
        this._islandId = 0;
        if (this._alertId)
            GLib.source_remove(this._alertId);
        this._alertId = 0;
        if (this._concealId)
            GLib.source_remove(this._concealId);
        this._concealId = 0;
        this._edge.destroy();
        this._ears.destroy();
        this._destroyLauncher();
        this.spotlight.destroy();
        this.extensions?.destroy();
        this.extensions = null;
        this.battery.destroy();
        this.airpods.destroy();
        this.power.destroy();
        this.bell.destroy();
        this.calendar.destroy();
        this.aiUsage.destroy();
        this.codePrompt.destroy();
        this.notch.destroy();
        this._wallClock = this._clockSettings = null;
        for (const [data, original] of this._panelState?.struts ?? []) {
            if (Main.layoutManager._trackedActors.includes(data))
                data.affectsStruts = original;
        }
        if (this._panelState)
            Main.layoutManager.panelBox.visible = this._panelState.visible;
        for (const [actor, state] of this._docks) {
            actor.disconnect(state.visibleId);
            actor.disconnect(state.allocationId);
            actor.disconnect(state.destroyId);
            for (const [data, original] of state.struts) {
                if (Main.layoutManager._trackedActors.includes(data))
                    data.affectsStruts = original;
            }
            actor.visible = state.visible;
        }
        this._docks.clear();
        Main.layoutManager._queueUpdateRegions();
    }
}

// Keep these actor operations on the island while grouping their implementations.
Object.assign(GridDesktop.prototype, desktopLauncher, desktopChrome, desktopNotch);
