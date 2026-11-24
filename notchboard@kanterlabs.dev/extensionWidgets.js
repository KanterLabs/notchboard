import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {TONE_RGB, art, ellipsized, extensionPanelElements, hasIcon, loop, ring, setClass, setTone, stopLoop} from './widgets.js';

const CARD_WIDTH = 350;

// One extension's item in the notch's compact row or the corner island:
// an icon, a ring, short text and a badge, or a row of status dots.
export class ExtensionChip {
    constructor(onClick) {
        this.button = new St.Button({style_class: 'notchboard-ext-chip', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER});
        const box = new St.BoxLayout({style_class: 'notchboard-ext-chip-box'});
        this._icon = new St.Icon({style_class: 'notchboard-ext-chip-icon', y_align: Clutter.ActorAlign.CENTER});
        this._ring = ring(16, 3);
        this._label = ellipsized({style_class: 'notchboard-ext-chip-label', y_align: Clutter.ActorAlign.CENTER});
        this._dots = new St.BoxLayout({style_class: 'notchboard-ext-dots', y_align: Clutter.ActorAlign.CENTER});
        this._badge = new St.Label({style_class: 'notchboard-bell-badge', y_align: Clutter.ActorAlign.CENTER});
        for (const actor of [this._icon, this._ring, this._label, this._dots, this._badge])
            box.add_child(actor);
        this.button.set_child(box);
        this.button.connect('clicked', () => onClick());
    }

    update(chip, {animate, clickable}) {
        this.chip = chip;
        setTone(this.button, chip.tone);
        this.button.accessible_name = chip.label;
        this.button.reactive = this.button.can_focus = clickable;
        setClass(this.button, 'static', !clickable);
        const icon = hasIcon(chip.icon);
        this._icon.visible = icon;
        if (icon)
            this._icon.icon_name = chip.icon;
        this._ring.visible = chip.ring !== undefined;
        if (chip.ring !== undefined)
            this._ring.setValue(chip.ring, TONE_RGB[chip.tone], animate);
        else
            this._ring.setValue(null);
        this._label.visible = !!chip.text;
        this._label.text = chip.text ?? '';
        this._badge.visible = !!chip.badge;
        this._badge.text = `${chip.badge ?? ''}`;
        this._paintDots(chip.dots ?? []);
    }

    // Status dots stay still to avoid driving the compositor while jobs run.
    _paintDots(dots) {
        this._dots.visible = dots.length > 0;
        while (this._dots.get_n_children() > dots.length)
            this._dots.get_last_child().destroy();
        while (this._dots.get_n_children() < dots.length)
            this._dots.add_child(new St.Widget({width: 8, height: 5, y_align: Clutter.ActorAlign.CENTER}));
        this._dots.get_children().forEach((dot, index) => {
            dot.style_class = `notchboard-ext-dot ${dots[index]}`;
        });
    }

    destroy() {
        this.button.destroy();
    }
}

// Same shape: same element types, ids (tiles' and pills' too) and list
// lengths, in the same order. Built with JSON so no id can imitate another
// panel's separators.
function shape(panel) {
    return JSON.stringify(panel.items.map(item => [item.type, item.id ?? null,
        (item.tiles ?? item.pills ?? []).map(entry => entry.id), item.gauges?.length ?? 0]));
}

// The card that drops from a chip on click, in the bell's black. Notch chips
// drop it down; corner chips open it upward, as the AirPods card does.
export class ExtensionPanel {
    constructor(button, where, {activate, openChanged}) {
        this._activate = activate;
        const notch = where === 'notch';
        this.menu = new PopupMenu.PopupMenu(button, notch ? 0.5 : 0, notch ? St.Side.TOP : St.Side.BOTTOM);
        if (!notch)
            this.menu.setSourceAlignment(0);
        this.menu.actor.add_style_class_name('notchboard-bell-menu');
        Main.uiGroup.add_child(this.menu.actor);
        this.menu.actor.hide();
        this._manager = new PopupMenu.PopupMenuManager(button);
        this._manager.addMenu(this.menu);
        this.box = new St.BoxLayout({vertical: true,
            style_class: `notchboard-bell-panel notchboard-ext-panel ${notch ? '' : 'notchboard-power-panel'}`});
        this._title = new St.Label({style_class: 'notchboard-bell-heading notchboard-ext-heading'});
        this.box.add_child(this._title);
        this._items = new St.BoxLayout({vertical: true, style_class: 'notchboard-ext-items'});
        this.box.add_child(this._items);
        this.menu.box.add_child(this.box);
        this._elements = [];
        this.menu.connect('open-state-changed', (_menu, open) => {
            setClass(button, 'open', open);
            if (open)
                button.add_style_pseudo_class('checked');
            else
                button.remove_style_pseudo_class('checked');
            openChanged(open);
        });
    }

    get isOpen() {
        return this.menu.isOpen;
    }

    activate(id, value, uri) {
        if (uri)
            this.menu.close();
        this._activate(id, value, uri);
    }

    update(panel) {
        this._title.text = panel.title;
        const signature = shape(panel);
        if (signature !== this._shape) {
            this._shape = signature;
            this._items.destroy_all_children();
            this._elements = panel.items.map(item => {
                const element = extensionPanelElements[item.type](item, this);
                this._items.add_child(element.actor);
                return element;
            });
        } else {
            panel.items.forEach((item, index) => this._elements[index].update(item));
        }
        if (this.isOpen)
            this.fit();
    }

    // Nothing scrolls: elements that would run off the screen are left out,
    // from the last whole one that fits.
    fit() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        let room = monitor.height - 120 - this._title.get_preferred_height(-1)[1];
        const spacing = this._items.get_theme_node().get_length('spacing');
        for (const {actor} of this._elements) {
            actor.show();
            const [, height] = actor.get_preferred_height(this.box.width > 0 ? this.box.width : -1);
            room -= height + spacing;
            actor.visible = room >= 0;
        }
    }

    toggle() {
        if (this.menu.isOpen) {
            this.menu.close();
            return;
        }
        this.fit();
        this.menu.open();
    }

    close() {
        this.menu.close();
    }

    destroy() {
        if (this.menu.isOpen)
            this.menu.close();
        this.menu.destroy();
    }
}

// The live card: an expansion under the notch, like Copy code, with a title,
// a line of text, an optional progress bar and up to two buttons. It shares
// the notch's visibility and ears and never takes the keyboard on arrival.
export class LiveCard {
    constructor(desktop, onResult) {
        this._desktop = desktop;
        this._onResult = onResult;
        this.active = false;
        this.owner = null;
        this.offer = null;
        this._generation = 0;
        this.actor = new St.Widget({layout_manager: new Clutter.BinLayout(),
            clip_to_allocation: true, visible: false, x_align: Clutter.ActorAlign.CENTER});
        this._content = new St.Button({style_class: 'notchboard-card', x_expand: true,
            y_align: Clutter.ActorAlign.START, can_focus: false});
        this.actor.add_child(this._content);
        const box = new St.BoxLayout({vertical: true, style_class: 'notchboard-card-box', x_expand: true});
        this._content.set_child(box);
        const top = new St.BoxLayout({style_class: 'notchboard-card-top'});
        this._art = new St.Bin({style_class: 'notchboard-card-art', y_align: Clutter.ActorAlign.CENTER});
        top.add_child(this._art);
        const titles = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._title = ellipsized({style_class: 'notchboard-card-title'});
        this._text = ellipsized({style_class: 'notchboard-code-caption notchboard-card-text'});
        titles.add_child(this._title);
        titles.add_child(this._text);
        top.add_child(titles);
        this._buttons = new St.BoxLayout({style_class: 'notchboard-card-buttons', y_align: Clutter.ActorAlign.CENTER});
        top.add_child(this._buttons);
        box.add_child(top);
        this._track = new St.Widget({style_class: 'notchboard-code-track', layout_manager: new Clutter.BinLayout(),
            x_expand: true, height: 2, clip_to_allocation: true});
        this._fill = new St.Widget({style_class: 'notchboard-card-fill', height: 2, x_expand: true});
        this._fill.set_pivot_point(0, 0.5);
        this._track.add_child(this._fill);
        box.add_child(this._track);
        this._content.connect('clicked', () => {
            if (!this.active)
                return;
            // A card with an address opens it; any other click puts it away.
            if (this.offer.uri) {
                this._desktop.extensions?.openUri(this.offer.uri);
                this.close('opened');
            } else {
                this.close('dismissed');
            }
        });
        this.actor.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            this.close('dismissed');
            return Clutter.EVENT_STOP;
        });
    }

    _animate() {
        return !!this._desktop.owner._duration();
    }

    show(owner, offer) {
        this._stop();
        const generation = ++this._generation;
        this.active = true;
        this.owner = owner;
        this._present(offer);
        this._remaining = offer.seconds * 1000;
        const duration = this._animate() ? 380 : 0;
        const from = this.actor.visible ? this.actor.height : 0;
        this.actor.remove_all_transitions();
        this._content.remove_all_transitions();
        this.actor.show();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const width = CARD_WIDTH * scale;
        const [, height] = this._content.get_preferred_height(width);
        this.actor.set({width: Math.min(width, Math.max(0, this._desktop.notch.width - 24 * scale)), height: from});
        this._content.opacity = duration ? 0 : 255;
        this.actor.ease({width, height, duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        this._content.ease({opacity: 255, duration: duration ? 220 : 0, delay: duration ? 100 : 0});
        let previous = GLib.get_monotonic_time();
        // The countdown waits while the pointer is on the notch, as Copy code's does.
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            const now = GLib.get_monotonic_time();
            if (!this._desktop.notch.hover)
                this._remaining -= (now - previous) / 1000;
            previous = now;
            if (generation !== this._generation)
                return GLib.SOURCE_REMOVE;
            if (this._remaining <= 0) {
                this._timer = 0;
                this.close('expired');
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
        this._desktop._syncIsland();
    }

    // Same id, new fields: redrawn in place, the countdown carries on.
    update(offer) {
        if (!this.active)
            return;
        this._present(offer);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [, height] = this._content.get_preferred_height(CARD_WIDTH * scale);
        if (Math.abs(height - this.actor.height) > 0.5 && !this.actor.get_transition('height'))
            this.actor.ease({height, duration: this._animate() ? 160 : 0, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
    }

    _present(offer) {
        this.offer = offer;
        const animate = this._animate();
        this._art.child = art(offer, 18, 24);
        this._art.visible = !!this._art.child;
        setTone(this._art, offer.tone);
        this._title.text = offer.title;
        this._text.text = offer.text ?? '';
        this._text.visible = !!offer.text;
        this._content.accessible_name = [offer.title, offer.text].filter(Boolean).join(': ');
        this._content.reactive = true;
        setClass(this._content, 'linked', !!offer.uri);
        this._buttons.destroy_all_children();
        offer.actions.forEach((action, index) => {
            const button = new St.Button({label: action.label, can_focus: true,
                style_class: `notchboard-card-button${index === 0 ? ' primary' : ''}`});
            button.connect('clicked', () => {
                if (!this.active)
                    return;
                this.owner?.activate(action.id, null, action.uri);
                this.close(action.uri ? 'opened' : 'dismissed');
            });
            this._buttons.add_child(button);
        });
        this._buttons.visible = offer.actions.length > 0;
        this._track.visible = offer.progress !== undefined;
        setTone(this._fill, offer.tone);
        const busy = offer.progress === 'busy';
        if (busy && animate) {
            this._fill.scale_x = 0.3;
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            loop(this._fill, 'translation-x', 0, {translation_x: (CARD_WIDTH - 12) * scale * 0.7, duration: 1100,
                mode: Clutter.AnimationMode.EASE_IN_OUT_SINE, autoReverse: true});
        } else {
            stopLoop(this._fill, 'translation-x', 0);
            this._fill.scale_x = busy ? 0.3 : Math.max(0, Math.min(1, offer.progress ?? 0));
        }
    }

    _stop() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    // `result` goes to the extension that owns the card; null closes quietly,
    // as when the extension itself withdraws the offer.
    close(result, instant = false) {
        if (!this.active)
            return;
        const {owner, offer} = this;
        this._stop();
        this.active = false;
        this.owner = null;
        const generation = ++this._generation;
        const focus = global.stage.get_key_focus();
        if (focus && this.actor.contains(focus))
            global.stage.set_key_focus(null);
        this._content.reactive = false;
        stopLoop(this._fill, 'translation-x', 0);
        this.actor.remove_all_transitions();
        this._content.remove_all_transitions();
        const duration = !instant && this._animate() ? 300 : 0;
        this._content.ease({opacity: 0, duration: duration ? 160 : 0});
        this.actor.ease({height: 0, width: 0, duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (this._destroyed || generation !== this._generation)
                    return;
                this.actor.hide();
                this._buttons.destroy_all_children();
            }});
        this._desktop._syncIsland();
        if (result)
            this._onResult(owner, offer.id, result);
    }

    destroy() {
        this._destroyed = true;
        this.active = false;
        this._generation++;
        this._stop();
        this.actor.destroy();
    }
}
