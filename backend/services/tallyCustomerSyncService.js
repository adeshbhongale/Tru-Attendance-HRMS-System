const xml2js = require('xml2js');
const Customer = require('../models/Customer');
const {
  FALLBACK_TALLY_URL,
  createTallyHttpClient,
  resolveTallyConfig,
  buildPeriodStaticVars,
} = require('./tallyConfigService');

const DEFAULT_TALLY_URL = FALLBACK_TALLY_URL;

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

function buildSundryDebtorsXml(companyName, svFromDate = '', svToDate = '') {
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
    <ID>SundryDebtors</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        ${companyTag}${periodTags}
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="SundryDebtors" ISMODIFY="No">
            <TYPE>Ledger</TYPE>
            <CHILDOF>Sundry Debtors</CHILDOF>
            <BELONGSTO>Yes</BELONGSTO>
            <FETCH>NAME, PARENT, GUID, MASTERID, ALTERID, LEDGERPHONE, LEDGERMOBILE, LEDGERCONTACT, EMAIL, PARTYGSTIN, GSTREGISTRATIONTYPE, LEDGSTREGDETAILS.LIST, LEDSTATENAME, PINCODE, COUNTRYNAME, ADDRESS, OPENINGBALANCE, CLOSINGBALANCE, CREDITLIMIT, BILLCREDITPERIOD, INCOMETAXNUMBER</FETCH>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>`;
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Tally XML occasionally emits illegal XML 1.0 control chars (e.g. &#4;) and bare ampersands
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
  const names = ledger?.['LANGUAGENAME.LIST']?.['NAME.LIST']?.NAME;
  if (Array.isArray(names) && names.length > 1) {
    return names.slice(1).map(textVal).filter(Boolean).join(', ');
  }
  return '';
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

async function fetchTallyCustomers({ companyId = null, tallyUrl = '', companyName = '', svFromDate = '', svToDate = '' } = {}) {
  const cfg = await resolveTallyConfig(companyId);
  const effectiveUrl = tallyUrl || cfg.tallyUrl;
  const configuredCompany = companyName || cfg.companyName;
  const effectiveFrom = svFromDate || cfg.svFromDate;
  const effectiveTo = svToDate || cfg.svToDate;

  const http = createTallyHttpClient(effectiveUrl, 25000);

  // Always check open companies in Tally so we strictly operate on the configured company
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

  const ledRes = await http.post('', buildSundryDebtorsXml(activeCompany, effectiveFrom, effectiveTo));
  const ledParsed = await parseXml(ledRes.data);
  const rawLedgers = ledParsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.LEDGER;
  const ledgerList = Array.isArray(rawLedgers) ? rawLedgers : (rawLedgers ? [rawLedgers] : []);

  const customers = ledgerList
    .map((l) => {
      const customerName = (l?.$?.NAME || textVal(l?.NAME) || '').trim();
      const guid = textVal(l.GUID);
      const addrLines = extractAddressLines(l);
      const addressLine1 = addrLines[0] || '';
      const addressLine2 = addrLines.slice(1).join(', ');
      const gstReg = extractGstRegDetails(l);

      return {
        guid: guid || `name:${normalizeName(customerName)}`,
        masterId: textVal(l.MASTERID),
        alterId: parseInt(textVal(l.ALTERID), 10) || 0,
        customerName,
        alias: extractAlias(l),
        groupName: textVal(l.PARENT) || 'Sundry Debtors',
        gstNumber: gstReg.gstNumber,
        gstRegistrationType: gstReg.gstRegistrationType,
        panNumber: normalizeCode(textVal(l.INCOMETAXNUMBER)),
        creditPeriod: parseCreditDays(textVal(l.BILLCREDITPERIOD)),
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
    .filter((c) => c.customerName);

  return {
    tallyUrl: effectiveUrl,
    companyName: activeCompany,
    periodFrom: cfg.periodFrom,
    periodTo: cfg.periodTo,
    customers,
  };
}

const COMPARED_FIELDS = [
  {
    key: 'customerName',
    label: 'Company Name',
    getErp: (e) => String(e.customerName || '').trim(),
    getTally: (t) => String(t.customerName || '').trim(),
    equal: (a, b) => normalizeName(a) === normalizeName(b),
  },
  {
    key: 'gstNumber',
    label: 'GSTIN',
    getErp: (e) => normalizeCode(e.financialInfo?.gstNumber),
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
];

function computeCustomerDiff(tallyCustomers, erpCustomers) {
  const byGuid = new Map();
  const byGst = new Map();
  const byName = new Map();

  for (const e of erpCustomers) {
    if (e.tallySync?.guid) byGuid.set(e.tallySync.guid, e);
    const gst = normalizeCode(e.financialInfo?.gstNumber);
    if (gst && !byGst.has(gst)) byGst.set(gst, e);
    const nameKey = normalizeName(e.customerName);
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, e);
  }

  const matchedErpIds = new Set();
  const onlyInTally = [];
  const modified = [];
  let inSync = 0;

  for (const t of tallyCustomers) {
    let matched = byGuid.get(t.guid);
    let matchedBy = 'guid';
    if (!matched && t.gstNumber) {
      const candidate = byGst.get(t.gstNumber);
      if (candidate && !matchedErpIds.has(String(candidate._id))) {
        matched = candidate;
        matchedBy = 'gstNumber';
      }
    }
    if (!matched) {
      const candidate = byName.get(normalizeName(t.customerName));
      if (candidate && !matchedErpIds.has(String(candidate._id))) {
        matched = candidate;
        matchedBy = 'customerName';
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
      // Never flag blank Tally values as diffs to avoid wiping ERP-maintained data
      const tallyEmpty = f.skipIfTallyEmpty ? f.skipIfTallyEmpty(tVal) : !tVal;
      if (tallyEmpty) continue;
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
        customerCode: matched.customerCode || '',
        erpName: matched.customerName || '',
        tallyName: t.customerName,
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

  const onlyInErp = erpCustomers
    .filter((e) => !matchedErpIds.has(String(e._id)))
    .map((e) => ({
      _id: String(e._id),
      customerCode: e.customerCode || '',
      customerName: e.customerName || '',
      gstNumber: e.financialInfo?.gstNumber || '',
      state: e.registeredOffice?.state || '',
      pincode: e.registeredOffice?.pincode || '',
    }));

  return {
    summary: {
      tallyTotal: tallyCustomers.length,
      erpTotal: erpCustomers.length,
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

async function generateUniqueCode(companyId, usedCodes, counterRef) {
  let code;
  do {
    counterRef.n += 1;
    code = `CUST-${10000 + counterRef.n}`;
  } while (usedCodes.has(code));
  usedCodes.add(code);
  return code;
}

async function applyCustomerSync({ companyId, userId, tallyCustomers, importGuids = [], updateGuids = [], deleteIds = [] }) {
  const erpCustomers = await Customer.find({ companyId }).lean();
  const diff = computeCustomerDiff(tallyCustomers, erpCustomers);

  const importSet = new Set(importGuids);
  const updateSet = new Set(updateGuids);
  const deleteSet = new Set(deleteIds.map(String));
  const now = new Date();

  const usedCodes = new Set(erpCustomers.map((c) => c.customerCode).filter(Boolean));
  const counterRef = { n: erpCustomers.length };

  let imported = 0;
  let updated = 0;
  let removed = 0;
  const errors = [];

  // 1. Import selected new customers from Tally
  for (const t of diff.onlyInTally) {
    if (!importSet.has(t.guid)) continue;
    try {
      const customerCode = await generateUniqueCode(companyId, usedCodes, counterRef);
      const flatAddress = [t.addressLine1, t.addressLine2, t.state, t.pincode].filter(Boolean).join(', ');
      await Customer.create({
        companyId,
        createdBy: userId || undefined,
        customerName: t.customerName,
        customerCode,
        creditPeriod: t.creditPeriod || 0,
        email: t.email || '',
        phone: t.phone || '',
        contactPerson: t.contactPerson || '',
        address: flatAddress,
        registeredOffice: {
          addressLine1: t.addressLine1 || '',
          addressLine2: t.addressLine2 || '',
          state: t.state || '',
          pincode: t.pincode || '',
          country: t.country || 'India',
        },
        financialInfo: {
          gstNumber: t.gstNumber || '',
          panNumber: t.panNumber || '',
        },
        tallySync: {
          guid: t.guid,
          masterId: t.masterId,
          alterId: t.alterId,
          ledgerName: t.customerName,
          alias: t.alias,
          groupName: t.groupName,
          gstRegistrationType: t.gstRegistrationType,
          openingBalance: t.openingBalance,
          closingBalance: t.closingBalance,
          lastSyncedAt: now,
        },
      });
      imported += 1;
    } catch (err) {
      errors.push({ name: t.customerName, action: 'import', message: err.message });
    }
  }

  // 2. Patch only Tally-owned fields on selected modified customers (preserves ERP-only data)
  for (const m of diff.modified) {
    if (!updateSet.has(m.guid)) continue;
    try {
      const t = m.tally;
      const $set = {
        'tallySync.guid': t.guid,
        'tallySync.masterId': t.masterId,
        'tallySync.alterId': t.alterId,
        'tallySync.ledgerName': t.customerName,
        'tallySync.alias': t.alias,
        'tallySync.groupName': t.groupName,
        'tallySync.gstRegistrationType': t.gstRegistrationType,
        'tallySync.openingBalance': t.openingBalance,
        'tallySync.closingBalance': t.closingBalance,
        'tallySync.lastSyncedAt': now,
      };
      if (t.customerName) $set.customerName = t.customerName;
      if (t.gstNumber) $set['financialInfo.gstNumber'] = t.gstNumber;
      if (t.panNumber) $set['financialInfo.panNumber'] = t.panNumber;
      if (t.creditPeriod) $set.creditPeriod = t.creditPeriod;
      if (t.addressLine1) $set['registeredOffice.addressLine1'] = t.addressLine1;
      if (t.addressLine2) $set['registeredOffice.addressLine2'] = t.addressLine2;
      if (t.state) $set['registeredOffice.state'] = t.state;
      if (t.pincode) $set['registeredOffice.pincode'] = t.pincode;
      if (t.country) $set['registeredOffice.country'] = t.country;

      const flatAddress = [t.addressLine1, t.addressLine2, t.state, t.pincode].filter(Boolean).join(', ');
      if (flatAddress) $set.address = flatAddress;

      await Customer.updateOne({ _id: m.erpId, companyId }, { $set });
      updated += 1;
    } catch (err) {
      errors.push({ name: m.tallyName, action: 'update', message: err.message });
    }
  }

  // 3. Remove selected ERP-only customers (strictly restricted to diff.onlyInErp for this company)
  if (deleteSet.size > 0) {
    const allowedIds = diff.onlyInErp
      .filter((c) => deleteSet.has(String(c._id)))
      .map((c) => c._id);

    if (allowedIds.length > 0) {
      try {
        const delRes = await Customer.deleteMany({ _id: { $in: allowedIds }, companyId });
        removed = delRes.deletedCount || 0;
      } catch (err) {
        errors.push({ name: 'ERP-only customers', action: 'remove', message: err.message });
      }
    }
  }

  return { imported, updated, removed, errors };
}

module.exports = {
  DEFAULT_TALLY_URL,
  fetchTallyCustomers,
  computeCustomerDiff,
  applyCustomerSync,
};
