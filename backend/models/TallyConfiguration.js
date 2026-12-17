const mongoose = require('mongoose');

const TallyConfigurationSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      required: [true, 'Tally configuration must belong to a company'],
      unique: true,
      index: true,
    },
    tallyUrl: {
      type: String,
      required: [true, 'Tally URL is required'],
      trim: true,
      default: 'http://localhost:9000',
    },
    companyName: {
      type: String,
      trim: true,
      default: '',
    },
    companyGuid: {
      type: String,
      trim: true,
      default: '',
    },
    periodFrom: {
      type: String, // YYYY-MM-DD
      trim: true,
      default: '',
    },
    periodTo: {
      type: String, // YYYY-MM-DD
      trim: true,
      default: '',
    },
    tallyGodownName: {
      type: String,
      trim: true,
      default: '',
    },
    tallyCgstLedgerName: {
      type: String,
      trim: true,
      default: '',
    },
    tallySgstLedgerName: {
      type: String,
      trim: true,
      default: '',
    },
    tallyTransferVoucherType: {
      type: String,
      trim: true,
      default: '',
    },
    tallyDcFocVoucherType: {
      type: String,
      trim: true,
      default: '',
    },
    tallySalesLedgerName: {
      type: String,
      trim: true,
      default: '',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    lastStatus: {
      type: String,
      enum: ['online', 'offline', 'unknown'],
      default: 'unknown',
    },
    lastCheckedAt: {
      type: Date,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('TallyConfiguration', TallyConfigurationSchema);
