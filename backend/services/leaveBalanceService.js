const Leave = require('../models/Leave');
const LeaveType = require('../models/LeaveType');
const LeaveBalance = require('../models/LeaveBalance');
const periodService = require('./leave/periodService');
const policyService = require('./leave/policyService');
const ledgerService = require('./leave/ledgerService');
const validationService = require('./leave/validationService');
const daysService = require('./leave/daysService');

// Re-export the day/context helpers (used by controllers and other services).
exports.getCompanyLeaveContext = daysService.getCompanyLeaveContext;
exports.calculateLeaveDays = daysService.calculateLeaveDays;
exports.calculateSandwichLeaveDays = daysService.calculateSandwichLeaveDays;
exports.isOffDayIST = daysService.isOffDayIST;
exports.toISTDateKey = daysService.toISTDateKey;
exports.getPeriodWindow = periodService.getPeriodWindow;
exports.getHalfYearWindow = periodService.getHalfYearWindow;
exports.resolveLeaveType = validationService.resolveLeaveType;

const getThreeMonthEligibleDate = (joiningDate) => {
  if (!joiningDate) return null;
  const join = new Date(joiningDate);
  if (isNaN(join.getTime())) return null;
  const eligibleDate = new Date(join.getTime());
  eligibleDate.setMonth(eligibleDate.getMonth() + 3);
  return eligibleDate;
};

const hasCrossedThreeMonths = (joiningDate, refDate = new Date()) => {
  const eligibleDate = getThreeMonthEligibleDate(joiningDate);
  if (!eligibleDate) return false;
  const ref = new Date(refDate);
  if (isNaN(ref.getTime())) return false;
  return ref.getTime() >= eligibleDate.getTime();
};

const resolveLeaveBenefitsEnabled = (user, refDate = new Date()) => {
  if (!user) return false;
  const eligibleDate = getThreeMonthEligibleDate(user.joiningDate);
  const ref = new Date(refDate);
  const crossedThreeMonths = Boolean(eligibleDate && !isNaN(ref.getTime()) && ref.getTime() >= eligibleDate.getTime());

  const updatedAt = user.leaveBenefitsUpdatedAt ? new Date(user.leaveBenefitsUpdatedAt) : null;
  const hasManualOverride =
    typeof user.leaveBenefitsEnabled === 'boolean' &&
    updatedAt &&
    !isNaN(updatedAt.getTime());

  if (hasManualOverride) {
    if (user.leaveBenefitsEnabled === false && crossedThreeMonths && updatedAt.getTime() < eligibleDate.getTime()) {
      return true;
    }
    return user.leaveBenefitsEnabled;
  }

  return crossedThreeMonths;
};

exports.hasCrossedThreeMonths = hasCrossedThreeMonths;
exports.resolveLeaveBenefitsEnabled = resolveLeaveBenefitsEnabled;

const isBlockedByLeaveBenefits = (user, lt) =>
  Boolean(lt?.applicableForLeaveBenefits) && !resolveLeaveBenefitsEnabled(user);
exports.isBlockedByLeaveBenefits = isBlockedByLeaveBenefits;

// Check if user has completed at least `minMonths` continuous service by `refDate`
const hasCompletedServiceMonths = (joiningDate, minMonths, refDate = new Date()) => {
  const reqMonths = Number(minMonths) || 0;
  if (reqMonths <= 0) return true;
  if (!joiningDate) return true;
  const join = new Date(joiningDate);
  const ref = new Date(refDate);
  if (isNaN(join.getTime()) || isNaN(ref.getTime())) return true;
  const eligibleDate = new Date(join.getTime());
  eligibleDate.setMonth(eligibleDate.getMonth() + reqMonths);
  return ref.getTime() >= eligibleDate.getTime();
};
exports.hasCompletedServiceMonths = hasCompletedServiceMonths;

// Compute carry-forward balance accumulated from completed prior periods (up to 5 periods back)
const computeCarryForwardDays = async ({
  user,
  companyId,
  lt,
  policy,
  rules,
  currentPeriod,
  approvedLeaves,
  context,
  overrides,
  userKey,
}) => {
  if (!policy || !policy.carryForward) return 0;
  if (!['YEARLY', 'FISCAL_YEAR'].includes(policy.periodType)) return 0;

  const joinTime = user?.joiningDate ? new Date(user.joiningDate).getTime() : 0;
  // Walk backwards up to 5 completed periods, then accumulate chronologically forward
  const priorPeriods = [];
  const yearCycle = context?.leaveYearCycle || 'APRIL_MARCH';
  let cursor = periodService.getPreviousPeriodWindow(policy.periodType, currentPeriod, yearCycle);
  for (let i = 0; i < 5 && cursor; i++) {
    if (joinTime && cursor.end.getTime() < joinTime) break;
    priorPeriods.unshift(cursor);
    cursor = periodService.getPreviousPeriodWindow(policy.periodType, cursor, yearCycle);
  }
  if (priorPeriods.length === 0) return 0;

  let carried = 0;
  const maxCF = Number(policy.maxCarryForward) || 0; // 0 = unlimited carry forward

  for (const p of priorPeriods) {
    const resolvedPrev = user
      ? await policyService.effectiveEntitlement(user, companyId, lt._id, policy, rules, p.end)
      : null;
    const prevBase = Math.max(0, resolvedPrev ? resolvedPrev.days : effectiveLimit(lt, overrides, userKey));
    const prevUsed = sumDays(approvedLeaves, context, lt, p);
    let prevEncashed = 0;
    try {
      const ledgerSum = await ledgerService.summarize(companyId, user._id || user.id, lt._id, p.periodKey);
      prevEncashed = ledgerSum?.encashed || 0;
    } catch (_) {}

    let unused = Math.max(0, prevBase + carried - prevUsed - prevEncashed);
    if (maxCF > 0) {
      unused = Math.min(unused, maxCF);
    }
    carried = Math.round(unused * 2) / 2;
  }

  return carried;
};

const restructureDate = (date) => daysService.getStartOfDayIST(new Date(date));

// Load per-employee custom leave allowances for one (or many) users.
// Returns a Map: userKey -> Map(leaveTypeRef|code -> LeaveBalance doc)
exports.getBalanceOverrides = async (userIds, companyId) => {
  if (!userIds || (Array.isArray(userIds) && userIds.length === 0)) return new Map();
  const list = Array.isArray(userIds) ? userIds : [userIds];
  const docs = await LeaveBalance.find({
    userId: { $in: list },
    ...(companyId ? { companyId } : {}),
  }).lean();

  const byUser = new Map();
  docs.forEach((doc) => {
    const key = doc.userId.toString();
    if (!byUser.has(key)) byUser.set(key, new Map());
    const inner = byUser.get(key);
    inner.set(doc.leaveTypeRef ? doc.leaveTypeRef.toString() : doc.code, doc);
    if (doc.code) inner.set(doc.code, doc);
  });
  return byUser;
};

// Effective limit for a leave type: custom allowance if HR set one, else type default.
const effectiveLimit = (lt, overrideMap, userKey) => {
  if (overrideMap && userKey && overrideMap.has(userKey)) {
    const inner = overrideMap.get(userKey);
    const override = (lt._id && inner.get(lt._id.toString())) || (inner.get(lt.code) || null);
    if (override && typeof override.limit === 'number') return override.limit;
  }
  return lt.limit;
};

const resolveAllowedDays = (lt, policy, resolved) => {
  if (resolved && Array.isArray(resolved.allowedDays) && resolved.allowedDays.length > 0) return resolved.allowedDays;
  if (policy && Array.isArray(policy.allowedDays) && policy.allowedDays.length > 0) return policy.allowedDays;
  if (lt && Array.isArray(lt.allowedDays) && lt.allowedDays.length > 0) return lt.allowedDays;
  return [];
};

// Given a leave and a period, decide whether it belongs to that period.
// When the leave has an explicit periodKey (e.g. "2026-MONTHLY-11" vs "2026-QUARTERLY-3"),
// strictly match by periodKey so leaves taken under a previous allocation policy (like old
// Monthly casual leaves) are never deducted from a newly switched period (like Quarterly).
const inPeriod = (l, period) => {
  if (!period) return true;
  if (!l || !l.startDate) return false;
  if (l.periodKey && period.periodKey) {
    return l.periodKey === period.periodKey;
  }
  const snapPeriodType = l.policySnapshot?.periodType;
  if (snapPeriodType && period.periodType && snapPeriodType !== period.periodType) {
    return false;
  }
  const d = restructureDate(l.startDate);
  if (!d || isNaN(d.getTime())) return false;
  const start = new Date(period.start).getTime();
  const end = new Date(period.end).getTime();
  const t = d.getTime();
  return t >= start && t <= end;
};
exports.inPeriod = inPeriod;

// Sum working days of leaves filtered to a given type + period.
const sumDays = (leaves, context, lt, period) =>
  leaves
    .filter((l) => {
      if (period && !inPeriod(l, period)) {
        return false;
      }
      const nameA = (l.leaveType || '').toLowerCase().trim();
      const nameB = (lt.name || '').toLowerCase().trim();
      const codeB = (lt.code || '').toLowerCase().trim();
      const sameType =
        nameA === nameB ||
        nameA === codeB ||
        (nameA && nameB && (nameA.includes(nameB) || nameB.includes(nameA))) ||
        (l.leaveTypeRef && lt._id && l.leaveTypeRef.toString() === lt._id.toString());
      return sameType;
    })
    .reduce((acc, l) => acc + exports.calculateLeaveDays(l, context), 0);

// Compute per-type quotas (used/balance/pending) for an employee in the
// period of a reference date (defaults to today).
// Policy-aware: entitlement comes from leave policy rules when configured;
// otherwise falls back to legacy LeaveType.limit / HR LeaveBalance override.
exports.getEmployeeQuotas = async (userId, companyId, refDate = new Date()) => {
  const user = await require('../models/User').findById(userId).lean();
  const targetCompanyId = companyId || user?.companyId || null;

  let [context, activeTypes, approvedLeaves, pendingLeaves, overrides] = await Promise.all([
    exports.getCompanyLeaveContext(targetCompanyId, user),
    LeaveType.find({
      status: 'active',
      ...(targetCompanyId ? { $or: [{ companyId: targetCompanyId }, { companyId: null }, { companyId: { $exists: false } }] } : {})
    }).lean(),
    Leave.find({ user: userId, status: 'Approved' }).lean(),
    Leave.find({ user: userId, status: 'Pending' }).lean(),
    exports.getBalanceOverrides(userId, targetCompanyId),
  ]);

  if (!activeTypes || activeTypes.length === 0) {
    activeTypes = await LeaveType.find({ status: 'active' }).lean();
  }
  if (!activeTypes || activeTypes.length === 0) {
    activeTypes = await LeaveType.find({}).lean();
  }

  // Fallback default leave types if database contains no LeaveType records
  if (!activeTypes || activeTypes.length === 0) {
    const userBalance = Math.max(0, user?.leaveBalance ?? 12);
    activeTypes = [
      { name: 'Casual Leave', code: 'CL', limit: userBalance, limitType: 'Yearly', sequenceOrder: 1 },
      { name: 'Sick Leave', code: 'SL', limit: 10, limitType: 'Yearly', sequenceOrder: 2 },
      { name: 'Paid Leave', code: 'PL', limit: 15, limitType: 'Yearly', sequenceOrder: 3 },
    ];
  }

  if (activeTypes.some((t) => t._id && typeof t.sequenceOrder !== 'number')) {
    try {
      const { syncCompanyLeaveSequence } = require('../controllers/leaveTypes');
      await syncCompanyLeaveSequence(targetCompanyId);
      activeTypes = await LeaveType.find({ _id: { $in: activeTypes.map((t) => t._id) } }).lean();
    } catch (_) {}
  }

  activeTypes.sort((a, b) => (a.sequenceOrder || 999) - (b.sequenceOrder || 999));

  const userKey = userId.toString();
  const rows = [];

  for (const lt of activeTypes) {
    const policy = lt._id ? await policyService.policyForType(targetCompanyId, lt._id) : null;
    let period;
    let limit;

    let isIneligible = false;
    let resolved = null;
    let carryForwardDays = 0;
    const yearCycle = context?.leaveYearCycle || 'APRIL_MARCH';
    if (policy) {
      const rules = await policyService.rulesForPolicies([policy._id]);
      const hasTargetRules = rules && rules.some(r => r.scopeType !== 'company');
      resolved = await policyService.effectiveEntitlement(user, targetCompanyId, lt._id, policy, rules, refDate);
      period = periodService.getPeriodWindow(policy.periodType, refDate, yearCycle);
      if (hasTargetRules && !resolved) {
        limit = 0;
        isIneligible = true;
      } else {
        let baseLimit = Math.max(0, resolved ? resolved.days : effectiveLimit(lt, overrides, userKey));
        if (policy.periodType === 'HALF_YEARLY' && policy.halfYearCaps?.enabled) {
          const halfCap = period.half === 'H1' ? Number(policy.halfYearCaps.h1Max || 0) : Number(policy.halfYearCaps.h2Max || 0);
          if (halfCap > 0) baseLimit = halfCap;
        }
        carryForwardDays = await computeCarryForwardDays({
          user,
          companyId: targetCompanyId,
          lt,
          policy,
          rules,
          currentPeriod: period,
          approvedLeaves,
          context,
          overrides,
          userKey,
        });
        limit = baseLimit + carryForwardDays;
      }
      if (!isIneligible && policy.minServiceMonths > 0 && !hasCompletedServiceMonths(user?.joiningDate, policy.minServiceMonths, refDate)) {
        isIneligible = true;
      }
    } else {
      const fallbackPeriodType = periodService.periodTypeFromLimitType(lt.limitType, lt.code);
      period = periodService.getPeriodWindow(fallbackPeriodType, refDate, yearCycle);
      limit = Math.max(0, effectiveLimit(lt, overrides, userKey));
    }

    const isUnlimited = lt.hasLimit === false || (resolved && resolved.hasLimit === false);
    if (isUnlimited) {
      isIneligible = false;
    }

    const blockedByLeaveBenefits = isBlockedByLeaveBenefits(user, lt);
    if (blockedByLeaveBenefits) {
      isIneligible = true;
    }

    const cleanLimit = blockedByLeaveBenefits ? 0 : (isUnlimited ? 'No Limit' : Math.round((Number(limit) || 0) * 2) / 2);
    const cleanUsed = Math.round((Number(sumDays(approvedLeaves, context, lt, period)) || 0) * 2) / 2;
    const cleanPending = Math.round((Number(sumDays(pendingLeaves, context, lt, period)) || 0) * 2) / 2;
    const cleanBalance = blockedByLeaveBenefits ? 0 : (isUnlimited ? 'No Limit' : Math.max(0, Math.round((cleanLimit - cleanUsed) * 2) / 2));
    const encashMinYears = Number(policy?.encashmentMinYears) || 0;
    const encashmentEligible = encashMinYears > 0
      ? hasCompletedServiceMonths(user?.joiningDate, encashMinYears * 12, refDate)
      : false;

    rows.push({
      name: lt.name,
      code: lt.code,
      isPaid: Boolean(lt.isPaid),
      applicableForLeaveBenefits: Boolean(lt.applicableForLeaveBenefits),
      hasLimit: !isUnlimited,
      limit: cleanLimit,
      carryForwardDays,
      maxAnnualUsage: policy?.maxAnnualUsage || null,
      sandwichRule: Boolean(policy?.sandwichRule),
      halfYearCaps: policy?.halfYearCaps || null,
      minServiceMonths: Number(policy?.minServiceMonths) || 0,
      cannotClubWith: Array.isArray(policy?.cannotClubWith) ? policy.cannotClubWith : [],
      isBirthdayLeave: Boolean(policy?.isBirthdayLeave),
      allowSameDay: policy ? policy.allowSameDay !== false : true,
      encashmentMinYears: encashMinYears,
      encashmentEligible,
      limitType: periodService.periodLabelFromPeriodType(
        policy ? policy.periodType : periodService.periodTypeFromLimitType(lt.limitType, lt.code)
      ),
      periodType: policy ? policy.periodType : periodService.periodTypeFromLimitType(lt.limitType, lt.code),
      periodLabel: period?.label || '',
      leaveYearCycle: yearCycle,
      genderRestriction: lt.genderRestriction,
      allowedDurations: lt.allowedDurations || ['Full Day', 'Half Day', 'Multiple Days'],
      allowFullDay: lt.allowFullDay !== false,
      allowHalfDay: lt.allowHalfDay !== false,
      allowMultipleDays: lt.allowMultipleDays !== false,
      allowedDays: resolveAllowedDays(lt, policy, resolved),
      maxAdvanceDays: policyService.resolveMaxAdvanceDays(lt, policy, resolved),
      sequenceOrder: lt.sequenceOrder || policy?.sequenceOrder || (rows.length + 1),
      leaveTypeRef: lt._id || null,
      periodStart: period.start,
      periodEnd: period.end,
      periodKey: period.periodKey,
      used: cleanUsed,
      pending: cleanPending,
      balance: cleanBalance,
      ineligible: isIneligible,
    });
  }

  rows.sort((a, b) => (a.sequenceOrder || 999) - (b.sequenceOrder || 999));
  return rows;
};

// Bulk compute per-employee quotas for many employees at once (used by the
// leave dashboard). Returns a Map keyed by userId.
exports.getEmployeesQuotasMap = async (userIds, companyId, refDate = new Date()) => {
  const context = await exports.getCompanyLeaveContext(companyId);
  const [activeTypes, approvedLeaves, pendingLeaves, overrides] = await Promise.all([
    LeaveType.find({ status: 'active', ...(companyId ? { companyId } : {}) }).lean(),
    Leave.find({
      user: { $in: userIds },
      ...(companyId ? { companyId } : {}),
      status: 'Approved',
    }).lean(),
    Leave.find({
      user: { $in: userIds },
      ...(companyId ? { companyId } : {}),
      status: 'Pending',
    }).lean(),
    exports.getBalanceOverrides(userIds, companyId),
  ]);

  activeTypes.sort((a, b) => (a.sequenceOrder || 999) - (b.sequenceOrder || 999));
  const users = await require('../models/User').find({ _id: { $in: userIds } }).lean();
  const usersById = new Map(users.map((u) => [u._id.toString(), u]));

  const policiesByType = {};
  const rulesCache = {};

  const quotasMap = new Map();
  for (const uid of userIds) {
    const key = uid.toString();
    const user = usersById.get(key);
    const rows = [];

    for (const lt of activeTypes) {
      if (!policiesByType[lt._id.toString()]) {
        policiesByType[lt._id.toString()] = await policyService.policyForType(companyId, lt._id);
      }
      const policy = policiesByType[lt._id.toString()];
      let period;
      let limit;

      let isIneligible = false;
      let resolved = null;
      let carryForwardDays = 0;
      const yearCycle = context?.leaveYearCycle || 'APRIL_MARCH';
      if (policy) {
        if (!rulesCache[policy._id.toString()]) {
          rulesCache[policy._id.toString()] = await policyService.rulesForPolicies([policy._id]);
        }
        const rules = rulesCache[policy._id.toString()] || [];
        const hasTargetRules = rules && rules.some(r => r.scopeType !== 'company');
        resolved = user ? await policyService.effectiveEntitlement(user, companyId, lt._id, policy, rules, refDate) : null;
        period = periodService.getPeriodWindow(policy.periodType, refDate, yearCycle);
        if (hasTargetRules && !resolved) {
          limit = 0;
          isIneligible = true;
        } else {
          let baseLimit = Math.max(0, resolved ? resolved.days : effectiveLimit(lt, overrides, key));
          if (policy.periodType === 'HALF_YEARLY' && policy.halfYearCaps?.enabled) {
            const halfCap = period.half === 'H1' ? Number(policy.halfYearCaps.h1Max || 0) : Number(policy.halfYearCaps.h2Max || 0);
            if (halfCap > 0) baseLimit = halfCap;
          }
          const userApprovedForCf = approvedLeaves.filter((l) => l.user && l.user.toString() === key);
          carryForwardDays = user ? await computeCarryForwardDays({
            user,
            companyId,
            lt,
            policy,
            rules,
            currentPeriod: period,
            approvedLeaves: userApprovedForCf,
            context,
            overrides,
            userKey: key,
          }) : 0;
          limit = baseLimit + carryForwardDays;
        }
        if (!isIneligible && policy.minServiceMonths > 0 && !hasCompletedServiceMonths(user?.joiningDate, policy.minServiceMonths, refDate)) {
          isIneligible = true;
        }
      } else {
        const fallbackPeriodType = periodService.periodTypeFromLimitType(lt.limitType, lt.code);
        period = periodService.getPeriodWindow(fallbackPeriodType, refDate, yearCycle);
        limit = effectiveLimit(lt, overrides, key);
      }

      const isUnlimited = lt.hasLimit === false || (resolved && resolved.hasLimit === false);
      if (isUnlimited) {
        isIneligible = false;
      }

      const blockedByLeaveBenefits = isBlockedByLeaveBenefits(user, lt);
      if (blockedByLeaveBenefits) {
        isIneligible = true;
      }

      const userApproved = approvedLeaves.filter((l) => l.user && l.user.toString() === key);
      const userPending = pendingLeaves.filter((l) => l.user && l.user.toString() === key);

      const cleanLimit = blockedByLeaveBenefits ? 0 : (isUnlimited ? 'No Limit' : Math.round((Number(limit) || 0) * 2) / 2);
      const cleanUsed = Math.round((Number(sumDays(userApproved, context, lt, period)) || 0) * 2) / 2;
      const cleanPending = Math.round((Number(sumDays(userPending, context, lt, period)) || 0) * 2) / 2;
      const cleanBalance = blockedByLeaveBenefits ? 0 : (isUnlimited ? 'No Limit' : Math.max(0, Math.round((cleanLimit - cleanUsed) * 2) / 2));

      rows.push({
        name: lt.name,
        code: lt.code,
        isPaid: Boolean(lt.isPaid),
        applicableForLeaveBenefits: Boolean(lt.applicableForLeaveBenefits),
        hasLimit: !isUnlimited,
        limit: cleanLimit,
        limitType: periodService.periodLabelFromPeriodType(
          policy ? policy.periodType : periodService.periodTypeFromLimitType(lt.limitType, lt.code)
        ),
        periodType: policy ? policy.periodType : periodService.periodTypeFromLimitType(lt.limitType, lt.code),
        allowedDurations: lt.allowedDurations || ['Full Day', 'Half Day', 'Multiple Days'],
        allowFullDay: lt.allowFullDay !== false,
        allowHalfDay: lt.allowHalfDay !== false,
        allowMultipleDays: lt.allowMultipleDays !== false,
        allowedDays: resolveAllowedDays(lt, policy, resolved),
        maxAdvanceDays: policyService.resolveMaxAdvanceDays(lt, policy, resolved),
        allowSameDay: policy ? policy.allowSameDay !== false : true,
        sequenceOrder: lt.sequenceOrder || policy?.sequenceOrder || (rows.length + 1),
        used: cleanUsed,
        pending: cleanPending,
        balance: cleanBalance,
        ineligible: isIneligible,
      });
    }
    rows.sort((a, b) => (a.sequenceOrder || 999) - (b.sequenceOrder || 999));
    quotasMap.set(key, rows);
  }

  return quotasMap;
};

// Check whether an employee can apply for `requestedDays` of a leave type.
// Policy-aware: entitlement comes from policy rules when configured; otherwise
// falls back to legacy LeaveType.limit / HR LeaveBalance override.
exports.canApplyForLeave = async (userId, companyId, lt, requestedDays, refDate = new Date(), excludeLeaveId = null) => {
  const user = await require('../models/User').findById(userId).lean();
  if (isBlockedByLeaveBenefits(user, lt)) {
    return {
      allowed: false,
      reason: 'leave_benefits_disabled',
      hasLimit: true,
      limit: 0,
      used: 0,
      pending: 0,
      remaining: 0,
      message: `${lt.name} is applicable only for employees with Leave Benefits enabled.`,
    };
  }
  const context = await exports.getCompanyLeaveContext(companyId, user);

  const excludeFilter = excludeLeaveId ? { _id: { $ne: excludeLeaveId } } : {};
  const [approvedLeaves, pendingLeaves, overrides] = await Promise.all([
    Leave.find({ user: userId, ...(companyId ? { companyId } : {}), status: 'Approved', ...excludeFilter }).lean(),
    Leave.find({ user: userId, ...(companyId ? { companyId } : {}), status: 'Pending', ...excludeFilter }).lean(),
    exports.getBalanceOverrides(userId, companyId),
  ]);

  const policy = await policyService.policyForType(companyId, lt._id);
  let period;
  let limit;
  let resolved = null;

  const yearCycle = context?.leaveYearCycle || 'APRIL_MARCH';
  if (policy) {
    const rules = await policyService.rulesForPolicies([policy._id]);
    const hasTargetRules = rules && rules.some(r => r.scopeType !== 'company');
    resolved = await policyService.effectiveEntitlement(user, companyId, lt._id, policy, rules, refDate);
    period = periodService.getPeriodWindow(policy.periodType, refDate, yearCycle);
    if (hasTargetRules && !resolved) {
      return {
        allowed: false,
        reason: 'ineligible',
        limit: 0,
        remaining: 0,
        message: `${lt.name} is not applicable for your level/role.`,
      };
    }
    if (policy.minServiceMonths > 0 && !hasCompletedServiceMonths(user?.joiningDate, policy.minServiceMonths, refDate)) {
      return {
        allowed: false,
        reason: 'min_service',
        limit: 0,
        remaining: 0,
        message: `${lt.name} requires a minimum of ${policy.minServiceMonths} month(s) of continuous service.`,
      };
    }
    let baseLimit = resolved ? resolved.days : effectiveLimit(lt, overrides, userId.toString());
    if (policy.periodType === 'HALF_YEARLY' && policy.halfYearCaps?.enabled) {
      const halfCap = period.half === 'H1' ? Number(policy.halfYearCaps.h1Max || 0) : Number(policy.halfYearCaps.h2Max || 0);
      if (halfCap > 0) baseLimit = halfCap;
    }
    const carryForwardDays = await computeCarryForwardDays({
      user,
      companyId,
      lt,
      policy,
      rules,
      currentPeriod: period,
      approvedLeaves,
      context,
      overrides,
      userKey: userId.toString(),
    });
    limit = baseLimit + carryForwardDays;
  } else {
    const fallbackPeriodType = periodService.periodTypeFromLimitType(lt.limitType, lt.code);
    period = periodService.getPeriodWindow(fallbackPeriodType, refDate, yearCycle);
    limit = effectiveLimit(lt, overrides, userId.toString());
  }

  const used = sumDays(approvedLeaves, context, lt, period);
  const pending = sumDays(pendingLeaves, context, lt, period);

  const isUnlimited = lt.hasLimit === false || (resolved && resolved.hasLimit === false);
  if (isUnlimited) {
    return {
      allowed: true,
      hasLimit: false,
      limit: 'No Limit',
      used,
      pending,
      remaining: 'No Limit',
      period,
    };
  }

  // Annual utilization cap (e.g. LTA: max 7 leaves availed in a single fiscal year even with carry-forward)
  const annualCap = Number(policy?.maxAnnualUsage) || 0;
  if (annualCap > 0 && used + pending + requestedDays > annualCap) {
    return {
      allowed: false,
      reason: 'annual_cap',
      hasLimit: true,
      limit: annualCap,
      used,
      pending,
      remaining: Math.max(0, annualCap - (used + pending)),
      period,
      message: `${lt.name} allows a maximum of ${annualCap} day(s) per period (used/pending: ${used + pending}).`,
    };
  }

  return {
    allowed: used + pending + requestedDays <= limit,
    hasLimit: true,
    limit,
    used,
    pending,
    remaining: limit - (used + pending),
    period,
  };
};

// Upsert an employee's custom leave allowance for a leave type.
exports.setEmployeeLeaveBalance = async (
  userId,
  companyId,
  leaveTypeId,
  limit
) => {
  const type = leaveTypeId
    ? await LeaveType.findOne({ _id: leaveTypeId, ...(companyId ? { companyId } : {}) }).lean()
    : null;
  if (!type) {
    const err = new Error('Leave type not found');
    err.statusCode = 404;
    throw err;
  }
  if (typeof limit !== 'number' || limit < 0) {
    const err = new Error('Leave allowance must be a non-negative number');
    err.statusCode = 400;
    throw err;
  }

  const doc = await LeaveBalance.findOneAndUpdate(
    { companyId, userId, leaveTypeRef: type._id },
    {
      $set: {
        leaveType: type.name,
        code: type.code,
        limit,
        limitType: type.limitType,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return doc;
};

// Seed default leave allowances for a user from active leave types (used when
// the admin opens the balance manager so every type is visible/editable).
exports.ensureEmployeeBalances = async (userId, companyId) => {
  const activeTypes = await LeaveType.find({ status: 'active', ...(companyId ? { companyId } : {}) }).lean();
  const existing = await LeaveBalance.find({ userId, ...(companyId ? { companyId } : {}) }).lean();
  const existingMap = new Map(
    existing.map((doc) => [doc.leaveTypeRef ? doc.leaveTypeRef.toString() : doc.code, doc])
  );

  for (const lt of activeTypes) {
    const key = lt._id.toString();
    if (existingMap.has(key)) continue;
    await LeaveBalance.create({
      companyId,
      userId,
      leaveTypeRef: lt._id,
      leaveType: lt.name,
      code: lt.code,
      limit: lt.limit,
      limitType: lt.limitType,
    });
  }
  return activeTypes.length;
};