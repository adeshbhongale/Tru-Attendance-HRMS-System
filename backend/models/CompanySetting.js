const mongoose = require('mongoose');

const CompanySettingSchema = new mongoose.Schema({
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: [true, 'Company settings must belong to a company'],
    unique: true,
    index: true,
  },
  orgCode: {
    type: String,
    default: 'TC',
    uppercase: true,
    trim: true,
    maxlength: 5,
  },
  roleGrades: {
    type: [{
      grade: { type: String, required: true },
      name: { type: String, required: true },
    }],
    default: [
      { grade: 'a', name: 'Grade A' },
      { grade: 'b', name: 'Grade B' },
      { grade: 'c', name: 'Grade C' },
    ],
  },
  weeklyOffs: {
    type: [String],
    default: ['Sunday']
  },
  globalHolidays: [{
    date: Date,
    name: String
  }],
  leaveTypesEnabled: [{
    type: mongoose.Schema.ObjectId,
    ref: 'LeaveType'
  }],
  leaveYearCycle: {
    type: String,
    enum: ['APRIL_MARCH', 'JAN_DEC'],
    default: 'APRIL_MARCH',
  },
  officeLocation: {
    latitude: Number,
    longitude: Number,
    address: String,
    radius: {
      type: Number,
      default: 200
    },
    geofenceEnabled: {
      type: Boolean,
      default: true
    }
  },
  androidApkUrl: {
    type: String,
    default: () => process.env.ANDROID_APK_URL || ''
  },
  iosAppUrl: {
    type: String,
    default: () => process.env.IOS_APP_URL || ''
  },
  minAndroidVersion: {
    type: String,
    default: '1.0.0'
  },
  minAndroidVersionCode: {
    type: Number,
    default: 1
  },
  forceUpdateEnabled: {
    type: Boolean,
    default: false
  },
  updateMessage: {
    type: String,
    default: 'A newer version of the application is available with updated features and bug fixes. Please update to continue.'
  },
  payroll: {
    lateStartTime: {
      type: String,
      default: '09:30'
    },
    halfDayTime: {
      type: String,
      default: '10:30'
    },
    lateFlatAmount: {
      type: Number,
      default: 300
    },
    allowedLateMarks: {
      type: Number,
      default: 2
    },
    approvedLeaveMultiplier: {
      type: Number,
      default: 1
    },
    uninformedAbsentMultiplier: {
      type: Number,
      default: 2
    },
    rejectedLeaveAbsentMultiplier: {
      type: Number,
      default: 2.5
    }
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('CompanySetting', CompanySettingSchema);
