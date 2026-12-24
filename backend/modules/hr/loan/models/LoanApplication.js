const mongoose = require('mongoose');

const LoanStageApprovalSchema = new mongoose.Schema({
  approver: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  status: {
    type: String,
    enum: ['PENDING', 'APPROVED', 'REJECTED'],
    default: 'PENDING',
  },
  decidedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  decidedAt: {
    type: Date,
    default: null,
  },
  remark: {
    type: String,
    trim: true,
    default: '',
  },
  amount: {
    type: Number,
    default: null,
    min: 0,
  },
}, { _id: false });

const LoanAccountsApprovalSchema = new mongoose.Schema({
  status: {
    type: String,
    enum: ['PENDING', 'PAID', 'REJECTED'],
    default: 'PENDING',
  },
  paidBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  paidAt: {
    type: Date,
    default: null,
  },
  paymentReference: {
    type: String,
    trim: true,
    default: '',
  },
  paymentMode: {
    type: String,
    trim: true,
    default: '',
  },
  paymentProofUrl: {
    type: String,
    trim: true,
    default: '',
  },
  paymentProof: {
    name: { type: String, trim: true, default: '' },
    url: { type: String, trim: true, default: '' },
    type: { type: String, trim: true, default: '' },
    size: { type: Number, default: 0 },
  },
  remark: {
    type: String,
    trim: true,
    default: '',
  },
}, { _id: false });

const LoanApplicationSchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: true,
    index: true,
  },
  applicationNo: {
    type: String,
    required: true,
    trim: true,
    uppercase: true,
  },
  applicationDate: {
    type: Date,
    default: Date.now,
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  employee: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Employee',
    default: null,
  },
  employeeName: {
    type: String,
    trim: true,
    default: '',
  },
  employeeCode: {
    type: String,
    trim: true,
    default: '',
  },
  designation: {
    type: String,
    trim: true,
    default: '',
  },
  department: {
    type: String,
    trim: true,
    default: '',
  },
  joiningDate: {
    type: Date,
    default: null,
  },
  monthlyGrossSalary: {
    type: Number,
    default: 0,
    min: 0,
  },
  requestedAmount: {
    type: Number,
    required: true,
    min: 1,
  },
  sanctionedAmount: {
    type: Number,
    default: null,
    min: 0,
  },
  tenureMonths: {
    type: Number,
    required: true,
    min: 1,
  },
  interestRate: {
    type: Number,
    default: 14,
    min: 0,
  },
  monthlyEmi: {
    type: Number,
    default: 0,
    min: 0,
  },
  totalInterest: {
    type: Number,
    default: 0,
    min: 0,
  },
  totalPayable: {
    type: Number,
    default: 0,
    min: 0,
  },
  status: {
    type: String,
    enum: ['VP_PENDING', 'CEO_PENDING', 'ACCOUNTS_PENDING', 'PAID', 'CLOSED', 'REJECTED'],
    default: 'VP_PENDING',
    index: true,
  },
  closedAt: {
    type: Date,
    default: null,
  },
  sanctionLetterIssuedAt: {
    type: Date,
    default: null,
  },
  sanctionLetterRefNo: {
    type: String,
    trim: true,
    default: '',
  },
  closedByFullRepayment: {
    type: Boolean,
    default: false,
  },
  closedByPayroll: {
    month: { type: Number, default: null },
    year: { type: Number, default: null },
    verifiedAt: { type: Date, default: null },
  },
  fullRepaymentRequest: {
    status: {
      type: String,
      enum: ['NONE', 'PENDING_VERIFICATION', 'VERIFIED', 'REJECTED'],
      default: 'NONE',
    },
    requestedAt: { type: Date, default: null },
    dayOfMonth: { type: Number, default: null },
    outstandingAmount: { type: Number, default: 0 },
    interestApplied: { type: Number, default: 0 },
    totalAmount: { type: Number, default: 0 },
    proofUrl: { type: String, trim: true, default: '' },
    proof: {
      name: { type: String, trim: true, default: '' },
      url: { type: String, trim: true, default: '' },
      type: { type: String, trim: true, default: '' },
      size: { type: Number, default: 0 },
    },
    remark: { type: String, trim: true, default: '' },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    verifiedAt: { type: Date, default: null },
    verifyRemark: { type: String, trim: true, default: '' },
  },
  partialRepayments: [{
    amount: { type: Number, required: true, min: 1 },
    status: {
      type: String,
      enum: ['PENDING_VERIFICATION', 'VERIFIED', 'REJECTED'],
      default: 'PENDING_VERIFICATION',
    },
    requestedAt: { type: Date, default: Date.now },
    paidMonthsAtRequest: { type: Number, default: 0 },
    previousOutstanding: { type: Number, default: 0 },
    newOutstanding: { type: Number, default: 0 },
    previousEmi: { type: Number, default: 0 },
    revisedEmi: { type: Number, default: 0 },
    remainingTenure: { type: Number, default: 0 },
    proofUrl: { type: String, trim: true, default: '' },
    proof: {
      name: { type: String, trim: true, default: '' },
      url: { type: String, trim: true, default: '' },
      type: { type: String, trim: true, default: '' },
      size: { type: Number, default: 0 },
    },
    remark: { type: String, trim: true, default: '' },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    verifiedAt: { type: Date, default: null },
    verifyRemark: { type: String, trim: true, default: '' },
  }],
  paidInstallments: [{
    month: { type: Number, required: true, min: 1, max: 12 },
    year: { type: Number, required: true },
    amount: { type: Number, default: 0, min: 0 },
    payrollEntryId: { type: mongoose.Schema.Types.ObjectId, ref: 'PayrollEntry', default: null },
    paidAt: { type: Date, default: Date.now },
    paidBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    proofUrl: { type: String, trim: true, default: '' },
  }],
  deferments: [{
    month: { type: Number, required: true, min: 1, max: 12 },
    year: { type: Number, required: true },
    status: { type: String, enum: ['PENDING', 'ACTIVE', 'REJECTED', 'CANCELLED'], default: 'PENDING' },
    chargeAmount: { type: Number, default: 500, min: 0 },
    reason: { type: String, trim: true, default: '' },
    requestedAt: { type: Date, default: Date.now },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedAt: { type: Date, default: null },
    decisionRemark: { type: String, trim: true, default: '' },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null },
    cancelRemark: { type: String, trim: true, default: '' },
  }],
  insufficientSalaryCarryForwards: [{
    month: { type: Number, required: true, min: 1, max: 12 },
    year: { type: Number, required: true },
    unpaidEmi: { type: Number, required: true, min: 0 },
    chargeAmount: { type: Number, default: 1000, min: 0 },
    status: { type: String, enum: ['PENDING', 'RECOVERED'], default: 'PENDING' },
    recordedAt: { type: Date, default: Date.now },
    recoveredAt: { type: Date, default: null },
    recoveredMonth: { type: Number, default: null },
    recoveredYear: { type: Number, default: null },
  }],
  resignation: {
    isResigned: { type: Boolean, default: false },
    resignationDate: { type: Date, default: null },
    lastWorkingDay: { type: Date, default: null },
    extendedLastWorkingDay: { type: Date, default: null },
    markedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    markedAt: { type: Date, default: null },
    remark: { type: String, trim: true, default: '' },
    extendedNoticeCharges: [{
      months: { type: Number, default: 1, min: 1 },
      amount: { type: Number, default: 2000, min: 0 },
      extendedUntil: { type: Date, default: null },
      remark: { type: String, trim: true, default: '' },
      addedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      addedAt: { type: Date, default: Date.now },
    }],
    fnfSettlement: {
      status: { type: String, enum: ['NONE', 'SETTLED'], default: 'NONE' },
      totalAmount: { type: Number, default: 0, min: 0 },
      recoverySource: { type: String, trim: true, default: '' },
      proofUrl: { type: String, trim: true, default: '' },
      remark: { type: String, trim: true, default: '' },
      settledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      settledAt: { type: Date, default: null },
    },
  },
  vpApproval: {
    type: LoanStageApprovalSchema,
    default: () => ({ status: 'PENDING' }),
  },
  ceoApproval: {
    type: LoanStageApprovalSchema,
    default: () => ({ status: 'PENDING' }),
  },
  accountsApproval: {
    type: LoanAccountsApprovalSchema,
    default: () => ({ status: 'PENDING' }),
  },
}, {
  timestamps: true,
});

LoanApplicationSchema.index({ companyId: 1, applicationNo: 1 }, { unique: true });
LoanApplicationSchema.index({ companyId: 1, status: 1, createdAt: -1 });
LoanApplicationSchema.index({ 'vpApproval.approver': 1, status: 1 });
LoanApplicationSchema.index({ 'ceoApproval.approver': 1, status: 1 });

module.exports = mongoose.model('LoanApplication', LoanApplicationSchema);
