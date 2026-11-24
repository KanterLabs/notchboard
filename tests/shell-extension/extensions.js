import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {checkExtensionOffers} from './extensionOffers.js';
import {checkExtensionPanel, panelState} from './extensionPanel.js';

import {FakeExtension, FOCUS, IFACE, JOBS, manifestFile, writeManifest} from './extensionService.js';

export {FakeExtension, FOCUS, JOBS, manifestFile, writeManifest} from './extensionService.js';

const DEMO = 'dev.kanterlabs.NotchboardDemo';
const LIMITS_STATE = 16 * 1024;

export async function checkExtensions(context) {
    const {grid, desktop, check, wait, pointer} = context;
    const waitFor = async (condition, ms = 2000) => {
        for (let waited = 0; waited < ms && !condition(); waited += 50)
            await wait(50);
        return condition();
    };
    const away = async () => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), 700, 450);
        global.stage.set_key_focus(null);
        await wait(100);
    };
    const host = desktop.extensions;
    const opened = [];
    host.openUri = uri => opened.push(uri);
    const monitor = Main.layoutManager.primaryMonitor;
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const centred = () => Math.abs(desktop.notch.x + desktop.notch.width / 2 - (monitor.x + monitor.width / 2)) <= 1;
    writeManifest(JOBS);
    writeManifest(FOCUS, {surfaces: ['chip', 'offer'],
        'idle-chip': {where: 'corner', icon: 'alarm-symbolic'}});
    await away();
    const notchWidth = desktop.notch.width;
    grid._settings.set_strv('extensions', [JOBS, FOCUS]);
    await wait(300);
    const jobs = host.client(JOBS), focus = host.client(FOCUS);
    check(jobs && focus && !jobs.owner && !jobs.chip && !desktop._extSlot.visible,
        'An enabled extension that is not running shows nothing');
    check(focus.chip && desktop.power.extSlot.contains(focus.chip.button) && focus.chip.button.reactive &&
        focus.chip.button.accessible_name === 'TestFocus',
    'A stopped extension with an idle chip shows it in the corner island, named after the manifest');

    // Dots.
    const service = new FakeExtension(JOBS);
    service.publish({chip: {where: 'notch', dots: ['run', 'queued', 'queued'], label: 'Jobs: 0 of 3'}});
    service.start();
    check(await waitFor(() => jobs.chip?.button.mapped), 'A running extension’s chip appears in the notch');
    const compact = desktop._compact.get_children();
    const dots = () => jobs.chip._dots.get_children();
    const dotsAreStatic = () => dots().length > 0 && dots().every(dot =>
        dot.mapped && dot.opacity === 255 && !dot.get_transition('opacity'));
    check(compact.indexOf(desktop._extSlot) === compact.indexOf(desktop._aiSlot) + 1 &&
        compact.indexOf(desktop._extSlot) === compact.indexOf(desktop.bell.button) - 1 &&
        desktop._extSlot.contains(jobs.chip.button),
    'Extension chips sit after the hosted indicator and before the bell');
    check(dots().length === 3 && dots()[0].has_style_class_name('run') && dots()[1].has_style_class_name('queued') &&
        !jobs.chip._icon.visible && !jobs.chip._label.visible && jobs.chip.button.accessible_name === 'Jobs: 0 of 3',
    'A dots chip shows only its dots, with the label as its accessible name');
    check(dotsAreStatic() && dots()[0].get_theme_node().get_background_color().to_string() === '#ffffffff',
        'The running dot is solid white and the chip dots have no opacity transitions');
    await wait(300);
    check(desktop.notch.width > notchWidth && centred(), 'The notch grows and re-centres around the chip');
    const states = ['good', 'run', 'queued', 'low'];
    service.publish({chip: {where: 'notch', dots: states, label: 'Jobs: 1 of 4'}});
    check(await waitFor(() => dots().length === states.length &&
        dots().every((dot, index) => dot.has_style_class_name(states[index])) && dotsAreStatic()),
    'Dots update with the state and stay fully visible');
    const running = dots()[1];
    for (const label of ['Jobs: still running', 'Jobs: continuing']) {
        service.publish({chip: {where: 'notch', dots: states, label}});
        check(await waitFor(() => jobs.chip.button.accessible_name === label), 'The running chip refreshes');
    }
    await wait(1000);
    check(dots()[1] === running && dotsAreStatic(), 'Sustained running stays visible without a transition after refreshes');
    jobs.chip.button.hide();
    check(!running.mapped, 'Hiding the chip unmaps the running dot');
    jobs.chip.button.show();
    check(await waitFor(() => running.mapped) && dots()[1] === running && dotsAreStatic(),
        'Remapping the chip keeps the running dot visible without starting a transition');

    // Coalescing: a burst renders at most four times a second, latest wins.
    let flushes = 0;
    const flush = jobs._flush.bind(jobs);
    jobs._flush = () => { flushes++; flush(); };
    await wait(300);
    for (let i = 1; i <= 10; i++)
        service.publish({chip: {where: 'notch', text: `${i}`, icon: 'alarm-symbolic', label: `Burst ${i}`}});
    await wait(600);
    check(flushes <= 3 && jobs.chip._label.text === '10', `A burst of states renders the latest, coalesced: ${flushes}`);
    jobs._flush = flush;

    // Icon, text, ring, badge, tone, width.
    service.publish({chip: {where: 'notch', icon: 'alarm-symbolic', text: '18:42', ring: 0.25, badge: 3,
        tone: 'good', label: 'Focus, 18 minutes left'}});
    await wait(400);
    const chip = jobs.chip;
    check(chip._icon.visible && chip._label.text === '18:42' && chip._ring.visible && chip._ring.value === 0.25 &&
        chip._badge.visible && chip._badge.text === '3' && chip.button.has_style_class_name('tone-good') &&
        !chip._dots.visible, 'A chip shows its icon, text, ring, badge and tone');
    service.publish({chip: {where: 'notch', icon: 'alarm-symbolic', text: 'WWWWWWWWWWWW', label: 'Wide'}});
    await wait(400);
    check(chip.button.width <= 96 * scale && centred(), `A chip is never wider than 96 px: ${chip.button.width}`);
    service.publish({chip: {where: 'notch', icon: 'no-such-icon-symbolic', text: '12345678901234567890', label: 'Long'}});
    await wait(400);
    check(chip.button.accessible_name === 'Long' && chip._label.text === '12345678901…' && !jobs.error,
        `Chip text over 12 characters is cut with an ellipsis, not dropped: ${chip._label.text} ${jobs.error}`);
    check(!chip._icon.visible, 'A chip icon the theme lacks is left out, not drawn as a placeholder');
    service.publish({chip: {where: 'notch', ring: 'busy', label: 'Working'}});
    await wait(400);
    check(chip._ring.value === 'busy' && !!chip._ring.get_transition('rotation-angle-z'), 'A busy ring spins');

    // Invalid documents keep the last good one.
    service.publish('{"chip": {"where": "nowhere", "label": "x"}}');
    await wait(400);
    check(jobs.chip === chip && chip.button.accessible_name === 'Working' && /chip.where/.test(jobs.error),
        `An invalid state is dropped whole and the last good one stays: ${jobs.error}`);
    service.publish(JSON.stringify({chip: {where: 'notch', text: 'x', label: 'x'.repeat(17000)}}));
    await wait(400);
    check(chip.button.accessible_name === 'Working' && /larger/.test(jobs.error), 'An oversized state is dropped');

    // Hostile PropertiesChanged signals: wrong signatures, a State of the
    // wrong type, oversized values, floods of invalidations and stale replies.
    const working = () => jobs.chip === chip && chip.button.accessible_name === 'Working';
    const malformed = [
        ['(sa{ss}as)', [IFACE, {State: '{"chip":{"where":"notch","label":"Bad","text":"x"}}'}, []]],
        ['(sa{sv})', [IFACE, {State: new GLib.Variant('s', '{}')}]],
        ['(s)', [IFACE]],
        ['(sa{sv}aay)', [IFACE, {}, [new Uint8Array([83, 116])]]],
        ['(sa{sv}as)', [IFACE, {}, Array(10000).fill('Other')]],
        ['(sa{sv}as)', [IFACE, {State: new GLib.Variant('as', ['{}'])}, []]],
        ['(sa{sv}as)', [IFACE, {State: new GLib.Variant('v', new GLib.Variant('s', '{}'))}, []]],
        ['(sa{sv}as)', [IFACE, {State: new GLib.Variant('i', 5)}, []]],
    ];
    let threw = null;
    for (const [type, value] of malformed) {
        try {
            jobs._changed(new GLib.Variant(type, value));
        } catch (error) {
            threw = `${type}: ${error}`;
        }
        service.emitRaw(type, value);
    }
    await wait(500);
    check(!threw && working(), `PropertiesChanged with the wrong signature or State type is ignored: ${threw}`);
    check(/State must be a string/.test(jobs.error), `A State of the wrong type is reported: ${jobs.error}`);
    let flushed = 0;
    const realFlush = jobs._flush.bind(jobs);
    jobs._flush = () => { flushed++; realFlush(); };
    service.emitRaw('(sa{sv}as)', [IFACE, {State: new GLib.Variant('s', 'x'.repeat(1 << 20))}, []]);
    service.emitRaw('(sa{sv}as)', [IFACE, {State: new GLib.Variant('s', ' '.repeat(LIMITS_STATE + 1))}, []]);
    await wait(500);
    check(working() && !flushed && jobs._pending === null && /larger/.test(jobs.error),
        `An oversized State is refused before it is read or rendered: ${flushed} renders`);
    const realState = service.state;
    service.state = `{"chip":${' '.repeat(LIMITS_STATE)}{}}`;
    jobs.error = null;
    service.invalidate();
    await wait(600);
    check(working() && !flushed && /larger/.test(jobs.error), 'An oversized State from a Get is refused too');
    jobs._flush = realFlush;
    service.state = realState;
    const flood = {chip: {where: 'notch', icon: 'alarm-symbolic', text: 'flood', label: 'Flood'}};
    service.state = JSON.stringify(flood);
    const getsBefore = jobs.gets;
    for (let i = 0; i < 1000; i++)
        service.invalidate();
    check(await waitFor(() => jobs.chip?._label.text === 'flood', 4000) && jobs.gets - getsBefore >= 1 &&
        jobs.gets - getsBefore <= 6, `1000 invalidations make a handful of Gets: ${jobs.gets - getsBefore}`);
    await wait(600);
    check(jobs.gets - getsBefore <= 8, `…and no more trickle in afterwards: ${jobs.gets - getsBefore}`);
    // A Get answered after a newer value arrived by signal is out of date.
    await wait(300);
    const stale = JSON.stringify({chip: {where: 'notch', icon: 'alarm-symbolic', text: 'stale', label: 'Stale'}});
    service.state = stale;
    service.onGet = () => {
        service.onGet = null;
        service.publish({chip: {where: 'notch', icon: 'alarm-symbolic', text: 'fresh', label: 'Fresh'}});
        return stale;
    };
    service.invalidate();
    await wait(900);
    check(!service.onGet && jobs.chip?._label.text === 'fresh',
        `A Get reply older than a signalled value does not overwrite it: ${jobs.chip?._label.text}`);
    service.publish({chip: {where: 'notch', ring: 'busy', label: 'Working'}});
    await wait(400);

    await checkExtensionPanel(context, jobs, service, opened);
    const focusService = await checkExtensionOffers(context, {jobs, focus, service, opened, waitFor, away});

    // Order, moving between islands, reduced motion.
    focusService.publish({chip: {where: 'notch', icon: 'alarm-symbolic', text: '24:59', label: 'Focus'}});
    await wait(400);
    const slot = () => desktop._extSlot.get_children();
    check(slot().length === 2 && slot()[0] === jobs.chip.button && slot()[1] === focus.chip.button &&
        !desktop.power.extSlot.visible, 'A chip can move islands; chips follow the user’s order');
    grid._settings.set_strv('extensions', [FOCUS, JOBS]);
    await wait(300);
    check(slot()[0] === focus.chip.button && slot()[1] === jobs.chip.button && host.client(JOBS) === jobs,
        'Reordering the setting reorders the chips without restarting them');
    const animations = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    animations.set_boolean('enable-animations', false);
    service.publish({...panelState(), chip: {where: 'notch', dots: ['run', 'run'], label: 'Jobs'}});
    await wait(400);
    check(dots().length === 2 && dots().every(dot => dot.has_style_class_name('run')) && dotsAreStatic(),
        'Running dots stay fully visible and static with reduced motion enabled');
    animations.reset('enable-animations');

    // A real out-of-process extension: the demo script.
    writeManifest(DEMO, {name: 'Job dots demo'});
    const demo = Gio.Subprocess.new(['python3', `${GLib.getenv('NOTCHBOARD_TEST_REPO')}/tests/extension-demo.py`],
        Gio.SubprocessFlags.NONE);
    grid._settings.set_strv('extensions', [FOCUS, JOBS, DEMO]);
    const demoClient = () => host.client(DEMO);
    check(await waitFor(() => demoClient()?.chip?._dots.get_n_children() === 3, 5000),
        'The python demo extension shows its dots chip');
    demo.force_exit();
    check(await waitFor(() => !demoClient().chip && !demoClient().owner, 3000),
        'An extension process exiting removes its chip');

    // Service exit removes the chip from the notch.
    service.stop();
    check(await waitFor(() => !jobs.chip && !jobs.owner), 'A service that goes away takes its chip away');
    focusService.stop();
    check(await waitFor(() => !focus.owner && focus.chip?.button.accessible_name === 'TestFocus' &&
        desktop.power.extSlot.contains(focus.chip.button)), 'A stopped extension falls back to its idle chip');

    // Manifests are watched: deleting one removes the extension, writing it back restores it.
    manifestFile(FOCUS).delete(null);
    check(await waitFor(() => !host.client(FOCUS) && !desktop.power.extSlot.visible, 3000),
        'Deleting an enabled extension’s manifest removes it');
    writeManifest(FOCUS, {name: 'Renamed', surfaces: ['chip', 'offer'],
        'idle-chip': {where: 'corner', icon: 'alarm-symbolic'}});
    check(await waitFor(() => host.client(FOCUS)?.chip?.button.accessible_name === 'Renamed', 3000),
        'Writing the manifest back, edited, brings it back with the edit');
    grid._settings.set_strv('extensions', []);
    await wait(400);
    check(!desktop._extSlot.visible && !desktop.power.extSlot.visible && host.clients.length === 0 && centred(),
        'Disabling extensions removes everything they showed');
    await away();
}

// The hot reload part: an extension running across a runtime swap.
export async function startForReload(grid) {
    const service = new FakeExtension(JOBS);
    service.publish({chip: {where: 'notch', dots: ['run', 'good'], label: 'Jobs'},
        offer: {id: 'reload-offer', title: 'Before the reload', seconds: 30}});
    service.start();
    grid._settings.set_strv('extensions', [JOBS]);
    return service;
}
