import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createCrew } from '../src/agents.js';
import { createLLM } from '../src/llm.js';
import { createStore } from '../src/store.js';

const NOTES =
  'Photosynthesis is how plants make food using sunlight. ' +
  'The green pigment **chlorophyll** absorbs light energy in the leaves. ' +
  'Plants take in **carbon dioxide** from the air and water from the soil. ' +
  'The plant produces **glucose**, which stores energy for growth. ' +
  '**Oxygen** is released into the air as a byproduct.';

test('cards from two quizzes do not overwrite each other in the deck', async () => {
  const crew = createCrew({ llm: createLLM({}) });
  const store = createStore();

  async function runQuiz() {
    const questions = await crew.quizzer.quiz('Photosynthesis', NOTES, 5);
    const sessionId = store.startQuiz(questions);
    const answers = questions.map((q) => (q.type === 'choice' ? q.correctIndex : q.acceptedAnswers[0]));
    const checked = await crew.checker.checkQuiz(questions, answers);
    const cards = crew.checker.cardsFromQuiz(questions, checked, new Date(), sessionId);
    for (const card of cards) store.upsertCard(card);
    return cards.length;
  }

  const firstCount = await runQuiz();
  const secondCount = await runQuiz();
  assert.ok(firstCount >= 3);
  assert.equal(store.allCards().length, firstCount + secondCount);
});
