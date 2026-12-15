const mongoose = require('mongoose');

const DocumentSchema = new mongoose.Schema({
  docType: { type: String, trim: true }, // GST Certificate, MSME, PAN Card, Cancelled Cheque
  docName: { type: String, trim: true },
  fileUrl: { type: String, trim: true },
  issueDate: { type: Date },
  expiryDate: { type: Date },
  uploadedBy: { type: String, trim: true },
  uploadedOn: { type: Date, default: Date.now },
  version: { type: String, default: '1.0' },
});



const SuppliedMaterialSchema = new mongoose.Schema({
  material: { type: mongoose.Schema.ObjectId, ref: 'Material' },
  materialName: { type: String, trim: true },
  fastestDeliveryPeriod: { type: Number, default: 0 }, // Fastest delivery period in days
  maxStockSupply: { type: Number, default: 0 }, // Max stock supply capacity
});

const SingleDeptContactSchema = new mongoose.Schema({
  name: { type: String, trim: true, default: '' },
  designation: { type: String, trim: true, default: '' },
  mobile: { type: String, trim: true, default: '' },
  email: { type: String, trim: true, default: '' },
});

const VendorSchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: [true, 'Vendor must belong to a company'],
    index: true,
  },
  // 1. Basic Information (name, industry, delivery period, description, date of incorporation)
  vendorName: {
    type: String,
    required: [true, 'Please add a vendor name'],
    trim: true,
  },
  vendorCode: {
    type: String,
    required: [true, 'Please add a vendor code'],
    trim: true,
  },
  industry: { type: String, trim: true },
  deliveryPeriod: { type: Number, default: 0 }, // Delivery period in days
  description: { type: String, trim: true },
  dateOfIncorporation: { type: Date },

  // Secondary/compatibility basic info
  vendorType: { type: String, default: 'Supplier', trim: true },
  website: { type: String, trim: true },
  email: { type: String, trim: true },
  phone: { type: String, trim: true },
  altPhone: { type: String, trim: true },
  companyLogo: { type: String, trim: true },
  status: { type: String, default: 'Active', trim: true },
  vendorSince: { type: Date, default: Date.now },
  creditPeriod: { type: Number, default: 0 },
  remarks: { type: String, trim: true },

  // Legacy fields
  companyName: { type: String, trim: true, default: '' },
  contactPerson: { type: String, trim: true, default: '' },
  mobile: { type: String, trim: true, default: '' },
  address: { type: String, trim: true, default: '' },
  gstin: { type: String, trim: true, default: '' },
  paymentTerms: { type: String, trim: true, default: 'Net 30' },
  notes: { type: String, trim: true, default: '' },

  // 2. Single Address Details
  registeredOffice: {
    addressLine1: { type: String, trim: true },
    addressLine2: { type: String, trim: true },
    area: { type: String, trim: true },
    city: { type: String, trim: true },
    district: { type: String, trim: true },
    state: { type: String, trim: true },
    country: { type: String, default: 'India', trim: true },
    pincode: { type: String, trim: true },
  },

  // 3. Primary Contact
  primaryContact: {
    contactPerson: { type: String, trim: true },
    designation: { type: String, trim: true },
    mobileNumber: { type: String, trim: true },
    email: { type: String, trim: true },
    landline: { type: String, trim: true },
    extension: { type: String, trim: true },
    whatsApp: { type: String, trim: true },
  },

  // 4. Department Contacts (Single fixed contact for Purchase and Accounts)
  departmentContacts: {
    purchase: SingleDeptContactSchema,
    accounts: SingleDeptContactSchema,
  },

  // 5. Financial Information
  financialInfo: {
    panNumber: { type: String, trim: true },
    gstNumber: { type: String, trim: true },
    dateOfIncorporation: { type: Date },
    msmeNumber: { type: String, trim: true },
    msmeStatus: { type: String, default: 'Micro' },
    msmeCategory: { type: String, default: 'small' },
  },

  // 6. Document Uploads
  documents: [DocumentSchema],

  // 7. Bank Details
  bankDetails: {
    bankName: { type: String, trim: true },
    accountNumber: { type: String, trim: true },
    ifscCode: { type: String, trim: true },
    branchName: { type: String, trim: true },
    bankAddress: { type: String, trim: true },
    accountType: { type: String, default: 'Current' },
  },

  // 8. Materials Supplied (References to Material Master with Delivery & Max Supply)
  materialsSupplied: [SuppliedMaterialSchema],

  // 9. Tally Prime Sync Metadata (Sundry Creditors)
  tallySync: {
    guid: { type: String, trim: true },
    masterId: { type: String, trim: true },
    alterId: { type: Number },
    ledgerName: { type: String, trim: true },
    alias: { type: String, trim: true },
    groupName: { type: String, trim: true },
    gstRegistrationType: { type: String, trim: true },
    openingBalance: { type: Number },
    closingBalance: { type: Number },
    creditLimit: { type: Number },
    lastSyncedAt: { type: Date },
  },

  createdBy: {
    type: mongoose.Schema.ObjectId,
    ref: 'User',
    required: false,
  },
  isActive: {
    type: Boolean,
    default: true,
  },
}, {
  timestamps: true,
});

VendorSchema.index({ companyId: 1, createdAt: -1 });
VendorSchema.index({ companyId: 1, vendorName: 1 });
VendorSchema.index({ companyId: 1, vendorCode: 1 }, { unique: true });
VendorSchema.index({ companyId: 1, 'tallySync.guid': 1 }, { sparse: true });

module.exports = mongoose.model('Vendor', VendorSchema);
