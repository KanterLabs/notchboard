import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {cellName} from './grid.js';
import {calculate, formatNumber, matchScore} from './search.js';

// Rows per section. Whatever the screen has no room for is cut from the end.
const LIMIT = {apps: 4, windows: 3, actions: 2, remote: 3};
// Other apps answer over D-Bus, so they are asked once typing pauses.
const REMOTE_DELAY = 140;
const CALCULATOR = 'org.gnome.Calculator.desktop';
const ICON = 28;

// What search finds: apps, windows, sums, actions, GNOME's providers and the web.
// Mixed into Spotlight; `this` is the search panel.
export const spotlightResults = {
    _search() {
        if (!this._open)
            return;
        this._cancelSearch();
        const query = this.entry.get_text().trim();
        this._query = query;
        this._moved = false;
        this._local = query ? this._localSections(query) : [];
        // Until the providers answer again, keep what still matches by name
        // rather than emptying the list on every keystroke.
        for (const [provider, results] of this._remote) {
            const kept = results.filter(result => matchScore(query, result.title) > 0);
            if (kept.length)
                this._remote.set(provider, kept);
            else
                this._remote.delete(provider);
        }
        this._render();
        if (query.length < 2 || !this._providers?.length)
            return;
        const generation = this._generation;
        this._remoteId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REMOTE_DELAY, () => {
            this._remoteId = 0;
            const cancellable = this._cancellable = new Gio.Cancellable();
            const terms = query.split(/\s+/);
            for (const provider of this._providers)
                this._ask(provider, terms, generation, cancellable);
            return GLib.SOURCE_REMOVE;
        });
    },

    async _ask(provider, terms, generation, cancellable) {
        try {
            const found = await provider.getInitialResultSet(terms, cancellable) ?? [];
            if (generation !== this._generation)
                return;
            const ids = provider.filterResults(found, LIMIT.remote).slice(0, LIMIT.remote);
            const metas = ids.length ? await provider.getResultMetas(ids, cancellable) : [];
            if (generation !== this._generation)
                return;
            const section = provider.appInfo?.get_name() ?? 'Results';
            const results = metas.filter(meta => meta?.name).map(meta => ({
                key: `${provider.id}:${meta.id}`,
                title: meta.name,
                subtitle: meta.description?.replace(/\s+/g, ' ').trim() || section,
                hint: 'Open',
                icon: () => meta.createIcon?.(ICON) ?? new St.Icon({gicon: provider.appInfo?.get_icon(), icon_size: ICON}),
                activate: () => {
                    provider.activateResult(meta.id, terms);
                    if (meta.clipboardText)
                        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, meta.clipboardText);
                },
            }));
            if (results.length)
                this._remote.set(provider, results);
            else
                this._remote.delete(provider);
            this._render();
        } catch (error) {
            console.error(`[Notchboard] search provider ${provider.id}: ${error.message}`);
        }
    },

    _glyph(iconName) {
        return new St.Bin({style_class: 'notchboard-spotlight-glyph',
            child: new St.Icon({icon_name: iconName, icon_size: 16})});
    },

    _localSections(query) {
        const sections = [];
        const value = calculate(query);
        if (value !== null) {
            const answer = formatNumber(value);
            sections.push({id: 'calculator', title: 'Calculator', score: Infinity, results: [{
                key: 'calculator', title: `= ${answer}`, subtitle: query, hint: 'Copy', answer: true,
                icon: () => this._glyph('accessories-calculator-symbolic'),
                activate: () => St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, answer),
            }]});
        }
        const eligible = app => app.get_windows().filter(window => this._owner._eligible(window));
        const apps = this._desktop.apps.map((app, order) => {
            const info = app.get_app_info();
            const extra = [info?.get_generic_name(), app.get_id().replace(/\.desktop$/, ''),
                info?.get_description(), ...(info?.get_keywords() ?? [])].filter(Boolean).join(' ');
            return {app, order, score: matchScore(query, app.get_name(), extra)};
        }).filter(entry => entry.score > 0)
            // The launcher's order breaks ties: favourites, then most used.
            .sort((a, b) => b.score - a.score || a.order - b.order).slice(0, LIMIT.apps);
        if (apps.length) {
            sections.push({id: 'apps', title: 'Apps', score: apps[0].score, results: apps.map(({app}) => {
                const [window] = eligible(app);
                return {
                    key: `app:${app.get_id()}`, title: app.get_name(), hint: window ? 'Switch' : 'Open',
                    subtitle: window ? `Open in ${cellName(window.get_workspace().index()).toLowerCase()}`
                        : app.get_description() || 'Application',
                    icon: () => app.create_icon_texture(ICON),
                    activate: state => this._launch(app, !!(state & Clutter.ModifierType.CONTROL_MASK)),
                };
            })});
        }
        const tracker = Shell.WindowTracker.get_default();
        const listed = new Set(apps.map(entry => entry.app));
        const windows = global.get_window_actors().map(actor => actor.meta_window)
            .filter(window => this._owner._eligible(window) && window.get_workspace())
            .map(window => {
                const app = tracker.get_window_app(window);
                return {window, app, score: matchScore(query, window.get_title() ?? '', app?.get_name() ?? '')};
            })
            // An app's only window is already reached through the app's own row.
            .filter(({app, score}) => score > 0 && !(listed.has(app) && eligible(app).length === 1))
            .sort((a, b) => b.score - a.score || b.window.get_user_time() - a.window.get_user_time())
            .slice(0, LIMIT.windows);
        if (windows.length) {
            sections.push({id: 'windows', title: 'Windows', score: windows[0].score, results: windows.map(({window, app}) => ({
                key: `window:${window.get_stable_sequence()}`, title: window.get_title() || 'Window', hint: 'Switch',
                subtitle: [app?.get_name(), cellName(window.get_workspace().index())].filter(Boolean).join('  ·  '),
                icon: () => app?.create_icon_texture(ICON) ?? this._glyph('window-symbolic'),
                activate: () => window.get_workspace()?.activate_with_focus(window, global.get_current_time()),
            }))});
        }
        // Two letters are too few to put Sleep or Lock under Enter.
        const actions = query.length < 3 ? [] : this._actionList()
            .map(action => ({action, score: matchScore(query, action.name, action.keywords)}))
            .filter(entry => entry.score > 0).sort((a, b) => b.score - a.score).slice(0, LIMIT.actions);
        if (actions.length) {
            sections.push({id: 'actions', title: 'Actions', score: actions[0].score, results: actions.map(({action}) => ({
                key: action.key ?? `action:${action.name}`, title: action.name, subtitle: action.about, hint: 'Run',
                icon: () => this._glyph(action.icon), activate: action.run,
            }))});
        }
        // The best match leads, whichever kind it is: "lock" locks the screen
        // rather than opening Clocks. Ties keep the order above.
        return sections.sort((a, b) => b.score - a.score);
    },

    // Restart, Shut Down and Log Out are confirmed in the power island, as
    // they are from its own menu.
    _actionList() {
        const system = this._actions;
        const hidden = this._desktop._hidden();
        return [
            {name: 'Lock', keywords: 'screen', about: 'Lock the screen', icon: 'system-lock-screen-symbolic',
                can: system.canLockScreen, run: () => system.activateLockScreen()},
            {name: 'Sleep', keywords: 'suspend standby', about: 'Suspend this computer',
                icon: 'weather-clear-night-symbolic', can: system.canSuspend, run: () => system.activateSuspend()},
            {name: 'Restart', keywords: 'reboot', about: 'Restart this computer', icon: 'system-reboot-symbolic',
                can: system.canRestart, run: () => system.activateRestart()},
            {name: 'Shut Down', keywords: 'power off poweroff shutdown', about: 'Turn this computer off',
                icon: 'system-shutdown-symbolic', can: system.canPowerOff, run: () => system.activatePowerOff()},
            {name: 'Log Out', keywords: 'logout sign out exit session', about: 'End this session',
                icon: 'system-log-out-symbolic', can: system.canLogout, run: () => system.activateLogout()},
            {name: 'New space', keywords: 'empty workspace cell launcher', about: 'Go to the nearest empty cell',
                icon: 'list-add-symbolic', can: true, run: () => this._desktop.goEmpty()},
            {name: 'Pack the grid', keywords: 'reset tidy workspaces windows',
                about: 'Move windows together and remove unused rows',
                icon: 'view-refresh-symbolic', can: true, run: () => this._owner.resetGrid()},
            {name: hidden ? 'Show the islands' : 'Hide the islands', keywords: 'notch island toggle',
                about: hidden ? 'Keep the notch and the corner island on screen' : 'Tuck both islands away until you touch their edge',
                icon: hidden ? 'view-reveal-symbolic' : 'view-conceal-symbolic', can: true,
                run: () => this._desktop.toggleNotch()},
            ...this._desktop.extensions?.searchActions() ?? [],
        ].filter(action => action.can);
    },

    _launch(app, newWindow) {
        if (newWindow && app.can_open_new_window())
            app.open_new_window(-1);
        else
            app.activate();
    },

    _sections() {
        const sections = [...this._local];
        const sum = sections.some(section => section.id === 'calculator');
        // In the order GNOME's search settings give them, not the order they answered.
        for (const provider of this._providers ?? []) {
            const results = this._remote.get(provider);
            // GNOME Calculator would repeat the sum just above it.
            if (results && !(sum && provider.id === CALCULATOR))
                sections.push({id: provider.id, title: provider.appInfo?.get_name() ?? 'Results', results});
        }
        return sections;
    },
};
