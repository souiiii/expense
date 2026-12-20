// Exercise the actual HTTP server and Neon driver with only a synthetic ledger.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash, randomUUID} from 'node:crypto';
import {neonConfig} from '@neondatabase/serverless';
import {createState} from '../lib/seed.js';
import {stateHash} from '../lib/cloud-sync.js';

const key = randomUUID();
Object.assign(process.env, {PORT:'0', HOST:'127.0.0.1', KHAATA_STORAGE:'neon',
  DATABASE_URL:'postgresql://test:test@ep-test.neon.tech/db', CLOUD_LEDGER_ID:'dummy',
  KHAATA_KEY_HASH:createHash('sha256').update(key).digest('hex')});
let state = createState({onboarded:true, openingBalancePaise:10000000});
let revision = randomUUID(), writes = 0, reads = 0, fault;
const uuid = {name:'revision', dataTypeID:2950};
neonConfig.fetchFunction = async (_, options) => {
  const {query,params} = JSON.parse(options.body);
  assert.equal(params[0], 'dummy');
  if (query.startsWith('SELECT')) {
    reads++;
    if (fault === 'offline') throw Error('offline');
    return Response.json({fields:[uuid,{name:'payload',dataTypeID:3802}],
      rows:fault === 'missing' ? [] : [[revision, JSON.stringify(state)]]});
  }
  assert.match(query,/^UPDATE/);
  if (fault === 'failed') throw Error('failed');
  if (params[3] !== revision || fault === 'concurrent') return Response.json({fields:[uuid],rows:[]});
  revision = params[1];
  state = JSON.parse(params[2]);
  writes++;
  return Response.json({fields:[uuid],rows:[[revision]]});
};
const {server} = await import('../server.js');
try {
  if (!server.listening) await once(server,'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  let cookie = '';
  async function call(route, body, headers = {}) {
    return fetch(base + '/api/' + route, {method:body ? 'POST':'GET',
      headers:{origin:base, cookie, 'content-type':'application/json', ...headers}, body:JSON.stringify(body)});
  }
  for (const path of ['state','sync','export']) assert.equal((await call(path)).status,401);
  assert.equal((await call('reset',{})).status,401);
  assert.equal((await call('login',{key:'bad'})).status,401);
  assert.equal(reads,1); // Startup preflight only.
  const login = await call('login',{key});
  const header = login.headers.get('set-cookie');
  assert.match(header,/Secure; HttpOnly; SameSite=Strict/);
  cookie = header.split(';')[0];
  const ticket = (await (await call('state',undefined,{'x-khaata-offline':'1'})).json()).expenseTicket;
  assert.match(ticket,/^[a-f0-9]{64}$/);
  const initial = await (await call('state')).json();
  assert.equal(initial.state.ledgerRevision,revision);
  assert.equal(stateHash(await (await call('export')).json()),stateHash(state));
  const edit = {kind:'expense', direction:'out',categoryId:'groceries',description:'Lunch',amountPaise:15000};
  const match = {'if-match':JSON.stringify(revision)};
  assert.equal((await call('reset',{}, {...match, origin:'https://other.example'})).status,403);
  assert.equal((await call('reset',{})).status,409);
  const saved = await call('transactions',edit,match);
  assert.equal(saved.status,200);
  assert.equal((await saved.json()).state.ledgerRevision,revision);
  assert.equal(state.transactions.length,1);
  assert.equal((await call('transactions',edit,match)).status,409);
  for (const scenario of ['offline','failed','missing','concurrent']) {
    fault = scenario;
    const result = await call('transactions',edit,{'if-match':JSON.stringify(revision)});
    assert.equal(result.status,scenario === 'concurrent' ? 409 : 503);
  }
  fault = null;
  assert.equal(writes,1);
  assert.equal((await call('logout',{})).status,200);
  assert.equal((await call('state')).status,401);
  const alert = {direction:'out',amount:30,externalId:'abc',description:'Swiggy Instamart'};
  const token = {'x-ingest-token':state.settings.ingestToken};
  assert.equal((await call('ingest',alert)).status,401);
  const result = await (await call('ingest',alert,token)).json();
  assert.equal(result.duplicate,false);
  assert.equal(result.state,undefined);
  assert.equal((await (await call('ingest',alert,token)).json()).duplicate,true);
  assert.equal(writes,2);
  const offline = {...edit,ledger:state.settings.createdAt,date:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Kolkata'}),id:randomUUID()};
  const scoped={'x-expense-ticket':ticket};
  assert.equal((await call('state',undefined,scoped)).status,401);
  assert.equal((await call('expenses/sync',offline)).status,401);
  assert.equal((await call('expenses/sync',offline,{'x-expense-ticket':'0'.repeat(64)})).status,401);
  const before=state.transactions.length;
  fault='concurrent';
  assert.equal((await call('expenses/sync',offline,scoped)).status,409);
  fault=null;
  // Lose the acknowledgement and retry the same operation twice.
  assert.equal((await call('expenses/sync',offline,scoped)).status,200);
  for(let i=0;i<2;i++) assert.deepEqual(await (await call('expenses/sync',offline,scoped)).json(),{saved:offline.id});
  assert.equal(state.transactions.length,before+1);
  assert.equal((await call('expenses/sync',{...offline,amountPaise:2},scoped)).status,409);
  assert.equal((await call('expenses/sync',{...offline,id:randomUUID()},scoped)).status,200);
  assert.equal(state.transactions.length,before+2);
  assert.equal((await call('expenses/sync',{...offline,id:randomUUID(),categoryId:'missing'},scoped)).status,400);
  assert.equal((await call('expenses/sync',{...offline,ledger:'other'},scoped)).status,400);
  assert.equal(writes,4);
  // Even if a user deletes the original expense, an old retry cannot recreate it.
  const original=state.transactions[before];
  const reLogin=await call('login',{key});
  cookie=reLogin.headers.get('set-cookie').split(';')[0];
  const removed=await fetch(base+'/api/transactions/'+original.id,{method:'DELETE',headers:{origin:base,cookie,'if-match':JSON.stringify(revision)}});
  assert.equal(removed.status,200);
  assert.equal((await call('expenses/sync',offline,scoped)).status,200);
  assert.equal(state.transactions.length,before+1);
  assert.equal(writes,5);
  // Offline alert sync: auth, idempotency, collisions, online-only guards, cross-device conflicts, batch confirm/undo.
  const alertId = result.id;
  const alertBase = { ledger: state.settings.createdAt, action: 'confirm', alertId, payload: { txType: 'expense', categoryId: 'groceries', description: 'Swiggy Instamart', amountPaise: 3000 } };
  assert.equal((await call('alerts/sync', { ...alertBase, id: randomUUID() })).status, 401);
  assert.equal((await call('alerts/sync', { ...alertBase, id: randomUUID() }, { 'x-expense-ticket': '0'.repeat(64) })).status, 401);
  assert.equal((await call('alerts/sync', { ...alertBase, id: randomUUID(), ledger: 'wrong' }, scoped)).status, 400);
  assert.equal((await call('alerts/sync', { ...alertBase, id: randomUUID(), payload: { ...alertBase.payload, salaryPeriod: '2026-12' } }, scoped)).status, 400);
  assert.equal((await call('alerts/sync', { ...alertBase, id: randomUUID(), payload: { reverseTransactionId: 'tx-1' } }, scoped)).status, 400);
  const confirmOpId = randomUUID();
  const txCountBeforeAlert = state.transactions.length;
  assert.equal((await call('alerts/sync', { ...alertBase, id: confirmOpId }, scoped)).status, 200);
  for (let i = 0; i < 2; i++) assert.deepEqual(await (await call('alerts/sync', { ...alertBase, id: confirmOpId }, scoped)).json(), { saved: confirmOpId });
  assert.equal(state.transactions.length, txCountBeforeAlert + 1);
  assert.equal(state.pendingAlerts.find(a => a.id === alertId).status, 'confirmed');
  assert.equal((await call('alerts/sync', { ...alertBase, id: confirmOpId, payload: { ...alertBase.payload, description: 'Tampered' } }, scoped)).status, 409);
  assert.equal((await call('alerts/sync', { ...alertBase, id: randomUUID() }, scoped)).status, 400);
  assert.equal((await call('alerts/sync', { ledger: state.settings.createdAt, action: 'dismiss', alertId, id: randomUUID() }, scoped)).status, 400);
  const undoOpId = randomUUID();
  assert.equal((await call('alerts/sync', { ledger: state.settings.createdAt, action: 'undo', alertId, id: undoOpId }, scoped)).status, 200);
  assert.deepEqual(await (await call('alerts/sync', { ledger: state.settings.createdAt, action: 'undo', alertId, id: undoOpId }, scoped)).json(), { saved: undoOpId });
  assert.equal(state.transactions.length, txCountBeforeAlert);
  assert.equal(state.pendingAlerts.find(a => a.id === alertId).status, 'pending');
  const dismissOpId = randomUUID();
  assert.equal((await call('alerts/sync', { ledger: state.settings.createdAt, action: 'dismiss', alertId, payload: { reason: 'Duplicate' }, id: dismissOpId }, scoped)).status, 200);
  assert.deepEqual(await (await call('alerts/sync', { ledger: state.settings.createdAt, action: 'dismiss', alertId, payload: { reason: 'Duplicate' }, id: dismissOpId }, scoped)).json(), { saved: dismissOpId });
  assert.equal(state.pendingAlerts.find(a => a.id === alertId).status, 'dismissed');
  assert.equal((await call('alerts/sync', { ledger: state.settings.createdAt, action: 'undo', alertId, id: randomUUID() }, scoped)).status, 200);
  assert.equal(state.pendingAlerts.find(a => a.id === alertId).status, 'pending');
  const batchConfirmId = randomUUID();
  assert.equal((await call('alerts/sync', { ledger: state.settings.createdAt, action: 'confirm-ready', alertIds: [alertId], id: batchConfirmId }, scoped)).status, 200);
  assert.equal(state.pendingAlerts.find(a => a.id === alertId).status, 'confirmed');
  const batchUndoId = randomUUID();
  assert.equal((await call('alerts/sync', { ledger: state.settings.createdAt, action: 'undo-batch', alertIds: [alertId], id: batchUndoId }, scoped)).status, 200);
  assert.equal(state.pendingAlerts.find(a => a.id === alertId).status, 'pending');
  assert.equal(state.transactions.length, txCountBeforeAlert);
  const stateAfterSync = await (await call('state')).json();
  assert.equal(stateAfterSync.state.alertActionReceipts, undefined);
  assert.equal(stateAfterSync.state.expenseReceipts, undefined);
  console.log('Passed expense & alert sync replay, collisions, online-only guards, cross-device conflicts, stale revisions and restricted background access.');
  console.log('Passed primary storage, login, export, stale writes, failure handling, logout and bank alerts.');
} finally {
  server.close();
}
