import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
const source = await readFile(new URL('../notchboard@kanterlabs.dev/calendarGrid.js', import.meta.url), 'utf8');
const {monthWeeks, shiftMonth, sameDay, dayBounds, eventSpan} =
    await import(`data:text/javascript,${encodeURIComponent(source)}`);

const day = cell => `${cell.date.getMonth() + 1}/${cell.date.getDate()}`;

test('a month fills whole weeks from the locale week start', () => {
    // November 2026 begins on a Sunday and has 30 days.
    const sunday = monthWeeks(2026, 10, 0);
    assert.equal(sunday.length, 5);
    assert.deepEqual(sunday[0].map(day), ['11/1', '11/2', '11/3', '11/4', '11/5', '11/6', '11/7']);
    assert.deepEqual(sunday.at(-1).map(day), ['11/29', '11/30', '12/1', '12/2', '12/3', '12/4', '12/5']);
    assert.ok(sunday.every(week => week.length === 7));
    const monday = monthWeeks(2026, 10, 1);
    assert.equal(monday.length, 6);
    assert.equal(day(monday[0][0]), '10/26');
    assert.equal(monday[0].filter(cell => cell.inMonth).length, 1);
    assert.equal(monday.flat().filter(cell => cell.inMonth).length, 30);
});

test('February in a non-leap year starting on the week start is four weeks', () => {
    // February 2026 begins on a Sunday.
    assert.equal(monthWeeks(2026, 1, 0).length, 4);
    assert.equal(monthWeeks(2028, 1, 0).flat().filter(cell => cell.inMonth).length, 29);
});

test('month navigation crosses years', () => {
    assert.deepEqual(shiftMonth(2026, 11, 1), [2027, 0]);
    assert.deepEqual(shiftMonth(2026, 0, -1), [2025, 11]);
    assert.deepEqual(shiftMonth(2026, 10, 0), [2026, 10]);
});

test('days compare by calendar date, not time', () => {
    assert.ok(sameDay(new Date(2026, 10, 25, 0, 0), new Date(2026, 10, 25, 23, 59)));
    assert.ok(!sameDay(new Date(2026, 10, 25), new Date(2026, 11, 25)));
    const [begin, end] = dayBounds(new Date(2026, 10, 25, 15, 30));
    assert.deepEqual([begin.getDate(), begin.getHours(), end.getDate(), end.getHours()], [25, 0, 26, 0]);
});

test('events read as all day, from their start, or until their end', () => {
    const today = new Date(2026, 10, 26, 12);
    assert.deepEqual(eventSpan({date: new Date(2026, 10, 26), end: new Date(2026, 10, 27)}, today), {allDay: true});
    assert.deepEqual(eventSpan({date: new Date(2026, 10, 24), end: new Date(2026, 10, 28)}, today), {allDay: true});
    const meeting = {date: new Date(2026, 10, 26, 9), end: new Date(2026, 10, 26, 10)};
    assert.deepEqual(eventSpan(meeting, today), {from: meeting.date});
    const overnight = {date: new Date(2026, 10, 25, 22), end: new Date(2026, 10, 26, 2)};
    assert.deepEqual(eventSpan(overnight, today), {until: overnight.end});
});
