import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createCrew } from '../src/agents.js';
import { createLLM } from '../src/llm.js';
import { createStore, publicQuestion } from '../src/store.js';

const NOW = new Date('2026-12-20T12:00:00Z');
const NOTES =
  'Photosynthesis is how plants make food using sunlight. ' +
  'The green pigment **chlorophyll** absorbs light energy in the leaves. ' +
  'Plants take in **carbon dioxide** from the air and water from the soil. ' +
  'The plant produces **glucose**, which stores energy for growth. ' +
  '**Oxygen** is released into the air as a byproduct.';

function mockCrew() {
  return createCrew({ llm: createLLM({}) });
}

test('LLM layer picks mock mode without a key and remote mode with one', () => {
  assert.equal(createLLM({}).mode, 'mock');
  assert.equal(createLLM({ LLM_API_KEY: 'sk-test' }).mode, 'remote');
});

test('Planner builds a plan through the crew', () => {
  const { planner } = mockCrew();
  const plan = planner.plan({
    topics: ['Photosynthesis'],
    examDate: new Date('2026-12-27T12:00:00Z'),
    startDate: NOW,
  });
  assert.equal(plan.days.length, 7);
  assert.ok(planner.todaysMissions(plan, NOW).length > 0);
  assert.equal(planner.summary(plan).days, 7);
});

test('Tutor explains from notes in mock mode', async () => {
  const { tutor } = mockCrew();
  const explanation = await tutor.teach('Photosynthesis', NOTES);
  assert.equal(explanation.source, 'mock');
  assert.match(explanation.summary, /Photosynthesis is how plants make food/);
  assert.ok(explanation.keyPoints.length >= 3);
  assert.ok(explanation.keyPoints.some((p) => p.includes('chlorophyll')));
});

test('Tutor falls back to a study scaffold without notes', async () => {
  const { tutor } = mockCrew();
  const explanation = await tutor.teach('Gravity', '');
  assert.ok(explanation.keyPoints.length >= 3);
  assert.match(explanation.summary, /notes/i);
});

test('Quizzer builds answerable questions from notes', async () => {
  const { quizzer } = mockCrew();
  const questions = await quizzer.quiz('Photosynthesis', NOTES, 5);
  assert.ok(questions.length >= 3);

  for (const q of questions) {
    if (q.type === 'choice') {
      assert.ok(q.choices.includes(q.choices[q.correctIndex]));
      assert.ok(NOTES.toLowerCase().includes(q.choices[q.correctIndex].toLowerCase()));
    } else {
      assert.ok(q.acceptedAnswers.length >= 1);
    }
  }

  const perfectAnswers = questions.map((q) =>
    q.type === 'choice' ? q.correctIndex : q.acceptedAnswers[0],
  );
  const graded = quizzer.grade(questions, perfectAnswers);
  assert.equal(graded.percentage, 100);
});

test('Quizzer returns an open-ended recall question without notes', async () => {
  const { quizzer } = mockCrew();
  const questions = await quizzer.quiz('Gravity', '', 3);
  assert.equal(questions.length, 1);
  assert.equal(questions[0].openEnded, true);
});

test('Checker grades, gives feedback, and seeds review cards', async () => {
  const { quizzer, checker } = mockCrew();
  const questions = await quizzer.quiz('Photosynthesis', NOTES, 4);
  const answers = questions.map((q, i) =>
    i === 0 ? 'wrong answer' : q.type === 'choice' ? q.correctIndex : q.acceptedAnswers[0],
  );

  const checked = await checker.checkQuiz(questions, answers);
  assert.equal(checked.results[0].correct, false);
  assert.equal(checked.results[0].quality, 1);
  assert.match(checked.results[0].feedback, /Not quite/);
  assert.equal(checked.results[1].correct, true);
  assert.match(checked.results[1].feedback, /Correct/);

  const cards = checker.cardsFromQuiz(questions, checked, NOW);
  assert.equal(cards.length, questions.length);
  assert.equal(cards[0].dueDate, '2026-12-20'); // due today, joins the queue now
  assert.equal(cards[0].seedQuality, 1);

  const queue = checker.reviewQueue(cards, NOW);
  assert.equal(queue.length, cards.length);

  const reviewed = checker.review(cards[1], 5, NOW);
  assert.equal(reviewed.dueDate, '2026-12-21'); // first SM-2 interval: 1 day
  assert.equal(checker.reviewQueue([reviewed], NOW).length, 0);
  assert.equal(
    checker.reviewQueue([reviewed], new Date('2026-12-21T12:00:00Z')).length,
    1,
  );
});

test('store keeps quiz answer keys server-side', async () => {
  const { quizzer } = mockCrew();
  const store = createStore();
  const questions = await quizzer.quiz('Photosynthesis', NOTES, 3);
  const id = store.startQuiz(questions);
  assert.deepEqual(store.getQuiz(id), questions);

  const pub = publicQuestion(questions.find((q) => q.type === 'choice') ?? questions[0]);
  assert.equal('correctIndex' in pub, false);
  assert.equal('acceptedAnswers' in pub, false);
  assert.equal('explanation' in pub, false);
});
