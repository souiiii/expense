import {clientState as calculateLedger, restorePaymentOverride} from '../lib/domain.js';
import {splitUnits, paymentPeriodFor, salaryPeriodFor, scheduledAmount, peakFixedPlan, cycleOf, cycleStart, cycleEnd, shiftPeriod} from '../public/schedule.js';
// Runs against a disposable ledger; never opens data/store.json.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import vm from 'node:vm';
import {todayString} from '../lib/domain.js';
const directory=await fs.mkdtemp(path.join(os.tmpdir(),'khaata-api-test-'));
process.env.DATA_FILE=path.join(directory,'store.json');process.env.PORT='0';process.env.HOST='127.0.0.1';
process.env.KHAATA_STORAGE='local';process.env.KHAATA_KEY_HASH='';process.env.DATABASE_URL=''; // Never sync disposable tests to a configured cloud ledger.
const {server}=await import('../server.js');
try {
 if(!server.listening)await once(server,'listening');
 const base=`http://127.0.0.1:${server.address().port}`,today=todayString(),period=today.slice(0,7);
 const request=async(route,body,method='POST',month=period)=>{
  const response=await fetch(`${base}${route}?period=${month}`,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,data:await response.json()};
 };
 const ok=async(...args)=>{const response=await request(...args);assert.equal(response.status,200,JSON.stringify(response.data));return response.data;};
 assert.equal((await fetch(`${base}/schedule.js`)).status,200);
 assert.deepEqual(await ok('/api/sync',undefined,'GET'),{enabled:false,state:'disabled',pending:false});
 let setup=await ok('/api/setup',{monthlyIncomePaise:10000000,openingBalancePaise:10000000});
 assert.equal(setup.state.derived.allocation,null);assert.equal(setup.state.settings.planConfirmed,false);
 assert.equal((await request('/api/allocate',{period})).status,400);
 let p={monthlyIncomePaise:10000000,paydayDay:31,surplusCategoryId:'emergency',categories:setup.state.categories};
 p.categories.find(c=>c.id==='rent').targetPaise=2500000;
 assert.equal((await request('/api/plan',p,'PUT',shiftPeriod(period,-1))).status,409);
 assert.equal((await request('/api/reconcile',{balancePaise:null})).status,400);
 await ok('/api/plan',p,'PUT');
 await ok('/api/transactions',{date:today,kind:'expense',direction:'out',categoryId:'rent',amountPaise:1800000,description:'Actual rent settled',settleBill:true});
 let funded=await ok('/api/allocate',{period});
 assert.equal(funded.state.categories.find(c=>c.id==='rent').balancePaise,0);
 assert.equal(funded.state.derived.bankBalancePaise,8200000);
 assert.equal(funded.state.derived.commitments.find(c=>c.categoryId==='rent').status,'done');
 const correction=await ok('/api/reconcile',{balancePaise:8150000});
 const classified=await ok('/api/transactions',{adjustmentId:correction.adjustment.id,date:today,kind:'expense',direction:'out',categoryId:'fun',amountPaise:50000,description:'Forgotten meal'});
 assert.equal(classified.state.derived.bankBalancePaise,8150000);
 const payment=await ok('/api/transactions',{date:today,kind:'transfer',direction:'out',categoryId:'invest',amountPaise:1500000,description:'SIP'});
 const reversed=await ok(`/api/transactions/${payment.transaction.id}/reverse`,{});
 assert.equal(reversed.state.derived.commitments.find(c=>c.categoryId==='invest').paidPaise,0);
 await ok('/api/investments/invest/value',{worthPaise:11500000,openingCostPaise:10000000});
 const exported=await (await fetch(`${base}/api/export`)).json();
 const before=JSON.stringify((await ok('/api/state',undefined,'GET')).state.categories.map(c=>c.balancePaise));
 await ok('/api/reset',{});await ok('/api/restore',exported);
 assert.equal(JSON.stringify((await ok('/api/state',undefined,'GET')).state.categories.map(c=>c.balancePaise)),before);
 const broken=structuredClone(exported);broken.transactions[0].categoryId='does-not-exist';
 assert.equal((await request('/api/restore',broken)).status,400);
 assert.equal(JSON.stringify((await ok('/api/state',undefined,'GET')).state.categories.map(c=>c.balancePaise)),before);
 await ok('/api/reset',{});
 setup=await ok('/api/setup',{monthlyIncomePaise:7358245,openingBalancePaise:5843759});
 assert.equal(setup.state.derived.bankBalancePaise,5843759);
 p={monthlyIncomePaise:7358245,paydayDay:31,surplusCategoryId:'emergency',categories:setup.state.categories};
 await ok('/api/plan',p,'PUT');
 funded=await ok('/api/allocate',{period,partial:true});assert.ok(funded.state.derived.allocation.remainingPaise>0);
 await ok('/api/transactions',{date:today,kind:'income',direction:'in',amountPaise:1514486,description:'Rest of salary'});
 funded=await ok('/api/allocate',{period,partial:true});assert.equal(funded.state.derived.allocation.remainingPaise,0);
 const next=todayString(new Date(new Date().getFullYear(),new Date().getMonth()+1,1)).slice(0,7);
 await ok('/api/transactions',{date:today,kind:'income',direction:'in',amountPaise:7358245,description:'Next salary'});
 const nextFunded=await ok('/api/allocate',{period:next},'POST',next);assert.equal(nextFunded.state.derived.period,next);
 const current=await ok('/api/state',undefined,'GET');assert.equal(current.state.derived.safety.futureReservedPaise,7358245);
 assert.equal((await request('/api/allocate',{period:'2020-01'})).status,400);

 // Real-life regressions through the same endpoints used by the existing forms.
 await ok('/api/reset',{});
 setup=await ok('/api/setup',{monthlyIncomePaise:10000000,openingBalancePaise:10000000});
 p={monthlyIncomePaise:10000000,paydayDay:5,surplusCategoryId:'emergency',categories:setup.state.categories};
 await ok('/api/plan',p,'PUT');await ok('/api/allocate',{period});
 let result=await ok('/api/transactions',{date:today,kind:'expense',direction:'out',categoryId:'rent',amountPaise:500000,description:'Partial rent',settleBill:false});
 assert.equal(result.state.derived.commitments.find(c=>c.categoryId==='rent').remainingPaise,1500000);
 await ok('/api/transactions',{date:today,kind:'transfer',direction:'out',categoryId:'emergency',amountPaise:1300000,description:'Move savings to FD'});
 result=await ok('/api/transactions',{date:today,kind:'transfer',direction:'in',categoryId:'emergency',amountPaise:300000,description:'FD withdrawal'});
 assert.equal(result.state.categories.find(c=>c.id==='emergency').externalSavedPaise,1000000);
 await ok('/api/transactions',{date:today,kind:'transfer',direction:'out',categoryId:'invest',amountPaise:1500000,description:'SIP'});
 result=await ok('/api/investments/invest/value',{worthPaise:1600000,openingCostPaise:0,date:today});
 assert.equal((await request('/api/bucket-types',{id:'investment',name:'Investments',behavior:'spending'})).status,400);
 p={monthlyIncomePaise:10000000,paydayDay:5,surplusCategoryId:'emergency',categories:result.state.categories.filter(c=>!c.archived&&c.id!=='invest')};
 p.categories.push({name:'Annual insurance',type:'bill',kind:'fixed',targetPaise:100000,frequency:'yearly',startPeriod:period,dueDay:31,priority:1});
 result=await ok('/api/plan',p,'PUT');
 const insurance=result.state.categories.find(c=>c.name==='Annual insurance');
 assert.equal(result.state.derived.commitments.find(c=>c.categoryId===insurance.id).remainingPaise,100000);
 result=await ok('/api/transactions',{date:today,kind:'transfer',direction:'in',categoryId:'invest',amountPaise:1600000,description:'Redeem paused holding'});
 assert.equal(result.transaction.unassignedReturn,true);
 assert.equal(result.state.categories.find(c=>c.id==='invest').balancePaise,0);
 const upgraded=await (await fetch(`${base}/api/export`)).json();
 result=await ok('/api/restore',upgraded);
 assert.equal(result.state.categories.find(c=>c.id==='emergency').externalSavedPaise,1000000);
 assert.equal(result.state.derived.investments.find(c=>c.categoryId==='invest').worthStale,true);
 for(const corrupt of [
  x=>{x.categories.find(c=>c.id==='invest').valuations[0].valuePaise=-1;},
  x=>{x.categories.find(c=>c.id===insurance.id).frequency='weekly';},
  x=>{x.transactions.find(t=>t.unassignedReturn).direction='out';},
  x=>{x.alertActionReceipts={bad:'not-a-sha256'};},
 ]){
  const bad=structuredClone(upgraded);corrupt(bad);assert.equal((await request('/api/restore',bad)).status,400);
 }

 // Execute all view functions without a browser. This catches template/runtime
 // errors; visual layout and native input behavior still need browser QA.
 const nodes=Object.fromEntries(['#app','#modal-root','#toast-root'].map(id=>[id,{innerHTML:'',append(){}}]));
 const context=vm.createContext({calculateLedger,restorePaymentOverride,splitUnits, paymentPeriodFor, salaryPeriodFor, scheduledAmount,peakFixedPlan,cycleOf,cycleStart,cycleEnd,shiftPeriod,Intl,Date,JSON,Number,String,Math,Set,Map,FormData,confirm:()=>true,
  location:{origin:base,hash:'#dashboard'},sessionStorage:{getItem:()=>null,setItem(){}},
  window:{addEventListener(){},scrollTo(){}},document:{querySelector:s=>nodes[s]||null,querySelectorAll:()=>[],addEventListener(){},body:{classList:{add(){},remove(){}}},visibilityState:'hidden',activeElement:null},
  setInterval(){},setTimeout(){},fetch:(url,options)=>fetch(`${base}${url}`,options)});
 vm.runInContext((await fs.readFile(new URL('../public/app.js',import.meta.url),'utf8')).replace(/^import[^\n]*\n/gm, ''),context);
 for(let n=0;n<100&&!vm.runInContext('Boolean(app.data)',context);n++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.ok(vm.runInContext('Boolean(app.data)',context));
 for(const view of ['dashboard','plan','transactions','wealth','settings']){
  vm.runInContext(`app.view=${JSON.stringify(view)};render()`,context);assert.ok(nodes['#app'].innerHTML.includes('Khaata'));
 }
 assert.ok(nodes['#app'].innerHTML.includes('sync-pill'));
 vm.runInContext("openSyncStatus()",context);
 assert.ok(nodes['#modal-root'].innerHTML.includes('Sync status'));
 // Verify pure optimistic projection + safety recomputation without mutating serverState.
 const projCheck = vm.runInContext(`(() => {
   const baseBank = serverState.derived.bankBalancePaise;
   const baseSafe = serverState.derived.safety.safeToSpendPaise;
   const g = serverState.categories.find(c => c.id === 'groceries');
   const baseGroc = g.balancePaise;
   const opItem = { id: 'test1', label: 'Test', status: 'queued', op: { kind: 'tx_add', id: 'test1', txKind: 'expense', direction: 'out', amountPaise: 5000, description: 'Milk', date: today(), categoryId: 'groceries' } };
   webOutbox.push(opItem);
   const v1 = projectState(serverState);
   const okAdd = v1.derived.bankBalancePaise === baseBank - 5000 && v1.categories.find(c => c.id === 'groceries').balancePaise === baseGroc - 5000 && v1.derived.safety.safeToSpendPaise === Math.max(0, baseSafe - 5000);
   const opDel = { id: 'test2', label: 'Del', status: 'queued', op: { kind: 'tx_delete', txId: 'pending_test1' } };
   webOutbox.push(opDel);
   const v2 = projectState(serverState);
   const okDel = v2.derived.bankBalancePaise === baseBank && v2.categories.find(c => c.id === 'groceries').balancePaise === baseGroc && v2.derived.safety.safeToSpendPaise === baseSafe;
   webOutbox.length = 0;
   const unmutated = serverState.derived.bankBalancePaise === baseBank && serverState.categories.find(c => c.id === 'groceries').balancePaise === baseGroc;
   return { okAdd, okDel, unmutated };
 })()`, context);
 assert.deepEqual({...projCheck}, { okAdd: true, okDel: true, unmutated: true });
 vm.runInContext("openTransaction();openFunding();openReconcile();openAlerts();openPhonePeImport();openWorth('invest');openBucketType();openQuickAddBucket('investment');help()",context);
 assert.ok(nodes['#modal-root'].innerHTML.includes('How Khaata works'));
 // End-to-end pending bank alert ingestion, confirm, undo, dismiss and restore checks.
 const token=(await ok('/api/state',undefined,'GET')).state.settings.ingestToken;
 const smsRes=await (await fetch(`${base}/api/ingest`,{method:'POST',headers:{'content-type':'application/json','x-ingest-token':token},body:JSON.stringify({sender:'VM-CENTBK-T',rawSms:`A/c XX1694 debited by Rs. 165.00 via UPI with Ref No. 518142276011 Total Bal Rs. 1697.14 Clr Bal Rs. 1697.14. -CBoI`})})).json();
 assert.equal(smsRes.duplicate,false);assert.equal(smsRes.status,'pending');
 const stateWithPending=(await ok('/api/state',undefined,'GET')).state;
 assert.equal(stateWithPending.derived.alerts.pendingCount,1);
 const bankBeforeAlert=stateWithPending.derived.bankBalancePaise;
 const confirmedAlert=await ok(`/api/alerts/${smsRes.id}/confirm`,{txType:'expense',categoryId:'groceries',description:'Groceries UPI'});
 assert.equal(confirmedAlert.state.derived.bankBalancePaise,bankBeforeAlert-16500);
 assert.equal(confirmedAlert.state.derived.alerts.pendingCount,0);
 assert.equal((await request(`/api/alerts/${smsRes.id}/confirm`,{txType:'expense',categoryId:'groceries'})).status,409);
 const undoneAlert=await ok(`/api/alerts/${smsRes.id}/undo`,{});
 assert.equal(undoneAlert.state.derived.bankBalancePaise,bankBeforeAlert);
 assert.equal(undoneAlert.state.derived.alerts.pendingCount,1);
 const dismissedAlert=await ok(`/api/alerts/${smsRes.id}/dismiss`,{reason:'Duplicate'});
 assert.equal(dismissedAlert.state.derived.alerts.pendingCount,0);
 assert.equal((await ok(`/api/alerts/${smsRes.id}/undo`,{})).state.derived.alerts.pendingCount,1);
 const fresh=await ok('/api/setup',{monthlyIncomePaise:10000000,openingBalancePaise:0,paydayCycles:true});
 const salaryPeriod=salaryPeriodFor(today,fresh.state.settings);
 const receipt={date:today,kind:'income',direction:'in',amountPaise:10000000,description:'Salary',salaryPeriod};
 const paid=await ok('/api/transactions',receipt);
 assert.equal(paid.state.derived.period,salaryPeriod);
 assert.equal(paid.state.settings.salaryStarts[salaryPeriod],today);
 assert.equal((await request('/api/transactions',receipt)).status,409);
 const backup=await (await fetch(base+'/api/export')).json();
 assert.equal(backup.transactions.length,1);
 assert.equal((await ok('/api/restore',backup,'POST',salaryPeriod)).state.settings.salaryStarts[salaryPeriod],today);
 backup.transactions.push({...backup.transactions[0],id:'duplicate-salary'});
 assert.equal((await request('/api/restore',backup)).status,400);
 console.log('API checks passed: salary receipts, duplicate rejection, restore, setup, funding, partial bills, schedules, savings transfers, paused redemptions, dated valuations, backup validation, shared module delivery, and view rendering.');
} finally {
 await new Promise(resolve=>server.close(resolve));await fs.rm(directory,{recursive:true,force:true});
}
