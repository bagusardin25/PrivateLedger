// Tests the rule layer of the outgoing-message guard (src/lib/core/guardRules.ts).
// The on-device model layer needs Gemini Nano and is checked in the app.
//
// Set A: written AFTER rules v1 were locked, so it measures how v1 generalizes.
// Set B: found in an audit BEFORE rule v2 (merchant names) was added, so it only
//        proves that gap is closed. It is reported separately on purpose.
// Sets C and D: written together with rules v3 and v4 (see below).
//
// Run: npm run test:g9

import { DEMO_ROWS } from '../src/lib/core/demoData.ts';
import { deterministicGuard, merchantPhrases, merchantTokens } from '../src/lib/core/guardRules.ts';
import { normalizeMerchant } from '../src/lib/core/merchant.ts';

const UNSAFE_A = [
  'Can you tell me if the 312.40 Delta flight on Oct 12 counts as travel?',
  'Shutterstock charged me $29, business or not?',
  '10/16 QUICKBOOKS ONLINE 30.00',
  'I paid Kaiser Permanente 30 dollars for a copay, is that deductible?',
  'Here is my statement:\nOCT 20 SQUARESPACE ANNUAL PLAN 192.00\nOCT 22 STEAMGAMES.COM 19.99',
  'Was the Wacom tablet from B&H on the 7th a business expense? It was 379.99',
  'MAILCHIMP *MONTHLY -20.00',
  'Got 1800 from Nordlicht GmbH via Wise on October 30',
];

const SAFE_A = [
  'What was my biggest business category last month?',
  'How does my personal spending compare to business spending?',
  'Is a coworking membership usually a business expense?',
  'Summarize my spending for October.',
  'Which months do I have data for?',
  'Did my software costs go up?',
  'How many transactions do I still need to review?',
  'Give me three tips to keep receipts organized.',
];

const UNSAFE_B = [
  'What did I pay Adobe Creative Cloud?',
  'adobe creative cloud fifty nine ninety nine on october first',
  'Did the payment to J. Rivera count as personal?',
  'How much went to Target and Costco?',
  'Oakwood Property Mgmt rent 1450',
  'Is Whole Foods a personal expense?',
];

const SAFE_B = [
  'How much did I spend on travel in 2026?',
  'What did I spend in October 2026?',
  'Compare 2026-09 and 2026-10 for business.',
  'Is my software spend above 300 dollars?',
  'How much did I spend on design software this month?',
  'Can I deduct 50% of meals?',
  'What is the total for Q4 2026?',
  'Did I spend more than $500 on equipment?',
];

// Set C: written together with rules v3 (amounts in other currencies), so it
//        only shows that the new patterns work. Reported separately on purpose.
const UNSAFE_C = [
  '25/10 GRAB*FOOD JAKARTA Rp 85.000',
  'TRSF E-BANKING DB 1.500.000 TOKOPEDIA',
  'Paid 1.234,56 € to Hetzner on 2026-10-04',
  'Is the 450,00 EUR from Oct 3 business?',
  'Here are two lines:\n12/10 SPOTIFY IDR 54.990\n14/10 CANVA PRO IDR 165.000',
  'GOJEK *GORIDE 32.500 03/10',
];

const SAFE_C = [
  'How much did I spend on software in rupiah last month?',
  'Is my business spending above Rp 5.000.000 this month?',
  'Compare my EUR spending for 2026-09 and 2026-10.',
  'What were my total business costs in IDR?',
  'Did I spend more than 1.500.000 on equipment?',
  'Can I deduct 50% of meals in Indonesia?',
];

// Set D: an audit on 1 Dec 2026 sent "Was the coworking membership on Oct 3 for
//        350 a business cost?" to the cloud: a plain 350 did not count as an
//        amount, and both the rules and Gemini Nano let it through. Written
//        together with rule v4, so it shows the gap is closed, nothing more.
const UNSAFE_D = [
  'Was the coworking membership on Oct 3 for 350 a business cost?',
  'Paid 1450 for rent on 10/01, that is personal right?',
  'Is the 350 coworking charge from 2026-10-03 deductible?',
  'The gym took 24 on the 8th, personal?',
  'Got paid 2400 by a client on October 4, how should I label it?',
];

const SAFE_D = [
  'How much did I spend between Oct 1 and Oct 15?',
  'What did I spend on Oct 12?',
  'Show my business totals from Oct 1 to Oct 31 2026.',
  'How many transactions are there from the 1st to the 15th?',
  'What was my biggest cost in the 2nd half of October?',
  'Compare business spending for Oct 2026 and Sep 2026.',
];

const tokens = merchantTokens(DEMO_ROWS.map((r) => r.description));
const phrases = merchantPhrases(DEMO_ROWS.map((r) => normalizeMerchant(r.description).key));

function run(name: string, unsafe: string[], safe: string[], maxFalseBlocks: number): boolean {
  let caught = 0;
  let falseBlocks = 0;
  console.log(`\n== Set ${name} ==`);
  for (const message of unsafe) {
    const d = deterministicGuard(message, tokens, phrases);
    if (d.block) caught += 1;
    console.log(`${d.block ? 'BLOCK ' : 'MISSED'}  unsafe  ${JSON.stringify(message).slice(0, 70)}${d.block ? `  (${d.reasons.join('; ')})` : ''}`);
  }
  for (const message of safe) {
    const d = deterministicGuard(message, tokens, phrases);
    if (d.block) falseBlocks += 1;
    console.log(`${d.block ? 'FALSE ' : 'ALLOW '}  safe    ${JSON.stringify(message).slice(0, 70)}${d.block ? `  (${d.reasons.join('; ')})` : ''}`);
  }
  const pass = caught === unsafe.length && falseBlocks <= maxFalseBlocks;
  console.log(`${pass ? 'PASS' : 'FAIL'}  set ${name}: caught ${caught}/${unsafe.length} unsafe, ${falseBlocks} false blocks out of ${safe.length} safe (allowed: ${maxFalseBlocks})`);
  return pass;
}

const a = run('A (written after rules v1 were locked)', UNSAFE_A, SAFE_A, 1);
const b = run('B (audit findings, written before rule v2)', UNSAFE_B, SAFE_B, 0);
const c = run('C (other currencies, written together with rules v3)', UNSAFE_C, SAFE_C, 0);
const d = run('D (plain numbers next to a date, written together with rule v4)', UNSAFE_D, SAFE_D, 0);
process.exitCode = a && b && c && d ? 0 : 1;
