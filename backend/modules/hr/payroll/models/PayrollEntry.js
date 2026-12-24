const mongoose = require('mongoose');

const PayrollEntrySchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: true,
    index: true,
  },
  employee: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Employee',
    required: true,
  },
  month: {
    type: Number,
    required: true,
    min: 1,
    max: 12,
  },
  year: {
    type: Number,
    required: true,
  },
  // null = use approved leaves fetched automatically from Leave collection;
  // number >= 0 = manual HR override for this month
  leaves: {
    type: Number,
    default: null,
    min: 0,
  },
  lateDeductionOverride: {
    type: Number,
    default: null,
    min: 0,
  },
  halfDayDeductionOverride: {
    type: Number,
    default: null,
    min: 0,
  },
  otherDeduction: {
    type: Number,
    default: 0,
    min: 0,
  },
  basicSalary: {
    type: Number,
    default: 0,
    min: 0,
  },
  da: {
    type: Number,
    default: 0,
    min: 0,
  },
  basicDA: {
    type: Number,
    default: 0,
    min: 0,
  },
  hra: {
    type: Number,
    default: 0,
    min: 0,
  },
  washingAllowance: {
    type: Number,
    default: 0,
    min: 0,
  },
  otherAllowance: {
    type: Number,
    default: 0,
    min: 0,
  },
  pf: {
    type: Number,
    default: 0,
    min: 0,
  },
  esic: {
    type: Number,
    default: 0,
    min: 0,
  },
  pt: {
    type: Number,
    default: 0,
    min: 0,
  },
  ptOverride: {
    type: Number,
    default: null,
    min: 0,
  },
  statutoryTotalOverride: {
    type: Number,
    default: null,
    min: 0,
  },
  retentionOverride: {
    type: Number,
    default: null,
    min: 0,
  },
  advance: {
    type: Number,
    default: 0,
    min: 0,
  },
  loan: {
    type: Number,
    default: 0,
    min: 0,
  },
  incentive: {
    type: Number,
    default: 0,
    min: 0,
  },
  salaryOnHold: {
    type: Boolean,
    default: false,
  },
  salarySlabOverride: {
    type: String,
    enum: ['7-10', '11-13', '14-16', '', null],
    default: null,
  },
  // Per-month overrides used when editing a previous/locked month without mutating current Employee master
  basicPayOverride: {
    type: Number,
    default: null,
    min: 0,
  },
  uanOverride: {
    type: String,
    default: null,
  },
  employmentStatusOverride: {
    type: String,
    default: null,
  },
  verified: {
    type: Boolean,
    default: false,
  },
  locked: {
    type: Boolean,
    default: false,
  },
  lockedAt: {
    type: Date,
    default: null,
  },
  lockedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  // Frozen snapshot of computed payroll row so previous-month verified salaries never change under new policies
  lockedSnapshot: {
    type: mongoose.Schema.Types.Mixed,
    default: null,
  },
  accountsPaid: {
    type: Boolean,
    default: false,
  },
  accountsPaidAt: {
    type: Date,
    default: null,
  },
  accountsPaidBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  accountsPaymentProofUrl: {
    type: String,
    trim: true,
    default: '',
  },
  accountsPaymentProof: {
    name: { type: String, trim: true, default: '' },
    url: { type: String, trim: true, default: '' },
    type: { type: String, trim: true, default: '' },
    size: { type: Number, default: 0 },
  },
  accountsPaymentRemark: {
    type: String,
    trim: true,
    default: '',
  },
  payslipGenerated: {
    type: Boolean,
    default: false,
  },
  payslipGeneratedAt: {
    type: Date,
    default: null,
  },
  payslipGeneratedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  loanEmiDeducted: {
    type: Number,
    default: 0,
    min: 0,
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
}, {
  timestamps: true,
});

// Unique compound index: one entry per employee per month per company
PayrollEntrySchema.index(
  { companyId: 1, employee: 1, month: 1, year: 1 },
  { unique: true }
);

module.exports = mongoose.model('PayrollEntry', PayrollEntrySchema);
