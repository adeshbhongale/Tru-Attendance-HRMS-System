/**
 * Late-mark service: resolves Employee -> User links (Employee.userId with fallback
 * to User.employeeIdCode === Employee.employeeId in the same company) and aggregates
 * Attendance punch-in times in a single query to compute { flatDays, halfDays }.
 */

const Attendance = require('../../../../models/Attendance');
const User = require('../../../../models/User');
const { getISTMonthBoundaries, getCountedPeriod, getISTDate, getISTDateKey, isSundayIST } = require('./calendarService');

/**
 * Resolve linked User info for a list of Employee docs in at most one DB query.
 * Primary link: Employee.userId.
 * Fallback when userId is missing: User.employeeIdCode === Employee.employeeId within companyId.
 *
 * @param {string|Object} companyId
 * @param {Array<Object>} employees
 * @returns {Promise<Map<string, { userId: string, userDoc: Object|null }>>} keyed by String(emp._id)
 */
async function resolveEmployeeUsers(companyId, employees = []) {
  const resolved = new Map();
  const missingCodeEmployees = [];

  for (const emp of employees) {
    const empKey = String(emp._id);
    if (emp.userId) {
      if (typeof emp.userId === 'object' && emp.userId._id) {
        resolved.set(empKey, {
          userId: String(emp.userId._id),
          userDoc: emp.userId,
        });
        continue;
      } else if (typeof emp.userId !== 'object' || emp.userId.toString) {
        // Unpopulated ObjectId or string
        const rawId = String(emp.userId);
        if (rawId && rawId !== 'null' && rawId !== 'undefined' && rawId !== '[object Object]') {
          resolved.set(empKey, {
            userId: rawId,
            userDoc: null,
          });
          continue;
        }
      }
    }

    // userId missing or null after populate -> queue for employeeIdCode fallback
    const code = String(emp.employeeId || '').trim().toUpperCase();
    if (code) {
      missingCodeEmployees.push({ empKey, code });
    }
  }

  if (missingCodeEmployees.length > 0) {
    const uniqueCodes = [...new Set(missingCodeEmployees.map((x) => x.code))];
    const fallbackUsers = await User.find({
      companyId,
      employeeIdCode: { $in: uniqueCodes },
    })
      .select('_id employeeIdCode department designation gender employmentStatus shift salarySlab bankDetails')
      .populate('shift', 'name startTime endTime firstSession secondSession halfDayAfter payrollLateStartTime payrollHalfDayTime')
      .lean();

    const userByCode = new Map();
    for (const u of fallbackUsers) {
      const code = String(u.employeeIdCode || '').trim().toUpperCase();
      if (code && !userByCode.has(code)) {
        userByCode.set(code, u);
      }
    }

    for (const { empKey, code } of missingCodeEmployees) {
      const matched = userByCode.get(code);
      if (matched) {
        resolved.set(empKey, {
          userId: String(matched._id),
          userDoc: matched,
        });
      }
    }
  }

  return resolved;
}

/**
 * Aggregate backend Attendance statuses into { flatDays, halfDays } for payroll
 * without using punch-in timing thresholds.
 * - status === 'Half Day' or (isHalfDay && status !== 'Leave(Half)') -> halfDays
 * - status === 'Late' or isLate -> flatDays
 * - Sundays (IST) and dates outside [periodStart, periodEnd] are ignored.
 */
function summarizeAttendanceStatuses(
  attendanceRecords = [],
  { periodStart = null, periodEnd = null, halfDaySessions = null } = {}
) {
  let flatDays = 0;
  let halfDays = 0;

  if (!Array.isArray(attendanceRecords) || attendanceRecords.length === 0) {
    return { flatDays, halfDays };
  }
  if (!periodStart || !periodEnd) {
    return { flatDays, halfDays };
  }

  const byDay = new Map();
  for (const rec of attendanceRecords) {
    if (!rec) continue;
    const rawDate = rec.date || rec?.punchIn?.time;
    if (!rawDate) continue;
    const d = rawDate instanceof Date ? rawDate : new Date(rawDate);
    if (Number.isNaN(d.getTime())) continue;
    if (isSundayIST(d)) continue;

    const istDate = getISTDate(d);
    if (istDate.getTime() < periodStart.getTime() || istDate.getTime() > periodEnd.getTime()) {
      continue;
    }

    const dayKey = getISTDateKey(d);
    if (!byDay.has(dayKey)) {
      byDay.set(dayKey, rec);
    }
  }

  for (const [dayKey, rec] of byDay.entries()) {
    const st = String(rec.status || '').trim();
    const hasHalfDayLeave =
      st === 'Leave(Half)' || Boolean(halfDaySessions && halfDaySessions.has(dayKey));
    if (!hasHalfDayLeave && (st === 'Half Day' || rec.isHalfDay)) {
      halfDays += 1;
    } else if (st === 'Late' || rec.isLate) {
      flatDays += 1;
    }
  }

  return { flatDays, halfDays };
}

/**
 * Compute { flatDays, halfDays } per employee (keyed by String(emp._id)) in ONE Attendance query
 * using the Attendance record's backend status (no timing-based classification in payroll).
 */
async function computeLateMarksForEmployees({
  companyId,
  employees = [],
  year,
  month,
  periodsByEmployee = null,
  resolvedUsers = null,
  halfDaySessionsByUser = null,
}) {
  const result = new Map();
  for (const emp of employees) {
    result.set(String(emp._id), { flatDays: 0, halfDays: 0 });
  }
  if (!employees.length) return result;

  const userLinks = resolvedUsers || (await resolveEmployeeUsers(companyId, employees));

  const uniqueUserIds = [
    ...new Set(Array.from(userLinks.values()).map((v) => v.userId).filter(Boolean)),
  ];

  if (uniqueUserIds.length === 0) {
    return result;
  }

  const { monthStart, monthEnd } = getISTMonthBoundaries(year, month);
  const queryStart = new Date(monthStart.getTime() - 24 * 60 * 60 * 1000);
  const queryEnd = new Date(monthEnd.getTime() + 24 * 60 * 60 * 1000);

  // Single DB query across all linked users for the IST month window
  const attendanceRecords = await Attendance.find({
    companyId,
    user: { $in: uniqueUserIds },
    date: { $gte: queryStart, $lt: queryEnd },
    $or: [
      { status: { $in: ['Late', 'Half Day'] } },
      { isLate: true },
      { isHalfDay: true },
    ],
  })
    .select('user date punchIn.time status isLate isHalfDay')
    .lean();

  const recordsByUser = new Map();
  for (const rec of attendanceRecords) {
    if (!rec?.user) continue;
    const uid = String(rec.user);
    if (!recordsByUser.has(uid)) {
      recordsByUser.set(uid, []);
    }
    recordsByUser.get(uid).push(rec);
  }

  for (const emp of employees) {
    const empKey = String(emp._id);
    const link = userLinks.get(empKey);
    if (!link?.userId) continue;

    const recs = recordsByUser.get(link.userId);
    if (!recs || recs.length === 0) continue;

    const period = periodsByEmployee?.get(empKey) || getCountedPeriod({
      year,
      month,
      joiningDate: emp.joiningDate,
      leavingDate: emp.leavingDate,
    });

    const counts = summarizeAttendanceStatuses(recs, {
      periodStart: period.start,
      periodEnd: period.end,
      halfDaySessions:
        halfDaySessionsByUser?.get(link.userId) ||
        halfDaySessionsByUser?.get(empKey) ||
        null,
    });
    result.set(empKey, counts);
  }

  return result;
}

module.exports = {
  resolveEmployeeUsers,
  computeLateMarksForEmployees,
  summarizeAttendanceStatuses,
};
