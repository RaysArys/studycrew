// Provider-agnostic LLM layer for the StudyCrew agents.
//
// Two modes, chosen from environment variables:
//  - "remote": when LLM_API_KEY is set, calls any OpenAI-compatible
//    /chat/completions endpoint (LLM_BASE_URL, LLM_MODEL). Works with
//    OpenAI, OpenRouter, Groq, a local Ollama server, etc.
//  - "mock": no key needed. Explanations and quizzes are generated locally
//    from the student's own notes (key-term cloze + multiple choice), so
//    judges can run the whole app offline with zero setup.
//
// If a remote call fails, the layer falls back to mock output instead of
// crashing the study session; the returned `source` field says which ran.

const STOPWORDS = new Set([
  'about', 'after', 'before', 'because', 'between', 'during', 'their',
  'there', 'these', 'those', 'through', 'under', 'which', 'while', 'would',
  'should', 'could', 'where', 'when', 'with', 'from', 'into', 'over',
]);

export function createLLM(env = process.env) {
  const apiKey = env.LLM_API_KEY?.trim();
  const baseUrl = (env.LLM_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = env.LLM_MODEL?.trim() || 'gpt-4o-mini';
  const mode = apiKey ? 'remote' : 'mock';

  async function chatJSON(system, user) {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.4,
      }),
    });
    if (!response.ok) {
      throw new Error(`LLM request failed: HTTP ${response.status}`);
    }
    const data = await response.json();
    const content = data.choices?.[0]?.message?.content ?? '';
    return parseJSONLoose(content);
  }

  return {
    mode,
    model: mode === 'remote' ? model : null,

    /** Explain a topic, ideally grounded in the student's notes. */
    async explain(topic, notes = '') {
      if (mode === 'remote') {
        try {
          const parsed = await chatJSON(
            'You are a friendly, clear tutor for school students. Reply with JSON only.',
            `Explain the topic "${topic}" for a student. ` +
              (notes
                ? `Base the explanation on these class notes:\n${notes}\n`
                : '') +
              'Return JSON: {"summary": "2-3 sentence explanation", "keyPoints": ["...", "..."]} with 3-5 key points.',
          );
          if (parsed?.summary && Array.isArray(parsed.keyPoints)) {
            return { topic, summary: parsed.summary, keyPoints: parsed.keyPoints, source: 'remote' };
          }
        } catch {
          // fall through to mock
        }
        return { ...mockExplain(topic, notes), source: 'mock-fallback' };
      }
      return mockExplain(topic, notes);
    },

    /** Generate quiz questions for a topic from the student's notes. */
    async makeQuiz(topic, notes = '', count = 5) {
      if (mode === 'remote') {
        try {
          const parsed = await chatJSON(
            'You write short, fair quiz questions for school students. Reply with JSON only.',
            `Write ${count} quiz questions about "${topic}". ` +
              (notes ? `Use only facts from these notes:\n${notes}\n` : '') +
              'Mix multiple choice and short answer. Return JSON: {"questions": [' +
              '{"type": "choice", "prompt": "...", "choices": ["...", "...", "...", "..."], "correctIndex": 0, "explanation": "..."}, ' +
              '{"type": "text", "prompt": "...", "acceptedAnswers": ["..."], "explanation": "..."}]}',
          );
          const questions = normalizeRemoteQuestions(parsed?.questions, topic, count);
          if (questions.length > 0) return questions;
        } catch {
          // fall through to mock
        }
      }
      return mockQuiz(topic, notes, count);
    },

    /** Short feedback text for one checked answer (verdict comes from quiz.js). */
    async feedback(question, answer, verdict) {
      if (mode === 'remote') {
        try {
          const parsed = await chatJSON(
            'You are an encouraging tutor giving one or two sentences of feedback. Reply with JSON only.',
            `Question: ${question.prompt}\nStudent answer: ${answer}\n` +
              `Correct: ${verdict.correct}. Expected answer: ${verdict.expected ?? '(open-ended)'}. ` +
              'Return JSON: {"feedback": "..."}',
          );
          if (typeof parsed?.feedback === 'string' && parsed.feedback.trim()) {
            return parsed.feedback.trim();
          }
        } catch {
          // fall through to mock
        }
      }
      return mockFeedback(question, verdict);
    },
  };
}

// ---------------------------------------------------------------------------
// Mock mode: local generation from the student's notes.
// ---------------------------------------------------------------------------

function splitSentences(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function stripBold(text) {
  return text.replace(/\*\*([^*]+)\*\*/g, '$1');
}

/** Pick the most "quizzable" term in a sentence, or null. */
function extractTerm(sentence) {
  const bold = sentence.match(/\*\*([^*]+)\*\*/);
  if (bold) return bold[1].trim();

  const words = sentence.split(/\s+/);
  for (const word of words.slice(1)) {
    const clean = word.replace(/[^A-Za-z-]/g, '');
    if (/^[A-Z][a-z]{2,}$/.test(clean)) return clean;
  }
  let best = null;
  for (const word of words) {
    const clean = word.replace(/[^\p{L}-]/gu, '').toLowerCase();
    if (clean.length >= 6 && !STOPWORDS.has(clean)) {
      if (!best || clean.length > best.length) best = clean;
    }
  }
  return best;
}

function mockExplain(topic, notes) {
  const sentences = splitSentences(notes).map(stripBold);
  if (sentences.length > 0) {
    return {
      topic,
      summary: sentences.slice(0, 2).join(' '),
      keyPoints: sentences.slice(0, 5),
      source: 'mock',
    };
  }
  return {
    topic,
    summary:
      `Demo mode explains from your own notes — paste your class notes for "${topic}" ` +
      'and the Tutor will teach from them. Until then, use this study scaffold:',
    keyPoints: [
      `Define ${topic} in your own words.`,
      `List the main parts, steps, or causes involved in ${topic}.`,
      `Give one real-life example of ${topic}.`,
      `Note what ${topic} is often confused with, and how they differ.`,
    ],
    source: 'mock',
  };
}

function mockQuiz(topic, notes, count) {
  const items = [];
  const usedTerms = new Set();
  for (const sentence of splitSentences(notes)) {
    const term = extractTerm(sentence);
    if (!term) continue;
    const key = term.toLowerCase();
    if (usedTerms.has(key)) continue;
    usedTerms.add(key);
    const prompt = stripBold(sentence).replace(new RegExp(escapeRegExp(term), 'i'), '____');
    if (!prompt.includes('____')) continue;
    items.push({ term, prompt, explanation: stripBold(sentence) });
  }

  if (items.length === 0) {
    return [
      {
        id: 'q1',
        topic,
        type: 'text',
        prompt: `In your own words, explain: ${topic}`,
        openEnded: true,
        explanation: 'Compare your answer with the Tutor explanation, then grade yourself honestly.',
      },
    ];
  }

  const allTerms = items.map((i) => i.term);
  return items.slice(0, count).map((item, index) => {
    const distractors = allTerms.filter((t) => t !== item.term);
    if (index % 2 === 1 && distractors.length >= 3) {
      const choices = rotate([item.term, ...distractors.slice(0, 3)], (index * 7) % 4);
      return {
        id: `q${index + 1}`,
        topic,
        type: 'choice',
        prompt: `Which term completes this statement?\n${item.prompt}`,
        choices,
        correctIndex: choices.indexOf(item.term),
        explanation: item.explanation,
      };
    }
    return {
      id: `q${index + 1}`,
      topic,
      type: 'text',
      prompt: `Fill in the blank:\n${item.prompt}`,
      acceptedAnswers: [item.term],
      explanation: item.explanation,
    };
  });
}

function mockFeedback(question, verdict) {
  if (verdict.openEnded) {
    return verdict.correct
      ? 'Good effort — compare your wording with the Tutor explanation and check the key points you covered.'
      : 'Try to write a fuller explanation in your own words, then compare it with the Tutor explanation.';
  }
  if (verdict.correct) {
    return `Correct. ${verdict.explanation ?? ''}`.trim();
  }
  const expected = verdict.expected ? ` The expected answer is "${verdict.expected}".` : '';
  return `Not quite.${expected} ${verdict.explanation ?? ''}`.trim();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseJSONLoose(content) {
  try {
    return JSON.parse(content);
  } catch {
    const start = content.indexOf('{');
    const end = content.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(content.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normalizeRemoteQuestions(raw, topic, count) {
  if (!Array.isArray(raw)) return [];
  const questions = [];
  for (const q of raw) {
    if (!q || typeof q.prompt !== 'string') continue;
    if (q.type === 'choice' && Array.isArray(q.choices) && q.choices.length >= 2) {
      const correctIndex = Number(q.correctIndex);
      if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= q.choices.length) {
        continue;
      }
      questions.push({
        id: `q${questions.length + 1}`,
        topic,
        type: 'choice',
        prompt: q.prompt,
        choices: q.choices.map(String),
        correctIndex,
        explanation: typeof q.explanation === 'string' ? q.explanation : null,
      });
    } else if (Array.isArray(q.acceptedAnswers) && q.acceptedAnswers.length > 0) {
      questions.push({
        id: `q${questions.length + 1}`,
        topic,
        type: 'text',
        prompt: q.prompt,
        acceptedAnswers: q.acceptedAnswers.map(String),
        explanation: typeof q.explanation === 'string' ? q.explanation : null,
      });
    }
    if (questions.length >= count) break;
  }
  return questions;
}

function rotate(array, by) {
  if (array.length === 0) return array;
  const n = ((by % array.length) + array.length) % array.length;
  return [...array.slice(n), ...array.slice(0, n)];
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
