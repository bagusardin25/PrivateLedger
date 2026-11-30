// Tests the data and AI privacy invariants that run in Node with no network or browser:
// - Privacy Ledger counter math (user vs demo separation, blocked/refused/retried calls)
// - CSV export formatting and spreadsheet formula-injection protection
// - Advisor local functions (exact totals, multi-currency, zero raw L0 leaks)
// - On-device readiness guard (refuses when LanguageModel is missing or unavailable)
// - Cloud retry classification, error sanitization, and hard timeouts
//
// Run: npm run test:privacy

import { AIError } from 'firebase/ai';
import { backoffMs, errorText, httpStatus, isRetryable } from '../src/lib/ai/cloudCall.ts';
import { describeCall, LOCAL_FUNCTIONS } from '../src/lib/ai/localFunctions.ts';
import { assertOnDeviceReady, getDeviceStatus } from '../src/lib/ai/onDevice.ts';
import type { LedgerEntry, Transaction } from '../src/lib/data/db.ts';
import { businessCsv, exportFileName } from '../src/lib/data/export.ts';
import { countLedger } from '../src/lib/data/ledger.ts';
import { resetLedgerCurrency, setLedgerCurrency } from '../src/lib/util/ledgerCurrency.ts';
import { TimeoutError, withTimeout } from '../src/lib/util/withTimeout.ts';

let passed = 0;
let failures = 0;

function check(ok: boolean, label: string) {
  if (ok) {
    passed += 1;
  } else {
    failures += 1;
    console.log(`FAIL  ${label}`);
  }
}

function eq(actual: unknown, expected: unknown, label: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
  } else {
    failures += 1;
    console.log(`FAIL  ${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
}

// ---------------------------------------------------------------------------
// 1. Privacy Ledger counter accounting

const entries: LedgerEntry[] = [
  { timestamp: 1, feature: 'Sorting', mode: 'ONLY_ON_DEVICE', inferenceSource: 'on_device', payloadPreview: 'local', bytes: 420, rawRowCount: 0, merchantNameCount: 0, consent: false, isDemo: false },
  { timestamp: 2, feature: 'Monthly summary', mode: 'PREFER_IN_CLOUD', inferenceSource: 'in_cloud', payloadPreview: '{}', bytes: 300, rawRowCount: 0, merchantNameCount: 0, consent: false, isDemo: false, error: '503 (trying again)' },
  { timestamp: 3, feature: 'Monthly summary', mode: 'PREFER_IN_CLOUD', inferenceSource: 'in_cloud', payloadPreview: '{}', bytes: 300, rawRowCount: 0, merchantNameCount: 0, consent: false, isDemo: false },
  { timestamp: 4, feature: 'Explain merchant', mode: 'PREFER_ON_DEVICE', inferenceSource: 'in_cloud', payloadPreview: 'Acme', bytes: 40, rawRowCount: 0, merchantNameCount: 1, consent: true, isDemo: false },
  { timestamp: 5, feature: 'Cloud sorting (with your OK)', mode: 'ONLY_IN_CLOUD', inferenceSource: 'in_cloud', payloadPreview: 'demo', bytes: 600, rawRowCount: 12, merchantNameCount: 12, consent: true, isDemo: true },
  { timestamp: 6, feature: 'Cloud sorting (with your OK)', mode: 'ONLY_IN_CLOUD', inferenceSource: 'in_cloud', payloadPreview: 'real', bytes: 200, rawRowCount: 3, merchantNameCount: 3, consent: true, isDemo: false },
  { timestamp: 7, feature: 'Privacy check', mode: 'ONLY_ON_DEVICE', inferenceSource: 'blocked', payloadPreview: 'stopped', bytes: 0, rawRowCount: 0, merchantNameCount: 0, consent: false, isDemo: false },
  { timestamp: 8, feature: 'Sorting', mode: 'ONLY_ON_DEVICE', inferenceSource: 'refused', payloadPreview: 'refused', bytes: 0, rawRowCount: 0, merchantNameCount: 0, consent: false, isDemo: false },
];

eq(
  countLedger(entries),
  {
    rawSentUser: 3,
    rawSentDemo: 12,
    merchantNamesShared: 16,
    blockedMessages: 1,
    cloudRequests: 5,
    onDeviceCalls: 1,
    refusedCalls: 1,
  },
  'countLedger separates user vs demo rows and counts retries per attempt',
);

// ---------------------------------------------------------------------------
// 2. CSV export formatting & formula-injection protection

const tx = (overrides: Partial<Transaction>): Transaction => ({
  id: 't1',
  importId: 'imp1',
  row: 0,
  date: '2026-10-04',
  rawDescription: 'ADOBE *CREATIVE CLOUD 800-833-6687 CA',
  amount: -59.99,
  merchantKey: 'ADOBE CREATIVE',
  cleanMerchant: 'Adobe Creative Cloud',
  type: 'business',
  category: 'Software & Subscriptions',
  source: 'on-device',
  needsReview: false,
  reviewed: true,
  isDemo: false,
  ...overrides,
});

const formulaRow = tx({
  id: 't-formula',
  rawDescription: '=HYPERLINK("https://evil.example","Click")',
  cleanMerchant: '+ACME, Inc.',
  amount: -120.5,
});

const usdCsv = businessCsv([tx({}), formulaRow], 'USD');
const usdLines = usdCsv.trim().split('\r\n');
eq(usdLines.length, 3, 'businessCsv writes header plus one line per row');
check(usdLines[1].includes(',-59.99,USD,Laptop AI'), 'businessCsv keeps negative amounts numeric without apostrophe prefix');
check(usdLines[2].includes(`"'+ACME, Inc."`), 'businessCsv neutralizes leading + in merchant name and preserves CSV quoting');
check(usdLines[2].includes(`"'=HYPERLINK(""https://evil.example"",""Click"")"`), 'businessCsv neutralizes leading = formula in bank description');
check(usdLines[2].includes(',-120.50,USD,'), 'businessCsv formats USD to two decimals without formula prefix');

const idrCsv = businessCsv([tx({ amount: -799000, source: 'rule' })], 'IDR');
check(idrCsv.includes(',-799000,IDR,Saved rule'), 'businessCsv formats IDR in whole units');

eq(exportFileName([tx({ date: '2026-10-04' })]), 'business-transactions-2026-10.csv', 'exportFileName single month');
eq(
  exportFileName([tx({ date: '2026-09-12' }), tx({ date: '2026-11-01' })]),
  'business-transactions-2026-09_to_2026-11.csv',
  'exportFileName multi-month span',
);
eq(exportFileName([tx({ date: 'pending' })]), 'business-transactions-all.csv', 'exportFileName fallback when no ISO dates');

// ---------------------------------------------------------------------------
// 3. Advisor local functions: arithmetic, currency, and zero L0 data leakage

const sampleRows: Transaction[] = [
  tx({ id: '1', date: '2026-09-10', rawDescription: 'SEPA LASTSCHRIFT HETZNER ONLINE GMBH', cleanMerchant: 'Hetzner Gmbh', merchantKey: 'HETZNER GMBH', amount: -25.0, type: 'business', category: 'Software & Subscriptions' }),
  tx({ id: '2', date: '2026-10-01', rawDescription: 'TRSF E-BANKING CR STUDIO ARUNA INV-99', cleanMerchant: 'Studio Aruna', merchantKey: 'STUDIO ARUNA', amount: 2400.0, type: 'business', category: 'Income' }),
  tx({ id: '3', date: '2026-10-04', rawDescription: 'ADOBE *CREATIVE CLOUD SECRET-ACCT-4421', cleanMerchant: 'Adobe Creative Cloud', merchantKey: 'ADOBE CREATIVE', amount: -59.99, type: 'business', category: 'Software & Subscriptions' }),
  tx({ id: '4', date: '2026-10-07', rawDescription: 'B&H PHOTO VIDEO WACOM TABLET', cleanMerchant: 'B&H Photo Video', merchantKey: 'B&H PHOTO', amount: -379.99, type: 'business', category: 'Equipment' }),
  tx({ id: '5', date: '2026-10-08', rawDescription: 'OAKWOOD PROPERTY MGMT RENT', cleanMerchant: 'Oakwood Property Mgmt', merchantKey: 'OAKWOOD PROPERTY', amount: -1450.0, type: 'personal', category: 'Housing & Utilities' }),
  tx({ id: '6', date: '2026-10-12', rawDescription: 'AMAZON MKTP US*2K4LP0', cleanMerchant: 'Amazon', merchantKey: 'AMAZON', amount: -45.67, type: 'unsure', category: 'Shopping & Entertainment', needsReview: true }),
  tx({ id: '7', date: '2026-10-15', rawDescription: 'KARTU DEBIT PRIVATE CLIENT DINNER', cleanMerchant: 'Private Client Dinner', merchantKey: 'PRIVATE CLIENT', amount: -80.0, type: undefined, source: 'pending', needsReview: false }),
];

setLedgerCurrency('EUR');
const periods = LOCAL_FUNCTIONS.get_available_periods(sampleRows, {});
eq(periods, { months: ['2026-09', '2026-10'], currency: 'EUR' }, 'get_available_periods returns sorted months and ledger currency');

const splitOct = LOCAL_FUNCTIONS.get_business_personal_split(sampleRows, { period: '2026-10' });
eq(
  splitOct,
  { period: '2026-10', currency: 'EUR', business_spending: 439.98, personal_spending: 1450, business_income: 2400, not_sorted_count: 2 },
  'get_business_personal_split sums settled business/personal rows and counts unsorted',
);

const byCat = LOCAL_FUNCTIONS.get_spending_by_category(sampleRows, { period: '2026-10', type: 'business' });
eq(
  byCat,
  {
    period: '2026-10',
    type: 'business',
    currency: 'EUR',
    totals: [
      { category: 'Equipment', total: 379.99, count: 1 },
      { category: 'Software & Subscriptions', total: 59.99, count: 1 },
    ],
  },
  'get_spending_by_category returns largest-first totals only',
);

const compared = LOCAL_FUNCTIONS.compare_periods(sampleRows, { a: '2026-09', b: '2026-10', type: 'business' });
eq(
  compared,
  {
    type: 'business',
    currency: 'EUR',
    period_a: '2026-09',
    period_b: '2026-10',
    categories: [
      { category: 'Equipment', total_a: 0, total_b: 379.99, change: 379.99 },
      { category: 'Software & Subscriptions', total_a: 25, total_b: 59.99, change: 34.99 },
    ],
  },
  'compare_periods computes exact per-category deltas',
);

const monthly = LOCAL_FUNCTIONS.get_monthly_totals(sampleRows, { from: '2026-09', to: '2026-10' });
const reviewStatus = LOCAL_FUNCTIONS.get_review_status(sampleRows, {});
eq(reviewStatus, { total: 7, needs_review: 1, waiting_for_on_device_ai: 1 }, 'get_review_status counts review and pending rows');

// L0 privacy invariant: NO advisor function output may ever contain raw descriptions,
// merchant names, account fragments, or individual YYYY-MM-DD dates.
const allToolJson = JSON.stringify([periods, splitOct, byCat, compared, monthly, reviewStatus]);
const forbiddenL0 = [
  'HETZNER', 'STUDIO ARUNA', 'INV-99', 'ADOBE', 'SECRET-ACCT-4421', 'WACOM',
  'OAKWOOD', 'AMAZON', '2K4LP0', 'PRIVATE CLIENT',
  '2026-09-10', '2026-10-01', '2026-10-04', '2026-10-07', '2026-10-08', '2026-10-12', '2026-10-15',
];
for (const secret of forbiddenL0) {
  check(!allToolJson.toUpperCase().includes(secret), `Advisor local functions never leak L0 token "${secret}"`);
}

eq(describeCall('get_spending_by_category', { period: '2026-10', type: 'business' }), 'Spending by category · 2026-10 · business', 'describeCall formats chat trace');
resetLedgerCurrency();

// ---------------------------------------------------------------------------
// 4. On-device readiness guard (prevents SDK 13.2.0 silent cloud fallback)

const globalWithLm = globalThis as unknown as { LanguageModel?: { availability: (opts?: object) => Promise<string> } };
const originalLm = globalWithLm.LanguageModel;

async function testOnDeviceGuard() {
  try {
    delete globalWithLm.LanguageModel;
    eq(await getDeviceStatus(), 'api-missing', 'getDeviceStatus reports api-missing when LanguageModel is absent');
    let refused = false;
    try {
      await assertOnDeviceReady();
    } catch {
      refused = true;
    }
    check(refused, 'assertOnDeviceReady refuses when LanguageModel is absent');

    for (const nonReady of ['downloadable', 'downloading', 'unavailable']) {
      globalWithLm.LanguageModel = { availability: async () => nonReady };
      let blocked = false;
      try {
        await assertOnDeviceReady();
      } catch {
        blocked = true;
      }
      check(blocked, `assertOnDeviceReady refuses when status is "${nonReady}"`);
    }

    globalWithLm.LanguageModel = { availability: async () => 'available' };
    let allowed = true;
    try {
      await assertOnDeviceReady();
    } catch {
      allowed = false;
    }
    check(allowed, 'assertOnDeviceReady resolves when status is "available"');
  } finally {
    if (originalLm === undefined) delete globalWithLm.LanguageModel;
    else globalWithLm.LanguageModel = originalLm;
  }
}

// ---------------------------------------------------------------------------
// 5. Cloud retry, error formatting, and hard timeout

eq(httpStatus(new Error('Error fetching from https://example.test: [429 Too Many Requests] Quota exceeded')), 429, 'httpStatus extracts status from message');
eq(httpStatus(new AIError('fetch-error', 'Overloaded', { status: 503 })), 503, 'httpStatus reads status from AIError customErrorData');
check(isRetryable(new Error('[429] quota')), '429 is retryable');
check(isRetryable(new Error('[500] high demand')), '500 is retryable');
check(isRetryable(new Error('[503] unavailable')), '503 is retryable');
check(!isRetryable(new Error('[403] app check failed')), '403 is not retryable');
check(!isRetryable(new Error('[400] bad request')), '400 is not retryable');
eq(
  errorText(new Error('GoogleGenerativeAI Error fetching from https://firebasevertexai.googleapis.com/v1/models: [503] Service Unavailable')),
  '[503] Service Unavailable',
  'errorText strips SDK request URL prefix',
);
check(backoffMs(1) >= 1200 && backoffMs(1) <= 1600, 'backoffMs(1) stays in expected jitter window');
check(backoffMs(2) >= 3500 && backoffMs(2) <= 3900, 'backoffMs(2) stays in expected jitter window');

async function testTimeout() {
  eq(await withTimeout(Promise.resolve('ok'), 200, 'fast'), 'ok', 'withTimeout resolves fast promises');
  let timedOut = false;
  try {
    await withTimeout(new Promise(() => {}), 25, 'Cloud AI');
  } catch (err) {
    timedOut = err instanceof TimeoutError && err.message.includes('Cloud AI');
  }
  check(timedOut, 'withTimeout rejects hung promises with TimeoutError');
}

await testOnDeviceGuard();
await testTimeout();

console.log(`${failures === 0 ? 'PASS' : 'FAIL'}  Privacy & AI helpers: ${passed}/${passed + failures} checks`);
process.exitCode = failures ? 1 : 0;
