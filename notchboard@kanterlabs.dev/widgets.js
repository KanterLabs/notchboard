import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';

import {TONES} from './extensionState.js';

// Pieces shared by the built-in islands and extension surfaces, so both
// draw the same rings, tiles, pills and sliders.

const SLIDER_MS = 100;

// A repeating animation that runs while the actor is on screen. Shell's ease()
// finishes at once for unmapped actors, so the loop (re)starts on mapping.
export function loop(actor, property, from, params) {
    if (!actor._loop)
        actor.connect('notify::mapped', () => {
            const current = actor._loop;
            if (current?.property && actor.mapped && !actor.get_transition(current.property)) {
                actor[current.property.replaceAll('-', '_')] = current.from;
                actor.ease({...current.params, repeatCount: -1});
            }
        });
    const running = actor._loop?.property === property && actor.get_transition(property);
    actor._loop = {property, from, params};
    if (!running && actor.mapped) {
        actor[property.replaceAll('-', '_')] = from;
        actor.ease({...params, repeatCount: -1});
    }
}

export function stopLoop(actor, property, rest) {
    if (actor._loop?.property === property)
        actor._loop = {property: null};
    actor.remove_transition(property);
    actor[property.replaceAll('-', '_')] = rest;
}

// The four tones, as iOS colours: white, grey, green and red.
export const TONE_RGB = {normal: [1, 1, 1], dim: [0.56, 0.56, 0.58], good: [0.19, 0.82, 0.35], low: [1, 0.23, 0.19]};
const TRACK = [0.23, 0.23, 0.24];
const SPIN_MS = 900;
const BUSY_ARC = 0.28;

// A battery-style ring: a grey track and a coloured arc from twelve o'clock.
// setValue(fraction, rgb) draws the arc; null leaves only the track, and
// 'busy' turns a short arc round and round (still, without animations).
export function ring(size, width, styleClass = 'notchboard-pods-ring') {
    const area = new St.DrawingArea({width: size, height: size, style_class: styleClass,
        y_align: Clutter.ActorAlign.CENTER});
    area.set_pivot_point(0.5, 0.5);
    area.value = null;
    area.rgb = TONE_RGB.normal;
    area.connect('repaint', () => {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const radius = Math.min(w, h) / 2 - width / 2;
        cr.setLineWidth(width);
        cr.setSourceRGBA(...TRACK, 1);
        cr.arc(w / 2, h / 2, radius, 0, 2 * Math.PI);
        cr.stroke();
        const sweep = area.value === 'busy' ? BUSY_ARC : area.value;
        if (sweep !== null && sweep !== undefined) {
            cr.setSourceRGBA(...area.rgb, 1);
            cr.setLineCap(1);
            cr.arc(w / 2, h / 2, radius, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * sweep);
            cr.stroke();
        }
        cr.$dispose();
    });
    area.setValue = (value, rgb = TONE_RGB.normal, animate = true) => {
        if (value === 'busy' && animate)
            loop(area, 'rotation-angle-z', 0, {rotation_angle_z: 360, duration: SPIN_MS, mode: Clutter.AnimationMode.LINEAR});
        else
            stopLoop(area, 'rotation-angle-z', 0);
        area.value = value;
        area.rgb = rgb;
        area.queue_repaint();
    };
    return area;
}

// A footer button, as in the bell and AirPods cards.
export function pill(label, action) {
    const button = new St.Button({label, style_class: 'notchboard-bell-pill', can_focus: true});
    button.connect('clicked', action);
    return button;
}

// A round icon over a caption, as in the power island's Lock and Sleep.
export function tile(label, iconName, action, extra = '') {
    const button = new St.Button({style_class: `notchboard-power-tile ${extra}`, can_focus: true,
        x_expand: true, accessible_name: label});
    const box = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER});
    button._icon = new St.Icon({icon_name: iconName, icon_size: 16});
    box.add_child(new St.Bin({style_class: 'notchboard-power-disc', x_align: Clutter.ActorAlign.CENTER,
        child: button._icon}));
    button._label = new St.Label({text: label, style_class: 'notchboard-power-tile-label',
        x_align: Clutter.ActorAlign.CENTER});
    box.add_child(button._label);
    button.set_child(box);
    button.connect('clicked', action);
    return button;
}

// A full-height slider with its icon drawn on the bar and the value beside it.
export function sliderRow(name) {
    const row = new St.BoxLayout({style_class: 'notchboard-power-row'});
    const holder = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true});
    const slider = new Slider.Slider(0);
    slider.add_style_class_name('notchboard-power-slider');
    slider.accessible_name = name;
    slider.x_expand = true;
    const icon = new St.Icon({style_class: 'notchboard-power-slider-icon', x_align: Clutter.ActorAlign.START,
        y_align: Clutter.ActorAlign.CENTER, reactive: false});
    holder.add_child(slider);
    holder.add_child(icon);
    row.add_child(holder);
    const value = new St.Label({style_class: 'notchboard-power-pct', y_align: Clutter.ActorAlign.CENTER});
    row.add_child(value);
    return {row, slider, icon, value};
}

export function setTone(actor, tone) {
    for (const name of TONES)
        actor.remove_style_class_name(`tone-${name}`);
    actor.add_style_class_name(`tone-${tone}`);
}

export function setClass(actor, name, on) {
    if (on)
        actor.add_style_class_name(name);
    else
        actor.remove_style_class_name(name);
}

// Icon names come from other programs. One the theme lacks would draw the
// broken-image placeholder, so it is left out instead.
let iconTheme = null;
let rescannedAt = 0;
export function hasIcon(name) {
    if (!name)
        return false;
    try {
        iconTheme ??= new St.IconTheme();
        const now = GLib.get_monotonic_time();
        if (now - rescannedAt > 5_000_000) {
            rescannedAt = now;
            iconTheme.rescan_if_needed();
        }
        return iconTheme.has_icon(name);
    } catch (_) {
        return false;
    }
}

export const iconOr = (name, fallback) => hasIcon(name) ? name : fallback;

export function ellipsized(props) {
    const label = new St.Label(props);
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
}

export function art(item, size, ringSize) {
    if (item.ring !== undefined) {
        const area = ring(ringSize, 3);
        area.setValue(item.ring, TONE_RGB[item.tone ?? 'normal']);
        return area;
    }
    if (hasIcon(item.icon))
        return new St.Icon({icon_name: item.icon, icon_size: size});
    return null;
}

// Panel elements. Each builds its actor once and updates it in place while
// the panel's shape stays the same, so a slider being dragged survives.
export const extensionPanelElements = {
    row(item, panel) {
        const button = new St.Button({style_class: 'notchboard-bell-row notchboard-ext-row', x_expand: true});
        const box = new St.BoxLayout({x_expand: true});
        const holder = new St.Bin({style_class: 'notchboard-ext-row-art', y_align: Clutter.ActorAlign.CENTER});
        const text = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const title = ellipsized({style_class: 'notchboard-bell-title'});
        const subtitle = ellipsized({style_class: 'notchboard-bell-body notchboard-ext-subtitle'});
        const hint = new St.Label({style_class: 'notchboard-bell-time', y_align: Clutter.ActorAlign.CENTER});
        text.add_child(title);
        text.add_child(subtitle);
        box.add_child(holder);
        box.add_child(text);
        box.add_child(hint);
        button.set_child(box);
        let current = item;
        button.connect('clicked', () => panel.activate(current.id, null, current.uri));
        const update = next => {
            current = next;
            const clickable = !!(next.id || next.uri);
            button.reactive = button.can_focus = clickable;
            setClass(button, 'static', !clickable);
            setTone(button, next.tone);
            holder.child = art(next, 14, 20);
            holder.visible = !!holder.child;
            title.text = next.title;
            subtitle.text = next.subtitle ?? '';
            subtitle.visible = !!next.subtitle;
            hint.text = next.hint ?? '';
            hint.visible = !!next.hint;
            button.accessible_name = [next.title, next.subtitle].filter(Boolean).join(': ');
        };
        update(item);
        return {actor: button, update};
    },
    toggle(item, panel) {
        const button = new St.Button({style_class: 'notchboard-bell-row notchboard-pods-toggle', x_expand: true,
            can_focus: true});
        const box = new St.BoxLayout({x_expand: true});
        const label = new St.Label({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const toggle = new PopupMenu.Switch(item.value);
        box.add_child(label);
        box.add_child(toggle);
        button.set_child(box);
        let current = item;
        button.connect('clicked', () => {
            // Flipped at once; the extension's next state confirms it.
            toggle.state = !toggle.state;
            panel.activate(current.id, toggle.state);
        });
        const update = next => {
            current = next;
            label.text = button.accessible_name = next.label;
            toggle.state = next.value;
        };
        update(item);
        return {actor: button, update};
    },
    slider(item, panel) {
        const entry = sliderRow(item.label);
        let current = item, syncing = false, pending = null, timer = 0;
        const send = () => {
            timer = 0;
            if (pending !== null)
                panel.activate(current.id, pending);
            pending = null;
        };
        entry.slider.connect('notify::value', () => {
            entry.value.text = `${Math.round(entry.slider.value * 100)}%`;
            if (syncing)
                return;
            // At most ten a second while dragging; the last value always goes.
            pending = Math.round(entry.slider.value * 1000) / 1000;
            if (!timer)
                timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SLIDER_MS, () => {
                    send();
                    return GLib.SOURCE_REMOVE;
                });
        });
        entry.row.connect('destroy', () => {
            if (timer)
                GLib.source_remove(timer);
            timer = 0;
            pending = null;
        });
        const update = next => {
            current = next;
            entry.slider.accessible_name = next.label;
            entry.icon.visible = hasIcon(next.icon);
            if (entry.icon.visible)
                entry.icon.icon_name = next.icon;
            if (entry.slider._dragging || timer)
                return;
            syncing = true;
            entry.slider.value = next.value;
            syncing = false;
            entry.value.text = `${Math.round(next.value * 100)}%`;
            setClass(entry.icon, 'low', next.value < 0.12);
        };
        update(item);
        return {actor: entry.row, update};
    },
    tiles(item, panel) {
        const box = new St.BoxLayout({style_class: 'notchboard-power-tiles'});
        box.layout_manager.homogeneous = true;
        let current = item;
        const tiles = item.tiles.map((_, index) => {
            const button = tile('', null, () => {
                const target = current.tiles[index];
                panel.activate(target.id, null, target.uri);
            });
            box.add_child(button);
            return button;
        });
        const update = next => {
            current = next;
            next.tiles.forEach((target, index) => {
                tiles[index]._label.text = tiles[index].accessible_name = target.label;
                const icon = hasIcon(target.icon);
                tiles[index]._icon.visible = icon;
                if (icon)
                    tiles[index]._icon.icon_name = target.icon;
            });
        };
        update(item);
        return {actor: box, update};
    },
    gauges(item) {
        const box = new St.BoxLayout({style_class: 'notchboard-pods-cells'});
        const cells = item.gauges.map(() => {
            const cell = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'notchboard-pods-cell'});
            const holder = new St.Widget({layout_manager: new Clutter.BinLayout(), x_align: Clutter.ActorAlign.CENTER});
            const area = ring(38, 3.5);
            const value = new St.Label({style_class: 'notchboard-pods-value',
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            holder.add_child(area);
            holder.add_child(value);
            const caption = ellipsized({style_class: 'notchboard-pods-caption', x_align: Clutter.ActorAlign.CENTER});
            cell.add_child(holder);
            cell.add_child(caption);
            box.add_child(cell);
            return {cell, area, value, caption};
        });
        const update = next => next.gauges.forEach((gauge, index) => {
            const {cell, area, value, caption} = cells[index];
            area.setValue(Math.max(0.02, gauge.value), TONE_RGB[gauge.tone]);
            value.text = `${Math.round(gauge.value * 100)}`;
            caption.text = `${gauge.label}${gauge.charging ? ' ⚡' : ''}`;
            cell.accessible_name = `${gauge.label} ${value.text}%`;
        });
        update(item);
        return {actor: box, update};
    },
    pills(item, panel) {
        const box = new St.BoxLayout({style_class: 'notchboard-bell-footer'});
        let current = item;
        const pills = item.pills.map((_, index) => pill('', () => {
            const target = current.pills[index];
            panel.activate(target.id, null, target.uri);
        }));
        // The first sits on the left, any others on the right, as in the bell.
        pills.forEach((button, index) => {
            if (index === 1)
                box.add_child(new St.Widget({x_expand: true}));
            box.add_child(button);
        });
        const update = next => {
            current = next;
            next.pills.forEach((target, index) => { pills[index].label = target.label; });
        };
        update(item);
        return {actor: box, update};
    },
    text(item) {
        const label = new St.Label({style_class: 'notchboard-ext-text'});
        label.clutter_text.line_wrap = true;
        label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        const update = next => {
            label.text = next.text;
            setTone(label, next.tone);
        };
        update(item);
        return {actor: label, update};
    },
    separator() {
        return {actor: new St.Widget({style_class: 'notchboard-ext-separator', x_expand: true}), update() {}};
    },
};
