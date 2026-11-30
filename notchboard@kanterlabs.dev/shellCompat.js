import * as Config from 'resource:///org/gnome/shell/misc/config.js';

// GNOME 50 is Wayland-only and takes input from reactive actors alone, so it
// dropped the X11 input-region option that GNOME 49 still honours (and that
// 50 rejects as an unknown parameter).
const INPUT_REGION = Number.parseInt(Config.PACKAGE_VERSION, 10) < 50;

// Layout-manager chrome parameters for this Shell. Actors that must let
// clicks through stay non-reactive, which is what 50 relies on.
export function chromeParams(affectsInputRegion) {
    return INPUT_REGION ? {affectsInputRegion, trackFullscreen: false} : {trackFullscreen: false};
}
