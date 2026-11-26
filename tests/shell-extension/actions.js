// The real Notchboard Actions extension (a separate repository) as an
// out-of-process client: its own manifest, its --demo cycle, the host's
// chip, live card and panel. Skipped when that checkout is not present, as in
// CI. NOTCHBOARD_ACTIONS_DIR overrides the default sibling checkout.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const STEP = 4; // seconds per demo phase; the demo's cycle is eight phases

function actionsDir() {
    return GLib.getenv('NOTCHBOARD_ACTIONS_DIR') ||
        GLib.build_filenamev([GLib.getenv('NOTCHBOARD_TEST_REPO'), '..', 'notchboard-actions']);
}

function readLines(stream, into) {
    const data = new Gio.DataInputStream({base_stream: stream, close_base_stream: true});
    const next = () => data.read_line_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
        try {
            const [line] = source.read_line_finish_utf8(result);
            if (line === null)
                return;
            into.push(line);
            next();
        } catch (_) { /* process gone */ }
    });
    next();
}

const box = actor => {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return {x, y, width, height};
};
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export async function checkActions({grid, desktop, check, wait, clickActor, pointer, capture}) {
    const dir = actionsDir();
    if (!GLib.file_test(`${dir}/actions.py`, GLib.FileTest.EXISTS) ||
        !GLib.file_test(`${dir}/notchboard.json`, GLib.FileTest.EXISTS)) {
        check(true, `Notchboard Actions integration skipped: no checkout at ${dir}`);
        return;
    }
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
    const openUri = host.openUri;
    host.openUri = uri => opened.push(uri);
    const monitor = Main.layoutManager.primaryMonitor;
    const centred = () => Math.abs(desktop.notch.x + desktop.notch.width / 2 - (monitor.x + monitor.width / 2)) <= 1;

    // Install the extension's own manifest the way an installer would: <id>.json.
    const [, bytes] = Gio.File.new_for_path(`${dir}/notchboard.json`).load_contents(null);
    const manifest = JSON.parse(new TextDecoder().decode(bytes));
    const target = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), 'notchboard', 'extensions',
        `${manifest.id}.json`]));
    try {
        target.get_parent().make_directory_with_parents(null);
    } catch (_) { /* exists */ }
    target.replace_contents(bytes, null, false, Gio.FileCreateFlags.NONE, null);
    await away();
    const restWidth = desktop.notch.width;
    grid._settings.set_strv('extensions', [manifest.id]);
    await wait(300);
    const client = host.client(manifest.id);
    check(client && !client.chip && !client.owner, 'The Actions manifest, installed as <id>.json, is accepted');

    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
    launcher.setenv('NOTCHBOARD_ACTIONS_DEMO_STEP', String(STEP), true);
    launcher.setenv('PYTHONDONTWRITEBYTECODE', '1', true);
    launcher.set_cwd(dir);
    const log = [];
    const proc = launcher.spawnv(['python3', `${dir}/actions.py`, '--demo']);
    readLines(proc.get_stdout_pipe(), log);
    const received = id => log.filter(line => line.startsWith(`activate ${id} `))
        .map(line => JSON.parse(line.slice(`activate ${id} `.length)));
    const offerResults = kind => received('notchboard.offer').filter(value => value.id.startsWith(`${kind}:`))
        .map(value => value.result);
    try {
        // Dots: phase 0 of the demo is four runs, two running and two queued.
        check(await waitFor(() => client.chip?.button.mapped && client.chip._dots.get_n_children() > 0, 5000),
            'The Actions dots chip appears in the notch');
        const dots = () => client.chip._dots.get_children();
        const counted = () => (client.chip.button.accessible_name.match(/\d+/g) ?? []).reduce((a, n) => a + Number(n), 0);
        check(dots().length === 4 && counted() === 4 &&
            dots().filter(dot => dot.has_style_class_name('run')).length === 2 &&
            dots().filter(dot => dot.has_style_class_name('queued')).length === 2,
        `The chip has one dot per run: ${dots().length}, “${client.chip.button.accessible_name}”`);
        await wait(300);
        check(desktop.notch.width > restWidth && centred(), 'The notch grows and re-centres around the Actions chip');
        const chipBox = box(client.chip.button);
        check(![desktop._clockLabel, desktop._aiSlot, desktop.bell.button].some(actor =>
            actor.visible && overlaps(chipBox, box(actor))), 'The Actions chip overlaps neither the clock, the hosted indicator nor the bell');

        // Live cards: start (~1 phase in), failure (~11 s later), pass (~11 s after that).
        const card = host.card;
        const cardOf = kind => card.active && card.owner === client && card.offer.id.startsWith(`${kind}:`);
        check(await waitFor(() => cardOf('start'), 3 * STEP * 1000), 'A run starting shows a live card');
        await wait(500);
        const [cardX] = card.actor.get_transformed_position();
        check(typeof card.offer.progress === 'number' && card._track.visible && card._fill.scale_x > 0 &&
            card._fill.scale_x < 1 && card._title.text === 'Tests' && card._text.text === 'example · main · started',
        `The start card shows the run and its progress: ${card._title.text} / ${card._text.text} / ${card._fill.scale_x}`);
        check(cardX >= desktop.notch.x && cardX + card.actor.width <= desktop.notch.x + desktop.notch.width && centred(),
            'The start card sits inside the re-centred notch');
        await capture('actions-card-started');
        check(await waitFor(() => offerResults('start').includes('expired'), 8000) &&
            offerResults('start')[0] === 'shown', `The extension hears the start card shown, then expired: ${offerResults('start')}`);

        // Between cards: the dots at rest with a failure among them.
        check(await waitFor(() => !card.active && dots().some(dot => dot.has_style_class_name('low')), 3 * STEP * 1000),
            'A failed run turns its dot red');
        await capture('actions-dots');

        check(await waitFor(() => cardOf('low'), 15000), 'A failed run shows a live card');
        await wait(400);
        check(card.offer.tone === 'low' && card.offer.icon === 'dialog-error-symbolic' && card._art.visible &&
            card._art.has_style_class_name('tone-low') && card._title.text.endsWith(' failed') &&
            card._text.clutter_text.get_layout().is_ellipsized() &&
            box(card._title).x + box(card._title).width <= box(card.actor).x + box(card.actor).width,
        `The failure card is red and says "failed", with its long second line ellipsized inside the card: ${card._title.text}`);
        await capture('actions-card-failed');

        check(await waitFor(() => cardOf('good'), 25000), 'A run passing shows a live card');
        await wait(400);
        check(card.offer.tone === 'good' && card._art.has_style_class_name('tone-good') &&
            card._title.text.endsWith(' passed') &&
            /^\S+ · main · in \d+:\d\d$/.test(card._text.text), `The pass card is green: ${card._text.text}`);
        await capture('actions-card-passed');
        check(offerResults('low').join() === 'shown,expired' && offerResults('good')[0] === 'shown',
            `The extension hears every card’s fate: low ${offerResults('low')}, good ${offerResults('good')}`);

        // The panel: clicking the chip opens it (and puts the card away).
        await clickActor(client.chip.button);
        check(await waitFor(() => client.panel?.isOpen) && !card.active &&
            offerResults('good').at(-1) === 'dismissed', 'Clicking the chip opens the panel and puts the card away');
        check(await waitFor(() => received('notchboard.panel').join() === 'true', 2000),
            `The extension receives notchboard.panel true: ${received('notchboard.panel')}`);
        const panel = client.panel;
        const rowsOf = () => panel._elements.filter(element => element.actor.has_style_class_name('notchboard-ext-row'));
        const subtitles = () => rowsOf().map(row => row.actor.accessible_name).join('|');
        await wait(300);
        const nonGood = dots().filter(dot => !dot.has_style_class_name('good')).length;
        check(panel._title.text === 'Running actions' && rowsOf().length === nonGood && rowsOf().length >= 3,
            `The panel lists one row per active or failed run: ${rowsOf().length} rows, ${nonGood} dots`);
        // Open, the extension stops quantising its clock: elapsed times tick every second.
        const seen = new Set();
        for (let i = 0; i < 32; i++) {
            seen.add(subtitles());
            await wait(100);
        }
        check(seen.size >= 3, `With the panel open the extension updates every second: ${seen.size} states in 3.2 s`);
        const menu = panel.menu.actor;
        check(rowsOf().every(row => {
            const label = row.actor.get_child().get_children()[1].get_first_child();
            return box(label).x + box(label).width <= box(menu).x + box(menu).width;
        }) && rowsOf().some(row => row.actor.get_child().get_children()[1].get_first_child().clutter_text
            .get_layout().is_ellipsized()), 'Long repository and workflow names are ellipsized inside the panel');
        // Host stacking, logged for the report rather than asserted: the panel
        // should paint above the launchpad, as the bell's list does.
        const children = Main.uiGroup.get_children();
        console.log(`NOTCHBOARD_ACTIONS_STACKING ${JSON.stringify({panel: children.indexOf(menu),
            launcher: desktop.launcher ? children.indexOf(desktop.launcher) : null,
            launcherVisible: !!desktop.launcher?.visible, bell: children.indexOf(desktop.bell.menu.actor),
            panelBottom: box(menu).y + box(menu).height, launcherTop: desktop.launcher ? box(desktop.launcher).y : null})}`);
        await capture('actions-panel');

        // Refresh pill.
        const footer = panel._elements.at(-1).actor;
        const refresh = footer.get_children().filter(actor => actor instanceof St.Button).at(-1);
        check(refresh?.label === 'Refresh', `The footer ends with Refresh: ${refresh?.label}`);
        await clickActor(refresh);
        check(await waitFor(() => received('refresh').length === 1, 2000), 'The Refresh pill reaches the extension');
        // The demo's runs keep finishing, and a change in their number rebuilds
        // the panel, so the pill is looked up afresh, and once more if a
        // rebuild took it away mid-click.
        const pillNamed = label => client.panel?._elements.at(-1)?.actor.get_children()
            .find(actor => actor instanceof St.Button && actor.label === label) ?? null;
        if (footer.get_children().some(actor => actor.label === 'GitHub Actions')) {
            for (let attempt = 0; attempt < 2 && !received('github').length; attempt++) {
                if (!client.panel?.isOpen)
                    await clickActor(client.chip.button);
                const github = pillNamed('GitHub Actions');
                if (github)
                    await clickActor(github);
                await waitFor(() => received('github').length > 0, 1000);
            }
            check(opened.at(-1) === 'https://github.com/actions' && received('github').length === 1,
                'The GitHub Actions pill is opened by Notchboard and still delivered');
        }

        // Closing reports false; the extension then clears the failures it showed.
        if (panel.isOpen)
            panel.close();
        check(await waitFor(() => received('notchboard.panel').at(-1) === false, 2000),
            `The extension receives notchboard.panel false: ${received('notchboard.panel')}`);
        check(await waitFor(() => !dots().some(dot => dot.has_style_class_name('low')), 3000),
            'After the panel closes, the failures it showed lose their red dots');

        // Killing the proc removes the chip.
        proc.force_exit();
        check(await waitFor(() => !client.chip && !client.owner, 3000), 'Killing the Actions process removes its chip');
        await wait(400);
        check(centred() && Math.abs(desktop.notch.width - restWidth) <= 1, 'The notch goes back to its width and centre');
    } finally {
        proc.force_exit();
        host.openUri = openUri;
        grid._settings.set_strv('extensions', []);
        try {
            target.delete(null);
        } catch (_) { /* gone */ }
        await wait(300);
        await away();
    }
}
