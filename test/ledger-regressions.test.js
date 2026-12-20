import test from 'node:test';
import assert from 'node:assert/strict';
import {createState} from '../lib/seed.js';
import {splitUnits, shiftPeriod} from '../public/schedule.js';
import {
  addTransaction, allocateMonth, budgetPeriodOf, clientState, computePlan, computeUnallocated,
  deleteBucketType, deleteTransaction, externalSavings, monthlyCommitments, reversePayment,
  saveBucketType, savePlan, updateTransaction, validateOverflow
} from '../lib/domain.js';

const ledger = (openingBalancePaise = 10000000) => createState({onboarded:true, openingBalancePaise});
const bucket = (s,id) => s.categories.find(c => c.id === id);
const plan = s => ({...s.settings, categories: structuredClone(s.categories)});

test('a single paise cannot make a zero-share bucket negative', () => {
  const s = ledger();
  s.settings.monthlyIncomePaise = computePlan(s).fixedTotalPaise + 1;
  s.categories.filter(c => c.kind === 'flex').forEach((c,i) => { c.percent = i < 2 ? 50 : 0; });
  const result = computePlan(s);
  assert.deepEqual(result.items.filter(c => c.kind === 'flex').map(c => c.targetPaise), [1,0,0,0,0,0]);
  assert.equal(result.unplannedPaise, 0);
  assert.ok(allocateMonth(s).items.every(i => i.targetPaise >= 0));
});

test('percentage distribution preserves exact totals across small remainders and ties', () => {
  for (const weights of [[0,0,0],[10,20,70],[10.01,0,54.98,35.01],Array(37).fill(1)]) {
    for (const total of [0,1,7,9999,10000,10000001,Number.MAX_SAFE_INTEGER]) {
      const parts = splitUnits(total, weights);
      assert.equal(parts.reduce((a,b) => a+b), total);
      assert.ok(parts.every(n => Number.isSafeInteger(n) && n >= 0));
    }
  }
});

test('reject duplicate category IDs even with different names and reject 99.99% plans', () => {
  const s = ledger();
  const p = plan(s);
  p.categories.push({...p.categories[0],name:'Another rent'});
  assert.throws(() => savePlan(s,p), {code:'DUPLICATE_BUCKET'});
  p.categories.pop();
  p.categories.find(c => c.kind === 'flex').percent -= 0.01;
  assert.throws(() => savePlan(s,p), {code:'FLEX_PERCENT'});
});

test('a final top-up follows the original surplus rule even without secondary overflow', () => {
  const s = ledger(5000000);
  allocateMonth(s, undefined, {partial:true});
  savePlan(s,{...plan(s),surplusCategoryId:null});
  addTransaction(s,{description:'Remaining salary',kind:'income',direction:'in',amountPaise:7500000});
  const result = allocateMonth(s, undefined, {partial:true});
  assert.equal(result.remainingPaise,0);
  assert.equal(result.surplusPaise,2500000);
  assert.equal(computeUnallocated(s),0);
  assert.equal(bucket(s,'emergency').balancePaise,3800000);
});

test('deleting a reserve or destination type cannot leave an invalid backup', () => {
  const s = ledger();
  bucket(s,'emergency').capPaise=3000000;
  savePlan(s,{...plan(s),overflow:{createType:'investment',name:'Reserve II',label:'Ready'}});
  const before = structuredClone(s);
  for (const id of ['saving','investment']) {
    assert.throws(() => deleteBucketType(s,id), {code:'INVALID_OVERFLOW'});
    assert.deepEqual(s,before);
    validateOverflow(s.settings,s.categories);
  }
});

test('editing type metadata retains default caps and due days and respects a lower savings limit', () => {
  const s = ledger();
  saveBucketType(s,{id:'bill',name:'Bills',defaultDueDay:8});
  assert.equal(saveBucketType(s,{id:'bill',name:'Household'}).defaultDueDay,8);
  saveBucketType(s,{id:'saving',name:'Cash',defaultCapPaise:500000});
  saveBucketType(s,{id:'saving',name:'Savings',applyToExisting:true});
  assert.equal(bucket(s,'emergency').capPaise,500000);
  allocateMonth(s);
  bucket(s,'emergency').capPaise=2000000;
  assert.equal(monthlyCommitments(s).find(c=>c.categoryId==='emergency').status,'at-goal');
});

test('savings withdrawals, reversals and changes cannot spend the same external cash twice', () => {
  const s = ledger();
  const transfer = {description:'Savings',kind:'transfer',categoryId:'emergency',amountPaise:10000};
  const out = addTransaction(s,{...transfer,direction:'out'});
  const back = addTransaction(s,{...transfer,direction:'in',amountPaise:7000});
  const before = structuredClone(s);
  for (const act of [
    () => addTransaction(s,{...transfer,direction:'in'}),
    () => updateTransaction(s,back.id,{amountPaise:11000}),
    () => updateTransaction(s,out.id,{amountPaise:6000}),
    () => reversePayment(s,out.id),
    () => deleteTransaction(s,out.id)
  ]) {
    assert.throws(act, {code:'INSUFFICIENT_SAVINGS'});
    assert.deepEqual(s,before);
  }
  reversePayment(s,out.id,3000);
  assert.equal(externalSavings(s,'emergency'),0);
});

test('an overspent envelope cannot create savings on the next funding', () => {
  const s = ledger();
  const period = budgetPeriodOf(s);
  allocateMonth(s,shiftPeriod(period,-1));
  addTransaction(s,{description:'Big purchase',kind:'expense',categoryId:'fun',direction:'out',amountPaise:2500000,budgetPeriod:shiftPeriod(period,-1)});
  addTransaction(s,{kind:'income',direction:'in',amountPaise:10000000,description:'Salary'});
  allocateMonth(s);
  const {derived,categories} = clientState(s);
  assert.ok(bucket(s,'fun').balancePaise < 0);
  assert.ok(categories.reduce((n,c)=>n+Math.max(c.balancePaise,0),0) <= derived.bankBalancePaise);
});
