const LoanApplication = require('../models/LoanApplication');
const { resolveHrUsers, resolveAccountsUsers } = require('./loanApproverService');
const loanNotifications = require('./loanNotifications');

/**
 * Record a cleared EMI installment on active PAID loans when Accounts marks
 * an employee's HR-verified payroll for (month, year) as Paid with screenshot.
 * Closes the loan automatically if all tenureMonths installments are cleared.
 */
async function recordPaidLoanInstallmentForPayroll({
  req,
  companyId,
  employee,
  month,
  year,
  loanAmount = 0,
  insufficientSalaryForLoan = false,
  carriedForwardLoanEmi = 0,
  payrollEntryId = null,
  paidAt = new Date(),
  paidBy = null,
  proofUrl = '',
}) {
  if (!companyId || !employee?._id) return [];

  const empMatch = [{ employee: employee._id }];
  if (employee.userId) empMatch.push({ user: employee.userId });
  if (employee.employeeId) empMatch.push({ employeeCode: String(employee.employeeId).trim().toUpperCase() });

  const paidLoans = await LoanApplication.find({
    companyId,
    status: 'PAID',
    $or: empMatch,
  });

  if (!paidLoans.length) return [];

  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const updatedLoans = [];
  const closedLoans = [];

  for (const loan of paidLoans) {
    const tenure = Math.max(1, Number(loan.tenureMonths) || 1);
    const disbDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
    if (disbDate) {
      const disbIst = new Date(new Date(disbDate).getTime() + istOffsetMs);
      const monthsElapsed =
        (year - disbIst.getUTCFullYear()) * 12 +
        (month - (disbIst.getUTCMonth() + 1));
      if (monthsElapsed < 0) continue;
    }

    // Clause 7.2: If salary before EMI deduction was less than scheduled EMI,
    // no EMI is deducted this month; unpaid EMI + Rs. 1,000 charge carries forward.
    if (insufficientSalaryForLoan) {
      const alreadyCarried = (loan.insufficientSalaryCarryForwards || []).some(
        (c) => Number(c.month) === Number(month) && Number(c.year) === Number(year)
      );
      if (!alreadyCarried) {
        loan.insufficientSalaryCarryForwards.push({
          month: Number(month),
          year: Number(year),
          unpaidEmi: Math.round(Number(carriedForwardLoanEmi || loan.monthlyEmi) || 0),
          chargeAmount: 1000,
          status: 'PENDING',
          recordedAt: paidAt,
        });
        await loan.save();
      }
      updatedLoans.push(loan.toObject());
      continue;
    }

    // Mark any prior PENDING insufficient-salary carry-forwards as RECOVERED
    // and record the recovered installment(s) so tenure does not stretch
    let carryUpdated = false;
    for (const c of loan.insufficientSalaryCarryForwards || []) {
      const isPriorMonth =
        Number(c.year) < Number(year) ||
        (Number(c.year) === Number(year) && Number(c.month) < Number(month));
      if (c.status === 'PENDING' && isPriorMonth) {
        c.status = 'RECOVERED';
        c.recoveredAt = paidAt;
        c.recoveredMonth = Number(month);
        c.recoveredYear = Number(year);
        carryUpdated = true;

        const origRecorded = (loan.paidInstallments || []).some(
          (inst) => Number(inst.month) === Number(c.month) && Number(inst.year) === Number(c.year)
        );
        if (!origRecorded) {
          loan.paidInstallments.push({
            month: Number(c.month),
            year: Number(c.year),
            amount: Math.round(Number(c.unpaidEmi || loan.monthlyEmi) || 0),
            payrollEntryId,
            paidAt,
            paidBy,
            proofUrl: String(proofUrl || '').trim(),
          });
        }
      }
    }

    const alreadyRecorded = (loan.paidInstallments || []).some(
      (inst) => Number(inst.month) === Number(month) && Number(inst.year) === Number(year)
    );
    if (!alreadyRecorded) {
      loan.paidInstallments.push({
        month: Number(month),
        year: Number(year),
        amount: Math.round(Number(loanAmount || loan.monthlyEmi) || 0),
        payrollEntryId,
        paidAt,
        paidBy,
        proofUrl: String(proofUrl || '').trim(),
      });
    }

    if (loan.paidInstallments.length >= tenure && loan.status === 'PAID') {
      loan.status = 'CLOSED';
      loan.closedAt = paidAt;
      loan.closedByPayroll = { month: Number(month), year: Number(year), verifiedAt: paidAt };
      await loan.save();
      closedLoans.push(loan.toObject());
    } else if (!alreadyRecorded || carryUpdated) {
      await loan.save();
    }
    updatedLoans.push(loan.toObject());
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

  return updatedLoans;
}

/**
 * Legacy helper retained for backward compatibility when payroll is verified.
 * Actual EMI clearance & loan closure now happens when Accounts marks payroll Paid.
 */
async function closeCompletedLoansForVerifiedPayroll() {
  return [];
}

module.exports = {
  recordPaidLoanInstallmentForPayroll,
  closeCompletedLoansForVerifiedPayroll,
};
