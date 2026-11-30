import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {checkStartup} from './checkStartup.js';
import {checkNotifications} from './checkNotifications.js';
import {checkCalendar} from './checkCalendar.js';
import {checkAiUsage} from './checkAiUsage.js';
import {checkPowerMenu} from './checkPowerMenu.js';
import {checkCornerIndicators} from './checkCornerIndicators.js';
import {checkWorkspaces} from './checkWorkspaces.js';
import {checkGridMap} from './checkGridMap.js';
import {checkSearch} from './checkSearch.js';
import {checkActions} from './actions.js';
import {checkWorkspaceShortcuts} from './checkWorkspaceShortcuts.js';
import {checkReload} from './checkReload.js';
import {checkExtensions} from './extensions.js';

const wait = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

export default class GridTest extends Extension {
    enable() {
        if (this._started)
            return;
        this._started = true;
        if (!GLib.getenv('NOTCHBOARD_TEST_DIR'))
            throw new Error('Test extension may only run in an isolated compositor');
        // Use a real PanelMenu actor with synthetic readings: no credentials
        // or provider network requests are used in the isolated compositor.
        this._keyboard = Clutter.get_default_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._fakeAI = new PanelMenu.Button(0.5, 'AI Usage fixture');
        this._fakeAiLabel = new St.Label({text: 'Claude 82%   Codex 64%', y_align: Clutter.ActorAlign.CENTER});
        this._fakeAI.add_child(this._fakeAiLabel);
        this._fakeAiMenuActions = 0;
        this._fakeAiItem = new PopupMenu.PopupMenuItem('AI usage details (test fixture)');
        this._fakeAiItem.connect('activate', () => this._fakeAiMenuActions++);
        this._fakeAI.menu.addMenuItem(this._fakeAiItem);
        Main.panel.addToStatusArea('ai-usage@laptopconfig', this._fakeAI);
        this._run().catch(error => this._report({passed: false, error: String(error), stack: error.stack}));
    }
    disable() {}
    _report(result) {
        const file = Gio.File.new_for_path(`${GLib.getenv('NOTCHBOARD_TEST_DIR')}/result.json`);
        file.replace_contents(JSON.stringify(result, null, 2), null, false,
            Gio.FileCreateFlags.NONE, null);
        console.log(`NOTCHBOARD_TEST ${JSON.stringify(result)}`);
    }
    async _run() {
        const checks = [];
        const wmBindings = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
        const [, initialBytes] = Gio.File.new_for_path(
            `${GLib.getenv('NOTCHBOARD_TEST_DIR')}/bindings-before.json`).load_contents(null);
        const initialBindings = JSON.parse(new TextDecoder().decode(initialBytes));
        const check = (value, message) => {
            if (!value)
                throw new Error(message);
            checks.push(message);
        };
        const {extension, grid, journal, desktop, pointer, clickActor, capture} = await checkStartup({wait, check, fixture: this, wmBindings});
        const {bell} = await checkNotifications({desktop, wait, check, capture, clickActor, pointer});
        await checkCalendar({desktop, wait, check, capture, clickActor});
        await checkAiUsage({desktop, wait, check, capture, clickActor});
        await checkExtensions({grid, desktop, check, wait, clickActor, pointer, capture});
        await checkActions({grid, desktop, check, wait, clickActor, pointer, capture});
        const {center, power} = await checkPowerMenu({pointer, wait, check, grid, desktop, clickActor, capture});
        await checkCornerIndicators({desktop, wait, power, check, capture, center, clickActor});
        const {client, monitor, wm, windows} = await checkWorkspaces({wait, grid, check, desktop, bell});
        const {keyboard, tapSuper, holdSuper, path} = await checkGridMap({grid, wait, check, fixture: this, wm, clickActor, desktop, capture, pointer, monitor});
        await checkSearch({grid, desktop, wm, keyboard, journal, monitor, capture, pointer, tapSuper, holdSuper, windows, check, wait});
        const {iface} = await checkWorkspaceShortcuts({wait, grid, check, desktop, keyboard, wm});
        await checkReload({extension, grid, wm, check, wait, desktop, tapSuper, fixture: this, initialBindings, wmBindings, journal, iface, client, pointer});
        this._report({passed: true, checks, screenshot: path});
    }
}
