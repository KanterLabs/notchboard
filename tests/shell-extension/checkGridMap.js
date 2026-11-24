import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import St from 'gi://St';
import Meta from 'gi://Meta';

export async function checkGridMap({grid, wait, check, fixture, wm, clickActor, desktop, capture, pointer, monitor}) {
    // Map should hold its actors, show clones and fade cleanly without Super.
    grid._showMap();
    await wait(120);
    check(grid._map?.visible && grid._selection, 'Live map and selection are visible');
    const clones = [];
    const visit = actor => {
        if (actor.constructor.name.includes('Clone')) clones.push(actor);
        for (const child of actor.get_children()) visit(child);
    };
    visit(grid._map);
    check(clones.length > 0, `Map contains live thumbnails: ${clones.length}`);
    const keyboard = fixture._keyboard;
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
    await wait(80);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Right, Clutter.KeyState.PRESSED);
    await wait(100);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Right, Clutter.KeyState.RELEASED);
    await wait(300);
    check(wm.get_active_workspace_index() === 1, 'Real Super + Right keybinding navigates');
    check(grid._map?.visible, 'Holding Super keeps the map visible');
    // Capture map pixels for manual QA without exposing the live desktop.
    const screenshot = new (await import('gi://Shell')).default.Screenshot();
    const path = `${GLib.getenv('NOTCHBOARD_TEST_DIR')}/map.png`;
    const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.NONE, null);
    await screenshot.screenshot(false, stream);
    stream.close(null);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    await wait(450);
    check(!grid._map, 'Map fades after modifier release');
    const tapSuper = async (key = Clutter.KEY_Super_L, expectGrid = true) => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
        await wait(120);
        if (expectGrid)
            check(grid._map?.visible && !grid._mapPinned,
                'Super shows the grid on key-down before release or an arrow');
        keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
        await wait(450);
    };
    await tapSuper();
    check(!grid._map && !grid._mapPinned && !Main.overview.visible,
        'Standalone Super peeks the grid instead of GNOME Overview and hides it on release');
    await clickActor(desktop._gridButton);
    await wait(650);
    check(grid._map?.visible && grid._mapPinned, 'Notch grid button pins the map open');
    check(grid._map.opacity === 255 && grid._map.get_paint_opacity() === 255,
        'Interactive grid is fully painted rather than transparent');
    await clickActor(grid._map.get_first_child());
    check(grid._map?.visible && grid._mapPinned,
        'Clicking the map heading keeps the grid open');
    const mapTile = grid._map.get_children().find(actor => actor instanceof St.Button);
    await clickActor(mapTile);
    check(grid._map?.visible && grid._mapPinned && wm.get_active_workspace_index() === 0,
        'Clicking a map tile navigates without dismissing the grid');
    await clickActor(desktop._gridButton);
    check(!grid._map && !grid._mapPinned, 'Notch grid button closes the map without reopening it');
    await clickActor(desktop._gridButton);
    check(grid._map?.visible && grid._mapPinned, 'Notch grid button still opens the map');
    const fullscreenWindow = [...grid._windows.keys()][0];
    const fullscreenWorkspace = fullscreenWindow.get_workspace();
    fullscreenWorkspace.activate_with_focus(fullscreenWindow, global.get_current_time());
    await wait(250);
    check(!desktop.launcher.visible, 'Occupied workspace hides the launcher before fullscreen');
    let fullscreenLauncherShows = 0;
    const launcherVisibilityId = desktop.launcher.connect('notify::visible', () => {
        if (desktop.launcher.visible)
            fullscreenLauncherShows++;
    });
    fullscreenWindow.make_fullscreen();
    await wait(500);
    check(fullscreenWindow.is_fullscreen() && Main.layoutManager.primaryMonitor.inFullscreen,
        'Real application enters fullscreen on the active monitor');
    check(desktop.notch.visible && desktop.notch.is_mapped() && grid._map?.visible && grid._map.is_mapped(),
        'Notch and pinned grid remain mapped over fullscreen apps');
    const abovePopups = actor => Main.uiGroup.get_children().indexOf(actor) >
        Main.uiGroup.get_children().indexOf(global.top_window_group);
    check(abovePopups(desktop.notch) && abovePopups(grid._map),
        'Notch and map paint above application windows and popups');
    await capture('fullscreen-grid');
    await tapSuper();
    check(!grid._map && !grid._mapPinned, 'Releasing Super dismisses a pinned grid while a fullscreen app has keyboard focus');
    await tapSuper();
    check(!grid._map && !grid._superHeld, 'Super peeks the grid with fullscreen focus and release clears held state');
    await tapSuper(Clutter.KEY_Super_R);
    check(!grid._map && !grid._mapPinned && !grid._superHeld,
        'Right Super also peeks and releases correctly with fullscreen focus');
    grid.toggleGrid();
    await wait(120);
    // Click outside the map, in the fullscreen app, using real pointer input.
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), monitor.x + 30, monitor.y + 120);
    await wait(80);
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await wait(40);
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await wait(220);
    check(!grid._map && !grid._mapPinned, 'Clicking a fullscreen app dismisses the grid');
    grid.toggleGrid();
    await clickActor(fixture._fakeAI);
    check(fixture._fakeAI.menu.isOpen && !grid._map && !grid._mapPinned,
        'Clicking outside dismisses the grid and still opens the notch AI menu');
    await clickActor(fixture._fakeAiItem);
    check(fixture._fakeAiMenuActions === 2 && !grid._map,
        'AI menu actions still work after outside-click dismissal');
    fullscreenWindow.unmake_fullscreen();
    await wait(350);
    check(fullscreenLauncherShows === 0 && !desktop.launcher.visible,
        `Fullscreen entry and exit never reveal the launcher over an occupied cell: shows=${fullscreenLauncherShows}`);
    grid._hideMap(true);
    fullscreenWorkspace.activate_with_focus(fullscreenWindow, global.get_current_time());
    fullscreenWindow.make_fullscreen();
    await wait(250);
    check(fullscreenWindow.is_fullscreen() && monitor.inFullscreen,
        'Application enters fullscreen again with the map closed');
    fullscreenWindow.unmake_fullscreen();
    await wait(250);
    desktop.launcher.disconnect(launcherVisibilityId);
    check(fullscreenLauncherShows === 0 && !desktop.launcher.visible && !grid._map,
        'Repeated fullscreen exit leaves both launcher and map closed');
    const fullscreenExitFocus = global.stage.get_key_focus();
    check(wm.get_active_workspace() === fullscreenWorkspace &&
        fullscreenWindow.get_workspace() === fullscreenWorkspace &&
        global.display.focus_window === fullscreenWindow &&
        (!fullscreenExitFocus || !desktop.launcher.contains(fullscreenExitFocus)),
    'Leaving fullscreen preserves the original workspace and application focus');
    grid.toggleGrid();
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), monitor.x + 30, monitor.y + 120);
    await wait(80);
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await wait(40);
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await wait(220);
    check(!grid._map && !grid._mapPinned, 'Clicking an ordinary app dismisses the grid');
    grid.toggleGrid();
    // A different row viewport rebuilds the map; pin state must survive it.
    grid._setCount(15);
    grid._navigate('down');
    await wait(180);
    grid._navigate('down');
    await wait(180);
    grid._navigate('down');
    await wait(500);
    check(grid._map?.visible && grid._mapPinned,
        'Toggled grid stays open while navigating and rebuilding its row viewport');
    await tapSuper();
    check(!grid._map && !grid._mapPinned && !Main.overview.visible,
        'Releasing a standalone Super closes a pinned grid');
    wm.get_workspace_by_index(1).activate(global.get_current_time());
    grid._setCount(9);
    await wait(200);
    let chordCalls = 0;
    Main.wm.addKeybinding('test-super-chord', fixture.getSettings(), Meta.KeyBindingFlags.NONE,
        (await import('gi://Shell')).default.ActionMode.NORMAL, () => chordCalls++);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
    await wait(120);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_F12, Clutter.KeyState.PRESSED);
    await wait(80);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_F12, Clutter.KeyState.RELEASED);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    await wait(300);
    Main.wm.removeKeybinding('test-super-chord');
    check(chordCalls === 1, 'Unrelated Super chord retains its registered action');
    check(!grid._mapPinned && !grid._map, 'Unrelated Super chord does not leave the grid pinned');
    return {keyboard, tapSuper, path};
}
