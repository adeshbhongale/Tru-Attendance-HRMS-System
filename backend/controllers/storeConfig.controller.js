const StoreConfiguration = require('../models/StoreConfiguration');
const ErrorResponse = require('../utils/errorResponse');
const {
  fetchTallyOpenCompanies,
  fetchTallyGodowns,
  invalidateTallyConfigCache,
  normalizeTallyUrl,
} = require('../modules/material/services/tallyConfig.service');

// @desc    Get store configuration
// @route   GET /api/v1/store-config
// @access  Private (SuperAdmin)
exports.getStoreConfig = async (req, res, next) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || req.header('x-company-id');
    if (!companyId) {
      return next(new ErrorResponse('Company ID is required', 400));
    }

    const config = await StoreConfiguration.findOne({ companyId })
      .populate('department', 'name prefix')
      .populate('location', 'name')
      .populate('teamLead', 'name fullName email employeeIdCode')
      .populate('employees', 'name fullName email employeeIdCode')
      .populate('escalationAllowed', 'name fullName email employeeIdCode')
      .populate('managementApprovers', 'name fullName email employeeIdCode role roleCode');

    if (!config) {
      return res.status(200).json({ success: true, data: null, message: 'Store configuration not found for this company' });
    }

    res.status(200).json({
      success: true,
      data: config,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Create or update store configuration
// @route   POST /api/v1/store-config
// @access  Private (SuperAdmin)
exports.upsertStoreConfig = async (req, res, next) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || req.header('x-company-id');
    if (!companyId) {
      return next(new ErrorResponse('Company ID is required', 400));
    }

    let config = await StoreConfiguration.findOne({ companyId });

    req.body.companyId = companyId;
    if (typeof req.body.tallyUrl === 'string') {
      req.body.tallyUrl = normalizeTallyUrl(req.body.tallyUrl);
    }
    if (typeof req.body.tallyCompanyName === 'string') {
      req.body.tallyCompanyName = req.body.tallyCompanyName.trim();
    }
    if (typeof req.body.tallyGodownName === 'string') {
      req.body.tallyGodownName = req.body.tallyGodownName.trim();
    }
    if (typeof req.body.tallyCgstLedgerName === 'string') {
      req.body.tallyCgstLedgerName = req.body.tallyCgstLedgerName.trim();
    }
    if (typeof req.body.tallySgstLedgerName === 'string') {
      req.body.tallySgstLedgerName = req.body.tallySgstLedgerName.trim();
    }
    if (Array.isArray(req.body.printerTypes)) {
      const seenPrinters = new Set();
      req.body.printerTypes = req.body.printerTypes
        .map((p) => String(p || '').trim())
        .filter((p) => {
          if (!p) return false;
          const key = p.toLowerCase();
          if (seenPrinters.has(key)) return false;
          seenPrinters.add(key);
          return true;
        });
    }

    if (config) {
      config = await StoreConfiguration.findByIdAndUpdate(config._id, req.body, {
        new: true,
        runValidators: true,
      });
    } else {
      config = await StoreConfiguration.create(req.body);
    }

    invalidateTallyConfigCache(companyId);

    await config.populate([
      { path: 'department', select: 'name prefix' },
      { path: 'location', select: 'name' },
      { path: 'teamLead', select: 'name fullName email employeeIdCode' },
      { path: 'employees', select: 'name fullName email employeeIdCode' },
      { path: 'escalationAllowed', select: 'name fullName email employeeIdCode' },
      { path: 'managementApprovers', select: 'name fullName email employeeIdCode role roleCode' },
    ]);

    res.status(200).json({
      success: true,
      data: config,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Test Tally URL and fetch open companies (and optional godowns for selected company)
// @route   POST /api/store-config/tally-preview
// @access  Private (Admin / Store Config)
exports.previewTallyConnection = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || req.header('x-company-id');
    let rawUrl = req.body?.tallyUrl || req.query?.tallyUrl || '';
    let selectedCompany = String(req.body?.tallyCompanyName || req.query?.tallyCompanyName || '').trim();

    if (!rawUrl && companyId) {
      const TallyConfiguration = require('../models/TallyConfiguration');
      const saved = await TallyConfiguration.findOne({ companyId, isActive: { $ne: false } }).select('tallyUrl companyName').lean();
      if (saved?.tallyUrl) rawUrl = saved.tallyUrl;
      if (!selectedCompany && saved?.companyName) selectedCompany = saved.companyName;
    }

    const compResult = await fetchTallyOpenCompanies(rawUrl, 3000);
    if (!compResult.online) {
      return res.status(200).json({
        success: false,
        online: false,
        tallyUrl: compResult.tallyUrl,
        companies: [],
        godowns: [],
        message: compResult.message,
      });
    }

    // Determine which company to fetch godowns for (selected if open, or first open company)
    const targetCompany =
      (selectedCompany && compResult.companies.find((c) => c.toLowerCase() === selectedCompany.toLowerCase())) ||
      selectedCompany ||
      compResult.companies[0] ||
      '';

    let godowns = [];
    if (targetCompany) {
      try {
        godowns = await fetchTallyGodowns(compResult.tallyUrl, targetCompany, 3000);
      } catch (gErr) {
        console.warn('previewTallyConnection godown fetch warning:', gErr.message);
      }
    }

    return res.status(200).json({
      success: true,
      online: true,
      tallyUrl: compResult.tallyUrl,
      companies: compResult.companies,
      godowns,
      selectedCompany: targetCompany,
      message: compResult.message,
    });
  } catch (error) {
    return res.status(200).json({
      success: false,
      online: false,
      companies: [],
      godowns: [],
      message: error.message || 'Failed to connect to Tally Prime.',
    });
  }
};
