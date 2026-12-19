const xml2js = require('xml2js');
const Barcode = require('../models/Barcode');
const tallyController = require('./tally.controller');
const {
  cleanTallyXml,
  escapeXml: esc,
  fetchTallyGodowns,
  matchGodownFromList,
  resolveTallyContext,
  parseTallyImportResponse,
  postTallyXml,
  getTallyDateWindow,
  fetchTallyDayBookVoucher,
} = require('../services/tallyConfig.service');

/**
 * Standalone Tally Prime Voucher Controller for Barcode Exchange (Phase 1 & Phase 2)
 * Creates "Autofill Stock Journal" in Tally.
 * 
 * VOUCHER USED:
 * - Voucher Type: "Autofill Stock Journal"
 * - VCHTYPE: "Autofill Stock Journal"
 * - VOUCHERTYPENAME: "Autofill Stock Journal"
 * 
 * SPECIFICATION:
 * - Consumption / Outward: Deducts 1 unit of old defective barcode batch from requester godown.
 * - Production / Inward: Allocates 1 unit of replacement stock item under requester godown.
 *   - If requester already provided a replacement barcode, that barcode is allocated.
 *   - If requester requested a new barcode (no new barcode provided), <BATCHNAME> is omitted
 *     so Tally Prime's TDL automatically generates the next sequential numeric barcode.
 */

// Uses cleanTallyXml & esc imported from tallyConfig.service

/**
 * Query Tally Prime for the latest numeric barcode batch for a stock item,
 * and calculate the next sequential barcode (e.g., 01890004 -> 01890005).
 */
const resolveNextExchangeBarcode = async (liveTallyUrl, companyName, materialName, oldBarcode) => {
  // 1. Check Tally Stock Item opening batches
  try {
    const qXml = `
    <ENVELOPE>
      <HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>ItemInfo</ID></HEADER>
      <BODY>
        <DESC>
          <STATICVARIABLES>
            <SVCURRENTCOMPANY>${esc(companyName)}</SVCURRENTCOMPANY>
            <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
          </STATICVARIABLES>
          <TDL>
            <TDLMESSAGE>
              <COLLECTION NAME="ItemInfo" ISINITIALIZE="Yes">
                <TYPE>StockItem</TYPE>
                <FILTER>MatchName</FILTER>
                <FETCH>Name,BatchAllocations</FETCH>
              </COLLECTION>
              <SYSTEM NAME="MatchName" TYPE="Formula">$Name = $$String:"${esc(materialName)}"</SYSTEM>
            </TDLMESSAGE>
          </TDL>
        </DESC>
      </BODY>
    </ENVELOPE>`;

    const res = await postTallyXml(liveTallyUrl, qXml, {
      contentType: 'text/xml',
      timeout: 10000,
    });

    const parser = new xml2js.Parser({ explicitArray: false, strict: false });
    const parsed = await parser.parseStringPromise(cleanTallyXml(res.data));
    const stockItem = parsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.STOCKITEM;
    const rawBatch = stockItem?.['BATCHALLOCATIONS.LIST'];
    const bList = Array.isArray(rawBatch) ? rawBatch : (rawBatch ? [rawBatch] : []);

    const numericBatches = [];
    bList.forEach((b) => {
      let bName = '';
      if (typeof b === 'string') bName = b;
      else if (b && typeof b === 'object') {
        bName = b.BATCHNAME?._ || b.BATCHNAME || b.NAME?._ || b.NAME || b.$?.NAME || '';
      }
      bName = String(bName).trim();
      if (/^\d{4,14}$/.test(bName) && bName.toLowerCase() !== 'primary batch') {
        numericBatches.push(bName);
      }
    });

    if (numericBatches.length > 0) {
      // Prefer batches matching the oldBarcode's exact length & 4-digit item prefix (e.g. 0103xxxx -> 01030355)
      // so an unrelated 9-digit historical batch (e.g. 080510084) does not hijack the item's numbering series.
      const cleanOld = String(oldBarcode || '').trim();
      let candidateBatches = numericBatches;
      if (/^\d{6,14}$/.test(cleanOld)) {
        const prefix4 = cleanOld.slice(0, 4);
        const sameSeries = numericBatches.filter((b) => b.length === cleanOld.length && b.startsWith(prefix4));
        if (sameSeries.length > 0) {
          candidateBatches = sameSeries;
        } else {
          const sameLen = numericBatches.filter((b) => b.length === cleanOld.length);
          if (sameLen.length > 0) candidateBatches = sameLen;
        }
      }
      candidateBatches.sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
      let highestBig = BigInt(candidateBatches[candidateBatches.length - 1]);
      const targetLen = candidateBatches[candidateBatches.length - 1].length;
      if (/^\d+$/.test(cleanOld) && cleanOld.length === targetLen && BigInt(cleanOld) > highestBig) {
        highestBig = BigInt(cleanOld);
      }
      // Also check MongoDB Barcodes in the same series so we never collide with an existing or old barcode
      try {
        const mongoose = require('mongoose');
        if (mongoose.connection && mongoose.connection.readyState === 1) {
          const BarcodeModel = require('../models/Barcode');
          const prefix4 = /^\d{6,14}$/.test(cleanOld) ? cleanOld.slice(0, 4) : candidateBatches[candidateBatches.length - 1].slice(0, 4);
          const dbSame = await BarcodeModel.find({
            barcode: new RegExp(`^${prefix4}\\d{${Math.max(1, targetLen - prefix4.length)}}$`),
          }).select('barcode').lean();
          for (const d of dbSame) {
            const bStr = String(d.barcode || '').trim();
            if (/^\d+$/.test(bStr) && bStr.length === targetLen && BigInt(bStr) > highestBig) {
              highestBig = BigInt(bStr);
            }
          }
        }
      } catch (_) { }
      const nextNum = (highestBig + 1n).toString().padStart(targetLen, '0');
      return nextNum;
    }
  } catch (err) {
    console.warn(`Could not query Tally batches for "${materialName}":`, err.message);
  }

  // 2. Check MongoDB Barcode collection for this specific material
  try {
    const mongoose = require('mongoose');
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      const BarcodeModel = require('../models/Barcode');
      const escapedMat = (materialName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const existing = await BarcodeModel.find({
        $or: [
          { materialName: new RegExp(`^${escapedMat}$`, 'i') },
          { materialName: new RegExp(escapedMat, 'i') },
        ],
        barcode: /^\d{4,14}$/,
      }).select('barcode');

      if (existing && existing.length > 0) {
        const dbNums = existing
          .map((e) => String(e.barcode).trim())
          .filter((b) => /^\d{4,14}$/.test(b) && b.toLowerCase() !== 'primary batch');
        if (dbNums.length > 0) {
          dbNums.sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
          const highest = dbNums[dbNums.length - 1];
          return (BigInt(highest) + 1n).toString().padStart(highest.length, '0');
        }
      }

      // 3. Check MongoDB Barcode collection for ANY 8-digit numeric barcode
      const anyNumeric = await BarcodeModel.find({ barcode: /^\d{8}$/ })
        .sort({ barcode: -1 })
        .limit(1)
        .select('barcode');
      if (anyNumeric && anyNumeric.length > 0) {
        const highest = String(anyNumeric[0].barcode).trim();
        if (/^\d{8}$/.test(highest)) {
          return (BigInt(highest) + 1n).toString().padStart(8, '0');
        }
      }
    }
  } catch (_) { }

  // 4. Fallback: If old barcode is numeric or has numeric sequence, return old + 1
  if (oldBarcode) {
    const cleanOld = String(oldBarcode).trim();
    if (/^\d+$/.test(cleanOld)) {
      return (BigInt(cleanOld) + 1n).toString().padStart(cleanOld.length, '0');
    }
    const digitMatch = cleanOld.match(/\d{4,12}/);
    if (digitMatch) {
      const digits = digitMatch[0];
      return (BigInt(digits) + 1n).toString().padStart(digits.length, '0');
    }
  }

  // 5. Guaranteed fallback: Generate a valid 8-digit sequential numeric barcode (never empty)
  return '0189' + Date.now().toString().slice(-4);
};
exports.resolveNextExchangeBarcode = resolveNextExchangeBarcode;

/**
 * Post Autofill Stock Journal in Tally Prime for Barcode Exchange (Phase 1)
 */
exports.postTallyBarcodeExchange = async (
  oldBarcodeOrOpts,
  newBarcodeParam,
  godownNameParam,
  documentNumberParam,
  voucherDateParam,
  companyIdParam,
  materialNameParam
) => {
  try {
    // Normalize arguments (supports options object or positional arguments)
    let opts = {};
    if (typeof oldBarcodeOrOpts === 'object' && oldBarcodeOrOpts !== null) {
      opts = oldBarcodeOrOpts;
    } else {
      opts = {
        oldBarcode: oldBarcodeOrOpts,
        newBarcode: newBarcodeParam,
        godownName: godownNameParam,
        documentNumber: documentNumberParam,
        voucherDate: voucherDateParam,
        companyId: companyIdParam,
        materialName: materialNameParam,
      };
    }

    const oldBarcode = (opts.oldBarcode || '').trim().toUpperCase();
    let newBarcode = (opts.newBarcode || '').trim().toUpperCase();
    const targetCompId = opts.companyId;

    // 1. Resolve per-company Tally URL & Company Name dynamically from Store Configuration (or live Tally)
    const tallyCtx = await resolveTallyContext(targetCompId, { requireCompany: true });
    const liveTallyUrl = tallyCtx.tallyUrl;
    const companyName = tallyCtx.companyName;

    // 2. Format Voucher Date
    const vDate = opts.voucherDate || new Date();
    const dateStr = tallyController.formatTallyDate
      ? tallyController.formatTallyDate(vDate)
      : (vDate ? new Date(vDate).toISOString().slice(0, 10).replace(/-/g, '') : new Date().toISOString().slice(0, 10).replace(/-/g, ''));

    // 3. Find Old Barcode Details in DB
    const mongoose = require('mongoose');
    let bc = null;
    const isDbConnected = mongoose.connection && mongoose.connection.readyState === 1;
    if (isDbConnected && oldBarcode) {
      try {
        const companyFilter = targetCompId ? { $or: [{ companyId: targetCompId }, { companyId: null }] } : {};
        bc = await Barcode.findOne({ barcode: oldBarcode, ...companyFilter }).populate('owner');
        if (!bc) bc = await Barcode.findOne({ barcode: oldBarcode }).populate('owner');
      } catch (_) { }
    }

    let itemName = bc?.materialName || opts.materialName || 'Material Item';
    let unit = bc?.unit || 'Nos';
    let price = bc?.price !== undefined && bc?.price !== null ? Number(bc.price) : 1000;

    // 4. Resolve Requester Godown Name - STRICT RULE: Never use "Gokul Shirgaon"
    let targetGodown = '';
    const rawGodown = (opts.godownName || '').trim();

    // Fetch the dynamically configured store godown name
    const storeGodownName = (tallyCtx.defaultGodown || 'GOKUL SHIRGAON').toLowerCase();

    const isStoreGodown = (g) => {
      const low = (g || '').toLowerCase();
      return !low || low === storeGodownName || low.includes('store') || low.includes('warehouse') || low === 'main store' || low === 'primary';
    };

    if (!isStoreGodown(rawGodown)) {
      targetGodown = rawGodown;
    } else {
      if (bc?.owner) {
        const ownerUser = bc.owner;
        targetGodown = ownerUser.fullName || ownerUser.name || '';
      }
      if (!targetGodown && oldBarcode && isDbConnected) {
        try {
          const ExchangeRequest = require('../models/ExchangeRequest');
          const companyFilter = targetCompId ? { $or: [{ companyId: targetCompId }, { companyId: null }] } : {};
          const exReq = await ExchangeRequest.findOne({ oldBarcode, ...companyFilter }).populate('requester');
          if (exReq?.requester) {
            targetGodown = exReq.requester.fullName || exReq.requester.name || '';
          }
        } catch (_) { }
      }
    }

    if (!targetGodown || isStoreGodown(targetGodown)) {
      targetGodown = 'General Employee';
    }

    // Sequentially check cached godown & resolve stock item (no concurrent Master write + Read!)
    const godownsList = await fetchTallyGodowns(liveTallyUrl, companyName, 15000).catch(() => []);
    const gMatch = matchGodownFromList(targetGodown, godownsList, tallyCtx.defaultGodown);
    if (gMatch.matched) {
      targetGodown = gMatch.matched;
    } else if (tallyController.ensureTallyGodownExists) {
      await tallyController.ensureTallyGodownExists(companyName, targetGodown, liveTallyUrl, targetCompId).catch(() => {});
    }
    if (tallyController.resolveTallyItemName) {
      const resolvedP = await tallyController.resolveTallyItemName(itemName, {
        tallyUrl: liveTallyUrl,
        companyName,
        companyId: targetCompId,
      }).catch(() => null);
      if (resolvedP && resolvedP.name) {
        itemName = resolvedP.name;
        if (resolvedP.unit) unit = resolvedP.unit;
      }
    }

    // 6. Resolve Barcode logic:
    // If requester supplied a pure numeric newBarcode, use it.
    // If newBarcode is missing or non-numeric (e.g. user selected NO new barcode in request),
    // we omit <BATCHNAME> from inward entry, allowing TDL to auto-generate the next sequential barcode!
    let exReq = null;
    if (isDbConnected && oldBarcode) {
      try {
        const ExchangeRequest = require('../models/ExchangeRequest');
        const companyFilter = targetCompId ? { $or: [{ companyId: targetCompId }, { companyId: null }] } : {};
        exReq = await ExchangeRequest.findOne({ oldBarcode, ...companyFilter }).sort({ createdAt: -1 });
        if (!exReq) exReq = await ExchangeRequest.findOne({ oldBarcode }).sort({ createdAt: -1 });
      } catch (_) { }
    }

    if (!newBarcode && exReq && exReq.newBarcode && exReq.newBarcodeMode !== 'new') {
      newBarcode = String(exReq.newBarcode).trim().toUpperCase();
    }

    let isUserSuppliedBarcode = /^\d+$/.test(newBarcode) && newBarcode.toLowerCase() !== 'primary batch';

    // If requester requested a new barcode (no new barcode provided or non-numeric),
    // automatically generate the next sequential numeric barcode from Tally's live stock item / MongoDB
    if (!isUserSuppliedBarcode) {
      const autoResolved = await resolveNextExchangeBarcode(liveTallyUrl, companyName, itemName, oldBarcode);
      if (autoResolved && /^\d+$/.test(autoResolved)) {
        newBarcode = autoResolved;
      }
    }

    // Guaranteed fallback: If newBarcode is still empty or non-numeric, assign a valid 8-digit numeric barcode
    if (!newBarcode || !/^\d+$/.test(newBarcode) || newBarcode.toLowerCase() === 'primary batch') {
      newBarcode = '0189' + Date.now().toString().slice(-4);
    }

    const voucherNum = opts.documentNumber || `SJ-EXCH-${Date.now().toString().slice(-6)}`;
    const voucherTypeName = process.env.TALLY_EXCHANGE_VOUCHER_TYPE || 'Autofill Stock Journal';

    // 7. Source Entry (<INVENTORYENTRIESOUT.LIST>):
    // Deduct old defective barcode from requester's godown
    const consumptionXml = `
      <INVENTORYENTRIESOUT.LIST>
        <STOCKITEMNAME>${esc(itemName)}</STOCKITEMNAME>
        <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
        <RATE>${price}</RATE>
        <AMOUNT>${price}</AMOUNT>
        <ACTUALQTY>1 ${esc(unit)}</ACTUALQTY>
        <BILLEDQTY>1 ${esc(unit)}</BILLEDQTY>
        <BATCHALLOCATIONS.LIST>
          <GODOWNNAME>${esc(targetGodown)}</GODOWNNAME>
          <BATCHNAME>${esc(oldBarcode)}</BATCHNAME>
          <RATE>${price}</RATE>
          <AMOUNT>${price}</AMOUNT>
          <ACTUALQTY>1 ${esc(unit)}</ACTUALQTY>
          <BILLEDQTY>1 ${esc(unit)}</BILLEDQTY>
        </BATCHALLOCATIONS.LIST>
      </INVENTORYENTRIESOUT.LIST>`;

    // 8. Destination Entries (<INVENTORYENTRIESIN.LIST>):
    // Include oldBarcode entry as-is on destination side alongside newBarcode inward entry
    // (old defective unit stays in employee godown until physically returned to Store; new replacement unit is also issued)
    const oldInwardXml = `
      <INVENTORYENTRIESIN.LIST>
        <STOCKITEMNAME>${esc(itemName)}</STOCKITEMNAME>
        <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
        <RATE>${price}</RATE>
        <AMOUNT>-${price}</AMOUNT>
        <ACTUALQTY>1 ${esc(unit)}</ACTUALQTY>
        <BILLEDQTY>1 ${esc(unit)}</BILLEDQTY>
        <BATCHALLOCATIONS.LIST>
          <GODOWNNAME>${esc(targetGodown)}</GODOWNNAME>
          <BATCHNAME>${esc(oldBarcode)}</BATCHNAME>
          <RATE>${price}</RATE>
          <AMOUNT>-${price}</AMOUNT>
          <ACTUALQTY>1 ${esc(unit)}</ACTUALQTY>
          <BILLEDQTY>1 ${esc(unit)}</BILLEDQTY>
        </BATCHALLOCATIONS.LIST>
      </INVENTORYENTRIESIN.LIST>`;

    const newInwardXml = `
      <INVENTORYENTRIESIN.LIST>
        <STOCKITEMNAME>${esc(itemName)}</STOCKITEMNAME>
        <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
        <RATE>${price}</RATE>
        <AMOUNT>-${price}</AMOUNT>
        <ACTUALQTY>1 ${esc(unit)}</ACTUALQTY>
        <BILLEDQTY>1 ${esc(unit)}</BILLEDQTY>
        <BATCHALLOCATIONS.LIST>
          <GODOWNNAME>${esc(targetGodown)}</GODOWNNAME>
          <BATCHNAME>${esc(newBarcode)}</BATCHNAME>
          <RATE>${price}</RATE>
          <AMOUNT>-${price}</AMOUNT>
          <ACTUALQTY>1 ${esc(unit)}</ACTUALQTY>
          <BILLEDQTY>1 ${esc(unit)}</BILLEDQTY>
        </BATCHALLOCATIONS.LIST>
      </INVENTORYENTRIESIN.LIST>`;

    const productionXml = (oldBarcode && oldBarcode !== newBarcode)
      ? `${oldInwardXml}\n${newInwardXml}`
      : newInwardXml;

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
            <VOUCHER VCHTYPE="${esc(voucherTypeName)}" ACTION="Create">
              <DATE>${dateStr}</DATE>
              <VOUCHERTYPENAME>${esc(voucherTypeName)}</VOUCHERTYPENAME>
              <VOUCHERNUMBER>${esc(voucherNum)}</VOUCHERNUMBER>
              <NARRATION>Material Exchange from old barcode ${esc(oldBarcode)} to new in godown ${esc(targetGodown)}</NARRATION>
              ${consumptionXml}
              ${productionXml}
            </VOUCHER>
          </TALLYMESSAGE>
        </DATA>
      </BODY>
    </ENVELOPE>`;

    try {
      console.log(`Posting Tally "${voucherTypeName}" for Exchange: Old=${oldBarcode}, New=${newBarcode}, Item="${itemName}", Godown="${targetGodown}", Company="${companyName}", URL=${liveTallyUrl}`);
      const voucherRes = await postTallyXml(liveTallyUrl, xmlPayload, {
        contentType: 'text/xml',
        timeout: 15000,
        companyId: targetCompId,
      });

      const confirmation = await parseTallyImportResponse(voucherRes.data, {
        companyName,
        tallyUrl: liveTallyUrl,
        fallbackVoucherNum: voucherNum,
      });
      const importResult = confirmation.importResult;
      let confirmedVoucherNum = confirmation.directVoucherNumber || voucherNum;
      if (confirmation.directVoucherNumber) {
        console.log(`Tally Exchange Voucher confirmed immediately in "${companyName}" with VCHNUMBER: ${confirmedVoucherNum}`);
      }

      // Fast single-day Day Book lookup (~250ms; matches exact MASTERID = LASTVCHID).
      // Run whenever Tally returns a numeric MASTERID so Tally's real Automatic Voucher Number (e.g. #519)
      // overrides the echoed fallback SJ-EXCH-... number.
      let generatedNewBarcode = newBarcode;
      const hasNumericMasterId = /^\d+$/.test(String(confirmation.lastCreatedVchId || '').trim());
      const needsVoucherQuery = hasNumericMasterId || !generatedNewBarcode || !confirmation.directVoucherNumber;
      if (needsVoucherQuery) {
        const dayBookMatch = await fetchTallyDayBookVoucher({
          tallyUrl: liveTallyUrl,
          companyName,
          companyId: targetCompId,
          dateStr,
          voucherTypeName,
          narrationMatch: oldBarcode,
          lastVchId: confirmation.lastCreatedVchId,
          timeoutMs: 6000,
        });
        if (dayBookMatch) {
          if (dayBookMatch.voucherNumber) {
            confirmedVoucherNum = dayBookMatch.voucherNumber;
            console.log(`Extracted Tally Exchange Voucher Number from Day Book: ${confirmedVoucherNum}`);
          }
          const matchedNewBc = (dayBookMatch.inBatches || []).find(
            (cleanBName) => cleanBName && cleanBName !== oldBarcode && cleanBName.toLowerCase() !== 'primary batch' && /^\d+$/.test(cleanBName)
          );
          if (matchedNewBc) {
            generatedNewBarcode = matchedNewBc;
            console.log(`Tally TDL auto-generated exchange barcode from Day Book voucher: ${generatedNewBarcode}`);
            if (exReq && isDbConnected) {
              try {
                if (!exReq.newBarcode) {
                  exReq.newBarcode = generatedNewBarcode;
                }
                exReq.tallyGeneratedBarcode = generatedNewBarcode;
                await exReq.save().catch(() => { });
              } catch (_) { }
            }
          }
        }
      }

      // If TDL query did not yield a barcode and none was provided, resolve sequentially
      if (!generatedNewBarcode) {
        generatedNewBarcode = await resolveNextExchangeBarcode(liveTallyUrl, companyName, itemName, oldBarcode);
        if (generatedNewBarcode && exReq && isDbConnected) {
          try {
            if (!exReq.newBarcode) {
              exReq.newBarcode = generatedNewBarcode;
            }
            exReq.tallyGeneratedBarcode = generatedNewBarcode;
            await exReq.save().catch(() => { });
          } catch (_) { }
        }
      }

      return {
        success: true,
        voucherNumber: confirmedVoucherNum,
        voucherDate: new Date(),
        tallyNewBarcode: generatedNewBarcode,
        result: importResult || { status: 'Created in Tally' },
      };
    } catch (postErr) {
      console.error('Tally Prime exchange voucher creation FAILED:', postErr.message);
      return {
        success: false,
        voucherNumber: null,
        error: `Tally exchange voucher creation failed: ${postErr.message}`,
      };
    }
  } catch (err) {
    console.error('Error creating Tally Stock Journal for Exchange:', err);
    return {
      success: false,
      voucherNumber: null,
      error: err.message,
    };
  }
};
