import { AlertCircle, CheckCircle2, FileText, Info, Loader2, Lock, RotateCcw, Unlock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  PAYROLL_COLUMNS,
  buildLateTooltip,
  computeDisplayHalfDays,
  computeTotals,
  formatJoiningDateIST,
  formatRupees,
} from './payrollPreview';

const DEBOUNCE_MS = 500;

/**
 * Editable UAN input cell (strictly 12 numeric digits; Permanent employees only).
 * Training / Probation employees display '-' and cannot enter UAN until Permanent.
 */
const UanCell = ({ row, savedUan, disabled = false, disabledTitle = '', locked = false, onLockedClick, onPreview, onCommit }) => {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(row.uan || '');
  const [errorMsg, setErrorMsg] = useState('');
  const timerRef = useRef(null);
  const lastCommittedRef = useRef(savedUan || '');

  useEffect(() => {
    lastCommittedRef.current = savedUan || '';
  }, [savedUan]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  if (disabled) {
    return (
      <div
        title={disabledTitle}
        className="w-full px-2 py-1.5 text-xs font-semibold text-center text-slate-400 bg-slate-100/80 border border-slate-200/70 rounded-lg select-none cursor-not-allowed"
      >
        -
      </div>
    );
  }

  if (locked) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => onLockedClick?.()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onLockedClick?.();
          }
        }}
        title="Verified & locked for previous month — click to confirm edit"
        className="w-full px-2 py-1.5 text-xs font-semibold text-slate-700 bg-emerald-50/60 hover:bg-amber-50 border border-emerald-300/70 hover:border-amber-400 rounded-lg tabular-nums cursor-pointer select-none truncate"
      >
        {row.uan || '-'}
      </div>
    );
  }

  const flush = (rawVal) => {
    clearTimeout(timerRef.current);
    const digits = String(rawVal).replace(/\D/g, '').slice(0, 12);
    if (digits.length > 0 && digits.length !== 12) {
      setErrorMsg('Must be 12 digits');
      return;
    }
    setErrorMsg('');
    if (digits === lastCommittedRef.current) return;
    lastCommittedRef.current = digits;
    onCommit({ uan: digits });
  };

  const handleChange = (e) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 12);
    setDraft(digits);
    onPreview({ uan: digits });
    clearTimeout(timerRef.current);
    if (digits.length === 0 || digits.length === 12) {
      setErrorMsg('');
      timerRef.current = setTimeout(() => flush(digits), DEBOUNCE_MS);
    } else {
      setErrorMsg(`${digits.length}/12 digits`);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      clearTimeout(timerRef.current);
      setDraft(lastCommittedRef.current);
      setErrorMsg('');
      onPreview({ uan: lastCommittedRef.current });
      e.currentTarget.blur();
    }
  };

  const shownValue = focused ? draft : (row.uan || '');
  const isInvalid = Boolean(errorMsg);

  return (
    <div className="flex flex-col gap-0.5">
      <input
        type="text"
        inputMode="numeric"
        maxLength={12}
        value={shownValue}
        placeholder="12-digit UAN"
        aria-label={`UAN for ${row.name}`}
        onFocus={() => {
          setDraft(row.uan || '');
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
          flush(draft);
        }}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        className={`w-full px-2 py-1.5 text-xs font-semibold placeholder:text-slate-400 rounded-lg outline-none transition-all tabular-nums border ${isInvalid
            ? 'text-rose-700 bg-rose-50/60 border-rose-400 focus:border-rose-500 focus:ring-2 focus:ring-rose-400/20'
            : 'text-slate-800 bg-slate-50/80 hover:bg-white focus:bg-white border-slate-200 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20'
          }`}
      />
      {isInvalid && (
        <span className="text-[9.5px] font-bold text-rose-600 leading-tight px-0.5">
          {errorMsg}
        </span>
      )}
    </div>
  );
};

/**
 * Editable Basic Pay input cell (integer >= 0).
 * Missing/zero basic pay shows placeholder '0' when empty; never saves if unchanged.
 */
const GrossSalaryCell = ({ row, savedGrossSalary, locked = false, onLockedClick, onPreview, onCommit }) => {
  const toDisplay = (n) => (Number(n) > 0 ? String(Math.round(Number(n))) : '');
  const currentGross = row.grossSalary ?? row.basicPay;
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => toDisplay(currentGross));
  const [dirty, setDirty] = useState(false);
  const timerRef = useRef(null);
  const lastCommittedRef = useRef(Math.round(Number(savedGrossSalary) || 0));

  useEffect(() => {
    lastCommittedRef.current = Math.round(Number(savedGrossSalary) || 0);
  }, [savedGrossSalary]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const parseIntVal = (raw) => {
    const cleaned = String(raw).replace(/[^\d]/g, '');
    if (!cleaned) return 0;
    const n = parseInt(cleaned, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };

  const flush = (rawVal, wasDirty) => {
    clearTimeout(timerRef.current);
    if (!wasDirty) return;
    const nextVal = parseIntVal(rawVal);
    if (nextVal === lastCommittedRef.current) return;
    lastCommittedRef.current = nextVal;
    onCommit({ grossSalary: nextVal });
  };

  const handleChange = (e) => {
    const raw = e.target.value.replace(/[^\d]/g, '');
    setDraft(raw);
    setDirty(true);
    const num = raw === '' ? 0 : parseInt(raw, 10);
    onPreview({ grossSalary: num });
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => flush(raw, true), DEBOUNCE_MS);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      clearTimeout(timerRef.current);
      const rev = lastCommittedRef.current;
      setDraft(toDisplay(rev));
      setDirty(false);
      onPreview({ grossSalary: rev });
      e.currentTarget.blur();
    }
  };

  if (locked) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => onLockedClick?.()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onLockedClick?.();
          }
        }}
        title="Verified & locked for previous month — click to confirm edit"
        className="w-full px-2.5 py-1.5 text-xs font-semibold text-right text-slate-800 bg-emerald-50/60 hover:bg-amber-50 border border-emerald-300/70 hover:border-amber-400 rounded-lg tabular-nums cursor-pointer select-none"
      >
        {Number(currentGross) > 0 ? formatRupees(currentGross) : '0'}
      </div>
    );
  }

  const isMissingBasic = !(Number(currentGross) > 0);
  const shownValue = focused
    ? draft
    : (Number(currentGross) > 0 ? formatRupees(currentGross) : '');

  return (
    <input
      type="text"
      inputMode="numeric"
      value={shownValue}
      placeholder="Enter Gross Salary"
      aria-label={`Gross Salary for ${row.name}`}
      onFocus={() => {
        setDraft(toDisplay(currentGross));
        setDirty(false);
        setFocused(true);
      }}
      onBlur={() => {
        setFocused(false);
        flush(draft, dirty);
      }}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      className={`w-full px-2.5 py-1.5 text-xs font-semibold text-right rounded-lg outline-none transition-all tabular-nums border ${isMissingBasic && !focused
          ? 'text-rose-700 placeholder:text-rose-400 bg-white border-rose-300 hover:border-rose-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20'
          : 'text-slate-800 placeholder:text-slate-400 bg-slate-50/80 hover:bg-white focus:bg-white border-slate-200 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20'
        }`}
    />
  );
};

/**
 * Editable Leaves cell: strictly non-negative integers (0, 1, 2, 3, ...).
 * Shows integer leaves computed from backend by default; allows manual HR override and reset.
 */
const LeavesCell = ({ row, payrollSettings, savedLeaves, savedOverridden, locked = false, onLockedClick, onPreview, onCommit }) => {
  const formatLeaves = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? String(Math.floor(n)) : '0';
  };

  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => formatLeaves(row.leaves));
  const [dirty, setDirty] = useState(false);
  const timerRef = useRef(null);
  const lastStateRef = useRef({
    val: Math.max(0, Math.floor(Number(savedLeaves) || 0)),
    overridden: Boolean(savedOverridden),
  });

  useEffect(() => {
    lastStateRef.current = {
      val: Math.max(0, Math.floor(Number(savedLeaves) || 0)),
      overridden: Boolean(savedOverridden),
    };
  }, [savedLeaves, savedOverridden]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const parseLeaves = (raw) => {
    const cleaned = String(raw).replace(/[^\d]/g, '');
    if (!cleaned) return 0;
    const n = parseInt(cleaned, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };

  const flush = (rawVal, wasDirty) => {
    clearTimeout(timerRef.current);
    if (!wasDirty) return;
    const nextVal = parseLeaves(rawVal);
    if (lastStateRef.current.overridden && nextVal === lastStateRef.current.val) {
      return;
    }
    if (!lastStateRef.current.overridden && nextVal === Math.max(0, Math.floor(Number(row.leavesComputed) || 0))) {
      return;
    }
    lastStateRef.current = { val: nextVal, overridden: true };
    onCommit({ leaves: nextVal });
  };

  const handleChange = (e) => {
    const raw = e.target.value.replace(/[^\d]/g, '');
    setDraft(raw);
    setDirty(true);
    const num = parseLeaves(raw);
    onPreview({ leaves: num });
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => flush(raw, true), DEBOUNCE_MS);
  };

  const handleReset = () => {
    clearTimeout(timerRef.current);
    const computed = Math.max(0, Math.floor(Number(row.leavesComputed) || 0));
    setDraft(formatLeaves(computed));
    setDirty(false);
    lastStateRef.current = { val: computed, overridden: false };
    onPreview({ leaves: null });
    onCommit({ leaves: null });
  };

  const handleKeyDown = (e) => {
    if (e.key === '-' || e.key === '.' || e.key === 'e' || e.key === 'E' || e.key === '+') {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter') {
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      clearTimeout(timerRef.current);
      const rev = lastStateRef.current;
      setDraft(formatLeaves(rev.val));
      setDirty(false);
      onPreview({ leaves: rev.overridden ? rev.val : null });
      e.currentTarget.blur();
    }
  };

  const shownValue = focused ? draft : formatLeaves(row.leaves);
  const computedLeaves = Math.max(0, Math.floor(Number(row.leavesComputed) || 0));
  const computedExact =
    row.leavesComputedExact !== undefined && Number.isFinite(Number(row.leavesComputedExact))
      ? Number(row.leavesComputedExact)
      : computedLeaves;
  const bd = row.leaveBreakdown || {};
  const appDays = Number(bd.approvedLeaveDays) || 0;
  const paidDays = Number(bd.paidLeaveDays) || 0;
  const paidHalfDays = Number(bd.paidHalfDays) || 0;
  const uninfDays = Number(bd.uninformedAbsentDays) || 0;
  const rejDays = Number(bd.rejectedLeaveAbsentDays) || 0;
  const mApp = payrollSettings?.approvedLeaveMultiplier ?? 1;
  const mUninf = payrollSettings?.uninformedAbsentMultiplier ?? 2;
  const mRej = payrollSettings?.rejectedLeaveAbsentMultiplier ?? 2.5;
  const bdParts = [];
  if (paidDays > 0) bdParts.push(`Paid: ${paidDays} (0×)`);
  if (paidHalfDays > 0) bdParts.push(`Paid Half-Day: ${paidHalfDays} (0×)`);
  if (appDays > 0) bdParts.push(`Unpaid Approved: ${appDays} × ${mApp}`);
  if (uninfDays > 0) bdParts.push(`Absent (no leave): ${uninfDays} × ${mUninf}`);
  if (rejDays > 0) bdParts.push(`Absent (rejected): ${rejDays} × ${mRej}`);
  const breakdownStr = bdParts.length > 0 ? bdParts.join(' · ') : `Computed: ${computedExact}`;
  const tooltip = row.leavesOverridden
    ? `${breakdownStr} = ${computedExact} (Overridden to ${row.leaves})`
    : `${breakdownStr} = ${computedExact} day(s) pay`;

  return (
    <div className="flex flex-col gap-1" title={tooltip}>
      <div className="flex items-center justify-center gap-1">
        {locked ? (
          <div
            role="button"
            tabIndex={0}
            onClick={() => onLockedClick?.()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onLockedClick?.();
              }
            }}
            title={`Verified & locked — click to confirm edit. ${tooltip}`}
            className={`w-full px-2 py-1.5 text-xs font-semibold text-center rounded-lg tabular-nums cursor-pointer select-none border ${row.leavesOverridden
              ? 'bg-amber-50/80 border-amber-400 text-amber-950'
              : 'bg-emerald-50/60 hover:bg-amber-50 border-emerald-300/70 hover:border-amber-400 text-slate-800'
            }`}
          >
            {formatLeaves(row.leaves)}
          </div>
        ) : (
          <>
            <input
              type="text"
              inputMode="numeric"
              value={shownValue}
              placeholder="0"
              aria-label={`Leaves for ${row.name}`}
              onFocus={() => {
                setDraft(formatLeaves(row.leaves));
                setDirty(false);
                setFocused(true);
              }}
              onBlur={() => {
                setFocused(false);
                flush(draft, dirty);
              }}
              onChange={handleChange}
              onKeyDown={handleKeyDown}
              className={`w-full px-2 py-1.5 text-xs font-semibold text-center rounded-lg outline-none transition-all tabular-nums border ${row.leavesOverridden
                  ? 'bg-amber-50 border-amber-400 text-amber-950 focus:border-amber-500 focus:ring-2 focus:ring-amber-400/30'
                  : 'bg-slate-50/80 hover:bg-white focus:bg-white border-slate-200 text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20'
                }`}
            />
            {row.leavesOverridden && (
              <button
                type="button"
                onClick={handleReset}
                title={`Reset override (restore backend leaves: ${computedLeaves})`}
                className="p-1 rounded-md bg-amber-100 hover:bg-amber-200 text-amber-800 transition-colors shrink-0 cursor-pointer"
              >
                <RotateCcw size={13} />
              </button>
            )}
          </>
        )}
      </div>
      {(paidDays > 0 || paidHalfDays > 0 || appDays > 0 || uninfDays > 0 || rejDays > 0) && (
        <div className="flex flex-col items-center gap-0.5 text-[9.5px] font-bold leading-tight whitespace-nowrap">
          {paidDays > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/80">
              {paidDays} Paid
            </span>
          )}
          {paidHalfDays > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/80">
              {paidHalfDays} Paid Half-Day
            </span>
          )}
          {appDays > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/70">
              {appDays} Unpaid
            </span>
          )}
          {uninfDays > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200/80">
              {uninfDays} Absent (No Leave)
            </span>
          )}
          {rejDays > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200/80">
              {rejDays} Rejected (Still Absent)
            </span>
          )}
        </div>
      )}
    </div>
  );
};

/**
 * Editable Late-Marks Deduction cell with override highlight, reset button, and breakdown tooltip.
 */
const LateMarksCell = ({
  row,
  lateSettings,
  savedLateDeduction,
  savedOverridden,
  locked = false,
  onLockedClick,
  onPreview,
  onCommit,
}) => {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => String(Math.round(Number(row.lateDeduction) || 0)));
  const [dirty, setDirty] = useState(false);
  const timerRef = useRef(null);
  const lastStateRef = useRef({
    val: Math.round(Number(savedLateDeduction) || 0),
    overridden: Boolean(savedOverridden),
  });

  useEffect(() => {
    lastStateRef.current = {
      val: Math.round(Number(savedLateDeduction) || 0),
      overridden: Boolean(savedOverridden),
    };
  }, [savedLateDeduction, savedOverridden]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const parseIntVal = (raw) => {
    const cleaned = String(raw).replace(/[^\d]/g, '');
    if (!cleaned) return 0;
    const n = parseInt(cleaned, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };

  const flush = (rawVal, wasDirty) => {
    clearTimeout(timerRef.current);
    if (!wasDirty) return;
    const nextVal = parseIntVal(rawVal);
    if (
      lastStateRef.current.overridden &&
      nextVal === lastStateRef.current.val
    ) {
      return;
    }
    if (
      !lastStateRef.current.overridden &&
      nextVal === Math.round(Number(row.lateDeductionComputed) || 0)
    ) {
      return;
    }
    lastStateRef.current = { val: nextVal, overridden: true };
    onCommit({ lateDeductionOverride: nextVal });
  };

  const handleChange = (e) => {
    const raw = e.target.value.replace(/[^\d]/g, '');
    setDraft(raw);
    setDirty(true);
    const num = raw === '' ? 0 : parseInt(raw, 10);
    onPreview({ lateDeductionOverride: num });
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => flush(raw, true), DEBOUNCE_MS);
  };

  const handleReset = () => {
    clearTimeout(timerRef.current);
    const computed = Math.round(Number(row.lateDeductionComputed) || 0);
    setDraft(String(computed));
    setDirty(false);
    lastStateRef.current = { val: computed, overridden: false };
    onPreview({ lateDeductionOverride: null });
    onCommit({ lateDeductionOverride: null });
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      clearTimeout(timerRef.current);
      const rev = lastStateRef.current;
      setDraft(String(rev.val));
      setDirty(false);
      onPreview({ lateDeductionOverride: rev.overridden ? rev.val : null });
      e.currentTarget.blur();
    }
  };

  const tooltip = buildLateTooltip(row, lateSettings);
  const shownValue = focused ? draft : formatRupees(row.lateDeduction);

  if (locked) {
    return (
      <div className="flex items-center justify-end gap-1" title={`Verified & locked — click to confirm edit. ${tooltip}`}>
        <div
          role="button"
          tabIndex={0}
          onClick={() => onLockedClick?.()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onLockedClick?.();
            }
          }}
          className={`flex-1 min-w-[78px] px-2 py-1.5 text-xs font-semibold text-right rounded-lg tabular-nums cursor-pointer select-none border ${row.lateDeductionOverridden
            ? 'bg-amber-50/80 border-amber-400 text-amber-950'
            : 'bg-emerald-50/60 hover:bg-amber-50 border-emerald-300/70 hover:border-amber-400 text-slate-800'
          }`}
        >
          {formatRupees(row.lateDeduction)}
        </div>
        <span title={tooltip} className="p-1 text-slate-400 shrink-0 cursor-help">
          <Info size={13} />
        </span>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-end gap-1" title={tooltip}>
      <div className="relative flex-1 min-w-[78px]">
        <input
          type="text"
          inputMode="numeric"
          value={shownValue}
          placeholder="0"
          aria-label={`Late Marks Deduction for ${row.name}`}
          onFocus={() => {
            setDraft(String(Math.round(Number(row.lateDeduction) || 0)));
            setDirty(false);
            setFocused(true);
          }}
          onBlur={() => {
            setFocused(false);
            flush(draft, dirty);
          }}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          className={`w-full px-2 py-1.5 text-xs font-semibold text-right rounded-lg outline-none transition-all tabular-nums border ${row.lateDeductionOverridden
              ? 'bg-amber-50 border-amber-400 text-amber-950 focus:border-amber-500 focus:ring-2 focus:ring-amber-400/30'
              : 'bg-slate-50/80 hover:bg-white focus:bg-white border-slate-200 text-slate-800 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20'
            }`}
        />
      </div>

      {row.lateDeductionOverridden ? (
        <button
          type="button"
          onClick={handleReset}
          title={`Reset override (restore computed ₹${formatRupees(row.lateDeductionComputed)})`}
          className="p-1 rounded-md bg-amber-100 hover:bg-amber-200 text-amber-800 transition-colors shrink-0 cursor-pointer"
        >
          <RotateCcw size={13} />
        </button>
      ) : (
        <span
          title={tooltip}
          className="p-1 text-slate-400 hover:text-indigo-600 transition-colors shrink-0 cursor-help"
        >
          <Info size={13} />
        </span>
      )}
    </div>
  );
};

/**
 * Generic editable integer rupee cell (PF, ESIC, PT, Advance, Loan).
 */
const EditableAmountCell = ({ value, savedValue, field, ariaLabel, disabled = false, disabledTitle = '', locked = false, onLockedClick, onPreview, onCommit }) => {
  const toDisplay = (n) => (Number(n) > 0 ? String(Math.round(Number(n))) : '');
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => toDisplay(value));
  const [dirty, setDirty] = useState(false);
  const timerRef = useRef(null);
  const lastCommittedRef = useRef(Math.round(Number(savedValue) || 0));

  useEffect(() => {
    lastCommittedRef.current = Math.round(Number(savedValue) || 0);
  }, [savedValue]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const parseIntVal = (raw) => {
    const cleaned = String(raw).replace(/[^\d]/g, '');
    if (!cleaned) return 0;
    const n = parseInt(cleaned, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };

  const flush = (rawVal, wasDirty) => {
    clearTimeout(timerRef.current);
    if (!wasDirty) return;
    const nextVal = parseIntVal(rawVal);
    if (nextVal === lastCommittedRef.current) return;
    lastCommittedRef.current = nextVal;
    onCommit({ [field]: nextVal });
  };

  const handleChange = (e) => {
    const raw = e.target.value.replace(/[^\d]/g, '');
    setDraft(raw);
    setDirty(true);
    const num = raw === '' ? 0 : parseInt(raw, 10);
    onPreview({ [field]: num });
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => flush(raw, true), DEBOUNCE_MS);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      clearTimeout(timerRef.current);
      const rev = lastCommittedRef.current;
      setDraft(toDisplay(rev));
      setDirty(false);
      onPreview({ [field]: rev });
      e.currentTarget.blur();
    }
  };

  const shownValue = focused ? draft : (Number(value) > 0 ? formatRupees(value) : '');

  if (disabled) {
    return (
      <div
        title={disabledTitle}
        className="w-full px-2 py-1.5 text-xs font-semibold text-right text-slate-400 bg-slate-100/80 border border-slate-200/70 rounded-lg tabular-nums select-none cursor-not-allowed"
      >
        0
      </div>
    );
  }

  if (locked) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => onLockedClick?.()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onLockedClick?.();
          }
        }}
        title="Verified & locked for previous month — click to confirm edit"
        className="w-full px-2 py-1.5 text-xs font-semibold text-right text-slate-800 bg-emerald-50/60 hover:bg-amber-50 border border-emerald-300/70 hover:border-amber-400 rounded-lg tabular-nums cursor-pointer select-none"
      >
        {Number(value) > 0 ? formatRupees(value) : '0'}
      </div>
    );
  }

  return (
    <input
      type="text"
      inputMode="numeric"
      value={shownValue}
      placeholder="0"
      aria-label={ariaLabel}
      onFocus={() => {
        setDraft(toDisplay(value));
        setDirty(false);
        setFocused(true);
      }}
      onBlur={() => {
        setFocused(false);
        flush(draft, dirty);
      }}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      className="w-full px-2 py-1.5 text-xs font-semibold text-right text-slate-800 placeholder:text-slate-400 bg-slate-50/80 hover:bg-white focus:bg-white border border-slate-200 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 rounded-lg outline-none transition-all tabular-nums"
    />
  );
};

/**
 * Editable auto-computed rupee cell with override highlight and reset button
 * (used for Statutory Total and Retention).
 */
const OverridableAmountCell = ({
  value,
  computedValue,
  overridden,
  savedValue,
  savedOverridden,
  patchKey,
  ariaLabel,
  tooltip,
  disabled = false,
  disabledTitle = '',
  locked = false,
  onLockedClick,
  onPreview,
  onCommit,
}) => {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => String(Math.round(Number(value) || 0)));
  const [dirty, setDirty] = useState(false);
  const timerRef = useRef(null);
  const lastStateRef = useRef({
    val: Math.round(Number(savedValue) || 0),
    overridden: Boolean(savedOverridden),
  });

  useEffect(() => {
    lastStateRef.current = {
      val: Math.round(Number(savedValue) || 0),
      overridden: Boolean(savedOverridden),
    };
  }, [savedValue, savedOverridden]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const parseIntVal = (raw) => {
    const cleaned = String(raw).replace(/[^\d]/g, '');
    if (!cleaned) return 0;
    const n = parseInt(cleaned, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };

  const flush = (rawVal, wasDirty) => {
    clearTimeout(timerRef.current);
    if (!wasDirty) return;
    const nextVal = parseIntVal(rawVal);
    if (lastStateRef.current.overridden && nextVal === lastStateRef.current.val) {
      return;
    }
    if (!lastStateRef.current.overridden && nextVal === Math.round(Number(computedValue) || 0)) {
      return;
    }
    lastStateRef.current = { val: nextVal, overridden: true };
    onCommit({ [patchKey]: nextVal });
  };

  const handleChange = (e) => {
    const raw = e.target.value.replace(/[^\d]/g, '');
    setDraft(raw);
    setDirty(true);
    const num = raw === '' ? 0 : parseInt(raw, 10);
    onPreview({ [patchKey]: num });
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => flush(raw, true), DEBOUNCE_MS);
  };

  const handleReset = () => {
    clearTimeout(timerRef.current);
    const comp = Math.round(Number(computedValue) || 0);
    setDraft(String(comp));
    setDirty(false);
    lastStateRef.current = { val: comp, overridden: false };
    onPreview({ [patchKey]: null });
    onCommit({ [patchKey]: null });
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      clearTimeout(timerRef.current);
      const rev = lastStateRef.current;
      setDraft(String(rev.val));
      setDirty(false);
      onPreview({ [patchKey]: rev.overridden ? rev.val : null });
      e.currentTarget.blur();
    }
  };

  const shownValue = focused ? draft : formatRupees(value);

  if (disabled) {
    return (
      <div
        title={disabledTitle}
        className="w-full px-2 py-1.5 text-xs font-semibold text-right text-slate-400 bg-slate-100/80 border border-slate-200/70 rounded-lg tabular-nums select-none cursor-not-allowed"
      >
        0
      </div>
    );
  }

  if (locked) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => onLockedClick?.()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onLockedClick?.();
          }
        }}
        title={`Verified & locked — click to confirm edit. ${tooltip || ''}`}
        className={`w-full px-2 py-1.5 text-xs font-semibold text-right rounded-lg tabular-nums cursor-pointer select-none border ${overridden
          ? 'bg-amber-50/80 border-amber-400 text-amber-950'
          : 'bg-emerald-50/60 hover:bg-amber-50 border-emerald-300/70 hover:border-amber-400 text-slate-800'
        }`}
      >
        {formatRupees(value)}
      </div>
    );
  }

  return (
    <div className="flex items-center justify-end gap-1" title={tooltip}>
      <input
        type="text"
        inputMode="numeric"
        value={shownValue}
        placeholder="0"
        aria-label={ariaLabel}
        onFocus={() => {
          setDraft(String(Math.round(Number(value) || 0)));
          setDirty(false);
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
          flush(draft, dirty);
        }}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        className={`w-full px-2 py-1.5 text-xs font-semibold text-right rounded-lg outline-none transition-all tabular-nums border ${overridden
            ? 'bg-amber-50 border-amber-400 text-amber-950 focus:border-amber-500 focus:ring-2 focus:ring-amber-400/30'
            : 'bg-slate-50/80 hover:bg-white focus:bg-white border-slate-200 text-slate-800 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20'
          }`}
      />
      {overridden && (
        <button
          type="button"
          onClick={handleReset}
          title={`Reset override (restore computed ₹${formatRupees(computedValue)})`}
          className="p-1 rounded-md bg-amber-100 hover:bg-amber-200 text-amber-800 transition-colors shrink-0 cursor-pointer"
        >
          <RotateCcw size={12} />
        </button>
      )}
    </div>
  );
};

const PayrollTable = ({
  rows,
  lateSettings,
  savedRowsMap,
  rowStates,
  revertCounters,
  unlockedRowIds,
  onRequestUnlockRow,
  onRelockRow,
  onPreviewChange,
  onCommitPatch,
  onGeneratePayslip,
  generatingPayslipId,
  selectedPayslipIds = [],
  onTogglePayslipSelect,
  onToggleSelectAllPaid,
}) => {
  const totals = computeTotals(rows);
  const selectedSet = new Set(selectedPayslipIds);
  const paidRowIds = rows.filter((r) => Boolean(r.accountsPaid)).map((r) => r.employeeObjectId);
  const allPaidSelected = paidRowIds.length > 0 && paidRowIds.every((id) => selectedSet.has(id));

  const topSingleBeforeGroup = PAYROLL_COLUMNS.slice(0, 16);
  const deductionCols = PAYROLL_COLUMNS.slice(16, 20);
  const netPayCol = PAYROLL_COLUMNS[20];
  const basicSalaryCol = PAYROLL_COLUMNS[21];
  const daCol = PAYROLL_COLUMNS[22];
  const allowanceCols = PAYROLL_COLUMNS.slice(23, 26); // HRA, Washing Allowance, Other Allowance
  const statutoryCols = PAYROLL_COLUMNS.slice(26, 30);
  const postBeforeLoanCols = PAYROLL_COLUMNS.slice(30, 33); // Final Pay, Retention, Advance
  const loanCols = PAYROLL_COLUMNS.slice(33, 35); // EMI, Deferment
  const incentiveCol = PAYROLL_COLUMNS[35];
  const bankPayCol = PAYROLL_COLUMNS[36];
  const holdReleaseCol = PAYROLL_COLUMNS[37];
  const slabCol = PAYROLL_COLUMNS[38];
  const bankDetailsCol = PAYROLL_COLUMNS[39];
  const verifiedCol = PAYROLL_COLUMNS[40];
  const payslipCol = PAYROLL_COLUMNS[41];
  const verifiedCount = rows.filter((r) => Boolean(r.verified)).length;
  const payslipGeneratedCount = rows.filter((r) => Boolean(r.payslipGenerated)).length;
  const allDisplayedVerified = rows.length > 0 && verifiedCount === rows.length;

  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden max-w-full">
      <div className="overflow-auto max-h-[calc(100vh-180px)] w-full">
        <table className="w-full border-separate border-spacing-0 text-xs">
          <thead className="sticky top-0 z-30 bg-slate-100 text-slate-700">
            {/* Header Row 1 */}
            <tr>
              {topSingleBeforeGroup.map((col) => {
                const isSticky = col.stickyLeft !== undefined;
                const alignCls =
                  col.align === 'right'
                    ? 'text-right'
                    : col.align === 'center'
                      ? 'text-center'
                      : 'text-left';
                return (
                  <th
                    key={col.key}
                    rowSpan={2}
                    style={isSticky ? { left: `${col.stickyLeft}px` } : undefined}
                    className={`px-2 py-2.5 font-bold tracking-wide text-xs leading-tight border-b border-r border-slate-200 bg-slate-100 ${col.widthClass} ${alignCls} ${isSticky ? 'sticky z-40' : ''
                      } ${col.lastSticky ? 'shadow-[4px_0_8px_-2px_rgba(15,23,42,0.12)]' : ''}`}
                  >
                    <div className="flex flex-col gap-0.5">
                      <span>{col.label}</span>
                      {col.editable && (
                        <span className="text-[10px] font-semibold text-indigo-600 normal-case tracking-normal">
                          Editable
                        </span>
                      )}
                    </div>
                  </th>
                );
              })}

              <th
                colSpan={4}
                className="px-2 py-2 font-bold tracking-wide text-xs text-center border-b border-r border-slate-200 bg-rose-50/70 text-rose-900"
              >
                Deduction
              </th>

              <th
                rowSpan={2}
                className={`px-2 py-2.5 font-bold tracking-wide text-xs text-right border-b border-r border-slate-200 bg-emerald-50/70 text-emerald-950 ${netPayCol.widthClass}`}
              >
                {netPayCol.label}
              </th>

              <th
                rowSpan={2}
                className={`px-2 py-2.5 font-bold uppercase tracking-wide text-xs text-right border-b border-r border-slate-200 bg-violet-50/70 text-violet-950 ${basicSalaryCol.widthClass}`}
              >
                <div className="flex flex-col items-end gap-0.5">
                  <span>{basicSalaryCol.label}</span>
                  <span className="text-[10px] font-semibold text-indigo-600 normal-case tracking-normal">
                    Editable
                  </span>
                </div>
              </th>

              <th
                rowSpan={2}
                className={`px-2 py-2.5 font-bold uppercase tracking-wide text-xs text-right border-b border-r border-slate-200 bg-violet-50/70 text-violet-950 ${daCol.widthClass}`}
              >
                <div className="flex flex-col items-end gap-0.5">
                  <span>{daCol.label}</span>
                  <span className="text-[10px] font-semibold text-indigo-600 normal-case tracking-normal">
                    Editable
                  </span>
                </div>
              </th>

              <th
                colSpan={3}
                className="px-2 py-2 font-bold uppercase tracking-wide text-xs text-center border-b border-r border-slate-200 bg-violet-50/80 text-violet-900"
              >
                Allowance
              </th>

              <th
                colSpan={4}
                className="px-2 py-2 font-bold tracking-wide text-xs text-center border-b border-r border-slate-200 bg-sky-50/80 text-sky-900"
              >
                Statutory
              </th>

              {postBeforeLoanCols.map((col) => (
                <th
                  key={col.key}
                  rowSpan={2}
                  className={`px-2 py-2.5 font-bold uppercase tracking-wide text-xs text-right border-b border-r border-slate-200 ${
                    col.key === 'finalPay'
                      ? 'bg-indigo-50/70 text-indigo-950'
                      : 'bg-slate-100 text-slate-700'
                  } ${col.widthClass}`}
                >
                  <div className="flex flex-col items-end gap-0.5">
                    <span>{col.label}</span>
                    {col.editable && (
                      <span className="text-[10px] font-semibold text-indigo-600 normal-case tracking-normal">
                        Editable
                      </span>
                    )}
                  </div>
                </th>
              ))}

              <th
                colSpan={2}
                className="px-2 py-2 font-bold uppercase tracking-wide text-xs text-center border-b border-r border-slate-200 bg-amber-50/70 text-amber-950"
              >
                Loan
              </th>

              <th
                rowSpan={2}
                className={`px-2 py-2.5 font-bold uppercase tracking-wide text-xs text-right border-b border-r border-slate-200 bg-emerald-50/60 text-emerald-900 ${incentiveCol.widthClass}`}
              >
                <div className="flex flex-col items-end gap-0.5">
                  <span>{incentiveCol.label}</span>
                  <span className="text-[10px] font-semibold text-indigo-600 normal-case tracking-normal">
                    Editable
                  </span>
                </div>
              </th>

              <th
                rowSpan={2}
                className={`px-2 py-2.5 font-bold uppercase tracking-wide text-xs text-right border-b border-r border-slate-200 bg-emerald-100/70 text-emerald-950 ${bankPayCol.widthClass}`}
              >
                {bankPayCol.label}
              </th>

              <th
                rowSpan={2}
                className={`px-2 py-2.5 font-bold uppercase tracking-wide text-xs text-center border-b border-r border-slate-200 bg-amber-50/70 text-amber-950 ${holdReleaseCol.widthClass}`}
              >
                <div className="flex flex-col items-center gap-0.5">
                  <span>{holdReleaseCol.label}</span>
                  <span className="text-[10px] font-semibold text-indigo-600 normal-case tracking-normal">
                    Editable
                  </span>
                </div>
              </th>

              <th
                rowSpan={2}
                className={`px-2 py-2.5 font-bold uppercase tracking-wide text-xs text-center border-b border-r border-slate-200 bg-indigo-50/70 text-indigo-950 ${slabCol.widthClass}`}
              >
                <div className="flex flex-col items-center gap-0.5">
                  <span>{slabCol.label}</span>
                  <span className="text-[10px] font-semibold text-indigo-600 normal-case tracking-normal">
                    Editable
                  </span>
                </div>
              </th>

              <th
                rowSpan={2}
                className={`px-2 py-2.5 font-bold uppercase tracking-wide text-xs text-left border-b border-r border-slate-200 bg-slate-100 text-slate-700 ${bankDetailsCol.widthClass}`}
              >
                {bankDetailsCol.label}
              </th>

              <th
                rowSpan={2}
                className={`px-2 py-2.5 font-bold uppercase tracking-wide text-xs text-center border-b border-r border-slate-200 bg-slate-100 text-slate-700 ${verifiedCol.widthClass}`}
              >
                <div className="flex flex-col items-center gap-0.5">
                  <span>{verifiedCol.label}</span>
                  <span
                    className={`text-[10px] font-bold normal-case tracking-normal ${allDisplayedVerified ? 'text-emerald-600' : 'text-amber-600'
                      }`}
                  >
                    {verifiedCount}/{rows.length}
                  </span>
                </div>
              </th>

              <th
                rowSpan={2}
                className={`px-2 py-2.5 font-bold uppercase tracking-wide text-xs text-center border-b border-slate-200 bg-indigo-50/60 text-indigo-950 ${payslipCol.widthClass}`}
              >
                <div className="flex flex-col items-center gap-0.5">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={allPaidSelected}
                      disabled={paidRowIds.length === 0}
                      onChange={() => onToggleSelectAllPaid?.(paidRowIds)}
                      title={
                        paidRowIds.length === 0
                          ? 'No Paid employees available to select'
                          : allPaidSelected
                          ? 'Deselect all Paid employees'
                          : `Select all ${paidRowIds.length} Paid employees`
                      }
                      aria-label="Select all paid employees for payslip"
                      className="w-3.5 h-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    />
                    <span>{payslipCol.label}</span>
                  </div>
                  <span className="text-[10px] font-bold normal-case tracking-normal text-indigo-600">
                    {payslipGeneratedCount}/{rows.length}
                  </span>
                </div>
              </th>
            </tr>

            {/* Header Row 2 (Deduction & Statutory sub-columns) */}
            <tr>
              {deductionCols.map((col) => (
                <th
                  key={col.key}
                  className={`px-2 py-2 font-bold tracking-wide text-[11px] text-right border-b border-r border-slate-200 bg-rose-50/50 text-rose-900 ${col.widthClass}`}
                >
                  <div className="flex flex-col items-end gap-0.5">
                    <span>{col.label}</span>
                    {col.editable && (
                      <span className="text-[10px] font-semibold text-indigo-600 normal-case tracking-normal">
                        Override
                      </span>
                    )}
                  </div>
                </th>
              ))}
              {allowanceCols.map((col) => (
                <th
                  key={col.key}
                  className={`px-2 py-2 font-bold uppercase tracking-wide text-[11px] text-right border-b border-r border-slate-200 bg-violet-50/50 text-violet-900 ${col.widthClass}`}
                >
                  <div className="flex flex-col items-end gap-0.5">
                    <span>{col.label}</span>
                    {col.editable && (
                      <span className="text-[10px] font-semibold text-indigo-600 normal-case tracking-normal">
                        Editable
                      </span>
                    )}
                  </div>
                </th>
              ))}
              {statutoryCols.map((col) => (
                <th
                  key={col.key}
                  className={`px-2 py-2 font-bold tracking-wide text-[11px] text-right border-b border-r border-slate-200 bg-sky-50/50 text-sky-900 ${col.widthClass}`}
                >
                  <div className="flex flex-col items-end gap-0.5">
                    <span>{col.label}</span>
                    {col.editable && (
                      <span className="text-[10px] font-semibold text-indigo-600 normal-case tracking-normal">
                        Editable
                      </span>
                    )}
                  </div>
                </th>
              ))}
              {loanCols.map((col) => (
                <th
                  key={col.key}
                  className={`px-2 py-2 font-bold uppercase tracking-wide text-[11px] text-right border-b border-r border-slate-200 bg-amber-50/50 text-amber-950 ${col.widthClass}`}
                >
                  <div className="flex flex-col items-end gap-0.5">
                    <span>{col.label}</span>
                    {col.editable && (
                      <span className="text-[10px] font-semibold text-indigo-600 normal-case tracking-normal">
                        Editable
                      </span>
                    )}
                  </div>
                </th>
              ))}
            </tr>
          </thead>

          <tbody className="[&_td]:border-b [&_td]:border-slate-100">
            {rows.map((row, idx) => {
              const id = row.employeeObjectId;
              const saved = savedRowsMap[id] || row;
              const status = rowStates[id];
              const revCount = revertCounters[id] || 0;
              const isVerified = Boolean(row.verified);
              const isRowLocked = Boolean(row.locked && !unlockedRowIds?.has(id));
              const isRowUnlocked = Boolean(row.locked && unlockedRowIds?.has(id));
              const isMissingBasic = !(Number(row.grossSalary ?? row.basicPay) > 0);
              const empStatus = row.employmentStatus || 'Training';
              const isPermanent = empStatus.toLowerCase() === 'permanent';
              const rowBg = isVerified
                ? 'bg-emerald-100'
                : isMissingBasic
                  ? 'bg-rose-50'
                  : idx % 2 === 0
                    ? 'bg-white'
                    : 'bg-slate-50';
              const rowHoverBg = isVerified
                ? 'hover:bg-emerald-200/70'
                : isMissingBasic
                  ? 'hover:bg-rose-100/70'
                  : 'hover:bg-indigo-50/40';
              const stickyHoverBg = isVerified
                ? 'group-hover:bg-emerald-200'
                : isMissingBasic
                  ? 'group-hover:bg-rose-100'
                  : 'group-hover:bg-indigo-50';

              return (
                <tr
                  key={id}
                  className={`${rowBg} ${rowHoverBg} transition-colors group`}
                >
                  {/* 1. Serial Number */}
                  <td
                    style={{ left: '0px' }}
                    className={`sticky z-20 w-[46px] min-w-[46px] max-w-[46px] px-1.5 py-2 text-center font-semibold text-slate-500 border-b border-r border-slate-100 ${rowBg} ${stickyHoverBg} tabular-nums`}
                  >
                    {idx + 1}
                  </td>

                  {/* 2. Employee ID */}
                  <td
                    style={{ left: '46px' }}
                    className={`sticky z-20 w-[104px] min-w-[104px] max-w-[104px] px-2 py-2 font-bold text-indigo-700 border-b border-r border-slate-100 ${rowBg} ${stickyHoverBg} whitespace-nowrap`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate">{row.employeeId || '-'}</span>
                      {status === 'saving' && (
                        <span
                          title="Saving..."
                          className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-600"
                        >
                          <Loader2 size={12} className="animate-spin" />
                        </span>
                      )}
                      {status === 'error' && (
                        <span title="Failed to save" className="text-rose-600">
                          <AlertCircle size={13} />
                        </span>
                      )}
                    </div>
                  </td>

                  {/* 3. Name */}
                  <td
                    style={{ left: '150px' }}
                    className={`sticky z-20 w-[145px] min-w-[145px] max-w-[145px] px-2 py-2 font-bold text-slate-900 border-b border-r border-slate-200 ${rowBg} ${stickyHoverBg} shadow-[4px_0_8px_-2px_rgba(15,23,42,0.10)]`}
                  >
                    <div className="flex flex-col gap-0.5">
                      {row.userId || row.employeeObjectId ? (
                        <Link
                          to={`/employee/${row.userId || row.employeeObjectId}`}
                          className="truncate max-w-[130px] text-slate-900 hover:text-indigo-600 hover:underline transition-colors"
                          title={`View ${row.name || 'employee'} details`}
                        >
                          {row.name || '-'}
                        </Link>
                      ) : (
                        <div className="truncate max-w-[130px]" title={row.name}>
                          {row.name || '-'}
                        </div>
                      )}
                      <span
                        className={`self-start px-1.5 py-0.25 rounded text-[9px] font-bold leading-tight border ${isPermanent
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : empStatus === 'Probation'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-sky-50 text-sky-700 border-sky-200'
                          }`}
                      >
                        {empStatus}
                      </span>
                    </div>
                  </td>

                  {/* 4. Designation */}
                  <td className="px-2 py-2 text-slate-600 border-r border-slate-100 max-w-[135px]">
                    <div className="truncate" title={row.designation || '-'}>
                      {row.designation || '-'}
                    </div>
                  </td>

                  {/* 5. Department */}
                  <td className="px-2 py-2 text-slate-600 border-r border-slate-100 max-w-[125px]">
                    <div className="truncate" title={row.department || '-'}>
                      {row.department || '-'}
                    </div>
                  </td>

                  {/* 6. Date of Joining (DD-MM-YYYY) */}
                  <td className="px-2 py-2 text-center text-slate-700 font-medium border-r border-slate-100 whitespace-nowrap tabular-nums">
                    {formatJoiningDateIST(row.dateOfJoining)}
                  </td>

                  {/* 7. UAN No. (Permanent only, 12 numeric digits) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <UanCell
                      key={`uan-${id}-${revCount}`}
                      row={row}
                      savedUan={saved.uan}
                      disabled={!isPermanent}
                      disabledTitle={`UAN not applicable in ${empStatus} phase (available once Permanent)`}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'UAN No.')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 8. Basic Pay (Editable) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <GrossSalaryCell
                      key={`bp-${id}-${revCount}`}
                      row={row}
                      savedGrossSalary={saved.grossSalary ?? saved.basicPay}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'Gross Salary')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 9. Days of Month */}
                  <td className="px-1.5 py-2 text-center text-slate-700 font-medium border-r border-slate-100 tabular-nums">
                    {row.daysOfMonth}
                  </td>

                  {/* 10. Sunday */}
                  <td className="px-1.5 py-2 text-center text-slate-700 font-medium border-r border-slate-100 tabular-nums">
                    {row.sunday}
                  </td>

                  {/* 11. Working Days */}
                  <td
                    className="px-1.5 py-2 text-center text-slate-700 font-semibold border-r border-slate-100 tabular-nums"
                    title={
                      row.sundayPayDays > 0
                        ? `Sunday/Holiday worked pay: +${row.sundayPayDays} day(s) (+₹${formatRupees(row.sundayWorkPay || 0)})`
                        : undefined
                    }
                  >
                    <div className="flex flex-col items-center gap-0.5">
                      <span>{row.workingDays}</span>
                      {row.sundayPayDays > 0 && (
                        <span className="px-1 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-[9px] font-bold leading-tight whitespace-nowrap">
                          +{row.sundayPayDays}d
                        </span>
                      )}
                    </div>
                  </td>

                  {/* 12. Pay Per Day */}
                  <td className="px-2 py-2 text-right text-slate-700 font-medium border-r border-slate-100 tabular-nums">
                    {formatRupees(row.payPerDay)}
                  </td>

                  {/* 13. Total (Gross Pay) */}
                  <td className="px-2 py-2 text-right font-bold text-slate-900 border-r border-slate-100 tabular-nums">
                    {formatRupees(row.total)}
                  </td>

                  {/* 14. Leaves (Fetched from Approved Leaves + Editable override) */}
                  <td className="px-2 py-1.5 border-r border-slate-100">
                    <LeavesCell
                      key={`lv-${id}-${revCount}`}
                      row={row}
                      payrollSettings={lateSettings}
                      savedLeaves={saved.leaves}
                      savedOverridden={saved.leavesOverridden}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'Leaves')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 15. Half Days (Count - UI only badges) */}
                  <td
                    className="px-3 py-2 text-center text-slate-700 font-medium border-r border-slate-100 tabular-nums"
                    title={(() => {
                      const lateHalf = row.lateCounts?.halfDays ?? 0;
                      const s1 = row.halfDayLeaves?.session1 ?? 0;
                      const s2 = row.halfDayLeaves?.session2 ?? 0;
                      const shiftHalf = row.halfDayLeaves?.total ?? 0;
                      const computedHalf = computeDisplayHalfDays({
                        lateHalfDays: lateHalf,
                        shiftHalfDays: shiftHalf,
                        leavesComputedExact: row.leavesComputedExact ?? row.leavesComputed ?? 0,
                        leavesOverridden: Boolean(row.leavesOverridden),
                      });
                      const extraHalf = row.extraLeaveHalfDays ?? computedHalf.extraLeaveHalfDays;
                      const parts = [`Late Half Day: ${lateHalf}`];
                      if (s1 > 0 || s2 > 0) {
                        parts.push(`Shift Half-Day Leaves: 1st Shift ${s1}, 2nd Shift ${s2}`);
                      }
                      if (extraHalf > 0) {
                        parts.push(`Leave Rule (0.5): ${extraHalf}`);
                      }
                      return parts.join(' · ');
                    })()}
                  >
                    {(() => {
                      const lateHalf = row.lateCounts?.halfDays ?? 0;
                      const s1 = row.halfDayLeaves?.session1 ?? 0;
                      const s2 = row.halfDayLeaves?.session2 ?? 0;
                      const shiftHalf = row.halfDayLeaves?.total ?? 0;
                      const computedHalf = computeDisplayHalfDays({
                        lateHalfDays: lateHalf,
                        shiftHalfDays: shiftHalf,
                        leavesComputedExact: row.leavesComputedExact ?? row.leavesComputed ?? 0,
                        leavesOverridden: Boolean(row.leavesOverridden),
                      });
                      const extraHalf = row.extraLeaveHalfDays ?? computedHalf.extraLeaveHalfDays;
                      const displayedHalfDays = row.totalHalfDays ?? computedHalf.totalHalfDays;
                      const hasBadges = lateHalf > 0 || s1 > 0 || s2 > 0 || extraHalf > 0;
                      return (
                        <div className="flex flex-col items-center gap-0.5">
                          <span>{displayedHalfDays}</span>
                          {hasBadges && (
                            <div className="flex flex-wrap justify-center gap-1 text-[9.5px] font-bold leading-tight">
                              {lateHalf > 0 && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200/80 whitespace-nowrap">
                                  {lateHalf} Late Half Day
                                </span>
                              )}
                              {s1 > 0 && (
                                <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200/80 whitespace-nowrap">
                                  {s1} (1st Shift Leave)
                                </span>
                              )}
                              {s2 > 0 && (
                                <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200/80 whitespace-nowrap">
                                  {s2} (2nd Shift Leave)
                                </span>
                              )}
                              {extraHalf > 0 && (
                                <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200/80 whitespace-nowrap">
                                  {extraHalf} (0.5 Leave)
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </td>

                  {/* 16. Late Marks (Flat late marks only; from Attendance status) */}
                  <td
                    className="px-3 py-2 text-center text-slate-700 font-medium border-r border-slate-100 tabular-nums"
                    title={(() => {
                      const flatDays = row.lateCounts?.flatDays ?? 0;
                      const freeAllowed = lateSettings?.allowedLateMarks ?? 2;
                      const chargeable = Math.max(0, flatDays - freeAllowed);
                      const flatAmt = lateSettings?.lateFlatAmount ?? 300;
                      return flatDays > 0
                        ? `${flatDays} Late − ${freeAllowed} Free = ${chargeable} × ₹${flatAmt}`
                        : '0 Late (from Attendance status)';
                    })()}
                  >
                    {(() => {
                      const flatDays = row.lateCounts?.flatDays ?? 0;
                      const freeAllowed = lateSettings?.allowedLateMarks ?? 2;
                      const chargeable = Math.max(0, flatDays - freeAllowed);
                      return (
                        <div className="flex flex-col items-center gap-0.5">
                          <span>{flatDays}</span>
                          {flatDays > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200/80 text-[9.5px] font-bold leading-tight whitespace-nowrap">
                              {chargeable} Charged
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </td>

                  {/* 17. Deduction: Leave */}
                  <td className="px-2 py-2 text-right font-semibold text-rose-700 border-r border-slate-100 tabular-nums">
                    {formatRupees(row.leaveDeduction)}
                  </td>

                  {/* 18. Deduction: Half Day (Approved Half-Days + Late Half-Days, Editable override) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <OverridableAmountCell
                      key={`hd-${id}-${revCount}`}
                      value={row.halfDayDeduction ?? 0}
                      computedValue={row.halfDayDeductionComputed ?? 0}
                      overridden={Boolean(row.halfDayDeductionOverridden)}
                      savedValue={saved.halfDayDeduction ?? 0}
                      savedOverridden={Boolean(saved.halfDayDeductionOverridden)}
                      patchKey="halfDayDeductionOverride"
                      ariaLabel={`Half Day Deduction for ${row.name}`}
                      tooltip={(() => {
                        const lateHalf = row.lateCounts?.halfDays ?? 0;
                        const appHalf = row.halfDayLeaves?.total ?? 0;
                        const totalHalf = lateHalf + appHalf;
                        return totalHalf > 0
                          ? `${totalHalf} Half Day(s) (${appHalf} Approved + ${lateHalf} Late) = ₹${formatRupees(row.halfDayDeductionComputed ?? 0)}`
                          : '0 Half Days';
                      })()}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'Half Day Deduction')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 18. Deduction: Late Marks (Editable override) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <LateMarksCell
                      key={`lm-${id}-${revCount}`}
                      row={row}
                      lateSettings={lateSettings}
                      savedLateDeduction={saved.lateDeduction}
                      savedOverridden={saved.lateDeductionOverridden}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'Late Marks Deduction')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 19. Deduction: Other (Editable) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <div className="flex flex-col items-end gap-0.5">
                      <EditableAmountCell
                        key={`oth-${id}-${revCount}`}
                        value={row.otherDeduction ?? 0}
                        savedValue={saved.otherDeduction ?? 0}
                        field="otherDeduction"
                        ariaLabel={`Other Deduction for ${row.name}`}
                        locked={isRowLocked}
                        onLockedClick={() => onRequestUnlockRow?.(row, 'Other Deduction')}
                        onPreview={(patch) => onPreviewChange(id, patch)}
                        onCommit={(patch) => onCommitPatch(id, patch)}
                      />
                      {(row.breakDeduction ?? 0) > 0 && (
                        <span
                          title={`Monthly break exceeded 2 hrs by ${row.breakExcessMinutes || 0} min`}
                          className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200/80 text-[9px] font-bold leading-tight whitespace-nowrap"
                        >
                          Break −₹{formatRupees(row.breakDeduction)}
                        </span>
                      )}
                    </div>
                  </td>

                  {/* 19. Net Pay */}
                  <td
                    className={`px-2 py-2 text-right font-extrabold border-r border-slate-100 tabular-nums ${row.netPay < 0
                        ? isVerified
                          ? 'text-rose-700'
                          : 'text-rose-600 bg-rose-50/50'
                        : isVerified
                          ? 'text-emerald-800'
                          : 'text-emerald-700 bg-emerald-50/20'
                      }`}
                  >
                    {formatRupees(row.netPay)}
                  </td>

                  {/* Basic Salary (Permanent only, Editable, informational for payslip) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <EditableAmountCell
                      key={`bsal-${id}-${revCount}`}
                      value={row.basicSalary ?? 0}
                      savedValue={saved.basicSalary ?? 0}
                      field="basicSalary"
                      ariaLabel={`Basic Salary for ${row.name}`}
                      disabled={!isPermanent}
                      disabledTitle={`Not applicable in ${empStatus} phase (Permanent employees only)`}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* DA (Permanent only, Editable, informational for payslip) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <EditableAmountCell
                      key={`da-${id}-${revCount}`}
                      value={row.da ?? 0}
                      savedValue={saved.da ?? 0}
                      field="da"
                      ariaLabel={`DA for ${row.name}`}
                      disabled={!isPermanent}
                      disabledTitle={`Not applicable in ${empStatus} phase (Permanent employees only)`}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* Allowance: HRA (Permanent only, Editable, informational for payslip) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <EditableAmountCell
                      key={`hra-${id}-${revCount}`}
                      value={row.hra ?? 0}
                      savedValue={saved.hra ?? 0}
                      field="hra"
                      ariaLabel={`HRA for ${row.name}`}
                      disabled={!isPermanent}
                      disabledTitle={`Not applicable in ${empStatus} phase (Permanent employees only)`}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* Allowance: Washing Allowance (Permanent only, Editable, informational for payslip) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <EditableAmountCell
                      key={`wash-${id}-${revCount}`}
                      value={row.washingAllowance ?? 0}
                      savedValue={saved.washingAllowance ?? 0}
                      field="washingAllowance"
                      ariaLabel={`Washing Allowance for ${row.name}`}
                      disabled={!isPermanent}
                      disabledTitle={`Not applicable in ${empStatus} phase (Permanent employees only)`}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* Allowance: Other Allowance (Permanent only, Editable, informational for payslip) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <EditableAmountCell
                      key={`oalw-${id}-${revCount}`}
                      value={row.otherAllowance ?? 0}
                      savedValue={saved.otherAllowance ?? 0}
                      field="otherAllowance"
                      ariaLabel={`Other Allowance for ${row.name}`}
                      disabled={!isPermanent}
                      disabledTitle={`Not applicable in ${empStatus} phase (Permanent employees only)`}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 20. Statutory: PF (Permanent only) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <EditableAmountCell
                      key={`pf-${id}-${revCount}`}
                      value={row.pf ?? 0}
                      savedValue={saved.pf ?? 0}
                      field="pf"
                      ariaLabel={`PF for ${row.name}`}
                      disabled={!isPermanent}
                      disabledTitle={`Not applicable in ${empStatus} phase (only Retention applies)`}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'PF')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 21. Statutory: ESIC (Permanent only) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <EditableAmountCell
                      key={`esic-${id}-${revCount}`}
                      value={row.esic ?? 0}
                      savedValue={saved.esic ?? 0}
                      field="esic"
                      ariaLabel={`ESIC for ${row.name}`}
                      disabled={!isPermanent}
                      disabledTitle={`Not applicable in ${empStatus} phase (only Retention applies)`}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'ESIC')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 22. Statutory: PT (Maharashtra PT slabs, Permanent only, Editable override) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <OverridableAmountCell
                      key={`pt-${id}-${revCount}`}
                      value={row.pt ?? 0}
                      computedValue={row.ptComputed ?? 0}
                      overridden={Boolean(row.ptOverridden)}
                      savedValue={saved.pt ?? 0}
                      savedOverridden={Boolean(saved.ptOverridden)}
                      patchKey="ptOverride"
                      ariaLabel={`PT for ${row.name}`}
                      tooltip={`Maharashtra PT (${row.gender || 'Male'}${Number(row.month) === 2 ? ', Feb' : ''}): ₹${formatRupees(row.ptComputed ?? 0)}`}
                      disabled={!isPermanent}
                      disabledTitle={`Not applicable in ${empStatus} phase (only Retention applies)`}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'PT')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 23. Statutory: Total (Permanent only; Auto PF+ESIC+PT, Editable) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <OverridableAmountCell
                      key={`st-${id}-${revCount}`}
                      value={row.statutoryTotal ?? 0}
                      computedValue={row.statutoryTotalComputed ?? ((row.pf ?? 0) + (row.esic ?? 0) + (row.pt ?? 0))}
                      overridden={Boolean(row.statutoryTotalOverridden)}
                      savedValue={saved.statutoryTotal ?? 0}
                      savedOverridden={Boolean(saved.statutoryTotalOverridden)}
                      patchKey="statutoryTotalOverride"
                      ariaLabel={`Statutory Total for ${row.name}`}
                      tooltip={`PF + ESIC + PT = ₹${formatRupees(row.statutoryTotalComputed ?? ((row.pf ?? 0) + (row.esic ?? 0) + (row.pt ?? 0)))}`}
                      disabled={!isPermanent}
                      disabledTitle={`Not applicable in ${empStatus} phase (only Retention applies)`}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'Statutory Total')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 24. Final Pay (Net Pay - Statutory Total) */}
                  <td
                    className={`px-2 py-2 text-right font-bold border-r border-slate-100 tabular-nums ${(row.finalPay ?? 0) < 0
                        ? isVerified
                          ? 'text-rose-700'
                          : 'text-rose-600 bg-rose-50/50'
                        : isVerified
                          ? 'text-indigo-900'
                          : 'text-indigo-800 bg-indigo-50/20'
                      }`}
                  >
                    {formatRupees(row.finalPay ?? 0)}
                  </td>

                  {/* 25. Retention (Training / Probation only: 5% of Basic Pay, Editable) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <OverridableAmountCell
                      key={`ret-${id}-${revCount}`}
                      value={row.retention ?? 0}
                      computedValue={row.retentionComputed ?? 0}
                      overridden={Boolean(row.retentionOverridden)}
                      savedValue={saved.retention ?? 0}
                      savedOverridden={Boolean(saved.retentionOverridden)}
                      patchKey="retentionOverride"
                      ariaLabel={`Retention for ${row.name}`}
                      tooltip={`${Number(lateSettings?.retentionPercentage ?? 10)}% of Basic Pay = ₹${formatRupees(row.retentionComputed ?? 0)} (${empStatus})`}
                      disabled={isPermanent}
                      disabledTitle="Not applicable for Permanent employees (only PF, ESIC, PT apply)"
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'Retention')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 26. Advance (Editable) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <EditableAmountCell
                      key={`adv-${id}-${revCount}`}
                      value={row.advance ?? 0}
                      savedValue={saved.advance ?? 0}
                      field="advance"
                      ariaLabel={`Advance for ${row.name}`}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'Advance')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 27a. Loan: EMI (Editable) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <EditableAmountCell
                      key={`loan-${id}-${revCount}`}
                      value={row.loan ?? 0}
                      savedValue={saved.loan ?? 0}
                      field="loan"
                      ariaLabel={`Loan EMI for ${row.name}`}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'Loan')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 27b. Loan: Deferment */}
                  <td
                    title={
                      row.loanDeferredThisMonth
                        ? 'EMI deferred for this month (₹500 charge applies next month)'
                        : (row.loanDeferment ?? 0) > 0
                        ? 'Deferment charge from previous deferred month'
                        : 'No loan deferment'
                    }
                    className="px-2 py-2 text-right font-semibold border-r border-slate-100 tabular-nums text-amber-900"
                  >
                    <div className="flex flex-col items-end gap-0.5">
                      <span>{formatRupees(row.loanDeferment ?? 0)}</span>
                      {row.loanDeferredThisMonth && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 text-[9.5px] font-bold leading-tight whitespace-nowrap">
                          Deferred
                        </span>
                      )}
                    </div>
                  </td>

                  {/* 27c. Incentive (Editable, Added to Bank Pay) */}
                  <td className="px-1.5 py-1.5 border-r border-slate-100">
                    <EditableAmountCell
                      key={`incentive-${id}-${revCount}`}
                      value={row.incentive ?? 0}
                      savedValue={saved.incentive ?? 0}
                      field="incentive"
                      ariaLabel={`Incentive for ${row.name}`}
                      locked={isRowLocked}
                      onLockedClick={() => onRequestUnlockRow?.(row, 'Incentive')}
                      onPreview={(patch) => onPreviewChange(id, patch)}
                      onCommit={(patch) => onCommitPatch(id, patch)}
                    />
                  </td>

                  {/* 28. Bank Pay (Final Pay - Retention - Advance - Loan + Incentive) */}
                  <td
                    className={`px-2 py-2 text-right font-extrabold border-r border-slate-100 tabular-nums ${(row.bankPay ?? 0) < 0
                        ? isVerified
                          ? 'text-rose-700'
                          : 'text-rose-600 bg-rose-50/50'
                        : isVerified
                          ? 'text-emerald-900'
                          : 'text-emerald-800 bg-emerald-50/30'
                      }`}
                  >
                    {formatRupees(row.bankPay ?? 0)}
                  </td>

                  {/* 28a. Hold / Release Pay */}
                  <td className="px-2 py-1.5 text-center border-r border-slate-100">
                    <button
                      type="button"
                      onClick={() => {
                        if (isRowLocked) {
                          onRequestUnlockRow?.(row, 'Hold / Release Pay');
                          return;
                        }
                        const nextHold = !row.salaryOnHold;
                        onPreviewChange(id, { salaryOnHold: nextHold });
                        onCommitPatch(id, { salaryOnHold: nextHold });
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer transition-all whitespace-nowrap ${
                        row.salaryOnHold
                          ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                      }`}
                      title={row.salaryOnHold ? 'Click to Release salary' : 'Click to put salary On Hold'}
                    >
                      {row.salaryOnHold ? 'On Hold' : 'Release'}
                    </button>
                  </td>

                  {/* 28b. Salary Slab (Editable) */}
                  <td className="px-1.5 py-1.5 text-center border-r border-slate-100">
                    <select
                      value={row.salarySlab || ''}
                      aria-label={`Salary slab for ${row.name}`}
                      onChange={(e) => {
                        if (isRowLocked) {
                          onRequestUnlockRow?.(row, 'Slab');
                          return;
                        }
                        const nextSlab = e.target.value;
                        onPreviewChange(id, { salarySlab: nextSlab });
                        onCommitPatch(id, { salarySlab: nextSlab });
                      }}
                      className="w-full px-1.5 py-1 rounded-lg border border-slate-200 bg-white text-[11px] font-bold text-slate-800 outline-none focus:border-indigo-500 cursor-pointer"
                    >
                      <option value="">Select Slab</option>
                      <option value="7-10">7-10 (TL/Mgr)</option>
                      <option value="11-13">11-13 (Perm/Jr/Sr)</option>
                      <option value="14-16">14-16 (Trainee/Prob/NP)</option>
                    </select>
                  </td>

                  {/* 28c. Bank Details (Fetched from Employee Master) */}
                  <td className="px-2 py-1.5 text-left border-r border-slate-100 text-[10.5px] leading-snug text-slate-700">
                    {(() => {
                      const isPerm = String(row.employmentStatus || '').trim().toLowerCase() === 'permanent';
                      const sal = row.bankDetails?.salary || {};
                      const per = row.bankDetails?.personal || {};
                      const hasSal = Boolean(sal.accountNumber || sal.bankName);
                      const hasPer = Boolean(per.accountNumber || per.bankName);
                      const active = isPerm && hasSal
                        ? { tag: 'Salary', ...sal }
                        : hasPer
                          ? { tag: 'Personal', ...per }
                          : null;
                      if (!active) {
                        return <span className="text-slate-400 font-medium">Not Added</span>;
                      }
                      return (
                        <div className="min-w-[175px]">
                          <div className="flex items-center gap-1.5">
                            <span className={`px-1.5 py-0.2 rounded text-[9px] font-extrabold ${
                              active.tag === 'Salary'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-slate-100 text-slate-700'
                            }`}>
                              {active.tag}
                            </span>
                            <span className="font-bold text-slate-900 truncate">{active.bankName || '-'}</span>
                          </div>
                          <div className="text-[10px] font-semibold text-slate-600 tabular-nums mt-0.5">
                            A/C: {active.accountNumber || '-'} • {active.ifscCode || '-'}
                          </div>
                        </div>
                      );
                    })()}
                  </td>

                  {/* 29. Verification Status Select */}
                  <td className="px-2 py-1.5 text-center border-r border-slate-100">
                    <div className="flex flex-col items-center gap-1">
                      <select
                        value={row.verified ? 'verified' : 'needs_review'}
                        aria-label={`Verification status for ${row.name}`}
                        onChange={(e) => {
                          const nextVerified = e.target.value === 'verified';
                          if (isRowLocked) {
                            onRequestUnlockRow?.(row, 'Status', { pendingVerified: nextVerified });
                            return;
                          }
                          onPreviewChange(id, { verified: nextVerified });
                          onCommitPatch(id, { verified: nextVerified });
                        }}
                        className={`w-full px-2 py-1.5 text-[11px] font-bold rounded-lg border outline-none cursor-pointer transition-all ${row.verified
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-400/30'
                            : 'bg-amber-50 text-amber-800 border-amber-300 focus:border-amber-500 focus:ring-2 focus:ring-amber-400/30'
                          }`}
                      >
                        <option value="needs_review">• Needs review</option>
                        <option value="verified">✓ Verified</option>
                      </select>
                      {isRowLocked && (
                        <button
                          type="button"
                          onClick={() => onRequestUnlockRow?.(row, 'Salary fields')}
                          title="Salary is locked for previous month — click to confirm unlock"
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-100 hover:bg-amber-100 text-emerald-800 hover:text-amber-900 border border-emerald-300 hover:border-amber-300 text-[9.5px] font-bold leading-tight whitespace-nowrap cursor-pointer transition-colors"
                        >
                          <Lock size={9} />
                          Locked
                        </button>
                      )}
                      {isRowUnlocked && (
                        <button
                          type="button"
                          onClick={() => onRelockRow?.(id)}
                          title="Unlocked for editing — click to lock again"
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 hover:bg-emerald-100 text-amber-900 hover:text-emerald-800 border border-amber-300 hover:border-emerald-300 text-[9.5px] font-bold leading-tight whitespace-nowrap cursor-pointer transition-colors"
                        >
                          <Unlock size={9} />
                          Unlocked · Lock
                        </button>
                      )}
                      {isMissingBasic && !row.verified && (
                        <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 border border-rose-200 text-[9.5px] font-bold leading-tight whitespace-nowrap">
                          ! Basic Pay missing
                        </span>
                      )}
                    </div>
                  </td>

                  {/* 30. Generate Payslip (checkbox + button enabled once Accounts marks Paid) */}
                  <td className="px-2 py-1.5 text-center">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={row.accountsPaid ? selectedSet.has(id) : false}
                        disabled={!row.accountsPaid}
                        onChange={() => onTogglePayslipSelect?.(id)}
                        title={
                          row.accountsPaid
                            ? `Select ${row.name} for bulk payslip`
                            : 'Enabled after Accounts marks this salary as Paid'
                        }
                        aria-label={`Select ${row.name} for bulk payslip`}
                        className="w-3.5 h-3.5 shrink-0 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                      />
                      {!row.accountsPaid ? (
                        <button
                          type="button"
                          disabled
                          title="Enabled after Accounts marks this salary as Paid"
                          className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold bg-slate-100 text-slate-400 border border-slate-200/80 cursor-not-allowed whitespace-nowrap"
                        >
                          <FileText size={12} />
                          Pending Paid
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onGeneratePayslip?.(row)}
                          disabled={generatingPayslipId === id}
                          className={`flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-bold border transition-all cursor-pointer whitespace-nowrap disabled:opacity-60 ${
                            row.payslipGenerated
                              ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-300'
                              : 'bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-600 shadow-xs'
                          }`}
                        >
                          {generatingPayslipId === id ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : row.payslipGenerated ? (
                            <CheckCircle2 size={12} className="text-emerald-600" />
                          ) : (
                            <FileText size={12} />
                          )}
                          {row.payslipGenerated ? 'View Payslip' : 'Generate Payslip'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>

          {/* Totals Footer Row */}
          <tfoot className="sticky bottom-0 z-30 bg-slate-100 font-extrabold text-slate-900 [&_td]:border-t-2 [&_td]:border-slate-300">
            <tr>
              <td
                colSpan={3}
                style={{ left: '0px' }}
                className="sticky z-40 px-2 py-2.5 text-left bg-slate-100 border-r border-slate-200 shadow-[4px_0_8px_-2px_rgba(15,23,42,0.12)]"
              >
                Total ({rows.length} {rows.length === 1 ? 'employee' : 'employees'})
              </td>
              <td className="px-2 py-2.5 border-r border-slate-200" />
              <td className="px-2 py-2.5 border-r border-slate-200" />
              <td className="px-2 py-2.5 border-r border-slate-200" />
              <td className="px-2 py-2.5 border-r border-slate-200" />
              {/* 8. Basic Pay Sum */}
              <td className="px-2 py-2.5 text-right border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.grossSalary ?? totals.basicPay)}
              </td>
              <td className="px-1.5 py-2.5 border-r border-slate-200" />
              <td className="px-1.5 py-2.5 border-r border-slate-200" />
              <td className="px-1.5 py-2.5 border-r border-slate-200" />
              <td className="px-2 py-2.5 border-r border-slate-200" />
              {/* 13. Total Sum */}
              <td className="px-2 py-2.5 text-right border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.total)}
              </td>
              <td className="px-2 py-2.5 border-r border-slate-200" />
              <td className="px-2 py-2.5 border-r border-slate-200" />
              <td className="px-2 py-2.5 border-r border-slate-200" />
              {/* 17. Leave Deduction Sum */}
              <td className="px-2 py-2.5 text-right text-rose-700 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.leaveDeduction)}
              </td>
              {/* 18. Half Day Deduction Sum */}
              <td className="px-2 py-2.5 text-right text-rose-700 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.halfDayDeduction)}
              </td>
              {/* 18. Late Deduction Sum */}
              <td className="px-2 py-2.5 text-right text-rose-700 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.lateDeduction)}
              </td>
              {/* 19. Other Deduction Sum */}
              <td className="px-2 py-2.5 text-right text-rose-700 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.otherDeduction)}
              </td>
              {/* 19. Net Pay Sum */}
              <td
                className={`px-2 py-2.5 text-right border-r border-slate-200 tabular-nums ${totals.netPay < 0 ? 'text-rose-600' : 'text-emerald-800'
                  }`}
              >
                ₹{formatRupees(totals.netPay)}
              </td>
              {/* Basic Salary Sum */}
              <td className="px-2 py-2.5 text-right text-violet-950 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.basicSalary)}
              </td>
              {/* DA Sum */}
              <td className="px-2 py-2.5 text-right text-violet-950 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.da)}
              </td>
              {/* HRA Sum */}
              <td className="px-2 py-2.5 text-right text-violet-900 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.hra)}
              </td>
              {/* Washing Allowance Sum */}
              <td className="px-2 py-2.5 text-right text-violet-900 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.washingAllowance)}
              </td>
              {/* Other Allowance Sum */}
              <td className="px-2 py-2.5 text-right text-violet-900 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.otherAllowance)}
              </td>
              {/* 20. PF Sum */}
              <td className="px-2 py-2.5 text-right text-sky-900 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.pf)}
              </td>
              {/* 21. ESIC Sum */}
              <td className="px-2 py-2.5 text-right text-sky-900 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.esic)}
              </td>
              {/* 22. PT Sum */}
              <td className="px-2 py-2.5 text-right text-sky-900 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.pt)}
              </td>
              {/* 23. Statutory Total Sum */}
              <td className="px-2 py-2.5 text-right text-sky-950 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.statutoryTotal)}
              </td>
              {/* 24. Final Pay Sum */}
              <td
                className={`px-2 py-2.5 text-right border-r border-slate-200 tabular-nums ${totals.finalPay < 0 ? 'text-rose-600' : 'text-indigo-900'
                  }`}
              >
                ₹{formatRupees(totals.finalPay)}
              </td>
              {/* 25. Retention Sum */}
              <td className="px-2 py-2.5 text-right border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.retention)}
              </td>
              {/* 26. Advance Sum */}
              <td className="px-2 py-2.5 text-right border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.advance)}
              </td>
              {/* 27a. Loan EMI Sum */}
              <td className="px-2 py-2.5 text-right border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.loan)}
              </td>
              {/* 27b. Loan Deferment Sum */}
              <td className="px-2 py-2.5 text-right text-amber-900 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.loanDeferment)}
              </td>
              {/* 27c. Incentive Sum */}
              <td className="px-2 py-2.5 text-right text-emerald-800 border-r border-slate-200 tabular-nums">
                ₹{formatRupees(totals.incentive)}
              </td>
              {/* 28. Bank Pay Sum */}
              <td
                className={`px-2 py-2.5 text-right border-r border-slate-200 tabular-nums ${totals.bankPay < 0 ? 'text-rose-600' : 'text-emerald-900'
                  }`}
              >
                ₹{formatRupees(totals.bankPay)}
              </td>
              {/* 28a. Hold/Release Placeholder */}
              <td className="px-2 py-2.5 text-center text-[10px] font-bold text-slate-400 border-r border-slate-200">
                {rows.filter((r) => Boolean(r.salaryOnHold)).length} Hold
              </td>
              {/* 28b. Slab Placeholder */}
              <td className="px-2 py-2.5 text-center text-slate-400 border-r border-slate-200">—</td>
              {/* 28c. Bank Details Placeholder */}
              <td className="px-2 py-2.5 text-left text-slate-400 border-r border-slate-200">—</td>
              {/* 29. Verified Progress */}
              <td
                className={`px-2 py-2.5 text-center text-xs font-bold border-r border-slate-200 tabular-nums ${
                  allDisplayedVerified ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {verifiedCount}/{rows.length}
              </td>
              {/* 30. Payslip Generated Progress */}
              <td className="px-2 py-2.5 text-center text-xs font-bold text-indigo-700 tabular-nums">
                {payslipGeneratedCount}/{rows.length}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
};

export default PayrollTable;
