const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const UserSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Please add a name'],
  },
  email: {
    type: String,
    required: [true, 'Please add an email'],
    unique: false,
    match: [
      /^\w+([\.-]?\w+)*@\w+([\.-]?\w+)*(\.\w{2,3})+$/,
      'Please add a valid email',
    ],
  },
  mobile: {
    type: String,
    required: [true, 'Please add a mobile number'],
    unique: false,
  },
  password: {
    type: String,
    required: false,
    select: false,
  },
  otp: String,
  otpExpires: Date,
  role: {
    type: String,
    default: 'employee',
    trim: true,
    index: true,
  },
  roleCode: {
    type: String,
    trim: true,
    uppercase: true,
    default: null,
    index: true,
  },
  roleLevel: {
    type: Number,
    default: null,
  },
  roleGrade: {
    type: String,
    lowercase: true,
    default: null,
  },
  companyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    index: true,
    default: null,
  },
  employeeIdCode: {
    type: String,
    uppercase: true,
    trim: true,
    index: true,
  },
  scope: {
    type: String,
    enum: ['COMPANY', 'GLOBAL'],
    default: 'COMPANY',
  },
  tokenVersion: {
    type: Number,
    default: 0,
  },
  failedLoginAttempts: {
    type: Number,
    default: 0,
  },
  lockedUntil: {
    type: Date,
    default: null,
  },
  forcePasswordChange: {
    type: Boolean,
    default: false,
  },
  lastLoginAt: {
    type: Date,
    default: null,
  },
  company: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
  },
  levelRef: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Level',
  },
  gradeRef: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Grade',
  },
  reportsTo: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  approver: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  responsibilities: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Responsibility',
  }],
  responsibilityCodes: [{
    type: String,
    uppercase: true,
    trim: true,
  }],
  branch: {
    type: String,
    trim: true,
    default: '',
  },
  dataScope: {
    type: String,
    enum: ['SELF', 'TEAM', 'DEPARTMENT', 'BRANCH', 'COMPANY', 'ALL'],
    default: 'SELF',
  },
  isTeamLead: {
    type: Boolean,
    default: false,
  },
  department: String,
  designation: String,
  shift: {
    type: mongoose.Schema.ObjectId,
    ref: 'Shift',
  },
  status: {
    type: String,
    enum: ['ACTIVE', 'SUSPENDED', 'LOCKED', 'DISABLED', 'TERMINATED', 'active', 'inactive'],
    default: 'ACTIVE',
  },
  employmentStatus: {
    type: String,
    enum: ['Training', 'Probation', 'Permanent'],
    default: 'Training',
  },
  salarySlab: {
    type: String,
    enum: ['7-10', '11-13', '14-16', ''],
    default: '',
  },
  bankDetails: {
    personal: {
      accountHolderName: { type: String, trim: true, default: '' },
      bankName: { type: String, trim: true, default: '' },
      accountNumber: { type: String, trim: true, default: '' },
      ifscCode: { type: String, trim: true, uppercase: true, default: '' },
      branchName: { type: String, trim: true, default: '' },
    },
    salary: {
      accountHolderName: { type: String, trim: true, default: '' },
      bankName: { type: String, trim: true, default: '' },
      accountNumber: { type: String, trim: true, default: '' },
      ifscCode: { type: String, trim: true, uppercase: true, default: '' },
      branchName: { type: String, trim: true, default: '' },
    },
  },
  payrollEnabled: {
    type: Boolean,
    default: true,
  },
  profileImage: String,
  joiningDate: {
    type: Date,
    default: Date.now
  },
  monthlyLeaveLimit: {
    type: Number,
    default: 3,
  },
  leaveBalance: {
    type: Number,
    default: 3,
  },
  resetPasswordToken: String,
  resetPasswordExpire: Date,
  refreshToken: String,
  workingPlace: {
    type: mongoose.Schema.ObjectId,
    ref: 'Location',
  },
  holidayPolicyId: {
    type: mongoose.Schema.ObjectId,
    ref: 'HolidayPolicy',
    default: null,
    index: true,
  },
  gender: {
    type: String,
    enum: ['Male', 'Female'],
  },
  isOnline: {
    type: Boolean,
    default: false,
  },
  fcmToken: {
    type: String,
    default: null,
  },
  deviceType: {
    type: String,
    default: null,
  },
  address: {
    type: String,
    trim: true,
  },
  dob: {
    type: Date,
  },
  bloodGroup: {
    type: String,
    trim: true,
  },
  referenceName1: {
    type: String,
    trim: true,
  },
  referenceNumber1: {
    type: String,
    trim: true,
  },
  referenceName2: {
    type: String,
    trim: true,
  },
  referenceNumber2: {
    type: String,
    trim: true,
  },
  documents: [{
    docName: { type: String, trim: true },
    docType: { type: String, trim: true },
    fileUrl: { type: String, trim: true },
    uploadedOn: { type: Date, default: Date.now }
  }],
  appVersion: { type: String, default: null },
  appBuild: { type: String, default: null },
  lastActiveDevice: {
    type: String,
    default: null,
  },
}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true },
});

UserSchema.virtual('fullName').get(function () {
  return this.name;
});

UserSchema.virtual('employeeId').get(function () {
  return this.employeeIdCode || this.mobile || (this._id ? this._id.toString() : '');
}).set(function (val) {
  this.employeeIdCode = val;
});

// Dynamic level number from populated levelRef (no hardcoded regex/switch)
UserSchema.virtual('effectiveLevelNumber').get(function () {
  if (this.levelRef && this.levelRef.levelNumber) return this.levelRef.levelNumber;
  if (this.roleLevel) return this.roleLevel;
  return 99; // Unassigned = lowest authority
});

// Dynamic grade from populated gradeRef
UserSchema.virtual('effectiveGradeCode').get(function () {
  if (this.gradeRef && this.gradeRef.code) return this.gradeRef.code;
  if (this.roleGrade) return this.roleGrade.toLowerCase();
  return 'a';
});

// Dynamic category from populated levelRef
UserSchema.virtual('effectiveCategory').get(function () {
  if (this.levelRef && this.levelRef.category) return this.levelRef.category;
  return null;
});

// Compound unique index for company-scoped employee ID
UserSchema.index({ companyId: 1, employeeIdCode: 1 }, { unique: true, sparse: true });
UserSchema.index({ companyId: 1, email: 1 }, { unique: true, sparse: true });
UserSchema.index({ companyId: 1, mobile: 1 }, { unique: true, sparse: true });

// Encrypt password using bcrypt
UserSchema.pre('save', async function () {
  if (this.company && !this.companyId) {
    this.companyId = this.company;
  }
  if (this.companyId && !this.company) {
    this.company = this.companyId;
  }

  if (!this.isModified('password') || !this.password) {
    return;
  }

  // Increment tokenVersion when password changes on an existing user to invalidate all active JWT sessions
  if (!this.isNew) {
    this.tokenVersion = (this.tokenVersion || 0) + 1;
  }

  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

// Sign JWT and return
UserSchema.methods.getSignedJwtToken = function () {
  const effectiveCompanyId = this.companyId || this.company || null;
  return jwt.sign(
    {
      id: this._id,
      userId: this._id,
      companyId: effectiveCompanyId,
      employeeId: this.employeeIdCode || this.employeeId,
      role: this.role,
      roleCode: this.roleCode,
      scope: this.scope || (this.role === 'superadmin' || this.role === 'TCSA1' ? 'GLOBAL' : 'COMPANY'),
      tokenVersion: this.tokenVersion || 0,
    },
    process.env.JWT_SECRET,
    {
      expiresIn: process.env.JWT_EXPIRE || '30d',
    }
  );
};

// Sign Refresh Token and return
UserSchema.methods.getSignedRefreshToken = function () {
  return jwt.sign({ id: this._id }, process.env.REFRESH_TOKEN_SECRET, {
    expiresIn: '7d',
  });
};

// Match user entered password to hashed password in database
UserSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

module.exports = mongoose.model('User', UserSchema);
