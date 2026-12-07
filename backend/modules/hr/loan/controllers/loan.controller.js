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
];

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

    res.json({ success: true, data });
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
      }
      query = { ...baseCompany, $or: orConds };
    }

    const pendingConds = [
      { status: 'VP_PENDING', 'vpApproval.approver': uid },
      { status: 'CEO_PENDING', 'ceoApproval.approver': uid },
      ...(isCeo ? [{ status: 'CEO_PENDING' }] : []),
      ...(isAcc ? [{ status: 'ACCOUNTS_PENDING' }] : []),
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
      status: ['ACCOUNTS_PENDING', 'PAID', 'REJECTED'].includes(statusFilter) ? statusFilter : 'ACCOUNTS_PENDING',
    };

    const data = await LoanApplication.find(query)
      .sort('-createdAt')
      .populate(POPULATE)
      .lean();

    res.json({ success: true, data });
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
    const validStatuses = ['VP_PENDING', 'CEO_PENDING', 'ACCOUNTS_PENDING', 'PAID', 'REJECTED'];
    const query = {
      ...(companyId && companyId !== 'ALL' ? { companyId } : {}),
      ...(validStatuses.includes(statusFilter) ? { status: statusFilter } : {}),
    };

    const data = await LoanApplication.find(query)
      .sort('-createdAt')
      .populate(POPULATE)
      .lean();

    res.json({ success: true, data });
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
