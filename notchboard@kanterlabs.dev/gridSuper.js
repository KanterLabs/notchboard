import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// The Super key on its own: a tap opens or closes search, a hold shows the map,
// and a chord does neither. Mixed into the Notchboard runtime class.
export const gridSuper = {
    // Super on its own does two things: a quick tap opens or closes search,
    // and holding it shows the map until it is released. In a chord it does
    // neither, and Super + arrows shows the map as it navigates.
    _superPressed() {
        const search = this._desktop?.spotlight;
        // Any other open menu keeps Super to itself.
        if (Main.actionMode === Shell.ActionMode.POPUP && !search?.visible)
            return;
        this._superHeld = true;
        this._superTap = true;
        this._superWasPinned = !!this._map && !!this._mapPinned;
        this._superSeen = {time: GLib.get_monotonic_time(), ...this._pointer()};
        this._watchSuperRelease();
        let hold = this._settings.get_int('super-hold-ms');
        if (this._superWasPinned) {
            // A pinned map is already up; releasing Super dismisses it.
            this._superTap = false;
            this._peekGrid();
            return;
        }
        if (Main.overview.visible) {
            // Leaving the overview is all a tap does there.
            this._superTap = false;
            Main.overview.hide();
            hold = Math.max(hold, 300);
        }
        this._superHold = this._later(hold, () => {
            this._superHold = 0;
            this._superTap = false;
            // Showing the map closes search.
            if (this._superHeld && (Main.actionMode === Shell.ActionMode.NORMAL || search?.visible))
                this._peekGrid();
        });
    },

    _superReleased() {
        this._superHeld = false;
        this._cancel(this._superHold);
        this._superHold = 0;
        // A pinned map stays, but the corner island folds back down.
        this._syncCorner();
        if (!this._superTap)
            return;
        this._superTap = false;
        const search = this._desktop?.spotlight;
        if (search?.visible)
            search.close();
        else if (Main.actionMode === Shell.ActionMode.NORMAL)
            search?.open();
    },

    // Super turned out to be part of a chord: no search, and no map either
    // unless the chord itself shows it.
    _superChord() {
        this._superTap = false;
        this._cancel(this._superHold);
        this._superHold = 0;
    },

    _watchSuperRelease() {
        // Modifier releases can also go straight to Wayland clients. Watch
        // compositor modifier state only while Super is down; no idle polling.
        this._later(16, () => {
            const modifiers = global.get_pointer()[2];
            if (!(modifiers & Clutter.ModifierType.MOD4_MASK))
                this._superReleased();
            else if (this._superTap || this._superHold)
                this._senseChord(modifiers);
            if (this._superHeld)
                this._watchSuperRelease();
        });
    },

    // A key pressed with Super held may go straight to the focused
    // application (a terminal's Super + T, say) and never reach the Shell. It
    // still resets the idle clock, as all input does, so input since the last
    // look that was not the pointer moving means a chord. A pointer button or
    // another modifier shows in the modifier state itself.
    _senseChord(modifiers) {
        const seen = this._superSeen;
        const now = GLib.get_monotonic_time();
        const sinceLook = (now - seen.time) / 1000;
        const {x, y} = this._pointer();
        const moved = x !== seen.x || y !== seen.y;
        Object.assign(seen, {time: now, x, y});
        const {SHIFT_MASK, CONTROL_MASK, MOD1_MASK, BUTTON1_MASK, BUTTON2_MASK, BUTTON3_MASK} = Clutter.ModifierType;
        if ((modifiers & (SHIFT_MASK | CONTROL_MASK | MOD1_MASK | BUTTON1_MASK | BUTTON2_MASK | BUTTON3_MASK)) ||
            (!moved && this._idle.get_idletime() + 3 < sinceLook))
            this._superChord();
    },

    // Unrounded, so the smallest movement of a resting hand still counts as
    // the pointer moving rather than as a key.
    _pointer() {
        const {x, y} = Clutter.get_default_backend().get_pointer_sprite(global.stage).get_coords();
        return {x, y};
    },

    _restoreSuperChord() {
        if (!this._superHeld)
            return;
        this._superChord();
        // A chord is not a standalone toggle. Retain the pin state from
        // before Super was pressed; navigation will show its normal preview.
        const wasPinned = this._superWasPinned;
        if (!wasPinned && this._mapPinned)
            this._hideMap(true);
        this._mapPinned = wasPinned;
        if (wasPinned && !this._map)
            this._showMap();
    },

    toggleSearch() {
        this._restoreSuperChord();
        const spotlight = this._desktop?.spotlight;
        if (!spotlight)
            return;
        if (spotlight.visible) {
            spotlight.close();
        } else if (Main.overview.visible) {
            Main.overview.hide();
            this._later(300, () => {
                if (Main.actionMode === Shell.ActionMode.NORMAL)
                    spotlight.open();
            });
        } else if (Main.actionMode === Shell.ActionMode.NORMAL) {
            // Another open menu keeps the keyboard; search waits its turn.
            spotlight.open();
        }
    },
};
