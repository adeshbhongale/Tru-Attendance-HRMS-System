const TallyConfiguration = require('../models/TallyConfiguration');
const {
  FALLBACK_TALLY_URL,
  normalizeUrl,
  isValidHttpUrl,
  testTallyConnection,
  invalidateTallyConfigCache,
} = require('../services/tallyConfigService');
const {
  fetchTallyGodowns,
  fetchTallyVoucherTypes,
  fetchTallySalesLedgers,
  invalidateTallyConfigCache: invalidateMaterialTallyCache,
} = require('../modules/material/services/tallyConfig.service');
const { syncPendingVouchers } = require('../modules/material/services/tallyVoucherQueue.service');

// @desc    Get Tally configuration for current company
// @route   GET /api/tally-config
// @access  Private
exports.getTallyConfig = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId;
    const config = await TallyConfiguration.findOne({ companyId }).lean();

    return res.status(200).json({
      success: true,
      configured: Boolean(config),
      data: config || {
        companyId,
        tallyUrl: FALLBACK_TALLY_URL,
        companyName: '',
        companyGuid: '',
        periodFrom: '',
        periodTo: '',
        tallyGodownName: '',
        tallyCgstLedgerName: '',
        tallySgstLedgerName: '',
        tallyTransferVoucherType: '',
        tallyDcFocVoucherType: '',
        tallySalesLedgerName: '',
        isActive: true,
        lastStatus: 'unknown',
        lastCheckedAt: null,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Test a Tally URL (online/offline) and fetch open companies + current period + godowns
// @route   POST /api/tally-config/test
// @access  Private/Admin
exports.testTallyUrl = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId;
    const requestedUrl = req.body?.tallyUrl;
    const requestedCompany = String(req.body?.companyName || req.body?.tallyCompanyName || '').trim();
    const existing = (!requestedUrl || !requestedCompany)
      ? await TallyConfiguration.findOne({ companyId }).lean()
      : null;
    const targetUrl = requestedUrl || existing?.tallyUrl || FALLBACK_TALLY_URL;
    const preferredCompany = requestedCompany || (existing?.companyName || '').trim();

    const result = await testTallyConnection(targetUrl);

    if (companyId) {
      await TallyConfiguration.updateOne(
        { companyId },
        { $set: { lastStatus: result.online ? 'online' : 'offline', lastCheckedAt: new Date() } }
      ).catch(() => {});
    }

    let godowns = [];
    let voucherTypes = [];
    let salesLedgers = [];
    let godownsCompany = '';
    if (result.online) {
      const openNames = (result.companies || []).map((c) => c.name).filter(Boolean);
      godownsCompany =
        (preferredCompany && openNames.find((n) => n.toLowerCase() === preferredCompany.toLowerCase())) ||
        preferredCompany ||
        openNames[0] ||
        '';
      if (godownsCompany) {
        // Sequential calls prevent TallyPrime single-threaded concurrency crashes
        godowns = await fetchTallyGodowns(result.tallyUrl, godownsCompany, 15000, { forceRefresh: true }).catch((e) => {
          console.warn('testTallyUrl godown fetch warning:', e.message);
          return [];
        });
        voucherTypes = await fetchTallyVoucherTypes(result.tallyUrl, godownsCompany, 15000).catch((e) => {
          console.warn('testTallyUrl voucherTypes fetch warning:', e.message);
          return [];
        });
        salesLedgers = await fetchTallySalesLedgers(result.tallyUrl, godownsCompany, 15000).catch((e) => {
          console.warn('testTallyUrl salesLedgers fetch warning:', e.message);
          return [];
        });
      }
    }

    if (result.online && process.env.NODE_ENV !== 'test') {
      // Trigger non-blocking sync of any Pending Sync vouchers as soon as Tally is detected online
      syncPendingVouchers({ companyId, force: true }).catch(() => {});
    }

    return res.status(200).json({
      success: true,
      ...result,
      godowns,
      voucherTypes,
      salesLedgers,
      selectedCompany: godownsCompany,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Fetch godowns for a specific Tally URL + Company Name
// @route   POST /api/tally-config/godowns
// @access  Private/Admin
exports.fetchGodownsForCompany = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId;
    const requestedUrl = req.body?.tallyUrl;
    const requestedCompany = String(req.body?.companyName || req.body?.tallyCompanyName || '').trim();
    const existing = (!requestedUrl || !requestedCompany)
      ? await TallyConfiguration.findOne({ companyId }).lean()
      : null;
    const targetUrl = normalizeUrl(requestedUrl || existing?.tallyUrl || FALLBACK_TALLY_URL);
    const targetCompany = requestedCompany || (existing?.companyName || '').trim();

    if (!isValidHttpUrl(targetUrl)) {
      return res.status(400).json({
        success: false,
        godowns: [],
        message: 'Please provide a valid Tally URL starting with http:// or https://',
      });
    }

    if (!targetCompany) {
      return res.status(200).json({
        success: true,
        godowns: [],
        voucherTypes: [],
        salesLedgers: [],
        companyName: '',
      });
    }

    // Sequential calls prevent TallyPrime single-threaded concurrency crashes
    const godowns = await fetchTallyGodowns(targetUrl, targetCompany, 15000, { forceRefresh: true }).catch(() => []);
    const voucherTypes = await fetchTallyVoucherTypes(targetUrl, targetCompany, 15000).catch(() => []);
    const salesLedgers = await fetchTallySalesLedgers(targetUrl, targetCompany, 15000).catch(() => []);
    return res.status(200).json({
      success: true,
      tallyUrl: targetUrl,
      companyName: targetCompany,
      godowns,
      voucherTypes,
      salesLedgers,
    });
  } catch (error) {
    return res.status(200).json({
      success: false,
      godowns: [],
      voucherTypes: [],
      salesLedgers: [],
      message: error.message || 'Failed to fetch Tally masters',
    });
  }
};

// @desc    Save / update Tally configuration for current company
// @route   POST /api/tally-config
// @access  Private/Admin
exports.upsertTallyConfig = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId;
    const {
      tallyUrl,
      companyName = '',
      companyGuid = '',
      periodFrom = '',
      periodTo = '',
      tallyGodownName = '',
      tallyCgstLedgerName = '',
      tallySgstLedgerName = '',
      tallyTransferVoucherType = '',
      tallyDcFocVoucherType = '',
      tallySalesLedgerName = '',
      isActive = true,
      lastStatus,
    } = req.body || {};

    const cleanUrl = normalizeUrl(tallyUrl);
    if (!isValidHttpUrl(cleanUrl)) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid Tally URL starting with http:// or https://',
      });
    }

    if (!String(companyName).trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please select or enter the Tally Company Name',
      });
    }

    if (periodFrom && periodTo && periodFrom > periodTo) {
      return res.status(400).json({
        success: false,
        message: 'Period From date cannot be after Period To date',
      });
    }

    const cleanCgst = String(tallyCgstLedgerName || '').trim();
    const cleanSgst = String(tallySgstLedgerName || '').trim();
    if (cleanCgst && /^\d+(\.\d+)?%?$/.test(cleanCgst)) {
      return res.status(400).json({
        success: false,
        message: 'CGST Ledger Name must be the exact Tally ledger name (e.g., CGST @ 9%), not a numeric rate',
      });
    }
    if (cleanSgst && /^\d+(\.\d+)?%?$/.test(cleanSgst)) {
      return res.status(400).json({
        success: false,
        message: 'SGST Ledger Name must be the exact Tally ledger name (e.g., SGST @ 9%), not a numeric rate',
      });
    }

    const updateDoc = {
      companyId,
      tallyUrl: cleanUrl,
      companyName: String(companyName).trim(),
      companyGuid: String(companyGuid || '').trim(),
      periodFrom: String(periodFrom || '').trim(),
      periodTo: String(periodTo || '').trim(),
      tallyGodownName: String(tallyGodownName || '').trim(),
      tallyCgstLedgerName: cleanCgst,
      tallySgstLedgerName: cleanSgst,
      tallyTransferVoucherType: String(tallyTransferVoucherType || '').trim(),
      tallyDcFocVoucherType: String(tallyDcFocVoucherType || '').trim(),
      tallySalesLedgerName: String(tallySalesLedgerName || '').trim(),
      isActive: Boolean(isActive),
      updatedBy: req.user?.id || undefined,
    };
    if (lastStatus === 'online' || lastStatus === 'offline') {
      updateDoc.lastStatus = lastStatus;
      updateDoc.lastCheckedAt = new Date();
    }

    const saved = await TallyConfiguration.findOneAndUpdate(
      { companyId },
      { $set: updateDoc },
      { new: true, upsert: true, runValidators: true }
    );

    invalidateTallyConfigCache(companyId);
    invalidateMaterialTallyCache(companyId);

    if (process.env.NODE_ENV !== 'test') {
      syncPendingVouchers({ companyId, force: true }).catch(() => {});
    }

    return res.status(200).json({
      success: true,
      message: 'Tally configuration saved successfully',
      data: saved,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};
