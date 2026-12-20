import {shiftPeriod, cycleOf, cycleStart, cycleEnd, scheduledAmount} from '../public/schedule.js';
export {scheduledAmount} from '../public/schedule.js';
// Budget decisions are replayed in date order. Balances are a cache, never a
// second ledger. A monthly snapshot keeps later plan edits out of old budgets.
export const signed = (t) => (t.direction === 'in' ? t.amountPaise : -t.amountPaise);
export const transactionPeriod = (t) => t.budgetPeriod || t.date.slice(0, 7);
export const cashCategoryId = (t) => t.unassignedReturn ? null : t.categoryId;
const sumBalances = (state) => state.categories.reduce((n, c) => n + c.balancePaise, 0);
function localDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
// Derive boundaries from receipts so exports, undo and sync have one source
// of truth. Advance funding stays reserved until the salary is confirmed.
export function ledgerSchedule(state) {
  if (!state.settings.paydayCycles || state.settings.salaryStarts) return state.settings;
  const salaryStarts = {};
  let openCycle = '';
  let firstAdvance;
  for (const t of state.transactions) if (t.startsCycle) {
    salaryStarts[t.budgetPeriod] = t.date;
    if (t.budgetPeriod > openCycle) openCycle = t.budgetPeriod;
  }
  for (const a of state.allocations) {
    if (!a) continue;
    const first = a.fundings?.[0];
    const advance = a.advance ?? (first && first.date > localDate(new Date(first.createdAt)));
    if (advance && (!firstAdvance || a.period < firstAdvance)) firstAdvance = a.period;
    if (!advance && a.period > openCycle) openCycle = a.period;
  }
  if (!openCycle && firstAdvance) openCycle = shiftPeriod(firstAdvance, -1);
  return {...state.settings, salaryStarts, openCycle, asOf: localDate(new Date())};
}

function stamp(date, createdAt, decision = false) {
  const created = new Date(createdAt);
  const clock = decision && date > localDate(created) ? '00:00:00.000' :
    `${String(created.getHours()).padStart(2, '0')}:${String(created.getMinutes()).padStart(2, '0')}:${String(created.getSeconds()).padStart(2, '0')}.${String(created.getMilliseconds()).padStart(3, '0')}`;
  return `${date}T${clock}/${createdAt}`;
}

export function allocationDate(period, date, settings) {
  if (settings?.paydayCycles) {
    const start = cycleStart(period, settings);
    const end = cycleEnd(period, settings);
    return date < start ? start : date > end ? end : date;
  }
  const last = new Date(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0).getDate();
  return date < `${period}-01` ? `${period}-01` : date > `${period}-${last}` ? `${period}-${last}` : date;
}

export function prepareLedger(state) {
  if (state.budgetBase) return;
  const base = Object.fromEntries(state.categories.map(c => [c.id, c.balancePaise]));
  for (const t of state.transactions) if (cashCategoryId(t)) base[t.categoryId] -= signed(t);
  for (const m of state.moves || []) {
    if (m.fromCategoryId) base[m.fromCategoryId] += m.amountPaise;
    if (m.toCategoryId) base[m.toCategoryId] -= m.amountPaise;
  }
  for (const a of state.allocations) for (const item of a.items) base[item.categoryId] -= item.deltaPaise;
  state.budgetBase = base;
  state.billOverrides ||= [];
  // Old divisions have no rule snapshots. Keep their exact effects; never guess
  // historical settings or silently redistribute an existing user's money.
  state.historyStartsAt = state.allocations.filter(a => !a.snapshot)
    .map(a => allocationDate(a.period, localDate(new Date(a.createdAt)))).sort().at(-1) || null;
}

export function paymentTotal(state, categoryId, period, transactions = state.transactions) {
  return transactions.filter(t => t.categoryId === categoryId && transactionPeriod(t) === period)
    .reduce((sum, t) => sum - signed(t), (state.billOverrides || []).find(b => b.categoryId === categoryId && b.period === period)?.openingPaidPaise || 0);
}

export function billTarget(state, categoryId, period, fallback) {
  const override = (state.billOverrides || []).find(b => b.categoryId === categoryId && b.period === period);
  return override?.amountPaise ?? fallback;
}

export function fundingTarget(state, categoryId, period, planned) {
  if (state.categories.find(c=>c.id === categoryId)?.archived) return 0;
  const override = (state.billOverrides || []).find(b => b.categoryId === categoryId && b.period === period);
  const schedule = state.moves?.length && ledgerSchedule(state);
  const moved = (state.moves || []).filter(m => (m.budgetPeriod || cycleOf(m.date || m.createdAt, schedule)) === period)
    .reduce((n,m) => n + (m.toCategoryId === categoryId ? m.amountPaise : 0) - (m.fromCategoryId === categoryId ? m.amountPaise : 0), 0);
  return Math.max(0, (override?.amountPaise ?? planned) - (override?.openingPaidPaise || 0) - Math.max(0, moved));
}

export function billSettled(state, categoryId, period, asOf = '9999-12-31') {
  return (state.billOverrides || []).some(b => b.categoryId === categoryId && b.period === period && b.settled && (!b.date || b.date <= asOf)
    && paymentTotal(state, categoryId, period) >= (b.paidAtSettlement || 0));
}

export function plannedBillSpec(state, categoryId, period) {
  const exact = state.allocations.find(a => a.period === period)?.snapshot?.categories.find(c => c.id === categoryId);
  if (exact) return exact;
  const plans = [
    ...(state.planVersions || []).filter(p => p.effectivePeriod <= period).map(p => ({period: p.effectivePeriod, createdAt: p.createdAt, categories: p.categories})),
    ...state.allocations.filter(a => a.period <= period && a.snapshot).map(a => ({period: a.period, createdAt: a.createdAt, categories: a.snapshot.categories})),
  ].sort((a,b) => a.period.localeCompare(b.period) || a.createdAt.localeCompare(b.createdAt));
  const category = state.categories.find(c => c.id === categoryId);
  if (!plans.length) return category;
  const spec = plans.at(-1).categories.find(c => c.id === categoryId);
  // A new bucket can be introduced before this month's first funding, including
  // through the type editor. Older plans cannot describe that new obligation.
  return spec || (category && !category.archived && category.createdAt && cycleOf(localDate(new Date(category.createdAt)), ledgerSchedule(state)) <= period ? category : undefined);
}

export function plannedBillTarget(state, categoryId, period) {
  const exact = state.allocations.find(a => a.period === period)?.items.find(i => i.categoryId === categoryId && i.reason === 'target');
  if (exact) return exact.targetPaise;
  const spec = plannedBillSpec(state, categoryId, period);
  return spec ? scheduledAmount(spec, period, state.settings) : 0;
}

export function priorBills(state, categoryId, period, transactions = state.transactions, asOf = '9999-12-31') {
  let due = 0;
  const starts = [...state.allocations.map(a => a.period), ...(state.planVersions || []).map(p => p.effectivePeriod)].sort();
  let p = starts[0];
  while (p && p < period) {
    if (!billSettled(state, categoryId, p, asOf)) due += Math.max(0, billTarget(state, categoryId, p, plannedBillTarget(state, categoryId, p)) - paymentTotal(state, categoryId, p, transactions));
    const [year, month] = p.split('-').map(Number);
    p = `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, '0')}`;
  }
  return due;
}

export function replayBudgets(state, throughPeriod = cycleOf(localDate(new Date()), ledgerSchedule(state))) {
  prepareLedger(state);
  state.futureReservedPaise = 0;
  for (const c of state.categories) c.balancePaise = state.budgetBase[c.id] || 0;
  const categories = new Map(state.categories.map(c => [c.id, c]));
  const events = [];
  for (const t of state.transactions) events.push({key: stamp(t.date, t.createdAt), type: 'tx', value: t});
  for (const m of state.moves || []) {
    const createdDate = localDate(new Date(m.createdAt));
    const date = m.date || createdDate;
    if (date > createdDate || m.budgetPeriod > throughPeriod) events.push({key: stamp(createdDate, m.createdAt), type: 'reserve', value: (!m.fromCategoryId ? m.amountPaise : 0) - (!m.toCategoryId ? m.amountPaise : 0)});
    events.push({key: stamp(date, m.createdAt, true), type: 'move', value: m});
  }
  for (const a of state.allocations) {
    if (!a.snapshot) {
      events.push({key: stamp(allocationDate(a.period, localDate(new Date(a.createdAt))), a.createdAt), type: 'legacy', value: a});
      continue;
    }
    a.items = a.snapshot.categories.map(c => ({categoryId: c.id, targetPaise: c.targetPaise, deltaPaise: 0, fundedPaise: 0, carryPaise: 0, reason: 'target'}));
    a.surplusPaise = 0;
    for (const [index, funding] of a.fundings.entries()) {
      const createdDate = localDate(new Date(funding.createdAt));
      if (funding.date > createdDate || a.period > throughPeriod) events.push({key: stamp(createdDate, funding.createdAt), type: 'reserve', value: Object.values(funding.amounts).reduce((n, amount) => n + amount, 0)});
      events.push({key: stamp(funding.date, funding.createdAt, true), type: 'fund', value: {a, funding, first: index === 0}});
    }
  }
  events.sort((a, b) => a.key.localeCompare(b.key));
  let bank = state.settings.openingBalancePaise;
  const processed = [];
  const periodEffects = new Map();
  const effect = (period, id, amount) => {
    const key = `${period}/${id}`;
    periodEffects.set(key, (periodEffects.get(key) || 0) + amount);
  };
  for (const event of events) {
    if (event.type === 'reserve') {
      state.futureReservedPaise += event.value;
    } else if (event.type === 'tx') {
      const t = event.value;
      bank += signed(t);
      if (cashCategoryId(t) && transactionPeriod(t) > throughPeriod) {
        state.futureReservedPaise += signed(t);
        processed.push(t);
        continue;
      }
      if (cashCategoryId(t) && categories.has(t.categoryId)) {
        categories.get(t.categoryId).balancePaise += signed(t);
        effect(transactionPeriod(t), t.categoryId, signed(t));
      }
      processed.push(t);
    } else if (event.type === 'move') {
      const m = event.value;
      const period = m.budgetPeriod || cycleOf(m.date || m.createdAt, ledgerSchedule(state));
      if (period > throughPeriod) continue;
      if (m.date > localDate(new Date(m.createdAt))) state.futureReservedPaise -= (!m.fromCategoryId ? m.amountPaise : 0) - (!m.toCategoryId ? m.amountPaise : 0);
      if (m.fromCategoryId) { categories.get(m.fromCategoryId).balancePaise -= m.amountPaise; effect(period, m.fromCategoryId, -m.amountPaise); }
      if (m.toCategoryId) { categories.get(m.toCategoryId).balancePaise += m.amountPaise; effect(period, m.toCategoryId, m.amountPaise); }
    } else if (event.type === 'legacy') {
      for (const item of event.value.items) if (categories.has(item.categoryId)) categories.get(item.categoryId).balancePaise += item.deltaPaise;
    } else {
      const {a, funding, first} = event.value;
      if (a.period > throughPeriod) {
        for (const spec of a.snapshot.categories) {
          const amount = funding.amounts[spec.id] || 0;
          const row = a.items.find(i => i.categoryId === spec.id && i.reason === 'target');
          row.fundedPaise += amount;
          row.deltaPaise += amount;
        }
        a.remainingPaise = a.items.filter(i => i.reason === 'target').reduce((n, i) => n + Math.max(0, fundingTarget(state, i.categoryId, a.period, i.targetPaise) - i.fundedPaise), 0);
        continue;
      }
      if (funding.date > localDate(new Date(funding.createdAt))) state.futureReservedPaise -= Object.values(funding.amounts).reduce((n, amount) => n + amount, 0);
      a.availablePaise = bank - sumBalances(state) - Math.max(0, state.futureReservedPaise);
      for (const spec of a.snapshot.categories) {
        const c = categories.get(spec.id);
        const row = a.items.find(i => i.categoryId === spec.id && i.reason === 'target');
        const amount = funding.amounts[spec.id] || 0;
        const currentEffects = periodEffects.get(`${a.period}/${spec.id}`) || 0;
        const futureEffects = [...periodEffects.entries()].filter(([key]) => key.slice(0, 7) > a.period && key.slice(8) === spec.id).reduce((n, [, amount]) => n + amount, 0);
        const oldBalance = c.balancePaise;
        let carry = oldBalance - currentEffects - futureEffects;
        let desired;
        if (first) {
          if (spec.type === 'spending') carry = spec.rollover ? carry : Math.min(0, carry);
          else if (spec.type === 'bill' || spec.type === 'loan') {
            carry = Math.min(Math.max(0, carry), priorBills(state, c.id, a.period, processed, funding.date));
          } else carry = spec.rollover ? Math.max(0, carry) : 0;
          let fundedBalance = carry + amount;
          if (spec.capPaise != null && !['bill', 'loan'].includes(spec.type)) fundedBalance = Math.min(fundedBalance, spec.capPaise);
          desired = fundedBalance + currentEffects + futureEffects;
          row.carryPaise = carry;
          row.fundedPaise += Math.max(0, fundedBalance - carry);
        } else {
          let addition = amount;
          if (spec.capPaise != null && !['bill', 'loan'].includes(spec.type)) addition = Math.min(addition, Math.max(0, spec.capPaise - c.balancePaise));
          desired = c.balancePaise + addition;
          row.fundedPaise += addition;
        }
        c.balancePaise = desired;
        row.deltaPaise += desired - oldBalance;
        row.availablePaise = desired;
      }
      const surplusTarget = a.snapshot.surplusCategoryId;
      // A partial month's unassigned cash stays available for its next funding.
      if (funding.sweep && surplusTarget) {
        // Older funding decisions keep their original math on replay.
        const committed = funding.backedSurplus
          ? state.categories.reduce((n,c) => n + Math.max(0, c.balancePaise), 0)
          : sumBalances(state);
        let pool = Math.max(0, bank - committed - Math.max(0, state.futureReservedPaise));
        const targets = typeof surplusTarget === 'string' && surplusTarget.startsWith('type:')
          ? a.snapshot.categories
              .filter(c => (c.bucketTypeId || c.type) === surplusTarget.slice(5) && categories.has(c.id))
              .map(c => categories.get(c.id))
          : categories.has(surplusTarget) ? [categories.get(surplusTarget)] : [];
        let remainingTargets = targets.filter(c=> !funding.excludeArchived?.includes(c.id));
        while (pool > 0 && remainingTargets.length > 0) {
          const share = Math.floor(pool / remainingTargets.length);
          const nextRound = [];
          let distributed = 0;
          for (const [idx, catObj] of remainingTargets.entries()) {
            const spec = a.snapshot.categories.find(c => c.id === catObj.id);
            const capRoom = spec?.capPaise == null ? Infinity : Math.max(0, spec.capPaise - catObj.balancePaise);
            if (capRoom <= 0) continue;
            const ask = idx === remainingTargets.length - 1 ? pool - distributed : share;
            const give = Math.max(0, Math.min(ask, capRoom, pool - distributed));
            if (give > 0) {
              catObj.balancePaise += give;
              a.surplusPaise += give;
              distributed += give;
              let row = a.items.find(i => i.reason === 'surplus' && i.categoryId === catObj.id);
              if (!row) { row = {categoryId: catObj.id, targetPaise: 0, deltaPaise: 0, reason: 'surplus'}; a.items.push(row); }
              row.deltaPaise += give;
            }
            if (catObj.balancePaise < (spec?.capPaise ?? Infinity)) nextRound.push(catObj);
          }
          pool -= distributed;
          if (distributed <= 0 || nextRound.length === remainingTargets.length) break;
          remainingTargets = nextRound;
        }
      }
      // Only backed cash left after the primary reserve can go to the
      // secondary bucket. A negative spending bucket isn't spare cash.
      const overflow = a.snapshot.overflow;
      if (funding.sweep && overflow) {
        const target = categories.get(overflow.categoryId);
        const reserve = a.snapshot.categories.find(c => c.id === surplusTarget);
        const backed = bank - state.categories.reduce((n,c) => n + Math.max(0,c.balancePaise), 0)
          - Math.max(0, state.futureReservedPaise);
        if (backed > 0 && target && !funding.excludeArchived?.includes(target.id) && reserve?.capPaise != null && categories.get(surplusTarget).balancePaise >= reserve.capPaise) {
          target.balancePaise += backed;
          a.surplusPaise += backed;
          a.items.push({categoryId:target.id, targetPaise:0, deltaPaise:backed, reason:'surplus'});
        }
      }
      a.fundedPaise = a.items.filter(i => i.reason === 'target').reduce((n, i) => n + Math.max(0, i.deltaPaise), 0);
      a.sweptPaise = a.items.reduce((n, i) => n + Math.max(0, -i.deltaPaise), 0);
      a.leftoverPaise = bank - sumBalances(state) - Math.max(0, state.futureReservedPaise);
      a.remainingPaise = a.items.filter(i => i.reason === 'target').reduce((n, i) => {
        const spec = a.snapshot.categories.find(c => c.id === i.categoryId);
        const remaining = Math.max(0, fundingTarget(state, i.categoryId, a.period, i.targetPaise) - i.fundedPaise);
        return n + (spec.capPaise == null || ['bill', 'loan'].includes(spec.type) ? remaining : Math.min(remaining, Math.max(0, spec.capPaise - categories.get(i.categoryId).balancePaise)));
      }, 0);
    }
  }
  state.futureReservedPaise = Math.max(0, state.futureReservedPaise);
  return state;
}
