import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {PROVIDERS, compact, level, paceLeft, resetLabel, updatedText} from './aiUsage.js';
import {AiUsageService} from './aiUsageService.js';
import {TONE_RGB, pill, ring} from './widgets.js';

const ICONS = Gio.File.new_for_uri(import.meta.url.split('?')[0]).get_parent().get_child('icons');
const glyph = name => Gio.FileIcon.new(ICONS.get_child(`${name}.svg`));

const TRACK = 150;
const RING_RGB = {normal: TONE_RGB.good, high: [1, 0.7, 0.25], critical: TONE_RGB.low};

// Claude and Codex plan limits in the notch: each provider's logo inside a
// ring of what is left in its tightest window. Clicking drops a card with
// every window, its reset, and a pace tick marking where an even spread of
// usage would be. Signed-out providers (no sign-in file) stay out of view.
export class AiUsageMenu {
    constructor(desktop) {
        this._desktop = desktop;
        this._settings = desktop.owner._settings;
        this._reached = {};
        this.button = new St.Button({style_class: 'notchboard-ai-button', can_focus: true, visible: false,
            y_align: Clutter.ActorAlign.CENTER, accessible_name: 'AI usage'});
        const box = new St.BoxLayout({style_class: 'notchboard-ai-box'});
        this._items = {};
        for (const [key, provider] of Object.entries(PROVIDERS)) {
            const item = new St.BoxLayout({style_class: 'notchboard-ai-item', visible: false});
            const badge = new St.Widget({layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER});
            const gauge = ring(22, 2.5, 'notchboard-ai-ring');
            badge.add_child(gauge);
            badge.add_child(new St.Icon({gicon: glyph(provider.icon), style_class: `notchboard-ai-logo ${key}`,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            item.add_child(badge);
            const value = new St.Label({style_class: 'notchboard-ai-value', y_align: Clutter.ActorAlign.CENTER});
            const detail = new St.Label({style_class: 'notchboard-ai-detail', y_align: Clutter.ActorAlign.CENTER,
                visible: false});
            item.add_child(value);
            item.add_child(detail);
            box.add_child(item);
            this._items[key] = {item, gauge, value, detail};
        }
        this.button.set_child(box);
        this.button.connect('clicked', () => this.toggle());
        this._buildMenu();
        this.service = new AiUsageService(() => this._queueRender());
        this._settingsId = this._settings.connect('changed::ai-usage', () => this._syncProviders());
        this._syncProviders();
    }

    _buildMenu() {
        this.menu = new PopupMenu.PopupMenu(this.button, 0.5, St.Side.TOP);
        this.menu.actor.add_style_class_name('notchboard-ai-menu');
        Main.uiGroup.add_child(this.menu.actor);
        this.menu.actor.hide();
        this._manager = new PopupMenu.PopupMenuManager(this.button);
        this._manager.addMenu(this.menu);
        const panel = new St.BoxLayout({vertical: true, style_class: 'notchboard-ai-panel', reactive: true});
        this._sections = new St.BoxLayout({vertical: true, style_class: 'notchboard-ai-sections'});
        panel.add_child(this._sections);
        const footer = new St.BoxLayout({style_class: 'notchboard-ai-footer'});
        this._updated = new St.Label({style_class: 'notchboard-ai-updated', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        footer.add_child(this._updated);
        footer.add_child(pill('Refresh', () => this.service.refresh({force: true})));
        panel.add_child(footer);
        this.menu.box.add_child(panel);
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open) {
                this.button.add_style_pseudo_class('checked');
                this._desktop.extensions?.closePanels();
                this.service.refresh();
                this._render();
            } else {
                this.button.remove_style_pseudo_class('checked');
            }
            this._desktop._syncIsland();
        });
    }

    toggle() {
        if (this.menu.isOpen)
            this.menu.close();
        else
            this.menu.open();
    }

    _syncProviders() {
        const keys = this._settings.get_strv('ai-usage');
        this.service.setProviders(keys);
        // Notch order follows the setting.
        const box = this.button.get_child();
        keys.filter(key => key in PROVIDERS).forEach((key, index) => box.set_child_at_index(this._items[key].item, index));
        this._render();
    }

    // The providers worth showing: enabled and with a sign-in file.
    _shown() {
        return this.service.providers.filter(key => !this.service.state[key].missing);
    }

    _queueRender() {
        if (this._renderId || this._destroyed)
            return;
        this._renderId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._renderId = 0;
            this._render();
            return GLib.SOURCE_REMOVE;
        });
    }

    _render() {
        if (this._destroyed)
            return;
        const now = Date.now();
        const shown = this._shown();
        const names = [];
        for (const [key, {item, gauge, value, detail}] of Object.entries(this._items)) {
            item.visible = shown.includes(key);
            if (!item.visible)
                continue;
            const state = this.service.state[key];
            const view = compact(state, now);
            gauge.setValue(view.fraction === null ? null : Math.max(0.02, view.fraction),
                RING_RGB[view.level] ?? TONE_RGB.dim, false);
            value.text = view.text;
            value.style_class = `notchboard-ai-value ${view.level}${view.stale ? ' stale' : ''}`;
            detail.text = view.detail ? `· ${view.detail}` : '';
            detail.visible = !!view.detail;
            names.push(`${PROVIDERS[key].name} ${view.text}`);
            // One glow as a window is reached, like a notification's.
            const reached = !!view.limit?.reached;
            if (reached && this._reached[key] === false)
                this._desktop.alertIsland();
            this._reached[key] = reached;
        }
        const visible = shown.length > 0;
        if (this.button.visible !== visible) {
            this.button.visible = visible;
            if (!visible)
                this.menu.close();
        }
        this.button.accessible_name = `AI usage: ${names.join(', ')}`;
        if (this.menu.isOpen)
            this._renderCard(shown, now);
        this._desktop._positionNotch?.();
    }

    _renderCard(shown, now) {
        this._sections.destroy_all_children();
        let oldest = null;
        let pending = false;
        for (const key of shown) {
            const state = this.service.state[key];
            pending ||= !!state.request;
            if (state.updatedAt)
                oldest = oldest === null ? state.updatedAt : Math.min(oldest, state.updatedAt);
            this._sections.add_child(this._section(key, state, now));
        }
        this._updated.text = pending ? 'Refreshing…' : updatedText(oldest, now);
    }

    _section(key, state, now) {
        const provider = PROVIDERS[key];
        const section = new St.BoxLayout({vertical: true, style_class: 'notchboard-ai-section'});
        const header = new St.BoxLayout({style_class: 'notchboard-ai-header'});
        header.add_child(new St.Icon({gicon: glyph(provider.icon), style_class: `notchboard-ai-logo header ${key}`,
            y_align: Clutter.ActorAlign.CENTER}));
        header.add_child(new St.Label({text: provider.name, style_class: 'notchboard-ai-name',
            y_align: Clutter.ActorAlign.CENTER}));
        if (state.usage?.plan) {
            header.add_child(new St.Label({text: state.usage.plan, style_class: 'notchboard-ai-plan',
                y_align: Clutter.ActorAlign.CENTER}));
        }
        section.add_child(header);
        for (const limit of state.usage?.limits ?? [])
            section.add_child(this._row(key, limit, now));
        let status = '';
        if (state.error)
            status = state.error;
        else if (!state.usage)
            status = 'Loading…';
        else if (!state.usage.limits.length)
            status = 'No limits reported';
        if (status)
            section.add_child(new St.Label({text: status, style_class: 'notchboard-ai-status'}));
        return section;
    }

    _row(key, limit, now) {
        const left = Math.round(100 - limit.percent);
        const tone = level(limit);
        // Per-model and extra windows sit back behind the main two.
        const row = new St.BoxLayout({style_class: 'notchboard-ai-row', opacity: limit.primary ? 255 : 180,
            accessible_name: `${limit.label}, ${left}% left`});
        row.add_child(new St.Label({text: limit.label, style_class: 'notchboard-ai-row-label',
            y_align: Clutter.ActorAlign.CENTER}));
        const bar = new St.Widget({width: TRACK, height: 12, y_align: Clutter.ActorAlign.CENTER});
        bar.add_child(new St.Widget({style_class: 'notchboard-ai-track', x: 0, y: 3, width: TRACK, height: 6}));
        const fill = Math.round(TRACK * (limit.reached ? 0 : left) / 100);
        if (fill > 0)
            bar.add_child(new St.Widget({style_class: `notchboard-ai-fill ${key}`, x: 0, y: 3, width: Math.max(fill, 6), height: 6}));
        const pace = paceLeft(limit, now);
        if (pace !== null)
            bar.add_child(new St.Widget({style_class: 'notchboard-ai-pace', x: Math.min(TRACK - 2, Math.max(0, Math.round(TRACK * pace / 100) - 1)), y: 0, width: 2, height: 12}));
        row.add_child(bar);
        row.add_child(new St.Label({text: limit.reached ? 'Reached' : `${left}% left`,
            style_class: `notchboard-ai-row-percent ${limit.reached ? 'critical' : tone}`, y_align: Clutter.ActorAlign.CENTER}));
        row.add_child(new St.Label({text: resetLabel(limit.resetsAt, now, ms => this._day(ms)),
            style_class: 'notchboard-ai-row-reset', y_align: Clutter.ActorAlign.CENTER}));
        return row;
    }

    // A reset more than a day out, as weekday and clock time.
    _day(ms) {
        const twelve = this._desktop._clockSettings?.get_string('clock-format') === '12h';
        return GLib.DateTime.new_from_unix_local(Math.floor(ms / 1000)).format(twelve ? '%a %-l:%M %p' : '%a %H:%M');
    }

    destroy() {
        this._destroyed = true;
        if (this._renderId)
            GLib.source_remove(this._renderId);
        this._renderId = 0;
        this._settings.disconnect(this._settingsId);
        this.service.destroy();
        this.menu.destroy();
        this.button.destroy();
    }
}
