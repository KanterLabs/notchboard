import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {AiUsageMenu} from './aiUsageMenu.js';
import {NotificationBell} from './bell.js';
import {CalendarMenu} from './calendarMenu.js';
import {CodePrompt} from './codePrompt.js';
import {EAR, EDGE, HIDE_MARGIN, IslandEars} from './islandEars.js';
import {chromeParams} from './shellCompat.js';

// The top island owns the workspace, clock, notification and extension surfaces.
export const desktopNotch = {
    _button(label, accessible, action) {
        const button = new St.Button({label, style_class: 'notchboard-action',
            accessible_name: accessible, can_focus: true});
        button.connect('clicked', action);
        return button;
    },

    _buildNotch() {
        // Dynamic Island: a floating black pill whose top row never moves, with
        // a drawer of extra controls that opens beneath it on hover.
        this.notch = new St.BoxLayout({style_class: 'notchboard-notch', vertical: true,
            reactive: true, track_hover: true});
        const compact = this._compact = new St.BoxLayout({style_class: 'notchboard-notch-compact',
            x_align: Clutter.ActorAlign.CENTER});
        this._gridButton = new St.Button({style_class: 'notchboard-notch-main', can_focus: true,
            accessible_name: 'Show workspace grid'});
        this._mini = new St.Widget({width: 34, height: 25});
        this._gridButton.set_child(this._mini);
        this._gridButton.connect('clicked', () => this.owner.toggleGrid());
        compact.add_child(this._gridButton);
        this.calendar = new CalendarMenu(this);
        this._clockLabel = this.calendar.timeLabel;
        compact.add_child(this.calendar.button);
        this.aiUsage = new AiUsageMenu(this);
        compact.add_child(this.aiUsage.button);
        this._aiSlot = new St.BoxLayout({style_class: 'notchboard-ai', y_align: Clutter.ActorAlign.CENTER});
        this._aiPlaceholder = new St.Label({text: 'AI usage', style_class: 'notchboard-ai-placeholder',
            y_align: Clutter.ActorAlign.CENTER});
        this._aiSlot.add_child(this._aiPlaceholder);
        compact.add_child(this._aiSlot);
        // Extension chips, in the user's order, between the indicator and the bell.
        this._extSlot = new St.BoxLayout({style_class: 'notchboard-ext-slot', y_align: Clutter.ActorAlign.CENTER,
            visible: false});
        compact.add_child(this._extSlot);
        this.bell = new NotificationBell(this);
        compact.add_child(this.bell.button);
        this.notch.add_child(compact);
        this._drawer = new St.BoxLayout({style_class: 'notchboard-notch-drawer',
            x_align: Clutter.ActorAlign.CENTER, clip_to_allocation: true, visible: false});
        this._position = new St.Label({style_class: 'notchboard-notch-label', y_align: Clutter.ActorAlign.CENTER});
        this._drawer.add_child(this._position);
        this._drawer.add_child(this._button('+', 'Go to an empty workspace', () => this.goEmpty()));
        this._drawer.add_child(this._button('↻', 'Reset grid layout without closing windows', () => this.owner.resetGrid()));
        const hide = new St.Button({style_class: 'notchboard-action', can_focus: true,
            accessible_name: 'Hide the island (Super+Shift+H)',
            child: new St.Icon({icon_name: 'view-conceal-symbolic', icon_size: 14})});
        hide.connect('clicked', () => this.toggleNotch());
        this._drawer.add_child(hide);
        this.notch.add_child(this._drawer);
        this.codePrompt = new CodePrompt(this);
        this.notch.add_child(this.codePrompt.actor);
        this._wallClock = new GnomeDesktop.WallClock();
        this._clockSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._connect(this._wallClock, 'notify::clock', () => this._updateClock());
        this._connect(this._clockSettings, 'changed::clock-format', () => this._updateClock());
        this._connect(this.notch, 'notify::width', () => this._positionNotch());
        this._connect(this.notch, 'notify::hover', () => {
            this._queueIsland(this.notch.hover ? 0 : 280);
            if (!this.notch.hover)
                this._queueConceal();
        });
        // The replacement panel must remain above fullscreen windows and popups.
        Main.layoutManager.addTopChrome(this.notch, chromeParams(true));
        // Hung from the top edge like a notch, with ears into the bezel.
        this._ears = new IslandEars(this.notch, [
            {fill: [1, 0], place: (x, y) => [x - EAR, y]},
            {fill: [0, 0], place: (x, y, w) => [x + w, y]},
        ]);
        // While the island is hidden, a thin strip along the top edge brings it
        // back for as long as the pointer stays on the strip or the island.
        this._edge = new St.Widget({reactive: true, track_hover: true, visible: false, height: EDGE});
        this._connect(this._edge, 'notify::hover', () => {
            if (this._edge.hover && this._hidden()) {
                this._peek = true;
                this._syncReveal();
            } else {
                this._queueConceal();
            }
        });
        Main.layoutManager.addTopChrome(this._edge, chromeParams(true));
        this._updateClock();
    },

    _queueIsland(delay) {
        if (this._islandId)
            GLib.source_remove(this._islandId);
        this._islandId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._islandId = 0;
            this._syncIsland();
            return GLib.SOURCE_REMOVE;
        });
    },

    _hidden() {
        return this.owner._settings.get_boolean('notch-hidden');
    },

    _menuOpen() {
        return !!(this._ai?.indicator.menu?.isOpen || this.aiUsage?.menu.isOpen || this.bell?.menu.isOpen ||
            this.calendar?.menu.isOpen ||
            this.extensions?.panelOpen('notch'));
    },

    // Every menu in either island, for the live card, which gives way to all
    // of them; _menuOpen() stays the notch's own for the drawer and Copy code.
    _anyMenuOpen() {
        return !!(this._menuOpen() || this.power?.menu.isOpen || this.airpods?.menu.isOpen ||
            this.extensions?.panelOpen());
    },

    // Shown at all times unless the user hides it; the setting persists.
    toggleNotch() {
        const hide = !this._hidden();
        if (hide) {
            this.bell.menu.close();
            this.calendar.menu.close();
            this.aiUsage.menu.close();
            this.airpods.menu.close();
            this.power.menu.close();
            this._ai?.indicator.menu?.close();
            this.extensions?.closePanels();
        }
        this.owner._settings.set_boolean('notch-hidden', hide);
    },

    _queueConceal() {
        if (this._destroyed)
            return;
        if (this._concealId)
            GLib.source_remove(this._concealId);
        this._concealId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            this._concealId = 0;
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            if (this._peek && !this._edge.hover && !this.notch.hover && !this._menuOpen() && !this.summoned()) {
                this._peek = false;
                this._syncReveal();
            }
            return GLib.SOURCE_REMOVE;
        });
    },

    // The map and search hang from the notch.
    summoned() {
        return !!this.owner._map || !!this.spotlight?.visible;
    },

    // So while either is up, hidden islands come out as a peek, and tuck away
    // like any other peek once both have closed.
    syncSummon() {
        if (this._destroyed)
            return;
        if (!this.summoned()) {
            this._queueConceal();
            this.power.queueConceal();
        } else if (this._hidden() && !Main.sessionMode.isLocked) {
            this._peek = true;
            this.power.peek();
            this._syncReveal();
        }
    },

    // Slides the island up out of view when hidden; once off screen it is
    // unmapped, so it takes no input and fullscreen apps may bypass the Shell.
    _syncReveal(instant = false) {
        if (this._destroyed)
            return;
        this.power?.syncReveal(instant);
        const locked = Main.sessionMode.isLocked;
        this._edge.visible = !locked && this._hidden();
        const show = !locked && (!this._hidden() || this._peek);
        if (!show) {
            this.codePrompt.dismiss(true);
            this.extensions?.card.close('dismissed', true);
            this.extensions?.closePanels(null, 'notch');
        }
        if (show === this.revealed)
            return;
        this.revealed = show;
        const notch = this.notch;
        const offset = -(notch.height + HIDE_MARGIN);
        const duration = instant || locked || !this.owner._duration() ? 0 : 240;
        notch.remove_transition('translation-y');
        if (show) {
            if (!notch.visible)
                notch.translation_y = offset;
            notch.show();
            this.owner._syncOverlayCompositing();
            notch.ease({translation_y: 0, duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        } else {
            notch.ease({translation_y: offset, duration, mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                onComplete: () => {
                    if (this.revealed || this._destroyed)
                        return;
                    notch.hide();
                    notch.translation_y = 0;
                    this.owner._syncOverlayCompositing();
                }});
        }
        this._syncIsland();
    },

    // Open while hovered or briefly after a workspace switch; an open AI or
    // notification menu keeps the drawer shut so it never covers the menu, and
    // the map and search keep it shut beneath them.
    _syncIsland() {
        if (this._destroyed)
            return;
        if (this._peek)
            this._queueConceal();
        if (this._menuOpen() && this.codePrompt?.active)
            this.codePrompt.dismiss();
        // An extension's live card never shares the space under the notch.
        if ((this._anyMenuOpen() || this.owner._map || this.spotlight?.visible) && this.extensions?.card.active)
            this.extensions.card.close('dismissed');
        const open = this.revealed && (this.notch.hover || GLib.get_monotonic_time() < this._pulseUntil) &&
            !this._menuOpen() && !this.codePrompt?.active && !this.extensions?.card.active &&
            !this.owner._map && !this.spotlight?.visible && !Main.sessionMode.isLocked;
        if (open === this.expanded)
            return;
        this.expanded = open;
        const drawer = this._drawer;
        const duration = this.owner._duration() ? 220 : 0;
        const from = drawer.visible ? drawer.height : 0;
        drawer.remove_all_transitions();
        if (open) {
            drawer.height = -1;
            drawer.show();
            const [, target] = drawer.get_preferred_height(-1);
            drawer.set({height: from, opacity: from ? drawer.opacity : 0});
            // Only the height overshoots; an overshooting opacity wraps and flashes.
            drawer.ease({height: target, duration,
                mode: Clutter.AnimationMode.EASE_OUT_BACK,
                onComplete: () => { drawer.height = -1; }});
            drawer.ease({opacity: 255, duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        } else {
            drawer.height = from;
            drawer.ease({height: 0, opacity: 0, duration: duration * 0.8,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => { drawer.hide(); drawer.height = -1; }});
        }
    },

    _pulseIsland() {
        this._pulseUntil = GLib.get_monotonic_time() + 1600 * 1000;
        this._syncIsland();
        this._queueIsland(1650);
    },

    // A brief red glow around the island marks a notification arrival.
    alertIsland() {
        if (this._alertId)
            GLib.source_remove(this._alertId);
        this.notch.add_style_class_name('alert');
        this._alertId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 900, () => {
            this._alertId = 0;
            this.notch.remove_style_class_name('alert');
            return GLib.SOURCE_REMOVE;
        });
    },

    _updateClock() {
        const now = GLib.DateTime.new_now_local();
        const twelve = this._clockSettings.get_string('clock-format') === '12h';
        this._clockLabel.text = now.format(twelve ? '%-l:%M %p' : '%H:%M');
        this.calendar.dateLabel.text = now.format('%a %-d');
        this.calendar.button.accessible_name = `Calendar, ${now.format('%A, %B %-d')}`;
        this.calendar.tick(new Date());
        this._positionNotch();
    },

    // Where the map hangs: just beneath the notch's top row, or beneath a code
    // prompt it is showing. A hidden notch leaves only a margin.
    mapAnchor() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!this.revealed || !this.notch.visible)
            return monitor.y + 16;
        const [, compact] = this._compact.get_preferred_height(-1);
        const [, full] = this.notch.get_preferred_height(-1);
        const node = this.notch.get_theme_node();
        const below = this.codePrompt?.active ? full : compact + node.get_padding(St.Side.TOP) + node.get_padding(St.Side.BOTTOM);
        return Math.round(monitor.y + below + 10);
    },

    _positionNotch() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || this._destroyed || !this.notch.get_stage())
            return;
        const [, width] = this.notch.get_preferred_width(-1);
        this.notch.set_position(Math.round(monitor.x + (monitor.width - width) / 2), monitor.y);
        this._edge.width = width + 40;
        this._edge.set_position(Math.round(monitor.x + (monitor.width - this._edge.width) / 2), monitor.y);
    },
};
