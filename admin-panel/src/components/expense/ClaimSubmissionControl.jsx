import { CalendarClock, Check, ChevronDown, Layers, Loader2, Power, Save, ShieldCheck, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSelector } from 'react-redux';
import api from '../../api/axios';

const AVP_EXCLUDE_RE = /(^|[\s_\-/])(avp|assistant[\s_\-]*vice[\s_\-]*president|associate[\s_\-]*vice[\s_\-]*president|asst\.?[\s_\-]*vp|asst\.?[\s_\-]*vice[\s_\-]*president)($|[\s_\-/])/i;
const DEFAULT_EXEMPT_RE = /(^|[\s_\-/])(vp|vice[\s_\-]*president|ceo|chief[\s_\-]*executive[\s_\-]*officer|bod|board[\s_\-]*of[\s_\-]*directors?)($|[\s_\-/])/i;

/**
 * Super Admin ONLY control bar:
 * 1. Turn employee expense claim applications ON / OFF (e.g. pause during petty cash setup).
 * 2. Configure the max past-days date limit box for the Normal Claim form (default: 2 days).
 */
const ClaimSubmissionControl = ({ reqConfig, companyId, onUpdated }) => {
  const { user } = useSelector((state) => state.auth || {});
  const userRole = String(user?.role || '').trim().toLowerCase().replace(/[-\s]/g, '_');
  const userRoleCode = String(user?.roleCode || '').trim().toUpperCase().replace(/[-\s]/g, '_');

  const isSuperAdmin =
    userRole === 'superadmin' ||
    userRole === 'super_admin' ||
    userRoleCode === 'TCSA1' ||
    Boolean(user?.isSuperAdmin) ||
    user?.scope === 'GLOBAL';

  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [togglingAccountsApproval, setTogglingAccountsApproval] = useState(false);
  const [savingDays, setSavingDays] = useState(false);
  const [claimsEnabled, setClaimsEnabled] = useState(true);
  const [accountsApprovalRequired, setAccountsApprovalRequired] = useState(true);
  const [savedMaxDays, setSavedMaxDays] = useState(2);
  const [daysInput, setDaysInput] = useState('2');
  const [availableLevels, setAvailableLevels] = useState([]);
  const [selectedExemptLevelIds, setSelectedExemptLevelIds] = useState([]);
  const [levelsDropdownOpen, setLevelsDropdownOpen] = useState(false);
  const levelsDropdownRef = useRef(null);

  const reqConfigRef = useRef(reqConfig);
  useEffect(() => {
    reqConfigRef.current = reqConfig;
  }, [reqConfig]);

  const buildConfig = useCallback((extra = {}) => {
    const base = reqConfigRef.current || {};
    const cid = companyId && String(companyId).toUpperCase() !== 'ALL' ? String(companyId) : '';
    if (!cid) return { ...base, ...extra };
    return {
      ...base,
      ...extra,
      params: { ...(base?.params || {}), companyId: cid },
      headers: { ...(base?.headers || {}), 'x-company-id': cid },
    };
  }, [companyId]);

  const loadControl = useCallback(async (signal) => {
    if (!isSuperAdmin) return;
    try {
      setLoading(true);
      const res = await api.get('/expense/claim-control', buildConfig(signal ? { signal } : {}));
      if (signal?.aborted) return;
      const d = res?.data?.data || {};
      const enabled = d.claimsEnabled !== false;
      const accReq = d.accountsApprovalRequired !== false;
      const maxDays = d.normalClaimMaxPastDays === null ? null : (Number.isInteger(Number(d.normalClaimMaxPastDays)) ? Number(d.normalClaimMaxPastDays) : 2);
      const levels = Array.isArray(d.availableLevels) ? d.availableLevels : [];
      const exemptArr = Array.isArray(d.normalClaimPastDaysExemptLevels) ? d.normalClaimPastDaysExemptLevels : [];
      const exemptIds = exemptArr
        .map((e) => {
          const id = e?.levelId || e?._id || (typeof e === 'string' ? e : '');
          if (id && levels.some((l) => String(l._id) === String(id))) return String(id);
          const name = String(e?.name || '').trim().toLowerCase();
          const byName = name ? levels.find((l) => String(l.name || '').trim().toLowerCase() === name) : null;
          return byName ? String(byName._id) : null;
        })
        .filter(Boolean);
      setClaimsEnabled(enabled);
      setAccountsApprovalRequired(accReq);
      setSavedMaxDays(maxDays);
      setDaysInput(maxDays === null ? '' : String(maxDays));
      setAvailableLevels(levels);
      setSelectedExemptLevelIds([...new Set(exemptIds)]);
    } catch (err) {
      if (err?.code === 'ERR_CANCELED' || signal?.aborted) return;
      // Keep safe defaults
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [isSuperAdmin, buildConfig]);

  useEffect(() => {
    const controller = new AbortController();
    loadControl(controller.signal);
    return () => controller.abort();
  }, [loadControl]);

  useEffect(() => {
    const onDocClick = (e) => {
      if (levelsDropdownRef.current && !levelsDropdownRef.current.contains(e.target)) {
        setLevelsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  if (!isSuperAdmin) return null;

  const toggleExemptLevel = (levelId) => {
    const idStr = String(levelId);
    setSelectedExemptLevelIds((prev) =>
      prev.includes(idStr) ? prev.filter((x) => x !== idStr) : [...prev, idStr]
    );
  };

  const selectDefaultVpCeoBod = () => {
    const defaults = availableLevels
      .filter((l) => !AVP_EXCLUDE_RE.test(String(l.name || '')) && DEFAULT_EXEMPT_RE.test(String(l.name || '')))
      .map((l) => String(l._id));
    setSelectedExemptLevelIds(defaults);
  };

  const handleToggleClaims = async () => {
    if (toggling || loading) return;
    const nextVal = !claimsEnabled;
    try {
      setToggling(true);
      const res = await api.put('/expense/claim-control', { claimsEnabled: nextVal }, buildConfig());
      const resolved = res?.data?.data?.claimsEnabled !== false;
      setClaimsEnabled(resolved);
      toast.success(
        resolved
          ? 'Expense claims turned ON — employees can apply for claims'
          : 'Expense claims turned OFF — employee claim applications are paused'
      );
      if (typeof onUpdated === 'function') onUpdated();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update claims status');
    } finally {
      setToggling(false);
    }
  };

  const handleToggleAccountsApproval = async () => {
    if (togglingAccountsApproval || loading) return;
    const nextVal = !accountsApprovalRequired;
    try {
      setTogglingAccountsApproval(true);
      const res = await api.put('/expense/claim-control', { accountsApprovalRequired: nextVal }, buildConfig());
      const resolved = res?.data?.data?.accountsApprovalRequired !== false;
      setAccountsApprovalRequired(resolved);
      toast.success(
        resolved
          ? 'Accounts Approval turned ON — 2-step flow (Accounts Approve → Mark Paid)'
          : 'Accounts Approval turned OFF — claims go directly to Accounts Pending for payment (VP/CFO approvals unchanged)'
      );
      if (typeof onUpdated === 'function') onUpdated();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update Accounts approval setting');
    } finally {
      setTogglingAccountsApproval(false);
    }
  };

  const handleSaveDateLimit = async (e) => {
    if (e) e.preventDefault();
    if (savingDays || loading) return;
    const trimmed = String(daysInput ?? '').trim();
    let payloadVal = null;
    if (trimmed !== '') {
      if (!/^\d+$/.test(trimmed)) {
        toast.error('Enter a whole number of days (0 to 365) or leave blank for no limit.');
        return;
      }
      const n = Number(trimmed);
      if (n < 0 || n > 365) {
        toast.error('Date limit must be between 0 and 365 days.');
        return;
      }
      payloadVal = n;
    }
    try {
      setSavingDays(true);
      const exemptPayload = selectedExemptLevelIds
        .map((id) => availableLevels.find((l) => String(l._id) === String(id)))
        .filter(Boolean)
        .map((l) => ({ levelId: l._id, name: l.name, levelNumber: l.levelNumber }));
      const res = await api.put(
        '/expense/claim-control',
        {
          normalClaimMaxPastDays: payloadVal,
          normalClaimPastDaysExemptLevels: exemptPayload,
        },
        buildConfig()
      );
      const resData = res?.data?.data || {};
      const resolved = resData.normalClaimMaxPastDays ?? null;
      const nextLevels = Array.isArray(resData.availableLevels) ? resData.availableLevels : availableLevels;
      const savedExempt = Array.isArray(resData.normalClaimPastDaysExemptLevels) ? resData.normalClaimPastDaysExemptLevels : exemptPayload;
      setSavedMaxDays(resolved);
      setDaysInput(resolved === null ? '' : String(resolved));
      setAvailableLevels(nextLevels);
      setSelectedExemptLevelIds(savedExempt.map((e) => String(e.levelId || e._id || '')).filter(Boolean));
      setLevelsDropdownOpen(false);
      const exemptLabel = savedExempt.length > 0 ? ` (Exempt: ${savedExempt.map((e) => e.name).join(', ')})` : ' (No exempt levels)';
      toast.success(
        (resolved === null
          ? 'Normal claim date limit removed (any past date allowed)'
          : resolved === 0
            ? 'Normal claim date limit set to today only (0 past days)'
            : `Normal claim date limit set to ${resolved} past day${resolved === 1 ? '' : 's'} (+ today)`) + exemptLabel
      );
      if (typeof onUpdated === 'function') onUpdated();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update normal claim date limit');
    } finally {
      setSavingDays(false);
    }
  };

  const activeLimitLabel =
    savedMaxDays === null
      ? 'No limit'
      : savedMaxDays === 0
        ? 'Today only (0d)'
        : `Max ${savedMaxDays} day${savedMaxDays === 1 ? '' : 's'} (+ today)`;

  const selectedExemptLevels = availableLevels.filter((l) =>
    selectedExemptLevelIds.includes(String(l._id))
  );

  return (
    <div className="bg-white rounded-3xl border border-slate-200/90 p-4 md:p-5 shadow-xs space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        {/* Left: Super Admin Claim ON/OFF Switch */}
        <div className="flex flex-wrap items-center gap-3">
          <div
            className={`w-10 h-10 rounded-2xl border flex items-center justify-center shrink-0 ${
              claimsEnabled
                ? 'bg-emerald-50 border-emerald-200 text-emerald-600'
                : 'bg-rose-50 border-rose-200 text-rose-600'
            }`}
          >
            <ShieldCheck size={20} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold tracking-wider bg-slate-900 text-white">
                Super Admin Only
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                  claimsEnabled
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                }`}
              >
                {claimsEnabled ? 'Claims Active' : 'Claims Paused'}
              </span>
            </div>
            <p className="text-xs font-bold text-slate-600 m-0 mt-1">
              {claimsEnabled
                ? 'Employees can apply for expense claims.'
                : 'Employee claim applications are paused (ideal while updating petty cash).'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleToggleClaims}
            disabled={loading || toggling}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl font-extrabold text-xs transition-all cursor-pointer shadow-sm disabled:opacity-50 ${
              claimsEnabled
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                : 'bg-rose-600 hover:bg-rose-700 text-white'
            }`}
            title="Click to turn employee claim applications ON or OFF"
          >
            {toggling || loading ? <Loader2 size={14} className="animate-spin" /> : <Power size={14} />}
            <span>{claimsEnabled ? 'Claims: ON' : 'Claims: OFF'}</span>
          </button>
        </div>

        {/* Right: Super Admin Accounts Approval ON/OFF Switch */}
        <div className="flex flex-wrap items-center gap-3 pt-3 lg:pt-0 border-t lg:border-t-0 lg:border-l border-slate-200 lg:pl-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-extrabold text-slate-800">Accounts Approval</span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                  accountsApprovalRequired
                    ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                    : 'bg-amber-50 text-amber-800 border border-amber-200'
                }`}
              >
                {accountsApprovalRequired ? '2-Step Approval' : 'Direct Payment'}
              </span>
            </div>
            <p className="text-[10px] font-bold text-slate-500 m-0 mt-0.5">
              {accountsApprovalRequired
                ? 'Accounts approves first, then marks Paid.'
                : 'Skips Accounts approval (VP & CFO approvals still apply) • Shows Accounts Pending.'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleToggleAccountsApproval}
            disabled={loading || togglingAccountsApproval}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl font-extrabold text-xs transition-all cursor-pointer shadow-sm disabled:opacity-50 ${
              accountsApprovalRequired
                ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                : 'bg-amber-500 hover:bg-amber-600 text-white'
            }`}
            title="Turn Accounts Step 1 approval ON or OFF (VP & CFO approvals remain active)"
          >
            {togglingAccountsApproval || loading ? <Loader2 size={14} className="animate-spin" /> : <Power size={14} />}
            <span>{accountsApprovalRequired ? 'Accounts Approval: ON' : 'Accounts Approval: OFF'}</span>
          </button>
        </div>
      </div>

      {/* Bottom Row: Normal Claim Date Limit (Days) + Exempt Levels Multi-Select */}
      <form
        onSubmit={handleSaveDateLimit}
        className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200/80"
      >
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <CalendarClock size={17} className="text-indigo-600 shrink-0" />
            <div>
              <label htmlFor="normalClaimMaxPastDays" className="block text-[11px] font-extrabold text-slate-800 leading-tight">
                Normal &amp; Day Allowance Date Limit (Days)
              </label>
              <span className="text-[10px] font-bold text-slate-400">
                Active: {loading ? '...' : activeLimitLabel}
              </span>
            </div>
          </div>
          <input
            id="normalClaimMaxPastDays"
            type="number"
            min="0"
            max="365"
            step="1"
            value={daysInput}
            onChange={(e) => setDaysInput(e.target.value)}
            placeholder="No limit"
            disabled={loading || savingDays}
            className="w-24 bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-xs font-extrabold text-slate-800 text-center outline-none focus:bg-white focus:border-indigo-500 transition-all"
          />

          {/* Multi-select Exempt Levels (e.g. VP, CEO, BOD) */}
          <div className="relative flex flex-wrap items-center gap-2 pl-0 sm:pl-3 sm:border-l border-slate-200" ref={levelsDropdownRef}>
            <div className="flex items-center gap-1.5">
              <Layers size={15} className="text-violet-600 shrink-0" />
              <div>
                <span className="block text-[11px] font-extrabold text-slate-800 leading-tight">
                  Exempt Levels (Skip Date Limit)
                </span>
                <span className="text-[10px] font-bold text-slate-400">
                  Selected levels can pick any past date
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={loading || savingDays}
              onClick={() => setLevelsDropdownOpen((v) => !v)}
              className="inline-flex items-center justify-between gap-2 min-w-[190px] max-w-[280px] bg-slate-50 hover:bg-white border border-slate-200 hover:border-violet-400 px-3 py-2 rounded-xl text-xs font-extrabold text-slate-700 transition-all cursor-pointer disabled:opacity-50"
            >
              <span className="truncate">
                {loading
                  ? 'Loading levels...'
                  : selectedExemptLevels.length === 0
                    ? 'None (apply to all)'
                    : selectedExemptLevels.map((l) => l.name).join(', ')}
              </span>
              <ChevronDown size={14} className={`text-slate-400 shrink-0 transition-transform ${levelsDropdownOpen ? 'rotate-180' : ''}`} />
            </button>

            {selectedExemptLevels.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {selectedExemptLevels.map((lvl) => (
                  <span
                    key={lvl._id}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-violet-50 text-violet-700 border border-violet-200 text-[10px] font-extrabold"
                  >
                    <span>{lvl.name}</span>
                    <button
                      type="button"
                      onClick={() => toggleExemptLevel(lvl._id)}
                      className="hover:text-rose-600 cursor-pointer"
                      title={`Remove ${lvl.name}`}
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {levelsDropdownOpen && (
              <div className="absolute left-0 top-full mt-2 z-50 w-72 bg-white border border-slate-200 rounded-2xl shadow-xl p-2.5 space-y-2">
                <div className="flex items-center justify-between px-1 pb-1.5 border-b border-slate-100">
                  <span className="text-[10px] font-extrabold text-slate-500 tracking-wider">
                    Choose Multiple Levels
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={selectDefaultVpCeoBod}
                      className="text-[10px] font-extrabold text-violet-600 hover:text-violet-800 cursor-pointer"
                    >
                      VP/CEO/BOD
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedExemptLevelIds([])}
                      className="text-[10px] font-extrabold text-rose-500 hover:text-rose-700 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                {availableLevels.length === 0 ? (
                  <p className="text-[11px] font-semibold text-slate-400 text-center py-3 m-0">
                    No active levels configured for this company.
                  </p>
                ) : (
                  <div className="max-h-56 overflow-y-auto space-y-1 pr-0.5">
                    {availableLevels.map((lvl) => {
                      const checked = selectedExemptLevelIds.includes(String(lvl._id));
                      return (
                        <button
                          key={lvl._id}
                          type="button"
                          onClick={() => toggleExemptLevel(lvl._id)}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left text-xs font-bold transition-all cursor-pointer ${
                            checked
                              ? 'bg-violet-50 text-violet-900 border border-violet-200'
                              : 'hover:bg-slate-50 text-slate-700 border border-transparent'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${
                                checked
                                  ? 'bg-violet-600 border-violet-600 text-white'
                                  : 'bg-white border-slate-300'
                              }`}
                            >
                              {checked && <Check size={11} strokeWidth={3} />}
                            </span>
                            <span className="truncate">{lvl.name}</span>
                          </div>
                          {lvl.levelNumber !== null && lvl.levelNumber !== undefined && (
                            <span className="text-[10px] font-extrabold text-slate-400 shrink-0">
                              L{lvl.levelNumber}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <button
          type="submit"
          disabled={loading || savingDays}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs shadow-sm transition-all cursor-pointer disabled:opacity-50"
        >
          {savingDays ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
          <span>Apply</span>
        </button>
      </form>
    </div>
  );
};

export default ClaimSubmissionControl;
