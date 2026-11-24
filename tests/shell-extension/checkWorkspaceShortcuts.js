import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';

export async function checkWorkspaceShortcuts({wait, grid, check, desktop, keyboard, wm}) {
    // Move-reduced operation must not retain a slide or block navigation.
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    iface.set_boolean('enable-animations', false);
    await wait(100);
    grid._navigate('right');
    await wait(100);
    check(!grid._slide, 'Reduced motion skips workspace slide');
    grid._hideMap(true);
    desktop.goEmpty();
    await wait(220);
    check(desktop.launcher.visible, 'Plus button opens a blank workspace and launchpad');
    desktop.search.set_text('Grid Launch Verification');
    desktop.search.clutter_text.emit('activate');
    await wait(1200);
    const launched = [...grid._windows.keys()].find(w => w.get_title() === 'Grid launcher verification');
    check(launched && !desktop.launcher.visible, 'Enter launches a real app and hides the launchpad');
    // Create distant occupied cells and holes, then use the public reset action.
    grid._setCount(15);
    launched.change_workspace(global.workspace_manager.get_workspace_by_index(13));
    await wait(100);
    const beforeReset = new Set(grid._windows.keys());
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_BackSpace, Clutter.KeyState.PRESSED);
    await wait(80);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_BackSpace, Clutter.KeyState.RELEASED);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    await wait(250);
    const packed = [...grid._windows.keys()].map(w => w.get_workspace().index()).sort((a, b) => a - b);
    check(packed.every((value, i) => value === i), `Reset packs windows without holes: ${packed}`);
    check(beforeReset.size === grid._windows.size && [...beforeReset].every(w => grid._windows.has(w)),
        'Reset preserves every open window');
    check(global.workspace_manager.n_workspaces < 15, 'Reset removes unused rows');
    check(desktop.notch.visible && !desktop.launcher.visible, 'Notch remains after reset');
    const closingWorkspace = wm.get_active_workspace();
    const closingWindow = [...grid._windows.keys()].find(w => w.get_workspace() === closingWorkspace);
    const peers = new Map([...grid._windows.keys()].filter(w => w !== closingWindow)
        .map(w => [w, w.get_workspace().index()]));
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_r, Clutter.KeyState.PRESSED);
    await wait(700);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_r, Clutter.KeyState.RELEASED);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    await wait(200);
    check(!grid._windows.has(closingWindow), 'Super + Shift + R closes the current workspace window');
    check([...peers].every(([w, index]) => grid._windows.has(w) && w.get_workspace().index() === index),
        'Close shortcut preserves other workspaces, including windows of the same app');
    check(wm.get_active_workspace() === closingWorkspace && desktop.launcher.visible,
        'Close shortcut returns to the launcher in the same cell');
    desktop.search.set_text('test');
    grid.closeCurrentSpace();
    check(desktop.launcher.visible && desktop.search.get_text() === '',
        'Close shortcut on an empty cell resets launcher search');
    launched.delete(global.get_current_time());
    await wait(200);
    return {iface};
}
