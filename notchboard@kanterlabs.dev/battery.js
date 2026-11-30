import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

const INTERFACE = `<node><interface name="org.freedesktop.UPower.Device">
  <property name="IsPresent" type="b" access="read"/>
  <property name="Type" type="u" access="read"/>
  <property name="Percentage" type="d" access="read"/>
  <property name="State" type="u" access="read"/>
  <property name="TimeToEmpty" type="x" access="read"/>
  <property name="TimeToFull" type="x" access="read"/>
</interface></node>`;
// UPower device states and the battery device type.
const UNKNOWN = 0, CHARGING = 1, FULL = 4, PENDING_CHARGE = 5;
const BATTERY = 2;
const LOW = 20;

function duration(seconds) {
    const minutes = Math.round(seconds / 60);
    if (minutes < 60)
        return `${minutes} min`;
    const hours = Math.floor(minutes / 60), rest = minutes % 60;
    return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

// The laptop's charge from UPower, for the power menu's label and the bar in
// the corner island's glance, coloured like iPhone's battery: white, green on
// power, red when low.
export class Battery {
    constructor(desktop) {
        this._desktop = desktop;
        this.reading = null;
        this.tone = '';
        this.label = new St.Label({style_class: 'notchboard-notch-label', visible: false,
            y_align: Clutter.ActorAlign.CENTER});
        const info = Gio.DBusNodeInfo.new_for_xml(INTERFACE).interfaces[0];
        this._cancellable = new Gio.Cancellable();
        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, info,
            'org.freedesktop.UPower', '/org/freedesktop/UPower/devices/DisplayDevice', info.name,
            this._cancellable, (_source, result) => {
                try {
                    this._proxy = Gio.DBusProxy.new_for_bus_finish(result);
                } catch (error) {
                    if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.error(`[Notchboard] battery: ${error.message}`);
                    return;
                }
                this._proxy.connectObject('g-properties-changed', () => this._read(), this);
                this._read();
            });
    }

    _read() {
        const get = name => this._proxy?.get_cached_property(name)?.unpack();
        if (!get('IsPresent') || get('Type') !== BATTERY) {
            this.setReading(null);
            return;
        }
        this.setReading({percentage: get('Percentage') ?? 0, state: get('State') ?? 0,
            timeToEmpty: get('TimeToEmpty') ?? 0, timeToFull: get('TimeToFull') ?? 0});
    }

    setReading(reading) {
        if (this._destroyed)
            return;
        this.reading = reading;
        this.label.visible = !!reading;
        if (!reading)
            return;
        const percent = Math.round(reading.percentage);
        const powered = [CHARGING, FULL, PENDING_CHARGE].includes(reading.state);
        // Plugging in or out, between known readings. Unknown states, which
        // some batteries report for a moment, change nothing.
        let change = '';
        if (reading.state !== UNKNOWN) {
            if (this._powered !== undefined && powered !== this._powered)
                change = powered ? 'plugged' : 'unplugged';
            this._powered = powered;
        }
        this.tone = powered ? 'charging' : percent <= LOW ? 'low' : '';
        const estimate = this.estimate();
        const time = estimate ? ` · ${estimate}` : '';
        this.label.text = `${this.status()} ${percent}%${time}`;
        this._desktop.power?.batteryChanged(change);
    }

    // What the power supply is doing, in a word or two.
    status() {
        const state = this.reading?.state;
        return state === CHARGING ? 'Charging' : [FULL, PENDING_CHARGE].includes(state) ? 'Plugged in' : 'Battery';
    }

    // Time until empty, or until full while charging; empty until UPower has
    // an estimate, and on power once charged.
    estimate() {
        const reading = this.reading;
        if (reading?.state === CHARGING && reading.timeToFull > 0)
            return `${duration(reading.timeToFull)} to full`;
        if (reading && ![CHARGING, FULL, PENDING_CHARGE].includes(reading.state) && reading.timeToEmpty > 0)
            return `${duration(reading.timeToEmpty)} left`;
        return '';
    }

    // GNOME's own battery icon for the reading, as the top bar would show it.
    iconName() {
        const {percentage, state} = this.reading ?? {};
        if (state === FULL)
            return 'battery-level-100-charged-symbolic';
        const level = 10 * Math.floor(Math.max(0, Math.min(100, percentage ?? 0)) / 10);
        return `battery-level-${level}${state === CHARGING ? '-charging' : ''}-symbolic`;
    }

    destroy() {
        this._destroyed = true;
        this._cancellable.cancel();
        this._proxy?.disconnectObject(this);
        this._proxy = null;
        this.label.destroy();
    }
}
