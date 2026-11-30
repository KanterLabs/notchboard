import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Calendar from 'resource:///org/gnome/shell/ui/calendar.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {dayBounds, eventSpan, monthWeeks, sameDay, shiftMonth} from './calendarGrid.js';

const MAX_EVENTS = 4;
const CALENDAR_APP = 'org.gnome.Calendar.desktop';

const glibDate = date => GLib.DateTime.new_from_unix_local(Math.floor(date.getTime() / 1000));

// The clock in the notch: the day in grey before the time. Clicking it drops
// a month view under the island, the way the bell drops notifications, with
// events from GNOME's calendar service (Evolution Data Server).
export class CalendarMenu {
    constructor(desktop) {
        this._desktop = desktop;
        this.button = new St.Button({style_class: 'notchboard-clock-button', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER});
        const box = new St.BoxLayout({style_class: 'notchboard-clock-box'});
        this.dateLabel = new St.Label({style_class: 'notchboard-clock-date', y_align: Clutter.ActorAlign.CENTER});
        this.timeLabel = new St.Label({style_class: 'notchboard-clock', y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Current time'});
        box.add_child(this.dateLabel);
        box.add_child(this.timeLabel);
        this.button.set_child(box);
        this.button.connect('clicked', () => this.toggle());
        this._today = new Date();
        this._buildMenu();
    }

    _buildMenu() {
        this.menu = new PopupMenu.PopupMenu(this.button, 0.5, St.Side.TOP);
        this.menu.actor.add_style_class_name('notchboard-cal-menu');
        Main.uiGroup.add_child(this.menu.actor);
        this.menu.actor.hide();
        this._manager = new PopupMenu.PopupMenuManager(this.button);
        this._manager.addMenu(this.menu);
        const panel = new St.BoxLayout({vertical: true, style_class: 'notchboard-cal-panel', reactive: true});
        const header = new St.BoxLayout({style_class: 'notchboard-cal-header'});
        this._title = new St.Label({style_class: 'notchboard-cal-title', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._title);
        header.add_child(this._nav('go-previous-symbolic', 'Previous month', -1));
        header.add_child(this._nav('go-next-symbolic', 'Next month', 1));
        panel.add_child(header);
        this._grid = new St.BoxLayout({vertical: true, style_class: 'notchboard-cal-grid'});
        panel.add_child(this._grid);
        this._events = new St.BoxLayout({vertical: true, style_class: 'notchboard-cal-events'});
        panel.add_child(this._events);
        const footer = new St.BoxLayout({style_class: 'notchboard-cal-footer'});
        this._todayButton = this._pill('Today', () => this.show(new Date()));
        footer.add_child(this._todayButton);
        footer.add_child(new St.Widget({x_expand: true}));
        const app = Shell.AppSystem.get_default().lookup_app(CALENDAR_APP);
        if (app) {
            footer.add_child(this._pill('Open Calendar', () => {
                this.menu.close();
                app.activate();
            }));
        }
        panel.add_child(footer);
        panel.connect('scroll-event', (_actor, event) => {
            const direction = event.get_scroll_direction();
            if (direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.DOWN)
                this._shift(direction === Clutter.ScrollDirection.UP ? -1 : 1);
            return Clutter.EVENT_STOP;
        });
        this.menu.box.add_child(panel);
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this.button.add_style_pseudo_class('checked');
            else
                this.button.remove_style_pseudo_class('checked');
            this._desktop._syncIsland();
        });
    }

    _nav(icon, accessible, delta) {
        const button = new St.Button({style_class: 'notchboard-cal-nav', can_focus: true,
            accessible_name: accessible, child: new St.Icon({icon_name: icon, icon_size: 12})});
        button.connect('clicked', () => this._shift(delta));
        return button;
    }

    _pill(label, action) {
        const button = new St.Button({label, style_class: 'notchboard-cal-pill', can_focus: true});
        button.connect('clicked', action);
        return button;
    }

    // Created on first open so a session that never looks at the calendar
    // never asks the calendar service for anything.
    _source() {
        if (!this._eventSource) {
            this._eventSource = new Calendar.DBusEventSource();
            this._eventSource.connectObject(
                'changed', () => this._queueRender(),
                'notify::has-calendars', () => this._queueRender(), this);
        }
        return this._eventSource;
    }

    toggle() {
        if (this.menu.isOpen) {
            this.menu.close();
            return;
        }
        this.show(new Date());
        this.menu.open();
    }

    // Shows the month holding the day and selects it.
    show(date) {
        this._selected = date;
        this._year = date.getFullYear();
        this._month = date.getMonth();
        this._render();
    }

    _shift(delta) {
        [this._year, this._month] = shiftMonth(this._year, this._month, delta);
        const days = new Date(this._year, this._month + 1, 0).getDate();
        this._selected = new Date(this._year, this._month, Math.min(this._selected.getDate(), days));
        this._render();
    }

    // Called by the clock each minute; redraws only when the day turns over.
    tick(now) {
        if (sameDay(now, this._today))
            return;
        const wasToday = this._selected && sameDay(this._selected, this._today);
        this._today = now;
        if (!this.menu.isOpen)
            return;
        if (wasToday)
            this.show(now);
        else
            this._render();
    }

    _queueRender() {
        if (this._renderId || !this.menu.isOpen)
            return;
        this._renderId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._renderId = 0;
            this._render();
            return GLib.SOURCE_REMOVE;
        });
    }

    _render() {
        if (this._destroyed || this._year === undefined)
            return;
        const source = this._source();
        const weeks = monthWeeks(this._year, this._month, Shell.util_get_week_start());
        source.requestRange(dayBounds(weeks[0][0].date)[0], dayBounds(weeks.at(-1)[6].date)[1]);
        this._title.text = glibDate(new Date(this._year, this._month, 1)).format('%OB %Y');
        this._grid.destroy_all_children();
        const names = new St.BoxLayout({style_class: 'notchboard-cal-week'});
        for (const {date} of weeks[0]) {
            names.add_child(new St.Label({text: glibDate(date).format('%a'),
                style_class: 'notchboard-cal-weekday'}));
        }
        this._grid.add_child(names);
        for (const week of weeks) {
            const row = new St.BoxLayout({style_class: 'notchboard-cal-week'});
            for (const cell of week)
                row.add_child(this._day(cell, source));
            this._grid.add_child(row);
        }
        this._renderEvents(source);
        this._todayButton.visible = !sameDay(this._selected, this._today);
    }

    _day({date, inMonth}, source) {
        const classes = ['notchboard-cal-day'];
        if (!inMonth)
            classes.push('other');
        else if (sameDay(date, this._today))
            classes.push('today');
        else if (sameDay(date, this._selected))
            classes.push('selected');
        const button = new St.Button({style_class: classes.join(' '), can_focus: inMonth, reactive: inMonth,
            accessible_name: glibDate(date).format('%A, %B %-d')});
        const box = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER});
        box.add_child(new St.Label({text: String(date.getDate()), x_align: Clutter.ActorAlign.CENTER}));
        box.add_child(new St.Widget({style_class: 'notchboard-cal-dot', x_align: Clutter.ActorAlign.CENTER,
            opacity: inMonth && source.hasEvents(date) ? 255 : 0}));
        button.set_child(box);
        button.connect('clicked', () => {
            this._selected = date;
            this._render();
        });
        return button;
    }

    _heading(date) {
        const tomorrow = new Date(this._today.getFullYear(), this._today.getMonth(), this._today.getDate() + 1);
        if (sameDay(date, this._today))
            return 'Today';
        if (sameDay(date, tomorrow))
            return 'Tomorrow';
        return glibDate(date).format('%A, %B %-d');
    }

    _time(date) {
        const twelve = this._desktop._clockSettings?.get_string('clock-format') === '12h';
        return glibDate(date).format(twelve ? '%-l:%M %p' : '%H:%M');
    }

    // The selected day's events. Without any calendar account the section
    // stays out of the way entirely.
    _renderEvents(source) {
        this._events.destroy_all_children();
        this._events.visible = source.hasCalendars;
        if (!source.hasCalendars)
            return;
        this._events.add_child(new St.Label({text: this._heading(this._selected),
            style_class: 'notchboard-cal-heading'}));
        const events = source.getEvents(...dayBounds(this._selected));
        if (!events.length) {
            this._events.add_child(new St.Label({text: source.isLoading ? 'Loading…' : 'No events',
                style_class: 'notchboard-cal-empty'}));
            return;
        }
        for (const event of events.slice(0, MAX_EVENTS)) {
            const span = eventSpan(event, this._selected);
            const when = span.allDay ? 'All day'
                : span.until ? `Until ${this._time(span.until)}` : this._time(span.from);
            const row = new St.BoxLayout({style_class: 'notchboard-cal-event',
                accessible_name: `${event.summary}, ${when}`});
            row.add_child(new St.Widget({style_class: 'notchboard-cal-event-bar'}));
            const text = new St.BoxLayout({vertical: true, x_expand: true});
            text.add_child(new St.Label({text: event.summary ?? '', style_class: 'notchboard-cal-event-title'}));
            text.add_child(new St.Label({text: when, style_class: 'notchboard-cal-event-time'}));
            row.add_child(text);
            this._events.add_child(row);
        }
        if (events.length > MAX_EVENTS) {
            this._events.add_child(new St.Label({text: `${events.length - MAX_EVENTS} more`,
                style_class: 'notchboard-cal-empty'}));
        }
    }

    destroy() {
        this._destroyed = true;
        if (this._renderId)
            GLib.source_remove(this._renderId);
        this._renderId = 0;
        if (this._eventSource) {
            this._eventSource.disconnectObject(this);
            this._eventSource.destroy();
            this._eventSource = null;
        }
        this.menu.destroy();
        this.button.destroy();
    }
}
