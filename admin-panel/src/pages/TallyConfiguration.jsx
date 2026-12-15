import {
  Building2,
  Calendar,
  CheckCircle2,
  Database,
  Globe,
  Loader2,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Wifi,
  WifiOff,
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

const TallyConfiguration = () => {
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const [savedConfig, setSavedConfig] = useState(null);
  const [form, setForm] = useState({
    tallyUrl: 'http://localhost:9000',
    companyName: '',
    companyGuid: '',
    periodFrom: '',
    periodTo: '',
    isActive: true,
  });

  const [statusInfo, setStatusInfo] = useState({
    checked: false,
    online: false,
    latencyMs: 0,
    error: '',
    companies: [],
  });

  const isMountedRef = useRef(true);
  const testReqIdRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const runConnectionTest = useCallback(async (urlToTest, { silent = false, autoSelectIfEmpty = false } = {}) => {
    const reqId = ++testReqIdRef.current;
    try {
      if (isMountedRef.current) setTesting(true);
      const res = await api.post('/tally-config/test', { tallyUrl: urlToTest });
      if (!isMountedRef.current || reqId !== testReqIdRef.current) return;
      const data = res.data || {};
      const companies = Array.isArray(data.companies) ? data.companies : [];

      setStatusInfo({
        checked: true,
        online: Boolean(data.online),
        latencyMs: data.latencyMs || 0,
        error: data.error || '',
        companies,
      });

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
          toast.success(`Tally is Online (${companies.length} open ${companies.length === 1 ? 'company' : 'companies'} found)`);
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
      let hasCompany = false;
      try {
        setLoading(true);
        const res = await api.get('/tally-config');
        if (!active) return;
        const cfg = res.data?.data;
        if (cfg) {
          if (res.data?.configured) setSavedConfig(cfg);
          initialUrl = cfg.tallyUrl || 'http://localhost:9000';
          hasCompany = Boolean((cfg.companyName || '').trim());
          setForm({
            tallyUrl: initialUrl,
            companyName: cfg.companyName || '',
            companyGuid: cfg.companyGuid || '',
            periodFrom: cfg.periodFrom || '',
            periodTo: cfg.periodTo || '',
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
        runConnectionTest(initialUrl, { silent: true, autoSelectIfEmpty: !hasCompany });
      }
    };
    init();
    return () => {
      active = false;
    };
  }, [runConnectionTest]);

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
          <h2 className="text-xs font-extrabold text-slate-800 tracking-wider uppercase flex items-center gap-2 border-b border-slate-100 pb-2">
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
                onClick={() => runConnectionTest(form.tallyUrl, { silent: false, autoSelectIfEmpty: true })}
                className="flex items-center gap-2 px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl transition-all disabled:opacity-50"
              >
                {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                Check Online / Offline
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap text-[11px]">
            <span className="text-slate-400 font-semibold">Quick preset:</span>
            <button
              type="button"
              onClick={() => setForm((prev) => ({ ...prev, tallyUrl: 'http://localhost:9000' }))}
              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-mono font-bold"
            >
              http://localhost:9000
            </button>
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
          <h2 className="text-xs font-extrabold text-slate-800 tracking-wider uppercase flex items-center gap-2 border-b border-slate-100 pb-2">
            <Building2 className="w-4 h-4 text-indigo-600" />
            2. Select Tally Company
          </h2>

          {statusInfo.online && statusInfo.companies.length > 0 ? (
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700">Open Companies in Tally *</label>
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
              {selectedTallyCompanyObj && (
                <div className="text-[11px] font-semibold text-slate-500 flex flex-wrap gap-x-4 gap-y-1 pt-0.5">
                  <span>Starting From: <strong className="text-slate-700">{formatDisplayDate(selectedTallyCompanyObj.startingFrom)}</strong></span>
                  <span>Books From: <strong className="text-slate-700">{formatDisplayDate(selectedTallyCompanyObj.booksFrom)}</strong></span>
                  <span>Last Voucher: <strong className="text-slate-700">{formatDisplayDate(selectedTallyCompanyObj.lastVoucherDate)}</strong></span>
                </div>
              )}
            </div>
          ) : (
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">Tally Company Name *</label>
              <input
                type="text"
                required
                value={form.companyName}
                onChange={(e) => setForm((prev) => ({ ...prev, companyName: e.target.value }))}
                placeholder="Click 'Check Online / Offline' to load companies, or type exact Tally company name"
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          )}
        </div>

        {/* Step 3: Current Period of Tally */}
        <div className="space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2 flex-wrap gap-2">
            <h2 className="text-xs font-extrabold text-slate-800 tracking-wider uppercase flex items-center gap-2">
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
    </div>
  );
};

export default TallyConfiguration;
