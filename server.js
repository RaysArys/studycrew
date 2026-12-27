// StudyCrew server: zero-dependency Node HTTP server.
//
// Serves the static UI from public/ and a small JSON API that wires the
// agent crew (src/agents.js) to the browser:
//
//   GET  /api/health               liveness + LLM mode
//   GET  /api/state                plan, cards, progress, LLM mode
//   GET  /api/progress             missions done, cards due, study streak
//   POST /api/plan                 { topics, examDate, dailyMinutes } -> plan
//   POST /api/mission/done         { missionId, done } -> mission + progress
//   POST /api/tutor                { topic, notes } -> explanation
//   POST /api/quiz                 { topic, notes, count } -> { sessionId, questions }
//   POST /api/grade                { sessionId, answers } -> results + new cards
//   GET  /api/due                  review cards due today
//   GET  /api/plan.ics             mission plan as an .ics calendar file
//   POST /api/review               { cardId, quality } -> rescheduled card
//   POST /api/demo/seed            load a sample plan + cards (for demos)
//   POST /api/reset                clear all saved progress
//   GET  /api/gradbuddy/colleges?state=TX   colleges for the money-check panel
//   GET  /api/gradbuddy/majors              majors for the money-check panel
//   POST /api/gradbuddy/plan       { college, major, state, familyIncome }
//
// The plan, cards, and study streak persist to a local JSON file
// (data/studycrew.json by default; override with STUDYCREW_DATA) so
// progress survives a restart. No API key and no dependencies needed.
//
// Run with: npm start   (PORT env var optional, default 3000)

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCrew } from './src/agents.js';
import { createStore, publicQuestion } from './src/store.js';
import { computeProgress } from './src/progress.js';
import { createGradBuddy, GradBuddyError } from './src/gradbuddy.js';
import { createCard, toISODate } from './src/sm2.js';
import { planToICS } from './src/ics.js';

const PUBLIC_DIR = fileURLToPath(new URL('./public', import.meta.url));
const DATA_FILE =
  process.env.STUDYCREW_DATA ?? fileURLToPath(new URL('./data/studycrew.json', import.meta.url));
const PORT = process.env.PORT === undefined ? 3000 : Number(process.env.PORT);
const MAX_BODY_BYTES = 1024 * 1024;

/** An error the student can fix by changing their input (HTTP 400). */
class BadRequest extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const crew = createCrew();
const store = createStore({ filePath: DATA_FILE });
const gradBuddy = createGradBuddy();

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      await serveStatic(req, res, url.pathname);
    }
  } catch (error) {
    const status = error instanceof BadRequest ? 400 : (error.status ?? 500);
    sendJSON(res, status, { error: error.message ?? 'Internal server error' });
  }
});

function progress() {
  return computeProgress({
    plan: store.plan,
    cards: store.allCards(),
    studyDays: store.studyDays(),
  });
}

async function handleApi(req, res, url) {
  const path = url.pathname;

  if (req.method === 'GET' && path === '/api/health') {
    return sendJSON(res, 200, { ok: true, llm: crew.llm.status() });
  }

  if (req.method === 'GET' && path === '/api/state') {
    return sendJSON(res, 200, {
      plan: store.plan,
      cards: store.allCards(),
      progress: progress(),
      llmMode: crew.llm.mode,
      llm: crew.llm.status(),
    });
  }

  if (req.method === 'GET' && path === '/api/progress') {
    return sendJSON(res, 200, { progress: progress() });
  }

  if (req.method === 'GET' && path === '/api/due') {
    return sendJSON(res, 200, { cards: crew.checker.reviewQueue(store.allCards()) });
  }

  if (req.method === 'GET' && path === '/api/plan.ics') {
    if (!store.plan) {
      return sendJSON(res, 404, { error: 'No plan yet — build one first, then export it.' });
    }
    res.writeHead(200, {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': 'attachment; filename="studycrew-plan.ics"',
    });
    return res.end(planToICS(store.plan));
  }

  if (req.method === 'GET' && path === '/api/gradbuddy/colleges') {
    return gradBuddyRoute(res, async () => ({
      colleges: await gradBuddy.listColleges(url.searchParams.get('state')),
    }));
  }

  if (req.method === 'GET' && path === '/api/gradbuddy/majors') {
    return gradBuddyRoute(res, async () => ({ majors: await gradBuddy.listMajors() }));
  }

  if (req.method !== 'POST') {
    return sendJSON(res, 404, { error: `No route for ${req.method} ${path}` });
  }

  const body = await readJSON(req);

  if (path === '/api/plan') {
    const plan = buildValidatedPlan(body);
    store.setPlan(plan);
    return sendJSON(res, 200, { plan, summary: crew.planner.summary(plan), progress: progress() });
  }

  if (path === '/api/mission/done') {
    if (!body.missionId) throw new BadRequest('missionId is required');
    const mission = store.setMissionDone(body.missionId, body.done);
    if (!mission) return sendJSON(res, 404, { error: 'Mission not found' });
    return sendJSON(res, 200, { mission, progress: progress() });
  }

  if (path === '/api/tutor') {
    requireTopic(body);
    const explanation = await crew.tutor.teach(body.topic, body.notes ?? '');
    return sendJSON(res, 200, { explanation });
  }

  if (path === '/api/quiz') {
    requireTopic(body);
    const count = validateQuizCount(body.count);
    const questions = await crew.quizzer.quiz(body.topic, body.notes ?? '', count);
    const sessionId = store.startQuiz(questions);
    return sendJSON(res, 200, {
      sessionId,
      questions: questions.map(publicQuestion),
    });
  }

  if (path === '/api/grade') {
    const questions = store.getQuiz(body.sessionId);
    if (!questions) {
      return sendJSON(res, 404, {
        error: 'Quiz session not found — it may have expired with a server restart. Start a new quiz.',
      });
    }
    if (!Array.isArray(body.answers) && (body.answers === null || typeof body.answers !== 'object')) {
      throw new BadRequest('answers must be an array');
    }
    const checked = await crew.checker.checkQuiz(questions, body.answers ?? []);
    const cards = crew.checker.cardsFromQuiz(questions, checked, new Date(), body.sessionId);
    for (const card of cards) store.upsertCard(card);
    store.recordStudyDay();
    return sendJSON(res, 200, {
      score: checked.score,
      total: checked.total,
      percentage: checked.percentage,
      results: checked.results,
      cardsCreated: cards.length,
      progress: progress(),
    });
  }

  if (path === '/api/review') {
    const card = store.getCard(body.cardId);
    if (!card) return sendJSON(res, 404, { error: 'Card not found' });
    const quality = Number(body.quality);
    if (!Number.isInteger(quality) || quality < 0 || quality > 5) {
      throw new BadRequest('quality must be an integer from 0 to 5');
    }
    const updated = crew.checker.review(card, quality);
    store.upsertCard(updated);
    store.recordStudyDay();
    return sendJSON(res, 200, { card: updated, progress: progress() });
  }

  if (path === '/api/demo/seed') {
    seedDemoData();
    return sendJSON(res, 200, {
      plan: store.plan,
      summary: crew.planner.summary(store.plan),
      progress: progress(),
    });
  }

  if (path === '/api/reset') {
    store.reset();
    return sendJSON(res, 200, { progress: progress() });
  }

  if (path === '/api/gradbuddy/plan') {
    return gradBuddyRoute(res, async () => ({
      check: await gradBuddy.plan({
        college: body.college,
        major: body.major,
        state: body.state,
        familyIncome: body.familyIncome,
      }),
    }));
  }

  return sendJSON(res, 404, { error: `No route for POST ${path}` });
}

/**
 * Run a GradBuddy call and map its errors: bad input stays a 400 the
 * student can fix, upstream/network trouble becomes a 502 with a
 * friendly message. The study core never depends on this route.
 */
async function gradBuddyRoute(res, run) {
  try {
    return sendJSON(res, 200, await run());
  } catch (error) {
    if (error instanceof GradBuddyError) {
      const status = error.status === 400 ? 400 : 502;
      return sendJSON(res, status, {
        error: error.message,
        field: error.field,
        closest: error.closest,
      });
    }
    throw error;
  }
}

function requireTopic(body) {
  if (!body.topic || !String(body.topic).trim()) {
    throw new BadRequest('Please pick a topic first.');
  }
}

/**
 * Validate /api/plan input and build the plan. Every problem the student
 * can fix becomes a 400 with a plain-language message; the exam date is
 * a local calendar day ("YYYY-MM-DD" from the date picker), never an
 * instant, so plans land on the right days in every timezone.
 */
function buildValidatedPlan(body) {
  const topics = Array.isArray(body.topics)
    ? body.topics
        .map((t) => (typeof t === 'string' ? { name: t, weight: 1 } : t))
        .filter((t) => t && String(t.name ?? '').trim())
    : [];
  if (topics.length === 0) {
    throw new BadRequest('Add at least one syllabus topic, one per line.');
  }
  if (topics.length > 30) {
    throw new BadRequest('That is a lot of topics — keep it to 30 or fewer per plan.');
  }

  let examISO;
  try {
    examISO = toISODate(body.examDate);
  } catch {
    throw new BadRequest('Pick a valid exam date.');
  }
  const todayISO = toISODate(new Date());
  if (examISO <= todayISO) {
    throw new BadRequest('Your exam date must be in the future — pick a date after today.');
  }

  const dailyMinutes = Number(body.dailyMinutes ?? 60);
  if (!Number.isFinite(dailyMinutes) || dailyMinutes < 5 || dailyMinutes > 600) {
    throw new BadRequest('Minutes per day must be between 5 and 600.');
  }
  const sessionMinutes = Number(body.sessionMinutes ?? 25);
  if (!Number.isFinite(sessionMinutes) || sessionMinutes < 5 || sessionMinutes > 120) {
    throw new BadRequest('Session length must be between 5 and 120 minutes.');
  }
  const reviewDays = Number(body.reviewDays ?? 1);
  if (!Number.isInteger(reviewDays) || reviewDays < 0 || reviewDays > 14) {
    throw new BadRequest('Review days must be a whole number from 0 to 14.');
  }

  try {
    return crew.planner.plan({
      topics,
      examDate: examISO,
      dailyMinutes,
      sessionMinutes,
      reviewDays,
    });
  } catch (error) {
    throw new BadRequest(error.message);
  }
}

function validateQuizCount(count) {
  if (count === undefined || count === null) return 5;
  const n = Number(count);
  if (!Number.isInteger(n) || n < 1 || n > 10) {
    throw new BadRequest('Quiz size must be a whole number from 1 to 10.');
  }
  return n;
}

/**
 * Load a realistic demo: a 10-day biology plan starting today, two of
 * today's missions already done, and three review cards due now — so a
 * first-time visitor (or a demo recording) sees every feature at once.
 * Replaces any existing progress; the UI labels it as demo data.
 */
function seedDemoData() {
  store.reset();
  const now = new Date();
  const exam = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 10);
  const plan = crew.planner.plan({
    topics: [
      { name: 'Photosynthesis', weight: 2 },
      { name: 'Cell Respiration', weight: 1 },
      { name: 'Genetics Basics', weight: 1 },
    ],
    examDate: toISODate(exam),
    dailyMinutes: 50,
    sessionMinutes: 25,
    reviewDays: 1,
  });
  store.setPlan(plan);

  const todayMissions = plan.days[0]?.missions ?? [];
  for (const mission of todayMissions.slice(0, 2)) {
    store.setMissionDone(mission.id, true, now);
  }

  const demoCards = [
    {
      id: 'card-demo-1',
      front: 'Fill in the blank:\nThe green pigment ____ absorbs light energy in the leaves.',
      back: 'chlorophyll — The green pigment chlorophyll absorbs light energy in the leaves.',
      topic: 'Photosynthesis',
    },
    {
      id: 'card-demo-2',
      front: 'Which term completes this statement?\nIt happens mainly in the ____ of the cell.',
      back: 'mitochondria — Cell respiration happens mainly in the mitochondria of the cell.',
      topic: 'Cell Respiration',
    },
    {
      id: 'card-demo-3',
      front: 'Fill in the blank:\nEach gene can have different versions called ____.',
      back: 'alleles — Each gene can have different versions called alleles.',
      topic: 'Genetics Basics',
    },
  ];
  for (const demo of demoCards) {
    store.upsertCard({ ...createCard(demo, now), seedQuality: 4 });
  }
  store.recordStudyDay(now);
}

async function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = normalize(join(PUBLIC_DIR, relative));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const content = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[extname(filePath)] ?? 'application/octet-stream',
    });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

function readJSON(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const error = new BadRequest('Request body too large');
        error.status = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new BadRequest('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJSON(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

server.listen(PORT, () => {
  console.log(`StudyCrew running at http://localhost:${PORT} (LLM mode: ${crew.llm.mode})`);
  console.log(`Progress is saved to ${DATA_FILE}`);
});
