// LLM layer: offline mock quality + remote mode with a stubbed fetch
// (success parsing, transient retry, fast fallback on a bad key).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createLLM } from '../src/llm.js';

const NOTES =
  'Photosynthesis is how plants make food using sunlight. ' +
  'The green pigment **chlorophyll** absorbs light energy in the leaves. ' +
  'Plants take in **carbon dioxide** from the air and water from the soil. ' +
  'The plant produces **glucose**, which stores energy for growth.';

test('mock explain teaches from notes with example and self-check', async () => {
  const llm = createLLM({});
  assert.equal(llm.mode, 'mock');
  const explanation = await llm.explain('Photosynthesis', NOTES);
  assert.equal(explanation.source, 'mock');
  assert.ok(explanation.summary.includes('Photosynthesis'));
  assert.ok(explanation.keyPoints.length >= 3);
  assert.ok(explanation.example.includes('chlorophyll'));
  assert.ok(explanation.selfCheck.length > 0);
});

test('mock explain without notes still gives a study scaffold', async () => {
  const llm = createLLM({});
  const explanation = await llm.explain('Volcanoes', '');
  assert.ok(explanation.summary.includes('Volcanoes'));
  assert.ok(explanation.keyPoints.length >= 3);
  assert.ok(explanation.selfCheck.length > 0);
});

test('mock quiz mixes fill-in-the-blank and multiple choice from notes', async () => {
  const llm = createLLM({});
  const questions = await llm.makeQuiz('Photosynthesis', NOTES, 5);
  assert.ok(questions.length >= 3);
  for (const q of questions) {
    assert.ok(q.prompt.length > 0);
    assert.ok(q.explanation, 'every question carries an explanation');
  }
});

test('status label describes the active mode', () => {
  assert.match(createLLM({}).status().label, /Offline demo/);
  const remote = createLLM({ LLM_API_KEY: 'k', LLM_MODEL: 'm1', LLM_BASE_URL: 'https://example.test/v1' });
  assert.match(remote.status().label, /m1/);
  assert.match(remote.status().label, /example\.test/);
});

function stubFetch(responses) {
  let calls = 0;
  const fetchImpl = async () => {
    const next = responses[Math.min(calls, responses.length - 1)];
    calls += 1;
    if (next instanceof Error) throw next;
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      json: async () => next.body,
    };
  };
  fetchImpl.calls = () => calls;
  return fetchImpl;
}

const chatBody = (payload) => ({
  choices: [{ message: { content: JSON.stringify(payload) } }],
});

test('remote explain parses JSON including example and self-check', async () => {
  const fetchImpl = stubFetch([
    {
      status: 200,
      body: chatBody({
        summary: 'Plants turn light into food.',
        keyPoints: ['Chlorophyll absorbs light', 'Glucose stores energy'],
        example: 'A sunflower tracking the sun.',
        selfCheck: 'What gas do plants release?',
      }),
    },
  ]);
  const llm = createLLM({ LLM_API_KEY: 'k' }, { fetchImpl });
  const explanation = await llm.explain('Photosynthesis', NOTES);
  assert.equal(explanation.source, 'remote');
  assert.equal(explanation.example, 'A sunflower tracking the sun.');
  assert.equal(explanation.selfCheck, 'What gas do plants release?');
});

test('remote transient 500 is retried once, then succeeds', async () => {
  const fetchImpl = stubFetch([
    { status: 500, body: {} },
    { status: 200, body: chatBody({ summary: 'S', keyPoints: ['a'] }) },
  ]);
  const llm = createLLM({ LLM_API_KEY: 'k' }, { fetchImpl });
  const explanation = await llm.explain('Photosynthesis', NOTES);
  assert.equal(explanation.source, 'remote');
  assert.equal(fetchImpl.calls(), 2);
});

test('remote 401 (bad key) fails fast into mock fallback', async () => {
  const fetchImpl = stubFetch([{ status: 401, body: {} }]);
  const llm = createLLM({ LLM_API_KEY: 'bad' }, { fetchImpl });
  const explanation = await llm.explain('Photosynthesis', NOTES);
  assert.equal(explanation.source, 'mock-fallback');
  assert.equal(fetchImpl.calls(), 1);
  assert.ok(explanation.summary.includes('Photosynthesis'));
});

test('remote quiz falls back to mock questions when the API is down', async () => {
  const fetchImpl = stubFetch([new Error('network down'), new Error('network down')]);
  const llm = createLLM({ LLM_API_KEY: 'k' }, { fetchImpl });
  const questions = await llm.makeQuiz('Photosynthesis', NOTES, 3);
  assert.ok(questions.length > 0);
});
