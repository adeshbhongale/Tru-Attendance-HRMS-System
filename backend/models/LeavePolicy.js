const mongoose = require('mongoose');

// Defines how a company allocates a leave type: the allocation period,
// carry-forward rules, and new-joiner proration. Entitlement amounts live in
// LeavePolicyRule (per employee / role / level / grade / department / company).
// Effective entitlement is resolved by scope priority:
//   Employee > Role > Level > Department > Company default.
const LeavePolicySchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: [true, 'Leave policy must belong to a company'],
    index: true,
  },
  leaveTypeRef: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'LeaveType',
    required: true,
    index: true,
  },
  name: {
    type: String,
    trim: true,
  },
  periodType: {
    type: String,
    enum: ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'FISCAL_YEAR'],
    default: 'FISCAL_YEAR',
    required: [true, 'Please select an allocation period'],
  },
  carryForward: {
    type: Boolean,
    default: false,
  },
  maxCarryForward: {
    type: Number,
    min: 0,
    default: 0,
  },
  prorateNewJoiner: {
    type: Boolean,
    default: true,
  },
  // Dynamic HR policy rules (CL / LTA / BL / SL)
  sandwichRule: {
    type: Boolean,
    default: false,
  },
  minServiceMonths: {
    type: Number,
    min: 0,
    default: 0,
  },
  halfYearCaps: {
    enabled: { type: Boolean, default: false },
    h1Max: { type: Number, min: 0, default: 0 }, // Apr - Sep
    h2Max: { type: Number, min: 0, default: 0 }, // Oct - Mar
  },
  cannotClubWith: {
    type: [String], // LeaveType codes (e.g. ['CL', 'SL'])
    default: [],
  },
  maxAnnualUsage: {
    type: Number,
    min: 0,
    default: null, // e.g. 7 for LTA even with carry-forward
  },
  encashmentMinYears: {
    type: Number,
    min: 0,
    default: 0, // e.g. 3 for LTA
  },
  isBirthdayLeave: {
    type: Boolean,
    default: false,
  },
  allowSameDay: {
    type: Boolean,
    default: true,
  },
  allowedDays: {
    type: [String],
    default: [],
  },
  maxAdvanceDays: {
    type: Number,
    min: 0,
    default: null,
  },
  sequenceOrder: {
    type: Number,
    default: 1,
  },
  status: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active',
  },
}, {
  timestamps: true,
});

LeavePolicySchema.index({ companyId: 1, leaveTypeRef: 1 }, { unique: true });

module.exports = mongoose.model('LeavePolicy', LeavePolicySchema);