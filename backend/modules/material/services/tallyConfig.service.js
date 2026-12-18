const http = require('http');
const https = require('https');
const axios = require('axios');
const xml2js = require('xml2js');
const mongoose = require('mongoose');
const { isTallyAgentOnline, sendXmlViaTallyAgent } = require('./tallyBridge.service');

const DEFAULT_TALLY_URL = 'http://localhost:9000';
const DEFAULT_STORE_GODOWN = 'GOKUL SHIRGAON';

// Lightweight per-company StoreConfiguration cache (10s TTL; bypassed in test env)
const storeConfigCache = new Map();
const STORE_CONFIG_TTL_MS = 10000;

// Master list caches (Godowns & StockItems) to prevent hammering Tally on every voucher (5m TTL; bypassed in test env)
const godownsCache = new Map();
const stockItemsCache = new Map();
const MASTER_CACHE_TTL_MS = 5 * 60 * 1000;

// Shared non-keep-alive agents: TallyPrime's embedded HTTP server stalls/leaks on Node HTTP/1.1 keep-alive reuse
const tallyHttpAgent = new http.Agent({ keepAlive: false });
const tallyHttpsAgent = new https.Agent({ keepAlive: false });

// Strict per-Tally-URL FIFO serial queue (concurrency = 1) to protect TallyPrime's single-threaded engine from MAV crashes
const tallySerialQueues = new Map();

const enqueueTallyTask = (queueKey, taskFn) => {
  const prev = tallySerialQueues.get(queueKey) || Promise.resolve();
  const next = prev.then(taskFn, taskFn);
  const tail = next.then(
    () => {
      if (tallySerialQueues.get(queueKey) === tail) tallySerialQueues.delete(queueKey);
    },
    () => {
      if (tallySerialQueues.get(queueKey) === tail) tallySerialQueues.delete(queueKey);
    }
  );
  tallySerialQueues.set(queueKey, tail);
  return next;
};

/**
 * Single safe transport for ALL TallyPrime XML calls:
 * - Enforces concurrency = 1 per tallyUrl (FIFO serial queue)
 * - Forces Connection: close & keepAlive: false
 * - Uses Local Windows WebSocket Bridge Agent when online, otherwise Direct HTTP
 */
const postTallyXml = async (rawTallyUrl, xmlPayload, options = {}) => {
  const tallyUrl = normalizeTallyUrl(rawTallyUrl) || normalizeTallyUrl(process.env.TALLY_LIVE_URL) || DEFAULT_TALLY_URL;
  const isTest = process.env.NODE_ENV === 'test';
  const requestedTimeout = Number(options.timeout) || 12000;
  // Never inflate fast helper timeouts or exceed 18s per Tally HTTP call (keeps every workflow well under the 25s limit)
  const effectiveTimeout = isTest ? requestedTimeout : Math.min(Math.max(requestedTimeout, 2500), 18000);
  const contentType = options.contentType || 'application/xml; charset=utf-8';
  const companyId = options.companyId || null;

  return enqueueTallyTask(tallyUrl, async () => {
    if (companyId && isTallyAgentOnline(companyId)) {
      const bridgeData = await sendXmlViaTallyAgent(companyId, xmlPayload, {
        tallyUrl,
        timeoutMs: effectiveTimeout,
      });
      return { data: bridgeData, status: 200, viaBridge: true };
    }

    const controller = new AbortController();
    const hardTimer = setTimeout(() => controller.abort(), effectiveTimeout + 500);
    try {
      return await axios.post(tallyUrl, xmlPayload, {
        headers: {
          'Content-Type': contentType,
          Connection: 'close',
        },
        httpAgent: tallyHttpAgent,
        httpsAgent: tallyHttpsAgent,
        timeout: effectiveTimeout,
        signal: controller.signal,
        responseType: 'text',
      });
    } finally {
      clearTimeout(hardTimer);
    }
  });
};

const recordCachedTallyGodown = (rawTallyUrl, companyName, godownName) => {
  if (!godownName || process.env.NODE_ENV === 'test') return;
  const tallyUrl = normalizeTallyUrl(rawTallyUrl) || DEFAULT_TALLY_URL;
  const key = `${tallyUrl}::${String(companyName || '').trim().toLowerCase()}`;
  const entry = godownsCache.get(key);
  if (entry && Array.isArray(entry.data)) {
    const clean = String(godownName).trim();
    if (clean && !entry.data.some((g) => g.toLowerCase() === clean.toLowerCase())) {
      entry.data.push(clean);
    }
  }
};

const IST_WINDOW_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const getTallyDateWindow = (voucherDate = new Date(), daysPad = 2) => {
  const base = voucherDate instanceof Date && !Number.isNaN(voucherDate.getTime())
    ? new Date(voucherDate.getTime())
    : new Date();
  const fmt = (d) => IST_WINDOW_FORMATTER.format(d).replace(/-/g, '');
  const msPerDay = 24 * 60 * 60 * 1000;
  const from = new Date(base.getTime() - daysPad * msPerDay);
  const to = new Date(base.getTime() + daysPad * msPerDay);
  return { svFromDate: fmt(from), svToDate: fmt(to) };
};

const escapeXml = (str) =>
  String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const cleanTallyXml = (xmlInput) => {
  if (typeof xmlInput !== 'string') {
    if (Buffer.isBuffer(xmlInput)) {
      xmlInput = xmlInput.toString('utf8');
    } else {
      xmlInput = String(xmlInput || '');
    }
  }
  return xmlInput
    .replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/gi, '&amp;')
    .replace(/&nbsp;/gi, ' ');
};

const normalizeTallyUrl = (rawUrl) => {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withProto.replace(/\/+$/, '');
};

const extractText = (val) => {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number') return String(val).trim();
  if (typeof val === 'object') {
    if (val._ !== undefined) return String(val._).trim();
    if (val.$ && val.$.NAME) return String(val.$.NAME).trim();
  }
  return '';
};

const ACTIVE_COMPANIES_XML = `
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>ActiveCompanies</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="ActiveCompanies" ISINITIALIZE="Yes">
            <TYPE>Company</TYPE>
            <FETCH>Name</FETCH>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>`;

/**
 * Extract all open company names from a Tally ActiveCompanies XML response.
 * Properly handles both single-company objects and multi-company arrays.
 */
const extractActiveCompaniesFromXml = async (xmlData) => {
  const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false, strict: false });
  const parsed = await parser.parseStringPromise(cleanTallyXml(xmlData));
  const raw = parsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.COMPANY;
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const names = [];
  for (const comp of list) {
    if (!comp) continue;
    let name = '';
    if (typeof comp === 'string') {
      name = comp.trim();
    } else if (typeof comp === 'object') {
      name = extractText(comp.NAME) || (comp.$ && comp.$.NAME ? String(comp.$.NAME).trim() : '');
    }
    if (name && !names.includes(name)) {
      names.push(name);
    }
  }
  return names;
};

/**
 * Query Tally Prime for all currently open/loaded companies at a given URL.
 */
const fetchTallyOpenCompanies = async (rawTallyUrl, timeoutMs = 8000) => {
  const tallyUrl = normalizeTallyUrl(rawTallyUrl) || normalizeTallyUrl(process.env.TALLY_LIVE_URL) || DEFAULT_TALLY_URL;
  try {
    const response = await postTallyXml(tallyUrl, ACTIVE_COMPANIES_XML, {
      contentType: 'text/xml',
      timeout: timeoutMs,
    });
    const companies = await extractActiveCompaniesFromXml(response.data);
    return {
      success: true,
      online: true,
      tallyUrl,
      companies,
      message: companies.length > 0
        ? `Connected to Tally Prime (${companies.length} open ${companies.length === 1 ? 'company' : 'companies'}).`
        : 'Connected to Tally Prime, but no company is currently open.',
    };
  } catch (err) {
    return {
      success: false,
      online: false,
      tallyUrl,
      companies: [],
      message: `Unable to reach Tally Prime at ${tallyUrl}: ${err.message}`,
    };
  }
};

/**
 * Query Tally Prime for all godowns inside a specific company.
 */
const fetchTallyGodowns = async (rawTallyUrl, companyName = '', timeoutMs = 6000, { forceRefresh = false } = {}) => {
  const tallyUrl = normalizeTallyUrl(rawTallyUrl) || normalizeTallyUrl(process.env.TALLY_LIVE_URL) || DEFAULT_TALLY_URL;
  const cacheKey = `${tallyUrl}::${String(companyName || '').trim().toLowerCase()}`;
  const bypassCache = forceRefresh || process.env.NODE_ENV === 'test';
  if (!bypassCache) {
    const cached = godownsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return [...cached.data];
    }
  }
  const svCompanyTag = companyName
    ? `\n            <SVCURRENTCOMPANY>${escapeXml(companyName.trim())}</SVCURRENTCOMPANY>`
    : '';
  const queryXml = `
    <ENVELOPE>
      <HEADER>
        <VERSION>1</VERSION>
        <TALLYREQUEST>Export</TALLYREQUEST>
        <TYPE>Collection</TYPE>
        <ID>GodownsCollection</ID>
      </HEADER>
      <BODY>
        <DESC>
          <STATICVARIABLES>${svCompanyTag}
            <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
          </STATICVARIABLES>
          <TDL>
            <TDLMESSAGE>
              <COLLECTION NAME="GodownsCollection" ISINITIALIZE="Yes">
                <TYPE>Godown</TYPE>
                <FETCH>Name</FETCH>
              </COLLECTION>
            </TDLMESSAGE>
          </TDL>
        </DESC>
      </BODY>
    </ENVELOPE>`;

  const res = await postTallyXml(tallyUrl, queryXml, {
    contentType: 'text/xml',
    timeout: timeoutMs,
  });
  const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false, strict: false });
  const parsed = await parser.parseStringPromise(cleanTallyXml(res.data));
  const rawGodowns = parsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.GODOWN || [];
  const list = Array.isArray(rawGodowns) ? rawGodowns : (rawGodowns ? [rawGodowns] : []);
  const names = list
    .map((g) => (g && g.$ && g.$.NAME) || extractText(g?.NAME) || '')
    .map((n) => n.trim())
    .filter(Boolean);
  const uniqueNames = [...new Set(names)];
  if (!bypassCache) {
    godownsCache.set(cacheKey, { data: uniqueNames, expiresAt: Date.now() + MASTER_CACHE_TTL_MS });
  }
  return [...uniqueNames];
};

/**
 * Query Tally Prime for all Voucher Types inside a specific company.
 */
const fetchTallyVoucherTypes = async (rawTallyUrl, companyName = '', timeoutMs = 3500) => {
  const tallyUrl = normalizeTallyUrl(rawTallyUrl) || normalizeTallyUrl(process.env.TALLY_LIVE_URL) || DEFAULT_TALLY_URL;
  const svCompanyTag = companyName
    ? `\n            <SVCURRENTCOMPANY>${escapeXml(companyName.trim())}</SVCURRENTCOMPANY>`
    : '';
  const queryXml = `
    <ENVELOPE>
      <HEADER>
        <VERSION>1</VERSION>
        <TALLYREQUEST>Export</TALLYREQUEST>
        <TYPE>Collection</TYPE>
        <ID>VoucherTypesCollection</ID>
      </HEADER>
      <BODY>
        <DESC>
          <STATICVARIABLES>${svCompanyTag}
            <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
          </STATICVARIABLES>
          <TDL>
            <TDLMESSAGE>
              <COLLECTION NAME="VoucherTypesCollection" ISINITIALIZE="Yes">
                <TYPE>VoucherType</TYPE>
                <FETCH>Name, Parent</FETCH>
              </COLLECTION>
            </TDLMESSAGE>
          </TDL>
        </DESC>
      </BODY>
    </ENVELOPE>`;

  const res = await postTallyXml(tallyUrl, queryXml, {
    contentType: 'text/xml',
    timeout: timeoutMs,
  });
  const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false, strict: false });
  const parsed = await parser.parseStringPromise(cleanTallyXml(res.data));
  const rawTypes = parsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.VOUCHERTYPE || [];
  const list = Array.isArray(rawTypes) ? rawTypes : (rawTypes ? [rawTypes] : []);
  const names = list
    .map((v) => (v && v.$ && v.$.NAME) || extractText(v?.NAME) || '')
    .map((n) => n.trim())
    .filter(Boolean);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
};

/**
 * Query Tally Prime for all Sales Accounts ledgers inside a specific company.
 */
const fetchTallySalesLedgers = async (rawTallyUrl, companyName = '', timeoutMs = 4000) => {
  const tallyUrl = normalizeTallyUrl(rawTallyUrl) || normalizeTallyUrl(process.env.TALLY_LIVE_URL) || DEFAULT_TALLY_URL;
  const svCompanyTag = companyName
    ? `\n            <SVCURRENTCOMPANY>${escapeXml(companyName.trim())}</SVCURRENTCOMPANY>`
    : '';
  const queryXml = `
    <ENVELOPE>
      <HEADER>
        <VERSION>1</VERSION>
        <TALLYREQUEST>Export</TALLYREQUEST>
        <TYPE>Collection</TYPE>
        <ID>SalesLedgersCollection</ID>
      </HEADER>
      <BODY>
        <DESC>
          <STATICVARIABLES>${svCompanyTag}
            <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
          </STATICVARIABLES>
          <TDL>
            <TDLMESSAGE>
              <COLLECTION NAME="SalesLedgersCollection" ISINITIALIZE="Yes">
                <TYPE>Ledger</TYPE>
                <FETCH>Name, Parent</FETCH>
              </COLLECTION>
            </TDLMESSAGE>
          </TDL>
        </DESC>
      </BODY>
    </ENVELOPE>`;

  const res = await postTallyXml(tallyUrl, queryXml, {
    contentType: 'text/xml',
    timeout: timeoutMs,
  });
  const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false, strict: false });
  const parsed = await parser.parseStringPromise(cleanTallyXml(res.data));
  const rawLedgers = parsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.LEDGER || [];
  const list = Array.isArray(rawLedgers) ? rawLedgers : (rawLedgers ? [rawLedgers] : []);

  const salesLedgers = [];
  for (const l of list) {
    const name = ((l && l.$ && l.$.NAME) || extractText(l?.NAME) || '').trim();
    const parent = extractText(l?.PARENT).toLowerCase();
    if (name && parent.includes('sales')) {
      salesLedgers.push(name);
    }
  }
  return [...new Set(salesLedgers)].sort((a, b) => a.localeCompare(b));
};

/**
 * Query Tally Prime for all stock items (Name + BaseUnits) inside a specific company.
 */
const fetchTallyStockItems = async (rawTallyUrl, companyName, timeoutMs = 6000, { forceRefresh = false } = {}) => {
  const tallyUrl = normalizeTallyUrl(rawTallyUrl) || normalizeTallyUrl(process.env.TALLY_LIVE_URL) || DEFAULT_TALLY_URL;
  const cacheKey = `${tallyUrl}::${String(companyName || '').trim().toLowerCase()}`;
  const bypassCache = forceRefresh || process.env.NODE_ENV === 'test';
  if (!bypassCache) {
    const cached = stockItemsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data.map((i) => ({ ...i }));
    }
  }
  const svCompanyTag = companyName
    ? `\n            <SVCURRENTCOMPANY>${escapeXml(companyName.trim())}</SVCURRENTCOMPANY>`
    : '';
  const xmlPayload = `
    <ENVELOPE>
      <HEADER>
        <VERSION>1</VERSION>
        <TALLYREQUEST>Export</TALLYREQUEST>
        <TYPE>Collection</TYPE>
        <ID>StockItemsCollection</ID>
      </HEADER>
      <BODY>
        <DESC>
          <STATICVARIABLES>${svCompanyTag}
            <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
          </STATICVARIABLES>
          <TDL>
            <TDLMESSAGE>
              <COLLECTION NAME="StockItemsCollection" ISINITIALIZE="Yes">
                <TYPE>StockItem</TYPE>
                <FETCH>Name, BaseUnits</FETCH>
              </COLLECTION>
            </TDLMESSAGE>
          </TDL>
        </DESC>
      </BODY>
    </ENVELOPE>`;

  const response = await postTallyXml(tallyUrl, xmlPayload, {
    contentType: 'application/xml',
    timeout: timeoutMs,
  });
  const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false, strict: false });
  const parsedData = await parser.parseStringPromise(cleanTallyXml(response.data));
  const rawItems = parsedData?.ENVELOPE?.BODY?.DATA?.COLLECTION?.STOCKITEM || [];
  const stockItems = Array.isArray(rawItems) ? rawItems : (rawItems ? [rawItems] : []);

  const mapped = stockItems
    .map((item) => {
      const name = (item?.$?.NAME && String(item.$.NAME).trim()) || extractText(item?.NAME);
      let unit = extractText(item?.BASEUNITS) || 'pcs';
      if (unit === 'Not Applicable') unit = 'pcs';
      return { name: name.trim(), unit };
    })
    .filter((i) => i.name);

  if (!bypassCache) {
    stockItemsCache.set(cacheKey, { data: mapped, expiresAt: Date.now() + MASTER_CACHE_TTL_MS });
  }
  return mapped.map((i) => ({ ...i }));
};

/**
 * Pure in-memory Stock Item name resolver matching Tally Prime stock item names.
 */
const matchStockItemFromList = (inputName, items = []) => {
  if (!inputName) return null;
  const cleanInput = String(inputName).trim().toLowerCase();
  const normalizedClean = cleanInput.replace(/\s*\([^)]*\)/g, '').trim();

  if (Array.isArray(items) && items.length > 0) {
    const exact = items.find((i) => i.name.toLowerCase() === cleanInput);
    if (exact) return exact;

    if (normalizedClean && normalizedClean !== cleanInput) {
      const normExact = items.find((i) => i.name.toLowerCase() === normalizedClean);
      if (normExact) return normExact;
    }

    const targetName = normalizedClean || cleanInput;
    if (!targetName.startsWith('tc ')) {
      const tcMatch = items.find((i) => i.name.toLowerCase() === `tc ${targetName}`);
      if (tcMatch) return tcMatch;
    }

    const subMatch = items.find((i) => i.name.toLowerCase().includes(targetName));
    if (subMatch) return subMatch;

    const revMatch = items.find((i) => targetName.includes(i.name.toLowerCase()));
    if (revMatch) return revMatch;
  }

  const fallbackClean = String(inputName).replace(/\s*\([^)]*\)/g, '').trim();
  return { name: fallbackClean || inputName, unit: 'pcs' };
};

/**
 * Pure in-memory Godown name matcher against Tally's live godown list.
 * Returns { matched: string | null, isStoreDefault: boolean }
 */
const matchGodownFromList = (inputGodown, godownsList = [], defaultGodown = DEFAULT_STORE_GODOWN) => {
  if (!inputGodown || typeof inputGodown !== 'string') {
    return { matched: defaultGodown, isStoreDefault: true };
  }
  const cleanInput = inputGodown.trim();
  if (!cleanInput) {
    return { matched: defaultGodown, isStoreDefault: true };
  }

  const lower = cleanInput.toLowerCase();
  const defaultLower = String(defaultGodown || '').trim().toLowerCase();
  if (
    lower === defaultLower ||
    lower.includes('gokul') ||
    lower.includes('shirgaon') ||
    lower === 'store' ||
    lower === 'warehouse'
  ) {
    return { matched: defaultGodown, isStoreDefault: true };
  }

  if (Array.isArray(godownsList) && godownsList.length > 0) {
    const exact = godownsList.find((g) => g.toLowerCase() === lower);
    if (exact) return { matched: exact, isStoreDefault: false };

    const words = lower.split(/\s+/).filter((w) => w.length >= 2);
    if (words.length >= 2) {
      const firstWord = words[0];
      const lastWord = words[words.length - 1];
      const matchFirstLast = godownsList.find((g) => {
        const gLow = g.toLowerCase();
        return gLow.includes(firstWord) && gLow.includes(lastWord);
      });
      if (matchFirstLast) return { matched: matchFirstLast, isStoreDefault: false };

      const matchSubset = godownsList.find((g) => {
        const gWords = g.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
        return gWords.length > 0 && gWords.every((gw) => words.includes(gw));
      });
      if (matchSubset) return { matched: matchSubset, isStoreDefault: false };
    }

    if (words.length > 0) {
      const matchFirst = godownsList.find((g) => g.toLowerCase().includes(words[0]));
      if (matchFirst) return { matched: matchFirst, isStoreDefault: false };
    }
  }

  return { matched: null, isStoreDefault: false };
};

const invalidateTallyConfigCache = (companyId = null) => {
  godownsCache.clear();
  stockItemsCache.clear();
  if (!companyId) {
    storeConfigCache.clear();
  } else {
    storeConfigCache.delete(String(companyId));
    storeConfigCache.delete('__default__');
  }
};

/**
 * Load TallyConfiguration settings for a given ERP companyId.
 * All Tally URL, Company Name, Godown Name, and CGST/SGST ledger settings are read from TallyConfiguration.
 */
const getStoreTallyConfig = async (companyId = null) => {
  if (!mongoose.connection || mongoose.connection.readyState !== 1) {
    return null;
  }

  const cacheKey = companyId ? String(companyId) : '__default__';
  const useCache = process.env.NODE_ENV !== 'test';
  if (useCache) {
    const cached = storeConfigCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < STORE_CONFIG_TTL_MS) {
      return cached.value;
    }
  }

  try {
    const TallyConfiguration = require('../../../models/TallyConfiguration');
    let doc = null;
    if (companyId) {
      doc = await TallyConfiguration.findOne({ companyId, isActive: { $ne: false } })
        .select('companyId tallyUrl companyName tallyGodownName tallyCgstLedgerName tallySgstLedgerName tallyTransferVoucherType tallyDcFocVoucherType tallySalesLedgerName periodFrom periodTo')
        .lean();
    } else {
      // Only fall back to a single tally config if there is exactly 1 configured company
      const allCfgs = await TallyConfiguration.find({ isActive: { $ne: false } })
        .select('companyId tallyUrl companyName tallyGodownName tallyCgstLedgerName tallySgstLedgerName tallyTransferVoucherType tallyDcFocVoucherType tallySalesLedgerName periodFrom periodTo')
        .limit(2)
        .lean();
      if (allCfgs.length === 1) {
        doc = allCfgs[0];
      }
    }

    const cfg = doc
      ? {
          companyId: doc.companyId,
          tallyUrl: doc.tallyUrl || '',
          tallyCompanyName: doc.companyName || '',
          companyName: doc.companyName || '',
          tallyGodownName: doc.tallyGodownName || '',
          tallyCgstLedgerName: doc.tallyCgstLedgerName || '',
          tallySgstLedgerName: doc.tallySgstLedgerName || '',
          tallyTransferVoucherType: doc.tallyTransferVoucherType || '',
          tallyDcFocVoucherType: doc.tallyDcFocVoucherType || '',
          tallySalesLedgerName: doc.tallySalesLedgerName || '',
          periodFrom: doc.periodFrom || '',
          periodTo: doc.periodTo || '',
        }
      : null;

    if (useCache) {
      storeConfigCache.set(cacheKey, { ts: Date.now(), value: cfg });
    }
    return cfg;
  } catch (err) {
    console.warn('getStoreTallyConfig error:', err.message);
    return null;
  }
};

/**
 * Resolve complete Tally connection context for an ERP company:
 *  - tallyUrl: overrides.tallyUrl -> TallyConfiguration.tallyUrl -> process.env.TALLY_LIVE_URL -> http://localhost:9000
 *  - companyName: overrides.companyName -> TallyConfiguration.companyName -> live Tally ActiveCompanies -> process.env.TALLY_COMPANY_NAME
 *  - defaultGodown: TallyConfiguration.tallyGodownName -> 'GOKUL SHIRGAON'
 *  - cgstLedgerName / sgstLedgerName: TallyConfiguration -> ('CGST @ 9%'/'SGST @ 9%' if TCSL DEMO else 'CGST'/'SGST')
 *
 * When TallyConfiguration.companyName is set, skips the extra ActiveCompanies HTTP roundtrip
 * for fast Phase-1 voucher creation; Tally still strictly validates SVCURRENTCOMPANY on import.
 */
const resolveTallyContext = async (companyId = null, overrides = {}) => {
  const {
    tallyUrl: overrideUrl,
    companyName: overrideCompanyName,
    requireCompany = false,
    skipLiveFallback = false,
    timeoutMs = 2500,
  } = overrides || {};

  const storeCfg = await getStoreTallyConfig(companyId);

  const tallyUrl =
    normalizeTallyUrl(overrideUrl) ||
    normalizeTallyUrl(storeCfg?.tallyUrl) ||
    normalizeTallyUrl(process.env.TALLY_LIVE_URL) ||
    DEFAULT_TALLY_URL;

  const defaultGodown = String(storeCfg?.tallyGodownName || '').trim() || DEFAULT_STORE_GODOWN;

  let companyName = String(overrideCompanyName || '').trim();
  let source = companyName ? 'override' : '';
  let offline = false;

  if (!companyName && storeCfg?.tallyCompanyName) {
    companyName = String(storeCfg.tallyCompanyName).trim();
    source = 'tally_config';
  }

  if (!companyName && !skipLiveFallback) {
    const live = await fetchTallyOpenCompanies(tallyUrl, timeoutMs);
    if (!live.online) {
      offline = true;
    } else if (live.companies.length === 1) {
      companyName = live.companies[0];
      source = 'tally_active';
    } else if (live.companies.length > 1) {
      // Multiple companies open in Tally: try matching against ERP Company name if companyId is known
      let matched = '';
      if (companyId && mongoose.connection?.readyState === 1) {
        try {
          const Company = require('../../../models/Company');
          const erpComp = await Company.findById(companyId).select('name companyName code').lean();
          if (erpComp) {
            const candidates = [erpComp.name, erpComp.companyName, erpComp.code]
              .filter(Boolean)
              .map((s) => String(s).trim().toLowerCase());
            matched =
              live.companies.find((c) => candidates.includes(c.toLowerCase())) ||
              live.companies.find((c) => candidates.some((cand) => c.toLowerCase().includes(cand) || cand.includes(c.toLowerCase()))) ||
              '';
          }
        } catch (_) {
          // ignore DB lookup error
        }
      }
      companyName = matched || live.companies[0];
      source = matched ? 'tally_active_matched' : 'tally_active_first';
    }
  }

  if (!companyName && process.env.TALLY_COMPANY_NAME) {
    companyName = String(process.env.TALLY_COMPANY_NAME).trim();
    source = 'env';
  }

  if (requireCompany && !companyName) {
    if (offline) {
      throw new Error(`Tally Prime server at ${tallyUrl} is offline or unreachable.`);
    }
    throw new Error(
      `No Tally company is configured in Tally Configuration or open in Tally Prime (${tallyUrl}). Please select a Tally company in Tally Configuration.`
    );
  }

  const isTcslDemo = companyName.trim().toUpperCase() === 'TCSL DEMO';
  const rawCgst = String(storeCfg?.tallyCgstLedgerName || '').trim();
  const rawSgst = String(storeCfg?.tallySgstLedgerName || '').trim();
  const validCgst = rawCgst && !/^\d+(\.\d+)?%?$/.test(rawCgst) ? rawCgst : '';
  const validSgst = rawSgst && !/^\d+(\.\d+)?%?$/.test(rawSgst) ? rawSgst : '';
  const cgstLedgerName = validCgst || (isTcslDemo ? 'CGST @ 9%' : 'CGST');
  const sgstLedgerName = validSgst || (isTcslDemo ? 'SGST @ 9%' : 'SGST');

  const transferVoucherType = String(storeCfg?.tallyTransferVoucherType || '').trim() || 'Gokul Shirgaon Godown Transfer';
  const dcFocVoucherType = String(storeCfg?.tallyDcFocVoucherType || '').trim() || 'Delivery Note';
  const salesLedgerName = String(storeCfg?.tallySalesLedgerName || '').trim() || 'IGST LUT Sales 0.10%';

  return {
    tallyUrl,
    companyName,
    defaultGodown,
    cgstLedgerName,
    sgstLedgerName,
    transferVoucherType,
    dcFocVoucherType,
    salesLedgerName,
    offline,
    source,
    configuredInStore: Boolean(storeCfg?.tallyCompanyName),
  };
};

/**
 * Strictly parse & confirm a Tally Prime XML Import response.
 * Immediately catches:
 *  - Top-level <RESPONSE> / <LINEERROR> (e.g., "Could not set 'SVCurrentCompany' to '...'")
 *  - Missing <IMPORTRESULT>
 *  - <LINEERROR>, <ERRORS> > 0, <EXCEPTIONS> > 0
 *  - <CREATED> === 0 && <ALTERED> === 0
 * Returns confirmed voucher identifiers directly from the import response (no sleep / scan needed when present).
 */
const parseTallyImportResponse = async (rawXml, { companyName = '', tallyUrl = '', fallbackVoucherNum = '' } = {}) => {
  const cleaned = cleanTallyXml(rawXml);
  const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false, strict: false });
  const parsed = await parser.parseStringPromise(cleaned);

  const compLabel = companyName ? ` (Tally company: "${companyName}")` : '';

  // 1. Check top-level RESPONSE / LINEERROR (Tally returns this when SVCURRENTCOMPANY is not open!)
  const topResponse = parsed?.RESPONSE || parsed?.ENVELOPE?.BODY?.DATA?.LINEERROR || parsed?.ENVELOPE?.LINEERROR;
  if (topResponse) {
    const respText =
      typeof topResponse === 'string'
        ? topResponse.trim()
        : (extractText(topResponse?.LINEERROR) || extractText(topResponse) || '');
    if (respText && !parsed?.ENVELOPE?.BODY?.DATA?.IMPORTRESULT) {
      if (/SVCurrentCompany|Could not find Company|not open/i.test(respText)) {
        throw new Error(
          `Tally company "${companyName || 'Unknown'}" is not open in Tally Prime${tallyUrl ? ` (${tallyUrl})` : ''}. Tally response: ${respText}`
        );
      }
      throw new Error(`Tally Prime rejected voucher${compLabel}: ${respText}`);
    }
  }

  const importResult = parsed?.ENVELOPE?.BODY?.DATA?.IMPORTRESULT;
  if (!importResult) {
    // Also inspect raw XML for LINEERROR fallback
    const lineErrMatch = cleaned.match(/<LINEERROR[^>]*>([\s\S]*?)<\/LINEERROR>/i);
    if (lineErrMatch && lineErrMatch[1]) {
      const msg = lineErrMatch[1].replace(/<[^>]+>/g, '').trim();
      throw new Error(`Tally import error${compLabel}: ${msg}`);
    }
    throw new Error(`Unexpected Tally Prime response${compLabel} (missing IMPORTRESULT).`);
  }

  const lineError = importResult.LINEERROR;
  if (lineError) {
    const errorText = extractText(lineError) || JSON.stringify(lineError);
    if (/SVCurrentCompany|Could not find Company|not open/i.test(errorText)) {
      throw new Error(
        `Tally company "${companyName || 'Unknown'}" is not open in Tally Prime${tallyUrl ? ` (${tallyUrl})` : ''}. (${errorText})`
      );
    }
    throw new Error(`Tally import error${compLabel}: ${errorText}`);
  }

  const errorsCount = parseInt(extractText(importResult.ERRORS) || '0', 10) || 0;
  const exceptionsCount = parseInt(extractText(importResult.EXCEPTIONS) || '0', 10) || 0;
  if (errorsCount > 0 || exceptionsCount > 0) {
    throw new Error(`Tally import failed${compLabel} with ${errorsCount} errors and ${exceptionsCount} exceptions.`);
  }

  const createdCount = parseInt(extractText(importResult.CREATED) || '0', 10) || 0;
  const alteredCount = parseInt(extractText(importResult.ALTERED) || '0', 10) || 0;
  if (createdCount === 0 && alteredCount === 0) {
    throw new Error(`Tally did not create any voucher${compLabel} (CREATED: 0). Verify the company is open and masters exist.`);
  }

  const directVoucherNumber = extractText(importResult.VCHNUMBER);
  const lastCreatedVchId =
    extractText(importResult.LASTVCHID) ||
    extractText(parsed?.ENVELOPE?.BODY?.DESC?.CMPINFOEX?.IDINFO?.LASTCREATEDVCHID);
  const confirmedVoucherNumber = directVoucherNumber || lastCreatedVchId || fallbackVoucherNum || '';

  return {
    confirmed: true,
    created: createdCount,
    altered: alteredCount,
    directVoucherNumber,
    lastCreatedVchId,
    confirmedVoucherNumber,
    companyName,
    importResult,
    parsed,
  };
};

/**
 * Fast, crash-safe single-day TallyPrime Day Book lookup using Tally's built-in
 * <TYPE>Data</TYPE><ID>Day Book</ID> report with <SVCURRENTDATE>YYYYMMDD</SVCURRENTDATE>.
 *
 * Unlike <COLLECTION><TYPE>Voucher</TYPE> (which ignores SVFROMDATE/SVTODATE in TallyPrime
 * and scans ALL 25,000+ vouchers in the company causing 25s+ timeouts and MAV crashes),
 * Day Book exports ONLY the requested date in ~0.5–1.5s.
 */
const fetchTallyDayBookVoucher = async ({
  tallyUrl,
  companyName,
  companyId = null,
  dateStr = '',
  voucherTypeName = '',
  narrationMatch = '',
  lastVchId = '',
  timeoutMs = 8000,
} = {}) => {
  try {
    const targetDate = /^\d{8}$/.test(String(dateStr || '').trim())
      ? String(dateStr).trim()
      : IST_WINDOW_FORMATTER.format(new Date()).replace(/-/g, '');
    const svCompanyTag = companyName
      ? `\n        <SVCURRENTCOMPANY>${escapeXml(companyName.trim())}</SVCURRENTCOMPANY>`
      : '';
    const dayBookXml = `<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Data</TYPE>
    <ID>Day Book</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${svCompanyTag}
        <SVCURRENTDATE>${targetDate}</SVCURRENTDATE>
        <SVFROMDATE>${targetDate}</SVFROMDATE>
        <SVTODATE>${targetDate}</SVTODATE>
      </STATICVARIABLES>
    </DESC>
  </BODY>
</ENVELOPE>`;

    const res = await postTallyXml(tallyUrl, dayBookXml, {
      contentType: 'text/xml',
      timeout: timeoutMs,
      companyId,
    });
    const raw = typeof res.data === 'string' ? res.data : String(res.data || '');
    const blocks = [...raw.matchAll(/<VOUCHER\b[^>]*>([\s\S]*?)<\/VOUCHER>/gi)];
    if (blocks.length === 0) return null;

    const getTag = (block, tag) => {
      const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      return m ? m[1].replace(/<[^>]+>/g, '').trim() : '';
    };
    const extractBatches = (xmlStr) =>
      [...new Set([...xmlStr.matchAll(/<BATCHNAME[^>]*>([^<]+)<\/BATCHNAME>/gi)].map((x) => x[1].trim()).filter(Boolean))];

    const parsedVouchers = blocks.map((m) => {
      const block = m[1];
      const inXml = [...block.matchAll(/<INVENTORYENTRIESIN\.LIST>([\s\S]*?)<\/INVENTORYENTRIESIN\.LIST>/gi)].map((x) => x[1]).join('\n');
      return {
        masterId: getTag(block, 'MASTERID'),
        voucherNumber: getTag(block, 'VOUCHERNUMBER'),
        vchType: getTag(block, 'VOUCHERTYPENAME'),
        narration: getTag(block, 'NARRATION'),
        date: getTag(block, 'DATE'),
        inBatches: extractBatches(inXml || block),
        allBatches: extractBatches(block),
      };
    });

    const targetMasterId = String(lastVchId || '').trim();
    const targetNarr = String(narrationMatch || '').trim().toLowerCase();
    const targetType = String(voucherTypeName || '').trim().toLowerCase();

    // 1. Exact MASTERID === LASTVCHID match (100% deterministic in live TallyPrime)
    let matched = null;
    if (targetMasterId && /^\d+$/.test(targetMasterId)) {
      matched = parsedVouchers.find((v) => v.masterId === targetMasterId) || null;
    }

    // 2. Fallback: match narration (+ optional voucherTypeName), taking the latest matching voucher
    if (!matched && targetNarr) {
      const narrMatches = parsedVouchers.filter((v) => {
        const narrOk = v.narration.toLowerCase().includes(targetNarr) || v.allBatches.some((b) => b.toLowerCase() === targetNarr);
        const typeOk = !targetType || v.vchType.toLowerCase() === targetType;
        return narrOk && typeOk;
      });
      if (narrMatches.length > 0) {
        matched = narrMatches[narrMatches.length - 1];
      }
    }

    if (!matched) return null;
    return matched;
  } catch (err) {
    console.warn(`Day Book voucher lookup warning (non-fatal): ${err.message}`);
    return null;
  }
};

module.exports = {
  DEFAULT_TALLY_URL,
  DEFAULT_STORE_GODOWN,
  ACTIVE_COMPANIES_XML,
  escapeXml,
  cleanTallyXml,
  normalizeTallyUrl,
  extractText,
  extractActiveCompaniesFromXml,
  fetchTallyOpenCompanies,
  fetchTallyGodowns,
  fetchTallyVoucherTypes,
  fetchTallySalesLedgers,
  fetchTallyStockItems,
  matchStockItemFromList,
  matchGodownFromList,
  invalidateTallyConfigCache,
  getStoreTallyConfig,
  resolveTallyContext,
  parseTallyImportResponse,
  postTallyXml,
  recordCachedTallyGodown,
  getTallyDateWindow,
  fetchTallyDayBookVoucher,
};
