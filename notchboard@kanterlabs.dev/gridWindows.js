import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {COLUMNS, MAX_CELLS, neighbor, nearestEmpty, capacity, isGridShortcut, sameShortcut} from './grid.js';

// Workspace count, window placement, navigation and grid resets.
// Mixed into the Notchboard runtime class; `this` is the extension.
export const gridWindows = {
    _configure() {
        // Recover our original settings even after an interrupted Shell process.
        this._restoreSettings();
        this._journal = [];
        const set = (settings, key, value) => {
            const old = settings.get_value(key);
            if (old.equal(value))
                return;
            this._journal.push({schema: settings.schema_id, key,
                user: settings.get_user_value(key)?.print(true) ?? null,
                applied: value.print(true)});
            this._settings.set_string('restore-state', JSON.stringify(this._journal));
            settings.set_value(key, value);
        };
        this._setOwned = set;
        this._prefs = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        set(new Gio.Settings({schema_id: 'org.gnome.mutter'}), 'dynamic-workspaces',
            new GLib.Variant('b', false));
        set(new Gio.Settings({schema_id: 'org.gnome.mutter'}), 'workspaces-only-on-primary',
            new GLib.Variant('b', false));
        // Release Mutter's standalone overlay binding for our press/release
        // accelerators. Super+arrow and other chord bindings still work.
        set(new Gio.Settings({schema_id: 'org.gnome.mutter'}), 'overlay-key',
            new GLib.Variant('s', ''));
        // Notchboard's own navigation and search shortcuts are claimed the
        // same way, whatever they are set to. By default that takes Super+A
        // and Super+S from GNOME's app grid and quick settings, and
        // Super+Space from switching input sources.
        const claimed = ['left', 'right', 'up', 'down'].flatMap(direction => [`grid-${direction}`, `grid-move-${direction}`])
            .concat('grid-search').flatMap(key => this._settings.get_strv(key));
        for (const id of ['org.gnome.desktop.wm.keybindings', 'org.gnome.mutter.keybindings',
            'org.gnome.shell.keybindings', 'org.gnome.shell.extensions.tiling-assistant']) {
            const settings = this._schemaSettings(id);
            if (!settings)
                continue;
            for (const key of settings.settings_schema.list_keys()) {
                const value = settings.get_value(key);
                if (value.get_type_string() !== 'as')
                    continue;
                const keys = value.deep_unpack();
                const filtered = keys.filter(k => !isGridShortcut(k) && !claimed.some(c => sameShortcut(c, k)));
                if (filtered.length !== keys.length)
                    set(settings, key, new GLib.Variant('as', filtered));
            }
        }
    },

    _setCount(count) {
        count = Math.min(MAX_CELLS, count);
        // Keep a single original value while updating the owned value on growth.
        const entry = this._journal.find(e => e.schema === this._prefs.schema_id && e.key === 'num-workspaces');
        if (entry) {
            entry.applied = new GLib.Variant('i', count).print(true);
            this._settings.set_string('restore-state', JSON.stringify(this._journal));
            this._prefs.set_int('num-workspaces', count);
        } else {
            this._setOwned(this._prefs, 'num-workspaces', new GLib.Variant('i', count));
        }
        // Mutter updates settings asynchronously; allocate synchronously for new windows.
        while (global.workspace_manager.n_workspaces < count)
            global.workspace_manager.append_new_workspace(false, global.get_current_time());
    },

    _eligible(window) {
        return window && window.get_window_type() === Meta.WindowType.NORMAL &&
            !window.get_transient_for() && !window.is_override_redirect() &&
            !window.is_skip_taskbar() && !window.is_on_all_workspaces();
    },

    _occupied(except = null) {
        const occupied = new Set();
        for (const actor of global.get_window_actors()) {
            const window = actor.meta_window;
            if (window !== except && this._eligible(window) && window.get_workspace())
                occupied.add(window.get_workspace().index());
        }
        return occupied;
    },

    _queueWindow(window) {
        this._pending.add(window);
        const actor = window.get_compositor_private();
        if (actor) {
            const id = actor.connect('first-frame', () => {
                actor.disconnect(id);
                this._signals = this._signals.filter(([object, signal]) => object !== actor || signal !== id);
                // first-frame is emitted during paint. Switching workspaces
                // here would violate Mutter's frame accounting; defer it.
                this._later(0, () => {
                    if (this._pending.delete(window) && window.get_compositor_private())
                        this._place(window, true);
                    this._queueDesktopSync();
                });
            });
            this._signals.push([actor, id]);
            const destroyId = actor.connect('destroy', () => {
                this._pending.delete(window);
                this._signals = this._signals.filter(([object]) => object !== actor);
                this._queueDesktopSync();
            });
            this._signals.push([actor, destroyId]);
        }
        // Bounded fallback for clients whose first frame already arrived.
        this._later(200, () => {
            if (this._pending.delete(window) && window.get_compositor_private())
                this._place(window, true);
            this._queueDesktopSync();
        });
    },

    _place(window, follow) {
        if (!this._eligible(window) || this._windows.has(window))
            return;
        const wm = global.workspace_manager;
        const workspace = window.get_workspace();
        if (!workspace)
            return;
        const origin = workspace.index();
        const occupied = this._occupied(window);
        let target = nearestEmpty(origin, occupied, wm.n_workspaces);
        if (target < 0 && wm.n_workspaces < MAX_CELLS) {
            this._setCount(wm.n_workspaces + COLUMNS);
            target = nearestEmpty(origin, occupied, wm.n_workspaces);
        }
        if (target < 0) {
            Main.notify('Notchboard is full', 'All 36 cells are occupied. Close a window to free a cell.');
            return;
        }
        this._windows.set(window, {workspace, maximized: window.get_maximize_flags(),
            rect: window.get_frame_rect()});
        const id = window.connect('unmanaged', () => {
            window.disconnect(id);
            this._signals = this._signals.filter(([object, signal]) => object !== window || signal !== id);
            this._windows.delete(window);
            this._pending.delete(window);
            this._later(0, () => {
                if (this._map) this._showMap();
                this._desktop?.sync();
            });
        });
        this._signals.push([window, id]);
        const workspaceId = window.connect('workspace-changed', () => this._queueDesktopSync());
        this._signals.push([window, workspaceId]);
        const unmanagedId = window.connect('unmanaged', () => {
            window.disconnect(workspaceId);
            window.disconnect(unmanagedId);
            this._signals = this._signals.filter(([object]) => object !== window);
        });
        this._signals.push([window, unmanagedId]);
        window.change_workspace(wm.get_workspace_by_index(target));
        if (window.can_maximize() && !window.is_fullscreen())
            window.maximize();
        const highest = Math.max(target, ...this._occupied());
        this._setCount(capacity(highest, wm.n_workspaces));
        if (follow) {
            window.get_workspace().activate_with_focus(window, global.get_current_time());
            this._showMap();
        }
        this._queueDesktopSync();
    },

    _navigate(direction, move = false) {
        this._restoreSuperChord();
        const wm = global.workspace_manager;
        const current = wm.get_active_workspace_index();
        const target = neighbor(current, direction, wm.n_workspaces);
        this._showMap();
        if (target === current) {
            this._nudge(direction);
            return;
        }
        const destination = wm.get_workspace_by_index(target);
        if (move) {
            let window = global.display.focus_window;
            while (window?.get_transient_for())
                window = window.get_transient_for();
            if (!this._eligible(window) || window.get_workspace()?.index() !== current)
                window = wm.get_active_workspace().list_windows().find(w => this._eligible(w));
            if (!this._eligible(window) || this._occupied(window).has(target)) {
                this._nudge(direction);
                return;
            }
            window.change_workspace(destination);
            window.get_workspace().activate_with_focus(window, global.get_current_time());
            this._setCount(capacity(Math.max(...this._occupied()), wm.n_workspaces));
        } else {
            const window = destination.list_windows().find(w => this._eligible(w));
            if (window)
                destination.activate_with_focus(window, global.get_current_time());
            else
                destination.activate(global.get_current_time());
        }
        this._showMap();
    },


    closeCurrentSpace() {
        const workspace = global.workspace_manager.get_active_workspace();
        // Close windows, never quit their application: another window from the
        // same app may belong to a different cell. Native close requests retain
        // save/cancel prompts; the launcher appears only once the cell is empty.
        const windows = workspace.list_windows().filter(window =>
            this._eligible(window) && window.get_workspace() === workspace);
        this._hideMap(true);
        for (const window of windows) {
            if (window.can_close())
                window.delete(global.get_current_time());
        }
        this._queueDesktopSync();
        if (!windows.length) {
            this._desktop?.sync();
            this._desktop?.search?.set_text('');
            this._desktop?.search?.grab_key_focus();
        }
    },

    resetGrid() {
        // Repack, never close applications. Move before removing empty workspaces.
        this._hideMap(true);
        this._finishSlide();
        const wm = global.workspace_manager;
        const windows = global.get_window_actors().map(actor => actor.meta_window)
            .filter(window => this._eligible(window))
            .sort((a, b) => a.get_workspace().index() - b.get_workspace().index() ||
                a.get_stable_sequence() - b.get_stable_sequence()).slice(0, MAX_CELLS);
        this._resetting = true;
        try {
            for (const [index, window] of windows.entries())
                window.change_workspace(wm.get_workspace_by_index(index));
            const first = wm.get_workspace_by_index(0);
            if (windows.length)
                first.activate_with_focus(windows[0], global.get_current_time());
            else
                first.activate(global.get_current_time());
            const count = capacity(windows.length - 1);
            this._setCount(count);
            while (wm.n_workspaces > count)
                wm.remove_workspace(wm.get_workspace_by_index(wm.n_workspaces - 1), global.get_current_time());
        } finally {
            this._resetting = false;
        }
        this._desktop?.sync();
        Main.notify('Grid reset', `${windows.length} windows packed together. Your apps are still open.`);
    },

    captureReloadState() {
        return {
            count: global.workspace_manager.n_workspaces,
            active: global.workspace_manager.get_active_workspace_index(),
            focused: global.display.focus_window,
            pinned: !!this._mapPinned,
            windows: new Map([...this._windows].map(([window, original]) => [window, {
                cell: window.get_workspace().index(), original, fullscreen: window.is_fullscreen(),
            }])),
        };
    },
};
