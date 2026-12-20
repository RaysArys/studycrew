// GradBuddy Plan API client for the "College money check" panel.
//
// StudyCrew's core (plan, quizzes, reviews) is fully local and offline.
// This module is the one optional online extra: it asks GradBuddy's free
// Plan API (https://plan.gradbuddy.io, no API key) what a US college
// would cost a student with a given family income, and what borrowing
// that implies. Verified live on 2026-12-20:
//
//   GET  /v1/colleges?state=TX   colleges in one state (name, IPEDS id)
//   GET  /v1/majors              majors (name, CIP code)
//   POST /v1/plan                { person: { college, major, state,
//                                  family_income } } -> plan + explanation
//
// `college` must be an exact name or IPEDS id, `major` an exact name or
// CIP code, `state` a 2-letter code. Bad input returns 400 with
// { error, field, closest }. A custom User-Agent is sent because the
// CDN in front of the API can reject default library agents.
//
// Every failure is turned into a GradBuddyError with a friendly message
// so the panel can degrade gracefully; the rest of StudyCrew never
// depends on this service.

export const GRADBUDDY_BASE_URL = 'https://plan.gradbuddy.io';
const USER_AGENT = 'StudyCrew/0.1';
const DEFAULT_TIMEOUT_MS = 15000;

export class GradBuddyError extends Error {
  constructor(message, { status = null, field = null, closest = [] } = {}) {
    super(message);
    this.name = 'GradBuddyError';
    this.status = status;
    this.field = field;
    this.closest = closest;
  }
}

export function createGradBuddy({
  fetchImpl = globalThis.fetch,
  baseUrl = GRADBUDDY_BASE_URL,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxAttempts = 3,
  retryDelayMs = 300,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('createGradBuddy: a fetch implementation is required');
  }
  const collegesCache = new Map(); // state -> colleges
  let majorsCache = null;

  /**
   * One logical request with retries for transient trouble (network
   * hiccups, 502/503/504 from the CDN). A 400 is the student's input,
   * not transient, so it is never retried.
   */
  async function request(path, options = {}) {
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let response;
      try {
        response = await fetchImpl(`${baseUrl}${path}`, {
          ...options,
          headers: { 'User-Agent': USER_AGENT, ...(options.headers ?? {}) },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        lastError = new GradBuddyError(
          'GradBuddy could not be reached. Check your connection and try again — the rest of StudyCrew works offline.',
          { status: null },
        );
        if (attempt < maxAttempts) await sleep(retryDelayMs * attempt);
        continue;
      }
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (response.ok) return data;
      if (response.status === 400 && data?.error) {
        throw new GradBuddyError(data.error, {
          status: 400,
          field: data.field ?? null,
          closest: Array.isArray(data.closest) ? data.closest : [],
        });
      }
      lastError = new GradBuddyError(
        `GradBuddy returned an error (${response.status}). Please try again in a moment.`,
        { status: response.status },
      );
      const transient = [502, 503, 504].includes(response.status);
      if (!transient || attempt === maxAttempts) break;
      await sleep(retryDelayMs * attempt);
    }
    throw lastError;
  }

  return {
    /** Colleges in one US state, trimmed to what the dropdown needs. */
    async listColleges(state) {
      const code = normalizeState(state);
      if (collegesCache.has(code)) return collegesCache.get(code);
      const data = await request(`/v1/colleges?state=${code}`);
      const colleges = (Array.isArray(data) ? data : [])
        .map((c) => ({
          id: String(c.unit_id ?? c.id ?? ''),
          name: c.name,
          city: c.city ?? '',
          state: c.state ?? code,
        }))
        .filter((c) => c.name)
        .sort((a, b) => a.name.localeCompare(b.name));
      collegesCache.set(code, colleges);
      return colleges;
    },

    /** All majors GradBuddy can price, trimmed to { cip, name }. */
    async listMajors() {
      if (majorsCache) return majorsCache;
      const data = await request('/v1/majors');
      majorsCache = (Array.isArray(data) ? data : [])
        .map((m) => ({ cip: String(m.cip_code ?? ''), name: m.name }))
        .filter((m) => m.name)
        .sort((a, b) => a.name.localeCompare(b.name));
      return majorsCache;
    },

    /**
     * Run one college-money check and normalize the response to the
     * fields the panel displays.
     */
    async plan({ college, major, state, familyIncome } = {}) {
      const person = validatePlanInput({ college, major, state, familyIncome });
      const data = await request('/v1/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ person }),
      });
      return normalizePlanResponse(data);
    },
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeState(state) {
  const code = String(state ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) {
    throw new GradBuddyError('Please pick a US state (2-letter code).', {
      status: 400,
      field: 'state',
    });
  }
  return code;
}

export function validatePlanInput({ college, major, state, familyIncome } = {}) {
  const collegeName = String(college ?? '').trim();
  if (!collegeName) {
    throw new GradBuddyError('Please pick a college.', { status: 400, field: 'college' });
  }
  const majorName = String(major ?? '').trim();
  if (!majorName) {
    throw new GradBuddyError('Please pick a major.', { status: 400, field: 'major' });
  }
  const income = Number(familyIncome);
  if (!Number.isFinite(income) || income < 0) {
    throw new GradBuddyError('Family income must be a number of 0 or more.', {
      status: 400,
      field: 'family_income',
    });
  }
  return {
    college: collegeName,
    major: majorName,
    state: normalizeState(state),
    family_income: Math.round(income),
  };
}

/**
 * Flatten a raw /v1/plan response into the panel's display shape.
 * Handles both outcomes: "plan" (a repayment plan fits the budget) and
 * "no-plan" (borrowing would exceed the budget — the explanation's
 * fixes matter most there).
 */
export function normalizePlanResponse(data) {
  if (!data || typeof data !== 'object') {
    throw new GradBuddyError('GradBuddy sent an unexpected response. Please try again.');
  }
  const explanation = data.explanation ?? {};
  const result = data.result ?? {};
  const headline = data.headline ?? {};
  const outcome = data.outcome ?? {};
  const fits = result.success === true;

  return {
    kind: explanation.kind ?? (fits ? 'plan' : 'no-plan'),
    fits,
    title: explanation.title ?? 'College money check',
    lead: explanation.lead ?? '',
    details: Array.isArray(explanation.details) ? explanation.details : [],
    reason: explanation.reason ?? null,
    fixes: (Array.isArray(explanation.fixes) ? explanation.fixes : []).map((fix) => ({
      title: fix.title ?? '',
      body: fix.body ?? '',
      amount: fix.amount ?? null,
    })),
    collegeName: data.context?.college_name ?? null,
    major: data.person?.major ?? null,
    borrowed: fits
      ? (result.total_borrowed ?? null)
      : (outcome.borrowed_if_funded?.borrowed ?? null),
    totalCost: fits ? (result.total_cost ?? null) : null,
    monthlyPayment: fits
      ? (headline.monthly_payment ?? null)
      : (result.minimum_monthly_payment ?? outcome.minimum_feasible_budget ?? null),
    firstYearIncome: result.first_year_income ?? null,
    yearlyCost: data.defaults?.costs?.total ?? null,
    grants: data.defaults?.aid?.grants ?? null,
    link: typeof data.link?.url === 'string' ? data.link.url : null,
    linkNote: data.link?.note ?? null,
  };
}
