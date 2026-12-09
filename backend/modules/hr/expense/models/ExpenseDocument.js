const mongoose = require('mongoose');

/**
 * Standalone metadata record for uploaded expense PDFs & supporting documents.
 * Binaries are stored exclusively in Cloudinary (resource_type: 'raw' for PDFs) — NEVER in MongoDB.
 * Used for ownership/RBAC enforcement, short-lived signed preview URLs, deduplication, and
 * consistent Cloudinary + MongoDB deletion.
 */
const expenseDocumentSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      required: true,
      index: true,
    },
    originalName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 255,
    },
    publicId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 400,
    },
    resourceType: {
      type: String,
      enum: ['raw', 'image', 'video'],
      default: 'raw',
    },
    deliveryType: {
      type: String,
      enum: ['upload', 'authenticated', 'private'],
      default: 'upload',
    },
    secureUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    mimeType: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    size: {
      type: Number,
      default: 0,
      min: 0,
    },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    uploadedAt: {
      type: Date,
      default: Date.now,
    },
    relatedModule: {
      type: String,
      enum: ['EXPENSE_CLAIM', 'PETTY_CASH', 'SERVICE_REPORT', 'PAYMENT_PROOF', 'GENERAL'],
      default: 'EXPENSE_CLAIM',
      index: true,
    },
    relatedClaimId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ExpenseClaim',
      default: null,
      index: true,
    },
    purpose: {
      type: String,
      default: 'receipt',
      trim: true,
      maxlength: 60,
    },
    clientUploadId: {
      type: String,
      default: '',
      trim: true,
      maxlength: 120,
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'DELETE_PENDING', 'DELETED'],
      default: 'ACTIVE',
      index: true,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

expenseDocumentSchema.index({ companyId: 1, publicId: 1 }, { unique: true });
expenseDocumentSchema.index({ companyId: 1, uploadedBy: 1, clientUploadId: 1 });
expenseDocumentSchema.index({ companyId: 1, relatedClaimId: 1, status: 1 });

module.exports = mongoose.models.ExpenseDocument || mongoose.model('ExpenseDocument', expenseDocumentSchema);
