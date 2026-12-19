// In-memory store for one study session: the current plan, the SM-2 card
// deck, and live quiz sessions (questions stay server-side so answer keys
// are never sent to the browser).
//
// State lives in memory on purpose: StudyCrew is a single-student demo with
// no accounts. Restarting the server starts a fresh session.

export function createStore() {
  let quizSeq = 0;
  return {
    plan: null,
    cards: new Map(),
    quizSessions: new Map(),

    setPlan(plan) {
      this.plan = plan;
      return plan;
    },

    upsertCard(card) {
      this.cards.set(card.id, card);
      return card;
    },

    getCard(id) {
      return this.cards.get(id) ?? null;
    },

    allCards() {
      return [...this.cards.values()];
    },

    startQuiz(questions) {
      const id = `quiz-${++quizSeq}`;
      this.quizSessions.set(id, questions);
      return id;
    },

    getQuiz(id) {
      return this.quizSessions.get(id) ?? null;
    },
  };
}

/** Strip answer keys before questions are sent to the browser. */
export function publicQuestion(question) {
  const { correctIndex, acceptedAnswers, explanation, ...rest } = question;
  return rest;
}
