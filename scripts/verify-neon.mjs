// Read-only cloud check. Never seed an empty database from an arbitrary local file.
import {readFileSync, writeFileSync} from 'node:fs';
import {neon} from '@neondatabase/serverless';
import {stateHash} from '../lib/cloud-sync.js';
import {clientState} from '../lib/domain.js';
import {replayBudgets} from '../lib/budget.js';

try {
  process.loadEnvFile('.env');
  const { _cloudSync: meta, ...local } = JSON.parse(readFileSync(process.env.DATA_FILE || 'data/store.json', 'utf8'));
  if (process.argv.includes('--backup')) {
    const path = 'data/pre-neon-' + Date.now() + '.json';
    writeFileSync(path, JSON.stringify(local), {mode: 0o600, flag: 'wx'});
    if (stateHash(JSON.parse(readFileSync(path))) !== stateHash(local)) throw Error();
    console.log('Verified local backup:', path);
  }
  const sql = neon(process.env.DATABASE_URL);
  const [row] = await sql`SELECT revision, payload FROM public.khaata_ledgers WHERE id = ${process.env.CLOUD_LEDGER_ID || 'personal'}`;
  if (!row || meta?.pending || stateHash(row.payload) !== stateHash(local)) {
    console.error('Ledger missing, pending or different. Stop the cutover and reconcile.');
    process.exitCode = 1;
  } else {
    const view = ledger => { replayBudgets(ledger); return stateHash(clientState(ledger)); };
    if (view(local) !== view(row.payload)) throw Error();
    console.log('Complete ledger and recalculated dashboard match Neon.');
  }
} catch (e) {
  console.error('Verification failed.',e.name, e.code || e.cause?.code || '');
  process.exitCode = 1;
}
