const mongoose = require('mongoose');
try { require('../../../../models/Company'); } catch (_) { }
try { require('../../../../models/User'); } catch (_) { }
try { require('../../../../models/Location'); } catch (_) { }
const User = require('../../../../models/User');
const ExpenseClaim = require('../models/ExpenseClaim');
const ExpenseAuditLog = require('../models/ExpenseAuditLog');
const CityClassification = require('../models/CityClassification');
const { ensureExpenseMasters } = require('../services/seedExpenseMasters');
const access = require('../services/expenseAccess');
const approverService = require('../services/approverService');
const { computePayable, formatINR, approvalKindFor } = require('../services/claimRules');
const { round2, roundRupee } = require('../services/calculationEngine');
const pettyCash = require('../services/pettyCashService');
const enhancedPettyCash = require('../services/enhancedPettyCashService');
const { buildExpenseReportWorkbook, formatReadableDate } = require('../services/expenseReportExcelService');

/**
 * Conditional claim update + petty cash wallet effect in ONE transaction.
 * walletFn = pettyCash.creditClaimPayment (Paid) or pettyCash.syncClaimDebit (Rejected / Reopened).
 * Returns null (and touches no wallet) when the claim was already processed.
 */
async function updateWithWallet(query, update, walletFn, req) {
  return pettyCash.runAtomic(async (session) => {
    const u = await ExpenseClaim.findOneAndUpdate(query, update, { new: true, session: session || undefined });
    if (u) {
      const res = await walletFn(u, { session, req });
      if (res?.wallet) u._walletBalancePaise = res.wallet.balancePaise;
    }
    return u;
  });
}

/**
 * Expense claim decisions + reporting.
 * Workflow:
 * - Standard claims: DRAFT -> SUBMITTED -> Step 1 Accounts Approval (ACCOUNTS_APPROVED) -> Step 2 Mark Paid (PAID) | REJECTED.
 * - Full Payment & Stock Purchase: DRAFT -> Step 1 Reporting Manager (APPROVAL_PENDING) -> Step 2 CFO / Finance Head (FINANCE_APPROVAL_PENDING) -> SUBMITTED -> Accounts Approval -> PAID.
 * - Other Expense (above direct account limit): DRAFT -> Step 1 Reporting Manager (APPROVAL_PENDING) -> SUBMITTED -> Accounts Approval -> PAID.
 * Rejected claims can only be reopened by a Company Admin / Super Admin through the audited /reopen endpoint.
 */

const resolveTenantCompanyId = async (req) => access.resolveCompanyId(req, { allowAll: true });
const { isHR, isAccounts } = access;

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const str = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);

async function loadClaim(req, res) {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) { fail(res, 404, 'Claim not found'); return null; }
  const claim = await ExpenseClaim.findById(req.params.id);
  if (!claim) { fail(res, 404, 'Claim not found'); return null; }
  if (!access.sameCompany(claim, await resolveTenantCompanyId(req))) { fail(res, 404, 'Claim not found'); return null; }
  return claim;
}

const POPULATE_QUEUE = [
  { path: 'submittedBy', select: 'name employeeIdCode department designation' },
  { path: 'companyId', select: 'name code' },
  { path: 'managerApproval.approver', select: 'name employeeIdCode department designation role roleCode' },
  { path: 'financeApproval.approver', select: 'name employeeIdCode department designation role roleCode' },
  { path: 'accountsApproval.approvedBy', select: 'name employeeIdCode department designation role roleCode' },
  { path: 'fullPayment.decidedBy', select: 'name employeeIdCode department designation' },
  { path: 'disbursement.recordedBy', select: 'name employeeIdCode department designation' },
  { path: 'rejection.rejectedBy', select: 'name employeeIdCode department designation' },
];

const withPermissions = (req, claim, opts = {}) => {
  const c = claim.toObject ? claim.toObject() : claim;
  const pc = c.pettyCash || {};
  const isPaid = access.businessStatus(c) === 'PAID';
  const pettyCashSummary = {
    debitedAmount: pettyCash.fromPaise(pc.debitedPaise || 0),
    creditedAmount: isPaid ? pettyCash.fromPaise(pc.creditedPaise || 0) : 0,
    ...(claim._walletBalancePaise !== undefined ? { walletBalance: pettyCash.fromPaise(claim._walletBalancePaise) } : {}),
  };
  return { ...c, pettyCashSummary, permissions: access.claimPermissions(req, c, opts) };
};

const flagForClaim = (map, c) => {
  const cid = String(c?.companyId?._id || c?.companyId || c?.company?._id || c?.company || '');
  return map && map.has(cid) ? map.get(cid) : true;
};

const Company = mongoose.models.Company || require('../../../../models/Company');
const USER_QUEUE_SELECT = 'name employeeIdCode department designation role roleCode';

async function hydrateQueueClaims(claims, preloadedCompany = null) {
  if (!Array.isArray(claims) || claims.length === 0) return claims;
  const userIds = new Set();
  const companyIds = new Set();
  const extractId = (v) => (v && typeof v === 'object' ? (v._id || v) : v);
  const addUser = (v) => {
    const id = extractId(v);
    if (id) userIds.add(String(id));
  };
  for (const c of claims) {
    addUser(c.submittedBy);
    addUser(c.managerApproval?.approver);
    addUser(c.financeApproval?.approver);
    addUser(c.accountsApproval?.approvedBy);
    addUser(c.fullPayment?.decidedBy);
    addUser(c.disbursement?.recordedBy);
    addUser(c.rejection?.rejectedBy);
    if (!preloadedCompany && c.companyId && !c.companyId.name) {
      const cid = extractId(c.companyId);
      if (cid) companyIds.add(String(cid));
    }
  }
  const [users, companies] = await Promise.all([
    userIds.size > 0
      ? User.find({ _id: { $in: Array.from(userIds) } }).select(USER_QUEUE_SELECT).lean()
      : Promise.resolve([]),
    !preloadedCompany && companyIds.size > 0
      ? Company.find({ _id: { $in: Array.from(companyIds) } }).select('name code').lean()
      : Promise.resolve([]),
  ]);
  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const compMap = new Map(companies.map((co) => [String(co._id), co]));
  if (preloadedCompany?._id) compMap.set(String(preloadedCompany._id), preloadedCompany);

  const pickUser = (v) => {
    if (!v) return v;
    const id = extractId(v);
    return id ? (userMap.get(String(id)) || v) : v;
  };
  for (const c of claims) {
    if (c.submittedBy) c.submittedBy = pickUser(c.submittedBy);
    if (c.companyId) {
      const cid = extractId(c.companyId);
      if (cid && compMap.has(String(cid))) c.companyId = compMap.get(String(cid));
    }
    if (c.managerApproval?.approver) c.managerApproval.approver = pickUser(c.managerApproval.approver);
    if (c.financeApproval?.approver) c.financeApproval.approver = pickUser(c.financeApproval.approver);
    if (c.accountsApproval?.approvedBy) c.accountsApproval.approvedBy = pickUser(c.accountsApproval.approvedBy);
    if (c.fullPayment?.decidedBy) c.fullPayment.decidedBy = pickUser(c.fullPayment.decidedBy);
    if (c.disbursement?.recordedBy) c.disbursement.recordedBy = pickUser(c.disbursement.recordedBy);
    if (c.rejection?.rejectedBy) c.rejection.rejectedBy = pickUser(c.rejection.rejectedBy);
  }
  return claims;
}

/**
 * GET /api/expense/accounts/pending — Pending claims waiting for a Paid / Rejected decision.
 * Supports optional server-side pagination (?page=1&limit=15&stage=PENDING_APPROVAL|APPROVED|ALL&skipCounts=true)
 * while preserving full backward compatibility for countOnly=true (Sidebar) and unpaginated callers.
 */
exports.pendingQueue = async (req, res) => {
  try {
    if (!isAccounts(req.user) && !isHR(req.user)) return fail(res, 403, 'Accounts, HR or Admin role required.');
    const companyId = await resolveTenantCompanyId(req);
    const baseFilter = {
      'managerApproval.status': { $nin: ['PENDING', 'REJECTED'] },
      'financeApproval.status': { $nin: ['PENDING', 'REJECTED'] },
    };
    if (companyId && companyId !== 'ALL') baseFilter.companyId = companyId;

    const fullFilter = { ...baseFilter, status: { $in: access.PENDING_STATUSES } };
    if (req.query.countOnly === 'true') {
      const count = await ExpenseClaim.countDocuments(fullFilter);
      return res.json({ success: true, count });
    }

    const stage = String(req.query.stage || 'ALL').toUpperCase();
    const stageFilter = stage === 'PENDING_APPROVAL'
      ? { ...baseFilter, status: { $in: access.ACCOUNTS_APPROVAL_PENDING_STATUSES } }
      : stage === 'APPROVED'
        ? { ...baseFilter, status: { $in: access.ACCOUNTS_APPROVED_STATUSES } }
        : fullFilter;

    const { conditions: extraConditions, hasFilters } = await access.buildPendingClaimFilters(req.query, {
      companyId,
      includeDate: true,
      includeStatusFilter: true,
    });
    const effectiveStageFilter = hasFilters
      ? { $and: [stageFilter, ...extraConditions] }
      : stageFilter;

    const hasPagination = req.query.limit !== undefined && req.query.limit !== '';
    const limit = hasPagination ? Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 15)) : null;
    const page = hasPagination ? Math.max(1, parseInt(req.query.page, 10) || 1) : 1;
    const hasOffset = req.query.offset !== undefined && req.query.offset !== '';
    const skip = hasPagination ? (hasOffset ? Math.max(0, parseInt(req.query.offset, 10) || 0) : (page - 1) * limit) : 0;
    const skipCounts = hasPagination && req.query.skipCounts === 'true';
    const hasSingleCompany = Boolean(companyId && companyId !== 'ALL');

    let findQuery = ExpenseClaim.find(effectiveStageFilter)
      .sort(hasPagination ? { submittedAt: -1, createdAt: -1 } : { submittedAt: 1, createdAt: 1 });
    if (hasPagination) {
      findQuery = findQuery.select('-timeline').skip(skip).limit(skipCounts ? limit + 1 : limit);
    }

    const pendingApprovalFilter = { ...baseFilter, status: { $in: access.ACCOUNTS_APPROVAL_PENDING_STATUSES } };
    const approvedPendingFilter = { ...baseFilter, status: { $in: access.ACCOUNTS_APPROVED_STATUSES } };
    const historyFilter = { ...baseFilter, status: { $in: [...access.PAID_STATUSES, ...access.REJECTED_STATUSES] } };

    const [rawClaims, pendingApprovalCount, approvedPendingCount, historyCount, filteredTotal, preloadedCompany, preloadedAccReqMap] = await Promise.all([
      findQuery.lean(),
      (skipCounts || hasFilters) ? Promise.resolve(null) : ExpenseClaim.countDocuments(pendingApprovalFilter),
      (skipCounts || hasFilters) ? Promise.resolve(null) : ExpenseClaim.countDocuments(approvedPendingFilter),
      (skipCounts || hasFilters) ? Promise.resolve(null) : ExpenseClaim.countDocuments(historyFilter),
      (!skipCounts && hasFilters) ? ExpenseClaim.countDocuments(effectiveStageFilter) : Promise.resolve(null),
      hasSingleCompany ? Company.findById(companyId).select('name code').lean() : Promise.resolve(null),
      hasSingleCompany ? access.getAccountsApprovalRequiredMap([companyId]) : Promise.resolve(null),
    ]);

    const effectiveStageTotal = hasFilters
      ? filteredTotal
      : (stage === 'PENDING_APPROVAL' ? pendingApprovalCount : stage === 'APPROVED' ? approvedPendingCount : (pendingApprovalCount + approvedPendingCount));
    const hasMore = hasPagination
      ? (skipCounts ? rawClaims.length > limit : skip + rawClaims.length < effectiveStageTotal)
      : false;
    const claims = skipCounts && rawClaims.length > limit ? rawClaims.slice(0, limit) : rawClaims;

    const [, accReqMap] = await Promise.all([
      hydrateQueueClaims(claims, preloadedCompany),
      preloadedAccReqMap ? Promise.resolve(preloadedAccReqMap) : access.getAccountsApprovalRequiredMap(claims),
    ]);

    const companyAccountsApprovalRequired = hasSingleCompany
      ? (accReqMap.has(String(companyId)) ? accReqMap.get(String(companyId)) : true)
      : undefined;

    if (skipCounts) {
      return res.json({
        success: true,
        data: claims.map((c) => withPermissions(req, c, { accountsApprovalRequired: flagForClaim(accReqMap, c) })),
        page,
        limit,
        hasMore,
        filtered: hasFilters,
        ...(companyAccountsApprovalRequired !== undefined ? { accountsApprovalRequired: companyAccountsApprovalRequired } : {}),
      });
    }

    if (hasFilters) {
      return res.json({
        success: true,
        data: claims.map((c) => withPermissions(req, c, { accountsApprovalRequired: flagForClaim(accReqMap, c) })),
        total: filteredTotal,
        filteredTotal,
        filtered: true,
        page,
        limit: limit || filteredTotal,
        hasMore,
        ...(companyAccountsApprovalRequired !== undefined ? { accountsApprovalRequired: companyAccountsApprovalRequired } : {}),
      });
    }

    const totalCount = pendingApprovalCount + approvedPendingCount;
    const total = stage === 'PENDING_APPROVAL'
      ? pendingApprovalCount
      : stage === 'APPROVED'
        ? approvedPendingCount
        : totalCount;

    res.json({
      success: true,
      data: claims.map((c) => withPermissions(req, c, { accountsApprovalRequired: flagForClaim(accReqMap, c) })),
      total,
      totalCount,
      count: totalCount,
      pendingApprovalCount,
      approvedPendingCount,
      historyCount,
      filtered: false,
      page,
      limit: limit || total,
      hasMore,
      ...(companyAccountsApprovalRequired !== undefined ? { accountsApprovalRequired: companyAccountsApprovalRequired } : {}),
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** Why an action is not allowed, as an HTTP status + message. */
function denyReason(req, perms, action) {
  const bs = perms.businessStatus;
  const isAdm = access.isCompanyAdmin(req.user);
  if (bs === 'PAID') return [409, 'Payment has already been recorded for this claim. Paid claims are locked.'];
  if (action === 'accounts_approve' && bs === 'REJECTED') return [409, 'Rejected claims cannot be approved. Reopen the claim first.'];
  if (action === 'pay' && bs === 'REJECTED') return [409, 'Rejected claims cannot be marked Paid. Reopen the claim first.'];
  if (action === 'reject' && bs === 'REJECTED') return [409, 'This claim has already been rejected.'];
  if (action === 'reopen' && bs !== 'REJECTED') return [409, 'Only rejected claims can be reopened.'];
  if (bs === 'DRAFT') return [409, 'Draft claims must be submitted first.'];
  if ((action === 'accounts_approve' || action === 'pay' || action === 'reject') && perms.awaitingApproval && !isAdm) {
    return [409, 'This claim is still waiting for approval from the selected Management user / Reporting Manager.'];
  }
  if (action === 'accounts_approve' && perms.accountsApprovalRequired === false) {
    return [409, 'Accounts approval step is disabled — mark the claim as Paid directly.'];
  }
  if (action === 'accounts_approve' && perms.isAccountsApproved) {
    return [409, 'This claim has already been approved by Accounts and is awaiting payment.'];
  }
  if (action === 'pay' && !perms.isAccountsApproved && perms.accountsApprovalRequired !== false) {
    return [409, 'Claim must be approved by Accounts Admin first before recording payment.'];
  }
  if (action === 'reject' && perms.isAccountsApproved && !access.isSuperAdmin(req.user)) {
    return [403, 'Only Super Admin can reject a claim after it has been approved by Accounts.'];
  }
  const roleOk = {
    accounts_approve: isAccounts(req.user),
    pay: isAccounts(req.user),
    reject: perms.isAccountsApproved ? access.isSuperAdmin(req.user) : (isAccounts(req.user) || isHR(req.user)),
    reopen: access.isCompanyAdmin(req.user),
  }[action];
  if (!roleOk) {
    return [403, {
      accounts_approve: 'Only Accounts, Company Admin or Super Admin can approve claims.',
      pay: 'Only Accounts, Company Admin or Super Admin can mark claims as Paid.',
      reject: perms.isAccountsApproved
        ? 'Only Super Admin can reject a claim after it has been approved by Accounts.'
        : 'Only Accounts, HR, Company Admin or Super Admin can reject claims.',
      reopen: 'Only Company Admin or Super Admin can reopen rejected claims.',
    }[action]];
  }
  return [403, 'You cannot process a claim you are part of.'];
}

/** Parse a YYYY-MM-DD (or ISO) payment date; null when invalid or in the future. */
function parsePaymentDate(value, now = new Date()) {
  if (!value) return now;
  const d = new Date(value);
  if (isNaN(d.getTime())) return null;
  if (d.getTime() > now.getTime() + 24 * 3600 * 1000) return null;
  return d;
}

/**
 * POST /api/expense/claims/:id/accounts-approve — Step 1 of Accounts Admin workflow:
 * Accounts Admin approves the claim -> status becomes ACCOUNTS_APPROVED (Awaiting Payment).
 * Body: { remarks? }
 */
exports.accountsApproveClaim = async (req, res) => {
  try {
    const claim = await loadClaim(req, res);
    if (!claim) return;
    const accountsApprovalRequired = await access.isAccountsApprovalRequired(claim.companyId);
    const perms = access.claimPermissions(req, claim, { accountsApprovalRequired });
    if (!perms.canAccountsApprove) {
      const [code, msg] = denyReason(req, perms, 'accounts_approve');
      return fail(res, code, msg);
    }

    const body = req.body || {};
    const remarks = str(body.remarks || body.reason || body.adminNote, 500);
    if (!remarks) return fail(res, 422, 'Approval remark is required.');
    const now = new Date();
    const before = access.snapshot(claim);
    const approvedByName = req.user.name || '';
    const isApprovalPending = claim.status === 'APPROVAL_PENDING';

    const payable = roundRupee(
      claim.payableAmount > 0
        ? claim.payableAmount
        : (computePayable(claim) || claim.grandAllowed || claim.grandRequested || 0)
    );

    const updateSet = {
      status: 'ACCOUNTS_APPROVED',
      approvalStatus: 'APPROVED',
      paymentStatus: 'AWAITING_DISBURSEMENT',
      payableAmount: payable,
      accountsRemarks: remarks,
      accountsApproval: {
        status: 'APPROVED',
        approvedBy: req.user._id,
        approvedByName,
        approvedAt: now,
        remarks,
      },
    };

    if (isApprovalPending) {
      updateSet['managerApproval.status'] = 'APPROVED';
      updateSet['managerApproval.decidedAt'] = now;
      updateSet['managerApproval.decidedBy'] = req.user._id;
      updateSet['managerApproval.remarks'] = remarks || 'Approved by Admin';
      if (claim.financeApproval?.status === 'PENDING') {
        updateSet['financeApproval.status'] = 'APPROVED';
        updateSet['financeApproval.decidedAt'] = now;
        updateSet['financeApproval.remarks'] = remarks || 'Approved by Admin';
        delete updateSet['managerApproval.status'];
        delete updateSet['managerApproval.decidedAt'];
        delete updateSet['managerApproval.decidedBy'];
        delete updateSet['managerApproval.remarks'];
      }
      if (claim.fullPayment?.requested) {
        const fullPayable = roundRupee(claim.grandRequested || payable);
        updateSet['fullPayment.status'] = 'APPROVED';
        updateSet['fullPayment.approvedAmount'] = fullPayable;
        updateSet['fullPayment.decidedBy'] = req.user._id;
        updateSet['fullPayment.decidedByName'] = approvedByName;
        updateSet['fullPayment.decidedAt'] = now;
        updateSet['fullPayment.decisionRemarks'] = remarks || 'Approved by Admin';
        updateSet.payableAmount = fullPayable;
      }
    }

    const preApproveStatuses = access.PENDING_STATUSES.filter((s) => s !== 'ACCOUNTS_APPROVED');
    const updated = await ExpenseClaim.findOneAndUpdate(
      {
        _id: claim._id,
        status: { $in: [...preApproveStatuses, 'PENDING', 'APPROVAL_PENDING'] },
        paymentStatus: { $nin: ['PAID', 'DISBURSED', 'AWAITING_DISBURSEMENT'] },
      },
      {
        $set: updateSet,
        $push: {
          approvalHistory: {
            user: req.user._id,
            role: req.user.role,
            action: 'accounts_approved',
            timestamp: now,
            remarks: remarks || `Approved by Accounts (${formatINR(updateSet.payableAmount || payable)}). Awaiting payment.`,
          },
          timeline: {
            action: 'ACCOUNTS_APPROVED',
            description: `Claim approved by ${approvedByName || 'Accounts Admin'}. Awaiting payment disbursement.${remarks ? ` Remarks: ${remarks}` : ''}`,
            user: req.user._id,
            timestamp: now,
          },
        },
      },
      { new: true }
    );
    if (!updated) return fail(res, 409, 'This claim was already processed by someone else.');

    await access.audit({
      req,
      action: 'ACCOUNTS_CLAIM_APPROVED',
      claim: updated,
      description: `Claim ${updated.claimNumber} approved by Accounts (${formatINR(updated.payableAmount || payable)}). Awaiting payment.`,
      before,
      after: access.snapshot(updated),
      metadata: { payableAmount: updated.payableAmount || payable, remarks },
    });

    res.json({ success: true, data: withPermissions(req, updated, { accountsApprovalRequired }) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/**
 * POST /api/expense/claims/:id/accounts-confirm — Accounts Admin confirms a pending claim for payment.
 * Locks the claim from employee edits/deletes and highlights it in yellow until paid or confirmation is reverted.
 */
exports.confirmClaim = async (req, res) => {
  try {
    if (!isAccounts(req.user)) return fail(res, 403, 'Only Accounts Admin, Company Admin or Super Admin can confirm claims for payment.');
    const claim = await loadClaim(req, res);
    if (!claim) return;
    const accountsApprovalRequired = await access.isAccountsApprovalRequired(claim.companyId);
    const perms = access.claimPermissions(req, claim, { accountsApprovalRequired });
    if (access.isAccountsConfirmed(claim)) {
      return fail(res, 409, 'This claim is already confirmed for payment.');
    }
    if (!perms.canAccountsConfirm) {
      return fail(res, perms.businessStatus === 'PENDING' ? 403 : 409, 'Only pending claims at Accounts can be confirmed for payment.');
    }

    const now = new Date();
    const before = access.snapshot(claim);
    const confirmedByName = req.user.name || 'Accounts Admin';
    const updated = await ExpenseClaim.findOneAndUpdate(
      {
        _id: claim._id,
        status: { $in: [...access.PENDING_STATUSES, 'PENDING'] },
        paymentStatus: { $nin: ['PAID', 'DISBURSED'] },
        'accountsConfirmation.confirmed': { $ne: true },
      },
      {
        $set: {
          'accountsConfirmation.confirmed': true,
          'accountsConfirmation.confirmedAt': now,
          'accountsConfirmation.confirmedBy': req.user._id,
          'accountsConfirmation.confirmedByName': confirmedByName,
          'accountsConfirmation.revertedAt': null,
          'accountsConfirmation.revertedBy': null,
          'accountsConfirmation.revertedByName': '',
        },
        $push: {
          timeline: {
            action: 'ACCOUNTS_CONFIRMED',
            description: `Claim confirmed for payment by ${confirmedByName}. Employee editing is locked.`,
            user: req.user._id,
            timestamp: now,
          },
        },
      },
      { new: true }
    );
    if (!updated) return fail(res, 409, 'This claim was already confirmed or processed.');

    await access.audit({
      req,
      action: 'CLAIM_ACCOUNTS_CONFIRMED',
      claim: updated,
      description: `Claim ${updated.claimNumber} confirmed for payment by ${confirmedByName}.`,
      before,
      after: access.snapshot(updated),
    });

    res.json({ success: true, data: withPermissions(req, updated, { accountsApprovalRequired }) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/**
 * POST /api/expense/claims/accounts-confirm-bulk — Accounts Admin confirms multiple selected pending claims for payment.
 * Body: { claimIds: string[] }
 */
exports.bulkConfirmClaims = async (req, res) => {
  try {
    if (!isAccounts(req.user)) return fail(res, 403, 'Only Accounts Admin, Company Admin or Super Admin can confirm claims for payment.');
    const rawIds = Array.isArray(req.body?.claimIds) ? req.body.claimIds : [];
    const uniqueIds = [...new Set(rawIds.map((id) => String(id || '').trim()).filter((id) => mongoose.Types.ObjectId.isValid(id)))];
    if (!uniqueIds.length) return fail(res, 422, 'Please select at least one claim to confirm.');

    const tenantCompanyId = await resolveTenantCompanyId(req);
    const claims = await ExpenseClaim.find({ _id: { $in: uniqueIds } });
    const accReqMap = await access.getAccountsApprovalRequiredMap(claims);
    const now = new Date();
    const confirmedByName = req.user.name || 'Accounts Admin';

    const confirmed = [];
    const skipped = [];

    for (const claim of claims) {
      if (!access.sameCompany(claim, tenantCompanyId)) {
        skipped.push({ id: String(claim._id), reason: 'Claim not in active company' });
        continue;
      }
      const accountsApprovalRequired = flagForClaim(accReqMap, claim);
      const perms = access.claimPermissions(req, claim, { accountsApprovalRequired });
      if (access.isAccountsConfirmed(claim)) {
        skipped.push({ id: String(claim._id), reason: 'Already confirmed' });
        continue;
      }
      if (!perms.canAccountsConfirm) {
        skipped.push({ id: String(claim._id), reason: 'Not eligible for confirmation' });
        continue;
      }
      const before = access.snapshot(claim);
      const updated = await ExpenseClaim.findOneAndUpdate(
        {
          _id: claim._id,
          status: { $in: [...access.PENDING_STATUSES, 'PENDING'] },
          paymentStatus: { $nin: ['PAID', 'DISBURSED'] },
          'accountsConfirmation.confirmed': { $ne: true },
        },
        {
          $set: {
            'accountsConfirmation.confirmed': true,
            'accountsConfirmation.confirmedAt': now,
            'accountsConfirmation.confirmedBy': req.user._id,
            'accountsConfirmation.confirmedByName': confirmedByName,
            'accountsConfirmation.revertedAt': null,
            'accountsConfirmation.revertedBy': null,
            'accountsConfirmation.revertedByName': '',
          },
          $push: {
            timeline: {
              action: 'ACCOUNTS_CONFIRMED',
              description: `Claim confirmed for payment by ${confirmedByName}. Employee editing is locked.`,
              user: req.user._id,
              timestamp: now,
            },
          },
        },
        { new: true }
      );
      if (updated) {
        await access.audit({
          req,
          action: 'CLAIM_ACCOUNTS_CONFIRMED',
          claim: updated,
          description: `Claim ${updated.claimNumber} confirmed for payment by ${confirmedByName}.`,
          before,
          after: access.snapshot(updated),
        });
        confirmed.push(withPermissions(req, updated, { accountsApprovalRequired }));
      } else {
        skipped.push({ id: String(claim._id), reason: 'Already processed' });
      }
    }

    if (!confirmed.length) {
      return fail(res, 409, skipped[0]?.reason || 'No selected claims were eligible to confirm.');
    }

    res.json({
      success: true,
      confirmedCount: confirmed.length,
      confirmedIds: confirmed.map((c) => String(c._id)),
      skipped,
      data: confirmed,
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/**
 * POST /api/expense/claims/:id/accounts-unconfirm — Accounts Admin removes/reverts payment confirmation
 * from a particular confirmed pending claim so the employee can edit that claim again.
 * Strictly works ONLY on confirmed pending claims (not unconfirmed, paid, or rejected claims).
 */
exports.unconfirmClaim = async (req, res) => {
  try {
    if (!isAccounts(req.user)) return fail(res, 403, 'Only Accounts Admin, Company Admin or Super Admin can remove payment confirmation.');
    const claim = await loadClaim(req, res);
    if (!claim) return;
    const accountsApprovalRequired = await access.isAccountsApprovalRequired(claim.companyId);
    const perms = access.claimPermissions(req, claim, { accountsApprovalRequired });
    if (!access.isAccountsConfirmed(claim)) {
      return fail(res, 409, 'Only confirmed pending claims can have their confirmation removed.');
    }
    if (!perms.canAccountsUnconfirm) {
      return fail(res, 403, 'Not authorized to remove payment confirmation for this claim.');
    }

    const now = new Date();
    const before = access.snapshot(claim);
    const revertedByName = req.user.name || 'Accounts Admin';
    const updated = await ExpenseClaim.findOneAndUpdate(
      {
        _id: claim._id,
        status: { $in: [...access.PENDING_STATUSES, 'PENDING'] },
        paymentStatus: { $nin: ['PAID', 'DISBURSED'] },
        'accountsConfirmation.confirmed': true,
      },
      {
        $set: {
          'accountsConfirmation.confirmed': false,
          'accountsConfirmation.revertedAt': now,
          'accountsConfirmation.revertedBy': req.user._id,
          'accountsConfirmation.revertedByName': revertedByName,
        },
        $push: {
          timeline: {
            action: 'ACCOUNTS_CONFIRMATION_REVERTED',
            description: `Payment confirmation removed by ${revertedByName}. Employee can edit this claim again.`,
            user: req.user._id,
            timestamp: now,
          },
        },
      },
      { new: true }
    );
    if (!updated) return fail(res, 409, 'Only confirmed pending claims can have their confirmation removed.');

    await access.audit({
      req,
      action: 'CLAIM_ACCOUNTS_UNCONFIRMED',
      claim: updated,
      description: `Payment confirmation removed on claim ${updated.claimNumber} by ${revertedByName}.`,
      before,
      after: access.snapshot(updated),
    });

    res.json({ success: true, data: withPermissions(req, updated, { accountsApprovalRequired }) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/**
 * POST /api/expense/claims/:id/payment — Step 2 of Accounts Admin workflow: Mark as Paid (requires ACCOUNTS_APPROVED).
 * Body: { paymentDate?, paidAmount?, paymentMethod?, paymentReference?, remarks? }
 */
exports.markPaid = async (req, res) => {
  try {
    const claim = await loadClaim(req, res);
    if (!claim) return;
    const accountsApprovalRequired = await access.isAccountsApprovalRequired(claim.companyId);
    const perms = access.claimPermissions(req, claim, { accountsApprovalRequired });
    if (!perms.canMarkPaid) { const [code, msg] = denyReason(req, perms, 'pay'); return fail(res, code, msg); }

    const body = req.body || {};
    if (!body.paymentDate) return fail(res, 422, 'Please select the payment date.');
    const paymentDate = parsePaymentDate(body.paymentDate);
    if (!paymentDate) return fail(res, 422, 'Please select a valid payment date (cannot be in the future).');

    const payable = roundRupee(claim.payableAmount > 0 ? claim.payableAmount : (computePayable(claim) || claim.grandAllowed || claim.grandRequested || 0));
    let paidAmount = payable > 0 ? payable : roundRupee(claim.grandRequested || claim.grandAllowed || 0);
    if (body.paidAmount !== undefined && body.paidAmount !== null && body.paidAmount !== '') {
      const parsed = roundRupee(Number(body.paidAmount));
      if (Number.isFinite(parsed) && parsed > 0) {
        paidAmount = parsed;
      }
    }
    if (!Number.isFinite(paidAmount) || paidAmount <= 0) {
      paidAmount = roundRupee(claim.grandRequested || claim.payableAmount || claim.grandAllowed || 0);
    }
    if (paidAmount <= 0) return fail(res, 422, 'Paid amount must be greater than zero.');
    if (claim.grandRequested > 0 && paidAmount > roundRupee(claim.grandRequested) && paidAmount > payable) {
      return fail(res, 422, `Paid amount cannot exceed the claimed amount (${formatINR(roundRupee(claim.grandRequested))}).`);
    }
    const paymentMethod = str(body.paymentMethod || 'Bank Transfer', 60);
    const reference = str(body.paymentReference || body.utr, 100);
    const remarks = str(body.remarks || body.paymentRemarks || body.reason || body.adminNote, 500);
    if (!remarks) return fail(res, 422, 'Payment remark is required.');

    const rawProofs = Array.isArray(body.paymentProofs)
      ? body.paymentProofs
      : (body.paymentProof
        ? [body.paymentProof]
        : (body.paymentProofUrl
          ? [{ url: body.paymentProofUrl, name: body.paymentProofName || 'Payment Confirmation Proof', type: body.paymentProofType || '' }]
          : []));
    const paymentProofs = rawProofs
      .filter((p) => p && (typeof p === 'string' ? p.trim() : (p.url || p.uri)))
      .map((p) => {
        if (typeof p === 'string') {
          return { name: 'Payment Confirmation Proof', url: p.trim(), type: '', size: 0 };
        }
        return {
          name: str(p.name || 'Payment Confirmation Proof', 200),
          url: str(p.url || p.uri, 1000),
          publicId: str(p.publicId, 200),
          type: str(p.type, 100),
          size: Number(p.size) || 0,
        };
      });
    if (paymentProofs.length === 0) return fail(res, 422, 'Payment confirmation proof is required.');

    const now = new Date();
    const before = access.snapshot(claim);
    const recordedByName = req.user.name || '';
    const isApprovalPending = claim.status === 'APPROVAL_PENDING';

    const updateSet = {
      status: 'PAID',
      paymentStatus: 'PAID',
      paidAmount,
      disbursedAt: paymentDate,
      disbursedBy: req.user._id,
      paymentMethod,
      utr: reference,
      accountsRemarks: remarks,
      paymentProofs,
      lockedAt: now,
      disbursement: {
        amount: paidAmount,
        paymentDate,
        paymentMethod,
        paymentReference: reference,
        recordedBy: req.user._id,
        recordedByName,
        remarks,
        paymentProof: paymentProofs[0] || null,
        paymentProofs,
      },
    };
    if (isApprovalPending) {
      updateSet['managerApproval.status'] = 'APPROVED';
      updateSet['managerApproval.decidedAt'] = now;
      updateSet['managerApproval.decidedBy'] = req.user._id;
      updateSet['managerApproval.remarks'] = remarks || 'Approved & paid by Admin';
      if (claim.financeApproval?.status === 'PENDING') {
        // Admin override also closes a pending 2nd approval (CFO / Finance Head)
        updateSet['financeApproval.status'] = 'APPROVED';
        updateSet['financeApproval.decidedAt'] = now;
        updateSet['financeApproval.remarks'] = remarks || 'Approved & paid by Admin';
        // keep the Reporting Manager's own decision
        delete updateSet['managerApproval.status'];
        delete updateSet['managerApproval.decidedAt'];
        delete updateSet['managerApproval.decidedBy'];
        delete updateSet['managerApproval.remarks'];
      }
      if (claim.fullPayment?.requested) {
        updateSet['fullPayment.status'] = 'APPROVED';
        updateSet['fullPayment.approvedAmount'] = paidAmount;
        updateSet['fullPayment.decidedBy'] = req.user._id;
        updateSet['fullPayment.decidedByName'] = recordedByName;
        updateSet['fullPayment.decidedAt'] = now;
        updateSet['fullPayment.decisionRemarks'] = remarks || 'Approved & paid by Admin';
      }
    }

    if (!perms.isAccountsApproved && !accountsApprovalRequired) {
      updateSet.approvalStatus = 'APPROVED';
      updateSet['accountsApproval.status'] = 'NOT_REQUIRED';
    }

    // Atomic: only an Accounts-Approved (or pending Accounts claim when Accounts Approval is OFF) and not-yet-paid claim can be updated.
    const payMatchOr = !accountsApprovalRequired
      ? [
          { status: { $in: isApprovalPending ? [...access.PENDING_STATUSES, 'APPROVAL_PENDING'] : access.PENDING_STATUSES } },
          { paymentStatus: 'AWAITING_DISBURSEMENT' },
        ]
      : [
          { status: 'ACCOUNTS_APPROVED' },
          { paymentStatus: 'AWAITING_DISBURSEMENT' },
        ];
    const updated = await updateWithWallet(
      {
        _id: claim._id,
        $or: payMatchOr,
        paymentStatus: { $nin: ['PAID', 'DISBURSED'] },
      },
      {
        $set: updateSet,
        $push: {
          approvalHistory: { user: req.user._id, role: req.user.role, action: 'paid', timestamp: now, remarks: remarks || `Paid ${formatINR(paidAmount)}` },
          timeline: {
            action: 'PAID',
            description: `Payment of ${formatINR(paidAmount)} recorded by ${recordedByName || 'Accounts'} (paid on ${paymentDate.toLocaleDateString('en-GB')})${reference ? `, ref ${reference}` : ''}.`,
            user: req.user._id,
            timestamp: now,
          },
        },
      },
      pettyCash.creditClaimPayment,
      req
    );
    if (!updated) return fail(res, 409, 'This claim was already processed by someone else.');

    // If this paid claim is a Lodging Claim with a linked Enhanced Petty Cash Return decision, start the 2-day countdown
    if (String(updated.claimMode || '').toUpperCase() === 'LODGING') {
      await enhancedPettyCash.onLodgingClaimPaid(updated, { paidAt: now, req, io: req.app?.get?.('io') || null }).catch((err) => {
        console.error('[EnhancedPettyCash] onLodgingClaimPaid failed:', err.message);
      });
    }

    await access.audit({
      req,
      action: 'PAYMENT_COMPLETED',
      claim: updated,
      description: `Claim ${updated.claimNumber} marked PAID: ${formatINR(paidAmount)}.`,
      before,
      after: access.snapshot(updated),
      metadata: { paidAmount, payableAmount: payable, paymentDate, paymentMethod, paymentReference: reference, remarks },
    });
    if (paidAmount !== payable) {
      await access.audit({
        req,
        action: 'PAID_AMOUNT_ADJUSTED',
        claim: updated,
        description: `Paid amount ${formatINR(paidAmount)} differs from payable ${formatINR(payable)} on ${updated.claimNumber}.`,
        metadata: { paidAmount, payableAmount: payable, claimedAmount: updated.grandRequested },
      });
    }
    res.json({ success: true, data: withPermissions(req, updated, { accountsApprovalRequired }) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/expense/claims/:id/reject — Reject Claim. Body: { reason } */
exports.rejectClaim = async (req, res) => {
  try {
    const claim = await loadClaim(req, res);
    if (!claim) return;
    const accountsApprovalRequired = await access.isAccountsApprovalRequired(claim.companyId);
    const perms = access.claimPermissions(req, claim, { accountsApprovalRequired });
    if (!perms.canReject) { const [code, msg] = denyReason(req, perms, 'reject'); return fail(res, code, msg); }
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
      : (rawReason ? `${rawReason} - Rejected by Admin` : 'Rejected by Admin / Accounts');

    const now = new Date();
    const before = access.snapshot(claim);
    const rejectedByName = req.user.name || '';
    const isApprovalPending = claim.status === 'APPROVAL_PENDING';

    const updateSet = {
      status: 'REJECTED',
      approvalStatus: 'REJECTED',
      paymentStatus: 'REJECTED',
      accountsRemarks: reason,
      rejection: { reason, rejectedAt: now, rejectedBy: req.user._id, rejectedByName },
      accountsApproval: {
        status: 'REJECTED',
        approvedBy: req.user._id,
        approvedByName: rejectedByName,
        approvedAt: now,
        remarks: reason,
      },
      'accountsConfirmation.confirmed': false,
    };
    if (isApprovalPending) {
      if (claim.financeApproval?.status === 'PENDING') {
        // Rejected while waiting for the 2nd approval (CFO / Finance Head)
        updateSet['financeApproval.status'] = 'REJECTED';
        updateSet['financeApproval.decidedAt'] = now;
        updateSet['financeApproval.remarks'] = reason;
      } else {
        updateSet['managerApproval.status'] = 'REJECTED';
        updateSet['managerApproval.decidedAt'] = now;
        updateSet['managerApproval.remarks'] = reason;
      }
      if (claim.fullPayment?.requested) {
        updateSet['fullPayment.status'] = 'REJECTED';
        updateSet['fullPayment.decidedBy'] = req.user._id;
        updateSet['fullPayment.decidedByName'] = rejectedByName;
        updateSet['fullPayment.decidedAt'] = now;
        updateSet['fullPayment.decisionRemarks'] = reason;
      }
    }

    const updated = await updateWithWallet(
      { _id: claim._id, status: { $in: [...access.PENDING_STATUSES, 'PENDING', 'APPROVAL_PENDING'] }, paymentStatus: { $nin: ['PAID', 'DISBURSED'] } },
      {
        $set: updateSet,
        $push: {
          approvalHistory: { user: req.user._id, role: req.user.role, action: 'rejected', timestamp: now, remarks: reason },
          timeline: { action: 'REJECTED', description: `Rejected by ${rejectedByName || 'admin'}: ${reason}`, user: req.user._id, timestamp: now },
        },
      },
      pettyCash.syncClaimDebit,
      req
    );
    if (!updated) return fail(res, 409, 'This claim was already processed by someone else.');

    if (String(updated.claimMode || '').toUpperCase() === 'LODGING') {
      await enhancedPettyCash.onLodgingClaimRejectedOrDeleted(updated, { now, actorId: req.user?._id, actorName: rejectedByName }).catch(() => {});
    }

    await access.audit({
      req,
      action: 'CLAIM_REJECTED',
      claim: updated,
      description: `Claim ${updated.claimNumber} rejected: ${reason}`,
      before,
      after: access.snapshot(updated),
      metadata: { reason },
    });
    res.json({ success: true, data: withPermissions(req, updated, { accountsApprovalRequired }) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/expense/claims/:id/reopen — audited correction: Rejected -> Pending. Body: { reason } */
exports.reopenClaim = async (req, res) => {
  try {
    const claim = await loadClaim(req, res);
    if (!claim) return;
    const accountsApprovalRequired = await access.isAccountsApprovalRequired(claim.companyId);
    const perms = access.claimPermissions(req, claim, { accountsApprovalRequired });
    if (!perms.canReopen) { const [code, msg] = denyReason(req, perms, 'reopen'); return fail(res, code, msg); }
    const rawReason = str(req.body?.reason || req.body?.rejectionReason || req.body?.remarks || req.body?.adminNote || '', 500);
    const reason = rawReason.length >= 3 ? rawReason : (rawReason ? `${rawReason} - Reopened by Admin` : 'Reopened by Admin');

    const now = new Date();
    const before = access.snapshot(claim);
    const previousRejection = claim.rejection?.reason ? claim.rejection.toObject?.() || claim.rejection : { reason: claim.accountsRemarks || claim.hrRemarks || '' };
    // Full Payment / OTHER expense claims go back to their selected approver.
    const kind = approvalKindFor(claim);
    const needsApproval = kind !== 'NONE' && !!claim.managerApproval?.approver;
    const set = {
      status: needsApproval ? 'APPROVAL_PENDING' : 'SUBMITTED',
      approvalStatus: 'PENDING',
      paymentStatus: 'PENDING',
      rejection: { reason: '', rejectedAt: null, rejectedBy: null, rejectedByName: '' },
      accountsApproval: { status: 'PENDING', approvedBy: null, approvedByName: '', approvedAt: null, remarks: '' },
      deletedByUser: false,
      deletedByUserAt: null,
    };
    if (needsApproval) {
      Object.assign(set, {
        'managerApproval.kind': kind,
        'managerApproval.status': 'PENDING',
        'managerApproval.requestedAt': now,
        'managerApproval.decidedAt': null,
        'managerApproval.remarks': '',
        // 2nd approval (CFO / Finance Head) is requested again after the Reporting Manager approves
        financeApproval: { approver: null, approverName: '', status: 'NOT_REQUIRED', requestedAt: null, decidedAt: null, remarks: '' },
      });
      if (claim.fullPayment?.requested) {
        Object.assign(set, { 'fullPayment.status': 'PENDING', 'fullPayment.approvedAmount': 0, payableAmount: round2(claim.grandAllowed || 0) });
      }
    }
    const updated = await updateWithWallet(
      { _id: claim._id, status: { $in: access.REJECTED_STATUSES } },
      {
        $set: set,
        $push: {
          approvalHistory: { user: req.user._id, role: req.user.role, action: 'reopened', timestamp: now, remarks: reason },
          timeline: {
            action: 'REOPENED',
            description: `Rejection reversed by ${req.user.name || 'admin'}: ${reason}. ${needsApproval ? `Awaiting approval from ${claim.managerApproval.approverName || 'approver'} again.` : 'Claim is Pending again.'}`,
            user: req.user._id,
            timestamp: now,
            metadata: { previousRejection, previousStatus: claim.status },
          },
        },
      },
      pettyCash.syncClaimDebit,
      req
    );
    if (!updated) return fail(res, 409, 'This claim was already processed by someone else.');

    await access.audit({
      req,
      action: 'CLAIM_REOPENED',
      claim: updated,
      description: `Claim ${updated.claimNumber} reopened (Rejected -> Pending): ${reason}`,
      before,
      after: access.snapshot(updated),
      metadata: { reason, previousRejection, previousStatus: claim.status },
    });
    res.json({ success: true, data: withPermissions(req, updated, { accountsApprovalRequired }) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/**
 * GET /api/expense/audit?claimId=&action=&limit=
 * With claimId: anyone who can view the claim. Without: HR / Accounts / Admin only.
 */
exports.auditLogs = async (req, res) => {
  try {
    const filter = {};
    if (req.query.claimId) {
      if (!mongoose.Types.ObjectId.isValid(req.query.claimId)) return fail(res, 404, 'Claim not found');
      const claim = await ExpenseClaim.findById(req.query.claimId).select('companyId submittedBy status employeeClaims.employee.employeeId').lean();
      if (!claim || !access.canViewClaim(req, claim)) return fail(res, 404, 'Claim not found');
      filter.entityId = String(req.query.claimId);
    } else {
      if (!access.isStaff(req.user)) return fail(res, 403, 'HR, Accounts or Admin role required.');
      const companyId = await resolveTenantCompanyId(req);
      if (companyId && companyId !== 'ALL') filter.companyId = companyId;
    }
    if (req.query.action) filter.action = String(req.query.action).toUpperCase();
    const logs = await ExpenseAuditLog.find(filter)
      .sort({ createdAt: -1 })
      .limit(Math.min(1000, parseInt(req.query.limit, 10) || 200))
      .lean();
    res.json({ success: true, data: logs });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

// ─── Date helpers (IST calendar days) ───────────────────────────────────────

const IST_OFFSET_MIN = 330;
function istDayStart(ymd) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - IST_OFFSET_MIN * 60000);
}
function istDayEnd(ymd) {
  const s = istDayStart(ymd);
  return s ? new Date(s.getTime() + 86400000 - 1) : null;
}
function timeRange(from, to) {
  const r = {};
  const s = istDayStart(from);
  const e = istDayEnd(to);
  if (s) r.$gte = s;
  if (e) r.$lte = e;
  return Object.keys(r).length ? r : null;
}
/** Date-only fields are stored as UTC midnight (claimDate / fromDate / toDate). */
function dateOnly(ymd) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
}

/**
 * GET /api/expense/dashboard-analytics?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
 * Summary KPIs (Total / Pending / Paid / Rejected), employee-wise and project-wise breakdown.
 */
exports.getExpenseDashboardAnalytics = async (req, res) => {
  try {
    const scope = access.reportScope(req);
    if (scope.blocked) return fail(res, 403, 'Access denied: Expense Dashboard is blocked for Store Admin.');
    if (!access.isStaff(req.user)) {
      return fail(res, 403, 'Access denied: Only Company Admin, HR Admin, and Accounts Admin can access Expense Dashboard.');
    }

    const { startDate, endDate } = req.query;
    const andConditions = [...scope.conditions, { status: { $nin: [...access.DRAFT_STATUSES, ...access.APPROVAL_PENDING_STATUSES] } }];
    const range = timeRange(startDate, endDate);
    if (range) {
      andConditions.push({
        $or: [
          { claimDate: range },
          { fromDate: range },
          { toDate: range },
          { $and: [{ claimDate: null }, { fromDate: null }, { createdAt: range }] },
        ],
      });
    }

    const claims = await ExpenseClaim.find({ $and: andConditions })
      .populate('submittedBy', 'name employeeIdCode department designation')
      .sort({ createdAt: -1 })
      .lean();

    const totals = { submitted: { amount: 0, count: 0 }, pending: { amount: 0, count: 0 }, paid: { amount: 0, count: 0 }, rejected: { amount: 0, count: 0 }, excess: 0 };
    const employeeMap = {};
    const projectMap = {};
    const emptyRow = () => ({ expensesSubmitted: 0, totalSubmitted: 0, advanceAmount: 0, pending: 0, paid: 0, rejected: 0, excessAmount: 0 });
    const addTo = (row, bs, { req: r, pendingAmt, paidAmt, excess }) => {
      row.expensesSubmitted += 1;
      row.totalSubmitted += r;
      row.excessAmount += excess;
      if (bs === 'PENDING') row.pending += pendingAmt;
      else if (bs === 'PAID') row.paid += paidAmt;
      else if (bs === 'REJECTED') row.rejected += r;
    };

    claims.forEach((claim) => {
      const bs = access.businessStatus(claim);
      const reqAmt = claim.grandRequested || 0;
      const allowedAmt = claim.grandAllowed || 0;
      const payable = roundRupee(claim.payableAmount || allowedAmt);
      const paidAmt = bs === 'PAID' ? roundRupee(claim.paidAmount || claim.disbursement?.amount || payable) : 0;
      const excessAmt = bs === 'PAID' ? Math.max(0, reqAmt - paidAmt) : (claim.grandExcess || Math.max(0, reqAmt - allowedAmt));

      totals.submitted.amount += reqAmt; totals.submitted.count += 1;
      totals.excess += excessAmt;
      if (bs === 'PENDING') { totals.pending.amount += payable; totals.pending.count += 1; }
      if (bs === 'PAID') { totals.paid.amount += paidAmt; totals.paid.count += 1; }
      if (bs === 'REJECTED') { totals.rejected.amount += reqAmt; totals.rejected.count += 1; }

      // Employee-wise: attribute the full claim (including accommodations / shared claims) to the submitter.
      const submitter = claim.submittedBy && typeof claim.submittedBy === 'object' ? claim.submittedBy : null;
      const submitterId = String(submitter?._id || claim.submittedBy || 'unknown');
      if (!employeeMap[submitterId]) {
        const subEc = (claim.employeeClaims || []).find((ec) => {
          const eid = ec?.employee?.employeeId?._id || ec?.employee?.employeeId;
          return eid && String(eid) === submitterId;
        })?.employee || {};
        employeeMap[submitterId] = {
          id: submitterId,
          employeeName: submitter?.name || subEc.name || claim.submittedByName || 'Unknown Employee',
          employeeCode: submitter?.employeeIdCode || subEc.employeeIdCode || '',
          department: submitter?.department || subEc.department || '',
          designation: submitter?.designation || subEc.designation || '',
          ...emptyRow(),
        };
      }
      addTo(employeeMap[submitterId], bs, { req: reqAmt, pendingAmt: payable, paidAmt, excess: excessAmt });

      const projectName = claim.trip?.purpose || claim.trip?.customerName || claim.claimType || 'General Expenses';
      if (!projectMap[projectName]) projectMap[projectName] = { projectName, destination: claim.trip?.destination || '', ...emptyRow() };
      addTo(projectMap[projectName], bs, { req: reqAmt, pendingAmt: payable, paidAmt, excess: excessAmt });
    });

    const roundRow = (r) => ({
      ...r,
      totalSubmitted: round2(r.totalSubmitted),
      advanceAmount: round2(r.advanceAmount),
      pending: roundRupee(r.pending),
      paid: roundRupee(r.paid),
      rejected: round2(r.rejected),
      excessAmount: round2(r.excessAmount),
    });
    const money = (o) => ({ amount: round2(o.amount), count: o.count });
    const moneyRupee = (o) => ({ amount: roundRupee(o.amount), count: o.count });

    res.json({
      success: true,
      data: {
        summary: {
          totalSubmitted: money(totals.submitted),
          pending: moneyRupee(totals.pending),
          paid: moneyRupee(totals.paid),
          rejected: money(totals.rejected),
          excess: { amount: round2(totals.excess) },
        },
        employeeWise: Object.values(employeeMap).map(roundRow).sort((a, b) => b.totalSubmitted - a.totalSubmitted),
        projectWise: Object.values(projectMap).map(roundRow).sort((a, b) => b.totalSubmitted - a.totalSubmitted),
        generatedOn: new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour12: true }),
        dateRange: { startDate: startDate || '', endDate: endDate || '' },
      },
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

// ─── Expense Report ─────────────────────────────────────────────────────────

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isSet = (v) => v !== undefined && v !== null && String(v).trim() !== '' && String(v).toUpperCase() !== 'ALL';
const toOid = (v) => (mongoose.Types.ObjectId.isValid(v) ? new mongoose.Types.ObjectId(String(v)) : null);
const anyEmployeeIn = (ids) => ({ $or: [{ submittedBy: { $in: ids } }] });

/**
 * Pure filter builder: every selected condition is ANDed.
 * `userIds` holds pre-resolved employee ids for manager / work-location / department filters.
 */
function buildReportFilter(q = {}, { scopeConditions = [], userIds = {} } = {}) {
  // Awaiting approval claims (APPROVAL_PENDING) do not show in expense report table until approved.
  const and = [...scopeConditions, { status: { $nin: [...access.DRAFT_STATUSES, ...access.APPROVAL_PENDING_STATUSES] } }];

  const status = String(q.status || '').toUpperCase();
  if (status === 'PENDING') {
    and.push({ status: { $in: access.PENDING_STATUSES } });
  } else if (status === 'PENDING_APPROVAL' || status === 'SUBMITTED') {
    and.push({ status: { $in: access.ACCOUNTS_APPROVAL_PENDING_STATUSES } });
  } else if (status === 'APPROVED' || status === 'ACCOUNTS_APPROVED') {
    and.push({ status: { $in: access.ACCOUNTS_APPROVED_STATUSES } });
  } else if (['PAID', 'REJECTED'].includes(status)) {
    and.push({ status: { $in: access.STATUS_LISTS[status] } });
  } else if (status === 'FULL_PAYMENT') {
    and.push({
      $or: [{ 'fullPayment.requested': true }, { fullPaymentRequested: true }],
    });
  }

  if (isSet(q.visitType)) {
    const vt = String(q.visitType).trim().toUpperCase();
    if (vt === 'VISIT') {
      and.push({
        claimMode: { $ne: 'LODGING' },
        claimType: { $nin: ['LODGING', 'LODGING_EXPENSE'] },
        $or: [
          { isVisit: true },
          { visitType: 'VISIT' },
          { 'entries.isVisit': true },
          { 'entries.visitType': 'VISIT' },
          { 'employeeClaims.items.isVisit': true },
          { 'employeeClaims.items.visitType': 'VISIT' },
          { 'serviceReports.0': { $exists: true } },
        ],
      });
    } else if (vt === 'NO_VISIT') {
      and.push({
        claimMode: { $ne: 'LODGING' },
        claimType: { $nin: ['LODGING', 'LODGING_EXPENSE'] },
        isVisit: { $ne: true },
        visitType: { $ne: 'VISIT' },
        'entries.isVisit': { $ne: true },
        'entries.visitType': { $ne: 'VISIT' },
        'employeeClaims.items.isVisit': { $ne: true },
        'employeeClaims.items.visitType': { $ne: 'VISIT' },
        'serviceReports.0': { $exists: false },
      });
    }
  }

  // Reports do not show tagged claims for tagged employees: filter strictly by submitter
  if (isSet(q.employeeId)) {
    const oid = toOid(q.employeeId);
    and.push(oid ? { submittedBy: oid } : { _id: null });
  }
  if (isSet(q.employeeCode)) {
    if (userIds.employeeCode) {
      and.push({ submittedBy: { $in: userIds.employeeCode } });
    } else {
      and.push({
        $or: [
          { submittedByName: { $regex: escapeRegex(String(q.employeeCode).trim()), $options: 'i' } },
        ],
      });
    }
  }
  if (isSet(q.city)) {
    const cityRx = { $regex: escapeRegex(String(q.city).trim()), $options: 'i' };
    and.push({
      $or: [
        { 'trip.destination': cityRx },
        { destinationCity: cityRx },
        { city: cityRx },
      ],
    });
  }
  if (isSet(q.department)) {
    const dept = { $regex: `^${escapeRegex(String(q.department).trim())}$`, $options: 'i' };
    and.push({ $or: [{ 'employeeClaims.employee.department': dept }, { submittedBy: { $in: userIds.department || [] } }] });
  }
  if (isSet(q.managerId)) and.push(anyEmployeeIn(userIds.manager || []));
  if (isSet(q.workLocation)) and.push(anyEmployeeIn(userIds.workLocation || []));
  if (isSet(q.expenseType)) {
    const t = String(q.expenseType).trim().toUpperCase();
    if (t === 'COMBINE' || t === 'COMBINED') {
      and.push({
        $or: [
          { claimType: { $in: ['COMBINE', 'COMBINED'] } },
          { 'entries.1': { $exists: true } },
          { 'employeeClaims.0.items.1': { $exists: true } },
          { claimMode: 'LODGING', includeFood: true },
          { claimMode: 'LODGING', 'foodEntries.0': { $exists: true } },
        ],
      });
    } else if (t === 'LODGING') {
      and.push({
        'entries.1': { $exists: false },
        'employeeClaims.0.items.1': { $exists: false },
        includeFood: { $ne: true },
        $or: [
          { claimMode: 'LODGING' },
          { claimType: 'LODGING' },
          { claimType: 'LODGING_EXPENSE' },
          { 'entries.expenseType': { $in: ['LODGING', 'LODGING_EXPENSE'] } },
          { 'employeeClaims.items.expenseType': { $in: ['LODGING', 'LODGING_EXPENSE'] } },
        ],
      });
    } else if (t === 'FOOD') {
      and.push({
        'entries.1': { $exists: false },
        'employeeClaims.0.items.1': { $exists: false },
        includeFood: { $ne: true },
        $or: [
          { claimType: 'FOOD' },
          { claimType: 'FOOD_DA' },
          { 'entries.expenseType': { $in: ['FOOD', 'FOOD_DA'] } },
          { 'employeeClaims.items.expenseType': { $in: ['FOOD', 'FOOD_DA'] } },
        ],
      });
    } else if (t === 'CONVEYANCE' || t === 'LOCAL_CONVEYANCE' || t === 'LOCAL') {
      and.push({
        'entries.1': { $exists: false },
        'employeeClaims.0.items.1': { $exists: false },
        includeFood: { $ne: true },
        $or: [
          { claimType: t },
          { claimType: { $in: ['CONVEYANCE', 'LOCAL_CONVEYANCE', 'LOCAL_TRAVEL'] } },
          { 'entries.expenseType': { $in: ['CONVEYANCE', 'LOCAL_CONVEYANCE', 'LOCAL_TRAVEL'] } },
          { 'employeeClaims.items.expenseType': { $in: ['CONVEYANCE', 'LOCAL_CONVEYANCE', 'LOCAL_TRAVEL'] } },
        ],
      });
    } else if (t === 'STOCK_PURCHASE') {
      and.push({
        'entries.1': { $exists: false },
        'employeeClaims.0.items.1': { $exists: false },
        includeFood: { $ne: true },
        $or: [
          { claimType: 'STOCK_PURCHASE' },
          { 'entries.expenseType': 'STOCK_PURCHASE' },
          { 'employeeClaims.items.expenseType': 'STOCK_PURCHASE' },
          { otherSubType: { $in: ['PURCHASE', 'STOCK_PURCHASE'] } },
          { 'entries.otherSubType': { $in: ['PURCHASE', 'STOCK_PURCHASE'] } },
          { 'employeeClaims.items.otherSubType': { $in: ['PURCHASE', 'STOCK_PURCHASE'] } },
        ],
      });
    } else if (t === 'OTHER') {
      and.push({
        'entries.1': { $exists: false },
        'employeeClaims.0.items.1': { $exists: false },
        includeFood: { $ne: true },
        claimType: { $ne: 'STOCK_PURCHASE' },
        otherSubType: { $nin: ['PURCHASE', 'STOCK_PURCHASE'] },
        'entries.otherSubType': { $nin: ['PURCHASE', 'STOCK_PURCHASE'] },
        'employeeClaims.items.otherSubType': { $nin: ['PURCHASE', 'STOCK_PURCHASE'] },
        $or: [
          { claimType: 'OTHER' },
          { claimType: 'OTHER_EXPENSE' },
          { 'entries.expenseType': { $in: ['OTHER', 'OTHER_EXPENSE'] } },
          { 'employeeClaims.items.expenseType': { $in: ['OTHER', 'OTHER_EXPENSE'] } },
        ],
      });
    } else {
      and.push({
        'entries.1': { $exists: false },
        'employeeClaims.0.items.1': { $exists: false },
        includeFood: { $ne: true },
        $or: [{ claimType: t }, { 'employeeClaims.items.expenseType': t }, { 'entries.expenseType': t }],
      });
    }
  }

  const submitted = timeRange(q.submittedFrom, q.submittedTo);
  if (submitted) and.push({ submittedAt: submitted });

  const paid = timeRange(q.paidFrom, q.paidTo);
  if (paid) and.push({ $or: [{ disbursedAt: paid }, { 'disbursement.paymentDate': paid }] });

  const ef = dateOnly(q.expenseFrom);
  const et = dateOnly(q.expenseTo);
  if (ef || et) {
    const etEnd = et ? new Date(et.getTime() + 86400000 - 1) : null;
    const claimDate = {};
    if (ef) claimDate.$gte = ef;
    if (etEnd) claimDate.$lte = etEnd;

    const fromDate = {};
    if (ef) fromDate.$gte = ef;
    if (etEnd) fromDate.$lte = etEnd;

    const lodging = {
      $or: [
        { fromDate },
        {
          ...(etEnd ? { fromDate: { $lte: etEnd } } : {}),
          ...(ef ? { toDate: { $gte: ef } } : {}),
        },
      ],
    };

    and.push({ $or: [{ claimDate }, lodging] });
  }

  const min = Number(q.minAmount);
  const max = Number(q.maxAmount);
  if (isSet(q.minAmount) && Number.isFinite(min)) and.push({ grandRequested: { $gte: min } });
  if (isSet(q.maxAmount) && Number.isFinite(max)) and.push({ grandRequested: { $lte: max } });

  if (isSet(q.search)) {
    const rx = { $regex: escapeRegex(String(q.search).trim()), $options: 'i' };
    and.push({
      $or: [
        { claimNumber: rx },
        { submittedByName: rx },
        { 'employeeClaims.employee.name': rx },
        { 'employeeClaims.employee.employeeIdCode': rx },
        { 'trip.customerName': rx },
        { 'trip.purpose': rx },
        { 'trip.destination': rx },
        { 'employeeClaims.items.description': rx },
        { 'employeeClaims.items.barcodeNumber': rx },
        { 'entries.barcodeNumber': rx },
        { 'entries.remark': rx },
        { 'receipts.name': rx },
      ],
    });
  }
  return { $and: and };
}

/** Resolves manager / work-location / department filters to employee ids (within the tenant). */
async function resolveReportFilter(req) {
  const scope = access.reportScope(req);
  if (scope.blocked) return { blocked: true };
  const q = req.query || {};
  const companyId = access.resolveCompanyId(req, { allowAll: true });
  const userBase = companyId && companyId !== 'ALL' ? { companyId } : {};
  const idsWhere = async (cond) => (await User.find({ ...userBase, ...cond }).select('_id').lean()).map((u) => u._id);
  const userIds = {};
  if (isSet(q.employeeCode)) userIds.employeeCode = await idsWhere({ employeeIdCode: { $regex: escapeRegex(String(q.employeeCode).trim()), $options: 'i' } });
  if (isSet(q.managerId)) userIds.manager = toOid(q.managerId) ? await idsWhere({ reportsTo: toOid(q.managerId) }) : [];
  if (isSet(q.workLocation)) userIds.workLocation = toOid(q.workLocation) ? await idsWhere({ workingPlace: toOid(q.workLocation) }) : [];
  if (isSet(q.department)) userIds.department = await idsWhere({ department: { $regex: `^${escapeRegex(String(q.department).trim())}$`, $options: 'i' } });
  return { filter: buildReportFilter(q, { scopeConditions: scope.conditions, userIds }) };
}

const REPORT_POPULATE = [
  {
    path: 'submittedBy',
    select: 'name employeeIdCode department designation reportsTo workingPlace',
    populate: [{ path: 'reportsTo', select: 'name' }, { path: 'workingPlace', select: 'name' }],
  },
  { path: 'disbursedBy', select: 'name' },
  { path: 'companyId', select: 'name code' },
  { path: 'managerApproval.approver', select: 'name employeeIdCode department designation role roleCode' },
  { path: 'financeApproval.approver', select: 'name employeeIdCode department designation role roleCode' },
  { path: 'accountsApproval.approvedBy', select: 'name employeeIdCode department designation role roleCode' },
  { path: 'fullPayment.decidedBy', select: 'name employeeIdCode department designation' },
  { path: 'disbursement.recordedBy', select: 'name employeeIdCode department designation' },
  { path: 'rejection.rejectedBy', select: 'name employeeIdCode department designation' },
];

const SORT_FIELDS = {
  claimNumber: 'claimNumber',
  employeeName: 'submittedByName',
  submittedAt: 'submittedAt',
  expenseDate: 'claimDate',
  claimedAmount: 'grandRequested',
  paidAmount: 'paidAmount',
  paymentDate: 'disbursedAt',
  status: 'status',
  expenseType: 'claimType',
};

const STATUS_LABEL = { DRAFT: 'Draft', PENDING: 'Pending', PAID: 'Paid', REJECTED: 'Rejected' };

/**
 * Computes 5-category breakdown (lodging, food, travel, local, other) for a claim.
 * Unmentioned categories are set to 0.
 */
function computeCategoryBreakdown(claim) {
  const breakdown = {
    lodging: 0,
    food: 0,
    travel: 0,
    local: 0,
    other: 0,
  };

  if (!claim) return breakdown;

  let hasItems = false;
  // 1. Iterate employeeClaims[].items
  if (Array.isArray(claim.employeeClaims) && claim.employeeClaims.length > 0) {
    for (const ec of claim.employeeClaims) {
      if (Array.isArray(ec.items) && ec.items.length > 0) {
        for (const it of ec.items) {
          hasItems = true;
          const t = String(it.expenseType || '').toUpperCase().trim();
          const amt = Number(it.requestedAmount || it.amount || 0) || 0;
          if (t === 'LODGING') breakdown.lodging += amt;
          else if (t === 'FOOD') breakdown.food += amt;
          else if (t === 'TRAVEL') breakdown.travel += amt;
          else if (['CONVEYANCE', 'LOCAL', 'LOCAL_CONVEYANCE', 'LOCAL CONVEYANCE'].includes(t)) breakdown.local += amt;
          else breakdown.other += amt;
        }
      }
    }
  }

  // 2. If no items in employeeClaims, check claim.entries
  if (!hasItems && Array.isArray(claim.entries) && claim.entries.length > 0) {
    for (const en of claim.entries) {
      hasItems = true;
      const t = String(en.expenseType || '').toUpperCase().trim();
      const amt = Number(en.requestedAmount || en.amount || 0) || 0;
      if (t === 'LODGING') breakdown.lodging += amt;
      else if (t === 'FOOD') breakdown.food += amt;
      else if (t === 'TRAVEL') breakdown.travel += amt;
      else if (['CONVEYANCE', 'LOCAL', 'LOCAL_CONVEYANCE', 'LOCAL CONVEYANCE'].includes(t)) breakdown.local += amt;
      else breakdown.other += amt;
    }
  }

  // 3. Fallback: attribute to claimType
  if (!hasItems) {
    const t = String(claim.claimType || '').toUpperCase().trim();
    const total = Number(claim.grandRequested || claim.claimedAmount || 0) || 0;
    if (t === 'LODGING') breakdown.lodging = total;
    else if (t === 'FOOD') breakdown.food = total;
    else if (t === 'TRAVEL') breakdown.travel = total;
    else if (['CONVEYANCE', 'LOCAL', 'LOCAL_CONVEYANCE', 'LOCAL CONVEYANCE'].includes(t)) breakdown.local = total;
    else if (t === 'OTHER') breakdown.other = total;
    else breakdown.other = total;
  }

  return breakdown;
}

/**
 * Resolves single entry claim type vs "Combine" when a claim holds multiple claim type entries.
 */
function resolveClaimTypeInfo(c) {
  if (!c) return { code: '', label: '' };
  const rawEntries = Array.isArray(c.entries) ? c.entries : [];
  const firstEcItems = Array.isArray(c.employeeClaims?.[0]?.items) ? c.employeeClaims[0].items : [];
  const cMode = String(c.claimMode || '').toUpperCase().trim();
  const hasLodgingWithFood = cMode === 'LODGING' && Boolean(c.includeFood || (Array.isArray(c.foodEntries) && c.foodEntries.length > 0));
  const rawClaimType = String(c.claimType || c.expenseType || '').toUpperCase().trim();

  if (
    rawEntries.length > 1 ||
    firstEcItems.length > 1 ||
    hasLodgingWithFood ||
    rawClaimType === 'COMBINE' ||
    rawClaimType === 'COMBINED'
  ) {
    return { code: 'COMBINE', label: 'Combine' };
  }

  const singleEntry = rawEntries[0] || firstEcItems[0] || {};
  const rawType = String(
    singleEntry.expenseType ||
    singleEntry.claimType ||
    singleEntry.type ||
    rawClaimType ||
    (cMode === 'LODGING' ? 'LODGING' : '')
  ).toUpperCase().trim();
  const rawSub = String(
    singleEntry.otherSubType ||
    singleEntry.subType ||
    c.otherSubType ||
    ''
  ).toUpperCase().trim();

  if (!rawType) return { code: '', label: '' };

  if (
    rawType === 'STOCK_PURCHASE' ||
    ((rawType === 'OTHER' || rawType === 'OTHER_EXPENSE') && (rawSub === 'PURCHASE' || rawSub === 'STOCK_PURCHASE'))
  ) {
    return { code: 'STOCK_PURCHASE', label: 'Stock Purchase' };
  }
  if (rawType === 'LODGING' || rawType === 'LODGING_EXPENSE' || cMode === 'LODGING') {
    return { code: 'LODGING', label: 'Lodging' };
  }
  if (rawType === 'FOOD' || rawType === 'FOOD_DA' || rawType === 'FOOD_EXPENSE') {
    return { code: 'FOOD', label: 'Food' };
  }
  if (rawType === 'TRAVEL' || rawType === 'TRAVEL_EXPENSE') {
    return { code: 'TRAVEL', label: 'Travel' };
  }
  if (rawType === 'CONVEYANCE' || rawType === 'LOCAL_CONVEYANCE' || rawType === 'LOCAL_TRAVEL' || rawType === 'LOCAL') {
    return { code: 'CONVEYANCE', label: 'Local Conveyance' };
  }
  if (rawType === 'OTHER' || rawType === 'OTHER_EXPENSE') {
    return { code: 'OTHER', label: 'Other Expense' };
  }
  return { code: rawType, label: rawType };
}

/** Flat report row (only Pending / Paid / Rejected labels). */
function normalizeClaimForReport(c) {
  const bs = access.businessStatus(c);
  const submitter = c.submittedBy && typeof c.submittedBy === 'object' ? c.submittedBy : {};
  const firstEmp = c.employeeClaims?.[0]?.employee || {};
  const claimed = c.grandRequested || 0;
  const allowed = c.grandAllowed !== undefined && c.grandAllowed !== null ? c.grandAllowed : 0;
  const excess = c.grandExcess !== undefined && c.grandExcess !== null ? c.grandExcess : Math.max(0, claimed - allowed);
  const payable = roundRupee(c.payableAmount || computePayable(c) || allowed);
  const breakdown = computeCategoryBreakdown(c);
  const resolvedType = resolveClaimTypeInfo(c);
  const lastRejection = [...(c.approvalHistory || [])].reverse().find((h) => h.action === 'rejected');
  const isAccApproved = c.status === 'ACCOUNTS_APPROVED' || c.accountsApproval?.status === 'APPROVED';
  const isVisitClaim = Boolean(
    c.isVisit ||
    c.visitType === 'VISIT' ||
    (Array.isArray(c.entries) && c.entries.some((e) => e?.isVisit || e?.visitType === 'VISIT')) ||
    (Array.isArray(c.employeeClaims) && c.employeeClaims.some((ec) => Array.isArray(ec?.items) && ec.items.some((it) => it?.isVisit || it?.visitType === 'VISIT')))
  );
  return {
    _id: c._id,
    claimNumber: c.claimNumber,
    status: bs,
    statusLabel: STATUS_LABEL[bs],
    rawStatus: c.status || '',
    isAccountsApproved: isAccApproved,
    displayStatus: isAccApproved && bs === 'PENDING' ? 'ACCOUNTS_APPROVED' : bs,
    displayStatusLabel: isAccApproved && bs === 'PENDING' ? 'Approved (Payment Pending)' : STATUS_LABEL[bs],
    managerApprovalStatus: c.managerApproval?.status || '',
    financeApprovalStatus: c.financeApproval?.status || '',
    visitType: isVisitClaim ? 'VISIT' : 'NO_VISIT',
    employeeId: submitter._id || c.submittedBy,
    employeeName: submitter.name || c.submittedByName || firstEmp.name || 'Employee',
    employeeCode: submitter.employeeIdCode || firstEmp.employeeIdCode || '',
    managerName: submitter.reportsTo?.name || '',
    department: submitter.department || firstEmp.department || '',
    city: c.trip?.destination || '',
    workLocation: submitter.workingPlace?.name || '',
    customerName: c.trip?.customerName || '',
    purpose: c.trip?.purpose || '',
    expenseType: resolvedType.label,
    expenseTypeCode: resolvedType.code,
    claimMode: c.claimMode,
    expenseDate: c.claimDate || c.fromDate || null,
    fromDate: c.fromDate || null,
    toDate: c.toDate || null,
    submittedAt: c.submittedAt || c.createdAt,
    editedAt: c.editedAt || null,
    claimedAmount: claimed,
    allowedAmount: allowed,
    excessAmount: excess,
    payableAmount: payable,
    paidAmount: bs === 'PAID' ? roundRupee(c.paidAmount || c.disbursement?.amount || 0) : 0,
    paymentDate: bs === 'PAID' ? (c.disbursedAt || c.disbursement?.paymentDate || null) : null,
    paymentMethod: bs === 'PAID' ? (c.disbursement?.paymentMethod || c.paymentMethod || '') : '',
    paymentReference: bs === 'PAID' ? (c.disbursement?.paymentReference || c.utr || '') : '',
    paidByName: bs === 'PAID' ? (c.disbursement?.recordedByName || c.disbursedBy?.name || '') : '',
    paymentRemarks: bs === 'PAID' ? (c.disbursement?.remarks || c.accountsRemarks || '') : '',
    paymentProofs: c.paymentProofs?.length ? c.paymentProofs : (c.disbursement?.paymentProofs || (c.disbursement?.paymentProof ? [c.disbursement.paymentProof] : [])),
    accountsApprovedByName: c.accountsApproval?.approvedByName || c.accountsApproval?.approvedBy?.name || '',
    accountsApprovedAt: c.accountsApproval?.approvedAt || null,
    accountsApprovalRemarks: c.accountsApproval?.remarks || '',
    rejectionReason: bs === 'REJECTED' ? (c.rejection?.reason || lastRejection?.remarks || c.accountsRemarks || c.hrRemarks || '') : '',
    rejectedAt: bs === 'REJECTED' ? (c.rejection?.rejectedAt || lastRejection?.timestamp || null) : null,
    rejectedByName: bs === 'REJECTED' ? (c.rejection?.rejectedByName || c.rejection?.rejectedBy?.name || '') : '',
    managerApproval: c.managerApproval || null,
    financeApproval: c.financeApproval || null,
    accountsApproval: c.accountsApproval || null,
    disbursement: c.disbursement || null,
    rejection: c.rejection || null,
    fullPayment: c.fullPayment || null,
    isFullPayment: !!c.fullPayment?.requested,
    employeeCount: c.employeeCount || c.employeeClaims?.length || 1,
    companyName: c.companyId?.name || '',
    legacyStatus: c.legacyStatus || '',
    lodging: breakdown.lodging,
    food: breakdown.food,
    travel: breakdown.travel,
    local: breakdown.local,
    other: breakdown.other,
    breakdown,
    lodgingNights: c.lodgingNights ?? c.numberOfNights ?? null,
    foodDays: c.foodDays ?? null,
    includeFood: !!c.includeFood,
    stayType: c.stayType || '',
    lodgingSummary: c.lodgingSummary || null,
    foodSummary: c.foodSummary || null,
  };
}

/**
 * GET /api/expense/reports — paginated, filtered, sorted claims within the caller's scope.
 */
exports.getExpenseReports = async (req, res) => {
  try {
    const { blocked, filter } = await resolveReportFilter(req);
    if (blocked) return fail(res, 403, 'Access denied: expense reports are not available for your role.');
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const field = SORT_FIELDS[req.query.sortField] || 'submittedAt';
    const dir = req.query.sortDirection === 'asc' ? 1 : -1;

    const [claims, total] = await Promise.all([
      ExpenseClaim.find(filter)
        .populate(REPORT_POPULATE)
        .sort({ [field]: dir, _id: dir })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      ExpenseClaim.countDocuments(filter),
    ]);

    const accReqMap = await access.getAccountsApprovalRequiredMap(claims);
    res.json({
      success: true,
      data: claims.map((c) => ({
        ...normalizeClaimForReport(c),
        permissions: access.claimPermissions(req, c, { accountsApprovalRequired: flagForClaim(accReqMap, c) }),
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** Summary of the filtered claims. Paid amount = actual paidAmount of PAID claims only. */
async function summarize(filter) {
  const inList = (list) => ({ $in: ['$status', list] });
  const PENDING_ALL = access.PENDING_STATUSES;
  const [s = {}] = await ExpenseClaim.aggregate([
    { $match: filter },
    {
      $group: {
        _id: null,
        totalClaims: { $sum: 1 },
        totalClaimedAmount: { $sum: { $ifNull: ['$grandRequested', 0] } },
        pendingClaims: { $sum: { $cond: [inList(PENDING_ALL), 1, 0] } },
        pendingApprovalClaims: { $sum: { $cond: [inList(access.ACCOUNTS_APPROVAL_PENDING_STATUSES), 1, 0] } },
        approvedClaims: { $sum: { $cond: [inList(access.ACCOUNTS_APPROVED_STATUSES), 1, 0] } },
        paidClaims: { $sum: { $cond: [inList(access.PAID_STATUSES), 1, 0] } },
        rejectedClaims: { $sum: { $cond: [inList(access.REJECTED_STATUSES), 1, 0] } },
        totalPaidAmount: {
          $sum: { $cond: [inList(access.PAID_STATUSES), { $ifNull: ['$paidAmount', { $ifNull: ['$disbursement.amount', 0] }] }, 0] },
        },
        totalPaidClaimedAmount: { $sum: { $cond: [inList(access.PAID_STATUSES), { $ifNull: ['$grandRequested', 0] }, 0] } },
        totalRejectedAmount: { $sum: { $cond: [inList(access.REJECTED_STATUSES), { $ifNull: ['$grandRequested', 0] }, 0] } },
        totalPendingAmount: { $sum: { $cond: [inList(PENDING_ALL), { $ifNull: ['$grandRequested', 0] }, 0] } },
        totalPendingApprovalAmount: { $sum: { $cond: [inList(access.ACCOUNTS_APPROVAL_PENDING_STATUSES), { $ifNull: ['$grandRequested', 0] }, 0] } },
        totalApprovedAmount: { $sum: { $cond: [inList(access.ACCOUNTS_APPROVED_STATUSES), { $ifNull: ['$grandRequested', 0] }, 0] } },
      },
    },
  ]);
  return {
    totalClaims: s.totalClaims || 0,
    totalClaimedAmount: round2(s.totalClaimedAmount || 0),
    pendingClaims: s.pendingClaims || 0,
    pendingApprovalClaims: s.pendingApprovalClaims || 0,
    approvedClaims: s.approvedClaims || 0,
    totalPendingAmount: round2(s.totalPendingAmount || 0),
    totalPendingApprovalAmount: round2(s.totalPendingApprovalAmount || 0),
    totalApprovedAmount: round2(s.totalApprovedAmount || 0),
    paidClaims: s.paidClaims || 0,
    totalPaidAmount: roundRupee(s.totalPaidAmount || 0),
    totalPaidClaimedAmount: round2(s.totalPaidClaimedAmount || 0),
    rejectedClaims: s.rejectedClaims || 0,
    totalRejectedAmount: round2(s.totalRejectedAmount || 0),
  };
}

/** GET /api/expense/reports/summary — summary cards for the active filters. */
exports.getExpenseReportsSummary = async (req, res) => {
  try {
    const { blocked, filter } = await resolveReportFilter(req);
    if (blocked) return fail(res, 403, 'Access denied: expense reports are not available for your role.');
    res.json({ success: true, data: await summarize(filter) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

const EXCLUDED_ADMIN_ROLES = new Set([
  'superadmin', 'super_admin',
  'admin', 'company_admin', 'companyadmin',
  'hr', 'hr_admin',
  'store', 'store_admin', 'storeadmin', 'store_manager', 'tcstr1',
  'accounts', 'account_admin', 'accounts_admin', 'finance', 'tcacc1', 'tcacc2',
  'department_admin', 'management',
]);

const EXCLUDED_ADMIN_ROLE_CODES = new Set([
  'SUPER_ADMIN', 'SUPERADMIN', 'TCSA1',
  'ADMIN', 'COMPANY_ADMIN', 'COMPANYADMIN', 'TCCA1',
  'HR_ADMIN', 'TCSF2A', 'TCSFA',
  'STORE_ADMIN', 'STORE', 'TCSTR1', 'TCST8A', 'TCST5A', 'TCST1', 'TCST7A',
  'ACCOUNTS_ADMIN', 'ACCOUNT_ADMIN', 'TCACC1', 'TCACC2', 'FINANCE',
  'MANAGEMENT', 'TCDR1A', 'TCDR2A',
]);

const EXCLUDED_DEPT_ADMIN_TYPES = new Set([
  'store', 'accounts', 'account', 'finance', 'hr', 'management', 'admin',
]);

const EXCLUDED_DESIGNATIONS = new Set([
  'super administrator', 'super admin',
  'company admin', 'company administrator',
  'hr admin', 'hr administrator',
  'account admin', 'accounts admin', 'finance admin',
  'store admin', 'store manager',
  'management',
]);

const EXCLUDED_USER_STATUSES = new Set([
  'INACTIVE', 'SUSPENDED', 'LOCKED', 'DISABLED', 'TERMINATED',
]);

function isExcludedAdminUser(user, configuredLeadershipIds = null) {
  if (!user) return true;
  if (user.scope === 'GLOBAL') return true;

  const status = String(user.status || '').trim().toUpperCase();
  if (EXCLUDED_USER_STATUSES.has(status)) return true;

  // Explicitly exclude BOD / Directors (CEO is never treated as BOD by isDirectorRoleUser)
  if (approverService.isDirectorRoleUser(user)) return true;

  // Always include CEO, configured VPs/Leadership, and VP/Management executives in the employee filter
  if (approverService.isCeoUser(user)) return false;
  if (configuredLeadershipIds && configuredLeadershipIds.has(String(user._id))) return false;
  const levelName = String(user.levelRef?.name || user.levelName || '').trim();
  if (/(^|\b)(vp|avp|vice\s*president|ceo)(\b|$)/i.test(levelName)) return false;
  if (approverService.isManagementUser(user)) return false;

  const role = String(user.role || '').trim().toLowerCase();
  if (EXCLUDED_ADMIN_ROLES.has(role)) return true;

  const roleCode = String(user.roleCode || '').trim().toUpperCase();
  if (EXCLUDED_ADMIN_ROLE_CODES.has(roleCode)) return true;

  const deptAdminType = String(user.departmentAdminType || user.adminType || '').trim().toLowerCase();
  if (EXCLUDED_DEPT_ADMIN_TYPES.has(deptAdminType)) return true;

  const designation = String(user.designation || '').trim().toLowerCase();
  if (EXCLUDED_DESIGNATIONS.has(designation)) return true;

  if (role === 'admin') return true;

  return false;
}

/** GET /api/expense/reports/filter-options — dropdown values within the caller's scope. */
exports.getReportFilterOptions = async (req, res) => {
  try {
    const scope = access.reportScope(req);
    if (scope.blocked) return fail(res, 403, 'Access denied: expense reports are not available for your role.');
    const match = { $and: [...scope.conditions, { status: { $nin: [...access.DRAFT_STATUSES, ...access.APPROVAL_PENDING_STATUSES] } }] };

    const companyId = access.resolveCompanyId(req, { allowAll: true });

    // Ensure default expense masters (including city classifications) exist for this company
    if (companyId && companyId !== 'ALL') {
      try {
        await ensureExpenseMasters(companyId);
      } catch (_) { }
    }

    // 1. Fetch cities: all active cities from Expense Management (CityClassification) + any claim destinations
    const cityFilter = { status: { $ne: 'inactive' } };
    if (companyId && companyId !== 'ALL') {
      const cOid = mongoose.Types.ObjectId.isValid(companyId) ? new mongoose.Types.ObjectId(companyId) : null;
      const ids = [companyId];
      if (cOid) ids.push(cOid);
      cityFilter.$or = [
        { companyId: { $in: ids } },
        { company: { $in: ids } },
      ];
    }

    const [dbCities, claimCities, types] = await Promise.all([
      CityClassification.find(cityFilter).select('city').lean(),
      ExpenseClaim.distinct('trip.destination', match),
      ExpenseClaim.distinct('claimType', match),
    ]);

    const citySet = new Set();
    (dbCities || []).forEach((c) => {
      const name = String(c.city || '').trim();
      if (name) citySet.add(name);
    });
    (claimCities || []).forEach((c) => {
      const name = String(c || '').trim();
      if (name) citySet.add(name);
    });
    const sortedCities = Array.from(citySet).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

    // 2. Fetch employees: all active employees in the company scope, excluding admin roles:
    // (company admin, super admin, hr admin, store admin, account admin)
    const userFilter = {};
    if (companyId && companyId !== 'ALL') {
      const cOid = mongoose.Types.ObjectId.isValid(companyId) ? new mongoose.Types.ObjectId(companyId) : null;
      const ids = [companyId];
      if (cOid) ids.push(cOid);
      userFilter.$or = [
        { companyId: { $in: ids } },
        { company: { $in: ids } },
      ];
    }

    if (!access.isStaff(req.user)) {
      userFilter._id = req.user?._id || req.user?.id;
    } else {
      userFilter.scope = { $ne: 'GLOBAL' };
      userFilter.status = { $nin: ['INACTIVE', 'inactive', 'DISABLED', 'disabled', 'TERMINATED', 'terminated', 'SUSPENDED', 'suspended', 'LOCKED', 'locked'] };
    }

    const [users, leadership] = await Promise.all([
      User.find(userFilter)
        .select('name fullName email employeeIdCode department designation reportsTo workingPlace role roleCode departmentAdminType adminType status scope levelRef levelName effectiveCategory responsibilityCodes isTeamLead canManageTeam')
        .populate('reportsTo', 'name')
        .populate('workingPlace', 'name')
        .populate('levelRef', 'name code category canManageTeam')
        .lean(),
      companyId && companyId !== 'ALL'
        ? approverService.getCompanyLeadership(companyId).catch(() => null)
        : Promise.resolve(null),
    ]);

    const configuredLeadershipIds = new Set();
    if (leadership) {
      if (leadership.ceo?._id) configuredLeadershipIds.add(String(leadership.ceo._id));
      if (leadership.cfo?._id) configuredLeadershipIds.add(String(leadership.cfo._id));
      if (leadership.defaultVp?._id) configuredLeadershipIds.add(String(leadership.defaultVp._id));
      (leadership.departmentalVps || []).forEach((d) => {
        if (d?.vp?._id) configuredLeadershipIds.add(String(d.vp._id));
      });
      (leadership.crossVpApprovals || []).forEach((c) => {
        if (c?.vp?._id) configuredLeadershipIds.add(String(c.vp._id));
        (c?.approverVps || []).forEach((av) => {
          if (av?._id) configuredLeadershipIds.add(String(av._id));
        });
      });
    }

    const eligibleEmployees = users.filter((u) => !isExcludedAdminUser(u, configuredLeadershipIds));

    const uniqBy = (arr, key) => [...new Map(arr.filter(Boolean).map((x) => [String(x[key]), x])).values()];
    const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''));

    res.json({
      success: true,
      data: {
        employees: eligibleEmployees.map((u) => ({ _id: u._id, name: u.name, employeeIdCode: u.employeeIdCode || '' })).sort(byName),
        managers: uniqBy(eligibleEmployees.map((u) => (u.reportsTo?._id ? { _id: u.reportsTo._id, name: u.reportsTo.name } : null)), '_id').sort(byName),
        workLocations: uniqBy(eligibleEmployees.map((u) => (u.workingPlace?._id ? { _id: u.workingPlace._id, name: u.workingPlace.name } : null)), '_id').sort(byName),
        departments: [...new Set(eligibleEmployees.map((u) => u.department).filter(Boolean))].sort(),
        cities: sortedCities,
        expenseTypes: Array.from(new Set(['COMBINE', 'LODGING', 'FOOD', 'TRAVEL', 'CONVEYANCE', 'OTHER', 'STOCK_PURCHASE', ...(types || []).filter(Boolean)])),
      },
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

const formatCsvDate = (v) => {
  const txt = formatReadableDate(v);
  // Leading space inside quoted CSV text prevents Excel from converting to numeric date serial and showing "###"
  return txt === '—' ? '-' : ` ${txt}`;
};

const CSV_COLUMNS = [
  ['Claim ID', (c) => c.claimNumber || ''],
  ['Employee', (c) => (c.employeeName ? `${c.employeeName}${c.employeeCode ? ` (${c.employeeCode})` : ''}` : '')],
  ['Customer', (c) => c.customerName || '-'],
  ['City', (c) => c.city || '-'],
  ['Expense Type', (c) => c.expenseType || '-'],
  ['Expense Date', (c) => formatCsvDate(c.expenseDate)],
  ['Submitted', (c) => formatCsvDate(c.submittedAt)],
  ['Claimed', (c) => roundRupee(c.claimedAmount ?? 0)],
  ['Allowed', (c) => roundRupee(c.allowedAmount ?? 0)],
  ['Excess', (c) => roundRupee(c.excessAmount ?? 0)],
  ['Paid Amount', (c) => (c.status === 'PAID' ? roundRupee(c.paidAmount ?? 0) : 0)],
  ['Status', (c) => c.statusLabel || c.status || ''],
  ['Lodging', (c) => roundRupee(c.lodging ?? 0)],
  ['Food', (c) => roundRupee(c.food ?? 0)],
  ['Travel', (c) => roundRupee(c.travel ?? 0)],
  ['Local', (c) => roundRupee(c.local ?? 0)],
  ['Other', (c) => roundRupee(c.other ?? 0)],
];

const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return `" ${formatReadableDate(v)}"`;
  if (typeof v === 'number') return String(v);
  return `"${String(v).replace(/"/g, '""')}"`;
};

/** GET /api/expense/reports/export — CSV of every claim matching the active filters + scope. */
exports.exportExpenseReportsCSV = async (req, res) => {
  try {
    const { blocked, filter } = await resolveReportFilter(req);
    if (blocked) return fail(res, 403, 'Access denied: expense reports are not available for your role.');
    const field = SORT_FIELDS[req.query.sortField] || 'submittedAt';
    const dir = req.query.sortDirection === 'asc' ? 1 : -1;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=Expense_Claims_Report_${new Date().toISOString().slice(0, 10)}.csv`);
    res.write(`\uFEFF${CSV_COLUMNS.map(([h]) => h).join(',')}\r\n`);
    const cursor = ExpenseClaim.find(filter).populate(REPORT_POPULATE).sort({ [field]: dir, _id: dir }).lean().cursor();
    for await (const claim of cursor) {
      const row = normalizeClaimForReport(claim);
      res.write(`${CSV_COLUMNS.map(([, get]) => csvCell(get(row))).join(',')}\r\n`);
    }
    res.end();
  } catch (err) {
    if (res.headersSent) return res.end();
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** GET /api/expense/reports/export-excel — Styled Excel (.xlsx) report matching Petty Cash Excel UI with readable dates. */
exports.exportExpenseReportsExcel = async (req, res) => {
  try {
    const { blocked, filter } = await resolveReportFilter(req);
    if (blocked) return fail(res, 403, 'Access denied: expense reports are not available for your role.');
    const field = SORT_FIELDS[req.query.sortField] || 'submittedAt';
    const dir = req.query.sortDirection === 'asc' ? 1 : -1;

    const companyId = await resolveTenantCompanyId(req);
    const [claims, company] = await Promise.all([
      ExpenseClaim.find(filter).populate(REPORT_POPULATE).sort({ [field]: dir, _id: dir }).lean(),
      companyId && companyId !== 'ALL' && mongoose.Types.ObjectId.isValid(String(companyId))
        ? Company.findById(companyId).select('name').lean()
        : Promise.resolve(null),
    ]);

    const rows = claims
      .map(normalizeClaimForReport)
      .filter((c) => c && c.status !== 'APPROVAL_PENDING' && c.statusLabel !== 'Awaiting Approval');

    const wb = await buildExpenseReportWorkbook({
      companyName: company?.name || '',
      rows,
    });

    const filename = `Expense_Claims_Report_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    if (res.headersSent) return res.end();
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

exports._internal = { buildReportFilter, normalizeClaimForReport, resolveClaimTypeInfo, computeCategoryBreakdown, parsePaymentDate, denyReason, CSV_COLUMNS };

