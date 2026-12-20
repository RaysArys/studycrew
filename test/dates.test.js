// Calendar-date semantics: StudyCrew dates are LOCAL calendar days.
// These tests must pass in any timezone — run them with e.g.
//   TZ=Asia/Jakarta npm test
//   TZ=Pacific/Kiritimati npm test   (UTC+14, the easternmost zone)
//   TZ=America/New_York npm test     (west of UTC, with DST)

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { addDays, diffDays, parseCalendarDate, toISODate, todayISO } from '../src/sm2.js';
import { buildPlan } from '../src/scheduler.js';

test('toISODate uses the local calendar day, not the UTC day', () => {
  // 01:00 local: east of UTC this is still yesterday in UTC; the student
  // must see their own day.
  assert.equal(toISODate(new Date(2026, 11, 20, 1, 0)), '2026-12-20');
  // 23:30 local: west of UTC this is already tomorrow in UTC.
  assert.equal(toISODate(new Date(2026, 11, 20, 23, 30)), '2026-12-20');
  assert.equal(todayISO(new Date(2026, 0, 5, 0, 30)), '2026-01-05');
});

test('date-only strings are literal calendar days in every timezone', () => {
  assert.equal(toISODate('2026-12-20'), '2026-12-20');
  assert.deepEqual(parseCalendarDate('2027-01-19'), { year: 2027, month: 1, day: 19 });
});

test('impossible calendar dates are rejected', () => {
  assert.throws(() => parseCalendarDate('2026-02-30'), /invalid calendar date/);
  assert.throws(() => parseCalendarDate('2026-13-01'), /invalid calendar date/);
  assert.throws(() => parseCalendarDate('not-a-date'), /invalid date/);
});

test('addDays crosses month and year boundaries by calendar', () => {
  assert.equal(toISODate(addDays('2026-12-31', 1)), '2027-01-01');
  assert.equal(toISODate(addDays('2026-03-01', -1)), '2026-02-28');
  assert.equal(toISODate(addDays(new Date(2026, 11, 20, 23, 59), 1)), '2026-12-21');
});

test('diffDays counts calendar days regardless of time of day', () => {
  assert.equal(diffDays('2026-12-20', '2026-12-27'), 7);
  assert.equal(diffDays(new Date(2026, 11, 20, 23, 59), new Date(2026, 11, 21, 0, 1)), 1);
  assert.equal(diffDays('2026-12-27', '2026-12-20'), -7);
});

test('a plan built from date-picker strings lands on the picked days', () => {
  const plan = buildPlan({
    topics: ['Photosynthesis'],
    startDate: '2026-12-20',
    examDate: '2026-12-23',
  });
  assert.equal(plan.startDate, '2026-12-20');
  assert.equal(plan.examDate, '2026-12-23');
  assert.equal(plan.days[0].date, '2026-12-20');
  assert.equal(plan.days.at(-1).date, '2026-12-22'); // day before the exam
});

test('an exam date that is not after the start is rejected', () => {
  assert.throws(
    () => buildPlan({ topics: ['X'], startDate: '2026-12-20', examDate: '2026-12-20' }),
    /at least one day after/,
  );
});
