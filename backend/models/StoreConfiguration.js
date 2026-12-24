const mongoose = require('mongoose');

const StoreConfigurationSchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: [true, 'Store configuration must belong to a company'],
    index: true,
  },
  department: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Department',
    required: [true, 'Store department is required'],
  },
  location: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Location',
  },
  teamLead: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Store Team Lead is required'],
  },
  employees: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
  escalationAllowed: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
  managementApprovers: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
  managementApproverDelegates: [{
    managementUser: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    optionalUser: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  }],
  defaultManagementApprover: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  dcFocInvoiceManagementApprovers: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
  dcFocInvoiceManagementDelegates: [{
    managementUser: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    optionalUser: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  }],
  defaultDcFocInvoiceManagementApprover: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  tallyUrl: {
    type: String,
    trim: true,
    default: '',
  },
  tallyCompanyName: {
    type: String,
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
  dispatchChecklist: [{
    type: String,
    trim: true,
  }],
  returnChecklist: [{
    type: String,
    trim: true,
  }],
  printerTypes: [{
    type: String,
    trim: true,
  }]
}, {
  timestamps: true,
});

StoreConfigurationSchema.index({ companyId: 1, department: 1 }, { unique: true });

module.exports = mongoose.model('StoreConfiguration', StoreConfigurationSchema);
