import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const LOGOUT_INHIBIT = 1;

// gnome-session's end-session dialog types this island answers itself; update
// and upgrade restarts keep GNOME's dialog with its install checkbox.
const CONFIRM = {
    0: {title: 'Log out?', verb: 'Log Out', signal: 'ConfirmedLogout', style: 'logout', rgb: [0.78, 0.78, 0.8]},
    1: {title: 'Shut down?', verb: 'Shut Down', signal: 'ConfirmedShutdown', style: 'shutdown', rgb: [1, 0.23, 0.19]},
    2: {title: 'Restart?', verb: 'Restart', signal: 'ConfirmedReboot', style: 'restart', rgb: [0.04, 0.52, 1]},
};

function sessionCall(path, method) {
    return new Promise((resolve, reject) => Gio.DBus.session.call('org.gnome.SessionManager', path,
        'org.gnome.SessionManager.Inhibitor', method, null, null, Gio.DBusCallFlags.NONE, 2000, null,
        (connection, result) => {
            try {
                resolve(connection.call_finish(result).deepUnpack()[0]);
            } catch (error) {
                reject(error);
            }
        }));
}
// End-session confirmation and GNOME dialog integration.
export const powerSession = {
    _buildConfirm() {
        this._confirm = new St.BoxLayout({vertical: true, style_class: 'notchboard-bell-panel notchboard-power-panel',
            visible: false});
        const top = new St.BoxLayout({style_class: 'notchboard-power-confirm'});
        const holder = new St.Widget({layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER});
        this._ring = new St.DrawingArea({width: 54, height: 54});
        this._ring.connect('repaint', () => this._paintRing());
        this._count = new St.Label({style_class: 'notchboard-power-count', x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER});
        holder.add_child(this._ring);
        holder.add_child(this._count);
        top.add_child(holder);
        const titles = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        this._confirmTitle = new St.Label({style_class: 'notchboard-power-confirm-title'});
        this._confirmBody = new St.Label({style_class: 'notchboard-power-confirm-body'});
        this._confirmBody.clutter_text.line_wrap = true;
        titles.add_child(this._confirmTitle);
        titles.add_child(this._confirmBody);
        top.add_child(titles);
        this._confirm.add_child(top);
        const choices = new St.BoxLayout({style_class: 'notchboard-power-choices'});
        choices.layout_manager.homogeneous = true;
        this._cancel = new St.Button({label: 'Cancel', style_class: 'notchboard-power-choice', can_focus: true,
            x_expand: true});
        this._cancel.connect('clicked', () => this._answer(null));
        this._go = new St.Button({style_class: 'notchboard-power-choice', can_focus: true, x_expand: true});
        this._go.connect('clicked', () => this._answer(this.confirming?.signal));
        choices.add_child(this._cancel);
        choices.add_child(this._go);
        this._confirm.add_child(choices);
        this.menu.box.add_child(this._confirm);
    },

    _showView(confirm) {
        this._panel.visible = !confirm;
        this._confirm.visible = confirm;
    },

    // Replace GNOME's centre-screen volume OSD and end-session dialog with the
    // island. Both stay GNOME's own when the island cannot be seen.
    _patchShell() {
        const osd = Main.osdWindowManager;
        const handle = (original, args, icon) => {
            const names = icon instanceof Gio.ThemedIcon ? icon.get_names() : [];
            if (names.some(name => name.startsWith('audio-volume')) && this.peekVolume())
                return;
            original.apply(osd, args);
        };
        const showAll = osd.showAll, showOne = osd.showOne;
        osd.showAll = (...args) => handle(showAll, args, args[0]);
        osd.showOne = (...args) => handle(showOne, args, args[1]);
        this._osd = osd;
        const dialog = Main.endSessionDialog;
        if (!dialog)
            return;
        const open = dialog.OpenAsync, close = dialog.Close;
        dialog.OpenAsync = async (parameters, invocation) => {
            const [type, , seconds, inhibitors] = parameters;
            if (this._destroyed || !(type in CONFIRM) || Main.sessionMode.isLocked || await this._updatePending(dialog)) {
                this.menu.close();
                return open.call(dialog, parameters, invocation);
            }
            invocation.return_value(null);
            this.openConfirm(type, seconds, inhibitors);
        };
        dialog.Close = (...args) => {
            if (!this.confirming)
                return close.apply(dialog, args);
            this._stopCountdown();
            this.confirming = null;
            this.menu.close();
            return undefined;
        };
        this._dialog = dialog;
    },

    async _updatePending(dialog) {
        if (!dialog._pkOfflineProxy)
            return false;
        try {
            const info = await dialog._getUpdateInfo();
            return !!(info.UpdateTriggered || info.UpgradeTriggered || info.UpdatePrepared);
        } catch (_) {
            return false;
        }
    },

    _unpatchShell() {
        if (this._osd) {
            delete this._osd.showAll;
            delete this._osd.showOne;
        }
        if (this._dialog) {
            delete this._dialog.OpenAsync;
            delete this._dialog.Close;
        }
        this._osd = this._dialog = null;
    },

    _run(action) {
        this.menu.close();
        try {
            action();
        } catch (error) {
            console.error(`[Notchboard] power: ${error.message}`);
        }
    },

    // gnome-session answers with an end-session request, shown by openConfirm.
    _request(action) {
        try {
            action();
        } catch (error) {
            console.error(`[Notchboard] power: ${error.message}`);
            this.menu.close();
        }
    },

    openConfirm(type, seconds, inhibitors = []) {
        const kind = CONFIRM[type];
        this._desktop.airpods.menu.close();
        this._desktop.extensions?.closePanels();
        this._stopCountdown();
        this.confirming = {...kind, seconds, started: GLib.get_monotonic_time(), busy: inhibitors.length > 0};
        this._confirmTitle.text = kind.title;
        this._go.label = kind.verb;
        this._go.set_style_class_name(`notchboard-power-choice ${kind.style}`);
        this._showView(true);
        this._syncCountdown();
        // While hidden this is a peek, which folds away like any other.
        if (this._desktop._hidden())
            this._peek = true;
        this.syncReveal(true);
        if (!this.menu.isOpen)
            this.menu.open();
        this._cancel.grab_key_focus();
        // Apps that hold a logout inhibitor are named and stop the countdown.
        if (inhibitors.length) {
            const confirming = this.confirming;
            this._busyApps(inhibitors).then(names => {
                if (this.confirming !== confirming || this._destroyed)
                    return;
                confirming.busy = names.length > 0;
                confirming.names = names;
                if (!confirming.busy)
                    confirming.started = GLib.get_monotonic_time();
                this._syncCountdown();
                this._startCountdown();
            });
        } else {
            this._startCountdown();
        }
    },

    async _busyApps(paths) {
        const names = [];
        for (const path of paths) {
            try {
                if (!((await sessionCall(path, 'GetFlags')) & LOGOUT_INHIBIT))
                    continue;
                const id = await sessionCall(path, 'GetAppId');
                const app = Shell.AppSystem.get_default().lookup_app(id.endsWith('.desktop') ? id : `${id}.desktop`);
                names.push(app?.get_name() ?? id);
            } catch (_) {
                // gnome-session can hand over inhibitors that have already gone.
            }
        }
        return names;
    },

    _remaining() {
        const c = this.confirming;
        return c ? Math.max(0, c.seconds - (GLib.get_monotonic_time() - c.started) / 1e6) : 0;
    },

    _startCountdown() {
        this._stopCountdown();
        if (!this.confirming || this.confirming.busy || this.confirming.seconds <= 0)
            return;
        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
            this._syncCountdown();
            if (this._remaining() > 0)
                return GLib.SOURCE_CONTINUE;
            this._tickId = 0;
            this._answer(this.confirming?.signal);
            return GLib.SOURCE_REMOVE;
        });
    },

    _stopCountdown() {
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
    },

    _syncCountdown() {
        const c = this.confirming;
        if (!c)
            return;
        const left = Math.ceil(this._remaining());
        const action = {ConfirmedShutdown: 'Shutting down', ConfirmedReboot: 'Restarting',
            ConfirmedLogout: 'Logging out'}[c.signal];
        this._count.text = c.busy ? '!' : `${left}`;
        this._confirmBody.text = !c.busy ? `${action} automatically in ${left} s.`
            : c.names?.length ? `${c.names.length > 1 ? `${c.names[0]} and ${c.names.length - 1} more are`
                : `${c.names[0]} is`} busy and may lose unsaved work.`
                : 'Checking for unsaved work…';
        this._ring.queue_repaint();
    },

    _paintRing() {
        const cr = this._ring.get_context();
        const [w, h] = this._ring.get_surface_size();
        const width = 5, radius = Math.min(w, h) / 2 - width / 2;
        cr.setLineWidth(width);
        cr.setSourceRGBA(0.17, 0.17, 0.18, 1);
        cr.arc(w / 2, h / 2, radius, 0, 2 * Math.PI);
        cr.stroke();
        const c = this.confirming;
        if (c) {
            const fraction = c.busy || c.seconds <= 0 ? 1 : this._remaining() / c.seconds;
            cr.setSourceRGBA(...c.rgb, 1);
            cr.setLineCap(1);
            cr.arc(w / 2, h / 2, radius, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.max(0.01, fraction));
            cr.stroke();
        }
        cr.$dispose();
    },

    // Report the choice the way GNOME's own dialog does, then fold away.
    _answer(signal) {
        const dbus = this._dialog?._dbusImpl;
        this._stopCountdown();
        if (!this.confirming)
            return;
        this.confirming = null;
        if (signal) {
            dbus?.emit_signal(signal, null);
        } else {
            dbus?.emit_signal('Canceled', null);
            dbus?.emit_signal('Closed', null);
        }
        this.menu.close();
        this.queueConceal();
    },
};
