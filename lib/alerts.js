import { createHash } from 'node:crypto';
import {
  AppError,
  activeCategories,
  addTransaction,
  budgetPeriodOf,
  categoryType,
  deleteTransaction,
  findCategory,
  isValidDate,
  isoNow,
  reversePayment,
  settleBill,
  todayString,
  uid,
} from './domain.js';
import { paymentTotal, replayBudgets } from './budget.js';

const MAX_AMOUNT_PAISE = 100_000_000_00; // ₹10 crore sanity ceiling
const MAX_REVIEWED_ALERTS = 100;
const REVIEWED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SEEN_IDS = 1000;
const MAX_LEARNED_RULES = 200;

const TX_TYPE_MAP = {
  expense: { kind: 'expense', direction: 'out' },
  income: { kind: 'income', direction: 'in' },
  transfer: { kind: 'transfer', direction: 'out' },
  refund: { kind: 'expense', direction: 'in' },
  withdraw: { kind: 'transfer', direction: 'in' },
};

const GENERIC_DESCRIPTIONS = new Set([
  'bank alert',
  'bank debit',
  'bank credit',
  'cbi debit',
  'cbi credit',
  'upi debit',
  'upi credit',
  'upi payment',
  'imps debit',
  'imps credit',
  'neft debit',
  'neft credit',
  'atm withdrawal',
  'pos debit',
]);

const KEYWORD_CATEGORY_RULES = [
  [/\b(swiggy|zomato|restaurant|cafe|coffee|dominos|pizza|netflix|spotify|google\s+play|hotstar|prime\s+video|youtube)\b/i, 'fun'],
  [/\b(bigbasket|blinkit|zepto|dmart|grocer|supermarket|instamart)\b/i, 'groceries'],
  [/\b(uber|ola|rapido|metro|fuel|petrol|diesel|fastag|parking|railrestro|irctc)\b/i, 'transport'],
  [/\b(rent|landlord|housing)\b/i, 'rent'],
  [/\b(emi|loan|credit card)\b/i, 'loan'],
  [/\b(myntra|ajio|zara|h&m|uniqlo|clothes|fashion)\b/i, 'clothes'],
  [/\b(amazon|flipkart|croma|reliance digital|electronics)\b/i, 'electronics'],
  [/\b(sip|mutual fund|zerodha|groww|upstox|invest|nps|ppf)\b/i, 'invest'],
];

const KEYWORD_TYPE_RULES = [
  [/\b(sip|mutual fund|zerodha|groww|upstox|invest|nps|ppf)\b/i, 'investment'],
  [/\b(emi|loan|credit card)\b/i, 'loan'],
  [/\b(rent|landlord|housing)\b/i, 'bill'],
  [/\b(emergency|savings)\b/i, 'saving'],
];

const OTP_OR_SECRET_RE =
  /\b(otp|one[\s-]?time\s*password|passcode|mpin|upi\s*pin|atm\s*pin|cvv|secret\s*code|verification\s*code|login\s*code|do\s+not\s+share)\b/i;
const MANDATE_NOTICE_RE =
  /\b(upcoming\s+mandate|mandate\s+is\s+set|will\s+be\s+(?:dr|debited)|auto[-\s]?debit\s+reminder|pre[-\s]?debit\s+notif|if\s+mandate\s+is\s+paused|mandate\s+(?:created|modified|paused|revoked|cancelled))\b/i;
const COLLECT_REQUEST_RE =
  /\b(has\s+requested\s+(?:rs\.?|inr|₹)|collect\s+request|approve\s+(?:the\s+)?request|payment\s+request)\b/i;
const FAILED_PAYMENT_RE =
  /\b(failed|declined|unsuccessful|rejected|insufficient\s+(?:bal|balance|funds)|could\s+not\s+be\s+processed|not\s+completed|timed\s*out|unable\s+to\s+process)\b/i;
const REFUND_HINT_RE = /\b(refund|refunded|cashback|reversal|reversed|chargeback)\b/i;
const FAILED_REFUND_RE = /\b(refund\s+failed|reversal\s+failed)\b/i;

function parseRupees(value) {
  if (typeof value === 'number') return value;
  if (value === null || value === undefined || value === '') return NaN;
  return Number(String(value).replace(/[₹,\s]/g, ''));
}

function cleanText(value, maxLen) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function maskSensitiveNumbers(text) {
  return cleanText(text, 220).replace(/\b\d{13,19}\b/g, (m) => `XXXX${m.slice(-4)}`);
}

export function normalizeRuleKey(description) {
  const cleaned = cleanText(description, 120)
    .toLowerCase()
    .replace(/^(?:upi|imps|neft|rtgs)\s+(?:from|to|via)\s+/i, '')
    .replace(/^(?:paid\s+to|payment\s+to|received\s+from|refund\s+from)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 3 || GENERIC_DESCRIPTIONS.has(cleaned)) return null;
  if (/^\d+$/.test(cleaned)) return null;
  return cleaned.slice(0, 80);
}

function isGenericAlertDescription(description) {
  const cleaned = cleanText(description, 120).toLowerCase();
  return !cleaned || GENERIC_DESCRIPTIONS.has(cleaned);
}

export function ignoredAlertReason(text, direction = null) {
  const sample = String(text ?? '');
  if (!sample.trim()) return null;
  if (OTP_OR_SECRET_RE.test(sample)) return 'otp_or_secret';
  if (MANDATE_NOTICE_RE.test(sample)) return 'mandate_notice';
  if (COLLECT_REQUEST_RE.test(sample)) return 'collect_request';
  if (FAILED_PAYMENT_RE.test(sample)) {
    const isReversalCredit =
      direction === 'in' && REFUND_HINT_RE.test(sample) && !FAILED_REFUND_RE.test(sample);
    if (!isReversalCredit) return 'failed_payment';
  }
  return null;
}

function istDateFromMs(ms) {
  const date = new Date(Number.isFinite(ms) ? ms : Date.now());
  return date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' });
}

function parseSmsDate(raw, fallbackDate) {
  if (!raw) return fallbackDate;
  const s = String(raw).trim();
  let y, m, d;
  if (/^\d{8}$/.test(s)) {
    // CBI credit format: DDMMYYYY (e.g. 16122026)
    d = s.slice(0, 2);
    m = s.slice(2, 4);
    y = s.slice(4, 8);
  } else {
    const match = s.match(/^(\d{2})[-/](\d{2})[-/](\d{2,4})$/);
    if (!match) return fallbackDate;
    d = match[1];
    m = match[2];
    y = match[3].length === 2 ? `20${match[3]}` : match[3];
  }
  const iso = `${y}-${m}-${d}`;
  if (!isValidDate(iso) || iso > todayString()) return fallbackDate;
  return iso;
}

/**
 * Parses Central Bank of India (CBI) transaction SMS messages.
 * Returns null if the SMS is not a real CBI transaction (e.g. SBI, OTP,
 * upcoming mandate pre-debit notice, failed payment, or wrong account tail).
 */
export function parseCbiSms(body, { sender = '', receivedAtMs = Date.now(), accountTail = '' } = {}) {
  const text = cleanText(body, 600);
  if (!text) return null;

  const senderUpper = String(sender || '').toUpperCase();
  const senderLooksCbi = /(?:CENTBK|CBOI|CBIN)/.test(senderUpper);
  const bodyLooksCbi = /(?:-CBoI\b|Central Bank of India)/i.test(text);
  if (senderUpper && !senderLooksCbi && !bodyLooksCbi) return null;
  if (!senderUpper && !bodyLooksCbi) return null;

  // Reject explicit SBI markers defensively.
  if (/\bSBI\b|SBIINB|CBSSBI|State Bank of India/i.test(`${senderUpper} ${text}`)) return null;

  const isDebit = /\b(?:debited|withdrawn)\b/i.test(text);
  const isCredit = /\bcredited\b/i.test(text);
  if (isDebit === isCredit) return null; // Must be unambiguously one direction
  const direction = isDebit ? 'out' : 'in';

  if (ignoredAlertReason(text, direction)) return null;

  const accountMatch = text.match(/\bA\/c\s*(?:No\.?\s*)?([0-9Xx*]*\d{4})\b/i);
  const extractedTail = accountMatch ? accountMatch[1].slice(-4) : null;
  const expectedTail = String(accountTail || '').replace(/\D/g, '').slice(-4);
  if (expectedTail && extractedTail !== expectedTail) return null;

  const amountMatch =
    text.match(
      /\b(?:debited|credited|withdrawn)\s*(?:by|with|for|of)?\s*(?:Rs\.?|INR|₹)\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
    ) ||
    text.match(
      /(?:Rs\.?|INR|₹)\s*([0-9,]+(?:\.[0-9]{1,2})?)\s+(?:has\s+been\s+|is\s+)?(?:debited|credited|withdrawn)\b/i
    );
  if (!amountMatch) return null;
  const amount = parseRupees(amountMatch[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const refMatch = text.match(
    /\b(?:Ref(?:erence|\.)?(?:\s*No\.?)?|UTR(?:\s*No\.?)?|RRN)[:\s.-]*([A-Za-z0-9]{6,32})\b/i
  );
  const reference = refMatch ? refMatch[1].replace(/[.,]+$/, '') : null;

  const balMatch = text.match(
    /\b(?:Total\s+Bal|Clr\s+Bal|Avl\s+Bal|Avail\s+Bal|Bal)[:\s]*(?:Rs\.?|INR|₹)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
  );
  const balance = balMatch ? parseRupees(balMatch[1]) : null;

  const fallbackDate = istDateFromMs(receivedAtMs);
  const dateMatch = text.match(/\bon\s+(\d{8}|\d{2}[-/]\d{2}[-/]\d{2,4})\b/i);
  const date = parseSmsDate(dateMatch?.[1], fallbackDate);

  const isUpi = /\bUPI\b/i.test(text);
  const isImps = /\bIMPS\b/i.test(text);
  const isNeft = /\bNEFT\b/i.test(text);
  const isAtm = /\bATM\b/i.test(text);

  let party = null;
  if (direction === 'in') {
    const fromMatch = text.match(
      /\bfrom\s+(.+?)(?=\s+(?:via\s+Ref|with\s+Ref|Ref\s*No|Total\s+Bal|Clr\s+Bal|Avl\s+Bal|-CBoI|\.\s*-CBoI|$))/i
    );
    if (fromMatch) party = cleanText(fromMatch[1].replace(/[.\s-]+$/, ''), 80);
  } else {
    const toMatch = text.match(
      /\b(?:to|towards|at)\s+(.+?)(?=\s+(?:via\s+Ref|with\s+Ref|Ref\s*No|Total\s+Bal|Clr\s+Bal|Avl\s+Bal|-CBoI|\.\s*-CBoI|$))/i
    );
    if (toMatch) party = cleanText(toMatch[1].replace(/[.\s-]+$/, ''), 80);
  }

  let description;
  if (party) {
    const prefix = isUpi ? 'UPI' : isImps ? 'IMPS' : isNeft ? 'NEFT' : 'Bank';
    description = `${prefix} ${direction === 'in' ? 'from' : 'to'} ${party}`;
  } else if (isUpi) {
    description = direction === 'in' ? 'UPI credit' : 'UPI debit';
  } else if (isAtm) {
    description = 'ATM withdrawal';
  } else if (isImps) {
    description = direction === 'in' ? 'IMPS credit' : 'IMPS debit';
  } else if (isNeft) {
    description = direction === 'in' ? 'NEFT credit' : 'NEFT debit';
  } else {
    description = direction === 'in' ? 'Bank credit' : 'Bank debit';
  }

  const externalId = reference
    ? `cbi:${direction}:${reference}`
    : `cbi:hash:${createHash('sha256')
        .update(
          [
            extractedTail || 'cbi',
            direction,
            Math.round(amount * 100),
            date,
            Math.floor((Number.isFinite(receivedAtMs) ? receivedAtMs : Date.now()) / 60000),
            balance == null ? '' : Math.round(balance * 100),
          ].join('|')
        )
        .digest('hex')
        .slice(0, 24)}`;

  return {
    amount,
    direction,
    description: cleanText(description, 120),
    date,
    externalId,
    reference,
    accountTail: extractedTail,
    balance: Number.isFinite(balance) && balance >= 0 ? balance : null,
    source: 'sms',
    rawSnippet: maskSensitiveNumbers(text),
  };
}

function ensureAlertStructures(state) {
  if (!Array.isArray(state.pendingAlerts)) state.pendingAlerts = [];
  if (!Array.isArray(state.alertSeenIds)) state.alertSeenIds = [];
  if (!state.alertRules || typeof state.alertRules !== 'object' || Array.isArray(state.alertRules)) {
    state.alertRules = {};
  }
}

function recordSeenExternalId(state, externalId, seenAt = isoNow()) {
  if (!externalId) return;
  if (!state.alertSeenIds.some((entry) => entry.externalId === externalId)) {
    state.alertSeenIds.push({ externalId, seenAt });
  }
  if (state.alertSeenIds.length > MAX_SEEN_IDS) {
    state.alertSeenIds.splice(0, state.alertSeenIds.length - MAX_SEEN_IDS);
  }
}

export function pruneAlerts(state, nowMs = Date.now()) {
  ensureAlertStructures(state);
  const pending = [];
  const reviewed = [];
  for (const alert of state.pendingAlerts) {
    if (alert.status === 'pending') pending.push(alert);
    else reviewed.push(alert);
  }
  reviewed.sort((a, b) => String(b.reviewedAt || b.receivedAt).localeCompare(String(a.reviewedAt || a.receivedAt)));
  const keptReviewed = [];
  for (const alert of reviewed) {
    const reviewedMs = Date.parse(alert.reviewedAt || alert.receivedAt);
    const expired = Number.isFinite(reviewedMs) && nowMs - reviewedMs > REVIEWED_RETENTION_MS;
    if (!expired && keptReviewed.length < MAX_REVIEWED_ALERTS) {
      keptReviewed.push(alert);
    } else if (alert.externalId) {
      recordSeenExternalId(state, alert.externalId, alert.reviewedAt || alert.receivedAt);
    }
  }
  state.pendingAlerts = [...pending, ...keptReviewed];
}

function activeCompatibleCategory(state, categoryId, kind) {
  if (!categoryId) return null;
  const cat = findCategory(state, categoryId);
  if (!cat || cat.archived) return null;
  const t = categoryType(cat);
  if (kind === 'expense' && !['bill', 'spending'].includes(t)) return null;
  if (kind === 'transfer' && !['saving', 'investment', 'loan'].includes(t)) return null;
  return cat;
}

function suggestClassification(state, { description, direction, requestedKind, requestedCategoryId, requestedCategoryName }) {
  let category = null;
  let kind = requestedKind || (direction === 'in' ? 'income' : 'expense');
  let txType = direction === 'in'
    ? (kind === 'expense' ? 'refund' : kind === 'transfer' ? 'withdraw' : 'income')
    : kind === 'transfer' ? 'transfer' : 'expense';

  if (requestedCategoryId) {
    category = findCategory(state, requestedCategoryId);
    if (category?.archived) category = null;
  } else if (requestedCategoryName) {
    category =
      activeCategories(state).find(
        (c) => c.name.toLowerCase() === String(requestedCategoryName).trim().toLowerCase()
      ) ?? null;
  }

  // If explicit category provided, align kind/txType when caller didn't force kind.
  if (category) {
    const t = categoryType(category);
    if (!requestedKind) {
      if (['saving', 'investment', 'loan'].includes(t)) {
        kind = 'transfer';
        txType = direction === 'in' ? 'withdraw' : 'transfer';
      } else {
        kind = 'expense';
        txType = direction === 'in' ? 'refund' : 'expense';
      }
    }
    if (!activeCompatibleCategory(state, category.id, kind)) {
      category = null;
    }
  }

  // Check learned rules (only for specific counterparty/merchant descriptions).
  const ruleKey = normalizeRuleKey(description);
  if (!category && !requestedKind && ruleKey && state.alertRules?.[ruleKey]) {
    const rule = state.alertRules[ruleKey];
    if (rule.direction === direction) {
      if (rule.kind === 'income' && direction === 'in') {
        kind = 'income';
        txType = 'income';
      } else {
        const learnedCat = activeCompatibleCategory(state, rule.categoryId, rule.kind);
        if (learnedCat) {
          category = learnedCat;
          kind = rule.kind;
          txType =
            kind === 'transfer'
              ? direction === 'in'
                ? 'withdraw'
                : 'transfer'
              : direction === 'in'
                ? 'refund'
                : 'expense';
        }
      }
    }
  }

  // Credit refund hint (never auto-marks salary).
  if (direction === 'in' && !requestedKind && !category && REFUND_HINT_RE.test(description)) {
    kind = 'expense';
    txType = 'refund';
  }

  // Keyword match (ONLY explicit merchant/category matches — never default-dump generic "UPI debit" into Misc).
  if (!category && direction === 'out') {
    for (const [pattern, id] of KEYWORD_CATEGORY_RULES) {
      if (pattern.test(description)) {
        const matched = findCategory(state, id);
        if (matched && !matched.archived) {
          category = matched;
          break;
        }
      }
    }
    if (!category) {
      for (const [pattern, t] of KEYWORD_TYPE_RULES) {
        if (!pattern.test(description)) continue;
        const matched = activeCategories(state).find((c) => categoryType(c) === t);
        if (matched) {
          category = matched;
          break;
        }
      }
    }
    if (category && !requestedKind) {
      const t = categoryType(category);
      if (['saving', 'investment', 'loan'].includes(t)) {
        kind = 'transfer';
        txType = 'transfer';
      } else {
        kind = 'expense';
        txType = 'expense';
      }
    }
    if (category && !activeCompatibleCategory(state, category.id, kind)) {
      category = null;
    }
  }

  if (kind === 'income') {
    category = null;
    txType = 'income';
  }

  return {
    suggestedKind: kind,
    suggestedType: txType,
    suggestedCategoryId: category?.id ?? null,
  };
}

function dayDiff(a, b) {
  const da = Date.parse(`${a}T00:00:00Z`);
  const db = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(da) || !Number.isFinite(db)) return Infinity;
  return Math.round((da - db) / 86_400_000);
}

export function ingestAlert(state, body) {
  if (!body || typeof body !== 'object') {
    throw new AppError('INVALID_INPUT', 'Alert payload must be a JSON object.');
  }

  // Optional raw SMS mode (e.g. from webhook forwarders or Settings test tool).
  let payload = body;
  if (typeof body.rawSms === 'string' && body.rawSms.trim()) {
    const parsed = parseCbiSms(body.rawSms, {
      sender: body.sender || '',
      receivedAtMs: Number(body.receivedAtMs) || Date.now(),
      accountTail: body.accountTail || '',
    });
    if (!parsed) {
      const reason = ignoredAlertReason(body.rawSms) || 'unrecognized_sms';
      return { duplicate: false, ignored: true, reason };
    }
    payload = { ...parsed, ...body, amount: body.amount ?? parsed.amount, direction: body.direction ?? parsed.direction };
  }

  const direction = payload.direction === 'in' || payload.direction === 'out' ? payload.direction : null;
  if (!direction) {
    throw new AppError('INVALID_INPUT', 'direction must be "in" or "out".');
  }

  const description = cleanText(
    payload.description || payload.narration || (direction === 'in' ? 'Bank credit' : 'Bank debit'),
    120
  );
  const rawSnippet = payload.rawSnippet ? maskSensitiveNumbers(payload.rawSnippet) : null;

  // Hard defense-in-depth filter: never accept OTPs, PINs, passwords, mandates, or failed debits.
  const ignoreReason =
    ignoredAlertReason(description, direction) || (rawSnippet ? ignoredAlertReason(rawSnippet, direction) : null);
  if (ignoreReason) {
    return { duplicate: false, ignored: true, reason: ignoreReason };
  }

  const amountRupees = parseRupees(payload.amount);
  if (!Number.isFinite(amountRupees) || amountRupees <= 0) {
    throw new AppError('INVALID_INPUT', 'amount must be a positive number in rupees.');
  }
  const amountPaise = Math.round(amountRupees * 100);
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 1 || amountPaise > MAX_AMOUNT_PAISE) {
    throw new AppError('INVALID_INPUT', 'amount is out of valid range.');
  }

  let date = todayString();
  if (payload.date !== undefined && payload.date !== null && payload.date !== '') {
    if (!isValidDate(payload.date)) {
      throw new AppError('INVALID_DATE', 'date must be a real date in YYYY-MM-DD format.');
    }
    if (payload.date > todayString()) {
      throw new AppError('INVALID_DATE', 'date cannot be in the future.');
    }
    date = payload.date;
  }

  let requestedKind = null;
  if (payload.kind !== undefined && payload.kind !== null && payload.kind !== '') {
    if (!['expense', 'income', 'transfer'].includes(payload.kind)) {
      throw new AppError('INVALID_INPUT', 'kind must be "expense", "income", or "transfer".');
    }
    if (payload.kind === 'income' && direction !== 'in') {
      throw new AppError('INVALID_INPUT', 'Income alerts must have direction "in".');
    }
    requestedKind = payload.kind;
  }

  let reportedBalancePaise = null;
  if (payload.balance !== undefined && payload.balance !== null && payload.balance !== '') {
    const balanceRupees = parseRupees(payload.balance);
    if (!Number.isFinite(balanceRupees) || balanceRupees < 0) {
      throw new AppError('INVALID_INPUT', 'balance must be a non-negative number in rupees.');
    }
    const balPaise = Math.round(balanceRupees * 100);
    if (!Number.isSafeInteger(balPaise) || balPaise > MAX_AMOUNT_PAISE) {
      throw new AppError('INVALID_INPUT', 'balance is out of valid range.');
    }
    reportedBalancePaise = balPaise;
  }

  const externalId = payload.externalId ? cleanText(payload.externalId, 120) : null;
  const reference = payload.reference ? cleanText(payload.reference, 64) : null;
  const accountTailRaw = payload.accountTail ? String(payload.accountTail).replace(/\D/g, '') : '';
  const accountTail = accountTailRaw.length >= 4 ? accountTailRaw.slice(-4) : null;
  const source = ['sms', 'phonepe_pdf', 'webhook'].includes(payload.source) ? payload.source : 'webhook';

  ensureAlertStructures(state);

  // Layer 1-3 deduplication: externalId across ledger, pending/reviewed alerts, and archived seen IDs.
  if (externalId) {
    const existingTx = state.transactions.find((t) => t.externalId === externalId);
    if (existingTx) {
      return { duplicate: true, ignored: false, id: existingTx.id, status: 'confirmed' };
    }
    const existingAlert = state.pendingAlerts.find((a) => a.externalId === externalId);
    if (existingAlert) {
      // If a generic CBI SMS alert is still pending and a PhonePe PDF (or richer alert)
      // brings the real merchant/person name, enrich it in place instead of duplicating!
      if (
        existingAlert.status === 'pending' &&
        isGenericAlertDescription(existingAlert.description) &&
        !isGenericAlertDescription(description)
      ) {
        const enrichedSuggestion = suggestClassification(state, {
          description,
          direction: existingAlert.direction,
          requestedKind,
          requestedCategoryId: payload.categoryId ?? null,
          requestedCategoryName: payload.category ?? null,
        });
        existingAlert.description = description;
        existingAlert.suggestedKind = enrichedSuggestion.suggestedKind;
        existingAlert.suggestedType = enrichedSuggestion.suggestedType;
        if (enrichedSuggestion.suggestedCategoryId) {
          existingAlert.suggestedCategoryId = enrichedSuggestion.suggestedCategoryId;
        }
        if (!existingAlert.reference && reference) existingAlert.reference = reference;
        if (!existingAlert.accountTail && accountTail) existingAlert.accountTail = accountTail;
        if (existingAlert.reportedBalancePaise == null && reportedBalancePaise != null) {
          existingAlert.reportedBalancePaise = reportedBalancePaise;
        }
        return { duplicate: false, enriched: true, ignored: false, id: existingAlert.id, status: 'pending', alert: existingAlert };
      }
      // Reverse case: PhonePe PDF arrived first, and CBI SMS arrives later with Total Bal!
      if (
        existingAlert.status === 'pending' &&
        existingAlert.reportedBalancePaise == null &&
        reportedBalancePaise != null
      ) {
        existingAlert.reportedBalancePaise = reportedBalancePaise;
        return { duplicate: false, enriched: true, ignored: false, id: existingAlert.id, status: 'pending', alert: existingAlert };
      }
      return { duplicate: true, ignored: false, id: existingAlert.id, status: existingAlert.status };
    }
    if (state.alertSeenIds.some((entry) => entry.externalId === externalId)) {
      return { duplicate: true, ignored: false, id: null, status: 'archived' };
    }
  } else {
    // Layer 4 deduplication when no externalId is supplied: same tuple within 5 minutes.
    const now = Date.now();
    const recentAlert = [...state.pendingAlerts].reverse().find((a) => {
      if (a.date !== date || a.amountPaise !== amountPaise || a.direction !== direction || a.description !== description) {
        return false;
      }
      const age = now - Date.parse(a.receivedAt);
      return Number.isFinite(age) && age >= 0 && age < 5 * 60 * 1000;
    });
    if (recentAlert) {
      return { duplicate: true, ignored: false, id: recentAlert.id, status: recentAlert.status };
    }
    const recentTx = [...state.transactions].reverse().find((t) => {
      if (t.source !== 'alert' || t.date !== date) return false;
      if (t.amountPaise !== amountPaise || t.direction !== direction || t.description !== description) {
        return false;
      }
      const age = now - Date.parse(t.createdAt);
      return Number.isFinite(age) && age >= 0 && age < 5 * 60 * 1000;
    });
    if (recentTx) {
      return { duplicate: true, ignored: false, id: recentTx.id, status: 'confirmed' };
    }
  }

  const suggestion = suggestClassification(state, {
    description,
    direction,
    requestedKind,
    requestedCategoryId: payload.categoryId ?? null,
    requestedCategoryName: payload.category ?? null,
  });

  const receivedMs = typeof payload.receivedAt === 'string' ? Date.parse(payload.receivedAt) : NaN;
  const receivedAt =
    Number.isFinite(receivedMs) && receivedMs <= Date.now() + 60_000
      ? new Date(receivedMs).toISOString()
      : isoNow();

  const alert = {
    id: uid('al'),
    status: 'pending',
    direction,
    amountPaise,
    date,
    description,
    suggestedKind: suggestion.suggestedKind,
    suggestedType: suggestion.suggestedType,
    suggestedCategoryId: suggestion.suggestedCategoryId,
    externalId,
    reference,
    accountTail,
    reportedBalancePaise,
    source,
    rawSnippet,
    receivedAt,
    reviewedAt: null,
    transactionId: null,
    confirmedSummary: null,
    dismissReason: null,
  };

  state.pendingAlerts.push(alert);
  pruneAlerts(state);

  return { duplicate: false, ignored: false, id: alert.id, status: 'pending', alert };
}

function saveLearnedRule(state, rawDescription, tx) {
  const key = normalizeRuleKey(rawDescription);
  if (!key) return;
  if (!tx.categoryId && tx.kind !== 'income') return;
  ensureAlertStructures(state);
  state.alertRules[key] = {
    kind: tx.kind,
    direction: tx.direction,
    categoryId: tx.categoryId ?? null,
    updatedAt: isoNow(),
  };
  const keys = Object.keys(state.alertRules);
  if (keys.length > MAX_LEARNED_RULES) {
    keys.sort((a, b) => String(state.alertRules[a].updatedAt || '').localeCompare(String(state.alertRules[b].updatedAt || '')));
    for (const stale of keys.slice(0, keys.length - MAX_LEARNED_RULES)) {
      delete state.alertRules[stale];
    }
  }
}

export function confirmAlert(state, alertId, input = {}) {
  ensureAlertStructures(state);
  const alert = state.pendingAlerts.find((a) => a.id === alertId);
  if (!alert) throw new AppError('NOT_FOUND', 'Bank alert not found.', 404);
  if (alert.status !== 'pending') {
    throw new AppError('ALREADY_REVIEWED', 'This alert has already been reviewed.', 409);
  }

  if (alert.externalId && state.transactions.some((t) => t.externalId === alert.externalId)) {
    throw new AppError('DUPLICATE', 'This bank alert is already recorded in your ledger. You can dismiss it.', 409);
  }

  let transaction;
  let settledBillBackup = undefined;

  if (input.reverseTransactionId) {
    if (alert.direction !== 'in') {
      throw new AppError('INVALID_INPUT', 'Only incoming alerts can reverse an outgoing payment.');
    }
    const target = state.transactions.find((t) => t.id === input.reverseTransactionId);
    if (!target) throw new AppError('NOT_FOUND', 'Payment to reverse was not found.', 404);
    const amountPaise = input.amountPaise ?? alert.amountPaise;
    transaction = reversePayment(state, target.id, amountPaise, alert.date);
    if (alert.externalId) transaction.externalId = alert.externalId;
    transaction.source = 'alert';
    if (input.description && cleanText(input.description, 120)) {
      transaction.description = cleanText(input.description, 120);
    }
    const notes =
      input.notes !== undefined
        ? cleanText(input.notes, 300)
        : alert.reference
          ? `UPI Ref ${alert.reference}`
          : '';
    if (notes) transaction.notes = notes;
  } else {
    let mapping;
    if (input.txType && TX_TYPE_MAP[input.txType]) {
      mapping = TX_TYPE_MAP[input.txType];
    } else {
      const kind = input.kind ?? alert.suggestedKind ?? (alert.direction === 'in' ? 'income' : 'expense');
      const direction = input.direction ?? alert.direction;
      mapping = { kind, direction };
    }

    if (mapping.direction !== alert.direction || !['income','expense','transfer'].includes(mapping.kind))
      throw new AppError('INVALID_INPUT','Choose a transaction matching the bank alert direction.');
    const amountPaise = input.amountPaise ?? alert.amountPaise;
    const description =
      input.description !== undefined ? String(input.description).trim() : alert.description;
    const date = input.date ?? alert.date;
    const categoryId =
      mapping.kind === 'income'
        ? null
        : input.categoryId !== undefined
          ? input.categoryId
          : alert.suggestedCategoryId;
    const notes =
      input.notes !== undefined
        ? String(input.notes).trim()
        : alert.reference
          ? `UPI Ref ${alert.reference}`
          : '';

    const txInput = {
      date,
      description,
      amountPaise,
      direction: mapping.direction,
      kind: mapping.kind,
      categoryId,
      notes,
      source: 'alert',
      externalId: alert.externalId,
      ...(input.budgetPeriod ? { budgetPeriod: input.budgetPeriod } : {}),
      ...(input.periodPinned === true ? { periodPinned: true } : {}),
      ...(input.salaryPeriod != null ? { salaryPeriod: input.salaryPeriod } : {}),
    };

    transaction = addTransaction(state, txInput);

    if (input.settleBill === true && transaction.direction === 'out') {
      const category = findCategory(state, transaction.categoryId);
      if (category && ['bill', 'loan'].includes(categoryType(category))) {
        const period = transaction.budgetPeriod || transaction.date.slice(0, 7);
        const existingOverride = (state.billOverrides || []).find(
          (b) => b.categoryId === category.id && b.period === period
        );
        settledBillBackup = {
          categoryId: category.id,
          period,
          previous: existingOverride ? structuredClone(existingOverride) : null,
        };
        settledBillBackup.applied = structuredClone(settleBill(state, category.id, {
          period,
          settled: input.settleBill,
          amountPaise: input.settleBill ? Math.max(0, paymentTotal(state, category.id, period)) : undefined,
        }));
        transaction.paymentOverride = {previous:settledBillBackup.previous,applied:settledBillBackup.applied};
      }
    }
  }

  alert.reviewKey = input.reviewKey || null;
  alert.status = 'confirmed';
  alert.reviewedAt = isoNow();
  alert.transactionId = transaction.id;
  alert.dismissReason = null;
  alert.settledBillBackup = settledBillBackup ?? null;
  alert.confirmedSummary = {
    description: transaction.description,
    amountPaise: transaction.amountPaise,
    direction: transaction.direction,
    kind: transaction.kind,
    categoryId: transaction.categoryId ?? null,
    date: transaction.date,
    startsCycle: Boolean(transaction.startsCycle),
  };

  if (!input.reverseTransactionId) {
    const key = normalizeRuleKey(alert.description);
    const previous = key && state.alertRules[key];
    saveLearnedRule(state, alert.description, transaction);
    if (key && state.alertRules[key] !== previous)
      alert.ruleBackup = {key, previous:previous || null, updatedAt:state.alertRules[key].updatedAt};
  }
  pruneAlerts(state);
  return { alert, transaction };
}

export function dismissAlert(state, alertId, { reason = '', reviewKey = null } = {}) {
  ensureAlertStructures(state);
  const alert = state.pendingAlerts.find((a) => a.id === alertId);
  if (!alert) throw new AppError('NOT_FOUND', 'Bank alert not found.', 404);
  if (alert.status !== 'pending') {
    throw new AppError('ALREADY_REVIEWED', 'This alert has already been reviewed.', 409);
  }
  alert.reviewKey = reviewKey;
  alert.status = 'dismissed';
  alert.reviewedAt = isoNow();
  alert.dismissReason = cleanText(reason, 80) || null;
  alert.transactionId = null;
  alert.confirmedSummary = null;
  alert.settledBillBackup = null;
  pruneAlerts(state);
  return { alert };
}

export function undoAlert(state, alertId, {expectedReview} = {}) {
  ensureAlertStructures(state);
  const alert = state.pendingAlerts.find((a) => a.id === alertId);
  if (!alert) throw new AppError('NOT_FOUND', 'Bank alert not found.', 404);
  if (alert.status === 'pending') {
    throw new AppError('NOT_REVIEWED', 'This alert is already waiting for confirmation.', 409);
  }

  if (expectedReview && expectedReview !== (alert.reviewKey || alert.reviewedAt))
    throw new AppError('REVIEW_CHANGED','This review changed on another device. Check the entry in Activity.');
  let deletedTransaction = null;
  if (alert.status === 'confirmed' && alert.transactionId) {
    const existing = state.transactions.find((t) => t.id === alert.transactionId);
    if (existing) {
      if (existing.updatedAt) throw new AppError('EDITED_ENTRY','This entry was edited. Review it in Activity before undoing.');
      if (alert.settledBillBackup?.applied) {
        const {categoryId,period,applied}=alert.settledBillBackup;
        const now=state.billOverrides?.find(b=>b.categoryId===categoryId && b.period===period);
        if (!now || Object.keys(applied).some(k=>now[k]!==applied[k]))
          throw new AppError('EDITED_BILL','The bill changed after this alert. Review the payment in Activity.');
      }
      deletedTransaction = deleteTransaction(state, existing.id);
      if (alert.settledBillBackup && !existing.paymentOverride) {
        const { categoryId, period, previous } = alert.settledBillBackup;
        state.billOverrides ||= [];
        const idx = state.billOverrides.findIndex((b) => b.categoryId === categoryId && b.period === period);
        if (previous) {
          if (idx >= 0) state.billOverrides[idx] = structuredClone(previous);
          else state.billOverrides.push(structuredClone(previous));
        } else if (idx >= 0) {
          state.billOverrides.splice(idx, 1);
        }
        replayBudgets(state);
      }
    }
  }

  const rule = alert.ruleBackup;
  if (rule && state.alertRules[rule.key]?.updatedAt === rule.updatedAt) {
    if (rule.previous) state.alertRules[rule.key] = rule.previous;
    else delete state.alertRules[rule.key];
  }
  delete alert.ruleBackup;
  delete alert.reviewKey;
  alert.status = 'pending';
  alert.reviewedAt = null;
  alert.transactionId = null;
  alert.confirmedSummary = null;
  alert.dismissReason = null;
  alert.settledBillBackup = null;

  return {
    alert,
    transactionDeleted: Boolean(deletedTransaction),
    startsCycle: Boolean(deletedTransaction?.startsCycle),
  };
}

export function deriveAlerts(state) {
  const rawAlerts = Array.isArray(state.pendingAlerts) ? state.pendingAlerts : [];
  const txs = Array.isArray(state.transactions) ? state.transactions : [];

  const pending = rawAlerts
    .filter((a) => a.status === 'pending')
    .sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)))
    .map((alert) => {
      const possibleDuplicates = txs
        .filter(
          (t) =>
            t.amountPaise === alert.amountPaise &&
            t.direction === alert.direction &&
            Math.abs(dayDiff(t.date, alert.date)) <= 1
        )
        .sort((a, b) => Number(b.source === 'manual') - Number(a.source === 'manual') || b.date.localeCompare(a.date))
        .slice(0, 3)
        .map((t) => ({
          id: t.id,
          date: t.date,
          description: t.description,
          categoryId: t.categoryId ?? null,
          source: t.source || 'manual',
          kind: t.kind,
        }));

      const peer = rawAlerts.find(a => a !== alert && a.status === 'pending' && a.amountPaise === alert.amountPaise &&
        a.direction === alert.direction && Math.abs(dayDiff(a.date,alert.date)) <= 1 &&
        !(a.reference && alert.reference && a.reference !== alert.reference));
      if (peer) possibleDuplicates.push({id:peer.id,date:peer.date,description:peer.description,source:'pending'});
      const reversiblePayments =
        alert.direction === 'in'
          ? txs
              .filter((t) => {
                if (t.direction !== 'out' || !t.categoryId || t.reversalOf) return false;
                if (t.kind !== 'transfer' && t.kind !== 'expense') return false;
                const diff = dayDiff(alert.date, t.date);
                if (diff < 0 || diff > 14) return false;
                const reversed = txs
                  .filter((r) => r.reversalOf === t.id)
                  .reduce((n, r) => n + r.amountPaise, 0);
                return t.amountPaise - reversed >= alert.amountPaise;
              })
              .sort((a, b) => Number(b.amountPaise === alert.amountPaise) - Number(a.amountPaise === alert.amountPaise) || b.date.localeCompare(a.date))
              .slice(0, 3)
              .map((t) => ({
                id: t.id,
                date: t.date,
                description: t.description,
                amountPaise: t.amountPaise,
                categoryId: t.categoryId,
                kind: t.kind,
              }))
          : [];

      const suggestedCategory = alert.suggestedCategoryId
        ? activeCompatibleCategory(state, alert.suggestedCategoryId, alert.suggestedKind)
        : null;

      return {
        ...alert,
        suggestedType: alert.direction === 'in' && alert.suggestedKind === 'transfer' ? 'withdraw' :
          alert.direction === 'in' && alert.suggestedKind === 'expense' ? 'refund' : alert.suggestedType,
        suggestedCategoryId: suggestedCategory?.id ?? null,
        possibleDuplicates,
        reversiblePayments,
      };
    });

  const reviewed = rawAlerts
    .filter((a) => a.status !== 'pending')
    .sort((a, b) => String(b.reviewedAt || b.receivedAt).localeCompare(String(a.reviewedAt || a.receivedAt)))
    .slice(0, MAX_REVIEWED_ALERTS)
    .map((alert) => ({
      ...alert,
      transactionExists: Boolean(alert.transactionId && txs.some((t) => t.id === alert.transactionId)),
    }));

  return {
    pending,
    reviewed,
    pendingCount: pending.length,
    pendingTotalOutPaise: pending
      .filter((a) => a.direction === 'out')
      .reduce((n, a) => n + a.amountPaise, 0),
    pendingTotalInPaise: pending
      .filter((a) => a.direction === 'in')
      .reduce((n, a) => n + a.amountPaise, 0),
  };
}

export function previewStatementImport(state, parsed, { accountTail = '', fromDate = '' } = {}) {
  const filterTail = String(accountTail || '').replace(/\D/g, '').slice(-4);
  const validFromDate = isValidDate(fromDate) ? fromDate : '';
  const openingDate = state.settings?.openingDate || '';
  const historyStartsAt = state.historyStartsAt || '';
  const minAllowedDate = [openingDate, historyStartsAt].filter(Boolean).sort().at(-1) || '';

  const txs = Array.isArray(state.transactions) ? state.transactions : [];
  const alerts = Array.isArray(state.pendingAlerts) ? state.pendingAlerts : [];
  const seenIds = new Set((Array.isArray(state.alertSeenIds) ? state.alertSeenIds : []).map((e) => e.externalId));
  const txByExternalId = new Map(txs.filter((t) => t.externalId).map((t) => [t.externalId, t]));
  const alertByExternalId = new Map(alerts.filter((a) => a.externalId).map((a) => [a.externalId, a]));

  const seenInFile = new Set();
  const candidates = [];
  const enrichments = [];
  const counts = {
    newCount: 0,
    enrichCount: 0,
    alreadyRecorded: 0,
    alreadyPending: 0,
    skippedOtherAccount: 0,
    skippedBeforeOpening: 0,
    skippedBeforeFromDate: 0,
    skippedDuplicateInFile: 0,
    skippedFailed: parsed.skippedFailed || 0,
    skippedFuture: parsed.skippedFuture || 0,
    unparsedCount: parsed.unparsedRows?.length || 0,
  };

  for (const row of parsed.transactions || []) {
    if (row.externalId) {
      if (seenInFile.has(row.externalId)) {
        counts.skippedDuplicateInFile++;
        continue;
      }
      seenInFile.add(row.externalId);
    }

    if (filterTail && row.accountTail !== filterTail) {
      counts.skippedOtherAccount++;
      continue;
    }

    if (minAllowedDate && row.date < minAllowedDate) {
      counts.skippedBeforeOpening++;
      continue;
    }

    if (validFromDate && row.date < validFromDate) {
      counts.skippedBeforeFromDate++;
      continue;
    }

    if (row.externalId) {
      if (txByExternalId.has(row.externalId) || seenIds.has(row.externalId)) {
        counts.alreadyRecorded++;
        continue;
      }
      const existingAlert = alertByExternalId.get(row.externalId);
      if (existingAlert) {
        if (existingAlert.status !== 'pending') {
          counts.alreadyRecorded++;
          continue;
        }
        if (isGenericAlertDescription(existingAlert.description) && !isGenericAlertDescription(row.description)) {
          counts.enrichCount++;
          enrichments.push({
            ...row,
            existingAlertId: existingAlert.id,
            existingDescription: existingAlert.description,
          });
          continue;
        }
        counts.alreadyPending++;
        continue;
      }
    }

    const possibleDuplicates = txs
      .filter(
        (t) =>
          t.amountPaise === row.amountPaise &&
          t.direction === row.direction &&
          Math.abs(dayDiff(t.date, row.date)) <= 1
      )
      .sort((a, b) => Number(b.source === 'manual') - Number(a.source === 'manual') || b.date.localeCompare(a.date))
      .slice(0, 2)
      .map((t) => ({
        id: t.id,
        date: t.date,
        description: t.description,
        categoryId: t.categoryId ?? null,
        source: t.source || 'manual',
      }));

    const suggestion = suggestClassification(state, {
      description: row.description,
      direction: row.direction,
      requestedKind: null,
      requestedCategoryId: null,
      requestedCategoryName: null,
    });

    counts.newCount++;
    candidates.push({
      ...row,
      suggestedKind: suggestion.suggestedKind,
      suggestedType: suggestion.suggestedType,
      suggestedCategoryId: suggestion.suggestedCategoryId,
      possibleDuplicates,
      selectedByDefault: possibleDuplicates.length === 0,
    });
  }

  return {
    pageCount: parsed.pageCount || 0,
    statementRange: parsed.statementRange || null,
    totalParsed: parsed.transactions?.length || 0,
    minAllowedDate: minAllowedDate || null,
    accountTail: filterTail || null,
    fromDate: validFromDate || null,
    counts,
    unparsedRows: (parsed.unparsedRows || []).slice(0, 10),
    candidates,
    enrichments,
  };
}

export function commitAlertBatch(state, items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError('INVALID_INPUT', 'Select at least one transaction to add to Pending.');
  }
  if (items.length > 500) {
    throw new AppError('INVALID_INPUT', 'Import at most 500 transactions at a time.');
  }
  let added = 0;
  let enriched = 0;
  let duplicates = 0;
  let ignored = 0;

  for (const item of items) {
    const res = ingestAlert(state, item);
    if (res.ignored) ignored++;
    else if (res.duplicate) duplicates++;
    else if (res.enriched) enriched++;
    else added++;
  }

  return { added, enriched, duplicates, ignored };
}

export function confirmReadyAlerts(state, alertIds, reviewKey = null) {
  if (!Array.isArray(alertIds) || alertIds.length === 0) {
    throw new AppError('INVALID_INPUT', 'No categorized alerts are ready to confirm.');
  }
  if (alertIds.length > 100) {
    throw new AppError('INVALID_INPUT', 'Confirm at most 100 alerts at a time.');
  }
  const derived = deriveAlerts(state);
  const readyById = new Map(
    derived.pending
      .filter((a) => a.suggestedCategoryId && (!a.possibleDuplicates || a.possibleDuplicates.length === 0))
      .map((a) => [a.id, a])
  );

  const confirmedIds = [];
  const transactions = [];
  for (const id of [...new Set(alertIds)]) {
    const item = readyById.get(id);
    if (!item) continue;
    const { transaction } = confirmAlert(state, item.id, {
      reviewKey,
      txType: item.suggestedType,
      categoryId: item.suggestedCategoryId,
      description: item.description,
    });
    confirmedIds.push(item.id);
    transactions.push(transaction);
  }

  if (confirmedIds.length === 0) {
    throw new AppError('INVALID_INPUT', 'No categorized alerts are ready to confirm.');
  }
  return { confirmedIds, count: confirmedIds.length, transactions };
}

export function undoAlertBatch(state, alertIds, expectedReview = null) {
  if (!Array.isArray(alertIds) || alertIds.length === 0) {
    throw new AppError('INVALID_INPUT', 'No alerts provided to undo.');
  }
  let undoneCount = 0;
  let startsCycle = false;
  for (const id of [...new Set(alertIds)].reverse()) {
    const alert = state.pendingAlerts?.find((a) => a.id === id);
    if (!alert || alert.status === 'pending' || (expectedReview && alert.reviewKey !== expectedReview)) continue;
    const res = undoAlert(state, id, {expectedReview});
    undoneCount++;
    if (res.startsCycle) startsCycle = true;
  }
  if (undoneCount === 0) {
    throw new AppError('NOT_REVIEWED', 'Those alerts are already back in Waiting.', 409);
  }
  return { undoneCount, startsCycle };
}

export function validateAlertsState(data) {
  const validTimestamp = (t) => typeof t === 'string' && !Number.isNaN(Date.parse(t));
  if (data.pendingAlerts != null) {
    if (!Array.isArray(data.pendingAlerts)) {
      throw new AppError('INVALID_BACKUP', 'Pending bank alerts must be a list.', 400);
    }
    const ids = new Set();
    for (const alert of data.pendingAlerts) {
      if (
        !alert ||
        typeof alert.id !== 'string' ||
        ids.has(alert.id) ||
        !['pending', 'confirmed', 'dismissed'].includes(alert.status) ||
        !['in', 'out'].includes(alert.direction) ||
        !Number.isSafeInteger(alert.amountPaise) ||
        alert.amountPaise < 1 ||
        !isValidDate(alert.date) ||
        typeof alert.description !== 'string' ||
        !validTimestamp(alert.receivedAt) ||
        (alert.reviewedAt != null && !validTimestamp(alert.reviewedAt)) ||
        (alert.reportedBalancePaise != null &&
          (!Number.isSafeInteger(alert.reportedBalancePaise) || alert.reportedBalancePaise < 0)) ||
        (alert.externalId != null && typeof alert.externalId !== 'string') ||
        (alert.transactionId != null && typeof alert.transactionId !== 'string')
      ) {
        throw new AppError('INVALID_BACKUP', 'The backup contains an invalid bank alert.', 400);
      }
      ids.add(alert.id);
    }
  }
  if (data.alertSeenIds != null) {
    if (
      !Array.isArray(data.alertSeenIds) ||
      data.alertSeenIds.some(
        (entry) => !entry || typeof entry.externalId !== 'string' || !entry.externalId || !validTimestamp(entry.seenAt)
      )
    ) {
      throw new AppError('INVALID_BACKUP', 'Alert deduplication history is invalid.', 400);
    }
  }
  if (data.alertRules != null) {
    if (typeof data.alertRules !== 'object' || Array.isArray(data.alertRules)) {
      throw new AppError('INVALID_BACKUP', 'Alert categorization rules are invalid.', 400);
    }
    for (const rule of Object.values(data.alertRules)) {
      if (
        !rule ||
        !['expense', 'income', 'transfer'].includes(rule.kind) ||
        !['in', 'out'].includes(rule.direction) ||
        (rule.categoryId != null && typeof rule.categoryId !== 'string')
      ) {
        throw new AppError('INVALID_BACKUP', 'An alert categorization rule is invalid.', 400);
      }
    }
  }
}
