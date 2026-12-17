import {
  AlertCircle,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Database,
  Globe,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Server,
  ShieldCheck,
  Warehouse,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../api/axios';

const formatDisplayDate = (iso) => {
  if (!iso) return '—';
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

const SearchableDropdown = ({
  value,
  onChange,
  options = [],
  placeholder = '',
  required = false,
  loading = false,
  emptyText = 'No matching options in Tally',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapperRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const handleKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => opt.toLowerCase().includes(q));
  }, [options, query]);

  const handleSelect = (opt) => {
    onChange(opt);
    setQuery('');
    setOpen(false);
  };

  return (
    <div ref={wrapperRef} className="relative">
      <div className="relative flex items-center">
        <input
          type="text"
          required={required}
          value={value}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            onChange(e.target.value);
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          placeholder={placeholder}
          className="w-full pl-3.5 pr-14 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 transition-all"
        />
        <div className="absolute right-2 flex items-center gap-1">
          {value && (
            <button
              type="button"
              tabIndex={-1}
              onClick={() => {
                onChange('');
                setQuery('');
              }}
              className="p-1 text-slate-400 hover:text-slate-600 rounded-md"
              title="Clear"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            onClick={() => {
              setQuery('');
              setOpen((prev) => !prev);
            }}
            className="p-1 text-slate-500 hover:text-indigo-600 rounded-md"
            title="Toggle dropdown"
          >
            <ChevronDown className={`w-4 h-4 transition-transform ${open ? 'rotate-180 text-indigo-600' : ''}`} />
          </button>
        </div>
      </div>

      {open && (
        <div className="absolute z-40 left-0 right-0 mt-1.5 bg-white border border-slate-200 rounded-2xl shadow-xl shadow-slate-900/10 overflow-hidden">
          {options.length > 6 && (
            <div className="p-2 border-b border-slate-100 bg-slate-50/80 flex items-center gap-2">
              <Search className="w-3.5 h-3.5 text-slate-400 shrink-0 ml-1" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search loaded Tally list..."
                className="w-full bg-transparent text-xs font-semibold text-slate-700 outline-none placeholder:text-slate-400"
              />
            </div>
          )}

          <div className="max-h-56 overflow-y-auto py-1">
            {loading ? (
              <div className="px-3.5 py-4 text-center text-xs font-semibold text-slate-400 flex items-center justify-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />
                Loading from Tally...
              </div>
            ) : filtered.length === 0 ? (
              <div className="px-3.5 py-3 text-xs font-semibold text-slate-400 text-center">
                {options.length === 0 ? 'Click "Fetch Tally" to load live list, or type exact name.' : emptyText}
              </div>
            ) : (
              filtered.map((opt) => {
                const isSelected = (value || '').trim().toLowerCase() === opt.toLowerCase();
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => handleSelect(opt)}
                    className={`w-full text-left px-3.5 py-2 text-xs font-bold flex items-center justify-between gap-2 transition-colors ${
                      isSelected
                        ? 'bg-indigo-50 text-indigo-700'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span className="truncate">{opt}</span>
                    {isSelected && <Check className="w-3.5 h-3.5 text-indigo-600 shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

const TallyConfiguration = () => {
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const [savedConfig, setSavedConfig] = useState(null);
  const [manualCompanyInput, setManualCompanyInput] = useState(false);
  const [tallyGodowns, setTallyGodowns] = useState([]);
  const [tallyVoucherTypes, setTallyVoucherTypes] = useState([]);
  const [tallySalesLedgers, setTallySalesLedgers] = useState([]);
  const [godownsLoading, setGodownsLoading] = useState(false);
  const [form, setForm] = useState({
    tallyUrl: 'http://localhost:9000',
    companyName: '',
    companyGuid: '',
    periodFrom: '',
    periodTo: '',
    tallyGodownName: '',
    tallyCgstLedgerName: '',
    tallySgstLedgerName: '',
    tallyTransferVoucherType: '',
    tallyDcFocVoucherType: '',
    tallySalesLedgerName: '',
    isActive: true,
  });

  const [queueItems, setQueueItems] = useState([]);
  const [queueCounts, setQueueCounts] = useState({ pending: 0, syncing: 0, synced: 0, failed: 0 });
  const [queueFilter, setQueueFilter] = useState('ALL');
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueSyncing, setQueueSyncing] = useState(false);
  const [retryingId, setRetryingId] = useState(null);

  const [statusInfo, setStatusInfo] = useState({
    checked: false,
    online: false,
    latencyMs: 0,
    error: '',
    companies: [],
  });

  const isMountedRef = useRef(true);
  const testReqIdRef = useRef(0);
  const godownReqIdRef = useRef(0);
  const queueReqIdRef = useRef(0);

  const fetchPendingQueue = useCallback(async (statusOverride = null) => {
    const reqId = ++queueReqIdRef.current;
    try {
      if (isMountedRef.current) setQueueLoading(true);
      const activeFilter = statusOverride !== null ? statusOverride : queueFilter;
      const params = { limit: 50 };
      if (activeFilter && activeFilter !== 'ALL') params.status = activeFilter;
      const res = await api.get('/tally/pending-sync', { params });
      if (!isMountedRef.current || reqId !== queueReqIdRef.current) return;
      setQueueItems(Array.isArray(res.data?.data) ? res.data.data : []);
      if (res.data?.counts) {
        setQueueCounts({
          pending: res.data.counts.pending || 0,
          syncing: res.data.counts.syncing || 0,
          synced: res.data.counts.synced || 0,
          failed: res.data.counts.failed || 0,
        });
      }
    } catch {
      // ignore if user lacks store/admin queue access or network error
    } finally {
      if (isMountedRef.current && reqId === queueReqIdRef.current) {
        setQueueLoading(false);
      }
    }
  }, [queueFilter]);

  const handleSyncQueueNow = async (retryFailed = false) => {
    try {
      setQueueSyncing(true);
      const res = await api.post('/tally/pending-sync/run', { retryFailed });
      const s = res.data?.summary || {};
      if (s.synced > 0) {
        toast.success(`Synced ${s.synced} voucher(s) to Tally Prime.`);
      } else if (s.stillPending > 0) {
        toast.error(`Tally is still offline or company not open (${s.stillPending} pending).`);
      } else if (s.failed > 0) {
        toast.error(`${s.failed} voucher(s) failed — check error details below.`);
      } else {
        toast.success('No pending vouchers waiting to sync.');
      }
      await fetchPendingQueue();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to run voucher sync');
    } finally {
      if (isMountedRef.current) setQueueSyncing(false);
    }
  };

  const handleRetryQueueRow = async (id) => {
    try {
      setRetryingId(id);
      const res = await api.post(`/tally/pending-sync/${id}/retry`);
      const updated = res.data?.data;
      if (updated?.status === 'Synced') {
        toast.success(`Synced to Tally (Voucher: ${updated.tallyVoucherNumber || 'Confirmed'}).`);
      } else {
        toast.error(updated?.lastError || 'Still pending — ensure Tally & company are open.');
      }
      await fetchPendingQueue();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Retry failed');
    } finally {
      if (isMountedRef.current) setRetryingId(null);
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const fetchGodowns = useCallback(async (urlToUse, companyToUse) => {
    const reqId = ++godownReqIdRef.current;
    if (!urlToUse || !companyToUse) {
      if (isMountedRef.current && reqId === godownReqIdRef.current) {
        setTallyGodowns([]);
        setTallyVoucherTypes([]);
        setTallySalesLedgers([]);
      }
      return;
    }
    try {
      if (isMountedRef.current) setGodownsLoading(true);
      const res = await api.post('/tally-config/godowns', {
        tallyUrl: urlToUse,
        companyName: companyToUse,
      });
      if (!isMountedRef.current || reqId !== godownReqIdRef.current) return;
      setTallyGodowns(Array.isArray(res.data?.godowns) ? res.data.godowns : []);
      setTallyVoucherTypes(Array.isArray(res.data?.voucherTypes) ? res.data.voucherTypes : []);
      setTallySalesLedgers(Array.isArray(res.data?.salesLedgers) ? res.data.salesLedgers : []);
    } catch {
      if (isMountedRef.current && reqId === godownReqIdRef.current) {
        setTallyGodowns([]);
        setTallyVoucherTypes([]);
        setTallySalesLedgers([]);
      }
    } finally {
      if (isMountedRef.current && reqId === godownReqIdRef.current) setGodownsLoading(false);
    }
  }, []);

  const runConnectionTest = useCallback(async (urlToTest, { silent = false, autoSelectIfEmpty = false, companyName = '' } = {}) => {
    const reqId = ++testReqIdRef.current;
    try {
      if (isMountedRef.current) setTesting(true);
      const res = await api.post('/tally-config/test', { tallyUrl: urlToTest, companyName });
      if (!isMountedRef.current || reqId !== testReqIdRef.current) return;
      const data = res.data || {};
      const companies = Array.isArray(data.companies) ? data.companies : [];
      const godowns = Array.isArray(data.godowns) ? data.godowns : [];
      const voucherTypes = Array.isArray(data.voucherTypes) ? data.voucherTypes : [];
      const salesLedgers = Array.isArray(data.salesLedgers) ? data.salesLedgers : [];

      setStatusInfo({
        checked: true,
        online: Boolean(data.online),
        latencyMs: data.latencyMs || 0,
        error: data.error || '',
        companies,
      });
      setTallyGodowns(data.online ? godowns : []);
      setTallyVoucherTypes(data.online ? voucherTypes : []);
      setTallySalesLedgers(data.online ? salesLedgers : []);

      if (data.online && autoSelectIfEmpty && companies.length > 0) {
        setForm((prev) => {
          if (prev.companyName) return prev;
          const first = companies[0];
          return {
            ...prev,
            companyName: first.name,
            companyGuid: first.guid || '',
            periodFrom: prev.periodFrom || first.suggestedPeriodFrom || '',
            periodTo: prev.periodTo || first.suggestedPeriodTo || '',
          };
        });
      }

      if (!silent) {
        if (data.online) {
          toast.success(`Connected to Tally Prime (${companies.length} open ${companies.length === 1 ? 'company' : 'companies'}).`);
        } else {
          toast.error(data.error || 'Tally is Offline');
        }
      }
    } catch (err) {
      if (!isMountedRef.current || reqId !== testReqIdRef.current) return;
      const msg = err.response?.data?.message || 'Failed to check Tally server status';
      setStatusInfo({
        checked: true,
        online: false,
        latencyMs: 0,
        error: msg,
        companies: [],
      });
      setTallyGodowns([]);
      setTallyVoucherTypes([]);
      setTallySalesLedgers([]);
      if (!silent) toast.error(msg);
    } finally {
      if (isMountedRef.current && reqId === testReqIdRef.current) {
        setTesting(false);
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    const init = async () => {
      let initialUrl = 'http://localhost:9000';
      let initialCompany = '';
      try {
        setLoading(true);
        const res = await api.get('/tally-config');
        if (!active) return;
        const cfg = res.data?.data;
        if (cfg) {
          if (res.data?.configured) setSavedConfig(cfg);
          initialUrl = cfg.tallyUrl || 'http://localhost:9000';
          initialCompany = (cfg.companyName || '').trim();
          setForm({
            tallyUrl: initialUrl,
            companyName: cfg.companyName || '',
            companyGuid: cfg.companyGuid || '',
            periodFrom: cfg.periodFrom || '',
            periodTo: cfg.periodTo || '',
            tallyGodownName: cfg.tallyGodownName || '',
            tallyCgstLedgerName: cfg.tallyCgstLedgerName || '',
            tallySgstLedgerName: cfg.tallySgstLedgerName || '',
            tallyTransferVoucherType: cfg.tallyTransferVoucherType || '',
            tallyDcFocVoucherType: cfg.tallyDcFocVoucherType || '',
            tallySalesLedgerName: cfg.tallySalesLedgerName || '',
            isActive: cfg.isActive ?? true,
          });
          if (cfg.lastStatus === 'online') {
            setStatusInfo((prev) => ({
              ...prev,
              checked: true,
              online: true,
              error: '',
            }));
          }
        }
      } catch (err) {
        if (active) {
          toast.error(err.response?.data?.message || 'Failed to load Tally configuration');
        }
      } finally {
        if (active) setLoading(false);
      }

      if (active) {
        runConnectionTest(initialUrl, { silent: true, autoSelectIfEmpty: !initialCompany, companyName: initialCompany });
      }
    };
    init();
    return () => {
      active = false;
    };
  }, [runConnectionTest]);

  useEffect(() => {
    if (!loading) {
      fetchPendingQueue(queueFilter);
    }
  }, [queueFilter, loading, fetchPendingQueue]);

  const selectedTallyCompanyObj = useMemo(() => {
    return (statusInfo.companies || []).find(
      (c) => c.name.toLowerCase() === (form.companyName || '').trim().toLowerCase()
    );
  }, [statusInfo.companies, form.companyName]);

  const handleSelectCompany = (name) => {
    const found = (statusInfo.companies || []).find((c) => c.name === name);
    if (found) {
      setForm((prev) => ({
        ...prev,
        companyName: found.name,
        companyGuid: found.guid || '',
        periodFrom: found.suggestedPeriodFrom || prev.periodFrom,
        periodTo: found.suggestedPeriodTo || prev.periodTo,
      }));
    } else {
      setForm((prev) => ({ ...prev, companyName: name, companyGuid: '' }));
    }
    if (name && statusInfo.online) {
      fetchGodowns(form.tallyUrl, name);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.tallyUrl.trim()) {
      toast.error('Tally URL is required');
      return;
    }
    if (!form.companyName.trim()) {
      toast.error('Please select or enter a Tally company name');
      return;
    }
    if (!form.tallyGodownName.trim()) {
      toast.error('Please select or enter a Tally godown name');
      return;
    }
    if (form.tallyCgstLedgerName.trim() && /^\d+(\.\d+)?%?$/.test(form.tallyCgstLedgerName.trim())) {
      toast.error('CGST Ledger Name must be the exact Tally ledger name (e.g., CGST @ 9%), not a number');
      return;
    }
    if (form.tallySgstLedgerName.trim() && /^\d+(\.\d+)?%?$/.test(form.tallySgstLedgerName.trim())) {
      toast.error('SGST Ledger Name must be the exact Tally ledger name (e.g., SGST @ 9%), not a number');
      return;
    }
    if (form.periodFrom && form.periodTo && form.periodFrom > form.periodTo) {
      toast.error('Period From date cannot be after Period To date');
      return;
    }

    try {
      setSaving(true);
      const res = await api.post('/tally-config', {
        ...form,
        lastStatus: statusInfo.checked ? (statusInfo.online ? 'online' : 'offline') : undefined,
      });
      setSavedConfig(res.data?.data);
      toast.success('Tally configuration saved! All Tally modules will now use this company & period.');
      fetchPendingQueue();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save Tally configuration');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="p-8 flex items-center justify-center min-h-[60vh] text-slate-500 gap-2 text-xs font-semibold">
        <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
        Loading Tally Configuration...
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 max-w-4xl mx-auto space-y-6">
      {/* Header */}
      <div className="bg-white p-6 rounded-3xl border border-slate-200/80 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl border border-indigo-100">
            <Server className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">Tally Configuration</h1>
            <p className="text-xs font-semibold text-slate-500 mt-0.5">
              Central Tally Server URL, Company & Current Period used across all Tally modules
            </p>
          </div>
        </div>

        {/* Live Online / Offline Pill */}
        <div
          className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl border text-xs font-extrabold ${
            !statusInfo.checked
              ? 'bg-slate-100 text-slate-600 border-slate-200'
              : statusInfo.online
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-rose-50 text-rose-700 border-rose-200'
          }`}
        >
          {!statusInfo.checked ? (
            <>
              <Server className="w-4 h-4" />
              <span>{testing ? 'Checking...' : 'Not Checked'}</span>
            </>
          ) : statusInfo.online ? (
            <>
              <Wifi className="w-4 h-4" />
              <span>Tally Online</span>
              {statusInfo.latencyMs > 0 && (
                <span className="text-[10px] font-bold opacity-75">({statusInfo.latencyMs}ms)</span>
              )}
            </>
          ) : (
            <>
              <WifiOff className="w-4 h-4" />
              <span>{testing ? 'Checking...' : 'Tally Offline'}</span>
            </>
          )}
        </div>
      </div>

      {/* Currently Active Saved Config Banner */}
      {savedConfig && (
        <div className="bg-indigo-50/70 border border-indigo-200/80 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
            <div className="text-xs space-y-0.5">
              <div className="font-extrabold text-indigo-950">
                Active Tally Target (Locked Across All Tally Modules)
              </div>
              <div className="font-semibold text-indigo-800 flex flex-wrap gap-x-4 gap-y-1">
                <span>URL: <strong className="font-mono">{savedConfig.tallyUrl}</strong></span>
                <span>Company: <strong>{savedConfig.companyName || '—'}</strong></span>
                <span>Godown: <strong>{savedConfig.tallyGodownName || '—'}</strong></span>
                <span>
                  Period: <strong>{formatDisplayDate(savedConfig.periodFrom)} → {formatDisplayDate(savedConfig.periodTo)}</strong>
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Configuration Form */}
      <form onSubmit={handleSave} className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-6 space-y-6">
        {/* Step 1: Tally URL & Check */}
        <div className="space-y-3">
          <h2 className="text-xs font-extrabold text-slate-800 tracking-wider flex items-center gap-2 border-b border-slate-100 pb-2">
            <Globe className="w-4 h-4 text-indigo-600" />
            1. Tally Server URL & Connection Status
          </h2>

          <div className="flex flex-col sm:flex-row gap-3">
            <div className="flex-1">
              <label className="block text-xs font-bold text-slate-700 mb-1.5">Tally XML Server URL *</label>
              <input
                type="text"
                required
                value={form.tallyUrl}
                onChange={(e) => setForm((prev) => ({ ...prev, tallyUrl: e.target.value }))}
                placeholder="http://localhost:9000"
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div className="flex items-end gap-2">
              <button
                type="button"
                disabled={testing}
                onClick={() => runConnectionTest(form.tallyUrl, { silent: false, autoSelectIfEmpty: true, companyName: form.companyName })}
                className="flex items-center gap-2 px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl transition-all disabled:opacity-50"
              >
                {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                {testing ? 'Fetching...' : 'Fetch Tally'}
              </button>
            </div>
          </div>

          {statusInfo.checked && !statusInfo.online && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700 flex items-center gap-2">
              <WifiOff className="w-4 h-4 shrink-0" />
              <span>{statusInfo.error || 'Tally is currently offline or unreachable at this URL.'}</span>
            </div>
          )}

          {statusInfo.checked && statusInfo.online && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>
                {testing && statusInfo.companies.length === 0 ? (
                  <>Connected to <strong>{form.tallyUrl}</strong> — loading open companies from Tally...</>
                ) : (
                  <>
                    Connected to <strong>{form.tallyUrl}</strong> — found <strong>{statusInfo.companies.length}</strong> open{' '}
                    {statusInfo.companies.length === 1 ? 'company' : 'companies'} in Tally.
                  </>
                )}
              </span>
            </div>
          )}
        </div>

        {/* Step 2: Select Company Name */}
        <div className="space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <h2 className="text-xs font-extrabold text-slate-800 tracking-wider flex items-center gap-2">
              <Building2 className="w-4 h-4 text-indigo-600" />
              2. Select Tally Company
            </h2>
            {statusInfo.online && statusInfo.companies.length > 0 && (
              <button
                type="button"
                onClick={() => setManualCompanyInput((prev) => !prev)}
                className="text-xs font-bold text-indigo-600 hover:text-indigo-800"
              >
                {manualCompanyInput ? 'Choose from live list' : 'Enter manually'}
              </button>
            )}
          </div>

          {statusInfo.online && statusInfo.companies.length > 0 && !manualCompanyInput ? (
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700">Tally Company Name *</label>
              <select
                required
                value={form.companyName}
                onChange={(e) => handleSelectCompany(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="">-- Select Tally Company --</option>
                {!selectedTallyCompanyObj && form.companyName && (
                  <option value={form.companyName}>{form.companyName} (Saved — Not currently open)</option>
                )}
                {statusInfo.companies.map((c) => (
                  <option key={c.guid || c.name} value={c.name}>
                    {c.name} {c.startingFrom ? `(FY from ${formatDisplayDate(c.startingFrom)})` : ''}
                  </option>
                ))}
              </select>
              <p className="text-[11px] font-semibold text-slate-500">
                All vouchers for this company will be posted to and confirmed against this Tally company.
              </p>
              {selectedTallyCompanyObj && (
                <div className="text-[11px] font-semibold text-slate-500 flex flex-wrap gap-x-4 gap-y-1 pt-0.5">
                  <span>Starting From: <strong className="text-slate-700">{formatDisplayDate(selectedTallyCompanyObj.startingFrom)}</strong></span>
                  <span>Books From: <strong className="text-slate-700">{formatDisplayDate(selectedTallyCompanyObj.booksFrom)}</strong></span>
                  <span>Last Voucher: <strong className="text-slate-700">{formatDisplayDate(selectedTallyCompanyObj.lastVoucherDate)}</strong></span>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700">Tally Company Name *</label>
              <input
                type="text"
                required
                value={form.companyName}
                onChange={(e) => setForm((prev) => ({ ...prev, companyName: e.target.value, companyGuid: '' }))}
                placeholder="Click 'Fetch Tally' to load companies, or type exact Tally company name"
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <p className="text-[11px] font-semibold text-slate-500">
                All vouchers for this company will be posted to and confirmed against this Tally company.
              </p>
            </div>
          )}
        </div>

        {/* Step 3: Current Period of Tally */}
        <div className="space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2 flex-wrap gap-2">
            <h2 className="text-xs font-extrabold text-slate-800 tracking-wider flex items-center gap-2">
              <Calendar className="w-4 h-4 text-indigo-600" />
              3. Current Period of Tally
            </h2>
            {selectedTallyCompanyObj && (
              <div className="flex items-center gap-2 flex-wrap">
                {selectedTallyCompanyObj.suggestedPeriodFrom && selectedTallyCompanyObj.suggestedPeriodTo && (
                  <button
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        periodFrom: selectedTallyCompanyObj.suggestedPeriodFrom,
                        periodTo: selectedTallyCompanyObj.suggestedPeriodTo,
                      }))
                    }
                    className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-bold"
                  >
                    Use Full FY ({formatDisplayDate(selectedTallyCompanyObj.suggestedPeriodFrom)} – {formatDisplayDate(selectedTallyCompanyObj.suggestedPeriodTo)})
                  </button>
                )}
                {selectedTallyCompanyObj.startingFrom && selectedTallyCompanyObj.endingAt && (
                  <button
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        periodFrom: selectedTallyCompanyObj.startingFrom,
                        periodTo: selectedTallyCompanyObj.endingAt,
                      }))
                    }
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold"
                  >
                    Up to Last Voucher ({formatDisplayDate(selectedTallyCompanyObj.endingAt)})
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">Period From Date</label>
              <input
                type="date"
                value={form.periodFrom}
                onChange={(e) => setForm((prev) => ({ ...prev, periodFrom: e.target.value }))}
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">Period To Date</label>
              <input
                type="date"
                value={form.periodTo}
                onChange={(e) => setForm((prev) => ({ ...prev, periodTo: e.target.value }))}
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </div>
        </div>

        {/* Step 4: Store Godown & GST Ledgers */}
        <div className="space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <h2 className="text-xs font-extrabold text-slate-800 tracking-wider flex items-center gap-2">
              <Warehouse className="w-4 h-4 text-indigo-600" />
              4. Store Godown & GST Ledgers
            </h2>
            {form.companyName && statusInfo.online && (
              <button
                type="button"
                disabled={godownsLoading}
                onClick={() => fetchGodowns(form.tallyUrl, form.companyName)}
                className="inline-flex items-center gap-1.5 text-[11px] font-bold text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${godownsLoading ? 'animate-spin' : ''}`} />
                {godownsLoading ? 'Loading from Tally...' : 'Refresh Tally Lists'}
              </button>
            )}
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Tally Godown Name <span className="text-red-500">*</span>
            </label>
            <SearchableDropdown
              required
              value={form.tallyGodownName}
              onChange={(val) => setForm((prev) => ({ ...prev, tallyGodownName: val }))}
              options={tallyGodowns}
              loading={godownsLoading}
              placeholder="e.g., GOKUL SHIRGAON"
              emptyText="No matching godown in Tally"
            />
            <p className="text-[11px] font-semibold text-slate-500 mt-1">
              {godownsLoading
                ? 'Loading godowns from Tally...'
                : tallyGodowns.length > 0
                  ? `${tallyGodowns.length} godown(s) loaded from Tally — select from dropdown or type exact name.`
                  : 'This name MUST exactly match the store godown name in Tally.'}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">CGST Ledger Name (Optional)</label>
              <input
                type="text"
                value={form.tallyCgstLedgerName}
                onChange={(e) => setForm((prev) => ({ ...prev, tallyCgstLedgerName: e.target.value }))}
                placeholder="e.g., CGST or CGST @ 9%"
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">SGST Ledger Name (Optional)</label>
              <input
                type="text"
                value={form.tallySgstLedgerName}
                onChange={(e) => setForm((prev) => ({ ...prev, tallySgstLedgerName: e.target.value }))}
                placeholder="e.g., SGST or SGST @ 9%"
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">Transfer Voucher Type (Optional)</label>
              <SearchableDropdown
                value={form.tallyTransferVoucherType}
                onChange={(val) => setForm((prev) => ({ ...prev, tallyTransferVoucherType: val }))}
                options={tallyVoucherTypes}
                loading={godownsLoading}
                placeholder="Default: Gokul Shirgaon Godown Transfer"
                emptyText="No matching voucher type in Tally"
              />
              <p className="text-[11px] font-semibold text-slate-500 mt-1">
                {godownsLoading
                  ? 'Loading voucher types from Tally...'
                  : tallyVoucherTypes.length > 0
                    ? `${tallyVoucherTypes.length} voucher type(s) loaded from Tally — select from dropdown or type exact name.`
                    : 'Leave blank to use default: Gokul Shirgaon Godown Transfer.'}
              </p>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">DC FOC Voucher Type (Optional)</label>
              <SearchableDropdown
                value={form.tallyDcFocVoucherType}
                onChange={(val) => setForm((prev) => ({ ...prev, tallyDcFocVoucherType: val }))}
                options={tallyVoucherTypes}
                loading={godownsLoading}
                placeholder="Default: Delivery Note"
                emptyText="No matching voucher type in Tally"
              />
              <p className="text-[11px] font-semibold text-slate-500 mt-1">
                {godownsLoading
                  ? 'Loading voucher types from Tally...'
                  : tallyVoucherTypes.length > 0
                    ? `${tallyVoucherTypes.length} voucher type(s) loaded from Tally — select from dropdown or type exact name.`
                    : 'Leave blank to use default: Delivery Note.'}
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">DC FOC Accounting / Sales Ledger (Optional)</label>
            <SearchableDropdown
              value={form.tallySalesLedgerName}
              onChange={(val) => setForm((prev) => ({ ...prev, tallySalesLedgerName: val }))}
              options={tallySalesLedgers}
              loading={godownsLoading}
              placeholder="Default: IGST LUT Sales 0.10% — select your accountant's ledger"
              emptyText="No matching sales ledger in Tally"
            />
            <p className="text-[11px] font-semibold text-slate-500 mt-1">
              {godownsLoading
                ? 'Loading sales ledgers from Tally...'
                : tallySalesLedgers.length > 0
                  ? `${tallySalesLedgers.length} sales ledger(s) loaded from Tally — required for valued DC FOC Delivery Notes (leave blank for default: IGST LUT Sales 0.10%).`
                  : 'Required for valued DC FOC Delivery Notes (leave blank for default: IGST LUT Sales 0.10%).'}
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-500">
            <Database className="w-4 h-4 text-slate-400 shrink-0" />
            Applies to Customer Sync, Vendor Sync, Product Sync, Live Tally Stock, Material Vouchers & Delivery Notes
          </div>
          <button
            type="submit"
            disabled={saving}
            className="flex items-center justify-center gap-2 px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs rounded-xl shadow-md shadow-indigo-600/20 transition-all disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Save Tally Configuration
          </button>
        </div>
      </form>

      {/* Offline Voucher Sync Queue ("Pending Sync") */}
      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
              <Clock className="w-4 h-4 text-indigo-600" />
              Offline Voucher Sync Queue
            </h2>
            <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
              Vouchers approved while Tally is closed are saved as Pending Sync and auto-pushed every 30s once Tally opens.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={queueLoading}
              onClick={() => fetchPendingQueue()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${queueLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              disabled={queueSyncing}
              onClick={() => handleSyncQueueNow(false)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-50"
            >
              {queueSyncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
              {queueSyncing ? 'Syncing...' : 'Sync Now'}
            </button>
            {queueCounts.failed > 0 && (
              <button
                type="button"
                disabled={queueSyncing}
                onClick={() => handleSyncQueueNow(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
              >
                Retry All Failed ({queueCounts.failed})
              </button>
            )}
          </div>
        </div>

        {/* Status Summary & Filter Pills */}
        <div className="flex items-center gap-2 flex-wrap">
          {[
            { key: 'ALL', label: `All (${queueCounts.pending + queueCounts.syncing + queueCounts.synced + queueCounts.failed})` },
            { key: 'Pending Sync', label: `Pending Sync (${queueCounts.pending})` },
            { key: 'Failed', label: `Failed (${queueCounts.failed})` },
            { key: 'Synced', label: `Synced (${queueCounts.synced})` },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setQueueFilter(tab.key)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                queueFilter === tab.key
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Queue Table */}
        {queueLoading && queueItems.length === 0 ? (
          <div className="py-8 text-center text-xs font-semibold text-slate-400">Loading voucher queue...</div>
        ) : queueItems.length === 0 ? (
          <div className="py-8 text-center text-xs font-semibold text-slate-400 bg-slate-50/70 rounded-2xl border border-dashed border-slate-200">
            No vouchers in this queue view.
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200/80 rounded-2xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-3 font-extrabold">Flow / Type</th>
                  <th className="py-2.5 px-3 font-extrabold">Status</th>
                  <th className="py-2.5 px-3 font-extrabold">Tally Voucher / Error</th>
                  <th className="py-2.5 px-3 font-extrabold">Updated</th>
                  <th className="py-2.5 px-3 font-extrabold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {queueItems.map((item) => (
                  <tr key={item._id} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-3">
                      <div className="font-bold text-slate-800">{item.flowLabel || item.voucherType}</div>
                      <div className="text-[10px] font-mono text-slate-400">{item.voucherType}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                          item.status === 'Synced'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : item.status === 'Failed'
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : 'bg-amber-50 text-amber-700 border-amber-200'
                        }`}
                      >
                        {item.status === 'Failed' && <AlertCircle className="w-3 h-3" />}
                        {item.status === 'Synced' && <CheckCircle2 className="w-3 h-3" />}
                        {item.status === 'Pending Sync' && <Clock className="w-3 h-3" />}
                        {item.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 max-w-xs">
                      {item.status === 'Synced' ? (
                        <span className="font-mono font-bold text-emerald-700">{item.tallyVoucherNumber || 'Confirmed'}</span>
                      ) : (
                        <span className="text-[11px] text-slate-600 line-clamp-2" title={item.lastError || ''}>
                          {item.lastError || 'Waiting for Tally Prime to open...'}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-[11px] text-slate-500 whitespace-nowrap">
                      {item.updatedAt ? new Date(item.updatedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {item.status !== 'Synced' && (
                        <button
                          type="button"
                          disabled={retryingId === item._id || queueSyncing}
                          onClick={() => handleRetryQueueRow(item._id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-bold border border-indigo-200 disabled:opacity-50"
                        >
                          {retryingId === item._id ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />}
                          Retry
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default TallyConfiguration;
