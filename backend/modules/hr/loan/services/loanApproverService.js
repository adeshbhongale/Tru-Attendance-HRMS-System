const mongoose = require('mongoose');
const User = require('../../../../models/User');
const { isCeoUser, isExcludedAdmin } = require('../../expense/services/approverService');
const { ACTIVE_USER_EXCLUDED } = require('../../expense/services/claimRules');
const { isAccounts, isHR } = require('../../expense/services/expenseAccess');

const SELECT_FIELDS = 'name fullName email employeeIdCode department designation role roleCode roleLevel departmentAdminType adminType levelRef reportsTo approver status';

const companyCond = (companyId) => {
  if (!companyId || companyId === 'ALL') return {};
  const ids = [String(companyId)];
  if (mongoose.Types.ObjectId.isValid(String(companyId))) {
    ids.push(new mongoose.Types.ObjectId(String(companyId)));
  }
  return {
    $or: [
      { companyId: { $in: ids } },
      { company: { $in: ids } },
    ],
  };
};

function isVpUser(u) {
  if (!u) return false;
  if (isCeoUser(u)) return false;
  if (isExcludedAdmin(u)) return false;
  const role = String(u.role || '').trim().toLowerCase();
  const roleCode = String(u.roleCode || '').trim().toUpperCase();
  const desig = String(u.designation || '').trim().toLowerCase();

  if (role === 'vp' || /^VP\b/i.test(roleCode)) return true;
  if (/(^|\b)vp(\b|$)|vice\s*president/i.test(desig) && !/\bavp\b|assistant\s+vice\s*president/i.test(desig)) {
    return true;
  }
  return false;
}

/**
 * Resolve the employee's respective Department VP:
 * 1. Active VP in the same company whose department matches the employee's department.
 * 2. Walk reportsTo / approver chain upward to find a VP.
 * 3. Fallback to any active VP in the company if only one / department wasn't matched.
 */
async function resolveDepartmentVp(applicantUser, companyId) {
  const applicantId = String(applicantUser?._id || '');
  const dept = String(applicantUser?.department || '').trim().toLowerCase();
  const cCond = companyCond(companyId);

  const candidates = await User.find({
    ...cCond,
    status: { $nin: ACTIVE_USER_EXCLUDED },
  })
    .select(SELECT_FIELDS)
    .populate('levelRef', 'name code category levelNumber')
    .lean();

  const vps = candidates.filter((u) => String(u._id) !== applicantId && isVpUser(u));
  if (dept) {
    const deptVp = vps.find((u) => String(u.department || '').trim().toLowerCase() === dept);
    if (deptVp) return deptVp;
  }

  // Walk reporting hierarchy upward (max 6 hops)
  const byId = new Map(candidates.map((u) => [String(u._id), u]));
  let current = byId.get(applicantId) || applicantUser;
  const visited = new Set([applicantId]);
  for (let i = 0; i < 6 && current; i += 1) {
    const nextId = String(current.approver?._id || current.approver || current.reportsTo?._id || current.reportsTo || '');
    if (!nextId || visited.has(nextId)) break;
    visited.add(nextId);
    const nextUser = byId.get(nextId);
    if (!nextUser) break;
    if (isVpUser(nextUser)) return nextUser;
    current = nextUser;
  }

  return vps[0] || null;
}

/**
 * Resolve the CEO (Minal madam) for the 2nd approval stage.
 */
async function resolveCeo(companyId) {
  const cCond = companyCond(companyId);
  const candidates = await User.find({
    ...cCond,
    status: { $nin: ACTIVE_USER_EXCLUDED },
  })
    .select(SELECT_FIELDS)
    .populate('levelRef', 'name code category levelNumber')
    .lean();

  const exactMinal = candidates.find(
    (u) => /minal\s*patil/i.test(String(u.name || u.fullName || '')) || /minal\.ceo/i.test(String(u.email || ''))
  );
  if (exactMinal) return exactMinal;

  return candidates.find((u) => isCeoUser(u)) || null;
}

/**
 * Resolve active Accounts users in the company for payment processing notifications.
 */
async function resolveAccountsUsers(companyId) {
  const cCond = companyCond(companyId);
  const candidates = await User.find({
    ...cCond,
    status: { $nin: ACTIVE_USER_EXCLUDED },
  })
    .select(SELECT_FIELDS)
    .lean();

  return candidates.filter((u) => {
    const role = String(u.role || '').trim().toLowerCase();
    const roleCode = String(u.roleCode || '').trim().toUpperCase();
    const deptAdminType = String(u.departmentAdminType || u.adminType || '').trim().toLowerCase();
    return (
      ['accounts', 'account_admin', 'accounts_admin', 'finance', 'finance_admin', 'dept:finance_admin', 'accountant'].includes(role)
      || ['TCACC1', 'TCACC2', 'ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN'].includes(roleCode)
      || ['accounts', 'account', 'finance'].includes(deptAdminType)
      || isAccounts(u)
    );
  });
}

/**
 * Resolve active HR users in the company for loan closure notifications.
 */
async function resolveHrUsers(companyId) {
  const cCond = companyCond(companyId);
  const candidates = await User.find({
    ...cCond,
    status: { $nin: ACTIVE_USER_EXCLUDED },
  })
    .select(SELECT_FIELDS)
    .lean();

  return candidates.filter((u) => {
    const role = String(u.role || '').trim().toLowerCase();
    const roleCode = String(u.roleCode || '').trim().toUpperCase();
    const deptAdminType = String(u.departmentAdminType || u.adminType || '').trim().toLowerCase();
    return (
      ['hr', 'hr_admin', 'dept:hr_admin'].includes(role)
      || ['TCHR1', 'HR_ADMIN', 'HRADMIN', 'TCSF2A', 'TCSFA'].includes(roleCode)
      || deptAdminType === 'hr'
      || isHR(u)
    );
  });
}

module.exports = {
  isVpUser,
  isCeoUser,
  resolveDepartmentVp,
  resolveCeo,
  resolveAccountsUsers,
  resolveHrUsers,
};
