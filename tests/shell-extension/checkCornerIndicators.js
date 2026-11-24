import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export async function checkCornerIndicators({desktop, wait, power, check, capture, center, clickActor}) {
    const battery = desktop.battery;
    battery.setReading({percentage: 50, state: 2, timeToEmpty: 5400, timeToFull: 0});
    await wait(150);
    const [, trackY] = battery.track.get_transformed_position();
    const [, islandY] = power.notch.get_transformed_position();
    check(battery.track.visible && power.notch.get_last_child() === battery.track &&
        !desktop.notch.contains(battery.track) && power.menu.actor.contains(battery.label) &&
        Math.abs(battery.fill.get_transformed_size()[0] - battery.track.get_transformed_size()[0] / 2) <= 1 &&
        battery.track.width >= power.notch.width - 40 &&
        trackY + battery.track.height <= islandY + power.notch.height &&
        battery.label.text === 'Battery 50% · 1 h 30 min left',
    `Battery line spans only the lower island at its charge: ${battery.fill.width}/${battery.track.width}/${power.notch.width} ${battery.label.text}`);
    await capture('battery-line');
    battery.setReading({percentage: 15, state: 2, timeToEmpty: 1200, timeToFull: 0});
    await wait(100);
    check(battery.fill.has_style_class_name('low') &&
        Math.abs(battery.fill.get_transformed_size()[0] - battery.track.get_transformed_size()[0] * 0.15) <= 1,
        `Battery line turns red when low: ${battery.fill.get_style_class_name()} ${battery.fill.width}/${battery.track.width}`);
    battery.setReading({percentage: 60, state: 1, timeToEmpty: 0, timeToFull: 1800});
    await wait(100);
    check(battery.fill.has_style_class_name('charging') && battery.label.text === 'Charging 60% · 30 min to full',
        'Battery line turns green while charging');
    battery.setReading(null);
    check(!battery.track.visible && !battery.label.visible, 'No battery line without a laptop battery');
    battery._read();
    const pods = desktop.airpods;
    check(!pods.button.visible && !pods.connected, 'AirPods stay out of the island while EarPort is absent');
    let scans = 0, scanModel = null;
    // Never scan the real Bluetooth adapter from the isolated session.
    pods._scanner = {scan: async model => {
        scans++;
        scanModel = model;
        return {model, left: 70, right: 60, case: -1, chargingLeft: false, chargingRight: false,
            chargingCase: false, rssi: -60};
    }};
    const podTypes = {Connected: 'b', DeviceName: 's', DisplayName: 's', DeviceModel: 's', IsHeadphones: 'b',
        SupportsANC: 'b', SupportsAdaptive: 'b', BatteryLeft: 'i', BatteryRight: 'i', BatteryCase: 'i',
        ChargingLeft: 'b', ChargingRight: 'b', ChargingCase: 'b', NoiseControlMode: 's',
        ConversationalAwareness: 'b', LeftInEar: 'b', RightInEar: 'b'};
    const podState = {Connected: true, DeviceName: 'Test AirPods', DisplayName: '',
        DeviceModel: 'AirPods 4th Gen (ANC)', IsHeadphones: false, SupportsANC: true, SupportsAdaptive: true,
        BatteryLeft: -1, BatteryRight: -1, BatteryCase: -1, ChargingLeft: false, ChargingRight: false,
        ChargingCase: false, NoiseControlMode: 'anc', ConversationalAwareness: false,
        LeftInEar: false, RightInEar: false};
    const modeCalls = [];
    const podImpl = {
        SetNoiseControlMode: mode => {
            modeCalls.push(mode);
            setPod('NoiseControlMode', mode);
        },
        SetConversationalAwareness: enabled => setPod('ConversationalAwareness', enabled),
    };
    for (const key of Object.keys(podTypes))
        Object.defineProperty(podImpl, key, {get: () => podState[key]});
    const podXml = `<node><interface name="io.github.anoryth.EarPort1">${
        Object.entries(podTypes).map(([key, type]) => `<property name="${key}" type="${type}" access="read"/>`).join('')
    }<method name="SetNoiseControlMode"><arg type="s" name="mode" direction="in"/></method>
    <method name="SetConversationalAwareness"><arg type="b" name="enabled" direction="in"/></method>
    </interface></node>`;
    const exportedPods = Gio.DBusExportedObject.wrapJSObject(podXml, podImpl);
    const setPod = (key, value) => {
        podState[key] = value;
        exportedPods.emit_property_changed(key, new GLib.Variant(podTypes[key], value));
        exportedPods.flush();
    };
    exportedPods.export(Gio.DBus.session, '/io/github/anoryth/EarPort');
    const podOwner = Gio.bus_own_name_on_connection(Gio.DBus.session, 'io.github.anoryth.EarPort',
        Gio.BusNameOwnerFlags.NONE, null, null);
    await wait(700);
    check(pods.button.visible && pods.connected && power.notch.contains(pods.button) &&
        !desktop.notch.contains(pods.button),
        'AirPods appear only in the lower island when EarPort reports a connection');
    check(scans === 1 && scanModel === 0x1B20 && pods._label.text === '60%' && pods._source.visible,
        `Missing EarPort battery falls back to the AirPods broadcast: ${scans} ${scanModel} ${pods._label.text}`);
    const chrome = pods._peek.get_parent().get_children();
    const [peekX, peekY] = pods._peek.get_transformed_position();
    check(pods._peek.visible && pods._peek.get_parent() === power.notch.get_parent() &&
        chrome.indexOf(pods._peek) > chrome.indexOf(power.notch) && peekX === center.x + 6 &&
        peekY > center.y + center.height / 2,
        'Connecting shows the AirPods card over the lower island');
    await wait(400);
    await capture('airpods-peek');
    await wait(3400);
    check(!pods._peek.visible, 'The connect card goes away after a few seconds');
    setPod('BatteryLeft', 15);
    setPod('BatteryRight', 40);
    setPod('LeftInEar', true);
    await wait(250);
    check(pods._label.text === '15%' && pods._label.has_style_class_name('low') && !pods._source.visible,
        `Exact EarPort battery wins and low battery turns red: ${pods._label.text}`);
    setPod('BatteryLeft', 82);
    setPod('BatteryRight', 79);
    setPod('BatteryCase', 54);
    setPod('ChargingCase', true);
    setPod('RightInEar', true);
    await wait(250);
    check(pods._label.text === '79%' && !pods._label.has_style_class_name('low'),
        'Island shows the lowest bud in use');
    await clickActor(pods.button);
    await wait(300);
    check(pods.menu.isOpen && !desktop.expanded && pods._cells.left.value.text === '82' &&
        pods._cells.case.caption.text === 'Case ⚡' && pods._status.text === 'Connected · both in ear',
    'Clicking the AirPods opens battery details for each part');
    await capture('airpods-menu');
    await clickActor(pods._modeButtons.transparency);
    await wait(300);
    check(modeCalls.at(-1) === 'transparency' && pods._modeButtons.transparency.has_style_pseudo_class('checked') &&
        !pods._modeButtons.anc.has_style_pseudo_class('checked'), 'Noise control buttons change the AirPods mode');
    await clickActor(pods._awareness);
    await wait(300);
    check(podState.ConversationalAwareness && pods._switch.state, 'Conversation Awareness toggles from the island');
    pods.menu.close();
    await wait(200);
    // The full lower island for the README: AirPods, a playing track, battery.
    const realSource = power._media;
    power._media = {players: [{status: 'Playing', trackTitle: 'Midnight City', trackArtists: ['M83'],
        trackCoverUrl: '', app: null, canGoNext: true, canGoPrevious: true,
        playPause() {}, next() {}, previous() {}}]};
    power._syncMedia();
    await wait(500);
    check(power._nowPlaying.visible && power.notch.contains(pods.button),
        'The lower island shows AirPods and the playing track together');
    await capture('power-island');
    // The isolated session can't restart or power off; show the tiles a laptop has.
    power._tiles.restart.show();
    power._tiles.power.show();
    await clickActor(power.button);
    await wait(400);
    await capture('power-expanded');
    power.menu.close();
    power._syncActions();
    power._media = realSource;
    power._syncMedia();
    await wait(300);
    setPod('Connected', false);
    await wait(250);
    check(!pods.button.visible && !pods.connected, 'AirPods leave the island when disconnected');
    Gio.bus_unown_name(podOwner);
    exportedPods.unexport();
    await wait(200);
}
