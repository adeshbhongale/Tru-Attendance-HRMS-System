const mongoose = require('mongoose');

const exchangeRequestSchema = new mongoose.Schema(
  {
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', default: null, index: true },
    transactionId: { type: String, required: true },
    oldBarcode: { type: String, required: true },
    newBarcode: { type: String },
    newBarcodeMode: { type: String, enum: ['new', 'existing'], default: 'new' },
    materialName: { type: String, required: true },
    requester: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    warrantyReason: { type: String, required: true }, // Warranty/Failure reasons
    gps: {
      lat: Number,
      lng: Number,
      address: String,
    },
    photos: [{ url: String, capturedAt: { type: Date, default: Date.now } }],
    documents: [mongoose.Schema.Types.Mixed],
    newDocumentType: { type: String, enum: ['DC', 'Invoice'] },
    status: {
      type: String,
      enum: ['pending', 'store_accepted', 'approved', 'rejected'],
      default: 'pending',
    },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
    storeRemark: { type: String, default: '' },
    tallyVoucherNumber: { type: String },
    tallyVoucherDate: { type: Date },
    tallyGeneratedBarcode: { type: String },
    tallyOperationState: {
      type: String,
      enum: ['none', 'posting', 'posted', 'pending_sync', 'failed'],
      default: 'none',
    },
    returnStatus: {
      type: String,
      enum: ['none', 'returned_to_store', 'accepted_by_store'],
      default: 'none',
    },
  },
  { timestamps: true }
);

exchangeRequestSchema.index({ companyId: 1, oldBarcode: 1, status: 1 });

module.exports = mongoose.model('ExchangeRequest', exchangeRequestSchema);
