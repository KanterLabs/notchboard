import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import St from 'gi://St';
import Gio from 'gi://Gio';
import {checkCodes} from './codes.js';

export async function checkNotifications({desktop, wait, check, capture, clickActor, pointer}) {
    const bell = desktop.bell;
    const rowsOf = () => bell._list.get_children().filter(actor => actor.has_style_class_name('notchboard-bell-row'));
    // Start from a known state: CI sessions begin with a system notification
    // (no display manager), so emulate one here and dismiss it like a user.
    Main.notify('Pre-existing notification', 'Present before the test started');
    await wait(100);
    for (const source of Main.messageTray.getSources())
        [...source.notifications].forEach(notification => notification.destroy());
    await wait(200);
    check(desktop.notch.contains(bell.button) && !bell._badge.visible &&
        bell._icon.gicon.get_file().query_exists(null),
    `Island shows a quiet bundled bell when nothing is missed: badge=${bell._badge.visible}/${bell._badge.text} icon=${bell._icon.gicon?.get_file?.()?.get_path()}`);
    const notifySource = new MessageTray.Source({title: 'Grid Notifications', iconName: 'dialog-information-symbolic'});
    Main.messageTray.add(notifySource);
    let activations = 0;
    const first = new MessageTray.Notification({source: notifySource, title: 'First ping',
        body: 'Hello <b>there</b> &amp; welcome', useBodyMarkup: true});
    first.connect('activated', () => activations++);
    const ringsBefore = bell._ringGeneration;
    notifySource.addNotification(first);
    await wait(60);
    check(Main.messageTray.queueCount === 0 && !Main.messageTray._notification,
        'Notifications no longer pop up as banners');
    check(bell._ringGeneration === ringsBefore + 1 && desktop.notch.has_style_class_name('alert'),
        'An arrival rings the bell and glows the island');
    check(bell._badge.visible && bell._badge.text === '1', 'Bell badge counts the missed notification');
    const [iconX] = bell._icon.get_transformed_position();
    const [badgeX] = bell._badge.get_transformed_position();
    check(badgeX >= iconX + bell._icon.width && bell.button.contains(bell._badge) &&
        badgeX + bell._badge.width <= desktop.notch.get_transformed_position()[0] + desktop.notch.width,
    'Badge sits beside the bell inside the island without covering it');
    await wait(20);
    const second = new MessageTray.Notification({source: notifySource, title: 'Second ping', body: 'Again'});
    notifySource.addNotification(second);
    await wait(60);
    check(bell._badge.text === '2', `Badge tracks every missed notification: ${bell._badge.text}`);
    await capture('bell-badge');
    await wait(1000);
    check(!desktop.notch.has_style_class_name('alert'), 'Island arrival glow fades out');
    await clickActor(bell.button);
    await wait(300);
    check(bell.menu.isOpen && !desktop.expanded,
        'Clicking the bell drops down the notification list with the drawer closed');
    let rows = rowsOf();
    check(rows.length === 2 && rows[0].accessible_name === 'Second ping: Again' &&
        rows[1].accessible_name === 'First ping: Hello there & welcome',
    `List shows plain-text notifications newest first: ${rows.map(row => row.accessible_name)}`);
    check(bell.unseen === 0 && !bell._badge.visible, 'Opening the list marks everything seen');
    await capture('bell-menu');
    const crowd = new MessageTray.Source({title: 'Grid Crowd'});
    Main.messageTray.add(crowd);
    for (let i = 0; i < 9; i++)
        crowd.addNotification(new MessageTray.Notification({source: crowd, title: `Crowd ${i}`, body: 'Filler'}));
    await wait(400);
    const bar = bell._scroll.get_children().find(child => child instanceof St.ScrollBar && child.height > child.width);
    const [barX] = bar.get_transformed_position();
    const rowRight = Math.max(...rowsOf().map(row => row.get_transformed_position()[0] + row.width));
    check(bar?.visible && bell._scroll.vscrollbar_visible && barX >= rowRight, `Notification scrollbar has its own lane beside the rows: bar=${barX} rows=${rowRight}`);
    await capture('bell-scroll');
    crowd.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
    await wait(300);
    await clickActor(rowsOf().find(row => row.accessible_name.startsWith('First ping')));
    await wait(300);
    check(activations === 1 && !bell.menu.isOpen && !notifySource.notifications.includes(first),
        'Clicking a notification activates it and closes the list');
    await clickActor(bell.button);
    await wait(300);
    await clickActor(rowsOf()[0].get_child().get_last_child());
    await wait(300);
    check(!Main.messageTray.getSources().includes(notifySource) && bell.menu.isOpen &&
        bell._list.get_children().some(actor => actor.text === 'No notifications'),
    'Dismissing the last notification leaves an empty list open');
    bell.menu.close();
    await wait(200);
    const notificationSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    notificationSettings.set_boolean('show-banners', false);
    await wait(60);
    const quietSource = new MessageTray.Source({title: 'Grid Quiet'});
    Main.messageTray.add(quietSource);
    const ringsQuiet = bell._ringGeneration;
    quietSource.addNotification(new MessageTray.Notification({source: quietSource, title: 'Quiet one'}));
    quietSource.addNotification(new MessageTray.Notification({source: quietSource, title: 'Kept',
        resident: true}));
    await wait(60);
    check(bell._icon.gicon.get_file().get_basename() === 'notchboard-bell-muted-symbolic.svg' &&
        bell._ringGeneration === ringsQuiet &&
        bell._badge.text === '2', 'Do Not Disturb mutes the bell but still counts notifications');
    notificationSettings.reset('show-banners');
    await clickActor(bell.button);
    await wait(300);
    await clickActor(bell._clear);
    await wait(300);
    check(quietSource.notifications.length === 1 && quietSource.notifications[0].title === 'Kept' &&
        rowsOf().length === 1, 'Clear all keeps resident notifications');
    bell.menu.close();
    quietSource.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
    await wait(200);
    const alertSource = new MessageTray.Source({title: 'Grid Critical'});
    Main.messageTray.add(alertSource);
    const critical = new MessageTray.Notification({source: alertSource, title: 'Battery low',
        urgency: MessageTray.Urgency.CRITICAL});
    const ringsCritical = bell._ringGeneration;
    alertSource.addNotification(critical);
    await wait(60);
    check((Main.messageTray._notification === critical || Main.messageTray._notificationQueue.includes(critical)) &&
        bell._ringGeneration === ringsCritical, 'Critical alerts still pop up as banners');
    alertSource.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
    await wait(600);
    await checkCodes({desktop, check, wait, clickActor, pointer, capture});
    return {bell};
}
