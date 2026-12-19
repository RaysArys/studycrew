import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createCard, reviewCard, dueCards } from '../src/sm2.js';

const NOW = new Date('2026-12-20T12:00:00Z');

test('createCard starts fresh and due today', () => {
  const card = createCard({ id: 'c1', front: 'Q', back: 'A' }, NOW);
  assert.equal(card.repetitions, 0);
  assert.equal(card.intervalDays, 0);
  assert.equal(card.easeFactor, 2.5);
  assert.equal(card.dueDate, '2026-12-20');
  assert.equal(card.lapses, 0);
});

test('successful reviews grow the interval 1 -> 6 -> interval * EF', () => {
  let card = createCard({ id: 'c1', front: 'Q', back: 'A' }, NOW);
  card = reviewCard(card, 5, NOW);
  assert.equal(card.intervalDays, 1);
  assert.equal(card.repetitions, 1);
  assert.equal(card.dueDate, '2026-12-21');

  card = reviewCard(card, 5, new Date('2026-12-21T12:00:00Z'));
  assert.equal(card.intervalDays, 6);
  assert.equal(card.repetitions, 2);
  assert.equal(card.dueDate, '2026-12-27');

  // EF after two perfect reviews: 2.5 + 0.1 + 0.1 = 2.7 -> 6 * 2.7 = 16.2 -> 16
  card = reviewCard(card, 5, new Date('2026-12-27T12:00:00Z'));
  assert.equal(card.intervalDays, 16);
  assert.equal(card.easeFactor, 2.8);
});

test('a failed review resets repetitions and counts a lapse', () => {
  let card = createCard({ id: 'c1', front: 'Q', back: 'A' }, NOW);
  card = reviewCard(card, 4, NOW);
  card = reviewCard(card, 4, NOW);
  assert.equal(card.repetitions, 2);

  card = reviewCard(card, 1, NOW);
  assert.equal(card.repetitions, 0);
  assert.equal(card.intervalDays, 1);
  assert.equal(card.lapses, 1);
});

test('ease factor drops on weak recall but never below 1.3', () => {
  let card = createCard({ id: 'c1', front: 'Q', back: 'A' }, NOW);
  card = reviewCard(card, 3, NOW);
  // 2.5 + (0.1 - 2 * (0.08 + 2 * 0.02)) = 2.5 - 0.14 = 2.36
  assert.equal(card.easeFactor, 2.36);

  for (let i = 0; i < 10; i++) card = reviewCard(card, 0, NOW);
  assert.equal(card.easeFactor, 1.3);
});

test('reviewCard rejects out-of-range quality and does not mutate its input', () => {
  const card = createCard({ id: 'c1', front: 'Q', back: 'A' }, NOW);
  assert.throws(() => reviewCard(card, 6, NOW), RangeError);
  assert.throws(() => reviewCard(card, -1, NOW), RangeError);
  assert.throws(() => reviewCard(card, 2.5, NOW), RangeError);

  const reviewed = reviewCard(card, 5, NOW);
  assert.equal(card.repetitions, 0);
  assert.equal(reviewed.repetitions, 1);
});

test('dueCards returns only due cards, oldest first', () => {
  const cards = [
    { id: 'b', dueDate: '2026-12-22' },
    { id: 'a', dueDate: '2026-12-19' },
    { id: 'c', dueDate: '2026-12-20' },
    { id: 'd', dueDate: '2026-12-25' },
  ];
  const due = dueCards(cards, NOW);
  assert.deepEqual(
    due.map((c) => c.id),
    ['a', 'c'],
  );
});
