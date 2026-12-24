/**
 * Leave & Absent deduction aggregation service for payroll:
 * - Approved Leave: approvedLeaveMultiplier (default 1x) day pay deduction per leave day
 * - Absent without leave (no approval): uninformedAbsentMultiplier (default 2x) day pay deduction per absent day
 * - Absent with Rejected Leave: rejectedLeaveAbsentMultiplier (default 2.5x) day pay deduction per absent day
 *
 * Uses 1 Leave query + 1 Attendance (Absent) query for all employees.
 */

const Leave = require('../../../../models/Leave');
const LeaveType = require('../../../../models/LeaveType');
const Attendance = require('../../../../models/Attendance');
const Holiday = require('../../../../models/Holiday');
const {
  getISTMonthBoundaries,
  getCountedPeriod,
  getISTDate,
  getISTDateKey,
  isSundayIST,
} = require('./calendarService');
const { resolveSettings } = require('./payrollCalculator');

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Resolve Session 1 / Session 2 for a Half Day leave using the same convention as controllers/attendance.js.
 */
function resolveLeaveHalfDaySession(lv) {
  if (!lv || lv.duration !== 'Half Day') return null;
  if (lv.session === 'Session 1' || lv.session === 'Session 2') return lv.session;
  return lv.startTime && lv.startTime >= '13:00' ? 'Session 2' : 'Session 1';
}

/**
 * Determine whether a leave record uses a Paid LeaveType.
 * - Priority 1: explicit frozen `lv.isPaid` boolean captured at leave creation/approval time
 *   (so future LeaveType edits never retroactively alter past months).
 * - When `useLiveLeaveTypePaidFlag` is false (previous-month legacy rules before LeaveType.isPaid flip):
 *   only leave records explicitly named "Paid Leave" / code "PL" (or with policySnapshot.isPaid === true)
 *   are treated as paid; Casual Leave / Sick Leave remain unpaid (1x deduction) per previous rules.
 * - When `useLiveLeaveTypePaidFlag` is true (current/new policy): falls back to live LeaveType.isPaid.
 */
function isLeaveDocPaid(lv, leaveTypesByNameOrCode = null, { useLiveLeaveTypePaidFlag = true } = {}) {
  if (typeof lv?.isPaid === 'boolean') {
    return lv.isPaid;
  }
  if (!useLiveLeaveTypePaidFlag) {
    if (typeof lv?.policySnapshot?.isPaid === 'boolean') {
      return lv.policySnapshot.isPaid;
    }
    const rawName = String(
      (lv?.leaveType && typeof lv.leaveType === 'object' ? lv.leaveType.name : lv?.leaveType) || ''
    )
      .trim()
      .toLowerCase();
    const rawCode = String(lv?.leaveTypeRef?.code || '').trim().toLowerCase();
    return rawName === 'paid leave' || rawCode === 'pl';
  }
  if (lv?.leaveTypeRef && typeof lv.leaveTypeRef === 'object' && typeof lv.leaveTypeRef.isPaid === 'boolean') {
    return lv.leaveTypeRef.isPaid;
  }
  if (lv?.leaveType && typeof lv.leaveType === 'object' && typeof lv.leaveType.isPaid === 'boolean') {
    return lv.leaveType.isPaid;
  }
  if (leaveTypesByNameOrCode && typeof lv?.leaveType === 'string') {
    const matched = leaveTypesByNameOrCode.get(lv.leaveType.trim().toLowerCase());
    if (matched) return Boolean(matched.isPaid);
  }
  return false;
}

/**
 * Pure helper: calculate leave days & absent-with/without-rejected-leave days inside [periodStart, periodEnd] (IST).
 */
function summarizeApprovedLeavesDetailed(
  leaveDocs = [],
  {
    periodStart = null,
    periodEnd = null,
    absentDates = [],
    attendanceRecords = null,
    holidayDayKeys = null,
    todayISTKey = null,
    settings = {},
    leaveTypesByNameOrCode = null,
  } = {}
) {
  const halfDaySessionsByDay = new Map();
  const halfDayCounts = { session1: 0, session2: 0, total: 0 };
  const approvedFullDayKeys = new Set();
  const rejectedDayKeys = new Set();
  const sundayWork = { halfDays: 0, fullDays: 0, totalPayDays: 0 };
  const breakSummary = { totalMinutes: 0, excessMinutes: 0 };

  if (!periodStart || !periodEnd) {
    return {
      totalLeaves: 0,
      halfDaySessionsByDay,
      halfDayCounts,
      sundayWork,
      breakSummary,
      leaveBreakdown: {
        approvedLeaveDays: 0,
        sameDay125LeaveDays: 0,
        paidLeaveDays: 0,
        paidHalfDays: 0,
        uninformedAbsentDays: 0,
        rejectedLeaveAbsentDays: 0,
      },
    };
  }

  const resolvedPolicy = resolveSettings(settings);
  const {
    approvedLeaveMultiplier,
    uninformedAbsentMultiplier,
    rejectedLeaveAbsentMultiplier,
    enableSundayWorkPay,
    enableBreakDeduction,
    enableSameDayLeavePenalty,
    useLiveLeaveTypePaidFlag,
  } = resolvedPolicy;

  // Pre-scan Attendance records so any day the employee actually punched in / worked
  // overrides an Approved full-day leave in payroll (even if Leave wasn't reverted).
  const workedDayKeys = new Set();
  if (Array.isArray(attendanceRecords)) {
    for (const rec of attendanceRecords) {
      if (!rec?.date) continue;
      const attIST = getISTDate(rec.date);
      if (
        Number.isNaN(attIST.getTime()) ||
        attIST.getTime() < periodStart.getTime() ||
        attIST.getTime() > periodEnd.getTime()
      ) {
        continue;
      }
      const hasWorked =
        Boolean(rec.punchIn?.time) ||
        ['Present', 'Late', 'Half Day'].includes(String(rec.status || ''));
      if (hasWorked) {
        workedDayKeys.add(getISTDateKey(attIST));
      }
    }
  }

  let approvedLeaveDays = 0;
  let sameDay100LeaveDays = 0;
  let sameDay125LeaveDays = 0;
  let extraSameDayHalfPenalty = 0;
  let paidLeaveDays = 0;
  let paidHalfDays = 0;

  for (const lv of Array.isArray(leaveDocs) ? leaveDocs : []) {
    if (!lv?.startDate) continue;
    const status = String(lv.status || '');
    const isPaidLeave = isLeaveDocPaid(lv, leaveTypesByNameOrCode, { useLiveLeaveTypePaidFlag });
    const revertedSet = new Set(Array.isArray(lv.revertedDateKeys) ? lv.revertedDateKeys : []);
    const customMult = Number(lv.payrollDeductionMultiplier);
    const isSameDay125 = enableSameDayLeavePenalty && !isPaidLeave && customMult === 1.25;
    const isSameDay100 = enableSameDayLeavePenalty && !isPaidLeave && customMult === 1;
    const startIST = getISTDate(lv.startDate);
    const endIST = getISTDate(lv.endDate || lv.startDate);
    if (Number.isNaN(startIST.getTime()) || Number.isNaN(endIST.getTime())) continue;

    if (status === 'Rejected') {
      const clippedStart = startIST.getTime() > periodStart.getTime() ? startIST : periodStart;
      const clippedEnd = endIST.getTime() < periodEnd.getTime() ? endIST : periodEnd;
      if (clippedStart.getTime() <= clippedEnd.getTime()) {
        for (let ts = clippedStart.getTime(); ts <= clippedEnd.getTime(); ts += ONE_DAY_MS) {
          const d = new Date(ts);
          if (!isSundayIST(d)) {
            rejectedDayKeys.add(getISTDateKey(d));
          }
        }
      }
      continue;
    }

    if (status !== 'Approved') continue;

    if (lv.duration === 'Half Day') {
      if (
        startIST.getTime() >= periodStart.getTime() &&
        startIST.getTime() <= periodEnd.getTime() &&
        !isSundayIST(startIST)
      ) {
        const dayKey = getISTDateKey(startIST);
        if (revertedSet.has(dayKey)) continue;
        const sess = resolveLeaveHalfDaySession(lv);
        if (sess && !halfDaySessionsByDay.has(dayKey)) {
          halfDaySessionsByDay.set(dayKey, sess);
        }
        if (isPaidLeave) {
          paidHalfDays += 1;
        } else {
          if (sess === 'Session 1') halfDayCounts.session1 += 1;
          else if (sess === 'Session 2') halfDayCounts.session2 += 1;
          halfDayCounts.total += 1;
          if (isSameDay125) {
            // Base 0.5 day is deducted in halfDayDeduction; add extra 0.125 day (0.5 * 0.25) here
            extraSameDayHalfPenalty += 0.125;
          }
        }
      }
      continue;
    }

    // Full Day or Multiple Days: clip range to employee's counted period in this month
    const clippedStart = startIST.getTime() > periodStart.getTime() ? startIST : periodStart;
    const clippedEnd = endIST.getTime() < periodEnd.getTime() ? endIST : periodEnd;

    if (clippedStart.getTime() > clippedEnd.getTime()) continue;

    for (let ts = clippedStart.getTime(); ts <= clippedEnd.getTime(); ts += ONE_DAY_MS) {
      const d = new Date(ts);
      const dayKey = getISTDateKey(d);
      if (revertedSet.has(dayKey) || workedDayKeys.has(dayKey)) continue;
      if (!isSundayIST(d)) {
        if (isPaidLeave) {
          paidLeaveDays += 1;
        } else if (isSameDay125) {
          sameDay125LeaveDays += 1;
        } else if (isSameDay100) {
          sameDay100LeaveDays += 1;
        } else {
          approvedLeaveDays += 1;
        }
        approvedFullDayKeys.add(dayKey);
      }
    }
  }

  // Collect Absent days by IST date key:
  // 1) Explicit absentDates / Attendance status === 'Absent' (without punchIn.time)
  // 2) Past working days (dayKey < todayISTKey) with no Attendance record, not Sunday/Holiday/Approved Leave
  const absentDayKeys = new Set();
  let uninformedAbsentDays = 0;
  let rejectedLeaveAbsentDays = 0;

  for (const rawDate of Array.isArray(absentDates) ? absentDates : []) {
    if (!rawDate) continue;
    const absIST = getISTDate(rawDate);
    if (Number.isNaN(absIST.getTime())) continue;
    if (isSundayIST(absIST)) continue;
    if (absIST.getTime() < periodStart.getTime() || absIST.getTime() > periodEnd.getTime()) {
      continue;
    }

    const dayKey = getISTDateKey(absIST);
    if (!approvedFullDayKeys.has(dayKey) && !(holidayDayKeys && holidayDayKeys.has(dayKey))) {
      absentDayKeys.add(dayKey);
    }
  }

  if (Array.isArray(attendanceRecords)) {
    const attendanceByDay = new Map();
    for (const rec of attendanceRecords) {
      if (!rec?.date) continue;
      const attIST = getISTDate(rec.date);
      if (
        Number.isNaN(attIST.getTime()) ||
        attIST.getTime() < periodStart.getTime() ||
        attIST.getTime() > periodEnd.getTime()
      ) {
        continue;
      }
      const dayKey = getISTDateKey(attIST);
      if (!attendanceByDay.has(dayKey)) {
        attendanceByDay.set(dayKey, rec);

        // Sunday & Holiday working extra pay (only when enabled by month's policy and punched out inside geo-fence):
        // - Records with holidayWorkPayRequest (Dept. VP workflow): credited ONLY when status === 'APPROVED' (0.5 or 1 day)
        // - Legacy Sunday records without holidayWorkPayRequest & not outside geofence: 5-8 hrs = 0.5 day, 8+ hrs = 1 full day
        const isSundayDay = isSundayIST(attIST);
        const isHolidayDay = Boolean(holidayDayKeys && holidayDayKeys.has(dayKey));
        if (enableSundayWorkPay && (isSundayDay || isHolidayDay) && rec.punchIn?.time && rec.punchOut?.isOutside !== true) {
          const hwr = rec.holidayWorkPayRequest;
          const hasVpWorkflow = Boolean(hwr && (hwr.isApplicable || (hwr.status && hwr.status !== 'NONE')));
          if (hasVpWorkflow) {
            if (hwr.status === 'APPROVED') {
              const approvedDays = Number(hwr.approvedPayDays) || (hwr.approvedPayType === 'FULL_DAY' ? 1 : hwr.approvedPayType === 'HALF_DAY' ? 0.5 : 0);
              if (approvedDays >= 1) {
                sundayWork.fullDays += 1;
                sundayWork.totalPayDays += 1;
              } else if (approvedDays >= 0.5) {
                sundayWork.halfDays += 1;
                sundayWork.totalPayDays += 0.5;
              }
            }
          } else if (isSundayDay) {
            let workedHrs = Number(rec.workingHours) || 0;
            if (workedHrs <= 0 && rec.punchOut?.time) {
              const rawMs = new Date(rec.punchOut.time).getTime() - new Date(rec.punchIn.time).getTime();
              const breakMins = Array.isArray(rec.breaks)
                ? rec.breaks.reduce((acc, b) => acc + (b?.status === 'REJECTED' ? 0 : (Number(b?.duration) || 0)), 0)
                : 0;
              workedHrs = Math.max(0, rawMs / 3600000 - breakMins / 60);
            }
            if (workedHrs >= 8) {
              sundayWork.fullDays += 1;
              sundayWork.totalPayDays += 1;
            } else if (workedHrs >= 5) {
              sundayWork.halfDays += 1;
              sundayWork.totalPayDays += 0.5;
            }
          }
        }

        // Accumulate monthly break minutes on working days (2 hrs = 120 min/month cap) — only when enabled by month's policy
        if (enableBreakDeduction && !isSundayIST(attIST) && Array.isArray(rec.breaks) && rec.breaks.length > 0) {
          const dayBreakMins = rec.breaks.reduce((acc, b) => {
            if (!b || b.status === 'REJECTED') return acc;
            if (b.endTime) {
              return acc + (Number(b.duration) || 0);
            }
            const startRef = b.startTime || b.requestedAt;
            if (startRef && rec.punchOut?.time) {
              const sMs = new Date(startRef).getTime();
              const eMs = new Date(rec.punchOut.time).getTime();
              if (!isNaN(sMs) && !isNaN(eMs) && eMs > sMs) {
                return acc + Math.max(1, Math.round((eMs - sMs) / 60000));
              }
            }
            return acc;
          }, 0);
          breakSummary.totalMinutes += dayBreakMins;
        }
      }
      if (
        rec.status === 'Absent' &&
        !rec.punchIn?.time &&
        !isSundayIST(attIST) &&
        !(holidayDayKeys && holidayDayKeys.has(dayKey)) &&
        !approvedFullDayKeys.has(dayKey)
      ) {
        absentDayKeys.add(dayKey);
      }
    }

    if (attendanceByDay.size > 0 || rejectedDayKeys.size > 0) {
      for (let ts = periodStart.getTime(); ts <= periodEnd.getTime(); ts += ONE_DAY_MS) {
        const d = new Date(ts);
        const dayKey = getISTDateKey(d);
        if (todayISTKey && dayKey >= todayISTKey) continue;
        if (isSundayIST(d)) continue;
        if (holidayDayKeys && holidayDayKeys.has(dayKey)) continue;
        if (approvedFullDayKeys.has(dayKey) || halfDaySessionsByDay.has(dayKey)) continue;
        if (attendanceByDay.has(dayKey)) continue;
        absentDayKeys.add(dayKey);
      }
    }
  }

  for (const dayKey of absentDayKeys) {
    // If covered by an Approved full-day leave, do not double-count as Absent
    if (approvedFullDayKeys.has(dayKey)) continue;

    if (rejectedDayKeys.has(dayKey)) {
      rejectedLeaveAbsentDays += 1;
    } else {
      uninformedAbsentDays += 1;
    }
  }

  breakSummary.excessMinutes = enableBreakDeduction ? Math.max(0, breakSummary.totalMinutes - 120) : 0;

  const totalLeaves =
    Math.round(
      (approvedLeaveDays * approvedLeaveMultiplier +
        sameDay100LeaveDays * 1 +
        sameDay125LeaveDays * 1.25 +
        extraSameDayHalfPenalty +
        uninformedAbsentDays * uninformedAbsentMultiplier +
        rejectedLeaveAbsentDays * rejectedLeaveAbsentMultiplier) *
        100
    ) / 100;

  return {
    totalLeaves,
    halfDaySessionsByDay,
    halfDayCounts,
    sundayWork,
    breakSummary,
    leaveBreakdown: {
      approvedLeaveDays: Math.round((approvedLeaveDays + sameDay100LeaveDays) * 100) / 100,
      sameDay125LeaveDays: Math.round(sameDay125LeaveDays * 100) / 100,
      paidLeaveDays: Math.round(paidLeaveDays * 100) / 100,
      paidHalfDays,
      uninformedAbsentDays,
      rejectedLeaveAbsentDays,
    },
  };
}

function summarizeApprovedLeaves(leaveDocs = [], opts = {}) {
  return summarizeApprovedLeavesDetailed(leaveDocs, opts).totalLeaves;
}

/**
 * Compute deductible leave days (Approved + Uninformed Absent + Rejected-Leave Absent)
 * and half-day session maps per employee in 1 Leave query + 1 Attendance (Absent) query.
 */
async function computeLeavesForEmployees({
  companyId,
  employees = [],
  year,
  month,
  periodsByEmployee = null,
  resolvedUsers = null,
  settings = {},
}) {
  const result = new Map();
  const halfDaySessionsByUser = new Map();
  const halfDayLeaveCounts = new Map();
  const leaveBreakdowns = new Map();
  const sundayWorkMap = new Map();
  const breakSummaryMap = new Map();

  for (const emp of employees) {
    const key = String(emp._id);
    result.set(key, 0);
    halfDayLeaveCounts.set(key, { session1: 0, session2: 0, total: 0 });
    sundayWorkMap.set(key, { halfDays: 0, fullDays: 0, totalPayDays: 0 });
    breakSummaryMap.set(key, { totalMinutes: 0, excessMinutes: 0 });
    leaveBreakdowns.set(key, {
      approvedLeaveDays: 0,
      sameDay125LeaveDays: 0,
      paidLeaveDays: 0,
      paidHalfDays: 0,
      uninformedAbsentDays: 0,
      rejectedLeaveAbsentDays: 0,
    });
  }
  if (!employees.length || !resolvedUsers) {
    return {
      leavesMap: result,
      halfDaySessionsByUser,
      halfDayLeaveCounts,
      leaveBreakdowns,
      sundayWorkMap,
      breakSummaryMap,
    };
  }

  const uniqueUserIds = [
    ...new Set(Array.from(resolvedUsers.values()).map((v) => v.userId).filter(Boolean)),
  ];
  if (!uniqueUserIds.length) {
    return {
      leavesMap: result,
      halfDaySessionsByUser,
      halfDayLeaveCounts,
      leaveBreakdowns,
      sundayWorkMap,
      breakSummaryMap,
    };
  }

  const { monthStart, monthEnd } = getISTMonthBoundaries(year, month);
  // 1-day buffer around IST boundaries so UTC-midnight stored dates are never missed before JS IST clipping
  const queryStart = new Date(monthStart.getTime() - ONE_DAY_MS);
  const queryEnd = new Date(monthEnd.getTime() + ONE_DAY_MS);

  const User = require('../../../../models/User');
  const { resolveDefaultPolicyId, matchesHolidayForUser } = require('../../../../services/holidayPolicyService');

  const [leaveRecords, attendanceRecords, leaveTypes, holidays, holidayUsers, defaultHolidayPolicyId] = await Promise.all([
    Leave.find({
      companyId,
      user: { $in: uniqueUserIds },
      status: { $in: ['Approved', 'Rejected'] },
      startDate: { $lte: queryEnd },
      endDate: { $gte: queryStart },
    })
      .select('user leaveType leaveTypeRef isPaid policySnapshot startDate endDate duration session startTime status payrollDeductionMultiplier revertedDateKeys')
      .populate('leaveTypeRef', 'name code isPaid')
      .lean(),
    Attendance.find({
      companyId,
      user: { $in: uniqueUserIds },
      date: { $gte: queryStart, $lte: queryEnd },
    })
      .select('user date status punchIn.time punchOut.time punchOut.isOutside workingHours breaks holidayWorkPayRequest')
      .lean(),
    LeaveType.find({ companyId }).select('name code isPaid').lean(),
    Holiday.find({
      companyId,
      status: 'active',
      holiday_date: { $gte: queryStart, $lte: queryEnd },
    })
      .select('holiday_date holidayPolicyId')
      .lean(),
    User.find({ _id: { $in: uniqueUserIds } }).select('_id holidayPolicyId').lean(),
    resolveDefaultPolicyId(companyId),
  ]);

  const leaveTypesByNameOrCode = new Map();
  for (const lt of leaveTypes) {
    if (lt.name) leaveTypesByNameOrCode.set(String(lt.name).trim().toLowerCase(), lt);
    if (lt.code) leaveTypesByNameOrCode.set(String(lt.code).trim().toLowerCase(), lt);
  }

  const { enableHolidayPolicyFilter } = resolveSettings(settings);

  const allCompanyHolidayKeys = new Set();
  for (const h of holidays) {
    if (h?.holiday_date) {
      allCompanyHolidayKeys.add(getISTDateKey(getISTDate(h.holiday_date)));
    }
  }

  const userHolidayPolicyByUid = new Map();
  for (const u of holidayUsers) {
    if (u?._id) userHolidayPolicyByUid.set(String(u._id), u.holidayPolicyId || null);
  }

  const holidayKeysForPolicyCache = new Map();
  const getHolidayKeysForUser = (uid) => {
    // Under previous rules (before multi-policy holidays were introduced), all active company holidays apply company-wide
    if (!enableHolidayPolicyFilter) {
      return allCompanyHolidayKeys;
    }
    const policyVal = userHolidayPolicyByUid.get(String(uid)) || null;
    const cacheKey = policyVal ? String(policyVal) : '__default__';
    if (holidayKeysForPolicyCache.has(cacheKey)) {
      return holidayKeysForPolicyCache.get(cacheKey);
    }
    const keys = new Set();
    for (const h of holidays) {
      if (h?.holiday_date && matchesHolidayForUser(h, policyVal, defaultHolidayPolicyId)) {
        keys.add(getISTDateKey(getISTDate(h.holiday_date)));
      }
    }
    holidayKeysForPolicyCache.set(cacheKey, keys);
    return keys;
  };

  const todayISTKey = getISTDateKey(getISTDate(new Date()));

  const leavesByUser = new Map();
  for (const rec of leaveRecords) {
    if (!rec?.user) continue;
    const uid = String(rec.user);
    if (!leavesByUser.has(uid)) {
      leavesByUser.set(uid, []);
    }
    leavesByUser.get(uid).push(rec);
  }

  const attendanceByUser = new Map();
  for (const rec of attendanceRecords) {
    if (!rec?.user || !rec?.date) continue;
    const uid = String(rec.user);
    if (!attendanceByUser.has(uid)) {
      attendanceByUser.set(uid, []);
    }
    attendanceByUser.get(uid).push(rec);
  }

  for (const emp of employees) {
    const empKey = String(emp._id);
    const link = resolvedUsers.get(empKey);
    if (!link?.userId) continue;

    const userLeaves = leavesByUser.get(link.userId) || [];
    const userAttendance = attendanceByUser.get(link.userId) || [];
    const userHolidayDayKeys = getHolidayKeysForUser(link.userId);

    const period =
      periodsByEmployee?.get(empKey) ||
      getCountedPeriod({
        year,
        month,
        joiningDate: emp.joiningDate,
        leavingDate: emp.leavingDate,
      });

    const detail = summarizeApprovedLeavesDetailed(userLeaves, {
      periodStart: period.start,
      periodEnd: period.end,
      attendanceRecords: userAttendance,
      holidayDayKeys: userHolidayDayKeys,
      todayISTKey,
      settings,
      leaveTypesByNameOrCode,
    });
    result.set(empKey, detail.totalLeaves);
    halfDayLeaveCounts.set(empKey, detail.halfDayCounts);
    leaveBreakdowns.set(empKey, detail.leaveBreakdown);
    sundayWorkMap.set(empKey, detail.sundayWork);
    breakSummaryMap.set(empKey, detail.breakSummary);
    if (detail.halfDaySessionsByDay.size > 0) {
      halfDaySessionsByUser.set(link.userId, detail.halfDaySessionsByDay);
    }
  }

  return {
    leavesMap: result,
    halfDaySessionsByUser,
    halfDayLeaveCounts,
    leaveBreakdowns,
    sundayWorkMap,
    breakSummaryMap,
  };
}

module.exports = {
  summarizeApprovedLeaves,
  summarizeApprovedLeavesDetailed,
  computeLeavesForEmployees,
};
