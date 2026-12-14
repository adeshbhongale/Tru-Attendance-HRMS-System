const mongoose = require('mongoose');

/**
 * Single authoritative executive leadership configuration per company
 * (configured in Office Setup -> Admin Console -> VP / CFO / CEO tab).
 *
 * - ceo: single company-wide Chief Executive Officer
 * - cfo: single company-wide Chief Financial Officer (synced with ExpenseFinanceHead)
 * - defaultVp: optional company-wide fallback Vice President
 * - departmentalVps: department-wise Vice President mapping (1 VP per Department)
 */
const departmentalVpSchema = new mongoose.Schema({
  departmentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Department',
    default: null,
  },
  departmentName: {
    type: String,
    required: true,
    trim: true,
  },
  vp: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
}, { _id: false });

const crossVpApprovalSchema = new mongoose.Schema({
  vp: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  approverVps: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
}, { _id: false });

const companyExecutiveConfigSchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: true,
    unique: true,
    index: true,
  },
  company: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    default: null,
  },
  ceo: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  cfo: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  defaultVp: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  departmentalVps: {
    type: [departmentalVpSchema],
    default: [],
  },
  crossVpApprovals: {
    type: [crossVpApprovalSchema],
    default: [],
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  updatedByName: {
    type: String,
    default: '',
  },
}, {
  timestamps: true,
});

module.exports = mongoose.models.CompanyExecutiveConfig
  || mongoose.model('CompanyExecutiveConfig', companyExecutiveConfigSchema);
