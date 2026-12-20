// Progress statistics for the dashboard: missions done, cards due today,
// and the study streak. Pure functions over the store's data so they are
// easy to test offline.
//
// All dates are local calendar days ("YYYY-MM-DD"), matching sm2.js and
// the scheduler, so "today" is the student's own day everywhere in the app.

import { addDays, diffDays, dueCards, toISODate } from './sm2.js';

/**
 * @param {object} data
 * @param {object|null} data.plan   current plan (or null)
 * @param {Array} data.cards        all SM-2 cards
 * @param {string[]} data.studyDays "YYYY-MM-DD" days the student studied
 * @param {Date} [now]
 */
export function computeProgress({ plan = null, cards = [], studyDays = [] } = {}, now = new Date()) {
  const today = toISODate(now);

  let missionsTotal = 0;
  let missionsDone = 0;
  let missionsTodayTotal = 0;
  let missionsTodayDone = 0;
  if (plan) {
    for (const day of plan.days) {
      for (const mission of day.missions) {
        missionsTotal += 1;
        if (mission.done) missionsDone += 1;
        if (day.date === today) {
          missionsTodayTotal += 1;
          if (mission.done) missionsTodayDone += 1;
        }
      }
    }
  }

  const dueToday = dueCards(cards, now).length;

  return {
    missionsDone,
    missionsTotal,
    missionsTodayDone,
    missionsTodayTotal,
    cardsTotal: cards.length,
    cardsDueToday: dueToday,
    streakDays: currentStreak(studyDays, now),
    totalStudyDays: new Set(studyDays).size,
    studiedToday: studyDays.includes(today),
    daysUntilExam: plan ? Math.max(0, diffDays(now, plan.examDate)) : null,
  };
}

/**
 * Consecutive study days ending today — or ending yesterday when today
 * has no study yet, so the streak only breaks once a full day is missed.
 */
export function currentStreak(studyDays, now = new Date()) {
  const days = new Set(studyDays);
  let cursor = new Date(now);
  if (!days.has(toISODate(cursor))) {
    cursor = addDays(cursor, -1);
    if (!days.has(toISODate(cursor))) return 0;
  }
  let streak = 0;
  while (days.has(toISODate(cursor))) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}
