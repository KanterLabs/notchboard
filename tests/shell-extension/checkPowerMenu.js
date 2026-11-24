import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

export async function checkPowerMenu({pointer, wait, check, grid, desktop, clickActor, capture}) {
    const center = Main.layoutManager.primaryMonitor;
    const movePointer = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(80);
    };
    check(!grid._settings.get_boolean('notch-hidden') && desktop.revealed && !desktop._edge.visible,
        'Island is shown at all times by default');
    await movePointer(center.x + center.width / 2, center.y + center.height / 2);
    desktop.toggleNotch();
    await wait(500);
    check(grid._settings.get_boolean('notch-hidden') && !desktop.notch.visible && desktop._edge.visible,
        'Hide toggle slides the island away');
    await movePointer(center.x + center.width / 2, center.y);
    await wait(400);
    check(desktop.notch.visible && desktop.revealed, 'Touching the top edge brings the hidden island back');
    const [notchX, notchY] = desktop.notch.get_transformed_position();
    await movePointer(notchX + desktop.notch.width / 2, notchY + 12);
    await wait(700);
    check(desktop.notch.visible && desktop.revealed, 'A revealed island stays while the pointer is on it');
    await movePointer(center.x + center.width / 2, center.y + center.height / 2);
    await wait(900);
    check(!desktop.notch.visible && !desktop.revealed, 'The island hides again once the pointer leaves');
    desktop.toggleNotch();
    await wait(500);
    check(!grid._settings.get_boolean('notch-hidden') && desktop.notch.visible && !desktop._edge.visible &&
        desktop.notch.translation_y === 0, 'Toggling again keeps the island shown');
    const power = desktop.power;
    const [powerX, powerY] = power.notch.get_transformed_position();
    check(power.notch.visible && power.revealed && !power._edge.visible &&
        powerX === center.x && Math.abs(powerY + power.notch.height - (center.y + center.height)) <= 1 &&
        power.notch.get_theme_node().get_background_color().to_string() === '#000000ff',
    `Power island fills the bottom-left corner: ${powerX},${powerY} ${power.notch.height}`);
    {
        const [up, side] = power._ears.ears;
        check(up.visible && side.visible && up.x === power.notch.x && up.y + up.height === power.notch.y &&
            side.x === power.notch.x + power.notch.width && side.y + side.height === power.notch.y + power.notch.height,
        'Ears curve the power island into the left and bottom edges');
    }
    desktop.toggleNotch();
    await wait(500);
    check(!power.notch.visible && !power.revealed && power._edge.visible &&
        [...power._ears.ears, ...desktop._ears.ears].every(ear => !ear.visible),
    'Hiding the island also slides the power island and both islands’ ears away');
    await movePointer(center.x + 20, center.y + center.height - 1);
    await wait(400);
    check(power.notch.visible && power.revealed && !desktop.revealed,
        'Touching the bottom-left edge brings back only the power island');
    await movePointer(center.x + center.width / 2, center.y + center.height / 2);
    await wait(900);
    check(!power.notch.visible && !power.revealed, 'The power island hides again once the pointer leaves');
    // Answer gnome-session's end-session request without signalling anything.
    const endSession = Main.endSessionDialog;
    const sessionSignals = [];
    endSession._getUpdateInfo = async () => ({});
    const realEmit = endSession._dbusImpl.emit_signal;
    endSession._dbusImpl.emit_signal = name => sessionSignals.push(name);
    let answered = 0;
    const invocation = {return_value: () => answered++};
    await endSession.OpenAsync([2, 0, 60, []], invocation);
    await wait(400);
    check(answered === 1 && power.confirming?.signal === 'ConfirmedReboot' && power.menu.isOpen &&
        power.notch.visible && power._confirm.visible && !endSession.visible,
    'A restart request reveals the hidden power island with its confirmation instead of GNOME’s dialog');
    power.menu.close();
    await wait(900);
    check(sessionSignals.join() === 'Canceled,Closed' && !power.confirming && !power.notch.visible,
        'Dismissing the confirmation cancels the restart and the island hides again');
    desktop.toggleNotch();
    await wait(500);
    check(power.notch.visible && power.revealed && power.notch.translation_y === 0,
        'Showing the island again brings the power island back');
    await clickActor(power.button);
    await wait(300);
    check(power.menu.isOpen && power._panel.visible && !power._confirm.visible &&
        power._tiles.power.visible === power._actions.can_power_off, 'Clicking the power island opens sound and power');
    await capture('power-menu');
    power.menu.close();
    await wait(250);
    sessionSignals.length = 0;
    await endSession.OpenAsync([1, 0, 60, []], invocation);
    await wait(1300);
    check(power.confirming?.signal === 'ConfirmedShutdown' && power._go.label === 'Shut Down' &&
        power._go.has_style_class_name('shutdown') && power._count.text === '59' &&
        power._confirmBody.text === 'Shutting down automatically in 59 s.',
    `Shut down counts down in the island: ${power._count.text} ${power._confirmBody.text}`);
    await capture('power-confirm');
    await clickActor(power._cancel);
    await wait(300);
    check(sessionSignals.join() === 'Canceled,Closed' && !power.confirming && !power.menu.isOpen,
        'Cancel answers gnome-session and folds the confirmation away');
    sessionSignals.length = 0;
    await endSession.OpenAsync([0, 0, 1, []], invocation);
    await wait(1500);
    check(sessionSignals.join() === 'ConfirmedLogout' && !power.confirming && !power.menu.isOpen,
        'An unanswered confirmation goes ahead when its countdown ends');
    endSession._dbusImpl.emit_signal = realEmit;
    delete endSession._getUpdateInfo;
    const osd = Main.osdWindowManager._osdWindows[0];
    Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: 'audio-volume-medium-symbolic'}), null, 0.4, 1);
    await wait(400);
    check(power._level.visible && !power._compact.visible && !osd.visible,
        'Volume keys stretch the power island instead of showing GNOME’s OSD');
    await wait(1800);
    check(!power._level.visible && power._compact.visible, 'The volume peek settles back into the pill');
    Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: 'display-brightness-symbolic'}), null, 0.4, 1);
    await wait(200);
    check(osd.visible && !power._level.visible, 'Other OSDs stay GNOME’s own');
    desktop.battery.setReading({percentage: 100, state: 4, timeToEmpty: 0, timeToFull: 0});
    await wait(100);
    const pillWidth = power.notch.width;
    check(!power._nowPlaying.visible && !power._mediaCard.visible,
        'With nothing playing the pill shows only the power icon, no volume');
    const realMedia = power._media;
    let plays = 0;
    const track = {status: 'Playing', trackTitle: 'Test Song', trackArtists: ['Test Artist'], trackCoverUrl: '',
        app: null, canGoNext: true, canGoPrevious: false, playPause: () => plays++, next() {}, previous() {}};
    power._media = {players: [track]};
    power._syncMedia();
    await wait(400);
    check(power._nowPlaying.visible && power._nowPlayingLabel.text === 'Test Song · Test Artist' &&
        power.notch.width > pillWidth, 'A playing track appears in the pill');
    await clickActor(power.button);
    await wait(300);
    check(power._mediaCard.visible && power._mediaTitle.text === 'Test Song' &&
        power._mediaPlay.child.icon_name === 'media-playback-pause-symbolic' && !power._mediaPrev.reactive,
    'The expanded island shows the track with playback controls');
    await capture('power-media');
    await clickActor(power._mediaPlay);
    check(plays === 1, 'Play/pause reaches the player');
    power.menu.close();
    track.status = 'Paused';
    power._syncMedia();
    await wait(400);
    check(!power._nowPlaying.visible && power._mediaCard.visible && Math.abs(power.notch.width - pillWidth) <= 1,
        `Pausing folds the track out of the pill but keeps it in the expanded island: playing=${power._nowPlaying.visible}, card=${power._mediaCard.visible}, width=${power.notch.width}, idle=${pillWidth}`);
    power._media = realMedia;
    power._syncMedia();
    Main.osdWindowManager.hideAll();
    return {center, power};
}
