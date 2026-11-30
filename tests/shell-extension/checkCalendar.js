import GLib from 'gi://GLib';

const cells = calendar => calendar._grid.get_children().slice(1).flatMap(week => week.get_children());
const days = calendar => cells(calendar).filter(cell => !cell.has_style_class_name('other'));
const labelOf = cell => cell.get_child().get_first_child().text;

// Stands in for GNOME's calendar service, which the isolated session lacks.
function fakeSource(events) {
    const overlaps = (event, begin, end) => event.date < end && event.end > begin;
    return {
        hasCalendars: true,
        isLoading: false,
        ranges: [],
        requestRange(begin, end) { this.ranges.push([begin, end]); },
        getEvents: (begin, end) => events.filter(event => overlaps(event, begin, end)),
        hasEvents(day) {
            const begin = new Date(day.getFullYear(), day.getMonth(), day.getDate());
            return events.some(event => overlaps(event, begin, new Date(begin.getTime() + 86400000)));
        },
        connectObject() {},
        disconnectObject() {},
        destroy() {},
    };
}

export async function checkCalendar({desktop, wait, check, capture, clickActor}) {
    const calendar = desktop.calendar;
    const now = GLib.DateTime.new_now_local();
    check(desktop.notch.contains(calendar.button) && calendar.dateLabel.text === now.format('%a %-d') &&
        calendar.dateLabel.get_transformed_position()[0] < desktop._clockLabel.get_transformed_position()[0],
    `Notch shows the day in front of the time: ${calendar.dateLabel.text} ${desktop._clockLabel.text}`);
    check(calendar.button.accessible_name === `Calendar, ${now.format('%A, %B %-d')}`,
        `Clock button names the full date: ${calendar.button.accessible_name}`);

    await clickActor(calendar.button);
    await wait(300);
    const inMonth = new Date(now.get_year(), now.get_month(), 0).getDate();
    check(calendar.menu.isOpen && !desktop.expanded && calendar.button.has_style_pseudo_class('checked'),
        'Clicking the clock drops a month view with the drawer closed');
    check(calendar._title.text === now.format('%OB %Y') && days(calendar).length === inMonth,
        `Month view shows this month: ${calendar._title.text} with ${days(calendar).length} days`);
    const today = cells(calendar).filter(cell => cell.has_style_class_name('today'));
    check(today.length === 1 && labelOf(today[0]) === String(now.get_day_of_month()) && !calendar._todayButton.visible,
        'Today is ringed and the Today pill hides while it is selected');
    // The isolated bus may activate Evolution's default calendars or none.
    check(calendar._events.visible === calendar._eventSource.hasCalendars,
        `The event list shows only when calendars exist: ${calendar._eventSource.hasCalendars}`);
    calendar.menu.close();
    await wait(300);
    check(!calendar.menu.isOpen && !calendar.button.has_style_pseudo_class('checked'), 'Month view closes');

    // Swap in events: one today, one all day tomorrow.
    calendar._eventSource.destroy();
    const base = new Date(now.get_year(), now.get_month() - 1, now.get_day_of_month());
    const source = calendar._eventSource = fakeSource([
        {summary: 'Standup', date: new Date(base.getTime() + 9.5 * 3600000), end: new Date(base.getTime() + 10 * 3600000)},
        {summary: 'Holiday', date: new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1),
            end: new Date(base.getFullYear(), base.getMonth(), base.getDate() + 2)},
    ]);
    await clickActor(calendar.button);
    await wait(300);
    const rows = () => calendar._events.get_children().filter(actor => actor.has_style_class_name('notchboard-cal-event'));
    check(calendar._events.visible && calendar._events.get_first_child().text === 'Today' &&
        rows().length === 1 && rows()[0].accessible_name.startsWith('Standup, '),
    `Today's events list under the month: ${rows().map(row => row.accessible_name)}`);
    check(source.ranges.length > 0 && source.ranges.at(-1)[0] <= new Date(now.get_year(), now.get_month() - 1, 1),
        'The whole visible grid is requested from the calendar service');
    const todayCell = cells(calendar).find(cell => cell.has_style_class_name('today'));
    check(todayCell.get_child().get_last_child().opacity === 255, 'Days with events carry a dot');
    await capture('calendar');

    const next = calendar._title.get_parent().get_last_child();
    await clickActor(next);
    await wait(200);
    const following = GLib.DateTime.new_local(now.get_year(), now.get_month(), 1, 0, 0, 0).add_months(1);
    check(calendar._title.text === following.format('%OB %Y') && calendar._todayButton.visible,
        `Next month navigates and offers Today: ${calendar._title.text}`);
    await clickActor(calendar._todayButton);
    await wait(200);
    check(calendar._title.text === now.format('%OB %Y') && !calendar._todayButton.visible, 'Today returns to this month');
    if (base.getMonth() === new Date(base.getTime() + 86400000).getMonth()) {
        const tomorrow = days(calendar).find(cell => labelOf(cell) === String(now.get_day_of_month() + 1));
        await clickActor(tomorrow);
        await wait(200);
        const tomorrowCell = days(calendar).find(cell => labelOf(cell) === String(now.get_day_of_month() + 1));
        check(tomorrowCell.has_style_class_name('selected') && calendar._events.get_first_child().text === 'Tomorrow' &&
            rows()[0]?.accessible_name === 'Holiday, All day',
        `Clicking a day selects it and lists its events: ${rows().map(row => row.accessible_name)}`);
    }
    desktop.toggleNotch();
    await wait(300);
    check(!calendar.menu.isOpen, 'Hiding the islands closes the month view');
    desktop.toggleNotch();
    await wait(400);
}
