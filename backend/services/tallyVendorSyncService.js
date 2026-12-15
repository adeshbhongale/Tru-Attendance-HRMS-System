const xml2js = require('xml2js');
const Vendor = require('../models/Vendor');
const {
  FALLBACK_TALLY_URL,
  createTallyHttpClient,
  resolveTallyConfig,
  buildPeriodStaticVars,
} = require('./tallyConfigService');

const DEFAULT_TALLY_URL = FALLBACK_TALLY_URL;

// In-flight deduplication & short 60s cache so Check -> Sync -> Refresh hits Tally only once
const SNAPSHOT_CACHE_TTL_MS = 60 * 1000;
const snapshotCache = new Map();
const inFlightFetches = new Map();

const COMPANY_LIST_XML = `
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>List of Companies</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="List of Companies" ISMODIFY="No">
            <TYPE>Company</TYPE>
            <FETCH>NAME</FETCH>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>`;

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildSundryCreditorsXml(companyName, svFromDate = '', svToDate = '') {
  const companyTag = companyName
    ? `<SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY>`
    : '';
  const periodTags = buildPeriodStaticVars(svFromDate, svToDate);
  return `
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>SundryCreditors</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        ${companyTag}${periodTags}
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="SundryCreditors" ISMODIFY="No">
            <TYPE>Ledger</TYPE>
            <CHILDOF>Sundry Creditors</CHILDOF>
            <BELONGSTO>Yes</BELONGSTO>
            <FETCH>NAME, PARENT, GUID, MASTERID, ALTERID, LEDGERPHONE, LEDGERMOBILE, LEDGERCONTACT, EMAIL, PARTYGSTIN, GSTREGISTRATIONTYPE, LEDGSTREGDETAILS.LIST, LEDSTATENAME, PINCODE, COUNTRYNAME, ADDRESS, OPENINGBALANCE, CLOSINGBALANCE, CREDITLIMIT, BILLCREDITPERIOD, INCOMETAXNUMBER</FETCH>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>`;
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

function parseCreditDays(raw) {
  const m = String(raw || '').match(/\d+/);
  return m ? parseInt(m[0], 10) : 0;
}

function parseAmount(raw) {
  const cleaned = String(raw || '').replace(/,/g, '').trim();
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function normalizeName(str) {
  return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeCode(str) {
  return String(str || '').trim().toUpperCase();
}

function extractAddressLines(ledger) {
  const raw = ledger?.['ADDRESS.LIST']?.ADDRESS;
  const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  return arr.map(textVal).filter(Boolean);
}

function extractAlias(ledger) {
  const rawNames = ledger?.['LANGUAGENAME.LIST']?.['NAME.LIST']?.NAME;
  const arr = Array.isArray(rawNames) ? rawNames : (rawNames ? [rawNames] : []);
  const vals = arr.map(textVal).filter(Boolean);
  return vals.length > 1 ? vals.slice(1).join(', ') : '';
}

function extractGstRegDetails(ledger) {
  const raw = ledger?.['LEDGSTREGDETAILS.LIST'];
  const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  let gstNumber = '';
  let gstRegistrationType = '';
  let stateFromReg = '';

  if (list.length > 0) {
    const sorted = [...list].sort((a, b) =>
      textVal(a?.APPLICABLEFROM).localeCompare(textVal(b?.APPLICABLEFROM))
    );
    for (const entry of sorted) {
      const g = normalizeCode(textVal(entry?.GSTIN));
      const rt = textVal(entry?.GSTREGISTRATIONTYPE);
      const st = textVal(entry?.STATE);
      if (g) gstNumber = g;
      if (rt) gstRegistrationType = rt;
      if (st) stateFromReg = st;
    }
  }

  return {
    gstNumber: gstNumber || normalizeCode(textVal(ledger?.PARTYGSTIN)),
    gstRegistrationType: gstRegistrationType || textVal(ledger?.GSTREGISTRATIONTYPE),
    stateFromReg,
  };
}

async function parseXml(rawXml) {
  const parser = new xml2js.Parser({ explicitArray: false, trim: true });
  return parser.parseStringPromise(sanitizeTallyXml(rawXml));
}

async function fetchTallyVendors({
  companyId = null,
  tallyUrl = '',
  companyName = '',
  svFromDate = '',
  svToDate = '',
  useCache = false,
} = {}) {
  const cfg = await resolveTallyConfig(companyId);
  const effectiveUrl = tallyUrl || cfg.tallyUrl;
  const configuredCompany = companyName || cfg.companyName;
  const effectiveFrom = svFromDate || cfg.svFromDate;
  const effectiveTo = svToDate || cfg.svToDate;

  const cacheKey = `${effectiveUrl}|${configuredCompany.toLowerCase()}|${effectiveFrom}|${effectiveTo}`;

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
    const http = createTallyHttpClient(effectiveUrl, 25000);

    const compRes = await http.post('', COMPANY_LIST_XML);
    const compParsed = await parseXml(compRes.data);
    const compNode = compParsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.COMPANY;
    const openCompanies = (Array.isArray(compNode) ? compNode : compNode ? [compNode] : [])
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

    const ledRes = await http.post('', buildSundryCreditorsXml(activeCompany, effectiveFrom, effectiveTo));
    const ledParsed = await parseXml(ledRes.data);
    const rawLedgers = ledParsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.LEDGER;
    const ledgerList = Array.isArray(rawLedgers) ? rawLedgers : (rawLedgers ? [rawLedgers] : []);

    const vendors = ledgerList
      .map((l) => {
        const vendorName = (l?.$?.NAME || textVal(l?.NAME) || '').trim();
        const guid = textVal(l.GUID);
        const addrLines = extractAddressLines(l);
        const addressLine1 = addrLines[0] || '';
        const addressLine2 = addrLines.slice(1).join(', ');
        const gstReg = extractGstRegDetails(l);

        return {
          guid: guid || `name:${normalizeName(vendorName)}`,
          masterId: textVal(l.MASTERID),
          alterId: parseInt(textVal(l.ALTERID), 10) || 0,
          vendorName,
          alias: extractAlias(l),
          groupName: textVal(l.PARENT) || 'Sundry Creditors',
          gstNumber: gstReg.gstNumber,
          gstRegistrationType: gstReg.gstRegistrationType,
          panNumber: normalizeCode(textVal(l.INCOMETAXNUMBER)),
          creditPeriod: parseCreditDays(textVal(l.BILLCREDITPERIOD)),
          creditLimit: parseAmount(textVal(l.CREDITLIMIT)),
          addressLine1,
          addressLine2,
          state: textVal(l.LEDSTATENAME) || gstReg.stateFromReg,
          pincode: textVal(l.PINCODE),
          country: textVal(l.COUNTRYNAME) || 'India',
          email: textVal(l.EMAIL),
          phone: textVal(l.LEDGERMOBILE) || textVal(l.LEDGERPHONE),
          contactPerson: textVal(l.LEDGERCONTACT),
          openingBalance: parseAmount(textVal(l.OPENINGBALANCE)),
          closingBalance: parseAmount(textVal(l.CLOSINGBALANCE)),
        };
      })
      .filter((v) => v.vendorName);

    const result = {
      tallyUrl: effectiveUrl,
      companyName: activeCompany,
      periodFrom: cfg.periodFrom,
      periodTo: cfg.periodTo,
      vendors,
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

const COMPARED_FIELDS = [
  {
    key: 'vendorName',
    label: 'Vendor Name',
    getErp: (e) => String(e.vendorName || e.companyName || '').trim(),
    getTally: (t) => String(t.vendorName || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'gstNumber',
    label: 'GSTIN',
    getErp: (e) => normalizeCode(e.financialInfo?.gstNumber || e.gstin),
    getTally: (t) => normalizeCode(t.gstNumber),
    equal: (a, b) => a === b,
  },
  {
    key: 'panNumber',
    label: 'PAN',
    getErp: (e) => normalizeCode(e.financialInfo?.panNumber),
    getTally: (t) => normalizeCode(t.panNumber),
    equal: (a, b) => a === b,
  },
  {
    key: 'creditPeriod',
    label: 'Credit Days',
    getErp: (e) => Number(e.creditPeriod || 0),
    getTally: (t) => Number(t.creditPeriod || 0),
    equal: (a, b) => a === b,
    skipIfTallyEmpty: (tVal) => !tVal,
  },
  {
    key: 'addressLine1',
    label: 'Address Line 1',
    getErp: (e) => String(e.registeredOffice?.addressLine1 || '').trim(),
    getTally: (t) => String(t.addressLine1 || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'state',
    label: 'State',
    getErp: (e) => String(e.registeredOffice?.state || '').trim(),
    getTally: (t) => String(t.state || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'pincode',
    label: 'Pincode',
    getErp: (e) => String(e.registeredOffice?.pincode || '').trim(),
    getTally: (t) => String(t.pincode || '').trim(),
    equal: (a, b) => a === b,
  },
  {
    key: 'phone',
    label: 'Phone',
    getErp: (e) => String(e.phone || e.primaryContact?.mobileNumber || e.mobile || '').trim(),
    getTally: (t) => String(t.phone || '').trim(),
    equal: (a, b) => a.replace(/\D/g, '') === b.replace(/\D/g, ''),
  },
  {
    key: 'email',
    label: 'Email',
    getErp: (e) => String(e.email || e.primaryContact?.email || '').trim().toLowerCase(),
    getTally: (t) => String(t.email || '').trim().toLowerCase(),
    equal: (a, b) => a === b,
  },
];

function computeVendorDiff(tallyVendors, erpVendors) {
  const byGuid = new Map();
  const byGst = new Map();
  const byName = new Map();

  for (const e of erpVendors) {
    if (e.tallySync?.guid) byGuid.set(e.tallySync.guid, e);
    const gst = normalizeCode(e.financialInfo?.gstNumber || e.gstin);
    if (gst && !byGst.has(gst)) byGst.set(gst, e);
    const nameKey = normalizeName(e.vendorName || e.companyName);
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, e);
  }

  const matchedErpIds = new Set();
  const onlyInTally = [];
  const modified = [];
  let inSync = 0;

  for (const t of tallyVendors) {
    let matched = byGuid.get(t.guid);
    let matchedBy = 'guid';
    if (!matched && t.gstNumber) {
      const candidate = byGst.get(t.gstNumber);
      if (candidate && !matchedErpIds.has(String(candidate._id))) {
        matched = candidate;
        matchedBy = 'gst';
      }
    }
    if (!matched) {
      const candidate = byName.get(normalizeName(t.vendorName));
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
      if (f.skipIfTallyEmpty ? f.skipIfTallyEmpty(tVal) : !tVal) continue;
      if (!f.equal(eVal, tVal)) {
        changes.push({
          field: f.key,
          label: f.label,
          erpValue: eVal === '' ? '—' : String(eVal),
          tallyValue: String(tVal),
        });
      }
    }

    if (changes.length > 0) {
      modified.push({
        erpId: String(matched._id),
        vendorCode: matched.vendorCode || '',
        erpName: matched.vendorName || matched.companyName || '',
        tallyName: t.vendorName,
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

  const onlyInErp = erpVendors
    .filter((e) => !matchedErpIds.has(String(e._id)))
    .map((e) => ({
      _id: String(e._id),
      vendorCode: e.vendorCode || '',
      vendorName: e.vendorName || e.companyName || '',
      gstNumber: e.financialInfo?.gstNumber || e.gstin || '',
      state: e.registeredOffice?.state || '',
      pincode: e.registeredOffice?.pincode || '',
    }));

  return {
    summary: {
      tallyTotal: tallyVendors.length,
      erpTotal: erpVendors.length,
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

function generateUniqueVendorCode(usedCodes, counterRef) {
  let code;
  do {
    counterRef.n += 1;
    code = `VEND-${10000 + counterRef.n}`;
  } while (usedCodes.has(code));
  usedCodes.add(code);
  return code;
}

async function applyVendorSync({ companyId, userId, tallyVendors, importGuids = [], updateGuids = [], deleteIds = [] }) {
  const erpVendors = await Vendor.find({ companyId }).lean();
  const diff = computeVendorDiff(tallyVendors, erpVendors);

  const importSet = new Set(importGuids);
  const updateSet = new Set(updateGuids);
  const deleteSet = new Set(deleteIds.map(String));
  const now = new Date();

  const usedCodes = new Set(erpVendors.map((v) => v.vendorCode).filter(Boolean));
  const counterRef = { n: erpVendors.length };

  let imported = 0;
  let updated = 0;
  let removed = 0;
  const errors = [];

  // 1. Import selected new vendors from Tally
  for (const t of diff.onlyInTally) {
    if (!importSet.has(t.guid)) continue;
    try {
      const vendorCode = generateUniqueVendorCode(usedCodes, counterRef);
      const flatAddress = [t.addressLine1, t.addressLine2, t.state, t.pincode].filter(Boolean).join(', ');
      await Vendor.create({
        companyId,
        createdBy: userId || undefined,
        vendorName: t.vendorName,
        companyName: t.vendorName,
        vendorCode,
        creditPeriod: t.creditPeriod || 0,
        email: t.email || '',
        phone: t.phone || '',
        mobile: t.phone || '',
        contactPerson: t.contactPerson || '',
        address: flatAddress,
        gstin: t.gstNumber || '',
        registeredOffice: {
          addressLine1: t.addressLine1 || '',
          addressLine2: t.addressLine2 || '',
          state: t.state || '',
          pincode: t.pincode || '',
          country: t.country || 'India',
        },
        primaryContact: {
          contactPerson: t.contactPerson || '',
          mobileNumber: t.phone || '',
          email: t.email || '',
        },
        financialInfo: {
          gstNumber: t.gstNumber || '',
          panNumber: t.panNumber || '',
        },
        tallySync: {
          guid: t.guid,
          masterId: t.masterId,
          alterId: t.alterId,
          ledgerName: t.vendorName,
          alias: t.alias,
          groupName: t.groupName,
          gstRegistrationType: t.gstRegistrationType,
          openingBalance: t.openingBalance,
          closingBalance: t.closingBalance,
          creditLimit: t.creditLimit,
          lastSyncedAt: now,
        },
      });
      imported += 1;
    } catch (err) {
      errors.push({ name: t.vendorName, action: 'import', message: err.message });
    }
  }

  // 2. Patch only Tally-owned fields on selected modified vendors (preserves ERP-only data)
  for (const m of diff.modified) {
    if (!updateSet.has(m.guid)) continue;
    try {
      const t = m.tally;
      const $set = {
        'tallySync.guid': t.guid,
        'tallySync.masterId': t.masterId,
        'tallySync.alterId': t.alterId,
        'tallySync.ledgerName': t.vendorName,
        'tallySync.alias': t.alias,
        'tallySync.groupName': t.groupName,
        'tallySync.gstRegistrationType': t.gstRegistrationType,
        'tallySync.openingBalance': t.openingBalance,
        'tallySync.closingBalance': t.closingBalance,
        'tallySync.creditLimit': t.creditLimit,
        'tallySync.lastSyncedAt': now,
      };
      if (t.vendorName) {
        $set.vendorName = t.vendorName;
        $set.companyName = t.vendorName;
      }
      if (t.gstNumber) {
        $set['financialInfo.gstNumber'] = t.gstNumber;
        $set.gstin = t.gstNumber;
      }
      if (t.panNumber) $set['financialInfo.panNumber'] = t.panNumber;
      if (t.creditPeriod) $set.creditPeriod = t.creditPeriod;
      if (t.addressLine1) $set['registeredOffice.addressLine1'] = t.addressLine1;
      if (t.addressLine2) $set['registeredOffice.addressLine2'] = t.addressLine2;
      if (t.state) $set['registeredOffice.state'] = t.state;
      if (t.pincode) $set['registeredOffice.pincode'] = t.pincode;
      if (t.country) $set['registeredOffice.country'] = t.country;
      if (t.phone) {
        $set.phone = t.phone;
        $set.mobile = t.phone;
      }
      if (t.email) $set.email = t.email;
      if (t.contactPerson) $set.contactPerson = t.contactPerson;

      const flatAddress = [t.addressLine1, t.addressLine2, t.state, t.pincode].filter(Boolean).join(', ');
      if (flatAddress) $set.address = flatAddress;

      await Vendor.updateOne({ _id: m.erpId, companyId }, { $set });
      updated += 1;
    } catch (err) {
      errors.push({ name: m.tallyName, action: 'update', message: err.message });
    }
  }

  // 3. Remove selected ERP-only vendors
  if (deleteSet.size > 0) {
    const allowedIds = diff.onlyInErp
      .filter((v) => deleteSet.has(String(v._id)))
      .map((v) => v._id);

    if (allowedIds.length > 0) {
      try {
        const delRes = await Vendor.deleteMany({ _id: { $in: allowedIds }, companyId });
        removed = delRes.deletedCount || 0;
      } catch (err) {
        errors.push({ name: 'ERP-only vendors', action: 'remove', message: err.message });
      }
    }
  }

  return { imported, updated, removed, errors };
}

module.exports = {
  DEFAULT_TALLY_URL,
  fetchTallyVendors,
  computeVendorDiff,
  applyVendorSync,
};
