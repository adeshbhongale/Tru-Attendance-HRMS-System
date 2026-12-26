import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { buildLoanJourneySteps, buildLoanRepaymentSchedule, getLoanRepaymentProgress } from './loanJourneyUtils';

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

const LoanJourneyTimeline = ({ loan, defaultExpanded = false }) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const steps = buildLoanJourneySteps(loan);
  if (!steps.length) return null;

  const doneCount = steps.filter((s) => s.state === 'done').length;

  return (
    <div className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-50/50">
      <button
        type="button"
        onClick={() => setExpanded((p) => !p)}
        className="w-full px-3.5 py-2.5 flex items-center justify-between text-left bg-white hover:bg-slate-50 cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <span className="text-xs font-extrabold text-slate-900">Loan Journey</span>
          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
            {doneCount}/{steps.length} Steps
          </span>
        </div>
        {expanded ? <ChevronUp size={16} className="text-slate-500" /> : <ChevronDown size={16} className="text-slate-500" />}
      </button>
      {expanded && (
        <div className="p-3.5 border-t border-slate-200 bg-white space-y-0">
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
      )}
    </div>
  );
};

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
            {progress?.paidEmis ?? 0}/{progress?.tenureMonths ?? schedule.length} Paid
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
                <th className="py-2 px-2.5">EMI</th>
                <th className="py-2 px-2.5">Interest</th>
                <th className="py-2 px-2.5">Principal</th>
                <th className="py-2 px-2.5">Closing</th>
                <th className="py-2 px-2.5 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {schedule.map((r) => (
                <tr
                  key={r.month}
                  className={
                    r.paid
                      ? 'bg-emerald-100/70'
                      : r.deferred
                        ? 'bg-amber-100/70'
                        : 'hover:bg-slate-50'
                  }
                >
                  <td className="py-1.5 px-2.5 text-left font-bold text-slate-700 whitespace-nowrap">{r.period}</td>
                  <td className="py-1.5 px-2.5 tabular-nums">₹{r.opening.toLocaleString('en-IN')}</td>
                  <td
                    className={`py-1.5 px-2.5 tabular-nums font-bold ${
                      r.paid ? 'text-emerald-700' : r.deferred ? 'text-amber-700' : 'text-indigo-700'
                    }`}
                  >
                    ₹{r.emi.toLocaleString('en-IN')}
                  </td>
                  <td className="py-1.5 px-2.5 tabular-nums text-slate-500">₹{r.interest.toLocaleString('en-IN')}</td>
                  <td className="py-1.5 px-2.5 tabular-nums">₹{r.principalPart.toLocaleString('en-IN')}</td>
                  <td className="py-1.5 px-2.5 tabular-nums font-semibold">₹{r.closing.toLocaleString('en-IN')}</td>
                  <td className="py-1.5 px-2.5 text-center">
                    <div className="flex flex-col items-center gap-0.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          r.paid
                            ? 'bg-emerald-100 text-emerald-700'
                            : r.deferred
                              ? 'bg-amber-200 text-amber-800'
                              : 'bg-amber-100 text-amber-700'
                        }`}
                      >
                        {r.paid ? 'Paid' : r.deferred ? 'Deferred' : 'Pending'}
                      </span>
                      {r.repaymentTag && (
                        <span
                          className={`px-1.5 py-0.5 rounded-md text-[9px] font-bold whitespace-nowrap ${
                            r.deferred ? 'bg-amber-200 text-amber-900' : 'bg-indigo-100 text-indigo-700'
                          }`}
                        >
                          {r.repaymentTag}
                        </span>
                      )}
                    </div>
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
