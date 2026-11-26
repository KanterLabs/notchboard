import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import St from 'gi://St';
import Meta from 'gi://Meta';

export async function checkGridMap({grid, wait, check, fixture, wm, clickActor, desktop, capture, pointer, monitor}) {
    const center = Main.layoutManager.primaryMonitor;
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
    // A quick press and release; search has its own checks further down.
    const tapSuper = async (key = Clutter.KEY_Super_L) => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
        await wait(50);
        keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
        await wait(450);
    };
    // Held past the tap time, Super shows the grid until it is released.
    const holdSuper = async (key = Clutter.KEY_Super_L) => {
        const pinned = !!grid._mapPinned;
        keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
        await wait(100);
        check(pinned || !grid._map, 'Super waits out a tap before showing the grid');
        await wait(320);
        check(grid._map?.visible && !grid._mapPinned && !desktop.spotlight.visible,
            `Holding Super shows the grid without an arrow key: map=${!!grid._map} pinned=${grid._mapPinned} ` +
            `search=${desktop.spotlight.visible} held=${grid._superHeld} tap=${grid._superTap} ` +
            `hold=${!!grid._superHold} mode=${Main.actionMode}`);
        keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
        await wait(450);
    };
    await holdSuper();
    check(!grid._map && !grid._mapPinned && !Main.overview.visible && !desktop.spotlight.visible,
        'Held Super peeks the grid instead of GNOME Overview and hides it on release');
    // The corner island grows up out of its corner with the map, then
    // folds back into its pill when Super is let go.
    const corner = desktop.power;
    const realReading = desktop.battery.reading;
    desktop.battery.setReading({percentage: 78, state: 2, timeToEmpty: 11520, timeToFull: 0});
    const pill = {width: corner.notch.width, height: corner.notch.height};
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
    await wait(100);
    check(!corner.expanded && !corner._glance.visible, 'The corner island waits out a Super tap too');
    await wait(700);
    const [cornerX, cornerY] = corner.notch.get_transformed_position();
    check(grid._map?.visible && corner.expanded && corner._glance.visible && corner._glanceVolume.row.visible &&
        corner._glanceBox.opacity === 255 && corner.notch.height > pill.height + 20 &&
        corner.notch.width >= pill.width && cornerX === center.x &&
        Math.abs(cornerY + corner.notch.height - (center.y + center.height)) <= 1,
    `Holding Super grows the corner island with the map: ${corner.notch.width}x${corner.notch.height} from ${pill.width}x${pill.height}`);
    const glanceBattery = corner._glanceBattery;
    check(glanceBattery.group.visible && glanceBattery.value.text === '78' && glanceBattery.fill.scale_x === 0.78 &&
        glanceBattery.estimate.visible && glanceBattery.estimate.text === '3 h 12 min left',
    `The grown corner island shows the battery and its time left: ${glanceBattery.value.text} ${glanceBattery.estimate.text}`);
    const [cornerUp, cornerSide] = corner._ears.ears;
    check(cornerUp.y + cornerUp.height === corner.notch.y &&
        cornerSide.x === corner.notch.x + corner.notch.width,
    'The corner island’s ears ride its grown edges');
    await capture('corner-glance');
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    await wait(450);
    check(!grid._map && !corner.expanded && !corner._glance.visible &&
        Math.abs(corner.notch.width - pill.width) <= 1 && Math.abs(corner.notch.height - pill.height) <= 1,
    `Releasing Super folds the corner island back into its pill: ${corner.notch.width}x${corner.notch.height}`);
    desktop.battery.setReading({percentage: 60, state: 1, timeToEmpty: 0, timeToFull: 1800});
    corner._syncGlance();
    check(glanceBattery.estimate.text === '30 min to full' && glanceBattery.fill.has_style_class_name('charging'),
        `Charging, the glance's bar is green and says when it will be full: ${glanceBattery.estimate.text}`);
    desktop.battery.setReading({percentage: 100, state: 4, timeToEmpty: 0, timeToFull: 0});
    corner._syncGlance();
    check(!glanceBattery.estimate.visible, 'A full battery on power has no estimate');
    desktop.battery.setReading(realReading);
    await clickActor(desktop._gridButton);
    await wait(650);
    check(grid._map?.visible && grid._mapPinned && !desktop.power.expanded,
        'Notch grid button pins the map open, leaving the corner island compact');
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
    check(!grid._map && !grid._mapPinned && !desktop.spotlight.visible,
        'Tapping Super dismisses a pinned grid while a fullscreen app has keyboard focus');
    await holdSuper();
    check(!grid._map && !grid._superHeld, 'Super peeks the grid with fullscreen focus and release clears held state');
    await holdSuper(Clutter.KEY_Super_R);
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
    check(!grid._map && !grid._mapPinned && !Main.overview.visible && !desktop.spotlight.visible,
        'Tapping Super closes a pinned grid rather than opening search');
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
    return {keyboard, tapSuper, holdSuper, path};
}
