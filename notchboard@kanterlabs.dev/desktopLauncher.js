import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {COLUMNS, nearestEmpty, shortName} from './grid.js';
import {chromeParams} from './shellCompat.js';

// The workspace launchpad builds and filters applications, then opens them in a cell.
export const desktopLauncher = {
    _reloadApps() {
        this.apps = this._appSystem.get_installed().filter(info => info.should_show())
            .map(info => this._appSystem.lookup_app(info.get_id())).filter(Boolean);
        const favoriteIds = this._favorites.getFavorites().map(app => app.get_id());
        const usageIds = Shell.AppUsage.get_default().get_most_used().map(app => app.get_id());
        const priority = [...new Set([...favoriteIds, ...usageIds])];
        // Without a search the launcher shows only these, not alphabetical filler.
        this._suggested = new Set(priority);
        this.apps.sort((a, b) => {
            const rank = app => { const i = priority.indexOf(app.get_id()); return i < 0 ? 10000 : i; };
            return rank(a) - rank(b) || a.get_name().localeCompare(b.get_name());
        });
        if (this.launcher)
            this._renderApps();
    },

    _buildLauncher(monitor) {
        const width = Math.min(760, monitor.width - 64);
        this._columns = width >= 700 ? 6 : 4;
        this._rows = monitor.height >= 720 ? 3 : 2;
        this._tileWidth = Math.floor((width - 64 - (this._columns - 1) * 10) / this._columns);
        this.launcher = new St.BoxLayout({vertical: true, style_class: 'notchboard-launcher',
            width, reactive: true, visible: false});
        const header = new St.BoxLayout({style_class: 'notchboard-launcher-header'});
        const titles = new St.BoxLayout({vertical: true, x_expand: true});
        this._launcherTitle = new St.Label({text: 'Make space for something good.', style_class: 'notchboard-launcher-title'});
        this._launcherSubtitle = new St.Label({style_class: 'notchboard-launcher-subtitle'});
        titles.add_child(this._launcherTitle);
        titles.add_child(this._launcherSubtitle);
        header.add_child(titles);
        this.launcher.add_child(header);
        this.search = new St.Entry({hint_text: 'Search your apps…', can_focus: true,
            style_class: 'notchboard-search', x_expand: true});
        this.search.set_primary_icon(new St.Icon({icon_name: 'system-search-symbolic', icon_size: 18}));
        this.search.clutter_text.connect('text-changed', () => this._renderApps());
        this.search.clutter_text.connect('activate', () => {
            if (this.results?.length)
                this.launch(this.results[this._selected ?? 0]);
        });
        this.search.clutter_text.connect('key-press-event', (_actor, event) => {
            const key = event.get_key_symbol();
            if (event.get_state() & (Clutter.ModifierType.MOD4_MASK |
                Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK))
                return Clutter.EVENT_PROPAGATE;
            if (this.search.get_text() && [Clutter.KEY_Left, Clutter.KEY_Right].includes(key))
                return Clutter.EVENT_PROPAGATE;
            const delta = {[Clutter.KEY_Down]: this._columns, [Clutter.KEY_Up]: -this._columns,
                [Clutter.KEY_Right]: 1, [Clutter.KEY_Left]: -1}[key];
            if (delta !== undefined && this.results?.length) {
                this._selected = Math.max(0, Math.min(this.results.length - 1, (this._selected ?? 0) + delta));
                this._highlightApp();
                return Clutter.EVENT_STOP;
            }
            if (key === Clutter.KEY_Escape) {
                if (this.search.get_text())
                    this.search.set_text('');
                else
                    global.stage.set_key_focus(null);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this.launcher.add_child(this.search);
        this._appGrid = new St.Widget({height: this._rows * 100 + (this._rows - 1) * 10,
            x_expand: true});
        this.launcher.add_child(this._appGrid);
        this._launcherFooter = new St.Label({style_class: 'notchboard-launcher-subtitle'});
        this.launcher.add_child(this._launcherFooter);
        // sync() owns visibility. Shell's fullscreen tracking also forces actors
        // visible on exit, even when their workspace is still occupied.
        Main.layoutManager.addChrome(this.launcher, chromeParams(true));
        // GNOME's window_group also paints wallpaper: the empty-workspace
        // launcher must sit above it. sync() hides it on occupied workspaces.
        Main.uiGroup.set_child_above_sibling(this.launcher, global.window_group);
        this._renderApps();
    },

    _renderApps() {
        if (!this._appGrid)
            return;
        this._appGrid.destroy_all_children();
        const query = this.search.get_text().trim().toLocaleLowerCase();
        const matches = this.apps.filter(app => {
            const info = app.get_app_info();
            const haystack = [app.get_name(), app.get_id(), info?.get_description(),
                ...(info?.get_keywords() ?? [])].join(' ').toLocaleLowerCase();
            return query.split(/\s+/).every(word => haystack.includes(word));
        });
        // Favourites and frequently used apps only; a fresh session with
        // neither falls back to the alphabetical list.
        const suggested = matches.filter(app => this._suggested.has(app.get_id()));
        const listed = query || suggested.length === 0 ? matches : suggested;
        this.results = listed.slice(0, this._columns * this._rows);
        // Searching keeps every row so the panel does not jump with each key.
        const rows = query ? this._rows : Math.max(1, Math.ceil(this.results.length / this._columns));
        this._appGrid.height = rows * 100 + (rows - 1) * 10;
        this._selected = 0;
        this._appButtons = [];
        for (const [index, app] of this.results.entries()) {
            const button = new St.Button({style_class: 'notchboard-app', can_focus: true,
                accessible_name: `Open ${app.get_name()}`, width: this._tileWidth, height: 100});
            button.set_position(index % this._columns * (this._tileWidth + 10),
                Math.floor(index / this._columns) * 110);
            const content = new St.BoxLayout({vertical: true, style_class: 'notchboard-app-content'});
            const icon = app.create_icon_texture(42);
            icon.x_align = Clutter.ActorAlign.CENTER;
            content.add_child(icon);
            content.add_child(new St.Label({text: shortName(app.get_name()), style_class: 'notchboard-app-label',
                x_align: Clutter.ActorAlign.CENTER, width: this._tileWidth - 16}));
            button.set_child(content);
            button.connect('clicked', () => this.launch(app));
            this._appGrid.add_child(button);
            this._appButtons.push(button);
        }
        this._launcherFooter.text = matches.length === 0 ? 'No apps found. Try a different search.' :
            query ? `${matches.length} matching apps  ·  Arrow keys select  ·  Enter opens` :
                'Favorites & frequently used  ·  Type to find any app  ·  Enter opens';
        this._highlightApp();
    },

    _highlightApp() {
        this._appButtons.forEach((button, index) => {
            if (index === this._selected)
                button.add_style_pseudo_class('selected');
            else
                button.remove_style_pseudo_class('selected');
        });
    },

    launch(app) {
        try {
            const workspace = global.workspace_manager.get_active_workspace_index();
            this.owner._mapPinned = false;
            this.owner._hideMap(true);
            this._launcherFooter.text = `Opening ${app.get_name()}…`;
            if (app.can_open_new_window())
                app.open_new_window(workspace);
            else
                app.activate_full(workspace, global.get_current_time());
        } catch (error) {
            this._launcherFooter.text = `Could not open ${app.get_name()}. Try again.`;
            console.error(`[Notchboard] launch: ${error.stack ?? error}`);
        }
    },

    goEmpty() {
        const wm = global.workspace_manager;
        let target = nearestEmpty(wm.get_active_workspace_index(), this.owner._occupied(), wm.n_workspaces);
        if (target < 0 && wm.n_workspaces < 36) {
            this.owner._setCount(wm.n_workspaces + COLUMNS);
            target = nearestEmpty(wm.get_active_workspace_index(), this.owner._occupied(), wm.n_workspaces);
        }
        if (target >= 0) {
            this.owner._hideMap(true);
            wm.get_workspace_by_index(target).activate(global.get_current_time());
            this.sync();
            this.search?.grab_key_focus();
        } else {
            Main.notify('Notchboard is full', 'Close a window to free a cell.');
        }
    },

    _destroyLauncher() {
        this.launcher?.destroy();
        this.launcher = this.search = this._appGrid = null;
    },
};
