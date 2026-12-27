# StudyCrew

**A crew of AI study agents that turns your syllabus and exam date into daily missions, quizzes, and spaced-repetition reviews.**

Built for **Cosmo Hacks 2026** (Middle & High School division) — theme: *Tech for Student & Community Life*.

## What is StudyCrew?

Most students know *what* they need to study. The hard part is knowing **what to do today**, checking whether it actually stuck, and reviewing at the right moment before the exam. StudyCrew splits that job between four cooperating agents:

| Agent | Job |
|---|---|
| **Planner** | Turns your topics (with difficulty weights) and exam date into a day-by-day mission plan: learn sessions, practice sessions, and a review block right before the exam. |
| **Tutor** | Explains each topic from *your own class notes*, so explanations match what your teacher actually taught. |
| **Quizzer** | Writes short quizzes from your notes (fill-in-the-blank + multiple choice) and grades them. |
| **Checker** | Gives feedback on every answer, converts quiz results into flashcards, and schedules reviews with the **SM-2 spaced-repetition algorithm** so you review each fact right before you'd forget it. |

## Who is it for?

Middle and high school students preparing for exams — especially anyone who has a syllabus and a deadline but no study plan. It also works for self-learners and study groups who want to share one plan.

## Run it (one command)

Requires Node.js 18+. No dependencies to install, no API key needed:

```bash
npm start
```

Then open <http://localhost:3000>. Sample topics and notes are prefilled, so you can build a plan, take a quiz, and review cards immediately — or click **Load demo data** to see a full plan with finished missions and review cards due right away (**Reset progress** clears everything). Your plan, flashcards, and study streak are saved to `data/studycrew.json` on this device, so restarting the server picks up right where you left off (set `STUDYCREW_DATA` to save somewhere else).

Run the test suite (70 tests, fully offline — unit tests plus an end-to-end HTTP test that boots the real server):

```bash
npm test
# date logic is timezone-safe; verify in any zone, e.g.:
TZ=Asia/Jakarta npm test
TZ=Pacific/Kiritimati npm test
```

### Optional: use a real LLM

Out of the box, StudyCrew runs in **demo mode**: the Tutor and Quizzer generate explanations and questions locally from your notes, so everything works offline. To use a real model instead, set environment variables for any OpenAI-compatible API (OpenAI, OpenRouter, Groq, local Ollama, …):

```bash
LLM_API_KEY=your-key LLM_MODEL=gpt-4o-mini npm start
# optional: LLM_BASE_URL=https://openrouter.ai/api/v1
```

If the API call fails (timeout after 20 s, one retry on transient errors, fast fallback on a bad key), StudyCrew automatically falls back to demo mode instead of breaking your study session. Quiz *grading* is always deterministic code (`src/quiz.js`) — the LLM only writes explanations, questions, and feedback wording. Tutor explanations include a concrete example and a self-check question in both modes.

## How it works

- **`src/scheduler.js`** — the Planner. Splits the days before your exam into learn days and a final review block, shares focus sessions between topics in proportion to their weights, and interleaves topics across days. Fully deterministic.
- **`src/sm2.js`** — the Checker's memory. Implements the SM-2 algorithm: intervals grow 1 → 6 → interval × ease factor, weak recall resets the card, and the ease factor never drops below 1.3. All dates are **local calendar days**: "today" is the day on the student's own clock in every timezone (no UTC day-shift for students east of UTC studying after midnight), and impossible dates like Feb 30 are rejected.
- **`src/quiz.js`** — grading. Multiple choice, short answer (case/punctuation/accent-insensitive), and open-ended recall, plus the mapping from results to SM-2 quality grades.
- **`src/llm.js`** — provider-agnostic LLM layer with the offline demo mode described above.
- **`src/agents.js`** — wires the four agents together.
- **`src/store.js`** — local JSON persistence: plan, SM-2 deck, and study-day history survive restarts (atomic writes, no database, no accounts). Quiz sessions stay in memory so answer keys are never written to disk.
- **`src/progress.js`** — the progress strip: missions done (overall and today), cards due today, study streak, and days left until the exam.
- **`src/ics.js`** — calendar export: **Export plan to calendar (.ics)** downloads every mission (plus exam day) as all-day events for Google/Apple Calendar.
- **`src/gradbuddy.js`** — the optional *College money check* panel (see below).
- **`server.js` + `public/`** — a zero-dependency Node server and a plain HTML/CSS/JS interface. Input is validated with plain-language 400 errors (empty topics, past exam dates, out-of-range numbers never crash the app). Quiz answer keys stay on the server; the browser never sees them.

## College money check (GradBuddy)

Studying is step one; affording college is step two. The money-check panel uses the free [GradBuddy Plan API](https://plan.gradbuddy.io) (no API key) to estimate, for a US college + major + family income: how much you'd borrow, what you'd repay in total, the monthly payment, and the major's starting salary — plus concrete fixes when the numbers don't fit a realistic budget, and a link that opens the full plan on GradBuddy. It is a side panel only: if GradBuddy is unreachable, the panel says so and everything else keeps working offline. Your study data never leaves your device; only the college, major, state, and income you enter in the panel are sent to GradBuddy.

## AI use disclosure

Cosmo Hacks 2026 allows AI tools, and participants must be able to explain how they used them. Transparently:

- This project was **built with AI assistance**: an AI coding assistant (Muse) helped write the initial scaffold — the SM-2 implementation, mission scheduler, quiz grader, agent wiring, web UI, and tests — during the official build window, under the participant's direction. The participant chose the concept, the architecture (four agents, SM-2, offline-first demo mode), and the scope, and can explain how each part works.
- **Inside the app**, AI is optional: with no API key, explanations and quizzes are generated by local template/cloze logic from the student's own notes. With a key, an LLM writes explanations and questions, while all grading and scheduling decisions remain deterministic, testable code.
- No code was copied from previous hackathon projects; everything in this repository was written fresh inside the Cosmo Hacks build window.

## Try the full flow in 2 minutes

1. Click **Load demo data** — a 10-day biology plan appears, with two of today's missions done and three review cards due.
2. Tick another mission done and watch the progress strip and streak update.
3. In section 2, click **Teach me**, then **Quiz me**, answer, and submit — the Checker grades you and turns the questions into review cards.
4. In section 3, flip a card and grade yourself (Again / Hard / Good / Easy) — SM-2 schedules its next review.
5. In section 4, run a **College money check** for any US college and major.
6. Restart the server (`Ctrl+C`, then `npm start`) — your plan, cards, and streak are still there.

## Roadmap

- Import syllabus from PDF/photo of a textbook table of contents
- Study-group mode: shared plan, shared review queue, friendly leaderboard
- Save notes per topic between sessions, and a printable one-page plan

## License

MIT
