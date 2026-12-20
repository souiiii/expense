import test from 'node:test';
import assert from 'node:assert/strict';
import {createState} from '../lib/seed.js';
import {cycleStart, cycleEnd, cycleOf, scheduledAmount} from '../public/schedule.js';
import {addTransaction, allocateMonth, clientState, monthlyCommitments, moveBetweenEnvelopes, savePlan} from '../lib/domain.js';

const noon = date => new Date(date + 'T12:00:00').getTime();
const ledger = (t, start='2026-12-19') => {
  t.mock.timers.enable({apis:['Date'], now:noon(start)});
  const state = createState({onboarded:true, openingBalancePaise:10000000});
  Object.assign(state.settings,{paydayDay:19, paydayCycles:true});
  return state;
};

test('a funded salary protects rent and EMI just once through New Year', t => {
  const s = ledger(t);
  s.categories.find(c=>c.id==='rent').dueDay=5;
  allocateMonth(s);
  const dec = clientState(s).derived;
  assert.equal(dec.safety.safeToSpendPaise,4000000);
  assert.equal(dec.safety.dailyBudgetPaise,3100000);
  assert.equal(dec.safety.daysToPayday,31);
  assert.equal(dec.safety.nextPayday,'2027-01-19');
  assert.equal(dec.commitments.find(c=>c.categoryId==='rent').dueDate,'2027-01-05');
  t.mock.timers.setTime(noon('2027-01-18'));
  for(const [categoryId,kind,amountPaise] of [['rent','expense',2000000],['loan','transfer',1200000],['fun','expense',10000]]){
    const tx=addTransaction(s,{date:'2027-01-05',categoryId,kind,amountPaise,direction:'out',description:categoryId});
    assert.equal(tx.budgetPeriod,'2026-12');
  }
  moveBetweenEnvelopes(s,{fromCategoryId:'fun',toCategoryId:'groceries',amountPaise:5000});
  const jan=clientState(s).derived;
  assert.equal(jan.period,'2026-12');
  assert.equal(jan.safety.daysToPayday,1);
  assert.equal(jan.safety.safeToSpendPaise,3990000);
  assert.equal(jan.summary.transactionCount,3);
  assert.equal(jan.commitments.find(c=>c.categoryId==='loan').status,'done');
  t.mock.timers.setTime(noon('2027-01-19'));
  assert.equal(clientState(s).derived.period,'2026-12');
  assert.equal(clientState(s).derived.safety.awaitingSalary,true);
  addTransaction(s,{salaryPeriod:'2027-01',kind:'income',direction:'in',description:'Salary',amountPaise:10000000});
  assert.equal(clientState(s).derived.period,'2027-01');
  assert.equal(clientState(s).derived.allocation,null);
  assert.equal(monthlyCommitments(s).find(c=>c.categoryId==='rent').overduePaise,0);
  assert.equal(clientState(s,'2026-12').derived.summary.transactionCount,3);
  assert.equal(clientState(s,'2026-12').categories.find(c=>c.id==='groceries').balancePaise,1205000);
});

test('funding ahead activates on payday and unpaid earlier bills remain outstanding', t=>{
  const s=ledger(t,'2027-12-19');
  allocateMonth(s);
  addTransaction(s,{date:'2027-12-19',kind:'income',direction:'in',description:'Early pay',amountPaise:10000000});
  const next=allocateMonth(s,'2028-01');
  assert.equal(next.fundings[0].date,'2028-01-19');
  t.mock.timers.setTime(noon('2028-01-01'));
  assert.equal(clientState(s).derived.safety.futureReservedPaise,10000000);
  t.mock.timers.setTime(noon('2028-01-19'));
  assert.equal(clientState(s).derived.safety.futureReservedPaise,10000000);
  addTransaction(s,{salaryPeriod:'2028-01',kind:'income',direction:'in',description:'Salary',amountPaise:10000000});
  const view=clientState(s);
  assert.equal(view.derived.safety.futureReservedPaise,0);
  assert.equal(view.derived.commitments.find(c=>c.categoryId==='rent').overduePaise,2000000);
});

test('paydays work across short months, leap years and the calendar year boundary',()=>{
  for(const day of [1,5,19,28,29,30,31]){
    const settings={paydayCycles:true,paydayDay:day};
    for(const period of ['2026-12','2027-01','2027-02','2028-02']){
      assert.equal(cycleOf(cycleStart(period,settings),settings),period);
      assert.equal(cycleOf(cycleEnd(period,settings),settings),period);
    }
  }
  const settings={paydayCycles:true,paydayDay:31};
  assert.equal(cycleStart('2027-02',settings),'2027-02-28');
  assert.equal(cycleStart('2028-02',settings),'2028-02-29');
  const bill={startPeriod:'2027-01',frequency:'once',dueDay:5,targetPaise:1500};
  assert.equal(scheduledAmount(bill,'2026-12',settings),1500);
  assert.equal(scheduledAmount(bill,'2027-01',settings),0);
});

test('changing payday keeps the funded start and moves the next boundary',t=>{
  const s=ledger(t);
  allocateMonth(s);
  savePlan(s,{...s.settings,paydayDay:5,categories:s.categories});
  assert.equal(cycleStart('2026-12',s.settings),'2026-12-19');
  assert.equal(clientState(s).derived.safety.nextPayday,'2027-01-05');
  assert.equal(cycleOf('2027-01-04',s.settings),'2026-12');
  assert.equal(cycleOf('2027-01-05',s.settings),'2027-01');
});

test('moving the usual payday earlier does not fund the same January rent twice', t => {
  const s=ledger(t);
  const rent=s.categories.find(c=>c.id==='rent');
  rent.dueDay=10;
  allocateMonth(s);
  savePlan(s,{...s.settings,paydayDay:5,categories:s.categories});
  assert.equal(scheduledAmount(rent,'2027-01',s.settings),0);
  assert.equal(scheduledAmount(rent,'2027-02',s.settings),rent.targetPaise);
  t.mock.timers.setTime(noon('2027-01-05'));
  addTransaction(s,{kind:'income',direction:'in',salaryPeriod:'2027-01',description:'Salary',amountPaise:10000000});
  allocateMonth(s);
  t.mock.timers.setTime(noon('2027-01-10'));
  const tx=addTransaction(s,{categoryId:'rent',kind:'expense',description:'Rent',amountPaise:rent.targetPaise});
  assert.equal(tx.budgetPeriod,'2026-12');
  assert.equal(s.categories.find(c=>c.id==='rent').balancePaise,0);
});

test('moving payday later protects the intervening rent and counts each scheduled instalment once', t => {
  const s=ledger(t,'2026-12-05');
  s.settings.paydayDay=5;
  const rent=s.categories.find(c=>c.id==='rent');
  rent.dueDay=10;
  allocateMonth(s);
  savePlan(s,{...s.settings,paydayDay:19,categories:s.categories});
  assert.equal(scheduledAmount(rent,'2027-01',s.settings),rent.targetPaise*2);
  assert.equal(scheduledAmount({...rent,frequency:'once',startPeriod:'2027-01'},'2027-01',s.settings),rent.targetPaise);
  assert.equal(clientState(s).derived.safety.upcomingBillGapPaise,rent.targetPaise);
  t.mock.timers.setTime(noon('2027-01-10'));
  const tx=addTransaction(s,{categoryId:'rent',kind:'expense',description:'Rent',amountPaise:rent.targetPaise});
  assert.equal(tx.budgetPeriod,'2027-01');
  assert.equal(clientState(s).derived.safety.upcomingBillGapPaise,0);
  assert.equal(monthlyCommitments(s,'2027-01').find(c=>c.categoryId==='rent').dueDate,'2027-02-10');
});
