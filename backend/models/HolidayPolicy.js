const mongoose = require('mongoose');

const HolidayPolicySchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: [true, 'Holiday policy must belong to a company'],
    index: true,
  },
  name: {
    type: String,
    required: [true, 'Please provide a holiday policy name'],
    trim: true,
    maxlength: 100,
  },
  description: {
    type: String,
    trim: true,
    default: '',
    maxlength: 300,
  },
  isDefault: {
    type: Boolean,
    default: false,
  },
  status: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active',
  },
}, {
  timestamps: true,
});

HolidayPolicySchema.index({ companyId: 1, name: 1 }, { unique: true });

module.exports = mongoose.model('HolidayPolicy', HolidayPolicySchema);
