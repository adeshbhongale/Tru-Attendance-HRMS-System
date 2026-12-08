const LoanApplication = require('../models/LoanApplication');
const { resolveHrUsers, resolveAccountsUsers } = require('./loanApproverService');
const loanNotifications = require('./loanNotifications');

/**
 * When payroll for (month, year) is verified for an employee, check if any active PAID loan
 * has reached its final EMI month (monthsElapsed >= tenureMonths - 1).
 * Atomically transitions status PAID -> CLOSED once and notifies Employee, HR, and Accounts.
 */
async function closeCompletedLoansForVerifiedPayroll({ req, companyId, employee, month, year }) {
  if (!companyId || !employee?._id) return [];

  const empMatch = [{ employee: employee._id }];
  if (employee.userId) empMatch.push({ user: employee.userId });
  if (employee.employeeId) empMatch.push({ employeeCode: String(employee.employeeId).trim().toUpperCase() });

  const paidLoans = await LoanApplication.find({
    companyId,
    status: 'PAID',
    $or: empMatch,
  }).lean();

  if (!paidLoans.length) return [];

  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const closedLoans = [];

  for (const loan of paidLoans) {
    const tenure = Number(loan.tenureMonths) || 0;
    if (tenure <= 0) continue;

    const paidDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
    if (!paidDate) continue;

    const paidIst = new Date(new Date(paidDate).getTime() + istOffsetMs);
    const paidYear = paidIst.getUTCFullYear();
    const paidMonth = paidIst.getUTCMonth() + 1;
    const monthsElapsed = (year - paidYear) * 12 + (month - paidMonth);

    // Final EMI is deducted at monthsElapsed === tenure - 1
    if (monthsElapsed >= tenure - 1) {
      const now = new Date();
      const updated = await LoanApplication.findOneAndUpdate(
        { _id: loan._id, status: 'PAID' },
        {
          $set: {
            status: 'CLOSED',
            closedAt: now,
            closedByPayroll: { month, year, verifiedAt: now },
          },
        },
        { new: true }
      ).lean();

      if (updated) {
        closedLoans.push(updated);
      }
    }
  }

  if (closedLoans.length > 0) {
    const [hrUsers, accountsUsers] = await Promise.all([
      resolveHrUsers(companyId),
      resolveAccountsUsers(companyId),
    ]);
    await Promise.all(
      closedLoans.map((loan) =>
        loanNotifications.notifyLoanClosed(req, loan, { hrUsers, accountsUsers })
      )
    );
  }

  return closedLoans;
}

module.exports = {
  closeCompletedLoansForVerifiedPayroll,
};
