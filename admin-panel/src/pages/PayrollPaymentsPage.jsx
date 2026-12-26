import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  DollarSign,
  ExternalLink,
  Filter,
  IndianRupee,
  RefreshCw,
  Search,
  Trash2,
  UploadCloud,
  Users,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import { useSelector } from 'react-redux';
import api from '../api/axios';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const fmtINR = (val) => `₹${Math.round(Number(val) || 0).toLocaleString('en-IN')}`;

const fmtDateTime = (val) => {
  if (!val) return '-';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
};

const PayrollPaymentsPage = () => {
  const { user } = useSelector((state) => state.auth);
  const selectedCompanyId = (() => {
    try { return localStorage.getItem('selectedCompanyId') || ''; } catch { return ''; }
  })();

  const [month, setMonth] = useState(() => new Date().getMonth() + 1);
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [rows, setRows] = useState([]);
  const [verificationMeta, setVerificationMeta] = useState({
    allVerified: true,
    verifiedCount: 0,
    totalEmployees: 0,
  });
  const [loading, setLoading] = useState(true);

  // Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL'); // 'ALL' | 'PENDING' | 'PAID'
  const [slabFilter, setSlabFilter] = useState('ALL'); // 'ALL' | '7-10' | '11-13' | '14-16' | 'UNASSIGNED'

  // Book-style expanded rows
  const [expandedIds, setExpandedIds] = useState({});

  // Mark Paid modal
  const [payModalRow, setPayModalRow] = useState(null);
  const [payProof, setPayProof] = useState(null);
  const [uploadingProof, setUploadingProof] = useState(false);
  const [payRemark, setPayRemark] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const reqConfig = useMemo(() => {
    const cfg = { params: { month, year } };
    if (selectedCompanyId && user?.scope === 'GLOBAL') {
      cfg.headers = { 'x-company-id': selectedCompanyId };
    }
    return cfg;
  }, [month, year, selectedCompanyId, user?.scope]);

  const fetchPayrollPayments = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/payroll/accounts/pending', reqConfig);
      if (res.data?.success) {
        setRows(res.data.data || []);
        setVerificationMeta({
          allVerified: res.data.allVerified !== false,
          verifiedCount: Number(res.data.verifiedCount) || 0,
          totalEmployees: Number(res.data.totalEmployees) || 0,
        });
      } else {
        setRows([]);
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to load HR-verified payroll.');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [reqConfig]);

  useEffect(() => {
    const timerId = setTimeout(() => {
      fetchPayrollPayments();
    }, 0);
    return () => clearTimeout(timerId);
  }, [fetchPayrollPayments]);

  const departments = useMemo(() => {
    const set = new Set();
    rows.forEach((r) => {
      const d = String(r.department || '').trim();
      if (d) set.add(d);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return rows.filter((r) => {
      if (departmentFilter !== 'ALL' && String(r.department || '').trim() !== departmentFilter) {
        return false;
      }
      if (statusFilter === 'PENDING' && r.accountsPaid) return false;
      if (statusFilter === 'PAID' && !r.accountsPaid) return false;
      if (slabFilter === 'UNASSIGNED') {
        if (String(r.salarySlab || '').trim() !== '') return false;
      } else if (slabFilter !== 'ALL' && String(r.salarySlab || '').trim() !== slabFilter) {
        return false;
      }
      if (q) {
        const match =
          String(r.name || '').toLowerCase().includes(q) ||
          String(r.employeeId || '').toLowerCase().includes(q) ||
          String(r.department || '').toLowerCase().includes(q) ||
          String(r.designation || '').toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [rows, departmentFilter, statusFilter, slabFilter, searchTerm]);

  const stats = useMemo(() => {
    let pending = 0;
    let paid = 0;
    let totalBankPay = 0;
    filteredRows.forEach((r) => {
      if (r.accountsPaid) paid += 1;
      else pending += 1;
      totalBankPay += Number(r.bankPay) || 0;
    });
    return {
      total: filteredRows.length,
      pending,
      paid,
      totalBankPay,
    };
  }, [filteredRows]);

  const toggleExpand = (id) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleUploadProof = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingProof(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      let upRes;
      try {
        upRes = await api.post('/expense/uploads', formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
      } catch {
        upRes = await api.post('/upload', formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
      }
      const dataObj = upRes.data?.data || upRes.data || {};
      const url = dataObj.url || upRes.data?.fileUrl || '';
      if (!url) throw new Error('No URL returned from server.');
      setPayProof({
        url,
        name: dataObj.name || file.name,
        type: dataObj.type || file.type || '',
        size: dataObj.size || file.size || 0,
      });
      toast.success('Payment screenshot uploaded!');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to upload screenshot.');
    } finally {
      setUploadingProof(false);
    }
  };

  const handleConfirmPaid = async () => {
    if (!payModalRow) return;
    if (!payProof?.url) {
      toast.error('Please upload a payment screenshot.');
      return;
    }
    const cleanRemark = payRemark.trim();
    if (cleanRemark.length < 3) {
      toast.error('Payment remark is required (at least 3 characters).');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.post('/payroll/accounts/mark-paid', {
        employeeObjectId: payModalRow.employeeObjectId,
        month,
        year,
        paymentProofUrl: payProof.url,
        paymentProof: payProof,
        remark: cleanRemark,
      });
      if (res.data?.success) {
        toast.success(res.data.message || 'Salary marked Paid!');
        setPayModalRow(null);
        await fetchPayrollPayments();
      } else {
        toast.error(res.data?.message || 'Failed to mark paid.');
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to mark payroll paid.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-slate-900 via-emerald-950 to-slate-900 p-6 text-white shadow-lg">
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 text-emerald-200 text-[11px] font-bold mb-2">
              <IndianRupee size={12} />
              Accounts Salary Disbursement
            </span>
            <h1 className="text-2xl font-extrabold m-0 tracking-tight">Payroll Payments</h1>
            <p className="text-xs text-slate-300 mt-1 m-0">
              Review HR-verified salaries, inspect payroll breakdown if needed, upload payment screenshots, and mark Paid to clear loan EMIs.
            </p>
          </div>
          <button
            type="button"
            onClick={fetchPayrollPayments}
            className="px-4 py-2.5 bg-white/10 hover:bg-white/20 border border-white/20 rounded-2xl text-xs font-bold flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <Users size={18} />
          </div>
          <div>
            <p className="text-[11px] font-bold text-slate-400 uppercase m-0">Verified Staff</p>
            <p className="text-lg font-extrabold text-slate-900 m-0">{stats.total}</p>
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
            <DollarSign size={18} />
          </div>
          <div>
            <p className="text-[11px] font-bold text-slate-400 uppercase m-0">Pending Payment</p>
            <p className="text-lg font-extrabold text-amber-700 m-0">{stats.pending}</p>
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 size={18} />
          </div>
          <div>
            <p className="text-[11px] font-bold text-slate-400 uppercase m-0">Paid</p>
            <p className="text-lg font-extrabold text-emerald-700 m-0">{stats.paid}</p>
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-cyan-50 text-cyan-700 flex items-center justify-center">
            <IndianRupee size={18} />
          </div>
          <div>
            <p className="text-[11px] font-bold text-slate-400 uppercase m-0">Total Bank Pay</p>
            <p className="text-lg font-extrabold text-slate-900 m-0">{fmtINR(stats.totalBankPay)}</p>
          </div>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-500 mr-1">
            <Filter size={14} />
            Filters:
          </div>
          <select
            value={month}
            onChange={(e) => setMonth(Number(e.target.value))}
            className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-slate-50 outline-none focus:border-emerald-500"
          >
            {MONTHS.map((mName, idx) => (
              <option key={mName} value={idx + 1}>{mName}</option>
            ))}
          </select>
          <select
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
            className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-slate-50 outline-none focus:border-emerald-500"
          >
            {[year - 1, year, year + 1].map((yr) => (
              <option key={yr} value={yr}>{yr}</option>
            ))}
          </select>
          <select
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-slate-50 outline-none focus:border-emerald-500"
          >
            <option value="ALL">All Departments</option>
            {departments.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-slate-50 outline-none focus:border-emerald-500"
          >
            <option value="ALL">All Statuses</option>
            <option value="PENDING">Pending Payment</option>
            <option value="PAID">Paid</option>
          </select>
          <select
            value={slabFilter}
            onChange={(e) => setSlabFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-slate-50 outline-none focus:border-emerald-500"
          >
            <option value="ALL">All Slabs</option>
            <option value="7-10">Slab 7-10 (TL/Mgr)</option>
            <option value="11-13">Slab 11-13 (Perm/Jr/Sr)</option>
            <option value="14-16">Slab 14-16 (Trainee/Prob/NP)</option>
            <option value="UNASSIGNED">No Slab</option>
          </select>
        </div>

        <div className="relative min-w-[230px] flex-1 sm:flex-initial">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search employee name, ID, dept..."
            className="w-full pl-9 pr-3.5 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 bg-slate-50 outline-none focus:border-emerald-500 focus:bg-white"
          />
        </div>
      </div>

      {/* Tabular Payroll Sheet */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-16 flex flex-col items-center justify-center gap-3">
            <div className="w-9 h-9 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-xs font-bold text-slate-500 m-0">Loading HR-verified payroll sheet...</p>
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="p-16 text-center flex flex-col items-center justify-center gap-2">
            <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center">
              <CheckCircle2 size={28} />
            </div>
            <h3 className="text-base font-extrabold text-slate-900 m-0">
              {!verificationMeta.allVerified && verificationMeta.totalEmployees > 0
                ? 'Waiting for Full HR Verification'
                : 'No Verified Payroll Records Found'}
            </h3>
            <p className="text-xs text-slate-400 m-0 max-w-sm">
              {!verificationMeta.allVerified && verificationMeta.totalEmployees > 0
                ? `Payments for ${MONTHS[month - 1]} ${year} will appear once HR completes verification.`
                : `HR-verified payroll entries for ${MONTHS[month - 1]} ${year} matching your filters will appear here.`}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="bg-slate-100 border-b border-slate-200 text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                  <th className="py-3 px-4 w-12">#</th>
                  <th className="py-3 px-4">Employee Name</th>
                  <th className="py-3 px-4">Department</th>
                  <th className="py-3 px-4 text-right">Incentive</th>
                  <th className="py-3 px-4 text-right">Salary (Bank Pay)</th>
                  <th className="py-3 px-4 text-center">Status</th>
                  <th className="py-3 px-4 text-center">Slab</th>
                  <th className="py-3 px-4 text-center">Details</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {filteredRows.map((row, idx) => {
                  const isOpen = Boolean(expandedIds[row.employeeObjectId]);
                  return (
                    <React.Fragment key={row.employeeObjectId}>
                      <tr className={`transition-colors ${isOpen ? 'bg-emerald-50/30' : 'hover:bg-slate-50/80'}`}>
                        <td className="py-3.5 px-4 font-bold text-slate-400 tabular-nums">{idx + 1}</td>
                        <td className="py-3.5 px-4">
                          <div className="font-extrabold text-slate-900">{row.name}</div>
                        </td>
                        <td className="py-3.5 px-4 font-semibold text-slate-700">{row.department || '-'}</td>
                        <td className="py-3.5 px-4 text-right font-bold text-indigo-700 tabular-nums text-xs">
                          {fmtINR(row.incentive ?? 0)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-extrabold text-emerald-700 tabular-nums text-sm">
                          {fmtINR(row.bankPay)}
                        </td>
                        <td className="py-3.5 px-4 text-center">
                          {row.accountsPaid ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-bold">
                              <CheckCircle2 size={12} />
                              Paid
                            </span>
                          ) : row.salaryOnHold ? (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-rose-100 text-rose-800 text-[11px] font-bold">
                              On Hold
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold">
                              Pending Payment
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-center">
                          {row.salarySlab ? (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] font-bold">
                              {row.salarySlab}
                            </span>
                          ) : (
                            <span className="text-slate-400 font-semibold">—</span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-center">
                          <button
                            type="button"
                            onClick={() => toggleExpand(row.employeeObjectId)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold cursor-pointer transition-all ${
                              isOpen
                                ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            <BookOpen size={13} />
                            <span>{isOpen ? 'Hide Details' : 'Show Details'}</span>
                            {isOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                          </button>
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          {row.accountsPaid ? (
                            row.accountsPaymentProofUrl ? (
                              <a
                                href={row.accountsPaymentProofUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-bold text-indigo-600 hover:underline"
                              >
                                <ExternalLink size={13} />
                                Screenshot
                              </a>
                            ) : (
                              <span className="text-[11px] font-bold text-emerald-700">Verified</span>
                            )
                          ) : row.salaryOnHold ? (
                            <button
                              type="button"
                              disabled
                              title="Salary is on hold by HR. Release it in Payroll before marking as paid."
                              className="px-4 py-1.5 rounded-xl bg-slate-200 text-slate-500 font-bold text-xs cursor-not-allowed opacity-75"
                            >
                              On Hold
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setPayModalRow(row);
                                setPayProof(null);
                                setPayRemark('');
                              }}
                              className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer"
                            >
                              Mark Paid
                            </button>
                          )}
                        </td>
                      </tr>

                      {/* Book-style Expandable Ledger Row */}
                      {isOpen && (
                        <tr className="bg-slate-50/90">
                          <td colSpan={9} className="p-4 border-t border-b border-indigo-100">
                            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
                              {/* Left Page: Attendance & Earnings */}
                              <div className="p-4 space-y-2.5">
                                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-700">
                                    Attendance &amp; Earnings Ledger
                                  </span>
                                  <span className="text-[11px] font-bold text-slate-500">
                                    {row.employeeId || '-'} • {row.designation || '-'}
                                  </span>
                                </div>
                                <table className="w-full text-xs">
                                  <tbody className="divide-y divide-slate-100">
                                    {[
                                      ['Basic Pay', fmtINR(row.basicPay)],
                                      ['Days / Working Days', `${row.daysOfMonth ?? '-'} / ${row.workingDays ?? '-'}`],
                                      ['Sundays / Leaves', `${row.sunday ?? 0} Sundays • ${row.leaves ?? 0} Leaves`],
                                      ['Total Earned', fmtINR(row.total)],
                                      ['Leave Deduction', fmtINR(row.leaveDeduction)],
                                      ['Half Day / Late Deduction', `${fmtINR(row.halfDayDeduction)} / ${fmtINR(row.lateDeduction)}`],
                                      ['Other Deduction', fmtINR(row.otherDeduction)],
                                      ['Net Pay', fmtINR(row.netPay)],
                                    ].map(([k, v]) => (
                                      <tr key={k}>
                                        <td className="py-1.5 text-slate-500 font-semibold">{k}</td>
                                        <td className="py-1.5 text-right font-bold text-slate-900 tabular-nums">{v}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>

                              {/* Right Page: Statutory, Loan EMI & Final Settlement */}
                              <div className="p-4 space-y-2.5 bg-slate-50/40">
                                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700">
                                    Deductions, Loan EMI &amp; Disbursement
                                  </span>
                                  <span className="text-[11px] font-bold text-slate-500">
                                    {MONTHS[month - 1]} {year}
                                  </span>
                                </div>
                                <table className="w-full text-xs">
                                  <tbody className="divide-y divide-slate-100">
                                    {[
                                      ['PF / ESIC / PT', `${fmtINR(row.pf)} / ${fmtINR(row.esic)} / ${fmtINR(row.pt)}`],
                                      ['Statutory Total', fmtINR(row.statutoryTotal)],
                                      ['Final Pay', fmtINR(row.finalPay)],
                                      ['Retention', fmtINR(row.retention)],
                                      ['Advance', fmtINR(row.advance)],
                                      ['Loan EMI', fmtINR(row.loan)],
                                      ['Incentive (+)', fmtINR(row.incentive ?? 0)],
                                      ['Salary (Bank Pay)', fmtINR(row.bankPay)],
                                    ].map(([k, v]) => (
                                      <tr key={k}>
                                        <td className="py-1.5 text-slate-500 font-semibold">{k}</td>
                                        <td className={`py-1.5 text-right font-extrabold tabular-nums ${k === 'Loan EMI' ? 'text-indigo-700' : k === 'Incentive (+)' ? 'text-emerald-600' : k === 'Salary (Bank Pay)' ? 'text-emerald-700' : 'text-slate-900'}`}>
                                          {v}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                                {row.accountsPaid && (
                                  <div className="mt-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] space-y-1">
                                    <p className="m-0 font-bold text-emerald-800">
                                      Paid on {fmtDateTime(row.accountsPaidAt)}
                                    </p>
                                    {row.accountsPaymentRemark && (
                                      <p className="m-0 text-emerald-700">Remark: &ldquo;{row.accountsPaymentRemark}&rdquo;</p>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Mark Paid Modal */}
      {payModalRow && createPortal(
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-lg font-extrabold text-slate-900 m-0">Mark Salary as Paid</h3>
            <p className="text-xs font-semibold text-slate-500 m-0">
              {payModalRow.name} ({payModalRow.department || '-'}) • {fmtINR(payModalRow.bankPay)}
              {Number(payModalRow.loan || 0) > 0 ? ` (includes Loan EMI ${fmtINR(payModalRow.loan)})` : ''}
            </p>
            <div className="space-y-1.5">
              <label className="text-[11px] font-extrabold text-slate-800 block">
                Payment Screenshot <span className="text-rose-500">*</span>
              </label>
              {payProof?.url ? (
                <div className="flex items-center justify-between p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl">
                  <a href={payProof.url} target="_blank" rel="noopener noreferrer" className="text-xs font-bold text-indigo-600 hover:underline truncate">
                    {payProof.name || 'Uploaded Screenshot'}
                  </a>
                  <button type="button" onClick={() => setPayProof(null)} className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer">
                    <Trash2 size={14} />
                  </button>
                </div>
              ) : (
                <div>
                  <input
                    type="file"
                    id="payroll-page-proof-upload"
                    accept="image/*,.pdf,application/pdf"
                    disabled={uploadingProof}
                    className="hidden"
                    onChange={handleUploadProof}
                  />
                  <label
                    htmlFor="payroll-page-proof-upload"
                    className="w-full p-3 border-2 border-dashed border-emerald-300 hover:border-emerald-500 rounded-xl flex items-center justify-center gap-2 cursor-pointer text-xs font-bold text-slate-700 bg-slate-50"
                  >
                    <UploadCloud size={16} className="text-emerald-600" />
                    <span>{uploadingProof ? 'Uploading...' : 'Upload Payment Screenshot'}</span>
                  </label>
                </div>
              )}
            </div>
            <textarea
              rows={3}
              value={payRemark}
              onChange={(e) => setPayRemark(e.target.value)}
              placeholder="Payment remark (required)"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 outline-none focus:border-emerald-500"
            />
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setPayModalRow(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 font-bold text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting || uploadingProof}
                onClick={handleConfirmPaid}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer disabled:opacity-60"
              >
                {submitting ? 'Processing...' : 'Confirm Paid'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

export default PayrollPaymentsPage;
