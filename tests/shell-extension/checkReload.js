import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import St from 'gi://St';

import {JOBS, startForReload} from './extensions.js';

export async function checkReload({extension, grid, wm, check, wait, desktop, tapSuper, fixture, initialBindings, wmBindings, journal, iface, client, pointer}) {
    const loader = extension.stateObj;
    const originalManifest = JSON.parse(new TextDecoder().decode(
        extension.dir.get_child('current.json').load_contents(null)[1]));
    const liveWindows = new Map([...grid._windows].map(([window, state]) => [window, {
        cell: window.get_workspace().index(), original: state,
    }]));
    const activeCell = wm.get_active_workspace_index();
    const countBeforeUpdate = wm.n_workspaces;
    const dbusCall = async method => JSON.parse((await Gio.DBus.session.call(
        'org.gnome.Shell', '/dev/kanterlabs/Notchboard', 'dev.kanterlabs.Notchboard',
        method, null, new GLib.VariantType('(s)'), Gio.DBusCallFlags.NONE, 10000, null)).deep_unpack()[0]);
    const write = (file, text) => file.replace_contents(text, null, false, Gio.FileCreateFlags.NONE, null);
    const select = manifest => write(extension.dir.get_child('current.json'), JSON.stringify(manifest));
    const stageTestRelease = (label, activationError = false, importError = false) => {
        const revision = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, label, -1);
        const dir = extension.dir.get_child('releases').get_child(revision);
        dir.make_directory_with_parents(null);
        dir.get_child('schemas').make_directory(null);
        dir.get_child('icons').make_directory(null);
        const original = extension.dir.get_child('releases').get_child(originalManifest.revision);
        // Copy exactly the staged release, including any new runtime modules.
        for (const folder of ['.', 'schemas', 'icons']) {
            const source = original.resolve_relative_path(folder);
            const target = dir.resolve_relative_path(folder);
            const files = source.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
            for (let file; (file = files.next_file(null));) {
                if (file.get_file_type() === Gio.FileType.REGULAR)
                    source.get_child(file.get_name()).copy(target.get_child(file.get_name()),
                        Gio.FileCopyFlags.NONE, null, null);
            }
            files.close(null);
        }
        const append = (file, text) => {
            const target = dir.get_child(file);
            write(target, new TextDecoder().decode(target.load_contents(null)[1]) + text);
        };
        append('grid.js', `\nexport const RELOAD_SENTINEL = '${label}-grid';\n`);
        append('desktop.js', `\nexport const DESKTOP_SENTINEL = '${label}-desktop';\n`);
        append('runtime.js', `\nimport {RELOAD_SENTINEL} from './grid.js';
import {DESKTOP_SENTINEL} from './desktop.js';
Notchboard.prototype.reloadSentinel = [RELOAD_SENTINEL, DESKTOP_SENTINEL];\n`);
        append('stylesheet.css', '\n.notchboard-notch { border-bottom-width: 4px; }\n');
        if (importError)
            append('runtime.js', "\nthrow new Error('deliberate import failure');\n");
        if (activationError)
            append('runtime.js', `\nconst originalEnable = Notchboard.prototype.enable;
Notchboard.prototype.enable = function () {
originalEnable.call(this);
throw new Error('deliberate activation failure');
};\n`);
        const manifest = {revision, version: originalManifest.version + 1};
        select(manifest);
        return manifest;
    };
    const firstStatus = await dbusCall('GetStatus');
    check(firstStatus.active && firstStatus.revision === originalManifest.revision,
        'Live status identifies the running release rather than installed metadata');
    const reloadSource = new MessageTray.Source({title: 'Code lifecycle test'});
    Main.messageTray.add(reloadSource);
    reloadSource.addNotification(new MessageTray.Notification({source: reloadSource,
        title: 'Verification code', body: 'Use 778811 to continue.'}));
    await wait(100);
    const oldPrompt = desktop.codePrompt;
    check(oldPrompt.active && !!oldPrompt._timer, 'A code offer is active before hot reload');

    const service = await startForReload(grid);
    await wait(700);
    const oldDot = desktop.extensions.client(JOBS)?.chip?._dots.get_first_child();
    check(oldDot?.mapped && !oldDot.get_transition('opacity'),
        'The running dot is static before hot reload');
    const newManifest = stageTestRelease('hot-update');
    const hotStatus = await dbusCall('Reload');
    await wait(300);
    const updated = loader._runtime;
    check(updated !== grid && hotStatus.active && hotStatus.revision === newManifest.revision,
        'D-Bus update replaces the runtime in the same Shell session');
    check(oldPrompt._destroyed && !oldPrompt.active && !oldPrompt._timer && !oldPrompt._code &&
        !updated._desktop.codePrompt.active, 'Hot reload clears pending code timers without replaying old notifications');
    reloadSource.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
    const reloadedDot = () => updated._desktop.extensions.client(JOBS)?.chip?._dots.get_first_child();
    for (let attempt = 0; attempt < 40 && !reloadedDot()?.mapped; attempt++)
        await wait(50);
    check(reloadedDot()?.mapped && reloadedDot() !== oldDot &&
        reloadedDot().has_style_class_name('run') && reloadedDot().opacity === 255 &&
        !reloadedDot().get_transition('opacity'), 'Hot reload restores the fully visible static running dot');

    check(updated.reloadSentinel.join(',') === 'hot-update-grid,hot-update-desktop',
        'Hot update refreshes both relative dependency modules');
    check(updated._desktop.notch.get_theme_node().get_border_width(St.Side.BOTTOM) === 4,
        'Hot update applies the new release stylesheet');
    check([...liveWindows].every(([w, state]) => updated._windows.get(w) === state.original &&
        w.get_workspace().index() === state.cell),
        'Hot update preserves open windows, cell positions and original restore records');
    check(wm.get_active_workspace_index() === activeCell && wm.n_workspaces === countBeforeUpdate,
        'Hot update preserves the active cell and grid dimensions');
    check((await dbusCall('Reload')).revision === newManifest.revision && loader._runtime === updated,
        'Reinstalling the same release leaves the runtime untouched');
    stageTestRelease('bad-import', false, true);
    let rejected = false;
    try { await dbusCall('Reload'); } catch (_) { rejected = true; }
    check(rejected && loader._runtime === updated && !updated._stopping,
        'Import failure leaves the working runtime running');
    stageTestRelease('bad-activation', true);
    rejected = false;
    try { await dbusCall('Reload'); } catch (_) { rejected = true; }
    await wait(250);
    check(rejected && loader._runtime === updated && !updated._stopping,
        'Activation failure rolls back to the previous working runtime');
    check([...liveWindows].every(([w, state]) => updated._windows.has(w) &&
        w.get_workspace().index() === state.cell), 'Rollback preserves every window and cell');
    select(originalManifest);
    await dbusCall('Reload');
    check((await dbusCall('GetStatus')).revision === originalManifest.revision,
        'A known release can be selected again after a rejected update');
    // An extension panel opened during a peek of hidden islands, then disable.
    const liveRuntime = loader._runtime;
    const liveDesktop = liveRuntime._desktop;
    service.publish({chip: {where: 'notch', dots: ['run', 'good'], label: 'Jobs'},
        panel: {title: 'Jobs', items: [{type: 'text', text: 'Two jobs'}]}});
    liveRuntime._settings.set_boolean('notch-hidden', true);
    await wait(500);
    const top = Main.layoutManager.primaryMonitor;
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), top.x + top.width / 2, top.y);
    await wait(500);
    const peekClient = liveDesktop.extensions.client(JOBS);
    peekClient?.panel?.toggle();
    await wait(300);
    check(liveDesktop._peek && peekClient?.panel?.isOpen,
        `An extension panel opens during a peek of hidden islands: peek=${liveDesktop._peek}`);
    const callsBeforeDisable = service.calls.length;
    await Main.extensionManager.disableExtension('notchboard@kanterlabs.dev');
    await wait(700);
    check(!loader._runtime && JSON.stringify(service.calls.slice(callsBeforeDisable)) ===
        '[["notchboard.panel",false]]' && !updated._desktop?.extensions && !liveDesktop.extensions,
    `Disabling Notchboard removes extension chips and sends only the panel closing: ${
        JSON.stringify(service.calls.slice(callsBeforeDisable))}`);
    check(!liveDesktop._concealId && !liveDesktop.power._concealId,
        'An extension panel closing during disable leaves no conceal timer behind');
    extension.stateObj.getSettings().set_boolean('notch-hidden', false);
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), top.x + top.width / 2, top.y + top.height / 2);
    service.stop();
    extension.stateObj.getSettings().set_strv('extensions', []);
    check(grid._bindings.length === 0 && !grid._map && !grid._slide, 'Disable removes shortcuts, map and animation');
    check(grid._sources.size === 0 && grid._signals.length === 0, 'Disable removes sources and signals');
    check(grid._overlayHandler === 0, 'Disable releases ownership of the native Super handler');
    check(grid._superActions.size === 0, 'Disable releases both compositor Super accelerators');
    check(!grid._overlayCompositing, 'Disable releases overlay composition inhibition');
    await tapSuper();
    check(Main.overview.visible, 'Disabling Notchboard restores Super opening GNOME Overview');
    Main.overview.hide();
    await wait(350);
    check(desktop._signals.length === 0 && desktop._docks.size === 0 && !desktop.launcher,
        'Disable removes launchpad, notch, dock guards and UI signals');
    check(desktop.spotlight._destroyed && !desktop.spotlight.panel && !desktop.spotlight.visible,
        'Disable removes search');
    check(Main.layoutManager.panelBox.visible, 'Disabling Notchboard restores the full top bar');
    check(!Object.hasOwn(Main.osdWindowManager, 'showAll') && !Object.hasOwn(Main.osdWindowManager, 'showOne') &&
        !Object.hasOwn(Main.endSessionDialog, 'OpenAsync') && !Object.hasOwn(Main.endSessionDialog, 'Close') &&
        desktop.power._destroyed, 'Disabling Notchboard restores GNOME’s OSD and end-session dialog');
    check(Main.panel._rightBox.contains(fixture._fakeAI.container),
        'Disabling Notchboard returns AI usage to its original panel');
    const genericPolicy = new MessageTray.NotificationGenericPolicy();
    check(!globalThis[Symbol.for('notchboard-banner-hold')] && genericPolicy.showBanners === true,
        'Disabling Notchboard restores notification banners');
    genericPolicy.destroy();
    const settings = extension.stateObj.getSettings();
    check(settings.get_string('restore-state') === '', 'Recovery journal cleared after restoration');
    check(new Gio.Settings({schema_id: 'org.gnome.mutter'}).get_boolean('dynamic-workspaces'), 'Original dynamic workspaces restored');
    const differences = Object.entries(initialBindings).filter(([key, value]) =>
        (wmBindings.get_user_value(key)?.print(true) ?? null) !== value);
    if (!GLib.getenv('NOTCHBOARD_TEST_TILING'))
        check(differences.length === 0, `Original shortcuts and unset defaults restored exactly: ${JSON.stringify(differences)}`);
    check(journal.every(entry => (grid._schemaSettings(entry.schema)
        .get_user_value(entry.key)?.print(true) ?? null) === entry.user),
    'Every journaled setting restored, including extension shortcuts');
    // Simulate a settings journal left behind by an interrupted Shell.
    const savedMotion = iface.get_user_value('enable-animations')?.print(true) ?? null;
    iface.set_boolean('enable-animations', true);
    settings.set_string('restore-state', JSON.stringify([{schema: 'org.gnome.desktop.interface',
        key: 'enable-animations', user: savedMotion, applied: 'true'}]));
    await Main.extensionManager.enableExtension('notchboard@kanterlabs.dev');
    // Activation includes an asynchronous runtime import and readiness check.
    const ready = () => extension.state === 1 && loader._revision?.revision === originalManifest.revision;
    for (let attempt = 0; attempt < 100 && !ready(); attempt++)
        await wait(50);
    check(ready() && !iface.get_boolean('enable-animations'),
        'Reactivation recovers settings from an interrupted prior session');
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    mutter.set_boolean('workspaces-only-on-primary', true);
    await Main.extensionManager.disableExtension('notchboard@kanterlabs.dev');
    await wait(400);
    check(mutter.get_user_value('workspaces-only-on-primary')?.deep_unpack() === true,
        'Disable preserves settings explicitly changed by the user');
    check(grid._sources.size === 0 && grid._signals.length === 0,
        'Repeated activation and cleanup leave no sources or signals');
    client.force_exit();
}
