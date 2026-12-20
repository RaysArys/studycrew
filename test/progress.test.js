import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeProgress, currentStreak } from '../src/progress.js';
import { createCard, reviewCard } from '../src/sm2.js';

const NOW = new Date(2026, 11, 20, 12); // local noon, a Sunday

function planWithMissions() {
  return {
    examDate: '2026-12-27',
    days: [
      {
        date: '2026-12-20',
        missions: [
          { id: 'm1', done: true },
          { id: 'm2', done: false },
        ],
      },
      {
        date: '2026-12-21',
        missions: [{ id: 'm3', done: true }],
      },
    ],
  };
}

test('progress counts missions overall and for today', () => {
  const progress = computeProgress({ plan: planWithMissions(), cards: [], studyDays: [] }, NOW);
  assert.equal(progress.missionsTotal, 3);
  assert.equal(progress.missionsDone, 2);
  assert.equal(progress.missionsTodayTotal, 2);
  assert.equal(progress.missionsTodayDone, 1);
  assert.equal(progress.daysUntilExam, 7);
});

test('progress counts cards due today (new cards are due immediately)', () => {
  const fresh = createCard({ id: 'c1', front: 'F', back: 'B' }, NOW);
  const reviewed = reviewCard(createCard({ id: 'c2', front: 'F', back: 'B' }, NOW), 5, NOW);
  const progress = computeProgress({ plan: null, cards: [fresh, reviewed], studyDays: [] }, NOW);
  assert.equal(progress.cardsTotal, 2);
  assert.equal(progress.cardsDueToday, 1); // reviewed card moved to tomorrow
  assert.equal(progress.daysUntilExam, null);
});

test('streak counts consecutive days ending today', () => {
  assert.equal(currentStreak(['2026-12-18', '2026-12-19', '2026-12-20'], NOW), 3);
});

test('streak survives a not-yet-studied today but breaks after a missed day', () => {
  assert.equal(currentStreak(['2026-12-18', '2026-12-19'], NOW), 2);
  assert.equal(currentStreak(['2026-12-17', '2026-12-18'], NOW), 0);
  assert.equal(currentStreak([], NOW), 0);
});

test('streak stops at the first gap', () => {
  assert.equal(currentStreak(['2026-12-15', '2026-12-19', '2026-12-20'], NOW), 2);
});

test('progress reports studiedToday and total study days', () => {
  const progress = computeProgress(
    { plan: null, cards: [], studyDays: ['2026-12-19', '2026-12-20', '2026-12-20'] },
    NOW,
  );
  assert.equal(progress.studiedToday, true);
  assert.equal(progress.totalStudyDays, 2);
  assert.equal(progress.streakDays, 2);
});
