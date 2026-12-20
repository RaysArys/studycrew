import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createGradBuddy,
  GradBuddyError,
  normalizePlanResponse,
  validatePlanInput,
} from '../src/gradbuddy.js';

// Trimmed shapes captured from the live API on 2026-12-20.
const PLAN_OK = {
  explanation: {
    kind: 'plan',
    title: 'Borrow $24,782. Repay $27,066 after you graduate. Debt-free by 2032.',
    lead: 'We suggest you pay ~$3,060 a month.',
    details: ['Detail one.'],
    fixes: [],
  },
  result: { success: true, total_borrowed: 24781.54, total_cost: 27066.29, first_year_income: 183572 },
  headline: { monthly_payment: 3059.53 },
  context: { college_name: 'Aaniiih Nakoda College' },
  person: { major: 'Advanced/Graduate Dentistry and Oral Sciences' },
  defaults: { costs: { total: 22006 }, aid: { grants: 16109 } },
  link: { url: 'https://uat.gradbuddy.io/undergrad-planner?plan=x', note: 'Opens this plan.' },
};

const PLAN_NO_FIT = {
  explanation: {
    kind: 'no-plan',
    title: 'Paying this back would take more than your budget',
    lead: "You'd borrow $117,825 for college.",
    details: ['Budget detail.'],
    reason: 'Minimum payments exceed the budget.',
    fixes: [{ key: 'earn', title: 'Earn or save while in school', body: 'Work helps.', amount: 'About $6,900 more a year closes the gap.' }],
  },
  result: { success: false, total_borrowed: 0, total_cost: 0, first_year_income: 79094, minimum_monthly_payment: 1780.66 },
  outcome: { borrowed_if_funded: { borrowed: 117825 }, minimum_feasible_budget: 1781 },
  context: { college_name: 'Abilene Christian University' },
  person: { major: 'Accounting and Related Services' },
  defaults: { costs: { total: 70547 }, aid: { grants: 42676 } },
  link: { url: 'https://uat.gradbuddy.io/undergrad-planner?plan=y' },
};

test('normalizePlanResponse maps a fitting plan to display fields', () => {
  const check = normalizePlanResponse(PLAN_OK);
  assert.equal(check.fits, true);
  assert.equal(check.borrowed, 24781.54);
  assert.equal(check.totalCost, 27066.29);
  assert.equal(check.monthlyPayment, 3059.53);
  assert.equal(check.firstYearIncome, 183572);
  assert.equal(check.yearlyCost, 22006);
  assert.equal(check.grants, 16109);
  assert.match(check.link, /gradbuddy\.io/);
});

test('normalizePlanResponse maps a no-plan outcome to borrowed-if-funded + fixes', () => {
  const check = normalizePlanResponse(PLAN_NO_FIT);
  assert.equal(check.fits, false);
  assert.equal(check.borrowed, 117825);
  assert.equal(check.totalCost, null);
  assert.equal(check.monthlyPayment, 1780.66);
  assert.equal(check.fixes.length, 1);
  assert.match(check.fixes[0].amount, /6,900/);
});

test('validatePlanInput rejects bad input with field-tagged errors', () => {
  assert.throws(
    () => validatePlanInput({ college: '', major: 'X', state: 'TX', familyIncome: 1 }),
    (e) => e instanceof GradBuddyError && e.field === 'college',
  );
  assert.throws(
    () => validatePlanInput({ college: 'X', major: 'Y', state: 'Texas', familyIncome: 1 }),
    (e) => e.field === 'state',
  );
  assert.throws(
    () => validatePlanInput({ college: 'X', major: 'Y', state: 'TX', familyIncome: -5 }),
    (e) => e.field === 'family_income',
  );
  assert.deepEqual(
    validatePlanInput({ college: ' X ', major: 'Y', state: 'tx', familyIncome: 75000.6 }),
    { college: 'X', major: 'Y', state: 'TX', family_income: 75001 },
  );
});

function fakeFetch(routes) {
  return async (url, options = {}) => {
    const key = `${options.method ?? 'GET'} ${new URL(url).pathname}${new URL(url).search}`;
    const route = routes[key];
    assert.ok(route, `unexpected request: ${key}`);
    assert.equal(options.headers['User-Agent'], 'StudyCrew/0.1');
    return {
      ok: route.status >= 200 && route.status < 300,
      status: route.status,
      json: async () => route.body,
    };
  };
}

test('client posts the documented body shape and normalizes the reply', async () => {
  let sentBody = null;
  const fetchImpl = async (url, options) => {
    sentBody = JSON.parse(options.body);
    return { ok: true, status: 200, json: async () => PLAN_OK };
  };
  const client = createGradBuddy({ fetchImpl });
  const check = await client.plan({
    college: 'Aaniiih Nakoda College',
    major: 'Advanced/Graduate Dentistry and Oral Sciences',
    state: 'MT',
    familyIncome: 30000,
  });
  assert.deepEqual(sentBody, {
    person: {
      college: 'Aaniiih Nakoda College',
      major: 'Advanced/Graduate Dentistry and Oral Sciences',
      state: 'MT',
      family_income: 30000,
    },
  });
  assert.equal(check.fits, true);
});

test('client surfaces upstream 400s with field and closest matches', async () => {
  const client = createGradBuddy({
    fetchImpl: fakeFetch({
      'POST /v1/plan': {
        status: 400,
        body: { error: 'person.college "Nope" is not a known college.', field: 'college', closest: ['Nope College'] },
      },
    }),
  });
  await assert.rejects(
    () => client.plan({ college: 'Nope', major: 'Y', state: 'TX', familyIncome: 1 }),
    (e) => e instanceof GradBuddyError && e.status === 400 && e.field === 'college' && e.closest.length === 1,
  );
});

test('client turns upstream 503 and network failures into friendly errors', async () => {
  const client503 = createGradBuddy({
    fetchImpl: fakeFetch({ 'GET /v1/majors': { status: 503, body: {} } }),
  });
  await assert.rejects(() => client503.listMajors(), (e) => e.status === 503 && /try again/i.test(e.message));

  const clientDown = createGradBuddy({
    fetchImpl: async () => {
      throw new Error('socket hang up');
    },
  });
  await assert.rejects(() => clientDown.listMajors(), (e) => /could not be reached/i.test(e.message));
});

test('client retries transient network failures but never retries a 400', async () => {
  let attempts = 0;
  const flaky = createGradBuddy({
    retryDelayMs: 1,
    fetchImpl: async () => {
      attempts += 1;
      if (attempts < 3) throw new Error('connection reset');
      return { ok: true, status: 200, json: async () => [{ cip_code: '01.00', name: 'Agriculture, General' }] };
    },
  });
  const majors = await flaky.listMajors();
  assert.equal(majors.length, 1);
  assert.equal(attempts, 3);

  let attempts400 = 0;
  const badInput = createGradBuddy({
    retryDelayMs: 1,
    fetchImpl: async () => {
      attempts400 += 1;
      return { ok: false, status: 400, json: async () => ({ error: 'bad college', field: 'college', closest: [] }) };
    },
  });
  await assert.rejects(
    () => badInput.plan({ college: 'X', major: 'Y', state: 'TX', familyIncome: 1 }),
    (e) => e.status === 400,
  );
  assert.equal(attempts400, 1);
});

test('client trims and sorts college/major lists and caches them', async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const { pathname } = new URL(url);
    if (pathname === '/v1/colleges') {
      return {
        ok: true,
        status: 200,
        json: async () => [
          { unit_id: '2', name: 'Zeta College', city: 'Austin', state: 'TX' },
          { unit_id: '1', name: 'Alpha College', city: 'Dallas', state: 'TX' },
        ],
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => [
        { cip_code: '52.03', name: 'Accounting and Related Services' },
        { cip_code: '01.00', name: 'Agriculture, General' },
      ],
    };
  };
  const client = createGradBuddy({ fetchImpl });
  const colleges = await client.listColleges('tx');
  assert.deepEqual(colleges.map((c) => c.name), ['Alpha College', 'Zeta College']);
  await client.listColleges('TX');
  const majors = await client.listMajors();
  assert.deepEqual(majors.map((m) => m.name), ['Accounting and Related Services', 'Agriculture, General']);
  await client.listMajors();
  assert.equal(calls, 2); // second round served from cache
});
