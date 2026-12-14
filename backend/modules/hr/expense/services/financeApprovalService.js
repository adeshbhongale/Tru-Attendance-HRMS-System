const mongoose = require('mongoose');
const ExpenseFinanceHead = require('../models/ExpenseFinanceHead');
const User = require('../../../../models/User');
const leadershipService = require('../../../../services/companyLeadershipService');
const {
  ACTIVE_USER_EXCLUDED,
  normalizeClaimTypeCode,
  resolveCfoApprovalConfig,
  VP_ONLY_FULL_PAYMENT_TYPES,
  extractClaimTypeCodes,
} = require('./claimRules');

/**
 * 2nd approval stage (CFO / Finance Head) for claims requiring CFO approval:
 * - Accommodation / Lodging Full Payment -> Departmental VP (1st) -> CFO (2nd) -> Accounts
 * - Combined Full Payment (with Lodging / Stock Purchase / Other) -> Departmental VP (1st) -> CFO (2nd) -> Accounts
 * - Stock Item Purchase -> Departmental VP (1st) -> CFO (2nd) -> Accounts
 * - Standalone Food / Travel / Local Conveyance Full Payment -> Departmental VP ONLY (NO CFO)
 * - Other Claims beyond limit (no Full Payment) -> Reporting Manager ONLY (NO CFO)
 * The CFO is configured strictly per company in Office Setup (Admin Console -> VP / CFO / CEO).
 */

const isStockPurchaseClaim = (claim) => {
  if (!claim) return false;
  const isSp = (t, sub) => normalizeClaimTypeCode(t, sub) === 'STOCK_PURCHASE';
  if (isSp(claim.claimType, claim.otherSubType)) return true;
  if (isSp(claim.expenseType, claim.otherSubType)) return true;
  if (Array.isArray(claim.entries) && claim.entries.some((e) => isSp(e?.expenseType, e?.otherSubType))) return true;
  return Array.isArray(claim.employeeClaims)
    && claim.employeeClaims.some((ec) => Array.isArray(ec?.items) && ec.items.some((it) => isSp(it?.expenseType, it?.otherSubType)));
};

/**
 * Check whether a claim requires CFO / Finance Head 2nd approval based on authority rules
 * and dynamic configuration:
 * - Standalone Food / Travel / Local Conveyance Full Payment -> Departmental VP ONLY (NO CFO,
 *   unless Admin explicitly added that type to `applicableClaimTypes`).
 * - Lodging / Stock Purchase / Other / Combined Full Payment -> Departmental VP + CFO.
 * - Stock Item Purchase (non-Full-Payment) -> Departmental VP + CFO.
 * - Other Claims beyond limit (non-Full-Payment) -> Reporting Manager ONLY (NO CFO).
 */
const needsFinanceApproval = (claim, options = {}) => {
  if (!claim) return false;
  const finStatus = String(claim?.financeApproval?.status || '').toUpperCase();
  if (finStatus === 'PENDING' || finStatus === 'APPROVED' || finStatus === 'REJECTED') {
    return true;
  }

  const cfoCfg = resolveCfoApprovalConfig(claim, options);
  if (cfoCfg.enabled === false) return false;

  const cfoTypes = new Set(
    (cfoCfg.applicableClaimTypes || []).map((t) => normalizeClaimTypeCode(t)).filter(Boolean)
  );
  const claimCodes = extractClaimTypeCodes(claim);

  if (Boolean(claim?.fullPayment?.requested || claim?.requestFullPayment)) {
    const isVpOnlyFp = claimCodes.length > 0 && claimCodes.every((code) => VP_ONLY_FULL_PAYMENT_TYPES.has(code));
    if (isVpOnlyFp) {
      return claimCodes.some((code) => cfoTypes.has(code));
    }
    return cfoCfg.applyOnFullPayment !== false;
  }

  // If the claim bypassed 1st approval via a direct payment limit rule, it goes straight to Accounts
  const mgrKind = String(claim?.managerApproval?.kind || '').toUpperCase();
  const mgrStatus = String(claim?.managerApproval?.status || '').toUpperCase();
  if (
    mgrKind === 'NONE' &&
    mgrStatus === 'NOT_REQUIRED' &&
    !claim?.managerApproval?.decidedAt &&
    String(claim?.status || '').toUpperCase() === 'SUBMITTED'
  ) {
    return false;
  }

  if (cfoTypes.size === 0) return false;

  return claimCodes.some((code) => cfoTypes.has(code));
};

/** Claim is currently waiting for the CFO / Finance Head (2nd approval). */
const isFinanceStage = (claim) =>
  String(claim?.status || '').toUpperCase() === 'APPROVAL_PENDING'
  && String(claim?.financeApproval?.status || '').toUpperCase() === 'PENDING';

const toObjectIdOrNull = (id) => {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId || id._bsontype === 'ObjectId') return id;
  const raw = typeof id === 'object' ? (id._id || id.id || null) : id;
  if (!raw) return null;
  if (raw instanceof mongoose.Types.ObjectId || raw._bsontype === 'ObjectId') return raw;
  if (typeof raw === 'object') return null;
  const str = String(raw).trim();
  return mongoose.Types.ObjectId.isValid(str) ? new mongoose.Types.ObjectId(str) : null;
};

const belongsToCompany = (emp, companyId) => {
  const cid = toObjectIdOrNull(companyId);
  if (!emp || !cid) return false;
  const empComp = toObjectIdOrNull(emp.companyId) || toObjectIdOrNull(emp.company);
  return Boolean(empComp && String(empComp) === String(cid));
};

/** Configured Finance Head / CFO record of the company (Office Setup CFO is authoritative). */
async function getFinanceHeadRecord(companyId) {
  const cid = toObjectIdOrNull(companyId);
  if (!cid) return null;
  const [leadership, rec] = await Promise.all([
    leadershipService.getCompanyLeadership(cid).catch(() => null),
    ExpenseFinanceHead.findOne({ companyId: cid })
      .populate('employee', 'name employeeIdCode department designation email status companyId company')
      .lean(),
  ]);

  if (leadership && leadership.configured) {
    if (!leadership.cfo) return null;
    return {
      ...(rec || {}),
      companyId: cid,
      company: cid,
      employee: leadership.cfo,
      employeeName: leadership.cfo.name || '',
      updatedAt: leadership.updatedAt || rec?.updatedAt || null,
      updatedByName: leadership.updatedByName || rec?.updatedByName || '',
    };
  }

  if (!rec || !rec.employee || !belongsToCompany(rec.employee, cid)) return null;
  return rec;
}

/** Active Finance Head / CFO user of the company, or null when not configured / inactive. */
async function getFinanceHead(companyId) {
  const rec = await getFinanceHeadRecord(companyId);
  const emp = rec?.employee;
  if (!emp || !emp._id) return null;
  if (ACTIVE_USER_EXCLUDED.includes(emp.status)) return null;
  return emp;
}

/** Is this user the CFO / Finance Head of the given company? (Office Setup CFO is authoritative) */
async function isFinanceHeadUser(userId, companyId) {
  const uid = toObjectIdOrNull(userId);
  const cid = toObjectIdOrNull(companyId);
  if (!uid || !cid) return false;
  const head = await getFinanceHead(cid);
  return Boolean(head && String(head._id) === String(uid));
}

/** Active employee of the company that can be selected as Finance Head. */
async function findSelectableEmployee(companyId, employeeId) {
  const cid = toObjectIdOrNull(companyId);
  const eid = toObjectIdOrNull(employeeId);
  if (!cid || !eid) return null;
  return User.findOne({
    _id: eid,
    $or: [{ companyId: cid }, { company: cid }],
    status: { $nin: ACTIVE_USER_EXCLUDED },
    role: { $nin: ['superadmin', 'super_admin', 'TCSA1'] },
  }).select('name employeeIdCode department designation email status companyId company').lean();
}

module.exports = {
  isStockPurchaseClaim,
  extractClaimTypeCodes,
  needsFinanceApproval,
  isFinanceStage,
  getFinanceHeadRecord,
  getFinanceHead,
  isFinanceHeadUser,
  findSelectableEmployee,
};
