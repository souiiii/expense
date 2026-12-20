// A period key is the month of the expected payday. Calendar ledgers use day 1.
export function shiftPeriod(period, offset = 1) {
  const [year, month] = period.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1 + offset, 1));
  return d.toISOString().slice(0, 7);
}

function onDay(period, day) {
  const [year, month] = period.split('-').map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return period + '-' + String(Math.min(last, day)).padStart(2, '0');
}

function expectedStart(period, settings) {
  if (!settings?.paydayCycles) return period + '-01';
  const change = settings.paydayHistory?.findLast(item => item.from <= period);
  return onDay(period, change?.day ?? settings.paydayHistory?.[0]?.day ?? settings.paydayDay);
}

export function cycleStart(period, settings) {
  return settings?.salaryStarts?.[period] ?? expectedStart(period, settings);
}

export function cycleEnd(period, settings) {
  const end = new Date(cycleStart(shiftPeriod(period), settings));
  end.setUTCDate(end.getUTCDate() - 1);
  const date = end.toISOString().slice(0, 10);
  return settings?.openCycle === period && settings.asOf > date ? settings.asOf : date;
}

export function cycleOf(date, settings) {
  let period = date.slice(0, 7);
  if (!period || !settings?.paydayCycles) return period;
  date = date.slice(0, 10);
  // A 31st payday can land in the following month, or a 1st in the previous.
  if (date >= cycleStart(shiftPeriod(period), settings)) period = shiftPeriod(period);
  else for (let i = 0; i < 2 && date < cycleStart(period, settings); i++) period = shiftPeriod(period, -1);
  if (settings.openCycle && period > settings.openCycle && date <= settings.asOf) return settings.openCycle;
  return period;
}

// Use the next salary slot. After a missed month, retain the unpaid
// obligations for the gap instead of pushing all later deposits out of phase.
export function salaryPeriodFor(date, settings) {
  if (!date || !settings?.paydayCycles) return null;
  const scheduled = cycleOf(date, {...settings, openCycle:''});
  if (settings.openCycle) {
    const next = shiftPeriod(settings.openCycle);
    return scheduled > next ? scheduled : next;
  }
  const next = shiftPeriod(scheduled);
  return Date.parse(cycleStart(next, settings)) - Date.parse(date) <= 7 * 86400000 ? next : scheduled;
}

// A payment due before payday belongs to the preceding salary. With no due
// day, use the first of the month for scheduling, without inventing a due date.
export function billDate(period, dueDay, settings) {
  const day = dueDay || 1;
  const date = onDay(period, day);
  // Keep each bill in its usual salary plan, even if the deposit crosses
  // its due date. Compare nominal days before clamping short months.
  const usual = settings?.paydayCycles ? settings.paydayHistory?.findLast(h => h.from <= period)?.day
    ?? settings.paydayHistory?.[0]?.day ?? settings.paydayDay : 1;
  return day < usual ? onDay(shiftPeriod(period), day) : date;
}

// When the usual payday changes, the previous plan still owns its last
// instalment. Include each due month after that through the new plan's end.
function billingDates(period, dueDay, settings) {
  const last = billDate(period, dueDay, settings);
  if (!dueDay || !settings?.paydayCycles || !settings.paydayHistory?.some(h => h.from === period)) return [last];
  const previous = billDate(shiftPeriod(period, -1), dueDay, settings);
  if (last === previous) return [];
  if (previous.slice(0,7) < period && last.slice(0,7) > period) return [onDay(period, dueDay), last];
  return [last];
}

export function firstBillDate(category, period, settings, paidPaise = 0) {
  const dates = billingDates(period, category.dueDay, settings)
    .filter(date => amountInMonth(category, date.slice(0,7)) > 0);
  if (dates.length === 2 && paidPaise >= amountInMonth(category, dates[0].slice(0,7))) return dates[1];
  return dates[0] ?? billDate(period, category.dueDay, settings);
}

// A bill paid on its due date can fall on the other side of a shifted
// payday. Keep that instalment tied to the plan that reserved it.
export function paymentPeriodFor(date, category, settings) {
  const period = cycleOf(date, settings);
  if (!period || !settings?.paydayCycles || !['bill', 'loan'].includes(category?.type)) return period;
  for (const offset of [0, -1, 1]) {
    const candidate = shiftPeriod(period, offset);
    if (billingDates(candidate, category.dueDay, settings).includes(date)) return candidate;
  }
  return period;
}

// Shared by the monthly plan preview and ledger. Amounts remain integer paise.
export function scheduledAmount(category, period, settings) {
  if (!settings?.paydayCycles) return amountInMonth(category, period);
  return billingDates(period, category.dueDay, settings)
    .reduce((sum,date) => sum + amountInMonth(category, date.slice(0,7)), 0);
}

function amountInMonth(category, period) {
  if (category.startPeriod && period < category.startPeriod) return 0;
  if (category.endPeriod && period > category.endPeriod) return 0;
  const frequency = category.frequency || 'monthly';
  if (frequency !== 'monthly') {
    if (!category.startPeriod) return 0;
    const monthNumber = p => Number(p.slice(0, 4)) * 12 + Number(p.slice(5, 7));
    const elapsed = monthNumber(period) - monthNumber(category.startPeriod);
    if (frequency === 'once' ? elapsed !== 0 : elapsed % (frequency === 'yearly' ? 12 : 3) !== 0) return 0;
  }
  return category.recurringAmountPaise ?? category.targetPaise;
}

export function peakFixedPlan(categories, fromPeriod, settings) {
  const monthNumber = p => Number(p.slice(0, 4)) * 12 + Number(p.slice(5, 7)) - 1;
  const periodFor = n => `${Math.floor(n / 12)}-${String(n % 12 + 1).padStart(2, '0')}`;
  const first = monthNumber(fromPeriod);
  const boundaries = new Set([first]);
  for (const change of settings?.paydayHistory ?? []) {
    if (monthNumber(change.from) >= first) boundaries.add(monthNumber(change.from));
  }
  const fixed = categories.filter(c => c.kind === 'fixed');
  for (const c of fixed) {
    if (c.startPeriod) boundaries.add(Math.max(first, monthNumber(c.startPeriod) - (settings?.paydayCycles ? 1 : 0)));
    if (c.endPeriod) boundaries.add(Math.max(first, monthNumber(c.endPeriod)));
  }
  // All supported schedules repeat within 12 months. Check each phase after
  // every start/end boundary, including one-off payments, without scanning years.
  let peak = {amountPaise: 0, period: fromPeriod};
  for (const start of boundaries) for (let offset = 0; offset < 12; offset++) {
    const period = periodFor(start + offset);
    const amountPaise = fixed.reduce((n,c) => n + (['bill', 'loan'].includes(c.type) ? scheduledAmount(c, period, settings) : c.targetPaise), 0);
    if (amountPaise > peak.amountPaise) peak = {amountPaise, period};
  }
  return peak;
}

// Apportion whole paise or hundredths of a percent. Ties follow plan order.
export function splitUnits(total, weights) {
  if (!weights.length) return [];
  const units = weights.map(w => BigInt(Math.max(0, Math.round(w * 100))));
  if (!units.some(Boolean)) units.fill(1n);
  const sum = units.reduce((a,b) => a + b, 0n);
  const products = units.map(w => w * BigInt(total));
  const shares = products.map(n => Number(n / sum));
  const left = total - shares.reduce((a,b) => a + b, 0);
  const order = products.map((n,i) => ({i, fraction: Number(n % sum)}))
    .sort((a,b) => b.fraction - a.fraction);
  for (let i = 0; i < left; i++) shares[order[i].i]++;
  return shares;
}
