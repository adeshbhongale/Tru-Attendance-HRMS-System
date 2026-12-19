import materialApi from '../api/materialApi';

const WEB_ADMIN_ROLES = new Set([
  'super_admin',
  'superadmin',
  'company_admin',
  'companyadmin',
  'hr_admin',
  'hradmin',
  'store_admin',
  'storeadmin',
  'account_admin',
  'accountadmin',
  'accounts_admin',
  'department_admin',
]);

const WEB_ADMIN_ROLE_CODES = new Set([
  'TCSA1',
  'TCCA1',
  'TCSTR1',
  'TCACC1',
  'TCACC2',
  'TCSF2A',
  'SUPER_ADMIN',
  'COMPANY_ADMIN',
  'STORE_ADMIN',
  'HR_ADMIN',
  'ACCOUNT_ADMIN',
]);

const BOD_ROLES = new Set(['bod', 'director', 'ceo']);

const WEB_ADMIN_NAME_RE = /\b(super\s*admin|company\s*admin|hr\s*admin|store\s*admin|account\s*admin|accounts\s*admin)\b/i;
const BOD_TEXT_RE = /\bbod\b|board\s+of\s+director|\bceo\b|\bmanaging\s+director\b|\bcompany\s+director\b/i;

const getIdStr = (val) => {
  if (!val) return '';
  if (typeof val === 'object') {
    return String(val._id || val.id || val.user?._id || val.user?.id || '').trim().toLowerCase();
  }
  return String(val).trim().toLowerCase();
};

const getEmpIdStr = (val) => {
  if (!val || typeof val !== 'object') return '';
  return String(val.employeeId || val.user?.employeeId || '').trim().toLowerCase();
};

const getEmailStr = (val) => {
  if (!val || typeof val !== 'object') return '';
  return String(val.email || val.user?.email || '').trim().toLowerCase();
};

const getDeptNameStr = (val) => {
  if (!val) return '';
  if (typeof val === 'object') {
    return String(val.name || val.departmentName || '').trim().toLowerCase();
  }
  return String(val).trim().toLowerCase();
};

export const extractUsersArray = (res) => {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  if (Array.isArray(res.data)) return res.data;
  if (Array.isArray(res.employees)) return res.employees;
  if (Array.isArray(res.users)) return res.users;
  if (res.data && Array.isArray(res.data.employees)) return res.data.employees;
  if (res.data && Array.isArray(res.data.users)) return res.data.users;
  if (res.data && Array.isArray(res.data.data)) return res.data.data;
  return [];
};

/**
 * Single source of truth for users who must NEVER appear in any mobile Select/Change Handler dropdown:
 * - Store TL (configured StoreConfiguration teamLead or Stores & Dispatch TL)
 * - Company Web Admins (Store Admin, HR Admin, Account Admin, Company Admin, Super Admin)
 * - BOD / Board of Directors / CEO users
 */
export const isExcludedFromHandlerDropdown = (user, storeTeamLead = null) => {
  if (!user || typeof user !== 'object') return true;

  const uid = getIdStr(user);
  if (!uid) return true;

  const role = String(user.role || '').trim().toLowerCase();
  const normalizedRole = role.replace(/[-_ ]/g, '');
  const roleCode = String(user.roleCode || '').trim().toUpperCase();
  const scope = String(user.scope || '').trim().toUpperCase();
  const designation = String(user.designation || '').trim();
  const category = String(user.category || user.effectiveCategory || '').trim();
  const fullName = String(user.fullName || user.name || '').trim();
  const deptName = getDeptNameStr(user.department);

  // 1. Super Admin & Company Web Admins (Store, HR, Account, Company, Super Admin)
  if (
    user.isSuperAdmin === true ||
    scope === 'GLOBAL' ||
    WEB_ADMIN_ROLES.has(role) ||
    WEB_ADMIN_ROLES.has(normalizedRole) ||
    WEB_ADMIN_ROLE_CODES.has(roleCode) ||
    WEB_ADMIN_NAME_RE.test(fullName)
  ) {
    return true;
  }

  // 2. Store Team Lead ONLY (include regular Store employees; exclude configured Store TL)
  const storeTlId = getIdStr(storeTeamLead);
  if (storeTlId && uid === storeTlId) {
    return true;
  }
  if (roleCode === 'TCST7A') {
    return true;
  }
  if (
    ['team_lead', 'tl', 'teamlead', 'lead'].includes(role) &&
    (deptName.includes('store') || designation.toLowerCase().includes('store'))
  ) {
    return true;
  }

  // 3. BOD (Board of Directors / CEO) users
  if (
    BOD_ROLES.has(role) ||
    roleCode.startsWith('TCDI') ||
    roleCode.includes('BOD') ||
    BOD_TEXT_RE.test(designation) ||
    BOD_TEXT_RE.test(category)
  ) {
    return true;
  }

  return false;
};

/**
 * Shared filter for ALL mobile Select Handler / Change Handler dropdowns.
 */
export const filterEligibleHandlers = (usersInput, options = {}) => {
  const list = extractUsersArray(usersInput);

  const curId = options.currentUserId ? String(options.currentUserId).trim().toLowerCase() : getIdStr(options.currentUser);
  const curEmpId = options.currentUserEmpId ? String(options.currentUserEmpId).trim().toLowerCase() : getEmpIdStr(options.currentUser);
  const curEmail = options.currentUserEmail ? String(options.currentUserEmail).trim().toLowerCase() : getEmailStr(options.currentUser);

  const reqId = options.requesterId ? String(options.requesterId).trim().toLowerCase() : getIdStr(options.requester);
  const reqEmpId = options.requesterEmpId ? String(options.requesterEmpId).trim().toLowerCase() : getEmpIdStr(options.requester);
  const reqEmail = options.requesterEmail ? String(options.requesterEmail).trim().toLowerCase() : getEmailStr(options.requester);

  const hId = options.currentHandlerId ? String(options.currentHandlerId).trim().toLowerCase() : getIdStr(options.currentHandler);
  const hEmpId = options.currentHandlerEmpId ? String(options.currentHandlerEmpId).trim().toLowerCase() : getEmpIdStr(options.currentHandler);

  const storeTl = options.storeTeamLead || options.storeTeamLeadId || null;

  const seenIds = new Set();
  return list
    .filter((u) => {
      if (isExcludedFromHandlerDropdown(u, storeTl)) return false;

      const uid = getIdStr(u);
      if (seenIds.has(uid)) return false;

      const empId = getEmpIdStr(u);
      const email = getEmailStr(u);

      // Exclude Current User
      if (curId && uid === curId) return false;
      if (curEmpId && empId && empId === curEmpId) return false;
      if (curEmail && email && email === curEmail) return false;

      // Exclude Requester
      if (reqId && uid === reqId) return false;
      if (reqEmpId && empId && empId === reqEmpId) return false;
      if (reqEmail && email && email === reqEmail) return false;

      // Exclude Current Assigned Handler
      if (hId && uid === hId) return false;
      if (hEmpId && empId && empId === hEmpId) return false;

      seenIds.add(uid);
      return true;
    })
    .sort((a, b) =>
      String(a?.fullName || a?.name || '').trim().localeCompare(
        String(b?.fullName || b?.name || '').trim(),
        undefined,
        { sensitivity: 'base' }
      )
    );
};

/**
 * Shared loader that fetches company users + StoreConfiguration TL and applies filterEligibleHandlers.
 */
export const loadEligibleHandlers = async (options = {}) => {
  const [usersRes, storeRes] = await Promise.all([
    materialApi.getUsers().catch(() => []),
    options.storeTeamLead || options.storeTeamLeadId
      ? Promise.resolve(null)
      : materialApi.getStoreEmployees().catch(() => null),
  ]);

  const resolvedStoreTl =
    options.storeTeamLead ||
    options.storeTeamLeadId ||
    storeRes?.data?.teamLead ||
    storeRes?.teamLead ||
    null;

  return filterEligibleHandlers(usersRes, {
    ...options,
    storeTeamLead: resolvedStoreTl,
  });
};
