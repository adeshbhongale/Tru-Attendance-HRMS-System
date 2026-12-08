const mongoose = require('mongoose');
const LoanApplication = require('../models/LoanApplication');
const Employee = require('../../../../models/Employee');
const access = require('../../expense/services/expenseAccess');
const { formatINR } = require('../../expense/services/claimRules');
const {
  isCeoUser,
  resolveDepartmentVp,
  resolveCeo,
  resolveAccountsUsers,
  resolveHrUsers,
} = require('../services/loanApproverService');
const loanNotifications = require('../services/loanNotifications');

const fail = (res, status, message) => res.status(status).json({ success: false, message });

const POPULATE = [
  { path: 'user', select: 'name fullName employeeIdCode department designation role roleCode' },
  { path: 'vpApproval.approver', select: 'name fullName employeeIdCode department designation role roleCode' },
  { path: 'vpApproval.decidedBy', select: 'name fullName employeeIdCode' },
  { path: 'ceoApproval.approver', select: 'name fullName employeeIdCode department designation role roleCode' },
  { path: 'ceoApproval.decidedBy', select: 'name fullName employeeIdCode' },
  { path: 'accountsApproval.paidBy', select: 'name fullName employeeIdCode' },
  { path: 'fullRepaymentRequest.verifiedBy', select: 'name fullName employeeIdCode' },
  { path: 'partialRepayments.verifiedBy', select: 'name fullName employeeIdCode' },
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
  const paidDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
  if (paidDate) {
    const paidIst = new Date(new Date(paidDate).getTime() + istOffsetMs);
    const monthsElapsed =
      (nowYear - paidIst.getUTCFullYear()) * 12 +
      (nowMonth - (paidIst.getUTCMonth() + 1));
    paidMonthsCount = Math.min(tenureMonths, Math.max(0, monthsElapsed));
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
    const interest = monthlyRate > 0 ? Math.round(opening * monthlyRate) : 0;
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
  const totalAmount = outstandingAmount + interestApplied;

  return {
    dayOfMonth,
    outstandingAmount,
    interestApplied,
    totalAmount,
  };
}

function isLoanStillActive(loan, referenceDate = new Date()) {
  if (!loan) return false;
  const st = String(loan.status || '').toUpperCase();
  if (['VP_PENDING', 'CEO_PENDING', 'ACCOUNTS_PENDING'].includes(st)) {
    return true;
  }
  if (st === 'PAID') {
    const tenure = Number(loan.tenureMonths) || 0;
    if (tenure <= 0) return false;
    const paidDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
    if (!paidDate) return true;
    const istOffsetMs = 5.5 * 60 * 60 * 1000;
    const nowIst = new Date(referenceDate.getTime() + istOffsetMs);
    const paidIst = new Date(new Date(paidDate).getTime() + istOffsetMs);
    const monthsElapsed =
      (nowIst.getUTCFullYear() - paidIst.getUTCFullYear()) * 12 +
      (nowIst.getUTCMonth() - paidIst.getUTCMonth());
    return monthsElapsed >= 0 && monthsElapsed < tenure;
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
      requestedAmount: Math.round(reqAmt),
      tenureMonths: Math.round(tenure),
      interestRate: Number(interestRate) || 14,
      monthlyEmi: Math.round(Number(monthlyEmi) || 0),
      totalInterest: Math.round(Number(totalInterest) || 0),
      totalPayable: Math.round(Number(totalPayable) || 0),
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

    const companyId = access.resolveCompanyId(req);
    if (companyId && companyId !== 'ALL' && String(loan.companyId) !== String(companyId)) {
      return fail(res, 403, 'Access denied for this company.');
    }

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

    loan.accountsApproval = {
      status: 'PAID',
      paidBy: req.user._id,
      paidAt: new Date(),
      paymentReference: String(req.body?.paymentReference || '').trim().slice(0, 120),
      paymentMode: String(req.body?.paymentMode || 'Bank Transfer').trim().slice(0, 60),
      paymentProofUrl: proofUrl,
      paymentProof: proofObj,
      remark: payRemark,
    };
    loan.status = 'PAID';
    await loan.save();

    const populated = await LoanApplication.findById(loan._id).populate(POPULATE).lean();
    await loanNotifications.notifyApplicantStatus(req, populated, {
      title: 'Loan Amount Disbursed 💰',
      description: `Your loan ${populated.applicationNo} of ${formatINR(populated.sanctionedAmount || populated.requestedAmount)} has been marked as paid by Accounts.`,
      stage: 'PAID',
    });

    res.json({ success: true, message: 'Loan marked as paid.', data: populated });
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
