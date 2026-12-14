const mongoose = require('mongoose');

const AttendanceSchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: [true, 'Attendance must belong to a company'],
    index: true,
  },
  user: {
    type: mongoose.Schema.ObjectId,
    ref: 'User',
    required: true,
  },
  date: {
    type: Date,
    required: true,
  },
  punchIn: {
    time: Date,
    location: {
      latitude: Number,
      longitude: Number,
      address: String,
    },
    selfie: String,
    isOutside: { type: Boolean, default: false }
  },
  punchOut: {
    time: Date,
    location: {
      latitude: Number,
      longitude: Number,
      address: String,
    },
    selfie: String,
    isOutside: { type: Boolean, default: false },
    isAutoPunchOut: { type: Boolean, default: false }
  },
  isAutoPunchOut: {
    type: Boolean,
    default: false
  },
  punchInClientEventId: {
    type: String,
    default: null,
    index: true,
  },
  punchOutClientEventId: {
    type: String,
    default: null,
    index: true,
  },
  syncedFromOffline: {
    type: Boolean,
    default: false,
  },
  offlineCapturedAt: {
    type: Date,
    default: null,
  },
  offlineSyncedAt: {
    type: Date,
    default: null,
  },
  punchOutSyncedFromOffline: {
    type: Boolean,
    default: false,
  },
  punchOutOfflineCapturedAt: {
    type: Date,
    default: null,
  },
  punchOutOfflineSyncedAt: {
    type: Date,
    default: null,
  },
  breaks: [{
    startTime: Date,
    endTime: Date,
    duration: Number, // minutes
    reason: { type: String, default: '', maxlength: 500 },
    status: {
      type: String,
      enum: ['PENDING', 'APPROVED', 'REJECTED', 'COMPLETED'],
      default: 'COMPLETED',
    },
    approver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approverName: { type: String, default: '' },
    requestedAt: { type: Date, default: null },
    decidedAt: { type: Date, default: null },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedByName: { type: String, default: '' },
    remarks: { type: String, default: '', maxlength: 500 },
    startLocation: {
      latitude: Number,
      longitude: Number,
      address: String,
    },
    endLocation: {
      latitude: Number,
      longitude: Number,
      address: String,
    },
  }],
  status: {
    type: String,
    enum: ['Present', 'Late', 'Half Day', 'Absent', 'Leave', 'Leave(Half)', 'Holiday', 'Week Off', 'Neutral'],
    default: 'Absent',
  },
  workingHours: {
    type: Number,
    default: 0,
  },
  lateTime: {
    type: Number,
    default: 0,
  },
  isLate: {
    type: Boolean,
    default: false,
  },
  isHalfDay: {
    type: Boolean,
    default: false,
  },
  isManualOverride: {
    type: Boolean,
    default: false,
  },
  overrideLeave: {
    type: Boolean,
    default: false,
  },
  halfDaySession: {
    type: String,
    enum: ['Session 1', 'Session 2', null],
    default: null,
  },
  isOutside: {
    type: Boolean,
    default: false,
  },
  distance: {
    type: Number,
    default: 0,
  },
  // ──────────────────────────────────────────────────────────────────
  // NOTE: trackingLogs embedded array has been REMOVED (2026-06-30).
  // All GPS points are now stored exclusively in RawTrackingPoint.
  // This fixes: MongoDB 16MB limit, race conditions, full-recalc,
  // address-update races, and heavy report payloads.
  // ──────────────────────────────────────────────────────────────────
  totalDistance: {
    type: Number,
    default: 0
  },
  currentDistance: {
    type: Number,
    default: 0
  },
  trackingPointCount: {
    type: Number,
    default: 0
  },
  firstTrackedLocation: {
    latitude: Number,
    longitude: Number,
    time: Date,
    address: String
  },
  lastTrackedLocation: {
    latitude: Number,
    longitude: Number,
    time: Date,
    address: String
  },
  lastTrackingTime: Date,
  battery: {
    type: Number,
    default: 100
  },
  signalStatus: {
    type: String,
    enum: ['online', 'offline'],
    default: 'online'
  },
  // Outstation Status Tracking (>= 150 km from working location)
  isOutstation: {
    type: Boolean,
    default: false,
    index: true,
  },
  outstationDistanceKm: {
    type: Number,
    default: 0,
  },
  outstationDetectedAt: {
    type: Date,
    default: null,
  },
  // Sticky history for expense eligibility: isOutstation is cleared when the employee
  // returns, wasOutstation stays true for the day once outstation was detected.
  wasOutstation: {
    type: Boolean,
    default: false,
  },
  outstationReturnedAt: {
    type: Date,
    default: null,
  },
  shiftInfo: {
    name: String,
    startTime: String, // HH:mm
    endTime: String,   // HH:mm
    requiredHours: Number,
    gracePeriod: Number,
    halfDayAfter: String,
    firstSession: {
      startTime: String,
      endTime: String,
    },
    secondSession: {
      startTime: String,
      endTime: String,
    }
  },
  earlyPunchOutRequest: {
    isEarly: { type: Boolean, default: false },
    reason: { type: String, default: '', maxlength: 500 },
    shiftEndTime: { type: Date, default: null },
    status: {
      type: String,
      enum: ['NONE', 'PENDING', 'APPROVED', 'REJECTED'],
      default: 'NONE',
    },
    approver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approverName: { type: String, default: '' },
    requestedAt: { type: Date, default: null },
    decidedAt: { type: Date, default: null },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedByName: { type: String, default: '' },
    remarks: { type: String, default: '', maxlength: 500 },
  },
  holidayWorkPayRequest: {
    isApplicable: { type: Boolean, default: false },
    dayType: {
      type: String,
      enum: ['SUNDAY', 'HOLIDAY', null],
      default: null,
    },
    holidayName: { type: String, default: '' },
    requestedPayType: {
      type: String,
      enum: ['HALF_DAY', 'FULL_DAY', null],
      default: null,
    },
    requestedPayDays: { type: Number, default: 0 },
    approvedPayType: {
      type: String,
      enum: ['HALF_DAY', 'FULL_DAY', null],
      default: null,
    },
    approvedPayDays: { type: Number, default: 0 },
    shiftEndTime: { type: Date, default: null },
    status: {
      type: String,
      enum: ['NONE', 'PENDING', 'APPROVED', 'REJECTED'],
      default: 'NONE',
    },
    approver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approverName: { type: String, default: '' },
    requestedAt: { type: Date, default: null },
    decidedAt: { type: Date, default: null },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedByName: { type: String, default: '' },
    remarks: { type: String, default: '', maxlength: 500 },
  }
}, {
  timestamps: true,
  versionKey: false
});

// Index for quick search
AttendanceSchema.index({ companyId: 1, user: 1, date: 1 });
AttendanceSchema.index({ companyId: 1, date: -1 });
AttendanceSchema.index({ companyId: 1, 'earlyPunchOutRequest.approver': 1, 'earlyPunchOutRequest.status': 1, date: -1 });
AttendanceSchema.index({ companyId: 1, 'holidayWorkPayRequest.approver': 1, 'holidayWorkPayRequest.status': 1, date: -1 });
AttendanceSchema.index({ companyId: 1, 'breaks.approver': 1, 'breaks.status': 1, date: -1 });

module.exports = mongoose.model('Attendance', AttendanceSchema);
