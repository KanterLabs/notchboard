import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';

function uptime() {
    try {
        const [, bytes] = GLib.file_get_contents('/proc/uptime');
        const minutes = Math.floor(parseFloat(new TextDecoder().decode(bytes)) / 60);
        const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
        return days ? `Up ${days} d ${hours} h` : hours ? `Up ${hours} h ${minutes % 60} min` : `Up ${minutes} min`;
    } catch (_) {
        return '';
    }
}

// Headphones get their own icon and a green volume line, like AirPods' ring.
// The corner island menu and its media controls.
export const powerMenu = {
    _buildMenu() {
        this.menu = new PopupMenu.PopupMenu(this.button, 0, St.Side.BOTTOM);
        // Grow from the pill's left edge, so the slab lines up with the corner.
        this.menu.setSourceAlignment(0);
        this.menu.actor.add_style_class_name('notchboard-bell-menu');
        Main.uiGroup.add_child(this.menu.actor);
        this.menu.actor.hide();
        this._manager = new PopupMenu.PopupMenuManager(this.button);
        this._manager.addMenu(this.menu);
        this._panel = new St.BoxLayout({vertical: true, style_class: 'notchboard-bell-panel notchboard-power-panel'});
        this._panel.add_child(this._desktop.battery.label);
        this._buildMediaCard();
        this._panel.add_child(this._mediaCard);
        this._soundLabel = new St.Label({text: 'SOUND', style_class: 'notchboard-bell-group'});
        this._panel.add_child(this._soundLabel);
        this._output = this._slider('Volume');
        this._input = this._slider('Microphone');
        this._panel.add_child(this._output.row);
        this._panel.add_child(this._input.row);
        this._devices = new St.BoxLayout({vertical: true, style_class: 'notchboard-power-devices'});
        this._panel.add_child(this._devices);
        const tiles = new St.BoxLayout({style_class: 'notchboard-power-tiles'});
        tiles.layout_manager.homogeneous = true;
        this._tiles = {
            lock: this._tile('Lock', 'system-lock-screen-symbolic', () => this._run(() => this._actions.activateLockScreen())),
            suspend: this._tile('Sleep', 'weather-clear-night-symbolic', () => this._run(() => this._actions.activateSuspend())),
            restart: this._tile('Restart', 'system-reboot-symbolic', () => this._request(() => this._actions.activateRestart())),
            power: this._tile('Shut Down', 'system-shutdown-symbolic', () => this._request(() => this._actions.activatePowerOff()), 'danger'),
        };
        for (const tile of Object.values(this._tiles))
            tiles.add_child(tile);
        this._panel.add_child(tiles);
        const footer = new St.BoxLayout({style_class: 'notchboard-bell-footer'});
        this._uptime = new St.Label({style_class: 'notchboard-power-uptime', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        footer.add_child(this._uptime);
        this._logout = new St.Button({label: 'Log Out…', style_class: 'notchboard-bell-pill', can_focus: true});
        this._logout.connect('clicked', () => this._request(() => this._actions.activateLogout()));
        footer.add_child(this._logout);
        this._panel.add_child(footer);
        this.menu.box.add_child(this._panel);
        this._buildConfirm();
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open) {
                this.button.add_style_pseudo_class('checked');
            } else {
                this.button.remove_style_pseudo_class('checked');
                // Dismissing the island answers gnome-session like Cancel.
                if (this.confirming)
                    this._answer(null);
                this._showView(false);
            }
            this._queueConceal();
        });
    },

    _buildMediaCard() {
        this._mediaCard = new St.BoxLayout({style_class: 'notchboard-media-card', visible: false});
        this._mediaArt = new St.Icon({style_class: 'notchboard-media-art', y_align: Clutter.ActorAlign.CENTER});
        this._mediaCard.add_child(this._mediaArt);
        const titles = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._mediaTitle = new St.Label({style_class: 'notchboard-media-title'});
        this._mediaArtist = new St.Label({style_class: 'notchboard-media-artist'});
        for (const label of [this._mediaTitle, this._mediaArtist]) {
            label.clutter_text.ellipsize = 3;
            titles.add_child(label);
        }
        this._mediaCard.add_child(titles);
        const control = (icon, name, action) => {
            const button = new St.Button({style_class: 'notchboard-media-control', can_focus: true,
                accessible_name: name, y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({icon_name: icon, icon_size: 16})});
            button.connect('clicked', () => action(this._player));
            this._mediaCard.add_child(button);
            return button;
        };
        this._mediaPrev = control('media-skip-backward-symbolic', 'Previous', p => p?.previous());
        this._mediaPlay = control('media-playback-start-symbolic', 'Play or pause', p => p?.playPause());
        this._mediaNext = control('media-skip-forward-symbolic', 'Next', p => p?.next());
    },

    _watchPlayer(player) {
        player.connectObject('changed', () => this._syncMedia(), this);
        this._syncMedia();
    },

    // The playing player wins; otherwise the last one with a track, paused.
    _syncMedia() {
        if (this._destroyed)
            return;
        const players = this._media.players.filter(p => p.trackTitle);
        const player = this._player = players.find(p => p.status === 'Playing') ?? players.at(-1) ?? null;
        const playing = player?.status === 'Playing';
        const artists = player?.trackArtists?.filter(Boolean).join(', ') ?? '';
        const title = player?.trackTitle ?? '';
        const was = this._nowPlaying.visible;
        this._nowPlaying.visible = playing;
        this._nowPlayingLabel.text = artists ? `${title} · ${artists}` : title;
        this.button.accessible_name = playing ? `Power and sound, playing ${this._nowPlayingLabel.text}` : 'Power and sound';
        this._mediaCard.visible = !!player;
        if (player) {
            this._mediaTitle.text = title;
            this._mediaArtist.text = artists || player.app?.get_name() || '';
            this._mediaArtist.visible = !!this._mediaArtist.text;
            const url = player.trackCoverUrl;
            this._mediaArt.gicon = url ? new Gio.FileIcon({file: Gio.File.new_for_uri(url)})
                : player.app?.get_icon() ?? new Gio.ThemedIcon({name: 'audio-x-generic-symbolic'});
            this._mediaPlay.child.icon_name = playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
            this._mediaPrev.reactive = player.canGoPrevious;
            this._mediaNext.reactive = player.canGoNext;
            this._mediaPrev.opacity = player.canGoPrevious ? 255 : 90;
            this._mediaNext.opacity = player.canGoNext ? 255 : 90;
        }
        if (was !== playing && !this._level.visible)
            this._resize();
    },

    // Ease the pill between widths when its contents change.
    _resize() {
        const notch = this.notch;
        if (!notch.get_stage() || !notch.visible)
            return;
        const from = notch.width;
        notch.remove_transition('width');
        notch.width = -1;
        const [, to] = notch.get_preferred_width(-1);
        notch.width = from;
        notch.ease({width: to, duration: this._desktop.owner._duration() ? 220 : 0,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC, onComplete: () => { notch.width = -1; }});
    },

    _slider(name) {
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
        const entry = {row, slider, icon, value, stream: null};
        slider.connect('notify::value', () => {
            if (!this._syncing && entry.stream)
                this._setVolume(entry.stream, slider.value);
        });
        return entry;
    },

    _tile(label, iconName, action, extra = '') {
        const tile = new St.Button({style_class: `notchboard-power-tile ${extra}`, can_focus: true,
            x_expand: true, accessible_name: label});
        const box = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER});
        box.add_child(new St.Bin({style_class: 'notchboard-power-disc', x_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: iconName, icon_size: 16})}));
        box.add_child(new St.Label({text: label, style_class: 'notchboard-power-tile-label',
            x_align: Clutter.ActorAlign.CENTER}));
        tile.set_child(box);
        tile.connect('clicked', action);
        return tile;
    },

    toggle() {
        if (this.menu.isOpen) {
            this.menu.close();
            return;
        }
        this._showView(false);
        this._desktop.airpods.menu.close();
        this._uptime.text = uptime();
        this._syncDevices();
        this.menu.open();
    },

    _syncActions() {
        const a = this._actions;
        this._tiles.lock.visible = a.can_lock_screen;
        this._tiles.suspend.visible = a.can_suspend;
        this._tiles.restart.visible = a.can_restart;
        this._tiles.power.visible = a.can_power_off;
        this._logout.visible = a.can_logout;
    },
};
