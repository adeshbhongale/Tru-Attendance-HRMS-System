const mongoose = require('mongoose');
const User = require('../../../../models/User');
const Company = require('../../../../models/Company');
const ExpenseClaim = require('../models/ExpenseClaim');
const {
  PettyCashWallet,
  PettyCashTransaction,
  PettyCashRequest,
  PettyCashReturnRequest,
  TXN_TYPES,
  TXN_SOURCES,
  TXN_CATEGORIES,
  REQUEST_STATUSES,
  REQUEST_PROVIDER_TYPES,
  RETURN_REQUEST_STATUSES,
} = require('../models/PettyCash');
const svc = require('../services/pettyCashService');
const excelSvc = require('../services/pettyCashExcelService');
const enhancedSvc = require('../services/enhancedPettyCashService');
const {
  EnhancedPettyCashCredit,
  EnhancedPettyCashDeferRequest,
  EnhancedPettyCashPenalty,
} = require('../models/EnhancedPettyCash');
const access = require('../services/expenseAccess');
const claimNotifications = require('../services/claimNotifications');

/**
 * Petty Cash Wallet API (mounted under /api/expense/petty-cash).
 * Employee endpoints always use req.user (never a client-supplied employee id).
 * Admin endpoints require the Accounts role (Accounts / Company Admin / Super Admin)
 * and only act on employees of the caller's company.
 */

const { toPaise, fromPaise, PettyCashError } = svc;
const MAX_AMOUNT_RUPEES = 1000000; // ₹10,00,000 per transaction
const isOid = (v) => mongoose.Types.ObjectId.isValid(String(v || '')) && String(v).length === 24;
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const str = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (svc.isDuplicateKey(err)) return res.status(409).json({ success: false, message: 'This transaction was already processed.' });
    const status = err instanceof PettyCashError ? err.status : (err.status || 500);
    res.status(status).json({ success: false, message: err.message });
  }
};

/** Positive whole-number rupee amount -> integer paise (exact multiple of 100). */
function parseAmount(value, label = 'Amount') {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(n) || n <= 0) throw new PettyCashError(422, `${label} must be greater than zero.`);
  if (Math.abs(n - Math.round(n)) > 1e-6) throw new PettyCashError(422, `${label} must be a whole number (no decimals).`);
  if (n > MAX_AMOUNT_RUPEES) throw new PettyCashError(422, `${label} cannot exceed ₹${MAX_AMOUNT_RUPEES.toLocaleString('en-IN')}.`);
  return Math.round(n) * 100;
}

function companyOf(req) {
  const companyId = access.resolveCompanyId(req);
  if (!companyId || companyId === 'ALL' || !isOid(companyId)) throw new PettyCashError(400, 'Select a company first.');
  return companyId;
}

function requireAccounts(req) {
  if (!access.isAccounts(req.user)) throw new PettyCashError(403, 'Only Accounts, Company Admin or Super Admin can manage petty cash.');
}

function requirePettyCashViewer(req) {
  if (!access.isAccounts(req.user) && !access.isHR(req.user)) {
    throw new PettyCashError(403, 'Only Accounts, HR Admin, Company Admin or Super Admin can view petty cash.');
  }
}

function canReverseLedger(user) {
  if (!user) return false;
  if (access.isSuperAdmin(user)) return true;
  const deptType = String(user.departmentAdminType || user.adminType || '').trim().toLowerCase();
  if (['accounts', 'account', 'finance', 'hr', 'store'].includes(deptType)) return false;
  const r = String(user.role || '').trim().toLowerCase().replace(/[-\s]/g, '_');
  const rc = String(user.roleCode || '').trim().toUpperCase().replace(/[-\s]/g, '_');
  if (['accounts', 'account_admin', 'accounts_admin', 'finance', 'finance_admin', 'dept:finance_admin', 'accountant', 'hr', 'hr_admin', 'store', 'store_admin'].includes(r)) return false;
  if (['TCACC1', 'TCACC2', 'ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'TCSF2A', 'TCSFA', 'HR_ADMIN', 'TCSTR1', 'STORE_ADMIN'].includes(rc)) return false;
  return access.isCompanyAdmin(user);
}

function requireReverseAdmin(req) {
  if (!canReverseLedger(req.user)) throw new PettyCashError(403, 'Only Super Admin or Company Admin can reverse ledger transactions.');
}

function requireSuperOrCompanyAdmin(req) {
  if (!canReverseLedger(req.user)) throw new PettyCashError(403, 'Only Super Admin or Company Admin can view or update petty cash rules.');
}

async function companyEmployee(companyId, employeeId) {
  if (!isOid(employeeId)) throw new PettyCashError(404, 'Employee not found.');
  const emp = await User.findOne({ _id: employeeId, companyId }).select('name employeeIdCode department designation').lean();
  if (!emp) throw new PettyCashError(404, 'Employee not found in this company.');
  return emp;
}

function idempotencyKeyFrom(req) {
  const key = str(req.body?.idempotencyKey || req.headers['idempotency-key'], 100);
  if (!/^[A-Za-z0-9_.:-]{8,100}$/.test(key)) throw new PettyCashError(422, 'A valid idempotencyKey (8-100 chars) is required.');
  return key;
}

function pageOpts(q, maxLimit = 100) {
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(q.limit, 10) || 20));
  return { page, limit, skip: (page - 1) * limit };
}

// ─── Serializers (paise -> rupees for the UI; paise kept for exactness) ─────
const walletOut = (w, extra = {}) => w && ({
  _id: w._id,
  employeeId: w.employeeId,
  baseLimit: fromPaise(w.baseLimitPaise),
  baseLimitPaise: w.baseLimitPaise || 0,
  balance: fromPaise(w.balancePaise),
  balancePaise: w.balancePaise || 0,
  totalAllocation: fromPaise(w.totalAllocationPaise),
  totalReturn: fromPaise(w.totalReturnPaise),
  totalCredit: fromPaise(w.totalCreditPaise),
  totalDebit: fromPaise(w.totalDebitPaise),
  currency: w.currency,
  enabled: !!w.enabled,
  enabledAt: w.enabledAt,
  isAdvanceProvider: !!w.isAdvanceProvider,
  advanceProviderSetAt: w.advanceProviderSetAt || null,
  status: w.status,
  negative: w.balancePaise < 0,
  updatedAt: w.updatedAt,
  ...extra,
});

const formatTxnDescription = (t) => {
  const desc = String(t?.description || '');
  if (t?.type === 'ADJUSTMENT' && (t?.source === 'MANUAL' || t?.source === 'ALLOCATION_ADJUSTMENT')) {
    if (t.direction === 'CR') {
      return desc.replace(/^(Manual|Account) credit adjustment of /i, 'Opening balance of ');
    }
    return desc.replace(/^(Manual|Account) debit adjustment of /i, 'Closing balance of ');
  }
  return desc;
};

const txnOut = (t) => t && ({
  _id: t._id,
  walletId: t.walletId,
  employeeId: t.employeeId,
  type: t.type,
  direction: t.direction,
  source: t.source,
  transactionCategory: t.transactionCategory || svc.deriveTransactionCategory(t, t.baseLimitBeforePaise || 0, 0),
  amount: fromPaise(t.amountPaise),
  amountPaise: t.amountPaise,
  baseLimitBefore: fromPaise(t.baseLimitBeforePaise),
  baseLimitAfter: fromPaise(t.baseLimitAfterPaise),
  balanceBefore: fromPaise(t.balanceBeforePaise),
  balanceAfter: fromPaise(t.balanceAfterPaise),
  claimId: t.claimId,
  claimNumber: t.claimNumber,
  paymentReference: t.paymentReference,
  requestId: t.requestId,
  returnRequestId: t.returnRequestId,
  counterpartyEmployeeId: t.counterpartyEmployeeId || null,
  pairedTxnId: t.pairedTxnId || null,
  reversalOf: t.reversalOf,
  reversedBy: t.reversedBy,
  description: formatTxnDescription(t),
  remarks: t.remarks,
  performedBy: t.performedBy,
  performedByName: t.performedByName,
  performedByRole: t.performedByRole,
  createdAt: t.createdAt,
});

const requestOut = (r) => {
  if (!r) return r;
  const provObj = r.providerEmployeeId && typeof r.providerEmployeeId === 'object' && r.providerEmployeeId._id
    ? r.providerEmployeeId
    : null;
  return {
    _id: r._id,
    employeeId: r.employeeId,
    providerType: r.providerType || 'COMPANY',
    providerEmployeeId: provObj ? provObj._id : (r.providerEmployeeId || null),
    providerEmployee: provObj || null,
    providerEmployeeName: provObj?.name || r.providerEmployeeName || '',
    requestedAmount: fromPaise(r.requestedAmountPaise),
    approvedAmount: fromPaise(r.approvedAmountPaise),
    reason: r.reason,
    status: r.status === 'PROCESSED' ? 'APPROVED' : r.status,
    reviewedBy: r.reviewedBy,
    reviewedByName: r.reviewedByName,
    reviewedAt: r.reviewedAt,
    tlProofs: r.tlProofs || [],
    tlRemarks: r.tlRemarks || '',
    tlSubmittedAt: r.tlSubmittedAt || null,
    employeeAcceptedAt: r.employeeAcceptedAt || null,
    creditedAt: r.creditedAt,
    debitTxnId: r.debitTxnId || null,
    creditTxnId: r.creditTxnId,
    remarks: r.remarks,
    rmApproval: r.rmApproval || { status: 'NOT_REQUIRED' },
    vpApproval: r.vpApproval || { status: 'NOT_REQUIRED' },
    sameRmAndVp: !!r.sameRmAndVp,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
};

const returnRequestOut = (r) => {
  if (!r) return r;
  const recObj = r.recipientEmployeeId && typeof r.recipientEmployeeId === 'object' && r.recipientEmployeeId._id
    ? r.recipientEmployeeId
    : null;
  return {
    _id: r._id,
    walletId: r.walletId,
    employeeId: r.employeeId,
    recipientType: r.recipientType || 'COMPANY',
    recipientEmployeeId: recObj ? recObj._id : (r.recipientEmployeeId || null),
    recipientEmployee: recObj || null,
    recipientEmployeeName: recObj?.name || r.recipientEmployeeName || '',
    requestedAmount: fromPaise(r.requestedAmountPaise),
    approvedAmount: fromPaise(r.approvedAmountPaise),
    processedAmount: fromPaise(r.processedAmountPaise),
    reason: r.reason || r.remarks || '',
    remarks: r.remarks || r.reason || '',
    employeeRemarks: r.remarks || r.reason || '',
    accountsRemarks: r.reviewRemarks || '',
    attachments: r.attachments || [],
    status: r.status === 'PROCESSED' ? 'APPROVED' : r.status,
    reviewedBy: r.reviewedBy,
    reviewedByName: r.reviewedByName,
    reviewedAt: r.reviewedAt,
    reviewRemarks: r.reviewRemarks,
    processedBy: r.processedBy,
    processedByName: r.processedByName,
    processedAt: r.processedAt,
    paymentReference: r.paymentReference,
    transactionId: r.transactionId,
    creditTxnId: r.creditTxnId || null,
    enhancedCreditId: r.enhancedCreditId || null,
    isEnhancedReturn: !!r.isEnhancedReturn,
    enhancedPrincipal: fromPaise(r.enhancedPrincipalPaise),
    penaltyAmount: fromPaise(r.penaltyAmountPaise),
    accountsReceivedAt: r.accountsReceivedAt || r.createdAt || null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
};

/** Ledger filter shared by employee history, admin history and reports. */
function ledgerFilter(q, base) {
  const f = { ...base };
  const type = str(q.type, 30).toUpperCase();
  if (type && type !== 'ALL') {
    if (!TXN_TYPES.includes(type)) throw new PettyCashError(422, 'Invalid transaction type.');
    f.type = type;
  }
  const source = str(q.source, 30).toUpperCase();
  if (source && source !== 'ALL') {
    if (!TXN_SOURCES.includes(source)) throw new PettyCashError(422, 'Invalid transaction source.');
    f.source = source;
  }
  const category = str(q.category, 40).toUpperCase();
  if (category && category !== 'ALL') {
    if (!TXN_CATEGORIES.includes(category)) throw new PettyCashError(422, 'Invalid transaction category.');
    f.transactionCategory = category;
  }
  const direction = str(q.direction, 2).toUpperCase();
  if (direction === 'CR' || direction === 'DR') f.direction = direction;
  const created = {};
  if (q.from) { const d = new Date(q.from); if (!isNaN(d)) created.$gte = d; }
  if (q.to) { const d = new Date(q.to); if (!isNaN(d)) { if (/^\d{4}-\d{2}-\d{2}$/.test(String(q.to))) d.setUTCHours(23, 59, 59, 999); created.$lte = d; } }
  if (Object.keys(created).length) f.createdAt = created;
  return f;
}

async function auditPetty(req, companyId, action, description, metadata, entityId) {
  await access.audit({ req, action, claim: { companyId }, description, metadata, entity: 'PettyCash', entityId: entityId ? String(entityId) : '' });
}

// ═══ Employee ═══════════════════════════════════════════════════════════════

/** GET /petty-cash/wallet — my wallet, recent transactions, request summary. */
exports.myWallet = handle(async (req, res) => {
  const companyId = companyOf(req);
  await svc.ensureWallet(companyId, req.user._id);
  await svc.backfillCompanyBaseLimits(companyId).catch(() => {});
  const wallet = await PettyCashWallet.findOne({ companyId: oid(companyId), employeeId: oid(req.user._id) }).lean();
  const [recent, pendingRequests, awaitingAcceptanceCount, availReturn, enhancedSummary] = await Promise.all([
    PettyCashTransaction.find({ walletId: wallet._id }).sort({ createdAt: -1, _id: -1 }).limit(5).lean(),
    PettyCashRequest.countDocuments({ companyId, employeeId: req.user._id, status: 'PENDING' }),
    PettyCashRequest.countDocuments({ companyId, employeeId: req.user._id, status: 'AWAITING_EMPLOYEE_ACCEPTANCE' }),
    svc.getAvailableForReturn(companyId, req.user._id),
    enhancedSvc.getEmployeeEnhancedSummary(companyId, req.user._id).catch(() => null),
  ]);
  res.json({
    success: true,
    data: {
      ...walletOut(wallet),
      recentTransactions: recent.map(txnOut),
      pendingRequests,
      awaitingAcceptanceCount,
      pendingReturnRequests: availReturn.openCount,
      reservedReturnAmount: fromPaise(availReturn.reservedPaise),
      reservedReturn: fromPaise(availReturn.reservedPaise),
      excessAboveBaseLimit: fromPaise(availReturn.excessPaise),
      availableForReturn: fromPaise(availReturn.availablePaise),
      enhancedSummary: enhancedSummary
        ? {
          normalAllowablePettyCash: enhancedSummary.normalAllowablePettyCash,
          enhancedReceived: enhancedSummary.enhancedReceived,
          enhancedOutstanding: enhancedSummary.enhancedOutstanding,
          enhancedReturned: enhancedSummary.enhancedReturned,
          totalPenalty: enhancedSummary.totalPenalty,
          unpaidPenalty: enhancedSummary.unpaidPenalty || 0,
          totalReturnableWithPenalty: enhancedSummary.totalReturnableWithPenalty ?? enhancedSummary.enhancedOutstanding,
          requiresDecision: enhancedSummary.requiresDecision,
          requiresDecisionCount: enhancedSummary.requiresDecisionCredits.length,
        }
        : null,
    },
  });
});

/** GET /petty-cash/transactions?type=&from=&to=&page=&limit= — my ledger. */
exports.myTransactions = handle(async (req, res) => {
  const companyId = companyOf(req);
  const filter = ledgerFilter(req.query, { companyId: oid(companyId), employeeId: oid(req.user._id) });
  const { page, limit, skip } = pageOpts(req.query);
  const [rows, total] = await Promise.all([
    PettyCashTransaction.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    PettyCashTransaction.countDocuments(filter),
  ]);
  res.json({ success: true, data: rows.map(txnOut), pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
});

/** GET /petty-cash/advance-providers — active designated Team Leads in my company (excluding self so a TL can request from another TL). */
exports.advanceProviders = handle(async (req, res) => {
  const companyId = companyOf(req);
  const rows = await PettyCashWallet.aggregate([
    { $match: { companyId: oid(companyId), isAdvanceProvider: true, employeeId: { $ne: oid(req.user._id) } } },
    {
      $lookup: {
        from: User.collection.name,
        localField: 'employeeId',
        foreignField: '_id',
        as: 'employee',
        pipeline: [
          { $match: svc.ACTIVE_EMPLOYEE_FILTER },
          { $project: { name: 1, employeeIdCode: 1, department: 1, designation: 1 } },
        ],
      },
    },
    { $unwind: '$employee' },
    { $sort: { 'employee.name': 1 } },
  ]);
  res.json({
    success: true,
    data: rows.map((w) => ({
      _id: w.employee._id,
      name: w.employee.name,
      employeeIdCode: w.employee.employeeIdCode || '',
      department: w.employee.department || '',
      designation: w.employee.designation || '',
      walletEnabled: !!w.enabled,
    })),
  });
});

/** GET /petty-cash/requests — my top-up / enhancement requests. */
exports.myRequests = handle(async (req, res) => {
  const companyId = companyOf(req);
  const rows = await PettyCashRequest.find({ companyId, employeeId: req.user._id })
    .populate('providerEmployeeId', 'name employeeIdCode department designation')
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  res.json({ success: true, data: rows.map(requestOut) });
});

/** POST /petty-cash/requests { amount, reason, providerType?: 'COMPANY'|'TEAM_LEAD', providerEmployeeId? } */
exports.createRequest = handle(async (req, res) => {
  const companyId = companyOf(req);
  const requestedAmountPaise = parseAmount(req.body?.amount, 'Requested amount');
  const reason = str(req.body?.reason, 500);
  if (reason.length < 5) throw new PettyCashError(422, 'Please give a reason (at least 5 characters).');

  const rawProviderType = str(req.body?.providerType || 'COMPANY', 20).toUpperCase();
  if (!REQUEST_PROVIDER_TYPES.includes(rawProviderType)) {
    throw new PettyCashError(422, 'providerType must be COMPANY or TEAM_LEAD.');
  }

  let providerEmployeeId = null;
  let providerEmployeeName = '';
  if (rawProviderType === 'TEAM_LEAD') {
    const rawId = str(req.body?.providerEmployeeId, 40);
    if (!isOid(rawId)) throw new PettyCashError(422, 'Please select a Team Lead to request the petty cash advance from.');
    if (String(rawId) === String(req.user._id)) {
      throw new PettyCashError(422, 'You cannot request a petty cash advance from yourself. Select another Team Lead or Company.');
    }
    const [tlUser, tlWallet] = await Promise.all([
      User.findOne({ _id: oid(rawId), companyId: oid(companyId), ...svc.ACTIVE_EMPLOYEE_FILTER }).select('name employeeIdCode').lean(),
      PettyCashWallet.findOne({ companyId: oid(companyId), employeeId: oid(rawId), isAdvanceProvider: true }).lean(),
    ]);
    if (!tlUser || !tlWallet) {
      throw new PettyCashError(422, 'The selected employee is not configured as a Petty Cash Advance Provider.');
    }
    providerEmployeeId = tlUser._id;
    providerEmployeeName = tlUser.name || '';
  }

  const open = await PettyCashRequest.countDocuments({
    companyId,
    employeeId: req.user._id,
    status: { $in: ['PENDING_RM_APPROVAL', 'PENDING_VP_APPROVAL', 'PENDING', 'AWAITING_EMPLOYEE_ACCEPTANCE'] },
  });
  if (open >= 3) throw new PettyCashError(409, 'You already have 3 open enhancement requests. Wait for them to be completed.');

  await svc.ensureWallet(companyId, req.user._id);

  // Company enhancement requests require 2-level approval: 1. Reporting Manager -> 2. Departmental VP -> Accounts Admin
  // (If Reporting Manager and Departmental VP are the same user, only ONE approval is shown.)
  let approvalChain = {
    initialStatus: 'PENDING',
    sameRmAndVp: false,
    rmApproval: { status: 'NOT_REQUIRED' },
    vpApproval: { status: 'NOT_REQUIRED' },
  };
  if (rawProviderType === 'COMPANY') {
    approvalChain = await svc.resolveCompanyEnhancementApprovalChain(req.user, companyId);
  }

  const doc = await PettyCashRequest.create({
    companyId,
    employeeId: req.user._id,
    providerType: rawProviderType,
    providerEmployeeId,
    providerEmployeeName,
    requestedAmountPaise,
    reason,
    status: approvalChain.initialStatus,
    sameRmAndVp: approvalChain.sameRmAndVp,
    rmApproval: approvalChain.rmApproval,
    vpApproval: approvalChain.vpApproval,
  });
  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_REQUESTED',
    rawProviderType === 'TEAM_LEAD'
      ? `Petty cash advance of ₹${fromPaise(requestedAmountPaise)} requested from Team Lead ${providerEmployeeName}.`
      : `Petty cash top-up of ₹${fromPaise(requestedAmountPaise)} requested from Company (status: ${approvalChain.initialStatus}).`,
    { reason, providerType: rawProviderType, providerEmployeeId, initialStatus: approvalChain.initialStatus, sameRmAndVp: approvalChain.sameRmAndVp },
    doc._id
  );
  if (rawProviderType === 'TEAM_LEAD') {
    await claimNotifications.notifyTeamLeadAdvanceRequested(req, doc.toObject(), req.user?.name);
  } else if (approvalChain.initialStatus === 'PENDING_RM_APPROVAL') {
    await claimNotifications.notifyCompanyEnhancementRmRequested({
      companyId,
      requestDoc: doc.toObject(),
      employeeName: req.user?.name,
      io: req.app?.get?.('io') || null,
    });
  } else if (approvalChain.initialStatus === 'PENDING_VP_APPROVAL') {
    await claimNotifications.notifyCompanyEnhancementVpRequested({
      companyId,
      requestDoc: doc.toObject(),
      employeeName: req.user?.name,
      rmName: '',
      io: req.app?.get?.('io') || null,
    });
  }
  res.status(201).json({ success: true, data: requestOut(doc.toObject()) });
});

/** PUT /petty-cash/requests/:id — Employee edits their own PENDING enhancement request (before approval or rejection). */
exports.updateRequest = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Enhancement request not found.');

  const existing = await PettyCashRequest.findOne({ _id: oid(req.params.id), companyId: oid(companyId) }).lean();
  if (!existing) throw new PettyCashError(404, 'Enhancement request not found.');
  if (String(existing.employeeId) !== String(req.user._id)) {
    throw new PettyCashError(403, 'You can only edit your own enhancement requests.');
  }
  if (existing.providerType === 'TEAM_LEAD') {
    throw new PettyCashError(409, 'Team Lead petty cash advance requests cannot be edited once submitted. The Team Lead can accept or reject the request at any time.');
  }
  const canModifyInitial = (doc) => {
    if (!doc) return false;
    const anyVpApproved = Array.isArray(doc.vpApproval?.approvers)
      && doc.vpApproval.approvers.some((s) => String(s?.status || '').toUpperCase() === 'APPROVED');
    if (anyVpApproved) return false;
    if (doc.status === 'PENDING_RM_APPROVAL') return true;
    if (doc.status === 'PENDING_VP_APPROVAL' && (!doc.rmApproval || doc.rmApproval.status === 'NOT_REQUIRED')) return true;
    if (doc.status === 'PENDING' && (!doc.rmApproval || doc.rmApproval.status === 'NOT_REQUIRED') && (!doc.vpApproval || doc.vpApproval.status === 'NOT_REQUIRED')) return true;
    return false;
  };
  if (!canModifyInitial(existing)) {
    throw new PettyCashError(409, 'This enhancement request has already been reviewed and cannot be edited.');
  }

  const requestedAmountPaise = parseAmount(req.body?.amount, 'Requested amount');
  const reason = str(req.body?.reason, 500);
  if (reason.length < 5) throw new PettyCashError(422, 'Please give a reason (at least 5 characters).');

  const rawProviderType = str(req.body?.providerType || existing.providerType || 'COMPANY', 20).toUpperCase();
  if (!REQUEST_PROVIDER_TYPES.includes(rawProviderType)) {
    throw new PettyCashError(422, 'providerType must be COMPANY or TEAM_LEAD.');
  }

  let providerEmployeeId = null;
  let providerEmployeeName = '';
  if (rawProviderType === 'TEAM_LEAD') {
    const rawId = str(req.body?.providerEmployeeId, 40);
    if (!isOid(rawId)) throw new PettyCashError(422, 'Please select a Team Lead to request the petty cash advance from.');
    if (String(rawId) === String(req.user._id)) {
      throw new PettyCashError(422, 'You cannot request a petty cash advance from yourself. Select another Team Lead or Company.');
    }
    const [tlUser, tlWallet] = await Promise.all([
      User.findOne({ _id: oid(rawId), companyId: oid(companyId), ...svc.ACTIVE_EMPLOYEE_FILTER }).select('name employeeIdCode').lean(),
      PettyCashWallet.findOne({ companyId: oid(companyId), employeeId: oid(rawId), isAdvanceProvider: true }).lean(),
    ]);
    if (!tlUser || !tlWallet) {
      throw new PettyCashError(422, 'The selected employee is not configured as a Petty Cash Advance Provider.');
    }
    providerEmployeeId = tlUser._id;
    providerEmployeeName = tlUser.name || '';
  }

  let nextApprovalFields = {};
  if (rawProviderType === 'COMPANY') {
    const chain = await svc.resolveCompanyEnhancementApprovalChain(req.user, companyId);
    nextApprovalFields = {
      status: chain.initialStatus,
      sameRmAndVp: chain.sameRmAndVp,
      rmApproval: chain.rmApproval,
      vpApproval: chain.vpApproval,
    };
  } else {
    nextApprovalFields = {
      status: 'PENDING',
      sameRmAndVp: false,
      rmApproval: { status: 'NOT_REQUIRED' },
      vpApproval: { status: 'NOT_REQUIRED' },
    };
  }

  const updated = await PettyCashRequest.findOneAndUpdate(
    { _id: existing._id, companyId: oid(companyId), employeeId: oid(req.user._id), status: existing.status },
    {
      $set: {
        providerType: rawProviderType,
        providerEmployeeId,
        providerEmployeeName,
        requestedAmountPaise,
        reason,
        ...nextApprovalFields,
      },
    },
    { new: true }
  )
    .populate('providerEmployeeId', 'name employeeIdCode department designation')
    .lean();

  if (!updated) {
    throw new PettyCashError(409, 'This enhancement request has already been reviewed and cannot be edited.');
  }

  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_REQUEST_UPDATED',
    `Petty cash enhancement request updated to ₹${fromPaise(requestedAmountPaise)} (${rawProviderType === 'TEAM_LEAD' ? `Team Lead ${providerEmployeeName}` : 'Company'}).`,
    {
      previousAmount: fromPaise(existing.requestedAmountPaise),
      newAmount: fromPaise(requestedAmountPaise),
      reason,
      providerType: rawProviderType,
      providerEmployeeId,
    },
    updated._id
  );

  if (
    rawProviderType === 'TEAM_LEAD' &&
    (existing.providerType !== 'TEAM_LEAD' || String(existing.providerEmployeeId || '') !== String(providerEmployeeId || ''))
  ) {
    await claimNotifications.notifyTeamLeadAdvanceRequested(req, updated, req.user?.name);
  }

  res.json({ success: true, data: requestOut(updated) });
});

/** DELETE /petty-cash/requests/:id — Employee deletes their own PENDING enhancement request (before approval or rejection). */
exports.deleteRequest = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Enhancement request not found.');

  const existing = await PettyCashRequest.findOne({ _id: oid(req.params.id), companyId: oid(companyId) }).lean();
  if (!existing) throw new PettyCashError(404, 'Enhancement request not found.');
  if (String(existing.employeeId) !== String(req.user._id)) {
    throw new PettyCashError(403, 'You can only delete your own enhancement requests.');
  }
  if (existing.providerType === 'TEAM_LEAD') {
    throw new PettyCashError(409, 'Team Lead petty cash advance requests cannot be deleted once submitted. The Team Lead can accept or reject the request at any time.');
  }
  const anyVpApproved = Array.isArray(existing.vpApproval?.approvers)
    && existing.vpApproval.approvers.some((s) => String(s?.status || '').toUpperCase() === 'APPROVED');
  const canDeleteInitial = !anyVpApproved && (
    existing.status === 'PENDING_RM_APPROVAL'
    || (existing.status === 'PENDING_VP_APPROVAL' && (!existing.rmApproval || existing.rmApproval.status === 'NOT_REQUIRED'))
    || (existing.status === 'PENDING' && (!existing.rmApproval || existing.rmApproval.status === 'NOT_REQUIRED') && (!existing.vpApproval || existing.vpApproval.status === 'NOT_REQUIRED'))
  );
  if (!canDeleteInitial) {
    throw new PettyCashError(409, 'This enhancement request has already been reviewed and cannot be deleted.');
  }

  const deleted = await PettyCashRequest.findOneAndDelete({
    _id: existing._id,
    companyId: oid(companyId),
    employeeId: oid(req.user._id),
    status: existing.status,
  }).lean();
  if (!deleted) {
    throw new PettyCashError(409, 'This enhancement request has already been reviewed and cannot be deleted.');
  }

  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_REQUEST_DELETED',
    `Pending petty cash enhancement request of ₹${fromPaise(deleted.requestedAmountPaise)} deleted by employee.`,
    {
      requestedAmount: fromPaise(deleted.requestedAmountPaise),
      reason: deleted.reason,
      providerType: deleted.providerType,
      providerEmployeeId: deleted.providerEmployeeId,
    },
    deleted._id
  );

  res.json({ success: true, message: 'Enhancement request deleted successfully.' });
});

/** POST /petty-cash/requests/:id/accept — Employee accepts a Team Lead advance (accept-only; atomically transfers balance). */
exports.acceptRequest = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Enhancement request not found.');
  const result = await svc.acceptTeamLeadAdvance({
    companyId,
    requestId: req.params.id,
    employeeId: req.user._id,
    req,
  });
  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_TL_ADVANCE_ACCEPTED',
    `${result.empName} accepted ₹${fromPaise(result.creditTxn.amountPaise)} advance from ${result.tlName} (debited TL, credited employee).`,
    {
      providerEmployeeId: result.request.providerEmployeeId,
      amount: fromPaise(result.creditTxn.amountPaise),
      debitTxnId: result.debitTxn._id,
      creditTxnId: result.creditTxn._id,
    },
    result.request._id
  );
  await claimNotifications.notifyAdvanceAccepted(req, result.request, {
    empName: result.empName,
    tlName: result.tlName,
  });
  res.json({
    success: true,
    data: requestOut(result.request),
    credit: txnOut(result.creditTxn),
    debit: txnOut(result.debitTxn),
  });
});

// ═══ Team Lead (Mobile Other Approvals) ═════════════════════════════════════

/** GET /petty-cash/team-lead/requests?status=PENDING|DECIDED */
exports.teamLeadRequests = handle(async (req, res) => {
  const companyId = companyOf(req);
  const decided = str(req.query.status || 'PENDING', 20).toUpperCase() === 'DECIDED';
  const base = { companyId: oid(companyId), providerType: 'TEAM_LEAD', providerEmployeeId: oid(req.user._id) };
  const filter = decided
    ? { ...base, status: { $in: ['AWAITING_EMPLOYEE_ACCEPTANCE', 'FULFILLED', 'REJECTED'] } }
    : { ...base, status: 'PENDING' };

  const [rows, pendingCount, avail] = await Promise.all([
    PettyCashRequest.find(filter)
      .populate('employeeId', 'name employeeIdCode department designation')
      .populate('providerEmployeeId', 'name employeeIdCode department designation')
      .sort(decided ? { reviewedAt: -1, updatedAt: -1 } : { createdAt: 1 })
      .limit(decided ? 100 : 200)
      .lean(),
    PettyCashRequest.countDocuments({ ...base, status: 'PENDING' }),
    svc.getTeamLeadAvailableAdvance(companyId, req.user._id),
  ]);

  res.json({
    success: true,
    data: rows.map((r) => ({
      ...requestOut(r),
      employee: r.employeeId,
    })),
    pendingCount,
    walletSummary: {
      balance: fromPaise(avail.balancePaise),
      reservedAdvance: fromPaise(avail.reservedPaise),
      availableForAdvance: fromPaise(avail.availablePaise),
      negative: avail.balancePaise < 0,
    },
  });
});

/** POST /petty-cash/team-lead/requests/:id/submit { amount, proofs, remarks } */
exports.submitTeamLeadAdvance = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Enhancement request not found.');
  const rawAmt = req.body?.amount !== undefined ? req.body.amount : req.body?.approvedAmount;
  const approvedAmountPaise = parseAmount(rawAmt, 'Advance amount');
  const rawProofs = Array.isArray(req.body?.proofs)
    ? req.body.proofs
    : (Array.isArray(req.body?.attachments) ? req.body.attachments : []);
  const proofs = rawProofs
    .map((p) => (typeof p === 'string' ? p.trim() : str(p?.url || p?.uri, 1000)))
    .filter(Boolean);
  const remarks = str(req.body?.remarks || req.body?.remark, 500);

  const result = await svc.submitTeamLeadAdvance({
    companyId,
    requestId: req.params.id,
    teamLeadId: req.user._id,
    approvedAmountPaise,
    proofs,
    remarks,
    req,
  });
  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_TL_ADVANCE_SUBMITTED',
    `Team Lead ${req.user?.name || ''} submitted ₹${fromPaise(approvedAmountPaise)} advance awaiting employee acceptance.`,
    { approvedAmount: fromPaise(approvedAmountPaise), proofsCount: proofs.length, remarks },
    result.request._id
  );
  await claimNotifications.notifyEmployeeAdvanceSubmitted(req, result.request, req.user?.name);
  res.json({ success: true, data: requestOut(result.request) });
});

/** POST /petty-cash/team-lead/requests/:id/reject { remarks } */
exports.rejectTeamLeadAdvance = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Enhancement request not found.');
  const remarks = str(req.body?.remarks || req.body?.reason, 500);
  const result = await svc.rejectTeamLeadAdvance({
    companyId,
    requestId: req.params.id,
    teamLeadId: req.user._id,
    remarks,
    req,
  });
  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_TL_ADVANCE_REJECTED',
    `Team Lead ${req.user?.name || ''} rejected petty cash advance request: ${remarks}`,
    { remarks },
    result.request._id
  );
  await claimNotifications.notifyTeamLeadAdvanceRejected(req, result.request, req.user?.name);
  res.json({ success: true, data: requestOut(result.request) });
});

/** GET /petty-cash/return-requests — my return requests. */
exports.myReturnRequests = handle(async (req, res) => {
  const companyId = companyOf(req);
  const rows = await PettyCashReturnRequest.find({ companyId, employeeId: req.user._id })
    .populate('recipientEmployeeId', 'name employeeIdCode department designation')
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  res.json({ success: true, data: rows.map(returnRequestOut) });
});

/** POST /petty-cash/return-requests { amount, remarks, reason?, attachments, recipientType?: 'COMPANY'|'TEAM_LEAD', recipientEmployeeId? } */
exports.createReturnRequest = handle(async (req, res) => {
  const companyId = companyOf(req);
  const rawAmt = req.body?.amount !== undefined ? req.body.amount : req.body?.requestedAmount;
  const requestedAmountPaise = parseAmount(rawAmt, 'Return amount');
  const remarks = str(req.body?.remarks || req.body?.reason, 500);
  const reason = str(req.body?.reason || remarks, 500);
  if (remarks.length < 3) throw new PettyCashError(422, 'Please provide a remark for returning petty cash (at least 3 characters).');
  const rawAttachments = Array.isArray(req.body?.attachments)
    ? req.body.attachments
    : (Array.isArray(req.body?.proofs) ? req.body.proofs : []);
  const attachments = rawAttachments
    .map((a) => (typeof a === 'string' ? a.trim() : str(a?.url || a?.uri, 1000)))
    .filter(Boolean);
  if (!attachments.length) {
    throw new PettyCashError(422, 'At least one payment proof photo is required to submit a return request.');
  }

  const rawRecipientType = str(req.body?.recipientType || 'COMPANY', 20).toUpperCase();
  if (!REQUEST_PROVIDER_TYPES.includes(rawRecipientType)) {
    throw new PettyCashError(422, 'recipientType must be COMPANY or TEAM_LEAD.');
  }

  let recipientEmployeeId = null;
  let recipientEmployeeName = '';
  if (rawRecipientType === 'TEAM_LEAD') {
    const rawId = str(req.body?.recipientEmployeeId || req.body?.providerEmployeeId, 40);
    if (!isOid(rawId)) throw new PettyCashError(422, 'Please select a Team Lead to return petty cash to.');
    if (String(rawId) === String(req.user._id)) {
      throw new PettyCashError(422, 'You cannot return petty cash to yourself. Select another Team Lead or Company.');
    }
    const [tlUser, tlWallet] = await Promise.all([
      User.findOne({ _id: oid(rawId), companyId: oid(companyId), ...svc.ACTIVE_EMPLOYEE_FILTER }).select('name employeeIdCode').lean(),
      PettyCashWallet.findOne({ companyId: oid(companyId), employeeId: oid(rawId), isAdvanceProvider: true }).lean(),
    ]);
    if (!tlUser || !tlWallet) {
      throw new PettyCashError(422, 'The selected employee is not configured as a Petty Cash Advance Provider (Team Lead).');
    }
    recipientEmployeeId = tlUser._id;
    recipientEmployeeName = tlUser.name || '';
  }

  // Enhanced petty cash & penalty return rules apply ONLY when returning to Company (Accounts), NEVER to a Team Lead.
  const rawEnhancedCreditId = rawRecipientType === 'TEAM_LEAD' ? '' : str(req.body?.enhancedCreditId, 40);
  const enhancedCreditId = rawEnhancedCreditId ? (isOid(rawEnhancedCreditId) ? rawEnhancedCreditId : null) : null;
  if (rawEnhancedCreditId && !enhancedCreditId) {
    throw new PettyCashError(422, 'Invalid enhancedCreditId.');
  }

  const doc = await svc.createReturnRequest({
    companyId,
    employeeId: req.user._id,
    requestedAmountPaise,
    reason,
    remarks,
    attachments,
    recipientType: rawRecipientType === 'TEAM_LEAD' ? 'TEAM_LEAD' : (enhancedCreditId ? 'COMPANY' : rawRecipientType),
    recipientEmployeeId: rawRecipientType === 'TEAM_LEAD' ? recipientEmployeeId : null,
    recipientEmployeeName: rawRecipientType === 'TEAM_LEAD' ? recipientEmployeeName : '',
    enhancedCreditId: rawRecipientType === 'TEAM_LEAD' ? null : enhancedCreditId,
    employeeName: req.user?.name || '',
    io: req.app?.get?.('io') || null,
  });
  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_RETURN_REQUESTED',
    rawRecipientType === 'TEAM_LEAD'
      ? `Petty cash return of ₹${fromPaise(requestedAmountPaise)} requested to Team Lead ${recipientEmployeeName}.`
      : `Petty cash return of ₹${fromPaise(requestedAmountPaise)} requested to Company.`,
    { remarks, attachmentsCount: attachments.length, recipientType: rawRecipientType, recipientEmployeeId },
    doc._id
  );
  if (rawRecipientType === 'TEAM_LEAD') {
    await claimNotifications.notifyTeamLeadReturnRequested(req, doc, req.user?.name);
  }
  res.status(201).json({ success: true, data: returnRequestOut(doc) });
});

/** PUT /petty-cash/return-requests/:id — Employee edits their own PENDING return request (before approval or rejection). */
exports.updateReturnRequest = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Return request not found.');

  const rawAmt = req.body?.amount !== undefined ? req.body.amount : req.body?.requestedAmount;
  const requestedAmountPaise = parseAmount(rawAmt, 'Return amount');
  const remarks = str(req.body?.remarks || req.body?.reason, 500);
  const reason = str(req.body?.reason || remarks, 500);
  if (remarks.length < 3) throw new PettyCashError(422, 'Please provide a remark for returning petty cash (at least 3 characters).');
  const rawAttachments = Array.isArray(req.body?.attachments)
    ? req.body.attachments
    : (Array.isArray(req.body?.proofs) ? req.body.proofs : []);
  const attachments = rawAttachments
    .map((a) => (typeof a === 'string' ? a.trim() : str(a?.url || a?.uri, 1000)))
    .filter(Boolean);
  if (!attachments.length) {
    throw new PettyCashError(422, 'At least one payment proof photo is required to update a return request.');
  }

  const rawRecipientType = str(req.body?.recipientType || 'COMPANY', 20).toUpperCase();
  if (!REQUEST_PROVIDER_TYPES.includes(rawRecipientType)) {
    throw new PettyCashError(422, 'recipientType must be COMPANY or TEAM_LEAD.');
  }

  let recipientEmployeeId = null;
  let recipientEmployeeName = '';
  if (rawRecipientType === 'TEAM_LEAD') {
    const rawId = str(req.body?.recipientEmployeeId || req.body?.providerEmployeeId, 40);
    if (!isOid(rawId)) throw new PettyCashError(422, 'Please select a Team Lead to return petty cash to.');
    if (String(rawId) === String(req.user._id)) {
      throw new PettyCashError(422, 'You cannot return petty cash to yourself. Select another Team Lead or Company.');
    }
    const [tlUser, tlWallet] = await Promise.all([
      User.findOne({ _id: oid(rawId), companyId: oid(companyId), ...svc.ACTIVE_EMPLOYEE_FILTER }).select('name employeeIdCode').lean(),
      PettyCashWallet.findOne({ companyId: oid(companyId), employeeId: oid(rawId), isAdvanceProvider: true }).lean(),
    ]);
    if (!tlUser || !tlWallet) {
      throw new PettyCashError(422, 'The selected employee is not configured as a Petty Cash Advance Provider (Team Lead).');
    }
    recipientEmployeeId = tlUser._id;
    recipientEmployeeName = tlUser.name || '';
  }

  const { returnRequest: updated, previous } = await svc.updateReturnRequest({
    companyId,
    employeeId: req.user._id,
    returnRequestId: req.params.id,
    requestedAmountPaise,
    reason,
    remarks,
    attachments,
    recipientType: rawRecipientType,
    recipientEmployeeId,
    recipientEmployeeName,
  });

  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_RETURN_UPDATED',
    `Petty cash return request updated to ₹${fromPaise(requestedAmountPaise)} (${rawRecipientType === 'TEAM_LEAD' ? `Team Lead ${recipientEmployeeName}` : 'Company'}).`,
    {
      previousAmount: fromPaise(previous.requestedAmountPaise),
      newAmount: fromPaise(requestedAmountPaise),
      remarks,
      attachmentsCount: attachments.length,
      recipientType: rawRecipientType,
      recipientEmployeeId,
    },
    updated._id
  );

  if (
    rawRecipientType === 'TEAM_LEAD' &&
    (previous.recipientType !== 'TEAM_LEAD' || String(previous.recipientEmployeeId || '') !== String(recipientEmployeeId || ''))
  ) {
    await claimNotifications.notifyTeamLeadReturnRequested(req, updated, req.user?.name);
  }

  res.json({ success: true, data: returnRequestOut(updated) });
});

/** DELETE /petty-cash/return-requests/:id — Employee deletes their own PENDING return request (before approval or rejection). */
exports.deleteReturnRequest = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Return request not found.');

  const { deleted } = await svc.deleteReturnRequest({
    companyId,
    employeeId: req.user._id,
    returnRequestId: req.params.id,
  });

  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_RETURN_DELETED',
    `Pending petty cash return request of ₹${fromPaise(deleted.requestedAmountPaise)} deleted by employee.`,
    {
      requestedAmount: fromPaise(deleted.requestedAmountPaise),
      remarks: deleted.remarks || deleted.reason,
      recipientType: deleted.recipientType,
      recipientEmployeeId: deleted.recipientEmployeeId,
    },
    deleted._id
  );

  res.json({ success: true, message: 'Return request deleted successfully.' });
});

/** GET /petty-cash/team-lead/return-requests?status=PENDING|DECIDED */
exports.teamLeadReturnRequests = handle(async (req, res) => {
  const companyId = companyOf(req);
  const decided = str(req.query.status || 'PENDING', 20).toUpperCase() === 'DECIDED';
  const base = { companyId: oid(companyId), recipientType: 'TEAM_LEAD', recipientEmployeeId: oid(req.user._id) };
  const filter = decided
    ? { ...base, status: { $in: ['APPROVED', 'PROCESSED', 'REJECTED'] } }
    : { ...base, status: 'PENDING' };

  const [rows, pendingCount] = await Promise.all([
    PettyCashReturnRequest.find(filter)
      .populate('employeeId', 'name employeeIdCode department designation')
      .populate('recipientEmployeeId', 'name employeeIdCode department designation')
      .sort(decided ? { reviewedAt: -1, updatedAt: -1 } : { createdAt: 1 })
      .limit(decided ? 100 : 200)
      .lean(),
    PettyCashReturnRequest.countDocuments({ ...base, status: 'PENDING' }),
  ]);
  res.json({
    success: true,
    data: rows.map((r) => ({
      ...returnRequestOut(r),
      employee: r.employeeId,
    })),
    pendingCount,
  });
});

/** POST /petty-cash/team-lead/return-requests/:id/approve { approvedAmount?, remarks } */
exports.approveTeamLeadReturnRequest = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Return request not found.');
  const existing = await PettyCashReturnRequest.findOne({ _id: req.params.id, companyId }).lean();
  if (!existing) throw new PettyCashError(404, 'Return request not found.');
  const rawAmt = req.body?.approvedAmount !== undefined && req.body?.approvedAmount !== ''
    ? req.body.approvedAmount
    : (req.body?.amount !== undefined && req.body?.amount !== '' ? req.body.amount : undefined);
  const approvedAmountPaise = rawAmt !== undefined
    ? parseAmount(rawAmt, 'Accepted return amount')
    : existing.requestedAmountPaise;
  const reviewRemarks = str(req.body?.remarks || req.body?.reviewRemarks || req.body?.reason, 500);
  if (reviewRemarks.length < 3) {
    throw new PettyCashError(422, 'Please provide a remark for accepting the return request (at least 3 characters).');
  }
  const result = await svc.approveTeamLeadReturnRequest({
    companyId,
    returnRequestId: existing._id,
    teamLeadId: req.user._id,
    approvedAmountPaise,
    reviewRemarks,
    req,
  });
  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_TL_RETURN_ACCEPTED',
    `Team Lead ${result.tlName} accepted ₹${fromPaise(approvedAmountPaise)} return from ${result.empName} (debited employee, credited TL).`,
    { reviewRemarks, debitTxnId: result.debitTxn?._id, creditTxnId: result.creditTxn?._id },
    existing._id
  );
  await claimNotifications.notifyReturnAcceptedByTeamLead(req, result.returnRequest, {
    empName: result.empName,
    tlName: result.tlName,
  });
  res.json({
    success: true,
    data: returnRequestOut(result.returnRequest),
    debit: result.debitTxn ? txnOut(result.debitTxn) : null,
    credit: result.creditTxn ? txnOut(result.creditTxn) : null,
  });
});

/** POST /petty-cash/team-lead/return-requests/:id/reject { remarks } */
exports.rejectTeamLeadReturnRequest = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Return request not found.');
  const reviewRemarks = str(req.body?.remarks || req.body?.reviewRemarks || req.body?.reason, 500);
  const result = await svc.rejectTeamLeadReturnRequest({
    companyId,
    returnRequestId: req.params.id,
    teamLeadId: req.user._id,
    reviewRemarks,
    req,
  });
  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_TL_RETURN_REJECTED',
    `Team Lead ${req.user?.name || ''} rejected petty cash return request.`,
    { reviewRemarks },
    req.params.id
  );
  await claimNotifications.notifyTeamLeadReturnRejected(req, result.returnRequest, req.user?.name);
  res.json({ success: true, data: returnRequestOut(result.returnRequest) });
});

// ═══ Accounts Admin ═════════════════════════════════════════════════════════

/** GET /petty-cash/admin/summary */
exports.adminSummary = handle(async (req, res) => {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  const isSuperOrCoAdmin = canReverseLedger(req.user);
  const pendingEnhancementFilter = isSuperOrCoAdmin
    ? {
        companyId,
        $or: [
          { providerType: { $ne: 'TEAM_LEAD' }, status: { $in: ['PENDING', 'PENDING_RM_APPROVAL', 'PENDING_VP_APPROVAL'] } },
          { providerType: 'TEAM_LEAD', status: 'PENDING' },
        ],
      }
    : { companyId, status: 'PENDING', providerType: { $ne: 'TEAM_LEAD' } };
  const pendingReturnFilter = { companyId, status: 'PENDING', recipientType: { $ne: 'TEAM_LEAD' } };

  if (req.query.countOnly === 'true') {
    const [pendingRequests, pendingReturnRequests] = await Promise.all([
      PettyCashRequest.countDocuments(pendingEnhancementFilter),
      PettyCashReturnRequest.countDocuments(pendingReturnFilter),
    ]);
    return res.json({
      success: true,
      count: pendingRequests + pendingReturnRequests,
      pendingRequests,
      pendingReturnRequests,
    });
  }

  await svc.ensureCompanyWallets(companyId);
  const [agg] = await PettyCashWallet.aggregate([
    { $match: { companyId: oid(companyId) } },
    { $lookup: { from: User.collection.name, localField: 'employeeId', foreignField: '_id', as: 'emp', pipeline: [{ $match: svc.ACTIVE_EMPLOYEE_FILTER }, { $project: { _id: 1 } }] } },
    { $unwind: '$emp' },
    {
      $group: {
        _id: null,
        totalBaseLimit: { $sum: '$baseLimitPaise' },
        total: { $sum: '$balancePaise' },
        positive: { $sum: { $cond: [{ $gt: ['$balancePaise', 0] }, '$balancePaise', 0] } },
        negative: { $sum: { $cond: [{ $lt: ['$balancePaise', 0] }, '$balancePaise', 0] } },
        wallets: { $sum: 1 },
        enabled: { $sum: { $cond: ['$enabled', 1, 0] } },
        advanceProviders: { $sum: { $cond: ['$isAdvanceProvider', 1, 0] } },
        negativeCount: { $sum: { $cond: [{ $lt: ['$balancePaise', 0] }, 1, 0] } },
        totalAllocation: { $sum: '$totalAllocationPaise' },
        totalReturn: { $sum: '$totalReturnPaise' },
        totalCredit: { $sum: '$totalCreditPaise' },
        totalDebit: { $sum: '$totalDebitPaise' },
      },
    },
  ]);
  const [pendingRequests, pendingTeamLeadRequests, pendingReturnRequests, pendingTeamLeadReturnRequests] = await Promise.all([
    PettyCashRequest.countDocuments(pendingEnhancementFilter),
    PettyCashRequest.countDocuments({ companyId, providerType: 'TEAM_LEAD', status: { $in: ['PENDING', 'AWAITING_EMPLOYEE_ACCEPTANCE'] } }),
    PettyCashReturnRequest.countDocuments(pendingReturnFilter),
    PettyCashReturnRequest.countDocuments({ companyId, status: 'PENDING', recipientType: 'TEAM_LEAD' }),
  ]);
  const a = agg || {};
  res.json({
    success: true,
    data: {
      totalBaseLimit: fromPaise(a.totalBaseLimit),
      totalBalance: fromPaise(a.total),
      totalPositive: fromPaise(a.positive),
      totalNegative: fromPaise(a.negative),
      totalAllocation: fromPaise(a.totalAllocation),
      totalReturn: fromPaise(a.totalReturn),
      totalCredit: fromPaise(a.totalCredit),
      totalDebit: fromPaise(a.totalDebit),
      wallets: a.wallets || 0,
      enabledWallets: a.enabled || 0,
      advanceProvidersCount: a.advanceProviders || 0,
      negativeWallets: a.negativeCount || 0,
      pendingRequests,
      pendingTeamLeadRequests,
      pendingReturnRequests,
      pendingTeamLeadReturnRequests,
      canReverse: canReverseLedger(req.user),
      canManage: access.isAccounts(req.user),
      canConfigureRules: canReverseLedger(req.user),
    },
  });
});

/** GET /petty-cash/admin/wallets?search=&balance=negative|positive|zero&enabled=true|false&page=&limit= */
exports.adminWallets = handle(async (req, res) => {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  await svc.ensureCompanyWallets(companyId);
  const { page, limit, skip } = pageOpts(req.query, 200);
  const match = { companyId: oid(companyId) };
  const bal = str(req.query.balance, 10).toLowerCase();
  if (bal === 'negative') match.balancePaise = { $lt: 0 };
  else if (bal === 'positive') match.balancePaise = { $gt: 0 };
  else if (bal === 'zero') match.balancePaise = 0;
  if (req.query.enabled === 'true') match.enabled = true;
  if (req.query.enabled === 'false') match.enabled = false;
  if (req.query.advanceProvider === 'true') match.isAdvanceProvider = true;
  if (req.query.advanceProvider === 'false') match.isAdvanceProvider = { $ne: true };

  const pipeline = [
    { $match: match },
    { $lookup: { from: User.collection.name, localField: 'employeeId', foreignField: '_id', as: 'employee', pipeline: [{ $match: svc.ACTIVE_EMPLOYEE_FILTER }, { $project: { name: 1, employeeIdCode: 1, department: 1, designation: 1, status: 1 } }] } },
    { $unwind: '$employee' },
  ];
  const search = str(req.query.search, 100);
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: 'i' };
    pipeline.push({ $match: { $or: [{ 'employee.name': rx }, { 'employee.employeeIdCode': rx }, { 'employee.department': rx }] } });
  }
  const sortMap = {
    balance: { balancePaise: 1 },
    '-balance': { balancePaise: -1 },
    baseLimit: { baseLimitPaise: 1 },
    '-baseLimit': { baseLimitPaise: -1 },
  };
  const sortKey = sortMap[str(req.query.sort, 20)] || { 'employee.name': 1 };
  pipeline.push({ $facet: { rows: [{ $sort: sortKey }, { $skip: skip }, { $limit: limit }], total: [{ $count: 'n' }] } });
  const [out] = await PettyCashWallet.aggregate(pipeline);
  const total = out?.total?.[0]?.n || 0;
  res.json({
    success: true,
    data: (out?.rows || []).map((w) => walletOut(w, { employee: w.employee })),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

/** GET /petty-cash/admin/wallets/:employeeId — wallet + its transactions (paginated, filterable). */
exports.adminWalletDetail = handle(async (req, res) => {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  const employee = await companyEmployee(companyId, req.params.employeeId);
  const wallet = await svc.ensureWallet(companyId, employee._id);
  const filter = ledgerFilter(req.query, { companyId: oid(companyId), employeeId: employee._id });
  const { page, limit, skip } = pageOpts(req.query);
  const [rows, total, requests, returnRequests] = await Promise.all([
    PettyCashTransaction.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    PettyCashTransaction.countDocuments(filter),
    PettyCashRequest.find({ companyId, employeeId: employee._id }).sort({ createdAt: -1 }).limit(20).lean(),
    PettyCashReturnRequest.find({ companyId, employeeId: employee._id }).sort({ createdAt: -1 }).limit(20).lean(),
  ]);
  res.json({
    success: true,
    data: {
      wallet: walletOut(wallet.toObject(), { employee }),
      transactions: rows.map(txnOut),
      requests: requests.map(requestOut),
      returnRequests: returnRequests.map(returnRequestOut),
    },
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

/** POST /petty-cash/admin/wallets/:employeeId/enable { enabled } — D6 per-employee switch. */
exports.setEnabled = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  const employee = await companyEmployee(companyId, req.params.employeeId);
  const enabled = req.body?.enabled === true || req.body?.enabled === 'true';
  const { wallet } = await svc.setWalletEnabled(companyId, employee._id, enabled, req);
  await auditPetty(req, companyId, enabled ? 'PETTY_CASH_ENABLED' : 'PETTY_CASH_DISABLED',
    `Petty cash ${enabled ? 'enabled' : 'disabled'} for ${employee.name}.`,
    { employeeId: employee._id }, wallet._id);
  res.json({ success: true, data: walletOut(wallet, { employee }) });
});

/** POST /petty-cash/admin/wallets/:employeeId/advance-provider { isAdvanceProvider } — designate/remove Team Lead advance provider. */
exports.setAdvanceProvider = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  const employee = await companyEmployee(companyId, req.params.employeeId);
  const raw = req.body?.isAdvanceProvider !== undefined ? req.body.isAdvanceProvider : req.body?.enabled;
  const isAdvanceProvider = raw === true || raw === 'true';
  const { wallet } = await svc.setAdvanceProvider(companyId, employee._id, isAdvanceProvider, req);
  await auditPetty(
    req,
    companyId,
    isAdvanceProvider ? 'PETTY_CASH_ADVANCE_PROVIDER_ENABLED' : 'PETTY_CASH_ADVANCE_PROVIDER_DISABLED',
    `${employee.name} ${isAdvanceProvider ? 'designated as' : 'removed from'} Petty Cash Advance Provider (Team Lead).`,
    { employeeId: employee._id, isAdvanceProvider },
    wallet._id
  );
  res.json({ success: true, data: walletOut(wallet, { employee }) });
});

/** POST /petty-cash/admin/wallets/:employeeId/base-limit { baseLimit, reason? } — Accounts Admin / Super Admin only. */
exports.setBaseLimit = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  const employee = await companyEmployee(companyId, req.params.employeeId);
  const rawVal = req.body?.baseLimit !== undefined ? req.body.baseLimit : req.body?.amount;
  const n = Number(rawVal);
  if (rawVal === '' || rawVal === null || rawVal === undefined || !Number.isFinite(n) || n < 0) {
    throw new PettyCashError(422, 'Base Limit must be zero or a positive amount.');
  }
  if (Math.abs(n - Math.round(n)) > 1e-6) {
    throw new PettyCashError(422, 'Base Limit must be a whole number (no decimals).');
  }
  if (n > MAX_AMOUNT_RUPEES) {
    throw new PettyCashError(422, `Base Limit cannot exceed ₹${MAX_AMOUNT_RUPEES.toLocaleString('en-IN')}.`);
  }
  const baseLimitPaise = Math.round(n) * 100;
  const reason = str(req.body?.reason || req.body?.remarks, 500);
  const { wallet } = await svc.setBaseLimit({ companyId, employeeId: employee._id, baseLimitPaise, reason });
  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_BASE_LIMIT_UPDATED',
    `Base Limit updated to ₹${fromPaise(baseLimitPaise)} for ${employee.name}${reason ? ` (${reason})` : ''}.`,
    { employeeId: employee._id, baseLimit: fromPaise(baseLimitPaise), reason },
    wallet._id
  );
  res.json({ success: true, data: walletOut(wallet, { employee }) });
});

/** POST /petty-cash/admin/wallets/:employeeId/topup { amount, reason, reference?, remarks?, idempotencyKey } */
exports.topUp = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  const employee = await companyEmployee(companyId, req.params.employeeId);
  const amountPaise = parseAmount(req.body?.amount);
  const remarks = str(req.body?.remarks, 500);
  const reason = str(req.body?.reason || remarks, 120);
  if (!reason) throw new PettyCashError(422, 'Enter a remark for adding petty cash.');
  const idempotencyKey = idempotencyKeyFrom(req);
  const result = await svc.topUp({
    companyId, employeeId: employee._id, amountPaise, reason,
    reference: str(req.body?.reference, 100), remarks, idempotencyKey, req,
  });
  if (!result.duplicate) {
    await auditPetty(req, companyId, 'PETTY_CASH_TOPUP', `₹${fromPaise(amountPaise)} added to ${employee.name}'s petty cash (${reason}).`,
      { employeeId: employee._id, amount: fromPaise(amountPaise), baseLimitAfter: fromPaise(result.txn.baseLimitAfterPaise), balanceAfter: fromPaise(result.txn.balanceAfterPaise) }, result.txn._id);
  }
  res.status(result.duplicate ? 200 : 201).json({ success: true, duplicate: !!result.duplicate, data: txnOut(result.txn) });
});

/** POST /petty-cash/admin/wallets/:employeeId/adjust { direction: CR|DR, amount, reason, category?, isAllocationIncrease?, idempotencyKey } */
exports.adjust = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  const employee = await companyEmployee(companyId, req.params.employeeId);
  const direction = str(req.body?.direction, 2).toUpperCase();
  if (!['CR', 'DR'].includes(direction)) throw new PettyCashError(422, 'direction must be CR or DR.');
  const amountPaise = parseAmount(req.body?.amount);
  const reason = str(req.body?.reason, 500);
  if (reason.length < 5) throw new PettyCashError(422, 'A reason (at least 5 characters) is required for adjustments.');
  const category = str(req.body?.category, 40).toUpperCase();
  const isAllocationIncrease = req.body?.isAllocationIncrease === true || req.body?.isAllocationIncrease === 'true';
  const result = await svc.adjust({
    companyId,
    employeeId: employee._id,
    direction,
    amountPaise,
    reason,
    category,
    isAllocationIncrease,
    idempotencyKey: idempotencyKeyFrom(req),
    req,
  });
  if (!result.duplicate) {
    await auditPetty(req, companyId, 'PETTY_CASH_ADJUSTMENT', `${direction === 'CR' ? 'Credit' : 'Debit'} adjustment ₹${fromPaise(amountPaise)} on ${employee.name}: ${reason}`,
      { employeeId: employee._id, direction, category: result.txn.transactionCategory, amount: fromPaise(amountPaise) }, result.txn._id);
  }
  res.status(result.duplicate ? 200 : 201).json({ success: true, duplicate: !!result.duplicate, data: txnOut(result.txn) });
});

/** POST /petty-cash/admin/transactions/:id/reverse { reason } — Super Admin & Company Admin only */
exports.reverse = handle(async (req, res) => {
  requireReverseAdmin(req);
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Transaction not found.');
  const reason = str(req.body?.reason, 500);
  if (reason.length < 5) throw new PettyCashError(422, 'A reason (at least 5 characters) is required to reverse a transaction.');
  const result = await svc.reverseTransaction({ companyId, txnId: req.params.id, reason, req });
  await auditPetty(req, companyId, 'PETTY_CASH_REVERSAL', `Transaction ${req.params.id} reversed: ${reason}`, { reversalTxn: result.txn._id }, req.params.id);
  res.json({ success: true, data: txnOut(result.txn) });
});

/** GET /petty-cash/admin/transactions/:id */
exports.transactionDetail = handle(async (req, res) => {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Transaction not found.');
  const t = await PettyCashTransaction.findOne({ _id: req.params.id, companyId })
    .populate('employeeId', 'name employeeIdCode department').lean();
  if (!t) throw new PettyCashError(404, 'Transaction not found.');
  res.json({ success: true, data: { ...txnOut(t), employee: t.employeeId } });
});

/** GET /petty-cash/admin/requests?status=&providerType= */
exports.adminRequests = handle(async (req, res) => {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  const isSuperOrCoAdmin = canReverseLedger(req.user);
  const filter = { companyId };
  const status = str(req.query.status, 40).toUpperCase();
  const providerType = str(req.query.providerType, 20).toUpperCase();
  const { page, limit, skip } = pageOpts(req.query);

  if (!isSuperOrCoAdmin) {
    // Accounts Admin & HR Admin only see Company requests that have reached Accounts (never AWAITING RM, AWAITING DEPT. VP, or TEAM_LEAD requests).
    if (providerType === 'TEAM_LEAD' || ['PENDING_RM_APPROVAL', 'PENDING_VP_APPROVAL', 'AWAITING_EMPLOYEE_ACCEPTANCE'].includes(status)) {
      return res.json({ success: true, data: [], pagination: { page, limit, total: 0, pages: 0 } });
    }
    filter.providerType = { $in: ['COMPANY', null] };
    if (status && status !== 'ALL') {
      if (!REQUEST_STATUSES.includes(status)) throw new PettyCashError(422, 'Invalid request status.');
      filter.status = status;
    } else {
      filter.status = { $nin: ['PENDING_RM_APPROVAL', 'PENDING_VP_APPROVAL', 'AWAITING_EMPLOYEE_ACCEPTANCE'] };
    }
  } else {
    if (status && status !== 'ALL') {
      if (!REQUEST_STATUSES.includes(status)) throw new PettyCashError(422, 'Invalid request status.');
      filter.status = status;
    }
    if (providerType && providerType !== 'ALL') {
      if (!REQUEST_PROVIDER_TYPES.includes(providerType)) throw new PettyCashError(422, 'Invalid provider type.');
      filter.providerType = providerType === 'COMPANY' ? { $in: ['COMPANY', null] } : providerType;
    }
  }
  const [rows, total] = await Promise.all([
    PettyCashRequest.find(filter)
      .populate('employeeId', 'name employeeIdCode department designation')
      .populate('providerEmployeeId', 'name employeeIdCode department designation')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    PettyCashRequest.countDocuments(filter),
  ]);
  const walletMap = new Map((await PettyCashWallet.find({ companyId, employeeId: { $in: rows.map((r) => r.employeeId?._id).filter(Boolean) } }).lean())
    .map((w) => [String(w.employeeId), w]));
  res.json({
    success: true,
    data: rows.map((r) => {
      const w = walletMap.get(String(r.employeeId?._id));
      return {
        ...requestOut(r),
        employee: r.employeeId,
        walletBaseLimit: w ? fromPaise(w.baseLimitPaise) : 0,
        walletBalance: w ? fromPaise(w.balancePaise) : 0,
        walletEnabled: !!w?.enabled,
      };
    }),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

/** POST /petty-cash/admin/requests/:id/approve { approvedAmount?, remarks?, reference? } — PENDING -> FULFILLED and credits wallet directly. */
exports.approveRequest = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Request not found.');
  const existing = await PettyCashRequest.findOne({ _id: req.params.id, companyId }).lean();
  if (!existing) throw new PettyCashError(404, 'Request not found.');
  if (existing.providerType === 'TEAM_LEAD') {
    throw new PettyCashError(409, 'Team Lead advance requests are handled by the assigned Team Lead, not Accounts Admin.');
  }
  const approvedAmountPaise = req.body?.approvedAmount !== undefined && req.body?.approvedAmount !== ''
    ? parseAmount(req.body.approvedAmount, 'Approved amount')
    : existing.requestedAmountPaise;
  if (existing.status === 'PENDING_RM_APPROVAL') {
    throw new PettyCashError(409, 'This enhancement request is awaiting Reporting Manager approval.');
  }
  if (existing.status === 'PENDING_VP_APPROVAL') {
    throw new PettyCashError(409, 'This enhancement request is awaiting Departmental VP approval.');
  }
  const remarks = str(req.body?.remarks, 500);
  const credit = await svc.fulfilRequest({
    companyId, requestId: existing._id, approvedAmountPaise, remarks,
    reference: str(req.body?.reference, 100), req,
  });
  await auditPetty(req, companyId, 'PETTY_CASH_REQUEST_FULFILLED',
    `Top-up request fulfilled: ₹${fromPaise(credit.txn.amountPaise)} credited.`, { remarks, txnId: credit.txn._id }, existing._id);
  res.json({ success: true, data: requestOut(credit.request), credit: txnOut(credit.txn) });
});

/** POST /petty-cash/admin/requests/:id/reject { remarks } — PENDING -> REJECTED */
exports.rejectRequest = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Request not found.');
  const existing = await PettyCashRequest.findOne({ _id: req.params.id, companyId }).lean();
  if (!existing) throw new PettyCashError(404, 'Request not found.');
  if (existing.providerType === 'TEAM_LEAD') {
    throw new PettyCashError(409, 'Team Lead advance requests are handled by the assigned Team Lead, not Accounts Admin.');
  }
  if (existing.status === 'PENDING_RM_APPROVAL') {
    throw new PettyCashError(409, 'This enhancement request is awaiting Reporting Manager approval.');
  }
  if (existing.status === 'PENDING_VP_APPROVAL') {
    throw new PettyCashError(409, 'This enhancement request is awaiting Departmental VP approval.');
  }
  const remarks = str(req.body?.remarks, 500);
  if (remarks.length < 3) throw new PettyCashError(422, 'Please give a reason for rejecting the request.');
  const doc = await PettyCashRequest.findOneAndUpdate(
    { _id: existing._id, status: 'PENDING', providerType: { $ne: 'TEAM_LEAD' } },
    { $set: { status: 'REJECTED', reviewedBy: req.user._id, reviewedByName: req.user.name || '', reviewedAt: new Date(), remarks } },
    { new: true }
  ).lean();
  if (!doc) throw new PettyCashError(409, 'This request was already reviewed.');
  await auditPetty(req, companyId, 'PETTY_CASH_REQUEST_REJECTED', 'Top-up request rejected.', { remarks }, doc._id);
  res.json({ success: true, data: requestOut(doc) });
});

/** POST /petty-cash/admin/requests/:id/fulfil { reference? } — PENDING -> FULFILLED */
exports.fulfilRequest = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Request not found.');
  const result = await svc.fulfilRequest({ companyId, requestId: req.params.id, reference: str(req.body?.reference, 100), req });
  await auditPetty(req, companyId, 'PETTY_CASH_REQUEST_FULFILLED', `Top-up request credited: ₹${fromPaise(result.txn.amountPaise)}.`, { txnId: result.txn._id }, req.params.id);
  res.json({ success: true, data: requestOut(result.request), credit: txnOut(result.txn) });
});

// ─── Accounts Admin: Return Requests ────────────────────────────────────────

/** GET /petty-cash/admin/return-requests?status=&recipientType= */
exports.adminReturnRequests = handle(async (req, res) => {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  const filter = { companyId };
  const status = str(req.query.status, 20).toUpperCase();
  if (status && status !== 'ALL') {
    if (!RETURN_REQUEST_STATUSES.includes(status)) throw new PettyCashError(422, 'Invalid return request status.');
    filter.status = status === 'APPROVED' ? { $in: ['APPROVED', 'PROCESSED'] } : status;
  }
  const recipientType = str(req.query.recipientType, 20).toUpperCase();
  if (recipientType && recipientType !== 'ALL') {
    if (!REQUEST_PROVIDER_TYPES.includes(recipientType)) throw new PettyCashError(422, 'Invalid recipient type.');
    filter.recipientType = recipientType === 'COMPANY' ? { $in: ['COMPANY', null] } : recipientType;
  }
  const { page, limit, skip } = pageOpts(req.query);
  const [rows, total] = await Promise.all([
    PettyCashReturnRequest.find(filter)
      .populate('employeeId', 'name employeeIdCode department designation')
      .populate('recipientEmployeeId', 'name employeeIdCode department designation')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    PettyCashReturnRequest.countDocuments(filter),
  ]);
  const walletMap = new Map(
    (await PettyCashWallet.find({ companyId, employeeId: { $in: rows.map((r) => r.employeeId?._id).filter(Boolean) } }).lean())
      .map((w) => [String(w.employeeId), w])
  );
  res.json({
    success: true,
    data: rows.map((r) => {
      const w = walletMap.get(String(r.employeeId?._id));
      return {
        ...returnRequestOut(r),
        employee: r.employeeId,
        walletBaseLimit: w ? fromPaise(w.baseLimitPaise) : 0,
        walletBalance: w ? fromPaise(w.balancePaise) : 0,
        walletEnabled: !!w?.enabled,
      };
    }),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

/** GET /petty-cash/admin/return-requests/:id */
exports.adminReturnRequestDetail = handle(async (req, res) => {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Return request not found.');
  const r = await PettyCashReturnRequest.findOne({ _id: req.params.id, companyId })
    .populate('employeeId', 'name employeeIdCode department designation')
    .populate('recipientEmployeeId', 'name employeeIdCode department designation')
    .lean();
  if (!r) throw new PettyCashError(404, 'Return request not found.');
  const w = r.employeeId?._id
    ? await PettyCashWallet.findOne({ companyId, employeeId: r.employeeId._id }).lean()
    : null;
  res.json({
    success: true,
    data: {
      ...returnRequestOut(r),
      employee: r.employeeId,
      walletBaseLimit: w ? fromPaise(w.baseLimitPaise) : 0,
      walletBalance: w ? fromPaise(w.balancePaise) : 0,
      walletEnabled: !!w?.enabled,
    },
  });
});

/** POST /petty-cash/admin/return-requests/:id/approve { approvedAmount?, remarks } */
exports.approveReturnRequest = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Return request not found.');
  const existing = await PettyCashReturnRequest.findOne({ _id: req.params.id, companyId }).lean();
  if (!existing) throw new PettyCashError(404, 'Return request not found.');
  const approvedAmountPaise = req.body?.approvedAmount !== undefined && req.body?.approvedAmount !== ''
    ? parseAmount(req.body.approvedAmount, 'Approved return amount')
    : existing.requestedAmountPaise;
  const reviewRemarks = str(req.body?.remarks || req.body?.reviewRemarks || req.body?.reason, 500);
  if (reviewRemarks.length < 3) {
    throw new PettyCashError(422, 'Please provide a remark for approving the return request (at least 3 characters).');
  }
  const reference = str(req.body?.reference, 100);

  const result = await svc.approveReturnRequest({
    companyId,
    returnRequestId: existing._id,
    approvedAmountPaise,
    reviewRemarks,
    reference,
    req,
  });
  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_RETURN_APPROVED',
    `Petty cash return approved: ₹${fromPaise(approvedAmountPaise)} deducted from Balance (Base Limit unchanged).`,
    { reviewRemarks, txnId: result.txn?._id },
    existing._id
  );
  res.json({
    success: true,
    data: returnRequestOut(result.returnRequest),
    transaction: result.txn ? txnOut(result.txn) : null,
  });
});

/** POST /petty-cash/admin/return-requests/:id/reject { remarks } */
exports.rejectReturnRequest = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Return request not found.');
  const reviewRemarks = str(req.body?.remarks || req.body?.reviewRemarks || req.body?.reason, 500);
  const result = await svc.rejectReturnRequest({
    companyId,
    returnRequestId: req.params.id,
    reviewRemarks,
    req,
  });
  await auditPetty(req, companyId, 'PETTY_CASH_RETURN_REJECTED', 'Petty cash return request rejected.', { reviewRemarks }, req.params.id);
  res.json({ success: true, data: returnRequestOut(result.returnRequest) });
});

async function reportQuery(req) {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  const base = { companyId: oid(companyId) };
  if (req.query.employeeId) {
    if (!isOid(req.query.employeeId)) throw new PettyCashError(422, 'Invalid employee.');
    base.employeeId = oid(req.query.employeeId);
  }
  if (req.query.claimLinked === 'true') base.claimId = { $ne: null };
  return { companyId, filter: ledgerFilter(req.query, base) };
}

/** GET /petty-cash/admin/reports — ledger rows + totals by type / source for the filters. */
exports.reports = handle(async (req, res) => {
  const { filter } = await reportQuery(req);
  const { page, limit, skip } = pageOpts(req.query, 200);
  const [rows, total, byType] = await Promise.all([
    PettyCashTransaction.find(filter).populate('employeeId', 'name employeeIdCode department').sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    PettyCashTransaction.countDocuments(filter),
    PettyCashTransaction.aggregate([
      { $match: filter },
      { $group: { _id: { source: '$source', direction: '$direction' }, amount: { $sum: '$amountPaise' }, count: { $sum: 1 } } },
    ]),
  ]);
  let credit = 0; let debit = 0;
  const bySource = byType.map((g) => {
    if (g._id.direction === 'CR') credit += g.amount; else debit += g.amount;
    return { source: g._id.source, direction: g._id.direction, amount: fromPaise(g.amount), count: g.count };
  });
  res.json({
    success: true,
    data: rows.map((t) => ({ ...txnOut(t), employee: t.employeeId })),
    totals: { credit: fromPaise(credit), debit: fromPaise(debit), net: fromPaise(credit - debit), bySource },
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; // CSV injection guard
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** GET /petty-cash/admin/reports/export — CSV of the filtered ledger (max 20,000 rows). */
exports.exportReport = handle(async (req, res) => {
  const { filter } = await reportQuery(req);
  const rows = await PettyCashTransaction.find(filter).populate('employeeId', 'name employeeIdCode department').sort({ createdAt: -1, _id: -1 }).limit(20000).lean();
  const header = ['Date', 'Employee', 'Employee ID', 'Department', 'Type', 'Source', 'Category', 'Direction', 'Amount', 'Base Limit Before', 'Base Limit After', 'Balance Before', 'Balance After', 'Claim No', 'Payment Ref', 'Description', 'Performed By'];
  const lines = rows.map((t) => [
    new Date(t.createdAt).toISOString(), t.employeeId?.name, t.employeeId?.employeeIdCode, t.employeeId?.department,
    t.type, t.source, t.transactionCategory || svc.deriveTransactionCategory(t, t.baseLimitBeforePaise || 0, 0), t.direction,
    fromPaise(t.amountPaise).toFixed(2),
    fromPaise(t.baseLimitBeforePaise).toFixed(2), fromPaise(t.baseLimitAfterPaise).toFixed(2),
    fromPaise(t.balanceBeforePaise).toFixed(2), fromPaise(t.balanceAfterPaise).toFixed(2),
    t.claimNumber, t.paymentReference, formatTxnDescription(t), t.performedByName,
  ].map(csvCell).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="petty-cash-ledger-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`\uFEFF${[header.join(','), ...lines].join('\n')}`);
});

const sanitizeFilenamePart = (s) => String(s || 'employee')
  .replace(/[^a-zA-Z0-9_-]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 40) || 'employee';

async function queryFilteredAdminWallets(companyId, query = {}) {
  const match = { companyId: oid(companyId) };
  const bal = str(query.balance, 10).toLowerCase();
  if (bal === 'negative') match.balancePaise = { $lt: 0 };
  else if (bal === 'positive') match.balancePaise = { $gt: 0 };
  else if (bal === 'zero') match.balancePaise = 0;
  if (query.enabled === 'true') match.enabled = true;
  if (query.enabled === 'false') match.enabled = false;
  if (query.advanceProvider === 'true') match.isAdvanceProvider = true;
  if (query.advanceProvider === 'false') match.isAdvanceProvider = { $ne: true };

  const pipeline = [
    { $match: match },
    {
      $lookup: {
        from: User.collection.name,
        localField: 'employeeId',
        foreignField: '_id',
        as: 'employee',
        pipeline: [
          { $match: svc.ACTIVE_EMPLOYEE_FILTER },
          { $project: { name: 1, employeeIdCode: 1, department: 1, designation: 1, status: 1 } },
        ],
      },
    },
    { $unwind: '$employee' },
  ];
  const search = str(query.search, 100);
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: 'i' };
    pipeline.push({ $match: { $or: [{ 'employee.name': rx }, { 'employee.employeeIdCode': rx }, { 'employee.department': rx }] } });
  }
  const sortMap = {
    balance: { balancePaise: 1 },
    '-balance': { balancePaise: -1 },
    baseLimit: { baseLimitPaise: 1 },
    '-baseLimit': { baseLimitPaise: -1 },
  };
  const sortKey = sortMap[str(query.sort, 20)] || { 'employee.name': 1 };
  pipeline.push({ $sort: sortKey });
  return PettyCashWallet.aggregate(pipeline);
}

/** GET /petty-cash/admin/wallets/export-excel — Petty Cash Dashboard Excel (without Allocations & Returns columns). */
exports.exportDashboardExcel = handle(async (req, res) => {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  await svc.ensureCompanyWallets(companyId);

  const [rows, companyDoc] = await Promise.all([
    queryFilteredAdminWallets(companyId, req.query),
    Company.findById(companyId).select('name').lean().catch(() => null),
  ]);

  const wallets = rows.map((w) => walletOut(w, { employee: w.employee }));
  let totalBaseLimit = 0;
  let totalBalance = 0;
  let totalPositive = 0;
  let totalNegative = 0;
  for (const w of wallets) {
    totalBaseLimit += Number(w.baseLimit) || 0;
    totalBalance += Number(w.balance) || 0;
    if ((Number(w.balance) || 0) > 0) totalPositive += Number(w.balance);
    if ((Number(w.balance) || 0) < 0) totalNegative += Number(w.balance);
  }

  const wb = await excelSvc.buildDashboardWorkbook({
    companyName: companyDoc?.name || '',
    summary: { totalBaseLimit, totalBalance, totalPositive, totalNegative },
    wallets,
  });

  const buffer = await wb.xlsx.writeBuffer();
  const dateTag = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="petty-cash-dashboard-${dateTag}.xlsx"`);
  res.send(Buffer.from(buffer));
});

/**
 * GET /petty-cash/admin/ledgers/export-excel?employeeId=&search=&balance=&enabled=
 * Exports either one employee's ledger or all matching employees' ledgers in the exact spreadsheet format
 * (Sr No, Customer, From, To, No of Days, Claim date, Within, Claim amt, Rejection, Approved, Paid Amt, Diff, Pmt Date, Balance).
 */
exports.exportEmployeeLedgersExcel = handle(async (req, res) => {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  await svc.ensureCompanyWallets(companyId);

  let targetWallets = [];
  let singleEmployeeName = null;

  if (req.query.employeeId) {
    const emp = await companyEmployee(companyId, req.query.employeeId);
    const wallet = await svc.ensureWallet(companyId, emp._id);
    singleEmployeeName = emp.name || 'employee';
    targetWallets = [{
      ...(wallet?.toObject ? wallet.toObject() : wallet),
      employee: {
        _id: emp._id,
        name: emp.name,
        employeeIdCode: emp.employeeIdCode || '',
        department: emp.department || '',
        designation: emp.designation || '',
      },
    }];
  } else {
    const allMatching = await queryFilteredAdminWallets(companyId, req.query);
    const hasExplicitFilter = Boolean(str(req.query.search, 100) || str(req.query.balance, 10) || req.query.enabled === 'true' || req.query.enabled === 'false');
    if (hasExplicitFilter) {
      targetWallets = allMatching;
    } else {
      const claimTxnEmpIds = new Set(
        (await PettyCashTransaction.distinct('employeeId', { companyId: oid(companyId), claimId: { $ne: null } })).map((id) => String(id))
      );
      const activeOnly = allMatching.filter((w) => (
        w.enabled
        || claimTxnEmpIds.has(String(w.employeeId))
      ));
      targetWallets = activeOnly.length > 0 ? activeOnly : allMatching;
    }
  }

  const empOids = targetWallets.map((w) => oid(w.employeeId || w.employee?._id)).filter(Boolean);
  const txns = empOids.length > 0
    ? await PettyCashTransaction.find({ companyId: oid(companyId), employeeId: { $in: empOids }, claimId: { $ne: null } })
      .sort({ createdAt: 1, _id: 1 })
      .lean()
    : [];

  const claimIdSet = new Set();
  const txnsByEmp = new Map();
  for (const t of txns) {
    const eid = String(t.employeeId);
    if (!txnsByEmp.has(eid)) txnsByEmp.set(eid, []);
    txnsByEmp.get(eid).push(t);
    if (t.claimId) claimIdSet.add(String(t.claimId));
  }

  const claimsById = new Map();
  if (claimIdSet.size > 0) {
    const claims = await ExpenseClaim.find({ _id: { $in: Array.from(claimIdSet).map(oid) } })
      .select('claimNumber claimType claimMode status trip fromDate toDate claimDate submittedAt createdAt grandRequested grandAllowed grandExcess payableAmount paidAmount disbursedAt disbursement employeeClaims.items.customerName employeeClaims.items.expenseDate entries')
      .lean();
    for (const c of claims) claimsById.set(String(c._id), c);
  }

  const employeesData = targetWallets.map((w) => {
    const eid = String(w.employeeId || w.employee?._id);
    const empTxns = txnsByEmp.get(eid) || [];
    const openingBalance = fromPaise(w.baseLimitPaise);
    const rows = excelSvc.buildEmployeeLedgerRows({
      transactions: empTxns,
      claimsById,
      openingBalance,
    });
    return {
      employee: w.employee,
      openingBalance,
      walletBalance: fromPaise(w.balancePaise),
      rows,
    };
  });

  const wb = await excelSvc.buildEmployeeLedgersWorkbook({ employeesData });
  const buffer = await wb.xlsx.writeBuffer();
  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = singleEmployeeName
    ? `petty-cash-ledger-${sanitizeFilenamePart(singleEmployeeName)}-${dateTag}.xlsx`
    : `all-employee-petty-cash-ledgers-${dateTag}.xlsx`;

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(Buffer.from(buffer));
});

// ═══ Enhanced Petty Cash Return, Defer Approvals & Daily Penalty ════════════

/** GET /petty-cash/enhanced — Employee's enhanced petty cash summary, credits, deadlines, penalties & return history. */
exports.myEnhancedSummary = handle(async (req, res) => {
  const companyId = companyOf(req);
  const data = await enhancedSvc.getEmployeeEnhancedSummary(companyId, req.user._id);
  res.json({ success: true, data });
});

/** GET /petty-cash/defer-requests/approvals?status=PENDING|DECIDED — Reporting Manager queue (Other Approvals). */
exports.reportingManagerDeferRequests = handle(async (req, res) => {
  const companyId = companyOf(req);
  const decided = str(req.query.status || 'PENDING', 20).toUpperCase() === 'DECIDED';
  const base = {
    companyId: oid(companyId),
    reportingManagerId: oid(req.user._id),
  };
  const filter = decided
    ? { ...base, status: { $in: ['APPROVED', 'REJECTED'] } }
    : { ...base, status: 'PENDING' };

  const [rows, pendingCount] = await Promise.all([
    EnhancedPettyCashDeferRequest.find(filter)
      .populate('employeeId', 'name employeeIdCode department designation')
      .populate('reportingManagerId', 'name employeeIdCode')
      .sort(decided ? { decidedAt: -1, updatedAt: -1 } : { createdAt: 1 })
      .limit(decided ? 100 : 200)
      .lean(),
    EnhancedPettyCashDeferRequest.countDocuments({ ...base, status: 'PENDING' }),
  ]);

  res.json({
    success: true,
    data: rows.map(enhancedSvc.serializeDeferRequest),
    pendingCount,
  });
});

/** POST /petty-cash/defer-requests/:id/approve { remarks? } — Reporting Manager approves Defer request. */
exports.approveDeferRequest = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Defer request not found.');
  const remarks = str(req.body?.remarks || req.body?.reason, 500);
  const result = await enhancedSvc.decideDeferRequest({
    companyId,
    deferRequestId: req.params.id,
    approverUser: req.user,
    action: 'APPROVE',
    remarks,
    req,
  });
  res.json({
    success: true,
    data: enhancedSvc.serializeDeferRequest(result.deferRequest),
    credit: enhancedSvc.serializeCredit(result.credit),
  });
});

/** POST /petty-cash/defer-requests/:id/reject { remarks } — Reporting Manager rejects Defer request (starts 2-day deadline). */
exports.rejectDeferRequest = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Defer request not found.');
  const remarks = str(req.body?.remarks || req.body?.reason, 500);
  const result = await enhancedSvc.decideDeferRequest({
    companyId,
    deferRequestId: req.params.id,
    approverUser: req.user,
    action: 'REJECT',
    remarks,
    req,
  });
  res.json({
    success: true,
    data: enhancedSvc.serializeDeferRequest(result.deferRequest),
    credit: enhancedSvc.serializeCredit(result.credit),
  });
});

/** GET /petty-cash/admin/enhanced?status=&search= — Accounts Admin Enhanced Petty Cash & Penalty dashboard. */
exports.adminEnhancedOverview = handle(async (req, res) => {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  const cid = oid(companyId);
  const statusFilter = str(req.query.status || 'ALL', 40).toUpperCase();
  const search = str(req.query.search, 80).toLowerCase();

  const [allCredits, allDefers, allEnhancedReturns] = await Promise.all([
    EnhancedPettyCashCredit.find({ companyId: cid, sourceType: 'COMPANY_REQUEST', status: { $ne: 'REVERSED' } })
      .populate('employeeId', 'name employeeIdCode department designation')
      .populate('activeReturnRequestId')
      .populate('activeDeferRequestId')
      .sort({ creditedAt: -1 })
      .lean(),
    EnhancedPettyCashDeferRequest.find({ companyId: cid })
      .populate('employeeId', 'name employeeIdCode department designation')
      .populate('reportingManagerId', 'name employeeIdCode')
      .sort({ decidedAt: -1, createdAt: -1 })
      .limit(200)
      .lean(),
    PettyCashReturnRequest.find({ companyId: cid, isEnhancedReturn: true })
      .populate('employeeId', 'name employeeIdCode department designation')
      .populate('enhancedCreditId')
      .sort({ reviewedAt: -1, createdAt: -1 })
      .limit(200)
      .lean(),
  ]);
  const approvedDefers = allDefers.filter((d) => d.status === 'APPROVED');
  const pendingReturns = allEnhancedReturns.filter((r) => r.status === 'PENDING' && !r.transactionId);

  const now = Date.now();
  let totalEnhancedReceivedPaise = 0;
  let totalEnhancedOutstandingPaise = 0;
  let totalEnhancedReturnedPaise = 0;
  let totalPenaltyPaise = 0;
  let totalPenaltyPaidPaise = 0;
  let totalReturnableWithPenaltyPaise = 0;
  let outstandingCount = 0;
  let deferredCount = 0;
  let pendingReturnCount = 0;
  let overdueCount = 0;
  let returnedCount = 0;

  const walletMap = new Map(
    (await PettyCashWallet.find({ companyId: cid, employeeId: { $in: allCredits.map((c) => c.employeeId?._id).filter(Boolean) } }).lean())
      .map((w) => [String(w.employeeId), w])
  );

  const enriched = allCredits.map((c) => {
    totalEnhancedReceivedPaise += c.creditedAmountPaise || 0;
    totalEnhancedReturnedPaise += c.returnedAmountPaise || 0;
    totalPenaltyPaidPaise += c.penaltyPaidPaise || 0;
    if (c.status !== 'RETURNED' && c.status !== 'REVERSED') {
      totalEnhancedOutstandingPaise += c.outstandingAmountPaise || 0;
      totalPenaltyPaise += enhancedSvc.getUnpaidPenaltyPaise(c);
      totalReturnableWithPenaltyPaise += enhancedSvc.getEnhancedReturnTotalPaise(c);
    }
    const isOverdue = c.status === 'RETURN_DUE' && c.returnDeadlineAt && new Date(c.returnDeadlineAt).getTime() < now;
    if (c.status === 'RETURNED') returnedCount++;
    else outstandingCount++;
    if (c.status === 'DEFERRED' || c.status === 'DEFER_PENDING_RM') deferredCount++;
    if (c.status === 'RETURN_REQUEST_PENDING_ACCOUNTS') pendingReturnCount++;
    if (isOverdue) overdueCount++;

    const w = walletMap.get(String(c.employeeId?._id));
    return {
      ...enhancedSvc.serializeCredit(c),
      isOverdue,
      walletBaseLimit: w ? fromPaise(w.baseLimitPaise) : 0,
      walletBalance: w ? fromPaise(w.balancePaise) : 0,
      activeReturnRequest: c.activeReturnRequestId && typeof c.activeReturnRequestId === 'object' && c.activeReturnRequestId._id
        ? returnRequestOut(c.activeReturnRequestId)
        : null,
      activeDeferRequest: c.activeDeferRequestId && typeof c.activeDeferRequestId === 'object' && c.activeDeferRequestId._id
        ? enhancedSvc.serializeDeferRequest(c.activeDeferRequestId)
        : null,
    };
  });

  const filtered = enriched.filter((c) => {
    if (statusFilter === 'OUTSTANDING' && c.status === 'RETURNED') return false;
    else if (statusFilter === 'OVERDUE' && !c.isOverdue) return false;
    else if (statusFilter === 'DEFERRED' && c.status !== 'DEFERRED' && c.status !== 'DEFER_PENDING_RM') return false;
    else if (statusFilter === 'PENDING_RETURN' && c.status !== 'RETURN_REQUEST_PENDING_ACCOUNTS') return false;
    else if (statusFilter === 'RETURNED' && c.status !== 'RETURNED') return false;
    else if (
      statusFilter !== 'ALL' &&
      !['OUTSTANDING', 'OVERDUE', 'DEFERRED', 'PENDING_RETURN', 'RETURNED'].includes(statusFilter) &&
      c.status !== statusFilter
    ) {
      return false;
    }
    if (search) {
      const hay = `${c.employee?.name || ''} ${c.employee?.employeeIdCode || ''} ${c.employee?.department || ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  res.json({
    success: true,
    summary: {
      totalEnhancedReceived: fromPaise(totalEnhancedReceivedPaise),
      totalEnhancedOutstanding: fromPaise(totalEnhancedOutstandingPaise),
      totalEnhancedReturned: fromPaise(totalEnhancedReturnedPaise),
      totalPenalty: fromPaise(totalPenaltyPaise),
      totalPenaltyPaid: fromPaise(totalPenaltyPaidPaise),
      totalReturnableWithPenalty: fromPaise(totalReturnableWithPenaltyPaise),
      totalCount: allCredits.length,
      outstandingCount,
      deferredCount,
      pendingReturnCount,
      overdueCount,
      returnedCount,
      approvedDeferCount: approvedDefers.length,
    },
    credits: filtered,
    approvedDefers: approvedDefers.map(enhancedSvc.serializeDeferRequest),
    deferRequests: allDefers.map(enhancedSvc.serializeDeferRequest),
    pendingReturns: pendingReturns.map((r) => ({
      ...returnRequestOut(r),
      employee: r.employeeId,
      enhancedCredit: r.enhancedCreditId && typeof r.enhancedCreditId === 'object' ? enhancedSvc.serializeCredit(r.enhancedCreditId) : null,
    })),
    returnRequests: allEnhancedReturns.map((r) => ({
      ...returnRequestOut(r),
      employee: r.employeeId,
      enhancedCredit: r.enhancedCreditId && typeof r.enhancedCreditId === 'object' ? enhancedSvc.serializeCredit(r.enhancedCreditId) : null,
    })),
  });
});

/** GET /petty-cash/admin/enhanced/:employeeId/history — Employee-wise return, defer & penalty history for Accounts Admin. */
exports.adminEmployeeEnhancedHistory = handle(async (req, res) => {
  requirePettyCashViewer(req);
  const companyId = companyOf(req);
  const employee = await companyEmployee(companyId, req.params.employeeId);
  const data = await enhancedSvc.getEmployeeEnhancedSummary(companyId, employee._id);
  res.json({ success: true, employee, data });
});

/** POST /petty-cash/admin/enhanced/:creditId/confirm-return { remarks, reference? } — Confirm receipt of enhanced petty cash return. */
exports.adminConfirmEnhancedReturn = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  if (!isOid(req.params.creditId)) throw new PettyCashError(404, 'Enhanced petty cash record not found.');
  const remarks = str(req.body?.remarks || req.body?.reviewRemarks, 500);
  const reference = str(req.body?.reference, 100);
  const result = await svc.confirmEnhancedReturn({
    companyId,
    enhancedCreditId: req.params.creditId,
    remarks,
    reference,
    req,
  });
  await auditPetty(
    req,
    companyId,
    'ENHANCED_PETTY_CASH_RETURN_CONFIRMED',
    `Enhanced petty cash return confirmed: ₹${fromPaise(result.txn?.amountPaise || 0)} deducted from Balance (Base Limit unchanged).`,
    { remarks, reference, txnId: result.txn?._id, enhancedCreditId: req.params.creditId },
    req.params.creditId
  );
  res.json({
    success: true,
    data: result.enhancedCredit ? enhancedSvc.serializeCredit(result.enhancedCredit) : null,
    transaction: result.txn ? txnOut(result.txn) : null,
  });
});

/** POST /petty-cash/admin/enhanced/run-penalties — Run idempotent daily penalty cycle for this company. */
exports.adminRunPenalties = handle(async (req, res) => {
  requireAccounts(req);
  const companyId = companyOf(req);
  const summary = await enhancedSvc.runDailyPenaltyCycle({
    now: new Date(),
    companyId,
    io: req.app?.get?.('io') || null,
  });
  res.json({ success: true, data: summary });
});

// ═══ Company Enhancement 2-Level Approvals (1. Reporting Manager -> 2. Dept. VP) ═══

/** GET /petty-cash/enhancement-approvals?status=PENDING|DECIDED — Mobile Other Approvals queue for RM & Dept. VP. */
exports.enhancementApprovals = handle(async (req, res) => {
  const companyId = companyOf(req);
  const cid = oid(companyId);
  const uid = oid(req.user._id);
  const decided = str(req.query.status || 'PENDING', 20).toUpperCase() === 'DECIDED';

  const pendingFilter = {
    companyId: cid,
    providerType: { $ne: 'TEAM_LEAD' },
    $or: [
      { status: 'PENDING_RM_APPROVAL', 'rmApproval.approver': uid },
      { status: 'PENDING_VP_APPROVAL', 'vpApproval.approver': uid, 'vpApproval.approvers.0': { $exists: false } },
      { status: 'PENDING_VP_APPROVAL', 'vpApproval.approvers': { $elemMatch: { approver: uid, status: 'PENDING' } } },
    ],
  };

  const filter = decided
    ? {
        companyId: cid,
        providerType: { $ne: 'TEAM_LEAD' },
        $or: [
          { 'rmApproval.decidedBy': uid, 'rmApproval.status': { $in: ['APPROVED', 'REJECTED'] } },
          {
            'vpApproval.decidedBy': uid,
            'vpApproval.approvers.0': { $exists: false },
            'vpApproval.status': { $in: ['APPROVED', 'REJECTED'] },
          },
          {
            'vpApproval.approvers': { $elemMatch: { approver: uid, status: { $in: ['APPROVED', 'REJECTED'] } } },
          },
        ],
      }
    : pendingFilter;

  const [rows, pendingCount] = await Promise.all([
    PettyCashRequest.find(filter)
      .populate('employeeId', 'name employeeIdCode department designation')
      .sort(decided ? { updatedAt: -1 } : { createdAt: 1 })
      .limit(decided ? 100 : 200)
      .lean(),
    PettyCashRequest.countDocuments(pendingFilter),
  ]);

  const uidStr = String(uid);
  res.json({
    success: true,
    data: rows.map((r) => {
      const myVpSlot = Array.isArray(r.vpApproval?.approvers)
        ? r.vpApproval.approvers.find((s) => String(s?.approver?._id || s?.approver || '') === uidStr)
        : null;
      const myApprovalStage = r.sameRmAndVp
        ? 'RM_AND_VP'
        : (r.status === 'PENDING_VP_APPROVAL'
          || (decided && (String(r.vpApproval?.decidedBy) === uidStr || (myVpSlot && ['APPROVED', 'REJECTED'].includes(String(myVpSlot.status || '').toUpperCase()))))
          ? 'VP'
          : 'RM');
      return {
        ...requestOut(r),
        employee: r.employeeId,
        myApprovalStage,
      };
    }),
    pendingCount,
  });
});

/** POST /petty-cash/enhancement-approvals/:id/approve { remarks? } */
exports.approveEnhancementStep = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Enhancement request not found.');
  const remarks = str(req.body?.remarks || req.body?.reason, 500);
  const result = await svc.decideEnhancementApproval({
    companyId,
    requestId: req.params.id,
    approverUser: req.user,
    action: 'APPROVE',
    remarks,
    req,
  });
  await auditPetty(
    req,
    companyId,
    result.stage === 'RM' ? 'PETTY_CASH_ENHANCEMENT_RM_APPROVED' : 'PETTY_CASH_ENHANCEMENT_VP_APPROVED',
    `Enhancement request approved at ${result.request.sameRmAndVp ? 'Reporting Manager & Dept. VP' : (result.stage === 'RM' ? 'Reporting Manager' : 'Dept. VP')} stage -> ${result.nextStatus}.`,
    { stage: result.stage, nextStatus: result.nextStatus, sameRmAndVp: !!result.request.sameRmAndVp, remarks },
    req.params.id
  );
  res.json({ success: true, data: requestOut(result.request), stage: result.stage, nextStatus: result.nextStatus });
});

/** POST /petty-cash/enhancement-approvals/:id/reject { remarks } */
exports.rejectEnhancementStep = handle(async (req, res) => {
  const companyId = companyOf(req);
  if (!isOid(req.params.id)) throw new PettyCashError(404, 'Enhancement request not found.');
  const remarks = str(req.body?.remarks || req.body?.reason, 500);
  const result = await svc.decideEnhancementApproval({
    companyId,
    requestId: req.params.id,
    approverUser: req.user,
    action: 'REJECT',
    remarks,
    req,
  });
  await auditPetty(
    req,
    companyId,
    result.stage === 'RM' ? 'PETTY_CASH_ENHANCEMENT_RM_REJECTED' : 'PETTY_CASH_ENHANCEMENT_VP_REJECTED',
    `Enhancement request rejected at ${result.stage === 'RM' ? 'Reporting Manager' : 'Dept. VP'} stage: ${remarks}`,
    { stage: result.stage, remarks },
    req.params.id
  );
  res.json({ success: true, data: requestOut(result.request), stage: result.stage, nextStatus: result.nextStatus });
});

/** GET /petty-cash/admin/settings — Dynamic approval toggles, daily penalty %, and concession grace days (Super Admin & Company Admin only). */
exports.getPettyCashSettings = handle(async (req, res) => {
  requireSuperOrCompanyAdmin(req);
  const companyId = companyOf(req);
  const data = await svc.getPettyCashConfig(companyId);
  res.json({ success: true, data });
});

/** PUT /petty-cash/admin/settings — Update dynamic Petty Cash rules (Super Admin & Company Admin only). */
exports.updatePettyCashSettings = handle(async (req, res) => {
  requireSuperOrCompanyAdmin(req);
  const companyId = companyOf(req);
  const data = await svc.updatePettyCashConfig({
    companyId,
    requireRmApproval: req.body?.requireRmApproval,
    requireVpApproval: req.body?.requireVpApproval,
    penaltyRatePercent: req.body?.penaltyRatePercent,
    gracePeriodDays: req.body?.gracePeriodDays,
    req,
  });
  await auditPetty(
    req,
    companyId,
    'PETTY_CASH_SETTINGS_UPDATED',
    `Petty cash rules updated: RM Approval=${data.requireRmApproval ? 'ON' : 'OFF'}, Dept. VP Approval=${data.requireVpApproval ? 'ON' : 'OFF'}, Daily Penalty=${data.penaltyRatePercent}%, Concession=${data.gracePeriodDays} day(s).`,
    data
  );
  res.json({ success: true, data });
});

exports._internal = { parseAmount, ledgerFilter, txnOut, walletOut, returnRequestOut };

