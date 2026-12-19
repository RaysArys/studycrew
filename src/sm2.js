// SM-2 spaced-repetition algorithm (Piotr Wozniak).
//
// Pure functions with no dependencies so the scheduling core can be tested
// offline. Dates are handled as UTC calendar days ("YYYY-MM-DD") so a card's
// due date never shifts with the user's timezone.

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_EASE_FACTOR = 1.3;
const DEFAULT_EASE_FACTOR = 2.5;

/** Convert a Date (or date-like value) to a "YYYY-MM-DD" UTC day string. */
export function toISODate(date) {
  return new Date(date).toISOString().slice(0, 10);
}

/** Return a new Date `days` UTC days after `date`. */
export function addDays(date, days) {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

/** Whole UTC days from `a` to `b` (b - a). */
export function diffDays(a, b) {
  const startA = Date.UTC(
    new Date(a).getUTCFullYear(),
    new Date(a).getUTCMonth(),
    new Date(a).getUTCDate(),
  );
  const startB = Date.UTC(
    new Date(b).getUTCFullYear(),
    new Date(b).getUTCMonth(),
    new Date(b).getUTCDate(),
  );
  return Math.round((startB - startA) / DAY_MS);
}

/**
 * Create a fresh review card, due immediately (today) so it can join the
 * review queue right away.
 */
export function createCard({ id, front, back, topic = null }, now = new Date()) {
  if (!id) throw new Error('createCard: id is required');
  return {
    id,
    front,
    back,
    topic,
    repetitions: 0,
    intervalDays: 0,
    easeFactor: DEFAULT_EASE_FACTOR,
    dueDate: toISODate(now),
    lastReviewedAt: null,
    lapses: 0,
  };
}

/**
 * Apply one SM-2 review.
 *
 * `quality` is the learner's recall grade, 0 (total blank) to 5 (perfect):
 *  - quality < 3: the card is relearned — repetitions reset, interval 1 day.
 *  - quality >= 3: interval grows 1 day, then 6 days, then interval * EF.
 * The ease factor is adjusted every review and never drops below 1.3.
 *
 * Returns a new card object; the input card is not mutated.
 */
export function reviewCard(card, quality, now = new Date()) {
  if (!Number.isInteger(quality) || quality < 0 || quality > 5) {
    throw new RangeError(`quality must be an integer 0-5, got ${quality}`);
  }
  const next = { ...card };
  if (quality < 3) {
    next.repetitions = 0;
    next.intervalDays = 1;
    next.lapses = (card.lapses ?? 0) + 1;
  } else {
    if (card.repetitions === 0) {
      next.intervalDays = 1;
    } else if (card.repetitions === 1) {
      next.intervalDays = 6;
    } else {
      next.intervalDays = Math.max(1, Math.round(card.intervalDays * card.easeFactor));
    }
    next.repetitions = card.repetitions + 1;
  }
  const efDelta = 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02);
  next.easeFactor = Math.max(MIN_EASE_FACTOR, round2(card.easeFactor + efDelta));
  next.dueDate = toISODate(addDays(now, next.intervalDays));
  next.lastReviewedAt = new Date(now).toISOString();
  return next;
}

/**
 * Cards due on or before `now`, oldest due date first (id breaks ties so the
 * order is deterministic).
 */
export function dueCards(cards, now = new Date()) {
  const today = toISODate(now);
  return cards
    .filter((card) => card.dueDate <= today)
    .sort(
      (a, b) =>
        a.dueDate.localeCompare(b.dueDate) || String(a.id).localeCompare(String(b.id)),
    );
}

function round2(n) {
  return Math.round(n * 100) / 100;
}
