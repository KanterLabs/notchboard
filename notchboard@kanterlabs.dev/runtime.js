import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {COLUMNS} from './grid.js';
import {GridDesktop} from './desktop.js';
import {gridDiagnostics} from './gridDiagnostics.js';
import {gridMap} from './gridMap.js';
import {gridSlide} from './gridSlide.js';
import {gridSuper} from './gridSuper.js';
import {gridWindows} from './gridWindows.js';

export default class Notchboard extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._signals = [];
        this._sources = new Set();
        this._pending = new Set();
        this._windows = new Map();
        this._bindings = [];
        this._superActions = new Map();
        this._injections = new InjectionManager();
        this._stopping = false;
        this._overlayCompositing = false;
        this.ready = new Promise(resolve => { this._readyResolve = resolve; });
        try {
            this._configure();
            const wm = global.workspace_manager;
            this._oldLayout = [wm.layout_rows, wm.layout_columns];
            wm.override_workspace_layout(Meta.DisplayCorner.TOPLEFT, false, -1, COLUMNS);
            this._setCount(Math.max(6, Math.ceil(wm.n_workspaces / COLUMNS) * COLUMNS));
            const extension = this;
            const animation = Main.wm._workspaceAnimation;
            this._injections.overrideMethod(animation, 'animateSwitch',
                original => (from, to, direction, done) => {
                    // Let a native touchpad gesture finish its own bookkeeping.
                    if (animation._switchData)
                        return original.call(animation, from, to, direction, done);
                    return this._animateSwitch(from, to, done);
                });
            this._injections.overrideMethod(Main.wm._workspaceAnimation, 'cancelSwitchAnimation',
                original => function (...args) {
                    // Mutter's kill handler completes this switch itself.
                    extension._finishSlide(false);
                    return original.apply(this, args);
                });
            for (const direction of ['left', 'right', 'up', 'down']) {
                for (const move of [false, true]) {
                    const name = `grid-${move ? 'move-' : ''}${direction}`;
                    const action = Main.wm.addKeybinding(name, this._settings,
                        Meta.KeyBindingFlags.NONE, Shell.ActionMode.NORMAL,
                        () => this._navigate(direction, move));
                    if (action === Meta.KeyBindingAction.NONE)
                        throw new Error(`Could not register ${name}`);
                    this._bindings.push(name);
                }
            }
            const reset = Main.wm.addKeybinding('grid-reset', this._settings,
                Meta.KeyBindingFlags.NONE, Shell.ActionMode.NORMAL, () => this.resetGrid());
            if (reset === Meta.KeyBindingAction.NONE)
                throw new Error('Could not register grid-reset');
            this._bindings.push('grid-reset');
            const close = Main.wm.addKeybinding('grid-close-space', this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.NORMAL,
                () => this.closeCurrentSpace());
            if (close === Meta.KeyBindingAction.NONE)
                throw new Error('Could not register grid-close-space');
            this._bindings.push('grid-close-space');
            const notch = Main.wm.addKeybinding('grid-toggle-notch', this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.NORMAL,
                () => this._desktop?.toggleNotch());
            if (notch === Meta.KeyBindingAction.NONE)
                throw new Error('Could not register grid-toggle-notch');
            this._bindings.push('grid-toggle-notch');
            // Also live while search itself is open, so the shortcut closes it.
            const search = Main.wm.addKeybinding('grid-search', this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
                () => this.toggleSearch());
            if (search === Meta.KeyBindingAction.NONE)
                throw new Error('Could not register grid-search');
            this._bindings.push('grid-search');
            // Keep the native handler available for disable(), but use key-down
            // accelerators: Mutter's overlay-key signal arrives on release.
            this._overlayHandler = GObject.signal_handler_find(global.display, {signalId: 'overlay-key'});
            if (!this._overlayHandler)
                throw new Error('Could not locate the GNOME Super-key handler');
            GObject.signal_handler_block(global.display, this._overlayHandler);
            // Compositor accelerators run before Wayland forwards keys to
            // focused clients, including fullscreen apps. Stage capture does not.
            // Mutter applies changed overlay-key preferences asynchronously.
            this._later(0, () => {
                try {
                    for (const key of ['Super_L', 'Super_R']) {
                        const action = global.display.grab_accelerator(key,
                            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT);
                        if (action === Meta.KeyBindingAction.NONE)
                            throw new Error(`Could not register ${key}`);
                        const name = Meta.external_binding_name_for_action(action);
                        this._superActions.set(action, name);
                        // In a popup too: a tap closes search, which is one.
                        Main.wm.allowKeybinding(name, Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW |
                            Shell.ActionMode.POPUP);
                    }
                    this._readyResolve?.(true);
                    this._readyResolve = null;
                } catch (error) {
                    this.disable();
                    Main.notifyError('Notchboard could not claim Super', error.message);
                    throw error;
                }
            }, GLib.PRIORITY_LOW);
            this._idle = global.backend.get_core_idle_monitor();
            this._connect(global.display, 'accelerator-activated', (_display, action) => {
                if (this._superActions.has(action) && !this._superHeld)
                    this._superPressed();
            });
            this._connect(Main.wm._shellwm, 'filter-keybinding', (_wm, binding) => {
                if ([...this._superActions.values()].includes(binding.get_name()))
                    return false;
                // Meta consumes registered chords before stage key events.
                // Observe them without filtering or replacing their actions.
                this._restoreSuperChord();
                return false;
            });
            this._desktop = new GridDesktop(this);
            this._syncOverlayCompositing();
            this._enableDiagnostics();
            this._connect(global.display, 'window-created', (_display, window) => this._queueWindow(window));
            this._connect(wm, 'active-workspace-changed', () => {
                if (this._map)
                    this._showMap();
                this._queueDesktopSync();
            });
            this._connect(wm, 'notify::n-workspaces', () => this._queueDesktopSync());
            // Any window mapping, raising or taking focus re-checks whether the
            // active cell is really empty, so the launcher never lingers over a window.
            this._connect(global.display, 'restacked', () => this._queueDesktopSync());
            this._connect(global.display, 'notify::focus-window', () => this._queueDesktopSync());
            this._connect(Main.overview, 'showing', () => this._hideMap(true));
            this._connect(Main.sessionMode, 'updated', () => {
                if (Main.sessionMode.isLocked)
                    this._hideMap(true);
            });
            this._connect(Main.layoutManager, 'monitors-changed', () => {
                this._hideMap(true);
                this._finishSlide();
            });
            this._connect(global.stage, 'captured-event', (_stage, event) => {
                const type = event.type();
                if (type === Clutter.EventType.KEY_PRESS && this._superHeld)
                    this._restoreSuperChord();
                if (this._map && type === Clutter.EventType.KEY_PRESS &&
                    event.get_key_symbol() === Clutter.KEY_Escape)
                    this._hideMap(true);
                if (this._map && (type === Clutter.EventType.BUTTON_PRESS ||
                    type === Clutter.EventType.TOUCH_BEGIN)) {
                    const [x, y] = event.get_coords();
                    const contains = actor => {
                        if (!actor?.is_mapped())
                            return false;
                        const [left, top] = actor.get_transformed_position();
                        const [width, height] = actor.get_transformed_size();
                        return x >= left && x < left + width && y >= top && y < top + height;
                    };
                    // The grid button handles its own toggle on release. Closing
                    // it here would make that same click open it again.
                    if (!contains(this._map) && !contains(this._desktop?._gridButton)) {
                        const outsideLayer = event.get_source() === this._mapBackdrop;
                        this._hideMap(true);
                        if (outsideLayer)
                            return Clutter.EVENT_STOP;
                    }
                }
                // Other Shell controls still receive the click that closes the map.
                return Clutter.EVENT_PROPAGATE;
            });
            const arrange = () => {
                const saved = this._reloadState;
                this._reloadState = null;
                const focused = saved?.focused ?? global.display.focus_window;
                if (saved) {
                    this._setCount(saved.count);
                    for (const [window, state] of saved.windows) {
                        if (window.get_compositor_private())
                            window.change_workspace(wm.get_workspace_by_index(state.cell));
                    }
                }
                const windows = global.get_window_actors().map(a => a.meta_window)
                    .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
                for (const window of windows)
                    this._place(window, false);
                if (saved) {
                    for (const [window, state] of saved.windows) {
                        if (this._windows.has(window)) {
                            this._windows.set(window, state.original);
                            if (!state.fullscreen && window.can_maximize())
                                window.maximize();
                        }
                    }
                    wm.get_workspace_by_index(saved.active)?.activate(global.get_current_time());
                    if (saved.pinned) {
                        this._mapPinned = true;
                        this._showMap();
                    }
                } else if (this._eligible(focused)) {
                    focused.get_workspace().activate_with_focus(focused, global.get_current_time());
                }
                this._queueDesktopSync();
            };
            if (Main.layoutManager._startingUp)
                this._connect(Main.layoutManager, 'startup-complete', arrange);
            else if (this._reloadState)
                arrange();
            else
                this._later(150, arrange);
            console.log('[Notchboard] enabled: Super + arrows; Shift carries a window');
        } catch (error) {
            this.disable();
            throw error;
        }
    }

    _connect(object, signal, callback) {
        this._signals.push([object, object.connect(signal, callback)]);
    }

    _queueDesktopSync() {
        this._cancel(this._desktopSyncId);
        this._desktopSyncId = this._later(0, () => this._desktop?.sync());
    }

    _later(ms, callback, priority = GLib.PRIORITY_DEFAULT) {
        const id = GLib.timeout_add(priority, ms, () => {
            this._sources.delete(id);
            if (!this._stopping) {
                try {
                    callback();
                } catch (error) {
                    console.error(`[Notchboard] ${error.stack ?? error}`);
                }
            }
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
        return id;
    }

    _cancel(id) {
        if (id && this._sources.delete(id))
            GLib.source_remove(id);
    }

    _schemaSettings(id) {
        let source = Gio.SettingsSchemaSource.get_default();
        if (id === 'org.gnome.shell.extensions.tiling-assistant') {
            const dir = GLib.build_filenamev([GLib.get_user_data_dir(),
                'gnome-shell', 'extensions', 'tiling-assistant@leleat-on-github', 'schemas']);
            if (!GLib.file_test(`${dir}/gschemas.compiled`, GLib.FileTest.EXISTS))
                return null;
            source = Gio.SettingsSchemaSource.new_from_directory(dir, source, false);
        }
        const schema = source.lookup(id, true);
        return schema ? new Gio.Settings({settings_schema: schema}) : null;
    }

    _restoreSettings() {
        const state = this._settings.get_string('restore-state');
        if (!state)
            return;
        for (const entry of JSON.parse(state)) {
            const settings = this._schemaSettings(entry.schema);
            if (!settings || !settings.settings_schema.has_key(entry.key))
                continue;
            // Preserve later user changes; only restore settings we still own.
            if (settings.get_value(entry.key).print(true) !== entry.applied)
                continue;
            if (entry.user === null)
                settings.reset(entry.key);
            else
                settings.set_value(entry.key, GLib.Variant.parse(null, entry.user, null, null));
        }
        this._settings.set_string('restore-state', '');
    }

    _syncOverlayCompositing() {
        const visible = !this._stopping && !Main.sessionMode.isLocked &&
            !!(this._map || this._desktop?.notch.visible || this._desktop?.power?.notch.visible ||
            this._desktop?.launcher?.visible || this._desktop?.spotlight?.visible);
        if (visible === this._overlayCompositing)
            return;
        this._overlayCompositing = visible;
        // Fullscreen/direct scanout may bypass Shell overlays even though
        // their input actors remain mapped. Balance our own inhibition only.
        if (visible)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
        global.stage.queue_redraw();
    }


    disable() {
        this._stopping = true;
        this._syncOverlayCompositing();
        this._diagnostics?.unexport();
        this._diagnostics = null;
        this._readyResolve?.(false);
        this._readyResolve = null;
        this._superHeld = this._superTap = false;
        this._superHold = 0;
        this._idle = null;
        this._desktop?.destroy();
        this._desktop = null;
        for (const name of this._bindings ?? [])
            Main.wm.removeKeybinding(name);
        this._bindings = [];
        for (const [action, name] of this._superActions ?? []) {
            Main.wm.allowKeybinding(name, Shell.ActionMode.NONE);
            global.display.ungrab_accelerator(action);
        }
        this._superActions?.clear();
        for (const [object, id] of this._signals ?? []) {
            try {
                // Shell's JS signal emitters are not GObjects.
                if (!(object instanceof GObject.Object) || GObject.signal_handler_is_connected(object, id))
                    object.disconnect(id);
            } catch (_) { /* finalized window */ }
        }
        this._signals = [];
        if (this._overlayHandler && GObject.signal_handler_is_connected(global.display, this._overlayHandler))
            GObject.signal_handler_unblock(global.display, this._overlayHandler);
        this._overlayHandler = 0;
        this._pending?.clear();
        this._finishSlide();
        this._hideMap(true);
        for (const actor of this._fading ?? [])
            actor.destroy();
        this._fading?.clear();
        for (const id of this._sources ?? [])
            GLib.source_remove(id);
        this._sources?.clear();
        this._injections?.clear();
        // Return existing windows to their original workspace and geometry.
        for (const [window, state] of this._windows ?? []) {
            try {
                if (state.workspace.index() >= 0)
                    window.change_workspace(state.workspace);
                if (!state.maximized) {
                    window.unmaximize();
                    const r = state.rect;
                    window.move_resize_frame(false, r.x, r.y, r.width, r.height);
                } else {
                    window.unmaximize();
                    window.maximize();
                    if (state.maximized !== Meta.MaximizeFlags.BOTH)
                        window.set_unmaximize_flags(Meta.MaximizeFlags.BOTH ^ state.maximized);
                }
            } catch (_) { /* window already closed */ }
        }
        this._windows?.clear();
        if (this._oldLayout)
            global.workspace_manager.override_workspace_layout(Meta.DisplayCorner.TOPLEFT,
                false, ...this._oldLayout);
        if (this._settings)
            this._restoreSettings();
        this._settings = null;
        console.log('[Notchboard] disabled; original workspace settings and shortcuts restored');
    }
}

// Grouped implementations, kept on the class so hot reloads swap them together.
Object.assign(Notchboard.prototype, gridWindows, gridSlide, gridDiagnostics, gridMap, gridSuper);
