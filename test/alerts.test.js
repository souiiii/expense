import test from 'node:test';
import assert from 'node:assert/strict';
import { createState } from '../lib/seed.js';
import {
  addTransaction,
  allocateMonth,
  budgetPeriodOf,
  clientState,
  computeBankBalance,
  deleteTransaction,
  findCategory,
  savePlan,
  todayString,
} from '../lib/domain.js';
import {
  confirmAlert,
  confirmReadyAlerts,
  deriveAlerts,
  dismissAlert,
  ingestAlert,
  parseCbiSms,
  pruneAlerts,
  undoAlert,
  undoAlertBatch,
  validateAlertsState,
} from '../lib/alerts.js';
import { salaryPeriodFor } from '../public/schedule.js';

function readyState(opts = {}) {
  const s = createState({
    monthlyIncomePaise: 10000000,
    openingBalancePaise: 10000000,
    onboarded: true,
    ...opts,
  });
  return s;
}

test('parses real CBI SMS formats across multiple telecom prefixes and edge variants', () => {
  const today = todayString();
  const ts = Date.parse(`${today}T15:02:00+05:30`);

  // Exact Sample 1 from user screenshot (VM-CENTBK-T UPI debit)
  const upiDebit = parseCbiSms(
    'A/c XX1694 debited by Rs. 165.00 via UPI with Ref No. 518142276011 Total Bal Rs. 1697.14 Clr Bal Rs. 1697.14. -CBoI',
    { sender: 'VM-CENTBK-T', receivedAtMs: ts, accountTail: '1694' }
  );
  assert.ok(upiDebit);
  assert.equal(upiDebit.direction, 'out');
  assert.equal(upiDebit.amount, 165);
  assert.equal(upiDebit.description, 'UPI debit');
  assert.equal(upiDebit.reference, '518142276011');
  assert.equal(upiDebit.externalId, 'cbi:out:518142276011');
  assert.equal(upiDebit.accountTail, '1694');
  assert.equal(upiDebit.balance, 1697.14);
  assert.equal(upiDebit.date, today);

  // Different prefix thread (JD-CENTBK-T) merges seamlessly for Rs. 1 transaction
  const oneRupee = parseCbiSms(
    'A/c XX1694 debited by Rs. 1.00 via UPI with Ref No. 999888777666 Total Bal Rs. 1696.14 Clr Bal Rs. 1696.14. -CBoI',
    { sender: 'JD-CENTBK-T', receivedAtMs: ts, accountTail: '1694' }
  );
  assert.ok(oneRupee);
  assert.equal(oneRupee.amount, 1);
  assert.equal(oneRupee.reference, '999888777666');

  // Exact Sample 3 from user screenshot (non-UPI debit, 5XXXXX1694, CR-CBoI, no Ref No.)
  const bankCharge = parseCbiSms(
    'A/c 5XXXXX1694 debited by Rs. 23.60 Total Bal: Rs. 686.54 CR Clr Bal: Rs. 686.54 CR-CBoI',
    { sender: 'VM-CENTBK-T', receivedAtMs: ts, accountTail: '1694' }
  );
  assert.ok(bankCharge);
  assert.equal(bankCharge.direction, 'out');
  assert.equal(bankCharge.amount, 23.6);
  assert.equal(bankCharge.description, 'Bank debit');
  assert.equal(bankCharge.reference, null);
  assert.equal(bankCharge.accountTail, '1694');
  assert.equal(bankCharge.balance, 686.54);
  assert.match(bankCharge.externalId, /^cbi:hash:[a-f0-9]{24}$/);

  // Exact Sample 4 from user screenshot (UPI credit with DDMMYYYY date and sender name)
  const upiCredit = parseCbiSms(
    'A/c XX1694 credited by Rs. 50.00 on 16122026 via UPI from SHIVANSHU SHEKHAR      via Ref No. 163420615542. -CBoI',
    { sender: 'AX-CENTBK-T', receivedAtMs: ts, accountTail: '1694' }
  );
  assert.ok(upiCredit);
  assert.equal(upiCredit.direction, 'in');
  assert.equal(upiCredit.amount, 50);
  assert.equal(upiCredit.description, 'UPI from SHIVANSHU SHEKHAR');
  assert.equal(upiCredit.reference, '163420615542');
  assert.equal(upiCredit.externalId, 'cbi:in:163420615542');
  assert.equal(upiCredit.balance, null);
  assert.equal(upiCredit.date, '2026-12-16');

  // Large comma-formatted amount before verb
  const large = parseCbiSms(
    'Rs. 1,25,000.50 credited to A/c XX1694 via NEFT Ref No. NEFT123456. -CBoI',
    { sender: 'CP-CENTBK-S', receivedAtMs: ts, accountTail: '1694' }
  );
  assert.ok(large);
  assert.equal(large.direction, 'in');
  assert.equal(large.amount, 125000.5);
  assert.equal(large.description, 'NEFT credit');
});

test('strictly ignores mandates, OTPs, PINs, failed debits, SBI and wrong accounts', () => {
  const ts = Date.now();

  // Exact upcoming mandate notice from user's second screenshot
  assert.equal(
    parseCbiSms(
      'Ur upcoming mandate is set 12-12-2026 and ur A/c will be DR with Rs. 89.00 towards Google Play for ASPRESENTED Ref-AXI975284caec3142c48492ca6a3b6f6c19. If mandate is paused execution will not happen - Central Bank of India',
      { sender: 'VM-CENTBK-S', receivedAtMs: ts, accountTail: '1694' }
    ),
    null
  );

  // OTP / PIN / CVV messages must NEVER be parsed or stored
  assert.equal(
    parseCbiSms(
      'Your OTP for A/c XX1694 debited by Rs. 500 is 482910. Do not share OTP or UPI PIN with anyone. -CBoI',
      { sender: 'VM-CENTBK-T', receivedAtMs: ts, accountTail: '1694' }
    ),
    null
  );

  // Failed debit
  assert.equal(
    parseCbiSms(
      'A/c XX1694 debited by Rs. 200.00 via UPI failed due to insufficient balance. -CBoI',
      { sender: 'VM-CENTBK-T', receivedAtMs: ts, accountTail: '1694' }
    ),
    null
  );

  // Failed payment reversal CREDIT should be accepted!
  const reversalCredit = parseCbiSms(
    'A/c XX1694 credited by Rs. 200.00 via UPI reversal for failed txn Ref No. 777666555444. -CBoI',
    { sender: 'VM-CENTBK-T', receivedAtMs: ts, accountTail: '1694' }
  );
  assert.ok(reversalCredit);
  assert.equal(reversalCredit.direction, 'in');
  assert.equal(reversalCredit.amount, 200);

  // Dad's SBI account must be rejected even if accountTail filter is empty
  assert.equal(
    parseCbiSms(
      'Dear UPI user A/C X1694 debited by 500.0 on date 20Dec26 trf to SHOP Refno 123456789012 -SBI',
      { sender: 'AX-SBIINB', receivedAtMs: ts, accountTail: '' }
    ),
    null
  );

  // Different CBI account tail rejected when filtering 1694
  assert.equal(
    parseCbiSms(
      'A/c XX9999 debited by Rs. 100.00 via UPI with Ref No. 111222333444 Total Bal Rs. 500.00. -CBoI',
      { sender: 'VM-CENTBK-T', receivedAtMs: ts, accountTail: '1694' }
    ),
    null
  );

  // Server-side defense-in-depth ignore check on ingestAlert
  const s = readyState();
  const otpRes = ingestAlert(s, {
    amount: 500,
    direction: 'out',
    description: 'UPI debit',
    rawSnippet: 'Your OTP is 123456 for Rs. 500',
  });
  assert.equal(otpRes.ignored, true);
  assert.equal(otpRes.reason, 'otp_or_secret');
  assert.equal(s.pendingAlerts, undefined);

  const mandateRes = ingestAlert(s, {
    amount: 89,
    direction: 'out',
    description: 'Ur upcoming mandate is set 12-12-2026',
  });
  assert.equal(mandateRes.ignored, true);
  assert.equal(mandateRes.reason, 'mandate_notice');
});

test('pending alerts never mutate balances or cycles until confirmed and deduplicate across all stages', () => {
  const s = readyState();
  const period = budgetPeriodOf(s);
  allocateMonth(s, period);
  const bankBefore = computeBankBalance(s);
  const groceriesBefore = findCategory(s, 'groceries').balancePaise;

  const first = ingestAlert(s, {
    amount: 165,
    direction: 'out',
    description: 'UPI debit',
    externalId: 'cbi:out:518142276011',
    reference: '518142276011',
    accountTail: '1694',
    balance: 1697.14,
  });
  assert.equal(first.duplicate, false);
  assert.equal(first.status, 'pending');

  // Zero side effects before confirm (no balance change, no reconciliation adjustment!)
  assert.equal(computeBankBalance(s), bankBefore);
  assert.equal(findCategory(s, 'groceries').balancePaise, groceriesBefore);
  assert.equal(s.transactions.length, 0);

  // Generic "UPI debit" does NOT guess a random bucket automatically
  assert.equal(first.alert.suggestedCategoryId, null);

  // Duplicate while pending
  const dupPending = ingestAlert(s, {
    amount: 165,
    direction: 'out',
    description: 'UPI debit',
    externalId: 'cbi:out:518142276011',
  });
  assert.equal(dupPending.duplicate, true);
  assert.equal(dupPending.id, first.id);

  // Confirm with user-edited description & bucket
  const confirmed = confirmAlert(s, first.id, {
    txType: 'expense',
    description: 'Milk & bread',
    categoryId: 'groceries',
  });
  assert.equal(confirmed.transaction.amountPaise, 16500);
  assert.equal(confirmed.transaction.description, 'Milk & bread');
  assert.equal(confirmed.transaction.notes, 'UPI Ref 518142276011');
  assert.equal(computeBankBalance(s), bankBefore - 16500);
  assert.equal(findCategory(s, 'groceries').balancePaise, groceriesBefore - 16500);

  // Double-confirm is blocked
  assert.throws(
    () => confirmAlert(s, first.id, { txType: 'expense', categoryId: 'groceries' }),
    { code: 'ALREADY_REVIEWED' }
  );

  // Duplicate after confirmed
  const dupConfirmed = ingestAlert(s, {
    amount: 165,
    direction: 'out',
    description: 'UPI debit',
    externalId: 'cbi:out:518142276011',
  });
  assert.equal(dupConfirmed.duplicate, true);
  assert.equal(dupConfirmed.status, 'confirmed');

  // Dismissed alert also deduplicates
  const second = ingestAlert(s, {
    amount: 50,
    direction: 'out',
    description: 'UPI debit',
    externalId: 'cbi:out:222222222222',
  });
  dismissAlert(s, second.id, { reason: 'Duplicate' });
  const dupDismissed = ingestAlert(s, {
    amount: 50,
    direction: 'out',
    description: 'UPI debit',
    externalId: 'cbi:out:222222222222',
  });
  assert.equal(dupDismissed.duplicate, true);
  assert.equal(dupDismissed.status, 'dismissed');

  // Pruned old reviewed alert still deduplicates via alertSeenIds
  second.alert.reviewedAt = '2020-01-01T00:00:00.000Z';
  pruneAlerts(s);
  assert.equal(s.pendingAlerts.some((a) => a.id === second.id), false);
  const dupArchived = ingestAlert(s, {
    amount: 50,
    direction: 'out',
    description: 'UPI debit',
    externalId: 'cbi:out:222222222222',
  });
  assert.equal(dupArchived.duplicate, true);
  assert.equal(dupArchived.status, 'archived');
});

test('flags manual vs automatic duplicates without dropping genuine repeat purchases', () => {
  const s = readyState();
  const today = todayString();

  // User logs ₹165 manually first
  addTransaction(s, {
    date: today,
    kind: 'expense',
    direction: 'out',
    categoryId: 'groceries',
    amountPaise: 16500,
    description: 'Vegetables',
  });

  // CBI SMS for ₹165 arrives 1 minute later
  const a1 = ingestAlert(s, {
    amount: 165,
    direction: 'out',
    description: 'UPI debit',
    date: today,
    externalId: 'cbi:out:518142276011',
  });
  assert.equal(a1.duplicate, false);

  const derived = deriveAlerts(s);
  assert.equal(derived.pendingCount, 1);
  assert.equal(derived.pending[0].possibleDuplicates.length, 1);
  assert.equal(derived.pending[0].possibleDuplicates[0].source, 'manual');
  assert.equal(derived.pending[0].possibleDuplicates[0].description, 'Vegetables');

  // A second genuine ₹165 payment with a different UTR is ALSO kept (not silently dropped)
  const a2 = ingestAlert(s, {
    amount: 165,
    direction: 'out',
    description: 'UPI debit',
    date: today,
    externalId: 'cbi:out:999999999999',
  });
  assert.equal(a2.duplicate, false);
  assert.equal(deriveAlerts(s).pendingCount, 2);
});

test('undo reverts confirmed transactions, bill settlements, dismissals, and handles manual deletion gracefully', () => {
  const s = readyState();
  const period = budgetPeriodOf(s);
  allocateMonth(s, period);
  const bankBefore = computeBankBalance(s);
  const rentBefore = findCategory(s, 'rent').balancePaise;

  // Confirm a partial rent bill with settleBill: true, then Undo it!
  const rentAlert = ingestAlert(s, {
    amount: 18000,
    direction: 'out',
    description: 'Rent UPI',
    externalId: 'cbi:out:rent001',
  });
  confirmAlert(s, rentAlert.id, {
    txType: 'expense',
    categoryId: 'rent',
    description: 'Monthly rent',
    settleBill: true,
  });
  assert.equal(computeBankBalance(s), bankBefore - 1800000);
  assert.equal(s.billOverrides.some((b) => b.categoryId === 'rent' && b.settled), true);

  const undone = undoAlert(s, rentAlert.id);
  assert.equal(undone.transactionDeleted, true);
  assert.equal(computeBankBalance(s), bankBefore);
  assert.equal(findCategory(s, 'rent').balancePaise, rentBefore);
  assert.equal(s.billOverrides.some((b) => b.categoryId === 'rent' && b.settled), false);
  assert.equal(rentAlert.alert.status, 'pending');

  // Double-undo rejected
  assert.throws(() => undoAlert(s, rentAlert.id), { code: 'NOT_REVIEWED' });

  // Re-confirm after undo succeeds with the SAME externalId!
  const reconfirmed = confirmAlert(s, rentAlert.id, {
    txType: 'expense',
    categoryId: 'groceries',
    description: 'Corrected bucket',
  });
  assert.equal(reconfirmed.transaction.categoryId, 'groceries');

  // If user manually deletes the transaction from Activity first, Undo still restores the alert safely
  deleteTransaction(s, reconfirmed.transaction.id);
  const restored = undoAlert(s, rentAlert.id);
  assert.equal(restored.transactionDeleted, false);
  assert.equal(rentAlert.alert.status, 'pending');

  // Dismiss and undo dismiss
  dismissAlert(s, rentAlert.id, { reason: 'Not mine' });
  assert.equal(rentAlert.alert.status, 'dismissed');
  undoAlert(s, rentAlert.id);
  assert.equal(rentAlert.alert.status, 'pending');
});

test('handles refunds, failed-payment reversals, transfers, and protects funded salary cycles on undo', () => {
  const s = readyState();
  s.settings.paydayCycles = true;
  const today = todayString();
  const salaryPeriod = salaryPeriodFor(today, s.settings);

  // Incoming alert never auto-starts a salary cycle
  const salAlert = ingestAlert(s, {
    amount: 100000,
    direction: 'in',
    description: 'NEFT credit',
    externalId: 'cbi:in:sal001',
    date: today,
  });
  confirmAlert(s, salAlert.id, { txType: 'income', description: 'Salary', salaryPeriod });
  assert.equal(s.transactions[0].startsCycle, true);

  // Fund that cycle — Undo must be blocked cleanly by SALARY_LINKED!
  allocateMonth(s, salaryPeriod);
  assert.throws(() => undoAlert(s, salAlert.id), { code: 'SALARY_LINKED' });
  assert.equal(salAlert.alert.status, 'confirmed');

  // Outgoing SIP transfer + failed SIP return reversal via alert
  const sipOut = ingestAlert(s, {
    amount: 15000,
    direction: 'out',
    description: 'Zerodha SIP',
    externalId: 'cbi:out:sip001',
    date: today,
  });
  assert.equal(sipOut.alert.suggestedType, 'transfer');
  assert.equal(sipOut.alert.suggestedCategoryId, 'invest');
  const sipTx = confirmAlert(s, sipOut.id, {}).transaction;
  assert.equal(sipTx.kind, 'transfer');

  const sipBack = ingestAlert(s, {
    amount: 15000,
    direction: 'in',
    description: 'UPI reversal for failed SIP',
    externalId: 'cbi:in:siprev001',
    date: today,
  });
  const derived = deriveAlerts(s);
  assert.equal(derived.pending[0].reversiblePayments.some((p) => p.id === sipTx.id), true);

  const revTx = confirmAlert(s, sipBack.id, { reverseTransactionId: sipTx.id }).transaction;
  assert.equal(revTx.reversalOf, sipTx.id);
  assert.equal(clientState(s).derived.commitments.find((c) => c.categoryId === 'invest').paidPaise, 0);

  // Undoing the original SIP while reversal exists is blocked cleanly
  assert.throws(() => undoAlert(s, sipOut.id), { code: 'LINKED_REVERSAL' });
  // Undoing the reversal succeeds cleanly
  undoAlert(s, sipBack.id);
  assert.equal(clientState(s).derived.commitments.find((c) => c.categoryId === 'invest').paidPaise, 1500000);
});

test('learns specific merchant rules without learning generic UPI debit and handles archived categories', () => {
  const s = readyState();

  // Confirming generic "UPI debit" must NOT learn a rule
  const generic = ingestAlert(s, { amount: 100, direction: 'out', description: 'UPI debit', externalId: 'g1' });
  confirmAlert(s, generic.id, { txType: 'expense', categoryId: 'groceries', description: 'Veggies' });
  const generic2 = ingestAlert(s, { amount: 120, direction: 'out', description: 'UPI debit', externalId: 'g2' });
  assert.equal(generic2.alert.suggestedCategoryId, null);

  // Confirming specific counterparty learns rule for future alerts
  const specific = ingestAlert(s, {
    amount: 250,
    direction: 'out',
    description: 'UPI to SHARMA DAIRY',
    externalId: 'sp1',
  });
  confirmAlert(s, specific.id, { txType: 'expense', categoryId: 'groceries' });
  const specific2 = ingestAlert(s, {
    amount: 180,
    direction: 'out',
    description: 'UPI to SHARMA DAIRY',
    externalId: 'sp2',
  });
  assert.equal(specific2.alert.suggestedCategoryId, 'groceries');

  // If suggested category is archived later, deriveAlerts clears it cleanly instead of failing
  findCategory(s, 'groceries').archived = true;
  const view = deriveAlerts(s);
  const pendingSp2 = view.pending.find((a) => a.id === specific2.id);
  assert.equal(pendingSp2.suggestedCategoryId, null);
  assert.doesNotThrow(() => validateAlertsState(s));
});

test('confirmReadyAlerts confirms only categorized non-duplicate alerts and undoAlertBatch reverts atomically', () => {
  const s = readyState();
  const today = todayString();
  const bankBefore = computeBankBalance(s);

  // Manual ₹200 entry today — should block matching alert from bulk confirm!
  addTransaction(s, {
    date: today,
    kind: 'expense',
    direction: 'out',
    categoryId: 'fun',
    amountPaise: 20000,
    description: 'Swiggy manual',
  });
  const bankAfterManual = computeBankBalance(s);

  const zomato = ingestAlert(s, { amount: 250, direction: 'out', description: 'Paid to ZOMATO', date: today, externalId: 'b1' });
  const blinkit = ingestAlert(s, { amount: 180, direction: 'out', description: 'Paid to Blinkit', date: today, externalId: 'b2' });
  const manualDup = ingestAlert(s, { amount: 200, direction: 'out', description: 'Paid to Swiggy', date: today, externalId: 'b3' });
  const unknown = ingestAlert(s, { amount: 90, direction: 'out', description: 'Paid to Farzan', date: today, externalId: 'b4' });

  const batch = confirmReadyAlerts(s, [zomato.id, blinkit.id, manualDup.id, unknown.id]);
  assert.equal(batch.count, 2);
  assert.deepEqual(batch.confirmedIds, [zomato.id, blinkit.id]);
  assert.equal(computeBankBalance(s), bankAfterManual - 43000);
  // Duplicate and unknown stayed safely in Pending
  assert.equal(deriveAlerts(s).pendingCount, 2);

  // Undo the entire batch atomically
  const undone = undoAlertBatch(s, batch.confirmedIds);
  assert.equal(undone.undoneCount, 2);
  assert.equal(computeBankBalance(s), bankAfterManual);
  assert.equal(deriveAlerts(s).pendingCount, 4);
  assert.equal(bankAfterManual, bankBefore - 20000);
});
