// Store for one student's StudyCrew data: the current plan, the SM-2 card
// deck, study-day history (for streaks), and live quiz sessions.
//
// With a `filePath`, the plan, cards, and study days persist to a local
// JSON file so progress survives a server restart. Writes are atomic
// (write to a temp file, then rename) and synchronous — the demo dataset
// is tiny, and sync writes mean a killed server never loses the last
// action. Without a `filePath` the store is purely in-memory, which is
// what the tests use.
//
// Quiz sessions stay in memory on purpose: they hold answer keys, and a
// half-finished quiz does not need to survive a restart. The quiz counter
// is persisted so session ids (and the card ids derived from them) stay
// unique across restarts.
//
// No external dependencies: only node:fs.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { toISODate } from './sm2.js';

const STORE_VERSION = 1;

export function createStore({ filePath = null } = {}) {
  let plan = null;
  let cards = new Map();
  let studyDays = new Set();
  let quizSeq = 0;
  const quizSessions = new Map();

  if (filePath) {
    const loaded = loadFromFile(filePath);
    plan = loaded.plan;
    cards = new Map(loaded.cards.map((card) => [card.id, card]));
    studyDays = new Set(loaded.studyDays);
    quizSeq = loaded.quizSeq;
  }

  function save() {
    if (!filePath) return;
    const payload = JSON.stringify(
      {
        version: STORE_VERSION,
        plan,
        cards: [...cards.values()],
        studyDays: [...studyDays].sort(),
        quizSeq,
      },
      null,
      2,
    );
    mkdirSync(dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp-${process.pid}`;
    writeFileSync(tmpPath, payload);
    renameSync(tmpPath, filePath);
  }

  return {
    get plan() {
      return plan;
    },

    setPlan(nextPlan) {
      plan = nextPlan;
      save();
      return plan;
    },

    /**
     * Mark a mission done/undone. Marking done also records today as a
     * study day (that is what feeds the streak). Returns the mission, or
     * null when there is no plan or no such mission.
     */
    setMissionDone(missionId, done, now = new Date()) {
      if (!plan) return null;
      for (const day of plan.days) {
        const mission = day.missions.find((m) => m.id === missionId);
        if (mission) {
          mission.done = Boolean(done);
          if (mission.done) studyDays.add(toISODate(now));
          save();
          return mission;
        }
      }
      return null;
    },

    upsertCard(card) {
      cards.set(card.id, card);
      save();
      return card;
    },

    getCard(id) {
      return cards.get(id) ?? null;
    },

    allCards() {
      return [...cards.values()];
    },

    /** Record a calendar day the student studied (quiz, review, mission). */
    recordStudyDay(now = new Date()) {
      studyDays.add(toISODate(now));
      save();
    },

    studyDays() {
      return [...studyDays].sort();
    },

    startQuiz(questions) {
      const id = `quiz-${++quizSeq}`;
      quizSessions.set(id, questions);
      save(); // persist the counter so ids never repeat after a restart
      return id;
    },

    getQuiz(id) {
      return quizSessions.get(id) ?? null;
    },

    /** Clear everything (plan, cards, study days, live quizzes). */
    reset() {
      plan = null;
      cards = new Map();
      studyDays = new Set();
      quizSessions.clear();
      save();
    },
  };
}

function loadFromFile(filePath) {
  const empty = { plan: null, cards: [], studyDays: [], quizSeq: 0 };
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch {
    return empty; // first run: no file yet
  }
  try {
    const data = JSON.parse(raw);
    return {
      plan: data.plan ?? null,
      cards: Array.isArray(data.cards) ? data.cards : [],
      studyDays: Array.isArray(data.studyDays) ? data.studyDays : [],
      quizSeq: Number.isInteger(data.quizSeq) ? data.quizSeq : 0,
    };
  } catch {
    // Corrupt file: keep it for inspection, start fresh instead of crashing.
    try {
      renameSync(filePath, `${filePath}.corrupt-${Date.now()}`);
    } catch {
      // If even the rename fails, still start fresh in memory.
    }
    return empty;
  }
}

/** Strip answer keys before questions are sent to the browser. */
export function publicQuestion(question) {
  const { correctIndex, acceptedAnswers, explanation, ...rest } = question;
  return rest;
}
