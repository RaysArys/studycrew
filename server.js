// StudyCrew server: zero-dependency Node HTTP server.
//
// Serves the static UI from public/ and a small JSON API that wires the
// agent crew (src/agents.js) to the browser:
//
//   GET  /api/state                plan, cards, progress, LLM mode
//   GET  /api/progress             missions done, cards due, study streak
//   POST /api/plan                 { topics, examDate, dailyMinutes } -> plan
//   POST /api/mission/done         { missionId, done } -> mission + progress
//   POST /api/tutor                { topic, notes } -> explanation
//   POST /api/quiz                 { topic, notes, count } -> { sessionId, questions }
//   POST /api/grade                { sessionId, answers } -> results + new cards
//   GET  /api/due                  review cards due today
//   POST /api/review               { cardId, quality } -> rescheduled card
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

const PUBLIC_DIR = fileURLToPath(new URL('./public', import.meta.url));
const DATA_FILE =
  process.env.STUDYCREW_DATA ?? fileURLToPath(new URL('./data/studycrew.json', import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 1024 * 1024;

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
    sendJSON(res, 500, { error: error.message ?? 'Internal server error' });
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

  if (req.method === 'GET' && path === '/api/state') {
    return sendJSON(res, 200, {
      plan: store.plan,
      cards: store.allCards(),
      progress: progress(),
      llmMode: crew.llm.mode,
    });
  }

  if (req.method === 'GET' && path === '/api/progress') {
    return sendJSON(res, 200, { progress: progress() });
  }

  if (req.method === 'GET' && path === '/api/due') {
    return sendJSON(res, 200, { cards: crew.checker.reviewQueue(store.allCards()) });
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
    const plan = crew.planner.plan({
      topics: body.topics,
      examDate: parseDate(body.examDate),
      dailyMinutes: body.dailyMinutes ?? 60,
      sessionMinutes: body.sessionMinutes ?? 25,
      reviewDays: body.reviewDays ?? 1,
    });
    store.setPlan(plan);
    return sendJSON(res, 200, { plan, summary: crew.planner.summary(plan), progress: progress() });
  }

  if (path === '/api/mission/done') {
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
    const questions = await crew.quizzer.quiz(body.topic, body.notes ?? '', body.count ?? 5);
    const sessionId = store.startQuiz(questions);
    return sendJSON(res, 200, {
      sessionId,
      questions: questions.map(publicQuestion),
    });
  }

  if (path === '/api/grade') {
    const questions = store.getQuiz(body.sessionId);
    if (!questions) return sendJSON(res, 404, { error: 'Quiz session not found' });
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
    const updated = crew.checker.review(card, body.quality);
    store.upsertCard(updated);
    store.recordStudyDay();
    return sendJSON(res, 200, { card: updated, progress: progress() });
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
    throw new Error('topic is required');
  }
}

/** Parse "YYYY-MM-DD" at UTC noon so calendar-day math is timezone-safe. */
function parseDate(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T12:00:00Z`);
  }
  return new Date(value);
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
        reject(new Error('Request body too large'));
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
        reject(new Error('Invalid JSON body'));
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
