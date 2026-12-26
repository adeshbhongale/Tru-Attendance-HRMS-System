const mongoose = require('mongoose');
const OutstationSession = require('../models/OutstationSession');
const OutstationRequest = require('../models/OutstationRequest');
const Attendance = require('../models/Attendance');
const User = require('../models/User');
const Location = require('../models/Location');
const { getISTDateComponents, createDateFromIST } = require('../utils/timezone');

function isBeforeMorningCutoffIST(date = new Date(), returnCutoffTime = '10:00') {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return false;
  const ist = getISTDateComponents(d);
  const { minutes } = parseCutoffTime(returnCutoffTime || '10:00', '10:00');
  return (ist.hour * 60 + ist.minute) < minutes;
}

function diffDaysDateKeys(fromKey, toKey) {
  if (!fromKey || !toKey || !/^\d{4}-\d{2}-\d{2}$/.test(fromKey) || !/^\d{4}-\d{2}-\d{2}$/.test(toKey)) return 0;
  const [y1, m1, d1] = fromKey.split('-').map(Number);
  const [y2, m2, d2] = toKey.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

const DEFAULT_OUTSTATION_RULES = {
  enabled: true,
  requestDistanceKm: 50,
  distanceThresholdKm: 150,
  cutoffTime: '14:00',
  afterCutoffFoodLimit: 200,
  returnZeroFoodCutoffTime: '10:00',
  postCloseClaimDays: 2,
  nearWorkplaceRadiusMeters: 2000,
  exemptLevels: undefined,
};

const AVP_EXCLUDE_RE = /(^|[\s_\-/])(avp|assistant[\s_\-]*vice[\s_\-]*president|associate[\s_\-]*vice[\s_\-]*president|asst\.?[\s_\-]*vp|asst\.?[\s_\-]*vice[\s_\-]*president)($|[\s_\-/])/i;
const DEFAULT_EXEMPT_LEVEL_RE = /(^|[\s_\-/])(vp|vice[\s_\-]*president|ceo|chief[\s_\-]*executive[\s_\-]*officer|bod|board[\s_\-]*of[\s_\-]*directors?)($|[\s_\-/])/i;
const BOD_RE = /(^|[\s_\-/])(bod|board[\s_\-]*of[\s_\-]*directors?)($|[\s_\-/])/i;

function isBodUser(user) {
  if (!user || typeof user !== 'object') return false;
  const levelObj = user.levelRef && typeof user.levelRef === 'object' ? user.levelRef : null;
  const labels = [
    levelObj?.name,
    levelObj?.code,
    user.levelName,
    user.designation,
    user.role,
    user.roleCode,
  ].map((v) => String(v || '').trim()).filter(Boolean);
  return labels.some((l) => BOD_RE.test(l));
}

const CONFIG_CACHE_TTL_MS = 30 * 1000;
const configCache = new Map();
const ACTIVE_SESSION_CACHE_TTL_MS = 5 * 60 * 1000;
const activeSessionCache = new Map();

const activeSessionCacheKey = (companyId, userId) => `${String(companyId)}:${String(userId)}`;

function cacheActiveSession(companyId, userId, session) {
  if (!companyId || !userId || !session) return;
  activeSessionCache.set(activeSessionCacheKey(companyId, userId), {
    session,
    maxDistanceKm: Number(session.maxDistanceKm || session.startDistanceKm || 0),
    expiresAt: Date.now() + ACTIVE_SESSION_CACHE_TTL_MS,
  });
}

function invalidateActiveSessionCache(companyId, userId) {
  if (!companyId || !userId) {
    activeSessionCache.clear();
    return;
  }
  activeSessionCache.delete(activeSessionCacheKey(companyId, userId));
}

const pad2 = (n) => String(n).padStart(2, '0');

function toISTDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const ist = getISTDateComponents(d);
  return `${ist.year}-${pad2(ist.month + 1)}-${pad2(ist.date)}`;
}

function addDaysToDateKey(dateKey, days) {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return '';
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + (Number(days) || 0)));
  return dt.toISOString().slice(0, 10);
}

function parseCutoffTimeStrict(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().toUpperCase();
  if (!s) return null;
  // Match 24h HH:mm
  const m24 = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    const h = Number(m24[1]);
    const min = Number(m24[2]);
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      return { hhmm: `${pad2(h)}:${pad2(min)}`, minutes: h * 60 + min };
    }
  }
  // Match 12h h:mm AM/PM
  const m12 = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
  if (m12) {
    let h = Number(m12[1]);
    const min = Number(m12[2]);
    const ampm = m12[3];
    if (h >= 1 && h <= 12 && min >= 0 && min <= 59) {
      if (ampm === 'PM' && h !== 12) h += 12;
      if (ampm === 'AM' && h === 12) h = 0;
      return { hhmm: `${pad2(h)}:${pad2(min)}`, minutes: h * 60 + min };
    }
  }
  return null;
}

function parseCutoffTime(raw = '14:00', fallback = '14:00') {
  return parseCutoffTimeStrict(raw) || parseCutoffTimeStrict(fallback) || { hhmm: '14:00', minutes: 14 * 60 };
}

function formatCutoffTime12h(raw = '14:00') {
  const { hhmm } = parseCutoffTime(raw);
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad2(m)} ${suffix}`;
}

function isAfterCutoffIST(date = new Date(), cutoffTime = '14:00') {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return false;
  const ist = getISTDateComponents(d);
  const { minutes } = parseCutoffTime(cutoffTime);
  const nowMinutes = ist.hour * 60 + ist.minute;
  return nowMinutes >= minutes;
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  if ([lat1, lng1, lat2, lng2].some((v) => v === null || v === undefined || !Number.isFinite(Number(v)))) {
    return Infinity;
  }
  const R = 6371e3;
  const p1 = (Number(lat1) * Math.PI) / 180;
  const p2 = (Number(lat2) * Math.PI) / 180;
  const dp = ((Number(lat2) - Number(lat1)) * Math.PI) / 180;
  const dl = ((Number(lng2) - Number(lng1)) * Math.PI) / 180;
  const a = Math.sin(dp / 2) * Math.sin(dp / 2)
    + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function resolveOutstationRules(policy = null) {
  const raw = policy?.outstationRules || {};
  const enabled = raw.enabled !== false;
  const kmNum = Number(raw.distanceThresholdKm);
  const distanceThresholdKm = Number.isFinite(kmNum) && kmNum >= 1 ? Math.round(kmNum * 100) / 100 : DEFAULT_OUTSTATION_RULES.distanceThresholdKm;
  const reqKmNum = Number(raw.requestDistanceKm);
  const requestDistanceKm = Number.isFinite(reqKmNum) && reqKmNum >= 1
    ? Math.round(reqKmNum * 100) / 100
    : Math.min(DEFAULT_OUTSTATION_RULES.requestDistanceKm, distanceThresholdKm);
  const parsedCutoff = parseCutoffTime(raw.cutoffTime || DEFAULT_OUTSTATION_RULES.cutoffTime);
  const parsedReturnCutoff = parseCutoffTime(raw.returnZeroFoodCutoffTime || DEFAULT_OUTSTATION_RULES.returnZeroFoodCutoffTime);
  const afterNum = Number(raw.afterCutoffFoodLimit);
  const afterCutoffFoodLimit = Number.isFinite(afterNum) && afterNum >= 0 ? Math.round(afterNum * 100) / 100 : DEFAULT_OUTSTATION_RULES.afterCutoffFoodLimit;
  const graceNum = Number(raw.postCloseClaimDays);
  const postCloseClaimDays = Number.isInteger(graceNum) && graceNum >= 0 && graceNum <= 30 ? graceNum : DEFAULT_OUTSTATION_RULES.postCloseClaimDays;
  const nearNum = Number(raw.nearWorkplaceRadiusMeters);
  const nearWorkplaceRadiusMeters = Number.isFinite(nearNum) && nearNum >= 100 ? Math.round(nearNum) : DEFAULT_OUTSTATION_RULES.nearWorkplaceRadiusMeters;
  const exemptLevels = Array.isArray(raw.exemptLevels) ? raw.exemptLevels : undefined;

  return {
    enabled,
    requestDistanceKm,
    requestDistanceMeters: Math.round(requestDistanceKm * 1000),
    distanceThresholdKm,
    distanceThresholdMeters: Math.round(distanceThresholdKm * 1000),
    cutoffTime: parsedCutoff.hhmm,
    cutoffMinutes: parsedCutoff.minutes,
    cutoffLabel: formatCutoffTime12h(parsedCutoff.hhmm),
    afterCutoffFoodLimit,
    returnZeroFoodCutoffTime: parsedReturnCutoff.hhmm,
    returnZeroFoodCutoffMinutes: parsedReturnCutoff.minutes,
    returnZeroFoodCutoffLabel: formatCutoffTime12h(parsedReturnCutoff.hhmm),
    postCloseClaimDays,
    nearWorkplaceRadiusMeters,
    exemptLevels,
  };
}

function isDefaultExemptLevelName(raw) {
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

function isUserOutstationExempt(user, outstationRules = {}) {
  if (!user || typeof user !== 'object') return false;
  const levelObj = user.levelRef && typeof user.levelRef === 'object' ? user.levelRef : null;
  const userLevelId = levelObj?._id ? String(levelObj._id) : (user.levelRef ? String(user.levelRef) : null);
  const userLevelNumber = levelObj?.levelNumber !== undefined && levelObj?.levelNumber !== null
    ? Number(levelObj.levelNumber)
    : (user.levelNumber !== undefined && user.levelNumber !== null
      ? Number(user.levelNumber)
      : (user.roleLevel !== undefined && user.roleLevel !== null ? Number(user.roleLevel) : null));
  const candidateLabels = [
    levelObj?.name,
    user.levelName,
    user.designation,
    user.role,
    user.roleCode,
  ].map((v) => String(v || '').trim()).filter(Boolean);

  const configured = outstationRules?.exemptLevels;
  if (!Array.isArray(configured)) {
    return candidateLabels.some(isDefaultExemptLevelName);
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
      if (!AVP_EXCLUDE_RE.test(entry.name)) {
        if (/^(vp|vice[\s_-]*president)$/i.test(entry.name) && candidateLabels.some((l) => !AVP_EXCLUDE_RE.test(l) && /(^|[\s_\-/])(vp|vice[\s_\-]*president)($|[\s_\-/])/i.test(l))) return true;
        if (/^(ceo|chief[\s_-]*executive[\s_-]*officer)$/i.test(entry.name) && candidateLabels.some((l) => /(^|[\s_\-/])(ceo|chief[\s_\-]*executive[\s_\-]*officer)($|[\s_\-/])/i.test(l))) return true;
        if (/^(bod|board[\s_-]*of[\s_-]*directors?)$/i.test(entry.name) && candidateLabels.some((l) => /(^|[\s_\-/])(bod|board[\s_\-]*of[\s_\-]*directors?)($|[\s_\-/])/i.test(l))) return true;
      }
    }
    return false;
  });
}

function invalidateCompanyOutstationConfig(companyId) {
  if (!companyId) {
    configCache.clear();
    return;
  }
  configCache.delete(String(companyId));
}

async function getCompanyOutstationConfig(companyId) {
  if (!companyId || !mongoose.Types.ObjectId.isValid(String(companyId))) {
    return resolveOutstationRules(null);
  }
  const key = String(companyId);
  const cached = configCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  let policy = null;
  try {
    const ExpensePolicy = mongoose.models.ExpensePolicy || require('../modules/hr/expense/models/ExpensePolicy');
    policy = await ExpensePolicy.findOne({ companyId: new mongoose.Types.ObjectId(key), status: 'active' })
      .sort({ effectiveFrom: -1, createdAt: -1 })
      .select('outstationRules')
      .lean();
    if (!policy) {
      policy = await ExpensePolicy.findOne({ companyId: new mongoose.Types.ObjectId(key) })
        .sort({ createdAt: -1 })
        .select('outstationRules')
        .lean();
    }
  } catch (_) {
    policy = null;
  }
  const resolved = resolveOutstationRules(policy);
  configCache.set(key, { value: resolved, expiresAt: Date.now() + CONFIG_CACHE_TTL_MS });
  return resolved;
}

async function getActiveSession(companyId, userId) {
  if (!companyId || !userId) return null;
  return OutstationSession.findOne({
    companyId,
    userId,
    status: 'ACTIVE',
  }).lean();
}

/**
 * Automatically activate (or update max distance of) an OutstationSession when
 * road distance >= company's dynamic threshold. Never creates duplicates.
 */
async function activateOutstationIfNeeded({
  companyId,
  userId,
  distanceMeters,
  timestamp = new Date(),
  source = 'PUNCH_IN',
  attendanceId = null,
  config = null,
}) {
  if (!companyId || !userId) return { activated: false, session: null, config: config || resolveOutstationRules(null) };
  const cfg = config || await getCompanyOutstationConfig(companyId);
  const distM = Number(distanceMeters);
  if (!Number.isFinite(distM) || distM < cfg.distanceThresholdMeters) {
    const existing = await getActiveSession(companyId, userId);
    return { activated: false, isOutstation: Boolean(existing), session: existing, config: cfg };
  }

  const distKm = Math.round(distM / 1000);
  // Fast RAM hit for repeated live-tracking batches while already known ACTIVE with no new max distance
  const cachedActive = activeSessionCache.get(activeSessionCacheKey(companyId, userId));
  if (cachedActive && cachedActive.expiresAt > Date.now() && distKm <= cachedActive.maxDistanceKm) {
    return { activated: false, isOutstation: true, session: cachedActive.session, config: cfg };
  }

  const existing = await OutstationSession.findOne({ companyId, userId, status: 'ACTIVE' });
  if (existing) {
    if (distKm > (existing.maxDistanceKm || 0)) {
      existing.maxDistanceKm = distKm;
      await existing.save().catch(() => {});
    }
    const existingObj = existing.toObject();
    cacheActiveSession(companyId, userId, existingObj);
    return { activated: false, isOutstation: true, session: existingObj, config: cfg };
  }

  const ts = timestamp instanceof Date && !Number.isNaN(timestamp.getTime()) ? timestamp : new Date();
  const startedDateIST = toISTDateKey(ts);
  const startedAfterCutoff = isAfterCutoffIST(ts, cfg.cutoffTime);

  try {
    const created = await OutstationSession.create({
      companyId,
      userId,
      status: 'ACTIVE',
      startedAt: ts,
      startedDateIST,
      startedAfterCutoff,
      cutoffTimeUsed: cfg.cutoffTime,
      afterCutoffLimitSnapshot: cfg.afterCutoffFoodLimit,
      thresholdKmUsed: cfg.distanceThresholdKm,
      startDistanceKm: distKm,
      maxDistanceKm: distKm,
      startSource: source,
      startAttendanceId: attendanceId || null,
    });
    const createdObj = created.toObject();
    cacheActiveSession(companyId, userId, createdObj);
    // Auto-resolve any stale PENDING OutstationRequest now that employee crossed the auto-outstation threshold
    try {
      await OutstationRequest.updateMany(
        { companyId, userId, status: 'PENDING' },
        {
          $set: {
            status: 'APPROVED',
            decidedByName: 'System (Auto Outstation)',
            decidedAt: ts,
            decisionRemarks: `Auto-converted upon crossing ${cfg.distanceThresholdKm} km outstation threshold`,
            sessionId: created._id,
          },
        }
      );
    } catch (_) {}
    return { activated: true, isOutstation: true, session: createdObj, config: cfg };
  } catch (err) {
    // Handle race condition on partial unique index gracefully
    if (err && err.code === 11000) {
      const raced = await getActiveSession(companyId, userId);
      if (raced) cacheActiveSession(companyId, userId, raced);
      return { activated: false, isOutstation: Boolean(raced), session: raced, config: cfg };
    }
    throw err;
  }
}

/**
 * Close any ACTIVE OutstationSession for the user, compute the post-close claim window,
 * and sync today's Attendance, LiveEmployeeStatus, RAM trackingCache, and Socket.IO alert.
 */
async function closeActiveOutstation({
  companyId,
  userId,
  reason = 'WORKPLACE_PUNCH_IN',
  timestamp = new Date(),
  effectiveDateIST = null,
  effectiveTimeIST = null,
  io = null,
  userName = '',
  config = null,
}) {
  if (!companyId || !userId) return { closed: false, session: null };
  const cfg = config || await getCompanyOutstationConfig(companyId);
  const active = await OutstationSession.findOne({ companyId, userId, status: 'ACTIVE' });
  if (!active) return { closed: false, session: null };

  const ts = timestamp instanceof Date && !Number.isNaN(timestamp.getTime()) ? timestamp : new Date();
  const actualTodayIST = toISTDateKey(ts);
  const closedDateIST = (effectiveDateIST && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDateIST))
    ? effectiveDateIST
    : actualTodayIST;
  const isBackdatedClose = closedDateIST < actualTodayIST;
  const claimWindowEndDateIST = addDaysToDateKey(closedDateIST, cfg.postCloseClaimDays);

  let effectiveClosedAt = ts;
  let closedBeforeMorningCutoff = false;
  const timeMatch = typeof effectiveTimeIST === 'string'
    ? effectiveTimeIST.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/)
    : null;

  if (timeMatch) {
    const [cy, cm, cd] = closedDateIST.split('-').map(Number);
    effectiveClosedAt = createDateFromIST(cy, cm - 1, cd, Number(timeMatch[1]), Number(timeMatch[2]), 0);
    closedBeforeMorningCutoff = isBeforeMorningCutoffIST(effectiveClosedAt, cfg.returnZeroFoodCutoffTime);
  } else if (isBackdatedClose) {
    const [cy, cm, cd] = closedDateIST.split('-').map(Number);
    effectiveClosedAt = createDateFromIST(cy, cm - 1, cd, 18, 0, 0);
    closedBeforeMorningCutoff = false;
  } else {
    closedBeforeMorningCutoff = isBeforeMorningCutoffIST(ts, cfg.returnZeroFoodCutoffTime);
  }

  active.status = 'CLOSED';
  active.closedAt = effectiveClosedAt;
  active.closedDateIST = closedDateIST;
  active.closedReason = reason;
  active.claimWindowEndDateIST = claimWindowEndDateIST;
  active.closedBeforeMorningCutoff = closedBeforeMorningCutoff;
  active.returnCutoffTimeUsed = cfg.returnZeroFoodCutoffTime;
  active.closedByAdminBackdate = reason === 'ADMIN_CLOSED' && isBackdatedClose;
  await active.save();
  invalidateActiveSessionCache(companyId, userId);

  // Sync today's Attendance record
  try {
    const ist = getISTDateComponents(ts);
    const todayUtc = new Date(Date.UTC(ist.year, ist.month, ist.date));
    await Attendance.updateMany(
      { companyId, user: userId, date: todayUtc, isOutstation: true },
      { $set: { isOutstation: false, outstationDistanceKm: 0, outstationReturnedAt: ts } }
    );
  } catch (_) {}

  // Sync LiveEmployeeStatus DB + RAM trackingCache + Socket.IO admin alert
  try {
    const { LiveEmployeeStatus } = require('../models/Tracking');
    if (LiveEmployeeStatus) {
      await LiveEmployeeStatus.findOneAndUpdate(
        { companyId, userId },
        { $set: { isOutstation: false, outstationDistanceKm: 0 } }
      ).catch(() => {});
    }
  } catch (_) {}

  try {
    const trackingCache = require('./trackingCache');
    if (trackingCache?.liveStatus) {
      trackingCache.liveStatus.update(String(userId), String(companyId), {
        isOutstation: false,
        outstationDistanceKm: 0,
      }).catch(() => {});
    }
    if (trackingCache?.invalidateAttendance) {
      trackingCache.invalidateAttendance(userId);
    }
  } catch (_) {}

  try {
    if (io) {
      io.to(`company:${companyId}:admin`).emit('employeeOutstationAlert', {
        userId,
        name: userName || 'Employee',
        isOutstation: false,
        distanceKm: 0,
        timestamp: ts,
      });
    }
  } catch (_) {}

  return { closed: true, session: active.toObject() };
}

async function dismissNearWorkplacePrompt({ companyId, userId, timestamp = new Date() }) {
  if (!companyId || !userId) return null;
  return OutstationSession.findOneAndUpdate(
    { companyId, userId, status: 'ACTIVE' },
    {
      $inc: { nearWorkplacePromptDismissals: 1 },
      $set: { lastPromptDismissedAt: timestamp },
    },
    { new: true }
  ).lean();
}

/**
 * Pure date eligibility & 2:00 PM cutoff evaluator for a single employee.
 *
 * sessions: ACTIVE sessions and CLOSED sessions (filtered by claimWindowEndDateIST >= todayIST,
 *           or historical sessions when editing an existing claim).
 * dateKeys: array of 'YYYY-MM-DD' strings being claimed.
 */
function evaluateEmployeeOutstationDates({
  sessions = [],
  dateKeys = [],
  todayIST = toISTDateKey(new Date()),
  isExempt = false,
  enabled = true,
  ignoreWindowForDates = null,
}) {
  if (!enabled || isExempt) {
    return {
      eligible: true,
      ineligibleDates: [],
      afterCutoffDates: new Set(),
      zeroFoodDates: new Set(),
      coveredDates: new Set(dateKeys),
      sessionByDate: new Map(),
    };
  }

  const ignoreWindowSet = ignoreWindowForDates instanceof Set
    ? ignoreWindowForDates
    : (Array.isArray(ignoreWindowForDates) ? new Set(ignoreWindowForDates) : null);

  const qualifying = (sessions || []).filter((s) => {
    if (!s || !s.startedDateIST) return false;
    if (s.status === 'ACTIVE') return true;
    if (s.status === 'CLOSED') {
      return Boolean(s.claimWindowEndDateIST && s.claimWindowEndDateIST >= todayIST);
    }
    return false;
  });

  const ineligibleDates = [];
  const afterCutoffDates = new Set();
  const zeroFoodDates = new Set();
  const coveredDates = new Set();
  const sessionByDate = new Map();

  for (const dk of dateKeys) {
    const matching = qualifying.filter((s) => {
      const endKey = s.status === 'ACTIVE' ? todayIST : (s.closedDateIST || todayIST);
      return dk >= s.startedDateIST && dk <= endKey;
    });

    if (matching.length === 0) {
      ineligibleDates.push(dk);
      // Preserve historical after-cutoff / before-10AM food caps when resubmitting
      // an already-submitted Food/Lodging claim after its post-close grace window expires.
      if (ignoreWindowSet && ignoreWindowSet.has(dk)) {
        const histMatching = (sessions || []).filter((s) => {
          if (!s || s.status !== 'CLOSED' || !s.startedDateIST) return false;
          const endKey = s.closedDateIST || todayIST;
          return dk >= s.startedDateIST && dk <= endKey;
        });
        if (histMatching.length > 0) {
          const histFullDay = histMatching.find((s) => !(dk === s.startedDateIST && s.startedAfterCutoff) && !(dk === s.closedDateIST && s.closedBeforeMorningCutoff));
          const histChosen = histFullDay || histMatching[0];
          sessionByDate.set(dk, histChosen);
          if (dk === histChosen.closedDateIST && histChosen.closedBeforeMorningCutoff === true) {
            zeroFoodDates.add(dk);
          } else if (dk === histChosen.startedDateIST && histChosen.startedAfterCutoff === true) {
            afterCutoffDates.add(dk);
          }
        }
      }
      continue;
    }

    coveredDates.add(dk);
    // Prefer any session where this date is neither zero-food nor after-cutoff
    const fullDayMatch = matching.find((s) => !(dk === s.startedDateIST && s.startedAfterCutoff) && !(s.status === 'CLOSED' && dk === s.closedDateIST && s.closedBeforeMorningCutoff));
    const chosen = fullDayMatch || matching[0];
    sessionByDate.set(dk, chosen);

    if (chosen.status === 'CLOSED' && dk === chosen.closedDateIST && chosen.closedBeforeMorningCutoff === true) {
      zeroFoodDates.add(dk);
    } else if (dk === chosen.startedDateIST && chosen.startedAfterCutoff === true) {
      afterCutoffDates.add(dk);
    }
  }

  return {
    eligible: ineligibleDates.length === 0,
    ineligibleDates,
    afterCutoffDates,
    zeroFoodDates,
    coveredDates,
    sessionByDate,
  };
}

/**
 * When Admin explicitly sets an employee to NORMAL with a backdated effective date
 * (e.g. 23 Dec after an earlier session had been closed on 25 Dec), filter out stale
 * older closed sessions whose closedDateIST is AFTER the Admin's chosen Normal date
 * so Mobile App countdown, eligible dates, and claim validation match the Admin Panel.
 */
function filterSupersededClosedSessions(userSessions = [], latestClosedOverride = null) {
  if (!Array.isArray(userSessions) || userSessions.length === 0) return [];
  if (userSessions.some((s) => s && s.status === 'ACTIVE')) return userSessions;

  const closedList = userSessions.filter((s) => s && s.status === 'CLOSED');
  const candidates = latestClosedOverride ? [latestClosedOverride, ...closedList] : closedList;
  if (candidates.length === 0) return userSessions;

  const sortRecent = (a, b) => {
    const ua = a?.updatedAt ? new Date(a.updatedAt).getTime() : 0;
    const ub = b?.updatedAt ? new Date(b.updatedAt).getTime() : 0;
    if (ub !== ua) return ub - ua;
    const ca = a?.closedAt ? new Date(a.closedAt).getTime() : 0;
    const cb = b?.closedAt ? new Date(b.closedAt).getTime() : 0;
    return cb - ca;
  };

  const newestClosed = [...candidates].sort(sortRecent)[0];
  if (!newestClosed || newestClosed.closedReason !== 'ADMIN_CLOSED' || !newestClosed.closedDateIST) {
    return userSessions;
  }

  const newestId = String(newestClosed._id || '');
  const newestUpdatedMs = newestClosed.updatedAt ? new Date(newestClosed.updatedAt).getTime() : 0;
  const cutoffCloseDate = newestClosed.closedDateIST;

  return userSessions.filter((s) => {
    if (!s || s.status !== 'CLOSED') return true;
    if (String(s._id || '') === newestId) return true;
    const sUpdatedMs = s.updatedAt ? new Date(s.updatedAt).getTime() : 0;
    if (sUpdatedMs <= newestUpdatedMs && s.closedDateIST && s.closedDateIST > cutoffCloseDate) {
      return false;
    }
    return true;
  });
}

/**
 * Load qualifying (ACTIVE + within grace window) OutstationSessions for a batch of employees.
 * Returns Map<userIdString, Session[]>.
 */
async function getQualifyingSessionsForUsers({ companyId, userIds, todayIST = toISTDateKey(new Date()), includeHistoricalDates = [] }) {
  const out = new Map();
  const ids = [...new Set((userIds || []).map(String))].filter((id) => mongoose.Types.ObjectId.isValid(id));
  ids.forEach((id) => out.set(id, []));
  if (!companyId || !ids.length) return out;

  const compOid = new mongoose.Types.ObjectId(String(companyId));
  const userOids = ids.map((id) => new mongoose.Types.ObjectId(id));

  const validHistDates = (Array.isArray(includeHistoricalDates) ? includeHistoricalDates : [])
    .map((d) => String(d || '').slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const histMin = validHistDates.length ? validHistDates[0] : null;
  const histMax = validHistDates.length ? validHistDates[validHistDates.length - 1] : null;

  const orClauses = [
    { status: 'ACTIVE' },
    { status: 'CLOSED', claimWindowEndDateIST: { $gte: todayIST } },
    { status: 'CLOSED', closedReason: 'ADMIN_CLOSED' },
  ];
  if (histMin && histMax) {
    orClauses.push({
      status: 'CLOSED',
      startedDateIST: { $lte: histMax },
      closedDateIST: { $gte: histMin },
    });
  }

  // Single indexed query returning active sessions, grace-window sessions, Admin-closed sessions, and optional historical trip dates
  const docs = await OutstationSession.find({
    companyId: compOid,
    userId: { $in: userOids },
    $or: orClauses,
  })
    .sort({ updatedAt: -1, closedAt: -1, startedAt: -1 })
    .lean();

  const latestAdminClosedByUser = new Map();
  for (const doc of docs) {
    const key = String(doc.userId);
    if (!out.has(key)) continue;
    if (doc.status === 'CLOSED' && doc.closedReason === 'ADMIN_CLOSED' && !latestAdminClosedByUser.has(key)) {
      latestAdminClosedByUser.set(key, doc);
    }
    const matchesHistorical = Boolean(
      histMin && histMax &&
      doc.status === 'CLOSED' &&
      doc.startedDateIST && doc.closedDateIST &&
      doc.startedDateIST <= histMax && doc.closedDateIST >= histMin
    );
    if (doc.status === 'ACTIVE' || (doc.status === 'CLOSED' && doc.claimWindowEndDateIST >= todayIST) || matchesHistorical) {
      out.get(key).push(doc);
    }
  }

  for (const [uid, list] of out.entries()) {
    const latestAc = latestAdminClosedByUser.get(uid) || null;
    if (latestAc && list.length > 0) {
      out.set(uid, filterSupersededClosedSessions(list, latestAc));
    }
  }
  return out;
}

/**
 * Complete Outstation status payload for Mobile Dashboard, Attendance, and Expense Claims.
 */
async function getUserOutstationClaimState({
  companyId,
  user,
  currentLat = null,
  currentLng = null,
  now = new Date(),
}) {
  const cfg = await getCompanyOutstationConfig(companyId);
  const todayIST = toISTDateKey(now);
  const userId = user?._id || user?.id;

  if (!companyId || !userId) {
    return {
      enabled: cfg.enabled,
      isOutstationActive: false,
      activeSession: null,
      canClaimFoodAndLodging: !cfg.enabled,
      shouldPromptCloseOutstation: false,
      nearWorkplaceDistanceMeters: null,
      eligibleDateRanges: [],
      thresholdKm: cfg.distanceThresholdKm,
      cutoffTime: cfg.cutoffTime,
      cutoffLabel: cfg.cutoffLabel,
      afterCutoffFoodLimit: cfg.afterCutoffFoodLimit,
      postCloseClaimDays: cfg.postCloseClaimDays,
      nearWorkplaceRadiusMeters: cfg.nearWorkplaceRadiusMeters,
    };
  }

  // Single indexed query for ACTIVE, within-grace CLOSED, and most recent ADMIN_CLOSED sessions
  // + latest OutstationRequest (PENDING or recent REJECTED) in parallel
  const [rawDocs, latestRequestDoc] = await Promise.all([
    OutstationSession.find({
      companyId,
      userId,
      $or: [
        { status: 'ACTIVE' },
        { status: 'CLOSED', claimWindowEndDateIST: { $gte: todayIST } },
        { status: 'CLOSED', closedReason: 'ADMIN_CLOSED' },
      ],
    })
      .sort({ updatedAt: -1, closedAt: -1, startedAt: -1 })
      .limit(20)
      .lean(),
    OutstationRequest.findOne({ companyId, userId })
      .sort({ createdAt: -1 })
      .lean()
      .catch(() => null),
  ]);

  const mostRecentClosedDoc = rawDocs.find((s) => s.status === 'CLOSED') || null;
  const rawSessions = rawDocs.filter(
    (s) => s.status === 'ACTIVE' || (s.status === 'CLOSED' && s.claimWindowEndDateIST >= todayIST)
  );
  const sessions = filterSupersededClosedSessions(rawSessions, mostRecentClosedDoc);
  const activeSession = sessions.find((s) => s.status === 'ACTIVE') || null;
  const recentClosedSessions = sessions.filter((s) => s.status === 'CLOSED' && s.claimWindowEndDateIST >= todayIST);
  const isOutstationActive = Boolean(activeSession);

  const hasCoordsInput =
    currentLat !== null && currentLat !== undefined && currentLat !== '' && Number.isFinite(Number(currentLat)) &&
    currentLng !== null && currentLng !== undefined && currentLng !== '' && Number.isFinite(Number(currentLng));

  // Only fetch/populate what is actually needed:
  // - levelRef: only if not already populated on req.user
  // - workingPlace: when isOutstationActive === true OR when evaluating distance for Outstation request
  const plainUser = typeof user.toObject === 'function' ? user.toObject() : user;
  let fullUser = plainUser;
  const hasPopulatedLevel = Boolean(plainUser.levelRef && typeof plainUser.levelRef === 'object' && plainUser.levelRef.name);
  const hasPopulatedWorkplace = Boolean(plainUser.workingPlace && typeof plainUser.workingPlace === 'object' && plainUser.workingPlace.latitude != null);
  const needLevel = !hasPopulatedLevel;
  const needWorkplace = (isOutstationActive || hasCoordsInput) && !hasPopulatedWorkplace;
  if (needLevel || needWorkplace) {
    let q = User.findById(userId).select(
      needWorkplace
        ? 'name role roleCode designation levelRef roleLevel workingPlace reportsTo'
        : 'name role roleCode designation levelRef roleLevel reportsTo'
    );
    if (needLevel) q = q.populate('levelRef', 'name code category levelNumber');
    if (needWorkplace) q = q.populate('workingPlace');
    const dbUser = await q.lean().catch(() => null);
    if (dbUser) fullUser = { ...plainUser, ...dbUser };
  }

  const isExempt = isUserOutstationExempt(fullUser, cfg);
  const canClaimFoodAndLodging = !cfg.enabled || isExempt || isOutstationActive || recentClosedSessions.length > 0;

  // Countdown for closed sessions still inside the post-close claim window (never shown after window expires)
  let claimWindowCountdown = null;
  if (!isOutstationActive && !isExempt && recentClosedSessions.length > 0) {
    // Pick the most recently closed session (matching Admin Outstation Dashboard order)
    const latestClosed = [...recentClosedSessions].sort((a, b) => {
      const ua = a?.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const ub = b?.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      if (ub !== ua) return ub - ua;
      const ca = a?.closedAt ? new Date(a.closedAt).getTime() : 0;
      const cb = b?.closedAt ? new Date(b.closedAt).getTime() : 0;
      return cb - ca;
    })[0];
    const daysRemaining = Math.max(0, diffDaysDateKeys(todayIST, latestClosed.claimWindowEndDateIST));
    claimWindowCountdown = {
      daysRemaining,
      endsOnDateIST: latestClosed.claimWindowEndDateIST,
      closedDateIST: latestClosed.closedDateIST,
      closedByAdminBackdate: Boolean(latestClosed.closedByAdminBackdate),
      closedBeforeMorningCutoff: Boolean(latestClosed.closedBeforeMorningCutoff),
      message: daysRemaining === 0
        ? `Last day to submit Food & Lodging claims for your outstation trip (closes tonight, ${latestClosed.claimWindowEndDateIST}).`
        : `${daysRemaining} day${daysRemaining === 1 ? '' : 's'} left to submit Food & Lodging claims for your outstation trip (until ${latestClosed.claimWindowEndDateIST}).`,
    };
  }

  const eligibleDateRanges = sessions.map((s) => ({
    sessionId: String(s._id),
    status: s.status,
    fromDate: s.startedDateIST,
    toDate: s.status === 'ACTIVE' ? todayIST : (s.closedDateIST || todayIST),
    startedDateIST: s.startedDateIST,
    startedAfterCutoff: Boolean(s.startedAfterCutoff),
    closedDateIST: s.closedDateIST || null,
    closedBeforeMorningCutoff: Boolean(s.closedBeforeMorningCutoff),
    claimWindowEndDateIST: s.claimWindowEndDateIST || null,
  }));

  // Evaluate near-workplace close prompt (ONLY when Outstation is ACTIVE AND user punched in today)
  let shouldPromptCloseOutstation = false;
  let nearWorkplaceDistanceMeters = null;

  if (isOutstationActive) {
    const ist = getISTDateComponents(now);
    const todayUtc = new Date(Date.UTC(ist.year, ist.month, ist.date));
    const todayAtt = await Attendance.findOne({ companyId, user: userId, date: todayUtc })
      .select('punchIn punchOut isOutside isOutstation lastTrackedLocation')
      .lean()
      .catch(() => null);

    const hasPunchedInToday = Boolean(todayAtt?.punchIn?.time);

    if (hasPunchedInToday) {
      let wp = fullUser?.workingPlace || fullUser?.workingLocation || null;
      if (wp && typeof wp !== 'object') {
        wp = await Location.findById(wp).lean().catch(() => null);
      }
      if (!wp || wp.latitude == null || wp.longitude == null) {
        wp = await Location.findOne({ companyId, name: 'Office Main' }).lean().catch(() => null)
          || await Location.findOne({ companyId }).sort({ createdAt: 1 }).lean().catch(() => null);
      }

      if (wp && wp.latitude != null && wp.longitude != null) {
        let evalLat = currentLat !== null && currentLat !== undefined && currentLat !== '' ? Number(currentLat) : null;
        let evalLng = currentLng !== null && currentLng !== undefined && currentLng !== '' ? Number(currentLng) : null;

        if (!Number.isFinite(evalLat) || !Number.isFinite(evalLng)) {
          try {
            const { LiveEmployeeStatus } = require('../models/Tracking');
            const live = LiveEmployeeStatus
              ? await LiveEmployeeStatus.findOne({ companyId, userId }).select('lastLocation lastUpdate').lean()
              : null;
            const coords = live?.lastLocation?.coordinates;
            if (Array.isArray(coords) && coords.length === 2 && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
              evalLng = coords[0];
              evalLat = coords[1];
            }
          } catch (_) {}
        }

        if (!Number.isFinite(evalLat) || !Number.isFinite(evalLng)) {
          if (todayAtt?.punchIn?.location?.latitude != null && todayAtt?.punchIn?.location?.longitude != null) {
            evalLat = Number(todayAtt.punchIn.location.latitude);
            evalLng = Number(todayAtt.punchIn.location.longitude);
          }
        }

        if (Number.isFinite(evalLat) && Number.isFinite(evalLng)) {
          const distM = haversineMeters(evalLat, evalLng, Number(wp.latitude), Number(wp.longitude));
          nearWorkplaceDistanceMeters = Math.round(distM);
          // Outstation is still ACTIVE and user has punched in today: prompt whenever within near-workplace radius
          if (distM <= cfg.nearWorkplaceRadiusMeters) {
            shouldPromptCloseOutstation = true;
          }
        }
      }
    }
  }

  // Evaluate current distance from assigned workplace for request eligibility (when NOT active Outstation)
  let currentDistanceMeters = null;
  let currentDistanceKm = null;
  if (!isOutstationActive && !isExempt) {
    let wpReq = fullUser?.workingPlace || fullUser?.workingLocation || null;
    if (wpReq && typeof wpReq !== 'object') {
      wpReq = await Location.findById(wpReq).lean().catch(() => null);
    }
    if (!wpReq || wpReq.latitude == null || wpReq.longitude == null) {
      wpReq = await Location.findOne({ companyId, name: 'Office Main' }).lean().catch(() => null)
        || await Location.findOne({ companyId }).sort({ createdAt: 1 }).lean().catch(() => null);
    }
    if (wpReq && wpReq.latitude != null && wpReq.longitude != null) {
      let reqLat = hasCoordsInput ? Number(currentLat) : null;
      let reqLng = hasCoordsInput ? Number(currentLng) : null;
      if (!Number.isFinite(reqLat) || !Number.isFinite(reqLng)) {
        try {
          const { LiveEmployeeStatus } = require('../models/Tracking');
          const live = LiveEmployeeStatus
            ? await LiveEmployeeStatus.findOne({ companyId, userId }).select('lastLocation lastUpdate').lean()
            : null;
          const coords = live?.lastLocation?.coordinates;
          if (Array.isArray(coords) && coords.length === 2 && Number.isFinite(coords[0]) && Number.isFinite(coords[1]) && !(coords[0] === 0 && coords[1] === 0)) {
            reqLng = coords[0];
            reqLat = coords[1];
          }
        } catch (_) {}
      }
      if (Number.isFinite(reqLat) && Number.isFinite(reqLng)) {
        const dm = haversineMeters(reqLat, reqLng, Number(wpReq.latitude), Number(wpReq.longitude));
        if (Number.isFinite(dm)) {
          currentDistanceMeters = Math.round(dm);
          currentDistanceKm = Math.round((dm / 1000) * 10) / 10;
        }
      }
    }
  }

  const pendingRequest = latestRequestDoc && latestRequestDoc.status === 'PENDING'
    ? {
        id: String(latestRequestDoc._id),
        status: latestRequestDoc.status,
        requestedAt: latestRequestDoc.requestedAt,
        requestedDateIST: latestRequestDoc.requestedDateIST,
        requestedTimeIST: latestRequestDoc.requestedTimeIST,
        requestedTimeLabel: formatCutoffTime12h(latestRequestDoc.requestedTimeIST),
        customerName: latestRequestDoc.customerName,
        reason: latestRequestDoc.reason,
        gpsAddress: latestRequestDoc.gpsAddress || '',
        distanceKm: latestRequestDoc.distanceKm,
        approverName: latestRequestDoc.approverName || 'Reporting Manager',
      }
    : null;

  const isRecentRejected = Boolean(
    latestRequestDoc &&
    latestRequestDoc.status === 'REJECTED' &&
    latestRequestDoc.decidedAt &&
    (now.getTime() - new Date(latestRequestDoc.decidedAt).getTime()) <= 24 * 60 * 60 * 1000
  );
  const latestRejectedRequest = isRecentRejected
    ? {
        id: String(latestRequestDoc._id),
        status: 'REJECTED',
        requestedDateIST: latestRequestDoc.requestedDateIST,
        requestedTimeIST: latestRequestDoc.requestedTimeIST,
        customerName: latestRequestDoc.customerName,
        decidedAt: latestRequestDoc.decidedAt,
        decidedByName: latestRequestDoc.decidedByName || latestRequestDoc.approverName || 'Reporting Manager',
        decisionRemarks: latestRequestDoc.decisionRemarks || '',
      }
    : null;

  const canRequestOutstation = Boolean(
    cfg.enabled &&
    !isOutstationActive &&
    !isExempt &&
    !pendingRequest &&
    currentDistanceMeters !== null &&
    currentDistanceMeters >= cfg.requestDistanceMeters
  );

  const istNow = getISTDateComponents(now);
  const serverTimeIST = `${pad2(istNow.hour)}:${pad2(istNow.minute)}`;

  return {
    enabled: cfg.enabled,
    isOutstationActive,
    activeSession: activeSession
      ? {
          id: String(activeSession._id),
          startedAt: activeSession.startedAt,
          startedDateIST: activeSession.startedDateIST,
          startedAfterCutoff: Boolean(activeSession.startedAfterCutoff),
          startSource: activeSession.startSource || 'PUNCH_IN',
          startDistanceKm: activeSession.startDistanceKm || 0,
          maxDistanceKm: activeSession.maxDistanceKm || activeSession.startDistanceKm || 0,
        }
      : null,
    canClaimFoodAndLodging,
    claimWindowCountdown,
    shouldPromptCloseOutstation,
    nearWorkplaceDistanceMeters,
    eligibleDateRanges,
    requestDistanceKm: cfg.requestDistanceKm,
    currentDistanceKm,
    currentDistanceMeters,
    canRequestOutstation,
    pendingRequest,
    latestRejectedRequest,
    serverDateIST: todayIST,
    serverTimeIST,
    serverTimeLabel: formatCutoffTime12h(serverTimeIST),
    thresholdKm: cfg.distanceThresholdKm,
    cutoffTime: cfg.cutoffTime,
    cutoffLabel: cfg.cutoffLabel,
    afterCutoffFoodLimit: cfg.afterCutoffFoodLimit,
    returnZeroFoodCutoffTime: cfg.returnZeroFoodCutoffTime,
    returnZeroFoodCutoffLabel: cfg.returnZeroFoodCutoffLabel,
    postCloseClaimDays: cfg.postCloseClaimDays,
    nearWorkplaceRadiusMeters: cfg.nearWorkplaceRadiusMeters,
  };
}

/**
 * Admin (Super Admin / Company Admin) manual status override for an employee:
 *   status = 'OUTSTATION' -> activates (or updates) an ACTIVE OutstationSession & syncs live/attendance state
 *   status = 'NORMAL'     -> closes any ACTIVE OutstationSession (reason: 'ADMIN_CLOSED') & syncs state
 */
async function adminSetEmployeeOutstationStatus({
  companyId,
  targetUserId,
  status,
  effectiveDate = null,
  effectiveTime = null,
  startedAfterCutoff = null,
  adminUserId = null,
  io = null,
}) {
  if (!companyId || !targetUserId) {
    throw new Error('companyId and targetUserId are required');
  }
  const normalizedStatus = String(status || '').trim().toUpperCase();
  if (!['OUTSTATION', 'NORMAL'].includes(normalizedStatus)) {
    throw new Error('Status must be OUTSTATION or NORMAL');
  }

  const targetUser = await User.findOne({
    _id: targetUserId,
    $or: [{ companyId }, { company: companyId }],
  })
    .select('name workingPlace')
    .populate('workingPlace', 'name address latitude longitude radius')
    .lean();
  if (!targetUser) {
    const err = new Error('Employee not found in this company');
    err.status = 404;
    throw err;
  }

  const now = new Date();
  const todayIST = toISTDateKey(now);
  const cfg = await getCompanyOutstationConfig(companyId);

  let chosenDateIST = todayIST;
  if (effectiveDate !== null && effectiveDate !== undefined && String(effectiveDate).trim() !== '') {
    const cleanDate = String(effectiveDate).trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      const err = new Error('Effective date must be in YYYY-MM-DD format.');
      err.status = 400;
      throw err;
    }
    if (cleanDate > todayIST) {
      const err = new Error('Effective date cannot be in the future.');
      err.status = 400;
      throw err;
    }
    chosenDateIST = cleanDate;
  }

  if (normalizedStatus === 'NORMAL') {
    let chosenTimeIST = null;
    if (effectiveTime !== null && effectiveTime !== undefined && String(effectiveTime).trim() !== '') {
      const m = String(effectiveTime).trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
      if (!m) {
        const err = new Error('Effective time must be in HH:MM format (00:00 to 23:59).');
        err.status = 400;
        throw err;
      }
      chosenTimeIST = `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
    }
    const existingActive = await OutstationSession.findOne({ companyId, userId: targetUser._id, status: 'ACTIVE' }).lean();
    if (existingActive && chosenDateIST < existingActive.startedDateIST) {
      const err = new Error(`Close date (${chosenDateIST}) cannot be earlier than Outstation start date (${existingActive.startedDateIST}).`);
      err.status = 400;
      throw err;
    }
    const closeRes = await closeActiveOutstation({
      companyId,
      userId: targetUser._id,
      reason: 'ADMIN_CLOSED',
      timestamp: now,
      effectiveDateIST: chosenDateIST,
      effectiveTimeIST: chosenTimeIST,
      io,
      userName: targetUser.name || 'Employee',
      config: cfg,
    });
    // If Admin explicitly set Normal with a previous date (e.g. 23 Dec), supersede any stale
    // earlier closed sessions whose closedDateIST is after chosenDateIST (e.g. an earlier 25 Dec close)
    // so Mobile App and claim date checks immediately match Admin's chosen Normal date.
    if (chosenDateIST < todayIST) {
      const excludeId = closeRes.session?._id ? { _id: { $ne: closeRes.session._id } } : {};
      const expiredBeforeChosen = addDaysToDateKey(chosenDateIST, -1);
      await OutstationSession.updateMany(
        {
          companyId,
          userId: targetUser._id,
          status: 'CLOSED',
          ...excludeId,
          startedDateIST: { $gt: chosenDateIST },
          claimWindowEndDateIST: { $gte: todayIST },
        },
        { $set: { claimWindowEndDateIST: expiredBeforeChosen } },
        { timestamps: false }
      ).catch(() => {});
      await OutstationSession.updateMany(
        {
          companyId,
          userId: targetUser._id,
          status: 'CLOSED',
          ...excludeId,
          startedDateIST: { $lte: chosenDateIST },
          closedDateIST: { $gt: chosenDateIST },
          claimWindowEndDateIST: { $gte: todayIST },
        },
        {
          $set: {
            closedDateIST: chosenDateIST,
            claimWindowEndDateIST: addDaysToDateKey(chosenDateIST, cfg.postCloseClaimDays),
          },
        },
        { timestamps: false }
      ).catch(() => {});
    }
    return {
      status: 'NORMAL',
      changed: Boolean(closeRes.closed),
      effectiveDate: chosenDateIST,
      effectiveTime: chosenTimeIST,
      session: closeRes.session,
    };
  }

  // Resolve current distance from working place if live/attendance GPS is available
  let currentDistKm = 0;
  try {
    let wp = targetUser.workingPlace;
    if (!wp || wp.latitude == null || wp.longitude == null) {
      wp = await Location.findOne({ companyId, name: 'Office Main' }).lean()
        || await Location.findOne({ companyId }).sort({ createdAt: 1 }).lean();
    }
    if (wp && wp.latitude != null && wp.longitude != null) {
      const { LiveEmployeeStatus } = require('../models/Tracking');
      const live = LiveEmployeeStatus
        ? await LiveEmployeeStatus.findOne({ companyId, userId: targetUser._id }).select('lastLocation').lean()
        : null;
      const coords = live?.lastLocation?.coordinates;
      if (Array.isArray(coords) && coords.length === 2 && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
        const distM = haversineMeters(coords[1], coords[0], Number(wp.latitude), Number(wp.longitude));
        if (Number.isFinite(distM)) currentDistKm = Math.round(distM / 1000);
      }
    }
  } catch (_) {}

  const isBackdatedStart = chosenDateIST < todayIST;
  const afterCutoffFlag = startedAfterCutoff !== null && startedAfterCutoff !== undefined
    ? Boolean(startedAfterCutoff)
    : (isBackdatedStart ? false : isAfterCutoffIST(now, cfg.cutoffTime));

  let effectiveStartedAt = now;
  if (isBackdatedStart) {
    const [sy, sm, sd] = chosenDateIST.split('-').map(Number);
    const { minutes } = parseCutoffTime(cfg.cutoffTime);
    const cutoffH = Math.floor(minutes / 60);
    effectiveStartedAt = createDateFromIST(sy, sm - 1, sd, afterCutoffFlag ? Math.min(23, cutoffH + 1) : 9, 0, 0);
  }

  let sessionDoc = await OutstationSession.findOne({ companyId, userId: targetUser._id, status: 'ACTIVE' });
  if (sessionDoc) {
    sessionDoc.startedDateIST = chosenDateIST;
    sessionDoc.startedAt = effectiveStartedAt;
    if (startedAfterCutoff !== null && startedAfterCutoff !== undefined) {
      sessionDoc.startedAfterCutoff = Boolean(startedAfterCutoff);
    }
    sessionDoc.updatedBy = adminUserId || sessionDoc.updatedBy;
    await sessionDoc.save();
  } else {
    try {
      sessionDoc = await OutstationSession.create({
        companyId,
        userId: targetUser._id,
        status: 'ACTIVE',
        startedAt: effectiveStartedAt,
        startedDateIST: chosenDateIST,
        startedAfterCutoff: afterCutoffFlag,
        cutoffTimeUsed: cfg.cutoffTime,
        afterCutoffLimitSnapshot: cfg.afterCutoffFoodLimit,
        thresholdKmUsed: cfg.distanceThresholdKm,
        startDistanceKm: currentDistKm,
        maxDistanceKm: currentDistKm,
        startSource: 'ADMIN_SET',
        updatedBy: adminUserId || null,
      });
    } catch (createErr) {
      if (createErr?.code === 11000) {
        sessionDoc = await OutstationSession.findOne({ companyId, userId: targetUser._id, status: 'ACTIVE' });
        if (sessionDoc) {
          sessionDoc.startedDateIST = chosenDateIST;
          sessionDoc.startedAt = effectiveStartedAt;
          if (startedAfterCutoff !== null && startedAfterCutoff !== undefined) {
            sessionDoc.startedAfterCutoff = Boolean(startedAfterCutoff);
          }
          sessionDoc.updatedBy = adminUserId || sessionDoc.updatedBy;
          await sessionDoc.save();
        } else {
          throw createErr;
        }
      } else {
        throw createErr;
      }
    }
  }

  // Sync today's Attendance, LiveEmployeeStatus, RAM cache & Socket.IO
  try {
    const ist = getISTDateComponents(now);
    const todayUtc = new Date(Date.UTC(ist.year, ist.month, ist.date));
    await Attendance.updateMany(
      { companyId, user: targetUser._id, date: todayUtc },
      {
        $set: {
          isOutstation: true,
          wasOutstation: true,
          outstationDistanceKm: currentDistKm,
          outstationDetectedAt: sessionDoc.startedAt || now,
        },
      }
    );
  } catch (_) {}

  try {
    const { LiveEmployeeStatus } = require('../models/Tracking');
    if (LiveEmployeeStatus) {
      await LiveEmployeeStatus.findOneAndUpdate(
        { companyId, userId: targetUser._id },
        { $set: { isOutstation: true, outstationDistanceKm: currentDistKm } }
      ).catch(() => {});
    }
  } catch (_) {}

  try {
    const trackingCache = require('./trackingCache');
    if (trackingCache?.liveStatus) {
      trackingCache.liveStatus.update(String(targetUser._id), String(companyId), {
        isOutstation: true,
        outstationDistanceKm: currentDistKm,
      }).catch(() => {});
    }
    if (trackingCache?.invalidateAttendance) {
      trackingCache.invalidateAttendance(targetUser._id);
    }
  } catch (_) {}

  try {
    if (io) {
      io.to(`company:${companyId}:admin`).emit('employeeOutstationAlert', {
        userId: targetUser._id,
        name: targetUser.name || 'Employee',
        isOutstation: true,
        distanceKm: currentDistKm,
        timestamp: now,
      });
    }
  } catch (_) {}

  cacheActiveSession(companyId, targetUser._id, sessionDoc.toObject());
  // Auto-resolve any PENDING OutstationRequest for this employee so stale requests don't remain in Other Approvals
  try {
    const adminDoc = adminUserId ? await User.findById(adminUserId).select('name').lean().catch(() => null) : null;
    await OutstationRequest.updateMany(
      { companyId, userId: targetUser._id, status: 'PENDING' },
      {
        $set: {
          status: 'APPROVED',
          decidedBy: adminUserId || null,
          decidedByName: adminDoc?.name || 'Admin',
          decidedAt: now,
          decisionRemarks: 'Marked Outstation by Admin',
          sessionId: sessionDoc._id,
        },
      }
    );
  } catch (_) {}
  return { status: 'OUTSTATION', changed: true, session: sessionDoc.toObject() };
}

/**
 * Outstation Dashboard dataset for Admin Panel.
 * Lists all active employees in the company EXCLUDING BOD, with:
 * - Assigned working place
 * - Current location (from LiveEmployeeStatus / today's Attendance)
 * - Distance from assigned working place
 * - Status ('OUTSTATION' | 'NORMAL') + active session metadata
 */
async function getCompanyOutstationDashboard({ companyId }) {
  const cfg = await getCompanyOutstationConfig(companyId);
  const now = new Date();
  const ist = getISTDateComponents(now);
  const todayUtc = new Date(Date.UTC(ist.year, ist.month, ist.date));
  const todayStartIST = new Date(todayUtc.getTime() - 330 * 60000);

  const compOid = new mongoose.Types.ObjectId(String(companyId));
  let LiveEmployeeStatus = null;
  try {
    LiveEmployeeStatus = require('../models/Tracking').LiveEmployeeStatus || null;
  } catch (_) {}

  const [rawUsers, allSessions, todayAttendances, liveStatuses, fallbackWp, approvedRequests] = await Promise.all([
    User.find({
      $or: [{ companyId: compOid }, { company: compOid }],
      status: { $nin: ['inactive', 'terminated', 'resigned', 'deleted'] },
      role: { $nin: ['superadmin', 'super_admin'] },
    })
      .select('name fullName employeeId employeeIdCode department designation role roleCode roleLevel levelRef workingPlace profileImage')
      .populate('levelRef', 'name code category levelNumber')
      .populate('workingPlace', 'name address latitude longitude radius')
      .lean(),
    OutstationSession.find({ companyId: compOid, status: { $in: ['ACTIVE', 'CLOSED'] } })
      .sort({ updatedAt: -1, closedAt: -1 })
      .select('userId status startedAt startedDateIST startedAfterCutoff startSource startDistanceKm maxDistanceKm closedAt closedDateIST closedBeforeMorningCutoff returnCutoffTimeUsed closedReason updatedAt')
      .lean(),
    Attendance.find({ companyId: compOid, date: todayUtc })
      .select('user punchIn punchOut lastTrackedLocation isOutstation outstationDistanceKm isOutside')
      .lean(),
    LiveEmployeeStatus
      ? LiveEmployeeStatus.find({ companyId: compOid })
          .select('userId lastLocation lastAddress lastUpdate isOutstation outstationDistanceKm movementState')
          .lean()
      : Promise.resolve([]),
    Location.findOne({ companyId: compOid, name: 'Office Main' })
      .select('name address latitude longitude radius')
      .lean()
      .then((loc) => loc || Location.findOne({ companyId: compOid }).sort({ createdAt: 1 }).select('name address latitude longitude radius').lean()),
    OutstationRequest.find({ companyId: compOid, status: 'APPROVED' })
      .sort({ decidedAt: -1, requestedAt: -1 })
      .select('userId sessionId gpsLat gpsLng gpsAddress distanceMeters distanceKm requestedAt decidedAt')
      .lean()
      .catch(() => []),
  ]);

  const sessionByUser = new Map();
  const latestClosedByUser = new Map();
  for (const s of allSessions) {
    const suid = String(s.userId);
    if (s.status === 'ACTIVE' && !sessionByUser.has(suid)) {
      sessionByUser.set(suid, s);
    } else if (s.status === 'CLOSED' && !latestClosedByUser.has(suid)) {
      latestClosedByUser.set(suid, s);
    }
  }
  const attByUser = new Map(todayAttendances.map((a) => [String(a.user), a]));
  const liveByUser = new Map(liveStatuses.map((l) => [String(l.userId), l]));
  const approvedReqBySession = new Map();
  const approvedReqByUser = new Map();
  for (const reqItem of approvedRequests || []) {
    if (reqItem.sessionId && !approvedReqBySession.has(String(reqItem.sessionId))) {
      approvedReqBySession.set(String(reqItem.sessionId), reqItem);
    }
    const ruid = String(reqItem.userId);
    if (!approvedReqByUser.has(ruid)) {
      approvedReqByUser.set(ruid, reqItem);
    }
  }

  const isValidAddr = (a) => {
    const s = String(a || '').trim();
    if (!s) return false;
    const lower = s.toLowerCase();
    return !['live tracking...', 'address not resolved', 'address not found', 'unknown'].includes(lower);
  };

  const rows = [];
  for (const u of rawUsers) {
    // Exclude system platform/company admin placeholder logins & strictly exclude BOD
    const r = String(u.role || '').trim().toLowerCase();
    const rc = String(u.roleCode || '').trim().toUpperCase();
    if (['tcsa1', 'tcca1', 'company_admin', 'companyadmin'].includes(r) || ['TCSA1', 'TCCA1', 'APEXCA1'].includes(rc)) {
      continue;
    }
    if (isBodUser(u)) continue;

    const uid = String(u._id);
    const activeSession = sessionByUser.get(uid) || null;
    const latestClosed = latestClosedByUser.get(uid) || null;
    const att = attByUser.get(uid) || null;
    const live = liveByUser.get(uid) || null;

    const wp = (u.workingPlace && typeof u.workingPlace === 'object' && u.workingPlace.latitude != null)
      ? u.workingPlace
      : fallbackWp;

    // Resolve best & most recent current GPS + human-readable address
    const liveCoords = Array.isArray(live?.lastLocation?.coordinates) && live.lastLocation.coordinates.length === 2
      ? { lat: Number(live.lastLocation.coordinates[1]), lng: Number(live.lastLocation.coordinates[0]) }
      : null;
    const liveValid = liveCoords && Number.isFinite(liveCoords.lat) && Number.isFinite(liveCoords.lng) && !(liveCoords.lat === 0 && liveCoords.lng === 0);
    const liveTimeMs = live?.lastUpdate ? new Date(live.lastUpdate).getTime() : 0;
    const isLiveToday = liveValid && liveTimeMs >= todayStartIST.getTime();

    const toValidPoint = (latRaw, lngRaw, addrRaw, timeRaw, priority) => {
      if (latRaw == null || lngRaw == null) return null;
      const lat = Number(latRaw);
      const lng = Number(lngRaw);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
      const ts = timeRaw ? new Date(timeRaw).getTime() : 0;
      return {
        lat,
        lng,
        address: isValidAddr(addrRaw) ? String(addrRaw).trim() : '',
        time: timeRaw || null,
        timeMs: Number.isFinite(ts) ? ts : 0,
        priority,
      };
    };

    const linkedApprovedReq = activeSession
      ? (approvedReqBySession.get(String(activeSession._id))
        || (activeSession.startSource === 'MANAGER_APPROVED' ? approvedReqByUser.get(uid) : null))
      : null;

    const approvedReqTime = linkedApprovedReq
      ? ((linkedApprovedReq.decidedAt && new Date(linkedApprovedReq.decidedAt).getTime() > new Date(linkedApprovedReq.requestedAt || 0).getTime())
          ? linkedApprovedReq.decidedAt
          : linkedApprovedReq.requestedAt)
      : null;
    const approvedReqPt = linkedApprovedReq
      ? toValidPoint(linkedApprovedReq.gpsLat, linkedApprovedReq.gpsLng, linkedApprovedReq.gpsAddress, approvedReqTime, 5)
      : null;
    if (approvedReqPt) {
      approvedReqPt.fromApprovedReq = true;
      approvedReqPt.recordedDistanceMeters = linkedApprovedReq.distanceMeters;
      approvedReqPt.recordedDistanceKm = linkedApprovedReq.distanceKm;
    }

    const liveTodayPt = isLiveToday ? toValidPoint(liveCoords.lat, liveCoords.lng, live.lastAddress, live.lastUpdate, 4) : null;
    const punchOutPt = toValidPoint(att?.punchOut?.location?.latitude, att?.punchOut?.location?.longitude, att?.punchOut?.location?.address, att?.punchOut?.time, 3);
    const attTrackedPt = toValidPoint(att?.lastTrackedLocation?.latitude, att?.lastTrackedLocation?.longitude, att?.lastTrackedLocation?.address, att?.lastTrackedLocation?.time, 2);
    const punchInPt = toValidPoint(att?.punchIn?.location?.latitude, att?.punchIn?.location?.longitude, att?.punchIn?.location?.address, att?.punchIn?.time, 1);

    const todayCandidates = [approvedReqPt, liveTodayPt, punchOutPt, attTrackedPt, punchInPt].filter(Boolean);
    todayCandidates.sort((a, b) => (b.timeMs - a.timeMs) || (b.priority - a.priority));

    const chosenPt = todayCandidates[0]
      || (liveValid ? toValidPoint(liveCoords.lat, liveCoords.lng, live.lastAddress, live.lastUpdate, 0) : null);

    const curLat = chosenPt ? chosenPt.lat : null;
    const curLng = chosenPt ? chosenPt.lng : null;
    let curAddr = chosenPt?.address || '';
    const curUpdatedAt = chosenPt ? chosenPt.time : null;

    if (!curAddr) {
      if (approvedReqPt?.address) curAddr = approvedReqPt.address;
      else if (punchOutPt?.address) curAddr = punchOutPt.address;
      else if (attTrackedPt?.address) curAddr = attTrackedPt.address;
      else if (punchInPt?.address) curAddr = punchInPt.address;
      else if (curLat != null && curLng != null) curAddr = `${curLat.toFixed(4)}, ${curLng.toFixed(4)}`;
    }

    let distanceMeters = null;
    let distanceKm = null;
    let needsRoadLookup = false;
    if (chosenPt?.fromApprovedReq && Number.isFinite(Number(chosenPt.recordedDistanceMeters))) {
      distanceMeters = Math.round(Number(chosenPt.recordedDistanceMeters));
      distanceKm = Number.isFinite(Number(chosenPt.recordedDistanceKm))
        ? Math.round(Number(chosenPt.recordedDistanceKm) * 10) / 10
        : Math.round((distanceMeters / 1000) * 10) / 10;
    } else if (curLat != null && curLng != null && wp && wp.latitude != null && wp.longitude != null) {
      const dm = haversineMeters(curLat, curLng, Number(wp.latitude), Number(wp.longitude));
      if (Number.isFinite(dm)) {
        distanceMeters = Math.round(dm);
        distanceKm = Math.round((dm / 1000) * 10) / 10;
        if (dm >= 1000) {
          needsRoadLookup = true;
        }
      }
    }

    const isOutstation = Boolean(activeSession);
    rows.push({
      employeeId: uid,
      name: u.name || u.fullName || 'Employee',
      employeeIdCode: u.employeeIdCode || u.employeeId || '',
      department: u.department || '',
      designation: u.designation || '',
      levelName: u.levelRef?.name || '',
      levelNumber: u.levelRef?.levelNumber ?? u.roleLevel ?? null,
      status: isOutstation ? 'OUTSTATION' : 'NORMAL',
      workingPlace: wp
        ? {
            name: wp.name || 'Office Main',
            address: wp.address || '',
            latitude: wp.latitude ?? null,
            longitude: wp.longitude ?? null,
          }
        : null,
      currentLocation: curLat != null || curAddr
        ? {
            address: curAddr || 'Location unavailable',
            latitude: curLat,
            longitude: curLng,
            updatedAt: curUpdatedAt,
          }
        : null,
      distanceMeters,
      distanceKm,
      _needsRoadLookup: needsRoadLookup,
      punchedInToday: Boolean(att?.punchIn?.time),
      activeSession: activeSession
        ? {
            id: String(activeSession._id),
            startedAt: activeSession.startedAt,
            startedDateIST: activeSession.startedDateIST,
            startedAfterCutoff: Boolean(activeSession.startedAfterCutoff),
            startSource: activeSession.startSource || 'PUNCH_IN',
            startDistanceKm: activeSession.startDistanceKm || 0,
            maxDistanceKm: activeSession.maxDistanceKm || 0,
          }
        : null,
      latestClosedSession: !isOutstation && latestClosed && latestClosed.closedAt
        ? {
            id: String(latestClosed._id),
            closedAt: latestClosed.closedAt,
            closedDateIST: latestClosed.closedDateIST,
            closedBeforeMorningCutoff: Boolean(latestClosed.closedBeforeMorningCutoff),
            returnCutoffTimeUsed: latestClosed.returnCutoffTimeUsed || cfg.returnZeroFoodCutoffTime,
            closedReason: latestClosed.closedReason || '',
          }
        : null,
    });
  }

  // Upgrade >= 1 km distances to actual road driving distance (Google Maps Distance Matrix / OSRM, cached in memory)
  const roadRows = rows.filter((r) => r._needsRoadLookup);
  if (roadRows.length > 0) {
    try {
      const { getGoogleRoadDistance } = require('../utils/googleMaps');
      if (typeof getGoogleRoadDistance === 'function') {
        await Promise.all(
          roadRows.map(async (r) => {
            try {
              const roadKm = await getGoogleRoadDistance(
                Number(r.workingPlace.latitude),
                Number(r.workingPlace.longitude),
                Number(r.currentLocation.latitude),
                Number(r.currentLocation.longitude)
              );
              if (typeof roadKm === 'number' && Number.isFinite(roadKm) && roadKm > 0) {
                const finalM = Math.max(r.distanceMeters || 0, Math.round(roadKm * 1000));
                r.distanceMeters = finalM;
                r.distanceKm = Math.round((finalM / 1000) * 10) / 10;
              }
            } catch (_) {}
          })
        );
      }
    } catch (_) {}
  }
  rows.forEach((r) => {
    delete r._needsRoadLookup;
  });

  // Sort: OUTSTATION first, then alphabetically by name
  rows.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'OUTSTATION' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const outstationCount = rows.filter((r) => r.status === 'OUTSTATION').length;
  return {
    summary: {
      totalEmployees: rows.length,
      outstationCount,
      normalCount: rows.length - outstationCount,
      requestDistanceKm: cfg.requestDistanceKm,
      thresholdKm: cfg.distanceThresholdKm,
    },
    rules: cfg,
    employees: rows,
  };
}

/**
 * Historical Outstation snapshot/summary for specific employee(s) on a Food / Lodging / Combined-with-Food claim.
 * - Always reflects the OutstationSession covering the claim's date(s) (NEVER the employee's later current Normal status).
 * - Only returns entries with status = 'OUTSTATION' when an OutstationSession exists; never returns 'NORMAL'.
 * - When useLiveDistance = true (at claim creation/submission time), captures the employee's exact distance at that moment.
 * - When useLiveDistance = false (fallback for older claims without a saved snapshot), uses the session's recorded distance.
 */
async function getClaimOutstationSummary({ companyId, userIds = [], claimDates = [], useLiveDistance = false }) {
  const result = {};
  if (!companyId || !mongoose.Types.ObjectId.isValid(String(companyId))) return result;
  const cleanIds = Array.from(
    new Set(
      (userIds || [])
        .map((id) => String(id?._id || id || '').trim())
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
    )
  );
  if (cleanIds.length === 0) return result;

  const compOid = new mongoose.Types.ObjectId(String(companyId));
  const userOids = cleanIds.map((id) => new mongoose.Types.ObjectId(id));
  const sortedDates = (claimDates || [])
    .map((d) => String(d || '').trim().slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const minClaimDate = sortedDates[0] || null;
  const maxClaimDate = sortedDates[sortedDates.length - 1] || null;

  const now = new Date();
  const ist = getISTDateComponents(now);
  const todayUtc = new Date(Date.UTC(ist.year, ist.month, ist.date));
  const todayStartIST = new Date(todayUtc.getTime() - 330 * 60000);

  let LiveEmployeeStatus = null;
  if (useLiveDistance) {
    try {
      LiveEmployeeStatus = require('../models/Tracking').LiveEmployeeStatus || null;
    } catch (_) {}
  }

  const [sessions, users, todayAttendances, liveStatuses, fallbackWp] = await Promise.all([
    OutstationSession.find({ companyId: compOid, userId: { $in: userOids } })
      .sort({ startedAt: -1 })
      .lean(),
    useLiveDistance
      ? User.find({ _id: { $in: userOids } })
          .select('workingPlace')
          .populate('workingPlace', 'name address latitude longitude radius')
          .lean()
      : Promise.resolve([]),
    useLiveDistance
      ? Attendance.find({ companyId: compOid, user: { $in: userOids }, date: todayUtc })
          .select('user punchIn punchOut lastTrackedLocation')
          .lean()
      : Promise.resolve([]),
    useLiveDistance && LiveEmployeeStatus
      ? LiveEmployeeStatus.find({ companyId: compOid, userId: { $in: userOids } })
          .select('userId lastLocation lastUpdate')
          .lean()
      : Promise.resolve([]),
    useLiveDistance
      ? Location.findOne({ companyId: compOid, name: 'Office Main' })
          .select('name latitude longitude')
          .lean()
          .then((loc) => loc || Location.findOne({ companyId: compOid }).sort({ createdAt: 1 }).select('name latitude longitude').lean())
      : Promise.resolve(null),
  ]);

  const sessionsByUser = new Map();
  for (const s of sessions) {
    const uid = String(s.userId);
    if (!sessionsByUser.has(uid)) sessionsByUser.set(uid, []);
    sessionsByUser.get(uid).push(s);
  }
  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const attByUser = new Map(todayAttendances.map((a) => [String(a.user), a]));
  const liveByUser = new Map(liveStatuses.map((l) => [String(l.userId), l]));

  for (const uid of cleanIds) {
    const userSessions = sessionsByUser.get(uid) || [];
    if (userSessions.length === 0) continue;

    // Pick the historical OutstationSession covering the claim's date(s)
    let matched = null;
    if (minClaimDate && maxClaimDate) {
      matched = userSessions.find((s) => {
        if (!s.startedDateIST) return false;
        const endDate = s.status === 'ACTIVE' ? '9999-12-31' : (s.closedDateIST || s.startedDateIST);
        return s.startedDateIST <= maxClaimDate && endDate >= minClaimDate;
      }) || userSessions.find((s) => s.startedDateIST && s.startedDateIST <= maxClaimDate);
    }
    if (!matched) {
      matched = userSessions.find((s) => s.status === 'ACTIVE') || userSessions[0];
    }
    if (!matched) continue;

    let distanceMeters = null;
    let distanceKm = null;

    if (useLiveDistance) {
      const u = userMap.get(uid);
      const att = attByUser.get(uid) || null;
      const live = liveByUser.get(uid) || null;
      const wp = (u?.workingPlace && typeof u.workingPlace === 'object' && u.workingPlace.latitude != null)
        ? u.workingPlace
        : fallbackWp;

      const liveCoords = Array.isArray(live?.lastLocation?.coordinates) && live.lastLocation.coordinates.length === 2
        ? { lat: Number(live.lastLocation.coordinates[1]), lng: Number(live.lastLocation.coordinates[0]) }
        : null;
      const liveValid = liveCoords && Number.isFinite(liveCoords.lat) && Number.isFinite(liveCoords.lng) && !(liveCoords.lat === 0 && liveCoords.lng === 0);
      const liveTimeMs = live?.lastUpdate ? new Date(live.lastUpdate).getTime() : 0;
      const isLiveToday = liveValid && liveTimeMs >= todayStartIST.getTime();

      const punchOutLoc = att?.punchOut?.location?.latitude != null && att?.punchOut?.location?.longitude != null
        ? { lat: Number(att.punchOut.location.latitude), lng: Number(att.punchOut.location.longitude) }
        : null;
      const attTracked = att?.lastTrackedLocation?.latitude != null && att?.lastTrackedLocation?.longitude != null
        ? { lat: Number(att.lastTrackedLocation.latitude), lng: Number(att.lastTrackedLocation.longitude) }
        : null;
      const punchInLoc = att?.punchIn?.location?.latitude != null && att?.punchIn?.location?.longitude != null
        ? { lat: Number(att.punchIn.location.latitude), lng: Number(att.punchIn.location.longitude) }
        : null;

      let curLat = null;
      let curLng = null;
      if (isLiveToday) {
        curLat = liveCoords.lat;
        curLng = liveCoords.lng;
      } else if (punchOutLoc) {
        curLat = punchOutLoc.lat;
        curLng = punchOutLoc.lng;
      } else if (attTracked) {
        curLat = attTracked.lat;
        curLng = attTracked.lng;
      } else if (punchInLoc) {
        curLat = punchInLoc.lat;
        curLng = punchInLoc.lng;
      } else if (liveValid) {
        curLat = liveCoords.lat;
        curLng = liveCoords.lng;
      }

      if (curLat != null && curLng != null && wp && wp.latitude != null && wp.longitude != null) {
        const dm = haversineMeters(curLat, curLng, Number(wp.latitude), Number(wp.longitude));
        if (Number.isFinite(dm)) {
          distanceMeters = Math.round(dm);
          distanceKm = Math.round((dm / 1000) * 10) / 10;
        }
      }
    }

    // Fallback to the OutstationSession's own recorded distance if live GPS wasn't used/available
    if (distanceMeters === null) {
      const recKm = Number(matched.maxDistanceKm || matched.startDistanceKm || 0);
      if (recKm > 0) {
        distanceKm = Math.round(recKm * 10) / 10;
        distanceMeters = Math.round(recKm * 1000);
      }
    }

    result[uid] = {
      employeeId: uid,
      status: 'OUTSTATION',
      distanceMeters,
      distanceKm,
      activeSession: {
        startedAt: matched.startedAt,
        startedDateIST: matched.startedDateIST,
        startedAfterCutoff: Boolean(matched.startedAfterCutoff),
        startDistanceKm: matched.startDistanceKm || 0,
        maxDistanceKm: matched.maxDistanceKm || 0,
      },
    };
  }

  return result;
}

/**
 * Employee submits an Outstation conversion request (when distance >= dynamic requestDistanceKm).
 * Date & Time are authoritatively stamped by the server (never editable by the employee).
 */
async function submitOutstationRequest({
  companyId,
  user,
  customerName = '',
  reason = '',
  lat = null,
  lng = null,
  address = '',
  io = null,
  now = new Date(),
}) {
  const userId = user?._id || user?.id;
  if (!companyId || !userId) {
    const err = new Error('Company and user context are required.');
    err.status = 400;
    throw err;
  }

  const cleanCustomer = String(customerName || '').trim();
  const cleanReason = String(reason || '').trim();
  if (cleanCustomer.length < 2) {
    const err = new Error('Please enter a valid Customer Name.');
    err.status = 400;
    throw err;
  }
  if (cleanReason.length < 3) {
    const err = new Error('Please enter a valid reason for Outstation.');
    err.status = 400;
    throw err;
  }

  const cfg = await getCompanyOutstationConfig(companyId);
  if (!cfg.enabled) {
    const err = new Error('Outstation rules are currently turned OFF for your company.');
    err.status = 400;
    throw err;
  }

  const [existingActive, existingPending, dbUser] = await Promise.all([
    OutstationSession.findOne({ companyId, userId, status: 'ACTIVE' }).lean(),
    OutstationRequest.findOne({ companyId, userId, status: 'PENDING' }).lean(),
    User.findById(userId)
      .select('name employeeIdCode workingPlace reportsTo')
      .populate('workingPlace', 'name address latitude longitude radius')
      .populate('reportsTo', 'name employeeIdCode')
      .lean(),
  ]);

  if (existingActive) {
    const err = new Error('Your Outstation status is already active.');
    err.status = 400;
    throw err;
  }
  if (existingPending) {
    const err = new Error('You already have a pending Outstation request awaiting approval.');
    err.status = 409;
    throw err;
  }

  let wp = dbUser?.workingPlace && typeof dbUser.workingPlace === 'object' && dbUser.workingPlace.latitude != null
    ? dbUser.workingPlace
    : null;
  if (!wp) {
    wp = await Location.findOne({ companyId, name: 'Office Main' }).select('name address latitude longitude').lean()
      || await Location.findOne({ companyId }).sort({ createdAt: 1 }).select('name address latitude longitude').lean();
  }
  if (!wp || wp.latitude == null || wp.longitude == null) {
    const err = new Error('Assigned working place coordinates are not configured. Contact Admin.');
    err.status = 400;
    throw err;
  }

  let reqLat = lat !== null && lat !== undefined && lat !== '' ? Number(lat) : null;
  let reqLng = lng !== null && lng !== undefined && lng !== '' ? Number(lng) : null;
  let resolvedAddress = String(address || '').trim();

  if (!Number.isFinite(reqLat) || !Number.isFinite(reqLng) || (reqLat === 0 && reqLng === 0)) {
    try {
      const { LiveEmployeeStatus } = require('../models/Tracking');
      const live = LiveEmployeeStatus
        ? await LiveEmployeeStatus.findOne({ companyId, userId }).select('lastLocation lastAddress').lean()
        : null;
      const coords = live?.lastLocation?.coordinates;
      if (Array.isArray(coords) && coords.length === 2 && Number.isFinite(coords[0]) && Number.isFinite(coords[1]) && !(coords[0] === 0 && coords[1] === 0)) {
        reqLng = coords[0];
        reqLat = coords[1];
        if (!resolvedAddress && live.lastAddress) resolvedAddress = String(live.lastAddress).trim();
      }
    } catch (_) {}
  }

  if (!Number.isFinite(reqLat) || !Number.isFinite(reqLng) || (reqLat === 0 && reqLng === 0)) {
    const err = new Error('Current GPS location is required to submit an Outstation request. Please enable GPS and try again.');
    err.status = 400;
    throw err;
  }

  const distM = haversineMeters(reqLat, reqLng, Number(wp.latitude), Number(wp.longitude));
  const distanceMeters = Math.round(distM);
  const distanceKm = Math.round((distM / 1000) * 10) / 10;

  if (distanceMeters < cfg.requestDistanceMeters) {
    const err = new Error(
      `Outstation request is allowed only beyond ${cfg.requestDistanceKm} km from your working place (current distance: ${distanceKm} km).`
    );
    err.status = 400;
    throw err;
  }

  if (!resolvedAddress) {
    resolvedAddress = `${reqLat.toFixed(4)}, ${reqLng.toFixed(4)}`;
  }

  const ts = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const ist = getISTDateComponents(ts);
  const requestedDateIST = `${ist.year}-${pad2(ist.month + 1)}-${pad2(ist.date)}`;
  const requestedTimeIST = `${pad2(ist.hour)}:${pad2(ist.minute)}`;

  const approverObj = dbUser?.reportsTo && typeof dbUser.reportsTo === 'object' ? dbUser.reportsTo : null;
  const approverId = approverObj?._id || (dbUser?.reportsTo && mongoose.Types.ObjectId.isValid(String(dbUser.reportsTo)) ? dbUser.reportsTo : null);
  const approverName = approverObj?.name || '';

  let created;
  try {
    created = await OutstationRequest.create({
      companyId,
      userId,
      approverId: approverId || null,
      approverName,
      status: 'PENDING',
      requestedAt: ts,
      requestedDateIST,
      requestedTimeIST,
      gpsLat: reqLat,
      gpsLng: reqLng,
      gpsAddress: resolvedAddress,
      distanceMeters,
      distanceKm,
      thresholdKmUsed: cfg.requestDistanceKm,
      customerName: cleanCustomer,
      reason: cleanReason,
    });
  } catch (err) {
    if (err && err.code === 11000) {
      const dup = new Error('You already have a pending Outstation request awaiting approval.');
      dup.status = 409;
      throw dup;
    }
    throw err;
  }

  if (approverId) {
    try {
      const { createAndSendNotification } = require('./notificationService');
      if (typeof createAndSendNotification === 'function') {
        await createAndSendNotification({
          title: 'Outstation Request Pending',
          description: `${dbUser?.name || 'An employee'} requested Outstation (${distanceKm} km away, Customer: ${cleanCustomer}). Tap Other Approvals to review.`,
          type: 'attendance notification',
          autoType: 'general',
          isAuto: true,
          targetType: 'Specific Employees',
          employees: [approverId],
          companyId,
          data: { screen: 'OtherApprovals', requestId: String(created._id), employeeId: String(userId) },
        }, io).catch(() => {});
      }
    } catch (_) {}
  }

  return created.toObject();
}

/**
 * Employee's own Outstation requests history.
 */
async function getMyOutstationRequests({ companyId, userId, limit = 20 }) {
  if (!companyId || !userId) return [];
  return OutstationRequest.find({ companyId, userId })
    .populate('approverId', 'name employeeIdCode')
    .sort({ createdAt: -1 })
    .limit(Math.min(50, Math.max(1, Number(limit) || 20)))
    .lean();
}

/**
 * Reporting Manager's team Outstation requests (used by Mobile Other Approvals screen).
 */
async function getTeamOutstationRequests({ companyId, approverUser, status = 'PENDING' }) {
  const approverId = approverUser?._id || approverUser?.id;
  if (!companyId || !approverId) return { items: [], pendingCount: 0 };

  const statusUpper = String(status || 'PENDING').trim().toUpperCase();
  const baseFilter = {
    companyId: new mongoose.Types.ObjectId(String(companyId)),
    approverId: new mongoose.Types.ObjectId(String(approverId)),
  };

  let statusFilter = {};
  if (statusUpper === 'PENDING') {
    statusFilter = { status: 'PENDING' };
  } else if (statusUpper === 'HISTORY' || statusUpper === 'DECIDED') {
    statusFilter = { status: { $in: ['APPROVED', 'REJECTED'] } };
  }

  const [items, pendingCount] = await Promise.all([
    OutstationRequest.find({ ...baseFilter, ...statusFilter })
      .populate('userId', 'name employeeIdCode department designation')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean(),
    OutstationRequest.countDocuments({ ...baseFilter, status: 'PENDING' }),
  ]);

  return { items, pendingCount };
}

function isSuperAdminActor(actorUser) {
  if (!actorUser) return false;
  const expenseAccess = require('../modules/hr/expense/services/expenseAccess');
  return Boolean(actorUser.isSuperAdmin) || expenseAccess.isSuperAdmin(actorUser);
}

function isCompanyAdminActor(actorUser) {
  if (!actorUser) return false;
  const expenseAccess = require('../modules/hr/expense/services/expenseAccess');
  return isSuperAdminActor(actorUser) || expenseAccess.isCompanyAdmin(actorUser);
}

function canActionOutstationRequest(reqDoc, actorUser) {
  if (!reqDoc || !actorUser) return false;
  const actorId = String(actorUser._id || actorUser.id || '');
  // Never allow self-approval or self-rejection of an Outstation request
  if (actorId && reqDoc.userId && String(reqDoc.userId) === actorId) return false;
  if (reqDoc.approverId && actorId && String(reqDoc.approverId) === actorId) return true;
  return isCompanyAdminActor(actorUser);
}

/**
 * Reporting Manager (or Super Admin / Company Admin) approves an Outstation request ->
 * converts employee status to OUTSTATION starting at the request's authoritative requestedAt.
 */
async function approveOutstationRequest({
  companyId,
  requestId,
  approverUser,
  remarks = '',
  io = null,
  now = new Date(),
}) {
  if (!requestId || !mongoose.Types.ObjectId.isValid(String(requestId))) {
    const err = new Error('Invalid Outstation request ID.');
    err.status = 400;
    throw err;
  }

  const reqDoc = await OutstationRequest.findById(requestId);
  if (!reqDoc) {
    const err = new Error('Outstation request not found.');
    err.status = 404;
    throw err;
  }

  const isSuper = isSuperAdminActor(approverUser);
  if (!isSuper && (!companyId || String(reqDoc.companyId) !== String(companyId))) {
    const err = new Error('Outstation request does not belong to your company.');
    err.status = 403;
    throw err;
  }

  if (!canActionOutstationRequest(reqDoc, approverUser)) {
    const err = new Error('Only the assigned Reporting Manager, Company Admin, or Super Admin can approve this Outstation request.');
    err.status = 403;
    throw err;
  }

  if (reqDoc.status !== 'PENDING') {
    const err = new Error(`This Outstation request has already been ${reqDoc.status.toLowerCase()}.`);
    err.status = 400;
    throw err;
  }

  // Atomically claim PENDING status to prevent concurrent approve/reject race conditions
  const claimedReq = await OutstationRequest.findOneAndUpdate(
    { _id: reqDoc._id, status: 'PENDING' },
    {
      $set: {
        status: 'APPROVED',
        decidedBy: approverUser?._id || approverUser?.id || null,
        decidedByName: approverUser?.name || 'Reporting Manager',
        decidedAt: now,
        decisionRemarks: String(remarks || '').trim(),
      },
    },
    { new: true }
  );
  if (!claimedReq) {
    const err = new Error('This Outstation request has already been processed.');
    err.status = 400;
    throw err;
  }

  const targetCompanyId = claimedReq.companyId;
  const targetUserId = claimedReq.userId;
  const cfg = await getCompanyOutstationConfig(targetCompanyId);
  const startTs = claimedReq.requestedAt instanceof Date && !Number.isNaN(claimedReq.requestedAt.getTime())
    ? claimedReq.requestedAt
    : now;
  const startedDateIST = claimedReq.requestedDateIST || toISTDateKey(startTs);
  const startedAfterCutoff = isAfterCutoffIST(startTs, cfg.cutoffTime);
  const distKmInt = Math.round(Number(claimedReq.distanceKm) || 0);

  let sessionDoc;
  try {
    sessionDoc = await OutstationSession.findOne({ companyId: targetCompanyId, userId: targetUserId, status: 'ACTIVE' });
    if (!sessionDoc) {
      try {
        sessionDoc = await OutstationSession.create({
          companyId: targetCompanyId,
          userId: targetUserId,
          status: 'ACTIVE',
          startedAt: startTs,
          startedDateIST,
          startedAfterCutoff,
          cutoffTimeUsed: cfg.cutoffTime,
          afterCutoffLimitSnapshot: cfg.afterCutoffFoodLimit,
          thresholdKmUsed: claimedReq.thresholdKmUsed || cfg.requestDistanceKm,
          startDistanceKm: distKmInt,
          maxDistanceKm: distKmInt,
          startSource: 'MANAGER_APPROVED',
          updatedBy: approverUser?._id || approverUser?.id || null,
        });
      } catch (createErr) {
        if (createErr?.code === 11000) {
          sessionDoc = await OutstationSession.findOne({ companyId: targetCompanyId, userId: targetUserId, status: 'ACTIVE' });
          if (!sessionDoc) throw createErr;
        } else {
          throw createErr;
        }
      }
    }
  } catch (sessionErr) {
    await OutstationRequest.updateOne(
      { _id: claimedReq._id, status: 'APPROVED', decidedAt: now },
      { $set: { status: 'PENDING', decidedBy: null, decidedByName: '', decidedAt: null, decisionRemarks: '' } }
    ).catch(() => {});
    throw sessionErr;
  }

  claimedReq.sessionId = sessionDoc._id;
  await OutstationRequest.updateOne({ _id: claimedReq._id }, { $set: { sessionId: sessionDoc._id } }).catch(() => {});

  try {
    const ist = getISTDateComponents(now);
    const todayUtc = new Date(Date.UTC(ist.year, ist.month, ist.date));
    await Attendance.updateMany(
      { companyId: targetCompanyId, user: targetUserId, date: todayUtc },
      {
        $set: {
          isOutstation: true,
          wasOutstation: true,
          outstationDistanceKm: distKmInt,
          outstationDetectedAt: sessionDoc.startedAt,
        },
      }
    );
  } catch (_) {}

  try {
    const { LiveEmployeeStatus } = require('../models/Tracking');
    if (LiveEmployeeStatus) {
      const liveSet = { isOutstation: true, outstationDistanceKm: distKmInt };
      const hasReqCoords = Number.isFinite(Number(claimedReq.gpsLat)) && Number.isFinite(Number(claimedReq.gpsLng))
        && !(Number(claimedReq.gpsLat) === 0 && Number(claimedReq.gpsLng) === 0);
      if (hasReqCoords) {
        liveSet.lastLocation = { type: 'Point', coordinates: [Number(claimedReq.gpsLng), Number(claimedReq.gpsLat)] };
        if (claimedReq.gpsAddress) liveSet.lastAddress = claimedReq.gpsAddress;
        liveSet.lastUpdate = now;
      }
      await LiveEmployeeStatus.findOneAndUpdate(
        { companyId: targetCompanyId, userId: targetUserId },
        { $set: liveSet }
      ).catch(() => {});
    }
  } catch (_) {}

  try {
    const trackingCache = require('./trackingCache');
    if (trackingCache?.liveStatus) {
      trackingCache.liveStatus.update(String(targetUserId), String(targetCompanyId), {
        isOutstation: true,
        outstationDistanceKm: distKmInt,
      }).catch(() => {});
    }
    if (trackingCache?.invalidateAttendance) {
      trackingCache.invalidateAttendance(targetUserId);
    }
  } catch (_) {}

  try {
    if (io) {
      const emp = await User.findById(targetUserId).select('name').lean().catch(() => null);
      io.to(`company:${targetCompanyId}:admin`).emit('employeeOutstationAlert', {
        userId: targetUserId,
        name: emp?.name || 'Employee',
        isOutstation: true,
        distanceKm: distKmInt,
        timestamp: now,
      });
    }
  } catch (_) {}

  cacheActiveSession(targetCompanyId, targetUserId, sessionDoc.toObject());

  try {
    const { createAndSendNotification } = require('./notificationService');
    if (typeof createAndSendNotification === 'function') {
      await createAndSendNotification({
        title: 'Outstation Request Approved',
        description: `Your Outstation request (Customer: ${claimedReq.customerName}) was approved by ${claimedReq.decidedByName}. Your status is now Outstation.`,
        type: 'attendance notification',
        autoType: 'general',
        isAuto: true,
        targetType: 'Specific Employees',
        employees: [targetUserId],
        companyId: targetCompanyId,
        data: { screen: 'ExpenseDashboard', requestId: String(claimedReq._id), sessionId: String(sessionDoc._id) },
      }, io).catch(() => {});
    }
  } catch (_) {}

  return { request: claimedReq.toObject(), session: sessionDoc.toObject() };
}

/**
 * Reporting Manager (or Super Admin / Company Admin) rejects an Outstation request ->
 * employee status stays NORMAL.
 */
async function rejectOutstationRequest({
  companyId,
  requestId,
  approverUser,
  remarks = '',
  io = null,
  now = new Date(),
}) {
  if (!requestId || !mongoose.Types.ObjectId.isValid(String(requestId))) {
    const err = new Error('Invalid Outstation request ID.');
    err.status = 400;
    throw err;
  }

  const cleanRemarks = String(remarks || '').trim();
  if (cleanRemarks.length < 2) {
    const err = new Error('Please provide a reason for rejecting this Outstation request.');
    err.status = 400;
    throw err;
  }

  const reqDoc = await OutstationRequest.findById(requestId);
  if (!reqDoc) {
    const err = new Error('Outstation request not found.');
    err.status = 404;
    throw err;
  }

  const isSuper = isSuperAdminActor(approverUser);
  if (!isSuper && (!companyId || String(reqDoc.companyId) !== String(companyId))) {
    const err = new Error('Outstation request does not belong to your company.');
    err.status = 403;
    throw err;
  }

  if (!canActionOutstationRequest(reqDoc, approverUser)) {
    const err = new Error('Only the assigned Reporting Manager, Company Admin, or Super Admin can reject this Outstation request.');
    err.status = 403;
    throw err;
  }

  if (reqDoc.status !== 'PENDING') {
    const err = new Error(`This Outstation request has already been ${reqDoc.status.toLowerCase()}.`);
    err.status = 400;
    throw err;
  }

  const claimedReq = await OutstationRequest.findOneAndUpdate(
    { _id: reqDoc._id, status: 'PENDING' },
    {
      $set: {
        status: 'REJECTED',
        decidedBy: approverUser?._id || approverUser?.id || null,
        decidedByName: approverUser?.name || 'Reporting Manager',
        decidedAt: now,
        decisionRemarks: cleanRemarks,
      },
    },
    { new: true }
  );
  if (!claimedReq) {
    const err = new Error('This Outstation request has already been processed.');
    err.status = 400;
    throw err;
  }

  try {
    const { createAndSendNotification } = require('./notificationService');
    if (typeof createAndSendNotification === 'function') {
      await createAndSendNotification({
        title: 'Outstation Request Rejected',
        description: `Your Outstation request (Customer: ${claimedReq.customerName}) was rejected by ${claimedReq.decidedByName}. Reason: ${cleanRemarks}`,
        type: 'attendance notification',
        autoType: 'general',
        isAuto: true,
        targetType: 'Specific Employees',
        employees: [claimedReq.userId],
        companyId: claimedReq.companyId,
        data: { screen: 'Dashboard', requestId: String(claimedReq._id) },
      }, io).catch(() => {});
    }
  } catch (_) {}

  return { request: claimedReq.toObject() };
}

module.exports = {
  DEFAULT_OUTSTATION_RULES,
  toISTDateKey,
  addDaysToDateKey,
  parseCutoffTime,
  parseCutoffTimeStrict,
  formatCutoffTime12h,
  isAfterCutoffIST,
  isBeforeMorningCutoffIST,
  diffDaysDateKeys,
  haversineMeters,
  resolveOutstationRules,
  isDefaultExemptLevelName,
  isBodUser,
  isUserOutstationExempt,
  invalidateCompanyOutstationConfig,
  invalidateActiveSessionCache,
  getCompanyOutstationConfig,
  getActiveSession,
  activateOutstationIfNeeded,
  closeActiveOutstation,
  dismissNearWorkplacePrompt,
  adminSetEmployeeOutstationStatus,
  getCompanyOutstationDashboard,
  getClaimOutstationSummary,
  evaluateEmployeeOutstationDates,
  getQualifyingSessionsForUsers,
  getUserOutstationClaimState,
  submitOutstationRequest,
  getMyOutstationRequests,
  getTeamOutstationRequests,
  canActionOutstationRequest,
  approveOutstationRequest,
  rejectOutstationRequest,
};
