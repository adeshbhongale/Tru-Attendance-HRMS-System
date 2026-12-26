const mongoose = require('mongoose');

const sharedLodgingRuleSchema = new mongoose.Schema({
  code: {
    type: String,
    enum: ['RULE_75', 'RULE_50', 'HIGHER_ONLY'],
    required: true,
  },
  label: { type: String, default: '' },
  formula: { type: String, default: '' },
}, { _id: false });

const ExpensePolicySchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    default: null,
    index: true,
  },
  company: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    default: null,
  },
  name: { type: String, required: true, trim: true },
  code: { type: String, required: true, trim: true, uppercase: true },
  description: { type: String, default: '' },
  version: { type: String, default: '1.0' },
  policyVersion: { type: String, default: '1.0' },
  status: {
    type: String,
    enum: ['draft', 'active', 'inactive', 'archived'],
    default: 'draft',
    index: true,
  },
  effectiveFrom: { type: Date, default: null },
  effectiveTo: { type: Date, default: null },
  source: { type: String, default: 'TCSL/ITP/1.8.26' },

  // Super Admin controlled approval switch
  approvalRequired: { type: Boolean, default: false },

  // Super Admin / Company Admin selected shared-lodging rule
  sharedLodgingRule: {
    type: String,
    default: 'HIGHER_PLUS_LOWER',
  },
  sharedLodgingPercent: {
    type: Number,
    default: 75,
    min: 1,
    max: 100,
  },

  // Lodging Policy — Stay with Relative: % of the normal lodging entitlement payable when the
  // employee stays with a relative (50 = half). This schema default is the single source of the
  // initial value; seedExpenseMasters backfills policies created before this field existed.
  relativeStayPercent: { type: Number, default: 50, min: 0, max: 100 },

  // Lodging Policy — Day Allowance: % of the 1-day lodging entitlement payable for a single-day
  // Day Allowance claim (default 50 = half). Configurable per policy by Super / Company / HR Admin.
  dayAllowancePercent: { type: Number, default: 50, min: 0, max: 100 },

  // Official Lodging Rules by employee count (1, 2, 3, 4+ engineers)
  lodgingRules: {
    singleEmployee: {
      ruleType: { type: String, default: 'INDIVIDUAL_100' },
      percent: { type: Number, default: 100 },
      description: { type: String, default: '100% of individual category stay entitlement' },
    },
    twoEmployees: {
      ruleType: { type: String, default: 'COMBINED_PERCENT' },
      percent: { type: Number, default: 75 }, // 75% of combined allowed budget of both
      description: { type: String, default: '75% of combined allowed budget of both' },
    },
    threeEmployees: {
      ruleType: { type: String, default: 'HIGHEST_PLUS_LOWEST' },
      percent: { type: Number, default: 75 },
      description: { type: String, default: 'Combined of highest and lowest allowance amongst the 3' },
    },
    fourPlusEmployees: {
      ruleType: { type: String, default: 'SPLIT_IN_PAIRS_75' },
      percent: { type: Number, default: 75 },
      description: { type: String, default: 'Split allowance in 2s (75% combined per pair)' },
    },
  },

  // Conveyance rates (per km)
  conveyanceRates: {
    twoWheeler: { type: Number, default: 3.5 },
    car: { type: Number, default: 5.0 },
    eBike: { type: Number, default: 1.0 },
    eCar: { type: Number, default: 1.75 },
  },

  // Daily distance cap per conveyance vehicle (km/day; null = no cap). Distance above cap is excess.
  conveyanceDailyKmLimits: {
    twoWheeler: { type: Number, default: 150 },
    car: { type: Number, default: null },
    eBike: { type: Number, default: 150 },
    eCar: { type: Number, default: null },
  },

  // Dynamic Local Conveyance vehicle options configured in Add/Edit Policy (rate ₹/km + optional daily km cap)
  conveyanceOptions: [{
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    ratePerKm: { type: Number, default: 0, min: 0 },
    maxKmPerDay: { type: Number, default: null },
  }],

  // Local travel food not allowed
  localTravelFoodAllowed: { type: Boolean, default: false },

  // Deadline rules
  deadlineRules: [{
    ruleName: { type: String, default: '' },
    days: { type: Number, default: 3 },
    action: { type: String, enum: ['warning', 'blocking'], default: 'warning' },
    description: { type: String, default: '' },
  }],

  // Claim form / submission rules
  claimRules: {
    remarkMinLength: { type: Number, default: 5 },
    remarkMaxLength: { type: Number, default: 500 },
    maxEmployeesPerClaim: { type: Number, default: 20 },
    allowFutureDates: { type: Boolean, default: false },
    maxLodgingNights: { type: Number, default: 30 },
    // Super Admin may file/submit after a blocking deadline has passed
    deadlineOverrideAllowed: { type: Boolean, default: true },
    // Super Admin switch to turn employee claim applications ON or OFF
    claimsEnabled: { type: Boolean, default: true },
    // Super Admin switch: when false, skips Accounts Admin Step 1 approval (VP/CFO middle approvals still apply)
    accountsApprovalRequired: { type: Boolean, default: true },
    // Max past days allowed for Normal claim date (default 2 = today + previous 2 days; null = no limit)
    normalClaimMaxPastDays: { type: Number, default: 2, min: 0, max: 365 },
    // Levels exempt from Normal claim max past-days limit (undefined = default VP/CEO/BOD; array = explicit Super Admin selection)
    normalClaimPastDaysExemptLevels: {
      type: [{
        levelId: { type: mongoose.Schema.Types.ObjectId, ref: 'Level', default: null },
        name: { type: String, default: '', trim: true },
        levelNumber: { type: Number, default: null },
      }],
      default: undefined,
    },
  },

  // Bills / receipt proof rules
  receiptRules: {
    required: { type: Boolean, default: true },
    allowedMimeTypes: {
      type: [String],
      default: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'],
    },
  },

  // "Full Payment" = request the full requested amount with reason + proof
  fullPaymentRules: {
    enabled: { type: Boolean, default: true },
    approvalRequired: { type: Boolean, default: true },
    proofRequired: { type: Boolean, default: true },
  },

  approvalEngine: {
    type: String,
    enum: ['NONE', 'HR'],
    default: 'NONE',
  },

  sharedLodgingRules: [sharedLodgingRuleSchema],

  // Expanded shared-lodging configuration for all three rules
  sharedLodgingConfig: {
    rule75: { enabled: { type: Boolean, default: true }, formula: { type: String, default: '(Higher + Lower) x 75%' } },
    rule50: { enabled: { type: Boolean, default: true }, formula: { type: String, default: '(Higher + Lower) x 50%' } },
    higherOnly: { enabled: { type: Boolean, default: true }, formula: { type: String, default: 'Higher only' } },
  },

  // Dynamic Reporting Manager / Role Payment Approval Limit Rules (e.g. ₹50 till Team Lead, ₹100 till VP)
  approvalLimitRules: [{
    roleName: { type: String, required: true, trim: true },
    roleKey: { type: String, default: '', trim: true, uppercase: true },
    levelId: { type: mongoose.Schema.Types.ObjectId, ref: 'Level', default: null },
    levelNumber: { type: Number, default: null },
    minAmount: { type: Number, default: 0, min: 0 },
    maxAmount: { type: Number, default: null, min: 0 },
    description: { type: String, default: '' },
    status: { type: String, default: 'active', enum: ['active', 'inactive'] },
  }],

  // Separate "Pay Limit Set or Not" module configuration (which claim types apply the payment limit rule)
  payLimitConfig: {
    enabled: { type: Boolean, default: true },
    applicableClaimTypes: {
      type: [String],
      default: ['OTHER'],
    },
  },

  // Dynamic CFO / Finance Head 2nd Approval configuration (which claims require CFO approval)
  cfoApprovalConfig: {
    enabled: { type: Boolean, default: true },
    applyOnFullPayment: { type: Boolean, default: true },
    applicableClaimTypes: {
      type: [String],
      default: ['STOCK_PURCHASE'],
    },
  },

  // Dynamic Outstation & Food/Lodging Control (Super Admin & Company Admin configurable)
  outstationRules: {
    enabled: { type: Boolean, default: true },
    // Dynamic distance threshold (km) beyond which employee can apply to convert to Outstation (requires RM approval)
    requestDistanceKm: { type: Number, default: 50, min: 1, max: 2000 },
    // Legacy/reference road distance threshold from assigned working place
    distanceThresholdKm: { type: Number, default: 150, min: 1, max: 2000 },
    // IST cutoff time (HH:mm 24h) on Day 1: before = full location limit; at/after = afterCutoffFoodLimit
    cutoffTime: { type: String, default: '14:00', trim: true },
    afterCutoffFoodLimit: { type: Number, default: 200, min: 0 },
    // IST cutoff time (HH:mm 24h) on Return Day: closing Outstation before this time gives ₹0 food on that return day
    returnZeroFoodCutoffTime: { type: String, default: '10:00', trim: true },
    // Days after Outstation closes during which Food & Lodging can still be submitted for trip dates
    postCloseClaimDays: { type: Number, default: 2, min: 0, max: 30 },
    // Distance from assigned workplace within which punched-in active-outstation users see the close prompt
    nearWorkplaceRadiusMeters: { type: Number, default: 2000, min: 100, max: 50000 },
    // Levels silently exempt from Outstation gating & 2:00 PM cutoff (undefined = default VP/CEO/BOD)
    exemptLevels: {
      type: [{
        levelId: { type: mongoose.Schema.Types.ObjectId, ref: 'Level', default: null },
        name: { type: String, default: '', trim: true },
        levelNumber: { type: Number, default: null },
      }],
      default: undefined,
    },
  },

  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  publishedAt: { type: Date, default: null },
  publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, {
  timestamps: true,
});

ExpensePolicySchema.index({ companyId: 1, code: 1, version: 1 }, { unique: true });
ExpensePolicySchema.index({ companyId: 1, status: 1 });

module.exports = mongoose.models.ExpensePolicy || mongoose.model('ExpensePolicy', ExpensePolicySchema);
