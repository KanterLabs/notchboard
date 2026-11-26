import Clutter from 'gi://Clutter';
import St from 'gi://St';

// Battery rings shared by the AirPods menu and connect card.
export const LOW = 20;
const GREEN = [0.19, 0.82, 0.35];
const RED = [1, 0.23, 0.19];

export function ring(size, width) {
    const area = new St.DrawingArea({width: size, height: size, style_class: 'notchboard-pods-ring',
        y_align: Clutter.ActorAlign.CENTER});
    area.level = -1;
    area.connect('repaint', () => {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const radius = Math.min(w, h) / 2 - width / 2;
        cr.setLineWidth(width);
        cr.setSourceRGBA(0.23, 0.23, 0.24, 1);
        cr.arc(w / 2, h / 2, radius, 0, 2 * Math.PI);
        cr.stroke();
        if (area.level >= 0) {
            cr.setSourceRGBA(...(area.level <= LOW ? RED : GREEN), 1);
            cr.setLineCap(1);
            cr.arc(w / 2, h / 2, radius, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.max(0.02, area.level / 100));
            cr.stroke();
        }
        cr.$dispose();
    });
    area.setLevel = level => {
        area.level = level;
        area.queue_repaint();
    };
    return area;
}

export const text = level => level >= 0 ? `${level}%` : '—';
