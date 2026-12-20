import {clientState as calculateLedger, restorePaymentOverride} from '../lib/domain.js';
import {splitUnits, paymentPeriodFor, salaryPeriodFor, scheduledAmount, peakFixedPlan, cycleOf, cycleStart, cycleEnd, shiftPeriod} from '../public/schedule.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createState} from '../lib/seed.js';
import {clientState, addTransaction, moveBetweenEnvelopes} from '../lib/domain.js';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8').replace(/^import[^\n]*\n/gm, '').replace(/init\(\);\s*$/,'');
function client(payload, mobileStore){
 const nodes={'#modal-root':{innerHTML:''}};
 const context=vm.createContext({calculateLedger,restorePaymentOverride,splitUnits, paymentPeriodFor, salaryPeriodFor, scheduledAmount,peakFixedPlan,cycleOf,cycleStart,cycleEnd,shiftPeriod,nodes,location:{hash:''},sessionStorage:{getItem:()=>null},document:{addEventListener(){},querySelector:s=>nodes[s]||null,body:{classList:{add(){}}}},window:{KhaataExpenses:mobileStore,addEventListener(){}},setInterval(){},setTimeout(){},fetch:async()=>({ok:true,json:async()=>payload})});
 vm.runInContext(source,context);
 return context;
}

test('an outdated running server produces restart instructions instead of a dashboard crash',async()=>{
 const context=client({state:{derived:{bankBalancePaise:0}}});
 await assert.rejects(vm.runInContext("api('/api/state')",context),/server is running an older version.*Restart/);
});

test('the updated server state is accepted by the client',async()=>{
 const payload={state:{derived:{safety:{safeToSpendPaise:0},fundingPreview:{items:[]},investmentTotals:{}}}};
 const context=client(payload);
 const response=await vm.runInContext("api('/api/state')",context);
 assert.equal(response,payload);
});


test('new payment forms do not settle bills by default or inherit the month being browsed',()=>{
 const context=client({});context.reviewState=clientState(createState({onboarded:true}));
 vm.runInContext("app.data=reviewState;app.period='2026-09';openTransaction({categoryId:'rent'})",context);
 const html=context.nodes['#modal-root'].innerHTML;
 assert.doesNotMatch(html.match(/<input name="settled"[^>]*>/)[0],/checked/);
 const current=vm.runInContext('currentMonth()',context);
 assert.ok(html.includes(`name="budgetPeriod" type="month" value="${current}"`));
});

test('changing a date follows its month until the user explicitly chooses another budget month',()=>{
 const context=client({});context.form={dataset:{budgetOverride:'false'},elements:{date:{value:'2026-09-30'},budgetPeriod:{value:'2026-10'}}};
 vm.runInContext("syncTransactionPeriod(form,'date')",context);assert.equal(context.form.elements.budgetPeriod.value,'2026-09');
 context.form.elements.budgetPeriod.value='2026-08';vm.runInContext("syncTransactionPeriod(form,'budgetPeriod')",context);
 context.form.elements.date.value='2026-10-01';vm.runInContext("syncTransactionPeriod(form,'date')",context);
 assert.equal(context.form.elements.budgetPeriod.value,'2026-08');
});

function dashboardClient(){
 const context=client({});
 context.reviewState=clientState(createState({onboarded:true}));
 vm.runInContext('app.data=reviewState; app.period=currentMonth()',context);
 return context;
}

test('the daily guide uses the server daily amount and never presents past or future balances as daily limits',()=>{
 const context=dashboardClient();
 Object.assign(context.reviewState.derived.safety,{dailyPaise:15050,safeToSpendPaise:120000,purchaseReservePaise:20000});
 const today=vm.runInContext('guide()',context).replace(/<[^>]*>/g,'');
 assert.match(today,/₹150\.50 \/ day/);
 assert.match(today,/Safe to spend₹1,200/);
 assert.match(today,/Planned purchases₹200/);
 for(const period of ['2000-01','2100-01']){
   context.period=period;
   assert.doesNotMatch(vm.runInContext('app.period=period;guide()',context),/\/ day|to payday/);
 }
});

test('the overview distinguishes pending bills from completed ones and preserves earlier overdue amounts',()=>{
 const context=dashboardClient();
 const rent=context.reviewState.derived.commitments.find(c=>c.categoryId==='rent');
 Object.assign(rent,{status:'done',remainingPaise:0,overduePaise:0});
 const pending=()=>vm.runInContext('commitmentsView()',context).split('<details')[0];
 assert.doesNotMatch(pending(),/data-id="rent"/);
 assert.match(vm.runInContext('commitmentsView()',context),/data-id="rent"/);
 rent.overduePaise=150000;
 assert.match(pending(),/₹1,500 overdue/);
});

test('home links to wealth and flags incomplete valuations without treating unknown gains as zero',()=>{
 const context=dashboardClient();
 const home=vm.runInContext('dashboardView()',context);
 assert.match(home,/data-view="wealth"/);
 assert.match(home,/Estimate only/);
 assert.doesNotMatch(home,/data-action="worth"/);
 const wealth=vm.runInContext('wealthView()',context);
 assert.match(wealth,/data-action="worth"/);
 assert.match(wealth,/Known gain \/ loss[\s\S]*?—/);
});

test('expense entry starts with amount, description and bucket and keeps the date controls',()=>{
 const context=dashboardClient();
 vm.runInContext('openTransaction()',context);
 const html=context.nodes['#modal-root'].innerHTML;
 const fields=[...html.matchAll(/<(?:input|select) name="([^"]+)"/g)].map(match=>match[1]);
 assert.deepEqual(fields.slice(0,5),['amount','description','categoryId','date','budgetPeriod']);
 assert.match(html,/name="amount"[^>]*step="0.01"/);
});

test('the transaction date and picker use the salary cycle spanning New Year',()=>{
 const context=dashboardClient();
 Object.assign(context.reviewState.settings,{paydayCycles:true,paydayDay:19});
 context.form={dataset:{budgetOverride:'false'},elements:{date:{value:'2027-01-05'},budgetPeriod:{value:''}}};
 vm.runInContext("syncTransactionPeriod(form,'date')",context);
 assert.equal(context.form.elements.budgetPeriod.value,'2026-12');
 assert.equal(vm.runInContext("monthName('2026-12')",context),'19 Dec 2026 – 18 Jan 2027');
 context.form.elements.date.value='2027-01-19';
 vm.runInContext("syncTransactionPeriod(form,'date')",context);
 assert.equal(context.form.elements.budgetPeriod.value,'2027-01');
});

test('plan save accepts exactly 100% and rejects a missing hundredth',()=>{
 const context=client({});
 context.reviewState=clientState(createState({onboarded:true}));
 const submit={};
 context.nodes['#plan-form']={querySelectorAll:()=>[],querySelector:s=>s==='button[type=submit]'?submit:null};
 context.nodes['#plan-summary']={};
 vm.runInContext(`app.data=reviewState;app.period=currentMonth();
   collectPlan=()=>({monthlyIncomePaise:10000000,categories:app.data.categories});
   updatePlanTotal()`,context);
 assert.equal(submit.disabled,false);
 vm.runInContext("app.data.categories.find(c=>c.kind==='flex').percent-=0.01;updatePlanTotal()",context);
 assert.equal(submit.disabled,true);
});

test('offline Android previews match posted entries and skip rejected or acknowledged rows',()=>{
 const rows=[];
 const context=client({}, {pending:()=>JSON.stringify(rows)});
 const state=createState({onboarded:true,openingBalancePaise:10000000});
 const base=context.base=clientState(state);
 vm.runInContext('app.data=serverState=base',context);
 const date=vm.runInContext('today()',context);
 const period=base.derived.currentPeriod;
 const entry=(kind,direction,categoryId,amountPaise)=>{
   const row={id:String(rows.length),kind,direction,categoryId,amountPaise,date,description:'Test',budgetPeriod:period};
   rows.push(row);
   addTransaction(state,row);
 };
 entry('income','in',null,80000);
 entry('expense','in','groceries',1500);
 entry('transfer','out','loan',5000);
 entry('transfer','out','invest',6000);
 entry('transfer','in','invest',2000);
 entry('transfer','out','emergency',7000);
 entry('transfer','in','emergency',1000);
 const move={kind:'move',id:'move',fromCategoryId:null,toCategoryId:'emergency',amountPaise:5000,date,period};
 rows.push(move,{...move,id:'failed',error:'Rejected'});
 moveBetweenEnvelopes(state,move);
 const expected=clientState(state);
 const view=vm.runInContext('projectState(base)',context);
 assert.equal(view.transactions.length,7);
 assert.equal(view.moves.length,1);
 assert.equal(view.derived.bankBalancePaise,expected.derived.bankBalancePaise);
 assert.equal(view.derived.unallocatedPaise,expected.derived.unallocatedPaise);
 for(const key of ['incomePaise','refundedPaise','spentPaise','loanPaidPaise','savedPaise'])
   assert.equal(view.derived.summary[key],expected.derived.summary[key],key);
 for(const c of expected.categories){
   const projected=view.categories.find(i=>i.id===c.id);
   assert.equal(projected.balancePaise,c.balancePaise,c.name);
   assert.equal(projected.externalSavedPaise,c.externalSavedPaise,c.name);
 }
 for(const c of expected.derived.commitments)
   assert.equal(view.derived.commitments.find(i=>i.categoryId===c.categoryId).paidPaise,c.paidPaise,c.categoryId);
 context.confirmed={...expected,syncedEntryIds:rows.filter(r=>!r.error).map(r=>r.id)};
 assert.equal(vm.runInContext('projectState(confirmed)',context),context.confirmed);
});
