import { test } from 'node:test';
import assert from 'node:assert/strict';

import { planToICS } from '../src/ics.js';
import { buildPlan } from '../src/scheduler.js';

test('plan exports one all-day calendar event per mission plus exam day', () => {
  const plan = buildPlan({
    topics: [{ name: 'Biology, cells; DNA', weight: 1 }],
    examDate: '2027-01-10',
    dailyMinutes: 50,
    startDate: new Date(2027, 0, 5, 12),
  });
  const ics = planToICS(plan, new Date('2027-01-05T00:00:00Z'));
  const missions = plan.days.flatMap((d) => d.missions);
  assert.equal(ics.match(/BEGIN:VEVENT/g).length, missions.length + 1);
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20270105'));
  assert.ok(ics.includes('SUMMARY:Exam day'));
  // commas/semicolons in topic names are escaped for iCalendar
  assert.ok(ics.includes('Biology\\, cells\\; DNA'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
});

test('empty plan still produces a valid calendar shell', () => {
  const ics = planToICS(null);
  assert.ok(ics.startsWith('BEGIN:VCALENDAR'));
  assert.ok(!ics.includes('BEGIN:VEVENT'));
});
