const mongoose = require('mongoose');
const HolidayPolicy = require('../models/HolidayPolicy');
const User = require('../models/User');

const toIdStr = (val) => {
  if (!val) return null;
  if (typeof val === 'object' && val._id) return String(val._id);
  const s = String(val).trim();
  return s && s !== 'null' && s !== 'undefined' && s !== 'default' ? s : null;
};

/**
 * Find the company's default HolidayPolicy _id (if one exists).
 */
async function resolveDefaultPolicyId(companyId) {
  if (!companyId) return null;
  const def = await HolidayPolicy.findOne({ companyId, isDefault: true, status: 'active' })
    .select('_id')
    .lean();
  return def ? String(def._id) : null;
}

/**
 * Pure MongoDB filter for holidays belonging to a specific policyId.
 * - Custom policy (not null and not default): matches ONLY holidays with that exact holidayPolicyId.
 * - Default policy (null or === defaultPolicyId): matches legacy holidays (null / missing) + defaultPolicyId.
 */
function buildHolidayQueryForPolicy(companyId, policyId, defaultPolicyId, extraFilter = {}) {
  const base = { ...(companyId ? { companyId } : {}), ...extraFilter };
  const targetStr = toIdStr(policyId);
  const defaultStr = toIdStr(defaultPolicyId);

  const isDefaultTarget = !targetStr || (defaultStr && targetStr === defaultStr);
  if (isDefaultTarget) {
    const orClauses = [{ holidayPolicyId: null }, { holidayPolicyId: { $exists: false } }];
    if (defaultStr && mongoose.Types.ObjectId.isValid(defaultStr)) {
      orClauses.push({ holidayPolicyId: new mongoose.Types.ObjectId(defaultStr) });
    }
    return { ...base, $or: orClauses };
  }

  return {
    ...base,
    holidayPolicyId: mongoose.Types.ObjectId.isValid(targetStr)
      ? new mongoose.Types.ObjectId(targetStr)
      : targetStr,
  };
}

/**
 * Pure in-memory matcher for bulk queries (payroll, company-wide reports).
 * Ensures an employee strictly follows ONLY their assigned holiday policy.
 */
function matchesHolidayForUser(holidayDoc, userPolicyId, defaultPolicyId) {
  if (!holidayDoc) return false;
  const hPolicy = toIdStr(holidayDoc.holidayPolicyId);
  const uPolicy = toIdStr(userPolicyId);
  const dPolicy = toIdStr(defaultPolicyId);

  const userUsesDefault = !uPolicy || (dPolicy && uPolicy === dPolicy);
  if (userUsesDefault) {
    return !hPolicy || (dPolicy && hPolicy === dPolicy);
  }
  return Boolean(hPolicy && hPolicy === uPolicy);
}

/**
 * Resolve a user's holidayPolicyId and build the exact MongoDB query for their holidays.
 * Accepts either a User object (containing holidayPolicyId) or a userId.
 */
async function getHolidayQueryForUser(companyId, userOrId, extraFilter = {}) {
  let userPolicyId = null;
  if (userOrId && typeof userOrId === 'object' && ('holidayPolicyId' in userOrId || '_id' in userOrId)) {
    if ('holidayPolicyId' in userOrId) {
      userPolicyId = toIdStr(userOrId.holidayPolicyId);
    } else if (userOrId._id) {
      const u = await User.findById(userOrId._id).select('holidayPolicyId').lean();
      userPolicyId = toIdStr(u?.holidayPolicyId);
    }
  } else if (userOrId && mongoose.Types.ObjectId.isValid(String(userOrId))) {
    const u = await User.findById(userOrId).select('holidayPolicyId').lean();
    userPolicyId = toIdStr(u?.holidayPolicyId);
  }

  const defaultPolicyId = await resolveDefaultPolicyId(companyId);
  return buildHolidayQueryForPolicy(companyId, userPolicyId, defaultPolicyId, extraFilter);
}

module.exports = {
  toIdStr,
  resolveDefaultPolicyId,
  buildHolidayQueryForPolicy,
  matchesHolidayForUser,
  getHolidayQueryForUser,
};
