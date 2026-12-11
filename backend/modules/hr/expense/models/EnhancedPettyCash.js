const mongoose = require('mongoose');

/**
 * Enhanced Petty Cash Tracking, Defer Approval, and Daily Penalty Models.
 * All money is stored in integer paise (consistent with PettyCashWallet / PettyCashTransaction).
 *
 *   EnhancedPettyCashCredit       one per individual enhanced petty cash credit received by an employee
 *   EnhancedPettyCashDeferRequest Reporting Manager approval record when employee selects Defer
 *   EnhancedPettyCashPenalty      append-only daily 10% penalty ledger (unique per credit + IST date)
 */
const { ObjectId } = mongoose.Schema.Types;
const intPaise = {
  type: Number,
  default: 0,
  validate: { validator: Number.isInteger, message: 'Amount must be integer paise' },
};

const ENHANCED_CREDIT_STATUSES = [
  'AWAITING_LODGING_DECISION',
  'RETURN_AWAITING_CLAIM_PAYMENT',
  'DEFER_PENDING_RM',
  'DEFERRED',
  'RETURN_DUE',
  'RETURN_REQUEST_PENDING_ACCOUNTS',
  'RETURNED',
  'REVERSED',
];

const ENHANCED_SOURCE_TYPES = ['COMPANY_REQUEST', 'TEAM_LEAD_ADVANCE', 'DIRECT_ENHANCEMENT'];
const DEADLINE_TRIGGERS = ['', 'CLAIM_PAID', 'DEFER_REJECTED'];
const DEFER_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'];

const pausedPeriodSchema = new mongoose.Schema({
  from: { type: Date, required: true },
  to: { type: Date, default: null },
  returnRequestId: { type: ObjectId, ref: 'PettyCashReturnRequest', default: null },
  reason: { type: String, default: 'Return request pending with Accounts' },
}, { _id: false });

const creditHistorySchema = new mongoose.Schema({
  action: { type: String, required: true },
  description: { type: String, default: '' },
  timestamp: { type: Date, default: Date.now },
  actorId: { type: ObjectId, ref: 'User', default: null },
  actorName: { type: String, default: '' },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
}, { _id: false });

const enhancedCreditSchema = new mongoose.Schema({
  companyId: { type: ObjectId, ref: 'Company', required: true, index: true },
  walletId: { type: ObjectId, ref: 'PettyCashWallet', required: true },
  employeeId: { type: ObjectId, ref: 'User', required: true, index: true },
  sourceType: { type: String, enum: ENHANCED_SOURCE_TYPES, default: 'COMPANY_REQUEST' },
  requestId: { type: ObjectId, ref: 'PettyCashRequest', default: null, index: true },
  creditTxnId: { type: ObjectId, ref: 'PettyCashTransaction', required: true },
  creditedAt: { type: Date, required: true },
  creditedAmountPaise: { ...intPaise, min: 1, required: true },
  returnedAmountPaise: intPaise,
  outstandingAmountPaise: { ...intPaise, min: 0, required: true },
  status: { type: String, enum: ENHANCED_CREDIT_STATUSES, default: 'AWAITING_LODGING_DECISION', index: true },

  // Latest Return / Defer decision taken on a Lodging Claim
  decision: {
    lastChoice: { type: String, enum: ['', 'RETURN', 'DEFER'], default: '' },
    decidedAt: { type: Date, default: null },
    lodgingClaimId: { type: ObjectId, ref: 'ExpenseClaim', default: null },
    lodgingClaimNumber: { type: String, default: '' },
    reason: { type: String, default: '' },
  },

  // 2-day exact return deadline (48h from Lodging Claim Paid OR Defer Rejected)
  returnDeadlineAt: { type: Date, default: null, index: true },
  deadlineTrigger: { type: String, enum: DEADLINE_TRIGGERS, default: '' },
  deadlineTriggeredAt: { type: Date, default: null },

  activeDeferRequestId: { type: ObjectId, ref: 'EnhancedPettyCashDeferRequest', default: null },
  activeReturnRequestId: { type: ObjectId, ref: 'PettyCashReturnRequest', default: null },
  pendingAccountsSince: { type: Date, default: null },
  accountsPausedPeriods: [pausedPeriodSchema],

  // Daily penalty tracking
  totalPenaltyPaise: intPaise,
  penaltyPaidPaise: intPaise,
  lastPenaltyDate: { type: String, default: '' }, // YYYY-MM-DD (IST)
  deadlineApproachingNotifiedAt: { type: Date, default: null },
  deadlineExpiredNotifiedAt: { type: Date, default: null },

  // Confirmation of return by Accounts
  returnedAt: { type: Date, default: null },
  confirmedBy: { type: ObjectId, ref: 'User', default: null },
  confirmedByName: { type: String, default: '' },
  returnTxnId: { type: ObjectId, ref: 'PettyCashTransaction', default: null },

  history: [creditHistorySchema],
}, { timestamps: true });

enhancedCreditSchema.index({ companyId: 1, creditTxnId: 1 }, { unique: true });
enhancedCreditSchema.index({ companyId: 1, employeeId: 1, status: 1, creditedAt: -1 });
enhancedCreditSchema.index({ status: 1, returnDeadlineAt: 1 });

const deferRequestSchema = new mongoose.Schema({
  companyId: { type: ObjectId, ref: 'Company', required: true, index: true },
  employeeId: { type: ObjectId, ref: 'User', required: true, index: true },
  enhancedCreditId: { type: ObjectId, ref: 'EnhancedPettyCashCredit', required: true, index: true },
  lodgingClaimId: { type: ObjectId, ref: 'ExpenseClaim', default: null },
  lodgingClaimNumber: { type: String, default: '' },
  enhancedAmountPaise: { ...intPaise, min: 1, required: true },
  outstandingAmountPaise: { ...intPaise, min: 0, required: true },
  reason: { type: String, default: '', trim: true, maxlength: 500 },
  reportingManagerId: { type: ObjectId, ref: 'User', required: true, index: true },
  reportingManagerName: { type: String, default: '' },
  status: { type: String, enum: DEFER_STATUSES, default: 'PENDING', index: true },
  decidedBy: { type: ObjectId, ref: 'User', default: null },
  decidedByName: { type: String, default: '' },
  decidedAt: { type: Date, default: null },
  decisionRemarks: { type: String, default: '', maxlength: 500 },
  returnDeadlineAt: { type: Date, default: null },
}, { timestamps: true });

deferRequestSchema.index({ companyId: 1, reportingManagerId: 1, status: 1, createdAt: -1 });
deferRequestSchema.index({ companyId: 1, status: 1, createdAt: -1 });

const penaltySchema = new mongoose.Schema({
  companyId: { type: ObjectId, ref: 'Company', required: true, index: true },
  walletId: { type: ObjectId, ref: 'PettyCashWallet', required: true },
  employeeId: { type: ObjectId, ref: 'User', required: true, index: true },
  enhancedCreditId: { type: ObjectId, ref: 'EnhancedPettyCashCredit', required: true, index: true },
  penaltyDate: { type: String, required: true }, // YYYY-MM-DD (IST)
  ratePercent: { type: Number, default: 10 },
  outstandingAmountPaise: { ...intPaise, min: 1, required: true },
  penaltyAmountPaise: { ...intPaise, min: 1, required: true },
  deadlineAt: { type: Date, required: true },
  reason: { type: String, default: '' },
  appliedAt: { type: Date, default: Date.now },
}, { timestamps: { createdAt: true, updatedAt: false } });

// Strict DB-level guarantee: never apply duplicate daily penalty for the same enhanced credit on the same date
penaltySchema.index({ enhancedCreditId: 1, penaltyDate: 1 }, { unique: true });
penaltySchema.index({ companyId: 1, employeeId: 1, penaltyDate: -1 });

const model = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);

module.exports = {
  EnhancedPettyCashCredit: model('EnhancedPettyCashCredit', enhancedCreditSchema),
  EnhancedPettyCashDeferRequest: model('EnhancedPettyCashDeferRequest', deferRequestSchema),
  EnhancedPettyCashPenalty: model('EnhancedPettyCashPenalty', penaltySchema),
  ENHANCED_CREDIT_STATUSES,
  ENHANCED_SOURCE_TYPES,
  DEADLINE_TRIGGERS,
  DEFER_STATUSES,
};
