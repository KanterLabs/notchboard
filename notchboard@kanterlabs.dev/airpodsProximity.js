import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SCAN_MS = 8000;

// Apple's proximity-pairing broadcast (manufacturer 0x004C, type 0x07) carries
// each part's charge in 10% steps; 15 means that part is not reporting.
export function decodeProximity(bytes) {
    if (!bytes || bytes.length < 8 || bytes[0] !== 0x07)
        return null;
    const level = nibble => nibble <= 10 ? nibble * 10 : -1;
    const flip = ((bytes[5] >> 4) & 0x02) === 0;
    const high = bytes[6] >> 4, low = bytes[6] & 0x0f;
    const charge = bytes[7] >> 4;
    return {
        model: bytes[3] << 8 | bytes[4],
        left: level(flip ? high : low),
        right: level(flip ? low : high),
        case: level(bytes[7] & 0x0f),
        chargingLeft: !!(charge & (flip ? 0x02 : 0x01)),
        chargingRight: !!(charge & (flip ? 0x01 : 0x02)),
        chargingCase: !!(charge & 0x04),
    };
}

function dbusCall(bus, path, iface, method, args = null) {
    return new Promise((resolve, reject) => bus.call('org.bluez', path, iface, method, args, null,
        Gio.DBusCallFlags.NONE, -1, null, (connection, result) => {
            try {
                resolve(connection.call_finish(result));
            } catch (error) {
                reject(error);
            }
        }));
}

// Some AirPods (AirPods 4 here) never send battery over EarPort's connection,
// so a short LE scan reads their own broadcast instead.
export class ProximityScanner {
    async scan(model) {
        const bus = Gio.DBus.system;
        const objects = async () => (await dbusCall(bus, '/', 'org.freedesktop.DBus.ObjectManager',
            'GetManagedObjects')).recursiveUnpack()[0];
        const adapter = Object.entries(await objects())
            .find(([, ifaces]) => ifaces['org.bluez.Adapter1']?.Powered)?.[0];
        if (!adapter)
            return null;
        await dbusCall(bus, adapter, 'org.bluez.Adapter1', 'SetDiscoveryFilter',
            new GLib.Variant('(a{sv})', [{Transport: new GLib.Variant('s', 'le'),
                DuplicateData: new GLib.Variant('b', true)}]));
        await dbusCall(bus, adapter, 'org.bluez.Adapter1', 'StartDiscovery');
        // BlueZ forgets RSSI once discovery stops, so read while scanning and
        // stop as soon as the AirPods have been heard.
        let best = null;
        try {
            for (let elapsed = 0; elapsed < SCAN_MS && !best; elapsed += 1000) {
                await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                    resolve();
                    return GLib.SOURCE_REMOVE;
                }));
                for (const ifaces of Object.values(await objects())) {
                    const device = ifaces['org.bluez.Device1'];
                    const reading = decodeProximity(device?.ManufacturerData?.[0x004c]);
                    if (!reading || (model && reading.model !== model))
                        continue;
                    if (!best || (device.RSSI ?? -127) > best.rssi)
                        best = {...reading, rssi: device.RSSI ?? -127};
                }
            }
        } finally {
            await dbusCall(bus, adapter, 'org.bluez.Adapter1', 'StopDiscovery').catch(() => {});
        }
        return best;
    }
}
