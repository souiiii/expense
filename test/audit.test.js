import test from 'node:test';
import assert from 'node:assert/strict';
import {createState} from '../lib/seed.js';
import * as D from '../lib/domain.js';
import * as A from '../lib/alerts.js';
import {scheduledAmount} from '../public/schedule.js';

test('partial funding skips buckets archived before the top-up',()=>{
  const s=createState({onboarded:true,openingBalancePaise:3200000});
  D.allocateMonth(s,undefined,{partial:true});
  D.savePlan(s,{...s.settings,categories:s.categories.filter(c=>c.id!=='invest')});
  D.addTransaction(s,{kind:'income',direction:'in',description:'Rest',amountPaise:6800000});
  D.allocateMonth(s,undefined,{partial:true});
  assert.equal(D.findCategory(s,'invest').balancePaise,0);
});

test('turning off surplus disarms an existing destination',()=>{
  const s=createState({onboarded:true});
  D.saveBucketType(s,{id:'saving',name:'Reserve',allowSurplus:false});
  assert.equal(s.settings.surplusCategoryId,null);
});

test('changing payday counts a one-off bill without a due day once',()=>{
  for(const [before,after] of [[19,1],[1,19]]) {
    const settings={paydayCycles:true,paydayDay:after,paydayHistory:[{from:'0001-01',day:before},{from:'2027-01',day:after}]};
    const c={frequency:'once',startPeriod:'2027-01',targetPaise:20000};
    assert.equal(scheduledAmount(c,'2026-12',settings)+scheduledAmount(c,'2027-01',settings),20000);
  }
});

test('a later deposit cannot back an earlier withdrawal',()=>{
  const s=createState({onboarded:true,openingBalancePaise:1000000});
  const transfer={kind:'transfer',amountPaise:10000,categoryId:'emergency',description:'Savings'};
  D.addTransaction(s,{...transfer,direction:'out'});
  const date=D.todayString(new Date(Date.now()-86400000));
  assert.throws(()=>D.addTransaction(s,{...transfer,date,direction:'in'}),{code:'INSUFFICIENT_SAVINGS'});
});

test('batch undo leaves a separate device confirmation alone',()=>{
  const s=createState({onboarded:true});
  const a=A.ingestAlert(s,{direction:'out',amount:100,description:'Swiggy',externalId:'a'});
  const b=A.ingestAlert(s,{direction:'out',amount:50,description:'Uber',externalId:'b'});
  A.confirmAlert(s,a.id,{txType:'expense',categoryId:'groceries'});
  A.confirmReadyAlerts(s,[a.id,b.id],'review');
  A.undoAlertBatch(s,[a.id,b.id],'review');
  assert.equal(s.transactions.length,1);
  assert.equal(s.transactions[0].amountPaise,10000);
});
