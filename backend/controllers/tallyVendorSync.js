const Vendor = require('../models/Vendor');
const { invalidateVendorCache } = require('./vendors');
const { formatTallyError, resolveTallyConfig } = require('../services/tallyConfigService');
const {
  DEFAULT_TALLY_URL,
  fetchTallyVendors,
  computeVendorDiff,
  applyVendorSync,
} = require('../services/tallyVendorSyncService');

const VENDOR_DIFF_SELECT =
  'vendorName companyName vendorCode creditPeriod email phone mobile contactPerson gstin registeredOffice primaryContact financialInfo tallySync';

// @desc    Compare Tally Sundry Creditors against ERP Vendors for the current tenant
// @route   GET /api/vendors/tally-sync/diff
// @access  Private/Admin
exports.getTallyVendorDiff = async (req, res) => {
  const companyId = req.tenant?.companyId;
  try {
    const erpVendors = await Vendor.find({ companyId })
      .select(VENDOR_DIFF_SELECT)
      .lean();

    let tallyData;
    try {
      tallyData = await fetchTallyVendors({
        companyId,
        companyName: req.query.company || '',
        useCache: req.query.cached === '1',
      });
    } catch (tallyErr) {
      const cfg = await resolveTallyConfig(companyId);
      return res.status(200).json({
        success: true,
        connected: false,
        tallyUrl: cfg.tallyUrl || DEFAULT_TALLY_URL,
        error: formatTallyError(cfg.tallyUrl || DEFAULT_TALLY_URL, tallyErr),
        checkedAt: new Date().toISOString(),
        summary: {
          tallyTotal: 0,
          erpTotal: erpVendors.length,
          inSync: 0,
          onlyInTally: 0,
          modified: 0,
          onlyInErp: erpVendors.length,
        },
        onlyInTally: [],
        modified: [],
        onlyInErp: [],
      });
    }

    const diff = computeVendorDiff(tallyData.vendors, erpVendors);

    return res.status(200).json({
      success: true,
      connected: true,
      tallyUrl: tallyData.tallyUrl,
      companyName: tallyData.companyName,
      periodFrom: tallyData.periodFrom,
      periodTo: tallyData.periodTo,
      checkedAt: new Date().toISOString(),
      ...diff,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Apply selected Tally -> ERP vendor imports and field updates (one-way pull)
// @route   POST /api/vendors/tally-sync/apply
// @access  Private/Admin
exports.syncVendorsFromTally = async (req, res) => {
  const companyId = req.tenant?.companyId;
  try {
    const {
      importGuids = [],
      updateGuids = [],
      deleteIds = [],
      syncAll = false,
      removeOnlyInErp = false,
      companyName = '',
    } = req.body || {};

    if (!syncAll && !Array.isArray(importGuids) && !Array.isArray(updateGuids) && !Array.isArray(deleteIds)) {
      return res.status(400).json({ success: false, message: 'Provide importGuids, updateGuids, deleteIds, or syncAll=true' });
    }

    const tallyData = await fetchTallyVendors({ companyId, companyName, useCache: true });

    let finalImportGuids = Array.isArray(importGuids) ? importGuids : [];
    let finalUpdateGuids = Array.isArray(updateGuids) ? updateGuids : [];
    let finalDeleteIds = Array.isArray(deleteIds) ? deleteIds : [];

    if (syncAll) {
      const erpVendors = await Vendor.find({ companyId })
        .select(VENDOR_DIFF_SELECT)
        .lean();
      const diff = computeVendorDiff(tallyData.vendors, erpVendors);
      finalImportGuids = diff.onlyInTally.map((t) => t.guid);
      finalUpdateGuids = diff.modified.map((m) => m.guid);
      if (removeOnlyInErp) {
        finalDeleteIds = diff.onlyInErp.map((e) => e._id);
      }
    }

    const result = await applyVendorSync({
      companyId,
      userId: req.user?.id,
      tallyVendors: tallyData.vendors,
      importGuids: finalImportGuids,
      updateGuids: finalUpdateGuids,
      deleteIds: finalDeleteIds,
    });

    invalidateVendorCache(companyId);

    return res.status(200).json({
      success: true,
      companyName: tallyData.companyName,
      ...result,
    });
  } catch (error) {
    const isConnErr = ['ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT'].includes(error.code);
    return res.status(isConnErr ? 503 : 500).json({
      success: false,
      message: isConnErr
        ? `Unable to reach Tally at ${DEFAULT_TALLY_URL}. Make sure Tally is open.`
        : error.message,
    });
  }
};
