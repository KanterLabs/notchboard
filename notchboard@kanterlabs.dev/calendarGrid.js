// Month arithmetic for the notch calendar, kept free of Shell imports so it
// can be tested directly. Months are 0-based, as in Date.

// The weeks shown for a month: whole weeks from the locale's first weekday,
// so leading and trailing days belong to the neighbouring months.
export function monthWeeks(year, month, weekStart = 0) {
    const lead = (new Date(year, month, 1).getDay() - weekStart + 7) % 7;
    const days = new Date(year, month + 1, 0).getDate();
    const weeks = [];
    for (let i = 0; i < Math.ceil((lead + days) / 7) * 7; i++) {
        if (i % 7 === 0)
            weeks.push([]);
        const date = new Date(year, month, 1 - lead + i);
        weeks.at(-1).push({date, inMonth: date.getMonth() === month});
    }
    return weeks;
}

export function shiftMonth(year, month, delta) {
    const date = new Date(year, month + delta, 1);
    return [date.getFullYear(), date.getMonth()];
}

export function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

// Local midnight to the next local midnight, which is not always 24 hours.
export function dayBounds(date) {
    return [new Date(date.getFullYear(), date.getMonth(), date.getDate()),
        new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)];
}

// How an event reads on one day: all day, from its start, or until its end
// when it began on an earlier day.
export function eventSpan(event, day) {
    const [begin, end] = dayBounds(day);
    if (event.date <= begin && event.end >= end)
        return {allDay: true};
    if (event.date < begin)
        return {until: event.end};
    return {from: event.date};
}
