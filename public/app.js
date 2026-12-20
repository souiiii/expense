import {clientState as calculateLedger, restorePaymentOverride} from '../lib/domain.js';
import {splitUnits, paymentPeriodFor, salaryPeriodFor, scheduledAmount, peakFixedPlan, cycleOf, cycleStart, cycleEnd, shiftPeriod} from './schedule.js';

const app = {
  data: null,
  view: location.hash.slice(1) || 'dashboard',
  period: '',
  modal: false,
  busy: false,
  dirty: false,
  search: '',
  filter: 'all',
  bucketFilter: 'all',
  showCommitments: false,
  typeFilter: 'all'
};

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: Math.abs(n || 0) % 100 ? 2 : 0
}).format((n || 0) / 100);
const paise = n => Math.round(Number(n) * 100);
const rupees = n => n == null ? '' : n / 100;
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const calendarMonth = p => new Date(`${p}-01T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const shortDate = d => new Date(`${d}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const cat = id => app.data.categories.find(c => c.id === id);
const active = () => app.data.categories.filter(c => !c.archived);
const type = c => c.type || (c.kind === 'flex' ? 'spending' : 'bill');
const cycleKey = date => cycleOf(date, app.data?.settings);
const currentMonth = () => cycleKey(today());
function monthName(period) {
  const settings = app.data?.settings;
  if (!settings?.paydayCycles) return calendarMonth(period);
  const start = cycleStart(period, settings);
  if (settings.openCycle && cycleStart(shiftPeriod(settings.openCycle), settings) <= today()) {
    if (period === settings.openCycle) return shortDate(start) + ' ' + start.slice(0, 4) + ' – ongoing';
    if (period === shiftPeriod(settings.openCycle)) return calendarMonth(period) + ' · next salary';
  }
  const end = cycleEnd(period, settings);
  const year = start.slice(0, 4) !== end.slice(0, 4) ? ' ' + start.slice(0, 4) : '';
  return `${shortDate(start)}${year} – ${shortDate(end)} ${end.slice(0, 4)}`;
}
const historical = () => app.period < currentMonth();

  const DEFAULT_BUCKET_TYPES = [
  { id: 'bill', name: 'Bills & Utilities', description: 'Rent, electricity, broadband, and fixed monthly bills.', kind: 'fixed', behavior: 'bill', defaultRollover: false, defaultCapPaise: null, defaultDueDay: null, allowSurplus: false, priority: 1, icon: '🏠', color: '#b4643c' },
  { id: 'loan', name: 'Loans & EMIs', description: 'EMIs and fixed monthly repayments to lenders.', kind: 'fixed', behavior: 'loan', defaultRollover: false, defaultCapPaise: null, defaultDueDay: null, allowSurplus: true, priority: 1, icon: '🏦', color: '#7d6a9e' },
  { id: 'saving', name: 'Savings Goals', description: 'Emergency fund and cash reserves kept in your bank.', kind: 'fixed', behavior: 'saving', defaultRollover: true, defaultCapPaise: null, defaultDueDay: null, allowSurplus: true, priority: 3, icon: '🛡️', color: '#3f6b8e' },
  { id: 'investment', name: 'Investments', description: 'SIPs, PPF, stocks, gold, and holdings tracked separately from bank cash.', kind: 'fixed', behavior: 'investment', defaultRollover: true, defaultCapPaise: null, defaultDueDay: null, allowSurplus: true, priority: 4, icon: '📈', color: '#23735f' },
  { id: 'spending', name: 'Everyday Spending', description: 'What is left after fixed commitments, split by percentage.', kind: 'flex', behavior: 'spending', defaultRollover: false, defaultCapPaise: null, defaultDueDay: null, allowSurplus: false, priority: 2, icon: '🛒', color: '#6c8a45' }
];

const bucketTypes = () => app.data?.bucketTypes?.length ? app.data.bucketTypes : DEFAULT_BUCKET_TYPES;
const findBucketType = id => bucketTypes().find(bt => bt.id === id) || DEFAULT_BUCKET_TYPES.find(bt => bt.id === id) || null;
const catBucketTypeId = c => {
  const bts = bucketTypes();
  if (c.bucketTypeId && bts.some(bt => bt.id === c.bucketTypeId)) return c.bucketTypeId;
  const t = type(c);
  if (bts.some(bt => bt.id === t)) return t;
  return bts.find(bt => bt.behavior === t)?.id || t;
};
const catBucketType = c => findBucketType(catBucketTypeId(c)) || { id: type(c), name: type(c), behavior: type(c), kind: c.kind || 'fixed', icon: c.icon || '🏷️', color: c.color || '#23735f' };

const icons = {
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3M12 14v3"/>',
  unlock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0M12 14v3"/>',
  tag: '<path d="M3 3h9l10 10-9 9L3 12z"/><circle cx="8" cy="8" r="1.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  backup: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14a8 3 0 0 0 16 0V5M4 12a8 3 0 0 0 16 0"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  upload: '<path d="M12 15V3M7 8l5-5 5 5M4 16v5h16v-5"/>',
  reset: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  home: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  plan: '<path d="M10 3a9 9 0 1 0 11 11H10zM14 2v8h8a9.4 9.4 0 0 0-8-8Z"/>',
  activity: '<path d="M3 7h17l-4-4M21 17H4l4 4"/>',
  wealth: '<path d="M3 20h18M5 16v-4m6 4V9m6 7v-5M3 9l6-5 5 3 6-5"/>',
  settings: '<path d="M4 7h5m4 0h7M4 17h9m4 0h3"/><circle cx="11" cy="7" r="2.4"/><circle cx="15" cy="17" r="2.4"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9c0-4 6-4 6 0 0 2-3 2-3 4m0 3.5v.1"/>',
  bank: '<path d="M3 9h18L12 3zM6 12v5m6-5v5m6-5v5M3 20h18"/>',
  cart: '<path d="M2 3h3l3 12h11l2-8H6"/><circle cx="9" cy="19" r="1.3"/><circle cx="18" cy="19" r="1.3"/>',
  car: '<path d="M3 17h18v-6l-3-6H6l-3 6zM3 10h18M6 14h2m8 0h2M5 17v2m14-2v2"/>',
  shirt: '<path d="M9 3 2 6l2 6 3-1v10h10V11l3 1 2-6-7-3c0 4-6 4-6 0z"/>',
  laptop: '<rect x="5" y="4" width="14" height="12" rx="1.5"/><path d="m5 16-3 3v1h20v-1l-3-3"/>',
  fun: '<path d="M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4zM14 6v2m0 3v2m0 3v2"/>',
  misc: '<circle cx="6" cy="6" r="3"/><rect x="14" y="3" width="6" height="6" rx="1"/><path d="m6 14 4 6H2zm11 0v6m-3-3h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  up: '<path d="M5 19 19 5M6 5h13v13"/>',
  right: '<path d="m10 6 6 6-6 6"/>',
  arrow: '<path d="M3 12h17m-6-6 6 6-6 6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4m8-4v4M3 10h18"/>',
  flat: '<path d="m3 10 9-8 9 8v11h-7v-7h-4v7H3z"/>',
  shield: '<path d="m12 3 8 3v6q0 6-8 9-8-3-8-9V6zM9 12l2 2 4-4"/>',
  in: '<path d="M5 19 19 5M5 6v13h13"/>',
  trend: '<path d="m2 17 7-7 4 4 8-9M14 5h7v7"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>'
};
const icon = (key, size = 18) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${icons[key]}</svg>`;

const logoMark = `<svg class="brand-mark" aria-hidden="true" viewBox="0 0 40 40" width="36" height="36" fill="none">
  <rect x="6" y="6" width="25" height="31" rx="4" fill="#091d14"/>
  <path d="M27 7.5h7a2.5 2.5 0 0 1 2.5 2.5v3.5A2.5 2.5 0 0 1 34 16h-7V7.5Z" fill="#e54830" stroke="#141714" stroke-width="2" stroke-linejoin="round"/>
  <path d="M27 16h8.5a2.5 2.5 0 0 1 2.5 2.5V22a2.5 2.5 0 0 1-2.5 2.5H27V16Z" fill="#f9ce3e" stroke="#141714" stroke-width="2" stroke-linejoin="round"/>
  <path d="M27 24.5h6.5a2.5 2.5 0 0 1 2.5 2.5v3.5a2.5 2.5 0 0 1-2.5 2.5H27v-8.5Z" fill="#9ce348" stroke="#141714" stroke-width="2" stroke-linejoin="round"/>
  <rect x="3.5" y="3.5" width="25.5" height="32" rx="4" fill="#faf4e4" stroke="#141714" stroke-width="2.2"/>
  <path d="M7.5 3.5H10v32H7.5a4 4 0 0 1-4-4v-24a4 4 0 0 1 4-4Z" fill="#e54830" stroke="#141714" stroke-width="2.2"/>
  <line x1="5.5" y1="11.5" x2="8.2" y2="11.5" stroke="#faf4e4" stroke-width="1.6" stroke-linecap="round"/>
  <line x1="5.5" y1="19.5" x2="8.2" y2="19.5" stroke="#faf4e4" stroke-width="1.6" stroke-linecap="round"/>
  <line x1="5.5" y1="27.5" x2="8.2" y2="27.5" stroke="#faf4e4" stroke-width="1.6" stroke-linecap="round"/>
  <path d="M13.6 11.5h3.5v6.4l5.4-6.4h4.2l-6.1 7.2 6.5 8.8h-4.4l-4.5-6.2-1.1 1.3v4.9h-3.5v-16Z" fill="#133a29"/>
</svg>`;
const brand = () => `<div class="brand">${logoMark}<span class="brand-name">Khaata</span></div>`;
const indexTag = n => `+ ${String(n + 1).padStart(2, '0')}`;
const moneyHtml = n => money(n).replace(/(\.\d{2})$/, '<span class="dec">$1</span>');
function tileMoney(n, signed = false) {
  const text = (signed && n >= 0 ? '+' : '') + money(n);
  return `<span class="tile-money" style="--characters:${text.length}">${text}</span>`;
}
// Keep the saved symbols compatible with existing ledgers and backups.
const bucketIcons = [
  ['🏠', 'flat', 'Home'], ['🏦', 'bank', 'Bank'], ['🛡️', 'shield', 'Savings'],
  ['📈', 'trend', 'Investment'], ['🛒', 'cart', 'Shopping'],
  ['🚌', 'car', 'Transport'], ['👕', 'shirt', 'Clothes'], ['💻', 'laptop', 'Electronics'],
  ['🎬', 'fun', 'Entertainment'], ['🧾', 'misc', 'Miscellaneous'],
  ['🏷️', 'tag', 'Tag'], ['📅', 'calendar', 'Calendar'], ['◷', 'clock', 'Time'],
  ['🔒', 'lock', 'Locked'], ['✓', 'check', 'Check'],
  ['📊', 'wealth', 'Wealth'], ['🥧', 'plan', 'Budget'], ['↓', 'in', 'Income'],
  ['↗', 'up', 'Expense'], ['⇄', 'activity', 'Transfer']
];
const symbols = Object.fromEntries(bucketIcons.map(([value, key]) => [value, key]));
symbols['•'] = 'bank';

function bucketSymbol(value, size = 20) {
  return Object.hasOwn(symbols, value) ? icon(symbols[value], size) : esc(value);
}

function iconField(value, name = 'icon') {
  return `<span class="icon-field">
    <input type="hidden" name="${name}" value="${esc(value)}">
    <button type="button" data-action="choose-icon" aria-haspopup="dialog" aria-label="Choose icon">
      <span>${bucketSymbol(value)}</span>${icon('right', 14)}
    </button>
  </span>`;
}

function chooseIcon(trigger) {
  const input = trigger.previousElementSibling;
  const picker = document.createElement('dialog');
  picker.className = 'icon-picker';
  picker.setAttribute('aria-label', 'Choose icon');
  picker.innerHTML = `<form method="dialog">
    <div class="between">
      <h2>Choose icon</h2>
      <button class="icon-btn" aria-label="Cancel" value="">${icon('close')}</button>
    </div>
    <div class="icon-choices">
      ${bucketIcons.map(([value, key, label]) => `
        <button value="${value}" title="${label}" aria-label="${label}" aria-pressed="${input.value === value}"
          ${input.value === value ? 'autofocus' : ''}>${icon(key, 21)}</button>`).join('')}
    </div>
    <div class="row">
      <input aria-label="Custom icon" placeholder="Custom emoji" maxlength="4"
        value="${Object.hasOwn(symbols, input.value) ? '' : esc(input.value)}">
      <button type="button" class="btn ghost">Use</button>
    </div>
  </form>`;
  const custom = $('input', picker);
  const use = () => {
    if (custom.value.trim()) picker.close(custom.value.trim());
    else custom.focus();
  };
  $('button[type=button]', picker).onclick = use;
  custom.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      use();
    }
  };
  picker.onclick = event => {
    if (event.target === picker) picker.close();
  };
  picker.onclose = () => {
    picker.remove();
    if (!picker.returnValue || picker.returnValue === input.value) return;
    input.value = picker.returnValue;
    input.dispatchEvent(new Event('input', {bubbles: true}));
  };
  document.body.append(picker);
  picker.showModal();
}

function bucketIcon(c) {
  const color = /^#[a-f0-9]{6}$/i.test(c.color) ? c.color : 'var(--green)';
  return '<span class="bucket-icon" aria-hidden="true" style="--tint:' + color + '">' + bucketSymbol(c.icon) + '</span>';
}

const button = (label, action, attrs = '', style = 'ghost') =>
  `<button type="button" class="btn ${style}" data-action="${action}" ${attrs}>${label}</button>`;

// Accept paise for transactions. Planning inputs keep their ₹10 spinner increment.
const amountField = (label, name, value = '', required = true, placeholder = '0') =>
  `<label class="field"><span>${label}</span><div class="money-input"><span>₹</span><input name="${name}" type="number" min="0" step="${name === 'amount' ? 0.01 : 10}" inputmode="decimal" placeholder="${esc(placeholder)}" value="${esc(value)}" ${required ? 'required' : ''}/></div></label>`;

const monthOptions = (selected, fundingOnly = false) =>
  [...new Set([...(app.data?.derived.periods || []), selected, currentMonth(), shiftPeriod(currentMonth())])]
    .filter(p => !fundingOnly || p >= currentMonth())
    .sort()
    .reverse()
    .map(p => `<option value="${p}" ${p === selected ? 'selected' : ''}>${monthName(p)}</option>`)
    .join('');

// Only the signed Android package exposes these encrypted native bridges.
const mobileStore = window.KhaataExpenses;
const mobileAlerts = window.KhaataAlerts;
const alertsState = () => app.data?.derived?.alerts || {
  pending: [],
  reviewed: [],
  pendingCount: 0,
  pendingTotalOutPaise: 0,
  pendingTotalInPaise: 0
};
function mobileAlertStatus() {
  if (!mobileAlerts) return null;
  try { return JSON.parse(mobileAlerts.status()); } catch { return null; }
}
function syncMobileAlertToken(token) {
  if (!mobileAlerts || !token) return;
  try { mobileAlerts.syncToken(token); } catch {}
}
if (typeof window !== 'undefined') {
  window.__khaataAlertsUpdated = () => {
    lastActivity = Date.now();
    if (app.view === 'settings' && !app.modal && !app.dirty) render();
    void checkLedger();
  };
  window.__khaataSharedPdf = () => {
    void checkSharedPdf();
  };
}

let consumingSharedPdf = false;
async function checkSharedPdf() {
  if (!mobileAlerts || !app.data || consumingSharedPdf || app.busy) return;
  if (typeof mobileAlerts.consumeSharedPdf !== 'function') return;
  const b64 = mobileAlerts.consumeSharedPdf();
  if (!b64) return;
  consumingSharedPdf = true;
  app.busy = true;
  try {
    toast('Reading shared PhonePe statement…');
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'application/pdf' });
    await uploadPhonePePdf(blob);
  } catch (error) {
    toast(error.message || 'Could not read shared PDF.', true);
  } finally {
    consumingSharedPdf = false;
    app.busy = false;
  }
}
let serverState = null;
let offlineView = false;
let queueVersion = mobileStore?.pending() || '';
let refreshNeeded = false;
let cacheFailed = false;
let webOutbox = [];
let webOutboxDrainPromise = null;
let mobilePrevRows = [];
let recentlySyncedMobileOps = [];
let lastSyncedAt = 0;

if (typeof window !== 'undefined') {
  window.__khaataSyncUpdated = () => {
    lastActivity = Date.now();
    watchExpenses();
  };
}

function waitingExpenses() {
  if (!mobileStore) return [];
  const raw = mobileStore.pending();
  if (!raw) throw new Error('Can’t read saved changes. Keep this app installed and retry.');
  return JSON.parse(raw).sort((a, b) => a.queuedAt - b.queuedAt);
}

function safeWaitingExpenses() {
  try { return waitingExpenses(); } catch { return []; }
}

function mobileRowToOp(row) {
  if (row.endpoint === '/api/alerts/sync') {
    if (row.action === 'confirm') {
      return {
        kind: 'alert_confirm',
        id: row.id,
        alertId: row.alertId,
        payload: row.payload || {},
        createdAt: new Date(row.queuedAt || Date.now()).toISOString()
      };
    }
    if (row.action === 'dismiss') {
      return {
        kind: 'alert_dismiss',
        reviewKey:row.payload?.reviewKey,
        id: row.id,
        alertId: row.alertId,
        reason: row.payload?.reason || '',
        createdAt: new Date(row.queuedAt || Date.now()).toISOString()
      };
    }
    if (row.action === 'undo') {
      return {
        kind: 'alert_undo',
        expectedReview:row.payload?.expectedReview,
        id: row.id,
        alertId: row.alertId,
        createdAt: new Date(row.queuedAt || Date.now()).toISOString()
      };
    }
    if (row.action === 'confirm-ready') {
      return {
        kind: 'alert_confirm_ready',
        reviewKey:row.payload?.reviewKey,
        id: row.id,
        alertIds: row.alertIds || [],
        createdAt: new Date(row.queuedAt || Date.now()).toISOString()
      };
    }
    if (row.action === 'undo-batch') {
      return {
        kind: 'alert_undo_batch',
        expectedReview:row.payload?.expectedReview,
        id: row.id,
        alertIds: row.alertIds || [],
        createdAt: new Date(row.queuedAt || Date.now()).toISOString()
      };
    }
  }
  if (row.kind === 'move') {
    return {...row, createdAt:new Date(row.queuedAt || Date.now()).toISOString()};
  }
  return {
    kind: 'tx_add',
    id: row.id,
    txKind: row.kind || 'expense',
    periodPinned: row.periodPinned,
    direction: row.direction || 'out',
    settleBill: row.settleBill === true,
    amountPaise: row.amountPaise,
    description: row.description,
    date: row.date,
    budgetPeriod: row.budgetPeriod,
    categoryId: row.categoryId,
    notes: row.notes || '',
    createdAt: new Date(row.queuedAt || Date.now()).toISOString()
  };
}

// Project journal entries, then replay the same rules as the server once.
function applyTxDelta(view, {amountPaise,direction,txKind,categoryId,date,budgetPeriod,periodPinned,description,notes,id,createdAt,settleBill}) {
  const c = view.categories.find(c=>c.id===categoryId);
  const day = date || today();
  const period = periodPinned === false || !budgetPeriod
    ? paymentPeriodFor(day,direction==='out' ? c : null,view.settings) : budgetPeriod;
  view.transactions.unshift({
    id:'pending_' + id, date:day, budgetPeriod:period, description:description || 'Pending entry',
    amountPaise,direction,kind:txKind,categoryId:categoryId || null,notes:notes || '',
    unassignedReturn:Boolean(direction==='in' && c?.archived),
    externalSaving:Boolean(c && txKind==='transfer' && type(c)==='saving'),
    createdAt:createdAt || new Date().toISOString(), _pending:true
  });
  if (settleBill && direction==='out' && c && ['bill','loan'].includes(type(c))) {
    view.billOverrides ||= [];
    const match = b=>b.categoryId===categoryId && b.period===period;
    const openingPaidPaise = view.billOverrides.find(match)?.openingPaidPaise || 0;
    const paid = view.transactions.filter(t=>t.categoryId===categoryId && (t.budgetPeriod || cycleOf(t.date,view.settings))===period)
      .reduce((n,t)=>n+(t.direction==='out'?t.amountPaise:-t.amountPaise),openingPaidPaise);
    view.billOverrides = view.billOverrides.filter(b=>!match(b));
    view.billOverrides.push({categoryId,period,openingPaidPaise,settled:true,amountPaise:Math.max(0,paid),paidAtSettlement:paid,date:today()});
  }
}

function recalcAlertDerived(alerts) {
  alerts.pendingCount = alerts.pending.length;
  alerts.pendingTotalOutPaise = alerts.pending.filter(a => a.direction === 'out').reduce((n, a) => n + a.amountPaise, 0);
  alerts.pendingTotalInPaise = alerts.pending.filter(a => a.direction === 'in').reduce((n, a) => n + a.amountPaise, 0);
}

function applyOptimisticOp(view, op) {
  if (!op) return;
  if (op.kind === 'tx_add') {
    applyTxDelta(view, op);
    return;
  }
  if (op.kind === 'tx_delete') {
    const idx = view.transactions.findIndex(t => t.id === op.txId);
    if (idx === -1) return;
    restorePaymentOverride(view,view.transactions[idx]);
    view.transactions.splice(idx,1);
    return;
  }
  if (op.kind === 'move') {
    if (op.period && op.period !== view.derived.period) return;
    view.moves.unshift({
      id: `pending_${op.id}`,
      fromCategoryId: op.fromCategoryId || null,
      toCategoryId: op.toCategoryId || null,
      amountPaise: op.amountPaise,
      note: op.note || '',
      date: op.date || today(),
      budgetPeriod: op.period || view.derived.period,
      createdAt: op.createdAt || new Date().toISOString(),
      _pending: true
    });
    return;
  }
  const alerts = view.derived?.alerts;
  if (!alerts) return;
  if (op.kind === 'alert_confirm') {
    const idx = alerts.pending.findIndex(a => a.id === op.alertId);
    if (idx === -1) return;
    const [alert] = alerts.pending.splice(idx, 1);
    const p = op.payload || {};
    const map = txMapping[p.txType] || { kind: alert.suggestedKind || 'expense', direction: alert.direction };
    const amountPaise = p.amountPaise ?? alert.amountPaise;
    const description = p.description ?? alert.description;
    const date = p.date ?? alert.date;
    const categoryId = map.kind === 'income' ? null : (p.categoryId ?? alert.suggestedCategoryId ?? null);
    const billPeriod = p.budgetPeriod || paymentPeriodFor(date,view.categories.find(c=>c.id===categoryId),view.settings);
    const previous = view.billOverrides?.find(b=>b.categoryId===categoryId && b.period===billPeriod);
    alerts.reviewed.unshift({
      ...alert,
      settledBillBackup:p.settleBill ? {categoryId,period:billPeriod,previous} : null,
      reviewKey:p.reviewKey || op.reviewKey,
      status: 'confirmed',
      reviewedAt: op.createdAt || new Date().toISOString(),
      transactionId: `pending_${op.id}`,
      transactionExists: true,
      confirmedSummary: { description, amountPaise, direction: map.direction, kind: map.kind, categoryId, date },
      _pending: true
    });
    recalcAlertDerived(alerts);
    applyTxDelta(view, {
      id: op.id,
      amountPaise,
      direction: map.direction,
      txKind: map.kind,
      categoryId,
      date,
      budgetPeriod: p.budgetPeriod,
      description,
      notes: p.notes || '',
      settleBill: p.settleBill === true,
      createdAt: op.createdAt
    });
    return;
  }
  if (op.kind === 'alert_dismiss') {
    const idx = alerts.pending.findIndex(a => a.id === op.alertId);
    if (idx === -1) return;
    const [alert] = alerts.pending.splice(idx, 1);
    alerts.reviewed.unshift({
      ...alert,
      status: 'dismissed',
      reviewKey:op.reviewKey,
      reviewedAt: op.createdAt || new Date().toISOString(),
      dismissReason: op.reason || null,
      _pending: true
    });
    recalcAlertDerived(alerts);
    return;
  }
  if (op.kind === 'alert_undo') {
    const idx = alerts.reviewed.findIndex(a => a.id === op.alertId);
    if (idx === -1) return;
    const target = alerts.reviewed[idx];
    if (op.expectedReview && (target.reviewKey || target.reviewedAt) !== op.expectedReview) return;
    const [alert] = alerts.reviewed.splice(idx, 1);
    const wasConfirmed = alert.status === 'confirmed';
    const txId = alert.transactionId;
    alerts.pending.unshift({
      ...alert,
      status: 'pending',
      reviewedAt: null,
      transactionId: null,
      confirmedSummary: null,
      dismissReason: null,
      _pending: true
    });
    recalcAlertDerived(alerts);
    if (wasConfirmed) {
      const txIdx = txId ? view.transactions.findIndex(t => t.id === txId) : -1;
      if (txIdx !== -1) {
        view.transactions.splice(txIdx,1);
        if (alert.settledBillBackup) {
          const {categoryId,period,previous}=alert.settledBillBackup;
          view.billOverrides=(view.billOverrides||[]).filter(b=>b.categoryId!==categoryId || b.period!==period);
          if (previous) view.billOverrides.push(previous);
        }
      }
    }
    return;
  }
  if (op.kind === 'alert_confirm_ready') {
    for (const alertId of op.alertIds || []) {
      const found = alerts.pending.find(a => a.id === alertId && a.suggestedCategoryId);
      if (found) {
        applyOptimisticOp(view, {
          kind: 'alert_confirm',
          id: `${op.id}_${alertId}`,
          reviewKey:op.reviewKey,
          alertId,
          payload: {
            txType: found.suggestedType,
            categoryId: found.suggestedCategoryId,
            description: found.description,
            amountPaise: found.amountPaise,
            date: found.date
          },
          createdAt: op.createdAt
        });
      }
    }
    return;
  }
  if (op.kind === 'alert_undo_batch') {
    for (const alertId of op.alertIds || []) {
      applyOptimisticOp(view, { kind: 'alert_undo', expectedReview:op.expectedReview, id: `${op.id}_${alertId}`, alertId, createdAt: op.createdAt });
    }
  }
}

function collectActiveOps(base) {
  const ops = [];
  const activeMobileIds = new Set(base.syncedEntryIds || []);
  for (const row of safeWaitingExpenses()) {
    if (row.error || activeMobileIds.has(row.id) || (row.ledger && row.ledger !== base.settings.createdAt)) continue;
    activeMobileIds.add(row.id);
    ops.push(mobileRowToOp(row));
  }
  for (const row of recentlySyncedMobileOps) {
    if (!activeMobileIds.has(row.id) && (!row.ledger || row.ledger === base.settings.createdAt)) ops.push(mobileRowToOp(row));
  }
  for (const item of webOutbox) {
    if (item.status !== 'error' && item.op && !activeMobileIds.has(item.body?.requestId)) ops.push(item.op);
  }
  return ops;
}

function projectState(base) {
  if (!base) return null;
  const ops = collectActiveOps(base);
  const staleDay = base.settings?.asOf && base.settings.asOf < today();
  if (!ops.length && !staleDay) return base;
  const view = JSON.parse(JSON.stringify(base));
  if (staleDay) view.settings.asOf = today();
  for (const op of ops) applyOptimisticOp(view, op);
  const alerts = view.derived.alerts;
  const projected = calculateLedger(view,view.derived.period);
  if (alerts) {
    for (const a of alerts.pending) {
      a.possibleDuplicates = (a.possibleDuplicates || []).filter(d=>d.source!=='pending' || alerts.pending.some(p=>p.id===d.id));
      for (const t of projected.transactions) {
        if (!t._pending || t.direction!==a.direction || t.amountPaise!==a.amountPaise ||
            Math.abs(Date.parse(t.date)-Date.parse(a.date))>86400000) continue;
        a.possibleDuplicates.push({id:t.id,description:t.description,date:t.date,categoryId:t.categoryId,source:'queued'});
      }
    }
    projected.derived.alerts=alerts;
  }
  return projected;
}

function setServerState(state, { clearRecentMobile = false, clearRecentCount = null } = {}) {
  serverState = state;
  if (clearRecentMobile) {
    if (clearRecentCount != null) recentlySyncedMobileOps.splice(0, clearRecentCount);
    else recentlySyncedMobileOps = [];
  }
  app.data = projectState(serverState);
  if (app.data?.derived?.period) app.period = app.data.derived.period;
}

function reprojectAndRender({ keepAlertsModal = false } = {}) {
  if (!serverState) return;
  app.data = projectState(serverState);
  if (!app.dirty) render();
  else showSync();
  if (keepAlertsModal && app.modal && $('#modal-root .alert-tabs')) {
    openAlerts('pending', true);
  } else if (app.modal && $('#modal-root .sync-hero')) {
    openSyncStatus();
  }
}

function syncSummary() {
  const mobileRows = safeWaitingExpenses();
  const webActive = webOutbox.filter(x => x.status !== 'error');
  const webErrors = webOutbox.filter(x => x.status === 'error');
  const mobileActive = mobileRows.filter(r => !r.error);
  const mobileErrors = mobileRows.filter(r => Boolean(r.error));
  const smsStatus = mobileAlertStatus();
  const smsQueued = smsStatus?.queuedCount || 0;
  const smsError = smsStatus?.lastError || '';
  const unsyncedCount = mobileActive.length + webActive.length + smsQueued;
  const errorCount = mobileErrors.length + webErrors.length + (smsError ? 1 : 0) + (cacheFailed ? 1 : 0);
  const isOffline = offlineView || (typeof navigator !== 'undefined' && navigator.onLine === false);
  let state = 'synced';
  if (errorCount > 0) state = 'error';
  else if (unsyncedCount > 0) state = isOffline ? 'offline' : 'syncing';
  else if (isOffline) state = 'offline';
  return {
    state,
    isOffline,
    unsyncedCount,
    errorCount,
    mobileRows,
    webOutbox: [...webOutbox],
    smsQueued,
    smsError,
    refreshNeeded
  };
}

function renderSyncPillHtml() {
  const s = syncSummary();
  const badge = s.errorCount > 0
    ? `!${s.errorCount}`
    : s.unsyncedCount > 0
      ? `${s.unsyncedCount}`
      : s.isOffline
        ? 'Off'
        : '';
  const title = s.errorCount > 0
    ? `${s.errorCount} sync issue${s.errorCount === 1 ? '' : 's'} · Tap to review`
    : s.unsyncedCount > 0
      ? `${s.unsyncedCount} unsynced change${s.unsyncedCount === 1 ? '' : 's'} · Tap to view`
      : s.isOffline
        ? 'Offline · Tap for sync status'
        : 'Synced with server · Tap to check or refresh';
  return `<button type="button" class="icon-pill sync-pill is-${s.state}" data-action="sync-status" aria-label="${esc(title)}" title="${esc(title)}">
    <span class="sync-dot is-${s.state}" aria-hidden="true"></span>${badge ? `<span class="sync-count">${esc(badge)}</span>` : ''}
  </button>`;
}

function showSync() {
  const oldBanner = $('#expense-sync');
  if (oldBanner) oldBanner.remove();
  const pill = $('.sync-pill');
  if (!pill) return;
  const s = syncSummary();
  pill.className = `icon-pill sync-pill is-${s.state}`;
  const badge = s.errorCount > 0
    ? `!${s.errorCount}`
    : s.unsyncedCount > 0
      ? `${s.unsyncedCount}`
      : s.isOffline
        ? 'Off'
        : '';
  const title = s.errorCount > 0
    ? `${s.errorCount} sync issue${s.errorCount === 1 ? '' : 's'} · Tap to review`
    : s.unsyncedCount > 0
      ? `${s.unsyncedCount} unsynced change${s.unsyncedCount === 1 ? '' : 's'} · Tap to view`
      : s.isOffline
        ? 'Offline · Tap for sync status'
        : 'Synced with server · Tap to check or refresh';
  pill.title = title;
  pill.setAttribute('aria-label', title);
  pill.innerHTML = `<span class="sync-dot is-${s.state}" aria-hidden="true"></span>${badge ? `<span class="sync-count">${esc(badge)}</span>` : ''}`;
}

function openSyncStatus() {
  const s = syncSummary();
  const headline = s.errorCount > 0
    ? `${s.errorCount} item${s.errorCount === 1 ? '' : 's'} need attention`
    : s.unsyncedCount > 0
      ? (s.isOffline ? `Offline · ${s.unsyncedCount} queued` : `Syncing ${s.unsyncedCount} change${s.unsyncedCount === 1 ? '' : 's'}…`)
      : s.isOffline
        ? 'Offline · All earlier changes synced'
        : 'Synced with server';
  const lastText = lastSyncedAt
    ? `Last synced ${new Date(lastSyncedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`
    : '';

  const mobileItems = s.mobileRows.map(r => {
    const isAlert = r.endpoint === '/api/alerts/sync';
    const title = r.kind === 'move' ? `Move · ${money(r.amountPaise)}` : isAlert
      ? (r.label || `Alert ${r.action}`)
      : `${r.description} · ${money(r.amountPaise)}`;
    const sub = isAlert
      ? (r.detail || 'Bank alert update')
      : [r.date, r.label, r.bucket || 'Expense', r.note].filter(Boolean).join(' · ');
    return `<div class="sync-item ${r.error ? 'is-error' : ''}">
      <div class="sync-item-main">
        <strong>${esc(title)}</strong>
        <small>${esc(sub)} · ${esc(r.error || (s.isOffline ? 'Saved on phone · waiting for internet' : 'Syncing in background…'))}</small>
      </div>
      ${r.error ? button('Discard', 'expense-discard', `data-id="${esc(r.id)}"`, 'small ghost') : ''}
    </div>`;
  });

  const webItems = s.webOutbox.map(item => `
    <div class="sync-item ${item.status === 'error' ? 'is-error' : ''}">
      <div class="sync-item-main">
        <strong>${esc(item.label)}</strong>
        <small>${esc(item.detail || '')}${item.detail ? ' · ' : ''}${esc(item.error || (item.status === 'syncing' ? 'Syncing now…' : 'Queued…'))}</small>
      </div>
      ${item.status === 'error' ? button('Discard', 'web-op-discard', `data-id="${esc(item.id)}"`, 'small ghost') : ''}
    </div>`);

  const smsRow = s.smsQueued || s.smsError
    ? [`<div class="sync-item ${s.smsError ? 'is-error' : ''}">
        <div class="sync-item-main">
          <strong>Bank SMS queue (${s.smsQueued})</strong>
          <small>${esc(s.smsError || 'Waiting to upload parsed CBI SMS to Pending')}</small>
        </div>
      </div>`]
    : [];

  const allItems = [...mobileItems, ...webItems, ...smsRow];

  modal(
    'Sync status',
    `<div class="sync-hero is-${s.state}">
      <span class="sync-dot is-${s.state}" aria-hidden="true"></span>
      <div>
        <strong>${esc(headline)}</strong>
        <small>${esc([s.isOffline ? 'No internet connection' : 'Connected to Khaata', lastText].filter(Boolean).join(' · '))}</small>
      </div>
    </div>
    ${cacheFailed ? '<p class="hint bucket-warning">Offline cache could not be updated on this phone.</p>' : ''}
    ${allItems.length
      ? `<div class="sync-list">${allItems.join('')}</div>`
      : '<p class="hint">Everything is up to date with your server ledger. Changes appear instantly and sync automatically in the background.</p>'}
    <div class="modal-actions">
      ${button('Close', 'close')}
      ${s.unsyncedCount > 0 || s.errorCount > 0
        ? button('Retry sync now', 'sync-retry-all', '', 'primary')
        : button('Refresh now', 'sync-refresh', '', 'primary')}
    </div>`,
    'Changes save locally right away and sync in order.'
  );
}

function enqueueWebOp({ label, detail = '', path, method = 'POST', body, op }) {
  if (method === 'POST' && (path==='/api/transactions' || path==='/api/move')) {
    body = {...body,requestId:crypto.randomUUID(),ledger:app.data.settings.createdAt};
  }
  const id = `w_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const item = {
    id,
    label,
    detail,
    path,
    method,
    body,
    op: op ? { ...op, id } : null,
    status: 'queued',
    error: null,
    result: null,
    createdAt: new Date().toISOString()
  };
  webOutbox.push(item);
  reprojectAndRender();
  void drainWebOutbox().then(() => {
    if (app.data && webOutbox.some(x => x.status === 'queued') && !offlineView) void drainWebOutbox();
  });
  return item;
}

function drainWebOutbox() {
  if (webOutboxDrainPromise) return webOutboxDrainPromise;
  webOutboxDrainPromise = (async () => {
    let retriedStale = false;
    while (true) {
      const next = webOutbox.find(x => x.status === 'queued');
      if (!next) break;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        offlineView = true;
        showSync();
        break;
      }
      next.status = 'syncing';
      next.error = null;
      showSync();
      try {
        const res = await api(next.path, { method: next.method, body: next.body });
        next.result = res;
        const idx = webOutbox.indexOf(next);
        if (idx !== -1) webOutbox.splice(idx, 1);
        retriedStale = false;
        lastSyncedAt = Date.now();
        if (res.state) {
          setServerState(res.state);
          if (!app.dirty) render();
          else showSync();
          if (app.modal && $('#modal-root .sync-hero')) openSyncStatus();
        }
      } catch (err) {
        if (!app.data) { next.status='queued'; break; }
        const msg = err?.message || 'Sync failed.';
        const isStale = /changed on another device/i.test(msg);
        const isOfflineErr = (typeof navigator !== 'undefined' && navigator.onLine === false) ||
          err instanceof TypeError || /Failed to fetch|NetworkError|Could not load|Save could not be confirmed/i.test(msg);
        if (isStale && !retriedStale && next.body?.requestId) {
          retriedStale = true;
          next.status = 'queued';
          try {
            const fresh = await api('/api/state');
            if (fresh.state) setServerState(fresh.state);
            continue;
          } catch {
            offlineView = true;
            showSync();
            break;
          }
        }
        if (isOfflineErr) {
          next.status = 'queued';
          offlineView = true;
          showSync();
          break;
        }
        next.status = 'error';
        next.error = msg;
        reprojectAndRender();
        toast(`Sync rolled back: ${msg}`, true);
        break;
      }
    }
  })().finally(() => {
    webOutboxDrainPromise = null;
    showSync();
    if (app.modal && $('#modal-root .sync-hero')) openSyncStatus();
  });
  return webOutboxDrainPromise;
}

async function flushWebOutbox() {
  if (!webOutbox.length) return;
  if (webOutbox.some(x => x.status === 'error')) {
    throw new Error('Review or discard failed sync items before making this change.');
  }
  await drainWebOutbox();
  if (webOutbox.some(x => x.status === 'error')) {
    throw new Error('A background sync item failed. Tap the sync indicator to review.');
  }
  if (webOutbox.length > 0) {
    throw new Error('Wait for pending changes to finish syncing before making this change.');
  }
}

function watchExpenses() {
  if (!mobileStore || !app.data) return;
  const version = mobileStore.pending();
  if (version !== queueVersion) {
    const prevRows = mobilePrevRows;
    const nextRows = safeWaitingExpenses();
    const nextIds = new Set(nextRows.map(r => r.id));
    for (const row of prevRows) {
      if (!row.error && !nextIds.has(row.id) && !recentlySyncedMobileOps.some(x => x.id === row.id)) {
        recentlySyncedMobileOps.push(row);
      }
    }
    mobilePrevRows = nextRows;
    const previous = queueVersion;
    queueVersion = version;
    if (previous && previous !== '[]') refreshNeeded = true;
    reprojectAndRender();
  }
  if (refreshNeeded && !checkingLedger && !app.busy && !app.dirty && !offlineView) {
    lastActivity = Date.now();
    void checkLedger({ allowModal: true });
  }
}

function saveMobileEntry(body, c) {
  if (!Number.isSafeInteger(body.amountPaise) || body.amountPaise <= 0) throw new Error('Enter a positive amount.');
  if (!body.date || body.date > today() || body.date < (app.data.settings.openingDate || '') || body.date < (app.data.historyStartsAt || '')) throw new Error('Choose a valid date within your ledger.');
  const payload = {...body, endpoint:'/api/entries/sync', ledger:app.data.settings.createdAt};
  if (body.kind === 'move') {
    const name = id => cat(id)?.name || 'Unassigned';
    payload.bucket = name(body.fromCategoryId) + ' → ' + name(body.toCategoryId);
  } else {
    if (!body.description?.trim() || body.description.trim().length > 120) throw new Error('Enter a name up to 120 characters.');
    if (body.kind !== 'income') {
      const allowed = body.kind === 'transfer' ? ['saving','investment','loan'] : ['bill','spending'];
      if (!c || !allowed.includes(type(c)) || (c.archived && body.direction==='out')) throw new Error('Choose a compatible bucket.');
      if (type(c)==='saving' && body.direction==='in' && body.amountPaise > (c.externalSavedPaise ?? c.openingSavedPaise ?? 0))
        throw new Error('Withdrawal exceeds the savings held outside your bank.');
    }
    payload.label = {expense:'Expense',refund:'Refund',income:'Income',transfer:'Transfer',withdraw:'Withdrawal'}[txType(body)];
    payload.bucket = c?.name || 'Unassigned';
  }
  if (!mobileStore.enqueue(JSON.stringify(payload)))
    throw new Error('Not saved. Reconnect and refresh Khaata to enable offline storage.');
  close();
  mobilePrevRows = safeWaitingExpenses();
  queueVersion = mobileStore.pending();
  if (queueVersion === '[]') refreshNeeded = true;
  reprojectAndRender();
  toast(offlineView || !navigator.onLine ? 'Saved offline · Syncs when online' : 'Saved · Syncing…');
}

function saveMobileAlertAction({ action, alertId, alertIds, payload = {}, label, detail }) {
  if (!mobileStore || !app.data?.settings?.createdAt) return false;
  const row = {
    endpoint: '/api/alerts/sync',
    ledger: app.data.settings.createdAt,
    action,
    ...(alertId ? { alertId } : {}),
    ...(alertIds ? { alertIds } : {}),
    payload,
    label,
    detail
  };
  if (!mobileStore.enqueue(JSON.stringify(row))) return false;
  mobilePrevRows = safeWaitingExpenses();
  queueVersion = mobileStore.pending();
  if (queueVersion === '[]') refreshNeeded = true;
  reprojectAndRender({ keepAlertsModal: false });
  return true;
}

function dispatchAlertAction({ action, alertId, alertIds, payload = {}, path, body = {}, label, detail, op }) {
  if (['confirm','dismiss','confirm-ready'].includes(action)) {
    const reviewKey = payload.reviewKey || crypto.randomUUID();
    payload = {...payload,reviewKey};
    body = {...body,reviewKey};
    op = {...op,reviewKey};
  }
  if (mobileStore) {
    if (saveMobileAlertAction({ action, alertId, alertIds, payload, label, detail })) {
      return 'mobile';
    }
    if (offlineView || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      throw new Error('Reconnect and refresh Khaata once to enable offline alert actions.');
    }
  }
  enqueueWebOp({ label, detail, path, method: 'POST', body, op });
  return 'web';
}

function deviceGate(action) {
  if (typeof navigator === 'undefined' || !/^KhaataAndroid\/1\.\d+$/.test(navigator.userAgent)) return false;
  location.href = '/__device/' + action;
  return true;
}

async function api(path, { method = 'GET', body, period = app.period } = {}) {
  const sep = path.includes('?') ? '&' : '?';
  if (mobileStore && typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Offline. You can record new transactions, move money and review alerts. Salary and other changes need internet.');
  }
  const beforeSync = mobileStore?.pending();
  const rev = serverState?.ledgerRevision || app.data?.ledgerRevision;
  const response = await fetch(`${path}${sep}period=${period}`, {
    method,
    headers: {
      ...(mobileStore && path === '/api/state' ? { 'x-khaata-offline': '2' } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(method !== 'GET' && rev ? { 'if-match': JSON.stringify(rev) } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json();
  if (data.code === 'LOGIN') {
    if (deviceGate('expired')) throw new Error('Unlock Khaata to continue.');
    serverState = null;
    app.data = null;
    for (const item of webOutbox) if(item.status==='syncing') item.status='queued';
    app.dirty = app.modal = false;
    clearTimeout(modalCloseTimer);
    modalCloseTimer = null;
    $('#modal-root').innerHTML = '';
    document.body.classList.remove('modal-open');
    $('#app').innerHTML = `<main class="setup-sheet sign-in"><div class="sign-in-shell">
      <div class="sign-in-brand">
        ${brand()}
        <span class="sign-in-badge"><i aria-hidden="true"></i>Private ledger</span>
      </div>
      <div class="setup-card">
        <h2>Sign in to Khaata</h2>
        <p class="hint">Enter your private sign-in key to unlock your personal ledger.</p>
        <form data-form="login" method="post">
          <label class="field"><span>Private sign-in key</span>
            <div class="key-input-wrap">
              <input type="password" autocomplete="current-password" placeholder="Enter your key" required name="key">
              <button type="button" class="key-toggle" data-action="toggle-key" aria-label="Show key">Show</button>
            </div>
          </label>
          <button class="btn primary wide" type="submit">Unlock ledger</button>
        </form>
      </div>
      <p class="sign-in-foot">End-to-end private · Zero bank logins</p>
    </div></main>`;
  }
  if (!response.ok) throw new Error(data.error || 'Could not save. Try again.');
  if (data.state && (!data.state.derived?.safety || !data.state.derived?.fundingPreview || !data.state.derived?.investmentTotals)) {
    throw new Error('Khaata’s server is running an older version. Restart it with npm start, then reload this page.');
  }
  if (data.state) {
    offlineView = false;
    lastSyncedAt = Date.now();
  }
  if (mobileAlerts && data.state?.settings?.ingestToken) {
    syncMobileAlertToken(data.state.settings.ingestToken);
  }
  if (mobileStore && data.state) {
    if (path === '/api/state') refreshNeeded = beforeSync !== mobileStore.pending();
    if (data.state.derived.currentPeriod === data.state.derived.period) {
      const copy = JSON.parse(JSON.stringify(data.state));
      delete copy.settings.ingestToken;
      cacheFailed = !mobileStore.cache(JSON.stringify(copy), data.expenseTicket || '');
    }
    showSync();
  }
  return data;
}

async function refresh() {
  const res = await api('/api/state');
  setServerState(res.state, { clearRecentMobile: !refreshNeeded });
  render();
}

async function change(path, body, method = 'POST') {
  if (['/api/reconcile','/api/allocate','/api/plan','/api/bucket-types'].includes(path) ||
      path.startsWith('/api/savings/') || path.startsWith('/api/bills/') || path.startsWith('/api/investments/') ||
      path.startsWith('/api/allocations/') || body?.salaryPeriod) {
    if (waitingExpenses().length || refreshNeeded && mobileStore)
      throw new Error('Finish syncing your phone and refresh before changing balances or the plan.');
  }
  if (['/api/setup', '/api/reset', '/api/restore'].includes(path) && (waitingExpenses().length || webOutbox.length || mobileAlertStatus()?.queuedCount))
    throw new Error('Sync or review pending changes before replacing your ledger.');
  await flushWebOutbox();
  const response = await api(path, { method, body });
  if (response.state) {
    setServerState(response.state);
  }
  return response;
}

function dismissToast(node) {
  if (!node?.isConnected || node.dataset.leaving) return;
  node.dataset.leaving = '1';
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (reduced || !node.classList) {
    node.remove();
    return;
  }
  node.classList.add('is-leaving');
  setTimeout(() => node.remove(), 145);
}

function toast(message, errorOrOpts = false) {
  const opts = typeof errorOrOpts === 'object' && errorOrOpts ? errorOrOpts : { error: Boolean(errorOrOpts) };
  const node = document.createElement('div');
  node.className = `toast ${opts.error ? 'error' : 'ok'}`;
  const text = document.createElement('span');
  text.textContent = message;
  node.append(text);
  if (opts.actionLabel && typeof opts.onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = opts.actionLabel;
    btn.onclick = async () => {
      if (btn.disabled || app.busy) return;
      btn.disabled = true;
      app.busy = true;
      btn.textContent = 'Undoing…';
      try {
        await opts.onAction();
      } catch (err) {
        toast(err.message, true);
      } finally {
        app.busy = false;
        dismissToast(node);
      }
    };
    node.append(btn);
  }
  $('#toast-root').append(node);
  const ttl = opts.duration ?? (opts.actionLabel ? 8500 : opts.error ? 6500 : 3500);
  setTimeout(() => dismissToast(node), ttl);
}

let previousFocus;
let modalCloseTimer = null;
function modal(title, body, subtitle = '', titleIcon = '') {
  if (modalCloseTimer) {
    clearTimeout(modalCloseTimer);
    modalCloseTimer = null;
  }
  if (!app.modal) previousFocus = document.activeElement;
  const wasOpen = app.modal;
  app.modal = true;
  const existingBackdrop = $('#modal-root .modal-backdrop');
  const existingDialog = $('#modal-root .modal');
  const headHtml = `<div>
    <h2>${titleIcon ? bucketSymbol(titleIcon, 22) + ' ' : ''}${esc(title)}</h2>
    ${subtitle ? `<p class="modal-sub">${esc(subtitle)}</p>` : ''}
  </div>
  <button class="icon-btn" type="button" data-action="close" aria-label="Close">${icon('close', 18)}</button>`;

  if (wasOpen && existingBackdrop && existingDialog && !existingBackdrop.classList.contains('is-closing')) {
    const titleChanged = existingDialog.getAttribute('aria-label') !== title;
    existingDialog.setAttribute('aria-label', title);
    const headEl = $('.modal-head', existingDialog);
    const bodyEl = $('.modal-body', existingDialog);
    if (headEl && bodyEl) {
      headEl.innerHTML = headHtml;
      bodyEl.innerHTML = body;
      if (titleChanged) {
        bodyEl.scrollTop = 0;
        bodyEl.classList.remove('is-swapping');
        void bodyEl.offsetWidth;
        bodyEl.classList.add('is-swapping');
      }
      document.body.classList.add('modal-open');
      if (titleChanged) {
        setTimeout(() => {
          if (!existingDialog.isConnected) return;
          const first = $$('.modal-body input:not([readonly]), .modal-body select', existingDialog)
            .find(el => !el.disabled && el.getClientRects().length);
          (first || $('button', existingDialog))?.focus({preventScroll:true});
        }, 0);
      }
      return;
    }
  }

  $('#modal-root').innerHTML = `
    <div class="modal-backdrop">
      <section class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="modal-head">${headHtml}</div>
        <div class="modal-body">${body}</div>
      </section>
    </div>`;
  document.body.classList.add('modal-open');
  const dialog = $('#modal-root .modal');
  setTimeout(() => {
    if (!dialog?.isConnected) return;
    const first = $$('.modal-body input:not([readonly]), .modal-body select', dialog)
      .find(el => !el.disabled && el.getClientRects().length);
    (first || $('button', dialog))?.focus({preventScroll:true});
  }, 0);
}

function close() {
  app.modal = false;
  document.body.classList.remove('modal-open');
  const targetFocus = previousFocus;
  previousFocus = null;
  targetFocus?.focus({preventScroll:true});
  const backdrop = $('#modal-root .modal-backdrop');
  const dialog = $('#modal-root .modal');
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (!backdrop || !dialog || reduced || !backdrop.classList) {
    if (modalCloseTimer) { clearTimeout(modalCloseTimer); modalCloseTimer = null; }
    $('#modal-root').innerHTML = '';
    return;
  }
  backdrop.classList.add('is-closing');
  dialog.classList.add('is-closing');
  if (modalCloseTimer) clearTimeout(modalCloseTimer);
  modalCloseTimer = setTimeout(() => {
    modalCloseTimer = null;
    if (!app.modal) $('#modal-root').innerHTML = '';
  }, 140);
}

const actions = (label = 'Save') =>
  `<div class="modal-actions">${button('Cancel', 'close')}<button class="btn primary" type="submit">${label}</button></div>`;

/* ------------------------------------------------------------------ */
/* Setup & Onboarding                                                 */
/* ------------------------------------------------------------------ */

function setupView() {
  return `
  <div class="setup">
    <div class="setup-art">
      <div class="setup-top-bar">
        ${brand()}
        <span class="editorial-tag">(#01) Local-first salary ledger</span>
      </div>
      <div class="setup-headline-wrap">
        <span class="sticker-pill is-pistachio">Envelope budget</span>
        <h1>Know what is<br><em>safe to spend.</em></h1>
        <span class="sticker-pill is-vermilion">Zero bank login</span>
      </div>
      <p class="lede">Khaata divides your single bank balance into clear virtual buckets—so bills, investments, and goals are protected first, and you always know what is left for everyday life.</p>
      <div class="setup-points">
        <div>
          <span>01</span>
          <div>
            <strong>Plan your bucket types &amp; buckets</strong>
            <p>Organize fixed commitments (Bills, Loans, Savings, Investments, or custom types) and split remaining salary across everyday spending with self-adjusting sliders.</p>
          </div>
        </div>
        <div>
          <span>02</span>
          <div>
            <strong>Fund the month on payday</strong>
            <p>Pour your bank balance into your buckets with one click. Bills and essentials get covered first.</p>
          </div>
        </div>
        <div>
          <span>03</span>
          <div>
            <strong>Spend &amp; adjust freely</strong>
            <p>Log expenses as money leaves your bank, or move money between buckets anytime without touching your bank total.</p>
          </div>
        </div>
      </div>
      <p class="fine">Private ledger · No bank login required</p>
    </div>
    <div class="setup-sheet">
      <div class="setup-card">
        <div class="folder-tab-row">
          <div class="step-pill">Step 1 of 2 · Basics</div>
        </div>
        <h2>Let’s set up your khaata</h2>
        <p class="hint">Enter your typical monthly salary and what is currently in your bank account. On the next screen, you’ll customize your bucket types and buckets.</p>
        <form data-form="setup" novalidate>
          ${amountField('Expected monthly take-home salary', 'income', '', true, 'e.g. 100000')}
          ${amountField('Current bank balance right now', 'balance', '', true, 'e.g. 85000')}
          <label class="field">
            <span>Starting date</span>
            <input name="openingDate" type="date" value="${today()}" max="${today()}" required>
          </label>
          <div class="setup-note">
            <strong>Starting mid-month?</strong>
            <p>Your current bank balance already reflects earlier transactions. On the next screen, you can mark any bills you’ve already paid this cycle so they aren’t counted twice.</p>
          </div>
          <button class="btn primary wide" type="submit">Continue to monthly plan ${icon('arrow', 16)}</button>
        </form>
        <div class="setup-alt">
          ${button('Or explore with sample data first', 'demo', '', 'ghost small')}
        </div>
      </div>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* App Shell & Navigation                                             */
/* ------------------------------------------------------------------ */

const views = {
  dashboard: ['Overview', 'home'],
  plan: ['Monthly plan', 'plan'],
  transactions: ['Activity', 'activity'],
  wealth: ['Wealth', 'wealth'],
  settings: ['Settings', 'settings']
};

function nav(view) {
  const [label, key] = views[view];
  return `<button class="nav-item" data-action="nav" data-view="${view}" aria-current="${app.view === view ? 'page' : 'false'}">
    ${icon(key,20)}<span>${label}</span></button>`;
}

const logExpense = () => button('<span class="split-cta-label">Log expense</span><span class="split-cta-icon" aria-hidden="true">' + icon('plus', 16) + '</span>', 'expense', '', 'primary log-expense split-cta');
const planCta = () => button('<span class="split-cta-label">Bucket type</span><span class="split-cta-icon" aria-hidden="true">' + icon('plus', 16) + '</span>', 'open-bucket-type', '', 'primary log-expense split-cta is-plan-cta');
const topbarCta = () => app.view === 'plan' ? planCta() : logExpense();

function render() {
  if (!app.data) return;
  if (app.data.derived.setupRequired) {
    $('#app').innerHTML = setupView();
    return;
  }
  if (!Object.hasOwn(views, app.view)) app.view = 'dashboard';
  const content = {dashboard: dashboardView, plan: planView, wealth: wealthView, transactions: activityView, settings: settingsView};
  const existingShell = $('.shell');
  const existingView = existingShell && $('.view', existingShell);
  const entering = !existingShell || !existingShell.classList.contains('view-' + app.view);
  if (existingShell && existingView) {
    existingShell.className = `shell view-${app.view}`;
    for (const item of $$('.nav-item', existingShell)) {
      item.setAttribute('aria-current', item.dataset.view === app.view ? 'page' : 'false');
    }
    const alertBtn = $('.icon-pill[data-action="open-alerts"]', existingShell);
    if (alertBtn) {
      const pendingCount = alertsState().pendingCount;
      alertBtn.classList.toggle('has-pending', pendingCount > 0);
      alertBtn.innerHTML = icon('bell', 18) + (pendingCount ? `<span class="alert-badge">${pendingCount > 99 ? '99+' : pendingCount}</span>` : '');
      alertBtn.title = pendingCount ? `${pendingCount} pending bank alert${pendingCount === 1 ? '' : 's'}` : 'Bank alerts';
    }
    const settingsBtn = $('.icon-pill[data-view="settings"]', existingShell);
    if (settingsBtn) {
      settingsBtn.classList.toggle('active', app.view === 'settings');
      settingsBtn.setAttribute('aria-current', app.view === 'settings' ? 'page' : 'false');
    }
    const ctaSlot = $('.topbar-cta-slot', existingShell);
    if (ctaSlot && ctaSlot.dataset.mode !== (app.view === 'plan' ? 'plan' : 'default')) {
      ctaSlot.dataset.mode = app.view === 'plan' ? 'plan' : 'default';
      ctaSlot.innerHTML = topbarCta();
    }
    existingView.innerHTML = content[app.view]();
  } else {
    const mainNav = ['dashboard','plan','transactions','wealth'].map(nav).join('');
    $('#app').innerHTML = `
      <div class="shell view-${app.view}">
        <header class="topbar">
          <div class="topbar-inner">
            <button type="button" class="brand-btn" data-action="nav" data-view="dashboard" aria-label="Khaata overview">
              ${brand()}
            </button>
            <nav class="nav-dock" aria-label="Main navigation">${mainNav}</nav>
            <div class="topbar-actions">
              ${renderSyncPillHtml()}
              <button type="button" class="icon-pill alert-pill ${alertsState().pendingCount ? 'has-pending' : ''}" data-action="open-alerts" aria-label="Bank alerts" title="${alertsState().pendingCount ? `${alertsState().pendingCount} pending bank alert${alertsState().pendingCount === 1 ? '' : 's'}` : 'Bank alerts'}">${icon('bell', 18)}${alertsState().pendingCount ? `<span class="alert-badge">${alertsState().pendingCount > 99 ? '99+' : alertsState().pendingCount}</span>` : ''}</button>
              <button type="button" class="icon-pill ${app.view === 'settings' ? 'active' : ''}" data-action="nav" data-view="settings" aria-label="Settings" aria-current="${app.view === 'settings' ? 'page' : 'false'}" title="Settings">${icon('settings', 18)}</button>
              <button type="button" class="icon-pill" data-action="help" aria-label="Help & guide" title="Help & guide">${icon('help', 18)}</button>
              <span class="topbar-cta-slot" data-mode="${app.view === 'plan' ? 'plan' : 'default'}">${topbarCta()}</span>
            </div>
          </div>
        </header>
        <main class="main">
          <div class="view">${content[app.view]()}</div>
        </main>
        <nav class="bottom-nav" aria-label="Main">${mainNav}</nav>
      </div>`;
  }

  const view = $('.view');
  if (entering && view?.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    view.animate([{opacity:0, transform:'translateY(6px)'}, {opacity:1, transform:'none'}],
      {duration:185, easing:'cubic-bezier(0.22, 1, 0.36, 1)'});
    for (const bar of $$('.bar > span',view)) {
      bar.animate([{transform:'scaleX(0)'},{transform:'scaleX(1)'}],
        {duration:280, delay:18, fill:'backwards', easing:'cubic-bezier(0.22, 1, 0.36, 1)'});
    }
  }
  if (app.view === 'plan') {
    const form = $('#plan-form');
    if (form) syncOverflow(form);
    updatePlanTotal();
  }
  if (app.view === 'transactions') filterActivity();
  showSync();
}

function pageHead(title, sub = '', rightContent = '', kicker = '') {
  return `
    <header class="page-head">
      <div class="page-head-title">
        ${kicker ? `<span class="page-kicker">${esc(kicker)}</span>` : ''}
        <h1>${title}</h1>
        ${sub ? `<p class="panel-sub">${esc(sub)}</p>` : ''}
      </div>
      ${rightContent ? `<div class="page-head-actions">${rightContent}</div>` : ''}
    </header>`;
}

function monthPicker() {
  return `<label class="month-picker">${icon('calendar',17)}
    <select data-control="month" aria-label="Budget cycle">${monthOptions(app.period)}</select>
  </label>`;
}

function notice() {
  const d = app.data.derived;
  const s = d.safety;
  const month = monthName(app.period);
  const banner = (text, action, label, style = 'warn', attrs = '') =>
    `<div class="notice ${style}"><strong>${text}</strong>${button(label, action, attrs, 'small ghost')}</div>`;
  if (app.data.settings.planConfirmed === false) {
    return banner('Check your salary and buckets before funding your first month.', 'nav', 'Review plan', 'warn', 'data-view="plan"');
  }
  if (historical()) return banner(`Balances as of the end of ${monthName(app.period)}.`, 'this-month', 'Back to this cycle', 'quiet');
  const preview = app.period > currentMonth();
  const notes = [];
  const pendingAlerts = alertsState();
  if (pendingAlerts.pendingCount > 0) {
    const parts = [];
    if (pendingAlerts.pendingTotalOutPaise > 0) parts.push(`${money(pendingAlerts.pendingTotalOutPaise)} debit`);
    if (pendingAlerts.pendingTotalInPaise > 0) parts.push(`${money(pendingAlerts.pendingTotalInPaise)} credit`);
    const summary = parts.length ? ` (${parts.join(' · ')})` : '';
    notes.push(banner(
      `${pendingAlerts.pendingCount} bank alert${pendingAlerts.pendingCount === 1 ? '' : 's'} waiting for confirmation${summary}.`,
      'open-alerts',
      'Review alerts',
      'warn'
    ));
  }
  if (!preview && s.awaitingSalary) notes.push(banner('Waiting for salary. This cycle stays open until you record your pay.', 'salary', 'Salary received'));
  if (preview) notes.push(banner(`Planning ahead for ${month}. Reservations stay separate from this cycle’s spending.`, 'this-month', 'Back to this cycle', 'quiet'));
  if (s.uncoveredPaise > 0) notes.push(banner(`Cover ${money(s.uncoveredPaise)} of overspending to balance your buckets.`, 'move', 'Move money', 'danger'));
  const paused = app.data.categories.find(c=>c.archived && c.balancePaise>0);
  if (paused) notes.push(banner(money(paused.balancePaise)+' remains in paused '+esc(paused.name)+'.','move','Move money','warn','data-from="'+esc(paused.id)+'"'));
  const needsFunding = !d.allocation || d.allocation.remainingPaise > 0;
  if (needsFunding) {
    const amount = d.unallocatedPaise;
    const canFund = amount > 0;
    const status = d.allocation ? `${money(d.allocation.remainingPaise)} still to fund for ${month}.` : `${month} hasn’t been funded yet.`;
    notes.push(banner(`${status} ${canFund ? money(amount) + ' available to assign.' : 'Add income when it arrives.'}`,
      canFund ? 'fund' : 'income', canFund ? (d.allocation ? 'Top up' : 'Fund cycle') : 'Log income'));
  } else if (s.billGapPaise > 0) {
    notes.push(banner(`Bills and EMIs need ${money(s.billGapPaise)} more set aside.`, 'move', 'Move money'));
  } else if (d.unallocatedPaise > 0) {
    notes.push(banner(`${money(d.unallocatedPaise)} left after funding your plan.`, 'move', 'Assign money', 'quiet'));
  }
  return notes.join('');
}

const link = (label, action, attrs = '', key = 'arrow') =>
  button(label + icon(key, 16), action, attrs, 'plain');
const toView = (label, view) => link(label, 'nav', `data-view="${view}"`);

function guide() {
  const s = app.data.derived.safety;
  const current = app.period === currentMonth();
  const waiting = current && s.awaitingSalary;
  const value = money(waiting ? s.dailyBudgetPaise : current ? s.dailyPaise : s.safeToSpendPaise);
  const day = s.daysToPayday === 1 ? 'day' : 'days';
  return `<section class="guide">
    <div class="guide-top">
      <div class="row guide-label"><span class="live-dot" aria-hidden="true"></span>${waiting ? 'Everyday money left' : current ? 'Daily spending guide' : historical() ? 'Safe to spend at cycle end' : 'Reserved for spending'}
        ${button(icon('help',16), 'explain-guide', 'aria-label="How is this calculated?"', 'plain guide-info')}</div>
      <div class="guide-cycle-pill">${icon('calendar',14)}<span>${waiting ? 'Daily guide paused until salary arrives' : current
        ? `${money(s.dailyBudgetPaise)} over ${s.daysToPayday} ${day} to payday`
        : monthName(app.period)}</span></div>
    </div>
    <h2 class="balance">${value.replace(/(\.\d{2})$/, '<span>$1</span>')}${current && !waiting ? '<em> / day</em>' : ''}</h2>
    <div class="guide-foot">
      <div class="guide-metric"><small>${current ? 'Safe to spend' : 'Everyday budget'}</small><strong>${tileMoney(current ? s.safeToSpendPaise : s.dailyBudgetPaise)}</strong></div>
      <div class="guide-metric"><small>Planned purchases</small><strong>${tileMoney(s.purchaseReservePaise)}</strong></div>
    </div>
    <div class="guide-ruler" aria-hidden="true"></div>
  </section>`;
}

function explainGuide() {
  const s = app.data.derived.safety;
  modal('How the guide works', `
    <p>Safe to spend is what’s available in your spending buckets after protecting bills, savings and other commitments.</p>
    <p>The daily guide also excludes money reserved for planned purchases. Change which buckets count in Monthly plan.</p>
    <dl class="kv">
      <div><dt>Safe to spend</dt><dd>${money(s.safeToSpendPaise)}</dd></div>
      <div><dt>Planned purchases</dt><dd>${money(s.purchaseReservePaise)}</dd></div>
      <div><dt>Available for everyday spending</dt><dd>${money(s.dailyBudgetPaise)}</dd></div>
      ${app.period === currentMonth() && !s.awaitingSalary ? `<div><dt>Days until payday (${shortDate(s.nextPayday)})</dt><dd>${s.daysToPayday}</dd></div>
      <div><dt>Per day, rounded down</dt><dd>${money(s.dailyPaise)}</dd></div>` : ''}
    </dl>
    ${s.upcomingBillGapPaise ? `<p>We’ve protected an additional ${money(s.upcomingBillGapPaise)} for bills due before your next payday.</p>` : ''}
    ${s.billGapPaise ? `<p>Bills and EMIs still need ${money(s.billGapPaise)} set aside. This can reduce the daily amount to zero even with money in a spending bucket.</p>` : ''}`);
}

function breakdown(parts) {
  if (!parts.some(p => p.amount > 0) || parts.some(p => p.amount < 0)) return '';
  return `<div class="split" aria-hidden="true">${parts.filter(p => p.amount > 0).map(p =>
    `<span style="flex:${p.amount};background:${p.color}"></span>`).join('')}</div>`;
}

function readyCash() {
  const rule = app.data.settings.overflow;
  const dest = rule && cat(rule.categoryId);
  if (!dest || app.period !== currentMonth()) return '';
  const reserve = cat(app.data.settings.surplusCategoryId);
  const excess = reserve && reserve.capPaise != null ? reserve.balancePaise - reserve.capPaise : 0;
  const ready = Math.max(0, dest.balancePaise);
  return `<section class="panel ready-cash">
    <div class="between"><h2>${esc(rule.label)}</h2><strong>${money(ready)}</strong></div>
    <p class="hint">${esc(dest.name)} · Cash still in your bank. Record a transfer only after the money leaves.</p>
    ${reserve ? `<div class="between stat"><span>${esc(reserve.name)} · bank cash</span><strong>${money(reserve.balancePaise)} / ${money(reserve.capPaise)}</strong></div>` : ''}
    <div class="row">${ready ? button('Record transfer','ready-transfer','','small primary') + button('Move instead','ready-move','','small ghost') : ''}
    ${excess > 0 ? button('Move '+money(excess)+' excess','move-excess','','small ghost') : ''}</div>
  </section>`;
}

function cashCard() {
  const d = app.data.derived;
  const balance = kind => app.data.categories.filter(c => type(c) === kind).reduce((n, c) => n + c.balancePaise, 0);
  const spending = balance('spending');
  const savings = balance('saving');
  const future = d.safety.futureReservedPaise;
  const fixed = balance('bill') + balance('loan');
  const investments = balance('investment');
  const canFund = !historical() && app.data.settings.planConfirmed !== false && (!d.allocation || d.allocation.remainingPaise > 0);
  const parts = [
    {label:'Spending buckets', amount:spending, color:'#133a29'},
    {label:'Cash savings', amount:savings, color:'#5ea83a'},
    {label:'Bills & EMIs', amount:fixed, color:'#f9ce3e'},
    {label:'Cash for investments', amount:investments, color:'#e54830'},
    {label:'Next cycle', amount:future, color:'#361b1a'},
    {label:'Unassigned', amount:d.unallocatedPaise, color:'#9b927f'}
  ].filter((p,j) => j < 3 || p.amount);
  return `<section class="panel cash">
    <div class="dossier-tabs">
      <span class="dossier-tab is-active">${icon('bank', 14)} Bank balance</span>
      ${button('Match bank', 'reconcile', '', 'pill-action')}
    </div>
    <div class="cash-body">
      <h2 class="cash-figure">${moneyHtml(d.bankBalancePaise)}</h2>
      ${parts.reduce((n,p) => n + p.amount, 0) === d.bankBalancePaise ? breakdown(parts) : ''}
      <div class="cash-stats">
        ${parts.map(p => `<div class="between stat"><span class="row"><i style="background:${p.color}"></i>${p.label}</span>
          <strong class="${p.amount < 0 ? 'negative' : ''}">${money(p.amount)}</strong></div>`).join('')}
      </div>
      <div class="cash-actions">
        <button type="button" class="action-tile" data-action="expense">${icon('up', 18)}<span>Expense</span></button>
        <button type="button" class="action-tile" data-action="income">${icon('in', 18)}<span>Income</span></button>
        <button type="button" class="action-tile" data-action="move">${icon('activity', 18)}<span>Move</span></button>
        ${canFund
          ? `<button type="button" class="action-tile is-accent" data-action="fund">${icon('plus', 18)}<span>${d.allocation ? 'Top up' : 'Fund'}</span></button>`
          : `<button type="button" class="action-tile" data-action="reconcile">${icon('bank', 18)}<span>Match</span></button>`}
      </div>
    </div>
  </section>`;
}

function spendingCard(c, target, idx = 0) {
  const spent = Math.max(0, app.data.derived.summary.spentByCategory[c.id] || 0);
  const over = c.balancePaise < 0;
  const pool = Math.max(target, c.balancePaise + spent);
  const pct = pool ? Math.max(0, c.balancePaise / pool * 100) : 0;
  const id = esc(c.id);
  const planned = !(c.includeInDailyGuide ?? !c.rollover);
  const tint = /^#[a-f0-9]{6}$/i.test(c.color) ? c.color : '#133a29';
  const statusTag = over ? 'Over budget' : planned ? 'Planned' : pool ? `${Math.round(pct)}% left` : 'Open';
  return `<article class="envelope-card ${over ? 'is-over' : ''} ${planned ? 'is-planned' : ''}" style="--tint:${tint}">
    <div class="envelope-tab-bar">
      <span class="envelope-tab"><em>${indexTag(idx)}</em><span>${statusTag}</span></span>
      ${over ? button('Cover','move',`data-to="${id}"`,'danger small envelope-cta') :
        button(icon('plus', 16), 'expense', `data-id="${id}" aria-label="Add ${esc(c.name)} expense"`, 'round envelope-plus')}
    </div>
    <button type="button" class="envelope-main" data-action="bucket" data-id="${id}">
      <div class="envelope-head">
        ${bucketIcon(c)}
        <strong class="envelope-name">${esc(c.name)}</strong>
      </div>
      <div class="envelope-balance">
        <strong class="${over ? 'negative' : ''}">${money(Math.abs(c.balancePaise))}</strong>
        <small>${over ? 'over' : 'left'}</small>
      </div>
      <span class="bar envelope-bar"><span style="width:${over ? 100 : pct}%;background:${over ? 'var(--vermilion)' : tint}"></span></span>
      <div class="envelope-meta">
        <span>${money(spent)} spent</span>
        <span>${target ? money(target) + ' budget' : 'No target'}</span>
      </div>
    </button>
  </article>`;
}

function commitmentRow(item, idx = 0) {
  const c = cat(item.categoryId);
  const id = esc(c.id);
  const isBill = ['bill','loan'].includes(item.type);
  const status = item.status === 'at-goal' ? 'Goal reached' : item.status === 'done'
    ? (isBill ? 'Paid' : item.type === 'saving' ? 'Saved' : 'Invested') : 'No payment scheduled';
  const action = {loan:'Record EMI', investment:'Invest', saving:'Transfer', bill:'Log payment'}[item.type];
  const pending = item.remainingPaise > 0;
  const details = [catBucketType(c).name];
  if (pending && item.dueDate) details.push('Due ' + shortDate(item.dueDate));
  if (item.overduePaise) details.push(money(item.overduePaise) + ' overdue from earlier cycles');
  if (pending && item.paidPaise > 0) details.push(money(item.paidPaise) + ' of ' + money(item.targetPaise) + ' complete');
  return `<div class="bucket-row commitment ${item.overduePaise ? 'is-overdue' : ''} ${pending ? 'is-pending' : 'is-settled'}" data-kind="${esc(item.type)}">
    <button class="bucket-main" data-action="bucket" data-id="${id}">
      <span class="band-index" aria-hidden="true">${indexTag(idx)}</span>
      ${bucketIcon(c)}
      <span class="bucket-copy">
        <span class="between"><strong>${esc(c.name)}</strong>
          <strong class="commitment-amount">${pending ? money(item.remainingPaise) + ' left' : status}</strong></span>
        <small class="${item.overduePaise ? 'negative' : ''}">${esc(details.join(' · '))}</small>
      </span>
    </button>
    ${pending ? button(action,'expense',`data-id="${id}"`,'small ghost commitment-action') : link('Details','bucket',`data-id="${id}"`,'right')}
  </div>`;
}

function commitmentsView() {
  const items = app.data.derived.commitments;
  const pending = items.filter(i => i.remainingPaise || i.overduePaise)
    .sort((a,b) => Number(!!b.overduePaise) - Number(!!a.overduePaise) || (a.dueDate || 'z').localeCompare(b.dueDate || 'z'));
  const types = bucketTypes().filter(bt => bt.kind === 'fixed');
  const filter = types.find(bt => bt.id === app.typeFilter);
  const filtered = filter ? items.filter(i => catBucketTypeId(cat(i.categoryId)) === filter.id) : items;
  const filterButton = (id,label,selected) => button(esc(label),'filter-type',`data-id="${esc(id)}" aria-pressed="${selected}"`,`type-chip ${selected ? 'active' : ''}`);
  return `<section class="obligations">
    <div class="section-masthead">
      <div>
        <span class="section-kicker">• 02 / Fixed commitments</span>
        <h2 tabindex="-1" id="bills-heading">Bills &amp; goals</h2>
      </div>
      ${toView('Monthly plan','plan')}
    </div>
    <div class="pending-items">${pending.length ? pending.map((item, idx) => commitmentRow(item, idx)).join('') : '<p class="empty-strip">All clear — no payments or goals outstanding this cycle.</p>'}</div>
    <details class="all-buckets" ${app.showCommitments ? 'open' : ''}>
      <summary>All commitments (${items.length})</summary>
      <div class="type-filter-bar">
        ${filterButton('all','All',!filter)}
        ${types.map(bt => filterButton(bt.id,bt.name,bt === filter)).join('')}
        ${button('+ New type','open-bucket-type','data-kind="fixed"','type-chip')}
      </div>
      <div class="commitment-stack">
        ${filtered.map((item, idx) => commitmentRow(item, idx)).join('') || '<p class="empty-strip">No buckets in this group yet.</p>'}
      </div>
      <div class="commitments-foot">
        ${button('+ Add bucket','quick-add-bucket',filter ? `data-type="${esc(filter.id)}"` : '', 'plain')}
      </div>
    </details>
  </section>`;
}

function wealthTotals() {
  const savings = active().filter(c => type(c) === 'saving')
    .reduce((n,c) => n + Math.max(0,c.balancePaise) + (c.externalSavedPaise ?? c.openingSavedPaise ?? 0), 0);
  const portfolio = app.data.derived.investmentTotals;
  const invested = portfolio.estimatedWorthPaise;
  return { savings, invested, total: savings + invested, complete: portfolio.worthComplete };
}

function wealthCard() {
  const w = wealthTotals();
  return `<section class="panel wealth-card">
    <div class="between wealth-card-head">
      <div>
        <span class="section-kicker">• Net reserves</span>
        <h2>Wealth</h2>
      </div>
      ${toView('View details','wealth')}
    </div>
    <div class="wealth-mini-grid">
      <div class="wealth-mini-tile"><span class="row">${icon('shield', 16)}Savings</span><strong>${tileMoney(w.savings)}</strong></div>
      <div class="wealth-mini-tile"><span class="row">${icon('trend', 16)}Investments</span><strong>${tileMoney(w.invested)}</strong></div>
    </div>
    ${!w.complete ? '<small class="wealth-note">Estimate only. Some investment values are missing or out of date.</small>' : ''}
  </section>`;
}

function dashboardView() {
  const d = app.data.derived;
  const targets = new Map((d.allocation?.items || d.plan.items).filter(i => i.reason !== 'surplus').map(i => [i.categoryId,i.targetPaise]));
  const spending = active().filter(c => type(c) === 'spending');
  const canFund = !historical() && app.data.settings.planConfirmed !== false && (!d.allocation || d.allocation.remainingPaise > 0);
  return `
    <div class="hero-stage">
      <div class="stage-inner">
        ${pageHead('Overview', '', monthPicker(), '• Salary ledger')}
        ${notice()}
        <div class="hero-diptych">
          ${guide()}
          ${cashCard()}
        </div>
      </div>
    </div>
    <div class="overview-body">
      <section class="spending">
        <div class="section-masthead">
          <div>
            <span class="section-kicker">• 01 / Everyday envelopes</span>
            <h2>Spending buckets</h2>
          </div>
          <div class="section-masthead-actions">
            <small class="spent-pill">${money(d.summary.grossSpentPaise)} spent incl. bills</small>
            ${link('Move money','move','','activity')}
            ${button('+ Add bucket','quick-add-bucket','data-type="spending"','small ghost')}
          </div>
        </div>
        ${d.safety.billGapPaise > 0 ? `<p class="hint bill-gap-note">Bills and EMIs need ${money(d.safety.billGapPaise)} more. ${button('Review bills', 'review-bills', '', 'plain')}</p>` : ''}
        <div class="spending-grid">
          ${spending.map((c, idx) => spendingCard(c, targets.get(c.id) || 0, idx)).join('') || '<p class="empty empty-wide">Add a bucket for everyday spending.</p>'}
        </div>
      </section>
      <div class="overview-spread">
        ${commitmentsView()}
        <div class="side-stack">
          ${readyCash()}
          ${wealthCard()}
          ${recentActivity()}
          ${canFund && d.unallocatedPaise <= 0 ? button(d.allocation ? 'Review top-up' : 'Review funding', 'fund', '', 'ghost wide') : ''}
        </div>
      </div>
    </div>`;
}

function wealthView() {
  const w = wealthTotals();
  const d = app.data.derived;
  const savings = active().filter(c => type(c) === 'saving');
  const gain = d.investmentTotals.gainPaise;
  const share = w.total > 0 ? w.invested / w.total * 100 : 0;
  const savingType = bucketTypes().find(bt => bt.behavior === 'saving')?.id || 'saving';
  return `
    <div class="page-stage">
      <div class="stage-inner">
        ${pageHead('Savings & investments', '', monthPicker(), '• Portfolio & reserves')}
        ${app.period !== currentMonth() ? button('Back to this cycle', 'this-month', '', 'plain stage-back') : ''}
      </div>
    </div>
    <div class="page-body">
      ${readyCash()}
      <div class="wealth-grid">
        <section class="panel holdings">
          <span class="section-kicker">• Savings and holdings</span>
          <h2>Combined value${w.complete ? '' : ' · estimate'}</h2>
          <div class="holdings-main">
            <div class="ring" style="--portion:${share}%;--characters:${money(w.total).length};${w.total ? '' : 'background:rgba(251,245,230,0.2)'}"><strong>${moneyHtml(w.total)}</strong></div>
            <div class="holdings-legend">
              <div class="holdings-item">
                <div class="row"><i style="background:var(--marigold)"></i>Investments</div>
                <strong>${tileMoney(w.invested)}</strong>
              </div>
              <div class="holdings-item">
                <div class="row"><i style="background:var(--pistachio)"></i>Savings</div>
                <strong>${tileMoney(w.savings)}</strong>
              </div>
            </div>
          </div>
          <div class="between stat"><span>${d.investmentTotals.gainComplete ? 'Investment gain / loss' : 'Known gain / loss'}</span>
            <strong class="${gain < 0 ? 'negative' : 'positive'}">${gain == null ? '—' : (gain > 0 ? '+' : '') + money(gain)}</strong></div>
          ${!w.complete ? '<small>Uses current values or net contributions where known. Refresh stale holdings for an accurate total.</small>' : ''}
        </section>
        <section class="panel savings-dossier">
          <div class="between">
            <div>
              <span class="section-kicker">• Bank &amp; external</span>
              <h2>Savings goals</h2>
            </div>
            ${button('+ Add goal','quick-add-bucket',`data-type="${esc(savingType)}"`,'plain')}
          </div>
          ${savings.map(c => {
            const external = c.externalSavedPaise ?? c.openingSavedPaise ?? 0;
            const saved = Math.max(0,c.balancePaise) + external;
            const target = d.commitments.find(i => i.categoryId === c.id);
            return `<div class="bucket-row"><button class="bucket-main" data-action="bucket" data-id="${esc(c.id)}">
              ${bucketIcon(c)}<span class="bucket-copy">
                <span class="between"><strong>${esc(c.name)}</strong><strong>${money(saved)}</strong></span>
                <small>${money(c.balancePaise)} in bank · ${money(external)} outside</small>
                ${target?.targetPaise ? `<span class="bar"><span style="width:${100 * Math.max(0,target.status === 'at-goal' ? 1 : target.progress)}%"></span></span>
                  <small>${target.status === 'at-goal' ? 'Goal reached' : money(target.paidPaise) + ' of ' + money(target.targetPaise) + ' this cycle'}</small>` : ''}
              </span>${icon('right')}</button></div>`;
          }).join('') || '<p class="hint">Add a savings bucket to track your progress.</p>'}
          <div class="dossier-foot">${toView('Manage monthly plan','plan')}</div>
        </section>
      </div>
      ${investmentView()}
    </div>`;
}

function investmentView() {
  const investments = app.data.derived.investments;
  const commitments = new Map(app.data.derived.commitments.map(c => [c.categoryId, c]));
  const netInv = i => i.netInvestedPaise ?? Math.max(0, (i.openingCostPaise || 0) + (i.putInPaise || 0) - (i.tookOutPaise || 0));
  const totalInvested = investments.reduce((n, i) => n + netInv(i), 0);
  const portfolio = app.data.derived.investmentTotals;
  const totalWorth = portfolio.estimatedWorthPaise;
  const totalCashWaiting = investments.reduce((n, i) => n + Math.max(0, cat(i.categoryId)?.balancePaise || 0), 0);
  const knownGains = investments.filter(i => i.gainPaise != null);
  const totalGain = knownGains.length ? knownGains.reduce((n, i) => n + i.gainPaise, 0) : null;
  const invBucketType = bucketTypes().find(bt => bt.behavior === 'investment')?.id || 'investment';

  return `
    <section class="panel investment-panel">
      <div class="panel-head">
        <div>
          <h2>Investment holdings (${investments.length})</h2>
          <p class="panel-sub">Update the market value after a contribution or withdrawal to see your gain or loss.</p>
        </div>
        <div class="panel-head-actions">
          ${button('+ Add investment', 'quick-add-bucket', `data-type="${esc(invBucketType)}"`, 'small primary')}
        </div>
      </div>

      ${investments.length ? `
        <div class="investment-summary-bar investment-summary-4">
          <div>
            <span>Cash awaiting transfer</span>
            <strong>${tileMoney(totalCashWaiting)}</strong>
          </div>
          <div>
            <span>Net invested</span>
            <strong>${tileMoney(totalInvested)}</strong>
          </div>
          <div class="is-highlight">
            <span>${portfolio.worthComplete ? 'Portfolio market worth' : 'Portfolio value · incomplete'}</span>
            <strong>${tileMoney(totalWorth)}</strong>
          </div>
          <div>
            <span>${portfolio.gainComplete ? 'Total gain / loss' : `Known gain / loss (${portfolio.gainCount}/${portfolio.count})`}</span>
            <strong class="${totalGain > 0 ? 'positive' : totalGain < 0 ? 'negative' : ''}">${totalGain == null ? '—' : tileMoney(totalGain, true)}</strong>
          </div>
        </div>
        <div class="investment-list">
          ${investments.map(i => {
            const c = cat(i.categoryId);
            const commitment = commitments.get(i.categoryId);
            const cashInBucket = c?.balancePaise || 0;
            const investedPrincipal = netInv(i);
            const gain = i.gainPaise;
            const gainText = gain == null
              ? (i.worthStale ? 'Update worth' : i.worthPaise == null ? 'Enter worth' : 'Set prior cost')
              : `${gain >= 0 ? '+' : ''}${money(gain)}`;
            return `
              <div class="investment-row">
                ${bucketIcon(i)}
                <div class="investment-name">
                  <button type="button" class="commitment-name" data-action="bucket" data-id="${i.categoryId}">
                    <strong>${esc(i.name)}${i.archived ? '<span class="paused">Paused</span>' : ''}</strong>
                  </button>
                  <small>${commitment?.targetPaise ? `Monthly plan: ${money(commitment.targetPaise)}/mo · ` : ''}${i.worthStale
                    ? 'Transfer recorded · update market worth'
                    : `Contributions: ${money(i.putInPaise || 0)}${i.openingCostPaise ? ` + Prior: ${money(i.openingCostPaise)}` : ''}`}</small>
                </div>
                <div class="investment-metrics">
                  <div class="investment-metric">
                    <span>Cash in bucket</span>
                    <strong>${money(cashInBucket)}</strong>
                  </div>
                  <div class="investment-metric">
                    <span>Net invested</span>
                    <strong>${money(investedPrincipal)}</strong>
                  </div>
                  <div class="investment-metric">
                    <span>${i.worthStale ? 'Last known worth' : i.worthDate ? `Worth · ${shortDate(i.worthDate)}` : 'Value unavailable'}</span>
                    <strong>${i.worthPaise == null ? '—' : money(i.worthPaise)}</strong>
                  </div>
                  <div class="investment-metric">
                    <span>Gain / loss</span>
                    <strong class="${gain > 0 ? 'positive' : gain < 0 ? 'negative' : ''}">${gainText}</strong>
                  </div>
                </div>
                <div class="investment-actions">
                  ${!i.archived ? button('Invest', 'expense', `data-id="${i.categoryId}"`, 'small ghost') : ''}
                  ${button('Withdraw', 'withdraw', `data-id="${i.categoryId}"`, 'small ghost')}
                  ${button('Update worth', 'worth', `data-id="${i.categoryId}"`, 'small ghost')}
                </div>
              </div>`;
          }).join('')}
        </div>` : `<p class="empty">No investment buckets yet. Click <strong>+ Add investment</strong> to track SIPs, PPF, stocks, or gold.</p>`}
    </section>`;
}

function recentActivity() {
  const rows = app.data.transactions.filter(t => cycleKey(t.date) === app.period)
    .sort((a, b) => `${b.date}${b.createdAt || ''}`.localeCompare(`${a.date}${a.createdAt || ''}`))
    .slice(0, 4);

  return `
    <section class="panel recent-panel">
      <div class="between recent-head">
        <div>
          <span class="section-kicker">• 03 / Journal</span>
          <h2>Recent activity</h2>
        </div>
        ${toView('View all','transactions')}
      </div>
      ${rows.length
        ? `<div class="recent-list">
            ${rows.map(t => {
              const c = cat(t.categoryId);
              const incoming = t.direction === 'in';
              const tag = t.startsCycle ? 'Salary · cycle start' : t.kind === 'income' ? 'Income' : t.kind === 'adjustment' ? 'Balance correction' : t.kind === 'transfer' ? (incoming ? 'Withdrawal' : 'Transfer out') : (incoming ? 'Refund' : 'Expense');
              return `
                <button class="recent-row" type="button" data-action="edit" data-id="${t.id}">
                  ${c ? bucketIcon(c) : `<span class="bucket-icon ${incoming ? 'is-in' : 'is-out'}" aria-hidden="true">${icon(incoming ? 'in' : 'up', 18)}</span>`}
                  <span class="recent-main">
                    <strong>${esc(t.description)}${t._pending ? ' <span class="pending-tag">Syncing</span>' : ''}</strong>
                    <small>${shortDate(t.date)} · ${esc(c?.name || tag)}</small>
                  </span>
                  <strong class="${incoming ? 'positive' : ''}">${incoming ? '+' : '−'}${money(t.amountPaise)}</strong>
                </button>`;
            }).join('')}
          </div>`
        : `<p class="empty">No transactions in ${monthName(app.period)} yet.</p>`}
    </section>`;
}

/* ------------------------------------------------------------------ */
/* Plan View (Bucket Types + Self-Adjusting Percentage Sliders)       */
/* ------------------------------------------------------------------ */

function bucketTypeRulesBadges(bt) {
  const behaviorLabel = {
    bill: 'Bill payment',
    loan: 'Loan / EMI',
    saving: 'Bank savings reserve',
    investment: 'Investment portfolio',
    spending: 'Daily spending (%)'
  }[bt.behavior] || bt.behavior;
  const parts = [
    behaviorLabel,
    bt.defaultRollover ? 'Default: Rolls over leftover' : 'Default: Resets monthly',
    bt.defaultCapPaise != null ? `Default cap: ${money(bt.defaultCapPaise)}` : '',
    bt.defaultDueDay ? `Default due day: ${bt.defaultDueDay}` : '',
    `Priority ${bt.priority || 2}`
  ].filter(Boolean);
  return parts.map(p => `<span class="rule-badge">${esc(p)}</span>`).join('');
}

function planView() {
  const s = app.data.settings;
  const allTypes = bucketTypes();
  const fixedTypes = allTypes.filter(bt => bt.kind === 'fixed');
  const flexTypes = allTypes.filter(bt => bt.kind === 'flex');

  return `
    <form data-form="plan" id="plan-form" novalidate>
      <div class="page-stage plan-stage">
        <div class="stage-inner">
          ${pageHead(
            'Monthly plan',
            'Decide how to split your salary.',
            `<span class="stage-cycle-tag">${icon('calendar', 15)}<span>${monthName(currentMonth())}</span></span>`,
            '• Salary blueprint'
          )}

          ${s.planConfirmed === false ? `
            <div class="notice warn flow-banner">
              <div class="notice-copy">
                <span class="step-pill">Step 2 of 2 · Customize your plan</span>
                <strong>Adjust your plan for this cycle, then select Save plan.</strong>
                <p>Adjust your expected salary and bucket amounts below. You can add multiple buckets under any Bucket Type (like Investments or Bills), configure Bucket Type rules, and drag the self-adjusting spending sliders.</p>
              </div>
            </div>` : ''}

          <div class="plan-controls">
            ${amountField('Expected monthly take-home salary', 'income', rupees(s.monthlyIncomePaise))}
            <label class="field">
              <span>Usual payday (day of month)</span>
              <input name="payday" type="number" min="1" max="31" step="1" value="${s.paydayDay}" required>
            </label>
            <div class="plan-control-note">
              <span class="eyebrow">How the plan works</span>
              <strong>Salary − fixed amounts = spending budget</strong>
              <small>Changing a spending share adjusts the unlocked buckets to keep the total at 100%.</small>
            </div>
          </div>
          <p class="hint plan-hint">Funding rules apply next cycle. Daily guide choices apply immediately. New bills start when due. To adjust this cycle’s bill, open it in Overview.${s.paydayCycles ? ` Current cycle runs ${monthName(currentMonth())}.` : ''}</p>
        </div>
      </div>

      <div class="page-body">
        <div id="plan-summary" class="plan-summary"></div>

        <div class="plan-waterfall-group">
          <div class="waterfall-banner">
            <div class="waterfall-banner-top">
              <div>
                <span class="step-pill">01 · Fixed amounts</span>
                <h2>Bills, savings &amp; investments</h2>
                <p>Set the rupee amount for each bucket. Open Type rules to change funding priority and rollover defaults.</p>
              </div>
              ${button('+ Add Fixed Bucket Type', 'open-bucket-type', 'data-kind="fixed"', 'small ghost')}
            </div>
          </div>

          ${fixedTypes.map((bt, idx) => {
            const items = active().filter(c => catBucketTypeId(c) === bt.id);
            return `
              <section class="plan-section" data-bt-section="${esc(bt.id)}" data-behavior="${esc(bt.behavior || 'bill')}">
                <div class="plan-section-head">
                  <div>
                    <div class="plan-section-title">
                      <span class="band-index">${indexTag(idx)}</span>
                      ${bucketIcon(bt)}
                      <h3>${esc(bt.name)}</h3>
                      <span class="plan-count" data-bt-count="${esc(bt.id)}">${items.length} bucket${items.length === 1 ? '' : 's'}</span>
                      <span class="plan-type-subtotal" data-bt-subtotal="${esc(bt.id)}"></span>
                    </div>
                    <p>${esc(bt.description || '')}</p>
                    <div class="rule-badge-row">${bucketTypeRulesBadges(bt)}</div>
                  </div>
                  <div class="plan-section-actions">
                    ${button(icon('settings', 15) + 'Type rules', 'open-bucket-type', `data-id="${esc(bt.id)}"`, 'small ghost')}
                    ${button(`+ Add bucket`, 'add-row', `data-type="${esc(bt.id)}"`, 'small primary')}
                  </div>
                </div>
                <div class="plan-rows" data-plan-type="${esc(bt.id)}">
                  ${items.map(planRow).join('')}
                </div>
              </section>`;
          }).join('')}
        </div>

        <div class="plan-waterfall-group">
          <div class="waterfall-banner">
            <div class="waterfall-banner-top">
              <div>
                <span class="step-pill">02 · Percentage shares</span>
                <h2>Spending buckets</h2>
                <p>Drag any slider or type a percentage—the other unlocked spending buckets automatically rebalance so the total stays at 100%. Use the lock button to keep a bucket’s share fixed.</p>
              </div>
              <div class="plan-section-actions">
                ${button('Split evenly', 'even-percents', '', 'small ghost')}
                ${button('+ Add % Bucket Type', 'open-bucket-type', 'data-kind="flex"', 'small ghost')}
              </div>
            </div>
          </div>

          ${flexTypes.map((bt, idx) => {
            const items = active().filter(c => catBucketTypeId(c) === bt.id);
            return `
              <section class="plan-section" data-bt-section="${esc(bt.id)}" data-behavior="${esc(bt.behavior || 'spending')}">
                <div class="plan-section-head">
                  <div>
                    <div class="plan-section-title">
                      <span class="band-index">${indexTag(fixedTypes.length + idx)}</span>
                      ${bucketIcon(bt)}
                      <h3>${esc(bt.name)}</h3>
                      <span class="plan-count" data-bt-count="${esc(bt.id)}">${items.length} bucket${items.length === 1 ? '' : 's'}</span>
                      <span class="plan-type-subtotal" data-bt-subtotal="${esc(bt.id)}"></span>
                    </div>
                    <p>${esc(bt.description || '')}</p>
                    <div class="rule-badge-row">${bucketTypeRulesBadges(bt)}</div>
                  </div>
                  <div class="plan-section-actions">
                    ${button(icon('settings', 15) + 'Type rules', 'open-bucket-type', `data-id="${esc(bt.id)}"`, 'small ghost')}
                    ${button('+ Add bucket', 'add-row', `data-type="${esc(bt.id)}"`, 'small primary')}
                  </div>
                </div>
                <div class="plan-rows" data-plan-type="${esc(bt.id)}">
                  ${items.map(planRow).join('')}
                </div>
              </section>`;
          }).join('')}
        </div>

        <section class="panel plan-advanced">
          <div class="plan-advanced-head">
            <div>
              <span class="section-step">03 · Leftovers</span>
              <h3>Where should extra cash go?</h3>
              <p class="hint">After funding your plan, fill this bucket first. Choose savings to set a cash limit and direct the rest elsewhere.</p>
            </div>
            <label class="field">
              <span>Send surplus to first</span>
              <select name="surplus">
                <option value="">Keep in Unassigned</option>
                <optgroup label="Split equally across a bucket type">
                  ${allTypes.filter(bt => bt.allowSurplus && !['bill', 'spending'].includes(bt.behavior) && active().some(c => catBucketTypeId(c) === bt.id)).map(bt => `<option value="type:${esc(bt.id)}" ${s.surplusCategoryId === `type:${bt.id}` ? 'selected' : ''}>All buckets in ${esc(bt.name)} (split equally)</option>`).join('')}
                </optgroup>
                <optgroup label="Single bucket">
                  ${active().filter(c => {
                    const bt = catBucketType(c);
                    return bt?.allowSurplus !== undefined ? bt.allowSurplus && !['bill', 'spending'].includes(type(c)) : ['saving', 'investment'].includes(type(c));
                  }).map(c => `<option value="${c.id}" ${s.surplusCategoryId === c.id ? 'selected' : ''}>${esc(c.name)} (${esc(catBucketType(c).name)})</option>`).join('')}
                </optgroup>
              </select>
            </label>
          </div>
          <div class="overflow-rule" ${type(cat(s.surplusCategoryId) || {}) === 'saving' ? '' : 'hidden'}>
            <div class="form-grid">
              ${amountField('Cash limit in this bucket', 'reserveLimit', rupees(cat(s.surplusCategoryId)?.capPaise), false, 'No limit')}
              <label class="field"><span>When full, send extra cash to</span>
                <select name="overflowTo">
                  <option value="">Keep in Unassigned</option>
                  ${active().filter(c=>['saving','investment'].includes(type(c)) && !c.targetPaise && c.rollover && c.capPaise == null).map(c=>`<option value="${esc(c.id)}" ${s.overflow?.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
                  <option value="new:investment">+ New investment bucket</option>
                  <option value="new:saving">+ New savings bucket</option>
                </select>
              </label>
            </div>
            <div class="form-grid" data-overflow-details ${s.overflow ? '' : 'hidden'}>
              <label class="field" data-new-destination hidden><span>Bucket name</span><input name="overflowName" maxlength="40" value="Short-term investment"></label>
              <label class="field"><span>Display label</span><input name="readyLabel" maxlength="40" value="${esc(s.overflow?.label || 'Ready to invest')}"></label>
            </div>
            <p class="hint" data-flow-hint>Leave the limit blank to keep saving here. Overflow buckets have no fixed monthly payment. Money stays in your bank until you transfer it.</p>
          </div>
        </section>

        <div class="plan-save" ${app.dirty || s.planConfirmed === false ? '' : 'hidden'}>
          <div>
            <strong>${s.planConfirmed === false ? 'Save your plan to finish setup.' : 'You have unsaved changes to your monthly plan.'}</strong>
            <p class="fine">Applies when you next fund a cycle. Existing funded budgets keep their snapshot.</p>
          </div>
          <button class="btn primary" type="submit">${s.planConfirmed === false ? 'Save plan & continue' + icon('arrow', 16) : 'Save plan'}</button>
        </div>
      </div>
    </form>`;
}

function billScheduleFields(c = {}) {
  return `<label class="field"><span>Bill frequency (amount per payment)</span>
    <select name="frequency">${[['monthly','Monthly'],['quarterly','Every 3 months'],['yearly','Yearly'],['once','One-off']].map(([v,l]) => `<option value="${v}" ${(c.frequency || 'monthly') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="field"><span>First due month</span><input name="startPeriod" type="month" value="${c.startPeriod || (c.id ? '' : currentMonth())}"></label>
    <label class="field"><span>Last due month (optional)</span><input name="endPeriod" type="month" value="${c.endPeriod || ''}"></label>`;
}

function priorityField(c = {}) {
  return `<label class="field"><span>Funding priority</span><select name="priority"><option value="">Type default</option>${[1,2,3,4].map(v => `<option value="${v}" ${c.priority === v ? 'selected' : ''}>${v}${v === 1 ? ' — first' : v === 4 ? ' — last' : ''}</option>`).join('')}</select></label>`;
}

function planRuleSummary(c) {
  return [
    c.kind === 'flex' ? 'Self-adjusting % share' : ['bill', 'loan'].includes(c.type) ? `₹ per ${c.frequency || 'monthly'} payment` : 'Fixed ₹ / month',
    ['bill','loan'].includes(c.type) ? 'Carries unpaid amounts' : c.rollover ? 'Rolls over unused cash' : 'Resets monthly',
    !['bill','loan'].includes(c.type) && c.capPaise != null ? `Cap ${money(c.capPaise)}` : '',
    c.dueDay ? `Due day ${c.dueDay}` : ''
  ].filter(Boolean).join(' · ');
}

function planRow(c) {
  const optionsId = `options-${c.id || Math.random().toString(36).slice(2, 9)}`;
  const btId = catBucketTypeId(c);
  const bt = findBucketType(btId) || { id: btId, behavior: type(c), kind: c.kind || (type(c) === 'spending' ? 'flex' : 'fixed'), icon: '🏷️', color: '#23735f' };
  const behavior = bt.behavior || type(c);
  const fixed = bt.kind !== 'flex' && behavior !== 'spending';
  const paid = (app.data.billOverrides || []).some(b => b.categoryId === c.id && b.period === app.period && b.settled);
  const showOnboardingPaid = app.data.settings.planConfirmed === false && ['bill', 'loan'].includes(behavior);
  const pctVal = fixed ? 0 : Number(c.percent ?? 0);

  const sameKindTypes = bucketTypes().filter(item => item.behavior === behavior);

  return `
    <div class="plan-line ${fixed ? 'is-fixed-line' : 'is-flex-line'}" data-cat="${esc(c.id || '')}" data-type="${esc(behavior)}" data-bucket-type="${esc(bt.id)}" data-kind="${fixed ? 'fixed' : 'flex'}" data-locked="false" data-icon="${esc(c.icon || bt.icon || '🏷️')}" data-color="${esc(c.color || bt.color || '#23735f')}">
      <div class="plan-line-main">
        <span class="plan-icon" style="background:${esc(c.color || bt.color || '#23735f')}18">${bucketSymbol(c.icon || bt.icon || '🏷️')}</span>
        <div class="plan-name">
          <input name="name" value="${esc(c.name || '')}" placeholder="Bucket name (e.g. ${behavior === 'investment' ? 'Nifty 50 SIP, PPF, Gold' : 'Name'})" maxlength="40" aria-label="Bucket name" required>
          <small>${esc(planRuleSummary(c))}</small>
        </div>
        ${!fixed ? `
          <div class="plan-slider-wrap">
            <button type="button" class="lock-btn" data-action="lock-percent" title="Lock or unlock this bucket's percentage" aria-label="Lock percentage" aria-pressed="false">${icon('unlock', 17)}</button>
            <input type="range" class="percent-slider" min="0" max="100" step="0.01" value="${esc(pctVal)}" aria-label="Percentage slider">
            <span class="plan-calc-rupees" data-plan-rupees></span>
          </div>` : ''}
        <div class="money-input">
          <span>${fixed ? '₹' : '%'}</span>
          <input name="${fixed ? 'target' : 'percent'}" value="${fixed ? rupees(c.targetPaise || 0) : pctVal}" type="number" min="0" ${fixed ? 'step="10"' : 'max="100" step="0.01"'} inputmode="decimal" aria-label="${fixed ? 'Monthly amount' : 'Spending share'}" required>
        </div>
        <button class="btn small ghost plan-opt-btn" type="button" data-action="row-options" aria-controls="${optionsId}" aria-expanded="${showOnboardingPaid ? 'true' : 'false'}" aria-label="Options for ${esc(c.name || 'bucket')}">Rules ${showOnboardingPaid ? '▴' : '▾'}</button>
      </div>
      <details id="${optionsId}" ${showOnboardingPaid ? 'open' : ''}>
        <summary hidden>Options</summary>
        <div class="plan-options">
          <div class="plan-options-grid">
            <label class="field small-field">
              <span>Icon</span>
              ${iconField(c.icon || bt.icon || '🏷️', 'rowIcon')}
            </label>
            <label class="field small-field">
              <span>Color</span>
              <input name="rowColor" type="color" value="${esc(c.color || bt.color || '#23735f')}" aria-label="Color">
            </label>
            ${sameKindTypes.length > 1 ? `
              <label class="field">
                <span>Bucket type</span>
                <select name="rowBucketType">
                  ${sameKindTypes.map(item => `<option value="${esc(item.id)}" ${item.id === bt.id ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}
                </select>
              </label>` : ''}
            ${priorityField(c)}
            <div ${['bill','loan'].includes(behavior)?'hidden':''}>${amountField('Funding cap (optional)', 'cap', rupees(c.capPaise), false, 'No limit')}</div>
            ${behavior === 'investment' ? amountField('Already invested before Khaata', 'openingCost', c.openingCostPaise ? rupees(c.openingCostPaise) : '', false, '0') : ''}
            ${behavior === 'saving' ? amountField('Opening external savings (before Khaata)', 'openingSaved', c.openingSavedPaise ? rupees(c.openingSavedPaise) : '', false, '0') : ''}
            ${['bill', 'loan'].includes(behavior) ? `
              ${billScheduleFields(c)}
              <label class="field">
                <span>Due day of month (1–31)</span>
                <input name="dueDay" type="number" min="1" max="31" step="1" placeholder="Optional" value="${c.dueDay || ''}">
              </label>` : ''}
          </div>
          <div class="plan-options-bar">
            <div class="plan-options-checks">
              <label class="check" ${['bill','loan'].includes(behavior)?'hidden':''}>
                <input name="rollover" type="checkbox" ${c.rollover ? 'checked' : ''}>
                Keep leftover cash for next cycle
              </label>
              ${behavior === 'spending' ? `<label class="check"><input name="includeInDailyGuide" type="checkbox" ${(c.includeInDailyGuide ?? !c.rollover) ? 'checked' : ''}>Include in daily spending guide</label>` : ''}
              ${['bill', 'loan'].includes(behavior) && app.data.settings.planConfirmed === false ? `
                <label class="check highlight-check">
                  <input name="alreadyPaid" type="checkbox" ${paid ? 'checked' : ''}>
                  Already paid before starting balance
                </label>` : ''}
            </div>
            ${button('Remove bucket', 'remove-row', c.balancePaise ? 'disabled title="Move the balance to another bucket first"' : '', 'small ghost danger-text')}
          </div>
        </div>
      </details>
    </div>`;
}

/**
 * Self-adjusting percentages: keeps all flexible spending buckets summing to 100%
 * whenever a slider or percentage input is changed, or when rows are added/removed.
 */
function rebalancePercentages(changedRow = null, sourceInput = null, evenly = false) {
  const rows = $$('.plan-line[data-kind="flex"]', $('#plan-form'));
  const value = row => Number($('[name=percent]', row).value || 0);
  const write = (row, units) => {
    const number = $('[name=percent]', row);
    const percent = units / 100;
    if (number !== sourceInput || value(row) !== percent) number.value = percent;
    $('.percent-slider', row).value = percent;
  };
  const others = rows.filter(row => row !== changedRow);
  const unlocked = others.filter(row => row.dataset.locked !== 'true');
  const locked = others.filter(row => row.dataset.locked === 'true');
  let available = Math.max(0, 10000 - locked.reduce((n,row) => n + Math.round(value(row) * 100), 0));
  if (changedRow) {
    const requested = Math.round(Number(sourceInput?.value ?? value(changedRow)) * 100);
    const units = unlocked.length ? Math.max(0, Math.min(available, requested)) : available;
    write(changedRow, units);
    available -= units;
  }
  const shares = splitUnits(available, unlocked.map(row => evenly ? 1 : value(row)));
  unlocked.forEach((row,i) => write(row, shares[i]));
}

function syncOverflow(form, input) {
  const fields = form.elements;
  const row = fields.surplus.value && $$('.plan-line',form).find(r => r.dataset.cat === fields.surplus.value);
  const panel = $('.overflow-rule',form);
  panel.hidden = !row || row.dataset.type !== 'saving';
  if (panel.hidden) return;
  const cap = $('[name=cap]',row);
  if (input === fields.reserveLimit) cap.value = input.value;
  else fields.reserveLimit.value = cap.value;
  const choice = fields.overflowTo.value;
  $('[data-overflow-details]',form).hidden = !choice;
  $('[data-new-destination]',form).hidden = !choice.startsWith('new:');
  if (input === fields.overflowTo) {
    const saving = choice === 'new:saving' || cat(choice)?.type === 'saving';
    if (['Short-term investment','Extra savings'].includes(fields.overflowName.value)) fields.overflowName.value = saving ? 'Extra savings' : 'Short-term investment';
    if (['Ready to invest','Ready to save'].includes(fields.readyLabel.value)) fields.readyLabel.value = saving ? 'Ready to save' : 'Ready to invest';
  }
  const limit = cap.value === '' ? null : paise(cap.value);
  const name = $('[name=name]',row).value;
  const destination = choice && $$('.plan-line', form).find(r => r.dataset.cat === choice);
  const dest = choice.startsWith('new:') ? fields.overflowName.value : destination ? $('[name=name]', destination).value : 'Unassigned';
  $('[data-flow-hint]',form).textContent = limit == null
    ? (choice ? 'Enter a cash limit to use overflow.' : 'No limit. All extra cash stays in ' + name + '.')
    : `Keep up to ${money(limit)} in ${name}. Extra cash goes to ${dest} when funding is complete. ` +
      (choice ? 'No fixed payment. Cash stays in your bank until you record a transfer.' : '');
}

function collectPlan() {
  const f = $('#plan-form');
  const choice = $('.overflow-rule',f).hidden ? '' : f.elements.overflowTo.value;
  return {
    overflow: choice ? {label:f.elements.readyLabel.value, ...(choice.startsWith('new:')
      ? {createType:choice.slice(4), name:f.elements.overflowName.value} : {categoryId:choice})} : null,
    monthlyIncomePaise: paise(f.elements.income.value),
    paydayDay: Number(f.elements.payday.value),
    surplusCategoryId: f.elements.surplus.value || null,
    period: app.period,
    categories: $$('.plan-line', f).map(row => {
      const btId = $('[name=rowBucketType]', row)?.value || row.dataset.bucketType || row.dataset.type;
      const bt = findBucketType(btId);
      const behavior = bt?.behavior || row.dataset.type;
      const icon = $('[name=rowIcon]', row)?.value.trim() || row.dataset.icon || '🏷️';
      const color = $('[name=rowColor]', row)?.value || row.dataset.color || '#23735f';
      return {
        id: row.dataset.cat || undefined,
        kind: row.dataset.kind === 'flex' ? 'flex' : 'fixed',
        type: behavior,
        bucketTypeId: btId,
        name: $('[name=name]', row).value.trim(),
        targetPaise: $('[name=target]', row) ? paise($('[name=target]', row).value) : 0,
        percent: Number($('[name=percent]', row)?.value || 0),
        rollover: $('[name=rollover]', row).checked,
        capPaise: $('[name=cap]', row).value === '' ? null : paise($('[name=cap]', row).value),
        dueDay: Number($('[name=dueDay]', row)?.value) || null,
        frequency: $('[name=frequency]', row)?.value || 'monthly',
        startPeriod: $('[name=startPeriod]', row)?.value || null,
        endPeriod: $('[name=endPeriod]', row)?.value || null,
        priority: $('[name=priority]', row)?.value ? Number($('[name=priority]', row).value) : null,
        includeInDailyGuide: Boolean($('[name=includeInDailyGuide]', row)?.checked),
        openingCostPaise: $('[name=openingCost]', row) && $('[name=openingCost]', row).value !== '' ? paise($('[name=openingCost]', row).value) : undefined,
        openingSavedPaise: $('[name=openingSaved]', row) && $('[name=openingSaved]', row).value !== '' ? paise($('[name=openingSaved]', row).value) : undefined,
        alreadyPaid: Boolean($('[name=alreadyPaid]', row)?.checked),
        icon,
        color
      };
    })
  };
}

function updatePlanTotal() {
  const f = $('#plan-form');
  if (!f) return;
  const p = collectPlan();
  const previewPeriod = app.period >= currentMonth() ? app.period : currentMonth();
  const fixed = p.categories.filter(c => c.kind === 'fixed').reduce((n, c) => n + (['bill', 'loan'].includes(c.type) ? scheduledAmount(c, previewPeriod, app.data.settings) : c.targetPaise), 0);
  const peak = peakFixedPlan(p.categories, currentMonth(), app.data.settings);
  const share = p.categories.filter(c => c.kind === 'flex').reduce((n, c) => n + c.percent, 0);
  const hasFlex = p.categories.some(c => c.kind === 'flex');
  const shareValid = !hasFlex || Math.round(share * 100) === 10000;
  const valid = p.monthlyIncomePaise > 0 && peak.amountPaise <= p.monthlyIncomePaise && shareValid;
  const income = p.monthlyIncomePaise || 0;
  const spending = Math.max(0, income - fixed);
  const totalFor = type => p.categories.filter(c => c.type === type).reduce((sum,c) => sum + c.targetPaise, 0);
  const savings = totalFor('saving');
  const investments = totalFor('investment');
  const split = [
    {label:'Bills & EMIs', amount:fixed - savings - investments, color:'#f9ce3e'},
    {label:hasFlex ? 'Everyday' : 'Unplanned', amount:spending, color:'#133a29'},
    {label:'Savings', amount:savings, color:'#5ea83a'},
    {label:'Investments', amount:investments, color:'#e54830'}
  ];

  const amounts = splitUnits(spending, p.categories.filter(c => c.kind === 'flex').map(c => c.percent));
  let flexIndex = 0;
  for (const [i, row] of $$('.plan-line', f).entries()) {
    const c = p.categories[i];
    $('.plan-name small', row).textContent = planRuleSummary(c);
    const preview = $('[data-plan-rupees]', row);
    if (preview) preview.textContent = `≈ ${money(amounts[flexIndex++])} / mo`;
  }

  for (const section of $$('[data-bt-section]', f)) {
    const btId = section.dataset.btSection;
    const subtotalEl = $(`[data-bt-subtotal="${btId}"]`, section);
    const countEl = $(`[data-bt-count="${btId}"]`, section);
    const rows = $$('.plan-line', section);
    if (countEl) countEl.textContent = `${rows.length} bucket${rows.length === 1 ? '' : 's'}`;
    if (!subtotalEl) continue;
    const bt = findBucketType(btId);
    if (bt?.kind === 'flex') {
      const pctSum = rows.reduce((n, r) => n + Number($('[name=percent]', r)?.value || 0), 0);
      subtotalEl.textContent = `· ${Number(pctSum.toFixed(1))}% (${money(Math.round((spending * pctSum) / 100))}/mo)`;
    } else {
      const rupeeSum = p.categories.filter(c => c.bucketTypeId === btId).reduce((n,c) => n + (['bill', 'loan'].includes(c.type) ? scheduledAmount(c, previewPeriod, app.data.settings) : c.targetPaise), 0);
      subtotalEl.textContent = `· ${money(rupeeSum)} / mo`;
    }
  }

  const shareDiff = Number((100 - share).toFixed(2));
  const shareHint = shareValid
    ? icon('check', 14) + ' Self-balanced at 100%'
    : shareDiff > 0
      ? `Add ${shareDiff}% more to reach 100%`
      : `Reduce by ${Math.abs(shareDiff)}% to reach 100%`;

  $('#plan-summary').innerHTML = `
    <div class="between"><strong>Salary split · ${monthName(previewPeriod)}</strong><span>Fixed total ${money(fixed)}</span></div>
    ${breakdown(split)}
    <div class="plan-totals">
      ${split.map(part => `<div>
        <span class="row"><i style="background:${part.color}"></i>${part.label}</span>
        <strong>${tileMoney(part.amount)}</strong>
        <small>${income ? Number((part.amount * 100 / income).toFixed(1)) + '% of salary' : '—'}</small>
      </div>`).join('')}
    </div>
    ${hasFlex ? `<p class="hint ${shareValid ? '' : 'negative'}">Spending shares · ${shareHint}</p>` : ''}
    ${!valid ? `<p class="negative plan-error">${peak.amountPaise > income ? `Fixed commitments in ${monthName(peak.period)} (${money(peak.amountPaise)}) exceed your salary (${money(income)}). ` : ''}${!shareValid ? `Everyday spending percentages must add up to 100% (currently ${Number(share.toFixed(2))}%).` : ''}</p>` : ''}`;

  const bar = $('.plan-save', f);
  if (bar) bar.hidden = !(app.dirty || app.data.settings.planConfirmed === false);
  const submit = $('button[type=submit]', f);
  if (submit) submit.disabled = !valid;
}

/* ------------------------------------------------------------------ */
/* Activity / Ledger View                                             */
/* ------------------------------------------------------------------ */

function activityView() {
  const rows = [];
  const usedBuckets = new Map();
  for (const t of app.data.transactions.filter(t => cycleKey(t.date) === app.period)) {
    const c = cat(t.categoryId);
    if (c) usedBuckets.set(c.id, c.name);
    const typeBadge = t.startsCycle ? 'Salary · cycle start' : t.kind === 'income' ? 'Income' : t.kind === 'adjustment' ? 'Balance correction' : t.kind === 'transfer' ? (t.direction === 'in' ? 'Withdrawal' : 'Transfer out') : (t.direction === 'in' ? 'Refund' : 'Expense');
    rows.push({
      key: `${t.date}${t.createdAt}`,
      date: t.date,
      label: t.description,
      detail: `${c?.name || typeBadge}${c ? ` · ${typeBadge}` : ''}`,
      amount: (t.direction === 'in' ? 1 : -1) * t.amountPaise,
      kind: t.kind,
      categoryId: t.categoryId || '__none__',
      id: t.id,
      action: 'edit',
      pending: Boolean(t._pending),
      icon: c?.icon || (t.kind === 'income' ? '↓' : '•'),
      color: c?.color || '#8a8376'
    });
  }
  for (const m of app.data.moves.filter(m => (m.budgetPeriod || cycleKey(m.date || m.createdAt)) === app.period)) {
    rows.push({
      key: `${m.date || m.createdAt.slice(0, 10)}${m.createdAt}`,
      date: m.date || m.createdAt.slice(0, 10),
      label: `${cat(m.fromCategoryId)?.name || 'Unassigned'} → ${cat(m.toCategoryId)?.name || 'Unassigned'}`,
      detail: m.note ? `Bucket move · ${m.note}` : 'Bucket move (bank balance unchanged)',
      amount: m.amountPaise,
      kind: 'budget',
      categoryId: '__budget__',
      id: m.id,
      action: 'move-detail',
      pending: Boolean(m._pending),
      icon: '⇄',
      color: '#2b7259'
    });
  }
  for (const a of app.data.allocations.filter(a => a.period === app.period)) {
    for (const f of a.fundings || [{ date: a.createdAt.slice(0, 10), createdAt: a.createdAt }]) {
      rows.push({
        key: `${f.date}${f.createdAt}`,
        date: f.date,
        label: `Funded ${monthName(a.period)} budget`,
        detail: 'Monthly salary division into buckets',
        amount: null,
        kind: 'budget',
        categoryId: '__budget__',
        id: a.id,
        action: 'allocation-detail',
        icon: '◷',
        color: '#8a662e'
      });
    }
  }
  rows.sort((a, b) => b.key.localeCompare(a.key));
  const bucketList = [...usedBuckets.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  if (app.bucketFilter !== 'all' && app.bucketFilter !== '__none__' && !usedBuckets.has(app.bucketFilter)) {
    app.bucketFilter = 'all';
  }

  return `
    <div class="page-stage">
      <div class="stage-inner">
        ${pageHead('Activity', '', monthPicker(), '• Complete ledger')}
      </div>
    </div>
    <div class="page-body">
      <div class="activity-tools">
        <input type="search" data-control="search" value="${esc(app.search)}" placeholder="Search activity…" aria-label="Search activity">
        <select data-control="filter" aria-label="Activity type">
          ${[
            ['all', 'All entries'],
            ['expense', 'Expenses & bills'],
            ['income', 'Income'],
            ['transfer', 'Investments, savings & EMIs'],
            ['budget', 'Bucket moves & funding']
          ].map(([v, l]) => `<option value="${v}" ${app.filter === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
        ${bucketList.length ? `<select data-control="bucket-filter" aria-label="Filter by bucket">
          <option value="all" ${app.bucketFilter === 'all' ? 'selected' : ''}>All buckets</option>
          ${bucketList.map(([id, name]) => `<option value="${esc(id)}" ${app.bucketFilter === id ? 'selected' : ''}>${esc(name)}</option>`).join('')}
          <option value="__none__" ${app.bucketFilter === '__none__' ? 'selected' : ''}>Income &amp; unassigned</option>
        </select>` : ''}
        ${button('+ Log income', 'income', '', 'ghost')}
        ${button('Move money', 'move')}
        ${(alertsState().pendingCount || alertsState().reviewed.length) ? button(`Bank alerts${alertsState().pendingCount ? ` (${alertsState().pendingCount})` : ''}`, 'open-alerts', '', alertsState().pendingCount ? 'primary' : 'ghost') : ''}
      </div>
      <div class="activity-summary" id="activity-summary" hidden></div>
      <div class="panel activity-list">
        ${rows.map(r => `
          <button class="activity-row" type="button" data-action="${r.action}" data-id="${r.id}" data-kind="${r.kind}" data-cat="${esc(r.categoryId || '')}" data-amount="${r.amount ?? 0}" data-search="${esc(`${r.label} ${r.detail}`.toLowerCase())}">
            ${bucketIcon(r)}
            <span class="activity-description">
              <strong>${esc(r.label)}${r.pending ? ' <span class="pending-tag">Syncing</span>' : ''}</strong>
              <small>${shortDate(r.date)} · ${esc(r.detail)}</small>
            </span>
            <strong class="${r.kind !== 'budget' && r.amount > 0 ? 'positive' : r.kind !== 'budget' ? 'negative' : ''}">
              ${r.amount == null ? 'View' : `${r.kind === 'budget' ? '' : r.amount > 0 ? '+' : '−'}${money(Math.abs(r.amount))}`}
            </strong>
          </button>`).join('')}
        <div class="empty" id="activity-empty">No activity matches this view for ${monthName(app.period)}.</div>
      </div>
    </div>`;
}

function filterActivity() {
  let count = 0;
  let outPaise = 0;
  let inPaise = 0;
  const q = app.search.trim().toLowerCase();
  for (const row of $$('.activity-row')) {
    const kindOk = app.filter === 'all' || row.dataset.kind === app.filter;
    const catOk = app.bucketFilter === 'all' || row.dataset.cat === app.bucketFilter;
    const searchOk = !q || row.dataset.search.includes(q);
    row.hidden = !(kindOk && catOk && searchOk);
    if (!row.hidden) {
      count++;
      if (row.dataset.kind !== 'budget') {
        const amt = Number(row.dataset.amount || 0);
        if (amt < 0) outPaise += Math.abs(amt);
        else if (amt > 0) inPaise += amt;
      }
    }
  }
  const summary = $('#activity-summary');
  if (summary) {
    const filtered = Boolean(q || app.filter !== 'all' || app.bucketFilter !== 'all');
    summary.hidden = !filtered || count === 0;
    if (!summary.hidden) {
      const parts = [`${count} ${count === 1 ? 'entry' : 'entries'}`];
      if (outPaise > 0) parts.push(`Out ${money(outPaise)}`);
      if (inPaise > 0) parts.push(`In ${money(inPaise)}`);
      if (outPaise > 0 && inPaise > 0) {
        const net = inPaise - outPaise;
        parts.push(`Net ${net >= 0 ? '+' : '−'}${money(Math.abs(net))}`);
      }
      summary.textContent = parts.join(' · ');
    }
  }
  const empty = $('#activity-empty');
  if (empty) empty.hidden = count > 0;
}

/* ------------------------------------------------------------------ */
/* Settings View                                                      */
/* ------------------------------------------------------------------ */

function settingsView() {
  const s = app.data.settings;
  const bts = bucketTypes();
  return `
    <div class="page-stage">
      <div class="stage-inner">
        ${pageHead('Settings', 'Manage bucket types, rules and backups.', '', '• Ledger configuration')}
      </div>
    </div>
    <div class="page-body">
      <div class="settings-grid">
        <section class="panel settings-card settings-card-wide">
          <div class="settings-card-head">
            <span class="settings-icon">${icon('home', 20)}</span>
            <div class="settings-copy">
              <h2>Bucket types (${bts.length})</h2>
              <p>Set how each group is funded, when bills are due and what happens to unused money.</p>
            </div>
            ${button('+ Add bucket type', 'open-bucket-type', '', 'primary small')}
          </div>
          <div class="bt-settings-list">
            ${bts.map(bt => {
              const count = active().filter(c => catBucketTypeId(c) === bt.id).length;
              return `
                <div class="bt-settings-row" data-behavior="${esc(bt.behavior || 'bill')}">
                  ${bucketIcon(bt)}
                  <div class="bt-settings-main">
                    <strong>${esc(bt.name)} <span class="plan-count">${count} bucket${count === 1 ? '' : 's'}</span></strong>
                    <small>${esc(bt.description || '')}</small>
                    <div class="rule-badge-row">${bucketTypeRulesBadges(bt)}</div>
                  </div>
                  <div class="bt-settings-actions">
                    ${button('+ Add bucket', 'quick-add-bucket', `data-type="${esc(bt.id)}"`, 'small ghost')}
                    ${button('Configure rules', 'open-bucket-type', `data-id="${esc(bt.id)}"`, 'small ghost')}
                  </div>
                </div>`;
            }).join('')}
          </div>
        </section>

        <section class="panel settings-card settings-backup">
          <div class="settings-card-head">
            <span class="settings-icon">${icon('backup', 20)}</span>
            <div>
              <h2>Backups &amp; Balance Sync</h2>
              <p>Export your ledger as JSON, restore a backup, or verify your bank balance.</p>
            </div>
          </div>
          <div class="settings-buttons">
            <a class="btn ghost" href="/api/export">${icon('download', 16)} Download JSON backup</a>
            <label class="btn ghost">${icon('upload', 16)} Restore from backup file<input id="restore-file" type="file" accept=".json" hidden></label>
            ${button(icon('check', 16) + 'Match bank balance', 'reconcile')}
          </div>
        </section>

        <section class="panel settings-card settings-guide">
          <div class="settings-card-head">
            <span class="settings-icon">${icon('help', 20)}</span>
            <div>
              <h2>Guide &amp; Rules</h2>
              <p>Learn how planning, monthly funding, rollovers, and balance corrections work.</p>
            </div>
          </div>
          ${button('Read how Khaata works', 'help')}
        </section>

        <details class="panel settings-card settings-accordion settings-webhook" ${mobileAlerts ? 'open' : ''}>
          <summary>
            <span class="settings-icon">${icon('bell', 20)}</span>
            <span>
              <strong>Automatic bank / UPI alerts</strong>
              <small>Incoming CBI alerts wait in Pending until you confirm them.</small>
            </span>
          </summary>
          <div class="settings-card-body">
            ${(() => {
              const a = alertsState();
              const ms = mobileAlertStatus();
              const androidPanel = ms
                ? `<div class="alert-android-box">
                    <div class="between">
                      <strong>Android CBI SMS capture</strong>
                      <span class="alert-status-pill ${ms.enabled && ms.permissionGranted ? 'is-on' : 'is-off'}">${ms.enabled && ms.permissionGranted ? `Active · CBI${ms.accountTail ? ' ••' + esc(ms.accountTail) : ''}` : ms.enabled ? 'Permission needed' : 'Paused'}</span>
                    </div>
                    <p class="fine">Reads only Central Bank of India debit/credit SMS on this phone. Ignores SBI, OTPs, PINs, failed alerts and upcoming mandate reminders. Nothing touches your balance until you confirm it.</p>
                    <form data-form="alerts-android-config" class="alert-android-form" novalidate>
                      <label class="field">
                        <span>CBI account last 4 digits (recommended)</span>
                        <input name="accountTail" maxlength="4" inputmode="numeric" pattern="[0-9]{0,4}" placeholder="e.g. 1694" value="${esc(ms.accountTail ?? '1694')}">
                      </label>
                      <div class="settings-buttons">
                        <button class="btn ${ms.enabled ? 'ghost' : 'primary'} small" type="submit" data-mode="${ms.enabled ? 'save' : 'enable'}">${ms.enabled ? 'Save account filter' : 'Enable CBI SMS capture'}</button>
                        ${ms.enabled ? button('Pause capture', 'alerts-android-pause', '', 'small ghost') : ''}
                        ${!ms.permissionGranted ? button('Grant SMS permission', 'alerts-android-permission', '', 'small primary') : ''}
                        ${!ms.permissionGranted ? button('Open Android App Info', 'alerts-android-settings', '', 'small ghost') : ''}
                        ${ms.queuedCount ? button(`Retry ${ms.queuedCount} queued`, 'alerts-android-retry', '', 'small ghost') : ''}
                      </div>
                    </form>
                    ${!ms.permissionGranted ? '<p class="fine">On Android 13+, tap <strong>Open Android App Info</strong> → <strong>⋮</strong> (top right) → <strong>Allow restricted settings</strong>, then return and tap <strong>Grant SMS permission</strong>.</p>' : ''}
                    ${ms.lastError ? `<p class="hint bucket-warning">${esc(ms.lastError)}</p>` : ''}
                    <p class="fine">Phone queue: ${ms.queuedCount || 0} waiting${ms.lastSyncedAt ? ` · Last synced ${new Date(ms.lastSyncedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}</p>
                  </div>`
                : `<p class="fine">Install the Khaata Android app to capture Central Bank of India SMS automatically into your Pending queue, or send alerts to the endpoint below.</p>`;
              return `${androidPanel}
                <div class="settings-buttons">
                  ${button(`Review bank alerts${a.pendingCount ? ` (${a.pendingCount})` : ''}`, 'open-alerts', '', a.pendingCount ? 'primary small' : 'ghost small')}
                  ${button(icon('upload', 15) + 'Import PhonePe PDF', 'open-phonepe-import', '', 'ghost small')}
                </div>
                <label class="field"><span>POST endpoint</span><input readonly value="${esc(location.origin)}/api/ingest"></label>
                <label class="field"><span>Ingest token (x-ingest-token)</span><input readonly value="${esc(s.ingestToken)}"></label>
                <div class="settings-buttons">
                  ${button('Generate new token', 'token')}
                </div>
                <details class="form-details">
                  <summary>Test a CBI SMS message</summary>
                  <form data-form="alert-test" class="alert-test-form" novalidate>
                    <label class="field">
                      <span>Sender ID</span>
                      <input name="sender" value="VM-CENTBK-T" maxlength="32">
                    </label>
                    <label class="field">
                      <span>SMS text</span>
                      <textarea name="rawSms" rows="3" placeholder="Paste a CBI SMS to test parsing (OTPs and mandates are always ignored)…"></textarea>
                    </label>
                    <p class="fine" data-alert-test-preview hidden></p>
                    <div class="settings-buttons">
                      ${button('Fill sample UPI debit', 'alerts-fill-sample', '', 'small ghost')}
                      ${button('Preview parse', 'alerts-preview-sms', '', 'small ghost')}
                      <button class="btn primary small" type="submit">Send test to Pending</button>
                    </div>
                  </form>
                </details>`;
            })()}
          </div>
        </details>

        <details class="panel settings-card settings-accordion settings-danger">
          <summary>
            <span class="settings-icon">${icon('reset', 20)}</span>
            <span>
              <strong>Reset or load example data</strong>
              <small>Try the sample ledger or wipe all data to start fresh.</small>
            </span>
          </summary>
          <div class="settings-card-body">
            <div class="settings-buttons">
              ${button('Load example data', 'demo')}
              ${button('Erase all data & start over', 'reset', '', 'danger')}
            </div>
          </div>
        </details>
      </div>
      <p class="fine settings-foot">${app.data.ledgerRevision ? 'Changes save directly to Neon. An internet connection is required.' : 'Khaata saves locally in data/store.json.'}</p>
      ${app.data.privateLogin ? button('Sign out', 'logout', '', 'ghost') : ''}
    </div>`;
}

/* ------------------------------------------------------------------ */
/* Modals: Bucket Types, Quick-Add Bucket, Transactions, Funding      */
/* ------------------------------------------------------------------ */

const behaviorHints = {
  bill: 'Tracks the due date and whether each bill has been paid.',
  loan: 'Tracks the due date and repayments for each loan.',
  saving: 'Keeps cash in the bank toward a savings goal.',
  investment: 'Tracks cash waiting to be invested, market value and gains or losses.',
  spending: 'Splits the salary left after fixed commitments. Each bucket can count toward the daily guide.'
};

function openBucketType({ id, defaultKind, behavior } = {}) {
  const bt = id ? findBucketType(id) : null;
  const initialBehavior = bt?.behavior || behavior || (defaultKind === 'flex' ? 'spending' : 'investment');
  const isInitialFlex = initialBehavior === 'spending';
  const members = bt ? active().filter(c => catBucketTypeId(c) === bt.id) : [];

  modal(
    bt ? `Configure "${bt.name}" Type` : 'Add bucket type',
    `<form data-form="bucket-type" data-id="${esc(bt?.id || '')}" novalidate>
      <div class="form-grid-icon-color">
        <label class="field">
          <span>Bucket type name</span>
          <input name="name" value="${esc(bt?.name || '')}" maxlength="40" placeholder="e.g. Subscriptions, Sinking Funds, Investments…" required>
        </label>
        <label class="field">
          <span>Icon</span>
          ${iconField(bt?.icon || (initialBehavior === 'spending' ? '🛒' : '📈'))}
        </label>
        <label class="field">
          <span>Color</span>
          <input name="color" type="color" value="${esc(bt?.color || '#23735f')}">
        </label>
      </div>

      <label class="field">
        <span>Description <em>optional</em></span>
        <input name="description" value="${esc(bt?.description || '')}" maxlength="140" placeholder="What kinds of buckets belong here?">
      </label>

      <label class="field">
        <span>Accounting &amp; planning behavior</span>
        <select name="behavior">
          ${[
            ['bill', 'Monthly bill · fixed ₹'],
            ['loan', 'Loan / EMI · fixed ₹'],
            ['saving', 'Savings goal · fixed ₹'],
            ['investment', 'Investment · fixed ₹'],
            ['spending', 'Everyday spending · %']
          ].map(([val, label]) => `<option value="${val}" ${val === initialBehavior ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
        <small class="fine" data-behavior-hint>${behaviorHints[initialBehavior]}</small>
      </label>

      <div class="bt-rules-box">
        <span class="eyebrow">Configurable Rules for ${esc(bt?.name || 'this bucket type')}</span>
        <label class="check" data-bt-roll ${['bill','loan'].includes(initialBehavior)?'hidden':''}>
          <input name="defaultRollover" type="checkbox" ${(bt ? bt.defaultRollover : ['saving', 'investment'].includes(initialBehavior)) ? 'checked' : ''}>
          <span><strong>Roll over unused cash to next cycle</strong> (if unchecked, resets each month)</span>
        </label>
        <div class="form-grid">
          <div data-bt-cap ${['bill','loan'].includes(initialBehavior)?'hidden':''}>${amountField('Default funding cap', 'defaultCap', rupees(bt?.defaultCapPaise), false, 'No limit')}</div>
          <label class="field">
            <span>Funding priority when cash is short</span>
            <select name="priority">
              ${[
                [1, '1 — Essential (first)'],
                [2, '2 — High'],
                [3, '3 — Medium'],
                [4, '4 — Standard (last)']
              ].map(([val, label]) => `<option value="${val}" ${Number(bt?.priority || 2) === val ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </label>
        </div>
        <label class="field" data-bt-dueday ${['bill', 'loan'].includes(initialBehavior) ? '' : 'hidden'}>
          <span>Default due day of month (1–31, optional)</span>
          <input name="defaultDueDay" type="number" min="1" max="31" step="1" placeholder="No default due day" value="${bt?.defaultDueDay || ''}">
        </label>
        <label class="check" data-bt-surplus ${['bill', 'spending'].includes(initialBehavior) ? 'hidden' : ''}>
          <input name="allowSurplus" type="checkbox" ${(bt ? bt.allowSurplus : !['bill', 'spending'].includes(initialBehavior)) ? 'checked' : ''}>
          <span>Allow buckets of this type to receive extra / surplus money</span>
        </label>
        ${bt && members.length ? `
          <label class="check highlight-check">
            <input name="applyToExisting" type="checkbox">
            <span>Apply these rules to all ${members.length} existing bucket${members.length === 1 ? '' : 's'} in ${esc(bt.name)}</span>
          </label>` : ''}
      </div>

      ${!bt ? `
        <div class="bt-rules-box">
          <span class="eyebrow">First bucket in this type (optional)</span>
          <div class="form-grid">
            <label class="field">
              <span>First bucket name <em>optional</em></span>
              <input name="initialBucketName" maxlength="40" placeholder="e.g. Netflix, Gold ETF, Travel Fund…">
            </label>
            <div data-bt-init-target ${isInitialFlex ? 'hidden' : ''}>
              ${amountField('Monthly amount', 'initialTarget', '', false, 'e.g. 2000')}
            </div>
            <div data-bt-init-percent ${isInitialFlex ? '' : 'hidden'}>
              <label class="field">
                <span>Spending share (%)</span>
                <div class="money-input"><span>%</span><input name="initialPercent" type="number" min="0" max="100" step="0.01" value="10"></div>
              </label>
            </div>
          </div>
          <p class="fine">Leave blank if you want to add buckets to this type later.</p>
        </div>` : ''}

      ${bt ? `
        <div class="transaction-tools">
          ${button(`Delete "${bt.name}" bucket type`, 'delete-bucket-type', `data-id="${esc(bt.id)}"`, 'small danger')}
        </div>` : ''}

      ${actions(bt ? 'Save bucket type rules' : 'Create bucket type')}
    </form>`,
    'Bucket types let you group buckets (like multiple Investments or Subscriptions) under shared rules.'
  );
}

function openQuickAddBucket(preferredTypeId) {
  const bts = bucketTypes();
  const initialBt = bts.find(bt => bt.id === preferredTypeId && (!['spending','investment','saving'].includes(preferredTypeId) || bt.behavior===preferredTypeId)) || bts.find(bt => bt.behavior === (preferredTypeId || 'investment')) || (!preferredTypeId && bts[0]);
  if (!initialBt && preferredTypeId) {
    toast('Create a bucket type for this goal first.');
    return openBucketType({defaultKind:preferredTypeId==='spending'?'flex':'fixed',behavior:preferredTypeId});
  }
  const isFlex = initialBt?.kind === 'flex';

  modal(
    'Add a New Bucket',
    `<form data-form="quick-bucket" novalidate>
      <label class="field">
        <span>Bucket type</span>
        <select name="bucketTypeId" data-control="quick-bt">
          ${bts.map(bt => `<option value="${esc(bt.id)}" ${bt.id === initialBt?.id ? 'selected' : ''}>${esc(bt.name)} (${bt.kind === 'flex' ? '%' : '₹'})</option>`).join('')}
        </select>
      </label>
      <div class="form-grid-icon-color">
        <label class="field">
          <span>Bucket name</span>
          <input name="name" maxlength="40" placeholder="e.g. PPF, Gold ETF, Broadband, Travel…" required>
        </label>
        <label class="field">
          <span>Icon</span>
          ${iconField(initialBt?.icon || '🏷️')}
        </label>
        <label class="field">
          <span>Color</span>
          <input name="color" type="color" value="${esc(initialBt?.color || '#23735f')}">
        </label>
      </div>
      <div data-quick-target ${isFlex ? 'hidden' : ''}>
        ${amountField('Planned amount (per payment for bills)', 'target', '', false, 'e.g. 5000')}
      </div>
      <div data-quick-percent ${isFlex ? '' : 'hidden'}>
        <label class="field">
          <span>Spending share (%) — other buckets will self-adjust to keep 100%</span>
          <div class="money-input"><span>%</span><input name="percent" type="number" min="0" max="100" step="0.01" value="10"></div>
        </label>
      </div>
      <div class="bt-rules-box">
        <span class="eyebrow">Bucket Rules (pre-filled from Bucket Type)</span>
        <label class="check" data-quick-roll ${['bill','loan'].includes(initialBt?.behavior)?'hidden':''}>
          <input name="rollover" type="checkbox" ${initialBt?.defaultRollover ? 'checked' : ''}>
          <span>Keep leftover cash for next cycle</span>
        </label>
        ${priorityField()}
        <div data-quick-cap ${['bill','loan'].includes(initialBt?.behavior)?'hidden':''}>${amountField('Funding cap (optional)', 'cap', rupees(initialBt?.defaultCapPaise), false, 'No limit')}</div>
        <div data-quick-schedule ${['bill', 'loan'].includes(initialBt?.behavior) ? '' : 'hidden'}>${billScheduleFields()}</div>
        <label class="check" data-quick-daily ${isFlex ? '' : 'hidden'}><input name="includeInDailyGuide" type="checkbox" ${!initialBt?.defaultRollover ? 'checked' : ''}>Include in daily spending guide</label>
        <label class="field" data-quick-dueday ${['bill', 'loan'].includes(initialBt?.behavior) ? '' : 'hidden'}>
          <span>Due day of month (1–31, optional)</span>
          <input name="dueDay" type="number" min="1" max="31" step="1" value="${initialBt?.defaultDueDay || ''}">
        </label>
      </div>
      ${actions('Add bucket to plan')}
    </form>`,
    'Create a new bucket inside any bucket type.'
  );
}

const txMapping = {
  expense: { kind: 'expense', direction: 'out' },
  income: { kind: 'income', direction: 'in' },
  transfer: { kind: 'transfer', direction: 'out' },
  refund: { kind: 'expense', direction: 'in' },
  withdraw: { kind: 'transfer', direction: 'in' }
};

const txType = t =>
  t.kind === 'income'
    ? 'income'
    : t.kind === 'transfer'
      ? (t.direction === 'in' ? 'withdraw' : 'transfer')
      : (t.direction === 'in' ? 'refund' : 'expense');

const txTypeDescriptions = {
  expense: 'Money spent from your bank on an everyday bucket or monthly bill.',
  income: 'Salary or other money received into your bank (adds to Unassigned cash).',
  transfer: 'Money paid out for a Loan EMI, transferred to an Investment bucket (SIP, PPF, etc.), or moved to Savings.',
  refund: 'Money refunded back into your bank and returned to a bill or spending bucket.',
  withdraw: 'Money withdrawn from an investment or savings bucket back into your bank.'
};

function openTransaction({ id, categoryId, income = false, salary = false, adjustmentId, withdraw = false } = {}) {
  const t = id ? app.data.transactions.find(t => t.id === id) : null;
  if (t?.kind === 'adjustment') {
    openCorrection(t);
    return;
  }
  const adjustment = adjustmentId ? app.data.transactions.find(t => t.id === adjustmentId) : null;
  const category = cat(t?.categoryId || categoryId);
  const initial = t
    ? txType(t)
    : withdraw ? 'withdraw' : income
      ? 'income'
      : category && ['saving', 'investment', 'loan'].includes(type(category))
        ? 'transfer'
        : 'expense';
  const activeType = adjustment?.direction === 'in' ? 'income' : initial;

  const typeOptions = [
    ['expense', 'Expense'],
    ['income', 'Income'],
    ['transfer', 'Transfer'],
    ['refund', 'Refund'],
    ['withdraw', 'Withdraw']
  ].filter(([v]) => t?.startsCycle ? v === 'income' : !adjustment || txMapping[v].direction === adjustment.direction);

  modal(
    t ? 'Edit transaction' : adjustment ? 'Identify balance difference' : 'Log transaction',
    `<form class="tx-form" data-form="tx" data-id="${id || ''}" data-adjustment="${adjustmentId || ''}" data-budget-override="${Boolean(t && (t.periodPinned || (t.budgetPeriod || cycleKey(t.date)) !== cycleKey(t.date)))}" novalidate>
      <div class="tx-type-pills" ${t?.startsCycle ? 'hidden' : ''} role="group" aria-label="Transaction type">
        ${typeOptions.map(([v, l]) => `<button type="button" class="tx-pill ${v === activeType ? 'active' : ''}" data-action="tx-type" data-type="${v}">${l}</button>`).join('')}
      </div>
      <input type="hidden" name="txType" value="${activeType}">
      ${app.data.settings.paydayCycles ? t?.startsCycle ? '<p class="hint">This salary sets the cycle start. You can edit the amount and description.</p>' : `
        <label class="check highlight-check" data-salary hidden>
          <input type="checkbox" name="salary" ${salary ? 'checked' : ''}>
          <span>Salary received · Start a new cycle<small class="salary-preview" data-salary-preview></small></span>
        </label>` : ''}
      <div class="tx-top">${amountField('Amount', 'amount', rupees(t?.amountPaise ?? adjustment?.amountPaise))}</div>
      <label class="field">
        <span>Description</span>
        <input name="description" value="${esc(t?.description || (salary ? 'Salary' : ''))}" maxlength="120" placeholder="e.g. Lunch, petrol, rent" required>
      </label>
      ${!t && !adjustment ? (() => {
        const recentDescs = [];
        const seen = new Set();
        for (const row of app.data.transactions) {
          if (row.kind !== 'expense' || row.direction !== 'out' || !row.description) continue;
          const k = row.description.trim().toLowerCase();
          if (seen.has(k) || ['upi debit', 'bank debit'].includes(k)) continue;
          seen.add(k);
          recentDescs.push({ desc: row.description.trim(), catId: row.categoryId || '' });
          if (recentDescs.length >= 4) break;
        }
        return recentDescs.length
          ? `<div class="quick-chips" data-tx-recent ${activeType === 'expense' ? '' : 'hidden'}>${recentDescs.map(r => `<button type="button" class="type-chip" data-action="tx-pick-recent" data-desc="${esc(r.desc)}" data-cat="${esc(r.catId)}">${esc(r.desc)}</button>`).join('')}</div>`
          : '';
      })() : ''}
      <label class="field" data-field="category">
        <span class="between"><span data-category-label>Bucket</span><small data-category-balance></small></span>
        <select name="categoryId" data-selected="${esc(category?.id || '')}"></select>
      </label>
      ${!t && !adjustment ? (() => {
        const quickSpending = active().filter(c => type(c) === 'spending').slice(0, 6);
        return quickSpending.length
          ? `<div class="quick-chips" data-tx-quick-buckets ${activeType === 'expense' ? '' : 'hidden'}>${quickSpending.map(c => `<button type="button" class="type-chip ${c.id === category?.id ? 'active' : ''}" data-action="tx-pick-bucket" data-cat="${esc(c.id)}">${esc(c.name)}</button>`).join('')}</div>`
          : '';
      })() : ''}
      <p class="tx-helper" data-tx-helper></p>
      <details class="form-details tx-dates" ${t || adjustment || activeType !== 'expense' || category && type(category) === 'bill' ? 'open' : ''}>
        <summary data-date-summary>Today · ${monthName(currentMonth())} budget</summary>
        <div class="form-grid">
        <label class="field">
          <span>Date money moved</span>
          <input name="date" type="date" ${t?.startsCycle ? 'readonly' : ''} value="${t?.date || adjustment?.date || today()}" min="${app.data.settings.openingDate || ''}" max="${today()}" required>
        </label>
        <label class="field">
          <span>Budget cycle (usual payday month)</span>
          <input name="budgetPeriod" type="month" value="${t?.budgetPeriod || (t && cycleKey(t.date)) || currentMonth()}" required>
        </label>
        </div>
      </details>
      <label class="check highlight-check" data-field="settled" hidden>
        <input name="settled" type="checkbox" ${t && (app.data.billOverrides || []).some(b => b.categoryId === t.categoryId && b.period === (t.budgetPeriod || cycleKey(t.date)) && b.settled) ? 'checked' : ''}>
        Mark this cycle’s bill / EMI as fully paid (even if the amount differed from plan)
      </label>
      <p class="hint" data-budget-warning hidden></p>
      <p class="hint bucket-warning" data-warning hidden></p>
      <div class="hint bucket-warning" data-correction-match hidden></div>
      <details class="form-details" ${t?.notes ? 'open' : ''}>
        <summary>Add a note (optional)</summary>
        <input name="notes" value="${esc(t?.notes || '')}" maxlength="300" placeholder="Optional details…" aria-label="Note">
      </details>
      ${id ? `
        <div class="transaction-tools">
          ${button('Delete entry', 'delete-tx', `data-id="${id}"`, 'small danger')}
          ${t.direction === 'out' && t.kind === 'transfer' && !t.reversalOf ? button('Payment failed / returned', 'reverse', `data-id="${id}"`, 'small ghost') : ''}
        </div>` : ''}
      ${actions(adjustment ? 'Classify difference' : t ? 'Save changes' : 'Save transaction')}
    </form>`,
    adjustment ? 'Categorize this difference without changing your bank balance a second time.' : ''
  );
  updateTransactionFields();
}

function updateTransactionFields() {
  const f = $('[data-form=tx]');
  if (!f) return;
  const k = f.elements.txType.value;
  const select = f.elements.categoryId;
  const selected = select.value || select.dataset.selected;
  const allowed = app.data.categories.filter(c =>
    (!c.archived || c.id === selected || ['withdraw', 'refund'].includes(k)) &&
    (['expense', 'refund'].includes(k)
      ? ['bill', 'spending'].includes(type(c))
      : ['saving', 'investment', 'loan'].includes(type(c)))
  );

  for (const pill of $$('.tx-pill', f)) {
    pill.classList.toggle('active', pill.dataset.type === k);
    pill.setAttribute('aria-pressed', String(pill.dataset.type === k));
  }
  const helper = $('[data-tx-helper]', f);
  if (helper) {
    helper.hidden = k === 'expense';
    helper.textContent = txTypeDescriptions[k] || '';
  }

  const catLabel = $('[data-category-label]', f);
  if (catLabel) {
    catLabel.textContent = ['expense', 'refund'].includes(k) ? 'Bucket' : 'Transfer bucket';
  }

  $('[data-field=category]', f).hidden = k === 'income';
  select.required = k !== 'income';
  select.disabled = k === 'income';

  const groups = new Map();
  for (const c of allowed) {
    const btName = catBucketType(c)?.name || 'Buckets';
    if (!groups.has(btName)) groups.set(btName, []);
    groups.get(btName).push(c);
  }
  select.innerHTML = '<option value="" disabled>Choose a bucket</option>' + [...groups.entries()].map(([gName, items]) =>
    `<optgroup label="${esc(gName)}">${items.map(c => `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}${c.archived ? ' (Paused)' : c.id === selected ? '' : ` · ${money(c.balancePaise)}`}</option>`).join('')}</optgroup>`
  ).join('');

  select.value = allowed.some(c => c.id === selected) ? selected : '';
  if (select.dataset.selected !== select.value) f.elements.settled.checked = false;
  select.dataset.selected = select.value;
  const c = cat(select.value);
  $('[data-category-balance]', f).textContent = !c ? '' : c.archived
    ? 'Returns go to Unassigned' : `${money(c.balancePaise)} in bucket`;
  const bill = c && ['bill', 'loan'].includes(type(c)) && k !== 'income' && txMapping[k].direction === 'out';
  $('[data-field=settled]', f).hidden = !bill;
  const recentChips = $('[data-tx-recent]', f);
  if (recentChips) recentChips.hidden = k !== 'expense';
  const bucketChips = $('[data-tx-quick-buckets]', f);
  if (bucketChips) {
    bucketChips.hidden = k !== 'expense';
    for (const chip of $$('[data-action="tx-pick-bucket"]', bucketChips)) {
      chip.classList.toggle('active', chip.dataset.cat === select.value);
    }
  }
  if (bill) $('.tx-dates', f).open = true;
  updateTransactionWarning();
}

function syncTransactionPeriod(form, changedName) {
  if (changedName === 'salary' && !form.dataset.id) {
    if (form.elements.salary.checked && !form.elements.description.value) form.elements.description.value = 'Salary';
    else if (!form.elements.salary.checked && form.elements.description.value === 'Salary') form.elements.description.value = '';
  }
  if (changedName === 'budgetPeriod') form.dataset.budgetOverride = 'true';
  if (changedName === 'date' && form.dataset.budgetOverride !== 'true') {
    form.elements.budgetPeriod.value = cycleKey(form.elements.date.value);
  }
}

function updateTransactionWarning() {
  const f = $('[data-form=tx]');
  if (!f) return;
  const c = cat(f.elements.categoryId.value);
  const k = f.elements.txType.value;
  const warning = $('[data-warning]', f);
  const amount = paise(f.elements.amount.value || 0);
  let balance = c?.balancePaise || 0;
  const old = app.data.transactions.find(t => t.id === f.dataset.id);
  if (old && c && old.categoryId === c.id) balance -= (old.direction === 'in' ? 1 : -1) * old.amountPaise;
  const gap = amount - balance;
  warning.hidden = !c || txMapping[k].direction === 'in' || k === 'income' || gap <= 0;
  warning.textContent = `Heads up: ${c?.name || 'This bucket'} only has ${money(balance)}, so it will be ${money(gap)} short. You can cover it afterwards using Move money.`;

  const date = f.elements.date.value;
  if (date && f.dataset.budgetOverride !== 'true' && (!old || date !== old.date || c?.id !== old.categoryId)) {
    f.elements.budgetPeriod.value = paymentPeriodFor(date, txMapping[k].direction === 'out' ? c : null, app.data.settings);
  }
  const salary = f.elements.salary;
  const starting = k === 'income' && salary?.checked;
  if (salary) {
    $('[data-salary]', f).hidden = k !== 'income';
    const period = salaryPeriodFor(date, app.data.settings);
    const preview = $('[data-salary-preview]', f);
    if (!starting) preview.textContent = 'Leave unchecked for other income.';
    else if (!period) preview.textContent = 'Choose the day you received your salary.';
    else if (date <= cycleStart(shiftPeriod(period, -1), app.data.settings)) {
      preview.textContent = 'A cycle already covers this date. Check the salary date.';
    } else {
      preview.textContent = `Start on ${shortDate(date)}. Next expected pay on ${shortDate(cycleStart(shiftPeriod(period), app.data.settings))}.`;
    }
  }
  f.elements.budgetPeriod.closest('label').hidden = Boolean(starting || old?.startsCycle);
  if (starting) $('.tx-dates', f).open = true;
  const budget = f.elements.budgetPeriod.value;
  const when = date === today() ? 'Today' : date ? shortDate(date) : 'Choose a date';
  $('[data-date-summary]', f).textContent = starting ? when + ' · Salary date' : when + ' · ' + (budget ? monthName(budget) + ' budget' : 'Choose a month');
  const periodWarning = $('[data-budget-warning]', f);
  if (periodWarning) {
    periodWarning.hidden = starting || f.elements.budgetPeriod.value === cycleKey(f.elements.date.value);
    periodWarning.textContent = 'Cash moves on the entered date; this entry counts toward a different budget cycle. Keep this for early or late bill payments.';
  }
  const match = $('[data-correction-match]', f);
  const correction = !f.dataset.id && !f.dataset.adjustment && app.data.transactions.find(t => t.kind === 'adjustment' && t.amountPaise === amount && t.direction === txMapping[k].direction);
  const credit = starting && !old && !f.dataset.adjustment && app.data.transactions.find(t =>
    t.kind === 'income' && t.date === date && t.amountPaise === amount && !t.startsCycle);
  match.hidden = !correction && !credit;
  if (credit) {
    match.innerHTML = `This income may already be recorded. ${button('Review existing income', 'edit-salary', `data-id="${esc(credit.id)}"`, 'small ghost')}`;
  } else if (correction) {
    match.innerHTML = `This exact amount matches an unidentified balance correction. ${button('Use that correction instead', 'classify', `data-id="${correction.id}"`, 'small ghost')}`;
  }
}

function openCorrection(t) {
  modal(
    'Unidentified balance difference',
    `<p class="big-money">${t.direction === 'in' ? '+' : '−'}${money(t.amountPaise)}</p>
     <p class="hint">This entry was created when you matched your bank balance. If you now remember what transaction caused it, identify it below—your bank balance won’t be changed a second time.</p>
     <div class="settings-buttons">
       ${button('Identify what this transaction was', 'classify', `data-id="${t.id}"`, 'primary')}
       ${button('Delete this balance correction', 'delete-tx', `data-id="${t.id}"`, 'ghost')}
     </div>`
  );
}

function openFunding() {
  const d = app.data.derived;
  const p = d.fundingPreview;
  if (historical()) {
    toast('Choose this cycle or next cycle to fund.', true);
    return;
  }
  if (app.data.settings.planConfirmed === false) {
    navigate('plan');
    return;
  }
  if (p.legacy) {
    toast('Use Move money to adjust this existing budget.');
    return;
  }
  modal(
    d.allocation ? `Top up ${monthName(app.period)}` : `Fund ${monthName(app.period)} budget`,
    `<form data-form="fund" novalidate>
      <label class="field">
        <span>Which cycle are you funding?${app.period === currentMonth() ? ' (Current)' : ''}</span>
        <select data-control="fund-month">${monthOptions(app.period, true)}</select>
      </label>
      <div class="fund-summary">
        <div>
          <span>Unassigned cash in bank</span>
          <small>Available to assign</small>
        </div>
        <strong>${money(d.unallocatedPaise)}</strong>
      </div>
      ${p.shortfallPaise ? `<div class="bucket-warning">Your full monthly plan needs <strong>${money(p.shortfallPaise)}</strong> more than your current unassigned cash. Khaata will fund bills and essentials first—you can top up the rest later.</div>` : ''}
      ${p.error ? `<p class="negative">${esc(p.error)}</p>` : ''}
      <div class="fund-preview">
        <div class="fund-preview-head">
          <span>Bucket</span>
          <span>New balance after funding</span>
        </div>
        ${p.items.map(i => {
          const added = (i.afterPaise || 0) - (i.beforePaise || 0);
          return `
            <div>
              <span>${esc(i.name)} ${added > 0 ? `<em class="fund-added">+${money(added)}</em>` : ''}</span>
              <strong>${money(i.afterPaise)}</strong>
            </div>`;
        }).join('')}
      </div>
      <p class="fine">Funding divides your existing bank balance into buckets. Your total bank balance stays ${money(d.bankBalancePaise)}.</p>
      ${actions(d.allocation ? 'Top up buckets' : p.shortfallPaise ? 'Fund essentials with what I have' : `Fund ${monthName(app.period)} buckets`)}
    </form>`,
    'Review how your unassigned money will be divided.'
  );
}

function openMove(toId, fromId, amount) {
  const d = app.data.derived;
  const positives = app.data.categories.filter(c => c.balancePaise > 0);
  const sources = [
    ...(d.unallocatedPaise > 0 ? [{ id: '', name: 'Unassigned cash', balancePaise: d.unallocatedPaise }] : []),
    ...positives.filter(c => type(c) === 'spending'),
    ...positives.filter(c => type(c) !== 'spending')
  ];
  if (!sources.length) {
    toast('No funded money is available to move.', true);
    return;
  }
  const target = cat(toId);
  const richestSpending = !fromId && d.unallocatedPaise<=0 && target?.balancePaise < 0
    ? [...positives.filter(c => type(c) === 'spending' && c.id !== toId)].sort((a, b) => b.balancePaise - a.balancePaise)[0]
    : null;
  const from = richestSpending || sources.find(c => c.id === fromId) || sources.find(c => c.id !== toId);
  const to = toId || (fromId ? '' : d.unallocatedPaise < 0 ? '' : active().find(c => c.balancePaise < 0 && c.id !== from?.id)?.id || active().find(c => c.id !== from?.id)?.id || '');

  modal(
    fromId && !toId ? 'Where should this cash go?' : 'Move money between buckets',
    `<form data-form="move" novalidate>
      <div class="form-grid">
        <label class="field">
          <span class="between">Move from <small data-from-balance></small></span>
          <select name="from">
            ${sources.map(c => `<option value="${c.id}" ${c.id === from?.id ? 'selected' : ''}>${esc(c.name)} · ${money(c.balancePaise)}</option>`).join('')}
          </select>
        </label>
        <label class="field">
          <span class="between">Move to <small data-to-balance></small></span>
          <select name="to">
            <option value="" ${to === '' ? 'selected' : ''}>Unassigned cash</option>
            ${active().map(c => `<option value="${c.id}" ${c.id === to ? 'selected' : ''}>${esc(c.name)} · ${money(c.balancePaise)}</option>`).join('')}
          </select>
        </label>
      </div>
      ${amountField('Amount to move', 'amount', amount ? rupees(amount) : target?.balancePaise < 0 ? rupees(Math.min(from?.balancePaise || 0, -target.balancePaise)) : '')}
      <p class="hint bucket-warning" data-move-warning hidden></p>
      <label class="field">
        <span>Note <em>optional</em></span>
        <input name="note" maxlength="160" placeholder="e.g. Covering extra grocery run">
      </label>
      ${actions('Move money')}
    </form>`,
    fromId && !toId ? 'Choose a destination or cancel to keep this cash in ' + from.name + '. Your bank balance stays the same.' : 'Relabels money between buckets inside Khaata. Your real bank balance does not change.'
  );
  updateMoveBalances();
  updateMoveWarning();
}

function updateMoveBalances() {
  const f = $('[data-form=move]');
  if (!f) return;
  for (const select of [f.elements.from, f.elements.to]) {
    const c = cat(select.value);
    const amount = money(c?.balancePaise ?? app.data.derived.unallocatedPaise);
    $(`[data-${select.name}-balance]`, f).textContent = select.name === 'from' ? `${amount} available` : amount;
    // Keep balances in the list, with the selected balance above the field.
    for (const option of select.options) {
      option.label = option.selected ? c?.name || 'Unassigned cash' : option.text;
    }
  }
}

function updateMoveWarning() {
  const f = $('[data-form=move]');
  if (!f) return;
  const c = cat(f.elements.from.value);
  const amount = paise(f.elements.amount.value || 0);
  const warning = $('[data-move-warning]', f);
  const dest = cat(f.elements.to.value);
  const messages = [];
  if (c && type(c)!=='spending') {
    const left=c.balancePaise-amount;
    const bill=app.data.derived.commitments.find(i=>i.categoryId===c.id && ['bill','loan'].includes(i.type));
    messages.push(money(left)+' will remain in '+c.name+'.');
    if (bill && left < bill.remainingPaise + bill.overduePaise)
      messages.push('This leaves '+money(bill.remainingPaise+bill.overduePaise-left)+' of payments without cash set aside.');
  }
  if (dest && !['bill','loan'].includes(type(dest)) && dest.capPaise!=null && dest.balancePaise+amount>dest.capPaise)
    messages.push('This exceeds the funding cap by '+money(dest.balancePaise+amount-dest.capPaise)+'. Manual moves can exceed the cap until the next funding.');
  warning.hidden=!messages.length;
  warning.textContent=messages.join(' ');

}

function openBucket(id) {
  const c = cat(id);
  const bt = catBucketType(c);
  const commitment = app.data.derived.commitments.find(i => i.categoryId === id);
  const inv = app.data.derived.investments.find(i => i.categoryId === id);
  const row = app.data.derived.allocation?.items.find(i => i.categoryId === id && i.reason === 'target');
  const t = type(c);
  const bucketTxs = app.data.transactions
    .filter(tx => tx.categoryId === id && (tx.budgetPeriod || cycleKey(tx.date)) === app.period)
    .slice(0, 5);

  const invNet = inv ? (inv.netInvestedPaise ?? Math.max(0, (inv.openingCostPaise || 0) + (inv.putInPaise || 0) - (inv.tookOutPaise || 0))) : 0;
  const totalSaved = Math.max(0, c.balancePaise) + (c.externalSavedPaise ?? c.openingSavedPaise ?? 0);
  const headlineLabel = t === 'saving'
    ? 'Total saved in this goal'
    : t === 'investment'
      ? (inv?.worthPaise != null ? (inv.worthStale ? 'Last known market worth' : `Market worth · ${shortDate(inv.worthDate)}`) : 'Total invested (principal)')
      : t === 'spending'
        ? 'Available in bucket'
        : 'Cash set aside in bucket';
  const headlineAmount = t === 'saving'
    ? totalSaved
    : t === 'investment'
      ? (inv?.worthPaise ?? invNet)
      : c.balancePaise;

  modal(
    c.name,
    `<div class="bucket-modal-summary">
       <div>
         <span class="eyebrow">${headlineLabel}</span>
         <p class="big-money ${headlineAmount < 0 ? 'negative' : ''}">${money(headlineAmount)}</p>
       </div>
       <div class="bucket-quick-actions">
         ${button(c.archived ? 'Record withdrawal' : t === 'spending' ? '+ Log expense' : ['bill', 'loan'].includes(t) ? 'Pay bill / EMI' : t === 'investment' ? 'Record SIP / invest' : 'Log transfer', c.archived ? 'withdraw' : 'expense', `data-id="${id}"`, 'primary small')}
         ${t === 'investment' ? button('Update worth / prior cost', 'worth', `data-id="${id}"`, 'ghost small') : ''}
         ${!c.archived && (t==='investment' || (t==='saving' && c.externalSavedPaise>0)) ? button('Withdraw','withdraw',`data-id="${id}"`,'ghost small') : ''}
         ${button(icon('activity',16)+'Move money','move',c.balancePaise>0 ? `data-from="${id}"` : `data-to="${id}"`,'ghost small')}
       </div>
     </div>
     <dl class="kv">
       <div><dt>Bucket type</dt><dd>${bucketSymbol(bt.icon, 16)} ${esc(bt.name)}</dd></div>
       ${t === 'investment' ? `
         <div><dt>Cash awaiting transfer</dt><dd>${money(c.balancePaise)}</dd></div>
         <div><dt>Net invested</dt><dd>${money(invNet)}</dd></div>
         ${inv?.worthPaise != null ? `<div><dt>Market gain / loss</dt><dd class="${inv.gainPaise > 0 ? 'positive' : inv.gainPaise < 0 ? 'negative' : ''}">${inv.gainPaise == null ? '—' : `${inv.gainPaise >= 0 ? '+' : ''}${money(inv.gainPaise)}`}</dd></div>` : ''}
       ` : ''}
       ${t === 'saving' ? `
         <div><dt>Saved inside tracked bank account</dt><dd>${money(c.balancePaise)}</dd></div>
         <div><dt>Saved outside this bank</dt><dd>${money(c.externalSavedPaise ?? c.openingSavedPaise ?? 0)}</dd></div>
       ` : ''}
       <div><dt>Monthly rule</dt><dd>${['bill','loan'].includes(t) ? 'Unpaid amounts carry forward' : c.rollover ? 'Unused money rolls over to next cycle' : 'Resets every month'}</dd></div>
       ${!['bill','loan'].includes(t) && c.capPaise != null ? `<div><dt>Funding cap</dt><dd>${money(c.capPaise)}</dd></div>` : ''}
       ${row?.carryPaise ? `<div><dt>Carried from last cycle</dt><dd>${money(row.carryPaise)}</dd></div>` : ''}
     </dl>
     ${t === 'saving' && app.period === currentMonth() ? `
       <form class="bill-status-form" data-form="saving-opening" data-id="${id}" novalidate>
         <h3>Check external savings balance</h3>
         ${amountField('Current amount held outside your tracked bank', 'openingSaved', rupees(c.externalSavedPaise ?? c.openingSavedPaise ?? 0), false, '0')}
         <p class="fine">If part of your current bank balance belongs to ${esc(c.name)}, use <strong>Move money</strong> to move it from Unassigned. Transfers and withdrawals update external savings automatically. Use this field to set or correct the external balance; older transfers are not added again.</p>
         ${actions('Save external amount')}
       </form>` : ''}
     ${commitment && ['bill', 'loan'].includes(t) ? `
       <form class="bill-status-form" data-form="bill" data-id="${id}" novalidate>
         <h3>Bill status for ${monthName(app.period)}</h3>
         <div class="form-grid">
           <label class="field">
             <span>Bill cycle (starting month)</span>
             <input name="period" type="month" value="${app.period}" required>
           </label>
           ${amountField('Actual bill / EMI amount', 'amount', rupees(commitment.targetPaise))}
         </div>
         <label class="check highlight-check">
           <input name="settled" type="checkbox" ${commitment.status === 'done' ? 'checked' : ''}>
           Mark as fully paid / already settled in opening balance
         </label>
         <p class="fine">Use this if a variable bill cost less than planned, or was already paid before you started using Khaata.</p>
         ${actions('Update bill status')}
       </form>` : ''}
     ${bucketTxs.length ? `
       <div class="bucket-tx-history">
         <span class="eyebrow">Entries in ${monthName(app.period)}</span>
         <div class="recent-list">
           ${bucketTxs.map(tx => `
             <button class="recent-row" type="button" data-action="edit" data-id="${tx.id}">
               <span class="recent-main">
                 <strong>${esc(tx.description)}${tx._pending ? ' <span class="pending-tag">Syncing</span>' : ''}</strong>
                 <small>${shortDate(tx.date)}</small>
               </span>
               <strong class="${tx.direction === 'in' ? 'positive' : ''}">${tx.direction === 'in' ? '+' : '−'}${money(tx.amountPaise)}</strong>
             </button>`).join('')}
         </div>
       </div>` : ''}`,
    '', c.icon
  );
}

function openWorth(id) {
  const i = app.data.derived.investments.find(i => i.categoryId === id);
  const c = cat(id);
  const history = c.historyConfirmed ? (i.historyComplete ? (i.openingCostPaise ? 'existing' : 'new') : 'unknown') : '';
  modal(
    `Update ${i.name} value`,
    `<form data-form="worth" data-id="${id}" novalidate>
      ${amountField('Market value of holdings', 'worth', rupees(i.worthPaise))}
      <label class="field"><span>Value as of</span><input name="valueDate" type="date" value="${today()}" min="${app.data.settings.openingDate || ''}" max="${today()}" required></label>
      <details class="form-details" ${!c.historyConfirmed ? 'open' : ''}>
        <summary>Opening holdings history (set once)</summary>
        <label class="field">
          <span>Did you already hold investments in ${esc(i.name)} before starting Khaata?</span>
          <select name="history" required>
            <option value="" disabled ${!history ? 'selected' : ''}>Choose once</option>
            <option value="new" ${history === 'new' ? 'selected' : ''}>No — I started investing here with Khaata</option>
            <option value="existing" ${history === 'existing' ? 'selected' : ''}>Yes — I already held investments here</option>
            <option value="unknown" ${history === 'unknown' ? 'selected' : ''}>I’m not sure (hide gain/loss)</option>
          </select>
        </label>
        <div data-opening-cost ${history !== 'existing' ? 'hidden' : ''}>
          ${amountField('Original cost of those pre-existing holdings', 'cost', i.openingCostPaise ? rupees(i.openingCostPaise) : '', false)}
          <p class="fine">What you originally paid for holdings you already owned when starting Khaata. Leave blank if unknown.</p>
        </div>
      </details>
      ${actions('Save value')}
    </form>`,
    'Market worth is tracked per investment bucket, separate from the cash in your bank.'
  );
}

function openReconcile() {
  modal(
    'Match with your bank app',
    `<form data-form="reconcile" novalidate>
      <div class="fund-summary">
        <div>
          <span>Khaata’s recorded bank balance</span>
          <small>Based on your logged income &amp; expenses</small>
        </div>
        <strong>${money(app.data.derived.bankBalancePaise)}</strong>
      </div>
      ${amountField('Actual balance shown in your bank app right now', 'balance', rupees(app.data.derived.bankBalancePaise))}
      <p class="hint">If the numbers differ, Khaata will create a balance correction so your total matches reality immediately. You can identify what transaction caused the difference whenever you’re ready.</p>
      ${actions('Compare & match')}
    </form>`,
    'Keep Khaata in sync with your real bank account.'
  );
}

function alertBucketOptions(txTypeKey, selectedId) {
  const allowed = app.data.categories.filter(c =>
    (!c.archived || c.id === selectedId || ['withdraw', 'refund'].includes(txTypeKey)) &&
    (['expense', 'refund'].includes(txTypeKey)
      ? ['bill', 'spending'].includes(type(c))
      : ['saving', 'investment', 'loan'].includes(type(c)))
  );
  const groups = new Map();
  for (const c of allowed) {
    const btName = catBucketType(c)?.name || 'Buckets';
    if (!groups.has(btName)) groups.set(btName, []);
    groups.get(btName).push(c);
  }
  const hasSelected = allowed.some(c => c.id === selectedId);
  return '<option value="" ' + (!hasSelected ? 'selected ' : '') + 'disabled>Choose a bucket</option>' +
    [...groups.entries()].map(([gName, items]) =>
      `<optgroup label="${esc(gName)}">${items.map(c => `<option value="${c.id}" ${c.id === selectedId ? 'selected' : ''}>${esc(c.name)}${c.archived ? ' (Paused)' : ` · ${money(c.balancePaise)}`}</option>`).join('')}</optgroup>`
    ).join('');
}

function formatAlertTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

function alertCard(a) {
  const isOut = a.direction === 'out';
  const defaultType = a.suggestedType || (isOut ? 'expense' : 'income');
  const typeChoices = isOut
    ? [['expense', 'Expense'], ['transfer', 'Transfer']]
    : [['income', 'Income'], ['refund', 'Refund'], ['withdraw', 'Withdraw']];
  const quickSpending = active().filter(c => type(c) === 'spending').slice(0, 6);
  const selectedId = a.suggestedCategoryId || '';
  const initialPeriod = paymentPeriodFor(a.date, selectedId && isOut ? cat(selectedId) : null, app.data.settings);
  const meta = [
    formatAlertTime(a.receivedAt) || shortDate(a.date),
    a.reference ? `Ref ${a.reference}` : '',
    a.accountTail ? `A/c ••${a.accountTail}` : '',
    a.reportedBalancePaise != null ? `Bank bal ${money(a.reportedBalancePaise)}` : ''
  ].filter(Boolean);
  const defaultNotes = a.reference ? `UPI Ref ${a.reference}` : '';

  return `<form class="alert-card" data-form="alert-confirm" data-id="${esc(a.id)}" data-direction="${esc(a.direction)}" data-budget-override="false" novalidate>
    <div class="alert-card-head">
      <div class="alert-card-title">
        <span class="alert-dir-pill ${isOut ? 'is-out' : 'is-in'}">${isOut ? 'Debit' : 'Credit'}</span>
        <strong class="alert-amount ${isOut ? '' : 'positive'}">${isOut ? '−' : '+'}${money(a.amountPaise)}</strong>
      </div>
      <small class="alert-meta">${esc(meta.join(' · '))}</small>
    </div>
    ${a.possibleDuplicates?.length ? `
      <div class="alert-dup-box">
        <div>
          <strong>Possible duplicate already in Khaata</strong>
          ${a.possibleDuplicates.map(d => `<small>${esc(d.description)} · ${shortDate(d.date)} · ${d.source === 'pending' ? 'Another waiting alert' : d.source === 'queued' ? 'Queued entry' : d.kind === 'adjustment' ? 'Balance correction' : d.source === 'manual' ? 'Manual entry' : 'Recorded alert'}${cat(d.categoryId) ? ` (${esc(cat(d.categoryId).name)})` : ''}</small>`).join('')}
        </div>
        ${button('Dismiss duplicate', 'alert-dismiss', `data-id="${esc(a.id)}" data-reason="Duplicate of existing entry"`, 'small ghost')}
      </div>` : ''}
    <div class="tx-type-pills alert-type-pills" role="group" aria-label="Transaction type">
      ${typeChoices.map(([v, l]) => `<button type="button" class="tx-pill ${v === defaultType ? 'active' : ''}" data-action="alert-type" data-type="${v}">${l}</button>`).join('')}
    </div>
    <input type="hidden" name="txType" value="${esc(defaultType)}">
    ${!isOut && a.reversiblePayments?.length ? `
      <label class="field alert-reverse-field">
        <span>Returning a failed payment? <em>optional</em></span>
        <select name="reverseTransactionId">
          <option value="">No — record as normal ${defaultType}</option>
          ${a.reversiblePayments.map(p => `<option value="${esc(p.id)}">Reverse: ${esc(p.description)} (${money(p.amountPaise)} on ${shortDate(p.date)} · ${esc(cat(p.categoryId)?.name || 'Bucket')})</option>`).join('')}
        </select>
      </label>` : ''}
    ${!isOut && app.data.settings.paydayCycles ? `
      <label class="check highlight-check" data-alert-salary ${defaultType === 'income' ? '' : 'hidden'}>
        <input type="checkbox" name="salary">
        <span>Salary received · Start a new cycle</span>
      </label>` : ''}
    <div class="alert-card-fields">
      <label class="field">
        <span>Description</span>
        <input name="description" value="${esc(a.description)}" maxlength="120" placeholder="e.g. Lunch, groceries, auto" required>
      </label>
      <label class="field" data-alert-category ${defaultType === 'income' ? 'hidden' : ''}>
        <span>Bucket</span>
        <select name="categoryId" data-selected="${esc(selectedId)}" ${defaultType === 'income' ? 'disabled' : 'required'}>
          ${alertBucketOptions(defaultType, selectedId)}
        </select>
      </label>
    </div>
    ${isOut && quickSpending.length ? `
      <div class="alert-quick-buckets" data-alert-quick ${defaultType === 'expense' ? '' : 'hidden'}>
        ${quickSpending.map(c => `<button type="button" class="type-chip ${c.id === selectedId ? 'active' : ''}" data-action="alert-pick-bucket" data-cat="${esc(c.id)}">${esc(c.name)}</button>`).join('')}
      </div>` : ''}
    <label class="check highlight-check" data-alert-settled hidden>
      <input type="checkbox" name="settled">
      <span>Mark this cycle’s bill / EMI as fully paid</span>
    </label>
    <p class="hint bucket-warning" data-alert-warning hidden></p>
    <details class="form-details alert-more">
      <summary>Edit amount, date, cycle or view SMS</summary>
      <div class="form-grid">
        ${amountField('Amount', 'amount', rupees(a.amountPaise))}
        <label class="field">
          <span>Date money moved</span>
          <input name="date" type="date" value="${esc(a.date)}" min="${app.data.settings.openingDate || ''}" max="${today()}" required>
        </label>
      </div>
      <label class="field" data-alert-period>
        <span>Budget cycle</span>
        <input name="budgetPeriod" type="month" value="${esc(initialPeriod)}" required>
      </label>
      <label class="field">
        <span>Note <em>optional</em></span>
        <input name="notes" value="${esc(defaultNotes)}" maxlength="300" placeholder="Optional note…">
      </label>
      ${a.rawSnippet ? `<p class="alert-snippet">${esc(a.rawSnippet)}</p>` : ''}
    </details>
    <div class="alert-card-actions">
      <button class="btn primary small" type="submit">Confirm &amp; record</button>
      ${button('Dismiss', 'alert-dismiss', `data-id="${esc(a.id)}"`, 'small ghost')}
    </div>
  </form>`;
}

function updateAlertCard(form) {
  if (!form) return;
  const k = form.elements.txType.value;
  const reversing = Boolean(form.elements.reverseTransactionId?.value);
  const select = form.elements.categoryId;
  const currentSel = select.value || select.dataset.selected || '';

  for (const pill of $$('.alert-type-pills .tx-pill', form)) {
    pill.classList.toggle('active', pill.dataset.type === k);
    pill.disabled = reversing;
  }

  const hideCategory = k === 'income' || reversing;
  const catWrap = $('[data-alert-category]', form);
  if (catWrap) catWrap.hidden = hideCategory;
  select.disabled = hideCategory;
  select.required = !hideCategory;
  if (!hideCategory) {
    select.innerHTML = alertBucketOptions(k, currentSel);
    const stillValid = [...select.options].some(o => o.value && o.value === currentSel);
    select.value = stillValid ? currentSel : '';
    select.dataset.selected = select.value;
  }

  const quick = $('[data-alert-quick]', form);
  if (quick) {
    quick.hidden = reversing || k !== 'expense';
    for (const chip of $$('[data-action="alert-pick-bucket"]', quick)) {
      chip.classList.toggle('active', chip.dataset.cat === select.value);
    }
  }

  const salaryBox = $('[data-alert-salary]', form);
  if (salaryBox) {
    salaryBox.hidden = reversing || k !== 'income';
    if (salaryBox.hidden && form.elements.salary) form.elements.salary.checked = false;
  }
  const startingSalary = Boolean(!reversing && k === 'income' && form.elements.salary?.checked);

  const periodWrap = $('[data-alert-period]', form);
  if (periodWrap) periodWrap.hidden = reversing || startingSalary;

  const c = !hideCategory ? cat(select.value) : null;
  const isBill = Boolean(c && ['bill', 'loan'].includes(type(c)) && txMapping[k]?.direction === 'out' && !reversing);
  const settledWrap = $('[data-alert-settled]', form);
  if (settledWrap) {
    settledWrap.hidden = !isBill;
    if (!isBill && form.elements.settled) form.elements.settled.checked = false;
  }

  if (form.dataset.budgetOverride !== 'true' && form.elements.date?.value && form.elements.budgetPeriod) {
    form.elements.budgetPeriod.value = paymentPeriodFor(
      form.elements.date.value,
      txMapping[k]?.direction === 'out' ? c : null,
      app.data.settings
    );
  }

  const warn = $('[data-alert-warning]', form);
  if (warn) {
    const amount = paise(form.elements.amount?.value || 0);
    const gap = c ? amount - (c.balancePaise || 0) : 0;
    const showWarn = Boolean(c && !reversing && txMapping[k]?.direction === 'out' && gap > 0);
    warn.hidden = !showWarn;
    warn.textContent = showWarn
      ? `Heads up: ${c.name} only has ${money(c.balancePaise)}, so it will be ${money(gap)} short.`
      : '';
  }
}

function openAlerts(tab = null, preserveScroll = false) {
  const prevScroll = preserveScroll ? ($('#modal-root .modal-body')?.scrollTop || 0) : 0;
  const a = alertsState();
  const activeTab = tab || (a.pendingCount > 0 ? 'pending' : 'reviewed');
  const readyAlerts = a.pending.filter(item => item.suggestedCategoryId && !(item.possibleDuplicates?.length)).slice(0,100);
  const reviewedRows = a.reviewed.map(item => {
    const summary = item.confirmedSummary;
    const desc = summary?.description || item.description;
    const amount = summary?.amountPaise ?? item.amountPaise;
    const dir = summary?.direction || item.direction;
    const bucket = summary?.categoryId ? cat(summary.categoryId)?.name : summary?.startsCycle ? 'Salary · cycle start' : summary?.kind === 'income' ? 'Income' : null;
    const sub = [
      shortDate(summary?.date || item.date),
      item.status === 'confirmed' ? (bucket || 'Recorded') : (item.dismissReason || 'Dismissed'),
      item.status === 'confirmed' && !item.transactionExists ? 'Entry deleted from Activity' : ''
    ].filter(Boolean).join(' · ');
    return `<div class="alert-reviewed-row">
      <div class="alert-reviewed-main">
        <div class="row">
          <span class="alert-status-pill ${item.status === 'confirmed' ? 'is-on' : 'is-off'}">${item.status === 'confirmed' ? 'Confirmed' : 'Dismissed'}</span>
          <strong>${esc(desc)}${item._pending ? ' <span class="pending-tag">Syncing</span>' : ''}</strong>
        </div>
        <small>${esc(sub)}</small>
      </div>
      <div class="alert-reviewed-right">
        <strong class="${dir === 'in' ? 'positive' : ''}">${dir === 'in' ? '+' : '−'}${money(amount)}</strong>
        ${button(item.status === 'confirmed' ? 'Undo' : 'Restore', 'alert-undo', `data-id="${esc(item.id)}"`, 'small ghost')}
      </div>
    </div>`;
  }).join('');

  modal(
    'Bank & UPI alerts',
    `<div class="alert-tabs-bar">
      <div class="alert-tabs" role="tablist">
        <button type="button" class="type-chip ${activeTab === 'pending' ? 'active' : ''}" data-action="alert-tab" data-tab="pending" aria-selected="${activeTab === 'pending'}">Waiting (${a.pendingCount})</button>
        <button type="button" class="type-chip ${activeTab === 'reviewed' ? 'active' : ''}" data-action="alert-tab" data-tab="reviewed" aria-selected="${activeTab === 'reviewed'}">Recently reviewed (${a.reviewed.length})</button>
      </div>
      ${button(icon('upload', 14) + 'Import PhonePe PDF', 'open-phonepe-import', '', 'small ghost')}
    </div>
    ${activeTab === 'pending' && readyAlerts.length >= 2 ? `
      <div class="alert-ready-bar">
        <span><strong>${readyAlerts.length} alerts</strong> already matched to buckets (no duplicates)</span>
        ${button(`Confirm ${readyAlerts.length} ready`, 'alert-confirm-ready', `data-ids="${esc(readyAlerts.map(x => x.id).join(','))}"`, 'small primary')}
      </div>` : ''}
    ${activeTab === 'pending'
      ? (a.pending.length
          ? `<div class="alert-stack">${a.pending.map(alertCard).join('')}</div>`
          : `<div class="empty">All caught up — no pending bank alerts.<br><small>Incoming CBI alerts or imported PhonePe statements will wait here until you confirm them.</small></div>`)
      : (reviewedRows
          ? `<p class="hint">Undo a confirmed alert to remove its transaction from your ledger and move it back to Waiting.</p><div class="alert-reviewed-list">${reviewedRows}</div>`
          : '<div class="empty">No recently reviewed alerts yet.</div>')}`,
    'Nothing affects your balance, buckets or salary cycles until you confirm it.',
    '🏦'
  );
  for (const form of $$('#modal-root [data-form="alert-confirm"]')) {
    updateAlertCard(form);
  }
  const bodyEl = $('#modal-root .modal-body');
  if (bodyEl) bodyEl.scrollTop = prevScroll;
}

let phonePePreview = null;

function openPhonePeImport(preview = null) {
  phonePePreview = preview;
  const defaultTail = mobileAlertStatus()?.accountTail ?? '1694';
  const openingDate = app.data.settings.openingDate || '';

  if (!preview) {
    modal(
      'Import PhonePe statement PDF',
      `<div class="phonepe-import-setup">
        <p class="hint">Export a PDF from <strong>PhonePe → History → Download Statement</strong>. Khaata skips anything already captured by CBI SMS (matching exact UTR), filters to your CBI account, and previews every new item before adding to Pending.</p>
        <div class="form-grid">
          <label class="field">
            <span>CBI account last 4 digits</span>
            <input id="phonepe-tail" maxlength="4" inputmode="numeric" placeholder="1694 (or blank for all)" value="${esc(defaultTail)}">
          </label>
          <label class="field">
            <span>Only on or after <em>optional</em></span>
            <input id="phonepe-from" type="date" value="${esc(openingDate)}" min="${esc(openingDate)}" max="${today()}">
          </label>
        </div>
        ${openingDate ? `<p class="fine">Transactions before your Khaata opening date (${shortDate(openingDate)}) are automatically skipped so your starting balance isn’t counted twice.</p>` : ''}
        <div class="settings-buttons">
          <label class="btn primary">${icon('upload', 16)} Choose PhonePe PDF<input id="phonepe-pdf-file" type="file" accept=".pdf,application/pdf" hidden></label>
          ${button('Back to alerts', 'open-alerts', '', 'ghost')}
        </div>
      </div>`,
      'Preview before importing — nothing touches your balance until you confirm in Pending.',
      '📄'
    );
    return;
  }

  const c = preview.counts || {};
  const skippedParts = [
    c.alreadyRecorded ? `${c.alreadyRecorded} already in ledger` : '',
    c.alreadyPending ? `${c.alreadyPending} already waiting` : '',
    c.skippedOtherAccount ? `${c.skippedOtherAccount} other account` : '',
    c.skippedBeforeOpening ? `${c.skippedBeforeOpening} before opening date` : '',
    c.skippedBeforeFromDate ? `${c.skippedBeforeFromDate} before selected date` : '',
    c.skippedFailed ? `${c.skippedFailed} failed/pending` : '',
    c.skippedFuture ? `${c.skippedFuture} future date` : ''
  ].filter(Boolean);

  const selectableCount = (preview.candidates?.length || 0) + (preview.enrichments?.length || 0);
  const initialSelected =
    (preview.candidates || []).filter(item => item.selectedByDefault).length +
    (preview.enrichments?.length || 0);

  modal(
    'PhonePe statement preview',
    `<form data-form="phonepe-commit" class="phonepe-preview-form" novalidate>
      <div class="phonepe-summary-bar">
        <div>
          <strong>${preview.statementRange ? esc(preview.statementRange) : `${preview.pageCount} page${preview.pageCount === 1 ? '' : 's'}`}</strong>
          <small>${preview.totalParsed} transaction${preview.totalParsed === 1 ? '' : 's'} read across ${preview.pageCount} page${preview.pageCount === 1 ? '' : 's'}${preview.accountTail ? ` · filtered to A/c ••${esc(preview.accountTail)}` : ''}</small>
        </div>
        <div class="phonepe-summary-pills">
          <span class="alert-status-pill is-on">${c.newCount || 0} new</span>
          ${c.enrichCount ? `<span class="alert-status-pill is-on">${c.enrichCount} enrich CBI SMS</span>` : ''}
          ${skippedParts.length ? `<span class="alert-status-pill is-off">${esc(skippedParts.join(' · '))}</span>` : ''}
        </div>
      </div>
      ${c.unparsedCount ? `<p class="hint bucket-warning">Heads up: ${c.unparsedCount} row${c.unparsedCount === 1 ? '' : 's'} could not be read cleanly and were skipped. Check your PhonePe statement if an entry is missing.</p>` : ''}
      ${preview.enrichments?.length ? `
        <div class="phonepe-section">
          <span class="eyebrow">Enrich waiting CBI SMS alerts (${preview.enrichments.length})</span>
          <p class="fine">These UTRs are already in Waiting from CBI SMS — selecting them adds the PhonePe merchant/person name without creating duplicates.</p>
          <div class="phonepe-list">
            ${preview.enrichments.map((item, idx) => `
              <label class="phonepe-row">
                <input type="checkbox" name="enrich" value="${idx}" checked>
                <span class="phonepe-row-main">
                  <strong>${esc(item.existingDescription)} → ${esc(item.description)}</strong>
                  <small>${shortDate(item.date)}${item.timeText ? ' · ' + esc(item.timeText) : ''}${item.reference ? ' · UTR ' + esc(item.reference) : ''}</small>
                </span>
                <strong class="${item.direction === 'in' ? 'positive' : ''}">${item.direction === 'in' ? '+' : '−'}${money(item.amountPaise)}</strong>
              </label>`).join('')}
          </div>
        </div>` : ''}
      ${preview.candidates?.length ? `
        <div class="phonepe-section">
          <div class="between">
            <span class="eyebrow">New transactions (${preview.candidates.length})</span>
            <div class="row">
              ${button('Select all', 'phonepe-select-all', '', 'small ghost')}
              ${button('None', 'phonepe-select-none', '', 'small ghost')}
            </div>
          </div>
          <div class="phonepe-list">
            ${preview.candidates.map((item, idx) => {
              const dup = item.possibleDuplicates?.[0];
              const suggested = item.suggestedCategoryId ? cat(item.suggestedCategoryId)?.name : null;
              return `<label class="phonepe-row ${dup ? 'is-dup' : ''}">
                <input type="checkbox" name="candidate" value="${idx}" ${item.selectedByDefault ? 'checked' : ''}>
                <span class="phonepe-row-main">
                  <strong>${esc(item.description)}</strong>
                  <small>${shortDate(item.date)}${item.timeText ? ' · ' + esc(item.timeText) : ''}${suggested ? ' · Suggested: ' + esc(suggested) : item.suggestedType === 'refund' ? ' · Suggested: Refund' : ''}${item.reference ? ' · UTR ' + esc(item.reference) : ''}</small>
                  ${dup ? `<small class="phonepe-dup-note">Unchecked: matches ${dup.source === 'manual' ? 'manual entry' : 'existing entry'} "${esc(dup.description)}" on ${shortDate(dup.date)}</small>` : ''}
                </span>
                <strong class="${item.direction === 'in' ? 'positive' : ''}">${item.direction === 'in' ? '+' : '−'}${money(item.amountPaise)}</strong>
              </label>`;
            }).join('')}
          </div>
        </div>` : ''}
      ${!selectableCount ? '<div class="empty">Nothing new to import — every matching transaction from this statement is already in Khaata.</div>' : ''}
      <div class="modal-actions">
        ${button('Choose another PDF', 'open-phonepe-import', '', 'ghost')}
        ${selectableCount ? `<button class="btn primary" type="submit" data-phonepe-submit ${initialSelected ? '' : 'disabled'}>Add ${initialSelected} to Pending</button>` : button('View Pending alerts', 'open-alerts', '', 'primary')}
      </div>
    </form>`,
    'Uncheck any test or self-transfer before adding to Pending.',
    '📄'
  );
}

function updatePhonePeSelectionCount() {
  const form = $('[data-form="phonepe-commit"]');
  if (!form) return;
  const count = $$('input[type="checkbox"]:checked', form).length;
  const btn = $('[data-phonepe-submit]', form);
  if (btn) {
    btn.disabled = count === 0;
    btn.textContent = count ? `Add ${count} to Pending` : 'Select transactions to add';
  }
}

async function uploadPhonePePdf(file) {
  if (!file) return;
  if (mobileStore && !navigator.onLine) throw new Error('You need an internet connection to import a PhonePe PDF.');
  if (file.size > 8 * 1024 * 1024) throw new Error('PDF file is larger than 8 MB.');
  const tail = ($('#phonepe-tail')?.value ?? mobileAlertStatus()?.accountTail ?? '').replace(/\D/g, '').slice(-4);
  const fromDate = $('#phonepe-from')?.value || '';
  const qs = new URLSearchParams({ period: app.period });
  if (tail) qs.set('accountTail', tail);
  if (fromDate) qs.set('fromDate', fromDate);
  const response = await fetch(`/api/alerts/import/phonepe/preview?${qs.toString()}`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf' },
    body: file
  });
  const data = await response.json();
  if (data.code === 'LOGIN') {
    if (deviceGate('expired')) throw new Error('Unlock Khaata to continue.');
  }
  if (!response.ok) throw new Error(data.error || 'Could not read that PhonePe PDF.');
  openPhonePeImport(data);
}

async function undoAlertAction(alertId, expectedReview) {
  const existing = alertsState().reviewed.find(a => a.id === alertId);
  expectedReview ||= existing?.reviewKey || existing?.reviewedAt;
  if (!expectedReview) throw new Error('Refresh and check this alert before undoing it.');
  if (existing?.confirmedSummary?.startsCycle) {
    const res = await change(`/api/alerts/${alertId}/undo`, {expectedReview});
    render();
    if (app.modal && $('#modal-root .alert-tabs')) openAlerts('pending');
    toast(res.transactionDeleted ? 'Undone — transaction removed and alert moved back to Waiting.' : 'Alert moved back to Waiting.');
    return;
  }
  const wasConfirmed = existing ? existing.status === 'confirmed' : true;
  const desc = existing?.confirmedSummary?.description || existing?.description || 'Bank alert';
  const amt = existing ? money(existing.confirmedSummary?.amountPaise ?? existing.amountPaise) : '';
  dispatchAlertAction({
    action: 'undo',
    alertId, payload:{expectedReview},
    path: `/api/alerts/${alertId}/undo`,
    body: {expectedReview},
    label: `Undo: ${desc}`,
    detail: amt,
    op: { kind: 'alert_undo', alertId, expectedReview, createdAt: new Date().toISOString() }
  });
  if (app.modal && $('#modal-root .alert-tabs')) {
    openAlerts('pending');
  }
  toast(wasConfirmed ? 'Undone — transaction removed and alert moved back to Waiting.' : 'Alert moved back to Waiting.');
}

async function undoAlertBatchAction(alertIds, expectedReview) {
  if (!alertIds?.length) return;
  dispatchAlertAction({
    action: 'undo-batch', payload:{expectedReview},
    alertIds,
    path: '/api/alerts/undo-batch',
    body: { alertIds, expectedReview },
    label: `Undo ${alertIds.length} alerts`,
    detail: 'Batch undo',
    op: { kind: 'alert_undo_batch', alertIds, expectedReview, createdAt: new Date().toISOString() }
  });
  if (app.modal && $('#modal-root .alert-tabs')) {
    openAlerts('pending');
  }
  toast('Batch undone — moved back to Waiting.');
}

function help() {
  modal(
    'How Khaata works',
    `<div class="help-steps">
      <div class="help-step">
        <span>1</span>
        <div>
          <strong>Plan your bucket types &amp; buckets (Monthly Plan)</strong>
          <p>Use the standard bucket types (Bills, Loans, Savings, Investments, Everyday Spending) or add your own with custom rules. Add as many buckets as you need inside each type—like multiple SIPs under Investments. Everyday spending sliders self-adjust to keep 100%.</p>
        </div>
      </div>
      <div class="help-step">
        <span>2</span>
        <div>
          <strong>Fund the month on payday (Fund cycle)</strong>
          <p>Choose <strong>Income → Salary received</strong> on the date you get paid, then review <strong>Fund cycle</strong>. Khaata pours your unassigned bank cash into your buckets—covering bills and high-priority bucket types first if cash is tight.</p>
        </div>
      </div>
      <div class="help-step">
        <span>3</span>
        <div>
          <strong>Spend &amp; adjust (Overview)</strong>
          <p>Log expenses as money leaves your bank. If a bucket runs low, use <strong>Move money</strong> to shift budget from another bucket without changing your bank balance.</p>
        </div>
      </div>
    </div>
    <details>
      <summary>Bucket types &amp; configurable rules</summary>
      <p>Every bucket type has configurable rules: how it is planned (Fixed ₹ vs Flexible %), whether unused cash rolls over to next cycle, default maximum cap, default due day, funding priority, and whether it can receive surplus money.</p>
    </details>
    <details>
      <summary>Multiple investment buckets</summary>
      <p>You can create separate buckets under Investments for each SIP, PPF, stock, or gold holding. Each investment bucket tracks its own reserved cash in your bank AND its own market worth and gain/loss.</p>
    </details>
    <details>
      <summary>Self-adjusting spending sliders</summary>
      <p>In Everyday Spending, dragging a slider or typing a percentage automatically rebalances the other unlocked spending buckets so the total is always 100%. Click the lock button on any row to hold its percentage fixed while adjusting others.</p>
    </details>
    <details>
      <summary>Log transaction vs. Move money</summary>
      <p><strong>Log expense / income / transfer</strong> records real money entering or leaving your bank account. <strong>Move money</strong> only rearranges labels between your virtual buckets—your bank balance stays untouched.</p>
    </details>`
  );
}

/* ------------------------------------------------------------------ */
/* Navigation & Event Listeners                                       */
/* ------------------------------------------------------------------ */

function navigate(view) {
  if (app.dirty && !confirm('Discard unsaved plan changes?')) return;
  app.dirty = false;
  close();
  app.view = view;
  location.hash = view;
  window.scrollTo(0, 0);
  render();
}

async function selectMonth(period) {
  if (app.dirty && !confirm('Discard unsaved plan changes?')) return;
  app.dirty = false;
  const response = await api('/api/state', {period});
  setServerState(response.state);
  render();
}

async function handleAction(el) {
  const id = el.dataset.id;
  switch (el.dataset.action) {
    case 'expense-sync':
    case 'sync-status':
      openSyncStatus();
      break;
    case 'sync-retry-all': {
      for (const item of webOutbox) {
        if (item.status === 'error') {
          item.status = 'queued';
          item.error = null;
        }
      }
      if (mobileStore) mobileStore.retry();
      if (mobileAlerts) mobileAlerts.retry();
      refreshNeeded = true;
      lastActivity = Date.now();
      reprojectAndRender();
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        toast('Still offline — changes will sync automatically when connected.');
      } else {
        await drainWebOutbox();
        if (!webOutbox.some(x => x.status === 'error')) {
          try {
            await refresh();
          } catch {
            offlineView = true;
            showSync();
          }
        }
      }
      if (app.modal && $('#modal-root .sync-hero')) openSyncStatus();
      break;
    }
    case 'web-op-discard': {
      const idx = webOutbox.findIndex(x => x.id === id);
      if (idx !== -1) {
        webOutbox.splice(idx, 1);
        reprojectAndRender();
        toast('Failed change discarded.');
      }
      break;
    }
    case 'expense-retry':
      close(); mobileStore.retry(); refreshNeeded=true; lastActivity=Date.now();
      await refresh(); break;
    case 'expense-discard':
      if (confirm('Remove this rejected change from this phone?')) {
        mobileStore.discard(id);
        mobilePrevRows = safeWaitingExpenses();
        queueVersion = mobileStore.pending();
        reprojectAndRender();
      }
      break;
    case 'logout':
      if (waitingExpenses().length || mobileAlertStatus()?.queuedCount || webOutbox.some(x => x.status !== 'error')) {
        throw new Error('Sync or review pending changes before signing out.');
      }
      await api('/api/logout', {method:'POST'});
      if (!deviceGate('logout')) location.reload();
      break;
    case 'nav':
      if (['plan','settings'].includes(el.dataset.view) && app.period !== currentMonth()) await selectMonth(currentMonth());
      navigate(el.dataset.view);
      break;
    case 'close':
      close();
      break;
    case 'toggle-key': {
      const inp = el.closest('.key-input-wrap')?.querySelector('input');
      if (inp) {
        const showing = inp.type === 'text';
        inp.type = showing ? 'password' : 'text';
        el.textContent = showing ? 'Show' : 'Hide';
        el.setAttribute('aria-label', showing ? 'Show key' : 'Hide key');
        inp.focus();
      }
      break;
    }
    case 'review-bills':
      $('.all-buckets').open = false;
      $('#bills-heading').focus();
      break;
    case 'explain-guide':
      explainGuide();
      break;
    case 'this-month':
      await selectMonth(currentMonth());
      break;
    case 'filter-type':
      app.showCommitments = true;
      app.typeFilter = id || 'all';
      $('.obligations').outerHTML = commitmentsView();
      $('.obligations [aria-pressed=true]')?.focus({ preventScroll: true });
      break;
    case 'open-bucket-type':
      openBucketType({ id, defaultKind: el.dataset.kind });
      break;
    case 'delete-bucket-type': {
      if (app.dirty) throw new Error('Save your plan before removing a bucket type.');
      const bt = findBucketType(id);
      if (confirm(`Remove the "${bt?.name || 'selected'}" bucket type? Any empty buckets in it will be archived.`)) {
        await change(`/api/bucket-types/${id}`, undefined, 'DELETE');
        close();
        render();
        toast('Bucket type removed.');
      }
      break;
    }
    case 'quick-add-bucket':
      if (app.period !== currentMonth()) await selectMonth(currentMonth());
      openQuickAddBucket(el.dataset.type);
      break;
    case 'expense':
      openTransaction({ categoryId: id });
      break;
    case 'withdraw':
      openTransaction({ categoryId: id, withdraw: true });
      break;
    case 'salary':
      openTransaction({income:true, salary:true});
      break;
    case 'income':
      openTransaction({ income: true });
      break;
    case 'tx-type': {
      const f = $('[data-form=tx]');
      if (f && f.elements.txType) {
        if (f.elements.salary?.checked && el.dataset.type !== 'income') {
          f.elements.salary.checked = false;
          syncTransactionPeriod(f, 'salary');
        }
        f.elements.txType.value = el.dataset.type;
        updateTransactionFields();
      }
      break;
    }
    case 'edit-salary':
      openTransaction({id, salary:true});
      break;
    case 'edit':
      if (String(id || '').startsWith('pending_')) {
        toast('Still syncing — available to edit in a moment.');
        break;
      }
      openTransaction({ id });
      break;
    case 'classify':
      openTransaction({ adjustmentId: id, salary: Boolean($('[name=salary]')?.checked) });
      break;
    case 'fund':
      openFunding();
      break;
    case 'ready-transfer': {
      const dest = cat(app.data.settings.overflow.categoryId);
      openTransaction({categoryId:dest.id});
      const f = $('[data-form=tx]');
      f.elements.amount.value = rupees(dest.balancePaise);
      f.elements.description.value = dest.name;
      updateTransactionWarning();
      break;
    }
    case 'ready-move':
      openMove(undefined, app.data.settings.overflow.categoryId);
      break;
    case 'move-excess': {
      const reserve = cat(app.data.settings.surplusCategoryId);
      openMove(app.data.settings.overflow.categoryId,reserve.id,reserve.balancePaise-reserve.capPaise);
      break;
    }
    case 'move':
      if (historical()) throw new Error('Return to the current cycle to move money.');
      openMove(el.dataset.to,el.dataset.from);
      break;
    case 'bucket':
      openBucket(id);
      break;
    case 'worth':
      if (app.period !== currentMonth()) await selectMonth(currentMonth());
      openWorth(id);
      break;
    case 'reconcile':
      if (app.period !== currentMonth()) await selectMonth(currentMonth());
      openReconcile();
      break;
    case 'help':
      help();
      break;
    case 'add-row': {
      const btId = el.dataset.type;
      const bt = findBucketType(btId) || { id: btId, behavior: btId, kind: btId === 'spending' ? 'flex' : 'fixed', defaultRollover: ['saving', 'investment'].includes(btId), defaultCapPaise: null, defaultDueDay: null, icon: '🏷️', color: '#23735f' };
      const container = $(`[data-plan-type="${btId}"]`);
      const isFlex = bt.kind === 'flex' || bt.behavior === 'spending';
      const existingFlexCount = $$('.plan-line[data-kind="flex"]', $('#plan-form')).length;
      const initialPercent = isFlex ? (existingFlexCount === 0 ? 100 : Math.max(5, Math.round(100 / (existingFlexCount + 1)))) : 0;

      container.insertAdjacentHTML(
        'beforeend',
        planRow({
          type: bt.behavior,
          bucketTypeId: bt.id,
          kind: bt.kind,
          rollover: Boolean(bt.defaultRollover),
          balancePaise: 0,
          capPaise: bt.defaultCapPaise ?? null,
          dueDay: bt.defaultDueDay ?? null,
          percent: initialPercent,
          icon: bt.icon,
          color: bt.color
        })
      );
      const newRow = container.lastElementChild;
      if (isFlex) rebalancePercentages(newRow);
      app.dirty = true;
      updatePlanTotal();
      $('[name=name]', newRow)?.focus();
      break;
    }
    case 'choose-icon':
      chooseIcon(el);
      break;
    case 'lock-percent': {
      const row = el.closest('.plan-line');
      const locked = row.dataset.locked === 'true';
      row.dataset.locked = String(!locked);
      el.innerHTML = icon(locked ? 'unlock' : 'lock', 17);
      el.setAttribute('aria-pressed', String(!locked));
      el.classList.toggle('is-locked', !locked);
      break;
    }
    case 'even-percents': {
      rebalancePercentages(null, null, true);
      app.dirty = true;
      updatePlanTotal();
      break;
    }
    case 'row-options': {
      const details = el.closest('.plan-line').querySelector('details');
      details.open = !details.open;
      el.setAttribute('aria-expanded', String(details.open));
      el.textContent = details.open ? 'Rules ▴' : 'Rules ▾';
      break;
    }
    case 'remove-row': {
      const row = el.closest('.plan-line');
      const wasFlex = row.dataset.kind === 'flex';
      const form = row.closest('form');
      if (wasFlex && $$('.plan-line[data-kind="flex"]', form).some(r => r !== row) &&
          !$$('.plan-line[data-kind="flex"]', form).some(r => r !== row && r.dataset.locked !== 'true')) {
        toast('Unlock another spending bucket to redistribute this share.', true);
        break;
      }
      row.remove();
      if (row.dataset.cat) {
        for (const select of [form.elements.surplus, form.elements.overflowTo]) {
          for (const option of [...select.options]) {
            if (option.value !== row.dataset.cat && !(option.value === 'type:' + row.dataset.bucketType &&
              !$$('.plan-line', form).some(r => r.dataset.bucketType === row.dataset.bucketType))) continue;
            if (option.selected) select.value = '';
            option.remove();
          }
        }
      }
      syncOverflow(form);
      if (wasFlex) rebalancePercentages();
      app.dirty = true;
      updatePlanTotal();
      break;
    }
    case 'delete-tx': {
      if (String(id || '').startsWith('pending_')) {
        toast('Still syncing — try again in a moment.');
        break;
      }
      if (!confirm('Delete this entry and reverse its effect?')) break;
      const tx = app.data.transactions.find(t => t.id === id);
      const isSimple = !mobileStore && tx && !tx.startsCycle && !tx.correctionId && !tx.reversalOf &&
        !app.data.transactions.some(t => t.reversalOf === tx.id) &&
        !(mobileStore && (offlineView || (typeof navigator !== 'undefined' && navigator.onLine === false)));
      if (isSimple) {
        close();
        enqueueWebOp({
          label: `Delete: ${tx.description}`,
          detail: money(tx.amountPaise),
          path: `/api/transactions/${id}`,
          method: 'DELETE',
          op: { kind: 'tx_delete', txId: id }
        });
        toast('Entry deleted.');
      } else {
        await change(`/api/transactions/${id}`, undefined, 'DELETE');
        close();
        render();
        toast('Entry deleted.');
      }
      break;
    }
    case 'reverse':
      if (confirm('Record money returned from this failed payment?')) {
        await change(`/api/transactions/${id}/reverse`, {});
        close();
        render();
        toast('Payment reversed.');
      }
      break;
    case 'allocation-detail': {
      const a = app.data.allocations.find(a => a.id === id);
      modal(
        `Funded budget · ${monthName(a.period)}`,
        `<div class="fund-preview">
          <div class="fund-preview-head"><span>Bucket</span><span>Amount funded</span></div>
          ${a.items.filter(i => i.reason === 'target').map(i => `<div><span>${esc(cat(i.categoryId)?.name || 'Bucket')}</span><strong>${money(i.fundedPaise ?? i.deltaPaise)}</strong></div>`).join('')}
        </div>
        ${app.data.derived.allocation?.id === id && app.data.derived.allocation.canUndo
          ? button('Undo this funding', 'undo', `data-id="${id}"`)
          : '<p class="fine">Spending or moves have been recorded since this funding. Adjust buckets with Move money.</p>'}`
      );
      break;
    }
    case 'move-detail': {
      const m = app.data.moves.find(m => m.id === id);
      if (!m) break;
      modal(
        'Bucket move',
        `<p class="eyebrow">${shortDate(m.date || m.createdAt.slice(0, 10))}${m._pending ? ' · Syncing' : ''}</p>
         <p><strong>${esc(cat(m.fromCategoryId)?.name || 'Unassigned')}</strong> → <strong>${esc(cat(m.toCategoryId)?.name || 'Unassigned')}</strong></p>
         <p class="big-money">${money(m.amountPaise)}</p>
         ${m.note ? `<p class="hint">${esc(m.note)}</p>` : ''}
         <p class="fine">Moving money between buckets does not change your bank balance.</p>`
      );
      break;
    }
    case 'undo':
      if (confirm('Undo this cycle’s funding?')) {
        await change(`/api/allocations/${id}/undo`, {});
        close();
        render();
        toast('Funding undone.');
      }
      break;
    case 'demo':
      if (!app.data.derived.setupRequired && !confirm('Replace your data with an example? Download a backup first.')) return;
      await change('/api/setup', { mode: 'demo' });
      app.view = 'dashboard';
      app.period = currentMonth();
      close();
      await refresh();
      break;
    case 'reset':
      if (confirm('Erase all data? Download a backup first.')) {
        await change('/api/reset', {});
        app.period = currentMonth();

        app.dirty = false;
        close();
        render();
      }
      break;
    case 'token':
      if (confirm('Replace the token? Existing automations will need the new one.')) {
        await change('/api/token', {});
        render();
        toast('Token replaced.');
      }
      break;
    case 'open-alerts':
      openAlerts();
      break;
    case 'sync-refresh':
      if (app.modal && $('#modal-root .sync-hero')) close();
      if (mobileStore) mobileStore.retry();
      if (mobileAlerts) mobileAlerts.retry();
      lastActivity = Date.now();
      await drainWebOutbox();
      await refresh();
      toast(syncSummary().unsyncedCount || syncSummary().errorCount ? 'Check sync status for remaining changes.' : 'Up to date.');
      break;
    case 'tx-pick-recent': {
      const f = $('[data-form=tx]');
      if (f) {
        f.elements.description.value = el.dataset.desc || '';
        if (el.dataset.cat && !f.elements.categoryId.value) {
          f.elements.categoryId.value = el.dataset.cat;
          f.elements.categoryId.dataset.selected = el.dataset.cat;
        }
        updateTransactionFields();
      }
      break;
    }
    case 'tx-pick-bucket': {
      const f = $('[data-form=tx]');
      if (f && f.elements.categoryId) {
        f.elements.categoryId.value = el.dataset.cat || '';
        f.elements.categoryId.dataset.selected = el.dataset.cat || '';
        updateTransactionFields();
      }
      break;
    }
    case 'alert-confirm-ready': {
      const alertIds = String(el.dataset.ids || '').split(',').filter(Boolean);
      if (!alertIds.length) break;
      const reviewKey = crypto.randomUUID();
      dispatchAlertAction({
        action: 'confirm-ready', payload:{reviewKey},
        alertIds,
        path: '/api/alerts/confirm-ready',
        body: { alertIds },
        label: `Confirm ${alertIds.length} ready alerts`,
        detail: 'Batch confirm',
        op: { kind: 'alert_confirm_ready', alertIds, createdAt: new Date().toISOString() }
      });
      if (alertsState().pendingCount > 0) openAlerts('pending');
      else close();
      toast(`Confirmed ${alertIds.length} categorized alerts.`, {
        actionLabel: 'Undo all',
        onAction: () => undoAlertBatchAction(alertIds,reviewKey)
      });
      break;
    }
    case 'open-phonepe-import':
      openPhonePeImport();
      break;
    case 'phonepe-select-all':
      for (const box of $$('[data-form="phonepe-commit"] input[type="checkbox"]')) box.checked = true;
      updatePhonePeSelectionCount();
      break;
    case 'phonepe-select-none':
      for (const box of $$('[data-form="phonepe-commit"] input[type="checkbox"]')) box.checked = false;
      updatePhonePeSelectionCount();
      break;
    case 'alert-tab':
      openAlerts(el.dataset.tab || 'pending');
      break;
    case 'alert-type': {
      const form = el.closest('[data-form="alert-confirm"]');
      if (form && form.elements.txType) {
        form.elements.txType.value = el.dataset.type;
        updateAlertCard(form);
      }
      break;
    }
    case 'alert-pick-bucket': {
      const form = el.closest('[data-form="alert-confirm"]');
      if (form && form.elements.categoryId) {
        form.elements.categoryId.value = el.dataset.cat;
        form.elements.categoryId.dataset.selected = el.dataset.cat;
        updateAlertCard(form);
      }
      break;
    }
    case 'alert-dismiss': {
      const reason = el.dataset.reason || '';
      const alert = alertsState().pending.find(a => a.id === id);
      const reviewKey = crypto.randomUUID();
      dispatchAlertAction({
        action: 'dismiss',
        alertId: id,
        payload: { reason, reviewKey },
        path: `/api/alerts/${id}/dismiss`,
        body: { reason },
        label: `Dismiss: ${alert?.description || 'Bank alert'}`,
        detail: alert ? money(alert.amountPaise) : '',
        op: { kind: 'alert_dismiss', alertId: id, reason, createdAt: new Date().toISOString() }
      });
      if (alertsState().pendingCount > 0) openAlerts('pending', true);
      else close();
      toast('Alert dismissed.', {
        actionLabel: 'Undo',
        onAction: () => undoAlertAction(id,reviewKey)
      });
      break;
    }
    case 'alert-undo':
      await undoAlertAction(id);
      break;
    case 'alerts-android-pause': {
      if (!mobileAlerts) break;
      const tail = $('[data-form="alerts-android-config"] [name=accountTail]')?.value || '';
      mobileAlerts.configure(false, tail.replace(/\D/g, '').slice(-4), app.data.settings.ingestToken || '');
      render();
      toast('CBI SMS capture paused.');
      break;
    }
    case 'alerts-android-permission':
      if (mobileAlerts) mobileAlerts.requestPermission();
      break;
    case 'alerts-android-settings':
      if (mobileAlerts) mobileAlerts.openAppSettings();
      break;
    case 'alerts-android-retry':
      if (mobileAlerts) {
        mobileAlerts.retry();
        toast('Retrying queued SMS alerts…');
        setTimeout(() => void checkLedger(), 2000);
      }
      break;
    case 'alerts-fill-sample': {
      const form = $('[data-form="alert-test"]');
      if (form) {
        form.elements.sender.value = 'VM-CENTBK-T';
        form.elements.rawSms.value = `A/c XX1694 debited by Rs. 165.00 via UPI with Ref No. ${String(Date.now()).slice(-12)} Total Bal Rs. 1697.14 Clr Bal Rs. 1697.14. -CBoI`;
      }
      break;
    }
    case 'alerts-preview-sms': {
      const form = $('[data-form="alert-test"]');
      if (!form) break;
      const preview = $('[data-alert-test-preview]', form);
      const rawSms = form.elements.rawSms.value.trim();
      if (!rawSms) throw new Error('Paste a sample CBI SMS first.');
      const res = await api('/api/alerts/test', {
        method: 'POST',
        body: { previewOnly: true, sender: form.elements.sender.value.trim(), rawSms }
      });
      if (preview) {
        preview.hidden = false;
        preview.textContent = res.parsed
          ? `Parsed: ${res.parsed.direction === 'out' ? 'Debit' : 'Credit'} ₹${res.parsed.amount} · ${res.parsed.description}${res.parsed.reference ? ' · Ref ' + res.parsed.reference : ''}${res.parsed.balance != null ? ' · Bal ₹' + res.parsed.balance : ''}`
          : `Ignored (${res.ignoredReason || 'not a CBI transaction SMS'}).`;
      }
      break;
    }
  }
}

document.addEventListener('toggle', event => {
  if (event.target.matches('.all-buckets') && event.target.isConnected) app.showCommitments = event.target.open;
}, true);

document.addEventListener('click', async event => {
  const el = event.target.closest('[data-action]');
  if (!el) {
    if (event.target.classList.contains('modal-backdrop') && !app.busy) close();
    return;
  }
  if (app.busy) return;
  try {
    app.busy = true;
    await handleAction(el);
  } catch (error) {
    toast(error.message, true);
  } finally {
    app.busy = false;
  }
});

document.addEventListener('submit', async event => {
  const f = event.target;
  if (!f.matches('[data-form]')) return;
  event.preventDefault();
  if (app.busy) return;
  const submit = $('button[type=submit]', f) || $('button:not([type])', f);
  if (submit) submit.disabled = true;
  app.busy = true;
  try {
    const missing = $$('input[required], select[required]', f).find(field =>
      !field.disabled && !field.closest('[hidden]') && !field.value.trim());
    if (missing) {
      const details = missing.closest('details');
      if (details) details.open = true;
      missing.focus();
      throw new Error('Fill in the required field. Enter 0 if the amount is zero.');
    }
    const data = new FormData(f);
    const form = f.dataset.form;
    if (form === 'login') {
      await api('/api/login', {method:'POST', body:{key:data.get('key').trim()}});
      if (webOutbox.length) {
        await refresh();
        await drainWebOutbox();
      } else location.reload();
    } else if (form === 'setup') {
      if (paise(data.get('income')) <= 0) throw new Error('Enter your expected monthly salary.');
      await change('/api/setup', {
        mode: 'fresh',
        paydayCycles: true,
        monthlyIncomePaise: paise(data.get('income')),
        openingBalancePaise: paise(data.get('balance')),
        openingDate: data.get('openingDate')
      });
      app.period = currentMonth();
      app.view = 'plan';
      location.hash = 'plan';
      render();
    } else if (form === 'plan') {
      await change('/api/plan', collectPlan(), 'PUT');
      app.dirty = false;
      app.view = 'dashboard';
      location.hash = 'dashboard';
      render();
      toast('Plan saved.');
    } else if (form === 'bucket-type') {
      if (app.view === 'plan' && app.dirty && $('#plan-form')) {
        if (!confirm('Save your pending plan edits before changing the bucket type?')) return;
        await change('/api/plan', collectPlan(), 'PUT');
        app.dirty = false;
        render();
      }
      const behavior = data.get('behavior');
      const initialBucketName = String(data.get('initialBucketName') || '').trim();
      await change('/api/bucket-types', {
        id: f.dataset.id || undefined,
        name: data.get('name'),
        description: data.get('description'),
        icon: data.get('icon'),
        color: data.get('color'),
        behavior,
        defaultRollover: data.get('defaultRollover') === 'on',
        defaultCapPaise: data.get('defaultCap') === '' || data.get('defaultCap') === null ? null : paise(data.get('defaultCap')),
        defaultDueDay: data.get('defaultDueDay') ? Number(data.get('defaultDueDay')) : null,
        priority: Number(data.get('priority') || 2),
        allowSurplus: data.get('allowSurplus') === 'on',
        applyToExisting: data.get('applyToExisting') === 'on',
        initialBucketName: initialBucketName || undefined,
        initialTargetPaise: initialBucketName ? paise(data.get('initialTarget') || 0) : undefined,
        initialPercent: initialBucketName ? Number(data.get('initialPercent') || 10) : undefined
      });
      close();
      render();
      toast(f.dataset.id ? 'Bucket type updated.' : 'Bucket type created.');
    } else if (form === 'quick-bucket') {
      const btId = data.get('bucketTypeId');
      const bt = findBucketType(btId);
      const isFlex = bt?.kind === 'flex' || bt?.behavior === 'spending';
      const name = String(data.get('name') || '').trim();
      if (!name) throw new Error('Enter a bucket name.');
      const currentCats = active().map(c => ({ ...c }));
      const flexCats = currentCats.filter(c => c.kind === 'flex');
      const hasExistingFlex = flexCats.length > 0;
      const newPercent = isFlex ? (hasExistingFlex ? Math.max(0, Math.min(100, Number(data.get('percent') || 10))) : 100) : 0;

      if (isFlex && hasExistingFlex) {
        const shares = splitUnits(Math.round((100 - newPercent) * 100), flexCats.map(c => c.percent));
        flexCats.forEach((c,i) => { c.percent = shares[i] / 100; });
      }

      const targetPaise = isFlex ? 0 : paise(data.get('target') || 0);
      const rollover = data.get('rollover') === 'on';
      let capPaise = data.get('cap') === '' || data.get('cap') === null ? null : paise(data.get('cap'));
      if (!isFlex && bt?.behavior !== 'saving' && rollover && capPaise !== null && capPaise < targetPaise) {
        capPaise = targetPaise;
      }

      currentCats.push({
        kind: isFlex ? 'flex' : 'fixed',
        type: bt?.behavior || 'bill',
        bucketTypeId: bt?.id || btId,
        name,
        targetPaise,
        percent: newPercent,
        rollover,
        capPaise,
        dueDay: data.get('dueDay') ? Number(data.get('dueDay')) : null,
        frequency: data.get('frequency') || 'monthly',
        startPeriod: data.get('startPeriod') || null,
        endPeriod: data.get('endPeriod') || null,
        priority: data.get('priority') ? Number(data.get('priority')) : null,
        includeInDailyGuide: data.get('includeInDailyGuide') === 'on',
        icon: data.get('icon') || bt?.icon || '🏷️',
        color: data.get('color') || bt?.color || '#23735f'
      });

      await change('/api/plan', {
        monthlyIncomePaise: app.data.settings.monthlyIncomePaise,
        paydayDay: app.data.settings.paydayDay,
        surplusCategoryId: app.data.settings.surplusCategoryId,
        period: app.period,
        categories: currentCats
      }, 'PUT');
      close();
      render();
      toast(`Added "${name}" to ${bt?.name || 'your plan'}.`);
    } else if (form === 'tx') {
      const mapping = txMapping[data.get('txType')];
      if (mapping.kind !== 'income' && !data.get('categoryId')) {
        f.elements.categoryId.focus();
        throw new Error('Choose a bucket for this transaction.');
      }
      const c = cat(data.get('categoryId'));
      const body = {
        ...mapping,
        amountPaise: paise(data.get('amount')),
        description: data.get('description'),
        date: data.get('date'),
        budgetPeriod: data.get('budgetPeriod'),
        periodPinned: f.dataset.budgetOverride === 'true',
        salaryPeriod: mapping.kind === 'income' && data.get('salary') ? salaryPeriodFor(data.get('date'), app.data.settings) : undefined,
        categoryId: mapping.kind === 'income' ? null : data.get('categoryId'),
        notes: data.get('notes'),
        adjustmentId: f.dataset.adjustment || undefined
      };
      if (c && ['bill', 'loan'].includes(type(c)) && mapping.direction === 'out') {
        body.settleBill = data.get('settled') === 'on';
      }
      if (body.salaryPeriod && Date.parse(cycleStart(body.salaryPeriod, app.data.settings)) - Date.parse(body.date) > 14 * 86400000 &&
          !confirm('This is more than two weeks early. Start another salary cycle on ' + shortDate(body.date) + '?')) return;
      if (mobileStore && !f.dataset.id && !body.adjustmentId && !(mapping.kind==='income' && data.has('salary'))) {
        saveMobileEntry(body,c);
        if (data.get('txType')==='withdraw' && c && !c.archived && app.period===currentMonth() && cat(c.id)?.balancePaise>0) {
          openMove(undefined,c.id,Math.min(body.amountPaise,cat(c.id).balancePaise));
        }
        return;
      }
      const canOptimisticTx = !f.dataset.id && !body.adjustmentId && !body.salaryPeriod &&
        ['expense', 'refund', 'transfer'].includes(data.get('txType')) &&
        !(mobileStore && (offlineView || (typeof navigator !== 'undefined' && navigator.onLine === false)));
      if (canOptimisticTx) {
        if (!Number.isSafeInteger(body.amountPaise) || body.amountPaise <= 0) throw new Error('Enter a positive amount.');
        if (!body.description?.trim() || body.description.trim().length > 120) throw new Error('Enter a name up to 120 characters.');
        if (!body.date || body.date > today() || body.date < (app.data.settings.openingDate || '') || body.date < (app.data.historyStartsAt || '')) throw new Error('Choose a valid date within your ledger.');
        if (!c || (c.archived && mapping.direction==='out')) throw new Error('Choose an active bucket.');
        if (mapping.kind === 'expense' && !['bill', 'spending'].includes(type(c))) throw new Error('Choose a spending or bill bucket.');
        if (mapping.kind === 'transfer' && !['saving', 'investment', 'loan'].includes(type(c))) throw new Error('Choose a loan, savings or investment bucket.');
        close();
        const opItem = enqueueWebOp({
          label: `${body.description.trim()} · ${money(body.amountPaise)}`,
          detail: `${body.date} · ${c.name}`,
          path: '/api/transactions',
          method: 'POST',
          body,
          op: {
            kind: 'tx_add',
            txKind: mapping.kind,
            direction: mapping.direction,
            amountPaise: body.amountPaise,
            description: body.description.trim(),
            date: body.date,
            budgetPeriod: body.budgetPeriod,
            periodPinned:body.periodPinned,
            categoryId: body.categoryId,
            notes: body.notes || '',
            settleBill: body.settleBill === true,
            createdAt: new Date().toISOString()
          }
        });
        toast('Transaction saved.', {
          actionLabel: 'Undo',
          onAction: async () => {
            if (opItem.status === 'queued') {
              const i = webOutbox.indexOf(opItem);
              if (i !== -1) webOutbox.splice(i, 1);
              reprojectAndRender();
              toast('Entry undone.');
              return;
            }
            if (opItem.status === 'syncing') await drainWebOutbox();
            const createdId = opItem.result?.transaction?.id;
            if (createdId) {
              enqueueWebOp({
                label: `Undo: ${body.description.trim()}`,
                detail: money(body.amountPaise),
                path: `/api/transactions/${createdId}`,
                method: 'DELETE',
                op: { kind: 'tx_delete', txId: createdId }
              });
              toast('Entry undone.');
            } else {
              const i = webOutbox.indexOf(opItem);
              if (i !== -1) webOutbox.splice(i, 1);
              reprojectAndRender();
              toast('Entry undone.');
            }
          }
        });
        return;
      }
      const savedRes = await change(f.dataset.id ? `/api/transactions/${f.dataset.id}` : '/api/transactions', body, f.dataset.id ? 'PUT' : 'POST');
      close();
      render();
      const createdId = !f.dataset.id && !body.adjustmentId ? savedRes.transaction?.id : null;
      toast(
        body.salaryPeriod ? 'Salary saved. Cycle started.' : 'Transaction saved.',
        createdId
          ? {
              actionLabel: 'Undo',
              onAction: async () => {
                await change(`/api/transactions/${createdId}`, undefined, 'DELETE');
                render();
                toast('Entry undone.');
              }
            }
          : false
      );
      if (!f.dataset.id && data.get('txType') === 'withdraw' && c && !c.archived && app.period === currentMonth() && cat(c.id)?.balancePaise > 0) {
        openMove(undefined,c.id,Math.min(body.amountPaise,cat(c.id).balancePaise));
      }
      if (!body.salaryPeriod && !f.dataset.id && !f.dataset.adjustment && mapping.kind === 'income' && body.budgetPeriod >= currentMonth() && app.data.derived.periods.includes(body.budgetPeriod) && body.budgetPeriod !== app.period) {
        await selectMonth(body.budgetPeriod);
      }
      if ((body.salaryPeriod || !f.dataset.id) && mapping.kind === 'income' && (!app.data.derived.allocation || app.data.derived.allocation.remainingPaise > 0)) {
        openFunding();
      }
    } else if (form === 'fund') {
      await change('/api/allocate', {
        period: app.period,
        partial: Boolean(app.data.derived.allocation) || Boolean(app.data.derived.fundingPreview.shortfallPaise)
      });
      close();
      render();
      toast(app.data.derived.allocation?.remainingPaise ? 'Partially funded. Top up when more cash arrives.' : 'Budget funded.');
    } else if (form === 'move') {
      const moveBody = {
        fromCategoryId: data.get('from') || null,
        toCategoryId: data.get('to') || null,
        amountPaise: paise(data.get('amount')),
        note: String(data.get('note') || '').trim(),
        period: app.period
      };
      if (moveBody.fromCategoryId === moveBody.toCategoryId) throw new Error('Choose two different buckets.');
      if (!Number.isSafeInteger(moveBody.amountPaise) || moveBody.amountPaise <= 0) throw new Error('Enter a positive amount.');
      const avail = moveBody.fromCategoryId ? (cat(moveBody.fromCategoryId)?.balancePaise || 0) : app.data.derived.unallocatedPaise;
      if (moveBody.amountPaise > avail) throw new Error('Not enough money in the source bucket.');
      if (mobileStore && app.period === currentMonth()) {
        saveMobileEntry({...moveBody, kind:'move', date:today()});
        return;
      }
      const canOptimisticMove = app.period === currentMonth() &&
        !(mobileStore && (offlineView || (typeof navigator !== 'undefined' && navigator.onLine === false)));
      if (canOptimisticMove) {
        const fromName = cat(moveBody.fromCategoryId)?.name || 'Unassigned';
        const toName = cat(moveBody.toCategoryId)?.name || 'Unassigned';
        close();
        enqueueWebOp({
          label: `Move ${money(moveBody.amountPaise)}`,
          detail: `${fromName} → ${toName}`,
          path: '/api/move',
          method: 'POST',
          body: moveBody,
          op: { kind: 'move', ...moveBody, createdAt: new Date().toISOString() }
        });
        toast('Money moved.');
      } else {
        await change('/api/move', moveBody);
        close();
        render();
        toast('Money moved.');
      }
    } else if (form === 'bill') {
      await change(`/api/bills/${f.dataset.id}`, {
        period: data.get('period'),
        amountPaise: paise(data.get('amount')),
        settled: data.get('settled') === 'on'
      });
      close();
      render();
      toast('Bill updated.');
    } else if (form === 'saving-opening') {
      await change(`/api/savings/${f.dataset.id}/opening`, {
        openingSavedPaise: data.get('openingSaved') === '' ? 0 : paise(data.get('openingSaved'))
      });
      close();
      render();
      toast('Savings balance updated.');
    } else if (form === 'worth') {
      if (data.get('history') === 'existing' && !data.get('cost')) throw new Error('Enter the original cost or choose unknown history.');
      await change(`/api/investments/${f.dataset.id}/value`, {
        worthPaise: paise(data.get('worth')),
        date: data.get('valueDate'),
        openingCostPaise: data.get('history') === 'new' ? 0 : data.get('history') === 'existing' && data.get('cost') !== '' ? paise(data.get('cost')) : null
      });
      close();
      render();
      toast('Value updated.');
    } else if (form === 'reconcile') {
      const response = await change('/api/reconcile', { balancePaise: paise(data.get('balance')) });
      close();
      render();
      if (response.adjustment) openCorrection(response.adjustment);
      else toast('Your balances match.');
    } else if (form === 'alert-confirm') {
      const alertId = f.dataset.id;
      const reverseTransactionId = String(data.get('reverseTransactionId') || '').trim();
      const txTypeKey = data.get('txType');
      const mapping = txMapping[txTypeKey];
      const payload = reverseTransactionId
        ? {
            reverseTransactionId,
            amountPaise: paise(data.get('amount')),
            description: data.get('description'),
            notes: data.get('notes')
          }
        : {
            txType: txTypeKey,
            amountPaise: paise(data.get('amount')),
            description: data.get('description'),
            date: data.get('date'),
            budgetPeriod: data.get('budgetPeriod'),
            periodPinned: f.dataset.budgetOverride === 'true',
            salaryPeriod:
              mapping.kind === 'income' && data.get('salary')
                ? salaryPeriodFor(data.get('date'), app.data.settings)
                : undefined,
            categoryId: mapping.kind === 'income' ? null : data.get('categoryId'),
            notes: data.get('notes')
          };
      if (!reverseTransactionId && mapping.kind !== 'income' && !payload.categoryId) {
        f.elements.categoryId.focus();
        throw new Error('Choose a bucket before confirming.');
      }
      const c = payload.categoryId ? cat(payload.categoryId) : null;
      if (!reverseTransactionId && c && ['bill', 'loan'].includes(type(c)) && mapping.direction === 'out') {
        payload.settleBill = data.get('settled') === 'on';
      }
      if (payload.salaryPeriod && Date.parse(cycleStart(payload.salaryPeriod, app.data.settings)) - Date.parse(payload.date) > 14 * 86400000 &&
          !confirm('This is more than two weeks early. Start another salary cycle on ' + shortDate(payload.date) + '?')) return;
      if (!reverseTransactionId && !payload.salaryPeriod) {
        if (!Number.isSafeInteger(payload.amountPaise) || payload.amountPaise <= 0) throw new Error('Enter a positive amount.');
        if (!payload.description?.trim() || payload.description.trim().length > 120) throw new Error('Enter a description up to 120 characters.');
        if (!payload.date || payload.date > today() || payload.date < (app.data.settings.openingDate || '') || payload.date < (app.data.historyStartsAt || '')) throw new Error('Choose a valid date within your ledger.');
        payload.reviewKey = crypto.randomUUID();
        const desc = payload.description.trim();
        payload.description = desc;
        const labelText = c ? `${money(payload.amountPaise)} → ${c.name}` : `${money(payload.amountPaise)} recorded`;
        dispatchAlertAction({
          action: 'confirm',
          alertId,
          payload,
          path: `/api/alerts/${alertId}/confirm`,
          body: payload,
          label: `Confirm: ${desc}`,
          detail: labelText,
          op: { kind: 'alert_confirm', alertId, payload, createdAt: new Date().toISOString() }
        });
        if (alertsState().pendingCount > 0) openAlerts('pending', true);
        else close();
        const isOff = offlineView || (typeof navigator !== 'undefined' && navigator.onLine === false);
        toast(isOff ? `Confirmed offline · ${labelText}` : `Confirmed ${labelText}`, {
          actionLabel: 'Undo',
          onAction: () => undoAlertAction(alertId,payload.reviewKey)
        });
        return;
      }
      const res = await change(`/api/alerts/${alertId}/confirm`, payload);
      render();
      if (alertsState().pendingCount > 0) openAlerts('pending', true);
      else close();
      const label = res.transaction?.categoryId
        ? `${money(res.transaction.amountPaise)} → ${cat(res.transaction.categoryId)?.name || 'Recorded'}`
        : `${money(res.transaction?.amountPaise || 0)} recorded`;
      toast(`Confirmed ${label}`, {
        actionLabel: 'Undo',
        onAction: () => undoAlertAction(alertId)
      });
    } else if (form === 'alerts-android-config') {
      if (!mobileAlerts) throw new Error('Android SMS capture is only available in the Khaata Android app.');
      const tail = String(data.get('accountTail') || '').replace(/\D/g, '');
      if (tail && tail.length !== 4) throw new Error('Enter the last 4 digits of your CBI account (or leave blank).');
      mobileAlerts.configure(true, tail, app.data.settings.ingestToken || '');
      render();
      const ms = mobileAlertStatus();
      toast(ms?.permissionGranted ? 'CBI SMS capture enabled.' : 'Saved — grant SMS permission to start capturing.');
    } else if (form === 'phonepe-commit') {
      if (!phonePePreview) throw new Error('Upload the PhonePe PDF again to preview it.');
      const items = [];
      for (const box of $$('input[name="enrich"]:checked', f)) {
        const row = phonePePreview.enrichments?.[Number(box.value)];
        if (row) items.push(row);
      }
      for (const box of $$('input[name="candidate"]:checked', f)) {
        const row = phonePePreview.candidates?.[Number(box.value)];
        if (row) items.push(row);
      }
      if (!items.length) throw new Error('Select at least one transaction to add to Pending.');
      const res = await change('/api/alerts/import/phonepe/commit', { items });
      phonePePreview = null;
      render();
      openAlerts('pending');
      const imp = res.imported || {};
      const parts = [];
      if (imp.added) parts.push(`Added ${imp.added} to Pending`);
      if (imp.enriched) parts.push(`Enriched ${imp.enriched} waiting alert${imp.enriched === 1 ? '' : 's'}`);
      if (!parts.length) parts.push('No new alerts added (already recorded)');
      toast(parts.join(' · ') + '.');
    } else if (form === 'alert-test') {
      const rawSms = String(data.get('rawSms') || '').trim();
      if (!rawSms) throw new Error('Paste a sample CBI SMS first.');
      const res = await change('/api/alerts/test', {
        sender: String(data.get('sender') || '').trim(),
        rawSms
      });
      render();
      if (res.result?.ignored) {
        toast(`Ignored (${res.result.reason}) — not added to Pending.`);
      } else if (res.result?.duplicate) {
        toast('Duplicate alert — already seen, not added again.');
      } else {
        openAlerts('pending');
        toast('Test alert added to Pending.');
      }
    }
  } catch (error) {
    toast(error.message, true);
  } finally {
    app.busy = false;
    if (submit?.isConnected) submit.disabled = false;
    if (f.id === 'plan-form' && f.isConnected) updatePlanTotal();
  }
});

document.addEventListener('input', event => {
  if (event.target.matches('.icon-field input')) {
    $('button span', event.target.parentElement).innerHTML = bucketSymbol(event.target.value);
  }
  if (event.target.closest('#plan-form')) {
    syncOverflow(event.target.closest('#plan-form'),event.target);
    const row = event.target.closest('.plan-line');
    if (row && (event.target.classList.contains('percent-slider') || event.target.name === 'percent')) {
      rebalancePercentages(row, event.target);
    }
    if (row && event.target.name === 'rowIcon') {
      row.dataset.icon = event.target.value.trim() || '🏷️';
      const iconEl = $('.plan-icon', row);
      if (iconEl) iconEl.innerHTML = bucketSymbol(row.dataset.icon);
    }
    if (row && event.target.name === 'rowColor') {
      row.dataset.color = event.target.value;
      const iconEl = $('.plan-icon', row);
      if (iconEl) iconEl.style.background = `${row.dataset.color}18`;
    }
    app.dirty = true;
    updatePlanTotal();
  }
  if (event.target.closest('[data-form=tx]')) {
    syncTransactionPeriod(event.target.closest('[data-form=tx]'), event.target.name);
    updateTransactionWarning();
  }
  if (event.target.closest('[data-form=alert-confirm]')) {
    const f = event.target.closest('[data-form=alert-confirm]');
    if (event.target.name === 'budgetPeriod') f.dataset.budgetOverride = 'true';
    updateAlertCard(f);
  }
  if (event.target.closest('[data-form=move]')) updateMoveWarning();
  if (event.target.dataset.control === 'search') {
    app.search = event.target.value;
    filterActivity();
  }
});

document.addEventListener('change', async event => {
  try {
    if (['month','fund-month'].includes(event.target.dataset.control)) {
      const picker = event.target;
      if (app.busy) { picker.value = app.period; return; }
      app.busy = true;
      picker.disabled = true;
      try {
        await selectMonth(picker.value);
        if (picker.dataset.control === 'fund-month' && picker.isConnected) openFunding();
      } finally {
        app.busy = false;
        picker.value = app.period;
        picker.disabled = false;
      }
    }
    if (event.target.dataset.control === 'filter') {
      app.filter = event.target.value;
      filterActivity();
    }
    if (event.target.dataset.control === 'bucket-filter') {
      app.bucketFilter = event.target.value;
      filterActivity();
    }
    if (event.target.dataset.control === 'quick-bt') {
      const f = event.target.closest('[data-form=quick-bucket]');
      const bt = findBucketType(event.target.value);
      if (f && bt) {
        const isFlex = bt.kind === 'flex' || bt.behavior === 'spending';
        $('[data-quick-target]', f).hidden = isFlex;
        $('[data-quick-percent]', f).hidden = !isFlex;
        $('[data-quick-dueday]', f).hidden = !['bill', 'loan'].includes(bt.behavior);
        $('[data-quick-schedule]', f).hidden = !['bill', 'loan'].includes(bt.behavior);
        $('[data-quick-daily]', f).hidden = !isFlex;
        f.elements.includeInDailyGuide.checked = !bt.defaultRollover;
        f.elements.icon.value = bt.icon || '🏷️';
        f.elements.icon.dispatchEvent(new Event('input', {bubbles: true}));
        f.elements.color.value = bt.color || '#23735f';
        f.elements.rollover.checked = Boolean(bt.defaultRollover);
        for(const field of $$('[data-quick-roll],[data-quick-cap]',f)) field.hidden=['bill','loan'].includes(bt.behavior);
        f.elements.dueDay.value = bt.defaultDueDay || '';
        f.elements.cap.value = bt.defaultCapPaise != null ? rupees(bt.defaultCapPaise) : '';
      }
    }
    if (event.target.closest('[data-form=bucket-type]') && event.target.name === 'behavior') {
      const f = event.target.closest('[data-form=bucket-type]');
      const b = event.target.value;
      const isFlex = b === 'spending';
      $('[data-behavior-hint]', f).textContent = behaviorHints[b];
      if ($('[data-bt-dueday]', f)) $('[data-bt-dueday]', f).hidden = !['bill', 'loan'].includes(b);
      if ($('[data-bt-surplus]', f)) $('[data-bt-surplus]', f).hidden = ['bill', 'spending'].includes(b);
      if ($('[data-bt-init-target]', f)) $('[data-bt-init-target]', f).hidden = isFlex;
      if ($('[data-bt-init-percent]', f)) $('[data-bt-init-percent]', f).hidden = !isFlex;
      for(const field of $$('[data-bt-roll],[data-bt-cap]',f)) field.hidden=['bill','loan'].includes(b);
      f.elements.priority.value = ['bill','loan'].includes(b) ? 1 : isFlex ? 2 : b==='saving' ? 3 : 4;
      f.elements.defaultRollover.checked = ['saving', 'investment'].includes(b);
    }
    if (event.target.name === 'rowBucketType') {
      const row = event.target.closest('.plan-line');
      const newBtId = event.target.value;
      const bt = findBucketType(newBtId);
      const targetList = $(`[data-plan-type="${newBtId}"]`);
      if (row && bt && targetList) {
        row.dataset.bucketType = bt.id;
        row.dataset.type = bt.behavior;
        targetList.appendChild(row);
        app.dirty = true;
        updatePlanTotal();
      }
    }
    if (event.target.closest('[data-form=tx]') && ['date', 'budgetPeriod'].includes(event.target.name)) {
      syncTransactionPeriod(event.target.closest('[data-form=tx]'), event.target.name);
      updateTransactionWarning();
    }
    if (event.target.closest('[data-form=alert-confirm]')) {
      const f = event.target.closest('[data-form=alert-confirm]');
      if (event.target.name === 'budgetPeriod') f.dataset.budgetOverride = 'true';
      if (event.target.name === 'categoryId') event.target.dataset.selected = event.target.value;
      updateAlertCard(f);
    }
    if (event.target.name === 'txType' || event.target.name === 'categoryId') updateTransactionFields();
    if (event.target.name === 'from' || event.target.name === 'to') {updateMoveBalances();updateMoveWarning();}
    if (event.target.name === 'from') updateMoveWarning();
    if (event.target.name === 'history') {
      const field = $('[data-opening-cost]');
      if (field) field.hidden = event.target.value !== 'existing';
    }
    if (event.target.closest('[data-form="phonepe-commit"]') && event.target.type === 'checkbox') {
      updatePhonePeSelectionCount();
    }
    if (event.target.id === 'phonepe-pdf-file') {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      if (app.busy) return;
      app.busy = true;
      try {
        toast('Reading PhonePe statement…');
        await uploadPhonePePdf(file);
      } finally {
        app.busy = false;
      }
    }
    if (event.target.id === 'restore-file') {
      const file = event.target.files[0];
      if (!file) return;
      const data = JSON.parse(await file.text());
      if (confirm('Replace all current data with this backup?')) {
        await change('/api/restore', data);
        app.dirty = false;
        await refresh();
        toast('Backup restored.');
      }
    }
  } catch (error) {
    toast(error.message, true);
  }
});

document.addEventListener('keydown', event => {
  if (event.target.closest('.icon-picker')) return;
  if (event.key === 'Escape' && app.modal && !app.busy) close();
  if (event.key === 'Tab' && app.modal) {
    const nodes = $$('#modal-root button:not([disabled]), #modal-root input:not([disabled]), #modal-root select:not([disabled]), #modal-root summary').filter(el => el.getClientRects().length);
    const first = nodes[0];
    const last = nodes.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      last?.focus();
      event.preventDefault();
    } else if (!event.shiftKey && document.activeElement === last) {
      first?.focus();
      event.preventDefault();
    }
  }
});

window.addEventListener('beforeunload', event => {
  if (app.dirty || webOutbox.some(x => x.status !== 'error')) {
    event.preventDefault();
    event.returnValue = '';
  }
});

window.addEventListener('hashchange', async () => {
  if (!app.data) return;
  const next = location.hash.slice(1);
  if (next === app.view) return;
  if (app.dirty && !confirm('Discard unsaved plan changes?')) {
    location.hash = app.view;
    return;
  }
  app.dirty = false;
  close();
  if (['plan','settings'].includes(next) && app.period !== currentMonth()) {
    try { await selectMonth(currentMonth()); }
    catch (error) { location.hash = app.view; toast(error.message, true); return; }
  }
  app.view = Object.hasOwn(views, next) ? next : 'dashboard';
  render();
});

// A forgotten visible tab should let the app host and Neon go idle.
const idleAfter = 120000;
let lastActivity = Date.now();
let checkingLedger = false;
function resumeLedger() {
  const idle = Date.now() - lastActivity >= idleAfter;
  lastActivity = Date.now();
  if (idle && app.data?.ledgerRevision) void checkLedger();
}
for (const event of ['pointerdown', 'keydown', 'wheel']) {
  document.addEventListener(event, resumeLedger, { passive: true });
}
window.addEventListener('focus', resumeLedger);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') resumeLedger();
});
async function checkLedger({ allowModal = false } = {}) {
  const previousServer = serverState;
  if (checkingLedger || webOutboxDrainPromise) return;
  if (mobileStore && app.data?.settings.asOf < today() && !app.dirty && !app.busy) reprojectAndRender();
  if (app.data && webOutbox.some(x=>x.status==='queued')) {
    if (navigator.onLine && document.visibilityState==='visible') await drainWebOutbox();
    return;
  }
  if (previousServer?.ledgerRevision && Date.now() - lastActivity >= idleAfter) return;
  if (!app.data || app.dirty || app.busy || document.visibilityState !== 'visible') return;
  if (!allowModal && (app.modal || ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName))) return;
  const period = app.period;
  const recentCountAtStart = recentlySyncedMobileOps.length;
  checkingLedger = true;
  try {
    const response = await api('/api/state');
    if (!app.data || app.busy || app.dirty || app.period !== period || serverState !== previousServer) {
      if (mobileStore && app.data && response.state.ledgerRevision !== app.data.ledgerRevision) refreshNeeded = true;
      return;
    }
    if (!app.modal && app.data.derived.currentPeriod === period && response.state.derived.currentPeriod !== period) {
      await selectMonth(response.state.derived.currentPeriod);
      return;
    }
    const serverChanged = JSON.stringify(response.state) !== JSON.stringify(previousServer);
    if (serverChanged || (!refreshNeeded && recentCountAtStart > 0)) {
      setServerState(response.state, { clearRecentMobile: !refreshNeeded, clearRecentCount: recentCountAtStart });
      if (!app.dirty) render();
      else showSync();
      if (app.modal && $('#modal-root .sync-hero')) openSyncStatus();
    } else {
      showSync();
    }
  } catch {
    if (app.data) { offlineView = true; showSync(); }
  } finally {
    checkingLedger = false;
  }
}
setInterval(() => void checkLedger(), 30000);
window.addEventListener('offline', () => {
  offlineView = true;
  showSync();
  if (app.modal && $('#modal-root .sync-hero')) openSyncStatus();
});
window.addEventListener('online', () => {
  offlineView = false;
  if (mobileStore) mobileStore.retry();
  if (mobileAlerts) mobileAlerts.retry();
  lastActivity = Date.now();
  showSync();
  void drainWebOutbox().then(() => checkLedger({ allowModal: true }));
});
if (mobileStore) {
  setInterval(watchExpenses, 2000);
}

async function init() {
  // Let the server choose the current salary cycle on first load.
  try {
    await refresh();
    if (mobileStore) {
      mobilePrevRows = safeWaitingExpenses();
      queueVersion = mobileStore.pending();
      mobileStore.retry();
      if (mobilePrevRows.length) reprojectAndRender();
    }
    if (mobileAlerts) { mobileAlerts.retry(); void checkSharedPdf(); }
  } catch (error) {
    if (mobileStore && error.message!=='Unlock Khaata to continue.') {
      const cached=mobileStore.snapshot();
      if (cached) {
        offlineView=true;
        mobilePrevRows = safeWaitingExpenses();
        queueVersion = mobileStore.pending();
        setServerState(JSON.parse(cached));
        render();
        return;
      }
    }
    if ($('[data-form="login"]')) return;
    $('#app').innerHTML = `<div class="setup"><div class="setup-card"><h1>Couldn’t load Khaata</h1><p>${esc(error.message)}</p><a class="btn primary" href="/">Try again</a></div></div>`;
  }
}
init();
