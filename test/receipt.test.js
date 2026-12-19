import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createState} from '../lib/seed.js';
import {addTransaction, allocateMonth, clientState, deleteTransaction, updateTransaction, moveBetweenEnvelopes, classifyAdjustment, savePlan} from '../lib/domain.js';
import {billDate, cycleOf, cycleEnd, cycleStart} from '../public/schedule.js';

const noon = date => new Date(date + 'T12:00:00').getTime();
function start(t, date, day, funded=true) {
  t.mock.timers.enable({apis:['Date'], now:noon(date)});
  const s = createState({onboarded:true, openingBalancePaise:10000000});
  Object.assign(s.settings,{paydayCycles:true,paydayDay:day});
  if (funded) allocateMonth(s);
  return s;
}
const pay = (salaryPeriod, date) => ({salaryPeriod, date, kind:'income',direction:'in',description:'Salary', amountPaise:10000000});
const spend = {kind:'expense',direction:'out',description:'Lunch',categoryId:'fun',amountPaise:15000};

test('early pay changes one boundary and does not duplicate an existing bank credit', t=>{
  const s=start(t,'2026-12-19',19);
  t.mock.timers.setTime(noon('2027-01-17'));
  const lunch=addTransaction(s,spend);
  const pinned=addTransaction(s,{...spend,periodPinned:true});
  const income=addTransaction(s,pay(undefined));
  const bank=clientState(s).derived.bankBalancePaise;
  assert.equal(clientState(s).derived.period,'2026-12');
  updateTransaction(s,income.id,{salaryPeriod:'2027-01'});
  const view=clientState(s);
  assert.equal(view.derived.period,'2027-01');
  assert.equal(view.derived.bankBalancePaise,bank);
  assert.equal(lunch.budgetPeriod,'2027-01');
  assert.equal(pinned.budgetPeriod,'2026-12');
  assert.equal(cycleEnd('2026-12',view.settings),'2027-01-16');
  assert.equal(view.derived.safety.nextPayday,'2027-02-19');
  assert.equal(view.derived.safety.daysToPayday,33);
  assert.throws(()=>addTransaction(s,pay('2027-01')),/changed/);
  assert.throws(()=>updateTransaction(s,income.id,{date:'2027-01-16'}),/locked/);
  assert.equal(clientState(s).derived.bankBalancePaise,bank);
  deleteTransaction(s,income.id);
  assert.equal(lunch.budgetPeriod,'2026-12');
  assert.equal(clientState(s).derived.period,'2026-12');
});

test('late pay holds spending and moves, preserves bills, then starts on receipt even when entered later',t=>{
  const s=start(t,'2027-02-19',19);
  t.mock.timers.setTime(noon('2027-03-20'));
  const move=moveBetweenEnvelopes(s,{fromCategoryId:'fun',toCategoryId:'groceries',amountPaise:100});
  assert.equal(move.date,'2027-03-20');
  addTransaction(s,spend);
  const waiting=clientState(s);
  assert.equal(waiting.derived.safety.dailyPaise,null);
  assert.equal(waiting.derived.safety.daysToPayday,0);
  assert.equal(waiting.derived.safety.safeToSpendPaise,3985000);
  t.mock.timers.setTime(noon('2027-03-23'));
  addTransaction(s,spend);
  const rent=addTransaction(s,{...spend,categoryId:'rent',amountPaise:2000000});
  const tx=addTransaction(s,pay('2027-03','2027-03-22'));
  assert.equal(rent.budgetPeriod,'2027-02');
  assert.equal(clientState(s,'2027-02').derived.summary.transactionCount,1);
  allocateMonth(s);
  const d=clientState(s).derived;
  assert.equal(d.safety.nextPayday,'2027-04-19');
  assert.equal(d.commitments.find(c=>c.categoryId==='rent').overduePaise,0);
  assert.equal(d.safety.safeToSpendPaise,4885000); // Includes ₹9,000 of rolled-over planned purchases.
  assert.equal(d.safety.dailyBudgetPaise,3085000);
  assert.throws(()=>deleteTransaction(s,tx.id),/funded/);
});

test('31st salary paid in March still funds February and a short month does not duplicate a bill',t=>{
  const s=start(t,'2028-01-31',31);
  t.mock.timers.setTime(noon('2028-03-02'));
  addTransaction(s,pay('2028-02'));
  const {settings,derived}=clientState(s);
  assert.equal(cycleOf('2028-03-01',settings),'2028-01');
  assert.equal(cycleOf('2028-03-02',settings),'2028-02');
  assert.equal(derived.safety.nextPayday,'2028-03-31');
  assert.equal(billDate('2028-01',30,settings),'2028-02-29');
  assert.equal(billDate('2028-02',30,settings),'2028-03-30');
});

test('early New Year salary activates the advance once and retains the regular first',t=>{
  const s=start(t,'2028-12-01',1);
  addTransaction(s,pay(undefined));
  allocateMonth(s,'2029-01');
  t.mock.timers.setTime(noon('2028-12-29'));
  addTransaction(s,pay('2029-01'));
  const {settings,derived}=clientState(s);
  assert.equal(cycleOf('2028-12-29',settings),'2029-01');
  assert.equal(derived.safety.nextPayday,'2029-02-01');
  assert.equal(derived.safety.futureReservedPaise,0);
  assert.equal(derived.allocation.fundings[0].date,'2028-12-29');
  assert.throws(()=>allocateMonth(s),/already funded/);
});

test('a first salary from a bank correction starts the plan without a phantom prior rent',t=>{
  const s=start(t,'2029-05-17',19,false);
  savePlan(s,{...s.settings,categories:s.categories});
  const adjustment=addTransaction(s,{...pay(undefined),kind:'adjustment'});
  const bank=clientState(s).derived.bankBalancePaise;
  classifyAdjustment(s,adjustment.id,pay('2029-05'));
  allocateMonth(s);
  const view=clientState(s);
  assert.equal(view.derived.bankBalancePaise,bank);
  assert.equal(cycleStart('2029-05',view.settings),'2029-05-17');
  assert.equal(view.derived.commitments.find(c=>c.categoryId==='rent').overduePaise,0);
});

test('payday moves past the EMI due date without reserving or charging the same instalment twice',t=>{
  const s=start(t,'2029-06-19',19,false);
  s.categories.find(c=>c.id==='loan').dueDay=20;
  allocateMonth(s);
  t.mock.timers.setTime(noon('2029-06-20'));
  const emi={...spend,categoryId:'loan',kind:'transfer',amountPaise:1200000};
  addTransaction(s,emi);
  t.mock.timers.setTime(noon('2029-07-20'));
  assert.equal(clientState(s).derived.safety.upcomingBillGapPaise,1200000);
  assert.equal(addTransaction(s,emi).budgetPeriod,'2029-07');
  assert.equal(clientState(s).derived.safety.upcomingBillGapPaise,0);
  t.mock.timers.setTime(noon('2029-07-21'));
  addTransaction(s,pay('2029-07'));
  allocateMonth(s);
  const view=clientState(s);
  const loan=view.derived.commitments.find(c=>c.categoryId==='loan');
  assert.equal(loan.overduePaise,0);
  assert.equal(loan.remainingPaise,0);
  assert.equal(view.categories.find(c=>c.id==='loan').balancePaise,0);
});

test('an early payday leaves rent due just before the usual payday in its original plan',t=>{
  const s=start(t,'2029-08-19',19,false);
  s.categories.find(c=>c.id==='rent').dueDay=18;
  allocateMonth(s);
  t.mock.timers.setTime(noon('2029-09-17'));
  addTransaction(s,pay('2029-09'));
  allocateMonth(s);
  t.mock.timers.setTime(noon('2029-09-18'));
  const paid=addTransaction(s,{...spend,categoryId:'rent',amountPaise:2000000});
  assert.equal(paid.budgetPeriod,'2029-08');
  const rent=clientState(s).derived.commitments.find(c=>c.categoryId==='rent');
  assert.equal(rent.overduePaise,0);
  assert.equal(rent.dueDate,'2029-10-18');
  assert.equal(rent.remainingPaise,2000000);
});
