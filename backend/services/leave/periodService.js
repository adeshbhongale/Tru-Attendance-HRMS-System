const LeavePeriod = require('../../models/LeavePeriod');
const { getISTDateComponents, createDateFromIST } = require('../../utils/timezone');

// ── Period engine ────────────────────────────────────────────────────────────
// Materialises MONTHLY / QUARTERLY / YEARLY allocation periods. periodKey is a
// stable, human readable id (e.g. "2026-MONTHLY-03", "2026-QUARTERLY-2",
// "2026-YEARLY") used consistently across Leave.periodKey and LeaveLedger.
// No cron resets — the current period is always derived from the reference
// date; historical periods are queried directly by key.

const PERIOD_KEY_MONTHLY = 'MONTHLY';
const PERIOD_KEY_QUARTERLY = 'QUARTERLY';
const PERIOD_KEY_HALF_YEARLY = 'HALF_YEARLY';
const PERIOD_KEY_YEARLY = 'YEARLY';
const PERIOD_KEY_FISCAL_YEAR = 'FISCAL_YEAR';

exports.MONTHLY = PERIOD_KEY_MONTHLY;
exports.QUARTERLY = PERIOD_KEY_QUARTERLY;
exports.HALF_YEARLY = PERIOD_KEY_HALF_YEARLY;
exports.YEARLY = PERIOD_KEY_YEARLY;
exports.FISCAL_YEAR = PERIOD_KEY_FISCAL_YEAR;

exports.periodTypeFromLimitType = (limitType, leaveCode = '') => {
  const norm = String(limitType || '').trim().toLowerCase();
  if (norm === 'monthly') return PERIOD_KEY_MONTHLY;
  if (norm === 'quarterly') return PERIOD_KEY_QUARTERLY;
  if (norm === 'half-quarter' || norm === 'half_yearly' || norm === 'half-yearly' || norm === 'half yearly') return PERIOD_KEY_HALF_YEARLY;
  if (norm === 'fiscal year' || norm === 'fiscal_year' || norm === 'fiscal-year') return PERIOD_KEY_FISCAL_YEAR;
  if (norm === 'yearly') return PERIOD_KEY_YEARLY;
  return String(leaveCode || '').trim().toUpperCase() === 'CL' ? PERIOD_KEY_MONTHLY : PERIOD_KEY_YEARLY;
};

// Maps a Policy periodType back to a valid LeaveType.limitType enum value.
exports.limitTypeFromPeriodType = (periodType) => {
  if (periodType === PERIOD_KEY_MONTHLY) return 'Monthly';
  if (periodType === PERIOD_KEY_QUARTERLY) return 'Quarterly';
  if (periodType === PERIOD_KEY_HALF_YEARLY) return 'Half-Quarter';
  return 'Yearly';
};

// User-facing period label (preserves Fiscal Year distinction).
exports.periodLabelFromPeriodType = (periodType) => {
  if (periodType === PERIOD_KEY_MONTHLY) return 'Monthly';
  if (periodType === PERIOD_KEY_QUARTERLY) return 'Quarterly';
  if (periodType === PERIOD_KEY_HALF_YEARLY) return 'Half-Quarter';
  if (periodType === PERIOD_KEY_FISCAL_YEAR) return 'Fiscal Year';
  return 'Yearly';
};

// Period window for a periodType and a reference date (defaults to today).
// yearCycle: 'APRIL_MARCH' (default fiscal year) or 'JAN_DEC' (calendar year).
exports.getPeriodWindow = (periodType, refDate = new Date(), yearCycle = 'APRIL_MARCH') => {
  const ref = getISTDateComponents(refDate);
  const isAprilMarch = yearCycle !== 'JAN_DEC';

  if (periodType === PERIOD_KEY_MONTHLY) {
    return {
      periodType: PERIOD_KEY_MONTHLY,
      periodKey: `${ref.year}-MONTHLY-${String(ref.month + 1).padStart(2, '0')}`,
      label: `${ref.year}-${String(ref.month + 1).padStart(2, '0')}`,
      start: createDateFromIST(ref.year, ref.month, 1, 0, 0, 0, 0),
      end: createDateFromIST(ref.year, ref.month + 1, 0, 23, 59, 59, 999),
    };
  }

  if (periodType === PERIOD_KEY_QUARTERLY) {
    if (isAprilMarch) {
      const fyStartYear = ref.month >= 3 ? ref.year : ref.year - 1;
      const offsetMonth = (ref.month - 3 + 12) % 12; // Apr=0 .. Mar=11
      const quarter = Math.floor(offsetMonth / 3) + 1; // 1..4
      const absStartMonth = 3 + (quarter - 1) * 3;
      const startYear = fyStartYear + Math.floor(absStartMonth / 12);
      const startMonth = absStartMonth % 12;
      return {
        periodType: PERIOD_KEY_QUARTERLY,
        periodKey: `${fyStartYear}-QUARTERLY-${quarter}`,
        label: `FY ${fyStartYear}-${String(fyStartYear + 1).slice(-2)} Q${quarter}`,
        start: createDateFromIST(startYear, startMonth, 1, 0, 0, 0, 0),
        end: createDateFromIST(startYear, startMonth + 3, 0, 23, 59, 59, 999),
      };
    }
    const quarter = Math.floor(ref.month / 3) + 1;
    const startMonth = (quarter - 1) * 3;
    return {
      periodType: PERIOD_KEY_QUARTERLY,
      periodKey: `${ref.year}-QUARTERLY-${quarter}`,
      label: `${ref.year}-Q${quarter}`,
      start: createDateFromIST(ref.year, startMonth, 1, 0, 0, 0, 0),
      end: createDateFromIST(ref.year, startMonth + 3, 0, 23, 59, 59, 999),
    };
  }

  if (periodType === PERIOD_KEY_HALF_YEARLY) {
    if (isAprilMarch) {
      const fyStartYear = ref.month >= 3 ? ref.year : ref.year - 1;
      const isH1 = ref.month >= 3 && ref.month <= 8; // Apr (3) .. Sep (8)
      const half = isH1 ? 1 : 2;
      return isH1
        ? {
          periodType: PERIOD_KEY_HALF_YEARLY,
          periodKey: `${fyStartYear}-HALF_YEARLY-1`,
          label: `FY ${fyStartYear}-${String(fyStartYear + 1).slice(-2)} H1 (Apr–Sep)`,
          half: 'H1',
          start: createDateFromIST(fyStartYear, 3, 1, 0, 0, 0, 0),
          end: createDateFromIST(fyStartYear, 8, 30, 23, 59, 59, 999),
        }
        : {
          periodType: PERIOD_KEY_HALF_YEARLY,
          periodKey: `${fyStartYear}-HALF_YEARLY-2`,
          label: `FY ${fyStartYear}-${String(fyStartYear + 1).slice(-2)} H2 (Oct–Mar)`,
          half: 'H2',
          start: createDateFromIST(fyStartYear, 9, 1, 0, 0, 0, 0),
          end: createDateFromIST(fyStartYear + 1, 2, 31, 23, 59, 59, 999),
        };
    }
    const isH1 = ref.month <= 5; // Jan (0) .. Jun (5)
    return isH1
      ? {
        periodType: PERIOD_KEY_HALF_YEARLY,
        periodKey: `${ref.year}-HALF_YEARLY-1`,
        label: `${ref.year} H1 (Jan–Jun)`,
        half: 'H1',
        start: createDateFromIST(ref.year, 0, 1, 0, 0, 0, 0),
        end: createDateFromIST(ref.year, 5, 30, 23, 59, 59, 999),
      }
      : {
        periodType: PERIOD_KEY_HALF_YEARLY,
        periodKey: `${ref.year}-HALF_YEARLY-2`,
        label: `${ref.year} H2 (Jul–Dec)`,
        half: 'H2',
        start: createDateFromIST(ref.year, 6, 1, 0, 0, 0, 0),
        end: createDateFromIST(ref.year, 11, 31, 23, 59, 59, 999),
      };
  }

  if (periodType === PERIOD_KEY_FISCAL_YEAR || (periodType === PERIOD_KEY_YEARLY && isAprilMarch)) {
    // Indian Fiscal Year: April 1 to March 31
    const fyStartYear = ref.month >= 3 ? ref.year : ref.year - 1;
    const fyEndYear = fyStartYear + 1;
    const resolvedType = periodType === PERIOD_KEY_FISCAL_YEAR ? PERIOD_KEY_FISCAL_YEAR : PERIOD_KEY_YEARLY;
    return {
      periodType: resolvedType,
      periodKey: `${fyStartYear}-${resolvedType}`,
      label: `FY ${fyStartYear}-${String(fyEndYear).slice(-2)} (Apr–Mar)`,
      start: createDateFromIST(fyStartYear, 3, 1, 0, 0, 0, 0),
      end: createDateFromIST(fyEndYear, 2, 31, 23, 59, 59, 999),
    };
  }

  return {
    periodType: PERIOD_KEY_YEARLY,
    periodKey: `${ref.year}-YEARLY`,
    label: `${ref.year} (Jan–Dec)`,
    start: createDateFromIST(ref.year, 0, 1, 0, 0, 0, 0),
    end: createDateFromIST(ref.year, 11, 31, 23, 59, 59, 999),
  };
};

// Half-year window respecting company leave year cycle:
// APRIL_MARCH -> H1 = Apr–Sep, H2 = Oct–Mar
// JAN_DEC     -> H1 = Jan–Jun, H2 = Jul–Dec
exports.getHalfYearWindow = (refDate = new Date(), yearCycle = 'APRIL_MARCH') => {
  const ref = getISTDateComponents(refDate);
  if (yearCycle === 'JAN_DEC') {
    const isH1 = ref.month <= 5;
    return isH1
      ? {
        half: 'H1',
        label: 'January to June',
        fyStartYear: ref.year,
        start: createDateFromIST(ref.year, 0, 1, 0, 0, 0, 0),
        end: createDateFromIST(ref.year, 5, 30, 23, 59, 59, 999),
      }
      : {
        half: 'H2',
        label: 'July to December',
        fyStartYear: ref.year,
        start: createDateFromIST(ref.year, 6, 1, 0, 0, 0, 0),
        end: createDateFromIST(ref.year, 11, 31, 23, 59, 59, 999),
      };
  }
  const fyStartYear = ref.month >= 3 ? ref.year : ref.year - 1;
  const isH1 = ref.month >= 3 && ref.month <= 8; // Apr (3) .. Sep (8)
  if (isH1) {
    return {
      half: 'H1',
      label: 'April to September',
      fyStartYear,
      start: createDateFromIST(fyStartYear, 3, 1, 0, 0, 0, 0),
      end: createDateFromIST(fyStartYear, 8, 30, 23, 59, 59, 999),
    };
  }
  return {
    half: 'H2',
    label: 'October to March',
    fyStartYear,
    start: createDateFromIST(fyStartYear, 9, 1, 0, 0, 0, 0),
    end: createDateFromIST(fyStartYear + 1, 2, 31, 23, 59, 59, 999),
  };
};

// Return the immediately preceding period window (used for carry-forward).
exports.getPreviousPeriodWindow = (periodType, period, yearCycle = 'APRIL_MARCH') => {
  if (!period || !period.start) return null;
  const prevRef = new Date(new Date(period.start).getTime() - 24 * 60 * 60 * 1000);
  return exports.getPeriodWindow(periodType, prevRef, yearCycle);
};

// Resolve a period by key, falling back to deriving the window on the fly.
exports.resolvePeriod = async (companyId, periodKey, refDate = new Date()) => {
  if (periodKey) {
    const match = /^(\d{4})-(MONTHLY|QUARTERLY|HALF_YEARLY|YEARLY|FISCAL_YEAR)(?:-(\d{1,2}))?$/.exec(periodKey);
    if (match) {
      const [, , type] = match;
      let window = {};
      if (type === PERIOD_KEY_MONTHLY || type === PERIOD_KEY_QUARTERLY || type === PERIOD_KEY_HALF_YEARLY) {
        window = exports.getPeriodWindow(type, refDate);
        if (window.periodKey === periodKey) return window;
        // Reconstruct the exact historical window from the key parts.
        const year = Number(match[1]);
        const part = Number(match[3]);
        if (type === PERIOD_KEY_MONTHLY) {
          window = {
            periodKey,
            label: `${year}-${String(part).padStart(2, '0')}`,
            start: createDateFromIST(year, part - 1, 1, 0, 0, 0, 0),
            end: createDateFromIST(year, part, 0, 23, 59, 59, 999),
          };
        } else if (type === PERIOD_KEY_HALF_YEARLY) {
          window = part === 1
            ? {
              periodKey,
              label: `FY ${year}-${String(year + 1).slice(-2)} H1 (Apr–Sep)`,
              half: 'H1',
              start: createDateFromIST(year, 3, 1, 0, 0, 0, 0),
              end: createDateFromIST(year, 8, 30, 23, 59, 59, 999),
            }
            : {
              periodKey,
              label: `FY ${year}-${String(year + 1).slice(-2)} H2 (Oct–Mar)`,
              half: 'H2',
              start: createDateFromIST(year, 9, 1, 0, 0, 0, 0),
              end: createDateFromIST(year + 1, 2, 31, 23, 59, 59, 999),
            };
        } else {
          const startMonth = (part - 1) * 3;
          window = {
            periodKey,
            label: `${year}-Q${part}`,
            start: createDateFromIST(year, startMonth, 1, 0, 0, 0, 0),
            end: createDateFromIST(year, startMonth + 3, 0, 23, 59, 59, 999),
          };
        }
      } else if (type === PERIOD_KEY_FISCAL_YEAR) {
        const fyStartYear = Number(match[1]);
        window = {
          periodKey,
          label: `FY ${fyStartYear}-${String(fyStartYear + 1).slice(-2)}`,
          start: createDateFromIST(fyStartYear, 3, 1, 0, 0, 0, 0),
          end: createDateFromIST(fyStartYear + 1, 2, 31, 23, 59, 59, 999),
        };
      } else {
        window = exports.getPeriodWindow(type, refDate);
        if (window.periodKey === periodKey) return window;
        window = {
          periodKey,
          label: match[1],
          start: createDateFromIST(Number(match[1]), 0, 1, 0, 0, 0, 0),
          end: createDateFromIST(Number(match[1]), 11, 31, 23, 59, 59, 999),
        };
      }
      return window;
    }
  }
  return exports.getPeriodWindow('YEARLY', refDate);
};

// Upsert a materialised LeavePeriod for a company + periodType + refDate.
exports.ensurePeriod = async (companyId, periodType, refDate = new Date()) => {
  const window = exports.getPeriodWindow(periodType, refDate);
  const ref = getISTDateComponents(refDate);

  const period = await LeavePeriod.findOneAndUpdate(
    {
      companyId,
      periodType,
      periodKey: window.periodKey,
    },
    {
      $set: {
        year: ref.year,
        month: periodType === PERIOD_KEY_MONTHLY ? ref.month + 1 : null,
        quarter:
          periodType === PERIOD_KEY_QUARTERLY
            ? Math.floor(ref.month / 3) + 1
            : null,
        label: window.label,
        startDate: window.start,
        endDate: window.end,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return { ...window, _id: period._id };
};