import Gio from 'gi://Gio';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Session D-Bus inspection used by the live-update tooling and tests.
// Mixed into the Notchboard runtime class; `this` is the extension.
export const gridDiagnostics = {
    _enableDiagnostics() {
        this._diagnostics = Gio.DBusExportedObject.wrapJSObject(`<node>
          <interface name="dev.kanterlabs.Notchboard.Diagnostics">
            <method name="Inspect"><arg type="s" direction="out"/></method>
          </interface></node>`, {Inspect: () => JSON.stringify(this._inspectToggle())});
        this._diagnostics.export(Gio.DBus.session, '/dev/kanterlabs/Notchboard/Diagnostics');
    },

    _inspectToggle() {
        const focus = global.display.focus_window;
        return {
            mode: Main.actionMode, normalMode: Shell.ActionMode.NORMAL,
            held: !!this._superHeld, modifiers: global.get_pointer()[2],
            compositing: !!this._overlayCompositing,
            map: !!this._map, pinned: !!this._mapPinned, mapVisible: this._map?.is_mapped() ?? false,
            actor: this._map ? {
                opacity: this._map.opacity, paintOpacity: this._map.get_paint_opacity(),
                position: this._map.get_transformed_position(), size: this._map.get_transformed_size(),
                parentOpacity: this._map.get_parent()?.opacity,
                transition: !!this._map.get_transition('opacity'),
                clip: this._map.get_parent()?.clip_to_allocation,
                stack: Main.uiGroup.get_children().indexOf(this._map),
                topWindowsStack: Main.uiGroup.get_children().indexOf(global.top_window_group),
            } : null,
            notch: this._desktop?.notch.is_mapped() ?? false,
            power: this._desktop?.power ? {
                mapped: this._desktop.power.notch.is_mapped(),
                position: this._desktop.power.notch.get_transformed_position(),
                battery: this._desktop.battery.reading?.percentage ?? null,
                airpods: this._desktop.power.notch.contains(this._desktop.airpods.button),
            } : null,
            fullscreen: focus?.is_fullscreen() ?? false,
            app: focus ? Shell.WindowTracker.get_default().get_window_app(focus)?.get_id() : null,
            overview: Main.overview.visible, locked: Main.sessionMode.isLocked,
            actions: [...this._superActions],
            resolvedLeft: global.display.get_keybinding_action(133, 0),
            resolvedRight: global.display.get_keybinding_action(134, 0),
            active: global.workspace_manager.get_active_workspace_index(),
            launcher: this._desktop?.launcher?.visible ?? false,
            search: this._desktop?.spotlight?.visible ?? false,
            airpods: this._desktop?.airpods ? {connected: this._desktop.airpods.connected,
                shown: this._desktop.airpods.button.visible, label: this._desktop.airpods._label.text,
                broadcast: this._desktop.airpods._broadcast} : null,
            switching: {shell: !!Main.wm._switchInProgress, slide: !!this._slide,
                native: !!Main.wm._workspaceAnimation._switchData},
            occupied: [...this._occupied()],
            windows: global.get_window_actors().map(({meta_window: w}) => ({
                app: Shell.WindowTracker.get_default().get_window_app(w)?.get_id() ?? null,
                workspace: w.get_workspace()?.index() ?? null, type: w.get_window_type(),
                eligible: this._eligible(w), placed: this._windows.has(w), all: w.is_on_all_workspaces(),
                skip: w.is_skip_taskbar(), minimized: w.minimized, transient: !!w.get_transient_for(),
                shown: w.get_compositor_private()?.visible ?? false,
            })),
        };
    },
};
