import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { AppError, isValidDate, todayString } from './domain.js';

const MAX_PDF_BYTES = 8 * 1024 * 1024; // 8 MB upload ceiling
const MAX_STREAM_INFLATE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_INFLATE_BYTES = 25 * 1024 * 1024;
const MAX_BF_RANGE = 4096;

const MONTHS = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

const DATE_ANCHOR_RE = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2}),\s*(\d{4})$/i;
const TIME_RE = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i;
const TYPE_RE = /^(DEBIT|CREDIT|FAILED|PENDING|DECLINED)$/i;
const AMOUNT_RE = /^(?:₹|Rs\.?|INR)\s*([0-9,]+(?:\.[0-9]{1,2})?)$/i;
const BARE_AMOUNT_RE = /^([0-9,]+(?:\.[0-9]{1,2})?)$/;
const FOOTER_RE = /^(?:Page\s+\d+\s+of\s+\d+|This\s+is\s+(?:a\s+system|an\s+automatically)\s+generated\s+statement|Disclaimer\s*:|of\s+any\s+errors\s+in\s+the\s+statement|terms-conditions\/|etc\.\s+through\s+SMS|the\s+recipient\s+specified|https:\/\/support\.phonepe\.com)/i;
const HEADER_RE = /^(?:Date|Transaction\s+Details|Type|Amount|Transaction\s+Statement\s+for\b)/i;
const EXTRA_META_RE = /^(?:AUTOPAY|.*Reference\s+ID\b.*|Bill\s+Number\b.*|Consumer\s+(?:No|Number)\b.*|Order\s+ID\b.*)$/i;

function cleanText(value, maxLen = 120) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function decodeUtf16Hex(hex) {
  const clean = hex.replace(/\s+/g, '');
  if (!clean) return '';
  if (clean.length <= 4) {
    const code = parseInt(clean, 16);
    return Number.isFinite(code) ? String.fromCodePoint(code) : '';
  }
  const bytes = Buffer.from(clean.length % 2 ? `0${clean}` : clean, 'hex');
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  }
  return out;
}

function parseToUnicodeCMap(text) {
  const map = new Map();
  let codeBytes = 2;

  const csMatch = text.match(/begincodespacerange([\s\S]*?)endcodespacerange/);
  if (csMatch) {
    const hexTokens = csMatch[1].match(/<([0-9A-Fa-f]+)>/g);
    if (hexTokens && hexTokens.length >= 1) {
      const hexLen = hexTokens[0].length - 2;
      if (hexLen === 2) codeBytes = 1;
      else if (hexLen === 4) codeBytes = 2;
    }
  }

  for (const m of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of m[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const src = parseInt(pair[1], 16);
      const dst = decodeUtf16Hex(pair[2]);
      if (Number.isFinite(src) && dst) map.set(src, dst);
    }
  }

  for (const m of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = m[1];
    const rangeRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:\[([\s\S]*?)\]|<([0-9A-Fa-f]+)>)/g;
    for (const r of body.matchAll(rangeRe)) {
      const start = parseInt(r[1], 16);
      const end = parseInt(r[2], 16);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > MAX_BF_RANGE) {
        continue;
      }
      if (r[3] !== undefined) {
        const items = [...r[3].matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) => x[1]);
        for (let i = 0; i <= end - start && i < items.length; i++) {
          const dst = decodeUtf16Hex(items[i]);
          if (dst) map.set(start + i, dst);
        }
      } else if (r[4] !== undefined) {
        const baseHex = r[4];
        if (baseHex.length <= 4) {
          const baseCode = parseInt(baseHex, 16);
          for (let i = 0; i <= end - start; i++) {
            map.set(start + i, String.fromCodePoint(baseCode + i));
          }
        } else {
          const prefix = baseHex.slice(0, -4);
          const tail = parseInt(baseHex.slice(-4), 16);
          for (let i = 0; i <= end - start; i++) {
            const dst = decodeUtf16Hex(prefix + (tail + i).toString(16).padStart(4, '0'));
            if (dst) map.set(start + i, dst);
          }
        }
      }
    }
  }

  return { map, codeBytes };
}

function decodeHexString(hex, cmap) {
  const clean = hex.replace(/\s+/g, '');
  if (!clean) return '';
  if (cmap && cmap.map.size > 0) {
    const step = cmap.codeBytes * 2;
    let out = '';
    for (let i = 0; i + step <= clean.length; i += step) {
      const code = parseInt(clean.slice(i, i + step), 16);
      const mapped = cmap.map.get(code);
      if (mapped !== undefined) out += mapped;
      else if (code >= 32 && code <= 126) out += String.fromCharCode(code);
    }
    return out;
  }
  const bytes = Buffer.from(clean.length % 2 ? `${clean}0` : clean, 'hex');
  return bytes.toString('latin1');
}

function decodeLiteralString(raw, cmap) {
  if (!raw) return '';
  if (cmap && cmap.map.size > 0 && cmap.codeBytes === 1) {
    let out = '';
    for (let i = 0; i < raw.length; i++) {
      const code = raw.charCodeAt(i);
      out += cmap.map.get(code) ?? (code >= 32 && code <= 126 ? raw[i] : '');
    }
    return out;
  }
  return raw;
}

function extractBalancedDict(str, startIdx) {
  if (str.slice(startIdx, startIdx + 2) !== '<<') return null;
  let depth = 0;
  let i = startIdx;
  let inLit = 0;
  while (i < str.length) {
    const ch = str[i];
    if (inLit > 0) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '(') inLit++;
      else if (ch === ')') inLit--;
      i++;
      continue;
    }
    if (ch === '(') {
      inLit = 1;
      i++;
      continue;
    }
    if (ch === '<' && str[i + 1] === '<') {
      depth++;
      i += 2;
      continue;
    }
    if (ch === '>' && str[i + 1] === '>') {
      depth--;
      i += 2;
      if (depth === 0) return str.slice(startIdx, i);
      continue;
    }
    i++;
  }
  return null;
}

function parsePdfObjects(pdfBuffer) {
  const latin = pdfBuffer.toString('latin1');
  if (!latin.slice(0, 1024).includes('%PDF-')) {
    throw new AppError('INVALID_PDF', 'Choose a valid PhonePe PDF statement.');
  }
  if (/\/Encrypt\s+(\d+\s+\d+\s+R|<<)/.test(latin)) {
    throw new AppError('ENCRYPTED_PDF', 'This PDF is password-protected. Download an unlocked PhonePe statement PDF.');
  }

  const objects = new Map();
  let totalInflated = 0;

  const inflateLimited = (rawBytes) => {
    const out = inflateSync(rawBytes, { maxOutputLength: MAX_STREAM_INFLATE_BYTES });
    totalInflated += out.length;
    if (totalInflated > MAX_TOTAL_INFLATE_BYTES) {
      throw new AppError('PDF_TOO_LARGE', 'This PDF statement is too large to process.');
    }
    return out;
  };

  const objStartRe = /(?:^|[\r\n])(\d+)\s+(\d+)\s+obj\b/g;
  const starts = [];
  let m;
  while ((m = objStartRe.exec(latin))) {
    starts.push({ id: Number(m[1]), bodyStart: m.index + m[0].length });
  }

  for (let idx = 0; idx < starts.length; idx++) {
    const { id, bodyStart } = starts[idx];
    const limit = idx + 1 < starts.length ? starts[idx + 1].bodyStart : latin.length;
    const endObjIdx = latin.indexOf('endobj', bodyStart);
    const bodyEnd = endObjIdx !== -1 && endObjIdx < limit ? endObjIdx : limit;
    const body = latin.slice(bodyStart, bodyEnd);

    const streamIdx = body.search(/\bstream\r?\n/);
    if (streamIdx === -1) {
      objects.set(id, { dict: body.trim(), rawStream: null, inflated: null });
      continue;
    }

    const dict = body.slice(0, streamIdx).trim();
    const afterStreamTag = body.indexOf('\n', streamIdx) + 1;
    let streamEnd = body.lastIndexOf('endstream');
    if (streamEnd < afterStreamTag) streamEnd = body.length;
    if (streamEnd > afterStreamTag && body[streamEnd - 1] === '\n') streamEnd--;
    if (streamEnd > afterStreamTag && body[streamEnd - 1] === '\r') streamEnd--;
    const rawStream = pdfBuffer.subarray(bodyStart + afterStreamTag, bodyStart + streamEnd);
    objects.set(id, { dict, rawStream, inflated: null });
  }

  const getStreamBuffer = (obj) => {
    if (!obj || !obj.rawStream) return null;
    if (obj.inflated) return obj.inflated;
    const hasFlate = /\/Filter\s*(?:\[\s*)?\/FlateDecode\b/.test(obj.dict);
    const hasOtherFilter = /\/Filter\s*(?:\[[^\]]*\/(?!FlateDecode)[A-Za-z0-9]+|\/(?!FlateDecode)[A-Za-z0-9]+)/.test(
      obj.dict
    );
    if (hasOtherFilter) return null;
    obj.inflated = hasFlate ? inflateLimited(obj.rawStream) : obj.rawStream;
    return obj.inflated;
  };

  // Unpack PDF 1.5+ ObjStm compressed objects if present.
  for (const obj of [...objects.values()]) {
    if (!/\/Type\s*\/ObjStm\b/.test(obj.dict)) continue;
    const nMatch = obj.dict.match(/\/N\s+(\d+)/);
    const firstMatch = obj.dict.match(/\/First\s+(\d+)/);
    if (!nMatch || !firstMatch) continue;
    const buf = getStreamBuffer(obj);
    if (!buf) continue;
    const count = Number(nMatch[1]);
    const first = Number(firstMatch[1]);
    const header = buf.subarray(0, first).toString('latin1').trim().split(/\s+/).map(Number);
    const data = buf.subarray(first).toString('latin1');
    for (let i = 0; i < count && i * 2 + 1 < header.length; i++) {
      const nestedId = header[i * 2];
      const offset = header[i * 2 + 1];
      const nextOffset = i + 1 < count && (i + 1) * 2 + 1 < header.length ? header[(i + 1) * 2 + 1] : data.length;
      if (!objects.has(nestedId)) {
        objects.set(nestedId, { dict: data.slice(offset, nextOffset).trim(), rawStream: null, inflated: null });
      }
    }
  }

  return { objects, getStreamBuffer };
}

function resolveRef(objects, text, key) {
  const re = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R\\b`);
  const m = text.match(re);
  return m ? Number(m[1]) : null;
}

function getInlineOrRefDict(objects, containerDict, key) {
  const refId = resolveRef(objects, containerDict, key);
  if (refId !== null) return objects.get(refId)?.dict ?? null;
  const idx = containerDict.search(new RegExp(`/${key}\\s*<<`));
  if (idx === -1) return null;
  const dictStart = containerDict.indexOf('<<', idx);
  return extractBalancedDict(containerDict, dictStart);
}

function collectPages(objects) {
  let pagesRootId = null;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      pagesRootId = resolveRef(objects, obj.dict, 'Pages');
      if (pagesRootId !== null) break;
    }
  }
  if (pagesRootId === null) {
    for (const [id, obj] of objects.entries()) {
      if (/\/Type\s*\/Pages\b/.test(obj.dict) && !/\/Parent\b/.test(obj.dict)) {
        pagesRootId = id;
        break;
      }
    }
  }

  const pages = [];
  const visited = new Set();

  const walk = (id, inheritedResources) => {
    if (visited.has(id)) return;
    visited.add(id);
    const obj = objects.get(id);
    if (!obj) return;
    const resources = getInlineOrRefDict(objects, obj.dict, 'Resources') ?? inheritedResources;
    if (/\/Type\s*\/Page\b(?!s)/.test(obj.dict)) {
      pages.push({ id, dict: obj.dict, resources });
      return;
    }
    const kidsMatch = obj.dict.match(/\/Kids\s*\[([\s\S]*?)\]/);
    if (!kidsMatch) return;
    for (const ref of kidsMatch[1].matchAll(/(\d+)\s+\d+\s+R\b/g)) {
      walk(Number(ref[1]), resources);
    }
  };

  if (pagesRootId !== null) walk(pagesRootId, null);
  return pages;
}

function buildFontCMapTable(objects, getStreamBuffer, resourcesDict, cmapCache) {
  const table = new Map();
  if (!resourcesDict) return table;
  const fontDict = getInlineOrRefDict(objects, resourcesDict, 'Font');
  if (!fontDict) return table;

  for (const m of fontDict.matchAll(/\/([A-Za-z0-9_+-]+)\s+(\d+)\s+\d+\s+R\b/g)) {
    const fontName = m[1];
    const fontObjId = Number(m[2]);
    if (cmapCache.has(fontObjId)) {
      table.set(fontName, cmapCache.get(fontObjId));
      continue;
    }
    const fontObj = objects.get(fontObjId);
    let cmap = null;
    if (fontObj) {
      const toUniId = resolveRef(objects, fontObj.dict, 'ToUnicode');
      if (toUniId !== null) {
        const streamBuf = getStreamBuffer(objects.get(toUniId));
        if (streamBuf) cmap = parseToUnicodeCMap(streamBuf.toString('latin1'));
      }
    }
    cmapCache.set(fontObjId, cmap);
    table.set(fontName, cmap);
  }
  return table;
}

function tokenizeContentStream(src) {
  const tokens = [];
  let i = 0;
  const len = src.length;
  while (i < len) {
    const ch = src[i];
    if (ch <= ' ') {
      i++;
      continue;
    }
    if (ch === '%') {
      while (i < len && src[i] !== '\n' && src[i] !== '\r') i++;
      continue;
    }
    if (ch === '(') {
      let depth = 1;
      let out = '';
      i++;
      while (i < len && depth > 0) {
        const c = src[i++];
        if (c === '\\') {
          if (i >= len) break;
          const esc = src[i++];
          if (esc === 'n') out += '\n';
          else if (esc === 'r') out += '\r';
          else if (esc === 't') out += '\t';
          else if (esc === 'b') out += '\b';
          else if (esc === 'f') out += '\f';
          else if (esc === '\r' && src[i] === '\n') i++;
          else if (esc === '\n' || esc === '\r') {
            // line continuation
          } else if (esc >= '0' && esc <= '7') {
            let oct = esc;
            for (let k = 0; k < 2 && i < len && src[i] >= '0' && src[i] <= '7'; k++) oct += src[i++];
            out += String.fromCharCode(parseInt(oct, 8) & 0xff);
          } else {
            out += esc;
          }
        } else if (c === '(') {
          depth++;
          out += c;
        } else if (c === ')') {
          depth--;
          if (depth > 0) out += c;
        } else {
          out += c;
        }
      }
      tokens.push({ type: 'str', value: out });
      continue;
    }
    if (ch === '<') {
      if (src[i + 1] === '<') {
        tokens.push({ type: 'op', value: '<<' });
        i += 2;
        continue;
      }
      const end = src.indexOf('>', i + 1);
      if (end === -1) break;
      tokens.push({ type: 'hex', value: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if (ch === '>' && src[i + 1] === '>') {
      tokens.push({ type: 'op', value: '>>' });
      i += 2;
      continue;
    }
    if (ch === '[' || ch === ']') {
      tokens.push({ type: 'delim', value: ch });
      i++;
      continue;
    }
    if (ch === '/') {
      i++;
      let name = '';
      while (i < len && src[i] > ' ' && !'()<>[]{}/%'.includes(src[i])) name += src[i++];
      tokens.push({ type: 'name', value: name });
      continue;
    }
    let word = '';
    while (i < len && src[i] > ' ' && !'()<>[]{}/%'.includes(src[i])) word += src[i++];
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      tokens.push({ type: 'num', value: Number(word) });
    } else if (word) {
      tokens.push({ type: 'op', value: word });
    }
  }
  return tokens;
}

function mulMatrix(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

function applyMatrix(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function extractPageBlocks(streamText, fontMaps) {
  const tokens = tokenizeContentStream(streamText);
  const blocks = [];
  const ctmStack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  let inText = false;
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = [1, 0, 0, 1, 0, 0];
  let leading = 0;
  let activeFont = null;
  let currentBlock = null;
  const operands = [];

  const flushBlock = () => {
    if (currentBlock && currentBlock.text.trim()) {
      blocks.push({
        x: currentBlock.x,
        y: currentBlock.y,
        text: cleanText(currentBlock.text, 300),
      });
    }
    currentBlock = null;
  };

  const emitText = (str) => {
    if (!str) return;
    const [px, py] = applyMatrix(ctm, tm[4], tm[5]);
    // Convert PDF coordinates to top-down y when page uses standard bottom-up coordinates.
    const y = py;
    if (!currentBlock) {
      currentBlock = { x: px, y, lastX: px, text: str };
      return;
    }
    if (Math.abs(y - currentBlock.y) > 2.5 || px < currentBlock.lastX - 20) {
      flushBlock();
      currentBlock = { x: px, y, lastX: px, text: str };
      return;
    }
    currentBlock.text += str;
    currentBlock.lastX = px;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type === 'delim' && tok.value === '[') {
      const arr = [];
      i++;
      while (i < tokens.length && !(tokens[i].type === 'delim' && tokens[i].value === ']')) {
        arr.push(tokens[i]);
        i++;
      }
      operands.push({ type: 'array', value: arr });
      continue;
    }
    if (tok.type !== 'op') {
      operands.push(tok);
      continue;
    }

    const op = tok.value;
    if (op === 'q') {
      ctmStack.push([...ctm]);
    } else if (op === 'Q') {
      if (ctmStack.length) ctm = ctmStack.pop();
    } else if (op === 'cm' && operands.length >= 6) {
      const nums = operands.slice(-6).map((o) => Number(o.value) || 0);
      ctm = mulMatrix(nums, ctm);
    } else if (op === 'BT') {
      flushBlock();
      inText = true;
      tm = [1, 0, 0, 1, 0, 0];
      tlm = [1, 0, 0, 1, 0, 0];
    } else if (op === 'ET') {
      flushBlock();
      inText = false;
    } else if (op === 'Tf' && operands.length >= 2) {
      const nameTok = operands[operands.length - 2];
      if (nameTok.type === 'name') activeFont = nameTok.value;
    } else if (op === 'TL' && operands.length >= 1) {
      leading = Number(operands[operands.length - 1].value) || 0;
    } else if (op === 'Tm' && operands.length >= 6) {
      const nums = operands.slice(-6).map((o) => Number(o.value) || 0);
      tm = [...nums];
      tlm = [...nums];
    } else if ((op === 'Td' || op === 'TD') && operands.length >= 2) {
      const tx = Number(operands[operands.length - 2].value) || 0;
      const ty = Number(operands[operands.length - 1].value) || 0;
      if (op === 'TD') leading = -ty;
      tlm = mulMatrix([1, 0, 0, 1, tx, ty], tlm);
      tm = [...tlm];
    } else if (op === 'T*') {
      tlm = mulMatrix([1, 0, 0, 1, 0, -leading], tlm);
      tm = [...tlm];
    } else if (inText && (op === 'Tj' || op === "'" || op === '"')) {
      if (op === "'" || op === '"') {
        tlm = mulMatrix([1, 0, 0, 1, 0, -leading], tlm);
        tm = [...tlm];
      }
      const strTok = operands[operands.length - 1];
      const cmap = activeFont ? fontMaps.get(activeFont) : null;
      if (strTok?.type === 'hex') emitText(decodeHexString(strTok.value, cmap));
      else if (strTok?.type === 'str') emitText(decodeLiteralString(strTok.value, cmap));
    } else if (inText && op === 'TJ' && operands.length >= 1) {
      const arrTok = operands[operands.length - 1];
      if (arrTok?.type === 'array') {
        const cmap = activeFont ? fontMaps.get(activeFont) : null;
        let joined = '';
        for (const item of arrTok.value) {
          if (item.type === 'hex') joined += decodeHexString(item.value, cmap);
          else if (item.type === 'str') joined += decodeLiteralString(item.value, cmap);
          else if (item.type === 'num' && item.value < -220) joined += ' ';
        }
        emitText(joined);
      }
    }
    operands.length = 0;
  }

  flushBlock();

  // Normalize bottom-up PDF coordinates (where top of page has larger y) to top-down.
  const topMarker =
    blocks.find((b) => /^Date$/i.test(b.text)) ||
    blocks.find((b) => b.x < 110 && DATE_ANCHOR_RE.test(b.text));
  const footer = blocks.find((b) => /^Page\s+\d+\s+of\s+\d+$/i.test(b.text));
  let isBottomUp = Boolean(topMarker && footer && topMarker.y > footer.y);
  if (!footer && topMarker) {
    const times = blocks.filter((b) => b.x < 110 && TIME_RE.test(b.text));
    if (times.length) {
      times.sort((a, b) => Math.abs(a.y - topMarker.y) - Math.abs(b.y - topMarker.y));
      if (times[0].y < topMarker.y) isBottomUp = true;
    }
  }
  if (isBottomUp) {
    for (const b of blocks) b.y = -b.y;
  }

  blocks.sort((a, b) => (Math.abs(a.y - b.y) <= 2.5 ? a.x - b.x : a.y - b.y));
  return blocks;
}

function toIsoDate(monStr, dayStr, yearStr) {
  const m = MONTHS[monStr.toLowerCase().slice(0, 3)];
  if (!m) return null;
  const iso = `${yearStr}-${m}-${String(Number(dayStr)).padStart(2, '0')}`;
  return isValidDate(iso) ? iso : null;
}

function toIstTimestamp(dateIso, timeText) {
  const m = timeText ? timeText.match(TIME_RE) : null;
  if (!m) return `${dateIso}T12:00:00+05:30`;
  let hour = Number(m[1]);
  const min = m[2];
  const ampm = m[3].toUpperCase();
  if (ampm === 'AM' && hour === 12) hour = 0;
  else if (ampm === 'PM' && hour !== 12) hour += 12;
  const iso = `${dateIso}T${String(hour).padStart(2, '0')}:${min}:00+05:30`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : `${dateIso}T12:00:00.000Z`;
}

function parseRowBlocks(pageNumber, anchor, rowBlocks) {
  const dm = anchor.text.match(DATE_ANCHOR_RE);
  const date = dm ? toIsoDate(dm[1], dm[2], dm[3]) : null;
  if (!date) return { ok: false, reason: 'invalid_date', raw: anchor.text };

  let timeText = null;
  let typeText = null;
  let amount = null;
  const detailLines = [];

  for (const b of rowBlocks) {
    if (b === anchor) continue;
    if (FOOTER_RE.test(b.text) || HEADER_RE.test(b.text)) continue;

    if (b.x < 110 && TIME_RE.test(b.text)) {
      timeText = b.text;
      continue;
    }
    if (b.x >= 330 && TYPE_RE.test(b.text)) {
      typeText = b.text.toUpperCase();
      continue;
    }
    if (b.x >= 400 && (AMOUNT_RE.test(b.text) || BARE_AMOUNT_RE.test(b.text))) {
      const am = b.text.match(AMOUNT_RE) || b.text.match(BARE_AMOUNT_RE);
      if (am) {
        const parsed = Number(am[1].replace(/,/g, ''));
        if (Number.isFinite(parsed) && parsed > 0) {
          amount = parsed;
          continue;
        }
      }
    }
    if (b.x >= 95 && b.x < 380) {
      detailLines.push(b.text);
    }
  }

  // Fallback scan if column X coordinates shifted in a future PhonePe PDF template.
  if (!typeText || amount === null) {
    for (const b of rowBlocks) {
      if (b === anchor) continue;
      if (!typeText && TYPE_RE.test(b.text)) typeText = b.text.toUpperCase();
      if (amount === null && AMOUNT_RE.test(b.text)) {
        const parsed = Number(b.text.match(AMOUNT_RE)[1].replace(/,/g, ''));
        if (Number.isFinite(parsed) && parsed > 0) amount = parsed;
      }
    }
  }

  if (typeText && ['FAILED', 'PENDING', 'DECLINED'].includes(typeText)) {
    return { ok: false, skippedFailed: true, date, raw: detailLines.join(' · ') };
  }
  if (!typeText || (typeText !== 'DEBIT' && typeText !== 'CREDIT')) {
    return { ok: false, reason: 'missing_type', date, raw: rowBlocks.map((b) => b.text).join(' | ') };
  }
  if (amount === null || !Number.isFinite(amount) || amount <= 0) {
    return { ok: false, reason: 'missing_amount', date, raw: rowBlocks.map((b) => b.text).join(' | ') };
  }

  const direction = typeText === 'DEBIT' ? 'out' : 'in';

  let transactionId = null;
  let reference = null;
  let accountTail = null;
  let accountLabel = null;
  const titleParts = [];
  let seenMeta = false;

  for (const line of detailLines) {
    const txMatch = line.match(/^Transaction\s+ID\s+([A-Za-z0-9_-]{6,64})$/i);
    if (txMatch) {
      transactionId = txMatch[1];
      seenMeta = true;
      continue;
    }
    const utrMatch = line.match(/^UTR\s*(?:No\.?)?\s*([A-Za-z0-9]{6,32})$/i);
    if (utrMatch) {
      reference = utrMatch[1];
      seenMeta = true;
      continue;
    }
    const acctMatch = line.match(/^(?:Paid\s+by|Credited\s+to|Debited\s+from)\s*(.*)$/i);
    if (acctMatch) {
      seenMeta = true;
      const rest = cleanText(acctMatch[1], 80);
      if (rest) {
        accountLabel = rest;
        const digits = rest.match(/(\d{4})\b/);
        if (digits) accountTail = digits[1];
      }
      continue;
    }
    if (seenMeta && !accountTail) {
      const tailOnly = line.match(/^[Xx*]{4,}(\d{4})$/);
      if (tailOnly) {
        accountTail = tailOnly[1];
        accountLabel = line;
        continue;
      }
    }
    if (EXTRA_META_RE.test(line)) {
      seenMeta = true;
      continue;
    }
    if (!seenMeta) {
      titleParts.push(line);
    }
  }

  const title = cleanText(titleParts.join(' '), 120) || (direction === 'in' ? 'PhonePe credit' : 'PhonePe debit');

  if (/\b(?:payment\s+failed|transaction\s+failed)\b/i.test(title) && !/\b(?:refund|reversal)\b/i.test(title)) {
    return { ok: false, skippedFailed: true, date, raw: title };
  }

  // Use the exact same externalId format (`cbi:${direction}:${utr}`) as CBI SMS
  // so PhonePe PDF imports cross-deduplicate and enrich CBI SMS alerts cleanly,
  // while Debit + Refund sharing the same UTR keep distinct externalIds!
  const externalId = reference
    ? `cbi:${direction}:${reference}`
    : transactionId
      ? `phonepe:${direction}:${transactionId}`
      : `phonepe:hash:${createHash('sha256')
          .update([accountTail || 'pp', direction, Math.round(amount * 100), date, timeText || '', title].join('|'))
          .digest('hex')
          .slice(0, 24)}`;

  const amountPaise = Math.round(amount * 100);
  const receivedAt = toIstTimestamp(date, timeText);

  return {
    ok: true,
    item: {
      pageNumber,
      date,
      timeText,
      receivedAt,
      direction,
      amount,
      amountPaise,
      description: title,
      transactionId,
      reference,
      externalId,
      accountTail,
      accountLabel,
      source: 'phonepe_pdf',
      rawSnippet: cleanText(
        [date, timeText, title, typeText, `₹${amount}`, reference ? `UTR ${reference}` : '', accountTail ? `XX${accountTail}` : '']
          .filter(Boolean)
          .join(' · '),
        220
      ),
    },
  };
}

export function parsePhonePePdf(pdfBuffer) {
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
    throw new AppError('INVALID_PDF', 'Upload a PhonePe PDF statement.');
  }
  if (pdfBuffer.length > MAX_PDF_BYTES) {
    throw new AppError('PDF_TOO_LARGE', 'PDF file must be 8 MB or smaller.', 413);
  }

  const { objects, getStreamBuffer } = parsePdfObjects(pdfBuffer);
  const pages = collectPages(objects);
  if (pages.length === 0) {
    throw new AppError('INVALID_PDF', 'Could not read any pages from this PDF.');
  }

  const cmapCache = new Map();
  const transactions = [];
  const unparsedRows = [];
  let skippedFailed = 0;
  let statementRange = null;
  let sawPhonePeMarker = false;

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx];
    const fontMaps = buildFontCMapTable(objects, getStreamBuffer, page.resources, cmapCache);

    const contentIds = [];
    const singleContent = resolveRef(objects, page.dict, 'Contents');
    if (singleContent !== null) {
      contentIds.push(singleContent);
    } else {
      const arrMatch = page.dict.match(/\/Contents\s*\[([\s\S]*?)\]/);
      if (arrMatch) {
        for (const r of arrMatch[1].matchAll(/(\d+)\s+\d+\s+R\b/g)) contentIds.push(Number(r[1]));
      }
    }

    const parts = [];
    for (const cid of contentIds) {
      const buf = getStreamBuffer(objects.get(cid));
      if (buf) parts.push(buf.toString('latin1'));
    }
    if (parts.length === 0) continue;

    const blocks = extractPageBlocks(parts.join('\n'), fontMaps);
    if (blocks.some((b) => /Transaction\s+Statement\s+for|support\.phonepe\.com|^UTR\s*No\./i.test(b.text))) {
      sawPhonePeMarker = true;
    }
    if (!statementRange) {
      const rangeBlock = blocks.find((b) =>
        /^\d{1,2}\s+[A-Za-z]{3},\s*\d{4}\s*-\s*\d{1,2}\s+[A-Za-z]{3},\s*\d{4}$/.test(b.text)
      );
      if (rangeBlock) statementRange = rangeBlock.text;
    }

    const anchors = blocks.filter((b) => b.x < 110 && DATE_ANCHOR_RE.test(b.text));
    const footerBlock = blocks.find((b) => /^Page\s+\d+\s+of\s+\d+$/i.test(b.text));
    const pageBottomY = footerBlock ? footerBlock.y - 4 : Infinity;

    for (let aIdx = 0; aIdx < anchors.length; aIdx++) {
      const anchor = anchors[aIdx];
      const topY = anchor.y - 6;
      const bottomY = aIdx + 1 < anchors.length ? anchors[aIdx + 1].y - 6 : pageBottomY;
      const rowBlocks = blocks.filter((b) => b.y >= topY && b.y < bottomY);
      const parsed = parseRowBlocks(pIdx + 1, anchor, rowBlocks);
      if (parsed.ok) {
        transactions.push(parsed.item);
      } else if (parsed.skippedFailed) {
        skippedFailed++;
      } else {
        unparsedRows.push({ pageNumber: pIdx + 1, reason: parsed.reason, raw: cleanText(parsed.raw, 160) });
      }
    }
  }

  if (!sawPhonePeMarker && transactions.length === 0) {
    throw new AppError(
      'UNRECOGNIZED_PDF',
      'This does not look like a PhonePe transaction statement PDF. Export it from PhonePe → History → Download Statement.'
    );
  }

  const today = todayString();
  const validTransactions = [];
  let skippedFuture = 0;
  for (const tx of transactions) {
    if (tx.date > today) skippedFuture++;
    else validTransactions.push(tx);
  }

  return {
    pageCount: pages.length,
    statementRange,
    transactions: validTransactions,
    skippedFailed,
    skippedFuture,
    unparsedRows,
  };
}
