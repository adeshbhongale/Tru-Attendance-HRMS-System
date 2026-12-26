/**
 * Payroll orchestration service:
 * 1. Syncs real company staff from the existing Employee Master (`User` collection)
 *    into `Employee` (preserving `uan` and `basicPay`), excluding system console role logins.
 * 2. Loads eligible employees, `PayrollEntry` docs, `CompanySetting`, Approved `Leave` days,
 *    and `Attendance` punch-in late marks, then computes each row via `payrollCalculator`.
 */

const Employee = require('../../../../models/Employee');
const User = require('../../../../models/User');
const Department = require('../../../../models/Department');
const Designation = require('../../../../models/Designation');
const CompanySetting = require('../../../../models/CompanySetting');
require('../../../../models/Shift');
const PayrollEntry = require('../models/PayrollEntry');
const LoanApplication = require('../../loan/models/LoanApplication');
const {
  getDaysInMonth,
  getCountedPeriod,
  countSundays,
  getISTMonthBoundaries,
  toIST,
} = require('./calendarService');
const {
  resolveEmployeeUsers,
  computeLateMarksForEmployees,
} = require('./lateMarkService');
const { computeLeavesForEmployees } = require('./leavePayrollService');
const { calculateRow, computeDisplayHalfDays, resolveSettings } = require('./payrollCalculator');

// Dedicated system/console login roles (not regular staff payroll records)
const SYSTEM_CONSOLE_ROLES = [
  'superadmin',
  'super_admin',
  'company_admin',
  'companyadmin',
  'hr_admin',
  'store_admin',
  'account_admin',
  'accounts_admin',
];

const SYSTEM_CONSOLE_ROLE_CODES = [
  'TCSA1',
  'SUPERADMIN',
  'SUPER_ADMIN',
  'TCCA1',
  'COMPANY_ADMIN',
  'COMPANYADMIN',
  'HR_ADMIN',
  'STORE_ADMIN',
  'TCSTR1',
  'ACCOUNT_ADMIN',
  'ACCOUNTS_ADMIN',
  'TCACC1',
];

function isSystemConsoleUser(userDoc) {
  if (!userDoc) return false;
  if (userDoc.scope === 'GLOBAL') return true;
  const role = String(userDoc.role || '').trim().toLowerCase();
  const roleCode = String(userDoc.roleCode || '').trim().toUpperCase();
  return (
    SYSTEM_CONSOLE_ROLES.includes(role) ||
    SYSTEM_CONSOLE_ROLE_CODES.includes(roleCode)
  );
}

/**
 * Natural sort comparator for employeeId strings.
 * Handles serial-suffixed codes like TCDI1A_001 .. TCHR11C_034 in numeric serial order,
 * and standard codes like EMP1, EMP2, EMP10 via natural alphanumeric sort.
 */
function naturalSort(a, b) {
  const strA = String(a || '').trim();
  const strB = String(b || '').trim();
  const suffixA = strA.match(/_(\d+)$/);
  const suffixB = strB.match(/_(\d+)$/);
  if (suffixA && suffixB) {
    const diff = parseInt(suffixA[1], 10) - parseInt(suffixB[1], 10);
    if (diff !== 0) return diff;
  }
  return strA.localeCompare(strB, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

function normalizeEmployeeStatus(status) {
  const s = String(status || 'ACTIVE').trim().toUpperCase();
  if (['INACTIVE', 'DISABLED', 'SUSPENDED', 'LOCKED'].includes(s)) return 'INACTIVE';
  if (s === 'TERMINATED') return 'TERMINATED';
  return 'ACTIVE';
}

/**
 * Sync real staff members from `User` (Employee Master) into `Employee` for this company.
 * Never overwrites `uan` or `basicPay` on existing `Employee` documents.
 */
async function syncCompanyEmployeesFromUsers(companyId) {
  const [staffUsers, existingEmployees, departments, designations] = await Promise.all([
    User.find({
      $or: [{ companyId }, { company: companyId }],
      scope: { $ne: 'GLOBAL' },
      role: { $nin: SYSTEM_CONSOLE_ROLES },
      roleCode: { $nin: SYSTEM_CONSOLE_ROLE_CODES },
    })
      .select(
        '_id name email mobile employeeIdCode department designation gender joiningDate status employmentStatus payrollEnabled createdAt updatedAt'
      )
      .lean(),
    Employee.find({ companyId })
      .select('_id userId employeeId name email phone gender departmentId designationId joiningDate status employmentStatus payrollEnabled updatedAt')
      .lean(),
    Department.find({ companyId }).select('_id name').lean(),
    Designation.find({ companyId }).select('_id name').lean(),
  ]);

  if (!staffUsers.length) return;

  const deptByName = new Map();
  for (const d of departments) {
    if (d.name) deptByName.set(String(d.name).trim().toLowerCase(), d._id);
  }
  const desigByName = new Map();
  for (const d of designations) {
    if (d.name) desigByName.set(String(d.name).trim().toLowerCase(), d._id);
  }

  const byUserId = new Map();
  const byEmpCode = new Map();
  for (const emp of existingEmployees) {
    if (emp.userId) byUserId.set(String(emp.userId), emp);
    if (emp.employeeId) byEmpCode.set(String(emp.employeeId).trim().toUpperCase(), emp);
  }

  const bulkOps = [];

  for (const u of staffUsers) {
    const uidStr = String(u._id);
    const empCode = String(
      u.employeeIdCode || u.mobile || uidStr.slice(-6)
    )
      .trim()
      .toUpperCase();
    if (!empCode || !u.name || !u.email) continue;

    const deptId = u.department
      ? deptByName.get(String(u.department).trim().toLowerCase()) || null
      : null;
    const desigId = u.designation
      ? desigByName.get(String(u.designation).trim().toLowerCase()) || null
      : null;
    const mappedStatus = normalizeEmployeeStatus(u.status);

    const existing = byUserId.get(uidStr) || byEmpCode.get(empCode);

    if (!existing) {
      bulkOps.push({
        updateOne: {
          filter: { companyId, employeeId: empCode },
          update: {
            $set: {
              userId: u._id,
              name: u.name.trim(),
              email: u.email.trim().toLowerCase(),
              phone: u.mobile || '',
              departmentId: deptId,
              designationId: desigId,
              joiningDate: u.joiningDate || u.createdAt || new Date(),
              gender: u.gender || '',
              status: mappedStatus,
              employmentStatus: u.employmentStatus || 'Training',
              payrollEnabled: u.payrollEnabled !== false,
            },
            $setOnInsert: {
              companyId,
              employeeId: empCode,
              uan: '',
              basicPay: 0,
              payPerDay: 0,
            },
          },
          upsert: true,
        },
      });
    } else {
      const updates = {};
      if (!existing.userId) {
        // Keep unpopulated link intact only if already matched; link when missing in production
        if (u.updatedAt && existing.updatedAt && new Date(u.updatedAt) >= new Date(existing.updatedAt)) {
          updates.userId = u._id;
        }
      }
      if (existing.userId && String(existing.userId) === uidStr) {
        if (u.name && u.name.trim() !== existing.name) updates.name = u.name.trim();
        if (deptId && String(existing.departmentId || '') !== String(deptId)) {
          updates.departmentId = deptId;
        }
        if (desigId && String(existing.designationId || '') !== String(desigId)) {
          updates.designationId = desigId;
        }
        if (u.employmentStatus && u.employmentStatus !== existing.employmentStatus) {
          updates.employmentStatus = u.employmentStatus;
        }
        if (
          u.payrollEnabled !== undefined &&
          (existing.payrollEnabled !== false) !== (u.payrollEnabled !== false)
        ) {
          updates.payrollEnabled = u.payrollEnabled !== false;
        }
        if (u.gender && u.gender !== existing.gender) {
          updates.gender = u.gender;
        }
        if (
          u.joiningDate &&
          u.updatedAt &&
          existing.updatedAt &&
          new Date(u.updatedAt) > new Date(existing.updatedAt)
        ) {
          updates.joiningDate = u.joiningDate;
        }
      }

      if (Object.keys(updates).length > 0) {
        bulkOps.push({
          updateOne: {
            filter: { _id: existing._id, companyId },
            update: { $set: updates },
          },
        });
      }
    }
  }

  if (bulkOps.length > 0) {
    await Employee.bulkWrite(bulkOps, { ordered: false }).catch(() => { });
  }
}

/**
 * Compare two (year, month) pairs. Returns < 0 if (y1, m1) < (y2, m2), 0 if equal, > 0 if greater.
 */
function compareYearMonth(y1, m1, y2, m2) {
  return (Number(y1) * 12 + Number(m1)) - (Number(y2) * 12 + Number(m2));
}

/**
 * Current IST { year, month } (month 1-12).
 */
function getCurrentISTYearMonth(now = new Date()) {
  const parts = toIST(now);
  return { year: parts.year, month: parts.month };
}

/**
 * Whether (year, month) is strictly before the current IST month.
 */
function isPreviousMonth(year, month, now = new Date()) {
  const cur = getCurrentISTYearMonth(now);
  return compareYearMonth(year, month, cur.year, cur.month) < 0;
}

/**
 * Ensure CompanySetting.payroll.policyHistory exists so previous months keep
 * their previous rules and new policies apply only from their effective month onward.
 */
async function ensurePayrollPolicyHistory(companyId, existingSetting = null, now = new Date()) {
  const settingDoc =
    existingSetting !== undefined && existingSetting !== null
      ? existingSetting
      : await CompanySetting.findOne({ companyId }).lean();

  if (Array.isArray(settingDoc?.payroll?.policyHistory) && settingDoc.payroll.policyHistory.length > 0) {
    return settingDoc.payroll.policyHistory;
  }

  const cur = settingDoc?.payroll || {};
  const nowIST = getCurrentISTYearMonth(now);

  // Baseline entry for all months before the new policy effective month (previous rules):
  // - 0 free late marks (every flat late mark charged)
  // - No Sunday working extra pay
  // - No >2hr monthly break deduction
  // - No 1.25x same-day leave penalty
  const previousRulesEntry = {
    effectiveFromYear: 1970,
    effectiveFromMonth: 1,
    lateStartTime: cur.lateStartTime || '09:30',
    halfDayTime: cur.halfDayTime || '10:30',
    lateFlatAmount: cur.lateFlatAmount ?? 300,
    allowedLateMarks: 0,
    approvedLeaveMultiplier: cur.approvedLeaveMultiplier ?? 1,
    uninformedAbsentMultiplier: cur.uninformedAbsentMultiplier ?? 2,
    rejectedLeaveAbsentMultiplier: cur.rejectedLeaveAbsentMultiplier ?? 2.5,
    enableSundayWorkPay: false,
    enableBreakDeduction: false,
    enableSameDayLeavePenalty: false,
    enableHolidayPolicyFilter: false,
    useLiveLeaveTypePaidFlag: false,
    updatedAt: new Date(0),
  };

  // Current new-policy entry effective starting current IST month onward
  const currentPolicyEntry = {
    effectiveFromYear: nowIST.year,
    effectiveFromMonth: nowIST.month,
    lateStartTime: cur.lateStartTime || '09:30',
    halfDayTime: cur.halfDayTime || '10:30',
    lateFlatAmount: cur.lateFlatAmount ?? 300,
    allowedLateMarks: cur.allowedLateMarks ?? 2,
    approvedLeaveMultiplier: cur.approvedLeaveMultiplier ?? 1,
    uninformedAbsentMultiplier: cur.uninformedAbsentMultiplier ?? 2,
    rejectedLeaveAbsentMultiplier: cur.rejectedLeaveAbsentMultiplier ?? 2.5,
    enableSundayWorkPay: true,
    enableBreakDeduction: true,
    enableSameDayLeavePenalty: true,
    enableHolidayPolicyFilter: true,
    useLiveLeaveTypePaidFlag: true,
    updatedAt: now instanceof Date ? now : new Date(now),
  };

  const initialHistory = [previousRulesEntry, currentPolicyEntry];

  try {
    if (settingDoc?._id) {
      const updated = await CompanySetting.findOneAndUpdate(
        {
          _id: settingDoc._id,
          $or: [
            { 'payroll.policyHistory': { $exists: false } },
            { 'payroll.policyHistory': { $size: 0 } },
          ],
        },
        { $set: { 'payroll.policyHistory': initialHistory } },
        { new: true }
      ).lean();
      if (updated?.payroll?.policyHistory?.length > 0) {
        return updated.payroll.policyHistory;
      }
      const fresh = await CompanySetting.findById(settingDoc._id).lean();
      if (fresh?.payroll?.policyHistory?.length > 0) {
        return fresh.payroll.policyHistory;
      }
    } else {
      const upserted = await CompanySetting.findOneAndUpdate(
        { companyId },
        {
          $setOnInsert: {
            companyId,
            'payroll.policyHistory': initialHistory,
          },
        },
        { upsert: true, new: true }
      ).lean();
      if (upserted?.payroll?.policyHistory?.length > 0) {
        return upserted.payroll.policyHistory;
      }
    }
  } catch (_) {
    // Fallback to computed history if concurrent write happened
    const latest = await CompanySetting.findOne({ companyId }).lean().catch(() => null);
    if (latest?.payroll?.policyHistory?.length > 0) {
      return latest.payroll.policyHistory;
    }
  }

  return initialHistory;
}

/**
 * Resolve the exact payroll settings applicable to (year, month) from policyHistory.
 */
function resolvePayrollSettingsForMonth(policyHistory = [], fallbackPayroll = {}, year, month) {
  const sorted = Array.isArray(policyHistory)
    ? [...policyHistory].sort((a, b) =>
        compareYearMonth(a.effectiveFromYear, a.effectiveFromMonth, b.effectiveFromYear, b.effectiveFromMonth)
      )
    : [];

  let matched = null;
  for (const entry of sorted) {
    if (compareYearMonth(entry.effectiveFromYear, entry.effectiveFromMonth, year, month) <= 0) {
      matched = entry;
    }
  }

  const latest = sorted.length > 0 ? sorted[sorted.length - 1] : null;
  const isLegacyBaseline = Boolean(
    matched &&
      Number(matched.effectiveFromYear) === 1970 &&
      Number(matched.effectiveFromMonth) === 1
  );
  const defaultRetentionForMonth = compareYearMonth(year, month, 2026, 12) < 0 ? 5 : 10;
  // Safe fallback for existing 1970-01 history docs created before the new flags / retention % were added
  const matchedWithDefaults = matched
    ? {
        ...matched,
        retentionPercentage:
          !isLegacyBaseline &&
          matched.retentionPercentage !== undefined &&
          matched.retentionPercentage !== null &&
          Number.isFinite(Number(matched.retentionPercentage))
            ? Number(matched.retentionPercentage)
            : defaultRetentionForMonth,
        enableHolidayPolicyFilter:
          typeof matched.enableHolidayPolicyFilter === 'boolean'
            ? matched.enableHolidayPolicyFilter
            : !isLegacyBaseline,
        useLiveLeaveTypePaidFlag:
          typeof matched.useLiveLeaveTypePaidFlag === 'boolean'
            ? matched.useLiveLeaveTypePaidFlag
            : !isLegacyBaseline,
      }
    : {
        ...(fallbackPayroll || {}),
        retentionPercentage: defaultRetentionForMonth,
      };

  const resolved = resolveSettings(matchedWithDefaults);
  const settings = {
    lateStartTime: resolved.lateStartTime,
    halfDayTime: resolved.halfDayTime,
    lateFlatAmount: resolved.lateFlatAmount,
    allowedLateMarks: resolved.allowedLateMarks,
    approvedLeaveMultiplier: resolved.approvedLeaveMultiplier,
    uninformedAbsentMultiplier: resolved.uninformedAbsentMultiplier,
    rejectedLeaveAbsentMultiplier: resolved.rejectedLeaveAbsentMultiplier,
    retentionPercentage: resolved.retentionPercentage,
    enableSundayWorkPay: resolved.enableSundayWorkPay,
    enableBreakDeduction: resolved.enableBreakDeduction,
    enableSameDayLeavePenalty: resolved.enableSameDayLeavePenalty,
    enableHolidayPolicyFilter: resolved.enableHolidayPolicyFilter,
    useLiveLeaveTypePaidFlag: resolved.useLiveLeaveTypePaidFlag,
  };

  const isPreviousRules = Boolean(
    matched &&
      latest &&
      compareYearMonth(
        matched.effectiveFromYear,
        matched.effectiveFromMonth,
        latest.effectiveFromYear,
        latest.effectiveFromMonth
      ) < 0
  );

  const policyInfo = {
    effectiveFromYear: matched?.effectiveFromYear ?? null,
    effectiveFromMonth: matched?.effectiveFromMonth ?? null,
    latestEffectiveFromYear: latest?.effectiveFromYear ?? null,
    latestEffectiveFromMonth: latest?.effectiveFromMonth ?? null,
    isPreviousRules,
  };

  return { settings, policyInfo };
}

/**
 * Extract the full serializable snapshot of a computed payroll row for locking.
 */
function extractRowSnapshot(row) {
  if (!row) return null;
  return {
    designation: row.designation || '',
    department: row.department || '',
    dateOfJoining: row.dateOfJoining || null,
    gender: row.gender || 'Male',
    uan: row.uan || '',
    esicNo: row.esicNo || '',
    panNo: row.panNo || '',
    grossSalary: row.grossSalary ?? row.basicPay ?? 0,
    basicPay: row.basicPay ?? 0,
    daysOfMonth: row.daysOfMonth ?? 0,
    payPerDay: row.payPerDay ?? 0,
    sunday: row.sunday ?? 0,
    sundayPayDays: row.sundayPayDays ?? 0,
    sundayWorkPay: row.sundayWorkPay ?? 0,
    leaves: row.leaves ?? 0,
    leavesComputed: row.leavesComputed ?? 0,
    leavesComputedExact: row.leavesComputedExact ?? 0,
    leavesOverridden: Boolean(row.leavesOverridden),
    halfDayLeaves: row.halfDayLeaves || { session1: 0, session2: 0, total: 0 },
    extraLeaveHalfDays: row.extraLeaveHalfDays ?? 0,
    totalHalfDays: row.totalHalfDays ?? 0,
    sundayWork: row.sundayWork || { halfDays: 0, fullDays: 0, totalPayDays: 0 },
    breakSummary: row.breakSummary || { totalMinutes: 0, excessMinutes: 0 },
    breakExcessMinutes: row.breakExcessMinutes ?? 0,
    breakDeduction: row.breakDeduction ?? 0,
    leaveBreakdown: row.leaveBreakdown || {
      approvedLeaveDays: 0,
      sameDay125LeaveDays: 0,
      paidLeaveDays: 0,
      paidHalfDays: 0,
      uninformedAbsentDays: 0,
      rejectedLeaveAbsentDays: 0,
    },
    lateCounts: row.lateCounts || {
      flatDays: 0,
      halfDays: 0,
      allowedLateMarks: 0,
      chargeableFlatDays: 0,
    },
    lateRuleWindow: row.lateRuleWindow || { lateStartTime: '09:30', halfDayTime: '10:30' },
    workingDays: row.workingDays ?? 0,
    total: row.total ?? 0,
    leaveDeduction: row.leaveDeduction ?? 0,
    halfDayDeduction: row.halfDayDeduction ?? 0,
    halfDayDeductionComputed: row.halfDayDeductionComputed ?? 0,
    halfDayDeductionOverridden: Boolean(row.halfDayDeductionOverridden),
    lateDeduction: row.lateDeduction ?? 0,
    lateDeductionComputed: row.lateDeductionComputed ?? 0,
    lateDeductionOverridden: Boolean(row.lateDeductionOverridden),
    otherDeduction: row.otherDeduction ?? 0,
    netPay: row.netPay ?? 0,
    employmentStatus: row.employmentStatus || 'Training',
    pf: row.pf ?? 0,
    esic: row.esic ?? 0,
    pt: row.pt ?? 0,
    ptComputed: row.ptComputed ?? 0,
    ptOverridden: Boolean(row.ptOverridden),
    statutoryTotal: row.statutoryTotal ?? 0,
    statutoryTotalComputed: row.statutoryTotalComputed ?? 0,
    statutoryTotalOverridden: Boolean(row.statutoryTotalOverridden),
    finalPay: row.finalPay ?? 0,
    retention: row.retention ?? 0,
    retentionComputed: row.retentionComputed ?? 0,
    retentionOverridden: Boolean(row.retentionOverridden),
    advance: row.advance ?? 0,
    loan: row.loan ?? 0,
    incentive: row.incentive ?? 0,
    salarySlab: row.salarySlab || '',
    bankPay: row.bankPay ?? 0,
  };
}

/**
 * Hydrate a locked row directly from its stored lockedSnapshot so no external
 * policy or employee master change can ever alter a verified previous-month salary.
 */
function hydrateRowFromSnapshot(snapshot, emp, entry, { month, userDoc = null, isPrevMonth = true }) {
  const empKey = String(emp._id);
  const linkedUserId = String(userDoc?._id || emp?.userId?._id || emp?.userId || '') || null;
  return {
    ...snapshot,
    employeeObjectId: empKey,
    userId: linkedUserId,
    employeeId: emp.employeeId || userDoc?.employeeIdCode || '',
    name: emp.name || userDoc?.name || '',
    esicNo: emp.esicNo || snapshot.esicNo || '',
    panNo: emp.panNo || snapshot.panNo || '',
    grossSalary: snapshot.grossSalary ?? snapshot.basicPay ?? 0,
    month,
    verified: Boolean(entry?.verified),
    locked: Boolean(isPrevMonth && entry?.verified),
    lockedAt: entry?.lockedAt || entry?.updatedAt || null,
  };
}

/**
 * Recalculate a locked row after HR confirms an explicit edit, keeping the snapshot's
 * immutable historical context (employmentStatus, workingDays, attendance/leave counts)
 * intact while applying the newly edited fields under that month's rules.
 */
function recalculateRowFromSnapshot(snapshot, emp, entry, payrollSettings, { month, userDoc = null, isPrevMonth = true }) {
  const empKey = String(emp._id);
  const leavesComputedExact = snapshot.leavesComputedExact ?? snapshot.leavesComputed ?? 0;
  const leavesComputed = Math.max(0, Math.floor(leavesComputedExact));
  const leavesOverridden =
    entry?.leaves !== null &&
    entry?.leaves !== undefined &&
    Number.isFinite(Number(entry.leaves));
  const effectiveLeaves = leavesOverridden ? Math.max(0, Math.floor(Number(entry.leaves))) : leavesComputed;
  const leaveUnitsExact = leavesOverridden ? effectiveLeaves : leavesComputedExact;

  const employmentStatus = snapshot.employmentStatus || 'Training';
  const isPermanent = String(employmentStatus).trim().toLowerCase() === 'permanent';
  const gender = snapshot.gender || 'Male';
  const effectiveBasicPay =
    entry?.basicPayOverride !== null && entry?.basicPayOverride !== undefined
      ? entry.basicPayOverride
      : (snapshot.basicPay ?? emp.basicPay ?? 0);
  const effectiveUan = isPermanent
    ? (entry?.uanOverride !== null && entry?.uanOverride !== undefined
        ? entry.uanOverride
        : (snapshot.uan ?? emp.uan ?? ''))
    : '';

  const countedDays = (Number(snapshot.workingDays) || 0) + (Number(snapshot.sunday) || 0);
  const flatDays = Number(snapshot.lateCounts?.flatDays) || 0;
  const halfDays = Number(snapshot.lateCounts?.halfDays) || 0;
  const shiftHalfDays = Number(snapshot.halfDayLeaves?.total) || 0;

  const rowCalc = calculateRow({
    basicPay: effectiveBasicPay,
    daysOfMonth: snapshot.daysOfMonth ?? 30,
    countedDays,
    sunday: snapshot.sunday ?? 0,
    sundayPayDays: snapshot.sundayPayDays ?? 0,
    breakExcessMinutes: snapshot.breakExcessMinutes ?? 0,
    leaves: effectiveLeaves,
    leaveUnitsExact,
    flatDays,
    halfDays,
    approvedHalfDays: shiftHalfDays,
    lateDeductionOverride: entry?.lateDeductionOverride ?? null,
    halfDayDeductionOverride: entry?.halfDayDeductionOverride ?? null,
    otherDeduction: entry?.otherDeduction ?? 0,
    employmentStatus,
    gender,
    month,
    pf: entry?.pf ?? 0,
    esic: entry?.esic ?? 0,
    ptOverride: entry?.ptOverride ?? null,
    statutoryTotalOverride: entry?.statutoryTotalOverride ?? null,
    retentionOverride: entry?.retentionOverride ?? null,
    advance: entry?.advance ?? 0,
    loan: entry?.loan ?? 0,
    incentive: entry?.incentive ?? 0,
    settings: payrollSettings,
  });

  const { extraLeaveHalfDays, totalHalfDays } = computeDisplayHalfDays({
    lateHalfDays: halfDays,
    shiftHalfDays,
    leavesComputedExact,
    leavesOverridden,
  });

  return {
    employeeObjectId: empKey,
    userId: String(userDoc?._id || emp?.userId?._id || emp?.userId || '') || null,
    employeeId: emp.employeeId || userDoc?.employeeIdCode || '',
    name: emp.name || userDoc?.name || '',
    designation: snapshot.designation || '',
    department: snapshot.department || '',
    dateOfJoining: snapshot.dateOfJoining || emp.joiningDate || null,
    gender,
    month,
    uan: effectiveUan,
    esicNo: emp.esicNo || snapshot.esicNo || '',
    panNo: emp.panNo || snapshot.panNo || '',
    ...rowCalc,
    leavesComputed,
    leavesComputedExact,
    leavesOverridden,
    halfDayLeaves: snapshot.halfDayLeaves || { session1: 0, session2: 0, total: 0 },
    extraLeaveHalfDays,
    totalHalfDays,
    sundayWork: snapshot.sundayWork || { halfDays: 0, fullDays: 0, totalPayDays: 0 },
    breakSummary: snapshot.breakSummary || { totalMinutes: 0, excessMinutes: 0 },
    leaveBreakdown: snapshot.leaveBreakdown || {
      approvedLeaveDays: 0,
      sameDay125LeaveDays: 0,
      paidLeaveDays: 0,
      paidHalfDays: 0,
      uninformedAbsentDays: 0,
      rejectedLeaveAbsentDays: 0,
    },
    lateRuleWindow: snapshot.lateRuleWindow || {
      lateStartTime: payrollSettings.lateStartTime,
      halfDayTime: payrollSettings.halfDayTime,
    },
    verified: Boolean(entry?.verified),
    locked: Boolean(isPrevMonth && entry?.verified),
    lockedAt: entry?.lockedAt || entry?.updatedAt || null,
  };
}

/**
 * Shared row builder for a given array of populated Employee documents.
 */
async function buildRowsForEmployees({
  companyId,
  employees,
  month,
  year,
  now = new Date(),
  recalculateFromSnapshotIds = null,
}) {
  const daysOfMonth = getDaysInMonth(year, month);
  const companySetting = await CompanySetting.findOne({ companyId }).lean();
  const policyHistory = await ensurePayrollPolicyHistory(companyId, companySetting, now);
  const { settings: payrollSettings, policyInfo } = resolvePayrollSettingsForMonth(
    policyHistory,
    companySetting?.payroll || {},
    year,
    month
  );
  const isPrevMonth = isPreviousMonth(year, month, now);

  if (!employees.length) {
    return {
      daysOfMonth,
      settings: payrollSettings,
      policyInfo,
      isPreviousMonth: isPrevMonth,
      rows: [],
      totals: {
        basicPay: 0,
        total: 0,
        leaveDeduction: 0,
        halfDayDeduction: 0,
        lateDeduction: 0,
        otherDeduction: 0,
        netPay: 0,
        pf: 0,
        esic: 0,
        pt: 0,
        statutoryTotal: 0,
        finalPay: 0,
        retention: 0,
        advance: 0,
        loan: 0,
        incentive: 0,
        bankPay: 0,
      },
    };
  }

  const employeeIds = employees.map((e) => e._id);

  const [entries, resolvedUsers, paidLoans] = await Promise.all([
    PayrollEntry.find({
      companyId,
      employee: { $in: employeeIds },
      month,
      year,
    }).lean(),
    resolveEmployeeUsers(companyId, employees),
    LoanApplication.find({
      companyId,
      status: 'PAID',
    })
      .select('employee user employeeCode monthlyEmi tenureMonths accountsApproval.paidAt applicationDate createdAt deferments')
      .lean(),
  ]);

  const entryMap = new Map();
  for (const entry of entries) {
    entryMap.set(String(entry.employee), entry);
  }

  // Map active Paid Loan EMIs for this (year, month) onto each Employee
  const empByUserId = new Map();
  const empByCode = new Map();
  for (const emp of employees) {
    const empKey = String(emp._id);
    const uid = emp.userId && typeof emp.userId === 'object' ? emp.userId._id : emp.userId;
    if (uid) empByUserId.set(String(uid), empKey);
    if (emp.employeeId) empByCode.set(String(emp.employeeId).trim().toUpperCase(), empKey);
  }

  const activeLoanEmiMap = new Map();
  const loanDefermentMap = new Map();
  const loanDeferredThisMonthSet = new Set();
  const prevDeferMonth = month === 1 ? 12 : month - 1;
  const prevDeferYear = month === 1 ? year - 1 : year;

  for (const loan of paidLoans) {
    const emi = Number(loan.monthlyEmi) || 0;
    const tenure = Number(loan.tenureMonths) || 0;
    if (emi <= 0 || tenure <= 0) continue;

    const activeDeferments = (loan.deferments || []).filter(
      (d) => String(d.status || '').toUpperCase() === 'ACTIVE'
    );
    const effectiveTenure = tenure + activeDeferments.length;

    const paidDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
    if (!paidDate) continue;
    const istDate = new Date(new Date(paidDate).getTime() + 5.5 * 60 * 60 * 1000);
    const paidYear = istDate.getUTCFullYear();
    const paidMonth = istDate.getUTCMonth() + 1;
    const monthsElapsed = (year - paidYear) * 12 + (month - paidMonth);
    if (monthsElapsed < 0 || monthsElapsed >= effectiveTenure) continue;

    let targetEmpKey = loan.employee ? String(loan.employee) : null;
    if (!targetEmpKey || !employees.some((e) => String(e._id) === targetEmpKey)) {
      targetEmpKey = (loan.user && empByUserId.get(String(loan.user))) || null;
    }
    if (!targetEmpKey && loan.employeeCode) {
      targetEmpKey = empByCode.get(String(loan.employeeCode).trim().toUpperCase()) || null;
    }
    if (!targetEmpKey) continue;

    const isDeferredThisMonth = activeDeferments.some(
      (d) => Number(d.month) === Number(month) && Number(d.year) === Number(year)
    );
    if (isDeferredThisMonth) {
      loanDeferredThisMonthSet.add(targetEmpKey);
    } else {
      activeLoanEmiMap.set(targetEmpKey, (activeLoanEmiMap.get(targetEmpKey) || 0) + Math.round(emi));
    }

    const prevMonthDeferment = activeDeferments.find(
      (d) => Number(d.month) === prevDeferMonth && Number(d.year) === prevDeferYear
    );
    if (prevMonthDeferment) {
      const charge = Math.round(Number(prevMonthDeferment.chargeAmount) || 500);
      loanDefermentMap.set(targetEmpKey, (loanDefermentMap.get(targetEmpKey) || 0) + charge);
    }
  }

  // Only compute attendance/leaves for employees that don't already have a frozen locked snapshot
  const liveEmployees = employees.filter((emp) => {
    const empKey = String(emp._id);
    const entry = entryMap.get(empKey);
    const isSnapEdit = Boolean(recalculateFromSnapshotIds && recalculateFromSnapshotIds.has(empKey) && entry?.lockedSnapshot);
    const isFrozen = Boolean(isPrevMonth && entry?.verified && entry?.lockedSnapshot && !isSnapEdit);
    return !isFrozen && !isSnapEdit;
  });

  const periodsByEmployee = new Map();
  for (const emp of liveEmployees) {
    periodsByEmployee.set(
      String(emp._id),
      getCountedPeriod({
        year,
        month,
        joiningDate: emp.joiningDate,
        leavingDate: emp.leavingDate,
      })
    );
  }

  // Fetch Approved Leaves + Absent (with/without Rejected Leave) + Sunday Working + Monthly Breaks
  const {
    leavesMap,
    halfDaySessionsByUser,
    halfDayLeaveCounts,
    leaveBreakdowns,
    sundayWorkMap,
    breakSummaryMap,
  } = liveEmployees.length > 0
    ? await computeLeavesForEmployees({
        companyId,
        employees: liveEmployees,
        year,
        month,
        periodsByEmployee,
        resolvedUsers,
        settings: payrollSettings,
      })
    : {
        leavesMap: new Map(),
        halfDaySessionsByUser: new Map(),
        halfDayLeaveCounts: new Map(),
        leaveBreakdowns: new Map(),
        sundayWorkMap: new Map(),
        breakSummaryMap: new Map(),
      };

  // Compute late marks using Attendance + Shift sessions + Half-Day leave sessions
  const lateMarksMap = liveEmployees.length > 0
    ? await computeLateMarksForEmployees({
        companyId,
        employees: liveEmployees,
        year,
        month,
        periodsByEmployee,
        resolvedUsers,
        halfDaySessionsByUser,
        settings: payrollSettings,
      })
    : new Map();

  const rows = [];
  const snapshotBackfillOps = [];
  const totals = {
    grossSalary: 0,
    basicPay: 0,
    total: 0,
    leaveDeduction: 0,
    halfDayDeduction: 0,
    lateDeduction: 0,
    otherDeduction: 0,
    netPay: 0,
    pf: 0,
    esic: 0,
    pt: 0,
    statutoryTotal: 0,
    finalPay: 0,
    retention: 0,
    advance: 0,
    loan: 0,
    loanDeferment: 0,
    incentive: 0,
    bankPay: 0,
    basicSalary: 0,
    da: 0,
    hra: 0,
    washingAllowance: 0,
    otherAllowance: 0,
  };

  for (const emp of employees) {
    const empKey = String(emp._id);
    const entry = entryMap.get(empKey);
    const userDoc = resolvedUsers.get(empKey)?.userDoc || null;
    const isSnapEdit = Boolean(recalculateFromSnapshotIds && recalculateFromSnapshotIds.has(empKey) && entry?.lockedSnapshot);

    let row;
    if (isPrevMonth && entry?.verified && entry?.lockedSnapshot && !isSnapEdit) {
      row = hydrateRowFromSnapshot(entry.lockedSnapshot, emp, entry, {
        month,
        userDoc,
        isPrevMonth,
      });
    } else if (isSnapEdit) {
      row = recalculateRowFromSnapshot(entry.lockedSnapshot, emp, entry, payrollSettings, {
        month,
        userDoc,
        isPrevMonth,
      });
    } else {
      const period = periodsByEmployee.get(empKey);
      const sunday = countSundays(period.start, period.end);

      const leavesComputedExact = leavesMap.get(empKey) ?? 0;
      const leavesComputed = Math.max(0, Math.floor(leavesComputedExact));
      const leavesOverridden =
        entry?.leaves !== null &&
        entry?.leaves !== undefined &&
        Number.isFinite(Number(entry.leaves));
      const effectiveLeaves = leavesOverridden ? Math.max(0, Math.floor(Number(entry.leaves))) : leavesComputed;
      const leaveUnitsExact = leavesOverridden ? effectiveLeaves : leavesComputedExact;

      const lateDeductionOverride = entry?.lateDeductionOverride ?? null;
      const halfDayDeductionOverride = entry?.halfDayDeductionOverride ?? null;
      const empLateCounts = lateMarksMap.get(empKey) || { flatDays: 0, halfDays: 0 };
      const halfDayLeaves = halfDayLeaveCounts.get(empKey) || { session1: 0, session2: 0, total: 0 };
      const sundayWork = sundayWorkMap?.get(empKey) || { halfDays: 0, fullDays: 0, totalPayDays: 0 };
      const breakSummary = breakSummaryMap?.get(empKey) || { totalMinutes: 0, excessMinutes: 0 };
      const employmentStatus =
        (isPrevMonth && entry?.employmentStatusOverride) ||
        userDoc?.employmentStatus ||
        emp.employmentStatus ||
        'Training';
      const gender = userDoc?.gender || emp.gender || 'Male';
      const effectiveBasicPay =
        isPrevMonth && entry?.basicPayOverride !== null && entry?.basicPayOverride !== undefined
          ? entry.basicPayOverride
          : (emp.basicPay ?? 0);
      const effectiveUan =
        String(employmentStatus).trim().toLowerCase() === 'permanent'
          ? (isPrevMonth && entry?.uanOverride !== null && entry?.uanOverride !== undefined
              ? entry.uanOverride
              : (emp.uan || ''))
          : '';

      const activeLoanEmi = activeLoanEmiMap.get(empKey) ?? 0;
      const effectiveLoan = entry?.loan && Number(entry.loan) > 0 ? Number(entry.loan) : activeLoanEmi;

      const rowCalc = calculateRow({
        basicPay: effectiveBasicPay,
        daysOfMonth,
        countedDays: period.countedDays,
        sunday,
        sundayPayDays: sundayWork.totalPayDays,
        breakExcessMinutes: breakSummary.excessMinutes,
        leaves: effectiveLeaves,
        leaveUnitsExact,
        flatDays: empLateCounts.flatDays,
        halfDays: empLateCounts.halfDays,
        approvedHalfDays: halfDayLeaves.total,
        lateDeductionOverride,
        halfDayDeductionOverride,
        otherDeduction: entry?.otherDeduction ?? 0,
        employmentStatus,
        gender,
        month,
        pf: entry?.pf ?? 0,
        esic: entry?.esic ?? 0,
        ptOverride: entry?.ptOverride ?? null,
        statutoryTotalOverride: entry?.statutoryTotalOverride ?? null,
        retentionOverride: entry?.retentionOverride ?? null,
        advance: entry?.advance ?? 0,
        loan: effectiveLoan,
        incentive: entry?.incentive ?? 0,
        settings: payrollSettings,
      });

      let designation = '';
      if (emp.designationId?.name) {
        designation = emp.designationId.name;
      } else if (userDoc?.designation) {
        designation =
          typeof userDoc.designation === 'object'
            ? userDoc.designation.name || ''
            : String(userDoc.designation);
      }

      let department = '';
      if (emp.departmentId?.name) {
        department = emp.departmentId.name;
      } else if (userDoc?.department) {
        department =
          typeof userDoc.department === 'object'
            ? userDoc.department.name || ''
            : String(userDoc.department);
      }

      const { extraLeaveHalfDays, totalHalfDays } = computeDisplayHalfDays({
        lateHalfDays: empLateCounts.halfDays,
        shiftHalfDays: halfDayLeaves.total,
        leavesComputedExact,
        leavesOverridden,
      });

      const isLockedRow = Boolean(isPrevMonth && entry?.verified);
      row = {
        employeeObjectId: empKey,
        userId: String(userDoc?._id || emp?.userId?._id || emp?.userId || '') || null,
        employeeId: emp.employeeId || userDoc?.employeeIdCode || '',
        name: emp.name || userDoc?.name || '',
        designation,
        department,
        dateOfJoining: emp.joiningDate || userDoc?.joiningDate || null,
        gender,
        month,
        uan: effectiveUan,
        esicNo: emp.esicNo || '',
        panNo: emp.panNo || '',
        ...rowCalc,
        leavesComputed,
        leavesComputedExact,
        leavesOverridden,
        halfDayLeaves,
        extraLeaveHalfDays,
        totalHalfDays,
        sundayWork,
        breakSummary,
        leaveBreakdown: leaveBreakdowns.get(empKey) || {
          approvedLeaveDays: 0,
          sameDay125LeaveDays: 0,
          paidLeaveDays: 0,
          paidHalfDays: 0,
          uninformedAbsentDays: 0,
          rejectedLeaveAbsentDays: 0,
        },
        lateRuleWindow: {
          lateStartTime: userDoc?.shift?.payrollLateStartTime || payrollSettings.lateStartTime,
          halfDayTime: userDoc?.shift?.payrollHalfDayTime || payrollSettings.halfDayTime,
        },
        verified: Boolean(entry?.verified),
        locked: isLockedRow,
        lockedAt: isLockedRow ? (entry?.lockedAt || entry?.updatedAt || new Date()) : null,
      };

      // Lazily freeze existing already-verified previous-month entries (e.g. 36/41 already verified in DB)
      if (isLockedRow && entry?._id && !entry.lockedSnapshot) {
        snapshotBackfillOps.push({
          updateOne: {
            filter: { _id: entry._id, lockedSnapshot: null },
            update: {
              $set: {
                locked: true,
                lockedAt: entry.lockedAt || entry.updatedAt || new Date(),
                lockedSnapshot: extractRowSnapshot(row),
              },
            },
          },
        });
      }
    }

    const isPermanentRow =
      String(row.employmentStatus || userDoc?.employmentStatus || emp.employmentStatus || 'Training')
        .trim()
        .toLowerCase() === 'permanent';
    const rawBasicSalary =
      entry?.basicSalary !== undefined && entry?.basicSalary !== null && entry.basicSalary > 0
        ? entry.basicSalary
        : (entry?.basicDA ?? 0);
    const basicSalary = isPermanentRow ? rawBasicSalary : 0;
    const da = isPermanentRow ? (entry?.da ?? 0) : 0;
    const hra = isPermanentRow ? (entry?.hra ?? 0) : 0;
    const washingAllowance = isPermanentRow ? (entry?.washingAllowance ?? 0) : 0;
    const otherAllowance = isPermanentRow ? (entry?.otherAllowance ?? 0) : 0;
    const loanDeferment = loanDefermentMap.get(empKey) ?? 0;

    row.accountsPaid = Boolean(entry?.accountsPaid);
    row.accountsPaidAt = entry?.accountsPaidAt || null;
    row.payslipGenerated = Boolean(entry?.payslipGenerated);
    row.payslipGeneratedAt = entry?.payslipGeneratedAt || null;
    row.basicSalary = basicSalary;
    row.da = da;
    row.hra = hra;
    row.washingAllowance = washingAllowance;
    row.otherAllowance = otherAllowance;
    row.loanDeferment = loanDeferment;
    row.loanDeferredThisMonth = loanDeferredThisMonthSet.has(empKey);
    row.incentive = row.incentive ?? entry?.incentive ?? 0;
    row.salaryOnHold = Boolean(entry?.salaryOnHold);
    row.salarySlab =
      (entry?.salarySlabOverride !== null && entry?.salarySlabOverride !== undefined && entry?.salarySlabOverride !== '')
        ? entry.salarySlabOverride
        : (row.salarySlab || userDoc?.salarySlab || emp.salarySlab || '');
    row.bankDetails = userDoc?.bankDetails || emp.bankDetails || { personal: {}, salary: {} };

    rows.push(row);

    totals.grossSalary += row.grossSalary ?? row.basicPay ?? 0;
    totals.basicPay += row.basicPay ?? 0;
    totals.total += row.total ?? 0;
    totals.leaveDeduction += row.leaveDeduction ?? 0;
    totals.halfDayDeduction += row.halfDayDeduction ?? 0;
    totals.lateDeduction += row.lateDeduction ?? 0;
    totals.otherDeduction += row.otherDeduction ?? 0;
    totals.netPay += row.netPay ?? 0;
    totals.pf += row.pf ?? 0;
    totals.esic += row.esic ?? 0;
    totals.pt += row.pt ?? 0;
    totals.statutoryTotal += row.statutoryTotal ?? 0;
    totals.finalPay += row.finalPay ?? 0;
    totals.retention += row.retention ?? 0;
    totals.advance += row.advance ?? 0;
    totals.loan += row.loan ?? 0;
    totals.loanDeferment += loanDeferment;
    totals.incentive += row.incentive ?? 0;
    totals.bankPay += row.bankPay ?? 0;
    totals.basicSalary += basicSalary;
    totals.da += da;
    totals.hra += hra;
    totals.washingAllowance += washingAllowance;
    totals.otherAllowance += otherAllowance;
  }

  if (snapshotBackfillOps.length > 0) {
    await PayrollEntry.bulkWrite(snapshotBackfillOps, { ordered: false }).catch(() => {});
  }

  return {
    daysOfMonth,
    settings: payrollSettings,
    policyInfo,
    isPreviousMonth: isPrevMonth,
    rows,
    totals,
  };
}

/**
 * Load and compute payroll for all eligible employees of companyId in (month, year).
 */
async function getPayrollData({ companyId, month, year }) {
  // Ensure all real staff from Employee Master (`User`) are synced into `Employee`
  await syncCompanyEmployeesFromUsers(companyId);

  const { monthStart, monthEnd } = getISTMonthBoundaries(year, month);

  const candidates = await Employee.find({
    companyId,
    $and: [
      {
        $or: [
          { joiningDate: { $lt: monthEnd } },
          { joiningDate: null },
          { joiningDate: { $exists: false } },
        ],
      },
      {
        $or: [
          { leavingDate: null },
          { leavingDate: { $exists: false } },
          { leavingDate: { $gte: monthStart } },
        ],
      },
    ],
  })
    .populate('departmentId', 'name')
    .populate('designationId', 'name')
    .populate({
      path: 'userId',
      select: '_id name employeeIdCode role roleCode scope department designation gender joiningDate employmentStatus payrollEnabled shift',
      populate: {
        path: 'shift',
        select: 'name startTime endTime firstSession secondSession halfDayAfter payrollLateStartTime payrollHalfDayTime',
      },
    })
    .lean();

  const eligibleEmployees = candidates.filter((emp) => {
    // Exclude dedicated system console login accounts (ADM001, HR001, STR001, ACC001, etc.)
    if (emp.userId && typeof emp.userId === 'object' && isSystemConsoleUser(emp.userId)) {
      return false;
    }

    // Exclude employees whose Payroll Calculation toggle is OFF
    if (
      emp.payrollEnabled === false ||
      (emp.userId && typeof emp.userId === 'object' && emp.userId.payrollEnabled === false)
    ) {
      return false;
    }

    const statusUpper = String(emp.status || 'ACTIVE').trim().toUpperCase();
    if (statusUpper === 'INACTIVE' || statusUpper === 'TERMINATED') {
      if (!emp.leavingDate) return false;
      const leavingTime = new Date(emp.leavingDate).getTime();
      if (Number.isNaN(leavingTime) || leavingTime < monthStart.getTime()) {
        return false;
      }
    }
    const period = getCountedPeriod({
      year,
      month,
      joiningDate: emp.joiningDate,
      leavingDate: emp.leavingDate,
    });
    return period.countedDays > 0;
  });

  eligibleEmployees.sort((a, b) => naturalSort(a.employeeId, b.employeeId));

  const { daysOfMonth, settings, policyInfo, isPreviousMonth: isPrevMonth, rows, totals } = await buildRowsForEmployees({
    companyId,
    employees: eligibleEmployees,
    month,
    year,
  });

  return { month, year, daysOfMonth, settings, policyInfo, isPreviousMonth: isPrevMonth, rows, totals };
}

/**
 * Recalculate a single employee's payroll row after an edit.
 */
async function recalculateSingleRow({
  companyId,
  employeeId,
  month,
  year,
  now = new Date(),
  recalculateFromSnapshot = false,
}) {
  const emp = await Employee.findOne({ _id: employeeId, companyId })
    .populate('departmentId', 'name')
    .populate('designationId', 'name')
    .populate({
      path: 'userId',
      select: '_id name employeeIdCode role roleCode scope department designation gender joiningDate employmentStatus payrollEnabled shift',
      populate: {
        path: 'shift',
        select: 'name startTime endTime firstSession secondSession halfDayAfter payrollLateStartTime payrollHalfDayTime',
      },
    })
    .lean();

  if (!emp) return null;

  const { rows } = await buildRowsForEmployees({
    companyId,
    employees: [emp],
    month,
    year,
    now,
    recalculateFromSnapshotIds: recalculateFromSnapshot ? new Set([String(emp._id)]) : null,
  });

  return rows[0] || null;
}

module.exports = {
  getPayrollData,
  recalculateSingleRow,
  syncCompanyEmployeesFromUsers,
  naturalSort,
  compareYearMonth,
  getCurrentISTYearMonth,
  isPreviousMonth,
  ensurePayrollPolicyHistory,
  resolvePayrollSettingsForMonth,
  extractRowSnapshot,
};
