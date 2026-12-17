const http = require('http');
const https = require('https');
const axios = require('axios');
const mongoose = require('mongoose');
const xml2js = require('xml2js');
const TallyConfiguration = require('../models/TallyConfiguration');

const FALLBACK_TALLY_URL = process.env.TALLY_LIVE_URL || process.env.TALLY_URL || 'http://localhost:9000';

// Tally Prime's built-in HTTP server stalls on Node HTTP/1.1 keep-alive socket reuse
function createTallyHttpClient(tallyUrl, timeout = 25000) {
  return axios.create({
    baseURL: tallyUrl,
    timeout,
    headers: {
      'Content-Type': 'application/xml',
      Connection: 'close',
    },
    httpAgent: new http.Agent({ keepAlive: false }),
    httpsAgent: new https.Agent({ keepAlive: false }),
    responseType: 'text',
  });
}

function formatTallyError(tallyUrl, err) {
  if (err?.code === 'TALLY_COMPANY_MISMATCH') return err.message;
  if (err?.code === 'ECONNABORTED' || err?.code === 'ETIMEDOUT') {
    return `Tally at ${tallyUrl} timed out (${err.code}). Make sure Tally is on Gateway of Tally (not inside an Alteration/Voucher screen) and try again.`;
  }
  return `Cannot connect to Tally at ${tallyUrl} (${err?.code || err?.message || 'offline'})`;
}

// Lightweight 5s cache per companyId (invalidated immediately on save)
const CACHE_TTL_MS = 5000;
const configCache = new Map();

function sanitizeTallyXml(raw) {
  return String(raw || '')
    .replace(/&#([0-8]|1[1-2]|1[4-9]|2[0-9]|3[0-1]);/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;');
}

function textVal(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node).trim();
  if (typeof node === 'object' && node._ != null) return String(node._).trim();
  return '';
}

function normalizeUrl(url) {
  const cleaned = String(url || '').trim().replace(/\/+$/, '');
  return cleaned || FALLBACK_TALLY_URL;
}

function isValidHttpUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

// Convert Tally YYYYMMDD -> YYYY-MM-DD
function tallyDateToIso(str) {
  const s = String(str || '').trim();
  if (/^\d{8}$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  return '';
}

// Convert YYYY-MM-DD (or YYYYMMDD) -> Tally YYYYMMDD
function isoToTallyDate(str) {
  const s = String(str || '').trim();
  if (/^\d{8}$/.test(s)) return s;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}${m[2]}${m[3]}` : '';
}

// Compute standard 1-year financial period end from startingFrom (e.g. 2026-04-01 -> 2027-03-31)
function deriveFyEnd(isoStart, fallbackEndIso) {
  const m = String(isoStart || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return fallbackEndIso || '';
  const dt = new Date(Date.UTC(Number(m[1]) + 1, Number(m[2]) - 1, Number(m[3]) - 1));
  if (Number.isNaN(dt.getTime())) return fallbackEndIso || '';
  return dt.toISOString().slice(0, 10);
}

const COMPANIES_QUERY_XML = `
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>TallyConfigCompanies</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="TallyConfigCompanies" ISMODIFY="No">
            <TYPE>Company</TYPE>
            <FETCH>NAME, STARTINGFROM, BOOKSFROM, ENDINGAT, LASTVOUCHERDATE, GUID</FETCH>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>`;

async function testTallyConnection(rawUrl) {
  const tallyUrl = normalizeUrl(rawUrl);
  if (!isValidHttpUrl(tallyUrl)) {
    return {
      online: false,
      tallyUrl,
      latencyMs: 0,
      companies: [],
      error: 'Invalid URL. Use a valid http:// or https:// address (e.g. http://localhost:9000).',
    };
  }

  const started = Date.now();
  try {
    const client = createTallyHttpClient(tallyUrl, 8000);
    const res = await client.post('', COMPANIES_QUERY_XML);
    const latencyMs = Date.now() - started;
    const parser = new xml2js.Parser({ explicitArray: false, trim: true });
    const parsed = await parser.parseStringPromise(sanitizeTallyXml(res.data));
    const rawComp = parsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.COMPANY;
    const list = Array.isArray(rawComp) ? rawComp : rawComp ? [rawComp] : [];

    const companies = list
      .map((c) => {
        const name = (c?.$?.NAME || textVal(c?.NAME) || '').trim();
        const startingFrom = tallyDateToIso(textVal(c.STARTINGFROM));
        const booksFrom = tallyDateToIso(textVal(c.BOOKSFROM));
        const endingAt = tallyDateToIso(textVal(c.ENDINGAT));
        const lastVoucherDate = tallyDateToIso(textVal(c.LASTVOUCHERDATE));
        const suggestedPeriodFrom = startingFrom || booksFrom || '';
        const suggestedPeriodTo = deriveFyEnd(suggestedPeriodFrom, endingAt || lastVoucherDate);
        return {
          name,
          guid: textVal(c.GUID),
          startingFrom,
          booksFrom,
          endingAt,
          lastVoucherDate,
          suggestedPeriodFrom,
          suggestedPeriodTo,
        };
      })
      .filter((c) => c.name);

    return {
      online: true,
      tallyUrl,
      latencyMs,
      companies,
      error: null,
    };
  } catch (err) {
    return {
      online: false,
      tallyUrl,
      latencyMs: Date.now() - started,
      companies: [],
      error: formatTallyError(tallyUrl, err),
    };
  }
}

function invalidateTallyConfigCache(companyId) {
  if (companyId) configCache.delete(String(companyId));
  configCache.delete('__default__');
}

async function resolveTallyConfig(companyId = null) {
  const key = companyId ? String(companyId) : '__default__';
  const cached = configCache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.value;
  }

  let doc = null;
  if (mongoose.connection.readyState === 1) {
    try {
      if (companyId) {
        doc = await TallyConfiguration.findOne({ companyId, isActive: { $ne: false } }).lean();
      }
      if (!doc) {
        doc = await TallyConfiguration.findOne({ isActive: { $ne: false } }).sort({ updatedAt: -1 }).lean();
      }
    } catch {
      doc = null;
    }
  }

  const value = {
    isConfigured: Boolean(doc && doc.tallyUrl),
    tallyUrl: normalizeUrl(doc?.tallyUrl || FALLBACK_TALLY_URL),
    companyName: (doc?.companyName || '').trim(),
    companyGuid: (doc?.companyGuid || '').trim(),
    periodFrom: (doc?.periodFrom || '').trim(),
    periodTo: (doc?.periodTo || '').trim(),
    svFromDate: isoToTallyDate(doc?.periodFrom),
    svToDate: isoToTallyDate(doc?.periodTo),
    tallyGodownName: (doc?.tallyGodownName || '').trim(),
    tallyCgstLedgerName: (doc?.tallyCgstLedgerName || '').trim(),
    tallySgstLedgerName: (doc?.tallySgstLedgerName || '').trim(),
    tallyTransferVoucherType: (doc?.tallyTransferVoucherType || '').trim(),
    tallyDcFocVoucherType: (doc?.tallyDcFocVoucherType || '').trim(),
    tallySalesLedgerName: (doc?.tallySalesLedgerName || '').trim(),
  };

  configCache.set(key, { ts: Date.now(), value });
  return value;
}

function buildPeriodStaticVars(svFromDate, svToDate) {
  let xml = '';
  if (svFromDate) xml += `\n        <SVFROMDATE>${svFromDate}</SVFROMDATE>`;
  if (svToDate) xml += `\n        <SVTODATE>${svToDate}</SVTODATE>`;
  return xml;
}

module.exports = {
  FALLBACK_TALLY_URL,
  createTallyHttpClient,
  formatTallyError,
  normalizeUrl,
  isValidHttpUrl,
  tallyDateToIso,
  isoToTallyDate,
  testTallyConnection,
  resolveTallyConfig,
  invalidateTallyConfigCache,
  buildPeriodStaticVars,
};
