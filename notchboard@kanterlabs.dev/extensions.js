import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionClient, guard} from './extensionClient.js';
import {isExtensionId, parseManifest} from './extensionState.js';
import {LiveCard} from './extensionWidgets.js';
import {iconOr} from './widgets.js';

const MANIFEST_DEBOUNCE_MS = 300;

function readFile(path) {
    try {
        const [, bytes] = GLib.file_get_contents(path);
        return new TextDecoder().decode(bytes);
    } catch (_) {
        return null;
    }
}

export class ExtensionHost {
    constructor(desktop) {
        this._desktop = desktop;
        this._clients = new Map();
        this.card = new LiveCard(desktop, (client, id, result) => client?.event('notchboard.offer', {id, result}));
        desktop.notch.add_child(this.card.actor);
        this._notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._notifications.connectObject('changed::show-banners', () => {
            if (!this._notifications.get_boolean('show-banners'))
                this.card.close('dismissed', true);
        }, this);
        desktop.owner._settings.connectObject('changed::extensions', () => guard('sync', () => this.sync()), this);
        this._menus = [desktop.bell, desktop.airpods, desktop.power].map(({menu}) => [
            menu,
            menu.connect('open-state-changed', (_menu, open) => {
                if (open)
                    this.closePanels();
                desktop._syncIsland();
            }),
        ]);
        this._watchManifests();
        this.sync();
    }

    _manifestDirs() {
        return [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()]
            .map(dir => GLib.build_filenamev([dir, 'notchboard', 'extensions']));
    }

    // Adding, editing or deleting a manifest takes effect without touching
    // the setting. Changes are gathered for a moment, then synced once.
    _watchManifests() {
        this._monitors = [];
        for (const path of new Set(this._manifestDirs())) {
            try {
                const monitor = Gio.File.new_for_path(path).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
                monitor.connect('changed', () => this._queueSync());
                this._monitors.push(monitor);
            } catch (error) {
                console.debug(`[Notchboard] extensions: cannot watch ${path}: ${error.message}`);
            }
        }
    }

    _queueSync() {
        if (this._destroyed)
            return;
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MANIFEST_DEBOUNCE_MS, () => {
            this._syncId = 0;
            guard('manifest change', () => this.sync());
            return GLib.SOURCE_REMOVE;
        });
    }

    get clients() {
        return [...this._clients.values()];
    }

    client(id) {
        return this._clients.get(id) ?? null;
    }

    openUri(uri) {
        try {
            Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
        } catch (error) {
            console.warn(`[Notchboard] could not open ${uri}: ${error.message}`);
        }
    }

    animate() {
        return !!this._desktop.owner._duration();
    }

    _manifest(id) {
        for (const dir of this._manifestDirs()) {
            const text = readFile(GLib.build_filenamev([dir, `${id}.json`]));
            if (text === null)
                continue;
            const result = parseManifest(text, id);
            if (!result.ok)
                console.warn(`[Notchboard] extension ${id}: manifest: ${result.error}`);
            return result.ok ? {manifest: result.manifest, text} : null;
        }
        console.warn(`[Notchboard] extension ${id}: no manifest`);
        return null;
    }

    // The `extensions` setting is the enabled list, in chip order.
    sync() {
        if (this._destroyed)
            return;
        const ids = [...new Set(this._desktop.owner._settings.get_strv('extensions'))].filter(isExtensionId);
        const wanted = new Map();
        for (const id of ids) {
            const found = this._manifest(id);
            if (found)
                wanted.set(id, found);
        }
        for (const [id, client] of this._clients) {
            if (wanted.get(id)?.text !== client.manifestText) {
                client.destroy();
                this._clients.delete(id);
            }
        }
        let order = 0;
        for (const [id, {manifest, text}] of wanted) {
            if (!this._clients.has(id))
                this._clients.set(id, new ExtensionClient(this, manifest, text));
            const client = this._clients.get(id);
            client.order = order++;
            if (client.chip)
                client.chip.button._extOrder = client.order;
        }
        // Keep chips in the user's configured order.
        this._clients = new Map([...this._clients].sort(([, a], [, b]) => a.order - b.order));
        this.placeChips('notch');
        this.placeChips('corner');
        this.chipsChanged();
        this.actionsChanged();
    }

    slot(where) {
        return where === 'notch' ? this._desktop._extSlot : this._desktop.power.extSlot;
    }

    placeChips(where) {
        const slot = this.slot(where);
        const chips = slot.get_children().sort((a, b) => a._extOrder - b._extOrder);
        chips.forEach((chip, index) => slot.set_child_at_index(chip, index));
    }

    chipsChanged() {
        if (this._destroyed)
            return;
        for (const where of ['notch', 'corner']) {
            const slot = this.slot(where);
            slot.visible = slot.get_children().some(child => child.visible);
        }
    }

    panelOpen(where = null) {
        return this.clients.some(client => client.panel?.isOpen && (!where || client.chip.where === where));
    }

    closePanels(except = null, where = null) {
        for (const client of this.clients) {
            if (client !== except && (!where || client.chip?.where === where))
                client.panel?.close();
        }
        if (except) {
            const desktop = this._desktop;
            desktop.bell.menu.close();
            desktop.airpods.menu.close();
            desktop.power.menu.close();
            desktop._ai?.indicator.menu?.close();
            desktop.aiUsage?.menu.close();
        }
    }

    // The lifecycle event always goes out; the islands are only touched
    // while they still exist (a panel closing during teardown must not
    // re-arm their timers).
    panelChanged(client, open) {
        client.event('notchboard.panel', open);
        const desktop = this._desktop;
        if (this._destroyed || desktop._destroyed)
            return;
        desktop._syncIsland();
        desktop.power.queueConceal();
        desktop._queueConceal();
    }

    // The visibility rules every extension shares: no offers while locked,
    // while the islands are hidden, under Do Not Disturb or the app's own
    // banner setting, or while anything else is under or over the notch.
    canOffer(client) {
        const desktop = this._desktop;
        return !this._destroyed && !Main.sessionMode.isLocked && Main.sessionMode.hasNotifications &&
            !Main.overview.visible && !desktop._hidden() && desktop.revealed && desktop.notch.visible &&
            this._notifications.get_boolean('show-banners') && this._appBanners(client.manifest.appId) &&
            !desktop._anyMenuOpen() && !desktop.owner._map &&
            !desktop.codePrompt?.active;
    }

    _appBanners(appId) {
        if (!appId)
            return true;
        const id = appId.replace(/\.desktop$/, '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/--+/g, '-');
        try {
            const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications.application',
                path: `/org/gnome/desktop/notifications/application/${id}/`});
            return settings.get_boolean('enable') && settings.get_boolean('show-banners');
        } catch (_) {
            return true;
        }
    }

    // One card under the notch: a newer offer replaces whichever is showing.
    showOffer(client, offer) {
        if (this.card.active)
            this.card.close('replaced', true);
        this.card.show(client, offer);
        client.event('notchboard.offer', {id: offer.id, result: 'shown'});
    }

    // Search lists actions while open; a change refreshes what it shows.
    actionsChanged() {
        if (this._destroyed || this._desktop._destroyed)
            return;
        this._desktop.spotlight?.refreshLocal?.();
    }

    searchActions() {
        return this.clients.filter(client => client.owner && client.state).flatMap(client =>
            client.state.actions.map(action => ({
                key: `extension:${client.id}:${action.id}`, name: action.name, keywords: action.keywords,
                about: action.about ?? client.manifest.name, icon: iconOr(action.icon, 'application-x-addon-symbolic'),
                can: true, run: () => this.runAction(client.id, action.id),
            })));
    }

    runAction(clientId, actionId) {
        const client = this.client(clientId);
        if (this._destroyed || !client?.owner || !client.state)
            return false;
        const action = client.state.actions.find(candidate => candidate.id === actionId);
        if (!action)
            return false;
        client.activate(action.id, null, action.uri);
        return true;
    }

    destroy() {
        this._destroyed = true;
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        for (const monitor of this._monitors ?? []) {
            monitor.cancel();
            monitor.run_dispose();
        }
        this._monitors = [];
        this._desktop.owner._settings?.disconnectObject(this);
        this._notifications.disconnectObject(this);
        for (const [menu, signal] of this._menus)
            menu.disconnect(signal);
        for (const client of this._clients.values())
            client.destroy();
        this._clients.clear();
        this.card.destroy();
    }
}
