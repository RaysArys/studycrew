// Calendar export: turn the mission plan into an .ics file students can
// import into Google Calendar / Apple Calendar, so missions show up next
// to their classes. All-day events on the mission's local calendar day —
// no timezone conversion, matching the rest of the app's date handling.

function escapeText(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function compactDate(isoDate) {
  return isoDate.replace(/-/g, '');
}

function nextDay(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + 1));
  return date.toISOString().slice(0, 10);
}

function stamp(now) {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Build an iCalendar string with one all-day event per mission. */
export function planToICS(plan, now = new Date()) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//StudyCrew//Cosmo Hacks 2026//EN',
    'CALSCALE:GREGORIAN',
  ];
  for (const day of plan?.days ?? []) {
    for (const mission of day.missions ?? []) {
      lines.push(
        'BEGIN:VEVENT',
        `UID:${mission.id}@studycrew`,
        `DTSTAMP:${stamp(now)}`,
        `DTSTART;VALUE=DATE:${compactDate(mission.date)}`,
        `DTEND;VALUE=DATE:${compactDate(nextDay(mission.date))}`,
        `SUMMARY:${escapeText(`StudyCrew: ${mission.title} (${mission.minutes} min)`)}`,
        `DESCRIPTION:${escapeText(
          `${mission.type} session for ${mission.topic}. Open StudyCrew to learn, quiz, and review.`,
        )}`,
        'END:VEVENT',
      );
    }
  }
  if (plan?.examDate) {
    lines.push(
      'BEGIN:VEVENT',
      'UID:exam-day@studycrew',
      `DTSTAMP:${stamp(now)}`,
      `DTSTART;VALUE=DATE:${compactDate(plan.examDate)}`,
      `DTEND;VALUE=DATE:${compactDate(nextDay(plan.examDate))}`,
      'SUMMARY:Exam day — good luck!',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
