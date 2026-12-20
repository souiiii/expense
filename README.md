# Khaata

A personal expense tracker and salary budget. One tracked bank balance, virtual buckets, manual investment values, and no bank login. Use an existing Neon ledger as primary storage or run locally with a JSON file.

## Run

Requires Node 20.12 or newer.

```sh
npm install
npm start
```

Open **http://127.0.0.1:4321**. Restart the server after updating the application.

## First use

1. Enter your expected take-home salary and current bank balance.
2. Open **Monthly plan** and set your actual bills, savings, investments, and spending shares. The starting amounts are examples.
3. For bills already paid before your starting balance, open **Rules** and select **Already paid this month**.
4. Save the plan, then **Fund cycle**.

Setup does not divide your money automatically. Your opening balance already includes earlier activity; only log new transactions after that balance. The starting date prevents transactions from earlier dates being counted again. On the starting day, take care not to re-enter payments already included in the balance.

## Day to day

Open **Overview** to see the daily guide and days until payday. Use the question mark beside the guide to see the calculation. Use the date selector to see past balances or the next cycle’s reservations.

- Choose **Log expense**, enter the amount and description, then choose a bucket. The **+** on a spending bucket selects it for you. Open the date row to change the payment date or budget month.
- **Bills & goals** shows outstanding items first. Expand **All commitments** to review completed payments or filter by bucket type.
- **Wealth** shows savings, investment values and gains. Incomplete totals are marked as estimates.
- **Income:** choose **Salary received** once per pay cycle. Leave it off for a bonus, reimbursement or second instalment.
- **Fund cycle:** preview the resulting balances. If cash is short, fund essentials now and **Top up** when the rest arrives.
- **Move money:** relabel money between buckets or Unassigned. This does not change the bank total.
- **Check bank balance:** match your recorded balance to your bank. Identify the resulting correction as an expense, income, refund, or transfer when you know its cause.
- **Activity:** view transactions, funding and budget moves by budget cycle.

## Payday cycles

Set **Usual payday** in Monthly plan for the daily forecast. On payday, choose **Income → Salary received**, enter the actual deposit date and amount, and review funding. If the credit is already in Activity, edit it and choose **Salary received** there to avoid recording it twice. A balance correction can also be identified as salary. Keep ordinary income separate.

For a usual payday of 19, pay received on 17 January closes the December cycle on 16 January. Pay received on 22 January keeps it open through 21 January. The next estimate is 19 February in either case. When pay is late the daily guide pauses and shows remaining everyday money. Entering pay later moves ordinary purchases from the receipt date onward into the new cycle. Assigned bill instalments and manual cycle choices stay in place.

The cycle key is the month of the expected payday, even for a deposit across a month boundary. A usual payday of 31 falls on the last day of a short month. Changing the usual day affects future unfunded cycles. A salary entry sets a boundary, so the date and type are locked. You can edit its amount or description. To remove the latest receipt, undo its funding first if still available.

**Safe to spend** protects bills, goals, overdue amounts and future reservations. A January rent payment on 5 January belongs to the cycle that began on 19 December. That rent is reserved once. Scheduled bills use their calendar due dates. A missing due day defaults to the first for scheduling.

New budgets set up in the app use payday cycles. Existing calendar ledgers without the `paydayCycles` setting retain their original date boundaries and protection for upcoming bills.

The daily guide excludes planned-purchase buckets. Rollover spending buckets are excluded by default; change **Include in daily spending guide** in the bucket's Rules to override this. Their money remains available for the planned purchase.

## Funding and cycles

Partial funding follows the priority configured on each bucket type (1 first, 4 last), with an optional override in each bucket's Rules. Equal priorities follow the saved bucket order. The preview lists this order. New budgets save these priorities so later changes cannot rewrite their funding. Older snapshots without priority fields retain their original funding order.

A cycle has one saved plan and can receive multiple funding instalments. Top-ups fill the remaining plan without resetting spending or adding the monthly target twice. Changes to existing Plan rules affect subsequent funding months; a funded month keeps its saved rules. New bills are the exception: their first due month determines when the obligation starts. A new bill joins any affected current or next-month funded budget with zero funding, so its shortage is visible and Top up can fund it. Moving money into it also counts toward funding. To change an existing bill's current amount, use its Details.

You can fund **this cycle or the next one**. Advance funding stays reserved until you confirm receipt of that salary.

The transaction date records when cash moved. Khaata selects the corresponding budget cycle automatically. For an early or late payment, you can override the cycle by choosing its usual payday month. Activity still uses the actual payment date.

The accounting relationship is:

```text
Bank balance = current bucket balances + future reservations + unassigned money
```

Amounts are stored as integer paise. Money inputs accept exact rupees and paise.

## Bills and goals

- **Bills / loans:** record payments. Partial payments retain the outstanding amount; the settlement checkbox starts unchecked. Select **This bill is fully paid** explicitly to settle below the expected amount. A variable bill can cost less than its budget. Click its name to change the actual amount, due day through Plan, covered month, or paid status. Unpaid obligations remain visible, including months you did not fund.
- **Savings:** funding money held in your bank counts toward the monthly goal. New savings transfers increase the external savings balance; withdrawals decrease it. Details lets you check or correct that external balance with a dated adjustment. Moving it into spending reduces retained savings progress. A capped goal can show **Goal reached** without claiming a new contribution.
- **Investments:** reserved cash and investment market value are separate. Record contributions as **Money moved out**, genuine redemptions as **Withdrawal**, and failed payments using **Payment failed / returned** on the original entry.
- **Spending:** percentages split what remains after fixed goals. Positive leftovers carry only when Keep leftover is enabled; negative balances always carry. A maximum limits buildup.

The overspending notice shows when positive buckets are not fully backed by cash. Covering an overspend suggests unassigned or discretionary money first, and warns when a move reduces a bill or goal's reservation.

Bill Rules also support monthly, quarterly, yearly, and one-off payments, with first and optional last due months. The entered amount is the amount of each scheduled payment. Funding requests it in the due month; use a separate savings goal to build up cash beforehand. A finished EMI stops creating new obligations after its last due month, while any unpaid earlier instalments remain due.

Changing a type's accounting behavior is blocked once its buckets have financial history. Create a new type/bucket instead; existing entries and holdings retain their original meaning.

## Investment values

Open **Wealth** and choose **Update worth** beside a holding. Enter the current value and declare the opening history once:

- No holdings before Khaata: opening cost is zero.
- Existing holdings: enter the cost of the holdings you owned when you started.
- Unknown history: leave gain/loss hidden.

Gain/loss is current value plus recorded redemptions minus recorded successful contributions and opening cost. Returned failed payments do not count as contributions or redemptions. Values become stale after movements, edits, or deletions until updated. Each value has an as-of date; historical views use only valuations on or before month-end and show no value when one was never recorded. Portfolio totals explicitly identify incomplete values and partial known gains. Pausing or removing a cash-empty investment bucket keeps its holding visible. A bucket with pending cash cannot be removed until that money is moved. A paused holding still accepts withdrawals and returned payments; incoming money goes to Unassigned, and new contributions remain blocked.

This is a cash ledger with manual values, not a portfolio accounting system. It does not fetch prices, dividends, taxes or investment units.

## Corrections and history

New budgets save the rules needed to replay dated activity. Late entries and edits recalculate affected balances and surplus using those saved rules.

If a difference was already included by **Check bank balance**, classify that correction instead of entering the same movement again. You can classify part of a correction. Deleting a classified entry restores the unidentified correction and preserves the bank total.

**Older ledgers:** existing divisions without rule snapshots keep their exact effects. The app cannot reconstruct settings that were never stored. Entries before that history boundary require a correction dated today. Existing balances are preserved; there is no automatic reset.

## Compatibility with existing data

Existing bank and bucket balances are retained. New schedule fields default to monthly behavior, and existing investment values retain their original recording date. Earlier savings transfers are not added to the external balance again, because they may already be included in a manually entered external amount. Check that amount once in Savings Details; subsequent transfers and withdrawals update it automatically. Backups include schedules, saved priorities, external savings adjustments and dated valuations.

## Data and backups

In Neon primary mode, Settings shows that changes save directly to Neon. The local files below are **not updated**. Export a fresh backup periodically. In local and replica modes only:

- Current ledger: `data/store.json`.
- Previous file version: `data/store.json.bak`.
- Download and restore backups in **Settings → Backups & Balance Sync**. Restore replaces the current ledger after validation.
- If the main JSON file is damaged, startup attempts recovery from `.bak` and retains the damaged file as `.corrupt`.

The default loopback server is for use on your own laptop. Hosted deployments require a sign-in key and HTTPS. Separate bank accounts, credit cards and cash wallets are outside the current model.

## Optional alerts

The existing token-authenticated ingest endpoint remains available for local bank/UPI alert automation. Endpoint and token are under **Settings → Automatic bank / UPI alerts**. Bank connections are not required for normal use.

```sh
curl -X POST http://127.0.0.1:4321/api/ingest \
  -H 'content-type: application/json' \
  -H 'x-ingest-token: YOUR_TOKEN' \
  -d '{"amount":450.50,"direction":"out","description":"Groceries","externalId":"alert-123"}'
```

Amounts at this endpoint are rupees. Manual API endpoints use paise. An optional alert `balance` creates a reconciliation adjustment. Review unidentified corrections rather than treating a matched total as proof that every transaction is categorized correctly.

## Development

```sh
npm test          # money, history, syntax and persistence regression tests
npm run test:primary # test hosted API against a simulated Neon connection
npm run test:api  # API checks with a disposable ledger and temporary local port
npm run dev      # restart when server code changes
```

The API checks also execute view templates without a browser. This does not replace visual or native-browser validation.

- `lib/domain.js`: validation, commands, summaries and client state.
- `lib/budget.js`: dated budget replay and saved rules.
- `lib/store.js`: atomic JSON persistence and recovery.
- `lib/cloud-sync.js`: durable background sync and conflict protection.
- `lib/neon.js`: Neon PostgreSQL storage adapter.
- `lib/seed.js`: initial template and example data.
- `server.js`: local HTTP API.
- `public/`: buildless JavaScript and responsive CSS.

## Neon primary and hosted access

With DATABASE_URL configured, Khaata opens the existing CLOUD_LEDGER_ID directly.
After a successful read and validation, every API change must match the last ledger
revision seen by that device. An update that loses a race returns 409. Reload,
check for changes and reapply your edit if needed. If a save times out, check the
ledger before retrying. No offline queue runs in primary mode.

### Switch from background sync

1. Close editing tabs and wait for the previous server to report synced. In the
   repository run `node scripts/verify-neon.mjs --backup` with your original .env.
   Stop if the full ledger or recalculated view differs. Keep the private backup.
2. Stop the old replica server. Set KHAATA_STORAGE=neon and restart. Use the same
   database and ledger ID. Startup will fail for a missing or invalid ledger.
   No table, seed data, local state or empty ledger is written on startup.
3. Check `/api/sync` for primary=neon. Never restart an old replica as a fallback
   during outages. Retain the local file as a point-in-time recovery copy.

### Private deployment

Use the provided Dockerfile on a host with TLS termination and one running
instance. The image includes the web UI and Node backend. The provider must
preserve the public Host header, redirect HTTP to HTTPS and pass PORT.
Railway can use railway.json. The health path is /api/health. Keep the hostname
private until the signed-out and signed-in tests below pass.

- Run `node scripts/create-key.mjs` on your own computer. Save the private key
  file in your password manager. Configure only the printed KHAATA_KEY_HASH on
  the host. Never commit keys, the .env file or ledger backups.
- Provide DATABASE_URL through the host secret manager and CLOUD_LEDGER_ID
  matching the verified ledger. The Dockerfile sets HOST=0.0.0.0 and
  KHAATA_STORAGE=neon. Server calendar calculations default to Asia/Kolkata.
- Open the HTTPS URL. Check /api/state and /api/export reject signed-out
  requests. Sign in, verify the export against your backup, and use the same
  URL on both devices. Sign out in Settings. Sessions expire after seven days
  or on process restart. Rotate a lost key by replacing the hash and restarting.
- Webhook forwarders must use the x-ingest-token header or bearer token.
  The reply contains an ID and duplicate status, never the ledger. Use a
  stable externalId for delivery retries. Use the hosted URL for forwarders.

## Legacy background sync (KHAATA_STORAGE=replica only)

Use this local mode to bootstrap a new empty Neon database or to complete an
existing migration. Never run it alongside a live primary deployment.


The app continues to read and save locally. Cloud requests never sit in the path
of opening the app or recording a transaction. The UI, API responses, paise
amounts, budgeting rules and calculations stay the same.

1. Create a Neon project and copy its PostgreSQL connection string from **Connect**.
2. Copy `.env.example` to `.env` in this repository.
3. Set `DATABASE_URL` in `.env` to that connection string. Keep it private;
   `.env` is ignored by Git and is never served to the browser.
4. Set KHAATA_STORAGE=replica, run `npm install`, then restart with `npm start`.

The backend creates `public.khaata_ledgers` automatically. Each ledger is stored
as one JSONB document so existing history and domain rules are preserved exactly.
An empty cloud ledger receives your existing local data on its first sync; no
reset or manual re-entry is needed. Leave `CLOUD_LEDGER_ID=personal` stable.
Different IDs select separate ledgers in the same database.

Each local save queues a background upload after 250 milliseconds. Multiple
nearby saves are combined. The saved `_cloudSync` bookkeeping inside
`data/store.json` records the last cloud revision and any in-flight snapshot;
it is excluded from domain state and downloaded backups. Changes survive
connection failures and restarts, including an upload whose response was lost.
Only one sync request sequence runs at a time.

The backend also checks for cloud updates/retries every 60 seconds while it is
running. Set `CLOUD_SYNC_INTERVAL_MS` to change that interval. Frequent checks
can keep Neon compute awake and consume its free compute allowance; use a
longer interval if needed. New local saves still trigger a prompt sync.

Inspect sync without changing the UI:

```sh
curl http://127.0.0.1:4321/api/sync
```

The response reports `enabled`, `state` (`pending`, `syncing`, `synced`,
`offline`, or `conflict`), `pending`, `lastSyncedAt`, and a sanitized `error`.
With no `DATABASE_URL`, sync is disabled and the app runs locally as before.
Cloud failures are reported in the server terminal; local saves keep working.

Cloud changes replace the local copy only when it has no unsynced edits, or
when a newly created, untouched installation is loading its ledger for the
first time. Downloads pass the existing backup and budget validation first.
Writes use atomic revision checks. Divergent edits are never automatically
merged or resolved by timestamps.

### Cloud recovery

If `/api/sync` reports `conflict`, both ledgers remain intact and automatic
uploads pause until the conflict is resolved. Stop the backend and preserve
`data/store.json` and `data/store.json.bak` before recovery.

- **Use the cloud copy:** start with a new local file, for example
  `DATA_FILE=data/cloud-recovery.json npm start`. The existing local file stays
  intact. The untouched new file downloads the cloud ledger in the background;
  wait for `/api/sync` to report `synced` before editing. Keep using that
  `DATA_FILE` afterward. Reload the page after the initial download.
- **Use the local copy:** keep your original local file and select a new unused
  `CLOUD_LEDGER_ID` in `.env`, such as `personal-recovered-1`, then restart.
  This uploads the local copy into a separate row without overwriting the
  conflicting cloud copy. Keep the new ID afterward.
- **Keep changes from both:** preserve both copies and review their JSON
  backups before combining anything. There is no automatic financial-history
  merge.

Cloud sync is a second copy, not versioned backup history: intentional deletes,
reset and restore also sync. Continue downloading backups. Only the backend
holds database credentials. Your computer must remain on to use the app from
your phone or sync to Neon; this does not add browser-offline support or a
hosted backend. Keep the server local as described above.

### Cash limit and overflow

In **Monthly plan → Leftovers**, select a rollover savings bucket such as Emergency. Set its bank cash limit and choose where the rest should go. Choose a new investment or savings bucket, reuse an uncapped rollover bucket with a zero monthly target, or leave overflow unassigned. Name the bucket and customize the display label independently.

The rule applies when fully funding a new cycle, including a final top-up. A funded cycle keeps its saved rules. If your current reserve is already above the new limit, use **Move excess** on Overview to review the move. External savings do not count toward the bank cash limit.

Overview and Wealth show the destination's available bank cash. **Record transfer** after money leaves the bank, or **Move instead** to use the money elsewhere. Khaata never places orders or moves money at your bank. After recording an investment withdrawal, choose where to assign the proceeds or cancel the move to leave them in the investment bucket.
