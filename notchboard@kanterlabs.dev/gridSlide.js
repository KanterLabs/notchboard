import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WorkspaceGroup} from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
import {COLUMNS} from './grid.js';

// The card-slide workspace switch.
// Mixed into the Notchboard runtime class; `this` is the extension.
export const gridSlide = {
    _duration() {
        return new Gio.Settings({schema_id: 'org.gnome.desktop.interface'})
            .get_boolean('enable-animations') ? this._settings.get_int('animation-ms') : 0;
    },

    _finishSlide(complete = true) {
        if (!this._slide)
            return;
        const slide = this._slide;
        this._slide = null;
        this._cancel(slide.timeout);
        for (const actor of slide.actors)
            actor.destroy();
        global.compositor.enable_unredirect();
        global.stage.queue_redraw();
        if (complete)
            slide.done();
    },

    _animateSwitch(from, to, done) {
        // Settle an interrupted transition immediately; never queue key presses.
        this._finishSlide();
        const duration = this._duration();
        if (!duration || this._resetting || Main.overview.visible) {
            done();
            return;
        }
        const wm = global.workspace_manager;
        const dx = Math.sign(to % COLUMNS - from % COLUMNS);
        const dy = Math.sign(Math.floor(to / COLUMNS) - Math.floor(from / COLUMNS));
        const slide = this._slide = {actors: [], done};
        const {EASE_IN_OUT_CUBIC, EASE_OUT_QUAD, EASE_IN_OUT_QUAD} = Clutter.AnimationMode;
        // Each step of a chained ease, unless the slide was settled meanwhile.
        const then = step => () => { if (this._slide === slide) step(); };
        global.compositor.disable_unredirect();
        try {
            for (const monitor of Main.layoutManager.monitors) {
                const container = new Clutter.Actor({x: monitor.x, y: monitor.y,
                    width: monitor.width, height: monitor.height, clip_to_allocation: true});
                slide.actors.push(container);
                Main.uiGroup.insert_child_above(container, this._desktop?.launcher ?? global.window_group);
                // Screens move like cards: they pull back a little, travel along
                // a strip over a dimmed wallpaper, and settle back to full size.
                const shade = new St.Widget({style: 'background-color: #000000;', opacity: 0,
                    width: monitor.width, height: monitor.height});
                const zoom = new Clutter.Actor({width: monitor.width, height: monitor.height,
                    pivot_point: new Graphene.Point({x: 0.5, y: 0.5})});
                const strip = new Clutter.Actor();
                container.add_child(shade);
                container.add_child(zoom);
                zoom.add_child(strip);
                const old = new WorkspaceGroup(wm.get_workspace_by_index(from), monitor, null);
                const next = new WorkspaceGroup(wm.get_workspace_by_index(to), monitor, null);
                strip.add_child(old);
                strip.add_child(next);
                const x = dx * (monitor.width + 48);
                const y = dy * (monitor.height + 48);
                next.set_position(x, y);
                strip.ease({translation_x: -x, translation_y: -y, duration, mode: EASE_IN_OUT_CUBIC});
                zoom.ease({scale_x: 0.92, scale_y: 0.92, duration: duration / 2, mode: EASE_OUT_QUAD,
                    onComplete: then(() => zoom.ease({scale_x: 1, scale_y: 1,
                        duration: duration / 2, mode: EASE_IN_OUT_QUAD}))});
                shade.ease({opacity: 90, duration: duration / 2, mode: EASE_OUT_QUAD,
                    onComplete: then(() => shade.ease({opacity: 0,
                        duration: duration / 2, mode: EASE_IN_OUT_QUAD}))});
            }
            slide.timeout = this._later(duration + 20, () => this._finishSlide());
        } catch (error) {
            this._finishSlide();
            console.error(`[Notchboard] slide: ${error.stack ?? error}`);
        }
    },
};
