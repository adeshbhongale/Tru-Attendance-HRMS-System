/**
 * Reports Controller
 * ─────────────────────────────────────────────────────────────
 * SINGLE SOURCE OF TRUTH — All statistics are calculated by
 * employeeStatsService. No business logic lives in this file.
 */

const Attendance = require('../models/Attendance');
const User = require('../models/User');
const Leave = require('../models/Leave');
const Shift = require('../models/Shift');
const statsService = require('../services/employeeStatsService');
const { getISTDateComponents, createDateFromIST } = require('../utils/timezone');
const CompanySetting = require('../models/CompanySetting');
const Location = require('../models/Location');
const MobileAppConfig = require('../models/MobileAppConfig');
const { RawTrackingPoint, LiveEmployeeStatus } = require('../models/Tracking');
const {
  NON_EMPLOYEE_ROLES,
  NON_EMPLOYEE_ROLE_CODES,
  isCompanyAdminUser,
  isUserAdminRole,
  isUserActive,
  isUserTrackingBlocked,
  isUserAttendanceBlocked
} = require('../utils/accessControlHelper');

const isStatusPresent = (status) => ['Present', 'Late', 'Half Day', 'Half-Day', 'half day', 'Leave(Half)'].includes(status) || (typeof status === 'string' && status.toLowerCase().includes('half'));

// ─────────────────────────────────────────────────────────────
// Helper – build a UTC-midnight Date from YYYY-MM-DD, DD-MM-YYYY, or D-M-YYYY
// ─────────────────────────────────────────────────────────────
const parseUTCDate = (str) => {
  if (!str) return null;
  const cleanStr = String(str).trim();
  const datePart = cleanStr.split('T')[0];
  const separator = datePart.includes('/') ? '/' : (datePart.includes('-') ? '-' : null);
  if (!separator) return null;
  const parts = datePart.split(separator);
  if (parts.length !== 3) return null;

  let y, m, d;
  if (parts[0].length === 4) {
    // Format: YYYY-MM-DD or YYYY/MM/DD
    y = Number(parts[0]);
    m = Number(parts[1]);
    d = Number(parts[2]);
  } else if (parts[2].length === 4) {
    // Format: DD-MM-YYYY, D-M-YYYY, DD/MM/YYYY (e.g. 7-9-2026, 07-09-2026)
    d = Number(parts[0]);
    m = Number(parts[1]);
    y = Number(parts[2]);
  } else {
    y = Number(parts[0]);
    m = Number(parts[1]);
    d = Number(parts[2]);
  }

  if (isNaN(y) || isNaN(m) || isNaN(d) || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return isNaN(dt.getTime()) ? null : dt;
};

const todayUTC = () => {
  const ist = getISTDateComponents(new Date());
  return new Date(Date.UTC(ist.year, ist.month, ist.date));
};

const getSingleDateRangeQuery = (targetDate) => {
  if (!targetDate || isNaN(new Date(targetDate).getTime())) {
    targetDate = todayUTC();
  }
  const y = targetDate.getUTCFullYear();
  const m = targetDate.getUTCMonth();
  const d = targetDate.getUTCDate();
  // Allow IST start of day (-6h) up to end of UTC day (+23:59:59.999), without leaking into adjacent days
  const start = new Date(Date.UTC(y, m, d, 0, 0, 0) - 6 * 3600 * 1000);
  const end = new Date(Date.UTC(y, m, d, 23, 59, 59, 999));
  return { $gte: start, $lte: end };
};

const isInvalidAddressString = (addr) => {
  return !addr ||
    addr === 'Address not resolved' ||
    addr === 'Live Tracking...' ||
    addr === 'Address not found' ||
    addr === 'Location unknown' ||
    String(addr).startsWith('Location near');
};

const resolveMissingAddresses = (logs) => {
  if (!logs || logs.length === 0) return [];

  const resolvedLogs = logs.map(log => {
    const item = typeof log.toObject === 'function' ? log.toObject() : { ...log };
    return item;
  });

  const validLogs = resolvedLogs
    .filter(candidate => !isInvalidAddressString(candidate.address))
    .sort((a, b) => {
      const ta = new Date(a.time || a.timestamp || a.processedTime).getTime();
      const tb = new Date(b.time || b.timestamp || b.processedTime).getTime();
      return ta - tb;
    });

  const validTimes = validLogs.map(l => new Date(l.time || l.timestamp || l.processedTime).getTime());

  for (let i = 0; i < resolvedLogs.length; i++) {
    const current = resolvedLogs[i];
    if (isInvalidAddressString(current.address)) {
      const currentLat = current.latitude || current.snappedLatitude || (current.location?.coordinates && current.location.coordinates[1]) || 0;
      const currentLng = current.longitude || current.snappedLongitude || (current.location?.coordinates && current.location.coordinates[0]) || 0;
      const currentTimeMs = new Date(current.time || current.timestamp || current.processedTime).getTime();

      let closestAddress = null;
      let minTimeDiff = Infinity;

      if (validTimes.length > 0) {
        let lo = 0, hi = validTimes.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (validTimes[mid] < currentTimeMs) lo = mid + 1;
          else hi = mid - 1;
        }

        for (let k = Math.max(0, lo - 1); k <= Math.min(validTimes.length - 1, lo + 1); k++) {
          const candidate = validLogs[k];
          const candidateLat = candidate.latitude || candidate.snappedLatitude || (candidate.location?.coordinates && candidate.location.coordinates[1]) || 0;
          const candidateLng = candidate.longitude || candidate.snappedLongitude || (candidate.location?.coordinates && candidate.location.coordinates[0]) || 0;

          const timeDiff = Math.abs(currentTimeMs - validTimes[k]);
          const latDiff = Math.abs(currentLat - candidateLat);
          const lngDiff = Math.abs(currentLng - candidateLng);
          const isNearby = latDiff < 0.009 && lngDiff < 0.009;

          if (isNearby && timeDiff < 600000 && timeDiff < minTimeDiff && !isInvalidAddressString(candidate.address)) {
            minTimeDiff = timeDiff;
            closestAddress = candidate.address;
          }
        }
      }

      current.address = closestAddress || null;
    }
  }

  return resolvedLogs;
};

const resolveMissingAddressesForSlice = async (slice, allLogs) => {
  if (!slice || slice.length === 0) return [];

  const { reverseGeocodeLatLng } = require('../utils/googleMaps');

  const resolvedSlice = slice.map(log => {
    return typeof log.toObject === 'function' ? log.toObject() : { ...log };
  });

  const fullLogs = (allLogs || []).map(log => {
    return typeof log.toObject === 'function' ? log.toObject() : { ...log };
  });

  const validLogs = fullLogs
    .filter(candidate => !isInvalidAddressString(candidate.address))
    .sort((a, b) => {
      const ta = new Date(a.time || a.timestamp || a.processedTime).getTime();
      const tb = new Date(b.time || b.timestamp || b.processedTime).getTime();
      return ta - tb;
    });

  const validTimes = validLogs.map(l => new Date(l.time || l.timestamp || l.processedTime).getTime());

  for (let i = 0; i < resolvedSlice.length; i++) {
    const current = resolvedSlice[i];

    if (isInvalidAddressString(current.address)) {
      const currentLat = current.latitude || current.snappedLatitude || (current.location?.coordinates && current.location.coordinates[1]) || 0;
      const currentLng = current.longitude || current.snappedLongitude || (current.location?.coordinates && current.location.coordinates[0]) || 0;
      const currentTimeMs = new Date(current.time || current.timestamp || current.processedTime).getTime();

      let closestAddress = null;
      let minTimeDiff = Infinity;

      if (validTimes.length > 0) {
        let lo = 0, hi = validTimes.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (validTimes[mid] < currentTimeMs) lo = mid + 1;
          else hi = mid - 1;
        }

        for (let k = Math.max(0, lo - 1); k <= Math.min(validTimes.length - 1, lo + 1); k++) {
          const candidate = validLogs[k];
          const candidateLat = candidate.latitude || candidate.snappedLatitude || (candidate.location?.coordinates && candidate.location.coordinates[1]) || 0;
          const candidateLng = candidate.longitude || candidate.snappedLongitude || (candidate.location?.coordinates && candidate.location.coordinates[0]) || 0;

          const timeDiff = Math.abs(currentTimeMs - validTimes[k]);
          const latDiff = Math.abs(currentLat - candidateLat);
          const lngDiff = Math.abs(currentLng - candidateLng);
          const isNearby = latDiff < 0.009 && lngDiff < 0.009;

          if (isNearby && timeDiff < 600000 && timeDiff < minTimeDiff && !isInvalidAddressString(candidate.address)) {
            minTimeDiff = timeDiff;
            closestAddress = candidate.address;
          }
        }
      }

      if (closestAddress) {
        current.address = closestAddress;
      } else if (currentLat && currentLng) {
        try {
          const resolved = await reverseGeocodeLatLng(currentLat, currentLng);
          if (resolved && !isInvalidAddressString(resolved)) {
            current.address = resolved;
            validLogs.push({
              time: current.time,
              latitude: currentLat,
              longitude: currentLng,
              address: resolved
            });
            validTimes.push(currentTimeMs);
          } else {
            current.address = resolved || 'Location recorded';
          }
        } catch (geoErr) {
          current.address = 'Location recorded';
        }
      }
    }
  }

  return resolvedSlice;
};



// ─────────────────────────────────────────────────────────────
// GET /api/reports/daily
// ─────────────────────────────────────────────────────────────
exports.getDailyReport = async (req, res) => {
  try {
    const targetDate = req.query.date ? parseUTCDate(req.query.date) : todayUTC();
    const attendanceRaw = await Attendance.find({ companyId: req.tenant.companyId, date: getSingleDateRangeQuery(targetDate) })
      .populate({
        path: 'user',
        select: 'name email department shift',
        populate: { path: 'shift' }
      });

    const attendance = attendanceRaw.map(a => {
      const record = a.toObject();
      return {
        ...record,
        workingHours: statsService.calculateWorkingHours(record),
        status: statsService.resolveStatus(record, record.user)
      };
    });

    res.json({ success: true, count: attendance.length, data: attendance });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────
// GET /api/reports/monthly
// ─────────────────────────────────────────────────────────────
exports.getMonthlyReport = async (req, res) => {
  try {
    const { month, year } = req.query;
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month, 0);

    const attendanceRaw = await Attendance.find({
      companyId: req.tenant.companyId,
      date: { $gte: startDate, $lte: endDate }
    }).populate({
      path: 'user',
      select: 'name email department shift',
      populate: { path: 'shift' }
    });

    const attendance = attendanceRaw.map(a => {
      const record = a.toObject();
      return {
        ...record,
        workingHours: statsService.calculateWorkingHours(record),
        status: statsService.resolveStatus(record, record.user)
      };
    });

    res.json({ success: true, count: attendance.length, data: attendance });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────
// GET /api/reports/stats   (admin dashboard overview)
// ─────────────────────────────────────────────────────────────
exports.getStats = async (req, res) => {
  try {
    const { date, startDate, endDate } = req.query;
    let targetDate = todayUTC();
    let dateQuery = {};
    if (startDate && endDate) {
      const start = new Date(parseUTCDate(startDate).getTime() - 6 * 60 * 60 * 1000);
      const end = new Date(parseUTCDate(endDate).getTime() + 24 * 60 * 60 * 1000 - 1);
      dateQuery = { date: { $gte: start, $lte: end } };
    } else {
      targetDate = date ? parseUTCDate(date) : todayUTC();
      dateQuery = { date: getSingleDateRangeQuery(targetDate) };
    }

    const startOfTargetDate = new Date(targetDate);
    startOfTargetDate.setUTCHours(0, 0, 0, 0);
    const endOfTargetDate = new Date(targetDate);
    endOfTargetDate.setUTCHours(23, 59, 59, 999);

    const now = new Date();
    const istNow = getISTDateComponents(now);
    const todayStr = `${istNow.year}-${String(istNow.month + 1).padStart(2, '0')}-${String(istNow.date).padStart(2, '0')}`;
    const isTargetToday = targetDate.toISOString().split('T')[0] === todayStr;

    const sDate = startDate ? parseUTCDate(startDate) : new Date(targetDate.getTime() - 6 * 24 * 60 * 60 * 1000);
    const eDate = endDate ? parseUTCDate(endDate) : targetDate;
    const diffDays = Math.min(31, Math.ceil((eDate - sDate) / (1000 * 60 * 60 * 24)) + 1);

    const [
      activeEmployees,
      attendanceRecordsRaw,
      approvedLeaves,
      leavesAppliedToday,
      approvedToday,
      pendingLeaves,
      trendRecordsRaw,
      settings,
      mobileConfig
    ] = await Promise.all([
      User.find({
        companyId: req.tenant.companyId,
        status: { $in: ['ACTIVE', 'active'] },
        role: { $nin: NON_EMPLOYEE_ROLES },
        roleCode: { $nin: NON_EMPLOYEE_ROLE_CODES }
      }).populate('shift').populate('levelRef'),
      Attendance.find({ companyId: req.tenant.companyId, ...dateQuery }).populate({ path: 'user', populate: { path: 'shift' } }),
      Leave.find({
        companyId: req.tenant.companyId,
        status: 'Approved',
        startDate: { $lte: endOfTargetDate },
        endDate: { $gte: startOfTargetDate }
      }),
      Leave.countDocuments({
        companyId: req.tenant.companyId,
        createdAt: { $gte: startOfTargetDate, $lte: endOfTargetDate }
      }),
      Leave.countDocuments({
        companyId: req.tenant.companyId,
        status: 'Approved',
        createdAt: { $gte: startOfTargetDate, $lte: endOfTargetDate }
      }),
      Leave.countDocuments({ companyId: req.tenant.companyId, status: 'Pending' }),
      Attendance.find({
        companyId: req.tenant.companyId,
        date: {
          $gte: new Date(sDate.getTime() - 6 * 60 * 60 * 1000),
          $lte: new Date(eDate.getTime() + 24 * 60 * 60 * 1000 - 1)
        }
      }).populate({ path: 'user', populate: { path: 'shift' } }),
      CompanySetting.findOne({ companyId: req.tenant.companyId }),
      MobileAppConfig.findOne({ companyId: req.tenant.companyId })
    ]);

    const attendanceRecords = attendanceRecordsRaw.map(a => {
      const record = a.toObject();
      return {
        ...record,
        workingHours: statsService.calculateWorkingHours(record),
        status: statsService.resolveStatus(record, record.user)
      };
    });

    const trendRecords = trendRecordsRaw.map(a => {
      const record = a.toObject();
      return {
        ...record,
        status: statsService.resolveStatus(record, record.user)
      };
    });

    // In-memory aggregates for department stats (unique users per department)
    const deptUserSetMap = {};
    attendanceRecords.forEach(a => {
      if (a.user && a.user._id && (isStatusPresent(a.status) || !!a.punchIn?.time)) {
        const dept = a.user.department || 'Other';
        if (!deptUserSetMap[dept]) deptUserSetMap[dept] = new Set();
        deptUserSetMap[dept].add(a.user._id.toString());
      }
    });
    const departmentStats = Object.keys(deptUserSetMap).map(name => ({
      name,
      value: deptUserSetMap[name].size
    }));

    // In-memory aggregates for trend data (unique users per day)
    const trendUserSetMap = {};
    trendRecords.forEach(a => {
      if (a.user && a.user._id && (isStatusPresent(a.status) || !!a.punchIn?.time)) {
        const dateStr = new Date(a.date).toISOString().split('T')[0];
        if (!trendUserSetMap[dateStr]) trendUserSetMap[dateStr] = new Set();
        trendUserSetMap[dateStr].add(a.user._id.toString());
      }
    });
    const trendMap = Object.keys(trendUserSetMap).reduce((acc, curr) => {
      acc[curr] = trendUserSetMap[curr].size;
      return acc;
    }, {});

    // Count as absent today if they haven't checked in, aren't on leave, and it's not a holiday/weekly off
    const Holiday = require('../models/Holiday');
    const { resolveDefaultPolicyId, matchesHolidayForUser } = require('../services/holidayPolicyService');
    const targetDateStart = new Date(targetDate); targetDateStart.setUTCHours(0, 0, 0, 0);
    const targetDateEnd = new Date(targetDate); targetDateEnd.setUTCHours(23, 59, 59, 999);
    const [holidaysOnTarget, defaultHolidayPolicyId1] = await Promise.all([
      Holiday.find({ ...(req.tenant?.companyId ? { companyId: req.tenant.companyId } : {}), holiday_date: { $gte: targetDateStart, $lte: targetDateEnd }, status: 'active' }).select('holidayPolicyId').lean(),
      resolveDefaultPolicyId(req.tenant?.companyId),
    ]);

    let presentToday = 0;
    let onLeaveToday = 0;
    let absentToday = 0;
    let totalEmployees = 0;

    // Count all approved leaves for the day (any type)
    let approvedLeavesToday = approvedLeaves.length;

    // For current day, if no one has punched in, set present, absent, leave counts to 0, but show total employees
    const isCurrentDay = isTargetToday;
    const anyPunchIn = attendanceRecords.some(a => isStatusPresent(a.status) || a.status === 'Absent' || !!a.punchIn?.time);

    // Merge activeEmployees with any employee who has an attendance record on this date
    const activeEmpMap = new Map();
    (activeEmployees || []).forEach(u => {
      if (u && u._id) activeEmpMap.set(u._id.toString(), u);
    });
    attendanceRecords.forEach(a => {
      if (a.user && a.user._id && !activeEmpMap.has(a.user._id.toString())) {
        activeEmpMap.set(a.user._id.toString(), a.user);
      }
    });
    const allActiveEmployees = Array.from(activeEmpMap.values());

    allActiveEmployees.forEach(user => {
      const empId = user._id.toString();
      // Check if user has an attendance record on this target date
      const userAtt = attendanceRecords.find(a => a.user && (a.user._id || a.user).toString() === empId);

      // Console admins or inactive accounts who haven't punched in are skipped (not counted in total employees or absent)
      if (isUserAdminRole(user) && !userAtt) return;
      if (!isUserActive(user) && !userAtt) return;

      const userCreated = new Date(user.createdAt || user.joiningDate || Date.now());
      userCreated.setUTCHours(0, 0, 0, 0);
      if (userCreated > endOfTargetDate && !userAtt) {
        return; // created in future relative to target date, skip completely
      }

      // If attendance is blocked/disabled for this employee and they didn't punch in, do not count them
      if (!userAtt && isUserAttendanceBlocked(user, mobileConfig, user.levelRef)) {
        return;
      }

      totalEmployees++;
      if (isCurrentDay && !anyPunchIn) {
        // For current day, before any punch in, skip counting present/absent/leave
        return;
      }

      // Check if on leave (any approved leave)
      const isOnLeave = approvedLeaves.some(l => l.user && l.user.toString() === empId);

      const isPresent = userAtt && (isStatusPresent(userAtt.status) || !!userAtt.punchIn?.time);

      if (isPresent) {
        presentToday++;
      } else if (isOnLeave) {
        onLeaveToday++;
      } else if (userAtt && userAtt.status === 'Absent') {
        absentToday++;
      } else {
        // No punch-in record (or has an empty/absent record where they didn't punch in)
        // Check if we should count them as Absent or skip them
        const dayName = targetDate.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
        const isWeekOff = (settings?.weeklyOffs || ['Sunday']).includes(dayName);
        const isUserHoliday = holidaysOnTarget.some((h) => matchesHolidayForUser(h, user.holidayPolicyId, defaultHolidayPolicyId1));
        if (isWeekOff || isUserHoliday) {
          // Sunday or Holiday -> skip, not counted in any stats
        } else {
          // Check if day is ended
          let isDayEnded = false;
          if (endOfTargetDate < now) {
            isDayEnded = true;
          } else {
            if (istNow.hour >= 23) {
              isDayEnded = true;
            }
          }

          if (isDayEnded) {
            absentToday++;
          } else {
            // Day has not ended yet -> skipped, do not count in any stats
          }
        }
      }
    });

    // Map trend data into the expected format for the last X days
    const attendanceTrend = [];
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    for (let i = diffDays - 1; i >= 0; i--) {
      const date = new Date(eDate);
      date.setUTCDate(date.getUTCDate() - i);
      const dateStr = date.toISOString().split('T')[0];

      attendanceTrend.push({
        name: diffDays > 7 ? `${date.getUTCDate()}/${date.getUTCMonth() + 1}` : dayNames[date.getUTCDay()],
        attendance: trendMap[dateStr] || 0
      });
    }

    res.json({
      success: true,
      data: {
        totalEmployees,
        presentToday,
        onLeaveToday,
        absentToday,
        pendingLeaves,
        leavesAppliedToday,
        approvedToday,
        approvedLeavesToday, // all approved leaves for the day (any type)
        attendanceRate: totalEmployees > 0
          ? ((presentToday / (totalEmployees * diffDays)) * 100).toFixed(2) : 0,
        departmentStats,
        attendanceTrend
      }
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────
// GET /api/reports/my-stats
// ─────────────────────────────────────────────────────────────
exports.getEmployeeStats = async (req, res) => {
  try {
    const userId = req.user.id;
    const { startDate, endDate } = req.query;
    const now = new Date();
    const defaultStart = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1));
    const defaultEnd = new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59));

    const result = await statsService.getEmployeeFullStats(
      userId,
      startDate || defaultStart,
      endDate || defaultEnd
    );

    res.json({
      success: true,
      data: {
        ...result.stats,
        currentWorkingHours: result.currentWorkingHours,
        currentBreakMinutes: result.currentBreakMinutes,
        currentDistanceKm: result.currentDistanceKm,
        visitsCount: result.stats.visitsCount || 0,
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────
// GET /api/reports/employee-stats/:userId
// ─────────────────────────────────────────────────────────────
// GET /api/reports/employee-stats/:userId
exports.getAdminEmployeeStats = async (req, res) => {
  try {
    const { userId } = req.params;
    const { startDate, endDate } = req.query;
    if (req.tenant?.companyId) {
      const targetUser = await User.findOne({ _id: userId, $or: [{ companyId: req.tenant.companyId }, { company: req.tenant.companyId }] }).select('_id').lean();
      if (!targetUser) {
        return res.status(404).json({ success: false, message: 'Employee not found in your company.' });
      }
    }
    const result = await statsService.getEmployeeFullStats(userId, startDate, endDate);
    res.json({
      success: true,
      data: {
        ...result.stats,
        currentWorkingHours: result.currentWorkingHours,
        currentBreakMinutes: result.currentBreakMinutes,
        currentDistanceKm: result.currentDistanceKm,
        visitsCount: result.stats.visitsCount || 0,
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────
// GET /api/reports/tracking
// ─────────────────────────────────────────────────────────────
const inFlightTrackingStats = new Map();
const lastStaleUserCleanupByCompany = new Map();
const trackingStatsCache = new Map(); // short-lived response cache (20s TTL, max 20 keys)
const TRACKING_STATS_CACHE_TTL_MS = 20 * 1000;
const TRACKING_STATS_CACHE_MAX = 20;

exports.getTrackingStats = async (req, res) => {
  try {
    const targetDate = (req.query.date ? parseUTCDate(req.query.date) : null) || todayUTC();
    const companyId = req.tenant?.companyId || req.user?.companyId || req.user?.company || req.headers['x-company-id'] || null;
    const companyFilter = companyId ? { companyId } : {};
    const dedupKey = `${companyId || 'ALL'}:${targetDate.toISOString().split('T')[0]}`;

    const cachedResp = trackingStatsCache.get(dedupKey);
    if (cachedResp && cachedResp.expiresAt > Date.now()) {
      return res.json(cachedResp.payload);
    }

    if (inFlightTrackingStats.has(dedupKey)) {
      const sharedPayload = await inFlightTrackingStats.get(dedupKey);
      return res.json(sharedPayload);
    }

    const computePromise = (async () => {
    // Auto-cleanup stale online users safely (throttled to once per 60s per company)
    const cleanupKey = String(companyId || 'ALL');
    if (Date.now() - (lastStaleUserCleanupByCompany.get(cleanupKey) || 0) > 60000) {
      lastStaleUserCleanupByCompany.set(cleanupKey, Date.now());
      try {
        const nowTime = Date.now();
        const poorSignalCutoff = new Date(nowTime - 120000); // 2 minutes
        const offlineCutoff = new Date(nowTime - 300000); // 5 minutes

        const staleOfflineUsers = await LiveEmployeeStatus.find({
          ...companyFilter,
          currentStatus: { $ne: 'offline' },
          lastUpdate: { $lt: offlineCutoff }
        }).select('userId').lean();
        if (staleOfflineUsers.length > 0) {
          const offlineUserIds = staleOfflineUsers.map(u => u.userId).filter(Boolean);
          if (offlineUserIds.length > 0) {
            await Promise.all([
              User.updateMany({ ...companyFilter, _id: { $in: offlineUserIds } }, { isOnline: false }),
              LiveEmployeeStatus.updateMany(
                { ...companyFilter, userId: { $in: offlineUserIds } },
                { $set: { currentStatus: 'offline', trackingStatus: 'offline', signalQuality: 'lost' } }
              )
            ]);
          }
        }

        const stalePoorSignalUsers = await LiveEmployeeStatus.find({
          ...companyFilter,
          currentStatus: { $ne: 'poor signal' },
          lastUpdate: { $gte: offlineCutoff, $lt: poorSignalCutoff }
        }).select('userId').lean();
        if (stalePoorSignalUsers.length > 0) {
          const poorSignalUserIds = stalePoorSignalUsers.map(u => u.userId).filter(Boolean);
          if (poorSignalUserIds.length > 0) {
            await LiveEmployeeStatus.updateMany(
              { ...companyFilter, userId: { $in: poorSignalUserIds } },
              { $set: { currentStatus: 'poor signal', signalQuality: 'weak' } }
            );
          }
        }
      } catch (cleanupErr) {
        console.warn('Warning: Stale user cleanup in getTrackingStats failed:', cleanupErr.message);
      }
    }

    const DailyRouteSummary = require('../models/DailyRouteSummary');
    const { getStartOfDayIST, getEndOfDayIST } = require('../utils/timezone');
    const targetDateStartIST = getStartOfDayIST(targetDate);
    const targetDateEndIST = getEndOfDayIST(targetDate);

    const [allEmployeesRaw, attendanceRaw, onLeaveUsers, settings, liveStatuses, allLocations, mobileConfig, dailyRouteSummaries] = await Promise.all([
      // Not lean: `user` is returned to the client as-is and relies on the schema's
      // toJSON (virtuals / field hiding), so these must stay Mongoose documents.
      User.find({
        ...companyFilter,
        status: { $in: ['ACTIVE', 'active'] },
        role: { $nin: NON_EMPLOYEE_ROLES },
        roleCode: { $nin: NON_EMPLOYEE_ROLE_CODES }
      }).populate('shift').populate('workingPlace').populate('levelRef'),
      Attendance.find({ ...companyFilter, date: getSingleDateRangeQuery(targetDate) })
        .populate({
          path: 'user',
          select: 'name email department mobile designation profileImage isOnline createdAt shift workingPlace',
          populate: [
            { path: 'shift' },
            { path: 'workingPlace' }
          ]
        }),
      Leave.find({
        ...companyFilter,
        status: 'Approved',
        startDate: { $lte: targetDate },
        endDate: { $gte: targetDate }
      }).distinct('user'),
      CompanySetting.findOne(companyFilter).lean(),
      LiveEmployeeStatus.find(companyFilter).lean(),
      Location.find(companyFilter).lean(),
      MobileAppConfig.findOne(companyFilter).lean(),
      DailyRouteSummary.find({ ...companyFilter, date: { $gte: targetDateStartIST, $lte: targetDateEndIST } })
        .select('userId firstCheckIn lastCheckOut totalDistance workingHours')
        // Only `route.length >= 2` is checked here, so load 2 points instead of the whole day's route
        .slice('route', 2)
        .lean()
    ]);

    const attendance = (attendanceRaw || []).map(a => {
      const record = a.toObject ? a.toObject() : { ...a };
      return {
        ...record,
        workingHours: statsService.calculateWorkingHours(record, record.user),
        status: statsService.resolveStatus(record, record.user)
      };
    });

    const presentUserIds = new Set(
      attendance
        .filter(a => isStatusPresent(a.status) || !!a.punchIn?.time)
        .map(a => a.user?._id?.toString())
        .filter(Boolean)
    );

    const now = new Date();
    const istNow = getISTDateComponents(now);
    const todayStr = `${istNow.year}-${String(istNow.month + 1).padStart(2, '0')}-${String(istNow.date).padStart(2, '0')}`;
    const targetDateStr = targetDate.toISOString().split('T')[0];
    const isToday = targetDateStr === todayStr;

    const attendanceByUserEarly = new Map();
    attendance.forEach(a => {
      if (a && a.user && a.user._id) attendanceByUserEarly.set(a.user._id.toString(), a);
    });
    const liveStatusByUser = new Map();
    (liveStatuses || []).forEach(s => {
      if (s && s.userId) liveStatusByUser.set(s.userId.toString(), s);
    });

    const summarizedUserIds = new Set(
      (dailyRouteSummaries || [])
        .filter(ds => ds?.userId && ds.totalDistance > 0 && ds.route?.length >= 2)
        .map(ds => ds.userId.toString())
    );
    // Always compute distance from RawTrackingPoint when no DailyRouteSummary exists
    // (protects against stale/partial Attendance.totalDistance; 20s trackingStatsCache keeps loads fast)
    const usersNeedingRawPoints = [...presentUserIds].filter(id => !summarizedUserIds.has(id));

    const rawPointsForDate = usersNeedingRawPoints.length > 0
      ? await RawTrackingPoint.find({
          ...companyFilter,
          userId: { $in: usersNeedingRawPoints },
          timestamp: { $gte: targetDateStartIST, $lte: targetDateEndIST },
          status: { $ne: 'suspicious' }
        }).select('userId rawLatitude rawLongitude location.coordinates timestamp speed').sort('timestamp').lean()
      : [];
    const absentUserIds = new Set(
      attendance
        .filter(a => a.status === 'Absent')
        .map(a => a.user?._id?.toString())
        .filter(Boolean)
    );

    // Filter employees: exclude admins, inactive and tracking-blocked users unless they have active attendance on this date
    const allEmployeesMap = new Map();
    (allEmployeesRaw || []).forEach(u => {
      if (u && u._id) allEmployeesMap.set(u._id.toString(), u);
    });
    attendance.forEach(a => {
      if (a.user && a.user._id && !allEmployeesMap.has(a.user._id.toString())) {
        allEmployeesMap.set(a.user._id.toString(), a.user);
      }
    });
    const allEmployees = Array.from(allEmployeesMap.values()).filter(user => {
      const empId = user._id ? user._id.toString() : '';
      if (!empId) return false;
      const hasAttendance = presentUserIds.has(empId);
      if (isUserAdminRole(user) && !hasAttendance) return false;
      if (!isUserActive(user) && !hasAttendance) return false;
      if (!hasAttendance && isUserTrackingBlocked(user, mobileConfig, user.levelRef)) {
        return false;
      }
      return true;
    });

    const onLeaveUserIdsSet = new Set((onLeaveUsers || []).map(id => id ? id.toString() : '').filter(Boolean));

    const Holiday = require('../models/Holiday');
    const { resolveDefaultPolicyId, matchesHolidayForUser } = require('../services/holidayPolicyService');
    const targetDateStart = new Date(targetDate); targetDateStart.setUTCHours(0, 0, 0, 0);
    const targetDateEnd = new Date(targetDate); targetDateEnd.setUTCHours(23, 59, 59, 999);
    const [holidaysOnTarget2, defaultHolidayPolicyId2] = await Promise.all([
      Holiday.find({ ...companyFilter, holiday_date: { $gte: targetDateStart, $lte: targetDateEnd }, status: 'active' }).select('_id holidayPolicyId').lean(),
      resolveDefaultPolicyId(companyFilter.companyId || req.tenant?.companyId),
    ]);

    let presentCount = 0;
    let onLeaveCount = 0;
    let absentCount = 0;
    let neutralCount = 0;

    (allEmployees || []).forEach(user => {
      if (!user || !user._id) return;
      const empId = user._id.toString();

      const userCreated = new Date(user.createdAt || user.joiningDate || Date.now());
      userCreated.setUTCHours(0, 0, 0, 0);
      if (userCreated > targetDate) return;

      if (presentUserIds.has(empId)) {
        presentCount++;
      } else if (onLeaveUserIdsSet.has(empId)) {
        onLeaveCount++;
      } else if (absentUserIds.has(empId)) {
        absentCount++;
      } else {
        const userCreated = new Date(user.createdAt || user.joiningDate || Date.now());
        userCreated.setUTCHours(0, 0, 0, 0);

        const dayName = targetDate.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
        const isWeekOff = (settings?.weeklyOffs || ['Sunday']).includes(dayName);

        let isNeutral = false;
        const isUserHoliday = holidaysOnTarget2.some((h) => matchesHolidayForUser(h, user.holidayPolicyId, defaultHolidayPolicyId2));
        if (isWeekOff || isUserHoliday) {
          isNeutral = true;
        } else if (userCreated.getTime() === targetDate.getTime()) {
          isNeutral = true;
        } else if (isToday) {
          const isEndOfDay = istNow.hour >= 23;
          if (!isEndOfDay) {
            isNeutral = true;
          } else if (user.shift && typeof user.shift === 'object' && user.shift.startTime && user.shift.endTime) {
            const [eH, eM] = String(user.shift.endTime).split(':').map(Number);
            const [sH, sM] = String(user.shift.startTime).split(':').map(Number);
            if (!isNaN(eH) && !isNaN(eM) && !isNaN(sH) && !isNaN(sM)) {
              let shiftEnd = createDateFromIST(istNow.year, istNow.month, istNow.date, eH, eM, 0, 0);
              if (eH < sH || (eH === sH && eM < sM)) {
                shiftEnd = new Date(shiftEnd.getTime() + 24 * 60 * 60 * 1000);
              }
              if (now < shiftEnd) {
                isNeutral = true;
              }
            }
          }
        }

        if (isNeutral) {
          neutralCount++;
        } else {
          absentCount++;
        }
      }
    });

    const totalActiveCount = presentCount + onLeaveCount + absentCount + neutralCount;

    const outsideCount = attendance.filter(a => a.isOutside || a.punchIn?.isOutside || a.punchOut?.isOutside).length;
    const insideCount = Math.max(0, presentCount - outsideCount);

    const geofenceService = require('../services/geofenceService');
    const geoTrackingService = require('../services/geoTrackingService');
    const gpsFilter = require('../services/gpsFilterService');

    const rawPointsByUser = new Map();
    (rawPointsForDate || []).forEach(p => {
      if (p && p.userId) {
        const uId = p.userId.toString();
        if (!rawPointsByUser.has(uId)) rawPointsByUser.set(uId, []);
        rawPointsByUser.get(uId).push(p);
      }
    });

    const companyGeofences = (allLocations || []).filter(l => l.geofenceEnabled !== false && l.latitude && l.longitude).map(loc => ({
      id: loc._id?.toString(),
      name: loc.name || 'Office Location',
      latitude: loc.latitude,
      longitude: loc.longitude,
      radius: loc.radius && loc.radius > 0 ? loc.radius : 200
    }));

    const attendanceByUser = new Map();
    attendance.forEach(att => {
      if (att && att.user && att.user._id) {
        attendanceByUser.set(att.user._id.toString(), att);
      }
    });

    const dailySummaryByUser = new Map();
    (dailyRouteSummaries || []).forEach(ds => {
      if (ds && ds.userId) {
        dailySummaryByUser.set(ds.userId.toString(), ds);
      }
    });

    const { resolveOutstationDistanceMeters, getCachedOutstationDistanceMeters } = require('../utils/googleMaps');
    const outstationService = require('../services/outstationService');
    const OutstationSession = require('../models/OutstationSession');
    const outstationCfg = await outstationService.getCompanyOutstationConfig(req.tenant?.companyId);
    const activeOutstationByUser = new Map();
    if (isToday && req.tenant?.companyId) {
      const activeSessions = await OutstationSession.find({ companyId: req.tenant.companyId, status: 'ACTIVE' })
        .select('userId maxDistanceKm startDistanceKm')
        .lean()
        .catch(() => []);
      activeSessions.forEach((s) => activeOutstationByUser.set(String(s.userId), s));
    }
    if (isToday) {
      // Warm outstation road-distance cache asynchronously instead of blocking dashboard load up to 2.5s;
      // below we read already-stored liveStatus.isOutstation / cached road distance instantly.
      const outstationTasks = (allEmployees || []).map(async (u) => {
        if (!u || !u._id) return;
        const uIdStr = u._id.toString();
        const attRec = attendanceByUser.get(uIdStr);
        const liveRec = liveStatusByUser.get(uIdStr);
        const liveTimeMs = liveRec?.lastUpdate ? new Date(liveRec.lastUpdate).getTime() : 0;
        const punchInTimeMs = attRec?.punchIn?.time ? new Date(attRec.punchIn.time).getTime() : 0;
        const isLiveValidToday = liveTimeMs >= targetDateStartIST.getTime() && liveTimeMs >= punchInTimeMs;
        const lat = (isLiveValidToday ? liveRec?.lastLocation?.coordinates?.[1] : null) ?? attRec?.lastTrackedLocation?.latitude ?? attRec?.punchIn?.location?.latitude ?? attRec?.punchOut?.location?.latitude;
        const lng = (isLiveValidToday ? liveRec?.lastLocation?.coordinates?.[0] : null) ?? attRec?.lastTrackedLocation?.longitude ?? attRec?.punchIn?.location?.longitude ?? attRec?.punchOut?.location?.longitude;
        let wp = null;
        if (u.workingPlace) {
          wp = (typeof u.workingPlace === 'object' && u.workingPlace.latitude != null)
            ? u.workingPlace
            : (allLocations || []).find(l => l._id?.toString() === (u.workingPlace._id || u.workingPlace).toString() || l.name === u.workingPlace);
        }
        if (lat != null && lng != null && wp && wp.latitude != null && wp.longitude != null) {
          await resolveOutstationDistanceMeters(Number(lat), Number(lng), Number(wp.latitude), Number(wp.longitude));
        }
      });
      Promise.allSettled(outstationTasks).catch(() => {});
    }

    const employeesData = (allEmployees || [])
      .filter(user => {
        if (!user || !user._id) return false;
        const userCreated = new Date(user.createdAt || user.joiningDate || Date.now());
        userCreated.setUTCHours(0, 0, 0, 0);
        return userCreated <= targetDate;
      })
      .map(user => {
        const userIdStr = user._id.toString();
        const att = attendanceByUser.get(userIdStr);
        const liveStatus = liveStatusByUser.get(userIdStr);
        const dailySummary = dailySummaryByUser.get(userIdStr);

        // ── Resolve Coordinates ──
        const liveTimeMs = liveStatus?.lastUpdate ? new Date(liveStatus.lastUpdate).getTime() : 0;
        const punchInTimeMs = att?.punchIn?.time ? new Date(att.punchIn.time).getTime() : 0;
        const isLiveFromToday = isToday && liveTimeMs >= targetDateStartIST.getTime() && liveTimeMs >= punchInTimeMs;
        const latestLat = isToday
          ? ((isLiveFromToday && liveStatus?.lastLocation?.coordinates?.[1] != null) ? Number(liveStatus.lastLocation.coordinates[1]) : (att?.lastTrackedLocation?.latitude != null ? Number(att.lastTrackedLocation.latitude) : (att?.punchIn?.location?.latitude != null ? Number(att.punchIn.location.latitude) : (att?.punchOut?.location?.latitude != null ? Number(att.punchOut.location.latitude) : null))))
          : (att?.punchOut?.location?.latitude != null ? Number(att.punchOut.location.latitude) : (att?.punchIn?.location?.latitude != null ? Number(att.punchIn.location.latitude) : null));
        const latestLng = isToday
          ? ((isLiveFromToday && liveStatus?.lastLocation?.coordinates?.[0] != null) ? Number(liveStatus.lastLocation.coordinates[0]) : (att?.lastTrackedLocation?.longitude != null ? Number(att.lastTrackedLocation.longitude) : (att?.punchIn?.location?.longitude != null ? Number(att.punchIn.location.longitude) : (att?.punchOut?.location?.longitude != null ? Number(att.punchOut.location.longitude) : null))))
          : (att?.punchOut?.location?.longitude != null ? Number(att.punchOut.location.longitude) : (att?.punchIn?.location?.longitude != null ? Number(att.punchIn.location.longitude) : null));

        const punchInLat = att?.punchIn?.location?.latitude != null ? Number(att.punchIn.location.latitude) : null;
        const punchInLng = att?.punchIn?.location?.longitude != null ? Number(att.punchIn.location.longitude) : null;

        // ── Coordinate-Based Working Place Resolution ──
        const { calculateDistance: calcMetersDist } = require('../utils/geofence');
        let matchedLocationDoc = null;
        let matchedLocationDist = Infinity;

        if (allLocations && allLocations.length > 0) {
          // Priority 1: Current / latest coordinates inside any location geofence
          if (latestLat != null && latestLng != null && !isNaN(latestLat) && !isNaN(latestLng)) {
            for (const loc of allLocations) {
              if (loc.latitude != null && loc.longitude != null && !isNaN(loc.latitude) && !isNaN(loc.longitude)) {
                const d = calcMetersDist(latestLat, latestLng, Number(loc.latitude), Number(loc.longitude));
                const radius = loc.radius && loc.radius > 0 ? Number(loc.radius) : 200;
                if (d <= radius && d < matchedLocationDist) {
                  matchedLocationDist = d;
                  matchedLocationDoc = loc;
                }
              }
            }
          }

          // Priority 2: Punch-in coordinates inside any location geofence
          if (!matchedLocationDoc && punchInLat != null && punchInLng != null && !isNaN(punchInLat) && !isNaN(punchInLng)) {
            for (const loc of allLocations) {
              if (loc.latitude != null && loc.longitude != null && !isNaN(loc.latitude) && !isNaN(loc.longitude)) {
                const d = calcMetersDist(punchInLat, punchInLng, Number(loc.latitude), Number(loc.longitude));
                const radius = loc.radius && loc.radius > 0 ? Number(loc.radius) : 200;
                if (d <= radius && d < matchedLocationDist) {
                  matchedLocationDist = d;
                  matchedLocationDoc = loc;
                }
              }
            }
          }
        }

        // Priority 3: Check assigned user.workingPlace (object, ObjectId, or string)
        let assignedWorkingPlaceDoc = null;
        if (user.workingPlace) {
          if (typeof user.workingPlace === 'object' && user.workingPlace.name) {
            assignedWorkingPlaceDoc = user.workingPlace;
          } else {
            const wpId = (user.workingPlace._id || user.workingPlace).toString();
            assignedWorkingPlaceDoc = (allLocations || []).find(l => l._id?.toString() === wpId || l.name === user.workingPlace) || null;
          }
        }

        // Priority 4: Nearest location if within 5 km or single company location
        if (!matchedLocationDoc && !assignedWorkingPlaceDoc && (allLocations || []).length > 0) {
          const evalLat = latestLat != null ? latestLat : punchInLat;
          const evalLng = latestLng != null ? latestLng : punchInLng;
          if (evalLat != null && evalLng != null && !isNaN(evalLat) && !isNaN(evalLng)) {
            let minD = Infinity;
            let nearest = null;
            for (const loc of allLocations) {
              if (loc.latitude != null && loc.longitude != null && !isNaN(loc.latitude) && !isNaN(loc.longitude)) {
                const d = calcMetersDist(evalLat, evalLng, Number(loc.latitude), Number(loc.longitude));
                if (d < minD) {
                  minD = d;
                  nearest = loc;
                }
              }
            }
            if (nearest && (minD <= 5000 || allLocations.length === 1)) {
              matchedLocationDoc = nearest;
            }
          }
        }

        const activeWorkingLocation = matchedLocationDoc || assignedWorkingPlaceDoc;
        const resolvedWorkingPlaceName = activeWorkingLocation?.name || user.workingPlace?.name || allLocations?.[0]?.name || 'Office Main';
        const resolvedWorkingPlaceId = activeWorkingLocation?._id || user.workingPlace?._id || allLocations?.[0]?._id || null;

        let resolvedAddress = (isLiveFromToday && liveStatus && liveStatus.lastAddress && liveStatus.lastAddress !== 'Live Tracking...' && liveStatus.lastAddress !== 'Address not resolved' && liveStatus.lastAddress !== 'Address not found' ? liveStatus.lastAddress : null)
          || att?.punchOut?.location?.address
          || att?.punchIn?.location?.address;

        if (isInvalidAddressString(resolvedAddress)) {
          if (att?.punchIn?.location?.address && !isInvalidAddressString(att.punchIn.location.address)) {
            resolvedAddress = att.punchIn.location.address;
          } else if (resolvedWorkingPlaceName) {
            resolvedAddress = resolvedWorkingPlaceName;
          } else if (att?.punchIn?.time) {
            resolvedAddress = 'Office Main';
          } else {
            resolvedAddress = 'No location logged';
          }
        }

        let attStatus = att ? att.status : (onLeaveUserIdsSet.has(userIdStr) ? 'On Leave' : 'Absent');

        let resolvedDistance = 0;
        const userWindowStart = att?.punchIn?.time ? new Date(att.punchIn.time) : (dailySummary?.firstCheckIn ? new Date(dailySummary.firstCheckIn) : null);
        let userWindowEnd = att?.punchOut?.time ? new Date(att.punchOut.time) : (dailySummary?.lastCheckOut ? new Date(dailySummary.lastCheckOut) : (isToday ? now : null));
        if (!isToday && !userWindowEnd && userWindowStart) {
          let shiftEndTime = null;
          if (user.shift?.endTime) {
            const [eH, eM] = String(user.shift.endTime).split(':').map(Number);
            if (!isNaN(eH) && !isNaN(eM)) {
              const istComps = getISTDateComponents(targetDate || new Date());
              shiftEndTime = createDateFromIST(istComps.year, istComps.month, istComps.date, eH, eM, 0, 0);
            }
          }
          userWindowEnd = shiftEndTime || new Date(userWindowStart.getTime() + 9 * 3600000);
        }

        if (!userWindowStart) {
          // Employee did not punch in on this date -> 0 km work distance
          resolvedDistance = 0;
        } else if (dailySummary?.totalDistance && dailySummary.totalDistance > 0 && dailySummary.route?.length >= 2) {
          resolvedDistance = dailySummary.totalDistance;
        } else {
          const userPoints = rawPointsByUser.get(userIdStr) || [];
          const userShiftPoints = userPoints.filter(p => {
            const ts = new Date(p.timestamp).getTime();
            return ts >= userWindowStart.getTime() && (!userWindowEnd || ts <= userWindowEnd.getTime());
          });

          if (userShiftPoints.length >= 2) {
            const userGeofences = [...companyGeofences];
            if (user.workingPlace && user.workingPlace.latitude && user.workingPlace.longitude && user.workingPlace.geofenceEnabled !== false) {
              if (!userGeofences.some(g => g.id === user.workingPlace._id?.toString())) {
                userGeofences.push({
                  id: user.workingPlace._id?.toString(),
                  name: user.workingPlace.name || 'Assigned Workplace',
                  latitude: user.workingPlace.latitude,
                  longitude: user.workingPlace.longitude,
                  radius: user.workingPlace.radius && user.workingPlace.radius > 0 ? user.workingPlace.radius : 200
                });
              }
            }

            const outsidePoints = userShiftPoints.filter(p => {
              const lat = p.rawLatitude || p.location?.coordinates?.[1];
              const lng = p.rawLongitude || p.location?.coordinates?.[0];
              if (lat == null || lng == null) return false;
              const check = geofenceService.checkPointGeofence(lat, lng, userGeofences);
              return !check.isInside;
            });

            const cleanOutsidePoints = gpsFilter.filterSpikes(outsidePoints.length >= 2 ? outsidePoints : userShiftPoints);
            if (cleanOutsidePoints.length >= 2) {
              let dist = 0;
              let lastAnchor = null;
              for (let i = 0; i < cleanOutsidePoints.length; i++) {
                const p = cleanOutsidePoints[i];
                const lat = p.rawLatitude || p.location?.coordinates?.[1];
                const lng = p.rawLongitude || p.location?.coordinates?.[0];
                if (lat == null || lng == null) continue;

                if (!lastAnchor) {
                  lastAnchor = { lat, lng };
                } else {
                  const stepDist = geoTrackingService.calculateDistance(lastAnchor.lat, lastAnchor.lng, lat, lng);
                  const stepMeters = stepDist * 1000;
                  const isMoving = (p.speed != null && p.speed > 0.5) || stepMeters >= 15;
                  if (isMoving && stepMeters >= 15) {
                    dist += stepDist;
                    lastAnchor = { lat, lng };
                  }
                }
              }
              resolvedDistance = dist;
            } else {
              resolvedDistance = 0;
            }
          } else {
            resolvedDistance = 0;
          }
        }

        resolvedDistance = parseFloat(Number(resolvedDistance).toFixed(2));

        let resolvedIsOutstation = false;
        let resolvedOutstationDist = 0;
        if (isToday) {
          const activeSession = activeOutstationByUser.get(userIdStr) || null;
          if (activeSession) {
            resolvedIsOutstation = true;
            resolvedOutstationDist = activeSession.maxDistanceKm || activeSession.startDistanceKm || liveStatus?.outstationDistanceKm || att?.outstationDistanceKm || 0;
          } else if (liveStatus && typeof liveStatus.isOutstation === 'boolean') {
            resolvedIsOutstation = liveStatus.isOutstation;
            resolvedOutstationDist = liveStatus.outstationDistanceKm || 0;
          } else {
            resolvedIsOutstation = Boolean(att?.isOutstation);
            resolvedOutstationDist = att?.outstationDistanceKm || 0;
          }
          const outstationWp = assignedWorkingPlaceDoc || activeWorkingLocation;
          if (!activeSession && (matchedLocationDoc || (att && !att.isOutside && !isLiveFromToday))) {
            resolvedIsOutstation = false;
            resolvedOutstationDist = 0;
          } else if (latestLat != null && latestLng != null && outstationWp?.latitude != null && outstationWp?.longitude != null) {
            const currentDistM = getCachedOutstationDistanceMeters(latestLat, latestLng, Number(outstationWp.latitude), Number(outstationWp.longitude));
            if (currentDistM >= outstationCfg.distanceThresholdMeters) {
              resolvedIsOutstation = true;
              resolvedOutstationDist = Math.round(currentDistM / 1000);
            } else if (!activeSession && currentDistM < outstationCfg.distanceThresholdMeters) {
              resolvedIsOutstation = false;
              resolvedOutstationDist = 0;
            }
          }
        } else {
          resolvedIsOutstation = Boolean(att?.isOutstation);
          resolvedOutstationDist = att?.outstationDistanceKm || 0;
        }

        return {
          id: att?._id || user._id,
          user: user,
          workingPlace: resolvedWorkingPlaceName,
          workingPlaceId: resolvedWorkingPlaceId,
          punchInTime: att?.punchIn?.time || null,
          lastKnownLocation: {
            address: resolvedAddress,
            time: isToday ? ((isLiveFromToday ? liveStatus?.lastUpdate : null) || att?.lastTrackedLocation?.time || att?.punchIn?.time || att?.date || null) : (att?.punchOut?.time || att?.punchIn?.time || att?.date || null),
            latitude: latestLat,
            longitude: latestLng
          },
          distance: parseFloat(resolvedDistance.toFixed(2)),
          workingHours: att ? statsService.calculateWorkingHours(att, user) : 0,
          status: isToday ? (liveStatus ? liveStatus.currentStatus : (user.isOnline ? 'online' : 'offline')) : 'offline',
          attendanceStatus: attStatus,
          isOutside: matchedLocationDoc ? false : (latestLat != null && latestLng != null ? true : !!(att?.isOutside || att?.punchIn?.isOutside || att?.punchOut?.isOutside)),
          isOutstation: resolvedIsOutstation,
          outstationDistanceKm: resolvedOutstationDist,
          // Rich telemetry metadata from LiveEmployeeStatus for today only
          currentSpeed: isToday && liveStatus ? parseFloat(((liveStatus.currentSpeed || 0) * 3.6).toFixed(1)) : 0, // km/h
          batteryLevel: isToday && liveStatus?.batteryLevel !== undefined ? liveStatus.batteryLevel : null,
          signalQuality: isToday ? (liveStatus?.signalQuality || 'strong') : 'strong',
          stops: isToday ? (liveStatus?.stops || 0) : (att?.stops || 0),
          travelTime: isToday ? (liveStatus?.travelTime || 0) : (att?.travelTime || 0),
          trackingStatus: isToday ? (liveStatus?.trackingStatus || (user.isOnline ? 'active' : 'offline')) : 'offline',
          tripId: isToday ? (liveStatus?.tripId || null) : null,
          trackingHealth: isToday ? (liveStatus?.trackingHealth || 'healthy') : 'healthy',
          trackingHealthReason: isToday ? (liveStatus?.trackingHealthReason || '') : ''
        };
      })
      // Sort: present/online first, then by punch-in time, then by name
      .sort((a, b) => {
        const isPresA = ['Present', 'Late', 'Half Day'].includes(a.attendanceStatus) ? 1 : 0;
        const isPresB = ['Present', 'Late', 'Half Day'].includes(b.attendanceStatus) ? 1 : 0;
        if (isPresA !== isPresB) return isPresB - isPresA;

        if (a.status === 'online' && b.status !== 'online') return -1;
        if (b.status === 'online' && a.status !== 'online') return 1;

        const tA = a.punchInTime ? new Date(a.punchInTime).getTime() : 0;
        const tB = b.punchInTime ? new Date(b.punchInTime).getTime() : 0;
        if (tA !== tB) return tB - tA;

        return (a.user?.name || '').localeCompare(b.user?.name || '');
      });

    return {
      success: true,
      data: {
        stats: {
          total: totalActiveCount,
          connectivity: {
            online: employeesData.filter(e => e.status === 'online').length,
            poorSignal: employeesData.filter(e => e.status === 'poor signal').length,
            offline: Math.max(0, totalActiveCount - employeesData.filter(e => e.status === 'online' || e.status === 'poor signal').length)
          },
          presence: { present: presentCount, absent: absentCount, onLeave: onLeaveCount, neutral: neutralCount },
          geofence: { inside: insideCount, outside: outsideCount }
        },
        employees: employeesData,
        locations: allLocations || [],
        weeklyOffs: settings?.weeklyOffs || ['Sunday']
      }
    };
    })();

    inFlightTrackingStats.set(dedupKey, computePromise);
    try {
      const payload = await computePromise;
      if (trackingStatsCache.has(dedupKey)) trackingStatsCache.delete(dedupKey);
      trackingStatsCache.set(dedupKey, { payload, expiresAt: Date.now() + TRACKING_STATS_CACHE_TTL_MS });
      if (trackingStatsCache.size > TRACKING_STATS_CACHE_MAX) {
        trackingStatsCache.delete(trackingStatsCache.keys().next().value);
      }
      res.json(payload);
    } finally {
      inFlightTrackingStats.delete(dedupKey);
    }
  } catch (err) {
    console.error('Error in getTrackingStats:', err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────
// GET /api/reports/attendance-dashboard
// ─────────────────────────────────────────────────────────────
exports.getAttendanceDashboard = async (req, res) => {
  try {
    const { date, startDate, endDate } = req.query;
    const companyId = req.tenant?.companyId || req.user?.companyId || req.user?.company || req.headers['x-company-id'] || null;
    const companyFilter = companyId ? { companyId } : {};

    let dateQuery = {};
    let targetDate;
    if (startDate && endDate) {
      const start = new Date(parseUTCDate(startDate).getTime() - 6 * 60 * 60 * 1000);
      const end = new Date(parseUTCDate(endDate).getTime() + 24 * 60 * 60 * 1000 - 1);
      dateQuery = { date: { $gte: start, $lte: end } };
      targetDate = parseUTCDate(endDate);
    } else {
      targetDate = date ? parseUTCDate(date) : todayUTC();
      dateQuery = { date: getSingleDateRangeQuery(targetDate) };
    }

    const Holiday = require('../models/Holiday');
    const { resolveDefaultPolicyId, matchesHolidayForUser } = require('../services/holidayPolicyService');
    const [holidays, defaultHolidayPolicyId3] = await Promise.all([
      Holiday.find({ ...companyFilter, status: 'active' }).select('holiday_date holidayPolicyId').lean(),
      resolveDefaultPolicyId(companyFilter.companyId || req.tenant?.companyId),
    ]);
    const holidaysByDate = new Map();
    for (const h of holidays) {
      const ds = new Date(h.holiday_date).toISOString().split('T')[0];
      if (!holidaysByDate.has(ds)) holidaysByDate.set(ds, []);
      holidaysByDate.get(ds).push(h);
    }

    const sDate = startDate ? parseUTCDate(startDate) : (date ? parseUTCDate(date) : todayUTC());
    const eDate = endDate ? parseUTCDate(endDate) : sDate;

    const [allEmployeesRaw, attendanceRaw, approvedLeaves, settings, mobileConfig] = await Promise.all([
      User.find({
        ...companyFilter,
        status: { $in: ['ACTIVE', 'active'] },
        role: { $nin: NON_EMPLOYEE_ROLES },
        roleCode: { $nin: NON_EMPLOYEE_ROLE_CODES }
      }).populate('shift').populate('workingPlace').populate('levelRef'),
      Attendance.find({ ...companyFilter, ...dateQuery }).populate({
        path: 'user',
        select: 'name department createdAt shift workingPlace role roleCode status',
        populate: [
          { path: 'shift' },
          { path: 'workingPlace' }
        ]
      }),
      Leave.find({
        ...companyFilter,
        status: 'Approved',
        $or: [
          { startDate: { $lte: targetDate }, endDate: { $gte: parseUTCDate(startDate) || targetDate } }
        ]
      }).populate('user'),
      CompanySetting.findOne(companyFilter),
      MobileAppConfig.findOne(companyFilter)
    ]);

    const attendance = attendanceRaw.map(a => {
      const record = a.toObject();
      return {
        ...record,
        workingHours: statsService.calculateWorkingHours(record),
        status: statsService.resolveStatus(record, record.user)
      };
    });

    const allEmployeesMap = new Map();
    (allEmployeesRaw || []).forEach(u => {
      if (u && u._id) allEmployeesMap.set(u._id.toString(), u);
    });
    attendance.forEach(a => {
      if (a.user && a.user._id && !allEmployeesMap.has(a.user._id.toString())) {
        allEmployeesMap.set(a.user._id.toString(), a.user);
      }
    });
    const allEmployees = Array.from(allEmployeesMap.values()).filter(u => {
      const uId = u._id.toString();
      const hasAtt = attendance.some(a => a.user && (a.user._id || a.user).toString() === uId);
      if (!isUserActive(u) && !hasAtt) return false;
      if (isUserAdminRole(u) && !hasAtt) return false;
      return true;
    });

    let presentCount = 0;
    let onLeaveCount = 0;
    let absentCount = 0;
    let upcomingShiftCount = 0;
    let totalExpectedAttendance = 0;

    const now = new Date();
    const istNow = getISTDateComponents(now);
    const todayStr = `${istNow.year}-${String(istNow.month + 1).padStart(2, '0')}-${String(istNow.date).padStart(2, '0')}`;

    let tempDate = new Date(sDate);
    while (tempDate <= eDate) {
      const dateStr = tempDate.toISOString().split('T')[0];
      const dayName = tempDate.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
      const isSunday = (settings?.weeklyOffs || ['Sunday']).includes(dayName);
      const dayHolidaysList = holidaysByDate.get(dateStr) || [];

      const dayMidnight = new Date(tempDate);
      dayMidnight.setUTCHours(23, 59, 59, 999);
      const dayStart = new Date(tempDate);
      dayStart.setUTCHours(0, 0, 0, 0);

      // Get present and absent users on this specific date
      const dayAttendance = attendance.filter(a => a.date.toISOString().split('T')[0] === dateStr);
      const presentUserIds = new Set(
        dayAttendance
          .filter(a => isStatusPresent(a.status) || !!a.punchIn?.time)
          .map(a => a.user?._id?.toString())
          .filter(Boolean)
      );
      const absentUserIds = new Set(
        dayAttendance
          .filter(a => a.status === 'Absent')
          .map(a => a.user?._id?.toString())
      );

      // Get leave users on this specific date
      const activeLeaves = approvedLeaves.filter(leave => {
        if (!leave.user) return false;
        const userCreated = new Date(leave.user.createdAt || leave.user.joiningDate || Date.now());
        userCreated.setUTCHours(0, 0, 0, 0);
        if (userCreated > dayMidnight) return false;

        const leaveStart = new Date(leave.startDate);
        leaveStart.setUTCHours(0, 0, 0, 0);
        const leaveEnd = new Date(leave.endDate);
        leaveEnd.setUTCHours(23, 59, 59, 999);

        return dayStart >= leaveStart && dayMidnight <= leaveEnd;
      });
      const leaveUserIds = new Set(activeLeaves.map(l => l.user?._id?.toString()));

      allEmployees.forEach(user => {
        if (!isUserActive(user)) return;
        const empId = user._id.toString();

        const userCreated = new Date(user.createdAt || user.joiningDate || Date.now());
        userCreated.setUTCHours(0, 0, 0, 0);
        if (userCreated > dayMidnight) return;

        const isPresent = presentUserIds.has(empId);
        const isOnLeave = leaveUserIds.has(empId);

        // If attendance is blocked for this user and they didn't punch in, skip
        if (!isPresent && !isOnLeave && isUserAttendanceBlocked(user, mobileConfig, user.levelRef)) {
          return;
        }

        totalExpectedAttendance++;

        if (isPresent) {
          presentCount++;
        } else if (isOnLeave) {
          onLeaveCount++;
        } else if (absentUserIds.has(empId)) {
          absentCount++;
        } else {
          const userCreated = new Date(user.createdAt);
          userCreated.setUTCHours(0, 0, 0, 0);

          let isUpcoming = false;
          const isUserHoliday = dayHolidaysList.some((h) => matchesHolidayForUser(h, user.holidayPolicyId, defaultHolidayPolicyId3));
          if (isSunday || isUserHoliday) {
            isUpcoming = true;
          } else if (userCreated.getTime() === dayStart.getTime()) {
            isUpcoming = true;
          } else if (dateStr === todayStr) {
            const isEndOfDay = istNow.hour >= 23;
            if (!isEndOfDay) {
              isUpcoming = true;
            } else if (user.shift && typeof user.shift === 'object' && user.shift.startTime && user.shift.endTime) {
              const [eH, eM] = String(user.shift.endTime).split(':').map(Number);
              const [sH, sM] = String(user.shift.startTime).split(':').map(Number);
              if (!isNaN(eH) && !isNaN(eM) && !isNaN(sH) && !isNaN(sM)) {
                let shiftEnd = createDateFromIST(istNow.year, istNow.month, istNow.date, eH, eM, 0, 0);
                if (eH < sH || (eH === sH && eM < sM)) {
                  shiftEnd = new Date(shiftEnd.getTime() + 24 * 60 * 60 * 1000);
                }
                if (now < shiftEnd) {
                  isUpcoming = true;
                }
              }
            }
          } else if (dayStart > now) {
            isUpcoming = true;
          }

          if (isUpcoming) {
            upcomingShiftCount++;
          } else {
            absentCount++;
          }
        }
      });

      tempDate.setUTCDate(tempDate.getUTCDate() + 1);
    }

    const getStatsByField = async (field, isRef = false) => {
      let groups;
      if (isRef) {
        const allShifts = await Shift.find(companyFilter);
        groups = allShifts.map(s => ({ _id: s._id, name: s.name }));
      } else {
        const distinctValues = await User.distinct(field, companyFilter);
        groups = distinctValues.map(v => ({ _id: v, name: v || 'Other' }));
      }

      return Promise.all(groups.map(async (group) => {
        const query = {
          ...companyFilter
        };
        query[field] = group._id;
        const groupEmployeesRaw = await User.find(query).populate('shift');
        const groupEmployeesMap = new Map();
        (groupEmployeesRaw || []).forEach(u => {
          if (u && u._id) groupEmployeesMap.set(u._id.toString(), u);
        });
        attendance.forEach(a => {
          if (a.user && a.user._id) {
            const matchesGroup = isRef
              ? (a.user.shift?._id || a.user.shift)?.toString() === group._id.toString()
              : (a.user[field] === group._id);
            if (matchesGroup && !groupEmployeesMap.has(a.user._id.toString())) {
              groupEmployeesMap.set(a.user._id.toString(), a.user);
            }
          }
        });
        const groupEmployees = Array.from(groupEmployeesMap.values()).filter(u => {
          const uId = u._id.toString();
          const hasAtt = attendance.some(a => a.user && (a.user._id || a.user).toString() === uId);
          if (!isUserActive(u) && !hasAtt) return false;
          if (isUserAdminRole(u) && !hasAtt) return false;
          return true;
        });
        const groupEmployeeIds = groupEmployees.map(e => e._id.toString());
        const groupAttendance = attendance.filter(a => groupEmployeeIds.includes(a.user?._id?.toString()));
        const groupLate = groupAttendance.filter(a => a.status === 'Late').length;
        const groupDeviators = groupAttendance.filter(a => a.isOutside || a.punchIn?.isOutside || a.punchOut?.isOutside).length;

        let groupExpectedAttendance = 0;
        let groupPresent = 0;
        let groupOnLeave = 0;
        let groupAbsent = 0;
        let groupUpcomingShift = 0;

        let tempDate = new Date(sDate);
        while (tempDate <= eDate) {
          const dateStr = tempDate.toISOString().split('T')[0];
          const dayName = tempDate.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
          const isSunday = (settings?.weeklyOffs || ['Sunday']).includes(dayName);
          const groupDayHolidays = holidaysByDate.get(dateStr) || [];
          const isHoliday = groupDayHolidays.length > 0;

          const dayMidnight = new Date(tempDate);
          dayMidnight.setUTCHours(23, 59, 59, 999);
          const dayStart = new Date(tempDate);
          dayStart.setUTCHours(0, 0, 0, 0);

          const dayAttendance = groupAttendance.filter(a => a.date.toISOString().split('T')[0] === dateStr);
          const presentUserIds = new Set(
            dayAttendance
              .filter(a => isStatusPresent(a.status) || !!a.punchIn?.time)
              .map(a => a.user?._id?.toString())
              .filter(Boolean)
          );
          const absentUserIds = new Set(
            dayAttendance
              .filter(a => a.status === 'Absent')
              .map(a => a.user?._id?.toString())
          );

          const activeLeaves = approvedLeaves.filter(leave => {
            if (!leave.user || !groupEmployeeIds.includes(leave.user._id.toString())) return false;
            const userCreated = new Date(leave.user.createdAt || leave.user.joiningDate || Date.now());
            userCreated.setUTCHours(0, 0, 0, 0);
            if (userCreated > dayMidnight) return false;

            const leaveStart = new Date(leave.startDate);
            leaveStart.setUTCHours(0, 0, 0, 0);
            const leaveEnd = new Date(leave.endDate);
            leaveEnd.setUTCHours(23, 59, 59, 999);

            return dayStart >= leaveStart && dayMidnight <= leaveEnd;
          });
          const leaveUserIds = new Set(activeLeaves.map(l => l.user?._id?.toString()));

          groupEmployees.forEach(emp => {
            const empId = emp._id.toString();

            const userCreated = new Date(emp.createdAt || emp.joiningDate || Date.now());
            userCreated.setUTCHours(0, 0, 0, 0);
            if (userCreated > dayMidnight) return;

            groupExpectedAttendance++;

            if (presentUserIds.has(empId)) {
              groupPresent++;
            } else if (leaveUserIds.has(empId)) {
              groupOnLeave++;
            } else if (absentUserIds.has(empId)) {
              groupAbsent++;
            } else {
              const userCreated = new Date(emp.createdAt);
              userCreated.setUTCHours(0, 0, 0, 0);

              let isUpcoming = false;
              if (isSunday || isHoliday) {
                isUpcoming = true;
              } else if (userCreated.getTime() === dayStart.getTime()) {
                isUpcoming = true;
              } else if (dateStr === todayStr) {
                const isEndOfDay = istNow.hour >= 23;
                if (!isEndOfDay) {
                  isUpcoming = true;
                } else if (emp.shift && typeof emp.shift === 'object' && emp.shift.startTime && emp.shift.endTime) {
                  const [eH, eM] = String(emp.shift.endTime).split(':').map(Number);
                  const [sH, sM] = String(emp.shift.startTime).split(':').map(Number);
                  if (!isNaN(eH) && !isNaN(eM) && !isNaN(sH) && !isNaN(sM)) {
                    let shiftEnd = createDateFromIST(istNow.year, istNow.month, istNow.date, eH, eM, 0, 0);
                    if (eH < sH || (eH === sH && eM < sM)) {
                      shiftEnd = new Date(shiftEnd.getTime() + 24 * 60 * 60 * 1000);
                    }
                    if (now < shiftEnd) {
                      isUpcoming = true;
                    }
                  }
                }
              } else if (dayStart > now) {
                isUpcoming = true;
              }

              if (isUpcoming) {
                groupUpcomingShift++;
              } else {
                groupAbsent++;
              }
            }
          });

          tempDate.setUTCDate(tempDate.getUTCDate() + 1);
        }

        return {
          name: group.name,
          total: groupExpectedAttendance,
          present: groupPresent,
          absent: Math.max(0, groupAbsent),
          onLeave: groupOnLeave,
          upcomingShift: groupUpcomingShift,
          lateComers: groupLate,
          earlyLeavers: 0,
          deviators: groupDeviators,
          avgWorkingHours: groupPresent > 0
            ? groupAttendance.reduce((acc, a) => acc + statsService.calculateWorkingHours(a), 0) / groupPresent
            : 0
        };
      }));
    };

    const departmentStats = await getStatsByField('department');
    const shiftStats = await getStatsByField('shift', true);

    res.json({
      success: true,
      data: {
        attendanceDetails: { present: presentCount, absent: absentCount, onLeave: onLeaveCount, upcomingShift: upcomingShiftCount, total: totalExpectedAttendance },
        departmentStats,
        shiftStats,
        weeklyOffs: settings?.weeklyOffs || ['Sunday']
      }
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────
// GET /api/reports/employee-reports
// ─────────────────────────────────────────────────────────────
exports.getEmployeeReports = async (req, res) => {
  try {
    const { date, startDate, endDate, search = '' } = req.query;
    let dateQuery = {};
    if (startDate && endDate) {
      const start = new Date(parseUTCDate(startDate).getTime() - 6 * 60 * 60 * 1000);
      const end = new Date(parseUTCDate(endDate).getTime() + 6 * 60 * 60 * 1000);
      dateQuery = { date: { $gte: start, $lte: end } };
    } else {
      const targetDate = date ? parseUTCDate(date) : todayUTC();
      dateQuery = { date: getSingleDateRangeQuery(targetDate) };
    }

    const attendance = await Attendance.find({ companyId: req.tenant.companyId, ...dateQuery }).populate({
      path: 'user',
      select: 'name email mobile department designation shift profileImage role roleCode departmentAdminType adminType',
      populate: { path: 'shift' }
    });

    let reportData = attendance
      .filter(a => a.user && !isCompanyAdminUser(a.user))
      .map(a => {
        const record = a.toObject();
        const hrs = statsService.calculateWorkingHours(record);
        const breakMins = statsService.calculateBreakMinutes(record);
        const resolvedStatus = statsService.resolveStatus(record, record.user);
        return {
          id: record._id, userId: record.user._id, name: record.user.name, mobile: record.user.mobile,
          profileImage: record.user.profileImage,
          department: record.user.department, designation: record.user.designation,
          role: record.user.role, roleCode: record.user.roleCode,
          shift: record.user.shift ? `${record.user.shift.name} (${record.user.shift.startTime} - ${record.user.shift.endTime})` : 'NA',
          date: record.date,
          timeIn: record.punchIn?.time,
          timeInLocation: record.punchIn?.location?.address,
          timeInSelfie: record.punchIn?.selfie,
          timeInOutside: record.punchIn?.isOutside || false,
          timeOut: record.punchOut?.time,
          timeOutLocation: record.punchOut?.location?.address,
          timeOutSelfie: record.punchOut?.selfie,
          timeOutOutside: record.punchOut?.isOutside || false,
          totalHoursWorked: hrs, status: resolvedStatus,
          breaks: record.breaks || [],
          breaksTaken: record.breaks?.length || 0,
          totalBreakTime: breakMins
        };
      })
      .filter(item => item !== null)
      // Sort by punch-in time: most recent first so latest attendees appear at the top
      .sort((a, b) => {
        const tA = a.timeIn ? new Date(a.timeIn).getTime() : 0;
        const tB = b.timeIn ? new Date(b.timeIn).getTime() : 0;
        return tB - tA;
      });

    if (search) {
      reportData = reportData.filter(item =>
        item.name.toLowerCase().includes(search.toLowerCase()) || (item.mobile || '').includes(search)
      );
    }

    const settings = await CompanySetting.findOne({ companyId: req.tenant.companyId });
    res.json({
      success: true,
      count: reportData.length,
      data: reportData,
      weeklyOffs: settings?.weeklyOffs || ['Sunday']
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────
// GET /api/reports/employee-details/:userId
// ─────────────────────────────────────────────────────────────
exports.getEmployeePersonalDetails = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const { userId } = req.params;
    if (req.tenant?.companyId) {
      const targetUser = await User.findOne({ _id: userId, $or: [{ companyId: req.tenant.companyId }, { company: req.tenant.companyId }] }).select('_id').lean();
      if (!targetUser) {
        return res.status(404).json({ success: false, message: 'Employee not found in your company.' });
      }
    }
    const result = await statsService.getEmployeeFullStats(userId, startDate, endDate);
    const { user, stats } = result;
    const recordsRaw = await Attendance.find({ user: userId, companyId: req.tenant.companyId }).sort({ date: -1 });

    const settings = await CompanySetting.findOne({ companyId: req.tenant.companyId });
    const leaves = await Leave.find({ user: userId, companyId: req.tenant.companyId, status: 'Approved' }).lean();

    const getISTDateString = (date) => {
      if (!date) return null;
      const d = new Date(date);
      if (isNaN(d.getTime())) return null;
      const istTime = new Date(d.getTime() + (5.5 * 60 * 60 * 1000));
      const year = istTime.getUTCFullYear();
      const month = String(istTime.getUTCMonth() + 1).padStart(2, '0');
      const day = String(istTime.getUTCDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    };

    const getApprovedLeaveOnDate = (dateStr) => {
      return leaves.find(l => {
        if (Array.isArray(l.revertedDateKeys) && l.revertedDateKeys.includes(dateStr)) return false;
        const start = getISTDateString(l.startDate);
        const end = getISTDateString(l.endDate);
        return dateStr >= start && dateStr <= end;
      });
    };

    const getSandwichedLeaveOnDate = (dateStr) => {
      return leaves.find(l => Array.isArray(l.sandwichedDates) && l.sandwichedDates.includes(dateStr));
    };

    const start = new Date(startDate);
    const end = new Date(endDate);
    const now = new Date();
    const todayStr = getISTDateString(now);

    const Holiday = require('../models/Holiday');
    const { getHolidayQueryForUser } = require('../services/holidayPolicyService');
    const empHolidayQuery = await getHolidayQueryForUser(req.tenant.companyId, user, {
      holiday_date: { $gte: start, $lte: end },
      status: 'active',
    });
    const holidays = await Holiday.find(empHolidayQuery).lean();

    const isHolidayOnDate = (dateStr) => {
      return holidays.some(h => getISTDateString(h.holiday_date) === dateStr);
    };

    const weeklyOffList = settings?.weeklyOffs?.length ? settings.weeklyOffs : ['Sunday'];
    const { getISTDateComponents } = require('../utils/timezone');
    const dateList = [];
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const userCreated = new Date(user.createdAt || user.joiningDate || Date.now());
      userCreated.setHours(0, 0, 0, 0);
      const checkD = new Date(d);
      checkD.setHours(0, 0, 0, 0);
      if (checkD < userCreated) continue;

      dateList.push(new Date(d));
    }

    const attendanceDetails = dateList.map(d => {
      const dateStr = getISTDateString(d);
      const dayName = getISTDateComponents(d).dayName;
      const isWeekOff = weeklyOffList.includes(dayName);
      const isSunday = dayName === 'Sunday';
      const record = recordsRaw.find(r => getISTDateString(r.date) === dateStr);

      // An unpunched 'Absent' placeholder on a holiday or weekly off is shown as Holiday / Week Off, never Absent
      const hasRealRecord = record && (
        record.punchIn?.time ||
        record.isManualOverride ||
        (record.status !== 'Absent' && !isHolidayOnDate(dateStr) && !isWeekOff)
      );

      if (hasRealRecord) {
        const recordObj = record.toObject();
        const hrs = statsService.calculateWorkingHours(recordObj);
        const dist = parseFloat((recordObj.distance || recordObj.totalDistance || 0).toFixed(2));
        const breakMins = statsService.calculateBreakMinutes(recordObj);

        let status;
        if (recordObj.isManualOverride && recordObj.status) {
          status = recordObj.status;
        } else if (isWeekOff && recordObj.punchIn?.time) {
          // Sunday / Weekly Off working status: 8+ hrs = Present (Full Day), 5-8 hrs = Half Day, <5 hrs (punched out) = Week Off
          if (hrs >= 8) {
            status = 'Present';
          } else if (hrs >= 5) {
            status = 'Half Day';
          } else if (!recordObj.punchOut?.time && dateStr === todayStr) {
            status = 'Present';
          } else {
            status = 'Week Off';
          }
        } else {
          status = statsService.resolveStatus(recordObj, user);
        }

        const leaveObj = getApprovedLeaveOnDate(dateStr);
        if (!isWeekOff && leaveObj && !recordObj.overrideLeave) {
          status = leaveObj.duration === 'Half Day' ? 'Leave(Half)' : 'Leave';
        }

        return {
          id: recordObj._id,
          date: recordObj.date,
          dayName,
          isSunday,
          isWeekOff,
          status,
          isManualOverride: Boolean(recordObj.isManualOverride),
          punchIn: recordObj.punchIn,
          punchOut: recordObj.punchOut,
          workingHours: hrs,
          totalHoursWorked: hrs,
          distance: dist,
          totalDistance: dist,
          breaks: recordObj.breaks || [],
          totalBreakTime: breakMins
        };
      } else {
        const leaveObj = getApprovedLeaveOnDate(dateStr);
        const sandwichedLeave = getSandwichedLeaveOnDate(dateStr);
        let status = 'Absent';

        if (isHolidayOnDate(dateStr)) {
          status = 'Holiday';
        } else if (isWeekOff) {
          status = sandwichedLeave ? 'Leave' : 'Week Off';
        } else if (leaveObj) {
          status = leaveObj.duration === 'Half Day' ? 'Leave(Half)' : 'Leave';
        } else {
          const isToday = dateStr === todayStr;
          const isFuture = d > now;

          if (isFuture) {
            status = 'Neutral';
          } else if (isToday) {
            let isEndOfDay = now.getHours() >= 23;
            if (user.shift && typeof user.shift === 'object' && user.shift.startTime && user.shift.endTime) {
              const [eH, eM] = String(user.shift.endTime).split(':').map(Number);
              const [sH, sM] = String(user.shift.startTime).split(':').map(Number);
              if (!isNaN(eH) && !isNaN(eM) && !isNaN(sH) && !isNaN(sM)) {
                const nowIST = new Date(now.getTime() + (5.5 * 60 * 60 * 1000));
                const year = nowIST.getUTCFullYear();
                const month = nowIST.getUTCMonth();
                const date = nowIST.getUTCDate();
                const { createDateFromIST } = require('../utils/timezone');
                let shiftEnd = createDateFromIST(year, month, date, eH, eM, 0, 0);
                if (eH < sH || (eH === sH && eM < sM)) {
                  shiftEnd = new Date(shiftEnd.getTime() + 24 * 60 * 60 * 1000);
                }
                if (now < shiftEnd) {
                  status = 'Neutral';
                }
              }
            } else if (!isEndOfDay) {
              status = 'Neutral';
            }
          }
        }

        return {
          id: `synthetic-${dateStr}`,
          date: new Date(d),
          dayName,
          isSunday,
          isWeekOff,
          status,
          punchIn: null,
          punchOut: null,
          workingHours: 0,
          totalHoursWorked: 0,
          distance: 0,
          totalDistance: 0,
          breaks: [],
          totalBreakTime: 0
        };
      }
    });

    attendanceDetails.sort((a, b) => new Date(b.date) - new Date(a.date));

    res.json({ success: true, data: { employee: user, summary: { ...stats, currentWorkingHours: result.currentWorkingHours, currentBreakMinutes: result.currentBreakMinutes, currentDistanceKm: result.currentDistanceKm }, attendanceDetails } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────
// GET /api/reports/track-details/:userId
// ─────────────────────────────────────────────────────────────
// Helper for unified track details calculation (#13 fix)
const _getTrackDetailsInternal = async (userId, query, reqUser) => {
  const { date, excludeLogs, onlyLogs, summaryOnly, page, limit, search, sortOrder } = query;
  const targetDate = date ? parseUTCDate(date) : todayUTC();
  const companyId = (reqUser?.companyId || reqUser?.company || null);
  let dailySummaryDoc = null;
  
  const { getStartOfDayIST, getEndOfDayIST, getISTDateComponents } = require('../utils/timezone');
  const istStartOfDay = targetDate ? getStartOfDayIST(targetDate) : getStartOfDayIST(new Date());
  const istEndOfDay = targetDate ? getEndOfDayIST(targetDate) : getEndOfDayIST(new Date());

  const now = new Date();
  const istNow = getISTDateComponents(now);
  const todayStr = `${istNow.year}-${String(istNow.month + 1).padStart(2, '0')}-${String(istNow.date).padStart(2, '0')}`;
  const targetDateStr = date || todayStr;
  const isToday = targetDateStr === todayStr;

  // Find attendance for the date range
  const attendanceQuery = { 
    user: userId, 
    date: { $gte: new Date(istStartOfDay.getTime() - 4 * 3600000), $lte: new Date(istEndOfDay.getTime() + 4 * 3600000) }
  };
  if (companyId) attendanceQuery.companyId = companyId;

  let attendance = await Attendance.findOne(attendanceQuery).populate({
    path: 'user',
    select: 'name department designation shift battery signalStatus mobile profileImage',
    populate: { path: 'shift', select: 'name' }
  });

  if (!attendance && companyId) {
    attendance = await Attendance.findOne({
      user: userId,
      date: { $gte: new Date(istStartOfDay.getTime() - 4 * 3600000), $lte: new Date(istEndOfDay.getTime() + 4 * 3600000) }
    }).populate({
      path: 'user',
      select: 'name department designation shift battery signalStatus mobile profileImage',
      populate: { path: 'shift', select: 'name' }
    });
  }

  const liveStatus = await LiveEmployeeStatus.findOne({ userId, ...(companyId ? { companyId } : {}) }).lean() || await LiveEmployeeStatus.findOne({ userId }).lean();

  let employeeUser = attendance?.user;
  if (!employeeUser) {
    const User = require('../models/User');
    employeeUser = await User.findById(userId).select('name department designation shift battery signalStatus mobile profileImage').populate({ path: 'shift', select: 'name' });
  }

  if (!employeeUser) {
    return { exists: false };
  }

  // If attendance not found, pre-fetch DailyRouteSummary to recover check-in times
  if (!attendance) {
    const DailyRouteSummary = require('../models/DailyRouteSummary');
    const summaryQuery = { userId, date: { $gte: istStartOfDay, $lte: istEndOfDay } };
    if (companyId) summaryQuery.companyId = companyId;
    dailySummaryDoc = await DailyRouteSummary.findOne(summaryQuery).sort({ date: -1 });
    if (!dailySummaryDoc && companyId) {
      dailySummaryDoc = await DailyRouteSummary.findOne({ userId, date: { $gte: istStartOfDay, $lte: istEndOfDay } }).sort({ date: -1 });
    }
  }

  // Work tracking window: strictly bounded between attendance punchIn and punchOut (never before punchIn or after punchOut / current time)
  let windowStart = null;
  let windowEnd = null;

  if (attendance?.punchIn?.time) {
    windowStart = new Date(attendance.punchIn.time);
  } else if (dailySummaryDoc?.firstCheckIn) {
    windowStart = new Date(dailySummaryDoc.firstCheckIn);
  }

  if (attendance?.punchOut?.time) {
    windowEnd = new Date(attendance.punchOut.time);
  } else if (dailySummaryDoc?.lastCheckOut) {
    windowEnd = new Date(dailySummaryDoc.lastCheckOut);
  } else if (isToday) {
    windowEnd = now;
  } else if (windowStart) {
    // Past day with no punchOut recorded: cap at shift end time or max 9 hours after punchIn
    let shiftEndTime = null;
    if (employeeUser?.shift?.endTime) {
      const [eH, eM] = String(employeeUser.shift.endTime).split(':').map(Number);
      if (!isNaN(eH) && !isNaN(eM)) {
        const istComps = getISTDateComponents(targetDate || new Date());
        shiftEndTime = createDateFromIST(istComps.year, istComps.month, istComps.date, eH, eM, 0, 0);
      }
    }
    windowEnd = shiftEndTime || new Date(windowStart.getTime() + 9 * 3600000);
  }

  // If no punchIn exists at all for this day, the employee was off-duty / absent; no tracking window
  if (!windowStart) {
    windowStart = istEndOfDay;
    windowEnd = istEndOfDay;
  }

  // Ensure windowEnd is never in the future if today
  if (isToday && windowEnd > now) {
    windowEnd = now;
  }

  // Fetch RawTrackingPoints strictly within the employee's active work shift window (lean + projected)
  const rawPointsQuery = {
    userId,
    timestamp: { $gte: windowStart, $lte: windowEnd }
  };
  if (companyId) rawPointsQuery.companyId = companyId;
  const rawPointFields = 'companyId userId location.coordinates rawLatitude rawLongitude snappedLatitude snappedLongitude timestamp speed accuracy status isSuspicious routeStatus provider isMock address';

  let rawPoints = await RawTrackingPoint.find(rawPointsQuery).select(rawPointFields).sort({ timestamp: 1 }).lean();
  if (rawPoints.length === 0 && companyId && windowStart < windowEnd) {
    rawPoints = await RawTrackingPoint.find({
      userId,
      timestamp: { $gte: windowStart, $lte: windowEnd }
    }).select(rawPointFields).sort({ timestamp: 1 }).lean();
  }

  // If raw points were deleted by daily cleanup, load from ultra-compact DailyRouteSummary
  if (rawPoints.length === 0) {
    if (!dailySummaryDoc) {
      const DailyRouteSummary = require('../models/DailyRouteSummary');
      const summaryQuery = { userId, date: { $gte: istStartOfDay, $lte: istEndOfDay } };
      if (companyId) summaryQuery.companyId = companyId;
      dailySummaryDoc = await DailyRouteSummary.findOne(summaryQuery).sort({ date: -1 }).lean();
      if (!dailySummaryDoc && companyId) {
        dailySummaryDoc = await DailyRouteSummary.findOne({ userId, date: { $gte: istStartOfDay, $lte: istEndOfDay } }).sort({ date: -1 }).lean();
      }
    }
    if (dailySummaryDoc && dailySummaryDoc.route && dailySummaryDoc.route.length > 0) {
      rawPoints = dailySummaryDoc.route
        .filter(pt => {
          const ptTs = new Date(pt[2]);
          return ptTs >= windowStart && ptTs <= windowEnd;
        })
        .map(pt => ({
          companyId: dailySummaryDoc.companyId,
          userId: dailySummaryDoc.userId,
          location: { type: 'Point', coordinates: [pt[0], pt[1]] },
          rawLatitude: pt[1],
          rawLongitude: pt[0],
          snappedLatitude: pt[1],
          snappedLongitude: pt[0],
          timestamp: new Date(pt[2]),
          status: 'valid',
          routeStatus: 'snapped',
          speed: 0,
          accuracy: 10,
          isMock: false,
          isOffline: false
        }));
    }
  }

  // Fallback to TrackingLog if both RawTrackingPoint and DailyRouteSummary had no route
  if (rawPoints.length === 0) {
    try {
      const { TrackingLog } = require('../models/Tracking');
      const logQuery = { userId, createdAt: { $gte: windowStart, $lte: windowEnd } };
      if (companyId) logQuery.companyId = companyId;
      let savedLogs = await TrackingLog.find(logQuery).sort({ createdAt: 1 });
      if (savedLogs.length === 0 && companyId) {
        savedLogs = await TrackingLog.find({ userId, createdAt: { $gte: windowStart, $lte: windowEnd } }).sort({ createdAt: 1 });
      }
      if (savedLogs.length > 0) {
        const recoveredPoints = [];
        for (const log of savedLogs) {
          const pathCoords = (log.snappedPath && log.snappedPath.length > 0) ? log.snappedPath : log.path;
          if (pathCoords && pathCoords.length > 0) {
            for (const coord of pathCoords) {
              recoveredPoints.push({
                companyId: log.companyId,
                userId: log.userId,
                location: { type: 'Point', coordinates: [coord[0], coord[1]] },
                rawLatitude: coord[1],
                rawLongitude: coord[0],
                snappedLatitude: coord[1],
                snappedLongitude: coord[0],
                timestamp: log.startTime || log.createdAt,
                status: 'valid',
                routeStatus: 'snapped',
                speed: log.avgSpeed || 0,
                accuracy: log.avgAccuracy || 10,
                isMock: false,
                isOffline: false
              });
            }
          }
        }
        if (recoveredPoints.length > 0) {
          rawPoints = recoveredPoints;
        }
      }
    } catch (fallbackLogErr) {
      console.warn('[Reports] Fallback to TrackingLog failed:', fallbackLogErr.message);
    }
  }

  // Anchor official punchIn check-in location at the start of rawPoints
  if (attendance?.punchIn?.time && attendance?.punchIn?.location?.latitude) {
    const pInTime = new Date(attendance.punchIn.time);
    const hasPointNearPunchIn = rawPoints.some(p => Math.abs(new Date(p.timestamp).getTime() - pInTime.getTime()) < 30000);
    if (!hasPointNearPunchIn) {
      rawPoints.unshift({
        companyId: companyId || employeeUser.companyId,
        userId,
        location: { type: 'Point', coordinates: [attendance.punchIn.location.longitude, attendance.punchIn.location.latitude] },
        rawLatitude: attendance.punchIn.location.latitude,
        rawLongitude: attendance.punchIn.location.longitude,
        snappedLatitude: attendance.punchIn.location.latitude,
        snappedLongitude: attendance.punchIn.location.longitude,
        timestamp: pInTime,
        status: 'valid',
        routeStatus: 'raw',
        speed: 0,
        accuracy: 10,
        isMock: false,
        isOffline: false,
        address: attendance.punchIn.location.address || 'Punch In Location'
      });
    }
  }

  // Anchor official punchOut check-out location at the end of rawPoints
  if (attendance?.punchOut?.time && attendance?.punchOut?.location?.latitude) {
    const pOutTime = new Date(attendance.punchOut.time);
    const hasPointNearPunchOut = rawPoints.some(p => Math.abs(new Date(p.timestamp).getTime() - pOutTime.getTime()) < 30000);
    if (!hasPointNearPunchOut) {
      rawPoints.push({
        companyId: companyId || employeeUser.companyId,
        userId,
        location: { type: 'Point', coordinates: [attendance.punchOut.location.longitude, attendance.punchOut.location.latitude] },
        rawLatitude: attendance.punchOut.location.latitude,
        rawLongitude: attendance.punchOut.location.longitude,
        snappedLatitude: attendance.punchOut.location.latitude,
        snappedLongitude: attendance.punchOut.location.longitude,
        timestamp: pOutTime,
        status: 'valid',
        routeStatus: 'raw',
        speed: 0,
        accuracy: 10,
        isMock: false,
        isOffline: false,
        address: attendance.punchOut.location.address || 'Punch Out Location'
      });
    }
  }

  // Strictly filter rawPoints to stay strictly within the work window [windowStart, windowEnd]
  rawPoints = rawPoints.filter(p => {
    const ts = new Date(p.timestamp).getTime();
    return ts >= windowStart.getTime() && ts <= windowEnd.getTime();
  });

  // Ensure strict chronological ordering
  rawPoints.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  // Resolve geofences and filter out any points inside geofence
  const geofenceService = require('../services/geofenceService');
  const geofenceList = await geofenceService.resolveUserGeofences(userId, companyId);

  const allRawPoints = [...rawPoints];

  // Filter raw points to strictly OUTSIDE geofence for route lines and distance
  const outsideRawPoints = rawPoints.filter(p => {
    const lat = p.snappedLatitude || p.rawLatitude || (p.location?.coordinates ? p.location.coordinates[1] : null);
    const lng = p.snappedLongitude || p.rawLongitude || (p.location?.coordinates ? p.location.coordinates[0] : null);
    if (lat == null || lng == null) return false;
    const check = geofenceService.checkPointGeofence(lat, lng, geofenceList);
    return !check.isInside;
  });

  if (!attendance && allRawPoints.length === 0 && !liveStatus && !employeeUser) {
    return { exists: false };
  }

  // Filter out triangular rebound spikes from outside raw points for route (fallback to allRawPoints if employee was inside/around workplace)
  const gpsFilter = require('../services/gpsFilterService');
  const pointsForRoute = outsideRawPoints.length >= 2 ? outsideRawPoints : (allRawPoints.length >= 2 ? allRawPoints : outsideRawPoints);
  const cleanRawPoints = gpsFilter.filterSpikes(pointsForRoute);
  const cleanTimestamps = new Set(cleanRawPoints.map(p => new Date(p.timestamp).getTime()));

  // Map allRawPoints to the structure expected by logs
  let allLogs = allRawPoints.map(p => {
    const isSpike = !cleanTimestamps.has(new Date(p.timestamp).getTime());
    const isSuspicious = p.status === 'suspicious' || p.isSuspicious === true || isSpike;
    const rawLat = p.rawLatitude || p.location?.coordinates?.[1];
    const rawLng = p.rawLongitude || p.location?.coordinates?.[0];
    const isStationary = p.speed != null && p.speed < 0.5;
    const finalLat = (isSuspicious || isStationary) ? rawLat : (p.snappedLatitude || rawLat);
    const finalLng = (isSuspicious || isStationary) ? rawLng : (p.snappedLongitude || rawLng);
    return {
      time: p.timestamp,
      latitude: finalLat,
      longitude: finalLng,
      rawLatitude: rawLat,
      rawLongitude: rawLng,
      address: p.address,
      isSuspicious,
      isOffline: p.status === 'offline',
      accuracy: p.accuracy,
      speed: p.speed,
      heading: p.heading,
      distanceFromPrevious: 0,
      totalDistanceTillNow: 0
    };
  });

  // If no raw points were captured but punch-in exists, seed with punch-in/out
  if (allLogs.length === 0 && attendance?.punchIn?.location?.latitude) {
    allLogs.push({
      time: attendance.punchIn.time || istStartOfDay,
      latitude: attendance.punchIn.location.latitude,
      longitude: attendance.punchIn.location.longitude,
      rawLatitude: attendance.punchIn.location.latitude,
      rawLongitude: attendance.punchIn.location.longitude,
      address: attendance.punchIn.location.address || 'Punch In Location',
      isSuspicious: false,
      isOffline: false,
      accuracy: 10,
      speed: 0,
      heading: 0,
      distanceFromPrevious: 0,
      totalDistanceTillNow: 0
    });

    if (attendance?.punchOut?.location?.latitude) {
      allLogs.push({
        time: attendance.punchOut.time || istEndOfDay,
        latitude: attendance.punchOut.location.latitude,
        longitude: attendance.punchOut.location.longitude,
        rawLatitude: attendance.punchOut.location.latitude,
        rawLongitude: attendance.punchOut.location.longitude,
        address: attendance.punchOut.location.address || 'Punch Out Location',
        isSuspicious: false,
        isOffline: false,
        accuracy: 10,
        speed: 0,
        heading: 0,
        distanceFromPrevious: 0,
        totalDistanceTillNow: 0
      });
    }
  }

  // Calculate distance accumulators for logs (excluding suspicious/spike points and stationary GPS jitter)
  const geoService = require('../services/geoTrackingService');
  let accumulatedDistance = 0;
  let lastAnchorLog = null;
  for (let i = 0; i < allLogs.length; i++) {
    const curr = allLogs[i];
    if (curr.isSuspicious) {
      curr.distanceFromPrevious = 0;
      curr.totalDistanceTillNow = parseFloat(accumulatedDistance.toFixed(3));
      continue;
    }
    const currLat = curr.rawLatitude || curr.latitude;
    const currLng = curr.rawLongitude || curr.longitude;

    if (!lastAnchorLog) {
      curr.distanceFromPrevious = 0;
      curr.totalDistanceTillNow = 0;
      lastAnchorLog = { ...curr, anchorLat: currLat, anchorLng: currLng };
    } else {
      const dist = geoService.calculateDistance(lastAnchorLog.anchorLat, lastAnchorLog.anchorLng, currLat, currLng);
      const distMeters = dist * 1000;
      // Filter out stationary GPS drift (< 15 meters or speed < 0.5 km/h)
      const isMoving = (curr.speed != null && curr.speed > 0.5) || distMeters >= 15;
      if (isMoving && distMeters >= 15) {
        curr.distanceFromPrevious = parseFloat(distMeters.toFixed(1));
        accumulatedDistance += dist;
        lastAnchorLog = { ...curr, anchorLat: currLat, anchorLng: currLng };
      } else {
        curr.distanceFromPrevious = 0;
      }
      curr.totalDistanceTillNow = parseFloat(accumulatedDistance.toFixed(3));
    }
  }

  if (onlyLogs === 'true') {
    const pageNum = parseInt(page) || 1;
    const limitNum = limit ? parseInt(limit) : (page ? 10 : 1000);
    const searchStr = (search || '').toLowerCase();
    const order = (sortOrder || 'asc').toLowerCase();

    // Ensure allLogs is strictly chronological before grouping
    allLogs.sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());

    // 5-minute grouping aligned to IST (+5:30) so buckets align cleanly to standard clock minutes (:00, :05, :10, :15...)
    const grouped = [];
    const minuteMap = new Set();
    const IST_OFFSET_MS = 5.5 * 3600 * 1000;

    for (const log of allLogs) {
      const istTime = new Date(new Date(log.time).getTime() + IST_OFFSET_MS);
      const minutes = istTime.getUTCMinutes();
      const roundedMinutes = Math.floor(minutes / 5) * 5;
      const minuteKey = `${istTime.getUTCFullYear()}-${istTime.getUTCMonth()}-${istTime.getUTCDate()} ${istTime.getUTCHours()}:${roundedMinutes}`;

      if (!minuteMap.has(minuteKey)) {
        grouped.push({ ...log });
        minuteMap.add(minuteKey);
      }
    }

    // Ensure grouped points are strictly sorted ascending by time
    grouped.sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());

    // Recalculate row-to-row interval distance on the grouped 5-minute intervals
    for (let i = 0; i < grouped.length; i++) {
      if (i === 0) {
        grouped[i].distanceFromPrevious = 0;
      } else {
        const intervalDist = geoService.calculateDistance(
          grouped[i - 1].latitude,
          grouped[i - 1].longitude,
          grouped[i].latitude,
          grouped[i].longitude
        ) * 1000;
        grouped[i].distanceFromPrevious = intervalDist >= 15 ? parseFloat(intervalDist.toFixed(1)) : 0;
      }
    }

    // Sort order: default 'asc' (chronological: morning -> evening), or 'desc' (latest first)
    let orderedLogs = order === 'desc' ? [...grouped].reverse() : [...grouped];

    // Filter by search string
    let filtered = orderedLogs;
    if (searchStr) {
      const resolvedGrouped = await resolveMissingAddressesForSlice(orderedLogs, allLogs);
      filtered = resolvedGrouped.filter(log =>
        (log.address || '').toLowerCase().includes(searchStr)
      );
    }

    const totalCount = filtered.length;
    const startIndex = (pageNum - 1) * limitNum;
    const endIndex = pageNum * limitNum;
    const slice = filtered.slice(startIndex, endIndex);

    const resolvedSlice = searchStr ? slice : await resolveMissingAddressesForSlice(slice, allLogs);

    return {
      exists: true,
      onlyLogs: true,
      logs: resolvedSlice,
      pagination: {
        total: totalCount,
        page: pageNum,
        limit: limitNum,
        pages: Math.ceil(totalCount / limitNum) || 1
      }
    };
  }

  // Shared Stops/Speed calculation from clean points
  const enterpriseTracking = require('../services/enterpriseTrackingService');
  const speedStats = enterpriseTracking.calculateStopsAndSpeed(cleanRawPoints.length > 0 ? cleanRawPoints : rawPoints);
  const avgSpeed = speedStats.avgSpeedKmh;
  const maxSpeed = speedStats.maxSpeedKmh;
  const stops = speedStats.stops;

  const provider = rawPoints.find(p => p.provider && p.provider !== 'none')?.provider || 'none';

  let rawPath = outsideRawPoints.map(p => {
    const isSpike = !cleanTimestamps.has(new Date(p.timestamp).getTime());
    const isSuspicious = p.status === 'suspicious' || p.isSuspicious === true || isSpike;
    return {
      latitude: p.rawLatitude || p.location?.coordinates?.[1],
      longitude: p.rawLongitude || p.location?.coordinates?.[0],
      rawLatitude: p.rawLatitude || p.location?.coordinates?.[1],
      rawLongitude: p.rawLongitude || p.location?.coordinates?.[0],
      snappedLatitude: isSuspicious ? null : (p.snappedLatitude || null),
      snappedLongitude: isSuspicious ? null : (p.snappedLongitude || null),
      timestamp: p.timestamp,
      accuracy: p.accuracy,
      speed: p.speed,
      status: isSuspicious ? 'suspicious' : (p.status || 'valid'),
      isSuspicious,
      routeStatus: p.routeStatus || 'raw',
      provider: p.provider || 'none',
      isMock: p.isMock,
      address: p.address
    };
  });

  // Build clean snappedRoute (exclusively non-suspicious, clean tracking points)
  let snappedRoute = cleanRawPoints
    .map(p => ({
      latitude: p.snappedLatitude || p.rawLatitude || (p.location?.coordinates ? p.location.coordinates[1] : null),
      longitude: p.snappedLongitude || p.rawLongitude || (p.location?.coordinates ? p.location.coordinates[0] : null),
      rawLatitude: p.rawLatitude || (p.location?.coordinates ? p.location.coordinates[1] : null),
      rawLongitude: p.rawLongitude || (p.location?.coordinates ? p.location.coordinates[0] : null),
      snappedLatitude: p.snappedLatitude || null,
      snappedLongitude: p.snappedLongitude || null,
      timestamp: p.timestamp,
      status: p.status || 'valid',
      speed: p.speed,
      accuracy: p.accuracy
    }))
    .filter(p => p.latitude !== undefined && p.longitude !== undefined && p.latitude !== null && p.longitude !== null && p.status !== 'suspicious');

  // ONLY reconstruct road geometry when the caller actually needs the map (skip on summaryOnly table header loads)
  const routeReconstructService = require('../services/routeReconstructionService');
  let roadGeometry = [];
  let reconstructionSuccess = true;

  if (summaryOnly !== 'true' && cleanRawPoints.length >= 2) {
    const pointsToReconstruct = (snappedRoute.length >= 2 ? snappedRoute : cleanRawPoints).map(p => ({
      latitude: p.snappedLatitude || p.latitude || p.rawLatitude || (p.location?.coordinates ? p.location.coordinates[1] : p.lat),
      longitude: p.snappedLongitude || p.longitude || p.rawLongitude || (p.location?.coordinates ? p.location.coordinates[0] : p.lng),
      timestamp: p.timestamp
    })).filter(p => p.latitude != null && p.longitude != null && !isNaN(p.latitude) && !isNaN(p.longitude));

    if (pointsToReconstruct.length > 1) {
      try {
        const reconstruction = await routeReconstructService.reconstructRoute(pointsToReconstruct);
        roadGeometry = reconstruction.geometry && reconstruction.geometry.length >= 2 ? reconstruction.geometry : pointsToReconstruct.map(p => ({
          latitude: p.latitude,
          longitude: p.longitude
        }));
        reconstructionSuccess = reconstruction.success;
      } catch (reconErr) {
        console.error('[Reports] Route reconstruction failed in track details internal:', reconErr.message);
        roadGeometry = pointsToReconstruct.map(p => ({
          latitude: p.latitude || p.lat,
          longitude: p.longitude || p.lng
        }));
        reconstructionSuccess = true;
      }
    }
  }

  // Fast lastKnownLocation from liveStatus or allLogs
  let lastKnownLocation = null;
  if (liveStatus?.lastLocation?.coordinates) {
    const liveLat = liveStatus.lastLocation.coordinates[1];
    const liveLng = liveStatus.lastLocation.coordinates[0];
    lastKnownLocation = {
      time: liveStatus.lastSeen || liveStatus.lastUpdate || new Date(),
      latitude: liveLat,
      longitude: liveLng,
      address: (!isInvalidAddressString(liveStatus.lastAddress))
        ? liveStatus.lastAddress
        : (allLogs.length > 0 && !isInvalidAddressString(allLogs[allLogs.length - 1].address)
            ? allLogs[allLogs.length - 1].address
            : null),
      speed: liveStatus.currentSpeed || 0,
      accuracy: liveStatus.accuracy || 10
    };
    if (!lastKnownLocation.address && liveLat && liveLng) {
      try {
        const { reverseGeocodeLatLng } = require('../utils/googleMaps');
        lastKnownLocation.address = await reverseGeocodeLatLng(liveLat, liveLng);
      } catch (e) {
        lastKnownLocation.address = employeeUser?.workingPlace?.name || 'Live Location';
      }
    }
  } else if (allLogs.length > 0) {
    const absoluteLastLog = allLogs[allLogs.length - 1];
    
    let addr = null;
    if (absoluteLastLog.address && !isInvalidAddressString(absoluteLastLog.address)) {
      addr = absoluteLastLog.address;
    } else {
      for (let i = allLogs.length - 2; i >= 0; i--) {
        const log = allLogs[i];
        if (log.address && !isInvalidAddressString(log.address)) {
          addr = log.address;
          break;
        }
      }
    }

    if (!addr || isInvalidAddressString(addr)) {
      try {
        const { reverseGeocodeLatLng } = require('../utils/googleMaps');
        addr = await reverseGeocodeLatLng(absoluteLastLog.latitude, absoluteLastLog.longitude);
      } catch (e) {
        addr = employeeUser?.workingPlace?.name || 'Last Known Location';
      }
    }

    lastKnownLocation = {
      time: absoluteLastLog.time,
      latitude: absoluteLastLog.latitude,
      longitude: absoluteLastLog.longitude,
      address: addr,
      speed: absoluteLastLog.speed,
      accuracy: absoluteLastLog.accuracy
    };
  } else if (attendance?.punchOut?.location?.latitude) {
    lastKnownLocation = attendance.punchOut.location;
  } else if (attendance?.punchIn?.location?.latitude) {
    lastKnownLocation = attendance.punchIn.location;
  }

  let employeeOffice = null;
  const mongoose = require('mongoose');
  if (mongoose.connection.readyState === 1) {
    try {
      const Location = require('../models/Location');
      const User = require('../models/User');
      const userObj = await User.findById(userId).populate('workingPlace');
      const userCompId = userObj?.companyId || userObj?.company || null;
      const locScope = userCompId ? { companyId: userCompId } : {};
      employeeOffice = userObj?.workingPlace
        || (await Location.findOne({ ...locScope, name: 'Office Main' }))
        || (await Location.findOne(locScope).sort({ createdAt: 1 }));
    } catch (dbErr) {
      console.error('[Reports] Failed to fetch employee office details:', dbErr.message);
    }
  }



  let finalTotalDistance = 0;
  if (outsideRawPoints && outsideRawPoints.length >= 2) {
    finalTotalDistance = accumulatedDistance;
  } else if (!outsideRawPoints || outsideRawPoints.length === 0) {
    // If employee stayed within geofence all day (0 outside points), total distance is strictly 0
    finalTotalDistance = (dailySummaryDoc?.totalDistance && dailySummaryDoc.totalDistance > 0 && dailySummaryDoc.route?.length >= 2)
      ? dailySummaryDoc.totalDistance
      : 0;
  } else {
    finalTotalDistance = accumulatedDistance;
  }

  // If raw points were purged by cleanup, use pre-calculated dailySummary totalDistance
  if ((!rawPoints || rawPoints.length < 2) && dailySummaryDoc?.totalDistance && dailySummaryDoc.totalDistance > finalTotalDistance) {
    finalTotalDistance = dailySummaryDoc.totalDistance;
  }

  finalTotalDistance = parseFloat(Number(finalTotalDistance).toFixed(2));

  // Resolved working hours: use attendance, fallback to dailySummaryDoc
  const resolvedWorkingHours = attendance
    ? statsService.calculateWorkingHours(attendance)
    : (dailySummaryDoc?.workingHours || 0);

  // Resolved punchIn/punchOut: use attendance, fallback to dailySummaryDoc checkIn/checkOut
  const resolvedPunchIn = attendance?.punchIn || (dailySummaryDoc?.firstCheckIn ? {
    time: dailySummaryDoc.firstCheckIn,
    location: rawPoints[0] ? {
      latitude: rawPoints[0].rawLatitude || rawPoints[0].snappedLatitude,
      longitude: rawPoints[0].rawLongitude || rawPoints[0].snappedLongitude,
      address: rawPoints[0].address || 'First Recorded Location'
    } : null
  } : null);

  const resolvedPunchOut = attendance?.punchOut || (dailySummaryDoc?.lastCheckOut ? {
    time: dailySummaryDoc.lastCheckOut,
    location: rawPoints[rawPoints.length - 1] ? {
      latitude: rawPoints[rawPoints.length - 1].rawLatitude || rawPoints[rawPoints.length - 1].snappedLatitude,
      longitude: rawPoints[rawPoints.length - 1].rawLongitude || rawPoints[rawPoints.length - 1].snappedLongitude,
      address: rawPoints[rawPoints.length - 1].address || 'Last Recorded Location'
    } : null
  } : null);

  // Resolved lastKnownLocation: fallback to last point of dailySummary if attendance was null
  let resolvedLastKnownLocation = lastKnownLocation;
  if (!resolvedLastKnownLocation && dailySummaryDoc?.lastCheckOut && rawPoints.length > 0) {
    const lastPt = rawPoints[rawPoints.length - 1];
    const ptLat = lastPt.snappedLatitude || lastPt.rawLatitude;
    const ptLng = lastPt.snappedLongitude || lastPt.rawLongitude;
    let ptAddr = lastPt.address;
    if (isInvalidAddressString(ptAddr) && ptLat && ptLng) {
      try {
        const { reverseGeocodeLatLng } = require('../utils/googleMaps');
        ptAddr = await reverseGeocodeLatLng(ptLat, ptLng);
      } catch (e) {
        ptAddr = employeeUser?.workingPlace?.name || 'Last Recorded Location';
      }
    }
    resolvedLastKnownLocation = {
      time: dailySummaryDoc.lastCheckOut,
      latitude: ptLat,
      longitude: ptLng,
      address: ptAddr || 'Last Recorded Location',
      speed: 0,
      accuracy: 10
    };
  }

  return {
    exists: true,
    onlyLogs: false,
    employee: employeeUser,
    office: employeeOffice,
    summary: {
      totalDistance: finalTotalDistance,
      workingHours: resolvedWorkingHours,
      lastKnownLocation: resolvedLastKnownLocation,
      avgSpeed: isToday ? avgSpeed : 0,
      maxSpeed: isToday ? maxSpeed : 0,
      stops: isToday ? stops : (attendance?.stops || stops || 0),
      provider,
      currentStatus: isToday ? (liveStatus?.currentStatus || (attendance?.punchOut?.time ? 'offline' : (attendance?.punchIn?.time ? 'online' : 'offline'))) : 'offline',
      signalQuality: isToday ? (liveStatus?.signalQuality || 'strong') : 'strong',
      batteryLevel: isToday ? (liveStatus?.batteryLevel || null) : null,
      liveLocation: isToday ? (liveStatus?.lastLocation?.coordinates ? {
        latitude: liveStatus.lastLocation.coordinates[1],
        longitude: liveStatus.lastLocation.coordinates[0]
      } : (resolvedLastKnownLocation ? {
        latitude: resolvedLastKnownLocation.latitude,
        longitude: resolvedLastKnownLocation.longitude
      } : null)) : null
    },
    logs: excludeLogs === 'true' ? [] : resolveMissingAddresses(allLogs),
    rawPath: summaryOnly === 'true' ? [] : rawPath,
    snappedRoute: summaryOnly === 'true' ? [] : snappedRoute,
    roadGeometry: summaryOnly === 'true' ? [] : roadGeometry,
    reconstructionSuccess,
    punchIn: resolvedPunchIn,
    punchOut: resolvedPunchOut
  };
};

// GET /api/reports/track-details/:userId
exports.getEmployeeTrackDetails = async (req, res) => {
  try {
    if (req.tenant?.companyId) {
      const targetUser = await User.findOne({ _id: req.params.userId, $or: [{ companyId: req.tenant.companyId }, { company: req.tenant.companyId }] }).select('_id').lean();
      if (!targetUser) {
        return res.status(404).json({ success: false, message: 'Employee not found in your company.' });
      }
    }
    const result = await _getTrackDetailsInternal(req.params.userId, req.query, req.user);
    if (!result || !result.exists) {
      return res.json({ success: true, data: { exists: false, message: 'No tracking data' } });
    }
    if (result.onlyLogs) {
      return res.json({
        success: true,
        data: {
          exists: true,
          logs: result.logs,
          pagination: result.pagination
        }
      });
    }
    return res.json({
      success: true,
      data: result
    });
  } catch (err) {
    console.error('[Reports] Error in getEmployeeTrackDetails:', err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/reports/track-details-me
exports.getEmployeeTrackDetailsMe = async (req, res) => {
  try {
    const result = await _getTrackDetailsInternal(req.user.id, req.query, req.user);
    if (!result.exists) {
      return res.json({ success: true, data: { exists: false, message: 'No tracking data' } });
    }
    if (result.onlyLogs) {
      return res.json({
        success: true,
        data: {
          exists: true,
          logs: result.logs,
          pagination: result.pagination
        }
      });
    }
    return res.json({
      success: true,
      data: result
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────
// GET /api/reports/trips/:tripId — Route Playback
// ─────────────────────────────────────────────────────────────
exports.getTripDetails = async (req, res) => {
  try {
    const { tripId } = req.params;

    // Get all raw tracking points for this trip
    const rawPoints = await RawTrackingPoint.find({
      tripId,
      ...((req.user?.companyId || req.user?.company) ? { companyId: req.user.companyId || req.user.company } : {})
    }).sort('timestamp');

    if (!rawPoints || rawPoints.length === 0) {
      return res.json({ success: true, data: { exists: false, message: 'No trip data found' } });
    }

    const firstPoint = rawPoints[0];
    const lastPoint = rawPoints[rawPoints.length - 1];

    // Eliminate triangular rebound spikes and suspicious points
    const gpsFilter = require('../services/gpsFilterService');
    const filteredPoints = gpsFilter.filterSpikes(rawPoints.filter(p => p.status !== 'suspicious' && !p.isSuspicious));
    const cleanedPoints = filteredPoints.length > 0 ? filteredPoints : rawPoints;

    // Build routes
    const rawRoute = cleanedPoints.map(p => ({
      latitude: p.rawLatitude || p.location.coordinates[1],
      longitude: p.rawLongitude || p.location.coordinates[0],
      timestamp: p.timestamp,
      speed: p.speed,
      accuracy: p.accuracy,
      status: p.status
    }));

    const snappedRoute = cleanedPoints
      .map(p => ({
        latitude: p.snappedLatitude || p.rawLatitude || p.location.coordinates[1],
        longitude: p.snappedLongitude || p.rawLongitude || p.location.coordinates[0],
        timestamp: p.timestamp,
        speed: p.speed
      }))
      .filter(p => p.latitude !== undefined && p.longitude !== undefined && p.latitude !== null && p.longitude !== null);

    // Calculate statistics
    const geoService = require('../services/geoTrackingService');
    const routeForDistance = snappedRoute.length >= 2 ? snappedRoute : rawRoute;
    const totalDistance = geoService.calculateTotalDistance(routeForDistance);

    const durationMs = new Date(lastPoint.timestamp) - new Date(firstPoint.timestamp);
    const durationMinutes = Math.round(durationMs / 60000);
    const hours = Math.floor(durationMinutes / 60);
    const minutes = durationMinutes % 60;

    const speeds = rawPoints.map(p => p.speed || 0).filter(s => s > 0);
    const avgSpeed = speeds.length > 0 ? speeds.reduce((a, b) => a + b, 0) / speeds.length : 0;
    const maxSpeed = speeds.length > 0 ? Math.max(...speeds) : 0;

    // Count stops (speed < 1 km/h for more than 2 minutes)
    let stops = 0;
    let idleStart = null;
    for (const point of rawPoints) {
      const speedKmh = (point.speed || 0) * 3.6;
      if (speedKmh < 1) {
        if (!idleStart) idleStart = new Date(point.timestamp);
      } else {
        if (idleStart) {
          const idleDuration = (new Date(point.timestamp) - idleStart) / 60000;
          if (idleDuration >= 2) stops++;
          idleStart = null;
        }
      }
    }

    const provider = rawPoints.find(p => p.provider && p.provider !== 'none')?.provider || 'none';

    const routeReconstructService = require('../services/routeReconstructionService');
    let roadGeometry = [];
    let reconstructionSuccess = true;
    const pointsToReconstruct = snappedRoute.length >= 2 ? snappedRoute : rawRoute;
    if (pointsToReconstruct && pointsToReconstruct.length >= 2) {
      try {
        const reconstruction = await routeReconstructService.reconstructRoute(pointsToReconstruct);
        roadGeometry = reconstruction.geometry || [];
        reconstructionSuccess = reconstruction.success;
      } catch (reconErr) {
        console.error('[Reports] Route reconstruction failed in trip details:', reconErr.message);
        roadGeometry = pointsToReconstruct.map(p => ({
          latitude: p.latitude || p.lat,
          longitude: p.longitude || p.lng
        }));
        reconstructionSuccess = false;
      }
    }

    res.json({
      success: true,
      data: {
        exists: true,
        tripId,
        startTime: firstPoint.timestamp,
        endTime: lastPoint.timestamp,
        startLocation: {
          latitude: firstPoint.rawLatitude || firstPoint.location.coordinates[1],
          longitude: firstPoint.rawLongitude || firstPoint.location.coordinates[0],
          address: firstPoint.address
        },
        endLocation: {
          latitude: lastPoint.rawLatitude || lastPoint.location.coordinates[1],
          longitude: lastPoint.rawLongitude || lastPoint.location.coordinates[0],
          address: lastPoint.address
        },
        rawRoute,
        snappedRoute,
        roadGeometry,
        reconstructionSuccess,
        totalDistance: parseFloat(totalDistance.toFixed(3)),
        duration: `${hours}h ${minutes}m`,
        durationMinutes,
        avgSpeed: parseFloat((avgSpeed * 3.6).toFixed(1)), // km/h
        maxSpeed: parseFloat((maxSpeed * 3.6).toFixed(1)), // km/h
        stops,
        totalPoints: rawPoints.length,
        snappedPoints: snappedRoute.length,
        provider
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────
// Single-Day Daily Staff Attendance Summary (JSON + Excel)
// GET /api/reports/daily-summary?date=YYYY-MM-DD
// GET /api/reports/daily-summary/export?date=YYYY-MM-DD
// ─────────────────────────────────────────────────────────────
const formatISTDateKey = (dateObj) => {
  const ist = getISTDateComponents(new Date(dateObj));
  return `${ist.year}-${String(ist.month + 1).padStart(2, '0')}-${String(ist.date).padStart(2, '0')}`;
};

const formatDisplayReportDate = (utcDate) => {
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const d = utcDate.getUTCDate();
  const m = months[utcDate.getUTCMonth()];
  const y = utcDate.getUTCFullYear();
  return `${d} ${m} ${y}`;
};

const buildDailySummaryData = async (companyId, rawDateStr) => {
  const Company = require('../models/Company');
  const Holiday = require('../models/Holiday');
  const LeaveType = require('../models/LeaveType');
  const { resolveDefaultPolicyId, matchesHolidayForUser } = require('../services/holidayPolicyService');

  const targetDate = rawDateStr ? (parseUTCDate(rawDateStr) || todayUTC()) : todayUTC();
  const prevDate = new Date(targetDate.getTime() - 24 * 60 * 60 * 1000);

  const y = targetDate.getUTCFullYear();
  const m = targetDate.getUTCMonth();
  const d = targetDate.getUTCDate();
  const targetDateKey = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const prevDateKey = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}-${String(prevDate.getUTCDate()).padStart(2, '0')}`;
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const targetDayName = dayNames[targetDate.getUTCDay()];

  const targetDayStartIST = createDateFromIST(y, m, d, 0, 0, 0, 0);
  const targetDayEndIST = createDateFromIST(y, m, d, 23, 59, 59, 999);

  const companyFilter = companyId ? { companyId } : {};

  const [
    companyDoc,
    companySetting,
    allUsersRaw,
    dayAttendances,
    prevDayAttendances,
    overlappingLeaves,
    leaveTypes,
    activeHolidays,
    defaultHolidayPolicyId,
  ] = await Promise.all([
    companyId ? Company.findById(companyId).select('name companyName legalName').lean() : Promise.resolve(null),
    CompanySetting.findOne(companyFilter).select('weeklyOffs').lean(),
    User.find(companyFilter).populate('shift').lean(),
    Attendance.find({ ...companyFilter, date: getSingleDateRangeQuery(targetDate) }).lean(),
    Attendance.find({ ...companyFilter, date: getSingleDateRangeQuery(prevDate) }).lean(),
    Leave.find({
      ...companyFilter,
      status: 'Approved',
      startDate: { $lte: targetDayEndIST },
      endDate: { $gte: targetDayStartIST },
    }).lean(),
    LeaveType.find(companyFilter).select('_id name code isPaid').lean(),
    Holiday.find({
      ...companyFilter,
      status: 'active',
      holiday_date: { $gte: targetDayStartIST, $lte: targetDayEndIST },
    }).select('holiday_date holidayPolicyId').lean(),
    companyId ? resolveDefaultPolicyId(companyId) : Promise.resolve(null),
  ]);

  const weeklyOffs = Array.isArray(companySetting?.weeklyOffs) && companySetting.weeklyOffs.length > 0
    ? companySetting.weeklyOffs
    : ['Sunday'];
  const isWeeklyOff = weeklyOffs.includes(targetDayName);

  const leaveTypeById = new Map();
  const leaveTypeByName = new Map();
  for (const lt of leaveTypes || []) {
    if (lt._id) leaveTypeById.set(String(lt._id), lt);
    if (lt.name) leaveTypeByName.set(String(lt.name).trim().toLowerCase(), lt);
    if (lt.code) leaveTypeByName.set(String(lt.code).trim().toLowerCase(), lt);
  }

  // Active non-admin employees eligible for attendance
  const employees = (allUsersRaw || [])
    .filter((u) => u && !isCompanyAdminUser(u) && isUserActive(u) && !isUserAttendanceBlocked(u))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  const employeeById = new Map(employees.map((u) => [String(u._id), u]));

  // Map today's attendance per user (strictly matching targetDateKey in IST; prefer record with punchIn.time)
  const attByUser = new Map();
  for (const att of dayAttendances || []) {
    if (att.date && formatISTDateKey(att.date) !== targetDateKey) continue;
    const uid = att.user ? String(att.user) : null;
    if (!uid || !employeeById.has(uid)) continue;
    const prev = attByUser.get(uid);
    if (!prev || (!prev.punchIn?.time && att.punchIn?.time)) {
      attByUser.set(uid, att);
    }
  }

  // Map approved leaves covering targetDateKey per user (excluding reverted dates)
  const leavesByUser = new Map();
  for (const lv of overlappingLeaves || []) {
    const uid = lv.user ? String(lv.user) : null;
    if (!uid || !employeeById.has(uid)) continue;
    if (Array.isArray(lv.revertedDateKeys) && lv.revertedDateKeys.includes(targetDateKey)) continue;
    const startKey = formatISTDateKey(lv.startDate);
    const endKey = formatISTDateKey(lv.endDate || lv.startDate);
    if (targetDateKey < startKey || targetDateKey > endKey) continue;
    if (!leavesByUser.has(uid)) leavesByUser.set(uid, []);
    leavesByUser.get(uid).push(lv);
  }

  const isLeaveUnpaid = (lv) => {
    if (lv.isPaid === false) return true;
    if (lv.isPaid === true) return false;
    const ltDoc = (lv.leaveTypeRef && leaveTypeById.get(String(lv.leaveTypeRef)))
      || (lv.leaveType && leaveTypeByName.get(String(lv.leaveType).trim().toLowerCase()));
    if (ltDoc && typeof ltDoc.isPaid === 'boolean') return !ltDoc.isPaid;
    return /unpaid|lwp|loss\s*of\s*pay|without\s*pay/i.test(String(lv.leaveType || ''));
  };

  const buckets = {
    casualLeaves: new Map(),
    unpaidLeaves: new Map(),
    leaveWithoutApproval: new Map(),
    latemarks: new Map(),
    outOfFencedArea: new Map(),
    halfDayTaken: new Map(),
    notLogoutPrevDay: new Map(),
  };

  const addToBucket = (bucket, user) => {
    const uid = String(user._id);
    if (!bucket.has(uid)) {
      bucket.set(uid, String(user.name || user.fullName || 'Unknown').trim());
    }
  };

  for (const emp of employees) {
    const uid = String(emp._id);
    const att = attByUser.get(uid) || null;
    const empLeaves = leavesByUser.get(uid) || [];
    const hasPunchedIn = Boolean(att?.punchIn?.time);

    const hasHolidayForEmp = (activeHolidays || []).some((h) =>
      matchesHolidayForUser(h, emp, defaultHolidayPolicyId)
    );

    const fullDayLeave = empLeaves.find((lv) => lv.duration !== 'Half Day') || null;
    const halfDayLeave = empLeaves.find((lv) => lv.duration === 'Half Day') || null;

    if (halfDayLeave) {
      addToBucket(buckets.halfDayTaken, emp);
    }

    if (hasPunchedIn) {
      const resolvedStatus = statsService.resolveStatus(att, emp);
      if (resolvedStatus === 'Late' || att.isLate === true) {
        addToBucket(buckets.latemarks, emp);
      }
      if (att.punchIn?.isOutside === true) {
        addToBucket(buckets.outOfFencedArea, emp);
      }
      if (
        resolvedStatus === 'Half Day' ||
        resolvedStatus === 'Leave(Half)' ||
        att.isHalfDay === true
      ) {
        addToBucket(buckets.halfDayTaken, emp);
      }
    } else if (fullDayLeave) {
      if (isLeaveUnpaid(fullDayLeave)) {
        addToBucket(buckets.unpaidLeaves, emp);
      } else {
        addToBucket(buckets.casualLeaves, emp);
      }
    } else if (!halfDayLeave && !isWeeklyOff && !hasHolidayForEmp) {
      // No punch-in (status is Absent or Neutral) and no approved leave -> Leave without approval
      const rawStatus = att?.status || 'Neutral';
      if (rawStatus !== 'Holiday' && rawStatus !== 'Week Off') {
        addToBucket(buckets.leaveWithoutApproval, emp);
      }
    }
  }

  // Previous day non-logged-out employees (strictly matching prevDateKey in IST)
  for (const prevAtt of prevDayAttendances || []) {
    if (prevAtt.date && formatISTDateKey(prevAtt.date) !== prevDateKey) continue;
    const uid = prevAtt.user ? String(prevAtt.user) : null;
    if (!uid || !employeeById.has(uid)) continue;
    if (!prevAtt.punchIn?.time) continue;
    const didNotLogout =
      !prevAtt.punchOut?.time ||
      prevAtt.isAutoPunchOut === true ||
      prevAtt.punchOut?.isAutoPunchOut === true;
    if (didNotLogout) {
      addToBucket(buckets.notLogoutPrevDay, employeeById.get(uid));
    }
  }

  const rawCompanyName = (companyDoc?.legalName || companyDoc?.companyName || companyDoc?.name || 'TRUCODE CODING SYSTEMS LIMITED').trim().toUpperCase();
  const titleLine = rawCompanyName.endsWith(String(y)) ? rawCompanyName : `${rawCompanyName} ${y}`;

  const toRow = (label, map) => {
    const names = Array.from(map.values()).sort((a, b) => a.localeCompare(b));
    return {
      particulars: label,
      count: names.length,
      names,
      details: names.join(', '),
    };
  };

  const rows = [
    toRow('Casual Leaves', buckets.casualLeaves),
    toRow('Unpaid Leaves', buckets.unpaidLeaves),
    toRow('Leave without approval', buckets.leaveWithoutApproval),
    toRow('Latemarks', buckets.latemarks),
    toRow('Out of Fenced Area', buckets.outOfFencedArea),
    toRow('Half day taken', buckets.halfDayTaken),
    toRow('Not Logout (Previous Day)', buckets.notLogoutPrevDay),
  ];

  return {
    titleLine,
    reportLabel: 'Daily Staff Attendance Report:',
    dateKey: targetDateKey,
    displayDate: formatDisplayReportDate(targetDate),
    footerText: 'Regards - HR Department.',
    rows,
  };
};

exports.getDailySummaryReport = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId || req.user?.companyId || req.user?.company || null;
    const summary = await buildDailySummaryData(companyId, req.query.date);
    res.status(200).json({ success: true, data: summary });
  } catch (err) {
    console.error('[Reports] getDailySummaryReport error:', err.message);
    res.status(500).json({ success: false, message: err.message || 'Failed to generate daily summary report' });
  }
};

exports.exportDailySummaryExcel = async (req, res) => {
  try {
    const ExcelJS = require('exceljs');
    const companyId = req.tenant?.companyId || req.user?.companyId || req.user?.company || null;
    const summary = await buildDailySummaryData(companyId, req.query.date);

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'HR Department';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Daily Attendance Report', {
      views: [{ showGridLines: true }],
    });

    sheet.columns = [
      { key: 'particulars', width: 32 },
      { key: 'count', width: 13 },
      { key: 'details', width: 58 },
    ];

    const thinBorder = {
      top: { style: 'thin', color: { argb: 'FF000000' } },
      left: { style: 'thin', color: { argb: 'FF000000' } },
      bottom: { style: 'thin', color: { argb: 'FF000000' } },
      right: { style: 'thin', color: { argb: 'FF000000' } },
    };

    // Row 1: Company Title Banner (Light Sky Blue #BDD7EE, merged A1:C1)
    sheet.mergeCells('A1:C1');
    const r1 = sheet.getRow(1);
    r1.height = 26;
    const c1 = sheet.getCell('A1');
    c1.value = summary.titleLine;
    c1.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FF000000' } };
    c1.alignment = { vertical: 'middle', horizontal: 'left' };
    ['A1', 'B1', 'C1'].forEach((addr) => {
      const cell = sheet.getCell(addr);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBDD7EE' } };
      cell.border = thinBorder;
    });

    // Row 2: Daily Staff Attendance Report: | Date (Royal Blue #0070C0)
    sheet.mergeCells('A2:B2');
    const r2 = sheet.getRow(2);
    r2.height = 24;
    sheet.getCell('A2').value = summary.reportLabel;
    sheet.getCell('C2').value = summary.displayDate;
    ['A2', 'B2', 'C2'].forEach((addr) => {
      const cell = sheet.getCell(addr);
      cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0070C0' } };
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
      cell.border = thinBorder;
    });

    // Row 3: Table Headers (Particulars | Count | Details)
    const r3 = sheet.getRow(3);
    r3.height = 22;
    sheet.getCell('A3').value = 'Particulars';
    sheet.getCell('B3').value = 'Count';
    sheet.getCell('C3').value = 'Details';
    ['A3', 'B3', 'C3'].forEach((addr) => {
      const cell = sheet.getCell(addr);
      cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
      cell.alignment = { vertical: 'middle', horizontal: addr === 'B3' ? 'center' : 'left' };
      cell.border = thinBorder;
    });

    // Data Rows (exact 7 rows; excludes Without Dresscode & Present But Not Marked Attendance)
    summary.rows.forEach((item, idx) => {
      const rowNum = 4 + idx;
      const row = sheet.getRow(rowNum);
      const cellA = sheet.getCell(`A${rowNum}`);
      const cellB = sheet.getCell(`B${rowNum}`);
      const cellC = sheet.getCell(`C${rowNum}`);

      cellA.value = item.particulars;
      cellB.value = item.count > 0 ? item.count : '';
      cellC.value = item.details || '';

      cellA.font = { name: 'Calibri', size: 11, color: { argb: 'FF000000' } };
      cellB.font = { name: 'Calibri', size: 11, color: { argb: 'FF000000' } };
      cellC.font = { name: 'Calibri', size: 11, color: { argb: 'FF000000' } };

      cellA.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
      cellB.alignment = { vertical: 'middle', horizontal: 'center' };
      cellC.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };

      [cellA, cellB, cellC].forEach((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
        cell.border = thinBorder;
      });

      const estimatedLines = item.details ? Math.ceil(item.details.length / 48) : 1;
      row.height = Math.max(42, estimatedLines * 18 + 14);
    });

    // Footer Row (Light Sky Blue #BDD7EE, merged A..C)
    const footerRowNum = 4 + summary.rows.length;
    sheet.mergeCells(`A${footerRowNum}:C${footerRowNum}`);
    const rFooter = sheet.getRow(footerRowNum);
    rFooter.height = 24;
    sheet.getCell(`A${footerRowNum}`).value = summary.footerText;
    [`A${footerRowNum}`, `B${footerRowNum}`, `C${footerRowNum}`].forEach((addr) => {
      const cell = sheet.getCell(addr);
      cell.font = { name: 'Calibri', size: 11, color: { argb: 'FF000000' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBDD7EE' } };
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
      cell.border = thinBorder;
    });

    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Daily_Staff_Attendance_Report_${summary.dateKey}.xlsx"`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    console.error('[Reports] exportDailySummaryExcel error:', err.message);
    res.status(500).json({ success: false, message: err.message || 'Failed to export daily summary Excel' });
  }
};

// Export helper functions for testing purposes
exports.resolveMissingAddresses = resolveMissingAddresses;
exports.resolveMissingAddressesForSlice = resolveMissingAddressesForSlice;
