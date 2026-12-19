import test from 'node:test';
import assert from 'node:assert/strict';
import {createState} from '../lib/seed.js';
import {savePlan,allocateMonth,addTransaction,clientState,computeUnallocated,moveBetweenEnvelopes,todayString} from '../lib/domain.js';
import {replayBudgets} from '../lib/budget.js';

const cat=(s,id)=>s.categories.find(c=>c.id===id);
function setup(balance=12500000,createType='investment'){
  const s=createState({onboarded:true,openingBalancePaise:balance});
  cat(s,'emergency').capPaise=3000000;
  savePlan(s,{...s.settings,categories:s.categories,overflow:{createType,name:'Reserve II',label:'Ready for later'}});
  return s;
}
test('fill cash first, reserve the remainder once and record only actual transfers as investments',()=>{
  const s=setup();
  const id=s.settings.overflow.categoryId;
  allocateMonth(s);
  assert.equal(cat(s,'emergency').balancePaise,3000000);
  assert.equal(cat(s,id).balancePaise,800000);
  assert.equal(computeUnallocated(s),0);
  const d=clientState(s).derived;
  assert.equal(d.safety.safeToSpendPaise,4000000);
  assert.equal(d.bankBalancePaise,12500000);
  addTransaction(s,{categoryId:id,kind:'transfer',direction:'out',amountPaise:300000,description:'Deposit'});
  assert.equal(cat(s,id).balancePaise,500000);
  assert.equal(clientState(s).derived.bankBalancePaise,12200000);
  savePlan(s,{...s.settings,categories:s.categories,overflow:null,surplusCategoryId:null});
  replayBudgets(s);
  assert.equal(cat(s,id).balancePaise,500000);
  assert.equal(s.settings.surplusCategoryId,null);
});
test('partial funding waits for the final top up and supports a savings destination',()=>{
  const s=setup(5000000,'saving');
  const id=s.settings.overflow.categoryId;
  allocateMonth(s,undefined,{partial:true});
  assert.equal(cat(s,id).balancePaise,0);
  addTransaction(s,{kind:'income',direction:'in',description:'Remaining salary',amountPaise:7500000});
  allocateMonth(s,undefined,{partial:true});
  assert.equal(cat(s,id).balancePaise,800000);
  moveBetweenEnvelopes(s,{fromCategoryId:id,toCategoryId:'misc',amountPaise:100000});
  assert.equal(cat(s,id).balancePaise,700000);
});
test('cash limit may be lower than monthly contribution and SIP cannot be relabelled',()=>{
  const s=setup(10000000);
  cat(s,'emergency').capPaise=500000;
  savePlan(s,{...s.settings,categories:s.categories});
  allocateMonth(s);
  assert.equal(cat(s,s.settings.overflow.categoryId).balancePaise,800000);
  assert.throws(()=>savePlan(s,{...s.settings,categories:s.categories,overflow:{categoryId:'invest',label:'Ready'}}),{code:'INVALID_OVERFLOW'});
});
