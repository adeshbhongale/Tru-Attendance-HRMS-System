const mongoose = require('mongoose');
const User = require('../models/User');
const Employee = require('../models/Employee');
const Department = require('../models/Department');
const Level = require('../models/Level');
const CompanySetting = require('../models/CompanySetting');
const CompanyExecutiveConfig = require('../models/CompanyExecutiveConfig');
const { generateRoleCode } = require('../middleware/rbac');

const escapeRegex = (str) => String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const toOid = (id) => {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId || id._bsontype === 'ObjectId') return id;
  const raw = typeof id === 'object' ? (id._id || id.id || null) : id;
  if (!raw) return null;
  const str = String(raw).trim();
  return mongoose.Types.ObjectId.isValid(str) ? new mongoose.Types.ObjectId(str) : null;
};

/** Strict tenant filter for User documents (matches both canonical `companyId` and legacy `company`). */
const companyUserScope = (companyId) => {
  const cid = toOid(companyId);
  if (!cid) return null;
  const ids = [cid, String(cid)];
  return { $or: [{ companyId: { $in: ids } }, { company: { $in: ids } }] };
};

/**
 * Regenerate roleCode (and cached roleLevel / roleGrade) for matching employees in a company
 * whenever Office Setup master values (Department prefix, Level, Grade, OrgCode) change.
 */
async function regenerateEmployeeRoleCodes(companyId, extraUserFilter = {}) {
  const cid = toOid(companyId);
  const scope = companyUserScope(cid);
  if (!scope) return 0;

  const query = { $and: [scope, { levelRef: { $ne: null } }, extraUserFilter] };
  const users = await User.find(query).populate('levelRef').populate('gradeRef');
  if (!users.length) return 0;

  const [settings, depts] = await Promise.all([
    CompanySetting.findOne({ companyId: cid }).lean(),
    Department.find({ companyId: cid }).select('name prefix').lean(),
  ]);
  const orgCode = settings?.orgCode || 'TC';
  const deptPrefixByName = new Map();
  depts.forEach((d) => {
    if (d?.name) deptPrefixByName.set(String(d.name).trim().toLowerCase(), d.prefix || null);
  });

  const userBulkOps = [];
  const empBulkOps = [];

  for (const user of users) {
    const levelDoc = user.levelRef && typeof user.levelRef === 'object' ? user.levelRef : null;
    if (!levelDoc || !levelDoc.levelNumber) continue;

    const gradeCode = String(user.gradeRef?.code || user.roleGrade || 'a').trim().toLowerCase();
    const deptKey = String(user.department || '').trim().toLowerCase();
    const deptPrefix = deptKey ? (deptPrefixByName.get(deptKey) || null) : null;

    // eslint-disable-next-line no-await-in-loop
    const newRoleCode = await generateRoleCode(orgCode, levelDoc, gradeCode, deptPrefix, cid);
    const updateSet = {
      roleLevel: levelDoc.levelNumber,
      roleGrade: gradeCode,
      roleCode: newRoleCode,
    };

    if (
      user.roleCode !== newRoleCode ||
      user.roleLevel !== levelDoc.levelNumber ||
      String(user.roleGrade || '').toLowerCase() !== gradeCode
    ) {
      userBulkOps.push({
        updateOne: {
          filter: { _id: user._id },
          update: { $set: updateSet },
        },
      });
      empBulkOps.push({
        updateOne: {
          filter: { companyId: cid, userId: user._id },
          update: { $set: { roleCode: newRoleCode, gradeLevel: levelDoc.levelNumber } },
        },
      });
    }
  }

  if (userBulkOps.length > 0) await User.bulkWrite(userBulkOps);
  if (empBulkOps.length > 0) await Employee.bulkWrite(empBulkOps);
  return userBulkOps.length;
}

/**
 * Sync Department rename / prefix change to Employee Master (`User.department`, `User.roleCode`,
 * `Employee.roleCode`, and `CompanyExecutiveConfig.departmentalVps[].departmentName`) within companyId.
 */
async function syncDepartmentUpdate({ companyId, departmentId, oldName, newName, oldPrefix, newPrefix }) {
  const cid = toOid(companyId);
  const scope = companyUserScope(cid);
  if (!scope) return { usersRenamed: 0, roleCodesUpdated: 0 };

  const prevName = String(oldName || '').trim();
  const nextName = String(newName || '').trim();
  const prevPrefix = String(oldPrefix || '').trim().toUpperCase();
  const nextPrefix = String(newPrefix || '').trim().toUpperCase();

  let usersRenamed = 0;
  if (prevName && nextName && prevName !== nextName) {
    const exactIgnoreCase = new RegExp(`^\\s*${escapeRegex(prevName)}\\s*$`, 'i');
    const res = await User.updateMany(
      { $and: [scope, { department: exactIgnoreCase }] },
      { $set: { department: nextName } }
    );
    usersRenamed = res.modifiedCount || 0;

    // Keep Office Setup Departmental VP mapping synced with the renamed department
    try {
      const execDoc = await CompanyExecutiveConfig.findOne({ companyId: cid });
      if (execDoc && Array.isArray(execDoc.departmentalVps) && execDoc.departmentalVps.length > 0) {
        let changed = false;
        execDoc.departmentalVps.forEach((row) => {
          const matchById = departmentId && row.departmentId && String(row.departmentId) === String(departmentId);
          const matchByName = String(row.departmentName || '').trim().toLowerCase() === prevName.toLowerCase();
          if ((matchById || matchByName) && row.departmentName !== nextName) {
            row.departmentName = nextName;
            changed = true;
          }
        });
        if (changed) {
          execDoc.markModified('departmentalVps');
          await execDoc.save();
        }
      }
    } catch (_) {
      // Non-fatal
    }
  }

  let roleCodesUpdated = 0;
  if ((prevPrefix !== nextPrefix || prevName !== nextName) && nextName) {
    const deptRegex = new RegExp(`^\\s*${escapeRegex(nextName)}\\s*$`, 'i');
    roleCodesUpdated = await regenerateEmployeeRoleCodes(cid, { department: deptRegex });
  }

  return { usersRenamed, roleCodesUpdated };
}

/**
 * Sync Designation rename to Employee Master (`User.designation`) strictly within companyId.
 */
async function syncDesignationUpdate({ companyId, oldName, newName }) {
  const cid = toOid(companyId);
  const scope = companyUserScope(cid);
  if (!scope) return { usersRenamed: 0 };

  const prevName = String(oldName || '').trim();
  const nextName = String(newName || '').trim();
  if (!prevName || !nextName || prevName === nextName) return { usersRenamed: 0 };

  const exactIgnoreCase = new RegExp(`^\\s*${escapeRegex(prevName)}\\s*$`, 'i');
  const res = await User.updateMany(
    { $and: [scope, { designation: exactIgnoreCase }] },
    { $set: { designation: nextName } }
  );
  return { usersRenamed: res.modifiedCount || 0 };
}

/**
 * Sync Working Place / Location rename to any cached `User.branch` string strictly within companyId.
 * (`User.workingPlace` is an ObjectId ref to Location and updates automatically on populate.)
 */
async function syncLocationUpdate({ companyId, oldName, newName }) {
  const cid = toOid(companyId);
  const scope = companyUserScope(cid);
  if (!scope) return { branchesRenamed: 0 };

  const prevName = String(oldName || '').trim();
  const nextName = String(newName || '').trim();
  if (!prevName || !nextName || prevName === nextName) return { branchesRenamed: 0 };

  const exactIgnoreCase = new RegExp(`^\\s*${escapeRegex(prevName)}\\s*$`, 'i');
  const res = await User.updateMany(
    { $and: [scope, { branch: exactIgnoreCase }] },
    { $set: { branch: nextName } }
  );
  return { branchesRenamed: res.modifiedCount || 0 };
}

/**
 * Sync Level updates (category / prefix / usesDepartmentPrefix / levelNumber) to Employee Master
 * (`User.roleLevel`, `User.roleCode`, `Employee.roleCode`, `Employee.gradeLevel`) within companyId.
 */
async function syncLevelUpdate({ companyId, level }) {
  const cid = toOid(companyId);
  if (!cid || !level?._id) return { roleCodesUpdated: 0 };
  const roleCodesUpdated = await regenerateEmployeeRoleCodes(cid, { levelRef: level._id });
  return { roleCodesUpdated };
}

/**
 * Sync Grade code updates to Employee Master (`User.roleGrade`, `User.roleCode`, `Employee.roleCode`)
 * strictly within companyId.
 */
async function syncGradeUpdate({ companyId, grade, oldCode }) {
  const cid = toOid(companyId);
  const scope = companyUserScope(cid);
  if (!scope || !grade?._id) return { usersUpdated: 0, roleCodesUpdated: 0 };

  const prevCode = String(oldCode || '').trim().toLowerCase();
  const nextCode = String(grade.code || '').trim().toLowerCase();
  if (!nextCode || prevCode === nextCode) return { usersUpdated: 0, roleCodesUpdated: 0 };

  const res1 = await User.updateMany(
    { $and: [scope, { gradeRef: grade._id }] },
    { $set: { roleGrade: nextCode } }
  );
  let legacyCount = 0;
  if (prevCode) {
    const res2 = await User.updateMany(
      { $and: [scope, { gradeRef: null, roleGrade: prevCode }] },
      { $set: { roleGrade: nextCode } }
    );
    legacyCount = res2.modifiedCount || 0;
  }

  const roleCodesUpdated = await regenerateEmployeeRoleCodes(cid, {
    $or: [{ gradeRef: grade._id }, { roleGrade: nextCode }],
  });

  return { usersUpdated: (res1.modifiedCount || 0) + legacyCount, roleCodesUpdated };
}

/**
 * Sync Responsibility code changes and/or assignedEmployees changes to Employee Master
 * (`User.responsibilities` & `User.responsibilityCodes`) strictly within companyId.
 */
async function syncResponsibilityUpdate({ companyId, responsibility, oldCode, syncAssignments = false }) {
  const cid = toOid(companyId);
  const scope = companyUserScope(cid);
  if (!scope || !responsibility?._id) return { usersUpdated: 0 };

  const prevCode = String(oldCode || '').trim().toUpperCase();
  const nextCode = String(responsibility.code || '').trim().toUpperCase();
  let usersUpdated = 0;

  if (prevCode && nextCode && prevCode !== nextCode) {
    const affected = await User.find({
      $and: [scope, { $or: [{ responsibilityCodes: prevCode }, { responsibilities: responsibility._id }] }],
    }).select('_id responsibilityCodes');

    const ops = affected.map((u) => {
      const nextCodes = Array.from(new Set(
        (u.responsibilityCodes || []).map((c) => (String(c).toUpperCase() === prevCode ? nextCode : c))
      ));
      if (!nextCodes.includes(nextCode)) nextCodes.push(nextCode);
      return {
        updateOne: {
          filter: { _id: u._id },
          update: { $set: { responsibilityCodes: nextCodes } },
        },
      };
    });
    if (ops.length > 0) {
      await User.bulkWrite(ops);
      usersUpdated += ops.length;
    }
  }

  if (syncAssignments && nextCode) {
    const assignedIds = (Array.isArray(responsibility.assignedEmployees) ? responsibility.assignedEmployees : [])
      .map((e) => toOid(e))
      .filter(Boolean);

    // Add responsibility & code to assigned employees in this company
    if (assignedIds.length > 0) {
      const addRes = await User.updateMany(
        { $and: [scope, { _id: { $in: assignedIds } }] },
        { $addToSet: { responsibilities: responsibility._id, responsibilityCodes: nextCode } }
      );
      usersUpdated += addRes.modifiedCount || 0;
    }

    // Remove responsibility & code from unassigned employees in this company who previously held this responsibility
    const pullFilter = assignedIds.length > 0
      ? { $and: [scope, { responsibilities: responsibility._id }, { _id: { $nin: assignedIds } }] }
      : { $and: [scope, { responsibilities: responsibility._id }] };
    const pullCodes = prevCode && prevCode !== nextCode ? [prevCode, nextCode] : [nextCode];
    const remRes = await User.updateMany(
      pullFilter,
      { $pull: { responsibilities: responsibility._id, responsibilityCodes: { $in: pullCodes } } }
    );
    usersUpdated += remRes.modifiedCount || 0;
  }

  return { usersUpdated };
}

/**
 * Sync Office Settings orgCode changes to Employee Master (`User.roleCode`, `Employee.roleCode`)
 * strictly within companyId.
 */
async function syncOrgCodeUpdate({ companyId, oldOrgCode, newOrgCode }) {
  const cid = toOid(companyId);
  if (!cid) return { roleCodesUpdated: 0 };
  const prev = String(oldOrgCode || 'TC').trim().toUpperCase();
  const next = String(newOrgCode || 'TC').trim().toUpperCase();
  if (!next || prev === next) return { roleCodesUpdated: 0 };
  const roleCodesUpdated = await regenerateEmployeeRoleCodes(cid, {});
  return { roleCodesUpdated };
}

module.exports = {
  syncDepartmentUpdate,
  syncDesignationUpdate,
  syncLocationUpdate,
  syncLevelUpdate,
  syncGradeUpdate,
  syncResponsibilityUpdate,
  syncOrgCodeUpdate,
  regenerateEmployeeRoleCodes,
};
