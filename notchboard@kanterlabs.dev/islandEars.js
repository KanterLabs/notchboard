import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {chromeParams} from './shellCompat.js';

export const EDGE = 2;
export const EAR = 14;
// Slid this far past the edge when hidden, so nothing of an island shows.
export const HIDE_MARGIN = 24;

// Concave fillets that blend an island into the screen edge it hangs from.
// Each ear is a black square cut by a circle round its opposite corner,
// leaving only the `fill` corner, and follows the island as it moves, slides
// and hides. `place` maps the island's box to the ear's top-left corner.
export class IslandEars {
    constructor(island, specs) {
        this._island = island;
        this.ears = specs.map(({fill: [fx, fy], place}) => {
            const ear = new St.DrawingArea({width: EAR, height: EAR, reactive: false});
            ear.connect('repaint', () => {
                const cr = ear.get_context();
                const [w, h] = ear.get_surface_size();
                cr.setSourceRGBA(0, 0, 0, 1);
                cr.setFillRule(1); // even-odd: the square minus the circle
                cr.rectangle(0, 0, w, h);
                cr.newSubPath();
                cr.arc((1 - fx) * w, (1 - fy) * h, w, 0, 2 * Math.PI);
                cr.fill();
                cr.$dispose();
            });
            ear.place = place;
            Main.layoutManager.addTopChrome(ear, chromeParams(false));
            return ear;
        });
        island.connectObject(
            'notify::allocation', () => this.sync(),
            'notify::translation-y', () => this.sync(),
            'notify::visible', () => this.sync(),
            'notify::opacity', () => this.sync(), this);
        this.sync();
    }

    sync() {
        const island = this._island;
        for (const ear of this.ears) {
            const [x, y] = ear.place(island.x, island.y, island.width, island.height);
            ear.set_position(Math.round(x), Math.round(y));
            ear.translation_y = island.translation_y;
            ear.opacity = island.opacity;
            ear.visible = island.visible;
        }
    }

    destroy() {
        this._island.disconnectObject(this);
        for (const ear of this.ears)
            ear.destroy();
        this.ears = [];
    }
}
