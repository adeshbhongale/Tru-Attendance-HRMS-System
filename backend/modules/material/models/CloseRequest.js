const mongoose = require('mongoose');

const closeRequestSchema = new mongoose.Schema(
  {
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', default: null, index: true },
    transactionId: { type: String, required: true },
    barcode: { type: String, required: true },
    documentType: { type: String, enum: ['DC Internal', 'DC FOC', 'Invoice'], required: true },
    remarks: { type: String, default: '' },
    gps: {
      lat: Number,
      lng: Number,
      address: String,
    },
    photos: [{
      url: String,
      capturedAt: { type: Date, default: Date.now },
      coordinates: [Number],
      gps: { lat: Number, lng: Number, address: String }
    }],
    documents: [{
      name: { type: String, default: '' },
      url: { type: String },
      type: { type: String, default: '' },
      size: { type: Number, default: 0 },
      uploadedAt: { type: Date, default: Date.now }
    }],
    requester: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    status: {
      type: String,
      enum: ['pending', 'pending_accounts_approval', 'pending_store_acceptance', 'approved', 'rejected', 'cancelled'],
      default: 'pending',
    },
    managementApprover: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    optionalManagementApprover: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    teamLead: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    invoiceUrl: { type: String },
    invoiceFiles: [{
      name: { type: String, default: '' },
      url: { type: String, required: true },
      type: { type: String, default: '' },
      size: { type: Number, default: 0 },
      uploadedAt: { type: Date, default: Date.now }
    }],
    invoiceNumber: { type: String },
    customerName: { type: String },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectionReason: { type: String, default: '' },
    storeRemark: { type: String, default: '' },
    tallyVoucherNumber: { type: String, default: null },
    tallyOperationState: {
      type: String,
      enum: ['none', 'posting', 'posted', 'pending_sync', 'failed'],
      default: 'none',
    },
  },
  { timestamps: true }
);

closeRequestSchema.index({ companyId: 1, barcode: 1, status: 1 });
closeRequestSchema.index({ companyId: 1, status: 1, documentType: 1 });

module.exports = mongoose.model('CloseRequest', closeRequestSchema);
