// SM-2 spaced-repetition algorithm (Piotr Wozniak).
//
// Pure functions with no dependencies so the scheduling core can be tested
// offline.
//
// Dates are LOCAL calendar days ("YYYY-MM-DD"): "today" is the day on the
// student's own clock, never the UTC day. A student in Jakarta (UTC+7)
// studying at 01:00 local must see today's missions and due cards, not
// yesterday's — converting through UTC would shift the day for everyone
// east of UTC in the early morning (and west of UTC in the late evening).
// All arithmetic below works on calendar parts (year/month/day), so it is
// immune to timezone offsets and DST.

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_EASE_FACTOR = 1.3;
const DEFAULT_EASE_FACTOR = 2.5;

/**
 * Parse a value into local calendar parts { year, month, day }.
 * "YYYY-MM-DD" strings are taken literally (they name a calendar day, not
 * an instant); Date objects use their local calendar day.
 */
export function parseCalendarDate(value) {
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
      const parts = {
        year: Number(match[1]),
        month: Number(match[2]),
        day: Number(match[3]),
      };
      if (!isRealCalendarDate(parts)) {
        throw new Error(`invalid calendar date: ${value}`);
      }
      return parts;
    }
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`invalid date: ${value}`);
  }
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
  };
}

function isRealCalendarDate({ year, month, day }) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

function formatCalendarDate({ year, month, day }) {
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

/** Convert a Date (or date-like value) to its local "YYYY-MM-DD" day. */
export function toISODate(date) {
  return formatCalendarDate(parseCalendarDate(date));
}

/** Today's local calendar day as "YYYY-MM-DD". */
export function todayISO(now = new Date()) {
  return toISODate(now);
}

/**
 * Return a Date at local midnight, `days` calendar days after `date`'s
 * local calendar day. Calendar arithmetic via the Date constructor keeps
 * this correct across month/year boundaries and DST changes.
 */
export function addDays(date, days) {
  const { year, month, day } = parseCalendarDate(date);
  return new Date(year, month - 1, day + days);
}

/** Whole calendar days from `a` to `b` (b - a), timezone-independent. */
export function diffDays(a, b) {
  const pa = parseCalendarDate(a);
  const pb = parseCalendarDate(b);
  const startA = Date.UTC(pa.year, pa.month - 1, pa.day);
  const startB = Date.UTC(pb.year, pb.month - 1, pb.day);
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
