const express = require('express');
const router = express.Router();
const tallyController = require('../controllers/tally.controller');
const tallyDcFocController = require('../controllers/tallyDcFoc.controller');
const tallyExchangeController = require('../controllers/tallyExchange.controller');
const tallyMergeController = require('../controllers/tallyMerge.controller');
const { protect } = require('../../../middleware/auth');
const StoreConfiguration = require('../../../models/StoreConfiguration');
const {
  escapeXml,
  fetchTallyOpenCompanies,
  resolveTallyContext,
} = require('../services/tallyConfig.service');
const TallyVoucherQueue = require('../models/TallyVoucherQueue');
const {
  executeOrQueueVoucher,
  syncPendingVouchers,
  retryQueueItem,
} = require('../services/tallyVoucherQueue.service');

const requireStoreOrAdmin = async (req, res, next) => {
  try {
    const uRole = String(req.user?.role || '').toLowerCase();
    const uCode = String(req.user?.roleCode || '').toUpperCase();
    const isAdminOrStoreRole =
      req.user?.scope === 'GLOBAL' ||
      ['super_admin', 'superadmin', 'company_admin', 'admin', 'store', 'store_admin', 'store_manager'].includes(uRole) ||
      ['TCSA1', 'TCCA1', 'TCSTR1', 'STORE_ADMIN'].includes(uCode) ||
      (uRole === 'department_admin' && String(req.user?.departmentAdminType || '').toLowerCase() === 'store');
    if (isAdminOrStoreRole) return next();

    const companyId = req.tenant?.companyId || req.user?.companyId;
    if (companyId) {
      const cfg = await StoreConfiguration.findOne({ companyId }).select('teamLead').lean();
      if (cfg?.teamLead && String(cfg.teamLead) === String(req.user?._id)) {
        return next();
      }
    }
    return res.status(403).json({ success: false, message: 'Access denied. Only Store Admins or System Admins can post direct Tally vouchers.' });
  } catch (err) {
    return res.status(403).json({ success: false, message: 'Access denied.' });
  }
};

router.use(protect);

// Real-time proxy endpoint querying the company's live Tally Prime server
router.get('/inventory', tallyController.getLiveInventory);

// Live open companies from this tenant's Tally Prime server
router.get('/companies', requireStoreOrAdmin, async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const ctx = await resolveTallyContext(companyId, {
      tallyUrl: req.query.tallyUrl || undefined,
      skipLiveFallback: true,
    });
    const result = await fetchTallyOpenCompanies(ctx.tallyUrl, 3000);
    return res.json({
      ...result,
      configuredCompanyName: ctx.configuredInStore ? ctx.companyName : '',
    });
  } catch (err) {
    return res.status(500).json({ success: false, companies: [], message: err.message });
  }
});

// Standalone endpoint for DC Internal (online-first + offline Pending Sync queue)
router.post('/dc-internal', requireStoreOrAdmin, async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const { barcode, employeeGodown, materialName, unit, price, voucherDate } = req.body;
    const godown = employeeGodown || '';
    const vDate = voucherDate || new Date();
    const materialForTally = [{
      name: materialName || '',
      quantity: 1,
      unit: unit || 'Nos',
      price: price || 1000,
      barcodes: [barcode]
    }];
    const queueRes = await executeOrQueueVoucher({
      companyId,
      idempotencyKey: `manual_dc_internal:${barcode || ''}:${Date.now()}`,
      voucherType: 'GODOWN_TRANSFER',
      flowLabel: `DC Internal (${barcode || 'Manual'})`,
      payload: {
        narrationId: 'DC Internal',
        flowType: 'return',
        sourceGodown: godown,
        destinationGodown: godown,
        materials: materialForTally,
        voucherDate: vDate,
        companyId,
      },
      sourceModel: 'Manual',
      queuedBy: req.user?._id,
      executeFn: () => tallyController.createTallyGodownTransfer('DC Internal', 'return', godown, godown, materialForTally, vDate, companyId),
    });
    if (!queueRes.ok) {
      return res.status(400).json({ success: false, message: queueRes.error });
    }
    res.json({
      success: true,
      result: queueRes.rawResult || queueRes.voucherNumber,
      voucherNumber: queueRes.voucherNumber,
      pendingSync: queueRes.pendingSync,
      tallySyncStatus: queueRes.pendingSync ? 'Pending Sync' : 'Synced',
      queueId: queueRes.queueId || null,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Standalone endpoints for Tally Prime Exchange & Merge vouchers (online-first + offline Pending Sync queue)
router.post('/exchange', requireStoreOrAdmin, async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const { oldBarcode, newBarcode, godownName, documentNumber, voucherDate } = req.body;
    const docNum = documentNumber || `EXCH-${Date.now()}`;
    const vDate = voucherDate || new Date();
    const payload = {
      oldBarcode,
      newBarcode,
      godownName,
      documentNumber: docNum,
      voucherDate: vDate,
      companyId,
    };
    const queueRes = await executeOrQueueVoucher({
      companyId,
      idempotencyKey: `manual_exchange:${docNum}`,
      voucherType: 'BARCODE_EXCHANGE',
      flowLabel: `Barcode Exchange (${oldBarcode || docNum})`,
      payload,
      sourceModel: 'Manual',
      queuedBy: req.user?._id,
      executeFn: () => tallyExchangeController.postTallyBarcodeExchange(oldBarcode, newBarcode, godownName, docNum, vDate, companyId),
    });
    if (!queueRes.ok) {
      return res.status(400).json({ success: false, message: queueRes.error });
    }
    res.json({
      success: true,
      result: queueRes.rawResult || { success: true, voucherNumber: queueRes.voucherNumber, pendingSync: queueRes.pendingSync },
      voucherNumber: queueRes.voucherNumber,
      pendingSync: queueRes.pendingSync,
      tallySyncStatus: queueRes.pendingSync ? 'Pending Sync' : 'Synced',
      queueId: queueRes.queueId || null,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/merge', requireStoreOrAdmin, async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const { childBarcodes, mergedBarcode, godownName, documentNumber, voucherDate } = req.body;
    const docNum = documentNumber || `MERGE-${Date.now()}`;
    const vDate = voucherDate || new Date();
    const payload = {
      childBarcodes,
      parentBarcode: mergedBarcode,
      godownName,
      documentNumber: docNum,
      voucherDate: vDate,
      companyId,
    };
    const queueRes = await executeOrQueueVoucher({
      companyId,
      idempotencyKey: `manual_merge:${docNum}`,
      voucherType: 'BARCODE_MERGE',
      flowLabel: `Barcode Merge (${docNum})`,
      payload,
      sourceModel: 'Manual',
      queuedBy: req.user?._id,
      executeFn: () => tallyMergeController.postTallyBarcodeMerge(payload),
    });
    if (!queueRes.ok) {
      return res.status(400).json({ success: false, message: queueRes.error });
    }
    res.json({
      success: true,
      result: queueRes.rawResult || { success: true, voucherNumber: queueRes.voucherNumber, pendingSync: queueRes.pendingSync },
      voucherNumber: queueRes.voucherNumber,
      pendingSync: queueRes.pendingSync,
      tallySyncStatus: queueRes.pendingSync ? 'Pending Sync' : 'Synced',
      queueId: queueRes.queueId || null,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ─── Offline Voucher Queue ("Pending Sync") Endpoints ────────────────────────
router.get('/pending-sync', requireStoreOrAdmin, async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const baseFilter = companyId ? { companyId } : {};
    const statusFilter = req.query.status ? { ...baseFilter, status: String(req.query.status) } : baseFilter;
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));

    const [items, pendingCount, syncingCount, syncedCount, failedCount] = await Promise.all([
      TallyVoucherQueue.find(statusFilter).sort({ createdAt: -1 }).limit(limit).lean(),
      TallyVoucherQueue.countDocuments({ ...baseFilter, status: 'Pending Sync' }),
      TallyVoucherQueue.countDocuments({ ...baseFilter, status: 'Syncing' }),
      TallyVoucherQueue.countDocuments({ ...baseFilter, status: 'Synced' }),
      TallyVoucherQueue.countDocuments({ ...baseFilter, status: 'Failed' }),
    ]);

    return res.json({
      success: true,
      counts: {
        pending: pendingCount,
        syncing: syncingCount,
        synced: syncedCount,
        failed: failedCount,
      },
      data: items,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/pending-sync/run', requireStoreOrAdmin, async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const retryFailed = Boolean(req.body?.retryFailed);
    const summary = await syncPendingVouchers({ companyId, force: true, retryFailed });
    return res.json({ success: true, summary });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/pending-sync/:id/retry', requireStoreOrAdmin, async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const result = await retryQueueItem(req.params.id, companyId);
    if (!result.found) {
      return res.status(404).json({ success: false, message: result.message });
    }
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/material-vouchers', requireStoreOrAdmin, async (req, res) => {
  try {
    const axios = require('axios');
    const xml2js = require('xml2js');
    const companyId = req.tenant?.companyId || req.user?.companyId || null;
    const ctx = await resolveTallyContext(companyId, {
      companyName: req.query.company ? String(req.query.company).trim() : undefined,
      requireCompany: true,
    });
    const liveTallyUrl = ctx.tallyUrl;
    const companyName = escapeXml(ctx.companyName);

    const queryXml = `
    <ENVELOPE>
      <HEADER>
        <VERSION>1</VERSION>
        <TALLYREQUEST>Export</TALLYREQUEST>
        <TYPE>Collection</TYPE>
        <ID>AllStockJournals</ID>
      </HEADER>
      <BODY>
        <DESC>
          <STATICVARIABLES>
            <SVCURRENTCOMPANY>${companyName}</SVCURRENTCOMPANY>
            <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
          </STATICVARIABLES>
          <TDL>
            <TDLMESSAGE>
              <COLLECTION NAME="AllStockJournals" ISINITIALIZE="Yes">
                <TYPE>Voucher</TYPE>
                <FETCH>Date, VoucherTypeName, VoucherNumber, Narration, InventoryEntries, InventoryEntriesIn, InventoryEntriesOut, AllInventoryEntries</FETCH>
              </COLLECTION>
            </TDLMESSAGE>
          </TDL>
        </DESC>
      </BODY>
    </ENVELOPE>`;

    const tRes = await axios.post(liveTallyUrl, queryXml, { headers: { 'Content-Type': 'text/xml' } });
    const rawXml = typeof tRes.data === 'string' ? tRes.data : String(tRes.data);
    const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false, strict: false });
    const parsed = await parser.parseStringPromise(rawXml.replace(/&(?!(amp|lt|gt|quot|apos);)/g, '&amp;'));
    const rawVouchers = parsed?.ENVELOPE?.BODY?.DATA?.COLLECTION?.VOUCHER;
    const allVouchers = Array.isArray(rawVouchers) ? rawVouchers : (rawVouchers ? [rawVouchers] : []);

    const mmsVouchers = allVouchers.filter(v => {
      const n = typeof v.NARRATION === 'string' ? v.NARRATION : (v.NARRATION?._ || '');
      return n.includes('RDC') || n.includes('Barcode') || n.includes('Split') || n.includes('Exchange') || n.includes('Merge') || n.includes('Transfer') || n.includes('Return');
    });

    res.json({
      success: true,
      totalFound: mmsVouchers.length,
      vouchers: mmsVouchers
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
