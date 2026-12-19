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

// A bill paid on its due date can fall on the other side of a shifted
// payday. Keep that instalment tied to the plan that reserved it.
export function paymentPeriodFor(date, category, settings) {
  const period = cycleOf(date, settings);
  if (!period || !settings?.paydayCycles || !['bill', 'loan'].includes(category?.type)) return period;
  for (const offset of [0, -1, 1]) {
    const candidate = shiftPeriod(period, offset);
    if (billDate(candidate, category.dueDay, settings) === date) return candidate;
  }
  return period;
}

// Shared by the monthly plan preview and ledger. Amounts remain integer paise.
export function scheduledAmount(category, period, settings) {
  if (settings?.paydayCycles) period = billDate(period, category.dueDay, settings).slice(0, 7);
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
