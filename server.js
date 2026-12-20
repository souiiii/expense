import { shiftPeriod, cycleStart } from './public/schedule.js';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { ledgerSchedule, paymentTotal, replayBudgets } from './lib/budget.js';
import { createAccess } from './lib/access.js';
import { openLedger } from './lib/primary.js';
import { createStore } from './lib/store.js';
import { createCloudSync } from './lib/cloud-sync.js';
import { createState, createDemoState, fitDefaultsToIncome } from './lib/seed.js';
import {
  commitAlertBatch,
  confirmAlert,
  confirmReadyAlerts,
  deriveAlerts,
  dismissAlert,
  ignoredAlertReason,
  ingestAlert,
  parseCbiSms,
  previewStatementImport,
  undoAlert,
  undoAlertBatch,
  validateAlertsState,
} from './lib/alerts.js';
import { parsePhonePePdf } from './lib/phonepe.js';
import {
  AppError,
  addTransaction,
  allocateMonth,
  categoryType,
  clientState,
  classifyAdjustment,
  reversePayment,
  settleBill,
  updateInvestmentHistory,
  deleteTransaction,
  guessCategoryId,
  isValidDate,
  moveBetweenEnvelopes,
  budgetPeriodOf,
  reconcileBalance,
  rotateIngestToken,
  rupeesText,
  saveBucketType,
  deleteBucketType,
  savePlan,
  todayString,
  undoAllocation,
  updateTransaction,
  validateOverflow,
  updateInvestmentValue,
  updateSavingOpening,
} from './lib/domain.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
if (existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_FILE = process.env.DATA_FILE || path.join(ROOT, 'data', 'store.json');
const PORT = Number(process.env.PORT || 4321);
const HOST = process.env.HOST || '127.0.0.1';

const remote = !['localhost', '127.0.0.1', '::1'].includes(HOST);
const tunnel = process.env.KHAATA_PUBLIC_ORIGIN ? new URL(process.env.KHAATA_PUBLIC_ORIGIN) : null;
if (tunnel && (tunnel.protocol !== 'https:' || tunnel.origin !== process.env.KHAATA_PUBLIC_ORIGIN)) {
  throw Error('KHAATA_PUBLIC_ORIGIN must be an exact HTTPS origin.');
}
const connection = process.env.DATABASE_URL?.trim();
const mode = process.env.KHAATA_STORAGE || (connection ? 'neon' : 'local');
if (!['neon','local','replica'].includes(mode) || (remote && mode !== 'neon')) throw Error('Hosting requires Neon primary storage.');
if (mode !== 'local' && !connection) throw Error('Missing DATABASE_URL.');
const access = remote || tunnel || process.env.KHAATA_KEY_HASH ? createAccess(process.env.KHAATA_KEY_HASH) : null;
if (mode === 'neon') process.env.TZ = process.env.KHAATA_TIMEZONE || 'Asia/Kolkata';
const local = mode === 'neon' ? null : createStore(DATA_FILE);
let database, cloudSync;
function validateLedger(state) {
  const validated = validateImportedState(state);
  replayBudgets(validated);
  clientState(validated);
}
if (mode !== 'local') {
  const { createNeonReplica } = await import('./lib/neon.js');
  database = createNeonReplica(connection, process.env.CLOUD_LEDGER_ID || 'personal', {primary: mode === 'neon'});
  // Do not report a healthy deployment if the existing ledger cannot be opened.
  if (mode === 'neon') await openLedger(database, {writing:false}, validateLedger);
  if (mode === 'replica') {
    const intervalMs = Number(process.env.CLOUD_SYNC_INTERVAL_MS || 60_000);
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000) throw Error('Invalid sync interval.');
    cloudSync = createCloudSync({store:local, replica:database, intervalMs, validate:validateLedger});
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readJson(req, limit = 5_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      throw new AppError('BODY_TOO_LARGE', 'Request body is too large.', 413);
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }
}

async function readBinary(req, maxBytes = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new AppError('BODY_TOO_LARGE', 'File is too large (maximum 8 MB).', 413);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function validateImportedState(data) {
  const validPeriod = p => typeof p === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
  const validTimestamp = t => typeof t === 'string' && !Number.isNaN(Date.parse(t));
  const validSchedule = c => (!c.frequency || ['monthly', 'quarterly', 'yearly', 'once'].includes(c.frequency)) &&
    (!c.startPeriod || validPeriod(c.startPeriod)) && (!c.endPeriod || validPeriod(c.endPeriod)) &&
    (!c.frequency || c.frequency === 'monthly' || Boolean(c.startPeriod)) &&
    (!c.startPeriod || !c.endPeriod || c.startPeriod <= c.endPeriod) &&
    (c.priority == null || (Number.isInteger(c.priority) && c.priority >= 1 && c.priority <= 4)) &&
    (c.includeInDailyGuide == null || typeof c.includeInDailyGuide === 'boolean');
  if (!data || typeof data !== 'object') {
    throw new AppError('INVALID_BACKUP', 'That is not a Khaata backup.', 400);
  }
  if (
    !data.settings ||
    !Array.isArray(data.categories) ||
    !Array.isArray(data.transactions) ||
    !Array.isArray(data.allocations)
  ) {
    throw new AppError('INVALID_BACKUP', 'That backup is missing settings, buckets, transactions or divisions.', 400);
  }
  if (data.expenseReceipts != null && (typeof data.expenseReceipts !== 'object' || Array.isArray(data.expenseReceipts) ||
      Object.values(data.expenseReceipts).some(value => typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))))
    throw new AppError('INVALID_BACKUP','Invalid mobile sync history.');
  if (data.alertActionReceipts != null && (typeof data.alertActionReceipts !== 'object' || Array.isArray(data.alertActionReceipts) ||
      Object.values(data.alertActionReceipts).some(value => typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))))
    throw new AppError('INVALID_BACKUP','Invalid alert sync history.');
  const settings = data.settings;
  // These are computed for the browser and must never override the ledger.
  delete settings.salaryStarts;
  delete settings.openCycle;
  delete settings.asOf;
  const validDay = day => Number.isInteger(day) && day >= 1 && day <= 31;
  if ((settings.paydayCycles != null && typeof settings.paydayCycles !== 'boolean') ||
      (settings.paydayCycles && !validDay(settings.paydayDay)) ||
      (settings.paydayHistory != null && (!Array.isArray(settings.paydayHistory) ||
        settings.paydayHistory.some((entry, i, list) => !entry || !validDay(entry.day) ||
          !/^\d{4}-(0[1-9]|1[0-2])$/.test(entry.from) || (i && entry.from <= list[i - 1].from))))) {
    throw new AppError('INVALID_BACKUP', 'The payday schedule is invalid.');
  }
  if (!Number.isSafeInteger(settings.monthlyIncomePaise) || settings.monthlyIncomePaise < 1) {
    throw new AppError('INVALID_BACKUP', 'The backup has an invalid monthly salary.', 400);
  }
  if (!Number.isSafeInteger(settings.openingBalancePaise) || settings.openingBalancePaise < 0) {
    throw new AppError('INVALID_BACKUP', 'The backup has an invalid starting balance.', 400);
  }

  const categoryIds = new Set();
  for (const category of data.categories) {
    if (
      !category ||
      typeof category.id !== 'string' ||
      typeof category.name !== 'string' ||
      !['fixed', 'flex'].includes(category.kind) ||
      !Number.isSafeInteger(category.balancePaise) ||
      !Number.isSafeInteger(category.targetPaise) ||
      category.targetPaise < 0 ||
      typeof category.percent !== 'number' ||
      category.percent < 0 ||
      category.percent > 100 ||
      (category.capPaise !== null &&
        category.capPaise !== undefined &&
        (!Number.isSafeInteger(category.capPaise) || category.capPaise < 0)) ||
      (category.currentValuePaise !== null &&
        category.currentValuePaise !== undefined &&
        (!Number.isSafeInteger(category.currentValuePaise) ||
          category.currentValuePaise < 0)) ||
      (category.currentValueAt !== null &&
        category.currentValueAt !== undefined &&
        (typeof category.currentValueAt !== 'string' ||
          Number.isNaN(Date.parse(category.currentValueAt))))
    ) {
      throw new AppError('INVALID_BACKUP', 'The backup contains an invalid bucket.', 400);
    }
    if (categoryIds.has(category.id)) {
      throw new AppError('INVALID_BACKUP', 'The backup contains duplicate buckets.', 400);
    }
    categoryIds.add(category.id);
    if (!validSchedule(category) || (category.openingSavedPaise != null && (!Number.isSafeInteger(category.openingSavedPaise) || category.openingSavedPaise < 0))) throw new AppError('INVALID_BACKUP', 'A bucket schedule or opening savings amount is invalid.');
    for (const [key, valid] of [
      ['valuations', v => isValidDate(v.date) && v.date <= todayString() && validTimestamp(v.recordedAt) && (v.valuePaise === null || (Number.isSafeInteger(v.valuePaise) && v.valuePaise >= 0))],
      ['valuationInvalidations', v => isValidDate(v.date) && validTimestamp(v.recordedAt)],
      ['externalSavingsAdjustments', v => isValidDate(v.date) && v.date <= todayString() && validTimestamp(v.recordedAt) && Number.isSafeInteger(v.deltaPaise)],
    ]) {
      if (category[key] != null && (!Array.isArray(category[key]) || category[key].some(v => !v || !valid(v)))) throw new AppError('INVALID_BACKUP', 'Savings or valuation history is invalid.');
    }
  }
  if (data.categories.length === 0) {
    throw new AppError('INVALID_BACKUP', 'The backup has no buckets.', 400);
  }

  validateOverflow(settings, data.categories);
  const transactionIds = new Set();
  for (const transaction of data.transactions) {
    if (
      !transaction ||
      typeof transaction.id !== 'string' ||
      !isValidDate(transaction.date) ||
      transaction.date > todayString() ||
      !Number.isSafeInteger(transaction.amountPaise) ||
      transaction.amountPaise < 1 ||
      !['in', 'out'].includes(transaction.direction) ||
      !['expense', 'income', 'transfer', 'adjustment'].includes(transaction.kind) ||
      transactionIds.has(transaction.id) ||
      typeof transaction.description !== 'string' ||
      typeof transaction.createdAt !== 'string' || Number.isNaN(Date.parse(transaction.createdAt)) ||
      (transaction.categoryId && !categoryIds.has(transaction.categoryId)) ||
      (['expense', 'transfer'].includes(transaction.kind) && !transaction.categoryId) ||
      (transaction.budgetPeriod && !/^\d{4}-(0[1-9]|1[0-2])$/.test(transaction.budgetPeriod)) ||
      (transaction.categoryId !== null &&
        transaction.categoryId !== undefined &&
        typeof transaction.categoryId !== 'string')
    ) {
      throw new AppError('INVALID_BACKUP', 'The backup contains an invalid transaction.', 400);
    }
    transactionIds.add(transaction.id);
    if (transaction.paymentOverride && (typeof transaction.paymentOverride.applied !== 'object' || !transaction.paymentOverride.applied ||
        transaction.paymentOverride.applied.categoryId!==transaction.categoryId || transaction.paymentOverride.applied.period!==transaction.budgetPeriod))
      throw new AppError('INVALID_BACKUP','Invalid bill settlement.');
    if ((transaction.unassignedReturn != null && typeof transaction.unassignedReturn !== 'boolean') ||
        (transaction.externalSaving != null && typeof transaction.externalSaving !== 'boolean') ||
        (transaction.unassignedReturn && (transaction.direction !== 'in' || !transaction.categoryId))) throw new AppError('INVALID_BACKUP', 'A return destination is invalid.');
    if (transaction.categoryId) {
      const type = categoryType(data.categories.find(c => c.id === transaction.categoryId));
      if (transaction.externalSaving && (type !== 'saving' || transaction.kind !== 'transfer')) throw new AppError('INVALID_BACKUP', 'An external savings movement is invalid.');
      if ((transaction.kind === 'expense' && !['bill', 'spending'].includes(type)) ||
          (transaction.kind === 'transfer' && !['saving', 'investment', 'loan'].includes(type))) {
        throw new AppError('INVALID_BACKUP', 'A transaction has the wrong bucket type.');
      }
    }
  }

  const receipts = new Set();
  for (const t of data.transactions) {
    if ((t.startsCycle != null && typeof t.startsCycle !== 'boolean') ||
        (t.periodPinned != null && typeof t.periodPinned !== 'boolean')) throw new AppError('INVALID_BACKUP', 'Invalid cycle selection.');
    if (!t.startsCycle) continue;
    if (!settings.paydayCycles || !t.budgetPeriod || t.kind !== 'income' || t.direction !== 'in' || receipts.has(t.budgetPeriod))
      throw new AppError('INVALID_BACKUP', 'Each salary cycle needs one unique income entry.');
    receipts.add(t.budgetPeriod);
  }
  const schedule = ledgerSchedule({...data, allocations:[]});
  for (const period of receipts) {
    const date = cycleStart(period, schedule);
    if (date <= cycleStart(shiftPeriod(period, -1), schedule) || date >= cycleStart(shiftPeriod(period), schedule) ||
        date.slice(0,7) < shiftPeriod(period,-1) || date.slice(0,7) > shiftPeriod(period))
      throw new AppError('INVALID_BACKUP', 'Salary dates must be in cycle order.');
  }

  for (const t of data.transactions.filter(t => t.reversalOf)) {
    const payment = data.transactions.find(p => p.id === t.reversalOf);
    const reversed = data.transactions.filter(r => r.reversalOf === t.reversalOf).reduce((n, r) => n + r.amountPaise, 0);
    if (!payment || payment.direction !== 'out' || t.direction !== 'in' || payment.categoryId !== t.categoryId || payment.kind !== t.kind || reversed > payment.amountPaise) throw new AppError('INVALID_BACKUP', 'A payment reversal is invalid.');
  }

  if (data.moves != null && !Array.isArray(data.moves)) throw new AppError('INVALID_BACKUP', 'Budget moves must be a list.');
  for (const move of data.moves || []) {
    if (!move || !Number.isSafeInteger(move.amountPaise) || move.amountPaise < 1 ||
        !move.createdAt || Number.isNaN(Date.parse(move.createdAt)) ||
        (move.date && !isValidDate(move.date)) ||
        (move.budgetPeriod != null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(move.budgetPeriod)) ||
        (move.fromCategoryId && !categoryIds.has(move.fromCategoryId)) ||
        (move.toCategoryId && !categoryIds.has(move.toCategoryId)) ||
        move.fromCategoryId === move.toCategoryId) throw new AppError('INVALID_BACKUP', 'A budget move is invalid.');
  }

  const periods = new Set();
  for (const allocation of data.allocations) {
    if (!allocation || !/^\d{4}-(0[1-9]|1[0-2])$/.test(allocation.period) || periods.has(allocation.period) || !Array.isArray(allocation.items) || !allocation.createdAt || Number.isNaN(Date.parse(allocation.createdAt))) {
      throw new AppError('INVALID_BACKUP', 'The backup contains an invalid division.', 400);
    }
    if (allocation.advance != null && typeof allocation.advance !== 'boolean') throw new AppError('INVALID_BACKUP', 'Invalid advance funding.');
    periods.add(allocation.period);
    for (const item of allocation.items) if (!categoryIds.has(item.categoryId) || !Number.isSafeInteger(item.deltaPaise) || !Number.isSafeInteger(item.targetPaise) || item.targetPaise < 0) throw new AppError('INVALID_BACKUP', 'A division amount is invalid.');
    if (allocation.snapshot) {
      const specs = allocation.snapshot.categories;
      if (!Array.isArray(specs) || !specs.length || !Array.isArray(allocation.fundings) || !allocation.fundings.length || new Set(specs.map(c => c.id)).size !== specs.length) throw new AppError('INVALID_BACKUP', 'The budget snapshot is invalid.');
      for (const spec of specs) if (!categoryIds.has(spec.id) || !['bill','loan','saving','investment','spending'].includes(spec.type) || !Number.isSafeInteger(spec.targetPaise) || spec.targetPaise < 0 || (spec.capPaise != null && (!Number.isSafeInteger(spec.capPaise) || spec.capPaise < 0))) throw new AppError('INVALID_BACKUP', 'The budget rules are invalid.');
      for (const spec of specs) if (!validSchedule(spec) || (spec.recurringAmountPaise != null && (!Number.isSafeInteger(spec.recurringAmountPaise) || spec.recurringAmountPaise < 0))) throw new AppError('INVALID_BACKUP', 'A saved schedule or priority is invalid.');
      validateOverflow(allocation.snapshot, specs);
      for (const funding of allocation.fundings) {
        if (funding?.excludeArchived != null && (!Array.isArray(funding.excludeArchived) || funding.excludeArchived.some(id=>!categoryIds.has(id))))
          throw new AppError('INVALID_BACKUP','Invalid funding exclusions.');
        if (!funding || !isValidDate(funding.date) || !funding.createdAt || Number.isNaN(Date.parse(funding.createdAt)) || !funding.amounts || typeof funding.amounts !== 'object') throw new AppError('INVALID_BACKUP', 'The funding history is invalid.');
        for (const [id, amount] of Object.entries(funding.amounts)) if (!specs.some(c => c.id === id) || !Number.isSafeInteger(amount) || amount < 0) throw new AppError('INVALID_BACKUP', 'A funding amount is invalid.');
      }
    }
  }
  if (data.budgetBase && (typeof data.budgetBase !== 'object' || Array.isArray(data.budgetBase) || Object.entries(data.budgetBase).some(([id, n]) => !categoryIds.has(id) || !Number.isSafeInteger(n)))) throw new AppError('INVALID_BACKUP', 'Opening bucket balances are invalid.');
  if (data.billOverrides && (!Array.isArray(data.billOverrides) || data.billOverrides.some(b => !b || !categoryIds.has(b.categoryId) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(b.period) || (b.amountPaise != null && (!Number.isSafeInteger(b.amountPaise) || b.amountPaise < 0)) || (b.openingPaidPaise != null && (!Number.isSafeInteger(b.openingPaidPaise) || b.openingPaidPaise < 0))))) throw new AppError('INVALID_BACKUP', 'Bill history is invalid.');
  if (settings.openingDate && (!isValidDate(settings.openingDate) || settings.openingDate > todayString())) throw new AppError('INVALID_BACKUP', 'Starting date is invalid.');
  if (data.planVersions != null) {
    if (!Array.isArray(data.planVersions)) throw new AppError('INVALID_BACKUP', 'Plan history is invalid.');
    for (const plan of data.planVersions) {
      if (!plan || !/^\d{4}-(0[1-9]|1[0-2])$/.test(plan.effectivePeriod) || !plan.createdAt || Number.isNaN(Date.parse(plan.createdAt)) || !Array.isArray(plan.categories)) throw new AppError('INVALID_BACKUP', 'Plan history is invalid.');
      for (const c of plan.categories) if (!categoryIds.has(c.id) || !Number.isSafeInteger(c.targetPaise) || c.targetPaise < 0 || !validSchedule(c)) throw new AppError('INVALID_BACKUP', 'A historical plan amount or schedule is invalid.');
    }
  }

  validateAlertsState(data);

  return {
    ...data,
    version: data.version ?? 1,
    moves: Array.isArray(data.moves) ? data.moves : [],
    settings: {
      ...settings,
      ingestToken:
        typeof settings.ingestToken === 'string' && settings.ingestToken
          ? settings.ingestToken
          : randomUUID().replace(/-/g, ''),
      onboarded: Boolean(settings.onboarded),
    },
  };
}

function requirePaise(value, label, { min = 0 } = {}) {
  const n = Number(value);
  if (value == null || String(value).trim() === '' || !Number.isSafeInteger(n) || n < min) {
    throw new AppError('INVALID_INPUT', `${label} must be a whole number of paise.`);
  }
  return n;
}

function parseRupees(value) {
  if (typeof value === 'number') return value;
  if (value === null || value === undefined) return NaN;
  return Number(String(value).replace(/[₹,\s]/g, ''));
}

function stateResponse(store, extra = {}, period = budgetPeriodOf(store.get())) {
  const raw = store.get();
  const state = clientState(raw, period);
  state.derived.alerts = deriveAlerts(raw);
  // A lost acknowledgement can leave a committed row in the phone queue.
  // Expose IDs, never the receipt digests, so previews don't count it twice.
  state.syncedEntryIds = [...Object.keys(raw.expenseReceipts || {}), ...Object.keys(raw.alertActionReceipts || {})];
  delete state.expenseReceipts;
  delete state.alertActionReceipts;
  delete state.pendingAlerts;
  delete state.alertSeenIds;
  delete state.alertRules;
  return {state:{...state,ledgerRevision:store.revision,privateLogin:Boolean(access)},...extra};
}

function settleFromTransaction(state, transaction, body) {
  if (typeof body.settleBill !== 'boolean' || transaction.direction !== 'out') return;
  const category = state.categories.find(c => c.id === transaction.categoryId);
  if (!category || !['bill', 'loan'].includes(categoryType(category))) return;
  const period = transaction.budgetPeriod || transaction.date.slice(0, 7);
  const prior = state.billOverrides?.find(b=>b.categoryId===category.id && b.period===period);
  if (body.settleBill===false && !prior?.settled) return;
  const applied = settleBill(state, category.id, {period, settled: body.settleBill,
    amountPaise: body.settleBill ? Math.max(0, paymentTotal(state, category.id, period)) : undefined});
  if (body.settleBill) transaction.paymentOverride = {
    previous:transaction.paymentOverride ? transaction.paymentOverride.previous : prior || null,
    applied:structuredClone(applied)
  };
}

async function handleSetup(store, body) {
  const mode = body.mode === 'demo' ? 'demo' : 'fresh';

  if (mode === 'demo') {
    const demo = createDemoState();
    await store.set(demo);
    return stateResponse(store, { warning: null });
  }

  const income = requirePaise(body.monthlyIncomePaise, 'Monthly income', { min: 1 });
  const opening = requirePaise(body.openingBalancePaise ?? 0, 'Bank balance', { min: 0 });

  const state = createState({
    monthlyIncomePaise: income,
    openingBalancePaise: opening,
    onboarded: true,
  });
  fitDefaultsToIncome(state);

  const openingDate = body.openingDate || todayString();
  if (!isValidDate(openingDate) || openingDate > todayString()) throw new AppError('INVALID_DATE', 'Choose a valid starting date.');
  state.settings.openingDate = openingDate;
  state.settings.paydayCycles = body.paydayCycles === true;
  state.settings.planConfirmed = false;
  await store.set(state);
  return stateResponse(store, { warning: null });
}

function tokenMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function handleIngest(store, req, url, body) {
  const state = structuredClone(store.get());
  const token =
    req.headers['x-ingest-token'] ||
    (typeof req.headers.authorization === 'string' && req.headers.authorization.replace(/^Bearer\s+/i, '')) ||
    (!access && url.searchParams.get('token'));

  if (!tokenMatches(token, state.settings.ingestToken)) {
    throw new AppError('UNAUTHORIZED', 'Invalid ingest token.', 401);
  }

  const result = ingestAlert(state, body);
  if (result.duplicate || result.ignored) {
    return {
      duplicate: Boolean(result.duplicate),
      ignored: Boolean(result.ignored),
      ...(result.reason ? { reason: result.reason } : {}),
      id: result.id ?? null,
      ...(result.status ? { status: result.status } : {}),
    };
  }

  await store.set(state);
  return { duplicate: false, ignored: false, id: result.id, status: 'pending' };
}

// Only an authenticated v2 client gets a ticket for typed entries. Existing
// expense-only clients keep their old ticket, format and replay digest.
function expenseTicket(state, typed = false) {
  if (!access || !state.settings.createdAt) return null;
  return createHmac('sha256', process.env.KHAATA_KEY_HASH)
    .update((typed ? 'entry-v2:' : 'expense-v1:') + state.settings.createdAt + ':' + state.settings.ingestToken).digest('hex');
}

async function syncExpense(store, body, res, typed = false) {
  const {id, amountPaise, description, date, categoryId, notes, periodPinned, budgetPeriod, settleBill,
    fromCategoryId, toCategoryId, note, period} = body || {};
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))
    throw new AppError('INVALID_INPUT', 'Invalid entry ID.');
  const state = structuredClone(store.get());
  if (body.ledger !== state.settings.createdAt)
    throw new AppError('LEDGER_CHANGED','Ledger changed. Review this entry.',400);
  const kind = typed ? body.kind : 'expense';
  const direction = typed ? body.direction : 'out';
  const move = kind === 'move';
  if (body.salaryPeriod != null || body.startsCycle || body.adjustmentId != null || body.reversalOf != null ||
      body.reverseTransactionId != null || body.salary || body.transactionId != null ||
      (!typed && ((body.kind != null && body.kind !== kind) || (body.direction != null && body.direction !== direction)))) {
    throw new AppError('ONLINE_REQUIRED','This operation requires an online connection.');
  }
  const fields = [amountPaise, description, date, categoryId, notes, periodPinned, budgetPeriod, settleBill];
  const content = !typed ? fields : move ? ['move', fromCategoryId, toCategoryId, amountPaise, note, date, period]
    : ['entry', kind, direction, ...fields];
  const digest = createHash('sha256').update(JSON.stringify(content)).digest('hex');
  const previous = state.expenseReceipts?.[id];
  if (previous) {
    if (previous !== digest) throw new AppError('ID_REUSED', 'Sync ID already used for another entry.',409);
    return sendJson(res,200,{saved:id});
  }
  if (!isValidDate(date) || !Number.isSafeInteger(amountPaise) || amountPaise <= 0)
    throw new AppError('INVALID_INPUT','Check the date and amount.');
  if (move) {
    if (date > todayString() || period !== budgetPeriodOf(state) || period !== budgetPeriodOf(state,date))
      throw new AppError('CYCLE_CHANGED','The budget cycle changed. Review this move before entering it again.');
    for (const bucket of [fromCategoryId, toCategoryId]) {
      if (bucket !== null && !state.categories.some(c => c.id === bucket && (!c.archived || bucket === fromCategoryId)))
        throw new AppError('INVALID_INPUT','A bucket for this move is unavailable.');
    }
    if (note != null && typeof note !== 'string') throw new AppError('INVALID_INPUT','Invalid move note.');
    const saved = moveBetweenEnvelopes(state,{fromCategoryId,toCategoryId,amountPaise,period,note});
    saved.date = date;
    replayBudgets(state);
  } else {
    if (!['income','transfer','expense'].includes(kind) || !['in','out'].includes(direction) ||
        (kind === 'income' ? direction !== 'in' || categoryId != null : typeof categoryId !== 'string') ||
        typeof description !== 'string' || (notes != null && typeof notes !== 'string') ||
        (periodPinned != null && typeof periodPinned !== 'boolean') ||
        (periodPinned && typeof budgetPeriod !== 'string'))
      throw new AppError('INVALID_INPUT','Check the entry type and details.');
    // Never forward an arbitrary queued payload into the salary or edit paths.
    const tx = addTransaction(state,{kind,direction,amountPaise,description,date,categoryId,notes,
      ...(periodPinned === true ? {budgetPeriod,periodPinned:true} : {})});
    if (settleBill === true) settleFromTransaction(state,tx,{settleBill:true});
  }
  (state.expenseReceipts ??= {})[id] = digest;
  await store.set(state);
  return sendJson(res,200,{saved:id});
}

async function syncAlertAction(store, body, res) {
  const { id, ledger, action, alertId, alertIds, payload = {} } = body || {};
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))
    throw new AppError('INVALID_INPUT', 'Invalid sync ID.');
  if (!['confirm', 'dismiss', 'undo', 'confirm-ready', 'undo-batch'].includes(action))
    throw new AppError('INVALID_INPUT', 'Unknown alert sync action.');
  const state = structuredClone(store.get());
  if (ledger !== state.settings.createdAt)
    throw new AppError('LEDGER_CHANGED', 'Ledger changed. Review this pending action.', 400);
  const digest = createHash('sha256')
    .update(JSON.stringify([action, alertId ?? null, alertIds ?? null, payload]))
    .digest('hex');
  const previous = state.alertActionReceipts?.[id];
  if (previous) {
    if (previous !== digest) throw new AppError('ID_REUSED', 'Sync ID already used for another action.', 409);
    return sendJson(res, 200, { saved: id });
  }

  let mutated = false;
  if (action === 'confirm') {
    if (typeof alertId !== 'string' || !alertId) throw new AppError('INVALID_INPUT', 'Alert ID is required.');
    if (payload?.salaryPeriod != null || payload?.reverseTransactionId) {
      throw new AppError('ONLINE_REQUIRED', 'Salary cycles and payment reversals require an online connection.', 400);
    }
    const existing = state.pendingAlerts?.find((a) => a.id === alertId);
    if (!existing) throw new AppError('NOT_FOUND', 'Bank alert no longer exists.', 400);
    if (existing.status !== 'pending') {
      throw new AppError('ALREADY_REVIEWED', 'This alert was already reviewed on another device.', 400);
    }
    const safePayload = { ...payload };
    // A delayed unchecked bill must never reopen a bill settled on another device.
    if (safePayload.settleBill !== true) delete safePayload.settleBill;
    confirmAlert(state, alertId, safePayload);
    mutated = true;
  } else if (action === 'dismiss') {
    if (typeof alertId !== 'string' || !alertId) throw new AppError('INVALID_INPUT', 'Alert ID is required.');
    const existing = state.pendingAlerts?.find((a) => a.id === alertId);
    if (existing && existing.status === 'confirmed') {
      throw new AppError('ALREADY_REVIEWED', 'This alert was already confirmed on another device.', 400);
    }
    if (existing && existing.status === 'pending') {
      dismissAlert(state, alertId, { reason: payload?.reason || '', reviewKey:payload?.reviewKey });
      mutated = true;
    }
  } else if (action === 'undo') {
    if (typeof alertId !== 'string' || !alertId) throw new AppError('INVALID_INPUT', 'Alert ID is required.');
    const existing = state.pendingAlerts?.find((a) => a.id === alertId);
    if (existing && existing.status !== 'pending') {
      const tx = existing.transactionId && state.transactions.find((t) => t.id === existing.transactionId);
      if (tx?.startsCycle) {
        throw new AppError('ONLINE_REQUIRED', 'Undoing a salary cycle start requires an online connection.', 400);
      }
      undoAlert(state, alertId, payload);
      mutated = true;
    }
  } else if (action === 'confirm-ready') {
    if (!Array.isArray(alertIds) || alertIds.length === 0) {
      throw new AppError('INVALID_INPUT', 'Alert IDs are required.');
    }
    const pendingMatch = (state.pendingAlerts || []).some((a) => a.status === 'pending' && alertIds.includes(a.id));
    if (pendingMatch) {
      confirmReadyAlerts(state, alertIds, payload.reviewKey);
      mutated = true;
    }
  } else if (action === 'undo-batch') {
    if (!Array.isArray(alertIds) || alertIds.length === 0) {
      throw new AppError('INVALID_INPUT', 'Alert IDs are required.');
    }
    const reviewed = (state.pendingAlerts || []).filter((a) => a.status !== 'pending' && alertIds.includes(a.id) && (!payload.expectedReview || a.reviewKey === payload.expectedReview));
    if (reviewed.some((a) => a.transactionId && state.transactions.find((t) => t.id === a.transactionId)?.startsCycle)) {
      throw new AppError('ONLINE_REQUIRED', 'Undoing a salary cycle start requires an online connection.', 400);
    }
    if (reviewed.length > 0) {
      undoAlertBatch(state, alertIds, payload.expectedReview);
      mutated = true;
    }
  }

  state.alertActionReceipts ??= {};
  state.alertActionReceipts[id] = digest;
  const keys = Object.keys(state.alertActionReceipts);
  if (keys.length > 500) {
    for (const stale of keys.slice(0, keys.length - 500)) delete state.alertActionReceipts[stale];
  }
  if (mutated || !previous) await store.set(state);
  return sendJson(res, 200, { saved: id });
}

// The browser can lose a response after Neon committed. A retry after a
// revision refresh must acknowledge the original entry, never append it again.
function webReceipt(state, body, path) {
  if (body.requestId == null) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.requestId) ||
      !body.ledger || body.ledger !== state.settings.createdAt)
    throw new AppError('LEDGER_CHANGED','Ledger changed. Review this entry.');
  const digest = createHash('sha256').update(JSON.stringify([path,body])).digest('hex');
  const id = body.requestId;
  state.expenseReceipts ||= {};
  const previous = state.expenseReceipts[id];
  if (previous && previous !== digest) throw new AppError('ID_REUSED','Entry ID already used.',409);
  state.expenseReceipts[id] = digest;
  return {id, replay:Boolean(previous)};
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const previewImport = req.method === 'POST' && pathname === '/api/alerts/import/phonepe/preview';
  const writing = req.method !== 'GET' && !previewImport;
  const syncExpenseRoute = req.method === 'POST' && pathname === '/api/expenses/sync';
  const syncAlertRoute = req.method === 'POST' && pathname === '/api/alerts/sync';
  const syncEntryRoute = req.method === 'POST' && pathname === '/api/entries/sync';
  const sync = syncExpenseRoute || syncAlertRoute || syncEntryRoute;
  if (sync && (!access || !/^[a-f0-9]{64}$/.test(req.headers['x-expense-ticket'] || '')))
    throw new AppError('UNAUTHORIZED','Expense authorization required.',401);
  const ingest = req.method === 'POST' && pathname === '/api/ingest';
  if (req.method === 'GET' && pathname === '/api/health') return sendJson(res, 200, {ok:true, time:new Date().toISOString()});
  if ((writing || previewImport) && !ingest && !sync) {
    const origin = req.headers.origin;
    const expectedOrigin = tunnel && req.headers.host === tunnel.host ? tunnel.origin :
      (remote ? 'https://' : 'http://') + req.headers.host;
    if ((origin && origin !== expectedOrigin) ||
        (access && !origin) || req.headers['sec-fetch-site'] === 'cross-site') {
      throw new AppError('ORIGIN', 'Open Khaata directly to make changes.', 403);
    }
  }
  if (access && !ingest && !sync) {
    if (pathname === '/api/login' && req.method === 'POST') {
      access.login(req, res, (await readJson(req)).key);
      return sendJson(res, 200, {ok:true});
    }
    if (!access.signedIn(req)) throw new AppError('LOGIN', 'Sign in to Khaata.', 401);
    if (pathname === '/api/logout' && req.method === 'POST') {
      access.logout(req, res);
      return sendJson(res, 200, {ok:true});
    }
  }
  if (ingest && access && !req.headers['x-ingest-token'] && !req.headers.authorization) {
    throw new AppError('UNAUTHORIZED', 'Missing ingest token.', 401);
  }
  const store = local ?? await openLedger(database, {writing, expected:req.headers['if-match'], ingest:ingest || sync}, validateLedger);
  if (sync) {
    const supplied = Buffer.from(req.headers['x-expense-ticket']);
    const valid = (syncEntryRoute ? [true] : [false,true]).some(typed => {
      const expected = expenseTicket(store.get(),typed);
      return expected && timingSafeEqual(Buffer.from(expected),supplied);
    });
    if (!valid)
      throw new AppError('UNAUTHORIZED','Reopen Khaata to authorize sync.',401);
    return syncAlertRoute
      ? syncAlertAction(store, await readJson(req), res)
      : syncExpense(store, await readJson(req), res, syncEntryRoute);
  }
  const selectedPeriod = url.searchParams.get('period') || budgetPeriodOf(store.get());
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(selectedPeriod)) throw new AppError('INVALID_PERIOD', 'Choose a valid month.');
  const reply = (extra = {}) => stateResponse(store, extra, selectedPeriod);
  if (req.method === 'GET' && pathname === '/api/sync') {
    return sendJson(res, 200, store.revision ? {enabled:true, state:'synced', primary:'neon', pending:false} :
      cloudSync?.getStatus() ?? {enabled:false, state:'disabled', pending:false});
  }

  if (req.method === 'GET' && pathname === '/api/state') {
    const mobile = req.headers['x-khaata-offline'];
    return sendJson(res, 200, reply(['1','2'].includes(mobile) ? {expenseTicket:expenseTicket(store.get(),mobile === '2')} : {}));
  }

  if (req.method === 'GET' && pathname === '/api/export') {
    const body = `${JSON.stringify(store.get(), null, 2)}\n`;
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="khaata-backup-${todayString()}.json"`,
      'cache-control': 'no-store',
    });
    return res.end(body);
  }

  if (req.method === 'POST' && pathname === '/api/setup') {
    const body = await readJson(req);
    return sendJson(res, 200, await handleSetup(store, body));
  }

  if (req.method === 'POST' && pathname === '/api/restore') {
    const body = await readJson(req, 32 * 1024 * 1024);
    const restored = validateImportedState(body);
    try {
      replayBudgets(restored);
      clientState(restored);
    } catch {
      throw new AppError('INVALID_BACKUP', 'That backup could not be read by the app.', 400);
    }
    await store.set(restored);
    return sendJson(res, 200, stateResponse(store));
  }

  if (req.method === 'POST' && pathname === '/api/reset') {
    await store.set(createState());
    return sendJson(res, 200, reply());
  }

  if (req.method === 'POST' && pathname === '/api/token') {
    const state = structuredClone(store.get());
    rotateIngestToken(state);
    await store.set(state);
    return sendJson(res, 200, reply());
  }

  if (req.method === 'POST' && pathname === '/api/transactions') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const receipt = webReceipt(state,body,pathname);
    if (receipt?.replay) return sendJson(res,200,reply({transaction:state.transactions.find(t=>t.requestId===receipt.id)}));
    const transaction = body.adjustmentId ? classifyAdjustment(state, body.adjustmentId, body) : addTransaction(state, body);
    if (receipt) transaction.requestId = receipt.id;
    if (body.settleBill === true) settleFromTransaction(state, transaction, body);
    await store.set(state);
    return sendJson(res, 200, transaction.startsCycle ? stateResponse(store, { transaction }) : reply({ transaction }));
  }

  const reverseMatch = pathname.match(/^\/api\/transactions\/([^/]+)\/reverse$/);
  if (reverseMatch && req.method === 'POST') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const transaction = reversePayment(state, reverseMatch[1], body.amountPaise);
    await store.set(state);
    return sendJson(res, 200, reply({transaction}));
  }
  const billMatch = pathname.match(/^\/api\/bills\/([^/]+)$/);
  if (billMatch && req.method === 'POST') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const bill = settleBill(state, billMatch[1], body);
    await store.set(state);
    return sendJson(res, 200, reply({bill}));
  }

  const txMatch = pathname.match(/^\/api\/transactions\/([^/]+)$/);
  if (txMatch && req.method === 'PUT') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const transaction = updateTransaction(state, txMatch[1], body);
    settleFromTransaction(state, transaction, body);
    await store.set(state);
    return sendJson(res, 200, transaction.startsCycle ? stateResponse(store, { transaction }) : reply({ transaction }));
  }

  if (txMatch && req.method === 'DELETE') {
    const state = structuredClone(store.get());
    const transaction = deleteTransaction(state, txMatch[1]);
    await store.set(state);
    return sendJson(res, 200, transaction.startsCycle ? stateResponse(store, { transaction }) : reply({ transaction }));
  }

  if (req.method === 'POST' && pathname === '/api/bucket-types') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const bucketType = saveBucketType(state, body);
    await store.set(state);
    return sendJson(res, 200, reply({ bucketType }));
  }

  const btMatch = pathname.match(/^\/api\/bucket-types\/([^/]+)$/);
  if (btMatch && req.method === 'DELETE') {
    const state = structuredClone(store.get());
    const bucketType = deleteBucketType(state, btMatch[1]);
    await store.set(state);
    return sendJson(res, 200, reply({ bucketType }));
  }

  if (req.method === 'PUT' && pathname === '/api/plan') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const wasCurrent = selectedPeriod === budgetPeriodOf(state);
    if (selectedPeriod < budgetPeriodOf(state)) throw new AppError('HISTORICAL_PLAN', 'Return to this cycle before editing your plan.', 409);
    const result = savePlan(state, body);
    const planPeriod = wasCurrent ? budgetPeriodOf(state) : selectedPeriod;
    for (const raw of body.categories) {
      if (!raw.alreadyPaid) continue;
      const category = state.categories.find(c => c.name.toLowerCase() === raw.name.trim().toLowerCase() && !c.archived);
      if (!category || !['bill', 'loan'].includes(categoryType(category))) continue;
      settleBill(state, category.id, {period: planPeriod, amountPaise: category.targetPaise, settled: true});
    }
    await store.set(state);
    return sendJson(res, 200, stateResponse(store, { plan: result }, planPeriod));
  }

  if (req.method === 'POST' && pathname === '/api/allocate') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const current = budgetPeriodOf(state);
    let period = current;
    if (body.period !== undefined) {
      if (typeof body.period !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(body.period)) {
        throw new AppError('INVALID_PERIOD', 'Period must be a real month in YYYY-MM format.');
      }
      period = body.period;
    }
    const nextMonth = shiftPeriod(current);
    if (period < current || period > nextMonth) throw new AppError('INVALID_PERIOD', 'Fund this cycle or the next one. Past budgets are available in History.');
    if (state.settings.planConfirmed === false) throw new AppError('PLAN_NOT_CONFIRMED', 'Review and save your plan first.');
    const allocation = allocateMonth(state, period, {partial: Boolean(body.partial)});
    await store.set(state);
    return sendJson(res, 200, reply({ allocation }));
  }

  const undoMatch = pathname.match(/^\/api\/allocations\/([^/]+)\/undo$/);
  if (undoMatch && req.method === 'POST') {
    const state = structuredClone(store.get());
    const allocation = undoAllocation(state, undoMatch[1]);
    await store.set(state);
    return sendJson(res, 200, reply({ allocation }));
  }

  const investmentValueMatch = pathname.match(/^\/api\/investments\/([^/]+)\/value$/);
  if (investmentValueMatch && req.method === 'POST') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const category = updateInvestmentValue(
      state,
      investmentValueMatch[1],
      body.worthPaise,
      body.date
    );
    if (Object.hasOwn(body, 'openingCostPaise')) updateInvestmentHistory(state, investmentValueMatch[1], body.openingCostPaise);
    await store.set(state);
    return sendJson(res, 200, reply({ category }));
  }

  const savingOpeningMatch = pathname.match(/^\/api\/savings\/([^/]+)\/opening$/);
  if (savingOpeningMatch && req.method === 'POST') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const category = updateSavingOpening(state, savingOpeningMatch[1], body.openingSavedPaise);
    await store.set(state);
    return sendJson(res, 200, reply({ category }));
  }

  if (req.method === 'POST' && pathname === '/api/reconcile') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const balance = requirePaise(body.balancePaise, 'Bank balance', { min: 0 });
    const adjustment = reconcileBalance(state, balance, body.note);
    await store.set(state);
    return sendJson(res, 200, reply({ adjustment }));
  }

  if (req.method === 'POST' && pathname === '/api/move') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const receipt = webReceipt(state,body,pathname);
    if (receipt?.replay) return sendJson(res,200,reply({move:state.moves.find(m=>m.requestId===receipt.id)}));
    const current = budgetPeriodOf(state);
    if (body.period && body.period !== current && (receipt || body.period !== shiftPeriod(current)))
      throw new AppError('CYCLE_CHANGED','Switch to the current cycle and review this move.');
    const move = moveBetweenEnvelopes(state, body);
    if (receipt) move.requestId = receipt.id;
    await store.set(state);
    return sendJson(res, 200, reply({ move }));
  }

  if (req.method === 'POST' && pathname === '/api/ingest') {
    const body = await readJson(req);
    return sendJson(res, 200, await handleIngest(store, req, url, body));
  }

  if (req.method === 'POST' && pathname === '/api/alerts/import/phonepe/preview') {
    const pdfBuffer = await readBinary(req, 8 * 1024 * 1024);
    const parsed = parsePhonePePdf(pdfBuffer);
    const accountTail = url.searchParams.get('accountTail') ?? '';
    const fromDate = url.searchParams.get('fromDate') ?? '';
    const preview = previewStatementImport(store.get(), parsed, { accountTail, fromDate });
    return sendJson(res, 200, preview);
  }

  if (req.method === 'POST' && pathname === '/api/alerts/import/phonepe/commit') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const imported = commitAlertBatch(state, body.items);
    if (imported.added > 0 || imported.enriched > 0) {
      await store.set(state);
    }
    return sendJson(res, 200, reply({ imported }));
  }

  if (req.method === 'POST' && pathname === '/api/alerts/test') {
    const body = await readJson(req);
    if (body.previewOnly) {
      const parsed = typeof body.rawSms === 'string'
        ? parseCbiSms(body.rawSms, { sender: body.sender || '', accountTail: body.accountTail || '' })
        : null;
      const reason = !parsed && typeof body.rawSms === 'string'
        ? ignoredAlertReason(body.rawSms) || 'unrecognized_sms'
        : null;
      return sendJson(res, 200, { parsed, ignoredReason: reason });
    }
    const state = structuredClone(store.get());
    const result = ingestAlert(state, body);
    if (!result.duplicate && !result.ignored) await store.set(state);
    return sendJson(res, 200, reply({ result: {
      duplicate: Boolean(result.duplicate),
      ignored: Boolean(result.ignored),
      reason: result.reason ?? null,
      id: result.id ?? null,
      status: result.status ?? null,
    } }));
  }

  if (req.method === 'POST' && pathname === '/api/alerts/confirm-ready') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const result = confirmReadyAlerts(state, body.alertIds, body.reviewKey);
    await store.set(state);
    return sendJson(res, 200, reply({ confirmedIds: result.confirmedIds, count: result.count }));
  }

  if (req.method === 'POST' && pathname === '/api/alerts/undo-batch') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const result = undoAlertBatch(state, body.alertIds, body.expectedReview);
    await store.set(state);
    return sendJson(res, 200, result.startsCycle ? stateResponse(store, result) : reply(result));
  }

  const alertConfirmMatch = pathname.match(/^\/api\/alerts\/([^/]+)\/confirm$/);
  if (alertConfirmMatch && req.method === 'POST') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const { alert, transaction } = confirmAlert(state, alertConfirmMatch[1], body);
    await store.set(state);
    return sendJson(
      res,
      200,
      transaction.startsCycle ? stateResponse(store, { alert, transaction }) : reply({ alert, transaction })
    );
  }

  const alertDismissMatch = pathname.match(/^\/api\/alerts\/([^/]+)\/dismiss$/);
  if (alertDismissMatch && req.method === 'POST') {
    const body = await readJson(req);
    const state = structuredClone(store.get());
    const { alert } = dismissAlert(state, alertDismissMatch[1], body);
    await store.set(state);
    return sendJson(res, 200, reply({ alert }));
  }

  const alertUndoMatch = pathname.match(/^\/api\/alerts\/([^/]+)\/undo$/);
  if (alertUndoMatch && req.method === 'POST') {
    const state = structuredClone(store.get());
    const result = undoAlert(state, alertUndoMatch[1], await readJson(req));
    await store.set(state);
    return sendJson(
      res,
      200,
      result.startsCycle ? stateResponse(store, result) : reply(result)
    );
  }

  throw new AppError('NOT_FOUND', 'Not found.', 404);
}

async function serveStatic(req, res, pathname) {
  // Share only the two browser-safe calculation modules with the client.
  if (pathname === '/lib/domain.js' || pathname === '/lib/budget.js') {
    const source = await readFile(path.join(ROOT, pathname));
    res.writeHead(200,{'content-type':MIME['.js'],'cache-control':'no-cache'});
    return res.end(source);
  }
  let relative = pathname === '/' ? '/index.html' : pathname === '/public/schedule.js' ? '/schedule.js' : pathname;
  if (relative.includes('\0')) {
    return sendJson(res, 400, { error: 'Bad path.' });
  }
  const filePath = path.resolve(PUBLIC_DIR, `.${relative}`);
  if (!filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    return sendJson(res, 403, { error: 'Forbidden.' });
  }
  if (!existsSync(filePath)) {
    return sendJson(res, 404, { error: 'Not found.' });
  }

  const ext = path.extname(filePath).toLowerCase();
  const body = await readFile(filePath);
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': 'no-cache',
  });
  res.end(body);
}

const server = createServer(async (req, res) => {
  try {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:");
    const viaTunnel = tunnel && req.headers.host === tunnel.host;
    if (remote || viaTunnel) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const url = new URL(req.url, 'http://localhost');
    if (!remote && !viaTunnel && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host || '')) {
      return sendJson(res, 403, {error:'Invalid local host.'});
    }
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      await serveStatic(req, res, url.pathname);
    }
  } catch (error) {
    if (error instanceof AppError) {
      return sendJson(res, error.status, {
        error: error.message,
        code: error.code,
        details: error.details,
      });
    }
    console.error('Request failed:', error.name);
    return sendJson(res, 500, { error: 'Something went wrong on the server.' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Khaata is running at http://${HOST}:${PORT}`);
  console.log(mode === 'neon' ? 'Storage: Neon primary' : 'Storage: ' + mode);
  cloudSync?.start();
});
server.on('close', () => { void cloudSync?.stop(); });

export { server };
