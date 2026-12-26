const mongoose = require('mongoose');
const User = require('../../../../models/User');
const Attendance = require('../../../../models/Attendance');
const ExpenseClaim = require('../models/ExpenseClaim');
const ExpensePolicy = require('../models/ExpensePolicy');
const ExpenseEntitlement = require('../models/ExpenseEntitlement');
const { getActivePolicy, findEntitlement, getEmployeeLevelNumber, getEmployeeGradeCode } = require('./policyEngine');
const { calculateItem, round2, roundRupee } = require('./calculationEngine');
const { getISTDateComponents, createDateFromIST } = require('../../../../utils/timezone');
const food = require('./foodEntitlementService');
const travelPolicy = require('./travelPolicyService');
const outstationService = require('../../../../services/outstationService');

/**
 * Expense claim rule engine.
 *
 * NORMAL claims  (Food / Travel / Local Conveyance / Other) -> every rule uses `claimDate`.
 * LODGING claims (Lodging)                                 -> every rule uses `fromDate` -> `toDate`.
 * The two flows never share date logic: normalizeInput() drops the dates that do not
 * belong to the selected mode, so a Lodging claim can never be evaluated on claimDate.
 *
 * Pure helpers (normalizeInput, validateClaimInput, splitAmount, computePayable,
 * routeSubmission, deadline maths) are unit-tested in ../tests/claimRules.test.js.
 */

const DAY_MS = 86400000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Claims in these statuses never block a new claim (duplicate / overlap checks)
// Claims in these statuses never block a new claim (duplicate / overlap checks) and never
// consume entitlement (shared food entitlement) — one list, owned by foodEntitlementService.
const NON_BLOCKING_STATUSES = food.NON_CONSUMING_STATUSES;

const DEFAULT_CLAIM_RULES = {
  remarkMinLength: 5,
  remarkMaxLength: 500,
  maxEmployeesPerClaim: 20,
  allowFutureDates: false,
  maxLodgingNights: 30,
  deadlineOverrideAllowed: true,
  claimsEnabled: true,
  accountsApprovalRequired: true,
  normalClaimMaxPastDays: 2,
  normalClaimPastDaysExemptLevels: null,
};

const AVP_EXCLUDE_RE = /(^|[\s_\-/])(avp|assistant[\s_\-]*vice[\s_\-]*president|associate[\s_\-]*vice[\s_\-]*president|asst\.?[\s_\-]*vp|asst\.?[\s_\-]*vice[\s_\-]*president)($|[\s_\-/])/i;
const DEFAULT_EXEMPT_LEVEL_RE = /(^|[\s_\-/])(vp|vice[\s_\-]*president|ceo|chief[\s_\-]*executive[\s_\-]*officer|bod|board[\s_\-]*of[\s_\-]*directors?)($|[\s_\-/])/i;

function isDefaultPastDaysExemptLevelName(raw) {
  const s = String(raw || '').trim();
  if (!s) return false;
  if (AVP_EXCLUDE_RE.test(s)) return false;
  return DEFAULT_EXEMPT_LEVEL_RE.test(s);
}

function normalizeExemptLevelEntry(entry) {
  if (!entry) return null;
  if (typeof entry === 'string') {
    const trimmed = entry.trim();
    if (!trimmed) return null;
    if (/^[0-9a-fA-F]{24}$/.test(trimmed)) return { levelId: trimmed, name: '', levelNumber: null };
    return { levelId: null, name: trimmed, levelNumber: null };
  }
  const lid = entry.levelId?._id || entry.levelId || entry._id || null;
  const levelId = lid && /^[0-9a-fA-F]{24}$/.test(String(lid)) ? String(lid) : null;
  const name = String(entry.name || entry.levelName || '').trim();
  const levelNumber = entry.levelNumber !== undefined && entry.levelNumber !== null && entry.levelNumber !== '' && Number.isFinite(Number(entry.levelNumber))
    ? Number(entry.levelNumber)
    : null;
  if (!levelId && !name && levelNumber === null) return null;
  return { levelId, name, levelNumber };
}

function isUserExemptFromNormalPastDays(user, claimRules = {}) {
  if (!user || typeof user !== 'object') return false;
  const levelObj = user.levelRef && typeof user.levelRef === 'object' ? user.levelRef : null;
  const userLevelId = levelObj?._id ? String(levelObj._id) : (user.levelRef ? String(user.levelRef) : null);
  const userLevelNumber = levelObj?.levelNumber !== undefined && levelObj?.levelNumber !== null
    ? Number(levelObj.levelNumber)
    : (user.levelNumber !== undefined && user.levelNumber !== null ? Number(user.levelNumber) : null);
  const candidateLabels = [
    levelObj?.name,
    user.levelName,
    user.designation,
    user.role,
    user.roleCode,
  ].map((v) => String(v || '').trim()).filter(Boolean);

  const configured = claimRules?.normalClaimPastDaysExemptLevels;
  // When not explicitly configured yet, default to exempting VP, CEO, BOD
  if (!Array.isArray(configured)) {
    return candidateLabels.some(isDefaultPastDaysExemptLevelName);
  }
  if (configured.length === 0) return false;

  const lowerLabels = candidateLabels.map((s) => s.toLowerCase());
  return configured.some((rawEntry) => {
    const entry = normalizeExemptLevelEntry(rawEntry);
    if (!entry) return false;
    if (entry.levelId && userLevelId && entry.levelId === userLevelId) return true;
    if (entry.levelNumber !== null && userLevelNumber !== null && entry.levelNumber === userLevelNumber) return true;
    if (entry.name) {
      const target = entry.name.toLowerCase();
      if (lowerLabels.includes(target)) return true;
      // If entry is VP/CEO/BOD, also match full-title aliases (e.g. Vice President / Chief Executive Officer / Board of Directors)
      if (!AVP_EXCLUDE_RE.test(entry.name)) {
        if (/^(vp|vice[\s_-]*president)$/i.test(entry.name) && candidateLabels.some((l) => !AVP_EXCLUDE_RE.test(l) && /(^|[\s_\-/])(vp|vice[\s_\-]*president)($|[\s_\-/])/i.test(l))) return true;
        if (/^(ceo|chief[\s_-]*executive[\s_-]*officer)$/i.test(entry.name) && candidateLabels.some((l) => /(^|[\s_\-/])(ceo|chief[\s_\-]*executive[\s_\-]*officer)($|[\s_\-/])/i.test(l))) return true;
        if (/^(bod|board[\s_-]*of[\s_-]*directors?)$/i.test(entry.name) && candidateLabels.some((l) => /(^|[\s_\-/])(bod|board[\s_\-]*of[\s_\-]*directors?)($|[\s_\-/])/i.test(l))) return true;
      }
    }
    return false;
  });
}
const MAX_FILES_PER_ENTRY = 7;
const MAX_FILE_SIZE_MB = 15;
const DEFAULT_RECEIPT_RULES = {
  required: true,
  maxFilesPerEntry: MAX_FILES_PER_ENTRY,
  maxFileSizeMb: MAX_FILE_SIZE_MB,
  allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'],
};
// Full payment is approved in-app by a selected Management user (no proof upload).
const DEFAULT_FULL_PAYMENT_RULES = { enabled: true, approvalRequired: true, proofRequired: false };
const DEFAULT_PAY_LIMIT_CONFIG = { enabled: true, applicableClaimTypes: ['OTHER'] };
const DEFAULT_CFO_APPROVAL_CONFIG = { enabled: true, applyOnFullPayment: true, applicableClaimTypes: ['STOCK_PURCHASE'] };

const VP_ONLY_FULL_PAYMENT_TYPES = new Set(['FOOD', 'TRAVEL', 'CONVEYANCE']);

function normalizeClaimTypeCode(t, sub = '') {
  const u = String(t || '').trim().toUpperCase();
  const s = String(sub || '').trim().toUpperCase();
  if (!u) return '';
  if (u === 'OTHER' && s === 'PURCHASE') return 'STOCK_PURCHASE';
  if (u === 'OTHER_EXPENSE' || u === 'MISC' || u === 'MISCELLANEOUS') return 'OTHER';
  if (u === 'LOCAL_CONVEYANCE' || u === 'LOCAL_TRAVEL' || u === 'PETROL') return 'CONVEYANCE';
  if (u === 'LODGING_EXPENSE' || u === 'ACCOMMODATION' || u === 'STAY' || u === 'HOTEL') return 'LODGING';
  if (u === 'MEAL' || u === 'DA' || u === 'DAILY_ALLOWANCE') return 'FOOD';
  if (u === 'STOCK' || u === 'PURCHASE') return 'STOCK_PURCHASE';
  return u;
}

/**
 * Extract all normalized expense type codes present on a claim or normalized input.
 * Excludes generic container codes ('COMBINE', 'COMBINED').
 */
function extractClaimTypeCodes(src = {}) {
  if (!src) return [];
  const codes = new Set();
  const add = (t, sub) => {
    const c = normalizeClaimTypeCode(t, sub);
    if (c && c !== 'COMBINE' && c !== 'COMBINED') codes.add(c);
  };
  if (String(src.claimMode || '').toUpperCase() === 'LODGING') {
    codes.add('LODGING');
    if (src.includeFood || (Array.isArray(src.foodEntries) && src.foodEntries.length > 0)) {
      codes.add('FOOD');
    }
  }
  const entries = Array.isArray(src.entries) ? src.entries : [];
  if (entries.length > 0) {
    entries.forEach((e) => e && add(e.expenseType || e.claimType, e.otherSubType));
  }
  if (Array.isArray(src.employeeClaims)) {
    src.employeeClaims.forEach((ec) => {
      if (Array.isArray(ec?.items)) {
        ec.items.forEach((it) => it && add(it.expenseType || it.claimType, it.otherSubType));
      }
    });
  }
  if (codes.size === 0) {
    add(src.claimType, src.otherSubType);
    add(src.expenseType, src.otherSubType);
  }
  return [...codes];
}

/**
 * True when a Full Payment claim contains ONLY Food / Travel / Local Conveyance entries
 * (not combined with Lodging, Stock Purchase, Other, or any other claim type).
 * Rule: standalone Food / Travel / Local Conveyance Full Payment -> Departmental VP only (NO CFO);
 * combined with Lodging / Stock Purchase / Other -> Departmental VP + CFO.
 */
function isVpOnlyFullPaymentClaim(src = {}) {
  if (!Boolean(src?.fullPayment?.requested || src?.requestFullPayment)) return false;
  const codes = extractClaimTypeCodes(src);
  return codes.length > 0 && codes.every((c) => VP_ONLY_FULL_PAYMENT_TYPES.has(c));
}

/**
 * Single authoritative approving-authority resolver for expense claims:
 * - Accommodation / Lodging Full Payment              -> Departmental VP + CFO
 * - Food / Travel / Local Conveyance Full Payment     -> Departmental VP only (NO CFO)
 * - Combined Full Payment (with Lodging/Stock/Other)  -> Departmental VP + CFO
 * - Stock Item Purchase (with or without Full Pay)    -> Departmental VP + CFO
 * - Other Claims beyond direct payment limit          -> Reporting Manager only
 */
function resolveApprovalAuthority(src = {}, options = {}) {
  const kind = approvalKindFor(src, options);
  const claimCodes = extractClaimTypeCodes(src);
  if (kind === 'NONE') {
    return {
      kind: 'NONE',
      firstApproverType: 'NONE',
      requiresCfo: false,
      claimCodes,
      isVpOnlyFullPayment: false,
    };
  }

  const cfoCfg = resolveCfoApprovalConfig(src, options);
  const cfoTypes = new Set(
    cfoCfg.enabled !== false
      ? (cfoCfg.applicableClaimTypes || []).map((t) => normalizeClaimTypeCode(t)).filter(Boolean)
      : []
  );

  if (kind === 'FULL_PAYMENT') {
    const vpOnlyFp = claimCodes.length > 0 && claimCodes.every((c) => VP_ONLY_FULL_PAYMENT_TYPES.has(c));
    const requiresCfo = cfoCfg.enabled !== false
      && (!vpOnlyFp ? cfoCfg.applyOnFullPayment !== false : claimCodes.some((c) => cfoTypes.has(c)));
    return {
      kind: 'FULL_PAYMENT',
      firstApproverType: 'DEPARTMENTAL_VP',
      requiresCfo,
      claimCodes,
      isVpOnlyFullPayment: vpOnlyFp,
    };
  }

  // kind === 'OTHER_EXPENSE' (non-Full-Payment)
  const hasStockPurchase = claimCodes.includes('STOCK_PURCHASE');
  const requiresCfo = cfoCfg.enabled !== false && claimCodes.some((c) => cfoTypes.has(c));
  return {
    kind: 'OTHER_EXPENSE',
    firstApproverType: hasStockPurchase ? 'DEPARTMENTAL_VP' : 'REPORTING_MANAGER',
    requiresCfo,
    claimCodes,
    isVpOnlyFullPayment: false,
  };
}

function resolvePayLimitConfig(src = {}, options = {}) {
  const raw =
    options?.payLimitConfig ||
    options?.policyConfig?.payLimitConfig ||
    options?.policy?.payLimitConfig ||
    src?.policySnapshot?.payLimitConfig ||
    src?.payLimitConfig ||
    null;
  const enabled = raw?.enabled !== false;
  let applicableClaimTypes = Array.isArray(raw?.applicableClaimTypes)
    ? raw.applicableClaimTypes.map((c) => normalizeClaimTypeCode(c)).filter(Boolean)
    : [...DEFAULT_PAY_LIMIT_CONFIG.applicableClaimTypes];

  if (!options?.payLimitConfig) {
    const typeList = Array.isArray(options?.types)
      ? options.types
      : (src?.policySnapshot?.typeConfig ? [src.policySnapshot.typeConfig] : []);
    typeList.forEach((t) => {
      if (!t || !t.code || t.payLimitEnabled === undefined || t.payLimitEnabled === null) return;
      const code = normalizeClaimTypeCode(t.code);
      if (!code) return;
      if (t.payLimitEnabled === true && !applicableClaimTypes.includes(code)) {
        applicableClaimTypes.push(code);
      } else if (t.payLimitEnabled === false) {
        applicableClaimTypes = applicableClaimTypes.filter((c) => c !== code);
      }
    });
  }
  return {
    enabled,
    applicableClaimTypes: [...new Set(applicableClaimTypes)],
  };
}

function resolveCfoApprovalConfig(src = {}, options = {}) {
  const raw =
    options?.cfoApprovalConfig ||
    (options?.financeHead && Array.isArray(options.financeHead.applicableClaimTypes) ? options.financeHead : null) ||
    options?.policyConfig?.cfoApprovalConfig ||
    options?.policy?.cfoApprovalConfig ||
    src?.policySnapshot?.cfoApprovalConfig ||
    src?.cfoApprovalConfig ||
    options?.financeHead ||
    null;
  const enabled = raw?.enabled !== false;
  const applyOnFullPayment = raw?.applyOnFullPayment !== false;
  let applicableClaimTypes = Array.isArray(raw?.applicableClaimTypes)
    ? raw.applicableClaimTypes.map((c) => normalizeClaimTypeCode(c)).filter(Boolean)
    : [...DEFAULT_CFO_APPROVAL_CONFIG.applicableClaimTypes];

  if (!options?.cfoApprovalConfig) {
    const typeList = Array.isArray(options?.types)
      ? options.types
      : (src?.policySnapshot?.typeConfig ? [src.policySnapshot.typeConfig] : []);
    typeList.forEach((t) => {
      if (!t || !t.code || t.cfoApprovalRequired === undefined || t.cfoApprovalRequired === null) return;
      const code = normalizeClaimTypeCode(t.code);
      if (!code) return;
      if (t.cfoApprovalRequired === true && !applicableClaimTypes.includes(code)) {
        applicableClaimTypes.push(code);
      } else if (t.cfoApprovalRequired === false) {
        applicableClaimTypes = applicableClaimTypes.filter((c) => c !== code);
      }
    });
  }
  return {
    enabled,
    applyOnFullPayment,
    applicableClaimTypes: [...new Set(applicableClaimTypes)],
  };
}

const MAX_AMOUNT = 10000000; // sanity ceiling (₹1 crore) for a single claim
const MAX_TEXT = { customerName: 150, destinationCity: 100, fullPaymentReason: 500 };

// Lodging Stay Type (employee-selected on every new lodging claim)
const STAY_TYPES = ['IN_HOTEL', 'WITH_RELATIVE'];
// Lodging Form Type: 'LODGING' (standard stay) or 'DAY_ALLOWANCE' (single day, 50% of 1-day limit)
const LODGING_TYPES = ['LODGING', 'DAY_ALLOWANCE'];
const DAY_ALLOWANCE_PERCENT = 50;

/**
 * Strictly parse a relative-stay percentage (0-100 inclusive, max 2 decimals).
 * Accepts a finite number or a plain numeric string; anything else returns null.
 */
function parseRelativeStayPercent(value) {
  let n;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && /^\s*\d+(\.\d{1,2})?\s*$/.test(value)) n = Number(value);
  else return null;
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return round2(n);
}

/** Configured relative-stay percentage of the policy, or null when missing / invalid. */
function resolveRelativeStayPercent(policy) {
  return parseRelativeStayPercent(policy?.relativeStayPercent);
}

/** Configured Day Allowance percentage of the policy (defaults to 50% when unset). */
function resolveDayAllowancePercent(policy) {
  const parsed = parseRelativeStayPercent(policy?.dayAllowancePercent);
  return parsed !== null ? parsed : DAY_ALLOWANCE_PERCENT;
}

const formatINR = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * Apply the relative-stay percentage ONCE to an already-computed lodging stay budget
 * (output of computeLodgingPolicyLimit). Per-employee limits are scaled and the last one
 * absorbs paise rounding so they still add up to the new total.
 */
function applyRelativeStayPercent(result, percent) {
  const base = result.totalPolicyLimit;
  const totalPolicyLimit = round2(base * (percent / 100));
  const n = result.effectiveLimits.length;
  let acc = 0;
  const effectiveLimits = result.effectiveLimits.map((lim, i) => {
    if (i === n - 1) return Math.max(0, round2(totalPolicyLimit - acc));
    const v = round2(lim * (percent / 100));
    acc = round2(acc + v);
    return v;
  });
  return {
    ...result,
    totalPolicyLimit,
    effectiveLimits,
    baseTotalPolicyLimit: base,
    baseEffectiveLimits: result.effectiveLimits,
    relativeStayPercent: percent,
    ruleCode: `${result.ruleCode}_RELATIVE_${percent}_PCT`,
    ruleDescription: `${result.ruleDescription} -> Stay at relative: ${percent}% of entitlement`,
    formula: `${result.formula}. Stay at relative: ${percent}% × ${formatINR(base)} = ${formatINR(totalPolicyLimit)}`,
  };
}

/**
 * Apply the Day Allowance percentage (50%) ONCE to an already-computed 1-day lodging budget.
 * Per-employee limits are scaled and the last one absorbs paise rounding so they still add up.
 */
function applyDayAllowancePercent(result, percent = DAY_ALLOWANCE_PERCENT) {
  const base = result.totalPolicyLimit;
  const totalPolicyLimit = round2(base * (percent / 100));
  const n = result.effectiveLimits.length;
  let acc = 0;
  const effectiveLimits = result.effectiveLimits.map((lim, i) => {
    if (i === n - 1) return Math.max(0, round2(totalPolicyLimit - acc));
    const v = round2(lim * (percent / 100));
    acc = round2(acc + v);
    return v;
  });
  return {
    ...result,
    totalPolicyLimit,
    effectiveLimits,
    baseTotalPolicyLimit: base,
    baseEffectiveLimits: result.effectiveLimits,
    dayAllowancePercent: percent,
    ruleCode: `${result.ruleCode}_DAY_ALLOWANCE_${percent}_PCT`,
    ruleDescription: `${result.ruleDescription} -> Day Allowance: ${percent}% of 1-day lodging entitlement`,
    formula: `Day Allowance (1 day): ${percent}% × ${formatINR(base)} = ${formatINR(totalPolicyLimit)}`,
  };
}

/**
 * Compute lodging stay budget when Stay Type = WITH_RELATIVE:
 * - Does NOT apply hotel multi-employee room-sharing rules (75% combined, Higher Only,
 *   Highest + Lowest, or Split in pairs 75%).
 * - For 1 or multiple employees:
 *   totalPolicyLimit = days * (emp1_oneDayAllowed * percent/100 + emp2_oneDayAllowed * percent/100 + ...)
 */
function computeRelativeStayPolicyLimit({ empLimits, ordered, days, percent }) {
  const n = Math.max(1, ordered ? ordered.length : empLimits.length);
  const effectiveDays = days > 0 ? days : 1;
  const perDays = Array.from({ length: n }, (_, i) => {
    const lim = Number(empLimits[i] || 0);
    return effectiveDays > 0 ? round2(lim / effectiveDays) : lim;
  });
  const oneDayRelativeLimits = perDays.map((perDay) => round2(perDay * (percent / 100)));
  const combinedOneDayRelative = round2(oneDayRelativeLimits.reduce((s, v) => s + v, 0));
  const totalPolicyLimit = round2(effectiveDays * combinedOneDayRelative);
  const baseEffectiveLimits = Array.from({ length: n }, (_, i) => round2(Number(empLimits[i] || 0)));
  const baseTotalPolicyLimit = round2(baseEffectiveLimits.reduce((s, v) => s + v, 0));

  let acc = 0;
  const effectiveLimits = oneDayRelativeLimits.map((oneDayRel, i) => {
    if (i === n - 1) return Math.max(0, round2(totalPolicyLimit - acc));
    const v = round2(effectiveDays * oneDayRel);
    acc = round2(acc + v);
    return v;
  });

  if (n <= 1) {
    const perDay = perDays[0] || 0;
    const oneDayRel = oneDayRelativeLimits[0] || 0;
    const baseFormula = effectiveDays > 1
      ? `Stay budget: 100% of individual entitlement = ${formatINR(perDay)}/night × ${effectiveDays} nights = ${formatINR(baseTotalPolicyLimit)}`
      : `Stay budget: 100% of individual entitlement = ${formatINR(perDay)}/night`;
    const relFormula = effectiveDays > 1
      ? `${effectiveDays} nights × (${percent}% of ${formatINR(perDay)}/night = ${formatINR(oneDayRel)}/night) = ${formatINR(totalPolicyLimit)}`
      : `${percent}% × ${formatINR(baseTotalPolicyLimit)} = ${formatINR(totalPolicyLimit)}`;
    return {
      totalPolicyLimit,
      effectiveLimits,
      baseTotalPolicyLimit,
      baseEffectiveLimits,
      oneDayRelativeLimits,
      combinedOneDayRelative,
      relativeStayPercent: percent,
      ruleCode: `SINGLE_EMPLOYEE_RELATIVE_${percent}_PCT`,
      ruleDescription: `Single employee stay budget (100% individual category entitlement) -> Stay at relative: ${percent}% of entitlement`,
      formula: `${baseFormula}. Stay at relative: ${relFormula}`,
    };
  }

  const oneDayParts = oneDayRelativeLimits.map((v, i) => `${percent}% of ${formatINR(perDays[i])} (${formatINR(v)})`);
  return {
    totalPolicyLimit,
    effectiveLimits,
    baseTotalPolicyLimit,
    baseEffectiveLimits,
    oneDayRelativeLimits,
    combinedOneDayRelative,
    relativeStayPercent: percent,
    ruleCode: `MULTI_EMPLOYEE_RELATIVE_${percent}_PCT`,
    ruleDescription: `Stay at relative (${n} employees): ${effectiveDays} night${effectiveDays > 1 ? 's' : ''} × (${oneDayParts.join(' + ')})`,
    formula: `Stay : ${effectiveDays} night${effectiveDays > 1 ? 's' : ''} × (${oneDayParts.join(' + ')}) = ${formatINR(totalPolicyLimit)}`,
  };
}

// ─── Dates ──────────────────────────────────────────────────────────────────

/** Calendar date stored as UTC midnight (same convention as Attendance.date). */
function parseDateOnly(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const m = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m && value.length <= 10) {
      const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
      return d.getUTCMonth() === +m[2] - 1 ? d : null; // rejects 2026-02-31
    }
  }
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return null;
  if (d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0) return d;
  const ist = getISTDateComponents(d);
  return new Date(Date.UTC(ist.year, ist.month, ist.date));
}

function todayDateOnly(now = new Date()) {
  const ist = getISTDateComponents(now);
  return new Date(Date.UTC(ist.year, ist.month, ist.date));
}

const addDays = (d, n) => new Date(d.getTime() + n * DAY_MS);

function formatDate(d) {
  if (!d) return '';
  const date = d instanceof Date ? d : new Date(d);
  if (isNaN(date.getTime())) return '';
  return `${String(date.getUTCDate()).padStart(2, '0')} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** Lodging nights (checkout - checkin): 28 Oct -> 30 Oct = 2 nights; same day = 0 nights. */
const nightsBetween = (from, to) => food.lodgingNights(from, to);

/** Food days (inclusive calendar span): 28 Oct -> 30 Oct = 3 days, same day = 1 day. */
const daysBetween = (from, to) => food.foodDays(from, to);

// ─── Config resolution ──────────────────────────────────────────────────────

const clean = (obj) => {
  const out = {};
  Object.entries(obj || {}).forEach(([k, v]) => { if (v !== undefined && v !== null) out[k] = v; });
  return out;
};

function resolvePolicyConfig(policy) {
  const p = policy || {};
  const receiptRules = { ...DEFAULT_RECEIPT_RULES, ...clean(p.receiptRules) };
  delete receiptRules.maxFiles;
  receiptRules.maxFilesPerEntry = MAX_FILES_PER_ENTRY;
  receiptRules.maxFileSizeMb = MAX_FILE_SIZE_MB;
  if (!Array.isArray(receiptRules.allowedMimeTypes) || receiptRules.allowedMimeTypes.length === 0) {
    receiptRules.allowedMimeTypes = DEFAULT_RECEIPT_RULES.allowedMimeTypes;
  }
  const claimRules = { ...DEFAULT_CLAIM_RULES, ...clean(p.claimRules) };
  if (!claimRules.remarkMaxLength || claimRules.remarkMaxLength < 500) {
    claimRules.remarkMaxLength = 500;
  }
  claimRules.claimsEnabled = p.claimRules?.claimsEnabled !== false;
  claimRules.accountsApprovalRequired = p.claimRules?.accountsApprovalRequired !== false;
  const rawMaxPast = p.claimRules?.normalClaimMaxPastDays;
  if (rawMaxPast === null) {
    claimRules.normalClaimMaxPastDays = null;
  } else if (rawMaxPast !== undefined && rawMaxPast !== '' && Number.isInteger(Number(rawMaxPast)) && Number(rawMaxPast) >= 0) {
    claimRules.normalClaimMaxPastDays = Math.min(365, Number(rawMaxPast));
  } else {
    claimRules.normalClaimMaxPastDays = DEFAULT_CLAIM_RULES.normalClaimMaxPastDays;
  }
  if (Array.isArray(p.claimRules?.normalClaimPastDaysExemptLevels)) {
    claimRules.normalClaimPastDaysExemptLevels = p.claimRules.normalClaimPastDaysExemptLevels
      .map(normalizeExemptLevelEntry)
      .filter(Boolean);
  } else {
    claimRules.normalClaimPastDaysExemptLevels = null;
  }
  return {
    claimRules,
    receiptRules,
    fullPaymentRules: { ...DEFAULT_FULL_PAYMENT_RULES, ...clean(p.fullPaymentRules) },
    deadlineRules: Array.isArray(p.deadlineRules) ? p.deadlineRules : [],
    approvalLimitRules: Array.isArray(p.approvalLimitRules) ? p.approvalLimitRules : [],
    payLimitConfig: resolvePayLimitConfig(p, { policy: p }),
    cfoApprovalConfig: resolveCfoApprovalConfig(p, { policy: p }),
    outstationRules: outstationService.resolveOutstationRules(p),
    approvalRequired: !!p.approvalRequired,
  };
}

/** Per-type claim behaviour with code-level defaults for types created before these settings existed. */
function resolveTypeConfig(type, fallbackCode = '') {
  if (!type && !fallbackCode) return null;
  const rawCode = String(type?.code || fallbackCode || '').toUpperCase();
  const code = rawCode;
  const pick = (v, d) => (v === undefined || v === null ? d : v);
  // Same-date duplicate submission limits are disabled for NORMAL claim types (FOOD uses shared
  // daily remaining entitlement across multiple claims; TRAVEL, CONVEYANCE, OTHER, STOCK_PURCHASE have no date limit).
  const isDateLimitedType = code === 'LODGING' || type?.category === 'LODGING';
  return {
    code,
    name: type?.name || (code === 'FOOD' ? 'Food' : code === 'TRAVEL' ? 'Travel' : code === 'LODGING' ? 'Lodging' : code === 'CONVEYANCE' ? 'Local Conveyance' : code === 'STOCK_PURCHASE' ? 'Stock Purchase' : code),
    category: type?.category || code,
    claimMode: pick(type?.claimMode, code === 'LODGING' || type?.category === 'LODGING' ? 'LODGING' : 'NORMAL'),
    sameDateLimit: isDateLimitedType ? Number(pick(type?.sameDateLimit, 0)) : 0,
    allowOverlap: !!pick(type?.allowOverlap, false),
    maxClaimAmount: Number(pick(type?.maxClaimAmount, 0)),
    requiresOutstation: !!pick(type?.requiresOutstation, false),
    proofRequired: type?.proofRequired !== false,
    payLimitEnabled: type?.payLimitEnabled !== undefined && type?.payLimitEnabled !== null
      ? Boolean(type.payLimitEnabled)
      : code === 'OTHER',
    cfoApprovalRequired: type?.cfoApprovalRequired !== undefined && type?.cfoApprovalRequired !== null
      ? Boolean(type.cfoApprovalRequired)
      : code === 'STOCK_PURCHASE',
    managerApprovalRequired: type?.managerApprovalRequired !== undefined && type?.managerApprovalRequired !== null
      ? Boolean(type.managerApprovalRequired)
      : (code === 'OTHER' || code === 'STOCK_PURCHASE'),
  };
}

/** Policy in force on the rule date (claimDate for NORMAL, fromDate for LODGING). */
async function getPolicyForDate(companyId, ruleDate) {
  const active = await getActivePolicy(companyId);
  if (!ruleDate || !active || !active.effectiveFrom || new Date(active.effectiveFrom) <= ruleDate) return active;
  const older = await ExpensePolicy.findOne({
    companyId,
    status: { $in: ['inactive', 'archived'] },
    publishedAt: { $ne: null },
    effectiveFrom: { $lte: ruleDate },
    $or: [{ effectiveTo: null }, { effectiveTo: { $gte: ruleDate } }],
  }).sort({ effectiveFrom: -1 }).lean();
  if (!older) return active;
  // Only use the historic policy if its entitlement matrix still exists.
  const hasRows = await ExpenseEntitlement.exists({ companyId, policyId: older._id, status: 'active' });
  return hasRows ? older : active;
}

// ─── Input normalisation + validation (pure) ────────────────────────────────

const toStr = (v, max = 1000) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);

function sanitizeAttachment(a) {
  if (!a || typeof a !== 'object') return null;
  const rawDocId = a.documentId ? String(a.documentId).trim() : '';
  const out = {
    name: toStr(a.name, 200) || 'attachment',
    url: toStr(a.url, 2000),
    publicId: toStr(a.publicId, 300),
    type: toStr(a.type || a.mimeType, 100).toLowerCase(),
    size: Number(a.size) > 0 ? Number(a.size) : 0,
  };
  if (/^[a-fA-F0-9]{24}$/.test(rawDocId)) out.documentId = rawDocId;
  return out;
}

/** Local Conveyance: typed distance + visit option (NO_VISIT vs VISIT) + photo proofs + optional visit service reports. */
const CONVEYANCE_PHOTO_FIELDS = ['numberPlatePhotos', 'startKmPhotos', 'endKmPhotos'];
function conveyanceKm(src = {}) {
  const files = (v) => (Array.isArray(v) ? v : []).map(sanitizeAttachment).filter(Boolean);
  const rawVt = String(src.visitType || (src.isVisit ? 'VISIT' : 'NO_VISIT') || 'NO_VISIT').toUpperCase().trim();
  const visitType = rawVt === 'VISIT' ? 'VISIT' : 'NO_VISIT';
  const isVisit = visitType === 'VISIT';
  return {
    distanceKm: Number(src.distanceKm || 0),
    visitType,
    isVisit,
    numberPlatePhotos: files(src.numberPlatePhotos),
    startKmPhotos: files(src.startKmPhotos),
    endKmPhotos: files(src.endKmPhotos),
    serviceReports: files(src.serviceReports),
  };
}

/** Travel Mode / Subtype selection + Own Vehicle odometer readings (TRAVEL entries only). */
const idStr = (v) => toStr(v && typeof v === 'object' ? v._id : v, 50);
const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
function travelFields(src = {}, expenseType = '') {
  if (String(expenseType).toUpperCase() !== 'TRAVEL') return {};
  return {
    travelModeId: idStr(src.travelModeId),
    travelModeCode: toStr(src.travelModeCode, 50).toUpperCase(),
    travelModeName: toStr(src.travelModeName, 100),
    travelSubtypeId: idStr(src.travelSubtypeId),
    travelSubtypeCode: toStr(src.travelSubtypeCode, 50).toUpperCase(),
    travelSubtypeName: toStr(src.travelSubtypeName, 100),
    travelWorkflow: toStr(src.travelWorkflow, 20).toUpperCase(),
    ratePerKm: numOrNull(src.ratePerKm),
    startKm: numOrNull(src.startKm),
    endKm: numOrNull(src.endKm),
  };
}

/** Round valid positive claim rupee inputs to whole integers (>= .5 rounds up); preserve invalid/non-positive values for validation. */
function toWholeRupeeOrRaw(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return n;
  return Math.floor(n + 0.5 + 1e-9);
}

/** Lodging form: optional Food section (several food bills) sharing the lodging date range. */
function normalizeFoodSection(body, claimMode) {
  if (claimMode !== 'LODGING') return { includeFood: false, foodEntries: [] };
  const raw = Array.isArray(body.foodEntries) ? body.foodEntries.slice(0, 50) : [];
  const foodEntries = raw.map((e) => ({
    requestedAmount: e?.requestedAmount === '' || e?.requestedAmount === null || e?.requestedAmount === undefined ? null : toWholeRupeeOrRaw(e.requestedAmount),
    remark: toStr(e?.remark || e?.description, 1000),
    receipts: (Array.isArray(e?.receipts) ? e.receipts : (Array.isArray(e?.attachments) ? e.attachments : [])).map(sanitizeAttachment).filter(Boolean),
  })).filter((e) => e.requestedAmount !== null || e.remark || e.receipts.length);
  const flag = body.includeFood;
  const includeFood = flag === true || flag === 'true' || (flag === undefined && foodEntries.length > 0);
  return { includeFood, foodEntries: includeFood ? foodEntries : [] };
}

function normalizeInput(body = {}) {
  const claimMode = String(body.claimMode || '').toUpperCase();
  const fp = body.fullPayment || {};
  // Lodging Form Type: 'LODGING' (default) or 'DAY_ALLOWANCE' (single day, 50% of 1-day lodging limit)
  const rawLodgingType = claimMode === 'LODGING' ? toStr(body.lodgingType, 30).toUpperCase() : '';
  const lodgingType = claimMode === 'LODGING' ? (rawLodgingType || 'LODGING') : '';
  const isDayAllowance = claimMode === 'LODGING' && lodgingType === 'DAY_ALLOWANCE';
  // Lodging Stay Type. Day Allowance always follows the IN_HOTEL rule (no Stay Type selection).
  // With Relative: the amount is the server-calculated entitlement, so any
  // client amount, hotel bills and full-payment request are not applicable and are dropped.
  const lodgingStayType = claimMode === 'LODGING'
    ? (isDayAllowance ? 'IN_HOTEL' : toStr(body.stayType, 30).toUpperCase())
    : '';
  const isRelativeStay = !isDayAllowance && lodgingStayType === 'WITH_RELATIVE';
  const rawIds = Array.isArray(body.employeeIds) ? body.employeeIds : [];
  const employeeIds = [...new Set(rawIds.map((id) => toStr(id && typeof id === 'object' ? id._id : id, 50)).filter(Boolean))];
  const rawEntries = Array.isArray(body.entries) ? body.entries : (Array.isArray(body.items) ? body.items : []);
  const rawBodyVt = String(body.visitType || (body.isVisit === true ? 'VISIT' : '')).toUpperCase().trim();
  const bodyVisitType = rawBodyVt === 'VISIT' ? 'VISIT' : (rawBodyVt === 'NO_VISIT' ? 'NO_VISIT' : '');

  const entries = rawEntries.map((e) => {
    const eType = toStr(e.expenseType || e.claimType, 50).toUpperCase() || 'OTHER';
    const eSubType = toStr(e.otherSubType || e.subType || '', 20).toUpperCase();
    const isStockPurchase = eType === 'STOCK_PURCHASE';
    const isLegacyPurchase = eType === 'OTHER' && eSubType === 'PURCHASE';
    const rawEVt = String(e.visitType || (e.isVisit === true ? 'VISIT' : '') || bodyVisitType || 'NO_VISIT').toUpperCase().trim();
    const eVt = rawEVt === 'VISIT' ? 'VISIT' : 'NO_VISIT';
    return {
      expenseType: eType,
      otherSubType: eType === 'OTHER' ? (eSubType || 'NORMAL') : '',
      materialName: (isStockPurchase || isLegacyPurchase) ? toStr(e.materialName || '', 200).trim() : '',
      barcodeNumber: (isStockPurchase || isLegacyPurchase) ? toStr(e.barcodeNumber || e.barcode || '', 100).trim() : '',
      quantity: (isStockPurchase || isLegacyPurchase) ? toStr(e.quantity, 100).trim() : '',
      requestedAmount: e.requestedAmount === '' || e.requestedAmount === null || e.requestedAmount === undefined ? null : toWholeRupeeOrRaw(e.requestedAmount),
      remark: toStr(e.remark || e.description, 1000),
      vehicle: toStr(e.vehicle, 50),
      ...conveyanceKm(e),
      ...travelFields(e, eType),
      visitType: eVt,
      isVisit: eVt === 'VISIT',
      receipts: (Array.isArray(e.receipts) ? e.receipts : (Array.isArray(e.attachments) ? e.attachments : [])).map(sanitizeAttachment).filter(Boolean),
    };
  }).filter((e) => e.requestedAmount !== null || e.remark || e.expenseType);

  const amount = body.requestedAmount === '' || body.requestedAmount === null || body.requestedAmount === undefined
    ? null : Number(body.requestedAmount);
  let finalAmount = amount === null ? null : toWholeRupeeOrRaw(amount);
  let finalExpenseType = toStr(body.expenseType, 50).toUpperCase();
  let finalRemark = toStr(body.remark, 5000);

  if (entries.length > 0) {
    const totalEntriesAmt = toWholeRupeeOrRaw(entries.reduce((s, e) => s + (Number(e.requestedAmount) || 0), 0));
    if (finalAmount === null || finalAmount === 0 || rawEntries.length > 1) {
      finalAmount = totalEntriesAmt;
    }
    if (!finalExpenseType && entries[0].expenseType) {
      finalExpenseType = entries[0].expenseType;
    }
    if (!finalRemark && entries.some(e => e.remark)) {
      finalRemark = entries.map(e => e.remark).filter(Boolean).join('; ');
    }
  } else if (finalAmount !== null || finalExpenseType) {
    const entryType = finalExpenseType || 'OTHER';
    const bodySubType = toStr(body.otherSubType || body.subType || '', 20).toUpperCase();
    const isStockPurchase = entryType === 'STOCK_PURCHASE';
    const isLegacyPurchase = entryType === 'OTHER' && bodySubType === 'PURCHASE';
    const rawBodyEntryVt = String(body.visitType || (body.isVisit ? 'VISIT' : 'NO_VISIT') || 'NO_VISIT').toUpperCase().trim();
    const bodyEntryVt = rawBodyEntryVt === 'VISIT' ? 'VISIT' : 'NO_VISIT';
    entries.push({
      expenseType: entryType,
      otherSubType: entryType === 'OTHER' ? (bodySubType || 'NORMAL') : '',
      materialName: (isStockPurchase || isLegacyPurchase) ? toStr(body.materialName || '', 200).trim() : '',
      barcodeNumber: (isStockPurchase || isLegacyPurchase) ? toStr(body.barcodeNumber || body.barcode || '', 100).trim() : '',
      quantity: (isStockPurchase || isLegacyPurchase) ? toStr(body.quantity, 100).trim() : '',
      requestedAmount: finalAmount,
      remark: finalRemark,
      vehicle: toStr(body.vehicle, 50),
      ...conveyanceKm(body),
      ...travelFields(body, finalExpenseType),
      visitType: bodyEntryVt,
      isVisit: bodyEntryVt === 'VISIT',
      receipts: (Array.isArray(body.receipts) ? body.receipts : []).map(sanitizeAttachment).filter(Boolean),
    });
  }

  if (isRelativeStay) {
    finalAmount = null;
    entries.forEach((e) => { e.requestedAmount = null; e.receipts = []; });
  }

  const directReceipts = (Array.isArray(body.receipts) ? body.receipts : []).map(sanitizeAttachment).filter(Boolean);
  const entryReceiptsAll = entries.flatMap((e) => e.receipts || []);
  const finalReceipts = isRelativeStay ? [] : (directReceipts.length > 0 ? directReceipts : entryReceiptsAll);

  const directServiceReports = (Array.isArray(body.serviceReports) ? body.serviceReports : []).map(sanitizeAttachment).filter(Boolean);
  const entryServiceReportsAll = entries.flatMap((e) => e.serviceReports || []);
  const finalServiceReports = directServiceReports.length > 0 ? directServiceReports : entryServiceReportsAll;
  const { includeFood, foodEntries } = normalizeFoodSection(body, claimMode);

  const dayAllowanceDate = isDayAllowance
    ? parseDateOnly(body.dayDate || body.fromDate || body.claimDate || body.toDate)
    : null;

  return {
    claimMode,
    lodgingType,
    // Each mode only ever sees its own date fields.
    claimDate: claimMode === 'NORMAL' ? parseDateOnly(body.claimDate) : null,
    fromDate: claimMode === 'LODGING' ? (isDayAllowance ? dayAllowanceDate : parseDateOnly(body.fromDate)) : null,
    toDate: claimMode === 'LODGING' ? (isDayAllowance ? dayAllowanceDate : parseDateOnly(body.toDate)) : null,
    // LODGING only. Kept as sent (upper-cased) so validation can reject unknown values.
    stayType: lodgingStayType,
    // LODGING only: Food section over the same (inclusive) date range
    includeFood,
    foodEntries,
    rawDates: { claimDate: body.claimDate, fromDate: body.fromDate, toDate: body.toDate, dayDate: body.dayDate },
    numberOfEmployees: body.numberOfEmployees === undefined ? employeeIds.length : Number(body.numberOfEmployees),
    employeeIds,
    customerName: toStr(body.customerName, 500),
    customerId: mongoose.Types.ObjectId.isValid(body.customerId) ? String(body.customerId) : null,
    destinationCity: toStr(body.destinationCity, 500),
    visitType: bodyVisitType || (entries.some((e) => e.visitType === 'VISIT' || e.isVisit) ? 'VISIT' : 'NO_VISIT'),
    isVisit: bodyVisitType === 'VISIT' || body.isVisit === true || entries.some((e) => e.visitType === 'VISIT' || e.isVisit),
    expenseType: finalExpenseType,
    requestedAmount: finalAmount,
    remark: finalRemark,
    entries,
    receipts: finalReceipts,
    serviceReports: finalServiceReports,
    fullPayment: {
      requested: !isRelativeStay && (fp.requested === true || fp.requested === 'true'),
      reason: toStr(fp.reason, 5000),
      proofs: [],
    },
    // Employee-selected approver (Management for full payment, Reporting Manager for OTHER expense)
    approverId: toStr(body.approverId && typeof body.approverId === 'object' ? body.approverId._id : body.approverId, 50),
    clientRequestId: (() => {
      const rawReqId = String(body.clientRequestId || body.requestId || '').trim();
      return /^[A-Za-z0-9_-]{8,64}$/.test(rawReqId) ? rawReqId : null;
    })(),
  };
}

/**
 * Which in-app approval a claim needs before it reaches Accounts (pure).
 * Works on normalized input and on stored claims.
 * Strict Priority Order:
 * 1. FULL_PAYMENT (when fullPayment.requested is true — single approval flow covers everything).
 * 2. Claims with CFO Approval ON and Pay Limit OFF (e.g. STOCK_PURCHASE by default) -> always 'OTHER_EXPENSE'.
 * 3. Claims with Pay Limit Set ON (e.g. OTHER by default, or any claim type where Pay Limit is toggled ON):
 *    - if amount <= directLimit -> 'NONE' (direct to Accounts)
 *    - if amount > directLimit (or no directLimit) -> 'OTHER_EXPENSE' (Reporting Manager approval).
 */
function approvalKindFor(src = {}, options = {}) {
  // 1st Priority: Full Payment always wins for any claim
  if (src.fullPayment?.requested) return 'FULL_PAYMENT';

  const payLimitCfg = resolvePayLimitConfig(src, options);
  const cfoCfg = resolveCfoApprovalConfig(src, options);

  const payLimitTypes = new Set(
    payLimitCfg.enabled !== false
      ? (payLimitCfg.applicableClaimTypes || []).map((t) => normalizeClaimTypeCode(t)).filter(Boolean)
      : []
  );
  const cfoTypes = new Set(
    cfoCfg.enabled !== false
      ? (cfoCfg.applicableClaimTypes || []).map((t) => normalizeClaimTypeCode(t)).filter(Boolean)
      : []
  );

  // If Lodging claim and neither LODGING nor FOOD (when includeFood is active) has Pay Limit or CFO approval enabled, return 'NONE'
  const isLodgingMode = String(src.claimMode || '').toUpperCase() === 'LODGING';
  if (
    isLodgingMode &&
    !payLimitTypes.has('LODGING') &&
    !cfoTypes.has('LODGING') &&
    !(src.includeFood && (payLimitTypes.has('FOOD') || cfoTypes.has('FOOD')))
  ) {
    return 'NONE';
  }

  const entries = Array.isArray(src.entries) ? src.entries : [];
  const items = (src.employeeClaims || []).flatMap((ec) => ec?.items || []);
  const typeAmounts = [];

  if (entries.length > 0) {
    entries.forEach((e) => {
      if (!e) return;
      const code = normalizeClaimTypeCode(e.expenseType || e.claimType, e.otherSubType);
      if (code) typeAmounts.push({ code, amount: Number(e.requestedAmount) || 0 });
    });
  } else if (items.length > 0) {
    const byType = new Map();
    items.forEach((it) => {
      if (!it) return;
      const code = normalizeClaimTypeCode(it.expenseType || it.claimType, it.otherSubType);
      if (!code) return;
      byType.set(code, round2((byType.get(code) || 0) + (Number(it.requestedAmount) || 0)));
    });
    byType.forEach((amount, code) => typeAmounts.push({ code, amount }));
  }

  if (typeAmounts.length === 0) {
    const topCode = normalizeClaimTypeCode(
      src.expenseType || src.claimType || (isLodgingMode ? 'LODGING' : ''),
      src.otherSubType
    );
    if (topCode) {
      typeAmounts.push({ code: topCode, amount: Number(src.requestedAmount ?? src.grandRequested) || 0 });
    }
  }

  if (isLodgingMode && src.includeFood) {
    const foodAmt = Array.isArray(src.foodEntries)
      ? round2(src.foodEntries.reduce((s, f) => s + (Number(f?.requestedAmount) || 0), 0))
      : 0;
    if (foodAmt > 0 || !typeAmounts.some((ta) => ta.code === 'FOOD')) {
      typeAmounts.push({ code: 'FOOD', amount: foodAmt });
    }
  }

  // 2nd Priority: Claim types with CFO Approval ON and Pay Limit OFF always require approval
  const hasUnconditionalApproval = typeAmounts.some(
    (ta) => cfoTypes.has(ta.code) && !payLimitTypes.has(ta.code)
  );
  if (hasUnconditionalApproval) {
    return 'OTHER_EXPENSE';
  }

  // 3rd Priority: Claim types where "Pay Limit Set" is ON
  const payLimitEntries = typeAmounts.filter((ta) => payLimitTypes.has(ta.code));
  if (payLimitEntries.length === 0) {
    return 'NONE';
  }

  const maxPayLimitAmount = Math.max(0, ...payLimitEntries.map((ta) => Number(ta.amount) || 0));

  let directLimit = options.directLimit !== undefined ? options.directLimit : src.policySnapshot?.directAccountLimit;
  if (directLimit === undefined || directLimit === null) {
    const rawRules =
      options.approvalLimitRules ||
      options.policy?.approvalLimitRules ||
      options.policyConfig?.approvalLimitRules ||
      src.policySnapshot?.approvalLimitRules ||
      src.approvalLimitRules;
    if (Array.isArray(rawRules) && rawRules.length > 0) {
      const targetUser = options.user || src.submittedBy || null;
      const { resolveDirectAccountLimit } = require('./approverService');
      directLimit = resolveDirectAccountLimit(targetUser, rawRules);
    }
  }

  if (
    directLimit !== null &&
    directLimit !== undefined &&
    Number(directLimit) > 0 &&
    maxPayLimitAmount > 0 &&
    maxPayLimitAmount <= Number(directLimit)
  ) {
    return 'NONE';
  }

  return 'OTHER_EXPENSE';
}

const isValidFileUrl = (url) => /^https?:\/\/\S+$/i.test(url) || /^\/uploads\/\S+$/i.test(url);

/**
 * Field-level validation. Returns [{ field, code, message, required? }].
 * `required` errors are skipped for drafts so a half-filled form can be saved.
 */
function validateClaimInput(input, { policyConfig, typeConfig, foodTypeConfig = null, today = todayDateOnly(), isDraft = false, user = null, isManagement = undefined, maxPastDaysNormal = null }) {
  const errors = [];
  const add = (field, code, message, required = false) => errors.push({ field, code, message, required });
  const { claimRules, receiptRules, fullPaymentRules } = policyConfig;

  if (!['NORMAL', 'LODGING'].includes(input.claimMode)) {
    add('claimMode', 'INVALID_MODE', 'Invalid claim mode. Please choose Expense Claim or Lodging Expense Claim.');
  }

  // Dates
  if (input.claimMode === 'NORMAL') {
    if (!input.claimDate) {
      if (input.rawDates?.claimDate) add('claimDate', 'INVALID_DATE', 'Please select a valid claim date.');
      else add('claimDate', 'CLAIM_DATE_REQUIRED', 'Please select the claim date.', true);
    } else if (!claimRules.allowFutureDates && input.claimDate > today) {
      add('claimDate', 'FUTURE_DATE', 'Claim date cannot be in the future.');
    } else if (Number.isInteger(maxPastDaysNormal) && maxPastDaysNormal >= 0 && input.claimDate < addDays(today, -maxPastDaysNormal)) {
      const msg = maxPastDaysNormal === 0
        ? "For a normal claim, you can only select today's date."
        : `For a normal claim, you can only select a date within the previous ${maxPastDaysNormal} day${maxPastDaysNormal === 1 ? '' : 's'}.`;
      add('claimDate', 'PAST_DATE_LIMIT_EXCEEDED', msg);
    }
  }
  if (input.claimMode === 'LODGING') {
    if (input.lodgingType && !LODGING_TYPES.includes(input.lodgingType)) {
      add('lodgingType', 'LODGING_TYPE_INVALID', 'Lodging Type must be either Day Allowance or Lodging Claim.');
    }
    if (input.lodgingType === 'DAY_ALLOWANCE') {
      if (!input.fromDate) {
        if (input.rawDates?.dayDate || input.rawDates?.fromDate) add('fromDate', 'INVALID_DATE', 'Please select a valid Date.');
        else add('fromDate', 'FROM_DATE_REQUIRED', 'Please select the Date for Day Allowance.', true);
      } else if (!claimRules.allowFutureDates && input.fromDate > today) {
        add('fromDate', 'FUTURE_DATE', 'Date cannot be in the future.');
      } else if (Number.isInteger(maxPastDaysNormal) && maxPastDaysNormal >= 0 && input.fromDate < addDays(today, -maxPastDaysNormal)) {
        const msg = maxPastDaysNormal === 0
          ? "For a Day Allowance claim, you can only select today's date."
          : `For a Day Allowance claim, you can only select a date within the previous ${maxPastDaysNormal} day${maxPastDaysNormal === 1 ? '' : 's'}.`;
        add('fromDate', 'PAST_DATE_LIMIT_EXCEEDED', msg);
      }
    } else {
      if (!input.fromDate) {
        if (input.rawDates?.fromDate) add('fromDate', 'INVALID_DATE', 'Please select a valid From Date.');
        else add('fromDate', 'FROM_DATE_REQUIRED', 'Please select the From Date.', true);
      }
      if (!input.toDate) {
        if (input.rawDates?.toDate) add('toDate', 'INVALID_DATE', 'Please select a valid To Date.');
        else add('toDate', 'TO_DATE_REQUIRED', 'Please select the To Date.', true);
      }
      if (input.fromDate && input.toDate) {
        if (input.toDate < input.fromDate) {
          add('toDate', 'INVALID_DATE_RANGE', 'To Date cannot be earlier than From Date.');
        } else if (nightsBetween(input.fromDate, input.toDate) < 1) {
          add('toDate', 'INVALID_DATE_RANGE', 'From Date and To Date cannot be the same date. Please select a To Date after From Date.');
        } else {
          const nights = nightsBetween(input.fromDate, input.toDate);
          if (claimRules.maxLodgingNights > 0 && nights > claimRules.maxLodgingNights) {
            add('toDate', 'INVALID_DATE_RANGE', `A single lodging claim can cover at most ${claimRules.maxLodgingNights} nights.`);
          }
        }
        if (!claimRules.allowFutureDates && (input.fromDate > today || input.toDate > today)) {
          if (input.fromDate > today) add('fromDate', 'FUTURE_DATE', 'From Date cannot be in the future.');
          if (input.toDate > today) add('toDate', 'FUTURE_DATE', 'To Date cannot be in the future.');
        }
      }
    }
  }

  // Stay Type (standard LODGING only — Day Allowance always applies the IN_HOTEL rule)
  if (input.claimMode === 'LODGING' && input.lodgingType !== 'DAY_ALLOWANCE') {
    if (!input.stayType) {
      add('stayType', 'STAY_TYPE_REQUIRED', 'Please select the Stay Type (In Hotel or At Relative).', true);
    } else if (!STAY_TYPES.includes(input.stayType)) {
      add('stayType', 'STAY_TYPE_INVALID', 'Stay Type must be either In Hotel or At Relative.');
    }
  }

  // Employees
  const maxEmp = Number(claimRules.maxEmployeesPerClaim) || 20;
  const n = input.numberOfEmployees;
  if (!Number.isInteger(n) || n < 1) {
    add('numberOfEmployees', 'EMPLOYEE_COUNT_INVALID', 'Number of employees must be at least 1.', n === 0);
  } else if (n > maxEmp) {
    add('numberOfEmployees', 'EMPLOYEE_COUNT_INVALID', `A claim can include at most ${maxEmp} employees.`);
  } else if (input.employeeIds.length > n) {
    add('employeeIds', 'EMPLOYEE_COUNT_MISMATCH', `You selected ${input.employeeIds.length} employees but No. of Employees is ${n}.`);
  } else if (input.employeeIds.length === 0) {
    add('employeeIds', 'EMPLOYEE_REQUIRED', 'Please select at least one employee.', true);
  } else if (input.employeeIds.length < n) {
    add('employeeIds', 'EMPLOYEE_COUNT_MISMATCH', 'Please select all required employees.', true);
  }
  if (input.employeeIds.some((id) => !mongoose.Types.ObjectId.isValid(id))) {
    add('employeeIds', 'EMPLOYEE_NOT_FOUND', 'One or more selected employees are invalid.');
  }

  // Customer / destination
  if (!input.customerName) add('customerName', 'CUSTOMER_REQUIRED', 'Please enter the customer name.', true);
  else if (input.customerName.length > MAX_TEXT.customerName) add('customerName', 'TOO_LONG', `Customer name can be at most ${MAX_TEXT.customerName} characters.`);
  if (!input.destinationCity) add('destinationCity', 'DESTINATION_REQUIRED', 'Please enter the destination city.', true);
  else if (input.destinationCity.length > MAX_TEXT.destinationCity) add('destinationCity', 'TOO_LONG', `Destination city can be at most ${MAX_TEXT.destinationCity} characters.`);

  // Expense type (must belong to this mode)
  if (!input.expenseType) {
    add('expenseType', 'EXPENSE_TYPE_REQUIRED', 'Please select the expense type.', true);
  } else if (!typeConfig) {
    add('expenseType', 'EXPENSE_TYPE_INVALID', 'The selected expense type is not available.');
  } else if (['NORMAL', 'LODGING'].includes(input.claimMode) && typeConfig.claimMode !== input.claimMode) {
    add('expenseType', 'EXPENSE_TYPE_MODE', typeConfig.claimMode === 'LODGING'
      ? `${typeConfig.name} must be claimed through Lodging Expense Claim.`
      : `${typeConfig.name} cannot be claimed in Lodging Expense Claim. Use Expense Claim instead.`);
  }

  // Amount
  const isRelativeStay = input.claimMode === 'LODGING' && input.stayType === 'WITH_RELATIVE';
  if (isRelativeStay) {
    // Amount is the server-calculated relative-stay entitlement; nothing is typed by the employee
  } else if (input.requestedAmount === null) {
    add('requestedAmount', 'AMOUNT_REQUIRED', 'Please enter the amount.', true);
  } else if (!Number.isFinite(input.requestedAmount)) {
    add('requestedAmount', 'AMOUNT_INVALID', 'Please enter a valid amount.');
  } else if (input.requestedAmount < 0) {
    add('requestedAmount', 'AMOUNT_NEGATIVE', 'Amount cannot be negative.');
  } else if (input.requestedAmount === 0) {
    add('requestedAmount', 'AMOUNT_ZERO', 'Amount must be greater than zero.', true);
  } else if (input.requestedAmount > MAX_AMOUNT) {
    add('requestedAmount', 'AMOUNT_TOO_HIGH', `Amount cannot exceed ${formatINR(MAX_AMOUNT)}.`);
  } else if (typeConfig && typeConfig.maxClaimAmount > 0 && input.requestedAmount > typeConfig.maxClaimAmount) {
    add('requestedAmount', 'AMOUNT_ABOVE_MAX', `${typeConfig.name} claims cannot exceed ${formatINR(typeConfig.maxClaimAmount)} per claim.`);
  }

  // Remark
  const minR = Number(claimRules.remarkMinLength) || 0;
  const maxR = Math.max(Number(claimRules.remarkMaxLength) || 500, 500);
  if (!input.remark) add('remark', 'REMARK_REQUIRED', 'Please enter the remark / purpose.', true);
  else if (input.remark.length < minR) add('remark', 'REMARK_TOO_SHORT', `Remark must be at least ${minR} characters.`);
  else if (input.remark.length > maxR) add('remark', 'REMARK_TOO_LONG', `Remark can be at most ${maxR} characters.`);

  // Receipts (no whole-claim image count limit; max 7 images per individual entry)
  const allowed = receiptRules.allowedMimeTypes.map((t) => String(t).toLowerCase());
  const maxPerEntry = MAX_FILES_PER_ENTRY;
  const svcEntries = input.entries || [];
  const isConveyanceEntry = (e) => String(e.expenseType || '').toUpperCase() === 'CONVEYANCE';
  // Own Vehicle travel (KM_RATE) uses the Local Conveyance proofs (photos) instead of bills
  const isKmBasedEntry = (e) => isConveyanceEntry(e) || e.travelWorkflow === 'KM_RATE';
  const allConveyance = svcEntries.length > 0 && svcEntries.every(isKmBasedEntry);
  // Local Conveyance has no bills/proofs (number plate + Start/End KM instead)
  const receiptsRequired = !isRelativeStay && !allConveyance && Boolean(typeConfig ? typeConfig.proofRequired === true : receiptRules.required);
  const checkFiles = (files, field) => {
    files.forEach((f) => {
      if (!isValidFileUrl(f.url)) add(field, 'UPLOAD_INCOMPLETE', `"${f.name}" has not finished uploading. Please retry or remove it.`);
      else if (/receipts$/.test(field) && f.type && !allowed.includes(f.type)) add(field, 'UNSUPPORTED_FILE', `"${f.name}" is not a supported file type.`);
    });
  };
  if (receiptsRequired && input.receipts.length === 0) {
    add('receipts', 'RECEIPT_REQUIRED', 'Please attach at least one bill or receipt.', true);
  }
  if (svcEntries.length > 0) {
    svcEntries.forEach((e, idx) => {
      const p = svcEntries.length > 1 ? `entries[${idx}].` : '';
      const entryLabel = svcEntries.length > 1 ? `Entry #${idx + 1}: ` : '';
      const entryImageCount =
        (e.receipts || []).length +
        (e.numberPlatePhotos || []).length +
        (e.startKmPhotos || []).length +
        (e.endKmPhotos || []).length;
      if (entryImageCount > maxPerEntry) {
        add(`${p}receipts`, 'TOO_MANY_FILES', `${entryLabel}You can attach a maximum of ${maxPerEntry} images per entry.`);
      }
      checkFiles(e.receipts || [], `${p}receipts`);
    });
    if (svcEntries.every((e) => !(e.receipts || []).length)) {
      checkFiles(input.receipts, 'receipts');
    }
  } else {
    if (input.receipts.length > maxPerEntry) {
      add('receipts', 'TOO_MANY_FILES', `You can attach a maximum of ${maxPerEntry} images per entry.`);
    }
    checkFiles(input.receipts, 'receipts');
  }

  // Lodging form — Food section (one or more food bills over the same date range)
  if (input.claimMode === 'LODGING' && input.includeFood) {
    const foodEntries = input.foodEntries || [];
    if (!foodEntries.length) add('foodEntries', 'FOOD_ENTRY_REQUIRED', 'Please add at least one Food entry or switch off the Food claim.', true);
    foodEntries.forEach((f, i) => {
      const p = `foodEntries[${i}].`;
      const label = `Food entry #${i + 1}`;
      if (f.requestedAmount === null) add(`${p}requestedAmount`, 'AMOUNT_REQUIRED', `Please enter the amount for ${label}.`, true);
      else if (!Number.isFinite(f.requestedAmount)) add(`${p}requestedAmount`, 'AMOUNT_INVALID', `Please enter a valid amount for ${label}.`);
      else if (f.requestedAmount < 0) add(`${p}requestedAmount`, 'AMOUNT_NEGATIVE', `${label}: amount cannot be negative.`);
      else if (f.requestedAmount === 0) add(`${p}requestedAmount`, 'AMOUNT_ZERO', `${label}: amount must be greater than zero.`, true);
      else if (f.requestedAmount > MAX_AMOUNT) add(`${p}requestedAmount`, 'AMOUNT_TOO_HIGH', `${label}: amount cannot exceed ${formatINR(MAX_AMOUNT)}.`);
      if (!f.remark || !String(f.remark).trim()) {
        add(`${p}remark`, 'FOOD_REMARK_REQUIRED', `Please enter the remark for ${label}.`, true);
      }
      if ((f.receipts || []).length > maxPerEntry) add(`${p}receipts`, 'TOO_MANY_FILES', `${label}: you can attach a maximum of ${maxPerEntry} images per entry.`);
      checkFiles(f.receipts || [], `${p}receipts`);
    });
    if (foodTypeConfig && foodTypeConfig.proofRequired === true && foodEntries.length && foodEntries.every((f) => !(f.receipts || []).length)) {
      add('foodEntries', 'FOOD_RECEIPT_REQUIRED', 'Please attach at least one food bill or receipt.', true);
    }
  }

  // Local Conveyance: photo of Vehicle Number Plate, Start KM and End KM (odometer)
  if (input.claimMode === 'NORMAL') {
    const photoLabels = { numberPlatePhotos: 'vehicle number plate', startKmPhotos: 'Start KM (odometer)', endKmPhotos: 'End KM (odometer)' };
    const photoCodes = { numberPlatePhotos: 'NUMBER_PLATE_PHOTO_REQUIRED', startKmPhotos: 'START_KM_PHOTO_REQUIRED', endKmPhotos: 'END_KM_PHOTO_REQUIRED' };
    svcEntries.forEach((e, idx) => {
      if (!isConveyanceEntry(e)) return;
      const p = svcEntries.length > 1 ? `entries[${idx}].` : '';
      CONVEYANCE_PHOTO_FIELDS.forEach((field) => {
        const list = e[field] || [];
        if (list.length === 0) add(`${p}${field}`, photoCodes[field], `Please upload the ${photoLabels[field]} photo for Local Conveyance.`, true);
        else checkFiles(list, `${p}${field}`);
      });
    });
  }

  // Service Report (Required for Lodging claims, and for Normal claims when Visit is selected)
  const isClaimVisit = input.visitType === 'VISIT' || input.isVisit === true || svcEntries.some(e => e.visitType === 'VISIT' || e.isVisit === true);
  const requiresServiceReport = input.claimMode === 'LODGING' || (input.claimMode === 'NORMAL' && isClaimVisit);
  if (requiresServiceReport) {
    if (!input.serviceReports || input.serviceReports.length === 0) {
      const msg = input.claimMode === 'LODGING'
        ? 'Please upload at least one Service Report for lodging claim.'
        : 'Visit option is selected. Please upload at least one Service Report for your claim.';
      add('serviceReports', 'SERVICE_REPORT_REQUIRED', msg, true);
    } else {
      checkFiles(input.serviceReports, 'serviceReports');
    }
  }

  // Full payment (approval proof replaced by in-app Management approval)
  if (input.fullPayment.requested) {
    if (!fullPaymentRules.enabled) {
      add('fullPayment', 'FULL_PAYMENT_DISABLED', 'Full payment requests are not enabled for your company.');
    } else {
      if (!input.fullPayment.reason) add('fullPayment.reason', 'FULL_PAYMENT_REASON_REQUIRED', 'Please provide the reason for full payment.', true);
      else if (input.fullPayment.reason.length > MAX_TEXT.fullPaymentReason) add('fullPayment.reason', 'TOO_LONG', `Full payment reason can be at most ${MAX_TEXT.fullPaymentReason} characters.`);
    }
  }

  // Approver: Management user (full payment) or Reporting Manager (OTHER / STOCK_PURCHASE expense)
  // For Management users, approval is not applicable; claims route directly to Accounts.
  const isMgmt = typeof isManagement === 'boolean'
    ? isManagement
    : Boolean(user && require('./expenseAccess').isManagementUser(user));
  const approvalKind = isMgmt ? 'NONE' : approvalKindFor(input, { policyConfig, user });
  if (approvalKind !== 'NONE') {
    if (!input.approverId) {
      add('approverId', 'APPROVER_REQUIRED', approvalKind === 'FULL_PAYMENT'
        ? 'Please select the Management user who will approve the full payment.'
        : 'Please select the Reporting Manager who will approve this Other expense.', true);
    } else if (!mongoose.Types.ObjectId.isValid(input.approverId)) {
      add('approverId', 'APPROVER_INVALID', 'The selected approver is invalid.');
    }
  }

  // Stock Purchase & Other expense validation in NORMAL claim mode
  const validateOtherEntry = (ent, prefix = '') => {
    const eType = String(ent.expenseType || '').toUpperCase();
    if (eType === 'STOCK_PURCHASE') {
      if (!ent.barcodeNumber || !ent.barcodeNumber.trim()) {
        add(`${prefix}barcodeNumber`, 'BARCODE_REQUIRED', 'Barcode number is required for Stock Purchase expense.', true);
      }
      if (!ent.quantity || !String(ent.quantity).trim()) {
        add(`${prefix}quantity`, 'QUANTITY_REQUIRED', 'Quantity is required for Stock Purchase expense.', true);
      }
    } else if (eType === 'OTHER') {
      const sub = String(ent.otherSubType || 'NORMAL').toUpperCase();
      if (sub === 'PURCHASE') {
        add(`${prefix}otherSubType`, 'PURCHASE_MOVED_TO_STOCK_PURCHASE', 'Purchase claims must be submitted under Stock Purchase, not Other Claim.');
      } else if (sub !== 'NORMAL') {
        add(`${prefix}otherSubType`, 'INVALID_OTHER_SUBTYPE', 'Other expense must be a normal claim.');
      }
    }
  };

  if (input.claimMode === 'NORMAL') {
    if (Array.isArray(input.entries) && input.entries.length > 0) {
      input.entries.forEach((ent, idx) => {
        validateOtherEntry(ent, input.entries.length > 1 ? `entries[${idx}].` : '');
      });
    } else if (['OTHER', 'STOCK_PURCHASE'].includes(String(input.expenseType || '').toUpperCase())) {
      validateOtherEntry(input, '');
    }
  }

  // Drafts skip all * required fields, upload, and typing restrictions; all rules apply on submit.
  const DRAFT_BLOCKING_CODES = new Set(['INVALID_MODE', 'AMOUNT_NEGATIVE', 'STAY_TYPE_INVALID', 'INVALID_DATE']);
  return isDraft ? errors.filter((e) => !e.required && DRAFT_BLOCKING_CODES.has(e.code)) : errors;
}

// ─── Amounts (pure) ─────────────────────────────────────────────────────────

/** Split an amount into n parts (paise accurate, remainder on the last part). */
function splitAmount(total, n) {
  const paise = Math.round(Number(total || 0) * 100);
  const base = Math.floor(paise / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? paise - base * (n - 1) : base) / 100);
}

/** Payable = policy-allowed amount, or the approved full-payment amount (rounded to whole rupees). */
function computePayable(claim) {
  const fp = claim.fullPayment || {};
  if (fp.requested && fp.status === 'APPROVED') return roundRupee(fp.approvedAmount || claim.grandRequested || 0);
  return roundRupee(claim.grandAllowed || 0);
}

/**
 * Status after a successful submit:
 * - Full Payment requested  -> APPROVAL_PENDING (selected Management user approves)
 * - OTHER expense (no FP)   -> APPROVAL_PENDING (selected Reporting Manager approves)
 * - otherwise               -> SUBMITTED ("Pending" in the Accounts queue)
 * After approval the claim moves to SUBMITTED; Accounts then marks it PAID or REJECTED.
 * Full payment amount only becomes payable once Management approves it.
 */
function routeSubmission(claim, { now = new Date(), isManagement = false, user = null, bypassManagement = null } = {}) {
  const fp = claim.fullPayment || {};
  // 2nd approval (CFO / Finance Head) starts fresh on every (re)submission; it is
  // requested only after the 1st approval (see expenseApproval.controller).
  claim.financeApproval = {
    approver: null, approverName: '', status: 'NOT_REQUIRED', requestedAt: null, decidedAt: null, remarks: '',
  };
  const isMgmt = bypassManagement !== null && bypassManagement !== undefined
    ? Boolean(bypassManagement)
    : Boolean(
      isManagement ||
      (user && require('./expenseAccess').isManagementUser(user)) ||
      (claim.submittedBy && require('./expenseAccess').isManagementUser(claim.submittedBy))
    );

  if (isMgmt) {
    if (fp.requested) {
      fp.requestedAt = fp.requestedAt || now;
      fp.status = 'APPROVED';
      fp.approvedAmount = round2(claim.grandRequested || 0);
      const subUser = user || claim.submittedBy || {};
      fp.decidedBy = subUser._id || null;
      fp.decidedByName = subUser.name || 'Management';
      fp.decidedAt = now;
      fp.decisionRemarks = 'Approval not applicable for Management user';
    } else {
      fp.status = 'NOT_REQUESTED';
      fp.approvedAmount = 0;
    }
    claim.fullPayment = fp;
    claim.managerApproval = {
      kind: 'NONE',
      approver: (user && user._id) || (claim.submittedBy && claim.submittedBy._id) || null,
      approverName: (user && user.name) || (claim.submittedBy && claim.submittedBy.name) || 'Management',
      approverRole: 'MANAGEMENT',
      status: 'APPROVED',
      requestedAt: now,
      decidedAt: now,
      remarks: 'Approval not applicable for Management user',
    };
    claim.status = 'SUBMITTED';
    claim.approvalRequired = false;
    claim.approvalFlow = 'NONE';
    claim.paymentStatus = 'PENDING';
    claim.payableAmount = computePayable(claim);
    if (!claim.submittedAt) claim.submittedAt = now;
    return claim;
  }

  const prev = claim.managerApproval || {};
  const computedKind = approvalKindFor(claim, { user });
  const hasExplicitCrossVp = Boolean(prev.approverRole === 'DEPARTMENTAL_VP' && prev.approver);
  const kind = computedKind !== 'NONE'
    ? computedKind
    : (hasExplicitCrossVp ? (prev.kind && prev.kind !== 'NONE' ? prev.kind : 'OTHER_EXPENSE') : 'NONE');
  if (fp.requested) {
    fp.requestedAt = fp.requestedAt || now;
    fp.status = 'PENDING';
    fp.approvedAmount = 0;
    fp.decidedBy = null;
    fp.decidedByName = '';
    fp.decidedAt = null;
    fp.decisionRemarks = '';
  } else {
    fp.status = 'NOT_REQUESTED';
    fp.approvedAmount = 0;
  }
  claim.fullPayment = fp;

  if (kind !== 'NONE') {
    const prevSlots = Array.isArray(prev.approvers) && prev.approvers.length > 0
      ? prev.approvers.map((s, idx) => ({
          approver: s.approver?._id || s.approver,
          approverName: s.approverName || '',
          approverRole: s.approverRole || prev.approverRole || 'DEPARTMENTAL_VP',
          isPrimary: s.isPrimary !== undefined ? !!s.isPrimary : idx === 0,
          status: 'PENDING',
          decidedBy: null,
          decidedByName: '',
          decidedAt: null,
          remarks: '',
        }))
      : [];
    claim.managerApproval = {
      kind,
      approver: prev.approver || null,
      approverName: prev.approverName || '',
      approverRole: prev.approverRole || (kind === 'FULL_PAYMENT' ? 'MANAGEMENT' : 'REPORTING_MANAGER'),
      approvers: prevSlots,
      status: 'PENDING',
      requestedAt: now,
      decidedAt: null,
      remarks: '',
    };
    claim.status = 'APPROVAL_PENDING';
    claim.approvalRequired = true;
  } else {
    claim.managerApproval = {
      kind: 'NONE', approver: null, approverName: '', approverRole: '', approvers: [], status: 'NOT_REQUIRED', requestedAt: null, decidedAt: null, remarks: '',
    };
    claim.status = 'SUBMITTED';
    claim.approvalRequired = false;
  }
  claim.approvalFlow = 'NONE';
  claim.paymentStatus = 'PENDING';
  claim.payableAmount = computePayable(claim);
  if (!claim.submittedAt) claim.submittedAt = now;
  return claim;
}

/**
 * Deadline evaluation (pure).
 * DEADLINE RULES have been removed from the expense management system — claims never expire.
 */
function evaluateDeadline({ deadlineRules, anchor, stillAway, now = new Date() }) {
  return { claimEligibleUntil: null, expired: false, warnings: [] };
}

// ─── DB-backed helpers ──────────────────────────────────────────────────────

const ACTIVE_USER_EXCLUDED = ['INACTIVE', 'inactive', 'DISABLED', 'TERMINATED', 'SUSPENDED', 'LOCKED'];

async function loadEmployees(companyId, ids) {
  if (!ids.length) return [];
  const filter = { _id: { $in: ids } };
  if (companyId) filter.companyId = companyId;
  const users = await User.find(filter)
    .select('name employeeIdCode department designation workingPlace levelRef gradeRef levelNumber gradeCode role roleCode roleLevel isTeamLead reportsTo approver status companyId')
    .populate('levelRef')
    .populate('gradeRef')
    .lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return ids.map((id) => byId.get(String(id))).filter(Boolean);
}

/** Outstation evidence from attendance/GPS (Attendance.wasOutstation is sticky per day). */
async function getOutstationInfo(employeeId, start, end) {
  const records = await Attendance.find({ user: employeeId, date: { $gte: start } })
    .sort({ date: 1 })
    .limit(120)
    .select('date isOutstation wasOutstation outstationReturnedAt')
    .lean();
  const isOut = (r) => !!(r.wasOutstation || r.isOutstation);
  const inRange = records.filter((r) => r.date <= end);
  const days = inRange.filter(isOut).length;
  const info = { verified: days > 0, days, returnDate: null, stillAway: false };
  if (!info.verified) return info;

  let sawOutstation = false;
  for (const r of records) {
    if (isOut(r)) {
      sawOutstation = true;
      // Returned to the work location on/after the claimed period -> period ends that day
      if (r.outstationReturnedAt && r.date >= end) {
        info.returnDate = parseDateOnly(r.outstationReturnedAt);
        return info;
      }
    } else if (sawOutstation && r.date > end) {
      info.returnDate = r.date; // first normal (in-office) attendance after the trip
      return info;
    }
  }
  const last = records[records.length - 1];
  info.stillAway = !!last && isOut(last) && !last.outstationReturnedAt;
  if (!info.stillAway) info.returnDate = end;
  return info;
}

const empLabel = (e) => `${e.name || 'Employee'}${e.employeeIdCode ? ` (${e.employeeIdCode})` : ''}`;

/**
 * Server-side business rules: duplicates (NORMAL), overlap (LODGING), outstation, deadline.
 */
async function evaluateBusinessRules({ companyId, input, typeConfig, employees, policyConfig, excludeClaimId, actor, actorIsSuperAdmin, now = new Date() }) {
  const errors = [];
  const add = (field, code, message, extra = {}) => errors.push({ field, code, message, ...extra });
  const code = typeConfig.code;
  const typeName = typeConfig.name;
  const isNormal = input.claimMode === 'NORMAL';
  const start = isNormal ? input.claimDate : input.fromDate;
  const end = isNormal ? input.claimDate : input.toDate;
  const base = { companyId, status: { $nin: NON_BLOCKING_STATUSES } };
  if (excludeClaimId) base._id = { $ne: excludeClaimId };
  const singleEmp = employees.length === 1 && String(employees[0]._id) === String(actor);

  for (const emp of employees) {
    const who = singleEmp ? '' : ` for ${empLabel(emp)}`;
    const isLodgingType = code === 'LODGING' || typeConfig.category === 'LODGING';

    // Normal claims (including FOOD) allow multiple submissions on the same date; FOOD is capped by
    // each employee's remaining daily food entitlement via getFoodConsumption().
    if (isNormal && isLodgingType && typeConfig.sameDateLimit > 0) {
      const count = await ExpenseClaim.countDocuments({
        ...base,
        $or: [
          { claimType: code, claimDate: start, 'employeeClaims.employee.employeeId': emp._id },
          // Claims created before claimDate existed: match the item date
          {
            claimDate: null,
            employeeClaims: {
              $elemMatch: {
                'employee.employeeId': emp._id,
                items: { $elemMatch: { expenseType: code, expenseDate: { $gte: new Date(start.getTime() - 330 * 60000), $lt: addDays(start, 1) } } },
              },
            },
          },
        ],
      });
      if (count >= typeConfig.sameDateLimit) {
        add('expenseType', `DUPLICATE_${code}`, typeConfig.sameDateLimit === 1
          ? `${typeName} expense has already been claimed${who} for ${formatDate(start)}.`
          : `${typeName} expense can be claimed only ${typeConfig.sameDateLimit} times per day${who}; limit reached for ${formatDate(start)}.`);
      }
    }

    // Lodging overlap is about nights (or single-day Day Allowance): checkout day = next check-in day is not an overlap.
    if (!isNormal && isLodgingType && !typeConfig.allowOverlap && input.lodgingType === 'DAY_ALLOWANCE' && start) {
      const existing = await ExpenseClaim.findOne({
        ...base,
        claimMode: 'LODGING',
        claimType: code,
        'employeeClaims.employee.employeeId': emp._id,
        $or: [
          { lodgingType: 'DAY_ALLOWANCE', fromDate: start },
          { numberOfNights: { $gt: 0 }, fromDate: { $lte: start }, toDate: { $gt: start } },
        ],
      }).select('claimNumber lodgingType fromDate toDate').lean();
      if (existing) {
        const msg = existing.lodgingType === 'DAY_ALLOWANCE'
          ? `Day Allowance has already been claimed${who} for ${formatDate(start)}.`
          : `Day Allowance on ${formatDate(start)} overlaps with an existing ${typeName.toLowerCase()} claim${who} from ${formatDate(existing.fromDate)} to ${formatDate(existing.toDate)}.`;
        add('fromDate', `${code}_OVERLAP`, msg, { claimNumber: existing.claimNumber });
      }
    } else if (!isNormal && isLodgingType && !typeConfig.allowOverlap && nightsBetween(start, end) > 0) {
      const existing = await ExpenseClaim.findOne({
        ...base,
        claimMode: 'LODGING',
        claimType: code,
        'employeeClaims.employee.employeeId': emp._id,
        $or: [
          { numberOfNights: { $gt: 0 }, fromDate: { $lt: end }, toDate: { $gt: start } },
          { lodgingType: 'DAY_ALLOWANCE', fromDate: { $gte: start, $lt: end } },
        ],
      }).select('claimNumber lodgingType fromDate toDate').lean();
      if (existing) {
        const msg = existing.lodgingType === 'DAY_ALLOWANCE'
          ? `${typeName} claim overlaps with an existing Day Allowance claim${who} on ${formatDate(existing.fromDate)}.`
          : `${typeName} claim overlaps with an existing ${typeName.toLowerCase()} claim${who} from ${formatDate(existing.fromDate)} to ${formatDate(existing.toDate)}.`;
        add('fromDate', `${code}_OVERLAP`, msg, { claimNumber: existing.claimNumber });
      }
    }
  }

  // Outstation evidence: primary employee (filer if on the claim) drives the deadline anchor.
  const outstationByEmp = {};
  for (const emp of employees) {
    const outEnd = isNormal || end <= start ? end : addDays(end, -1);
    outstationByEmp[String(emp._id)] = await getOutstationInfo(emp._id, start, outEnd);
    if (typeConfig.requiresOutstation && !outstationByEmp[String(emp._id)].verified) {
      add('expenseType', 'OUTSTATION_REQUIRED', isNormal
        ? `Attendance does not show outstation duty${singleEmp ? '' : ` for ${empLabel(emp)}`} on ${formatDate(start)}. ${typeName} can only be claimed for outstation days.`
        : `Attendance does not show outstation duty${singleEmp ? '' : ` for ${empLabel(emp)}`} between ${formatDate(start)} and ${formatDate(end)}.`);
    }
  }
  const primary = employees.find((e) => String(e._id) === String(actor)) || employees[0];
  const outstation = outstationByEmp[String(primary._id)];

  const anchor = outstation.verified && outstation.returnDate && outstation.returnDate > end ? outstation.returnDate : end;
  const deadline = evaluateDeadline({ deadlineRules: policyConfig.deadlineRules, anchor, stillAway: outstation.verified && outstation.stillAway, now });

  return {
    errors,
    outstation: { verified: outstation.verified, days: outstation.days, returnDate: outstation.returnDate },
    claimEligibleUntil: deadline.claimEligibleUntil,
    deadlineWarnings: deadline.warnings,
    deadlineOverridden: false,
  };
}

/**
/**
 * Compute lodging stay budget according to official FAQ policy rules:
 * - 1 employee: 100% of individual entitlement
 * - 2 employees: 75% of combined allowed budget of both (Section B)
 * - 3 employees: combined of highest and lowest allowance amongst the 3 (Section C)
 * - 4 or more employees: split allowance in 2s (75% combined per pair) (Section D)
 */
function computeLodgingPolicyLimit({ empLimits, ordered, policy, days }) {
  const n = ordered.length;
  const lRules = policy?.lodgingRules || {};

  if (n <= 1) {
    const lim = empLimits[0] || 0;
    const perDay = days > 0 ? round2(lim / days) : lim;
    return {
      totalPolicyLimit: lim,
      effectiveLimits: [lim],
      ruleCode: 'SINGLE_EMPLOYEE',
      ruleDescription: 'Single employee stay budget (100% individual category entitlement)',
      formula: days > 1
        ? `Stay budget: 100% of individual entitlement = ${formatINR(perDay)}/night × ${days} nights = ${formatINR(lim)}`
        : `Stay budget: 100% of individual entitlement = ${formatINR(perDay)}/night`,
    };
  }

  if (n === 2) {
    const ruleType = lRules.twoEmployees?.ruleType || (policy?.sharedLodgingRule === 'HIGHER_ONLY' ? 'HIGHER_ONLY' : 'COMBINED_PERCENT');
    if (ruleType === 'HIGHER_ONLY') {
      const higherIdx = empLimits[0] >= empLimits[1] ? 0 : 1;
      const lowerIdx = 1 - higherIdx;
      const totalPolicyLimit = Math.max(empLimits[0], empLimits[1]);
      const rawSum = round2(empLimits[0] + empLimits[1]) || 1;
      const eff0 = round2(totalPolicyLimit * (empLimits[0] / rawSum));
      const eff1 = round2(totalPolicyLimit - eff0);
      const higherName = ordered[higherIdx]?.name || 'Higher';
      return {
        totalPolicyLimit,
        effectiveLimits: [eff0, eff1],
        ruleCode: 'TWO_EMPLOYEES_HIGHER_ONLY',
        ruleDescription: 'Stay budget (2 employees): Higher entitlement only',
        formula: `Stay budget rule (2 employees): Higher entitlement only = ${formatINR(totalPolicyLimit)} (${higherName})`,
        meta: { higherIdx, lowerIdx },
      };
    }

    const rawSum = round2(empLimits[0] + empLimits[1]);
    const pct = lRules.twoEmployees?.percent !== undefined
      ? Number(lRules.twoEmployees.percent)
      : (policy?.sharedLodgingPercent !== undefined ? Number(policy.sharedLodgingPercent) : 75);
    const totalPolicyLimit = round2(rawSum * (pct / 100));
    const eff0 = round2(empLimits[0] * (pct / 100));
    const eff1 = round2(totalPolicyLimit - eff0);
    return {
      totalPolicyLimit,
      effectiveLimits: [eff0, eff1],
      ruleCode: `TWO_EMPLOYEES_${pct}_PCT`,
      ruleDescription: `Stay budget (2 employees): ${pct}% of combined allowed budget of both`,
      formula: `Stay budget rule (2 employees): ${pct}% of combined budget = ${pct}% × (${formatINR(empLimits[0])} + ${formatINR(empLimits[1])}) = ${formatINR(totalPolicyLimit)}`,
    };
  }

  if (n === 3) {
    const ruleType = lRules.threeEmployees?.ruleType || 'HIGHEST_PLUS_LOWEST';
    if (ruleType === 'COMBINED_PERCENT') {
      const pct = Number(lRules.threeEmployees?.percent) || 75;
      const rawSum = round2(empLimits.reduce((s, v) => s + v, 0));
      const totalPolicyLimit = round2(rawSum * (pct / 100));
      let acc = 0;
      const effectiveLimits = [];
      for (let i = 0; i < 3; i++) {
        if (i === 2) effectiveLimits.push(round2(totalPolicyLimit - acc));
        else {
          const el = round2(totalPolicyLimit * (empLimits[i] / rawSum));
          effectiveLimits.push(el);
          acc = round2(acc + el);
        }
      }
      return {
        totalPolicyLimit,
        effectiveLimits,
        ruleCode: `THREE_EMPLOYEES_${pct}_PCT`,
        ruleDescription: `Stay budget (3 employees): ${pct}% of combined budget`,
        formula: `Stay budget rule (3 employees): ${pct}% of combined budget = ${pct}% × ${formatINR(rawSum)} = ${formatINR(totalPolicyLimit)}`,
      };
    } else {
      // Default: HIGHEST_PLUS_LOWEST (FAQ Section C)
      const indexed = empLimits.map((lim, idx) => ({ lim, idx })).sort((a, b) => a.lim - b.lim);
      const lowest = indexed[0];
      const middle = indexed[1];
      const highest = indexed[2];
      const totalPolicyLimit = round2(lowest.lim + highest.lim);

      const rawSum = round2(empLimits.reduce((s, v) => s + v, 0)) || 1;
      let acc = 0;
      const effectiveLimits = [];
      for (let i = 0; i < 3; i++) {
        if (i === 2) effectiveLimits.push(round2(totalPolicyLimit - acc));
        else {
          const el = round2(totalPolicyLimit * (empLimits[i] / rawSum));
          effectiveLimits.push(el);
          acc = round2(acc + el);
        }
      }
      return {
        totalPolicyLimit,
        effectiveLimits,
        ruleCode: 'THREE_EMPLOYEES_HIGHEST_LOWEST',
        ruleDescription: 'Stay budget (3 employees): Combined of highest and lowest allowance amongst the 3',
        formula: `Stay budget rule (3 employees): Combined of highest and lowest = ${formatINR(highest.lim)} (${ordered[highest.idx]?.name || 'Highest'}) + ${formatINR(lowest.lim)} (${ordered[lowest.idx]?.name || 'Lowest'}) = ${formatINR(totalPolicyLimit)}`,
        meta: { lowestIdx: lowest.idx, highestIdx: highest.idx, middleIdx: middle.idx },
      };
    }
  }

  // n >= 4 (FAQ Section D)
  const ruleType = lRules.fourPlusEmployees?.ruleType || 'SPLIT_IN_PAIRS_75';
  const pct = Number(lRules.fourPlusEmployees?.percent) || 75;
  if (ruleType === 'COMBINED_PERCENT') {
    const rawSum = round2(empLimits.reduce((s, v) => s + v, 0));
    const totalPolicyLimit = round2(rawSum * (pct / 100));
    let acc = 0;
    const effectiveLimits = [];
    for (let i = 0; i < n; i++) {
      if (i === n - 1) effectiveLimits.push(round2(totalPolicyLimit - acc));
      else {
        const el = round2(totalPolicyLimit * (empLimits[i] / rawSum));
        effectiveLimits.push(el);
        acc = round2(acc + el);
      }
    }
    return {
      totalPolicyLimit,
      effectiveLimits,
      ruleCode: `FOUR_PLUS_${pct}_PCT`,
      ruleDescription: `Stay budget (${n} employees): ${pct}% of combined budget`,
      formula: `Stay budget rule (${n} employees): ${pct}% of combined budget = ${pct}% × ${formatINR(rawSum)} = ${formatINR(totalPolicyLimit)}`,
    };
  } else {
    // Default: SPLIT_IN_PAIRS_75 (FAQ Section D)
    const sorted = ordered
      .map((e, idx) => ({ emp: e, limit: empLimits[idx], origIdx: idx }))
      .sort((a, b) => b.limit - a.limit);

    let totalPolicyLimit = 0;
    const effByIndex = new Array(n).fill(0);
    const pairFormulas = [];
    for (let i = 0; i < sorted.length; i += 2) {
      if (i + 1 < sorted.length) {
        const a = sorted[i];
        const b = sorted[i + 1];
        const pairTotal = round2((a.limit + b.limit) * (pct / 100));
        totalPolicyLimit = round2(totalPolicyLimit + pairTotal);
        const effA = round2(a.limit * (pct / 100));
        const effB = round2(pairTotal - effA);
        effByIndex[a.origIdx] = effA;
        effByIndex[b.origIdx] = effB;
        pairFormulas.push(`Pair (${a.emp.name || 'Emp'}+${b.emp.name || 'Emp'}): ${pct}% × (${formatINR(a.limit)} + ${formatINR(b.limit)}) = ${formatINR(pairTotal)}`);
      } else {
        const lone = sorted[i];
        totalPolicyLimit = round2(totalPolicyLimit + lone.limit);
        effByIndex[lone.origIdx] = lone.limit;
        pairFormulas.push(`Single (${lone.emp.name || 'Emp'}): 100% = ${formatINR(lone.limit)}`);
      }
    }
    return {
      totalPolicyLimit,
      effectiveLimits: effByIndex,
      ruleCode: `FOUR_PLUS_SPLIT_PAIRS_${pct}`,
      ruleDescription: `Stay budget (${n} employees): Split allowance in 2s (${pct}% combined per pair)`,
      formula: `Stay budget rule (${n} employees): Split in 2s with ${pct}% combined budget = ${formatINR(totalPolicyLimit)}`,
      pairFormulas,
    };
  }
}

/** Snapshot of the resolved Travel Mode / Subtype stored on each TRAVEL item (history-safe). */
function travelItemFields(entry) {
  const t = entry?.travel;
  if (!t) return {};
  return {
    travelModeId: t.modeId,
    travelModeCode: t.modeCode,
    travelModeName: t.modeName,
    travelSubtypeId: t.subtypeId || null,
    travelSubtypeCode: t.subtypeCode || '',
    travelSubtypeName: t.subtypeName || '',
    travelWorkflow: t.workflow,
    startKm: t.workflow === 'KM_RATE' ? t.startKm : null,
    endKm: t.workflow === 'KM_RATE' ? t.endKm : null,
    ratePerKm: t.workflow === 'KM_RATE' ? t.ratePerKm : 0,
    mode: t.subtypeName ? `${t.modeName} - ${t.subtypeName}` : t.modeName,
  };
}

/** Apply the Level Entitlement (and daily KM cap for KM_RATE vehicles) of the selected mode / subtype to one employee's share. */
function applyTravelToCalc(calc, entry, share, { travelEntitlements, levelNumber, gradeCode, destinationClass, totalEntryRequested, employeeCount = 1, policy = null, priorKmOnDate = 0, priorOtherClaimsKm = 0 }) {
  const hasFallbackTravel = Boolean(
    entry?.travelModeId || entry?.travelModeCode || entry?.travelSubtypeId || entry?.travelSubtypeCode
  );
  const t = entry?.travel || (hasFallbackTravel ? {
    modeId: entry.travelModeId || '',
    modeCode: entry.travelModeCode || '',
    modeName: entry.travelModeName || entry.travelModeCode || 'Travel',
    subtypeId: entry.travelSubtypeId || null,
    subtypeCode: entry.travelSubtypeCode || '',
    subtypeName: entry.travelSubtypeName || entry.travelSubtypeCode || '',
    workflow: entry.travelWorkflow === 'KM_RATE' ? 'KM_RATE' : 'STANDARD',
    distanceKm: Number(entry.distanceKm || 0),
    ratePerKm: Number(entry.ratePerKm || 0),
    maxKmPerDay: entry.maxKmPerDay,
    startKm: entry.startKm ?? null,
    endKm: entry.endKm ?? null,
  } : null);
  if (!t) return calc;
  const label = t.subtypeName || t.modeName;
  const ent = travelPolicy.resolveTravelEntitlement(travelEntitlements, {
    levelNumber,
    gradeCode,
    cityClass: destinationClass,
    modeId: t.modeId,
    modeCode: t.modeCode,
    subtypeId: t.subtypeId,
    subtypeCode: t.subtypeCode,
    requiresSubtype: Boolean(t.subtypeId || t.subtypeCode),
  });
  const r = travelPolicy.applyTravelEntitlement(share, ent, { label, levelNumber });
  const totalKmAmt = round2(totalEntryRequested !== undefined ? totalEntryRequested : share);

  // Daily KM cap for Own Vehicle (KM_RATE) — e.g. 150 km/day for 2-Wheeler / Bike
  let kmCap = null;
  if (t.workflow === 'KM_RATE' && Number(t.distanceKm) > 0) {
    const resolvedMaxKm = t.maxKmPerDay !== undefined
      ? (t.maxKmPerDay !== null && Number(t.maxKmPerDay) > 0 ? Number(t.maxKmPerDay) : null)
      : travelPolicy.resolveTravelDailyKmLimit(
        policy,
        { code: t.modeCode, name: t.modeName },
        { code: t.subtypeCode, name: t.subtypeName }
      );
    if (resolvedMaxKm > 0) {
      const fullCap = travelPolicy.applyDailyKmCap({
        distanceKm: t.distanceKm,
        ratePerKm: t.ratePerKm,
        requestedAmount: totalKmAmt,
        maxKmPerDay: resolvedMaxKm,
        priorKmOnDate,
        priorOtherClaimsKm,
        label: t.modeName || label,
      });
      if (fullCap.capped) {
        const ratio = totalKmAmt > 0 ? (share / totalKmAmt) : (1 / Math.max(1, employeeCount));
        kmCap = {
          ...fullCap,
          shareAllowed: employeeCount > 1 ? round2(fullCap.allowed * ratio) : fullCap.allowed,
          sharePolicyLimit: employeeCount > 1 ? round2(fullCap.policyLimit * ratio) : fullCap.policyLimit,
        };
      }
    }
  }

  let finalAllowed = r.allowed;
  let finalExcess = r.excess;
  let finalPolicyLimit = r.policyLimit;
  let finalLimitText = r.limitText;
  let finalStatus = r.status;
  let finalExcessReason = r.excessReason;
  let finalFormula = r.status === 'NOT_ENTITLED' ? 'Not entitled -> allowed 0' : (r.status === 'PARTIAL' || r.status === 'ENTITLED' ? 'MIN(claimed, entitlement)' : 'Actuals');
  let finalRuleCode = `TRAVEL_${r.status}`;

  const kmText = t.workflow === 'KM_RATE'
    ? (employeeCount > 1
      ? ` (${t.distanceKm} km × ${formatINR(t.ratePerKm)}/km = ${formatINR(totalKmAmt)}, share ${formatINR(share)})`
      : ` (${t.distanceKm} km × ${formatINR(t.ratePerKm)}/km)`)
    : '';
  let explanation;
  if (r.status === 'NOT_CONFIGURED') explanation = `${label}${kmText}: claimed ${formatINR(share)} is allowed (no travel entitlement is configured in the policy).`;
  else if (r.status === 'NOT_ENTITLED') explanation = `${label}${kmText}: claimed ${formatINR(share)}. ${r.excessReason} Allowed ${formatINR(0)}, excess ${formatINR(r.excess)}.`;
  else if (r.status === 'ACTUALS') explanation = `${label}${kmText}: claimed ${formatINR(share)} is fully allowed (actuals as per your entitlement).`;
  else if (r.excess > 0) explanation = `${label}${kmText}: entitlement ${formatINR(r.policyLimit)}, claimed ${formatINR(share)}. Therefore ${formatINR(r.allowed)} is allowed and ${formatINR(r.excess)} is excess.`;
  else explanation = `${label}${kmText}: entitlement ${formatINR(r.policyLimit)}, claimed ${formatINR(share)} is fully allowed.`;

  const exceededKmCap = Boolean(kmCap && kmCap.capped && r.status !== 'NOT_ENTITLED' && kmCap.shareAllowed < finalAllowed);
  if (exceededKmCap) {
    finalAllowed = kmCap.shareAllowed;
    finalExcess = round2(Math.max(0, share - finalAllowed));
    finalPolicyLimit = r.status === 'NOT_CONFIGURED' || r.status === 'ACTUALS'
      ? kmCap.sharePolicyLimit
      : Math.min(finalPolicyLimit, kmCap.sharePolicyLimit);
    finalLimitText = kmCap.limitText;
    finalStatus = finalExcess > 0 ? 'PARTIAL' : 'ENTITLED';
    finalExcessReason = kmCap.excessReason;
    finalRuleCode = 'TRAVEL_DAILY_KM_CAP';
    finalFormula = `${t.distanceKm} km × ${formatINR(t.ratePerKm)}/km (Allowed limit: ${kmCap.maxKmPerDay} km/day)`;
    explanation = kmCap.plainExplanation;
  } else if (t.workflow === 'KM_RATE' && (r.status === 'NOT_CONFIGURED' || r.status === 'ACTUALS')) {
    // Within daily KM cap (or no cap): do not reveal daily KM limit or its policy money
    finalPolicyLimit = round2(share);
    finalLimitText = t.ratePerKm > 0 && t.distanceKm > 0
      ? `${t.distanceKm} km × ${formatINR(t.ratePerKm)}/km`
      : 'Actuals (Fully Allowed)';
    finalFormula = t.ratePerKm > 0 && t.distanceKm > 0
      ? `${t.distanceKm} km × ${formatINR(t.ratePerKm)}/km`
      : 'Actuals (Fully Allowed)';
    explanation = `${label}${kmText}: claimed ${formatINR(share)} is fully allowed.`;
  }

  calc.requestedAmount = round2(share);
  calc.allowedAmount = finalAllowed;
  calc.excessAmount = finalExcess;
  calc.policyLimit = finalPolicyLimit;
  calc.limitText = finalLimitText;
  calc.ruleCode = finalRuleCode;
  calc.formula = finalFormula;
  calc.plainExplanation = explanation;
  calc.entitlementStatus = finalStatus;
  calc.excessReason = finalExcessReason;
  const kmShareSuffix = employeeCount > 1 ? ` (Employee share: ${formatINR(share)})` : '';
  const kmStep = t.workflow === 'KM_RATE'
    ? (t.startKm !== null && t.endKm !== null
      ? `Distance ${t.endKm} − ${t.startKm} = ${t.distanceKm} km × ${formatINR(t.ratePerKm)}/km = ${formatINR(totalKmAmt)}${kmShareSuffix}`
      : `Distance ${t.distanceKm} km × ${formatINR(t.ratePerKm)}/km = ${formatINR(totalKmAmt)}${kmShareSuffix}`)
    : null;
  calc.calculationBreakdown = {
    ...(calc.calculationBreakdown || {}),
    rule: calc.ruleCode,
    travelMode: t.modeName,
    travelSubtype: t.subtypeName || null,
    workflow: t.workflow,
    distanceKm: t.workflow === 'KM_RATE' ? t.distanceKm : undefined,
    ratePerKm: t.workflow === 'KM_RATE' ? t.ratePerKm : undefined,
    maxKmPerDay: kmCap ? kmCap.maxKmPerDay : undefined,
    priorKmOnDate: kmCap ? kmCap.priorKmOnDate : undefined,
    allowedKm: kmCap ? kmCap.allowedKm : undefined,
    excessKm: kmCap ? kmCap.excessKm : undefined,
    levelNumber,
    gradeCode,
    cityClass: destinationClass,
    entitlementRowId: ent.row?._id ? String(ent.row._id) : null,
    entitlementMax: ent.maxAmount ?? null,
    entitlementStatus: finalStatus,
    policyLimit: finalPolicyLimit,
    requestedAmount: round2(share),
    allowedAmount: finalAllowed,
    excessAmount: finalExcess,
    excessReason: finalExcessReason,
    plainExplanation: explanation,
    steps: [
      ...(kmStep ? [kmStep] : []),
      ...(exceededKmCap ? [`Allowed KM Limit: ${kmCap.maxKmPerDay} km/day (${kmCap.allowedKm} km allowed${kmCap.excessKm > 0 ? `, ${kmCap.excessKm} km excess` : ''})`] : []),
      explanation,
    ],
  };
  return calc;
}

/**
 * Food section of a Lodging claim: inclusive food days, shared date-wise entitlement.
 * foodRows[i] = [{ date, dailyLimit, priorConsumed }] for ordered[i] (prepared by the controller
 * from the policy in force on each date and the consumption of every other claim).
 */
function calculateLodgingFood({ input, ordered, foodRows, destinationClass }) {
  const entries = input.foodEntries || [];
  const requested = round2(entries.reduce((s, e) => s + (Number(e.requestedAmount) || 0), 0));
  const fDays = daysBetween(input.fromDate, input.toDate);
  const alloc = food.allocateFood({ requested, employees: ordered.map((_, i) => ({ rows: (foodRows && foodRows[i]) || [] })) });
  const entriesOut = food.allocateEntries(entries, alloc.allowed);
  const receipts = entries.flatMap((e) => e.receipts || []);
  const describeDates = (rows) => rows.filter((r) => r.priorConsumed > 0)
    .map((r) => `${formatDate(r.date)}: ${formatINR(r.priorConsumed)}`).join(', ');

  const items = ordered.map((emp, i) => {
    const a = alloc.employees[i];
    const perDay = a.dailyAllocations.length ? a.dailyAllocations[0].dailyLimit : 0;
    const uniform = a.dailyAllocations.every((r) => r.dailyLimit === perDay);
    const entText = uniform
      ? `${fDays} day${fDays === 1 ? '' : 's'} × ${formatINR(perDay)} = ${formatINR(a.entitlement)}`
      : `${fDays} day${fDays === 1 ? '' : 's'} (date-wise rates) = ${formatINR(a.entitlement)}`;
    const priorText = a.priorConsumed > 0
      ? ` Already claimed for overlapping dates in other claims: ${formatINR(a.priorConsumed)} (${describeDates(a.dailyAllocations)}). Remaining: ${formatINR(a.remainingBefore)}.`
      : '';
    const outcome = a.excess > 0
      ? `Claimed ${formatINR(a.requested)} -> ${formatINR(a.allowed)} allowed, ${formatINR(a.excess)} excess beyond the remaining food entitlement.`
      : `Claimed ${formatINR(a.requested)} is fully allowed.`;
    const plainExplanation = `Food entitlement: ${entText}.${priorText} ${outcome}`;
    return {
      expenseType: 'FOOD',
      expenseTypeName: 'Food',
      customerName: input.customerName,
      description: entries.map((e) => e.remark).filter(Boolean).join('; ') || input.remark,
      expenseDate: input.fromDate,
      city: input.destinationCity,
      cityClass: destinationClass,
      days: fDays,
      foodDays: fDays,
      requestedAmount: a.requested,
      allowedAmount: a.allowed,
      excessAmount: a.excess,
      policyLimit: a.entitlement,
      perDayLimit: uniform ? perDay : 0,
      priorAllowedOnDate: a.priorConsumed,
      remainingLimit: a.remainingAfter,
      limitText: uniform ? `${formatINR(perDay)}/day × ${fDays} day${fDays === 1 ? '' : 's'}` : `${formatINR(a.entitlement)} (${fDays} days)`,
      ruleCode: a.priorConsumed > 0 ? 'FOOD_SHARED_ENTITLEMENT_REDUCED' : 'FOOD_SHARED_ENTITLEMENT',
      formula: 'MIN(claimed, Σ max(0, daily limit − already claimed))',
      plainExplanation,
      proofRequired: false,
      proofStatus: receipts.length ? 'RECEIVED' : 'MISSING',
      attachments: i === 0 ? receipts : [],
      dailyAllocations: a.dailyAllocations.map((r) => ({ date: r.date, dailyLimit: r.dailyLimit, priorConsumed: r.priorConsumed, allowed: r.allowed })),
      calculationBreakdown: {
        rule: 'FOOD_SHARED_ENTITLEMENT',
        foodDays: fDays,
        entitlement: a.entitlement,
        priorConsumed: a.priorConsumed,
        remainingBefore: a.remainingBefore,
        requestedAmount: a.requested,
        allowedAmount: a.allowed,
        excessAmount: a.excess,
        plainExplanation,
        perDate: a.dailyAllocations.map((r) => ({ date: food.dateKey(r.date), dailyLimit: r.dailyLimit, priorConsumed: r.priorConsumed, remaining: r.remaining, allowed: r.allowed })),
      },
    };
  });

  const perDate = {};
  alloc.employees.forEach((a) => a.dailyAllocations.forEach((r) => {
    const k = food.dateKey(r.date);
    const p = perDate[k] || (perDate[k] = { date: k, dailyLimit: 0, priorConsumed: 0, remaining: 0, allowed: 0 });
    p.dailyLimit = round2(p.dailyLimit + r.dailyLimit);
    p.priorConsumed = round2(p.priorConsumed + r.priorConsumed);
    p.remaining = round2(p.remaining + r.remaining);
    p.allowed = round2(p.allowed + r.allowed);
  }));

  return {
    items,
    foodEntries: entriesOut,
    summary: {
      foodDays: fDays,
      requested: alloc.requested,
      allowed: alloc.allowed,
      excess: alloc.excess,
      entitlement: alloc.entitlement,
      priorConsumed: alloc.priorConsumed,
      remainingBefore: alloc.remainingBefore,
      remainingAfter: alloc.remainingAfter,
      perDate: Object.values(perDate).sort((x, y) => (x.date < y.date ? -1 : 1)),
    },
  };
}

/**
 * Build employeeClaims[] + grand totals. One item per employee keeps the
 * existing analytics/reports working. Lodging with 2+ employees uses the
 * official tiered lodging rules (1, 2, 3, 4+ employees).
 *
 * foodContext (prepared by the controller from the shared food entitlement service):
 *   normalPrior: { [employeeId]: amount already consumed on claimDate by other claims }
 *   daily:       { [employeeId]: [{ date, dailyLimit, priorConsumed }] }  (lodging Food section)
 * travelEntitlements: active TRAVEL Level Entitlement rows of the policy.
 */
async function calculateAmounts({ input, typeConfig, employees, policy, entitlements, destinationClass, actor, allTypes = [], foodContext = null, travelEntitlements = [], kmContext = null }) {
  const code = typeConfig ? typeConfig.code : (input.expenseType || 'OTHER');
  const isLodgingMode = input.claimMode === 'LODGING';
  const isLodging = isLodgingMode && (code === 'LODGING' || typeConfig?.category === 'LODGING');
  const isDayAllowance = isLodging && input.lodgingType === 'DAY_ALLOWANCE';
  // Lodging is calculated by NIGHTS (checkout - checkin), except Day Allowance which is 1 day at 50% of 1-day limit.
  // Food is calculated by inclusive days (see calculateLodgingFood).
  const days = isLodgingMode ? (isDayAllowance ? 1 : nightsBetween(input.fromDate, input.toDate)) : 1;
  const zeroNights = isLodgingMode && !isDayAllowance && days === 0;
  const ordered = [...employees].sort((a, b) => (String(a._id) === String(actor) ? -1 : String(b._id) === String(actor) ? 1 : 0));
  const shared = isLodging && ordered.length >= 2;

  // Handle Entries in NORMAL Expense Claim Mode (1 or more entries)
  const hasEntries = !isLodgingMode && Array.isArray(input.entries) && input.entries.length > 0;
  if (hasEntries) {
    const employeeClaims = [];

    // Pre-calculate count of each expense type to pass sameDateEntriesCount
    const typeCounts = {};
    for (const ent of input.entries) {
      const c = String(ent.expenseType || 'OTHER').toUpperCase();
      typeCounts[c] = (typeCounts[c] || 0) + 1;
    }

    const employeeItems = ordered.map(() => []);
    // Shared food entitlement: food already consumed on this date by OTHER claims (normal Food
    // claims, Lodging + Food claims, ...) is the starting point of the daily budget.
    const otherClaimsFood = ordered.map((emp) => round2(Number(foodContext?.normalPrior?.[String(emp._id)]) || 0));
    const priorAllowedPerEmp = ordered.map((_, i) => (otherClaimsFood[i] > 0 ? { FOOD: otherClaimsFood[i] } : {}));
    const priorClaimedPerEmp = ordered.map((_, i) => (otherClaimsFood[i] > 0 ? { FOOD: otherClaimsFood[i] } : {}));
    const otherClaimsKmPerEmp = ordered.map((emp) => ({ ...(kmContext?.normalPrior?.[String(emp._id)] || {}) }));
    const priorKmPerEmp = ordered.map((_, i) => ({ ...otherClaimsKmPerEmp[i] }));
    const entryIndexByType = {};

    for (let eIdx = 0; eIdx < input.entries.length; eIdx++) {
      const entry = input.entries[eIdx];
      const entryCode = String(entry.expenseType || 'OTHER').toUpperCase();
      const entryTypeConfig = (Array.isArray(allTypes) ? allTypes.find(t => String(t.code).toUpperCase() === entryCode) : null)
        || resolveTypeConfig({ code: entryCode });
      let entryReq = round2(Number(entry.requestedAmount || 0));
      if (entryCode === 'CONVEYANCE' && (!entryReq || entryReq === 0) && Number(entry.distanceKm) > 0) {
        const r = travelPolicy.resolveConveyanceRate(policy, entry.vehicle || 'car');
        const convExact = round2(Number(entry.distanceKm) * r);
        entryReq = convExact > 0 ? Math.floor(convExact + 0.5 + 1e-9) : 0;
      }

      const currentTypeCount = typeCounts[entryCode] || 1;
      const currentTypeIndex = (entryIndexByType[entryCode] || 0) + 1;
      entryIndexByType[entryCode] = currentTypeIndex;

      const isCombinedLimitType = entryCode === 'FOOD' || entryCode === 'LODGING';

      // Find base daily entitlements for each employee (applicable for FOOD / LODGING)
      const empDailyCaps = ordered.map(emp => {
        if (!isCombinedLimitType) return 0;
        const ln = getEmployeeLevelNumber(emp);
        const gc = getEmployeeGradeCode(emp);
        const ent = findEntitlement(entitlements, ln, gc, destinationClass, entryCode);
        const baseCap = (ent && ent.amount > 0) ? ent.amount : 0;
        if (entryCode === 'FOOD') {
          const overrideCap = foodContext?.normalCapOverride?.[String(emp._id)];
          if (overrideCap !== null && overrideCap !== undefined && Number.isFinite(Number(overrideCap))) {
            return baseCap > 0 ? round2(Math.min(baseCap, Math.max(0, Number(overrideCap)))) : round2(Math.max(0, Number(overrideCap)));
          }
        }
        return baseCap;
      });

      const empHasCap = ordered.map((emp, idx) => {
        if (!isCombinedLimitType) return false;
        if (empDailyCaps[idx] > 0) return true;
        if (entryCode === 'FOOD') {
          const overrideCap = foodContext?.normalCapOverride?.[String(emp._id)];
          if (overrideCap !== null && overrideCap !== undefined && Number.isFinite(Number(overrideCap))) {
            return true;
          }
        }
        return false;
      });

      const entryReceipts = Array.isArray(entry.receipts) && entry.receipts.length > 0
        ? entry.receipts
        : (entryCode === 'CONVEYANCE' ? [] : (input.receipts || []));

      let reqShares = [];
      let allowedShares = [];
      let excessShares = [];

      if (ordered.length > 1) {
        const hasCaps = isCombinedLimitType && empHasCap.some(Boolean);
        if (hasCaps) {
          const remCaps = ordered.map((_, i) => Math.max(0, round2(empDailyCaps[i] - (priorAllowedPerEmp[i][entryCode] || 0))));
          const combinedRemaining = round2(remCaps.reduce((s, c) => s + c, 0));
          const entryAllowed = Math.min(entryReq, combinedRemaining);
          const entryExcess = Math.max(0, round2(entryReq - entryAllowed));

          if (entryAllowed === combinedRemaining) {
            allowedShares = remCaps;
          } else if (combinedRemaining > 0) {
            let allocated = 0;
            for (let i = 0; i < ordered.length; i++) {
              if (i === ordered.length - 1) {
                allowedShares.push(round2(entryAllowed - allocated));
              } else {
                const share = round2(entryAllowed * (remCaps[i] / combinedRemaining));
                allowedShares.push(share);
                allocated = round2(allocated + share);
              }
            }
          } else {
            allowedShares = ordered.map(() => 0);
          }

          if (entryExcess > 0) {
            excessShares = splitAmount(entryExcess, ordered.length);
          } else {
            excessShares = ordered.map(() => 0);
          }

          reqShares = ordered.map((_, i) => round2(allowedShares[i] + excessShares[i]));
        } else {
          // Actuals / No fixed cap (Directly all payment allowed for CONVEYANCE, TRAVEL, OTHER)
          const shares = splitAmount(entryReq, ordered.length);
          reqShares = shares;
          allowedShares = shares;
          excessShares = ordered.map(() => 0);
        }
      } else {
        reqShares = [entryReq];
        allowedShares = [entryReq];
        excessShares = [0];
      }

      for (let i = 0; i < ordered.length; i++) {
        const emp = ordered[i];
        const levelNumber = getEmployeeLevelNumber(emp);
        const gradeCode = getEmployeeGradeCode(emp);

        const isEntryOther = entryCode === 'OTHER';
        const isEntryPurchase = entryCode === 'STOCK_PURCHASE' || (isEntryOther && ((entry.otherSubType || '').toUpperCase() === 'PURCHASE'));
        // Own Vehicle travel re-uses the Local Conveyance proofs (distance + photos)
        const isKmEntry = entryCode === 'CONVEYANCE' || (entryCode === 'TRAVEL' && entry.travel?.workflow === 'KM_RATE');
        const item = {
          expenseType: entryCode,
          expenseTypeName: entryCode === 'STOCK_PURCHASE'
            ? (entryTypeConfig?.name || 'Stock Purchase')
            : (isEntryPurchase ? 'Purchase' : (entryTypeConfig?.name || (isEntryOther ? 'Other Expense' : entryCode))),
          customerName: input.customerName,
          description: entry.remark || input.remark,
          expenseDate: input.claimDate,
          city: input.destinationCity,
          cityClass: destinationClass,
          days: 1,
          requestedAmount: reqShares[i],
          proofRequired: entryTypeConfig?.proofRequired === true,
          proofStatus: entryReceipts.length ? 'RECEIVED' : 'MISSING',
          vehicle: entryCode === 'CONVEYANCE' ? (entry.vehicle || '') : '',
          distanceKm: isKmEntry ? Number(entry.distanceKm || 0) : 0,
          visitType: (entry.visitType === 'VISIT' || entry.isVisit || input.visitType === 'VISIT' || input.isVisit) ? 'VISIT' : 'NO_VISIT',
          isVisit: Boolean(entry.isVisit || entry.visitType === 'VISIT' || input.isVisit || input.visitType === 'VISIT'),
          numberPlatePhotos: isKmEntry ? (entry.numberPlatePhotos || []) : [],
          startKmPhotos: isKmEntry ? (entry.startKmPhotos || []) : [],
          endKmPhotos: isKmEntry ? (entry.endKmPhotos || []) : [],
          serviceReports: entryCode === 'CONVEYANCE' ? (entry.serviceReports || []) : [],
          otherSubType: isEntryOther ? (entry.otherSubType || 'NORMAL') : '',
          materialName: isEntryPurchase ? toStr(entry.materialName, 200).trim() : '',
          barcodeNumber: isEntryPurchase ? (entry.barcodeNumber || '') : '',
          quantity: isEntryPurchase ? toStr(entry.quantity, 100).trim() : '',
          attachments: entryCode === 'CONVEYANCE' ? [] : entryReceipts,
          ...(entryCode === 'TRAVEL' ? travelItemFields(entry) : {}),
        };

        const itemDateStr = typeof item.expenseDate === 'string'
          ? item.expenseDate.slice(0, 10)
          : (item.expenseDate instanceof Date && !isNaN(item.expenseDate.getTime()))
            ? item.expenseDate.toISOString().slice(0, 10)
            : new Date().toISOString().slice(0, 10);

        const priorAllowed = isCombinedLimitType ? (priorAllowedPerEmp[i][entryCode] || 0) : 0;
        const priorClaimed = isCombinedLimitType ? (priorClaimedPerEmp[i][entryCode] || 0) : 0;

        // Resolve vehicle bucket & prior daily KM for CONVEYANCE / TRAVEL KM_RATE
        let entryKmBucket = '';
        if (entryCode === 'CONVEYANCE') {
          entryKmBucket = travelPolicy.kmBucketKey(entry.vehicle);
        } else if (entryCode === 'TRAVEL' && (entry.travel?.workflow === 'KM_RATE' || entry.travelWorkflow === 'KM_RATE')) {
          const tKey = entry.travel?.rateKey || travelPolicy.inferRateKey(
            { code: entry.travel?.modeCode || entry.travelModeCode, name: entry.travel?.modeName || entry.travelModeName },
            { code: entry.travel?.subtypeCode || entry.travelSubtypeCode, name: entry.travel?.subtypeName || entry.travelSubtypeName }
          );
          entryKmBucket = travelPolicy.kmBucketKey(tKey);
        }
        const priorKm = entryKmBucket ? (priorKmPerEmp[i][entryKmBucket] || 0) : 0;
        const priorOtherKm = entryKmBucket ? (otherClaimsKmPerEmp[i][entryKmBucket] || 0) : 0;

        const foodOverride = entryCode === 'FOOD' ? foodContext?.normalCapOverride?.[String(emp._id)] : null;
        const foodOverrideNote = entryCode === 'FOOD' ? (foodContext?.normalCapNote?.[String(emp._id)] || '') : '';
        const calc = await calculateItem({
          item,
          employeeLevelNumber: levelNumber,
          employeeGradeCode: gradeCode,
          entitlements,
          cityClass: destinationClass,
          policy,
          itemDate: itemDateStr,
          priorAllowedOnDate: priorAllowed,
          priorClaimedOnDate: priorClaimed,
          priorOtherClaims: entryCode === 'FOOD' ? otherClaimsFood[i] : 0,
          priorKmOnDate: entryCode === 'CONVEYANCE' ? priorKm : 0,
          priorOtherClaimsKm: entryCode === 'CONVEYANCE' ? priorOtherKm : 0,
          sameDateEntryIndex: currentTypeIndex,
          sameDateEntriesCount: currentTypeCount,
          overrideFoodDailyLimit: foodOverride !== undefined ? foodOverride : null,
          overrideFoodLimitNote: foodOverrideNote,
        });

        const isConvDailyCapped = entryCode === 'CONVEYANCE' && calc.ruleCode === 'CONVEYANCE_DAILY_KM_CAP';
        if (ordered.length > 1) {
          if (isCombinedLimitType && empHasCap[i]) {
            calc.policyLimit = empDailyCaps[i];
            calc.allowedAmount = allowedShares[i];
            calc.excessAmount = excessShares[i];
            calc.remainingLimit = Math.max(0, round2(empDailyCaps[i] - (priorAllowed + allowedShares[i])));
            calc.limitText = `${formatINR(empDailyCaps[i])}/day`;
          } else if (isConvDailyCapped) {
            // Split the entry's daily-km-capped allowed & excess across tagged employees
            const maxKm = calc.calculationBreakdown?.sourceValues?.maxKmPerDay || 0;
            const rate = calc.calculationBreakdown?.sourceValues?.rate || 0;
            const fullConvCap = travelPolicy.applyDailyKmCap({
              distanceKm: Number(entry.distanceKm) || 0,
              ratePerKm: rate,
              requestedAmount: entryReq,
              maxKmPerDay: maxKm,
              priorKmOnDate: priorKm,
              priorOtherClaimsKm: priorOtherKm,
              label: entry.vehicle || '2-Wheeler',
            });
            const empAllowedShare = splitAmount(fullConvCap.allowed, ordered.length)[i];
            const empExcessShare = round2(Math.max(0, reqShares[i] - empAllowedShare));
            calc.policyLimit = splitAmount(fullConvCap.policyLimit, ordered.length)[i];
            calc.allowedAmount = empAllowedShare;
            calc.excessAmount = empExcessShare;
            calc.limitText = fullConvCap.limitText;
            calc.plainExplanation = fullConvCap.plainExplanation;
          } else {
            // For uncapped CONVEYANCE, TRAVEL, OTHER: directly show all payment is allowed
            calc.policyLimit = reqShares[i];
            calc.allowedAmount = reqShares[i];
            calc.excessAmount = 0;
            calc.remainingLimit = 0;
            calc.limitText = 'Actuals (Fully Allowed)';
          }
        } else if (!isCombinedLimitType && !isConvDailyCapped) {
          calc.policyLimit = reqShares[0];
          calc.allowedAmount = reqShares[0];
          calc.excessAmount = 0;
        }

        // TRAVEL: Level Entitlements + daily KM cap (for KM_RATE own vehicles) decide allowed/excess
        if (entryCode === 'TRAVEL') {
          applyTravelToCalc(calc, entry, reqShares[i], {
            travelEntitlements,
            levelNumber,
            gradeCode,
            destinationClass,
            totalEntryRequested: entryReq,
            employeeCount: ordered.length,
            policy,
            priorKmOnDate: priorKm,
            priorOtherClaimsKm: priorOtherKm,
          });
        }
        if (entryKmBucket && Number(entry.distanceKm) > 0) {
          priorKmPerEmp[i][entryKmBucket] = round2(priorKm + Number(entry.distanceKm));
        }
        // FOOD: record the date-wise use of the shared daily entitlement
        if (entryCode === 'FOOD' && input.claimDate) {
          calc.foodDays = 1;
          calc.dailyAllocations = [{
            date: input.claimDate,
            dailyLimit: round2(calc.policyLimit || 0),
            priorConsumed: round2(priorAllowed),
            allowed: round2(calc.allowedAmount || 0),
          }];
        }

        if (isCombinedLimitType) {
          priorAllowedPerEmp[i][entryCode] = round2(priorAllowed + (calc.allowedAmount || 0));
          priorClaimedPerEmp[i][entryCode] = round2(priorClaimed + reqShares[i]);
        }

        employeeItems[i].push({ ...item, ...calc });
      }

      const allItemsForEntry = ordered.map((_, i) => employeeItems[i]?.[eIdx]).filter(Boolean);
      const entryAllowedTotal = round2(allItemsForEntry.reduce((s, it) => s + (Number(it.allowedAmount) || 0), 0));
      const entryExcessTotal = round2(allItemsForEntry.reduce((s, it) => s + (Number(it.excessAmount) || 0), 0));
      const entryPolicyLimitTotal = round2(allItemsForEntry.reduce((s, it) => s + (Number(it.policyLimit) || 0), 0));
      const firstCalc = allItemsForEntry[0] || {};
      entry.allowedAmount = entryAllowedTotal;
      entry.excessAmount = entryExcessTotal;
      entry.policyLimit = entryPolicyLimitTotal;

      if (entryCode === 'TRAVEL' && ordered.length > 1) {
        const hasConfigured = allItemsForEntry.some((it) => it.entitlementStatus && it.entitlementStatus !== 'NOT_CONFIGURED');
        if (!hasConfigured) {
          entry.entitlementStatus = firstCalc.entitlementStatus || 'NOT_CONFIGURED';
        } else if (entryAllowedTotal === 0 && entryReq > 0) {
          entry.entitlementStatus = 'NOT_ENTITLED';
        } else if (entryExcessTotal > 0) {
          entry.entitlementStatus = 'PARTIAL';
        } else if (allItemsForEntry.every((it) => it.entitlementStatus === 'ACTUALS')) {
          entry.entitlementStatus = 'ACTUALS';
        } else {
          entry.entitlementStatus = 'ENTITLED';
        }
        const distinctReasons = [...new Set(allItemsForEntry.map((it) => it.excessReason).filter(Boolean))];
        entry.excessReason = distinctReasons.join('; ');
        const distinctLimits = [...new Set(allItemsForEntry.map((it) => it.limitText).filter(Boolean))];
        entry.limitText = distinctLimits.length === 1
          ? distinctLimits[0]
          : (entry.entitlementStatus === 'NOT_ENTITLED' ? 'Not Entitled' : formatINR(entryPolicyLimitTotal));
        entry.plainExplanation = ordered.map((emp, i) => `• ${emp.name || `Employee #${i + 1}`}: ${allItemsForEntry[i]?.plainExplanation || ''}`).join('\n');
      } else {
        entry.limitText = firstCalc.limitText || '';
        entry.entitlementStatus = firstCalc.entitlementStatus || '';
        entry.excessReason = firstCalc.excessReason || '';
        entry.plainExplanation = firstCalc.plainExplanation || '';
      }
    }

    for (let i = 0; i < ordered.length; i++) {
      const emp = ordered[i];
      const levelNumber = getEmployeeLevelNumber(emp);
      const gradeCode = getEmployeeGradeCode(emp);
      const items = employeeItems[i];
      const sum = (k) => round2(items.reduce((s, it) => s + (Number(it[k]) || 0), 0));

      // Calculate combined policy limit across entries for this employee
      let empPolicyLimitTotal = 0;
      const handledDailyTypes = new Set();
      for (const it of items) {
        if (it.expenseType === 'FOOD' || it.expenseType === 'LODGING') {
          if (!handledDailyTypes.has(it.expenseType)) {
            handledDailyTypes.add(it.expenseType);
            const ent = findEntitlement(entitlements, levelNumber, gradeCode, destinationClass, it.expenseType);
            const dailyCap = (ent && ent.amount > 0) ? ent.amount : (it.policyLimit > 0 ? it.policyLimit : (it.requestedAmount || 0));
            empPolicyLimitTotal = round2(empPolicyLimitTotal + dailyCap);
          }
        } else {
          // TRAVEL with a resolved entitlement: the entitlement limit (even 0) is the policy limit
          const itemCap = it.entitlementStatus && it.entitlementStatus !== 'NOT_CONFIGURED'
            ? (Number(it.policyLimit) || 0)
            : ((it.policyLimit && it.policyLimit > 0) ? it.policyLimit : (it.allowedAmount || it.requestedAmount || 0));
          empPolicyLimitTotal = round2(empPolicyLimitTotal + itemCap);
        }
      }

      employeeClaims.push({
        employee: {
          employeeId: emp._id,
          name: emp.name,
          employeeIdCode: emp.employeeIdCode,
          department: emp.department,
          levelName: emp.levelRef?.name || '',
          levelNumber,
          levelRef: emp.levelRef?._id || null,
          gradeCode,
          gradeRef: emp.gradeRef?._id || null,
          role: emp.role,
        },
        claimedBy: actor,
        items,
        requestedTotal: sum('requestedAmount'),
        allowedTotal: sum('allowedAmount'),
        excessTotal: sum('excessAmount'),
        policyLimitTotal: empPolicyLimitTotal,
        payableTotal: sum('allowedAmount'),
        itemCount: items.length,
      });
    }

    const grandRequested = round2(employeeClaims.reduce((s, ec) => s + ec.requestedTotal, 0));
    const grandAllowed = round2(employeeClaims.reduce((s, ec) => s + ec.allowedTotal, 0));
    const grandExcess = round2(employeeClaims.reduce((s, ec) => s + ec.excessTotal, 0));
    const grandPolicyLimit = round2(employeeClaims.reduce((s, ec) => s + ec.policyLimitTotal, 0));

    // Multi-entry / single-entry plain explanation
    const firstEmpItems = employeeClaims[0]?.items || [];
    let plainExplanation = '';
    if (input.entries.length === 1 && ordered.length === 1) {
      plainExplanation = firstEmpItems[0]?.plainExplanation || '';
    } else if (input.entries.length === 1 && ordered.length > 1) {
      const entry0 = input.entries[0] || {};
      const entryType = entry0.expenseType || code;
      const isComb = entryType === 'FOOD' || entryType === 'LODGING';
      const anyTravelEntitlement = entryType === 'TRAVEL' && employeeClaims.some((ec) => ec.items[0]?.entitlementStatus && ec.items[0].entitlementStatus !== 'NOT_CONFIGURED');
      const isTravelKm = entryType === 'TRAVEL' && (entry0.travel?.workflow === 'KM_RATE' || entry0.travelWorkflow === 'KM_RATE');
      const isConvCapped = entryType === 'CONVEYANCE' && firstEmpItems[0]?.ruleCode === 'CONVEYANCE_DAILY_KM_CAP';
      if (anyTravelEntitlement || isTravelKm) {
        plainExplanation = employeeClaims.map((ec) => `• ${ec.employee.name}: ${ec.items[0]?.plainExplanation || ''}`).join('\n')
          + `\n\nTotal: Claimed ${formatINR(grandRequested)} | Allowed ${formatINR(grandAllowed)}${grandExcess > 0 ? ` | Excess ${formatINR(grandExcess)}` : ''}.`;
      } else if (isConvCapped) {
        plainExplanation = `${firstEmpItems[0]?.plainExplanation || ''}\n\nTotal: Claimed ${formatINR(grandRequested)} | Allowed ${formatINR(grandAllowed)}${grandExcess > 0 ? ` | Excess ${formatINR(grandExcess)}` : ''}.`;
      } else if (!isComb) {
        plainExplanation = `Claimed bill: ${formatINR(grandRequested)}. All payment of ${formatINR(grandAllowed)} is fully allowed across ${ordered.length} employees (${formatINR(round2(grandAllowed / ordered.length))} each).`;
      } else {
        const empLines = ordered.map((emp) => {
          const ln = getEmployeeLevelNumber(emp);
          const gc = getEmployeeGradeCode(emp);
          const ent = findEntitlement(entitlements, ln, gc, destinationClass, entryType);
          const cap = (ent && ent.amount > 0) ? ent.amount : 0;
          return cap > 0 ? `${emp.name}: ${formatINR(cap)}/day` : `${emp.name}: Actuals`;
        });
        const totalPriorFood = round2(otherClaimsFood.reduce((s, v) => s + v, 0));
        const remCombinedBefore = Math.max(0, round2(grandPolicyLimit - totalPriorFood));
        const combinedLimitText = totalPriorFood > 0 && entryType === 'FOOD'
          ? `Combined daily limit: ${formatINR(grandPolicyLimit)}. Previously claimed on this date: -${formatINR(totalPriorFood)}. Remaining daily limit: ${formatINR(remCombinedBefore)}`
          : `Combined daily limit: ${formatINR(grandPolicyLimit)}`;
        if (grandExcess > 0) {
          plainExplanation = `Individual limits per day:\n• ${empLines.join('\n• ')}\n\n${combinedLimitText}.\n\nClaimed bill: ${formatINR(grandRequested)}. Therefore, ${formatINR(grandAllowed)} is allowed and ${formatINR(grandExcess)} is excess beyond policy limit.`;
        } else {
          plainExplanation = `Individual limits per day:\n• ${empLines.join('\n• ')}\n\n${combinedLimitText}.\n\nClaimed bill: ${formatINR(grandRequested)}. Since your bill is within your combined daily limit, ${formatINR(grandAllowed)} is fully allowed.`;
        }
      }
    } else {
      const runningPriorAllowed = {};
      const entrySummaries = input.entries.map((entry, idx) => {
        const entryCode = String(entry.expenseType || 'OTHER').toUpperCase();
        const entryName = (Array.isArray(allTypes) ? allTypes.find(t => String(t.code).toUpperCase() === entryCode)?.name : null) || entryCode;
        const entryReq = round2(Number(entry.requestedAmount || 0));
        const entryAllowed = round2(employeeClaims.reduce((s, ec) => s + (ec.items[idx]?.allowedAmount || 0), 0));
        const entryExcess = round2(employeeClaims.reduce((s, ec) => s + (ec.items[idx]?.excessAmount || 0), 0));
        const count = typeCounts[entryCode] || 1;
        const it = firstEmpItems[idx];
        const priorAllowedForType = runningPriorAllowed[entryCode] || 0;
        const isComb = entryCode === 'FOOD' || entryCode === 'LODGING';
        const hasTravelEnt = entryCode === 'TRAVEL' && (employeeClaims.some((ec) => ec.items[idx]?.entitlementStatus && ec.items[idx].entitlementStatus !== 'NOT_CONFIGURED') || it?.ruleCode === 'TRAVEL_DAILY_KM_CAP');
        const hasConvCap = entryCode === 'CONVEYANCE' && it?.ruleCode === 'CONVEYANCE_DAILY_KM_CAP';

        let resultLine = '';
        if (hasTravelEnt) {
          const label = it?.travelSubtypeName || it?.travelModeName || entry.travelSubtypeName || entry.travelModeName || entryName;
          const reasonStr = entry.excessReason || it?.excessReason || '';
          resultLine = `Entry #${idx + 1} (${entryName} - ${label}):\n• Claimed: ${formatINR(entryReq)} -> Allowed: ${formatINR(entryAllowed)}${entryExcess > 0 ? `, Excess: ${formatINR(entryExcess)}` : ''}${reasonStr ? `\n• ${reasonStr}` : ''}`;
        } else if (hasConvCap) {
          resultLine = `Entry #${idx + 1} (${entryName}):\n• Allowed Limit: ${it?.limitText || ''}\n• Claimed: ${formatINR(entryReq)} -> Allowed: ${formatINR(entryAllowed)}${entryExcess > 0 ? `, Excess: ${formatINR(entryExcess)} beyond daily KM limit` : ' (Fully allowed)'}`;
        } else if (entryCode === 'CONVEYANCE') {
          resultLine = `Entry #${idx + 1} (${entryName}):\n• Claimed: ${formatINR(entryReq)} -> Allowed: ${formatINR(entryAllowed)} (Fully allowed)`;
        } else if (!isComb) {
          // For TRAVEL, OTHER: no combined limit values, directly show all payment is allowed
          resultLine = `Entry #${idx + 1} (${entryName}):\n• Claimed: ${formatINR(entryReq)} -> Allowed: ${formatINR(entryAllowed)} (All payment allowed - no limit cap)`;
        } else if (ordered.length > 1) {
          const empCaps = ordered.map(emp => {
            const ln = getEmployeeLevelNumber(emp);
            const gc = getEmployeeGradeCode(emp);
            const ent = findEntitlement(entitlements, ln, gc, destinationClass, entryCode);
            const cap = (ent && ent.amount > 0) ? ent.amount : 0;
            return cap > 0 ? `${emp.name}: ${formatINR(cap)}/day` : `${emp.name}: Actuals`;
          });
          const combinedCap = round2(employeeClaims.reduce((s, ec) => s + (ec.items[idx]?.policyLimit || 0), 0));
          const remLimitBeforeEntry = Math.max(0, round2(combinedCap - priorAllowedForType));
          const limitStr = combinedCap > 0
            ? `Individual limits per day: ${empCaps.join(', ')} (Combined daily limit: ${formatINR(combinedCap)})`
            : `Policy limit: Actuals (No limit)`;

          if (priorAllowedForType > 0 && combinedCap > 0) {
            const usedText = `(${formatINR(priorAllowedForType)} used in above entry, remaining limit: ${formatINR(remLimitBeforeEntry)})`;
            if (entryExcess > 0) {
              resultLine = `Entry #${idx + 1} (${entryName}${count > 1 ? ' (Combined daily limit)' : ''}):\n• ${limitStr} ${usedText}\n• Claimed: ${formatINR(entryReq)} -> Since ${formatINR(priorAllowedForType)} was used in above entry, only ${formatINR(remLimitBeforeEntry)} was remaining today. Therefore, ${formatINR(entryAllowed)} is allowed and ${formatINR(entryExcess)} is excess beyond daily limit`;
            } else {
              resultLine = `Entry #${idx + 1} (${entryName}${count > 1 ? ' (Combined daily limit)' : ''}):\n• ${limitStr} ${usedText}\n• Claimed: ${formatINR(entryReq)} -> Allowed: ${formatINR(entryAllowed)} (100% fully allowed within remaining limit of ${formatINR(remLimitBeforeEntry)})`;
            }
          } else {
            if (entryExcess > 0) {
              resultLine = `Entry #${idx + 1} (${entryName}${count > 1 ? ' (Combined daily limit)' : ''}):\n• ${limitStr}\n• Claimed: ${formatINR(entryReq)} -> Allowed: ${formatINR(entryAllowed)}, Excess: ${formatINR(entryExcess)} beyond policy limit`;
            } else {
              resultLine = `Entry #${idx + 1} (${entryName}${count > 1 ? ' (Combined daily limit)' : ''}):\n• ${limitStr}\n• Claimed: ${formatINR(entryReq)} -> Allowed: ${formatINR(entryAllowed)} (100% fully allowed)`;
            }
          }
        } else {
          const limStr = it?.limitText || (it?.policyLimit > 0 ? formatINR(it.policyLimit) : 'Actuals (No limit)');
          const baseCap = it?.policyLimit > 0 ? it.policyLimit : 0;
          const remLimitBeforeEntry = Math.max(0, round2(baseCap - priorAllowedForType));

          if (priorAllowedForType > 0 && baseCap > 0) {
            const usedText = `(${formatINR(priorAllowedForType)} used in above entry, remaining limit: ${formatINR(remLimitBeforeEntry)})`;
            if (entryExcess > 0) {
              resultLine = `Entry #${idx + 1} (${entryName}${count > 1 ? ' (Combined daily limit)' : ''}):\n• Limit: ${limStr} ${usedText}\n• Claimed: ${formatINR(entryReq)} -> Since ${formatINR(priorAllowedForType)} was used in above entry, only ${formatINR(remLimitBeforeEntry)} was remaining today. Therefore, ${formatINR(entryAllowed)} is allowed and ${formatINR(entryExcess)} is excess beyond daily limit`;
            } else {
              resultLine = `Entry #${idx + 1} (${entryName}${count > 1 ? ' (Combined daily limit)' : ''}):\n• Limit: ${limStr} ${usedText}\n• Claimed: ${formatINR(entryReq)} -> Allowed: ${formatINR(entryAllowed)} (100% fully allowed within remaining limit of ${formatINR(remLimitBeforeEntry)})`;
            }
          } else {
            if (entryExcess > 0) {
              resultLine = `Entry #${idx + 1} (${entryName}${count > 1 ? ' (Combined daily limit)' : ''}):\n• Limit: ${limStr}\n• Claimed: ${formatINR(entryReq)} -> Allowed: ${formatINR(entryAllowed)}, Excess: ${formatINR(entryExcess)} beyond policy limit`;
            } else {
              resultLine = `Entry #${idx + 1} (${entryName}${count > 1 ? ' (Combined daily limit)' : ''}):\n• Limit: ${limStr}\n• Claimed: ${formatINR(entryReq)} -> Allowed: ${formatINR(entryAllowed)} (100% fully allowed)`;
            }
          }
        }

        if (isComb) {
          runningPriorAllowed[entryCode] = round2(priorAllowedForType + entryAllowed);
        }
        return resultLine;
      });

      plainExplanation = `Multi-Entry Breakdown:\n\n${entrySummaries.join('\n\n')}\n\nGrand Total: Claimed ${formatINR(grandRequested)} | Allowed ${formatINR(grandAllowed)}${grandExcess > 0 ? ` | Excess ${formatINR(grandExcess)}` : ''}.`;
    }

    if (employeeClaims[0]?.items?.[0]) {
      employeeClaims[0].items[0].plainExplanation = plainExplanation;
    }

    let normalFoodSummary;
    if ((typeCounts.FOOD || 0) > 0) {
      const foodEntTotal = round2(ordered.reduce((s, emp) => {
        const ln = getEmployeeLevelNumber(emp);
        const gc = getEmployeeGradeCode(emp);
        const ent = findEntitlement(entitlements, ln, gc, destinationClass, 'FOOD');
        return s + ((ent && ent.amount > 0) ? ent.amount : 0);
      }, 0));
      const foodPriorTotal = round2(otherClaimsFood.reduce((s, v) => s + v, 0));
      const foodRemBefore = Math.max(0, round2(foodEntTotal - foodPriorTotal));
      const foodReqTotal = round2(
        input.entries
          .filter((e) => String(e.expenseType || '').toUpperCase() === 'FOOD')
          .reduce((s, e) => s + (Number(e.requestedAmount) || 0), 0)
      );
      const foodAllowTotal = round2(
        employeeClaims.reduce(
          (s, ec) =>
            s +
            (ec.items || [])
              .filter((it) => it.expenseType === 'FOOD')
              .reduce((is, it) => is + (Number(it.allowedAmount) || 0), 0),
          0
        )
      );
      const foodExcTotal = round2(Math.max(0, foodReqTotal - foodAllowTotal));
      if (foodEntTotal > 0) {
        normalFoodSummary = {
          foodDays: 1,
          entitlement: foodEntTotal,
          priorConsumed: foodPriorTotal,
          remainingBefore: foodRemBefore,
          remainingAfter: Math.max(0, round2(foodRemBefore - foodAllowTotal)),
          requested: foodReqTotal,
          allowed: foodAllowTotal,
          excess: foodExcTotal,
        };
      }
    }

    return {
      employeeClaims,
      grandRequested,
      grandAllowed,
      grandExcess,
      grandPolicyLimit,
      perDayLimit: ordered.length > 1 ? grandPolicyLimit : (firstEmpItems[0]?.policyLimit || grandPolicyLimit),
      payableAmount: grandAllowed,
      plainExplanation,
      foodSummary: normalFoodSummary,
    };
  }

  // Compute individual base policy limits (perDay * days)
  const isComb = isLodging || code === 'FOOD';
  const empLimits = ordered.map((emp) => {
    if (!isComb) {
      return round2((input.requestedAmount || 0) / ordered.length);
    }
    const levelNumber = getEmployeeLevelNumber(emp);
    const gradeCode = getEmployeeGradeCode(emp);
    const ent = findEntitlement(entitlements, levelNumber, gradeCode, destinationClass, code);
    const perDay = ent ? ent.amount : 0;
    return round2(perDay * days);
  });

  // Calculate tiered stay budget for lodging, or raw sum for other types
  const baseLodgingResult = isLodging
    ? computeLodgingPolicyLimit({ empLimits, ordered, policy, days })
    : {
      totalPolicyLimit: isComb ? round2(empLimits.reduce((s, lim) => s + lim, 0)) : round2(input.requestedAmount || 0),
      effectiveLimits: empLimits,
      ruleCode: isComb ? 'CATEGORY_ALLOWANCE' : 'ACTUALS_FULLY_ALLOWED',
      formula: '',
    };

  // Stay with relative (standard LODGING only — Day Allowance always follows the IN_HOTEL rule)
  const relativeStay = isLodging && !isDayAllowance && input.stayType === 'WITH_RELATIVE';
  let relativeStayPercent = null;
  if (relativeStay) {
    relativeStayPercent = resolveRelativeStayPercent(policy);
    if (relativeStayPercent === null) throw new Error('Relative stay allowance percentage is not configured in the expense policy.');
  }
  // Same-day stay (0 nights): no lodging allowance at all — only the Food section can be claimed.
  const zeroNightResult = {
    totalPolicyLimit: 0,
    effectiveLimits: ordered.map(() => 0),
    baseEffectiveLimits: ordered.map(() => 0),
    baseTotalPolicyLimit: 0,
    ruleCode: 'ZERO_NIGHTS',
    ruleDescription: 'Same-day check-in and check-out: 0 lodging nights',
    formula: '0 lodging nights (same-day check-in and check-out): no lodging allowance',
  };
  const dayAllowancePercent = isDayAllowance ? resolveDayAllowancePercent(policy) : null;
  const lodgingResult = isLodging && zeroNights
    ? zeroNightResult
    : (isDayAllowance
      ? applyDayAllowancePercent(baseLodgingResult, dayAllowancePercent)
      : (relativeStay
        ? applyRelativeStayPercent(baseLodgingResult, relativeStayPercent)
        : baseLodgingResult));

  const totalPolicyLimit = lodgingResult.totalPolicyLimit;
  // Stay with relative: claimed amount = final entitlement (no bill amount is entered)
  const reqTotal = isLodging && zeroNights ? 0 : (relativeStay ? lodgingResult.totalPolicyLimit : round2(input.requestedAmount || 0));
  const potentialExcess = isComb ? Math.max(0, round2(reqTotal - totalPolicyLimit)) : 0;

  // In multi-employee claims (lodging or food with 2+ employees):
  // - If bill <= combined limit, allocate requested share proportionally so no false excess is created
  // - If bill > combined limit, split the excess amount equally (half for both when 2, equal for N)
  const isMultiEmpShared = isComb && ordered.length >= 2 && totalPolicyLimit > 0;
  let shares = [];
  if (isMultiEmpShared) {
    if (potentialExcess > 0) {
      const excessShares = splitAmount(potentialExcess, ordered.length);
      shares = ordered.map((_, i) => round2(lodgingResult.effectiveLimits[i] + excessShares[i]));
    } else {
      let allocated = 0;
      for (let i = 0; i < ordered.length; i++) {
        if (i === ordered.length - 1) {
          shares.push(round2(reqTotal - allocated));
        } else {
          const share = round2(reqTotal * (lodgingResult.effectiveLimits[i] / totalPolicyLimit));
          shares.push(share);
          allocated = round2(allocated + share);
        }
      }
    }
  } else {
    shares = splitAmount(reqTotal, ordered.length);
  }

  const employeeClaims = [];
  for (let i = 0; i < ordered.length; i++) {
    const emp = ordered[i];
    const levelNumber = getEmployeeLevelNumber(emp);
    const gradeCode = getEmployeeGradeCode(emp);
    const items = [];
    const isOtherCode = code === 'OTHER';
    const isPurchaseCode = code === 'STOCK_PURCHASE' || (isOtherCode && ((input.entries?.[0]?.otherSubType || input.otherSubType || '').toUpperCase() === 'PURCHASE'));
    const item = {
      expenseType: code,
      expenseTypeName: code === 'STOCK_PURCHASE' ? (typeConfig?.name || 'Stock Purchase') : (isPurchaseCode ? 'Purchase' : typeConfig.name),
      customerName: input.customerName,
      description: input.remark,
      expenseDate: isLodgingMode ? input.fromDate : input.claimDate,
      city: input.destinationCity,
      cityClass: destinationClass,
      days: isLodgingMode ? days : 1,
      requestedAmount: shares[i],
      proofRequired: relativeStay ? false : typeConfig.proofRequired,
      proofStatus: (input.receipts && input.receipts.length) ? 'RECEIVED' : 'MISSING',
      vehicle: code === 'CONVEYANCE' ? (input.entries?.[0]?.vehicle || input.vehicle || '') : '',
      distanceKm: code === 'CONVEYANCE' ? Number(input.entries?.[0]?.distanceKm || input.distanceKm || 0) : 0,
      visitType: input.entries?.[0]?.visitType || input.visitType || (input.entries?.[0]?.isVisit || input.isVisit ? 'VISIT' : 'NO_VISIT'),
      isVisit: Boolean(input.entries?.[0]?.isVisit || input.isVisit || input.entries?.[0]?.visitType === 'VISIT' || input.visitType === 'VISIT'),
      numberPlatePhotos: code === 'CONVEYANCE' ? (input.entries?.[0]?.numberPlatePhotos || []) : [],
      startKmPhotos: code === 'CONVEYANCE' ? (input.entries?.[0]?.startKmPhotos || []) : [],
      endKmPhotos: code === 'CONVEYANCE' ? (input.entries?.[0]?.endKmPhotos || []) : [],
      serviceReports: code === 'CONVEYANCE' ? (input.entries?.[0]?.serviceReports || input.serviceReports || []) : [],
      otherSubType: isOtherCode ? (input.entries?.[0]?.otherSubType || input.otherSubType || 'NORMAL') : '',
      materialName: isPurchaseCode ? toStr(input.entries?.[0]?.materialName || input.materialName, 200).trim() : '',
      barcodeNumber: isPurchaseCode ? (input.entries?.[0]?.barcodeNumber || input.barcodeNumber || '') : '',
      quantity: isPurchaseCode ? toStr(input.entries?.[0]?.quantity || input.quantity, 100).trim() : '',
    };
    const itemDateStr = typeof item.expenseDate === 'string'
      ? item.expenseDate.slice(0, 10)
      : (item.expenseDate instanceof Date && !isNaN(item.expenseDate.getTime()))
        ? item.expenseDate.toISOString().slice(0, 10)
        : new Date().toISOString().slice(0, 10);
    const calc = await calculateItem({
      item,
      employeeLevelNumber: levelNumber,
      employeeGradeCode: gradeCode,
      entitlements,
      cityClass: destinationClass,
      policy,
      itemDate: itemDateStr,
    });

    // In multi-employee, relative-stay, or Day Allowance claims, apply the computed effective policy limit & allowed/excess
    if ((isMultiEmpShared || relativeStay || isDayAllowance) && lodgingResult.effectiveLimits) {
      calc.policyLimit = lodgingResult.effectiveLimits[i];
      calc.allowedAmount = Math.min(shares[i], lodgingResult.effectiveLimits[i]);
      calc.excessAmount = Math.max(0, round2(shares[i] - calc.allowedAmount));
    } else if (!isComb) {
      calc.policyLimit = shares[i];
      calc.allowedAmount = shares[i];
      calc.excessAmount = 0;
      calc.limitText = 'Actuals (Fully Allowed)';
    }

    // Audit snapshot of the Day Allowance (% of 1-day limit) or relative-stay adjustment applied to this item
    if (isDayAllowance) {
      const baseLimit = lodgingResult.baseEffectiveLimits ? lodgingResult.baseEffectiveLimits[i] : empLimits[i];
      const finalLimit = lodgingResult.effectiveLimits[i];
      calc.ruleCode = lodgingResult.ruleCode;
      calc.remainingLimit = Math.max(0, round2(finalLimit - calc.allowedAmount));
      calc.calculationBreakdown = {
        ...(calc.calculationBreakdown || {}),
        rule: lodgingResult.ruleCode,
        lodgingType: 'DAY_ALLOWANCE',
        stayType: 'IN_HOTEL',
        dayAllowancePercent,
        baseEntitlement: baseLimit,
        finalEntitlement: finalLimit,
        policyLimit: calc.policyLimit,
        allowedAmount: calc.allowedAmount,
        excessAmount: calc.excessAmount,
        steps: [
          ...((calc.calculationBreakdown && calc.calculationBreakdown.steps) || []),
          `Day Allowance (1 day): ${dayAllowancePercent}% × 1-day limit ${formatINR(baseLimit)} = ${formatINR(finalLimit)} -> MIN(${formatINR(shares[i])}, ${formatINR(finalLimit)}) = ${formatINR(calc.allowedAmount)}`,
        ],
      };
    } else if (relativeStay) {
      const baseLimit = lodgingResult.baseEffectiveLimits ? lodgingResult.baseEffectiveLimits[i] : empLimits[i];
      const finalLimit = lodgingResult.effectiveLimits[i];
      calc.ruleCode = lodgingResult.ruleCode;
      calc.remainingLimit = null;
      calc.calculationBreakdown = {
        ...(calc.calculationBreakdown || {}),
        rule: lodgingResult.ruleCode,
        stayType: 'WITH_RELATIVE',
        relativeStayPercent,
        baseEntitlement: baseLimit,
        finalEntitlement: finalLimit,
        policyLimit: calc.policyLimit,
        allowedAmount: calc.allowedAmount,
        excessAmount: calc.excessAmount,
        steps: [
          ...((calc.calculationBreakdown && calc.calculationBreakdown.steps) || []),
          `Stay at relative: ${relativeStayPercent}% × base entitlement ${formatINR(baseLimit)} = ${formatINR(finalLimit)} -> MIN(${formatINR(shares[i])}, ${formatINR(finalLimit)}) = ${formatINR(calc.allowedAmount)}`,
        ],
      };
    }

    // Same-day stay: 0 lodging nights -> lodging allowance is zero (food is calculated separately)
    if (isLodging && zeroNights) {
      Object.assign(calc, {
        policyLimit: 0,
        requestedAmount: 0,
        allowedAmount: 0,
        excessAmount: 0,
        remainingLimit: 0,
        perDayLimit: 0,
        ruleCode: 'ZERO_NIGHTS',
        formula: zeroNightResult.formula,
        limitText: '0 nights',
        plainExplanation: 'Check-in and check-out are on the same date (0 lodging nights), so no lodging allowance applies.',
      });
      calc.calculationBreakdown = { rule: 'ZERO_NIGHTS', nights: 0, plainExplanation: calc.plainExplanation, steps: [zeroNightResult.formula] };
    }

    items.push({ ...item, ...calc });
    const sum = (k) => round2(items.reduce((s, it) => s + (it[k] || 0), 0));
    employeeClaims.push({
      employee: {
        employeeId: emp._id,
        name: emp.name,
        employeeIdCode: emp.employeeIdCode,
        department: emp.department,
        levelName: emp.levelRef?.name || '',
        levelNumber,
        levelRef: emp.levelRef?._id || null,
        gradeCode,
        gradeRef: emp.gradeRef?._id || null,
        role: emp.role,
      },
      claimedBy: actor,
      items,
      requestedTotal: sum('requestedAmount'),
      allowedTotal: sum('allowedAmount'),
      excessTotal: sum('excessAmount'),
      policyLimitTotal: sum('policyLimit'),
      itemCount: items.length,
    });
  }

  const grandRequested = round2(employeeClaims.reduce((s, c) => s + c.requestedTotal, 0));
  const grandAllowed = isComb
    ? round2(Math.min(grandRequested, employeeClaims.reduce((s, c) => s + c.allowedTotal, 0)))
    : grandRequested;
  const grandExcess = isComb
    ? round2(Math.max(0, grandRequested - grandAllowed))
    : 0;
  const grandPolicyLimit = isComb
    ? round2(
      employeeClaims.reduce((s, c) => s + (c.policyLimitTotal !== undefined ? c.policyLimitTotal : (c.items[0]?.policyLimit ?? c.allowedTotal)), 0)
    )
    : grandRequested;

  // If shared claim with pooled limits, update explanation on the primary item
  if (!zeroNights && (isMultiEmpShared || ((relativeStay || isDayAllowance) && ordered.length >= 2)) && employeeClaims[0]?.items?.[0]) {
    const empLines = ordered.map((e, idx) => {
      const perDay = days > 0 ? round2(empLimits[idx] / days) : empLimits[idx];
      if (isDayAllowance) {
        const effLimit = lodgingResult.effectiveLimits[idx];
        return `${e.name || `Employee #${idx + 1}`}: ${formatINR(effLimit)} (${dayAllowancePercent}% of ${formatINR(perDay)}/day)`;
      }
      let tag = '';
      if (ordered.length === 2 && lodgingResult.meta) {
        if (idx === lodgingResult.meta.higherIdx) tag = ' (Higher)';
        else if (idx === lodgingResult.meta.lowerIdx) tag = ' (Lower)';
      }
      if (ordered.length === 3 && lodgingResult.meta) {
        if (idx === lodgingResult.meta.lowestIdx) tag = ' (Lowest)';
        else if (idx === lodgingResult.meta.highestIdx) tag = ' (Highest)';
        else if (idx === lodgingResult.meta.middleIdx) tag = ' (Middle)';
      }
      return days > 1
        ? `${e.name || `Employee #${idx + 1}`}: ${formatINR(perDay)}/night (Total: ${formatINR(empLimits[idx])} for ${days} nights)${tag}`
        : `${e.name || `Employee #${idx + 1}`}: ${formatINR(perDay)}/night${tag}`;
    });

    const combinedLimitText = isDayAllowance
      ? `Combined Day Allowance Limit: ${formatINR(grandPolicyLimit)} (1 day — ${dayAllowancePercent}% of ${formatINR(lodgingResult.baseTotalPolicyLimit)})`
      : (isLodging
        ? `Combined Whole Claim Limit: ${formatINR(grandPolicyLimit)} (${days} night${days > 1 ? 's' : ''})`
        : `Combined daily limit: ${formatINR(grandPolicyLimit)}`);

    let combinedExplanation = '';
    const perEmpExcessText = ordered.length > 1 && grandExcess > 0
      ? ` (${formatINR(round2(grandExcess / ordered.length))} excess per employee)`
      : '';

    const formulaPrefix = (isLodging && lodgingResult.formula) ? `${lodgingResult.formula}.\n\n` : '';
    const headerLabel = isDayAllowance ? 'Individual Day Allowance limits (1 day):' : 'Individual limits per night:';

    if (grandExcess > 0) {
      combinedExplanation = `${headerLabel}\n• ${empLines.join('\n• ')}\n\n${formulaPrefix}${combinedLimitText}.\n\nClaimed bill: ${formatINR(grandRequested)}. Therefore, ${formatINR(grandAllowed)} is allowed and ${formatINR(grandExcess)} is excess beyond policy limit${perEmpExcessText}.`;
    } else {
      combinedExplanation = `${headerLabel}\n• ${empLines.join('\n• ')}\n\n${formulaPrefix}${combinedLimitText}.\n\nClaimed bill: ${formatINR(grandRequested)}. Since your bill is within your ${isDayAllowance ? 'combined Day Allowance limit' : (isLodging ? 'combined whole claim limit' : 'combined daily limit')}, ${formatINR(grandAllowed)} is fully allowed.`;
    }

    if (relativeStay) {
      combinedExplanation = `${headerLabel}\n• ${empLines.join('\n• ')}\n\n${formulaPrefix}${combinedLimitText}.\n\n${isDayAllowance ? 'Day Allowance (stay at relative)' : 'Stay at relative'}: no hotel bill required. ${formatINR(grandAllowed)} is allowed.`;
    }

    const combinedFormula = lodgingResult.formula;

    for (let i = 0; i < employeeClaims.length; i++) {
      const ec = employeeClaims[i];
      if (ec.items && ec.items[0]) {
        const perDay = days > 0 ? round2(empLimits[i] / days) : empLimits[i];
        const effPerDay = days > 0 ? round2(lodgingResult.effectiveLimits[i] / days) : lodgingResult.effectiveLimits[i];
        ec.items[0].perDayLimit = isDayAllowance
          ? round2(lodgingResult.effectiveLimits[i])
          : (relativeStay ? effPerDay : perDay);
        ec.items[0].plainExplanation = combinedExplanation;
        ec.items[0].formula = combinedFormula;
        ec.items[0].limitText = isDayAllowance
          ? `${formatINR(grandPolicyLimit)} (Day Allowance — ${dayAllowancePercent}% of 1-day limit)`
          : `${formatINR(grandPolicyLimit)} (${days} nights combined)`;
        if (ec.items[0].calculationBreakdown) {
          ec.items[0].calculationBreakdown.plainExplanation = combinedExplanation;
          ec.items[0].calculationBreakdown.formula = combinedFormula;
        }
      }
    }
  } else if (isLodging && !zeroNights && employeeClaims[0]?.items?.[0]) {
    const e = ordered[0];
    const perDay = days > 0 ? round2(empLimits[0] / days) : empLimits[0];
    const effLimit = lodgingResult.effectiveLimits[0];
    const effPerDay = days > 0 ? round2(effLimit / days) : effLimit;
    const empLine = isDayAllowance
      ? `${e?.name || 'Employee'}: ${formatINR(effLimit)} (${dayAllowancePercent}% of ${formatINR(perDay)}/day)`
      : (relativeStay
        ? (days > 1
          ? `${e?.name || 'Employee'}: ${formatINR(effPerDay)}/night (Total: ${formatINR(effLimit)} for ${days} nights, ${relativeStayPercent}% of ${formatINR(perDay)}/night)`
          : `${e?.name || 'Employee'}: ${formatINR(effPerDay)}/night (${relativeStayPercent}% of ${formatINR(perDay)}/night)`)
        : (days > 1
          ? `${e?.name || 'Employee'}: ${formatINR(perDay)}/night (Total: ${formatINR(empLimits[0])} for ${days} nights)`
          : `${e?.name || 'Employee'}: ${formatINR(perDay)}/night`));

    const displayPerNight = (isDayAllowance || relativeStay) ? effPerDay : perDay;
    const baseLimitText = isDayAllowance
      ? `Day Allowance Limit: ${formatINR(grandPolicyLimit)} (${dayAllowancePercent}% of ${formatINR(lodgingResult.baseTotalPolicyLimit)} for 1 day)`
      : (days > 1
        ? `Whole Claim Limit: ${formatINR(grandPolicyLimit)} (${days} nights at ${formatINR(displayPerNight)}/night)`
        : `Whole Claim Limit: ${formatINR(grandPolicyLimit)} (${formatINR(displayPerNight)}/night)`);

    const limitText = !isDayAllowance && relativeStay
      ? `${baseLimitText} — stay at relative: ${relativeStayPercent}% of ${formatINR(lodgingResult.baseTotalPolicyLimit)}`
      : baseLimitText;

    const headerLabel = isDayAllowance ? 'Individual Day Allowance limit (1 day):' : 'Individual limit per night:';
    let singleExplanation = '';
    if (grandExcess > 0) {
      singleExplanation = `${headerLabel}\n• ${empLine}\n\n${lodgingResult.formula}.\n\n${limitText}.\n\nClaimed bill: ${formatINR(grandRequested)}. Therefore, ${formatINR(grandAllowed)} is allowed and ${formatINR(grandExcess)} is excess beyond policy limit.`;
    } else {
      singleExplanation = `${headerLabel}\n• ${empLine}\n\n${lodgingResult.formula}.\n\n${limitText}.\n\nClaimed bill: ${formatINR(grandRequested)}. Since your bill is within your policy limit, ${formatINR(grandAllowed)} is fully allowed.`;
    }

    if (relativeStay) {
      singleExplanation = `${headerLabel}\n• ${empLine}\n\n${lodgingResult.formula}.\n\n${limitText}.\n\n${isDayAllowance ? 'Day Allowance (stay at relative)' : 'Stay at relative'}: no hotel bill required. ${formatINR(grandAllowed)} is allowed.`;
    }

    const singleFormula = lodgingResult.formula;

    employeeClaims[0].items[0].plainExplanation = singleExplanation;
    employeeClaims[0].items[0].formula = singleFormula;
    employeeClaims[0].items[0].limitText = limitText;
    employeeClaims[0].items[0].perDayLimit = isDayAllowance
      ? effLimit
      : (relativeStay ? round2(perDay * (relativeStayPercent / 100)) : perDay);
    if (employeeClaims[0].items[0].calculationBreakdown) {
      employeeClaims[0].items[0].calculationBreakdown.plainExplanation = singleExplanation;
      employeeClaims[0].items[0].calculationBreakdown.formula = singleFormula;
    }
  } else if (!isComb && ordered.length > 1 && employeeClaims[0]?.items?.[0]) {
    const expl = `Claimed bill: ${formatINR(grandRequested)}. All payment of ${formatINR(grandAllowed)} is fully allowed across ${ordered.length} employees (${formatINR(round2(grandAllowed / ordered.length))} each).`;
    for (const ec of employeeClaims) {
      if (ec.items && ec.items[0]) {
        ec.items[0].plainExplanation = expl;
      }
    }
  }

  const primaryPerDay = isLodging && empLimits.length > 0
    ? (days > 0 ? round2(empLimits[0] / days) : empLimits[0])
    : null;

  // Lodging form — Food section: inclusive food days, shared date-wise food entitlement
  const lodgingTotals = { requested: grandRequested, allowed: grandAllowed, excess: grandExcess, policyLimit: grandPolicyLimit };
  let foodResult = null;
  if (isLodging && input.includeFood && (input.foodEntries || []).length) {
    foodResult = calculateLodgingFood({
      input,
      ordered,
      foodRows: ordered.map((emp) => (foodContext?.daily?.[String(emp._id)]) || []),
      destinationClass,
    });
    employeeClaims.forEach((ec, i) => {
      const fi = foodResult.items[i];
      ec.items.push(fi);
      ec.requestedTotal = round2((ec.requestedTotal || 0) + fi.requestedAmount);
      ec.allowedTotal = round2((ec.allowedTotal || 0) + fi.allowedAmount);
      ec.excessTotal = round2((ec.excessTotal || 0) + fi.excessAmount);
      ec.policyLimitTotal = round2((ec.policyLimitTotal || 0) + fi.policyLimit);
      ec.itemCount = ec.items.length;
    });
  }
  const fs = foodResult ? foodResult.summary : null;
  const lodgingExplanation = employeeClaims[0]?.items?.[0]?.plainExplanation || null;
  const foodExplanation = foodResult
    ? (ordered.length === 1
      ? foodResult.items[0].plainExplanation
      : foodResult.items.map((it, i) => `• ${ordered[i].name || `Employee #${i + 1}`}: ${it.plainExplanation}`).join('\n'))
    : null;

  return {
    employeeClaims,
    // Inclusive calendar days of the range (= food days) and lodging nights are reported separately
    numberOfDays: isLodgingMode ? daysBetween(input.fromDate, input.toDate) : days,
    numberOfNights: isDayAllowance ? 0 : days,
    lodgingNights: isLodgingMode ? (isDayAllowance ? 0 : days) : null,
    foodDays: isLodgingMode ? daysBetween(input.fromDate, input.toDate) : null,
    isSharedLodging: shared,
    grandRequested: round2(grandRequested + (fs ? fs.requested : 0)),
    grandAllowed: round2(grandAllowed + (fs ? fs.allowed : 0)),
    grandExcess: round2(grandExcess + (fs ? fs.excess : 0)),
    grandPolicyLimit: round2(grandPolicyLimit + (fs ? fs.entitlement : 0)),
    perDayLimit: isDayAllowance && primaryPerDay !== null
      ? round2(primaryPerDay * (dayAllowancePercent / 100))
      : (relativeStay && primaryPerDay !== null
        ? (days > 0 ? round2((lodgingResult.effectiveLimits?.[0] ?? 0) / days) : round2(lodgingResult.effectiveLimits?.[0] ?? 0))
        : primaryPerDay),
    plainExplanation: foodExplanation
      ? `${isDayAllowance ? `Day Allowance (1 day — ${dayAllowancePercent}% limit)` : `Lodging (${days} night${days === 1 ? '' : 's'})`}:\n${lodgingExplanation || ''}\n\nFood (${fs.foodDays} day${fs.foodDays === 1 ? '' : 's'}):\n${foodExplanation}`
      : lodgingExplanation,
    lodgingSummary: isLodging
      ? {
        nights: isDayAllowance ? 0 : days,
        days: isDayAllowance ? 1 : days,
        isDayAllowance,
        dayAllowancePercent: isDayAllowance ? dayAllowancePercent : undefined,
        ...lodgingTotals,
      }
      : undefined,
    foodSummary: fs || undefined,
    foodEntries: foodResult ? foodResult.foodEntries : undefined,
  };
}

/** Rebuild the API input shape from a stored claim (used when submitting a saved draft). */
function claimToInput(claim) {
  const key = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
  const storedEntries = (Array.isArray(claim.entries) && claim.entries.length > 0)
    ? claim.entries
    : (claim.employeeClaims?.[0]?.items || []);
  const entries = storedEntries.map((e) => {
    const eType = String(e.expenseType || '').toUpperCase();
    const isStoredPurchase = eType === 'STOCK_PURCHASE' || String(e.otherSubType || '').toUpperCase() === 'PURCHASE';
    // Own Vehicle amounts are always recomputed from the readings with the current rate
    const isKmTravel = eType === 'TRAVEL' && (e.travelWorkflow === 'KM_RATE' || e.travel?.workflow === 'KM_RATE');
    return {
      expenseType: eType === 'OTHER' && String(e.otherSubType || '').toUpperCase() === 'PURCHASE' ? 'STOCK_PURCHASE' : e.expenseType,
      otherSubType: eType === 'OTHER' && String(e.otherSubType || '').toUpperCase() !== 'PURCHASE' ? (e.otherSubType || 'NORMAL') : '',
      materialName: isStoredPurchase ? (e.materialName || '') : '',
      barcodeNumber: isStoredPurchase ? (e.barcodeNumber || '') : '',
      quantity: isStoredPurchase ? toStr(e.quantity, 100).trim() : '',
      requestedAmount: isKmTravel ? null : e.requestedAmount,
      remark: e.remark || e.description,
      vehicle: e.vehicle,
      distanceKm: Number(e.distanceKm ?? e.travel?.distanceKm ?? 0),
      travelModeId: e.travelModeId ? String(e.travelModeId) : (e.travel?.modeId || ''),
      travelModeCode: e.travelModeCode || e.travel?.modeCode || '',
      travelModeName: e.travelModeName || e.travel?.modeName || '',
      travelSubtypeId: e.travelSubtypeId ? String(e.travelSubtypeId) : (e.travel?.subtypeId || ''),
      travelSubtypeCode: e.travelSubtypeCode || e.travel?.subtypeCode || '',
      travelSubtypeName: e.travelSubtypeName || e.travel?.subtypeName || '',
      travelWorkflow: e.travelWorkflow || e.travel?.workflow || '',
      ratePerKm: e.ratePerKm ?? e.travel?.ratePerKm ?? null,
      startKm: e.startKm ?? e.travel?.startKm ?? null,
      endKm: e.endKm ?? e.travel?.endKm ?? null,
      visitType: (e.visitType === 'VISIT' || e.isVisit || claim.visitType === 'VISIT' || claim.isVisit) ? 'VISIT' : 'NO_VISIT',
      isVisit: Boolean(e.isVisit || e.visitType === 'VISIT' || claim.isVisit || claim.visitType === 'VISIT'),
      serviceReports: (e.serviceReports || []).map((r) => (r.toObject ? r.toObject() : r)),

      numberPlatePhotos: (e.numberPlatePhotos || []).map((r) => (r.toObject ? r.toObject() : r)),
      startKmPhotos: (e.startKmPhotos || []).map((r) => (r.toObject ? r.toObject() : r)),
      endKmPhotos: (e.endKmPhotos || []).map((r) => (r.toObject ? r.toObject() : r)),
      receipts: (e.receipts || e.attachments || []).map((r) => (r.toObject ? r.toObject() : r)),
    };
  });

  return normalizeInput({
    claimMode: claim.claimMode || 'NORMAL',
    lodgingType: claim.claimMode === 'LODGING' ? (claim.lodgingType || 'LODGING') : undefined,
    visitType: claim.visitType || (claim.isVisit ? 'VISIT' : undefined),
    isVisit: claim.isVisit,
    claimDate: key(claim.claimDate),
    fromDate: key(claim.fromDate),
    toDate: key(claim.toDate),
    stayType: claim.stayType || '',
    numberOfEmployees: claim.employeeCount || (claim.employeeClaims || []).length,
    employeeIds: (claim.employeeClaims || []).map((ec) => String(ec.employee?.employeeId?._id || ec.employee?.employeeId)),
    customerName: claim.trip?.customerName,
    customerId: claim.trip?.customerId ? String(claim.trip.customerId) : null,
    destinationCity: claim.trip?.destination,
    expenseType: claim.claimType,
    // Lodging + Food: grandRequested includes food, the lodging box is only the lodging amount
    requestedAmount: claim.claimMode === 'LODGING' && claim.lodgingSummary ? claim.lodgingSummary.requested : claim.grandRequested,
    remark: claim.trip?.purpose,
    entries,
    includeFood: !!claim.includeFood,
    foodEntries: (Array.isArray(claim.foodEntries) ? claim.foodEntries : []).map((f) => ({
      requestedAmount: f.requestedAmount,
      remark: f.remark,
      receipts: (f.receipts || []).map((r) => (r.toObject ? r.toObject() : r)),
    })),
    receipts: (claim.receipts || []).map((r) => (r.toObject ? r.toObject() : r)),
    serviceReports: (claim.serviceReports || []).map((r) => (r.toObject ? r.toObject() : r)),
    fullPayment: {
      requested: !!claim.fullPayment?.requested,
      reason: claim.fullPayment?.reason,
    },
    approverId: claim.managerApproval?.approver ? String(claim.managerApproval.approver._id || claim.managerApproval.approver) : '',
  });
}

module.exports = {
  round2,
  NON_BLOCKING_STATUSES,
  DEFAULT_CLAIM_RULES,
  DEFAULT_RECEIPT_RULES,
  DEFAULT_FULL_PAYMENT_RULES,
  DEFAULT_PAY_LIMIT_CONFIG,
  DEFAULT_CFO_APPROVAL_CONFIG,
  normalizeClaimTypeCode,
  VP_ONLY_FULL_PAYMENT_TYPES,
  extractClaimTypeCodes,
  isVpOnlyFullPaymentClaim,
  resolveApprovalAuthority,
  resolvePayLimitConfig,
  resolveCfoApprovalConfig,
  parseDateOnly,
  todayDateOnly,
  addDays,
  formatDate,
  formatINR,
  daysBetween,
  nightsBetween,
  travelItemFields,
  calculateLodgingFood,
  resolvePolicyConfig,
  isDefaultPastDaysExemptLevelName,
  isUserExemptFromNormalPastDays,
  resolveTypeConfig,
  getPolicyForDate,
  normalizeInput,
  validateClaimInput,
  splitAmount,
  computePayable,
  approvalKindFor,
  routeSubmission,
  evaluateDeadline,
  loadEmployees,
  getOutstationInfo,
  evaluateBusinessRules,
  calculateAmounts,
  claimToInput,
  STAY_TYPES,
  LODGING_TYPES,
  DAY_ALLOWANCE_PERCENT,
  parseRelativeStayPercent,
  resolveRelativeStayPercent,
  resolveDayAllowancePercent,
  applyRelativeStayPercent,
  applyDayAllowancePercent,
  computeRelativeStayPolicyLimit,
  computeLodgingPolicyLimit,
  ACTIVE_USER_EXCLUDED,
};
