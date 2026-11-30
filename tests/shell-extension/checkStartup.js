import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

export async function checkStartup({wait, check, fixture, wmBindings}) {
    await wait(2500);
    Main.overview.hide();
    await wait(500);
    const extension = Main.extensionManager.lookup('notchboard@kanterlabs.dev');
    check(extension?.state === 1, `Extension ACTIVE: state=${extension?.state}, error=${extension?.error}`);
    const grid = extension.stateObj._runtime;
    const journal = JSON.parse(grid._settings.get_string('restore-state'));
    check(grid._bindings.length === 12, 'All twelve shortcuts registered');
    check(journal.some(entry => entry.key === 'switch-input-source') &&
        !wmBindings.get_strv('switch-input-source').includes('<Super>space') &&
        wmBindings.get_strv('switch-input-source').includes('XF86Keyboard'),
    `Super + Space is claimed from GNOME's input switching, leaving its other key: ${wmBindings.get_strv('switch-input-source')}`);
    check(global.workspace_manager.layout_columns === 3, 'Native layout has three columns');
    const desktop = grid._desktop;
    check(desktop.notch.visible, 'Workspace notch is visible');
    check(grid._overlayCompositing, 'Visible notch inhibits bypassing Shell composition');
    check(!Main.layoutManager.panelBox.visible, 'Full-width top bar is hidden');
    check(desktop.notch.y === Main.layoutManager.primaryMonitor.y, 'Island hangs from the top screen edge');
    {
        const [left, right] = desktop._ears.ears;
        check(left.visible && right.visible && left.y === desktop.notch.y && right.y === desktop.notch.y &&
            left.x + left.width === desktop.notch.x && right.x === desktop.notch.x + desktop.notch.width,
        `Ears curve the island into the top edge: ${left.x},${left.y} ${right.x} notch ${desktop.notch.x}+${desktop.notch.width}`);
    }
    check(desktop.notch.get_theme_node().get_background_color().to_string() === '#000000ff',
        'Island is a pure black pill');
    const clockX = () => desktop._clockLabel.get_transformed_position()[0];
    await wait(1800);
    check(!desktop.expanded && !desktop._drawer.visible, 'Island starts compact with its drawer closed');
    const compactX = clockX(), compactHeight = desktop.notch.height;
    desktop._pulseIsland();
    await wait(500);
    check(desktop.expanded && desktop._drawer.visible && desktop.notch.height > compactHeight,
        'Island opens a drawer beneath the compact row');
    check(Math.abs(clockX() - compactX) <= 1, 'Compact row stays put while the island expands');
    await wait(1800);
    check(!desktop.expanded && !desktop._drawer.visible && desktop.notch.height === compactHeight,
        'Island collapses back to a pill after a workspace pulse');
    check(/\d+:\d\d/.test(desktop._clockLabel.text), 'Notch displays the current time');
    check(desktop.notch.contains(fixture._fakeAI.container), 'Original AI indicator is hosted inside the notch');
    fixture._fakeAiLabel.text = 'Claude 81%   Codex 63%';
    check(desktop._ai.indicator.get_first_child().text.includes('81%'),
        'AI readings update through the original live actor');
    // A stray virtual-pointer motion can reach the top-left hot corner and
    // open the Overview; the isolated session has no use for hot corners.
    new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).set_boolean('enable-hot-corners', false);
    const pointer = Clutter.get_default_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const pointerEvents = [];
    const pointerTrace = global.stage.connect('captured-event', (_stage, event) => {
        if ([Clutter.EventType.BUTTON_PRESS, Clutter.EventType.BUTTON_RELEASE].includes(event.type()))
            pointerEvents.push(`${event.type()}:${event.get_button()}:${event.get_source()?.constructor.name}`);
        return Clutter.EVENT_PROPAGATE;
    });
    fixture._fakeAI.menu.connect('open-state-changed', (_menu, open) => console.log(`GRID_AI_MENU ${open}`));
    const clickActor = async actor => {
        await wait(120);
        const [x, y] = actor.get_transformed_position();
        console.log(`GRID_CLICK ${actor.constructor.name} ${x},${y} ${actor.width}x${actor.height}`);
        // The first virtual-pointer motion can land on one axis only, so
        // repeat it until the pointer reports the requested position.
        const [targetX, targetY] = [x + actor.width / 2, y + actor.height / 2];
        for (let attempt = 0; attempt < 5; attempt++) {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), targetX, targetY);
            await wait(80);
            const [px, py] = global.get_pointer();
            if (Math.abs(px - targetX) <= 1 && Math.abs(py - targetY) <= 1)
                break;
        }
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(40);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await wait(180);
    };
    await clickActor(fixture._fakeAI);
    await wait(180);
    check(!desktop.expanded, 'Open AI menu keeps the island drawer closed');
    check(fixture._fakeAI.menu.isOpen && !Main.layoutManager.panelBox.visible,
        `Clicking AI usage opens its menu without revealing the full top bar: menu=${fixture._fakeAI.menu.isOpen}, panel=${Main.layoutManager.panelBox.visible}, pointer=${global.get_pointer()}, events=${pointerEvents}`);
    await clickActor(fixture._fakeAiItem);
    check(fixture._fakeAiMenuActions === 1 && !fixture._fakeAI.menu.isOpen,
        'AI menu remains interactive after moving into the notch');
    global.stage.disconnect(pointerTrace);
    const clockSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const clockFormat = clockSettings.get_string('clock-format');
    clockSettings.set_string('clock-format', '12h');
    await wait(100);
    check(/AM|PM/.test(desktop._clockLabel.text), 'Notch clock follows the live clock-format setting');
    clockSettings.set_string('clock-format', clockFormat);
    await wait(100);
    check(desktop.launcher?.visible, `Empty workspace shows centered launchpad: launcher=${!!desktop.launcher} overview=${Main.overview.visible} active=${global.workspace_manager.get_active_workspace_index()} occupied=${[...grid._occupied()]} windows=${global.workspace_manager.get_active_workspace().list_windows().map(w => `${w.get_title()}:${w.get_window_type()}`)} locked=${Main.sessionMode.isLocked}`);
    check(desktop.launcher.opacity === 255, 'Interactive launcher is fully opaque on appearance');
    check(Main.uiGroup.get_children().indexOf(desktop.launcher) >
        Main.uiGroup.get_children().indexOf(global.window_group),
    'Launchpad paints above GNOME wallpaper');
    check(!Main.overview.dash.visible, 'Bottom app bar is hidden');
    check([...desktop._docks.keys()].every(actor => !actor.visible),
        'Every dock actor stays hidden');
    check(desktop.apps.length > 0 && desktop.results.length > 0, 'Launchpad displays installed apps');
    desktop.search.set_text('Grid Launch Verification');
    check(desktop.results.length === 1, 'Search finds an installed app');
    desktop.search.set_text('no-such-application-12345');
    check(desktop.results.length === 0, 'No-match search has an empty state');
    desktop.search.set_text('');
    const shooter = new (await import('gi://Shell')).default.Screenshot();
    const capture = async name => {
        const stream = Gio.File.new_for_path(`${GLib.getenv('NOTCHBOARD_TEST_DIR')}/${name}.png`)
            .replace(null, false, Gio.FileCreateFlags.NONE, null);
        await shooter.screenshot(false, stream);
        stream.close(null);
    };
    await wait(200);
    await capture('launchpad');
    return {extension, grid, journal, desktop, pointer, clickActor, capture};
}
