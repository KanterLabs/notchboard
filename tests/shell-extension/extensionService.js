import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const IFACE = 'dev.kanterlabs.Notchboard.Extension1';
const XML = `<node><interface name="${IFACE}">
  <property name="State" type="s" access="read"/>
  <method name="Activate"><arg type="s" name="id" direction="in"/><arg type="s" name="value" direction="in"/></method>
</interface></node>`;

export const JOBS = 'dev.kanterlabs.TestJobs';
export const FOCUS = 'dev.kanterlabs.TestFocus';

// An extension service inside the test Shell, like the fake EarPort.
export class FakeExtension {
    constructor(name) {
        this.name = name;
        this.path = `/${name.replaceAll('.', '/')}`;
        this.calls = [];
        this.state = '{}';
        const impl = {Activate: (id, value) => { this.calls.push([id, JSON.parse(value)]); }};
        // `onGet`, when set, answers the next Get itself.
        Object.defineProperty(impl, 'State', {get: () => this.onGet ? this.onGet() : this.state});
        this._exported = Gio.DBusExportedObject.wrapJSObject(XML, impl);
    }

    start() {
        this._exported.export(Gio.DBus.session, this.path);
        this._owner = Gio.bus_own_name_on_connection(Gio.DBus.session, this.name,
            Gio.BusNameOwnerFlags.NONE, null, null);
    }

    publish(document) {
        this.state = typeof document === 'string' ? document : JSON.stringify(document);
        if (this._owner) {
            this._exported.emit_property_changed('State', new GLib.Variant('s', this.state));
            this._exported.flush();
        }
    }

    // A PropertiesChanged of any shape, as a misbehaving service might send.
    emitRaw(type, value) {
        Gio.DBus.session.emit_signal(null, this.path, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
            new GLib.Variant(type, value));
    }

    invalidate() {
        this.emitRaw('(sa{sv}as)', [IFACE, {}, ['State']]);
    }

    stop() {
        if (!this._owner)
            return;
        Gio.bus_unown_name(this._owner);
        this._owner = 0;
        this._exported.unexport();
    }

    called(id) {
        return this.calls.filter(([name]) => name === id).map(([, value]) => value);
    }

    offers(result) {
        return this.called('notchboard.offer').filter(value => !result || value.result === result).map(value => value.id);
    }
}

const manifestDir = () => Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), 'notchboard', 'extensions']));
export const manifestFile = id => manifestDir().get_child(`${id}.json`);

export function writeManifest(id, extra = {}) {
    const dir = manifestDir();
    try {
        dir.make_directory_with_parents(null);
    } catch (_) { /* exists */ }
    const manifest = {id, name: id.split('.').at(-1), 'bus-name': id, 'object-path': `/${id.replaceAll('.', '/')}`,
        surfaces: ['chip', 'panel', 'offer', 'actions'], ...extra};
    dir.get_child(`${id}.json`).replace_contents(JSON.stringify(manifest), null, false,
        Gio.FileCreateFlags.NONE, null);
}
