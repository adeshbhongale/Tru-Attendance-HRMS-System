const mongoose = require('mongoose');
const User = require('../../../../models/User');
const { getISTDateComponents } = require('../../../../utils/timezone');
const {
  PettyCashWallet,
  PettyCashReturnRequest,
  PettyCashConfig,
} = require('../models/PettyCash');
const {
  EnhancedPettyCashCredit,
  EnhancedPettyCashDeferRequest,
  EnhancedPettyCashPenalty,
} = require('../models/EnhancedPettyCash');
const approvers = require('./approverService');
const access = require('./expenseAccess');
const claimNotifications = require('./claimNotifications');

const oid = (v) => new mongoose.Types.ObjectId(String(v?._id || v));
const fromPaise = (p) => Math.round(Number(p || 0)) / 100;
const rupee = (p) => {
  const v = Math.round(fromPaise(p));
  return `${v < 0 ? '-₹' : '₹'}${Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
};

const RETURN_WINDOW_MS = 2 * 24 * 60 * 60 * 1000; // Exact 2 days (48 hours)
const APPROACHING_WINDOW_MS = 24 * 60 * 60 * 1000; // Within 24h before deadline
const DAILY_PENALTY_RATE_PERCENT = 10;
const DECISION_REQUIRED_STATUSES = ['AWAITING_LODGING_DECISION', 'DEFERRED'];

function getUnpaidPenaltyPaise(credit) {
  if (!credit) return 0;
  return Math.max(0, (Number(credit.totalPenaltyPaise) || 0) - (Number(credit.penaltyPaidPaise) || 0));
}

function getEnhancedReturnTotalPaise(credit) {
  if (!credit) return 0;
  return Math.max(0, (Number(credit.outstandingAmountPaise) || 0) + getUnpaidPenaltyPaise(credit));
}

function istDateKey(date = new Date()) {
  const ist = getISTDateComponents(date instanceof Date ? date : new Date(date));
  return `${ist.year}-${String(ist.month + 1).padStart(2, '0')}-${String(ist.date).padStart(2, '0')}`;
}

function addDaysExact(date, days = 2) {
  const base = date instanceof Date ? date : new Date(date);
  return new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
}

/** Find active Accounts / Finance admins for a company (recipients for Accounts notifications). */
async function getCompanyAccountsAdminIds(companyId) {
  if (!companyId) return [];
  const cid = oid(companyId);
  const users = await User.find({
    $or: [{ companyId: cid }, { company: cid }],
    status: { $nin: ['INACTIVE', 'inactive', 'DISABLED', 'disabled', 'TERMINATED', 'terminated', 'SUSPENDED', 'suspended', 'LOCKED', 'locked'] },
    $and: [
      {
        $or: [
          { role: { $in: ['accounts', 'account_admin', 'accounts_admin', 'finance', 'finance_admin', 'dept:finance_admin', 'accountant'] } },
          { roleCode: { $in: ['TCACC1', 'TCACC2', 'ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN'] } },
          { departmentAdminType: { $in: ['accounts', 'account', 'finance'] } },
          { adminType: { $in: ['accounts', 'account', 'finance'] } },
        ],
      },
    ],
  }).select('_id').lean();
  return users.map((u) => u._id);
}

/** Resolve an employee's Reporting Manager for Defer approvals (falls back to user.reportsTo / user.approver). */
async function resolveReportingManagerForDefer(employeeUserOrId, companyId) {
  let emp = employeeUserOrId;
  if (!emp || typeof emp !== 'object' || (!emp.reportsTo && !emp.approver && !emp.levelRef)) {
    emp = await User.findById(oid(employeeUserOrId)).populate('levelRef').lean();
  }
  if (!emp) return null;

  // 1. Direct reportsTo / approver field on user
  const directId = emp.reportsTo?._id || emp.reportsTo || emp.approver?._id || emp.approver || null;
  if (directId && String(directId) !== String(emp._id)) {
    const directMgr = await User.findById(directId).select('_id name employeeIdCode department designation status').lean();
    if (directMgr && !['INACTIVE', 'inactive', 'DISABLED', 'disabled', 'TERMINATED', 'terminated', 'SUSPENDED', 'suspended'].includes(directMgr.status)) {
      return directMgr;
    }
  }

  // 2. Existing approverService resolution (same Reporting Manager engine used for expense claims)
  try {
    const resolved = await approvers.resolveEmployeeReportingManager(emp, companyId, [emp._id]);
    if (resolved && String(resolved._id) !== String(emp._id)) return resolved;
  } catch (_) {}

  return null;
}

/**
 * 1. Create a separate EnhancedPettyCashCredit record when an enhanced amount is credited.
 * Idempotent by (companyId, creditTxnId) so retries never create duplicate obligations.
 */
async function recordEnhancedCredit({
  companyId,
  walletId,
  employeeId,
  sourceType = 'COMPANY_REQUEST',
  requestId = null,
  creditTxnId,
  creditedAt = new Date(),
  amountPaise,
  actorId = null,
  actorName = '',
  session = null,
}) {
  if (!companyId || !walletId || !employeeId || !creditTxnId || !Number.isInteger(amountPaise) || amountPaise <= 0) {
    return null;
  }
  // Enhanced petty cash tracking, Lodging Return/Defer popup, and 10% daily penalty apply ONLY to Company Admin enhanced requests (never Team Lead advances).
  if (sourceType !== 'COMPANY_REQUEST') {
    return null;
  }
  const cid = oid(companyId);
  const tid = oid(creditTxnId);
  const existing = await EnhancedPettyCashCredit.findOne({ companyId: cid, creditTxnId: tid }).session(session || null);
  if (existing) return existing;

  const ts = creditedAt instanceof Date ? creditedAt : new Date(creditedAt);
  const [doc] = await EnhancedPettyCashCredit.create([{
    companyId: cid,
    walletId: oid(walletId),
    employeeId: oid(employeeId),
    sourceType,
    requestId: requestId ? oid(requestId) : null,
    creditTxnId: tid,
    creditedAt: ts,
    creditedAmountPaise: amountPaise,
    returnedAmountPaise: 0,
    outstandingAmountPaise: amountPaise,
    status: 'AWAITING_LODGING_DECISION',
    history: [{
      action: 'ENHANCED_CREDITED',
      description: `Enhanced petty cash of ${rupee(amountPaise)} credited (${sourceType === 'TEAM_LEAD_ADVANCE' ? 'Team Lead Advance' : 'Company Enhancement'}).`,
      timestamp: ts,
      actorId: actorId ? oid(actorId) : null,
      actorName: actorName || 'System',
      metadata: { amountPaise, sourceType, requestId: requestId ? String(requestId) : null },
    }],
  }], { session: session || undefined });

  return doc;
}

/** Mark an enhanced credit as REVERSED if Accounts/Admin reverses its originating ledger transaction. */
async function markCreditReversedByTxn(creditTxnId, { reason = '', actorId = null, actorName = '', session = null } = {}) {
  if (!creditTxnId) return null;
  const now = new Date();
  return EnhancedPettyCashCredit.findOneAndUpdate(
    { creditTxnId: oid(creditTxnId), status: { $ne: 'REVERSED' } },
    {
      $set: {
        status: 'REVERSED',
        outstandingAmountPaise: 0,
        activeDeferRequestId: null,
        activeReturnRequestId: null,
        pendingAccountsSince: null,
      },
      $push: {
        history: {
          action: 'ENHANCED_REVERSED',
          description: `Originating enhanced petty cash credit reversed: ${reason || 'Admin reversal'}.`,
          timestamp: now,
          actorId: actorId ? oid(actorId) : null,
          actorName: actorName || 'Admin',
        },
      },
    },
    { new: true, session: session || undefined }
  );
}

/** Return all individual enhanced credits that currently require a mandatory Return/Defer decision on Lodging Claim submit. */
async function getCreditsRequiringDecision(companyId, employeeId) {
  if (!companyId || !employeeId) return [];
  return EnhancedPettyCashCredit.find({
    companyId: oid(companyId),
    employeeId: oid(employeeId),
    sourceType: 'COMPANY_REQUEST',
    outstandingAmountPaise: { $gt: 0 },
    status: { $in: DECISION_REQUIRED_STATUSES },
  }).sort({ creditedAt: 1 }).lean();
}

/**
 * Normalize client-supplied decision payload into per-credit decisions.
 * Supports either:
 *   - { action: 'RETURN' | 'DEFER', reason?: string, creditIds?: string[] }
 *   - [{ creditId, action: 'RETURN' | 'DEFER', reason?: string }]
 */
function normalizeDecisionMap(decisionPayload, credits) {
  const map = new Map();
  if (!decisionPayload || !credits.length) return map;

  if (Array.isArray(decisionPayload)) {
    for (const item of decisionPayload) {
      if (!item || !item.creditId) continue;
      const act = String(item.action || '').trim().toUpperCase();
      if (act === 'RETURN' || act === 'DEFER') {
        map.set(String(item.creditId), { action: act, reason: String(item.reason || '').trim().slice(0, 500) });
      }
    }
    return map;
  }

  if (typeof decisionPayload === 'object') {
    const act = String(decisionPayload.action || '').trim().toUpperCase();
    if (act !== 'RETURN' && act !== 'DEFER') return map;
    const reason = String(decisionPayload.reason || '').trim().slice(0, 500);
    const targetIds = Array.isArray(decisionPayload.creditIds) && decisionPayload.creditIds.length
      ? new Set(decisionPayload.creditIds.map(String))
      : null;
    for (const c of credits) {
      if (!targetIds || targetIds.has(String(c._id))) {
        map.set(String(c._id), { action: act, reason });
      }
    }
  }
  return map;
}

/**
 * Backend validation gate for Lodging Claim submission ONLY (never runs on NORMAL claims or DRAFT saves).
 */
async function validateLodgingDecision({ companyId, employee, claimMode, submit, decisionPayload }) {
  if (!submit || String(claimMode || '').toUpperCase() !== 'LODGING') {
    return { required: false, valid: true, credits: [] };
  }
  const employeeId = employee?._id || employee;
  const credits = await getCreditsRequiringDecision(companyId, employeeId);
  if (!credits.length) {
    return { required: false, valid: true, credits: [] };
  }

  const decisionMap = normalizeDecisionMap(decisionPayload, credits);
  const missing = credits.filter((c) => !decisionMap.has(String(c._id)));
  if (missing.length > 0) {
    return {
      required: true,
      valid: false,
      credits,
      error: {
        field: 'enhancedPettyCashDecision',
        code: 'ENHANCED_PETTY_CASH_DECISION_REQUIRED',
        message: 'Do you want to return the Enhanced Petty Cash? Please choose Return or Defer before submitting this Lodging Claim.',
        pendingEnhancedCredits: credits.map(serializeCredit),
      },
    };
  }

  // If employee chose DEFER for any credit, ensure a Reporting Manager exists
  const needsDefer = credits.some((c) => decisionMap.get(String(c._id))?.action === 'DEFER');
  let reportingManager = null;
  if (needsDefer) {
    reportingManager = await resolveReportingManagerForDefer(employee, companyId);
    if (!reportingManager) {
      return {
        required: true,
        valid: false,
        credits,
        error: {
          field: 'enhancedPettyCashDecision',
          code: 'REPORTING_MANAGER_NOT_ASSIGNED',
          message: 'No Reporting Manager is assigned to approve your Defer request. Please contact HR/Admin or select Return.',
        },
      };
    }
  }

  return { required: true, valid: true, credits, decisionMap, reportingManager };
}

/**
 * Apply the validated Return/Defer decision right after a Lodging Claim is submitted.
 * Never deducts wallet balance immediately on Return (waits for Lodging Claim Paid).
 */
async function applyLodgingDecision({ companyId, employee, claim, validation, req, now = new Date() }) {
  if (!validation?.required || !validation?.valid || !validation.credits?.length) return [];
  const io = req?.app?.get?.('io') || null;
  const empId = oid(employee?._id || employee);
  const empName = employee?.name || req?.user?.name || 'Employee';
  const results = [];

  for (const credit of validation.credits) {
    const choice = validation.decisionMap.get(String(credit._id));
    if (!choice) continue;

    if (choice.action === 'RETURN') {
      const updated = await EnhancedPettyCashCredit.findOneAndUpdate(
        { _id: credit._id, status: { $in: DECISION_REQUIRED_STATUSES }, outstandingAmountPaise: { $gt: 0 } },
        {
          $set: {
            status: 'RETURN_AWAITING_CLAIM_PAYMENT',
            decision: {
              lastChoice: 'RETURN',
              decidedAt: now,
              lodgingClaimId: claim._id,
              lodgingClaimNumber: claim.claimNumber || '',
              reason: choice.reason || '',
            },
          },
          $push: {
            history: {
              action: 'DECISION_RETURN',
              description: `Employee selected Return for ${rupee(credit.outstandingAmountPaise)} on Lodging Claim ${claim.claimNumber || ''}. Awaiting claim payment by Accounts (2-day return window starts after Paid).`,
              timestamp: now,
              actorId: empId,
              actorName: empName,
              metadata: { lodgingClaimId: String(claim._id), claimNumber: claim.claimNumber || '' },
            },
          },
        },
        { new: true }
      ).lean();

      if (updated) {
        results.push({ credit: updated, action: 'RETURN' });
        await access.audit({
          req: req || { user: employee },
          action: 'ENHANCED_PETTY_CASH_RETURN_SELECTED',
          claim: { companyId, _id: claim._id, claimNumber: claim.claimNumber },
          entity: 'PettyCash',
          entityId: String(updated._id),
          description: `${empName} chose to return Enhanced Petty Cash (${rupee(updated.outstandingAmountPaise)}) upon payment of Lodging Claim ${claim.claimNumber || ''}.`,
          metadata: { enhancedCreditId: String(updated._id), lodgingClaimId: String(claim._id) },
        });
      }
    } else if (choice.action === 'DEFER') {
      const rm = validation.reportingManager || await resolveReportingManagerForDefer(employee, companyId);
      if (!rm) continue;

      const deferReq = await EnhancedPettyCashDeferRequest.create({
        companyId: oid(companyId),
        employeeId: empId,
        enhancedCreditId: credit._id,
        lodgingClaimId: claim._id,
        lodgingClaimNumber: claim.claimNumber || '',
        enhancedAmountPaise: credit.creditedAmountPaise,
        outstandingAmountPaise: credit.outstandingAmountPaise,
        reason: choice.reason || 'Requested to defer enhanced petty cash return.',
        reportingManagerId: rm._id,
        reportingManagerName: rm.name || '',
        status: 'PENDING',
      });

      const updated = await EnhancedPettyCashCredit.findOneAndUpdate(
        { _id: credit._id, status: { $in: DECISION_REQUIRED_STATUSES }, outstandingAmountPaise: { $gt: 0 } },
        {
          $set: {
            status: 'DEFER_PENDING_RM',
            activeDeferRequestId: deferReq._id,
            decision: {
              lastChoice: 'DEFER',
              decidedAt: now,
              lodgingClaimId: claim._id,
              lodgingClaimNumber: claim.claimNumber || '',
              reason: choice.reason || '',
            },
          },
          $push: {
            history: {
              action: 'DECISION_DEFER',
              description: `Employee selected Defer for ${rupee(credit.outstandingAmountPaise)} on Lodging Claim ${claim.claimNumber || ''}. Sent to Reporting Manager ${rm.name || ''} for approval.`,
              timestamp: now,
              actorId: empId,
              actorName: empName,
              metadata: {
                deferRequestId: String(deferReq._id),
                reportingManagerId: String(rm._id),
                lodgingClaimId: String(claim._id),
              },
            },
          },
        },
        { new: true }
      ).lean();

      if (updated) {
        results.push({ credit: updated, deferRequest: deferReq.toObject(), action: 'DEFER' });
        await claimNotifications.notifyEnhancedDeferRequested({
          companyId,
          deferRequest: deferReq,
          employeeName: empName,
          io,
        });
        await access.audit({
          req: req || { user: employee },
          action: 'ENHANCED_PETTY_CASH_DEFER_REQUESTED',
          claim: { companyId, _id: claim._id, claimNumber: claim.claimNumber },
          entity: 'PettyCash',
          entityId: String(deferReq._id),
          description: `${empName} requested to defer Enhanced Petty Cash (${rupee(updated.outstandingAmountPaise)}) return; routed to Reporting Manager ${rm.name || ''}.`,
          metadata: { enhancedCreditId: String(updated._id), deferRequestId: String(deferReq._id), reportingManagerId: String(rm._id) },
        });
      }
    }
  }

  return results;
}

async function loadCompanyPenaltyConfig(companyId) {
  const defaults = { penaltyRatePercent: DAILY_PENALTY_RATE_PERCENT, gracePeriodDays: 2 };
  if (!companyId) return defaults;
  try {
    const doc = await PettyCashConfig.findOne({ companyId: oid(companyId) }).lean();
    if (!doc) return defaults;
    return {
      penaltyRatePercent: Number.isFinite(Number(doc.penaltyRatePercent)) ? Number(doc.penaltyRatePercent) : DAILY_PENALTY_RATE_PERCENT,
      gracePeriodDays: Number.isFinite(Number(doc.gracePeriodDays)) ? Number(doc.gracePeriodDays) : 2,
    };
  } catch (_) {
    return defaults;
  }
}

/**
 * Triggered when Accounts marks a Lodging Claim PAID.
 * Starts the configured concession/grace period return countdown (default 2 days) for credits awaiting this claim's payment.
 */
async function onLodgingClaimPaid(claim, { paidAt = new Date(), req = null, io = null } = {}) {
  if (!claim || String(claim.claimMode || '').toUpperCase() !== 'LODGING') return [];
  const companyId = claim.companyId?._id || claim.companyId;
  const employeeId = claim.submittedBy?._id || claim.submittedBy;
  if (!companyId || !employeeId) return [];

  const ts = paidAt instanceof Date ? paidAt : new Date(paidAt);
  const cfg = await loadCompanyPenaltyConfig(companyId);
  const deadline = addDaysExact(ts, cfg.gracePeriodDays);
  const resolvedIo = io || req?.app?.get?.('io') || null;

  const waiting = await EnhancedPettyCashCredit.find({
    companyId: oid(companyId),
    employeeId: oid(employeeId),
    status: 'RETURN_AWAITING_CLAIM_PAYMENT',
    'decision.lodgingClaimId': oid(claim._id),
    outstandingAmountPaise: { $gt: 0 },
  }).lean();

  const updatedList = [];
  for (const c of waiting) {
    const upd = await EnhancedPettyCashCredit.findOneAndUpdate(
      { _id: c._id, status: 'RETURN_AWAITING_CLAIM_PAYMENT' },
      {
        $set: {
          status: 'RETURN_DUE',
          deadlineTrigger: 'CLAIM_PAID',
          deadlineTriggeredAt: ts,
          returnDeadlineAt: deadline,
        },
        $push: {
          history: {
            action: 'RETURN_DEADLINE_STARTED',
            description: `Lodging Claim ${claim.claimNumber || ''} marked Paid. ${cfg.gracePeriodDays}-day return deadline set to ${deadline.toISOString()}.`,
            timestamp: ts,
            actorId: req?.user?._id || null,
            actorName: req?.user?.name || 'Accounts',
            metadata: { lodgingClaimId: String(claim._id), returnDeadlineAt: deadline, gracePeriodDays: cfg.gracePeriodDays },
          },
        },
      },
      { new: true }
    ).lean();
    if (upd) {
      updatedList.push(upd);
      await claimNotifications.notifyEnhancedReturnDeadlineStarted({
        companyId,
        credit: upd,
        claimNumber: claim.claimNumber || '',
        io: resolvedIo,
      });
    }
  }
  return updatedList;
}

/**
 * If a Lodging Claim awaiting payment for an enhanced return is rejected or deleted before payment,
 * return the credit to AWAITING_LODGING_DECISION so the employee is prompted again on their next Lodging Claim.
 */
async function onLodgingClaimRejectedOrDeleted(claim, { now = new Date(), actorId = null, actorName = '' } = {}) {
  if (!claim || String(claim.claimMode || '').toUpperCase() !== 'LODGING') return 0;
  const res = await EnhancedPettyCashCredit.updateMany(
    {
      companyId: oid(claim.companyId),
      'decision.lodgingClaimId': oid(claim._id),
      status: 'RETURN_AWAITING_CLAIM_PAYMENT',
      outstandingAmountPaise: { $gt: 0 },
    },
    {
      $set: { status: 'AWAITING_LODGING_DECISION' },
      $push: {
        history: {
          action: 'LINKED_CLAIM_CLOSED_UNPAID',
          description: `Linked Lodging Claim ${claim.claimNumber || ''} was rejected/deleted before payment. Employee must decide again on the next Lodging Claim.`,
          timestamp: now,
          actorId: actorId ? oid(actorId) : null,
          actorName: actorName || 'System',
        },
      },
    }
  );
  return res.modifiedCount || 0;
}

/**
 * Reporting Manager Approves or Rejects a Defer Request (shown in Other Approvals).
 */
async function decideDeferRequest({
  companyId,
  deferRequestId,
  approverUser,
  action,
  remarks = '',
  req = null,
  now = new Date(),
}) {
  const act = String(action || '').trim().toUpperCase();
  if (act !== 'APPROVE' && act !== 'REJECT') {
    const err = new Error('Action must be APPROVE or REJECT.');
    err.status = 422;
    throw err;
  }
  const cleanRemarks = String(remarks || '').trim().slice(0, 500);
  if (act === 'REJECT' && cleanRemarks.length < 3) {
    const err = new Error('Please provide a reason for rejecting the defer request (at least 3 characters).');
    err.status = 422;
    throw err;
  }

  const existing = await EnhancedPettyCashDeferRequest.findOne({
    _id: oid(deferRequestId),
    companyId: oid(companyId),
  }).populate('employeeId', 'name employeeIdCode department').lean();
  if (!existing) {
    const err = new Error('Defer request not found.');
    err.status = 404;
    throw err;
  }

  const isAssignedRm = String(existing.reportingManagerId) === String(approverUser?._id);
  const isAdminOverride = access.isSuperAdmin(approverUser) || access.isCompanyAdmin(approverUser);
  if (!isAssignedRm && !isAdminOverride) {
    const err = new Error('Only the assigned Reporting Manager can decide this defer request.');
    err.status = 403;
    throw err;
  }
  if (existing.status !== 'PENDING') {
    const err = new Error('This defer request has already been decided.');
    err.status = 409;
    throw err;
  }

  const ts = now instanceof Date ? now : new Date(now);
  const nextStatus = act === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  const cfg = act === 'REJECT' ? await loadCompanyPenaltyConfig(companyId) : null;
  const io = req?.app?.get?.('io') || null;
  const empId = existing.employeeId?._id || existing.employeeId;
  const empName = existing.employeeId?.name || 'Employee';
  const mgrName = approverUser?.name || existing.reportingManagerName || 'Reporting Manager';

  // When a Defer request is REJECTED by the Reporting Manager, employee returns the outstanding enhanced amount (never limited by Base Limit or negative balance).
  const enhancedReturnPaise = existing.outstandingAmountPaise;
  const deadline = act === 'REJECT' && enhancedReturnPaise > 0 ? addDaysExact(ts, cfg.gracePeriodDays) : null;

  const deferSetOp = {
    status: nextStatus,
    decidedBy: oid(approverUser._id),
    decidedByName: mgrName,
    decidedAt: ts,
    decisionRemarks: cleanRemarks,
    returnDeadlineAt: deadline,
  };

  const updatedDefer = await EnhancedPettyCashDeferRequest.findOneAndUpdate(
    { _id: existing._id, status: 'PENDING' },
    { $set: deferSetOp },
    { new: true }
  ).populate('employeeId', 'name employeeIdCode department designation').lean();

  if (!updatedDefer) {
    const err = new Error('This defer request was already decided.');
    err.status = 409;
    throw err;
  }

  let updatedCredit;
  if (act === 'APPROVE') {
    updatedCredit = await EnhancedPettyCashCredit.findOneAndUpdate(
      { _id: existing.enhancedCreditId, outstandingAmountPaise: { $gt: 0 } },
      {
        $set: {
          status: 'DEFERRED',
          activeDeferRequestId: null,
        },
        $push: {
          history: {
            action: 'DEFER_APPROVED',
            description: `Reporting Manager ${mgrName} approved defer request for ${rupee(existing.outstandingAmountPaise)}. Amount remains outstanding; employee will be prompted again on next Lodging Claim.${cleanRemarks ? ` Remarks: ${cleanRemarks}` : ''}`,
            timestamp: ts,
            actorId: oid(approverUser._id),
            actorName: mgrName,
            metadata: { deferRequestId: String(existing._id), remarks: cleanRemarks },
          },
        },
      },
      { new: true }
    ).lean();

    const accountsIds = await getCompanyAccountsAdminIds(companyId);
    await Promise.all([
      claimNotifications.notifyEnhancedDeferApproved({
        companyId,
        employeeId: empId,
        deferRequest: updatedDefer,
        managerName: mgrName,
        io,
      }),
      claimNotifications.notifyAccountsEnhancedDeferApproved({
        companyId,
        accountsAdminIds: accountsIds,
        deferRequest: updatedDefer,
        employeeName: empName,
        managerName: mgrName,
        io,
      }),
    ]);

    await access.audit({
      req: req || { user: approverUser },
      action: 'ENHANCED_PETTY_CASH_DEFER_APPROVED',
      claim: { companyId },
      entity: 'PettyCash',
      entityId: String(updatedDefer._id),
      description: `${mgrName} approved ${empName}'s defer request for ${rupee(existing.outstandingAmountPaise)}.`,
      metadata: { enhancedCreditId: String(existing.enhancedCreditId), remarks: cleanRemarks },
    });
  } else {
    updatedCredit = await EnhancedPettyCashCredit.findOneAndUpdate(
      { _id: existing.enhancedCreditId, outstandingAmountPaise: { $gt: 0 } },
      {
        $set: {
          status: 'RETURN_DUE',
          deadlineTrigger: 'DEFER_REJECTED',
          deadlineTriggeredAt: ts,
          returnDeadlineAt: deadline,
          activeDeferRequestId: null,
        },
        $push: {
          history: {
            action: 'DEFER_REJECTED',
            description: `Reporting Manager ${mgrName} rejected defer request. Enhanced petty cash (${rupee(enhancedReturnPaise)}) must be returned by ${deadline.toISOString()}.${cleanRemarks ? ` Reason: ${cleanRemarks}` : ''}`,
            timestamp: ts,
            actorId: oid(approverUser._id),
            actorName: mgrName,
            metadata: { deferRequestId: String(existing._id), enhancedReturnPaise, returnDeadlineAt: deadline, remarks: cleanRemarks },
          },
        },
      },
      { new: true }
    ).lean();

    const accountsIds = await getCompanyAccountsAdminIds(companyId);
    await claimNotifications.notifyEnhancedDeferRejected({
      companyId,
      employeeId: empId,
      accountsAdminIds: accountsIds,
      deferRequest: updatedDefer,
      employeeName: empName,
      managerName: mgrName,
      returnDeadlineAt: deadline,
      io,
    });

    await access.audit({
      req: req || { user: approverUser },
      action: 'ENHANCED_PETTY_CASH_DEFER_REJECTED',
      claim: { companyId },
      entity: 'PettyCash',
      entityId: String(updatedDefer._id),
      description: `${mgrName} rejected ${empName}'s defer request. Enhanced petty cash (${rupee(enhancedReturnPaise)}) due within ${cfg.gracePeriodDays} day(s): ${deadline.toISOString()}.`,
      metadata: { enhancedCreditId: String(existing.enhancedCreditId), enhancedReturnPaise, returnDeadlineAt: deadline, remarks: cleanRemarks },
    });
  }

  return { deferRequest: updatedDefer, credit: updatedCredit };
}

/**
 * Link a newly submitted Return Request to an EnhancedPettyCashCredit.
 * Marks status = RETURN_REQUEST_PENDING_ACCOUNTS and pauses daily penalties during Accounts review.
 */
async function linkReturnRequestToEnhancedCredit({
  companyId,
  employeeId,
  employeeName = '',
  enhancedCreditId,
  returnRequest,
  now = new Date(),
  io = null,
}) {
  const ts = now instanceof Date ? now : new Date(now);
  const setFields = {
    status: 'RETURN_REQUEST_PENDING_ACCOUNTS',
    activeReturnRequestId: returnRequest._id,
    pendingAccountsSince: ts,
  };
  const updated = await EnhancedPettyCashCredit.findOneAndUpdate(
    {
      _id: oid(enhancedCreditId),
      companyId: oid(companyId),
      employeeId: oid(employeeId),
      outstandingAmountPaise: { $gt: 0 },
      status: { $nin: ['RETURNED', 'REVERSED'] },
    },
    {
      $set: setFields,
      $push: {
        accountsPausedPeriods: {
          from: ts,
          to: null,
          returnRequestId: returnRequest._id,
          reason: 'Return request submitted and pending confirmation by Accounts',
        },
        history: {
          action: 'RETURN_REQUEST_SUBMITTED',
          description: `Return request of ${rupee(returnRequest.requestedAmountPaise)} submitted to Accounts. Daily penalty paused while pending with Accounts.`,
          timestamp: ts,
          actorId: oid(employeeId),
          actorName: employeeName || 'Employee',
          metadata: { returnRequestId: String(returnRequest._id) },
        },
      },
    },
    { new: true }
  ).lean();

  if (updated) {
    const accountsIds = await getCompanyAccountsAdminIds(companyId);
    await claimNotifications.notifyEnhancedReturnSubmitted({
      companyId,
      employeeId,
      accountsAdminIds: accountsIds,
      employeeName: employeeName || 'Employee',
      credit: updated,
      returnRequest,
      io,
    });
  }
  return updated;
}

/**
 * Called atomically when Accounts confirms/approves a PettyCashReturnRequest linked to an EnhancedPettyCashCredit.
 * Stops all further penalties and marks the enhanced credit RETURNED once fully returned.
 */
async function onEnhancedReturnApproved({
  returnRequest,
  approvedAmountPaise,
  txn = null,
  approverUser = null,
  now = new Date(),
  session = null,
  io = null,
}) {
  if (!returnRequest?.enhancedCreditId) return null;
  const ts = now instanceof Date ? now : new Date(now);
  const credit = await EnhancedPettyCashCredit.findById(returnRequest.enhancedCreditId).session(session || null);
  if (!credit || credit.status === 'RETURNED' || credit.status === 'REVERSED') return credit;

  const unpaidPenaltyBefore = getUnpaidPenaltyPaise(credit);
  const outstandingBefore = credit.outstandingAmountPaise || 0;
  const penaltyPaidNow = Math.min(unpaidPenaltyBefore, approvedAmountPaise);
  const principalPaidNow = Math.min(outstandingBefore, Math.max(0, approvedAmountPaise - penaltyPaidNow));
  const nextReturned = (credit.returnedAmountPaise || 0) + approvedAmountPaise;
  const nextPenaltyPaid = (credit.penaltyPaidPaise || 0) + penaltyPaidNow;
  const nextOutstanding = Math.max(0, outstandingBefore - principalPaidNow);
  const remainingPenalty = Math.max(0, (credit.totalPenaltyPaise || 0) - nextPenaltyPaid);
  const fullyReturned = nextOutstanding === 0 && remainingPenalty === 0;

  // Close open Accounts-paused period
  const periods = (credit.accountsPausedPeriods || []).map((p) => {
    const obj = p.toObject ? p.toObject() : { ...p };
    if (!obj.to && String(obj.returnRequestId) === String(returnRequest._id)) {
      obj.to = ts;
    }
    return obj;
  });

  credit.returnedAmountPaise = nextReturned;
  credit.penaltyPaidPaise = nextPenaltyPaid;
  credit.outstandingAmountPaise = nextOutstanding;
  credit.status = fullyReturned ? 'RETURNED' : 'RETURN_DUE';
  credit.activeReturnRequestId = null;
  credit.pendingAccountsSince = null;
  credit.accountsPausedPeriods = periods;
  if (fullyReturned) {
    credit.returnedAt = ts;
    credit.confirmedBy = approverUser?._id || null;
    credit.confirmedByName = approverUser?.name || 'Accounts';
    credit.returnTxnId = txn?._id || null;
  }
  const penaltyNote = penaltyPaidNow > 0
    ? ` (includes ${rupee(principalPaidNow)} enhanced + ${rupee(penaltyPaidNow)} penalty)`
    : '';
  credit.history.push({
    action: fullyReturned ? 'ENHANCED_FULLY_RETURNED' : 'ENHANCED_PARTIAL_RETURNED',
    description: fullyReturned
      ? `Return of ${rupee(approvedAmountPaise)}${penaltyNote} confirmed by ${approverUser?.name || 'Accounts'}. Enhanced petty cash and penalties fully returned; all further penalties stopped.`
      : `Partial return of ${rupee(approvedAmountPaise)}${penaltyNote} confirmed by ${approverUser?.name || 'Accounts'}. Remaining payable: ${rupee(nextOutstanding + remainingPenalty)}.`,
    timestamp: ts,
    actorId: approverUser?._id || null,
    actorName: approverUser?.name || 'Accounts',
    metadata: {
      returnRequestId: String(returnRequest._id),
      txnId: txn?._id ? String(txn._id) : null,
      approvedAmountPaise,
      principalPaidPaise: principalPaidNow,
      penaltyPaidPaise: penaltyPaidNow,
    },
  });
  await credit.save({ session: session || undefined });

  // Notify asynchronously (outside critical DB write or after save)
  const plain = credit.toObject();
  claimNotifications.notifyEnhancedReturnConfirmed({
    companyId: credit.companyId,
    employeeId: credit.employeeId,
    credit: plain,
    approvedAmountPaise,
    fullyReturned,
    confirmedByName: approverUser?.name || 'Accounts',
    io,
  }).catch(() => {});

  return plain;
}

/**
 * Called when an enhanced return request is rejected by Accounts or deleted by the employee while pending.
 * Keeps the original concession deadline (does NOT extend it), allows the employee to resubmit a fresh return request,
 * and charges the daily penalty if the concession deadline has already been crossed.
 */
async function onEnhancedReturnRejectedOrDeleted({
  returnRequest,
  reason = '',
  actorUser = null,
  now = new Date(),
  deleted = false,
}) {
  if (!returnRequest?.enhancedCreditId) return null;
  const ts = now instanceof Date ? now : new Date(now);
  const credit = await EnhancedPettyCashCredit.findById(returnRequest.enhancedCreditId);
  if (!credit || credit.status === 'RETURNED' || credit.status === 'REVERSED') return credit;

  const pausedSince = credit.pendingAccountsSince ? new Date(credit.pendingAccountsSince) : null;
  const pausedMs = pausedSince ? Math.max(0, ts.getTime() - pausedSince.getTime()) : 0;

  const periods = (credit.accountsPausedPeriods || []).map((p) => {
    const obj = p.toObject ? p.toObject() : { ...p };
    if (!obj.to && String(obj.returnRequestId) === String(returnRequest._id)) {
      obj.to = ts;
    }
    return obj;
  });

  credit.activeReturnRequestId = null;
  credit.pendingAccountsSince = null;
  credit.accountsPausedPeriods = periods;
  // Restore appropriate active status so employee can immediately resubmit
  if (credit.returnDeadlineAt) {
    credit.status = 'RETURN_DUE';
  } else if (credit.decision?.lastChoice === 'RETURN' && credit.decision?.lodgingClaimId) {
    credit.status = 'RETURN_AWAITING_CLAIM_PAYMENT';
  } else {
    credit.status = 'AWAITING_LODGING_DECISION';
  }
  credit.history.push({
    action: deleted ? 'RETURN_REQUEST_DELETED' : 'RETURN_REQUEST_REJECTED',
    description: deleted
      ? 'Employee deleted pending enhanced return request.'
      : `Accounts rejected enhanced return request: ${reason || 'Rejected'}. Employee must resubmit; daily penalty applies if the return concession deadline is crossed.`,
    timestamp: ts,
    actorId: actorUser?._id || null,
    actorName: actorUser?.name || 'Accounts',
    metadata: { returnRequestId: String(returnRequest._id), pausedMs },
  });
  await credit.save();

  // If rejected after crossing the concession deadline, charge today's daily penalty immediately (idempotent per IST date)
  if (!deleted && credit.status === 'RETURN_DUE' && credit.returnDeadlineAt && ts.getTime() > new Date(credit.returnDeadlineAt).getTime()) {
    await runDailyPenaltyCycle({ now: ts, companyId: credit.companyId });
    const refreshed = await EnhancedPettyCashCredit.findById(credit._id).lean();
    return refreshed || credit.toObject();
  }
  return credit.toObject();
}

/**
 * Daily Penalty Calculation & Deadline Reminder Cycle.
 * - Penalty rate: 10% per day on outstanding enhanced petty cash amount.
 * - Only runs strictly AFTER returnDeadlineAt has expired.
 * - Excludes any enhanced credit with a PENDING return request at Accounts (even if pending > 2 days!).
 * - Never creates duplicate penalty entries for the same (enhancedCreditId, penaltyDate).
 * - Stops automatically once credit is RETURNED (outstandingAmountPaise === 0).
 */
async function runDailyPenaltyCycle({ now = new Date(), companyId = null, io = null } = {}) {
  const ts = now instanceof Date ? now : new Date(now);
  const todayKey = istDateKey(ts);
  const filter = {
    sourceType: 'COMPANY_REQUEST',
    status: 'RETURN_DUE',
    outstandingAmountPaise: { $gt: 0 },
    returnDeadlineAt: { $ne: null },
  };
  if (companyId) filter.companyId = oid(companyId);

  const dueCredits = await EnhancedPettyCashCredit.find(filter).lean();
  const summary = {
    evaluated: dueCredits.length,
    approachingNotified: 0,
    expiredNotified: 0,
    penaltiesApplied: 0,
    skippedAccountsPending: 0,
    skippedBeforeDeadline: 0,
    skippedDuplicateDate: 0,
  };

  for (const credit of dueCredits) {
    // Hard guard (Requirement 5): Exclude any credit with an open return request pending at Accounts
    const hasPendingAccountsReturn = Boolean(credit.activeReturnRequestId) || Boolean(
      await PettyCashReturnRequest.exists({
        companyId: credit.companyId,
        enhancedCreditId: credit._id,
        status: 'PENDING',
        transactionId: null,
      })
    );
    if (hasPendingAccountsReturn) {
      summary.skippedAccountsPending++;
      continue;
    }

    const deadline = new Date(credit.returnDeadlineAt);

    // Before exact 2-day deadline: never apply penalty; send approaching reminder if within 24h
    if (ts.getTime() <= deadline.getTime()) {
      summary.skippedBeforeDeadline++;
      if ((deadline.getTime() - ts.getTime()) <= APPROACHING_WINDOW_MS && !credit.deadlineApproachingNotifiedAt) {
        const upd = await EnhancedPettyCashCredit.findOneAndUpdate(
          { _id: credit._id, deadlineApproachingNotifiedAt: null },
          { $set: { deadlineApproachingNotifiedAt: ts } },
          { new: true }
        ).lean();
        if (upd) {
          summary.approachingNotified++;
          await claimNotifications.notifyEnhancedDeadlineApproaching({
            companyId: credit.companyId,
            credit: upd,
            io,
          });
        }
      }
      continue;
    }

    // Strictly past deadline: send expired notice once
    if (!credit.deadlineExpiredNotifiedAt) {
      const upd = await EnhancedPettyCashCredit.findOneAndUpdate(
        { _id: credit._id, deadlineExpiredNotifiedAt: null },
        { $set: { deadlineExpiredNotifiedAt: ts } },
        { new: true }
      ).lean();
      if (upd) {
        summary.expiredNotified++;
        const accountsIds = await getCompanyAccountsAdminIds(credit.companyId);
        const emp = await User.findById(credit.employeeId).select('name').lean();
        await claimNotifications.notifyEnhancedDeadlineExpired({
          companyId: credit.companyId,
          accountsAdminIds: accountsIds,
          employeeName: emp?.name || 'Employee',
          credit: upd,
          io,
        });
      }
    }

    // Prevent duplicate penalty for the same IST date
    if (credit.lastPenaltyDate === todayKey) {
      summary.skippedDuplicateDate++;
      continue;
    }
    const existingPenalty = await EnhancedPettyCashPenalty.exists({
      enhancedCreditId: credit._id,
      penaltyDate: todayKey,
    });
    if (existingPenalty) {
      summary.skippedDuplicateDate++;
      continue;
    }

    const companyCfg = await loadCompanyPenaltyConfig(credit.companyId);
    const ratePercent = Number(companyCfg.penaltyRatePercent) || 0;
    if (ratePercent <= 0) continue;

    // Daily penalty always applies on the outstanding enhanced petty cash amount (never capped by Base Limit or wallet balance).
    // Round to exact whole rupees (multiples of 100 paise) so petty cash and penalty totals never hold floating-point decimals.
    const effectiveOutstandingPaise = credit.outstandingAmountPaise;
    const penaltyAmountPaise = Math.floor((effectiveOutstandingPaise / 100) * (ratePercent / 100) + 0.5 + 1e-9) * 100;
    if (penaltyAmountPaise <= 0) continue;

    const reason = `Daily ${ratePercent}% penalty for non-remittance of outstanding enhanced petty cash (${rupee(effectiveOutstandingPaise)}) after ${companyCfg.gracePeriodDays}-day deadline (${deadline.toISOString()}).`;

    let penaltyDoc = null;
    try {
      penaltyDoc = await EnhancedPettyCashPenalty.create({
        companyId: credit.companyId,
        walletId: credit.walletId,
        employeeId: credit.employeeId,
        enhancedCreditId: credit._id,
        penaltyDate: todayKey,
        ratePercent,
        outstandingAmountPaise: effectiveOutstandingPaise,
        penaltyAmountPaise,
        deadlineAt: deadline,
        reason,
        appliedAt: ts,
      });
    } catch (err) {
      if (err && err.code === 11000) {
        summary.skippedDuplicateDate++;
        continue;
      }
      throw err;
    }

    const updatedCredit = await EnhancedPettyCashCredit.findOneAndUpdate(
      { _id: credit._id, status: 'RETURN_DUE', outstandingAmountPaise: { $gt: 0 } },
      {
        $inc: { totalPenaltyPaise: penaltyAmountPaise },
        $set: {
          lastPenaltyDate: todayKey,
        },
        $push: {
          history: {
            action: 'DAILY_PENALTY_APPLIED',
            description: `Daily ${ratePercent}% penalty of ${rupee(penaltyAmountPaise)} applied for ${todayKey} on outstanding ${rupee(effectiveOutstandingPaise)}.`,
            timestamp: ts,
            actorId: null,
            actorName: 'System',
            metadata: { penaltyId: String(penaltyDoc._id), penaltyDate: todayKey, penaltyAmountPaise, ratePercent },
          },
        },
      },
      { new: true }
    ).lean();

    if (updatedCredit) {
      summary.penaltiesApplied++;
      const accountsIds = await getCompanyAccountsAdminIds(credit.companyId);
      const emp = await User.findById(credit.employeeId).select('name').lean();
      await claimNotifications.notifyEnhancedPenaltyApplied({
        companyId: credit.companyId,
        accountsAdminIds: accountsIds,
        employeeName: emp?.name || 'Employee',
        credit: updatedCredit,
        penalty: penaltyDoc.toObject(),
        io,
      });
      await access.audit({
        req: { user: null },
        action: 'ENHANCED_PETTY_CASH_PENALTY_APPLIED',
        claim: { companyId: credit.companyId },
        entity: 'PettyCash',
        entityId: String(penaltyDoc._id),
        description: `Daily ${ratePercent}% penalty of ${rupee(penaltyAmountPaise)} applied to ${emp?.name || 'Employee'} for ${todayKey}.`,
        metadata: {
          employeeId: String(credit.employeeId),
          enhancedCreditId: String(credit._id),
          penaltyDate: todayKey,
          ratePercent,
          outstandingAmount: fromPaise(effectiveOutstandingPaise),
          penaltyAmount: fromPaise(penaltyAmountPaise),
        },
      });
    }
  }

  return summary;
}

// ─── Serializers & Queries ──────────────────────────────────────────────────

function serializeCredit(c) {
  if (!c) return null;
  const unpaidPenaltyPaise = c.status === 'RETURNED' || c.status === 'REVERSED' ? 0 : getUnpaidPenaltyPaise(c);
  const totalReturnablePaise = c.status === 'RETURNED' || c.status === 'REVERSED'
    ? 0
    : Math.max(0, (c.outstandingAmountPaise || 0) + unpaidPenaltyPaise);
  return {
    _id: c._id,
    companyId: c.companyId,
    walletId: c.walletId,
    employeeId: c.employeeId?._id ? c.employeeId._id : c.employeeId,
    employee: c.employeeId?._id ? c.employeeId : undefined,
    sourceType: c.sourceType,
    requestId: c.requestId,
    creditTxnId: c.creditTxnId,
    creditedAt: c.creditedAt,
    creditedAmount: fromPaise(c.creditedAmountPaise),
    creditedAmountPaise: c.creditedAmountPaise || 0,
    returnedAmount: fromPaise(c.returnedAmountPaise),
    returnedAmountPaise: c.returnedAmountPaise || 0,
    outstandingAmount: fromPaise(c.outstandingAmountPaise),
    outstandingAmountPaise: c.outstandingAmountPaise || 0,
    totalPenalty: fromPaise(c.totalPenaltyPaise),
    totalPenaltyPaise: c.totalPenaltyPaise || 0,
    penaltyPaid: fromPaise(c.penaltyPaidPaise),
    penaltyPaidPaise: c.penaltyPaidPaise || 0,
    unpaidPenalty: fromPaise(unpaidPenaltyPaise),
    unpaidPenaltyPaise,
    totalReturnableAmount: fromPaise(totalReturnablePaise),
    totalReturnablePaise,
    status: c.status,
    decision: c.decision || {},
    returnDeadlineAt: c.returnDeadlineAt || null,
    deadlineTrigger: c.deadlineTrigger || '',
    deadlineTriggeredAt: c.deadlineTriggeredAt || null,
    activeDeferRequestId: c.activeDeferRequestId || null,
    activeReturnRequestId: c.activeReturnRequestId || null,
    pendingAccountsSince: c.pendingAccountsSince || null,
    accountsPausedPeriods: c.accountsPausedPeriods || [],
    lastPenaltyDate: c.lastPenaltyDate || '',
    returnedAt: c.returnedAt || null,
    confirmedBy: c.confirmedBy || null,
    confirmedByName: c.confirmedByName || '',
    returnTxnId: c.returnTxnId || null,
    history: c.history || [],
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

function serializeDeferRequest(d) {
  if (!d) return null;
  return {
    _id: d._id,
    companyId: d.companyId,
    employeeId: d.employeeId?._id ? d.employeeId._id : d.employeeId,
    employee: d.employeeId?._id ? d.employeeId : undefined,
    enhancedCreditId: d.enhancedCreditId?._id ? d.enhancedCreditId._id : d.enhancedCreditId,
    lodgingClaimId: d.lodgingClaimId || null,
    lodgingClaimNumber: d.lodgingClaimNumber || '',
    enhancedAmount: fromPaise(d.enhancedAmountPaise),
    enhancedAmountPaise: d.enhancedAmountPaise || 0,
    outstandingAmount: fromPaise(d.outstandingAmountPaise),
    outstandingAmountPaise: d.outstandingAmountPaise || 0,
    reason: d.reason || '',
    reportingManagerId: d.reportingManagerId?._id ? d.reportingManagerId._id : d.reportingManagerId,
    reportingManager: d.reportingManagerId?._id ? d.reportingManagerId : undefined,
    reportingManagerName: d.reportingManagerId?.name || d.reportingManagerName || '',
    status: d.status,
    decidedBy: d.decidedBy || null,
    decidedByName: d.decidedByName || '',
    decidedAt: d.decidedAt || null,
    decisionRemarks: d.decisionRemarks || '',
    returnDeadlineAt: d.returnDeadlineAt || null,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

function serializePenalty(p) {
  if (!p) return null;
  return {
    _id: p._id,
    companyId: p.companyId,
    employeeId: p.employeeId?._id ? p.employeeId._id : p.employeeId,
    employee: p.employeeId?._id ? p.employeeId : undefined,
    enhancedCreditId: p.enhancedCreditId,
    penaltyDate: p.penaltyDate,
    ratePercent: p.ratePercent ?? DAILY_PENALTY_RATE_PERCENT,
    outstandingAmount: fromPaise(p.outstandingAmountPaise),
    outstandingAmountPaise: p.outstandingAmountPaise || 0,
    penaltyAmount: fromPaise(p.penaltyAmountPaise),
    penaltyAmountPaise: p.penaltyAmountPaise || 0,
    deadlineAt: p.deadlineAt,
    reason: p.reason || '',
    appliedAt: p.appliedAt || p.createdAt,
  };
}

async function getEmployeeEnhancedSummary(companyId, employeeId) {
  const cid = oid(companyId);
  const eid = oid(employeeId);
  const [wallet, credits, deferRequests, penalties, enhancedReturns] = await Promise.all([
    PettyCashWallet.findOne({ companyId: cid, employeeId: eid }).lean(),
    EnhancedPettyCashCredit.find({ companyId: cid, employeeId: eid, sourceType: 'COMPANY_REQUEST', status: { $ne: 'REVERSED' } })
      .sort({ creditedAt: -1 })
      .lean(),
    EnhancedPettyCashDeferRequest.find({ companyId: cid, employeeId: eid })
      .populate('reportingManagerId', 'name employeeIdCode')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean(),
    EnhancedPettyCashPenalty.find({ companyId: cid, employeeId: eid })
      .sort({ penaltyDate: -1, appliedAt: -1 })
      .limit(200)
      .lean(),
    PettyCashReturnRequest.find({ companyId: cid, employeeId: eid, isEnhancedReturn: true })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean(),
  ]);

  // Enhanced petty cash obligations are never capped by Base Limit or negative wallet balance.
  const normalizedCredits = credits;

  let totalEnhancedReceivedPaise = 0;
  let totalEnhancedOutstandingPaise = 0;
  let totalEnhancedReturnedPaise = 0;
  let totalPenaltyPaidPaise = 0;
  let totalUnpaidPenaltyPaise = 0;
  const requiresDecisionCredits = [];
  const activeCreditIdSet = new Set();

  for (const c of normalizedCredits) {
    totalEnhancedReceivedPaise += c.creditedAmountPaise || 0;
    totalEnhancedReturnedPaise += c.returnedAmountPaise || 0;
    totalPenaltyPaidPaise += c.penaltyPaidPaise || 0;
    if (c.status !== 'RETURNED' && c.status !== 'REVERSED') {
      activeCreditIdSet.add(String(c._id));
      totalEnhancedOutstandingPaise += c.outstandingAmountPaise || 0;
      totalUnpaidPenaltyPaise += getUnpaidPenaltyPaise(c);
    }
    if ((c.outstandingAmountPaise || 0) > 0 && DECISION_REQUIRED_STATUSES.includes(c.status)) {
      requiresDecisionCredits.push(serializeCredit(c));
    }
  }

  const serializedCredits = normalizedCredits.map(serializeCredit);
  const activeCredits = serializedCredits.filter((c) => c.status !== 'RETURNED' && c.status !== 'REVERSED');
  const activePenalties = penalties.filter((p) => activeCreditIdSet.has(String(p.enhancedCreditId)));
  const settledPenalties = penalties.filter((p) => !activeCreditIdSet.has(String(p.enhancedCreditId)));

  return {
    normalAllowablePettyCash: fromPaise(wallet?.baseLimitPaise || 0),
    currentPettyCashBalance: fromPaise(wallet?.balancePaise || 0),
    enhancedReceived: fromPaise(totalEnhancedReceivedPaise),
    enhancedOutstanding: fromPaise(totalEnhancedOutstandingPaise),
    enhancedReturned: fromPaise(totalEnhancedReturnedPaise),
    // Active unpaid penalty only: once full enhanced + penalty amount is returned, penalty clears to 0
    totalPenalty: fromPaise(totalUnpaidPenaltyPaise),
    unpaidPenalty: fromPaise(totalUnpaidPenaltyPaise),
    totalPenaltyPaid: fromPaise(totalPenaltyPaidPaise),
    totalReturnableWithPenalty: fromPaise(totalEnhancedOutstandingPaise + totalUnpaidPenaltyPaise),
    requiresDecision: requiresDecisionCredits.length > 0,
    requiresDecisionCredits,
    activeCredits,
    credits: serializedCredits,
    deferRequests: deferRequests.map(serializeDeferRequest),
    penalties: activePenalties.map(serializePenalty),
    settledPenalties: settledPenalties.map(serializePenalty),
    returnHistory: enhancedReturns.map((r) => ({
      _id: r._id,
      enhancedCreditId: r.enhancedCreditId,
      requestedAmount: fromPaise(r.requestedAmountPaise),
      approvedAmount: fromPaise(r.approvedAmountPaise),
      enhancedPrincipal: fromPaise(r.enhancedPrincipalPaise),
      penaltyAmount: fromPaise(r.penaltyAmountPaise),
      status: r.status === 'PROCESSED' ? 'APPROVED' : r.status,
      submittedAt: r.createdAt,
      accountsReceivedAt: r.accountsReceivedAt || r.createdAt,
      processedAt: r.processedAt || null,
      remarks: r.remarks || r.reason || '',
      reviewRemarks: r.reviewRemarks || '',
      paymentReference: r.paymentReference || '',
    })),
  };
}

module.exports = {
  RETURN_WINDOW_MS,
  APPROACHING_WINDOW_MS,
  DAILY_PENALTY_RATE_PERCENT,
  DECISION_REQUIRED_STATUSES,
  getUnpaidPenaltyPaise,
  getEnhancedReturnTotalPaise,
  istDateKey,
  addDaysExact,
  getCompanyAccountsAdminIds,
  resolveReportingManagerForDefer,
  recordEnhancedCredit,
  markCreditReversedByTxn,
  getCreditsRequiringDecision,
  normalizeDecisionMap,
  validateLodgingDecision,
  applyLodgingDecision,
  onLodgingClaimPaid,
  onLodgingClaimRejectedOrDeleted,
  decideDeferRequest,
  linkReturnRequestToEnhancedCredit,
  onEnhancedReturnApproved,
  onEnhancedReturnRejectedOrDeleted,
  runDailyPenaltyCycle,
  serializeCredit,
  serializeDeferRequest,
  serializePenalty,
  getEmployeeEnhancedSummary,
};
