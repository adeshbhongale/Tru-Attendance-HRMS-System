const mongoose = require('mongoose');

const returnSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      index: true,
      default: null,
    },
    transactionId: { type: String, required: true, index: true },
    bulkReturnId: { type: String, index: true, default: null },
    barcode: { type: String, required: true, index: true },
    fromUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    returnHandler: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    otherHandlerName: { type: String, default: '', trim: true },
    previousHandler: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    handlerHistory: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    store: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    assignedStoreUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    status: {
      type: String,
      enum: [
        'pending',
        'handler_assigned',
        'collected',
        'store_received',
        'ready_for_return_checklist',
        'escalated',
        'completed',
        'rejected',
      ],
      default: 'pending',
    },
    tallyVoucherNumber: { type: String, default: null },
    tallyOperationState: {
      type: String,
      enum: ['none', 'posting', 'posted', 'pending_sync', 'failed'],
      default: 'none',
    },
    returnMethod: { type: String, enum: ['direct', 'handler'], default: 'direct' },
    reason: { type: String, default: '' },
    condition: { type: String, default: 'good' },
    remarks: { type: String, default: '' },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    rejectionReason: { type: String, default: '' },
    rejectedAt: { type: Date },
    timeline: [
      {
        action: { type: String },
        description: { type: String },
        user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        timestamp: { type: Date, default: Date.now },
        metadata: { type: mongoose.Schema.Types.Mixed },
      },
    ],
    gps: {
      lat: Number,
      lng: Number,
      address: String,
    },
    photos: [mongoose.Schema.Types.Mixed],
    documents: [mongoose.Schema.Types.Mixed],
    collectedAt: { type: Date },
    receivedAt: { type: Date },

    // Pending handler transfer (two-step accept/reject)
    pendingHandlerTransfer: {
      toHandler: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      fromHandler: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      requestedAt: { type: Date },
      status: { type: String, enum: ['pending', 'accepted', 'rejected', 'cancelled'], default: null },
      remarks: { type: String, default: '' },
      rejectReason: { type: String, default: '' },
      resolvedAt: { type: Date },
    },
  },
  { timestamps: true }
);

returnSchema.index({ companyId: 1, barcode: 1, status: 1 });
returnSchema.index({ companyId: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('Return', returnSchema);
