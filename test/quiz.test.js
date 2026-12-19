import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeAnswer,
  gradeQuestion,
  gradeQuiz,
  qualityFromResult,
  qualityFromScore,
} from '../src/quiz.js';

test('normalizeAnswer ignores case, punctuation, accents, and extra spaces', () => {
  assert.equal(normalizeAnswer('  Photosynthesis. '), 'photosynthesis');
  assert.equal(normalizeAnswer('Résumé'), 'resume');
  assert.equal(normalizeAnswer('cell   respiration'), 'cell respiration');
  assert.equal(normalizeAnswer(null), '');
});

test('choice questions grade by index and report the expected answer', () => {
  const q = {
    id: 'q1',
    type: 'choice',
    prompt: '2 + 2 = ?',
    choices: ['3', '4', '5'],
    correctIndex: 1,
    explanation: 'Basic addition.',
  };
  const right = gradeQuestion(q, 1);
  assert.equal(right.correct, true);
  assert.equal(right.expected, '4');

  const wrong = gradeQuestion(q, 0);
  assert.equal(wrong.correct, false);
  assert.equal(wrong.explanation, 'Basic addition.');
});

test('text questions accept any listed answer, normalized', () => {
  const q = {
    id: 'q2',
    type: 'text',
    prompt: 'Gas released by photosynthesis?',
    acceptedAnswers: ['oxygen', 'O2'],
  };
  assert.equal(gradeQuestion(q, ' Oxygen ').correct, true);
  assert.equal(gradeQuestion(q, 'o2').correct, true);
  assert.equal(gradeQuestion(q, 'carbon dioxide').correct, false);
  assert.equal(gradeQuestion(q, '').correct, false);
});

test('open-ended questions need a substantive attempt', () => {
  const q = { id: 'q3', type: 'text', prompt: 'Explain gravity.', openEnded: true };
  assert.equal(gradeQuestion(q, 'it pulls things down toward Earth').correct, true);
  assert.equal(gradeQuestion(q, 'pulls').correct, false);
});

test('gradeQuiz scores arrays and id-keyed answer objects', () => {
  const questions = [
    { id: 'a', type: 'choice', choices: ['x', 'y'], correctIndex: 0 },
    { id: 'b', type: 'text', acceptedAnswers: ['yes'] },
    { id: 'c', type: 'choice', choices: ['x', 'y'], correctIndex: 1 },
  ];
  const byArray = gradeQuiz(questions, [0, 'yes', 0]);
  assert.equal(byArray.score, 2);
  assert.equal(byArray.total, 3);
  assert.equal(byArray.percentage, 67);

  const byId = gradeQuiz(questions, { a: 0, b: 'no', c: 1 });
  assert.equal(byId.score, 2);

  assert.equal(gradeQuiz([], []).percentage, 0);
});

test('quality mappings feed SM-2 sensibly', () => {
  assert.equal(qualityFromResult(false), 1);
  assert.equal(qualityFromResult(true), 4);
  assert.equal(qualityFromResult(true, { confident: true }), 5);

  assert.equal(qualityFromScore(95), 5);
  assert.equal(qualityFromScore(80), 4);
  assert.equal(qualityFromScore(65), 3);
  assert.equal(qualityFromScore(50), 2);
  assert.equal(qualityFromScore(10), 1);
});
