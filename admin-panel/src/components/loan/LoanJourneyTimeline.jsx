import React from 'react';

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
  } else if (accStatus === 'PAID' || status === 'PAID') {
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

  return [step1, step2, step3, step4];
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

export default LoanJourneyTimeline;
