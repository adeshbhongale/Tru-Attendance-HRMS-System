function fmtDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const datePart = d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timePart = d.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).toLowerCase();
  return `${datePart}, ${timePart}`;
}

function actorLabel(userObj, fallbackName = '', fallbackCode = '') {
  const name = userObj?.name || userObj?.fullName || fallbackName || '';
  const code = userObj?.employeeIdCode || fallbackCode || '';
  if (!name) return '';
  return code ? `${name} (${code})` : name;
}

export function getLoanRepaymentProgress(loan) {
  if (!loan) return null;
  const loanTaken = Number(loan.sanctionedAmount || loan.requestedAmount) || 0;
  const tenureMonths = Math.max(1, Number(loan.tenureMonths) || 1);
  const monthlyEmi = Number(loan.monthlyEmi) || 0;
  const status = String(loan.status || '').toUpperCase();

  let paidEmis = 0;
  if (status === 'CLOSED') {
    paidEmis = tenureMonths;
  } else if (status === 'PAID') {
    paidEmis = Array.isArray(loan.paidInstallments)
      ? Math.min(tenureMonths, loan.paidInstallments.length)
      : 0;
  }
  const remainingEmis = Math.max(0, tenureMonths - paidEmis);

  return {
    loanTaken,
    monthlyEmi,
    tenureMonths,
    paidEmis,
    remainingEmis,
  };
}

export function buildLoanJourneySteps(loan) {
  if (!loan) return [];
  const status = String(loan.status || '').toUpperCase();
  const vp = loan.vpApproval || {};
  const ceo = loan.ceoApproval || {};
  const acc = loan.accountsApproval || {};

  const empName = actorLabel(loan.user, loan.employeeName, loan.employeeCode) || 'Employee';
  const submittedAt = fmtDateTime(loan.applicationDate || loan.createdAt);
  const reqAmt = Number(loan.requestedAmount || 0).toLocaleString('en-IN');

  const step1 = {
    step: 1,
    title: 'Loan Submitted',
    badge: 'Submitted',
    state: 'done',
    description: `Submitted by ${empName}${submittedAt ? ` on ${submittedAt}` : ''} for ₹${reqAmt} (${loan.tenureMonths || 0} months).`,
  };

  const vpStatus = String(vp.status || '').toUpperCase();
  const vpActor = actorLabel(vp.decidedBy || vp.approver) || 'Department VP';
  const vpTime = fmtDateTime(vp.decidedAt);
  let step2;
  if (vpStatus === 'APPROVED') {
    step2 = {
      step: 2,
      title: '1st Approval: Department VP',
      badge: 'Approved',
      state: 'done',
      description: `Approved by ${vpActor}${vpTime ? ` on ${vpTime}` : ''}.${vp.remark ? ` Remark: "${vp.remark}"` : ''}`,
    };
  } else if (vpStatus === 'REJECTED') {
    step2 = {
      step: 2,
      title: '1st Approval: Department VP',
      badge: 'Rejected',
      state: 'rejected',
      description: `Rejected by ${vpActor}${vpTime ? ` on ${vpTime}` : ''}.${vp.remark ? ` Reason: "${vp.remark}"` : ''}`,
    };
  } else {
    step2 = {
      step: 2,
      title: '1st Approval: Department VP',
      badge: 'In Review',
      state: 'active',
      description: `Forwarded to ${vpActor} for Department VP approval.`,
    };
  }

  const ceoStatus = String(ceo.status || '').toUpperCase();
  const ceoActor = actorLabel(ceo.decidedBy || ceo.approver) || 'CEO';
  const ceoTime = fmtDateTime(ceo.decidedAt);
  let step3;
  if (vpStatus === 'REJECTED') {
    step3 = {
      step: 3,
      title: '2nd Approval: CEO',
      badge: 'Cancelled',
      state: 'cancelled',
      description: 'Skipped because application was rejected at Department VP stage.',
    };
  } else if (ceoStatus === 'APPROVED') {
    step3 = {
      step: 3,
      title: '2nd Approval: CEO',
      badge: 'Approved',
      state: 'done',
      description: `Approved by ${ceoActor}${ceoTime ? ` on ${ceoTime}` : ''}.${ceo.remark ? ` Remark: "${ceo.remark}"` : ''}`,
    };
  } else if (ceoStatus === 'REJECTED') {
    step3 = {
      step: 3,
      title: '2nd Approval: CEO',
      badge: 'Rejected',
      state: 'rejected',
      description: `Rejected by ${ceoActor}${ceoTime ? ` on ${ceoTime}` : ''}.${ceo.remark ? ` Reason: "${ceo.remark}"` : ''}`,
    };
  } else if (status === 'CEO_PENDING') {
    step3 = {
      step: 3,
      title: '2nd Approval: CEO',
      badge: 'In Review',
      state: 'active',
      description: `Forwarded to ${ceoActor} for CEO approval.`,
    };
  } else {
    step3 = {
      step: 3,
      title: '2nd Approval: CEO',
      badge: 'Pending',
      state: 'pending',
      description: 'Will be forwarded to CEO after Department VP approval.',
    };
  }

  const accStatus = String(acc.status || '').toUpperCase();
  const accActor = actorLabel(acc.paidBy) || 'Accounts';
  const accTime = fmtDateTime(acc.paidAt);
  let step4;
  if (vpStatus === 'REJECTED' || ceoStatus === 'REJECTED') {
    step4 = {
      step: 4,
      title: 'Payment & Settlement (Accounts)',
      badge: 'Cancelled',
      state: 'cancelled',
      description: 'Payment cancelled due to earlier rejection.',
    };
  } else if (accStatus === 'PAID' || status === 'PAID' || status === 'CLOSED') {
    step4 = {
      step: 4,
      title: 'Payment & Settlement (Accounts)',
      badge: 'Paid',
      state: 'done',
      description: `Paid by ${accActor}${accTime ? ` on ${accTime}` : ''}.${acc.paymentReference ? ` Ref/UTR: ${acc.paymentReference}.` : ''}${acc.remark ? ` Remark: "${acc.remark}"` : ''}`,
    };
  } else if (accStatus === 'REJECTED') {
    step4 = {
      step: 4,
      title: 'Payment & Settlement (Accounts)',
      badge: 'Rejected',
      state: 'rejected',
      description: `Rejected by ${accActor}${accTime ? ` on ${accTime}` : ''}.${acc.remark ? ` Reason: "${acc.remark}"` : ''}`,
    };
  } else if (status === 'ACCOUNTS_PENDING') {
    step4 = {
      step: 4,
      title: 'Payment & Settlement (Accounts)',
      badge: 'In Review',
      state: 'active',
      description: 'Awaiting Accounts payment & screenshot confirmation.',
    };
  } else {
    step4 = {
      step: 4,
      title: 'Payment & Settlement (Accounts)',
      badge: 'Pending',
      state: 'pending',
      description: 'Payment will be processed after CEO approval.',
    };
  }

  const closedTime = fmtDateTime(loan.closedAt);
  let step5;
  if (vpStatus === 'REJECTED' || ceoStatus === 'REJECTED' || accStatus === 'REJECTED') {
    step5 = {
      step: 5,
      title: 'Loan Closed',
      badge: 'Cancelled',
      state: 'cancelled',
      description: 'Loan was not disbursed.',
    };
  } else if (status === 'CLOSED') {
    const fullRepay = loan.fullRepaymentRequest || {};
    const verifier = actorLabel(fullRepay.verifiedBy) || 'Accounts';
    const closedDesc = loan.closedByFullRepayment
      ? `Closed via Full Repayment (₹${Number(fullRepay.totalAmount || 0).toLocaleString('en-IN')}) verified by ${verifier}${closedTime ? ` on ${closedTime}` : ''}.${fullRepay.verifyRemark ? ` Remark: "${fullRepay.verifyRemark}"` : ''}`
      : `All ${loan.tenureMonths || 0} EMIs recovered and loan closed${closedTime ? ` on ${closedTime}` : ''}.`;
    step5 = {
      step: 5,
      title: 'Loan Closed',
      badge: 'Closed',
      state: 'done',
      description: closedDesc,
    };
  } else {
    step5 = {
      step: 5,
      title: 'Loan Closed',
      badge: 'Pending',
      state: 'pending',
      description: `Loan will close automatically once all ${loan.tenureMonths || 0} EMIs are verified in payroll.`,
    };
  }

  return [step1, step2, step3, step4, step5];
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function buildLoanRepaymentSchedule(loan) {
  if (!loan) return [];
  const principal = Math.round(Number(loan.sanctionedAmount || loan.requestedAmount) || 0);
  const annualRate = Number(loan.interestRate) || 14;
  const tenureMonths = Math.max(1, Math.round(Number(loan.tenureMonths) || 1));
  if (principal <= 0) return [];

  const monthlyRate = annualRate / 12 / 100;
  const calcEmi = (p, months) => {
    if (p <= 0 || months <= 0) return 0;
    if (monthlyRate === 0) return Math.ceil(p / months);
    const gf = Math.pow(1 + monthlyRate, months);
    const raw = (p * monthlyRate * gf) / (gf - 1);
    return Number.isFinite(raw) ? Math.ceil(raw) : p;
  };

  const progress = getLoanRepaymentProgress(loan);
  const paidEmis = progress?.paidEmis ?? 0;

  let startYear = null;
  let startMonth = null;
  let waiveFirstMonthInterest = false;
  const stUpper = String(loan.status || '').toUpperCase();
  if (stUpper === 'PAID' || stUpper === 'CLOSED') {
    const paidDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
    if (paidDate) {
      const paidIst = new Date(new Date(paidDate).getTime() + 5.5 * 60 * 60 * 1000);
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

  let opening = principal;
  let currentStdEmi = calcEmi(opening, tenureMonths);
  if (partialByMonth.has(0)) {
    opening = Math.max(0, opening - partialByMonth.get(0));
    currentStdEmi = calcEmi(opening, tenureMonths);
  }

  const activeDeferments = (loan.deferments || [])
    .filter((d) => String(d.status || '').toUpperCase() === 'ACTIVE');
  const deferredByMonthKey = new Map();
  for (const d of activeDeferments) {
    deferredByMonthKey.set(`${Number(d.year)}-${Number(d.month)}`, d);
  }
  const carryForwards = loan.insufficientSalaryCarryForwards || [];
  const carryByMonthKey = new Map();
  for (const c of carryForwards) {
    carryByMonthKey.set(`${Number(c.year)}-${Number(c.month)}`, c);
  }

  const rows = [];
  let nonDeferredCount = 0;
  let m = 0;
  let pendingDefermentPenalty = 0;
  let pendingCarryForwardEmi = 0;
  let pendingCarryForwardFee = 0;
  let pendingCarryForwardCount = 0;
  const maxLoopMonths = tenureMonths + activeDeferments.length + carryForwards.length + 12;

  while (nonDeferredCount < tenureMonths && m < maxLoopMonths) {
    m += 1;
    let period = `Month ${m}`;
    let monthKey = '';
    if (startYear !== null && startMonth !== null) {
      const d = new Date(Date.UTC(startYear, startMonth - 1 + (m - 1), 1));
      const calYear = d.getUTCFullYear();
      const calMonth = d.getUTCMonth() + 1;
      period = `${SHORT_MONTHS[d.getUTCMonth()]} ${calYear}`;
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
      rows.push({
        month: m,
        period,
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
      rows.push({
        month: m,
        period,
        opening,
        interest,
        emi: 0,
        principalPart: 0,
        closing,
        paid: false,
        deferred: true,
        repaymentTag: `Insufficient Salary (+₹${carryFee.toLocaleString('en-IN')} carried forward)`,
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
    const isFullPayDone = Boolean(loan.closedByFullRepayment) && stUpper === 'CLOSED' && nonDeferredCount === Math.max(1, paidEmis);

    const baseTag = isFullPayDone
      ? `Full Pay ₹${Number(loan.fullRepaymentRequest?.totalAmount || 0).toLocaleString('en-IN')}`
      : partialAmtAtM > 0
        ? `Partial Pay ₹${Number(partialAmtAtM).toLocaleString('en-IN')}`
        : (nonDeferredCount === 1 && partialByMonth.has(0))
          ? `Partial Pay ₹${Number(partialByMonth.get(0)).toLocaleString('en-IN')}`
          : '';
    const penaltyTag = penaltyThisMonth > 0
      ? `+₹${penaltyThisMonth.toLocaleString('en-IN')} Deferment Penalty`
      : '';
    const carryTag = (carryEmiThisMonth + carryFeeThisMonth) > 0
      ? `+₹${(carryEmiThisMonth + carryFeeThisMonth).toLocaleString('en-IN')} Carried Forward`
      : '';
    const repaymentTag = [penaltyTag, carryTag, baseTag].filter(Boolean).join(' • ');

    rows.push({
      month: m,
      period,
      opening,
      interest,
      emi,
      principalPart,
      closing,
      paid: nonDeferredCount <= paidEmis,
      deferred: false,
      repaymentTag,
    });
    opening = closing;
    if (partialByMonth.has(nonDeferredCount) && nonDeferredCount < tenureMonths) {
      opening = Math.max(0, opening - partialByMonth.get(nonDeferredCount));
      currentStdEmi = calcEmi(opening, tenureMonths - nonDeferredCount);
    }
    if (closing === 0 && !isLast && !partialByMonth.has(nonDeferredCount)) break;
  }
  return rows;
}
