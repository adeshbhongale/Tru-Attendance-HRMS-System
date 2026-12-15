const Customer = require('../models/Customer');
const { invalidateCustomerCache } = require('./customers');
const { formatTallyError, resolveTallyConfig } = require('../services/tallyConfigService');
const {
  DEFAULT_TALLY_URL,
  fetchTallyCustomers,
  computeCustomerDiff,
  applyCustomerSync,
} = require('../services/tallyCustomerSyncService');

// @desc    Compare Tally Sundry Debtors against ERP Customers for the current tenant
// @route   GET /api/customers/tally-sync/diff
// @access  Private/Admin
exports.getTallyCustomerDiff = async (req, res) => {
  const companyId = req.tenant?.companyId;
  try {
    const erpCustomers = await Customer.find({ companyId })
      .select('customerName customerCode creditPeriod registeredOffice financialInfo tallySync')
      .lean();

    let tallyData;
    try {
      tallyData = await fetchTallyCustomers({
        companyId,
        companyName: req.query.company || '',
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
          erpTotal: erpCustomers.length,
          inSync: 0,
          onlyInTally: 0,
          modified: 0,
          onlyInErp: erpCustomers.length,
        },
        onlyInTally: [],
        modified: [],
        onlyInErp: [],
      });
    }

    const diff = computeCustomerDiff(tallyData.customers, erpCustomers);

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

// @desc    Apply selected Tally -> ERP imports and field updates (one-way pull)
// @route   POST /api/customers/tally-sync/apply
// @access  Private/Admin
exports.syncCustomersFromTally = async (req, res) => {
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

    const tallyData = await fetchTallyCustomers({ companyId, companyName });

    let finalImportGuids = Array.isArray(importGuids) ? importGuids : [];
    let finalUpdateGuids = Array.isArray(updateGuids) ? updateGuids : [];
    let finalDeleteIds = Array.isArray(deleteIds) ? deleteIds : [];

    if (syncAll) {
      const erpCustomers = await Customer.find({ companyId })
        .select('customerName customerCode creditPeriod registeredOffice financialInfo tallySync')
        .lean();
      const diff = computeCustomerDiff(tallyData.customers, erpCustomers);
      finalImportGuids = diff.onlyInTally.map((t) => t.guid);
      finalUpdateGuids = diff.modified.map((m) => m.guid);
      if (removeOnlyInErp) {
        finalDeleteIds = diff.onlyInErp.map((e) => e._id);
      }
    }

    const result = await applyCustomerSync({
      companyId,
      userId: req.user?.id,
      tallyCustomers: tallyData.customers,
      importGuids: finalImportGuids,
      updateGuids: finalUpdateGuids,
      deleteIds: finalDeleteIds,
    });

    invalidateCustomerCache(companyId);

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
