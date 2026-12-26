const mongoose = require('mongoose');

const outstationSessionSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'CLOSED'],
      default: 'ACTIVE',
      index: true,
    },
    // Authoritative server time when distance >= dynamic threshold was first detected
    startedAt: {
      type: Date,
      required: true,
    },
    // IST calendar date ('YYYY-MM-DD') of Day 1 (used for the 2:00 PM cutoff food limit)
    startedDateIST: {
      type: String,
      required: true,
      index: true,
    },
    // True when startedAt (in IST) is at or after the company's configured cutoff time (default 14:00)
    startedAfterCutoff: {
      type: Boolean,
      default: false,
    },
    cutoffTimeUsed: {
      type: String,
      default: '14:00',
    },
    afterCutoffLimitSnapshot: {
      type: Number,
      default: 200,
    },
    thresholdKmUsed: {
      type: Number,
      default: 150,
    },
    startDistanceKm: {
      type: Number,
      default: 0,
    },
    maxDistanceKm: {
      type: Number,
      default: 0,
    },
    startSource: {
      type: String,
      enum: ['PUNCH_IN', 'LIVE_TRACKING', 'ADMIN_SET', 'MANAGER_APPROVED'],
      default: 'PUNCH_IN',
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    startAttendanceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Attendance',
      default: null,
    },
    // Closure details (populated when workplace punch-in or near-workplace popup closes the session)
    closedAt: {
      type: Date,
      default: null,
    },
    closedDateIST: {
      type: String,
      default: null,
    },
    closedReason: {
      type: String,
      enum: ['WORKPLACE_PUNCH_IN', 'USER_CONFIRMED_NEAR_WORKPLACE', 'ADMIN_CLOSED', null],
      default: null,
    },
    // Last IST calendar date ('YYYY-MM-DD') on which Food & Lodging can still be submitted for this trip
    claimWindowEndDateIST: {
      type: String,
      default: null,
      index: true,
    },
    // True when Outstation closed before configured return morning cutoff (default 10:00 AM IST) -> ₹0 food for that return day
    closedBeforeMorningCutoff: {
      type: Boolean,
      default: false,
    },
    returnCutoffTimeUsed: {
      type: String,
      default: '10:00',
    },
    // True when Admin set status to Normal using a previous date (drives countdown banner to user)
    closedByAdminBackdate: {
      type: Boolean,
      default: false,
    },
    // Audit trail for "No, I'm Still Outstation" taps when near workplace
    nearWorkplacePromptDismissals: {
      type: Number,
      default: 0,
    },
    lastPromptDismissedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Guarantee at most one ACTIVE outstation session per employee per company
outstationSessionSchema.index(
  { companyId: 1, userId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'ACTIVE' },
    name: 'uniq_active_outstation_per_user',
  }
);

outstationSessionSchema.index({ companyId: 1, userId: 1, status: 1, claimWindowEndDateIST: -1 });
outstationSessionSchema.index({ companyId: 1, userId: 1, status: 1, updatedAt: -1 });
outstationSessionSchema.index({ companyId: 1, userId: 1, startedDateIST: 1, closedDateIST: 1 });

module.exports = mongoose.models.OutstationSession || mongoose.model('OutstationSession', outstationSessionSchema);
