import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const GLANCE_WIDTH = 260;

// The glance: the corner island grows with the map while Super is held.
// Mixed into PowerIsland; `this` is the island.
export const powerGlance = {
    // Super held: grow with the map, then fold back down when it goes. Only
    // geometry overshoots; an overshooting opacity wraps and flashes.
    setExpanded(expand) {
        if (this._destroyed)
            return;
        expand = expand && this.revealed && this.notch.visible && !!this.notch.get_stage() &&
            !this.menu.isOpen && !this.confirming && !Main.sessionMode.isLocked;
        if (expand === this.expanded)
            return;
        this.expanded = expand;
        // The glance shows the charge too, so it takes over from the row.
        if (expand)
            this._endCharge();
        const glance = this._glance, box = this._glanceBox, notch = this.notch;
        const fromHeight = glance.visible ? glance.height : 0;
        const fromWidth = notch.width;
        glance.remove_all_transitions();
        box.remove_all_transitions();
        notch.remove_transition('width');
        if (expand) {
            this._fitGlance();
            if (!fromHeight)
                box.opacity = 0;
        }
        // The island's width with or without the glance.
        glance.visible = expand;
        notch.width = -1;
        const [, toWidth] = notch.get_preferred_width(-1);
        notch.width = fromWidth;
        glance.show();
        glance.height = fromHeight;
        const duration = this._desktop.owner._duration() ? expand ? 340 : 190 : 0;
        const {EASE_OUT_BACK, EASE_OUT_QUAD, EASE_IN_CUBIC} = Clutter.AnimationMode;
        const mode = expand ? EASE_OUT_BACK : EASE_IN_CUBIC;
        notch.ease({width: toWidth, duration, mode, onComplete: () => { notch.width = -1; }});
        glance.ease({height: expand ? this._glanceHeight : 0, duration, mode,
            onComplete: () => {
                if (!expand)
                    glance.hide();
            }});
        // The contents fade in as the edge passes them, and out before it shuts.
        box.ease({opacity: expand ? 255 : 0, delay: expand ? duration / 6 : 0, duration: duration / 2,
            mode: EASE_OUT_QUAD});
    },

    // Holding Super grows the island up out of its corner, as the map grows
    // out of the notch: a glance at the track, the volume and the battery.
    // The contents keep their own size in a fixed layout and stay put on
    // screen while the island's top edge rises over them, as the notch's
    // drawer does on its way down.
    _buildGlance() {
        this.expanded = false;
        this._glance = new St.Widget({layout_manager: new Clutter.FixedLayout(), clip_to_allocation: true,
            visible: false, height: 0});
        const box = this._glanceBox = new St.BoxLayout({vertical: true, style_class: 'notchboard-glance'});
        this._glance.add_child(box);
        this._glanceTrack = new St.BoxLayout({style_class: 'notchboard-glance-track'});
        this._glanceArt = new St.Icon({style_class: 'notchboard-glance-art', y_align: Clutter.ActorAlign.CENTER});
        this._glanceTrack.add_child(this._glanceArt);
        const titles = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._glanceTitle = new St.Label({style_class: 'notchboard-media-title'});
        this._glanceArtist = new St.Label({style_class: 'notchboard-media-artist'});
        for (const label of [this._glanceTitle, this._glanceArtist]) {
            label.clutter_text.ellipsize = 3;
            titles.add_child(label);
        }
        this._glanceTrack.add_child(titles);
        box.add_child(this._glanceTrack);
        const meter = () => {
            const row = new St.BoxLayout({style_class: 'notchboard-glance-row'});
            const icon = new St.Icon({style_class: 'notchboard-power-icon', y_align: Clutter.ActorAlign.CENTER});
            const track = new St.Widget({style_class: 'notchboard-glance-meter', x_expand: true,
                y_align: Clutter.ActorAlign.CENTER, layout_manager: new Clutter.BinLayout()});
            const fill = new St.Widget({style_class: 'notchboard-glance-meter-fill', x_expand: true});
            fill.set_pivot_point(0, 0.5);
            track.add_child(fill);
            const value = new St.Label({style_class: 'notchboard-power-label notchboard-glance-value',
                y_align: Clutter.ActorAlign.CENTER});
            for (const actor of [icon, track, value])
                row.add_child(actor);
            return {row, icon, fill, value};
        };
        this._glanceVolume = meter();
        box.add_child(this._glanceVolume.row);
        // The battery's time left sits beneath its bar, so both bars match.
        const battery = this._glanceBattery = meter();
        battery.group = new St.BoxLayout({vertical: true, style_class: 'notchboard-glance-group'});
        battery.estimate = new St.Label({style_class: 'notchboard-glance-note'});
        battery.group.add_child(battery.row);
        battery.group.add_child(battery.estimate);
        box.add_child(battery.group);
        // Bottom-anchored: the contents hold still while the edge sweeps.
        this._glance.connect('notify::height', () => {
            box.translation_y = Math.round(this._glance.height - (this._glanceHeight ?? 0));
            this.position();
        });
    },

    // Fill the glance and size it: at least as wide as the pill, so it spans
    // the island.
    _fitGlance() {
        this._syncGlance();
        const box = this._glanceBox;
        const [, statusWidth] = this._status.get_preferred_width(-1);
        box.width = Math.max(GLANCE_WIDTH, statusWidth);
        [, this._glanceHeight] = box.get_preferred_height(box.width);
    },

    // A track that starts or stops while Super is held resizes the glance.
    _refitGlance() {
        const before = this._glanceHeight;
        this._fitGlance();
        if (this._glanceHeight === before)
            return;
        this._glance.remove_transition('height');
        this._glance.ease({height: this._glanceHeight, duration: this._desktop.owner._duration() ? 220 : 0,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
    },

    _syncGlance() {
        const player = this._player;
        this._glanceTrack.visible = !!player;
        if (player) {
            this._glanceTitle.text = this._mediaTitle.text;
            this._glanceArtist.text = this._mediaArtist.text;
            this._glanceArtist.visible = this._mediaArtist.visible;
            this._glanceArt.gicon = this._mediaArt.gicon;
        }
        const stream = this._output.stream;
        const volume = this._glanceVolume;
        const fraction = Math.min(1, this._fraction(stream));
        volume.icon.icon_name = this._volumeIconName(stream);
        volume.fill.scale_x = fraction;
        volume.value.text = `${Math.round(fraction * 100)}`;
        const battery = this._glanceBattery, reading = this._desktop.battery.reading;
        battery.group.visible = !!reading;
        if (reading) {
            battery.estimate.text = this._desktop.battery.estimate();
            battery.estimate.visible = !!battery.estimate.text;
            const percent = Math.round(reading.percentage);
            const tone = this._desktop.battery.tone;
            battery.icon.icon_name = this._desktop.battery.iconName();
            battery.fill.scale_x = Math.max(0, Math.min(1, percent / 100));
            battery.fill.set_style_class_name(`notchboard-glance-meter-fill${tone ? ` ${tone}` : ''}`);
            battery.value.text = `${percent}`;
        }
    },
};
