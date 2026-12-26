const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Company = require('../models/Company');
const { getEffectiveLevelNumber } = require('./rbac');

// Protect routes
exports.protect = async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    token = req.headers.authorization.split(' ')[1];
  } else if (req.query && req.query.token) {
    token = req.query.token;
  }

  if (!token) {
    return res.status(401).json({ success: false, message: 'Not authorized to access this route' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const user = await User.findById(decoded.id || decoded.userId)
      .populate('levelRef')
      .populate('gradeRef')
      .populate('companyId');

    if (!user) {
      return res.status(401).json({ success: false, message: 'User account no longer exists' });
    }

    // Check status
    const statusUpper = (user.status || '').toUpperCase();
    if (statusUpper === 'DISABLED' || statusUpper === 'TERMINATED' || statusUpper === 'SUSPENDED' || statusUpper === 'LOCKED' || statusUpper === 'INACTIVE') {
      return res.status(401).json({ success: false, message: `Account is ${statusUpper}. Access revoked.` });
    }

    // Check token version (instant revocation on password change or termination)
    const userTokenVersion = user.tokenVersion || 0;
    const decodedTokenVersion = decoded.tokenVersion || 0;
    if (decodedTokenVersion !== userTokenVersion) {
      return res.status(401).json({ success: false, message: 'Session expired or revoked. Please log in again.' });
    }

    // Attach tenant companyId (preserve populated company doc to avoid redundant DB query)
    const populatedCompany = user.companyId && typeof user.companyId === 'object' && user.companyId._id ? user.companyId : null;
    const effectiveCompanyId = populatedCompany?._id || user.companyId || user.company || null;
    user.companyId = effectiveCompanyId;

    // Check company status for non-superadmin users
    if (effectiveCompanyId && user.scope !== 'GLOBAL' && !['superadmin', 'super_admin', 'TCSA1'].includes(user.role)) {
      const company = populatedCompany || await Company.findById(effectiveCompanyId).select('_id status').lean();
      if (company && (company.status === 'SUSPENDED' || company.status === 'INACTIVE' || company.status === 'inactive')) {
        return res.status(403).json({ success: false, message: 'Company account is inactive or suspended. Access denied.' });
      }
    }

    if ((req.headers['x-client-platform'] || '').toLowerCase() === 'mobile') {
      const ver = req.headers['x-app-version'] || '1.0.0';
      const bld = String(req.headers['x-app-build'] || (ver === '1.0.0' ? '1' : '2'));
      if (user.appVersion !== ver || user.appBuild !== bld) {
        user.appVersion = ver;
        user.appBuild = bld;
        User.updateOne({ _id: user._id }, { $set: { appVersion: ver, appBuild: bld } }).catch(() => {});
      }
    }
    req.user = user;
    req.companyId = effectiveCompanyId;

    next();
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Not authorized to access this route' });
  }
};

// Grant access to specific roles
exports.authorize = (...roles) => {
  return (req, res, next) => {
    const userRole = (req.user?.role || '').toLowerCase();
    const userRoleCode = (req.user?.roleCode || '').toUpperCase();
    const userScope = req.user?.scope;

    const adminRoles = [
      'admin', 'superadmin', 'super_admin', 'tcsa1', 'company_admin', 'tcca1',
      'hr', 'hr_admin', 'tcsf2a', 'store', 'store_admin', 'store_manager', 'tcstr1',
      'accounts', 'account_admin', 'finance', 'tcacc1'
    ];

    const hasMatchingRole = roles.some((r) => {
      const targetRole = r.toLowerCase();
      if (targetRole === 'admin') {
        return adminRoles.includes(userRole) || adminRoles.includes(userRoleCode.toLowerCase()) || userRole.includes('admin') || userRole.includes('hr') || userRole.includes('store') || userRole.includes('account');
      }
      if (targetRole === 'superadmin') {
        return userRole === 'superadmin' || userRole === 'super_admin' || userRoleCode === 'TCSA1' || userScope === 'GLOBAL';
      }
      return userRole === targetRole || userRoleCode.toLowerCase() === targetRole;
    });

    if (!hasMatchingRole) {
      return res.status(403).json({
        success: false,
        message: `User role ${req.user.role} is not authorized to access this route`,
      });
    }
    next();
  };
};

// Grant access based on level hierarchy (Lower level number = higher authority)
exports.authorizeLevel = (maxLevel) => {
  return (req, res, next) => {
    const level = getEffectiveLevelNumber(req.user);
    if (level <= maxLevel) {
      return next();
    }
    return res.status(403).json({
      success: false,
      message: `Insufficient role level authority. Level ${maxLevel} or higher required (Your Level: ${level}).`,
    });
  };
};
