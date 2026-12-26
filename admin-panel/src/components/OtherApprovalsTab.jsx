import {
  Calendar,
  CheckCircle2,
  Clock,
  Coffee,
  CornerUpLeft,
  ExternalLink,
  Eye,
  Loader2,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldAlert,
  User,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../api/axios';
import { getViewableProofUrl } from '../utils/proofUrl';

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const fmtDate = (d) => {
  if (!d) return '—';
  const x = new Date(d);
  if (isNaN(x.getTime())) return '—';
  return x.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

const fmtDateTime = (d) => {
  if (!d) return '—';
  const x = new Date(d);
  if (isNaN(x.getTime())) return '—';
  return `${x.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}, ${x.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}`;
};

const fmtTime = (d) => {
  if (!d) return '—';
  const x = new Date(d);
  if (isNaN(x.getTime())) return '—';
  return x.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
};

const CATEGORY_STYLE = {
  BREAK: {
    label: 'Break Approval',
    badge: 'bg-amber-50 text-amber-800 border-amber-200',
    Icon: Coffee,
  },
  EARLY_PUNCH_OUT: {
    label: 'Early Leaving',
    badge: 'bg-rose-50 text-rose-800 border-rose-200',
    Icon: Clock,
  },
  HOLIDAY_WORK: {
    label: 'Sunday / Holiday Work',
    badge: 'bg-violet-50 text-violet-800 border-violet-200',
    Icon: Calendar,
  },
  TL_PETTY_CASH_ADVANCE: {
    label: 'TL Petty Cash Advance',
    badge: 'bg-sky-50 text-sky-800 border-sky-200',
    Icon: Wallet,
  },
  TL_PETTY_CASH_RETURN: {
    label: 'TL Petty Cash Return',
    badge: 'bg-teal-50 text-teal-800 border-teal-200',
    Icon: CornerUpLeft,
  },
  OUTSTATION_REQUEST: {
    label: 'Outstation Request',
    badge: 'bg-purple-50 text-purple-800 border-purple-200',
    Icon: Navigation,
  },
};

const STATUS_BADGE = {
  PENDING: 'bg-amber-50 text-amber-700 border-amber-200',
  AWAITING_EMPLOYEE_ACCEPTANCE: 'bg-sky-50 text-sky-700 border-sky-200',
  FULFILLED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  PROCESSED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  APPROVED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  COMPLETED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  REJECTED: 'bg-rose-50 text-rose-700 border-rose-200',
};

const OtherApprovalsTab = ({
  selectedCompanyId,
  canAction = false,
  isHRAdmin = false,
  externalSearch = '',
  onPendingCountChange,
}) => {
  const [statusTab, setStatusTab] = useState('PENDING'); // 'PENDING' | 'DECIDED' | 'ALL'
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [items, setItems] = useState([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [countsByCategory, setCountsByCategory] = useState({});
  const [serverCanAction, setServerCanAction] = useState(canAction);
  const [loading, setLoading] = useState(true);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef(null);

  // Decision modal state: { mode: 'APPROVE' | 'REJECT', item }
  const [decisionModal, setDecisionModal] = useState(null);
  const [remarks, setRemarks] = useState('');
  const [payType, setPayType] = useState('HALF_DAY');
  const [amountInput, setAmountInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const effectiveCanAction = Boolean(canAction && serverCanAction);

  const loadApprovals = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    if (loadAbortRef.current) {
      loadAbortRef.current.abort();
    }
    const controller = new AbortController();
    loadAbortRef.current = controller;
    try {
      setLoading(true);
      const reqConfig = {
        params: {
          status: statusTab,
          category: 'ALL',
          ...(selectedCompanyId ? { companyId: selectedCompanyId } : {}),
        },
        ...(selectedCompanyId ? { headers: { 'x-company-id': selectedCompanyId } } : {}),
        signal: controller.signal,
      };
      const res = await api.get('/attendance/other-approvals/admin', reqConfig);
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      const data = Array.isArray(res.data?.data) ? res.data.data : [];
      const pCount = typeof res.data?.pendingCount === 'number' ? res.data.pendingCount : 0;
      setItems(data);
      setPendingCount(pCount);
      setCountsByCategory(res.data?.countsByCategory || {});
      if (typeof res.data?.canAction === 'boolean') {
        setServerCanAction(res.data.canAction);
      }
      if (typeof onPendingCountChange === 'function') {
        onPendingCountChange(pCount);
      }
    } catch (err) {
      if (err?.code === 'ERR_CANCELED' || controller.signal.aborted || seq !== loadSeqRef.current) return;
      toast.error(err?.response?.data?.message || 'Failed to load Other Approvals');
    } finally {
      if (seq === loadSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [selectedCompanyId, statusTab, onPendingCountChange]);

  useEffect(() => {
    loadApprovals();
    return () => {
      if (loadAbortRef.current) {
        loadAbortRef.current.abort();
      }
    };
  }, [loadApprovals]);

  // Build category pills dynamically so future approval types automatically appear
  const categoryOptions = useMemo(() => {
    const base = [
      { id: 'ALL', label: 'All Types' },
      { id: 'BREAK', label: 'Break' },
      { id: 'EARLY_PUNCH_OUT', label: 'Early Leaving' },
      { id: 'HOLIDAY_WORK', label: 'Sunday / Holiday Work' },
      { id: 'TL_PETTY_CASH_ADVANCE', label: 'TL Petty Cash Advance' },
      { id: 'TL_PETTY_CASH_RETURN', label: 'TL Petty Cash Return' },
      { id: 'OUTSTATION_REQUEST', label: 'Outstation Request' },
    ];
    const known = new Set(base.map((b) => b.id));
    for (const it of items) {
      if (it.category && !known.has(it.category)) {
        known.add(it.category);
        base.push({ id: it.category, label: it.categoryLabel || it.category });
      }
    }
    return base;
  }, [items]);

  const visibleItems = useMemo(() => {
    const q = String(externalSearch || '').trim().toLowerCase();
    return items.filter((item) => {
      if (categoryFilter !== 'ALL' && item.category !== categoryFilter) return false;
      if (!q) return true;
      const hay = [
        item.employee?.name,
        item.employee?.employeeIdCode,
        item.employee?.department,
        item.employee?.designation,
        item.approverName,
        item.categoryLabel,
        item.reason,
        item.remarks,
        item.companyName,
        item.meta?.customerName,
        item.meta?.gpsAddress,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, categoryFilter, externalSearch]);

  const openDecision = (mode, item) => {
    if (!effectiveCanAction) return;
    setDecisionModal({ mode, item });
    setRemarks('');
    setPayType(item?.meta?.requestedPayType === 'FULL_DAY' ? 'FULL_DAY' : 'HALF_DAY');
    setAmountInput(item?.meta?.requestedAmount ? String(item.meta.requestedAmount) : '');
  };

  const handleSubmitDecision = async () => {
    if (!decisionModal || !effectiveCanAction) return;
    const { mode, item } = decisionModal;
    const cleanRemarks = remarks.trim();

    const remarksRequired =
      item.category === 'EARLY_PUNCH_OUT' ||
      item.category === 'HOLIDAY_WORK' ||
      item.category === 'TL_PETTY_CASH_ADVANCE' ||
      item.category === 'TL_PETTY_CASH_RETURN' ||
      (item.category === 'BREAK' && mode === 'REJECT') ||
      (item.category === 'OUTSTATION_REQUEST' && mode === 'REJECT');

    if (remarksRequired && cleanRemarks.length < 3) {
      toast.error(
        mode === 'APPROVE'
          ? 'Please enter an approval remark (at least 3 characters).'
          : 'Please enter a rejection reason (at least 3 characters).'
      );
      return;
    }

    const isPettyCashCategory =
      item.category === 'TL_PETTY_CASH_ADVANCE' || item.category === 'TL_PETTY_CASH_RETURN';
    let parsedAmt = null;
    if (isPettyCashCategory && mode === 'APPROVE') {
      parsedAmt = Number(amountInput);
      if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
        toast.error('Please enter a valid amount greater than 0.');
        return;
      }
    }

    try {
      setSubmitting(true);
      const targetCompanyHeader = item.companyId || (selectedCompanyId && selectedCompanyId !== 'ALL' ? selectedCompanyId : '');
      const reqConfig = targetCompanyHeader
        ? { headers: { 'x-company-id': targetCompanyHeader } }
        : {};

      if (item.category === 'EARLY_PUNCH_OUT') {
        await api.post(
          `/attendance/early-punchout-approvals/${item.attendanceId}/decide`,
          { action: mode, remarks: cleanRemarks },
          reqConfig
        );
      } else if (item.category === 'HOLIDAY_WORK') {
        await api.post(
          `/attendance/holiday-work-approvals/${item.attendanceId}/decide`,
          { action: mode, remarks: cleanRemarks, ...(mode === 'APPROVE' ? { payType } : {}) },
          reqConfig
        );
      } else if (item.category === 'BREAK') {
        await api.post(
          `/attendance/break-approvals/${item.attendanceId}/${item.breakId}/decide`,
          { action: mode, remarks: cleanRemarks },
          reqConfig
        );
      } else if (item.category === 'TL_PETTY_CASH_ADVANCE') {
        if (mode === 'APPROVE') {
          await api.post(
            `/expense/petty-cash/team-lead/requests/${item.requestId}/submit`,
            { amount: parsedAmt, remarks: cleanRemarks, proofs: [] },
            reqConfig
          );
        } else {
          await api.post(
            `/expense/petty-cash/team-lead/requests/${item.requestId}/reject`,
            { remarks: cleanRemarks },
            reqConfig
          );
        }
      } else if (item.category === 'TL_PETTY_CASH_RETURN') {
        if (mode === 'APPROVE') {
          await api.post(
            `/expense/petty-cash/team-lead/return-requests/${item.requestId}/approve`,
            { approvedAmount: parsedAmt, remarks: cleanRemarks },
            reqConfig
          );
        } else {
          await api.post(
            `/expense/petty-cash/team-lead/return-requests/${item.requestId}/reject`,
            { remarks: cleanRemarks },
            reqConfig
          );
        }
      } else if (item.category === 'OUTSTATION_REQUEST') {
        if (mode === 'APPROVE') {
          await api.post(
            `/expense/outstation-requests/${item.requestId}/approve`,
            { remarks: cleanRemarks },
            reqConfig
          );
        } else {
          await api.post(
            `/expense/outstation-requests/${item.requestId}/reject`,
            { remarks: cleanRemarks },
            reqConfig
          );
        }
      } else {
        toast.error('Unsupported approval category');
        return;
      }

      toast.success(
        mode === 'APPROVE'
          ? `${item.categoryLabel} approved successfully`
          : `${item.categoryLabel} rejected successfully`
      );
      setDecisionModal(null);
      setRemarks('');
      await loadApprovals();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Action failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* HR Admin View-Only Notice */}
      {!effectiveCanAction && (
        <div className="bg-sky-50 border border-sky-200 rounded-2xl px-5 py-3.5 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-sky-100 text-sky-700 flex items-center justify-center shrink-0">
            <Eye size={18} />
          </div>
          <div className="text-xs font-bold text-sky-900">
            {isHRAdmin ? 'HR Admin — View-Only Mode:' : 'View-Only Mode:'}{' '}
            <span className="font-semibold text-sky-800">
              You can view all Reporting Manager &amp; Department VP approvals (Break, Early Leaving, Sunday/Holiday Work, etc.). Only Super Admin and Company Admin can approve or reject requests from this tab.
            </span>
          </div>
        </div>
      )}

      {/* Status Sub-Tabs + Category Filter Bar */}
      <div className="bg-white rounded-3xl border border-slate-200/80 p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {[
              { id: 'PENDING', label: `Pending (${pendingCount})` },
              { id: 'DECIDED', label: 'Decided / History' },
              { id: 'ALL', label: 'All' },
            ].map((st) => (
              <button
                key={st.id}
                onClick={() => setStatusTab(st.id)}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  statusTab === st.id
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>

          <button
            onClick={loadApprovals}
            disabled={loading}
            className="px-3.5 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs font-bold text-slate-600 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
          {categoryOptions.map((cat) => {
            const cnt = statusTab === 'PENDING' ? countsByCategory[cat.id] : null;
            const active = categoryFilter === cat.id;
            return (
              <button
                key={cat.id}
                onClick={() => setCategoryFilter(cat.id)}
                className={`px-3.5 py-1.5 rounded-xl text-[11px] font-bold border transition-all cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {cat.label}
                {typeof cnt === 'number' && cnt > 0 ? ` (${cnt})` : ''}
              </button>
            );
          })}
        </div>
      </div>

      {/* List */}
      {loading ? (
        <div className="bg-white rounded-3xl p-16 text-center border border-slate-200 shadow-sm flex flex-col items-center justify-center gap-3">
          <Loader2 size={32} className="animate-spin text-indigo-600" />
          <p className="text-sm font-bold text-slate-500">Loading other approvals...</p>
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="bg-white rounded-3xl p-16 text-center border border-slate-200 shadow-sm flex flex-col items-center justify-center gap-3">
          <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 size={32} />
          </div>
          <h3 className="text-lg font-bold text-slate-900 m-0">No Other Approvals Found</h3>
          <p className="text-xs font-medium text-slate-400 max-w-sm">
            {statusTab === 'PENDING'
              ? 'There are currently no pending Reporting Manager / Department VP approval requests.'
              : 'No approval records match your current filter.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {visibleItems.map((item) => {
            const catMeta = CATEGORY_STYLE[item.category] || {
              label: item.categoryLabel || item.category,
              badge: 'bg-indigo-50 text-indigo-800 border-indigo-200',
              Icon: ShieldAlert,
            };
            const CatIcon = catMeta.Icon;
            const statusCls = STATUS_BADGE[item.status] || 'bg-slate-100 text-slate-700 border-slate-200';

            return (
              <div
                key={item.id}
                className="bg-white rounded-3xl border border-slate-200/80 p-5 shadow-sm hover:shadow-md transition-all"
              >
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  {/* Left Details */}
                  <div className="space-y-3 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-extrabold border ${catMeta.badge}`}>
                        <CatIcon size={13} />
                        {item.categoryLabel || catMeta.label}
                      </span>
                      <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-[10px] font-extrabold border ${statusCls}`}>
                        {item.status}
                      </span>
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700">
                        <User size={11} />
                        {item.routedToRole}: {item.approverName || 'Unassigned'}
                      </span>
                      {item.companyName && selectedCompanyId === 'ALL' && (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700">
                          {item.companyName}
                        </span>
                      )}
                    </div>

                    <div>
                      <h4 className="text-base font-extrabold text-slate-900">
                        {item.employee?.name || 'Unknown Employee'}
                        {item.employee?.employeeIdCode ? (
                          <span className="text-xs font-bold text-slate-400 ml-2">
                            ({item.employee.employeeIdCode})
                          </span>
                        ) : null}
                      </h4>
                      <p className="text-xs font-semibold text-slate-500 mt-0.5">
                        {[item.employee?.designation, item.employee?.department].filter(Boolean).join(' · ') || 'Employee'}
                      </p>
                    </div>

                    {/* Metadata Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 rounded-2xl p-3 border border-slate-100">
                      <div>
                        <p className="text-[10px] font-bold text-slate-400">Date</p>
                        <p className="text-xs font-extrabold text-slate-800 mt-0.5">{fmtDate(item.date)}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-bold text-slate-400">Requested At</p>
                        <p className="text-xs font-extrabold text-slate-800 mt-0.5">{fmtDateTime(item.requestedAt)}</p>
                      </div>

                      {item.category === 'EARLY_PUNCH_OUT' && (
                        <>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400">Punch In → Out</p>
                            <p className="text-xs font-extrabold text-slate-800 mt-0.5">
                              {fmtTime(item.meta?.punchInTime)} → {fmtTime(item.meta?.punchOutTime)}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400">Shift End</p>
                            <p className="text-xs font-extrabold text-rose-700 mt-0.5">
                              {fmtTime(item.meta?.shiftEndTime)}
                            </p>
                          </div>
                        </>
                      )}

                      {item.category === 'HOLIDAY_WORK' && (
                        <>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400">Punch In → Out</p>
                            <p className="text-xs font-extrabold text-slate-800 mt-0.5">
                              {fmtTime(item.meta?.punchInTime)} → {fmtTime(item.meta?.punchOutTime)}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400">Requested Pay</p>
                            <p className="text-xs font-extrabold text-violet-700 mt-0.5">
                              {item.meta?.requestedPayType === 'FULL_DAY' ? 'Full-Day Pay (1.0)' : 'Half-Day Pay (0.5)'}
                              {item.status === 'APPROVED' && item.meta?.approvedPayType
                                ? ` • Approved: ${item.meta.approvedPayType === 'FULL_DAY' ? 'Full-Day' : 'Half-Day'}`
                                : ''}
                            </p>
                          </div>
                        </>
                      )}

                      {item.category === 'BREAK' && (
                        <>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400">Break Window</p>
                            <p className="text-xs font-extrabold text-slate-800 mt-0.5">
                              {fmtTime(item.meta?.startTime)} → {item.meta?.endTime ? fmtTime(item.meta.endTime) : 'Running'}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400">Duration</p>
                            <p className="text-xs font-extrabold text-amber-700 mt-0.5">
                              {item.meta?.duration ? `${item.meta.duration} mins` : 'Active / Pending'}
                            </p>
                          </div>
                        </>
                      )}

                      {(item.category === 'TL_PETTY_CASH_ADVANCE' || item.category === 'TL_PETTY_CASH_RETURN') && (
                        <>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400">Requested Amount</p>
                            <p className="text-xs font-extrabold text-slate-900 mt-0.5">
                              {inr(item.meta?.requestedAmount)}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400">
                              {item.category === 'TL_PETTY_CASH_ADVANCE' ? 'Approved / Sent' : 'Accepted Return'}
                            </p>
                            <p className="text-xs font-extrabold text-emerald-700 mt-0.5">
                              {item.meta?.approvedAmount != null ? inr(item.meta.approvedAmount) : 'Pending'}
                            </p>
                          </div>
                        </>
                      )}

                      {item.category === 'OUTSTATION_REQUEST' && (
                        <>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400">Distance from Workplace</p>
                            <p className="text-xs font-extrabold text-purple-700 mt-0.5">
                              {item.meta?.distanceKm != null ? `${Number(item.meta.distanceKm).toFixed(1)} km` : '—'}
                              <span className="text-[10px] text-slate-400 font-semibold ml-1">
                                (Rule ≥ {item.meta?.thresholdKmUsed ?? 50} km)
                              </span>
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400">Customer Name</p>
                            <p className="text-xs font-extrabold text-slate-900 mt-0.5">
                              {item.meta?.customerName || '—'}
                            </p>
                          </div>
                          {item.meta?.gpsAddress && (
                            <div className="col-span-2">
                              <p className="text-[10px] font-bold text-slate-400">Detected GPS Location</p>
                              <p className="text-xs font-semibold text-slate-700 mt-0.5 flex items-center gap-1">
                                <MapPin size={12} className="text-purple-600 shrink-0" />
                                <span>{item.meta.gpsAddress}</span>
                              </p>
                            </div>
                          )}
                        </>
                      )}
                    </div>

                    {((Array.isArray(item.meta?.attachments) && item.meta.attachments.length > 0) ||
                      (Array.isArray(item.meta?.proofs) && item.meta.proofs.length > 0)) && (
                      <div className="flex flex-wrap items-center gap-2">
                        {(item.meta?.attachments || item.meta?.proofs || []).map((att, idx) => {
                          const rawUrl = typeof att === 'string' ? att : (att?.url || att?.uri || '');
                          const viewUrl = getViewableProofUrl(rawUrl);
                          if (!viewUrl) return null;
                          return (
                            <a
                              key={idx}
                              href={viewUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-bold"
                            >
                              <ExternalLink size={12} />
                              Proof #{idx + 1}
                            </a>
                          );
                        })}
                      </div>
                    )}

                    {item.reason && (
                      <div className="text-xs text-slate-700 bg-slate-50/80 border border-slate-100 rounded-xl px-3.5 py-2.5">
                        <span className="font-extrabold text-slate-500 text-[10px] mr-2">Reason:</span>
                        <span className="font-semibold">{item.reason}</span>
                      </div>
                    )}

                    {!item.isPending && (item.decidedByName || item.remarks) && (
                      <div className="text-xs text-slate-600 bg-emerald-50/40 border border-slate-200/70 rounded-xl px-3.5 py-2.5 flex flex-wrap gap-x-4 gap-y-1">
                        {item.decidedByName && (
                          <span>
                            <b className="text-slate-800">Decided By:</b> {item.decidedByName}
                          </span>
                        )}
                        {item.decidedAt && (
                          <span>
                            <b className="text-slate-800">On:</b> {fmtDateTime(item.decidedAt)}
                          </span>
                        )}
                        {item.remarks && (
                          <span className="w-full">
                            <b className="text-slate-800">Remarks:</b> {item.remarks}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Right Action Column — strictly Super Admin & Company Admin ONLY */}
                  {effectiveCanAction && item.isPending && (
                    <div className="flex lg:flex-col items-stretch gap-2 shrink-0 lg:min-w-[140px]">
                      <button
                        onClick={() => openDecision('APPROVE', item)}
                        className="flex-1 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm cursor-pointer transition-all"
                      >
                        <CheckCircle2 size={15} />
                        Approve
                      </button>
                      <button
                        onClick={() => openDecision('REJECT', item)}
                        className="flex-1 px-4 py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer transition-all"
                      >
                        <XCircle size={15} />
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Decision Modal (Super Admin / Company Admin ONLY) */}
      {decisionModal && effectiveCanAction && (
        <div
          onClick={() => !submitting && setDecisionModal(null)}
          className="fixed inset-0 z-[220] bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white rounded-3xl shadow-2xl overflow-hidden border border-slate-200"
          >
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  {decisionModal.mode === 'APPROVE' ? 'Approve' : 'Reject'} {decisionModal.item.categoryLabel}
                </h3>
                <p className="text-xs font-semibold text-slate-500 mt-0.5">
                  {decisionModal.item.employee?.name} · {fmtDate(decisionModal.item.date)}
                </p>
              </div>
              <button
                disabled={submitting}
                onClick={() => setDecisionModal(null)}
                className="w-8 h-8 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {decisionModal.item.category === 'HOLIDAY_WORK' && decisionModal.mode === 'APPROVE' && (
                <div>
                  <label className="block text-xs font-extrabold text-slate-700 mb-2">
                    Approved Payroll Credit
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { id: 'HALF_DAY', label: 'Half-Day Pay (0.5)' },
                      { id: 'FULL_DAY', label: 'Full-Day Pay (1.0)' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setPayType(opt.id)}
                        className={`py-2.5 px-3 rounded-xl border text-xs font-extrabold cursor-pointer transition-all ${
                          payType === opt.id
                            ? 'bg-violet-600 text-white border-violet-600'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(decisionModal.item.category === 'TL_PETTY_CASH_ADVANCE' || decisionModal.item.category === 'TL_PETTY_CASH_RETURN') && decisionModal.mode === 'APPROVE' && (
                <div>
                  <label className="block text-xs font-extrabold text-slate-700 mb-1.5">
                    {decisionModal.item.category === 'TL_PETTY_CASH_ADVANCE'
                      ? 'Approved Advance Amount (₹)'
                      : 'Accepted Return Amount (₹)'}
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    placeholder="Enter amount in ₹"
                    className="w-full rounded-2xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm font-extrabold text-slate-900 focus:outline-none focus:border-indigo-500 focus:bg-white"
                  />
                  <p className="text-[11px] font-semibold text-slate-500 mt-1">
                    Requested: {inr(decisionModal.item.meta?.requestedAmount)} · Team Lead / RM: {decisionModal.item.approverName}
                  </p>
                </div>
              )}

              <div>
                <label className="block text-xs font-extrabold text-slate-700 mb-1.5">
                  {decisionModal.mode === 'APPROVE' ? 'Approval Remarks' : 'Rejection Reason'}
                  {(decisionModal.item.category === 'BREAK' || decisionModal.item.category === 'OUTSTATION_REQUEST') && decisionModal.mode === 'APPROVE'
                    ? ' (Optional)'
                    : ' (Required, min 3 chars)'}
                </label>
                <textarea
                  rows={3}
                  maxLength={500}
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder={
                    decisionModal.mode === 'APPROVE'
                      ? 'Enter approval remarks...'
                      : 'Enter reason for rejection...'
                  }
                  className="w-full rounded-2xl border border-slate-300 bg-slate-50 p-3 text-xs font-semibold text-slate-800 focus:outline-none focus:border-indigo-500 focus:bg-white"
                />
              </div>

              <div className="flex items-center gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setDecisionModal(null)}
                  className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-extrabold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleSubmitDecision}
                  className={`flex-1 py-2.5 rounded-xl text-white text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer ${
                    decisionModal.mode === 'APPROVE'
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-rose-600 hover:bg-rose-700'
                  }`}
                >
                  {submitting ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : decisionModal.mode === 'APPROVE' ? (
                    'Confirm Approve'
                  ) : (
                    'Confirm Reject'
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default OtherApprovalsTab;
