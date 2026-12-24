const mongoose = require('mongoose');

const photoSchema = new mongoose.Schema({
  url: { type: String, required: true },
  metadata: {
    lat: Number,
    lng: Number,
    accuracy: Number,
    address: String,
    date: String,
    time: String,
    device: String,
    employeeName: String,
    capturedAt: Date,
  },
});

const printerInfoSubSchema = new mongoose.Schema(
  {
    printerType: { type: String, default: '', trim: true },
    serialNumber: { type: String, default: '', trim: true },
    barcode: { type: String, default: '', trim: true },
  },
  { _id: false }
);

const materialUnitSchema = new mongoose.Schema(
  {
    customerName: { type: String, default: '', trim: true },
    printerInfo: { type: printerInfoSubSchema, default: () => ({}) },
  },
  { _id: false }
);

const barcodeEntrySchema = new mongoose.Schema({
  barcode: { type: String, required: true },
  status: {
    type: String,
    enum: [
      'Active',
      'Returned',
      'Closed',
      'pending_acceptance',
      'Exchanged',
      'Cancelled',
      'Merged',
      'Split',
      'Return Pending',
      'Transfer Pending',
      'Split Pending',
      'Close Pending',
      'Merge Pending',
      'Exchange Pending',
    ],
    default: 'Active',
  },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  customerName: { type: String, default: '', trim: true },
  printerInfo: { type: printerInfoSubSchema, default: () => ({}) },
});

const materialSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  description: { type: String, default: '' },
  quantity: { type: Number, required: true, min: 1 },
  unit: { type: String, default: 'pcs', trim: true },
  price: { type: Number, default: 0 },
  units: [materialUnitSchema],
  barcodes: [barcodeEntrySchema],
  photos: [photoSchema],
});

const approvalEntrySchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  role: String,
  action: { type: String, enum: ['approved', 'rejected'] },
  timestamp: { type: Date, default: Date.now },
  remarks: { type: String, default: '' },
});

const timelineEntrySchema = new mongoose.Schema({
  action: { type: String, required: true },
  description: { type: String, default: '' },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  timestamp: { type: Date, default: Date.now },
  metadata: { type: mongoose.Schema.Types.Mixed },
});

const transactionSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      required: [true, 'Transaction must belong to a company'],
      index: true,
    },
    transactionId: {
      type: String,
      index: true,
    },
    requester: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    department: {
      type: mongoose.Schema.Types.Mixed,
      ref: 'Department',
      required: true,
    },
    teamLead: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    managementApprover: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    optionalManagementApprover: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    store: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    assignedStoreUser: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    handler: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    otherHandlerName: {
      type: String,
      default: '',
      trim: true,
    },
    handlerHistory: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    receiver: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    otherReceiverName: {
      type: String,
      default: '',
    },
    customerName: {
      type: String,
      default: '',
      trim: true,
    },
    purpose: {
      type: String,
      enum: ['Testing', 'Repair', 'Demo', 'Warranty Replacement', ''],
      default: '',
      trim: true,
    },
    printerInfo: {
      printerType: { type: String, default: '', trim: true },
      serialNumber: { type: String, default: '', trim: true },
      barcode: { type: String, default: '', trim: true },
    },
    jobCardPhoto: {
      type: String,
      default: '',
      trim: true,
    },
    jobCardPhotos: [{
      type: String,
      trim: true,
    }],
    previousJobCardPhoto: {
      type: String,
      default: '',
      trim: true,
    },
    previousJobCardPhotos: [{
      type: String,
      trim: true,
    }],
    warrantyFormPhoto: {
      type: String,
      default: '',
      trim: true,
    },
    warrantyFormPhotos: [{
      type: String,
      trim: true,
    }],
    status: {
      type: String,
      enum: [
        'draft',
        'submitted',
        'tl_approved',
        'mgt_approved',
        'ready_for_dispatch',
        'ready_for_dispatch_checklist',
        'ready_for_return_checklist',
        'store_accepted',
        'handler_assigned',
        'dispatched',
        'active',
        'partially_returned',
        'closed',
        'cancelled',
        'rejected',
      ],
      default: 'submitted',
      index: true,
    },
    documentType: {
      type: String,
      enum: ['DC', 'RDC', 'Invoice', 'Emergency Send'],
      default: 'RDC',
    },
    documentNumber: {
      type: String,
      default: '',
      trim: true,
    },
    dcType: {
      type: String,
      default: '',
      trim: true,
    },
    dueDate: { type: Date },
    expectedReturnDate: { type: Date },
    escalated: { type: Boolean, default: false },
    crossDepartment: { type: Boolean, default: false },
    targetDepartment: { type: mongoose.Schema.Types.ObjectId, ref: 'Department' },
    costCenter: { type: String, default: '' },
    description: { type: String, default: '' },
    remarks: { type: String, default: '' },
    rejectionReason: { type: String, default: '' },
    requesterRejected: { type: Boolean, default: false },
    rejectedDeliveryStatus: { type: String, enum: ['', 'rejected_by_requester', 'sent_to_store', 'store_accepted'], default: '' },
    handlerAccepted: { type: Boolean, default: false },
    handlerStatus: { type: String, default: '' },
    handlerRejected: { type: Boolean, default: false },
    handlerRejectReason: { type: String, default: '' },
    dispatchMethod: { type: String, enum: ['handler', 'direct', 'HANDLER', 'DIRECT'], default: 'direct' },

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

    // Materials with per-unit barcodes
    materials: [materialSchema],

    // Approval chain
    approvalChain: [approvalEntrySchema],

    // Timeline
    timeline: [timelineEntrySchema],

    // Photos and documents
    photos: [photoSchema],
    documents: [
      {
        name: String,
        url: String,
        type: { type: String },
        size: Number,
        uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        uploadedAt: { type: Date, default: Date.now },
      },
    ],

    // Chat members (dynamic)
    chatMembers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    chatLocked: { type: Boolean, default: false },

    // Progress tracking
    totalItems: { type: Number, default: 0 },
    activeItems: { type: Number, default: 0 },
    returnedItems: { type: Number, default: 0 },
    closedItems: { type: Number, default: 0 },

    // Closure
    closedAt: { type: Date },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    grandTotal: { type: Number, default: 0 },

    // Dispatch & Tally Integration
    dispatchedAt: { type: Date },
    dispatchedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    tallyVoucherNumber: { type: String, default: '' },
    tallyStatus: { type: String, default: 'pending' },
    storeRemark: { type: String, default: '' },
    idempotencyKey: { type: String, default: undefined },
    workflowSnapshot: {
      policyId: { type: mongoose.Schema.Types.ObjectId, ref: 'ApprovalWorkflow', default: null },
      policyName: { type: String, default: '' },
      numApprovalSteps: { type: Number, default: null },
      dispatchMethod: { type: String, default: '' },
      capturedAt: { type: Date, default: null },
    },
  },
  {
    timestamps: true,
  }
);

transactionSchema.index({ companyId: 1, transactionId: 1 }, { unique: true });
transactionSchema.index({ companyId: 1, status: 1, createdAt: -1 });
transactionSchema.index({ companyId: 1, requester: 1, createdAt: -1 });
transactionSchema.index({ companyId: 1, teamLead: 1, status: 1 });
transactionSchema.index({ companyId: 1, managementApprover: 1, status: 1 });
transactionSchema.index(
  { companyId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

// Auto generate sequential transaction ID: RDC-YYYY-NNNN
transactionSchema.pre('save', async function (next) {
  if (Array.isArray(this.materials)) {
    this.grandTotal = this.materials.reduce((sum, m) => sum + ((m.price || 0) * (m.quantity || 0)), 0);
  }
  if (!this.transactionId) {
    const docPrefix = this.documentType || 'RDC';
    const year = new Date().getFullYear();
    const companyKey = this.companyId ? String(this.companyId) : 'default';
    const counterKey = `txn:${companyKey}:${docPrefix}:${year}`;
    const countersCol = this.constructor.db.collection('material_counters');

    for (let attempt = 0; attempt < 10; attempt++) {
      const counterRes = await countersCol.findOneAndUpdate(
        { _id: counterKey },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: 'after' }
      );
      const nextSeq = counterRes?.seq ?? counterRes?.value?.seq ?? 1;
      const candidateId = `${docPrefix}-${year}-${String(nextSeq).padStart(4, '0')}`;
      const exists = await this.constructor.exists({
        ...(this.companyId ? { companyId: this.companyId } : {}),
        transactionId: candidateId,
      });
      if (!exists) {
        this.transactionId = candidateId;
        break;
      }
    }
  }
  next();
});

module.exports = mongoose.model('Transaction', transactionSchema);
