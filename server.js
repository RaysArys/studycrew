// StudyCrew server: zero-dependency Node HTTP server.
//
// Serves the static UI from public/ and a small JSON API that wires the
// agent crew (src/agents.js) to the browser:
//
//   GET  /api/state          current plan, cards, and LLM mode
//   POST /api/plan           { topics, examDate, dailyMinutes } -> plan
//   POST /api/mission/done   { missionId, done } -> updated mission
//   POST /api/tutor          { topic, notes } -> explanation
//   POST /api/quiz           { topic, notes, count } -> { sessionId, questions }
//   POST /api/grade          { sessionId, answers } -> results + new cards
//   GET  /api/due            review cards due today
//   POST /api/review         { cardId, quality } -> rescheduled card
//
// Run with: npm start   (PORT env var optional, default 3000)

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCrew } from './src/agents.js';
import { createStore, publicQuestion } from './src/store.js';

const PUBLIC_DIR = fileURLToPath(new URL('./public', import.meta.url));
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
const store = createStore();

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url.pathname);
    } else {
      await serveStatic(req, res, url.pathname);
    }
  } catch (error) {
    sendJSON(res, 500, { error: error.message ?? 'Internal server error' });
  }
});

async function handleApi(req, res, path) {
  if (req.method === 'GET' && path === '/api/state') {
    return sendJSON(res, 200, {
      plan: store.plan,
      cards: store.allCards(),
      llmMode: crew.llm.mode,
    });
  }

  if (req.method === 'GET' && path === '/api/due') {
    return sendJSON(res, 200, { cards: crew.checker.reviewQueue(store.allCards()) });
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
    return sendJSON(res, 200, { plan, summary: crew.planner.summary(plan) });
  }

  if (path === '/api/mission/done') {
    const mission = findMission(body.missionId);
    if (!mission) return sendJSON(res, 404, { error: 'Mission not found' });
    mission.done = Boolean(body.done);
    return sendJSON(res, 200, { mission });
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
    const cards = crew.checker.cardsFromQuiz(questions, checked);
    for (const card of cards) store.upsertCard(card);
    return sendJSON(res, 200, {
      score: checked.score,
      total: checked.total,
      percentage: checked.percentage,
      results: checked.results,
      cardsCreated: cards.length,
    });
  }

  if (path === '/api/review') {
    const card = store.getCard(body.cardId);
    if (!card) return sendJSON(res, 404, { error: 'Card not found' });
    const updated = crew.checker.review(card, body.quality);
    store.upsertCard(updated);
    return sendJSON(res, 200, { card: updated });
  }

  return sendJSON(res, 404, { error: `No route for POST ${path}` });
}

function findMission(missionId) {
  if (!store.plan) return null;
  for (const day of store.plan.days) {
    const mission = day.missions.find((m) => m.id === missionId);
    if (mission) return mission;
  }
  return null;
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
});
