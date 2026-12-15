const xml2js = require('xml2js');
const Product = require('../models/Product');
const {
  FALLBACK_TALLY_URL,
  createTallyHttpClient,
  resolveTallyConfig,
} = require('./tallyConfigService');

const DEFAULT_TALLY_URL = FALLBACK_TALLY_URL;

// Ultra-lean explicit master fields ONLY:
// - NO BATCHALLOCATIONS.LIST (avoids 15-100+ opening batch rows per item)
// - NO '*' wildcard & NO _UDF_* / TYPEOFUPDATEACTIVITY custom/audit bloat
// - NO CLOSING* / INWARD* / OUTWARD* voucher scans (keeps Tally CPU near zero — ~500ms total for 1,000+ items!)
const STOCKGROUP_LEAN_FETCH_FIELDS =
  'NAME, PARENT, GUID, MASTERID, ALTERID, HSNDETAILS.LIST, GSTDETAILS.LIST';

const STOCKITEM_LEAN_FETCH_FIELDS =
  'NAME, PARENT, CATEGORY, BASEUNITS, ADDITIONALUNITS, DENOMINATOR, CONVERSION, GUID, MASTERID, ALTERID, DESCRIPTION, NARRATION, MAILINGNAME, LANGUAGENAME.LIST, HASMFGDATE, ISBATCHWISEON, ISPERISHABLEON, GSTAPPLICABLE, GSTTYPEOFSUPPLY, RATEOFDUTY, COSTINGMETHOD, VALUATIONMETHOD, OPENINGBALANCE, OPENINGRATE, OPENINGVALUE, HSNDETAILS.LIST, GSTDETAILS.LIST';

// In-flight deduplication & short 60s snapshot cache so Check -> Sync -> Refresh hits Tally ONLY ONCE
const SNAPSHOT_CACHE_TTL_MS = 60 * 1000;
const snapshotCache = new Map();
const inFlightFetches = new Map();

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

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

function asArray(val) {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function normalizeName(str) {
  return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseAmount(raw) {
  const cleaned = String(raw || '').replace(/,/g, '').trim();
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? Math.abs(num) : 0;
}

function parseNumber(raw) {
  const cleaned = String(raw || '').replace(/,/g, '').trim();
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function parseRateNum(raw) {
  const cleaned = String(raw || '').replace(/%/g, '').trim();
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function parseBool(raw) {
  if (typeof raw === 'boolean') return raw;
  const s = String(raw || '').trim().toLowerCase();
  return s === 'yes' || s === 'true' || s === '1';
}

function formatTallyDate(raw) {
  const s = String(raw || '').trim();
  if (/^\d{8}$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  return s;
}

function cleanTallySysValue(raw) {
  return String(raw || '').replace(/^[^A-Za-z0-9]+/, '').trim();
}

function extractRateUnit(rateStr) {
  const s = String(rateStr || '').trim();
  const idx = s.lastIndexOf('/');
  if (idx === -1) return '';
  return s.slice(idx + 1).trim();
}

function buildCollectionXml(type, id, fetchFields, companyName = '') {
  const companyTag = companyName
    ? `<SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY>`
    : '';
  return `
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>${id}</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        ${companyTag}
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="${id}" ISMODIFY="No">
            <TYPE>${type}</TYPE>
            <FETCH>${fetchFields}</FETCH>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>`;
}

function buildCompanyObjectXml(companyName) {
  return `
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Object</TYPE>
    <SUBTYPE>Company</SUBTYPE>
    <ID TYPE="Name">${escapeXml(companyName)}</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
      </STATICVARIABLES>
      <FETCHLIST>
        <FETCH>*</FETCH>
      </FETCHLIST>
    </DESC>
  </BODY>
</ENVELOPE>`;
}

function buildSingleStockItemObjectXml(itemName, companyName = '') {
  const companyTag = companyName
    ? `<SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY>`
    : '';
  return `
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Object</TYPE>
    <SUBTYPE>StockItem</SUBTYPE>
    <ID TYPE="Name">${escapeXml(itemName)}</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        ${companyTag}
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
      </STATICVARIABLES>
      <FETCHLIST>
        <FETCH>${STOCKITEM_LEAN_FETCH_FIELDS}</FETCH>
      </FETCHLIST>
    </DESC>
  </BODY>
</ENVELOPE>`;
}

async function parseXml(rawXml) {
  const parser = new xml2js.Parser({ explicitArray: false, trim: true });
  return parser.parseStringPromise(sanitizeTallyXml(rawXml));
}

function resolveGroupPath(groupName, parentMap) {
  const path = [];
  let cur = groupName;
  const seen = new Set();
  while (cur && cur !== 'Primary' && !seen.has(cur)) {
    seen.add(cur);
    path.unshift(cur);
    cur = parentMap.get(cur) || '';
  }
  return path;
}

function pickLatestDatedEntry(list, dateKey, hasContentFn) {
  const arr = asArray(list);
  if (arr.length === 0) return null;

  const withContent = arr.filter((entry) => (hasContentFn ? hasContentFn(entry) : true));
  const pool = withContent.length > 0 ? withContent : arr;

  let best = pool[pool.length - 1];
  let bestDate = textVal(best?.[dateKey]);
  for (const entry of pool) {
    const dt = textVal(entry?.[dateKey]);
    if (dt && (!bestDate || dt >= bestDate)) {
      best = entry;
      bestDate = dt;
    }
  }
  return best;
}

// Extract latest HSN details from Tally HSNDETAILS.LIST
function extractHsnInfo(node) {
  const best = pickLatestDatedEntry(
    node?.['HSNDETAILS.LIST'],
    'APPLICABLEFROM',
    (e) => Boolean(textVal(e?.HSNCODE) || textVal(e?.HSN) || textVal(e?.SRCOFHSNDETAILS) || textVal(e?.HSNCLASSIFICATIONNAME))
  );
  if (!best) {
    return {
      hsnCode: '',
      hsnDescription: '',
      hsnDetailsSource: '',
      hsnApplicableFrom: '',
      hsnClassification: '',
      src: '',
    };
  }

  const hsnDetailsSource = cleanTallySysValue(textVal(best?.SRCOFHSNDETAILS));
  return {
    hsnCode: textVal(best?.HSNCODE),
    hsnDescription: textVal(best?.HSN),
    hsnDetailsSource,
    hsnApplicableFrom: formatTallyDate(textVal(best?.APPLICABLEFROM)),
    hsnClassification: textVal(best?.HSNCLASSIFICATIONNAME),
    src: hsnDetailsSource,
  };
}

// Extract latest GST rate, breakdown & taxability from Tally GSTDETAILS.LIST
function extractGstInfo(node) {
  const best = pickLatestDatedEntry(
    node?.['GSTDETAILS.LIST'],
    'APPLICABLEFROM',
    (e) =>
      Boolean(
        textVal(e?.TAXABILITY) ||
          e?.['STATEWISEDETAILS.LIST'] ||
          textVal(e?.SRCOFGSTDETAILS) ||
          textVal(e?.GSTCLASSIFICATIONNAME)
      )
  );
  if (!best) {
    return {
      taxabilityType: '',
      gstRate: 0,
      cgstRate: 0,
      sgstRate: 0,
      igstRate: 0,
      cessRate: 0,
      cessValuationType: '',
      gstCalcType: '',
      gstRateDetailsSource: '',
      gstApplicableFrom: '',
      gstClassification: '',
      reverseChargeApplicable: false,
      ineligibleItc: false,
      isNonGstGoods: false,
      src: '',
    };
  }

  const taxabilityType = textVal(best?.TAXABILITY);
  const gstRateDetailsSource = cleanTallySysValue(textVal(best?.SRCOFGSTDETAILS));
  const gstCalcType = textVal(best?.CALCULATIONTYPE);
  const gstApplicableFrom = formatTallyDate(textVal(best?.APPLICABLEFROM));
  const gstClassification = textVal(best?.GSTCLASSIFICATIONNAME);
  const reverseChargeApplicable = parseBool(textVal(best?.ISREVERSECHARGEAPPLICABLE));
  const ineligibleItc = parseBool(textVal(best?.GSTINELIGIBLEITC) || textVal(best?.ISINELIGIBLEITC));
  const isNonGstGoods = parseBool(textVal(best?.ISNONGSTGOODS));

  let igstRate = 0;
  let cgstRate = 0;
  let sgstRate = 0;
  let cessRate = 0;
  let cessValuationType = '';

  const stateList = asArray(best?.['STATEWISEDETAILS.LIST']);
  for (const st of stateList) {
    const rateList = asArray(st?.['RATEDETAILS.LIST']);
    for (const r of rateList) {
      const head = textVal(r?.GSTRATEDUTYHEAD).toLowerCase();
      const rate = parseRateNum(textVal(r?.GSTRATE));
      if (head.includes('cess')) {
        if (rate) {
          cessRate = rate;
          cessValuationType = textVal(r?.GSTRATEVALUATIONTYPE) || cessValuationType;
        }
        continue;
      }
      if (!rate) continue;
      if (head.includes('igst') || head.includes('integrated')) igstRate = rate;
      else if (head.includes('cgst') || head.includes('central')) cgstRate = rate;
      else if (head.includes('sgst') || head.includes('state') || head.includes('utgst')) sgstRate = rate;
    }
    if (igstRate || cgstRate || sgstRate || cessRate) break;
  }

  const gstRate = igstRate || (cgstRate + sgstRate) || 0;
  return {
    taxabilityType,
    gstRate,
    cgstRate,
    sgstRate,
    igstRate,
    cessRate,
    cessValuationType,
    gstCalcType,
    gstRateDetailsSource,
    gstApplicableFrom,
    gstClassification,
    reverseChargeApplicable,
    ineligibleItc,
    isNonGstGoods,
    src: gstRateDetailsSource,
  };
}

// Extract Part No. from Tally MAILINGNAME.LIST (separate from Alias in LANGUAGENAME.LIST)
function extractPartNo(item) {
  const listNodes = asArray(item?.['MAILINGNAME.LIST']);
  for (const listNode of listNodes) {
    const vals = asArray(listNode?.MAILINGNAME).map(textVal).filter(Boolean);
    if (vals.length > 0) return vals[0];
  }
  return textVal(item?.MAILINGNAME) || textVal(item?.PARTNO);
}

function extractAlias(item, primaryName = '') {
  const aliases = [];
  const langLists = asArray(item?.['LANGUAGENAME.LIST']);
  for (const lang of langLists) {
    const nameLists = asArray(lang?.['NAME.LIST']);
    for (const nl of nameLists) {
      const names = asArray(nl?.NAME).map(textVal).filter(Boolean);
      names.forEach((n, idx) => {
        if (idx === 0 && (!primaryName || normalizeName(n) === normalizeName(primaryName))) return;
        if (primaryName && normalizeName(n) === normalizeName(primaryName)) return;
        if (!aliases.includes(n)) aliases.push(n);
      });
    }
  }
  return aliases.join(', ');
}

function isInheritedSource(src) {
  return /as per company|stock group/i.test(String(src || ''));
}

// Walk up Stock Group parent chain (nearest child -> root parent -> Company) to inherit HSN & GST details
function resolveInheritedStatutory(itemHsn, itemGst, groupPath, groupMetaMap, companyMeta = null) {
  const hsnDetailsSource = itemHsn.hsnDetailsSource || '';
  let hsnCode = itemHsn.hsnCode;
  let hsnDescription = itemHsn.hsnDescription;
  let hsnApplicableFrom = itemHsn.hsnApplicableFrom || '';
  let hsnClassification = itemHsn.hsnClassification || '';
  let hsnSource = hsnCode && !isInheritedSource(hsnDetailsSource) ? 'Item' : '';

  if (!hsnCode || isInheritedSource(hsnDetailsSource)) {
    for (let i = groupPath.length - 1; i >= 0; i -= 1) {
      const grpName = groupPath[i];
      const meta = groupMetaMap.get(grpName);
      if (meta?.hsn?.hsnCode) {
        hsnCode = meta.hsn.hsnCode;
        hsnDescription = meta.hsn.hsnDescription || hsnDescription;
        hsnApplicableFrom = meta.hsn.hsnApplicableFrom || hsnApplicableFrom;
        hsnClassification = meta.hsn.hsnClassification || hsnClassification;
        hsnSource = grpName;
        break;
      }
    }
    if (!hsnCode && companyMeta?.hsn?.hsnCode) {
      hsnCode = companyMeta.hsn.hsnCode;
      hsnDescription = companyMeta.hsn.hsnDescription || hsnDescription;
      hsnApplicableFrom = companyMeta.hsn.hsnApplicableFrom || hsnApplicableFrom;
      hsnClassification = companyMeta.hsn.hsnClassification || hsnClassification;
      hsnSource = 'Company';
    }
  }

  const gstRateDetailsSource = itemGst.gstRateDetailsSource || '';
  let taxabilityType = itemGst.taxabilityType;
  let gstRate = itemGst.gstRate;
  let cgstRate = itemGst.cgstRate || 0;
  let sgstRate = itemGst.sgstRate || 0;
  let igstRate = itemGst.igstRate || 0;
  let cessRate = itemGst.cessRate || 0;
  let cessValuationType = itemGst.cessValuationType || '';
  let gstCalcType = itemGst.gstCalcType || '';
  let gstApplicableFrom = itemGst.gstApplicableFrom || '';
  let gstClassification = itemGst.gstClassification || '';
  let reverseChargeApplicable = Boolean(itemGst.reverseChargeApplicable);
  let ineligibleItc = Boolean(itemGst.ineligibleItc);
  let isNonGstGoods = Boolean(itemGst.isNonGstGoods);
  let gstSource = (gstRate || taxabilityType) && !isInheritedSource(gstRateDetailsSource) ? 'Item' : '';

  if ((!gstRate && !taxabilityType) || isInheritedSource(gstRateDetailsSource)) {
    for (let i = groupPath.length - 1; i >= 0; i -= 1) {
      const grpName = groupPath[i];
      const meta = groupMetaMap.get(grpName);
      if (meta?.gst && (meta.gst.gstRate || meta.gst.taxabilityType)) {
        gstRate = meta.gst.gstRate || gstRate;
        cgstRate = meta.gst.cgstRate || cgstRate;
        sgstRate = meta.gst.sgstRate || sgstRate;
        igstRate = meta.gst.igstRate || igstRate;
        cessRate = meta.gst.cessRate || cessRate;
        cessValuationType = meta.gst.cessValuationType || cessValuationType;
        taxabilityType = meta.gst.taxabilityType || taxabilityType;
        gstCalcType = meta.gst.gstCalcType || gstCalcType;
        gstApplicableFrom = meta.gst.gstApplicableFrom || gstApplicableFrom;
        gstClassification = meta.gst.gstClassification || gstClassification;
        reverseChargeApplicable = meta.gst.reverseChargeApplicable || reverseChargeApplicable;
        ineligibleItc = meta.gst.ineligibleItc || ineligibleItc;
        isNonGstGoods = meta.gst.isNonGstGoods || isNonGstGoods;
        gstSource = grpName;
        break;
      }
    }
    if (!gstRate && !taxabilityType && companyMeta?.gst && (companyMeta.gst.gstRate || companyMeta.gst.taxabilityType)) {
      gstRate = companyMeta.gst.gstRate || gstRate;
      cgstRate = companyMeta.gst.cgstRate || cgstRate;
      sgstRate = companyMeta.gst.sgstRate || sgstRate;
      igstRate = companyMeta.gst.igstRate || igstRate;
      cessRate = companyMeta.gst.cessRate || cessRate;
      cessValuationType = companyMeta.gst.cessValuationType || cessValuationType;
      taxabilityType = companyMeta.gst.taxabilityType || taxabilityType;
      gstCalcType = companyMeta.gst.gstCalcType || gstCalcType;
      gstApplicableFrom = companyMeta.gst.gstApplicableFrom || gstApplicableFrom;
      gstClassification = companyMeta.gst.gstClassification || gstClassification;
      reverseChargeApplicable = companyMeta.gst.reverseChargeApplicable || reverseChargeApplicable;
      ineligibleItc = companyMeta.gst.ineligibleItc || ineligibleItc;
      isNonGstGoods = companyMeta.gst.isNonGstGoods || isNonGstGoods;
      gstSource = 'Company';
    }
  }

  return {
    hsnDetailsSource,
    hsnCode,
    hsnDescription,
    hsnSource,
    hsnApplicableFrom,
    hsnClassification,
    gstRateDetailsSource,
    taxabilityType,
    gstRate,
    cgstRate,
    sgstRate,
    igstRate,
    cessRate,
    cessValuationType,
    gstCalcType,
    gstSource,
    gstApplicableFrom,
    gstClassification,
    reverseChargeApplicable,
    ineligibleItc,
    isNonGstGoods,
  };
}

function mapRawStockItem(it, parentMap, groupMetaMap, companyMeta = null) {
  const name = (it?.$?.NAME || textVal(it?.NAME) || '').trim();
  const stockGroup = textVal(it.PARENT) || 'Primary';
  const groupPath = resolveGroupPath(stockGroup, parentMap);
  const category = groupPath[0] || (stockGroup === 'Primary' ? 'Uncategorized' : stockGroup);
  const subCategory = groupPath.slice(1).join(' > ');
  const fullGroupPath = groupPath.join(' > ') || category;

  const partNo = extractPartNo(it);
  const alias = extractAlias(it, name);
  const rawUnit = cleanTallySysValue(textVal(it.BASEUNITS));
  const uom = !rawUnit || rawUnit === 'Not Applicable' ? 'Nos' : rawUnit;
  const rawAddUnit = cleanTallySysValue(textVal(it.ADDITIONALUNITS));
  const additionalUnits = !rawAddUnit || rawAddUnit === 'Not Applicable' ? '' : rawAddUnit;
  const denominator = parseNumber(textVal(it.DENOMINATOR));
  const conversion = parseNumber(textVal(it.CONVERSION));

  const rawCat = cleanTallySysValue(textVal(it.CATEGORY));
  const stockCategory = !rawCat || rawCat === 'Not Applicable' ? '' : rawCat;
  const guid = textVal(it.GUID);

  const rawGstApp = cleanTallySysValue(textVal(it.GSTAPPLICABLE));
  const gstApplicable = rawGstApp || 'Applicable';
  const isGstNotApplicable = /^not\s*applicable$/i.test(gstApplicable);

  const itemHsn = extractHsnInfo(it);
  const itemGst = extractGstInfo(it);
  const statutory = isGstNotApplicable
    ? {
        hsnDetailsSource: itemHsn.hsnDetailsSource || '',
        hsnCode: itemHsn.hsnCode || '',
        hsnDescription: itemHsn.hsnDescription || '',
        hsnSource: itemHsn.hsnCode ? 'Item' : '',
        hsnApplicableFrom: itemHsn.hsnApplicableFrom || '',
        hsnClassification: itemHsn.hsnClassification || '',
        gstRateDetailsSource: itemGst.gstRateDetailsSource || '',
        taxabilityType: itemGst.taxabilityType || '',
        gstRate: itemGst.gstRate || 0,
        cgstRate: itemGst.cgstRate || 0,
        sgstRate: itemGst.sgstRate || 0,
        igstRate: itemGst.igstRate || 0,
        cessRate: itemGst.cessRate || 0,
        cessValuationType: itemGst.cessValuationType || '',
        gstCalcType: itemGst.gstCalcType || '',
        gstSource: itemGst.gstRate || itemGst.taxabilityType ? 'Item' : '',
        gstApplicableFrom: itemGst.gstApplicableFrom || '',
        gstClassification: itemGst.gstClassification || '',
        reverseChargeApplicable: Boolean(itemGst.reverseChargeApplicable),
        ineligibleItc: Boolean(itemGst.ineligibleItc),
        isNonGstGoods: Boolean(itemGst.isNonGstGoods),
      }
    : resolveInheritedStatutory(itemHsn, itemGst, groupPath, groupMetaMap, companyMeta);

  const typeOfSupply = textVal(it.GSTTYPEOFSUPPLY) || 'Goods';
  const rateOfDuty = textVal(it.RATEOFDUTY);

  const openingQty = textVal(it.OPENINGBALANCE);
  const openingRate = textVal(it.OPENINGRATE);
  const openingRateUnit = extractRateUnit(openingRate) || (openingRate ? uom : '');
  const openingValue = parseAmount(textVal(it.OPENINGVALUE));

  return {
    guid: guid || `name:${normalizeName(name)}`,
    masterId: textVal(it.MASTERID),
    alterId: parseInt(textVal(it.ALTERID), 10) || 0,
    name,
    category,
    subCategory,
    fullGroupPath,
    groupPath: groupPath.length > 0 ? groupPath : [category],
    stockGroup,
    stockCategory,
    partNo,
    alias,
    uom,
    additionalUnits,
    denominator,
    conversion,
    gstApplicable,
    hsnDetailsSource: statutory.hsnDetailsSource,
    hsnCode: statutory.hsnCode,
    hsnDescription: statutory.hsnDescription,
    hsnSource: statutory.hsnSource,
    hsnApplicableFrom: statutory.hsnApplicableFrom,
    hsnClassification: statutory.hsnClassification,
    gstRateDetailsSource: statutory.gstRateDetailsSource,
    taxabilityType: statutory.taxabilityType,
    gstRate: statutory.gstRate,
    cgstRate: statutory.cgstRate,
    sgstRate: statutory.sgstRate,
    igstRate: statutory.igstRate,
    cessRate: statutory.cessRate,
    cessValuationType: statutory.cessValuationType,
    gstCalcType: statutory.gstCalcType,
    gstSource: statutory.gstSource,
    gstApplicableFrom: statutory.gstApplicableFrom,
    gstClassification: statutory.gstClassification,
    reverseChargeApplicable: statutory.reverseChargeApplicable,
    ineligibleItc: statutory.ineligibleItc,
    isNonGstGoods: statutory.isNonGstGoods,
    typeOfSupply,
    rateOfDuty,
    isBatchWise: parseBool(textVal(it.ISBATCHWISEON)),
    trackMfgDate: parseBool(textVal(it.HASMFGDATE)),
    useExpiryDates: parseBool(textVal(it.ISPERISHABLEON)),
    openingQty,
    openingRate,
    openingRateUnit,
    openingValue,
    costingMethod: textVal(it.COSTINGMETHOD),
    valuationMethod: textVal(it.VALUATIONMETHOD),
    description: textVal(it.DESCRIPTION),
    notes: textVal(it.NARRATION),
  };
}

// Fast open-company check (NAME only, 8s timeout)
async function resolveOpenCompany(effectiveUrl, configuredCompany) {
  const fastHttp = createTallyHttpClient(effectiveUrl, 8000);
  const compRes = await fastHttp.post('', buildCollectionXml('Company', 'List of Companies', 'NAME'));
  const compParsed = await parseXml(compRes.data);
  const compNode = compParsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.COMPANY;
  const openCompanies = asArray(compNode)
    .map((c) => (c?.$?.NAME || textVal(c?.NAME) || '').trim())
    .filter(Boolean);

  let activeCompany = configuredCompany;
  if (configuredCompany) {
    const matchedOpen = openCompanies.find((n) => n.toLowerCase() === configuredCompany.toLowerCase());
    if (!matchedOpen) {
      const err = new Error(
        `Configured Tally company "${configuredCompany}" is not open in Tally (currently open: ${openCompanies.join(', ') || 'none'}).`
      );
      err.code = 'TALLY_COMPANY_MISMATCH';
      throw err;
    }
    activeCompany = matchedOpen;
  } else {
    activeCompany = openCompanies[0] || '';
  }

  return activeCompany;
}

// Fast (~30ms) single Company object export to resolve Company-level default HSN/SAC & GST Rate
// (Tally Prime only includes Company HSNDETAILS.LIST / GSTDETAILS.LIST on Object Export with FETCH '*')
async function fetchCompanyStatutorySafe(effectiveUrl, activeCompany) {
  if (!activeCompany) return null;
  try {
    const http = createTallyHttpClient(effectiveUrl, 8000);
    const res = await http.post('', buildCompanyObjectXml(activeCompany));
    const parsed = await parseXml(res.data);
    const compNode =
      parsed?.ENVELOPE?.BODY?.DATA?.TALLYMESSAGE?.COMPANY ||
      asArray(parsed?.ENVELOPE?.BODY?.DATA?.TALLYMESSAGE).find((m) => m?.COMPANY)?.COMPANY ||
      parsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.COMPANY;
    if (!compNode) return null;
    return {
      hsn: extractHsnInfo(compNode),
      gst: extractGstInfo(compNode),
    };
  } catch {
    return null;
  }
}

// Ultra-lean Stock Groups fetch (~120ms)
async function fetchStockGroupsLean(effectiveUrl, activeCompany) {
  const http = createTallyHttpClient(effectiveUrl, 20000);
  http.defaults.maxContentLength = Infinity;
  http.defaults.maxBodyLength = Infinity;

  const grpRes = await http.post(
    '',
    buildCollectionXml('StockGroup', 'AllStockGroupsLean', STOCKGROUP_LEAN_FETCH_FIELDS, activeCompany)
  );
  const grpParsed = await parseXml(grpRes.data);
  const rawGroups = asArray(grpParsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.STOCKGROUP);

  const parentMap = new Map();
  const groupMetaMap = new Map();
  const groupTreeMap = new Map();

  for (const g of rawGroups) {
    const name = (g?.$?.NAME || textVal(g?.NAME) || '').trim();
    const parent = textVal(g?.PARENT) || 'Primary';
    if (!name) continue;
    parentMap.set(name, parent);
    groupMetaMap.set(name, {
      parent,
      hsn: extractHsnInfo(g),
      gst: extractGstInfo(g),
    });
  }

  for (const [name] of parentMap) {
    const path = resolveGroupPath(name, parentMap);
    const top = path[0] || name;
    const sub = path.slice(1).join(' > ');
    if (!groupTreeMap.has(top)) groupTreeMap.set(top, new Set());
    if (sub) groupTreeMap.get(top).add(sub);
  }

  return { parentMap, groupMetaMap, groupTreeMap };
}

// Ultra-lean Stock Items fetch (~400ms for 1,000+ items — NO batches, NO UDFs, NO voucher scans)
async function fetchStockItemsLean(effectiveUrl, activeCompany) {
  const http = createTallyHttpClient(effectiveUrl, 30000);
  http.defaults.maxContentLength = Infinity;
  http.defaults.maxBodyLength = Infinity;

  const itemRes = await http.post(
    '',
    buildCollectionXml('StockItem', 'AllStockItemsLean', STOCKITEM_LEAN_FETCH_FIELDS, activeCompany)
  );
  const itemParsed = await parseXml(itemRes.data);
  return asArray(itemParsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.STOCKITEM);
}

async function fetchTallyProducts({
  companyId = null,
  tallyUrl = '',
  companyName = '',
  useCache = false,
} = {}) {
  const cfg = await resolveTallyConfig(companyId);
  const effectiveUrl = tallyUrl || cfg.tallyUrl;
  const configuredCompany = companyName || cfg.companyName;

  const cacheKey = `${effectiveUrl}|${configuredCompany.toLowerCase()}`;

  if (useCache) {
    const cached = snapshotCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < SNAPSHOT_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  if (inFlightFetches.has(cacheKey)) {
    return inFlightFetches.get(cacheKey);
  }

  const runFetch = async () => {
    const activeCompany = await resolveOpenCompany(effectiveUrl, configuredCompany);
    const companyMeta = await fetchCompanyStatutorySafe(effectiveUrl, activeCompany);
    const { parentMap, groupMetaMap, groupTreeMap } = await fetchStockGroupsLean(effectiveUrl, activeCompany);
    const rawItems = await fetchStockItemsLean(effectiveUrl, activeCompany);

    const items = rawItems
      .map((it) => mapRawStockItem(it, parentMap, groupMetaMap, companyMeta))
      .filter((i) => i.name);

    const stockGroups = Array.from(groupTreeMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([category, subs]) => ({
        category,
        subCategories: Array.from(subs).sort((a, b) => a.localeCompare(b)),
      }));

    const result = {
      tallyUrl: effectiveUrl,
      companyName: activeCompany,
      periodFrom: cfg.periodFrom,
      periodTo: cfg.periodTo,
      stockGroups,
      items,
    };

    snapshotCache.set(cacheKey, { ts: Date.now(), data: result });
    return result;
  };

  const promise = runFetch().finally(() => {
    inFlightFetches.delete(cacheKey);
  });
  inFlightFetches.set(cacheKey, promise);
  return promise;
}

// Fast single-item live refresh (uses lean fields only — no batches, no UDFs)
async function fetchSingleTallyProduct({ companyId = null, itemName, tallyUrl = '', companyName = '' }) {
  if (!itemName) {
    throw new Error('Stock item name is required for Tally fetch');
  }

  const cfg = await resolveTallyConfig(companyId);
  const effectiveUrl = tallyUrl || cfg.tallyUrl;
  const configuredCompany = companyName || cfg.companyName;

  const activeCompany = await resolveOpenCompany(effectiveUrl, configuredCompany);
  const companyMeta = await fetchCompanyStatutorySafe(effectiveUrl, activeCompany);
  const { parentMap, groupMetaMap } = await fetchStockGroupsLean(effectiveUrl, activeCompany);

  const http = createTallyHttpClient(effectiveUrl, 15000);
  const objRes = await http.post('', buildSingleStockItemObjectXml(itemName, activeCompany));
  const parsed = await parseXml(objRes.data);
  const rawItem =
    parsed?.ENVELOPE?.BODY?.DATA?.TALLYMESSAGE?.STOCKITEM ||
    asArray(parsed?.ENVELOPE?.BODY?.DATA?.TALLYMESSAGE).find((m) => m?.STOCKITEM)?.STOCKITEM ||
    parsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.STOCKITEM;

  if (!rawItem) {
    const err = new Error(`Stock item "${itemName}" was not found in Tally company "${activeCompany}".`);
    err.code = 'TALLY_ITEM_NOT_FOUND';
    throw err;
  }

  const mapped = mapRawStockItem(rawItem, parentMap, groupMetaMap, companyMeta);

  return {
    tallyUrl: effectiveUrl,
    companyName: activeCompany,
    item: mapped,
  };
}

const COMPARED_FIELDS = [
  {
    key: 'name',
    label: 'Product Name',
    getErp: (e) => String(e.name || '').trim(),
    getTally: (t) => String(t.name || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'category',
    label: 'Category',
    getErp: (e) => String(e.category || '').trim(),
    getTally: (t) => String(t.category || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'subCategory',
    label: 'Subcategory',
    getErp: (e) => String(e.subCategory || '').trim(),
    getTally: (t) => String(t.subCategory || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
    compareEvenIfTallyEmpty: true,
  },
  {
    key: 'stockCategory',
    label: 'Stock Category',
    getErp: (e) => String(e.stockCategory || e.tallySync?.stockCategory || '').trim(),
    getTally: (t) => String(t.stockCategory || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'partNo',
    label: 'Part No.',
    getErp: (e) => String(e.partNo || '').trim(),
    getTally: (t) => String(t.partNo || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'alias',
    label: 'Alias',
    getErp: (e) => String(e.alias || '').trim(),
    getTally: (t) => String(t.alias || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'uom',
    label: 'Units',
    getErp: (e) => String(e.uom || '').trim(),
    getTally: (t) => String(t.uom || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'additionalUnits',
    label: 'Alternate Units',
    getErp: (e) => String(e.additionalUnits || '').trim(),
    getTally: (t) => String(t.additionalUnits || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'gstApplicable',
    label: 'GST Applicability',
    getErp: (e) => String(e.gstApplicable || '').trim(),
    getTally: (t) => String(t.gstApplicable || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'hsnDetailsSource',
    label: 'HSN/SAC Details',
    getErp: (e) => String(e.hsnDetailsSource || '').trim(),
    getTally: (t) => String(t.hsnDetailsSource || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'hsnSource',
    label: 'HSN Source',
    getErp: (e) => String(e.hsnSource || '').trim(),
    getTally: (t) => String(t.hsnSource || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'hsnCode',
    label: 'HSN / SAC',
    getErp: (e) => String(e.hsnCode || '').trim(),
    getTally: (t) => String(t.hsnCode || '').trim(),
    equal: (a, b) => a.toUpperCase() === b.toUpperCase(),
  },
  {
    key: 'hsnDescription',
    label: 'HSN Description',
    getErp: (e) => String(e.hsnDescription || '').trim(),
    getTally: (t) => String(t.hsnDescription || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'gstRateDetailsSource',
    label: 'GST Rate Details',
    getErp: (e) => String(e.gstRateDetailsSource || '').trim(),
    getTally: (t) => String(t.gstRateDetailsSource || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'gstSource',
    label: 'GST Source',
    getErp: (e) => String(e.gstSource || '').trim(),
    getTally: (t) => String(t.gstSource || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'taxabilityType',
    label: 'Taxability Type',
    getErp: (e) => String(e.taxabilityType || '').trim(),
    getTally: (t) => String(t.taxabilityType || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'gstRate',
    label: 'GST Rate',
    getErp: (e) => Number(e.gstRate || 0),
    getTally: (t) => Number(t.gstRate || 0),
    equal: (a, b) => a === b,
    compareEvenIfTallyEmpty: true,
    format: (v) => `${v}%`,
  },
  {
    key: 'cessRate',
    label: 'Cess Rate',
    getErp: (e) => Number(e.cessRate || 0),
    getTally: (t) => Number(t.cessRate || 0),
    equal: (a, b) => a === b,
    format: (v) => `${v}%`,
  },
  {
    key: 'typeOfSupply',
    label: 'Type of Supply',
    getErp: (e) => String(e.typeOfSupply || '').trim(),
    getTally: (t) => String(t.typeOfSupply || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'rateOfDuty',
    label: 'Rate of Duty',
    getErp: (e) => String(e.rateOfDuty || '').trim(),
    getTally: (t) => String(t.rateOfDuty || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'isBatchWise',
    label: 'Maintain in Batches',
    getErp: (e) => Boolean(e.isBatchWise),
    getTally: (t) => Boolean(t.isBatchWise),
    equal: (a, b) => a === b,
    compareEvenIfTallyEmpty: true,
    format: (v) => (v ? 'Yes' : 'No'),
  },
  {
    key: 'trackMfgDate',
    label: 'Track Mfg Date',
    getErp: (e) => Boolean(e.trackMfgDate),
    getTally: (t) => Boolean(t.trackMfgDate),
    equal: (a, b) => a === b,
    compareEvenIfTallyEmpty: true,
    format: (v) => (v ? 'Yes' : 'No'),
  },
  {
    key: 'useExpiryDates',
    label: 'Use Expiry Dates',
    getErp: (e) => Boolean(e.useExpiryDates),
    getTally: (t) => Boolean(t.useExpiryDates),
    equal: (a, b) => a === b,
    compareEvenIfTallyEmpty: true,
    format: (v) => (v ? 'Yes' : 'No'),
  },
  {
    key: 'openingQty',
    label: 'Opening Qty',
    getErp: (e) => String(e.openingQty || '').trim(),
    getTally: (t) => String(t.openingQty || '').trim(),
    equal: (a, b) => a === b,
    compareEvenIfTallyEmpty: true,
  },
  {
    key: 'openingRate',
    label: 'Opening Rate',
    getErp: (e) => String(e.openingRate || '').trim(),
    getTally: (t) => String(t.openingRate || '').trim(),
    equal: (a, b) => a === b,
    compareEvenIfTallyEmpty: true,
  },
  {
    key: 'openingValue',
    label: 'Opening Value',
    getErp: (e) => Number(e.openingValue || 0),
    getTally: (t) => Number(t.openingValue || 0),
    equal: (a, b) => Math.abs(a - b) < 0.005,
    compareEvenIfTallyEmpty: true,
    format: (v) => Number(v || 0).toFixed(2),
  },
  {
    key: 'costingMethod',
    label: 'Costing Method',
    getErp: (e) => String(e.costingMethod || '').trim(),
    getTally: (t) => String(t.costingMethod || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'valuationMethod',
    label: 'Valuation Method',
    getErp: (e) => String(e.valuationMethod || '').trim(),
    getTally: (t) => String(t.valuationMethod || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'description',
    label: 'Description',
    getErp: (e) => String(e.description || '').trim(),
    getTally: (t) => String(t.description || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'notes',
    label: 'Notes',
    getErp: (e) => String(e.notes || '').trim(),
    getTally: (t) => String(t.notes || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
];

function computeProductDiff(tallyItems, erpProducts) {
  const byGuid = new Map();
  const byName = new Map();

  for (const e of erpProducts) {
    if (e.tallySync?.guid) byGuid.set(e.tallySync.guid, e);
    const nameKey = normalizeName(e.name);
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, e);
  }

  const matchedErpIds = new Set();
  const onlyInTally = [];
  const modified = [];
  let inSync = 0;

  for (const t of tallyItems) {
    let matched = byGuid.get(t.guid);
    let matchedBy = 'guid';
    if (!matched) {
      const candidate = byName.get(normalizeName(t.name));
      if (candidate && !matchedErpIds.has(String(candidate._id))) {
        matched = candidate;
        matchedBy = 'name';
      }
    }

    if (!matched) {
      onlyInTally.push(t);
      continue;
    }

    matchedErpIds.add(String(matched._id));

    const changes = [];
    for (const f of COMPARED_FIELDS) {
      const tVal = f.getTally(t);
      const eVal = f.getErp(matched);
      if (!f.compareEvenIfTallyEmpty && !tVal) continue;
      if (!f.equal(eVal, tVal)) {
        const fmt = f.format || ((v) => (v === '' ? '—' : String(v)));
        changes.push({
          field: f.key,
          label: f.label,
          erpValue: fmt(eVal),
          tallyValue: fmt(tVal),
        });
      }
    }

    if (changes.length > 0) {
      modified.push({
        erpId: String(matched._id),
        erpName: matched.name || '',
        tallyName: t.name,
        category: t.category,
        subCategory: t.subCategory,
        guid: t.guid,
        alterId: t.alterId,
        matchedBy,
        tally: t,
        changes,
      });
    } else {
      inSync += 1;
    }
  }

  const onlyInErp = erpProducts
    .filter((e) => !matchedErpIds.has(String(e._id)))
    .map((e) => ({
      _id: String(e._id),
      name: e.name || '',
      category: e.category || '',
      subCategory: e.subCategory || '',
      partNo: e.partNo || '',
      uom: e.uom || '',
    }));

  return {
    summary: {
      tallyTotal: tallyItems.length,
      erpTotal: erpProducts.length,
      inSync,
      onlyInTally: onlyInTally.length,
      modified: modified.length,
      onlyInErp: onlyInErp.length,
    },
    onlyInTally,
    modified,
    onlyInErp,
  };
}

function buildProductUpdateSet(t, now) {
  const $set = {
    name: t.name,
    category: t.category,
    subCategory: t.subCategory,
    fullGroupPath: t.fullGroupPath,
    groupPath: t.groupPath,
    stockCategory: t.stockCategory || '',
    uom: t.uom,
    additionalUnits: t.additionalUnits || '',
    denominator: t.denominator || 0,
    conversion: t.conversion || 0,
    gstApplicable: t.gstApplicable,
    gstRate: Number(t.gstRate || 0),
    cgstRate: Number(t.cgstRate || 0),
    sgstRate: Number(t.sgstRate || 0),
    igstRate: Number(t.igstRate || 0),
    cessRate: Number(t.cessRate || 0),
    reverseChargeApplicable: Boolean(t.reverseChargeApplicable),
    ineligibleItc: Boolean(t.ineligibleItc),
    isNonGstGoods: Boolean(t.isNonGstGoods),
    typeOfSupply: t.typeOfSupply,
    isBatchWise: Boolean(t.isBatchWise),
    trackMfgDate: Boolean(t.trackMfgDate),
    useExpiryDates: Boolean(t.useExpiryDates),
    openingQty: t.openingQty,
    openingRate: t.openingRate,
    openingRateUnit: t.openingRateUnit || '',
    openingValue: Number(t.openingValue || 0),
    openingBatches: [],
    tallyCustomFields: {},
    'tallySync.guid': t.guid,
    'tallySync.masterId': t.masterId,
    'tallySync.alterId': t.alterId,
    'tallySync.itemName': t.name,
    'tallySync.stockGroup': t.stockGroup,
    'tallySync.stockCategory': t.stockCategory,
    'tallySync.lastSyncedAt': now,
    updatedAt: now,
  };

  if (t.partNo) $set.partNo = t.partNo;
  if (t.alias) $set.alias = t.alias;
  if (t.hsnDetailsSource) $set.hsnDetailsSource = t.hsnDetailsSource;
  if (t.hsnCode) $set.hsnCode = t.hsnCode;
  if (t.hsnDescription) $set.hsnDescription = t.hsnDescription;
  if (t.hsnSource) $set.hsnSource = t.hsnSource;
  if (t.hsnApplicableFrom) $set.hsnApplicableFrom = t.hsnApplicableFrom;
  if (t.hsnClassification) $set.hsnClassification = t.hsnClassification;
  if (t.gstRateDetailsSource) $set.gstRateDetailsSource = t.gstRateDetailsSource;
  if (t.taxabilityType) $set.taxabilityType = t.taxabilityType;
  if (t.cessValuationType) $set.cessValuationType = t.cessValuationType;
  if (t.gstCalcType) $set.gstCalcType = t.gstCalcType;
  if (t.gstSource) $set.gstSource = t.gstSource;
  if (t.gstApplicableFrom) $set.gstApplicableFrom = t.gstApplicableFrom;
  if (t.gstClassification) $set.gstClassification = t.gstClassification;
  if (t.rateOfDuty) $set.rateOfDuty = t.rateOfDuty;
  if (t.costingMethod) $set.costingMethod = t.costingMethod;
  if (t.valuationMethod) $set.valuationMethod = t.valuationMethod;
  if (t.description) $set.description = t.description;
  if (t.notes) $set.notes = t.notes;

  return $set;
}

async function applyProductSync({ companyId, userId, tallyItems, importGuids = [], updateGuids = [] }) {
  const erpProducts = await Product.find({ companyId }).lean();
  const diff = computeProductDiff(tallyItems, erpProducts);

  const importSet = new Set(importGuids);
  const updateSet = new Set(updateGuids);
  const now = new Date();

  const ops = [];
  let importPlanned = 0;
  let updatePlanned = 0;

  for (const t of diff.onlyInTally) {
    if (!importSet.has(t.guid)) continue;
    importPlanned += 1;
    ops.push({
      insertOne: {
        document: {
          companyId,
          createdBy: userId || null,
          name: t.name,
          category: t.category,
          subCategory: t.subCategory,
          fullGroupPath: t.fullGroupPath,
          groupPath: t.groupPath,
          stockCategory: t.stockCategory || '',
          partNo: t.partNo,
          alias: t.alias,
          uom: t.uom,
          additionalUnits: t.additionalUnits || '',
          denominator: t.denominator || 0,
          conversion: t.conversion || 0,
          gstApplicable: t.gstApplicable,
          hsnDetailsSource: t.hsnDetailsSource || '',
          hsnCode: t.hsnCode,
          hsnDescription: t.hsnDescription,
          hsnSource: t.hsnSource,
          hsnApplicableFrom: t.hsnApplicableFrom || '',
          hsnClassification: t.hsnClassification || '',
          gstRateDetailsSource: t.gstRateDetailsSource || '',
          taxabilityType: t.taxabilityType,
          gstRate: t.gstRate,
          cgstRate: t.cgstRate || 0,
          sgstRate: t.sgstRate || 0,
          igstRate: t.igstRate || 0,
          cessRate: t.cessRate || 0,
          cessValuationType: t.cessValuationType || '',
          gstCalcType: t.gstCalcType || '',
          gstSource: t.gstSource,
          gstApplicableFrom: t.gstApplicableFrom || '',
          gstClassification: t.gstClassification || '',
          reverseChargeApplicable: Boolean(t.reverseChargeApplicable),
          ineligibleItc: Boolean(t.ineligibleItc),
          isNonGstGoods: Boolean(t.isNonGstGoods),
          typeOfSupply: t.typeOfSupply,
          rateOfDuty: t.rateOfDuty,
          isBatchWise: t.isBatchWise,
          trackMfgDate: t.trackMfgDate,
          useExpiryDates: Boolean(t.useExpiryDates),
          openingQty: t.openingQty,
          openingRate: t.openingRate,
          openingRateUnit: t.openingRateUnit || '',
          openingValue: t.openingValue,
          openingBatches: [],
          costingMethod: t.costingMethod || '',
          valuationMethod: t.valuationMethod || '',
          description: t.description || '',
          notes: t.notes || '',
          tallyCustomFields: {},
          imageUrl: '',
          images: [],
          models: [],
          tallySync: {
            guid: t.guid,
            masterId: t.masterId,
            alterId: t.alterId,
            itemName: t.name,
            stockGroup: t.stockGroup,
            stockCategory: t.stockCategory,
            lastSyncedAt: now,
          },
          createdAt: now,
          updatedAt: now,
        },
      },
    });
  }

  for (const m of diff.modified) {
    if (!updateSet.has(m.guid)) continue;
    updatePlanned += 1;
    const $set = buildProductUpdateSet(m.tally, now);

    ops.push({
      updateOne: {
        filter: { _id: m.erpId, companyId },
        update: { $set },
      },
    });
  }

  if (ops.length === 0) {
    return { imported: 0, updated: 0, errors: [] };
  }

  const errors = [];
  try {
    const bulkRes = await Product.bulkWrite(ops, { ordered: false });
    return {
      imported: bulkRes.insertedCount ?? importPlanned,
      updated: bulkRes.modifiedCount ?? updatePlanned,
      errors,
    };
  } catch (err) {
    const writeErrors = (err.writeErrors || []).map((we) => ({
      index: we.index,
      message: we.errmsg || we.message,
    }));
    return {
      imported: err.result?.nInserted || 0,
      updated: err.result?.nModified || 0,
      errors: writeErrors.length ? writeErrors : [{ message: err.message }],
    };
  }
}

module.exports = {
  DEFAULT_TALLY_URL,
  STOCKGROUP_LEAN_FETCH_FIELDS,
  STOCKITEM_LEAN_FETCH_FIELDS,
  extractHsnInfo,
  extractGstInfo,
  resolveInheritedStatutory,
  mapRawStockItem,
  fetchTallyProducts,
  fetchSingleTallyProduct,
  buildProductUpdateSet,
  computeProductDiff,
  applyProductSync,
};
