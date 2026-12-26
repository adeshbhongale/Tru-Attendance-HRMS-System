const mongoose = require('mongoose');
const LoanApplication = require('../models/LoanApplication');
const Employee = require('../../../../models/Employee');
const User = require('../../../../models/User');
const Company = require('../../../../models/Company');
const access = require('../../expense/services/expenseAccess');
const { formatINR } = require('../../expense/services/claimRules');
const { generateSanctionLetterPdf } = require('../services/sanctionLetterPdfGenerator');
const {
  isCeoUser,
  resolveDepartmentVp,
  resolveCeo,
  resolveAccountsUsers,
  resolveHrUsers,
} = require('../services/loanApproverService');
const loanNotifications = require('../services/loanNotifications');

const fail = (res, status, message) => res.status(status).json({ success: false, message });

function assertLoanCompanyAccess(req, loan, res) {
  const companyId = access.resolveCompanyId(req);
  if (companyId && companyId !== 'ALL' && String(loan.companyId) !== String(companyId)) {
    fail(res, 403, 'Access denied for this company.');
    return false;
  }
  return true;
}

function computeLoanEmiSummary(principalInput, annualRateInput, tenureMonthsInput) {
  const principal = Math.max(0, Math.round(Number(principalInput) || 0));
  const annualRate = Number(annualRateInput) || 14;
  const tenureMonths = Math.max(1, Math.round(Number(tenureMonthsInput) || 1));
  const monthlyRate = annualRate / 12 / 100;
  let monthlyEmi = 0;
  if (principal > 0) {
    if (monthlyRate === 0) {
      monthlyEmi = Math.ceil(principal / tenureMonths);
    } else {
      const gf = Math.pow(1 + monthlyRate, tenureMonths);
      const raw = (principal * monthlyRate * gf) / (gf - 1);
      monthlyEmi = Number.isFinite(raw) ? Math.ceil(raw) : principal;
    }
  }
  let opening = principal;
  let totalInterest = 0;
  let totalPayable = 0;
  for (let m = 1; m <= tenureMonths; m += 1) {
    const isLast = m === tenureMonths;
    const interest = monthlyRate > 0 ? Math.round(opening * monthlyRate) : 0;
    const emi = isLast ? opening + interest : Math.min(monthlyEmi, opening + interest);
    const principalPart = isLast ? opening : Math.max(0, emi - interest);
    totalInterest += interest;
    totalPayable += emi;
    opening = Math.max(0, opening - principalPart);
  }
  return {
    monthlyEmi,
    totalInterest: Math.round(totalInterest),
    totalPayable: Math.round(totalPayable),
  };
}

const POPULATE = [
  { path: 'user', select: 'name fullName employeeIdCode department designation role roleCode salarySlab' },
  { path: 'vpApproval.approver', select: 'name fullName employeeIdCode department designation role roleCode' },
  { path: 'vpApproval.decidedBy', select: 'name fullName employeeIdCode' },
  { path: 'ceoApproval.approver', select: 'name fullName employeeIdCode department designation role roleCode' },
  { path: 'ceoApproval.decidedBy', select: 'name fullName employeeIdCode' },
  { path: 'accountsApproval.paidBy', select: 'name fullName employeeIdCode' },
  { path: 'fullRepaymentRequest.verifiedBy', select: 'name fullName employeeIdCode' },
  { path: 'partialRepayments.verifiedBy', select: 'name fullName employeeIdCode' },
  { path: 'deferments.decidedBy', select: 'name fullName employeeIdCode' },
  { path: 'deferments.cancelledBy', select: 'name fullName employeeIdCode' },
  { path: 'resignation.markedBy', select: 'name fullName employeeIdCode' },
  { path: 'resignation.extendedNoticeCharges.addedBy', select: 'name fullName employeeIdCode' },
  { path: 'resignation.fnfSettlement.settledBy', select: 'name fullName employeeIdCode' },
];

function computePartialRepaymentPreview(loan, partialAmount, referenceDate = new Date()) {
  const principal = Math.round(Number(loan.sanctionedAmount || loan.requestedAmount) || 0);
  const annualRate = Number(loan.interestRate) || 14;
  const tenureMonths = Math.max(1, Math.round(Number(loan.tenureMonths) || 1));

  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const nowIst = new Date(referenceDate.getTime() + istOffsetMs);
  const nowYear = nowIst.getUTCFullYear();
  const nowMonth = nowIst.getUTCMonth() + 1;

  let paidMonthsCount = 0;
  let waiveFirstMonthInterest = false;
  const stUpper = String(loan.status || '').toUpperCase();
  if (stUpper === 'CLOSED') {
    paidMonthsCount = tenureMonths;
  } else if (Array.isArray(loan.paidInstallments)) {
    paidMonthsCount = Math.min(tenureMonths, loan.paidInstallments.length);
  }
  const paidDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
  if (paidDate) {
    const paidIst = new Date(new Date(paidDate).getTime() + istOffsetMs);
    if (stUpper === 'PAID' || stUpper === 'CLOSED') {
      waiveFirstMonthInterest = paidIst.getUTCDate() > 20;
    }
  }

  const monthlyRate = annualRate / 12 / 100;
  const calcEmi = (p, months) => {
    if (p <= 0 || months <= 0) return 0;
    if (monthlyRate === 0) return Math.ceil(p / months);
    const gf = Math.pow(1 + monthlyRate, months);
    const raw = (p * monthlyRate * gf) / (gf - 1);
    return Number.isFinite(raw) ? Math.ceil(raw) : p;
  };

  const verifiedPartials = (loan.partialRepayments || [])
    .filter((p) => String(p.status || '').toUpperCase() === 'VERIFIED');
  const partialByMonth = new Map();
  for (const p of verifiedPartials) {
    const k = Math.max(0, Math.min(tenureMonths - 1, Number(p.paidMonthsAtRequest) || 0));
    partialByMonth.set(k, (partialByMonth.get(k) || 0) + (Number(p.amount) || 0));
  }

  let opening = principal;
  let currentEmi = calcEmi(principal, tenureMonths);
  if (partialByMonth.has(0)) {
    opening = Math.max(0, opening - partialByMonth.get(0));
    currentEmi = calcEmi(opening, tenureMonths);
  }

  for (let m = 1; m <= paidMonthsCount; m += 1) {
    const isLast = m === tenureMonths;
    const interest = (m === 1 && waiveFirstMonthInterest)
      ? 0
      : (monthlyRate > 0 ? Math.round(opening * monthlyRate) : 0);
    const emi = isLast ? opening + interest : Math.min(currentEmi, opening + interest);
    const principalPart = isLast ? opening : Math.max(0, emi - interest);
    opening = Math.max(0, opening - principalPart);
    if (partialByMonth.has(m) && m < tenureMonths) {
      opening = Math.max(0, opening - partialByMonth.get(m));
      currentEmi = calcEmi(opening, tenureMonths - m);
    }
  }

  const previousOutstanding = opening;
  const remainingTenure = Math.max(1, tenureMonths - paidMonthsCount);
  const safePartial = Math.max(0, Math.round(Number(partialAmount) || 0));
  const newOutstanding = Math.max(0, previousOutstanding - safePartial);
  const revisedEmi = calcEmi(newOutstanding, remainingTenure);

  return {
    paidMonthsAtRequest: paidMonthsCount,
    previousOutstanding,
    newOutstanding,
    previousEmi: Number(loan.monthlyEmi) || currentEmi,
    revisedEmi,
    remainingTenure,
  };
}

function computeFullRepaymentQuote(loan, referenceDate = new Date()) {
  const preview = computePartialRepaymentPreview(loan, 0, referenceDate);
  const outstandingAmount = preview.previousOutstanding;
  const annualRate = Number(loan.interestRate) || 14;
  const monthlyRate = annualRate / 12 / 100;
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const nowIst = new Date(referenceDate.getTime() + istOffsetMs);
  const dayOfMonth = nowIst.getUTCDate();

  // Rule: <= 10th of month -> no current-month interest; > 10th -> full month interest on outstanding
  const interestApplied = dayOfMonth > 10 && monthlyRate > 0
    ? Math.round(outstandingAmount * monthlyRate)
    : 0;

  // Clause 8: Early Repayment & Foreclosure before minimum lock-in period (8 mo for >=18m service, 6 mo for <18m) -> Rs. 1,000
  const has18Months = getMaxDefermentsByJoiningDate(
    loan.joiningDate,
    loan.applicationDate || loan.createdAt || referenceDate
  ) === 3;
  const lockInMonths = has18Months ? 8 : 6;
  const paidDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
  let monthsElapsed = Array.isArray(loan.paidInstallments) ? loan.paidInstallments.length : 0;
  if (paidDate) {
    const pIst = new Date(new Date(paidDate).getTime() + istOffsetMs);
    monthsElapsed = Math.max(
      0,
      (nowIst.getUTCFullYear() - pIst.getUTCFullYear()) * 12 +
        (nowIst.getUTCMonth() - pIst.getUTCMonth())
    );
  }
  const foreclosureCharge = monthsElapsed < lockInMonths ? 1000 : 0;

  const pendingCarryCharges = (loan.insufficientSalaryCarryForwards || [])
    .filter((c) => String(c.status || '').toUpperCase() === 'PENDING')
    .reduce((sum, c) => sum + (Number(c.chargeAmount) || 0), 0);

  const extendedNoticeCharge = (loan.resignation?.extendedNoticeCharges || [])
    .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);

  const totalAmount = outstandingAmount + interestApplied + foreclosureCharge + pendingCarryCharges + extendedNoticeCharge;

  return {
    dayOfMonth,
    outstandingAmount,
    interestApplied,
    lockInMonths,
    monthsElapsed,
    foreclosureCharge,
    pendingCarryCharges,
    extendedNoticeCharge,
    totalAmount,
  };
}

function isLoanStillActive(loan) {
  if (!loan) return false;
  const st = String(loan.status || '').toUpperCase();
  if (['VP_PENDING', 'CEO_PENDING', 'ACCOUNTS_PENDING'].includes(st)) {
    return true;
  }
  if (st === 'PAID') {
    const tenure = Number(loan.tenureMonths) || 0;
    if (tenure <= 0) return false;
    const paidCount = Array.isArray(loan.paidInstallments) ? loan.paidInstallments.length : 0;
    return paidCount < tenure;
  }
  return false;
}

async function findActiveExistingLoan(companyId, userId) {
  const loans = await LoanApplication.find({
    companyId,
    user: userId,
    status: { $in: ['VP_PENDING', 'CEO_PENDING', 'ACCOUNTS_PENDING', 'PAID'] },
  })
    .sort('-createdAt')
    .lean();
  return loans.find((l) => isLoanStillActive(l)) || null;
}

function formatApplicationNo(raw) {
  const cleaned = String(raw || '').trim().toUpperCase();
  if (cleaned) return cleaned;
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const rand = String(Math.floor(1000 + Math.random() * 9000));
  return `LA-${y}${m}${day}-${rand}`;
}

/** POST /api/loans — Employee submits Loan Application -> goes to respective Department VP */
exports.submitLoanApplication = async (req, res) => {
  try {
    const companyId = access.resolveCompanyId(req);
    if (!companyId || companyId === 'ALL') {
      return fail(res, 400, 'Company context is required to submit a loan application.');
    }

    const {
      applicationNo,
      applicationDate,
      employeeName,
      employeeCode,
      designation,
      department,
      joiningDate,
      monthlyGrossSalary,
      requestedAmount,
      tenureMonths,
      interestRate,
      monthlyEmi,
      totalInterest,
      totalPayable,
    } = req.body || {};

    const reqAmt = Number(requestedAmount);
    const tenure = Number(tenureMonths);
    if (!Number.isFinite(reqAmt) || reqAmt <= 0) {
      return fail(res, 422, 'Requested loan amount must be greater than 0.');
    }
    if (!Number.isFinite(tenure) || tenure < 1) {
      return fail(res, 422, 'Loan tenure must be at least 1 month.');
    }

    const existingActiveLoan = await findActiveExistingLoan(companyId, req.user._id);
    if (existingActiveLoan) {
      return fail(
        res,
        409,
        `You already have an existing loan (${existingActiveLoan.applicationNo}) that is not yet cleared. You cannot apply for another loan.`
      );
    }

    const applicant = {
      ...req.user.toObject(),
      department: department || req.user.department || '',
    };
    const vpUser = await resolveDepartmentVp(applicant, companyId);
    if (!vpUser) {
      return fail(
        res,
        422,
        'No Department VP found for your department. Please contact HR to assign a Department VP.'
      );
    }

    const employeeDoc = await Employee.findOne({
      companyId,
      $or: [
        { userId: req.user._id },
        ...(req.user.employeeIdCode ? [{ employeeId: String(req.user.employeeIdCode).trim().toUpperCase() }] : []),
      ],
    })
      .select('_id basicPay joiningDate')
      .lean();

    const roundedReqAmt = Math.round(reqAmt);
    const roundedTenure = Math.round(tenure);
    const resolvedRate = Number(interestRate) || 14;
    const serverSummary = computeLoanEmiSummary(roundedReqAmt, resolvedRate, roundedTenure);

    const doc = await LoanApplication.create({
      companyId,
      applicationNo: formatApplicationNo(applicationNo),
      applicationDate: applicationDate ? new Date(applicationDate) : new Date(),
      user: req.user._id,
      employee: employeeDoc?._id || null,
      employeeName: String(employeeName || req.user.name || req.user.fullName || '').trim(),
      employeeCode: String(employeeCode || req.user.employeeIdCode || '').trim(),
      designation: String(designation || req.user.designation || '').trim(),
      department: String(department || req.user.department || '').trim(),
      joiningDate: joiningDate || employeeDoc?.joiningDate || req.user.joiningDate || null,
      monthlyGrossSalary: Number(monthlyGrossSalary ?? employeeDoc?.basicPay ?? 0) || 0,
      requestedAmount: roundedReqAmt,
      tenureMonths: roundedTenure,
      interestRate: resolvedRate,
      monthlyEmi: Math.round(Number(monthlyEmi) || 0) > 0 ? Math.round(Number(monthlyEmi)) : serverSummary.monthlyEmi,
      totalInterest: Math.round(Number(totalInterest) || 0) > 0 ? Math.round(Number(totalInterest)) : serverSummary.totalInterest,
      totalPayable: Math.round(Number(totalPayable) || 0) > 0 ? Math.round(Number(totalPayable)) : serverSummary.totalPayable,
      status: 'VP_PENDING',
      vpApproval: {
        approver: vpUser._id,
        status: 'PENDING',
      },
      ceoApproval: {
        approver: null,
        status: 'PENDING',
      },
      accountsApproval: {
        status: 'PENDING',
      },
    });

    const populated = await LoanApplication.findById(doc._id).populate(POPULATE).lean();
    await loanNotifications.notifyVpApprovalRequested(req, populated);

    res.status(201).json({
      success: true,
      message: `Loan application submitted to Department VP (${vpUser.name || vpUser.fullName || 'VP'}).`,
      data: populated,
    });
  } catch (err) {
    if (err?.code === 11000) {
      return fail(res, 409, 'Duplicate loan application number. Please try submitting again.');
    }
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** GET /api/loans/my — Logged-in employee's own loan applications */
exports.myLoans = async (req, res) => {
  try {
    const companyId = access.resolveCompanyId(req);
    const query = { user: req.user._id };
    if (companyId && companyId !== 'ALL') query.companyId = companyId;

    const data = await LoanApplication.find(query)
      .sort('-createdAt')
      .populate(POPULATE)
      .lean();

    const activeLoan = data.find((l) => isLoanStillActive(l)) || null;

    res.json({ success: true, data, activeLoan });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/** GET /api/loans/approvals?status=PENDING|DECIDED — Approvals assigned to current user (VP / CEO / Accounts) */
exports.myLoanApprovals = async (req, res) => {
  try {
    const uid = req.user._id;
    const companyId = access.resolveCompanyId(req, { allowAll: true });
    const tab = String(req.query.status || 'PENDING').toUpperCase();
    const isCeo = isCeoUser(req.user);
    const isAcc = access.isAccounts(req.user) && !access.isCompanyAdmin(req.user);

    const baseCompany = companyId && companyId !== 'ALL' ? { companyId } : {};

    let query;
    if (tab === 'DECIDED') {
      const orConds = [
        { 'vpApproval.decidedBy': uid },
        { 'ceoApproval.decidedBy': uid },
      ];
      if (isAcc) orConds.push({ 'accountsApproval.paidBy': uid });
      query = { ...baseCompany, $or: orConds };
    } else {
      const orConds = [
        { status: 'VP_PENDING', 'vpApproval.approver': uid },
        { status: 'CEO_PENDING', 'ceoApproval.approver': uid },
      ];
      if (isCeo) {
        orConds.push({ status: 'CEO_PENDING' });
      }
      if (isAcc) {
        orConds.push({ status: 'ACCOUNTS_PENDING' });
        orConds.push({ status: 'PAID', 'fullRepaymentRequest.status': 'PENDING_VERIFICATION' });
        orConds.push({ status: 'PAID', 'partialRepayments.status': 'PENDING_VERIFICATION' });
        orConds.push({ status: 'PAID', 'resignation.isResigned': true });
      }
      query = { ...baseCompany, $or: orConds };
    }

    const pendingConds = [
      { status: 'VP_PENDING', 'vpApproval.approver': uid },
      { status: 'CEO_PENDING', 'ceoApproval.approver': uid },
      ...(isCeo ? [{ status: 'CEO_PENDING' }] : []),
      ...(isAcc
        ? [
            { status: 'ACCOUNTS_PENDING' },
            { status: 'PAID', 'fullRepaymentRequest.status': 'PENDING_VERIFICATION' },
            { status: 'PAID', 'partialRepayments.status': 'PENDING_VERIFICATION' },
            { status: 'PAID', 'resignation.isResigned': true },
          ]
        : []),
    ];

    const [data, pendingCount] = await Promise.all([
      LoanApplication.find(query).sort('-createdAt').populate(POPULATE).lean(),
      LoanApplication.countDocuments({ ...baseCompany, $or: pendingConds }),
    ]);

    res.json({ success: true, data, pendingCount });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/** GET /api/loans/accounts/pending — Accounts queue for loans awaiting payment */
exports.accountsPendingLoans = async (req, res) => {
  try {
    if (!access.isAccounts(req.user)) {
      return fail(res, 403, 'Only Accounts / Finance Admin can view the loan payment queue.');
    }
    const companyId = access.resolveCompanyId(req, { allowAll: true });
    const statusFilter = String(req.query.status || 'ACCOUNTS_PENDING').toUpperCase();
    const query = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      ...(statusFilter === 'ACCOUNTS_PENDING'
        ? {
            $or: [
              { status: 'ACCOUNTS_PENDING' },
              { status: 'PAID', 'fullRepaymentRequest.status': 'PENDING_VERIFICATION' },
              { status: 'PAID', 'partialRepayments.status': 'PENDING_VERIFICATION' },
              { status: 'PAID', 'resignation.isResigned': true },
            ],
          }
        : {
            status: ['PAID', 'CLOSED', 'REJECTED'].includes(statusFilter) ? statusFilter : 'ACCOUNTS_PENDING',
          }),
    };

    const data = await LoanApplication.find(query)
      .sort('-createdAt')
      .populate(POPULATE)
      .lean();

    const activeLoan = data.find((l) => isLoanStillActive(l)) || null;

    res.json({ success: true, data, activeLoan });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/** GET /api/loans/history — Loan history for HR, Accounts, Company Admin, Super Admin */
exports.loanHistory = async (req, res) => {
  try {
    if (!access.isStaff(req.user) && !access.isCompanyAdmin(req.user) && !access.isSuperAdmin(req.user)) {
      return fail(res, 403, 'Only HR, Accounts, or Admin can view company loan history.');
    }
    const companyId = access.resolveCompanyId(req, { allowAll: true });
    const statusFilter = String(req.query.status || 'ALL').toUpperCase();
    const validStatuses = ['VP_PENDING', 'CEO_PENDING', 'ACCOUNTS_PENDING', 'PAID', 'CLOSED', 'REJECTED'];
    const query = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      ...(validStatuses.includes(statusFilter) ? { status: statusFilter } : {}),
    };

    const data = await LoanApplication.find(query)
      .sort('-createdAt')
      .populate(POPULATE)
      .lean();

    const activeLoan = data.find((l) => isLoanStillActive(l)) || null;

    res.json({ success: true, data, activeLoan });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/approve — VP approves -> goes to CEO; CEO approves -> goes to Accounts */
exports.approveLoan = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');

    if (!assertLoanCompanyAccess(req, loan, res)) return;

    const uid = String(req.user._id);
    const remark = String(req.body?.remark || '').trim().slice(0, 500);
    if (remark.length < 3) {
      return fail(res, 422, 'Approval remark is required (at least 3 characters).');
    }
    const overrideAmount = req.body?.amount !== undefined && req.body?.amount !== ''
      ? Math.round(Number(req.body.amount))
      : null;

    if (loan.status === 'VP_PENDING') {
      const assignedVp = String(loan.vpApproval?.approver || '');
      if (assignedVp !== uid && !access.isSuperAdmin(req.user)) {
        return fail(res, 403, 'Only the assigned Department VP can approve this stage.');
      }

      const ceoUser = await resolveCeo(loan.companyId);
      if (!ceoUser) {
        return fail(res, 422, 'CEO user (Minal madam) not found in this company. Please contact HR/Admin.');
      }

      loan.vpApproval.status = 'APPROVED';
      loan.vpApproval.decidedBy = req.user._id;
      loan.vpApproval.decidedAt = new Date();
      loan.vpApproval.remark = remark;
      loan.vpApproval.amount = overrideAmount && overrideAmount > 0 ? overrideAmount : loan.requestedAmount;

      loan.ceoApproval = {
        approver: ceoUser._id,
        status: 'PENDING',
      };
      loan.status = 'CEO_PENDING';
      await loan.save();

      const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
      await Promise.all([
        loanNotifications.notifyCeoApprovalRequested(req, populated),
        loanNotifications.notifyApplicantStatus(req, populated, {
          title: 'Loan Approved by Department VP ✅',
          description: `Your loan application ${populated.applicationNo} for ${formatINR(populated.requestedAmount)} was approved by Department VP and forwarded to CEO (${ceoUser.name || 'CEO'}) for final approval.`,
          stage: 'VP_APPROVED',
        }),
      ]);

      return res.json({
        success: true,
        message: `Approved by VP and forwarded to CEO (${ceoUser.name || ceoUser.fullName || 'CEO'}).`,
        data: populated,
      });
    }

    if (loan.status === 'CEO_PENDING') {
      const assignedCeo = String(loan.ceoApproval?.approver || '');
      if (assignedCeo !== uid && !isCeoUser(req.user) && !access.isSuperAdmin(req.user)) {
        return fail(res, 403, 'Only the CEO can approve this stage.');
      }

      const sanctioned = overrideAmount && overrideAmount > 0
        ? overrideAmount
        : (loan.vpApproval?.amount || loan.requestedAmount);

      loan.ceoApproval.status = 'APPROVED';
      loan.ceoApproval.decidedBy = req.user._id;
      loan.ceoApproval.decidedAt = new Date();
      loan.ceoApproval.remark = remark;
      loan.ceoApproval.amount = sanctioned;
      loan.sanctionedAmount = sanctioned;
      if (sanctioned !== loan.requestedAmount || !loan.monthlyEmi) {
        const recalculated = computeLoanEmiSummary(sanctioned, loan.interestRate, loan.tenureMonths);
        loan.monthlyEmi = recalculated.monthlyEmi;
        loan.totalInterest = recalculated.totalInterest;
        loan.totalPayable = recalculated.totalPayable;
      }
      loan.accountsApproval = { status: 'PENDING' };
      loan.status = 'ACCOUNTS_PENDING';
      await loan.save();

      const [populated, accountsUsers] = await Promise.all([
        LoanApplication.findById(loan._id).populate(POPULATE).lean(),
        resolveAccountsUsers(loan.companyId),
      ]);

      await Promise.all([
        loanNotifications.notifyAccountsPaymentRequested(req, populated, accountsUsers),
        loanNotifications.notifyApplicantStatus(req, populated, {
          title: 'Loan Sanctioned by CEO 🎉',
          description: `Your loan application ${populated.applicationNo} for ${formatINR(sanctioned)} was approved by CEO and sent to Accounts for payment.`,
          stage: 'CEO_APPROVED',
        }),
      ]);

      return res.json({
        success: true,
        message: 'Loan approved by CEO and forwarded to Accounts for payment.',
        data: populated,
      });
    }

    return fail(res, 409, `Loan is currently in status "${loan.status}" and cannot be approved here.`);
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/reject — Reject loan at VP, CEO, or Accounts stage */
exports.rejectLoan = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;

    const remark = String(req.body?.remark || '').trim().slice(0, 500);
    if (remark.length < 3) {
      return fail(res, 422, 'Please provide a rejection reason (at least 3 characters).');
    }

    const uid = String(req.user._id);
    let stageLabel = 'Approver';

    if (loan.status === 'VP_PENDING') {
      if (String(loan.vpApproval?.approver || '') !== uid && !access.isSuperAdmin(req.user)) {
        return fail(res, 403, 'Only the assigned Department VP can reject this stage.');
      }
      loan.vpApproval.status = 'REJECTED';
      loan.vpApproval.decidedBy = req.user._id;
      loan.vpApproval.decidedAt = new Date();
      loan.vpApproval.remark = remark;
      stageLabel = 'Department VP';
    } else if (loan.status === 'CEO_PENDING') {
      if (String(loan.ceoApproval?.approver || '') !== uid && !isCeoUser(req.user) && !access.isSuperAdmin(req.user)) {
        return fail(res, 403, 'Only the CEO can reject this stage.');
      }
      loan.ceoApproval.status = 'REJECTED';
      loan.ceoApproval.decidedBy = req.user._id;
      loan.ceoApproval.decidedAt = new Date();
      loan.ceoApproval.remark = remark;
      stageLabel = 'CEO';
    } else if (loan.status === 'ACCOUNTS_PENDING') {
      return fail(res, 403, 'Accounts cannot reject a CEO-approved loan. Only Department VP or CEO can reject.');
    } else {
      return fail(res, 409, `Loan is already "${loan.status}" and cannot be rejected.`);
    }

    loan.status = 'REJECTED';
    await loan.save();

    const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
    await loanNotifications.notifyApplicantStatus(req, populated, {
      title: 'Loan Application Rejected ❌',
      description: `Your loan application ${populated.applicationNo} was rejected by ${stageLabel}. Reason: ${remark}`,
      stage: 'REJECTED',
    });

    res.json({ success: true, message: `Loan rejected by ${stageLabel}.`, data: populated });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/payment — Accounts marks CEO-approved loan as Paid */
exports.markLoanPaid = async (req, res) => {
  try {
    if (!access.isAccounts(req.user)) {
      return fail(res, 403, 'Only Accounts / Finance Admin can mark a loan as paid.');
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;

    if (loan.status !== 'ACCOUNTS_PENDING') {
      return fail(res, 409, `Loan must be in ACCOUNTS_PENDING status before payment (current: ${loan.status}).`);
    }

    const proofUrl = String(req.body?.paymentProofUrl || req.body?.paymentProof?.url || '').trim();
    if (!proofUrl) {
      return fail(res, 422, 'Please upload a payment confirmation screenshot before marking the loan as paid.');
    }

    const payRemark = String(req.body?.remark || '').trim().slice(0, 500);
    if (payRemark.length < 3) {
      return fail(res, 422, 'Payment remark is required (at least 3 characters).');
    }

    const proofObj = req.body?.paymentProof && typeof req.body.paymentProof === 'object'
      ? {
          name: String(req.body.paymentProof.name || 'Payment Screenshot').trim(),
          url: proofUrl,
          type: String(req.body.paymentProof.type || '').trim(),
          size: Number(req.body.paymentProof.size) || 0,
        }
      : {
          name: String(req.body?.paymentProofName || 'Payment Screenshot').trim(),
          url: proofUrl,
          type: String(req.body?.paymentProofType || '').trim(),
          size: Number(req.body?.paymentProofSize) || 0,
        };

    const now = new Date();
    const istYear = new Date(now.getTime() + 5.5 * 60 * 60 * 1000).getUTCFullYear();
    loan.accountsApproval = {
      status: 'PAID',
      paidBy: req.user._id,
      paidAt: now,
      paymentReference: String(req.body?.paymentReference || '').trim().slice(0, 120),
      paymentMode: String(req.body?.paymentMode || 'Bank Transfer').trim().slice(0, 60),
      paymentProofUrl: proofUrl,
      paymentProof: proofObj,
      remark: payRemark,
    };
    loan.status = 'PAID';
    loan.sanctionLetterIssuedAt = now;
    loan.sanctionLetterRefNo = `TCL/EL/${loan.applicationNo}/${istYear}`;
    await loan.save();

    const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
    await loanNotifications.notifyApplicantStatus(req, populated, {
      title: 'Loan Disbursed & Sanction Letter Issued 🎉',
      description: `Your loan ${populated.applicationNo} of ${formatINR(populated.sanctionedAmount || populated.requestedAmount)} has been disbursed by Accounts. Your EMI starts this month and your Sanction Letter is ready to download in My Loans.`,
      stage: 'PAID',
    });

    res.json({ success: true, message: 'Loan marked as paid and Sanction Letter issued.', data: populated });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/repay-full — Employee submits Full Repayment screenshot to Accounts */
exports.submitFullRepayment = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;

    if (String(loan.user) !== String(req.user._id)) {
      return fail(res, 403, 'You can only repay your own loan.');
    }
    if (loan.status !== 'PAID') {
      return fail(res, 409, `Only active disbursed loans can be repaid (current: ${loan.status}).`);
    }
    if (loan.fullRepaymentRequest?.status === 'PENDING_VERIFICATION') {
      return fail(res, 409, 'A full repayment verification request is already pending with Accounts.');
    }

    const proofUrl = String(req.body?.proofUrl || req.body?.proof?.url || '').trim();
    if (!proofUrl) {
      return fail(res, 422, 'Please upload a payment screenshot before submitting.');
    }

    const quote = computeFullRepaymentQuote(loan);
    const proofObj = req.body?.proof && typeof req.body.proof === 'object'
      ? {
          name: String(req.body.proof.name || 'Full Repayment Screenshot').trim(),
          url: proofUrl,
          type: String(req.body.proof.type || '').trim(),
          size: Number(req.body.proof.size) || 0,
        }
      : {
          name: 'Full Repayment Screenshot',
          url: proofUrl,
          type: '',
          size: 0,
        };

    loan.fullRepaymentRequest = {
      status: 'PENDING_VERIFICATION',
      requestedAt: new Date(),
      dayOfMonth: quote.dayOfMonth,
      outstandingAmount: quote.outstandingAmount,
      interestApplied: quote.interestApplied,
      totalAmount: quote.totalAmount,
          proofUrl,
      proof: proofObj,
      remark: String(req.body?.remark || '').trim().slice(0, 500),
    };
    await loan.save();

    const [populated, accountsUsers] = await Promise.all([
      LoanApplication.findById(loan._id).populate(POPULATE).lean(),
      resolveAccountsUsers(loan.companyId),
    ]);

    await loanNotifications.notifyAccountsFullRepayRequested(req, populated, accountsUsers);

    res.json({
      success: true,
      message: 'Full repayment screenshot submitted to Accounts for verification.',
      data: populated,
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/verify-full-repay — Accounts verifies Full Repayment screenshot and closes loan */
exports.verifyFullRepayment = async (req, res) => {
  try {
    if (!access.isAccounts(req.user)) {
      return fail(res, 403, 'Only Accounts / Finance Admin can verify full loan repayment.');
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;

    if (loan.status !== 'PAID' || loan.fullRepaymentRequest?.status !== 'PENDING_VERIFICATION') {
      return fail(res, 409, 'No pending full repayment verification found for this loan.');
    }

    const remark = String(req.body?.remark || '').trim().slice(0, 500);
    if (remark.length < 3) {
      return fail(res, 422, 'Verification remark is required (at least 3 characters).');
    }

    const action = String(req.body?.action || 'VERIFY').toUpperCase();
    const now = new Date();

    if (action === 'REJECT') {
      loan.fullRepaymentRequest.status = 'REJECTED';
      loan.fullRepaymentRequest.verifiedBy = req.user._id;
      loan.fullRepaymentRequest.verifiedAt = now;
      loan.fullRepaymentRequest.verifyRemark = remark;
      await loan.save();

      const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
      await loanNotifications.notifyApplicantStatus(req, populated, {
        title: 'Full Repayment Verification Rejected ❌',
        description: `Your full repayment proof for loan ${populated.applicationNo} was rejected by Accounts. Reason: ${remark}`,
        stage: 'FULL_REPAY_REJECTED',
      });
      return res.json({ success: true, message: 'Full repayment proof rejected.', data: populated });
    }

    for (const c of loan.insufficientSalaryCarryForwards || []) {
      if (c.status === 'PENDING') {
        c.status = 'RECOVERED';
        c.recoveredAt = now;
      }
    }

    loan.fullRepaymentRequest.status = 'VERIFIED';
    loan.fullRepaymentRequest.verifiedBy = req.user._id;
    loan.fullRepaymentRequest.verifiedAt = now;
    loan.fullRepaymentRequest.verifyRemark = remark;
    loan.status = 'CLOSED';
    loan.closedAt = now;
    loan.closedByFullRepayment = true;
    await loan.save();

    const [populated, hrUsers, accountsUsers] = await Promise.all([
      LoanApplication.findById(loan._id).populate(POPULATE).lean(),
      resolveHrUsers(loan.companyId),
      resolveAccountsUsers(loan.companyId),
    ]);

    await loanNotifications.notifyLoanClosed(req, populated, { hrUsers, accountsUsers });

    res.json({
      success: true,
      message: 'Full repayment verified and loan closed.',
      data: populated,
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/repay-partial — Employee submits Partial Repayment screenshot to Accounts */
exports.submitPartialRepayment = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;

    if (String(loan.user) !== String(req.user._id)) {
      return fail(res, 403, 'You can only repay your own loan.');
    }
    if (loan.status !== 'PAID') {
      return fail(res, 409, `Only active disbursed loans can be repaid (current: ${loan.status}).`);
    }
    if (loan.fullRepaymentRequest?.status === 'PENDING_VERIFICATION') {
      return fail(res, 409, 'A full repayment verification is already pending with Accounts.');
    }
    if ((loan.partialRepayments || []).some((p) => p.status === 'PENDING_VERIFICATION')) {
      return fail(res, 409, 'A partial repayment verification is already pending with Accounts.');
    }

    const amount = Math.round(Number(req.body?.amount));
    if (!Number.isFinite(amount) || amount <= 0) {
      return fail(res, 422, 'Partial repayment amount must be greater than 0.');
    }

    const preview = computePartialRepaymentPreview(loan, amount);
    if (preview.previousOutstanding <= 0) {
      return fail(res, 409, 'Loan has no remaining outstanding balance.');
    }
    if (amount >= preview.previousOutstanding) {
      return fail(
        res,
        422,
        `Partial amount must be less than current outstanding (${formatINR(preview.previousOutstanding)}). Use Full Pay instead.`
      );
    }

    const proofUrl = String(req.body?.proofUrl || req.body?.proof?.url || '').trim();
    if (!proofUrl) {
      return fail(res, 422, 'Please upload a payment screenshot before submitting.');
    }

    const proofObj = req.body?.proof && typeof req.body.proof === 'object'
      ? {
          name: String(req.body.proof.name || 'Partial Repayment Screenshot').trim(),
          url: proofUrl,
          type: String(req.body.proof.type || '').trim(),
          size: Number(req.body.proof.size) || 0,
        }
      : {
          name: 'Partial Repayment Screenshot',
          url: proofUrl,
          type: '',
          size: 0,
        };

    loan.partialRepayments.push({
      amount,
      status: 'PENDING_VERIFICATION',
      requestedAt: new Date(),
      paidMonthsAtRequest: preview.paidMonthsAtRequest,
      previousOutstanding: preview.previousOutstanding,
      newOutstanding: preview.newOutstanding,
      previousEmi: preview.previousEmi,
      revisedEmi: preview.revisedEmi,
      remainingTenure: preview.remainingTenure,
      proofUrl,
      proof: proofObj,
      remark: String(req.body?.remark || '').trim().slice(0, 500),
    });
    await loan.save();

    const [populated, accountsUsers] = await Promise.all([
      LoanApplication.findById(loan._id).populate(POPULATE).lean(),
      resolveAccountsUsers(loan.companyId),
    ]);

    await loanNotifications.notifyAccountsPartialRepayRequested(req, populated, amount, accountsUsers);

    res.json({
      success: true,
      message: 'Partial repayment screenshot submitted to Accounts for verification.',
      data: populated,
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/verify-partial-repay — Accounts verifies Partial Repayment and revises EMI */
exports.verifyPartialRepayment = async (req, res) => {
  try {
    if (!access.isAccounts(req.user)) {
      return fail(res, 403, 'Only Accounts / Finance Admin can verify partial loan repayment.');
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;

    const pendingItem = (loan.partialRepayments || []).find(
      (p) => p.status === 'PENDING_VERIFICATION' && (!req.body?.repayId || String(p._id) === String(req.body.repayId))
    );
    if (loan.status !== 'PAID' || !pendingItem) {
      return fail(res, 409, 'No pending partial repayment verification found for this loan.');
    }

    const remark = String(req.body?.remark || '').trim().slice(0, 500);
    if (remark.length < 3) {
      return fail(res, 422, 'Verification remark is required (at least 3 characters).');
    }

    const action = String(req.body?.action || 'VERIFY').toUpperCase();
    const now = new Date();

    if (action === 'REJECT') {
      pendingItem.status = 'REJECTED';
      pendingItem.verifiedBy = req.user._id;
      pendingItem.verifiedAt = now;
      pendingItem.verifyRemark = remark;
      await loan.save();

      const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
      await loanNotifications.notifyApplicantStatus(req, populated, {
        title: 'Partial Repayment Verification Rejected ❌',
        description: `Your partial repayment proof of ${formatINR(pendingItem.amount)} for loan ${populated.applicationNo} was rejected by Accounts. Reason: ${remark}`,
        stage: 'PARTIAL_REPAY_REJECTED',
      });
      return res.json({ success: true, message: 'Partial repayment proof rejected.', data: populated });
    }

    // Recompute authoritative revised EMI at verification time
    const preview = computePartialRepaymentPreview(loan, pendingItem.amount, now);
    pendingItem.status = 'VERIFIED';
    pendingItem.paidMonthsAtRequest = preview.paidMonthsAtRequest;
    pendingItem.previousOutstanding = preview.previousOutstanding;
    pendingItem.newOutstanding = preview.newOutstanding;
    pendingItem.previousEmi = preview.previousEmi;
    pendingItem.revisedEmi = preview.revisedEmi;
    pendingItem.remainingTenure = preview.remainingTenure;
    pendingItem.verifiedBy = req.user._id;
    pendingItem.verifiedAt = now;
    pendingItem.verifyRemark = remark;

    // Update loan's monthlyEmi so Payroll, Calculator, My Loans, and History all reflect the revised EMI
    loan.monthlyEmi = preview.revisedEmi;
    await loan.save();

    const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
    await loanNotifications.notifyApplicantStatus(req, populated, {
      title: 'Partial Repayment Verified — EMI Revised ✅',
      description: `Your partial payment of ${formatINR(pendingItem.amount)} for loan ${populated.applicationNo} is verified. Your revised EMI is ${formatINR(preview.revisedEmi)}/month.`,
      stage: 'PARTIAL_REPAY_VERIFIED',
    });

    res.json({
      success: true,
      message: `Partial repayment verified. Revised EMI: ${formatINR(preview.revisedEmi)}/month.`,
      data: populated,
    });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** GET /api/loans/:id/sanction-letter — Download 3-page Loan Sanction & Allotment Letter PDF */
exports.downloadSanctionLetterPdf = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id).populate(POPULATE).lean();
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;

    const isOwner = String(loan.user?._id || loan.user) === String(req.user._id);
    const isAuthorizedStaff =
      access.isHR(req.user) ||
      access.isAccounts(req.user) ||
      access.isCompanyAdmin(req.user) ||
      access.isSuperAdmin(req.user);

    if (!isOwner && !isAuthorizedStaff) {
      return fail(res, 403, 'You are not authorized to download this sanction letter.');
    }

    const st = String(loan.status || '').toUpperCase();
    if (!['PAID', 'CLOSED'].includes(st)) {
      return fail(res, 409, 'Sanction letter is issued only after Accounts completes loan disbursement.');
    }

    const companyDoc = loan.companyId
      ? await Company.findById(loan.companyId).select('companyName name city address').lean()
      : null;

    const pdfBuffer = await generateSanctionLetterPdf(loan, companyDoc);
    const filename = `Sanction_Letter_${loan.applicationNo || loan._id}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    return res.send(pdfBuffer);
  } catch (err) {
    return res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

function getDefermentMaxDayBySlab(salarySlab) {
  const slab = String(salarySlab || '').trim();
  if (slab === '7-10') return 6;
  if (slab === '11-13') return 10;
  if (slab === '14-16') return 13;
  return 15;
}

function getMaxDefermentsByJoiningDate(joiningDateInput, referenceDate = new Date()) {
  if (!joiningDateInput) return 2;
  const doj = new Date(joiningDateInput);
  if (Number.isNaN(doj.getTime())) return 2;
  const targetIdx = doj.getMonth() + 18;
  const targetYear = doj.getFullYear() + Math.floor(targetIdx / 12);
  const targetMonth = ((targetIdx % 12) + 12) % 12;
  const lastDay = new Date(targetYear, targetMonth + 1, 0).getDate();
  const eighteenMonthsDate = new Date(targetYear, targetMonth, Math.min(doj.getDate(), lastDay));
  const today = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate());
  return today >= eighteenMonthsDate ? 3 : 2;
}

/** POST /api/loans/:id/defer — Employee requests EMI deferment for previous salary month (allowed on/before 15th of current month); requires HR approval */
exports.requestLoanDeferment = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;

    if (String(loan.user) !== String(req.user._id)) {
      return fail(res, 403, 'You can only request an EMI deferment for your own loan.');
    }

    if (loan.status !== 'PAID') {
      return fail(res, 409, `Only active disbursed loans can be deferred (current: ${loan.status}).`);
    }

    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    if (reason.length < 3) {
      return fail(res, 422, 'Please enter a deferment reason (at least 3 characters).');
    }

    let salarySlab = '';
    if (loan.user) {
      const userDoc = await User.findById(loan.user).select('salarySlab').lean();
      salarySlab = userDoc?.salarySlab || '';
    }
    if (!salarySlab && loan.employee) {
      const empDoc = await Employee.findById(loan.employee).select('salarySlab').lean();
      salarySlab = empDoc?.salarySlab || '';
    }
    const maxDefermentDay = getDefermentMaxDayBySlab(salarySlab);

    const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    const dayOfMonth = istNow.getUTCDate();
    if (dayOfMonth > maxDefermentDay) {
      const slabLabel = salarySlab ? ` for salary slab ${salarySlab}` : '';
      return fail(
        res,
        422,
        `Deferment window closed${slabLabel}. EMI deferment must be applied on or before the ${maxDefermentDay}th of the month (today is ${dayOfMonth}th).`
      );
    }

    // Target salary month is previous calendar month
    const prevMonthDate = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth() - 1, 1));
    const targetMonth = prevMonthDate.getUTCMonth() + 1;
    const targetYear = prevMonthDate.getUTCFullYear();

    let joiningDate = loan.joiningDate;
    if (!joiningDate && loan.employee) {
      const empDoc = await Employee.findById(loan.employee).select('joiningDate').lean();
      joiningDate = empDoc?.joiningDate;
    }
    const maxDeferments = getMaxDefermentsByJoiningDate(joiningDate);
    const activeDeferments = (loan.deferments || []).filter((d) => d.status === 'ACTIVE');
    if (activeDeferments.length >= maxDeferments) {
      return fail(
        res,
        422,
        `Maximum EMI deferments (${maxDeferments}) already used for this loan.`
      );
    }

    const alreadyPaid = (loan.paidInstallments || []).some(
      (p) => Number(p.month) === targetMonth && Number(p.year) === targetYear
    );
    if (alreadyPaid) {
      return fail(res, 409, `EMI for ${targetMonth}/${targetYear} has already been paid.`);
    }

    const alreadyDeferred = activeDeferments.some(
      (d) => Number(d.month) === targetMonth && Number(d.year) === targetYear
    );
    if (alreadyDeferred) {
      return fail(res, 409, `EMI deferment for ${targetMonth}/${targetYear} is already active.`);
    }

    const alreadyPending = (loan.deferments || []).some(
      (d) => d.status === 'PENDING' && Number(d.month) === targetMonth && Number(d.year) === targetYear
    );
    if (alreadyPending) {
      return fail(res, 409, `EMI deferment request for ${targetMonth}/${targetYear} is already pending HR approval.`);
    }

    loan.deferments.push({
      month: targetMonth,
      year: targetYear,
      status: 'PENDING',
      chargeAmount: 500,
      reason,
      requestedAt: new Date(),
    });
    await loan.save();

    const [populated, hrUsers] = await Promise.all([
      LoanApplication.findById(loan._id).populate(POPULATE).lean(),
      resolveHrUsers(loan.companyId),
    ]);

    await Promise.all(
      hrUsers.map((hr) =>
        loanNotifications.notifyApplicantStatus(
          req,
          { ...populated, user: hr._id },
          {
            title: 'EMI Deferment Request 📅',
            description: `${populated.employeeName} (${populated.employeeCode || ''}) requested EMI deferment for ${targetMonth}/${targetYear} on loan ${populated.applicationNo}. Reason: ${reason}`,
            stage: 'DEFERMENT_REQUESTED',
          }
        )
      )
    );

    return res.json({
      success: true,
      message: `EMI deferment request submitted for ${targetMonth}/${targetYear}. Awaiting HR approval.`,
      data: populated,
    });
  } catch (err) {
    return res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/decide-deferment — HR/Admin accepts or rejects a pending EMI deferment request */
exports.decideLoanDeferment = async (req, res) => {
  try {
    if (!access.isHR(req.user) && !access.isCompanyAdmin(req.user) && !access.isSuperAdmin(req.user)) {
      return fail(res, 403, 'Only HR or Admin can approve or reject an EMI deferment request.');
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;

    const action = String(req.body?.action || '').trim().toUpperCase();
    if (!['APPROVE', 'REJECT'].includes(action)) {
      return fail(res, 422, 'Action must be APPROVE or REJECT.');
    }

    const remark = String(req.body?.remark || '').trim().slice(0, 500);
    if (action === 'REJECT' && remark.length < 3) {
      return fail(res, 422, 'Please enter a rejection remark (at least 3 characters).');
    }

    const { defermentId, month, year } = req.body || {};
    const target = (loan.deferments || []).find(
      (d) =>
        d.status === 'PENDING' &&
        (defermentId
          ? String(d._id) === String(defermentId)
          : Number(d.month) === Number(month) && Number(d.year) === Number(year))
    );
    if (!target) {
      return fail(res, 404, 'Pending deferment request not found.');
    }

    if (action === 'APPROVE') {
      if (loan.status !== 'PAID') {
        return fail(res, 409, `Only active disbursed loans can be deferred (current: ${loan.status}).`);
      }

      let joiningDate = loan.joiningDate;
      if (!joiningDate && loan.employee) {
        const empDoc = await Employee.findById(loan.employee).select('joiningDate').lean();
        joiningDate = empDoc?.joiningDate;
      }
      const maxDeferments = getMaxDefermentsByJoiningDate(joiningDate);
      const activeDeferments = (loan.deferments || []).filter((d) => d.status === 'ACTIVE');
      if (activeDeferments.length >= maxDeferments) {
        return fail(res, 422, `Maximum EMI deferments (${maxDeferments}) already used for this loan.`);
      }

      const alreadyPaid = (loan.paidInstallments || []).some(
        (p) => Number(p.month) === Number(target.month) && Number(p.year) === Number(target.year)
      );
      if (alreadyPaid) {
        return fail(res, 409, `EMI for ${target.month}/${target.year} has already been paid.`);
      }

      const alreadyActive = activeDeferments.some(
        (d) => Number(d.month) === Number(target.month) && Number(d.year) === Number(target.year)
      );
      if (alreadyActive) {
        return fail(res, 409, `EMI deferment for ${target.month}/${target.year} is already active.`);
      }

      target.status = 'ACTIVE';
      target.decidedBy = req.user._id;
      target.decidedAt = new Date();
      target.decisionRemark = remark;
      await loan.save();

      const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
      await loanNotifications.notifyApplicantStatus(req, populated, {
        title: 'EMI Deferment Approved ✅',
        description: `HR approved your EMI deferment for ${target.month}/${target.year} on loan ${populated.applicationNo}. ₹${Number(target.chargeAmount || 500)} charge applies next month.`,
        stage: 'DEFERMENT_APPROVED',
      });

      return res.json({
        success: true,
        message: `Deferment for ${target.month}/${target.year} approved and applied to payroll & schedule.`,
        data: populated,
      });
    }

    target.status = 'REJECTED';
    target.decidedBy = req.user._id;
    target.decidedAt = new Date();
    target.decisionRemark = remark;
    await loan.save();

    const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
    await loanNotifications.notifyApplicantStatus(req, populated, {
      title: 'EMI Deferment Rejected ❌',
      description: `HR rejected your EMI deferment request for ${target.month}/${target.year} on loan ${populated.applicationNo}. Reason: ${remark}. Normal EMI will apply.`,
      stage: 'DEFERMENT_REJECTED',
    });

    return res.json({
      success: true,
      message: `Deferment request for ${target.month}/${target.year} rejected.`,
      data: populated,
    });
  } catch (err) {
    return res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/cancel-deferment — HR/Admin cancels an active EMI deferment */
exports.cancelLoanDeferment = async (req, res) => {
  try {
    if (!access.isHR(req.user) && !access.isCompanyAdmin(req.user) && !access.isSuperAdmin(req.user)) {
      return fail(res, 403, 'Only HR or Admin can cancel an EMI deferment.');
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;

    const remark = String(req.body?.remark || '').trim().slice(0, 500);
    if (remark.length < 3) {
      return fail(res, 422, 'Cancellation remark is required (at least 3 characters).');
    }

    const { defermentId, month, year } = req.body || {};
    const target = (loan.deferments || []).find(
      (d) =>
        d.status === 'ACTIVE' &&
        (defermentId
          ? String(d._id) === String(defermentId)
          : Number(d.month) === Number(month) && Number(d.year) === Number(year))
    );
    if (!target) {
      return fail(res, 404, 'Active deferment not found.');
    }

    target.status = 'CANCELLED';
    target.cancelledBy = req.user._id;
    target.cancelledAt = new Date();
    target.cancelRemark = remark;
    await loan.save();

    const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
    await loanNotifications.notifyApplicantStatus(req, populated, {
      title: 'EMI Deferment Cancelled by HR ❌',
      description: `HR cancelled your EMI deferment for ${target.month}/${target.year} on loan ${populated.applicationNo}. Reason: ${remark}. Normal EMI will apply in payroll.`,
      stage: 'DEFERMENT_CANCELLED',
    });

    return res.json({
      success: true,
      message: `Deferment for ${target.month}/${target.year} cancelled. Payroll & schedule updated.`,
      data: populated,
    });
  } catch (err) {
    return res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/mark-resigned — HR/Admin marks an employee as resigned during active loan tenure (Clause 9.1) */
exports.markLoanResigned = async (req, res) => {
  try {
    if (!access.isHR(req.user) && !access.isCompanyAdmin(req.user) && !access.isSuperAdmin(req.user)) {
      return fail(res, 403, 'Only HR or Admin can mark an employee as resigned.');
    }
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;
    if (loan.status !== 'PAID') {
      return fail(res, 409, `Only active PAID loans can be marked resigned (current: ${loan.status}).`);
    }

    const { resignationDate, lastWorkingDay, remark } = req.body || {};
    const cleanRemark = String(remark || '').trim().slice(0, 500);
    if (cleanRemark.length < 3) {
      return fail(res, 422, 'HR remark is required (at least 3 characters).');
    }
    const resDate = resignationDate ? new Date(resignationDate) : new Date();
    const lwdDate = lastWorkingDay ? new Date(lastWorkingDay) : null;
    if (Number.isNaN(resDate.getTime()) || (lwdDate && Number.isNaN(lwdDate.getTime()))) {
      return fail(res, 422, 'Invalid resignation date or last working day.');
    }

    loan.resignation = {
      ...(loan.resignation || {}),
      isResigned: true,
      resignationDate: resDate,
      lastWorkingDay: lwdDate,
      markedBy: req.user._id,
      markedAt: new Date(),
      remark: cleanRemark,
    };
    await loan.save();

    const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
    const accountsUsers = await resolveAccountsUsers(loan.companyId);
    const quote = computeFullRepaymentQuote(populated);
    await Promise.all([
      loanNotifications.notifyApplicantStatus(req, populated, {
        title: 'Resignation Loan Repayment Due ⚠️',
        description: `HR marked resignation on loan ${populated.applicationNo}. Total immediate repayment due: ₹${quote.totalAmount.toLocaleString('en-IN')}.`,
        stage: 'RESIGNATION_MARKED',
      }),
      ...accountsUsers.map((acc) =>
        loanNotifications.notifyApplicantStatus(
          req,
          { ...populated, user: acc._id },
          {
            title: 'Resigned Employee Loan FnF Pending ⚠️',
            description: `${populated.employeeName} (${populated.employeeCode || ''}) resigned with active loan ${populated.applicationNo}. Settlement due: ₹${quote.totalAmount.toLocaleString('en-IN')}.`,
            stage: 'RESIGNATION_MARKED',
          }
        )
      ),
    ]);

    return res.json({
      success: true,
      message: `Resignation recorded. Settlement due: ₹${quote.totalAmount.toLocaleString('en-IN')}.`,
      data: populated,
    });
  } catch (err) {
    return res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/extend-notice-charge — HR/Admin extends notice period & levies Rs. 2,000/month (Clause 9.2) */
exports.addExtendedNoticeCharge = async (req, res) => {
  try {
    if (!access.isHR(req.user) && !access.isCompanyAdmin(req.user) && !access.isSuperAdmin(req.user)) {
      return fail(res, 403, 'Only HR or Admin can extend notice period and levy charge.');
    }
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;
    if (loan.status !== 'PAID' || !loan.resignation?.isResigned) {
      return fail(res, 409, 'Loan must be active (PAID) and marked resigned before extending notice period.');
    }

    const months = Math.max(1, Math.min(12, Math.round(Number(req.body?.months) || 1)));
    const amount = months * 2000;
    const extendedUntil = req.body?.extendedLastWorkingDay ? new Date(req.body.extendedLastWorkingDay) : null;
    if (extendedUntil && Number.isNaN(extendedUntil.getTime())) {
      return fail(res, 422, 'Invalid extended last working day.');
    }
    const cleanRemark = String(req.body?.remark || '').trim().slice(0, 500);
    if (cleanRemark.length < 3) {
      return fail(res, 422, 'HR remark is required (at least 3 characters).');
    }

    if (!Array.isArray(loan.resignation.extendedNoticeCharges)) {
      loan.resignation.extendedNoticeCharges = [];
    }
    loan.resignation.extendedNoticeCharges.push({
      months,
      amount,
      extendedUntil,
      remark: cleanRemark,
      addedBy: req.user._id,
      addedAt: new Date(),
    });
    if (extendedUntil) {
      loan.resignation.extendedLastWorkingDay = extendedUntil;
    }
    await loan.save();

    const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
    await loanNotifications.notifyApplicantStatus(req, populated, {
      title: 'Notice Period Extended (₹2,000/mo Charge) ⚠️',
      description: `Notice period extended by ${months} month(s) on loan ${populated.applicationNo}. ₹${amount.toLocaleString('en-IN')} added to settlement due.`,
      stage: 'NOTICE_EXTENDED',
    });

    return res.json({
      success: true,
      message: `Extended notice period by ${months} month(s) and added ₹${amount.toLocaleString('en-IN')} charge.`,
      data: populated,
    });
  } catch (err) {
    return res.status(err.status || 500).json({ success: false, message: err.message });
  }
};

/** POST /api/loans/:id/accounts-fnf-settle — Accounts settles & closes resigned employee's loan via FnF / Salary / Leave Encashment (Clause 9.2.3) */
exports.settleLoanFnfByAccounts = async (req, res) => {
  try {
    if (!access.isAccounts(req.user) && !access.isCompanyAdmin(req.user) && !access.isSuperAdmin(req.user)) {
      return fail(res, 403, 'Only Accounts or Admin can settle resigned employee loans via FnF.');
    }
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return fail(res, 400, 'Invalid loan application id.');

    const loan = await LoanApplication.findById(id);
    if (!loan) return fail(res, 404, 'Loan application not found.');
    if (!assertLoanCompanyAccess(req, loan, res)) return;
    if (loan.status !== 'PAID' || !loan.resignation?.isResigned) {
      return fail(res, 409, 'Loan must be active (PAID) and marked resigned for FnF settlement.');
    }

    const recoverySource = String(req.body?.recoverySource || 'Full & Final Settlement').trim().slice(0, 120);
    const proofUrl = String(req.body?.proofUrl || '').trim();
    const cleanRemark = String(req.body?.remark || '').trim().slice(0, 500);
    if (!proofUrl) {
      return fail(res, 422, 'Settlement proof screenshot is required.');
    }
    if (cleanRemark.length < 3) {
      return fail(res, 422, 'Accounts settlement remark is required (at least 3 characters).');
    }

    const quote = computeFullRepaymentQuote(loan);
    const now = new Date();

    for (const c of loan.insufficientSalaryCarryForwards || []) {
      if (c.status === 'PENDING') {
        c.status = 'RECOVERED';
        c.recoveredAt = now;
      }
    }

    loan.resignation.fnfSettlement = {
      status: 'SETTLED',
      totalAmount: quote.totalAmount,
      recoverySource,
      proofUrl,
      remark: cleanRemark,
      settledBy: req.user._id,
      settledAt: now,
    };
    loan.closedByFullRepayment = true;
    loan.status = 'CLOSED';
    loan.closedAt = now;
    await loan.save();

    const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
    const [hrUsers, accountsUsers] = await Promise.all([
      resolveHrUsers(loan.companyId),
      resolveAccountsUsers(loan.companyId),
    ]);
    await loanNotifications.notifyLoanClosed(req, populated, { hrUsers, accountsUsers });

    return res.json({
      success: true,
      message: `Loan settled via ${recoverySource} (₹${quote.totalAmount.toLocaleString('en-IN')}) and closed.`,
      data: populated,
    });
  } catch (err) {
    return res.status(err.status || 500).json({ success: false, message: err.message });
  }
};
