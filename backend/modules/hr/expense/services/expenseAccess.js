const mongoose = require('mongoose');
const ExpenseAuditLog = require('../models/ExpenseAuditLog');
const ExpensePolicy = require('../models/ExpensePolicy');

/**
 * Shared access helpers for the expense module: role checks, trusted company
 * resolution and audit lodging. Company scope always comes from the tenant
 * middleware; only global (Super Admin) users may pick another company.
 */

const norm = (v) => String(v || '').trim().toLowerCase();

function isRole(user, targets) {
  if (!user) return false;
  const role = norm(user.role);
  const roleCode = norm(user.roleCode);
  return targets.some((t) => role === norm(t) || roleCode === norm(t));
}

const SUPER_ADMIN_ROLES = ['superadmin', 'super_admin', 'tcsa1'];
const COMPANY_ADMIN_ROLES = [
  'company_admin', 'companyadmin', 'tcca1',
  'dept:management_admin', 'management_admin'
];
const HR_ROLES = ['hr', 'hr_admin', 'dept:hr_admin', 'tcsf2a', 'tcsfa'];
const ACCOUNTS_ROLES = [
  'accounts', 'account_admin', 'accounts_admin', 'finance', 'finance_admin',
  'dept:finance_admin', 'tcacc1', 'tcacc2', 'accountant'
];

// Executive / hierarchy employees (VP, CEO, BOD, etc.) are stored with `role: "admin"`
// alongside an employee `roleLevel` / structured `roleCode` (e.g. TCSS3A, TCAC3A, TCDR2A).
// They must NEVER be treated as Company Admin (which grants Admin Override & self-approval).
const isExecutiveOrHierarchyEmployee = (u) => {
  if (!u) return false;
  const rc = String(u.roleCode || '').trim().toUpperCase();
  if (['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'COMPANYADMIN', 'SUPER_ADMIN', 'SUPERADMIN', 'APEXCA1'].includes(rc)) {
    return false;
  }
  if (/^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(rc)) return true;
  if (Number.isFinite(Number(u.roleLevel)) && Number(u.roleLevel) >= 1) return true;
  if (u.levelRef) return true;
  if (isManagementUser(u)) return true;
  const desig = norm(u.designation);
  if (desig === 'management' || /\b(director|bod|board of directors)\b/i.test(desig)) return true;
  return false;
};

const isSuperAdmin = (u) => !!u && (u.scope === 'GLOBAL' || isRole(u, SUPER_ADMIN_ROLES));
const isCompanyAdmin = (u) => isSuperAdmin(u) || isRole(u, COMPANY_ADMIN_ROLES) ||
  (norm(u?.role) === 'admin' && !isExecutiveOrHierarchyEmployee(u)) ||
  (norm(u?.role) === 'department_admin' && ['management', ''].includes(norm(u?.departmentAdminType || u?.adminType)));
const isHR = (u) => isCompanyAdmin(u) || isRole(u, HR_ROLES) ||
  (norm(u?.role) === 'department_admin' && ['hr'].includes(norm(u?.departmentAdminType || u?.adminType)));
const isAccounts = (u) => isCompanyAdmin(u) || isRole(u, ACCOUNTS_ROLES) ||
  (norm(u?.role) === 'department_admin' && ['accounts', 'finance'].includes(norm(u?.departmentAdminType || u?.adminType)));
const isStaff = (u) => isHR(u) || isAccounts(u);
// Approval-bypass executive check: ONLY CEO and Departmental VP / Vice President
// (strictly NEVER AVP / Assistant VP, GM, Director, Admin, or any other role).
const isManagementUser = (u) => {
  if (!u) return false;
  const role = norm(u?.role);
  const roleCode = String(u?.roleCode || '').trim().toUpperCase();
  const desig = norm(u?.designation);
  const levelName = norm(u?.levelRef?.name || u?.levelName);
  const levelCode = String(u?.levelRef?.code || u?.levelCode || '').trim().toUpperCase();

  // Strictly exclude AVP / Assistant VP / Associate VP (below VP)
  const isAvp =
    role === 'avp' ||
    /^AVP\b/i.test(roleCode) ||
    /(^|[\s_\-/])(avp|assistant[\s_\-]*vice[\s_\-]*president|associate[\s_\-]*vice[\s_\-]*president|asst\.?[\s_\-]*vp|asst\.?[\s_\-]*vice[\s_\-]*president)($|[\s_\-/])/i.test(desig) ||
    /(^|[\s_\-/])(avp|assistant[\s_\-]*vice[\s_\-]*president|associate[\s_\-]*vice[\s_\-]*president)($|[\s_\-/])/i.test(levelName) ||
    /^AVP\b/i.test(levelCode);
  if (isAvp) return false;

  // CEO
  if (role === 'ceo' || roleCode === 'CEO' || /^CEO[\s_\-\d]/i.test(roleCode)) return true;
  if (/(^|[\s_\-/])(ceo|chief[\s_\-]*executive[\s_\-]*officer)($|[\s_\-/])/i.test(desig)) return true;
  if (/(^|[\s_\-/])ceo($|[\s_\-/])/i.test(levelName) || levelCode === 'CEO') return true;

  // VP / Vice President (Departmental VP)
  if (role === 'vp' || role === 'vice_president' || roleCode === 'VP' || /^VP[\s_\-\d]/i.test(roleCode)) return true;
  if (/(^|[\s_\-/])(vp|vice[\s_\-]*president)($|[\s_\-/])/i.test(desig)) return true;
  if (/(^|[\s_\-/])(vp|vice[\s_\-]*president)($|[\s_\-/])/i.test(levelName) || levelCode === 'VP') return true;

  return false;
};
// Expense masters / policy configuration
const canConfigure = (u) => isHR(u);

const userId = (req) => String(req.user?._id || req.user?.id || '');

/**
 * Trusted company for the request.
 * allowAll: Super Admin may request `x-company-id: ALL` for cross-company queues.
 */
function resolveCompanyId(req, { allowAll = false } = {}) {
  if (isSuperAdmin(req.user)) {
    const requested = req.headers?.['x-company-id'] || req.query?.companyId || req.body?.companyId;
    if (allowAll && (!requested || norm(requested) === 'all') && !req.tenant?.companyId) return 'ALL';
    if (allowAll && norm(requested) === 'all') return 'ALL';
    if (requested && norm(requested) !== 'all') return String(requested);
  }
  let companyId = req.tenant?.companyId || req.companyId || null;
  if (!companyId && !isSuperAdmin(req.user)) companyId = req.user?.companyId || req.user?.company || null;
  if (companyId && typeof companyId === 'object' && companyId._id) companyId = companyId._id;
  if (companyId && norm(companyId) === 'all') return allowAll && isSuperAdmin(req.user) ? 'ALL' : null;
  return companyId ? String(companyId) : null;
}

const sameCompany = (claim, companyId) => {
  const claimComp = claim?.companyId?._id || claim?.companyId || claim?.company?._id || claim?.company;
  return companyId === 'ALL' || !companyId || !claimComp || String(claimComp) === String(companyId);
};

function isOnClaim(claim, uid) {
  const id = String(uid);
  return (claim.employeeClaims || []).some((ec) => {
    const empId = ec.employee?.employeeId?._id || ec.employee?.employeeId || ec.claimedBy?._id || ec.claimedBy;
    return String(empId) === id;
  });
}

const isCreator = (claim, uid) => {
  const sub = claim.submittedBy?._id || claim.submittedBy;
  return !!sub && !!uid && String(sub) === String(uid);
};

const isAssignedApprover = (claim, uid) => {
  if (!uid) return false;
  const uidStr = String(uid);
  const a = claim?.managerApproval?.approver;
  if (a && String(a._id || a) === uidStr) return true;
  const slots = claim?.managerApproval?.approvers;
  if (Array.isArray(slots) && slots.some((s) => s?.approver && String(s.approver._id || s.approver) === uidStr)) {
    return true;
  }
  return false;
};

const isPendingManagerApprover = (claim, uid) => {
  if (!uid) return false;
  const uidStr = String(uid);
  const slots = claim?.managerApproval?.approvers;
  if (Array.isArray(slots) && slots.length > 0) {
    return slots.some(
      (s) => s?.approver && String(s.approver._id || s.approver) === uidStr && String(s.status || 'PENDING').toUpperCase() === 'PENDING'
    );
  }
  const a = claim?.managerApproval?.approver;
  return !!a && String(a._id || a) === uidStr && String(claim?.managerApproval?.status || '').toUpperCase() === 'PENDING';
};

const isDecidedManagerApprover = (claim, uid) => {
  if (!uid) return false;
  const uidStr = String(uid);
  const slots = claim?.managerApproval?.approvers;
  if (Array.isArray(slots) && slots.length > 0) {
    const mySlots = slots.filter((s) => s?.approver && String(s.approver._id || s.approver) === uidStr);
    if (mySlots.length === 0) return false;
    return mySlots.every((s) => String(s.status || 'PENDING').toUpperCase() !== 'PENDING');
  }
  return false;
};

// CFO / Finance Head assigned for the 2nd approval (Full Payment / Stock Purchase).
const isFinanceApprover = (claim, uid) => {
  const a = claim?.financeApproval?.approver;
  return !!a && !!uid && String(a._id || a) === String(uid);
};

// Waiting for the 2nd approval (CFO / Finance Head): the 1st approval is already done.
const isFinanceStage = (claim) =>
  String(claim?.status || '').toUpperCase() === 'APPROVAL_PENDING'
  && String(claim?.financeApproval?.status || '').toUpperCase() === 'PENDING';

// The approver who decides the claim at its current approval stage.
const isCurrentStageApprover = (claim, uid) => (isFinanceStage(claim) ? isFinanceApprover(claim, uid) : isPendingManagerApprover(claim, uid));

// ─── Business status: DRAFT | PENDING | PAID | REJECTED ─────────────────────
// New claims only use DRAFT / APPROVAL_PENDING / SUBMITTED / PAID / REJECTED. Legacy statuses from the
// old approval + disbursement workflow are mapped so historical data reads correctly
// even before scripts/migrate_expense_paid_rejected.js has been run.
// Approved-but-unpaid legacy claims are PENDING (never treated as paid).
const DRAFT_STATUSES = ['DRAFT', 'RETURNED'];
// Accounts Step 1 pending statuses (awaiting Accounts Admin approval).
const ACCOUNTS_APPROVAL_PENDING_STATUSES = ['SUBMITTED', 'PENDING', 'HR_PENDING', 'FULL_PAYMENT_PENDING', 'ACCOUNTS_PENDING'];
// Accounts Step 2 pending statuses (approved by Accounts Admin, awaiting payment).
const ACCOUNTS_APPROVED_STATUSES = ['ACCOUNTS_APPROVED', 'APPROVED'];
// Accounts-actionable pending statuses (Accounts Pending queue / Mark Paid / Reject).
const PENDING_STATUSES = [...ACCOUNTS_APPROVAL_PENDING_STATUSES, ...ACCOUNTS_APPROVED_STATUSES];
// Waiting for the selected Management user / Reporting Manager / CFO; never visible to Accounts.
const APPROVAL_PENDING_STATUSES = ['APPROVAL_PENDING'];
const PAID_STATUSES = ['PAID', 'DISBURSED', 'SETTLED'];
const REJECTED_STATUSES = ['REJECTED', 'HR_REJECTED', 'ACCOUNTS_REJECTED', 'CANCELLED'];
const STATUS_LISTS = {
  DRAFT: DRAFT_STATUSES,
  PENDING: [...PENDING_STATUSES, ...APPROVAL_PENDING_STATUSES],
  PAID: PAID_STATUSES,
  REJECTED: REJECTED_STATUSES,
};

function businessStatus(claim) {
  const s = String(claim?.status || 'DRAFT').toUpperCase();
  return Object.keys(STATUS_LISTS).find((k) => STATUS_LISTS[k].includes(s)) || 'DRAFT';
}

const isAwaitingApproval = (claim) => APPROVAL_PENDING_STATUSES.includes(String(claim?.status || '').toUpperCase());

const isAccountsApproved = (claim) =>
  String(claim?.status || '').toUpperCase() === 'ACCOUNTS_APPROVED' ||
  String(claim?.paymentStatus || '').toUpperCase() === 'AWAITING_DISBURSEMENT';

/**
 * True once the 1st applicable approval on the claim has been approved:
 * - Reporting Manager (1st approval) approved (managerApproval.status === 'APPROVED' with kind !== 'NONE',
 *   or claim has advanced to CFO 2nd approval), OR
 * - Accounts Admin (Step 1) approved (for claims routed directly to Accounts or after manager approval).
 */
function isFirstApprovalApproved(claim) {
  if (!claim) return false;
  if (isAccountsApproved(claim)) return true;
  if (String(claim?.status || '').toUpperCase() === 'APPROVED') return true;
  if (String(claim?.accountsApproval?.status || '').toUpperCase() === 'APPROVED') return true;
  const faStatus = String(claim?.financeApproval?.status || '').toUpperCase();
  if (faStatus === 'PENDING' || faStatus === 'APPROVED') return true;
  const maStatus = String(claim?.managerApproval?.status || '').toUpperCase();
  const maKind = String(claim?.managerApproval?.kind || 'NONE').toUpperCase();
  const isMgmtAutoSkip =
    maKind === 'NONE' &&
    String(claim?.managerApproval?.remarks || '').toLowerCase().includes('not applicable for management');
  if (maStatus === 'APPROVED' && !isMgmtAutoSkip && (maKind !== 'NONE' || !!claim?.managerApproval?.decidedAt || !!claim?.managerApproval?.approver)) {
    return true;
  }
  if (Array.isArray(claim?.managerApproval?.approvers) && claim.managerApproval.approvers.some((s) => String(s?.status || '').toUpperCase() === 'APPROVED')) {
    return true;
  }
  if (String(claim?.fullPayment?.status || '').toUpperCase() === 'APPROVED' && !isManagementUser(claim?.submittedBy)) {
    return true;
  }
  return false;
}

/** True only once the claim has cleared both Reporting Manager and CFO / Finance Head approvals (when required). */
function hasReachedAccounts(claim) {
  if (!claim) return false;
  const st = String(claim.status || '').toUpperCase();
  if (DRAFT_STATUSES.includes(st) || APPROVAL_PENDING_STATUSES.includes(st)) return false;
  const maStatus = String(claim.managerApproval?.status || '').toUpperCase();
  const faStatus = String(claim.financeApproval?.status || '').toUpperCase();
  if (maStatus === 'REJECTED' || faStatus === 'REJECTED') return false;
  return true;
}

/** View rules: drafts only for creator; otherwise creator, tagged employees, assigned approver, staff of same company. */
function canViewClaim(req, claim) {
  if (!sameCompany(claim, resolveCompanyId(req, { allowAll: true }))) return false;
  const uid = userId(req);
  if (claim.deletedByUser && !isStaff(req.user) && !isAssignedApprover(claim, uid) && !isFinanceApprover(claim, uid)) {
    return false;
  }
  if (isCreator(claim, uid)) return true;
  if (businessStatus(claim) === 'DRAFT') return false;
  if (isOnClaim(claim, uid)) return true;
  if (isAssignedApprover(claim, uid)) return true;
  if (isFinanceApprover(claim, uid)) return true;
  if (isAccounts(req.user) && !isCompanyAdmin(req.user) && !isHR(req.user)) {
    return hasReachedAccounts(claim);
  }
  return isStaff(req.user);
}

const isLocked = (claim) => !!claim.lockedAt || businessStatus(claim) === 'PAID';

/**
 * Resolve per-company `claimRules.accountsApprovalRequired` flag (default true).
 * Accepts an array of claims or companyId values and executes at most one DB query.
 */
async function getAccountsApprovalRequiredMap(items = []) {
  const map = new Map();
  const ids = [...new Set(
    (Array.isArray(items) ? items : [items])
      .map((it) => {
        if (!it) return null;
        if (typeof it === 'string') return it;
        const cid = it.companyId?._id || it.companyId || it.company?._id || it.company || it._id || it;
        return cid ? String(cid) : null;
      })
      .filter((id) => id && id !== 'ALL' && /^[0-9a-fA-F]{24}$/.test(id))
  )];
  if (!ids.length) return map;
  try {
    const policies = await ExpensePolicy.find({ companyId: { $in: ids } })
      .select('companyId status effectiveFrom createdAt claimRules.accountsApprovalRequired')
      .sort({ status: 1, effectiveFrom: -1, createdAt: -1 })
      .lean();
    // Prefer active policy per company; fallback to latest policy
    for (const p of policies) {
      const cid = String(p.companyId);
      const isActive = p.status === 'active';
      if (!map.has(cid) || isActive) {
        if (map.has(cid) && map.get(cid).active && !isActive) continue;
        map.set(cid, {
          active: isActive,
          required: p.claimRules?.accountsApprovalRequired !== false,
        });
      }
    }
    const out = new Map();
    for (const [cid, v] of map.entries()) out.set(cid, v.required);
    return out;
  } catch {
    return new Map();
  }
}

async function isAccountsApprovalRequired(companyId) {
  if (!companyId || String(companyId) === 'ALL') return true;
  const map = await getAccountsApprovalRequiredMap([companyId]);
  const cid = String(companyId?._id || companyId);
  return map.has(cid) ? map.get(cid) : true;
}

const isAccountsConfirmed = (claim) =>
  Boolean(claim?.accountsConfirmation?.confirmed) && businessStatus(claim) === 'PENDING';

const isAccountsConfirmationReverted = (claim) =>
  !isAccountsConfirmed(claim) &&
  businessStatus(claim) === 'PENDING' &&
  Boolean(claim?.accountsConfirmation?.revertedAt);

/** What the current user may do with this claim (enforced again in each endpoint). */
function claimPermissions(req, claim, options = {}) {
  const uid = userId(req);
  const creator = isCreator(claim, uid);
  const involved = creator || isOnClaim(claim, uid);
  const superAdmin = isSuperAdmin(req.user);
  const companyAdmin = isCompanyAdmin(req.user);
  const companyOk = sameCompany(claim, resolveCompanyId(req, { allowAll: true }));
  const bs = businessStatus(claim);
  const notSelf = !involved || superAdmin || companyAdmin;
  const awaitingApproval = isAwaitingApproval(claim);
  const accountsApproved = isAccountsApproved(claim);
  const accountsConfirmed = isAccountsConfirmed(claim);
  const accountsConfirmationReverted = isAccountsConfirmationReverted(claim);
  const accountsApprovalRequired = options.accountsApprovalRequired !== false;
  const firstApprovalDone = bs === 'PENDING' && isFirstApprovalApproved(claim);
  const reachedAccounts = hasReachedAccounts(claim);
  // Accounts only acts once the claim has cleared the approval stage (Reporting Manager & CFO), OR admin override.
  const accountsStage = bs === 'PENDING' && ((reachedAccounts && !awaitingApproval) || superAdmin || companyAdmin);
  const alreadyDecidedMySlot = !isFinanceStage(claim) && isDecidedManagerApprover(claim, uid);
  // Strict approval guard: creator / tagged employees can NEVER self-approve, and an assigned
  // co-approver who already approved their slot can NEVER approve a 2nd time to override other VPs.
  const approverCanDecide = awaitingApproval && companyOk && !involved && !alreadyDecidedMySlot && (isCurrentStageApprover(claim, uid) || superAdmin || companyAdmin);
  const hiddenForUser = !!claim.deletedByUser;
  // Employees can edit submitted/draft/rejected claims until RM / Dept. VP / Accounts approves OR Accounts Admin confirms for payment.
  // If Accounts Admin explicitly reverts payment confirmation on a confirmed claim, the employee can edit that claim again.
  // Employees can delete DRAFT claims at any time, and REJECTED claims (never submitted/pending claims until rejected).
  const creatorCanModify = creator && !hiddenForUser && ['DRAFT', 'PENDING', 'REJECTED'].includes(bs)
    && !isLocked(claim) && !accountsConfirmed
    && (accountsConfirmationReverted || (!accountsApproved && !firstApprovalDone));
  const creatorCanDelete = creator && !hiddenForUser && ['DRAFT', 'REJECTED'].includes(bs) && !isLocked(claim);
  const draftDateExpired = bs === 'DRAFT' && Boolean(options.draftDateExpired);
  const draftDateExpiredMessage = draftDateExpired ? String(options.draftDateExpiredMessage || '') : '';
  return {
    businessStatus: bs,
    awaitingApproval,
    isAccountsApproved: accountsApproved,
    isAccountsConfirmed: accountsConfirmed,
    isAccountsConfirmationReverted: accountsConfirmationReverted,
    accountsApprovalRequired,
    isFirstApprovalApproved: firstApprovalDone,
    draftDateExpired,
    ...(draftDateExpiredMessage ? { draftDateExpiredMessage } : {}),
    // MANAGER = 1st approval (Reporting Manager), FINANCE = 2nd approval (CFO / Finance Head)
    approvalStage: awaitingApproval ? (isFinanceStage(claim) ? 'FINANCE' : 'MANAGER') : null,
    // Employees can only edit before approval / Accounts confirmation; delete is allowed ONLY once REJECTED.
    canEdit: creatorCanModify,
    canSubmit: creatorCanModify && !draftDateExpired,
    canDelete: creatorCanDelete || (bs === 'REJECTED' && companyAdmin && companyOk),
    // Accounts Admin payment confirmation lock & revert (revert strictly works ONLY on confirmed pending claims):
    canAccountsConfirm: isAccounts(req.user) && companyOk && accountsStage && !accountsConfirmed && notSelf,
    canAccountsUnconfirm: isAccounts(req.user) && companyOk && accountsStage && accountsConfirmed && notSelf,
    // 2-step Accounts Admin workflow (or direct Mark Paid when Super Admin disables Accounts Approval):
    // Step 1: Accounts Admin approves or rejects the claim (SUBMITTED -> ACCOUNTS_APPROVED | REJECTED).
    // Step 2: After Accounts approval (ACCOUNTS_APPROVED) — or directly from SUBMITTED when accountsApprovalRequired is OFF —
    //         Accounts Admin marks Paid with payment date.
    //         After Accounts approval, Reject is ONLY allowed for Super Admin (never Accounts Admin or Company Admin).
    canAccountsApprove: accountsApprovalRequired && isAccounts(req.user) && companyOk && accountsStage && !accountsApproved && notSelf,
    canMarkPaid: isAccounts(req.user) && companyOk && accountsStage && (accountsApproved || !accountsApprovalRequired) && notSelf,
    canReject: companyOk && accountsStage && notSelf && (accountsApproved ? superAdmin : (isAccounts(req.user) || isHR(req.user))),
    // Approval stage: only the employee-selected approver decides (Super Admin and Company Admin can also decide).
    canApprove: approverCanDecide,
    canRejectApproval: approverCanDecide,
    // Audited correction: Rejected -> Pending. Paid claims are never reopened.
    canReopen: companyAdmin && companyOk && bs === 'REJECTED' && notSelf,
  };
}

/**
 * Mongo conditions limiting expense reports to the caller's access scope.
 * Staff (HR / Accounts / Admins) -> their company (Super Admin may pick ALL).
 * Store Admin -> blocked. Everyone else -> claims they submitted or are tagged on.
 * Returns { blocked: true } or { conditions: [...] }.
 */
function reportScope(req) {
  if (isRole(req.user, ['store_admin', 'store', 'store_manager', 'tcstr1', 'tcst7a']) && !isCompanyAdmin(req.user)) {
    return { blocked: true };
  }
  const companyId = resolveCompanyId(req, { allowAll: true });
  const conditions = [];
  if (companyId && companyId !== 'ALL') conditions.push({ companyId: new (require('mongoose').Types.ObjectId)(companyId) });
  if (isAccounts(req.user) && !isCompanyAdmin(req.user) && !isHR(req.user)) {
    // Accounts Admin only sees claims after Reporting Manager and CFO / Finance Head have approved them
    conditions.push({
      status: { $nin: [...DRAFT_STATUSES, ...APPROVAL_PENDING_STATUSES] },
      'managerApproval.status': { $nin: ['PENDING', 'REJECTED'] },
      'financeApproval.status': { $nin: ['PENDING', 'REJECTED'] },
    });
  } else if (isStaff(req.user)) {
    conditions.push({
      'managerApproval.status': { $ne: 'PENDING' },
      'financeApproval.status': { $ne: 'PENDING' },
    });
  } else {
    const uid = new (require('mongoose').Types.ObjectId)(userId(req));
    // In reports, do not show tagged claims for tagged employees: only claims they submitted
    conditions.push({ submittedBy: uid, deletedByUser: { $ne: true } });
  }
  return { conditions };
}

const AUDIT_FIELDS = [
  'status', 'paymentStatus', 'grandRequested', 'grandAllowed', 'grandExcess', 'payableAmount',
  'paidAmount', 'claimType', 'claimDate', 'fromDate', 'toDate',
];

/** Small before/after snapshot so audit entries stay compact. */
function snapshot(claim) {
  if (!claim) return undefined;
  const out = {};
  AUDIT_FIELDS.forEach((f) => { if (claim[f] !== undefined) out[f] = claim[f]; });
  if (claim.fullPayment) {
    out.fullPayment = { requested: claim.fullPayment.requested, status: claim.fullPayment.status, approvedAmount: claim.fullPayment.approvedAmount };
  }
  if (claim.managerApproval && claim.managerApproval.kind && claim.managerApproval.kind !== 'NONE') {
    out.managerApproval = {
      kind: claim.managerApproval.kind,
      approver: claim.managerApproval.approver,
      status: claim.managerApproval.status,
    };
  }
  if (claim.financeApproval && claim.financeApproval.status && claim.financeApproval.status !== 'NOT_REQUIRED') {
    out.financeApproval = {
      approver: claim.financeApproval.approver,
      status: claim.financeApproval.status,
    };
  }
  if (claim.accountsApproval && claim.accountsApproval.status && claim.accountsApproval.status !== 'NOT_REQUIRED') {
    out.accountsApproval = {
      approvedBy: claim.accountsApproval.approvedBy,
      status: claim.accountsApproval.status,
    };
  }
  return out;
}

async function audit({ req, action, claim, description, before, after, metadata, entity = 'ExpenseClaim', entityId }) {
  try {
    const cid = claim?.companyId || resolveCompanyId(req);
    await ExpenseAuditLog.create({
      companyId: cid && cid !== 'ALL' ? cid : null,
      company: cid && cid !== 'ALL' ? cid : null,
      action,
      entity,
      entityId: entityId || (claim?._id ? String(claim._id) : ''),
      claimNumber: claim?.claimNumber || '',
      user: req.user?._id || req.user?.id || null,
      userName: req.user?.name || '',
      description: description || action,
      before,
      after,
      metadata: metadata || {},
    });
  } catch (err) { /* audit must never break the flow */ }
}

const escapeRegex = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function parseFilterDateRange(dateFrom, dateTo) {
  const parseYmd = (raw, endOfDay = false) => {
    const s = String(raw || '').trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const d = Number(m[3]);
    return endOfDay
      ? new Date(Date.UTC(y, mo, d, 23, 59, 59, 999))
      : new Date(Date.UTC(y, mo, d, 0, 0, 0, 0));
  };
  return { fromD: parseYmd(dateFrom, false), toDEnd: parseYmd(dateTo, true) };
}

/**
 * Shared MongoDB filter builder for Pending Approvals tabs (All, Expense Claims,
 * Approved • Payment Pending, Reporting Manager Pending, Expense History).
 * Guarantees every filtered query returns a full 15-item page directly from MongoDB.
 */
async function buildPendingClaimFilters(
  query = {},
  { companyId = null, includeDate = true, includeStatusFilter = true, includeRmSearch = false } = {}
) {
  const conditions = [];
  const UserModel = mongoose.models.User || require('../../../../models/User');
  const hasCompany = Boolean(companyId && companyId !== 'ALL' && mongoose.Types.ObjectId.isValid(String(companyId)));

  const empStr = String(query.employee || '').trim();
  const searchStr = String(query.search || '').trim();

  const findUserIds = async (text) => {
    if (!text) return [];
    const rx = new RegExp(escapeRegex(text), 'i');
    const uFilter = { $or: [{ name: rx }, { fullName: rx }, { employeeIdCode: rx }] };
    if (hasCompany) uFilter.companyId = companyId;
    const rows = await UserModel.find(uFilter).select('_id').limit(200).lean();
    return rows.map((u) => u._id);
  };

  const [empUserIds, searchUserIds] = await Promise.all([
    empStr && empStr.toUpperCase() !== 'ALL' ? findUserIds(empStr) : Promise.resolve([]),
    searchStr ? findUserIds(searchStr) : Promise.resolve([]),
  ]);

  if (empStr && empStr.toUpperCase() !== 'ALL') {
    const rx = { $regex: escapeRegex(empStr), $options: 'i' };
    conditions.push({
      $or: [
        { submittedByName: rx },
        { 'employeeClaims.employee.name': rx },
        ...(empUserIds.length > 0
          ? [{ submittedBy: { $in: empUserIds } }, { 'employeeClaims.employee.employeeId': { $in: empUserIds } }]
          : []),
      ],
    });
  }

  const cityStr = String(query.city || '').trim();
  if (cityStr) {
    const rx = { $regex: escapeRegex(cityStr), $options: 'i' };
    conditions.push({
      $or: [
        { 'trip.destination': rx },
        { destinationCity: rx },
        { destination: rx },
        { city: rx },
        { location: rx },
      ],
    });
  }

  const expType = String(query.expenseType || '').trim().toUpperCase();
  if (expType && expType !== 'ALL') {
    const combineOr = [
      { claimType: { $in: ['COMBINE', 'COMBINED'] } },
      { 'entries.1': { $exists: true } },
      { 'employeeClaims.0.items.1': { $exists: true } },
      { claimMode: 'LODGING', includeFood: true },
      { claimMode: 'LODGING', 'foodEntries.0': { $exists: true } },
    ];
    if (expType === 'COMBINE' || expType === 'COMBINED') {
      conditions.push({ $or: combineOr });
    } else {
      conditions.push({
        'entries.1': { $exists: false },
        'employeeClaims.0.items.1': { $exists: false },
        claimType: { $nin: ['COMBINE', 'COMBINED'] },
        $nor: [
          { claimMode: 'LODGING', includeFood: true },
          { claimMode: 'LODGING', 'foodEntries.0': { $exists: true } },
        ],
      });
      const matchTypes = (vals) => ({
        $or: [
          { claimType: { $in: vals } },
          { 'entries.0.expenseType': { $in: vals } },
          { 'employeeClaims.0.items.0.expenseType': { $in: vals } },
        ],
      });
      if (expType === 'LODGING') {
        conditions.push({
          $or: [
            { claimMode: 'LODGING' },
            { claimType: { $in: ['LODGING', 'LODGING_EXPENSE'] } },
            { 'entries.0.expenseType': { $in: ['LODGING', 'LODGING_EXPENSE'] } },
            { 'employeeClaims.0.items.0.expenseType': { $in: ['LODGING', 'LODGING_EXPENSE'] } },
          ],
        });
      } else if (expType === 'FOOD') {
        conditions.push(matchTypes(['FOOD', 'FOOD_DA', 'FOOD_EXPENSE']));
      } else if (expType === 'TRAVEL') {
        conditions.push(matchTypes(['TRAVEL', 'TRAVEL_EXPENSE']));
      } else if (expType === 'CONVEYANCE') {
        conditions.push(matchTypes(['CONVEYANCE', 'LOCAL_CONVEYANCE', 'LOCAL_TRAVEL', 'LOCAL']));
      } else if (expType === 'STOCK_PURCHASE') {
        conditions.push({
          $or: [
            { claimType: 'STOCK_PURCHASE' },
            { 'entries.0.expenseType': 'STOCK_PURCHASE' },
            { 'employeeClaims.0.items.0.expenseType': 'STOCK_PURCHASE' },
            { otherSubType: { $in: ['PURCHASE', 'STOCK_PURCHASE'] } },
            { 'entries.0.otherSubType': { $in: ['PURCHASE', 'STOCK_PURCHASE'] } },
            { 'entries.0.subType': { $in: ['PURCHASE', 'STOCK_PURCHASE'] } },
          ],
        });
      } else if (expType === 'OTHER') {
        conditions.push({
          ...matchTypes(['OTHER', 'OTHER_EXPENSE']),
          otherSubType: { $nin: ['PURCHASE', 'STOCK_PURCHASE'] },
          'entries.0.otherSubType': { $nin: ['PURCHASE', 'STOCK_PURCHASE'] },
          'entries.0.subType': { $nin: ['PURCHASE', 'STOCK_PURCHASE'] },
        });
      } else {
        conditions.push(matchTypes([expType]));
      }
    }
  }

  const visitType = String(query.visitType || '').trim().toUpperCase();
  if (visitType === 'VISIT' || visitType === 'NO_VISIT') {
    conditions.push({
      claimMode: { $ne: 'LODGING' },
      claimType: { $nin: ['LODGING', 'LODGING_EXPENSE'] },
    });
    const visitOr = [
      { isVisit: true },
      { visitType: /^VISIT$/i },
      { 'serviceReports.0': { $exists: true } },
      { 'entries.isVisit': true },
      { 'entries.visitType': /^VISIT$/i },
      { 'employeeClaims.items.isVisit': true },
      { 'employeeClaims.items.visitType': /^VISIT$/i },
    ];
    conditions.push(visitType === 'VISIT' ? { $or: visitOr } : { $nor: visitOr });
  }

  if (includeStatusFilter) {
    const stFilter = String(query.statusFilter || '').trim().toUpperCase();
    if (stFilter === 'PENDING_APPROVAL') {
      conditions.push({ status: { $in: ACCOUNTS_APPROVAL_PENDING_STATUSES } });
    } else if (stFilter === 'ACCOUNTS_APPROVED') {
      conditions.push({ status: { $in: ACCOUNTS_APPROVED_STATUSES } });
    } else if (stFilter === 'CONFIRMED') {
      conditions.push({ 'accountsConfirmation.confirmed': true });
    } else if (stFilter === 'FULL_PAYMENT') {
      conditions.push({ $or: [{ 'fullPayment.requested': true }, { fullPaymentRequested: true }] });
    }
  }

  if (includeDate && (query.dateFrom || query.dateTo)) {
    const { fromD, toDEnd } = parseFilterDateRange(query.dateFrom, query.dateTo);
    if (fromD || toDEnd) {
      const range = {};
      if (fromD) range.$gte = fromD;
      if (toDEnd) range.$lte = toDEnd;
      conditions.push({
        $or: [
          { claimDate: range },
          { claimDate: null, fromDate: range },
          { claimDate: null, fromDate: null, 'trip.fromDate': range },
          { claimDate: null, fromDate: null, 'trip.fromDate': null, submittedAt: range },
          { claimDate: null, fromDate: null, 'trip.fromDate': null, submittedAt: null, createdAt: range },
        ],
      });
    }
  }

  if (searchStr) {
    const rx = { $regex: escapeRegex(searchStr), $options: 'i' };
    conditions.push({
      $or: [
        { claimNumber: rx },
        { submittedByName: rx },
        { 'employeeClaims.employee.name': rx },
        { 'employeeClaims.employee.employeeIdCode': rx },
        { 'trip.customerName': rx },
        { 'trip.destination': rx },
        { destinationCity: rx },
        { 'trip.purpose': rx },
        { purpose: rx },
        { claimType: rx },
        { accountsRemarks: rx },
        { decisionRemarks: rx },
        { 'managerApproval.approverName': rx },
        ...(searchUserIds.length > 0
          ? [
              { submittedBy: { $in: searchUserIds } },
              { 'employeeClaims.employee.employeeId': { $in: searchUserIds } },
              ...(includeRmSearch ? [{ 'managerApproval.approver': { $in: searchUserIds } }] : []),
            ]
          : []),
      ],
    });
  }

  return { conditions, hasFilters: conditions.length > 0 };
}

module.exports = {
  isRole,
  isSuperAdmin,
  isCompanyAdmin,
  isHR,
  isAccounts,
  isStaff,
  isManagementUser,
  canConfigure,
  userId,
  resolveCompanyId,
  sameCompany,
  isOnClaim,
  isCreator,
  isAssignedApprover,
  isPendingManagerApprover,
  isDecidedManagerApprover,
  isFinanceApprover,
  isFinanceStage,
  isCurrentStageApprover,
  isAwaitingApproval,
  isAccountsApproved,
  isAccountsConfirmed,
  isAccountsConfirmationReverted,
  isFirstApprovalApproved,
  hasReachedAccounts,
  canViewClaim,
  claimPermissions,
  getAccountsApprovalRequiredMap,
  isAccountsApprovalRequired,
  isLocked,
  businessStatus,
  reportScope,
  STATUS_LISTS,
  DRAFT_STATUSES,
  PENDING_STATUSES,
  ACCOUNTS_APPROVAL_PENDING_STATUSES,
  ACCOUNTS_APPROVED_STATUSES,
  APPROVAL_PENDING_STATUSES,
  PAID_STATUSES,
  REJECTED_STATUSES,
  snapshot,
  audit,
  buildPendingClaimFilters,
};
