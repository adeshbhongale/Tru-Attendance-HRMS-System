const mongoose = require('mongoose');
const StoreConfiguration = require('../models/StoreConfiguration');
const User = require('../models/User');
const ErrorResponse = require('../utils/errorResponse');
const {
  fetchTallyOpenCompanies,
  fetchTallyGodowns,
  invalidateTallyConfigCache,
  normalizeTallyUrl,
} = require('../modules/material/services/tallyConfig.service');

const USER_APPROVER_SELECT = 'name fullName email employeeIdCode role roleCode designation department';

const sanitizeDelegates = (rawDelegates, allowedPoolIds = []) => {
  if (!Array.isArray(rawDelegates)) return [];
  const allowedSet = new Set(allowedPoolIds.map((id) => String(id)));
  const seen = new Set();
  const out = [];
  for (const entry of rawDelegates) {
    if (!entry) continue;
    const mgId = String(typeof entry.managementUser === 'object' ? (entry.managementUser?._id || entry.managementUser?.id || '') : (entry.managementUser || '')).trim();
    if (!mgId || !mongoose.Types.ObjectId.isValid(mgId)) continue;
    if (allowedSet.size > 0 && !allowedSet.has(mgId)) continue;
    if (seen.has(mgId)) continue;
    seen.add(mgId);
    const optRaw = typeof entry.optionalUser === 'object' ? (entry.optionalUser?._id || entry.optionalUser?.id || '') : (entry.optionalUser || '');
    const optId = String(optRaw || '').trim();
    const validOpt = optId && mongoose.Types.ObjectId.isValid(optId) && optId !== mgId ? optId : null;
    out.push({ managementUser: mgId, optionalUser: validOpt });
  }
  return out;
};

const toIdStr = (v) => {
  if (!v) return '';
  if (typeof v === 'object') return String(v._id || v.id || '').trim();
  return String(v).trim();
};

/**
 * Walk a user's reportsTo hierarchy (up to 10 hops, cycle-safe) and resolve:
 *  - reportingManager (direct reportsTo, for cross-department transfer approval)
 *  - materialRequestMgmt ({ primary, optional, usedDefault }) from managementApprovers pool
 *  - dcFocInvoiceMgmt ({ primary, optional, usedDefault }) from dcFocInvoiceManagementApprovers pool
 */
const resolveApproversForUser = async (userId, companyId) => {
  const uid = toIdStr(userId);
  if (!uid || !mongoose.Types.ObjectId.isValid(uid)) {
    return {
      reportingManager: null,
      materialRequestMgmt: { primary: null, optional: null, usedDefault: false },
      dcFocInvoiceMgmt: { primary: null, optional: null, usedDefault: false },
    };
  }

  const [storeCfg, startUser] = await Promise.all([
    companyId ? StoreConfiguration.findOne({ companyId }).lean() : Promise.resolve(null),
    User.findById(uid).select('reportsTo approver companyId').lean(),
  ]);

  // Walk up reportsTo chain (max 10 hops, cycle-guarded)
  const chainIds = [];
  const visited = new Set([uid]);
  let cursor = toIdStr(startUser?.reportsTo);
  let hops = 0;
  while (cursor && mongoose.Types.ObjectId.isValid(cursor) && !visited.has(cursor) && hops < 10) {
    visited.add(cursor);
    chainIds.push(cursor);
    const mgr = await User.findById(cursor).select('reportsTo').lean();
    cursor = toIdStr(mgr?.reportsTo);
    hops += 1;
  }

  const directReportingMgrId = chainIds[0] || null;

  const matPool = (storeCfg?.managementApprovers || []).map(toIdStr).filter(Boolean);
  const matDelegates = Array.isArray(storeCfg?.managementApproverDelegates) ? storeCfg.managementApproverDelegates : [];
  const matDefault = toIdStr(storeCfg?.defaultManagementApprover) || null;

  const dcRawPool = (storeCfg?.dcFocInvoiceManagementApprovers || []).map(toIdStr).filter(Boolean);
  const hasSeparateDcPool = dcRawPool.length > 0 || Boolean(toIdStr(storeCfg?.defaultDcFocInvoiceManagementApprover));
  const dcPool = hasSeparateDcPool ? dcRawPool : matPool;
  const dcDelegates = hasSeparateDcPool
    ? (Array.isArray(storeCfg?.dcFocInvoiceManagementDelegates) ? storeCfg.dcFocInvoiceManagementDelegates : [])
    : matDelegates;
  const dcDefault = hasSeparateDcPool
    ? (toIdStr(storeCfg?.defaultDcFocInvoiceManagementApprover) || null)
    : matDefault;

  const resolveFromPool = (poolIds, delegates, defaultId) => {
    const poolSet = new Set(poolIds);
    let primaryId = null;
    let usedDefault = false;

    for (const ancestorId of chainIds) {
      if (poolSet.has(ancestorId) && ancestorId !== uid) {
        primaryId = ancestorId;
        break;
      }
    }

    if (!primaryId) {
      usedDefault = true;
      if (defaultId && defaultId !== uid) {
        primaryId = defaultId;
      } else {
        primaryId = poolIds.find((id) => id !== uid) || defaultId || poolIds[0] || null;
      }
    }

    let optionalId = null;
    if (primaryId) {
      const del = delegates.find((d) => toIdStr(d?.managementUser) === primaryId);
      const candOpt = toIdStr(del?.optionalUser);
      if (candOpt && candOpt !== primaryId && candOpt !== uid) {
        optionalId = candOpt;
      }
    }

    return { primaryId, optionalId, usedDefault };
  };

  const matRes = resolveFromPool(matPool, matDelegates, matDefault);
  const dcRes = resolveFromPool(dcPool, dcDelegates, dcDefault);

  const idsToFetch = Array.from(
    new Set([
      directReportingMgrId,
      matRes.primaryId,
      matRes.optionalId,
      dcRes.primaryId,
      dcRes.optionalId,
    ].filter((x) => x && mongoose.Types.ObjectId.isValid(x)))
  );

  const userDocs = idsToFetch.length > 0
    ? await User.find({ _id: { $in: idsToFetch } }).select(USER_APPROVER_SELECT).lean()
    : [];
  const userMap = new Map(userDocs.map((u) => [String(u._id), u]));

  return {
    reportingManager: directReportingMgrId ? (userMap.get(directReportingMgrId) || null) : null,
    materialRequestMgmt: {
      primary: matRes.primaryId ? (userMap.get(matRes.primaryId) || null) : null,
      optional: matRes.optionalId ? (userMap.get(matRes.optionalId) || null) : null,
      usedDefault: matRes.usedDefault,
    },
    dcFocInvoiceMgmt: {
      primary: dcRes.primaryId ? (userMap.get(dcRes.primaryId) || null) : null,
      optional: dcRes.optionalId ? (userMap.get(dcRes.optionalId) || null) : null,
      usedDefault: dcRes.usedDefault,
    },
  };
};

exports.resolveApproversForUser = resolveApproversForUser;

// @desc    Get resolved hierarchy approvers for logged-in user (Reporting Manager, Material Request MG + Optional, DC FOC/Invoice MG + Optional)
// @route   GET /api/store-config/my-approvers
// @access  Private (Any authenticated user)
exports.getMyApprovers = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || req.header('x-company-id') || null;
    const data = await resolveApproversForUser(req.user?._id, companyId);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Failed to resolve approvers.' });
  }
};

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
      .populate('managementApprovers', USER_APPROVER_SELECT)
      .populate('managementApproverDelegates.managementUser', USER_APPROVER_SELECT)
      .populate('managementApproverDelegates.optionalUser', USER_APPROVER_SELECT)
      .populate('defaultManagementApprover', USER_APPROVER_SELECT)
      .populate('dcFocInvoiceManagementApprovers', USER_APPROVER_SELECT)
      .populate('dcFocInvoiceManagementDelegates.managementUser', USER_APPROVER_SELECT)
      .populate('dcFocInvoiceManagementDelegates.optionalUser', USER_APPROVER_SELECT)
      .populate('defaultDcFocInvoiceManagementApprover', USER_APPROVER_SELECT);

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

    if (Array.isArray(req.body.managementApprovers)) {
      req.body.managementApprovers = Array.from(
        new Set(req.body.managementApprovers.map(toIdStr).filter((id) => mongoose.Types.ObjectId.isValid(id)))
      );
    }
    if (req.body.managementApproverDelegates !== undefined) {
      const pool = Array.isArray(req.body.managementApprovers)
        ? req.body.managementApprovers
        : (config?.managementApprovers || []).map(toIdStr);
      req.body.managementApproverDelegates = sanitizeDelegates(req.body.managementApproverDelegates, pool);
    }
    if (req.body.defaultManagementApprover !== undefined) {
      const defId = toIdStr(req.body.defaultManagementApprover);
      req.body.defaultManagementApprover = defId && mongoose.Types.ObjectId.isValid(defId) ? defId : null;
    }
    if (Array.isArray(req.body.dcFocInvoiceManagementApprovers)) {
      req.body.dcFocInvoiceManagementApprovers = Array.from(
        new Set(req.body.dcFocInvoiceManagementApprovers.map(toIdStr).filter((id) => mongoose.Types.ObjectId.isValid(id)))
      );
    }
    if (req.body.dcFocInvoiceManagementDelegates !== undefined) {
      const dcPool = Array.isArray(req.body.dcFocInvoiceManagementApprovers)
        ? req.body.dcFocInvoiceManagementApprovers
        : (config?.dcFocInvoiceManagementApprovers || []).map(toIdStr);
      req.body.dcFocInvoiceManagementDelegates = sanitizeDelegates(req.body.dcFocInvoiceManagementDelegates, dcPool);
    }
    if (req.body.defaultDcFocInvoiceManagementApprover !== undefined) {
      const defDcId = toIdStr(req.body.defaultDcFocInvoiceManagementApprover);
      req.body.defaultDcFocInvoiceManagementApprover = defDcId && mongoose.Types.ObjectId.isValid(defDcId) ? defDcId : null;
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
      { path: 'managementApprovers', select: USER_APPROVER_SELECT },
      { path: 'managementApproverDelegates.managementUser', select: USER_APPROVER_SELECT },
      { path: 'managementApproverDelegates.optionalUser', select: USER_APPROVER_SELECT },
      { path: 'defaultManagementApprover', select: USER_APPROVER_SELECT },
      { path: 'dcFocInvoiceManagementApprovers', select: USER_APPROVER_SELECT },
      { path: 'dcFocInvoiceManagementDelegates.managementUser', select: USER_APPROVER_SELECT },
      { path: 'dcFocInvoiceManagementDelegates.optionalUser', select: USER_APPROVER_SELECT },
      { path: 'defaultDcFocInvoiceManagementApprover', select: USER_APPROVER_SELECT },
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
