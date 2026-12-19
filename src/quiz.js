// Quiz grading: deterministic checks for multiple-choice, short-answer, and
// open-ended recall questions, plus the mapping from results to SM-2 quality
// grades so quiz performance can feed the spaced-repetition queue.
//
// Question shapes:
//  - { type: 'choice', choices: [...], correctIndex }
//  - { type: 'text', acceptedAnswers: [...] }        (exact-ish match)
//  - { type: 'text', openEnded: true }               (self-check recall)

/**
 * Normalize a free-text answer for comparison: lowercase, strip accents and
 * punctuation, collapse whitespace. "Photosynthesis." and "photosynthesis"
 * compare equal.
 */
export function normalizeAnswer(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Grade one question against one answer. */
export function gradeQuestion(question, answer) {
  const base = {
    questionId: question.id,
    given: answer ?? null,
    explanation: question.explanation ?? null,
  };
  if (question.type === 'choice') {
    const correct = Number(answer) === question.correctIndex;
    return {
      ...base,
      correct,
      expected: question.choices?.[question.correctIndex] ?? null,
    };
  }
  // Text questions.
  const given = normalizeAnswer(answer);
  if (question.openEnded) {
    // Open-ended recall has no single right answer; a substantive attempt
    // (4+ words) counts as recalled, and the Checker adds guidance feedback.
    const wordCount = given === '' ? 0 : given.split(' ').length;
    return { ...base, correct: wordCount >= 4, expected: null, openEnded: true };
  }
  const accepted = (question.acceptedAnswers ?? []).map(normalizeAnswer);
  return {
    ...base,
    correct: given.length > 0 && accepted.includes(given),
    expected: question.acceptedAnswers?.[0] ?? null,
  };
}

/**
 * Grade a whole quiz. `answers` may be an array aligned with `questions`
 * or an object keyed by question id.
 */
export function gradeQuiz(questions, answers) {
  const getAnswer = Array.isArray(answers)
    ? (_question, index) => answers[index]
    : (question) => answers?.[question.id];
  const results = questions.map((question, index) =>
    gradeQuestion(question, getAnswer(question, index)),
  );
  const score = results.filter((r) => r.correct).length;
  const total = questions.length;
  const percentage = total === 0 ? 0 : Math.round((score / total) * 100);
  return { score, total, percentage, results };
}

/** SM-2 quality (0-5) for a single checked answer. */
export function qualityFromResult(correct, { confident = false } = {}) {
  if (!correct) return 1;
  return confident ? 5 : 4;
}

/** SM-2 quality (0-5) for an overall quiz percentage. */
export function qualityFromScore(percentage) {
  if (percentage >= 90) return 5;
  if (percentage >= 75) return 4;
  if (percentage >= 60) return 3;
  if (percentage >= 40) return 2;
  return 1;
}
