import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildPlan, missionsForDate, planSummary } from '../src/scheduler.js';

const START = new Date('2026-12-20T12:00:00Z');
const EXAM = new Date('2026-12-30T12:00:00Z'); // 10 study days

test('plan covers every day before the exam and ends with review', () => {
  const plan = buildPlan({
    topics: ['Photosynthesis', 'Cell Respiration'],
    examDate: EXAM,
    startDate: START,
    dailyMinutes: 50,
    sessionMinutes: 25,
  });
  assert.equal(plan.days.length, 10);
  assert.equal(plan.days[0].date, '2026-12-20');
  assert.equal(plan.days.at(-1).date, '2026-12-29');

  const lastDay = plan.days.at(-1);
  assert.ok(lastDay.missions.every((m) => m.type === 'review'));
  assert.deepEqual(
    lastDay.missions.map((m) => m.topic).sort(),
    ['Cell Respiration', 'Photosynthesis'],
  );
});

test('first session of a topic is "learn", later ones are "practice"', () => {
  const plan = buildPlan({
    topics: [{ name: 'Algebra', weight: 1 }],
    examDate: EXAM,
    startDate: START,
    dailyMinutes: 25,
    sessionMinutes: 25,
  });
  const learnMissions = plan.days.flatMap((d) => d.missions).filter((m) => m.type !== 'review');
  assert.equal(learnMissions[0].type, 'learn');
  assert.ok(learnMissions.slice(1).every((m) => m.type === 'practice'));
});

test('heavier topics receive at least as many sessions as lighter ones', () => {
  const plan = buildPlan({
    topics: [
      { name: 'Heavy', weight: 3 },
      { name: 'Light', weight: 1 },
    ],
    examDate: EXAM,
    startDate: START,
    dailyMinutes: 50,
    sessionMinutes: 25,
  });
  const summary = planSummary(plan);
  // Review missions add one per topic, so compare learn/practice sessions.
  const sessions = {};
  for (const day of plan.days) {
    for (const m of day.missions) {
      if (m.type !== 'review') sessions[m.topic] = (sessions[m.topic] ?? 0) + 1;
    }
  }
  assert.ok(sessions.Heavy > sessions.Light);
  assert.ok(sessions.Light >= 1);
  assert.equal(summary.days, 10);
});

test('every topic gets a session when slots allow', () => {
  const plan = buildPlan({
    topics: ['A', 'B', 'C', 'D'],
    examDate: new Date('2026-12-23T12:00:00Z'),
    startDate: START,
    dailyMinutes: 50,
    sessionMinutes: 25,
    reviewDays: 1,
  });
  const studied = new Set(
    plan.days.flatMap((d) => d.missions).filter((m) => m.type !== 'review').map((m) => m.topic),
  );
  assert.deepEqual([...studied].sort(), ['A', 'B', 'C', 'D']);
});

test('missionsForDate finds a day and returns [] outside the plan', () => {
  const plan = buildPlan({
    topics: ['Algebra'],
    examDate: EXAM,
    startDate: START,
  });
  assert.ok(missionsForDate(plan, '2026-12-20').length > 0);
  assert.deepEqual(missionsForDate(plan, '2027-01-05'), []);
});

test('planning is deterministic', () => {
  const input = {
    topics: [
      { name: 'X', weight: 2 },
      { name: 'Y', weight: 1 },
    ],
    examDate: EXAM,
    startDate: START,
    dailyMinutes: 75,
  };
  assert.deepEqual(buildPlan(input), buildPlan(input));
});

test('invalid inputs are rejected', () => {
  assert.throws(
    () => buildPlan({ topics: [], examDate: EXAM, startDate: START }),
    /non-empty/,
  );
  assert.throws(
    () => buildPlan({ topics: ['A'], examDate: START, startDate: START }),
    /at least one day/,
  );
  assert.throws(
    () => buildPlan({ topics: [{ name: 'A', weight: 0 }], examDate: EXAM, startDate: START }),
    /weight must be > 0/,
  );
});
