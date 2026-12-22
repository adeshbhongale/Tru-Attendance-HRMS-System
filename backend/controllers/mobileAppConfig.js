const MobileAppConfig = require('../models/MobileAppConfig');
const StoreConfiguration = require('../models/StoreConfiguration');
const User = require('../models/User');
const Level = require('../models/Level');
const Department = require('../models/Department');
const { getEffectiveLevelNumber, getEffectiveCategory } = require('../middleware/rbac');
const trackingCache = require('../services/trackingCache');

const ADMIN_BYPASS_ROLES = new Set([
  'superadmin', 'super_admin', 'admin', 'company_admin',
  'hr_admin', 'store_admin', 'account_admin', 'accounts_admin',
]);
const ADMIN_BYPASS_CODES = new Set([
  'TCSA1', 'TCCA1', 'HR_ADMIN', 'STORE_ADMIN', 'ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN',
]);

const normalizeIdList = (list) => {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const id = String(item?._id || item?.id || item || '').trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
};

const getStoreConfiguredUserIds = async (companyId) => {
  if (!companyId) return new Set();
  const configs = await StoreConfiguration.find({ companyId })
    .select('teamLead employees managementApprovers')
    .lean();
  const ids = new Set();
  for (const cfg of configs) {
    if (cfg.teamLead) ids.add(String(cfg.teamLead));
    for (const emp of cfg.employees || []) {
      if (emp) ids.add(String(emp));
    }
    for (const mgt of cfg.managementApprovers || []) {
      if (mgt) ids.add(String(mgt));
    }
  }
  return ids;
};

/**
 * Resolve whether a user can access the Material Movement module.
 * Store configured users (Store TL, Store Employees, Management Approvers) & web admins always have access.
 * By default (restrictToStoreUsers = true), all other employees are blocked unless explicitly in allowedEmployees.
 * Any non-store employee in blockedEmployees is always blocked.
 */
const checkMaterialMovementAccess = async (user, companyId, mobileConfig = undefined) => {
  if (!user) return { allowed: false, isStoreConfigured: false };

  const userRole = String(user.role || '').trim().toLowerCase().replace(/[-\s]/g, '_');
  const userRoleCode = String(user.roleCode || '').trim().toUpperCase().replace(/[-\s]/g, '_');
  if (
    ADMIN_BYPASS_ROLES.has(userRole) ||
    ADMIN_BYPASS_CODES.has(userRoleCode) ||
    user.isSuperAdmin === true ||
    user.scope === 'GLOBAL'
  ) {
    return { allowed: true, isStoreConfigured: true };
  }

  const userId = String(user._id || user.id || '').trim();
  const storeUserIds = await getStoreConfiguredUserIds(companyId);
  if (userId && storeUserIds.has(userId)) {
    return { allowed: true, isStoreConfigured: true };
  }

  const cfg = mobileConfig !== undefined
    ? mobileConfig
    : (companyId ? await MobileAppConfig.findOne({ companyId }).select('materialMovementControl').lean() : null);

  const mmControl = cfg?.materialMovementControl || {};
  const restrictToStoreUsers = mmControl.restrictToStoreUsers !== false;
  const blockedIds = normalizeIdList(mmControl.blockedEmployees);
  const allowedIds = normalizeIdList(mmControl.allowedEmployees);

  if (userId && blockedIds.includes(userId)) {
    return { allowed: false, isStoreConfigured: false };
  }

  if (restrictToStoreUsers) {
    return { allowed: Boolean(userId && allowedIds.includes(userId)), isStoreConfigured: false };
  }

  return { allowed: true, isStoreConfigured: false };
};

exports.checkMaterialMovementAccess = checkMaterialMovementAccess;

exports.guardMaterialMovementAccess = async (req, res, next) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || req.user?.company || req.header('x-company-id');
    const access = await checkMaterialMovementAccess(req.user, companyId);
    if (!access.allowed) {
      return res.status(403).json({
        success: false,
        message: 'Access to Material Movement module is restricted for your account.',
      });
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

/**
 * Helper: Check if a user is blocked by a given access control rule set
 */
const isUserBlocked = (user, controlRules, userLevel) => {
  if (!controlRules) return false;

  const userRole = (user.role || '').trim().toLowerCase();
  const userRoleCode = (user.roleCode || '').trim().toUpperCase();
  const userDesignation = (user.designation || '').trim().toLowerCase();

  // Resolve level number reliably
  let userLevelNumber = null;
  if (userLevel && userLevel.levelNumber !== undefined && userLevel.levelNumber !== null) {
    userLevelNumber = Number(userLevel.levelNumber);
  } else if (user.levelRef && typeof user.levelRef === 'object' && user.levelRef.levelNumber !== undefined) {
    userLevelNumber = Number(user.levelRef.levelNumber);
  } else if (user.roleLevel != null && user.roleLevel >= 1) {
    userLevelNumber = Number(user.roleLevel);
  } else {
    const rbacLevel = getEffectiveLevelNumber(user);
    if (rbacLevel && rbacLevel !== 99) {
      userLevelNumber = Number(rbacLevel);
    }
  }

  // Resolve category reliably
  const userCategory = (userLevel?.category) || getEffectiveCategory(user) || user.effectiveCategory || null;
  const userId = (user._id || user.id || '').toString();

  // Check blocked roles (matches role, designation, or roleCode)
  if (controlRules.blockedRoles && controlRules.blockedRoles.length > 0) {
    const blockedLower = controlRules.blockedRoles.map(r => String(r).trim().toLowerCase());
    if (blockedLower.includes(userRole) || (userDesignation && blockedLower.includes(userDesignation))) return true;
  }

  // Check blocked role codes
  if (controlRules.blockedRoleCodes && controlRules.blockedRoleCodes.length > 0) {
    const blockedUpper = controlRules.blockedRoleCodes.map(r => String(r).trim().toUpperCase());
    if (blockedUpper.includes(userRoleCode)) return true;
  }

  // Check blocked categories
  if (controlRules.blockedCategories && controlRules.blockedCategories.length > 0 && userCategory) {
    const blockedCatUpper = controlRules.blockedCategories.map(c => String(c).trim().toUpperCase());
    if (blockedCatUpper.includes(String(userCategory).trim().toUpperCase())) return true;
  }

  // Check blocked levels (cast both sides to Number for foolproof match)
  if (controlRules.blockedLevels && controlRules.blockedLevels.length > 0 && userLevelNumber != null) {
    const blockedNums = controlRules.blockedLevels.map(Number);
    if (blockedNums.includes(Number(userLevelNumber))) return true;
  }

  // Check blocked specific employees
  if (controlRules.blockedEmployees && controlRules.blockedEmployees.length > 0) {
    const blockedIds = controlRules.blockedEmployees.map(id => (id._id || id.id || id).toString());
    if (blockedIds.includes(userId)) return true;
  }

  return false;
};

// @desc    Get mobile app config for a company
// @route   GET /api/mobile-config
// @access  Private/SuperAdmin
exports.getMobileAppConfig = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId;
    if (!companyId) {
      return res.status(400).json({ success: false, message: 'Company context required' });
    }

    let config = await MobileAppConfig.findOne({ companyId })
      .populate('screenRules.blockedEmployees', 'name email mobile role roleCode employeeIdCode')
      .populate('loginControl.blockedEmployees', 'name email mobile role roleCode employeeIdCode')
      .populate('trackingControl.blockedEmployees', 'name email mobile role roleCode employeeIdCode')
      .populate('materialMovementControl.allowedEmployees', 'name email mobile role roleCode employeeIdCode')
      .populate('materialMovementControl.blockedEmployees', 'name email mobile role roleCode employeeIdCode');

    if (!config) {
      // Create default config
      config = await MobileAppConfig.create({
        companyId,
        screenRules: MobileAppConfig.getDefaultScreens(),
        loginControl: {},
        trackingControl: {},
        materialMovementControl: { restrictToStoreUsers: true, allowedEmployees: [], blockedEmployees: [] },
      });
      config = await MobileAppConfig.findById(config._id)
        .populate('screenRules.blockedEmployees', 'name email mobile role roleCode employeeIdCode')
        .populate('loginControl.blockedEmployees', 'name email mobile role roleCode employeeIdCode')
        .populate('trackingControl.blockedEmployees', 'name email mobile role roleCode employeeIdCode')
        .populate('materialMovementControl.allowedEmployees', 'name email mobile role roleCode employeeIdCode')
        .populate('materialMovementControl.blockedEmployees', 'name email mobile role roleCode employeeIdCode');
    }

    if (!config.materialMovementControl) {
      config.materialMovementControl = { restrictToStoreUsers: true, allowedEmployees: [], blockedEmployees: [] };
      await config.save();
    }

    // Clean up any legacy trackMyRoute and ensure all default screens exist
    if (config.screenRules) {
      let rulesUpdated = false;
      if (config.screenRules.some(r => r.screenKey === 'trackMyRoute')) {
        config.screenRules = config.screenRules.filter(r => r.screenKey !== 'trackMyRoute');
        rulesUpdated = true;
      }
      const defaultScreens = MobileAppConfig.getDefaultScreens();
      for (const def of defaultScreens) {
        if (!config.screenRules.some(r => r.screenKey === def.screenKey)) {
          config.screenRules.push(def);
          rulesUpdated = true;
        }
      }
      if (rulesUpdated) {
        await config.save();
      }
    }

    // Also fetch company levels, departments, and store configured users for the admin UI
    const [levels, deptDocs, storeConfigs] = await Promise.all([
      Level.find({ companyId, status: 'active' }).sort({ levelNumber: 1 }),
      Department.find({ companyId }).select('name').lean(),
      StoreConfiguration.find({ companyId })
        .populate('teamLead', 'name fullName email employeeIdCode role roleCode')
        .populate('employees', 'name fullName email employeeIdCode role roleCode')
        .populate('managementApprovers', 'name fullName email employeeIdCode role roleCode')
        .lean(),
    ]);

    const departments = deptDocs.map(d => d.name).filter(Boolean);

    const storeUserMap = new Map();
    const registerStoreUser = (u, storeRole) => {
      if (!u || !u._id) return;
      const id = String(u._id);
      if (storeUserMap.has(id)) {
        const existing = storeUserMap.get(id);
        if (!existing.storeRoles.includes(storeRole)) existing.storeRoles.push(storeRole);
      } else {
        storeUserMap.set(id, {
          _id: id,
          name: (u.name || u.fullName || 'Unnamed User').trim(),
          employeeIdCode: u.employeeIdCode || '',
          storeRoles: [storeRole],
        });
      }
    };
    for (const sc of storeConfigs || []) {
      registerStoreUser(sc.teamLead, 'Store TL');
      for (const emp of sc.employees || []) registerStoreUser(emp, 'Store Employee');
      for (const mgt of sc.managementApprovers || []) registerStoreUser(mgt, 'Management');
    }

    res.status(200).json({
      success: true,
      data: config,
      levels: levels,
      departments: departments,
      storeUsers: Array.from(storeUserMap.values()),
    });
  } catch (err) {
    console.error('[MobileAppConfig] getMobileAppConfig error:', err.message);
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Update mobile app config for a company
// @route   PUT /api/mobile-config
// @access  Private/SuperAdmin
exports.updateMobileAppConfig = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId;
    if (!companyId) {
      return res.status(400).json({ success: false, message: 'Company context required' });
    }

    const { screenRules, loginControl, trackingControl, materialMovementControl } = req.body;
    const updateData = { companyId };

    if (screenRules !== undefined) {
      // Filter out trackMyRoute
      updateData.screenRules = screenRules.filter(r => r.screenKey !== 'trackMyRoute');
    }
    if (loginControl !== undefined) {
      updateData.loginControl = loginControl;
    }
    if (trackingControl !== undefined) {
      updateData.trackingControl = trackingControl;
    }
    if (materialMovementControl !== undefined) {
      const storeUserIds = await getStoreConfiguredUserIds(companyId);
      const blockedEmployees = normalizeIdList(materialMovementControl.blockedEmployees)
        .filter(id => !storeUserIds.has(id));
      const blockedSet = new Set(blockedEmployees);
      const allowedEmployees = normalizeIdList(materialMovementControl.allowedEmployees)
        .filter(id => !storeUserIds.has(id) && !blockedSet.has(id));
      updateData.materialMovementControl = {
        restrictToStoreUsers: materialMovementControl.restrictToStoreUsers !== false,
        allowedEmployees,
        blockedEmployees,
      };
    }

    const config = await MobileAppConfig.findOneAndUpdate(
      { companyId },
      updateData,
      { new: true, runValidators: true, upsert: true }
    )
      .populate('screenRules.blockedEmployees', 'name email mobile role roleCode employeeIdCode')
      .populate('loginControl.blockedEmployees', 'name email mobile role roleCode employeeIdCode')
      .populate('trackingControl.blockedEmployees', 'name email mobile role roleCode employeeIdCode')
      .populate('materialMovementControl.allowedEmployees', 'name email mobile role roleCode employeeIdCode')
      .populate('materialMovementControl.blockedEmployees', 'name email mobile role roleCode employeeIdCode');

    // Invalidate tracking cache so new config takes effect immediately
    trackingCache.invalidateConfig(companyId);

    res.status(200).json({
      success: true,
      data: config,
    });
  } catch (err) {
    console.error('[MobileAppConfig] updateMobileAppConfig error:', err.message);
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Get the logged-in user's mobile access permissions
// @route   GET /api/mobile-config/my-access
// @access  Private (any authenticated user)
exports.getMyMobileAccess = async (req, res) => {
  try {
    const user = req.user;
    const companyId = req.tenant?.companyId || user.companyId || user.company;

    if (!companyId) {
      return res.status(200).json({
        success: true,
        data: {
          loginAllowed: true,
          trackingEnabled: true,
          allowedScreens: MobileAppConfig.getDefaultScreens().map(s => s.screenKey),
          blockedScreens: [],
        },
      });
    }

    const config = await MobileAppConfig.findOne({ companyId });
    const materialAccess = await checkMaterialMovementAccess(user, companyId, config);

    if (!config) {
      const defaultKeys = MobileAppConfig.getDefaultScreens().map(s => s.screenKey);
      const allowedScreens = materialAccess.allowed
        ? defaultKeys
        : defaultKeys.filter(k => k !== 'materialDashboard');
      const blockedScreens = materialAccess.allowed ? [] : ['materialDashboard'];
      return res.status(200).json({
        success: true,
        data: {
          loginAllowed: true,
          trackingEnabled: true,
          materialMovementAllowed: materialAccess.allowed,
          allowedScreens,
          blockedScreens,
        },
      });
    }

    // Resolve user level
    let userLevel = null;
    if (user.levelRef) {
      if (typeof user.levelRef === 'object' && user.levelRef.levelNumber !== undefined) {
        userLevel = user.levelRef;
      } else {
        const refId = user.levelRef._id || user.levelRef;
        userLevel = await Level.findById(refId);
      }
    }
    if (!userLevel && (user.roleLevel || user.roleCode)) {
      const lvlNum = getEffectiveLevelNumber(user);
      if (lvlNum && lvlNum !== 99 && companyId) {
        userLevel = await Level.findOne({ companyId, levelNumber: lvlNum });
      }
    }

    // Check if user has subordinates (reportsTo)
    const hasSubordinates = (await User.countDocuments({ companyId, reportsTo: user._id || user.id })) > 0;
    const userRole = (user.role || '').toLowerCase();
    const userRoleCode = (user.roleCode || '').toUpperCase();
    const isPrivilegedAdmin = userRole === 'admin' || userRole === 'superadmin' || userRoleCode === 'TCSA1' || userRoleCode === 'TCCA1';

    // Check login access
    const loginBlocked = isUserBlocked(user, config.loginControl, userLevel);

    // Check tracking access
    const trackingBlocked = isUserBlocked(user, config.trackingControl, userLevel);

    // Check screen access
    const allowedScreens = [];
    const blockedScreens = [];

    const defaultScreens = MobileAppConfig.getDefaultScreens();
    for (const defaultScreen of defaultScreens) {
      if (defaultScreen.screenKey === 'materialDashboard') {
        if (materialAccess.isStoreConfigured) {
          allowedScreens.push('materialDashboard');
          continue;
        }
        if (!materialAccess.allowed) {
          blockedScreens.push('materialDashboard');
          continue;
        }
      }

      const rule = (config.screenRules || []).find(r => r.screenKey === defaultScreen.screenKey);
      if (!rule) {
        allowedScreens.push(defaultScreen.screenKey);
        continue;
      }
      if (!rule.enabled) {
        blockedScreens.push(defaultScreen.screenKey);
        continue;
      }

      // 1. Department restriction check (if departments specified, only users in those departments can see screen)
      if (rule.departments && rule.departments.length > 0) {
        const userDept = (user.department || '').trim();
        if (!userDept || !rule.departments.includes(userDept)) {
          blockedScreens.push(defaultScreen.screenKey);
          continue;
        }
      }

      // 2. Reports-To (Subordinates) restriction check (e.g. Leave Approvals, Other Approvals)
      if (rule.requiresReportsTo) {
        let isEligible = hasSubordinates || isPrivilegedAdmin;
        if (!isEligible && defaultScreen.screenKey === 'otherApprovals') {
          try {
            const approverService = require('../modules/hr/expense/services/approverService');
            isEligible = await approverService.isPotentialApprover(user, companyId);
          } catch (_) {}
        }
        if (!isEligible) {
          blockedScreens.push(defaultScreen.screenKey);
          continue;
        }
      }

      // 3. Category, Level, Specific Employee block check
      if (isUserBlocked(user, rule, userLevel)) {
        blockedScreens.push(defaultScreen.screenKey);
      } else {
        allowedScreens.push(defaultScreen.screenKey);
      }
    }

    res.status(200).json({
      success: true,
      data: {
        loginAllowed: !loginBlocked,
        trackingEnabled: !trackingBlocked,
        materialMovementAllowed: !blockedScreens.includes('materialDashboard'),
        allowedScreens,
        blockedScreens,
      },
    });
  } catch (err) {
    console.error('[MobileAppConfig] getMyMobileAccess error:', err.message);
    res.status(200).json({
      success: true,
      data: {
        loginAllowed: true,
        trackingEnabled: true,
        allowedScreens: MobileAppConfig.getDefaultScreens().map(s => s.screenKey),
        blockedScreens: [],
      },
    });
  }
};
