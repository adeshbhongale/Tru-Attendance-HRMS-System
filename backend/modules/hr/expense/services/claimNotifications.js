const notificationService = require('../../../../services/notificationService');
const Notification = require('../../../../models/Notification');
const EmployeeNotification = require('../../../../models/EmployeeNotification');
const finance = require('./financeApprovalService');
const approvers = require('./approverService');
const { formatINR } = require('./claimRules');

/**
 * Approval notifications for expense claims (in-app feed + push).
 * - Submitted claim awaiting 1st approval  -> Reporting Manager (managerApproval.approver)
 * - 1st approval done, awaiting 2nd approval -> CFO / Finance Head (financeApproval.approver)
 * Covers Full Payment, Stock Purchase and Other expense claims.
 * Never throws: a notification failure must not break the claim workflow.
 */

const idOf = (v) => (v && (v._id || v)) || null;

function claimKindLabel(claim) {
  if (claim?.fullPayment?.requested || claim?.managerApproval?.kind === 'FULL_PAYMENT') return 'Full Payment';
  if (finance.isStockPurchaseClaim(claim)) return 'Stock Purchase';
  return 'Other Expense';
}

function employeeName(claim, fallback) {
  const sub = claim?.submittedBy;
  return (sub && typeof sub === 'object' && sub.name) || claim?.submittedByName || fallback || 'An employee';
}

async function send({ recipient, title, description, templateDescription, claim, stage, io }) {
  if (!recipient) return null;
  const notification = await notificationService.createAndSendNotification({
    title,
    description,
    type: 'general notification',
    autoType: null,
    frequency: 'Instant',
    targetType: 'Specific Employees',
    employees: [recipient],
    companyId: idOf(claim.companyId) || null,
    isAuto: true,
    data: {
      screen: 'OtherApprovals',
      claimId: String(claim._id),
      claimNumber: String(claim.claimNumber || ''),
      approvalStage: stage,
    },
  }, io);
  // The shared Office Setup record keeps a generic text; the claim-specific message lives only in the
  // recipient's own feed / push (the service copies the last message onto the shared record).
  if (notification?._id && templateDescription) {
    await Notification.updateOne({ _id: notification._id }, { $set: { description: templateDescription } }).catch(() => {});
  }
  return notification;
}

/** Claim submitted and waiting for the Reporting Manager's (1st) approval. */
async function notifyApprovalRequested(req, claim) {
  try {
    if (!claim || claim.status !== 'APPROVAL_PENDING') return;
    const ma = claim.managerApproval || {};
    if (ma.status !== 'PENDING') return;
    const recipientSet = new Set();
    if (Array.isArray(ma.approvers) && ma.approvers.length > 0) {
      ma.approvers.forEach((s) => {
        if (String(s?.status || 'PENDING').toUpperCase() === 'PENDING') {
          const rid = idOf(s.approver);
          if (rid && String(rid) !== String(req.user?._id)) recipientSet.add(String(rid));
        }
      });
    } else {
      const r0 = idOf(ma.approver);
      if (r0 && String(r0) !== String(req.user?._id)) recipientSet.add(String(r0));
    }
    const recipients = Array.from(recipientSet);
    if (recipients.length === 0) return;
    const kind = claimKindLabel(claim);
    const amount = formatINR(claim.grandRequested || 0);
    const isFull = kind === 'Full Payment';
    await Promise.all(recipients.map((recipient) => send({
      recipient,
      title: 'Expense Claim Approval Request 📋',
      description: `${employeeName(claim, req.user?.name)} submitted a ${kind} claim ${claim.claimNumber || ''} of ${amount}${isFull ? ` (policy allows ${formatINR(claim.grandAllowed || 0)})` : ''}. Please review and approve.`,
      templateDescription: 'Sent automatically to the Reporting Manager / Departmental VP when a Full Payment / Stock Purchase / Other expense claim is submitted for approval.',
      claim,
      stage: 'MANAGER',
      io: req.app?.get?.('io') || null,
    })));
  } catch (err) {
    console.error('[Expense Claim Notification] approval request failed:', err.message);
  }
}

/** Reporting Manager approved; claim forwarded to the CFO / Finance Head for the 2nd approval. */
async function notifyFinanceApprovalRequested(req, claim) {
  try {
    if (!claim) return;
    const fin = claim.financeApproval || {};
    if (fin.status !== 'PENDING') return;
    const recipient = idOf(fin.approver);
    if (!recipient) return;
    const kind = claimKindLabel(claim);
    const firstRoleLabel = approvers.getApproverRoleLabel(claim.managerApproval?.approverRole);
    await send({
      recipient,
      title: 'Expense Claim CFO Approval Request 📋',
      description: `${kind} claim ${claim.claimNumber || ''} of ${formatINR(claim.grandRequested || 0)} by ${employeeName(claim)} was approved by ${req.user?.name || `the ${firstRoleLabel}`} (${firstRoleLabel} - 1st approval) and is awaiting your approval as CFO / Finance Head.`,
      templateDescription: 'Sent automatically to the CFO / Finance Head when a Full Payment / Stock Purchase claim is approved at 1st approval and awaits CFO approval.',
      claim,
      stage: 'FINANCE',
      io: req.app?.get?.('io') || null,
    });
  } catch (err) {
    console.error('[Expense Claim Notification] CFO approval request failed:', err.message);
  }
}

/**
 * Lodging (accommodation) claim submitted with other employees added as accommodation partners:
 * each added employee (not the submitter) is told who added them and for which stay.
 * Sent once per employee per claim (employees newly added on a later resubmission are also notified).
 */
async function notifyAccommodationAdded(req, claim) {
  try {
    if (!claim || String(claim.claimMode || '').toUpperCase() !== 'LODGING') return;
    if (String(claim.status || '').toUpperCase() === 'DRAFT') return;
    const submitterId = String(idOf(claim.submittedBy) || req.user?._id || '');
    const recipients = [...new Set((claim.employeeClaims || [])
      .map((ec) => String(idOf(ec?.employee?.employeeId) || ''))
      .filter((id) => id && id !== submitterId))];
    if (!recipients.length) return;

    // Skip employees already notified for this claim
    const already = await EmployeeNotification.find({
      employeeId: { $in: recipients },
      'metadata.claimId': String(claim._id),
      'metadata.notifyKind': 'LODGING_ACCOMMODATION',
    }).distinct('employeeId');
    const done = new Set(already.map(String));
    const pending = recipients.filter((id) => !done.has(id));
    if (!pending.length) return;

    const fmt = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : '');
    const from = fmt(claim.fromDate);
    const to = fmt(claim.toDate);
    const nights = Number(claim.lodgingNights ?? claim.numberOfNights) || 0;
    const place = String(claim.trip?.destination || '').trim();
    const stay = `${from && to ? ` for the stay ${from} to ${to}` : ''}${nights ? ` (${nights} night${nights > 1 ? 's' : ''})` : ''}${place ? ` at ${place}` : ''}`;
    const others = (claim.employeeClaims || [])
      .map((ec) => ec?.employee?.name)
      .filter(Boolean);

    await notificationService.createAndSendNotification({
      title: 'Added to Lodging Claim 🏨',
      description: `${employeeName(claim, req.user?.name)} added you as an accommodation partner in Lodging claim ${claim.claimNumber || ''}${stay}.${others.length > 1 ? ` Sharing with: ${others.join(', ')}.` : ''}`,
      type: 'general notification',
      autoType: null,
      frequency: 'Instant',
      targetType: 'Specific Employees',
      employees: pending,
      companyId: idOf(claim.companyId) || null,
      isAuto: true,
      data: {
        screen: 'ExpenseClaimDetail',
        claimId: String(claim._id),
        claimNumber: String(claim.claimNumber || ''),
        notifyKind: 'LODGING_ACCOMMODATION',
      },
    }, req.app?.get?.('io') || null).then(async (n) => {
      if (n?._id) {
        await Notification.updateOne({ _id: n._id }, {
          $set: { description: 'Sent automatically to employees added as accommodation partners when a Lodging claim is submitted.' },
        }).catch(() => {});
      }
    });
  } catch (err) {
    console.error('[Expense Claim Notification] accommodation notification failed:', err.message);
  }
}

async function sendPettyCashNotice({ recipient, companyId, title, description, templateDescription, data, io }) {
  if (!recipient) return null;
  const notification = await notificationService.createAndSendNotification({
    title,
    description,
    type: 'general notification',
    autoType: null,
    frequency: 'Instant',
    targetType: 'Specific Employees',
    employees: [recipient],
    companyId: idOf(companyId) || null,
    isAuto: true,
    data,
  }, io);
  if (notification?._id && templateDescription) {
    await Notification.updateOne({ _id: notification._id }, { $set: { description: templateDescription } }).catch(() => {});
  }
  return notification;
}

/** Employee requested a petty cash advance from a designated Team Lead -> notify Team Lead (opens OtherApprovals). */
async function notifyTeamLeadAdvanceRequested(req, requestDoc, employeeNameStr) {
  try {
    if (!requestDoc || requestDoc.providerType !== 'TEAM_LEAD' || !requestDoc.providerEmployeeId) return;
    const amt = formatINR((Number(requestDoc.requestedAmountPaise) || 0) / 100);
    const who = employeeNameStr || req.user?.name || 'An employee';
    await sendPettyCashNotice({
      recipient: idOf(requestDoc.providerEmployeeId),
      companyId: requestDoc.companyId,
      title: 'Petty Cash Advance Request 💰',
      description: `${who} requested a petty cash advance of ${amt} from you. Reason: ${requestDoc.reason || '—'}. Open Other Approvals to respond.`,
      templateDescription: 'Sent automatically to a designated Team Lead when an employee requests a petty cash advance.',
      data: {
        screen: 'OtherApprovals',
        requestId: String(requestDoc._id),
        notifyKind: 'PETTY_CASH_TL_REQUEST',
      },
      io: req.app?.get?.('io') || null,
    });
  } catch (err) {
    console.error('[PettyCash Notification] TL request notify failed:', err.message);
  }
}

/** Team Lead submitted advance amount + proof + remark -> notify requesting Employee to accept (opens PettyCashWallet -> Enhancements). */
async function notifyEmployeeAdvanceSubmitted(req, requestDoc, teamLeadNameStr) {
  try {
    if (!requestDoc || !requestDoc.employeeId) return;
    const amt = formatINR((Number(requestDoc.approvedAmountPaise) || 0) / 100);
    const who = teamLeadNameStr || req.user?.name || requestDoc.providerEmployeeName || 'Team Lead';
    await sendPettyCashNotice({
      recipient: idOf(requestDoc.employeeId),
      companyId: requestDoc.companyId,
      title: 'Petty Cash Advance Ready to Accept ✅',
      description: `${who} sent you a petty cash advance of ${amt}${requestDoc.tlRemarks ? ` (${requestDoc.tlRemarks})` : ''}. Open Petty Cash Wallet to accept and receive it.`,
      templateDescription: 'Sent automatically to the employee when a Team Lead submits a petty cash advance for acceptance.',
      data: {
        screen: 'PettyCashWallet',
        tab: 'enhance_requests',
        requestId: String(requestDoc._id),
        notifyKind: 'PETTY_CASH_TL_SUBMITTED',
      },
      io: req.app?.get?.('io') || null,
    });
  } catch (err) {
    console.error('[PettyCash Notification] employee submit notify failed:', err.message);
  }
}

/** Team Lead rejected the petty cash advance request -> notify requesting Employee. */
async function notifyTeamLeadAdvanceRejected(req, requestDoc, teamLeadNameStr) {
  try {
    if (!requestDoc || !requestDoc.employeeId) return;
    const amt = formatINR((Number(requestDoc.requestedAmountPaise) || 0) / 100);
    const who = teamLeadNameStr || req.user?.name || requestDoc.providerEmployeeName || 'Team Lead';
    await sendPettyCashNotice({
      recipient: idOf(requestDoc.employeeId),
      companyId: requestDoc.companyId,
      title: 'Petty Cash Advance Request Rejected ❌',
      description: `${who} rejected your petty cash advance request of ${amt}. Reason: ${requestDoc.tlRemarks || requestDoc.remarks || '—'}.`,
      templateDescription: 'Sent automatically to the employee when a Team Lead rejects a petty cash advance request.',
      data: {
        screen: 'PettyCashWallet',
        tab: 'enhance_requests',
        requestId: String(requestDoc._id),
        notifyKind: 'PETTY_CASH_TL_REJECTED',
      },
      io: req.app?.get?.('io') || null,
    });
  } catch (err) {
    console.error('[PettyCash Notification] TL reject notify failed:', err.message);
  }
}

/** Employee accepted the Team Lead advance -> notify both Team Lead (deducted) and Employee (credited). */
async function notifyAdvanceAccepted(req, requestDoc, { empName, tlName } = {}) {
  try {
    if (!requestDoc) return;
    const amt = formatINR((Number(requestDoc.approvedAmountPaise) || 0) / 100);
    const io = req.app?.get?.('io') || null;
    const eName = empName || req.user?.name || 'Employee';
    const tName = tlName || requestDoc.providerEmployeeName || 'Team Lead';

    await Promise.all([
      requestDoc.providerEmployeeId ? sendPettyCashNotice({
        recipient: idOf(requestDoc.providerEmployeeId),
        companyId: requestDoc.companyId,
        title: 'Petty Cash Advance Accepted 💸',
        description: `${eName} accepted your petty cash advance of ${amt}. ${amt} has been deducted from your Petty Cash Wallet.`,
        templateDescription: 'Sent automatically to the Team Lead when an employee accepts a petty cash advance.',
        data: {
          screen: 'PettyCashWallet',
          tab: 'ledger',
          requestId: String(requestDoc._id),
          notifyKind: 'PETTY_CASH_TL_ACCEPTED',
        },
        io,
      }) : null,
      requestDoc.employeeId ? sendPettyCashNotice({
        recipient: idOf(requestDoc.employeeId),
        companyId: requestDoc.companyId,
        title: 'Petty Cash Wallet Credited 💰',
        description: `${amt} petty cash advance from ${tName} has been credited to your Petty Cash Wallet.`,
        templateDescription: 'Sent automatically to the employee when a Team Lead petty cash advance is credited.',
        data: {
          screen: 'PettyCashWallet',
          tab: 'ledger',
          requestId: String(requestDoc._id),
          notifyKind: 'PETTY_CASH_EMP_CREDITED',
        },
        io,
      }) : null,
    ]);
  } catch (err) {
    console.error('[PettyCash Notification] accept notify failed:', err.message);
  }
}

/** Employee requested to return petty cash to a designated Team Lead -> notify Team Lead (opens OtherApprovals). */
async function notifyTeamLeadReturnRequested(req, returnDoc, employeeNameStr) {
  try {
    if (!returnDoc || returnDoc.recipientType !== 'TEAM_LEAD' || !returnDoc.recipientEmployeeId) return;
    const amt = formatINR((Number(returnDoc.requestedAmountPaise) || 0) / 100);
    const who = employeeNameStr || req.user?.name || 'An employee';
    await sendPettyCashNotice({
      recipient: idOf(returnDoc.recipientEmployeeId),
      companyId: returnDoc.companyId,
      title: 'Petty Cash Return Request ↩️',
      description: `${who} sent a petty cash return request of ${amt} to you with payment proof. Open Other Approvals to accept or reject.`,
      templateDescription: 'Sent automatically to a designated Team Lead when an employee submits a petty cash return request to them.',
      data: {
        screen: 'OtherApprovals',
        requestId: String(returnDoc._id),
        notifyKind: 'PETTY_CASH_TL_RETURN_REQUEST',
      },
      io: req.app?.get?.('io') || null,
    });
  } catch (err) {
    console.error('[PettyCash Notification] TL return request notify failed:', err.message);
  }
}

/** Team Lead accepted the petty cash return -> notify both Employee (deducted) and Team Lead (credited). */
async function notifyReturnAcceptedByTeamLead(req, returnDoc, { empName, tlName } = {}) {
  try {
    if (!returnDoc) return;
    const amt = formatINR((Number(returnDoc.approvedAmountPaise || returnDoc.requestedAmountPaise) || 0) / 100);
    const io = req.app?.get?.('io') || null;
    const eName = empName || 'Employee';
    const tName = tlName || req.user?.name || returnDoc.recipientEmployeeName || 'Team Lead';
    await Promise.all([
      returnDoc.employeeId ? sendPettyCashNotice({
        recipient: idOf(returnDoc.employeeId),
        companyId: returnDoc.companyId,
        title: 'Petty Cash Return Accepted ✅',
        description: `${tName} accepted your petty cash return of ${amt}. ${amt} has been deducted from your Petty Cash Wallet.`,
        templateDescription: 'Sent automatically to the employee when a Team Lead accepts their petty cash return request.',
        data: {
          screen: 'PettyCashWallet',
          tab: 'ledger',
          requestId: String(returnDoc._id),
          notifyKind: 'PETTY_CASH_TL_RETURN_ACCEPTED',
        },
        io,
      }) : null,
      returnDoc.recipientEmployeeId ? sendPettyCashNotice({
        recipient: idOf(returnDoc.recipientEmployeeId),
        companyId: returnDoc.companyId,
        title: 'Petty Cash Return Credited 💰',
        description: `${amt} returned by ${eName} has been added to your Petty Cash Wallet.`,
        templateDescription: 'Sent automatically to the Team Lead when a petty cash return from an employee is credited.',
        data: {
          screen: 'PettyCashWallet',
          tab: 'ledger',
          requestId: String(returnDoc._id),
          notifyKind: 'PETTY_CASH_TL_RETURN_CREDITED',
        },
        io,
      }) : null,
    ]);
  } catch (err) {
    console.error('[PettyCash Notification] TL return accept notify failed:', err.message);
  }
}

/** Team Lead rejected the petty cash return -> notify requesting Employee. */
async function notifyTeamLeadReturnRejected(req, returnDoc, tlName) {
  try {
    if (!returnDoc || !returnDoc.employeeId) return;
    const amt = formatINR((Number(returnDoc.requestedAmountPaise) || 0) / 100);
    const who = tlName || req.user?.name || returnDoc.recipientEmployeeName || 'Team Lead';
    await sendPettyCashNotice({
      recipient: idOf(returnDoc.employeeId),
      companyId: returnDoc.companyId,
      title: 'Petty Cash Return Rejected ❌',
      description: `${who} rejected your petty cash return request of ${amt}. Reason: ${returnDoc.reviewRemarks || '—'}.`,
      templateDescription: 'Sent automatically to the employee when a Team Lead rejects a petty cash return request.',
      data: {
        screen: 'PettyCashWallet',
        tab: 'return_requests',
        requestId: String(returnDoc._id),
        notifyKind: 'PETTY_CASH_TL_RETURN_REJECTED',
      },
      io: req.app?.get?.('io') || null,
    });
  } catch (err) {
    console.error('[PettyCash Notification] TL return reject notify failed:', err.message);
  }
}

// ─── Enhanced Petty Cash Return & Daily Penalty Notifications ────────────────

const fmtISTDateTime = (d) => {
  if (!d) return '';
  try {
    return new Date(d).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return new Date(d).toISOString();
  }
};

async function sendToMany({ recipients = [], companyId, title, description, templateDescription, data, io }) {
  const unique = [...new Set((recipients || []).map((r) => String(idOf(r) || '')).filter(Boolean))];
  if (!unique.length) return;
  await Promise.all(unique.map((recipient) => sendPettyCashNotice({
    recipient,
    companyId,
    title,
    description,
    templateDescription,
    data,
    io,
  }).catch(() => null)));
}

/** 1. Enhanced petty cash credited to employee (Company enhancement fulfillment). */
async function notifyEnhancedPettyCashCredited({ companyId, employeeId, amountPaise, creditId, io }) {
  try {
    if (!employeeId) return;
    const amt = formatINR((Number(amountPaise) || 0) / 100);
    await sendPettyCashNotice({
      recipient: idOf(employeeId),
      companyId,
      title: 'Enhanced Petty Cash Credited 💰',
      description: `Enhanced petty cash of ${amt} has been credited to your wallet. You will be prompted to Return or Defer it when you submit your next Lodging Claim.`,
      templateDescription: 'Sent automatically to the employee when Enhanced Petty Cash is credited.',
      data: {
        screen: 'PettyCashWallet',
        tab: 'enhanced',
        creditId: creditId ? String(creditId) : '',
        notifyKind: 'ENHANCED_PC_CREDITED',
      },
      io,
    });
  } catch (err) {
    console.error('[EnhancedPC Notification] credited notify failed:', err.message);
  }
}

/** 2. Lodging claim paid -> 2-day return countdown started for employee. */
async function notifyEnhancedReturnDeadlineStarted({ companyId, credit, claimNumber, io }) {
  try {
    if (!credit?.employeeId) return;
    const amt = formatINR((Number(credit.outstandingAmountPaise) || 0) / 100);
    const dueStr = fmtISTDateTime(credit.returnDeadlineAt);
    await sendPettyCashNotice({
      recipient: idOf(credit.employeeId),
      companyId,
      title: 'Enhanced Petty Cash Return Due (2 Days) ⏳',
      description: `Your Lodging Claim ${claimNumber || ''} has been marked Paid. Please return the complete enhanced petty cash of ${amt} by ${dueStr} to avoid a 10% daily penalty.`,
      templateDescription: 'Sent automatically to the employee when their Lodging Claim is paid and the 2-day enhanced petty cash return window starts.',
      data: {
        screen: 'PettyCashWallet',
        tab: 'enhanced',
        creditId: String(credit._id),
        notifyKind: 'ENHANCED_PC_DEADLINE_STARTED',
      },
      io,
    });
  } catch (err) {
    console.error('[EnhancedPC Notification] deadline started notify failed:', err.message);
  }
}

/** 3. Defer request sent to Reporting Manager (opens Other Approvals). */
async function notifyEnhancedDeferRequested({ companyId, deferRequest, employeeName: empName, io }) {
  try {
    if (!deferRequest?.reportingManagerId) return;
    const amt = formatINR((Number(deferRequest.outstandingAmountPaise) || 0) / 100);
    await sendPettyCashNotice({
      recipient: idOf(deferRequest.reportingManagerId),
      companyId,
      title: 'Enhanced Petty Cash Defer Request 📋',
      description: `${empName || 'An employee'} requested to defer returning Enhanced Petty Cash of ${amt} (Lodging Claim ${deferRequest.lodgingClaimNumber || ''}). Open Other Approvals to Approve or Reject.`,
      templateDescription: 'Sent automatically to the Reporting Manager when an employee requests to defer Enhanced Petty Cash return.',
      data: {
        screen: 'OtherApprovals',
        deferRequestId: String(deferRequest._id),
        notifyKind: 'ENHANCED_PC_DEFER_REQUESTED',
      },
      io,
    });
  } catch (err) {
    console.error('[EnhancedPC Notification] defer requested notify failed:', err.message);
  }
}

/** 4. Defer request approved -> notify Employee. */
async function notifyEnhancedDeferApproved({ companyId, employeeId, deferRequest, managerName, io }) {
  try {
    if (!employeeId) return;
    const amt = formatINR((Number(deferRequest?.outstandingAmountPaise) || 0) / 100);
    await sendPettyCashNotice({
      recipient: idOf(employeeId),
      companyId,
      title: 'Enhanced Petty Cash Defer Approved ✅',
      description: `${managerName || 'Your Reporting Manager'} approved your request to defer returning Enhanced Petty Cash of ${amt}. This amount remains outstanding and will be prompted again on your next Lodging Claim.`,
      templateDescription: 'Sent automatically to the employee when their Reporting Manager approves an Enhanced Petty Cash defer request.',
      data: {
        screen: 'PettyCashWallet',
        tab: 'enhanced',
        deferRequestId: deferRequest?._id ? String(deferRequest._id) : '',
        notifyKind: 'ENHANCED_PC_DEFER_APPROVED',
      },
      io,
    });
  } catch (err) {
    console.error('[EnhancedPC Notification] defer approved notify failed:', err.message);
  }
}

/** 5. Accounts Admin notified about Defer approval. */
async function notifyAccountsEnhancedDeferApproved({ companyId, accountsAdminIds, deferRequest, employeeName: empName, managerName, io }) {
  try {
    const amt = formatINR((Number(deferRequest?.outstandingAmountPaise) || 0) / 100);
    await sendToMany({
      recipients: accountsAdminIds,
      companyId,
      title: 'Enhanced Petty Cash Return Deferred ℹ️',
      description: `${empName || 'An employee'}'s request to defer returning Enhanced Petty Cash of ${amt} was approved by ${managerName || 'Reporting Manager'}. Amount remains tracked as outstanding.`,
      templateDescription: 'Sent automatically to Accounts Admin when a Reporting Manager approves an Enhanced Petty Cash defer request.',
      data: {
        screen: 'PettyCashManagement',
        deferRequestId: deferRequest?._id ? String(deferRequest._id) : '',
        notifyKind: 'ENHANCED_PC_ACCOUNTS_DEFER_APPROVED',
      },
      io,
    });
  } catch (err) {
    console.error('[EnhancedPC Notification] accounts defer approved notify failed:', err.message);
  }
}

/** 6. Defer request rejected -> notify Employee AND Accounts Admin with 2-day deadline. */
async function notifyEnhancedDeferRejected({ companyId, employeeId, accountsAdminIds, deferRequest, employeeName: empName, managerName, returnDeadlineAt, io }) {
  try {
    const amt = formatINR((Number(deferRequest?.outstandingAmountPaise) || 0) / 100);
    const dueStr = fmtISTDateTime(returnDeadlineAt);
    const reason = deferRequest?.decisionRemarks ? ` Reason: ${deferRequest.decisionRemarks}.` : '';
    await Promise.all([
      employeeId ? sendPettyCashNotice({
        recipient: idOf(employeeId),
        companyId,
        title: 'Enhanced Petty Cash Defer Rejected ❌',
        description: `${managerName || 'Your Reporting Manager'} rejected your defer request for ${amt}.${reason} You must return the complete amount by ${dueStr} or a 10% daily penalty will apply.`,
        templateDescription: 'Sent automatically to the employee when their Enhanced Petty Cash defer request is rejected.',
        data: {
          screen: 'PettyCashWallet',
          tab: 'enhanced',
          deferRequestId: deferRequest?._id ? String(deferRequest._id) : '',
          notifyKind: 'ENHANCED_PC_DEFER_REJECTED',
        },
        io,
      }) : null,
      sendToMany({
        recipients: accountsAdminIds,
        companyId,
        title: 'Enhanced Petty Cash Defer Rejected — Return Due ⏰',
        description: `${managerName || 'Reporting Manager'} rejected ${empName || 'Employee'}'s defer request for ${amt}. 2-day return deadline is ${dueStr}.`,
        templateDescription: 'Sent automatically to Accounts Admin when an Enhanced Petty Cash defer request is rejected.',
        data: {
          screen: 'PettyCashManagement',
          deferRequestId: deferRequest?._id ? String(deferRequest._id) : '',
          notifyKind: 'ENHANCED_PC_ACCOUNTS_DEFER_REJECTED',
        },
        io,
      }),
    ]);
  } catch (err) {
    console.error('[EnhancedPC Notification] defer rejected notify failed:', err.message);
  }
}

/** 7. Two-day return deadline approaching -> notify Employee. */
async function notifyEnhancedDeadlineApproaching({ companyId, credit, io }) {
  try {
    if (!credit?.employeeId) return;
    const amt = formatINR((Number(credit.outstandingAmountPaise) || 0) / 100);
    const dueStr = fmtISTDateTime(credit.returnDeadlineAt);
    await sendPettyCashNotice({
      recipient: idOf(credit.employeeId),
      companyId,
      title: 'Enhanced Petty Cash Deadline Approaching ⚠️',
      description: `Reminder: Your 2-day deadline to return Enhanced Petty Cash of ${amt} is ${dueStr}. Submit your complete return request to Accounts before the deadline to avoid a 10% daily penalty.`,
      templateDescription: 'Sent automatically when the 2-day Enhanced Petty Cash return deadline is approaching.',
      data: {
        screen: 'PettyCashWallet',
        tab: 'enhanced',
        creditId: String(credit._id),
        notifyKind: 'ENHANCED_PC_DEADLINE_APPROACHING',
      },
      io,
    });
  } catch (err) {
    console.error('[EnhancedPC Notification] deadline approaching notify failed:', err.message);
  }
}

/** 8. Two-day return deadline expired -> notify Employee & Accounts Admin. */
async function notifyEnhancedDeadlineExpired({ companyId, accountsAdminIds, employeeName: empName, credit, io }) {
  try {
    const amt = formatINR((Number(credit?.outstandingAmountPaise) || 0) / 100);
    const dueStr = fmtISTDateTime(credit?.returnDeadlineAt);
    await Promise.all([
      credit?.employeeId ? sendPettyCashNotice({
        recipient: idOf(credit.employeeId),
        companyId,
        title: 'Enhanced Petty Cash Return Deadline Expired 🚨',
        description: `Your 2-day deadline (${dueStr}) to return Enhanced Petty Cash of ${amt} has expired. A daily 10% penalty will now apply until you submit your complete return request.`,
        templateDescription: 'Sent automatically to the employee when their Enhanced Petty Cash 2-day return deadline expires.',
        data: {
          screen: 'PettyCashWallet',
          tab: 'enhanced',
          creditId: String(credit._id),
          notifyKind: 'ENHANCED_PC_DEADLINE_EXPIRED',
        },
        io,
      }) : null,
      sendToMany({
        recipients: accountsAdminIds,
        companyId,
        title: 'Enhanced Petty Cash Overdue 🚨',
        description: `${empName || 'An employee'} missed the 2-day return deadline (${dueStr}) for Enhanced Petty Cash of ${amt}. Daily 10% penalty applies.`,
        templateDescription: 'Sent automatically to Accounts Admin when an employee misses the 2-day Enhanced Petty Cash return deadline.',
        data: {
          screen: 'PettyCashManagement',
          creditId: String(credit._id),
          notifyKind: 'ENHANCED_PC_ACCOUNTS_DEADLINE_EXPIRED',
        },
        io,
      }),
    ]);
  } catch (err) {
    console.error('[EnhancedPC Notification] deadline expired notify failed:', err.message);
  }
}

/** 9. Daily 10% penalty applied -> notify Employee & Accounts Admin. */
async function notifyEnhancedPenaltyApplied({ companyId, accountsAdminIds, employeeName: empName, credit, penalty, io }) {
  try {
    const penAmt = formatINR((Number(penalty?.penaltyAmountPaise) || 0) / 100);
    const outAmt = formatINR((Number(credit?.outstandingAmountPaise) || 0) / 100);
    const totPen = formatINR((Number(credit?.totalPenaltyPaise) || 0) / 100);
    await Promise.all([
      credit?.employeeId ? sendPettyCashNotice({
        recipient: idOf(credit.employeeId),
        companyId,
        title: `Daily Petty Cash Penalty Applied (${penAmt}) ⚠️`,
        description: `A daily 10% penalty of ${penAmt} has been applied for ${penalty?.penaltyDate || 'today'} on your overdue Enhanced Petty Cash (${outAmt}). Total accumulated penalty: ${totPen}.`,
        templateDescription: 'Sent automatically to the employee when a daily 10% Enhanced Petty Cash penalty is applied.',
        data: {
          screen: 'PettyCashWallet',
          tab: 'enhanced',
          creditId: String(credit._id),
          penaltyId: penalty?._id ? String(penalty._id) : '',
          notifyKind: 'ENHANCED_PC_PENALTY_APPLIED',
        },
        io,
      }) : null,
      sendToMany({
        recipients: accountsAdminIds,
        companyId,
        title: `Enhanced Petty Cash Penalty Applied (${penAmt})`,
        description: `Daily 10% penalty of ${penAmt} applied to ${empName || 'Employee'} for ${penalty?.penaltyDate || 'today'} on outstanding ${outAmt}. Total penalty: ${totPen}.`,
        templateDescription: 'Sent automatically to Accounts Admin when a daily 10% Enhanced Petty Cash penalty is applied.',
        data: {
          screen: 'PettyCashManagement',
          creditId: String(credit._id),
          notifyKind: 'ENHANCED_PC_ACCOUNTS_PENALTY_APPLIED',
        },
        io,
      }),
    ]);
  } catch (err) {
    console.error('[EnhancedPC Notification] penalty applied notify failed:', err.message);
  }
}

/** 10. Return request submitted to Accounts -> notify Accounts Admin & Employee. */
async function notifyEnhancedReturnSubmitted({ companyId, employeeId, accountsAdminIds, employeeName: empName, credit, returnRequest, io }) {
  try {
    const amt = formatINR((Number(returnRequest?.requestedAmountPaise) || 0) / 100);
    await Promise.all([
      sendToMany({
        recipients: accountsAdminIds,
        companyId,
        title: 'Enhanced Petty Cash Return Request Submitted ↩️',
        description: `${empName || 'An employee'} submitted a return request for Enhanced Petty Cash of ${amt}. Please verify receipt and confirm in Petty Cash Management.`,
        templateDescription: 'Sent automatically to Accounts Admin when an employee submits an Enhanced Petty Cash return request.',
        data: {
          screen: 'PettyCashManagement',
          returnRequestId: returnRequest?._id ? String(returnRequest._id) : '',
          creditId: credit?._id ? String(credit._id) : '',
          notifyKind: 'ENHANCED_PC_RETURN_SUBMITTED',
        },
        io,
      }),
      employeeId ? sendPettyCashNotice({
        recipient: idOf(employeeId),
        companyId,
        title: 'Enhanced Return Submitted to Accounts 📩',
        description: `Your return request of ${amt} has been submitted to Accounts for confirmation. No daily penalty applies while Accounts reviews your return.`,
        templateDescription: 'Sent automatically to the employee confirming their Enhanced Petty Cash return request was sent to Accounts.',
        data: {
          screen: 'PettyCashWallet',
          tab: 'enhanced',
          creditId: credit?._id ? String(credit._id) : '',
          notifyKind: 'ENHANCED_PC_RETURN_SUBMITTED_EMP',
        },
        io,
      }) : null,
    ]);
  } catch (err) {
    console.error('[EnhancedPC Notification] return submitted notify failed:', err.message);
  }
}

/** 11 & 12. Return confirmed by Accounts & Enhanced Petty Cash fully returned. */
async function notifyEnhancedReturnConfirmed({ companyId, employeeId, credit, approvedAmountPaise, fullyReturned, confirmedByName, io }) {
  try {
    if (!employeeId) return;
    const amt = formatINR((Number(approvedAmountPaise) || 0) / 100);
    await sendPettyCashNotice({
      recipient: idOf(employeeId),
      companyId,
      title: fullyReturned ? 'Enhanced Petty Cash Fully Returned ✅' : 'Enhanced Petty Cash Return Confirmed ✅',
      description: fullyReturned
        ? `${confirmedByName || 'Accounts'} confirmed receipt of ${amt}. Your Enhanced Petty Cash is now fully returned, your balance has been updated, and no further penalties will apply.`
        : `${confirmedByName || 'Accounts'} confirmed partial return of ${amt}. Remaining enhanced balance: ${formatINR((Number(credit?.outstandingAmountPaise) || 0) / 100)}.`,
      templateDescription: 'Sent automatically to the employee when Accounts confirms receipt of Enhanced Petty Cash return.',
      data: {
        screen: 'PettyCashWallet',
        tab: 'enhanced',
        creditId: credit?._id ? String(credit._id) : '',
        notifyKind: fullyReturned ? 'ENHANCED_PC_FULLY_RETURNED' : 'ENHANCED_PC_RETURN_CONFIRMED',
      },
      io,
    });
  } catch (err) {
    console.error('[EnhancedPC Notification] return confirmed notify failed:', err.message);
  }
}

/** Company Enhancement Request created -> notify 1st approver (Reporting Manager, or RM & Dept. VP if same). */
async function notifyCompanyEnhancementRmRequested({ companyId, requestDoc, employeeName: empName, io }) {
  try {
    const recipient = idOf(requestDoc?.rmApproval?.approver);
    if (!recipient) return;
    const amt = formatINR((Number(requestDoc.requestedAmountPaise) || 0) / 100);
    const roleLabel = requestDoc.sameRmAndVp ? 'Reporting Manager & Departmental VP' : 'Reporting Manager (1st Approval)';
    await sendPettyCashNotice({
      recipient,
      companyId,
      title: 'Petty Cash Enhancement Approval Request 💰',
      description: `${empName || 'An employee'} requested a Company Petty Cash Enhancement of ${amt} (${roleLabel}). Reason: ${requestDoc.reason || '—'}. Open Other Approvals to Approve or Reject.`,
      templateDescription: 'Sent automatically to the Reporting Manager when an employee submits a Company Petty Cash Enhancement request.',
      data: {
        screen: 'OtherApprovals',
        requestId: String(requestDoc._id),
        notifyKind: 'PETTY_CASH_ENHANCEMENT_RM_REQUEST',
      },
      io,
    });
  } catch (err) {
    console.error('[PettyCash Notification] RM enhancement request notify failed:', err.message);
  }
}

/** Step 1 RM approved -> notify 2nd approver (Departmental VP) in Other Approvals. */
async function notifyCompanyEnhancementVpRequested({ companyId, requestDoc, employeeName: empName, rmName, io }) {
  try {
    const vpStep = requestDoc?.vpApproval || {};
    const recipientSet = new Set();
    if (Array.isArray(vpStep.approvers) && vpStep.approvers.length > 0) {
      vpStep.approvers.forEach((s) => {
        if (String(s?.status || 'PENDING').toUpperCase() === 'PENDING') {
          const rid = idOf(s.approver);
          if (rid) recipientSet.add(String(rid));
        }
      });
    } else {
      const r0 = idOf(vpStep.approver);
      if (r0) recipientSet.add(String(r0));
    }
    const recipients = Array.from(recipientSet);
    if (recipients.length === 0) return;
    const amt = formatINR((Number(requestDoc.requestedAmountPaise) || 0) / 100);
    await Promise.all(recipients.map((recipient) => sendPettyCashNotice({
      recipient,
      companyId,
      title: 'Petty Cash Enhancement Dept. VP Approval 💰',
      description: `${empName || 'An employee'}'s Company Petty Cash Enhancement request of ${amt}${rmName ? ` was approved by ${rmName} (Reporting Manager)` : ''} and awaits your Departmental VP approval. Open Other Approvals to review.`,
      templateDescription: 'Sent automatically to the Departmental VP when a Company Petty Cash Enhancement request awaits 2nd approval.',
      data: {
        screen: 'OtherApprovals',
        requestId: String(requestDoc._id),
        notifyKind: 'PETTY_CASH_ENHANCEMENT_VP_REQUEST',
      },
      io,
    })));
  } catch (err) {
    console.error('[PettyCash Notification] VP enhancement request notify failed:', err.message);
  }
}

/** Both RM & Dept. VP approved -> notify Accounts Admin(s) and Employee that request reached Accounts. */
async function notifyCompanyEnhancementReadyForAccounts({ companyId, requestDoc, employeeName: empName, accountsAdminIds, deciderName, io }) {
  try {
    const amt = formatINR((Number(requestDoc?.requestedAmountPaise) || 0) / 100);
    await Promise.all([
      sendToMany({
        recipients: accountsAdminIds,
        companyId,
        title: 'Petty Cash Enhancement Approved for Accounts 💰',
        description: `${empName || 'An employee'}'s Company Petty Cash Enhancement request of ${amt} has been approved by Reporting Manager & Departmental VP (${deciderName || 'Approver'}) and is ready in Petty Cash Management.`,
        templateDescription: 'Sent automatically to Accounts Admin when a Company Petty Cash Enhancement clears RM & Dept. VP approvals.',
        data: {
          screen: 'PettyCashManagement',
          requestId: requestDoc?._id ? String(requestDoc._id) : '',
          notifyKind: 'PETTY_CASH_ENHANCEMENT_READY_ACCOUNTS',
        },
        io,
      }),
      requestDoc?.employeeId ? sendPettyCashNotice({
        recipient: idOf(requestDoc.employeeId),
        companyId,
        title: 'Petty Cash Enhancement Forwarded to Accounts ✅',
        description: `Your Company Petty Cash Enhancement request of ${amt} was approved by ${deciderName || 'your approver'} and forwarded to Accounts Admin for credit.`,
        templateDescription: 'Sent automatically to the employee when their Petty Cash Enhancement request clears manager/VP approvals.',
        data: {
          screen: 'PettyCashWallet',
          tab: 'enhance_requests',
          requestId: String(requestDoc._id),
          notifyKind: 'PETTY_CASH_ENHANCEMENT_FORWARDED_ACCOUNTS',
        },
        io,
      }) : null,
    ]);
  } catch (err) {
    console.error('[PettyCash Notification] ready-for-accounts notify failed:', err.message);
  }
}

/** Enhancement request rejected by Reporting Manager or Departmental VP -> notify Employee. */
async function notifyCompanyEnhancementRejected({ companyId, requestDoc, stageLabel, deciderName, remarks, io }) {
  try {
    if (!requestDoc?.employeeId) return;
    const amt = formatINR((Number(requestDoc.requestedAmountPaise) || 0) / 100);
    await sendPettyCashNotice({
      recipient: idOf(requestDoc.employeeId),
      companyId,
      title: 'Petty Cash Enhancement Rejected ❌',
      description: `Your Petty Cash Enhancement request of ${amt} was rejected by ${deciderName || stageLabel || 'Approver'} (${stageLabel || 'Approval'}). Reason: ${remarks || '—'}.`,
      templateDescription: 'Sent automatically to the employee when a Petty Cash Enhancement request is rejected by Reporting Manager or Departmental VP.',
      data: {
        screen: 'PettyCashWallet',
        tab: 'enhance_requests',
        requestId: String(requestDoc._id),
        notifyKind: 'PETTY_CASH_ENHANCEMENT_REJECTED',
      },
      io,
    });
  } catch (err) {
    console.error('[PettyCash Notification] enhancement rejected notify failed:', err.message);
  }
}

module.exports = {
  notifyApprovalRequested,
  notifyFinanceApprovalRequested,
  notifyAccommodationAdded,
  notifyTeamLeadAdvanceRequested,
  notifyEmployeeAdvanceSubmitted,
  notifyTeamLeadAdvanceRejected,
  notifyAdvanceAccepted,
  notifyTeamLeadReturnRequested,
  notifyReturnAcceptedByTeamLead,
  notifyTeamLeadReturnRejected,
  notifyEnhancedPettyCashCredited,
  notifyEnhancedReturnDeadlineStarted,
  notifyEnhancedDeferRequested,
  notifyEnhancedDeferApproved,
  notifyAccountsEnhancedDeferApproved,
  notifyEnhancedDeferRejected,
  notifyEnhancedDeadlineApproaching,
  notifyEnhancedDeadlineExpired,
  notifyEnhancedPenaltyApplied,
  notifyEnhancedReturnSubmitted,
  notifyEnhancedReturnConfirmed,
  notifyCompanyEnhancementRmRequested,
  notifyCompanyEnhancementVpRequested,
  notifyCompanyEnhancementReadyForAccounts,
  notifyCompanyEnhancementRejected,
};
