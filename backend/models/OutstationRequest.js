const mongoose = require('mongoose');

const outstationRequestSchema = new mongoose.Schema(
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
    // Employee's Reporting Manager (User.reportsTo); null if unassigned (Company/Super Admin fallback)
    approverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    approverName: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ['PENDING', 'APPROVED', 'REJECTED'],
      default: 'PENDING',
      index: true,
    },
    // Authoritative server-captured request timestamp & IST date/time (never editable by employee)
    requestedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    requestedDateIST: {
      type: String,
      required: true,
      index: true,
    },
    requestedTimeIST: {
      type: String,
      required: true,
    },
    // Auto-captured GPS proof & distance from assigned working place
    gpsLat: {
      type: Number,
      required: true,
    },
    gpsLng: {
      type: Number,
      required: true,
    },
    gpsAddress: {
      type: String,
      default: '',
      trim: true,
    },
    distanceMeters: {
      type: Number,
      required: true,
      min: 0,
    },
    distanceKm: {
      type: Number,
      required: true,
      min: 0,
    },
    thresholdKmUsed: {
      type: Number,
      default: 50,
    },
    // Employee-entered fields
    customerName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    reason: {
      type: String,
      required: true,
      trim: true,
      maxlength: 600,
    },
    // Manager / Admin decision
    decidedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    decidedByName: {
      type: String,
      default: '',
      trim: true,
    },
    decidedAt: {
      type: Date,
      default: null,
    },
    decisionRemarks: {
      type: String,
      default: '',
      trim: true,
      maxlength: 500,
    },
    // Links to the ACTIVE OutstationSession created when approved
    sessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'OutstationSession',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate PENDING outstation requests for the same employee in a company
outstationRequestSchema.index(
  { companyId: 1, userId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'PENDING' },
    name: 'uniq_pending_outstation_request_per_user',
  }
);

outstationRequestSchema.index({ companyId: 1, approverId: 1, status: 1, createdAt: -1 });
outstationRequestSchema.index({ companyId: 1, status: 1, createdAt: -1 });
outstationRequestSchema.index({ companyId: 1, userId: 1, createdAt: -1 });

module.exports = mongoose.models.OutstationRequest || mongoose.model('OutstationRequest', outstationRequestSchema);
