import {randomUUID} from 'node:crypto';
import {AppError} from './domain.js';

function conflict() {
  throw new AppError('STALE_LEDGER', 'Your ledger changed on another device. Reload and check the latest entries before trying again.', 409);
}

// One snapshot per request. Neither a failed write nor a concurrent request
// can replace the snapshot held by another handler.
export async function openLedger(database, {writing, expected, ingest}, validate) {
  let snapshot;
  try {
    snapshot = await database.read();
    if (!snapshot?.revision || !snapshot.state) throw Error();
    validate(structuredClone(snapshot.state));
  } catch {
    throw new AppError('LEDGER_UNAVAILABLE', 'Could not load the Neon ledger. No changes were made.', 503);
  }
  if (writing && !ingest && expected !== '"' + snapshot.revision + '"') conflict();
  return {
    get: () => snapshot.state,
    get revision() { return snapshot.revision; },
    async set(state) {
      if (!writing) throw Error('Read-only snapshot');
      const revision = randomUUID();
      const { _cloudSync, ...ledger } = state;
      validate(structuredClone(ledger));
      let saved;
      try {
        saved = await database.write({baseRevision:snapshot.revision, revision, state:ledger});
      } catch {
        throw new AppError('WRITE_UNCONFIRMED', 'Save could not be confirmed. Reload and check the ledger before retrying.', 503);
      }
      if (!saved) conflict();
      snapshot = {revision, state:ledger};
    }
  };
}
