const xml2js = require('xml2js');
const Barcode = require('../models/Barcode');
const tallyController = require('./tally.controller');
const {
  cleanTallyXml,
  escapeXml: escXml,
  fetchTallyGodowns,
  fetchTallyStockItems,
  matchGodownFromList,
  matchStockItemFromList,
  resolveTallyContext,
  parseTallyImportResponse,
  postTallyXml,
  fetchTallyDayBookVoucher,
} = require('../services/tallyConfig.service');

// 5-minute cache for individual customer ledger details so repeated DC FOC vouchers avoid extra Tally roundtrips
const customerLedgerCache = new Map();
const CUSTOMER_CACHE_TTL_MS = 5 * 60 * 1000;

exports.fetchTallyCustomersList = async (companyId = null) => {
  const ctx = await resolveTallyContext(companyId);
  const liveTallyUrl = ctx.tallyUrl;
  const companyName = ctx.companyName;
  const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false, strict: false });

  if (ctx.offline) {
    return { success: false, offline: true, customers: [], message: `Tally Prime server (${liveTallyUrl}) is offline or unreachable.` };
  }
  if (!companyName) {
    return { success: false, offline: false, customers: [], message: 'No Tally company is configured in Tally Configuration or open in Tally Prime.' };
  }

  const LEDGER_QUERY = `
  <ENVELOPE>
    <HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>LedgersCollection</ID></HEADER>
    <BODY>
      <DESC>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>${escXml(companyName.trim())}</SVCURRENTCOMPANY>
          <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
        </STATICVARIABLES>
        <TDL><TDLMESSAGE><COLLECTION NAME="LedgersCollection" ISINITIALIZE="Yes"><TYPE>Ledger</TYPE><FETCH>Name, Parent</FETCH></COLLECTION></TDLMESSAGE></TDL>
      </DESC>
    </BODY>
  </ENVELOPE>`;

  const ledgerResponse = await postTallyXml(liveTallyUrl, LEDGER_QUERY, {
    contentType: 'text/xml',
    timeout: 15000,
    companyId,
  });

  let customers = [];
  try {
    const parsedData = await parser.parseStringPromise(cleanTallyXml(ledgerResponse.data));
    const ledgersObj = parsedData?.ENVELOPE?.BODY?.DATA?.COLLECTION?.LEDGER;
    if (ledgersObj) {
      const ledgers = Array.isArray(ledgersObj) ? ledgersObj : [ledgersObj];
      for (const ledger of ledgers) {
        let name = '';
        let parent = '';
        if (ledger.NAME) name = typeof ledger.NAME === 'object' ? ledger.NAME._ : ledger.NAME;
        else if (ledger.$ && ledger.$.NAME) name = ledger.$.NAME;
        if (ledger.PARENT) parent = typeof ledger.PARENT === 'object' ? ledger.PARENT._ : ledger.PARENT;
        if (parent && (parent.toLowerCase().includes('debtor') || parent.toLowerCase().includes('customer') || parent.toLowerCase() === 'sundry debtors')) {
          if (name) customers.push(String(name).trim());
        }
      }
    }
  } catch (parseErr) {
    const rawData = String(ledgerResponse.data || '');
    const ledgerMatches = [...rawData.matchAll(/<LEDGER\b[^>]*>([\s\S]*?)<\/LEDGER>/gi)];
    for (const m of ledgerMatches) {
      const block = m[1];
      const nameMatch = block.match(/<NAME[^>]*>([\s\S]*?)<\/NAME>/i) || block.match(/NAME="([^"]+)"/i);
      const parentMatch = block.match(/<PARENT[^>]*>([\s\S]*?)<\/PARENT>/i);
      const name = nameMatch ? nameMatch[1].replace(/<[^>]+>/g, '').trim() : '';
      const parent = parentMatch ? parentMatch[1].replace(/<[^>]+>/g, '').trim() : '';
      if (parent && (parent.toLowerCase().includes('debtor') || parent.toLowerCase().includes('customer') || parent.toLowerCase() === 'sundry debtors')) {
        if (name) customers.push(name);
      }
    }
  }
  customers = [...new Set(customers.filter(Boolean))];
  return { success: true, customers };
};

exports.getTallyCustomers = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const result = await exports.fetchTallyCustomersList(companyId);
    return res.json(result);
  } catch (error) {
    console.error('Error fetching Tally customers:', error.message);
    return res.json({ success: false, customers: [], message: 'Failed to retrieve Tally customers.' });
  }
};

exports.postTallyDeliveryNote = async (barcodeStr, customerName, documentNumber, voucherDate, companyId = null) => {
  const ctx = await resolveTallyContext(companyId, { requireCompany: true });
  const liveTallyUrl = ctx.tallyUrl;
  const companyName = ctx.companyName;
  const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false, strict: false });

  // 2. Fetch customer master details from Tally Prime using fast Object export (~95ms vs 15s Collection scan)
  let addressLines = [];
  let stateName = 'Goa';
  let gstin = '';
  let gstRegType = 'Consumer';

  const custCacheKey = `${liveTallyUrl}::${companyName.trim().toLowerCase()}::${String(customerName || '').trim().toLowerCase()}`;
  const cachedCust = process.env.NODE_ENV !== 'test' ? customerLedgerCache.get(custCacheKey) : null;
  if (cachedCust && cachedCust.expiresAt > Date.now()) {
    addressLines = [...cachedCust.addressLines];
    stateName = cachedCust.stateName;
    gstin = cachedCust.gstin;
    gstRegType = cachedCust.gstRegType;
  } else {
    const CUSTOMER_QUERY = `
  <ENVELOPE>
    <HEADER>
      <VERSION>1</VERSION>
      <TALLYREQUEST>Export</TALLYREQUEST>
      <TYPE>Object</TYPE>
      <SUBTYPE>Ledger</SUBTYPE>
      <ID TYPE="Name">${escXml((customerName || '').trim())}</ID>
    </HEADER>
    <BODY>
      <DESC>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>${escXml(companyName.trim())}</SVCURRENTCOMPANY>
          <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
        </STATICVARIABLES>
        <FETCHLIST>
          <FETCH>Name</FETCH>
          <FETCH>Parent</FETCH>
          <FETCH>Address</FETCH>
          <FETCH>PartyGSTIN</FETCH>
          <FETCH>GSTRegistrationType</FETCH>
          <FETCH>CountryName</FETCH>
          <FETCH>StateName</FETCH>
          <FETCH>PinCode</FETCH>
          <FETCH>LedGSTRegDetails.List</FETCH>
        </FETCHLIST>
      </DESC>
    </BODY>
  </ENVELOPE>`;

    try {
      const custResponse = await postTallyXml(liveTallyUrl, CUSTOMER_QUERY, {
        contentType: 'text/xml',
        timeout: 5000,
        companyId,
      });

      const parsedCust = await parser.parseStringPromise(cleanTallyXml(custResponse.data));
      const ledgerObj =
        parsedCust?.ENVELOPE?.BODY?.DATA?.TALLYMESSAGE?.LEDGER ||
        parsedCust?.ENVELOPE?.BODY?.DATA?.COLLECTION?.LEDGER;
      if (ledgerObj) {
        if (ledgerObj['ADDRESS.LIST']) {
          const rawAddr = ledgerObj['ADDRESS.LIST'].ADDRESS;
          const addrs = Array.isArray(rawAddr) ? rawAddr : (rawAddr ? [rawAddr] : []);
          addressLines = addrs.map(a => typeof a === 'object' ? a._ : a).filter(Boolean);
        }
        const pincode = ledgerObj.PINCODE?._ || ledgerObj.PINCODE || '';
        if (pincode && !addressLines.some(line => line.includes(pincode))) {
          addressLines.push(pincode);
        }

        gstin = ledgerObj.PARTYGSTIN?._ || ledgerObj.PARTYGSTIN || '';
        gstRegType = ledgerObj.GSTREGISTRATIONTYPE?._ || ledgerObj.GSTREGISTRATIONTYPE || 'Consumer';

        if (ledgerObj['LEDGSTREGDETAILS.LIST']) {
          const regDetails = Array.isArray(ledgerObj['LEDGSTREGDETAILS.LIST'])
            ? ledgerObj['LEDGSTREGDETAILS.LIST'][0]
            : ledgerObj['LEDGSTREGDETAILS.LIST'];
          if (regDetails && typeof regDetails === 'object') {
            if (regDetails.STATE) {
              stateName = typeof regDetails.STATE === 'object' ? regDetails.STATE._ : regDetails.STATE;
            }
            if (!gstin && regDetails.GSTIN) {
              gstin = typeof regDetails.GSTIN === 'object' ? regDetails.GSTIN._ : regDetails.GSTIN;
            }
            if (gstRegType === 'Consumer' && regDetails.GSTREGISTRATIONTYPE) {
              gstRegType = typeof regDetails.GSTREGISTRATIONTYPE === 'object'
                ? regDetails.GSTREGISTRATIONTYPE._
                : regDetails.GSTREGISTRATIONTYPE;
            }
          }
        }
        if (process.env.NODE_ENV !== 'test') {
          customerLedgerCache.set(custCacheKey, {
            addressLines: [...addressLines],
            stateName,
            gstin,
            gstRegType,
            expiresAt: Date.now() + CUSTOMER_CACHE_TTL_MS,
          });
        }
      }
    } catch (custErr) {
      console.warn(`Could not fetch details for customer ${customerName} from Tally:`, custErr.message);
    }
  }

  // 3. Fetch barcode details from Tally or MongoDB
  const query = companyId ? { barcode: barcodeStr, companyId } : { barcode: barcodeStr };
  const bc = await Barcode.findOne(query).populate('owner');
  if (!bc) {
    throw new Error(`Barcode ${barcodeStr} not found in database.`);
  }

  let itemName = bc.materialName;
  let godownName = (bc.owner && bc.owner.fullName) ? bc.owner.fullName : ctx.defaultGodown;
  if (godownName && godownName.toLowerCase().includes('gokul')) {
    godownName = ctx.defaultGodown;
  }
  let unit = bc.unit || 'Nos';
  let price = bc.price || 1000;

  // Resolve exact Tally stock item name & unit via cached StockItems list (0ms cache hit; avoids slow full-DB barcode scans)
  if (itemName) {
    try {
      const stockItemsList = await fetchTallyStockItems(liveTallyUrl, companyName, 5000).catch(() => []);
      const sMatch = matchStockItemFromList(itemName, stockItemsList);
      if (sMatch) {
        itemName = sMatch.name;
        if (sMatch.unit) unit = sMatch.unit;
      }
    } catch (_) {}
  } else {
    try {
      const tallyDetails = await tallyController.getBarcodeTallyDetails(barcodeStr, companyId);
      if (tallyDetails) {
        if (tallyDetails.itemName) itemName = tallyDetails.itemName;
        if (tallyDetails.godown && !(bc.owner && bc.owner.fullName)) {
          godownName = tallyDetails.godown;
        }
        if (tallyDetails.unit) unit = tallyDetails.unit;
        if (tallyDetails.price !== undefined && tallyDetails.price !== null) price = tallyDetails.price;
      }
    } catch (err) {
      console.warn(`Could not fetch live Tally details for barcode ${barcodeStr}, using fallback database details.`);
    }
  }

  // Match against live Tally godowns or ensure the employee godown exists in Tally so Delivery Note never fails with "Godown does not exist"
  try {
    const godownsList = await fetchTallyGodowns(liveTallyUrl, companyName, 2500).catch(() => []);
    const gMatch = matchGodownFromList(godownName || ctx.defaultGodown, godownsList, ctx.defaultGodown);
    if (gMatch.matched) {
      godownName = gMatch.matched;
    } else if (godownName && tallyController.ensureTallyGodownExists) {
      await tallyController.ensureTallyGodownExists(companyName, godownName, liveTallyUrl, companyId).catch(() => {});
    }
  } catch (_) {
    // non-fatal; proceed with resolved godownName
  }

  // Format Date (YYYYMMDD) - Use actual transaction / voucher date
  const dateStr = tallyController.formatTallyDate ? tallyController.formatTallyDate(voucherDate) : new Date().toISOString().slice(0, 10).replace(/-/g, '');

  const cgstRate = 9;
  const sgstRate = 9;
  const cgstAmount = Number((price * (cgstRate / 100)).toFixed(2));
  const sgstAmount = Number((price * (sgstRate / 100)).toFixed(2));
  const totalAmount = Number((price + cgstAmount + sgstAmount).toFixed(2));

  // Resolve CGST/SGST, Voucher Type & Sales ledger names dynamically from Tally Configuration (or defaults)
  const cgstLedgerName = ctx.cgstLedgerName || 'CGST';
  const sgstLedgerName = ctx.sgstLedgerName || 'SGST';
  const dcFocVoucherType = ctx.dcFocVoucherType || 'Delivery Note';
  const salesLedgerName = ctx.salesLedgerName || 'IGST LUT Sales 0.10%';

  const esc = (str) => (str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const safeDocNumber = (documentNumber && String(documentNumber).trim())
    ? String(documentNumber).trim()
    : `DC-FOC-${(barcodeStr || Date.now().toString().slice(-6))}`;

  const escCustomer = esc(customerName);
  const escItemName = esc(itemName);
  const escGodown = esc(godownName);
  const escBarcode = esc(barcodeStr);
  const escUnit = esc(unit);
  const escDocNumber = esc(safeDocNumber);
  const escGstin = esc(gstin);
  const escGstRegType = esc(gstRegType);
  const escState = esc(stateName);

  const addressXmlLines = addressLines.length > 0
    ? addressLines.map(line => `<BASICBUYERADDRESS>${esc(line)}</BASICBUYERADDRESS>`).join('\n              ')
    : `<BASICBUYERADDRESS>${escCustomer}</BASICBUYERADDRESS>`;

  const xmlPayload = `
  <ENVELOPE>
    <HEADER>
      <VERSION>1</VERSION>
      <TALLYREQUEST>Import</TALLYREQUEST>
      <TYPE>Data</TYPE>
      <ID>Vouchers</ID>
    </HEADER>
    <BODY>
      <DESC>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>${esc(companyName)}</SVCURRENTCOMPANY>
        </STATICVARIABLES>
      </DESC>
      <DATA>
        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER VCHTYPE="${esc(dcFocVoucherType)}" ACTION="Create">
            <DATE>${dateStr}</DATE>
            <VOUCHERTYPENAME>${esc(dcFocVoucherType)}</VOUCHERTYPENAME>
            <VOUCHERNUMBER>${escDocNumber}</VOUCHERNUMBER>
            <PROVIDEGSTDETAILS>Yes</PROVIDEGSTDETAILS>
            <PARTYLEDGERNAME>${escCustomer}</PARTYLEDGERNAME>
            <PARTYNAME>${escCustomer}</PARTYNAME>
            <STATENAME>${escState}</STATENAME>
            <PLACEOFSUPPLY>${escState}</PLACEOFSUPPLY>
            <EFFECTIVEDATE>${dateStr}</EFFECTIVEDATE>
            <GSTREGISTRATIONTYPE>${escGstRegType}</GSTREGISTRATIONTYPE>
            <PARTYGSTIN>${escGstin}</PARTYGSTIN>
            
            <!-- Despatch/Delivery Details -->
            <BASICSHIPPEDBY>${esc(companyName)}</BASICSHIPPEDBY>
            <BASICSHIPDOCUMENTNO>${escDocNumber}</BASICSHIPDOCUMENTNO>
            <BASICSHIPDESTINATION>${escState}</BASICSHIPDESTINATION>
            <BASICBILLOFLADINGNO>LR-${escDocNumber}</BASICBILLOFLADINGNO>
            <BASICBILLOFLADINGDATE>${dateStr}</BASICBILLOFLADINGDATE>
            
            <!-- Order Details -->
            <BASICORDERREF>ORD-${escBarcode}</BASICORDERREF>
            <BASICORDERDATE>${dateStr}</BASICORDERDATE>
            
            <!-- Buyer Details -->
            <BASICBUYERNAME>${escCustomer}</BASICBUYERNAME>
            <BASICBUYERADDRESS.LIST TYPE="String">
              ${addressXmlLines}
            </BASICBUYERADDRESS.LIST>
            <BASICBUYERSSALESTAXNO>${escGstin}</BASICBUYERSSALESTAXNO>
            <BASICBUYERSTATE>${escState}</BASICBUYERSTATE>

            <NARRATION>Delivery Note created for conversion of Barcode ${escBarcode} to DC FOC</NARRATION>

            <!-- Customer Ledger Entry (Debit) -->
            <LEDGERENTRIES.LIST>
              <LEDGERNAME>${escCustomer}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-${totalAmount}</AMOUNT>
            </LEDGERENTRIES.LIST>

            <!-- CGST Ledger Entry (Credit) -->
            <LEDGERENTRIES.LIST>
              <LEDGERNAME>${esc(cgstLedgerName)}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>${cgstAmount}</AMOUNT>
            </LEDGERENTRIES.LIST>

            <!-- SGST Ledger Entry (Credit) -->
            <LEDGERENTRIES.LIST>
              <LEDGERNAME>${esc(sgstLedgerName)}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>${sgstAmount}</AMOUNT>
            </LEDGERENTRIES.LIST>

            <!-- Inventory Entry (Outward / Credit) -->
            <ALLINVENTORYENTRIES.LIST>
              <STOCKITEMNAME>${escItemName}</STOCKITEMNAME>${(() => {
                const descCustomer = String(bc?.customerName || customerName || '').trim();
                if (!descCustomer) return '';
                return `
              <BASICUSERDESCRIPTION.LIST TYPE="String">
                <BASICUSERDESCRIPTION>${esc(descCustomer)}</BASICUSERDESCRIPTION>
              </BASICUSERDESCRIPTION.LIST>`;
              })()}
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <RATE>${price}/${escUnit}</RATE>
              <AMOUNT>${price}</AMOUNT>
              <ACTUALQTY>1 ${escUnit}</ACTUALQTY>
              <BILLEDQTY>1 ${escUnit}</BILLEDQTY>
              <BATCHALLOCATIONS.LIST>
                <GODOWNNAME>${escGodown}</GODOWNNAME>
                <BATCHNAME>${escBarcode}</BATCHNAME>
                <AMOUNT>${price}</AMOUNT>
                <ACTUALQTY>1 ${escUnit}</ACTUALQTY>
                <BILLEDQTY>1 ${escUnit}</BILLEDQTY>
                <ORDERNO>1</ORDERNO>
              </BATCHALLOCATIONS.LIST>
              <ACCOUNTINGALLOCATIONS.LIST>
                <LEDGERNAME>${esc(salesLedgerName)}</LEDGERNAME>
                <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
                <AMOUNT>${price}</AMOUNT>
              </ACCOUNTINGALLOCATIONS.LIST>
            </ALLINVENTORYENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
      </DATA>
    </BODY>
  </ENVELOPE>`;

  console.log(`Posting Tally Delivery Note for barcode ${barcodeStr} to customer ${customerName} (Company: "${companyName}", URL: ${liveTallyUrl})...`);
  const voucherRes = await postTallyXml(liveTallyUrl, xmlPayload, {
    contentType: 'text/xml',
    timeout: 15000,
    companyId,
  });

  const confirmation = await parseTallyImportResponse(voucherRes.data, { companyName, tallyUrl: liveTallyUrl });
  const hasNumericMasterId = /^\d+$/.test(String(confirmation.lastCreatedVchId || '').trim());

  // Always check fast single-day Day Book (~250ms) when Tally returned a numeric MASTERID, because Tally Automatic
  // Voucher Numbering assigns the real Delivery Note number (e.g. #199) even when IMPORTRESULT echoes our fallback tag.
  if (hasNumericMasterId || !confirmation.directVoucherNumber) {
    const dayBookMatch = await fetchTallyDayBookVoucher({
      tallyUrl: liveTallyUrl,
      companyName,
      companyId,
      dateStr,
      voucherTypeName: dcFocVoucherType,
      narrationMatch: barcodeStr,
      lastVchId: confirmation.lastCreatedVchId,
      timeoutMs: 6000,
    });
    if (dayBookMatch && dayBookMatch.voucherNumber) {
      console.log(`Extracted Tally Delivery Note voucher number for ${barcodeStr}: ${dayBookMatch.voucherNumber}`);
      return dayBookMatch.voucherNumber;
    }
  }

  return confirmation.directVoucherNumber || confirmation.confirmedVoucherNumber || true;
};
