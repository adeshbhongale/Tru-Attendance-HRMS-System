/**
 * Pure loan EMI & reducing-balance amortization calculator utilities.
 * No React or platform imports so this module can be reused across UI and business logic.
 */

export const LOAN_CONSTRAINTS = {
  amount: {
    min: 10000,
    max: 200000,
    step: 5000,
    defaultValue: 100000,
  },
  rate: {
    min: 1,
    max: 30,
    step: 0.5,
    defaultValue: 14,
  },
  tenure: {
    min: 1,
    max: 18,
    step: 1,
    defaultValue: 12,
  },
};

/**
 * Clamp a numeric value within [min, max]. Falls back to min if non-finite.
 */
export function clamp(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  if (num < min) return min;
  if (num > max) return max;
  return num;
}

/**
 * Snap a value to the nearest step relative to min and clamp to [min, max].
 */
export function snapToStep(value, step, min, max) {
  const clamped = clamp(value, min, max);
  if (!step || step <= 0) return clamped;
  const steps = Math.round((clamped - min) / step);
  // Avoid floating-point drift (e.g. 14.500000000000002)
  const snapped = Number((min + steps * step).toFixed(4));
  return clamp(snapped, min, max);
}

/**
 * Format a number using Indian digit grouping (1,00,000) without Intl/toLocaleString.
 */
export function formatIndianNumber(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';

  const rounded = Math.round(num);
  const sign = rounded < 0 ? '-' : '';
  const str = String(Math.abs(rounded));

  if (str.length <= 3) {
    return `${sign}${str}`;
  }

  const lastThree = str.slice(-3);
  const remaining = str.slice(0, -3);
  const groupedRemaining = remaining.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${sign}${groupedRemaining},${lastThree}`;
}

/**
 * Format an amount in Indian Rupees ("Rs. 1,00,000").
 */
export function formatINR(value) {
  return `Rs. ${formatIndianNumber(value)}`;
}

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/**
 * Format a Date (or ISO string) as "15 Mar 2025" without Intl reliance.
 */
export function formatShortDate(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')} ${SHORT_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/**
 * Format a Date (or ISO string) as "DD / MM / YYYY" for application forms.
 */
export function formatSlashDate(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return '';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${day} / ${month} / ${d.getFullYear()}`;
}

/**
 * Generate a random loan application number (e.g. "LA-20261207-4829").
 */
export function generateLoanApplicationNumber(referenceDate = new Date()) {
  const d = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const rand = String(Math.floor(1000 + Math.random() * 9000));
  return `LA-${y}${m}${day}-${rand}`;
}

/**
 * Check whether an employee has completed at least 1 year of service
 * from their Employee Master joiningDate.
 *
 * @param {string|Date|null|undefined} joiningDateInput
 * @param {Date} [referenceDate]
 * @returns {{ eligible: boolean, reason: string, joiningDate: Date|null, eligibilityDate: Date|null, daysRemaining: number, message: string }}
 */
export function checkLoanServiceEligibility(joiningDateInput, referenceDate = new Date()) {
  if (!joiningDateInput) {
    return {
      eligible: false,
      reason: 'MISSING_JOINING_DATE',
      joiningDate: null,
      eligibilityDate: null,
      daysRemaining: 0,
      message: 'Your date of joining is not available in Employee Master. Please contact HR.',
    };
  }

  const parsedDoj = joiningDateInput instanceof Date ? joiningDateInput : new Date(joiningDateInput);
  if (isNaN(parsedDoj.getTime())) {
    return {
      eligible: false,
      reason: 'MISSING_JOINING_DATE',
      joiningDate: null,
      eligibilityDate: null,
      daysRemaining: 0,
      message: 'Your date of joining is invalid in Employee Master. Please contact HR.',
    };
  }

  const parsedRef = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const safeRef = isNaN(parsedRef.getTime()) ? new Date() : parsedRef;
  const doj = new Date(parsedDoj.getFullYear(), parsedDoj.getMonth(), parsedDoj.getDate());
  const today = new Date(safeRef.getFullYear(), safeRef.getMonth(), safeRef.getDate());
  const eligibilityDate = new Date(doj.getFullYear() + 1, doj.getMonth(), doj.getDate());

  if (today >= eligibilityDate) {
    return {
      eligible: true,
      reason: 'ELIGIBLE',
      joiningDate: doj,
      eligibilityDate,
      daysRemaining: 0,
      message: 'You have completed 1 year of service and are eligible for a loan.',
    };
  }

  const msPerDay = 1000 * 60 * 60 * 24;
  const daysRemaining = Math.max(1, Math.ceil((eligibilityDate.getTime() - today.getTime()) / msPerDay));

  return {
    eligible: false,
    reason: 'UNDER_ONE_YEAR',
    joiningDate: doj,
    eligibilityDate,
    daysRemaining,
    message: `You cannot apply for a loan yet. You must complete 1 year of service from your joining date (${formatShortDate(doj)}). You will be eligible on ${formatShortDate(eligibilityDate)}.`,
  };
}

export const LOAN_SALARY_RULES = {
  threshold: 50000,
  maxBelowThreshold: 100000,
  maxAtOrAboveThreshold: 200000,
};

export const LOAN_TENURE_RULES = {
  serviceMonthsThreshold: 18,
  lessThan18Months: { min: 6, max: 15 },
  atLeast18Months: { min: 8, max: 18 },
};

function addMonthsClamped(date, months) {
  const targetMonthIndex = date.getMonth() + months;
  const targetYear = date.getFullYear() + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  return new Date(targetYear, targetMonth, Math.min(date.getDate(), lastDayOfTargetMonth));
}

/**
 * Determine allowed loan tenure bounds (min/max months) based on completed service:
 * - 18 months or more -> 8 to 18 months
 * - Less than 18 months -> 6 to 15 months
 *
 * @param {string|Date|null|undefined} joiningDateInput
 * @param {Date} [referenceDate]
 * @returns {{ minTenure: number, maxTenure: number, hasAtLeast18Months: boolean }}
 */
export function getLoanTenureBoundsByService(joiningDateInput, referenceDate = new Date()) {
  if (!joiningDateInput) {
    return {
      minTenure: LOAN_TENURE_RULES.lessThan18Months.min,
      maxTenure: LOAN_TENURE_RULES.lessThan18Months.max,
      hasAtLeast18Months: false,
    };
  }

  const parsedDoj = joiningDateInput instanceof Date ? joiningDateInput : new Date(joiningDateInput);
  if (isNaN(parsedDoj.getTime())) {
    return {
      minTenure: LOAN_TENURE_RULES.lessThan18Months.min,
      maxTenure: LOAN_TENURE_RULES.lessThan18Months.max,
      hasAtLeast18Months: false,
    };
  }

  const parsedRef = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const safeRef = isNaN(parsedRef.getTime()) ? new Date() : parsedRef;
  const doj = new Date(parsedDoj.getFullYear(), parsedDoj.getMonth(), parsedDoj.getDate());
  const today = new Date(safeRef.getFullYear(), safeRef.getMonth(), safeRef.getDate());
  const eighteenMonthsDate = addMonthsClamped(doj, LOAN_TENURE_RULES.serviceMonthsThreshold);
  const hasAtLeast18Months = today >= eighteenMonthsDate;

  const bounds = hasAtLeast18Months
    ? LOAN_TENURE_RULES.atLeast18Months
    : LOAN_TENURE_RULES.lessThan18Months;

  return {
    minTenure: bounds.min,
    maxTenure: bounds.max,
    hasAtLeast18Months,
  };
}

/**
 * Determine maximum eligible loan amount based on monthly salary (basicPay).
 * - Less than Rs. 50,000  -> Rs. 1,00,000
 * - Rs. 50,000 and above  -> Rs. 2,00,000
 *
 * @param {number|string|null|undefined} basicPayInput
 * @returns {{ basicPay: number, maxLoanAmount: number, tierLabel: string }}
 */
export function getMaxLoanAmountBySalary(basicPayInput) {
  const parsed = Number(basicPayInput);
  const basicPay = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  const isHigherTier = basicPay >= LOAN_SALARY_RULES.threshold;
  const maxLoanAmount = isHigherTier
    ? LOAN_SALARY_RULES.maxAtOrAboveThreshold
    : LOAN_SALARY_RULES.maxBelowThreshold;

  return {
    basicPay,
    maxLoanAmount,
    tierLabel: isHigherTier ? 'Rs. 50,000 and above' : 'Less than Rs. 50,000',
  };
}

/**
 * Calculate reducing-balance monthly EMI and full repayment schedule.
 *
 * @param {Object} params
 * @param {number} params.principal - Loan principal in rupees.
 * @param {number} params.annualRate - Annual interest rate in % (e.g. 14 for 14%).
 * @param {number} params.tenureMonths - Loan tenure in months (>= 1).
 * @returns {Object} Calculated summary and month-by-month schedule.
 */
export function calculateLoan({ principal, annualRate, tenureMonths }) {
  const safePrincipal = Number.isFinite(Number(principal)) && Number(principal) > 0
    ? Math.round(Number(principal))
    : 0;
  const safeRate = Number.isFinite(Number(annualRate)) && Number(annualRate) > 0
    ? Number(annualRate)
    : 0;
  const safeTenure = Number.isFinite(Number(tenureMonths)) && Number(tenureMonths) >= 1
    ? Math.max(1, Math.round(Number(tenureMonths)))
    : 1;

  if (safePrincipal === 0) {
    return {
      principal: 0,
      annualRate: safeRate,
      tenureMonths: safeTenure,
      monthlyEmi: 0,
      finalEmi: 0,
      totalInterest: 0,
      totalPayable: 0,
      principalPercent: 100,
      interestPercent: 0,
      schedule: [],
    };
  }

  const monthlyRate = safeRate / 12 / 100;
  let rawEmi;

  if (monthlyRate === 0) {
    rawEmi = safePrincipal / safeTenure;
  } else {
    const growthFactor = Math.pow(1 + monthlyRate, safeTenure);
    rawEmi = (safePrincipal * monthlyRate * growthFactor) / (growthFactor - 1);
  }

  // Round EMI UP to a whole rupee
  const standardEmi = Number.isFinite(rawEmi) ? Math.ceil(rawEmi) : safePrincipal;

  const schedule = [];
  let opening = safePrincipal;
  let totalPayable = 0;

  for (let month = 1; month <= safeTenure; month++) {
    const interest = monthlyRate === 0 ? 0 : Math.round(opening * monthlyRate);
    const isLastMonth = month === safeTenure;

    let emi;
    let principalPart;
    let closing;

    if (isLastMonth || standardEmi >= opening + interest) {
      // Final month (or early payoff): set EMI to opening + interest so closing is exactly 0
      emi = opening + interest;
      principalPart = opening;
      closing = 0;
    } else {
      emi = standardEmi;
      principalPart = emi - interest;
      closing = opening - principalPart;
    }

    schedule.push({
      month,
      opening,
      interest,
      emi,
      principalPart,
      closing,
    });

    totalPayable += emi;
    opening = closing;

    if (closing === 0 && !isLastMonth) {
      // Break early only if balance reached 0 ahead of schedule (e.g. extreme rounding edge case)
      break;
    }
  }

  const totalInterest = Math.max(0, totalPayable - safePrincipal);
  const monthlyEmi = schedule.length > 0 ? schedule[0].emi : standardEmi;
  const finalEmi = schedule.length > 0 ? schedule[schedule.length - 1].emi : standardEmi;

  const principalPercent = totalPayable > 0
    ? Number(((safePrincipal / totalPayable) * 100).toFixed(1))
    : 100;
  const interestPercent = totalPayable > 0
    ? Number((100 - principalPercent).toFixed(1))
    : 0;

  return {
    principal: safePrincipal,
    annualRate: safeRate,
    tenureMonths: safeTenure,
    monthlyEmi,
    finalEmi,
    totalInterest,
    totalPayable,
    principalPercent,
    interestPercent,
    schedule,
  };
}

/**
 * Compute outstanding principal up to previous month, remaining EMIs, and interest rate
 * for an active/existing loan.
 */
export function getExistingLoanSummary(loan, referenceDate = new Date()) {
  if (!loan) return null;
  const principal = Number(loan.sanctionedAmount || loan.requestedAmount) || 0;
  const annualRate = Number(loan.interestRate) || 14;
  const tenureMonths = Math.max(1, Number(loan.tenureMonths) || 1);
  const status = String(loan.status || '').toUpperCase();

  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const nowIst = new Date(referenceDate.getTime() + istOffsetMs);
  const nowYear = nowIst.getUTCFullYear();
  const nowMonth = nowIst.getUTCMonth() + 1;
  const dayOfMonth = nowIst.getUTCDate();

  // Previous month label (e.g. "Nov 2026")
  const prevMonthDate = new Date(Date.UTC(nowYear, nowMonth - 2, 1));
  const prevYear = prevMonthDate.getUTCFullYear();
  const prevMonthNum = prevMonthDate.getUTCMonth() + 1;
  const prevMonthLabel = `${SHORT_MONTHS[prevMonthDate.getUTCMonth()]} ${prevYear}`;

  const activeDeferments = (loan.deferments || [])
    .filter((d) => String(d.status || '').toUpperCase() === 'ACTIVE');
  const pendingDeferments = (loan.deferments || [])
    .filter((d) => String(d.status || '').toUpperCase() === 'PENDING');
  const rejectedDeferments = (loan.deferments || [])
    .filter((d) => String(d.status || '').toUpperCase() === 'REJECTED');
  const deferredByMonthKey = new Map();
  for (const d of activeDeferments) {
    deferredByMonthKey.set(`${Number(d.year)}-${Number(d.month)}`, d);
  }
  const { hasAtLeast18Months } = getLoanTenureBoundsByService(loan.employeeJoiningDate, referenceDate);
  const maxDeferments = hasAtLeast18Months ? 3 : 2;
  const usedDeferments = activeDeferments.length;
  const remainingDeferments = Math.max(0, maxDeferments - usedDeferments);
  const salarySlab = String(loan.user?.salarySlab || loan.salarySlab || '').trim();
  const defermentMaxDay =
    salarySlab === '7-10'
      ? 6
      : salarySlab === '11-13'
        ? 10
        : salarySlab === '14-16'
          ? 13
          : 15;
  const withinDefermentWindow = dayOfMonth <= defermentMaxDay;
  const isPrevMonthAlreadyDeferred = deferredByMonthKey.has(`${prevYear}-${prevMonthNum}`);
  const isPrevMonthPendingDeferment = pendingDeferments.some(
    (d) => Number(d.year) === prevYear && Number(d.month) === prevMonthNum
  );
  const prevMonthRejectedDeferment = rejectedDeferments
    .filter((d) => Number(d.year) === prevYear && Number(d.month) === prevMonthNum)
    .slice(-1)[0] || null;
  const isPrevMonthPaid = (loan.paidInstallments || []).some(
    (p) => Number(p.year) === prevYear && Number(p.month) === prevMonthNum
  );

  let paidMonthsCount = 0;
  if (status === 'CLOSED') {
    paidMonthsCount = tenureMonths;
  } else if (status === 'PAID') {
    paidMonthsCount = Array.isArray(loan.paidInstallments)
      ? Math.min(tenureMonths, loan.paidInstallments.length)
      : 0;
  }

  let startYear = null;
  let startMonth = null;
  let waiveFirstMonthInterest = false;
  if (status === 'PAID' || status === 'CLOSED') {
    const paidDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
    if (paidDate) {
      const paidIst = new Date(new Date(paidDate).getTime() + istOffsetMs);
      startYear = paidIst.getUTCFullYear();
      startMonth = paidIst.getUTCMonth() + 1;
      waiveFirstMonthInterest = paidIst.getUTCDate() > 20;
    }
  }

  const verifiedPartials = (loan.partialRepayments || [])
    .filter((p) => String(p.status || '').toUpperCase() === 'VERIFIED');
  const partialByMonth = new Map();
  for (const p of verifiedPartials) {
    const k = Math.max(0, Math.min(tenureMonths - 1, Number(p.paidMonthsAtRequest) || 0));
    partialByMonth.set(k, (partialByMonth.get(k) || 0) + (Number(p.amount) || 0));
  }

  const monthlyRate = annualRate / 12 / 100;
  const calcEmi = (p, months) => {
    if (p <= 0 || months <= 0) return 0;
    if (monthlyRate === 0) return Math.ceil(p / months);
    const gf = Math.pow(1 + monthlyRate, months);
    const raw = (p * monthlyRate * gf) / (gf - 1);
    return Number.isFinite(raw) ? Math.ceil(raw) : p;
  };

  let opening = Math.round(principal);
  let currentStdEmi = calcEmi(opening, tenureMonths);
  if (partialByMonth.has(0)) {
    opening = Math.max(0, opening - partialByMonth.get(0));
    currentStdEmi = calcEmi(opening, tenureMonths);
  }

  const carryForwards = loan.insufficientSalaryCarryForwards || [];
  const carryByMonthKey = new Map();
  for (const c of carryForwards) {
    carryByMonthKey.set(`${Number(c.year)}-${Number(c.month)}`, c);
  }

  let currentOutstanding = opening;
  const schedule = [];
  let nonDeferredCount = 0;
  let m = 0;
  let pendingDefermentPenalty = 0;
  let pendingCarryForwardEmi = 0;
  let pendingCarryForwardFee = 0;
  let pendingCarryForwardCount = 0;
  const maxLoopMonths = tenureMonths + activeDeferments.length + carryForwards.length + 12;

  while (nonDeferredCount < tenureMonths && m < maxLoopMonths) {
    m += 1;
    let monthLabel = `Mo ${m}`;
    let monthKey = '';
    if (startYear !== null && startMonth !== null) {
      const d = new Date(Date.UTC(startYear, startMonth - 1 + (m - 1), 1));
      const calYear = d.getUTCFullYear();
      const calMonth = d.getUTCMonth() + 1;
      monthLabel = `${SHORT_MONTHS[d.getUTCMonth()]} ${calYear}`;
      monthKey = `${calYear}-${calMonth}`;
    }

    const deferObj = monthKey ? deferredByMonthKey.get(monthKey) : null;
    const isDeferred = Boolean(deferObj);
    const carryObj = monthKey ? carryByMonthKey.get(monthKey) : null;
    const isInsufficient = Boolean(carryObj);
    const interest = (m === 1 && waiveFirstMonthInterest)
      ? 0
      : (monthlyRate > 0 ? Math.round(opening * monthlyRate) : 0);

    if (isDeferred) {
      const defermentFee = Number(deferObj.chargeAmount) || 500;
      const closing = Math.max(0, opening + interest);
      pendingDefermentPenalty += defermentFee;
      schedule.push({
        month: m,
        monthLabel,
        opening,
        interest,
        emi: 0,
        principalPart: 0,
        closing,
        paid: false,
        deferred: true,
        repaymentTag: 'Deferred (EMI shifted)',
      });
      opening = closing;
      continue;
    }

    if (isInsufficient) {
      const carryFee = Number(carryObj.chargeAmount) || 1000;
      const unpaidEmi = Number(carryObj.unpaidEmi) || currentStdEmi;
      const closing = Math.max(0, opening + interest);
      pendingCarryForwardEmi += unpaidEmi;
      pendingCarryForwardFee += carryFee;
      pendingCarryForwardCount += 1;
      schedule.push({
        month: m,
        monthLabel,
        opening,
        interest,
        emi: 0,
        principalPart: 0,
        closing,
        paid: false,
        deferred: true,
        repaymentTag: `Insufficient Salary (+Rs. ${formatIndianNumber(carryFee)} carried forward)`,
      });
      opening = closing;
      continue;
    }

    const recoveredCount = pendingCarryForwardCount;
    const carryEmiThisMonth = pendingCarryForwardEmi;
    const carryFeeThisMonth = pendingCarryForwardFee;
    pendingCarryForwardCount = 0;
    pendingCarryForwardEmi = 0;
    pendingCarryForwardFee = 0;

    nonDeferredCount = Math.min(tenureMonths, nonDeferredCount + 1 + recoveredCount);
    const isLast = nonDeferredCount === tenureMonths;
    let baseEmi;
    let principalPart;
    if (isLast) {
      principalPart = opening;
      baseEmi = opening + interest;
    } else {
      baseEmi = Math.min(currentStdEmi + carryEmiThisMonth, opening + interest);
      principalPart = Math.max(0, baseEmi - interest);
    }
    const penaltyThisMonth = pendingDefermentPenalty;
    pendingDefermentPenalty = 0;
    const emi = baseEmi + penaltyThisMonth + carryFeeThisMonth;
    const closing = Math.max(0, opening - principalPart);

    const partialAmtAtM = partialByMonth.get(nonDeferredCount) || 0;
    const isFullPayDone = Boolean(loan.closedByFullRepayment) && status === 'CLOSED' && nonDeferredCount === Math.max(1, paidMonthsCount);
    const baseTag = isFullPayDone
      ? `Full Pay Rs. ${formatIndianNumber(loan.fullRepaymentRequest?.totalAmount || 0)}`
      : partialAmtAtM > 0
        ? `Partial Pay Rs. ${formatIndianNumber(partialAmtAtM)}`
        : (nonDeferredCount === 1 && partialByMonth.has(0))
          ? `Partial Pay Rs. ${formatIndianNumber(partialByMonth.get(0))}`
          : '';
    const penaltyTag = penaltyThisMonth > 0
      ? `+Rs. ${formatIndianNumber(penaltyThisMonth)} Deferment Penalty`
      : '';
    const carryTag = (carryEmiThisMonth + carryFeeThisMonth) > 0
      ? `+Rs. ${formatIndianNumber(carryEmiThisMonth + carryFeeThisMonth)} Carried Forward`
      : '';
    const repaymentTag = [penaltyTag, carryTag, baseTag].filter(Boolean).join(' • ');

    schedule.push({
      month: m,
      monthLabel,
      opening,
      interest,
      emi,
      principalPart,
      closing,
      paid: nonDeferredCount <= paidMonthsCount,
      deferred: false,
      repaymentTag,
    });

    opening = closing;
    if (partialByMonth.has(nonDeferredCount) && nonDeferredCount < tenureMonths) {
      opening = Math.max(0, opening - partialByMonth.get(nonDeferredCount));
      currentStdEmi = calcEmi(opening, tenureMonths - nonDeferredCount);
    }
    if (nonDeferredCount === paidMonthsCount) {
      currentOutstanding = opening;
    }
  }

  if (status === 'CLOSED') {
    currentOutstanding = 0;
  }
  const remainingEmis = Math.max(0, tenureMonths - paidMonthsCount);
  const monthlyEmi = Number(loan.monthlyEmi) || currentStdEmi;

  return {
    principal,
    annualRate,
    tenureMonths,
    paidMonthsCount,
    remainingEmis,
    monthlyEmi,
    currentOutstanding,
    prevMonthLabel,
    maxDeferments,
    usedDeferments,
    remainingDeferments,
    dayOfMonth,
    salarySlab,
    defermentMaxDay,
    withinDefermentWindow,
    isPrevMonthAlreadyDeferred,
    isPrevMonthPendingDeferment,
    prevMonthRejectedDeferment,
    isPrevMonthPaid,
    schedule,
  };
}

/**
 * Compute Full Payment (foreclosure) quote:
 * - On or before 10th of month (IST): no current-month interest (only outstanding principal)
 * - After 10th of month (IST): full current-month interest on outstanding principal
 */
export function getFullRepaymentQuote(loan, referenceDate = new Date()) {
  const summary = getExistingLoanSummary(loan, referenceDate);
  if (!summary) return null;

  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const nowIst = new Date(referenceDate.getTime() + istOffsetMs);
  const dayOfMonth = nowIst.getUTCDate();
  const monthlyRate = summary.annualRate / 12 / 100;
  const interestApplied = dayOfMonth > 10 && monthlyRate > 0
    ? Math.round(summary.currentOutstanding * monthlyRate)
    : 0;

  // Clause 8: Early Repayment & Foreclosure before minimum lock-in period (8 mo for >=18m service, 6 mo for <18m) -> Rs. 1,000
  const appRefRaw = loan.applicationDate || loan.createdAt;
  const appRefDate = appRefRaw ? new Date(appRefRaw) : referenceDate;
  const { hasAtLeast18Months } = getLoanTenureBoundsByService(
    loan.joiningDate || loan.employeeJoiningDate,
    isNaN(appRefDate.getTime()) ? referenceDate : appRefDate
  );
  const lockInMonths = hasAtLeast18Months ? 8 : 6;
  const paidDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
  let monthsElapsed = summary.paidMonthsCount;
  if (paidDate) {
    const pIst = new Date(new Date(paidDate).getTime() + istOffsetMs);
    monthsElapsed = Math.max(
      0,
      (nowIst.getUTCFullYear() - pIst.getUTCFullYear()) * 12 +
        (nowIst.getUTCMonth() - pIst.getUTCMonth())
    );
  }
  const foreclosureCharge = monthsElapsed < lockInMonths ? 1000 : 0;

  const pendingCarryCharges = (loan.insufficientSalaryCarryForwards || [])
    .filter((c) => String(c.status || '').toUpperCase() === 'PENDING')
    .reduce((sum, c) => sum + (Number(c.chargeAmount) || 0), 0);

  const extendedNoticeCharge = (loan.resignation?.extendedNoticeCharges || [])
    .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);

  const totalAmount =
    summary.currentOutstanding +
    interestApplied +
    foreclosureCharge +
    pendingCarryCharges +
    extendedNoticeCharge;

  return {
    dayOfMonth,
    outstandingAmount: summary.currentOutstanding,
    interestApplied,
    lockInMonths,
    monthsElapsed,
    foreclosureCharge,
    pendingCarryCharges,
    extendedNoticeCharge,
    totalAmount,
    hasInterest: interestApplied > 0,
    interestNote: dayOfMonth > 10
      ? `After 10th (${dayOfMonth}th): full month interest (${summary.annualRate}% p.a.) applied`
      : `On/before 10th (${dayOfMonth}th): no interest applied for this month`,
    foreclosureNote: foreclosureCharge > 0
      ? `Foreclosure before ${lockInMonths}-month lock-in period (${monthsElapsed}/${lockInMonths} mo): Rs. 1,000 charge applied`
      : `Lock-in period (${lockInMonths} months) completed: no foreclosure charge`,
  };
}
