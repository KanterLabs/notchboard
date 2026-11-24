import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const DOCK = 'dash-to-dock@micxgx.gmail.com';
// Borrow the hosted panel indicator and restore GNOME chrome when disabled.
export const desktopChrome = {
    _takePanel() {
        const actor = Main.layoutManager.panelBox;
        this._panelState = {visible: actor.visible, struts: new Map()};
        this._connect(actor, 'notify::visible', () => this._hidePanel());
        this._connect(actor, 'notify::allocation', () => this._hidePanel());
        this._hidePanel();
    },

    _hidePanel() {
        if (this._destroyed || Main.sessionMode.isLocked)
            return;
        const actor = Main.layoutManager.panelBox;
        const data = Main.layoutManager._trackedActors.find(entry => entry.actor === actor);
        if (data?.affectsStruts) {
            if (!this._panelState.struts.has(data))
                this._panelState.struts.set(data, data.affectsStruts);
            data.affectsStruts = false;
            Main.layoutManager._queueUpdateRegions();
        }
        if (actor.visible)
            actor.hide();
    },

    _syncAi() {
        if (this._destroyed)
            return;
        const key = this._hostedKey();
        const indicator = key ? Main.panel.statusArea[key] : null;
        this._syncPlaceholder();
        if (indicator === this._ai?.indicator)
            return;
        this._restoreAi();
        const container = indicator?.container;
        const parent = container?.get_parent();
        if (!container || !parent)
            return;
        const index = parent.get_children().indexOf(container);
        this._ai = {indicator, container, parent, index};
        this._aiPlaceholder.hide();
        parent.remove_child(container);
        this._aiSlot.add_child(container);
        const destroyId = container.connect('destroy', () => {
            this._ai = null;
            if (!this._destroyed) {
                this._syncPlaceholder();
                this._positionNotch();
            }
        });
        this._ai.destroyId = destroyId;
        this._ai.menuId = indicator.menu?.connect('open-state-changed', (_menu, open) => {
            if (open)
                this.extensions?.closePanels();
            this._syncIsland();
        });
        this._syncIsland();
        this._positionNotch();
    },

    // Hold the indicator's place only while its extension is still loading.
    _syncPlaceholder() {
        const key = this._hostedKey();
        this._aiPlaceholder.visible = !this._ai && !!key && !!Main.extensionManager.lookup(key);
    },

    // The panel indicator shown in the island, by its status-area key.
    _hostedKey() {
        return this.owner._settings.get_string('hosted-indicator');
    },

    _restoreAi() {
        if (!this._ai)
            return;
        const {indicator, container, parent, index, destroyId, menuId} = this._ai;
        this._ai = null;
        if (menuId)
            indicator.menu.disconnect(menuId);
        indicator.menu?.close();
        container.disconnect(destroyId);
        container.get_parent()?.remove_child(container);
        parent.insert_child_at_index(container, Math.min(index, parent.get_children().length));
        this._syncPlaceholder();
    },

    async _hideDocks() {
        try {
            const extension = Main.extensionManager.lookup(DOCK);
            if (extension?.state === 1) {
                const module = await import(extension.dir.get_child('extension.js').get_uri());
                if (this._destroyed)
                    return;
                const manager = module.dockManager;
                if (manager && manager !== this._dockManager) {
                    this._dockManager = manager;
                    this._connect(manager, 'docks-ready', () => this._hideDocks());
                }
                for (const actor of manager?._allDocks ?? [])
                    this._hideDockActor(actor);
            }
            if (!this._destroyed && Main.overview.dash)
                this._hideDockActor(Main.overview.dash);
        } catch (error) {
            console.error(`[Notchboard] dock: ${error.stack ?? error}`);
        }
    },

    _hideDockActor(actor) {
        if (this._docks.has(actor))
            return;
        const visible = actor.visible;
        const visibleId = actor.connect('notify::visible', () => {
            this._suppressDockStruts(actor);
            if (!this._destroyed && actor.visible)
                actor.hide();
        });
        const allocationId = actor.connect('notify::allocation', () => this._suppressDockStruts(actor));
        const destroyId = actor.connect('destroy', () => this._docks.delete(actor));
        this._docks.set(actor, {visible, visibleId, allocationId, destroyId, struts: new Map()});
        this._suppressDockStruts(actor);
        actor.hide();
        Main.layoutManager._queueUpdateRegions();
    },

    _suppressDockStruts(actor) {
        const state = this._docks.get(actor);
        if (!state || this._destroyed)
            return;
        const data = Main.layoutManager._trackedActors.find(entry => entry.actor === actor);
        // GNOME keeps struts even for hidden actors. Release that reserved
        // area without changing any of the user's persistent dock settings.
        if (data?.affectsStruts) {
            if (!state.struts.has(data))
                state.struts.set(data, data.affectsStruts);
            data.affectsStruts = false;
            Main.layoutManager._queueUpdateRegions();
        }
    },
};
