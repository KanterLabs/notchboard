import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {panelState} from './extensionPanel.js';
import {FakeExtension, FOCUS} from './extensionService.js';

export async function checkExtensionOffers({grid, desktop, check, wait, clickActor, pointer, capture},
    {jobs, focus, service, opened, waitFor, away}) {
    const monitor = Main.layoutManager.primaryMonitor;
    // Live card.
    await away();
    service.calls.length = 0;
    const height = desktop.notch.height;
    const card = desktop.extensions.card;
    const offer = extra => ({...panelState(), offer: {id: 'build-1', icon: 'object-select-symbolic', title: 'Build passed',
        text: 'main · 2m 14s', progress: 0.3, seconds: 4, tone: 'good', ...extra}});
    service.publish(offer());
    await wait(700);
    check(card.active && card.actor.mapped && desktop.notch.height > height && !desktop.expanded &&
        service.offers('shown').join() === 'build-1',
    'An offer expands the notch with a live card and is reported shown');
    const [cardX] = card.actor.get_transformed_position();
    check(cardX >= desktop.notch.x && cardX + card.actor.width <= desktop.notch.x + desktop.notch.width,
        'The live card sits inside the notch');
    await capture('extension-card');
    const remaining = card._remaining;
    service.publish(offer({text: 'main · deployed', progress: 0.8}));
    await wait(400);
    check(card.active && card._text.text === 'main · deployed' && card._fill.scale_x === 0.8 &&
        card._remaining < remaining && service.offers('shown').length === 1,
    'Republishing the same id updates the card in place without restarting its countdown');
    // The card closes in Shell before the service receives its D-Bus event.
    check(await waitFor(() => !card.active && service.offers('expired').join() === 'build-1', 6000),
        `The card expires and reports it: active=${card.active} remaining=${card._remaining} hover=${desktop.notch.hover}`);
    service.publish(offer({text: 'again'}));
    await wait(400);
    check(!card.active && service.offers().length === 2, 'An offer is shown once per id');
    service.publish(offer({id: 'build-2'}));
    await wait(400);
    check(!card.active && service.offers('suppressed').join() === 'build-2',
        'A second new offer within ten seconds is suppressed');
    jobs._lastShownAt = -Infinity;
    service.publish(offer({id: 'build-3', progress: 'busy', actions: [{id: 'open', label: 'Open'},
        {id: 'later', label: 'Later'}]}));
    await wait(700);
    check(card.active && !!card._fill.get_transition('translation-x') && card._buttons.get_n_children() === 2,
        'A busy card slides its bar and shows its buttons');
    await capture('extension-card-actions');
    await clickActor(card._buttons.get_first_child());
    check(!card.active && service.called('open').length === 1 && service.offers('dismissed').join() === 'build-3',
        'A card button delivers its id and puts the card away');
    jobs._lastShownAt = -Infinity;
    service.publish(offer({id: 'build-4', uri: 'https://ci.example/4'}));
    await wait(600);
    await clickActor(card._content);
    check(!card.active && opened.at(-1) === 'https://ci.example/4' && service.offers('opened').join() === 'build-4',
        'Clicking a card with an address opens it');
    jobs._lastShownAt = -Infinity;
    service.publish(offer({id: 'build-5', seconds: 30}));
    await wait(500);
    check(card.active, 'A fresh offer shows');
    service.publish(panelState());
    await wait(500);
    check(!card.active && service.called('notchboard.offer').filter(value => value.id === 'build-5').length === 1,
        'Removing the offer withdraws the card without a result');

    // Another extension's offer replaces this one.
    const focusService = new FakeExtension(FOCUS);
    focusService.publish({chip: {where: 'corner', icon: 'alarm-symbolic', text: '25:00', label: 'Focus'}});
    focusService.start();
    check(await waitFor(() => focus.owner && focus.chip?.button.accessible_name === 'Focus' && !focus.chip.button.reactive),
        'A running extension’s chip replaces its idle chip');
    jobs._lastShownAt = -Infinity;
    service.publish(offer({id: 'build-6', seconds: 30}));
    await wait(500);
    focusService.publish({chip: {where: 'corner', icon: 'alarm-symbolic', text: '25:00', label: 'Focus'},
        offer: {id: 'break', title: 'Time for a break', seconds: 30}});
    await wait(500);
    check(card.active && card.owner === focus && service.offers('replaced').join() === 'build-6' &&
        focusService.offers('shown').join() === 'break', 'A newer offer replaces an older one');

    // A sign-in code wins over a card.
    const source = new MessageTray.Source({title: 'Mail', iconName: 'mail-unread-symbolic'});
    Main.messageTray.add(source);
    source.addNotification(new MessageTray.Notification({source, title: 'Sign-in', body: 'Your verification code is 135790.'}));
    await wait(500);
    check(desktop.codePrompt.active && !card.active && focusService.offers('replaced').join() === 'break',
        'A verification code replaces an extension card');
    jobs._lastShownAt = -Infinity;
    service.publish(offer({id: 'build-7'}));
    await wait(400);
    check(!card.active && service.offers('suppressed').includes('build-7'), 'An offer is suppressed while Copy code shows');
    source.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
    await wait(400);

    // Suppressed while a menu, the map or search is open, or the islands are hidden, or under DND.
    const suppressedWhile = async (label, setup, teardown) => {
        jobs._lastShownAt = -Infinity;
        await setup();
        await wait(300);
        const id = `while-${label}`;
        service.publish(offer({id}));
        await wait(400);
        const ok = !card.active && service.offers('suppressed').includes(id);
        await teardown();
        await wait(400);
        check(ok, `Offers are suppressed while ${label}`);
    };
    await suppressedWhile('a menu is open', () => desktop.bell.toggle(), () => desktop.bell.menu.close());
    await suppressedWhile('an extension panel is open', () => jobs.panel.toggle(), () => jobs.panel.close());
    await suppressedWhile('the map is open', () => grid.toggleGrid(), () => grid._hideMap(true));
    await suppressedWhile('the islands are hidden', () => desktop.toggleNotch(), () => desktop.toggleNotch());
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    await suppressedWhile('Do Not Disturb is on', () => notifications.set_boolean('show-banners', false),
        () => notifications.reset('show-banners'));
    jobs._lastShownAt = -Infinity;
    service.publish(offer({id: 'map', seconds: 30}));
    await wait(500);
    grid.toggleGrid();
    await wait(200);
    check(!card.active && service.offers('dismissed').includes('map'), 'Opening the map puts a card away');
    grid._hideMap(true);
    await wait(300);
    for (const [label, menu] of [['power', desktop.power.menu], ['AirPods', desktop.airpods.menu]]) {
        jobs._lastShownAt = -Infinity;
        const id = `menu-${label}`;
        service.publish(offer({id, seconds: 30}));
        await wait(500);
        const shown = card.active && card.offer.id === id;
        menu.open();
        await wait(300);
        check(shown && menu.isOpen && !card.active && service.offers('dismissed').includes(id),
            `Opening the ${label} menu puts a card away: shown=${shown} open=${menu.isOpen} active=${card.active}`);
        menu.close();
        await wait(300);
    }

    // Hidden islands: chips go with the notch and come back on a peek.
    desktop.toggleNotch();
    await wait(500);
    check(!jobs.chip.button.mapped && !focus.chip.button.mapped, 'Chips hide with their islands');
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), monitor.x + monitor.width / 2, monitor.y);
    await wait(500);
    check(jobs.chip.button.mapped, 'Chips come back with a peek');
    await away();
    desktop.toggleNotch();
    await wait(500);

    // Locked: nothing shown, nothing delivered.
    jobs._lastShownAt = -Infinity;
    service.publish(offer({id: 'before-lock', seconds: 30}));
    await wait(500);
    const locked = Main.sessionMode.isLocked;
    try {
        Main.sessionMode.isLocked = true;
        desktop.sync();
        await wait(300);
        check(!card.active && !desktop.notch.visible && service.offers('dismissed').includes('before-lock'),
            'Locking puts the card away with the notch');
        jobs._lastShownAt = -Infinity;
        service.publish(offer({id: 'locked'}));
        await wait(400);
        const before = service.calls.length;
        jobs.activate('job-1', null, 'https://ci.example/locked');
        jobs.chip.button.emit('clicked', 1);
        await wait(200);
        check(!card.active && service.offers('suppressed').includes('locked') &&
            !service.calls.slice(before).length && !opened.includes('https://ci.example/locked') && !jobs.panel.isOpen,
        'While locked no offer shows and no action is delivered');
    } finally {
        Main.sessionMode.isLocked = locked;
        desktop.sync();
    }
    await wait(500);
    return focusService;
}
