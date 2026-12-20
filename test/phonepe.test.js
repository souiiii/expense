import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { createState } from '../lib/seed.js';
import { addTransaction, computeBankBalance, todayString } from '../lib/domain.js';
import {
  commitAlertBatch,
  confirmAlert,
  deriveAlerts,
  ingestAlert,
  previewStatementImport,
  undoAlert,
} from '../lib/alerts.js';
import { parsePhonePePdf } from '../lib/phonepe.js';

function buildSyntheticPhonePePdf(pagesBlocks) {
  // Build a valid PDF 1.4 with FlateDecode streams + Type0/ToUnicode CMap (exact PhonePe structure).
  const toHex2 = (str) =>
    [...str].map((ch) => ch.codePointAt(0).toString(16).padStart(4, '0')).join('');

  const cmapBody = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    '1 beginbfchar',
    '<20B9> <20B9>',
    'endbfchar',
    '1 beginbfrange',
    '<0020> <007E> <0020>',
    'endbfrange',
    'endcmap',
    'end',
    'end',
  ].join('\n');
  const cmapCompressed = deflateSync(Buffer.from(cmapBody, 'latin1'));

  const objs = [];
  const addObj = (dict, stream = null) => {
    const id = objs.length + 1;
    objs.push({ id, dict, stream });
    return id;
  };

  // Reserve 1=Catalog, 2=Pages, 3=Font, 4=ToUnicode
  objs.push(null, null, null, null);
  objs[3] = {
    id: 4,
    dict: `<</Length ${cmapCompressed.length} /Filter /FlateDecode>>`,
    stream: cmapCompressed,
  };
  objs[2] = {
    id: 3,
    dict: '<</Type /Font /Subtype /Type0 /BaseFont /TestFont /Encoding /Identity-H /ToUnicode 4 0 R>>',
    stream: null,
  };

  const pageIds = [];
  for (const blocks of pagesBlocks) {
    const lines = ['1 0 0 -1 0 842 cm'];
    for (const b of blocks) {
      lines.push('BT', '/F4 11 Tf', '1 0 0 -1 0 0 Tm', `${b.x} ${-b.y} Td <${toHex2(b.text)}> Tj`, 'ET');
    }
    const stream = deflateSync(Buffer.from(lines.join('\n'), 'latin1'));
    const contentId = addObj(`<</Length ${stream.length} /Filter /FlateDecode>>`, stream);
    const pageId = addObj(
      `<</Type /Page /Parent 2 0 R /Resources <</Font <</F4 3 0 R>>>> /Contents ${contentId} 0 R>>`
    );
    pageIds.push(pageId);
  }

  objs[1] = {
    id: 2,
    dict: `<</Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}]>>`,
    stream: null,
  };
  objs[0] = { id: 1, dict: '<</Type /Catalog /Pages 2 0 R>>', stream: null };

  const chunks = [Buffer.from('%PDF-1.4\n', 'latin1')];
  for (const obj of objs) {
    if (obj.stream) {
      chunks.push(
        Buffer.from(`${obj.id} 0 obj\n${obj.dict}\nstream\n`, 'latin1'),
        obj.stream,
        Buffer.from('\nendstream\nendobj\n', 'latin1')
      );
    } else {
      chunks.push(Buffer.from(`${obj.id} 0 obj\n${obj.dict}\nendobj\n`, 'latin1'));
    }
  }
  chunks.push(Buffer.from('%%EOF\n', 'latin1'));
  return Buffer.concat(chunks);
}

function rowBlocks(y, { date, time, title, txId, utr, acctLine, type, amount, extra }) {
  const out = [
    { x: 40, y, text: date },
    { x: 40, y: y + 14, text: time },
    { x: 124, y, text: title },
    { x: 410, y, text: type },
    { x: 495, y, text: amount },
    { x: 124, y: y + 14, text: `Transaction ID ${txId}` },
    { x: 124, y: y + 28, text: `UTR No. ${utr}` },
  ];
  let acctY = y + 42;
  if (extra) {
    out.push({ x: 124, y: acctY, text: extra });
    acctY += 14;
  }
  out.push({ x: 124, y: acctY, text: acctLine });
  return out;
}

test('parses multi-page PhonePe PDF with same-UTR debit/refund, recharges, other accounts, and failed rows', () => {
  const pdf = buildSyntheticPhonePePdf([
    [
      { x: 100, y: 35, text: 'Transaction Statement for 7209759788' },
      { x: 100, y: 52, text: '20 Nov, 2026 - 20 Dec, 2026' },
      { x: 40, y: 80, text: 'Date' },
      { x: 124, y: 80, text: 'Transaction Details' },
      { x: 410, y: 80, text: 'Type' },
      { x: 495, y: 80, text: 'Amount' },
      ...rowBlocks(110, {
        date: 'Dec 20, 2026',
        time: '03:19 PM',
        title: 'Paid to ZOMATO LTD',
        txId: 'T2612201519325992839355',
        utr: '636817599458',
        acctLine: 'Paid by XXXXXXXXXXXXX1694',
        type: 'DEBIT',
        amount: '₹212.66',
      }),
      ...rowBlocks(190, {
        date: 'Dec 18, 2026',
        time: '10:39 AM',
        title: 'Mobile recharged 7209759788',
        txId: 'NB26121810390247157992072',
        utr: '511680738544',
        extra: 'Airtel Prepaid Reference ID 1031690205',
        acctLine: 'Paid by XXXXXXXXXXXXX1694',
        type: 'DEBIT',
        amount: '₹49',
      }),
      ...rowBlocks(285, {
        date: 'Dec 17, 2026',
        time: '09:00 AM',
        title: 'Paid to SBI Shop',
        txId: 'T2612170900001111111111',
        utr: '999000111222',
        acctLine: 'Paid by XXXXXXXXXXXXX9999',
        type: 'DEBIT',
        amount: '₹500',
      }),
      ...rowBlocks(365, {
        date: 'Dec 16, 2026',
        time: '08:00 AM',
        title: 'Paid to Failed Merchant',
        txId: 'T2612160800001111111111',
        utr: '888000111222',
        acctLine: 'Paid by XXXXXXXXXXXXX1694',
        type: 'FAILED',
        amount: '₹99',
      }),
      { x: 260, y: 780, text: 'Page 1 of 2' },
    ],
    [
      ...rowBlocks(90, {
        date: 'Dec 15, 2026',
        time: '02:57 AM',
        title: 'Refund from ZOMATO',
        txId: 'T2612150257039504650759',
        utr: '167954937086',
        acctLine: 'Credited to XXXXXXXXXXXXX1694',
        type: 'CREDIT',
        amount: '₹337.94',
      }),
      ...rowBlocks(170, {
        date: 'Dec 12, 2026',
        time: '07:23 PM',
        title: 'Paid to ZOMATO',
        txId: 'T2612121923135157076635',
        utr: '167954937086',
        acctLine: 'Paid by XXXXXXXXXXXXX1694',
        type: 'DEBIT',
        amount: '₹337.94',
      }),
      ...rowBlocks(250, {
        date: 'Dec 05, 2026',
        time: '08:31 PM',
        title: 'Paid to Apratim',
        txId: 'T2612052031193466391711',
        utr: '518142276011',
        acctLine: 'Paid by XXXXXXXXXXXXX1694',
        type: 'DEBIT',
        amount: '₹165',
      }),
      ...rowBlocks(330, {
        date: 'Nov 25, 2026',
        time: '06:00 PM',
        title: 'Old Pre-Opening Expense',
        txId: 'T2611251800001111111111',
        utr: '111222333444',
        acctLine: 'Paid by XXXXXXXXXXXXX1694',
        type: 'DEBIT',
        amount: '₹1,250.50',
      }),
      { x: 260, y: 780, text: 'Page 2 of 2' },
    ],
  ]);

  const parsed = parsePhonePePdf(pdf);
  assert.equal(parsed.pageCount, 2);
  assert.equal(parsed.statementRange, '20 Nov, 2026 - 20 Dec, 2026');
  assert.equal(parsed.skippedFailed, 1);
  assert.equal(parsed.unparsedRows.length, 0);
  assert.equal(parsed.transactions.length, 7);

  const zomatoPair = parsed.transactions.filter((t) => t.reference === '167954937086');
  assert.equal(zomatoPair.length, 2);
  assert.notEqual(zomatoPair[0].externalId, zomatoPair[1].externalId);

  // Preview against a ledger with openingDate 2026-12-01, a waiting CBI SMS, and a manual entry
  const s = createState({ monthlyIncomePaise: 10000000, openingBalancePaise: 10000000, onboarded: true });
  s.settings.openingDate = '2026-12-01';

  // Generic CBI SMS arrived earlier for Apratim ₹165 (same UTR 518142276011!)
  const smsAlert = ingestAlert(s, {
    amount: 165,
    direction: 'out',
    description: 'UPI debit',
    date: '2026-12-05',
    externalId: 'cbi:out:518142276011',
    reference: '518142276011',
    accountTail: '1694',
    balance: 1697.14,
    source: 'sms',
  });
  assert.equal(smsAlert.duplicate, false);

  // Manual entry matching ZOMATO ₹212.66 on Dec 20
  addTransaction(s, {
    date: '2026-12-20',
    kind: 'expense',
    direction: 'out',
    categoryId: 'fun',
    amountPaise: 21266,
    description: 'Dinner order',
  });

  const bankBefore = computeBankBalance(s);
  const preview = previewStatementImport(s, parsed, { accountTail: '1694' });
  assert.equal(preview.counts.skippedOtherAccount, 1); // 9999 skipped
  assert.equal(preview.counts.skippedBeforeOpening, 1); // Nov 25 skipped
  assert.equal(preview.counts.enrichCount, 1); // Apratim enriches generic CBI SMS
  assert.equal(preview.counts.newCount, 4); // ZOMATO 212.66, Recharge 49, ZOMATO Refund 337.94, ZOMATO Debit 337.94

  // Manual duplicate starts UNCHECKED by default!
  const zomato212 = preview.candidates.find((c) => c.reference === '636817599458');
  assert.equal(zomato212.selectedByDefault, false);
  assert.equal(zomato212.possibleDuplicates.length, 1);

  // Refund suggests refund type
  const zomatoRefund = preview.candidates.find((c) => c.externalId === 'cbi:in:167954937086');
  assert.equal(zomatoRefund.suggestedType, 'refund');

  // Commit selected (enrichments + non-duplicate candidates)
  const toCommit = [...preview.enrichments, ...preview.candidates.filter((c) => c.selectedByDefault)];
  const result = commitAlertBatch(s, toCommit);
  assert.equal(result.enriched, 1);
  assert.equal(result.added, 3);
  assert.equal(result.duplicates, 0);

  // Zero balance mutation before confirm!
  assert.equal(computeBankBalance(s), bankBefore);

  // Generic CBI SMS alert was enriched in-place with PhonePe merchant name AND kept CBI balance!
  const derived = deriveAlerts(s);
  assert.equal(derived.pendingCount, 4);
  const enriched = derived.pending.find((a) => a.externalId === 'cbi:out:518142276011');
  assert.equal(enriched.description, 'Paid to Apratim');
  assert.equal(enriched.reportedBalancePaise, 169714);

  // Re-previewing the exact same PDF shows 0 enrichments and only the unchecked manual-dup candidate
  const secondPreview = previewStatementImport(s, parsed, { accountTail: '1694' });
  assert.equal(secondPreview.counts.alreadyPending, 4);
  assert.equal(secondPreview.counts.enrichCount, 0);
  assert.equal(secondPreview.counts.newCount, 1);

  // Confirming an imported PhonePe alert and undoing it reverts cleanly
  const rechargeAlert = derived.pending.find((a) => a.reference === '511680738544');
  confirmAlert(s, rechargeAlert.id, { txType: 'expense', categoryId: 'misc' });
  assert.equal(computeBankBalance(s), bankBefore - 4900);
  undoAlert(s, rechargeAlert.id);
  assert.equal(computeBankBalance(s), bankBefore);

  // Reverse enrichment: CBI SMS arriving AFTER PhonePe PDF enriches reportedBalancePaise without duplicating
  const lateSms = ingestAlert(s, {
    amount: 49,
    direction: 'out',
    description: 'UPI debit',
    date: '2026-12-18',
    externalId: 'cbi:out:511680738544',
    reference: '511680738544',
    balance: 1500.25,
    source: 'sms',
  });
  assert.equal(lateSms.enriched, true);
  assert.equal(deriveAlerts(s).pending.find((a) => a.reference === '511680738544').reportedBalancePaise, 150025);
});

test('rejects invalid, encrypted, non-PhonePe, and oversized PDFs cleanly', () => {
  assert.throws(() => parsePhonePePdf(Buffer.from('not a pdf')), { code: 'INVALID_PDF' });
  assert.throws(
    () => parsePhonePePdf(Buffer.from('%PDF-1.4\n1 0 obj << /Encrypt 2 0 R >> endobj\n%%EOF')),
    { code: 'ENCRYPTED_PDF' }
  );
  const nonPhonePe = buildSyntheticPhonePePdf([[{ x: 40, y: 80, text: 'Random Invoice Document' }]]);
  assert.throws(() => parsePhonePePdf(nonPhonePe), { code: 'UNRECOGNIZED_PDF' });
  assert.throws(() => parsePhonePePdf(Buffer.alloc(8 * 1024 * 1024 + 1)), { code: 'PDF_TOO_LARGE' });
});
