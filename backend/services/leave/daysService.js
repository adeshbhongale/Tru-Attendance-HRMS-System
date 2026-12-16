const CompanySetting = require('../../models/CompanySetting');
const Holiday = require('../../models/Holiday');
const { getISTDateComponents, getStartOfDayIST, createDateFromIST } = require('../../utils/timezone');
const { getHolidayQueryForUser } = require('../holidayPolicyService');

// Fetch leave context (weekly offs + employee's holiday policy dates) once per request.
// When userOrId is provided, loads ONLY that employee's assigned holiday policy dates.
exports.getCompanyLeaveContext = async (companyId, userOrId = null) => {
  const settings = companyId
    ? await CompanySetting.findOne({ companyId }).lean()
    : null;
  const weeklyOffs = (settings?.weeklyOffs && settings.weeklyOffs.length
    ? settings.weeklyOffs
    : ['Sunday']);

  let holidays = [];
  if (companyId) {
    const hQuery = userOrId
      ? await getHolidayQueryForUser(companyId, userOrId, { status: 'active' })
      : { companyId, status: 'active' };
    holidays = await Holiday.find(hQuery).select('holiday_date').lean();
  }
  const holidayDates = new Set(
    holidays.map((h) => {
      const c = getISTDateComponents(new Date(h.holiday_date));
      return `${c.year}-${c.month + 1}-${c.date}`;
    })
  );

  const leaveYearCycle = settings?.leaveYearCycle === 'JAN_DEC' ? 'JAN_DEC' : 'APRIL_MARCH';
  return { weeklyOffs, holidayDates, leaveYearCycle };
};

// Count leave days excluding weekly offs and company holidays.
// Half Day = 0.5; Full Day range counts only working days.
exports.calculateLeaveDays = (leave, context) => {
  if (leave.duration === 'Half Day') return 0.5;
  if (typeof leave.durationDays === 'number' && leave.durationDays > 0) {
    return leave.durationDays;
  }

  const weeklyOffs = context?.weeklyOffs || ['Sunday'];
  const holidayDates = context?.holidayDates || new Set();

  const start = getStartOfDayIST(new Date(leave.startDate));
  const end = getStartOfDayIST(new Date(leave.endDate)).getTime();

  let days = 0;
  const cursor = new Date(start);
  while (cursor.getTime() <= end) {
    const c = getISTDateComponents(cursor);
    const key = `${c.year}-${c.month + 1}-${c.date}`;
    if (!weeklyOffs.includes(c.dayName) && !holidayDates.has(key)) {
      days += 1;
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  if (days === 0 && leave.startDate && leave.endDate) {
    const totalDays = Math.ceil((new Date(leave.endDate) - new Date(leave.startDate)) / (1000 * 60 * 60 * 24)) + 1;
    return Math.max(1, totalDays);
  }

  return days;
};

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const toISTDateKey = (date) => {
  const c = getISTDateComponents(new Date(date));
  return `${c.year}-${String(c.month + 1).padStart(2, '0')}-${String(c.date).padStart(2, '0')}`;
};

const isOffDayIST = (date, context) => {
  const weeklyOffs = context?.weeklyOffs || ['Sunday'];
  const holidayDates = context?.holidayDates || new Set();
  const c = getISTDateComponents(date);
  const keyUnpadded = `${c.year}-${c.month + 1}-${c.date}`;
  const keyPadded = `${c.year}-${String(c.month + 1).padStart(2, '0')}-${String(c.date).padStart(2, '0')}`;
  return weeklyOffs.includes(c.dayName) || holidayDates.has(keyUnpadded) || holidayDates.has(keyPadded);
};

// Calculate working days + sandwiched weekly offs / holidays for a leave request.
// Handles BOTH:
//   1. Single continuous request spanning off-days (e.g. Sat..Mon -> Sun sandwiched = 3 days)
//   2. Separate adjacent leave requests flanking off-days (e.g. approved Sat + new Mon -> Sun sandwiched)
exports.calculateSandwichLeaveDays = ({
  startDate,
  endDate,
  duration = 'Full Day',
  context = {},
  existingLeaves = [],
  sandwichEnabled = false,
  isPaid = null,
} = {}) => {
  const start = getStartOfDayIST(new Date(startDate));
  const end = getStartOfDayIST(new Date(endDate || startDate));
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end.getTime() < start.getTime()) {
    return { workingDays: 0, sandwichedDays: 0, sandwichedDates: [], totalDays: 0 };
  }

  // Collect working days & internal off-days inside [start, end]
  const calendarDays = [];
  for (let ts = start.getTime(); ts <= end.getTime(); ts += ONE_DAY_MS) {
    const d = new Date(ts);
    const key = toISTDateKey(d);
    calendarDays.push({ date: d, key, isOff: isOffDayIST(d, context) });
  }

  const workingEntries = calendarDays.filter((x) => !x.isOff);
  let workingDays = duration === 'Half Day' ? 0.5 : workingEntries.length;
  if (workingDays === 0 && calendarDays.length > 0 && duration !== 'Half Day') {
    workingDays = calendarDays.length;
  }

  if (!sandwichEnabled) {
    return {
      workingDays,
      sandwichedDays: 0,
      sandwichedDates: [],
      totalDays: workingDays,
    };
  }

  const sandwichedSet = new Set();

  // 1. Internal off-days strictly between the first and last working day in this request
  let firstWorkIdx = -1;
  let lastWorkIdx = -1;
  calendarDays.forEach((item, idx) => {
    if (!item.isOff) {
      if (firstWorkIdx === -1) firstWorkIdx = idx;
      lastWorkIdx = idx;
    }
  });
  let hasInternalOff = false;
  if (firstWorkIdx !== -1 && lastWorkIdx > firstWorkIdx) {
    for (let i = firstWorkIdx + 1; i < lastWorkIdx; i++) {
      if (calendarDays[i].isOff) {
        sandwichedSet.add(calendarDays[i].key);
        hasInternalOff = true;
      }
    }
  }

  // 2. Adjacent-request & flanking-off-day sandwiching:
  //    a) Leave -> Off-day(s) -> Leave (across separate requests, e.g. Sat + Mon -> Sun sandwiched)
  //    b) Off-day(s) -> Leave Block -> Off-day(s) (leave trapped between off-days on BOTH sides,
  //       e.g. Sun Weekly Off + Mon Leave + Tue Public Holiday -> Sun & Tue both sandwiched = 3 days)
  const existingWorkKeys = new Set();
  const alreadySandwichedKeys = new Set();
  for (const lv of Array.isArray(existingLeaves) ? existingLeaves : []) {
    if (!lv || !lv.startDate) continue;
    if (!['Approved', 'Pending'].includes(lv.status)) continue;
    // Paid and unpaid leaves must never sandwich with each other.
    if (typeof isPaid === 'boolean') {
      const lvPaid = typeof lv.isPaid === 'boolean'
        ? lv.isPaid
        : (typeof lv.leaveTypeRef?.isPaid === 'boolean' ? lv.leaveTypeRef.isPaid : null);
      if (lvPaid !== null && lvPaid !== isPaid) continue;
    }
    const revertedSet = new Set(Array.isArray(lv.revertedDateKeys) ? lv.revertedDateKeys : []);
    if (Array.isArray(lv.sandwichedDates)) {
      lv.sandwichedDates.forEach((k) => alreadySandwichedKeys.add(k));
    }
    const lvS = getStartOfDayIST(new Date(lv.startDate));
    const lvE = getStartOfDayIST(new Date(lv.endDate || lv.startDate));
    if (isNaN(lvS.getTime()) || isNaN(lvE.getTime())) continue;
    for (let ts = lvS.getTime(); ts <= lvE.getTime(); ts += ONE_DAY_MS) {
      const k = toISTDateKey(new Date(ts));
      if (!revertedSet.has(k)) {
        existingWorkKeys.add(k);
      }
    }
  }

  // Expand continuously across adjacent working leave days so split requests (e.g. Mon + Tue between Sun Off & Wed Holiday) are treated as one leave block
  let blockStartMs = start.getTime();
  for (let step = 1; step <= 31; step++) {
    const prevD = new Date(blockStartMs - ONE_DAY_MS);
    if (!isOffDayIST(prevD, context) && existingWorkKeys.has(toISTDateKey(prevD))) {
      blockStartMs = prevD.getTime();
    } else {
      break;
    }
  }
  let blockEndMs = end.getTime();
  for (let step = 1; step <= 31; step++) {
    const nextD = new Date(blockEndMs + ONE_DAY_MS);
    if (!isOffDayIST(nextD, context) && existingWorkKeys.has(toISTDateKey(nextD))) {
      blockEndMs = nextD.getTime();
    } else {
      break;
    }
  }

  // Collect consecutive off-days immediately before blockStart (max 14-day guard)
  const backGap = [];
  let hasLeaveBeforeBackGap = false;
  for (let step = 1; step <= 14; step++) {
    const d = new Date(blockStartMs - step * ONE_DAY_MS);
    const k = toISTDateKey(d);
    if (isOffDayIST(d, context)) {
      backGap.push(k);
    } else {
      if (backGap.length > 0 && existingWorkKeys.has(k)) {
        hasLeaveBeforeBackGap = true;
      }
      break;
    }
  }

  // Collect consecutive off-days immediately after blockEnd (max 14-day guard)
  const fwdGap = [];
  let hasLeaveAfterFwdGap = false;
  for (let step = 1; step <= 14; step++) {
    const d = new Date(blockEndMs + step * ONE_DAY_MS);
    const k = toISTDateKey(d);
    if (isOffDayIST(d, context)) {
      fwdGap.push(k);
    } else {
      if (fwdGap.length > 0 && existingWorkKeys.has(k)) {
        hasLeaveAfterFwdGap = true;
      }
      break;
    }
  }

  const addGap = (gap) => {
    gap.forEach((offKey) => {
      if (!alreadySandwichedKeys.has(offKey)) sandwichedSet.add(offKey);
    });
  };

  // Classic adjacent-request sandwich (Leave -> Off -> Leave)
  if (hasLeaveBeforeBackGap) addGap(backGap);
  if (hasLeaveAfterFwdGap) addGap(fwdGap);

  // Flanking-off-day bridge sandwich (Off -> Leave Block -> Off, e.g. Sun Off + Mon Leave + Tue Holiday)
  const isBridgedBothSides = backGap.length > 0 && fwdGap.length > 0;
  if (isBridgedBothSides) {
    addGap(backGap);
    addGap(fwdGap);
  } else if (hasInternalOff) {
    // Also catch flanking off-days on a request that already spans an internal off-day
    // (e.g. Sat-Mon when Tue is a Holiday -> Mon is trapped between Sun Off and Tue Holiday)
    if (backGap.length > 0) addGap(backGap);
    if (fwdGap.length > 0) addGap(fwdGap);
  }

  const sandwichedDates = Array.from(sandwichedSet).sort();
  const sandwichedDays = sandwichedDates.length;
  return {
    workingDays,
    sandwichedDays,
    sandwichedDates,
    totalDays: Math.round((workingDays + sandwichedDays) * 2) / 2,
  };
};

exports.toISTDateKey = toISTDateKey;
exports.isOffDayIST = isOffDayIST;
exports.getStartOfDayIST = getStartOfDayIST;
exports.getISTDateComponents = getISTDateComponents;
exports.createDateFromIST = createDateFromIST;