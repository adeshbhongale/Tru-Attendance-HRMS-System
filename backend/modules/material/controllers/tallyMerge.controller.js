const Barcode = require('../models/Barcode');
const tallyController = require('./tally.controller');
const {
  escapeXml: esc,
  fetchTallyGodowns,
  fetchTallyStockItems,
  matchStockItemFromList,
  matchGodownFromList,
  resolveTallyContext,
  parseTallyImportResponse,
  postTallyXml,
  fetchTallyDayBookVoucher,
} = require('../services/tallyConfig.service');

/**
 * Standalone Tally Prime Voucher Controller for Barcode Merge (Phase 1 & Phase 2)
 * Creates "Autofill Stock Journal" in Tally.
 *
 * SPECIFICATION:
 * - Consumption / Outward: Deducts 1 unit per child barcode batch from requester godown.
 * - Production / Inward: Allocates combined qty under parent barcode in requester godown.
 *   - If parentBarcodeMode === 'existing': uses the user-selected parent barcode as BATCHNAME.
 *   - If parentBarcodeMode === 'new': auto-generates next sequential numeric barcode via TDL.
 */

/**
 * Post Autofill Stock Journal in Tally Prime for Barcode Merge
 * @param {Object} opts - Options object
 * @param {string[]} opts.childBarcodes - Array of child barcode strings being merged
 * @param {string} opts.parentBarcode - The parent barcode (existing selected or will be auto-generated)
 * @param {string} opts.parentBarcodeMode - 'existing' or 'new'
 * @param {string} opts.godownName - Requester godown name
 * @param {string} opts.materialName - Material/stock item name
 * @param {Date} opts.voucherDate - Voucher date
 * @param {string} opts.companyId - Company ID for multi-tenant
 * @returns {{ success: boolean, voucherNumber: string, tallyNewBarcode: string }}
 */
exports.postTallyBarcodeMerge = async (opts) => {
  try {
    const childBarcodes = (opts.childBarcodes && opts.childBarcodes.length > 0) ? opts.childBarcodes : (opts.mergeBarcodes || []);
    let parentBarcode = (opts.parentBarcode || '').trim().toUpperCase();
    const parentBarcodeMode = opts.parentBarcodeMode || 'existing';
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

    // 3. Find child barcode details in DB
    const mongoose = require('mongoose');
    const isDbConnected = mongoose.connection && mongoose.connection.readyState === 1;
    let childBarcodeDocs = [];
    if (isDbConnected && childBarcodes.length > 0) {
      try {
        const companyFilter = targetCompId ? { $or: [{ companyId: targetCompId }, { companyId: null }] } : {};
        childBarcodeDocs = await Barcode.find({ barcode: { $in: childBarcodes }, ...companyFilter }).populate('owner');
        if (childBarcodeDocs.length === 0) {
          childBarcodeDocs = await Barcode.find({ barcode: { $in: childBarcodes } }).populate('owner');
        }
      } catch (_) { }
    }

    // Determine item name from first child barcode or opts
    let itemName = opts.materialName || (childBarcodeDocs[0]?.materialName) || 'Material Item';
    let unit = childBarcodeDocs[0]?.unit || 'Nos';
    let price = childBarcodeDocs[0]?.price !== undefined && childBarcodeDocs[0]?.price !== null ? Number(childBarcodeDocs[0].price) : 1000;

    // 4. Resolve Requester Godown Name dynamically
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
      if (childBarcodeDocs[0]?.owner) {
        const ownerUser = childBarcodeDocs[0].owner;
        targetGodown = ownerUser.fullName || ownerUser.name || '';
      }
    }

    if (!targetGodown || isStoreGodown(targetGodown)) {
      targetGodown = 'General Employee';
    }

    // Fetch godowns & stock items SEQUENTIALLY (backed by 5m cache) & only create godown if missing
    const godownsList = await fetchTallyGodowns(liveTallyUrl, companyName, 15000).catch(() => []);
    const existingGodown = matchGodownFromList(targetGodown, godownsList, tallyCtx.defaultGodown);
    if (!existingGodown.matched && tallyController.ensureTallyGodownExists) {
      await tallyController.ensureTallyGodownExists(companyName, targetGodown, liveTallyUrl, targetCompId).catch(() => {});
      godownsList.push(targetGodown);
    }
    const stockItemsList = await fetchTallyStockItems(liveTallyUrl, companyName, 15000).catch(() => []);

    const resolvedP = matchStockItemFromList(itemName, stockItemsList);
    if (resolvedP && resolvedP.name) {
      itemName = resolvedP.name;
      if (resolvedP.unit) unit = resolvedP.unit;
    }

    // 6. Resolve parent barcode for production entry
    if (parentBarcodeMode === 'new' && !parentBarcode) {
      try {
        const tallyExchangeController = require('./tallyExchange.controller');
        if (tallyExchangeController.resolveNextExchangeBarcode) {
          const autoResolved = await tallyExchangeController.resolveNextExchangeBarcode(liveTallyUrl, companyName, itemName, childBarcodes[0]);
          if (autoResolved && /^\d+$/.test(autoResolved)) {
            parentBarcode = autoResolved;
          }
        }
      } catch (_) { }

      if (!parentBarcode || !/^\d+$/.test(parentBarcode)) {
        parentBarcode = '0189' + Date.now().toString().slice(-4);
      }

      while (childBarcodes.includes(parentBarcode)) {
        parentBarcode = (BigInt(parentBarcode) + 1n).toString().padStart(parentBarcode.length, '0');
      }
    }

    const voucherNum = opts.documentNumber || `SJ-MERGE-${Date.now().toString().slice(-6)}`;
    const voucherTypeName = process.env.TALLY_MERGE_VOUCHER_TYPE || 'Autofill Stock Journal';

    // 7. Build Consumption Entries for each child barcode
    let consumptionXml = '';
    for (const childBc of childBarcodes) {
      const childDoc = childBarcodeDocs.find(d => d.barcode === childBc);
      let childItemName = childDoc?.materialName || itemName;
      let childUnit = childDoc?.unit || unit;
      let childPrice = childDoc?.price !== undefined && childDoc?.price !== null ? Number(childDoc.price) : price;

      const resolved = matchStockItemFromList(childItemName, stockItemsList);
      if (resolved && resolved.name) {
        childItemName = resolved.name;
        if (resolved.unit) childUnit = resolved.unit;
      }

      const gMatch = matchGodownFromList(childDoc?.godown || targetGodown, godownsList, tallyCtx.defaultGodown);
      const resolvedGodown = gMatch.matched || childDoc?.godown || targetGodown;

      consumptionXml += `
      <INVENTORYENTRIESOUT.LIST>
        <STOCKITEMNAME>${esc(childItemName)}</STOCKITEMNAME>
        <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
        <RATE>${childPrice}</RATE>
        <AMOUNT>${childPrice}</AMOUNT>
        <ACTUALQTY>1 ${esc(childUnit)}</ACTUALQTY>
        <BILLEDQTY>1 ${esc(childUnit)}</BILLEDQTY>
        <BATCHALLOCATIONS.LIST>
          <GODOWNNAME>${esc(resolvedGodown)}</GODOWNNAME>
          <BATCHNAME>${esc(childBc)}</BATCHNAME>
          <RATE>${childPrice}</RATE>
          <AMOUNT>${childPrice}</AMOUNT>
          <ACTUALQTY>1 ${esc(childUnit)}</ACTUALQTY>
          <BILLEDQTY>1 ${esc(childUnit)}</BILLEDQTY>
        </BATCHALLOCATIONS.LIST>
      </INVENTORYENTRIESOUT.LIST>`;
    }

    // 8. Build Production Entry for the parent barcode
    let totalPrice = childBarcodeDocs.reduce((sum, d) => sum + (d.price !== undefined && d.price !== null ? Number(d.price) : price), 0);
    if (totalPrice === 0) totalPrice = price * childBarcodes.length;

    const destMatch = matchGodownFromList(targetGodown, godownsList, tallyCtx.defaultGodown);
    const resolvedDestGodown = destMatch.matched || targetGodown;

    const productionXml = `
      <INVENTORYENTRIESIN.LIST>
        <STOCKITEMNAME>${esc(itemName)}</STOCKITEMNAME>
        <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
        <RATE>${totalPrice}</RATE>
        <AMOUNT>-${totalPrice}</AMOUNT>
        <ACTUALQTY>1 ${esc(unit)}</ACTUALQTY>
        <BILLEDQTY>1 ${esc(unit)}</BILLEDQTY>
        <BATCHALLOCATIONS.LIST>
          <GODOWNNAME>${esc(resolvedDestGodown)}</GODOWNNAME>
          <BATCHNAME>${esc(parentBarcode)}</BATCHNAME>
          <RATE>${totalPrice}</RATE>
          <AMOUNT>-${totalPrice}</AMOUNT>
          <ACTUALQTY>1 ${esc(unit)}</ACTUALQTY>
          <BILLEDQTY>1 ${esc(unit)}</BILLEDQTY>
        </BATCHALLOCATIONS.LIST>
      </INVENTORYENTRIESIN.LIST>`;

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
              <NARRATION>Merged barcodes (${esc(childBarcodes.join(', '))}) into parent barcode ${esc(parentBarcode)} in godown ${esc(targetGodown)}</NARRATION>
              ${consumptionXml}
              ${productionXml}
            </VOUCHER>
          </TALLYMESSAGE>
        </DATA>
      </BODY>
    </ENVELOPE>`;

    try {
      console.log(`Posting Tally "${voucherTypeName}" for Merge: Children=[${childBarcodes.join(',')}], Parent=${parentBarcode}, Item="${itemName}", Godown="${targetGodown}", Company="${companyName}", URL=${liveTallyUrl}`);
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
      let confirmedVoucherNum = confirmation.directVoucherNumber || voucherNum;

      const hasNumericMasterId = /^\d+$/.test(String(confirmation.lastCreatedVchId || '').trim());
      if (hasNumericMasterId || !confirmation.directVoucherNumber) {
        const dayBookMatch = await fetchTallyDayBookVoucher({
          tallyUrl: liveTallyUrl,
          companyName,
          companyId: targetCompId,
          dateStr,
          voucherTypeName,
          narrationMatch: parentBarcode || childBarcodes[0],
          lastVchId: confirmation.lastCreatedVchId,
          timeoutMs: 6000,
        });
        if (dayBookMatch && dayBookMatch.voucherNumber) {
          confirmedVoucherNum = dayBookMatch.voucherNumber;
          console.log(`Extracted Tally Merge voucher number in "${companyName}": ${confirmedVoucherNum}`);
        }
      }

      return {
        success: true,
        voucherNumber: confirmedVoucherNum,
        voucherDate: new Date(),
        tallyNewBarcode: parentBarcode,
        tallyCompanyName: companyName,
      };
    } catch (postErr) {
      console.error('Tally Prime merge voucher creation FAILED (Tally offline or error):', postErr.message);
      return {
        success: false,
        voucherNumber: null,
        error: `Tally voucher creation failed: ${postErr.message}`,
      };
    }
  } catch (err) {
    console.error('Error creating Tally Stock Journal for Merge:', err);
    return {
      success: false,
      voucherNumber: null,
      error: err.message,
    };
  }
};
