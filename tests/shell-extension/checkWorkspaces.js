import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

export async function checkWorkspaces({wait, grid, check, desktop, bell}) {
    const client = Gio.Subprocess.new(['gjs', '-m', GLib.getenv('NOTCHBOARD_TEST_CLIENT')],
        Gio.SubprocessFlags.NONE);
    await wait(5000);
    const windows = [...grid._windows.keys()];
    check(windows.length === 7, `Seven real GTK windows assigned: ${windows.length}`);
    const dialog = global.get_window_actors().map(a => a.meta_window)
        .find(w => w.get_title() === 'Grid test dialog');
    check(dialog?.get_transient_for() && !grid._windows.has(dialog) &&
        dialog.get_workspace() === dialog.get_transient_for().get_workspace(),
    'Real dialog remains on its parent workspace without consuming a cell');
    dialog.delete(global.get_current_time());
    await wait(250);
    const cells = windows.map(w => w.get_workspace().index());
    check(new Set(cells).size === 7, `One window per workspace: ${cells}`);
    check(windows.every(w => w.get_maximize_flags() === Meta.MaximizeFlags.BOTH), 'All windows maximized');
    const monitor = Main.layoutManager.primaryMonitor;
    const workarea = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
    check(workarea.y + workarea.height === monitor.y + monitor.height,
        'Hidden fixed dock releases the bottom screen area');
    check(workarea.y === monitor.y, 'Replacement notch releases the old top-bar screen area');
    check(!desktop.launcher.visible, 'Launchpad hides behind occupied workspaces');
    check(global.workspace_manager.n_workspaces >= 9, 'Grid grew beyond initial two rows');
    const wm = global.workspace_manager;
    wm.get_workspace_by_index(0).activate(global.get_current_time());
    await wait(220);
    // Unseen notifications colour their window's cell in the island map
    // until that window is focused. Shaped like GNOME's attention notice.
    const pinged = windows.find(w => w.get_workspace().index() === 2);
    const pingSource = new MessageTray.Source({title: 'Grid Ping'});
    pingSource._window = pinged;
    Main.messageTray.add(pingSource);
    pingSource.addNotification(new MessageTray.Notification({source: pingSource, title: 'Ping'}));
    await wait(150);
    const notifiedDots = () => desktop._mini.get_children().filter(dot => dot.has_style_class_name('notified'));
    check(bell.notifiedCells().size === 1 && bell.notifiedCells().has(2) && notifiedDots().length === 1,
        `A window with unseen notifications lights its island cell: cells=${[...bell.notifiedCells()]} dots=${notifiedDots().length}`);
    wm.get_workspace_by_index(2).activate_with_focus(pinged, global.get_current_time());
    await wait(250);
    check(pingSource.unseenCount === 0 && notifiedDots().length === 0,
        `Focusing the window marks its notifications seen: unseen=${pingSource.unseenCount} dots=${notifiedDots().length}`);
    pingSource.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
    wm.get_workspace_by_index(0).activate(global.get_current_time());
    await wait(220);
    grid._navigate('right');
    await wait(220);
    check(wm.get_active_workspace_index() === 1, 'Right arrow selects adjacent column');
    grid._navigate('down');
    await wait(220);
    check(wm.get_active_workspace_index() === 4, 'Down arrow selects next row');
    // Rapid interruptions must settle every Mutter switch callback.
    grid._navigate('left');
    await wait(25);
    grid._navigate('up');
    await wait(25);
    grid._navigate('right');
    await wait(400);
    check(wm.get_active_workspace_index() === 1 && !grid._slide, 'Rapid direction changes finish without a queued slide');
    grid._navigate('left', true);
    await wait(220);
    check(wm.get_active_workspace_index() === 1, 'Moving into an occupied neighbor is blocked');
    // Test real window close and hole reuse without compacting other cells.
    const closed = windows.find(w => w.get_workspace().index() === 0);
    const survivor = windows.find(w => w.get_workspace().index() === 2);
    closed.delete(global.get_current_time());
    await wait(300);
    check(survivor.get_workspace().index() === 2, 'Closing a window preserves other positions');
    grid._navigate('left', true);
    await wait(220);
    check(wm.get_active_workspace_index() === 0,
        `Focused window moves into empty neighbor: active=${wm.get_active_workspace_index()}, focus=${global.display.focus_window?.get_title()}, cells=${[...grid._windows.keys()].map(w => `${w.get_title()}@${w.get_workspace().index()}`)}`);
    return {client, monitor, wm, windows};
}
