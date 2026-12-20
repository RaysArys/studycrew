// End-to-end HTTP test: boots the real server on a scratch data file
// and walks the whole study flow — plan -> mission done -> tutor ->
// quiz -> grade -> review -> progress — plus input validation and
// persistence across a server restart.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER_PATH = fileURLToPath(new URL('../server.js', import.meta.url));
const PORT = 4319;
const BASE = `http://127.0.0.1:${PORT}`;

let child = null;
let dataDir = null;
let dataFile = null;

async function startServer() {
  child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, PORT: String(PORT), STUDYCREW_DATA: dataFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

async function stopServer() {
  if (!child) return;
  const done = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  await done;
  child = null;
}

async function api(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

function localISO(date) {
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${mm}-${dd}`;
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'studycrew-http-'));
  dataFile = join(dataDir, 'studycrew.json');
  await startServer();
});

after(async () => {
  await stopServer();
  rmSync(dataDir, { recursive: true, force: true });
});

test('health endpoint reports ok and LLM status', async () => {
  const { status, data } = await api('/api/health');
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.ok(data.llm.label.length > 0);
});

test('plan validation rejects bad input with 400 and clear messages', async () => {
  const today = localISO(new Date());

  let res = await api('/api/plan', { topics: [], examDate: '2999-01-01' });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /topic/i);

  res = await api('/api/plan', { topics: ['Biology'], examDate: today });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /future/i);

  res = await api('/api/plan', { topics: ['Biology'], examDate: '2026-02-30' });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /valid exam date/i);

  res = await api('/api/plan', { topics: ['Biology'], examDate: '2999-01-01', dailyMinutes: 2 });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /Minutes per day/);

  res = await api('/api/tutor', { topic: '  ' });
  assert.equal(res.status, 400);

  res = await api('/api/quiz', { topic: 'Biology', count: 99 });
  assert.equal(res.status, 400);
});

test('full study flow: plan, mission, tutor, quiz, grade, review', async () => {
  const exam = new Date();
  exam.setDate(exam.getDate() + 7);

  const planRes = await api('/api/plan', {
    topics: [
      { name: 'Photosynthesis', weight: 2 },
      { name: 'Genetics Basics', weight: 1 },
    ],
    examDate: localISO(exam),
    dailyMinutes: 50,
  });
  assert.equal(planRes.status, 200);
  const plan = planRes.data.plan;
  assert.equal(plan.days[0].date, localISO(new Date()));
  assert.ok(planRes.data.summary.missions > 0);

  const firstMission = plan.days[0].missions[0];
  const doneRes = await api('/api/mission/done', { missionId: firstMission.id, done: true });
  assert.equal(doneRes.status, 200);
  assert.equal(doneRes.data.progress.missionsDone, 1);
  assert.equal(doneRes.data.progress.streakDays, 1);

  const notes =
    'Photosynthesis is how plants make food using sunlight. ' +
    'The green pigment **chlorophyll** absorbs light energy in the leaves. ' +
    'Plants take in **carbon dioxide** from the air and water from the soil. ' +
    'The plant produces **glucose**, which stores energy for growth. ' +
    '**Oxygen** is released into the air as a byproduct.';

  const tutorRes = await api('/api/tutor', { topic: 'Photosynthesis', notes });
  assert.equal(tutorRes.status, 200);
  assert.ok(tutorRes.data.explanation.summary.length > 0);
  assert.ok(tutorRes.data.explanation.selfCheck.length > 0);

  const quizRes = await api('/api/quiz', { topic: 'Photosynthesis', notes, count: 5 });
  assert.equal(quizRes.status, 200);
  const { sessionId, questions } = quizRes.data;
  assert.ok(questions.length >= 3);
  for (const q of questions) {
    assert.equal(q.correctIndex, undefined, 'answer keys must not reach the browser');
    assert.equal(q.acceptedAnswers, undefined, 'answer keys must not reach the browser');
  }

  // Answer text questions with the known terms; pick choice 0 blindly.
  const answers = questions.map((q) => {
    if (q.type === 'choice') return 0;
    const blank = q.prompt.toLowerCase();
    if (blank.includes('pigment')) return 'chlorophyll';
    if (blank.includes('take in')) return 'carbon dioxide';
    if (blank.includes('produces')) return 'glucose';
    if (blank.includes('released')) return 'oxygen';
    return 'photosynthesis';
  });
  const gradeRes = await api('/api/grade', { sessionId, answers });
  assert.equal(gradeRes.status, 200);
  assert.equal(gradeRes.data.total, questions.length);
  assert.ok(gradeRes.data.score >= 3, `expected most answers right, got ${gradeRes.data.score}`);
  assert.equal(gradeRes.data.cardsCreated, questions.length);
  assert.ok(gradeRes.data.results.every((r) => typeof r.feedback === 'string' && r.feedback.length > 0));

  const dueRes = await api('/api/due');
  assert.equal(dueRes.status, 200);
  assert.equal(dueRes.data.cards.length, questions.length);

  const badReview = await api('/api/review', { cardId: dueRes.data.cards[0].id, quality: 9 });
  assert.equal(badReview.status, 400);

  const reviewRes = await api('/api/review', { cardId: dueRes.data.cards[0].id, quality: 4 });
  assert.equal(reviewRes.status, 200);
  assert.equal(reviewRes.data.card.intervalDays, 1);
  assert.equal(reviewRes.data.progress.cardsDueToday, questions.length - 1);
});

test('progress survives a server restart', async () => {
  await stopServer();
  await startServer();
  const { status, data } = await api('/api/state');
  assert.equal(status, 200);
  assert.ok(data.plan, 'plan persisted');
  assert.ok(data.cards.length > 0, 'cards persisted');
  assert.equal(data.progress.missionsDone, 1);
  assert.equal(data.progress.streakDays, 1);
});

test('demo seed loads a plan with due cards; reset clears it', async () => {
  const seed = await api('/api/demo/seed', {});
  assert.equal(seed.status, 200);
  assert.equal(seed.data.plan.topics.length, 3);
  assert.equal(seed.data.progress.missionsDone, 2);
  assert.equal(seed.data.progress.cardsDueToday, 3);

  const reset = await api('/api/reset', {});
  assert.equal(reset.status, 200);
  assert.equal(reset.data.progress.missionsTotal, 0);
  const state = await api('/api/state');
  assert.equal(state.data.plan, null);
  assert.equal(state.data.cards.length, 0);
});

test('unknown routes and missing resources return 404, not 500', async () => {
  assert.equal((await api('/api/nope')).status, 404);
  assert.equal((await api('/api/grade', { sessionId: 'quiz-999', answers: [] })).status, 404);
  assert.equal((await api('/api/review', { cardId: 'nope', quality: 3 })).status, 404);
});
