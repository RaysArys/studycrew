// The StudyCrew: four cooperating agents that carry a student from syllabus
// to exam day.
//
//  - Planner  builds the day-by-day mission plan (scheduler.js).
//  - Tutor    explains a topic, grounded in the student's notes (llm.js).
//  - Quizzer  generates questions and grades them (llm.js + quiz.js).
//  - Checker  gives per-answer feedback and turns quiz results into SM-2
//             review cards, then runs the spaced-repetition queue (sm2.js).
//
// Grading verdicts always come from the deterministic code in quiz.js; the
// LLM only writes explanations, questions, and feedback wording.

import { buildPlan, missionsForDate, planSummary } from './scheduler.js';
import { gradeQuestion, gradeQuiz, qualityFromResult } from './quiz.js';
import { createCard, dueCards, reviewCard } from './sm2.js';
import { createLLM } from './llm.js';

export function createCrew({ llm = createLLM() } = {}) {
  const planner = {
    name: 'Planner',
    role: 'Turns your syllabus and exam date into daily missions.',
    plan(input) {
      return buildPlan(input);
    },
    todaysMissions(plan, date = new Date()) {
      return missionsForDate(plan, date);
    },
    summary(plan) {
      return planSummary(plan);
    },
  };

  const tutor = {
    name: 'Tutor',
    role: 'Explains each topic from your own class notes.',
    async teach(topic, notes = '') {
      return llm.explain(topic, notes);
    },
  };

  const quizzer = {
    name: 'Quizzer',
    role: 'Writes short quizzes and grades them fairly.',
    async quiz(topic, notes = '', count = 5) {
      return llm.makeQuiz(topic, notes, count);
    },
    grade(questions, answers) {
      return gradeQuiz(questions, answers);
    },
  };

  const checker = {
    name: 'Checker',
    role: 'Gives feedback and schedules reviews with spaced repetition.',
    /** Grade one answer and attach feedback + an SM-2 quality grade. */
    async check(question, answer, { confident = false } = {}) {
      const verdict = gradeQuestion(question, answer);
      const feedback = await llm.feedback(question, answer, verdict);
      return {
        ...verdict,
        feedback,
        quality: qualityFromResult(verdict.correct, { confident }),
      };
    },
    /** Check a whole graded quiz, one feedback message per question. */
    async checkQuiz(questions, answers) {
      const graded = gradeQuiz(questions, answers);
      const results = [];
      for (let i = 0; i < questions.length; i++) {
        const verdict = graded.results[i];
        const answer = Array.isArray(answers) ? answers[i] : answers?.[questions[i].id];
        results.push({
          ...verdict,
          feedback: await llm.feedback(questions[i], answer, verdict),
          quality: qualityFromResult(verdict.correct),
        });
      }
      return { ...graded, results };
    },
    /**
     * Turn a checked question into a review card due today. The quiz result
     * is kept as `seedQuality`; the first real SM-2 grade happens when the
     * student reviews the card in the queue.
     *
     * Card ids include the quiz session id: question ids (q1, q2, ...)
     * repeat in every quiz, so `card-q1` alone would make a later quiz
     * overwrite an earlier quiz's cards in the deck.
     */
    toCard(question, result, now = new Date(), sessionId = null) {
      const card = createCard(
        {
          id: sessionId ? `card-${sessionId}-${question.id}` : `card-${question.id}`,
          front: question.prompt,
          back: result.expected ?? question.explanation ?? '',
          topic: question.topic ?? null,
        },
        now,
      );
      return { ...card, seedQuality: result.quality };
    },
    cardsFromQuiz(questions, checkedQuiz, now = new Date(), sessionId = null) {
      return questions.map((question, i) =>
        this.toCard(question, checkedQuiz.results[i], now, sessionId),
      );
    },
    reviewQueue(cards, now = new Date()) {
      return dueCards(cards, now);
    },
    review(card, quality, now = new Date()) {
      return reviewCard(card, quality, now);
    },
  };

  return { planner, tutor, quizzer, checker, llm };
}
