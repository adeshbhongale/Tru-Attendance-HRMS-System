const mongoose = require('mongoose');

const TallyVoucherQueueSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      index: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    voucherType: {
      type: String,
      required: true,
      enum: [
        'GODOWN_TRANSFER',
        'DELIVERY_NOTE',
        'BARCODE_SPLIT',
        'BARCODE_EXCHANGE',
        'BARCODE_MERGE',
      ],
    },
    flowLabel: {
      type: String,
      trim: true,
      default: 'Material Voucher',
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    sourceModel: {
      type: String,
      enum: [
        'StoreTask',
        'Transfer',
        'Return',
        'SplitRequest',
        'ExchangeRequest',
        'MergeRequest',
        'CloseRequest',
        'Manual',
      ],
      default: 'Manual',
    },
    sourceId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    sourceIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
      },
    ],
    relatedTransactionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Transaction',
      default: null,
    },
    status: {
      type: String,
      enum: ['Pending Sync', 'Syncing', 'Synced', 'Failed'],
      default: 'Pending Sync',
      index: true,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    maxAttempts: {
      type: Number,
      default: 20,
    },
    lastError: {
      type: String,
      default: '',
    },
    tallyVoucherNumber: {
      type: String,
      default: '',
    },
    tallyGeneratedBarcode: {
      type: String,
      default: '',
    },
    syncedAt: {
      type: Date,
      default: null,
    },
    syncStartedAt: {
      type: Date,
      default: null,
    },
    nextRetryAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    needsReconciliation: {
      type: Boolean,
      default: false,
    },
    reconciledAt: {
      type: Date,
      default: null,
    },
    reconciledNote: {
      type: String,
      default: '',
    },
    queuedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  { timestamps: true }
);

TallyVoucherQueueSchema.index({ status: 1, nextRetryAt: 1, createdAt: 1 });
TallyVoucherQueueSchema.index({ companyId: 1, status: 1, createdAt: 1 });

module.exports = mongoose.model('TallyVoucherQueue', TallyVoucherQueueSchema);
