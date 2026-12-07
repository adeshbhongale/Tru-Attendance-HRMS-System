const notificationService = require('../../../../services/notificationService');
const Notification = require('../../../../models/Notification');
const { formatINR } = require('../../expense/services/claimRules');

/**
 * Approval notifications for employee loan applications (in-app feed + push).
 * Reuses the same `notificationService.createAndSendNotification` pattern as Expense `claimNotifications.js`.
 * Never throws: a notification failure must not break the loan workflow.
 */

const idOf = (v) => (v && (v._id || v)) || null;

async function send({ recipients, title, description, templateDescription, loan, stage, screen = 'OtherApprovals', io }) {
  const list = (Array.isArray(recipients) ? recipients : [recipients]).map(idOf).filter(Boolean);
  if (!list.length) return null;

  const notification = await notificationService.createAndSendNotification({
    title,
    description,
    type: 'general notification',
    autoType: null,
    frequency: 'Instant',
    targetType: 'Specific Employees',
    employees: list,
    companyId: idOf(loan.companyId) || null,
    isAuto: true,
    data: {
      screen,
      loanId: String(loan._id),
      applicationNo: String(loan.applicationNo || ''),
      approvalStage: stage,
    },
  }, io);

  if (notification?._id && templateDescription) {
    await Notification.updateOne(
      { _id: notification._id },
      { $set: { description: templateDescription } }
    ).catch(() => {});
  }
  return notification;
}

/** 1. Employee submitted loan -> notify respective Department VP */
async function notifyVpApprovalRequested(req, loan) {
  try {
    if (!loan || loan.status !== 'VP_PENDING') return;
    const recipient = idOf(loan.vpApproval?.approver);
    if (!recipient || String(recipient) === String(req.user?._id)) return;
    const amount = formatINR(loan.requestedAmount || 0);
    await send({
      recipients: [recipient],
      title: 'Loan Approval Request (Dept VP) 📋',
      description: `${loan.employeeName || req.user?.name || 'An employee'} (${loan.department || 'Department'}) applied for a loan ${loan.applicationNo} of ${amount} for ${loan.tenureMonths} months. Please review and approve.`,
      templateDescription: 'Sent automatically to the respective Department VP when an employee submits a loan application.',
      loan,
      stage: 'VP',
      screen: 'OtherApprovals',
      io: req.app?.get?.('io') || null,
    });
  } catch (err) {
    console.error('[Loan Notification] VP approval request failed:', err.message);
  }
}

/** 2. Department VP approved -> notify CEO (Minal madam) */
async function notifyCeoApprovalRequested(req, loan) {
  try {
    if (!loan || loan.status !== 'CEO_PENDING') return;
    const recipient = idOf(loan.ceoApproval?.approver);
    if (!recipient) return;
    const amount = formatINR(loan.vpApproval?.amount || loan.requestedAmount || 0);
    await send({
      recipients: [recipient],
      title: 'Loan Approval Request (CEO) 📋',
      description: `Loan ${loan.applicationNo} of ${amount} by ${loan.employeeName || 'Employee'} (${loan.department || ''}) was approved by ${req.user?.name || 'Department VP'} and is awaiting your CEO approval.`,
      templateDescription: 'Sent automatically to the CEO after the Department VP approves a loan application.',
      loan,
      stage: 'CEO',
      screen: 'OtherApprovals',
      io: req.app?.get?.('io') || null,
    });
  } catch (err) {
    console.error('[Loan Notification] CEO approval request failed:', err.message);
  }
}

/** 3. CEO approved -> notify Accounts for payment */
async function notifyAccountsPaymentRequested(req, loan, accountsUsers = []) {
  try {
    if (!loan || loan.status !== 'ACCOUNTS_PENDING') return;
    const recipients = accountsUsers.map((u) => idOf(u)).filter(Boolean);
    if (!recipients.length) return;
    const amount = formatINR(loan.sanctionedAmount || loan.requestedAmount || 0);
    await send({
      recipients,
      title: 'Loan Sanctioned — Ready for Payment 💰',
      description: `Loan ${loan.applicationNo} of ${amount} for ${loan.employeeName || 'Employee'} was approved by CEO ${req.user?.name || ''} and is pending Accounts disbursement.`,
      templateDescription: 'Sent automatically to Accounts when the CEO approves a loan application for payment.',
      loan,
      stage: 'ACCOUNTS',
      screen: 'OtherApprovals',
      io: req.app?.get?.('io') || null,
    });
  } catch (err) {
    console.error('[Loan Notification] Accounts payment request failed:', err.message);
  }
}

/** Notify applicant employee about stage progress, rejection, or payment */
async function notifyApplicantStatus(req, loan, { title, description, stage }) {
  try {
    const recipient = idOf(loan?.user);
    if (!recipient) return;
    await send({
      recipients: [recipient],
      title,
      description,
      templateDescription: 'Sent automatically to the employee when their loan application status updates.',
      loan,
      stage,
      screen: 'LoanCalculator',
      io: req.app?.get?.('io') || null,
    });
  } catch (err) {
    console.error('[Loan Notification] Applicant status notify failed:', err.message);
  }
}

module.exports = {
  notifyVpApprovalRequested,
  notifyCeoApprovalRequested,
  notifyAccountsPaymentRequested,
  notifyApplicantStatus,
};
