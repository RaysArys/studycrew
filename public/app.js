// StudyCrew front end: talks to the JSON API in server.js.
// No framework, no build step — plain DOM + fetch.

const SAMPLE_TOPICS = ['Photosynthesis | 2', 'Cell Respiration | 1', 'Genetics Basics | 1'].join('\n');

const SAMPLE_NOTES = {
  Photosynthesis:
    'Photosynthesis is how plants make food using sunlight. ' +
    'The green pigment **chlorophyll** absorbs light energy in the leaves. ' +
    'Plants take in **carbon dioxide** from the air and water from the soil. ' +
    'The plant produces **glucose**, which stores energy for growth. ' +
    '**Oxygen** is released into the air as a byproduct.',
  'Cell Respiration':
    'Cell respiration breaks down glucose to release energy. ' +
    'It happens mainly in the **mitochondria** of the cell. ' +
    'The first stage, **glycolysis**, splits glucose in the cytoplasm. ' +
    'Oxygen is used in the final stage to make **ATP**, the energy currency of the cell. ' +
    'Carbon dioxide and water are produced as waste products.',
  'Genetics Basics':
    'Genes are sections of **DNA** that carry instructions for traits. ' +
    'Each gene can have different versions called **alleles**. ' +
    'A **dominant** allele shows its trait even when only one copy is present. ' +
    'A **recessive** allele shows only when both copies are recessive. ' +
    '**Punnett squares** help predict the traits of offspring.',
};

const state = {
  plan: null,
  notesByTopic: { ...SAMPLE_NOTES },
  quizSessionId: null,
  quizQuestions: [],
};

const $ = (id) => document.getElementById(id);

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function api(path, body) {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`);
  return data;
}

function showError(id, message) {
  const el = $(id);
  el.textContent = message ?? '';
  el.hidden = !message;
}

// Dates in StudyCrew are local calendar days. toISOString() would give
// the UTC day, which is yesterday/tomorrow for half the world — always
// build "YYYY-MM-DD" from local parts instead.
function localISODate(date = new Date()) {
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${mm}-${dd}`;
}

function formatDayLabel(isoDate) {
  const [year, month, day] = isoDate.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
  });
}

/** Disable a button and swap its label while an async action runs. */
async function withBusy(button, busyLabel, action) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = busyLabel;
  try {
    return await action();
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

// ---------------------------------------------------------------------------
// Progress strip
// ---------------------------------------------------------------------------

function renderProgress(progress) {
  if (!progress) return;
  $('stat-missions').textContent =
    progress.missionsTotal > 0
      ? `${progress.missionsDone}/${progress.missionsTotal}`
      : '0';
  $('stat-today').textContent =
    progress.missionsTodayTotal > 0
      ? `${progress.missionsTodayDone}/${progress.missionsTodayTotal}`
      : '–';
  $('stat-due').textContent = String(progress.cardsDueToday);
  $('stat-streak').textContent = String(progress.streakDays);
  $('stat-exam').textContent =
    progress.daysUntilExam === null ? '–' : String(progress.daysUntilExam);
}

async function refreshProgress() {
  const { progress } = await api('/api/progress');
  renderProgress(progress);
}

// ---------------------------------------------------------------------------
// Planner
// ---------------------------------------------------------------------------

function parseTopics(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name, weight] = line.split('|').map((part) => part.trim());
      const parsedWeight = Number(weight);
      return { name, weight: Number.isFinite(parsedWeight) && parsedWeight > 0 ? parsedWeight : 1 };
    });
}

async function buildPlan() {
  showError('plan-error', null);
  const topics = parseTopics($('topics').value);
  if (topics.length === 0) {
    showError('plan-error', 'Add at least one syllabus topic, one per line.');
    return;
  }
  if (!$('exam-date').value) {
    showError('plan-error', 'Pick your exam date.');
    return;
  }
  await withBusy($('build-plan'), 'Building…', async () => {
    try {
      const { plan, summary, progress } = await api('/api/plan', {
        topics,
        examDate: $('exam-date').value,
        dailyMinutes: Number($('daily-minutes').value),
      });
      state.plan = plan;
      renderPlan(summary);
      renderProgress(progress);
      syncTopicSelect();
    } catch (error) {
      showError('plan-error', error.message);
    }
  });
}

async function loadDemo() {
  showError('plan-error', null);
  await withBusy($('load-demo'), 'Loading demo…', async () => {
    try {
      const { plan, summary, progress } = await api('/api/demo/seed', {});
      state.plan = plan;
      renderPlan(summary);
      renderProgress(progress);
      syncTopicSelect();
      await refreshDue();
      $('plan-section').scrollIntoView({ behavior: 'smooth' });
    } catch (error) {
      showError('plan-error', error.message);
    }
  });
}

async function resetProgress() {
  if (!window.confirm('Clear your plan, review cards, and streak? This cannot be undone.')) return;
  showError('plan-error', null);
  try {
    const { progress } = await api('/api/reset', {});
    state.plan = null;
    $('plan-output').innerHTML = '';
    $('plan-summary').hidden = true;
    $('plan-empty').hidden = false;
    renderProgress(progress);
    syncTopicSelect();
    await refreshDue();
  } catch (error) {
    showError('plan-error', error.message);
  }
}

function renderPlan(summary) {
  const plan = state.plan;
  if (!plan) return;
  const doneCount = plan.days.flatMap((d) => d.missions).filter((m) => m.done).length;
  const summaryEl = $('plan-summary');
  summaryEl.hidden = false;
  summaryEl.textContent =
    `${summary.days} study days · ${summary.missions} missions · ${summary.minutes} minutes total · ${doneCount} done`;

  $('plan-empty').hidden = true;
  const today = localISODate();
  $('plan-output').innerHTML = plan.days
    .map((day) => {
      const label = formatDayLabel(day.date);
      const missions = day.missions
        .map(
          (m) => `
          <div class="mission ${m.done ? 'done' : ''}" data-mission="${m.id}">
            <input type="checkbox" data-done="${m.id}" ${m.done ? 'checked' : ''} aria-label="Mark done" />
            <span class="type-chip ${m.type}">${m.type}</span>
            <span class="mission-title">${escapeHtml(m.title)}</span>
            <span class="mission-minutes">${m.minutes} min</span>
            <button class="ghost" data-study="${escapeHtml(m.topic)}">Study</button>
          </div>`,
        )
        .join('');
      return `
        <div class="day">
          <div class="day-head">
            <h3>${label}</h3>
            ${day.date === today ? '<span class="today-tag">Today</span>' : ''}
          </div>
          ${missions}
        </div>`;
    })
    .join('');
}

async function toggleMission(missionId, done) {
  try {
    const { mission, progress } = await api('/api/mission/done', { missionId, done });
    for (const day of state.plan.days) {
      const found = day.missions.find((m) => m.id === missionId);
      if (found) found.done = mission.done;
    }
    renderPlan(computeSummary());
    renderProgress(progress);
  } catch (error) {
    showError('plan-error', error.message);
    renderPlan(computeSummary()); // restore checkbox to the server's truth
  }
}

function computeSummary() {
  const plan = state.plan;
  let missions = 0;
  let minutes = 0;
  for (const day of plan.days) {
    missions += day.missions.length;
    minutes += day.missions.reduce((sum, m) => sum + m.minutes, 0);
  }
  return { days: plan.days.length, missions, minutes };
}

// ---------------------------------------------------------------------------
// Tutor + Quizzer
// ---------------------------------------------------------------------------

function syncTopicSelect() {
  const select = $('topic-select');
  const topics = state.plan
    ? state.plan.topics.map((t) => t.name)
    : parseTopics($('topics').value).map((t) => t.name);
  const current = select.value;
  select.innerHTML = topics
    .map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`)
    .join('');
  if (topics.includes(current)) select.value = current;
  loadNotesForTopic();
}

function loadNotesForTopic() {
  const topic = $('topic-select').value;
  $('notes').value = state.notesByTopic[topic] ?? '';
}

function saveNotes() {
  const topic = $('topic-select').value;
  if (topic) state.notesByTopic[topic] = $('notes').value;
}

function studyTopic(topic) {
  saveNotes();
  const select = $('topic-select');
  if (![...select.options].some((o) => o.value === topic)) {
    select.innerHTML += `<option value="${escapeHtml(topic)}">${escapeHtml(topic)}</option>`;
  }
  select.value = topic;
  loadNotesForTopic();
  $('learn-section').scrollIntoView({ behavior: 'smooth' });
}

function requireTopicSelected() {
  if (!$('topic-select').value) {
    showError('learn-error', 'Build a plan first, or add a topic above, then pick it here.');
    return false;
  }
  return true;
}

async function teach() {
  showError('learn-error', null);
  if (!requireTopicSelected()) return;
  saveNotes();
  await withBusy($('teach'), 'Teaching…', async () => {
    try {
      const { explanation } = await api('/api/tutor', {
        topic: $('topic-select').value,
        notes: $('notes').value,
      });
      $('explanation-title').textContent = `Tutor explains: ${explanation.topic}`;
      $('explanation-summary').textContent = explanation.summary;
      $('explanation-points').innerHTML = explanation.keyPoints
        .map((point) => `<li>${escapeHtml(point)}</li>`)
        .join('');
      const exampleEl = $('explanation-example');
      exampleEl.hidden = !explanation.example;
      exampleEl.innerHTML = explanation.example
        ? `<strong>Example:</strong> ${escapeHtml(explanation.example)}`
        : '';
      const selfCheckEl = $('explanation-selfcheck');
      selfCheckEl.hidden = !explanation.selfCheck;
      selfCheckEl.innerHTML = explanation.selfCheck
        ? `<strong>Check yourself:</strong> ${escapeHtml(explanation.selfCheck)}`
        : '';
      $('explanation').hidden = false;
      $('explanation').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (error) {
      showError('learn-error', error.message);
    }
  });
}

async function startQuiz() {
  showError('learn-error', null);
  if (!requireTopicSelected()) return;
  saveNotes();
  await withBusy($('quiz'), 'Writing quiz…', async () => {
    try {
      const { sessionId, questions } = await api('/api/quiz', {
        topic: $('topic-select').value,
        notes: $('notes').value,
        count: Number($('quiz-count').value),
      });
    state.quizSessionId = sessionId;
    state.quizQuestions = questions;
    $('quiz-results').hidden = true;
    $('quiz-questions').innerHTML = questions
      .map((q, i) => {
        if (q.type === 'choice') {
          const choices = q.choices
            .map(
              (choice, ci) => `
              <label class="choice">
                <input type="radio" name="q${i}" value="${ci}" /> ${escapeHtml(choice)}
              </label>`,
            )
            .join('');
          return `<fieldset class="question"><legend>${escapeHtml(q.prompt)}</legend>${choices}</fieldset>`;
        }
        return `
          <div class="question">
            <p class="prompt">${escapeHtml(q.prompt)}</p>
            <input type="text" name="q${i}" placeholder="Your answer" autocomplete="off" />
          </div>`;
      })
      .join('');
      $('quiz-form').hidden = false;
      $('quiz-form').scrollIntoView({ behavior: 'smooth' });
    } catch (error) {
      showError('learn-error', error.message);
    }
  });
}

async function submitQuiz(event) {
  event.preventDefault();
  const answers = state.quizQuestions.map((q, i) => {
    if (q.type === 'choice') {
      const picked = document.querySelector(`input[name="q${i}"]:checked`);
      return picked ? Number(picked.value) : null;
    }
    return document.querySelector(`input[name="q${i}"]`)?.value ?? '';
  });
  try {
    const result = await api('/api/grade', { sessionId: state.quizSessionId, answers });
    const resultsHtml = result.results
      .map((r, i) => {
        const q = state.quizQuestions[i];
        return `
          <div class="result ${r.correct ? 'correct' : 'wrong'}">
            <p class="verdict">${r.correct ? '✓ Correct' : '✗ Not quite'} — ${escapeHtml(q.prompt.split('\n').at(-1))}</p>
            <p>${escapeHtml(r.feedback)}</p>
          </div>`;
      })
      .join('');
    $('quiz-results').innerHTML = `
      <p class="score-banner">Score: ${result.score}/${result.total} (${result.percentage}%)</p>
      <p>Checker created ${result.cardsCreated} review card(s) — find them in the review queue below.</p>
      ${resultsHtml}`;
    $('quiz-results').hidden = false;
    $('quiz-form').hidden = true;
    renderProgress(result.progress);
    await refreshDue();
    $('quiz-results').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (error) {
    showError('learn-error', error.message);
  }
}

// ---------------------------------------------------------------------------
// Checker review queue
// ---------------------------------------------------------------------------

const GRADES = [
  { label: 'Again', quality: 1, className: 'grade-again' },
  { label: 'Hard', quality: 3, className: 'grade-hard' },
  { label: 'Good', quality: 4, className: 'grade-good' },
  { label: 'Easy', quality: 5, className: 'grade-easy' },
];

async function refreshDue() {
  const { cards } = await api('/api/due');
  $('due-summary').textContent =
    cards.length === 0
      ? 'Nothing due right now. Take a quiz to create review cards.'
      : `${cards.length} card(s) due for review.`;
  $('due-list').innerHTML = cards
    .map(
      (card) => `
      <div class="review-card" data-card="${card.id}">
        <p class="front">${escapeHtml(card.front)}</p>
        <p class="meta">${card.topic ? `Topic: ${escapeHtml(card.topic)} · ` : ''}Due ${card.dueDate} · Interval ${card.intervalDays}d · Ease ${card.easeFactor}</p>
        <button class="ghost" data-flip="${card.id}">Show answer</button>
        <div class="answer" hidden>
          <p class="back">${escapeHtml(card.back || '(no answer stored)')}</p>
          <div class="grade-row">
            ${GRADES.map(
              (g) => `<button class="${g.className}" data-grade="${card.id}:${g.quality}">${g.label}</button>`,
            ).join('')}
          </div>
        </div>
      </div>`,
    )
    .join('');
}

async function gradeCard(cardId, quality) {
  const { card, progress } = await api('/api/review', { cardId, quality });
  renderProgress(progress);
  const el = document.querySelector(`[data-card="${cardId}"]`);
  if (el) {
    el.innerHTML = `<p>✓ Scheduled — next review on <strong>${card.dueDate}</strong> (in ${card.intervalDays} day${card.intervalDays === 1 ? '' : 's'}).</p>`;
  }
  const remaining = document.querySelectorAll('.review-card .front').length;
  $('due-summary').textContent =
    remaining === 0 ? 'Queue cleared. Nice work!' : `${remaining} card(s) still due.`;
}

// ---------------------------------------------------------------------------
// College money check (GradBuddy)
// ---------------------------------------------------------------------------

const US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI',
  'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN',
  'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH',
  'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA',
  'WV', 'WI', 'WY',
];

const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

function formatMoney(value) {
  return value === null || value === undefined ? '–' : money.format(value);
}

async function loadGradBuddyColleges() {
  const select = $('gb-college');
  select.innerHTML = '<option value="">Loading colleges…</option>';
  try {
    const { colleges } = await api(`/api/gradbuddy/colleges?state=${$('gb-state').value}`);
    select.innerHTML =
      colleges.length === 0
        ? '<option value="">No colleges found for this state</option>'
        : colleges
            .map(
              (c) =>
                `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}${c.city ? ` — ${escapeHtml(c.city)}` : ''}</option>`,
            )
            .join('');
  } catch (error) {
    select.innerHTML = '<option value="">Could not load colleges</option>';
    showError('gb-error', error.message);
  }
}

async function loadGradBuddyMajors() {
  const select = $('gb-major');
  try {
    const { majors } = await api('/api/gradbuddy/majors');
    select.innerHTML = majors
      .map((m) => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`)
      .join('');
  } catch (error) {
    select.innerHTML = '<option value="">Could not load majors</option>';
    showError('gb-error', error.message);
  }
}

async function initGradBuddy() {
  $('gb-state').innerHTML = US_STATES.map(
    (code) => `<option value="${code}"${code === 'TX' ? ' selected' : ''}>${code}</option>`,
  ).join('');
  // The panel is a side feature: if GradBuddy is unreachable, show the
  // error here and leave the study core untouched.
  await Promise.allSettled([loadGradBuddyColleges(), loadGradBuddyMajors()]);
}

async function checkCollegeCosts() {
  showError('gb-error', null);
  const button = $('gb-check');
  button.disabled = true;
  button.textContent = 'Checking…';
  try {
    const { check } = await api('/api/gradbuddy/plan', {
      college: $('gb-college').value,
      major: $('gb-major').value,
      state: $('gb-state').value,
      familyIncome: Number($('gb-income').value),
    });
    renderGradBuddyResult(check);
  } catch (error) {
    showError('gb-error', error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Check my college costs';
  }
}

function renderGradBuddyResult(check) {
  const stats = [
    ['You would borrow', formatMoney(check.borrowed)],
    ['Total repaid', formatMoney(check.totalCost)],
    [check.fits ? 'Suggested monthly payment' : 'Minimum monthly payment', formatMoney(check.monthlyPayment)],
    ['Starting salary (major)', formatMoney(check.firstYearIncome)],
    ['Cost per year', formatMoney(check.yearlyCost)],
    ['Estimated grants & aid', formatMoney(check.grants)],
  ];
  const fixes = check.fixes.length
    ? `<h4>Ways to close the gap</h4><ul>${check.fixes
        .map(
          (fix) =>
            `<li><strong>${escapeHtml(fix.title)}.</strong> ${escapeHtml(fix.body)}${fix.amount ? ` <em>${escapeHtml(fix.amount)}</em>` : ''}</li>`,
        )
        .join('')}</ul>`
    : '';
  $('gb-result').innerHTML = `
    <div class="gb-card ${check.fits ? 'fits' : 'tight'}">
      <h3>${escapeHtml(check.title)}</h3>
      <p class="gb-lead">${escapeHtml(check.lead)}</p>
      <div class="gb-stats">
        ${stats
          .map(
            ([label, value]) =>
              `<div class="gb-stat"><span class="gb-value">${value}</span><span class="gb-label">${label}</span></div>`,
          )
          .join('')}
      </div>
      ${check.details.map((d) => `<p>${escapeHtml(d)}</p>`).join('')}
      ${fixes}
      ${
        check.link
          ? `<p><a class="gb-link" href="${escapeHtml(check.link)}" target="_blank" rel="noopener">Open this plan on GradBuddy →</a></p>`
          : ''
      }
      <p class="gb-note">Estimate from the GradBuddy Plan API for ${escapeHtml(check.collegeName ?? 'your college')} · ${escapeHtml(check.major ?? '')}. Real aid offers vary — treat this as a starting point, not a promise.</p>
    </div>`;
  $('gb-result').hidden = false;
  $('gb-result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

async function init() {
  $('topics').value = SAMPLE_TOPICS;
  const exam = new Date();
  exam.setDate(exam.getDate() + 10);
  $('exam-date').value = localISODate(exam);
  $('exam-date').min = localISODate(new Date(Date.now() + 24 * 60 * 60 * 1000));

  const { plan, llm, progress } = await api('/api/state');
  renderProgress(progress);
  $('llm-mode').textContent = `AI mode: ${llm?.label ?? 'offline demo mode.'}`;
  if (plan) {
    state.plan = plan;
    renderPlan(computeSummary());
  } else {
    $('plan-empty').hidden = false;
  }
  syncTopicSelect();
  await refreshDue();
  initGradBuddy(); // side panel: loads in the background, never blocks studying
}

$('build-plan').addEventListener('click', buildPlan);
$('load-demo').addEventListener('click', loadDemo);
$('reset-progress').addEventListener('click', resetProgress);
$('teach').addEventListener('click', teach);
$('quiz').addEventListener('click', startQuiz);
$('quiz-form').addEventListener('submit', submitQuiz);
$('refresh-due').addEventListener('click', refreshDue);
$('topic-select').addEventListener('change', () => {
  loadNotesForTopic();
});
$('notes').addEventListener('input', saveNotes);
$('gb-check').addEventListener('click', checkCollegeCosts);
$('gb-state').addEventListener('change', loadGradBuddyColleges);

document.addEventListener('click', (event) => {
  const study = event.target.closest('[data-study]');
  if (study) studyTopic(study.dataset.study);
  const flip = event.target.closest('[data-flip]');
  if (flip) {
    const card = flip.closest('.review-card');
    card.querySelector('.answer').hidden = false;
    flip.hidden = true;
  }
  const grade = event.target.closest('[data-grade]');
  if (grade) {
    const [cardId, quality] = grade.dataset.grade.split(':');
    gradeCard(cardId, Number(quality));
  }
});

document.addEventListener('change', (event) => {
  const doneBox = event.target.closest('[data-done]');
  if (doneBox) toggleMission(doneBox.dataset.done, doneBox.checked);
});

init().catch((error) => showError('plan-error', error.message));
