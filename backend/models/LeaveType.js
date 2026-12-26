const mongoose = require('mongoose');

const LeaveTypeSchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: [true, 'Leave type must belong to a company'],
    index: true,
  },
  name: {
    type: String,
    required: [true, 'Please add a leave name'],
    trim: true,
  },
  code: {
    type: String,
    required: [true, 'Please add a leave code'],
    trim: true,
  },
  hasLimit: {
    type: Boolean,
    default: true,
  },
  limit: {
    type: Number,
    default: 0,
  },
  limitType: {
    type: String,
    enum: ['Monthly', 'Quarterly', 'Half-Quarter', 'Yearly'],
    default: 'Yearly',
  },
  genderRestriction: {
    type: String,
    enum: ['All', 'Male', 'Female', 'Other'],
    default: 'All',
  },
  allowedDurations: {
    type: [String],
    default: ['Full Day', 'Half Day', 'Multiple Days'],
  },
  allowFullDay: {
    type: Boolean,
    default: true,
  },
  allowHalfDay: {
    type: Boolean,
    default: true,
  },
  allowMultipleDays: {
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
  isPaid: {
    type: Boolean,
    default: false,
  },
  applicableForLeaveBenefits: {
    type: Boolean,
    default: false,
  },
  status: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active',
  },
}, {
  timestamps: true,
});

LeaveTypeSchema.index({ companyId: 1, name: 1 }, { unique: true });
LeaveTypeSchema.index({ companyId: 1, code: 1 }, { unique: true });

module.exports = mongoose.model('LeaveType', LeaveTypeSchema);
