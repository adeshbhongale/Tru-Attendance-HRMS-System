const Attendance = require('../models/Attendance');
const User = require('../models/User');
const Location = require('../models/Location');
const Leave = require('../models/Leave');
const { getISTDateComponents, createDateFromIST, getStartOfDayIST, getEndOfDayIST, matchShift } = require('../utils/timezone');
// SINGLE SOURCE OF TRUTH — all calculations via canonical service
const statsService = require('../services/employeeStatsService');
const geoService = require('../services/geoTrackingService');
const Shift = require('../models/Shift');
const { calculateDistance } = require('../utils/geofence');
const { uploadToCloudinary } = require('../config/cloudinary');
const { getGoogleRoadDistance, resolveOutstationDistanceMeters } = require('../utils/googleMaps');
const enterpriseTracking = require('../services/enterpriseTrackingService');
const CompanySetting = require('../models/CompanySetting');
const Holiday = require('../models/Holiday');
const rbac = require('../middleware/rbac');
const { RawTrackingPoint, LiveEmployeeStatus } = require('../models/Tracking');
const { reverseGeocodeAsync } = require('../services/enterpriseTrackingService');
const MobileAppConfig = require('../models/MobileAppConfig');
const { isUserActive, isUserAttendanceBlocked, isUserTrackingBlocked, isCompanyAdminUser, COMPANY_ADMIN_ROLES, COMPANY_ADMIN_ROLE_CODES } = require('../utils/accessControlHelper');

// @desc    Track location batch
// @route   POST /api/attendance/track-batch
// @access  Private
exports.trackBatch = async (req, res, next) => {
  try {
    const { userId, batch } = req.body;
    const io = req.app.get('io');

    const mongoose = require('mongoose');
    let targetUserId = req.user?.id || req.user?._id;
    if (userId && mongoose.Types.ObjectId.isValid(userId) && req.user?.scope === 'GLOBAL') {
      targetUserId = userId;
    }

    const companyId = req.tenant?.companyId || req.companyId || req.user?.companyId || req.user?.company || null;
    const result = await enterpriseTracking.processTrackingBatch(targetUserId, batch, io, companyId);
    res.status(200).json(result);
  } catch (err) {
    console.error('[TrackBatch] Error processing batch:', err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// Resolve effective punch timestamp: for verified same-IST-day offline syncs, preserve original punch action time
const resolveEffectivePunchTime = (offlineCapturedAt, isOfflineSync, serverNow) => {
  if (!isOfflineSync || !offlineCapturedAt) {
    return { effectiveTime: serverNow, usedOfflineTime: false };
  }
  const parsed = new Date(offlineCapturedAt);
  if (isNaN(parsed.getTime())) {
    return { effectiveTime: serverNow, usedOfflineTime: false };
  }
  const maxAllowedFutureMs = serverNow.getTime() + 2 * 60 * 1000;
  if (parsed.getTime() > maxAllowedFutureMs) {
    return { effectiveTime: serverNow, usedOfflineTime: false };
  }
  const capturedDayStart = getStartOfDayIST(parsed);
  const serverDayStart = getStartOfDayIST(serverNow);
  if (capturedDayStart.getTime() !== serverDayStart.getTime()) {
    return { effectiveTime: serverNow, usedOfflineTime: false };
  }
  const clamped = parsed.getTime() > serverNow.getTime() ? serverNow : parsed;
  return { effectiveTime: clamped, usedOfflineTime: true };
};

// @desc    Punch In
// @route   POST /api/attendance/punch-in
// @access  Private
exports.punchIn = async (req, res, next) => {
  try {
    const { latitude, longitude, address, selfie, clientEventId, offlineCapturedAt, isOfflineSync } = req.body;
    const userId = req.user.id;
    const cleanClientEventId = clientEventId ? String(clientEventId).trim().slice(0, 120) : null;

    // Idempotency guard for offline attendance retries
    if (cleanClientEventId) {
      const existingByEvent = await Attendance.findOne({
        companyId: req.tenant.companyId,
        user: userId,
        punchInClientEventId: cleanClientEventId,
      }).lean();
      if (existingByEvent) {
        return res.status(200).json({
          success: true,
          alreadySynced: true,
          message: 'Punch-in already synced',
          data: existingByEvent,
        });
      }
    }

    // Auto-close any unclosed prior day attendance sessions before starting today's session
    try {
      const autoPunchOutService = require('../services/autoPunchOutService');
      await autoPunchOutService.closePriorDayAttendances(userId, req.tenant?.companyId);
    } catch (e) {
      console.error('Auto-closure check in punchIn failed:', e.message);
    }

    const serverNow = new Date();
    const { effectiveTime: now, usedOfflineTime } = resolveEffectivePunchTime(offlineCapturedAt, Boolean(isOfflineSync), serverNow);

    // Parallelize time-consuming operations: DB Queries (Selfie upload moved to background)
    const [officeMain, user, settings, allLocations] = await Promise.all([
      Location.findOne({ companyId: req.tenant.companyId, name: 'Office Main' }).then(loc => loc || Location.findOne({ companyId: req.tenant.companyId })),
      User.findById(userId).populate('shift').populate('workingPlace'),
      CompanySetting.findOne({ companyId: req.tenant.companyId }),
      Location.find({ companyId: req.tenant.companyId, geofenceEnabled: { $ne: false } })
    ]);

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    let targetDate = getStartOfDayIST(now);
    let matchedShift = null;

    if (user.shift) {
      const matchResult = matchShift(now, user.shift, (now - new Date(user.createdAt)) < (48 * 60 * 60 * 1000));
      if (matchResult.matched) {
        matchedShift = matchResult;
        targetDate = matchResult.date;
      } else if (matchResult.closestFutureShift) {
        // Allow employee to punch in at any time on a new day for their upcoming shift
        matchedShift = {
          shiftStart: matchResult.closestFutureShift,
          shiftEnd: matchResult.closestFutureShiftEnd || new Date(matchResult.closestFutureShift.getTime() + (8 * 60 * 60 * 1000)),
          date: getStartOfDayIST(matchResult.closestFutureShift)
        };
        targetDate = matchedShift.date;
      } else {
        targetDate = getStartOfDayIST(now);
      }
    }

    // ── Week Offs / Holidays: punch-in is allowed; holiday work is recorded normally ──
    const targetIST = getISTDateComponents(targetDate);
    const dayName = targetIST.dayName;

    let existingAttendance = await Attendance.findOne({
      companyId: req.tenant.companyId,
      user: userId,
      date: targetDate
    });

    if (existingAttendance) {
      // If it's an 'Absent' placeholder, we allow overwriting it with a real punch-in
      if ((existingAttendance.status === 'Absent' || existingAttendance.status === 'Holiday') && !existingAttendance.punchIn?.time) {
        await Attendance.deleteOne({ _id: existingAttendance._id });
        existingAttendance = null;
      } else if (!existingAttendance.punchOut?.time) {
        return res.status(400).json({ success: false, message: 'You already have an active session. Please punch out first.' });
      } else {
        return res.status(400).json({ success: false, message: 'You have already completed your attendance for today.' });
      }
    }

    // Multi-location geofence evaluation:
    // Check assigned workingPlace first, or ANY valid active company working place
    let matchedOffice = (user?.workingPlace && user.workingPlace.geofenceEnabled !== false) ? user.workingPlace : officeMain;
    let minDistance = matchedOffice && matchedOffice.geofenceEnabled !== false
      ? calculateDistance(latitude, longitude, matchedOffice.latitude, matchedOffice.longitude)
      : Infinity;
    let isInsideAnyLocation = Boolean(matchedOffice && matchedOffice.geofenceEnabled !== false && minDistance <= (matchedOffice.radius || 200));

    if (!isInsideAnyLocation && allLocations && allLocations.length > 0) {
      for (const loc of allLocations) {
        const d = calculateDistance(latitude, longitude, loc.latitude, loc.longitude);
        if (d <= (loc.radius || 200)) {
          isInsideAnyLocation = true;
          matchedOffice = loc;
          minDistance = d;
          break;
        } else if (d < minDistance) {
          minDistance = d;
          matchedOffice = loc;
        }
      }
    }

    const isManagementExempt = rbac.isManagementNoAttendanceRestriction(user);
    const isOutside = isManagementExempt ? false : !isInsideAnyLocation;

    let isLate = false;
    let lateTime = 0;
    let isHalfDay = false;
    let status = 'Present';

    // Check if user has an approved leave for targetDate:
    // - Full Day / Multiple Days approved leave -> auto-revert leave & restore balance so status is decided by shift
    // - Half Day approved leave -> keep halfDaySession for shift resolution
    const Leave = require('../models/Leave');
    const targetDayStart = getStartOfDayIST(new Date(targetDate));
    const targetDayEnd = getEndOfDayIST(new Date(targetDate));
    const targetKeyParts = getISTDateComponents(new Date(targetDate));
    const targetDateKey = `${targetKeyParts.year}-${String(targetKeyParts.month + 1).padStart(2, '0')}-${String(targetKeyParts.date).padStart(2, '0')}`;

    const approvedFullLeaves = await Leave.find({
      companyId: req.tenant.companyId,
      user: userId,
      status: 'Approved',
      duration: { $ne: 'Half Day' },
      startDate: { $lte: targetDayEnd },
      endDate: { $gte: targetDayStart }
    });

    let revertedLeaveCount = 0;
    if (approvedFullLeaves.length > 0) {
      const approvalService = require('../services/leave/approvalService');
      const ledgerService = require('../services/leave/ledgerService');
      let totalRestoredDays = 0;

      for (const lv of approvedFullLeaves) {
        const alreadyReverted = Array.isArray(lv.revertedDateKeys) && lv.revertedDateKeys.includes(targetDateKey);
        if (alreadyReverted) continue;

        const lvStartP = getISTDateComponents(new Date(lv.startDate));
        const lvEndP = getISTDateComponents(new Date(lv.endDate || lv.startDate));
        const lvStartKey = `${lvStartP.year}-${String(lvStartP.month + 1).padStart(2, '0')}-${String(lvStartP.date).padStart(2, '0')}`;
        const lvEndKey = `${lvEndP.year}-${String(lvEndP.month + 1).padStart(2, '0')}-${String(lvEndP.date).padStart(2, '0')}`;
        const isSingleDayLeave = lv.duration === 'Full Day' || lvStartKey === lvEndKey;

        if (isSingleDayLeave) {
          await approvalService.recordTransition(lv, 'Cancelled', req.tenant.companyId).catch(() => {});
          const restored = Number(lv.durationDays) > 0 ? Number(lv.durationDays) : 1;
          totalRestoredDays += restored;
          lv.status = 'Cancelled';
          lv.revertedDateKeys = [...(lv.revertedDateKeys || []), targetDateKey];
          lv.adminNote = `${lv.adminNote ? `${lv.adminNote} | ` : ''}Auto-reverted: Employee punched in on approved leave day (${targetDateKey})`;
          await lv.save();
          revertedLeaveCount += 1;
        } else {
          const prevDays = Number(lv.durationDays) > 0 ? Number(lv.durationDays) : 1;
          const restored = Math.min(1, prevDays);
          totalRestoredDays += restored;
          if (lv.ledgerPosted && lv.periodKey && lv.leaveTypeRef && restored > 0) {
            await ledgerService.postEntry({
              companyId: req.tenant.companyId,
              userId: lv.user,
              leaveTypeRef: lv.leaveTypeRef,
              periodKey: lv.periodKey,
              entryType: ledgerService.CANCEL,
              quantity: +restored,
              sourceRef: lv._id,
              note: `Auto-reverted leave day (${targetDateKey}): employee punched in`,
            }).catch(() => {});
          }
          lv.revertedDateKeys = [...(lv.revertedDateKeys || []), targetDateKey];
          lv.durationDays = Math.max(0, prevDays - restored);
          if (lv.durationDays <= 0) {
            lv.status = 'Cancelled';
          }
          lv.adminNote = `${lv.adminNote ? `${lv.adminNote} | ` : ''}Day ${targetDateKey} reverted: employee punched in`;
          await lv.save();
          revertedLeaveCount += 1;
        }
      }

      if (totalRestoredDays > 0) {
        user.leaveBalance = (user.leaveBalance || 0) + totalRestoredDays;
        await User.updateOne({ _id: userId }, { $inc: { leaveBalance: totalRestoredDays } }).catch(() => {});
      }
    }

    const halfDayLeave = await Leave.findOne({
      companyId: req.tenant.companyId,
      user: userId,
      status: 'Approved',
      duration: 'Half Day',
      startDate: { $lte: targetDayEnd },
      endDate: { $gte: targetDayStart }
    }).lean();

    let halfDaySession = null;
    if (halfDayLeave) {
      halfDaySession = halfDayLeave.session || (halfDayLeave.startTime && halfDayLeave.startTime >= '13:00' ? 'Session 2' : 'Session 1');
    }

    const tempAttendance = {
      date: targetDate,
      punchIn: { time: now },
      status: 'Present',
      shiftInfo: user.shift,
      halfDaySession
    };

    status = statsService.resolveStatus(tempAttendance, user);
    isHalfDay = status === 'Half Day';
    isLate = status === 'Late';
    lateTime = isLate ? statsService.calculateLateTime({ date: targetDate, punchIn: { time: now }, halfDaySession }, user.shift) : 0;

    // Dynamic Outstation Evaluation (Super Admin configurable threshold, default 150 km)
    const outstationService = require('../services/outstationService');
    const outstationCfg = await outstationService.getCompanyOutstationConfig(req.tenant.companyId);
    const assignedWorkplace = user?.workingPlace || officeMain;
    const outstationDistMeters = (assignedWorkplace && assignedWorkplace.latitude != null && assignedWorkplace.longitude != null)
      ? await resolveOutstationDistanceMeters(latitude, longitude, assignedWorkplace.latitude, assignedWorkplace.longitude)
      : minDistance;

    // Check proximity to the employee's ASSIGNED workplace directly (independent of isManagementExempt
    // or other company branch geofences, so AVP/MANAGEMENT and multi-branch outstation travel work accurately).
    const assignedWorkplaceStraightDistM = (assignedWorkplace && assignedWorkplace.latitude != null && assignedWorkplace.longitude != null)
      ? outstationService.haversineMeters(latitude, longitude, assignedWorkplace.latitude, assignedWorkplace.longitude)
      : Infinity;
    const isInsideAssignedWorkplace = Boolean(
      assignedWorkplace
      && assignedWorkplace.latitude != null
      && assignedWorkplace.longitude != null
      && assignedWorkplaceStraightDistM <= (Number(assignedWorkplace.radius) || 200)
    );

    let isOutstation = false;
    let outstationDistanceKm = 0;
    let outstationDetectedAt = null;
    let outstationAutoClosed = false;

    if (isInsideAssignedWorkplace) {
      // Punched in INSIDE assigned workplace -> automatically close any active Outstation session
      const closeRes = await outstationService.closeActiveOutstation({
        companyId: req.tenant.companyId,
        userId,
        reason: 'WORKPLACE_PUNCH_IN',
        timestamp: now,
        io: req.app.get('io'),
        userName: user.name,
        config: outstationCfg,
      }).catch(() => ({ closed: false }));
      outstationAutoClosed = Boolean(closeRes?.closed);
    } else if (Number.isFinite(outstationDistMeters) && outstationDistMeters >= outstationCfg.distanceThresholdMeters) {
      // Beyond actual Outstation Distance (default 150 km) -> automatically activate Outstation session
      const actRes = await outstationService.activateOutstationIfNeeded({
        companyId: req.tenant.companyId,
        userId,
        distanceMeters: outstationDistMeters,
        timestamp: now,
        source: 'PUNCH_IN',
        config: outstationCfg,
      }).catch(() => ({ isOutstation: true, session: null }));
      isOutstation = true;
      outstationDistanceKm = Math.round(outstationDistMeters / 1000);
      outstationDetectedAt = actRes?.session?.startedAt || now;
    } else {
      // Below actual Outstation Distance (including Request Distance range 50–149 km):
      // do NOT auto-activate (requires Reporting Manager approval via Outstation Request).
      // Preserve any already-approved ACTIVE session.
      const activeSession = await outstationService.getActiveSession(req.tenant.companyId, userId).catch(() => null);
      if (activeSession) {
        isOutstation = true;
        const liveDistKm = Number.isFinite(outstationDistMeters) ? Math.round(outstationDistMeters / 1000) : 0;
        outstationDistanceKm = Math.max(liveDistKm, activeSession.maxDistanceKm || activeSession.startDistanceKm || 0);
        outstationDetectedAt = activeSession.startedAt || now;
      }
    }

    const attendance = await Attendance.create({
      companyId: req.tenant.companyId,
      user: userId,
      date: targetDate,
      punchIn: {
        time: now,
        location: { latitude, longitude, address },
        selfie: (selfie && typeof selfie === 'string' && selfie.startsWith('http')) ? selfie : null,
        isOutside: isOutside
      },
      status,
      isLate,
      lateTime,
      isHalfDay,
      overrideLeave: revertedLeaveCount > 0,
      halfDaySession,
      isOutside,
      isOutstation,
      wasOutstation: isOutstation,
      outstationDistanceKm,
      outstationDetectedAt,
      punchInClientEventId: cleanClientEventId,
      syncedFromOffline: Boolean(isOfflineSync && usedOfflineTime),
      offlineCapturedAt: usedOfflineTime ? now : null,
      offlineSyncedAt: usedOfflineTime ? serverNow : null,
      shiftInfo: user.shift ? {
        name: user.shift.name,
        startTime: user.shift.startTime,
        endTime: user.shift.endTime,
        requiredHours: user.shift.workingHours,
        gracePeriod: user.shift.gracePeriod,
        halfDayAfter: user.shift.halfDayAfter,
        firstSession: user.shift.firstSession,
        secondSession: user.shift.secondSession
      } : undefined
    });

    const resData = attendance.toObject();
    if (resData.punchIn?.selfie && resData.punchIn.selfie.startsWith('data:')) {
      resData.punchIn.selfie = 'uploading';
    }

    res.status(201).json({
      success: true,
      message: 'Punched in successfully',
      data: resData,
      outstationAutoClosed,
    });

    // Asynchronous Cloudinary upload in background (zero delay for client)
    if (selfie && selfie !== 'skipped' && selfie !== 'pending_background_upload' && !selfie.startsWith('http') && !selfie.startsWith('file://') && !selfie.startsWith('content://')) {
      setImmediate(async () => {
        try {
          const selfieData = await uploadToCloudinary(selfie, 'hrms/attendance/selfies');
          if (selfieData?.url) {
            await Attendance.updateOne(
              { _id: attendance._id },
              { $set: { 'punchIn.selfie': selfieData.url } }
            );
            console.log(`[Attendance] Background punch-in selfie uploaded for user ${userId}:`, selfieData.url);
          }
        } catch (uploadErr) {
          console.error('[Attendance] Background punch-in selfie upload error:', uploadErr.message);
        }
      });
    }

    // Hook in automated notifications
    try {
      const autoNotif = require('../services/autoNotificationService');
      const io = req.app.get('io');
      if (attendance.isLate || attendance.status === 'Late') {
        autoNotif.triggerLateArrival(userId, attendance.lateTime, io);
      }
      // Socket.IO Outstation Alert Broadcast (0 DB calls)
      if (io) {
        const outAlert = {
          userId: user._id,
          name: user.name,
          isOutstation,
          distanceKm: outstationDistanceKm,
          timestamp: now
        };
        if (req.tenant?.companyId) {
          io.to(`company:${req.tenant.companyId}:admin`).emit('employeeOutstationAlert', outAlert);
        }
      }

      // Sync LiveStatus Outstation state in DB AND in RAM Cache (so flush never overwrites it)
      try {
        const { LiveEmployeeStatus } = require('../models/Tracking');
        if (LiveEmployeeStatus && req.tenant?.companyId) {
          LiveEmployeeStatus.findOneAndUpdate(
            { companyId: req.tenant.companyId, userId: user._id },
            {
              $set: {
                isOutstation,
                outstationDistanceKm,
                isOutside,
                lastLocation: { type: 'Point', coordinates: [Number(longitude), Number(latitude)] },
                lastRawLocation: { type: 'Point', coordinates: [Number(longitude), Number(latitude)] },
                lastAddress: address || matchedOffice?.name || null,
                lastUpdate: now,
                totalDistanceToday: 0,
                stops: 0,
                movementState: isOutside ? 'Idle' : 'Inside Office'
              }
            }
          ).catch(() => { });
        }
        const trackingCache = require('../services/trackingCache');
        if (trackingCache?.liveStatus && req.tenant?.companyId) {
          trackingCache.liveStatus.update(user._id.toString(), req.tenant.companyId.toString(), {
            isOutstation,
            outstationDistanceKm,
            isOutside,
            lastLocation: { type: 'Point', coordinates: [Number(longitude), Number(latitude)] },
            lastRawLocation: { type: 'Point', coordinates: [Number(longitude), Number(latitude)] },
            lastAddress: address || matchedOffice?.name || null,
            lastUpdate: now,
            totalDistanceToday: 0,
            stops: 0,
            _hasFirstLocationToday: false,
            movementState: isOutside ? 'Idle' : 'Inside Office',
          }).catch(() => { });
        }
      } catch (_) { }
    } catch (e) {
      console.error('Punch in notification hook failed:', e);
    }
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

exports.punchOut = async (req, res, next) => {
  try {
    const { latitude, longitude, address, selfie, earlyPunchOutReason, clientEventId, offlineCapturedAt, isOfflineSync } = req.body;
    const userId = req.user.id;
    const cleanClientEventId = clientEventId ? String(clientEventId).trim().slice(0, 120) : null;

    if (cleanClientEventId) {
      const existingOutByEvent = await Attendance.findOne({
        companyId: req.tenant.companyId,
        user: userId,
        punchOutClientEventId: cleanClientEventId,
      }).lean();
      if (existingOutByEvent) {
        return res.status(200).json({
          success: true,
          alreadySynced: true,
          message: 'Punch-out already synced',
          data: existingOutByEvent,
        });
      }
    }

    // Parallelize DB lookups (Selfie upload moved to background)
    const [attendance, officeMain, user, allLocations] = await Promise.all([
      Attendance.findOne({
        companyId: req.tenant.companyId,
        user: userId,
        "punchOut.time": { $exists: false }
      }).sort('-date'),
      Location.findOne({ companyId: req.tenant.companyId, name: 'Office Main' }).then(loc => loc || Location.findOne({ companyId: req.tenant.companyId })),
      User.findById(userId).populate('shift').populate('workingPlace'),
      Location.find({ companyId: req.tenant.companyId, geofenceEnabled: { $ne: false } })
    ]);

    if (!attendance) {
      return res.status(400).json({ success: false, message: 'No active punch-in session found' });
    }

    let matchedOffice = (user?.workingPlace && user.workingPlace.geofenceEnabled !== false) ? user.workingPlace : officeMain;
    let minDistance = matchedOffice && matchedOffice.geofenceEnabled !== false
      ? calculateDistance(latitude, longitude, matchedOffice.latitude, matchedOffice.longitude)
      : Infinity;
    let isInsideAnyLocation = Boolean(matchedOffice && matchedOffice.geofenceEnabled !== false && minDistance <= (matchedOffice.radius || 200));

    if (!isInsideAnyLocation && allLocations && allLocations.length > 0) {
      for (const loc of allLocations) {
        const d = calculateDistance(latitude, longitude, loc.latitude, loc.longitude);
        if (d <= (loc.radius || 200)) {
          isInsideAnyLocation = true;
          matchedOffice = loc;
          minDistance = d;
          break;
        } else if (d < minDistance) {
          minDistance = d;
          matchedOffice = loc;
        }
      }
    }

    const outOutside = !isInsideAnyLocation;

    const serverNow = new Date();
    const { effectiveTime: resolvedOutTime, usedOfflineTime: usedOfflineOutTime } = resolveEffectivePunchTime(
      offlineCapturedAt,
      Boolean(isOfflineSync),
      serverNow
    );
    const punchInMs = attendance.punchIn?.time ? new Date(attendance.punchIn.time).getTime() : 0;
    const punchOutTime = usedOfflineOutTime && resolvedOutTime.getTime() >= punchInMs
      ? resolvedOutTime
      : serverNow;
    attendance.punchOut = {
      time: punchOutTime,
      location: { latitude, longitude, address },
      selfie: (selfie && typeof selfie === 'string' && selfie.startsWith('http')) ? selfie : null,
      isOutside: outOutside
    };
    if (cleanClientEventId) {
      attendance.punchOutClientEventId = cleanClientEventId;
    }
    if (usedOfflineOutTime && resolvedOutTime.getTime() >= punchInMs) {
      attendance.punchOutSyncedFromOffline = true;
      attendance.punchOutOfflineCapturedAt = punchOutTime;
      attendance.punchOutOfflineSyncedAt = serverNow;
    }

    attendance.isOutside = attendance.isOutside || outOutside;

    if (!attendance.halfDaySession) {
      const Leave = require('../models/Leave');
      const recDate = attendance.date || new Date();
      const targetDayStart = getStartOfDayIST(new Date(recDate));
      const targetDayEnd = getEndOfDayIST(new Date(recDate));
      const halfDayLeave = await Leave.findOne({
        companyId: req.tenant.companyId,
        user: userId,
        status: 'Approved',
        duration: 'Half Day',
        startDate: { $lte: targetDayEnd },
        endDate: { $gte: targetDayStart }
      }).lean();
      if (halfDayLeave) {
        attendance.halfDaySession = halfDayLeave.session || (halfDayLeave.startTime && halfDayLeave.startTime >= '13:00' ? 'Session 2' : 'Session 1');
      }
    }

    // Detect whether attendance date is a Sunday (IST) or an active Holiday for this employee
    const recDate = attendance.date || punchOutTime;
    const recIST = getISTDateComponents(new Date(recDate));
    const isSundayPunchOut = recIST.dayName === 'Sunday';
    let matchedHoliday = null;
    try {
      const holidayPolicyService = require('../services/holidayPolicyService');
      const recDayStart = getStartOfDayIST(new Date(recDate));
      const recDayEnd = getEndOfDayIST(new Date(recDate));
      const holidayQuery = await holidayPolicyService.getHolidayQueryForUser(
        req.tenant.companyId,
        user,
        { status: 'active', holiday_date: { $gte: recDayStart, $lte: recDayEnd } }
      );
      matchedHoliday = await Holiday.findOne(holidayQuery).select('holiday_name holiday_date').lean();
    } catch (holErr) {
      console.error('[Attendance] Holiday lookup in punchOut failed:', holErr.message);
    }
    const isSundayOrHoliday = isSundayPunchOut || Boolean(matchedHoliday);

    // Check if employee is punching out early (before shift working end time)
    // On Sundays & Holidays: do NOT ask for an early leaving request
    const shiftWindow = statsService.getShiftWindow(attendance, user);
    const isEarlyPunchOut = !isSundayOrHoliday && Boolean(shiftWindow?.end && punchOutTime < shiftWindow.end);
    const rawManagerId = user?.reportsTo || user?.approver || null;
    const reportingManagerId = (rawManagerId && String(rawManagerId) !== String(userId)) ? rawManagerId : null;
    const cleanEarlyReason = String(earlyPunchOutReason || '').trim().slice(0, 500);

    if (isEarlyPunchOut && reportingManagerId) {
      if (cleanEarlyReason.length < 3) {
        return res.status(422).json({
          success: false,
          requireEarlyReason: true,
          shiftEndTime: shiftWindow.end,
          shiftEndLabel: shiftWindow.effectiveEndTime,
          message: 'You are punching out before your shift end time. Please provide a reason (at least 3 characters).',
        });
      }
      const mgr = await User.findById(reportingManagerId).select('name').lean();
      attendance.earlyPunchOutRequest = {
        isEarly: true,
        reason: cleanEarlyReason,
        shiftEndTime: shiftWindow.end,
        status: 'PENDING',
        approver: reportingManagerId,
        approverName: mgr?.name || '',
        requestedAt: punchOutTime,
      };
    } else if (isEarlyPunchOut && cleanEarlyReason) {
      attendance.earlyPunchOutRequest = {
        isEarly: true,
        reason: cleanEarlyReason,
        shiftEndTime: shiftWindow.end,
        status: 'NONE',
        requestedAt: punchOutTime,
      };
    }

    // Inside/Outside geo-fence pay rule applies ONLY to Sunday & Holiday punch-out (never on other days)
    if (isSundayOrHoliday && !outOutside) {
      try {
        const leadershipService = require('../services/companyLeadershipService');
        let vpApprover = await leadershipService.getDepartmentalVp(req.tenant.companyId, user.department);
        if (vpApprover && String(vpApprover._id) === String(userId)) {
          const leadership = await leadershipService.getCompanyLeadership(req.tenant.companyId);
          const crossVps = leadershipService.getCrossApproversForVp(leadership, vpApprover);
          vpApprover = crossVps[0] || (leadership.ceo && String(leadership.ceo._id) !== String(userId) ? leadership.ceo : null);
        }

        const isBeforeShiftEnd = Boolean(shiftWindow?.end && punchOutTime < shiftWindow.end);
        const requestedPayType = isBeforeShiftEnd ? 'HALF_DAY' : 'FULL_DAY';
        const requestedPayDays = isBeforeShiftEnd ? 0.5 : 1;

        attendance.holidayWorkPayRequest = {
          isApplicable: true,
          dayType: matchedHoliday ? 'HOLIDAY' : 'SUNDAY',
          holidayName: matchedHoliday?.holiday_name || '',
          requestedPayType,
          requestedPayDays,
          approvedPayType: null,
          approvedPayDays: 0,
          shiftEndTime: shiftWindow?.end || null,
          status: vpApprover ? 'PENDING' : 'NONE',
          approver: vpApprover ? vpApprover._id : null,
          approverName: vpApprover?.name || '',
          requestedAt: punchOutTime,
        };
      } catch (hwrErr) {
        console.error('[Attendance] Sunday/Holiday VP pay request check failed:', hwrErr.message);
      }
    }

    // Recalculate status with 90% Rule upon Punch Out
    const finalStatus = statsService.resolveStatus(attendance, user);
    attendance.status = finalStatus;
    attendance.isHalfDay = finalStatus === 'Half Day';
    attendance.isLate = finalStatus === 'Late';

    // Sort and deduplicate raw tracking points on punch out for accurate distance
    const rawPoints = await RawTrackingPoint.find({
      companyId: req.tenant.companyId,
      userId,
      sessionId: attendance._id
    }).sort('timestamp').lean();

    // Calculate Net Working Hours and Distance using Centralized Services
    attendance.workingHours = statsService.calculateWorkingHours(attendance, user);
    attendance.distance = geoService.calculateTotalDistance(rawPoints.map(p => ({
      latitude: p.rawLatitude || p.location.coordinates[1],
      longitude: p.rawLongitude || p.location.coordinates[0]
    })));
    attendance.totalDistance = attendance.distance;
    attendance.currentDistance = attendance.distance;

    const outstationServiceOut = require('../services/outstationService');
    const outstationCfgOut = await outstationServiceOut.getCompanyOutstationConfig(req.tenant.companyId);
    const assignedWorkplaceOut = user?.workingPlace || officeMain;
    const outstationDistMetersOut = (assignedWorkplaceOut && assignedWorkplaceOut.latitude != null && assignedWorkplaceOut.longitude != null)
      ? await resolveOutstationDistanceMeters(latitude, longitude, assignedWorkplaceOut.latitude, assignedWorkplaceOut.longitude)
      : minDistance;

    // On Punch-Out: do NOT auto-clear an active Outstation session.
    // If employee crossed actual Outstation Distance (>= distanceThresholdMeters, default 150 km), auto-activate it.
    if (Number.isFinite(outstationDistMetersOut) && outstationDistMetersOut >= outstationCfgOut.distanceThresholdMeters) {
      const punchOutTs = attendance.punchOut?.time || new Date();
      const actOut = await outstationServiceOut.activateOutstationIfNeeded({
        companyId: req.tenant.companyId,
        userId,
        distanceMeters: outstationDistMetersOut,
        timestamp: punchOutTs,
        source: 'PUNCH_IN',
        attendanceId: attendance._id,
        config: outstationCfgOut,
      }).catch(() => ({ session: null }));
      attendance.isOutstation = true;
      attendance.wasOutstation = true;
      attendance.outstationDistanceKm = Math.round(outstationDistMetersOut / 1000);
      attendance.outstationDetectedAt = attendance.outstationDetectedAt || actOut?.session?.startedAt || punchOutTs;
    }

    await attendance.save();

    try {
      const trackingCache = require('../services/trackingCache');
      trackingCache.invalidateAttendance(userId);
    } catch (_) { }

    const resData = attendance.toObject();
    if (resData.punchIn?.selfie && resData.punchIn.selfie.startsWith('data:')) {
      resData.punchIn.selfie = 'uploading';
    }
    if (resData.punchOut?.selfie && resData.punchOut.selfie.startsWith('data:')) {
      resData.punchOut.selfie = 'uploading';
    }

    res.status(200).json({
      success: true,
      message: 'Punched out successfully',
      data: resData,
    });

    // Asynchronous Cloudinary upload in background for punchOut (zero delay for client)
    if (selfie && selfie !== 'skipped' && selfie !== 'pending_background_upload' && !selfie.startsWith('http') && !selfie.startsWith('file://') && !selfie.startsWith('content://')) {
      setImmediate(async () => {
        try {
          const selfieData = await uploadToCloudinary(selfie, 'hrms/attendance/selfies');
          if (selfieData?.url) {
            await Attendance.updateOne(
              { _id: attendance._id },
              { $set: { 'punchOut.selfie': selfieData.url } }
            );
            console.log(`[Attendance] Background punch-out selfie uploaded for user ${userId}:`, selfieData.url);
          }
        } catch (uploadErr) {
          console.error('[Attendance] Background punch-out selfie upload error:', uploadErr.message);
        }
      });
    }

    // Notify reporting manager when an early punch-out approval request is created
    if (attendance.earlyPunchOutRequest?.status === 'PENDING' && attendance.earlyPunchOutRequest?.approver) {
      setImmediate(async () => {
        try {
          const notificationService = require('../services/notificationService');
          const Notification = require('../models/Notification');
          const io = req.app.get('io') || null;
          const outTimeStr = new Date(attendance.punchOut.time).toLocaleTimeString('en-IN', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
          });
          const n = await notificationService.createAndSendNotification({
            title: 'Early Punch-Out Approval Request ⏰',
            description: `${user?.name || 'An employee'} punched out early at ${outTimeStr}. Reason: ${attendance.earlyPunchOutRequest.reason}. Open Other Approvals to approve or reject.`,
            type: 'general notification',
            autoType: null,
            frequency: 'Instant',
            targetType: 'Specific Employees',
            employees: [attendance.earlyPunchOutRequest.approver],
            companyId: req.tenant?.companyId || attendance.companyId || null,
            isAuto: true,
            data: {
              screen: 'OtherApprovals',
              attendanceId: String(attendance._id),
              notifyKind: 'EARLY_PUNCH_OUT_REQUEST',
            },
          }, io);
          if (n?._id) {
            await Notification.updateOne(
              { _id: n._id },
              { $set: { description: 'Sent automatically to the Reporting Manager when an employee punches out before shift end time.' } }
            ).catch(() => {});
          }
        } catch (notifErr) {
          console.error('[Attendance] Early punch-out manager notification failed:', notifErr.message);
        }
      });
    }

    // Notify Dept. VP when a Sunday / Holiday work pay approval request is created
    if (attendance.holidayWorkPayRequest?.status === 'PENDING' && attendance.holidayWorkPayRequest?.approver) {
      setImmediate(async () => {
        try {
          const notificationService = require('../services/notificationService');
          const Notification = require('../models/Notification');
          const io = req.app.get('io') || null;
          const hwr = attendance.holidayWorkPayRequest;
          const dayLabel = hwr.dayType === 'HOLIDAY'
            ? (hwr.holidayName ? `Holiday (${hwr.holidayName})` : 'Holiday')
            : 'Sunday';
          const payLabel = hwr.requestedPayType === 'HALF_DAY' ? 'Half-Day Pay (0.5 day)' : 'Full-Day Pay (1 day)';
          const outTimeStr = new Date(attendance.punchOut.time).toLocaleTimeString('en-IN', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
          });
          const n = await notificationService.createAndSendNotification({
            title: `${dayLabel} Work Pay Approval Request`,
            description: `${user?.name || 'An employee'} punched out inside workplace on ${dayLabel} at ${outTimeStr}. Requested: ${payLabel}. Open Other Approvals to approve or reject for payroll.`,
            type: 'general notification',
            autoType: null,
            frequency: 'Instant',
            targetType: 'Specific Employees',
            employees: [hwr.approver],
            companyId: req.tenant?.companyId || attendance.companyId || null,
            isAuto: true,
            data: {
              screen: 'OtherApprovals',
              attendanceId: String(attendance._id),
              notifyKind: 'HOLIDAY_WORK_PAY_REQUEST',
            },
          }, io);
          if (n?._id) {
            await Notification.updateOne(
              { _id: n._id },
              { $set: { description: 'Sent automatically to the Department VP when an employee punches out inside workplace on a Sunday or Holiday.' } }
            ).catch(() => {});
          }
        } catch (notifErr) {
          console.error('[Attendance] Sunday/Holiday VP notification failed:', notifErr.message);
        }
      });
    }

    // Notify mobile app via socket to stop background tracking and release WakeLock
    try {
      const io = req.app.get('io');
      if (io && userId) {
        io.to(userId.toString()).emit('attendance:punched_out', {
          attendanceId: attendance._id,
          punchOutTime: attendance.punchOut?.time,
        });
      }
    } catch (_) { }

    // Hook in automated notifications (Punch-Out notification is now scheduled automatically after shift instead of instant)
    /* try {
      const autoNotif = require('../services/autoNotificationService');
      const io = req.app.get('io');
      const timeStr = new Date(attendance.punchOut.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      autoNotif.triggerPunchOut(userId, timeStr, io);
    } catch (e) {
      console.error('Punch out notification hook failed:', e);
    } */
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Get attendance history
// @route   GET /api/attendance/history
// @access  Private
exports.getHistory = async (req, res, next) => {
  try {
    const { startDate, endDate } = req.query;
    const query = {
      companyId: req.tenant.companyId,
      user: req.user.id,
      "punchIn.time": { $exists: true }
    };

    if (startDate || endDate) {
      query.date = {};
      if (startDate) {
        const [sY, sM, sD] = startDate.split('-').map(Number);
        query.date.$gte = createDateFromIST(sY, sM - 1, sD, 0, 0, 0, 0);
      }
      if (endDate) {
        const [eY, eM, eD] = endDate.split('-').map(Number);
        query.date.$lte = createDateFromIST(eY, eM - 1, eD, 23, 59, 59, 999);
      }
    }

    const attendanceRaw = await Attendance.find(query).populate({
      path: 'user',
      populate: { path: 'shift' }
    }).sort('-date');

    const attendance = attendanceRaw.map(a => {
      const record = a.toObject();
      return {
        ...record,
        workingHours: statsService.calculateWorkingHours(record, record.user),
        status: statsService.resolveStatus(record, record.user)
      };
    });

    res.status(200).json({
      success: true,
      count: attendance.length,
      data: attendance,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Role access helper for Admin "Other Approvals" tab & decision overrides:
// - Super Admin & Company Admin: can view ALL company requests AND Approve/Reject
// - HR Admin: can VIEW ALL company requests ONLY (cannot Approve/Reject)
// - Others: cannot access Admin Other Approvals tab
const getOtherApprovalsRoleAccess = (user) => {
  if (!user) {
    return { isSuperAdmin: false, isCompanyAdmin: false, isHRAdmin: false, canViewAll: false, canActionAll: false };
  }
  const role = String(user.role || '').toLowerCase().trim();
  const roleCode = String(user.roleCode || '').toUpperCase().trim();
  const desig = String(user.designation || '').toLowerCase().trim();
  const isExecHierarchy =
    !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(roleCode) && (
      /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(roleCode) ||
      (Number.isFinite(Number(user.roleLevel)) && Number(user.roleLevel) >= 1) ||
      desig === 'management'
    );
  const isSuperAdmin = role === 'superadmin' || role === 'super_admin' || roleCode === 'TCSA1' || user.scope === 'GLOBAL';
  const isCompanyAdmin = role === 'company_admin' || role === 'companyadmin' || roleCode === 'TCCA1' || (role === 'admin' && !isExecHierarchy);
  const isHRAdmin = role === 'hr' || role === 'hr_admin' || roleCode === 'TCSF2A' || roleCode === 'TCSFA' || roleCode === 'HR_ADMIN';
  return {
    isSuperAdmin,
    isCompanyAdmin,
    isHRAdmin,
    canViewAll: isSuperAdmin || isCompanyAdmin || isHRAdmin,
    canActionAll: isSuperAdmin || isCompanyAdmin,
  };
};

// @desc    Get all company-wide Other Approvals (Break, Early Leaving, Sunday/Holiday Work, etc.)
//          Visible ONLY to Super Admin, Company Admin, and HR Admin (HR Admin is view-only)
// @route   GET /api/attendance/other-approvals/admin?status=PENDING|DECIDED|ALL&category=ALL
// @access  Private (Super Admin, Company Admin, HR Admin)
exports.getAdminOtherApprovals = async (req, res) => {
  try {
    const mongoose = require('mongoose');
    const access = getOtherApprovalsRoleAccess(req.user);
    if (!access.canViewAll) {
      return res.status(403).json({
        success: false,
        message: 'Only Super Admin, Company Admin, and HR Admin can view Other Approvals.',
      });
    }

    const reqCompHeader = String(req.headers['x-company-id'] || req.query.companyId || '').trim();
    let companyFilter = {};
    if (access.isSuperAdmin) {
      if (reqCompHeader && reqCompHeader.toUpperCase() !== 'ALL' && mongoose.Types.ObjectId.isValid(reqCompHeader)) {
        companyFilter = { companyId: new mongoose.Types.ObjectId(reqCompHeader) };
      } else if (!reqCompHeader && req.tenant?.companyId && mongoose.Types.ObjectId.isValid(req.tenant.companyId)) {
        companyFilter = { companyId: new mongoose.Types.ObjectId(req.tenant.companyId) };
      }
    } else {
      const cid = req.tenant?.companyId || req.user?.companyId || req.user?.company;
      if (cid && mongoose.Types.ObjectId.isValid(cid)) {
        companyFilter = { companyId: new mongoose.Types.ObjectId(cid) };
      }
    }

    const statusParam = String(req.query.status || 'PENDING').trim().toUpperCase();
    const categoryParam = String(req.query.category || 'ALL').trim().toUpperCase();

    const { PettyCashRequest, PettyCashReturnRequest } = require('../modules/hr/expense/models/PettyCash');
    const OutstationRequest = require('../models/OutstationRequest');
    const [epoDocs, hwrDocs, brkDocs, tlAdvDocs, tlRetDocs, outReqDocs] = await Promise.all([
      Attendance.find({
        ...companyFilter,
        'earlyPunchOutRequest.isEarly': true,
        'earlyPunchOutRequest.status': { $in: ['PENDING', 'APPROVED', 'REJECTED'] },
      })
        .populate('user', 'name employeeIdCode department designation')
        .populate('companyId', 'name companyName')
        .select('companyId user date punchIn.time punchOut.time status isHalfDay workingHours shiftInfo earlyPunchOutRequest createdAt updatedAt')
        .sort({ 'earlyPunchOutRequest.requestedAt': -1, date: -1 })
        .limit(300)
        .lean(),
      Attendance.find({
        ...companyFilter,
        'holidayWorkPayRequest.isApplicable': true,
        'holidayWorkPayRequest.status': { $in: ['PENDING', 'APPROVED', 'REJECTED'] },
      })
        .populate('user', 'name employeeIdCode department designation')
        .populate('companyId', 'name companyName')
        .select('companyId user date punchIn.time punchOut.time punchOut.isOutside status workingHours shiftInfo holidayWorkPayRequest createdAt updatedAt')
        .sort({ 'holidayWorkPayRequest.requestedAt': -1, date: -1 })
        .limit(300)
        .lean(),
      Attendance.find({
        ...companyFilter,
        breaks: {
          $elemMatch: {
            approver: { $ne: null },
            status: { $in: ['PENDING', 'APPROVED', 'REJECTED', 'COMPLETED'] },
          },
        },
      })
        .populate('user', 'name employeeIdCode department designation')
        .populate('companyId', 'name companyName')
        .select('companyId user date punchIn.time status breaks createdAt updatedAt')
        .sort({ date: -1, updatedAt: -1 })
        .limit(300)
        .lean(),
      PettyCashRequest.find({
        ...companyFilter,
        providerType: 'TEAM_LEAD',
        status: { $in: ['PENDING', 'AWAITING_EMPLOYEE_ACCEPTANCE', 'FULFILLED', 'REJECTED'] },
      })
        .populate('employeeId', 'name employeeIdCode department designation')
        .populate('providerEmployeeId', 'name employeeIdCode department designation')
        .populate('companyId', 'name companyName')
        .sort({ createdAt: -1 })
        .limit(300)
        .lean(),
      PettyCashReturnRequest.find({
        ...companyFilter,
        recipientType: 'TEAM_LEAD',
        status: { $in: ['PENDING', 'APPROVED', 'PROCESSED', 'REJECTED'] },
      })
        .populate('employeeId', 'name employeeIdCode department designation')
        .populate('recipientEmployeeId', 'name employeeIdCode department designation')
        .populate('companyId', 'name companyName')
        .sort({ createdAt: -1 })
        .limit(300)
        .lean(),
      OutstationRequest.find({
        ...companyFilter,
        status: { $in: ['PENDING', 'APPROVED', 'REJECTED'] },
      })
        .populate('userId', 'name employeeIdCode department designation')
        .populate('approverId', 'name employeeIdCode')
        .populate('companyId', 'name companyName')
        .sort({ createdAt: -1 })
        .limit(300)
        .lean(),
    ]);

    // Collect any approver IDs missing approverName so we can display exact RM / Dept. VP names
    const missingApproverIds = new Set();
    for (const d of epoDocs) {
      if (d.earlyPunchOutRequest?.approver && !d.earlyPunchOutRequest?.approverName) {
        missingApproverIds.add(String(d.earlyPunchOutRequest.approver));
      }
    }
    for (const d of hwrDocs) {
      if (d.holidayWorkPayRequest?.approver && !d.holidayWorkPayRequest?.approverName) {
        missingApproverIds.add(String(d.holidayWorkPayRequest.approver));
      }
    }
    for (const d of brkDocs) {
      for (const b of d.breaks || []) {
        if (b?.approver && !b?.approverName) {
          missingApproverIds.add(String(b.approver));
        }
      }
    }
    const approverNameMap = new Map();
    if (missingApproverIds.size > 0) {
      const approverUsers = await User.find({ _id: { $in: Array.from(missingApproverIds) } })
        .select('_id name')
        .lean();
      for (const au of approverUsers) {
        approverNameMap.set(String(au._id), au.name || '');
      }
    }

    const resolveApproverName = (approverId, existingName) => {
      if (existingName && String(existingName).trim()) return String(existingName).trim();
      if (approverId && approverNameMap.has(String(approverId))) return approverNameMap.get(String(approverId));
      return '';
    };

    const allNormalized = [];

    for (const doc of epoDocs) {
      const reqObj = doc.earlyPunchOutRequest || {};
      const st = String(reqObj.status || 'PENDING').toUpperCase();
      allNormalized.push({
        id: `EPO_${doc._id}`,
        attendanceId: String(doc._id),
        category: 'EARLY_PUNCH_OUT',
        categoryLabel: 'Early Leaving',
        routedToRole: 'Reporting Manager',
        approverId: reqObj.approver ? String(reqObj.approver) : null,
        approverName: resolveApproverName(reqObj.approver, reqObj.approverName) || 'Reporting Manager',
        status: st,
        isPending: st === 'PENDING',
        companyName: doc.companyId?.companyName || doc.companyId?.name || '',
        employee: {
          _id: doc.user?._id ? String(doc.user._id) : null,
          name: doc.user?.name || 'Unknown',
          employeeIdCode: doc.user?.employeeIdCode || '',
          department: doc.user?.department || '',
          designation: doc.user?.designation || '',
        },
        date: doc.date,
        requestedAt: reqObj.requestedAt || doc.punchOut?.time || doc.createdAt,
        decidedAt: reqObj.decidedAt || null,
        decidedByName: reqObj.decidedByName || '',
        reason: reqObj.reason || '',
        remarks: reqObj.remarks || '',
        meta: {
          punchInTime: doc.punchIn?.time || null,
          punchOutTime: doc.punchOut?.time || null,
          shiftEndTime: reqObj.shiftEndTime || null,
          shiftName: doc.shiftInfo?.name || '',
          workingHours: doc.workingHours || 0,
        },
      });
    }

    for (const doc of hwrDocs) {
      const reqObj = doc.holidayWorkPayRequest || {};
      const st = String(reqObj.status || 'PENDING').toUpperCase();
      const dayLabel = reqObj.dayType === 'HOLIDAY'
        ? (reqObj.holidayName || 'Holiday')
        : 'Sunday';
      allNormalized.push({
        id: `HWR_${doc._id}`,
        attendanceId: String(doc._id),
        category: 'HOLIDAY_WORK',
        categoryLabel: `${dayLabel} Work Pay`,
        routedToRole: 'Department VP',
        approverId: reqObj.approver ? String(reqObj.approver) : null,
        approverName: resolveApproverName(reqObj.approver, reqObj.approverName) || 'Department VP',
        status: st,
        isPending: st === 'PENDING',
        companyName: doc.companyId?.companyName || doc.companyId?.name || '',
        employee: {
          _id: doc.user?._id ? String(doc.user._id) : null,
          name: doc.user?.name || 'Unknown',
          employeeIdCode: doc.user?.employeeIdCode || '',
          department: doc.user?.department || '',
          designation: doc.user?.designation || '',
        },
        date: doc.date,
        requestedAt: reqObj.requestedAt || doc.punchOut?.time || doc.createdAt,
        decidedAt: reqObj.decidedAt || null,
        decidedByName: reqObj.decidedByName || '',
        reason: `${dayLabel} Work (${reqObj.requestedPayType === 'FULL_DAY' ? 'Full-Day Pay' : 'Half-Day Pay'} requested)`,
        remarks: reqObj.remarks || '',
        meta: {
          dayType: reqObj.dayType || 'SUNDAY',
          holidayName: reqObj.holidayName || '',
          requestedPayType: reqObj.requestedPayType || 'HALF_DAY',
          approvedPayType: reqObj.approvedPayType || null,
          approvedPayDays: reqObj.approvedPayDays || 0,
          punchInTime: doc.punchIn?.time || null,
          punchOutTime: doc.punchOut?.time || null,
          workingHours: doc.workingHours || 0,
        },
      });
    }

    for (const doc of brkDocs) {
      for (const br of doc.breaks || []) {
        if (!br || !br.approver) continue;
        const st = String(br.status || '').toUpperCase();
        if (!['PENDING', 'APPROVED', 'REJECTED', 'COMPLETED'].includes(st)) continue;
        allNormalized.push({
          id: `BRK_${doc._id}_${br._id}`,
          attendanceId: String(doc._id),
          breakId: String(br._id),
          category: 'BREAK',
          categoryLabel: 'Break Approval',
          routedToRole: 'Reporting Manager',
          approverId: br.approver ? String(br.approver) : null,
          approverName: resolveApproverName(br.approver, br.approverName) || 'Reporting Manager',
          status: st,
          isPending: st === 'PENDING',
          companyName: doc.companyId?.companyName || doc.companyId?.name || '',
          employee: {
            _id: doc.user?._id ? String(doc.user._id) : null,
            name: doc.user?.name || 'Unknown',
            employeeIdCode: doc.user?.employeeIdCode || '',
            department: doc.user?.department || '',
            designation: doc.user?.designation || '',
          },
          date: doc.date,
          requestedAt: br.requestedAt || br.startTime || doc.date,
          decidedAt: br.decidedAt || null,
          decidedByName: br.decidedByName || '',
          reason: br.reason || '',
          remarks: br.remarks || '',
          meta: {
            startTime: br.startTime || null,
            endTime: br.endTime || null,
            duration: br.duration || 0,
            punchInTime: doc.punchIn?.time || null,
          },
        });
      }
    }

    for (const doc of tlAdvDocs || []) {
      const st = String(doc.status || 'PENDING').toUpperCase();
      const compObj = doc.companyId;
      const empObj = doc.employeeId || {};
      const tlObj = doc.providerEmployeeId || {};
      const requestedRupees = Math.round(((doc.requestedAmountPaise || 0) / 100) * 100) / 100;
      const approvedRupees = doc.approvedAmountPaise != null ? Math.round((doc.approvedAmountPaise / 100) * 100) / 100 : null;
      allNormalized.push({
        id: `TL_ADV_${doc._id}`,
        requestId: String(doc._id),
        companyId: compObj?._id ? String(compObj._id) : (compObj ? String(compObj) : null),
        category: 'TL_PETTY_CASH_ADVANCE',
        categoryLabel: 'TL Petty Cash Advance',
        routedToRole: 'Team Lead / RM',
        approverId: tlObj?._id ? String(tlObj._id) : (doc.providerEmployeeId ? String(doc.providerEmployeeId) : null),
        approverName: tlObj?.name || doc.providerEmployeeName || 'Team Lead',
        status: st,
        isPending: st === 'PENDING',
        companyName: compObj?.companyName || compObj?.name || '',
        employee: {
          _id: empObj?._id ? String(empObj._id) : null,
          name: empObj?.name || 'Unknown',
          employeeIdCode: empObj?.employeeIdCode || '',
          department: empObj?.department || '',
          designation: empObj?.designation || '',
        },
        date: doc.createdAt,
        requestedAt: doc.createdAt,
        decidedAt: doc.reviewedAt || doc.tlSubmittedAt || null,
        decidedByName: doc.reviewedByName || '',
        reason: doc.reason || '',
        remarks: doc.tlRemarks || doc.remarks || '',
        meta: {
          requestedAmount: requestedRupees,
          approvedAmount: approvedRupees,
          proofs: Array.isArray(doc.tlProofs) ? doc.tlProofs : [],
        },
      });
    }

    for (const doc of tlRetDocs || []) {
      const st = String(doc.status || 'PENDING').toUpperCase();
      const compObj = doc.companyId;
      const empObj = doc.employeeId || {};
      const tlObj = doc.recipientEmployeeId || {};
      const requestedRupees = Math.round(((doc.requestedAmountPaise || 0) / 100) * 100) / 100;
      const approvedRupees = doc.approvedAmountPaise != null ? Math.round((doc.approvedAmountPaise / 100) * 100) / 100 : null;
      allNormalized.push({
        id: `TL_RET_${doc._id}`,
        requestId: String(doc._id),
        companyId: compObj?._id ? String(compObj._id) : (compObj ? String(compObj) : null),
        category: 'TL_PETTY_CASH_RETURN',
        categoryLabel: 'TL Petty Cash Return',
        routedToRole: 'Team Lead / RM',
        approverId: tlObj?._id ? String(tlObj._id) : (doc.recipientEmployeeId ? String(doc.recipientEmployeeId) : null),
        approverName: tlObj?.name || doc.recipientEmployeeName || 'Team Lead',
        status: st,
        isPending: st === 'PENDING',
        companyName: compObj?.companyName || compObj?.name || '',
        employee: {
          _id: empObj?._id ? String(empObj._id) : null,
          name: empObj?.name || 'Unknown',
          employeeIdCode: empObj?.employeeIdCode || '',
          department: empObj?.department || '',
          designation: empObj?.designation || '',
        },
        date: doc.createdAt,
        requestedAt: doc.createdAt,
        decidedAt: doc.reviewedAt || doc.processedAt || null,
        decidedByName: doc.reviewedByName || doc.processedByName || '',
        reason: doc.reason || doc.remarks || '',
        remarks: doc.reviewRemarks || '',
        meta: {
          requestedAmount: requestedRupees,
          approvedAmount: approvedRupees,
          attachments: Array.isArray(doc.attachments) ? doc.attachments : [],
        },
      });
    }

    for (const doc of outReqDocs || []) {
      const st = String(doc.status || 'PENDING').toUpperCase();
      const compObj = doc.companyId;
      const empObj = doc.userId || {};
      const appObj = doc.approverId || {};
      allNormalized.push({
        id: `OUT_REQ_${doc._id}`,
        requestId: String(doc._id),
        companyId: compObj?._id ? String(compObj._id) : (compObj ? String(compObj) : null),
        category: 'OUTSTATION_REQUEST',
        categoryLabel: 'Outstation Request',
        routedToRole: 'Reporting Manager',
        approverId: appObj?._id ? String(appObj._id) : (doc.approverId ? String(doc.approverId) : null),
        approverName: appObj?.name || doc.approverName || 'Company Admin',
        status: st,
        isPending: st === 'PENDING',
        companyName: compObj?.companyName || compObj?.name || '',
        employee: {
          _id: empObj?._id ? String(empObj._id) : null,
          name: empObj?.name || 'Unknown',
          employeeIdCode: empObj?.employeeIdCode || '',
          department: empObj?.department || '',
          designation: empObj?.designation || '',
        },
        date: doc.requestedAt || doc.createdAt,
        requestedAt: doc.requestedAt || doc.createdAt,
        decidedAt: doc.decidedAt || null,
        decidedByName: doc.decidedByName || '',
        reason: doc.reason || '',
        remarks: doc.decisionRemarks || '',
        meta: {
          customerName: doc.customerName || '',
          requestedDateIST: doc.requestedDateIST || '',
          requestedTimeIST: doc.requestedTimeIST || '',
          distanceKm: doc.distanceKm ?? null,
          thresholdKmUsed: doc.thresholdKmUsed ?? 50,
          gpsAddress: doc.gpsAddress || '',
          gpsLat: doc.gpsLat ?? null,
          gpsLng: doc.gpsLng ?? null,
        },
      });
    }

    const pendingItemsAll = allNormalized.filter((i) => i.isPending);
    const countsByCategory = {
      ALL: pendingItemsAll.length,
      BREAK: pendingItemsAll.filter((i) => i.category === 'BREAK').length,
      EARLY_PUNCH_OUT: pendingItemsAll.filter((i) => i.category === 'EARLY_PUNCH_OUT').length,
      HOLIDAY_WORK: pendingItemsAll.filter((i) => i.category === 'HOLIDAY_WORK').length,
      TL_PETTY_CASH_ADVANCE: pendingItemsAll.filter((i) => i.category === 'TL_PETTY_CASH_ADVANCE').length,
      TL_PETTY_CASH_RETURN: pendingItemsAll.filter((i) => i.category === 'TL_PETTY_CASH_RETURN').length,
      OUTSTATION_REQUEST: pendingItemsAll.filter((i) => i.category === 'OUTSTATION_REQUEST').length,
    };

    let filtered = allNormalized;
    if (statusParam === 'PENDING') {
      filtered = filtered.filter((i) => i.isPending);
    } else if (statusParam === 'DECIDED') {
      filtered = filtered.filter((i) => !i.isPending);
    }
    if (categoryParam && categoryParam !== 'ALL') {
      filtered = filtered.filter((i) => i.category === categoryParam);
    }

    filtered.sort((a, b) => {
      const ta = new Date((statusParam === 'DECIDED' ? a.decidedAt : a.requestedAt) || a.date || 0).getTime();
      const tb = new Date((statusParam === 'DECIDED' ? b.decidedAt : b.requestedAt) || b.date || 0).getTime();
      return tb - ta;
    });

    return res.status(200).json({
      success: true,
      data: filtered,
      pendingCount: pendingItemsAll.length,
      countsByCategory,
      canAction: access.canActionAll,
      viewOnly: !access.canActionAll,
    });
  } catch (err) {
    console.error('[Attendance] getAdminOtherApprovals error:', err.message);
    return res.status(500).json({ success: false, message: err.message || 'Failed to load Other Approvals' });
  }
};

// @desc    Get early punch-out approval requests assigned to the logged-in Reporting Manager
// @route   GET /api/attendance/early-punchout-approvals?status=PENDING|DECIDED
// @access  Private
exports.getEarlyPunchOutApprovals = async (req, res) => {
  try {
    const uid = req.user._id || req.user.id;
    const companyId = req.tenant?.companyId;
    const decided = String(req.query.status || 'PENDING').toUpperCase() === 'DECIDED';
    const base = {
      ...(companyId ? { companyId } : {}),
      'earlyPunchOutRequest.approver': uid,
    };
    const filter = decided
      ? { ...base, 'earlyPunchOutRequest.status': { $in: ['APPROVED', 'REJECTED'] } }
      : { ...base, 'earlyPunchOutRequest.status': 'PENDING' };

    const [rows, pendingCount] = await Promise.all([
      Attendance.find(filter)
        .populate('user', 'name employeeIdCode department designation')
        .select('companyId user date punchIn.time punchOut.time status isHalfDay workingHours shiftInfo earlyPunchOutRequest createdAt updatedAt')
        .sort(decided ? { 'earlyPunchOutRequest.decidedAt': -1, date: -1 } : { 'earlyPunchOutRequest.requestedAt': 1, date: -1 })
        .limit(decided ? 100 : 200)
        .lean(),
      Attendance.countDocuments({ ...base, 'earlyPunchOutRequest.status': 'PENDING' }),
    ]);

    res.status(200).json({
      success: true,
      data: rows,
      pendingCount,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Approve or Reject an early punch-out request (Reporting Manager)
//          Approve -> Attendance status becomes Present; Reject -> Attendance status becomes Half Day
// @route   POST /api/attendance/early-punchout-approvals/:id/decide
// @access  Private
exports.decideEarlyPunchOut = async (req, res) => {
  try {
    const mongoose = require('mongoose');
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ success: false, message: 'Attendance record not found' });
    }
    const action = String(req.body?.action || '').trim().toUpperCase();
    if (!['APPROVE', 'REJECT'].includes(action)) {
      return res.status(422).json({ success: false, message: 'action must be APPROVE or REJECT' });
    }
    const remarks = String(req.body?.remarks || req.body?.reason || '').trim().slice(0, 500);
    if (remarks.length < 3) {
      return res.status(422).json({
        success: false,
        message: action === 'APPROVE'
          ? 'Please enter an approval remark (at least 3 characters).'
          : 'Please enter a rejection reason (at least 3 characters).',
      });
    }

    const uid = req.user._id || req.user.id;
    const access = getOtherApprovalsRoleAccess(req.user);
    const companyId = access.isSuperAdmin ? null : req.tenant?.companyId;
    const existing = await Attendance.findOne({ _id: id, ...(companyId ? { companyId } : {}) }).lean();
    if (!existing || !existing.earlyPunchOutRequest?.isEarly) {
      return res.status(404).json({ success: false, message: 'Early punch-out request not found' });
    }
    if (String(existing.user) === String(uid)) {
      return res.status(403).json({ success: false, message: 'You cannot approve or reject your own early punch-out request.' });
    }
    const isAssignedApprover = String(existing.earlyPunchOutRequest.approver) === String(uid);
    if (!isAssignedApprover && !access.canActionAll) {
      return res.status(403).json({
        success: false,
        message: access.isHRAdmin
          ? 'HR Admin has view-only access and cannot approve or reject this request.'
          : 'Only the employee\'s assigned Reporting Manager, Company Admin, or Super Admin can decide this request.',
      });
    }
    if (existing.earlyPunchOutRequest.status !== 'PENDING') {
      return res.status(409).json({ success: false, message: 'This early punch-out request has already been decided.' });
    }

    const isApprove = action === 'APPROVE';
    const now = new Date();
    const updated = await Attendance.findOneAndUpdate(
      {
        _id: existing._id,
        ...(companyId ? { companyId } : {}),
        ...(!access.canActionAll ? { 'earlyPunchOutRequest.approver': uid } : {}),
        'earlyPunchOutRequest.status': 'PENDING',
      },
      {
        $set: {
          status: isApprove ? 'Present' : 'Half Day',
          isHalfDay: !isApprove,
          isLate: false,
          'earlyPunchOutRequest.status': isApprove ? 'APPROVED' : 'REJECTED',
          'earlyPunchOutRequest.decidedAt': now,
          'earlyPunchOutRequest.decidedBy': uid,
          'earlyPunchOutRequest.decidedByName': req.user?.name || '',
          'earlyPunchOutRequest.remarks': remarks,
        },
      },
      { new: true }
    ).populate('user', 'name employeeIdCode department designation');

    if (!updated) {
      return res.status(409).json({ success: false, message: 'This early punch-out request has already been processed.' });
    }

    try {
      const trackingCache = require('../services/trackingCache');
      trackingCache.invalidateAttendance(updated.user?._id || updated.user);
    } catch (_) { }

    // Notify employee of the manager's decision
    setImmediate(async () => {
      try {
        const notificationService = require('../services/notificationService');
        const Notification = require('../models/Notification');
        const io = req.app.get('io') || null;
        const empId = updated.user?._id || updated.user;
        const dateStr = new Date(updated.date).toLocaleDateString('en-IN', {
          timeZone: 'Asia/Kolkata',
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        });
        const mgrName = req.user?.name || 'Your Reporting Manager';
        const n = await notificationService.createAndSendNotification({
          title: isApprove ? 'Early Punch-Out Approved ✅' : 'Early Punch-Out Rejected ❌',
          description: isApprove
            ? `${mgrName} approved your early punch-out request for ${dateStr}. Your attendance status is marked as Present. Remark: ${remarks}`
            : `${mgrName} rejected your early punch-out request for ${dateStr}. Your attendance status is marked as Half Day. Reason: ${remarks}`,
          type: 'general notification',
          autoType: null,
          frequency: 'Instant',
          targetType: 'Specific Employees',
          employees: [empId],
          companyId: companyId || updated.companyId || null,
          isAuto: true,
          data: {
            screen: 'Attendance',
            attendanceId: String(updated._id),
            notifyKind: 'EARLY_PUNCH_OUT_DECIDED',
          },
        }, io);
        if (n?._id) {
          await Notification.updateOne(
            { _id: n._id },
            { $set: { description: 'Sent automatically to the employee when their early punch-out request is approved or rejected.' } }
          ).catch(() => {});
        }
      } catch (notifErr) {
        console.error('[Attendance] Early punch-out decision notification failed:', notifErr.message);
      }
    });

    res.status(200).json({
      success: true,
      message: isApprove
        ? 'Early punch-out approved. Attendance marked as Present.'
        : 'Early punch-out rejected. Attendance marked as Half Day.',
      data: updated,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Get Sunday & Holiday work pay approval requests assigned to the logged-in Dept. VP
// @route   GET /api/attendance/holiday-work-approvals?status=PENDING|DECIDED
// @access  Private
exports.getHolidayWorkApprovals = async (req, res) => {
  try {
    const uid = req.user._id || req.user.id;
    const companyId = req.tenant?.companyId;
    const decided = String(req.query.status || 'PENDING').toUpperCase() === 'DECIDED';
    const base = {
      ...(companyId ? { companyId } : {}),
      'holidayWorkPayRequest.approver': uid,
    };
    const filter = decided
      ? { ...base, 'holidayWorkPayRequest.status': { $in: ['APPROVED', 'REJECTED'] } }
      : { ...base, 'holidayWorkPayRequest.status': 'PENDING' };

    const [rows, pendingCount] = await Promise.all([
      Attendance.find(filter)
        .populate('user', 'name employeeIdCode department designation')
        .select('companyId user date punchIn.time punchOut.time punchOut.isOutside status workingHours shiftInfo holidayWorkPayRequest createdAt updatedAt')
        .sort(decided ? { 'holidayWorkPayRequest.decidedAt': -1, date: -1 } : { 'holidayWorkPayRequest.requestedAt': 1, date: -1 })
        .limit(decided ? 100 : 200)
        .lean(),
      Attendance.countDocuments({ ...base, 'holidayWorkPayRequest.status': 'PENDING' }),
    ]);

    res.status(200).json({
      success: true,
      data: rows,
      pendingCount,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Approve or Reject a Sunday / Holiday work pay request (Dept. VP)
//          Approve -> Payroll adds approved Half-Day (0.5) or Full-Day (1) pay; Reject -> 0 extra pay
// @route   POST /api/attendance/holiday-work-approvals/:id/decide
// @access  Private
exports.decideHolidayWorkPay = async (req, res) => {
  try {
    const mongoose = require('mongoose');
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ success: false, message: 'Attendance record not found' });
    }
    const action = String(req.body?.action || '').trim().toUpperCase();
    if (!['APPROVE', 'REJECT'].includes(action)) {
      return res.status(422).json({ success: false, message: 'action must be APPROVE or REJECT' });
    }
    const remarks = String(req.body?.remarks || req.body?.reason || '').trim().slice(0, 500);
    if (remarks.length < 3) {
      return res.status(422).json({
        success: false,
        message: action === 'APPROVE'
          ? 'Please enter an approval remark (at least 3 characters).'
          : 'Please enter a rejection reason (at least 3 characters).',
      });
    }

    const uid = req.user._id || req.user.id;
    const access = getOtherApprovalsRoleAccess(req.user);
    const companyId = access.isSuperAdmin ? null : req.tenant?.companyId;
    const existing = await Attendance.findOne({ _id: id, ...(companyId ? { companyId } : {}) }).lean();
    if (!existing || !existing.holidayWorkPayRequest?.isApplicable) {
      return res.status(404).json({ success: false, message: 'Sunday/Holiday work pay request not found' });
    }
    if (String(existing.user) === String(uid)) {
      return res.status(403).json({ success: false, message: 'You cannot approve or reject your own Sunday/Holiday pay request.' });
    }
    const isAssignedVp = String(existing.holidayWorkPayRequest.approver) === String(uid);
    if (!isAssignedVp && !access.canActionAll) {
      return res.status(403).json({
        success: false,
        message: access.isHRAdmin
          ? 'HR Admin has view-only access and cannot approve or reject this request.'
          : 'Only the assigned Department VP, Company Admin, or Super Admin can decide this request.',
      });
    }
    if (existing.holidayWorkPayRequest.status !== 'PENDING') {
      return res.status(409).json({ success: false, message: 'This Sunday/Holiday work pay request has already been decided.' });
    }

    const isApprove = action === 'APPROVE';
    const rawPayType = String(req.body?.payType || existing.holidayWorkPayRequest.requestedPayType || 'HALF_DAY').trim().toUpperCase();
    const finalPayType = rawPayType === 'FULL_DAY' ? 'FULL_DAY' : 'HALF_DAY';
    const finalPayDays = finalPayType === 'FULL_DAY' ? 1 : 0.5;
    const now = new Date();

    const updated = await Attendance.findOneAndUpdate(
      {
        _id: existing._id,
        ...(companyId ? { companyId } : {}),
        ...(!access.canActionAll ? { 'holidayWorkPayRequest.approver': uid } : {}),
        'holidayWorkPayRequest.status': 'PENDING',
      },
      {
        $set: {
          'holidayWorkPayRequest.status': isApprove ? 'APPROVED' : 'REJECTED',
          'holidayWorkPayRequest.approvedPayType': isApprove ? finalPayType : null,
          'holidayWorkPayRequest.approvedPayDays': isApprove ? finalPayDays : 0,
          'holidayWorkPayRequest.decidedAt': now,
          'holidayWorkPayRequest.decidedBy': uid,
          'holidayWorkPayRequest.decidedByName': req.user?.name || '',
          'holidayWorkPayRequest.remarks': remarks,
        },
      },
      { new: true }
    ).populate('user', 'name employeeIdCode department designation');

    if (!updated) {
      return res.status(409).json({ success: false, message: 'This Sunday/Holiday work pay request has already been processed.' });
    }

    try {
      const trackingCache = require('../services/trackingCache');
      trackingCache.invalidateAttendance(updated.user?._id || updated.user);
    } catch (_) { }

    // Notify employee of Dept. VP's decision
    setImmediate(async () => {
      try {
        const notificationService = require('../services/notificationService');
        const Notification = require('../models/Notification');
        const io = req.app.get('io') || null;
        const empId = updated.user?._id || updated.user;
        const dateStr = new Date(updated.date).toLocaleDateString('en-IN', {
          timeZone: 'Asia/Kolkata',
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        });
        const vpName = req.user?.name || 'Department VP';
        const dayLabel = updated.holidayWorkPayRequest?.dayType === 'HOLIDAY'
          ? (updated.holidayWorkPayRequest?.holidayName || 'Holiday')
          : 'Sunday';
        const payLabel = finalPayType === 'FULL_DAY' ? 'Full-Day Pay' : 'Half-Day Pay';
        const n = await notificationService.createAndSendNotification({
          title: isApprove ? `${dayLabel} Work Pay Approved` : `${dayLabel} Work Pay Rejected`,
          description: isApprove
            ? `${vpName} approved ${payLabel} for your ${dayLabel} work on ${dateStr}. It will be added to your payroll. Remark: ${remarks}`
            : `${vpName} rejected the ${dayLabel} work pay request for ${dateStr}. Reason: ${remarks}`,
          type: 'general notification',
          autoType: null,
          frequency: 'Instant',
          targetType: 'Specific Employees',
          employees: [empId],
          companyId: companyId || updated.companyId || null,
          isAuto: true,
          data: {
            screen: 'Attendance',
            attendanceId: String(updated._id),
            notifyKind: 'HOLIDAY_WORK_PAY_DECIDED',
          },
        }, io);
        if (n?._id) {
          await Notification.updateOne(
            { _id: n._id },
            { $set: { description: 'Sent automatically to the employee when their Sunday/Holiday work pay request is approved or rejected.' } }
          ).catch(() => {});
        }
      } catch (notifErr) {
        console.error('[Attendance] Sunday/Holiday work pay decision notification failed:', notifErr.message);
      }
    });

    res.status(200).json({
      success: true,
      message: isApprove
        ? `Approved for ${finalPayType === 'FULL_DAY' ? 'Full-Day Pay' : 'Half-Day Pay'} in payroll.`
        : 'Sunday/Holiday work pay request rejected.',
      data: updated,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Get all attendance for Admin
// @route   GET /api/attendance
// @access  Private/Admin
exports.getAllAttendance = async (req, res, next) => {
  try {
    const { date } = req.query;
    let query = { companyId: req.tenant.companyId };
    let searchDate = new Date();
    let start, end;

    if (date) {
      const [year, month, day] = date.split('-').map(Number);
      start = createDateFromIST(year, month - 1, day, 0, 0, 0, 0);
      end = createDateFromIST(year, month - 1, day, 23, 59, 59, 999);

      query.date = { $gte: start, $lte: end };
      searchDate = start;
    } else {
      const now = new Date();
      start = getStartOfDayIST(now);
      end = getEndOfDayIST(now);

      query.date = { $gte: start, $lte: end };
      searchDate = start;
    }

    const attendanceRaw = await Attendance.find(query)
      .populate({
        path: 'user',
        select: 'name email mobile department designation profileImage shift createdAt joiningDate role roleCode departmentAdminType adminType',
        populate: { path: 'shift' }
      })
      .sort('-date');

    // Deduplicate attendance records by user._id + date string to prevent duplicate punches showing for the same day
    const seenMap = new Map();
    const attendance = [];
    for (const a of attendanceRaw) {
      const record = a.toObject();
      if (!record.user) continue;
      // Do not show company admin users (accounts admin, hr admin, store admin, company admin, etc.)
      if (isCompanyAdminUser(record.user)) continue;
      const userIdStr = record.user?._id?.toString() || record.user?.toString() || 'unknown';
      const dateKey = `${userIdStr}_${new Date(record.date).toISOString().split('T')[0]}`;
      if (!seenMap.has(dateKey)) {
        seenMap.set(dateKey, true);
        attendance.push({
          ...record,
          workingHours: statsService.calculateWorkingHours(record, record.user),
          status: statsService.resolveStatus(record, record.user)
        });
      }
    }

    const Holiday = require('../models/Holiday');
    const { resolveDefaultPolicyId, matchesHolidayForUser } = require('../services/holidayPolicyService');
    const targetIST = getISTDateComponents(searchDate);
    const searchDateStart = new Date(Date.UTC(targetIST.year, targetIST.month, targetIST.date, 0, 0, 0, 0));
    const searchDateEnd = new Date(Date.UTC(targetIST.year, targetIST.month, targetIST.date, 23, 59, 59, 999));

    const [holidaysOnDate, defaultHolidayPolicyId, approvedLeaves, settings, mobileConfig] = await Promise.all([
      Holiday.find({ companyId: req.tenant.companyId, holiday_date: { $gte: searchDateStart, $lte: searchDateEnd }, status: 'active' }).select('holidayPolicyId').lean(),
      resolveDefaultPolicyId(req.tenant.companyId),
      Leave.find({
        companyId: req.tenant.companyId,
        status: 'Approved',
        startDate: { $lte: searchDateEnd },
        endDate: { $gte: searchDateStart }
      }),
      CompanySetting.findOne({ companyId: req.tenant.companyId }),
      MobileAppConfig.findOne({ companyId: req.tenant.companyId })
    ]);

    const leaveUserIdsSet = new Set(approvedLeaves.map(l => l.user.toString()));
    const allUsers = await User.find({
      companyId: req.tenant.companyId,
      status: { $in: ['ACTIVE', 'active'] },
      role: { $nin: COMPANY_ADMIN_ROLES },
      roleCode: { $nin: COMPANY_ADMIN_ROLE_CODES }
    }).populate('shift', 'name startTime endTime').populate('levelRef');
    const presentUserIds = new Set(attendance.map(a => a.user?._id?.toString()));

    const now = new Date();

    const absentRecords = allUsers
      .filter(user => isUserActive(user))
      .filter(user => !isCompanyAdminUser(user))
      .filter(user => !presentUserIds.has(user._id.toString()))
      .filter(user => {
        // If attendance is blocked/disabled for this employee, don't generate synthetic absent record
        if (isUserAttendanceBlocked(user, mobileConfig, user.levelRef)) return false;

        const userCreated = new Date(user.createdAt || user.joiningDate || Date.now());
        userCreated.setUTCHours(0, 0, 0, 0);

        // If user created AFTER the search date, they don't exist yet
        if (userCreated > searchDateStart) return false;

        return true;
      })
      .map(user => {
        const userCreated = new Date(user.createdAt);
        userCreated.setUTCHours(0, 0, 0, 0);

        const weeklyOffs = settings?.weeklyOffs || ['Sunday'];
        const dayName = getISTDateComponents(searchDate).dayName;

        const isUserHoliday = holidaysOnDate.some((h) => matchesHolidayForUser(h, user.holidayPolicyId, defaultHolidayPolicyId));
        let status = 'Absent';
        if (leaveUserIdsSet.has(user._id.toString())) {
          status = 'On Leave';
        } else if (isUserHoliday) {
          status = 'Holiday'; // Unpunched holiday is never Absent
        } else if (weeklyOffs.includes(dayName)) {
          status = 'Not Punched In';
        } else {
          if (userCreated.getTime() === searchDateStart.getTime()) {
            status = 'Not Punched In';
          } else {
            // Check if shift is ended
            let isShiftEnded = false;
            if (searchDateEnd < now) {
              isShiftEnded = true;
            } else {
              if (user.shift && typeof user.shift === 'object' && user.shift.startTime && user.shift.endTime) {
                const [eH, eM] = String(user.shift.endTime).split(':').map(Number);
                const [sH, sM] = String(user.shift.startTime).split(':').map(Number);
                if (!isNaN(eH) && !isNaN(eM) && !isNaN(sH) && !isNaN(sM)) {
                  const searchIST = getISTDateComponents(searchDate);
                  let shiftEnd = createDateFromIST(searchIST.year, searchIST.month, searchIST.date, eH, eM);
                  if (eH < sH || (eH === sH && eM < sM)) {
                    shiftEnd = createDateFromIST(searchIST.year, searchIST.month, searchIST.date + 1, eH, eM);
                  }
                  if (now >= shiftEnd) {
                    isShiftEnded = true;
                  }
                } else {
                  const nowIST = getISTDateComponents(now);
                  if (nowIST.hour >= 23) {
                    isShiftEnded = true;
                  }
                }
              } else {
                const nowIST = getISTDateComponents(now);
                if (nowIST.hour >= 23) {
                  isShiftEnded = true;
                }
              }
            }

            if (isShiftEnded) {
              status = 'Absent';
            } else {
              status = 'Not Punched In';
            }
          }
        }

        return {
          _id: `absent_${user._id}`,
          user: user,
          date: searchDate,
          status: status,
          punchIn: null,
          punchOut: null,
          isLate: false,
          isHalfDay: false,
          isOutside: false,
          workingHours: 0,
          totalDistance: 0
        };
      });

    const finalData = [...attendance, ...absentRecords];

    res.status(200).json({
      success: true,
      count: finalData.length,
      data: finalData,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Track Live Location
// @route   POST /api/attendance/track
// @access  Private
exports.trackLocation = async (req, res, next) => {
  try {
    const { latitude, longitude, accuracy, speed, altitude, heading, battery } = req.body;
    const userId = req.user.id;

    const now = new Date();
    const attendance = await Attendance.findOne({
      companyId: req.tenant.companyId,
      user: userId,
      'punchIn.time': { $exists: true, $ne: null },
      $or: [
        { 'punchOut.time': { $exists: false } },
        { 'punchOut.time': null }
      ]
    }).sort('-date');

    if (!attendance) {
      return res.status(404).json({ success: false, message: 'No active session found to track' });
    }

    // Guard: Check if tracking is disabled for this user by Super Admin configuration
    try {
      const MobileAppConfig = require('../models/MobileAppConfig');
      const Level = require('../models/Level');
      const { getEffectiveLevelNumber, getEffectiveCategory } = require('../middleware/rbac');

      const config = await MobileAppConfig.findOne({ companyId: req.tenant.companyId });
      if (config && config.trackingControl && req.user) {
        let userLevel = req.user.levelRef;
        if (!userLevel && req.user.roleLevel) {
          userLevel = await Level.findOne({ companyId: req.tenant.companyId, levelNumber: req.user.roleLevel });
        }

        let userLevelNumber = null;
        if (userLevel?.levelNumber != null) {
          userLevelNumber = Number(userLevel.levelNumber);
        } else if (req.user.roleLevel != null && req.user.roleLevel >= 1) {
          userLevelNumber = Number(req.user.roleLevel);
        } else {
          const lvl = getEffectiveLevelNumber(req.user);
          if (lvl && lvl !== 99) userLevelNumber = Number(lvl);
        }

        if (config.trackingControl.blockedLevels && config.trackingControl.blockedLevels.length > 0 && userLevelNumber != null) {
          if (config.trackingControl.blockedLevels.map(Number).includes(userLevelNumber)) {
            return res.status(200).json({ success: true, message: 'Tracking disabled for user level', trackingDisabled: true });
          }
        }

        const userCat = userLevel?.category || getEffectiveCategory(req.user) || req.user.effectiveCategory;
        if (config.trackingControl.blockedCategories && config.trackingControl.blockedCategories.length > 0 && userCat) {
          if (config.trackingControl.blockedCategories.map(c => String(c).toUpperCase()).includes(String(userCat).toUpperCase())) {
            return res.status(200).json({ success: true, message: 'Tracking disabled for user category', trackingDisabled: true });
          }
        }
      }
    } catch (_) { }

    const user = await User.findById(userId).populate('workingPlace');
    const office = user?.workingPlace || (await Location.findOne({ companyId: req.tenant.companyId, name: 'Office Main' }) || await Location.findOne({ companyId: req.tenant.companyId }));

    // Last known point from the summary fields (embedded trackingLogs removed 2026-06-30)
    let lastPoint = null;
    if (attendance.lastTrackedLocation && attendance.lastTrackedLocation.latitude) {
      lastPoint = {
        latitude: attendance.lastTrackedLocation.latitude,
        longitude: attendance.lastTrackedLocation.longitude,
        time: attendance.lastTrackedLocation.time || attendance.lastTrackingTime
      };
    } else {
      const latestRaw = await RawTrackingPoint.findOne({
        companyId: req.tenant.companyId,
        userId,
        sessionId: attendance._id
      }).sort('-timestamp').lean();
      if (latestRaw) {
        lastPoint = {
          latitude: latestRaw.rawLatitude || latestRaw.location.coordinates[1],
          longitude: latestRaw.rawLongitude || latestRaw.location.coordinates[0],
          time: latestRaw.timestamp
        };
      } else {
        lastPoint = {
          latitude: attendance.punchIn.location.latitude,
          longitude: attendance.punchIn.location.longitude,
          time: attendance.punchIn.time
        };
      }
    }

    // Enterprise validation check
    const validation = geoService.validateLocation(lastPoint, {
      latitude,
      longitude,
      accuracy,
      time: now
    });

    // Geofence check using centralized geofenceService
    const geofenceService = require('../services/geofenceService');
    const geofenceList = await geofenceService.resolveUserGeofences(userId, req.tenant.companyId);
    const geofenceCheck = geofenceService.checkPointGeofence(latitude, longitude, geofenceList);
    const isOutside = !geofenceCheck.isInside;

    // Determine status of point
    let pointStatus = 'valid';
    let incrementalDistance = 0;

    if (validation.isRecovery) {
      pointStatus = 'valid';
      // Recovery starts fresh segment, incrementalDistance is 0
    } else if (validation.isWeak) {
      pointStatus = 'weak';
    } else if (validation.isSuspicious) {
      pointStatus = 'suspicious';
    } else if (validation.status === 'idle' || (!validation.isValid && !validation.isSuspicious)) {
      pointStatus = 'idle';
    } else {
      incrementalDistance = validation.distance;
    }

    const previousOutside = attendance.isOutside;

    // Atomic summary update — no full-document rewrite, no embedded array (mirrors enterpriseTrackingService)
    const summaryUpdate = {
      $set: {
        isOutside,
        lastTrackedLocation: { latitude, longitude, time: now, address: null },
        lastTrackingTime: now,
        signalStatus: 'online'
      },
      $inc: { trackingPointCount: 1 }
    };
    if (battery) summaryUpdate.$set.battery = battery;

    // Incremental distance — only valid points >= 5m count, and only when OUTSIDE geofence
    if (isOutside && pointStatus === 'valid' && incrementalDistance >= 0.005) {
      summaryUpdate.$inc.totalDistance = parseFloat(incrementalDistance.toFixed(6));
      summaryUpdate.$inc.currentDistance = parseFloat(incrementalDistance.toFixed(6));
      summaryUpdate.$inc.distance = parseFloat(incrementalDistance.toFixed(6));
    }

    if (!attendance.firstTrackedLocation || !attendance.firstTrackedLocation.latitude) {
      summaryUpdate.$set.firstTrackedLocation = { latitude, longitude, time: now, address: null };
    }

    await Attendance.updateOne({ _id: attendance._id }, summaryUpdate);

    // Keep the in-memory doc in sync for downstream socket/response code
    attendance.isOutside = isOutside;
    attendance.lastTrackedLocation = { latitude, longitude, time: now, address: null };
    attendance.lastTrackingTime = now;
    attendance.trackingPointCount = (attendance.trackingPointCount || 0) + 1;
    attendance.totalDistance = (attendance.totalDistance || 0) + (isOutside && pointStatus === 'valid' && incrementalDistance >= 0.005 ? incrementalDistance : 0);
    attendance.distance = attendance.totalDistance;
    attendance.currentDistance = attendance.totalDistance;
    if (battery) attendance.battery = battery;

    // Also write to RawTrackingPoint (Enterprise tracking history) — dedupe by timestamp
    const existingRaw = await RawTrackingPoint.findOne({
      companyId: req.tenant.companyId,
      userId,
      sessionId: attendance._id,
      timestamp: now
    });
    const rawPoint = existingRaw || await RawTrackingPoint.create({
      companyId: req.tenant.companyId,
      userId,
      sessionId: attendance._id,
      tripId: attendance._id.toString(),
      deviceId: req.body.deviceId || 'unknown',
      location: { type: 'Point', coordinates: [longitude, latitude] },
      rawLatitude: latitude,
      rawLongitude: longitude,
      accuracy,
      speed,
      heading,
      altitude,
      battery,
      timestamp: now,
      status: pointStatus,
      isMock: req.body.isMocked
    });

    // Update Live Status
    let liveStatus = await LiveEmployeeStatus.findOne({ companyId: req.tenant.companyId, userId });
    if (!liveStatus) {
      liveStatus = new LiveEmployeeStatus({ companyId: req.tenant.companyId, userId });
    }

    liveStatus.lastLocation = rawPoint.location;
    liveStatus.currentSpeed = speed || 0;
    liveStatus.lastUpdate = now;
    liveStatus.totalDistanceToday = attendance.totalDistance;

    // Detect movement state based on speed
    const speedMs = speed || 0;
    const speedKmh = speedMs * 3.6;
    let moveState = 'Idle';
    if (speedKmh < 1) moveState = 'Idle';
    else if (speedKmh < 6) moveState = 'Walking';
    else if (speedKmh < 25) moveState = 'Bike';
    else if (speedKmh < 100) moveState = 'Vehicle';
    else moveState = 'Suspicious';

    liveStatus.movementState = moveState;
    liveStatus.currentStatus = 'online';
    if (battery) liveStatus.batteryLevel = battery;

    // Background Geocoding Check
    const currentCoords = rawPoint.location.coordinates;
    let shouldGeocode = false;

    if (!liveStatus.lastAddress) {
      shouldGeocode = true;
    } else {
      const lastGeocodedCoords = liveStatus.lastGeocodedLocation?.coordinates || liveStatus.lastLocation?.coordinates;
      if (lastGeocodedCoords) {
        const distSinceLastGeocode = geoService.calculateDistance(
          lastGeocodedCoords[1], lastGeocodedCoords[0],
          currentCoords[1], currentCoords[0]
        );
        const timeSinceLastGeocode = liveStatus.lastGeocodeTime ? (Date.now() - new Date(liveStatus.lastGeocodeTime).getTime()) / 1000 : Infinity;

        if (distSinceLastGeocode > 0.1 || timeSinceLastGeocode > 300) {
          shouldGeocode = true;
        }
      } else {
        shouldGeocode = true;
      }
    }

    if (shouldGeocode) {
      reverseGeocodeAsync(userId, rawPoint).catch(err => {
        console.error('[EnterpriseTracking] Background geocode from trackLocation failed:', err);
      });
    }

    await liveStatus.save();

    // Hook in automated notifications for geofence exit/entry
    try {
      const autoNotif = require('../services/autoNotificationService');
      const io = req.app.get('io');
      if (isOutside && !previousOutside) {
        autoNotif.triggerOutsideGeofence(userId, geofenceCheck?.matchedLocation?.name || office?.name || 'Office Main', io);
      } else if (!isOutside && previousOutside) {
        autoNotif.triggerGeofenceEntry(userId, geofenceCheck?.matchedLocation?.name || office?.name || 'Office Main', io);
      }
    } catch (e) {
      console.error('Geofence tracking notification hook failed:', e);
    }

    const io = req.app.get('io');
    const trackingRooms = require('../config/trackingRooms');
    const viewRoom = trackingRooms.userRoom(req.tenant.companyId, userId);
    if (io && trackingRooms.roomSize(io, viewRoom) > 0) {
      io.to(viewRoom).emit('locationUpdated', {
        companyId: req.tenant.companyId,
        userId,
        userName: req.user.name,
        latitude,
        longitude,
        address: liveStatus.lastAddress || 'Live Tracking...',
        time: now,
        totalDistance: attendance.totalDistance,
        isOutside
      });
    }

    res.status(200).json({ success: true, message: 'Location tracked', isOutside, totalDistance: attendance.totalDistance });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Get monthly attendance view
exports.getMonthlyView = async (req, res, next) => {
  try {
    const { month, year } = req.query;
    const userId = req.user.id;

    if (!month || !year) {
      return res.status(400).json({ success: false, message: 'Please provide month and year' });
    }

    const user = await User.findById(userId).select('+createdAt');
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });

    const joiningDate = user.createdAt ? getStartOfDayIST(new Date(user.createdAt)) : new Date(0);

    const startDate = createDateFromIST(parseInt(year), parseInt(month) - 1, 1, 0, 0, 0, 0);
    const endDate = createDateFromIST(parseInt(year), parseInt(month), 1, 0, 0, 0, 0);

    const attendance = await Attendance.find({
      companyId: req.tenant.companyId,
      user: userId,
      date: { $gte: startDate, $lt: endDate }
    }).sort('date');

    const summary = { present: 0, late: 0, halfDay: 0, absent: 0, onLeave: 0, totalWorkedHours: 0, totalBreakMinutes: 0 };


    const leaves = await Leave.find({
      companyId: req.tenant.companyId,
      user: userId,
      status: 'Approved',
      $or: [
        { startDate: { $gte: startDate, $lt: endDate } },
        { endDate: { $gte: startDate, $lt: endDate } }
      ]
    });

    const daysInMonth = new Date(year, month, 0).getDate();
    const dailyStatus = {};
    const now = new Date();

    const { getHolidayQueryForUser } = require('../services/holidayPolicyService');
    const userHolidayQuery = await getHolidayQueryForUser(req.tenant.companyId, userId, {
      status: 'active',
      // ±6h window so IST-midnight and UTC-midnight stored dates both match
      holiday_date: {
        $gte: new Date(startDate.getTime() - 6 * 60 * 60 * 1000),
        $lt: new Date(endDate.getTime() + 6 * 60 * 60 * 1000)
      }
    });
    const [settings, monthHolidays] = await Promise.all([
      CompanySetting.findOne({ companyId: req.tenant.companyId }),
      Holiday.find(userHolidayQuery)
    ]);

    const holidayMap = {};
    monthHolidays.forEach(h => {
      const hIST = getISTDateComponents(new Date(h.holiday_date));
      if (hIST.year === parseInt(year) && hIST.month + 1 === parseInt(month)) holidayMap[hIST.date] = h.holiday_name;
    });

    for (let i = 1; i <= daysInMonth; i++) {
      const d = new Date(Date.UTC(year, month - 1, i));
      const dayName = d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
      const isWeekOff = settings?.weeklyOffs?.includes(dayName);
      const holidayName = holidayMap[i];

      const nowIST = getISTDateComponents(now);
      const isFuture = (parseInt(year) > nowIST.year) ||
        (parseInt(year) === nowIST.year && parseInt(month) > (nowIST.month + 1)) ||
        (parseInt(year) === nowIST.year && parseInt(month) === (nowIST.month + 1) && i > nowIST.date);

      const isToday = (parseInt(year) === nowIST.year && parseInt(month) === (nowIST.month + 1) && i === nowIST.date);
      const isBeforeJoining = d.getTime() < joiningDate.getTime();

      let status = 'Absent';
      if (isFuture) status = 'Future';
      else if (isBeforeJoining) status = 'BeforeJoining';
      else if (holidayName) status = 'Holiday'; // a real punch below overrides this
      else if (isToday) status = 'Today';
      else if (isWeekOff) status = 'Week Off';

      let color = (isWeekOff || holidayName || isFuture || isBeforeJoining || isToday) ? 'transparent' : '#f43f5e';
      if (holidayName) color = '#8b5cf6'; // Violet for holidays
      if (isWeekOff) color = '#94a3b8'; // Slate for week offs

      dailyStatus[i] = { status, color, isWeekOff, isHoliday: !!holidayName, holidayName, isFuture, isToday, isBeforeJoining };
    }

    leaves.forEach(leave => {
      const revertedSet = new Set(Array.isArray(leave.revertedDateKeys) ? leave.revertedDateKeys : []);
      let start = new Date(leave.startDate);
      let end = new Date(leave.endDate);
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        const c = getISTDateComponents(d);
        const dayKey = `${c.year}-${String(c.month + 1).padStart(2, '0')}-${String(c.date).padStart(2, '0')}`;
        if (revertedSet.has(dayKey)) continue;
        if (c.month + 1 === parseInt(month) && c.year === parseInt(year)) {
          const day = c.date;
          if (dailyStatus[day] && !dailyStatus[day].isBeforeJoining) {
            dailyStatus[day] = { ...dailyStatus[day], status: 'On Leave', color: '#f59e0b', isFuture: false, isLeave: true, leaveName: leave.leaveType || '' };
            summary.onLeave++;
          }
        }
      }
    });

    attendance.forEach(record => {
      const day = getISTDateComponents(new Date(record.date)).date;
      const recordObj = record.toObject();
      let status = statsService.resolveStatus(recordObj, user);
      let color = '#10b981';
      if (status === 'Late' || status === 'Half Day') color = '#f59e0b';

      if (dailyStatus[day]) {
        if (dailyStatus[day].isLeave && recordObj.overrideLeave && status !== 'Leave' && status !== 'Leave(Half)') {
          summary.onLeave = Math.max(0, summary.onLeave - 1);
        }
        dailyStatus[day] = {
          ...dailyStatus[day],
          status,
          color,
          isLeave: recordObj.overrideLeave ? (status === 'Leave' || status === 'Leave(Half)') : dailyStatus[day].isLeave,
          isFuture: false,
          isBeforeJoining: false,
          punchIn: record.punchIn?.time,
          punchOut: record.punchOut?.time,
          punchInDetails: record.punchIn,
          punchOutDetails: record.punchOut,
          workingHours: record.workingHours,
          breaks: record.breaks
        };
        if (status === 'Present') summary.present++;
        else if (status === 'Late') summary.late++;
        else if (status === 'Half Day') summary.halfDay++;
        summary.totalWorkedHours += statsService.calculateWorkingHours(recordObj);
        summary.totalBreakMinutes += record.breaks?.reduce((acc, b) => acc + (b.duration || 0), 0) || 0;
      }
    });

    summary.absent = 0;
    for (let i = 1; i <= daysInMonth; i++) {
      const dayStatus = dailyStatus[i];
      if (dayStatus.status === 'Absent' && !dayStatus.isWeekOff && !dayStatus.isHoliday && !dayStatus.isBeforeJoining && !dayStatus.isFuture && !dayStatus.isToday) {
        summary.absent++;
      }
    }

    res.status(200).json({ success: true, data: { summary, dailyStatus, daysInMonth, monthName: new Date(year, month - 1).toLocaleString('default', { month: 'long' }) } });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

exports.toggleBreak = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const companyId = req.tenant.companyId;
    const { latitude, longitude, address, reason } = req.body || {};

    const [attendance, user] = await Promise.all([
      Attendance.findOne({ companyId, user: userId, "punchOut.time": { $exists: false } }).sort('-date'),
      User.findById(userId).populate('workingPlace').populate('shift'),
    ]);

    if (!attendance) {
      return res.status(400).json({ success: false, message: 'No active punch-in session found' });
    }

    const hasLat = latitude !== undefined && latitude !== null && latitude !== '';
    const hasLng = longitude !== undefined && longitude !== null && longitude !== '';
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (
      !hasLat ||
      !hasLng ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180 ||
      (lat === 0 && lng === 0)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Valid live GPS location is required to start or stop a break.',
      });
    }

    // Workplace geo-fence evaluation across assigned workplace AND all active company Locations
    const geofenceService = require('../services/geofenceService');
    const workplaceFences = await geofenceService.resolveUserGeofences(userId, companyId);

    if (workplaceFences.length === 0) {
      return res.status(400).json({
        success: false,
        outsideGeofence: true,
        message: 'Workplace geo-fence is not configured. Please contact HR/Admin.',
      });
    }

    let matchedOffice = null;
    let isInsideWorkplace = false;
    let minDistance = Infinity;
    let nearestFence = workplaceFences[0];
    for (const fence of workplaceFences) {
      const dist = calculateDistance(lat, lng, fence.latitude, fence.longitude);
      if (dist < minDistance) {
        minDistance = dist;
        nearestFence = fence;
      }
      if (dist <= fence.radius) {
        isInsideWorkplace = true;
        matchedOffice = fence;
        minDistance = dist;
        break;
      }
    }

    const now = new Date();
    const breaks = Array.isArray(attendance.breaks) ? attendance.breaks : [];
    // Any open break (PENDING or APPROVED) with a startTime is active immediately and can be stopped without waiting for approval
    const activeBreakIndex = breaks.findIndex(
      (b) => b && !b.endTime && (b.startTime || b.requestedAt) && b.status !== 'REJECTED'
    );

    // Compute current IST month break minutes (for 2-hour = 120 min monthly limit tracking)
    const nowIST = getISTDateComponents(now);
    const monthStart = createDateFromIST(nowIST.year, nowIST.month, 1, 0, 0, 0, 0);
    const monthEnd = createDateFromIST(nowIST.year, nowIST.month + 1, 1, 0, 0, 0, 0);
    const calcMonthlyBreakMins = async () => {
      const monthRecs = await Attendance.find({
        companyId,
        user: userId,
        date: { $gte: monthStart, $lt: monthEnd },
      }).select('breaks').lean();
      return monthRecs.reduce((sum, r) => {
        const daySum = (r.breaks || []).reduce((acc, b) => {
          if (!b || b.status === 'REJECTED') return acc;
          return acc + (Number(b.duration) || 0);
        }, 0);
        return sum + daySum;
      }, 0);
    };

    const rawManagerId = user?.reportsTo || user?.approver || null;
    const reportingManagerId = (rawManagerId && String(rawManagerId) !== String(userId)) ? rawManagerId : null;

    // ── STOP ACTIVE BREAK (No approval needed; MUST be inside workplace geo-fence; notify RM) ──
    if (activeBreakIndex !== -1) {
      if (!isInsideWorkplace) {
        return res.status(400).json({
          success: false,
          outsideGeofence: true,
          distanceMeters: Math.round(minDistance),
          allowedRadiusMeters: nearestFence.radius,
          message: `You are outside your workplace geo-fence (${Math.round(minDistance)}m from ${nearestFence.name}; allowed ${nearestFence.radius}m). Breaks can only be ended inside the workplace geo-fence area.`,
        });
      }

      const activeBreak = attendance.breaks[activeBreakIndex];
      const effectiveStart = activeBreak.startTime || activeBreak.requestedAt || now;
      if (!activeBreak.startTime) activeBreak.startTime = effectiveStart;
      activeBreak.endTime = now;
      const diffMs = Math.max(0, now.getTime() - new Date(effectiveStart).getTime());
      const durationMins = Math.max(1, Math.round(diffMs / 60000));
      activeBreak.duration = durationMins;
      activeBreak.status = 'COMPLETED';
      activeBreak.endLocation = {
        latitude: lat,
        longitude: lng,
        address: address || matchedOffice?.name || '',
      };

      // If total break time for the day exceeds 1 hour (60 mins) -> mark day as Half Day
      const dailyBreakMins = attendance.breaks.reduce((acc, b) => {
        if (!b || b.status === 'REJECTED') return acc;
        return acc + (Number(b.duration) || 0);
      }, 0);

      let markedHalfDay = false;
      if (dailyBreakMins > 60) {
        attendance.status = 'Half Day';
        attendance.isHalfDay = true;
        markedHalfDay = true;
      }

      attendance.markModified('breaks');
      await attendance.save();

      const monthlyBreakMins = await calcMonthlyBreakMins();
      const monthlyRemainingMins = Math.max(0, 120 - monthlyBreakMins);

      // Notify Reporting Manager ONLY (no approval required to stop break)
      const notifyManagerId = activeBreak.approver || reportingManagerId;
      if (notifyManagerId) {
        setImmediate(async () => {
          try {
            const notificationService = require('../services/notificationService');
            const io = req.app.get('io') || null;
            const halfDayNote = markedHalfDay ? ' Daily break exceeded 1 hr — status marked Half Day.' : '';
            await notificationService.createAndSendNotification({
              title: 'Employee Break Ended ⏱️',
              description: `${user?.name || 'An employee'} ended their break (${durationMins} min). Today: ${dailyBreakMins}m | Month: ${monthlyBreakMins}/120m.${halfDayNote}`,
              type: 'general notification',
              autoType: null,
              frequency: 'Instant',
              targetType: 'Specific Employees',
              employees: [notifyManagerId],
              companyId: companyId || null,
              isAuto: true,
              data: {
                attendanceId: String(attendance._id),
                notifyKind: 'BREAK_ENDED',
              },
            }, io);
          } catch (notifErr) {
            console.error('[Attendance] Break-ended manager notification failed:', notifErr.message);
          }
        });
      }

      return res.status(200).json({
        success: true,
        message: markedHalfDay
          ? `Break ended (${durationMins}m). Daily break exceeded 1 hr — today is marked Half Day.`
          : `Break ended (${durationMins}m). Monthly break used: ${monthlyBreakMins}/120m.`,
        dailyBreakMins,
        monthlyBreakMins,
        monthlyRemainingMins,
        markedHalfDay,
        data: attendance,
      });
    }

    // ── START BREAK (MUST be inside workplace geo-fence; timer starts immediately regardless of approval) ──
    if (!isInsideWorkplace) {
      return res.status(400).json({
        success: false,
        outsideGeofence: true,
        distanceMeters: Math.round(minDistance),
        allowedRadiusMeters: nearestFence.radius,
        message: `You are outside your workplace geo-fence (${Math.round(minDistance)}m from ${nearestFence.name}; allowed ${nearestFence.radius}m). Breaks can only be started inside the workplace geo-fence area.`,
      });
    }

    const cleanReason = String(reason || '').trim().slice(0, 500);
    if (cleanReason.length < 3) {
      return res.status(422).json({
        success: false,
        requireBreakReason: true,
        message: 'Please provide a reason for taking a break (at least 3 characters).',
      });
    }

    const monthlyBreakMins = await calcMonthlyBreakMins();
    const startLoc = {
      latitude: lat,
      longitude: lng,
      address: address || matchedOffice?.name || '',
    };

    if (reportingManagerId) {
      const mgr = await User.findById(reportingManagerId).select('name').lean();
      attendance.breaks.push({
        startTime: now,
        endTime: null,
        duration: 0,
        reason: cleanReason,
        status: 'PENDING',
        approver: reportingManagerId,
        approverName: mgr?.name || '',
        requestedAt: now,
        startLocation: startLoc,
      });
      attendance.markModified('breaks');
      await attendance.save();

      const newBreak = attendance.breaks[attendance.breaks.length - 1];
      setImmediate(async () => {
        try {
          const notificationService = require('../services/notificationService');
          const io = req.app.get('io') || null;
          await notificationService.createAndSendNotification({
            title: 'Break Approval Request ☕',
            description: `${user?.name || 'An employee'} started a break from workplace (timer running). Reason: ${cleanReason}. Open Other Approvals to approve or reject.`,
            type: 'general notification',
            autoType: null,
            frequency: 'Instant',
            targetType: 'Specific Employees',
            employees: [reportingManagerId],
            companyId: companyId || null,
            isAuto: true,
            data: {
              screen: 'OtherApprovals',
              attendanceId: String(attendance._id),
              breakId: String(newBreak?._id || ''),
              notifyKind: 'BREAK_START_REQUEST',
            },
          }, io);
        } catch (notifErr) {
          console.error('[Attendance] Break-request manager notification failed:', notifErr.message);
        }
      });

      return res.status(200).json({
        success: true,
        pendingApproval: true,
        message: `Break started (timer running) and sent to ${mgr?.name || 'Reporting Manager'} for approval. Stop within 1 hr inside workplace.`,
        monthlyBreakMins,
        monthlyRemainingMins: Math.max(0, 120 - monthlyBreakMins),
        data: attendance,
      });
    }

    // Fallback when user has no reporting manager: auto-start break immediately
    attendance.breaks.push({
      startTime: now,
      endTime: null,
      duration: 0,
      reason: cleanReason,
      status: 'APPROVED',
      requestedAt: now,
      decidedAt: now,
      startLocation: startLoc,
    });
    attendance.markModified('breaks');
    await attendance.save();

    return res.status(200).json({
      success: true,
      pendingApproval: false,
      message: 'Break started.',
      monthlyBreakMins,
      monthlyRemainingMins: Math.max(0, 120 - monthlyBreakMins),
      data: attendance,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Get break start approval requests assigned to the logged-in Reporting Manager
// @route   GET /api/attendance/break-approvals?status=PENDING|DECIDED
// @access  Private
exports.getBreakApprovals = async (req, res) => {
  try {
    const uid = req.user._id || req.user.id;
    const companyId = req.tenant?.companyId;
    const decided = String(req.query.status || 'PENDING').toUpperCase() === 'DECIDED';

    const matchStatus = decided ? { $in: ['APPROVED', 'REJECTED', 'COMPLETED'] } : 'PENDING';
    const docs = await Attendance.find({
      ...(companyId ? { companyId } : {}),
      breaks: { $elemMatch: { approver: uid, status: matchStatus } },
    })
      .populate('user', 'name employeeIdCode department designation')
      .select('companyId user date punchIn.time status breaks createdAt updatedAt')
      .sort({ date: -1, updatedAt: -1 })
      .limit(decided ? 100 : 200)
      .lean();

    const rows = [];
    for (const att of docs) {
      for (const br of att.breaks || []) {
        if (!br || String(br.approver) !== String(uid)) continue;
        if (decided && !['APPROVED', 'REJECTED', 'COMPLETED'].includes(br.status)) continue;
        if (!decided && br.status !== 'PENDING') continue;
        rows.push({
          _id: `${att._id}_${br._id}`,
          attendanceId: att._id,
          breakId: br._id,
          user: att.user,
          date: att.date,
          punchInTime: att.punchIn?.time || null,
          breakItem: br,
        });
      }
    }

    rows.sort((a, b) => {
      const ta = new Date(a.breakItem?.requestedAt || a.date || 0).getTime();
      const tb = new Date(b.breakItem?.requestedAt || b.date || 0).getTime();
      return decided ? tb - ta : ta - tb;
    });

    const pendingAgg = await Attendance.aggregate([
      {
        $match: {
          ...(companyId ? { companyId: new (require('mongoose').Types.ObjectId)(companyId) } : {}),
          breaks: { $elemMatch: { approver: new (require('mongoose').Types.ObjectId)(uid), status: 'PENDING' } },
        },
      },
      { $unwind: '$breaks' },
      {
        $match: {
          'breaks.approver': new (require('mongoose').Types.ObjectId)(uid),
          'breaks.status': 'PENDING',
        },
      },
      { $count: 'cnt' },
    ]);
    const pendingCount = pendingAgg[0]?.cnt || 0;

    return res.status(200).json({
      success: true,
      data: rows,
      pendingCount,
    });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Approve or Reject a break start request (Reporting Manager)
// @route   POST /api/attendance/break-approvals/:attendanceId/:breakId/decide
// @access  Private
exports.decideBreakRequest = async (req, res) => {
  try {
    const mongoose = require('mongoose');
    const { attendanceId, breakId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(attendanceId) || !mongoose.Types.ObjectId.isValid(breakId)) {
      return res.status(404).json({ success: false, message: 'Break request not found' });
    }
    const action = String(req.body?.action || '').trim().toUpperCase();
    if (!['APPROVE', 'REJECT'].includes(action)) {
      return res.status(422).json({ success: false, message: 'action must be APPROVE or REJECT' });
    }
    const remarks = String(req.body?.remarks || req.body?.reason || '').trim().slice(0, 500);
    if (action === 'REJECT' && remarks.length < 3) {
      return res.status(422).json({ success: false, message: 'Please enter a rejection reason (at least 3 characters).' });
    }

    const uid = req.user._id || req.user.id;
    const access = getOtherApprovalsRoleAccess(req.user);
    const companyId = access.isSuperAdmin ? null : req.tenant?.companyId;
    const attendance = await Attendance.findOne({ _id: attendanceId, ...(companyId ? { companyId } : {}) })
      .populate('user', 'name employeeIdCode department designation');
    if (!attendance) {
      return res.status(404).json({ success: false, message: 'Attendance record not found' });
    }

    const br = (attendance.breaks || []).find((b) => String(b._id) === String(breakId));
    if (!br) {
      return res.status(404).json({ success: false, message: 'Break request not found' });
    }
    if (String(attendance.user?._id || attendance.user) === String(uid)) {
      return res.status(403).json({ success: false, message: 'You cannot approve or reject your own break request.' });
    }
    const isAssignedApprover = String(br.approver) === String(uid);
    if (!isAssignedApprover && !access.canActionAll) {
      return res.status(403).json({
        success: false,
        message: access.isHRAdmin
          ? 'HR Admin has view-only access and cannot approve or reject this break request.'
          : 'Only the assigned Reporting Manager, Company Admin, or Super Admin can decide this break request.',
      });
    }
    if (br.status !== 'PENDING') {
      return res.status(409).json({ success: false, message: 'This break request has already been decided.' });
    }

    const now = new Date();
    const isApprove = action === 'APPROVE';
    br.status = isApprove ? 'APPROVED' : 'REJECTED';
    if (isApprove) {
      // Preserve original timer startTime from when the employee applied
      if (!br.startTime) {
        br.startTime = br.requestedAt || now;
      }
    } else if (!br.endTime && br.startTime) {
      // Stop running timer if rejected while still open
      br.endTime = now;
      const diffMs = Math.max(0, now.getTime() - new Date(br.startTime).getTime());
      br.duration = Math.max(1, Math.round(diffMs / 60000));
    }
    br.decidedAt = now;
    br.decidedBy = uid;
    br.decidedByName = req.user?.name || '';
    br.remarks = remarks;

    attendance.markModified('breaks');
    await attendance.save();

    // Notify employee of manager decision
    setImmediate(async () => {
      try {
        const notificationService = require('../services/notificationService');
        const io = req.app.get('io') || null;
        const empId = attendance.user?._id || attendance.user;
        await notificationService.createAndSendNotification({
          title: isApprove ? 'Break Approved ✅' : 'Break Request Rejected ❌',
          description: isApprove
            ? `${req.user?.name || 'Your Reporting Manager'} approved your break. Remember to stop your break inside workplace within 1 hr.`
            : `${req.user?.name || 'Your Reporting Manager'} rejected your break request. Reason: ${remarks}`,
          type: 'general notification',
          autoType: null,
          frequency: 'Instant',
          targetType: 'Specific Employees',
          employees: [empId],
          companyId: attendance.companyId || companyId || null,
          isAuto: true,
          data: {
            screen: 'Attendance',
            attendanceId: String(attendance._id),
            breakId: String(br._id),
            notifyKind: isApprove ? 'BREAK_APPROVED' : 'BREAK_REJECTED',
          },
        }, io);
      } catch (notifErr) {
        console.error('[Attendance] Break decision employee notification failed:', notifErr.message);
      }
    });

    return res.status(200).json({
      success: true,
      message: isApprove ? 'Break approved and started.' : 'Break request rejected.',
      data: attendance,
    });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Admin edit attendance record (punch-in time, punch-out time, status)
// @route   PUT /api/attendance/admin-edit/:attendanceId
// @access  Private/Admin
exports.adminEditAttendance = async (req, res) => {
  try {
    const { attendanceId } = req.params;
    const { punchInTime, punchOutTime, status, userId } = req.body;

    // Validate at least one field is being changed
    if (!punchInTime && !punchOutTime && !status) {
      return res.status(400).json({ success: false, message: 'No changes provided. Supply punchInTime, punchOutTime or status.' });
    }

    let attendance;
    const isSynthetic = attendanceId.startsWith('synthetic-');

    if (isSynthetic) {
      const dateStr = attendanceId.replace('synthetic-', '');
      const targetDate = new Date(dateStr + 'T00:00:00.000Z');
      const targetUserId = userId || req.user.id;

      attendance = await Attendance.findOne({ companyId: req.tenant.companyId, user: targetUserId, date: targetDate }).populate({
        path: 'user',
        populate: { path: 'shift' }
      });

      if (!attendance) {
        const User = require('../models/User');
        const user = await User.findById(targetUserId).populate('shift');
        if (!user) {
          return res.status(404).json({ success: false, message: 'User not found' });
        }

        attendance = new Attendance({
          companyId: req.tenant.companyId,
          user: user, // Keep it populated for resolveStatus and calculateWorkingHours calls
          date: targetDate,
          status: status || 'Present',
          shiftInfo: user.shift ? {
            name: user.shift.name,
            startTime: user.shift.startTime,
            endTime: user.shift.endTime,
            requiredHours: user.shift.workingHours,
            gracePeriod: user.shift.gracePeriod,
            halfDayAfter: user.shift.halfDayAfter
          } : undefined
        });
      }
    } else {
      const mongoose = require('mongoose');
      if (!mongoose.Types.ObjectId.isValid(attendanceId)) {
        return res.status(400).json({ success: false, message: 'Invalid attendance ID' });
      }

      attendance = await Attendance.findOne({ _id: attendanceId, companyId: req.tenant.companyId }).populate({
        path: 'user',
        populate: { path: 'shift' }
      });
    }

    if (!attendance) {
      return res.status(404).json({ success: false, message: 'Attendance record not found' });
    }

    // Strict business rule: Only one time (either Punch In or Punch Out) can be modified per request
    if (punchInTime !== undefined && punchOutTime !== undefined && punchInTime !== '' && punchOutTime !== '') {
      return res.status(400).json({ success: false, message: 'Only one time (either Punch In or Punch Out) can be changed at a time.' });
    }

    // --- Apply punch-in time change ---
    if (punchInTime) {
      // punchInTime arrives as "HH:mm" (24-hour) on the attendance date in IST
      const [h, m] = punchInTime.split(':').map(Number);
      if (isNaN(h) || isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) {
        return res.status(400).json({ success: false, message: 'Invalid punch-in time format. Use HH:mm (24-hour).' });
      }

      // Build a full IST datetime for that attendance date at HH:mm
      const attDate = new Date(attendance.date);
      const istComponents = getISTDateComponents(attDate);
      const newPunchIn = createDateFromIST(istComponents.year, istComponents.month, istComponents.date, h, m, 0, 0);

      if (!attendance.punchIn) attendance.punchIn = {};
      attendance.punchIn.time = newPunchIn;
      attendance.markModified('punchIn');
    } else if (punchInTime === '') {
      // Clear punch-in time if explicitly passed as empty string
      if (attendance.punchIn) {
        attendance.punchIn.time = undefined;
        attendance.markModified('punchIn');
      }
    }

    // --- Apply punch-out time change ---
    if (punchOutTime) {
      const [h, m] = punchOutTime.split(':').map(Number);
      if (isNaN(h) || isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) {
        return res.status(400).json({ success: false, message: 'Invalid punch-out time format. Use HH:mm (24-hour).' });
      }

      const attDate = new Date(attendance.date);
      const istComponents = getISTDateComponents(attDate);
      let newPunchOut = createDateFromIST(istComponents.year, istComponents.month, istComponents.date, h, m, 0, 0);

      // If punch-out appears to be before punch-in (night shift / next-day scenario), push to next day
      if (attendance.punchIn?.time && newPunchOut <= new Date(attendance.punchIn.time)) {
        newPunchOut = new Date(newPunchOut.getTime() + 24 * 60 * 60 * 1000);
      }

      if (!attendance.punchOut) attendance.punchOut = {};
      attendance.punchOut.time = newPunchOut;
      attendance.markModified('punchOut');
    } else if (punchOutTime === '') {
      // Clear punch-out time if explicitly passed as empty string
      if (attendance.punchOut) {
        attendance.punchOut.time = undefined;
        attendance.markModified('punchOut');
      }
    }

    // --- IMPORTANT: capture recordObj AFTER all time mutations so recalculations use new values ---
    const user = attendance.user;
    const recordObj = attendance.toObject();
    const ALL_STATUSES = ['Present', 'Late', 'Half Day', 'Absent', 'Leave', 'Leave(Half)', 'Holiday', 'Week Off', 'Neutral'];

    if (status && ALL_STATUSES.includes(status)) {
      // Admin explicitly overrides status — honour it directly
      attendance.status = status;
      attendance.isLate = status === 'Late';
      attendance.isHalfDay = status === 'Half Day' || status === 'Leave(Half)';
      attendance.isManualOverride = true;
      attendance.overrideLeave = status !== 'Leave' && status !== 'Leave(Half)';
    } else if (status === '' || status === null) {
      attendance.isManualOverride = false;
      attendance.overrideLeave = false;
      if (attendance.punchIn?.time) {
        const resolvedStatus = statsService.resolveStatus({ ...recordObj, isManualOverride: false, status: undefined }, user);
        attendance.status = resolvedStatus;
        attendance.isLate = resolvedStatus === 'Late';
        attendance.isHalfDay = resolvedStatus === 'Half Day';
      }
    } else if (attendance.punchIn?.time && !attendance.isManualOverride) {
      // Auto-recalculate status from updated times using canonical service
      const resolvedStatus = statsService.resolveStatus(recordObj, user);
      attendance.status = resolvedStatus;
      attendance.isLate = resolvedStatus === 'Late';
      attendance.isHalfDay = resolvedStatus === 'Half Day';
    }

    // Recalculate working hours using canonical service (with updated punchIn/punchOut)
    attendance.workingHours = statsService.calculateWorkingHours(recordObj);

    // Update lateTime field
    if (attendance.isLate && statsService.calculateLateTime) {
      attendance.lateTime = statsService.calculateLateTime(recordObj, user?.shift);
    } else {
      attendance.lateTime = 0;
    }

    await attendance.save();

    // Re-fetch the full record with populated relations to return fresh data
    const updated = await Attendance.findById(attendance._id).populate({
      path: 'user',
      select: 'name email mobile department designation profileImage shift',
      populate: { path: 'shift' }
    });

    return res.status(200).json({
      success: true,
      message: 'Attendance record updated successfully. All stats and reports have been recalculated.',
      data: updated
    });

  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Update GPS status and notify admin if disabled
// @route   POST /api/attendance/gps-status
// @access  Private
exports.gpsStatusUpdate = async (req, res, next) => {
  try {
    const { gpsEnabled } = req.body;
    const userId = req.user.id;
    const io = req.app.get('io');

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // Update LiveEmployeeStatus signal quality/status
    const liveStatus = await LiveEmployeeStatus.findOne({ companyId: req.tenant.companyId, userId });
    if (liveStatus) {
      liveStatus.signalQuality = gpsEnabled ? 'strong' : 'lost';
      liveStatus.currentStatus = gpsEnabled ? 'online' : 'offline';
      liveStatus.lastUpdate = new Date();
      await liveStatus.save();
    }

    if (!gpsEnabled) {
      // Trigger notification to admin
      const notificationService = require('../services/notificationService');
      await notificationService.createAndSendNotification({
        title: 'Location Service Disabled 🚨',
        description: `Employee ${user.name} (${user.email}) has turned off their device location service or revoked permissions.`,
        type: 'emergency notification',
        frequency: 'Instant',
        targetType: 'Role-based Employees',
        targetRole: 'admin',
        companyId: user.companyId || req.tenant?.companyId || null,
        isAuto: false
      }, io);
    }

    res.status(200).json({ success: true });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Upload punch selfie (WebP conversion)
// @route   POST /api/attendance/upload-selfie
// @access  Private
exports.uploadPunchSelfie = async (req, res, next) => {
  try {
    const { attendanceId, type, selfie } = req.body;
    const userId = req.user.id;

    if (!attendanceId || !selfie || selfie === 'skipped' || selfie === 'pending_background_upload' || (typeof selfie === 'string' && (selfie.startsWith('file://') || selfie.startsWith('content://')))) {
      return res.status(400).json({ success: false, message: 'Missing attendanceId or valid selfie payload' });
    }

    const targetField = type === 'punchOut' ? 'punchOut.selfie' : 'punchIn.selfie';

    // Upload to Cloudinary with WebP conversion
    const selfieData = await uploadToCloudinary(selfie, 'hrms/attendance/selfies');
    if (selfieData?.url) {
      await Attendance.updateOne(
        { _id: attendanceId, user: userId },
        { $set: { [targetField]: selfieData.url } }
      );
      console.log(`[Attendance] Selfie WebP upload completed for ${targetField}:`, selfieData.url);
      return res.status(200).json({ success: true, url: selfieData.url, message: 'Selfie uploaded successfully' });
    }

    return res.status(500).json({ success: false, message: 'Failed to upload selfie' });
  } catch (err) {
    console.error(`[Attendance] Selfie upload error:`, err.message);
    res.status(500).json({ success: false, message: err.message });
  }
};

/**
 * @desc    Export styled Attendance Performance Report as Excel (.xlsx) matching Petty Cash Excel UI
 * @route   POST /api/attendance/reports/export-excel
 * @access  Private/Admin
 */
exports.exportAttendanceReportExcel = async (req, res) => {
  try {
    const { buildStyledTableWorkbook, formatReadableDate } = require('../utils/styledExcelBuilder');
    const reportType = String(req.body?.reportType || 'Present Timing Sheet').trim();
    const startDate = req.body?.startDate || '';
    const endDate = req.body?.endDate || '';
    const rawRows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    const isPresentSheet = reportType === 'Present Timing Sheet';

    const rangeLabel = startDate && endDate
      ? `Period: ${formatReadableDate(startDate)} to ${formatReadableDate(endDate)}`
      : '';
    const subtitle = [rangeLabel, `Total Records: ${rawRows.length}`].filter(Boolean).join('   |   ');

    let columns;
    let rows;
    let kpis;

    if (isPresentSheet) {
      let presentCnt = 0;
      let absentCnt = 0;
      let otherCnt = 0;
      rows = rawRows.map((r, idx) => {
        const st = String(r.status || '—');
        const stUpper = st.toUpperCase();
        if (stUpper.includes('PRESENT')) presentCnt += 1;
        else if (stUpper.includes('ABSENT')) absentCnt += 1;
        else otherCnt += 1;
        return {
          srNo: idx + 1,
          date: formatReadableDate(r.date),
          name: r.name || '—',
          mobile: r.mobile || '—',
          shift: r.shift || '—',
          status: st,
          checkIn: r.checkIn || '—',
          checkOut: r.checkOut || '—',
          dayWorked: r.dayWorked || '—',
        };
      });
      columns = [
        { header: 'Sr No', key: 'srNo', width: 8, align: 'center' },
        { header: 'Date', key: 'date', width: 18, align: 'center', bold: true },
        { header: 'Employee Name', key: 'name', width: 26, bold: true },
        { header: 'Mobile', key: 'mobile', width: 16, align: 'center' },
        { header: 'Shift', key: 'shift', width: 18, align: 'center' },
        { header: 'Status', key: 'status', width: 16, align: 'center', isStatus: true },
        { header: 'Check-In (Location)', key: 'checkIn', width: 36, wrapText: true },
        { header: 'Check-Out (Location)', key: 'checkOut', width: 36, wrapText: true },
        { header: 'Day Worked', key: 'dayWorked', width: 16, align: 'center', bold: true },
      ];
      kpis = [
        { label: 'Total Records', value: rows.length, color: 'FF0F172A' },
        { label: 'Present', value: presentCnt, color: 'FF047857' },
        { label: 'Absent', value: absentCnt, color: 'FFBE123C' },
        { label: 'Half Day / Leave / Other', value: otherCnt, color: 'FFB45309' },
      ];
    } else {
      let totalBreaks = 0;
      rows = rawRows.map((r, idx) => {
        const bCnt = Number(r.breaksCount || 0);
        totalBreaks += Number.isFinite(bCnt) ? bCnt : 0;
        return {
          srNo: idx + 1,
          date: formatReadableDate(r.date),
          name: r.name || '—',
          mobile: r.mobile || '—',
          shift: r.shift || '—',
          dayWorked: r.dayWorked || '—',
          breaksCount: bCnt,
          totalBreakTime: r.totalBreakTime || '0h 0m',
          breaksDetails: r.breaksDetails || 'No breaks',
        };
      });
      columns = [
        { header: 'Sr No', key: 'srNo', width: 8, align: 'center' },
        { header: 'Date', key: 'date', width: 18, align: 'center', bold: true },
        { header: 'Employee Name', key: 'name', width: 26, bold: true },
        { header: 'Mobile', key: 'mobile', width: 16, align: 'center' },
        { header: 'Shift', key: 'shift', width: 18, align: 'center' },
        { header: 'Day Worked', key: 'dayWorked', width: 16, align: 'center', bold: true },
        { header: 'Breaks Count', key: 'breaksCount', width: 15, align: 'center', bold: true },
        { header: 'Total Break Time', key: 'totalBreakTime', width: 18, align: 'center' },
        { header: 'Breaks Details', key: 'breaksDetails', width: 42, wrapText: true },
      ];
      kpis = [
        { label: 'Total Records', value: rows.length, color: 'FF0F172A' },
        { label: 'Total Breaks Taken', value: totalBreaks, color: 'FF4338CA' },
      ];
    }

    const wb = await buildStyledTableWorkbook({
      sheetName: isPresentSheet ? 'Present Timing Sheet' : 'Break & Work Timing',
      title: `Attendance Report — ${reportType}`,
      subtitle,
      kpis,
      columns,
      rows,
    });

    const safeFile = reportType.replace(/&/g, 'and').replace(/\s+/g, '_');
    const filename = `${safeFile}_${startDate || 'report'}_to_${endDate || 'today'}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('[Attendance] Excel export error:', err.message);
    if (res.headersSent) return res.end();
    res.status(500).json({ success: false, message: err.message || 'Failed to export Excel report' });
  }
};



