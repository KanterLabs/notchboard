import {ring} from './widgets.js';

// Battery rings shared by the AirPods menu and connect card.
export const LOW = 20;
const GREEN = [0.19, 0.82, 0.35];
const RED = [1, 0.23, 0.19];

// AirPods' rings: green, red at 20% or below, empty while a part is silent.
export function podRing(size, width) {
    const area = ring(size, width);
    area.setLevel = level => area.setValue(level >= 0 ? Math.max(0.02, level / 100) : null, level <= LOW ? RED : GREEN);
    return area;
}

export const text = level => level >= 0 ? `${level}%` : '—';
