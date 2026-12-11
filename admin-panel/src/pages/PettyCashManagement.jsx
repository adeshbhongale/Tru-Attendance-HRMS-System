import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  CornerUpLeft,
  Download,
  Eye,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  UserCheck,
  Wallet,
  X
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import { getViewableProofUrl, isPdfProof, openProofDocument } from '../utils/proofUrl';

const fmtINR = (n) => {
  const v = Math.round(Number(n) || 0);
  const abs = Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 0 });
  return `${v < 0 ? '-₹' : '₹'}${abs}`;
};

const fmtDate = (d) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

const newKey = (prefix = 'pc') => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const getLedgerCategoryBadge = (t) => {
  const cat = String(t?.transactionCategory || '').toUpperCase();
  const src = String(t?.source || '').toUpperCase();
  const type = String(t?.type || '').toUpperCase();

  if (src === 'TOPUP' || cat === 'INITIAL_ALLOCATION') {
    return {
      label: 'Initial Allocation',
      shortLabel: cat || 'INITIAL_ALLOCATION',
      cls: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
      rowCls: 'bg-emerald-50/20',
      affectsBaseLimit: true,
      tone: 'emerald',
    };
  }

  if (src === 'TOPUP_REQUEST' || cat === 'ALLOCATION_ENHANCEMENT') {
    return {
      label: 'Enhancement (+Balance)',
      shortLabel: 'ALLOCATION_ENHANCEMENT',
      cls: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
      rowCls: 'bg-emerald-50/20',
      affectsBaseLimit: false,
      tone: 'emerald',
    };
  }

  if (src === 'TEAM_LEAD_ADVANCE_IN') {
    return {
      label: 'Team Lead Advance (Received)',
      shortLabel: 'TEAM_LEAD_ADVANCE_IN',
      cls: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
      rowCls: 'bg-emerald-50/20',
      affectsBaseLimit: false,
      tone: 'emerald',
    };
  }

  if (src === 'TEAM_LEAD_ADVANCE_OUT' || cat === 'TEAM_LEAD_ADVANCE') {
    return {
      label: 'Team Lead Advance (Given)',
      shortLabel: 'TEAM_LEAD_ADVANCE_OUT',
      cls: 'bg-purple-50 text-purple-700 border border-purple-200',
      rowCls: 'bg-purple-50/20',
      affectsBaseLimit: false,
      tone: 'indigo',
    };
  }

  if (src === 'TEAM_LEAD_RETURN_IN') {
    return {
      label: 'Team Lead Return (Received)',
      shortLabel: 'TEAM_LEAD_RETURN_IN',
      cls: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
      rowCls: 'bg-emerald-50/20',
      affectsBaseLimit: false,
      tone: 'emerald',
    };
  }

  if (cat === 'PETTY_CASH_RETURN' || src === 'PETTY_CASH_RETURN') {
    return {
      label: 'Petty Cash Return',
      shortLabel: 'PETTY_CASH_RETURN',
      cls: 'bg-rose-50 text-rose-700 border border-rose-200',
      rowCls: 'bg-rose-50/20',
      affectsBaseLimit: false,
      tone: 'rose',
    };
  }

  if (cat === 'REVERSAL' || type === 'REVERSAL') {
    const baseChanged =
      t?.baseLimitBefore !== null &&
      t?.baseLimitBefore !== undefined &&
      t?.baseLimitAfter !== null &&
      t?.baseLimitAfter !== undefined &&
      Number(t.baseLimitBefore) !== Number(t.baseLimitAfter);
    return {
      label: baseChanged ? 'Reversal (Base Limit)' : 'Reversal',
      shortLabel: 'REVERSAL',
      cls: 'bg-amber-50 text-amber-700 border border-amber-200',
      rowCls: '',
      affectsBaseLimit: baseChanged,
      tone: 'amber',
    };
  }

  if (cat === 'CLAIM_SETTLEMENT' || src === 'CLAIM_PAYMENT') {
    return {
      label: 'Claim Settlement',
      shortLabel: 'CLAIM_SETTLEMENT',
      cls: 'bg-indigo-50 text-indigo-700 border border-indigo-200',
      rowCls: '',
      affectsBaseLimit: false,
      tone: 'indigo',
    };
  }

  if (cat === 'EXPENSE_DEDUCTION' || src.startsWith('CLAIM_')) {
    return {
      label: 'Expense Claim',
      shortLabel: 'EXPENSE_DEDUCTION',
      cls: 'bg-slate-100 text-slate-700 border border-slate-200',
      rowCls: '',
      affectsBaseLimit: false,
      tone: 'slate',
    };
  }

  const isAdd = String(t?.direction || '').toUpperCase() === 'CR';
  return {
    label: isAdd ? 'Opening Balance' : 'Closing Balance',
    shortLabel: isAdd ? 'OPENING_BALANCE' : 'CLOSING_BALANCE',
    cls: isAdd
      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
      : 'bg-rose-50 text-rose-700 border border-rose-200',
    rowCls: '',
    affectsBaseLimit: false,
    tone: isAdd ? 'emerald' : 'rose',
  };
};

const StatCard = ({ title, value, sub, icon, tone = 'indigo' }) => {
  const tones = {
    indigo: 'bg-indigo-50 text-indigo-600 border-indigo-100',
    emerald: 'bg-emerald-50 text-emerald-600 border-emerald-100',
    rose: 'bg-rose-50 text-rose-600 border-rose-100',
    amber: 'bg-amber-50 text-amber-600 border-amber-100',
    teal: 'bg-teal-50 text-teal-600 border-teal-100',
  };
  return (
    <div className="bg-white border border-slate-200 p-3.5 sm:p-4 rounded-2xl flex items-center gap-3 shadow-xs min-w-0">
      <div className={`w-10 h-10 sm:w-11 sm:h-11 rounded-2xl border flex items-center justify-center shrink-0 ${tones[tone] || tones.indigo}`}>
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-extrabold tracking-wider text-slate-400 leading-tight">{title}</p>
        <p className={`text-base sm:text-lg xl:text-base 2xl:text-lg font-extrabold tracking-tight break-words leading-snug mt-0.5 ${tone === 'rose' ? 'text-rose-600' : 'text-slate-900'}`}>
          {value}
        </p>
        {sub && <p className="text-[11px] font-bold text-slate-500 leading-snug break-words">{sub}</p>}
      </div>
    </div>
  );
};

const PettyCashManagement = () => {
  const navigate = useNavigate();
  const { user } = useSelector((state) => state.auth);
  const [tab, setTab] = useState('wallets'); // wallets | requests | return_requests | enhanced | ledger | advance_providers
  const [summary, setSummary] = useState(null);

  // Enhanced Petty Cash & Daily Penalty tab state (Accounts Admin)
  const [enhancedOverview, setEnhancedOverview] = useState({ summary: null, credits: [], approvedDefers: [], deferRequests: [], pendingReturns: [], returnRequests: [] });
  const [enhancedFilter, setEnhancedFilter] = useState('OUTSTANDING');
  const [enhancedSearch, setEnhancedSearch] = useState('');
  const [loadingEnhanced, setLoadingEnhanced] = useState(false);
  const [runningPenalties, setRunningPenalties] = useState(false);
  const [confirmEnhancedModal, setConfirmEnhancedModal] = useState(null); // credit row
  const [confirmEnhancedRemarks, setConfirmEnhancedRemarks] = useState('');
  const [confirmEnhancedRef, setConfirmEnhancedRef] = useState('');
  const [confirmingEnhanced, setConfirmingEnhanced] = useState(false);
  const [empEnhancedHistoryModal, setEmpEnhancedHistoryModal] = useState(null); // { employee, data, loading }

  const userRole = (user?.role || '').trim().toLowerCase().replace(/[-\s]/g, '_');
  const userRoleCode = (user?.roleCode || '').trim().toUpperCase().replace(/[-\s]/g, '_');
  const deptAdminType = (user?.departmentAdminType || user?.adminType || '').trim().toLowerCase();
  const isAccountRole =
    ['account_admin', 'accounts_admin', 'accounts', 'finance', 'finance_admin', 'dept:finance_admin', 'accountant'].includes(userRole) ||
    ['ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'TCACC1', 'TCACC2'].includes(userRoleCode) ||
    ['accounts', 'account', 'finance'].includes(deptAdminType);
  const isSuperOrCompanyAdmin =
    !isAccountRole &&
    (user?.scope === 'GLOBAL' ||
      ['superadmin', 'super_admin', 'company_admin', 'companyadmin', 'admin'].includes(userRole) ||
      ['TCSA1', 'SUPER_ADMIN', 'SUPERADMIN', 'TCCA1', 'COMPANY_ADMIN', 'COMPANYADMIN', 'APEXCA1'].includes(userRoleCode));
  const canReverse = summary?.canReverse !== undefined ? Boolean(summary.canReverse && isSuperOrCompanyAdmin) : isSuperOrCompanyAdmin;
  const canManage = summary?.canManage !== undefined ? Boolean(summary.canManage) : (isAccountRole || isSuperOrCompanyAdmin);
  const canConfigureRules = summary?.canConfigureRules !== undefined ? Boolean(summary.canConfigureRules && isSuperOrCompanyAdmin) : isSuperOrCompanyAdmin;
  const [loadingSummary, setLoadingSummary] = useState(true);

  // Dynamic Petty Cash Rules (Enhancement approvals + Penalty % + Concession days)
  const [pcSettings, setPcSettings] = useState({
    requireRmApproval: true,
    requireVpApproval: true,
    penaltyRatePercent: 10,
    gracePeriodDays: 2,
  });
  const [savingSettings, setSavingSettings] = useState(false);

  // Wallets tab state
  const [wallets, setWallets] = useState([]);
  const [walletPage, setWalletPage] = useState({ page: 1, pages: 1, total: 0 });
  const [walletSearch, setWalletSearch] = useState('');
  const [balanceFilter, setBalanceFilter] = useState('');
  const [enabledFilter, setEnabledFilter] = useState('');
  const [loadingWallets, setLoadingWallets] = useState(false);

  // Enhancement Requests tab state
  const [requests, setRequests] = useState([]);
  const [requestStatus, setRequestStatus] = useState('ALL');
  const [requestProviderFilter, setRequestProviderFilter] = useState('ALL');
  const [loadingRequests, setLoadingRequests] = useState(false);

  // Advance Providers (Team Leads) tab state
  const [providerWallets, setProviderWallets] = useState([]);
  const [providerSearch, setProviderSearch] = useState('');
  const [providerOnlySelected, setProviderOnlySelected] = useState(false);
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [togglingProviderId, setTogglingProviderId] = useState(null);

  // Return Requests tab state
  const [returnRequests, setReturnRequests] = useState([]);
  const [returnRequestStatus, setReturnRequestStatus] = useState('ALL');
  const [returnRecipientFilter, setReturnRecipientFilter] = useState('ALL');
  const [returnSearch, setReturnSearch] = useState('');
  const [loadingReturnRequests, setLoadingReturnRequests] = useState(false);

  // Ledger / Reports tab state
  const [ledger, setLedger] = useState([]);
  const [ledgerTotals, setLedgerTotals] = useState({ credit: 0, debit: 0, net: 0, bySource: [] });
  const [ledgerPage, setLedgerPage] = useState({ page: 1, pages: 1, total: 0 });
  const [ledgerFilter, setLedgerFilter] = useState({
    type: 'ALL',
    source: 'ALL',
    category: 'ALL',
    from: '',
    to: '',
    employeeId: '',
    claimLinked: false,
  });
  const [loadingLedger, setLoadingLedger] = useState(false);

  // Modals
  const [baseLimitModal, setBaseLimitModal] = useState(null); // { wallet, baseLimit, reason }
  const [adjustModal, setAdjustModal] = useState(null); // { wallet, direction, amount, reason, confirmStep, key }
  const [historyModal, setHistoryModal] = useState(null); // { wallet, transactions, loading }
  const [requestModal, setRequestModal] = useState(null); // { req, mode: 'approve'|'reject', approvedAmount, remarks }
  const [returnModal, setReturnModal] = useState(null); // { req, mode: 'view'|'approve'|'reject', approvedAmount, remarks }
  const [reverseModal, setReverseModal] = useState(null); // { txn, reason }
  const [submitting, setSubmitting] = useState(false);
  const [exportingDashboard, setExportingDashboard] = useState(false);
  const [exportingLedgers, setExportingLedgers] = useState(false);
  const [exportingEmpLedgerId, setExportingEmpLedgerId] = useState(null);

  const loadSummary = useCallback(async () => {
    try {
      setLoadingSummary(true);
      const res = await api.get('/expense/petty-cash/admin/summary');
      const data = res.data.data;
      setSummary(data);
      if (data) {
        window.dispatchEvent(new CustomEvent('pettyCashPendingCountUpdated', {
          detail: { count: (data.pendingRequests || 0) + (data.pendingReturnRequests || 0) },
        }));
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load petty cash summary');
    } finally {
      setLoadingSummary(false);
    }
  }, []);

  const loadWallets = useCallback(async (page = 1) => {
    try {
      setLoadingWallets(true);
      const res = await api.get('/expense/petty-cash/admin/wallets', {
        params: { page, limit: 20, search: walletSearch, balance: balanceFilter, enabled: enabledFilter },
      });
      setWallets(res.data.data || []);
      setWalletPage(res.data.pagination || { page: 1, pages: 1, total: 0 });
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load wallets');
    } finally {
      setLoadingWallets(false);
    }
  }, [walletSearch, balanceFilter, enabledFilter]);

  const loadRequests = useCallback(async () => {
    try {
      setLoadingRequests(true);
      const res = await api.get('/expense/petty-cash/admin/requests', {
        params: {
          status: requestStatus,
          providerType: requestProviderFilter !== 'ALL' ? requestProviderFilter : undefined,
          limit: 100,
        },
      });
      setRequests(res.data.data || []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load enhancement requests');
    } finally {
      setLoadingRequests(false);
    }
  }, [requestStatus, requestProviderFilter]);

  const loadProviders = useCallback(async () => {
    try {
      setLoadingProviders(true);
      const res = await api.get('/expense/petty-cash/admin/wallets', {
        params: {
          page: 1,
          limit: 200,
          search: providerSearch || undefined,
          advanceProvider: providerOnlySelected ? 'true' : undefined,
        },
      });
      setProviderWallets(res.data.data || []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load advance providers');
    } finally {
      setLoadingProviders(false);
    }
  }, [providerSearch, providerOnlySelected]);

  const loadReturnRequests = useCallback(async () => {
    try {
      setLoadingReturnRequests(true);
      const res = await api.get('/expense/petty-cash/admin/return-requests', {
        params: {
          status: returnRequestStatus,
          recipientType: returnRecipientFilter !== 'ALL' ? returnRecipientFilter : undefined,
          search: returnSearch || undefined,
          limit: 100,
        },
      });
      setReturnRequests(res.data.data || []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load return requests');
    } finally {
      setLoadingReturnRequests(false);
    }
  }, [returnRequestStatus, returnRecipientFilter, returnSearch]);

  const loadLedger = useCallback(async (page = 1) => {
    try {
      setLoadingLedger(true);
      const params = {
        page,
        limit: 25,
        type: ledgerFilter.type,
        source: ledgerFilter.source,
        category: ledgerFilter.category !== 'ALL' ? ledgerFilter.category : undefined,
        from: ledgerFilter.from || undefined,
        to: ledgerFilter.to || undefined,
        employeeId: ledgerFilter.employeeId || undefined,
        claimLinked: ledgerFilter.claimLinked ? 'true' : undefined,
      };
      const res = await api.get('/expense/petty-cash/admin/reports', { params });
      setLedger(res.data.data || []);
      setLedgerTotals(res.data.totals || { credit: 0, debit: 0, net: 0, bySource: [] });
      setLedgerPage(res.data.pagination || { page: 1, pages: 1, total: 0 });
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load ledger');
    } finally {
      setLoadingLedger(false);
    }
  }, [ledgerFilter]);

  const loadEnhanced = useCallback(async () => {
    setLoadingEnhanced(true);
    try {
      const res = await api.get('/expense/petty-cash/admin/enhanced', {
        params: { status: enhancedFilter, search: enhancedSearch.trim() },
      });
      setEnhancedOverview({
        summary: res.data.summary || null,
        credits: res.data.credits || [],
        approvedDefers: res.data.approvedDefers || [],
        deferRequests: res.data.deferRequests || res.data.approvedDefers || [],
        pendingReturns: res.data.pendingReturns || [],
        returnRequests: res.data.returnRequests || res.data.pendingReturns || [],
      });
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load enhanced petty cash tracking');
    } finally {
      setLoadingEnhanced(false);
    }
  }, [enhancedFilter, enhancedSearch]);

  const handleConfirmEnhancedReturn = async () => {
    if (!confirmEnhancedModal) return;
    if (confirmEnhancedRemarks.trim().length < 3) {
      toast.error('Please enter a confirmation remark (at least 3 characters).');
      return;
    }
    setConfirmingEnhanced(true);
    try {
      await api.post(`/expense/petty-cash/admin/enhanced/${confirmEnhancedModal._id}/confirm-return`, {
        remarks: confirmEnhancedRemarks.trim(),
        reference: confirmEnhancedRef.trim(),
      });
      toast.success('Enhanced petty cash return confirmed. Balance updated and penalties stopped.');
      setConfirmEnhancedModal(null);
      setConfirmEnhancedRemarks('');
      setConfirmEnhancedRef('');
      loadSummary();
      loadEnhanced();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to confirm return');
    } finally {
      setConfirmingEnhanced(false);
    }
  };

  const handleRunPenaltiesNow = async () => {
    setRunningPenalties(true);
    try {
      const res = await api.post('/expense/petty-cash/admin/enhanced/run-penalties');
      const d = res.data?.data || {};
      toast.success(`Penalty check complete: ${d.penaltiesApplied || 0} applied, ${d.skippedAccountsPending || 0} paused (Accounts pending).`);
      loadEnhanced();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to run penalty check');
    } finally {
      setRunningPenalties(false);
    }
  };

  const openEmployeeEnhancedHistory = async (empId, empObj) => {
    if (!empId) return;
    setEmpEnhancedHistoryModal({ employee: empObj || null, data: null, loading: true });
    try {
      const res = await api.get(`/expense/petty-cash/admin/enhanced/${empId}/history`);
      setEmpEnhancedHistoryModal({
        employee: res.data.employee || empObj || null,
        data: res.data.data || null,
        loading: false,
      });
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load employee enhanced history');
      setEmpEnhancedHistoryModal(null);
    }
  };

  const loadSettings = useCallback(async () => {
    if (!canConfigureRules) return;
    try {
      const res = await api.get('/expense/petty-cash/admin/settings');
      if (res.data?.data) {
        setPcSettings({
          requireRmApproval: Boolean(res.data.data.requireRmApproval),
          requireVpApproval: Boolean(res.data.data.requireVpApproval),
          penaltyRatePercent: res.data.data.penaltyRatePercent ?? 10,
          gracePeriodDays: res.data.data.gracePeriodDays ?? 2,
        });
      }
    } catch {
      // Keep default values silently
    }
  }, [canConfigureRules]);

  const handleSaveSettings = async (overridePatch = null) => {
    if (!canConfigureRules) return;
    const payload = overridePatch ? { ...pcSettings, ...overridePatch } : pcSettings;
    const rate = Number(payload.penaltyRatePercent);
    const days = Number(payload.gracePeriodDays);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      toast.error('Daily penalty % must be between 0 and 100.');
      return;
    }
    if (!Number.isFinite(days) || !Number.isInteger(days) || days < 0 || days > 60) {
      toast.error('Concession days must be a whole number between 0 and 60.');
      return;
    }
    setSavingSettings(true);
    try {
      const res = await api.put('/expense/petty-cash/admin/settings', {
        requireRmApproval: Boolean(payload.requireRmApproval),
        requireVpApproval: Boolean(payload.requireVpApproval),
        penaltyRatePercent: rate,
        gracePeriodDays: days,
      });
      if (res.data?.data) {
        setPcSettings({
          requireRmApproval: Boolean(res.data.data.requireRmApproval),
          requireVpApproval: Boolean(res.data.data.requireVpApproval),
          penaltyRatePercent: res.data.data.penaltyRatePercent,
          gracePeriodDays: res.data.data.gracePeriodDays,
        });
      }
      toast.success('Petty cash rules updated');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save petty cash rules');
    } finally {
      setSavingSettings(false);
    }
  };

  useEffect(() => { loadSummary(); }, [loadSummary]);
  useEffect(() => { loadSettings(); }, [loadSettings]);
  useEffect(() => { if (tab === 'wallets') loadWallets(1); }, [tab, loadWallets]);
  useEffect(() => { if (tab === 'requests') loadRequests(); }, [tab, loadRequests]);
  useEffect(() => { if (tab === 'return_requests') loadReturnRequests(); }, [tab, loadReturnRequests]);
  useEffect(() => { if (tab === 'enhanced') loadEnhanced(); }, [tab, loadEnhanced]);
  useEffect(() => { if (tab === 'ledger') loadLedger(1); }, [tab, loadLedger]);
  useEffect(() => { if (tab === 'advance_providers') loadProviders(); }, [tab, loadProviders]);

  const openEmployeeHistory = async (w) => {
    setHistoryModal({ wallet: w, transactions: [], loading: true });
    try {
      const res = await api.get(`/expense/petty-cash/admin/wallets/${w.employee?._id || w.employeeId}`, { params: { limit: 50 } });
      setHistoryModal({
        wallet: res.data.data.wallet,
        transactions: res.data.data.transactions || [],
        loading: false,
      });
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load employee history');
      setHistoryModal(null);
    }
  };

  const handleToggleEnabled = async (w) => {
    const next = !w.enabled;
    const empName = w.employee?.name || 'employee';
    if (!window.confirm(`${next ? 'Enable' : 'Disable'} petty cash wallet deductions for ${empName}?`)) return;
    try {
      await api.post(`/expense/petty-cash/admin/wallets/${w.employee?._id || w.employeeId}/enable`, { enabled: next });
      toast.success(`Petty cash ${next ? 'enabled' : 'disabled'} for ${empName}`);
      loadWallets(walletPage.page);
      loadSummary();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update employee status');
    }
  };

  const handleToggleAdvanceProvider = async (w) => {
    const next = !w.isAdvanceProvider;
    const empId = w.employee?._id || w.employeeId;
    const empName = w.employee?.name || 'employee';
    try {
      setTogglingProviderId(String(empId));
      await api.post(`/expense/petty-cash/admin/wallets/${empId}/advance-provider`, { isAdvanceProvider: next });
      toast.success(
        next
          ? `${empName} selected as Petty Cash Advance Provider (Team Lead)`
          : `${empName} removed from Petty Cash Advance Providers`
      );
      loadProviders();
      loadSummary();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update Advance Provider');
    } finally {
      setTogglingProviderId(null);
    }
  };

  const submitBaseLimit = async () => {
    if (!baseLimitModal) return;
    const amt = Number(baseLimitModal.baseLimit);
    if (!Number.isFinite(amt) || amt < 0) return toast.error('Enter a valid Base Limit (0 or greater)');
    try {
      setSubmitting(true);
      const empId = baseLimitModal.wallet.employee?._id || baseLimitModal.wallet.employeeId;
      await api.post(`/expense/petty-cash/admin/wallets/${empId}/base-limit`, {
        baseLimit: amt,
        reason: (baseLimitModal.reason || '').trim(),
      });
      toast.success(`Base Limit updated to ${fmtINR(amt)} for ${baseLimitModal.wallet.employee?.name || 'employee'}`);
      setBaseLimitModal(null);
      loadWallets(walletPage.page);
      loadSummary();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update Base Limit');
    } finally {
      setSubmitting(false);
    }
  };

  const submitAdjust = async () => {
    if (!adjustModal) return;
    const amt = Number(adjustModal.amount);
    if (!Number.isFinite(amt) || amt <= 0) return toast.error('Enter a valid amount');
    if (!adjustModal.reason || adjustModal.reason.trim().length < 5) return toast.error('Enter a reason (at least 5 characters)');
    if (!adjustModal.confirmStep) {
      setAdjustModal({ ...adjustModal, confirmStep: true });
      return;
    }
    try {
      setSubmitting(true);
      const empId = adjustModal.wallet.employee?._id || adjustModal.wallet.employeeId;
      await api.post(`/expense/petty-cash/admin/wallets/${empId}/adjust`, {
        category: 'OTHER_ADJUSTMENT',
        direction: adjustModal.direction,
        amount: amt,
        reason: adjustModal.reason,
        idempotencyKey: adjustModal.key,
      });
      toast.success('Wallet balance adjustment recorded (Base Limit unchanged)');
      setAdjustModal(null);
      loadWallets(walletPage.page);
      loadSummary();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Adjustment failed');
    } finally {
      setSubmitting(false);
    }
  };

  const submitRequestAction = async () => {
    if (!requestModal) return;
    const { req, mode, approvedAmount, remarks, stage = 'ACCOUNTS' } = requestModal;
    try {
      setSubmitting(true);
      if (stage === 'RM_VP') {
        if (mode === 'approve') {
          const res = await api.post(`/expense/petty-cash/enhancement-approvals/${req._id}/approve`, { remarks });
          const next = res.data?.nextStatus;
          toast.success(next === 'PENDING_VP_APPROVAL' ? 'Approved Step 1 (RM). Moved to Dept. VP.' : 'Approved! Request is now ready for Accounts Admin.');
        } else {
          if (!remarks || remarks.trim().length < 3) return toast.error('Enter a rejection reason (at least 3 characters)');
          await api.post(`/expense/petty-cash/enhancement-approvals/${req._id}/reject`, { remarks });
          toast.success('Enhancement request rejected');
        }
      } else if (stage === 'TEAM_LEAD') {
        if (mode === 'approve') {
          const amt = Number(approvedAmount);
          if (!Number.isFinite(amt) || amt <= 0) return toast.error('Enter a valid amount');
          if (!remarks || remarks.trim().length < 3) return toast.error('Enter a remark (at least 3 characters)');
          await api.post(`/expense/petty-cash/team-lead/requests/${req._id}/submit`, {
            amount: amt,
            remarks,
          });
          toast.success(`Approved Team Lead advance of ${fmtINR(amt)}. Waiting for employee acceptance.`);
        } else {
          if (!remarks || remarks.trim().length < 3) return toast.error('Enter a rejection reason (at least 3 characters)');
          await api.post(`/expense/petty-cash/team-lead/requests/${req._id}/reject`, { remarks });
          toast.success('Team Lead advance request rejected');
        }
      } else if (mode === 'approve') {
        const amt = Number(approvedAmount);
        if (!Number.isFinite(amt) || amt <= 0) return toast.error('Enter a valid amount to add to wallet');
        await api.post(`/expense/petty-cash/admin/requests/${req._id}/approve`, {
          approvedAmount: amt,
          remarks,
        });
        toast.success(`Approved enhancement: +${fmtINR(amt)} added to ${req.employee?.name || 'employee'}'s Petty Cash Balance (Base Limit unchanged)`);
      } else if (mode === 'reject') {
        if (!remarks || remarks.trim().length < 3) return toast.error('Enter a rejection reason');
        await api.post(`/expense/petty-cash/admin/requests/${req._id}/reject`, { remarks });
        toast.success('Enhancement request rejected');
      }
      setRequestModal(null);
      loadRequests();
      loadWallets(walletPage.page);
      loadSummary();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Action failed');
    } finally {
      setSubmitting(false);
    }
  };

  const submitReturnRequestAction = async () => {
    if (!returnModal) return;
    const { req, mode, approvedAmount, remarks } = returnModal;
    try {
      setSubmitting(true);
      if (mode === 'approve') {
        const amt = Number(approvedAmount);
        if (!Number.isFinite(amt) || amt <= 0) return toast.error('Enter a valid accepted return amount greater than zero');
        if (!remarks || remarks.trim().length < 3) {
          return toast.error('Enter a remark for approving the return request (at least 3 characters)');
        }
        await api.post(`/expense/petty-cash/admin/return-requests/${req._id}/approve`, {
          approvedAmount: amt,
          remarks: remarks.trim(),
        });
        toast.success(
          `Return of ${fmtINR(amt)} approved. Petty Cash Balance reduced by ${fmtINR(amt)} (Base Limit unchanged).`
        );
      } else if (mode === 'reject') {
        if (!remarks || remarks.trim().length < 3) return toast.error('Enter a rejection remark (at least 3 characters)');
        await api.post(`/expense/petty-cash/admin/return-requests/${req._id}/reject`, { remarks: remarks.trim() });
        toast.success('Return request rejected');
      }
      setReturnModal(null);
      loadReturnRequests();
      loadWallets(walletPage.page);
      loadSummary();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Return request action failed');
    } finally {
      setSubmitting(false);
    }
  };

  const submitReverse = async () => {
    if (!reverseModal) return;
    if (!reverseModal.reason || reverseModal.reason.trim().length < 5) return toast.error('Enter a reason (at least 5 characters)');
    try {
      setSubmitting(true);
      await api.post(`/expense/petty-cash/admin/transactions/${reverseModal.txn._id}/reverse`, { reason: reverseModal.reason });
      toast.success('Transaction reversed');
      setReverseModal(null);
      loadLedger(ledgerPage.page);
      loadSummary();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Reversal failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportCSV = async () => {
    try {
      const res = await api.get('/expense/petty-cash/admin/reports/export', {
        params: {
          type: ledgerFilter.type,
          source: ledgerFilter.source,
          category: ledgerFilter.category !== 'ALL' ? ledgerFilter.category : undefined,
          from: ledgerFilter.from || undefined,
          to: ledgerFilter.to || undefined,
          employeeId: ledgerFilter.employeeId || undefined,
          claimLinked: ledgerFilter.claimLinked ? 'true' : undefined,
        },
        responseType: 'blob',
      });
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8;' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `petty-cash-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      window.URL.revokeObjectURL(url);
      toast.success('Wallet ledger exported');
    } catch {
      toast.error('Failed to export CSV');
    }
  };

  const triggerExcelDownload = (blobData, filename) => {
    const url = window.URL.createObjectURL(
      new Blob([blobData], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  };

  const handleExportDashboardExcel = async () => {
    try {
      setExportingDashboard(true);
      const res = await api.get('/expense/petty-cash/admin/wallets/export-excel', {
        params: {
          search: walletSearch.trim() || undefined,
          balance: balanceFilter || undefined,
          enabled: enabledFilter || undefined,
        },
        responseType: 'blob',
      });
      triggerExcelDownload(res.data, `petty-cash-dashboard-${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success('Petty cash dashboard Excel downloaded');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to download dashboard Excel');
    } finally {
      setExportingDashboard(false);
    }
  };

  const handleExportEmployeeLedgerExcel = async (walletObj = null) => {
    const empId = walletObj ? String(walletObj.employee?._id || walletObj.employeeId || '') : '';
    try {
      if (empId) setExportingEmpLedgerId(empId);
      else setExportingLedgers(true);

      const res = await api.get('/expense/petty-cash/admin/ledgers/export-excel', {
        params: empId
          ? { employeeId: empId }
          : {
              search: walletSearch.trim() || undefined,
              balance: balanceFilter || undefined,
              enabled: enabledFilter || undefined,
            },
        responseType: 'blob',
      });
      const dateTag = new Date().toISOString().slice(0, 10);
      const safeName = String(walletObj?.employee?.name || 'employee')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'employee';
      const filename = empId
        ? `petty-cash-ledger-${safeName}-${dateTag}.xlsx`
        : `all-employee-petty-cash-ledgers-${dateTag}.xlsx`;
      triggerExcelDownload(res.data, filename);
      toast.success(empId ? `${walletObj?.employee?.name || 'Employee'} ledger Excel downloaded` : 'All employee ledgers Excel downloaded');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to download ledger Excel');
    } finally {
      if (empId) setExportingEmpLedgerId(null);
      else setExportingLedgers(false);
    }
  };

  return (
    <div className="w-full max-w-full min-w-0 space-y-4 sm:space-y-5 animate-fade-up">
      {/* Header */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-3.5 sm:gap-4 bg-white p-4 sm:p-5 rounded-2xl sm:rounded-3xl border border-slate-200 shadow-xs">
        <div className="min-w-0">
          <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight flex flex-wrap items-center gap-2 leading-snug">
            <Wallet className="text-indigo-600 shrink-0" size={22} />
            <span className="break-words">Petty Cash Wallet & Base Limit Management</span>
            {!canManage && (
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap">
                View-Only (HR Admin)
              </span>
            )}
          </h1>
          <p className="text-xs font-bold text-slate-400 mt-0.5 leading-relaxed">
            Authorized Base Limits, actual petty cash balances, employee enhancement requests, return requests & auditable ledger
          </p>
        </div>
        <div className="w-full lg:w-auto flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              loadSummary();
              if (tab === 'wallets') loadWallets(walletPage.page);
              if (tab === 'requests') loadRequests();
              if (tab === 'return_requests') loadReturnRequests();
              if (tab === 'enhanced') loadEnhanced();
              if (tab === 'ledger') loadLedger(ledgerPage.page);
              if (tab === 'advance_providers') loadProviders();
            }}
            className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 transition-all cursor-pointer shrink-0"
            title="Refresh"
          >
            <RefreshCw size={15} className={loadingSummary ? 'animate-spin text-indigo-600' : ''} />
          </button>
          <button
            onClick={() => navigate('/expense-dashboard')}
            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold text-xs transition-all cursor-pointer whitespace-nowrap"
          >
            <ArrowLeft size={14} className="shrink-0" />
            <span>Expense Dashboard</span>
          </button>
          <button
            onClick={() => navigate('/expense-reports')}
            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-extrabold text-xs shadow-sm transition-all cursor-pointer whitespace-nowrap"
          >
            <span>Expense Claims Report</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
        <StatCard
          title="Total Base Limit"
          value={loadingSummary ? '…' : fmtINR(summary?.totalBaseLimit)}
          icon={<ShieldCheck size={20} />}
          tone="teal"
        />
        <StatCard
          title="Net Petty Cash Balance"
          value={loadingSummary ? '…' : fmtINR(summary?.totalBalance)}
          sub={`${summary?.enabledWallets || 0} of ${summary?.wallets || 0} enabled`}
          icon={<Wallet size={20} />}
          tone="indigo"
        />
        <StatCard
          title="Positive Balances"
          value={loadingSummary ? '…' : fmtINR(summary?.totalPositive)}
          icon={<TrendingUp size={20} />}
          tone="emerald"
        />
        <StatCard
          title="Negative Balances"
          value={loadingSummary ? '…' : fmtINR(summary?.totalNegative)}
          icon={<TrendingDown size={20} />}
          tone="rose"
        />
        <StatCard
          title="Pending Requests"
          value={loadingSummary ? '…' : `${(summary?.pendingRequests || 0) + (summary?.pendingReturnRequests || 0)}`}
          sub={`Enhance: ${summary?.pendingRequests || 0} · Return: ${summary?.pendingReturnRequests || 0}`}
          icon={<AlertTriangle size={20} />}
          tone="amber"
        />
      </div>

      {/* Dynamic Company Enhancement Approval & Enhanced Penalty Rules Bar (Super Admin & Company Admin ONLY) */}
      {canConfigureRules && (
      <div className="bg-white border border-slate-200 rounded-2xl px-3 py-2 shadow-xs overflow-x-auto no-scrollbar">
        <div className="flex flex-nowrap items-center justify-between gap-2 min-w-max">
          <div className="flex flex-nowrap items-center gap-1.5 shrink-0">
            <span className="text-[11px] font-extrabold text-slate-600 whitespace-nowrap">
              Company Enhancement Approvals:
            </span>
            <button
              type="button"
              disabled={savingSettings}
              onClick={() => handleSaveSettings({ requireRmApproval: !pcSettings.requireRmApproval })}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold border transition-all whitespace-nowrap shrink-0 cursor-pointer hover:opacity-90 ${
                pcSettings.requireRmApproval
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-slate-100 text-slate-500 border-slate-200'
              }`}
              title="Click to toggle Reporting Manager approval for Company Enhancement requests"
            >
              1. Reporting Manager: {pcSettings.requireRmApproval ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              disabled={savingSettings}
              onClick={() => handleSaveSettings({ requireVpApproval: !pcSettings.requireVpApproval })}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold border transition-all whitespace-nowrap shrink-0 cursor-pointer hover:opacity-90 ${
                pcSettings.requireVpApproval
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-slate-100 text-slate-500 border-slate-200'
              }`}
              title="Click to toggle Departmental VP approval for Company Enhancement requests"
            >
              2. Dept. VP: {pcSettings.requireVpApproval ? 'ON' : 'OFF'}
            </button>
            <span className="px-2 py-1 rounded-lg bg-slate-50 border border-slate-200 text-[10.5px] font-bold text-slate-600 whitespace-nowrap shrink-0">
              Flow:{' '}
              {pcSettings.requireRmApproval && pcSettings.requireVpApproval
                ? 'RM → Dept. VP → Accounts'
                : pcSettings.requireRmApproval
                  ? 'RM → Accounts'
                  : pcSettings.requireVpApproval
                    ? 'Dept. VP → Accounts'
                    : 'Direct to Accounts'}
            </span>
          </div>

          <div className="h-5 w-px bg-slate-200 shrink-0" />

          <div className="flex flex-nowrap items-center gap-1.5 shrink-0">
            <div className="flex flex-nowrap items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2 py-0.5 shrink-0">
              <label className="text-[11px] font-extrabold text-slate-500 whitespace-nowrap">Daily Penalty (%):</label>
              <input
                type="number"
                min="0"
                max="100"
                step="0.5"
                disabled={savingSettings}
                value={pcSettings.penaltyRatePercent}
                onChange={(e) => setPcSettings((prev) => ({ ...prev, penaltyRatePercent: e.target.value }))}
                className="w-12 px-1.5 py-0.5 bg-white border border-slate-200 rounded-md text-xs font-extrabold text-rose-600 text-right focus:outline-none focus:border-indigo-500 disabled:bg-slate-100 disabled:text-slate-500"
              />
            </div>
            <div className="flex flex-nowrap items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2 py-0.5 shrink-0">
              <label className="text-[11px] font-extrabold text-slate-500 whitespace-nowrap">Concession (Days):</label>
              <input
                type="number"
                min="0"
                max="60"
                step="1"
                disabled={savingSettings}
                value={pcSettings.gracePeriodDays}
                onChange={(e) => setPcSettings((prev) => ({ ...prev, gracePeriodDays: e.target.value }))}
                className="w-11 px-1.5 py-0.5 bg-white border border-slate-200 rounded-md text-xs font-extrabold text-indigo-700 text-right focus:outline-none focus:border-indigo-500 disabled:bg-slate-100 disabled:text-slate-500"
              />
            </div>
            <button
              type="button"
              disabled={savingSettings}
              onClick={() => handleSaveSettings()}
              className="px-3 py-1 bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white rounded-lg text-[11px] font-extrabold cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              {savingSettings ? 'Saving…' : 'Save Rules'}
            </button>
          </div>
        </div>
      </div>
      )}

      {/* Navigation Tabs — Always strictly in ONE single horizontal line */}
      <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto bg-white p-1.5 rounded-2xl border border-slate-200 shadow-xs">
        {[
          {
            id: 'wallets',
            label: 'Employee Wallets',
            badge: summary?.wallets ? String(summary.wallets) : null,
            badgeTone: 'slate',
            icon: <Wallet size={14} className="shrink-0" />,
          },
          {
            id: 'enhanced',
            label: 'Enhanced & Penalties',
            badge: enhancedOverview.summary?.overdueCount ? String(enhancedOverview.summary.overdueCount) : null,
            badgeTone: 'rose',
            icon: <AlertTriangle size={14} className="shrink-0" />,
          },
          {
            id: 'requests',
            label: 'Enhancement Requests',
            badge: summary?.pendingRequests ? String(summary.pendingRequests) : null,
            badgeTone: 'amber',
            icon: <ArrowUpRight size={14} className="shrink-0" />,
          },
          {
            id: 'return_requests',
            label: 'Return Requests',
            badge: summary?.pendingReturnRequests ? String(summary.pendingReturnRequests) : null,
            badgeTone: 'rose',
            icon: <CornerUpLeft size={14} className="shrink-0" />,
          },
          {
            id: 'ledger',
            label: 'Ledger & Reports',
            badge: null,
            badgeTone: 'slate',
            icon: <History size={14} className="shrink-0" />,
          },
          {
            id: 'advance_providers',
            label: 'Advance Providers',
            badge: summary?.advanceProvidersCount ? String(summary.advanceProvidersCount) : null,
            badgeTone: 'indigo',
            icon: <UserCheck size={14} className="shrink-0" />,
          },
        ].map((t) => {
          const isActive = tab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex-1 min-w-max shrink-0 whitespace-nowrap flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${isActive
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
            >
              {t.icon}
              <span>{t.label}</span>
              {t.badge && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold leading-none shrink-0 ${isActive
                      ? 'bg-white/20 text-white'
                      : t.badgeTone === 'amber'
                        ? 'bg-amber-100 text-amber-700'
                        : t.badgeTone === 'rose'
                          ? 'bg-rose-100 text-rose-700'
                          : t.badgeTone === 'indigo'
                            ? 'bg-indigo-100 text-indigo-700'
                            : 'bg-slate-100 text-slate-600'
                    }`}
                >
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB: ENHANCED PETTY CASH & DAILY PENALTIES (Read-only overview; return actions happen in Return Requests) */}
      {tab === 'enhanced' && (
        <div className="space-y-4">
          {/* Clear guidance banner: read-only tracker, all Return approvals/rejections happen in Return Requests tab */}
          <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 text-xs text-amber-950">
              <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-extrabold text-amber-950">
                  Tracking Only — Return Actions Are Performed in the &ldquo;Return Requests&rdquo; Tab
                </div>
                <p className="text-[11px] font-semibold text-amber-800 mt-0.5 m-0">
                  This tab shows Enhanced Petty Cash balances, daily penalty status ({pcSettings.penaltyRatePercent}%/day after {pcSettings.gracePeriodDays} day{pcSettings.gracePeriodDays === 1 ? '' : 's'}), Defer Request decisions (Approved / Rejected), and Return Request decisions (Pending / Approved / Rejected). To approve or reject an employee&apos;s return, open <strong>Return Requests</strong>.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setTab('return_requests')}
              className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
            >
              <CornerUpLeft size={14} />
              Go to Return Requests
            </button>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <StatCard
              title="Enhanced Outstanding"
              value={fmtINR(enhancedOverview.summary?.totalEnhancedOutstanding || 0)}
              sub={`${enhancedOverview.summary?.outstandingCount || 0} active credit(s)`}
              icon={<Wallet size={18} />}
              tone="indigo"
            />
            <StatCard
              title="Approved Defers"
              value={String(enhancedOverview.summary?.approvedDeferCount || 0)}
              sub={`${enhancedOverview.summary?.deferredCount || 0} currently deferred`}
              icon={<ShieldCheck size={18} />}
              tone="amber"
            />
            <StatCard
              title="Pending Returns (Accounts)"
              value={String(enhancedOverview.summary?.pendingReturnCount || 0)}
              sub="Penalty paused while pending"
              icon={<CornerUpLeft size={18} />}
              tone="teal"
            />
            <StatCard
              title={`Overdue (> ${pcSettings.gracePeriodDays} Days)`}
              value={String(enhancedOverview.summary?.overdueCount || 0)}
              sub={`${pcSettings.penaltyRatePercent}% daily penalty active`}
              icon={<AlertTriangle size={18} />}
              tone="rose"
            />
            <StatCard
              title="Accumulated Penalties"
              value={fmtINR(enhancedOverview.summary?.totalPenalty || 0)}
              sub={`Returned: ${fmtINR(enhancedOverview.summary?.totalEnhancedReturned || 0)}`}
              icon={<TrendingDown size={18} />}
              tone="rose"
            />
          </div>

          {/* Section 1: Penalty & Enhanced Petty Cash Status Table (Read-only) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">Enhanced Petty Cash &amp; Daily Penalties</h3>
                <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
                  Shows each employee&apos;s enhanced amount, chosen action (Return or Defer), return deadline, and daily penalty status.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    value={enhancedSearch}
                    onChange={(e) => setEnhancedSearch(e.target.value)}
                    placeholder="Search employee..."
                    className="pl-8 pr-3 py-1.5 text-xs font-bold border border-slate-200 rounded-xl outline-none focus:border-indigo-400"
                  />
                </div>
                {canManage && (
                  <button
                    onClick={handleRunPenaltiesNow}
                    disabled={runningPenalties}
                    className="px-3 py-1.5 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 text-xs font-extrabold hover:bg-rose-100 cursor-pointer flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
                  >
                    {runningPenalties ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                    Check Penalties
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {[
                { id: 'ALL', label: 'All' },
                { id: 'OUTSTANDING', label: 'Active / Outstanding' },
                { id: 'OVERDUE', label: 'Overdue (Penalty Active)' },
                { id: 'PENDING_RETURN', label: 'Return Pending Accounts' },
                { id: 'DEFERRED', label: 'Deferred' },
                { id: 'RETURNED', label: 'Returned & Cleared' },
              ].map((f) => (
                <button
                  key={f.id}
                  onClick={() => setEnhancedFilter(f.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer transition-all ${
                    enhancedFilter === f.id
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {loadingEnhanced ? (
              <div className="py-12 flex justify-center">
                <Loader2 className="animate-spin text-indigo-600" size={28} />
              </div>
            ) : enhancedOverview.credits.length === 0 ? (
              <div className="py-12 text-center text-xs font-bold text-slate-400">
                No enhanced petty cash records match this filter.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 text-left">
                      <th className="py-2.5 px-2">Employee</th>
                      <th className="py-2.5 px-2">Credited On</th>
                      <th className="py-2.5 px-2 text-right">Enhanced Amt</th>
                      <th className="py-2.5 px-2 text-right">Outstanding</th>
                      <th className="py-2.5 px-2">Current Stage &amp; Employee Choice</th>
                      <th className="py-2.5 px-2">Return Deadline</th>
                      <th className="py-2.5 px-2 text-right">Penalty ({pcSettings.penaltyRatePercent}%/d)</th>
                      <th className="py-2.5 px-2 text-right">Total Payable Back</th>
                      <th className="py-2.5 px-2 text-right">View</th>
                    </tr>
                  </thead>
                  <tbody>
                    {enhancedOverview.credits.map((c) => {
                      const emp = c.employee || {};
                      const unpaidPen = c.unpaidPenalty ?? Math.max(0, Number(c.totalPenalty || 0) - Number(c.penaltyPaid || 0));
                      const totalReturnable = c.totalReturnableAmount ?? (Number(c.outstandingAmount || 0) + unpaidPen);
                      const userChoice = c.decision?.lastChoice
                        || (c.status === 'RETURN_AWAITING_CLAIM_PAYMENT' ? 'RETURN' : null)
                        || (c.status === 'DEFER_PENDING_RM' || c.status === 'DEFERRED' ? 'DEFER' : null);
                      const statusLabel =
                        c.status === 'RETURNED'
                          ? 'Returned & Cleared'
                          : c.status === 'RETURN_REQUEST_PENDING_ACCOUNTS'
                            ? 'Return Submitted (In Return Requests)'
                            : c.status === 'DEFER_PENDING_RM'
                              ? 'Defer Requested (Waiting RM)'
                              : c.status === 'DEFERRED'
                                ? 'Defer Approved by RM'
                                : c.status === 'RETURN_AWAITING_CLAIM_PAYMENT'
                                  ? 'Return Chosen (After Lodging Paid)'
                                  : c.status === 'AWAITING_LODGING_DECISION'
                                    ? 'Waiting for Lodging Claim'
                                    : c.isOverdue
                                      ? 'Overdue — Daily Penalty Active'
                                      : 'Return Due (Within Grace Period)';
                      const badgeCls =
                        c.status === 'RETURNED'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : c.status === 'RETURN_REQUEST_PENDING_ACCOUNTS'
                            ? 'bg-cyan-50 text-cyan-700 border-cyan-200'
                            : c.isOverdue
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : c.status === 'DEFERRED' || c.status === 'DEFER_PENDING_RM'
                                ? 'bg-purple-50 text-purple-700 border-purple-200'
                                : 'bg-amber-50 text-amber-700 border-amber-200';
                      return (
                        <tr key={c._id} className="border-b border-slate-100 hover:bg-slate-50/70">
                          <td className="py-2.5 px-2">
                            <div className="font-extrabold text-slate-900">{emp.name || 'Employee'}</div>
                            <div className="text-[10px] text-slate-500">
                              {emp.employeeIdCode || ''}{emp.department ? ` • ${emp.department}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-2 text-slate-600 whitespace-nowrap">{fmtDate(c.creditedAt)}</td>
                          <td className="py-2.5 px-2 text-right font-extrabold text-slate-800">{fmtINR(c.creditedAmount)}</td>
                          <td className="py-2.5 px-2 text-right font-extrabold text-indigo-700">{fmtINR(c.outstandingAmount)}</td>
                          <td className="py-2.5 px-2">
                            <span className={`inline-block px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${badgeCls}`}>
                              {statusLabel}
                            </span>
                            {userChoice && (
                              <div className="mt-1">
                                <span
                                  className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-extrabold border ${
                                    userChoice === 'RETURN'
                                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                      : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                                  }`}
                                >
                                  Choice: {userChoice}{c.decision?.lodgingClaimNumber ? ` (#${c.decision.lodgingClaimNumber})` : ''}
                                </span>
                              </div>
                            )}
                            {c.status === 'RETURN_REQUEST_PENDING_ACCOUNTS' && (
                              <div className="text-[10px] text-cyan-700 font-bold mt-0.5">
                                Penalty paused while pending in Return Requests
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-2 whitespace-nowrap">
                            {c.returnDeadlineAt ? (
                              <span className={`font-extrabold ${c.isOverdue ? 'text-rose-600' : 'text-slate-700'}`}>
                                {fmtDate(c.returnDeadlineAt)}{c.isOverdue ? ' (OVERDUE)' : ''}
                              </span>
                            ) : '—'}
                          </td>
                          <td className={`py-2.5 px-2 text-right font-extrabold ${unpaidPen > 0 ? 'text-rose-600' : 'text-slate-400'}`}>
                            {fmtINR(unpaidPen)}
                            {c.status === 'RETURNED' && c.totalPenalty > 0 && (
                              <div className="text-[10px] font-bold text-emerald-600">Cleared</div>
                            )}
                          </td>
                          <td className={`py-2.5 px-2 text-right font-extrabold ${unpaidPen > 0 ? 'text-rose-700' : 'text-slate-800'}`}>
                            {fmtINR(totalReturnable)}
                          </td>
                          <td className="py-2.5 px-2 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                onClick={() => openEmployeeEnhancedHistory(c.employeeId, emp)}
                                className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 font-extrabold text-[11px] cursor-pointer"
                              >
                                Details
                              </button>
                              {c.status === 'RETURN_REQUEST_PENDING_ACCOUNTS' && (
                                <button
                                  onClick={() => setTab('return_requests')}
                                  className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 font-extrabold text-[11px] cursor-pointer"
                                >
                                  Open Return Tab
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Section 2: Defer Requests (Approved / Rejected / Pending) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
            <div className="mb-3">
              <h3 className="text-sm font-extrabold text-slate-900">
                Defer Requests — Approval &amp; Rejection Log ({(enhancedOverview.deferRequests || []).length})
              </h3>
              <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
                Shows all employee Defer requests decided by Reporting Managers (Approved, Rejected, or Pending RM review).
              </p>
            </div>
            {(enhancedOverview.deferRequests || []).length === 0 ? (
              <p className="text-xs font-bold text-slate-400">No defer requests recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 text-left">
                      <th className="py-2 px-2">Employee</th>
                      <th className="py-2 px-2">Lodging Claim</th>
                      <th className="py-2 px-2 text-right">Enhanced Amt</th>
                      <th className="py-2 px-2">Decision</th>
                      <th className="py-2 px-2">Reporting Manager</th>
                      <th className="py-2 px-2">Date</th>
                      <th className="py-2 px-2">Reason / RM Remarks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(enhancedOverview.deferRequests || []).map((d) => {
                      const dSt = String(d.status || 'PENDING').toUpperCase();
                      const dBadge =
                        dSt === 'APPROVED'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : dSt === 'REJECTED'
                            ? 'bg-rose-50 text-rose-700 border-rose-200'
                            : 'bg-amber-50 text-amber-700 border-amber-200';
                      const dLabel = dSt === 'APPROVED' ? 'Approved' : dSt === 'REJECTED' ? 'Rejected' : 'Pending RM';
                      return (
                        <tr key={d._id} className="border-b border-slate-100">
                          <td className="py-2 px-2 font-extrabold text-slate-900">
                            {d.employee?.name || 'Employee'} <span className="text-slate-400 font-normal">({d.employee?.employeeIdCode || ''})</span>
                          </td>
                          <td className="py-2 px-2 font-bold text-indigo-600">{d.lodgingClaimNumber || '—'}</td>
                          <td className="py-2 px-2 text-right font-extrabold text-purple-700">{fmtINR(d.outstandingAmount)}</td>
                          <td className="py-2 px-2">
                            <span className={`inline-block px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${dBadge}`}>
                              {dLabel}
                            </span>
                          </td>
                          <td className="py-2 px-2 font-bold text-slate-700">{d.decidedByName || d.reportingManagerName || '—'}</td>
                          <td className="py-2 px-2 text-slate-500 whitespace-nowrap">{fmtDate(d.decidedAt || d.createdAt)}</td>
                          <td className="py-2 px-2 text-slate-600">{d.reason || '—'}{d.decisionRemarks ? ` • RM: ${d.decisionRemarks}` : ''}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Section 3: Enhanced Return Requests (Approved / Rejected / Pending) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">
                  Enhanced Return Requests — Approval &amp; Rejection Log ({(enhancedOverview.returnRequests || []).length})
                </h3>
                <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
                  Read-only status of all Enhanced Petty Cash returns (Enhanced + Penalty). Approve or reject pending returns from the <strong>Return Requests</strong> tab.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTab('return_requests')}
                className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-indigo-50 text-indigo-700 border border-slate-200 text-xs font-extrabold whitespace-nowrap cursor-pointer"
              >
                Manage in Return Requests →
              </button>
            </div>
            {(enhancedOverview.returnRequests || []).length === 0 ? (
              <p className="text-xs font-bold text-slate-400">No enhanced return requests submitted yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 text-left">
                      <th className="py-2 px-2">Employee</th>
                      <th className="py-2 px-2 text-right">Return Amount</th>
                      <th className="py-2 px-2">Decision</th>
                      <th className="py-2 px-2">Reviewed By</th>
                      <th className="py-2 px-2">Date</th>
                      <th className="py-2 px-2">Remarks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(enhancedOverview.returnRequests || []).map((r) => {
                      const rSt = String(r.status || 'PENDING').toUpperCase();
                      const rBadge =
                        rSt === 'APPROVED' || rSt === 'PROCESSED'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : rSt === 'REJECTED'
                            ? 'bg-rose-50 text-rose-700 border-rose-200'
                            : 'bg-amber-50 text-amber-700 border-amber-200';
                      const rLabel =
                        rSt === 'APPROVED' || rSt === 'PROCESSED'
                          ? 'Approved'
                          : rSt === 'REJECTED'
                            ? 'Rejected'
                            : 'Pending (Act in Return Requests)';
                      return (
                        <tr key={r._id} className="border-b border-slate-100">
                          <td className="py-2 px-2 font-extrabold text-slate-900">
                            {r.employee?.name || 'Employee'} <span className="text-slate-400 font-normal">({r.employee?.employeeIdCode || ''})</span>
                          </td>
                          <td className="py-2 px-2 text-right">
                            <div className="font-extrabold text-slate-900">{fmtINR(r.requestedAmount)}</div>
                            {Number(r.penaltyAmount || 0) > 0 && (
                              <div className="text-[10px] font-bold text-rose-600">
                                Enhanced {fmtINR(r.enhancedPrincipal)} + Penalty {fmtINR(r.penaltyAmount)}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-2">
                            <span className={`inline-block px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${rBadge}`}>
                              {rLabel}
                            </span>
                          </td>
                          <td className="py-2 px-2 font-bold text-slate-700">{r.reviewedByName || '—'}</td>
                          <td className="py-2 px-2 text-slate-500 whitespace-nowrap">{fmtDate(r.reviewedAt || r.createdAt)}</td>
                          <td className="py-2 px-2 text-slate-600">
                            {r.accountsRemarks || r.reviewRemarks || r.remarks || '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 1: EMPLOYEE WALLETS */}
      {tab === 'wallets' && (
        <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200 p-3.5 sm:p-5 space-y-4 shadow-xs min-w-0">
          <div className="flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-3">
            <div className="relative w-full xl:flex-1 xl:max-w-sm">
              <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={walletSearch}
                onChange={(e) => setWalletSearch(e.target.value)}
                placeholder="Search employee name, ID or department…"
                className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-wrap items-center gap-2">
              <select
                value={balanceFilter}
                onChange={(e) => setBalanceFilter(e.target.value)}
                className="w-full lg:w-auto px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700"
              >
                <option value="">All Balances</option>
                <option value="negative">Negative Balance (&lt; ₹0)</option>
                <option value="positive">Positive Balance (&gt; ₹0)</option>
                <option value="zero">Zero Balance (₹0)</option>
              </select>
              <select
                value={enabledFilter}
                onChange={(e) => setEnabledFilter(e.target.value)}
                className="w-full lg:w-auto px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700"
              >
                <option value="">All Employees</option>
                <option value="true">Petty Cash Enabled</option>
                <option value="false">Petty Cash Disabled</option>
              </select>
              <button
                onClick={handleExportDashboardExcel}
                disabled={exportingDashboard}
                className="w-full lg:w-auto flex items-center justify-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-xl font-extrabold text-xs cursor-pointer whitespace-nowrap shadow-xs transition-colors"
                title="Download Petty Cash Dashboard in Excel format"
              >
                {exportingDashboard ? <Loader2 size={14} className="animate-spin shrink-0" /> : <Download size={14} className="shrink-0" />}
                <span>Dashboard Excel</span>
              </button>
              <button
                onClick={() => handleExportEmployeeLedgerExcel(null)}
                disabled={exportingLedgers}
                className="w-full lg:w-auto flex items-center justify-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-xl font-extrabold text-xs cursor-pointer whitespace-nowrap shadow-xs transition-colors"
                title="Download Excel workbook containing all employee ledgers"
              >
                {exportingLedgers ? <Loader2 size={14} className="animate-spin shrink-0" /> : <Download size={14} className="shrink-0" />}
                <span>All Ledgers Excel</span>
              </button>
            </div>
          </div>

          {/* Mobile Stacked Wallet Cards (< md) */}
          <div className="md:hidden space-y-3">
            {loadingWallets ? (
              <div className="py-10 text-center text-slate-400 text-xs rounded-2xl border border-slate-200">
                <Loader2 className="animate-spin inline mr-2" size={18} /> Loading employee wallets…
              </div>
            ) : wallets.length === 0 ? (
              <div className="py-10 text-center text-slate-400 font-bold text-xs rounded-2xl border border-slate-200">
                No employee wallets match the filter.
              </div>
            ) : (
              wallets.map((w) => (
                <div key={`m_${w._id}`} className="rounded-2xl border border-slate-200 p-3.5 space-y-3 bg-slate-50/40">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-extrabold text-sm text-slate-900 break-words">{w.employee?.name || '—'}</div>
                      <div className="text-[11px] font-semibold text-slate-500 break-words">
                        {w.employee?.employeeIdCode || '—'}{w.employee?.department ? ` · ${w.employee.department}` : ''}
                      </div>
                    </div>
                    {canManage ? (
                      <button
                        onClick={() => handleToggleEnabled(w)}
                        className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-extrabold cursor-pointer transition-all whitespace-nowrap ${w.enabled
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                            : 'bg-slate-100 text-slate-500 border border-slate-200 hover:bg-slate-200'
                          }`}
                        title="Click to toggle whether this employee's claims are deducted from petty cash"
                      >
                        {w.enabled ? 'ON (Active)' : 'OFF'}
                      </button>
                    ) : (
                      <span
                        className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-extrabold whitespace-nowrap ${w.enabled
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-slate-100 text-slate-500 border border-slate-200'
                          }`}
                      >
                        {w.enabled ? 'ON (Active)' : 'OFF'}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-white rounded-xl border border-slate-200 p-2.5">
                      <div className="text-[10px] font-bold text-slate-400">Base Limit</div>
                      {canManage ? (
                        <button
                          onClick={() =>
                            setBaseLimitModal({
                              wallet: w,
                              baseLimit: String(w.baseLimit ?? 0),
                              reason: '',
                            })
                          }
                          className="mt-1 font-extrabold text-xs text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200 px-2 py-0.5 rounded-lg cursor-pointer"
                        >
                          {fmtINR(w.baseLimit)}
                        </button>
                      ) : (
                        <span className="inline-block mt-1 font-extrabold text-xs text-teal-700 bg-teal-50 border border-teal-200 px-2 py-0.5 rounded-lg">
                          {fmtINR(w.baseLimit)}
                        </span>
                      )}
                    </div>
                    <div className="bg-white rounded-xl border border-slate-200 p-2.5">
                      <div className="text-[10px] font-bold text-slate-400">Petty Cash Balance</div>
                      <div className={`mt-1 font-extrabold text-sm ${w.negative ? 'text-rose-600' : 'text-slate-900'}`}>
                        {fmtINR(w.balance)}
                      </div>
                    </div>
                  </div>

                  <div className={`grid gap-1.5 ${canManage ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2'}`}>
                    {canManage && (
                      <>
                        <button
                          onClick={() =>
                            setBaseLimitModal({
                              wallet: w,
                              baseLimit: String(w.baseLimit ?? 0),
                              reason: '',
                            })
                          }
                          className="px-2.5 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg font-extrabold text-[11px] cursor-pointer text-center"
                        >
                          Base Limit
                        </button>
                        <button
                          onClick={() =>
                            setAdjustModal({
                              wallet: w,
                              direction: 'CR',
                              amount: '',
                              reason: '',
                              confirmStep: false,
                              key: newKey('adj'),
                            })
                          }
                          className="px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg font-extrabold text-[11px] cursor-pointer text-center"
                        >
                          Adjust
                        </button>
                      </>
                    )}
                    <button
                      onClick={() => openEmployeeHistory(w)}
                      className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-lg font-bold text-[11px] cursor-pointer text-center"
                    >
                      Ledger
                    </button>
                    <button
                      onClick={() => handleExportEmployeeLedgerExcel(w)}
                      disabled={exportingEmpLedgerId === String(w.employee?._id || w.employeeId)}
                      title={`Download ${w.employee?.name || 'Employee'} Ledger Excel`}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg font-extrabold text-[11px] cursor-pointer disabled:opacity-50"
                    >
                      {exportingEmpLedgerId === String(w.employee?._id || w.employeeId) ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Download size={12} />
                      )}
                      <span>Excel</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Desktop / Tablet Table (md+) */}
          <div className="hidden md:block w-full max-w-full overflow-x-auto rounded-2xl border border-slate-200">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-extrabold tracking-wider text-slate-500">
                  <th className="py-3 px-2.5 lg:px-3.5 whitespace-nowrap">Employee</th>
                  <th className="py-3 px-2.5 lg:px-3 whitespace-nowrap">Department</th>
                  <th className="py-3 px-2.5 lg:px-3 text-center whitespace-nowrap">Wallet Status</th>
                  <th className="py-3 px-2.5 lg:px-3 text-right whitespace-nowrap">Base Limit</th>
                  <th className="py-3 px-2.5 lg:px-3 text-right whitespace-nowrap">Petty Cash Balance</th>
                  <th className="py-3 px-2.5 lg:px-3.5 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {loadingWallets ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      <Loader2 className="animate-spin inline mr-2" size={18} /> Loading employee wallets…
                    </td>
                  </tr>
                ) : wallets.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400 font-bold">No employee wallets match the filter.</td>
                  </tr>
                ) : (
                  wallets.map((w) => (
                    <tr key={w._id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 lg:py-3 px-2.5 lg:px-3.5 whitespace-nowrap">
                        <div className="font-extrabold text-slate-900">{w.employee?.name || '—'}</div>
                        <div className="text-[11px] font-semibold text-slate-400">{w.employee?.employeeIdCode || '—'}</div>
                      </td>
                      <td className="py-2.5 lg:py-3 px-2.5 lg:px-3 font-semibold text-slate-600 whitespace-nowrap">
                        {w.employee?.department || '—'}
                      </td>
                      <td className="py-2.5 lg:py-3 px-2.5 lg:px-3 text-center whitespace-nowrap">
                        {canManage ? (
                          <button
                            onClick={() => handleToggleEnabled(w)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold cursor-pointer transition-all whitespace-nowrap ${w.enabled
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                                : 'bg-slate-100 text-slate-500 border border-slate-200 hover:bg-slate-200'
                              }`}
                            title="Click to toggle whether this employee's claims are deducted from petty cash"
                          >
                            {w.enabled ? 'ON (Active)' : 'OFF'}
                          </button>
                        ) : (
                          <span
                            className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold whitespace-nowrap ${w.enabled
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-slate-100 text-slate-500 border border-slate-200'
                              }`}
                          >
                            {w.enabled ? 'ON (Active)' : 'OFF'}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 lg:py-3 px-2.5 lg:px-3 text-right whitespace-nowrap">
                        {canManage ? (
                          <button
                            onClick={() =>
                              setBaseLimitModal({
                                wallet: w,
                                baseLimit: String(w.baseLimit ?? 0),
                                reason: '',
                              })
                            }
                            title="Click to update Base Limit (Accounts Admin / Super Admin)"
                            className="font-extrabold text-xs text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200 px-2.5 py-1 rounded-lg cursor-pointer transition-all whitespace-nowrap"
                          >
                            {fmtINR(w.baseLimit)}
                          </button>
                        ) : (
                          <span className="font-extrabold text-xs text-teal-700 bg-teal-50 border border-teal-200 px-2.5 py-1 rounded-lg whitespace-nowrap">
                            {fmtINR(w.baseLimit)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 lg:py-3 px-2.5 lg:px-3 text-right whitespace-nowrap">
                        <span className={`font-extrabold text-sm ${w.negative ? 'text-rose-600' : 'text-slate-900'}`}>
                          {fmtINR(w.balance)}
                        </span>
                      </td>
                      <td className="py-2.5 lg:py-3 px-2.5 lg:px-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1 lg:gap-1.5">
                          {canManage && (
                            <>
                              <button
                                onClick={() =>
                                  setBaseLimitModal({
                                    wallet: w,
                                    baseLimit: String(w.baseLimit ?? 0),
                                    reason: '',
                                  })
                                }
                                className="px-2 lg:px-2.5 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg font-extrabold text-[11px] cursor-pointer whitespace-nowrap transition-colors"
                              >
                                Base Limit
                              </button>
                              <button
                                onClick={() =>
                                  setAdjustModal({
                                    wallet: w,
                                    direction: 'CR',
                                    amount: '',
                                    reason: '',
                                    confirmStep: false,
                                    key: newKey('adj'),
                                  })
                                }
                                className="px-2 lg:px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg font-extrabold text-[11px] cursor-pointer whitespace-nowrap transition-colors"
                              >
                                Adjust
                              </button>
                            </>
                          )}
                          <button
                            onClick={() => openEmployeeHistory(w)}
                            className="px-2 lg:px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-lg font-bold text-[11px] cursor-pointer whitespace-nowrap transition-colors"
                          >
                            Ledger
                          </button>
                          <button
                            onClick={() => handleExportEmployeeLedgerExcel(w)}
                            disabled={exportingEmpLedgerId === String(w.employee?._id || w.employeeId)}
                            title={`Download ${w.employee?.name || 'Employee'} Ledger Excel`}
                            className="inline-flex items-center gap-1 px-2 lg:px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg font-extrabold text-[11px] cursor-pointer whitespace-nowrap transition-colors disabled:opacity-50"
                          >
                            {exportingEmpLedgerId === String(w.employee?._id || w.employeeId) ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <Download size={12} />
                            )}
                            <span>Excel</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {walletPage.pages > 1 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-2 pt-2 text-xs font-bold text-slate-500">
              <span>Page {walletPage.page} of {walletPage.pages} ({walletPage.total} employees)</span>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={walletPage.page <= 1}
                  onClick={() => loadWallets(walletPage.page - 1)}
                  className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  disabled={walletPage.page >= walletPage.pages}
                  onClick={() => loadWallets(walletPage.page + 1)}
                  className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ENHANCEMENT REQUESTS */}
      {tab === 'requests' && (
        <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200 p-3.5 sm:p-5 space-y-4 shadow-xs min-w-0">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(canConfigureRules
                ? [
                    { key: 'ALL', label: 'ALL' },
                    { key: 'PENDING', label: 'PENDING (ACCOUNTS)' },
                    { key: 'PENDING_RM_APPROVAL', label: 'AWAITING RM' },
                    { key: 'PENDING_VP_APPROVAL', label: 'AWAITING DEPT. VP' },
                    { key: 'AWAITING_EMPLOYEE_ACCEPTANCE', label: 'AWAITING ACCEPT' },
                    { key: 'FULFILLED', label: 'FULFILLED' },
                    { key: 'REJECTED', label: 'REJECTED' },
                  ]
                : [
                    { key: 'ALL', label: 'ALL' },
                    { key: 'PENDING', label: 'PENDING' },
                    { key: 'FULFILLED', label: 'FULFILLED' },
                    { key: 'REJECTED', label: 'REJECTED' },
                  ]
              ).map((s) => (
                <button
                  key={s.key}
                  onClick={() => setRequestStatus(s.key)}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-[11px] sm:text-xs font-extrabold cursor-pointer transition-colors ${requestStatus === s.key ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
            {canConfigureRules && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={requestProviderFilter}
                  onChange={(e) => setRequestProviderFilter(e.target.value)}
                  className="w-full sm:w-auto px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700"
                >
                  <option value="ALL">All Providers</option>
                  <option value="COMPANY">Company (Accounts)</option>
                  <option value="TEAM_LEAD">Team Lead</option>
                </select>
              </div>
            )}
          </div>

          <div className="w-full max-w-full overflow-x-auto rounded-2xl border border-slate-200">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-extrabold tracking-wider text-slate-500">
                  <th className="py-3 px-3.5 whitespace-nowrap">Date</th>
                  <th className="py-3 px-3 whitespace-nowrap">Employee</th>
                  <th className="py-3 px-3 whitespace-nowrap">Advance Provider</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Base Limit</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Balance</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Requested</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Approved</th>
                  <th className="py-3 px-3">Reason & Remark</th>
                  <th className="py-3 px-3 text-center whitespace-nowrap">Status</th>
                  <th className="py-3 px-3.5 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {loadingRequests ? (
                  <tr><td colSpan={10} className="py-10 text-center text-slate-400"><Loader2 className="animate-spin inline mr-2" size={18} /> Loading…</td></tr>
                ) : requests.length === 0 ? (
                  <tr><td colSpan={10} className="py-10 text-center text-slate-400 font-bold">No enhancement requests in this status.</td></tr>
                ) : (
                  requests.map((r) => {
                    const isTL = r.providerType === 'TEAM_LEAD';
                    const tlName = r.providerEmployee?.name || r.providerEmployeeName || 'Team Lead';
                    const tlCode = r.providerEmployee?.employeeIdCode;
                    const vpSlots = Array.isArray(r.vpApproval?.approvers) ? r.vpApproval.approvers : [];
                    const isMultiVpReq = vpSlots.length > 1;
                    const vpApprovedCnt = isMultiVpReq
                      ? vpSlots.filter((s) => String(s?.status || '').toUpperCase() === 'APPROVED').length
                      : 0;
                    const statusLabel = r.status === 'AWAITING_EMPLOYEE_ACCEPTANCE'
                      ? 'AWAITING ACCEPT'
                      : r.status === 'PENDING_RM_APPROVAL'
                        ? (r.sameRmAndVp ? 'AWAITING RM & VP' : 'AWAITING RM')
                        : r.status === 'PENDING_VP_APPROVAL'
                          ? (isMultiVpReq ? `AWAITING VPs (${vpApprovedCnt}/${vpSlots.length})` : 'AWAITING DEPT. VP')
                          : (r.status === 'PENDING' && isTL ? 'PENDING (TL)' : r.status);
                    return (
                      <tr key={r._id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3 px-3.5 text-slate-500 font-semibold whitespace-nowrap">{fmtDate(r.createdAt)}</td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-extrabold text-slate-900">{r.employee?.name || '—'}</div>
                          <div className="text-[11px] text-slate-400 font-semibold">
                            {r.employee?.employeeIdCode || '—'}{r.employee?.department ? ` · ${r.employee.department}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {isTL ? (
                            <div>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-purple-50 text-purple-700 border border-purple-200">
                                Team Lead
                              </span>
                              <div className="font-bold text-slate-800 mt-0.5">{tlName}</div>
                              {tlCode && <div className="text-[10px] text-slate-400 font-semibold">{tlCode}</div>}
                            </div>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-indigo-50 text-indigo-700 border border-indigo-200">
                              Company (Accounts)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-extrabold text-teal-700 whitespace-nowrap">
                          {fmtINR(r.walletBaseLimit)}
                        </td>
                        <td className={`py-3 px-3 text-right font-extrabold whitespace-nowrap ${r.walletBalance < 0 ? 'text-rose-600' : 'text-slate-700'}`}>
                          {fmtINR(r.walletBalance)}
                        </td>
                        <td className="py-3 px-3 text-right font-extrabold text-emerald-700 whitespace-nowrap">+{fmtINR(r.requestedAmount)}</td>
                        <td className="py-3 px-3 text-right font-bold text-emerald-700 whitespace-nowrap">{r.approvedAmount ? `+${fmtINR(r.approvedAmount)}` : '—'}</td>
                        <td className="py-3 px-3 min-w-[180px] max-w-[260px]">
                          <div className="font-semibold text-slate-800 break-words">{r.reason}</div>
                          {isTL && r.tlRemarks && (
                            <div className="text-[11px] text-purple-700 font-semibold mt-0.5 break-words">Team Lead: {r.tlRemarks}</div>
                          )}
                          {!isTL && r.remarks && (
                            <div className="text-[11px] text-indigo-600 font-semibold mt-0.5 break-words">Accounts: {r.remarks}</div>
                          )}
                          {!isTL && isMultiVpReq && (
                            <div className="flex flex-wrap gap-1 mt-1">
                              {vpSlots.map((slot, sIdx) => {
                                const st = String(slot?.status || 'PENDING').toUpperCase();
                                return (
                                  <span
                                    key={`${r._id}_vps_${sIdx}`}
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                      st === 'APPROVED'
                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                        : st === 'REJECTED'
                                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                                          : 'bg-amber-50 text-amber-700 border-amber-200'
                                    }`}
                                    title={slot?.remarks || ''}
                                  >
                                    {st === 'APPROVED' ? '✓' : st === 'REJECTED' ? '✕' : '⏳'} {slot?.approverName || 'VP'}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                          {Array.isArray(r.tlProofs) && r.tlProofs.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-1">
                              {r.tlProofs.map((url, idx) => (
                                <a
                                  key={`${r._id}_tlp_${idx}`}
                                  href={getViewableProofUrl(url, `TL_Proof_${idx + 1}.pdf`)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => openProofDocument(url, `TL_Proof_${idx + 1}.pdf`, e)}
                                  className="text-[10px] font-bold text-purple-700 bg-purple-50 border border-purple-200 px-2 py-0.5 rounded hover:bg-purple-100 whitespace-nowrap"
                                >
                                  Proof #{idx + 1}
                                </a>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <span className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold whitespace-nowrap ${r.status === 'FULFILLED'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : r.status === 'REJECTED'
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : r.status === 'AWAITING_EMPLOYEE_ACCEPTANCE'
                                  ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                                  : 'bg-amber-50 text-amber-700 border border-amber-200'
                            }`}>
                            {statusLabel}
                          </span>
                        </td>
                        <td className="py-3 px-3.5 text-right whitespace-nowrap">
                          {!isTL && (r.status === 'PENDING_RM_APPROVAL' || r.status === 'PENDING_VP_APPROVAL') ? (
                            canConfigureRules ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  onClick={() => setRequestModal({ req: r, mode: 'approve', stage: 'RM_VP', approvedAmount: String(r.requestedAmount), remarks: '' })}
                                  className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-extrabold text-[11px] cursor-pointer whitespace-nowrap transition-colors"
                                >
                                  {r.status === 'PENDING_RM_APPROVAL' ? (r.sameRmAndVp ? 'Approve (RM & VP)' : 'Approve (RM)') : 'Approve (VP)'}
                                </button>
                                <button
                                  onClick={() => setRequestModal({ req: r, mode: 'reject', stage: 'RM_VP', approvedAmount: '', remarks: '' })}
                                  className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg font-extrabold text-[11px] cursor-pointer whitespace-nowrap transition-colors"
                                >
                                  Reject
                                </button>
                              </div>
                            ) : (
                              <span className="text-[11px] font-semibold text-amber-600">
                                {r.status === 'PENDING_RM_APPROVAL' ? 'Awaiting RM' : 'Awaiting Dept. VP'}
                              </span>
                            )
                          ) : !isTL && r.status === 'PENDING' ? (
                            canManage ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  onClick={() => setRequestModal({ req: r, mode: 'approve', stage: 'ACCOUNTS', approvedAmount: String(r.requestedAmount), remarks: '' })}
                                  className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-extrabold text-[11px] cursor-pointer whitespace-nowrap transition-colors"
                                >
                                  Approve
                                </button>
                                <button
                                  onClick={() => setRequestModal({ req: r, mode: 'reject', stage: 'ACCOUNTS', approvedAmount: '', remarks: '' })}
                                  className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg font-extrabold text-[11px] cursor-pointer whitespace-nowrap transition-colors"
                                >
                                  Reject
                                </button>
                              </div>
                            ) : (
                              <span className="text-[11px] font-semibold text-amber-600">With Accounts</span>
                            )
                          ) : isTL && r.status === 'PENDING' && canConfigureRules ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                onClick={() => setRequestModal({ req: r, mode: 'approve', stage: 'TEAM_LEAD', approvedAmount: String(r.requestedAmount), remarks: '' })}
                                className="px-2.5 py-1.5 bg-purple-600 hover:bg-purple-700 text-white rounded-lg font-extrabold text-[11px] cursor-pointer whitespace-nowrap transition-colors"
                              >
                                Approve (TL)
                              </button>
                              <button
                                onClick={() => setRequestModal({ req: r, mode: 'reject', stage: 'TEAM_LEAD', approvedAmount: '', remarks: '' })}
                                className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg font-extrabold text-[11px] cursor-pointer whitespace-nowrap transition-colors"
                              >
                                Reject
                              </button>
                            </div>
                          ) : isTL ? (
                            <span className="text-[11px] font-semibold text-purple-600">
                              {r.status === 'PENDING'
                                ? 'With Team Lead'
                                : r.status === 'AWAITING_EMPLOYEE_ACCEPTANCE'
                                  ? 'With Employee'
                                  : r.status === 'FULFILLED'
                                    ? 'Transferred'
                                    : 'Rejected by TL'}
                            </span>
                          ) : (
                            <span className="text-[11px] font-semibold text-slate-400">Reviewed</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: PETTY CASH RETURN REQUESTS */}
      {tab === 'return_requests' && (
        <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200 p-3.5 sm:p-5 space-y-4 shadow-xs min-w-0">
          <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {['ALL', 'PENDING', 'APPROVED', 'REJECTED'].map((s) => (
                <button
                  key={s}
                  onClick={() => setReturnRequestStatus(s)}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-[11px] sm:text-xs font-extrabold cursor-pointer transition-colors ${returnRequestStatus === s ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                >
                  {s}
                </button>
              ))}
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <select
                value={returnRecipientFilter}
                onChange={(e) => setReturnRecipientFilter(e.target.value)}
                className="w-full sm:w-auto px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700"
              >
                <option value="ALL">All Recipients</option>
                <option value="COMPANY">Company (Accounts)</option>
                <option value="TEAM_LEAD">Team Lead</option>
              </select>
              <div className="relative w-full sm:w-64">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={returnSearch}
                  onChange={(e) => setReturnSearch(e.target.value)}
                  placeholder="Search employee name, ID or department…"
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>
          </div>

          <div className="w-full max-w-full overflow-x-auto rounded-2xl border border-slate-200">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-extrabold tracking-wider text-slate-500">
                  <th className="py-3 px-3.5 whitespace-nowrap">Date</th>
                  <th className="py-3 px-3 whitespace-nowrap">Employee</th>
                  <th className="py-3 px-3 whitespace-nowrap">Return To</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Base Limit</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Balance</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Requested</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Approved</th>
                  <th className="py-3 px-3">Remark & Proof</th>
                  <th className="py-3 px-3 text-center whitespace-nowrap">Status</th>
                  <th className="py-3 px-3.5 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {loadingReturnRequests ? (
                  <tr>
                    <td colSpan={10} className="py-10 text-center text-slate-400">
                      <Loader2 className="animate-spin inline mr-2" size={18} /> Loading return requests…
                    </td>
                  </tr>
                ) : returnRequests.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-10 text-center text-slate-400 font-bold">
                      No petty cash return requests found in this status.
                    </td>
                  </tr>
                ) : (
                  returnRequests.map((r) => {
                    const displayStatus = r.status === 'PROCESSED' ? 'APPROVED' : r.status;
                    const isTL = r.recipientType === 'TEAM_LEAD';
                    const tlName = r.recipientEmployee?.name || r.recipientEmployeeName || 'Team Lead';
                    const tlCode = r.recipientEmployee?.employeeIdCode;
                    return (
                      <tr key={r._id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3 px-3.5 text-slate-500 font-semibold whitespace-nowrap">{fmtDate(r.createdAt)}</td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-extrabold text-slate-900">{r.employee?.name || '—'}</div>
                          <div className="text-[11px] font-semibold text-slate-400">
                            {r.employee?.employeeIdCode || '—'}{r.employee?.department ? ` · ${r.employee.department}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {isTL ? (
                            <div>
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-purple-50 text-purple-700 border border-purple-200">
                                Team Lead
                              </span>
                              <div className="font-bold text-slate-800 mt-0.5">{tlName}</div>
                              {tlCode && <div className="text-[10px] text-slate-400 font-semibold">{tlCode}</div>}
                            </div>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-indigo-50 text-indigo-700 border border-indigo-200">
                              Company (Accounts)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-extrabold text-teal-700 whitespace-nowrap">{fmtINR(r.walletBaseLimit)}</td>
                        <td className={`py-3 px-3 text-right font-extrabold whitespace-nowrap ${r.walletBalance < 0 ? 'text-rose-600' : 'text-slate-800'}`}>
                          {fmtINR(r.walletBalance)}
                        </td>
                        <td className="py-3 px-3 text-right font-extrabold text-rose-600 whitespace-nowrap">-{fmtINR(r.requestedAmount)}</td>
                        <td className="py-3 px-3 text-right font-bold text-rose-700 whitespace-nowrap">
                          {r.approvedAmount ? `-${fmtINR(r.approvedAmount)}` : '—'}
                        </td>
                        <td className="py-3 px-3 min-w-[180px] max-w-[260px]">
                          <div className="font-semibold text-slate-800 break-words">{r.remarks || r.employeeRemarks || r.reason}</div>
                          {Array.isArray(r.attachments) && r.attachments.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-1">
                              {r.attachments.map((att, idx) => {
                                const url = typeof att === 'string' ? att : att?.url;
                                if (!url) return null;
                                const pName = (typeof att === 'object' && att?.name) || `Proof_${idx + 1}.pdf`;
                                return (
                                  <a
                                    key={`${r._id}_att_${idx}`}
                                    href={getViewableProofUrl(att, pName)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => openProofDocument(att, pName, e)}
                                    className="text-[10px] font-bold text-indigo-600 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded hover:bg-indigo-100 whitespace-nowrap"
                                  >
                                    Proof #{idx + 1}
                                  </a>
                                );
                              })}
                            </div>
                          )}
                          {r.accountsRemarks && (
                            <div className={`text-[11px] font-semibold mt-0.5 break-words ${isTL ? 'text-purple-700' : 'text-indigo-600'}`}>
                              {isTL ? 'Team Lead' : 'Accounts'}: {r.accountsRemarks}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <span className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold whitespace-nowrap ${displayStatus === 'APPROVED'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : displayStatus === 'REJECTED'
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : 'bg-amber-50 text-amber-700 border border-amber-200'
                            }`}>
                            {displayStatus === 'PENDING' && isTL ? 'PENDING (TL)' : displayStatus}
                          </span>
                        </td>
                        <td className="py-3 px-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              onClick={() =>
                                setReturnModal({
                                  req: r,
                                  mode: 'view',
                                  approvedAmount: String(r.approvedAmount || r.requestedAmount),
                                  remarks: r.accountsRemarks || '',
                                })
                              }
                              className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                            >
                              <Eye size={12} /> View
                            </button>
                            {canManage && !isTL && displayStatus === 'PENDING' && (
                              <>
                                <button
                                  onClick={() =>
                                    setReturnModal({
                                      req: r,
                                      mode: 'approve',
                                      approvedAmount: String(r.requestedAmount),
                                      remarks: '',
                                    })
                                  }
                                  className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-extrabold text-[11px] cursor-pointer whitespace-nowrap transition-colors"
                                >
                                  Approve
                                </button>
                                <button
                                  onClick={() =>
                                    setReturnModal({
                                      req: r,
                                      mode: 'reject',
                                      approvedAmount: '',
                                      remarks: '',
                                    })
                                  }
                                  className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg font-extrabold text-[11px] cursor-pointer whitespace-nowrap transition-colors"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                            {isTL && (
                              <span className="text-[11px] font-semibold text-purple-600">
                                {displayStatus === 'PENDING' ? 'With TL' : displayStatus === 'APPROVED' ? 'Accepted' : 'Rejected'}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: LEDGER & REPORTS */}
      {tab === 'ledger' && (
        <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200 p-3.5 sm:p-5 space-y-4 shadow-xs min-w-0">
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-wrap items-center gap-2">
              <select
                value={ledgerFilter.category}
                onChange={(e) => setLedgerFilter({ ...ledgerFilter, category: e.target.value })}
                className="w-full lg:w-auto px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700"
              >
                <option value="ALL">All Categories</option>
                <option value="INITIAL_ALLOCATION">Initial Allocation</option>
                <option value="ALLOCATION_ENHANCEMENT">Enhancement (+Balance)</option>
                <option value="TEAM_LEAD_ADVANCE">Team Lead Advance</option>
                <option value="PETTY_CASH_RETURN">Petty Cash Return</option>
                <option value="EXPENSE_DEDUCTION">Expense Claim Deduction</option>
                <option value="CLAIM_SETTLEMENT">Claim Settlement</option>
                <option value="OTHER_ADJUSTMENT">Account Adjustment</option>
                <option value="REVERSAL">Reversal</option>
              </select>
              <select
                value={ledgerFilter.type}
                onChange={(e) => setLedgerFilter({ ...ledgerFilter, type: e.target.value })}
                className="w-full lg:w-auto px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700"
              >
                <option value="ALL">All Types</option>
                <option value="CREDIT">Credit</option>
                <option value="DEBIT">Debit</option>
                <option value="ADJUSTMENT">Adjustment</option>
                <option value="REVERSAL">Reversal</option>
              </select>
              <select
                value={ledgerFilter.source}
                onChange={(e) => setLedgerFilter({ ...ledgerFilter, source: e.target.value })}
                className="w-full lg:w-auto px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700"
              >
                <option value="ALL">All Sources</option>
                <option value="TOPUP">Initial Allocation</option>
                <option value="TOPUP_REQUEST">Enhancement Request Credit</option>
                <option value="TEAM_LEAD_ADVANCE_IN">Team Lead Advance Received</option>
                <option value="TEAM_LEAD_ADVANCE_OUT">Team Lead Advance Given</option>
                <option value="PETTY_CASH_RETURN">Petty Cash Return</option>
                <option value="TEAM_LEAD_RETURN_IN">Team Lead Return Received</option>
                <option value="CLAIM_SUBMIT">Claim Submission Debit</option>
                <option value="CLAIM_PAYMENT">Claim Payment Credit</option>
                <option value="CLAIM_REJECT">Claim Rejection Reversal</option>
                <option value="MANUAL">Account Adjustment</option>
                <option value="REVERSAL">Admin Reversal</option>
              </select>
              <input
                type="date"
                value={ledgerFilter.from}
                onChange={(e) => setLedgerFilter({ ...ledgerFilter, from: e.target.value })}
                className="w-full lg:w-auto px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700"
              />
              <input
                type="date"
                value={ledgerFilter.to}
                onChange={(e) => setLedgerFilter({ ...ledgerFilter, to: e.target.value })}
                className="w-full lg:w-auto px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700"
              />
              <label className="flex items-center gap-1.5 text-xs font-bold text-slate-600 px-2 py-1 cursor-pointer whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={ledgerFilter.claimLinked}
                  onChange={(e) => setLedgerFilter({ ...ledgerFilter, claimLinked: e.target.checked })}
                />
                Claim-linked only
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => handleExportEmployeeLedgerExcel(null)}
                disabled={exportingLedgers}
                className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-xl font-extrabold text-xs cursor-pointer whitespace-nowrap"
              >
                {exportingLedgers ? <Loader2 size={14} className="animate-spin shrink-0" /> : <Download size={14} className="shrink-0" />}
                <span>All Ledgers Excel</span>
              </button>
              <button
                onClick={handleExportCSV}
                className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-extrabold text-xs cursor-pointer whitespace-nowrap"
              >
                <Download size={14} className="shrink-0" /> Export CSV
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3 bg-slate-50 p-3.5 rounded-2xl border border-slate-200 text-xs">
            <div><span className="font-bold text-slate-500">Filtered Credits:</span> <span className="font-extrabold text-emerald-600 ml-1">{fmtINR(ledgerTotals.credit)}</span></div>
            <div><span className="font-bold text-slate-500">Filtered Debits:</span> <span className="font-extrabold text-rose-600 ml-1">{fmtINR(ledgerTotals.debit)}</span></div>
            <div><span className="font-bold text-slate-500">Filtered Net Change:</span> <span className="font-extrabold text-slate-900 ml-1">{fmtINR(ledgerTotals.net)}</span></div>
          </div>

          <div className="w-full max-w-full overflow-x-auto rounded-2xl border border-slate-200">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-extrabold tracking-wider text-slate-500">
                  <th className="py-3 px-3.5 whitespace-nowrap">Date</th>
                  <th className="py-3 px-3 whitespace-nowrap">Employee</th>
                  <th className="py-3 px-3 whitespace-nowrap">Category</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Amount</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Base Limit</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Balance (Before → After)</th>
                  <th className="py-3 px-3">Description & Ref</th>
                  <th className="py-3 px-3 whitespace-nowrap">By</th>
                  {canReverse && <th className="py-3 px-3.5 text-right whitespace-nowrap">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {loadingLedger ? (
                  <tr><td colSpan={canReverse ? 9 : 8} className="py-10 text-center text-slate-400"><Loader2 className="animate-spin inline mr-2" size={18} /> Loading ledger…</td></tr>
                ) : ledger.length === 0 ? (
                  <tr><td colSpan={canReverse ? 9 : 8} className="py-10 text-center text-slate-400 font-bold">No ledger transactions found.</td></tr>
                ) : (
                  ledger.map((t) => {
                    const catMeta = getLedgerCategoryBadge(t);
                    const hasBaseLimit = t.baseLimitBefore !== null && t.baseLimitBefore !== undefined;
                    return (
                      <tr key={t._id} className={`hover:bg-slate-50/80 transition-colors ${catMeta.rowCls}`}>
                        <td className="py-3 px-3.5 text-slate-500 font-semibold whitespace-nowrap">{fmtDate(t.createdAt)}</td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-extrabold text-slate-900">{t.employee?.name || '—'}</div>
                          <div className="text-[11px] text-slate-400">{t.employee?.employeeIdCode || '—'}</div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-extrabold whitespace-nowrap ${catMeta.cls}`}>
                            {t.direction === 'CR' ? <ArrowDownLeft size={11} /> : <ArrowUpRight size={11} />}
                            {catMeta.label}
                          </span>
                          <div className="text-[10px] text-slate-400 font-bold mt-0.5">
                            {t.type === 'ADJUSTMENT' && (t.source === 'MANUAL' || t.source === 'ALLOCATION_ADJUSTMENT')
                              ? (t.direction === 'CR' ? 'Opening Balance (CR)' : 'Closing Balance (DR)')
                              : `${t.type} (${t.direction}) · ${t.source}`}
                          </div>
                        </td>
                        <td className={`py-3 px-3 text-right font-extrabold whitespace-nowrap ${t.direction === 'CR' ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {t.direction === 'CR' ? '+' : '-'}{fmtINR(t.amount)}
                        </td>
                        <td className="py-3 px-3 text-right font-semibold whitespace-nowrap">
                          {hasBaseLimit ? (
                            <span className={catMeta.affectsBaseLimit ? (catMeta.tone === 'rose' ? 'text-rose-700 font-extrabold' : 'text-emerald-700 font-extrabold') : 'text-slate-500'}>
                              {Number(t.baseLimitBefore) === Number(t.baseLimitAfter)
                                ? fmtINR(t.baseLimitAfter)
                                : `${fmtINR(t.baseLimitBefore)} → ${fmtINR(t.baseLimitAfter)}`}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-slate-600 whitespace-nowrap">
                          {fmtINR(t.balanceBefore)} → <span className={`font-extrabold ${t.balanceAfter < 0 ? 'text-rose-600' : 'text-slate-900'}`}>{fmtINR(t.balanceAfter)}</span>
                        </td>
                        <td className="py-3 px-3 min-w-[200px] max-w-[280px] text-slate-700 font-medium">
                          <div className="break-words">{t.description}</div>
                          {t.remarks && <div className="text-[11px] text-slate-400 break-words">Note: {t.remarks}</div>}
                          {(t.claimNumber || t.paymentReference) && (
                            <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                              {t.claimNumber && <span className="text-[10px] font-extrabold text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded">{t.claimNumber}</span>}
                              {t.paymentReference && <span className="text-[10px] font-semibold text-slate-500">Ref: {t.paymentReference}</span>}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-slate-500 font-semibold whitespace-nowrap">{t.performedByName || t.performedByRole || '—'}</td>
                        {canReverse && (
                          <td className="py-3 px-3.5 text-right whitespace-nowrap">
                            {!t.claimId && t.type !== 'REVERSAL' && !t.reversedBy ? (
                              <button
                                onClick={() => setReverseModal({ txn: t, reason: '' })}
                                className="px-2 py-1 bg-slate-100 hover:bg-rose-50 hover:text-rose-700 text-slate-600 rounded-lg font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              >
                                <RotateCcw size={11} /> Reverse
                              </button>
                            ) : t.reversedBy ? (
                              <span className="text-[10px] font-bold text-slate-400">Reversed</span>
                            ) : null}
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {ledgerPage.pages > 1 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-2 pt-2 text-xs font-bold text-slate-500">
              <span>Page {ledgerPage.page} of {ledgerPage.pages} ({ledgerPage.total} entries)</span>
              <div className="flex items-center gap-1.5">
                <button disabled={ledgerPage.page <= 1} onClick={() => loadLedger(ledgerPage.page - 1)} className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer"><ChevronLeft size={14} /></button>
                <button disabled={ledgerPage.page >= ledgerPage.pages} onClick={() => loadLedger(ledgerPage.page + 1)} className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer"><ChevronRight size={14} /></button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: ADVANCE PROVIDERS (TEAM LEADS) */}
      {tab === 'advance_providers' && (
        <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200 p-3.5 sm:p-5 space-y-4 shadow-xs min-w-0">
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-extrabold text-slate-900">Petty Cash Advance Providers (Team Leads)</h2>
              <p className="text-xs font-semibold text-slate-500 mt-0.5 leading-relaxed">
                Select employees who can provide petty cash advances to other employees (and to other Team Leads) from their own petty cash balance. Selected providers appear in the mobile Enhancement Request form and in the Enhancement Requests tab.
              </p>
            </div>
          </div>

          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="relative flex-1 md:max-w-md">
              <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={providerSearch}
                onChange={(e) => setProviderSearch(e.target.value)}
                placeholder="Search employee name, ID or department…"
                className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setProviderOnlySelected(false)}
                className={`flex-1 sm:flex-none px-3 py-2 rounded-xl text-xs font-extrabold cursor-pointer transition-colors whitespace-nowrap ${!providerOnlySelected ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
              >
                All Employees
              </button>
              <button
                onClick={() => setProviderOnlySelected(true)}
                className={`flex-1 sm:flex-none px-3 py-2 rounded-xl text-xs font-extrabold cursor-pointer transition-colors whitespace-nowrap ${providerOnlySelected ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
              >
                Selected Providers ({summary?.advanceProvidersCount || 0})
              </button>
            </div>
          </div>

          <div className="w-full max-w-full overflow-x-auto rounded-2xl border border-slate-200">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-extrabold tracking-wider text-slate-500">
                  <th className="py-3 px-3.5 whitespace-nowrap">Employee</th>
                  <th className="py-3 px-3 whitespace-nowrap">Department</th>
                  <th className="py-3 px-3 whitespace-nowrap">Designation</th>
                  <th className="py-3 px-3 text-center whitespace-nowrap">Wallet Status</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Base Limit</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Current Balance</th>
                  <th className="py-3 px-3.5 text-right whitespace-nowrap">Advance Provider (Team Lead)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {loadingProviders ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400">
                      <Loader2 className="animate-spin inline mr-2" size={18} /> Loading employees…
                    </td>
                  </tr>
                ) : providerWallets.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400 font-bold">
                      {providerOnlySelected ? 'No Advance Providers selected yet.' : 'No matching employees found.'}
                    </td>
                  </tr>
                ) : (
                  providerWallets.map((w) => {
                    const empId = String(w.employee?._id || w.employeeId);
                    const busy = togglingProviderId === empId;
                    return (
                      <tr key={w._id} className={`hover:bg-slate-50/80 transition-colors ${w.isAdvanceProvider ? 'bg-indigo-50/30' : ''}`}>
                        <td className="py-3 px-3.5 whitespace-nowrap">
                          <div className="font-extrabold text-slate-900">{w.employee?.name || '—'}</div>
                          <div className="text-[11px] font-semibold text-slate-400">{w.employee?.employeeIdCode || '—'}</div>
                        </td>
                        <td className="py-3 px-3 font-semibold text-slate-600 whitespace-nowrap">
                          {w.employee?.department || '—'}
                        </td>
                        <td className="py-3 px-3 font-semibold text-slate-600 whitespace-nowrap">
                          {w.employee?.designation || '—'}
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <span className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold ${w.enabled ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-500 border border-slate-200'}`}>
                            {w.enabled ? 'ON' : 'OFF'}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right font-extrabold text-teal-700 whitespace-nowrap">
                          {fmtINR(w.baseLimit)}
                        </td>
                        <td className={`py-3 px-3 text-right font-extrabold whitespace-nowrap ${w.negative ? 'text-rose-600' : 'text-slate-900'}`}>
                          {fmtINR(w.balance)}
                        </td>
                        <td className="py-3 px-3.5 text-right whitespace-nowrap">
                          {canManage ? (
                            <button
                              disabled={busy}
                              onClick={() => handleToggleAdvanceProvider(w)}
                              className={`px-3 py-1.5 rounded-xl text-[11px] font-extrabold cursor-pointer transition-all whitespace-nowrap ${w.isAdvanceProvider
                                  ? 'bg-indigo-600 hover:bg-rose-600 text-white shadow-xs'
                                  : 'bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-700 border border-slate-200'
                                }`}
                            >
                              {busy ? 'Saving…' : w.isAdvanceProvider ? 'Selected ✓ (Click to Remove)' : 'Select as Team Lead'}
                            </button>
                          ) : (
                            <span className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold whitespace-nowrap ${w.isAdvanceProvider ? 'bg-indigo-50 text-indigo-700 border border-indigo-200' : 'text-slate-400'}`}>
                              {w.isAdvanceProvider ? 'Selected Provider' : '—'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL: UPDATE BASE LIMIT (Accounts Admin & Super Admin only) */}
      {baseLimitModal && (
        <div className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl sm:rounded-3xl max-w-md w-full max-h-[90vh] overflow-y-auto p-4 sm:p-6 space-y-4 shadow-2xl text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">Update Base Limit</h3>
              <button onClick={() => setBaseLimitModal(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer"><X size={18} /></button>
            </div>
            <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200 space-y-1">
              <div className="font-extrabold text-slate-900">{baseLimitModal.wallet.employee?.name} ({baseLimitModal.wallet.employee?.employeeIdCode})</div>
              <div className="flex justify-between">
                <span className="text-slate-500 font-bold">Current Base Limit:</span>
                <span className="font-extrabold text-teal-700">{fmtINR(baseLimitModal.wallet.baseLimit)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 font-bold">Current Petty Cash Balance:</span>
                <span className="font-extrabold text-slate-900">{fmtINR(baseLimitModal.wallet.balance)} (Unchanged)</span>
              </div>
            </div>
            <div className="space-y-3">
              <div>
                <label className="font-bold text-slate-600 block mb-1">New Base Limit (₹) *</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={baseLimitModal.baseLimit}
                  onChange={(e) => setBaseLimitModal({ ...baseLimitModal, baseLimit: e.target.value.replace(/[^0-9]/g, '') })}
                  className="w-full px-3.5 py-2 border border-slate-200 rounded-xl font-extrabold text-sm"
                  placeholder="e.g. 5000"
                />
              </div>
              <div>
                <label className="font-bold text-slate-600 block mb-1">Remark (optional)</label>
                <input
                  type="text"
                  value={baseLimitModal.reason}
                  onChange={(e) => setBaseLimitModal({ ...baseLimitModal, reason: e.target.value })}
                  className="w-full px-3.5 py-2 border border-slate-200 rounded-xl font-semibold"
                  placeholder="Authorized by Accounts Admin / Super Admin"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setBaseLimitModal(null)} className="px-4 py-2 bg-slate-100 rounded-xl font-bold text-slate-600 cursor-pointer">Cancel</button>
              <button disabled={submitting} onClick={submitBaseLimit} className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-extrabold cursor-pointer">
                {submitting ? 'Updating…' : 'Save Base Limit'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: AUTHORIZED ACCOUNT ADJUSTMENT (Balance Only — Base Limit Unchanged) */}
      {adjustModal && (
        <div className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl sm:rounded-3xl max-w-md w-full max-h-[90vh] overflow-y-auto p-4 sm:p-6 space-y-4 shadow-2xl text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">Account Balance Adjustment</h3>
              <button onClick={() => setAdjustModal(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer"><X size={18} /></button>
            </div>
            <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200 space-y-1">
              <div className="font-extrabold text-slate-900">{adjustModal.wallet.employee?.name} ({adjustModal.wallet.employee?.employeeIdCode})</div>
              <div className="flex justify-between">
                <span className="text-slate-500 font-bold">Current Base Limit:</span>
                <span className="font-extrabold text-teal-700">{fmtINR(adjustModal.wallet.baseLimit)} (Unchanged)</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 font-bold">Current Petty Cash Balance:</span>
                <span className="font-extrabold text-slate-900">{fmtINR(adjustModal.wallet.balance)}</span>
              </div>
            </div>
            {!adjustModal.confirmStep ? (
              <div className="space-y-3">
                <div className="flex gap-2">
                  {['CR', 'DR'].map((d) => (
                    <button
                      key={d}
                      onClick={() => setAdjustModal({ ...adjustModal, direction: d })}
                      className={`flex-1 py-2 rounded-xl font-extrabold cursor-pointer ${adjustModal.direction === d ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'
                        }`}
                    >
                      {d === 'CR' ? 'Credit (+ Balance)' : 'Debit (- Balance)'}
                    </button>
                  ))}
                </div>

                <div>
                  <label className="font-bold text-slate-600 block mb-1">Amount (₹) *</label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={adjustModal.amount}
                    onChange={(e) => setAdjustModal({ ...adjustModal, amount: e.target.value.replace(/[^0-9]/g, '') })}
                    className="w-full px-3.5 py-2 border border-slate-200 rounded-xl font-extrabold text-sm"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-600 block mb-1">Reason for Adjustment *</label>
                  <textarea
                    rows={2}
                    value={adjustModal.reason}
                    onChange={(e) => setAdjustModal({ ...adjustModal, reason: e.target.value })}
                    className="w-full px-3.5 py-2 border border-slate-200 rounded-xl font-semibold"
                    placeholder="Explain why this adjustment is needed"
                  />
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 space-y-1.5">
                <div className="font-extrabold text-amber-900">
                  Confirm {adjustModal.direction === 'CR' ? 'Credit' : 'Debit'} Balance Adjustment
                </div>
                <div>Amount: <span className="font-extrabold">{fmtINR(adjustModal.amount)}</span> — {adjustModal.reason}</div>
                <div>
                  Base Limit: <span className="font-extrabold text-teal-700">{fmtINR(adjustModal.wallet.baseLimit || 0)} (Unchanged)</span>
                </div>
                <div>
                  Balance: <span className="font-extrabold">{fmtINR(adjustModal.wallet.balance)}</span> →{' '}
                  <span className="font-extrabold text-indigo-700">
                    {fmtINR(
                      (adjustModal.wallet.balance || 0) +
                      (adjustModal.direction === 'CR' ? Number(adjustModal.amount) : -Number(adjustModal.amount))
                    )}
                  </span>
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                onClick={() => (adjustModal.confirmStep ? setAdjustModal({ ...adjustModal, confirmStep: false }) : setAdjustModal(null))}
                className="px-4 py-2 bg-slate-100 rounded-xl font-bold text-slate-600 cursor-pointer"
              >
                {adjustModal.confirmStep ? 'Back' : 'Cancel'}
              </button>
              <button disabled={submitting} onClick={submitAdjust} className="px-4 py-2 bg-indigo-600 text-white rounded-xl font-extrabold cursor-pointer">
                {submitting ? 'Saving…' : adjustModal.confirmStep ? 'Confirm Adjustment' : 'Review'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: ENHANCEMENT REQUEST REVIEW / FULFIL */}
      {requestModal && (
        <div className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl sm:rounded-3xl max-w-md w-full max-h-[90vh] overflow-y-auto p-4 sm:p-6 space-y-4 shadow-2xl text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">
                {requestModal.stage === 'RM_VP'
                  ? (requestModal.mode === 'approve'
                    ? (requestModal.req.status === 'PENDING_RM_APPROVAL'
                      ? (requestModal.req.sameRmAndVp ? 'Approve (RM & Dept. VP Override)' : 'Approve Step 1 (RM Override)')
                      : 'Approve Step 2 (Dept. VP Override)')
                    : 'Reject Enhancement Request')
                  : requestModal.stage === 'TEAM_LEAD'
                    ? (requestModal.mode === 'approve' ? 'Approve Team Lead Advance (Admin Override)' : 'Reject Team Lead Advance')
                    : (requestModal.mode === 'approve' ? 'Approve Enhancement Request' : 'Reject Enhancement Request')}
              </h3>
              <button onClick={() => setRequestModal(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer"><X size={18} /></button>
            </div>
            <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200 space-y-1">
              <div className="font-extrabold text-slate-900">{requestModal.req.employee?.name} ({requestModal.req.employee?.employeeIdCode})</div>
              <div>Requested: <span className="font-extrabold text-emerald-700">+{fmtINR(requestModal.req.requestedAmount)}</span></div>
              <div>Current Base Limit: <span className="font-extrabold text-teal-700">{fmtINR(requestModal.req.walletBaseLimit)}</span> · Current Balance: <span className="font-extrabold">{fmtINR(requestModal.req.walletBalance)}</span></div>
              <div className="text-slate-600">Reason: {requestModal.req.reason}</div>
              {requestModal.mode === 'approve' && requestModal.stage !== 'RM_VP' && Number(requestModal.approvedAmount) > 0 && (
                <div className="pt-1 border-t border-slate-200 space-y-1">
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-bold">Base Limit After Enhancement:</span>
                    <span className="font-extrabold text-teal-700">{fmtINR(requestModal.req.walletBaseLimit || 0)} (Unchanged)</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-bold">New Balance After Enhancement:</span>
                    <span className="font-extrabold text-emerald-600">{fmtINR((requestModal.req.walletBalance || 0) + Number(requestModal.approvedAmount))}</span>
                  </div>
                </div>
              )}
            </div>
            {requestModal.mode === 'approve' && requestModal.stage !== 'RM_VP' && (
              <div>
                <label className="font-bold text-slate-600 block mb-1">Approved Enhancement Amount (₹) *</label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={requestModal.approvedAmount}
                  onChange={(e) => setRequestModal({ ...requestModal, approvedAmount: e.target.value.replace(/[^0-9]/g, '') })}
                  className="w-full px-3.5 py-2 border border-slate-200 rounded-xl font-extrabold text-sm"
                />
              </div>
            )}

            <div>
              <label className="font-bold text-slate-600 block mb-1">Remarks {(requestModal.mode === 'reject' || requestModal.stage === 'TEAM_LEAD') ? '*' : '(optional)'}</label>
              <textarea
                rows={2}
                value={requestModal.remarks}
                onChange={(e) => setRequestModal({ ...requestModal, remarks: e.target.value })}
                className="w-full px-3.5 py-2 border border-slate-200 rounded-xl font-semibold"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setRequestModal(null)} className="px-4 py-2 bg-slate-100 rounded-xl font-bold text-slate-600 cursor-pointer">Cancel</button>
              <button
                disabled={submitting}
                onClick={submitRequestAction}
                className={`px-4 py-2 text-white rounded-xl font-extrabold cursor-pointer ${requestModal.mode === 'reject' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-indigo-600 hover:bg-indigo-700'
                  }`}
              >
                {submitting ? 'Processing…' : requestModal.mode === 'reject' ? 'Confirm Reject' : 'Approve & Credit'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: RETURN REQUEST DETAILS / APPROVE / REJECT */}
      {returnModal && (
        <div className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl sm:rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-4 sm:p-6 space-y-4 shadow-2xl text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">
                {returnModal.mode === 'view'
                  ? 'Petty Cash Return Request Details'
                  : returnModal.mode === 'reject'
                    ? 'Reject Petty Cash Return Request'
                    : 'Approve Petty Cash Return Request'}
              </h3>
              <button onClick={() => setReturnModal(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer"><X size={18} /></button>
            </div>

            <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-2">
              <div className="flex justify-between items-center">
                <div>
                  <div className="font-extrabold text-slate-900 text-sm">{returnModal.req.employee?.name}</div>
                  <div className="text-slate-500 font-semibold">
                    ID: {returnModal.req.employee?.employeeIdCode || '—'} · Dept: {returnModal.req.employee?.department || '—'}
                  </div>
                </div>
                {(() => {
                  const st = returnModal.req.status === 'PROCESSED' ? 'APPROVED' : returnModal.req.status;
                  return (
                    <span className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold ${st === 'APPROVED'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : st === 'REJECTED'
                          ? 'bg-rose-50 text-rose-700 border border-rose-200'
                          : 'bg-amber-50 text-amber-700 border border-amber-200'
                      }`}>
                      {st}
                    </span>
                  );
                })()}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-200">
                <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                  <div className="text-[10px] font-bold text-slate-400">Current Base Limit</div>
                  <div className="text-sm font-extrabold text-teal-700">{fmtINR(returnModal.req.walletBaseLimit)}</div>
                </div>
                <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                  <div className="text-[10px] font-bold text-slate-400">Current Petty Cash Balance</div>
                  <div className="text-sm font-extrabold text-slate-900">{fmtINR(returnModal.req.walletBalance)}</div>
                </div>
              </div>

              <div className="pt-1 space-y-1">
                <div className="flex justify-between">
                  <span className="font-bold text-slate-500">Return To:</span>
                  <span className={`font-extrabold ${returnModal.req.recipientType === 'TEAM_LEAD' ? 'text-purple-700' : 'text-indigo-700'}`}>
                    {returnModal.req.recipientType === 'TEAM_LEAD'
                      ? `Team Lead (${returnModal.req.recipientEmployee?.name || returnModal.req.recipientEmployeeName || 'Team Lead'})`
                      : 'Company (Accounts)'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="font-bold text-slate-500">Requested Return Amount:</span>
                  <span className="font-extrabold text-rose-600">-{fmtINR(returnModal.req.requestedAmount)}</span>
                </div>
                {returnModal.req.isEnhancedReturn && Number(returnModal.req.penaltyAmount || 0) > 0 && (
                  <div className="bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5 space-y-0.5 text-[11px]">
                    <div className="flex justify-between">
                      <span className="font-bold text-rose-800">Enhanced Principal:</span>
                      <span className="font-extrabold text-rose-900">{fmtINR(returnModal.req.enhancedPrincipal)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-bold text-rose-800">Penalty Included:</span>
                      <span className="font-extrabold text-rose-700">{fmtINR(returnModal.req.penaltyAmount)}</span>
                    </div>
                  </div>
                )}
                {returnModal.req.approvedAmount > 0 && (
                  <div className="flex justify-between">
                    <span className="font-bold text-slate-500">Approved Return Amount:</span>
                    <span className="font-extrabold text-rose-700">-{fmtINR(returnModal.req.approvedAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="font-bold text-slate-500">Submitted On:</span>
                  <span className="font-semibold text-slate-700">{fmtDate(returnModal.req.createdAt)}</span>
                </div>
                <div>
                  <span className="font-bold text-slate-500">Employee Remark: </span>
                  <span className="font-semibold text-slate-800">{returnModal.req.remarks || returnModal.req.employeeRemarks || returnModal.req.reason}</span>
                </div>
                {returnModal.req.accountsRemarks && returnModal.mode === 'view' && (
                  <div>
                    <span className="font-bold text-slate-500">
                      {returnModal.req.recipientType === 'TEAM_LEAD' ? 'Team Lead Remark: ' : 'Accounts Remark: '}
                    </span>
                    <span className="font-semibold text-indigo-700">{returnModal.req.accountsRemarks}</span>
                  </div>
                )}
                {Array.isArray(returnModal.req.attachments) && returnModal.req.attachments.length > 0 && (
                  <div className="pt-1">
                    <div className="font-bold text-slate-500 mb-1">Uploaded Proof Photos:</div>
                    <div className="flex flex-wrap gap-2">
                      {returnModal.req.attachments.map((att, idx) => {
                        const url = typeof att === 'string' ? att : att?.url;
                        if (!url) return null;
                        const pName = (typeof att === 'object' && att?.name) || `Proof_${idx + 1}.pdf`;
                        const pdf = isPdfProof(att, pName);
                        return (
                          <a
                            key={`modal_att_${idx}`}
                            href={getViewableProofUrl(att, pName)}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => openProofDocument(att, pName, e)}
                            className="flex items-center justify-center w-16 h-16 rounded-lg overflow-hidden border border-slate-200 hover:border-indigo-500 bg-slate-50"
                          >
                            {pdf ? (
                              <span className="text-[10px] font-extrabold text-rose-700">PDF</span>
                            ) : (
                              <img src={url} alt={`Proof ${idx + 1}`} className="w-full h-full object-cover" />
                            )}
                          </a>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {returnModal.mode === 'approve' && Number(returnModal.approvedAmount) > 0 && (
                <div className="pt-2 border-t border-slate-200 space-y-1">
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-bold">Base Limit After Return:</span>
                    <span className="font-extrabold text-teal-700">
                      {fmtINR(returnModal.req.walletBaseLimit || 0)} (Unchanged)
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-bold">New Balance After Return:</span>
                    <span className="font-extrabold text-rose-700">
                      {fmtINR((returnModal.req.walletBalance || 0) - Number(returnModal.approvedAmount))}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {returnModal.mode !== 'view' && (
              <div className="space-y-3">
                {returnModal.mode === 'approve' && (
                  <div>
                    <label className="font-bold text-slate-600 block mb-1">
                      {returnModal.req.isEnhancedReturn
                        ? 'Auto-Fetched Return Amount (Enhanced + Penalty) — Non-Editable'
                        : `Return Amount Accepted (₹) * (Requested: ${fmtINR(returnModal.req.requestedAmount)})`}
                    </label>
                    {returnModal.req.isEnhancedReturn ? (
                      <div className="w-full px-3.5 py-2.5 bg-slate-100 border border-slate-300 rounded-xl flex items-center justify-between">
                        <span className="font-extrabold text-sm text-rose-700">
                          {fmtINR(returnModal.req.requestedAmount)}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-600 text-[10px] font-extrabold">
                          AUTO-FETCHED · FIXED
                        </span>
                      </div>
                    ) : (
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={returnModal.approvedAmount}
                        onChange={(e) => setReturnModal({ ...returnModal, approvedAmount: e.target.value.replace(/[^0-9]/g, '') })}
                        className="w-full px-3.5 py-2 border border-slate-200 rounded-xl font-extrabold text-sm"
                      />
                    )}
                  </div>
                )}

                <div>
                  <label className="font-bold text-slate-600 block mb-1">
                    Accounts Remark *
                  </label>
                  <textarea
                    rows={2}
                    value={returnModal.remarks}
                    onChange={(e) => setReturnModal({ ...returnModal, remarks: e.target.value })}
                    className="w-full px-3.5 py-2 border border-slate-200 rounded-xl font-semibold"
                    placeholder={
                      returnModal.mode === 'reject'
                        ? 'Enter reason for rejecting return request'
                        : 'Enter remark for approving return request'
                    }
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setReturnModal(null)}
                className="px-4 py-2 bg-slate-100 rounded-xl font-bold text-slate-600 cursor-pointer"
              >
                {returnModal.mode === 'view' ? 'Close' : 'Cancel'}
              </button>
              {returnModal.mode !== 'view' && (
                <button
                  disabled={submitting}
                  onClick={submitReturnRequestAction}
                  className={`px-4 py-2 text-white rounded-xl font-extrabold cursor-pointer ${returnModal.mode === 'reject' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-emerald-600 hover:bg-emerald-700'
                    }`}
                >
                  {submitting
                    ? 'Saving…'
                    : returnModal.mode === 'reject'
                      ? 'Confirm Reject'
                      : 'Approve Return'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: REVERSE TRANSACTION */}
      {reverseModal && (
        <div className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl sm:rounded-3xl max-w-md w-full max-h-[90vh] overflow-y-auto p-4 sm:p-6 space-y-4 shadow-2xl text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">Reverse Transaction</h3>
              <button onClick={() => setReverseModal(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer"><X size={18} /></button>
            </div>
            <p className="text-slate-600 font-medium">
              Creates an audited reversal entry for <span className="font-extrabold">{fmtINR(reverseModal.txn.amount)}</span> ({reverseModal.txn.description}). Original transaction remains in the ledger.
            </p>
            <div>
              <label className="font-bold text-slate-600 block mb-1">Reason for Reversal *</label>
              <textarea
                rows={2}
                value={reverseModal.reason}
                onChange={(e) => setReverseModal({ ...reverseModal, reason: e.target.value })}
                className="w-full px-3.5 py-2 border border-slate-200 rounded-xl font-semibold"
                placeholder="Why is this transaction being reversed?"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setReverseModal(null)} className="px-4 py-2 bg-slate-100 rounded-xl font-bold text-slate-600 cursor-pointer">Cancel</button>
              <button disabled={submitting} onClick={submitReverse} className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-extrabold cursor-pointer">
                {submitting ? 'Reversing…' : 'Confirm Reversal'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: EMPLOYEE WALLET LEDGER */}
      {historyModal && (
        <div className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl sm:rounded-3xl max-w-4xl w-full max-h-[90vh] flex flex-col p-4 sm:p-6 space-y-4 shadow-2xl text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-extrabold text-slate-900 break-words">
                  {historyModal.wallet.employee?.name} — Petty Cash Wallet Ledger
                </h3>
                <p className="text-slate-500 font-bold mt-0.5 break-words">
                  Base Limit: <span className="text-teal-700 font-extrabold">{fmtINR(historyModal.wallet.baseLimit)}</span>
                  {' · '}
                  Current Balance: <span className={historyModal.wallet.negative ? 'text-rose-600 font-extrabold' : 'text-slate-900 font-extrabold'}>{fmtINR(historyModal.wallet.balance)}</span>
                </p>
              </div>
              <div className="flex items-center justify-end gap-2 shrink-0">
                <button
                  onClick={() => handleExportEmployeeLedgerExcel(historyModal.wallet)}
                  disabled={exportingEmpLedgerId === String(historyModal.wallet.employee?._id || historyModal.wallet.employeeId)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-xl font-extrabold text-xs cursor-pointer whitespace-nowrap"
                >
                  {exportingEmpLedgerId === String(historyModal.wallet.employee?._id || historyModal.wallet.employeeId) ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Download size={13} />
                  )}
                  <span>Download Excel</span>
                </button>
                <button onClick={() => setHistoryModal(null)} className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"><X size={18} /></button>
              </div>
            </div>
            <div className="overflow-auto flex-1 rounded-xl border border-slate-100">
              {historyModal.loading ? (
                <div className="py-10 text-center text-slate-400"><Loader2 className="animate-spin inline mr-2" size={18} /> Loading…</div>
              ) : historyModal.transactions.length === 0 ? (
                <div className="py-10 text-center text-slate-400 font-bold">No transactions yet.</div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-[11px] font-extrabold text-slate-400">
                      <th className="py-2 px-2">Date</th>
                      <th className="py-2 px-2">Category</th>
                      <th className="py-2 px-2 text-right">Amount</th>
                      <th className="py-2 px-2 text-right">Base Limit After</th>
                      <th className="py-2 px-2 text-right">Balance After</th>
                      <th className="py-2 px-2">Description</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {historyModal.transactions.map((t) => {
                      const catMeta = getLedgerCategoryBadge(t);
                      return (
                        <tr key={t._id} className={catMeta.rowCls}>
                          <td className="py-2 px-2 text-slate-500 whitespace-nowrap">{fmtDate(t.createdAt)}</td>
                          <td className="py-2 px-2">
                            <span className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold ${catMeta.cls}`}>
                              {catMeta.label}
                            </span>
                          </td>
                          <td className={`py-2 px-2 text-right font-extrabold ${t.direction === 'CR' ? 'text-emerald-600' : 'text-rose-600'}`}>
                            {t.direction === 'CR' ? '+' : '-'}{fmtINR(t.amount)}
                          </td>
                          <td className="py-2 px-2 text-right font-extrabold text-teal-700">
                            {t.baseLimitAfter !== null && t.baseLimitAfter !== undefined ? fmtINR(t.baseLimitAfter) : '—'}
                          </td>
                          <td className={`py-2 px-2 text-right font-extrabold ${t.balanceAfter < 0 ? 'text-rose-600' : 'text-slate-900'}`}>
                            {fmtINR(t.balanceAfter)}
                          </td>
                          <td className="py-2 px-2 text-slate-700">
                            {t.description}
                            {t.claimNumber && <span className="ml-1 font-bold text-indigo-600">({t.claimNumber})</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Accounts Admin Confirm Enhanced Petty Cash Return */}
      {confirmEnhancedModal && (() => {
        const unpaidPen = confirmEnhancedModal.unpaidPenalty ?? Math.max(0, Number(confirmEnhancedModal.totalPenalty || 0) - Number(confirmEnhancedModal.penaltyPaid || 0));
        const totalReturnable = confirmEnhancedModal.totalReturnableAmount ?? (Number(confirmEnhancedModal.outstandingAmount || 0) + unpaidPen);
        return (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">Confirm Enhanced Petty Cash Return</h3>
              <button onClick={() => setConfirmEnhancedModal(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X size={18} />
              </button>
            </div>
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs space-y-1">
              <div className="font-extrabold text-emerald-900">{confirmEnhancedModal.employee?.name || 'Employee'}</div>
              {confirmEnhancedModal.decision?.lastChoice && (
                <div className="text-emerald-800">
                  Employee Choice: <span className="font-extrabold">{confirmEnhancedModal.decision.lastChoice}</span>
                </div>
              )}
              <div className="text-emerald-800">
                Enhanced Outstanding: <span className="font-extrabold">{fmtINR(confirmEnhancedModal.outstandingAmount)}</span>
              </div>
              {unpaidPen > 0 && (
                <div className="text-rose-700">
                  Unpaid Penalty: <span className="font-extrabold">{fmtINR(unpaidPen)}</span>
                </div>
              )}
              <div className="text-emerald-900 pt-1 border-t border-emerald-200">
                Total Return Amount{unpaidPen > 0 ? ' (Enhanced + Penalty)' : ''}: <span className="font-extrabold">{fmtINR(totalReturnable)}</span>
              </div>
              <div className="text-emerald-700 text-[11px]">
                Confirming reduces the employee's Petty Cash Balance once by the full amount (Base Limit unchanged) and stops all further daily penalties.
              </div>
            </div>
            <div>
              <label className="block text-xs font-extrabold text-slate-700 mb-1">Confirmation Remark *</label>
              <textarea
                rows={3}
                value={confirmEnhancedRemarks}
                onChange={(e) => setConfirmEnhancedRemarks(e.target.value)}
                className="w-full border border-slate-200 rounded-xl p-2.5 text-xs font-semibold outline-none focus:border-emerald-500"
                placeholder="Enter confirmation remarks..."
              />
            </div>
            <div>
              <label className="block text-xs font-extrabold text-slate-700 mb-1">Payment Reference / UTR (Optional)</label>
              <input
                value={confirmEnhancedRef}
                onChange={(e) => setConfirmEnhancedRef(e.target.value)}
                className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold outline-none focus:border-emerald-500"
                placeholder="UTR / Cash receipt reference"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmEnhancedModal(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-extrabold cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmEnhancedReturn}
                disabled={confirmingEnhanced}
                className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold hover:bg-emerald-700 cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
              >
                {confirmingEnhanced && <Loader2 size={13} className="animate-spin" />}
                Confirm Return ({fmtINR(totalReturnable)})
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Modal: Employee-wise Enhanced Return & Penalty History */}
      {empEnhancedHistoryModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Enhanced Petty Cash & Penalty History — {empEnhancedHistoryModal.employee?.name || 'Employee'}
                </h3>
                <p className="text-xs text-slate-500 font-semibold">
                  {empEnhancedHistoryModal.employee?.employeeIdCode || ''} {empEnhancedHistoryModal.employee?.department ? `• ${empEnhancedHistoryModal.employee.department}` : ''}
                </p>
              </div>
              <button onClick={() => setEmpEnhancedHistoryModal(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X size={18} />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4">
              {empEnhancedHistoryModal.loading ? (
                <div className="py-10 flex justify-center"><Loader2 className="animate-spin text-indigo-600" size={26} /></div>
              ) : (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-2.5 text-xs">
                    {[
                      { k: 'Normal Allowable Limit', v: fmtINR(empEnhancedHistoryModal.data?.normalAllowablePettyCash || 0) },
                      { k: 'Current Wallet Balance', v: fmtINR(empEnhancedHistoryModal.data?.currentPettyCashBalance || 0) },
                      { k: 'Enhanced Received', v: fmtINR(empEnhancedHistoryModal.data?.enhancedReceived || 0) },
                      { k: 'Enhanced Outstanding', v: fmtINR(empEnhancedHistoryModal.data?.enhancedOutstanding || 0) },
                      { k: 'Enhanced Returned', v: fmtINR(empEnhancedHistoryModal.data?.enhancedReturned || 0) },
                      { k: 'Total Penalty', v: fmtINR(empEnhancedHistoryModal.data?.totalPenalty || 0) },
                      { k: 'Total Returnable (Incl. Penalty)', v: fmtINR(empEnhancedHistoryModal.data?.totalReturnableWithPenalty || 0) },
                    ].map((s) => (
                      <div key={s.k} className="bg-slate-50 border border-slate-200 rounded-xl p-2.5">
                        <div className="text-[10px] font-bold text-slate-500">{s.k}</div>
                        <div className="text-sm font-extrabold text-slate-900 mt-0.5">{s.v}</div>
                      </div>
                    ))}
                  </div>

                  <div>
                    <h4 className="text-xs font-extrabold text-rose-700 mb-2">
                      Daily Penalty History ({empEnhancedHistoryModal.data?.penalties?.length || 0})
                    </h4>
                    {(empEnhancedHistoryModal.data?.penalties || []).length === 0 ? (
                      <p className="text-xs text-slate-400 font-semibold">No daily penalties levied.</p>
                    ) : (
                      <table className="w-full text-xs border border-rose-100 rounded-xl overflow-hidden">
                        <thead className="bg-rose-50 text-rose-800">
                          <tr>
                            <th className="py-2 px-2 text-left">Date</th>
                            <th className="py-2 px-2 text-right">Outstanding</th>
                            <th className="py-2 px-2 text-right">Penalty (10%)</th>
                            <th className="py-2 px-2 text-left">Reason</th>
                          </tr>
                        </thead>
                        <tbody>
                          {empEnhancedHistoryModal.data.penalties.map((p) => (
                            <tr key={p._id} className="border-t border-rose-100">
                              <td className="py-2 px-2 font-extrabold text-rose-900">{p.penaltyDate}</td>
                              <td className="py-2 px-2 text-right font-bold">{fmtINR(p.outstandingAmount)}</td>
                              <td className="py-2 px-2 text-right font-extrabold text-rose-600">+{fmtINR(p.penaltyAmount)}</td>
                              <td className="py-2 px-2 text-slate-600">{p.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>

                  <div>
                    <h4 className="text-xs font-extrabold text-slate-800 mb-2">
                      Return Request History ({empEnhancedHistoryModal.data?.returnHistory?.length || 0})
                    </h4>
                    {(empEnhancedHistoryModal.data?.returnHistory || []).length === 0 ? (
                      <p className="text-xs text-slate-400 font-semibold">No enhanced return requests submitted.</p>
                    ) : (
                      <table className="w-full text-xs border border-slate-200 rounded-xl overflow-hidden">
                        <thead className="bg-slate-50 text-slate-600">
                          <tr>
                            <th className="py-2 px-2 text-left">Submitted</th>
                            <th className="py-2 px-2 text-left">Accounts Received</th>
                            <th className="py-2 px-2 text-left">Confirmed</th>
                            <th className="py-2 px-2 text-right">Amount</th>
                            <th className="py-2 px-2 text-left">Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {empEnhancedHistoryModal.data.returnHistory.map((r) => (
                            <tr key={r._id} className="border-t border-slate-100">
                              <td className="py-2 px-2">{fmtDate(r.submittedAt)}</td>
                              <td className="py-2 px-2">{fmtDate(r.accountsReceivedAt)}</td>
                              <td className="py-2 px-2">{fmtDate(r.processedAt)}</td>
                              <td className="py-2 px-2 text-right font-extrabold">
                                <div>{fmtINR(r.requestedAmount)}</div>
                                {Number(r.penaltyAmount || 0) > 0 && (
                                  <div className="text-[10px] font-bold text-rose-600">
                                    Enh {fmtINR(r.enhancedPrincipal)} + Pen {fmtINR(r.penaltyAmount)}
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-2 font-extrabold">{r.status}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PettyCashManagement;
