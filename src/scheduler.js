// Mission planner: turns a syllabus (topics + weights) and an exam date into
// a day-by-day study plan.
//
// How it works:
//  - The days between `startDate` and `examDate` are split into "learn" days
//    and a final block of "review" days right before the exam.
//  - Each learn day holds a fixed number of focus sessions
//    (dailyMinutes / sessionMinutes). Sessions are shared between topics in
//    proportion to their weights, and topics are interleaved across days so
//    the same topic rarely repeats twice in one day.
//  - A topic's first session is a "learn" mission; later ones are "practice".
//  - Review days hold one short review mission per topic.
//
// The planner is fully deterministic (no randomness), which keeps plans
// stable and easy to test.

import { addDays, diffDays, toISODate } from './sm2.js';

const TYPE_TITLES = {
  learn: 'Learn',
  practice: 'Practice',
  review: 'Review',
};

/**
 * Build a study plan.
 *
 * @param {object} input
 * @param {Array<string|{name: string, weight?: number}>} input.topics
 * @param {Date|string} input.examDate
 * @param {Date|string} [input.startDate] defaults to today
 * @param {number} [input.dailyMinutes] study minutes available per day
 * @param {number} [input.sessionMinutes] length of one focus session
 * @param {number} [input.reviewDays] days reserved for review before the exam
 */
export function buildPlan({
  topics,
  examDate,
  startDate = new Date(),
  dailyMinutes = 60,
  sessionMinutes = 25,
  reviewDays = 1,
} = {}) {
  const normalized = normalizeTopics(topics);
  if (!(dailyMinutes > 0)) throw new Error('dailyMinutes must be > 0');
  if (!(sessionMinutes > 0)) throw new Error('sessionMinutes must be > 0');

  const totalDays = diffDays(startDate, examDate);
  if (totalDays < 1) {
    throw new Error('examDate must be at least one day after startDate');
  }

  const sessionsPerDay = Math.max(1, Math.round(dailyMinutes / sessionMinutes));
  // Always keep at least one learn day, even if reviewDays asks for more.
  const reviewCount = Math.min(Math.max(0, reviewDays), totalDays - 1);
  const learnDays = totalDays - reviewCount;

  const allocations = allocateSessions(normalized, learnDays * sessionsPerDay);
  const remaining = allocations.map((a) => ({ ...a, left: a.sessions }));
  const seenTopics = new Set();
  let missionSeq = 0;
  const makeMission = (date, topic, type, minutes) => ({
    id: `mission-${++missionSeq}`,
    date,
    topic,
    type,
    minutes,
    title: `${TYPE_TITLES[type]}: ${topic}`,
    done: false,
  });

  const days = [];
  for (let d = 0; d < learnDays; d++) {
    const date = toISODate(addDays(startDate, d));
    const missions = [];
    const usedToday = new Set();
    for (let s = 0; s < sessionsPerDay; s++) {
      const pick = pickNextTopic(remaining, usedToday) ?? pickNextTopic(remaining, new Set());
      if (!pick) break;
      pick.left -= 1;
      usedToday.add(pick.name);
      const type = seenTopics.has(pick.name) ? 'practice' : 'learn';
      seenTopics.add(pick.name);
      missions.push(makeMission(date, pick.name, type, sessionMinutes));
    }
    days.push({ date, missions });
  }

  const reviewMinutes = Math.max(10, Math.round(dailyMinutes / normalized.length));
  for (let r = 0; r < reviewCount; r++) {
    const date = toISODate(addDays(startDate, learnDays + r));
    days.push({
      date,
      missions: normalized.map((t) => makeMission(date, t.name, 'review', reviewMinutes)),
    });
  }

  return {
    startDate: toISODate(startDate),
    examDate: toISODate(examDate),
    dailyMinutes,
    sessionMinutes,
    topics: normalized,
    days,
  };
}

/** Missions scheduled for one day ("YYYY-MM-DD" or a Date); [] if none. */
export function missionsForDate(plan, date) {
  const key = typeof date === 'string' ? date : toISODate(date);
  const day = plan.days.find((d) => d.date === key);
  return day ? day.missions : [];
}

/** Quick counts for dashboards: total missions, minutes, and per-topic sessions. */
export function planSummary(plan) {
  const byTopic = {};
  let missions = 0;
  let minutes = 0;
  for (const day of plan.days) {
    for (const mission of day.missions) {
      missions += 1;
      minutes += mission.minutes;
      byTopic[mission.topic] = (byTopic[mission.topic] ?? 0) + 1;
    }
  }
  return { days: plan.days.length, missions, minutes, byTopic };
}

function normalizeTopics(topics) {
  if (!Array.isArray(topics) || topics.length === 0) {
    throw new Error('topics must be a non-empty array');
  }
  return topics.map((topic, index) => {
    const name = typeof topic === 'string' ? topic : topic?.name;
    if (!name || !String(name).trim()) {
      throw new Error(`topic at index ${index} has no name`);
    }
    const weight = typeof topic === 'string' ? 1 : (topic.weight ?? 1);
    if (!(weight > 0)) {
      throw new Error(`topic "${name}" weight must be > 0`);
    }
    return { name: String(name).trim(), weight };
  });
}

/**
 * Split `totalSlots` sessions between topics proportionally to weight using
 * the largest-remainder method. When there are enough slots, every topic is
 * guaranteed at least one session.
 */
function allocateSessions(topics, totalSlots) {
  const totalWeight = topics.reduce((sum, t) => sum + t.weight, 0);
  const shares = topics.map((t, index) => {
    const exact = (t.weight / totalWeight) * totalSlots;
    return { name: t.name, index, sessions: Math.floor(exact), remainder: exact % 1 };
  });
  let assigned = shares.reduce((sum, s) => sum + s.sessions, 0);
  const byRemainder = [...shares].sort(
    (a, b) => b.remainder - a.remainder || a.index - b.index,
  );
  for (const share of byRemainder) {
    if (assigned >= totalSlots) break;
    share.sessions += 1;
    assigned += 1;
  }
  if (totalSlots >= topics.length) {
    for (const share of shares) {
      if (share.sessions === 0) {
        const donor = shares.reduce((max, s) => (s.sessions > max.sessions ? s : max), shares[0]);
        if (donor.sessions > 1) {
          donor.sessions -= 1;
          share.sessions = 1;
        }
      }
    }
  }
  return shares.map(({ name, sessions }) => ({ name, sessions }));
}

/**
 * Pick the topic with the most sessions left that has not been used today
 * (ties go to the earliest topic in the syllabus, keeping plans stable).
 */
function pickNextTopic(remaining, exclude) {
  let best = null;
  for (const entry of remaining) {
    if (entry.left <= 0 || exclude.has(entry.name)) continue;
    if (!best || entry.left > best.left) best = entry;
  }
  return best;
}
