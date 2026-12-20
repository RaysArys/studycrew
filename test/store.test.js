import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createStore } from '../src/store.js';
import { createCard } from '../src/sm2.js';

function tempFile() {
  const dir = mkdtempSync(join(tmpdir(), 'studycrew-store-'));
  return join(dir, 'nested', 'studycrew.json'); // nested: store must create dirs
}

const PLAN = {
  startDate: '2026-12-20',
  examDate: '2026-12-27',
  topics: [{ name: 'Photosynthesis', weight: 1 }],
  days: [
    {
      date: '2026-12-20',
      missions: [
        { id: 'mission-1', date: '2026-12-20', topic: 'Photosynthesis', type: 'learn', minutes: 25, title: 'Learn: Photosynthesis', done: false },
      ],
    },
  ],
};

test('file-backed store persists plan, cards, and study days across restarts', () => {
  const filePath = tempFile();
  const now = new Date('2026-12-20T12:00:00Z');

  const first = createStore({ filePath });
  first.setPlan(structuredClone(PLAN));
  first.upsertCard(createCard({ id: 'card-quiz-1-q1', front: 'F', back: 'B' }, now));
  first.setMissionDone('mission-1', true, now);

  // Simulate a server restart: a brand-new store over the same file.
  const second = createStore({ filePath });
  assert.equal(second.plan.examDate, '2026-12-27');
  assert.equal(second.plan.days[0].missions[0].done, true);
  assert.equal(second.allCards().length, 1);
  assert.equal(second.getCard('card-quiz-1-q1').front, 'F');
  assert.deepEqual(second.studyDays(), ['2026-12-20']);
});

test('quiz session ids stay unique across restarts', () => {
  const filePath = tempFile();
  const first = createStore({ filePath });
  assert.equal(first.startQuiz([]), 'quiz-1');
  const second = createStore({ filePath });
  assert.equal(second.startQuiz([]), 'quiz-2');
});

test('setMissionDone returns null for unknown missions and records study days only when done', () => {
  const store = createStore();
  store.setPlan(structuredClone(PLAN));
  assert.equal(store.setMissionDone('mission-99', true), null);
  store.setMissionDone('mission-1', false, new Date('2026-12-20T12:00:00Z'));
  assert.deepEqual(store.studyDays(), []);
  store.setMissionDone('mission-1', true, new Date('2026-12-20T12:00:00Z'));
  assert.deepEqual(store.studyDays(), ['2026-12-20']);
});

test('corrupt data file is preserved aside and the store starts fresh', () => {
  const filePath = tempFile();
  const store1 = createStore({ filePath });
  store1.setPlan(structuredClone(PLAN));
  writeFileSync(filePath, '{not json');

  const store2 = createStore({ filePath });
  assert.equal(store2.plan, null);
  const siblings = readdirSync(join(filePath, '..'));
  assert.ok(siblings.some((name) => name.includes('.corrupt-')), 'corrupt file kept aside');

  store2.setPlan(structuredClone(PLAN));
  const saved = JSON.parse(readFileSync(filePath, 'utf8'));
  assert.equal(saved.plan.examDate, '2026-12-27');
});

test('in-memory store (no filePath) still works for tests and demos', () => {
  const store = createStore();
  store.setPlan(structuredClone(PLAN));
  assert.equal(store.plan.days.length, 1);
  store.recordStudyDay(new Date('2026-12-21T09:00:00Z'));
  assert.deepEqual(store.studyDays(), ['2026-12-21']);
});
