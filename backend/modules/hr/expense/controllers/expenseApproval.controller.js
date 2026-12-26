const mongoose = require('mongoose');
const ExpenseClaim = require('../models/ExpenseClaim');
const access = require('../services/expenseAccess');
const approvers = require('../services/approverService');
const { computePayable, formatINR } = require('../services/claimRules');
const { round2 } = require('../services/calculationEngine');
const pettyCash = require('../services/pettyCashService');
const { PettyCashWallet, PettyCashRequest, PettyCashReturnRequest } = require('../models/PettyCash');
const { EnhancedPettyCashDeferRequest } = require('../models/EnhancedPettyCash');
const Attendance = require('../../../../models/Attendance');
const finance = require('../services/financeApprovalService');

/**
 * In-app approval stage (mobile "Other Approvals"):
 * APPROVAL_PENDING --approve--> SUBMITTED (Accounts Pending)
 * APPROVAL_PENDING --reject---> REJECTED
 * Only the approver the employee selected on the claim can see / decide it.
 *
 * Full Payment / Stock Purchase claims have a 2-step approval:
 * 1st approval: Reporting Manager (managerApproval) -> 2nd approval: CFO / Finance Head
 * (financeApproval, configured per company) -> SUBMITTED (Accounts Pending).
 * The claim stays APPROVAL_PENDING until the 2nd approval; either approver can reject it.
 */

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const str = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);
const KINDS = ['FULL_PAYMENT', 'OTHER_EXPENSE'];

const POPULATE = [
  { path: 'submittedBy', select: 'name employeeIdCode department designation role roleCode' },
  { path: 'employeeClaims.employee.employeeId', select: 'name employeeIdCode department designation' },
  { path: 'managerApproval.approver', select: 'name employeeIdCode department designation role roleCode' },
  { path: 'managerApproval.approvers.approver', select: 'name employeeIdCode department designation role roleCode' },
  { path: 'financeApproval.approver', select: 'name employeeIdCode department designation role roleCode' },
  { path: 'accountsApproval.approvedBy', select: 'name employeeIdCode department designation role roleCode' },
];

const withPermissions = (req, claim) => {
  const c = claim.toObject ? claim.toObject() : claim;
  return { ...c, permissions: access.claimPermissions(req, c) };
};

/** GET /api/expense/approvers?kind=FULL_PAYMENT|OTHER_EXPENSE&authority=DEPARTMENTAL_VP|REPORTING_MANAGER&search= — picker for the claim form. */
exports.listApprovers = async (req, res) => {
  try {
    const kind = String(req.query.kind || '').toUpperCase();
    if (!KINDS.includes(kind)) return fail(res, 422, 'kind must be FULL_PAYMENT or OTHER_EXPENSE.');
    const companyId = access.resolveCompanyId(req);
    const rawExclude = req.query.excludeIds || req.query.employeeIds || '';
    const extraExcludeIds = Array.isArray(rawExclude)
      ? rawExclude.map((id) => String(id).trim()).filter(Boolean)
      : String(rawExclude)
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);
    const excludeIdsList = [...new Set([String(req.user._id), ...extraExcludeIds])];
    const effectiveListKind = (kind === 'FULL_PAYMENT' || kind === 'OTHER_EXPENSE') ? 'OTHER_EXPENSE' : kind;
    const data = await approvers.listApprovers({ companyId, kind: effectiveListKind, excludeIds: excludeIdsList, search: str(req.query.search, 100) });
    let defaultApprover = null;
    let defaultApprovers = [];
    let defaultApproverRole = '';
    const requestedAuthority = String(req.query.authority || '').toUpperCase().trim();
    const useDeptVp = requestedAuthority === 'DEPARTMENTAL_VP' || (!requestedAuthority && kind === 'FULL_PAYMENT');
    if (kind === 'OTHER_EXPENSE' || kind === 'FULL_PAYMENT') {
      const amount = req.query.amount !== undefined && req.query.amount !== '' ? Number(req.query.amount) : undefined;
      const meta = await approvers.resolveEmployeeReportingManagerWithMeta(req.user, companyId, excludeIdsList, { amount });
      req._approvalLimitRules = meta.approvalLimitRules || [];
      req._directLimit = meta.directLimit ?? null;
      req._matchedRule = meta.matchedRule || null;
      req._exceededRules = meta.exceededRules || [];
      if (useDeptVp) {
        const vpRes = await approvers.resolveDepartmentalVpApprover(req.user, companyId, excludeIdsList, { amount });
        defaultApprover = vpRes?.approver || meta.approver || null;
        defaultApprovers = Array.isArray(vpRes?.approvers) && vpRes.approvers.length
          ? vpRes.approvers
          : (defaultApprover ? [defaultApprover] : []);
        defaultApproverRole = vpRes?.approverRole || (defaultApprover ? 'DEPARTMENTAL_VP' : '');
      } else {
        defaultApprover = meta.approver || null;
        defaultApprovers = defaultApprover ? [defaultApprover] : [];
        defaultApproverRole = defaultApprover ? 'REPORTING_MANAGER' : '';
      }
      if (defaultApprover) {
        const idx = data.findIndex((u) => String(u._id) === String(defaultApprover._id));
        if (idx > 0) {
          const [matched] = data.splice(idx, 1);
          data.unshift(matched);
        } else if (idx === -1) {
          data.unshift(defaultApprover);
        }
      }
    }
    res.json({
      success: true,
      data,
      defaultApprover,
      defaultApprovers,
      defaultApproverRole,
      defaultApproverRoleLabel: approvers.getApproverRoleLabel(defaultApproverRole),
      approvalLimitRules: req._approvalLimitRules || [],
      directLimit: req._directLimit ?? null,
      matchedRule: req._matchedRule || null,
      exceededRules: req._exceededRules || [],
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** GET /api/expense/approvals?status=PENDING|DECIDED — claims assigned to me for approval. */
exports.myApprovals = async (req, res) => {
  try {
    const uid = req.user._id;
    const companyId = access.resolveCompanyId(req);

    // Apply MobileAppConfig screen rules (like leaves approval)
    const isGlobalOrCompanyAdmin = access.isSuperAdmin(req.user) || access.isCompanyAdmin(req.user);
    if (!isGlobalOrCompanyAdmin && companyId) {
      try {
        const MobileAppConfig = require('../../../../models/MobileAppConfig');
        const Level = require('../../../../models/Level');
        const { getEffectiveLevelNumber, getEffectiveCategory } = require('../../../../middleware/rbac');

        const config = await MobileAppConfig.findOne({ companyId });
        if (config && config.screenRules) {
          const rule = config.screenRules.find((r) => r.screenKey === 'otherApprovals');
          if (rule) {
            if (!rule.enabled) {
              return res.json({ success: true, data: [], pendingCount: 0, isApprover: false, isAccessBlocked: true });
            }

            // Department restriction
            if (rule.departments && rule.departments.length > 0) {
              const uDept = (req.user.department || '').trim();
              if (!uDept || !rule.departments.includes(uDept)) {
                return res.json({ success: true, data: [], pendingCount: 0, isApprover: false, isAccessBlocked: true });
              }
            }

            // Level resolution
            let userLevel = null;
            if (req.user.levelRef) {
              userLevel = typeof req.user.levelRef === 'object' && req.user.levelRef.levelNumber !== undefined
                ? req.user.levelRef
                : await Level.findById(req.user.levelRef._id || req.user.levelRef);
            }
            let userLevelNumber = null;
            if (userLevel?.levelNumber != null) {
              userLevelNumber = Number(userLevel.levelNumber);
            } else if (req.user.roleLevel != null && req.user.roleLevel >= 1) {
              userLevelNumber = Number(req.user.roleLevel);
            } else {
              const lvl = getEffectiveLevelNumber(req.user);
              if (lvl && lvl !== 99) userLevelNumber = Number(lvl);
            }

            // Blocked levels check
            if (rule.blockedLevels && rule.blockedLevels.length > 0 && userLevelNumber != null) {
              if (rule.blockedLevels.map(Number).includes(userLevelNumber)) {
                return res.json({ success: true, data: [], pendingCount: 0, isApprover: false, isAccessBlocked: true });
              }
            }

            // Blocked categories check
            const userCat = userLevel?.category || getEffectiveCategory(req.user) || req.user.effectiveCategory;
            if (rule.blockedCategories && rule.blockedCategories.length > 0 && userCat) {
              if (rule.blockedCategories.map((c) => String(c).toUpperCase()).includes(String(userCat).toUpperCase())) {
                return res.json({ success: true, data: [], pendingCount: 0, isApprover: false, isAccessBlocked: true });
              }
            }

            // Blocked specific employees check
            if (rule.blockedEmployees && rule.blockedEmployees.length > 0) {
              const empIds = rule.blockedEmployees.map((id) => (id._id || id.id || id).toString());
              if (empIds.includes(req.user._id.toString())) {
                return res.json({ success: true, data: [], pendingCount: 0, isApprover: false, isAccessBlocked: true });
              }
            }
          }
        }
      } catch (confErr) {
        console.warn('[myApprovals] MobileAppConfig check error:', confErr.message);
      }
    }

    const base = {};
    if (companyId && companyId !== 'ALL') base.companyId = companyId;
    const decided = String(req.query.status || 'PENDING').toUpperCase() === 'DECIDED';
    // 1st approval (Reporting Manager / Dept. VP / Cross-VP) is pending until all required 1st approvers approve;
    // 2nd approval (CFO / Finance Head) is pending while financeApproval.status is PENDING.
    const pendingFilter = {
      ...base,
      status: 'APPROVAL_PENDING',
      $or: [
        {
          'managerApproval.approver': uid,
          'managerApproval.approvers.0': { $exists: false },
          'financeApproval.status': { $ne: 'PENDING' },
        },
        {
          'managerApproval.approvers': { $elemMatch: { approver: uid, status: 'PENDING' } },
          'financeApproval.status': { $ne: 'PENDING' },
        },
        { 'financeApproval.approver': uid, 'financeApproval.status': 'PENDING' },
      ],
    };
    const filter = decided
      ? {
        ...base,
        $or: [
          {
            'managerApproval.approver': uid,
            'managerApproval.approvers.0': { $exists: false },
            'managerApproval.status': { $in: ['APPROVED', 'REJECTED'] },
          },
          {
            'managerApproval.approvers': { $elemMatch: { approver: uid, status: { $in: ['APPROVED', 'REJECTED'] } } },
          },
          { 'financeApproval.approver': uid, 'financeApproval.status': { $in: ['APPROVED', 'REJECTED'] } },
        ],
      }
      : pendingFilter;

    const pcBase = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      providerType: 'TEAM_LEAD',
      providerEmployeeId: uid,
    };
    const pcRetBase = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      recipientType: 'TEAM_LEAD',
      recipientEmployeeId: uid,
    };
    const epoBase = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      'earlyPunchOutRequest.approver': uid,
    };
    const holidayWorkBase = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      'holidayWorkPayRequest.approver': uid,
    };
    const deferBase = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      reportingManagerId: uid,
    };
    const enhApprovalBase = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      providerType: { $ne: 'TEAM_LEAD' },
      $or: [
        { status: 'PENDING_RM_APPROVAL', 'rmApproval.approver': uid },
        { status: 'PENDING_VP_APPROVAL', 'vpApproval.approver': uid, 'vpApproval.approvers.0': { $exists: false } },
        { status: 'PENDING_VP_APPROVAL', 'vpApproval.approvers': { $elemMatch: { approver: uid, status: 'PENDING' } } },
      ],
    };
    const enhApprovalAny = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      providerType: { $ne: 'TEAM_LEAD' },
      $or: [
        { 'rmApproval.approver': uid },
        { 'vpApproval.approver': uid },
        { 'vpApproval.approvers.approver': uid },
      ],
    };
    const breakBase = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      breaks: { $elemMatch: { approver: uid, status: 'PENDING' } },
    };
    const breakAnyBase = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      breaks: { $elemMatch: { approver: uid, status: { $in: ['PENDING', 'APPROVED', 'REJECTED', 'COMPLETED'] } } },
    };
    const OutstationRequest = require('../../../../models/OutstationRequest');
    const outReqBase = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      approverId: uid,
    };
    const [claims, pendingCount, isApprover, isFinanceHead, headRec, pettyCashAdvPendingCount, pettyCashRetPendingCount, earlyPunchOutPendingCount, holidayWorkPayPendingCount, breakPendingCount, enhancedDeferPendingCount, enhancementApprovalPendingCount, outstationRequestPendingCount, isAdvanceProvider, hasAnyPcReq, hasAnyPcRetReq, hasAnyEpoReq, hasAnyHolidayWorkReq, hasAnyBreakReq, hasAnyDeferReq, hasAnyEnhApproval, hasAnyOutstationReq] = await Promise.all([
      ExpenseClaim.find(filter)
        .populate(POPULATE)
        .sort(decided ? { updatedAt: -1, submittedAt: -1, createdAt: -1 } : { submittedAt: 1, createdAt: 1 })
        .limit(decided ? 100 : 500)
        .lean(),
      ExpenseClaim.countDocuments(pendingFilter),
      approvers.isPotentialApprover(req.user, companyId),
      finance.isFinanceHeadUser(uid, companyId),
      companyId && companyId !== 'ALL' ? finance.getFinanceHeadRecord(companyId).catch(() => null) : Promise.resolve(null),
      PettyCashRequest.countDocuments({ ...pcBase, status: 'PENDING' }),
      PettyCashReturnRequest.countDocuments({ ...pcRetBase, status: 'PENDING' }),
      Attendance.countDocuments({ ...epoBase, 'earlyPunchOutRequest.status': 'PENDING' }),
      Attendance.countDocuments({ ...holidayWorkBase, 'holidayWorkPayRequest.status': 'PENDING' }),
      Attendance.countDocuments(breakBase),
      EnhancedPettyCashDeferRequest.countDocuments({ ...deferBase, status: 'PENDING' }),
      PettyCashRequest.countDocuments(enhApprovalBase),
      OutstationRequest.countDocuments({ ...outReqBase, status: 'PENDING' }),
      PettyCashWallet.exists({ ...(companyId && companyId !== 'ALL' ? { companyId } : {}), employeeId: uid, isAdvanceProvider: true }),
      PettyCashRequest.exists(pcBase),
      PettyCashReturnRequest.exists(pcRetBase),
      Attendance.exists({ ...epoBase, 'earlyPunchOutRequest.status': { $in: ['PENDING', 'APPROVED', 'REJECTED'] } }),
      Attendance.exists({ ...holidayWorkBase, 'holidayWorkPayRequest.status': { $in: ['PENDING', 'APPROVED', 'REJECTED'] } }),
      Attendance.exists(breakAnyBase),
      EnhancedPettyCashDeferRequest.exists(deferBase),
      PettyCashRequest.exists(enhApprovalAny),
      OutstationRequest.exists(outReqBase),
    ]);
    const pettyCashPendingCount = pettyCashAdvPendingCount + pettyCashRetPendingCount + enhancedDeferPendingCount + enhancementApprovalPendingCount;
    const data = claims.map((c) => {
      const fin = c.financeApproval || {};
      const hasActualFinance = Boolean(
        (fin.status && fin.status !== 'NOT_REQUIRED') ||
        fin.approver ||
        fin.approverName
      );
      const headId = headRec?.employee?._id ? String(headRec.employee._id) : '';
      const cSlots = Array.isArray(c.managerApproval?.approvers) ? c.managerApproval.approvers : [];
      const allMgrIds = new Set([
        String(c.managerApproval?.approver?._id || c.managerApproval?.approver || ''),
        ...cSlots.map((s) => String(s?.approver?._id || s?.approver || '')),
      ].filter(Boolean));
      const cfoSkippedByDedupe = Boolean(
        !hasActualFinance &&
        headId &&
        (access.isCreator(c, headId) || access.isOnClaim(c, headId) || allMgrIds.has(headId))
      );
      const needsSecond = Boolean(
        hasActualFinance ||
        (!cfoSkippedByDedupe && finance.needsFinanceApproval(c, { financeHead: headRec }))
      );
      const enrichedFin = needsSecond && !fin.approver && !fin.approverName && headRec?.employee
        ? { ...fin, status: fin.status || 'NOT_REQUIRED', approver: headRec.employee, approverName: headRec.employee.name || '' }
        : fin;
      return {
        ...withPermissions(req, { ...c, financeApproval: enrichedFin }),
        requiresSecondApproval: needsSecond,
        // Which approval this user gives on the claim: MANAGER (1st) or FINANCE (2nd, CFO / Finance Head)
        myApprovalStage: access.isFinanceApprover(c, uid) ? 'FINANCE' : 'MANAGER',
      };
    });
    if (decided) {
      const toTs = (v) => {
        if (!v) return 0;
        const t = new Date(v).getTime();
        return Number.isFinite(t) ? t : 0;
      };
      const latestClaimTs = (c) => Math.max(
        toTs(c.financeApproval?.decidedAt),
        toTs(c.managerApproval?.decidedAt),
        toTs(c.managerApproval?.requestedAt),
        toTs(c.submittedAt),
        toTs(c.createdAt),
      );
      data.sort((a, b) => latestClaimTs(b) - latestClaimTs(a));
    }
    const totalPending = pendingCount + pettyCashPendingCount + earlyPunchOutPendingCount + holidayWorkPayPendingCount + breakPendingCount + outstationRequestPendingCount;
    res.json({
      success: true,
      data,
      pendingCount: totalPending,
      claimPendingCount: pendingCount,
      pettyCashPendingCount,
      pettyCashAdvancePendingCount: pettyCashAdvPendingCount,
      pettyCashReturnPendingCount: pettyCashRetPendingCount,
      enhancedDeferPendingCount,
      enhancementApprovalPendingCount,
      earlyPunchOutPendingCount,
      holidayWorkPayPendingCount,
      breakPendingCount,
      outstationRequestPendingCount,
      isApprover: Boolean(isApprover || isFinanceHead || isAdvanceProvider || hasAnyPcReq || hasAnyPcRetReq || hasAnyEpoReq || hasAnyHolidayWorkReq || hasAnyBreakReq || hasAnyDeferReq || hasAnyEnhApproval || hasAnyOutstationReq || totalPending > 0),
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/**
 * GET /api/expense/approvals/reporting-manager-pending
 * Super Admin / Company Admin queue of all claims currently awaiting Reporting Manager approval.
 */
exports.reportingManagerPending = async (req, res) => {
  try {
    if (!access.isSuperAdmin(req.user) && !access.isCompanyAdmin(req.user)) {
      return fail(res, 403, 'Only Super Admin or Company Admin can view Reporting Manager pending approvals.');
    }
    const companyId = access.resolveCompanyId(req, { allowAll: true });
    const filter = {
      status: 'APPROVAL_PENDING',
      'managerApproval.status': 'PENDING',
      'financeApproval.status': { $ne: 'PENDING' },
    };
    if (companyId && companyId !== 'ALL') filter.companyId = companyId;

    const { conditions: extraConditions, hasFilters } = await access.buildPendingClaimFilters(req.query, {
      companyId,
      includeDate: true,
      includeStatusFilter: false,
      includeRmSearch: true,
    });
    const effectiveFilter = hasFilters ? { $and: [filter, ...extraConditions] } : filter;

    const hasPagination = req.query.limit !== undefined && req.query.limit !== '';
    const limit = hasPagination ? Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 15)) : 500;
    const page = hasPagination ? Math.max(1, parseInt(req.query.page, 10) || 1) : 1;
    const hasOffset = req.query.offset !== undefined && req.query.offset !== '';
    const skip = hasPagination ? (hasOffset ? Math.max(0, parseInt(req.query.offset, 10) || 0) : (page - 1) * limit) : 0;
    const skipCounts = hasPagination && req.query.skipCounts === 'true';

    let findQuery = ExpenseClaim.find(effectiveFilter)
      .sort({ submittedAt: -1, createdAt: -1 })
      .skip(skip)
      .limit(skipCounts ? limit + 1 : limit);
    if (hasPagination) {
      findQuery = findQuery.select('-timeline');
    } else {
      findQuery = findQuery.populate([
        ...POPULATE,
        { path: 'companyId', select: 'name code' },
      ]);
    }

    const [rawClaims, total] = await Promise.all([
      findQuery.lean(),
      skipCounts ? Promise.resolve(null) : ExpenseClaim.countDocuments(effectiveFilter),
    ]);
    const hasMore = hasPagination
      ? (skipCounts ? rawClaims.length > limit : skip + rawClaims.length < total)
      : false;
    const claims = skipCounts && rawClaims.length > limit ? rawClaims.slice(0, limit) : rawClaims;

    if (hasPagination && claims.length > 0) {
      const UserModel = mongoose.models.User || require('../../../../models/User');
      const CompanyModel = mongoose.models.Company || require('../../../../models/Company');
      const userIds = new Set();
      const compIds = new Set();
      const extractId = (v) => (v && typeof v === 'object' ? (v._id || v) : v);
      const addU = (v) => {
        const id = extractId(v);
        if (id) userIds.add(String(id));
      };
      for (const c of claims) {
        addU(c.submittedBy);
        addU(c.managerApproval?.approver);
        if (Array.isArray(c.managerApproval?.approvers)) {
          for (const slot of c.managerApproval.approvers) addU(slot?.approver);
        }
        addU(c.financeApproval?.approver);
        addU(c.accountsApproval?.approvedBy);
        if (Array.isArray(c.employeeClaims)) {
          for (const ec of c.employeeClaims) addU(ec?.employee?.employeeId);
        }
        if (c.companyId && !c.companyId.name) {
          const cid = extractId(c.companyId);
          if (cid) compIds.add(String(cid));
        }
      }
      const [users, companies] = await Promise.all([
        userIds.size > 0
          ? UserModel.find({ _id: { $in: Array.from(userIds) } }).select('name employeeIdCode department designation role roleCode').lean()
          : Promise.resolve([]),
        compIds.size > 0
          ? CompanyModel.find({ _id: { $in: Array.from(compIds) } }).select('name code').lean()
          : Promise.resolve([]),
      ]);
      const uMap = new Map(users.map((u) => [String(u._id), u]));
      const cMap = new Map(companies.map((co) => [String(co._id), co]));
      const pickU = (v) => {
        if (!v) return v;
        const id = extractId(v);
        return id ? (uMap.get(String(id)) || v) : v;
      };
      for (const c of claims) {
        if (c.submittedBy) c.submittedBy = pickU(c.submittedBy);
        if (c.companyId) {
          const cid = extractId(c.companyId);
          if (cid && cMap.has(String(cid))) c.companyId = cMap.get(String(cid));
        }
        if (c.managerApproval?.approver) c.managerApproval.approver = pickU(c.managerApproval.approver);
        if (Array.isArray(c.managerApproval?.approvers)) {
          for (const slot of c.managerApproval.approvers) {
            if (slot?.approver) slot.approver = pickU(slot.approver);
          }
        }
        if (c.financeApproval?.approver) c.financeApproval.approver = pickU(c.financeApproval.approver);
        if (c.accountsApproval?.approvedBy) c.accountsApproval.approvedBy = pickU(c.accountsApproval.approvedBy);
        if (Array.isArray(c.employeeClaims)) {
          for (const ec of c.employeeClaims) {
            if (ec?.employee?.employeeId) ec.employee.employeeId = pickU(ec.employee.employeeId);
          }
        }
      }
    }

    res.json({
      success: true,
      ...(skipCounts ? {} : (hasFilters ? { filteredTotal: total, total } : { count: total, total })),
      filtered: hasFilters,
      page,
      limit,
      hasMore,
      data: claims.map((c) => withPermissions(req, c)),
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

async function loadForDecision(req, res) {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) { fail(res, 404, 'Claim not found'); return null; }
  const claim = await ExpenseClaim.findById(req.params.id);
  if (!claim || !access.canViewClaim(req, claim)) { fail(res, 404, 'Claim not found'); return null; }
  const uid = access.userId(req);
  const perms = access.claimPermissions(req, claim);
  if (!perms.canApprove) {
    if (!perms.awaitingApproval) {
      fail(res, 409, 'This claim is no longer waiting for approval.');
    } else if (access.isCreator(claim, uid) || access.isOnClaim(claim, uid)) {
      fail(res, 403, 'You cannot approve a claim you are part of.');
    } else if (!access.isFinanceStage(claim) && access.isDecidedManagerApprover(claim, uid)) {
      fail(res, 409, 'You have already approved this claim. Awaiting approval from remaining approver(s).');
    } else if (!access.isCurrentStageApprover(claim, uid) && !access.isCompanyAdmin(req.user)) {
      fail(res, 403, access.isFinanceStage(claim)
        ? 'This claim is waiting for the CFO / Finance Head approval.'
        : 'Only the approver selected on this claim can decide it.');
    } else {
      fail(res, 403, 'You cannot approve a claim you are part of.');
    }
    return null;
  }
  return claim;
}

const { isStockPurchaseClaim } = finance;

const kindLabel = (ma, claim) => {
  if (ma?.kind === 'FULL_PAYMENT' || claim?.fullPayment?.requested || claim?.requestFullPayment) return 'Full payment';
  if (isStockPurchaseClaim(claim)) return 'Stock purchase';
  const ct = String(claim?.claimType || claim?.expenseType || '').toUpperCase();
  if (ct === 'LODGING') return 'Lodging';
  if (ct === 'TRAVEL') return 'Travel';
  if (ct === 'CONVEYANCE') return 'Local conveyance';
  if (ct === 'FOOD') return 'Food';
  if (ct === 'COMBINE' || ct === 'COMBINED') return 'Combined expense';
  return 'Other expense';
};

/** POST /api/expense/claims/:id/approve — Body: { remarks? } */
exports.approveClaim = async (req, res) => {
  try {
    const claim = await loadForDecision(req, res);
    if (!claim) return;
    const remarks = str(req.body?.remarks || req.body?.adminNote || req.body?.reason, 500);
    if (!remarks) return fail(res, 422, 'Approval remark is required.');
    const now = new Date();
    const name = req.user.name || '';
    const before = access.snapshot(claim);
    const isFull = !!claim.fullPayment?.requested;
    const financeStage = access.isFinanceStage(claim);
    const maSlots = Array.isArray(claim.managerApproval?.approvers) ? claim.managerApproval.approvers : [];
    const isMultiVp = !financeStage && maSlots.length > 1;
    const uidStr = String(req.user._id);
    const myPendingSlot = isMultiVp
      ? maSlots.find((s) => String(s?.approver?._id || s?.approver || '') === uidStr && String(s?.status || 'PENDING').toUpperCase() === 'PENDING')
      : null;
    const myAlreadyDecidedSlot = isMultiVp
      ? maSlots.find((s) => String(s?.approver?._id || s?.approver || '') === uidStr && String(s?.status || 'PENDING').toUpperCase() !== 'PENDING')
      : null;

    // 1st approval of a Full Payment / Stock Purchase claim: forward to the company's
    // CFO / Finance Head for the 2nd approval (skipped when none is configured, or when
    // the Finance Head is on the claim / is one of the 1st-stage approvers).
    let financeHead = null;
    const claimCompanyId = claim.companyId?._id || claim.companyId || claim.company?._id || claim.company || access.resolveCompanyId(req);
    if (!financeStage) {
      const headRec = await finance.getFinanceHeadRecord(claimCompanyId).catch(() => null);
      if (finance.needsFinanceApproval(claim, { financeHead: headRec })) {
        const head = headRec?.employee || await finance.getFinanceHead(claimCompanyId).catch(() => null);
        const headId = head ? String(head._id) : '';
        const allManagerIds = new Set([
          String(claim.managerApproval?.approver?._id || claim.managerApproval?.approver || ''),
          ...maSlots.map((s) => String(s?.approver?._id || s?.approver || '')),
        ].filter(Boolean));
        const headOnClaim = headId && (access.isCreator(claim, headId) || access.isOnClaim(claim, headId));
        if (headId && !headOnClaim && !allManagerIds.has(headId) && headId !== uidStr) financeHead = head;
      }
    }

    const firstRoleLabel = approvers.getApproverRoleLabel(claim.managerApproval?.approverRole);

    // Multi-VP co-approval: ALL mapped VPs must approve before advancing to CFO / Accounts.
    if (isMultiVp) {
      let currentClaim = claim;
      if (myPendingSlot) {
        const slotUpdated = await ExpenseClaim.findOneAndUpdate(
          {
            _id: claim._id,
            ...(claim.companyId ? { companyId: claim.companyId } : {}),
            status: 'APPROVAL_PENDING',
            'financeApproval.status': { $ne: 'PENDING' },
            'managerApproval.approvers': { $elemMatch: { approver: req.user._id, status: 'PENDING' } },
          },
          {
            $set: {
              'managerApproval.approvers.$.status': 'APPROVED',
              'managerApproval.approvers.$.decidedBy': req.user._id,
              'managerApproval.approvers.$.decidedByName': name,
              'managerApproval.approvers.$.decidedAt': now,
              'managerApproval.approvers.$.remarks': remarks,
            },
            $push: {
              approvalHistory: { user: req.user._id, role: req.user.role, action: 'approved', timestamp: now, remarks },
              timeline: {
                action: 'APPROVED',
                description: `${kindLabel(claim.managerApproval, claim)} co-approved by ${name || 'approver'} (${firstRoleLabel})${remarks ? `: ${remarks}` : ''}.`,
                user: req.user._id,
                timestamp: now,
              },
            },
          },
          { new: true }
        );
        if (!slotUpdated) return fail(res, 409, 'This claim was already processed.');
        currentClaim = slotUpdated;

        const updatedSlots = Array.isArray(currentClaim.managerApproval?.approvers) ? currentClaim.managerApproval.approvers : [];
        const remainingPending = updatedSlots.filter((s) => String(s?.status || 'PENDING').toUpperCase() !== 'APPROVED');
        if (remainingPending.length > 0) {
          const pendingNames = remainingPending.map((s) => s.approverName || 'Dept. VP').filter(Boolean).join(', ');
          await access.audit({
            req,
            action: isFull ? 'FULL_PAYMENT_APPROVED' : 'OTHER_EXPENSE_APPROVED',
            claim: currentClaim,
            description: `${kindLabel(currentClaim.managerApproval, currentClaim)} co-approved on ${currentClaim.claimNumber} by ${name} (${updatedSlots.length - remainingPending.length}/${updatedSlots.length} VPs). Awaiting: ${pendingNames}.`,
            before,
            after: access.snapshot(currentClaim),
            metadata: { remarks, approvedCount: updatedSlots.length - remainingPending.length, totalCount: updatedSlots.length },
          });
          return res.json({ success: true, data: withPermissions(req, currentClaim) });
        }
      } else if (myAlreadyDecidedSlot) {
        return fail(res, 409, 'You have already approved this claim. Awaiting approval from remaining approver(s).');
      } else if (!access.isCompanyAdmin(req.user)) {
        return fail(res, 409, 'You have already approved this claim or are not assigned.');
      }

      // All mapped VPs have approved (or Company Admin override): finalize Step 1 atomically.
      const finalizedSlots = (currentClaim.managerApproval?.approvers || []).map((s) => {
        const plain = s.toObject ? s.toObject() : { ...s };
        if (String(plain.status || 'PENDING').toUpperCase() !== 'APPROVED') {
          return {
            ...plain,
            status: 'APPROVED',
            decidedBy: req.user._id,
            decidedByName: name,
            decidedAt: now,
            remarks,
          };
        }
        return plain;
      });
      const allRemarks = finalizedSlots
        .map((s) => (s.remarks ? `${s.approverName || 'VP'}: ${s.remarks}` : ''))
        .filter(Boolean)
        .join(' | ')
        .slice(0, 500) || remarks;

      const finalizeQuery = {
        _id: claim._id,
        ...(claim.companyId ? { companyId: claim.companyId } : {}),
        status: 'APPROVAL_PENDING',
        'managerApproval.status': 'PENDING',
        'financeApproval.status': { $ne: 'PENDING' },
      };

      if (financeHead) {
        const headName = financeHead.name || 'CFO / Finance Head';
        const forwarded = await ExpenseClaim.findOneAndUpdate(
          finalizeQuery,
          {
            $set: {
              'managerApproval.status': 'APPROVED',
              'managerApproval.decidedAt': now,
              'managerApproval.remarks': allRemarks,
              'managerApproval.approvers': finalizedSlots,
              financeApproval: {
                approver: financeHead._id,
                approverName: financeHead.name || '',
                status: 'PENDING',
                requestedAt: now,
                decidedAt: null,
                remarks: '',
              },
            },
            $push: {
              ...(!myPendingSlot ? { approvalHistory: { user: req.user._id, role: req.user.role, action: 'approved', timestamp: now, remarks } } : {}),
              timeline: {
                action: 'APPROVED',
                description: `All ${finalizedSlots.length} ${firstRoleLabel} approvals completed${!myPendingSlot ? ` (Admin override by ${name || 'Admin'})` : ''}. Awaiting 2nd approval from ${headName} (CFO / Finance Head).`,
                user: req.user._id,
                timestamp: now,
              },
            },
          },
          { new: true }
        );
        if (!forwarded) {
          const latest = await ExpenseClaim.findById(claim._id);
          return res.json({ success: true, data: withPermissions(req, latest || currentClaim) });
        }
        await access.audit({
          req,
          action: 'FINANCE_APPROVAL_REQUESTED',
          claim: forwarded,
          description: `All ${finalizedSlots.length} ${firstRoleLabel} approvals completed on ${forwarded.claimNumber}. 2nd approval requested from ${headName} (CFO / Finance Head).`,
          before,
          after: access.snapshot(forwarded),
          metadata: { remarks, financeApprover: financeHead._id },
        });
        await require('../services/claimNotifications').notifyFinanceApprovalRequested(req, forwarded);
        return res.json({ success: true, data: withPermissions(req, forwarded) });
      }

      const finalSet = {
        status: 'SUBMITTED',
        paymentStatus: 'PENDING',
        'managerApproval.status': 'APPROVED',
        'managerApproval.decidedAt': now,
        'managerApproval.remarks': allRemarks,
        'managerApproval.approvers': finalizedSlots,
      };
      if (isFull) {
        const approvedAmount = round2(claim.grandRequested || 0);
        Object.assign(finalSet, {
          'fullPayment.status': 'APPROVED',
          'fullPayment.approvedAmount': approvedAmount,
          'fullPayment.decidedBy': req.user._id,
          'fullPayment.decidedByName': name,
          'fullPayment.decidedAt': now,
          'fullPayment.decisionRemarks': allRemarks,
          payableAmount: computePayable({ ...claim.toObject(), fullPayment: { requested: true, status: 'APPROVED', approvedAmount } }),
        });
      }
      const finalized = await ExpenseClaim.findOneAndUpdate(
        finalizeQuery,
        {
          $set: finalSet,
          $push: {
            ...(!myPendingSlot ? { approvalHistory: { user: req.user._id, role: req.user.role, action: 'approved', timestamp: now, remarks } } : {}),
            timeline: {
              action: 'APPROVED',
              description: `All ${finalizedSlots.length} ${firstRoleLabel} approvals completed${!myPendingSlot ? ` (Admin override by ${name || 'Admin'})` : ''}. Sent to Accounts${isFull ? ` (payable ${formatINR(claim.grandRequested)})` : ''}.`,
              user: req.user._id,
              timestamp: now,
            },
          },
        },
        { new: true }
      );
      if (!finalized) {
        const latest = await ExpenseClaim.findById(claim._id);
        return res.json({ success: true, data: withPermissions(req, latest || currentClaim) });
      }
      await access.audit({
        req,
        action: isFull ? 'FULL_PAYMENT_APPROVED' : 'OTHER_EXPENSE_APPROVED',
        claim: finalized,
        description: `All ${finalizedSlots.length} ${firstRoleLabel} approvals completed on ${finalized.claimNumber}. Sent to Accounts.`,
        before,
        after: access.snapshot(finalized),
        metadata: { remarks },
      });
      return res.json({ success: true, data: withPermissions(req, finalized) });
    }

    if (financeHead) {
      const fwdQuery = {
        _id: claim._id,
        ...(claim.companyId ? { companyId: claim.companyId } : {}),
        status: 'APPROVAL_PENDING',
        'financeApproval.status': { $ne: 'PENDING' },
      };
      if (!access.isCompanyAdmin(req.user)) fwdQuery['managerApproval.approver'] = req.user._id;
      const headName = financeHead.name || 'CFO / Finance Head';
      const forwarded = await ExpenseClaim.findOneAndUpdate(
        fwdQuery,
        {
          $set: {
            'managerApproval.status': 'APPROVED',
            'managerApproval.decidedAt': now,
            'managerApproval.remarks': remarks,
            financeApproval: {
              approver: financeHead._id,
              approverName: financeHead.name || '',
              status: 'PENDING',
              requestedAt: now,
              decidedAt: null,
              remarks: '',
            },
          },
          $push: {
            approvalHistory: { user: req.user._id, role: req.user.role, action: 'approved', timestamp: now, remarks },
            timeline: {
              action: 'APPROVED',
              description: `${kindLabel(claim.managerApproval, claim)} approved by ${name || 'approver'} (${firstRoleLabel} - 1st approval)${remarks ? `: ${remarks}` : ''}. Awaiting 2nd approval from ${headName} (CFO / Finance Head).`,
              user: req.user._id,
              timestamp: now,
            },
          },
        },
        { new: true }
      );
      if (!forwarded) return fail(res, 409, 'This claim was already processed.');

      await access.audit({
        req,
        action: 'FINANCE_APPROVAL_REQUESTED',
        claim: forwarded,
        description: `${kindLabel(forwarded.managerApproval, forwarded)} 1st approval by ${name} on ${forwarded.claimNumber}. 2nd approval requested from ${headName} (CFO / Finance Head).`,
        before,
        after: access.snapshot(forwarded),
        metadata: { remarks, financeApprover: financeHead._id },
      });
      // Notify the CFO / Finance Head that the claim is awaiting the 2nd approval
      await require('../services/claimNotifications').notifyFinanceApprovalRequested(req, forwarded);
      return res.json({ success: true, data: withPermissions(req, forwarded) });
    }

    const set = financeStage
      ? {
        status: 'SUBMITTED',
        paymentStatus: 'PENDING',
        'financeApproval.status': 'APPROVED',
        'financeApproval.decidedAt': now,
        'financeApproval.remarks': remarks,
      }
      : {
        status: 'SUBMITTED',
        paymentStatus: 'PENDING',
        'managerApproval.status': 'APPROVED',
        'managerApproval.decidedAt': now,
        'managerApproval.remarks': remarks,
      };
    if (isFull) {
      const approvedAmount = round2(claim.grandRequested || 0);
      Object.assign(set, {
        'fullPayment.status': 'APPROVED',
        'fullPayment.approvedAmount': approvedAmount,
        'fullPayment.decidedBy': req.user._id,
        'fullPayment.decidedByName': name,
        'fullPayment.decidedAt': now,
        'fullPayment.decisionRemarks': remarks,
        payableAmount: computePayable({ ...claim.toObject(), fullPayment: { requested: true, status: 'APPROVED', approvedAmount } }),
      });
    }

    // Atomic: the assigned approver OR company/super admin, only while still awaiting approval.
    const query = {
      _id: claim._id,
      ...(claim.companyId ? { companyId: claim.companyId } : {}),
      status: 'APPROVAL_PENDING',
    };
    query['financeApproval.status'] = financeStage ? 'PENDING' : { $ne: 'PENDING' };
    if (!access.isCompanyAdmin(req.user)) {
      query[financeStage ? 'financeApproval.approver' : 'managerApproval.approver'] = req.user._id;
    }
    const stageSuffix = financeStage ? ' (2nd approval - CFO / Finance Head)' : ` (${firstRoleLabel})`;
    const updated = await ExpenseClaim.findOneAndUpdate(
      query,
      {
        $set: set,
        $push: {
          approvalHistory: { user: req.user._id, role: req.user.role, action: 'approved', timestamp: now, remarks },
          timeline: {
            action: 'APPROVED',
            description: `${kindLabel(claim.managerApproval, claim)} approved by ${name || 'approver'}${stageSuffix}${remarks ? `: ${remarks}` : ''}. Sent to Accounts${isFull ? ` (payable ${formatINR(claim.grandRequested)})` : ''}.`,
            user: req.user._id,
            timestamp: now,
          },
        },
      },
      { new: true }
    );
    if (!updated) return fail(res, 409, 'This claim was already processed.');

    await access.audit({
      req,
      action: isFull ? 'FULL_PAYMENT_APPROVED' : 'OTHER_EXPENSE_APPROVED',
      claim: updated,
      description: `${kindLabel(updated.managerApproval, updated)} approved on ${updated.claimNumber} by ${name}${stageSuffix}.`,
      before,
      after: access.snapshot(updated),
      metadata: { remarks },
    });
    res.json({ success: true, data: withPermissions(req, updated) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/expense/claims/:id/approval-reject — Body: { reason } */
exports.rejectApproval = async (req, res) => {
  try {
    const claim = await loadForDecision(req, res);
    if (!claim) return;
    const rawReason = str(
      req.body?.reason ||
      req.body?.rejectionReason ||
      req.body?.remarks ||
      req.body?.adminNote ||
      req.body?.note ||
      (typeof req.body === 'string' ? req.body : '') ||
      '',
      500
    );
    const reason = rawReason.length >= 3
      ? rawReason
      : (rawReason ? `${rawReason} - Rejected by Approver` : 'Rejected by Approver');
    const now = new Date();
    const name = req.user.name || '';
    const before = access.snapshot(claim);
    const financeStage = access.isFinanceStage(claim);
    const maSlots = Array.isArray(claim.managerApproval?.approvers) ? claim.managerApproval.approvers : [];
    const isMultiVp = !financeStage && maSlots.length > 1;
    const uidStr = String(req.user._id);
    const myPendingSlot = isMultiVp
      ? maSlots.find((s) => String(s?.approver?._id || s?.approver || '') === uidStr && String(s?.status || 'PENDING').toUpperCase() === 'PENDING')
      : null;
    const myAlreadyDecidedSlot = isMultiVp
      ? maSlots.find((s) => String(s?.approver?._id || s?.approver || '') === uidStr && String(s?.status || 'PENDING').toUpperCase() !== 'PENDING')
      : null;
    if (isMultiVp && !myPendingSlot && myAlreadyDecidedSlot) {
      return fail(res, 409, 'You have already decided this claim. Awaiting decision from remaining approver(s).');
    }

    const set = {
      status: 'REJECTED',
      paymentStatus: 'REJECTED',
      accountsRemarks: reason,
      rejection: { reason, rejectedAt: now, rejectedBy: req.user._id, rejectedByName: name },
    };
    if (financeStage) {
      // 2nd approval (CFO / Finance Head) rejected: the Reporting Manager approval stays as decided.
      Object.assign(set, {
        'financeApproval.status': 'REJECTED',
        'financeApproval.decidedAt': now,
        'financeApproval.remarks': reason,
      });
    } else {
      Object.assign(set, {
        'managerApproval.status': 'REJECTED',
        'managerApproval.decidedAt': now,
        'managerApproval.remarks': reason,
      });
      if (isMultiVp && myPendingSlot) {
        Object.assign(set, {
          'managerApproval.approvers.$.status': 'REJECTED',
          'managerApproval.approvers.$.decidedBy': req.user._id,
          'managerApproval.approvers.$.decidedByName': name,
          'managerApproval.approvers.$.decidedAt': now,
          'managerApproval.approvers.$.remarks': reason,
        });
      }
    }
    if (claim.fullPayment?.requested) {
      Object.assign(set, {
        'fullPayment.status': 'REJECTED',
        'fullPayment.decidedBy': req.user._id,
        'fullPayment.decidedByName': name,
        'fullPayment.decidedAt': now,
        'fullPayment.decisionRemarks': reason,
      });
    }

    const query = {
      _id: claim._id,
      ...(claim.companyId ? { companyId: claim.companyId } : {}),
      status: 'APPROVAL_PENDING',
    };
    query['financeApproval.status'] = financeStage ? 'PENDING' : { $ne: 'PENDING' };
    if (isMultiVp && myPendingSlot) {
      query['managerApproval.approvers'] = { $elemMatch: { approver: req.user._id, status: 'PENDING' } };
    } else if (!access.isCompanyAdmin(req.user)) {
      if (financeStage) {
        query['financeApproval.approver'] = req.user._id;
      } else if (isMultiVp) {
        query['managerApproval.approvers'] = { $elemMatch: { approver: req.user._id, status: 'PENDING' } };
      } else {
        query['managerApproval.approver'] = req.user._id;
      }
    }
    const firstRoleLabel = approvers.getApproverRoleLabel(claim.managerApproval?.approverRole);
    const rejectSuffix = financeStage ? ' (2nd approval - CFO / Finance Head)' : ` (${firstRoleLabel})`;
    // Rejection + reversal of the submitter's petty cash debit, atomically.
    const updated = await pettyCash.runAtomic(async (session) => {
      const u = await ExpenseClaim.findOneAndUpdate(
        query,
        {
          $set: set,
          $push: {
            approvalHistory: { user: req.user._id, role: req.user.role, action: 'rejected', timestamp: now, remarks: reason },
            timeline: { action: 'REJECTED', description: `${kindLabel(claim.managerApproval, claim)} rejected by ${name || 'approver'}${rejectSuffix}: ${reason}`, user: req.user._id, timestamp: now },
          },
        },
        { new: true, session: session || undefined }
      );
      if (u) await pettyCash.syncClaimDebit(u, { session, req });
      return u;
    });
    if (!updated) return fail(res, 409, 'This claim was already processed.');

    await access.audit({
      req,
      action: 'APPROVAL_REJECTED',
      claim: updated,
      description: `${kindLabel(updated.managerApproval, updated)} rejected on ${updated.claimNumber} by ${name}${rejectSuffix}: ${reason}`,
      before,
      after: access.snapshot(updated),
      metadata: { reason },
    });
    res.json({ success: true, data: withPermissions(req, updated) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};
