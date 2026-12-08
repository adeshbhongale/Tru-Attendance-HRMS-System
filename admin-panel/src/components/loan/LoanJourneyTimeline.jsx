import React, { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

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

  const BADGE_STYLES = {
  Submitted: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Paid: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Closed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  'In Review': 'bg-amber-50 text-amber-700 border-amber-200',
  Pending: 'bg-amber-50 text-amber-700 border-amber-200',
  Rejected: 'bg-rose-50 text-rose-700 border-rose-200',
  Cancelled: 'bg-slate-100 text-slate-500 border-slate-200',
};

const CIRCLE_STYLES = {
  done: 'bg-emerald-600 text-white',
  rejected: 'bg-rose-600 text-white',
  active: 'bg-amber-500 text-white',
  pending: 'bg-amber-400 text-white',
  cancelled: 'bg-slate-300 text-slate-600',
};

export function getLoanRepaymentProgress(loan, referenceDate = new Date()) {
  if (!loan) return null;
  const loanTaken = Number(loan.sanctionedAmount || loan.requestedAmount) || 0;
  const tenureMonths = Math.max(1, Number(loan.tenureMonths) || 1);
  const monthlyEmi = Number(loan.monthlyEmi) || 0;
  const status = String(loan.status || '').toUpperCase();

  let paidEmis = 0;
  if (status === 'CLOSED') {
    paidEmis = tenureMonths;
  } else if (status === 'PAID') {
    const paidDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
    if (paidDate) {
      const istOffsetMs = 5.5 * 60 * 60 * 1000;
      const nowIst = new Date(referenceDate.getTime() + istOffsetMs);
      const paidIst = new Date(new Date(paidDate).getTime() + istOffsetMs);
      const monthsElapsed =
        (nowIst.getUTCFullYear() - paidIst.getUTCFullYear()) * 12 +
        (nowIst.getUTCMonth() - paidIst.getUTCMonth());
      paidEmis = Math.min(tenureMonths, Math.max(0, monthsElapsed));
    }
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

  // Step 1: Loan Submitted
  const step1 = {
    step: 1,
    title: 'Loan Submitted',
    badge: 'Submitted',
    state: 'done',
    description: `Submitted by ${empName}${submittedAt ? ` on ${submittedAt}` : ''} for ₹${reqAmt} (${loan.tenureMonths || 0} months).`,
  };

  // Step 2: 1st Approval — Department VP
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

  // Step 3: 2nd Approval — CEO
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

  // Step 4: Payment & Settlement (Accounts)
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

  // Step 5: Loan Closed (all EMIs recovered)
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

const LoanJourneyTimeline = ({ loan }) => {
  const steps = buildLoanJourneySteps(loan);
  if (!steps.length) return null;

  return (
    <div className="space-y-0">
      <h4 className="text-sm font-extrabold text-slate-900 mb-3 m-0">Loan Journey</h4>
      <div className="space-y-0">
        {steps.map((s, idx) => {
          const isLast = idx === steps.length - 1;
          return (
            <div key={s.step} className="flex items-start gap-3">
              <div className="flex flex-col items-center">
                <div
                  className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-extrabold shrink-0 ${
                    CIRCLE_STYLES[s.state] || CIRCLE_STYLES.pending
                  }`}
                >
                  {s.step}
                </div>
                {!isLast && <div className="w-0.5 h-8 bg-slate-200 my-1" />}
              </div>
              <div className={`flex-1 ${isLast ? 'pb-0' : 'pb-3'}`}>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-extrabold text-slate-900">{s.title}</span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                      BADGE_STYLES[s.badge] || BADGE_STYLES.Pending
                    }`}
                  >
                    {s.badge}
                  </span>
                </div>
                <p className="text-xs text-slate-500 font-medium mt-1 m-0 leading-relaxed">
                  {s.description}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function buildLoanRepaymentSchedule(loan, referenceDate = new Date()) {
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

  const progress = getLoanRepaymentProgress(loan, referenceDate);
  const paidEmis = progress?.paidEmis ?? 0;

  let startYear = null;
  let startMonth = null;
  const stUpper = String(loan.status || '').toUpperCase();
  if (stUpper === 'PAID' || stUpper === 'CLOSED') {
    const paidDate = loan.accountsApproval?.paidAt || loan.applicationDate || loan.createdAt;
    if (paidDate) {
      const paidIst = new Date(new Date(paidDate).getTime() + 5.5 * 60 * 60 * 1000);
      startYear = paidIst.getUTCFullYear();
      startMonth = paidIst.getUTCMonth() + 1;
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

  const rows = [];
  for (let m = 1; m <= tenureMonths; m += 1) {
    const isLast = m === tenureMonths;
    const interest = monthlyRate > 0 ? Math.round(opening * monthlyRate) : 0;
    let emi;
    let principalPart;
    if (isLast) {
      principalPart = opening;
      emi = opening + interest;
    } else {
      emi = Math.min(currentStdEmi, opening + interest);
      principalPart = Math.max(0, emi - interest);
    }
    const closing = Math.max(0, opening - principalPart);
    let period = `Month ${m}`;
    if (startYear !== null && startMonth !== null) {
      const d = new Date(Date.UTC(startYear, startMonth - 1 + (m - 1), 1));
      period = `${SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    }
    rows.push({
      month: m,
      period,
      opening,
      interest,
      emi,
      principalPart,
      closing,
      paid: m <= paidEmis,
    });
    opening = closing;
    if (partialByMonth.has(m) && m < tenureMonths) {
      opening = Math.max(0, opening - partialByMonth.get(m));
      currentStdEmi = calcEmi(opening, tenureMonths - m);
    }
    if (closing === 0 && !isLast && !partialByMonth.has(m)) break;
  }
  return rows;
}

export const LoanRepaymentScheduleTable = ({ loan, defaultExpanded = false }) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  if (String(loan?.status || '').toUpperCase() === 'REJECTED') return null;
  const schedule = buildLoanRepaymentSchedule(loan);
  const progress = getLoanRepaymentProgress(loan);
  if (!schedule.length) return null;

  return (
    <div className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-50/70">
      <button
        type="button"
        onClick={() => setExpanded((p) => !p)}
        className="w-full px-3.5 py-2.5 flex items-center justify-between text-left bg-white hover:bg-slate-50 cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <span className="text-xs font-extrabold text-slate-900">Repayment Schedule</span>
          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
            {progress?.paidEmis ?? 0}/{schedule.length} Paid
          </span>
        </div>
        {expanded ? <ChevronUp size={16} className="text-slate-500" /> : <ChevronDown size={16} className="text-slate-500" />}
      </button>
      {expanded && (
        <div className="overflow-x-auto max-h-64 overflow-y-auto border-t border-slate-200 bg-white">
          <table className="w-full text-right border-collapse text-[11px]">
            <thead className="bg-slate-100 sticky top-0 z-10 text-slate-600 font-bold uppercase">
              <tr>
                <th className="py-2 px-2.5 text-left">Month</th>
                <th className="py-2 px-2.5">Opening</th>
                <th className="py-2 px-2.5">Interest</th>
                <th className="py-2 px-2.5">EMI</th>
                <th className="py-2 px-2.5">Principal</th>
                <th className="py-2 px-2.5">Closing</th>
                <th className="py-2 px-2.5 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {schedule.map((r) => (
                <tr key={r.month} className={r.paid ? 'bg-emerald-100/70' : 'hover:bg-slate-50'}>
                  <td className="py-1.5 px-2.5 text-left font-bold text-slate-700 whitespace-nowrap">{r.period}</td>
                  <td className="py-1.5 px-2.5 tabular-nums">₹{r.opening.toLocaleString('en-IN')}</td>
                  <td className="py-1.5 px-2.5 tabular-nums text-slate-500">₹{r.interest.toLocaleString('en-IN')}</td>
                  <td className={`py-1.5 px-2.5 tabular-nums font-bold ${r.paid ? 'text-emerald-700' : 'text-indigo-700'}`}>
                    ₹{r.emi.toLocaleString('en-IN')}
                  </td>
                  <td className="py-1.5 px-2.5 tabular-nums">₹{r.principalPart.toLocaleString('en-IN')}</td>
                  <td className="py-1.5 px-2.5 tabular-nums font-semibold">₹{r.closing.toLocaleString('en-IN')}</td>
                  <td className="py-1.5 px-2.5 text-center">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        r.paid ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
                      }`}
                    >
                      {r.paid ? 'Paid' : 'Pending'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default LoanJourneyTimeline;
